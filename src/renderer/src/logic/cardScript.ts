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
  id: 'paper' | 'signal' | 'ink' | 'editorial'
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
  { id: 'editorial', label: '杂志白', hint: '留白最大的编辑排版，松绿点睛', padX: 104, padY: 112, ornament: 'column', numeral: 'roman', bg: '#faf9f6', ink: '#1a1a1a', sub: '#737373', accent: '#0e7d5e', soft: '#f1f4ef', rule: '#e2ded4', serif: true, mode: 'light' }
]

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
  for (const b of proseOf(blocks)) if (squash(blockText(b)).includes(na)) return true
  return false
}

/** 模型输出 JSON → CardScript + 拒绝清单。任何偏差走「丢弃该条 + 记录原因」，不抛错 */
export function parseCardScript(raw: string, blocks: DocBlock[]): CardScriptResult {
  let obj: Record<string, unknown>
  try { obj = JSON.parse(raw) as Record<string, unknown> } catch { return { script: null, rejected: [], error: '模型输出不是合法 JSON（可能被截断）' } }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { script: null, rejected: [], error: '模型输出不是对象' }
  const rejected: string[] = []
  const series = s(obj.series, 12)
  if (!series) { rejected.push('系列名：缺'); }
  const pagesIn = Array.isArray(obj.pages) ? obj.pages : []
  if (pagesIn.length > 10) rejected.push(`卡片：模型给了 ${pagesIn.length} 页，超过 10 页上限，只保留前 10 页`)
  const pages: CardPage[] = []
  for (const p of pagesIn.slice(0, 10)) {
    if (!p || typeof p !== 'object') { rejected.push('卡片：条目不是对象'); continue }
    const o = p as Record<string, unknown>
    const kind = o.k === 'cover' || o.k === 'point' || o.k === 'end' ? o.k : null
    if (!kind) { rejected.push('卡片：缺类型 k'); continue }
    if (kind === 'cover' && pages.length > 0) { rejected.push('封面：只能有一张且在最前'); continue }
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
      const bodyCap = s(o.quote, 90) ? 2 : 3
      const body: string[] = []
      for (const it of bodyIn.slice(0, bodyCap)) {
        const v = s(it, 64)
        if (!v) continue
        if (!anchorHit(blocks, v)) { rejected.push(`要点「${v.slice(0, 10)}…」：原文中没有这个句子`); continue }
        body.push(v)
      }
      if (body.length) page.body = body
    }
    const quote = s(o.quote, 90)
    if (quote) {
      if (!anchorHit(blocks, quote)) rejected.push(`金句「${quote.slice(0, 10)}…」：原文中没有这个句子`)
      else page.quote = quote
    }
    // 要点页至少要有内容（只有标题的空页没有存在价值）
    if (kind === 'point' && !page.body?.length && !page.quote) { rejected.push(`卡片「${title.slice(0, 10)}」：没有要点或金句，已丢弃`); continue }
    pages.push(page)
  }
  // 结构：封面在最前、结尾在最后、中间是要点
  if (!pages.length) return { script: null, rejected, error: rejected.length ? '模型没有产出任何可用卡片' : '模型没有产出卡片' }
  // 封面可能出现在任意位置：提到最前（此前会先丢首页再报「缺少封面」，把有效要点也一起丢掉）
  const cover = pages.find((p) => p.k === 'cover')
  if (!cover) return { script: null, rejected, error: '缺少封面卡片（模型输出里没有 cover）' }
  const mid = pages.filter((p) => p.k === 'point')
  const endIn = pages.filter((p) => p.k === 'end').pop()
  const finalPages: CardPage[] = [cover]
  if (mid.length) finalPages.push(...mid.slice(0, 7))
  if (endIn) finalPages.push(endIn)
  if (!endIn) {
    // 没有结尾页就补一张以系列名/标题收尾的极简结尾，保证组图完整
    finalPages.push({ k: 'end', title: '收藏这篇，随时回来重读', sub: series || undefined })
  }
  return { script: { series: series || '读书笔记', pages: finalPages }, rejected }
}

/* ---------------- 提示词 ---------------- */

/** 卡片脚本提示词：封面钩子 / 每页一个知识点 / 逐字红线 */
export function buildCardPrompt(blocks: DocBlock[], title: string): { system: string; user: string } {
  const system = [
    '你是小红书顶级知识博主的卡片编排师，把一篇文章编成一套竖版知识卡片（3:4）。',
    '输出一个 JSON 对象（不要代码围栏、不要解释文字）：',
    '{',
    '  "series": "系列名，4-12字，如「深度随笔 · 第一课」",',
    '  "pages": [',
    '    { "k": "cover", "title": "封面钩子标题，8-18字，要有点击欲", "sub": "副题，≤24字" },',
    '    { "k": "point", "title": "小标题≤16字", "body": ["要点，必须逐字摘自原文≤64字", "要点2", "要点3"], "quote": "金句，必须逐字摘自原文≤90字" },',
    '    ...（4-6 张要点页）',
    '    { "k": "end", "title": "≤12字收尾", "sub": "≤30字行动号召", "quote": "最后金句（逐字）" }',
    '  ]',
    '}',
    '规则：',
    '- body 与 quote 必须逐字摘自原文（可跨标点截取连续片段，一个字都不能改）。',
    '- 每张要点页只讲一个知识点；相邻页不要用同样的句式开头。',
    '- 封面标题要有钩子（数字/对比/悬念），不要平铺直叙。',
    '- 全套 6-8 张；宁缺毋滥，没有合适内容就少给几页。',
    `- 原文编号如下（正文共 ${proseOf(blocks).length} 块）：`
  ].join('\n')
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
    const body = text.slice(0, Math.min(400, maxChars - used - head.length))
    lines.push(head + body)
    used += head.length + body.length + 1
  }
  return lines.join('\n')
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

/** 块的卡片高度估算（30px 正文 / 50px 行高 / 30 字每行）——与卡片实际字号同步 */
function estBlock(b: DocBlock): number {
  // 图片可能没有 alt：必须在「空文本=0」之前处理，否则整块被当成 0 高
  if (b.k === 'img') return 560
  const body = blockText(b)
  if (!body.trim()) return 0
  if (b.k === 'h') return 70 + visualLines(body, 16) * 56
  if (b.k === 'list') return b.items.reduce((sum, it) => sum + visualLines(inlineSrcText(it.text), 26) * 50 + 14, 14)
  if (b.k === 'quote') return b.lines.reduce((sum, l) => sum + visualLines(inlineSrcText(l), 28) * 50, 36)
  if (b.k === 'code') return (b.code.split('\n').length + 2) * 42
  if (b.k === 'table') return ((b.rows?.length || 0) + 2) * 50
  if (b.k === 'math') return 90
  return visualLines(body, 30) * 50 + 20
}

/** 单块是否超高（超了就按类型切分，绝不靠封顶把溢出藏起来） */
const tooTall = (b: DocBlock): boolean => estBlock(b) > 560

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
    if (sen.length > max * 1.5) { push(cur); cur = ''; hardCut(sen); continue }
    cur += sen
  }
  push(cur)
  return out.length ? out : [text]
}

/** 把一个块切成多个不超高的块（段落按句、代码按行、表格按行、列表按项、引用按行） */
function splitBlock(b: DocBlock): DocBlock[] {
  if (!tooTall(b)) return [b]
  if (b.k === 'p') return splitParagraph(b.text).map((text) => ({ ...b, text }))
  if (b.k === 'code') {
    const lines = b.code.split('\n')
    const per = 22
    const out: DocBlock[] = []
    for (let i = 0; i < lines.length; i += per) out.push({ ...b, code: lines.slice(i, i + per).join('\n') })
    return out
  }
  if (b.k === 'table') {
    const rows = b.rows || []
    const per = 14
    const out: DocBlock[] = []
    for (let i = 0; i < rows.length; i += per) out.push({ ...b, rows: rows.slice(i, i + per) })
    return out
  }
  if (b.k === 'list') {
    const per = 8
    const out: DocBlock[] = []
    for (let i = 0; i < b.items.length; i += per) out.push({ ...b, items: b.items.slice(i, i + per), start: b.start + i })
    return out
  }
  if (b.k === 'quote') {
    const per = 8
    const out: DocBlock[] = []
    for (let i = 0; i < b.lines.length; i += per) out.push({ ...b, lines: b.lines.slice(i, i + per) })
    return out
  }
  return [b]
}

/** 全文分页：完整原文按「章节 + 视觉高度」切页，结构块原样保留；一字不删、不提炼 */
export function paginateFull(blocks: DocBlock[], title: string, opts: { budget?: number } = {}): FullScript {
  // 内容区可视约 1050px（1440 - 上下内边距 - 眉标 - 页脚）；820 留出标题与呼吸
  const budget = opts.budget ?? 980
  const prose = proseOf(blocks).filter((b) => b.k !== 'hr')
  const totalChars = [...prose.map(blockText).join('')].length
  const cut = (v: string, max: number): string => { const a = [...v]; return a.length <= max ? v : a.slice(0, max).join('') + '…' }
  const series = cut(title, 12) || '全文卡片'
  const pages: FullPage[] = [{ k: 'cover', title: cut(title, 22) || series, blocks: [], est: 0 }]
  let cur: DocBlock[] = []
  let curH = 0
  let curTitle = ''
  let firstBlockSeen = false
  const flush = (): void => {
    // 只有标题没有内容的页也要落页（否则连续标题/文末标题会丢）
    if (!cur.length && !curTitle) return
    pages.push({ k: 'content', title: curTitle || undefined, blocks: cur, est: curH })
    cur = []
    curH = 0
    curTitle = ''
  }
  for (const raw of prose) {
    // 首个 h1 且与文章标题一致 = 文章题目：封面已展示，跳过；其余标题一律保留
    if (!firstBlockSeen && raw.k === 'h' && raw.level === 1) {
      firstBlockSeen = true
      if (squash(blockText(raw)) === squash(title)) continue
    }
    firstBlockSeen = true
    if (raw.k === 'h' && raw.level <= 2) {
      const t2 = blockText(raw)
      const titleH = 70 + visualLines(t2, 16) * 56
      if (curH > 0 && curH + titleH + 240 > budget) flush()
      if (!cur.length && !curTitle) { curTitle = t2; curH += titleH; continue }
      // 页内已有内容：作为页内小标题保留（结构不丢）
      cur.push(raw); curH += titleH
      continue
    }
    for (const b of splitBlock(raw)) {
      const h = estBlock(b)
      if (curH + h > budget && (cur.length || curTitle)) flush()
      cur.push(b)
      curH += h
    }
  }
  flush()
  pages.push({ k: 'end', title: '读完了', blocks: [], est: 0 })
  return { series, pages, totalChars }
}
