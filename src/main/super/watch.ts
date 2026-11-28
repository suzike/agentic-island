// WP-13 产物心跳：只监视 claimed 轮；watchFiles 任一 mtime 更新 = 在动。
// settings 来自 saveState 的 ruleSettings（island-only，不进 rules.json）；fs 与时钟全部注入，可离线单测。
import { isAbsolute, join } from 'node:path'
import type { SuperRuleIslandSettings } from '../../shared/protocol'

export type WatchPhase = 'moving' | 'stalled' | 'pending'

/** 一次推给卡面的轮次状态（lastModified=null = 无产物信息） */
export interface WatchState {
  rule: string
  runId: number
  state: WatchPhase
  /** 最新产物的 mtime（epoch ms）；null = 没有任何产物心跳（watchFiles 未命中或未配置） */
  lastModified: number | null
  expectedMinutes: number | null
}

/** runs() 提供的 claimed 轮引用（cwd 用来解析相对 watchFiles） */
export interface WatchRunRef { rule: string; runId: number; startedAt: number; cwd?: string }

/** 可注入的定时器（测试用假时钟；缺省包一层全局 setInterval） */
export interface WatchTimers {
  setInterval: (fn: () => void, ms: number) => unknown
  clearInterval: (handle: unknown) => void
}

export interface WatchEngineDeps {
  /** fs.stat 包装：路径不存在/读不了返回 null，绝不抛错 */
  stat: (path: string) => Promise<{ mtimeMs: number } | null>
  /** 岛侧规则陪伴设置（saveState.superAgent.ruleSettings） */
  settings: (rule: string) => SuperRuleIslandSettings | undefined
  /** 当前 claimed 轮（仅领取中的轮次；终态轮由提供方移除） */
  runs: () => WatchRunRef[]
  /** 状态推送（同 rule+runId 状态不变不重复推） */
  onState: (rule: string, state: WatchState) => void
  now?: () => number
  timers?: WatchTimers
  /** 轮询间隔毫秒（缺省 30s） */
  intervalMs?: number
}

const MINUTE = 60_000
/** mtime 距 now 小于这个窗口 = 产物还在动 */
const MOVING_WINDOW_MS = 3 * MINUTE
const DEFAULT_INTERVAL_MS = 30_000

const defaultTimers: WatchTimers = {
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
}

/** 卡面一行文案（纯函数；pending 不出文案）。 */
export function watchLine(state: WatchPhase, minutesSinceStart: number, minutesSinceModified: number | null): string {
  const r = (n: number): number => Math.max(0, Math.round(n))
  if (state === 'moving') return `产物 ${r(minutesSinceModified ?? 0)} 分钟前仍在更新`
  if (state === 'stalled') {
    return minutesSinceModified == null
      ? `无产物信息，已超预期 ${r(minutesSinceStart)} 分钟`
      : `疑似卡住（超预期 ${r(minutesSinceStart)} 分钟，最后更新 ${r(minutesSinceModified)} 分钟前）`
  }
  return ''
}

export class WatchEngine {
  private readonly deps: WatchEngineDeps
  private readonly now: () => number
  private readonly timers: WatchTimers
  private readonly intervalMs: number
  /** 去重表：rule:runId → 上次推送的相位；轮次消失即清掉（重领后再变化会重新推） */
  private seen = new Map<string, WatchPhase>()
  private handle: unknown
  private busy = false

  constructor(deps: WatchEngineDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.timers = deps.timers ?? defaultTimers
    this.intervalMs = deps.intervalMs ?? DEFAULT_INTERVAL_MS
  }

  start(): void {
    if (this.handle !== undefined) return
    this.handle = this.timers.setInterval(() => { void this.tick() }, this.intervalMs)
  }

  stop(): void {
    if (this.handle === undefined) return
    this.timers.clearInterval(this.handle)
    this.handle = undefined
  }

  /** 一轮巡检：逐个 stat watchFiles 取最大 mtime → moving/stalled/pending；重入直接跳过。 */
  async tick(): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      const now = this.now()
      const claimed = new Set<string>()
      for (const run of this.deps.runs() ?? []) {
        if (!run?.rule || !Number.isSafeInteger(run.runId)) continue
        claimed.add(`${run.rule}:${run.runId}`)
        const cfg = this.deps.settings(run.rule) ?? {}
        const expected = typeof cfg.expectedMinutes === 'number' && cfg.expectedMinutes > 0 ? cfg.expectedMinutes : null
        const files = Array.isArray(cfg.watchFiles) ? cfg.watchFiles.filter((f) => typeof f === 'string' && f.trim()) : []
        let lastModified: number | null = null
        for (const f of files) {
          const path = isAbsolute(f) ? f : join(run.cwd ?? '.', f)
          const st = await this.deps.stat(path).catch(() => null)
          if (st && Number.isFinite(st.mtimeMs)) lastModified = lastModified == null ? st.mtimeMs : Math.max(lastModified, st.mtimeMs)
        }
        const minutesSinceStart = (now - run.startedAt) / MINUTE
        const state: WatchPhase = lastModified != null && now - lastModified < MOVING_WINDOW_MS
          ? 'moving'
          : expected != null && minutesSinceStart > expected ? 'stalled' : 'pending'
        const key = `${run.rule}:${run.runId}`
        if (this.seen.get(key) !== state) {
          this.seen.set(key, state)
          this.deps.onState(run.rule, { rule: run.rule, runId: run.runId, state, lastModified, expectedMinutes: expected })
        }
      }
      // 轮次终态/被移除后清掉去重键；同一轮重新领取时状态变化能再次推送
      for (const key of [...this.seen.keys()]) if (!claimed.has(key)) this.seen.delete(key)
    } finally {
      this.busy = false
    }
  }
}
