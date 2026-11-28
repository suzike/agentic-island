// AI 编排的规划基座（架构切换第一批）：把编排规划从裸 LLM（llmComplete）换成**本机已部署的 Agent CLI**
// ——Claude Code / Codex 能真实检查本机系统（cwd、仓库、目录、命令是否存在于磁盘），而不是凭模型想象。
// 主进程只负责：装配工作区（requirement.md / context.json / spec.md）→ 无头运行 Agent → 读回 plan.json。
// spec.md（输出契约）由调用方（渲染层，用 aiOrchestrator.PLAN_SYSTEM+契约文本）生成后传入；
// plan.json 的 schema 校验也在渲染层（readChainJson）做——本模块只验「是不是合法 JSON」，不管形状。
//
// CLI 形态（2026-11-28 在本机以 --help 逐一核实）：
//   claude：`claude -p`（-p/--print 无位置 prompt 时任务从 stdin 读，agent-cli.ts 同款先例）；
//     --allowedTools <逗号或空格分隔的工具名>（help 原文 "Comma or space-separated"）；
//     --permission-mode choices = acceptEdits | auto | bypassPermissions | manual | dontAsk | plan。
//   codex：`codex exec [PROMPT]`，PROMPT 为 `-`（或缺省）时任务从 stdin 读（help 原文，agent-cli.ts 同款）；
//     --skip-git-repo-check 允许非 git 目录（工作区在 userData 下，不是 git 仓库）；
//     --sandbox choices = read-only | workspace-write | danger-full-access。
//
// 两个硬决定（都有实测依据，勿回退）：
//   ① Windows 上 npm 装的 claude/codex 是 .cmd 垫片（本机 `where claude` 实测 Roaming\npm\claude.cmd），
//     裸 spawn('claude') 走 CreateProcess 只认 .exe，必 ENOENT——照 agent-cli.ts 的成熟范式包 cmd.exe /d /s /c；
//   ② 任务指令一律走 child.stdin，绝不拼进命令行——cmd /c 一行文本里的引号/换行/注入全是坑，
//     这是岛上已有的硬规则（agent-cli.ts「提示词一律走 stdin，杜绝引号转义」、super 分区红线②同源）。
//
// 安全模型（评审定稿；改动 buildAgentCommand / runPlannerAgent 前先读这段，边界一条都不能松）：
//   ① 最小权限运行：claude 以 `--permission-mode acceptEdits` + `--allowedTools` 工具白名单
//     （Read/Glob/Grep/Write/Edit）无头（-p）运行，cwd=规划工作区——acceptEdits 只自动放行工作区内的
//     文件编辑，工作区外写入与白名单外工具在 -p 模式下没有人工审批通道，会被权限系统自动拒绝；
//     codex 以 `exec --sandbox workspace-write` 等价限制在工作区内（--skip-git-repo-check 只因
//     工作区不是 git 仓库）。
//   ② 岛侧对工作区只读 plan.json（readPlanResult，且只验 JSON 合法性），对其余文件不读内容、
//     不删任何文件（PlanFs 不提供 rm/unlink，删除诱饵测试钉住这条）；修复回路的 workspaceDir 在
//     index.ts 经 relative 校验只认本岛 userData/super/ai-plan/ 下的工作区；进度信号
//     （super-ai-plan-progress）只报文件名列表，绝不轮询文件内容。
//   ③ 上下文白名单不含密钥：工作区 context.json 只带来源/Agent/规则摘要与领域包模板白名单
//     （渲染层 orchestrationContext 装配），API Key、个人记忆、终端现场等敏感面不进 prompt、不落
//     工作区；任务指令走 stdin（见硬决定②），绝不拼进命令行。
//
// raw-node 约束：本文件会被 scripts/test-*.ts 直接加载——顶层只 import node 内置；spawn/fs/now 走依赖注入，
// 测试注入假 agent（真 node 子进程）与带「删除诱饵」的 fs（编排器绝不删文件，误删会当场炸出）。

import { spawn as realSpawn } from 'node:child_process'
import { mkdir as fsMkdir, readFile as fsReadFile, writeFile as fsWriteFile } from 'node:fs/promises'
import { join } from 'node:path'

// ===== 依赖注入面（测试注入假 spawn / 假 fs / 假时钟） =====

/** 最小子集的结构化子进程（真实 ChildProcess 结构兼容，测试可直接用真 spawn 包一层记录调用） */
export interface PlanChild {
  pid?: number
  killed: boolean
  stdout: { on(event: 'data', cb: (d: Buffer | string) => void): void } | null
  stderr: { on(event: 'data', cb: (d: Buffer | string) => void): void } | null
  stdin: { write(s: string): void; end(): void; on(event: 'error', cb: (e: Error) => void): void } | null
  on(event: 'error', cb: (e: Error) => void): void
  on(event: 'close', cb: (code: number | null, signal: string | null) => void): void
  kill(sig?: string): boolean
}

export type PlanSpawn = (file: string, args: string[], opts: { cwd: string; windowsHide?: boolean }) => PlanChild

export interface PlanFs {
  writeFile(path: string, data: string, enc: 'utf8'): Promise<void>
  readFile(path: string, enc: 'utf8'): Promise<string>
  mkdir(path: string, opts: { recursive: boolean }): Promise<string | undefined>
  /** 删除诱饵：编排器对工作区只写不删（失败现场必须留痕给修复回路/人工排查），测试注入会抛错的 rm/unlink 证明这条红线 */
  rm?: (...a: unknown[]) => Promise<unknown>
  unlink?: (...a: unknown[]) => Promise<unknown>
}

export interface PlannerDeps {
  spawn: PlanSpawn
  fs: PlanFs
  now: () => number
}

const defaultDeps: PlannerDeps = {
  spawn: realSpawn as unknown as PlanSpawn,
  fs: { writeFile: fsWriteFile, readFile: fsReadFile, mkdir: fsMkdir },
  now: () => Date.now()
}

/** 规划默认超时：带工具的 Agent 回合可能很长（对齐 agent-cli.ts 的 15 分钟量级），任务指定 600000ms */
export const DEFAULT_PLANNER_TIMEOUT_MS = 600_000

export type AiPlanAgent = 'claude' | 'codex'
export type AiPlanPhase = 'assemble' | 'spawn' | 'run' | 'read'

export interface PlanRunResult {
  ok: boolean
  error?: string
  phase?: AiPlanPhase
  exitCode?: number | null
  /** 诊断尾迹（各截 2000 字符；只在失败时随错误带上） */
  stdoutTail?: string
  stderrTail?: string
}

export interface PlanReadResult {
  ok: boolean
  /** plan.json 原始文本（schema 校验在渲染层 readChainJson） */
  raw?: string
  error?: string
}

// ===== 命令构建（纯函数，便于跨平台断言） =====

/** buildTaskInstruction 产出的指令要提到的工作区文件名（fake agent 校验 stdin 里确实带了它们） */
export const PLAN_WORKSPACE_FILES = ['requirement.md', 'context.json', 'spec.md'] as const

/**
 * 按已核实的 CLI 形态构建无头调用。win32 包 cmd.exe（.cmd 垫片限制），其余平台直接 spawn；
 * 任务指令返回后由调用方写入 stdin（不在 args 里）。
 */
export function buildAgentCommand(agent: AiPlanAgent, cliPath?: string): { file: string; args: string[]; promptViaStdin: boolean } {
  const cli = (cliPath || '').trim() || (agent === 'claude' ? 'claude' : 'codex')
  if (agent === 'claude') {
    if (process.platform === 'win32') {
      // cliPath 若带空格无法进 cmd /c 一行式；默认名 'claude'（npm 垫片）不带空格，直接传路径的场景请用无空格目录
      return { file: 'cmd.exe', args: ['/d', '/s', '/c', `${cli} -p --allowedTools "Read,Glob,Grep,Write,Edit" --permission-mode acceptEdits`], promptViaStdin: true }
    }
    return { file: cli, args: ['-p', '--allowedTools', 'Read,Glob,Grep,Write,Edit', '--permission-mode', 'acceptEdits'], promptViaStdin: true }
  }
  if (process.platform === 'win32') {
    return { file: 'cmd.exe', args: ['/d', '/s', '/c', `${cli} exec --skip-git-repo-check --sandbox workspace-write -`], promptViaStdin: true }
  }
  return { file: cli, args: ['exec', '--skip-git-repo-check', '--sandbox', 'workspace-write', '-'], promptViaStdin: true }
}

/** 规划任务指令：告诉 Agent 读工作区三文件、查证本机真实情况、按契约写 plan.json、有 feedback.md 则修订 */
export function buildTaskInstruction(agent: AiPlanAgent): string {
  const name = agent === 'claude' ? 'Claude Code' : 'Codex'
  return [
    `你是「AI 编排」的规划基座（${name}，本机无头模式）。当前工作目录就是规划工作区。请依次完成：`,
    `1. 读取工作区里的三个文件：${PLAN_WORKSPACE_FILES[0]}（用户需求）、${PLAN_WORKSPACE_FILES[1]}（岛侧现状上下文，JSON）、${PLAN_WORKSPACE_FILES[2]}（输出契约与 schema）。`,
    '2. 你运行在本机、有真实系统访问能力：需要时用只读手段核实工作目录、仓库、路径、命令是否真实存在，不要凭空编造路径或字段。',
    `3. 严格按 ${PLAN_WORKSPACE_FILES[2]} 的契约，把候选编排写入工作区根目录的 plan.json（UTF-8 原始 JSON 文本；不要 Markdown 围栏、不要额外说明文字）。`,
    '4. 若工作区存在 feedback.md，说明上一版 plan.json 被驳回：先读它，按其中的修改意见修订，再整体重写 plan.json。',
    '5. 只读取与写入工作区内的文件；不要发起网络请求，不要改动工作区之外的任何文件。'
  ].join('\n')
}

// ===== 工作区装配 =====

/** 三文件内容（纯函数可直测）：requirement/spec 由调用方给文本，context 即调用方给好的 JSON 文本 */
export function planWorkspaceFiles(input: { requirement: string; contextJson: string; specMd: string }): Record<'requirement.md' | 'context.json' | 'spec.md', string> {
  return {
    'requirement.md': `# 需求\n\n${input.requirement.trim()}\n`,
    'context.json': `${input.contextJson.trim()}\n`,
    'spec.md': `${input.specMd.trim()}\n`
  }
}

export interface WorkspaceInput { requirement: string; context: string; specMd: string }

/** 写出三文件（spec 由调用方生成后传入；主进程不 import 渲染层模块） */
export async function assembleWorkspace(dir: string, input: WorkspaceInput, deps: PlannerDeps = defaultDeps): Promise<void> {
  const files = planWorkspaceFiles({ requirement: input.requirement, contextJson: input.context, specMd: input.specMd })
  await deps.fs.mkdir(dir, { recursive: true })
  for (const [name, content] of Object.entries(files)) {
    await deps.fs.writeFile(join(dir, name), content, 'utf8')
  }
}

// ===== Agent 运行 =====

function killTree(child: PlanChild): void {
  try { child.kill('SIGKILL') } catch { /* 已退出 */ }
  // Windows 上 kill 只打得到直接子进程；Agent 可能再拉孙子进程，用 taskkill 清整棵树（agent-cli.ts 同款）
  if (child.pid != null && process.platform === 'win32') {
    try { realSpawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }) } catch { /* */ }
  }
}

const tail = (s: string): string => s.length > 2000 ? s.slice(-2000) : s

/**
 * 无头运行规划 Agent：cwd=工作区，任务指令走 stdin，等待退出（或超时杀树）。
 * CLI 不存在（ENOENT）与超时的错误文案由这里负责，调用方原样透传给渲染层。
 */
export async function runPlannerAgent(
  opts: { workspaceDir: string; agent: AiPlanAgent; cliPath?: string; timeoutMs?: number; instruction?: string },
  deps: PlannerDeps = defaultDeps
): Promise<PlanRunResult> {
  const cmd = buildAgentCommand(opts.agent, opts.cliPath)
  const instruction = opts.instruction ?? buildTaskInstruction(opts.agent)
  const timeoutMs = typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_PLANNER_TIMEOUT_MS
  return new Promise((resolve) => {
    let done = false
    const finish = (r: PlanRunResult): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(r)
    }
    let child: PlanChild
    try {
      child = deps.spawn(cmd.file, cmd.args, { cwd: opts.workspaceDir, windowsHide: true })
    } catch (e) {
      finish({ ok: false, error: `Agent 启动失败：${e instanceof Error ? e.message : String(e)}`, phase: 'spawn' })
      return
    }
    let out = ''
    let errOut = ''
    child.stdout?.on('data', (d) => { out += String(d); if (out.length > 8000) out = out.slice(-4000) })
    child.stderr?.on('data', (d) => { errOut += String(d); if (errOut.length > 8000) errOut = errOut.slice(-4000) })
    const timer = setTimeout(() => {
      killTree(child)
      finish({ ok: false, error: `Agent 超时（${Math.round(timeoutMs / 1000)}s），已终止进程树`, phase: 'run', stdoutTail: tail(out), stderrTail: tail(errOut) })
    }, timeoutMs)
    timer.unref?.()
    child.on('error', (e) => {
      // spawn 失败：ENOENT = 本机没有这个 CLI（win32 包 cmd.exe 时 cmd 自身缺失或 cliPath 指了不存在的可执行文件）
      const code = (e as NodeJS.ErrnoException).code
      const cliName = (opts.cliPath || '').trim() || opts.agent
      finish(code === 'ENOENT'
        ? { ok: false, error: `未找到 ${cliName}，请安装或改用另一个 Agent`, phase: 'spawn' }
        : { ok: false, error: `Agent 启动失败：${e.message}`, phase: 'spawn' })
    })
    child.on('close', (code) => {
      if (code !== 0 && code !== null) {
        finish({ ok: false, error: `Agent 非零退出（code ${code}）：${tail(errOut) || '无 stderr'}`, phase: 'run', exitCode: code, stdoutTail: tail(out), stderrTail: tail(errOut) })
        return
      }
      finish({ ok: true, exitCode: code })
    })
    // 指令一律走 stdin（杜绝引号转义/命令行注入）；stdin 缺失时宁可失败也不降级拼命令行
    if (child.stdin) {
      // Agent 提前退出时 write 会触发 EPIPE——吞掉即可，close/error 分支负责结果
      child.stdin.on('error', () => { /* EPIPE 属正常：Agent 已退出 */ })
      child.stdin.write(instruction)
      child.stdin.end()
    } else {
      killTree(child)
      finish({ ok: false, error: 'Agent 子进程缺少 stdin，无法安全传递任务指令（指令绝不拼进命令行）', phase: 'spawn' })
    }
  })
}

// ===== 结果摄取 =====

/** 读回 plan.json：不存在/坏 JSON 都给清晰错误（schema 校验在渲染层 readChainJson，这里只验 JSON 合法性） */
export async function readPlanResult(workspaceDir: string, deps: PlannerDeps = defaultDeps): Promise<PlanReadResult> {
  let raw: string
  try {
    raw = await deps.fs.readFile(join(workspaceDir, 'plan.json'), 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return { ok: false, error: `工作区还没有 plan.json（${workspaceDir}）；Agent 可能没写输出、中途失败或超时` }
    }
    return { ok: false, error: `plan.json 读取失败：${e instanceof Error ? e.message : String(e)}` }
  }
  try {
    JSON.parse(raw)
  } catch {
    return { ok: false, error: 'plan.json 不是合法 JSON（文件已原样保留，可按 feedback 修复后重试）' }
  }
  return { ok: true, raw }
}

// ===== 修复回路 =====

/** 修复回路：写 feedback.md → 重跑 Agent（指令自带「读 feedback 修订」）→ 读回 plan.json；轮次由调用方控制 */
export async function runRepair(
  workspaceDir: string,
  feedbackMd: string,
  opts: { agent: AiPlanAgent; cliPath?: string; timeoutMs?: number; instruction?: string },
  deps: PlannerDeps = defaultDeps
): Promise<PlanRunResult & PlanReadResult> {
  try {
    await deps.fs.writeFile(join(workspaceDir, 'feedback.md'), `${feedbackMd.trim()}\n`, 'utf8')
  } catch (e) {
    return { ok: false, error: `feedback.md 写入失败：${e instanceof Error ? e.message : String(e)}`, phase: 'assemble' }
  }
  const run = await runPlannerAgent({ ...opts, workspaceDir }, deps)
  if (!run.ok) return run
  const read = await readPlanResult(workspaceDir, deps)
  return read.ok ? { ok: true, raw: read.raw, exitCode: run.exitCode } : { ok: false, error: read.error, phase: 'read' }
}

// ===== 并发防护（IPC handler 用：同一时刻只允许一个规划工作区在跑，进行中再调直接拒绝） =====

let planInFlight = false

export function superAiPlanBusy(): boolean {
  return planInFlight
}

/** 占住规划槽位跑 fn；结束（含抛错）必释放。plan 与 repair 共用同一槽位（都在改同一个工作区状态面） */
export async function withSuperAiPlanSlot<T>(fn: () => Promise<T>): Promise<T> {
  planInFlight = true
  try {
    return await fn()
  } finally {
    planInFlight = false
  }
}
