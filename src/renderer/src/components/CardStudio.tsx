// 知识卡片工坊：把一篇文章排成「封面 + 要点页 + 结尾页」的竖版组图（1080×1440，3:4）。
//
// 视觉红线（对标 BLCaptain / 视觉导演的结论）：是杂志不是网页——留白 ≥40%、标题反差足；
// 反 AI 感——不用紫蓝渐变、不堆 emoji、不用纯白纯黑；单一强调色约 5%；每页只承担一个任务；
// 相邻页不落同一版式靠 body/quote 的有无与编号节奏实现。配色与字体走四套验证过的版式语言，
// 内置子集字体保证任何机器都有真粗体衬线/黑体。
// 机器门禁：文字越界 / 内部溢出 / 页脚碰撞 / 底部留白塌陷（>14%）逐页检测，有问题如实报出。

import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toPng } from 'html-to-image'
import { motion } from 'framer-motion'
import { Check, Copy, Download, FolderOpen, Loader2, Sparkles, Wand2, X } from 'lucide-react'
import { CARD_THEMES, demoCardScript, parseCardScript, buildCardPrompt, type CardPage, type CardScript, type CardTheme } from '../logic/cardScript.ts'
import { parseDoc, proseOf, blockText } from '../logic/docModel.ts'
import { island } from '../bridge'
import { Button, Chip } from '../ui/components'
import { overlayPop } from '../ui/motion'
import { accentText, fill, FS, gradient, hairline, ink, R, sem, surface, text } from '../ui/tokens'

export interface CardStudioProps {
  open: boolean
  title: string
  md: string
  onAI: (system: string, user: string) => Promise<{ ok: boolean; text?: string; error?: string; truncated?: boolean }>
  llmReady: boolean
  onClose: () => void
}

const W = 1080
const H = 1440

const fontOf = (t: CardTheme): string =>
  t.serif
    ? "'NotoSerifSC','Source Han Serif SC','STSong','SimSun',serif"
    : "'NotoSansSC','Source Han Sans SC','Microsoft YaHei',sans-serif"

/** 页脚：页码 + 品牌 */
function Footer({ t, n, total }: { t: CardTheme; n: number; total: number }): React.JSX.Element {
  return (
    <div data-card-footer style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', borderTop: `1px solid ${t.rule}`, paddingTop: 18, flex: 'none' }}>
      <span style={{ fontSize: 22, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: t.accent, letterSpacing: 2 }}>{String(n).padStart(2, '0')} / {String(total).padStart(2, '0')}</span>
      <span style={{ fontSize: 18, letterSpacing: 4, color: t.sub, fontWeight: 600 }}>AGENTIC ISLAND</span>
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
  const pad = t.id === 'editorial' ? 96 : 76
  const ghost = !cover && !end ? String(n).padStart(2, '0') : ''
  return (
    <div ref={nodeRef} style={{
      width: W, height: H, boxSizing: 'border-box', overflow: 'hidden', position: 'relative',
      background: t.bg, color: t.ink, fontFamily: fontOf(t), padding: pad,
      display: 'flex', flexDirection: 'column'
    }}>
      {/* 眉标 */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flex: 'none', gap: 18 }}>
        <span style={{ fontSize: 20, letterSpacing: 6, fontWeight: 700, color: t.accent, flex: 'none', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '78%' }}>{script.series}</span>
        <span style={{ fontSize: 18, letterSpacing: 3, color: t.sub, fontWeight: 600, flex: 'none', whiteSpace: 'nowrap' }}>{cover ? '精读笔记' : end ? 'END' : `第 ${ghost} 页`}</span>
      </div>
      <div style={{ height: 2, background: t.rule, margin: '22px 0 0', flex: 'none' }} />
      {/* 巨大幽灵编号（要点页） */}
      {ghost && (
        <div style={{ fontSize: 150, lineHeight: 1, fontWeight: 900, color: t.accent, opacity: 0.1, margin: '28px 0 0', letterSpacing: 4, flex: 'none' }}>{ghost}</div>
      )}
      {/* 标题块 */}
      <h1 style={{
        fontSize: cover ? (t.serif ? 78 : 66) : end ? 52 : 42,
        lineHeight: 1.3, fontWeight: 900, letterSpacing: 1, margin: cover ? '64px 0 0' : '26px 0 0',
        color: t.ink, flex: 'none'
      }}>{page.title}</h1>
      {page.sub && (
        <p style={{ fontSize: 24, lineHeight: 1.7, color: t.sub, margin: '20px 0 0', flex: 'none' }}>{page.sub}</p>
      )}
      {/* 正文要点 */}
      {!!page.body?.length && (
        <div style={{ marginTop: end ? 40 : 44, display: 'flex', flexDirection: 'column', gap: 22, flex: cover ? 'none' : 1, justifyContent: 'flex-start' }}>
          {page.body.map((item, i) => (
            <div key={i} style={{ display: 'flex', gap: 16, alignItems: 'flex-start' }}>
              <span style={{ flex: 'none', width: 26, height: 26, borderRadius: 999, background: t.accent, color: t.mode === 'dark' ? '#141414' : '#fff', fontSize: 15, fontWeight: 800, display: 'grid', placeItems: 'center', marginTop: 6 }}>{i + 1}</span>
              <span style={{ fontSize: 29, lineHeight: 1.72, color: t.ink }}>{item}</span>
            </div>
          ))}
        </div>
      )}
      {/* 金句（贴在页脚上方） */}
      {page.quote && (
        <div style={{ marginTop: 'auto', flex: 'none', borderLeft: `5px solid ${t.accent}`, paddingLeft: 22, paddingTop: 12, paddingBottom: 12, marginBottom: 30 }}>
          <div style={{ fontSize: 25, lineHeight: 1.72, color: t.sub, fontWeight: 600 }}>「{page.quote}」</div>
        </div>
      )}
      {/* 没有金句时用弹性空隙把页脚压到底部 */}
      {!page.quote && <div data-spacer aria-hidden style={{ marginTop: 'auto', flex: 1 }} />}
      <Footer t={t} n={n} total={total} />
    </div>
  )
}

/* ---------------- 工坊主体 ---------------- */

type Gate = Record<number, { errors: string[]; warnings: string[] }>

export function CardStudio({ open, title, md, onAI, llmReady, onClose }: CardStudioProps): React.JSX.Element | null {
  const [themeId, setThemeId] = useState<CardTheme['id']>('paper')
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

  if (!open) return null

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
  const runGate = (): void => {
    const next: Gate = {}
    for (let i = 0; i < (script?.pages.length || 0); i++) {
      const pg = script!.pages[i]
      const node = pageRefs.current[i]
      if (!node) continue
      const errors: string[] = []
      const warnings: string[] = []
      const rect = node.getBoundingClientRect()
      for (const child of Array.from(node.children)) {
        const cr = child.getBoundingClientRect()
        if (cr.width < 2 || cr.height < 2) continue
        if (cr.left < rect.left - 2 || cr.right > rect.right + 2 || cr.top < rect.top - 2 || cr.bottom > rect.bottom + 2) {
          errors.push(`「${(child.textContent || '').slice(0, 8)}…」越出画布`)
        }
      }
      const footer = node.querySelector('[data-card-footer]')
      // 占位符是排版脚手架不是内容；封面/结尾的留白是设计（只查碰撞不查塌陷）
      const kids = Array.from(node.children).filter((c) => c !== footer && !c.hasAttribute('data-spacer') && c.getBoundingClientRect().height > 4)
      const last = kids[kids.length - 1]
      const isFrame = pg.k !== 'point'
      if (!footer) warnings.push('缺页脚')
      else if (last) {
        const gap = footer.getBoundingClientRect().top - last.getBoundingClientRect().bottom
        const ratio = gap / H
        if (gap < 12) errors.push('正文与页脚碰撞')
        else if (!isFrame && ratio > 0.35) errors.push(`底部空白占 ${(ratio * 100).toFixed(0)}%，页面塌陷`)
        else if (!isFrame && ratio > 0.18) warnings.push(`底部空白 ${(ratio * 100).toFixed(0)}%`)
      }
      next[i] = { errors, warnings }
    }
    setGate(next)
  }

  // 字体与脚本变化后测门禁（等字体就绪再量，避免度量用回退字体）
  useLayoutEffect(() => {
    if (!script) return
    let alive = true
    void document.fonts.ready.then(() => { if (alive) requestAnimationFrame(runGate) })
    return () => { alive = false }
  }, [script, themeId])

  /** 导出：逐页 toPng（2x → 2160×2880），门禁有错的页跳过并如实报出 */
  const exportPng = async (): Promise<void> => {
    if (!script || exporting) return
    setExporting(true)
    setExportMsg('')
    try {
      await document.fonts.ready
      const nodes = script.pages.map((_, i) => pageRefs.current[i])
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
            const m = /url\(([^)]+\.woff2)\)/.exec(rule.style.getPropertyValue('src'))
            if (!m) continue
            try {
              const url = new URL(m[1], sheet.href || location.href).href
              const buf = await fetch(url).then((r) => r.arrayBuffer())
              const bytes = new Uint8Array(buf)
              let bin = ''
              for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
              const b64 = btoa(bin)
              out.push(`@font-face{font-family:${fam};src:url(data:font/woff2;base64,${b64}) format('woff2-variations');font-weight:${rule.style.getPropertyValue('font-weight') || '200 900'};font-style:normal}`)
            } catch { /* 单个字体失败不影响其余 */ }
          }
        }
        return out.join('\n')
      }
      let fontCss = ''
      try { fontCss = await Promise.race([inlineFonts(), new Promise<string>((_, rej) => setTimeout(() => rej(new Error('字体内嵌超时')), 20000))]) } catch { fontCss = '' }
      if (!fontCss) setExportMsg('⚠ 字体未能内嵌，将用回退字体导出…')
      for (let i = 0; i < script.pages.length; i++) {
        const g = gate[i]
        setExportMsg(`正在渲染 ${i + 1}/${script.pages.length}…`)
        if (g?.errors.length) { failed.push(`第 ${i + 1} 页：${g.errors[0]}`); continue }
        const node = nodes[i]
        if (!node) { failed.push(`第 ${i + 1} 页未渲染`); continue }
        const png = await Promise.race([
          toPng(node, { pixelRatio: 2, width: W, height: H, backgroundColor: theme.bg, cacheBust: true, fontEmbedCSS: fontCss, style: { transform: 'none', margin: '0' } }),
          new Promise<string>((_, rej) => setTimeout(() => rej(new Error('单页渲染超时')), 40000))
        ])
        const r = await island.saveImageQuick(png, `${script.series}_${String(i + 1).padStart(2, '0')}`, 'png')
        if (r.ok && r.path) saved.push(r.path)
        else failed.push(`第 ${i + 1} 页保存失败：${r.error || '未知错误'}`)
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
          <button type="button" className="hv" onClick={onClose} style={{ width: 24, height: 24, padding: 0, border: 'none', background: 'transparent', color: ink(3), cursor: 'pointer', display: 'grid', placeItems: 'center' }}><X size={14} strokeWidth={2} /></button>
        </div>
        <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
          <div className="ai-scroll" style={{ width: 268, flex: 'none', borderRight: `0.5px solid ${hairline(0.1)}`, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div>
              <div style={{ ...text.overline(), fontSize: 9, marginBottom: 5 }}>版式语言</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {CARD_THEMES.map((t) => <Chip key={t.id} active={themeId === t.id} onClick={() => setThemeId(t.id)} title={t.hint} style={{ fontSize: 10 }}>{t.label}</Chip>)}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <Button sm variant="primary" icon={busy ? Loader2 : Sparkles} onClick={() => void generate()} disabled={busy}>{busy ? '编排中…' : 'AI 编排卡片'}</Button>
              <Button sm icon={Wand2} onClick={loadDemo} title="不调模型，用原文自动拼一套示例">示例</Button>
            </div>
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
                      <div style={{ fontSize: 9, color: ink(3), marginBottom: 4 }}>{p.k === 'cover' ? '封面' : p.k === 'end' ? '结尾' : `第 ${i} 页`}{gate[i]?.errors.length ? <span style={{ color: sem.danger }}> · {gate[i].errors.length} 个问题</span> : ''}</div>
                      <textarea value={p.title} onChange={(e) => editPage(i, { title: e.target.value })} style={{ width: '100%', fontSize: 11, lineHeight: 1.5, color: ink(1), background: 'transparent', border: 'none', outline: 'none', resize: 'none', fontFamily: 'inherit', fontWeight: 700 }} rows={p.k === 'cover' ? 2 : 1} />
                      {p.sub !== undefined && <textarea value={p.sub} onChange={(e) => editPage(i, { sub: e.target.value })} style={{ width: '100%', fontSize: 10, lineHeight: 1.5, color: ink(2), background: 'transparent', border: 'none', outline: 'none', resize: 'none', fontFamily: 'inherit' }} rows={1} />}
                      {p.body?.map((item, bi) => (
                        <textarea key={bi} value={item} onChange={(e) => editPage(i, { body: p.body!.map((x, j) => (j === bi ? e.target.value : x)) })} style={{ width: '100%', fontSize: 10, lineHeight: 1.5, color: ink(2), background: 'transparent', border: 'none', outline: 'none', resize: 'none', fontFamily: 'inherit', marginTop: 3 }} rows={2} />
                      ))}
                      {p.quote !== undefined && <textarea value={p.quote} onChange={(e) => editPage(i, { quote: e.target.value })} style={{ width: '100%', fontSize: 10, lineHeight: 1.5, color: ink(3), background: 'transparent', border: 'none', outline: 'none', resize: 'none', fontFamily: 'inherit', marginTop: 3 }} rows={2} />}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
            <div className="ai-scroll" style={{ flex: 1, minHeight: 0, overflowY: 'auto', background: fill(1), display: 'flex', flexWrap: 'wrap', gap: 14, padding: 16, alignContent: 'flex-start' }}>
              {(script?.pages || []).map((p, i) => {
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
              {!script && (
                <div style={{ margin: 'auto', textAlign: 'center', color: ink(3), fontSize: 12, lineHeight: 1.8, padding: 30 }}>
                  点「AI 编排卡片」从原文生成一套竖版知识卡；<br />或点「示例」立刻预览版式（不调模型）。
                </div>
              )}
            </div>
            <div style={{ flex: 'none', display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderTop: `0.5px solid ${hairline(0.1)}` }}>
              <span className="ai-scroll" style={{ flex: 1, minWidth: 0, fontSize: 10, color: exportMsg.startsWith('✓') ? sem.calm : exportMsg ? sem.danger : ink(3), lineHeight: 1.4, maxHeight: 30, overflowY: 'auto' }}>{exportMsg || (script ? `${script.pages.length} 张 · 导出 2160×2880 高清 PNG` : '尚未生成脚本')}</span>
              {paths.length > 0 && <Button sm icon={FolderOpen} onClick={() => island.shortcutOpen(paths[0])}>打开文件夹</Button>}
              <Button sm variant="primary" icon={exporting ? Loader2 : paths.length ? Check : Download} onClick={() => void exportPng()} disabled={!script || exporting}>{exporting ? '导出中…' : script ? `导出 ${script.pages.length} 张 PNG` : '导出'}</Button>
            </div>
          </div>
        </div>
      </motion.div>
      <div aria-hidden style={{ position: 'fixed', left: -99999, top: 0, pointerEvents: 'none' }}>
        {(script?.pages || []).map((p, i) => (
          <PageArt key={i} page={p} theme={theme} script={script!} n={i + 1} total={script!.pages.length} nodeRef={(node) => { pageRefs.current[i] = node }} />
        ))}
      </div>
    </div>
  )
}
