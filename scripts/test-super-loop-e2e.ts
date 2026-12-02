// 新循环端到端（离线集成）：多规则 Bundle → 编译 → 计划版本部署 → 规则绑定
// → Run Trace（计划/证据/裁决/规则级事实）→ EvaluationBundle → 反馈 Proposal。
// 不调用 Agent/网络；模拟的是真实数据结构，验证"链路是通的"。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildBundle, readChainBundleJson } from '../src/renderer/src/logic/chainComposer.ts'
import { compilePlanToAutoloop, planFromRuleBundle } from '../src/shared/plan-compiler.ts'
import { planHash } from '../src/shared/plan-compiler.ts'
import { PlanStore } from '../src/main/super/orchestration/plan-store.ts'
import { PlanBindingStore } from '../src/main/super/orchestration/plan-bindings.ts'
import { buildRunTrace } from '../src/main/super/run-trace.ts'
import { proposeFeedback } from '../src/main/super/feedback.ts'
import { FeedbackProposalStore } from '../src/main/super/feedback-proposals.ts'
import type { AutoloopRules, SuperHistoryItem } from '../src/shared/protocol.ts'

let failed = 0
const ok = (cond: boolean, label: string): void => {
  if (cond) console.log(`  ✓ ${label}`)
  else { console.error(`  ❌ ${label}`); failed++ }
}

const base: AutoloopRules = {
  sources: { shop: { name: '业务系统' } },
  agents: { reader: { name: 'Reader', worker: 'this-pc', use: 'command', command: ['reader'], access: 'read' } },
  rules: []
}
const rule = (name: string, type: string) => ({ name, when: { source: 'shop', types: [type] }, to: 'reader', cwd: '~/reports', prompt: `读取 ${name}` })
const history = (runId: number, ruleName: string, outcome: SuperHistoryItem['outcome']): SuperHistoryItem => ({
  id: `autoloop:${runId}`, provider: 'autoloop', runId, rule: ruleName, lane: null, agent: 'reader',
  outcome, finishedAt: 1000 + runId, summary: outcome, tokens: 10, costUsd: 0.01, link: null, session: null
})

const root = mkdtempSync(join(tmpdir(), 'island-loop-e2e-'))
const run = async (): Promise<void> => {
  // 1. Bundle → 计划 → 编译
  const bundleDoc = readChainBundleJson(JSON.stringify({
    rules: [rule('读报告A', 'report.a'), rule('读报告B', 'report.b')],
    verify: { enabled: true, commands: [], jsonArtifacts: ['results/a.json', 'results/b.json'] }
  }))
  const built = buildBundle(base, bundleDoc)
  ok(built.rules.length === 2, 'Bundle 合并出两条规则')
  const plan = planFromRuleBundle({ rules: built.rules, verify: built.verify }, { planId: 'nightly-reports', now: 1 })
  const compiled = compilePlanToAutoloop(plan)
  ok(compiled.ok && compiled.rules?.length === 2, '计划编译回两条规则')

  // 2. Plan Store 部署 + 绑定
  const store = new PlanStore(join(root, 'plans'), () => 1000)
  const hash = planHash(plan)
  const planWithArtifact = {
    ...plan,
    compiledArtifacts: compiled.rules ? [{ target: 'autoloop-rules' as const, rules: compiled.rules, verify: compiled.verify, hash: compiled.hash }] : []
  }
  const saved = await store.save(planWithArtifact, hash)
  ok(saved.ok, '计划 rev1 落盘并读回核对')
  const marked = await store.mark('nightly-reports', 1, 'deployed', { ruleNames: ['读报告A', '读报告B'] })
  ok(marked.ok && marked.manifest.revisions[0].ruleNames?.length === 2, '部署记录规则名')
  const bindings = new PlanBindingStore(join(root, 'plan-bindings.json'), () => 1000)
  await bindings.bind('读报告A', 'nightly-reports', 1, hash)
  await bindings.bind('读报告B', 'nightly-reports', 1, hash)
  const bindings2 = new PlanBindingStore(join(root, 'plan-bindings.json'))
  await bindings2.load()
  ok(bindings2.get('读报告A')?.planId === 'nightly-reports' && bindings2.get('读报告B')?.revision === 1, '两条规则绑定同一计划版本')

  // 3. 运行追踪 + 验收包（成功）
  const binding = bindings2.get('读报告A')!
  const trace = buildRunTrace({
    provider: 'autoloop', runId: 7,
    history: history(7, '读报告A', 'done'),
    plan: { planId: binding.planId, revision: binding.revision, hash: binding.hash },
    evidence: {
      state: 'pass', git: { used: true, from: 'a', to: 'b' },
      jsonArtifacts: [{ path: 'results/a.json', valid: true }, { path: 'results/b.json', valid: true }],
      ms: 100
    },
    decisions: [{ at: 1, provider: 'autoloop', rule: '读报告A', cardId: 1, action: 'answer', choice: 0 }],
    facts: [{ provider: 'autoloop', seq: 9, type: 'finish', at: 1000, rule: '读报告A' }]
  })
  ok(trace.completeness === 'complete', '运行追踪完整（终态 + 证据 + 计划）')
  ok(trace.plan?.planId === 'nightly-reports' && trace.evaluation?.state === 'passed', '追踪带计划版本且验收通过')
  ok(trace.evaluation?.checks.filter((c) => c.kind === 'schema').length === 2, '验收包包含两条 JSON 产物检查')
  ok(trace.decisions.length === 1 && trace.facts.length === 1, '裁决与规则级事实都在追踪里')

  // 4. 反馈建议：成功 + 高重试 → 仍给出重试建议，但无验证失败建议
  const draftsOk = proposeFeedback({
    rule: '读报告A',
    health: { grade: 'C', successRate14d: 0.8, retryRate14d: 0.5, askPerOutcome: 0, daysSinceLastSuccess: 1, flags: [] },
    recentHistory: [history(7, '读报告A', 'done')],
    evidence: [trace.evidence!]
  })
  ok(draftsOk.some((d) => d.kind === 'retry'), '高重试生成重试建议')
  ok(!draftsOk.some((d) => d.kind === 'verify' && d.severity === 'danger'), '验证通过时不报验证失败')

  // 5. 失败路径：JSON 产物坏了 → 验收失败 → 反馈点名
  const failedTrace = buildRunTrace({
    provider: 'autoloop', runId: 8,
    history: history(8, '读报告B', 'done'),
    plan: { planId: 'nightly-reports', revision: 1, hash },
    evidence: {
      state: 'fail', git: { used: true, from: 'a', to: 'b' },
      jsonArtifacts: [{ path: 'results/b.json', valid: false, error: 'Unexpected token' }],
      ms: 80
    },
    decisions: [], facts: []
  })
  ok(failedTrace.evaluation?.state === 'failed', '坏 JSON → 验收失败')
  const draftsFail = proposeFeedback({
    rule: '读报告B',
    health: { grade: 'C', successRate14d: 0, retryRate14d: 0.5, askPerOutcome: 0, daysSinceLastSuccess: 2, flags: [] },
    recentHistory: [history(8, '读报告B', 'done')],
    evidence: [failedTrace.evidence!]
  })
  ok(draftsFail.some((d) => d.kind === 'verify' && d.severity === 'danger'), '失败证据生成验证失败建议')
  const storeFb = new FeedbackProposalStore(join(root, 'feedback.json'), () => 2000)
  const proposals = await storeFb.scan('读报告B', draftsFail)
  ok(proposals.some((p) => p.kind === 'verify' && p.status === 'proposed'), '反馈建议落库待审查')
  const rejectedId = proposals[0].id
  await storeFb.decide(rejectedId, 'rejected')
  ok(storeFb.list('读报告B').find((p) => p.id === rejectedId)?.status === 'rejected', '建议可拒绝且状态持久')

  // 6. 计划库读回：两份规则仍在同一 planId/revision
  const got = await store.get('nightly-reports', 1)
  ok(got.ok && got.plan.compiledArtifacts?.[0]?.rules.length === 2, '计划库读回含双规则编译产物')

  if (failed) {
    console.error(`\n${failed} 项断言失败`)
    process.exitCode = 1
  } else {
    console.log('\n✓ 新循环端到端（计划→部署→绑定→追踪→验收→反馈）全部通过')
  }
}
run().catch((e) => { console.error(e); process.exitCode = 1 }).finally(() => {
  rmSync(root, { recursive: true, force: true })
})
