// 知识卡片工坊：把一篇文章排成「封面 + 要点页 + 结尾页」的竖版组图（1080×1440，3:4）。
//
// 视觉红线（对标 BLCaptain / 视觉导演的结论）：是杂志不是网页——留白 ≥40%、标题反差足；
// 反 AI 感——不用紫蓝渐变、不堆 emoji、不用纯白纯黑；单一强调色约 5%；每页只承担一个任务；
// 相邻页不落同一版式靠 body/quote 的有无与编号节奏实现。配色与字体走四套验证过的版式语言，
// 内置子集字体保证任何机器都有真粗体衬线/黑体。
// 机器门禁：文字越界 / 内部溢出 / 页脚碰撞 / 底部留白塌陷（>14%）逐页检测，有问题如实报出。

import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { toPng } from 'html-to-image'
import { motion } from 'framer-motion'
import { Check, Copy, Download, FolderOpen, Loader2, Sparkles, Wand2, X } from 'lucide-react'
import { ACCENT_PRESETS, CARD_THEMES, accentOf, demoCardScript, parseCardScript, buildCardPrompt, chunkProse, paginateFull, type CardMeasure, type CardPage, type CardScript, type CardTheme, type FullPage, type FullScript } from '../logic/cardScript.ts'
import { parseInline, type DocBlock, type InlineToken } from '../logic/docModel.ts'
import { parseDoc, proseOf, blockText, squash } from '../logic/docModel.ts'
import { island } from '../bridge'
import { Button, Chip, Input, Segmented } from '../ui/components'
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

/** 取文件所在目录（Windows 反斜杠与正斜杠都支持；不要用正则转义坑） */
const dirOf = (p: string): string => p.slice(0, Math.max(p.lastIndexOf('/'), p.lastIndexOf(String.fromCharCode(92))))

/** 页脚署名：用户可自定义（默认品牌名），预览/导出/门禁共用 */
const BrandCtx = createContext('AGENTIC ISLAND')

const ROMAN: Array<[number, string]> = [[10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']]
const toRoman = (n: number): string => { let v = n; let out = ''; for (const [k, s2] of ROMAN) { while (v >= k) { out += s2; v -= k } } return out }
/** 汉字页码：>9 不能全部显示“九”（brief 合并最多 26 页） */
const hanNo = (n: number): string => {
  const d = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九']
  if (n < 10) return d[n] || String(n)
  if (n < 20) return '十' + (n % 10 ? d[n % 10] : '')
  return d[Math.floor(n / 10)] + '十' + (n % 10 ? d[n % 10] : '')
}

const fontOf = (t: CardTheme): string =>
  t.serif
    ? "'NotoSerifSC','Source Han Serif SC','STSong','SimSun',serif"
    : "'NotoSansSC','Source Han Sans SC','Microsoft YaHei',sans-serif"

/** 页脚：页码 + 品牌 */
function Footer({ t, n, total }: { t: CardTheme; n: number; total: number }): React.JSX.Element {
  const brand = useContext(BrandCtx) || 'AGENTIC ISLAND'
  return (
    <div data-card-footer style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', borderTop: `1px solid ${t.rule}`, paddingTop: 18, flex: 'none' }}>
      <span style={{ fontSize: 30, fontWeight: 800, fontVariantNumeric: 'tabular-nums', color: t.accent, letterSpacing: 1 }}>{String(n).padStart(2, '0')} / {String(total).padStart(2, '0')}</span>
      <span style={{ fontSize: 24, letterSpacing: 2, color: t.sub, fontWeight: 600 }}>{brand}</span>
    </div>
  )
}

function EdgeBar({ t }: { t: CardTheme }): React.JSX.Element {
  return <div aria-hidden data-spacer style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 7, background: t.accent, opacity: 0.9, zIndex: 2 }} />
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
  const brand = useContext(BrandCtx) || 'AGENTIC ISLAND'
  const padX = t.padX
  const padY = t.padY
  const ghost = !cover && !end ? String(n).padStart(2, '0') : ''
  /** 要点页实测兜底：模型偶尔给 5-6 条或超长条目，按真实高度等比缩小，绝不压到金句/页脚上 */
  const bodyBoxRef = useRef<HTMLDivElement>(null)
  const bodyInnerRef = useRef<HTMLDivElement>(null)
  const [bodyFit, setBodyFit] = useState(1)
  useLayoutEffect(() => {
    const box = bodyBoxRef.current
    const inner = bodyInnerRef.current
    if (!box || !inner) return
    const measure = (): void => {
      const room = box.clientHeight
      const need = inner.scrollHeight
      // 留 16px 给页脚：缩放到恰好贴底会触发“正文与页脚碰撞”门禁
      const next = room > 0 && need > room + 2 ? Math.max(0.62, (room - 16) / need) : 1
      setBodyFit((prev) => (Math.abs(prev - next) < 0.001 ? prev : next))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(box)
    ro.observe(inner)
    return () => ro.disconnect()
  }, [page, t])
  const coverTitleLen = [...page.title].length
  return (
    <div ref={nodeRef} style={{
      width: W, height: H, boxSizing: 'border-box', overflow: 'hidden', position: 'relative', isolation: 'isolate',
      background: t.bg, color: t.ink, fontFamily: fontOf(t), padding: `${padY}px ${padX}px`,
      display: 'flex', flexDirection: 'column'
    }}>
      <EdgeBar t={t} />
      <div aria-hidden data-spacer style={{ position: 'absolute', right: 16, top: '50%', transform: 'translateY(-50%) rotate(90deg)', transformOrigin: 'center', fontSize: 17, letterSpacing: 5, color: t.sub, opacity: 0.5, whiteSpace: 'nowrap', fontWeight: 600 }}>{script.series}</div>
      {/* 眉标 */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flex: 'none', gap: 18 }}>
        <span style={{ fontSize: 28, letterSpacing: 4, fontWeight: 700, color: t.accent, flex: 'none', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '78%' }}>{script.series}</span>
        <span style={{ fontSize: 22, letterSpacing: 3, color: t.sub, fontWeight: 600, flex: 'none', whiteSpace: 'nowrap' }}>{cover ? '精读笔记' : end ? 'END' : `${ghost}`}</span>
      </div>
      <div style={{ height: 2, background: t.rule, margin: '22px 0 0', flex: 'none' }} />
      {/* 巨大幽灵编号（要点页） */}
      {ghost && (
        <div aria-hidden style={{ position: 'absolute', right: t.padX, top: t.padY + 70, fontSize: t.numeral === 'roman' ? 220 : 300, lineHeight: 0.78, fontWeight: 900, color: t.ink, opacity: 0.05, letterSpacing: '-0.04em', zIndex: -1, pointerEvents: 'none', fontFamily: t.numeral === 'han' ? fontOf({ ...t, serif: true }) : undefined }}>{t.numeral === 'han' ? hanNo(n) : t.numeral === 'roman' ? toRoman(n) : ghost}</div>
      )}
      {/* 标题块 */}
      <h1 style={{
        // 杂志比例：标题 ≈ 正文 2.2–2.8×；按标题字数分档（≤12/18/26/36/>36），长标题不硬撑
        fontSize: cover ? (coverTitleLen <= 8 ? 108 : coverTitleLen <= 12 ? 94 : coverTitleLen <= 18 ? 84 : coverTitleLen <= 26 ? 72 : coverTitleLen <= 36 ? 62 : 54) : end ? 64 : ([...page.title].length <= 16 ? 68 : 60),
        lineHeight: cover ? 1.14 : 1.2, fontWeight: 900, letterSpacing: '-0.025em', margin: cover ? (coverTitleLen > 26 ? '64px 0 0' : '92px 0 0') : '30px 0 0',
        color: t.ink, flex: 'none', textWrap: 'balance', position: 'relative', zIndex: 1, overflowWrap: 'anywhere'
      }}>{page.title}</h1>
      {page.sub && (
        <p style={{ fontSize: 28, lineHeight: 1.66, color: t.sub, margin: '20px 0 0', flex: 'none', overflowWrap: 'anywhere' }}>{page.sub}</p>
      )}
      {/* 标题下的短色条：与全文卡片同一套视觉语言 */}
      <div style={{ width: 52, height: 4, background: t.accent, margin: cover ? '34px 0 0' : '22px 0 0', flex: 'none' }} />
      {/* 正文要点：按条数自适应字号与间距，少条目时整体居中，尽量不留大片底部空白 */}
      {!!page.body?.length && (() => {
        const count = page.body!.length
        const itemFs = count >= 4 ? 29 : count === 3 ? 32 : 35
        const gap = count >= 4 ? 24 : 32
        return (
          <div ref={bodyBoxRef} {...(bodyFit === 1 && !page.quote ? { 'data-card-centered': 'true' } : {})} data-card-content style={{ marginTop: end ? 40 : 44, flex: cover ? 'none' : 1, display: 'flex', flexDirection: 'column', justifyContent: page.quote || bodyFit < 1 ? 'flex-start' : 'center', minHeight: 0, overflow: 'hidden' }}>
            <div ref={bodyInnerRef} style={{ display: 'flex', flexDirection: 'column', gap, width: '100%', transform: bodyFit < 1 ? `scale(${bodyFit})` : undefined, transformOrigin: 'center top' }}>
              {page.body!.map((item, i) => (
                <div key={i} style={{ display: 'flex', gap: 16, alignItems: 'flex-start' }}>
                  <span style={{ flex: 'none', width: 44, fontSize: 26, fontWeight: 800, color: t.accent, fontVariantNumeric: 'tabular-nums', lineHeight: 1.5 }}>{String(i + 1).padStart(2, '0')}</span>
                  <span style={{ fontSize: itemFs, lineHeight: 1.6, letterSpacing: '0.3px', color: t.ink, minWidth: 0, overflowWrap: 'anywhere' }}>{item}</span>
                </div>
              ))}
            </div>
          </div>
        )
      })()}
      {/* 金句（贴在页脚上方） */}
      {page.quote && (
        <div style={{ marginTop: 'auto', flex: 'none', borderLeft: `4px solid ${t.accent}`, paddingLeft: 22, paddingTop: 4, paddingBottom: 4, marginBottom: 34 }}>
          <div style={{ fontSize: 46, lineHeight: 1, color: t.accent, fontWeight: 700, marginBottom: 2 }}>“</div>
          <div style={{ fontSize: 27, lineHeight: 1.55, color: t.ink, fontWeight: 700, overflowWrap: 'anywhere' }}>{page.quote}</div>
        </div>
      )}
      {/* 没有金句时用弹性空隙把页脚压到底部 */}
      {!page.quote && !page.body?.length && <div data-spacer aria-hidden style={{ marginTop: 'auto', flex: 1 }} />}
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
  const brand = useContext(BrandCtx) || 'AGENTIC ISLAND'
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
      setFit(room > 0 && need > room + 2 ? Math.max(0.6, (room - 16) / need) : 1)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(inner)
    return () => ro.disconnect()
  }, [page, theme])
  const fs = t.serif ? 30 : 29

  // 封面：只在第一页。上下都有落点、巨型字水印填版面，避免「标题之外一片空」
  if (n === 1) {
    const eyebrow = squash(series) === squash(page.title || '') ? '精读笔记 · READING' : series
    const ghost = [...(page.title || series)].find((ch) => /[\p{L}\p{N}]/u.test(ch)) || ''
    const coverLen = [...(page.title || '')].length
    const stats: Array<[string, string]> = []
    if (page.chars) stats.push([String(page.chars), '字'])
    stats.push([String(total), '页'])
    if (page.minutes) stats.push([String(page.minutes), '分钟读完'])
    return (
      <div ref={nodeRef} style={{ width: W, height: H, boxSizing: 'border-box', overflow: 'hidden', position: 'relative', isolation: 'isolate', background: t.bg, color: t.ink, fontFamily: fontOf(t), padding: `${padY}px ${padX}px`, display: 'flex', flexDirection: 'column' }}>
      <EdgeBar t={t} />
        <span style={{ fontSize: 28, letterSpacing: 4, fontWeight: 700, color: t.accent, flex: 'none' }}>{eyebrow}</span>
        <div style={{ height: 2, background: t.rule, margin: '22px 0 0', flex: 'none' }} />
        <h1 style={{ fontSize: coverLen <= 10 ? (t.serif ? 92 : 82) : coverLen <= 16 ? (t.serif ? 82 : 74) : coverLen <= 20 ? (t.serif ? 72 : 66) : (t.serif ? 64 : 60), lineHeight: 1.2, fontWeight: 900, letterSpacing: '-0.02em', margin: coverLen > 16 ? '70px 0 0' : '100px 0 0', color: t.ink, flex: 'none', textWrap: 'balance', overflowWrap: 'anywhere' }}>{page.title}</h1>
        <div style={{ width: 64, height: 5, background: t.accent, margin: '38px 0 0', flex: 'none' }} />
        {page.lead ? <div style={{ fontSize: 30, lineHeight: 1.68, color: t.sub, margin: '34px 0 0', maxWidth: '88%', flex: 'none', overflowWrap: 'anywhere' }}>{page.lead}</div> : null}
        {page.lines?.length ? (
          <div style={{ margin: '46px 0 0', flex: 'none', display: 'flex', flexDirection: 'column', gap: 16 }}>
            <span style={{ fontSize: 20, letterSpacing: 4, color: t.sub, fontWeight: 700 }}>本期看点</span>
            {page.lines.map((line, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'baseline', gap: 14 }}>
                <span style={{ fontSize: 23, fontWeight: 800, color: t.accent, fontVariantNumeric: 'tabular-nums', flex: 'none' }}>{String(i + 1).padStart(2, '0')}</span>
                <span style={{ fontSize: 29, lineHeight: 1.45, color: t.ink, overflowWrap: 'anywhere' }}>{line}</span>
              </div>
            ))}
          </div>
        ) : null}
        <div aria-hidden data-spacer style={{ position: 'absolute', right: padX + 40, bottom: 190, fontSize: 400, lineHeight: 0.8, fontWeight: 900, color: t.accent, opacity: t.mode === 'dark' ? 0.08 : 0.04, letterSpacing: '-0.05em', pointerEvents: 'none', zIndex: -1 }}>{ghost}</div>
        <div style={{ marginTop: 'auto', flex: 'none', display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 24, position: 'relative', zIndex: 1 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', gap: 38 }}>
              {stats.map(([v, k]) => (
                <div key={k}>
                  <div style={{ fontSize: 44, lineHeight: 1.05, fontWeight: 900, color: t.accent, fontVariantNumeric: 'tabular-nums', letterSpacing: '-0.02em' }}>{v}</div>
                  <div style={{ fontSize: 21, letterSpacing: 1, color: t.sub, marginTop: 8 }}>{k}</div>
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginTop: 30 }}>
              <span style={{ fontSize: 24, letterSpacing: 1, color: t.ink }}>完整原文 · 逐页精读</span>
              <span style={{ fontSize: 23, letterSpacing: 2, color: t.accent, border: `1px solid ${t.accent}`, borderRadius: 999, padding: '8px 17px', fontWeight: 600 }}>收藏 · 重读</span>
            </div>
          </div>
          <span style={{ writingMode: 'vertical-rl', fontSize: 15, letterSpacing: 2, color: t.sub, flex: 'none', paddingBottom: 4 }}>{brand || 'AGENTIC ISLAND'}</span>
        </div>
        <div style={{ flex: 'none', marginTop: 34 }}><Footer t={t} n={n} total={total} /></div>
      </div>
    )
  }

  // 结尾页：不是封面且是最后一页。不是「留白页」——文末金句 + 阅读数据 + 收藏/转发构成完整收束
  if (n === total) {
    const stats: Array<[string, string]> = []
    if (page.chars) stats.push([String(page.chars), '全文字数'])
    stats.push([String(total), '卡片页数'])
    if (page.minutes) stats.push([String(page.minutes), '分钟读完全文'])
    return (
      <div ref={nodeRef} style={{ width: W, height: H, boxSizing: 'border-box', overflow: 'hidden', position: 'relative', isolation: 'isolate', background: t.bg, color: t.ink, fontFamily: fontOf(t), padding: `${padY}px ${padX}px`, display: 'flex', flexDirection: 'column' }}>
      <EdgeBar t={t} />
        <span style={{ fontSize: 28, letterSpacing: 4, fontWeight: 700, color: t.accent, flex: 'none' }}>{series}</span>
        <div style={{ height: 2, background: t.rule, margin: '22px 0 0', flex: 'none' }} />
        {/* 巨型「完」字水印：填满版面的编辑设计，不是空白 */}
        <div aria-hidden data-spacer style={{ position: 'absolute', right: padX - 26, bottom: 210, fontSize: 460, lineHeight: 0.8, fontWeight: 900, color: t.accent, opacity: t.mode === 'dark' ? 0.1 : 0.055, letterSpacing: '-0.04em', pointerEvents: 'none', zIndex: -1 }}>完</div>
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', paddingTop: 56, position: 'relative', zIndex: 1 }}>
          {page.quote ? (
            <div style={{ position: 'relative', paddingLeft: 30, borderLeft: `4px solid ${t.accent}`, maxWidth: '92%' }}>
              <div style={{ fontSize: t.serif ? 44 : 40, lineHeight: 1.62, fontWeight: 600, color: t.ink, letterSpacing: '0.005em', textWrap: 'pretty', overflowWrap: 'anywhere' }}>{page.quote}</div>
              <div style={{ fontSize: 23, letterSpacing: 4, color: t.sub, marginTop: 18 }}>文末 · 原文最后一句</div>
            </div>
          ) : <div />}
          <div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 20 }}>
              <h2 style={{ fontSize: ([...(page.title || '')].length > 16 ? 52 : t.serif ? 78 : 68), lineHeight: 1.18, fontWeight: 900, letterSpacing: '-0.02em', margin: 0, color: t.ink, overflowWrap: 'anywhere', minWidth: 0 }}>{page.title || '读完了'}</h2>
              <span style={{ fontSize: 24, letterSpacing: 4, color: t.sub }}>全文完</span>
            </div>
            <div style={{ display: 'flex', gap: 44, marginTop: 34 }}>
              {stats.map(([v, k]) => (
                <div key={k}>
                  <div style={{ fontSize: 42, lineHeight: 1.1, fontWeight: 900, color: t.accent, fontVariantNumeric: 'tabular-nums', letterSpacing: '-0.02em' }}>{v}</div>
                  <div style={{ fontSize: 21, letterSpacing: 1, color: t.sub, marginTop: 8 }}>{k}</div>
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 14, margin: '34px 0 0' }}>
              <span style={{ fontSize: 25, letterSpacing: 1, color: t.ink, background: t.soft, border: `1px solid ${t.rule}`, borderRadius: 999, padding: '13px 25px', fontWeight: 600 }}>收藏 · 不迷路</span>
              <span style={{ fontSize: 25, letterSpacing: 1, color: t.accent, border: `1px solid ${t.accent}`, borderRadius: 999, padding: '13px 25px', fontWeight: 600 }}>转发给同频的人</span>
            </div>
            <div style={{ fontSize: 21, letterSpacing: 3, color: t.sub, margin: '24px 0 34px' }}>{brand} · 每周一篇长文精读</div>
          </div>
        </div>
        <Footer t={t} n={n} total={total} />
      </div>
    )
  }

  // 内容页
  const centered = page.blocks.length <= 2 && !page.title && fit === 1
  return (
    <div ref={nodeRef} style={{ width: W, height: H, boxSizing: 'border-box', overflow: 'hidden', position: 'relative', isolation: 'isolate', background: t.bg, color: t.ink, fontFamily: fontOf(t), padding: `${padY}px ${padX}px`, display: 'flex', flexDirection: 'column' }}>
      <EdgeBar t={t} />
      <div aria-hidden data-spacer style={{ position: 'absolute', right: 16, top: '50%', transform: 'translateY(-50%) rotate(90deg)', transformOrigin: 'center', fontSize: 17, letterSpacing: 5, color: t.sub, opacity: 0.5, whiteSpace: 'nowrap', fontWeight: 600 }}>{series}</div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flex: 'none', gap: 16 }}>
        <span style={{ fontSize: 26, letterSpacing: 4, fontWeight: 700, color: t.accent, flex: 'none', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '76%' }}>{series}</span>
        <span style={{ fontSize: 22, letterSpacing: 3, color: t.sub, fontWeight: 600, flex: 'none', whiteSpace: 'nowrap' }}>{t.id === 'paper' ? 'READING' : t.id === 'signal' ? 'BRIEF' : t.id === 'ink' ? 'NOTE' : 'ESSAY'}</span>
      </div>
      {t.ornament === 'ticks' && (
        <div aria-hidden data-spacer style={{ position: 'absolute', right: padX + 86, top: padY + 6, display: 'flex', gap: 6 }}>
          {[0, 1, 2].map((i) => <span key={i} style={{ width: 2, height: 14, background: t.accent, opacity: 0.9 }} />)}
        </div>
      )}
      {t.ornament === 'frame' && (
        <div aria-hidden data-spacer style={{ position: 'absolute', left: 40, top: 40, width: 28, height: 1, background: t.rule }}>
          <span style={{ position: 'absolute', left: 0, top: 0, width: 1, height: 28, background: t.rule }} />
        </div>
      )}
      {t.ornament === 'column' && (
        <div aria-hidden data-spacer style={{ position: 'absolute', left: 56, top: padY, bottom: padY, width: 1, background: t.rule }} />
      )}
      <div style={{ height: t.ornament === 'rule' ? 2 : 1, background: t.rule, margin: '18px 0 0', flex: 'none' }} />
      {page.title ? <h2 style={{ fontSize: t.serif ? 48 : 44, lineHeight: 1.28, fontWeight: 900, letterSpacing: '-0.015em', margin: '28px 0 0', color: t.ink, flex: 'none', textWrap: 'balance', overflowWrap: 'anywhere' }}>{page.title}</h2> : null}
      <div data-card-content {...(centered ? { 'data-card-centered': 'true' } : {})} className="ai-scroll" style={{ flex: 1, minHeight: 0, overflow: 'hidden', marginTop: page.title ? 22 : 26 }} ref={contentBoxRef}>
        <div ref={contentInnerRef} style={{ display: 'flex', flexDirection: 'column', justifyContent: centered ? 'center' : 'flex-start', minHeight: centered ? '100%' : undefined, width: '100%', transform: fit < 1 ? `scale(${fit})` : undefined, transformOrigin: 'center top' }}>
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
  // 同一位置换图后要重新尝试加载（否则一张坏图会让后续所有图都显示失败）
  useEffect(() => { setFailed(false) }, [src])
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
  if (b.k === 'list') {
    // 超长条目切分出的续片不占编号：按实际条目推进，而不是按数组下标
    let n = b.start
    const labels = b.items.map((it) => {
      if (it.task) return it.done ? '☑' : '☐'
      if (it.cont) return ''
      return b.ordered ? `${n++}.` : '·'
    })
    return (
      <div style={{ margin: '0 0 20px' }}>
        {b.items.map((it, j) => (
          <div key={j} style={{ display: 'flex', gap: 10, fontSize: fs, lineHeight: 1.64, marginBottom: 14, paddingLeft: it.indent * 18, overflowWrap: 'anywhere' }}>
            <span style={{ color: t.accent, fontWeight: 700, flex: 'none', minWidth: 18 }}>{labels[j]}</span>
            <span><CardInline text={it.text} t={t} /></span>
          </div>
        ))}
      </div>
    )
  }
  if (b.k === 'quote') return <div style={{ borderLeft: `4px solid ${t.accent}`, paddingLeft: 18, margin: '0 0 20px', fontSize: fs - 1, lineHeight: 1.66, color: t.sub, overflowWrap: 'anywhere' }}>{b.lines.map((l, j) => <div key={j}><CardInline text={l} t={t} /></div>)}</div>
  if (b.k === 'code') return <pre style={{ margin: '0 0 20px', padding: '16px 18px', background: t.soft, borderRadius: 10, border: `1px solid ${t.rule}`, fontSize: 26, lineHeight: 1.6, fontFamily: 'Menlo,Consolas,monospace', whiteSpace: 'pre-wrap', wordBreak: 'break-all', color: t.ink }}>{b.code}</pre>
  if (b.k === 'table') {
    // 行里多出的单元格不能丢：按表头/数据行的最大列数渲染
    const cols = Math.max(b.head.length, ...b.rows.map((r) => r.length), 1)
    return (
      <div style={{ margin: '0 0 20px', overflow: 'hidden' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 24, lineHeight: 1.5, color: t.ink, tableLayout: 'fixed' }}>
          <thead><tr>{Array.from({ length: cols }, (_, j) => <th key={j} style={{ padding: '10px 8px', textAlign: 'left', fontWeight: 700, background: t.soft, borderBottom: `2px solid ${t.accent}`, overflowWrap: 'anywhere' }}><CardInline text={b.head[j] || ''} t={t} /></th>)}</tr></thead>
          <tbody>{b.rows.map((r, ri) => <tr key={ri}>{Array.from({ length: cols }, (_, j) => <td key={j} style={{ padding: '9px 8px', borderBottom: `1px solid ${t.rule}`, verticalAlign: 'top', overflowWrap: 'anywhere' }}><CardInline text={r[j] || ''} t={t} /></td>)}</tr>)}</tbody>
        </table>
      </div>
    )
  }
  if (b.k === 'img') return <CardImg src={b.src} alt={b.alt} t={t} maxH={560} block />
  if (b.k === 'math') return <div style={{ margin: '0 0 20px', padding: '12px 14px', background: t.soft, borderRadius: 8, fontFamily: 'Menlo,Consolas,monospace', fontSize: 24, color: t.accent, whiteSpace: 'pre-wrap', wordBreak: 'break-all', overflowWrap: 'anywhere' }}>{b.tex}</div>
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
  const [genStep, setGenStep] = useState('')
  const [rejected, setRejected] = useState<string[]>([])
  const [error, setError] = useState('')
  const [gate, setGate] = useState<Gate>({})
  const [exporting, setExporting] = useState(false)
  const [exportMsg, setExportMsg] = useState('')
  const [paths, setPaths] = useState<string[]>([])
  const pageRefs = useRef<(HTMLDivElement | null)[]>([])
  /** 导出进度直接改 DOM 文本：每页 setState 会让整棵工坊（三份内容）重渲染 */
  const exportMsgRef = useRef<HTMLSpanElement | null>(null)
  const [accentId, setAccentId] = useState('auto')
  /** 页脚署名（导出与预览同源） */
  const [brand, setBrand] = useState('AGENTIC ISLAND')
  const baseTheme = CARD_THEMES.find((t) => t.id === themeId) || CARD_THEMES[0]
  /** 强调色自由度：版式不动、只换强调色，4×9 组合覆盖大多数发布场景 */
  const theme = useMemo<CardTheme>(() => ({ ...baseTheme, accent: accentOf(baseTheme, accentId) }), [baseTheme, accentId])
  const doc = useMemo(() => parseDoc(md), [md])

  /** 实测分页：隐藏渲染全部块与两种页面骨架，拿到真实块高与内容区容量。
   *  估算分页曾把 48px 标题按 120px 估、把整页容量按 980px 算，结果是每页只装六成、
   *  下半页整片空白——分页必须以真实渲染为准。 */
  const [measured, setMeasured] = useState<{ themeId: string; m: CardMeasure } | null>(null)
  const measureHostRef = useRef<HTMLDivElement | null>(null)
  const lastMeasureSig = useRef('')
  const measureBlocks = useMemo(() => proseOf(doc).filter((b) => b.k !== 'hr'), [doc])
  /** 可能成为页标题的章节标题（含单行基准「量」）：实测折行高度，长标题页要扣容量 */
  const measureTitles = useMemo(() => {
    // 键必须是分页侧使用的 blockText（去行内标记后的纯文本），否则 titleH 永远查不到
    const list = measureBlocks.filter((b) => b.k === 'h' && b.level <= 2).map((b) => (b.k === 'h' ? blockText(b).trim() : '')).filter(Boolean)
    return ['量', ...Array.from(new Set(list))]
  }, [measureBlocks])
  const contentPad = theme.padX
  const contentW = W - contentPad * 2
  const bodyFs = theme.serif ? 30 : 29

  /** 全文分页：打开即生成、随主题/文稿即时更新（完整原文，不提炼——默认模式） */
  const fullPages = useMemo(() => {
    // 要点卡模式不渲染全文页：不在每次主题/文稿变化时白算一遍 O(n) 分页
    if (mode !== 'full') return { series: '', pages: [] }
    const m = measured && measured.themeId === themeId ? measured.m : undefined
    return paginateFull(doc, title, m ? { measure: m } : {})
  }, [doc, title, measured, themeId, mode])

  /** 全文模式下实际要渲染的页（引一次，避免下面多处重复计算） */
  const usingFull = mode === 'full'
  // 超长文档（20MB 输入可达数万页）不能一次性挂载：超过 60 页只渲染前 60 页并禁止导出，提示分段
  const MAX_FULL_PAGES = 60
  const pageLimitHit = usingFull && fullPages.pages.length > MAX_FULL_PAGES
  const shownFullPages = usingFull ? fullPages.pages.slice(0, MAX_FULL_PAGES) : []
  const activeCount = usingFull ? shownFullPages.length : (script?.pages.length || 0)

  /** 示例脚本：无模型也能预览/导出（要点与金句全部逐字取自原文） */
  const loadDemo = (): void => {
    setGate({}); setExportMsg(''); setPaths([])
    const s = demoCardScript(doc, title)
    setScript(s)
    setRejected([])
    setError('')
  }

  const generate = async (): Promise<void> => {
    if (!llmReady) { setError('请先在设置里配置问答模型，或先点「示例脚本」预览效果'); return }
    if (!proseOf(doc).length) { setError('正文为空：先写点内容再编排卡片'); return }
    setBusy(true)
    setError('')
    setGate({}); setExportMsg(''); setPaths([])
    setGenStep('')
    // 生成失败时不能继续展示/导出上一次的旧脚本（会与当前文章不对应）
    setScript(null)
    setRejected([])
    try {
      /** 输出撞上 max_tokens 时自动压缩重试一次：结构化 JSON 续写容易把括号/字符串接坏，重写更稳 */
      const ask = async (system: string, user: string, multi: boolean): Promise<Awaited<ReturnType<typeof onAI>>> => {
        let r = await onAI(system, user)
        if (r.ok && r.truncated) {
          const hint = multi
            ? '上一次输出因长度上限被截断。请只输出 2 张要点页、每条要点 ≤36 字，不要解释文字，仍输出合法 JSON。'
            : '上一次输出因长度上限被截断。请压缩重写：封面 + 最多 4 张要点 + 结尾，每条要点 ≤36 字，不要解释文字，仍输出合法 JSON。'
          const retry = await onAI(system + String.fromCharCode(10) + hint, user)
          if (retry.ok && retry.text) r = retry
        }
        return r
      }
      const chunks = chunkProse(doc, 8000)
      if (chunks.length <= 1) {
        const { system, user } = buildCardPrompt(doc, title)
        const r = await ask(system, user, false)
        if (!r.ok || !r.text) { setError(r.error || '生成失败'); return }
        const out = parseCardScript(r.text, doc)
        setScript(out.script)
        setRejected(out.rejected)
        const notes = [out.error, r.truncated ? '输出达到模型长度上限，卡片可能不完整；建议重试或缩短文章' : ''].filter(Boolean)
        if (notes.length) setError(notes.join('；'))
        return
      }
      // 长文分部分编排：每部分只出 2-4 张要点页，最后合并封面 + 全部要点 + 结尾。
      // 这样 1 万字的文章不会只看到开头 9000 字、只剩 4-6 条稀疏要点。
      const points: CardPage[] = []
      const rejectedAll: string[] = []
      const errors: string[] = []
      let series = ''
      let cover: CardPage | null = null
      for (let i = 0; i < chunks.length; i++) {
        setGenStep(`编排第 ${i + 1}/${chunks.length} 部分…`)
        const { system, user } = buildCardPrompt(chunks[i], title, { pointsOnly: true, cover: i === 0, part: { index: i + 1, total: chunks.length } })
        const r = await ask(system, user, true)
        if (!r.ok || !r.text) { errors.push(`第 ${i + 1} 部分：${r.error || '失败'}`); continue }
        if (r.truncated) errors.push(`第 ${i + 1} 部分输出达上限，卡片可能不完整`)
        const out = parseCardScript(r.text, chunks[i], { requireCover: false, maxPoints: 4 })
        rejectedAll.push(...out.rejected)
        if (!out.script) { errors.push(`第 ${i + 1} 部分：${out.error || '没有可用卡片'}`); continue }
        series = series || out.script.series
        if (i === 0) cover = out.script.pages.find((p) => p.k === 'cover') || null
        points.push(...out.script.pages.filter((p) => p.k === 'point'))
      }
      const seen = new Set<string>()
      let dup = 0
      const uniq = points.filter((p) => {
        // 用完整标题+全部要点+金句做键：截断到 100 字会把不同页误判成重复
        const k = JSON.stringify([p.title, p.body || [], p.quote || ''])
        if (seen.has(k)) { dup++; return false }
        seen.add(k)
        return true
      })
      if (dup) rejectedAll.push(`重复页：${dup} 张与前面完全相同，已去掉`)
      if (!cover && !uniq.length) { setError(errors[0] || '模型没有产出可用卡片'); return }
      const MAX_POINTS = 24
      if (uniq.length > MAX_POINTS) errors.push(`要点共 ${uniq.length} 页，超过 ${MAX_POINTS} 页上限，已保留前 ${MAX_POINTS} 页`)
      // 结尾统一取全文最后一页的金句，不能沿用第 1 块的结尾（那只对应文章前 1/N）
      const tail = paginateFull(doc, title).pages.at(-1)
      const pages: CardPage[] = [
        cover || { k: 'cover', title: (title || '知识卡片').slice(0, 18), sub: `${chunks.length} 个部分 · 全文精读` },
        ...uniq.slice(0, MAX_POINTS),
        { k: 'end', title: '读完了', sub: '收藏这篇，随时重读', quote: tail?.k === 'end' ? tail.quote : undefined }
      ]
      setScript({ series: series || '知识卡片', pages })
      setRejected(rejectedAll)
      if (errors.length) setError(errors.join('；'))
    } catch (err) {
      setError(`生成失败：${err instanceof Error ? err.message : String(err)}`)
    } finally { setBusy(false); setGenStep('') }
  }

  /** 编辑卡片文字 */
  const editPage = (idx: number, patch: Partial<CardPage>): void => {
    if (!script) return
    setExportMsg(''); setPaths([])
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
      // 用内层的实际渲染尺寸（transform:scale 后的 rect）判断溢出：scrollHeight 不受缩放影响，
      // 会把「已等比缩小到页内」的页面误判成溢出并在导出时跳过
      const inner = content?.firstElementChild as HTMLElement | null
      const innerH = inner ? inner.getBoundingClientRect().height : 0
      const innerW = inner ? inner.getBoundingClientRect().width : 0
      if (content && inner && innerH > content.clientHeight + 4) {
        errors.push(`本页内容超出 ${Math.round(innerH - content.clientHeight)}px（需分页或缩短）`)
      }
      if (content && (content.scrollWidth > content.clientWidth + 4 || (inner && innerW > content.clientWidth + 4))) {
        errors.push(`本页内容横向溢出 ${Math.round(Math.max(content.scrollWidth - content.clientWidth, innerW - content.clientWidth))}px（超长单词/表格过宽）`)
      }
      // 缩放原点在左上：若内层顶部被推到内容区上方，说明居中 + overflow 正在裁掉第一段
      if (content && inner && inner.getBoundingClientRect().top < content.getBoundingClientRect().top - 4) {
        errors.push('本页顶部内容被裁切（缩放/居中溢出）')
      }
      // 封面/结尾没有内容区，长标题会把整页撑出画布；根节点 scrollHeight 是最后一道兜底
      if (node.scrollHeight > node.clientHeight + 4) {
        errors.push(`本页内容超出画布 ${Math.round(node.scrollHeight - node.clientHeight)}px（标题或版式过长）`)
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
      // 只在内容区里找「最靠下的叶子」：绝对定位装饰线（column/ticks/frame）与页脚都不参与，
      // 否则装饰线画到页脚下方会把每页都误报成「正文与页脚碰撞」（杂志白主题曾整批被跳过）
      const leafBottom = (): number => {
        if (!content) return -1
        let bottom: number | null = null
        for (const el of Array.from(content.querySelectorAll('*'))) {
          if (el.hasAttribute('data-spacer') || el.getAttribute('aria-hidden') === 'true') continue
          if (el.children.length > 0) continue
          const r0 = el.getBoundingClientRect()
          if (r0.height < 2) continue
          if (bottom === null || r0.bottom > bottom) bottom = r0.bottom
        }
        return bottom === null ? -1 : bottom
      }
      const kind = usingFull ? shownFullPages[i]?.k : script?.pages[i]?.k
      const isFrame = kind === 'cover' || kind === 'end'
      const lastBottom = leafBottom()
      const centered = content?.hasAttribute('data-card-centered') === true
      if (!footer) warnings.push('缺页脚')
      else if (lastBottom >= 0) {
        const gap = footer.getBoundingClientRect().top - lastBottom
        const ratio = gap / H
        if (gap < 12) errors.push('正文与页脚碰撞')
        else if (!isFrame && !centered && ratio > 0.5) warnings.push(`底部空白 ${(ratio * 100).toFixed(0)}%，可考虑合并到相邻页`)
        else if (!isFrame && !centered && ratio > 0.2) warnings.push(`底部空白 ${(ratio * 100).toFixed(0)}%`)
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
      const imgs = Array.from(document.querySelectorAll('[data-card-export] img')) as HTMLImageElement[]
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
  }, [script, themeId, mode, fullPages, theme, brand])

  /** 实测块高与页面容量：字体就绪后重测（回退字体会把高度量错），图片加载后再测一次 */
  useLayoutEffect(() => {
    if (!open || mode !== 'full') return
    let alive = true
    let raf = 0
    const read = (): void => {
      const host = measureHostRef.current
      if (!host || !alive) return
      const heights = new Map<DocBlock, number>()
      for (const el of Array.from(host.querySelectorAll<HTMLElement>('[data-mh]'))) {
        const b = measureBlocks[Number(el.dataset.mh)]
        const h = el.getBoundingClientRect().height
        if (b && h > 0) heights.set(b, h)
      }
      const titleHeights = new Map<string, number>()
      for (const el of Array.from(host.querySelectorAll<HTMLElement>('[data-mt]'))) {
        const idx = Number(el.dataset.mt)
        const t2 = measureTitles[idx]
        const h = el.getBoundingClientRect().height
        if (t2 && h > 0) titleHeights.set(t2, h)
      }
      const capNo = (host.querySelector('[data-cap="no"] [data-card-content]') as HTMLElement | null)?.clientHeight || 0
      const capWith = (host.querySelector('[data-cap="title"] [data-card-content]') as HTMLElement | null)?.clientHeight || 0
      if (capNo < 240) return
      const one = titleHeights.get('量') || 0
      // 图片加载/重渲染会重复触发测量：几何没变时不要 setState（否则会重新分页 + 全量门禁）
      const sig = JSON.stringify([md, themeId, Array.from(heights.values()), capNo, capWith, Array.from(titleHeights.entries()), one])
      if (sig === lastMeasureSig.current) return
      lastMeasureSig.current = sig
      setMeasured({ themeId, m: { blockH: (b) => heights.get(b), capNoTitle: capNo, capWithTitle: capWith || capNo, titleH: (t2) => titleHeights.get(t2), oneLineTitle: one } })
    }
    const schedule = (): void => { cancelAnimationFrame(raf); raf = requestAnimationFrame(read) }
    schedule()
    void document.fonts.ready.then(() => { if (alive) schedule() })
    const host = measureHostRef.current
    const imgs = host ? Array.from(host.querySelectorAll('img')) : []
    for (const img of imgs) {
      if (!img.complete) { img.addEventListener('load', schedule); img.addEventListener('error', schedule) }
    }
    return () => {
      alive = false
      cancelAnimationFrame(raf)
      for (const img of imgs) { img.removeEventListener('load', schedule); img.removeEventListener('error', schedule) }
    }
  }, [open, mode, themeId, measureBlocks, measureTitles])
  // 换模式/主题/文稿后旧的导出结果与门禁结果失效，清掉避免误导（旧 gate 还会让导出误跳页）
  useEffect(() => { setGate({}); setExportMsg(''); setPaths([]); setError(''); setRejected([]); setGenStep('') }, [mode, themeId, title, accentId, brand, md])

  useEffect(() => { onBlockingChange?.(busy || exporting) }, [busy, exporting, onBlockingChange])
  // 卸载时解除父层“进行中”锁：否则异步任务结束后 cardBlockingRef 永远停在 true
  useEffect(() => () => { onBlockingChange?.(false) }, [onBlockingChange])
  // 所有 hooks 之后才允许早退（否则 open 变化时 hook 数量变化会崩）
  if (!open) return null

  /** 导出：逐页 toPng（2x → 2160×2880），门禁有错的页跳过并如实报出 */
  const exportPng = async (): Promise<void> => {
    if (exporting || busy || activeCount === 0) return
    setExporting(true)
    setExportMsg('')
    setPaths([])
    try {
      await document.fonts.ready
      // 导出前等图片解码完再量门禁：图片未加载时高度为 0，门禁会放行而 toPng 拍到被裁的内容
      const imgs = Array.from(document.querySelectorAll('[data-card-export] img')) as HTMLImageElement[]
      await Promise.race([
        Promise.all(imgs.map((img) => (img.complete ? Promise.resolve() : new Promise<void>((res) => {
          img.addEventListener('load', () => res(), { once: true })
          img.addEventListener('error', () => res(), { once: true })
        })))),
        new Promise<void>((res) => setTimeout(res, 6000))
      ])
      const nodes = Array.from({ length: activeCount }, (_, i) => pageRefs.current[i])
      // 导出前现场重测：编辑/切换后 state 里的 gate 可能是旧的
      const liveGate = measureGate()
      setGate(liveGate)
      // 有问题的页不能悄悄跳过：缺页的组图比“导出失败”更难发现（页码/总数仍是整套）
      const blocked = Object.entries(liveGate).filter(([, g]) => g.errors.length > 0)
      if (blocked.length) {
        const detail = blocked.slice(0, 4).map(([i, g]) => `第 ${Number(i) + 1} 页：${g.errors[0]}`).join('；')
        setExportMsg(`有 ${blocked.length} 页未通过检查，已停止导出（${detail}${blocked.length > 4 ? ' 等' : ''}）`)
        return
      }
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
      // 警告要留到最终文案里：进度消息会覆盖中途的 setExportMsg
      const fontWarn = !fontCss
      const seriesName = usingFull ? fullPages.series : (script?.series || '卡片')
      // 文件名带时间戳：换主题重导、同名文章不会再静默覆盖旧文件
      const stamp = new Date().toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).replace(/[\/\s:]/g, '')
      for (let i = 0; i < activeCount; i++) {
        const g = liveGate[i]
        if (exportMsgRef.current) exportMsgRef.current.textContent = `正在渲染 ${i + 1}/${activeCount}…`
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
            failed.push(`第 ${i + 1} 页无法读回尺寸，已按失败处理（${r.path.slice(dirOf(r.path).length + 1)}）`)
          } else failed.push(`第 ${i + 1} 页保存失败：${r.error || '未知错误'}`)
        } catch (err) {
          failed.push(`第 ${i + 1} 页渲染失败：${err instanceof Error ? err.message : String(err)}`)
        }
      }
      setPaths(saved)
      const head = saved.length ? `✓ 已导出 ${saved.length} 张到「图片/Agentic-Island」` : '没有导出任何卡片'
      const warn = fontWarn ? '（⚠ 字体未能内嵌，已用回退字体）' : ''
      setExportMsg(failed.length ? `${head}${warn}；${failed.length} 页跳过（${failed[0]}${failed.length > 1 ? ' 等' : ''}）` : `${head}${warn}`)
    } catch (err) {
      setExportMsg(`导出失败：${err instanceof Error ? err.message : String(err)}`)
    } finally { setExporting(false) }
  }

  const previewScale = 0.27
  /** 卡片工坊固定深色工作室：与主题明暗无关，保证侧栏/输入/标签始终是浅字深底 */
  const studioTokens = { '--ink-l': '0.96', '--ink-2-a': '0.78', '--ink-3-a': '0.6', '--ink-4-a': '0.42', '--fill-l': '0.96', '--line-l': '0.96', '--inset-l': '0.1', '--accent-text-max-l': '1', '--sem-text-max-l': '1', '--accent-l-shift': '0', '--accent1-l-shift': '0', '--on-primary-l': '0.14' } as React.CSSProperties

  // 必须 portal 到 body：否则会继承 MarkdownStudio 亮色编辑模式注入的墨色令牌，深底深字
  return createPortal(
    <BrandCtx.Provider value={brand}>
    <div data-solid onClick={() => { if (!busy && !exporting) onClose() }} style={{ position: 'fixed', inset: 0, zIndex: 270, ...studioTokens, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'oklch(var(--overlay-mask-l) 0.02 var(--ths) / .6)', backdropFilter: 'blur(6px)' }}>
      <motion.div data-card-studio variants={overlayPop} initial="initial" animate="animate" onClick={(e) => e.stopPropagation()} style={{ width: 'min(1060px, 95vw)', height: 'min(820px, 92vh)', display: 'flex', flexDirection: 'column', background: 'oklch(0.19 0.022 var(--ths) / .985)', border: '0.5px solid rgba(255,255,255,.12)', borderRadius: R.overlay, boxShadow: '0 28px 60px -18px rgba(0,0,0,.65)', overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '11px 14px', borderBottom: `0.5px solid ${hairline(0.1)}`, flex: 'none' }}>
          <Wand2 size={14} strokeWidth={2} style={{ color: accentText() }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ ...text.subtitle(), fontSize: 13 }}>知识卡片 · 小红书竖版组图</div>
            <div style={{ ...text.faint(), fontSize: 9.5 }}>1080×1440 高清 · 每页一个知识点 · 文字全部逐字取自原文</div>
          </div>
          <button type="button" className="hv" onClick={() => { if (!busy && !exporting) onClose() }} disabled={busy || exporting} title={exporting ? '导出中，完成后再关闭' : busy ? '生成中，完成后再关闭' : '关闭'} style={{ width: 24, height: 24, padding: 0, border: 'none', background: 'transparent', color: ink(3), cursor: busy || exporting ? 'default' : 'pointer', opacity: busy || exporting ? 0.4 : 1, display: 'grid', placeItems: 'center' }}><X size={14} strokeWidth={2} /></button>
        </div>
        <div className="card-studio-body" style={{ flex: 1, minHeight: 0, display: 'flex' }}>
          <div className="ai-scroll card-studio-side" style={{ width: 268, flex: 'none', borderRight: `0.5px solid ${hairline(0.1)}`, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div>
              <div style={{ ...text.overline(), fontSize: 9, marginBottom: 5 }}>卡片模式</div>
              <Segmented value={mode} onChange={(v) => { if (!exporting && !busy) setMode(v as 'full' | 'brief') }} options={[{ key: 'full', label: '全文分页' }, { key: 'brief', label: '要点卡' }]} style={{ width: '100%', opacity: busy || exporting ? 0.5 : 1, pointerEvents: busy || exporting ? 'none' : undefined }} />
              <div style={{ ...text.faint(), fontSize: 9, lineHeight: 1.5, marginTop: 4, color: pageLimitHit ? sem.warn : undefined }}>
                {mode === 'full' ? `完整原文按章节/篇幅自动分页，一字不删（${fullPages.pages.length} 页）${pageLimitHit ? ` · 超过 60 页上限，仅显示前 ${MAX_FULL_PAGES} 页，请分段生成` : ''}` : 'AI 提炼封面 + 要点 + 结尾（需要模型）'}
              </div>
            </div>
            <div>
              <div style={{ ...text.overline(), fontSize: 9, marginBottom: 5 }}>版式语言</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {CARD_THEMES.map((t) => <Chip key={t.id} active={themeId === t.id} onClick={() => { if (!exporting && !busy) setThemeId(t.id) }} title={t.hint} style={{ fontSize: 10, opacity: busy || exporting ? 0.5 : 1, pointerEvents: busy || exporting ? 'none' : undefined }}>{t.label}</Chip>)}
              </div>
            </div>
            <div>
              <div style={{ ...text.overline(), fontSize: 9, marginBottom: 5 }}>强调色 · 与版式自由组合</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7, alignItems: 'center' }}>
                {ACCENT_PRESETS.map((p) => {
                  const active = accentId === p.id
                  const swatch = p.id === 'auto' ? baseTheme.accent : (baseTheme.mode === 'dark' ? p.dark : p.light)
                  return (
                    <button key={p.id} type="button" title={p.label} aria-label={`强调色 ${p.label}`} disabled={exporting || busy} onClick={() => setAccentId(p.id)}
                      style={{
                        width: 19, height: 19, padding: 0, borderRadius: 999, cursor: exporting || busy ? 'default' : 'pointer',
                        border: active ? `2px solid ${ink(1)}` : `1px solid ${hairline(0.22)}`,
                        boxShadow: active ? `0 0 0 2px ${fill(1)}` : 'none',
                        background: p.id === 'auto' ? `linear-gradient(135deg, ${baseTheme.accent} 50%, ${baseTheme.ink} 50%)` : swatch,
                        display: 'grid', placeItems: 'center', fontSize: 8.5, fontWeight: 800, color: p.id === 'auto' ? 'transparent' : '#fff',
                        opacity: exporting ? 0.5 : 1
                      }}>{p.id === 'auto' ? '' : ''}</button>
                  )
                })}
                <span style={{ fontSize: 9, color: ink(3), marginLeft: 2 }}>{ACCENT_PRESETS.find((p) => p.id === accentId)?.label || '随主题'}</span>
              </div>
            </div>
            <div>
              <div style={{ ...text.overline(), fontSize: 9, marginBottom: 5 }}>页脚署名</div>
              <div style={{ opacity: busy || exporting ? 0.5 : 1, pointerEvents: busy || exporting ? 'none' : undefined }}>
                <Input value={brand} onChange={(v) => { if (!busy && !exporting) setBrand(String(v).slice(0, 18)) }} placeholder="AGENTIC ISLAND" style={{ width: '100%', fontSize: 10 }} />
              </div>
            </div>
            {mode === 'brief' ? (
              <div style={{ display: 'flex', gap: 6 }}>
                <Button sm variant="primary" icon={busy ? Loader2 : Sparkles} onClick={() => void generate()} disabled={busy || exporting || !llmReady} title={!llmReady ? '先在设置里配置模型，或点「示例」预览版式' : '用模型从原文提炼卡片'}>{busy ? (genStep || '编排中…') : 'AI 编排卡片'}</Button>
                <Button sm icon={Wand2} onClick={loadDemo} disabled={busy || exporting} title="不调模型，用原文自动拼一套示例">示例</Button>
              </div>
            ) : (
              <div style={{ fontSize: 9.5, color: ink(3), lineHeight: 1.55 }}>全文模式无需模型：原始图文按页完整排入，可直接导出发布。</div>
            )}
            {mode === 'brief' && !llmReady && <div style={{ fontSize: 9.5, color: sem.warn, lineHeight: 1.5 }}>未配置模型：可用「示例」预览版式，配置后可 AI 编排。</div>}
            {error && <div style={{ fontSize: 10, color: sem.danger, lineHeight: 1.5, ...surface.inset(), padding: '7px 9px' }}>{error}</div>}
            {rejected.length > 0 && (
              <div style={{ fontSize: 9.5, color: sem.warn, lineHeight: 1.5, ...surface.inset(), padding: '7px 9px' }}>
                {rejected.length} 条被拒/调整（逐字红线、长度或页数上限）：
                <div style={{ color: ink(3), marginTop: 3 }}>{rejected.slice(0, 3).join('；')}</div>
              </div>
            )}
            {!usingFull && script && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minHeight: 0 }}>
                <div style={{ ...text.overline(), fontSize: 9 }}>逐页编辑（改动即时生效）</div>
                <div className="ai-scroll" style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 7 }}>
                  {script.pages.map((p, i) => (
                    <div key={i} style={{ ...surface.inset(), padding: 8 }}>
                      <div style={{ fontSize: 9, color: ink(3), marginBottom: 4 }}>{p.k === 'cover' ? '封面' : p.k === 'end' ? '结尾' : `第 ${i + 1} 页`}{gate[i]?.errors.length ? <span style={{ color: sem.danger }}> · {gate[i].errors.length} 个问题</span> : ''}</div>
                      <textarea disabled={busy || exporting} value={p.title} onChange={(e) => editPage(i, { title: e.target.value })} style={{ width: '100%', fontSize: 11, lineHeight: 1.5, color: ink(1), background: 'transparent', border: 'none', outline: 'none', resize: 'none', fontFamily: 'inherit', fontWeight: 700 }} rows={p.k === 'cover' ? 2 : 1} />
                      {p.sub !== undefined && <textarea disabled={busy || exporting} value={p.sub} onChange={(e) => editPage(i, { sub: e.target.value })} style={{ width: '100%', fontSize: 10, lineHeight: 1.5, color: ink(2), background: 'transparent', border: 'none', outline: 'none', resize: 'none', fontFamily: 'inherit' }} rows={1} />}
                      {p.body?.map((item, bi) => (
                        <textarea key={bi} disabled={busy || exporting} value={item} onChange={(e) => editPage(i, { body: p.body!.map((x, j) => (j === bi ? e.target.value : x)) })} style={{ width: '100%', fontSize: 10, lineHeight: 1.5, color: ink(2), background: 'transparent', border: 'none', outline: 'none', resize: 'none', fontFamily: 'inherit', marginTop: 3 }} rows={2} />
                      ))}
                      {p.quote !== undefined && <textarea disabled={busy || exporting} value={p.quote} onChange={(e) => editPage(i, { quote: e.target.value })} style={{ width: '100%', fontSize: 10, lineHeight: 1.5, color: ink(3), background: 'transparent', border: 'none', outline: 'none', resize: 'none', fontFamily: 'inherit', marginTop: 3 }} rows={2} />}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
            <div className="ai-scroll" style={{ flex: 1, minHeight: 0, overflowY: 'auto', background: fill(1), display: 'flex', flexWrap: 'wrap', gap: 14, padding: 16, alignContent: 'flex-start' }}>
              {usingFull ? shownFullPages.map((p, i) => {
                const g = gate[i]
                const badge = g && g.errors.length ? `${g.errors.length} 问题` : g && g.warnings.length ? '注意' : ''
                return (
                  <div key={'f' + i} style={{ width: W * previewScale, height: H * previewScale, flex: 'none', position: 'relative' }}>
                    <div style={{ transform: `scale(${previewScale})`, transformOrigin: 'top left' }}>
                      <ContentArt page={p} theme={theme} series={fullPages.series} n={i + 1} total={shownFullPages.length} />
                    </div>
                    {badge ? <div style={{ position: 'absolute', right: 4, top: 4, fontSize: 9, fontWeight: 700, padding: '2px 7px', borderRadius: 999, background: g!.errors.length ? sem.danger : sem.warn, color: gradient.onPrimary() }}>{badge}</div> : null}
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
                    {badge ? <div style={{ position: 'absolute', right: 4, top: 4, fontSize: 9, fontWeight: 700, padding: '2px 7px', borderRadius: 999, background: g!.errors.length ? sem.danger : sem.warn, color: gradient.onPrimary() }}>{badge}</div> : null}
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
              <span ref={exportMsgRef} className="ai-scroll" style={{ flex: 1, minWidth: 0, fontSize: 10, color: exportMsg.startsWith('✓') && !exportMsg.includes('跳过') ? sem.calm : exportMsg ? sem.warn : ink(3), lineHeight: 1.4, maxHeight: 30, overflowY: 'auto' }}>{exportMsg || (usingFull ? `${fullPages.pages.length} 张 · 全文完整分页 · 导出 2160×2880` : script ? `${script.pages.length} 张 · 导出 2160×2880 高清 PNG` : '尚未生成脚本')}</span>
              {paths.length > 0 && <Button sm icon={FolderOpen} onClick={() => island.shortcutOpen(dirOf(paths[0]))}>打开文件夹</Button>}
              <Button sm variant="primary" icon={exporting ? Loader2 : paths.length ? Check : Download} onClick={() => void exportPng()} disabled={activeCount === 0 || exporting || busy || pageLimitHit}>{exporting ? '导出中…' : activeCount ? `导出 ${activeCount} 张 PNG` : '导出'}</Button>
            </div>
          </div>
        </div>
      </motion.div>
      <div aria-hidden data-card-export style={{ position: 'fixed', left: -99999, top: 0, pointerEvents: 'none' }}>
        {/* 实测度量：两种页面骨架量内容区容量，整列块量真实高度（visibility:hidden 仍参与布局） */}
        {usingFull && (
          <div ref={measureHostRef} data-card-measure style={{ width: W, visibility: 'hidden' }}>
            <div data-cap="no" style={{ width: W, height: H }}>
              <ContentArt page={{ k: 'content', blocks: [], est: 0 }} theme={theme} series="容量" n={2} total={9} />
            </div>
            <div data-cap="title" style={{ width: W, height: H }}>
              <ContentArt page={{ k: 'content', title: '量', blocks: [], est: 0 }} theme={theme} series="容量" n={2} total={9} />
            </div>
            <div style={{ width: contentW, marginLeft: contentPad, fontFamily: fontOf(theme), color: theme.ink }}>
              {measureBlocks.map((b, i) => (
                <div key={i} data-mh={i} style={{ display: 'flow-root' }}><CardBlockView b={b} t={theme} fs={bodyFs} /></div>
              ))}
            </div>
            <div style={{ width: contentW, marginLeft: contentPad, fontFamily: fontOf(theme), color: theme.ink }}>
              {measureTitles.map((t2, i) => (
                <div key={i} data-mt={i} style={{ display: 'flow-root' }}>
                  <h2 style={{ fontSize: theme.serif ? 48 : 44, lineHeight: 1.28, fontWeight: 900, letterSpacing: '-0.015em', margin: 0, overflowWrap: 'anywhere' }}>{t2}</h2>
                </div>
              ))}
            </div>
          </div>
        )}
        {usingFull
          ? shownFullPages.map((p, i) => (
            <ContentArt key={'f' + i} page={p} theme={theme} series={fullPages.series} n={i + 1} total={shownFullPages.length} nodeRef={(node) => { pageRefs.current[i] = node }} />
          ))
          : (script?.pages || []).map((p, i) => (
            <PageArt key={i} page={p} theme={theme} script={script!} n={i + 1} total={script!.pages.length} nodeRef={(node) => { pageRefs.current[i] = node }} />
          ))}
      </div>
    </div>
    </BrandCtx.Provider>, document.body)
}
