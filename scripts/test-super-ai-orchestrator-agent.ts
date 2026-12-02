// AI 编排规划基座（本地 Agent CLI 运行器）离线验证。
// 覆盖：工作区装配（三文件落盘）、claude/codex 无头命令形态（旗标与 stdin 任务指令）、
// plan.json 读回、坏 JSON / 无文件的清晰错误、超时杀进程、非零退出、ENOENT 指引、
// 修复回路（写 feedback.md 再跑再读回）、并发防护槽位、以及「绝不删除工作区文件」红线
// （fs 注入 rm/unlink 诱饵，编排器敢删就当场炸出）。
// 假 agent = 真 node 子进程（临时目录里的几行脚本冒充 CLI），spawn 注入只做"改道+记录调用"。

import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir as fsMkdir, readFile as fsReadFile, writeFile as fsWriteFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  assembleWorkspace,
  buildAgentCommand,
  buildTaskInstruction,
  planWorkspaceFiles,
  readPlanResult,
  runPlannerAgent,
  runRepair,
  runDiagnoseAgent,
  cancelPlannerAgent,
  superAiPlanBusy,
  validatePlannerCliPath,
  withSuperAiPlanSlot,
  DEFAULT_PLANNER_TIMEOUT_MS,
  type PlannerDeps,
  type PlanSpawn
} from '../src/main/super/ai-orchestrator-agent.ts'

let failed = 0
const ok = (cond: boolean, label: string): void => {
  if (cond) console.log(`  ✓ ${label}`)
  else { console.error(`  ❌ ${label}`); failed++ }
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

const root = mkdtempSync(join(tmpdir(), 'island-ai-planner-'))
// 假 CLI：真 node 子进程。任务指令必须经 stdin 到达（缺关键词即退出码 3，运行即失败），三种故障模式可切换。
const fakeScript = join(root, 'fake-agent.mjs')
writeFileSync(fakeScript, [
  "import { writeFileSync } from 'node:fs'",
  "let input = ''",
  "process.stdin.setEncoding('utf8')",
  "process.stdin.on('data', (d) => { input += d })",
  "process.stdin.on('end', () => {",
  "  const mode = process.env.FAKE_MODE || 'ok'",
  "  if (mode === 'hang') { setInterval(() => {}, 1000); return }",
  "  if (mode === 'diagnose') {",
  "    const ok = input.includes('evidence.md') && input.includes('diagnosis.md')",
  "    writeFileSync('diagnosis.md', ok ? '## 结论\\n验证失败：npm test exit 1\\n' : 'MISSING', 'utf8')",
  "    process.exit(0)",
  "  }",
  "  if (mode === 'exitfail') process.exit(7)",
  "  if (!input.includes('requirement.md') || !input.includes('spec.md') || !input.includes('plan.json')) process.exit(3)",
  "  if (mode === 'bad') { writeFileSync('plan.json', '{oops 不是合法 JSON', 'utf8'); process.exit(0) }",
  "  const plan = process.env.FAKE_PLAN || JSON.stringify({ version: 1, chains: [{ name: 'demo' }] })",
  "  writeFileSync('plan.json', plan, 'utf8')",
  '  process.exit(0)',
  '})'
].join('\n'), 'utf8')

// 依赖注入：记录每次 spawn 调用（file/args/cwd），再把执行改道到假 CLI；enoent 模式模拟 CLI 不存在
const realSpawn = spawn as unknown as PlanSpawn
const calls: { file: string; args: string[]; cwd: string }[] = []
let fakeMode = 'ok'
let lastChild: { pid?: number; killed: boolean } | null = null
const fakeSpawn: PlanSpawn = (file, args, opts) => {
  calls.push({ file, args: [...args], cwd: opts.cwd })
  if (fakeMode === 'enoent') {
    const c = realSpawn('ai-orchestrator-missing-cli-xyz', [], { cwd: opts.cwd, windowsHide: true })
    lastChild = c
    return c
  }
  const c = realSpawn(process.execPath, [fakeScript], { cwd: opts.cwd, windowsHide: true })
  lastChild = c
  return c
}
// fs 诱饵：编排器对工作区只写不删——任何 rm/unlink 调用都会让测试当场失败
const baitError = '诱饵触发：编排器试图删除工作区文件（D 状态红线）'
const deps: PlannerDeps = {
  spawn: fakeSpawn,
  fs: {
    writeFile: fsWriteFile,
    readFile: fsReadFile,
    mkdir: fsMkdir,
    rm: async () => { throw new Error(baitError) },
    unlink: async () => { throw new Error(baitError) }
  },
  now: () => Date.now()
}
const withMode = async <T>(mode: string, fn: () => Promise<T>): Promise<T> => {
  const prev = process.env.FAKE_MODE
  fakeMode = mode
  process.env.FAKE_MODE = mode
  try {
    return await fn()
  } finally {
    fakeMode = 'ok'
    if (prev === undefined) delete process.env.FAKE_MODE
    else process.env.FAKE_MODE = prev
  }
}

const SPEC = '输出契约：plan.json 必须是对象，含 version 与 chains 数组。'
const workspace = () => join(root, 'ws-main')
const workspaceFilesExist = (dir: string): boolean =>
  ['requirement.md', 'context.json', 'spec.md'].every((f) => existsSync(join(dir, f)))

const run = async (): Promise<void> => {
  console.log('== 纯函数：三文件与任务指令 ==')
  const files = planWorkspaceFiles({ requirement: '给订单规则加一键补跑', contextJson: '{"rules":["订单"]}', specMd: SPEC })
  ok(files['requirement.md'].includes('给订单规则加一键补跑') && files['requirement.md'].startsWith('# 需求'), 'requirement.md 承载需求原文')
  ok(files['context.json'].includes('"订单"'), 'context.json 原样承载上下文 JSON')
  ok(files['spec.md'].includes('输出契约'), 'spec.md 原样承载契约文本')

  const instClaude = buildTaskInstruction('claude')
  const instCodex = buildTaskInstruction('codex')
  for (const [name, inst] of [['claude', instClaude], ['codex', instCodex]] as const) {
    ok(['requirement.md', 'context.json', 'spec.md'].every((f) => inst.includes(f)), `buildTaskInstruction(${name}) 点名三文件`)
    ok(inst.includes('plan.json') && inst.includes('feedback.md'), `buildTaskInstruction(${name}) 说明产出与修复通道`)
    ok(inst.includes('真实系统') || inst.includes('核实'), `buildTaskInstruction(${name}) 要求查证本机真实情况`)
  }

  console.log('== 命令形态（以 --help 核实的旗标） ==')
  const cc = buildAgentCommand('claude')
  const ccLine = [cc.file, ...cc.args].join(' ')
  ok(cc.promptViaStdin, 'claude：任务指令走 stdin（不拼命令行）')
  ok(ccLine.includes('-p') && ccLine.includes('--allowedTools') && ccLine.includes('Read,Glob,Grep,Write,Edit'), 'claude：-p + --allowedTools（五只读工具）')
  ok(ccLine.includes('--permission-mode acceptEdits'), 'claude：--permission-mode acceptEdits')
  const cx = buildAgentCommand('codex')
  const cxLine = [cx.file, ...cx.args].join(' ')
  ok(cx.promptViaStdin, 'codex：任务指令走 stdin（`-` 占位）')
  ok(cxLine.includes('exec') && cxLine.includes('--skip-git-repo-check') && cxLine.includes('--sandbox workspace-write'), 'codex：exec + 免 git 检查 + 工作区写沙箱')
  ok(cxLine.trimEnd().endsWith(' -'), 'codex：stdin 占位符 - 在行尾')
  const cc2 = buildAgentCommand('claude', 'D:/tools/claude-agent')
  ok([cc2.file, ...cc2.args].join(' ').includes('claude-agent'), 'cliPath 覆盖默认命令名')
  ok(DEFAULT_PLANNER_TIMEOUT_MS === 600_000, '默认超时 600000ms')
  // CLI 路径安全（win32 会拼进 cmd /c 一行式：元字符/空白/相对路径必须拒绝）
  const absCli = process.platform === 'win32' ? 'D:/tools/claude-agent.cmd' : '/opt/tools/claude-agent'
  ok(validatePlannerCliPath(undefined).ok && validatePlannerCliPath('').ok, 'CLI 路径缺省合法（用 PATH 里的命令名）')
  ok(validatePlannerCliPath('claude').ok && validatePlannerCliPath(absCli).ok, '命令名与绝对路径合法')
  ok(!validatePlannerCliPath('claude & calc').ok && !validatePlannerCliPath('C:/x/a|b').ok && !validatePlannerCliPath('C:/x/a^b').ok, 'shell 元字符被拒绝（防命令注入）')
  ok(!validatePlannerCliPath('relative/claude').ok, '相对路径被拒绝')
  ok(!validatePlannerCliPath('C:/Program Files/claude.cmd').ok, '含空白路径被拒绝（避免 cmd /c 拼接歧义）')

  console.log('== 装配 + claude 形态运行 + 读回 ==')
  const dir = workspace()
  await assembleWorkspace(dir, { requirement: '给订单规则加一键补跑', context: '{"rules":["订单"]}', specMd: SPEC }, deps)
  ok(workspaceFilesExist(dir), '装配：三个工作区文件落盘')
  ok(readFileSync(join(dir, 'requirement.md'), 'utf8').includes('一键补跑'), '装配：需求内容写入 requirement.md')
  ok(existsSync(join(dir, 'context.json')), '装配：context.json 落盘')
  const run1 = await runPlannerAgent({ workspaceDir: dir, agent: 'claude', timeoutMs: 15000 }, deps)
  ok(run1.ok, '运行：claude 形态跑通（假 agent 校验 stdin 指令后写 plan.json）')
  ok(calls.length === 1 && calls[0].cwd === dir, 'spawn cwd = 工作区目录')
  const win32 = process.platform === 'win32'
  ok(win32 ? calls[0].file === 'cmd.exe' : true, 'win32 经 cmd.exe 垫片调起（.cmd shim 限制）')
  const read1 = await readPlanResult(dir, deps)
  ok(read1.ok && (read1.raw || '').includes('"chains"'), '读回：plan.json 原始文本返回')
  ok(JSON.parse(read1.raw || 'null').chains[0].name === 'demo', '读回：plan.json 是合法 JSON')

  console.log('== 运行诊断（本机 Agent 只读） ==')
  await withMode('diagnose', async () => {
    const diagDir = join(root, 'ws-diag')
    const d = await runDiagnoseAgent(diagDir, JSON.stringify({ state: 'done', evidence: { state: 'fail' } }), { agent: 'claude', timeoutMs: 15000 }, deps)
    ok(d.ok && (d.text || '').includes('验证失败'), '诊断读回 diagnosis.md 文本')
    ok(existsSync(join(diagDir, 'evidence.md')) && existsSync(join(diagDir, 'diagnosis.md')), '证据与诊断文件落盘')
    ok(calls.at(-1)?.cwd === diagDir, '诊断 Agent cwd = 诊断工作区')
  })

  console.log('== 取消规划 ==')
  await withMode('hang', async () => {
    const pending = runPlannerAgent({ workspaceDir: dir, agent: 'claude', timeoutMs: 30000 }, deps)
    await sleep(300)
    ok(cancelPlannerAgent() === true, '取消命中进行中的规划')
    const r = await pending
    ok(!r.ok && (r.error || '').includes('已取消'), '取消后返回「已取消」而不是误判成功')
    ok(lastChild?.killed === true, '取消已杀子进程')
  })
  ok(cancelPlannerAgent() === false, '空闲时取消返回 false（不误报）')

  console.log('== 失败面：坏 JSON / 无文件 / 非零退出 / ENOENT ==')
  const readBad = await withMode('bad', () => runPlannerAgent({ workspaceDir: dir, agent: 'claude', timeoutMs: 15000 }, deps).then(() => readPlanResult(dir, deps)))
  ok(!readBad.ok && (readBad.error || '').includes('不是合法 JSON'), '坏 JSON：清晰报错且不抛异常')
  const emptyDir = join(root, 'ws-empty')
  await assembleWorkspace(emptyDir, { requirement: 'x', context: '{}', specMd: SPEC }, deps)
  const readNone = await readPlanResult(emptyDir, deps)
  ok(!readNone.ok && (readNone.error || '').includes('还没有 plan.json'), '无 plan.json：报「还没有 plan.json」而不是抛异常')
  const runFail = await withMode('exitfail', () => runPlannerAgent({ workspaceDir: dir, agent: 'claude', timeoutMs: 15000 }, deps))
  ok(!runFail.ok && (runFail.error || '').includes('非零退出') && runFail.exitCode === 7, 'Agent 非零退出：带退出码报错')
  const runMissing = await withMode('enoent', () => runPlannerAgent({ workspaceDir: dir, agent: 'codex', timeoutMs: 15000 }, deps))
  ok(!runMissing.ok && (runMissing.error || '').includes('未找到 codex') && (runMissing.error || '').includes('请安装或改用另一个 Agent'), 'ENOENT：给安装指引文案')
  ok(runMissing.phase === 'spawn', 'ENOENT 归因 phase=spawn')

  console.log('== 超时杀进程 ==')
  const hangDir = join(root, 'ws-hang')
  await assembleWorkspace(hangDir, { requirement: 'x', context: '{}', specMd: SPEC }, deps)
  const runHang = await withMode('hang', () => runPlannerAgent({ workspaceDir: hangDir, agent: 'claude', timeoutMs: 700 }, deps))
  ok(!runHang.ok && (runHang.error || '').includes('Agent 超时'), '超时报「Agent 超时」')
  ok(runHang.phase === 'run', '超时归因 phase=run')
  ok(lastChild?.killed === true, '超时已杀进程树（kill 置位）')
  await sleep(400)
  ok(!existsSync(join(hangDir, 'plan.json')), '超时场景没有产出 plan.json')

  console.log('== 修复回路 ==')
  const beforeRepair = calls.length
  const marker = JSON.stringify({ version: 1, chains: [{ name: 'repaired' }] })
  process.env.FAKE_PLAN = marker
  const rep = await runRepair(dir, 'chains 不能为空，请补一条订单补跑链路', { agent: 'claude', timeoutMs: 15000 }, deps)
  delete process.env.FAKE_PLAN
  ok(rep.ok && (rep.raw || '').includes('repaired'), '修复回路：按 feedback 重写 plan.json 并读回')
  ok(calls.length === beforeRepair + 1, '修复回路：Agent 重跑了一次')
  ok(readFileSync(join(dir, 'feedback.md'), 'utf8').includes('订单补跑链路'), '修复回路：feedback.md 落盘且内容完整')

  console.log('== 并发防护槽位 ==')
  ok(superAiPlanBusy() === false, '空闲时槽位未占用')
  let busyInside: boolean | null = null
  await withSuperAiPlanSlot(async () => { busyInside = superAiPlanBusy() })
  ok(busyInside === true && superAiPlanBusy() === false, '槽位内占用、结束即释放')
  let released = false
  await withSuperAiPlanSlot(async () => { throw new Error('boom') }).catch(() => { released = superAiPlanBusy() === false })
  ok(released, '槽位内抛错也释放（finally 兜底）')

  console.log('== D 状态红线：失败后工作区原样保留 ==')
  await sleep(100)
  ok(workspaceFilesExist(dir) && existsSync(join(dir, 'feedback.md')) && existsSync(join(dir, 'plan.json')), '成功/失败往返后工作区文件无一被删（rm/unlink 诱饵未被触发）')
  ok(workspaceFilesExist(hangDir), '超时工作区文件原样保留')

  // 清理测试临时目录（测试自身清自己的场，与编排器无关）
  try { rmSync(root, { recursive: true, force: true }) } catch { /* Windows 句柄延迟，留待系统清理 */ }

  if (failed > 0) {
    console.error(`\n❌ test-super-ai-orchestrator-agent：${failed} 项断言失败`)
    process.exit(1)
  }
  console.log('\n✓ test-super-ai-orchestrator-agent 全部通过')
}

run().catch((e) => {
  console.error('❌ test-super-ai-orchestrator-agent 异常：', e)
  process.exit(1)
})
