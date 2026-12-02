// L3-B 统一 Run Trace：合并顺序、完整性、诚实标注（规则级事实 / 无证据 / 未结束）。
import assert from 'node:assert/strict'
import { buildRunTrace } from '../src/main/super/run-trace.ts'
import type { SuperDecisionRecord, SuperFactPulse, SuperHistoryItem, SuperWork } from '../src/shared/protocol.ts'

let failed = 0
const ok = (cond: boolean, label: string): void => {
  if (cond) console.log(`  ✓ ${label}`)
  else { console.error(`  ❌ ${label}`); failed++ }
}

const history: SuperHistoryItem = {
  id: 'autoloop:7', provider: 'autoloop', runId: 7, rule: '回归', agent: 'claude',
  outcome: 'done', finishedAt: 5000, summary: '完成', tokens: 100, costUsd: 0.01, link: null, session: null
}
const work: SuperWork = {
  id: 'autoloop:8', provider: 'autoloop', runId: 8, rule: '回归', lane: null, agent: 'claude',
  state: 'claimed', attempts: 1, error: null, summary: null, manual: false, stopping: false, notBefore: null, link: null, session: null
}
const decisions: SuperDecisionRecord[] = [
  { at: 3000, provider: 'autoloop', rule: '回归', cardId: 2, action: 'answer', choice: 0 },
  { at: 1000, provider: 'autoloop', rule: '回归', cardId: 1, action: 'resolve', text: '无需决定' }
]
const facts: SuperFactPulse[] = [
  { provider: 'autoloop', seq: 12, type: 'finish', at: 5000, rule: '回归' },
  { provider: 'autoloop', seq: 9, type: 'started', at: 1000, rule: '回归' }
]

// 1) 完整：终态 + 证据 + 计划
const t1 = buildRunTrace({
  provider: 'autoloop', runId: 7, history, decisions, facts,
  evidence: {
    state: 'pass',
    commands: [{ command: 'npm test', exitCode: 0, ms: 2000 }],
    artifacts: [{ path: 'results/report.html', exists: true, size: 100 }],
    jsonArtifacts: [{ path: 'results/report.json', valid: true }],
    readback: [{ command: 'Get-Status', expect: '已完成', found: true, exitCode: 0, ms: 10 }],
    git: { used: true, from: 'aaa', to: 'bbb' },
    ms: 2000
  },
  plan: { planId: 'nightly', revision: 2, hash: 'abcd1234' }
})
ok(t1.completeness === 'complete' && t1.notes.length === 0, '终态 + 证据 + 计划 → complete 且无告警')
ok(t1.state === 'done' && t1.agent === 'claude' && t1.finishedAt === 5000, '身份字段来自历史')
ok(t1.plan?.revision === 2 && t1.evidence?.state === 'pass', '计划版本与证据保留')
ok(t1.evaluation?.state === 'passed' && t1.evaluation.checks.length === 5, '统一验收包：通过 + 5 项检查（命令/产物/JSON/读回/git）')
ok(t1.evaluation.checks.map((c) => c.kind).join(',') === 'command,artifact,schema,readback,git', '验收包检查类型顺序稳定')
ok(t1.factsScope === 'rule', '事实范围恒为规则级（不伪装单轮）')
ok(t1.decisions.map((d) => d.at).join(',') === '1000,3000', '裁决按时间正序')
ok(t1.facts.map((f) => f.seq).join(',') === '9,12', '事实按 seq 正序')

// 2) 运行中：只有 work
const t2 = buildRunTrace({ provider: 'autoloop', runId: 8, work, decisions: [], facts: [] })
ok(t2.completeness === 'partial' && t2.state === 'claimed', '运行中 → partial')
ok(t2.notes.some((n) => n.includes('运行尚未结束')), '标注运行尚未结束')
ok(t2.notes.some((n) => n.includes('没有独立验证证据')), '标注没有独立验证')

// 3) 只有历史、没有证据
const t3 = buildRunTrace({ provider: 'autoloop', runId: 7, history, decisions: [], facts: [] })
ok(t3.completeness === 'partial' && t3.notes.some((n) => n.includes('没有独立验证证据')), '缺少证据 → partial 且明示')
ok(t2.evaluation === undefined && t3.evaluation === undefined, '无证据时不伪造验收包')

// 4) 快照里没有这一轮
const t4 = buildRunTrace({ provider: 'office', runId: 99, decisions: [], facts: [] })
ok(t4.completeness === 'unknown' && t4.notes.length > 0, '找不到归属 → unknown 且带原因')
ok(t4.rule === '' && t4.state === 'unknown', 'unknown 时不伪造规则/状态')

// 5) 匿名/畸形输入永不抛错
const t5 = buildRunTrace({ provider: '', runId: 0, decisions: [], facts: [] })
ok(t5.completeness === 'unknown', '空输入不抛错')

if (failed) {
  console.error(`\n${failed} 项断言失败`)
  process.exitCode = 1
} else {
  console.log('\n✓ Run Trace 全部通过')
}
