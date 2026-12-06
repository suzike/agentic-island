// 知识卡片脚本层（纯逻辑）：AI 产出的「封面 + 要点页 + 结尾页」脚本，逐字校验后交渲染。
//
// 与精排指令层同一红线：引文与要点必须逐字摘自原文（可跨标点截取连续片段，一个字都不能改），
// 标题/副题是受长度约束的编辑文案；任何违规条目丢弃并记录原因，绝不静默。
// 零运行时依赖（type import + docModel），可被离线测试直接加载。

import { blockText, inlineSrcText, proseOf, squash, type DocBlock } from './docModel.ts'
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
  { id: 'paper', label: '静纸', hint: '暖纸 + 衬线大字 + 朱砂点睛，读书与随笔', bg: '#f7f2ea', ink: '#2f2a24', sub: '#7a6f60', accent: '#b5322a', soft: '#fffdf8', rule: '#e4dccd', serif: true, mode: 'light' },
  { id: 'signal', label: '实证', hint: '奶白档案纸 + 电蓝，AI/教程/数据', bg: '#f7f6f2', ink: '#1e2731', sub: '#6b7784', accent: '#2f5ea7', soft: '#ffffff', rule: '#d9dce2', serif: false, mode: 'light' },
  { id: 'ink', label: '墨黑', hint: '近黑底 + 琥珀，科技与观点', bg: '#141414', ink: '#e8e6e1', sub: '#9a958a', accent: '#f0b429', soft: '#1e1e1e', rule: '#333', serif: false, mode: 'dark' },
  { id: 'editorial', label: '杂志白', hint: '留白最大的编辑排版，松绿点睛', bg: '#faf9f6', ink: '#1a1a1a', sub: '#737373', accent: '#0e7d5e', soft: '#ffffff', rule: '#e2ded4', serif: true, mode: 'light' }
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
  if (!na) return false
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
      const body: string[] = []
      for (const it of bodyIn.slice(0, 3)) {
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
  if (pages[0].k !== 'cover') { rejected.push('第一张不是封面，已丢弃'); pages.shift() }
  const cover = pages[0]?.k === 'cover' ? pages[0] : undefined
  const mid = pages.filter((p) => p.k === 'point')
  const endIn = pages.find((p) => p.k === 'end')
  const finalPages: CardPage[] = []
  if (cover) finalPages.push(cover)
  if (mid.length) finalPages.push(...mid.slice(0, 7))
  if (endIn) finalPages.push(endIn)
  if (!finalPages.length || finalPages[0].k !== 'cover') return { script: null, rejected, error: '缺少封面卡片' }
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
  for (const b of prose) {
    if (b.k !== 'p') continue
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
  const longest = prose.filter((b) => b.k === 'p').map((b) => b.text).reduce((a, b) => (b.length > a.length ? b : a), '')
  const quote = [...longest].slice(0, 60).join('').replace(/[^。！？]*$/, '') || longest.slice(0, 60)
  pages.push({ k: 'end', title: '收藏这篇，随时重读', sub: series, quote })
  return { series, pages }
}
