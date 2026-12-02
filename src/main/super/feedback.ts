// L4 反馈建议启发式（纯逻辑，raw-node 可直载）：把健康分、最近验证证据和终态轮次
// 转成"可审查的优化建议"。边界（spec §6.9）：只生成 Proposal，绝不自动修改规则/提示词/验证门。
//
// 设计原则：每条建议必须给出来源数字（百分比/天数/失败命令），没有数据的维度不猜。

import type { SuperHistoryItem, SuperRuleHealth, SuperVerifyResult } from '../../shared/protocol'

export type FeedbackSeverity = 'info' | 'warn' | 'danger'

export interface FeedbackDraft {
  kind: 'retry' | 'ask' | 'stale' | 'verify' | 'cost' | 'general'
  title: string
  detail: string
  severity: FeedbackSeverity
}

export interface FeedbackInput {
  rule: string
  health?: SuperRuleHealth | null
  /** 最近终态轮（用于"最近验证失败/没有验证门"判断） */
  recentHistory?: SuperHistoryItem[]
  /** 与 recentHistory 对应的验证证据（可为空；顺序不限） */
  evidence?: SuperVerifyResult[]
}

const pct = (v: number): string => `${Math.round(v * 100)}%`

/** 从健康分与证据生成建议（最多 5 条，按严重度/固定顺序）。永不抛错。 */
export function proposeFeedback(input: FeedbackInput): FeedbackDraft[] {
  const out: FeedbackDraft[] = []
  const h = input.health || null
  const history = (input.recentHistory || []).filter((x) => !!x && !!x.outcome)
  const evidence = (input.evidence || []).filter((e): e is SuperVerifyResult => !!e)
  const outcomes = h ? h.successRate14d : 0
  // 验证失败优先于其它指标（结果正确性 > 效率）
  const failed = evidence.filter((e) => e.state === 'fail')
  if (failed.length > 0) {
    const cmds = failed.flatMap((e) => (e.commands || []).filter((c) => c.exitCode !== 0).map((c) => `${c.command}（exit ${c.exitCode}）`))
    out.push({
      kind: 'verify',
      severity: 'danger',
      title: `最近 ${failed.length} 轮验证失败`,
      detail: cmds.length
        ? `失败命令：${cmds.slice(0, 3).join('；')}${cmds.length > 3 ? `（另有 ${cmds.length - 3} 条）` : ''}。先修失败项，再考虑调整规则；验证门只做裁判，不改执行。`
        : '验证门判定失败但没有命令明细（可能来自外部读回或人工检查）。打开证据卡核对后再决定是否调整规则。'
    })
  }
  if (h) {
    if (h.retryRate14d > 0.3) {
      out.push({
        kind: 'retry',
        severity: h.retryRate14d > 0.6 ? 'danger' : 'warn',
        title: `重试率偏高 ${pct(h.retryRate14d)}`,
        detail: '检查规则依赖的验证命令、网络或接单程序是否稳定；必要时降低并发或给规则增加重试退避。改完规则/计划后需要重新审阅与部署。'
      })
    }
    if (h.askPerOutcome > 0.8) {
      out.push({
        kind: 'ask',
        severity: 'warn',
        title: `每产出打断 ${h.askPerOutcome.toFixed(1)} 次`,
        detail: '在规则 prompt 里补充边界条件（什么情况直接交付、什么情况才提问），或收窄 askFirst 的触发面。建议只代表优化方向，不会自动改写 prompt。'
      })
    }
    if (h.daysSinceLastSuccess !== null && h.daysSinceLastSuccess >= 7) {
      out.push({
        kind: 'stale',
        severity: 'danger',
        title: `${h.daysSinceLastSuccess} 天没有成功产出`,
        detail: '确认事件来源仍在线、cwd 仍存在、接单程序可领取；长期无成功也可能是触发条件已经失效。'
      })
    }
    if (h.costPerAccepted14d !== undefined && h.costPerAccepted14d > 1) {
      out.push({
        kind: 'cost',
        severity: 'info',
        title: `单次签收成本 $${h.costPerAccepted14d.toFixed(2)}`,
        detail: '成本按已签收结果平摊；若明显偏高，可缩小任务范围、减少无效重试，或给规则加预算上限。'
      })
    }
    if (h.successRate14d === 0 && outcomes === 0 && history.length === 0) {
      out.push({
        kind: 'stale',
        severity: 'info',
        title: '最近没有轮次数据',
        detail: '没有终态轮次可用于评估。确认规则没有被长期暂停、来源仍在发事件。'
      })
    }
  }
  // 有终态轮但没有任何验证证据 → 建议补验证门（不是错误，是"结果不可证"）
  if (history.length > 0 && evidence.length === 0) {
    out.push({
      kind: 'verify',
      severity: 'info',
      title: '规则没有可用的验证证据',
      detail: '为这条规则设置一条验证命令（岛侧验证门）或外部读回检查，下一轮就能把"Agent 说完成"和"独立验证"分开。'
    })
  }
  // 去重（同 kind+title）且按严重度稳定排序
  const seen = new Set<string>()
  const rank: Record<FeedbackSeverity, number> = { danger: 0, warn: 1, info: 2 }
  return out
    .filter((d) => {
      const k = `${d.kind}:${d.title}`
      if (seen.has(k)) return false
      seen.add(k)
      return true
    })
    .sort((a, b) => rank[a.severity] - rank[b.severity])
    .slice(0, 5)
}
