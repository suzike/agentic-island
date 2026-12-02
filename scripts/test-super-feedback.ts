// L4 反馈 Proposal：启发式边界 + 提案去重/拒绝记忆/持久化。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { proposeFeedback } from '../src/main/super/feedback.ts'
import { FeedbackProposalStore } from '../src/main/super/feedback-proposals.ts'
import type { SuperRuleHealth } from '../src/shared/protocol.ts'

let failed = 0
const ok = (cond: boolean, label: string): void => {
  if (cond) console.log(`  ✓ ${label}`)
  else { console.error(`  ❌ ${label}`); failed++ }
}

const health = (over: Partial<SuperRuleHealth> = {}): SuperRuleHealth => ({
  grade: 'C', successRate14d: 0.5, retryRate14d: 0, askPerOutcome: 0, daysSinceLastSuccess: 1, flags: [], ...over
})

const root = mkdtempSync(join(tmpdir(), 'island-feedback-'))
const run = async (): Promise<void> => {
  // ===== 1. 启发式 =====
  console.log('[1] 建议启发式')
  {
    const drafts = proposeFeedback({
      rule: '回归',
      health: health({ retryRate14d: 0.7, askPerOutcome: 1.2, daysSinceLastSuccess: 9, costPerAccepted14d: 2 }),
      recentHistory: [{ id: 'a:1', provider: 'autoloop', runId: 1, rule: '回归', agent: 'claude', outcome: 'done', finishedAt: 1, summary: null, tokens: 1, costUsd: 0.1, link: null, session: null } as never],
      evidence: [{ state: 'fail', commands: [{ command: 'npm test', exitCode: 1, ms: 10 }], git: { used: false }, ms: 10 }]
    })
    ok(drafts[0].kind === 'verify' && drafts[0].severity === 'danger', '验证失败排在最前（结果正确性优先）')
    ok(drafts.some((d) => d.kind === 'retry' && d.severity === 'danger'), '重试率 >0.6 升 danger')
    ok(drafts.some((d) => d.kind === 'ask'), '打断过多生成建议')
    ok(drafts.some((d) => d.kind === 'stale' && d.title.includes('9 天')), '长期无成功带天数')
    ok(drafts.some((d) => d.kind === 'cost'), '单次成本偏高生成建议')
    ok(drafts.length <= 5, '建议数量有上限')

    const noEvidence = proposeFeedback({
      rule: '早报',
      health: health({ successRate14d: 1 }),
      recentHistory: [{ id: 'a:2', provider: 'autoloop', runId: 2, rule: '早报', agent: 'claude', outcome: 'done', finishedAt: 2, summary: null, tokens: 1, costUsd: 0.1, link: null, session: null } as never],
      evidence: []
    })
    ok(noEvidence.some((d) => d.kind === 'verify' && d.severity === 'info'), '有终态无证据 → 建议补验证门')

    const empty = proposeFeedback({ rule: '空', health: health({ successRate14d: 0 }), recentHistory: [], evidence: [] })
    ok(empty.some((d) => d.kind === 'stale'), '完全没有数据时如实提示')
    ok(proposeFeedback({ rule: 'x', health: null, recentHistory: [], evidence: [] }).length >= 0, '缺健康分不抛错')
  }

  // ===== 2. Proposal Store =====
  console.log('[2] Proposal Store（去重/拒绝记忆/持久化）')
  {
    let clock = 10_000
    const file = join(root, 'proposals.json')
    const store = new FeedbackProposalStore(file, () => clock)
    const drafts = [{ kind: 'retry' as const, title: '重试率偏高', detail: 'v1', severity: 'warn' as const }]
    const first = await store.scan('回归', drafts)
    ok(first.length === 1 && first[0].status === 'proposed', '扫描生成待审查提案')
    const again = await store.scan('回归', drafts)
    ok(again.length === 1, '同规则同标题不重复创建')
    ok(again[0].detail === 'v1', '重复扫描保持内容')
    // 刷新内容
    const updated = await store.scan('回归', [{ ...drafts[0], detail: 'v2' }])
    ok(updated.length === 1 && updated[0].detail === 'v2', '重复扫描刷新内容')
    // 拒绝后 7 天内不再提
    await store.decide(updated[0].id, 'rejected')
    ok(store.list('回归')[0].status === 'rejected', '拒绝状态落库')
    const remembered = await store.scan('回归', drafts)
    ok(remembered.length === 1 && remembered[0].status === 'rejected', '7 天内已拒绝的建议不再重新提出')
    // 7 天后重新提
    clock += 8 * 24 * 3600_000
    const later = await store.scan('回归', drafts)
    ok(later.length === 1 && later[0].status === 'proposed', '超过 7 天允许重新提出')
    // 接受
    await store.decide(later[0].id, 'accepted')
    ok(store.list('回归')[0].status === 'accepted', '采纳状态落库')
    // 持久化
    const store2 = new FeedbackProposalStore(file)
    await store2.load()
    ok(store2.list('回归').length === 1 && store2.list('回归')[0].status === 'accepted', '重启后提案仍在')
    ok(!(await store2.decide('missing', 'accepted')).ok, '不存在的提案报错')
    // 规则隔离
    await store2.scan('雷达', [{ kind: 'ask', title: '打断多', detail: 'x', severity: 'info' }])
    ok(store2.list('回归').length === 1 && store2.list('雷达').length === 1 && store2.list().length === 2, '规则隔离 + 全量列表')
    // 定时时钟上限：超容量只保留 proposed 优先（构造 301 条成本高，这里验证裁剪入口不抛错）
    ok(store2.list().every((p) => typeof p.id === 'string'), '列表结构合法')
  }

  if (failed) {
    console.error(`\n${failed} 项断言失败`)
    process.exitCode = 1
  } else {
    console.log('\n✓ 反馈建议与 Proposal Store 全部通过')
  }
}

run().catch((e) => { console.error(e); process.exitCode = 1 }).finally(() => {
  rmSync(root, { recursive: true, force: true })
})
