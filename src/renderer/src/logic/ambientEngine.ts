// 情境优先级引擎（迷你条升级 M1，蓝本 docs/ambient-bar-upgrade-spec.md §4）。
// 把全岛数据快照压成「当前应显示的一件事」，栈序：
//   P0 必知（审批/等待回复/循环待拍板/15 分钟内日程/到期待办/系统警示）
//   > P1 活动脉搏（Agent/终端/循环轮次，静默更新永不插播）
//   > P2 专注搭档 > P3 下一步待办（One Thing 挑一件）> P4 轮播兜底。
// 纯逻辑、raw-node 可直载（顶层仅 type import）；防御式取值、永不抛错。

import type { AmbientStatus } from './ambientBar'

/** 日程快照子集（与 protocol CalendarEvent 结构兼容） */
export interface AmbientMeetingLite { id?: string; title?: string; start?: number; end?: number; link?: string }

/** 待办快照子集（与 types TodoItem 结构兼容） */
export interface AmbientTodoLite {
  id: number
  text?: string
  due?: number
  done?: boolean
  priority?: 1 | 2 | 3
  pinned?: boolean
}

/** Agent 快照子集（与 protocol AgentState 结构兼容） */
export interface AmbientAgentLite { id?: string; status?: string; proj?: string; backend?: string; startedAt?: number }

/** 终端池快照子集（与 logic/ambientBar AmbientTerminals 兼容） */
export interface AmbientTerminalsLite { sessions?: number; running?: number; suspended?: number; lost?: number }

/** 循环进行中轮次子集（与 protocol SuperWork 兼容；上游无开始时间，耗时不虚造） */
export interface AmbientSuperWorkLite { id?: string; rule?: string; agent?: string | null; state?: string }

/** 循环系统警示子集（与 protocol SuperSystemWarning 兼容） */
export interface AmbientSuperWarningLite { id?: string; tone?: string; text?: string; until?: number }

/** 番茄钟子集（与 logic/pomodoro PomoState 兼容） */
export interface AmbientPomoLite { phase?: string; endsAt?: number; round?: number }

/** 情境修饰：勿扰/深夜/外部让位静态化 + 空闲收纳 */
export interface AmbientSituation {
  dnd?: boolean
  /** 守夜时段（App 侧按 23:00–07:00 计算） */
  night?: boolean
  /** 全屏演示/外部让位（复用 external-yield 语义；当前 App 未接，引擎先支持） */
  presenting?: boolean
  /** 场景模式（spec §3.5）：meeting/focus 把日程/待办/警示类 P0 静默降级，审批与拍板不受影响 */
  scene?: 'code' | 'meeting' | 'focus' | 'dnd'
  /** 指针空闲分钟数（现有 mousemove 链路维护，零新增轮询） */
  idleMinutes?: number
  /** 手动收纳（右键「收纳 30 分钟」） */
  forceStow?: boolean
}

export interface AmbientEngineInput {
  now?: number
  /** 前台待裁决审批数（WP-18 loud 口径） */
  pending?: number
  pendingProject?: string
  waiting?: number
  waitingProject?: string
  /** 全岛「需要你」计数（WP-17 统一决策队列，needsYouLoud） */
  loopPending?: number
  /** WP-4 循环冻结中 */
  frozen?: boolean
  /** 旧口径到期待办计数；传了 todos 时以 todos 精算（到期 + 10 分钟内 → P0） */
  dueTodos?: number
  meetings?: AmbientMeetingLite[]
  todos?: AmbientTodoLite[]
  agents?: AmbientAgentLite[]
  terminals?: AmbientTerminalsLite
  superWork?: AmbientSuperWorkLite[]
  superWarnings?: AmbientSuperWarningLite[]
  pomo?: AmbientPomoLite | null
  /** 专注模式（静默 25 分钟）剩余 ms */
  focusRemainMs?: number | null
  /** P3「换一件」：本轮排除的待办 id */
  todoExcludeId?: number | null
  /** P0「稍后提醒」清单（调用方持有状态；到期的条目由引擎自然失效） */
  snoozes?: AmbientSnoozeLite[]
  /** 智能休息提醒输入（spec §3.10）：连续活跃毫秒（调用方从空闲链路维护）+ 总闸 + 上次提醒时刻 */
  restSuggest?: { activeMs: number; masterOn: boolean; lastAt?: number }
  situation?: AmbientSituation
}

/** P0 稍后提醒：15 分钟后对该类事件重插播（spec §3.2/§4） */
export interface AmbientSnoozeLite { kind: string; remindAt: number }

/** 「稍后提醒」默认时长（15 分钟） */
export const SNOOZE_REMIND_MS = 15 * 60_000

/** 该类事件当前生效的延后时刻（remindAt > now）；无/已过期 → null。防御式取值，永不抛错 */
export function activeSnoozeRemindAt(snoozes: AmbientSnoozeLite[] | undefined, kind: string, now: number): number | null {
  if (!Array.isArray(snoozes)) return null
  let best: number | null = null
  for (const s of snoozes) {
    if (!s || s.kind !== kind) continue
    const at = num(s.remindAt, NaN)
    if (!Number.isFinite(at) || at <= now) continue
    if (best == null || at < best) best = at
  }
  return best
}

/** P0 触发窗：日程开始前 15 分钟 */
export const MEETING_P0_WINDOW_MS = 15 * 60_000
/** P0 触发窗：待办到期后 / 10 分钟内将到期 */
export const TODO_P0_WINDOW_MS = 10 * 60_000
/** 空闲收纳阈值（Bartender 范式） */
export const STOW_AFTER_MIN = 30

// ===== Stage 2 常量集中（spec §5.2/§3.2/§8.3；设置可调的接口从这里取默认值）=====
/** peek hover 门槛（业界默认 300ms；设置可调，上限 1.5s——200ms 扫过必弹是反模式） */
export const PEEK_HOVER_DELAY_MS = 300
export const PEEK_HOVER_DELAY_MAX_MS = 1500
/** peek 移出宽限（微抖不闪收；peek 与条合并命中区由渲染层容器实现） */
export const PEEK_GRACE_MS = 100
/** HUD 档驻留（1.5–2s 取中值；事件卡档 8s 见渲染层 PEAK_HOLD_MS） */
export const HUD_HOLD_MS = 1800
/** expanded 面板高度上限（px） */
export const EXPANDED_MAX_H_PX = 220
/** 形态编排 spring（§8.3 r1 定稿：boring.notch ContentView 实测换算）：
 *  进 stiffness 224 / damping 24 ≈420ms 带微过冲；出 stiffness 195 / damping 28 临界阻尼零回弹 */
export const MORPH_SPRING_IN = { type: 'spring', stiffness: 224, damping: 24 } as const
export const MORPH_SPRING_OUT = { type: 'spring', stiffness: 195, damping: 28 } as const

const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)

const hhmm = (ts: number): string => {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** P1 耗时文案（分钟粒度；「3m」/「1h 05m」） */
export const fmtElapsedMin = (ms: number): string => {
  const min = Math.max(0, Math.floor(ms / 60000))
  if (min < 60) return `${min}m`
  return `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}m`
}

const clip = (v: unknown, max: number): string => String(v ?? '').trim().slice(0, max)

/** 15 分钟窗命中（spec §4.1 upcomingMeeting）：start-now ∈ (0, 15min] → P0；开始后/过期 → 退出窗口 */
export function upcomingMeeting(
  meetings: AmbientMeetingLite[] | undefined,
  now: number,
  windowMs: number = MEETING_P0_WINDOW_MS
): { title: string; start: number; link?: string; remainMin: number } | null {
  if (!Array.isArray(meetings)) return null
  let best: { title: string; start: number; link?: string; remainMin: number } | null = null
  for (const m of meetings) {
    const start = num(m && m.start, NaN)
    if (!Number.isFinite(start)) continue
    const lead = start - now
    if (lead <= 0 || lead > windowMs) continue
    if (!best || start < best.start) {
      best = { title: clip(m.title, 20) || '日程', start, link: typeof m.link === 'string' && m.link ? m.link : undefined, remainMin: Math.max(1, Math.round(lead / 60000)) }
    }
  }
  return best
}

/** 最近一条未来日程（勿扰卡的「勿扰 · 14:00 评审」副文本；不限 15 分钟窗） */
export function nextMeetingLabel(meetings: AmbientMeetingLite[] | undefined, now: number): string {
  if (!Array.isArray(meetings)) return ''
  let best: AmbientMeetingLite | null = null
  for (const m of meetings) {
    const start = num(m && m.start, NaN)
    if (!Number.isFinite(start) || start <= now) continue
    if (!best || start < num(best.start, Infinity)) best = m
  }
  return best ? `${hhmm(num(best.start))} ${clip(best.title, 14)}` : ''
}

/**
 * P3 下一步待办（One Thing 范式）：每轮只推荐一件。
 * 挑法：due 最近（含未来的）> 置顶 > 优先级 > id；已到期/10 分钟内到期的归 P0，不进本槽。
 * excludeId 用于「换一件」：按同序取下一条。
 */
export function nextTodo(todos: AmbientTodoLite[] | undefined, now: number, excludeId?: number | null): AmbientTodoLite | null {
  const p0Limit = now + TODO_P0_WINDOW_MS
  const cands = (Array.isArray(todos) ? todos : []).filter((t) => {
    if (!t || t.done || typeof t.id !== 'number') return false
    if (excludeId != null && t.id === excludeId) return false
    if (typeof t.due === 'number' && Number.isFinite(t.due) && t.due <= p0Limit) return false
    return true
  })
  if (!cands.length) return null
  const prioRank = (p: unknown): number => (p === 1 ? 0 : p === 2 ? 1 : 2)
  cands.sort((a, b) => {
    const ad = typeof a.due === 'number' && Number.isFinite(a.due) ? a.due : Number.POSITIVE_INFINITY
    const bd = typeof b.due === 'number' && Number.isFinite(b.due) ? b.due : Number.POSITIVE_INFINITY
    if (ad !== bd) return ad - bd
    const ap = a.pinned ? 0 : 1
    const bp = b.pinned ? 0 : 1
    if (ap !== bp) return ap - bp
    const ar = prioRank(a.priority)
    const br = prioRank(b.priority)
    if (ar !== br) return ar - br
    return a.id - b.id
  })
  return cands[0]
}

const idleCard = (): AmbientStatus => ({
  kind: 'idle', label: '工作台就绪', detail: '暂无待处理事项', count: 0, urgent: false, target: null, level: 4, motion: 'none'
})

/** 引擎主入口：永不抛错（外层兜底 idle 卡），输出扩展 AmbientStatus（level/calm/stow/todoId/remainMs/elapsedMin/motion） */
export function deriveAmbientCard(input: AmbientEngineInput): AmbientStatus {
  try {
    return computeCard(input)
  } catch {
    return idleCard()
  }
}

function computeCard(input: AmbientEngineInput): AmbientStatus {
  const now = num(input.now, Date.now())
  const sit = input.situation || {}
  const calmSit = !!(sit.dnd || sit.night || sit.presenting)
  let card: AmbientStatus | null = null

  // —— P0 必知事件（栈顶；同层内按 触发条件 顺序取最该先看的一件，其余折叠计数）——
  const pending = num(input.pending)
  const waiting = num(input.waiting)
  const loopPending = num(input.loopPending)
  if (pending > 0) {
    card = { kind: 'approval', label: '等待审批', detail: input.pendingProject || `${pending} 个请求待处理`, count: pending, urgent: true, target: 'agents', level: 0 }
  } else if (waiting > 0) {
    card = { kind: 'waiting', label: '等待回复', detail: input.waitingProject || `${waiting} 个会话需要你`, count: waiting, urgent: true, target: 'agents', level: 0 }
  } else if (loopPending > 0) {
    card = { kind: 'loop', label: '需要你', detail: `全岛 ${loopPending} 项等你处理`, count: loopPending, urgent: true, target: 'loop', level: 0 }
  } else if (input.frozen) {
    card = { kind: 'quiet', label: '已冻结', detail: '后台循环已全部暂停', count: 0, urgent: false, target: 'loop', level: 0 }
  } else {
    const mtg = upcomingMeeting(input.meetings, now)
    if (mtg) {
      card = { kind: 'meeting', label: `${hhmm(mtg.start)} ${mtg.title}`, detail: `${mtg.remainMin} 分钟后${mtg.link ? ' · 可入会' : ''}`, count: 0, urgent: true, target: 'todos', level: 0 }
    }
  }
  if (!card) {
    // 到期待办：已到期或 10 分钟内到期（spec §2.3——同一数据源按时间距离分 P0/P3 两级）
    const todos = Array.isArray(input.todos) ? input.todos : []
    const limit = now + TODO_P0_WINDOW_MS
    const dueList = todos.filter((t) => t && !t.done && typeof t.due === 'number' && Number.isFinite(t.due) && t.due <= limit)
    if (dueList.length) {
      card = {
        kind: 'due', label: '待办到时',
        detail: dueList.length === 1 ? clip(dueList[0].text, 24) || '1 项需要处理' : `${dueList.length} 项需要处理`,
        count: dueList.length, urgent: true, target: 'todos', level: 0
      }
    }
  }
  if (!card) {
    const warns = (Array.isArray(input.superWarnings) ? input.superWarnings : []).filter((w) => w && num(w.until, 0) > now)
    if (warns.length) {
      const top = warns.find((w) => w.tone === 'danger') || warns[0]
      card = { kind: 'warning', label: '系统警示', detail: clip(top.text, 40) || '循环系统需要注意', count: warns.length, urgent: top.tone === 'danger', target: 'loop', level: 0 }
    }
  }
  if (!card) {
    // 智能休息提醒（spec §3.10）：连续工作 ≥90 分钟且非空闲 → 一次弱插播；频次由 shouldRemind 钳（每 4 小时至多一次）
    const rest = input.restSuggest
    if (rest && shouldSuggestRest(rest.activeMs, num(sit.idleMinutes, 99), rest.masterOn !== false, rest.lastAt, now)) {
      card = { kind: 'rest', label: '该休息了', detail: `连续工作 ${fmtElapsedMin(rest.activeMs)} · 起来走走，5 分钟就好`, count: 0, urgent: false, target: null, level: 0 }
    }
  }
  if (!card && num(input.dueTodos) > 0) {
    // 旧口径兜底：调用方没传 todos 数组时仍保留到期待办的 P0 语义
    card = { kind: 'due', label: '待办到时', detail: `${num(input.dueTodos)} 项需要处理`, count: num(input.dueTodos), urgent: true, target: 'todos', level: 0 }
  }

  // —— P1 活动脉搏（静默更新，永不插播）——
  if (!card) {
    const running = (Array.isArray(input.agents) ? input.agents : []).filter((a) => a && a.status === 'running')
    if (running.length) {
      const first = running.reduce((a, b) => ((num(a.startedAt) || Infinity) <= (num(b.startedAt) || Infinity) ? a : b))
      const startedAt = num(first.startedAt, 0)
      const elapsedMin = startedAt > 0 && startedAt <= now ? Math.floor((now - startedAt) / 60000) : undefined
      const proj = first.proj || first.backend || ''
      card = {
        kind: 'running', label: 'Agent 工作中',
        detail: proj && elapsedMin != null ? `${proj} · 已跑 ${fmtElapsedMin(now - startedAt)}` : proj || `${running.length} 个会话运行中`,
        count: running.length, urgent: false, target: 'agents', level: 1, elapsedMin, motion: 'none'
      }
    }
  }
  if (!card) {
    const t = input.terminals
    if (t && num(t.lost) > 0) {
      card = { kind: 'quiet', label: '终端断连', detail: `${num(t.lost)} 个会话 PTY 断开 · 可在终端分区重连`, count: num(t.lost), urgent: false, target: 'term', level: 1, motion: 'none' }
    } else if (t && num(t.running) > 0) {
      card = { kind: 'running', label: '终端执行中', detail: `${num(t.running)} 个命令运行 · ${num(t.sessions)} 会话`, count: num(t.running), urgent: false, target: 'term', level: 1, motion: 'none' }
    }
  }
  if (!card) {
    const work = Array.isArray(input.superWork) ? input.superWork.filter(Boolean) : []
    if (work.length) {
      card = { kind: 'loopwork', label: '循环进行中', detail: `${work.length} 轮 · ${clip(work[0].rule, 16) || '排队中'}`, count: work.length, urgent: false, target: 'loop', level: 1, motion: 'none' }
    }
  }

  // P3 候选先算一次：P2 专注卡的「当前任务名」复用它（One Thing 范式只有一件，两处一致）
  const todo = nextTodo(input.todos, now, input.todoExcludeId)

  // —— P2 专注搭档（番茄/专注模式；倒计时由渲染层本地 1Hz ref 走字，不走数据通道）——
  if (!card) {
    const pomo = input.pomo
    if (pomo && pomo.phase && pomo.phase !== 'idle' && num(pomo.endsAt, 0) > now) {
      const work = pomo.phase === 'work'
      const task = todo ? clip(todo.text, 14) : ''
      card = {
        kind: work ? 'focus' : 'quiet',
        label: work ? '专注' : pomo.phase === 'longbreak' ? '长休' : '小憩',
        detail: `第 ${num(pomo.round) + 1} 轮${task ? ` · ${task}` : ''}`,
        count: 0, urgent: false, target: null, level: 2, remainMs: num(pomo.endsAt) - now, motion: 'none'
      }
    } else if (num(input.focusRemainMs, 0) > 0) {
      card = { kind: 'focus', label: '专注模式', detail: '静默通知中', count: 0, urgent: false, target: null, level: 2, remainMs: num(input.focusRemainMs), motion: 'none' }
    }
  }

  // —— P3 下一步待办（主题色中性，完全静态）+ 推荐理由（spec §3.10 规则生成，零 LLM）——
  if (!card && todo) {
    const dueTxt = typeof todo.due === 'number' && Number.isFinite(todo.due) && todo.due > now ? `${hhmm(todo.due)} 截止` : ''
    card = {
      kind: 'next', label: `下一步：${clip(todo.text, 18) || '待办'}`,
      detail: dueTxt || nextTodoReason(todo, now),
      count: 0, urgent: false, target: 'todos', level: 3, todoId: todo.id, motion: 'none'
    }
  }

  // —— P4 轮播兜底（渲染层继续用现有牌组；引擎只宣告「轮播接管」）——
  if (!card) card = idleCard()

  // —— 场景模式（spec §3.5）：会议/专注场景把日程/待办/警示类 P0 静默降级（保留可见但不插播不响铃）；
  //     审批/等待/拍板类 P0 不受影响——需要用户裁决的事在任何场景都要能看到 ——
  if ((sit.scene === 'meeting' || sit.scene === 'focus') && card && (card.level ?? 4) === 0 &&
    (card.kind === 'meeting' || card.kind === 'due' || card.kind === 'warning' || card.kind === 'rest')) {
    card = { ...card, level: 3, urgent: false, motion: 'none', detail: `${card.detail} · 已静默（${sit.scene === 'meeting' ? '会议' : '专注'}模式）` }
  }

  // —— 情境修饰（spec §4.2）：勿扰/深夜/演示 → 静态化；勿扰下 P1+ 让位给「勿扰 · 下一议程」——
  if (calmSit && (card.level ?? 4) > 0) {
    card = sit.dnd || sit.presenting
      ? { kind: 'quiet', label: '会议勿扰', detail: nextMeetingLabel(input.meetings, now) || '通知已静默', count: 0, urgent: false, target: 'todos', level: 4 }
      : { kind: 'quiet', label: '守夜', detail: hhmm(now), count: 0, urgent: false, target: null, level: 4 }
  }
  if (calmSit) card.calm = true
  // 稍后提醒（spec §4）：P0 被「稍后」后的生效期内 suppress 插播——remindAt 到期后自然恢复 peak 资格
  if (card.level === 0) {
    const remindAt = activeSnoozeRemindAt(input.snoozes, card.kind, now)
    if (remindAt != null) card.remindAt = remindAt
  }
  // 插播语义：仅 P0 新事件 peak-eligible；calm 全静态（无 ping 无插播无响铃）
  card.motion = card.level === 0 && !card.calm ? 'peak' : 'none'
  // 空闲收纳（Bartender 范式）：仅作用于 P3/P4 低价值内容；P0–P2 照常可见
  const idleMin = num(sit.idleMinutes, 0)
  if ((idleMin >= STOW_AFTER_MIN || sit.forceStow) && (card.level ?? 4) >= 3) {
    card.stow = true
    if (card.kind === 'idle') card.detail = `暂无待处理 · ${hhmm(now)}`
  }
  return card
}

// ===== 插播协议（spec §4.3 / §5.2）：P0 新事件宽度 morph；同类 1 分钟合并窗；≤2 次/分钟硬顶 =====

export interface AmbientPeakState { key: string; at: number }

/** 同类事件合并窗：1 分钟内同类 P0 只插播一次 */
export const PEAK_MERGE_WINDOW_MS = 60_000
/** 硬顶：每分钟 ≤2 次插播（spec §5.2） */
export const PEAK_MIN_GAP_MS = 30_000

/** 该卡是否应该触发插播动画（渲染层持有 last 状态；P1 静默更新在此被天然挡住） */
export function shouldPeak(card: AmbientStatus, last: AmbientPeakState | null, now: number): boolean {
  if (!card || card.level !== 0 || card.calm || card.motion !== 'peak') return false
  // 「稍后提醒」生效期内不插播（spec §4）：到期后 remindAt 从卡上消失，本判定自然放行重插播
  if (card.remindAt != null && card.remindAt > now) return false
  if (!last) return true
  const gap = now - last.at
  if (gap < PEAK_MIN_GAP_MS) return false
  if (last.key === card.kind && gap < PEAK_MERGE_WINDOW_MS) return false
  return true
}

// ===== 命令结果速报（HUD 档文案提取，spec §3.9）：退出码 + 输出尾关键数字词表 =====

export interface CommandSummary {
  /** 退出码为 0 且输出尾无错误词 → true（成功绿 / 失败红） */
  ok: boolean
  /** HUD 主文案：`npm test · 12.4s`（命令截 26 字） */
  label: string
  /** 关键数字副文案：`32 通过 · 2 失败` / `退出码 1` / `输出含错误` */
  meta: string
  /** 测试数字提取（缺失 undefined，如实不虚造） */
  passed?: number
  failed?: number
}

/** 耗时人话（<60s 一位小数秒；≥60s 分秒） */
export function fmtDurationSec(ms: number): string {
  const s = Math.max(0, ms) / 1000
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)}s`
  const m = Math.floor(s / 60)
  return `${m}m ${String(Math.round(s % 60)).padStart(2, '0')}s`
}

const SUMMARY_FAIL_WORDS = ['ERROR', 'FATAL', '失败'] as const

/** 从输出尾提取测试通过/失败数（jest/vitest/pytest/go 风格 + 中文「N 通过/N 失败」） */
function extractTestCounts(tail: string): { passed?: number; failed?: number } {
  const out: { passed?: number; failed?: number } = {}
  if (!tail) return out
  const pass = tail.match(/(\d+)\s*(?:个)?\s*(?:通过|passed|passing)/i)
  if (pass) out.passed = Number(pass[1])
  const fail = tail.match(/(\d+)\s*(?:个)?\s*(?:失败|failed|failing|errors?)/i)
  if (fail) out.failed = Number(fail[1])
  return out
}

/**
 * 命令结果速报（HUD 档，§3.9）：`✓ npm test · 12s · 0 失败`。
 * 失败判定：退出码非零优先；退出码 0 时输出尾命中错误词表也算失败——
 * 词表匹配前先剥掉「N 通过/失败/errors」计数行（"0 failed / Found 0 errors" 是成功语义，
 * 不允许被词表误判成失败）。
 */
export function extractCommandSummary(command: string, exitCode: number, durationMs: number, tail?: string): CommandSummary {
  const cmd = clip(command, 26) || '命令'
  const counts = extractTestCounts(tail || '')
  const cleanTail = (tail || '').replace(/(\d+)\s*(?:个)?\s*(?:通过|passed|passing|失败|failed|failing|errors?)\b/gi, ' ')
  const wordHit = SUMMARY_FAIL_WORDS.some((w) => cleanTail.includes(w))
  const failed = exitCode !== 0 || (counts.failed == null && wordHit)
  const metaParts: string[] = []
  if (counts.passed != null) metaParts.push(`${counts.passed} 通过`)
  if (counts.failed != null) metaParts.push(`${counts.failed} 失败`)
  if (!metaParts.length) metaParts.push(failed ? `退出码 ${exitCode}` : '成功')
  return {
    ok: !failed, label: `${cmd} · ${fmtDurationSec(durationMs)}`, meta: metaParts.join(' · '),
    ...(counts.passed != null ? { passed: counts.passed } : {}), ...(counts.failed != null ? { failed: counts.failed } : {})
  }
}

// ===== 智能域（spec §3.10）：频次钳制 + 休息判定 + P3 推荐理由（全部纯函数，零 LLM）=====

/** 各类主动提醒的最小间隔（总闸关闭时全部静默） */
export const REMINDER_LIMITS_MS: Record<string, number> = {
  rest: 4 * 60 * 60_000,       // 休息提醒：每 4 小时至多一次（≈每上半天一次）
  gitStale: 24 * 60 * 60_000,  // git 未提交建议：每天 ≤1 次
  merge: 7 * 24 * 60 * 60_000, // 待办合并建议：每周 ≤1 次
  brief: 20 * 60 * 60_000      // 晨间简报：一天 ≤1 次（20h 窗覆盖跨天漂移）
}

/** 频次钳制：该类提醒现在是否允许（无记录=允许；未注册 kind=不允许——白名单制防滥用） */
export function shouldRemind(kind: string, lastAt: number | undefined, now: number, masterOn = true): boolean {
  if (!masterOn) return false
  const limit = REMINDER_LIMITS_MS[kind]
  if (!limit) return false
  if (!(typeof lastAt === 'number') || !(lastAt > 0)) return true
  return now - lastAt >= limit
}

/** 连续工作 90 分钟且未空闲（idleMinutes<5）→ 建议休息 */
export const REST_AFTER_ACTIVE_MS = 90 * 60_000
export function shouldSuggestRest(activeMs: number, idleMinutes: number, masterOn: boolean, lastAt: number | undefined, now: number): boolean {
  return masterOn && activeMs >= REST_AFTER_ACTIVE_MS && idleMinutes < 5 && shouldRemind('rest', lastAt, now)
}

/** P3 推荐理由（规则生成一句话，spec §3.10）：到期临近>置顶>优先级>顺序 */
export function nextTodoReason(todo: { due?: number; pinned?: boolean; priority?: number } | null | undefined, now: number): string {
  if (!todo) return '待处理'
  if (typeof todo.due === 'number' && Number.isFinite(todo.due) && todo.due > 0) {
    const diff = todo.due - now
    if (diff <= 10 * 60_000) return '即将到期'
    if (diff <= 60 * 60_000) return '一小时内到期'
    if (diff <= 24 * 60 * 60_000) return '今天到期'
  }
  if (todo.pinned) return '你置顶的'
  if (todo.priority === 1) return '优先级最高'
  if (todo.priority === 2) return '重要事项'
  return '按顺序轮到这件'
}
