import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import {
  BookMarked,
  Activity, ArrowRight, BellRing, Bot, CalendarClock, CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, Clock3, Coffee,
  Focus, Gavel, Github, Lightbulb, ListChecks, ListTodo, MessageCircleQuestion, Music2, Pause, Play, Plus,
  Radio, RefreshCw, SkipBack, SkipForward, Sparkles, SquareTerminal, Terminal, Timer, TriangleAlert, Volume1, Volume2, Waves, Workflow
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { BarConfig } from '../types'
import type { AmbientStatus, AmbientStatusKind, AmbientTarget } from '../logic/ambientBar'
import { AMBIENT_TEXT_MODES, buildAmbientSlots, clampBarRotation } from '../logic/ambientBar'
import {
  shouldPeak, HUD_HOLD_MS, PEEK_GRACE_MS, PEEK_HOVER_DELAY_MS, PEEK_HOVER_DELAY_MAX_MS,
  EXPANDED_MAX_H_PX, MORPH_SPRING_IN, MORPH_SPRING_OUT, SNOOZE_REMIND_MS,
  type AmbientPeakState
} from '../logic/ambientEngine'
import { fmtMMSS } from '../logic/pomodoro'
import type { PomoState } from '../logic/pomodoro'
import { parseLrc, currentLine, type LrcLine } from '../logic/lrc'
import { accent as dsAccent, fill, hairline, ink } from '../ui/tokens'

export interface BarMedia {
  title: string
  artist: string
  playing: boolean
  thumb: string
}

/** expanded 面板类型（spec §5.3）：第一期核心六类 */
export type PanelKind = 'term' | 'meeting' | 'todos' | 'media' | 'loop' | 'agents'

/** expanded 面板数据（spec §5.3）：App 层聚合传入，全部可选——缺省时该面板显示空态提示 */
export interface AmbientPanelData {
  /** 终端面板：最近命令（新→旧）+ 是否有运行中 */
  termRecent?: Array<{ command: string; ok: boolean; at: number }>
  termRunning?: boolean
  /** 日程面板：今日剩余日程 */
  meetings?: Array<{ title: string; at: number }>
  /** 待办面板：今日可勾选列（≤6 条）+ 完成计数 */
  todosToday?: Array<{ id: number; title: string; done: boolean }>
  /** 今日已完成数（微读数进度点用） */
  todosDone?: number
  /** 循环面板：活跃规则数/今日轮次/待拍板数 */
  loop?: { rules: number; todayRuns: number; pending: number }
  /** Agent 面板：各会话名+状态（running/waiting/idle） */
  agents?: Array<{ name: string; state: 'running' | 'waiting' | 'idle' }>
}

interface AmbientBarProps {
  cfg: BarConfig
  media: BarMedia | null
  brief: string[]
  pools: Record<string, string[]>
  width: number
  /** 底部倒角半径（面板设置档同步；钳到 ≤18，缺省 4） */
  bottomR?: number
  status: AmbientStatus
  onMediaKey: (cmd: string) => void
  onOpen: () => void
  onOpenTarget: (target: Exclude<AmbientTarget, null>, detail?: { todoId?: number }) => void
  fetchLyrics?: (title: string, artist: string) => Promise<{ ok: boolean; lrc?: string; plain?: string }>
  /** —— 迷你条升级（M2/M3）——全部可选，缺省时行为与旧版一致 —— */
  /** 番茄钟状态：P2 专注搭档倒计时（本地 1Hz ref 走字，零 setState） */
  pomo?: PomoState | null
  /** 当前阶段总时长 ms（专注生长条比例用） */
  pomoTotalMs?: number
  /** 「+」速记捕获（P0 插播期间隐藏） */
  onCapture?: () => void
  /** P2 单击 = 暂停/停止番茄 */
  onPomoToggle?: () => void
  /** P3「换一件」（One Thing 轻操作） */
  onNextTodoSwap?: () => void
  /** 右键情境菜单命令（专注 25 分钟 / 收纳 30 分钟 / 设置 / 外观模式 / 场景模式） */
  onBarCommand?: (cmd: 'focus25' | 'stow30' | 'settings' | 'appearance' | 'scene' | 'density', value?: string) => void
  /** expanded 面板数据（spec §5.3）：App 层聚合传入 */
  panel?: AmbientPanelData
  /** 待办面板勾选完成回调（App 侧落盘） */
  onToggleTodo?: (id: number) => void
  /** HUD 档事件（命令完成速报，spec §3.2 双档制）：App 层在终端 running→idle 沿生成 */
  hud?: { text: string; ok: boolean; at: number; target?: AmbientTarget } | null
  /** P0「稍后提醒」：15 分钟后恢复插播资格（引擎 snooze 判定） */
  onSnooze?: (kind: string) => void
  /** 完成庆祝（spec §3.3 三档）：big=番茄彩点扩散/mid=审批勾分段/small=回合微 pulse */
  celebrate?: { tier: 'big' | 'mid' | 'small'; at: number } | null
  /** 休息提醒点击 → 开 5 分钟休息番茄（spec §3.10 完全态联动） */
  onRestBreak?: () => void
  /** 终端面板「重发命令」：历史命令回贴执行（App enqueueTerminalCommands 链路） */
  onRerunCommand?: (command: string) => void
  /** peek/expanded 面板开合上报（App 转告主进程 interactiveRegion.open=true 关穿透——否则 80ms 兜底把穿透翻回、点击被系统吞） */
  onHotzoneChange?: (open: boolean, rect?: { x: number; y: number; width: number; height: number }) => void
  /** 当前场景模式（右键菜单勾选显示用） */
  scene?: 'code' | 'meeting' | 'focus' | 'dnd'
}

const VISUAL_MODES = ['flow', 'eq', 'neon']
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const TEXT_COLOR = ink(1)
const RAINBOW = 'linear-gradient(90deg, oklch(0.76 0.15 150), oklch(0.76 0.14 225), oklch(0.76 0.15 305), oklch(0.79 0.13 75), oklch(0.76 0.15 150))'

const STATUS_ICONS: Record<AmbientStatusKind, LucideIcon> = {
  approval: BellRing,
  waiting: MessageCircleQuestion,
  due: ListTodo,
  loop: Gavel,
  meeting: CalendarClock,
  warning: TriangleAlert,
  focus: Focus,
  quiet: Coffee,
  rest: Coffee,
  running: Bot,
  loopwork: Workflow,
  next: ListTodo,
  idle: Activity
}

/** P4 每个文字槽的直达 target（消灭死文本；quotes/custom 单击 = 切换轮播槽） */
const SLOT_TARGETS: Partial<Record<string, Exclude<AmbientTarget, null>>> = {
  github: 'news', thermal: 'news', exp: 'notes', agent: 'agents', brief: 'todos', prompts: 'prompts'
}

const PEAK_HOLD_MS = 8000

const MODE_ICONS: Record<string, LucideIcon> = {
  quotes: Sparkles,
  exp: Lightbulb,
  agent: Bot,
  thermal: Activity,
  github: Github,
  custom: Sparkles,
  brief: Radio,
  prompts: BookMarked,
  clock: Clock3,
  music: Music2,
  flow: Waves,
  eq: Activity,
  neon: Sparkles,
  pet: Activity
}

const accentOf = (cfg: BarConfig): string =>
  cfg.colorMode === 'custom' ? `oklch(0.78 0.14 ${cfg.hue})` : dsAccent(0.78)

const controlStyle: CSSProperties = {
  width: 20,
  height: 20,
  padding: 0,
  border: `0.5px solid ${hairline(0.08)}`,
  borderRadius: 6,
  display: 'grid',
  placeItems: 'center',
  flex: 'none',
  cursor: 'pointer',
  color: ink(1),
  background: fill(2)
}

export function AmbientBar({ cfg, media, brief, pools, width, bottomR, status, onMediaKey, onOpen, onOpenTarget, fetchLyrics, pomo, pomoTotalMs, onCapture, onPomoToggle, onNextTodoSwap, onBarCommand, panel, onToggleTodo, hud, onSnooze, scene, onRestBreak, celebrate, onRerunCommand, onHotzoneChange }: AmbientBarProps): React.JSX.Element {
  const modes = cfg.modes.length ? cfg.modes : ['quotes']
  const rotationSeconds = clampBarRotation(cfg.rotationSeconds)
  const [slot, setSlot] = useState(0)
  const [textIdx, setTextIdx] = useState(() => Math.floor(Math.random() * 997))
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const interacting = hovered || focused
  const progressRef = useRef<HTMLSpanElement>(null)
  const cycleStarted = useRef(0)
  const [clockNow, setClockNow] = useState(() => new Date())
  const [lyric, setLyric] = useState<{ key: string; lines: LrcLine[]; startAt: number }>({ key: '', lines: [], startAt: 0 })
  const [lyricNow, setLyricNow] = useState(0)
  // —— M3 插播（spec §5.2）：P0 新事件宽度 morph 展开，驻留 8s 自动收回 ——
  const [peak, setPeak] = useState<AmbientPeakState | null>(null)
  const [peakLeaving, setPeakLeaving] = useState(false)
  const [peakTick, setPeakTick] = useState(0)
  const peakSeenRef = useRef<AmbientPeakState | null>(null)
  const collapseTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // —— M2 专注搭档：倒计时/生长条走 ref（零 setState）；右键菜单 ——
  const pomoTextRef = useRef<HTMLSpanElement>(null)
  const pomoDotRef = useRef<HTMLSpanElement>(null)
  const peakLineRef = useRef<HTMLSpanElement>(null)
  const [menuX, setMenuX] = useState<number | null>(null)
  // —— Stage 第二棒：peek 态（hover 300ms 门槛/100ms 宽限，spec §5.2）与 expanded 面板（spec §5.3）——
  const [peekOpen, setPeekOpen] = useState(false)
  const peekTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const peekGrace = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [panelKind, setPanelKind] = useState<PanelKind | null>(null)
  // HUD 档（spec §3.2）：轻事件 1.8s 自动回落；App 只管生成事件，显示计时在条内自管
  const [hudVisible, setHudVisible] = useState(false)
  useEffect(() => {
    if (!hud) return
    setHudVisible(true)
    const t = setTimeout(() => setHudVisible(false), HUD_HOLD_MS)
    return () => clearTimeout(t)
  }, [hud])

  const statusLevel = status.level ?? (status.urgent ? 0 : status.kind === 'idle' ? 4 : 1)
  const pomoLive = !!pomo && pomo.phase !== 'idle' && (pomo.endsAt || 0) > Date.now()
  const pomoPhase = pomo?.phase || 'idle'
  const focusDot = pomoLive && statusLevel <= 1 && !status.calm
  const peakOn = peak != null && statusLevel === 0
  const stowed = !!status.stow && !interacting

  const accent = accentOf(cfg)
  const rainbow = cfg.colorMode === 'rainbow'
  const barW = Math.max(240, Math.min(width, (typeof window !== 'undefined' ? window.innerWidth : 940) - 36))
  const compact = barW < 520
  const roomy = barW >= 520
  const showStatus = cfg.showStatus !== false

  const slots = useMemo(() => buildAmbientSlots(modes, compact), [modes, compact])

  const mode = slots[slot % slots.length]
  const petOverlay = !compact && modes.includes('pet') && mode !== 'pet' && !VISUAL_MODES.includes(mode)
  const text = useMemo(() => {
    // 索引必须非负取模：goSlot 的“上一项”会把 textIdx 减成负数，
    // 负数索引返回 undefined 会让 renderText 取 .length 时整岛崩成空白。
    const pick = (list: string[]): string => list[((textIdx % list.length) + list.length) % list.length]
    if (mode === 'brief') return brief.length ? pick(brief) : '今日暂无日程与到期待办 · 一切安静'
    const pool = pools[mode] || []
    if (!pool.length) {
      if (mode === 'github') return '正在拉取 GitHub 本周热门…'
      if (mode === 'custom') return '在设置中添加自定义主题，AI 会持续生成内容'
      return '保持专注，下一条动态即将到来'
    }
    return pick(pool)
  }, [mode, textIdx, pools, brief])

  useEffect(() => {
    if (interacting || slots.length <= 1) return
    cycleStarted.current = performance.now()
    const timer = setInterval(() => {
      cycleStarted.current = performance.now()
      setSlot((value) => value + 1)
      setTextIdx((value) => value + 1)
    }, rotationSeconds * 1000)
    return () => clearInterval(timer)
  }, [interacting, rotationSeconds, slots.length])

  // 「稍后提醒」到期后必须重新评估一次，否则 effect 不重跑、插播永久不再出现
  useEffect(() => {
    if (status.remindAt == null) return
    const delay = Math.max(0, status.remindAt - Date.now()) + 100
    const timer = setTimeout(() => setPeakTick((value) => value + 1), Math.min(delay, 24 * 60 * 60_000))
    return () => clearTimeout(timer)
  }, [status.remindAt, status.kind, status.count])

  // —— 插播评估（spec §4.3）：P0 新事件经合并窗判定后展开；P0 退出清历史（同类新事件可再插播）；P1 静默更新永不插播 ——
  useEffect(() => {
    if (status.level !== 0) {
      peakSeenRef.current = null
      if (peak) collapsePeak()
      return
    }
    const nowTs = Date.now()
    if (shouldPeak(status, peakSeenRef.current, nowTs)) {
      peakSeenRef.current = { key: status.kind, at: nowTs }
      setPeak({ key: status.kind, at: nowTs })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status.kind, status.count, status.level, status.calm, status.urgent, status.remindAt, status.detail, peakTick])

  const collapsePeak = (): void => {
    setPeak(null)
    setPeakLeaving(true)
    if (collapseTimer.current) clearTimeout(collapseTimer.current)
    collapseTimer.current = setTimeout(() => setPeakLeaving(false), 340)
  }

  // 驻留 8s 自动收回；底部 2px 进度线用 ref 走 scaleX（四分之一刻度更新，不逐帧提交）
  useEffect(() => {
    if (!peak) return
    const timer = setTimeout(collapsePeak, PEAK_HOLD_MS)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peak])

  useEffect(() => {
    if (!peak) return
    const track = peakLineRef.current
    if (!track) return
    const quarter = PEAK_HOLD_MS / 4
    const tick = (): void => {
      track.style.transform = `scaleX(${Math.min(1, (Date.now() - peak.at) / PEAK_HOLD_MS)})`
    }
    tick()
    const t = setInterval(tick, quarter)
    return () => clearInterval(t)
  }, [peak])

  // —— P2 专注搭档：1Hz 直改文本节点（spec §6.1 范式——不 setState、不重渲染整条）——
  const pomoEndsAt = pomo?.endsAt || 0
  useEffect(() => {
    if (!pomoLive) return
    const total = pomoTotalMs && pomoTotalMs > 0 ? pomoTotalMs : 0
    const tick = (): void => {
      const txt = fmtMMSS(Math.max(0, Math.ceil((pomoEndsAt - Date.now()) / 1000)))
      if (pomoTextRef.current) pomoTextRef.current.textContent = txt
      if (pomoDotRef.current) pomoDotRef.current.setAttribute('title', `专注剩余 ${txt}`)
      if (total > 0 && progressRef.current && statusLevel === 2) {
        progressRef.current.style.transform = `scaleX(${Math.max(0, Math.min(1, 1 - (pomoEndsAt - Date.now()) / total))})`
      }
    }
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [pomoLive, pomoEndsAt, pomoTotalMs, statusLevel])

  // —— Stage peek（spec §5.2）：hover 300ms 门槛 + 100ms 移出宽限（effect 化：interacting 持续 300ms 才开，
  //     离开 100ms 才收——比 ref 计时器更符合 React 生命周期，卸载自动清理）——
  useEffect(() => {
    if (!interacting || panelKind) return
    const t = setTimeout(() => setPeekOpen(true), PEEK_HOVER_DELAY_MS)
    return () => clearTimeout(t)
  }, [interacting, panelKind])
  useEffect(() => {
    if (interacting) return
    if (!peekOpen) return
    const t = setTimeout(() => { setPeekOpen(false); setPanelKind(null) }, PEEK_GRACE_MS)
    return () => clearTimeout(t)
  }, [interacting, peekOpen])
  // expanded 打开时禁止轮播推进与 peek 自动开（面板是显式形态，用户在读）
  useEffect(() => {
    if (panelKind && peekTimer.current) { clearTimeout(peekTimer.current); peekTimer.current = undefined }
  }, [panelKind])
  // 面板开合上报（spec §5.2 完全态）：主进程 80ms 兜底按 interactiveRegion 的「光标是否在 rect 内」
  // 决定穿透——收起态 rect 指向岛面板（无意义位置）会把穿透翻回、吞掉面板上的点击（真机 v1.5.1 实测）。
  // 修复：面板打开期间上报「条身+peek 面板的联合矩形」（窗口内相对坐标，与主进程判定坐标系一致）。
  const hotzoneOpen = peekOpen || panelKind != null
  const shellRef = useRef<HTMLDivElement | null>(null)
  const hotzoneRectRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!hotzoneOpen) { onHotzoneChange?.(false); return }
    const report = (): void => {
      const shell = shellRef.current?.getBoundingClientRect()
      const zone = hotzoneRectRef.current?.getBoundingClientRect()
      if (!shell) return
      const bottom = zone ? Math.max(shell.bottom, zone.bottom) + 8 : shell.bottom + 8
      onHotzoneChange?.(true, { x: shell.x - 8, y: shell.y - 8, width: shell.width + 16, height: bottom - shell.y + 8 })
    }
    report()
    const t = setInterval(report, 400) // 面板高度随内容变化（peek↔panel），400ms 轻量跟随
    return () => { clearInterval(t); onHotzoneChange?.(false) }
  }, [hotzoneOpen])
  // 点面板外收起（此前只能点 X/Esc，用户以为卡住了）
  useEffect(() => {
    if (!hotzoneOpen) return
    const close = (e: MouseEvent): void => {
      const target = e.target
      if (target instanceof Node && shellRef.current?.contains(target)) return
      setPeekOpen(false)
      setPanelKind(null)
      setMenuX(null)
      if (peak) collapsePeak()
    }
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hotzoneOpen])

  // Esc 优先级：panel > peek > peak > 菜单（逐级回落）
  useEffect(() => {
    if (!peekOpen && !panelKind) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      // 只关迷你条最内层；不能冒泡到 App 触发全局 snooze（会静默 3 分钟到期待办）
      e.stopPropagation()
      if (e.isComposing) return
      if (panelKind) setPanelKind(null)
      else setPeekOpen(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [peekOpen, panelKind])

  // 右键菜单：点击条外/Esc 关闭
  useEffect(() => {
    if (menuX == null) return
    // 只关闭「菜单外」的按下：菜单项自身要在 mouseup 后触发 click，
    // 若这里无差别关闭，菜单会在 mousedown 时就卸载，导致所有菜单项点了没反应。
    const close = (e: MouseEvent): void => {
      const target = e.target
      if (target instanceof Element && target.closest('[data-ambient-menu]')) return
      setMenuX(null)
    }
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') setMenuX(null) }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [menuX])

  // 时序轨仍表示当前槽的经过时间，但不为 1.5px 细线持续提交全窗帧；只在四分之一刻度变化时更新。
  // P2 专注在场时该轨让位给「专注生长条」（由番茄 1Hz ref tick 接管 scaleX，Forest 隐喻）。
  useEffect(() => {
    const track = progressRef.current
    if (!track || interacting) return
    if (pomoLive && statusLevel === 2) return
    const quarter = rotationSeconds * 250
    const tick = (): void => {
      const step = Math.floor((performance.now() - cycleStarted.current) / quarter)
      track.style.transform = `scaleX(${Math.min(4, step) / 4})`
    }
    tick()
    const timer = setInterval(tick, quarter)
    return () => clearInterval(timer)
  }, [interacting, rotationSeconds, slots.length, cfg.showProgress, slot])

  useEffect(() => {
    if (mode !== 'clock') return
    setClockNow(new Date())
    const timer = setInterval(() => setClockNow(new Date()), 1000)
    return () => clearInterval(timer)
  }, [mode])

  const songKey = media ? `${media.title}|${media.artist}` : ''
  useEffect(() => {
    if (!media || !songKey || !fetchLyrics || lyric.key === songKey) return
    let cancelled = false
    void fetchLyrics(media.title, media.artist).then((result) => {
      if (!cancelled) setLyric({ key: songKey, lines: result.ok && result.lrc ? parseLrc(result.lrc) : [], startAt: Date.now() })
    })
    return () => { cancelled = true }
  }, [songKey, media, fetchLyrics, lyric.key])

  useEffect(() => {
    if (mode !== 'music' || !lyric.lines.length || !media?.playing) return
    setLyricNow(Date.now())
    const timer = setInterval(() => setLyricNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [mode, lyric.lines.length, media?.playing])

  const lyricLine = lyric.lines.length ? currentLine(lyric.lines, (lyricNow - lyric.startAt) / 1000) : ''
  const eqBars = useMemo(() => Array.from({ length: Math.max(8, Math.min(10, Math.floor(barW / 33))) }, (_, i) => ({
    duration: 0.52 + ((i * 37) % 48) / 100,
    delay: ((i * 53) % 90) / 100
  })), [barW])

  const goSlot = (delta: number): void => {
    setSlot((value) => (value + delta + slots.length) % slots.length)
    setTextIdx((value) => value + delta)
  }

  const TARGET_LABELS: Record<Exclude<AmbientTarget, null>, string> = {
    agents: '直达 Agents', todos: '直达待办', loop: '直达循环', term: '直达终端', news: '直达资讯', notes: '直达灵感便签', prompts: '直达提示词', review: '直达复盘', repos: '直达仓库'
  }

  // —— Stage peek 数据（spec §5.2）：当前槽详情/下一槽预览/快捷直达钮 ——

  const peekTitle = ((): string => {
    if (mode === 'brief') return '今日速览'
    if (mode === 'clock') return '时钟'
    if (mode === 'music') return '正在播放'
    if (mode === 'pet') return '桌宠'
    if (VISUAL_MODES.includes(mode)) return '视觉模式'
    return '轮播内容'
  })()
  const peekNext = slots.length > 1 ? slots[(slot + 1) % slots.length] : ''
  interface PeekAction { key: string; label: string; kind: 'target' | 'open' | 'panel'; target?: Exclude<AmbientTarget, null>; panel?: PanelKind }
  const peekActions = ((): PeekAction[] => {
    const acts: PeekAction[] = []
    const statusTarget = status.target as Exclude<AmbientTarget, null> | null
    if (statusTarget) acts.push({ key: 'st', label: TARGET_LABELS[statusTarget], kind: 'target', target: statusTarget })
    if (SLOT_TARGETS[mode]) acts.push({ key: 'slot', label: TARGET_LABELS[SLOT_TARGETS[mode]!], kind: 'target', target: SLOT_TARGETS[mode]! })
    if (mode === 'music' && media) acts.push({ key: 'media', label: '播放控制', kind: 'panel', panel: 'media' })
    if (panel?.termRecent?.length) acts.push({ key: 'term', label: '最近命令', kind: 'panel', panel: 'term' })
    if (panel?.todosToday?.length) acts.push({ key: 'todos', label: '今日待办', kind: 'panel', panel: 'todos' })
    if (panel?.meetings?.length) acts.push({ key: 'meet', label: '今日日程', kind: 'panel', panel: 'meeting' })
    if (panel?.loop) acts.push({ key: 'loop', label: '循环战绩', kind: 'panel', panel: 'loop' })
    if (panel?.agents?.length) acts.push({ key: 'agents', label: '会话状态', kind: 'panel', panel: 'agents' })
    return acts.slice(0, 4)
  })()
  const runPeekAction = (act: PeekAction): void => {
    if (act.kind === 'target' && act.target) { onOpenTarget(act.target); return }
    if (act.kind === 'panel' && act.panel) { setPanelKind(act.panel); return }
    onOpen()
  }

  // —— Stage expanded 辅助（spec §5.3）：面板标题/空态/短时间 ——
  const panelTitle = ((): string => {
    if (panelKind === 'term') return '终端 · 最近命令'
    if (panelKind === 'meeting') return '今日日程'
    if (panelKind === 'todos') return '今日待办'
    if (panelKind === 'media') return '正在播放'
    if (panelKind === 'loop') return '循环 · 今日战绩'
    if (panelKind === 'agents') return 'Agent 会话'
    return ''
  })()
  const semColor = 'oklch(0.72 0.19 25)'
  const fmtClock = (ts: number): string => new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  const relTimeShort = (ts: number): string => {
    const diff = Date.now() - ts
    if (diff < 60_000) return '刚刚'
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
    return fmtClock(ts)
  }

  const stageTitle = (AMBIENT_TEXT_MODES as readonly string[]).includes(mode)
    ? (SLOT_TARGETS[mode] ? TARGET_LABELS[SLOT_TARGETS[mode]!] : '单击切换轮播槽')
    : undefined

  const renderText = (value: string): React.JSX.Element => {
    const safe = String(value || '')
    const available = barW - (showStatus ? (compact ? 104 : 176) : 92) - (petOverlay ? 30 : 0)
    const marquee = safe.length * 10.5 > available
    return marquee ? (
      <div className="ambient-text-clip" key={`${mode}-${textIdx}`} title={safe}>
        <div className="ambient-marquee" style={{ animationDuration: `${Math.max(11, safe.length * 0.34)}s` }}>
          <span>{safe}</span><span aria-hidden>{safe}</span>
        </div>
      </div>
    ) : (
      <div className="ambient-copy" key={`${mode}-${textIdx}`}>{safe}</div>
    )
  }

  const StatusIcon = STATUS_ICONS[status.kind]
  const PeakIcon = STATUS_ICONS[status.kind] || Activity
  const ModeIcon = MODE_ICONS[mode] || Sparkles
  const appearance = cfg.appearance || 'glass'
  const density = cfg.density || 'compact'
  const motion = cfg.motion || 'balanced'
  // 轮廓几何：视觉主体宽 barW；盒子两侧各留 R 作「贴顶外扩凹角」。
  // 凹弧圆心落在 (bodyRight + R, R)，与主体侧边在 y=R 处相切 —— 接合点是数学相切，天然平滑无台阶。
  const R = 18
  const H = density === 'cozy' ? 46 : 44 // 密度皮肤（spec §3.12）：cozy 舒适档 +2px
  // P0 插播（spec §5.2）：宽度 morph 到事件卡宽度（≤520 且不越窗口），展开 420ms / 收回 320ms。
  // 这是全条唯一的 width 过渡豁免——插播期临时改用「贴顶圆角」几何（凹角轮廓随宽度跳变会撕裂，
  // path() 插值不可靠），收回结束后恢复凹角 path。
  const morphing = peakOn || peakLeaving
  const winW = typeof window !== 'undefined' ? window.innerWidth : 940
  const peakW = Math.max(barW, Math.min(520, winW - 36))
  const bodyW = peakOn ? peakW : barW
  const boxW = bodyW + R * 2
  const bodyRight = bodyW + R
  const B = Math.max(0, Math.min(bottomR ?? 4, 18)) // 底部倒角（设置档同步，钳到 ≤18；0=直角）
  const outlinePath = [
    `M 0 0`,
    `H ${boxW}`,
    `A ${R} ${R} 0 0 0 ${bodyRight} ${R}`,          // 右上凹弧（凹向主体）
    `V ${H - B}`,
    `A ${B} ${B} 0 0 1 ${bodyRight - B} ${H}`,       // 右下倒角
    `H ${R + B}`,
    `A ${B} ${B} 0 0 1 ${R} ${H - B}`,               // 左下倒角
    `V ${R}`,
    `A ${R} ${R} 0 0 0 0 0`,                          // 左上凹弧
    'Z'
  ].join(' ')
  const customStyle = (morphing
    ? {
        width: boxW,
        marginLeft: -R,
        clipPath: 'none',
        borderRadius: `0 0 ${B}px ${B}px`,
        transition: `width ${peakLeaving ? 320 : 420}ms cubic-bezier(0.32, 0.72, 0, 1)`
      }
    : {
        width: boxW,
        marginLeft: -R,
        clipPath: `path("${outlinePath}")`
      }) as CSSProperties

  return (
    <div
      ref={shellRef}
      className="ambient-shell"
      style={{ width: barW }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <div
        data-solid
        data-ambient-bar
        data-interacting={interacting}
        data-idle={statusLevel >= 3 && !status.urgent}
        data-calm={!!status.calm}
        data-stow={!!status.stow}
        data-density={density}
        className={`ambient-bar ambient-${appearance} ambient-motion-${motion} ambient-kind-${status.kind}${compact ? ' ambient-compact' : ''}${status.urgent ? ' ambient-urgent' : ''}`}
        style={customStyle}
        onFocus={(event) => setFocused(event.target.matches(':focus-visible'))}
        onKeyDown={(event) => {
          setFocused(true)
          if (event.key === 'Escape') {
            if (peakOn) { event.stopPropagation(); collapsePeak() }
            if (menuX != null) { event.stopPropagation(); setMenuX(null) }
          }
        }}
        onPointerDown={() => setFocused(false)}
        onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false) }}
        onContextMenu={(event) => {
          if (!onBarCommand && !onCapture) return
          event.preventDefault()
          event.stopPropagation()
          setMenuX(event.clientX)
        }}
        onClick={onOpen}
        title="点击展开灵动岛 · 双击任意处"
      >
        <div className="ambient-depth-grid" />
        <div className="ambient-surface-flow" />
        <div className="ambient-top-highlight" />
        <div className="ambient-state-rail" />
        <div className="ambient-telemetry" aria-hidden>
          {[0.42, 0.86, 0.52].map((height, index) => <span key={index} style={{ '--telemetry-height': height, animationDelay: `${index * 0.22}s` } as CSSProperties} />)}
        </div>

        {showStatus && (
          <button
            type="button"
            className={`ambient-status ambient-status-${status.kind}`}
            title={`${status.label} · ${status.detail}${pomoLive && statusLevel === 2 ? ' · 单击暂停' : ''}`}
            onClick={(event) => {
              event.stopPropagation()
              // P2 专注搭档：单击 = 暂停/停止（spec §5.3）；其余级直达 target
              if (statusLevel === 2 && onPomoToggle) { onPomoToggle(); return }
              // 休息提醒完全态联动（spec §3.10）：点击 = 直接开 5 分钟休息番茄（番茄/专注系统接管 → P2 环）
              if (status.kind === 'rest' && onRestBreak) { onRestBreak(); return }
              if (status.target) onOpenTarget(status.target, { todoId: status.todoId })
              else onOpen()
            }}
          >
            <span className="ambient-status-icon" key={`${status.kind}-${status.count}`}><span className="ambient-status-ping" /><StatusIcon size={13} strokeWidth={2.2} /></span>
            {!compact && (
              <span className="ambient-status-copy">
                <strong>{status.label}</strong>
                <small>{status.detail}</small>
              </span>
            )}
            {/* P2 倒计时：初值由 props 渲染，之后 1Hz ref 直改 textContent（零 setState） */}
            {pomoLive && statusLevel === 2 && (
              <span ref={pomoTextRef} style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 700, fontSize: 12.5, flex: 'none' }}>
                {fmtMMSS(Math.max(0, Math.ceil(((pomo?.endsAt || 0) - Date.now()) / 1000)))}
              </span>
            )}
            {status.kind === 'next' && onNextTodoSwap && !compact && (
              <span
                role="button"
                tabIndex={-1}
                title="换一件"
                className="hv"
                style={{ flex: 'none', display: 'flex', color: ink(3), cursor: 'pointer', padding: 2, borderRadius: 6 }}
                onClick={(event) => { event.stopPropagation(); onNextTodoSwap() }}
              >
                <RefreshCw size={10} strokeWidth={2.2} />
              </span>
            )}
            {status.count > 0 && <span className="ambient-status-count">{status.count > 9 ? '9+' : status.count}</span>}
          </button>
        )}

        {/* P0/P1 在场时专注收缩为条尾 12px 小圆点（spec §5.3 共存规则；静态，无动画） */}
        {focusDot && (
          <span
            ref={pomoDotRef}
            data-phase={pomoPhase === 'work' ? 'work' : 'break'}
            className="ambient-focus-dot"
            title={`专注剩余 ${fmtMMSS(Math.max(0, Math.ceil(((pomo?.endsAt || 0) - Date.now()) / 1000)))}`}
          />
        )}

        {/* peak 插播（spec §5.2）：P0 事件卡替换舞台；单击 = 执行 actions[0]（直达 target），Esc 收回 */}
        {peakOn ? (
          <div
            className="ambient-stage"
            key="peak"
            title="单击处理 · Esc 收起"
            onClick={(event) => {
              event.stopPropagation()
              if (status.target) onOpenTarget(status.target, { todoId: status.todoId })
              else onOpen()
              collapsePeak()
            }}
          >
            <div className="ambient-peak">
              <span className="ambient-status-icon" style={{ flex: 'none' }}><PeakIcon size={13} strokeWidth={2.2} /></span>
              <strong style={{ fontSize: 12.5, color: ink(1), whiteSpace: 'nowrap', fontWeight: 650 }}>{status.label}</strong>
              <small style={{ fontSize: 11, color: ink(3), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{status.detail}</small>
              <span style={{ flex: 'none', fontSize: 10, color: ink(3), whiteSpace: 'nowrap' }}>单击处理</span>
              {onSnooze && (
                <button type="button" title="稍后提醒（15 分钟后重插播）" className="hv"
                  onClick={(e) => { e.stopPropagation(); onSnooze(status.kind) }}
                  style={{ border: `0.5px solid ${hairline(0.14)}`, background: 'transparent', color: ink(3), fontSize: 10, fontWeight: 650, padding: '1.5px 8px', borderRadius: 999, cursor: 'pointer', flex: 'none', display: 'flex', alignItems: 'center', gap: 3 }}>
                  <Clock3 size={10} />稍后
                </button>
              )}
            </div>
          </div>
        ) : (
        <div
          className={`ambient-stage${petOverlay ? ' ambient-stage-with-pet' : ''}`}
          key={`${mode}-${slot}`}
          title={stageTitle}
          onClick={(event) => {
            // P4 文字槽直达 target / 无 target 槽单击切换轮播（spec §5.5）；视觉槽不拦截，冒泡给条 = 开岛
            if (!(AMBIENT_TEXT_MODES as readonly string[]).includes(mode)) return
            event.stopPropagation()
            const target = SLOT_TARGETS[mode]
            if (target) onOpenTarget(target)
            else goSlot(1)
          }}
        >
          <span className="ambient-content-wipe" aria-hidden />
          {mode === 'clock' && (
            <div className="ambient-clock">
              <Clock3 size={13} strokeWidth={2} />
              <strong>{String(clockNow.getHours()).padStart(2, '0')}:{String(clockNow.getMinutes()).padStart(2, '0')}</strong>
              <span>:{String(clockNow.getSeconds()).padStart(2, '0')}</span>
              {!compact && <small>{clockNow.getMonth() + 1}月{clockNow.getDate()}日 · {WEEKDAYS[clockNow.getDay()]}</small>}
            </div>
          )}

          {mode === 'flow' && <div className="ambient-visual-line" style={{ background: rainbow ? RAINBOW : `linear-gradient(90deg, transparent, ${accent}, transparent)` }} />}
          {mode === 'neon' && <div className="ambient-visual-line ambient-neon-line" style={{ background: rainbow ? RAINBOW : accent }} />}
          {mode === 'eq' && (
            <div className="ambient-eq">
              {eqBars.map((bar, index) => (
                <span key={index} style={{ background: rainbow ? `oklch(0.76 0.15 ${Math.round((index * 360) / eqBars.length)})` : accent, animationDuration: `${bar.duration}s`, animationDelay: `${bar.delay}s` }} />
              ))}
            </div>
          )}
          {mode === 'pet' && (
            <div className="ambient-pet-stage">
              <span className="ambient-pet">{cfg.petEmoji || '🐈'}</span>
              <span className="ambient-pet-track" />
            </div>
          )}
          {(AMBIENT_TEXT_MODES as readonly string[]).includes(mode) && (
            <div className="ambient-text-stage">
              <ModeIcon size={13} strokeWidth={2} />
              {renderText(text)}
            </div>
          )}
          {petOverlay && <span className="ambient-pet-mini">{cfg.petEmoji || '🐈'}</span>}
          {mode === 'music' && (
            media ? (
              <div className="ambient-music">
                {media.thumb ? <img src={`data:image/jpeg;base64,${media.thumb}`} alt="" /> : <Music2 size={14} />}
                <div className="ambient-music-eq" data-playing={media.playing}>
                  {[0.52, 0.74, 0.61].map((duration, index) => <span key={index} style={{ animationDuration: `${duration}s`, animationDelay: `${index * 0.1}s`, background: accent }} />)}
                </div>
                <span className="ambient-music-title">{lyricLine || `${media.title}${media.artist ? ` · ${media.artist}` : ''}`}</span>
                <div className="ambient-media-controls">
                  <button type="button" title="上一首" style={controlStyle} onClick={(e) => { e.stopPropagation(); onMediaKey('prev') }}><SkipBack size={11} fill="currentColor" /></button>
                  <button type="button" title={media.playing ? '暂停' : '播放'} style={controlStyle} onClick={(e) => { e.stopPropagation(); onMediaKey('playpause') }}>{media.playing ? <Pause size={11} fill="currentColor" /> : <Play size={11} fill="currentColor" />}</button>
                  <button type="button" title="下一首" style={controlStyle} onClick={(e) => { e.stopPropagation(); onMediaKey('next') }}><SkipForward size={11} fill="currentColor" /></button>
                  {roomy && <button type="button" title="减小音量" style={controlStyle} onClick={(e) => { e.stopPropagation(); onMediaKey('voldown') }}><Volume1 size={11} /></button>}
                  {roomy && <button type="button" title="增大音量" style={controlStyle} onClick={(e) => { e.stopPropagation(); onMediaKey('volup') }}><Volume2 size={11} /></button>}
                </div>
              </div>
            ) : (
              <div className="ambient-empty"><Music2 size={13} /> 未检测到正在播放的音乐</div>
            )
          )}
        </div>
        )}

        {!peakOn && !stowed && mode !== 'music' && (
          <div className="ambient-nav" onClick={(event) => event.stopPropagation()}>
            {!compact && slots.length > 1 && <button type="button" title="上一项" onClick={() => goSlot(-1)}><ChevronLeft size={12} /></button>}
            {slots.length > 1 && <button type="button" title="下一项" onClick={() => goSlot(1)}><ChevronRight size={12} /></button>}
            <span>{String((slot % slots.length) + 1).padStart(2, '0')}/{String(slots.length).padStart(2, '0')}</span>
            <ChevronDown className="ambient-open-hint" size={12} />
          </div>
        )}

        {!peakOn && !stowed && cfg.showProgress !== false && slots.length > 1 && (
          <div className="ambient-progress-track">
            <span ref={progressRef} className="ambient-progress" style={{ background: rainbow ? RAINBOW : accent }} />
          </div>
        )}

        {/* peak 驻留进度提示（spec §5.2）：2px 线 8s 走完自动收回 */}
        {peakOn && (
          <div className="ambient-progress-track">
            <span ref={peakLineRef} className="ambient-progress" style={{ background: 'var(--ambient-state)', transform: 'scaleX(0)' }} />
          </div>
        )}

        {/* 「+」速记捕获（spec §5.4）：P0 插播期间隐藏（宽度让给事件卡），其余各级常驻 */}
        {onCapture && !peakOn && density !== 'minimal' && (
          <button
            type="button"
            title="速记一条"
            style={{ ...controlStyle, width: 22, height: 22, borderRadius: 7 }}
            onClick={(event) => { event.stopPropagation(); onCapture() }}
          >
            <Plus size={12} strokeWidth={2.2} />
          </button>
        )}
        {/* 场景指示灯（spec §2.2 辅位）：非写码场景时常驻小色点——一眼看出「现在迷你条处于什么安静程度」 */}
        {scene && scene !== 'code' && (
          <span
            title={`场景：${scene === 'meeting' ? '会议' : scene === 'focus' ? '专注' : '勿扰'}`}
            style={{ flex: 'none', width: 6, height: 6, borderRadius: 999,
              background: scene === 'meeting' ? 'oklch(0.78 0.15 80)' : scene === 'focus' ? 'oklch(0.7 0.16 295)' : ink(3),
              border: `0.5px solid ${hairline(0.18)}` }}
          />
        )}
        {/* 微读数·今日待办进度点（spec §3.6）：≤10 个点，完成实心；hover 显示计数 */}
        {!peakOn && density !== 'minimal' && (panel?.todosToday?.length || panel?.todosDone) ? (
          (() => {
            const open = panel?.todosToday?.length || 0
            const done = panel?.todosDone || 0
            const total = Math.min(10, open + done)
            if (total === 0) return null
            return (
              <span
                title={`今日待办 ${done}/${open + done} 已完成`}
                style={{ display: 'flex', gap: 2, flex: 'none', alignItems: 'center' }}
              >
                {Array.from({ length: total }, (_, i) => (
                  <span key={i} style={{ width: 4, height: 4, borderRadius: 999, background: i < done ? accent : 'transparent', border: `0.5px solid ${i < done ? 'transparent' : hairline(0.2)}` }} />
                ))}
              </span>
            )
          })()
        ) : null}
      </div>

      {/* 右键情境菜单（spec §5.5）：渲染层浮层（Electron 里没有原生 contextmenu 可用） */}
      {menuX != null && (onBarCommand || onCapture) && (
        <div
          data-solid
          data-ambient-menu
          onMouseDown={(event) => event.stopPropagation()}
          style={{
            position: 'fixed', top: 46, left: Math.max(8, Math.min(menuX - 60, winW - 172)), zIndex: 40,
            minWidth: 164, padding: 4, borderRadius: 13, background: fill(3), border: `0.5px solid ${hairline(0.12)}`,
            boxShadow: '0 12px 32px rgba(0,0,0,.4)', display: 'flex', flexDirection: 'column', gap: 1
          }}
          onMouseLeave={() => setMenuX(null)}
        >
          {[
            ...(onBarCommand ? [
              { key: 'focus25', label: pomoLive ? '停止番茄钟' : '专注 25 分钟' },
              { key: 'stow30', label: '收纳 30 分钟' },
              { key: 'settings', label: '迷你条设置' }
            ] : []),
            ...(onCapture ? [{ key: 'capture', label: '速记一条' }] : [])
          ].map((item) => (
            <button
              key={item.key}
              type="button"
              className="hv"
              style={{ border: 0, background: 'transparent', color: ink(1), fontSize: 11.5, textAlign: 'left', padding: '5.5px 9px', borderRadius: 8, cursor: 'pointer' }}
              onClick={(event) => {
                event.stopPropagation()
                setMenuX(null)
                if (item.key === 'capture' && onCapture) onCapture()
                else if (onBarCommand) onBarCommand(item.key as 'focus25' | 'stow30' | 'settings')
              }}
            >
              {item.label}
            </button>
          ))}
          {onBarCommand && (
            <>
              <span style={{ height: 0.5, background: hairline(0.1), margin: '3px 6px' }} />
              <span style={{ color: ink(3), fontSize: 9.5, fontWeight: 700, padding: '2px 9px', letterSpacing: 0.4 }}>场景</span>
              {([['code', '写码'], ['meeting', '会议'], ['focus', '专注'], ['dnd', '勿扰']] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className="hv"
                  style={{ border: 0, background: 'transparent', color: scene === key ? ink(1) : ink(3), fontSize: 11.5, textAlign: 'left', padding: '5px 9px', borderRadius: 8, cursor: 'pointer', fontWeight: scene === key ? 700 : 500 }}
                  onClick={(event) => { event.stopPropagation(); setMenuX(null); onBarCommand('scene', key) }}
                >
                  {scene === key ? '✓ ' : '○ '}{label}
                </button>
              ))}
              <span style={{ height: 0.5, background: hairline(0.1), margin: '3px 6px' }} />
              <span style={{ color: ink(3), fontSize: 9.5, fontWeight: 700, padding: '2px 9px', letterSpacing: 0.4 }}>密度</span>
              {([['compact', '紧凑'], ['cozy', '舒适'], ['minimal', '极简']] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className="hv"
                  style={{ border: 0, background: 'transparent', color: density === key ? ink(1) : ink(3), fontSize: 11.5, textAlign: 'left', padding: '5px 9px', borderRadius: 8, cursor: 'pointer', fontWeight: density === key ? 700 : 500 }}
                  onClick={(event) => { event.stopPropagation(); setMenuX(null); onBarCommand('density', key) }}
                >
                  {density === key ? '✓ ' : '○ '}{label}
                </button>
              ))}
              <span style={{ height: 0.5, background: hairline(0.1), margin: '3px 6px' }} />
              {(['glass', 'solid', 'minimal'] as const).map((key) => (
                <button
                  key={key}
                  type="button"
                  className="hv"
                  style={{ border: 0, background: 'transparent', color: appearance === key ? ink(1) : ink(3), fontSize: 11.5, textAlign: 'left', padding: '5px 9px', borderRadius: 8, cursor: 'pointer' }}
                  onClick={(event) => { event.stopPropagation(); setMenuX(null); onBarCommand('appearance', key) }}
                >
                  {appearance === key ? '✓ ' : '○ '}{key === 'glass' ? '玻璃' : key === 'solid' ? '纯色' : '极简'}
                </button>
              ))}
            </>
          )}
        </div>
      )}
        {/* —— Stage 面板层（peek/expanded/HUD 的共同测量容器）：hotzoneRectRef 量联合矩形给主进程穿透判定；
            pointer-events:none 只作用于本层，子面板各自恢复 auto —— */}
        <div ref={hotzoneRectRef} style={{ position: 'absolute', top: H + 4, left: R, right: R, pointerEvents: 'none', zIndex: 29 }}>
        {/* —— Stage peek（spec §5.2）：hover 300ms 后向下生长，当前槽详情 + 相邻槽预览 + 直达钮 —— */}
        {peekOpen && !peakOn && !status.stow && (
          <div
            data-ambient-peek
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'absolute', top: 0, left: 0, right: 0, zIndex: 30, pointerEvents: 'auto',
              background: `linear-gradient(168deg, oklch(var(--panel-l, 0.16) var(--surface-c, calc(0.02 * var(--css, 1))) var(--ths) / 0.985), oklch(var(--panel-l, 0.14) var(--surface-c, calc(0.02 * var(--css, 1))) var(--ths) / 0.97))`,
              border: `0.5px solid ${hairline(0.14)}`, borderRadius: 14, boxShadow: '0 14px 34px rgba(0,0,0,.44)',
              padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 7,
              animation: 'ambient-panel-in 180ms cubic-bezier(0.32, 0.72, 0, 1)'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
              <ModeIcon size={13} style={{ color: accent, flex: 'none' }} />
              <strong style={{ color: ink(1), fontSize: 12.5, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{peekTitle}</strong>
              {slots.length > 1 && (
                <span style={{ display: 'flex', gap: 3, flex: 'none' }}>
                  <button type="button" aria-label="上一槽" className="hv" onClick={(e) => { e.stopPropagation(); goSlot(-1) }}
                    style={{ border: 0, background: 'transparent', color: ink(3), cursor: 'pointer', display: 'flex', padding: 2, borderRadius: 6 }}><ChevronLeft size={13} /></button>
                  <button type="button" aria-label="下一槽" className="hv" onClick={(e) => { e.stopPropagation(); goSlot(1) }}
                    style={{ border: 0, background: 'transparent', color: ink(3), cursor: 'pointer', display: 'flex', padding: 2, borderRadius: 6 }}><ChevronRight size={13} /></button>
                </span>
              )}
            </div>
            {peekNext && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: ink(3), fontSize: 11, overflow: 'hidden' }}>
                <span style={{ flex: 'none', opacity: 0.7 }}>下一槽</span>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{peekNext}</span>
                <button type="button" className="hv" onClick={(e) => { e.stopPropagation(); goSlot(1) }}
                  style={{ border: 0, background: 'transparent', color: accent, cursor: 'pointer', fontSize: 10.5, fontWeight: 650, flex: 'none', padding: '1px 4px' }}>去看看</button>
            </div>
            )}
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
              {(peekActions.length ? peekActions : [{ key: 'open', label: '展开岛', kind: 'open' as const }]).map((act) => (
                <button key={act.key} type="button" className="hv"
                  onClick={(e) => { e.stopPropagation(); runPeekAction(act) }}
                  style={{ border: `0.5px solid ${hairline(0.14)}`, background: 'transparent', color: ink(2), fontSize: 10.5, fontWeight: 650, padding: '2.5px 9px', borderRadius: 999, cursor: 'pointer' }}>
                  {act.label}
                </button>
              ))}
            </div>
          </div>
        )}
        {/* —— Stage expanded（spec §5.3）：面板卡（六类），blur ≤10px 材质，Esc/点外部回落 —— */}
        {panelKind && (
          <div
            data-ambient-panel
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'absolute', top: 0, left: 0, right: 0, zIndex: 32, maxHeight: EXPANDED_MAX_H_PX, overflow: 'auto', pointerEvents: 'auto',
              background: `linear-gradient(137deg, oklch(var(--panel-l, 0.19) var(--surface-c, calc(0.02 * var(--css, 1))) var(--ths) / 0.965), oklch(var(--panel-l, 0.15) var(--surface-c, calc(0.02 * var(--css, 1))) var(--ths) / 0.94))`,
              backdropFilter: 'blur(10px)', WebkitBackdropFilter: 'blur(10px)',
              border: `0.5px solid ${hairline(0.14)}`, borderRadius: 16, boxShadow: '0 18px 44px rgba(0,0,0,.5)',
              padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 5,
              animation: 'ambient-panel-in 200ms cubic-bezier(0.32, 0.72, 0, 1)'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 2, flex: 'none' }}>
              <strong style={{ color: ink(1), fontSize: 12, flex: 1 }}>{panelTitle}</strong>
              <button type="button" aria-label="关闭面板" className="hv" onClick={(e) => { e.stopPropagation(); setPanelKind(null) }}
                style={{ border: 0, background: 'transparent', color: ink(3), cursor: 'pointer', display: 'flex', padding: 2, borderRadius: 6 }}>✕</button>
            </div>
            {panelKind === 'term' && (panel?.termRecent?.length ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {panel.termRecent.slice(0, 4).map((c, i) => (
                  <button key={i} type="button" className="hv" onClick={(e) => { e.stopPropagation(); if (onRerunCommand) { onRerunCommand(c.command); setPanelKind(null) } else onOpenTarget('term') }}
                    style={{ border: 0, background: 'transparent', color: ink(2), fontSize: 11, textAlign: 'left', padding: '3px 6px', borderRadius: 7, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ color: c.ok ? 'oklch(0.74 0.15 155)' : semColor, fontSize: 10, fontWeight: 800, flex: 'none' }}>{c.ok ? '✓' : '✗'}</span>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 10.5 }}>{c.command}</span>
                    <span style={{ marginLeft: 'auto', flex: 'none', color: ink(3), fontSize: 9.5, fontVariantNumeric: 'tabular-nums' }}>{relTimeShort(c.at)}</span>
                  </button>
                ))}
                {panel.termRunning && <span style={{ color: 'oklch(0.74 0.15 155)', fontSize: 10, fontWeight: 700, padding: '2px 6px' }}>● 命令运行中…</span>}
              </div>
            ) : <PanelEmpty text="终端还没有命令记录" />)}
            {panelKind === 'meeting' && (panel?.meetings?.length ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {panel.meetings.slice(0, 5).map((m, i) => (
                  <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '3px 6px', borderRadius: 7 }}>
                    <CalendarDays size={12} style={{ color: accent, flex: 'none' }} />
                    <span style={{ color: ink(2), fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, minWidth: 0 }}>{m.title}</span>
                    <span style={{ color: ink(3), fontSize: 10, fontVariantNumeric: 'tabular-nums', flex: 'none' }}>{fmtClock(m.at)}</span>
                  </div>
                ))}
              </div>
            ) : <PanelEmpty text="今天没有更多日程了" />)}
            {panelKind === 'todos' && (panel?.todosToday?.length ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                {panel.todosToday.slice(0, 6).map((t) => (
                  <label key={t.id} className="hv" style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '3px 6px', borderRadius: 7, cursor: 'pointer' }}
                    onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={t.done} onChange={() => onToggleTodo?.(t.id)}
                      style={{ width: 14, height: 14, accentColor: accent, cursor: 'pointer', flex: 'none' }} />
                    <span style={{ color: t.done ? ink(3) : ink(2), fontSize: 11, textDecoration: t.done ? 'line-through' : 'none', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, minWidth: 0 }}>{t.title}</span>
                  </label>
                ))}
              </div>
            ) : <PanelEmpty text="今天没有待办" />)}
            {panelKind === 'media' && (media ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'center', padding: '6px 0' }}>
                <span style={{ color: ink(2), fontSize: 11.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' }}>{media.title} — {media.artist}</span>
                <span style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="hv" onClick={(e) => { e.stopPropagation(); onMediaKey('prev') }}
                    style={{ border: 0, background: 'transparent', color: ink(2), cursor: 'pointer', display: 'flex', padding: 4, borderRadius: 8 }}><SkipBack size={13} fill="currentColor" /></button>
                  <button type="button" className="hv" onClick={(e) => { e.stopPropagation(); onMediaKey('playpause') }}
                    style={{ border: `0.5px solid ${hairline(0.14)}`, background: 'transparent', color: ink(1), cursor: 'pointer', display: 'flex', padding: 5, borderRadius: 999 }}>
                    {media.playing ? <Pause size={13} fill="currentColor" /> : <Play size={13} fill="currentColor" />}
                  </button>
                  <button type="button" className="hv" onClick={(e) => { e.stopPropagation(); onMediaKey('next') }}
                    style={{ border: 0, background: 'transparent', color: ink(2), cursor: 'pointer', display: 'flex', padding: 4, borderRadius: 8 }}><SkipForward size={13} fill="currentColor" /></button>
                </span>
              </div>
            ) : <PanelEmpty text="没有正在播放的媒体" />)}
            {panelKind === 'loop' && (panel?.loop ? (
              <div style={{ display: 'flex', gap: 8, justifyContent: 'space-around', padding: '8px 0', textAlign: 'center' }}>
                {[{ label: '活跃规则', v: panel.loop.rules }, { label: '今日轮次', v: panel.loop.todayRuns }, { label: '待拍板', v: panel.loop.pending }].map((m) => (
                  <div key={m.label} style={{ display: 'flex', flexDirection: 'column', gap: 2, cursor: 'pointer' }}
                    className="hv" onClick={(e) => { e.stopPropagation(); onOpenTarget('loop') }}>
                    <strong style={{ color: ink(1), fontSize: 17, fontVariantNumeric: 'tabular-nums' }}>{m.v}</strong>
                    <span style={{ color: ink(3), fontSize: 10 }}>{m.label}</span>
                  </div>
                ))}
              </div>
            ) : <PanelEmpty text="循环分区未启用" />)}
            {panelKind === 'agents' && (panel?.agents?.length ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {panel.agents.slice(0, 6).map((a, i) => (
                  <button key={i} type="button" className="hv" onClick={(e) => { e.stopPropagation(); onOpenTarget('agents') }}
                    style={{ border: 0, background: 'transparent', color: ink(2), fontSize: 11, textAlign: 'left', padding: '3px 6px', borderRadius: 7, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 7 }}>
                    <span style={{ width: 7, height: 7, borderRadius: 999, background: a.state === 'running' ? 'oklch(0.74 0.15 155)' : a.state === 'waiting' ? 'oklch(0.78 0.15 80)' : ink(3), flex: 'none' }} />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, minWidth: 0 }}>{a.name}</span>
                    <span style={{ color: ink(3), fontSize: 9.5, flex: 'none' }}>{a.state === 'running' ? '运行中' : a.state === 'waiting' ? '等待' : '空闲'}</span>
                  </button>
                ))}
              </div>
            ) : <PanelEmpty text="没有 Agent 会话" />)}
          </div>
        )}
        {/* —— Stage HUD 档（spec §3.2）：轻事件 1.8s 速报，无按钮不响铃不打断 —— */}
        {hudVisible && hud && !peakOn && !panelKind && (
          <div
            data-ambient-hud
            onClick={(e) => { e.stopPropagation(); if (hud.target) { onOpenTarget(hud.target); setHudVisible(false) } }}
            style={{
              position: 'absolute', top: 0, left: 0, right: 0, zIndex: 31, pointerEvents: 'auto',
              background: `linear-gradient(137deg, oklch(var(--panel-l, 0.18) var(--surface-c, calc(0.02 * var(--css, 1))) var(--ths) / 0.96), oklch(var(--panel-l, 0.15) var(--surface-c, calc(0.02 * var(--css, 1))) var(--ths) / 0.93))`,
              border: `0.5px solid ${hairline(0.12)}`, borderRadius: 12, boxShadow: '0 10px 26px rgba(0,0,0,.42)',
              padding: '7px 11px', display: 'flex', alignItems: 'center', gap: 8,
              animation: 'ambient-panel-in 160ms cubic-bezier(0.32, 0.72, 0, 1)'
            }}
          >
            <span style={{ color: hud.ok ? 'oklch(0.74 0.15 155)' : semColor, fontSize: 11, fontWeight: 800, flex: 'none' }}>{hud.ok ? '✓' : '✗'}</span>
            <span style={{ color: ink(2), fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, minWidth: 0 }}>{hud.text}</span>
            {!hud.ok && onOpenTarget && (
              <button type="button" className="hv" onClick={(e) => { e.stopPropagation(); onOpenTarget('term') }}
                style={{ border: `0.5px solid ${hairline(0.14)}`, background: 'transparent', color: ink(2), fontSize: 10, fontWeight: 650, padding: '1.5px 8px', borderRadius: 999, cursor: 'pointer', flex: 'none' }}>去看看</button>
            )}
          </div>
        )}
        </div>
        {/* —— Stage 完成庆祝（spec §3.3）：big=彩点扩散 600ms 一次性；勿扰/守夜/收纳不庆祝 —— */}
        {celebrate && !status.calm && !status.stow && !panelKind && !peekOpen && (
          <span key={celebrate.at} data-ambient-celebrate={'tier-' + celebrate.tier} aria-hidden
            style={{ position: 'absolute', top: 6, left: R + 14, zIndex: 40, width: 10, height: 10, borderRadius: 999, pointerEvents: 'none',
              background: celebrate.tier === 'big' ? 'oklch(0.8 0.16 150)' : celebrate.tier === 'mid' ? accent : 'oklch(0.78 0.12 200)',
              animation: celebrate.tier === 'big' ? 'ambient-celebrate-pop 600ms cubic-bezier(0.32, 0.72, 0, 1) forwards' : 'ambient-celebrate-pulse 200ms ease-out forwards' }} />
        )}
    </div>
  )
}

/** expanded 面板空态（spec §5.3）：数据缺省时的最小提示行 */
function PanelEmpty({ text }: { text: string }): React.JSX.Element {
  return (
    <div style={{ color: ink(3), fontSize: 11, padding: '6px 6px', textAlign: 'center' }}>{text}</div>
  )
}
