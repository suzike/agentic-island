// AI 精排指令层：把「文章 → 杂志排版指令」的模型输出解析并**逐字校验**。
//
// 红线：AI 永不重写正文。模型只能产出：
//  · 编辑文案（kicker 栏目 / deck 导语 / 章节标题 / 编者按）——长度受限的新文案
//  · 带逐字锚点的指令（引文、强调句、划重点）——必须逐字摘自原文，找不到即丢弃
//  · 可视化模块——复用问答富块协议，非法块整体丢弃
// 丢弃的指令连同原因如实返回给调用方（UI 上展示），绝不静默。
// 本文件零运行时依赖（type import + chat.ts 的 parseBlocks），可被离线测试直接加载。

import { parseBlocks } from './chat.ts'
import { wrapMark } from './docModel.ts'
import { blockText, proseOf, squash, type DocBlock } from './docModel.ts'
import type { Block } from '../types.ts'
import type { LayoutPlan } from './wechatHtml.ts'

export interface PlanResult {
  plan: LayoutPlan
  /** 被拒指令（含原因），如实展示给用户 */
  rejected: string[]
  /** 整体失败时才有（plan 为空对象） */
  error?: string
}

type Json = Record<string, unknown>

// 按 Unicode 码点截断（码元 slice 会把 emoji 切成孤立代理，渲染成乱码）
const cut = (v: string, max: number): string => { const a = [...v]; return a.length <= max ? v : a.slice(0, max).join('') }
const asStr = (v: unknown, max: number): string => (typeof v === 'string' ? cut(v.trim(), max) : '')
const asStrList = (v: unknown, max: number, cap: number): string[] => {
  if (!Array.isArray(v)) return []
  const out = v.map((x) => (typeof x === 'string' ? cut(x.trim(), max) : '')).filter(Boolean).slice(0, max)
  return out.slice(0, cap)
}

/** 指令锚点是否逐字命中正文（去空白比较）；命中时返回命中的块下标（prose 序列） */
function locateAnchor(blocks: DocBlock[], text: string): number {
  const na = squash(text)
  if (!na) return -1
  const prose = proseOf(blocks)
  for (let i = 0; i < prose.length; i++) if (squash(blockText(prose[i])).includes(na)) return i
  return -1
}

/** prose 下标 → 全文档块下标（LayoutPlan 的 blockIndex 是全文档下标，给 wechatHtml 用） */
function proseToDoc(blocks: DocBlock[], proseIndex: number): number {
  const b = proseOf(blocks)[proseIndex]
  return b ? blocks.indexOf(b) : -1
}

/** viz 块走问答富块协议校验：非法块整体丢弃；只留排版引擎支持的类型，上限 2 组 */
function validViz(raw: unknown): Block[] | null {
  const list = Array.isArray(raw) ? raw : null
  if (!list?.length) return null
  try {
    const blocks = parseBlocks(JSON.stringify(list))
    if (!blocks?.length) return null
    const okTypes = ['callout', 'stats', 'cards', 'table', 'compare', 'timeline', 'chart', 'ul', 'p']
    const kept = blocks.filter((b) => okTypes.includes(b.t)).slice(0, 2)
    return kept.length ? kept : null
  } catch { return null }
}

/** 模型输出 JSON → LayoutPlan + 拒绝清单。任何偏差都走「丢弃该条 + 记录原因」，不抛错 */
export function parsePlan(raw: string, blocks: DocBlock[]): PlanResult {
  let obj: Json
  try {
    obj = JSON.parse(raw) as Json
  } catch {
    return { plan: {}, rejected: [], error: '模型输出不是合法 JSON（可能被截断），本次精排没有结果' }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { plan: {}, rejected: [], error: '模型输出不是对象' }
  const rejected: string[] = []
  const plan: LayoutPlan = {}
  const prose = proseOf(blocks)

  const kicker = asStr(obj.kicker, 20)
  if (kicker) plan.kicker = kicker
  const deck = asStr(obj.deck, 120)
  if (deck) plan.deck = deck
  const note = asStr(obj.editorNote, 200)
  if (note) plan.editorNote = note

  // sections：blockIndex 指向正文块；同位去重；编号由消费端统一排
  const sectionsRaw = Array.isArray(obj.sections) ? obj.sections : []
  if (sectionsRaw.length > 8) rejected.push(`章节：模型给了 ${sectionsRaw.length} 个，超过 8 个上限，只保留前 8 个`)
  const sections: NonNullable<LayoutPlan['sections']> = []
  const secSeen = new Set<number>()
  for (const s of sectionsRaw.slice(0, 8)) {
    const o = (s && typeof s === 'object' ? s : {}) as Json
    const title = asStr(o.title, 40)
    if (!title) { rejected.push('章节：缺标题'); continue }
    const pi = typeof o.blockIndex === 'number' ? Math.trunc(o.blockIndex) : NaN
    if (!(pi >= 0 && pi < prose.length)) { rejected.push(`章节「${title.slice(0, 12)}」：blockIndex 超范围`); continue }
    const di = proseToDoc(blocks, pi)
    if (di < 0 || secSeen.has(di)) continue
    secSeen.add(di)
    sections.push({ blockIndex: di, number: sections.length + 1, title })
  }
  if (sections.length) plan.sections = sections

  // pulls：text 必须逐字命中原文；blockIndex 用命中的块修正（模型给的仅作参考）
  const pullsRaw = Array.isArray(obj.pulls) ? obj.pulls : []
  if (pullsRaw.length > 3) rejected.push(`引文：模型给了 ${pullsRaw.length} 条，超过 3 条上限，只保留前 3 条`)
  const pulls: NonNullable<LayoutPlan['pulls']> = []
  for (const p of pullsRaw.slice(0, 3)) {
    const o = (p && typeof p === 'object' ? p : {}) as Json
    const text = asStr(o.text, 120)
    if (!text) { rejected.push('引文：缺文本'); continue }
    const hit = locateAnchor(blocks, text)
    if (hit < 0) { rejected.push(`引文「${text.slice(0, 10)}…」：原文中没有这个句子`); continue }
    pulls.push({ blockIndex: proseToDoc(blocks, hit), text })
  }
  if (pulls.length) plan.pulls = pulls

  // emph：anchor 必须逐字命中；与已有划线重叠的句子不再强调；同块去重
  const emphRaw = Array.isArray(obj.emph) ? obj.emph : []
  if (emphRaw.length > 6) rejected.push(`强调：模型给了 ${emphRaw.length} 条，超过 6 条上限，只保留前 6 条`)
  const emph: NonNullable<LayoutPlan['emph']> = []
  const emphSeen = new Set<number>()
  for (const e of emphRaw.slice(0, 6)) {
    const o = (e && typeof e === 'object' ? e : {}) as Json
    const anchor = asStr(o.anchor, 60)
    if (!anchor) { rejected.push('强调：缺 anchor'); continue }
    const hit = locateAnchor(blocks, anchor)
    if (hit < 0) { rejected.push(`强调「${anchor.slice(0, 10)}…」：原文中没有这个句子`); continue }
    const pb = prose[hit]
    if (pb && pb.k !== 'p') { rejected.push(`强调「${anchor.slice(0, 10)}…」：只能强调正文段落`); continue }
    if (pb && wrapMark(pb.text, anchor, 'e') === null) { rejected.push(`强调「${anchor.slice(0, 10)}…」：与已有划线重叠或切在标记边界`); continue }
    const di = proseToDoc(blocks, hit)
    if (di < 0 || emphSeen.has(di)) continue
    emphSeen.add(di)
    emph.push({ blockIndex: di, anchor })
  }
  if (emph.length) plan.emph = emph

  // viz：协议校验 + 数量上限
  const vizRaw = Array.isArray(obj.viz) ? obj.viz : []
  if (vizRaw.length > 2) rejected.push(`可视化：模型给了 ${vizRaw.length} 组，超过 2 组上限，只保留前 2 组`)
  const viz: NonNullable<LayoutPlan['viz']> = []
  for (const v of vizRaw.slice(0, 2)) {
    const o = (v && typeof v === 'object' ? v : {}) as Json
    const valid = validViz(o.blocks)
    if (!valid) { rejected.push('可视化：块协议非法'); continue }
    const pi = typeof o.blockIndex === 'number' ? Math.trunc(o.blockIndex) : NaN
    if (!(pi >= 0 && pi < prose.length)) { rejected.push('可视化：blockIndex 超范围'); continue }
    const di = proseToDoc(blocks, pi)
    if (di < 0) continue
    viz.push({ blockIndex: di, blocks: valid })
  }
  if (viz.length) plan.viz = viz

  // takeaways：每条必须逐字命中原文（保真红线）
  const takeawaysRaw = asStrList(obj.takeaways, 60, 6)
  if (Array.isArray(obj.takeaways) && obj.takeaways.length > 5) rejected.push('划重点：超过 5 条上限，只保留前 5 条')
  const takeaways: string[] = []
  for (const t of takeawaysRaw.slice(0, 5)) {
    if (locateAnchor(blocks, t) < 0) { rejected.push(`划重点「${t.slice(0, 10)}…」：原文中没有这个句子`); continue }
    takeaways.push(t)
  }
  if (takeaways.length) plan.takeaways = takeaways

  const empty = !plan.kicker && !plan.deck && !plan.sections?.length && !plan.pulls?.length && !plan.emph?.length && !plan.viz?.length && !plan.takeaways?.length && !plan.editorNote
  if (empty) return { plan: {}, rejected, error: '模型没有给出任何可用的排版指令' }
  return { plan, rejected }
}

/* ---------------- 提示词 ---------------- */

/** 给模型的正文：带块索引编号，指令用 blockIndex 指回原文 */
export function buildEditorialInput(blocks: DocBlock[], maxChars = 9000): string {
  const prose = proseOf(blocks)
  const lines: string[] = []
  let used = 0
  for (let i = 0; i < prose.length && used < maxChars; i++) {
    const b = prose[i]
    const text = blockText(b)
    const head = `[${i}] ${b.k === 'h' ? '标题：' : ''}`
    const budget = maxChars - used - head.length
    if (budget <= 0) break
    const body = text.slice(0, Math.min(400, budget))
    lines.push(head + body)
    used += head.length + body.length + 1
  }
  return lines.join('\n')
}

/** 精排提示词：明确契约、上限与逐字红线 */
export function buildEditorialPrompt(blocks: DocBlock[]): { system: string; user: string } {
  const user = buildEditorialInput(blocks)
  const system = [
    '你是顶尖杂志的资深编辑，为一篇中文文章设计排版指令。你不改写正文，只产出 JSON 指令。',
    '输出一个 JSON 对象（不要代码围栏、不要解释文字）：',
    '{',
    '  "kicker": "栏目标签，6-12字",',
    '  "deck": "导语，60-110字，概括文章要旨，像杂志封面下方那段话",',
    '  "sections": [{"blockIndex": 数字, "title": "章节标题，6-16字，与正文小标题互补，不要重复其用词"}],',
    '  "pulls": [{"text": "引文，必须逐字摘自正文原句，30-90字，选最有力量的一句"}],',
    '  "emph": [{"anchor": "强调句，必须逐字摘自正文原句，10-40字，选核心判断句"}],',
    '  "viz": [{"blockIndex": 数字, "blocks": [问答富块JSON]}],',
    '  "takeaways": ["每条必须逐字摘自正文原句，20-50字，2-4条"],',
    '  "editorNote": "编者按/读后感，80-150字，第一人称，克制而有温度，可留可空"',
    '}',
    '规则：',
    '- pulls/emph/takeaways 的文本必须逐字摘自正文（可跨标点截取连续片段，但一个字都不能改）。',
    '- viz 用富块协议：stats（2-3 个指标）、compare（左右对照）、timeline（3-5 步）、callout（要点框）、cards（2-3 张卡）。',
    '  数字只能来自正文里出现过的数字，正文没有数据就不要用 stats/chart。',
    '- sections 只在没有小标题的长章节上添加；正文已有小标题就不要重复添加。',
    '- 全部字段可省略；宁缺毋滥，没有合适内容就不要硬凑。',
    `- 正文编号见下（blockIndex 从 0 开始，共 ${proseOf(blocks).length} 块）：`
  ].join('\n')
  return { system, user }
}
