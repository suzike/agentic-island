export type AmbientStatusKind = 'approval' | 'waiting' | 'due' | 'focus' | 'quiet' | 'running' | 'idle'

export interface AmbientStatus {
  kind: AmbientStatusKind
  label: string
  detail: string
  count: number
  urgent: boolean
  target: 'agents' | 'todos' | 'loop' | 'term' | null
}

/** R8 终端池状态（终端分区模块只读快照：会话数 / 运行中命令 / 挂起 / 断连） */
export interface AmbientTerminals { sessions: number; running: number; suspended: number; lost: number }

export interface AmbientStatusInput {
  pending: number
  waiting: number
  dueTodos: number
  /** 全岛「需要你」计数（WP-17 统一决策队列长度：危险审批/计划/循环 ask/等待回复；notice 不算） */
  loopPending?: number
  /** WP-4 冻结中（迷你条显示「已冻结」，urgent=false） */
  frozen?: boolean
  runningAgents: number
  /** R8 终端池：有会话时参与「运行中/断连」状态推导（在 Agent 之后、idle 之前） */
  terminals?: AmbientTerminals
  project?: string
  focusLabel?: string
  dnd?: boolean
}

/** 将多个实时信号压成迷你条唯一的主状态，优先级与主面板提醒策略保持一致。 */
export function deriveAmbientStatus(input: AmbientStatusInput): AmbientStatus {
  const attention = input.pending + input.waiting + input.dueTodos

  if (input.focusLabel) {
    return {
      kind: 'focus',
      label: '专注中',
      detail: attention ? `${input.focusLabel} · ${attention} 项暂存` : input.focusLabel,
      count: attention,
      urgent: false,
      target: null
    }
  }
  if (input.dnd) {
    return {
      kind: 'quiet',
      label: '会议勿扰',
      detail: attention ? `${attention} 项通知已静默` : '通知已静默',
      count: attention,
      urgent: false,
      target: null
    }
  }
  if (input.pending > 0) {
    return {
      kind: 'approval',
      label: '等待审批',
      detail: input.project || `${input.pending} 个请求待处理`,
      count: input.pending,
      urgent: true,
      target: 'agents'
    }
  }
  if (input.waiting > 0) {
    return {
      kind: 'waiting',
      label: '等待回复',
      detail: input.project || `${input.waiting} 个会话需要你`,
      count: input.waiting,
      urgent: true,
      target: 'agents'
    }
  }
  if (input.dueTodos > 0) {
    return {
      kind: 'due',
      label: '待办到时',
      detail: `${input.dueTodos} 项需要处理`,
      count: input.dueTodos,
      urgent: true,
      target: 'todos'
    }
  }
  // 「需要你」：统一决策队列长度（前台+循环合流，WP-17）；冻结中显示「已冻结」且不紧急（WP-4）
  if ((input.loopPending || 0) > 0 || input.frozen) {
    if (input.frozen) {
      return {
        kind: 'quiet',
        label: '已冻结',
        detail: `循环已冻结${(input.loopPending || 0) > 0 ? ` · ${input.loopPending} 项等你` : ' · 后台循环已全部暂停'}`,
        count: input.loopPending || 0,
        urgent: false,
        target: 'loop'
      }
    }
    return {
      kind: 'approval',
      label: '需要你',
      detail: `全岛 ${input.loopPending} 项等你处理`,
      count: input.loopPending || 0,
      urgent: true,
      target: 'loop'
    }
  }
  if (input.runningAgents > 0) {
    return {
      kind: 'running',
      label: 'Agent 工作中',
      detail: input.project || `${input.runningAgents} 个会话运行中`,
      count: input.runningAgents,
      urgent: false,
      target: 'agents'
    }
  }
  // R8 终端池：断连优先于「执行中」（需要人介入）；运行中命令是真实工作，压过纯空闲
  const terminals = input.terminals
  if (terminals && terminals.lost > 0) {
    return {
      kind: 'quiet',
      label: '终端断连',
      detail: `${terminals.lost} 个会话 PTY 断开 · 可在终端分区重连`,
      count: terminals.lost,
      urgent: false,
      target: 'term'
    }
  }
  if (terminals && terminals.running > 0) {
    return {
      kind: 'running',
      label: '终端执行中',
      detail: `${terminals.running} 个命令运行 · ${terminals.sessions} 会话`,
      count: terminals.running,
      urgent: false,
      target: 'term'
    }
  }
  return { kind: 'idle', label: '工作台就绪', detail: '暂无待处理事项', count: 0, urgent: false, target: null }
}

export const clampBarRotation = (seconds?: number): number => Math.max(6, Math.min(30, seconds || 12))

export const AMBIENT_TEXT_MODES = ['quotes', 'exp', 'agent', 'thermal', 'github', 'custom', 'brief', 'prompts'] as const
const VISUAL_MODES = ['flow', 'eq', 'neon']

export interface AmbientTextItem {
  id: string
  mode: string
  text: string
}

/**
 * 将迷你条启用的文字池交错成一副牌：每轮先从各主题各取一条，避免大池独占推荐位。
 * 仅启用视觉模式时优先回退实时工作简报，再回退内置名言池。
 */
export function buildAmbientTextDeck(
  modes: string[],
  pools: Record<string, string[]>,
  brief: string[]
): AmbientTextItem[] {
  const configured = modes.length ? modes : ['quotes']
  const enabled = configured.filter((mode) => (AMBIENT_TEXT_MODES as readonly string[]).includes(mode))
  const sourceModes = enabled.length ? enabled : brief.length ? ['brief'] : ['quotes']
  let sources = sourceModes.map((mode) => ({
    mode,
    values: (mode === 'brief' ? brief : pools[mode] || []).map((value) => String(value).trim()).filter(Boolean)
  })).filter((source) => source.values.length)
  if (!sources.length) {
    const fallbackMode = brief.length ? 'brief' : 'quotes'
    const fallbackValues = (fallbackMode === 'brief' ? brief : pools.quotes || []).map((value) => String(value).trim()).filter(Boolean)
    if (fallbackValues.length) sources = [{ mode: fallbackMode, values: fallbackValues }]
  }
  const maxLength = Math.max(0, ...sources.map((source) => source.values.length))
  const seen = new Set<string>()
  const deck: AmbientTextItem[] = []

  for (let index = 0; index < maxLength; index += 1) {
    for (const source of sources) {
      const text = source.values[index]
      if (!text || seen.has(text)) continue
      seen.add(text)
      deck.push({ id: `${source.mode}:${index}:${text}`, mode: source.mode, text })
    }
  }
  return deck
}

/** 从牌组中循环取连续内容；cursor 每次加一即切换一整组。 */
export function ambientTextWindow(deck: AmbientTextItem[], cursor: number, count = 2): AmbientTextItem[] {
  if (!deck.length || count <= 0) return []
  const size = Math.min(Math.floor(count), deck.length)
  const start = ((Math.floor(cursor) * size) % deck.length + deck.length) % deck.length
  return Array.from({ length: size }, (_, index) => deck[(start + index) % deck.length])
}

/** 小尺寸下宠物使用独立槽位，避免与文字和状态控件争抢同一行。 */
export function buildAmbientSlots(modes: string[], compact: boolean): string[] {
  const enabled = modes.length ? modes : ['quotes']
  const slots = [
    ...enabled.filter((mode) => (AMBIENT_TEXT_MODES as readonly string[]).includes(mode)),
    ...(enabled.includes('clock') ? ['clock'] : []),
    ...(enabled.includes('music') ? ['music'] : []),
    ...enabled.filter((mode) => VISUAL_MODES.includes(mode)),
    ...(compact && enabled.includes('pet') ? ['pet'] : [])
  ]
  return slots.length ? slots : ['pet']
}
