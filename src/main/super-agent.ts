// Super-Agent 板块的服务端核心：把"后台自主循环"（首个提供方 agent-autoloop）折算成
// 归一化快照推给渲染层。设计要点：
// - 提供方抽象（SuperProvider）：Phase 1 只有 autoloop，未来 dsh-superagent 等以同一接口接入，
//   渲染层只见 SuperAgentSnapshot、不见任何提供方词汇。
// - 懒启动：板块未启用时不跑任何定时器/网络请求（常驻顶部小条不容忍后台空转）。
// - fail-open：提供方不可用只影响本板块，绝不影响岛的其它链路。
//
// raw-node 可加载：仅类型导入 protocol + node 内置，运行时依赖全部由 index.ts 注入。

import { EventEmitter } from 'events'
import type { SuperProviderManifest } from '../shared/super-provider-manifest'
import type {
  SuperActionResult,
  SuperAgentSnapshot,
  SuperComponent,
  SuperDecision,
  SuperElsewhere,
  SuperFactPulse,
  SuperHistoryItem,
  SuperPipeline,
  SuperProviderStatus,
  SuperRule,
  SuperSkippedEvent,
  SuperSpend,
  SuperSpendWindow,
  SuperTimer,
  SuperUnroutedEvent,
  SuperWhyLine,
  SuperWork
} from '../shared/protocol'

/** 一个后台循环提供方需要交出的归一化数据（status 之外的全部） */
export interface SuperProviderData {
  decisions: SuperDecision[]
  work: SuperWork[]
  rules: SuperRule[]
  history: SuperHistoryItem[]
  timers: SuperTimer[]
  spend: SuperSpend | null
  components: SuperComponent[]
  /** 流水线各阶段真实计数（图标管道点亮用） */
  pipeline: SuperPipeline
  /** 暂停期间被跳过的事件（恢复后可补跑） */
  skipped: SuperSkippedEvent[]
  /** 托管在别处的定时任务 */
  elsewhere: SuperElsewhere[]
  /** 无规则接住的事件（WP-12 排错回路；最多 20 条） */
  unrouted: SuperUnroutedEvent[]
  /** 最近真实事实（按 seq 升序，最多 12 条）：驱动流水线的流动动画 */
  facts: SuperFactPulse[]
}

/** §F.3 外部通道拍板的可观察事件：卡片在岛外被 answer/resolve。判定依据实现（以 .research/autoloop-live/app 为准）：
 *  SSE fact {type:'answer'|'resolve', changes:[{table:'cards', row}]} 的 cards 行终态迁移（decided/closed），
 *  或轮询 /v1/state 时 recentCards 里出现"上次还 open"的卡片。上游不持久化通道 id（answer 的 channel
 *  只用于鉴权），只有卡片行上的 by（飞书 operator_id / '本人' / '链接'）——channel 恒记 'external'，不虚构。 */
export interface SuperCardSettled {
  cardId: number
  rule: string | null
  lane: string | null
  /** 上游输入类型映射：answer（ask→decided / notice→closed·已处理）| resolve（→closed，仅 owner 密钥可调） */
  action: 'answer' | 'resolve'
  /** 卡片终态（decided/closed） */
  state: string | null
  /** 回答人/通道身份（上游卡片行 by）；事实里没有该字段时 null */
  by: string | null
  /** 上游不持久化通道 id：岛外拍板统一记 'external' */
  channel: 'external'
  /** 选中的选项下标（ask 有） */
  choice?: number
  choiceText?: string
  /** 自由文本回答 / 处理说明（answer→卡片 answer，resolve→卡片 result） */
  text?: string
  /** 事件时间（fact.at 或观察时刻，epoch ms） */
  at: number
  /** 卡片创建时间（可得时用于 latencyMs） */
  createdAt?: number | null
}

/** Super-Agent 提供方接口（实现方用 EventEmitter 发 'change'）。动作为可选：只读提供方可以不支持。 */
export interface SuperProvider extends EventEmitter {
  readonly id: string
  readonly label: string
  status(): SuperProviderStatus
  /** SDK v2：可选 manifest（版本/传输/本机性或远程/能力声明） */
  manifest?(): SuperProviderManifest
  collect(): SuperProviderData
  /** 开始周期性拉取（幂等；未启用时是空操作） */
  start(): void
  stop(): void
  /** 拉一次并广播（手动刷新/动作后调用） */
  refresh(): Promise<void>
  /** 是否启用（懒启动边界）：未实现视为启用；停用后 refreshAll 不再发请求 */
  enabled?(): boolean
  /** 回答一张待拍板卡片（提供方可不支持） */
  answer?(cardId: number, choice?: number, text?: string): Promise<SuperActionResult>
  /** 结案一张卡片 */
  resolve?(cardId: number, reason: string): Promise<SuperActionResult>
  /** 停掉一轮 */
  stopRun?(runId: number): Promise<SuperActionResult>
  /** 规则动作：暂停/恢复/立即运行 */
  ruleAction?(rule: string, action: 'pause' | 'resume' | 'run', opts?: { reason?: string }): Promise<SuperActionResult>
  /** 补跑暂停期间跳过的事件 */
  ruleReplay?(rule: string, since: string): Promise<SuperActionResult>
  /** 历史分页：加载更早的轮次 */
  historyMore?(): Promise<{ ok: boolean; items?: SuperHistoryItem[]; nextBefore?: number | null; error?: string }>
  /** 一轮的来龙去脉 */
  why?(runId: number): Promise<{ ok: boolean; lines?: SuperWhyLine[]; error?: string }>
}

const EMPTY_PIPELINE: SuperPipeline = {
  sources: 0, rules: 0, pausedRules: 0, queued: 0, retrying: 0, running: 0,
  unknown: 0, doneToday: 0, nothingToday: 0, attention: 0, timers: 0
}

/** 多提供方用量合并：轮数与缺失计数相加；token/cost 只加已上报部分（null 不折成 0 参与判断，
 *  但缺报轮数由 missing* 如实单列——与单中台部分上报的口径一致）。 */
const mergeSpendWindow = (a: SuperSpendWindow, b: SuperSpendWindow): SuperSpendWindow => ({
  rounds: a.rounds + b.rounds,
  tokens: a.tokens === null && b.tokens === null ? null : (a.tokens ?? 0) + (b.tokens ?? 0),
  cached: a.cached === null && b.cached === null ? null : (a.cached ?? 0) + (b.cached ?? 0),
  costUsd: a.costUsd === null && b.costUsd === null ? null : (a.costUsd ?? 0) + (b.costUsd ?? 0),
  missingTokens: a.missingTokens + b.missingTokens,
  missingCost: a.missingCost + b.missingCost
})

const EMPTY_DATA: SuperProviderData = {
  decisions: [], work: [], rules: [], history: [], timers: [], spend: null, components: [],
  pipeline: EMPTY_PIPELINE, skipped: [], elsewhere: [], unrouted: [], facts: []
}

/** 聚合各提供方 → 唯一快照。index.ts 监听 'change' 后 safeSend 推送渲染层。 */
export class SuperAgentStore extends EventEmitter {
  private providers: SuperProvider[] = []
  /** 稳定的转发引用：register/unregister 成对增删（匿名闭包无法 removeListener） */
  private forwardChange = (): void => { this.emit('change') }

  register(provider: SuperProvider): void {
    if (this.providers.some((p) => p.id === provider.id)) return
    this.providers.push(provider)
    provider.on('change', this.forwardChange)
  }

  /** 注销提供方（WP-10 多提供方装配：数组变更时移除多余实例）。幂等；不存在的 id 是空操作。 */
  unregister(providerId: string): void {
    const i = this.providers.findIndex((p) => p.id === providerId)
    if (i < 0) return
    const [p] = this.providers.splice(i, 1)
    p.removeListener('change', this.forwardChange)
    this.emit('change')
  }

  snapshot(): SuperAgentSnapshot {
    const decisions: SuperDecision[] = []
    const work: SuperWork[] = []
    const rules: SuperRule[] = []
    const history: SuperHistoryItem[] = []
    const timers: SuperTimer[] = []
    const components: SuperComponent[] = []
    // 各实例 seq 独立：先按实例分组保留最近 12 条，再公平合并，避免新实例的低 seq 被老实例的高 seq 全部挤掉
    const factGroups: SuperFactPulse[][] = []
    const skipped: SuperSkippedEvent[] = []
    const elsewhere: SuperElsewhere[] = []
    const unrouted: SuperUnroutedEvent[] = []
    let spend: SuperSpend | null = null
    // 多提供方时计数相加（Phase 1 只有一个；聚合规则与其它列表一致）
    const pipeline: SuperPipeline = { sources: 0, rules: 0, pausedRules: 0, queued: 0, retrying: 0, running: 0, unknown: 0, doneToday: 0, nothingToday: 0, attention: 0, timers: 0 }
    for (const p of this.providers) {
      const data = p.collect()
      decisions.push(...data.decisions)
      work.push(...data.work)
      rules.push(...data.rules)
      history.push(...data.history)
      timers.push(...data.timers)
      components.push(...data.components)
      factGroups.push((data.facts || []).slice(-12))
      skipped.push(...data.skipped)
      elsewhere.push(...data.elsewhere)
      unrouted.push(...data.unrouted || [])
      if (data.spend) {
        spend = spend
          ? { today: mergeSpendWindow(spend.today, data.spend.today), week: mergeSpendWindow(spend.week, data.spend.week) }
          : data.spend
      }
      for (const k of Object.keys(pipeline) as (keyof SuperPipeline)[]) pipeline[k] += data.pipeline[k] || 0
    }
    // 事实合并：每个实例先拿到基础配额（至少 1 条），剩余名额按时间新旧补齐；最终按时间/seq 稳定排序。
    const factBase = Math.max(1, Math.floor(12 / Math.max(1, factGroups.length)))
    const picked: SuperFactPulse[] = []
    const rest: SuperFactPulse[] = []
    for (const g of factGroups) {
      picked.push(...g.slice(-factBase))
      rest.push(...g.slice(0, Math.max(0, g.length - factBase)))
    }
    rest.sort((a, b) => (b.at ?? 0) - (a.at ?? 0) || b.seq - a.seq)
    while (picked.length < 12 && rest.length) picked.push(rest.shift() as SuperFactPulse)
    picked.sort((a, b) => (a.at ?? 0) - (b.at ?? 0) || a.seq - b.seq)
    return {
      providers: this.providers.map((p) => p.status()),
      decisions,
      work,
      rules,
      history,
      timers,
      spend,
      components,
      pipeline,
      skipped: skipped.sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, 20),
      elsewhere,
      unrouted: unrouted.slice(0, 20),
      facts: picked.slice(-12),
      updatedAt: Date.now()
    }
  }

  async refreshAll(): Promise<void> {
    await Promise.allSettled(this.providers.filter((p) => p.enabled?.() !== false).map((p) => p.refresh()))
  }

  find(providerId: string): SuperProvider | undefined {
    return this.providers.find((p) => p.id === providerId)
  }

  /** 全部已注册提供方（验证门按提供方喂数据用；只读副本） */
  list(): SuperProvider[] {
    return [...this.providers]
  }

  /** 板块整体空数据（未注册任何提供方时渲染层也能拿到合法形状） */
  static emptyData(): SuperProviderData {
    return { ...EMPTY_DATA, decisions: [], work: [], rules: [], history: [], timers: [], components: [] }
  }
}
