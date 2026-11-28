// M4（v1.1 Polarion 需求闭环）第一批离线验证：需求 ID 提取纯逻辑 + 验证门打标。
// 覆盖：
// 1. extractRequirementIds：去重保序、上限 20、超长输入截断、混合文本边界、自定义 pattern、
//    非法/疑似回溯 pattern 回退默认（不抛错不挂死）。
// 2. requirementTagLine：单行文案、0 条/畸形输入返回 ''。
// 3. SuperVerifyGate：requirementIdPattern 配置的合法化与回退（setConfigs/getConfig）。
// 4. SuperVerifyGate 端到端：真实临时 git 仓库（命令经 runCommands 桩执行，不碰 PowerShell），
//    finish 证据组装点把工作卡+终态 summary 提取的需求 ID 挂进 SuperVerifyResult.requirementIds。
// 不连任何 Polarion/MCP——回写由 Agent 经 MCP 执行，岛只做只读打标。

import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { strict as assert } from 'node:assert'
import { DEFAULT_REQUIREMENT_ID_PATTERN, extractRequirementIds, requirementTagLine } from '../src/shared/polarion-ids.ts'
import { SuperVerifyGate } from '../src/main/super/verify-gate.ts'
import { captureBaseline, diffSinceBaseline } from '../src/main/git-baseline.ts'
import { normalizeAutoloopState } from '../src/main/autoloop-provider.ts'

let failed = 0
const ok = (cond: boolean, label: string): void => {
  if (cond) console.log(`  ✓ ${label}`)
  else { console.error(`  ❌ ${label}`); failed++ }
}
const timed = (fn: () => unknown): { ms: number; value: unknown } => {
  const t0 = Date.now()
  const value = fn()
  return { ms: Date.now() - t0, value }
}

async function main(): Promise<void> {
  // ===== 1. extractRequirementIds =====
  console.log('[1] extractRequirementIds（去重/保序/上限/截断/边界/回退）')
  {
    ok(DEFAULT_REQUIREMENT_ID_PATTERN === 'LPTM-\\d+', '默认形态是 LPTM-\\d+')
    ok(JSON.stringify(extractRequirementIds('实现 LPTM-965 与 LPTM-978，见 LPTM-965。')) === '["LPTM-965","LPTM-978"]', '去重且保序（首次出现序）')
    ok(JSON.stringify(extractRequirementIds('乱码 lptm-5 LPTM- LPTM-12ab XLPTM-9')) === '["LPTM-12","LPTM-9"]', '边界：小写不匹配、缺数字不匹配、截到字母、嵌入词内也取到（与正则语义一致）')
    const many = Array.from({ length: 30 }, (_, i) => `LPTM-${900 - i}`).join('、')
    const capped = extractRequirementIds(many)
    ok(capped.length === 20 && capped[0] === 'LPTM-900' && capped[19] === 'LPTM-881', '输出去重封顶 20 条且保序')

    // 超长输入截断：200k 之外的 ID 不采；全程毫秒级。
    const far = 'x'.repeat(210_000) + 'LPTM-777'
    let r = timed(() => extractRequirementIds(far))
    ok(JSON.stringify(r.value) === '[]' && r.ms < 2000, `超长无 ID 输入截断且快（${r.ms}ms）`)
    r = timed(() => extractRequirementIds(`${'y'.repeat(199_000)} LPTM-1 ${'z'.repeat(199_000)} LPTM-2`))
    ok(JSON.stringify(r.value) === '["LPTM-1"]' && r.ms < 2000, `200k 处截断：后面的 ID 不采（${r.ms}ms）`)

    // 疑似回溯形态：不探索、直接回退默认——就算文本里全是炮灰输入也毫秒级返回。
    const hay = `${'a'.repeat(50_000)}b LPTM-41`
    r = timed(() => extractRequirementIds(hay, '(a+)+$'))
    ok(JSON.stringify(r.value) === '["LPTM-41"]' && r.ms < 2000, `疑似回溯 pattern (a+)+$ 回退默认（${r.ms}ms）`)
    r = timed(() => extractRequirementIds(hay, 'a.*.*x'))
    ok(JSON.stringify(r.value) === '["LPTM-41"]' && r.ms < 2000, `相邻量词 a.*.*x 回退默认（${r.ms}ms）`)

    // 其余非法形态：编译失败/空/超长/零宽——回退默认或空，绝不抛错。
    ok(JSON.stringify(extractRequirementIds('非法 ( 回退默认 LPTM-3', '(')) === '["LPTM-3"]', '编译失败回退默认')
    ok(JSON.stringify(extractRequirementIds('空白 pattern 回退默认 LPTM-3', '   ')) === '["LPTM-3"]', '空白 pattern 回退默认')
    ok(JSON.stringify(extractRequirementIds('超长 pattern 回退默认 LPTM-3', `REQ-${'x'.repeat(201)}`)) === '["LPTM-3"]', '超长 pattern 回退默认')
    r = timed(() => extractRequirementIds('LPTM-9', '(?=LPTM)'))
    ok(JSON.stringify(r.value) === '[]' && r.ms < 2000, `零宽匹配不循环（${r.ms}ms）`)
    ok(JSON.stringify(extractRequirementIds('')) === '[]', '空文本返回空')
    ok(JSON.stringify(extractRequirementIds('没有需求号', undefined)) === '[]', 'pattern 缺省用默认形态')

    // 自定义 pattern：只取自己形态，且默认形态不再生效。
    ok(JSON.stringify(extractRequirementIds('REQ-7 与 LPTM-8 都在', 'REQ-\\d+')) === '["REQ-7"]', '自定义形态只取自定义 ID')
    ok(JSON.stringify(extractRequirementIds('REQ-7 与 REQ-12', ' REQ-\\d+ ')) === '["REQ-7","REQ-12"]', 'pattern 首尾空白被忽略')
    ok(JSON.stringify(extractRequirementIds('需求 ABC-5 与 ABC-9', 'ABC-[0-9]+')) === '["ABC-5","ABC-9"]', '字符类自定义形态可用')

    // 类型抗性：非字符串输入返回空。
    const evil = extractRequirementIds as unknown as (t: unknown, p?: unknown) => string[]
    ok(JSON.stringify(evil(null)) === '[]' && JSON.stringify(evil(42, 'LPTM-\\d+')) === '[]' && JSON.stringify(evil('LPTM-5', null)) === '["LPTM-5"]', '非字符串文本/pattern 不抛错')
  }

  // ===== 2. requirementTagLine =====
  console.log('[2] requirementTagLine（单行灰字文案）')
  {
    ok(requirementTagLine(['LPTM-965', 'LPTM-978']) === '需求 LPTM-965, LPTM-978', '「需求 A, B」单行文案')
    ok(requirementTagLine([]) === '', '0 条返回空串')
    ok(requirementTagLine(undefined as unknown as string[]) === '' && requirementTagLine(null as unknown as string[]) === '', '非数组返回空串')
    ok(requirementTagLine(['LPTM-1', '  ', undefined, 5].filter((x) => typeof x === 'string') as string[]) === '需求 LPTM-1', '空白项被过滤')
  }

  // ===== 3. verify 配置字段：合法化与回退 =====
  console.log('[3] SuperVerifyGate 配置 requirementIdPattern（合法化/回退）')
  {
    const gate = new SuperVerifyGate({})
    gate.setConfigs({ 闭环: { enabled: true, commands: ['echo 核验'], timeoutMs: 1000, requirementIdPattern: 'REQ-\\d+' } })
    let cfg = gate.getConfig('闭环')
    ok(cfg.requirementIdPattern === 'REQ-\\d+' && cfg.enabled && cfg.timeoutMs === 1000, '合法 pattern 原样保留')
    gate.setConfigs({ 闭环: { enabled: true, commands: ['echo 核验'], requirementIdPattern: 123 } as unknown as { requirementIdPattern?: string } })
    cfg = gate.getConfig('闭环')
    ok(cfg.requirementIdPattern === undefined, '非字符串 pattern 丢弃（提取器回退默认）')
    gate.setConfigs({ 闭环: { enabled: true, commands: ['echo 核验'] } })
    ok(gate.getConfig('闭环').requirementIdPattern === undefined, '缺省 pattern → undefined（提取器回退默认）')
    ok(JSON.stringify(gate.getConfig('不存在')) === '{"enabled":false,"commands":[]}', '未配置规则仍返回禁用默认')
  }

  // ===== 4. 端到端：finish 证据组装点打标（真实临时 git 仓库） =====
  console.log('[4] finish 证据组装点把需求 ID 挂进证据（真实临时仓库，命令走桩）')
  {
    const root = mkdtempSync(join(tmpdir(), 'island-m4-'))
    const repo = join(root, 'repo')
    const originalCwd = process.cwd()
    const env = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'no-global-config'), GIT_CEILING_DIRECTORIES: root }
    const savedEnv = new Map(Object.keys(env).map((k) => [k, process.env[k]]))
    const git = async (...args: string[]) => (await promisify(execFile)('git', args, { cwd: repo })).stdout.trim()
    try {
      mkdirSync(repo); process.chdir(root); Object.assign(process.env, env)
      await git('init', '--template=', '-b', 'main')
      writeFileSync(join(repo, 'a.txt'), 'one\n')
      await git('-c', 'user.name=Fixture', '-c', 'user.email=m4@example.invalid', 'add', 'a.txt')
      await git('-c', 'user.name=Fixture', '-c', 'user.email=m4@example.invalid', 'commit', '-m', 'base')

      let clock = Date.now()
      const provider = 'autoloop', rule = '需求交付闭环'
      const runCommands = async (commands: string[]) => commands.map((command) => ({ command, exitCode: 0, ms: 1 }))
      const gate = new SuperVerifyGate({ capture: captureBaseline, diff: diffSinceBaseline, now: () => clock, isTrustedLocal: () => true, runCommands })
      const data = (...runs: object[]) => normalizeAutoloopState({ runs }, clock)
      const cwdOf = () => repo

      // 第一轮：默认形态；工作卡与终态 summary 各带 ID，含重复——去重保序。
      gate.setConfigs({ [rule]: { enabled: true, commands: ['echo 读回核验'] } })
      await gate.observe(data({ id: 5, rule, state: 'claimed', summary: '实现 LPTM-965 与 LPTM-978，复查 LPTM-965。' }), provider, cwdOf)
      await gate.observe(data({ id: 5, rule, state: 'done', finishedAt: clock, summary: '交付 LPTM-978 完毕' }), provider, cwdOf)
      const ev = gate.evidenceOf(provider, 5)
      ok(ev?.state === 'pass' && ev.git.used === true, '验证命令通过，git 窗口成立')
      ok(JSON.stringify(ev?.requirementIds) === '["LPTM-965","LPTM-978"]', `证据带 requirementIds（去重保序）：${JSON.stringify(ev?.requirementIds)}`)
      ok(ev?.commands?.[0]?.command === 'echo 读回核验', '命令照常执行（打标不影响验证路径）')

      // 第二轮：自定义形态（配置变更只对下一轮生效）；LPTM 不再命中。
      clock += 5_000
      gate.setConfigs({ [rule]: { enabled: true, commands: ['echo 读回核验'], requirementIdPattern: 'REQ-\\d+' } })
      await gate.observe(data({ id: 6, rule, state: 'claimed', summary: '实现 REQ-1，顺便提到 LPTM-9。' }), provider, cwdOf)
      await gate.observe(data({ id: 6, rule, state: 'done', finishedAt: clock, summary: '交付 REQ-2 完毕' }), provider, cwdOf)
      const ev2 = gate.evidenceOf(provider, 6)
      ok(JSON.stringify(ev2?.requirementIds) === '["REQ-1","REQ-2"]', `自定义形态按配置生效：${JSON.stringify(ev2?.requirementIds)}`)

      // 第三轮：非法 pattern 回退默认；没有 ID 的轮次字段缺省（不给空数组）。
      clock += 5_000
      gate.setConfigs({ [rule]: { enabled: true, commands: ['echo 读回核验'], requirementIdPattern: '(' } })
      await gate.observe(data({ id: 7, rule, state: 'claimed', summary: '只提到 LPTM-3。' }), provider, cwdOf)
      await gate.observe(data({ id: 7, rule, state: 'done', finishedAt: clock, summary: '无需求号的一轮' }), provider, cwdOf)
      const ev3 = gate.evidenceOf(provider, 7)
      ok(JSON.stringify(ev3?.requirementIds) === '["LPTM-3"]', `非法 pattern 回退默认：${JSON.stringify(ev3?.requirementIds)}`)
      clock += 5_000
      await gate.observe(data({ id: 8, rule, state: 'claimed', summary: '与需求无关。' }), provider, cwdOf)
      await gate.observe(data({ id: 8, rule, state: 'done', finishedAt: clock, summary: '同样无关' }), provider, cwdOf)
      ok(gate.evidenceOf(provider, 8)?.requirementIds === undefined, '无 ID 轮次不挂 requirementIds（字段缺省）')
    } finally {
      process.chdir(originalCwd)
      for (const [k, v] of savedEnv) if (v === undefined) delete process.env[k]; else process.env[k] = v
      try { rmSync(root, { recursive: true, force: true }) } catch { /* 临时目录删不掉不碍事 */ }
    }
  }

  if (failed > 0) {
    console.error(`\n❌ test-super-polarion：${failed} 项断言失败`)
    process.exit(1)
  }
  console.log('\n✓ test-super-polarion 全部通过')
}

main().catch((e) => {
  console.error('❌ test-super-polarion 异常：', e)
  process.exit(1)
})
