// WP-4 冻结/预算。只有主进程持有恢复清单；规则名不是恢复权限，必须同时核对中台与当前 pause 标记。
// raw-node 测试只注入中台、时钟与状态变更回调，不加载 Electron。
import { randomUUID } from 'node:crypto'
import type { SuperActionResult, SuperBudget, SuperFreeze, SuperRule, SuperSpend, SuperWork } from '../../shared/protocol'
import type { SuperProvider } from '../super-agent'

type Rule = Pick<SuperRule, 'name' | 'paused' | 'pauseReason'>
type View = { target: string; rules: readonly Rule[]; error?: string }
type Result = SuperActionResult | boolean
export interface SuperFreezeDeps {
  pause: (r: string, reason: string, target: string) => Promise<Result>
  resume: (r: string, target: string) => Promise<Result>
  view?: () => View
  refresh?: () => Promise<void>
  now?: () => number
  onChange?: (persist: boolean) => void
}

/** 只走当前注册的提供方。离线会保留上一帧，CLI 也有规则列表；两者都不是写权限。 */
export function freezeProvider(get: () => SuperProvider | undefined, enabled: () => boolean) {
  const view = (): View => {
    if (!enabled()) return { target: '', rules: [], error: '循环连接未启用' }
    const p = get(), s = p?.status(), target = s?.url ?? ''
    if (!p || !s) return { target, rules: [], error: '循环中台不可用' }
    if (!s.keyConfigured || s.mode === 'cli') return { target, rules: [], error: '未授权：需要本人密钥和 HTTP 直连（只读不能操作规则）' }
    if (!s.connected || s.mode !== 'http' || !target) return { target, rules: [], error: s.detail || '循环中台未连接' }
    if (!p.ruleAction) return { target, rules: [], error: '该提供方不支持暂停与恢复' }
    return { target, rules: p.collect().rules }
  }
  const act = async (name: string, action: 'pause' | 'resume', target: string, reason?: string): Promise<SuperActionResult> => {
    const v = view()
    if (v.error || v.target !== target) return { ok: false, error: v.error || '中台已切换' }
    return get()!.ruleAction!(name, action, { reason })
  }
  return { view, refresh: async () => { if (!view().error) await get()!.refresh() },
    pause: (name: string, reason: string, target: string) => act(name, 'pause', target, reason),
    resume: (name: string, target: string) => act(name, 'resume', target) }
}

/** Demo 的动作原本只回 OK；让模拟暂停也能从下一份快照读回。只安装在新建的 demo provider 上。 */
export function withDemoPauses(p: SuperProvider): SuperProvider {
  const changes = new Map<string, { paused: boolean; pauseReason: string | null; pausedSince: number | null }>()
  const collect = p.collect.bind(p), action = p.ruleAction!.bind(p)
  p.collect = () => {
    const data = collect()
    if (!changes.size) return data
    const rules = data.rules.map(r => changes.has(r.name) ? { ...r, ...changes.get(r.name)! } : r)
    return { ...data, rules, pipeline: { ...data.pipeline, pausedRules: rules.filter(r => r.paused).length } }
  }
  p.ruleAction = async (rule, op, opts) => {
    const result = await action(rule, op, opts)
    if (result.ok && op !== 'run') {
      changes.set(rule, { paused: op === 'pause', pauseReason: op === 'pause' ? opts?.reason ?? null : null, pausedSince: op === 'pause' ? Date.now() : null })
      p.emit('change')
    }
    return result
  }
  return p
}

export interface FreezeWarning { id: string; tone: 'warn' | 'danger'; text: string; at: number; until: number }
export interface FreezeCheckInput { rules: Rule[]; spend: SuperSpend | null; budget?: SuperBudget; work: SuperWork[] }
type Trip = NonNullable<SuperBudget['tripped']>
// 私有落盘字段，不进 Profile。pending 是未成功暂停的重试项，绝不能混入 rules 当作恢复权限。
type Ledger = SuperFreeze & { target?: string; marker?: string; pending?: string[]; thawing?: boolean }
type Ack = Pick<Trip, 'at' | 'kind' | 'window' | 'value'> & { threshold: number; target: string }
type Failure = { name: string; error: string }
type SavedFreeze = { freeze?: Ledger | null; tripped?: Trip | null; freezeAck?: Ack[]; budget?: SuperBudget }
const MARKER = 'island-freeze'
const RETRY_WINDOW_MS = 10 * 60_000
const RETRY_THRESHOLD = 3
const names = (xs?: string[]): string[] => [...new Set(Array.isArray(xs) ? xs.filter(x => typeof x === 'string' && x) : [])]
const positive = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0
const message = (e: unknown): string => String(e instanceof Error ? e.message : e)
const failureText = (verb: string, count: number, failures: Failure[]) => `${verb}成功 ${count} 条，${failures.length} 条未完成：${failures.map(f => `「${f.name}」${f.error}`).join('；')}`

/** Profile/save-state 只提供预算配置，不能写入 tripped、确认水位或清单。 */
export function budgetConfig(raw?: SuperBudget): SuperBudget | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const b: SuperBudget = { enabled: raw.enabled === true }
  for (const k of ['dailyCostUsd', 'dailyTokens', 'weekCostUsd', 'weekTokens'] as const) if (positive(raw[k])) b[k] = raw[k]
  return b
}
const limit = (b: SuperBudget, w: Trip['window'], k: Trip['kind']) => w === 'today'
  ? (k === 'cost' ? b.dailyCostUsd : b.dailyTokens) : (k === 'cost' ? b.weekCostUsd : b.weekTokens)
const sameWindow = (ack: Ack, now: number) => now >= ack.at && (ack.window === 'today'
  ? new Date(now).toDateString() === new Date(ack.at).toDateString() : now - ack.at < 7 * 86_400_000)

export class SuperFreezeEngine {
  private readonly deps: SuperFreezeDeps
  private readonly now: () => number
  private state: Ledger | null = null
  private tripped: Trip | null = null
  private ack: Ack[] = []
  private warnings = new Map<string, FreezeWarning>()
  private retrySeen = new Map<string, { rule: string; at: number }>()
  private tail: Promise<void> = Promise.resolve()
  private nextCheck?: FreezeCheckInput | (() => FreezeCheckInput)
  private scheduled?: Promise<{ tripped: boolean }>

  constructor(deps: SuperFreezeDeps) { this.deps = deps; this.now = deps.now ?? Date.now }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.tail.then(fn)
    this.tail = p.then(() => {}, () => {})
    return p
  }

  describe(): SuperFreeze | null {
    if (!this.state) return null
    const { frozen, since, source, reason, rules, pending = [], thawing } = this.state
    const progress = thawing ? `解冻未完成，${names([...rules, ...pending]).length} 条待确认，可重试解冻`
      : pending.length ? `已确认暂停 ${rules.length} 条，另有 ${pending.length} 条待确认：${pending.join('、')}` : ''
    return { frozen, since, source, reason: [reason, progress].filter(Boolean).join('；') || undefined, rules: [...rules] }
  }

  /** 仅启动装载。旧版无 marker 的清单只认精确的历史标记，不认其它岛的新标记。 */
  load(saved?: SavedFreeze, target?: string): void {
    const st = saved?.freeze, t = saved?.tripped ?? saved?.budget?.tripped
    const owned = names(st?.rules), pending = names(st?.pending)
    const tagged = typeof st?.marker === 'string' && st.marker.startsWith(`${MARKER}:`)
    this.state = st?.frozen && (owned.length || pending.length || tagged) ? { ...st, rules: owned, pending,
      target: st.target ?? target, marker: tagged ? st.marker : MARKER } : null
    this.tripped = this.state?.source === 'budget' && t && Array.isArray(t.rules) && positive(t.value) ? { ...t, rules: names(t.rules) } : null
    this.ack = Array.isArray(saved?.freezeAck) ? saved.freezeAck.filter(a => a && (a.window === 'today' || a.window === 'week') &&
      (a.kind === 'cost' || a.kind === 'tokens') && positive(a.value) && positive(a.threshold) && typeof a.target === 'string' && sameWindow(a, this.now())).slice(0, 4) : []
    if (!this.ack.length && this.tripped && saved?.budget) { // 迁移已熔断的 M1 存档
      const threshold = limit(saved.budget, this.tripped.window, this.tripped.kind)
      if (positive(threshold)) this.ack = [{ ...this.tripped, threshold, target: this.state?.target ?? '' }]
    }
  }

  exportState() {
    return { freeze: this.state ? { ...this.state, rules: [...this.state.rules], pending: [...(this.state.pending ?? [])] } : null,
      tripped: this.tripped ? { ...this.tripped, rules: [...this.tripped.rules] } : null, freezeAck: this.ack.map(a => ({ ...a })) }
  }

  budgetWithTrip(b?: SuperBudget): SuperBudget | undefined {
    return this.tripped ? { ...(budgetConfig(b) ?? { enabled: false }), tripped: { ...this.tripped, rules: [...this.tripped.rules] } } : budgetConfig(b)
  }

  /** 主动落盘与 renderer 的全量保存共用：只替换主进程负责的字段，保留其余配置（包括尚未落盘的输入）。 */
  mergeState(base: Record<string, unknown> | null, b?: SuperBudget): Record<string, unknown> {
    const sup = { ...base?.superAgent as Record<string, unknown> }, st = this.exportState()
    if (st.freeze) sup.freeze = st.freeze; else delete sup.freeze
    if (st.freezeAck.length) sup.freezeAck = st.freezeAck; else delete sup.freezeAck
    const budget = this.budgetWithTrip(b)
    if (budget) sup.budget = budget; else delete sup.budget
    return { ...base, superAgent: sup }
  }

  warningsList(): FreezeWarning[] {
    for (const [id, w] of this.warnings) if (w.until <= this.now()) this.warnings.delete(id)
    return [...this.warnings.values()].sort((a, b) => a.at - b.at)
  }

  /** 岛侧本地事实信号通道（如飞书通道空 answerers）：条件成立持续刷新 TTL，解除传 '' 撤横幅；文本未变化不重复推。 */
  signal(id: string, text: string, tone: FreezeWarning['tone'] = 'warn'): void {
    const cur = this.warnings.get(id), at = this.now()
    if (!text) { if (this.warnings.delete(id)) this.deps.onChange?.(false); return }
    if (cur && cur.text === text && cur.until > at) return
    this.warnings.set(id, { id, tone, text, at, until: at + 10 * 60_000 })
    this.deps.onChange?.(false)
  }
  private warn(id: string, text?: string, tone: FreezeWarning['tone'] = 'danger'): void {
    const cur = this.warnings.get(id), at = this.now()
    if (!text) { if (!this.warnings.delete(id)) return }
    else {
      if (cur && cur.until > at && (cur.text === text || id.startsWith('retry-storm:'))) return
      this.warnings.set(id, { id, tone, text, at, until: at + RETRY_WINDOW_MS })
    }
    this.deps.onChange?.(false) // 只补推装饰，不再次触发预算检查
  }
  private view(rules: readonly Rule[] = []): View { return this.deps.view?.() ?? { target: '', rules } }
  private access(v: View, target?: string): string | undefined {
    return v.error || (target !== undefined && v.target !== target ? '冻结清单属于另一个中台，请切回原连接' : undefined)
  }
  private async refresh(): Promise<string | undefined> {
    try { await this.deps.refresh?.() } catch (e) { return message(e) }
  }
  private async act(run: () => Promise<Result>): Promise<string | undefined> {
    try { const r = await run(); return (typeof r === 'boolean' ? r : r.ok) ? undefined : (typeof r !== 'boolean' && r.error) || '中台拒绝操作' }
    catch (e) { return message(e) }
  }

  /** 对账和首次冻结共用同一归属判定。快照上没有的规则不 POST；别人接手暂停的规则从清单移除。 */
  private async pauseList(st: Ledger, list: string[], initial: View) {
    const owned = new Set(st.rules), pending = new Set(st.pending), failures: Failure[] = [], paused: string[] = []
    let v = initial, rows = new Map(v.rules.map(r => [r.name, r]))
    for (const name of names(list)) {
      const row = rows.get(name)
      let error = this.access(v, st.target)
      if (!error && !row) error = '当前快照没有这条规则'
      if (!error && row?.paused) {
        if (row.pauseReason === st.marker && (owned.has(name) || pending.has(name))) owned.add(name)
        else owned.delete(name)
        pending.delete(name); continue
      }
      if (!error) {
        error = await this.act(() => this.deps.pause(name, st.marker!, v.target))
        const latest = this.view(initial.rules) // POST 的 await 是唯一允许切换中台/修改快照的间隙
        if (latest.rules !== v.rules) rows = new Map(latest.rules.map(r => [r.name, r]))
        v = latest
        if (!error) { owned.add(name); pending.delete(name); paused.push(name); continue }
        owned.delete(name) // 已确认当前不在暂停，失败只能进入 pending
      }
      if (!owned.has(name)) pending.add(name)
      failures.push({ name, error })
    }
    st.rules = [...owned]; st.pending = [...pending]
    return { paused, failures }
  }

  async freeze(ruleNames: string[] | undefined, source: SuperFreeze['source'], reason?: string) {
    return this.serial(async () => {
      const error = await this.refresh()
      if (error) return { ok: false, rules: [...this.state?.rules ?? []], error }
      const rows = (ruleNames ?? []).map(name => ({ name, paused: false, pauseReason: null }))
      return this.freezeLocked(this.view(rows), source, reason, ruleNames)
    })
  }
  private async freezeLocked(v: View, source: SuperFreeze['source'], reason?: string, selected?: string[], hits?: Ack[]) {
    const st = this.state ?? { frozen: true, since: this.now(), source, reason, rules: [], pending: [], target: v.target, marker: `${MARKER}:${randomUUID()}` } as Ledger
    const running = v.rules.filter(r => !r.paused).map(r => r.name)
    // 熔断已生效时导入的 Profile 可能新增规则；不把已由别人暂停的规则收入清单。
    const list = this.state ? [...st.rules, ...(st.pending ?? []), ...(st.source === 'budget' ? running : [])] : selected ?? running
    const blocked = this.access(v, st.target) || (st.thawing ? '解冻尚未完成，请重试解冻' : !list.length ? '没有可暂停的规则' : undefined)
    if (blocked) return { ok: false, rules: [...st.rules], error: blocked }
    const before = this.state && JSON.stringify(this.state)
    const { paused, failures } = await this.pauseList(st, list, v)
    const error = failures.length ? failureText('暂停', paused.length, failures) : undefined
    if (st.rules.length || this.state) {
      this.state = st
      if (hits?.length) {
        const { at, kind, window, value } = hits[0]
        this.tripped = { at, kind, window, value, rules: [...st.rules] }
        this.ack = hits // 人工解冻只确认本次已经展示的超限读数；不是永久关闭预算
      } else if (this.tripped && paused.length) this.tripped.rules = names([...this.tripped.rules, ...paused])
      if (before !== JSON.stringify(st)) this.deps.onChange?.(true)
    }
    this.warn('freeze-action', error)
    return { ok: !error && !!this.state, rules: [...st.rules], error }
  }

  async thaw(rows?: Rule[]) {
    return this.serial(async () => {
      const st = this.state, resumed: string[] = [], failures: Failure[] = []
      if (!st) return { ok: true, resumed }
      // 部分解冻后不再对账补 pause（包括重启）；只保留未能确认恢复的项供人工重试。
      const before = JSON.stringify(st), remaining = new Set(st.rules), pending = new Set(st.pending)
      st.thawing = true
      for (const name of names([...remaining, ...pending])) {
        // 取最新的中台状态，而非按钮看到的那帧。上游 resume 不接受 reason 条件，尽量贴近 POST 核对。
        let error = await this.refresh()
        const v = this.view(rows), row = v.rules.find(r => r.name === name)
        error ||= this.access(v, st.target) || (!row ? '当前快照没有这条规则' : undefined)
        if (!error && row?.paused && row.pauseReason === st.marker) {
          remaining.add(name); pending.delete(name)
          error = await this.act(() => this.deps.resume(name, v.target))
          if (!error) resumed.push(name)
        }
        if (error) failures.push({ name, error })
        else { remaining.delete(name); pending.delete(name) } // 已恢复 / 他人暂停，不再归本岛
      }
      st.rules = [...remaining]; st.pending = [...pending]
      if (!failures.length) { this.state = null; this.tripped = null }
      if (before !== JSON.stringify(this.state)) this.deps.onChange?.(true)
      const error = failures.length ? failureText('恢复', resumed.length, failures) : undefined
      this.warn('freeze-action', error)
      return { ok: !error, resumed, error }
    })
  }

  private async reconcileLocked(v: View) {
    const st = this.state
    if (!st || st.thawing) return
    const error = this.access(v, st.target)
    if (error) { this.warn('freeze-action', `冻结清单尚未对账：${error}`); return }
    if (st.rules.length || st.pending?.length || (st.source === 'budget' && v.rules.some(r => !r.paused))) await this.freezeLocked(v, st.source)
  }
  reconcile(rows: Rule[]): Promise<void> { return this.serial(() => this.reconcileLocked(this.view(rows))) }

  /** 同一时刻最多一份快照等待处理；获取最新预算/中台的函数在锁内求值，不排队重放旧快照。 */
  check(input: FreezeCheckInput | (() => FreezeCheckInput)): Promise<{ tripped: boolean }> {
    this.nextCheck = input
    return this.scheduled ??= this.serial(() => {
      const latest = this.nextCheck!
      this.scheduled = undefined; this.nextCheck = undefined
      return this.checkLocked(typeof latest === 'function' ? latest() : latest)
    })
  }
  private async checkLocked(input: FreezeCheckInput): Promise<{ tripped: boolean }> {
    const now = this.now(), b = input.budget
    this.warningsList()
    // 重试风暴（10 分钟窗 ≥3 次进入重试）。
    for (const w of input.work || []) {
      if (w.attempts <= 0) continue
      const key = `${w.provider}:${w.runId}:${w.attempts}`
      if (this.retrySeen.has(key)) continue
      this.retrySeen.set(key, { rule: w.rule, at: now })
      if (this.retrySeen.size > 400) for (const [k, v] of this.retrySeen) if (now - v.at > 3_600_000) this.retrySeen.delete(k)
    }
    const perRule = new Map<string, number>()
    for (const v of this.retrySeen.values()) if (now - v.at <= RETRY_WINDOW_MS) perRule.set(v.rule, (perRule.get(v.rule) || 0) + 1)
    for (const [rule, n] of perRule) if (n >= RETRY_THRESHOLD) this.warn(`retry-storm:${rule}`, `规则「${rule}」10 分钟内 ${n} 次进入重试——建议到「规则」里暂停它`, 'warn')

    const v = this.view(input.rules)
    if (this.state) { await this.reconcileLocked(v); return { tripped: false } }
    this.warn('budget-access', b?.enabled && v.error ? `预算保护不可用：${v.error}` : undefined)
    if (!b?.enabled || v.error) { this.warn('budget-missing'); return { tripped: false } }
    const missing: string[] = [], hits: Ack[] = [], keep: Ack[] = []
    for (const window of ['today', 'week'] as const) {
      const w = input.spend?.[window], label = window === 'today' ? '今天' : '近 7 天'
      for (const kind of ['cost', 'tokens'] as const) {
        const threshold = limit(b, window, kind)
        if (!positive(threshold)) continue
        const value = kind === 'cost' ? w?.costUsd : w?.tokens, count = kind === 'cost' ? w?.missingCost : w?.missingTokens
        const ack = this.ack.find(a => a.target === v.target && a.kind === kind && a.window === window && a.threshold === threshold && sameWindow(a, now))
        if (count !== 0 || value == null || !Number.isFinite(value)) {
          missing.push(`${label}${count ? `有 ${count} 轮` : ''}${kind === 'cost' ? '成本' : 'tokens'}未上报`)
          // 费用必须完整。已上报的 tokens 是下界：它本身已过线时仍能保护规则；
          // 部分值未过线则不能当作可靠的「回落」，也不能清掉已确认水位。
          if (kind === 'cost' || value == null || !Number.isFinite(value) || value < threshold) {
            if (ack) keep.push(ack)
            continue
          }
        }
        if (value < threshold) continue
        if (ack && value <= ack.value) { keep.push({ ...ack, value }); continue }
        hits.push({ at: now, kind, window, threshold, value, target: v.target })
      }
    }
    this.warn('budget-missing', missing.length ? `${missing.join('；')}，预算熔断可能失效` : undefined)
    if (hits.length && v.rules.some(r => !r.paused)) {
      const h = hits[0], fmt = (n: number) => h.kind === 'cost' ? `$${n}` : `${n} tokens`
      await this.freezeLocked(v, 'budget', `${h.window === 'today' ? '今天' : '近 7 天'}${h.kind === 'cost' ? '费用' : '用量'} ${fmt(h.value)} 达到阈值 ${fmt(h.threshold)}；恢复需人工`, undefined, [...hits, ...keep])
      if (this.tripped) return { tripped: true }
    }
    if (JSON.stringify(keep) !== JSON.stringify(this.ack)) { this.ack = keep; this.deps.onChange?.(true) }
    return { tripped: false }
  }
}
