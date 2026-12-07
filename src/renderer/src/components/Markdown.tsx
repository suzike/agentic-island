// 轻量 Markdown 渲染（零依赖）：标题 / 列表 / 围栏代码 / 行内代码 / 粗体。
// 用于计划审阅、Agent 提问等上下文内容，替代生肉 Markdown 文本。
// 另含 Collapsible：长内容默认折叠，可展开/收起。

import { createContext, memo, useContext, useEffect, useMemo, useRef, useState, useLayoutEffect } from 'react'
import { Check, Code2, Copy } from 'lucide-react'
import hljs from 'highlight.js/lib/core'
import katex from 'katex'
import 'katex/dist/katex.min.css'
import javascript from 'highlight.js/lib/languages/javascript'
import typescript from 'highlight.js/lib/languages/typescript'
import json from 'highlight.js/lib/languages/json'
import python from 'highlight.js/lib/languages/python'
import bash from 'highlight.js/lib/languages/bash'
import markdown from 'highlight.js/lib/languages/markdown'
import xml from 'highlight.js/lib/languages/xml'
import css from 'highlight.js/lib/languages/css'
import yaml from 'highlight.js/lib/languages/yaml'
import sql from 'highlight.js/lib/languages/sql'
import cpp from 'highlight.js/lib/languages/cpp'
import matlab from 'highlight.js/lib/languages/matlab'
import powershell from 'highlight.js/lib/languages/powershell'
import { island } from '../bridge'
import { ANNO_KIND_LABEL, isAnnoFence, parseAnno, softJoin } from '../logic/docModel'
import { parseImageTarget, safeUrl } from '../logic/mdHtml'
import { blockToText, isRichBlock, parseBlocks } from '../logic/chat'
import type { Block } from '../types'
import { accent, accentText, fill, hairline, ink, R, semBg, surface, text as typeStyle } from '../ui/tokens'
import './AskProse.css'

for (const [name, lang] of Object.entries({ javascript, typescript, json, python, bash, markdown, xml, css, yaml, sql, cpp, matlab, powershell })) {
  hljs.registerLanguage(name, lang)
}
const HL_ALIAS: Record<string, string> = {
  js: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', py: 'python',
  sh: 'bash', shell: 'bash', zsh: 'bash', md: 'markdown', html: 'xml', htm: 'xml',
  yml: 'yaml', ps1: 'powershell', 'c++': 'cpp', h: 'cpp', m: 'matlab'
}

// 双向链接跳转回调（便签用）：Markdown 提供，Inline 消费；不提供时 [[..]] 按普通文字渲染
const WikiCtx = createContext<((title: string) => void) | null>(null)
// 明暗：light=true 时改用深色文字（配浅色背景，Markdown 工作台明色主题用）
const LightCtx = createContext(false)
/** 阅读纸张/资讯等场景禁止远程图片自动加载（防信标）；便签正文不设限，图片必须显示 */
const NoRemoteImgCtx = createContext(false)

/** 富视觉块渲染器：由问答气泡注入，让本机 Agent（Claude Code / Codex）的 Markdown 回答
 *  也能用 ```island:viz 围栏画图表/卡片。不注入的场景（笔记、资讯、复盘）里围栏按普通代码显示。 */
export const VizCtx = createContext<((block: Block) => React.ReactNode) | null>(null)
/** 批注围栏渲染器：工作台预览注入，把 ```island:anno 围栏画成批注卡（不注入时按普通代码显示） */
export const AnnoCtx = createContext<((raw: string) => React.ReactNode) | null>(null)
// 仅助手气泡启用阅读排版；同一上下文也阻止回复中的远程图片自动加载。
const AnswerCtx = createContext(false)
/** 导出卡模式：隐藏代码工具条、禁用展开等交互（导出图里不该出现 UI 按钮）。 */
export const ExportModeCtx = createContext(false)
const proseTokens = {
  ...typeStyle.body(), fontSize: 13,
  '--ask-secondary': ink(2), '--ask-accent': accentText(), '--ask-tint': semBg(accent(), .1),
  '--ask-fill': fill(2), '--ask-rule': hairline(.14), '--ask-well': surface.inset().background,
  '--ask-radius': `${R.md}px`, '--ask-mono': typeStyle.mono().fontFamily,
  // 视觉块卡面：默认 fill(1)，悬停到 fill(2)（.answer-card 消费）
  '--ask-card': fill(1), '--ask-card-hover': fill(2),
} as React.CSSProperties

export function AnswerProse({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <AnswerCtx.Provider value><div className="ask-prose" style={proseTokens}>{children}</div></AnswerCtx.Provider>
}

// 不设置外部 href/src，只有明确点击（或键盘 Enter）才把 http(s) 交给主进程。
function ExternalLink({ url, label }: { url: string; label: React.ReactNode }): React.JSX.Element {
  return <a role="link" tabIndex={0} title="在浏览器打开" onClick={(event) => { event.stopPropagation(); void island.openExternal(url) }} onKeyDown={(event) => {
    if (event.key === 'Enter') { event.preventDefault(); void island.openExternal(url) }
  }} style={{ color: accentText(.78), textDecoration: 'underline', textUnderlineOffset: '0.16em', cursor: 'pointer', overflowWrap: 'anywhere' }}>{label}</a>
}

/* ---------- 行内：`code`、**bold**、可点击链接、[[双链]] ---------- */
/** 行内 token：转义符优先；链接/图片 URL 允许一层成对括号（Wikipedia 式 `a_(b).png`） */
const INLINE_RE = /(\\[\\`*_{}\[\]()#+.!~|>-]|`[^`\n]+`|\[!\[[^\]]*\]\((?:[^()\n]|\([^()\n]*\))+\)\]\((?:[^()\n]|\([^()\n]*\))+\)|!\[[^\]]*\]\((?:[^()\n]|\([^()\n]*\))+\)|==[a-z]?:(?:[^=\n]|\n(?!\n))+==|==(?:[^=\n]|\n(?!\n))+==|\*\*\*[^*]+\*\*\*|___[^_\n]*\s[^_\n]*___|\*\*[^*]+\*\*|__[^_\n]*\s[^_\n]*__|~~[^~]+~~|\*[^*\n]+\*|(?<![A-Za-z0-9_])_[^_\n]+_(?![A-Za-z0-9_])|\[[^\]]+\]\((?:[^()\n]|\([^()\n]*\))+\)|\[[^\]]+\]\[[^\]]*\]|\[\[[^\]]+\]\]|<https?:\/\/[^>\s]+>|https?:\/\/[^\s)]+|\$[^$\n]+\$)/g
export function Inline({ text }: { text: string }): React.JSX.Element {
  const onWiki = useContext(WikiCtx)
  const lt = useContext(LightCtx)
  const answer = useContext(AnswerCtx)
  const noRemoteImg = useContext(NoRemoteImgCtx)
  const remoteBlocked = (src: string): boolean => (answer || noRemoteImg) && /^https?:/i.test(src)
  const parts = text.split(INLINE_RE).filter(Boolean)
  return (
    <>
      {parts.map((p, i) => {
        // 反斜杠转义：先消费，避免 \* 被后面的强调规则吃掉
        if (p.length === 2 && p[0] === '\\' && /^[\\`*_{}\[\]()#+.!~|>-]$/.test(p[1])) return <span key={i}>{p[1]}</span>
        // 行内图片：剪藏/X 文章常见「文字 ![](url) 文字」或「[![](url)](链接)」
        const wrappedImg = p.match(/^\[!\[([^\]]*)\]\((.*)\)\]\((.*)\)$/)
        if (wrappedImg) {
          const src = safeUrl(parseImageTarget(wrappedImg[2]) || '', true)
          if (src && !remoteBlocked(src)) return <span key={i} style={{ display: 'inline-block', maxWidth: '100%' }}><MdImage src={src} alt={wrappedImg[1]} /></span>
          return <span key={i} style={{ color: 'inherit', opacity: 0.75 }}>[图片：{wrappedImg[1] || '无法显示'}]</span>
        }
        const inlineImg = p.match(/^!\[([^\]]*)\]\((.*)\)$/)
        if (inlineImg) {
          const src = safeUrl(parseImageTarget(inlineImg[2]) || '', true)
          if (src && !remoteBlocked(src)) return <span key={i} style={{ display: 'inline-block', maxWidth: '100%' }}><MdImage src={src} alt={inlineImg[1]} /></span>
          return <span key={i} style={{ color: 'inherit', opacity: 0.75 }}>[图片：{inlineImg[1] || '无法显示'}]</span>
        }
        // 精读划线 ==文字== / ==g:文字==（五色荧光底，与公众号导出同色系）
        const mark = p.match(/^==(?:([a-z]):)?([^=][\s\S]*)==$/)
        if (mark && (!mark[1] || 'ygbpre'.includes(mark[1]))) {
          const bg = mark[1] === 'g' ? '#d8f0cf' : mark[1] === 'b' ? '#d5e7fb' : mark[1] === 'r' ? '#fcd9d4' : mark[1] === 'p' ? '#eadcff' : mark[1] === 'e' ? undefined : '#fff1a8'
          if (mark[1] === 'e') return <strong key={i} style={{ color: lt ? '#b5322a' : accentText(.9), fontWeight: 700 }}><Inline text={mark[2]} /></strong>
          return <mark key={i} style={{ background: bg, color: '#1a1a1a', padding: '0.08em 0.28em', borderRadius: 3, boxDecorationBreak: 'clone', WebkitBoxDecorationBreak: 'clone' }}><Inline text={mark[2]} /></mark>
        }
        if (p.startsWith('$') && p.endsWith('$') && p.length > 2) {
          const expr = p.slice(1, -1)
          // 货币 "$5 and $10" 不进 KaTeX：只把含公式符号/命令的片段当数学
          if (!/[\\^_{}=<>]|\b(?:frac|sqrt|sum|int|lim|alpha|beta|gamma|theta|lambda|mu|sigma|omega|pi)\b/.test(expr)) return <span key={i}>{p}</span>
          try {
            return <span key={i} dangerouslySetInnerHTML={{ __html: katex.renderToString(expr, { displayMode: false, throwOnError: false, maxExpand: 1000 }) }} />
          } catch { return <span key={i}>{p}</span> }
        }
        if (p.startsWith('~~') && p.endsWith('~~'))
          return <s key={i} style={{ opacity: 0.65 }}>{p.slice(2, -2)}</s>
        if (p.startsWith('***') && p.endsWith('***') && p.length > 6)
          return <strong key={i}><i><Inline text={p.slice(3, -3)} /></i></strong>
        if (p.startsWith('___') && p.endsWith('___') && p.length > 6)
          return <strong key={i}><i><Inline text={p.slice(3, -3)} /></i></strong>
        if (/^\[[^\]]+\]\[[^\]]*\]$/.test(p)) return <span key={i}>{p.replace(/^\[([^\]]+)\].*$/, '$1')}</span>
        if (p.startsWith('__') && p.endsWith('__') && p.length > 4)
          return <strong key={i}><Inline text={p.slice(2, -2)} /></strong>
        if (p.startsWith('*') && p.endsWith('*') && !p.startsWith('**'))
          return <i key={i}><Inline text={p.slice(1, -1)} /></i>
        if (p.startsWith('_') && p.endsWith('_') && !p.startsWith('__') && p.length > 2)
          return <i key={i}><Inline text={p.slice(1, -1)} /></i>
        if (p.startsWith('<') && p.endsWith('>') && /^https?:\/\//i.test(p.slice(1, -1)))
          return <ExternalLink key={i} url={p.slice(1, -1)} label={p.slice(1, -1)} />
        const linkMd = p.match(/^\[([^\]]+)\]\((.*)\)$/)
        let linkHref = linkMd ? linkMd[2].trim() : p
        // 支持 [文字](url "title") 与 <url> 形式：标题只作为提示，不进 href
        if (linkMd) {
          linkHref = linkHref.replace(/\s+(?:"[^"]*"|'[^']*'|\([^)]*\))\s*$/, '')
          if (linkHref.startsWith('<') && linkHref.endsWith('>')) linkHref = linkHref.slice(1, -1)
        }
        const rawUrl = linkHref.replace(/[.,;:!?，。；：！？、）】》]+$/, '')
        const url = safeUrl(rawUrl)
        if (url) return <ExternalLink key={i} url={url} label={linkMd ? <Inline text={linkMd[1]} /> : rawUrl} />
        if (linkMd) return <span key={i} style={{ color: 'inherit' }}><Inline text={linkMd[1]} /></span>
        if (onWiki && p.startsWith('[[') && p.endsWith(']]')) {
          const title = p.slice(2, -2).trim()
          return (
            <span key={i} onClick={(event) => { event.stopPropagation(); onWiki(title) }} title="跳到该便签" style={{ color: accentText(.76), background: fill(3), padding: '0 5px', borderRadius: 5, cursor: 'pointer', fontWeight: 600, fontSize: '0.94em' }}>
              🔗 {title}
            </span>
          )
        }
        if (p.startsWith('`') && p.endsWith('`'))
          return (
            <code key={i} style={answer ? undefined : { fontFamily: "ui-monospace,'Cascadia Code',monospace", fontSize: '0.94em', color: lt ? '#b02a5b' : accentText(.74), background: lt ? 'rgba(0,0,0,.06)' : surface.inset().background, padding: '1px 5px', borderRadius: 4 }}>
              {p.slice(1, -1)}
            </code>
          )
        if (p.startsWith('**') && p.endsWith('**'))
          return (
            <strong key={i} style={{ color: lt ? '#111' : ink(1), fontWeight: 700 }}>
              <Inline text={p.slice(2, -2)} />
            </strong>
          )
        // 反斜杠转义：读者不该看到 \* \_ \[ 这类源码
        return <span key={i}>{p.replace(/\\([\\`*_{}\[\]()#+.!~-])/g, '$1')}</span>
      })}
    </>
  )
}

/** 正文图片：加载失败时留下可点击的占位，绝不静默消失（用户会以为内容丢了） */
function MdImage({ src, alt, reader }: { src: string; alt: string; reader?: boolean }): React.JSX.Element {
  const [failed, setFailed] = useState(false)
  useEffect(() => { setFailed(false) }, [src])
  if (failed) {
    return <p style={{ margin: reader ? '12px 0' : '4px 0' }}><ExternalLink url={src} label={alt ? `图片加载失败：${alt}（点击打开原图）` : '图片加载失败（点击打开原图）'} /></p>
  }
  return <img src={src} alt={alt} loading="lazy" style={{ maxWidth: '100%', borderRadius: R.md, margin: reader ? '12px auto' : '4px 0', display: 'block' }} onError={() => setFailed(true)} />
}

/* ---------- 围栏代码块：带一键复制 ---------- */
export function CodeBlock({ code, language }: { code: string; language?: string }): React.JSX.Element {
  const answer = useContext(AnswerCtx)
  const exportMode = useContext(ExportModeCtx)
  const lt = useContext(LightCtx)
  const [status, setStatus] = useState('')
  useEffect(() => {
    if (!status) return
    const timer = setTimeout(() => setStatus(''), 1800)
    return () => clearTimeout(timer)
  }, [status])
  const copy = async (): Promise<void> => {
    // 主进程剪贴板：透明置顶窗失焦时渲染层 writeText 会被拒
    island.clipWriteText(code)
    setStatus('已复制')
  }
  const Icon = status === '已复制' ? Check : Copy
  const button = <button type="button" className={answer ? 'ask-code-copy' : 'code-copy'} aria-label="复制代码" title={status || '复制这段代码'} onClick={(event) => { event.stopPropagation(); void copy() }}
    style={answer ? undefined : { position: 'absolute', top: 5, right: 6, display: 'grid', placeItems: 'center', width: 20, height: 20, padding: 0, border: 'none', borderRadius: 6, background: lt ? 'rgba(0,0,0,.06)' : fill(3), color: lt ? '#2f3b47' : ink(2), cursor: 'pointer' }}>
    <Icon size={12} aria-hidden />{answer && <span aria-live="polite">{status || '复制'}</span>}
  </button>
  const lang = (language || '').trim().split(/\s/)[0].toLowerCase()
  const hlLang = HL_ALIAS[lang] || lang
  // 流式/父层重渲染时不要对同一段代码重复跑 highlight.js
  const highlighted = useMemo(() => {
    if (!answer || !hlLang || !hljs.getLanguage(hlLang)) return null
    try { return hljs.highlight(code, { language: hlLang, ignoreIllegals: true }).value } catch { return null }
  }, [answer, hlLang, code])
  return (
    <div className={answer ? 'ask-code' : 'code-block'} style={answer ? undefined : { position: 'relative', margin: '4px 0' }}>
      {answer && !exportMode && <div className="ask-code-bar"><span><Code2 size={13} aria-hidden />{lang || '代码'}</span>{button}</div>}
      <pre className="ai-scroll" tabIndex={answer ? 0 : undefined} aria-label={answer ? '代码内容' : undefined} style={answer ? undefined : { ...typeStyle.mono(11.5), margin: 0, lineHeight: 1.6, color: lt ? '#2f3b47' : ink(2), background: lt ? 'rgba(0,0,0,.05)' : surface.inset().background, padding: '8px 30px 8px 10px', borderRadius: R.sm, overflowX: 'auto' }}>
        {highlighted ? <code className="hljs" dangerouslySetInnerHTML={{ __html: highlighted }} /> : <code>{code}</code>}
      </pre>
      {!answer && !exportMode && button}
    </div>
  )
}

/** 单元格切分：`\|` 是字面竖线（GFM），首尾竖线只在未转义时剥掉 */
const splitRow = (line: string): string[] =>
  line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'))
const TABLE_ROW_RE = /^\s*\|.*\|\s*$/
const TABLE_LOOSE_ROW_RE = /^\s*[^|]*(?<!\\)\|.*$/
const TABLE_SEP_RE = /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/
/** 表格起始判定：首尾竖线可省略，但省略时要求分隔行带竖线——
 *  否则「…… | ……」后面跟一条 hr 会被误判成表格。 */
const isTableStart = (head: string, sep: string): boolean =>
  TABLE_SEP_RE.test(sep) &&
  (TABLE_ROW_RE.test(head) || (TABLE_LOOSE_ROW_RE.test(head) && sep.includes('|')))
const isTableRow = (line: string): boolean => TABLE_ROW_RE.test(line) || TABLE_LOOSE_ROW_RE.test(line)

/** 批注围栏的只读渲染：便签阅读、资讯、复盘等没有工作台注入器的场景，
 *  把 ```island:anno 的 JSON 画成批注卡——此前这些场景直接显示整块 JSON 代码。
 *  JSON 坏了返回 null，仍按代码块显示（用户能看到并修好，绝不静默丢失）。 */
export function AnnoReadOnly({ raw, reader, light, noRemoteImages }: {
  raw: string
  reader?: boolean
  light?: boolean
  noRemoteImages?: boolean
}): React.JSX.Element | null {
  const anno = parseAnno(raw)
  if (!anno) return null
  const ai = anno.by === 'ai'
  const line = light ? 'rgba(0,0,0,.09)' : hairline(.12)
  const bg = light ? 'rgba(0,0,0,.026)' : fill(1)
  const accentInk = accentText(.82)
  const body = reader ? 13 : 12.5
  return (
    <div style={{ margin: reader ? '14px 0' : '7px 0', padding: reader ? '12px 14px 12px 12px' : '9px 11px 9px 9px', border: `1px solid ${line}`, borderLeft: `3px solid ${accentInk}`, borderRadius: R.sm, background: bg }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 7 }}>
        <span style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: 0.4, color: accentInk, background: semBg(accent(), 0.12), padding: '1px 6px', borderRadius: 4 }}>{ANNO_KIND_LABEL[anno.k]}</span>
        <span style={{ fontSize: 10, color: ink(3) }}>{ai ? 'AI 生成' : '我的批注'}</span>
      </div>
      {anno.q ? (
        <div style={{ borderLeft: `2px solid ${line}`, paddingLeft: 9, margin: '0 0 8px', color: ink(3), fontSize: body, lineHeight: 1.7 }}>「{anno.q}」</div>
      ) : null}
      {anno.t ? <MarkdownImpl text={anno.t} reader={reader} light={light} noRemoteImages={noRemoteImages} /> : null}
      {anno.a ? (
        <div style={{ marginTop: anno.t ? 8 : 0 }}>
          <div style={{ fontSize: 10, fontWeight: 700, color: ink(3), marginBottom: 4 }}>AI 回答</div>
          <MarkdownImpl text={anno.a} reader={reader} light={light} noRemoteImages={noRemoteImages} />
        </div>
      ) : null}
      {anno.items ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          {anno.items.map((it, i) => (
            <div key={i} style={{ display: 'flex', gap: 7, fontSize: body, lineHeight: 1.7, color: ink(2) }}>
              <span style={{ color: accentInk, fontWeight: 700, flex: 'none' }}>{String(i + 1).padStart(2, '0')}</span>
              <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}><Inline text={it} /></span>
            </div>
          ))}
        </div>
      ) : null}
      {anno.terms ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {anno.terms.map((term, i) => (
            <div key={i} style={{ display: 'flex', gap: 8, fontSize: body, lineHeight: 1.65, alignItems: 'baseline' }}>
              <span style={{ flex: 'none', fontWeight: 700, color: light ? '#0f0f14' : ink(1) }}>{term.term}</span>
              <span style={{ color: ink(3), minWidth: 0, overflowWrap: 'anywhere' }}>{term.def}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/* ---------- 块级解析（支持标题1-6 / 列表·任务清单·缩进 / 表格 / 引用 / 代码 / 分割线 / 图片）---------- */
function MarkdownImpl({ text, onWikiLink, reader, light, noRemoteImages, sizeBase }: { text: string; onWikiLink?: (title: string) => void; reader?: boolean; light?: boolean; noRemoteImages?: boolean; /** 阅读模式正文字号（阅读纸张滑块用），标题按同比例缩放 */ sizeBase?: number }): React.JSX.Element {
  const answer = useContext(AnswerCtx)
  const renderViz = useContext(VizCtx)
  const renderAnno = useContext(AnnoCtx)
  const lines = (text || '').replace(/\r\n?/g, '\n').split('\n')
  const out: React.JSX.Element[] = []
  let i = 0
  // YAML frontmatter（剪藏 X/网页常见）不当作正文渲染：否则卡片里会看到 title/source/author 源码
  const fmStart = lines.findIndex((l) => l.trim())
  if (fmStart >= 0 && lines[fmStart].trim() === '---') {
    let close = -1
    for (let j = fmStart + 1; j < Math.min(lines.length, fmStart + 80); j++) {
      if (lines[j].trim() === '---' || lines[j].trim() === '...') { close = j; break }
    }
    const fm = lines.slice(fmStart + 1, close).filter((l) => l.trim())
    const fmOk = fm.some((l) => /^[A-Za-z_][\w-]*\s*:(?!\/\/)/.test(l.trim())) && fm.every((l) => /^[A-Za-z_][\w-]*\s*:(?!\/\/)/.test(l.trim()) || /^\s+/.test(l) || /^[-*]\s+/.test(l.trim()) || l.trim().startsWith('#'))
    if (close > fmStart + 1 && fmOk) i = close + 1
  }
  let key = 0
  let hIdx = 0 // 标题序号（供工作台 TOC 定位滚动）
  // 阅读版排版（v1.5.1 用户反馈「问答字体比其它模块大，没有统一」）：正文对齐设计系统 FS.body(13)，
  // 标题层级保留但收敛（H1 26px 与全岛 15.5px 标题体系脱节是「不统一」的主因）；行距 1.8 保留阅读舒适
  const base = reader ? (sizeBase && sizeBase > 0 ? sizeBase : 13) : 12.5
  const bodyFz = base
  const lh = reader ? 1.8 : 1.65
  const hScale = reader ? base / 13 : 1
  const hFz = (lv: number): number => Math.round((reader ? [20, 17, 15, 13.5, 12.5, 12][lv - 1] : lv <= 2 ? 14 : 12.5) * hScale)
  const hMargin = reader ? '20px 0 9px' : '6px 0 2px'
  // 明暗配色
  const cBody = light ? '#2b2b2b' : ink(1)
  const cHead = light ? '#0f0f14' : ink(1)
  const cPara = light ? '#333' : ink(2)
  const cQuote = light ? '#555' : ink(2)
  const cTh = light ? '#111' : ink(1)
  const cTd = light ? '#333' : ink(2)
  // 与 parseDoc 同序去重批注 id：复制整段围栏后，第二张卡的操作必须命中自己（不能回到第一张）
  const annoSeen = new Set<string>()

  while (i < lines.length) {
    const line = lines[i]

    // 同类、至少等长且独占一行的围栏才闭合：四反引号中的三反引号仍是代码。
    const fence = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/)
    if (fence) {
      const end = new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}[ \\t]*$`)
      const buf: string[] = []
      i++
      while (i < lines.length && !end.test(lines[i])) buf.push(lines[i++])
      if (i < lines.length) i++
      const lang = fence[2].trim().split(/\s/)[0]
      const code = buf.join('\n')
      // ```island:anno：围栏内是批注 JSON。工作台预览注入可编辑渲染器；其余场景
      // （便签阅读 / 资讯 / 复盘）用只读批注卡——此前这里会显示整块 JSON 代码。
      // JSON 坏了仍按代码块显示（用户能看到并修好，绝不静默丢失）
      if (isAnnoFence(lang)) {
        // 无注入器时只有 JSON 真正解析成功才画只读卡；否则落到 CodeBlock（坏 JSON 绝不静默消失）
        const parsedAnno = parseAnno(code)
        let cardCode = code
        if (parsedAnno) {
          const baseId = parsedAnno.id
          let id = baseId
          let n = 1
          while (annoSeen.has(id)) id = `${baseId}-${++n}`
          annoSeen.add(id)
          if (id !== baseId) cardCode = JSON.stringify({ ...parsedAnno, id })
        }
        const card = renderAnno
          ? renderAnno(cardCode)
          : (parsedAnno ? <AnnoReadOnly raw={cardCode} reader={reader} light={light} noRemoteImages={noRemoteImages} /> : null)
        if (card !== null && card !== undefined) { out.push(<div key={key++}>{card}</div>); continue }
      }
      // 问答气泡里的 ```island:viz：围栏内是富块 JSON，交给注入的渲染器；
      // 混入的基础块用 Markdown 降级（解析失败才整体按代码块显示）
      if (answer && renderViz && /^(?:island[:\-])?viz$/i.test(lang)) {
        const viz = parseBlocks(code)
        if (viz?.length) {
          out.push(
            <div key={key++} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {viz.map((block, vi) => (
                <div key={vi}>
                  {isRichBlock(block.t) ? renderViz(block) : <Markdown text={blockToText(block)} />}
                </div>
              ))}
            </div>
          )
          continue
        }
      }
      out.push(<CodeBlock key={key++} language={lang} code={code} />)
      continue
    }
    if (answer && /^(?: {4}|\t)/.test(line) && line.trim()) {
      const buf: string[] = []
      while (i < lines.length && /^(?: {4}|\t)/.test(lines[i])) buf.push(lines[i++].replace(/^(?: {4}|\t)/, ''))
      out.push(<CodeBlock key={key++} code={buf.join('\n')} />)
      continue
    }

    // Setext 标题（标题下方 === / ---）：只对普通段落行生效，不能把 ATX/列表/引用/图片/hr 吞成 H2
    const setextPlain = (v: string): boolean => !/^(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|!\[| {0,3}(`{3,}|~{3,})|[-*_]{3,}\s*$)/.test(v.trim())
    if (line.trim() && setextPlain(line) && i + 1 < lines.length && /^(=+|-+)\s*$/.test(lines[i + 1].trim()) && !/^\s*\|/.test(line)) {
      const lv = lines[i + 1].trim()[0] === '=' ? 1 : 2
      const Heading = `h${lv}` as 'h1' | 'h2'
      out.push(<Heading key={key++} data-mdh={hIdx++} style={answer ? undefined : { color: cHead, fontWeight: 800, fontSize: hFz(lv), lineHeight: 1.3, margin: hMargin }}><Inline text={softJoin([line.trim()])} /></Heading>)
      i += 2
      continue
    }
    // 分割线
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      out.push(<hr key={key++} style={answer ? undefined : { border: 'none', borderTop: `1px solid ${hairline(.18)}`, margin: reader ? '20px 0' : '8px 0' }} />)
      i++
      continue
    }

    // 表格：表头行 + 分隔行(---) + 数据行
    if (i + 1 < lines.length && isTableStart(line, lines[i + 1])) {
      const header = splitRow(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && isTableRow(lines[i])) { rows.push(splitRow(lines[i])); i++ }
      out.push(
        <div key={key++} className="ai-scroll" style={{ overflowX: 'auto', margin: reader ? '12px 0' : '5px 0' }}>
          <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: reader ? 13.5 : 12 }}>
            <thead>
              <tr>{header.map((c, j) => <th key={j} style={{ textAlign: 'left', padding: reader ? '7px 11px' : '4px 8px', borderBottom: '2px solid oklch(0.6 calc(0.1 * var(--cs, 1)) var(--th) / .4)', color: cTh, fontWeight: 700 }}><Inline text={c} /></th>)}</tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri} style={{ background: ri % 2 ? (light ? 'rgba(0,0,0,.025)' : fill(1)) : undefined }}>
                  {r.map((c, j) => <td key={j} style={{ padding: reader ? '7px 11px' : '4px 8px', borderBottom: `1px solid ${light ? 'rgba(0,0,0,.08)' : hairline(.07)}`, color: cTd, verticalAlign: 'top' }}><Inline text={c} /></td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
      continue
    }

    // 图片（src 走协议白名单：LLM/RSS 内容里的远程信标与 javascript: 等一律不渲染）
    const img = line.match(/^!\[([^\]]*)\]\((.*)\)\s*$/)
    if (img) {
      const src = safeUrl(parseImageTarget(img[2]) || '', true)
      if (src && /^https?:/i.test(src) && (answer || noRemoteImages)) {
        out.push(<p key={key++}><ExternalLink url={src} label={img[1] || '查看图片'} /></p>)
      } else if (src) {
        out.push(<MdImage key={key++} src={src} alt={img[1]} reader={reader} />)
      } else out.push(<p key={key++} style={{ color: cQuote, fontSize: bodyFz }}>{img[1] ? `[图片：${img[1]}]` : line}</p>)
      i++
      continue
    }

    // 剪藏正文偶尔保留 HTML <img>：同样走图片渲染，不把标签源码露出来
    const htmlImg = line.match(/^\s*<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>\s*$/i)
    if (htmlImg) {
      const alt = /(?:^|\s)alt=["']([^"']*)["']/i.exec(line)?.[1] || ''
      const src = safeUrl(htmlImg[1], true)
      if (src && /^https?:/i.test(src) && (answer || noRemoteImages)) out.push(<p key={key++}><ExternalLink url={src} label={alt || '查看图片'} /></p>)
      else if (src) out.push(<MdImage key={key++} src={src} alt={alt} reader={reader} />)
      else out.push(<p key={key++} style={{ color: cQuote, fontSize: bodyFz }}>[图片：{alt || '无法显示的图片'}]</p>)
      i++
      continue
    }

    // 引用（可多行）
    if (/^>\s?/.test(line)) {
      const buf2: string[] = []
      while (i < lines.length && /^>\s?/.test(lines[i])) { buf2.push(lines[i].replace(/^>\s?/, '')); i++ }
      out.push(
        <blockquote key={key++} style={answer ? undefined : { borderLeft: `3px solid ${accent(.7, .5)}`, paddingLeft: reader ? 14 : 9, margin: reader ? '12px 0' : '3px 0', color: cQuote, fontStyle: 'italic', lineHeight: lh, fontSize: bodyFz }}>
          {buf2.map((b, j) => <div key={j}><Inline text={b} /></div>)}
        </blockquote>
      )
      continue
    }

    // 标题 1-6
    const h = line.match(/^(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/)
    if (h) {
      const lv = h[1].length
      const Heading = `h${lv}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
      out.push(
        <Heading key={key++} data-mdh={hIdx++} style={answer ? undefined : { color: cHead, fontWeight: lv <= 2 ? 800 : 700, fontSize: hFz(lv), lineHeight: 1.3, margin: hMargin, borderBottom: reader && lv === 1 ? `1px solid ${light ? 'rgba(0,0,0,.12)' : hairline(.2)}` : undefined, paddingBottom: reader && lv === 1 ? 6 : undefined }}>
          <Inline text={h[2]} />
        </Heading>
      )
      i++
      continue
    }

    // 列表（有序/无序/任务清单，按缩进分级）
    const listItem = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/
    const li = line.match(listItem)
    if (li) {
      const ordered = /^\d/.test(li[2])
      const List = ordered ? 'ol' : 'ul'
      const items: React.JSX.Element[] = []
      while (i < lines.length) {
        const m = lines[i].match(listItem)
        if (!m || /^\d/.test(m[2]) !== ordered) break
        const task = m[3].match(/^\[([ xX])\]\s+(.*)/)
        const done = !!task && task[1] !== ' '
        items.push(<li key={i++} style={{ marginInlineStart: Math.min(6, Math.floor(m[1].replace(/\t/g, '  ').length / 2)) * 14, listStyle: task ? 'none' : undefined, textDecoration: done ? 'line-through' : undefined }}>
          {task && <span aria-label={done ? '已完成' : '未完成'} style={{ color: accentText(), marginInlineEnd: 6 }}>{done ? '☑' : '☐'}</span>}
          <Inline text={task ? task[2] : m[3]} />
        </li>)
      }
      out.push(<List key={key++} start={ordered ? parseInt(li[2], 10) : undefined} style={answer ? undefined : { paddingInlineStart: '1.5em', margin: reader ? '8px 0' : '2px 0', lineHeight: lh }}>{items}</List>)
      continue
    }

    // 空行
    if (!line.trim()) { i++; continue }

    // 块公式：$$...$$（可跨行）
    if (line.trim().startsWith('$$')) {
      const start = line.trim().slice(2)
      let rest = ''
      let expr = start
      if (start.includes('$$')) {
        const parts = start.split('$$')
        expr = parts[0]
        rest = parts.slice(1).join('$$').trim()
      }
      i++
      if (!start.includes('$$')) {
        while (i < lines.length && !lines[i].includes('$$')) { expr += '\n' + lines[i]; i++ }
        if (i < lines.length) {
          const parts = lines[i].split('$$')
          expr += '\n' + (parts[0] || '')
          rest = parts.slice(1).join('$$').trim()
          i++
        }
      }
      try {
        out.push(<div key={key++} className="ask-math-block" dangerouslySetInnerHTML={{ __html: katex.renderToString(expr.trim(), { displayMode: true, throwOnError: false, maxExpand: 1000 }) }} />)
      } catch {
        out.push(<p key={key++}>{line}</p>)
      }
      if (rest) out.push(<p key={key++} style={{ color: cBody, fontSize: bodyFz, lineHeight: lh }}>{rest}</p>)
      continue
    }

    // 首行必须消费：单独的 | A | 或残缺 ![ 并非表格/图片，仍是普通段落。
    const buf = [lines[i++].trim()]
    let setextLevel = 0
    while (i < lines.length && lines[i].trim()) {
      const next = lines[i].trim()
      if (/^(=+|-+)$/.test(next)) { setextLevel = next[0] === '=' ? 1 : 2; i++; break }
      if (isTableStart(lines[i], lines[i + 1] || '')) break
      if (/^(?:#{1,6}\s| {0,3}(?:`{3,}|~{3,})|>|!\[|\s*(?:[-*+]|\d+[.)])\s|\s*([-*_])\1{2,}\s*$|\s*\|.*\|\s*$|\s*\$\$)/.test(lines[i])) break
      buf.push(next); i++
    }
    if (setextLevel) {
      const Heading = `h${setextLevel}` as 'h1' | 'h2'
      out.push(<Heading key={key++} data-mdh={hIdx++} style={answer ? undefined : { color: cHead, fontWeight: 800, fontSize: hFz(setextLevel), lineHeight: 1.3, margin: hMargin }}><Inline text={softJoin(buf)} /></Heading>)
    } else {
      out.push(<p key={key++} style={answer ? undefined : { lineHeight: lh, margin: reader ? '9px 0' : '2px 0', fontSize: bodyFz, color: cPara }}>
        <Inline text={softJoin(buf)} />
      </p>)
    }
  }

  return (
    <NoRemoteImgCtx.Provider value={!!noRemoteImages}>
      <LightCtx.Provider value={!!light}>
        <WikiCtx.Provider value={onWikiLink || null}>
          {answer ? <>{out}</> : <div style={{ color: cBody, fontSize: bodyFz, userSelect: 'text', WebkitUserSelect: 'text' }}>{out}</div>}
        </WikiCtx.Provider>
      </LightCtx.Provider>
    </NoRemoteImgCtx.Provider>
  )
}

/* ---------- 可折叠容器：超过 collapsedHeight 时默认折叠 ---------- */
export function Collapsible({ children, collapsedHeight = 120, preview }: { children: React.ReactNode; collapsedHeight?: number; /** 收起态只渲染这一份轻量预览；展开后才挂载完整 children（长文卡片首屏提速） */ preview?: React.ReactNode }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [overflowing, setOverflowing] = useState(false)
  const [open, setOpen] = useState(false)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const check = (): void => { setOverflowing(el.scrollHeight > collapsedHeight + 24) }
    check()
    // 图片/公式是异步长高的：只量一次会把「图片加载后才超高」的卡片判成无需展开
    const ro = new ResizeObserver(check)
    ro.observe(el)
    for (const child of Array.from(el.children)) ro.observe(child)
    return () => ro.disconnect()
  }, [collapsedHeight])

  return (
    <div>
      <div
        ref={ref}
        className="ai-scroll"
        style={{
          // 展开必须真的变高。此前固定 320px，长总结点“展开全部”几乎看不出变化，
          // 用户会以为详情又被收回去了。外层岛面板自己滚动，这里给到 70vh 的上限即可。
          maxHeight: open ? 'min(70vh, 760px)' : collapsedHeight,
          overflowY: open ? 'auto' : 'hidden',
          position: 'relative',
          transition: 'max-height .2s ease'
        }}
      >
        {open ? children : (preview ?? children)}
        {!open && overflowing && (
          <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 34, background: 'linear-gradient(180deg, transparent, oklch(var(--panel-hi-l) calc(0.02 * var(--css, 1)) var(--ths) / .95))', pointerEvents: 'none' }} />
        )}
      </div>
      {overflowing && (
        <button
          type="button"
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => { event.stopPropagation(); setOpen((v) => !v) }}
          style={{ display: 'block', width: '100%', textAlign: 'center', padding: '4px 0 1px', border: 'none', background: 'transparent', color: accentText(0.85), fontFamily: 'inherit', fontSize: 10.5, fontWeight: 600, cursor: 'pointer', userSelect: 'none' }}
        >
          {open ? '收起 ▴' : '展开全部 ▾'}
        </button>
      )}
    </div>
  )
}

// memo：正文未变时不重解析 Markdown——流式回答期间旧消息列表不再每 80ms 全量重渲染
export const Markdown = memo(MarkdownImpl)
