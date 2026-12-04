// 回答导出卡：把一条回答排成可发布的图片，长内容自动拆成多张连贯的图。
//
// 分页规则（按"块权重预算"而不是 DOM 测量：稳定、可预测，窗口缩放不会改变分页结果）：
//  · 长图：每页约 7 个权重；固定画布按各自预算（3:4 = 5、9:16 = 6.5、16:9 = 9、1:1 = 4.2）；
//  · 分页只发生在块边界，绝不把一段话切成两张图；
//  · 短内容只有一页；页脚显示 01 — 0N，续页标题降级为小字；
//  · 16:9 横版按权重把一页分成左右两栏（PPT / 杂志跨页感）。
// 视觉：
//  · 三套版式（杂志 / 终端 / 极简）× 四套配色（纸白 / 墨黑 / 极光 / 暮紫）；
//  · 杂志版刊头 + 期号 + 首字下沉；终端版网格 + 等宽刊头；页码用 01 — 0N；
//  · 内容复用回答富块渲染器（卡片、表格、图表、时间线随文字一起出图）；
//  · 配色通过覆盖 CSS 变量实现，导出卡与当前主题完全解耦。

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toPng } from 'html-to-image'
import { motion } from 'framer-motion'
import { Check, ChevronLeft, ChevronRight, Copy, Download, Loader2, X } from 'lucide-react'
import type { Block } from '../types'
import { AnswerProse, CodeBlock, ExportModeCtx, Inline, Markdown, VizCtx } from './Markdown'
import { RichBlock } from './AnswerBlocks'
import { answerBlocks, blocksToText, isRichBlock } from '../logic/chat'
import { island } from '../bridge'
import { Button, Chip } from '../ui/components'
import { overlayPop } from '../ui/motion'
import { accent, accentText, fill, hairline, ink, R, sem, surface, text } from '../ui/tokens'

export type ExportStyle = 'magazine' | 'terminal' | 'minimal'
export type ExportPalette = 'paper' | 'ink' | 'aurora' | 'dusk'
export type ExportFormat = 'auto' | 'portrait' | 'phone' | 'slide' | 'square'

const AUTO_WIDTHS = [540, 720, 900] as const

const FORMATS: Record<ExportFormat, { label: string; hint: string; width: number; height: number | null }> = {
  auto: { label: '长图', hint: '高度随内容，自动分页', width: 540, height: null },
  portrait: { label: '3:4', hint: '小红书竖版，按页拆分', width: 540, height: 720 },
  phone: { label: '9:16', hint: '手机全屏，按页拆分', width: 540, height: 960 },
  slide: { label: '16:9', hint: 'PPT / 横版，双栏', width: 960, height: 540 },
  square: { label: '1:1', hint: '方形图，按页拆分', width: 540, height: 540 }
}

/** 每页权重预算：一个普通段落约 1，一张卡片组约 3，一个图表约 2 */
const PAGE_BUDGET: Record<ExportFormat, number> = {
  auto: 8,
  portrait: 7,
  phone: 7.5,
  slide: 9.2,
  square: 5
}

/** 块权重：只用于分页，越接近真实版面高度越好；宁可略保守（页数多一点） */
function blockWeight(block: Block): number {
  if (block.t === 'p') return 1 + Math.min(2.5, (block.text?.length || 0) / 200)
  if (block.t === 'h') return 0.9
  if (block.t === 'ul') return 0.7 + Math.min(3, (block.items?.length || 0) * 0.4)
  if (block.t === 'code') return 1.4 + Math.min(3, (block.text?.split('\n').length || 0) * 0.12)
  if (block.t === 'cards') return 1 + Math.min(3, (block.cards?.length || 0) * 0.6)
  if (block.t === 'table') return 1.2 + Math.min(3.5, (block.rows?.length || 0) * 0.4)
  if (block.t === 'compare') return 1.8 + Math.min(1.5, (block.left?.items.length || 0) * 0.2)
  if (block.t === 'timeline') return 1 + Math.min(2.5, (block.timeline?.length || 0) * 0.45)
  if (block.t === 'stats') return 1 + Math.min(3, (block.stats?.length || 0) * 0.6)
  if (block.t === 'chart') return 1.9
  if (block.t === 'callout') return 0.8
  return 0.6
}

/** 配色：独立于应用主题，覆盖 tokens 消费的全部变量 */
const PALETTES: Record<ExportPalette, { label: string; bg: string; mode: 'light' | 'dark'; hue: number; panel: number }> = {
  paper: { label: '纸白', bg: '#f6f3ec', mode: 'light', hue: 32, panel: 0.975 },
  ink: { label: '墨黑', bg: '#15171a', mode: 'dark', hue: 215, panel: 0.16 },
  aurora: { label: '极光', bg: '#0a1917', mode: 'dark', hue: 168, panel: 0.17 },
  dusk: { label: '暮紫', bg: '#151222', mode: 'dark', hue: 285, panel: 0.19 }
}

/** 与 themes.ts 的 applyThemeTokens 同一套变量键，保证所有 tokens 在导出卡里正常解析 */
function paletteVars(palette: ExportPalette): Record<string, string> {
  const p = PALETTES[palette]
  const light = p.mode === 'light'
  const shift = (light ? 0.5 : 0.82) - 0.82
  return {
    '--th': String(p.hue),
    '--th2': String((p.hue + 26) % 360),
    '--ths': String((p.hue + 10) % 360),
    '--cs': light ? '0.62' : '0.85',
    '--css': '1',
    '--accent-c': light ? '0.13' : '0.15',
    '--accent2-c': light ? '0.1' : '0.13',
    '--surface-c': '0.01',
    '--pl': '1',
    '--panel-l': String(p.panel),
    '--panel-hi-l': String(Math.min(0.99, p.panel + 0.03)),
    '--panel-low-l': String(Math.max(0.04, p.panel - 0.05)),
    '--overlay-l': String(Math.min(0.99, p.panel + 0.05)),
    '--inset-l': String(Math.max(0.04, p.panel - (light ? 0.1 : 0.07))),
    '--ink-l': light ? '0.22' : '0.97',
    '--muted-ink-l': light ? '0.34' : '0.88',
    '--ink-2-a': light ? '0.8' : '0.64',
    '--ink-3-a': light ? '0.58' : '0.48',
    '--ink-4-a': light ? '0.4' : '0.34',
    '--fill-l': light ? '0.22' : '0.97',
    '--line-l': light ? '0.18' : '0.97',
    '--tint-hi-l': light ? '0.94' : '0.3',
    '--tint-low-l': light ? '0.86' : '0.2',
    '--hue-accent-l': String(light ? 0.44 : 0.84),
    '--solid-ink-l': '0.96',
    '--glass-a': '1',
    '--fill-k': '1',
    '--glass-blur': '0px',
    '--shadow-k': '0',
    '--accent-l-shift': shift.toFixed(2),
    '--accent1-l-shift': shift.toFixed(2),
    '--accent2-l-shift': shift.toFixed(2),
    '--gradient-angle': '135deg',
    '--accent-text-max-l': light ? '0.42' : '1',
    '--sem-text-max-l': light ? '0.42' : '1',
    '--on-primary-l': light ? '0.98' : '0.14',
    '--overlay-mask-l': light ? '0.16' : '0.04',
    '--ask-card': 'oklch(var(--fill-l) 0.008 var(--th) / 0.05)',
    '--ask-card-hover': 'oklch(var(--fill-l) 0.008 var(--th) / 0.075)'
  }
}

/** 导出卡里的 Markdown 围栏也要能画富块（本机 Agent 的 island:viz 才能随文字一起出图） */
const renderVizBlock = (block: Block): React.ReactNode => <RichBlock block={block} />

/** 导出卡正文里的基础块（与气泡同源，只是不渲染思考/执行步骤） */
function CardBlock({ block }: { block: Block }): React.JSX.Element | null {
  if (block.t === 'h') return <h2><Inline text={block.text || ''} /></h2>
  if (block.t === 'p') return <Markdown text={block.text || ''} />
  if (block.t === 'ul') return <ul>{block.items?.map((item, i) => <li key={i}><Inline text={item} /></li>)}</ul>
  if (block.t === 'code') return <CodeBlock code={block.text || ''} />
  if (block.t === 'note') return <RichBlock block={{ t: 'callout', tone: 'info', text: block.text || '' }} />
  if (isRichBlock(block.t)) return <RichBlock block={block} />
  return null
}

/** 导出前把超长块切成多块：块级分页无法切块内部，超长单块会被缩放/裁切 */
function splitOversized(blocks: Block[]): Block[] {
  const out: Block[] = []
  for (const block of blocks) {
    if (block.t === 'p' && (block.text || '').length > 700) {
      const paras = (block.text || '').split(/\n{2,}/).flatMap((para) => {
        if (para.length <= 650) return [para]
        const sentences = para.split(/(?<=[。！？；.!?;])\s*/)
        const chunks: string[] = []
        let current = ''
        for (const sentence of sentences) {
          if (current && current.length + sentence.length > 650) { chunks.push(current); current = '' }
          current += sentence
        }
        if (current) chunks.push(current)
        return chunks
      })
      for (const para of paras) if (para.trim()) out.push({ t: 'p', text: para })
      continue
    }
    if (block.t === 'code') {
      // 按"折行后的视觉行"切：长行在窄卡里会折成多行，只数物理行会严重低估高度；
      // 单行超长（base64/压缩 JSON）先按 160 字符硬折，否则整块会被 scale 下限裁掉
      const rawLines = (block.text || '').split('\n')
      const lines = rawLines.flatMap((line) => line.length <= 160 ? [line] : Array.from({ length: Math.ceil(line.length / 160) }, (_, i) => line.slice(i * 160, i * 160 + 160)))
      const visual = lines.reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 60)), 0)
      if (visual <= 16) { out.push(block); continue }
      const chunks: string[] = []
      let current: string[] = []
      let used = 0
      for (const line of lines) {
        const cost = Math.max(1, Math.ceil(line.length / 60))
        if (current.length && used + cost > 16) { chunks.push(current.join('\n')); current = []; used = 0 }
        current.push(line)
        used += cost
      }
      if (current.length) chunks.push(current.join('\n'))
      for (const text of chunks) out.push({ t: 'code', text })
      continue
    }
    if (block.t === 'table' && (block.rows?.length || 0) > 12) {
      const rows = block.rows || []
      for (let i = 0; i < rows.length; i += 12) out.push({ ...block, rows: rows.slice(i, i + 12) })
      continue
    }
    if (block.t === 'timeline' && (block.timeline?.length || 0) > 8) {
      const items = block.timeline || []
      for (let i = 0; i < items.length; i += 8) out.push({ ...block, timeline: items.slice(i, i + 8) })
      continue
    }
    if (block.t === 'cards' && (block.cards?.length || 0) > 3) {
      const cards = block.cards || []
      for (let i = 0; i < cards.length; i += 3) out.push({ ...block, cards: cards.slice(i, i + 3) })
      continue
    }
    if (block.t === 'ul' && (block.items?.length || 0) > 8) {
      const items = block.items || []
      for (let i = 0; i < items.length; i += 8) out.push({ ...block, items: items.slice(i, i + 8) })
      continue
    }
    if (block.t === 'compare' && ((block.left?.items.length || 0) > 6 || (block.right?.items.length || 0) > 6)) {
      const left = block.left?.items || []
      const right = block.right?.items || []
      const n = Math.max(left.length, right.length)
      for (let i = 0; i < n; i += 6) {
        out.push({ ...block, left: { ...block.left, title: block.left?.title || '左侧', items: left.slice(i, i + 6) }, right: { ...block.right, title: block.right?.title || '右侧', items: right.slice(i, i + 6) } })
      }
      continue
    }
    if (block.t === 'callout' && (block.text || '').length > 600) {
      const text = block.text || ''
      for (let i = 0; i < text.length; i += 560) out.push({ ...block, text: text.slice(i, i + 560) })
      continue
    }
    out.push(block)
  }
  return out
}

const imageSize = (dataUrl: string): Promise<{ width: number; height: number }> => new Promise((resolve) => {
  const image = new Image()
  image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight })
  image.onerror = () => resolve({ width: 0, height: 0 })
  image.src = dataUrl
})

const paddingOf = (style: ExportStyle): string =>
  style === 'terminal' ? '30px 32px 26px' : style === 'magazine' ? '40px 42px 30px' : '44px 40px 32px'

/** 一页的内容与逐块权重（权重用于横版左右分栏） */
type ExportPage = { blocks: Block[]; weights: number[] }

/** 横版：按权重把一页分成左右两栏（贪心靠近对半分，栏内不切断块） */
function splitTwoColumns(page: ExportPage): [Block[], Block[]] {
  const total = page.weights.reduce((sum, value) => sum + value, 0)
  const target = total / 2
  let acc = 0
  let split = page.blocks.length
  for (let i = 0; i < page.blocks.length; i++) {
    acc += page.weights[i] || 0
    if (acc >= target && i < page.blocks.length - 1) { split = i + 1; break }
  }
  return [page.blocks.slice(0, split), page.blocks.slice(split)]
}

/** 单页卡片：独立测量正文是否需要等比缩放（单块超长时兜底） */
function PageCard({ page, pageIndex, pageCount, title, style, palette, format, autoWidth, nodeRef }: {
  page: ExportPage
  pageIndex: number
  pageCount: number
  title: string
  style: ExportStyle
  palette: ExportPalette
  format: ExportFormat
  autoWidth: number
  nodeRef?: (node: HTMLDivElement | null) => void
}): React.JSX.Element {
  const p = PALETTES[palette]
  const vars = paletteVars(palette) as React.CSSProperties
  const date = new Date().toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
  const magazine = style === 'magazine'
  const terminal = style === 'terminal'
  const accentTop = accentText(0.9)
  const frame = FORMATS[format]
  const width = format === 'auto' ? autoWidth : frame.width
  const wrapRef = useRef<HTMLDivElement>(null)
  const headerRef = useRef<HTMLDivElement>(null)
  const bodyFrame = useRef<HTMLDivElement>(null)
  const bodyInner = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(1)
  const first = pageIndex === 0
  const columns = format === 'slide' ? splitTwoColumns(page) : null

  useLayoutEffect(() => {
    const wrap = wrapRef.current
    const header = headerRef.current
    const body = bodyInner.current
    if (!wrap || !header || !body) return
    const room = wrap.clientHeight - header.offsetHeight
    const need = body.offsetHeight
    setScale(need > room + 2 && room > 0 ? Math.max(0.3, room / need) : 1)
  }, [page, style, palette, width, format])

  return (
    <div
      ref={nodeRef}
      data-export-card
      className={`export-card export-${style}${first ? ' export-first' : ''}`}
      style={{
        ...vars,
        width,
        height: frame.height || undefined,
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        background: p.bg,
        color: ink(1),
        padding: paddingOf(style),
        fontFamily: 'var(--font, "Segoe UI", "Microsoft YaHei", sans-serif)',
        position: 'relative',
        overflow: 'hidden',
        backgroundImage: `radial-gradient(90% 55% at 100% 0%, ${accent(0.8, 0.14)}, transparent 60%)`,
        ...(terminal
          ? {
              border: `1px solid ${hairline(0.14)}`,
              backgroundImage: `linear-gradient(${hairline(0.035)} 1px, transparent 1px), linear-gradient(90deg, ${hairline(0.035)} 1px, transparent 1px)`,
              backgroundSize: '24px 24px',
              backgroundPosition: '0 0'
            }
          : {})
      }}
    >
      <div ref={wrapRef} style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', justifyContent: 'flex-start', overflow: 'hidden' }}>
      <div ref={headerRef} style={{ flex: 'none' }}>
        {terminal ? (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
            <span style={{ ...text.mono(10), color: accentText(0.86), letterSpacing: '0.04em' }}>● agentic-island / ask</span>
            <span style={{ ...text.mono(9), color: ink(3) }}>{date}{pageCount > 1 ? ` · ${pageIndex + 1}/${pageCount}` : ''}</span>
          </div>
        ) : (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', paddingBottom: 9, borderBottom: `0.5px solid ${hairline(0.16)}` }}>
            <span style={{ display: 'inline-flex', alignItems: 'baseline', gap: 8 }}>
              <span style={{ fontSize: 9.5, fontWeight: 700, letterSpacing: '0.18em', color: accentTop }}>AGENTIC ISLAND</span>
              <span style={{ fontSize: 8.5, color: ink(4), letterSpacing: '0.1em' }}>问答卡片</span>
            </span>
            <span style={{ fontSize: 9, color: ink(3), letterSpacing: '0.08em', fontVariantNumeric: 'tabular-nums' }}>NO. {date.slice(5).replace(/[\/-]/g, '')} · {date}</span>
          </div>
        )}
        {title ? (
          <h1
            style={{
              fontSize: first ? (terminal ? 19 : magazine ? 25 : 27) : 14,
              lineHeight: first ? (terminal ? 1.45 : 1.32) : 1.4,
              letterSpacing: first ? '-0.022em' : '-0.01em',
              fontWeight: first ? (terminal ? 600 : 750) : 600,
              fontFamily: terminal ? "'Cascadia Code', Consolas, monospace" : 'inherit',
              margin: first ? (terminal ? '4px 0 20px' : '24px 0 18px') : '16px 0 14px',
              color: first ? ink(1) : ink(2),
              textWrap: 'pretty'
            }}
          >
            {terminal && first ? <span style={{ color: accentTop }}>$ </span> : null}
            {first ? title : `${title}（续）`}
          </h1>
        ) : <div style={{ height: magazine ? 18 : 12 }} />}
      </div>

      <div ref={bodyFrame} style={{ flex: 'none', minHeight: 0 }}>
        <div ref={bodyInner} style={{ transform: scale === 1 ? undefined : `scale(${scale})`, transformOrigin: 'top center' }}>
          <ExportModeCtx.Provider value>
            <VizCtx.Provider value={renderVizBlock}>
              {columns && columns[1].length ? (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 34, alignItems: 'start' }}>
                  <AnswerProse>
                    {columns[0].map((block, i) => <CardBlock key={`${format}:${pageIndex}:${i}`} block={block} />)}
                  </AnswerProse>
                  <AnswerProse>
                    {columns[1].map((block, i) => <CardBlock key={`${format}:${pageIndex}:r${i}`} block={block} />)}
                  </AnswerProse>
                </div>
              ) : (
                <AnswerProse>
                  {page.blocks.map((block, i) => <CardBlock key={`${format}:${pageIndex}:${i}`} block={block} />)}
                </AnswerProse>
              )}
            </VizCtx.Provider>
          </ExportModeCtx.Provider>
        </div>
      </div>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 22, paddingTop: 9, borderTop: `0.5px solid ${hairline(0.12)}`, flex: 'none' }}>
        <span style={{ fontSize: 9, fontWeight: 650, letterSpacing: '0.14em', color: ink(3) }}>AGENTIC-ISLAND</span>
        <span style={{ display: 'inline-flex', alignItems: 'baseline', gap: 6, color: ink(4), letterSpacing: '0.06em' }}>
          <span style={{ fontSize: 9 }}>{pageCount > 1 ? `${String(pageIndex + 1).padStart(2, '0')} — ${String(pageCount).padStart(2, '0')}` : '灵动岛 · 回答导出'}</span>
          {pageCount > 1 ? <span style={{ fontSize: 8 }}>灵动岛</span> : null}
        </span>
      </div>
    </div>
  )
}

/** 按内容量推荐画布：短回答方图、中等竖版、长回答长图 */
function recommendFormat(blocks: Block[]): ExportFormat {
  const count = blocks.filter((b) => b.t !== 'think' && b.t !== 'steps').length
  const rich = blocks.filter((b) => isRichBlock(b.t)).length
  if (count <= 3 && rich <= 1) return 'square'
  if (count <= 7) return 'portrait'
  return 'auto'
}

/** 导出工坊：预览 + 版式/配色/画布 + 导出 PNG / 复制文案 */
export function ExportCardStudio({ blocks, title, onClose }: { blocks: Block[]; title: string; onClose: () => void }): React.JSX.Element {
  const [style, setStyle] = useState<ExportStyle>('magazine')
  const [palette, setPalette] = useState<ExportPalette>('paper')
  const [format, setFormat] = useState<ExportFormat>(() => recommendFormat(blocks))
  const [autoWidth, setAutoWidth] = useState<number>(540)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [pageIdx, setPageIdx] = useState(0)
  const [cardHeight, setCardHeight] = useState(720)
  const pageRefs = useRef<(HTMLDivElement | null)[]>([])
  const previewRef = useRef<HTMLDivElement>(null)
  // 导出前先解包旧存档（单 p 内嵌协议 JSON），再把超长块切成多块，避免缩放裁切
  const body = useMemo(() => splitOversized(answerBlocks(blocks).filter((b) => b.t !== 'think' && b.t !== 'steps')), [blocks])
  const width = format === 'auto' ? autoWidth : FORMATS[format].width
  const suggested = recommendFormat(blocks)
  const previewScale = Math.min(0.5, 400 / width)

  // 按块权重分页：只切在块边界，短内容自然只有一页
  const pages = useMemo(() => {
    const budget = PAGE_BUDGET[format]
    const result: ExportPage[] = []
    let current: Block[] = []
    let currentWeights: number[] = []
    let used = 0
    body.forEach((block) => {
      const weight = blockWeight(block)
      if (current.length && used + weight > budget) {
        result.push({ blocks: current, weights: currentWeights })
        current = []
        currentWeights = []
        used = 0
      }
      current.push(block)
      currentWeights.push(weight)
      used += weight
    })
    if (current.length) result.push({ blocks: current, weights: currentWeights })
    return result.length ? result : [{ blocks: body, weights: body.map(blockWeight) }]
  }, [body, format])

  useEffect(() => { setPageIdx((value) => Math.min(value, pages.length - 1)) }, [pages.length])

  useEffect(() => {
    const el = previewRef.current
    if (!el) return
    const measure = (): void => setCardHeight(el.offsetHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [pages, pageIdx, style, palette, format, autoWidth])

  const exportPng = async (): Promise<void> => {
    if (busy || !body.length) return
    setBusy(true)
    setError('')
    try {
      const stamp = new Date().toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).replace(/[\/\s:]/g, '')
      const name = `AgenticIsland_问答_${stamp}`
      // 等字体与入场动画/数字计数走完，避免截到半透明或未画完的折线
      try { await document.fonts?.ready } catch { /* 字体接口不可用则只等定时 */ }
      await new Promise((resolve) => setTimeout(resolve, 700))
      const pngs: string[] = []
      // 先快照节点：导出期间若重排页数，索引会错位/拿到 null
      const nodes = pages.map((_, i) => pageRefs.current[i])
      let shrunk = false
      for (let i = 0; i < pages.length; i++) {
        const node = nodes[i]
        if (!node) throw new Error(`第 ${i + 1} 页未渲染`)
        // 动态倍率：html-to-image 在任一边超过 16384 时会静默压小画布
        const ratio = Math.max(0.5, Math.min(2, 16000 / Math.max(1, node.offsetHeight)))
        const expectedWidth = Math.round(node.offsetWidth * ratio)
        const dataUrl = await toPng(node, {
          pixelRatio: ratio,
          cacheBust: true,
          backgroundColor: PALETTES[palette].bg,
          width: node.offsetWidth,
          height: node.offsetHeight,
          style: { transform: 'none', margin: '0' }
        })
        const actual = await imageSize(dataUrl)
        if (actual.width > 0 && actual.width < expectedWidth * 0.98) shrunk = true
        pngs.push(dataUrl)
      }
      if (pngs.length === 1) {
        const result = await island.saveImage(pngs[0], name)
        if (result.ok) {
          setDone(true)
          if (shrunk) setNotice('内容超过图片尺寸上限，已自动缩小输出')
          setTimeout(() => setDone(false), 1800)
        } else if (!result.canceled) {
          setError(result.error || '导出失败')
        }
      } else {
        const results = []
        for (let i = 0; i < pngs.length; i++) {
          results.push(await island.saveImageQuick(pngs[i], `${name}_${i + 1}`, 'png'))
        }
        const failedIndex = results.findIndex((item) => !item.ok)
        if (failedIndex >= 0) {
          setError(`已保存 ${failedIndex}/${pngs.length} 张，第 ${failedIndex + 1} 张失败：${results[failedIndex].error || '未知错误'}`)
        } else {
          setDone(true)
          setNotice(shrunk ? '内容超过图片尺寸上限，已自动缩小输出' : '')
          setTimeout(() => setDone(false), 1800)
        }
      }
    } catch (err) {
      setError(`导出失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(false)
    }
  }

  const copyText = (): void => {
    const bodyText = blocksToText(blocks)
    void navigator.clipboard?.writeText(title ? `${title}\n\n${bodyText}` : bodyText).then(() => {
      setDone(true)
      setTimeout(() => setDone(false), 1500)
    })
  }

  return (
    <div onClick={() => { if (!busy) onClose() }} style={{ position: 'fixed', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 18, background: 'rgba(0,0,0,.5)' }}>
      <motion.div
        data-export-studio
        variants={overlayPop}
        initial="initial"
        animate="animate"
        onClick={(event) => event.stopPropagation()}
        style={{ width: 700, maxWidth: '96vw', maxHeight: '92vh', display: 'flex', flexDirection: 'column', ...surface.overlay(), borderRadius: R.overlay, overflow: 'hidden' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 14px', borderBottom: `0.5px solid ${hairline(0.1)}` }}>
          <Download size={14} strokeWidth={2} style={{ color: accentText() }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ ...text.subtitle(), fontSize: 13 }}>导出回答卡片</div>
            <div style={{ ...text.faint(), fontSize: 9.5 }}>
              高清图片 · 文字与配图一起导出 · {pages.length > 1 ? `长内容自动拆成 ${pages.length} 张` : '单张'}
            </div>
          </div>
          <button onClick={() => { if (!busy) onClose() }} className="hv" title={busy ? '导出中，完成后再关闭' : '关闭'} disabled={busy} style={{ width: 26, height: 26, border: 'none', borderRadius: R.sm, background: 'transparent', color: ink(3), cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.45 : 1, display: 'grid', placeItems: 'center' }}>
            <X size={14} />
          </button>
        </div>

        <div style={{ display: 'flex', gap: 10, padding: 12, minHeight: 0, flex: 1 }}>
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="ai-scroll" style={{ flex: 1, minHeight: 0, overflow: 'auto', background: fill(1), borderRadius: R.md, padding: 8, display: 'flex', justifyContent: 'center' }}>
              <div style={{ width: width * previewScale, height: cardHeight * previewScale, flex: 'none' }}>
                <div style={{ transform: `scale(${previewScale})`, transformOrigin: 'top left' }}>
                  <PageCard
                    page={pages[pageIdx] || { blocks: body, weights: body.map(blockWeight) }}
                    pageIndex={pageIdx}
                    pageCount={pages.length}
                    title={title}
                    style={style}
                    palette={palette}
                    format={format}
                    autoWidth={autoWidth}
                    nodeRef={(node) => { previewRef.current = node }}
                  />
                </div>
              </div>
            </div>
            {pages.length > 1 ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                <Chip icon={ChevronLeft} onClick={() => setPageIdx((value) => Math.max(0, value - 1))} style={{ fontSize: 10 }}>上一页</Chip>
                <span style={{ fontSize: 10, color: ink(2), fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{pageIdx + 1} / {pages.length}</span>
                <Chip icon={ChevronRight} onClick={() => setPageIdx((value) => Math.min(pages.length - 1, value + 1))} style={{ fontSize: 10 }}>下一页</Chip>
              </div>
            ) : null}
          </div>

          <div style={{ width: 194, flex: 'none', display: 'flex', flexDirection: 'column', gap: 10, overflowY: 'auto' }}>
            <div>
              <div style={{ ...text.overline(), fontSize: 9, marginBottom: 5 }}>版式</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {([{ key: 'magazine', label: '杂志' }, { key: 'terminal', label: '终端' }, { key: 'minimal', label: '极简' }] as const).map((item) => (
                  <Chip key={item.key} active={style === item.key} onClick={() => { if (!busy) setStyle(item.key) }} style={{ fontSize: 10 }}>{item.label}</Chip>
                ))}
              </div>
            </div>
            <div>
              <div style={{ ...text.overline(), fontSize: 9, marginBottom: 5 }}>配色</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {(Object.keys(PALETTES) as ExportPalette[]).map((key) => (
                  <Chip key={key} active={palette === key} onClick={() => { if (!busy) setPalette(key) }} style={{ fontSize: 10 }}>{PALETTES[key].label}</Chip>
                ))}
              </div>
            </div>
            <div>
              <div style={{ ...text.overline(), fontSize: 9, marginBottom: 5 }}>画布</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {(Object.keys(FORMATS) as ExportFormat[]).map((key) => (
                  <Chip key={key} active={format === key} onClick={() => { if (!busy) { setFormat(key); setPageIdx(0) } }} title={FORMATS[key].hint} style={{ fontSize: 10 }}>
                    {FORMATS[key].label}{key === suggested ? ' ★' : ''}
                  </Chip>
                ))}
              </div>
              {format === 'auto' ? (
                <div style={{ display: 'flex', gap: 4, marginTop: 5 }}>
                  {AUTO_WIDTHS.map((w) => (
                    <Chip key={w} active={autoWidth === w} onClick={() => { if (!busy) setAutoWidth(w) }} style={{ fontSize: 10 }}>{w}</Chip>
                  ))}
                </div>
              ) : null}
            </div>
            <div style={{ ...text.faint(), fontSize: 9, lineHeight: 1.5 }}>
              {pages.length > 1
                ? `按内容自动分页：共 ${pages.length} 张，导出后按顺序保存。`
                : '短内容只出一张；长内容会按块边界自动拆分。固定画布会等比缩放正文。'}
            </div>
            <span style={{ flex: 1 }} />
            <Button variant="ghost" sm icon={Copy} onClick={copyText} style={{ justifyContent: 'flex-start' }}>{done ? '已复制' : '复制文案'}</Button>
            <Button variant="primary" sm icon={busy ? Loader2 : done ? Check : Download} onClick={() => void exportPng()} disabled={busy || !body.length} style={{ justifyContent: 'flex-start' }}>
              {busy ? '正在渲染…' : !body.length ? '没有可导出的正文' : pages.length > 1 ? `导出 ${pages.length} 张 PNG` : '导出 PNG'}
            </Button>
            {error ? <div style={{ fontSize: 9.5, color: sem.danger, lineHeight: 1.4 }}>{error}</div> : null}
            {notice ? <div style={{ fontSize: 9.5, color: ink(3), lineHeight: 1.4 }}>{notice}</div> : null}
          </div>
        </div>
      </motion.div>

      {/* 隐藏的导出层：渲染全部分页，导出时逐页截图 */}
      <div aria-hidden style={{ position: 'fixed', left: -99999, top: 0, pointerEvents: 'none' }}>
        {pages.map((page, i) => (
          <PageCard
            key={i}
            page={page}
            pageIndex={i}
            pageCount={pages.length}
            title={title}
            style={style}
            palette={palette}
            format={format}
            autoWidth={autoWidth}
            nodeRef={(node) => { pageRefs.current[i] = node }}
          />
        ))}
      </div>
    </div>
  )
}
