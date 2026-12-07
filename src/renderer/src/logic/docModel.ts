// 精读 / 精排 / 发布共用的文档模型：把 Markdown 解析成「文档块」。
//
// 设计原则：原文是唯一的真相。批注、可视化、精排指令都是围绕原文的图层：
//  · 划线      正文里的 ==文字==（可带颜色前缀：==g:金句== ==b:疑问== ==r:反对== ==p:灵感==）
//  · 批注卡    ```island:anno 围栏（JSON）；围栏在源文里的物理位置就是锚点——紧跟在被批注的段落之后
//  · 可视化块  ```island:viz 围栏（沿用问答富块的七种块协议）
//  · 精排指令  ```island:plan 围栏（AI 产出的排版指令层，不渲染、不改原文）
//
// 本文件没有非 TS 的运行时依赖，被 scripts/test-publish-doc.ts 用 raw node 直接加载；
// 行内解析保留「纯文本下标 → 源文下标」的映射，批注划线与 AI 逐字锚点都靠它落回原文。

import type { Block } from '../types.ts'
import { parseImageTarget } from './mdHtml.ts'
import { parseBlocks } from './chat.ts'

/* ---------------- 批注 ---------------- */

export type MarkColor = 'y' | 'g' | 'b' | 'r' | 'p' | 'e'

/** 批注类型：读者（或 AI）在文章里留下的各种精读产物 */
export type AnnoKind = 'note' | 'remark' | 'ask' | 'insight' | 'summary' | 'quotes' | 'glossary' | 'todo' | 'ai'

export interface GlossTerm { term: string; def: string }

export interface Anno {
  /** 稳定 id：划线与批注卡互跳、编辑/删除时在源文里定位围栏 */
  id: string
  k: AnnoKind
  /** 被批注的原句（卡片上回显；正文里的划线由 ==…== 独立承担） */
  q?: string
  /** 批注正文（Markdown） */
  t?: string
  /** k='ask'：AI 的回答（Markdown） */
  a?: string
  /** k='quotes' / 'todo'：条目 */
  items?: string[]
  /** k='glossary'：术语表 */
  terms?: GlossTerm[]
  /** 谁写的：me=我的批注；ai=AI 生成（视觉上区分「读者的话」与「AI 的话」） */
  by?: 'me' | 'ai'
  /** 创建时间戳 */
  at?: number
}

export const ANNO_KINDS: AnnoKind[] = ['note', 'remark', 'ask', 'insight', 'summary', 'quotes', 'glossary', 'todo', 'ai']

/** 需要 AI 的批注类型（右键菜单据此决定没配模型时哪些项置灰） */
export const ANNO_KIND_LABEL: Record<AnnoKind, string> = {
  note: '笔记', remark: '备注', ask: '提问', insight: '读后感', summary: '小结',
  quotes: '金句', glossary: '术语', todo: '待办', ai: 'AI 批注'
}

/** e = 精排指令生成的强调句（下划线式），与读者手动画的划线区分 */
export const MARK_LABEL: Record<MarkColor, string> = { y: '重点', g: '认同', b: '疑问', r: '反对', p: '灵感', e: '强调' }

export const FENCE_ANNO = 'island:anno'
/** 批注围栏语言名（容忍 anno / island-anno / island:anno 大小写变体）：预览与解析共用同一判定 */
export const isAnnoFence = (lang: string): boolean => /^(?:island[:\-])?anno$/i.test(lang.trim())
export const FENCE_VIZ = 'island:viz'
export const FENCE_PLAN = 'island:plan'

const F = '```'

export function newAnnoId(): string {
  return 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
}

/** 内容哈希：手写的批注围栏没有 id 时用它兜底——同一个围栏每次解析得到同一个 id，编辑/删除才能定位 */
function stableId(parts: unknown[]): string {
  const s = JSON.stringify(parts)
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return 'h' + (h >>> 0).toString(36)
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined)
const strList = (v: unknown, max: number): string[] | undefined => {
  if (!Array.isArray(v)) return undefined
  const out = v.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean).slice(0, max)
  return out.length ? out : undefined
}

/** 批注围栏里的 JSON → Anno：防御式取值，畸形字段置空、未知类型退化为笔记，永不抛错 */
export function parseAnno(raw: string): Anno | null {
  let obj: unknown
  try { obj = JSON.parse(raw) } catch { return null }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
  const o = obj as Record<string, unknown>
  const k = (typeof o.k === 'string' && ANNO_KINDS.includes(o.k as AnnoKind) ? o.k : 'note') as AnnoKind
  const terms = Array.isArray(o.terms)
    ? o.terms.slice(0, 12).flatMap((x) => {
        const term = x && typeof x === 'object' ? str((x as GlossTerm).term) : undefined
        return term ? [{ term, def: (x && typeof x === 'object' && str((x as GlossTerm).def)) || '' }] : []
      })
    : undefined
  const anno: Anno = {
    id: str(o.id) || stableId([k, o.q, o.t, o.a, o.items, o.terms, o.at]),
    k,
    q: str(o.q),
    t: str(o.t),
    a: k === 'ask' ? str(o.a) : undefined,
    items: strList(o.items, 12),
    terms: terms && terms.length ? terms : undefined,
    by: o.by === 'ai' ? 'ai' : 'me',
    at: typeof o.at === 'number' && o.at > 0 ? o.at : undefined
  }
  // 什么内容都没有的批注没有存在价值（模型漏字段时会出现）
  if (!anno.t && !anno.a && !anno.items && !anno.terms) return null
  return anno
}

/** Anno → 源文里的围栏块。多行缩进 JSON：在左侧编辑器里可读、可手改 */
export function annoFence(anno: Anno): string {
  const o: Record<string, unknown> = { id: anno.id, k: anno.k }
  if (anno.q) o.q = anno.q
  if (anno.t) o.t = anno.t
  if (anno.a) o.a = anno.a
  if (anno.items) o.items = anno.items
  if (anno.terms) o.terms = anno.terms
  o.by = anno.by || 'me'
  o.at = anno.at || Date.now()
  return F + FENCE_ANNO + '\n' + JSON.stringify(o, null, 2) + '\n' + F
}

/** 可视化围栏（富块 JSON） */
export function vizFence(blocks: unknown): string {
  return F + FENCE_VIZ + '\n' + JSON.stringify(blocks, null, 2) + '\n' + F
}

/* ---------------- 行内 ---------------- */

export type InlineToken =
  | { t: 'text'; v: string; s: number; e: number; /** 每个明文字符在源文里的下标（转义场景下明文与源文不是 1:1） */ map?: number[] }
  | { t: 'strong'; inner: InlineToken[]; s: number; e: number }
  | { t: 'em'; inner: InlineToken[]; s: number; e: number }
  | { t: 'del'; inner: InlineToken[]; s: number; e: number }
  | { t: 'mark'; color: MarkColor; inner: InlineToken[]; s: number; e: number }
  | { t: 'code'; v: string; s: number; e: number }
  | { t: 'link'; href: string; title?: string; inner: InlineToken[]; s: number; e: number }
  | { t: 'img'; src: string; alt: string; s: number; e: number }
  | { t: 'wiki'; v: string; s: number; e: number }
  | { t: 'math'; v: string; s: number; e: number }
  | { t: 'url'; v: string; s: number; e: number }

const MATH_HINT = /[\\^_{}=<>]|\b(?:frac|sqrt|sum|int|lim|alpha|beta|gamma|theta|lambda|mu|sigma|omega|pi)\b/

/** 找成对分隔符的闭合位置。内容必须非空且首尾不是空白（"a * b * c" 不能被当成斜体） */
function pairClose(src: string, from: number, close: string): number {
  let j = src.indexOf(close, from)
  while (j >= 0) {
    const content = src.slice(from, j)
    if (content && !/^\s|\s$/.test(content)) {
      // 星号族：闭合后面不能再跟 "*"（*** 不是 ** 的闭合，** 也不是 * 的闭合）
      if (close !== '==' && src[j + close.length] === '*') { j = src.indexOf(close, j + close.length); continue }
      return j
    }
    j = src.indexOf(close, j + close.length)
  }
  return -1
}

/** 扫描 [label](target) / ![alt](target)：target 支持成对括号、<url> 与 title */
function scanMedia(src: string, start: number, image: boolean): { label: string; target: string; end: number } | null {
  let i = start + (image ? 2 : 1)
  const labelStart = i
  while (i < src.length && src[i] !== ']' && src[i] !== '\n') i++
  if (src[i] !== ']' || src[i + 1] !== '(') return null
  const label = src.slice(labelStart, i)
  i += 2
  let depth = 0
  const targetStart = i
  while (i < src.length) {
    const ch = src[i]
    if (ch === '\n') return null
    if (ch === '(') depth++
    else if (ch === ')') { if (depth === 0) break; depth-- }
    i++
  }
  if (src[i] !== ')') return null
  return { label, target: src.slice(targetStart, i), end: i + 1 }
}

/** 行内解析：每个 token 带源文区间 [s, e)；嵌套强调递归解析，偏移始终是绝对下标 */
export function parseInline(src: string, base = 0, depth = 0): InlineToken[] {
  const out: InlineToken[] = []
  const literal = depth >= 6
  let text = ''
  let textMap: number[] = []
  let textStart = 0
  const flush = (end: number): void => {
    if (text) out.push({ t: 'text', v: text, s: base + textStart, e: base + end, map: textMap })
    text = ''
    textMap = []
  }
  const add = (c: string, srcAt?: number): void => {
    if (!text) textStart = cursor
    text += c
    textMap.push(srcAt !== undefined ? base + srcAt : base + cursor)
  }
  let cursor = 0
  const n = src.length
  while (cursor < n) {
    const i = cursor
    const c = src[i]
    // 反引号：同一行内闭合
    if (c === '`') {
      const j = src.indexOf('`', i + 1)
      if (j > i + 1 && !src.slice(i + 1, j).includes('\n')) {
        flush(i)
        out.push({ t: 'code', v: src.slice(i + 1, j), s: base + i, e: base + j + 1 })
        cursor = j + 1
        continue
      }
    }
    // 转义：取字面量，不参与行内语法
    if (c === '\\' && i + 1 < n && /[\\`*_{}\[\]()#+\-.!~=|>]/.test(src[i + 1])) {
      add(src[i + 1], i + 1)
      cursor += 2
      continue
    }
    const pairs: Array<[string, 'strong' | 'del' | 'em', number]> = [
      ['**', 'strong', 2], ['~~', 'del', 2], ['*', 'em', 1]
    ]
    let paired = false
    // ***粗斜体***：整体当粗体，内部再套一层斜体
    if (!literal && src.startsWith('***', i) && src[i + 3] !== '*' && !/\s/.test(src[i + 3] || '')) {
      const j = pairClose(src, i + 3, '***')
      if (j > 0) {
        flush(i)
        out.push({ t: 'strong', inner: parseInline('*' + src.slice(i + 3, j) + '*', base + i + 3 - 1), s: base + i, e: base + j + 3 })
        cursor = j + 3
        continue
      }
    }
    // "*" 不能是 "**" 的前半
    for (const [open, kind, len] of literal ? [] : pairs) {
      if (!src.startsWith(open, i)) continue
      if (open === '*' && src[i + 1] === '*') continue
      if (open === '*' && src[i + 1] === ' ') continue
      const j = pairClose(src, i + len, open)
      if (j <= 0) continue
      flush(i)
      out.push({ t: kind, inner: parseInline(src.slice(i + len, j), base + i + len, depth + 1), s: base + i, e: base + j + len })
      cursor = j + len
      paired = true
      break
    }
    if (paired) continue
    // 划线 ==文字== / ==g:文字==
    if (!literal && src.startsWith('==', i) && src[i + 2] !== '=') {
      const cm = /^==([ygbpre]):/.exec(src.slice(i, i + 5))
      const color = (cm ? cm[1] : 'y') as MarkColor
      const from = i + (cm ? 4 : 2)
      const j = pairClose(src, from, '==')
      if (j > 0 && src[j + 2] !== '=' && src[from] !== '=' && !src.slice(from, j).includes('==')) {
        flush(i)
        out.push({ t: 'mark', color, inner: parseInline(src.slice(from, j), base + from), s: base + i, e: base + j + 2 })
        cursor = j + 2
        continue
      }
    }
    if (src.startsWith('[[', i)) {
      const j = src.indexOf(']]', i + 2)
      if (j > i + 2 && !/[\n\[]/.test(src.slice(i + 2, j))) {
        flush(i)
        out.push({ t: 'wiki', v: src.slice(i + 2, j), s: base + i, e: base + j + 2 })
        cursor = j + 2
        continue
      }
    }
    const media = literal ? null : (c === '!' && src[i + 1] === '[' ? scanMedia(src, i, true) : c === '[' ? scanMedia(src, i, false) : null)
    if (media && (c === '!' || media.target.trim())) {
      flush(i)
      if (c === '!') {
        const target = parseImageTarget(media.target)
        if (target) out.push({ t: 'img', alt: media.label, src: target, s: base + i, e: base + media.end })
      } else {
        const href = parseImageTarget(media.target) || ''
        if (href) {
          out.push({
            t: 'link', href, title: undefined,
            inner: parseInline(media.label, base + i + 1, depth + 1), s: base + i, e: base + media.end
          })
        }
      }
      cursor = media.end
      continue
    }
    if (c === '$' && src[i + 1] && src[i + 1] !== '$' && !/\s/.test(src[i + 1])) {
      const j = src.indexOf('$', i + 2)
      if (j > 0 && !src.slice(i + 1, j).includes('\n') && MATH_HINT.test(src.slice(i + 1, j))) {
        flush(i)
        out.push({ t: 'math', v: src.slice(i + 1, j), s: base + i, e: base + j + 1 })
        cursor = j + 1
        continue
      }
    }
    // 裸网址：前面是空白或开引号/开括号才算（贴着中文正文的网址不自动识别）
    if (c === 'h' && /^https?:\/\//i.test(src.slice(i, i + 8)) && (i === 0 || /[\s（(【《“"'，。；：！？、]/.test(src[i - 1]))) {
      let j = i
      while (j < n && !/[\s<>"'）)】》」，。；：！？]/.test(src[j])) j++
      // 句末标点不属于网址；右括号只有未成对时才不属于网址
      while (j > i && /[.,;:!?]/.test(src[j - 1])) j--
      if (j > i && src[j - 1] === ')' && !src.slice(i, j).includes('(')) j--
      if (j - i > 8) {
        flush(i)
        out.push({ t: 'url', v: src.slice(i, j), s: base + i, e: base + j })
        cursor = j
        continue
      }
    }
    add(c)
    cursor++
  }
  flush(n)
  return out
}

/** 行内纯文本（去掉一切标记） */
export function inlineText(tokens: InlineToken[]): string {
  let s = ''
  for (const t of tokens) {
    if (t.t === 'text' || t.t === 'code' || t.t === 'wiki' || t.t === 'url') s += t.v
    else if (t.t === 'math') s += '$' + t.v + '$'
    else if (t.t === 'img') s += t.alt
    else s += inlineText(t.inner)
  }
  return s
}

export const inlineSrcText = (src: string): string => inlineText(parseInline(src))

/** 行内源文的纯文本 + 下标映射：map[j] = 纯文本第 j 个字符在源文里的起始下标 */
export function flattenInline(src: string): { plain: string; map: number[] } {
  const plain: string[] = []
  const map: number[] = []
  const walk = (tokens: InlineToken[]): void => {
    for (const t of tokens) {
      if (t.t === 'text' || t.t === 'url') {
        const tm = t.t === 'text' ? t.map : undefined
        for (let j = 0; j < t.v.length; j++) { plain.push(t.v[j]); map.push(tm ? tm[j] : t.s + j) }
      } else if (t.t === 'code') {
        for (let j = 0; j < t.v.length; j++) { plain.push(t.v[j]); map.push(t.s + 1 + j) }
      } else if (t.t === 'wiki') {
        for (let j = 0; j < t.v.length; j++) { plain.push(t.v[j]); map.push(t.s + 2 + j) }
      } else if (t.t === 'math') {
        plain.push('$'); map.push(t.s)
        for (let j = 0; j < t.v.length; j++) { plain.push(t.v[j]); map.push(t.s + 1 + j) }
        plain.push('$'); map.push(t.e - 1)
      } else if (t.t === 'img') {
        for (let j = 0; j < t.alt.length; j++) { plain.push(t.alt[j]); map.push(t.s) }
      } else walk(t.inner)
    }
  }
  walk(parseInline(src))
  return { plain: plain.join(''), map }
}

/* ---------------- 文档块 ---------------- */

export interface ListItem { text: string; indent: number; task?: boolean; done?: boolean; /** 超长条目切分出的续片：不占新编号 */ cont?: boolean }

interface Base {
  /** 源文起始行（0 基） */
  line: number
  /** 占的行数 */
  lineCount: number
}

export type DocBlock =
  | (Base & { k: 'h'; level: number; text: string })
  | (Base & { k: 'p'; text: string })
  | (Base & { k: 'list'; ordered: boolean; start: number; items: ListItem[] })
  | (Base & { k: 'quote'; lines: string[] })
  | (Base & { k: 'code'; lang: string; code: string })
  | (Base & { k: 'table'; head: string[]; rows: string[][]; align: Array<'l' | 'c' | 'r'> })
  | (Base & { k: 'img'; src: string; alt: string })
  | (Base & { k: 'hr' })
  | (Base & { k: 'math'; tex: string })
  | (Base & { k: 'anno'; anno: Anno })
  | (Base & { k: 'viz'; raw: string })
  | (Base & { k: 'plan'; raw: string })

/** 正文类块（文章自己的内容） */
export type ProseBlock = Extract<DocBlock, { k: 'h' | 'p' | 'list' | 'quote' | 'code' | 'table' | 'img' | 'hr' | 'math' }>

const LIST_RE = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/
const TASK_RE = /^\[([ xX])\]\s+(.*)/
const TABLE_ROW_RE = /^\s*\|.*\|\s*$/
const TABLE_LOOSE_ROW_RE = /^\s*[^|]*(?<!\\)\|.*$/
const TABLE_SEP_RE = /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/
/** 表格起始判定：首尾竖线可省略，省略时要求分隔行带竖线（否则会把「a | b」后的 hr 误判成表格） */
const isTableStart = (head: string, sep: string): boolean =>
  TABLE_SEP_RE.test(sep) && (TABLE_ROW_RE.test(head) || (TABLE_LOOSE_ROW_RE.test(head) && sep.includes('|')))
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/
/** 段落遇到这些开头就结束 */
const BLOCK_START_RE = /^(?:#{1,6}\s| {0,3}(?:`{3,}|~{3,})|>|!\[|\s*(?:[-*+]|\d{1,3}[.)])\s|\s*([-*_])\1{2,}\s*$|\s*\|.*\|\s*$|\s*\$\$)/
const splitCells = (row: string): string[] => row.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'))

/** 软换行拼接：两侧都是中文/全角时不插空格（否则硬折行的中文文章会多出一串空格） */
export function softJoin(lines: string[]): string {
  let out = ''
  for (const l of lines) {
    const piece = l.trim()
    if (!piece) continue
    // 只在两侧都是拉丁/数字时补空格；末字符是 Markdown 标记时按解析后的纯文本判断
    if (out) {
      const left = /[*`_\]]$/.test(out) ? inlineSrcText(out) : out
      const right = /^[*`_\[]/.test(piece) ? inlineSrcText(piece) : piece
      out += /[A-Za-z0-9)\]】」”]$/.test(left) && /^[A-Za-z0-9(\[【“]/.test(right) ? ' ' : ''
    }
    out += piece
  }
  return out
}

/** 围栏识别成 island 图层或普通代码块 */
function fenceBlock(kind: string, body: string, line: number, lineCount: number): DocBlock {
  if (isAnnoFence(kind)) {
    const anno = parseAnno(body)
    // JSON 坏了就按代码块原样显示：用户能看到并修好它，而不是悄悄消失
    return anno ? { k: 'anno', anno, line, lineCount } : { k: 'code', lang: FENCE_ANNO, code: body, line, lineCount }
  }
  if (kind === FENCE_VIZ || kind === 'viz') return { k: 'viz', raw: body, line, lineCount }
  if (kind === FENCE_PLAN) return { k: 'plan', raw: body, line, lineCount }
  return { k: 'code', lang: kind, code: body, line, lineCount }
}

/** Markdown → 文档块序列（循环每一步都推进 i；迭代上限兜底） */
export function parseDoc(md: string): DocBlock[] {
  const lines = (md || '').replace(/\r\n?/g, '\n').split('\n')
  const out: DocBlock[] = []
  let i = 0
  // YAML frontmatter：允许前导空行、最长 80 行，闭合 --- 或 ...，且中间确实有 key: value；普通分隔线不吞正文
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
  let guard = 0
  const max = lines.length * 4 + 16
  while (i < lines.length && guard++ <= max) {
    const start = i
    const line = lines[i]

    const fence = FENCE_RE.exec(line)
    if (fence) {
      const closeRe = new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}[ \\t]*$`)
      const buf: string[] = []
      i++
      while (i < lines.length && !closeRe.test(lines[i])) buf.push(lines[i++])
      if (i < lines.length) i++
      out.push(fenceBlock(fence[2].trim().split(/\s/)[0].toLowerCase(), buf.join('\n'), start, i - start))
      continue
    }

    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) { out.push({ k: 'hr', line: start, lineCount: 1 }); i++; continue }

    if (i + 1 < lines.length && isTableStart(line, lines[i + 1])) {
      const head = splitCells(line)
      const align = splitCells(lines[i + 1]).map((c): 'l' | 'c' | 'r' => (/^:-+:$/.test(c) ? 'c' : /-+:$/.test(c) ? 'r' : 'l'))
      i += 2
      const rows: string[][] = []
      while (i < lines.length && (TABLE_ROW_RE.test(lines[i]) || TABLE_LOOSE_ROW_RE.test(lines[i]))) rows.push(splitCells(lines[i++]))
      out.push({ k: 'table', head, rows, align, line: start, lineCount: i - start })
      continue
    }

    const img = /^!\[([^\]]*)\]\(((?:[^()\n]|\([^()\n]*\))+)\)\s*$/.exec(line)
    if (img) {
      out.push({ k: 'img', alt: img[1], src: parseImageTarget(img[2]) || img[2].trim(), line: start, lineCount: 1 })
      i++
      continue
    }
    // 链接包裹的图片（X/剪藏常见）：渲染与导出都应取图片，而不是把整段 Markdown 当正文
    const linkedImg = /^\[!\[([^\]]*)\]\(((?:[^()\n]|\([^()\n]*\))+)\)\]\(((?:[^()\n]|\([^()\n]*\))+)\)\s*$/.exec(line)
    if (linkedImg) {
      out.push({ k: 'img', alt: linkedImg[1], src: parseImageTarget(linkedImg[2]) || linkedImg[2].trim(), line: start, lineCount: 1 })
      i++
      continue
    }
    // HTML 图片块（部分网页剪藏只留 <img>）
    const htmlImg = /^\s*<img\s[^>]*\bsrc=["']([^"']+)["'][^>]*>\s*$/i.exec(line)
    if (htmlImg) {
      const alt = /\balt=["']([^"']*)["']/i.exec(line)
      out.push({ k: 'img', alt: alt ? alt[1] : '', src: htmlImg[1], line: start, lineCount: 1 })
      i++
      continue
    }

    if (/^>\s?/.test(line)) {
      const buf: string[] = []
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''))
      out.push({ k: 'quote', lines: buf, line: start, lineCount: i - start })
      continue
    }

    // Setext 标题：普通段落行 + ===/--- 下划线
    if (line.trim() && i + 1 < lines.length && /^(=+|-+)\s*$/.test(lines[i + 1].trim())
      && !/^(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|!\[| {0,3}(`{3,}|~{3,})|[-*_]{3,}\s*$)/.test(line.trim())) {
      out.push({ k: 'h', level: lines[i + 1].trim()[0] === '=' ? 1 : 2, text: line.trim(), line: start, lineCount: 2 })
      i += 2
      continue
    }

    const h = /^(#{1,6})\s+(.*)$/.exec(line)
    if (h) {
      out.push({ k: 'h', level: h[1].length, text: h[2].replace(/\s+#+\s*$/, ''), line: start, lineCount: 1 })
      i++
      continue
    }

    const first = LIST_RE.exec(line)
    if (first) {
      const ordered = /^\d/.test(first[2])
      const items: ListItem[] = []
      while (i < lines.length) {
        const m = LIST_RE.exec(lines[i])
        if (!m || /^\d/.test(m[2]) !== ordered) break
        const indent = Math.min(4, Math.floor(m[1].replace(/\t/g, '  ').length / 2))
        const task = TASK_RE.exec(m[3])
        items.push({ text: task ? task[2] : m[3], indent, task: !!task, done: !!task && task[1] !== ' ' })
        i++
      }
      out.push({ k: 'list', ordered, start: ordered ? parseInt(first[2], 10) || 1 : 1, items, line: start, lineCount: i - start })
      continue
    }

    if (!line.trim()) { i++; continue }

    if (line.trim().startsWith('$$')) {
      const head = line.trim().slice(2)
      let rest = ''
      let tex = head
      if (head.includes('$$')) {
        const parts = head.split('$$')
        tex = parts[0]
        // 闭合 $$ 同一行后面的文字不能丢：重新作为普通段落入队
        rest = parts.slice(1).join('$$').trim()
      }
      i++
      if (!head.includes('$$')) {
        while (i < lines.length && !lines[i].includes('$$')) tex += '\n' + lines[i++]
        if (i < lines.length) {
          const closeLine = lines[i++]
          const parts = closeLine.split('$$')
          tex += '\n' + (parts[0] || '')
          rest = parts.slice(1).join('$$').trim()
        }
      }
      out.push({ k: 'math', tex: tex.trim(), line: start, lineCount: i - start })
      if (rest) out.push({ k: 'p', text: rest, line: start, lineCount: 1 })
      continue
    }

    // 段落：先消费首行再判断续行（"![ 单独出现"这类残缺语法不能让 i 原地不动）
    const buf: string[] = [line.trim()]
    i++
    while (i < lines.length && lines[i].trim() && !BLOCK_START_RE.test(lines[i]) && !isTableStart(lines[i], lines[i + 1] || '')) buf.push(lines[i++].trim())
    out.push({ k: 'p', text: softJoin(buf), line: start, lineCount: i - start })
  }
  // 复制粘贴整段批注围栏会得到重复 id：同一次解析内重新分配，保证编辑/删除只作用于目标卡片
  const seenIds = new Set<string>()
  for (const b of out) {
    if (b.k !== 'anno') continue
    const baseId = b.anno.id
    let id = baseId
    let n = 1
    while (seenIds.has(id)) id = `${baseId}-${++n}`
    if (id !== baseId) b.anno = { ...b.anno, id }
    seenIds.add(id)
  }
  return out
}

/* ---------------- 查找与定位 ---------------- */

/** 去空白归一（中英文混排里的空白差异不影响锚点命中） */
export const squash = (s: string): string => s.replace(/\s+/g, '')

/** 块的纯文本（标题/段落/列表项/引用/代码/表格单元格都算） */
export function blockText(b: DocBlock): string {
  switch (b.k) {
    case 'h': case 'p': return inlineSrcText(b.text)
    case 'list': return b.items.map((it) => inlineSrcText(it.text)).join('\n')
    case 'quote': return b.lines.map(inlineSrcText).join('\n')
    case 'code': return b.code
    case 'table': return [b.head, ...b.rows].map((r) => r.map(inlineSrcText).join(' ')).join('\n')
    case 'img': return b.alt
    case 'math': return b.tex
    case 'anno': return [b.anno.q, b.anno.t, b.anno.a, ...(b.anno.items || []), ...(b.anno.terms || []).map((x) => x.term + x.def)].filter(Boolean).join('\n')
    default: return ''
  }
}

/** 在一段行内源文里找 anchor（逐字、忽略空白），返回 anchor 在**源文**里的 [起, 止) 下标；找不到返回 null */
export function locateInline(src: string, anchor: string): { start: number; end: number } | null {
  const na = squash(anchor)
  if (!na) return null
  const { plain, map } = flattenInline(src)
  const nmap: number[] = []
  let np = ''
  for (let j = 0; j < plain.length; j++) {
    if (/\s/.test(plain[j])) continue
    np += plain[j]
    nmap.push(j)
  }
  const at = np.indexOf(na)
  if (at < 0) return null
  const p0 = nmap[at]
  const p1 = nmap[at + na.length - 1] + 1
  return { start: map[p0], end: map[p1 - 1] + 1 }
}

/** 叶子 token 的可见内容区间（code/wiki/math 的定界符不算内容） */
function contentRange(t: InlineToken): [number, number] {
  if (t.t === 'code' || t.t === 'math') return [t.s + 1, t.e - 1]
  if (t.t === 'wiki') return [t.s + 2, t.e - 2]
  return [t.s, t.e]
}

/**
 * 把 [start, end) 用 tag…== 标起来，返回它所覆盖的那一段源文（首个相交 token 的起点到末个的终点）的替换文本。
 * 规则：文本可任意切开；行内代码/公式/双链/图片只要内容被完整覆盖就跟着一起标；强调与链接只被部分覆盖时，
 * 标记进到内部再切一层（**==这是==**==重点==），内部的标签自闭合；切到了定界符上、或碰到已有划线 → 返回 null。
 * open 表示「输出末尾有一个还没闭合的标签」。
 */
function markSpan(src: string, tokens: InlineToken[], start: number, end: number, tag: string): string | null {
  const over = tokens.filter((t) => t.s < end && t.e > start)
  if (!over.length || over.some((t) => t.t === 'mark')) return null
  let out = ''
  let open = false
  const openMark = (): void => { if (!open) { out += tag; open = true } }
  for (const t of over) {
    const startsInside = start > t.s
    const endsInside = end < t.e
    // 强调/链接只被部分覆盖：进到里面切一层，出来时标签一定是闭合的
    if ('inner' in t && t.inner.length && (startsInside || endsInside)) {
      const innerS = t.inner[0].s
      const innerE = t.inner[t.inner.length - 1].e
      // 整个强调都在范围内：原样留在同一个划线里（==**粗体**接着==），不另起一层
      if (start <= innerS && end >= innerE) { openMark(); out += src.slice(t.s, t.e); continue }
      const a = Math.max(start, innerS)
      const b = Math.min(end, innerE)
      const inner = a < b ? markSpan(src, t.inner, a, b, tag) : null
      if (inner === null) return null
      out += src.slice(t.s, innerS) + inner + src.slice(innerE, t.e)
      open = false
      continue
    }
    if (startsInside || endsInside) {
      if (t.t === 'text') {
        const p0 = Math.max(t.s, start)
        const p1 = Math.min(t.e, end)
        out += src.slice(t.s, p0)
        openMark()
        out += src.slice(p0, p1)
        if (endsInside) { out += '==' + src.slice(p1, t.e); open = false }
        continue
      }
      const [cs, ce] = contentRange(t)
      // 行内代码/公式/双链：内容没被完整覆盖 = 切在了定界符上
      if (!(start >= cs && end <= ce)) return null
    }
    openMark()
    out += src.slice(t.s, t.e)
  }
  if (open) out += '=='
  return out
}

/**
 * 给段落里的 anchor 加划线，返回新的行内源文；加不上返回 null（找不到、范围首尾是空白、与已有划线重叠、
 * 或范围的起止切在了 **粗体** / `代码` / [链接]() 的定界符上）。
 */
export function wrapMark(src: string, anchor: string, color: MarkColor = 'y'): string | null {
  const pos = locateInline(src, anchor)
  if (!pos) return null
  const { start, end } = pos
  if (start >= end || /\s/.test(src[start]) || /\s/.test(src[end - 1])) return null
  const tag = color === 'y' ? '==' : `==${color}:`
  const tokens = parseInline(src)
  const over = tokens.filter((t) => t.s < end && t.e > start)
  if (!over.length) return null
  const span = markSpan(src, tokens, start, end, tag)
  if (span === null) return null
  return src.slice(0, over[0].s) + span + src.slice(over[over.length - 1].e)
}

/** 在文档块序列里找 anchor 所在的块（逐字、忽略空白；只搜正文类块），返回块下标 */
export function findAnchorBlock(blocks: DocBlock[], anchor: string): number {
  const na = squash(anchor)
  if (!na) return -1
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    if (b.k === 'anno' || b.k === 'viz' || b.k === 'plan' || b.k === 'hr') continue
    if (squash(blockText(b)).includes(na)) return i
  }
  return -1
}

/** 选区跨多个块时的兜底：用选区开头 16 字找所在块（不能因为整段不在单块里就丢到文末）。 */
export function findAnchorBlockLoose(blocks: DocBlock[], anchor: string): number {
  const exact = findAnchorBlock(blocks, anchor)
  if (exact >= 0) return exact
  const head = [...squash(anchor)].slice(0, 16).join('')
  if (!head) return -1
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    if (b.k === 'anno' || b.k === 'viz' || b.k === 'plan' || b.k === 'hr') continue
    if (squash(blockText(b)).includes(head)) return i
  }
  return -1
}

/** 源文第 line 行开始的块的下标（预览区 data-mdl → 文档块） */
export const blockAtLine = (blocks: DocBlock[], line: number): number => blocks.findIndex((b) => b.line === line)

/* ---------------- 源文编辑（批注写入） ---------------- */

export interface Patch { start: number; end: number; text: string }

/** 第 n 个块在**原始** md 里的字符区间（按原始换行切分：CRLF 文件下标不漂移） */
export function blockRange(md: string, b: DocBlock): { start: number; end: number } {
  const lines = md.split('\n')
  let start = 0
  for (let i = 0; i < b.line && i < lines.length; i++) start += lines[i].length + 1
  let end = start
  for (let i = b.line; i < Math.min(lines.length, b.line + b.lineCount); i++) end += lines[i].length + 1
  let e2 = Math.min(md.length, Math.max(start, end - 1))
  // CRLF 文档：行尾是 \r\n 两个码元，只退 1 会落在 \r 与 \n 之间，把插入点劈进行尾
  if (e2 > start && md[e2 - 1] === '\n') e2 -= md[e2 - 2] === '\r' ? 2 : 1
  else if (e2 > start && md[e2 - 1] === '\r') e2 -= 1
  return { start, end: e2 }
}

/** 在某个块之后插入文本（批注围栏 / 可视化围栏） */
export function insertAfter(md: string, b: DocBlock, text: string): Patch {
  const { end } = blockRange(md, b)
  return { start: end, end, text: '\n\n' + text }
}

/** 在文档末尾追加（与上文空一行，文档以单个换行收尾） */
export function appendDoc(md: string, text: string): Patch {
  const base = md.replace(/\s+$/, '')
  return { start: base.length, end: md.length, text: '\n\n' + text + '\n' }
}

/** 按批注 id 删除围栏（连同它前面的空白行，后面的内容自带空行分隔）；找不到返回 null */
export function removeAnno(md: string, id: string): Patch | null {
  const b = parseDoc(md).find((x) => x.k === 'anno' && x.anno.id === id)
  if (!b) return null
  const { start, end } = blockRange(md, b)
  let s = start
  while (s > 0 && /\s/.test(md[s - 1])) s--
  return { start: s, end, text: '' }
}

/** 按批注 id 替换围栏内容 */
export function replaceAnno(md: string, id: string, anno: Anno): Patch | null {
  const b = parseDoc(md).find((x) => x.k === 'anno' && x.anno.id === id)
  if (!b) return null
  const { start, end } = blockRange(md, b)
  return { start, end, text: annoFence(anno) }
}

export const applyPatch = (md: string, p: Patch): string => md.slice(0, p.start) + p.text + md.slice(p.end)

/* ---------------- 可视化块 / 精排指令 ---------------- */

/** ```island:viz 围栏 → 富块（解析失败返回空数组；调用方按普通代码降级） */
export function vizOf(raw: string): Block[] {
  try { return parseBlocks(raw, { allowFence: true }) || [] } catch { return [] }
}

/** 文档里第一个精排指令围栏的原文（没有则 null） */
export function planRawOf(blocks: DocBlock[]): string | null {
  for (const b of blocks) if (b.k === 'plan') return b.raw
  return null
}

/** 仅正文块（去掉批注/可视化/精排指令图层） */
export function proseOf(blocks: DocBlock[]): ProseBlock[] {
  return blocks.filter((b): b is ProseBlock => b.k !== 'anno' && b.k !== 'viz' && b.k !== 'plan')
}

/** 正文纯文本（给模型看、给卡片脚本用）：块之间空行 */
export function docPlainText(blocks: DocBlock[]): string {
  return proseOf(blocks).map((b) => {
    if (b.k === 'h') return '#'.repeat(b.level) + ' ' + b.text
    if (b.k === 'list') return b.items.map((it, n) => (b.ordered ? `${b.start + n}. ` : '- ') + it.text).join('\n')
    if (b.k === 'img') return `![${b.alt}](${b.src})`
    if (b.k === 'code') return '```\n' + b.code + '\n```'
    return blockText(b)
  }).join('\n\n')
}

/** 递归找「最内层」覆盖选区的 mark：粗体/链接里的划线也能取消与换色 */
function findMarkAt(tokens: InlineToken[], start: number, end: number): { start: number; end: number; cs: number; ce: number } | null {
  for (const t of tokens) {
    if (t.t === 'mark') {
      // 划线的内容区间 = 内层 token 的首尾（t.s/t.e 含 `==` 与颜色前缀，不能直接拿来切片）
      const cs = t.inner.length ? t.inner[0].s : t.s
      const ce = t.inner.length ? t.inner[t.inner.length - 1].e : t.e
      if (start >= cs && end <= ce) return { start: t.s, end: t.e, cs, ce }
    }
    if ('inner' in t && t.inner) {
      const hit = findMarkAt(t.inner, start, end)
      if (hit) return hit
    }
  }
  return null
}

/** 选区是否已落在某条划线上（返回覆盖它的 mark token 区间，用于「取消划线」判断） */
export function markAt(src: string, anchor: string): { start: number; end: number } | null {
  const pos = locateInline(src, anchor)
  if (!pos) return null
  const hit = findMarkAt(parseInline(src), pos.start, pos.end)
  return hit ? { start: hit.start, end: hit.end } : null
}

/** 去掉覆盖 anchor 的那条划线标记，返回新源文（选区没落在划线上返回 null） */
export function unwrapMark(src: string, anchor: string): string | null {
  const pos = locateInline(src, anchor)
  if (!pos) return null
  const hit = findMarkAt(parseInline(src), pos.start, pos.end)
  if (!hit) return null
  return src.slice(0, hit.start) + src.slice(hit.cs, hit.ce) + src.slice(hit.end)
}
