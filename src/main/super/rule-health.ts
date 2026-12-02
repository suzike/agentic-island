// WP-7 规则健康分：本地聚合（rule-days.jsonl）+ 固定权重评分（纯函数可单测）。
// 另承载两件岛侧"恶化沿"小事：A/B/C→D 恶化沿横幅（内存 + health.json 缓存基线），
// 以及 WP-13 完成提醒用的陪伴设置判定谓词（index.ts 挂现有 history 观察时调用）。
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SuperAgentSnapshot, SuperRuleHealth, SuperRuleIslandSettings, SuperRuleWeek, SuperSystemWarning } from '../../shared/protocol'

/** 一天一条：终态轮次聚合（供 14 天窗口与周桶） */
export type RuleDay = {
  day: string
  rule: string
  done: number
  nothing: number
  cancelled: number
  tokens: number | null
  cost: number | null
  accepted: number
  rejected: number
  asks: number
  retries: number
}

/** 重启不重复计数：已入账的 run/ask 键（环形封顶）、每个 run 已计过的重试次数、每规则上次健康等级（恶化沿基线）。 */
type HealthCache = {
  seen: string[]
  days: RuleDay[]
  grades?: Record<string, SuperRuleHealth['grade']>
  /** 已计过的 ask 卡键（provider:cardId）——同一张卡只算一次"打断" */
  seenAsks?: string[]
  /** provider:runId → 已计入 retries 的 attempts 水位（重启后继续增量计数） */
  retrySeen?: Record<string, number>
}

const DAY_MS = 86400000
/** 横幅条目存活窗（与 freeze 警示同量级）；恶化沿只在边沿响一次，超时自然消失。 */
const WARN_TTL_MS = 10 * 60_000
const dayKey = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

export class RuleHealth {
  private days: RuleDay[] = []
  private seen = new Set<string>()
  /** 已入账的 ask 卡键（provider:cardId）：同一张卡在多次快照里只算一次 */
  private seenAsks = new Set<string>()
  /** provider:runId → 已计入的 attempts 水位（重试次数按增量入账） */
  private retrySeen = new Map<string, number>()
  /** load() 的并发去重句柄：未 ready 时的 decide/ingestAsks 排队到加载完成 */
  private loading: Promise<void> | null = null
  /** WP-7 恶化沿基线：每规则上次评分等级（持久化，重启不重响） */
  private grades = new Map<string, SuperRuleHealth['grade']>()
  /** 横幅表（字段名避让 warnings() 方法，否则实例字段会遮蔽原型方法） */
  private warnMap = new Map<string, SuperSystemWarning>()
  private queue: Promise<void> = Promise.resolve()
  /** load() 完成前不 ingest——重启后 seen 未就绪时入账会重复计数。 */
  private ready = false

  private dir: string
  private now: () => number
  constructor(dir: string, now: () => number = Date.now) {
    this.dir = dir
    this.now = now
  }

  async load(): Promise<void> {
    try {
      const cache: HealthCache = JSON.parse(await readFile(join(this.dir, 'health.json'), 'utf8'))
      this.days = Array.isArray(cache.days) ? cache.days : []
      this.seen = new Set(cache.seen ?? [])
      this.seenAsks = new Set(cache.seenAsks ?? [])
      if (cache.retrySeen && typeof cache.retrySeen === 'object') {
        for (const [key, n] of Object.entries(cache.retrySeen)) {
          if (typeof n === 'number' && Number.isFinite(n) && n >= 0) this.retrySeen.set(key, n)
        }
      }
      if (cache.grades && typeof cache.grades === 'object') {
        for (const [rule, grade] of Object.entries(cache.grades)) {
          if (grade === 'A' || grade === 'B' || grade === 'C' || grade === 'D') this.grades.set(rule, grade)
        }
      }
    } catch { /* 首次运行无缓存 */ }
    this.ready = true
  }

  /** 保证 load 只跑一次（未 ready 时 decide/ingestAsks 用它排队，避免被异步水合覆盖）。 */
  ensureLoaded(): Promise<void> {
    if (this.ready) return Promise.resolve()
    if (!this.loading) this.loading = this.load()
    return this.loading
  }

  /** 每次快照调用：新终态 run 入账（done/nothing/cancelled + tokens/cost）。返回本次新入账的条目（index.ts 据此挂完成提醒与 autoPromote 观察）。 */
  ingest(history: SuperAgentSnapshot['history']): SuperAgentSnapshot['history'] {
    if (!this.ready) return []
    const fresh = history.filter((h) => {
      const key = `${h.provider}:${h.runId}`
      if (!h.outcome || this.seen.has(key)) return false
      this.seen.add(key)
      return true
    })
    if (!fresh.length) return []
    const day = dayKey(this.now())
    for (const h of fresh) {
      const row = this.day(h.rule, day)
      if (h.outcome === 'done') row.done += 1
      else if (h.outcome === 'nothing') row.nothing += 1
      else row.cancelled += 1
      if (h.tokens != null) row.tokens = (row.tokens ?? 0) + h.tokens
      if (h.costUsd != null) row.cost = (row.cost ?? 0) + h.costUsd
    }
    this.prune()
    void this.flush()
    return fresh
  }

  /** 每次快照调用：未拍板的 ask 卡按卡入账一次（askPerOutcome 的"打断"分子）。
   *  只统计 kind==='ask' 且有规则归属的卡；notice 是通知不是决策，不污染人工负担指标。
   *  岛离线期间创建又关闭的卡不会出现在快照里——如实少计，不推断。 */
  ingestAsks(asks: { provider: string; cardId: number; kind: 'ask' | 'notice'; rule: string | null }[]): void {
    if (!this.ready) return
    let changed = false
    for (const a of asks) {
      if (a.kind !== 'ask' || !a.rule) continue
      const key = `${a.provider}:${a.cardId}`
      if (this.seenAsks.has(key)) continue
      this.seenAsks.add(key)
      this.day(a.rule, dayKey(this.now())).asks += 1
      changed = true
    }
    if (changed) { this.prune(); void this.flush() }
  }

  /** 每次快照调用：按 attempts 增量累计重试（同一轮的多次重试都算，重启后从持久化水位继续）。
   *  attempts 只在运行/排队轮上可见；轮终态后从 work 消失，水位保留在 retrySeen 里等待清理。 */
  ingestWork(work: { provider: string; runId: number; rule: string; attempts: number }[]): void {
    if (!this.ready) return
    let changed = false
    for (const w of work) {
      if (w.attempts <= 0) continue
      const key = `${w.provider}:${w.runId}`
      const prev = this.retrySeen.get(key) ?? 0
      const delta = w.attempts - prev
      if (delta <= 0) continue
      this.retrySeen.set(key, w.attempts)
      this.day(w.rule, dayKey(this.now())).retries += delta
      changed = true
    }
    if (changed) { this.prune(); void this.flush() }
  }

  /** 裁决入账：answer=签收（resolve=nothing 语义并入当日 asks 计数之外单独记） */
  decide(rule: string, action: 'answer' | 'resolve'): void {
    // 启动早期 health.json 尚未水合：排队到 load 完成后再记，否则会被 load 覆盖丢失
    if (!this.ready) { void this.ensureLoaded().then(() => this.decide(rule, action)); return }
    const row = this.day(rule, dayKey(this.now()))
    if (action === 'answer') row.accepted += 1
    else row.rejected += 1
    void this.flush()
  }

  private day(rule: string, day: string): RuleDay {
    let row = this.days.find((r) => r.day === day && r.rule === rule)
    if (!row) {
      row = { day, rule, done: 0, nothing: 0, cancelled: 0, tokens: null, cost: null, accepted: 0, rejected: 0, asks: 0, retries: 0 }
      this.days.push(row)
    }
    return row
  }

  /** 缓存只保 30 天聚合 + 最近 5000 个 run/ask 键 + 最近 2000 个重试水位。 */
  private prune(): void {
    const cutoff = dayKey(this.now() - 30 * DAY_MS)
    this.days = this.days.filter((r) => r.day >= cutoff)
    this.seen = new Set([...this.seen].slice(-5000))
    this.seenAsks = new Set([...this.seenAsks].slice(-5000))
    if (this.retrySeen.size > 2000) {
      const keep = [...this.retrySeen.entries()].slice(-2000)
      this.retrySeen = new Map(keep)
    }
  }

  private async flush(): Promise<void> {
    this.queue = this.queue.then(async () => {
      try {
        await mkdir(this.dir, { recursive: true })
        const grades = this.grades.size ? Object.fromEntries(this.grades) : undefined
        await writeFile(join(this.dir, 'health.json'), JSON.stringify({
          seen: [...this.seen],
          days: this.days,
          ...(grades ? { grades } : {}),
          ...(this.seenAsks.size ? { seenAsks: [...this.seenAsks] } : {}),
          ...(this.retrySeen.size ? { retrySeen: Object.fromEntries(this.retrySeen) } : {})
        } satisfies HealthCache), 'utf8')
      } catch { /* 磁盘异常不阻塞主链路 */ }
    })
    this.queue.catch(() => {})
    return this.queue
  }

  /** WP-7 恶化沿：每次快照对每条规则调用。A/B/C→D 边沿发一次 sem.danger 横幅；持续 D 不重响，恢复 A/B/C 后基线自然重置。 */
  noteGrade(rule: string, health: SuperRuleHealth): void {
    const prev = this.grades.get(rule)
    if (prev === health.grade) return
    this.grades.set(rule, health.grade)
    if (health.grade === 'D' && prev && prev !== 'D') {
      this.warnMap.set(`health-d:${rule}`, {
        id: `health-d:${rule}`, tone: 'danger', at: this.now(), until: this.now() + WARN_TTL_MS,
        text: `规则「${rule}」健康分降至 D${health.flags.length ? `：${health.flags.join('、')}` : ''}——建议查看问题清单或暂停它`
      })
    }
    void this.flush()
  }

  /** 未过期的横幅（freeze.warningsList 同款形状，index.ts 合流进 snap.warnings）。 */
  warnings(): SuperSystemWarning[] {
    const now = this.now()
    for (const [id, w] of this.warnMap) if (w.until <= now) this.warnMap.delete(id)
    return [...this.warnMap.values()].sort((a, b) => a.at - b.at).map((w) => ({ ...w }))
  }

  /** 渲染层快照合并用：近 14 天评分（verifyPassRate 来自最近轮次的验证证据，无证据不传）。 */
  score(rule: string, verifyPassRate?: number): SuperRuleHealth {
    return score(this.days.filter((r) => r.rule === rule), this.now(), verifyPassRate)
  }

  /** WP-7 周回顾（super-health.weekly 下发）：单规则的周桶（按周升序）。 */
  weeklyOf(rule: string): SuperRuleWeek[] {
    return weekly(this.days.filter((r) => r.rule === rule), this.now())
  }

  /** WP-15 静默窗战报的花费归因：覆盖日期内、限指定规则的花费合计；一条花费数据都没有 → null（"若可得"语义）。 */
  costOfDays(rules: string[], fromDay: string, toDay: string): number | null {
    const set = new Set(rules)
    let sum = 0
    let seen = false
    for (const r of this.days) {
      if (!set.has(r.rule) || r.day < fromDay || r.day > toDay) continue
      if (r.cost != null) {
        sum += r.cost
        seen = true
      }
    }
    return seen ? sum : null
  }
}

/** 固定权重评分（spec §5 WP-7；单测直测）。verifyPassRate 来自 WP-2 证据（有数据才传）。 */
export function score(days: RuleDay[], now = Date.now(), verifyPassRate?: number): SuperRuleHealth {
  const cutoff = dayKey(now - 14 * DAY_MS)
  const recent = days.filter((r) => r.day >= cutoff)
  const sum = (pick: (r: RuleDay) => number | null | undefined): number =>
    recent.reduce((acc, r) => acc + (pick(r) ?? 0), 0)
  const done = sum((r) => r.done)
  const nothing = sum((r) => r.nothing)
  const cancelled = sum((r) => r.cancelled)
  const outcomes = done + nothing + cancelled
  const successRate = outcomes > 0 ? done / outcomes : 0
  const retries = sum((r) => r.retries)
  const asks = sum((r) => r.asks)
  const accepted = sum((r) => r.accepted)
  const rejected = sum((r) => r.rejected)
  const cost = sum((r) => r.cost)
  const flags: string[] = []
  const last7 = recent.filter((r) => r.day >= dayKey(now - 7 * DAY_MS))
  const done7 = last7.reduce((a, r) => a + r.done, 0)
  if (done7 === 0) flags.push('7 天无成功')
  if (outcomes > 0 && retries / outcomes > 0.3) flags.push('重试率 >0.3')
  if (outcomes > 0 && asks / outcomes > 0.8) flags.push('每产出打断 >0.8')
  if (verifyPassRate != null && verifyPassRate < 1) flags.push('验证未全过')
  const answers = accepted + rejected
  const acceptRate = answers > 0 ? accepted / answers : null
  if (cost > 0.5 && acceptRate != null && acceptRate < 0.5) flags.push('烧钱且签收率低')
  return {
    grade: gradeOf(successRate, flags.length, verifyPassRate),
    successRate14d: successRate,
    retryRate14d: outcomes > 0 ? retries / outcomes : 0,
    askPerOutcome: outcomes > 0 ? asks / outcomes : 0,
    costPerAccepted14d: accepted > 0 ? cost / accepted : undefined,
    daysSinceLastSuccess: lastSuccessDays(days, now),
    flags,
  }
}

function gradeOf(success: number, flagCount: number, verify: number | undefined): 'A' | 'B' | 'C' | 'D' {
  if (success >= 0.9 && (verify === undefined || verify >= 0.95)) return 'A'
  if (success >= 0.7) return 'B'
  if (success >= 0.4 || flagCount >= 1) return 'C'
  return 'D'
}
function lastSuccessDays(rows: RuleDay[], now: number): number | null {
  const latest = rows.filter((r) => r.done > 0).map((r) => r.day).sort().at(-1)
  if (!latest) return null
  return Math.max(0, Math.round((now - Date.parse(`${latest}T00:00:00Z`)) / DAY_MS))
}

/** 周粒度回顾（与岛复盘联动的数据源）：按自然周（UTC 周一起算）分桶，按周升序。 */
export function weekly(days: RuleDay[], now = Date.now()): SuperRuleWeek[] {
  const mondayOf = (day: string): string => {
    const d = new Date(`${day}T00:00:00Z`)
    const shift = (d.getUTCDay() + 6) % 7
    return new Date(d.getTime() - shift * DAY_MS).toISOString().slice(0, 10)
  }
  const map = new Map<string, SuperRuleWeek>()
  for (const r of days) {
    const week = mondayOf(r.day)
    let row = map.get(week)
    if (!row) {
      row = { week, done: 0, nothing: 0, cancelled: 0, accepted: 0, rejected: 0, cost: 0 }
      map.set(week, row)
    }
    row.done += r.done
    row.nothing += r.nothing
    row.cancelled += r.cancelled
    row.accepted += r.accepted
    row.rejected += r.rejected
    row.cost += r.cost ?? 0
  }
  return [...map.values()].sort((a, b) => a.week < b.week ? -1 : 1)
}

/** WP-13 完成提醒的判定谓词：启用了陪伴设置（expectedMinutes 或 watchFiles 非空）才算"陪伴中"。 */
export function companionActive(s?: SuperRuleIslandSettings | null): boolean {
  if (!s || typeof s !== 'object') return false
  if (typeof s.expectedMinutes === 'number' && s.expectedMinutes > 0) return true
  return Array.isArray(s.watchFiles) && s.watchFiles.length > 0
}
