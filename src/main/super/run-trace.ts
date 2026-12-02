// L3-B 统一 Run Trace：把一轮运行的分散事实合并成可查询视图。
// 输入全部由调用方（index.ts）从既有 store 取出，本函数纯逻辑、永不抛错（raw-node 可直测）。
//
// 诚实边界：
// - 上游 fact 不携带 runId，只能按「规则」关联——factsScope 恒为 'rule'，UI 不得说成单轮事实；
// - 没有验证证据 → partial 并写明"没有独立验证"；运行未结束 → partial 并写明"运行未结束"；
// - 两边都没找到 → unknown，不伪造空 trace 的"完整"。

import type {
  SuperDecisionRecord,
  SuperEvaluationBundle,
  SuperEvaluationCheck,
  SuperFactPulse,
  SuperHistoryItem,
  SuperRunPlanRef,
  SuperRunTrace,
  SuperVerifyResult,
  SuperWork
} from '../../shared/protocol'

export interface RunTraceInput {
  provider: string
  runId: number
  work?: SuperWork | null
  history?: SuperHistoryItem | null
  evidence?: SuperVerifyResult | null
  plan?: SuperRunPlanRef | null
  decisions: SuperDecisionRecord[]
  facts: SuperFactPulse[]
}

const byTime = <T extends { at?: number | null }>(a: T, b: T): number => (a.at ?? 0) - (b.at ?? 0)

/** 证据 → 统一验收包：每类检查逐条列出，整体状态沿用验证门三态（skip 归一为 skipped）。 */
export function evaluationOf(evidence: SuperVerifyResult | undefined | null, runId: number): SuperEvaluationBundle | undefined {
  if (!evidence) return undefined
  const checks: SuperEvaluationCheck[] = []
  ;(evidence.commands || []).forEach((c, i) => checks.push({
    id: `cmd-${i}`, kind: 'command', label: c.command, state: c.exitCode === 0 ? 'passed' : 'failed'
  }))
  ;(evidence.artifacts || []).forEach((a, i) => checks.push({
    id: `artifact-${i}`, kind: 'artifact', label: a.path, state: a.exists ? 'passed' : 'failed'
  }))
  ;(evidence.jsonArtifacts || []).forEach((j, i) => checks.push({
    id: `json-${i}`, kind: 'schema', label: j.path, state: j.valid ? 'passed' : 'failed'
  }))
  ;(evidence.readback || []).forEach((r, i) => checks.push({
    id: `readback-${i}`, kind: 'readback', label: r.command, state: r.found ? 'passed' : 'failed'
  }))
  if (evidence.git?.used) checks.push({ id: 'git', kind: 'git', label: 'Git 窗口', state: 'unknown' })
  const state = evidence.state === 'pass' ? 'passed' : evidence.state === 'fail' ? 'failed' : evidence.state === 'skip' ? 'skipped' : 'unknown'
  return { state, checks, evidenceRefs: [`verify:${runId}`] }
}

export function buildRunTrace(input: RunTraceInput): SuperRunTrace {
  const work = input.work || null
  const history = input.history || null
  const rule = String(work?.rule || history?.rule || '')
  const state = work?.state || (history?.outcome ?? 'unknown')
  const notes: string[] = []
  let completeness: SuperRunTrace['completeness'] = 'partial'
  if (!rule) {
    completeness = 'unknown'
    notes.push('找不到这一轮的规则归属（可能已被清理或来自未知提供方）')
  } else if (!work && !history) {
    completeness = 'unknown'
    notes.push('快照里没有这一轮（可能超出历史窗口或提供方已断开）')
  } else if (work && !history) {
    notes.push('运行尚未结束：证据与终态可能还不存在')
  }
  if (rule && !input.evidence) notes.push('没有独立验证证据（规则未启用验证门，或岛离线错过窗口）')
  if (completeness !== 'unknown' && history && input.evidence) completeness = 'complete'
  const evaluation = evaluationOf(input.evidence, input.runId)
  return {
    provider: input.provider,
    runId: input.runId,
    rule,
    state,
    agent: work?.agent ?? history?.agent ?? null,
    lane: work?.lane ?? history?.lane ?? null,
    finishedAt: history?.finishedAt ?? null,
    ...(input.plan ? { plan: input.plan } : {}),
    ...(input.evidence ? { evidence: input.evidence } : {}),
    ...(evaluation ? { evaluation } : {}),
    decisions: [...(input.decisions || [])].sort(byTime),
    facts: [...(input.facts || [])].sort((a, b) => a.seq - b.seq),
    factsScope: 'rule',
    completeness,
    notes
  }
}
