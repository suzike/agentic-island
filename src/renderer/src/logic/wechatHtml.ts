// 公众号投影：文档块 → 公众号编辑器能原样保留的富文本 HTML（全内联样式、压缩输出）。
//
// 依据的是公众号官方排版规范与每天被大量真实粘贴验证过的开源编辑器的做法（见项目记忆 article-publish-pipeline）：
//  · 只认内联样式：<style> / class / id / <script> 一律被删；不设正文的 font-family（官方不建议，平台默认栈以苹方/雅黑为主）
//  · 相邻块标签之间的换行空白会被公众号渲染成一整行高的空白 → 输出里标签之间不留任何空白
//  · 普通段落不用 <pre>（代码块用 section + <br/>）；不用 !important；行高 ≥ 字号；不用固定 px 宽度（装饰短线除外）
//  · 列表的项目符号会被重置 → 每个 li 手写 • / 序号前缀；外链不可点击 → 转成脚注；纯黑 color 会被编辑器吞掉
//  · display:flex 与 float 可用；<svg> 限制多、position 证据矛盾 → 装饰一律用文字与边框画，不依赖它们
// 零运行时依赖（语法高亮由调用方注入）；lintWechatHtml 是同一套规则的静态自检。

import {
  ANNO_KIND_LABEL, blockText, inlineText, parseInline, vizOf, wrapMark,
  type Anno, type AnnoKind, type DocBlock, type InlineToken, type MarkColor
} from './docModel.ts'
import type { Block } from '../types.ts'

/* ---------------- 主题 ---------------- */

export interface WxTheme {
  id: string
  label: string
  hint: string
  mode: 'light' | 'dark'
  /** 整篇底色：深色主题必须自带底色，否则复制到公众号白底后正文不可读 */
  bg: string
  /** 表格斑马纹底色 */
  zebra: string
  /** 正文墨色（不用纯黑：编辑器会吞掉纯黑） */
  ink: string
  /** 唯一强调色 */
  accent: string
  /** 强调色的浅底（引用 / 批注卡 / 要点框） */
  soft: string
  /** 次要文字 */
  mute: string
  /** 规则线 */
  rule: string
  codeBg: string
  codeInk: string
  /** 粗体是否染强调色（美化主题开，素排关） */
  boldAccent: boolean
  /** 圆角档位（素排 0，美化 6–8） */
  radius: number
}

export const WX_THEMES: WxTheme[] = [
  { id: 'plain', bg: '#ffffff', zebra: '#fafafa', label: '原文素排', hint: '忠于原文的素净排版，几乎不加装饰', mode: 'light', ink: '#333333', accent: '#576b95', soft: '#f6f7f9', mute: '#888888', rule: '#e5e5e5', codeBg: '#f5f5f5', codeInk: '#333333', boldAccent: false, radius: 0 },
  { id: 'ink', bg: '#ffffff', zebra: '#fbf8f3', label: '墨白', hint: '纸白 + 朱砂点睛，随笔与长文的默认选择', mode: 'light', ink: '#2b2b2b', accent: '#b5322a', soft: '#faf2f0', mute: '#7a7a7a', rule: '#e6e1d8', codeBg: '#f4f1ea', codeInk: '#3a342b', boldAccent: true, radius: 6 },
  { id: 'amber', bg: '#ffffff', zebra: '#fdfaf4', label: '暖阳', hint: '暖橙强调，温和亲切，适合教程与方法', mode: 'light', ink: '#2f2a24', accent: '#c7650f', soft: '#fdf3e6', mute: '#85796b', rule: '#ece3d6', codeBg: '#f7f2ea', codeInk: '#43392c', boldAccent: true, radius: 8 },
  { id: 'sea', bg: '#ffffff', zebra: '#f8fbfd', label: '青蓝', hint: '沉静青蓝，适合科技与理性分析', mode: 'light', ink: '#26303a', accent: '#1f6f9f', soft: '#edf5fa', mute: '#6f7f8c', rule: '#dde6ec', codeBg: '#f1f5f8', codeInk: '#2c3a46', boldAccent: true, radius: 6 },
  { id: 'pine', bg: '#ffffff', zebra: '#f8fcfa', label: '松绿', hint: '松石绿，清爽克制，适合读书与成长', mode: 'light', ink: '#26302c', accent: '#0e7d5e', soft: '#ebf6f1', mute: '#71827b', rule: '#dce8e2', codeBg: '#f0f6f3', codeInk: '#2b3a34', boldAccent: true, radius: 8 },
  { id: 'noir', bg: '#151515', zebra: '#1a1a1a', label: '墨黑', hint: '近黑底 + 琥珀强调，深色专题质感', mode: 'dark', ink: '#e8e6e1', accent: '#f0b429', soft: '#2a2a2a', mute: '#9c9890', rule: '#3d3b37', codeBg: '#151515', codeInk: '#d6d3cc', boldAccent: true, radius: 6 }
]

export const wxTheme = (id: string | undefined): WxTheme => WX_THEMES.find((t) => t.id === id) || WX_THEMES[0]

/** 划线底色：用纯色不用渐变（公众号深色模式会把文字下方的渐变转成纯色，颜色会失控） */
/** 划线底色（预览选色器与公众号投影共用） */
export const WX_MARK_BG: Record<MarkColor, string> = { y: '#fff1a8', g: '#d8f0cf', b: '#d5e7fb', r: '#fcd9d4', p: '#eadcff', e: '' }

/* ---------------- 精排指令（由 editorial.ts 校验后产出；这里只负责套版） ---------------- */

export interface LayoutPlan {
  kicker?: string
  deck?: string
  /** 在第几个文档块前插入章节头（blockIndex 指向传入的文档块数组） */
  sections?: Array<{ blockIndex: number; number: number; title: string; /** 生成时该块的指纹：正文改动后位置失效即丢弃 */ fp?: string }>
  /** 在第几个文档块后插入引文（text 必须是原文逐字片段） */
  pulls?: Array<{ blockIndex: number; text: string }>
  /** 第几个文档块里的 anchor 加强调（逐字） */
  emph?: Array<{ blockIndex: number; anchor: string }>
  /** 在第几个文档块后插入可视化模块 */
  viz?: Array<{ blockIndex: number; blocks: Block[]; /** 生成时该块的指纹 */ fp?: string }>
  /** 文末划重点 */
  takeaways?: string[]
  /** 文末编者按 / 读后感 */
  editorNote?: string
}

export interface WxOptions {
  theme: WxTheme
  /** 文档标题（正文没有一级标题时用它当题目） */
  title?: string
  /** 杂志结构：封面、章节编号、首字下沉 */
  magazine?: boolean
  plan?: LayoutPlan | null
  meta?: { author?: string; date?: string; minutes?: number }
  /** 带哪些类型的批注；false = 一律不带 */
  annotations?: AnnoKind[] | false
  /** 是否渲染正文里的划线 */
  marks?: boolean
  /** 外链转脚注（公众号文内不可点击） */
  cite?: boolean
  /** 语法高亮注入点：返回**已转义**的 HTML 片段（行间用 <br/>） */
  highlighter?: (code: string, lang: string) => string
}

export interface WxLint {
  ok: boolean
  errors: string[]
  warnings: string[]
  stats: { images: { external: number; inline: number; insecure: number }; links: number; footnotes: number; chars: number; bytes: number; maxDepth: number }
}

export interface WxOutput {
  html: string
  plain: string
  lint: WxLint
  /** 给人看的一句话提示（"2 张外链图片需上传"） */
  notes: string[]
}

/* ---------------- 小工具 ---------------- */

const esc = (s: string): string => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
/** 行内文本转义：顺带把换行归一成空格（多行文案不能把裸换行带进 HTML；代码块的换行走 esc 保真） */
const escLine = (s: string): string => esc(String(s).replace(/\r?\n/g, ' '))

type Style = Record<string, string | number>

const UNITLESS = /^(line-height|font-weight|opacity|z-index|flex|flex-grow|flex-shrink|order)$/

/** 样式对象 → 内联 style 串；数字默认按 px（无单位属性除外） */
function st(o: Style): string {
  return Object.entries(o)
    .filter(([, v]) => v !== '' && v !== undefined && v !== null)
    .map(([k, v]) => `${k}:${typeof v === 'number' ? (UNITLESS.test(k) ? String(v) : `${v}px`) : v}`)
    .join(';')
}

const el = (tag: string, style: Style, inner = '', attrs: Record<string, string> = {}): string => {
  const s = st(style)
  const a = Object.entries(attrs).filter(([, v]) => v !== '' && v !== undefined).map(([k, v]) => ` ${k}="${esc(v)}"`).join('')
  return `<${tag}${a}${s ? ` style="${s}"` : ''}>${inner}</${tag}>`
}
/** 空元素（img 等）：不能写成 <img></img> */
const voidTag = (tag: string, style: Style, attrs: Record<string, string> = {}): string => {
  const a = Object.entries(attrs).map(([k, v]) => (v ? ` ${k}="${esc(v)}"` : '')).join('')
  return `<${tag}${a} style="${st(style)}">`
}
const safeUrl = (u: string): string | null => (/^https?:\/\/[^\s"'<>\\]+$/i.test(u.trim()) ? u.trim() : null)
const safeImage = (u: string): string | null => {
  const v = u.trim()
  if (/^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/i.test(v)) return v
  return safeUrl(v)
}
/** 公众号自己的链接是唯一可以点击的 */
const wxLink = (u: string): boolean => /^https:\/\/mp\.weixin\.qq\.com\//i.test(u.trim())

/* ---------------- 生成器 ---------------- */

interface Ctx {
  t: WxTheme
  o: WxOptions
  footnotes: { title: string; url: string }[]
  stats: { images: { external: number; inline: number; insecure: number }; math: number; footnoted: number }
  emph: Map<number, string[]>
}

function footnote(ctx: Ctx, title: string, url: string): string {
  let n = ctx.footnotes.findIndex((f) => f.url === url) + 1
  if (!n) { ctx.footnotes.push({ title, url }); n = ctx.footnotes.length }
  ctx.stats.footnoted++
  return el('sup', { 'font-size': 12, color: ctx.t.accent, 'line-height': 1 }, `[${n}]`)
}

function countImage(ctx: Ctx, src: string): void {
  if (/^data:/i.test(src)) ctx.stats.images.inline++
  else if (/^http:/i.test(src)) ctx.stats.images.insecure++
  else ctx.stats.images.external++
}

const MONO = 'Menlo,Consolas,monospace'

/** 行内 token → HTML */
function inline(ctx: Ctx, tokens: InlineToken[]): string {
  let s = ''
  for (const t of tokens) {
    if (t.t === 'text') s += escLine(t.v)
    else if (t.t === 'strong') s += el('strong', { color: ctx.t.boldAccent ? ctx.t.accent : ctx.t.ink, 'font-weight': 700 }, inline(ctx, t.inner))
    // CJK 的合成斜体笔画发糊：改用加粗 + 细点下划线，保留强调语义
    else if (t.t === 'em') s += el('em', { 'font-style': 'normal', 'font-weight': 600, 'border-bottom': `1px dotted ${ctx.t.rule}` }, inline(ctx, t.inner))
    else if (t.t === 'del') s += el('span', { 'text-decoration': 'line-through', opacity: 0.6 }, inline(ctx, t.inner))
    else if (t.t === 'mark') {
      const planEmph = t.color === 'e'
      if (ctx.o.marks === false && !planEmph) s += inline(ctx, t.inner)
      // e = 精排强调句：下划线式，不像荧光笔；其余颜色 = 读者的划线
      else if (planEmph) s += el('span', { 'border-bottom': `2px solid ${ctx.t.accent}`, 'font-weight': 600 }, inline(ctx, t.inner))
      // 划线是浅色底：文字必须固定深色，否则 noiro 等深色主题会出现「浅底浅字」看不见
      else s += el('span', { 'background-color': WX_MARK_BG[t.color], color: '#2b2b2b', padding: '0 3px', 'border-radius': 3 }, inline(ctx, t.inner))
    } else if (t.t === 'code') {
      s += el('code', { 'font-size': 14, color: ctx.t.accent, background: ctx.t.codeBg, padding: '2px 5px', 'border-radius': 4, 'font-family': MONO }, esc(t.v))
    } else if (t.t === 'link') {
      const label = inline(ctx, t.inner)
      const url = safeUrl(t.href)
      if (url && wxLink(url)) s += el('a', { color: ctx.t.accent, 'text-decoration': 'none' }, label, { href: url, ...(t.title ? { title: t.title } : {}) })
      else if (url && ctx.o.cite !== false) s += el('span', { 'border-bottom': `1px solid ${ctx.t.rule}` }, label) + footnote(ctx, inlineText(t.inner), url)
      else s += el('span', { color: ctx.t.accent }, label)
    } else if (t.t === 'url') {
      const url = safeUrl(t.v)
      if (url && ctx.o.cite !== false) s += el('span', { 'word-break': 'break-all' }, esc(t.v)) + footnote(ctx, t.v, url)
      else s += el('span', { 'word-break': 'break-all', color: ctx.t.accent }, esc(t.v))
    } else if (t.t === 'wiki') s += el('span', { color: ctx.t.accent }, esc(t.v))
    else if (t.t === 'math') {
      ctx.stats.math++
      s += el('span', { 'font-family': MONO, 'font-size': 14, color: ctx.t.accent }, esc(t.v))
    } else if (t.t === 'img') {
      const src = safeImage(t.src)
      if (src) { countImage(ctx, src); s += voidTag('img', { 'max-width': '100%', 'border-radius': ctx.t.radius }, { src, alt: t.alt }) }
      else s += esc(t.alt)
    }
  }
  return s
}

const PARA: Style = { margin: '0 0 1.25em', 'letter-spacing': '0.4px', 'text-align': 'justify', 'word-break': 'break-word' }
const TEXT: Style = { 'font-size': 16, 'line-height': 1.8 }

function paragraph(ctx: Ctx, text: string, dropCap: boolean): string {
  // 杂志版式：中文正文首行缩进 2 字（段落之间靠间距，缩进提供"书页"节奏）；首字下沉段不重复缩进
  const indent: Style = ctx.o.magazine && !dropCap ? { 'text-indent': '2em' } : {}
  const base: Style = { ...PARA, ...TEXT, color: ctx.t.ink, ...indent }
  const head = text.slice(0, 1)
  if (!dropCap || !/[\u4e00-\u9fffA-Za-z]/.test(head)) return el('p', base, inline(ctx, parseInline(text)))
  // 首字下沉：行高必须 ≥ 字号（官方规范），下沉感用行盒与负边距做
  const cap = el('span', { float: 'left', 'font-size': 72, 'line-height': 1, padding: '8px 10px 0 0', 'font-weight': 700, color: ctx.t.accent }, esc(head))
  return el('p', { ...base, overflow: 'hidden' }, cap + inline(ctx, parseInline(text.slice(1))))
}

function heading(ctx: Ctx, level: number, text: string): string {
  const body = inline(ctx, parseInline(text))
  if (level <= 1) return el('h1', { 'font-size': 22, 'font-weight': 700, 'line-height': 1.4, color: ctx.t.ink, margin: '2em 0 .9em' }, body)
  if (level === 2) return el('h2', { 'font-size': 19, 'font-weight': 700, 'line-height': 1.45, color: ctx.t.ink, margin: '1.8em 0 .7em' }, body)
  return el('h3', { 'font-size': 17, 'font-weight': 700, 'line-height': 1.5, color: ctx.t.ink, margin: '1.6em 0 .55em', 'padding-left': 10, 'border-left': `3px solid ${ctx.t.accent}` }, body)
}

/** 杂志章节头：小号编号标签 + 标题 + 短色条；标题自带序号（一、/第一章/1.）时不重复挂编号 */
function sectionOpen(ctx: Ctx, number: number, title: string): string {
  const numbered = /^\s*(?:第\s*[一二三四五六七八九十百\d]+\s*[章节讲部]|[（(]\s*[一二三四五六七八九十\d]+\s*[）)]|[一二三四五六七八九十]+\s*[、..．]|[0-9]{1,2}\s*[、..．)）]|[0-9]{1,2}\s+)/.test(title)
  return el('section', { margin: '3em 0 1.4em' },
    // 通栏细线 + 左侧大字序号（像杂志章节 opener）；标题自带序号时不重复编号
    el('section', { height: 1, background: ctx.t.rule, 'font-size': 0, 'line-height': 0, margin: '0 0 16px' })
    + el('section', { display: 'flex', 'align-items': 'flex-start' },
      (numbered ? '' : el('section', { 'flex': 'none', width: 62, 'font-size': 40, 'line-height': 1, 'font-weight': 300, color: ctx.t.accent, 'letter-spacing': '-1px' }, String(number).padStart(2, '0')))
      + el('section', { flex: 1, 'min-width': 0, 'font-size': 23, 'font-weight': 700, 'line-height': 1.32, color: ctx.t.ink, 'letter-spacing': '-0.3px' }, inline(ctx, parseInline(title))))
    + el('section', { width: 36, height: 3, background: ctx.t.accent, margin: '14px 0 0' }))
}

function pullQuote(ctx: Ctx, text: string): string {
  return el('section', { margin: '2.2em 8%', 'text-align': 'center' },
    // 装饰引号：行高不能小于字号（官方规范），视觉上的收紧用负外边距做
    el('section', { 'font-size': 40, 'line-height': 1, color: ctx.t.accent, 'font-weight': 700, margin: '-10px 0 0' }, '“')
    + el('section', { 'font-size': 22, 'line-height': 1.65, 'font-weight': 700, color: ctx.t.ink, margin: '8px 0 0', 'letter-spacing': '0.3px' }, escLine(text))
    + el('section', { width: 24, height: 2, background: ctx.t.accent, margin: '16px auto 0' }))
}

const ITEM: Style = { ...TEXT, 'letter-spacing': '0.4px', 'text-align': 'justify' }

function list(ctx: Ctx, b: { ordered: boolean; start: number; items: Array<{ text: string; indent: number; task?: boolean; done?: boolean }> }): string {
  const items = b.items.map((it, n) => {
    const glyph = it.task ? (it.done ? '☑' : '☐') : b.ordered ? `${b.start + n}.` : ['•', '◦', '▪'][Math.min(2, it.indent)]
    const marker = el('span', { display: 'inline-block', width: '1.3em', color: ctx.t.accent, 'font-weight': b.ordered || it.task ? 700 : 400 }, esc(glyph))
    return el('li', { ...ITEM, color: ctx.t.ink, padding: `0 0 .45em ${it.indent * 1.3}em` }, marker + el('span', {}, inline(ctx, parseInline(it.text))))
  }).join('')
  return el(b.ordered ? 'ol' : 'ul', { margin: '0 0 1.25em', padding: 0, 'list-style': 'none' }, items)
}

/** 代码块：section + <br/>（公众号不认普通段落里的 pre）；空格用 &nbsp; 保住缩进 */
function codeBlock(ctx: Ctx, lang: string, code: string): string {
  const known = lang && lang !== 'plaintext'
  const body = ctx.o.highlighter && known ? ctx.o.highlighter(code, lang) : esc(code).replace(/\t/g, '    ').replace(/ {2}/g, '&nbsp;&nbsp;').replace(/\n/g, '<br/>')
  return el('section', { margin: '1.7em 0', 'border-radius': ctx.t.radius + 2, overflow: 'hidden', background: ctx.t.codeBg },
    el('section', { padding: '7px 14px', 'font-size': 12, color: ctx.t.mute, 'letter-spacing': '1px', 'border-bottom': `1px solid ${ctx.t.rule}` }, esc(known ? lang : 'CODE'))
    + el('section', { padding: '12px 14px', 'font-size': 13.5, 'line-height': 1.75, color: ctx.t.codeInk, 'font-family': MONO, 'word-break': 'break-all' }, body))
}

function tableInner(ctx: Ctx, head: string[], rows: string[][], align: Array<'l' | 'c' | 'r'> = [], plain = false): string {
  const side = (j: number): string => (align[j] === 'c' ? 'center' : align[j] === 'r' ? 'right' : 'left')
  // 列数取 max(表头, 各行)：数据行多出的单元格也必须渲染（此前被静默丢弃）
  const cols = Math.max(head.length, ...rows.map((r) => r.length), 1)
  const th = Array.from({ length: cols }, (_, j) => el('th', { padding: '10px 10px', 'text-align': side(j), 'font-weight': 700, 'font-size': 13.5, color: ctx.t.ink, background: ctx.t.soft, 'border-bottom': `2px solid ${ctx.t.ink}` }, inline(ctx, parseInline(head[j] || '')))).join('')
  const trs = rows.map((r, ri) => el('tr', {}, Array.from({ length: cols }, (_, j) => el('td', { padding: '10px', 'text-align': side(j), 'font-size': 14.5, 'border-bottom': `1px solid ${ctx.t.rule}`, 'word-break': 'break-word', ...(ri % 2 ? { background: ctx.t.zebra } : {}) }, inline(ctx, parseInline(r[j] || '')))).join(''))).join('')
  return `<table style="${st({ 'border-collapse': 'collapse', width: '100%', 'font-size': 14, 'line-height': 1.6, color: ctx.t.ink })}"><thead>${el('tr', {}, th)}</thead><tbody>${trs}</tbody></table>`
}

function tableHtml(ctx: Ctx, head: string[], rows: string[][], align: Array<'l' | 'c' | 'r'> = []): string {
  return el('section', { margin: '1.7em 0', 'overflow-x': 'auto' }, tableInner(ctx, head, rows, align))
}

function figure(ctx: Ctx, src: string, alt: string): string {
  const safe = safeImage(src)
  if (!safe) return el('p', { ...PARA, 'font-size': 14, color: ctx.t.mute }, `[图片地址无效：${esc(alt || src.slice(0, 60))}]`)
  countImage(ctx, safe)
  return el('figure', { margin: '1.9em 0', 'text-align': 'center' },
    voidTag('img', { 'max-width': '100%', 'border-radius': ctx.t.radius, display: 'block', margin: '0 auto' }, { src: safe, alt })
    + (alt ? el('figcaption', { 'font-size': 13, color: ctx.t.mute, 'line-height': 1.6, margin: '9px 0 0' }, esc(alt)) : ''))
}

function divider(ctx: Ctx): string {
  if (ctx.t.id === 'plain') return el('section', { margin: '2em 0', 'border-top': `1px solid ${ctx.t.rule}`, 'font-size': 0, 'line-height': 0 })
  return el('section', { margin: '2.2em 0', 'text-align': 'center', 'letter-spacing': '10px', 'font-size': 14, 'line-height': 1.2, color: ctx.t.accent }, '···')
}

function blockquote(ctx: Ctx, lines: string[]): string {
  const body = lines.map((l) => el('p', { margin: '0 0 .35em', 'font-size': 15, 'line-height': 1.85, color: ctx.t.mute, 'text-align': 'justify' }, inline(ctx, parseInline(l)))).join('')
  return el('blockquote', { margin: '1.6em 0', padding: '12px 16px', 'border-left': `3px solid ${ctx.t.accent}`, background: ctx.t.soft, 'border-radius': `0 ${ctx.t.radius}px ${ctx.t.radius}px 0` }, body)
}

/* ---------------- 批注卡 / 可视化模块 ---------------- */

const labelRow = (ctx: Ctx, label: string, extra: Style = {}): string =>
  el('section', { 'font-size': 12, 'letter-spacing': '2px', color: ctx.t.accent, 'font-weight': 700, 'line-height': 1.5, ...extra }, esc(label))

function annoCard(ctx: Ctx, anno: Anno): string {
  const body: string[] = []
  // 批注正文可能是 AI 产出的 Markdown：按行/表格/列表/引用解析成真正的 HTML，
  // 不能把 `- `/`> `/`|` 当字面文本（公众号成文必须与预览一致）
  const text = (s: string, extra: Style = {}): string => {
    const lines = s.split(/\n+/).map((l) => l.trim()).filter(Boolean)
    const out: string[] = []
    let i = 0
    while (i < lines.length) {
      const line = lines[i]
      if (/^\|.*\|$/.test(line) && i + 1 < lines.length && /^\|[\s:|-]+\|$/.test(lines[i + 1])) {
        const rows: string[][] = []
        while (i < lines.length && /^\|.*\|$/.test(lines[i])) {
          rows.push(lines[i].replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim()))
          i++
        }
        const head = rows[0] || []
        const data = rows.slice(2)
        out.push(el('table', { 'border-collapse': 'collapse', width: '100%', 'font-size': 14, 'line-height': 1.7, margin: '0 0 .6em' },
          (head.length ? el('thead', {}, el('tr', {}, head.map((c) => el('th', { 'text-align': 'left', padding: '6px 8px', 'border-bottom': `2px solid ${ctx.t.accent}`, color: ctx.t.ink, 'font-weight': 700 }, inline(ctx, parseInline(c)))).join(''))) : '')
          + el('tbody', {}, data.map((r) => el('tr', {}, r.map((c) => el('td', { 'text-align': 'left', padding: '6px 8px', 'border-bottom': `1px solid ${ctx.t.rule}`, color: ctx.t.ink, 'vertical-align': 'top' }, inline(ctx, parseInline(c)))).join(''))).join(''))))
        continue
      }
      if (/^[-*]\s+/.test(line)) {
        const items: string[] = []
        while (i < lines.length && /^[-*]\s+/.test(lines[i])) { items.push(lines[i].replace(/^[-*]\s+/, '')); i++ }
        out.push(el('section', { margin: '0 0 .5em' }, items.map((it) => bullet('·', it)).join('')))
        continue
      }
      if (/^>\s?/.test(line)) {
        out.push(el('section', { 'font-size': 15, 'line-height': 1.8, color: ctx.t.mute, 'border-left': `2px solid ${ctx.t.rule}`, 'padding-left': '10px', margin: '0 0 .5em' }, inline(ctx, parseInline(line.replace(/^>\s?/, '')))))
        i++
        continue
      }
      if (/^#{1,4}\s+/.test(line)) {
        out.push(el('section', { 'font-size': 16, 'font-weight': 700, 'line-height': 1.7, color: ctx.t.ink, margin: '0 0 .4em' }, inline(ctx, parseInline(line.replace(/^#{1,4}\s+/, '')))))
        i++
        continue
      }
      out.push(el('section', { 'font-size': 15, 'line-height': 1.8, color: ctx.t.ink, 'word-break': 'break-word', margin: '0 0 .5em', ...extra }, inline(ctx, parseInline(line))))
      i++
    }
    return out.join('') || el('section', { 'font-size': 15, 'line-height': 1.8, color: ctx.t.ink, 'word-break': 'break-word', ...extra }, '')
  }

  const bullet = (glyph: string, s: string, extra: Style = {}): string =>
    el('section', { 'font-size': 15, 'line-height': 1.8, color: ctx.t.ink, ...extra }, el('span', { color: ctx.t.accent, 'margin-right': '0.45em' }, glyph) + inline(ctx, parseInline(s)))
  if (anno.q) body.push(el('section', { 'font-size': 14, 'line-height': 1.7, color: ctx.t.mute, margin: '0 0 6px' }, '「' + escLine(anno.q) + '」'))
  if (anno.t) body.push(text(anno.t))
  if (anno.a) body.push(text(anno.a, anno.t ? { 'border-top': `1px dashed ${ctx.t.rule}`, padding: '8px 0 0', margin: '8px 0 0' } : {}))
  if (anno.items?.length) body.push(el('section', { margin: anno.t ? '6px 0 0' : 0 }, anno.items.map((it) => bullet(anno.k === 'todo' ? '☐' : anno.k === 'quotes' ? '❝' : '·', it)).join('')))
  if (anno.terms?.length) body.push(el('section', { margin: anno.t ? '6px 0 0' : 0 }, anno.terms.map((g) => el('section', { 'font-size': 15, 'line-height': 1.8, color: ctx.t.ink }, el('span', { 'font-weight': 700, color: ctx.t.boldAccent ? ctx.t.accent : ctx.t.ink, 'margin-right': '0.45em' }, esc(g.term)) + inline(ctx, parseInline(g.def)))).join('')))
  return el('section', { margin: '1.5em 0 1.9em', padding: '12px 15px 13px', 'border-radius': ctx.t.radius, background: ctx.t.soft, 'border-left': `3px solid ${ctx.t.accent}` },
    labelRow(ctx, `${ANNO_KIND_LABEL[anno.k]}${anno.by === 'ai' ? ' · AI' : ''}`, { margin: '0 0 5px' }) + body.join(''))
}

/** 可视化模块：只用 section / span / table 画，不依赖伪元素与定位 */
function vizModule(ctx: Ctx, blocks: Block[]): string {
  const out: string[] = []
  const CARD: Style = { margin: '1.5em 0 1.9em' }
  for (const b of blocks) {
    const title = b.title ? labelRow(ctx, b.title, { margin: '0 0 8px' }) : ''
    if (b.t === 'callout' && b.text) {
      out.push(el('section', { ...CARD, padding: '16px 18px 17px', 'border-radius': ctx.t.radius + 2, border: `1px solid ${ctx.t.accent}` },
        el('section', { 'font-size': 30, 'line-height': 1, color: ctx.t.accent, 'font-weight': 700, margin: '0 0 2px' }, '“')
        + (b.title ? el('section', { 'font-size': 12.5, 'letter-spacing': '2px', 'font-weight': 700, color: ctx.t.accent, 'line-height': 1.6, margin: '0 0 6px' }, escLine(b.title)) : '')
        + el('section', { 'font-size': 16, 'line-height': 1.82, color: ctx.t.ink, 'font-weight': 600 }, inline(ctx, parseInline(b.text)))))
    } else if (b.t === 'stats' && b.stats?.length) {
      // 数据卡：顶部强调色条 + 大号数字 + 小号单位 + 灰色标签（三级层级，值全部来自原文）
      const cells = b.stats.slice(0, 3).map((s, n) => el('section', { padding: '14px 12px 13px', 'box-sizing': 'border-box', flex: 1, ...(n ? { 'border-left': `1px solid ${ctx.t.rule}` } : {}) },
        el('section', { width: 22, height: 3, background: ctx.t.accent, margin: '0 0 12px' })
        + el('section', { 'font-size': b.stats!.length >= 3 ? 34 : 38, 'font-weight': 700, 'line-height': 1.05, color: ctx.t.accent, 'letter-spacing': '-1px', 'font-variant-numeric': 'tabular-nums', 'white-space': 'nowrap' }, esc(s.value) + (s.unit ? el('span', { 'font-size': 15, 'font-weight': 400, 'margin-left': 3, color: ctx.t.mute, 'letter-spacing': 0 }, esc(s.unit)) : ''))
        + el('section', { 'font-size': 12.5, 'line-height': 1.55, color: ctx.t.mute, margin: '7px 0 0' }, esc(s.label)))).join('')
      out.push(el('section', CARD, title + el('section', { display: 'flex', background: ctx.t.soft, 'border-radius': ctx.t.radius + 2, overflow: 'hidden', border: `1px solid ${ctx.t.rule}` }, cells)))
    } else if (b.t === 'cards' && b.cards?.length) {
      const cards = b.cards.slice(0, 6).map((c) => {
        const num = c.title && /^\d{1,2}$/.test(c.title.trim())
        return el('section', { margin: '0 0 9px', padding: '12px 14px', background: ctx.t.soft, 'border-radius': ctx.t.radius + 2, border: `1px solid ${ctx.t.rule}` },
          el('section', { display: 'flex', 'align-items': 'flex-start' },
            // 序号徽标：autoViz 的列表卡统一用大号数字，视觉上立刻认出「清单」
            el('section', { 'flex': 'none', width: num ? 30 : 4, ...(num ? { 'font-size': 22, 'font-weight': 700, color: ctx.t.accent, 'line-height': 1.2, margin: '0 10px 0 0' } : { height: 18, background: ctx.t.accent, 'border-radius': 2, margin: '5px 12px 0 0' }) }, num ? esc(c.title!.trim()) : '')
            + el('section', { flex: 1, 'min-width': 0 },
              (c.title && !num ? el('section', { 'font-size': 15, 'font-weight': 700, color: ctx.t.ink, 'line-height': 1.55, margin: '0 0 3px' }, escLine(c.title)) : '')
              + (c.text ? el('section', { 'font-size': 15, 'line-height': 1.78, color: ctx.t.ink }, inline(ctx, parseInline(c.text))) : ''))))
      }).join('')
      out.push(el('section', CARD, title + cards))
    } else if (b.t === 'compare' && b.left && b.right) {
      const side = (s: { title?: string; items?: string[] }, hi: boolean): string =>
        el('td', { width: '46%', padding: '11px 12px', 'vertical-align': 'top', border: `1px solid ${ctx.t.rule}`, background: hi ? ctx.t.soft : 'transparent' },
          (s.title ? el('section', { 'font-size': 15, 'font-weight': 700, color: hi ? ctx.t.accent : ctx.t.ink, 'line-height': 1.6, margin: '0 0 5px' }, escLine(s.title || '')) : '')
          + (s.items || []).map((it) => el('section', { 'font-size': 14.5, 'line-height': 1.75, color: ctx.t.ink }, el('span', { color: ctx.t.accent, 'margin-right': '0.35em' }, '·') + inline(ctx, parseInline(it)))).join(''))
      const verdict = b.verdict ? el('tr', {}, el('td', { padding: '6px 4px 0', 'font-size': 14, 'line-height': 1.7, color: ctx.t.mute }, escLine(b.verdict), { colspan: '3' })) : ''
      const vs = el('td', { width: '8%', 'text-align': 'center', 'vertical-align': 'middle', 'font-size': 12, 'letter-spacing': 2, 'font-weight': 700, color: ctx.t.mute }, 'VS')
      out.push(el('section', CARD, title + `<table style="${st({ width: '100%', 'border-collapse': 'separate', 'border-spacing': 0, 'table-layout': 'fixed' })}"><tbody>${el('tr', {}, side(b.left, true) + vs + side(b.right, false))}${verdict}</tbody></table>`))
    } else if (b.t === 'timeline' && b.timeline?.length) {
      // 连续竖线：序号列右边框贯穿每一行（此前每行 13px 断口，看起来像坏掉的列表）
      const rows = b.timeline.map((it, n) => el('section', { display: 'flex' },
        el('section', { 'flex': 'none', width: 40, 'font-size': 16, 'font-weight': 700, color: ctx.t.accent, 'line-height': 1.7, 'font-variant-numeric': 'tabular-nums', 'text-align': 'center', 'border-right': `1px solid ${ctx.t.rule}`, 'padding-right': 8, 'margin-right': 14 }, String(n + 1).padStart(2, '0'))
        + el('section', { 'font-size': 14.5, 'line-height': 1.75, color: ctx.t.ink, padding: '0 0 16px' },
          (it.title ? el('section', { 'font-size': 15.5, 'font-weight': 700, 'line-height': 1.5, margin: '0 0 3px' }, esc(it.title)) : '')
          + el('section', { color: ctx.t.mute }, inline(ctx, parseInline(it.text || '')))))).join('')
      out.push(el('section', CARD, title + rows))
    } else if (b.t === 'table' && b.head?.length) {
      out.push(el('section', CARD, title + tableInner(ctx, b.head, b.rows || [], b.align || [])))
    } else if (b.t === 'chart' && b.data?.length && b.kind === 'bar') {
      // 条形图：纯 CSS 百分比宽度
      const max = Math.max(...b.data.map((d) => Number(d.value) || 0), 1)
      const bars = b.data.slice(0, 8).map((d) => el('section', { display: 'flex', 'align-items': 'center', margin: '0 0 7px' },
        el('section', { 'flex': 'none', width: '34%', 'font-size': 13, color: ctx.t.mute, 'line-height': 1.5, 'padding-right': 8 }, escLine(d.label))
        + el('section', { flex: 1, height: 12, background: ctx.t.rule, 'border-radius': 6, overflow: 'hidden' },
          el('section', { display: 'block', width: `${Math.max(4, Math.round(((Number(d.value) || 0) / max) * 100))}%`, height: 12, background: ctx.t.accent, 'border-radius': 6 }))
        + el('section', { 'flex': 'none', width: 58, 'font-size': 13, 'font-weight': 700, color: ctx.t.ink, 'padding-left': 8, 'line-height': 1.5 }, esc(`${d.value}${b.unit || ''}`)))).join('')
      out.push(el('section', CARD, title + bars))
    } else if (b.t === 'chart' && b.data?.length) {
      // 折线 / 环图：公众号里没有可靠的画法，退化成数据表，不丢信息
      out.push(el('section', CARD, title + tableInner(ctx, ['项目', `数值${b.unit || ''}`], b.data.map((d) => [d.label, String(d.value)]), ['l', 'r'], true)))
    } else if (b.t === 'p' && b.text) {
      out.push(paragraph(ctx, b.text, false))
    } else if ((b.t === 'ul' || b.t === 'steps') && (b.items?.length || b.steps?.length)) {
      out.push(el('section', CARD, title + list(ctx, { ordered: false, start: 1, items: (b.items || (b.steps || []).map((s) => s.label)).map((x) => ({ text: x || '', indent: 0 })) })))
    }
  }
  return out.join('')
}

/* ---------------- 主流程 ---------------- */

/** 把 anchor 包上精排强调标记（复用 docModel 的 wrapMark：切在粗体、行内代码或链接的边界上加不上就放弃，绝不产出裸 ==） */
function markEmph(text: string, anchor: string): string {
  return wrapMark(text, anchor, 'e') ?? text
}

/** 文档字数（汉字 + 西文单词） */
function countWords(blocks: DocBlock[]): number {
  const s = blocks.filter((b) => b.k !== 'plan').map(blockText).join('\n')
  return (s.match(/[\u4e00-\u9fff]/g) || []).length + (s.match(/[A-Za-z0-9]+/g) || []).length
}

/** 可视化块 → 纯文本（剪贴板兜底 / 给模型看） */
function vizPlainText(blocks: Block[]): string {
  return blocks.map((b) => {
    if (b.t === 'callout') return [b.title, b.text].filter(Boolean).join('：')
    if (b.t === 'stats') return (b.stats || []).map((s) => `${s.value}${s.unit || ''} ${s.label}`).join(' · ')
    if (b.t === 'cards') return [b.title, ...(b.cards || []).map((c) => [c.title, c.text].filter(Boolean).join('：'))].filter(Boolean).join('\n')
    if (b.t === 'table') return [b.head?.join(' | '), ...(b.rows || []).map((r) => r.join(' | '))].filter(Boolean).join('\n')
    if (b.t === 'compare') return [[b.left?.title, ...(b.left?.items || [])].filter(Boolean).join('：'), [b.right?.title, ...(b.right?.items || [])].filter(Boolean).join('：'), b.verdict].filter(Boolean).join('\n')
    if (b.t === 'timeline') return (b.timeline || []).map((it) => [it.title, it.text].filter(Boolean).join('：')).join('\n')
    if (b.t === 'chart') return [b.title, ...(b.data || []).map((d) => `${d.label} ${d.value}${b.unit || ''}`)].filter(Boolean).join('\n')
    if (b.t === 'ul') return (b.items || []).map((x) => `- ${x}`).join('\n')
    return b.text || ''
  }).filter(Boolean).join('\n\n')
}

/** 剪贴板的纯文本兜底（text/plain）：公众号只认到纯文本时也不丢内容 */
export function docPlain(blocks: DocBlock[], title: string, annotations: AnnoKind[] | false): string {
  const parts: string[] = []
  const first = blocks.find((b) => b.k !== 'plan' && b.k !== 'anno' && b.k !== 'viz')
  if (title) parts.push(title)
  for (const b of blocks) {
    if (b.k === 'plan') continue
    // 开头的一级标题就是题目，不重复
    if (b === first && b.k === 'h' && b.level === 1 && blockText(b) === title) continue
    if (b.k === 'anno') {
      if (annotations === false || !annotations.includes(b.anno.k)) continue
      const lines = [`${ANNO_KIND_LABEL[b.anno.k]}${b.anno.by === 'ai' ? '（AI）' : ''}：`, b.anno.q ? `「${b.anno.q}」` : '', b.anno.t, b.anno.a, ...(b.anno.items || []).map((x) => `- ${x}`), ...(b.anno.terms || []).map((x) => `${x.term}：${x.def}`)].filter(Boolean)
      parts.push(lines.join('\n'))
      continue
    }
    if (b.k === 'viz') { const text = vizPlainText(vizOf(b.raw)); if (text) parts.push(text); continue }
    if (b.k === 'h') { parts.push(`${'#'.repeat(b.level)} ${b.text}`); continue }
    if (b.k === 'p') { parts.push(b.text); continue }
    if (b.k === 'list') { parts.push(b.items.map((it, n) => `${b.ordered ? `${b.start + n}.` : '-'} ${it.task ? `[${it.done ? 'x' : ' '}] ` : ''}${it.text}`).join('\n')); continue }
    if (b.k === 'quote') { parts.push(b.lines.map((l) => `> ${l}`).join('\n')); continue }
    if (b.k === 'code') { parts.push('```' + (b.lang || '') + '\n' + b.code + '\n' + '```'); continue }
    if (b.k === 'img') { parts.push(/^data:/i.test(b.src) ? `[图片：${b.alt || '内嵌图片'}]` : `![${b.alt}](${b.src})`); continue }
    if (b.k === 'math') { parts.push(`$$${b.tex}$$`); continue }
    if (b.k === 'table') { parts.push([b.head.join(' | '), ...b.rows.map((r) => r.join(' | '))].join('\n')); continue }
    const text = blockText(b)
    if (text) parts.push(text)
  }
  return parts.join('\n\n')
}

export function buildWechat(blocks: DocBlock[], o: WxOptions): WxOutput {
  const t = o.theme
  const ctx: Ctx = { t, o, footnotes: [], stats: { images: { external: 0, inline: 0, insecure: 0 }, math: 0, footnoted: 0 }, emph: new Map() }
  const plan = o.plan || null
  const annos: AnnoKind[] | false = o.annotations === false ? false : (o.annotations || ['note', 'remark', 'ask', 'insight', 'summary', 'quotes', 'glossary', 'todo', 'ai'])
  const out: string[] = []
  const notes: string[] = []

  // 正文自己的一级标题就是题目：跳过位置在前的图层/分隔线/小节标题（TOC、frontmatter 可能插在 H1 前）
  let title = (o.title || '').trim()
  const start = 0
  let titleIndex = -1
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    if (b.k === 'plan' || b.k === 'anno' || b.k === 'viz' || b.k === 'hr') continue
    if (b.k === 'h') { if (b.level === 1) { titleIndex = i; title = blockText(b) || title } continue }
    break
  }
  const words = countWords(blocks)

  if (o.magazine) {
    const meta = [o.meta?.author, o.meta?.date, o.meta?.minutes ? `约 ${o.meta.minutes} 分钟读完` : `${words} 字`].filter(Boolean).join(' · ')
    const cover =
      el('section', { 'letter-spacing': '3px', 'font-size': 12, color: t.accent, 'font-weight': 700, 'line-height': 1.5 }, escLine(plan?.kicker || '长文'))
      + el('section', { 'font-size': 27, 'line-height': 1.35, 'font-weight': 700, color: t.ink, margin: '12px 0 0' }, escLine(title || '未命名文档'))
      + (plan?.deck ? el('section', { 'font-size': 17, 'line-height': 1.75, color: t.mute, margin: '14px 0 0' }, escLine(plan.deck)) : '')
      + el('section', { 'font-size': 13, 'line-height': 1.6, color: t.mute, margin: '16px 0 0' }, esc(meta))
    out.push(el('section', { margin: '0 0 2.4em', 'padding-bottom': '1.7em', 'border-bottom': `1px solid ${t.rule}` }, cover))
  } else if (title) {
    out.push(el('h1', { 'font-size': 22, 'line-height': 1.4, 'font-weight': 700, color: t.ink, margin: '0 0 1.4em', ...(t.id === 'plain' ? {} : { 'text-align': 'center' }) }, esc(title)))
  }

  // 章节头：文章自己的标题优先；精排指令补的章节只落在没有标题的位置；按文档顺序统一编号
  const openers = new Map<number, string>()
  let droppedOpeners = 0
  for (const s of plan?.sections || []) {
    if (s.blockIndex < start) { droppedOpeners++; continue }
    openers.set(s.blockIndex, s.title)
  }
  if (o.magazine) for (let i = start; i < blocks.length; i++) { if (i === titleIndex) continue; const hb = blocks[i]; if (hb.k === 'h' && hb.level <= 2) openers.set(i, blockText(hb)) }
  const secNo = new Map([...openers.keys()].sort((a, b) => a - b).map((i, n) => [i, n + 1]))
  // 同一块可以有多条引文：数组按序渲染（Map 会让后者覆盖前者）
  const pullsAt = (i: number): NonNullable<LayoutPlan['pulls']> => (o.magazine ? (plan?.pulls || []) : []).filter((p) => p.blockIndex === i)
  // 同一块可以有多组可视化：数组按序渲染（Map 会让后者覆盖前者）
  const vizAt = (i: number): NonNullable<LayoutPlan['viz']> => (plan?.viz || []).filter((v) => v.blockIndex === i)
  for (const e of plan?.emph || []) {
    if (!ctx.emph.has(e.blockIndex)) ctx.emph.set(e.blockIndex, [])
    ctx.emph.get(e.blockIndex)!.push(e.anchor)
  }

  // 同一块可以有多条引文：按「块号+文本」去重，不能只保留每块第一条
  const pulled = new Set<string>()
  // 杂志模式下，封面后的第一段正文是导语段：享有首字下沉
  let afterOpener = o.magazine === true
  for (let i = start; i < blocks.length; i++) {
    if (i === titleIndex) continue
    const b = blocks[i]
    if (b.k === 'plan') continue
    if (b.k === 'anno') { if (annos && annos.includes(b.anno.k)) out.push(annoCard(ctx, b.anno)); continue }
    if (b.k === 'viz') { out.push(vizModuleOrCode(ctx, b.raw)); continue }

    const opener = o.magazine ? openers.get(i) : undefined
    let skipHeading = false
    if (opener !== undefined) { out.push(sectionOpen(ctx, secNo.get(i) || 1, opener)); afterOpener = true; if (b.k === 'h') skipHeading = true }

    switch (b.k) {
      case 'h': if (!skipHeading) out.push(heading(ctx, b.level, b.text)); afterOpener = false; break
      case 'p': {
        let text = b.text
        for (const anchor of ctx.emph.get(i) || []) text = markEmph(text, anchor)
        out.push(paragraph(ctx, text, o.magazine === true && afterOpener && b.text.length >= 40))
        afterOpener = false
        break
      }
      case 'list': out.push(list(ctx, b)); afterOpener = false; break
      case 'quote': out.push(blockquote(ctx, b.lines)); afterOpener = false; break
      case 'code': out.push(codeBlock(ctx, b.lang, b.code)); afterOpener = false; break
      case 'table': out.push(tableHtml(ctx, b.head, b.rows, b.align)); afterOpener = false; break
      case 'img': out.push(figure(ctx, b.src, b.alt)); afterOpener = false; break
      case 'hr': out.push(divider(ctx)); break
      case 'math':
        out.push(el('section', { margin: '1.4em 0', padding: '10px 12px', background: t.codeBg, 'border-radius': t.radius, 'font-size': 14, 'line-height': 1.6, color: t.accent, 'font-family': MONO, 'overflow-x': 'auto' }, escLine(b.tex)))
        ctx.stats.math++
        afterOpener = false
        break
    }

    for (const v of vizAt(i)) if (v.blocks.length) out.push(vizModule(ctx, v.blocks))
    for (const pull of pullsAt(i)) {
      const key = `${i}|${pull.text}`
      if (o.magazine && !pulled.has(key)) { out.push(pullQuote(ctx, pull.text)); pulled.add(key) }
    }
  }

  if (o.magazine && plan?.takeaways?.length) {
    const items = plan.takeaways.map((s, n) => el('section', { 'font-size': 15.5, 'line-height': 1.8, color: t.ink, margin: '0 0 10px' },
      el('span', { color: t.accent, 'margin-right': '0.5em', 'font-weight': 700, 'font-variant-numeric': 'tabular-nums' }, String(n + 1).padStart(2, '0')) + inline(ctx, parseInline(s)))).join('')
    out.push(el('section', { margin: '2.6em 0 .4em', padding: '18px 20px 20px', background: t.soft, 'border-radius': t.radius + 2, 'border-top': `3px solid ${t.accent}` },
      labelRow(ctx, '划重点', { margin: '0 0 10px', 'font-size': 13, 'letter-spacing': '4px' })
      + items
      + el('section', { 'font-size': 13, 'line-height': 1.6, color: t.mute, margin: '4px 0 0' }, '收藏这篇，下次直接照着做')))
  }
  if (o.magazine && plan?.editorNote) {
    out.push(el('section', { margin: '2em 0 .4em', 'padding-top': '1.2em', 'border-top': `1px solid ${t.rule}` },
      labelRow(ctx, '编者按', { margin: '0 0 6px' })
      + el('section', { 'font-size': 15, 'line-height': 1.85, color: t.mute, 'text-align': 'justify' }, inline(ctx, parseInline(plan.editorNote)))))
  }
  if (ctx.footnotes.length) {
    const items = ctx.footnotes.map((f, n) => el('section', { 'font-size': 13.5, 'line-height': 1.7, color: t.mute, margin: '6px 0 0', 'padding-left': 20, 'text-indent': -20, 'word-break': 'break-word' },
      el('span', { color: t.accent, 'margin-right': '0.5em', 'font-weight': 600 }, `[${n + 1}]`) + esc(f.title && f.title !== f.url ? `${f.title}：` : '') + esc(f.url))).join('')
    out.push(el('section', { margin: '2.6em 0 .2em', 'padding-top': '1.2em', 'border-top': `1px solid ${t.rule}` },
      labelRow(ctx, '参考链接', { 'font-size': 13, color: t.mute }) + items))
  }

  // 深色主题整篇自带底色（公众号白底上否则不可读）；浅色主题保持透明，交给公众号页面背景
  const rootStyle: Style = { 'letter-spacing': '0.4px', color: t.ink }
  if (t.mode === 'dark') { rootStyle.background = t.bg; rootStyle.padding = '20px 16px' }
  const html = el('section', rootStyle, out.join(''))
  const lint = lintWechatHtml(html)
  if (droppedOpeners) notes.push(`${droppedOpeners} 个章节指令落在题目块上，已并入刊头`)
  if (lint.stats.images.external || lint.stats.images.insecure) notes.push(`${lint.stats.images.external + lint.stats.images.insecure} 张外链图片公众号不认，需在编辑器里重新插入`)
  if (lint.stats.images.inline) notes.push(`${lint.stats.images.inline} 张内嵌图片，粘贴后请确认公众号已上传`)
  if (ctx.stats.footnoted) notes.push(`${ctx.stats.footnoted} 个链接已转为脚注（公众号内不可点击）`)
  if (ctx.stats.math) notes.push(`${ctx.stats.math} 处公式按源码显示（公众号不支持公式）`)
  return { html, plain: docPlain(blocks, title, annos), lint, notes }
}

function vizModuleOrCode(ctx: Ctx, raw: string): string {
  const rich = vizOf(raw)
  return rich.length ? vizModule(ctx, rich) : codeBlock(ctx, 'plaintext', raw)
}

/* ---------------- 兼容性自检 ---------------- */

const ALLOWED_TAGS = new Set(['section', 'span', 'p', 'strong', 'b', 'em', 'i', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'code', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'figure', 'figcaption', 'img', 'sup', 'br', 'a'])
const ALLOWED_ATTRS = new Set(['style', 'src', 'alt', 'href', 'title', 'colspan'])
const VOID_TAGS = new Set(['img', 'br'])
/** 公众号会剥离、或各版本行为不一致的样式属性：输出里出现即判失败 */
const BANNED_PROPS = new Set(['position', 'z-index', 'content', 'filter', 'mix-blend-mode', 'transform', 'display-grid'])

/** 静态自检：标签/属性/样式白名单、行高≥字号、标签间空白、纯黑色、嵌套深度、统计 */
export function lintWechatHtml(html: string): WxLint {
  const errors: string[] = []
  const warnings: string[] = []
  const stats = { images: { external: 0, inline: 0, insecure: 0 }, links: 0, footnotes: 0, chars: 0, bytes: 0, maxDepth: 0 }
  const seen = new Set<string>()
  const fail = (msg: string): void => { if (!seen.has(msg)) { seen.add(msg); errors.push(msg) } }

  // 标签之间的空白会被公众号渲染成一整行高
  // 只抓「纯空白且含换行的文本节点」：块间零空白是生成器的铁律，而行内元素之间的普通词间空格是合法内容
  let gaps = 0
  for (const tm of html.matchAll(/>([^<]*)</g)) if (/^\s+$/.test(tm[1]) && tm[1].includes('\n')) gaps++
  if (gaps) fail(`标签之间存在 ${gaps} 处含换行的空白节点，公众号会把它渲染成空行`)
  if (/\n/.test(html)) fail('HTML 中含有换行')
  // class/id 只在真实标签的属性位才算违规：正文文字里讨论「class=box」是合法内容（属性白名单循环会拦真正的属性）
  if (/<(style|script|pre|iframe)[\s>]/i.test(html)) fail('含有 <style> / <script> / <pre> / <iframe> 标签')

  const stack: { tag: string; fs: number; lh: number }[] = []
  const tagRe = /<(\/?)([a-z0-9]+)([^>]*)>/gi
  let m: RegExpExecArray | null
  while ((m = tagRe.exec(html))) {
    const tag = m[2].toLowerCase()
    const attrs = m[3] || ''
    if (m[1]) {
      const top = stack.pop()
      if (!top || top.tag !== tag) fail(`标签嵌套不匹配：/${tag}`)
      continue
    }
    if (!ALLOWED_TAGS.has(tag)) fail(`公众号不支持的标签 <${tag}>`)
    for (const am of attrs.matchAll(/([a-zA-Z-]+)(?:="[^"]*")?/g)) if (!ALLOWED_ATTRS.has(am[1].toLowerCase())) fail(`属性 ${am[1]} 会被公众号剥离`)
    const style = /style="([^"]*)"/.exec(attrs)?.[1] || ''
    let fs = 0
    let lhRaw = ''
    for (const decl of style.split(';')) {
      const cut = decl.indexOf(':')
      if (cut < 0) continue
      const prop = decl.slice(0, cut).trim().toLowerCase()
      const val = decl.slice(cut + 1).trim()
      if (BANNED_PROPS.has(prop) || (prop === 'display' && /grid/.test(val))) fail(`样式属性不被公众号支持：${prop}`)
      if (/!important/i.test(val)) fail('不能使用 !important')
      if (prop === 'text-align' && /^(start|end)$/.test(val)) fail('text-align 不能用 start/end')
      if (/var\(|calc\(|expression\(/i.test(val)) fail(`样式值不被支持：${val}`)
      if (prop === 'color' && /^(#000(?:000)?|black|rgba?\(0,\s*0,\s*0(?:,\s*1)?\))$/i.test(val)) fail('纯黑色 color 会被公众号编辑器吞掉')
      const wm = /^(\d+)px$/.exec(val)
      if (prop === 'width' && wm && Number(wm[1]) > 64) fail(`固定像素宽度 ${val}（应使用百分比）`)
      if (prop === 'font-size' && /^[\d.]+px$/.test(val)) fs = Number.parseFloat(val)
      if (prop === 'line-height') lhRaw = val
      if (prop === 'font-family' && tag !== 'code' && !/monospace/i.test(val)) warnings.push('正文设置了 font-family（公众号官方不建议）')
    }
    // 行高必须不小于字号（官方规范）：无单位的行高按本元素字号换算
    const lh = /^[\d.]+$/.test(lhRaw) ? Number.parseFloat(lhRaw) * (fs || 16) : Number.parseFloat(lhRaw)
    if (fs && lhRaw && lh + 0.01 < fs) fail(`行高小于字号（${tag}：${lhRaw} 对 ${fs}px）`)
    if (tag === 'img') {
      const src = /src="([^"]*)"/.exec(attrs)?.[1] || ''
      if (/^data:/i.test(src)) stats.images.inline++
      else if (/^http:/i.test(src)) stats.images.insecure++
      else stats.images.external++
    }
    if (tag === 'a') stats.links++
    if (tag === 'sup') stats.footnotes++
    if (!VOID_TAGS.has(tag)) stack.push({ tag, fs, lh })
    stats.maxDepth = Math.max(stats.maxDepth, stack.length)
  }
  if (stack.length) fail('存在未闭合的标签')
  if (stats.maxDepth > 10) fail(`嵌套深度 ${stats.maxDepth} 层，超过公众号的 10 层上限`)
  stats.chars = html.length
  stats.bytes = new TextEncoder().encode(html).length
  return { ok: errors.length === 0, errors, warnings, stats }
}
