// 知识卡片工坊：把一篇文章排成「封面 + 要点页 + 结尾页」的竖版组图（1080×1440，3:4）。
//
// 视觉红线（对标 BLCaptain / 视觉导演的结论）：是杂志不是网页——留白 ≥40%、标题反差足；
// 反 AI 感——不用紫蓝渐变、不堆 emoji、不用纯白纯黑；单一强调色约 5%；每页只承担一个任务；
// 相邻页不落同一版式靠 body/quote 的有无与编号节奏实现。配色与字体走四套验证过的版式语言，
// 内置子集字体保证任何机器都有真粗体衬线/黑体。
// 机器门禁：文字越界 / 内部溢出 / 页脚碰撞 / 底部留白塌陷（>14%）逐页检测，有问题如实报出。

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toPng } from 'html-to-image'
import { motion } from 'framer-motion'
import { Check, Copy, Download, FolderOpen, Loader2, Sparkles, Wand2, X } from 'lucide-react'
import { CARD_THEMES, demoCardScript, parseCardScript, buildCardPrompt, paginateFull, type CardPage, type CardScript, type CardTheme, type FullPage, type FullScript } from '../logic/cardScript.ts'
import { parseInline, type DocBlock, type InlineToken } from '../logic/docModel.ts'
import { parseDoc, proseOf, blockText } from '../logic/docModel.ts'
import { island } from '../bridge'
import { Button, Chip, Segmented } from '../ui/components'
import { overlayPop } from '../ui/motion'
import { accentText, fill, FS, gradient, hairline, ink, R, sem, surface, text } from '../ui/tokens'

export interface CardStudioProps {
  open: boolean
  /** 导出/生成中为 true：父层 Esc 不得卸载本面板（否则异步结果无人接收） */
  onBlockingChange?: (blocking: boolean) => void
  title: string
  md: string
  onAI: (system: string, user: string) => Promise<{ ok: boolean; text?: string; error?: string; truncated?: boolean }>
  llmReady: boolean
  onClose: () => void
}

const W = 1080
const H = 1440

const ROMAN: Array<[number, string]> = [[10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']]
const toRoman = (n: number): string => { let v = n; let out = ''; for (const [k, s2] of ROMAN) { while (v >= k) { out += s2; v -= k } } return out }

const fontOf = (t: CardTheme): string =>
  t.serif
    ? "'NotoSerifSC','Source Han Serif SC','STSong','SimSun',serif"
    : "'NotoSansSC','Source Han Sans SC','Microsoft YaHei',sans-serif"

/** 页脚：页码 + 品牌 */
function Footer({ t, n, total }: { t: CardTheme; n: number; total: number }): React.JSX.Element {
  return (
    <div data-card-footer style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', borderTop: `1px solid ${t.rule}`, paddingTop: 18, flex: 'none' }}>
      <span style={{ fontSize: 30, fontWeight: 800, fontVariantNumeric: 'tabular-nums', color: t.accent, letterSpacing: 1 }}>{String(n).padStart(2, '0')} / {String(total).padStart(2, '0')}</span>
      <span style={{ fontSize: 26, letterSpacing: 2, color: t.sub, fontWeight: 600 }}>AGENTIC ISLAND</span>
    </div>
  )
}

/** 单页画布：四套版式语言共用骨架（眉标 / 标题块 / 正文 / 金句 / 页脚），气质随主题换 */
function PageArt({ page, theme, script, n, total, nodeRef }: {
  page: CardPage
  theme: CardTheme
  script: CardScript
  n: number
  total: number
  nodeRef?: (node: HTMLDivElement | null) => void
}): React.JSX.Element {
  const cover = page.k === 'cover'
  const end = page.k === 'end'
  const t = theme
  const padX = t.padX
  const padY = t.padY
  const ghost = !cover && !end ? String(n).padStart(2, '0') : ''
  return (
    <div ref={nodeRef} style={{
      width: W, height: H, boxSizing: 'border-box', overflow: 'hidden', position: 'relative',
      background: t.bg, color: t.ink, fontFamily: fontOf(t), padding: `${padY}px ${padX}px`,
      display: 'flex', flexDirection: 'column'
    }}>
      {/* 眉标 */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flex: 'none', gap: 18 }}>
        <span style={{ fontSize: 28, letterSpacing: 4, fontWeight: 700, color: t.accent, flex: 'none', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '78%' }}>{script.series}</span>
        <span style={{ fontSize: 22, letterSpacing: 3, color: t.sub, fontWeight: 600, flex: 'none', whiteSpace: 'nowrap' }}>{cover ? '精读笔记' : end ? 'END' : `${ghost}`}</span>
      </div>
      <div style={{ height: 2, background: t.rule, margin: '22px 0 0', flex: 'none' }} />
      {/* 巨大幽灵编号（要点页） */}
      {ghost && (
        <div aria-hidden style={{ position: 'absolute', right: t.padX, top: t.padY + 70, fontSize: t.numeral === 'roman' ? 220 : 300, lineHeight: 0.78, fontWeight: 900, color: t.ink, opacity: 0.05, letterSpacing: '-0.04em', zIndex: 0, pointerEvents: 'none', fontFamily: t.numeral === 'han' ? fontOf({ ...t, serif: true }) : undefined }}>{t.numeral === 'han' ? ['零','一','二','三','四','五','六','七','八','九'][Math.min(9, n)] : t.numeral === 'roman' ? toRoman(n) : ghost}</div>
      )}
      {/* 标题块 */}
      <h1 style={{
        // 杂志比例：标题 ≈ 正文 2.2–2.8×；按标题字数分档（≤12/18/>18），长标题不硬撑
        fontSize: cover ? ([...page.title].length <= 8 ? 108 : [...page.title].length <= 12 ? 94 : [...page.title].length <= 18 ? 84 : 74) : end ? 64 : ([...page.title].length <= 16 ? 68 : 60),
        lineHeight: cover ? 1.14 : 1.2, fontWeight: 900, letterSpacing: '-0.025em', margin: cover ? '92px 0 0' : '30px 0 0',
        color: t.ink, flex: 'none', textWrap: 'balance', position: 'relative', zIndex: 1
      }}>{page.title}</h1>
      {page.sub && (
        <p style={{ fontSize: 28, lineHeight: 1.66, color: t.sub, margin: '20px 0 0', flex: 'none' }}>{page.sub}</p>
      )}
      {/* 标题下的短色条：与全文卡片同一套视觉语言 */}
      <div style={{ width: 52, height: 4, background: t.accent, margin: cover ? '34px 0 0' : '22px 0 0', flex: 'none' }} />
      {/* 正文要点 */}
      {!!page.body?.length && (
        <div style={{ marginTop: end ? 40 : 44, display: 'flex', flexDirection: 'column', gap: 28, flex: cover ? 'none' : 1, justifyContent: 'flex-start' }}>
          {page.body.map((item, i) => (
            <div key={i} style={{ display: 'flex', gap: 16, alignItems: 'flex-start' }}>
              <span style={{ flex: 'none', width: 44, fontSize: 26, fontWeight: 800, color: t.accent, fontVariantNumeric: 'tabular-nums', lineHeight: 1.5 }}>{String(i + 1).padStart(2, '0')}</span>
              <span style={{ fontSize: 30, lineHeight: 1.6, letterSpacing: '0.3px', color: t.ink }}>{item}</span>
            </div>
          ))}
        </div>
      )}
      {/* 金句（贴在页脚上方） */}
      {page.quote && (
        <div style={{ marginTop: 'auto', flex: 'none', borderLeft: `4px solid ${t.accent}`, paddingLeft: 22, paddingTop: 4, paddingBottom: 4, marginBottom: 34 }}>
          <div style={{ fontSize: 46, lineHeight: 1, color: t.accent, fontWeight: 700, marginBottom: 2 }}>“</div>
          <div style={{ fontSize: 27, lineHeight: 1.55, color: t.ink, fontWeight: 700 }}>{page.quote}</div>
        </div>
      )}
      {/* 没有金句时用弹性空隙把页脚压到底部 */}
      {!page.quote && <div data-spacer aria-hidden style={{ marginTop: 'auto', flex: 1 }} />}
      <Footer t={t} n={n} total={total} />
    </div>
  )
}

/* ---------------- 全文模式页 ---------------- */

/** 一页完整原文：眉标 / 章节标题 / 段落·列表·引用·代码 / 页码页脚（字号按 1080 画布定，手机上看清） */
function ContentArt({ page, theme, series, n, total, nodeRef }: {
  page: FullPage
  theme: CardTheme
  series: string
  n: number
  total: number
  nodeRef?: (node: HTMLDivElement | null) => void
}): React.JSX.Element {
  const t = theme
  const padX = t.padX
  const padY = t.padY
  // 内容溢出时等比缩放（下限 0.78）：宁可字小一点，也绝不丢原文
  const contentBoxRef = useRef<HTMLDivElement>(null)
  const contentInnerRef = useRef<HTMLDivElement>(null)
  const [fit, setFit] = useState(1)
  useLayoutEffect(() => {
    const box = contentBoxRef.current
    const inner = contentInnerRef.current
    if (!box || !inner) return
    const measure = (): void => {
      const room = box.clientHeight
      const need = inner.scrollHeight
      setFit(room > 0 && need > room + 2 ? Math.max(0.9, room / need) : 1)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(inner)
    return () => ro.disconnect()
  }, [page, theme])
  const fs = t.serif ? 30 : 29

  // 封面：只在第一页
  if (n === 1) {
    return (
      <div ref={nodeRef} style={{ width: W, height: H, boxSizing: 'border-box', overflow: 'hidden', position: 'relative', background: t.bg, color: t.ink, fontFamily: fontOf(t), padding: `${padY}px ${padX}px`, display: 'flex', flexDirection: 'column' }}>
        <span style={{ fontSize: 28, letterSpacing: 4, fontWeight: 700, color: t.accent, flex: 'none' }}>{series}</span>
        <div style={{ height: 2, background: t.rule, margin: '22px 0 0', flex: 'none' }} />
        <h1 style={{ fontSize: t.serif ? 92 : 82, lineHeight: 1.2, fontWeight: 900, letterSpacing: '-0.02em', margin: '100px 0 0', color: t.ink, flex: 'none', textWrap: 'balance' }}>{page.title}</h1>
        <div style={{ width: 64, height: 5, background: t.accent, margin: '38px 0 0', flex: 'none' }} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 18, margin: '34px 0 0', flex: 'none' }}>
          <span style={{ fontSize: 26, lineHeight: 1.6, color: t.sub, letterSpacing: 1 }}>共 {total} 页 · 完整原文</span>
          <span style={{ fontSize: 24, letterSpacing: 2, color: t.accent, border: `1px solid ${t.accent}`, borderRadius: 999, padding: '8px 18px', fontWeight: 600 }}>收藏 · 重读</span>
        </div>
        <div style={{ marginTop: 'auto', flex: 'none' }}><Footer t={t} n={n} total={total} /></div>
      </div>
    )
  }

  // 结尾页：不是封面且是最后一页
  if (n === total) {
    return (
      <div ref={nodeRef} style={{ width: W, height: H, boxSizing: 'border-box', overflow: 'hidden', position: 'relative', background: t.bg, color: t.ink, fontFamily: fontOf(t), padding: `${padY}px ${padX}px`, display: 'flex', flexDirection: 'column' }}>
        <span style={{ fontSize: 28, letterSpacing: 4, fontWeight: 700, color: t.accent, flex: 'none' }}>{series}</span>
        <div style={{ height: 2, background: t.rule, margin: '22px 0 0', flex: 'none' }} />
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
          <div style={{ width: 56, height: 5, background: t.accent }} />
          <h2 style={{ fontSize: t.serif ? 72 : 64, lineHeight: 1.24, fontWeight: 900, letterSpacing: '-0.015em', margin: '34px 0 0', color: t.ink }}>{page.title || '读完了'}</h2>
          <div style={{ display: 'flex', gap: 14, margin: '36px 0 0' }}>
            <span style={{ fontSize: 26, letterSpacing: 1, color: t.ink, background: t.soft, border: `1px solid ${t.rule}`, borderRadius: 999, padding: '14px 26px', fontWeight: 600 }}>收藏 · 不迷路</span>
            <span style={{ fontSize: 26, letterSpacing: 1, color: t.accent, border: `1px solid ${t.accent}`, borderRadius: 999, padding: '14px 26px', fontWeight: 600 }}>转发给同频的人</span>
          </div>
          <div style={{ fontSize: 24, letterSpacing: 2, color: t.sub, margin: '26px 0 0' }}>本篇 {total} 页 · {series}</div>
          <div style={{ fontSize: 22, letterSpacing: 3, color: t.sub, margin: '14px 0 0' }}>AGENTIC ISLAND · 每周一篇长文精读</div>
        </div>
        <Footer t={t} n={n} total={total} />
      </div>
    )
  }

  // 内容页
  return (
    <div ref={nodeRef} style={{ width: W, height: H, boxSizing: 'border-box', overflow: 'hidden', position: 'relative', background: t.bg, color: t.ink, fontFamily: fontOf(t), padding: `${padY}px ${padX}px`, display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flex: 'none', gap: 16 }}>
        <span style={{ fontSize: 26, letterSpacing: 4, fontWeight: 700, color: t.accent, flex: 'none', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '76%' }}>{series}</span>
        <span style={{ fontSize: 22, letterSpacing: 3, color: t.sub, fontWeight: 600, flex: 'none', whiteSpace: 'nowrap' }}>{t.id === 'paper' ? 'READING' : t.id === 'signal' ? 'BRIEF' : t.id === 'ink' ? 'NOTE' : 'ESSAY'}</span>
      </div>
      {t.ornament === 'ticks' && (
        <div aria-hidden style={{ position: 'absolute', right: padX, top: padY + 6, display: 'flex', gap: 6 }}>
          {[0, 1, 2].map((i) => <span key={i} style={{ width: 2, height: 14, background: t.accent, opacity: 0.9 }} />)}
        </div>
      )}
      {t.ornament === 'frame' && (
        <div aria-hidden style={{ position: 'absolute', left: 40, top: 40, width: 28, height: 1, background: t.rule }}>
          <span style={{ position: 'absolute', left: 0, top: 0, width: 1, height: 28, background: t.rule }} />
        </div>
      )}
      {t.ornament === 'column' && (
        <div aria-hidden style={{ position: 'absolute', left: 56, top: padY, bottom: padY, width: 1, background: t.rule }} />
      )}
      <div style={{ height: t.ornament === 'rule' ? 2 : 1, background: t.rule, margin: '18px 0 0', flex: 'none' }} />
      {page.title ? <h2 style={{ fontSize: t.serif ? 48 : 44, lineHeight: 1.28, fontWeight: 900, letterSpacing: '-0.015em', margin: '28px 0 0', color: t.ink, flex: 'none', textWrap: 'balance' }}>{page.title}</h2> : null}
      <div data-card-content className="ai-scroll" style={{ flex: 1, minHeight: 0, overflow: 'hidden', marginTop: page.title ? 22 : 26 }} ref={contentBoxRef}>
        <div ref={contentInnerRef} style={{ display: 'flex', flexDirection: 'column', justifyContent: page.blocks.length <= 3 && fit === 1 ? 'space-evenly' : 'flex-start', width: '100%', transform: fit < 1 ? `scale(${fit})` : undefined, transformOrigin: 'top left' }}>
          {page.blocks.map((b, i) => <CardBlockView key={i} b={b} t={t} fs={fs} />)}
        </div>
      </div>
      <Footer t={t} n={n} total={total} />
    </div>
  )
}

/** 图片：加载失败时显示 alt 占位（直接消失会让用户以为图片"没被导出"） */
function CardImg({ src, alt, t, maxH, block }: { src: string; alt: string; t: CardTheme; maxH: number; block?: boolean }): React.JSX.Element {
  const [failed, setFailed] = useState(false)
  if (failed) {
    return (
      <div style={{ margin: block ? '0 0 20px' : '8px 0', padding: '14px 16px', border: `1px dashed ${t.rule}`, borderRadius: 8, background: t.soft, color: t.sub, fontSize: 22, lineHeight: 1.5 }}>
        {alt ? `图片：${alt}` : '图片'}（无法加载，请在导出前检查地址）
      </div>
    )
  }
  return <img src={src} alt={alt} style={{ width: block ? '100%' : undefined, maxWidth: '100%', maxHeight: maxH, objectFit: 'contain', borderRadius: block ? 4 : 8, margin: block ? '0 0 20px' : '8px 0', display: 'block' }} onError={() => setFailed(true)} />
}

/** 行内渲染：粗体/斜体/删除/划线/行内代码/链接/图片/双链/公式（卡片配色，不用应用主题令牌） */
function CardInline({ text, t }: { text: string; t: CardTheme }): React.JSX.Element {
  const render = (list: InlineToken[]): React.ReactNode => list.map((tk, i) => {
    if (tk.t === 'text') return <span key={i}>{tk.v}</span>
    if (tk.t === 'strong') return <b key={i} style={{ fontWeight: 800 }}>{render(tk.inner)}</b>
    if (tk.t === 'em') return <i key={i}>{render(tk.inner)}</i>
    if (tk.t === 'del') return <s key={i} style={{ opacity: 0.6 }}>{render(tk.inner)}</s>
    if (tk.t === 'mark') {
      const bg = tk.color === 'g' ? '#d8f0cf' : tk.color === 'b' ? '#d5e7fb' : tk.color === 'r' ? '#fcd9d4' : tk.color === 'p' ? '#eadcff' : '#fff1a8'
      return <span key={i} style={{ background: bg, color: '#2b2b2b', padding: '0 3px', borderRadius: 3 }}>{render(tk.inner)}</span>
    }
    if (tk.t === 'code') return <code key={i} style={{ fontFamily: 'Menlo,Consolas,monospace', fontSize: '0.9em', background: t.soft, color: t.ink, padding: '1px 5px', borderRadius: 4 }}>{tk.v}</code>
    if (tk.t === 'link') return <span key={i} style={{ color: t.accent, borderBottom: `1px solid ${t.accent}` }}>{render(tk.inner)}</span>
    if (tk.t === 'url') return <span key={i} style={{ color: t.accent, wordBreak: 'break-all' }}>{tk.v}</span>
    if (tk.t === 'wiki') return <span key={i} style={{ color: t.accent }}>{tk.v}</span>
    if (tk.t === 'math') return <span key={i} style={{ fontFamily: 'Menlo,Consolas,monospace', color: t.accent }}>{tk.v}</span>
    if (tk.t === 'img') return <CardImg key={i} src={tk.src} alt={tk.alt} t={t} maxH={320} />
    return null
  })
  return <>{render(parseInline(text))}</>
}

/** 内容页的单块渲染：标题/段落/列表/引用/代码/表格/图片/公式（结构完整保留） */
function CardBlockView({ b, t, fs }: { b: DocBlock; t: CardTheme; fs: number }): React.JSX.Element | null {
  if (b.k === 'h') return <div style={{ fontSize: t.serif ? 40 : 37, lineHeight: 1.36, fontWeight: 800, color: t.ink, margin: '26px 0 12px', overflowWrap: 'anywhere' }}><CardInline text={b.text} t={t} /></div>
  if (b.k === 'p') return <p style={{ fontSize: fs, lineHeight: 1.66, letterSpacing: '0.3px', margin: '0 0 20px', color: t.ink, overflowWrap: 'anywhere' }}><CardInline text={b.text} t={t} /></p>
  if (b.k === 'list') return (
    <div style={{ margin: '0 0 20px' }}>
      {b.items.map((it, j) => (
        <div key={j} style={{ display: 'flex', gap: 10, fontSize: fs, lineHeight: 1.64, marginBottom: 14, paddingLeft: it.indent * 18, overflowWrap: 'anywhere' }}>
          <span style={{ color: t.accent, fontWeight: 700, flex: 'none', minWidth: 18 }}>{it.task ? (it.done ? '☑' : '☐') : b.ordered ? `${b.start + j}.` : '·'}</span>
          <span><CardInline text={it.text} t={t} /></span>
        </div>
      ))}
    </div>
  )
  if (b.k === 'quote') return <div style={{ borderLeft: `4px solid ${t.accent}`, paddingLeft: 18, margin: '0 0 20px', fontSize: fs - 1, lineHeight: 1.66, color: t.sub, overflowWrap: 'anywhere' }}>{b.lines.map((l, j) => <div key={j}><CardInline text={l} t={t} /></div>)}</div>
  if (b.k === 'code') return <pre style={{ margin: '0 0 20px', padding: '16px 18px', background: t.soft, borderRadius: 10, border: `1px solid ${t.rule}`, fontSize: 26, lineHeight: 1.6, fontFamily: 'Menlo,Consolas,monospace', whiteSpace: 'pre-wrap', wordBreak: 'break-all', color: t.ink }}>{b.code}</pre>
  if (b.k === 'table') return (
    <div style={{ margin: '0 0 20px', overflow: 'hidden' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 24, lineHeight: 1.5, color: t.ink, tableLayout: 'fixed' }}>
        <thead><tr>{b.head.map((c, j) => <th key={j} style={{ padding: '10px 8px', textAlign: 'left', fontWeight: 700, background: t.soft, borderBottom: `2px solid ${t.accent}`, overflowWrap: 'anywhere' }}><CardInline text={c} t={t} /></th>)}</tr></thead>
        <tbody>{b.rows.map((r, ri) => <tr key={ri}>{b.head.map((_h, j) => <td key={j} style={{ padding: '9px 8px', borderBottom: `1px solid ${t.rule}`, verticalAlign: 'top', overflowWrap: 'anywhere' }}><CardInline text={r[j] || ''} t={t} /></td>)}</tr>)}</tbody>
      </table>
    </div>
  )
  if (b.k === 'img') return <CardImg src={b.src} alt={b.alt} t={t} maxH={560} block />
  if (b.k === 'math') return <div style={{ margin: '0 0 20px', padding: '12px 14px', background: t.soft, borderRadius: 8, fontFamily: 'Menlo,Consolas,monospace', fontSize: 24, color: t.accent, overflowX: 'auto' }}>{b.tex}</div>
  return null
}

/* ---------------- 工坊主体 ---------------- */

type Gate = Record<number, { errors: string[]; warnings: string[] }>

export function CardStudio({ open, title, md, onAI, llmReady, onClose, onBlockingChange }: CardStudioProps): React.JSX.Element | null {
  const [themeId, setThemeId] = useState<CardTheme['id']>('paper')
  /** full=全文完整分页（默认，不提炼）；brief=要点提炼卡 */
  const [mode, setMode] = useState<'full' | 'brief'>('full')
  const [full, setFull] = useState<FullScript | null>(null)
  const [script, setScript] = useState<CardScript | null>(null)
  const [busy, setBusy] = useState(false)
  const [rejected, setRejected] = useState<string[]>([])
  const [error, setError] = useState('')
  const [gate, setGate] = useState<Gate>({})
  const [exporting, setExporting] = useState(false)
  const [exportMsg, setExportMsg] = useState('')
  const [paths, setPaths] = useState<string[]>([])
  const pageRefs = useRef<(HTMLDivElement | null)[]>([])
  const theme = CARD_THEMES.find((t) => t.id === themeId) || CARD_THEMES[0]
  const doc = useMemo(() => parseDoc(md), [md])

  /** 全文分页：打开即生成、随主题/文稿即时更新（完整原文，不提炼——默认模式） */
  const fullPages = useMemo(() => paginateFull(doc, title), [doc, title])

  /** 全文模式下实际要渲染的页（引一次，避免下面多处重复计算） */
  const usingFull = mode === 'full'
  const activeCount = usingFull ? fullPages.pages.length : (script?.pages.length || 0)

  /** 示例脚本：无模型也能预览/导出（要点与金句全部逐字取自原文） */
  const loadDemo = (): void => {
    const s = demoCardScript(doc, title)
    setScript(s)
    setRejected([])
    setError('')
  }

  const generate = async (): Promise<void> => {
    if (!llmReady) { setError('请先在设置里配置问答模型，或先点「示例脚本」预览效果'); return }
    setBusy(true)
    setError('')
    try {
      const { system, user } = buildCardPrompt(doc, title)
      const r = await onAI(system, user)
      if (!r.ok || !r.text) { setError(r.error || '生成失败'); return }
      const out = parseCardScript(r.text, doc)
      setScript(out.script)
      setRejected(out.rejected)
      if (out.error) setError(out.error)
    } catch (err) {
      setError(`生成失败：${err instanceof Error ? err.message : String(err)}`)
    } finally { setBusy(false) }
  }

  /** 编辑卡片文字 */
  const editPage = (idx: number, patch: Partial<CardPage>): void => {
    if (!script) return
    const pages = script.pages.map((p, i) => (i === idx ? { ...p, ...patch } : p))
    setScript({ ...script, pages })
  }

  /** 机器门禁：越界 / 内部溢出 / 页脚碰撞 / 底部留白塌陷 */
  /** 现场测量（纯）：导出时直接用它，避免读到旧 gate 状态 */
  const measureGate = (): Gate => {
    const next: Gate = {}
    for (let i = 0; i < activeCount; i++) {
      const node = pageRefs.current[i]
      if (!node) continue
      const errors: string[] = []
      const warnings: string[] = []
      // 内容区溢出（纵向/横向）是最常见问题，单独查；缩放兜底后不应再报纵向
      const content = node.querySelector('[data-card-content]') as HTMLElement | null
      if (content && content.scrollHeight > content.clientHeight + 4) {
        errors.push(`本页内容超出 ${Math.round(content.scrollHeight - content.clientHeight)}px（需分页或缩短）`)
      }
      if (content && content.scrollWidth > content.clientWidth + 4) {
        errors.push(`本页内容横向溢出 ${Math.round(content.scrollWidth - content.clientWidth)}px（超长单词/表格过宽）`)
      }
      const rect = node.getBoundingClientRect()
      for (const child of Array.from(node.children)) {
        const cr = child.getBoundingClientRect()
        if (cr.width < 2 || cr.height < 2) continue
        if (cr.left < rect.left - 2 || cr.right > rect.right + 2 || cr.top < rect.top - 2 || cr.bottom > rect.bottom + 2) {
          errors.push(`「${(child.textContent || '').slice(0, 8)}…」越出画布`)
        }
      }
      const footer = node.querySelector('[data-card-footer]') as HTMLElement | null
      // 用「页脚之外最靠下的叶子内容」量间距：容器（flex:1、marginTop:auto 的包裹层）永远贴着页脚，
      // 直接拿它当最后一块会每页都误报碰撞（这正是 2026-12-06 审美审查抓到的 Critical）
      const leafBottom = (): number => {
        let bottom: number | null = null
        for (const el of Array.from(node.querySelectorAll('*'))) {
          if (el.hasAttribute('data-spacer')) continue
          if (footer && (el === footer || footer.contains(el))) continue
          if (el.children.length > 0) continue
          const r0 = el.getBoundingClientRect()
          if (r0.height < 2) continue
          if (bottom === null || r0.bottom > bottom) bottom = r0.bottom
        }
        return bottom === null ? -1 : bottom
      }
      const last = null as HTMLElement | null
      const isFrame = !usingFull && script ? script.pages[i]?.k !== 'point' : false
      const lastBottom = leafBottom()
      if (!footer) warnings.push('缺页脚')
      else if (lastBottom >= 0) {
        const gap = footer.getBoundingClientRect().top - lastBottom
        const ratio = gap / H
        if (gap < 12) errors.push('正文与页脚碰撞')
        else if (!isFrame && ratio > 0.5) warnings.push(`底部空白 ${(ratio * 100).toFixed(0)}%，可考虑合并到相邻页`)
        else if (!isFrame && ratio > 0.2) warnings.push(`底部空白 ${(ratio * 100).toFixed(0)}%`)
      }
      next[i] = { errors, warnings }
    }
    return next
  }

  const runGate = (): void => { setGate(measureGate()) }

  // 字体与脚本变化后测门禁（等字体就绪再量，避免度量用回退字体）
  useLayoutEffect(() => {
    if (!activeCount) return
    let alive = true
    const waitImages = async (): Promise<void> => {
      await document.fonts.ready
      // 等所有图片 decode（6s 上限），否则「图未加载→高度 0」的门禁结果不可信
      const imgs = Array.from(document.querySelectorAll('[data-card-studio] img')) as HTMLImageElement[]
      await Promise.race([
        Promise.all(imgs.map((img) => (img.complete ? Promise.resolve() : new Promise<void>((res) => {
          img.addEventListener('load', () => res(), { once: true })
          img.addEventListener('error', () => res(), { once: true })
        })))),
        new Promise<void>((res) => setTimeout(res, 6000))
      ])
      await new Promise<void>((res) => requestAnimationFrame(() => res()))
    }
    void waitImages().then(() => { if (alive) runGate() })
    return () => { alive = false }
  }, [script, themeId, mode, fullPages])
  // 换模式/主题/文稿后旧的导出结果与门禁结果失效，清掉避免误导（旧 gate 还会让导出误跳页）
  useEffect(() => { setGate({}); setExportMsg(''); setPaths([]) }, [mode, themeId, title])

  useEffect(() => { onBlockingChange?.(busy || exporting) }, [busy, exporting, onBlockingChange])
  // 所有 hooks 之后才允许早退（否则 open 变化时 hook 数量变化会崩）
  if (!open) return null

  /** 导出：逐页 toPng（2x → 2160×2880），门禁有错的页跳过并如实报出 */
  const exportPng = async (): Promise<void> => {
    if (exporting || activeCount === 0) return
    setExporting(true)
    setExportMsg('')
    try {
      await document.fonts.ready
      const nodes = Array.from({ length: activeCount }, (_, i) => pageRefs.current[i])
      // 导出前现场重测：编辑/切换后 state 里的 gate 可能是旧的
      const liveGate = measureGate()
      setGate(liveGate)
      const saved: string[] = []
      const failed: string[] = []
      // 字体 CSS 手动内嵌且只算一次（getFontEmbedCSS 会遍历全文档字体、实测挂起）：
      // 只内嵌两款子集字体，20s 超时降级（降级后 PNG 用回退字体，如实提示）
      const inlineFonts = async (): Promise<string> => {
        const out: string[] = []
        for (const sheet of Array.from(document.styleSheets)) {
          let rules: CSSRuleList
          try { rules = sheet.cssRules } catch { continue }
          for (const rule of Array.from(rules)) {
            if (!(rule instanceof CSSFontFaceRule)) continue
            const fam = rule.style.getPropertyValue('font-family')
            if (!/NotoSerifSC|NotoSansSC/i.test(fam)) continue
            const m = /url\(\s*['"]?([^'")]+\.woff2)['"]?\s*\)/.exec(rule.style.getPropertyValue('src'))
            if (!m) continue
            try {
              const fileName = m[1].split('/').pop() || ''
              let b64 = ''
              // 打包版是 file:// 页面：渲染层 fetch(woff2) 会被拦截 → 走主进程读 asar 内文件
              try {
                const url = new URL(m[1], sheet.href || location.href).href
                const buf = await fetch(url).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error('fetch failed'))))
                const bytes = new Uint8Array(buf)
                let bin = ''
                for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
                b64 = btoa(bin)
              } catch {
                const r = await island.readFontFile(fileName)
                const du: string | undefined = r.dataUrl
                if (r.ok && du) b64 = du.slice(du.indexOf(',') + 1)
              }
              if (!b64) continue
              out.push(`@font-face{font-family:${fam};src:url(data:font/woff2;base64,${b64}) format('woff2-variations');font-weight:${rule.style.getPropertyValue('font-weight') || '200 900'};font-style:normal}`)
            } catch { /* 单个字体失败不影响其余 */ }
          }
        }
        return out.join('\n')
      }
      let fontCss = ''
      try { fontCss = await Promise.race([inlineFonts(), new Promise<string>((_, rej) => setTimeout(() => rej(new Error('字体内嵌超时')), 20000))]) } catch { fontCss = '' }
      if (!fontCss) setExportMsg('⚠ 字体未能内嵌，将用回退字体导出…')
      const seriesName = usingFull ? fullPages.series : (script?.series || '卡片')
      // 文件名带时间戳：换主题重导、同名文章不会再静默覆盖旧文件
      const stamp = new Date().toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).replace(/[\/\s:]/g, '')
      for (let i = 0; i < activeCount; i++) {
        const g = liveGate[i]
        setExportMsg(`正在渲染 ${i + 1}/${activeCount}…`)
        if (g?.errors.length) { failed.push(`第 ${i + 1} 页：${g.errors[0]}`); continue }
        const node = nodes[i]
        if (!node) { failed.push(`第 ${i + 1} 页未渲染`); continue }
        // 单页失败不中断整批：超时/渲染异常只记该页，其余照常导出
        try {
          const png = await Promise.race([
            toPng(node, { pixelRatio: 2, width: W, height: H, backgroundColor: theme.bg, cacheBust: true, fontEmbedCSS: fontCss, style: { transform: 'none', margin: '0' } }),
            new Promise<string>((_, rej) => setTimeout(() => rej(new Error('单页渲染超时')), 40000))
          ])
          const r = await island.saveImageQuick(png, `${seriesName}_${stamp}_${String(i + 1).padStart(2, '0')}`, 'png')
          if (r.ok && r.path && typeof r.width === 'number' && typeof r.height === 'number') {
            // 写盘成功 ≠ 图片正确：核对实际像素（自检口径，防止 0×0/被缩小）
            if (r.width >= W * 2 * 0.98 && r.height >= H * 2 * 0.98) saved.push(r.path)
            else failed.push(`第 ${i + 1} 页尺寸异常：${r.width}×${r.height}`)
          } else if (r.ok && r.path) {
            failed.push(`第 ${i + 1} 页无法读回尺寸，已按失败处理（${r.path.split(/[\/]/).pop()}）`)
          } else failed.push(`第 ${i + 1} 页保存失败：${r.error || '未知错误'}`)
        } catch (err) {
          failed.push(`第 ${i + 1} 页渲染失败：${err instanceof Error ? err.message : String(err)}`)
        }
      }
      setPaths(saved)
      const head = saved.length ? `✓ 已导出 ${saved.length} 张到「图片/Agentic-Island」` : '没有导出任何卡片'
      setExportMsg(failed.length ? `${head}；${failed.length} 页跳过（${failed[0]}${failed.length > 1 ? ' 等' : ''}）` : head)
    } catch (err) {
      setExportMsg(`导出失败：${err instanceof Error ? err.message : String(err)}`)
    } finally { setExporting(false) }
  }

  const previewScale = 0.27

  return (
    <div data-solid onClick={() => { if (!busy && !exporting) onClose() }} style={{ position: 'fixed', inset: 0, zIndex: 270, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'oklch(var(--overlay-mask-l) 0.02 var(--ths) / .6)', backdropFilter: 'blur(6px)' }}>
      <motion.div data-card-studio variants={overlayPop} initial="initial" animate="animate" onClick={(e) => e.stopPropagation()} style={{ width: 'min(1060px, 95vw)', height: 'min(820px, 92vh)', display: 'flex', flexDirection: 'column', ...surface.overlay(), overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '11px 14px', borderBottom: `0.5px solid ${hairline(0.1)}`, flex: 'none' }}>
          <Wand2 size={14} strokeWidth={2} style={{ color: accentText() }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ ...text.subtitle(), fontSize: 13 }}>知识卡片 · 小红书竖版组图</div>
            <div style={{ ...text.faint(), fontSize: 9.5 }}>1080×1440 高清 · 每页一个知识点 · 文字全部逐字取自原文</div>
          </div>
          <button type="button" className="hv" onClick={() => { if (!busy && !exporting) onClose() }} disabled={busy || exporting} title={exporting ? '导出中，完成后再关闭' : busy ? '生成中，完成后再关闭' : '关闭'} style={{ width: 24, height: 24, padding: 0, border: 'none', background: 'transparent', color: ink(3), cursor: busy || exporting ? 'default' : 'pointer', opacity: busy || exporting ? 0.4 : 1, display: 'grid', placeItems: 'center' }}><X size={14} strokeWidth={2} /></button>
        </div>
        <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
          <div className="ai-scroll" style={{ width: 268, flex: 'none', borderRight: `0.5px solid ${hairline(0.1)}`, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div>
              <div style={{ ...text.overline(), fontSize: 9, marginBottom: 5 }}>卡片模式</div>
              <Segmented value={mode} onChange={(v) => { if (!exporting && !busy) setMode(v as 'full' | 'brief') }} options={[{ key: 'full', label: '全文分页' }, { key: 'brief', label: '要点卡' }]} style={{ width: '100%', opacity: exporting ? 0.5 : 1, pointerEvents: exporting ? 'none' : undefined }} />
              <div style={{ ...text.faint(), fontSize: 9, lineHeight: 1.5, marginTop: 4 }}>
                {mode === 'full' ? `完整原文按章节/篇幅自动分页，一字不删（${fullPages.pages.length} 页）` : 'AI 提炼封面 + 要点 + 结尾（需要模型）'}
              </div>
            </div>
            <div>
              <div style={{ ...text.overline(), fontSize: 9, marginBottom: 5 }}>版式语言</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {CARD_THEMES.map((t) => <Chip key={t.id} active={themeId === t.id} onClick={() => { if (!exporting && !busy) setThemeId(t.id) }} title={t.hint} style={{ fontSize: 10, opacity: exporting ? 0.5 : 1, pointerEvents: exporting ? 'none' : undefined }}>{t.label}</Chip>)}
              </div>
            </div>
            {mode === 'brief' ? (
              <div style={{ display: 'flex', gap: 6 }}>
                <Button sm variant="primary" icon={busy ? Loader2 : Sparkles} onClick={() => void generate()} disabled={busy || exporting}>{busy ? '编排中…' : 'AI 编排卡片'}</Button>
                <Button sm icon={Wand2} onClick={loadDemo} disabled={exporting} title="不调模型，用原文自动拼一套示例">示例</Button>
              </div>
            ) : (
              <div style={{ fontSize: 9.5, color: ink(3), lineHeight: 1.55 }}>全文模式无需模型：原始图文按页完整排入，可直接导出发布。</div>
            )}
            {!llmReady && <div style={{ fontSize: 9.5, color: sem.warn, lineHeight: 1.5 }}>未配置模型：可用「示例」预览版式，配置后可 AI 编排。</div>}
            {error && <div style={{ fontSize: 10, color: sem.danger, lineHeight: 1.5, ...surface.inset(), padding: '7px 9px' }}>{error}</div>}
            {rejected.length > 0 && (
              <div style={{ fontSize: 9.5, color: sem.warn, lineHeight: 1.5, ...surface.inset(), padding: '7px 9px' }}>
                {rejected.length} 条被拒（原文中没有该句，逐字红线）：
                <div style={{ color: ink(3), marginTop: 3 }}>{rejected.slice(0, 3).join('；')}</div>
              </div>
            )}
            {script && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minHeight: 0 }}>
                <div style={{ ...text.overline(), fontSize: 9 }}>逐页编辑（改动即时生效）</div>
                <div className="ai-scroll" style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 7 }}>
                  {script.pages.map((p, i) => (
                    <div key={i} style={{ ...surface.inset(), padding: 8 }}>
                      <div style={{ fontSize: 9, color: ink(3), marginBottom: 4 }}>{p.k === 'cover' ? '封面' : p.k === 'end' ? '结尾' : `第 ${i + 1} 页`}{gate[i]?.errors.length ? <span style={{ color: sem.danger }}> · {gate[i].errors.length} 个问题</span> : ''}</div>
                      <textarea disabled={exporting} value={p.title} onChange={(e) => editPage(i, { title: e.target.value })} style={{ width: '100%', fontSize: 11, lineHeight: 1.5, color: ink(1), background: 'transparent', border: 'none', outline: 'none', resize: 'none', fontFamily: 'inherit', fontWeight: 700 }} rows={p.k === 'cover' ? 2 : 1} />
                      {p.sub !== undefined && <textarea disabled={exporting} value={p.sub} onChange={(e) => editPage(i, { sub: e.target.value })} style={{ width: '100%', fontSize: 10, lineHeight: 1.5, color: ink(2), background: 'transparent', border: 'none', outline: 'none', resize: 'none', fontFamily: 'inherit' }} rows={1} />}
                      {p.body?.map((item, bi) => (
                        <textarea key={bi} disabled={exporting} value={item} onChange={(e) => editPage(i, { body: p.body!.map((x, j) => (j === bi ? e.target.value : x)) })} style={{ width: '100%', fontSize: 10, lineHeight: 1.5, color: ink(2), background: 'transparent', border: 'none', outline: 'none', resize: 'none', fontFamily: 'inherit', marginTop: 3 }} rows={2} />
                      ))}
                      {p.quote !== undefined && <textarea disabled={exporting} value={p.quote} onChange={(e) => editPage(i, { quote: e.target.value })} style={{ width: '100%', fontSize: 10, lineHeight: 1.5, color: ink(3), background: 'transparent', border: 'none', outline: 'none', resize: 'none', fontFamily: 'inherit', marginTop: 3 }} rows={2} />}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
            <div className="ai-scroll" style={{ flex: 1, minHeight: 0, overflowY: 'auto', background: fill(1), display: 'flex', flexWrap: 'wrap', gap: 14, padding: 16, alignContent: 'flex-start' }}>
              {usingFull ? fullPages.pages.map((p, i) => {
                const g = gate[i]
                const badge = g && g.errors.length ? `${g.errors.length} 问题` : g && g.warnings.length ? '注意' : ''
                return (
                  <div key={'f' + i} style={{ width: W * previewScale, height: H * previewScale, flex: 'none', position: 'relative' }}>
                    <div style={{ transform: `scale(${previewScale})`, transformOrigin: 'top left' }}>
                      <ContentArt page={p} theme={theme} series={fullPages.series} n={i + 1} total={fullPages.pages.length} />
                    </div>
                    {badge ? <div style={{ position: 'absolute', right: 4, top: 4, fontSize: 9, fontWeight: 700, padding: '2px 7px', borderRadius: 999, background: g!.errors.length ? sem.danger : sem.warn, color: g!.errors.length ? gradient.onPrimary() : ink(1) }}>{badge}</div> : null}
                  </div>
                )
              }) : (script?.pages || []).map((p, i) => {
                const g = gate[i]
                const badge = g && g.errors.length ? `${g.errors.length} 问题` : g && g.warnings.length ? '注意' : ''
                return (
                  <div key={i} style={{ width: W * previewScale, height: H * previewScale, flex: 'none', position: 'relative' }}>
                    <div style={{ transform: `scale(${previewScale})`, transformOrigin: 'top left' }}>
                      <PageArt page={p} theme={theme} script={script!} n={i + 1} total={script!.pages.length} />
                    </div>
                    {badge ? <div style={{ position: 'absolute', right: 4, top: 4, fontSize: 9, fontWeight: 700, padding: '2px 7px', borderRadius: 999, background: g!.errors.length ? sem.danger : sem.warn, color: g!.errors.length ? gradient.onPrimary() : ink(1) }}>{badge}</div> : null}
                  </div>
                )
              })}
              {!usingFull && !script && (
                <div style={{ margin: 'auto', textAlign: 'center', color: ink(3), fontSize: 12, lineHeight: 1.8, padding: 30 }}>
                  点「AI 编排卡片」从原文生成一套竖版要点卡；<br />或点「示例」立刻预览版式（不调模型）。
                </div>
              )}
            </div>
            <div style={{ flex: 'none', display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderTop: `0.5px solid ${hairline(0.1)}` }}>
              <span className="ai-scroll" style={{ flex: 1, minWidth: 0, fontSize: 10, color: exportMsg.startsWith('✓') && !exportMsg.includes('跳过') ? sem.calm : exportMsg ? sem.warn : ink(3), lineHeight: 1.4, maxHeight: 30, overflowY: 'auto' }}>{exportMsg || (usingFull ? `${fullPages.pages.length} 张 · 全文完整分页 · 导出 2160×2880` : script ? `${script.pages.length} 张 · 导出 2160×2880 高清 PNG` : '尚未生成脚本')}</span>
              {paths.length > 0 && <Button sm icon={FolderOpen} onClick={() => island.shortcutOpen(paths[0].replace(/[\/][^\/]+$/, ''))}>打开文件夹</Button>}
              <Button sm variant="primary" icon={exporting ? Loader2 : paths.length ? Check : Download} onClick={() => void exportPng()} disabled={activeCount === 0 || exporting}>{exporting ? '导出中…' : activeCount ? `导出 ${activeCount} 张 PNG` : '导出'}</Button>
            </div>
          </div>
        </div>
      </motion.div>
      <div aria-hidden style={{ position: 'fixed', left: -99999, top: 0, pointerEvents: 'none' }}>
        {usingFull
          ? fullPages.pages.map((p, i) => (
            <ContentArt key={'f' + i} page={p} theme={theme} series={fullPages.series} n={i + 1} total={fullPages.pages.length} nodeRef={(node) => { pageRefs.current[i] = node }} />
          ))
          : (script?.pages || []).map((p, i) => (
            <PageArt key={i} page={p} theme={theme} script={script!} n={i + 1} total={script!.pages.length} nodeRef={(node) => { pageRefs.current[i] = node }} />
          ))}
      </div>
    </div>
  )
}
