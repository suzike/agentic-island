// 知识卡片脚本层（纯逻辑）：AI 产出的「封面 + 要点页 + 结尾页」脚本，逐字校验后交渲染。
//
// 与精排指令层同一红线：引文与要点必须逐字摘自原文（可跨标点截取连续片段，一个字都不能改），
// 标题/副题是受长度约束的编辑文案；任何违规条目丢弃并记录原因，绝不静默。
// 零运行时依赖（type import + docModel），可被离线测试直接加载。

import { blockText, inlineSrcText, parseInline, inlineText, proseOf, squash, type DocBlock } from './docModel.ts'
import type { LayoutPlan } from './wechatHtml.ts' // 仅类型；避免循环无碍

export interface CardPage {
  k: 'cover' | 'point' | 'end'
  /** 封面标题（钩子）6-20 字 / 要点页小标题 ≤16 字 / 结尾标题 ≤12 字 */
  title: string
  /** 封面副题 ≤24 字 / 结尾副题 ≤30 字 */
  sub?: string
  /** 要点（逐字摘自原文，每条 ≤64 字，1-3 条） */
  body?: string[]
  /** 金句（逐字摘自原文，≤90 字） */
  quote?: string
}

export interface CardScript {
  /** 系列名 ≤12 字（页脚与封面角标） */
  series: string
  pages: CardPage[]
}

export interface CardScriptResult {
  script: CardScript | null
  rejected: string[]
  error?: string
}

export interface CardTheme {
  id: 'paper' | 'signal' | 'ink' | 'editorial' | 'mist' | 'cream'
  label: string
  hint: string
  /** 版式签名（不只是配色）：横向/纵向页边距、装饰线语言、序号形态 */
  padX: number
  padY: number
  ornament: 'rule' | 'ticks' | 'frame' | 'column'
  numeral: 'han' | 'zero' | 'slash' | 'roman'
  bg: string
  ink: string
  sub: string
  accent: string
  soft: string
  rule: string
  /** 衬线 = 静纸 / 杂志白；黑体 = 实证 / 墨黑 */
  serif: boolean
  /** 深色主题导出时的背景色（防止透明 PNG 在深色查看器里看不清） */
  mode: 'light' | 'dark'
}

export const CARD_THEMES: CardTheme[] = [
  { id: 'paper', label: '静纸', hint: '暖纸 + 衬线大字 + 朱砂点睛，读书与随笔', padX: 76, padY: 80, ornament: 'rule', numeral: 'han', bg: '#f7f2ea', ink: '#2f2a24', sub: '#7a6f60', accent: '#b5322a', soft: '#fffdf8', rule: '#e4dccd', serif: true, mode: 'light' },
  { id: 'signal', label: '实证', hint: '奶白档案纸 + 电蓝，AI/教程/数据', padX: 64, padY: 84, ornament: 'ticks', numeral: 'zero', bg: '#f7f6f2', ink: '#1e2731', sub: '#6b7784', accent: '#2f5ea7', soft: '#eef2f6', rule: '#d9dce2', serif: false, mode: 'light' },
  { id: 'ink', label: '墨黑', hint: '近黑底 + 琥珀，科技与观点', padX: 88, padY: 96, ornament: 'frame', numeral: 'slash', bg: '#141414', ink: '#e8e6e1', sub: '#9a958a', accent: '#f0b429', soft: '#1e1e1e', rule: '#333', serif: false, mode: 'dark' },
  { id: 'editorial', label: '杂志白', hint: '留白最大的编辑排版，松绿点睛', padX: 104, padY: 112, ornament: 'column', numeral: 'roman', bg: '#faf9f6', ink: '#1a1a1a', sub: '#737373', accent: '#0e7d5e', soft: '#f1f4ef', rule: '#e2ded4', serif: true, mode: 'light' },
  { id: 'mist', label: '雾青', hint: '冷雾底 + 青绿细线，教程与工具笔记', padX: 82, padY: 88, ornament: 'ticks', numeral: 'zero', bg: '#eef2f2', ink: '#1f2a2a', sub: '#647575', accent: '#2f7d7a', soft: '#f8fbfb', rule: '#d5dede', serif: false, mode: 'light' },
  { id: 'cream', label: '奶油', hint: '奶油纸 + 赭石，长文与书摘', padX: 86, padY: 98, ornament: 'rule', numeral: 'han', bg: '#fbf4e6', ink: '#2e2718', sub: '#7d6f52', accent: '#b07a2a', soft: '#fffaf0', rule: '#eadfc8', serif: true, mode: 'light' }
]

/** 强调色预设：同一套版式换强调色 = 换气质；深色主题选亮一档的变体保证对比度 */
export interface AccentPreset { id: string; label: string; light: string; dark: string }
export const ACCENT_PRESETS: AccentPreset[] = [
  { id: 'auto', label: '随主题', light: '', dark: '' },
  { id: 'vermilion', label: '朱砂', light: '#b5322a', dark: '#ef6a5a' },
  { id: 'indigo', label: '靛蓝', light: '#2f5ea7', dark: '#7fa8e8' },
  { id: 'pine', label: '松绿', light: '#0e7d5e', dark: '#5fc7a5' },
  { id: 'amber', label: '琥珀', light: '#b07a2a', dark: '#f0b429' },
  { id: 'plum', label: '紫檀', light: '#7a4b8f', dark: '#c39ada' },
  { id: 'berry', label: '莓红', light: '#b03a5b', dark: '#ef8fae' },
  { id: 'slate', label: '岩灰', light: '#4a5568', dark: '#a9b6c9' },
  { id: 'olive', label: '橄榄', light: '#6b7a3a', dark: '#b9c98a' }
]

/** 取主题在该强调色预设下的实际强调色（auto=主题自带；深色主题用亮变体） */
export function accentOf(theme: CardTheme, presetId: string): string {
  const p = ACCENT_PRESETS.find((x) => x.id === presetId)
  if (!p || p.id === 'auto') return theme.accent
  return theme.mode === 'dark' ? p.dark : p.light
}

/* ---------------- 校验 ---------------- */

// 按 Unicode 码点截断（码元 slice 会把 emoji 切成孤立代理，渲染成乱码）
const s = (v: unknown, max: number): string => {
  if (typeof v !== 'string') return ''
  const t = v.trim()
  const a = [...t]
  return a.length <= max ? t : a.slice(0, max).join('')
}

/** 逐字锚点命中检查（与精排层同一套规则：去空白比较，全文正文范围内找） */
export function anchorHit(blocks: DocBlock[], text: string): boolean {
  const na = squash(text)
  // 少于 6 个字符的「要点」没有语义（模型偶尔返回「的」），逐字红线的意义也在于整句
  if (na.length < 6) return false
  if (!/[一-鿿A-Za-z0-9]/.test(na)) return false
  // 只在 blockText 的单行内匹配：跨列表项/引用行/表格单元格拼出来的句子原文里并不存在
  for (const b of proseOf(blocks)) {
    if (b.k === 'table') {
      // 表格按单元格匹配：把「高收益」「低风险」拼成「高收益低风险」不算逐字原文
      for (const row of [b.head, ...b.rows]) for (const cell of row) if (squash(cell).includes(na)) return true
      continue
    }
    for (const line of blockText(b).split(String.fromCharCode(10))) {
      if (squash(line).includes(na)) return true
    }
  }
  return false
}

/** 从模型输出里取出 JSON：容忍 ```json 围栏、前后解释文字、尾随逗号等常见偏差 */
function jsonPayload(raw: string): string {
  let t = raw.replace(/^\uFEFF/, '').trim()
  // 推理型模型常见「先输出 ```text 思考块，再输出 ```json」：优先取 JSON 围栏，其次才取第一个围栏
  const fences = Array.from(t.matchAll(/```([a-zA-Z]*)\s*([\s\S]*?)```/g))
  const jsonFence = fences.find((f) => /^json$/i.test(f[1]))
  // 没有 json 围栏时只接受“内容本身就是 JSON”的围栏；纯 thinking/text 围栏不能当答案
  const dataFence = jsonFence || fences.find((f) => /^\s*[{[]/.test(f[2]))
  if (dataFence) t = dataFence[2].trim()
  const firstBrace = t.indexOf('{')
  const firstBracket = t.indexOf('[')
  const arr = firstBracket >= 0 && (firstBrace < 0 || firstBracket < firstBrace)
  const first = arr ? firstBracket : firstBrace
  if (first >= 0) {
    const last = arr ? t.lastIndexOf(']') : t.lastIndexOf('}')
    t = t.slice(first, last > first ? last + 1 : undefined)
  }
  return t
}

/** 输出被 max_tokens 截断时，保留最后一个完整 page 对象并补齐括号（不静默丢整份脚本） */
function repairTruncatedJson(text: string): string | null {
  const arrStart = text.trimStart().startsWith('[')
  const first = arrStart ? text.indexOf('[') : text.indexOf('{')
  if (first < 0) return null
  // 根数组 [{...},{...}] 包一层 pages，后面就能按同一套“保留最后一个完整 page”逻辑修复
  const src = (arrStart ? '{"pages":' : '') + text.slice(first)
  const stack: string[] = []
  let inStr = false
  let esc = false
  let lastCompletePage = -1
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') { inStr = true; continue }
    if (ch === '{' || ch === '[') stack.push(ch)
    else if (ch === '}' || ch === ']') {
      stack.pop()
      // pages 数组里的一个 page 对象完整闭合：记下位置，截断发生在它之后就能救回
      if (ch === '}' && stack.length === 2 && stack[0] === '{' && stack[1] === '[') lastCompletePage = i + 1
    }
  }
  if (lastCompletePage < 0) return null
  const head = src.slice(0, lastCompletePage)
  const open: string[] = []
  inStr = false
  esc = false
  for (const ch of head) {
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') inStr = true
    else if (ch === '{' || ch === '[') open.push(ch)
    else if (ch === '}' || ch === ']') open.pop()
  }
  let out = head
  for (let i = open.length - 1; i >= 0; i--) out += open[i] === '[' ? ']' : '}'
  return out
}

/** 模型输出 JSON → CardScript + 拒绝清单。任何偏差走「丢弃该条 + 记录原因」，不抛错 */
export function parseCardScript(raw: string, blocks: DocBlock[], opts: { requireCover?: boolean; maxPoints?: number } = {}): CardScriptResult {
  const requireCover = opts.requireCover !== false
  const maxPoints = Math.max(1, Math.min(16, opts.maxPoints ?? 12))
  let obj: Record<string, unknown>
  let repaired = false
  try {
    const parsed = JSON.parse(jsonPayload(raw)) as unknown
    obj = Array.isArray(parsed) ? { pages: parsed } : (parsed as Record<string, unknown>)
  } catch {
    const fixed = repairTruncatedJson(jsonPayload(raw))
    if (!fixed) return { script: null, rejected: [], error: '模型输出不是合法 JSON（可能被截断）' }
    try {
      const parsed = JSON.parse(fixed) as unknown
      obj = Array.isArray(parsed) ? { pages: parsed } : (parsed as Record<string, unknown>)
      repaired = true
    } catch { return { script: null, rejected: [], error: '模型输出不是合法 JSON（可能被截断）' } }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { script: null, rejected: [], error: '模型输出不是对象' }
  const rejected: string[] = []
  if (repaired) rejected.push('输出达到长度上限：已保留截断前完整的卡片；建议缩短本段或重试')
  const series = s(obj.series, 12)
  if (!series) { rejected.push('系列名：缺'); }
  const pagesIn = Array.isArray(obj.pages) ? obj.pages : []
  // 先解析全部页再按 kind 重排：封面可能出现在第 15 页，不能被“前 14 页”先丢掉
  if (pagesIn.length > 40) rejected.push(`卡片：模型给了 ${pagesIn.length} 页，超过 40 页上限，只保留前 40 页`)
  const pages: CardPage[] = []
  for (const p of pagesIn.slice(0, 40)) {
    if (!p || typeof p !== 'object') { rejected.push('卡片：条目不是对象'); continue }
    const o = p as Record<string, unknown>
    const kind = o.k === 'cover' || o.k === 'point' || o.k === 'end' ? o.k : null
    if (!kind) { rejected.push('卡片：缺类型 k'); continue }
    if (kind === 'cover' && pages.some((x) => x.k === 'cover')) { rejected.push('封面：只能有一张'); continue }
    if (pages.some((x) => x.k === 'end')) { rejected.push('结尾页之后的卡片已忽略'); break }
    const title = s(o.title, kind === 'cover' ? 24 : kind === 'point' ? 18 : 14)
    const minTitle = kind === 'cover' ? 4 : 2
    if ([...title].length < minTitle) { rejected.push(`卡片「${kind}」：标题太短`); continue }
    const page: CardPage = { k: kind, title }
    if (kind === 'cover' || kind === 'end') {
      const sub = s(o.sub, kind === 'cover' ? 26 : 34)
      if (sub) page.sub = sub
    }
    if (kind === 'point' || kind === 'end') {
      const bodyIn = Array.isArray(o.body) ? o.body : []
      // 每页「2 条观点 + 1 句金句」（有金句时）——3 条 64 字 + 90 字金句会挤成 10 行
      const quoteSource = typeof o.quote === 'string' ? o.quote.trim() : ''
      if ([...quoteSource].length > 90) rejected.push(`金句超过 90 字，已截断（${[...quoteSource].length} 字）`)
      const quoteRaw = s(o.quote, 90)
      const quoteOk = !!quoteRaw && anchorHit(blocks, quoteRaw)
      const bodyCap = quoteOk ? 3 : 4
      if (bodyIn.length > bodyCap) rejected.push(`要点：单页给了 ${bodyIn.length} 条，超过 ${bodyCap} 条上限，多余已丢弃`)
      const body: string[] = []
      for (const it of bodyIn.slice(0, bodyCap)) {
        const rawItem = typeof it === 'string' ? it.trim() : ''
        if ([...rawItem].length > 64) rejected.push(`要点超过 64 字，已截断（${[...rawItem].length} 字）`)
        const v = s(it, 64)
        if (!v) continue
        if (!anchorHit(blocks, v)) { rejected.push(`要点「${v.slice(0, 10)}…」：原文中没有这个句子`); continue }
        body.push(v)
      }
      if (body.length) page.body = body
      // 幻觉金句不能让整页只剩 3 条要点：只有通过逐字校验的金句才占名额
      if (quoteRaw) {
        if (!quoteOk) rejected.push(`金句「${quoteRaw.slice(0, 10)}…」：原文中没有这个句子`)
        else page.quote = quoteRaw
      }
    }
    // 要点页至少要有内容（只有标题的空页没有存在价值）
    if (kind === 'point' && !page.body?.length && !page.quote) { rejected.push(`卡片「${title.slice(0, 10)}」：没有要点或金句，已丢弃`); continue }
    pages.push(page)
  }
  // 结构：封面在最前、结尾在最后、中间是要点
  if (!pages.length) return { script: null, rejected, error: rejected.length ? '模型没有产出任何可用卡片' : '模型没有产出卡片' }
  // 封面可能出现在任意位置：提到最前（此前会先丢首页再报「缺少封面」，把有效要点也一起丢掉）
  const cover = pages.find((p) => p.k === 'cover')
  const mid = pages.filter((p) => p.k === 'point')
  const endIn = pages.filter((p) => p.k === 'end').pop()
  const finalPages: CardPage[] = []
  if (cover) finalPages.push(cover)
  else if (requireCover) finalPages.push({ k: 'cover', title: series || '知识卡片', sub: '全文精读' })
  if (mid.length > maxPoints) rejected.push(`要点：模型给了 ${mid.length} 张，超过 ${maxPoints} 张上限，丢弃 ${mid.length - maxPoints} 张`)
  if (mid.length) finalPages.push(...mid.slice(0, maxPoints))
  if (endIn) finalPages.push(endIn)
  if (!endIn && requireCover) {
    // 单次编排没有结尾页时补一张极简结尾；分块解析（requireCover=false）不合成，避免覆盖模型真正的结尾
    finalPages.push({ k: 'end', title: '收藏这篇，随时回来重读', sub: series || undefined })
  }
  return { script: { series: series || '读书笔记', pages: finalPages }, rejected }
}

/* ---------------- 提示词 ---------------- */

/** 卡片脚本提示词：封面钩子 / 每页一个知识点 / 逐字红线 */
export function buildCardPrompt(blocks: DocBlock[], title: string, opts: { pointsOnly?: boolean; cover?: boolean; part?: { index: number; total: number } } = {}): { system: string; user: string } {
  const partNote = opts.part && opts.part.total > 1 ? `（全文第 ${opts.part.index}/${opts.part.total} 部分）` : ''
  const system = opts.pointsOnly
    ? [
        `你是小红书顶级知识博主的卡片编排师。现在只处理文章的一个部分${partNote}，${opts.cover ? '先输出 1 张封面，再编 2-4 张要点卡' : '把这一部分编成 2-4 张要点卡'}。`,
        '输出一个 JSON 对象（不要代码围栏、不要解释文字）：',
        '{ "series": "系列名，沿用封面系列（4-12字）", "pages": [',
        ...(opts.cover ? ['  { "k": "cover", "title": "封面钩子标题，8-18字", "sub": "副题，≤24字" },'] : []),
        '  { "k": "point", "title": "小标题≤16字", "body": ["要点，必须逐字摘自本部分原文≤64字", "要点2", "要点3", "要点4"], "quote": "可选：本部分原文金句≤90字" }',
        '] }',
        '规则：',
        '- 覆盖本部分的**所有小节**，不要只写开头；每页 3-4 条要点，一条一个信息点。',
        '- body 与 quote 必须逐字摘自本部分原文（可跨标点截取连续片段，一个字都不能改）。',
        opts.cover ? '- 不要输出 end（结尾由全文末段统一生成）；本部分内容少时给 2 张即可。' : '- 不要输出 cover / end；本部分内容少时给 2 张即可，但不要漏掉主要论点。',
        `- 本部分正文共 ${proseOf(blocks).length} 块：`
      ].join(String.fromCharCode(10))
    : [
        '你是小红书顶级知识博主的卡片编排师，把一篇文章编成一套竖版知识卡片（3:4）。',
        '输出一个 JSON 对象（不要代码围栏、不要解释文字）：',
        '{',
        '  "series": "系列名，4-12字，如「深度随笔 · 第一课」",',
        '  "pages": [',
        '    { "k": "cover", "title": "封面钩子标题，8-18字，要有点击欲", "sub": "副题，≤24字" },',
        '    { "k": "point", "title": "小标题≤16字", "body": ["要点，必须逐字摘自原文≤64字", "要点2", "要点3", "要点4"], "quote": "可选：金句必须逐字摘自原文≤90字" },',
        '    ...（长文 6-10 张要点页；短文 3-5 张）',
        '    { "k": "end", "title": "≤12字收尾", "sub": "≤30字行动号召", "quote": "最后金句（逐字）" }',
        '  ]',
        '}',
        '规则：',
        '- 每页 3-4 条要点，一条一个信息点；不要用一句话占一页。',
        '- 要点必须覆盖全文的主要小节与论点，不能只总结开头；长文按章节分配页数。',
        '- body 与 quote 必须逐字摘自原文（可跨标点截取连续片段，一个字都不能改）。',
        '- 相邻页不要用同样的句式开头；封面标题要有钩子（数字/对比/悬念）。',
        '- 全套 6-12 张（长文可到 12 张）；只有原文确实缺少可摘句时才少给。',
        `- 原文编号如下（正文共 ${proseOf(blocks).length} 块）：`
      ].join(String.fromCharCode(10))
  return { system, user: buildEditorialInputShared(blocks) }
}

// 与精排层共用「带编号正文」输入（避免循环依赖，直接内联同一实现）
function buildEditorialInputShared(blocks: DocBlock[], maxChars = 9000): string {
  const prose = proseOf(blocks)
  const lines: string[] = []
  let used = 0
  for (let i = 0; i < prose.length && used < maxChars; i++) {
    const b = prose[i]
    const text = blockText(b)
    const head = `[${i}] ${b.k === 'h' ? '标题：' : ''}`
    const remain = Math.max(0, maxChars - used - head.length)
    const body = remain > 0 ? text.slice(0, remain) : ''
    lines.push(head + body)
    used += head.length + body.length + 1
  }
  if (lines.length < prose.length) lines.push('[注意：正文超过本次输入预算，剩余内容未发送给模型]')
  return lines.join('\n')
}

/** 把正文按字符预算切块（优先按块边界；超长段落按句切），供长文分部分编排卡片 */
export function chunkProse(blocks: DocBlock[], maxChars = 8000): DocBlock[][] {
  const chunks: DocBlock[][] = []
  let cur: DocBlock[] = []
  let used = 0
  const flush = (): void => { if (cur.length) { chunks.push(cur); cur = []; used = 0 } }
  // 代码/表格/列表块也可能超过单次输入预算：先用 splitBlock 切成小片，避免提示词侧静默截断
  const flat = proseOf(blocks).flatMap((b) => {
    if (b.k === 'p' || blockText(b).length <= maxChars) return [b]
    if (b.k === 'code' || b.k === 'table' || b.k === 'list' || b.k === 'quote') return splitBlock(b, Math.max(400, Math.floor(maxChars / 4)), true)
    return [b]
  })
  for (const b of flat) {
    const len = blockText(b).length
    if (len > maxChars && b.k === 'p') {
      for (const piece of splitParagraph(b.text, Math.max(200, Math.floor(maxChars / 8)))) {
        const pb: DocBlock = { ...b, text: piece }
        if (used + piece.length > maxChars && cur.length) flush()
        cur.push(pb)
        used += piece.length
      }
      continue
    }
    if (used + len > maxChars && cur.length) flush()
    cur.push(b)
    used += len
  }
  flush()
  return chunks.length ? chunks : [proseOf(blocks)]
}

/* ---------------- 示例脚本（无模型也能预览/审计） ---------------- */

/** 从正文自动拼一套示例卡片（要点=开头几句逐字原句；金句=最长的一段） */
export function demoCardScript(blocks: DocBlock[], title: string): CardScript {
  const prose = proseOf(blocks)
  const sentences: string[] = []
  // 没有正文段落时，从列表项/引用行兜底（只有清单的文章也要能出卡）
  const hasParagraph = prose.some((b) => b.k === 'p' && blockText(b).length >= 12)
  if (!hasParagraph) {
    for (const b of prose) {
      if (b.k === 'list') for (const it of b.items) { const t = inlineSrcText(it.text).trim(); if ([...t].length >= 8) sentences.push(t) }
      if (b.k === 'quote') for (const l of b.lines) { const t = inlineSrcText(l).trim(); if ([...t].length >= 8) sentences.push(t) }
      if (sentences.length >= 12) break
    }
  }
  for (const b of prose) {
    if (b.k !== 'p' || sentences.length >= 12) continue
    // 剥掉行内标记（划线 ==..== 等）：卡片上只能出现干净的原文文字
    const plain = inlineSrcText(b.text)
    for (const sen of plain.split(/(?<=[。！？；])/)) {
      const t = sen.trim()
      if ([...t].length >= 12 && [...t].length <= 60) sentences.push(t)
    }
    if (sentences.length >= 12) break
  }
  const cut = (v: string, max: number): string => { const a = [...v]; return a.length <= max ? v : a.slice(0, max).join('') }
  const series = cut(title, 10) || '读书笔记'
  const pages: CardPage[] = [{ k: 'cover', title: cut(title, 18) || series, sub: '精读卡片 · 由文章自动生成' }]
  // 一页「两句正文 + 一句金句」：饱满且不塌陷（一页一句会让机器门禁如实报空白）
  const groups: string[][] = []
  for (let i = 0; i < sentences.length; i += 4) groups.push(sentences.slice(i, i + 4))
  for (const g of groups.slice(0, 3)) {
    if (g.length < 3) continue
    // 标题取首句前 14 字做钩子，正文用中间两句，金句用第 4 句（每组 4 句：句句不重复）
    pages.push({ k: 'point', title: cut(g[0], 14).replace(/[，。；、:：]$/, ''), body: g.slice(1, 3), quote: g[3] })
  }
  // 金句必须先剥行内标记（==g:..== / **..** 会被原样印在卡片上）
  const plainOf = (b: DocBlock): string => (b.k === 'p' || b.k === 'h') ? inlineSrcText(b.text) : blockText(b)
  const longest = prose.filter((b) => b.k === 'p').map(plainOf).reduce((a, b) => (b.length > a.length ? b : a), '')
  const quote = [...longest].slice(0, 60).join('').replace(/[^。！？]*$/, '') || longest.slice(0, 60)
  pages.push({ k: 'end', title: '收藏这篇，随时重读', sub: series, quote })
  return { series, pages }
}

/* ---------------- 全文分页（默认卡片模式：完整原文，不提炼） ---------------- */

export interface FullPage {
  k: 'cover' | 'content' | 'end'
  /** 封面标题 / 章节标题 / 结尾标题 */
  title?: string
  /** 封面：本期看点（章节标题，最多 3 条）与导语（首段前 90 字） */
  lines?: string[]
  lead?: string
  /** 结尾页：文末金句（逐字取自原文最后一段）与阅读数据 */
  quote?: string
  chars?: number
  minutes?: number
  /** 该页完整内容块（文档模型原样块，保留结构：标题/列表/引用/代码/表格/图片/公式） */
  blocks: DocBlock[]
  /** 预估占用高度（px，渲染后由机器门禁实测复核） */
  est: number
}

export interface FullScript {
  series: string
  pages: FullPage[]
  /** 原文总字数 */
  totalChars: number
}

/** 单行视觉行数：中文按字号宽计算，英文/数字按 0.55 折算 */
const visualLines = (text: string, charsPerLine: number): number => {
  let units = 0
  for (const ch of text) units += /[⺀-鿿＀-￯]/.test(ch) ? 1 : 0.55
  return Math.max(1, Math.ceil(units / charsPerLine))
}

/** 块的卡片高度估算（30px 正文 / 50px 行高 / 31 字每行）——与卡片实际字号同步。
 *  真实分页优先用渲染层实测值（CardMeasure）；这里只做无 DOM 场景的兜底。
 *  注意标题/引用/列表的估值必须贴近 CardBlockView 的真实 CSS（曾把 48px 标题估成 120px，
 *  导致每页只装六成内容、下半页整片空白）。 */
function estBlock(b: DocBlock): number {
  // 图片可能没有 alt：必须在「空文本=0」之前处理，否则整块被当成 0 高
  if (b.k === 'img') return 580
  const body = blockText(b)
  if (!body.trim()) return 0
  if (b.k === 'h') return 38 + visualLines(body, 21) * 54
  if (b.k === 'list') return b.items.reduce((sum, it) => sum + visualLines(inlineSrcText(it.text), 30) * 48 + 14, 20)
  if (b.k === 'quote') return b.lines.reduce((sum, l) => sum + visualLines(inlineSrcText(l), 28) * 47, 20)
  if (b.k === 'code') return b.code.split('\n').length * 42 + 52
  if (b.k === 'table') {
    const cols = Math.max(b.head.length, ...(b.rows || []).map((r) => r.length), 1)
    const c = Math.max(1, Math.floor((872 - cols * 16) / (cols * 24)))
    return (b.rows || []).reduce((sum, r) => sum + Math.max(...Array.from({ length: cols }, (_, i) => visualLines(r[i] || '', c))) * 36 + 18, 0) + 60
  }
  if (b.k === 'math') return 90
  return visualLines(body, 31) * 50 + 20
}

/** 单块是否超高（超了才按类型切分，绝不靠封顶把溢出藏起来） */
const tooTall = (b: DocBlock, limit: number): boolean => estBlock(b) > limit

/** 段落按句切分；无标点的超长串按字数硬切（保证每片 ≤ max 字） */
function splitParagraph(text: string, max = 280): string[] {
  const out: string[] = []
  let cur = ''
  const push = (v: string): void => { const t = v.trim(); if (t) out.push(t) }
  const hardCut = (v: string): void => {
    const chars = [...v]
    for (let i = 0; i < chars.length; i += max) push(chars.slice(i, i + max).join(''))
  }
  for (const sen of text.split(/(?<=[。！？；.!?;])/)) {
    if (!sen.trim()) continue
    if ((cur + sen).length > max) { push(cur); cur = '' }
    if (sen.length > max) { push(cur); cur = ''; hardCut(sen); continue }
    cur += sen
  }
  push(cur)
  return out.length ? out : [text]
}

/** 把一个块切成多个不超高的块（段落按句、代码按行、表格按行、列表按项、引用按行）。
 *  limit 由调用方决定：实测模式下只有「单块高于整页容量」才切，避免无谓碎片。 */
function splitBlock(b: DocBlock, limit = 560, force = false): DocBlock[] {
  if (!force && !tooTall(b, limit)) return [b]
  if (b.k === 'p') return splitParagraph(b.text).map((text) => ({ ...b, text }))
  if (b.k === 'code') {
    // 超长单行（压缩后的 JSON/JS）先按可视宽度折断：卡片是展示层，字符一个不丢；
    // 不折断的话一行就能占满 2-3 页，按行数切完全无效，门禁只能报溢出并跳过该页。
    const lines = b.code.split(String.fromCharCode(10)).flatMap((line) => {
      const chars = [...line]
      if (chars.length <= 36) return [line]
      const parts: string[] = []
      for (let i = 0; i < chars.length; i += 36) parts.push(chars.slice(i, i + 36).join(''))
      return parts
    })
    const per = 12
    const out: DocBlock[] = []
    for (let i = 0; i < lines.length; i += per) out.push({ ...b, code: lines.slice(i, i + per).join(String.fromCharCode(10)) })
    return out
  }
  if (b.k === 'table') {
    const rows = b.rows || []
    const cols = Math.max(b.head.length, ...rows.map((r) => r.length), 1)
    // 每列一行能放多少字：内容宽约 872px，还要扣每格 8px×2 padding（多列时每列只剩 2-3 字）
    const charsPerCol = Math.max(1, Math.floor((872 - cols * 16) / (cols * 24)))
    const rowH = (r: string[]): number => Math.max(...Array.from({ length: cols }, (_, c) => visualLines(r[c] || '', charsPerCol))) * 36 + 18
    const out: DocBlock[] = []
    let chunk: string[][] = []
    let used = 0
    const capRows = Math.max(240, limit - 80) // 给表头（约 56px）和 wrapper 下边距留空间
    const flush = (): void => { if (chunk.length) { out.push({ ...b, rows: chunk }); chunk = []; used = 0 } }
    for (const r of rows) {
      const h = rowH(r)
      if (h <= capRows) {
        // 按累计高度装页，不再固定 8 行（5 列多行单元格 8 行必然超页）
        if (chunk.length && used + h > capRows) flush()
        chunk.push(r)
        used += h
        continue
      }
      // 单行本身高过一页：没有任何「拆行」能不重复/不丢失其它列，
      // 因此把这一行按列展开为「表头：内容」段落，再按句切分（数据完整、可跨页）
      flush()
      for (let c = 0; c < cols; c++) {
        const cell = (r[c] || '').trim()
        if (!cell) continue
        const label = (b.head[c] || `第 ${c + 1} 列`).trim()
        for (const piece of splitParagraph(cell, 180)) out.push({ k: 'p', text: `${label}：${piece}`, line: b.line, lineCount: 1 })
      }
    }
    flush()
    return out.length ? out : [b]
  }
  if (b.k === 'list') {
    // 单条超长列表项按句切分；任务项只有第一片保留勾选框，后续片按普通条目续写（不制造多个勾选框）
    const items = b.items.flatMap((it) => {
      if ([...it.text].length <= 220) return [it]
      return splitParagraph(it.text, 180).map((text, idx) => ({ ...it, text, task: idx === 0 ? it.task : false, done: idx === 0 ? it.done : false, cont: idx > 0 ? true : it.cont }))
    })
    const out: DocBlock[] = []
    const capItems = Math.max(280, limit)
    let chunk: typeof items = []
    let used = 0
    let offset = 0
    const flush = (): void => {
      if (!chunk.length) return
      out.push({ ...b, items: chunk, start: b.start + offset })
      offset += chunk.filter((it) => !it.cont).length
      chunk = []
      used = 0
    }
    for (const it of items) {
      const h = visualLines(inlineSrcText(it.text), 30) * 48 + 14
      if (chunk.length && used + h > capItems) flush()
      chunk.push(it)
      used += h
    }
    flush()
    return out.length ? out : [b]
  }
  if (b.k === 'math') {
    const lines = b.tex.split(String.fromCharCode(10))
    const per = Math.max(4, Math.floor(Math.max(240, limit) / 90))
    const out: DocBlock[] = []
    for (let i = 0; i < lines.length; i += per) out.push({ ...b, tex: lines.slice(i, i + per).join(String.fromCharCode(10)) })
    return out.length ? out : [b]
  }
  if (b.k === 'quote') {
    // 单行超长引用按句切分，避免"一行引用占满三页"
    const lines = b.lines.flatMap((line) => ([...line].length <= 220 ? [line] : splitParagraph(line, 180)))
    const out: DocBlock[] = []
    const capLines = Math.max(220, limit)
    let chunk: string[] = []
    let used = 0
    const flush = (): void => { if (chunk.length) { out.push({ ...b, lines: chunk }); chunk = []; used = 0 } }
    for (const line of lines) {
      const h = visualLines(inlineSrcText(line), 28) * 47
      if (chunk.length && used + h > capLines) flush()
      chunk.push(line)
      used += h
    }
    flush()
    return out.length ? out : [b]
  }
  return [b]
}

/** 渲染层实测结果（纯逻辑分页的「眼睛」）：
 *  - blockH：每个原始块在卡片内容宽度下的真实高度（含外边距）；
 *  - capNoTitle / capWithTitle：无 / 有页标题时内容区的真实可用高度。
 *  估算与真实 CSS 一旦漂移就会造成「每页只装一半、下半页空白」，所以实际分页必须用实测。 */
export interface CardMeasure {
  blockH: (b: DocBlock) => number | undefined
  capNoTitle: number
  capWithTitle: number
  /** 章节标题按真实宽度折行后的高度（含 1 行基准），用于从容量里扣掉多出来的标题行 */
  titleH?: (text: string) => number | undefined
  oneLineTitle?: number
}

/** 全文分页：完整原文按「章节 + 实测高度」切页，结构块原样保留；一字不删、不提炼
 *
 *  分页顺序：先把块装进当前页，装不下才换页。章节标题优先留在当前页（作为页内小标题），
 *  只有「标题 + 两行正文」都放不下才另起一页。单块只有高于整页容量才切分——
 *  不再按固定 560px 把正常段落切碎，避免出现「一页只有三句话」的空页。 */
export function paginateFull(blocks: DocBlock[], title: string, opts: { budget?: number; measure?: CardMeasure } = {}): FullScript {
  title = (title || '').trim()
  // 无实测时的兜底容量：1440 - 上下内边距 - 眉标 - 页脚 - 标题 - 间距，宽 1080 版式约 1040px
  const budget = opts.budget ?? 1040
  const capNo = Math.max(260, opts.measure?.capNoTitle || budget)
  const capWith = Math.max(220, opts.measure?.capWithTitle || budget)
  const prose = proseOf(blocks).filter((b) => b.k !== 'hr')
  const totalChars = [...prose.map(blockText).join('')].length
  const cut = (v: string, max: number): string => { const a = [...v]; return a.length <= max ? v : a.slice(0, max).join('') + '…' }
  const series = cut(title, 12) || '全文卡片'
  const coverLines = prose
    .filter((b) => b.k === 'h' && b.level === 2)
    .map((b) => blockText(b).trim())
    .filter((t2) => t2 && squash(t2) !== squash(title))
    .slice(0, 3)
    .map((t2) => cut(t2, 24))
  const coverLead = (() => {
    const first = prose.find((b) => b.k === 'p' && blockText(b).trim().length >= 20)
    return first ? cut(blockText(first).trim(), 86) : ''
  })()
  const pages: FullPage[] = [{ k: 'cover', title: cut(title, 22) || series, blocks: [], est: 0, lines: coverLines, lead: coverLead || undefined, chars: totalChars, minutes: Math.max(1, Math.round(totalChars / 400)) }]
  const hOf = (b: DocBlock): number => opts.measure?.blockH(b) ?? estBlock(b)
  let cur: DocBlock[] = []
  let curH = 0
  let curTitle = ''
  let curTitleBlock: DocBlock | null = null
  let curTitleExtra = 0
  let firstBlockSeen = false
  const oneLineTitle = opts.measure?.oneLineTitle || 0
  // 标题折成多行时内容区容量要相应扣减（否则长章节标题页会溢出）
  const cap = (): number => (curTitle ? Math.max(220, capWith - curTitleExtra) : capNo)
  const flush = (): void => {
    // 只有标题没有内容的页也要落页（否则连续标题/文末标题会丢）
    if (!cur.length && !curTitle) return
    pages.push({ k: 'content', title: curTitle || undefined, blocks: cur, est: curH })
    cur = []
    curH = 0
    curTitle = ''
    curTitleBlock = null
    curTitleExtra = 0
  }
  for (const raw of prose) {
    // 首个 h1 且与文章标题一致 = 文章题目：封面已展示，跳过；其余标题一律保留
    if (!firstBlockSeen && raw.k === 'h' && raw.level === 1) {
      firstBlockSeen = true
      if (squash(blockText(raw)) === squash(title)) continue
    }
    firstBlockSeen = true
    if (raw.k === 'h' && raw.level <= 2) {
      const t2 = blockText(raw).trim()
      const inPageH = hOf(raw)
      // 留在当前页至少要有「标题 + 两行正文」的空间；否则另起一页当页标题
      if (curH > 0 && curH + inPageH + 140 > cap()) flush()
      if (!cur.length && !curTitle) {
        curTitle = t2
        curTitleBlock = raw
        const measured = opts.measure?.titleH?.(t2) || oneLineTitle
        curTitleExtra = Math.max(0, measured - oneLineTitle)
        continue
      }
      // 页内已有内容：作为页内小标题保留（结构不丢）
      cur.push(raw); curH += inPageH
      continue
    }
    const rawH = hOf(raw)
    // 只有一块单独都装不下一页时才切分；切出的碎片按估值比例分摊实测高度
    const pieces = rawH > capNo - 16 ? splitBlock(raw, capNo - 16, true) : [raw]
    for (const b of pieces) {
      // 切块后的高度直接按碎片自身估算：用「父块实测高 × 估值比例」在表格展开成段落时会放大 10 倍
      const h = pieces.length === 1 ? rawH : Math.max(40, Math.min(rawH, estBlock(b)))
      // 页首标题 + 首块放不下时，不要把标题单独留成一页：能降级为页内标题就降级
      if (!cur.length && curTitle && curTitleBlock && h > cap()) {
        const th = hOf(curTitleBlock)
        if (th + h <= capNo) {
          cur.push(curTitleBlock)
          curH += th
          curTitle = ''
          curTitleBlock = null
          curTitleExtra = 0
        }
      }
      if (curH + h > cap() && (cur.length || curTitle)) flush()
      cur.push(b)
      curH += h
    }
  }
  flush()
  // 末页内容太少时尝试并回上一页（只有确定装得下才合并，避免为消除空白页造成溢出）
  const lastP = pages[pages.length - 1]
  const prevP = pages[pages.length - 2]
  if (lastP?.k === 'content' && prevP?.k === 'content') {
    const lastChars = lastP.blocks.reduce((n, b) => n + [...blockText(b)].length, 0)
    if (lastChars < 140 && (prevP.est || 0) + (lastP.est || 0) <= capWith * 0.98) {
      prevP.blocks = [...prevP.blocks, ...lastP.blocks]
      prevP.est = (prevP.est || 0) + (lastP.est || 0)
      pages.pop()
    }
  }
  // 结尾页不是「空白页」：放文末金句 + 字数/页数/阅读时长，构图才完整
  const lastPageText = (pages[pages.length - 1]?.blocks || []).map((b) => blockText(b)).join('').replace(/\s+/g, '')
  const tailQuote = (() => {
    for (let i = prose.length - 1; i >= 0; i--) {
      const b = prose[i]
      if (b.k !== 'p' && b.k !== 'quote') continue
      const raw = b.k === 'quote' ? (b.lines[b.lines.length - 1] || '') : b.text
      const t = inlineSrcText(raw).trim()
      if ([...t].length < 4) continue
      const sents = t.split(/(?<=[。！？!?])/).filter((x) => x.trim())
      let q = (sents[sents.length - 1] || t).trim()
      const a = [...q]
      // 超长句从开头截（不从中间切），并补省略号，保证读起来是完整的半句
      if (a.length > 52) q = a.slice(0, 51).join('') + '…'
      // 最后一句已经出现在末页正文里时，结尾页不再重复同一句
      if (lastPageText.includes(q.replace(/\s+/g, ''))) continue
      return q
    }
    return ''
  })()
  pages.push({ k: 'end', title: '读完了', blocks: [], est: 0, quote: tailQuote || undefined, chars: totalChars, minutes: Math.max(1, Math.round(totalChars / 400)) })
  return { series, pages, totalChars }
}
