// §F.3 外部通道拍板入账：飞书/CLI 链接等岛外通道对卡片的 answer/resolve（岛未发起的裁决），
// 按 WP-7/WP-15 同样进裁决日志（channel/by 记录通道身份）与健康分 accepted/rejected——
// 否则 14 天签收率会被系统性低估。
//
// 去重：上游实现里一张卡只会被结案一次（answer/resolve 对非 open 卡 no-op、不产生事实），
// 因此以 provider:cardId 为幂等键：岛内拍板路径（IPC super-answer/super-resolve 与 MCP 拍板）
// 成功后先 mark；provider 观察到的外部迁移事件 mark 失败即跳过——谁先到谁入账，恰好一行。
// raw-node 可加载：只有类型导入。
import type { SuperCardSettled } from '../super-agent'
import type { DecisionLog } from './decision-log'
import type { RuleHealth } from './rule-health'

/** 岛内拍板（IPC/MCP）与外部迁移事件共享的幂等集。环形封顶（>1000 丢最旧 200）防长期运行膨胀。 */
export class SuperDecisionDedupe {
  private seen = new Set<string>()

  /** true = 首次（本次入账）；false = 已入账过（跳过，不双计） */
  mark(provider: string, cardId: number): boolean {
    const key = `${provider}:${cardId}`
    if (this.seen.has(key)) return false
    this.seen.add(key)
    if (this.seen.size > 1000) {
      let drop = 200
      for (const k of this.seen) {
        this.seen.delete(k)
        if (--drop <= 0) break
      }
    }
    return true
  }
}

/** 入账目的地（结构化类型：测试可传假实现；MemoryCadence 以 observeDecision 结构匹配，避免引入运行时依赖）。 */
export interface SettleSink {
  log: Pick<DecisionLog, 'append'>
  health: Pick<RuleHealth, 'decide'>
  cadence?: { observeDecision(rule: string): void } | null
}

/** 外部迁移事件 → 裁决日志恰一行（channel/by 通道身份）+ ruleHealth.decide 同步入账。写盘失败静默（日志是审计面，不阻塞主链路）。 */
export function recordExternalSettle(sink: SettleSink, providerId: string, s: SuperCardSettled): void {
  const rule = s.rule ?? ''
  void sink.log.append({
    provider: providerId,
    rule,
    lane: s.lane ?? null,
    cardId: s.cardId,
    action: s.action,
    ...(typeof s.choice === 'number' ? { choice: s.choice } : {}),
    ...(s.choiceText ? { choiceText: s.choiceText } : {}),
    ...(s.text ? { text: s.text } : {}),
    ...(s.by ? { by: s.by } : {}),
    channel: s.channel,
    ...(s.createdAt != null && s.at - s.createdAt > 0 ? { latencyMs: s.at - s.createdAt } : {})
  }).then(() => {
    sink.cadence?.observeDecision(rule)
    sink.health.decide(rule, s.action)
  }).catch(() => {})
}
