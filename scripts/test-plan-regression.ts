// 固定计划评测集：6 类真实场景的候选计划必须能解析、编译、给出稳定的风险分级。
// 纯离线（不调用 Agent/LLM）；用于计划模板、编译器、风险判断的回归对照。
import assert from 'node:assert/strict'
import { extractPlanReply, extractBundleReply } from '../src/renderer/src/logic/aiOrchestrator.ts'
import { assessPlanRisk } from '../src/shared/plan-risk.ts'
import { compilePlanToAutoloop } from '../src/shared/plan-compiler.ts'
import type { AutoloopRules, SuperVerifyConfig } from '../src/shared/protocol.ts'

const base: AutoloopRules = {
  sources: { github: { name: 'GitHub' }, shop: { name: '业务系统' }, polarion: { name: 'Polarion' } },
  agents: {
    claude: { name: 'Claude Code', worker: 'this-pc', use: 'claude', access: 'edit' },
    reader: { name: 'Reader', worker: 'this-pc', use: 'command', command: ['reader'], access: 'read' },
    admin: { name: 'Admin', worker: 'this-pc', use: 'command', command: ['admin'], access: 'full' }
  },
  rules: []
}
const verify: SuperVerifyConfig = { enabled: true, commands: ['npm test'], artifacts: ['results/report.html'], jsonArtifacts: ['results/report.json'] }
const cases: Array<{
  id: string
  title: string
  rule: Record<string, unknown>
  verify?: SuperVerifyConfig
  expectRisk: 'low' | 'medium' | 'high'
  expectChecks: number
}> = [
  {
    id: 'nightly-regression',
    title: '夜间回归守夜（读报告/失败出卡/验证）',
    rule: { name: '夜间回归', when: { cron: '0 22 * * *' }, to: 'claude', cwd: '~/mbd', prompt: '检查两份回归报告，按提交号汇合；缺报告先提问。', channels: ['feishu'] },
    verify,
    expectRisk: 'medium',
    expectChecks: 4
  },
  {
    id: 'web-delivery',
    title: 'Web/TS 交付链（实现/typecheck/test/build）',
    rule: { name: '交付链', when: { source: 'github', types: ['issues.opened'] }, to: 'claude', cwd: '~/web', skill: 'deliver-issue' },
    verify: { enabled: true, commands: ['npm run typecheck', 'npm test', 'npm run build'] },
    expectRisk: 'medium',
    expectChecks: 4
  },
  {
    id: 'mbd-long-run',
    title: 'MBD 长任务（30 分钟仿真，无验证门）',
    rule: { name: '仿真回归', when: { source: 'shop', types: ['sim.fail'] }, to: 'claude', cwd: '~/mbd', group: 'matlab-license', tell: 'needed' },
    expectRisk: 'medium',
    expectChecks: 0
  },
  {
    id: 'polarion-radar',
    title: 'Polarion 需求雷达（只读分析 + 通知）',
    rule: { name: '需求雷达', when: { cron: '0 9 * * 1' }, to: 'reader', cwd: '~/requirements', channels: ['feishu'] },
    expectRisk: 'medium',
    expectChecks: 0
  },
  {
    id: 'daily-brief',
    title: '每日简报（只读 + 通知）',
    rule: { name: '早报', when: { cron: '0 8 * * *' }, to: 'reader', cwd: '~/notes' },
    expectRisk: 'low',
    expectChecks: 0
  },
  {
    id: 'full-access',
    title: '完全权限规则（高风险对照）',
    rule: { name: '高危操作', when: { source: 'shop', types: ['order.*'] }, to: 'admin', cwd: '~/shop', channels: ['feishu'], emits: { source: 'shop', types: ['order.done'] } },
    expectRisk: 'high',
    expectChecks: 0
  }
]

const fenced = (v: unknown): string => '```json\n' + JSON.stringify(v, null, 2) + '\n```'
let failed = 0
const ok = (cond: boolean, label: string): void => {
  if (cond) console.log(`  ✓ ${label}`)
  else { console.error(`  ❌ ${label}`); failed++ }
}

console.log('固定计划评测集（离线：解析 → 编译 → 风险分级）')
for (const c of cases) {
  const doc = { sources: {}, agents: {}, rules: [c.rule], ...(c.verify ? { verify: c.verify } : {}) }
  const reply = extractPlanReply(fenced({ rationale: c.title, ...doc }))
  if (!reply.ok) { ok(false, `${c.id}：解析失败 ${reply.error}`); continue }
  const plan = reply.plan!
  const compiled = compilePlanToAutoloop(plan)
  const risk = assessPlanRisk(c.rule as never, base, c.verify)
  ok(compiled.ok && (compiled.rules?.length || 0) === 1, `${c.id}：解析 + 编译通过`)
  ok(plan.evaluation.checks.length === c.expectChecks, `${c.id}：验收检查 ${plan.evaluation.checks.length} 项（期望 ${c.expectChecks}）`)
  ok(risk.level === c.expectRisk, `${c.id}：风险 ${risk.level}（期望 ${c.expectRisk}）`)
  ok(Array.isArray(risk.rows) && risk.rows.length === 6, `${c.id}：风险摘要 6 行`)
}

// 多规则 Bundle 对照：两份报告并行读取（独立规则），必须能编译成两条
const bundle = extractBundleReply(fenced({
  rationale: '报告 A/B 各自独立读取，按提交号人工/后续规则汇合',
  rules: [
    { name: '读报告A', when: { source: 'shop', types: ['report.a'] }, to: 'reader', cwd: '~/reports', prompt: '读取报告 A 并输出摘要 JSON。' },
    { name: '读报告B', when: { source: 'shop', types: ['report.b'] }, to: 'reader', cwd: '~/reports', prompt: '读取报告 B 并输出摘要 JSON。' }
  ],
  verify: { enabled: true, commands: [], jsonArtifacts: ['results/a.json', 'results/b.json'] }
}))
ok(bundle.ok && bundle.doc.rules.length === 2, 'bundle 对照：两条独立规则')
ok(bundle.ok && (compilePlanToAutoloop(bundle.plan).rules?.length || 0) === 2, 'bundle 对照：编译回两条规则')
ok(bundle.ok && bundle.plan.evaluation.checks.some((c) => c.kind === 'git'), 'bundle 对照：验收包含 git 证据')

if (failed) {
  console.error(`\n固定评测集：${failed} 项失败`)
  process.exitCode = 1
} else {
  console.log('\n✓ 固定计划评测集全部通过（7 个场景）')
}
