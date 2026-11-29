import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  BookMarked,
  Activity, BellRing, Bot, ChevronDown, ChevronLeft, ChevronRight, Clock3, Coffee,
  Focus, Github, Lightbulb, ListTodo, MessageCircleQuestion, Music2, Pause, Play,
  Radio, SkipBack, SkipForward, Sparkles, Volume1, Volume2, Waves
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { BarConfig } from '../types'
import type { AmbientStatus, AmbientStatusKind } from '../logic/ambientBar'
import { AMBIENT_TEXT_MODES, buildAmbientSlots, clampBarRotation } from '../logic/ambientBar'
import { parseLrc, currentLine, type LrcLine } from '../logic/lrc'
import { accent as dsAccent, fill, hairline, ink } from '../ui/tokens'

export interface BarMedia {
  title: string
  artist: string
  playing: boolean
  thumb: string
}

interface AmbientBarProps {
  cfg: BarConfig
  media: BarMedia | null
  brief: string[]
  pools: Record<string, string[]>
  width: number
  status: AmbientStatus
  onMediaKey: (cmd: string) => void
  onOpen: () => void
  onOpenTarget: (target: 'agents' | 'todos' | 'loop' | 'term') => void
  fetchLyrics?: (title: string, artist: string) => Promise<{ ok: boolean; lrc?: string; plain?: string }>
}

const VISUAL_MODES = ['flow', 'eq', 'neon']
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const TEXT_COLOR = ink(1)
const RAINBOW = 'linear-gradient(90deg, oklch(0.76 0.15 150), oklch(0.76 0.14 225), oklch(0.76 0.15 305), oklch(0.79 0.13 75), oklch(0.76 0.15 150))'

const STATUS_ICONS: Record<AmbientStatusKind, LucideIcon> = {
  approval: BellRing,
  waiting: MessageCircleQuestion,
  due: ListTodo,
  focus: Focus,
  quiet: Coffee,
  running: Bot,
  idle: Activity
}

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

export function AmbientBar({ cfg, media, brief, pools, width, status, onMediaKey, onOpen, onOpenTarget, fetchLyrics }: AmbientBarProps): React.JSX.Element {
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
    if (mode === 'brief') return brief.length ? brief[textIdx % brief.length] : '今日暂无日程与到期待办 · 一切安静'
    const pool = pools[mode] || []
    if (!pool.length) {
      if (mode === 'github') return '正在拉取 GitHub 本周热门…'
      if (mode === 'custom') return '在设置中添加自定义主题，AI 会持续生成内容'
      return '保持专注，下一条动态即将到来'
    }
    return pool[textIdx % pool.length]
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

  // 时序轨仍表示当前槽的经过时间，但不为 1.5px 细线持续提交全窗帧；只在四分之一刻度变化时更新。
  useEffect(() => {
    const track = progressRef.current
    if (!track || interacting) return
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

  const renderText = (value: string): React.JSX.Element => {
    const available = barW - (showStatus ? (compact ? 104 : 176) : 92) - (petOverlay ? 30 : 0)
    const marquee = value.length * 10.5 > available
    return marquee ? (
      <div className="ambient-text-clip" key={`${mode}-${textIdx}`} title={value}>
        <div className="ambient-marquee" style={{ animationDuration: `${Math.max(11, value.length * 0.34)}s` }}>
          <span>{value}</span><span aria-hidden>{value}</span>
        </div>
      </div>
    ) : (
      <div className="ambient-copy" key={`${mode}-${textIdx}`}>{value}</div>
    )
  }

  const StatusIcon = STATUS_ICONS[status.kind]
  const ModeIcon = MODE_ICONS[mode] || Sparkles
  const appearance = cfg.appearance || 'glass'
  const motion = cfg.motion || 'balanced'
  // 轮廓几何：视觉主体宽 barW；盒子两侧各留 R 作「贴顶外扩凹角」。
  // 凹弧圆心落在 (bodyRight + R, R)，与主体侧边在 y=R 处相切 —— 接合点是数学相切，天然平滑无台阶。
  const R = 18
  const H = 44
  const boxW = barW + R * 2
  const bodyRight = barW + R
  const outlinePath = [
    `M 0 0`,
    `H ${boxW}`,
    `A ${R} ${R} 0 0 0 ${bodyRight} ${R}`,          // 右上凹弧（凹向主体）
    `V ${H - R}`,
    `A ${R} ${R} 0 0 1 ${bodyRight - R} ${H}`,       // 右下圆角
    `H ${R * 2}`,
    `A ${R} ${R} 0 0 1 ${R} ${H - R}`,               // 左下圆角
    `V ${R}`,
    `A ${R} ${R} 0 0 0 0 0`,                          // 左上凹弧
    'Z'
  ].join(' ')
  const customStyle = {
    width: boxW,
    marginLeft: -R,
    clipPath: `path("${outlinePath}")`,
    '--ambient-accent': accent,
    // 宠物散步的横向行程：必须留出状态舱/导航占位，否则会被条的 overflow 裁掉
    '--ambient-pet-travel': `${Math.max(0, barW - 260)}px`
  } as CSSProperties

  return (
    <div className="ambient-shell" style={{ width: barW }}>
      <div
        data-solid
        data-ambient-bar
        data-interacting={interacting}
        className={`ambient-bar ambient-${appearance} ambient-motion-${motion} ambient-kind-${status.kind}${compact ? ' ambient-compact' : ''}${status.urgent ? ' ambient-urgent' : ''}`}
        style={customStyle}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={(event) => setFocused(event.target.matches(':focus-visible'))}
        onKeyDown={() => setFocused(true)}
        onPointerDown={() => setFocused(false)}
        onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false) }}
        onClick={onOpen}
        title="点击展开灵动岛"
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
            title={`${status.label} · ${status.detail}`}
            onClick={(event) => {
              event.stopPropagation()
              if (status.target) onOpenTarget(status.target)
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
            {status.count > 0 && <span className="ambient-status-count">{status.count > 9 ? '9+' : status.count}</span>}
          </button>
        )}

        <div className={`ambient-stage${petOverlay ? ' ambient-stage-with-pet' : ''}`} key={`${mode}-${slot}`}>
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

        {mode !== 'music' && (
          <div className="ambient-nav" onClick={(event) => event.stopPropagation()}>
            {!compact && slots.length > 1 && <button type="button" title="上一项" onClick={() => goSlot(-1)}><ChevronLeft size={12} /></button>}
            {slots.length > 1 && <button type="button" title="下一项" onClick={() => goSlot(1)}><ChevronRight size={12} /></button>}
            <span>{String((slot % slots.length) + 1).padStart(2, '0')}/{String(slots.length).padStart(2, '0')}</span>
            <ChevronDown className="ambient-open-hint" size={12} />
          </div>
        )}

        {cfg.showProgress !== false && slots.length > 1 && (
          <div className="ambient-progress-track">
            <span ref={progressRef} className="ambient-progress" style={{ background: rainbow ? RAINBOW : accent }} />
          </div>
        )}
      </div>
    </div>
  )
}
