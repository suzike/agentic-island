// 回答里的富视觉块：结构化数据 → 固定组件（纯数据渲染，绝不执行模型代码）。
//
// 视觉方向：排版驱动而非"卡片堆"。层级靠字号对比、留白与 0.5px 发型线建立；
// 填充只留给真正需要聚焦的数据（stats），其余用目录/报刊/对开页式的裸排版。
//  · 目录式 cards：图标 + 标题 + 一句话 + 内联标签，条目间发型线分隔；
//  · 报刊式 table：无容器背景，表头小字宽字距，行间细线，首列加重；
//  · 对开式 compare：两栏之间一条竖线，栏头用语义点，结论用箭头行；
//  · 章节式 timeline：右对齐序号 + 贯穿细线；
//  · 信息图式 chart：无卡盒，线条与直接标注为主；可切条形/折线/环形；
//  · 引文式 callout：细色条 + 无底色。
// 颜色只表语义；动效只做一次性的 opacity/transform。

import { createContext, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import {
  AlertTriangle, BarChart3, BookOpen, Brain, Check, ChevronDown, ChevronUp, Code2, Database,
  FileText, Folder, GitBranch, Globe2, Info, LineChart as LineChartIcon, ListChecks, Lock,
  PieChart, Rocket, Search, Settings2, ShieldCheck, Sparkles, Target, Terminal, TrendingUp,
  Users, Wrench, Zap
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { AnswerCard, AnswerChartPoint, AnswerCompareSide, AnswerStat, AnswerTimelineItem, Block, BlockTone } from '../types'
import { ExportModeCtx, Inline } from './Markdown'
import { staggerContainer, staggerItem } from '../ui/motion'
import { accent, accent2, accentText, fill, hairline, ink, R, sem, semBg, surface } from '../ui/tokens'

/* ---------------- 语义色调 ---------------- */

const toneColor = (tone?: BlockTone): string => {
  if (tone === 'success') return sem.calm
  if (tone === 'warn') return sem.warn
  if (tone === 'danger') return sem.danger
  if (tone === 'focus') return sem.focus
  if (tone === 'info') return sem.run
  return accent()
}

/** 图表色板：主题色打头，其余用固定语义色相（sem 已按主题钳制明度） */
const chartPalette = (): string[] => [accent(), sem.run, sem.calm, sem.warn, sem.focus, sem.danger, accent2(0.78), accent(0.66)]

/** 语义图标表：模型只给名字，未知名字降级为圆点（不渲染任意 SVG） */
const ICONS: Record<string, LucideIcon> = {
  file: FileText, code: Code2, shield: ShieldCheck, check: Check, alert: AlertTriangle,
  rocket: Rocket, zap: Zap, brain: Brain, database: Database, clock: TrendingUp,
  chart: TrendingUp, list: ListChecks, target: Target, lock: Lock, sparkles: Sparkles,
  terminal: Terminal, git: GitBranch, book: BookOpen, folder: Folder, globe: Globe2,
  users: Users, wrench: Wrench, info: Info, link: Search, search: Search, settings: Settings2
}

/** 块标题：脚注级小字 + 宽字距（杂志栏目名），右侧可挂切换按钮 */
function BlockTitle({ children, unit, right }: { children: string; unit?: string; right?: React.ReactNode }): React.JSX.Element {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 2, minHeight: 20 }}>
      <span style={{ fontSize: 11, fontWeight: 600, color: ink(2), letterSpacing: '0.03em', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{children}</span>
      {unit ? <span style={{ fontSize: 9.5, color: ink(4) }}>{unit}</span> : null}
      {right ? <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 1 }}>{right}</span> : null}
    </div>
  )
}

function IconTile({ icon, color, size = 20 }: { icon?: string; color: string; size?: number }): React.JSX.Element {
  const Icon = icon && Object.hasOwn(ICONS, icon) ? ICONS[icon] : undefined
  return (
    <span
      style={{
        width: size, height: size, borderRadius: 6, flex: 'none',
        display: 'grid', placeItems: 'center',
        background: semBg(color, 0.14), color
      }}
    >
      {Icon ? <Icon size={size * 0.6} strokeWidth={2} /> : <span style={{ width: 4, height: 4, borderRadius: 999, background: color }} />}
    </span>
  )
}

/* ---------------- cards：目录式条目 ---------------- */

function AnswerCardItem({ card }: { card: AnswerCard }): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const [overflowing, setOverflowing] = useState(false)
  const textRef = useRef<HTMLDivElement>(null)
  const exportMode = useContext(ExportModeCtx)
  const color = toneColor(card.tone)
  // 面板宽度/字号变化后重测；展开态不重测（否则 scrollHeight===clientHeight 会把"可展开"标记清掉）
  useEffect(() => {
    const el = textRef.current
    if (!el) return
    const measure = (): void => { if (!expanded) setOverflowing(el.scrollHeight > el.clientHeight + 4) }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [card.text, expanded])
  const toggle = (event: React.MouseEvent): void => {
    if (!overflowing) return
    // 点链接/按钮或在选文字时不触发展开
    if ((event.target as Element).closest('a,button')) return
    if (!window.getSelection()?.isCollapsed) return
    setExpanded((value) => !value)
  }
  return (
    <motion.div
      variants={staggerItem}
      className="answer-card"
      onClick={overflowing ? toggle : undefined}
      onKeyDown={overflowing ? (event) => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setExpanded((value) => !value) }
      } : undefined}
      role={overflowing ? 'button' : undefined}
      tabIndex={overflowing ? 0 : undefined}
      aria-expanded={overflowing ? expanded : undefined}
      title={overflowing ? (expanded ? '收起' : '展开全文') : undefined}
      style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0, cursor: overflowing ? 'pointer' : 'default' }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
        <IconTile icon={card.icon} color={color} />
        <span style={{ fontSize: 12.5, fontWeight: 650, color: ink(1), letterSpacing: '-0.008em', flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {card.title}
        </span>
      </div>
      {card.text ? (
        <div
          ref={textRef}
          style={{
            fontSize: 12, color: ink(2), lineHeight: 1.55, overflowWrap: 'anywhere',
            ...(expanded || exportMode ? {} : { display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical' as const, overflow: 'hidden' })
          }}
        >
          <Inline text={card.text} />
        </div>
      ) : null}
      {card.tags?.length ? (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {card.tags.map((tag, ti) => (
            <span
              key={`${tag}-${ti}`}
              style={{
                fontSize: 9.5, fontWeight: 600, padding: '1px 6px', borderRadius: R.pill,
                background: semBg(color, 0.11), color,
                maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
              }}
            >
              {tag}
            </span>
          ))}
        </div>
      ) : null}
    </motion.div>
  )
}

function CardsBlock({ block }: { block: Block }): React.JSX.Element {
  const cards = block.cards || []
  return (
    <div data-block="cards">
      {block.title ? <BlockTitle>{block.title}</BlockTitle> : null}
      <motion.div
        variants={staggerContainer}
        initial="initial"
        animate="animate"
        style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 9 }}
      >
        {cards.map((card: AnswerCard, i: number) => <AnswerCardItem key={`${card.title}-${i}`} card={card} />)}
      </motion.div>
    </div>
  )
}

/* ---------------- stats：英雄数字 ---------------- */

/** 纯数字做一次 480ms 的滚动生长；长数字/前导零/"1.2k" 这类保持原样（不把数字改成另一个数字）。 */
function useCountUp(raw: string): string {
  const safe = raw.length <= 12 && !/^0\d/.test(raw) && Math.abs(Number(raw)) < 1e15
  const numeric = safe && /^-?\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : null
  const [display, setDisplay] = useState(numeric === null ? raw : '0')
  useEffect(() => {
    if (numeric === null) { setDisplay(raw); return }
    const decimals = (raw.split('.')[1] || '').length
    const start = performance.now()
    let frame = 0
    let last = 0
    const tick = (now: number): void => {
      const k = Math.min(1, (now - start) / 480)
      // 每 ~33ms 更新一次：8 个指标也不会把渲染线程打满
      if (now - last > 32 || k === 1) {
        last = now
        const eased = 1 - Math.pow(1 - k, 3)
        setDisplay((numeric * eased).toFixed(decimals))
      }
      if (k < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [raw])
  return display
}

function StatCell({ stat }: { stat: AnswerStat }): React.JSX.Element {
  const color = toneColor(stat.tone)
  const exportMode = useContext(ExportModeCtx)
  const animated = useCountUp(stat.value)
  const value = exportMode ? stat.value : animated
  return (
    <div
      style={{
        padding: '10px 14px 11px', minWidth: 0, display: 'flex', flexDirection: 'column'
      }}
    >
      <div style={{ fontSize: 10.5, color: ink(3), fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {stat.label}
      </div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 3, minWidth: 0, marginTop: 2 }}>
        <span style={{ fontSize: 27, fontWeight: 700, color: ink(1), fontVariantNumeric: 'tabular-nums', letterSpacing: '-0.03em', lineHeight: 1.05, minWidth: 0, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {value}
        </span>
        {stat.unit ? <span style={{ fontSize: 10.5, color: ink(3), fontWeight: 600 }}>{stat.unit}</span> : null}
      </div>
      {stat.delta ? (
        <div style={{ fontSize: 10.5, fontWeight: 650, color, lineHeight: 1.2, marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>{stat.delta}</div>
      ) : null}
    </div>
  )
}

function StatsBlock({ block }: { block: Block }): React.JSX.Element {
  const stats = block.stats || []
  return (
    <div data-block="stats" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(104px, 1fr))', background: fill(1), borderRadius: R.lg, overflow: 'hidden' }}>
      {stats.map((stat: AnswerStat, i: number) => <StatCell key={`${stat.label}-${i}`} stat={stat} />)}
    </div>
  )
}

/* ---------------- table：报刊式表格 ---------------- */

type SortState = { col: number; dir: 1 | -1 } | null

/** 严格数字单元格：允许千分位/百分号/货币符号与正负号，日期/版本号返回 null（走字符串排序） */
const numericValue = (text: string): number | null => {
  const cleaned = text.replace(/[,%$¥€\s]/g, '')
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(cleaned)) return null
  const value = Number(cleaned)
  return Number.isFinite(value) ? value : null
}

function TableBlock({ block }: { block: Block }): React.JSX.Element {
  const head = block.head || []
  const rows = block.rows || []
  const [sort, setSort] = useState<SortState>(null)
  const exportMode = useContext(ExportModeCtx)
  const alignOf = (i: number): 'left' | 'center' | 'right' =>
    block.align?.[i] === 'c' ? 'center' : block.align?.[i] === 'r' ? 'right' : 'left'
  const highlight = new Set(block.highlight || [])
  const ordered = useMemo(() => {
    const list = rows.map((row, index) => ({ row, index }))
    if (!sort) return list
    const column = sort.col
    list.sort((a, b) => {
      const x = a.row[column] || ''
      const y = b.row[column] || ''
      const nx = numericValue(x)
      const ny = numericValue(y)
      // 双方都能解析为数字才按数值排；日期/版本号等回退中文排序，绝不返回 NaN
      const cmp = nx !== null && ny !== null ? nx - ny : x.localeCompare(y, 'zh-CN', { numeric: true })
      return cmp === 0 ? 0 : cmp * sort.dir
    })
    return list
  }, [rows, sort])
  const toggleSort = (column: number): void =>
    setSort((prev) => {
      if (prev?.col !== column) return { col: column, dir: 1 }
      if (prev.dir === 1) return { col: column, dir: -1 }
      return null
    })
  return (
    <div
      data-block="table"
      className="ai-scroll"
      style={{ overflow: exportMode ? 'visible' : 'auto', maxHeight: exportMode ? undefined : 380, borderTop: `0.5px solid ${hairline(0.16)}`, borderBottom: `0.5px solid ${hairline(0.16)}` }}
    >
      <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12, tableLayout: exportMode ? 'fixed' : 'auto' }}>
        <thead>
          <tr>
            {head.map((cell, i) => (
              <th
                key={i}
                className="answer-sort"
                onClick={() => toggleSort(i)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggleSort(i) }
                }}
                tabIndex={0}
                aria-sort={sort?.col === i ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}
                title="点击排序（升序 / 降序 / 恢复）"
                style={{
                  textAlign: alignOf(i), padding: '7px 9px 5px',
                  color: ink(3), fontWeight: 600, fontSize: 10, letterSpacing: '0.03em',
                  borderBottom: `0.5px solid ${hairline(0.13)}`,
                  whiteSpace: exportMode ? 'normal' : 'nowrap'
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                  {cell}
                  {sort?.col === i ? (sort.dir === 1 ? <ChevronUp size={9} strokeWidth={2.4} /> : <ChevronDown size={9} strokeWidth={2.4} />) : null}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ordered.map(({ row, index: rowIndex }, displayIndex) => (
            <tr key={rowIndex} className="answer-table-row">
              {row.map((cell, ci) => (
                <td
                  key={ci}
                  style={{
                    textAlign: alignOf(ci), padding: '7px 9px',
                    borderBottom: displayIndex === ordered.length - 1 ? 'none' : `0.5px solid ${hairline(0.05)}`,
                    color: highlight.has(ci) ? accentText(0.86) : ci === 0 ? ink(1) : ink(2),
                    fontWeight: highlight.has(ci) ? 600 : ci === 0 ? 550 : 400,
                    verticalAlign: 'top',
                    overflowWrap: exportMode ? 'anywhere' : undefined
                  }}
                >
                  <Inline text={cell} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/* ---------------- compare：对开页 ---------------- */

function CompareSide({ side, first }: { side: AnswerCompareSide; first: boolean }): React.JSX.Element {
  const color = toneColor(side.tone)
  return (
    <div
      style={{
        minWidth: 0,
        paddingInlineStart: first ? 0 : 14,
        paddingInlineEnd: first ? 14 : 0,
        borderInlineStart: first ? 'none' : `0.5px solid ${hairline(0.12)}`
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginBottom: 6 }}>
        <span style={{ width: 5, height: 5, borderRadius: 999, background: color, flex: 'none' }} />
        <span style={{ fontSize: 11.5, fontWeight: 650, color: ink(2), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{side.title}</span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {side.items.map((item, i) => (
          <div key={i} style={{ display: 'flex', gap: 6, fontSize: 12, color: ink(2), lineHeight: 1.5 }}>
            <span style={{ color: ink(4), flex: 'none' }}>·</span>
            <span style={{ minWidth: 0 }}><Inline text={item} /></span>
          </div>
        ))}
      </div>
    </div>
  )
}

function CompareBlock({ block }: { block: Block }): React.JSX.Element | null {
  if (!block.left || !block.right) return null
  return (
    <div data-block="compare">
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(178px, 1fr))' }}>
        <CompareSide side={block.left} first />
        <CompareSide side={block.right} first={false} />
      </div>
      {block.verdict ? (
        <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start', marginTop: 9, paddingTop: 8, borderTop: `0.5px solid ${hairline(0.08)}` }}>
          <span style={{ fontSize: 11.5, color: accentText(), fontWeight: 700, lineHeight: 1.5, flex: 'none' }}>→</span>
          <div style={{ fontSize: 12, color: ink(1), lineHeight: 1.5 }}><Inline text={block.verdict} /></div>
        </div>
      ) : null}
    </div>
  )
}

/* ---------------- timeline：章节式 ---------------- */

function TimelineRow({ item, index, last }: { item: AnswerTimelineItem; index: number; last: boolean }): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const [overflowing, setOverflowing] = useState(false)
  const textRef = useRef<HTMLDivElement>(null)
  const exportMode = useContext(ExportModeCtx)
  const color = toneColor(item.tone)
  useEffect(() => {
    const el = textRef.current
    if (!el) return
    const measure = (): void => { if (!expanded) setOverflowing(el.scrollHeight > el.clientHeight + 4) }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [item.text, expanded])
  const toggle = (event: React.MouseEvent): void => {
    if (!overflowing) return
    if ((event.target as Element).closest('a,button')) return
    if (!window.getSelection()?.isCollapsed) return
    setExpanded((value) => !value)
  }
  return (
    <motion.div variants={staggerItem} style={{ display: 'flex', gap: 10 }}>
      <span style={{ width: 18, flex: 'none', textAlign: 'right', fontSize: 10, fontWeight: 700, color, fontVariantNumeric: 'tabular-nums', paddingTop: 2, letterSpacing: '0.02em' }}>
        {String(index + 1).padStart(2, '0')}
      </span>
      <div
        onClick={overflowing ? toggle : undefined}
        onKeyDown={overflowing ? (event) => {
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setExpanded((value) => !value) }
        } : undefined}
        role={overflowing ? 'button' : undefined}
        tabIndex={overflowing ? 0 : undefined}
        aria-expanded={overflowing ? expanded : undefined}
        title={overflowing ? (expanded ? '收起' : '展开全文') : undefined}
        style={{
          flex: 1, minWidth: 0,
          borderInlineStart: `0.5px solid ${hairline(0.12)}`,
          paddingInlineStart: 12,
          paddingBottom: last ? 0 : 12,
          cursor: overflowing ? 'pointer' : 'default'
        }}
      >
        <div style={{ fontSize: 12.5, fontWeight: 650, color: ink(1), lineHeight: 1.4 }}>{item.title}</div>
        {item.text ? (
          <div
            ref={textRef}
            style={{
              fontSize: 12, color: ink(2), lineHeight: 1.55, marginTop: 2,
              ...(expanded || exportMode ? {} : { display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' as const, overflow: 'hidden' })
            }}
          >
            <Inline text={item.text} />
          </div>
        ) : null}
      </div>
    </motion.div>
  )
}

function TimelineBlock({ block }: { block: Block }): React.JSX.Element {
  const items = block.timeline || []
  return (
    <motion.div data-block="timeline" variants={staggerContainer} initial="initial" animate="animate" style={{ display: 'flex', flexDirection: 'column' }}>
      {items.map((item, i) => (
        <TimelineRow key={`${item.title}-${i}`} item={item} index={i} last={i === items.length - 1} />
      ))}
    </motion.div>
  )
}

/* ---------------- chart：信息图 ---------------- */

const chartPoints = (data?: AnswerChartPoint[]): AnswerChartPoint[] =>
  (data || []).filter((p) => Number.isFinite(p.value)).slice(0, 8)

/** 实测容器宽度：图表按真实像素绘制，宽面板不把折线拉成海报、窄面板不压扁 */
function useMeasuredWidth(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = (): void => setWidth(Math.round(el.clientWidth))
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return [ref, width]
}

function BarChart({ data, unit, color }: { data: AnswerChartPoint[]; unit?: string; color: string }): React.JSX.Element {
  const [hover, setHover] = useState<number | null>(null)
  const max = Math.max(...data.map((d) => Math.abs(d.value)), 1)
  const hasNegative = data.some((d) => d.value < 0)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      {data.map((point, i) => {
        const active = hover === i
        const negative = point.value < 0
        return (
          <div
            key={`${point.label}-${i}`}
            className="answer-row"
            title={`${point.label}：${point.value}${unit || ''}${negative ? '（负值）' : ''}`}
            onPointerEnter={() => setHover(i)}
            onPointerLeave={() => setHover(null)}
            style={{
              display: 'grid', gridTemplateColumns: 'minmax(0, 88px) 1fr minmax(44px, 64px)', alignItems: 'center', gap: 9,
              height: 25, paddingInline: 4, borderRadius: R.sm
            }}
          >
            <span style={{ fontSize: 11.5, color: active ? ink(1) : ink(2), fontWeight: active ? 600 : 400, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{point.label}</span>
            <span style={{ height: 6, borderRadius: R.pill, background: fill(1), overflow: 'hidden' }}>
              <motion.span
                initial={{ scaleX: 0 }}
                animate={{ scaleX: Math.max(0.012, Math.abs(point.value) / max), opacity: hover === null || active ? 1 : 0.4 }}
                transition={{ scaleX: { duration: 0.42, ease: 'easeOut', delay: i * 0.035 }, opacity: { duration: 0.12 } }}
                style={{ display: 'block', transformOrigin: 'left', height: '100%', borderRadius: R.pill, background: negative ? sem.danger : color }}
              />
            </span>
            <span style={{ fontSize: 11, color: negative ? sem.danger : ink(1), fontWeight: 650, fontVariantNumeric: 'tabular-nums', textAlign: 'right', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {point.value}{unit || ''}
            </span>
          </div>
        )
      })}
      {hasNegative ? (
        <div style={{ fontSize: 9.5, color: ink(3), paddingInline: 4, marginTop: 1 }}>负值以红色显示幅度，方向看数值符号</div>
      ) : null}
    </div>
  )
}

function LineChart({ data, unit, color }: { data: AnswerChartPoint[]; unit?: string; color: string }): React.JSX.Element {
  const id = useId().replace(/[^\w-]/g, '')
  const [ref, measured] = useMeasuredWidth()
  const [hover, setHover] = useState<number | null>(null)
  const W = Math.max(measured || 320, 160)
  const H = 118
  const padX = 4
  const padTop = 14
  const padBottom = 18
  const values = data.map((d) => d.value)
  const max = Math.max(...values)
  const min = Math.min(...values)
  const span = max - min || 1
  const plotH = H - padTop - padBottom
  const xOf = (i: number): number => (data.length === 1 ? W / 2 : padX + (i * (W - padX * 2)) / (data.length - 1))
  const yOf = (v: number): number => (max === min ? padTop + plotH / 2 : padTop + (1 - (v - min) / span) * plotH)
  const path = data.map((d, i) => `${i ? 'L' : 'M'}${xOf(i).toFixed(1)},${yOf(d.value).toFixed(1)}`).join(' ')
  // 面积基线落在 0 线：混合正负值时不会把负值区域也涂成正面积
  const baseY = yOf(Math.min(Math.max(0, min), max))
  const area = `${path} L${xOf(data.length - 1).toFixed(1)},${baseY.toFixed(1)} L${xOf(0).toFixed(1)},${baseY.toFixed(1)} Z`
  const grid = [0, 0.5, 1].map((k) => padTop + k * plotH)
  const last = data.length - 1
  const labels = data.length <= 3 ? data.map((_, i) => i) : [0, Math.floor(last / 2), last]
  const hoverX = hover === null ? 0 : xOf(hover)
  const hoverPct = (hoverX / W) * 100
  const readMax = `${max}${unit || ''}`.slice(0, 14)
  const readMin = `${min}${unit || ''}`.slice(0, 14)
  const onMove = (event: React.PointerEvent<SVGSVGElement>): void => {
    const rect = event.currentTarget.getBoundingClientRect()
    if (!rect.width) return
    const x = ((event.clientX - rect.left) / rect.width) * W
    let best = 0
    let distance = Infinity
    data.forEach((_, i) => {
      const d = Math.abs(xOf(i) - x)
      if (d < distance) { distance = d; best = i }
    })
    setHover(best)
  }
  return (
    <div ref={ref} style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: 3 }}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width={W}
        height={H}
        className="answer-chart"
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
        style={{ display: 'block', width: '100%', overflow: 'visible', opacity: measured ? 1 : 0 }}
        role="img"
        aria-label="趋势图"
      >
        <defs>
          <linearGradient id={`line-${id}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" style={{ stopColor: color, stopOpacity: 0.16 }} />
            <stop offset="100%" style={{ stopColor: color, stopOpacity: 0.01 }} />
          </linearGradient>
        </defs>
        {grid.map((y, i) => (
          <line key={i} x1={padX} x2={W - padX} y1={y} y2={y} stroke={hairline(i === 2 ? 0.18 : 0.07)} strokeWidth={0.5} />
        ))}
        <path d={area} fill={`url(#line-${id})`} />
        <motion.path
          d={path}
          fill="none"
          stroke={color}
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          initial={{ pathLength: 0, opacity: 0.4 }}
          animate={{ pathLength: 1, opacity: 1 }}
          transition={{ duration: 0.55, ease: 'easeOut' }}
        />
        {data.map((d, i) => (
          <circle key={i} cx={xOf(i)} cy={yOf(d.value)} r={hover === i ? 3.6 : 2.2} fill={color} style={{ transition: 'r .12s ease' }}>
            <title>{`${d.label}：${d.value}${unit || ''}`}</title>
          </circle>
        ))}
        {hover !== null ? (
          <line x1={hoverX} x2={hoverX} y1={padTop} y2={H - padBottom} stroke={hairline(0.32)} strokeWidth={0.8} strokeDasharray="3 3" />
        ) : null}
        {/* 首尾读数：不画 Y 轴，只给两个锚点，窄面板也读得出量级 */}
        <text x={padX} y={padTop - 6} fontSize={9.5} fill={ink(3)}>{readMax}</text>
        <text x={padX} y={H - 6} fontSize={9.5} fill={ink(3)}>{readMin}</text>
      </svg>
      {hover !== null && data[hover] ? (
        <div
          data-chart-tip
          style={{
            position: 'absolute', top: -4, left: `${hoverPct}%`,
            transform: hoverPct > 74 ? 'translate(-100%, -100%)' : hoverPct < 16 ? 'translate(0, -100%)' : 'translate(-50%, -100%)',
            pointerEvents: 'none', zIndex: 2, whiteSpace: 'nowrap',
            ...surface.overlay(), padding: '4px 8px', borderRadius: R.sm,
            display: 'flex', alignItems: 'baseline', gap: 5
          }}
        >
          <span style={{ fontSize: 9.5, color: ink(3) }}>{data[hover].label}</span>
          <span style={{ fontSize: 11.5, fontWeight: 700, color: ink(1), fontVariantNumeric: 'tabular-nums' }}>{data[hover].value}{unit || ''}</span>
        </div>
      ) : null}
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: ink(3), paddingInline: 1 }}>
        {labels.map((i) => <span key={i} style={{ maxWidth: 108, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{data[i]?.label}</span>)}
      </div>
    </div>
  )
}

/** 紧凑数字：环形中心/长数值用，避免 100.00000000000001 或 1.234e+23 这类显示 */
function formatCompact(n: number): string {
  if (!Number.isFinite(n)) return '—'
  const abs = Math.abs(n)
  if (abs >= 10000) return `${(n / 1000).toFixed(abs >= 100000 ? 0 : 1)}k`
  if (Number.isInteger(n)) return String(n)
  return n.toFixed(abs < 1 ? 2 : 1).replace(/\.0$/, '')
}

function DonutChart({ data, unit }: { data: AnswerChartPoint[]; unit?: string }): React.JSX.Element {
  const [hover, setHover] = useState<number | null>(null)
  const palette = chartPalette()
  // 环形图只表达非负占比；负值单独提示，不能按绝对值画成占比（那是图形说谎）
  const positive = data.filter((d) => d.value >= 0)
  const ignored = data.length - positive.length
  const total = positive.reduce((sum, d) => sum + d.value, 0)
  const safeTotal = total || 1
  const radius = 33
  const circumference = 2 * Math.PI * radius
  const active = hover === null ? null : positive[hover]
  const centerValue = formatCompact(active ? active.value : total)
  const centerSize = centerValue.length > 8 ? 8.5 : centerValue.length > 5 ? 11 : active ? 14 : 16
  let offset = 0
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
        <svg viewBox="0 0 100 100" style={{ width: 104, height: 104, flex: 'none' }} role="img" aria-label={`占比图：${positive.map((d) => `${d.label} ${formatCompact(d.value)}${unit || ''}`).join('，') || '无数据'}`}>
          <circle cx={50} cy={50} r={radius} fill="none" stroke={fill(2)} strokeWidth={9} />
          {positive.map((d, i) => {
            const fraction = d.value / safeTotal
            const dash = fraction * circumference
            const segment = (
              <circle
                key={i}
                cx={50} cy={50} r={radius}
                fill="none"
                stroke={palette[i % palette.length]}
                strokeWidth={hover === i ? 10.5 : 9}
                opacity={hover === null || hover === i ? 1 : 0.38}
                strokeDasharray={`${Math.max(0, dash - 1.5)} ${circumference - dash + 1.5}`}
                strokeDashoffset={-offset}
                transform="rotate(-90 50 50)"
                onPointerEnter={() => setHover(i)}
                onPointerLeave={() => setHover(null)}
                style={{ transition: 'opacity .15s ease, stroke-width .15s ease' }}
              >
                <title>{`${d.label}：${d.value}${unit || ''}`}</title>
              </circle>
            )
            offset += dash
            return segment
          })}
          <text x={50} y={active ? 48 : 49} textAnchor="middle" fontSize={centerSize} fontWeight={700} fill={ink(1)} letterSpacing="-0.02em">
            {centerValue}
          </text>
          <text x={50} y={active ? 59 : 60} textAnchor="middle" fontSize={7.5} fill={ink(3)}>
            {active ? (active.label.length > 7 ? `${active.label.slice(0, 7)}…` : active.label) : `合计${unit || ''}`}
          </text>
        </svg>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 128, flex: 1 }}>
          {positive.map((d, i) => {
            const on = hover === i
            return (
              <div
                key={`${d.label}-${i}`}
                onPointerEnter={() => setHover(i)}
                onPointerLeave={() => setHover(null)}
                className="answer-row"
                style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, padding: '2px 4px', borderRadius: R.sm }}
              >
                <span style={{ width: 6, height: 6, borderRadius: 999, background: palette[i % palette.length], flex: 'none', opacity: hover === null || on ? 1 : 0.38 }} />
                <span style={{ fontSize: 11.5, color: on ? ink(1) : ink(2), fontWeight: on ? 600 : 400, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>{d.label}</span>
                <span style={{ fontSize: 10.5, fontWeight: 650, color: ink(1), fontVariantNumeric: 'tabular-nums' }}>{formatCompact(d.value)}{unit || ''}</span>
              </div>
            )
          })}
          {!positive.length ? <div style={{ fontSize: 10.5, color: ink(3) }}>没有可展示的非负数据</div> : null}
        </div>
      </div>
      {ignored > 0 ? (
        <div style={{ fontSize: 9.5, color: sem.warn }}>已忽略 {ignored} 个负值（环形图只表达非负占比，负值请看条形图）</div>
      ) : null}
    </div>
  )
}

const CHART_KINDS = [
  { kind: 'bar' as const, icon: BarChart3, label: '条形' },
  { kind: 'line' as const, icon: LineChartIcon, label: '折线' },
  { kind: 'donut' as const, icon: PieChart, label: '环形' }
]

function ChartBlock({ block }: { block: Block }): React.JSX.Element | null {
  const data = chartPoints(block.data)
  const [kind, setKind] = useState<'bar' | 'line' | 'donut'>(block.kind === 'line' ? 'line' : block.kind === 'donut' ? 'donut' : 'bar')
  const exportMode = useContext(ExportModeCtx)
  // 块内容被替换（重新回答/切候选）时回到数据声明的图表类型，不沿用上一条的本地选择
  useEffect(() => { setKind(block.kind === 'line' ? 'line' : block.kind === 'donut' ? 'donut' : 'bar') }, [block.kind])
  if (!data.length) return null
  const color = accent()
  const hasNegative = data.some((d) => d.value < 0)
  return (
    <div data-block="chart" data-chart={kind}>
      <BlockTitle
        unit={block.unit}
        right={exportMode ? undefined : CHART_KINDS.map(({ kind: target, icon: Icon, label }) => (
          <button
            key={target}
            type="button"
            className="hv"
            title={target === 'donut' && hasNegative ? '含负值，环形图会忽略负值' : `切换为${label}图`}
            aria-label={`切换为${label}图`}
            aria-pressed={kind === target}
            onClick={() => setKind(target)}
            style={{
              width: 24, height: 24, padding: 0, border: 'none', borderRadius: 6,
              display: 'grid', placeItems: 'center', cursor: 'pointer',
              background: kind === target ? semBg(accent(), 0.14) : 'transparent',
              color: kind === target ? accentText() : ink(3)
            }}
          >
            <Icon size={11} strokeWidth={2} />
          </button>
        ))}
      >
        {block.title || '数据'}
      </BlockTitle>
      {kind === 'line'
        ? <LineChart key="line" data={data} unit={block.unit} color={color} />
        : kind === 'donut'
          ? <DonutChart key="donut" data={data} unit={block.unit} />
          : <BarChart key="bar" data={data} unit={block.unit} color={color} />}
    </div>
  )
}

/* ---------------- callout：引文式 ---------------- */

const CALLOUT_ICON: Record<string, LucideIcon> = {
  info: Info, success: Check, warn: AlertTriangle, danger: AlertTriangle
}

function CalloutBlock({ block }: { block: Block }): React.JSX.Element {
  const tone = block.tone === 'success' || block.tone === 'warn' || block.tone === 'danger' ? block.tone : 'info'
  const color = toneColor(tone)
  const Icon = CALLOUT_ICON[tone] || Info
  return (
    <aside
      data-block="callout"
      aria-label="提示"
      style={{
        display: 'flex', alignItems: 'flex-start', gap: 9,
        paddingInlineStart: 12,
        borderInlineStart: `2px solid ${color}`
      }}
    >
      <Icon size={13} strokeWidth={2.1} style={{ color, flex: 'none', marginTop: 3 }} />
      <div style={{ minWidth: 0 }}>
        {block.title ? <div style={{ fontSize: 12, fontWeight: 650, color: ink(1), marginBottom: 1 }}>{block.title}</div> : null}
        <div style={{ fontSize: 12, color: ink(1), lineHeight: 1.55 }}>
          <Inline text={block.text || ''} />
        </div>
      </div>
    </aside>
  )
}

/* ---------------- 分发 ---------------- */

/** 富块统一入口：基础块返回 null，由 AnswerBody 的原有分支处理。 */
export function RichBlock({ block }: { block: Block }): React.JSX.Element | null {
  if (block.t === 'cards' && block.cards?.length) return <CardsBlock block={block} />
  if (block.t === 'stats' && block.stats?.length) return <StatsBlock block={block} />
  if (block.t === 'table' && block.head?.length) return <TableBlock block={block} />
  if (block.t === 'compare' && block.left && block.right) return <CompareBlock block={block} />
  if (block.t === 'timeline' && block.timeline?.length) return <TimelineBlock block={block} />
  if (block.t === 'chart' && block.data?.length) return <ChartBlock block={block} />
  if (block.t === 'callout' && block.text) return <CalloutBlock block={block} />
  return null
}
