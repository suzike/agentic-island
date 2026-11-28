// WP-6 信任阶梯：L0 影子 → L1 建议 → L2 有界 → L3 自动。
// 纯函数只做"计划与改写"，落盘交给 SuperTrustLadder（官方 check + 备份 + 原子替换由 rules store 负责）。
// raw-node 测试约束：顶层零运行时 import（连 electron 都不许），依赖全部注入。
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { AutoloopRules, SuperSystemWarning, SuperTrustEntry, SuperTrustPlan, TrustLevel } from '../../shared/protocol'

/** 影子 agent 的固定后缀（降级生成、晋升恢复都认它；协议示例 claude → claude-island-shadow，连字符） */
export const SHADOW_SUFFIX = '-island-shadow'

/** 阶梯从低到高；rank 用于"逐级、不跳级"的合法性判断 */
const ORDER: TrustLevel[] = ['shadow', 'suggest', 'bounded', 'auto']
const rankOf = (l: TrustLevel): number => ORDER.indexOf(l)

export const LEVEL_LABEL: Record<TrustLevel, string> = { shadow: 'L0 影子', suggest: 'L1 建议', bounded: 'L2 有界', auto: 'L3 自动' }

/** v1.0 边界（晋升摘要必须带）：中台没有分级执行原语，bounded/auto 只是岛侧记录与提示 */
export const TRUST_BOUNDARY_NOTE = 'v1.0 中台无分级执行原语，bounded/auto 只是岛侧记录与提示'

/** 无记录时的默认档位：与「导入 Profile 信任重置 L1」一致 */
export const DEFAULT_TRUST_LEVEL: TrustLevel = 'suggest'

/** 自动降级速率闸：1 小时内第 3 次起必须人工确认 */
const AUTO_WINDOW_MS = 3_600_000
const AUTO_LIMIT = 2

const clone = (rules: AutoloopRules): AutoloopRules => JSON.parse(JSON.stringify(rules)) as AutoloopRules
const stampOf = (now: number): string => new Date(now).toISOString()
const isShadowId = (id: string): boolean => id.endsWith(SHADOW_SUFFIX) && id.length > SHADOW_SUFFIX.length

/** 计算把规则降到 L0 影子的改写计划（不落盘、不新增来源；changes 是给人确认的人话摘要）。 */
export function planShadowLevel(rules: AutoloopRules, ruleName: string, now: number): SuperTrustPlan {
  const rule = rules.rules.find((r) => r.name === ruleName)
  if (!rule) throw new Error(`规则「${ruleName}」不存在于 rules.json，无法生成影子计划`)
  if (!rule.to) throw new Error(`规则「${ruleName}」没有配置 to（找不到要降级成影子的 Agent）`)
  if (isShadowId(rule.to)) throw new Error(`规则「${ruleName}」已经是影子（to=${rule.to}），不能再降级为影子`)
  const shadowAgentId = `${rule.to}${SHADOW_SUFFIX}`
  return {
    shadowAgentId,
    changes: [
      `新增影子 Agent「${shadowAgentId}」：复制「${rule.to}」的定义，access 强制为 read（只读，不能改文件）`,
      `规则「${ruleName}」的 to：${rule.to} → ${shadowAgentId}（改跑只读影子）`,
      `规则「${ruleName}」的 tell 设为 never（不再发卡片/通知）`,
      `规则「${ruleName}」删除 channels 字段（回执不再进通知通道）`,
      `不新增事件来源，其它规则不动（${stampOf(now)} 由灵动岛生成，保存走官方 check + 备份）`,
    ],
  }
}

/** 把影子计划应用到 rules 副本上（纯函数；原对象不动，非法字段一个都不加）。 */
export function applyShadowPlan(rules: AutoloopRules, ruleName: string, plan: SuperTrustPlan): AutoloopRules {
  const next = clone(rules)
  const rule = next.rules.find((r) => r.name === ruleName)
  if (!rule) throw new Error(`规则「${ruleName}」不存在，无法应用影子计划`)
  if (!isShadowId(plan.shadowAgentId)) throw new Error(`影子计划的 shadowAgentId 不合法：${plan.shadowAgentId}`)
  const originId = plan.shadowAgentId.slice(0, -SHADOW_SUFFIX.length)
  const origin = next.agents[originId]
  if (!origin) throw new Error(`找不到规则指向的 Agent「${originId}」，无法生成影子定义`)
  // 影子 agent = 复制原定义，仅 access 强制 read；其余字段原样保留给官方 check 把关
  next.agents[plan.shadowAgentId] = { ...origin, access: 'read' }
  rule.to = plan.shadowAgentId
  rule.tell = 'never'
  delete rule.channels
  return next
}

/** 晋升计划：L0→L1 是 rules.json 恢复（去掉影子后缀/删 tell/删 channels），L1→L2、L2→L3 只是岛侧记录。 */
export function promotePlan(rules: AutoloopRules, ruleName: string, current: TrustLevel, next: TrustLevel, now: number): SuperTrustPlan {
  if (!ORDER.includes(current) || !ORDER.includes(next)) throw new Error(`未知信任档位：${current} → ${next}`)
  const rule = rules.rules.find((r) => r.name === ruleName)
  if (!rule) throw new Error(`规则「${ruleName}」不存在于 rules.json，无法生成晋升计划`)
  const step = rankOf(next) - rankOf(current)
  if (step <= 0) throw new Error(`「${ruleName}」${LEVEL_LABEL[current]} → ${LEVEL_LABEL[next]} 不是晋升（信任只能逐级向上）`)
  if (step > 1) throw new Error(`信任晋升不能跳级（${LEVEL_LABEL[current]} → ${LEVEL_LABEL[next]}），请先晋升到中间档`)
  if (current === 'shadow') {
    if (!rule.to || !isShadowId(rule.to)) throw new Error(`规则「${ruleName}」不在影子状态（to=${rule.to || '空'}），无法恢复真实 Agent`)
    const realTo = rule.to.slice(0, -SHADOW_SUFFIX.length)
    return {
      shadowAgentId: rule.to,
      changes: [
        `规则「${ruleName}」的 to：${rule.to} → ${realTo}（恢复真实 Agent）`,
        `删除规则「${ruleName}」的 tell（恢复默认回执）`,
        `删除规则「${ruleName}」的 channels（恢复默认通道）`,
        `影子 Agent 定义保留在 agents 里，再次降级可直接复用（${TRUST_BOUNDARY_NOTE}；${stampOf(now)}）`,
      ],
    }
  }
  return {
    shadowAgentId: '',
    changes: [
      `规则「${ruleName}」：${LEVEL_LABEL[current]} → ${LEVEL_LABEL[next]}（仅更新岛侧信任记录，不改 rules.json）`,
      TRUST_BOUNDARY_NOTE,
    ],
  }
}

/** L0→L1 的 rules.json 恢复（纯函数）：to 去掉影子后缀、删 tell、删 channels；影子 agent 定义保留。 */
export function applyPromotePlan(rules: AutoloopRules, ruleName: string): AutoloopRules {
  const next = clone(rules)
  const rule = next.rules.find((r) => r.name === ruleName)
  if (!rule) throw new Error(`规则「${ruleName}」不存在，无法应用晋升计划`)
  if (!rule.to || !isShadowId(rule.to)) throw new Error(`规则「${ruleName}」不在影子状态（to=${rule.to || '空'}）`)
  rule.to = rule.to.slice(0, -SHADOW_SUFFIX.length)
  delete rule.tell
  delete rule.channels
  return next
}

/** 与 AutoloopRulesStore 结构兼容的保存桥（read 同步、save 走官方 check + 备份 + 原子替换）。 */
export interface RulesStoreLike {
  read(): { ok: boolean; rules?: AutoloopRules; error?: string }
  save(json: string): Promise<{ ok: boolean; backupPath?: string; error?: string }>
}

/** 在途轮次（调用方持有 provider 实例，阶梯只收建议数据，绝不直接操作 provider）。 */
export interface InFlightRun { provider: string; runId: number }

/** 降级到影子时一并返回的 stopRun 建议。 */
export interface InFlightAdvice { runs: InFlightRun[]; text: string }

export type TrustOpResult =
  | { ok: true; entry: SuperTrustEntry; plan?: SuperTrustPlan; stopAdvice?: InFlightAdvice }
  | { ok: false; needConfirm?: boolean; error: string }

export interface SuperTrustLadderDeps {
  /** 每次取当前 rules store（保存走官方 check + 备份 + 原子替换） */
  rules: () => RulesStoreLike
  /** saveState.superAgent.trust（rule → 档位）；内存无 entry 时用它兜底 */
  levels: () => Record<string, TrustLevel>
  /** 在途轮次查询（index.ts 持有 provider；缺省 = 无建议） */
  inFlight?: (rule: string) => InFlightRun[]
  now?: () => number
}

/** 信任阶梯（内存 entry 由 setLevel 维护；持久化由宿主经 all() 写回 saveState）。 */
export class SuperTrustLadder {
  private readonly deps: SuperTrustLadderDeps
  private readonly now: () => number
  private entries = new Map<string, SuperTrustEntry>()
  /** 自动（未经人工确认）降级的时间戳，needConfirm 速率闸用 */
  private autos = new Map<string, number[]>()

  constructor(deps: SuperTrustLadderDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
  }

  /** 无内存记录时：saveState 档位兜底，再缺省 L1（与 Profile 导入重置一致）。 */
  levelOf(rule: string): TrustLevel {
    return this.entries.get(rule)?.level ?? this.deps.levels()[rule] ?? DEFAULT_TRUST_LEVEL
  }

  setLevel(rule: string, level: TrustLevel, reason: string, now: number = this.now()): SuperTrustEntry {
    // rules.json 推断不出 provider，恒存 ''（协议字段保留给未来多中台）
    const entry: SuperTrustEntry = { provider: '', rule, level, since: now, reason }
    this.entries.set(rule, entry)
    return entry
  }

  entry(rule: string): SuperTrustEntry | null {
    return this.entries.get(rule) ?? null
  }

  all(): SuperTrustEntry[] {
    return [...this.entries.values()]
  }

  /** 渲染层 trust 表合并用：rule → 档位 */
  levelsMap(): Record<string, TrustLevel> {
    const out: Record<string, TrustLevel> = {}
    for (const [rule, e] of this.entries) out[rule] = e.level
    return out
  }

  /** 在途 stopRun 建议（宿主拿去执行停止；阶梯自己不碰 provider）。 */
  inFlightAdvice(rule: string): InFlightAdvice {
    const runs = (this.deps.inFlight?.(rule) ?? []).filter((r) => r && Number.isSafeInteger(r.runId))
    const text = runs.length
      ? `规则「${rule}」还有 ${runs.length} 个在途轮次（${runs.map((r) => `${r.provider}#${r.runId}`).join('、')}）：影子改写不影响已领取的轮次，建议人工停止`
      : ''
    return { runs, text }
  }

  /** 读 rules.json；读不到/解析失败抛中文错误（调用方是 downgrade/promote，都会往上传）。 */
  private readRules(): AutoloopRules {
    let r: ReturnType<RulesStoreLike['read']>
    try { r = this.deps.rules().read() } catch (e) { throw new Error(`读不到 rules.json：${String((e as Error)?.message || e)}`) }
    if (!r.ok || !r.rules) throw new Error(r.error || '读不到 rules.json，无法改写信任计划')
    return r.rules
  }

  /** 落盘（check+备份+原子替换）；失败由调用方回滚内存。 */
  private async persist(rules: AutoloopRules): Promise<void> {
    const saved = await this.deps.rules().save(JSON.stringify(rules, null, 2) + '\n')
    if (!saved.ok) throw new Error(saved.error || 'rules.json 保存被拒绝（官方 check 未通过）')
  }

  /**
   * 降一级：auto→bounded→suggest 只改记录；suggest→shadow 用影子计划改写 rules.json。
   * 两条硬边界：skip 类原因永不降级；1 小时内已 2 次自动降级 → needConfirm 交横幅人工确认。
   */
  async downgrade(rule: string, why: string, now: number = this.now(), opts?: { confirmed?: boolean }): Promise<TrustOpResult> {
    const reason = String(why || '').trim()
    // 硬边界 1：skip 是"无事可做"，不是失败证据，永不降级
    if (/skip/i.test(reason)) return { ok: false, error: `「${reason.slice(0, 80)}」是 skip 类原因，不能作为降级依据（跳过不等于失败）` }
    const current = this.levelOf(rule)
    if (!ORDER.includes(current)) return { ok: false, error: `规则「${rule}」的当前档位不认识（${String(current)}），请先在设置里归档` }
    if (current === 'shadow') return { ok: false, error: `规则「${rule}」已是影子（L0），不能再降` }
    // 硬边界 2：速率闸——窗口内两次自动降级后，必须人工确认（confirmed 强制）
    const recent = (this.autos.get(rule) ?? []).filter((t) => now - t < AUTO_WINDOW_MS)
    this.autos.set(rule, recent)
    if (!opts?.confirmed && recent.length >= AUTO_LIMIT) {
      return { ok: false, needConfirm: true, error: `规则「${rule}」1 小时内已自动降级 ${recent.length} 次，继续降级需要人工确认` }
    }
    const next = ORDER[rankOf(current) - 1]
    if (next !== 'shadow') {
      // suggest/bounded/auto 之间只改记录，不碰 rules.json
      const entry = this.setLevel(rule, next, reason, now)
      if (!opts?.confirmed) { recent.push(now); this.autos.set(rule, recent) }
      return { ok: true, entry }
    }
    // 降到影子：计划 + 改写 + 落盘；落盘失败回滚内存并抛错（同一份 rules 读一次，计划与改写不脱节）
    const previous = this.entries.get(rule) ?? null
    const rulesObj = this.readRules()
    const plan = planShadowLevel(rulesObj, rule, now)
    const nextRules = applyShadowPlan(rulesObj, rule, plan)
    const entry = this.setLevel(rule, 'shadow', reason, now)
    try {
      await this.persist(nextRules)
    } catch (e) {
      if (previous) this.entries.set(rule, previous)
      else this.entries.delete(rule)
      throw e instanceof Error ? e : new Error(String(e))
    }
    if (!opts?.confirmed) { recent.push(now); this.autos.set(rule, recent) }
    return { ok: true, entry, plan, stopAdvice: this.inFlightAdvice(rule) }
  }

  /** 晋升：L0→L1 走 rules.json 恢复落盘；L1→L2、L2→L3 只改记录。 */
  async promote(rule: string, next: TrustLevel, reason: string, now: number = this.now()): Promise<TrustOpResult> {
    const rulesObj = this.readRules()
    const current = this.levelOf(rule)
    const plan = promotePlan(rulesObj, rule, current, next, now)
    if (current !== 'shadow') return { ok: true, entry: this.setLevel(rule, next, reason, now), plan }
    const previous = this.entries.get(rule) ?? null
    const entry = this.setLevel(rule, next, reason, now)
    try {
      await this.persist(applyPromotePlan(rulesObj, rule))
    } catch (e) {
      if (previous) this.entries.set(rule, previous)
      else this.entries.delete(rule)
      throw e instanceof Error ? e : new Error(String(e))
    }
    return { ok: true, entry, plan }
  }
}

// ===== WP-6 autoPromote（默认关）：连续 5 轮"签收 + 验证 pass"自动升一级（不跨影子，只改岛侧记录） =====

/** 达标轮数（spec：连续 5 轮签收且验证 pass） */
export const AUTO_PROMOTE_ROUNDS = 5
/** 一次观察到的轮次验证态：none = 证据还没落（等下一帧，不重置不计数） */
export type RoundVerify = 'pass' | 'fail' | 'skip' | 'none'
/** 横幅存活窗（与 freeze 警示同量级；晋升是边沿事件，超时自然消失） */
const PROMOTE_WARN_TTL_MS = 10 * 60_000

/** 5 轮窗口状态（同目录小文件 promote-window.json；重启不重复升）。 */
type PromoteWindowFile = {
  answers: Record<string, number>
  streaks: Record<string, number>
  promoted?: Record<string, { to: TrustLevel; at: number }>
}

export interface AutoPromoterDeps {
  /** 当前信任档位（trustLadder.levelOf；影子/自动档不参与自动晋升） */
  levelOf: (rule: string) => TrustLevel
  /** 达标后的晋升动作（index.ts：setLevel + 持久化 + 裁决日志 action 'trust'）；同步调用，失败由调用方日志兜底 */
  promote: (rule: string, from: TrustLevel, to: TrustLevel, reason: string) => void
  /** 状态文件路径（懒取——userData 在隔离 setPath 后才定）；返回空串 = 只留内存 */
  file?: () => string
  now?: () => number
}

/**
 * autoPromote 观察器。轮次资格 = 该轮有"干净签收"（decision-log answer 且无自由文本——带文本是打回/有保留，
 * 不算签收）且验证门证据 state==='pass'。resolve（无需决定）、验证 fail/skip、取消轮、无签收轮都打断连击。
 * 状态即时落盘并在晋升前先重置连击——重启不会对同一批 5 轮重复晋升。
 */
export class AutoPromoter {
  private readonly deps: AutoPromoterDeps
  private readonly now: () => number
  private answers: Record<string, number> = {}
  private streaks: Record<string, number> = {}
  private promoted: Record<string, { to: TrustLevel; at: number }> = {}
  /** 横幅表（字段名避让 warnings() 方法，否则实例字段会遮蔽原型方法） */
  private warnMap = new Map<string, SuperSystemWarning>()
  private queue: Promise<void> = Promise.resolve()
  private ready = false

  constructor(deps: AutoPromoterDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
  }

  async load(): Promise<void> {
    const file = this.deps.file?.() || ''
    if (file) {
      try {
        const data = JSON.parse(await readFile(file, 'utf8')) as PromoteWindowFile
        this.answers = data.answers && typeof data.answers === 'object' ? { ...data.answers } : {}
        this.streaks = data.streaks && typeof data.streaks === 'object' ? { ...data.streaks } : {}
        this.promoted = data.promoted && typeof data.promoted === 'object' ? { ...data.promoted } : {}
      } catch { /* 首次运行无状态文件 */ }
    }
    // 崩溃前未及落盘的陈旧满窗：重启后归零重数（晋升副作用若已发生，档位持久化会兜住，不会重复升）
    for (const [rule, n] of Object.entries(this.streaks)) {
      if (!Number.isFinite(n) || n >= AUTO_PROMOTE_ROUNDS || n < 0) this.streaks[rule] = 0
    }
    this.ready = true
  }

  /** 裁决观察：干净 answer 记一笔待配对签收；带自由文本（打回理由）不算签收，打断连击。 */
  observeAnswer(rule: string, text?: string): void {
    if (!this.ready || !rule) return
    if (typeof text === 'string' && text.trim()) {
      this.reset(rule)
      return
    }
    this.answers[rule] = (this.answers[rule] ?? 0) + 1
    void this.flush()
  }

  /** 无需决定（resolve）：不是签收，打断连击。 */
  observeResolve(rule: string): void {
    if (!this.ready || !rule) return
    this.reset(rule)
  }

  /** 轮次终态观察：cancelled 打断；pass 消耗一笔签收并进连击；fail/skip/无签收轮打断；证据未到（none）等待。 */
  observeRound(rule: string, outcome: 'done' | 'nothing' | 'cancelled', verify: RoundVerify): void {
    if (!this.ready || !rule) return
    if (outcome === 'cancelled' || verify === 'fail' || verify === 'skip') {
      this.reset(rule)
      return
    }
    if (verify === 'none') return
    const pending = this.answers[rule] ?? 0
    if (pending > 0) {
      this.answers[rule] = pending - 1
      this.streaks[rule] = (this.streaks[rule] ?? 0) + 1
    } else {
      this.streaks[rule] = 0
      void this.flush()
      return
    }
    if ((this.streaks[rule] ?? 0) >= AUTO_PROMOTE_ROUNDS) this.tryPromote(rule)
    else void this.flush()
  }

  private reset(rule: string): void {
    if (!this.answers[rule] && !this.streaks[rule]) return
    delete this.answers[rule]
    this.streaks[rule] = 0
    void this.flush()
  }

  private tryPromote(rule: string): void {
    const current = this.deps.levelOf(rule)
    const next = ORDER[rankOf(current) + 1]
    // 只在 suggest→bounded、bounded→auto 晋升；影子（不跨）与 auto（无可升）静默重置
    if (current !== 'suggest' && current !== 'bounded') {
      this.streaks[rule] = 0
      void this.flush()
      return
    }
    if (!next || ORDER.indexOf(next) !== rankOf(current) + 1) {
      this.streaks[rule] = 0
      void this.flush()
      return
    }
    // 先重置并落盘再晋升：晋升副作用（setLevel/日志/横幅）中途失败也不会对同一批 5 轮重复升
    this.streaks[rule] = 0
    this.promoted[rule] = { to: next, at: this.now() }
    void this.flush()
    const reason = `连续 ${AUTO_PROMOTE_ROUNDS} 轮签收且验证通过，岛侧自动晋升（autoPromote）`
    try {
      this.deps.promote(rule, current, next, reason)
      this.warnMap.set(`trust-promote:${rule}`, {
        id: `trust-promote:${rule}`, tone: 'warn', at: this.now(), until: this.now() + PROMOTE_WARN_TTL_MS,
        text: `规则「${rule}」连续 ${AUTO_PROMOTE_ROUNDS} 轮签收且验证通过，信任已自动升到 ${LEVEL_LABEL[next]}（${TRUST_BOUNDARY_NOTE}）`
      })
    } catch { /* 晋升回调异常不外抛（快照观察路径） */ }
  }

  /** 未过期横幅（freeze.warningsList 同款形状）。 */
  warnings(): SuperSystemWarning[] {
    const now = this.now()
    for (const [id, w] of this.warnMap) if (w.until <= now) this.warnMap.delete(id)
    return [...this.warnMap.values()].sort((a, b) => a.at - b.at).map((w) => ({ ...w }))
  }

  /** 测试与诊断用：当前连击数 */
  streakOf(rule: string): number {
    return this.streaks[rule] ?? 0
  }

  /** 已排队的落盘（合并突发观察：一次快照可能连发几十次观察，队列只留一个待执行任务，写到的永远是最新状态） */
  private flushScheduled = false
  private async flush(): Promise<void> {
    if (this.flushScheduled) return this.queue
    this.flushScheduled = true
    this.queue = this.queue.then(async () => {
      this.flushScheduled = false
      const file = this.deps.file?.() || ''
      if (!file) return
      try {
        await mkdir(dirname(file), { recursive: true })
        await writeFile(file, JSON.stringify({ answers: this.answers, streaks: this.streaks, promoted: this.promoted } satisfies PromoteWindowFile), 'utf8')
      } catch { /* 磁盘异常不阻塞主链路 */ }
    })
    this.queue.catch(() => {})
    return this.queue
  }
}
