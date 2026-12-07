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
import { blockText, inlineText, parseInline, proseOf, squash, type DocBlock } from './docModel.ts'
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
/** 超长时只在句末截断：宁可短一句，也不要把半句话发布到杂志版面 */
const sentenceCut = (v: string, max: number): { text: string; cut: boolean } => {
  const chars = [...v]
  if (chars.length <= max) return { text: v, cut: false }
  const head = chars.slice(0, max).join('')
  const at = Math.max(head.lastIndexOf('。'), head.lastIndexOf('！'), head.lastIndexOf('？'), head.lastIndexOf('；'), head.lastIndexOf('.'))
  return at >= Math.floor(max * 0.5) ? { text: head.slice(0, at + 1), cut: true } : { text: '', cut: true }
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
  // 模型常把 JSON 包在 ```json 里或加一句前言：先剥围栏、再取首尾花括号，不因格式问题整次失败
  let text2 = raw.trim()
  const fence2 = text2.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence2) text2 = fence2[1].trim()
  const firstBrace = text2.indexOf('{')
  const lastBrace = text2.lastIndexOf('}')
  if (firstBrace >= 0 && lastBrace > firstBrace) text2 = text2.slice(firstBrace, lastBrace + 1)
  let obj: Json
  try {
    obj = JSON.parse(text2) as Json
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
    sections.push({ blockIndex: di, number: sections.length + 1, title, fp: squash(blockText(blocks[di])).slice(0, 40) })
  }
  if (sections.length) plan.sections = sections

  // pulls：text 必须逐字命中原文；blockIndex 用命中的块修正（模型给的仅作参考）
  const pullsRaw = Array.isArray(obj.pulls) ? obj.pulls : []
  if (pullsRaw.length > 3) rejected.push(`引文：模型给了 ${pullsRaw.length} 条，超过 3 条上限，只保留前 3 条`)
  const pulls: NonNullable<LayoutPlan['pulls']> = []
  for (const p of pullsRaw.slice(0, 3)) {
    const o = (p && typeof p === 'object' ? p : {}) as Json
    const rawText = typeof o.text === 'string' ? o.text.trim() : ''
    const sc = sentenceCut(rawText, 120)
    if (!sc.text) { rejected.push(`引文：超过 120 字且找不到句末，已拒绝（${rawText.slice(0, 10)}…）`); continue }
    if (sc.cut) rejected.push('引文：超过 120 字，已在句末截断')
    const text = sc.text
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
    viz.push({ blockIndex: di, blocks: valid, fp: squash(blockText(blocks[di])).slice(0, 40) })
  }
  if (viz.length) plan.viz = viz

  // takeaways：每条必须逐字命中原文（保真红线）；超长只在句末截断
  const takeawaysRaw: string[] = []
  for (const v of (Array.isArray(obj.takeaways) ? obj.takeaways.slice(0, 6) : [])) {
    if (typeof v !== 'string') continue
    const sc = sentenceCut(v.trim(), 60)
    if (!sc.text) { rejected.push(`划重点「${v.slice(0, 10)}…」：超过 60 字且找不到句末，已拒绝`); continue }
    if (sc.cut) rejected.push('划重点：超过 60 字，已在句末截断')
    takeawaysRaw.push(sc.text)
  }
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

/* ---------------- 自动可视化（不调模型，也能在原文适当位置插入精美视觉组件） ---------------- */

/** 关键判断句的信号词：出现这些词的句子更适合做成「核心判断」卡 */
const KEY_HINT = /(必须|只有|本质|核心|关键|唯一|最重要|说到底|归根结底|真正|反而|恰恰)/
/** 数字 + 单位的组合（用于数据卡，值全部来自原文，不推算、不编造） */
// 单位按长度降序（倍速在倍之前、个月在月之前），允许负号；「3 个小时」的「个」是可选中缀
const NUM_UNIT = /(-?\d+(?:\.\d+)?)\s*(个\s*)?(%|％|倍速|小时|分钟|个月|万人|万元|亿|万|倍|次|天|周|月|年|条|页|岁)/g

/** 一句话里抽出「数字 + 单位」及其前面的名词短语（最多 8 字），给数据卡当 label */
function numStats(text: string): Array<{ label: string; value: string; unit: string }> {
  const out: Array<{ label: string; value: string; unit: string }> = []
  for (const m of text.matchAll(NUM_UNIT)) {
    const at = m.index ?? 0
    let raw = m[1]
    const unit = m[3] === '％' ? '%' : m[3]
    // 区间连字符不是负号：「20-30 小时」应取 30，不是 -30
    if (raw.startsWith('-')) {
      const prev = text[at - 1] || ''
      if (/[\d.]/.test(prev)) raw = raw.slice(1)
    }
    const mag = raw.replace(/^-/, '')
    // 排除年份/日期/页码/序号：它们不是「数据」
    if (unit === '年' && /^(?:19|20)\d{2}$/.test(mag)) continue
    if (unit === '页' && /第\s*$/.test(text.slice(Math.max(0, at - 4), at))) continue
    if (/第\s*$/.test(text.slice(Math.max(0, at - 4), at))) continue
    if (unit === '月' && /^\s*\d{1,2}\s*[日号]/.test(text.slice(at + m[0].length))) continue
    const before = text.slice(Math.max(0, at - 14), at).trimEnd()
    // label 只取名词性短语：优先「的」后的词，其次「为/达/共/约/是」前的词；取不到就叫「指标」
    // 优先「的X」（名词），其次数字前最后 2 个汉字（切换/浪费/成本 多为 2-4 字）
    let label = (before.match(new RegExp('的([一-鿿]{2,4})$')) || [])[1]
      || (before.match(new RegExp('([一-鿿]{2})$')) || [])[1] || ''
    // 剥掉副词/动词前缀，留下名词性短语（切换/浪费/花/用 这类动作词不是指标名）
    label = label.replace(/^(大约|将近|超过|不到|只有|平均|每天|每周|每年|每月|每次|全年|一共|总共|必须|需要|抓住|切换|浪费|花费|花了?|用了?|达到|增长|下降|提升|减少|增加|就是|是|有|要|能|会|才|就)+/, '')
    label = label.replace(/^(大约|将近|超过|不到|只有|平均|每天|每周|每年|必须|需要|抓住|花了?|用了?)/, '')
    // 「升了/就是」这类残词不当作指标名：退化为空，由渲染层决定不显示标签
    if (/[了的地得是在]$/.test(label) || label.length < 2) label = ''
    out.push({ label: label || '指标', value: raw, unit })
    if (out.length >= 3) break
  }
  return out
}


/** 段落里最像「核心判断」的一句（逐字，不改写） */
function keySentence(text: string): string | null {
  for (const sen of text.split(/(?<=[。！？；])/)) {
    const t = sen.trim()
    if (t.length >= 12 && t.length <= 70 && KEY_HINT.test(t)) return t
  }
  return null
}

/**
 * 自动可视化：在原文的适当位置插入视觉组件，**只摘取原文内容**（关键判断句 / 数字 / 列表），
 * 不编造、不改写；返回的 blockIndex 是全文档下标，供 buildWechat 在对应块之后插入。
 * 保守策略：每篇最多 4 处，同一块不重复，段落 <40 字不插（信息量不足做卡反而更空）。
 */
export function autoViz(blocks: DocBlock[], max = 4): NonNullable<LayoutPlan['viz']> {
  const prose = proseOf(blocks)
  const out: NonNullable<LayoutPlan['viz']> = []
  let lastAt = -9
  const toDoc = (pi: number): number => {
    const b = prose[pi]
    return b ? blocks.indexOf(b) : -1
  }
  for (let i = 0; i < prose.length && out.length < max; i++) {
    const b = prose[i]
    const text = blockText(b)
    if (!text.trim() || text.length < 24) continue
    // 相邻太近不插（避免视觉组件扎堆）
    // 相邻两段不连续插卡（避免视觉组件扎堆）；隔一段更自然
    if (i - lastAt < 2) continue
    const di = toDoc(i)
    if (di < 0) continue
    // ① 列表 ≥3 项且每项短 → 要点卡（最稳，信息已结构化）
    if (b.k === 'list' && (b.items?.length || 0) >= 3 && b.items.every((it) => it.text.length <= 46)) {
      out.push({ blockIndex: di, blocks: [{ t: 'cards', cards: b.items.slice(0, 3).map((it, n) => ({ title: `${n + 1}`, text: inlineText(parseInline(it.text)) })) }] })
      lastAt = i
      continue
    }
    // ② 段落含 ≥2 个「数字+单位」→ 数据卡（值全部来自原文）
    if (b.k === 'p') {
      const stats = numStats(text)
      if (stats.length >= 2) {
        out.push({ blockIndex: di, blocks: [{ t: 'stats', stats: stats.map((s2) => ({ label: s2.label, value: s2.value, unit: s2.unit })) }] })
        lastAt = i
        continue
      }
      // ③ 含强力判断句 → 核心判断卡（逐字引用）
      const key = keySentence(text)
      if (key) {
        out.push({ blockIndex: di, blocks: [{ t: 'callout', tone: 'accent', title: '核心判断', text: key }] })
        lastAt = i
      }
    }
  }
  return out
}
