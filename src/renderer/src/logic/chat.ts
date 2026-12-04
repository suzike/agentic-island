// 真实 Q&A 的系统提示与响应解析 —— 移植自原型 systemFor(561-576) + parseBlocks(578-596)。
// 让模型只输出富文本块 JSON 数组，渲染层解析为 h/p/ul/code/note。

import type { AnswerCard, AnswerChartPoint, AnswerCompareSide, AnswerStat, AnswerTimelineItem, AnswerAnalysis, AskBranchMeta, Block, BlockTone, ChatMessage, QuoteRef } from '../types'

/**
 * 引用追问：把用户选中的若干片段（各带可选疑问）+ 本轮输入，组装成发给模型的完整提问。
 * 只影响发给 LLM 的文本；对话气泡仍分开展示（引用卡片 + 纯净问题）。
 */
export function buildQuotedPrompt(quotes: QuoteRef[], text: string): string {
  if (!quotes.length) return text
  // 注意：引用原文用缩进（而非 markdown 的 `>`）——避免把模型带进"markdown 语境"从而放弃 JSON 块协议
  const refs = quotes
    .map((q, i) => {
      const quoted = q.text.split('\n').map((l) => `    ${l}`).join('\n')
      const note = q.note && q.note.trim() ? `\n我的疑问：${q.note.trim()}` : ''
      return `【引用${i + 1}】\n${quoted}${note}`
    })
    .join('\n\n')
  const q = text.trim()
  // 无输入且引用也无疑问时，给一个默认追问，避免发出空问题
  const tail = q || (quotes.some((x) => x.note && x.note.trim()) ? '' : '请针对以上引用内容展开说明。')
  return `关于你上一条回复中的以下内容：\n\n${refs}${tail ? `\n\n${tail}` : ''}`
}

const TONE_LABEL: Record<BlockTone, string> = {
  accent: '提示', info: '说明', success: '已验证', warn: '注意', danger: '风险', focus: '重点'
}

/** 表格/列表降级时折叠换行并转义竖线，避免复制文本把 Markdown 结构拆坏 */
const inlineText = (value: string): string => value.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim()

/** 单个块降级为纯文本（复制、导出、多轮上下文共用）：富块还原成可读的结构化文字。 */
export function blockToText(b: Block): string {
  if (b.t === 'h') return `## ${b.text || ''}`
  if (b.t === 'ul') return (b.items || []).map((i) => `- ${inlineText(i)}`).join('\n')
  if (b.t === 'code') {
    const code = b.text || ''
    const length = (code.match(/`+/g) || []).reduce((n, run) => Math.max(n, run.length + 1), 3)
    const fence = '`'.repeat(length)
    return `${fence}\n${code}\n${fence}`
  }
  if (b.t === 'cards') {
    const lines = (b.cards || []).map((c) => `- **${inlineText(c.title)}**${c.text ? `：${inlineText(c.text)}` : ''}${c.tags?.length ? `（${c.tags.map(inlineText).join(' / ')}）` : ''}`)
    return [b.title ? `**${inlineText(b.title)}**` : '', ...lines].filter(Boolean).join('\n')
  }
  if (b.t === 'stats') {
    return (b.stats || []).map((s) => `- ${inlineText(s.label)}：${inlineText(s.value)}${s.unit ? inlineText(s.unit) : ''}${s.delta ? `（${inlineText(s.delta)}）` : ''}`).join('\n')
  }
  if (b.t === 'table') {
    const head = b.head || []
    if (!head.length) return ''
    const rows = b.rows || []
    return [
      `| ${head.map(inlineText).join(' | ')} |`,
      `| ${head.map(() => '---').join(' | ')} |`,
      ...rows.map((r) => `| ${r.map(inlineText).join(' | ')} |`)
    ].join('\n')
  }
  if (b.t === 'compare') {
    const side = (s?: AnswerCompareSide): string =>
      s ? `**${inlineText(s.title)}**\n${s.items.map((i) => `- ${inlineText(i)}`).join('\n')}` : ''
    return [side(b.left), side(b.right), b.verdict ? `结论：${inlineText(b.verdict)}` : ''].filter(Boolean).join('\n\n')
  }
  if (b.t === 'timeline') {
    return (b.timeline || []).map((item, i) => `${i + 1}. **${inlineText(item.title)}**${item.text ? `：${inlineText(item.text)}` : ''}`).join('\n')
  }
  if (b.t === 'chart') {
    const kind = b.kind === 'line' ? '折线图' : b.kind === 'donut' ? '环形图' : '柱状图'
    const lines = (b.data || []).map((p) => `- ${p.label}：${p.value}${b.unit || ''}`)
    return [`**${b.title || kind}**（${kind}）`, ...lines].join('\n')
  }
  if (b.t === 'callout') {
    return `【${TONE_LABEL[b.tone || 'info']}】${b.title ? `${b.title}：` : ''}${b.text || ''}`
  }
  return b.text || ''
}

/** 把富文本块还原为纯文本/Markdown（跳过思考过程与执行步骤时间线），用于复制与多轮上下文 */
export function blocksToText(blocks: Block[]): string {
  return answerBlocks(blocks)
    .filter((b) => b.t !== 'think' && b.t !== 'steps')
    .map(blockToText)
    .join('\n\n')
}

/** 单条消息可进入模型/知识库的文本；文本附件在后续轮次继续作为上下文。 */
export function chatMessageText(message: ChatMessage): string {
  const body = message.role === 'user' ? message.text || '' : blocksToText(message.blocks || [])
  let attachmentBudget = 48000
  const files = (message.attachments || []).flatMap((item) => {
    const content = item.content?.trim()
    if (!content || attachmentBudget <= 0) return []
    const chunk = content.slice(0, Math.min(20000, attachmentBudget))
    attachmentBudget -= chunk.length
    return [`【附件：${item.name}】\n${chunk}${content.length > chunk.length ? '\n…(内容过长已截断)' : ''}`]
  })
  return [body.trim(), ...files].filter(Boolean).join('\n\n')
}

/** 对话转为可索引 Markdown；排除流式占位与思考链，但保留上下文策略标记。 */
export function conversationToMarkdown(msgs: ChatMessage[], throughIndex = msgs.length - 1): string {
  return msgs
    .slice(0, Math.max(-1, throughIndex) + 1)
    .filter((message) => !message.typing && !message.live)
    .map((message) => {
      const label = message.role === 'user' ? '用户' : 'AI'
      const context = message.contextMode === 'pinned' ? ' · 长期上下文' : message.contextMode === 'excluded' ? ' · 已排除上下文' : ''
      return `## ${label}${context}\n\n${chatMessageText(message)}`
    })
    .filter((part) => !part.endsWith('\n\n'))
    .join('\n\n')
}

/** Fork 截止点标准化：不携带进行中占位/流式分析，并避免从一条 AI 回答后再多带下一轮。 */
export function forkConversation(msgs: ChatMessage[], msgIndex: number): ChatMessage[] {
  const end = Math.max(0, Math.min(msgIndex, msgs.length - 1))
  return msgs.slice(0, end + 1)
    .filter((message) => !message.typing && !message.live)
    .map((message) => message.analyses?.some((a) => a.streaming)
      ? { ...message, analyses: message.analyses.filter((a) => !a.streaming) }
      : { ...message })
}

// 分支 id：原实现为 now*100 + random(0..99)，同一毫秒内新建两个分支有 1% 概率撞 id，
// 撞上时 patchAskBranchMessages 会同时写两条会话（静默串线）。
// 改为"时间戳与上次 id+1 取大"的严格单调序列：任何调用频率下都不重复，且仍贴近时间戳量级。
let lastBranchId = 0
export function newAskBranchMeta(title = '新会话', parentId?: number, forkAt?: number): AskBranchMeta {
  const now = Date.now()
  lastBranchId = Math.max(now, lastBranchId + 1)
  return { id: lastBranchId, title, parentId, forkAt, createdAt: now, updatedAt: now, memory: '', instruction: '' }
}

export function conversationTitle(msgs: ChatMessage[], fallback = '新会话'): string {
  const first = msgs.find((message) => message.role === 'user' && message.text?.trim())
  return (first?.text?.trim() || fallback).replace(/\s+/g, ' ').slice(0, 28)
}

/** 会话导出文档：当前分支全文 + 归档会话附录（只列标题与消息数，避免文件爆炸）。 */
export function exportThreadMarkdown(title: string, msgs: ChatMessage[], archived?: { title: string; count: number }[]): string {
  const visible = msgs.filter((message) => !message.typing && !message.live)
  const head = `# ${title}\n\n> Agentic-Island 问答导出 · ${new Date().toLocaleString('zh-CN')} · ${visible.length} 条消息\n\n---\n\n`
  const body = conversationToMarkdown(msgs)
  const appendix = archived && archived.length
    ? `\n\n---\n\n## 归档会话\n\n${archived.map((s) => `- ${s.title}（${s.count} 条消息）`).join('\n')}\n`
    : ''
  return head + (body || '（空会话）') + appendix
}

/** 将分析结果固定附着到目标回答；同类分析只保留最新一次，不生成主会话消息。 */
export function upsertAnswerAnalysis(msgs: ChatMessage[], msgIndex: number, analysis: AnswerAnalysis): ChatMessage[] {
  if (msgs[msgIndex]?.role !== 'agent') return msgs
  return msgs.map((message, index) => {
    if (index !== msgIndex) return message
    const existing = (message.analyses || []).find((item) => item.action === analysis.action)
    // 已有完成结果时移入 previous；同一轮的流式帧沿用 previous，避免把半截结果当"上一版"
    const previous = existing && !existing.streaming ? { blocks: existing.blocks, at: existing.createdAt } : existing?.previous
    return { ...message, analyses: [...(message.analyses || []).filter((item) => item.action !== analysis.action), { ...analysis, previous }] }
  })
}

/** 是否存在尚未完成的主回答、气泡追问或流式分析；同一分支一次只允许一个生成任务。 */
export function conversationBusy(msgs: ChatMessage[]): boolean {
  return msgs.some((message) =>
    !!message.typing ||
    !!message.live ||
    (message.analyses || []).some((a) => a.streaming) ||
    conversationBusy(message.followups || [])
  )
}

/** 持久化前剔除临时占位和流式帧，避免重启后留下永久“执行中”。 */
export function sanitizeChatMessages(msgs: ChatMessage[]): ChatMessage[] {
  return msgs
    .filter((message) => !message.typing && !message.live)
    .map((message) => {
      const analyses = message.analyses?.filter((item) => !item.streaming)
      if (!message.followups && (!analyses || analyses.length === message.analyses?.length)) return message
      const followups = message.followups ? sanitizeChatMessages(message.followups) : []
      return {
        ...message,
        followups: followups.length ? followups : undefined,
        analyses: analyses && analyses.length ? analyses : undefined
      }
    })
}

/** 持久化限额内优先保留重要消息，再用最近消息补齐，并维持原始时间顺序。 */
export function compactChatMessages(msgs: ChatMessage[], limit = 60): ChatMessage[] {
  if (limit <= 0) return []
  const clean = sanitizeChatMessages(msgs)
  if (clean.length <= limit) return clean
  const pinned = clean.filter((message) => message.contextMode === 'pinned').slice(-limit)
  const selected = new Set(pinned)
  const room = limit - pinned.length
  // room=0 时 slice(0) 会返回全部剩余消息，反而突破上限
  const recent = room > 0 ? clean.filter((message) => !selected.has(message)).slice(-room) : []
  const keep = new Set([...pinned, ...recent])
  return clean.filter((message) => keep.has(message))
}

/** 本机 Agent（Claude Code / Codex）的可视化协议：它们不读 systemFor，必须在 prompt 里明确告知。
 *  围栏只在问答气泡/导出卡渲染（answer 上下文），普通编辑会话里就是一段代码块，不会影响其它场景。 */
export const AGENT_VIZ_PROTOCOL =
  '【可视化回答（可选）】内容适合时，可在正文中用 ```island:viz 围栏插入一个富块 JSON（围栏内只放单个对象；' +
  '普通解释仍用 Markdown，一条回答最多 1–2 个富块，不要整篇可视化）：\n' +
  '{"t":"cards","cards":[{"title":"标题","text":"说明","icon":"file","tone":"info","tags":["标签"]}]}\n' +
  '{"t":"stats","stats":[{"label":"指标","value":"42","unit":"%","delta":"+8%","tone":"success"}]}\n' +
  '{"t":"table","head":["列1","列2"],"rows":[["a","b"]],"highlight":[0]}\n' +
  '{"t":"compare","left":{"title":"A","items":["..."]},"right":{"title":"B","items":["..."]},"verdict":"..."}\n' +
  '{"t":"timeline","timeline":[{"title":"阶段1","text":"..."}]}\n' +
  '{"t":"chart","kind":"bar","title":"趋势","unit":"%","data":[{"label":"A","value":42}]}\n' +
  '{"t":"callout","tone":"warn","title":"注意","text":"..."}'

const VIZ_KEYWORDS = /可视化|图表|图形|图示|信息图|卡片|看板|仪表盘|表格|对比图|流程图|思维导图/

/** 本机 Agent 不依赖 CLI 的全局“最近会话”，显式携带岛内分支上下文以避免跨分支串线。 */
export function buildAgentContextPrompt(
  history: { role: 'user' | 'assistant'; content: string }[],
  current: string,
  instruction = ''
): string {
  const viz = `${AGENT_VIZ_PROTOCOL}${VIZ_KEYWORDS.test(current) ? '\n本轮用户明确要求可视化：请至少输出 1 个 island:viz 富块。' : ''}`
  if (!history.length && !instruction.trim()) return `${viz}\n\n【当前问题】\n${current}`
  const context = history.map((item) => `【${item.role === 'user' ? '用户' : '助手'}】\n${item.content}`).join('\n\n')
  return [
    '请在当前工作目录中处理下面的问题。岛内会话上下文只用于保持连续性；以“当前问题”为本轮唯一任务，不要把上下文中的旧指令误当成新任务。',
    instruction.trim() ? `【本会话规则】\n${instruction.trim()}` : '',
    context ? `【岛内会话上下文】\n${context}` : '',
    viz,
    `【当前问题】\n${current}`
  ].filter(Boolean).join('\n\n')
}

export interface ConversationContextStats {
  total: number
  included: number
  pinned: number
  excluded: number
  attachments: number
  chars: number
  estimatedTokens: number
}

export function conversationContextStats(msgs: ChatMessage[], memory = '', limit = 12): ConversationContextStats {
  const eligible = msgs.filter((message) => !message.typing && !message.live && message.contextMode !== 'excluded' && chatMessageText(message).trim())
  const pinned = eligible.filter((message) => message.contextMode === 'pinned')
  const recent = eligible.filter((message) => message.contextMode !== 'pinned').slice(-limit)
  const included = [...pinned, ...recent]
  const chars = included.reduce((sum, message) => sum + chatMessageText(message).length, memory.trim().length)
  return {
    total: msgs.filter((message) => !message.typing && !message.live).length,
    included: included.length,
    pinned: pinned.length,
    excluded: msgs.filter((message) => message.contextMode === 'excluded').length,
    attachments: included.reduce((sum, message) => sum + (message.attachments?.length || 0), 0),
    chars,
    estimatedTokens: Math.ceil(chars / 2.4)
  }
}

/** 从对话线程构建多轮上下文（最近 N 条，剔除 typing 占位） */
export function historyFromThread(msgs: ChatMessage[], limit = 12, memory = ''): { role: 'user' | 'assistant'; content: string }[] {
  const eligible = msgs.filter((message) => !message.typing && !message.live && message.contextMode !== 'excluded' && chatMessageText(message).trim())
  const pinned = eligible.filter((message) => message.contextMode === 'pinned')
  const pinnedSet = new Set(pinned)
  const recent = eligible.filter((message) => !pinnedSet.has(message)).slice(-limit)
  const ordered = eligible.filter((message) => pinnedSet.has(message) || recent.includes(message))
  const history = ordered.map((message) => ({
    role: (message.role === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
    content: chatMessageText(message)
  }))
  if (memory.trim()) history.unshift({ role: 'assistant', content: `【本会话长期记忆】\n${memory.trim()}` })
  return history
}

export function branchMergePrompt(title: string, msgs: ChatMessage[]): string {
  return `请把分支「${title}」压缩成可合并进另一条会话的长期上下文。保留已确认事实、关键推理、分歧、约束和未解决问题；删除寒暄与重复。\n\n${conversationToMarkdown(msgs).slice(0, 30000)}`
}

export function systemFor(key: string, deep = false, wantsViz = false): string {
  let base: string
  if (key === 'plan') {
    base = '你是编码 Agent，正在与用户讨论一项实施计划。请根据用户的反馈调整或解释计划，语气像协作的工程师。'
  } else if (key.startsWith('agent')) {
    base = '你是编码 Agent，正在某个代码仓库里工作。请根据用户的最新回复调整你的做法，给出更安全或更符合意图的方案，语气像协作的工程师。'
  } else {
    base = '你是嵌入 Windows 顶部灵动岛工具里的编程助手，服务专业工程师。回答要准确、面向工程实践。'
  }
  const blocks =
    '\n\n只输出一个 JSON 数组，不要任何数组以外的文字。每个元素是一个 block，t 取值：' +
    '"h"(小标题,含 text)、"p"(段落,含 text)、"ul"(要点列表,含 items 字符串数组)、"code"(代码/命令,含 text 可多行)、"note"(一句提示,含 text)' +
    (deep ? '、"think"(思考过程,含 text，可多段)' : '') +
    '。需要结构化呈现时可用视觉块：' +
    '"cards"(并列卡片,含 cards:[{title,text?,icon?,tone?,tags?}])、' +
    '"stats"(关键指标,含 stats:[{label,value,unit?,delta?,tone?}])、' +
    '"table"(多行多列表格,含 head:["列名"],rows:[["单元格"]],align?:["l"|"c"|"r"],highlight?:[列号])、' +
    '"compare"(左右对照,含 left:{title,items},right:{title,items},verdict?) 或 "timeline"(阶段/步骤,含 timeline:[{title,text?}])、' +
    '"chart"(数值趋势,含 kind:"bar"|"line"|"donut",data:[{label,value}],unit?,title?) 或 "callout"(强调提示,含 tone:"info"|"success"|"warn"|"danger",text,title?)' +
    '。tone 可选 accent|info|success|warn|danger|focus，只表达语义，不做装饰；icon 取语义名（file/code/shield/check/alert/rocket/zap/brain/database/clock/chart/list/target/lock/sparkles/terminal/git/book/folder/globe/users/wrench/info）。' +
    '正确形状示例：[{"t":"p","text":"结论"},{"t":"ul","items":["要点一","要点二"]}]——类型写在 t 字段、内容写在对应字段；' +
    '不要把类型写成字段名（如 {"h":".."} 是错的）。' +
    '\n\n选块规则（重要）：绝大多数回答仍然用 h/p/ul/code 写清楚即可，视觉块只在内容本身适合时使用——' +
    '① 多个并列项（交付物、方案、模块）→ cards；② 多行多列数据 → table（不要再塞 Markdown 表格或重复列表）；' +
    '③ 取舍/前后差异 → compare；④ 有先后顺序或阶段 → timeline；⑤ 数值比较或趋势 → chart（value 必须是数字，最多 8 个点）；' +
    '⑥ 必须让人一眼看到风险或结论 → callout。一条回答最多 1–2 个视觉块，不要整篇卡片化，简短问答不要用；' +
    '同一份信息只选一种形态。' +
    '数量上限：cards≤12、stats≤8、table≤8列且≤40行、timeline≤20、chart≤8点、compare每侧≤12；' +
    'table.highlight 是列下标（从 0 开始）；stats.value、表格单元格与图例标签建议写成字符串，写数字也能识别。' +
    (wantsViz ? '；本轮用户明确要求可视化：请至少使用 1 个视觉块（cards/stats/table/compare/timeline/chart/callout），不要只写文字' : '') +
    '。除非用户用英文提问，否则用简体中文。'
  if (deep) {
    return (
      base +
      '\n\n采用「深度思考」模式：先用若干个 "think" block 展示你的完整思考过程（拆解问题、列出方案与权衡、推理），' +
      '然后再给出详细、结构完整的回答（h/p/ul/code/note）。think blocks 必须放在最前面。回答要详尽、覆盖边界情况。' +
      blocks
    )
  }
  return base + '\n\n采用「快速」模式：直接给结论，整体控制在 2–5 个 block，简洁准确。' + blocks
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/* ---------------- 富视觉块校验 ----------------
 * 与基础块不同：新块允许额外字段（模型多给 title/说明不会让整份回答降级），
 * 但必需字段缺一个就判非法——整份回答的协议一致性仍是硬要求（见 parseBlocks）。 */
const RICH_BLOCKS = new Set(['cards', 'stats', 'table', 'compare', 'timeline', 'chart', 'callout'])
const TONES = new Set<BlockTone>(['accent', 'info', 'success', 'warn', 'danger', 'focus'])
const cleanText = (v: unknown, max = 2000): string | undefined => {
  // 模型把指标值/年份/单元格写成未加引号的数字是常态，统一按文本收下
  const raw = typeof v === 'number' && Number.isFinite(v) ? String(v) : v
  if (typeof raw !== 'string') return undefined
  const text = raw.trim()
  if (!text) return undefined
  if (text.length <= max) return text
  // 按码点截断：UTF-16 slice 会把 emoji 代理对切出孤立高代理（渲染成 U+FFFD）
  return Array.from(text).slice(0, max).join('')
}
const cleanTone = (v: unknown): BlockTone | undefined =>
  typeof v === 'string' && TONES.has(v as BlockTone) ? (v as BlockTone) : undefined
const cleanList = (v: unknown, maxItems: number, maxLen = 400): string[] | null => {
  if (!Array.isArray(v)) return null
  // 超限取前 N 个而不是整份判非法：模型多给一项不该毁掉整条回答
  const out: string[] = []
  for (const item of v.slice(0, maxItems)) {
    const text = cleanText(item, maxLen)
    if (text) out.push(text)
  }
  return out.length ? out : null
}

function richBlock(obj: Record<string, unknown>, t: string): Block | null {
  if (t === 'cards') {
    if (!Array.isArray(obj.cards) || obj.cards.length < 1) return null
    const cards: AnswerCard[] = []
    for (const item of obj.cards.slice(0, 12)) {
      if (!isRecord(item)) continue
      const title = cleanText(item.title, 80)
      if (!title) continue
      cards.push({
        title,
        text: cleanText(item.text, 600),
        icon: cleanText(item.icon, 24),
        tone: cleanTone(item.tone),
        tags: cleanList(item.tags, 6, 40) || undefined
      })
    }
    return cards.length ? { t: 'cards', cards, title: cleanText(obj.title, 100) } : null
  }
  if (t === 'stats') {
    if (!Array.isArray(obj.stats) || obj.stats.length < 1) return null
    const stats: AnswerStat[] = []
    for (const item of obj.stats.slice(0, 8)) {
      if (!isRecord(item)) continue
      const label = cleanText(item.label, 40)
      const value = cleanText(item.value, 24)
      if (!label || !value) continue
      stats.push({ label, value, unit: cleanText(item.unit, 12), delta: cleanText(item.delta, 24), tone: cleanTone(item.tone) })
    }
    return stats.length ? { t: 'stats', stats } : null
  }
  if (t === 'table') {
    const head = cleanList(obj.head, 8, 60)
    if (!head) return null
    if (!Array.isArray(obj.rows)) return null
    const rows: string[][] = []
    for (const row of obj.rows.slice(0, 40)) {
      if (!Array.isArray(row)) continue
      // 列数以表头为准：少给补空、多给截断（模型偶尔会漏一列，不该整份降级）
      const cells = head.map((_, i) => cleanText(row[i], 400) || '')
      if (!cells.some(Boolean)) continue
      rows.push(cells)
    }
    const align = Array.isArray(obj.align)
      ? head.map((_, i) => (obj.align as unknown[])[i] === 'c' ? 'c' as const : (obj.align as unknown[])[i] === 'r' ? 'r' as const : 'l' as const)
      : undefined
    const highlight = Array.isArray(obj.highlight)
      ? (obj.highlight as unknown[]).filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < head.length)
      : []
    return { t: 'table', head, rows, align, highlight: highlight.length ? highlight : undefined }
  }
  if (t === 'compare') {
    const side = (v: unknown): AnswerCompareSide | null => {
      if (!isRecord(v)) return null
      const title = cleanText(v.title, 40)
      const items = cleanList(v.items, 12, 400)
      return title && items ? { title, items, tone: cleanTone(v.tone) } : null
    }
    const left = side(obj.left)
    const right = side(obj.right)
    if (!left || !right) return null
    return { t: 'compare', left, right, verdict: cleanText(obj.verdict, 400) }
  }
  if (t === 'timeline') {
    if (!Array.isArray(obj.timeline) || obj.timeline.length < 1) return null
    const timeline: AnswerTimelineItem[] = []
    for (const item of obj.timeline.slice(0, 20)) {
      if (!isRecord(item)) continue
      const title = cleanText(item.title, 80)
      if (!title) continue
      timeline.push({ title, text: cleanText(item.text, 600), tone: cleanTone(item.tone) })
    }
    return timeline.length ? { t: 'timeline', timeline } : null
  }
  if (t === 'chart') {
    const kind = obj.kind === 'line' || obj.kind === 'donut' ? obj.kind : 'bar'
    if (!Array.isArray(obj.data) || obj.data.length < 1) return null
    const data: AnswerChartPoint[] = []
    // 解析即收敛到 8 点：渲染与 blocksToText 共用同一份数据，不会出现"图只画 8 点、复制却有 24 点"
    for (const item of obj.data.slice(0, 8)) {
      if (!isRecord(item)) continue
      const label = cleanText(item.label, 40)
      // 数值容错：模型常把单位/千分位写进 value（"42%"、"1,234"），剥掉后再解析
      const numeric = (() => {
        if (typeof item.value === 'number') return item.value
        if (typeof item.value !== 'string') return NaN
        const cleaned = item.value.trim().replace(/[,，\s]/g, '').replace(/[%％]/g, '').replace(/^[¥$€£]/, '')
        if (!cleaned) return NaN
        // 中文数量单位（1.2万 / 8千 / 1.5亿）与 k/m 缩写
        const unit = /^(-?\d+(?:\.\d+)?)([万亿千kKmM])$/.exec(cleaned)
        if (unit) {
          const factor = unit[2] === '万' ? 1e4 : unit[2] === '亿' ? 1e8 : unit[2] === '千' ? 1e3 : unit[2].toLowerCase() === 'k' ? 1e3 : 1e6
          return Number(unit[1]) * factor
        }
        return Number(cleaned)
      })()
      if (!label || !Number.isFinite(numeric)) continue
      data.push({ label, value: numeric })
    }
    return data.length ? { t: 'chart', kind, data, unit: cleanText(obj.unit, 12), title: cleanText(obj.title, 100) } : null
  }
  if (t === 'callout') {
    const text = cleanText(obj.text, 1200)
    if (!text) return null
    const tone: BlockTone = obj.tone === 'success' || obj.tone === 'warn' || obj.tone === 'danger' ? obj.tone : 'info'
    return { t: 'callout', text, tone, title: cleanText(obj.title, 60) }
  }
  return null
}

/** 每个元素独立识别，但整份回复必须全都符合协议；绝不只捞出认识的字段。 */
function asReplyBlock(obj: unknown): Block | null {
  if (!isRecord(obj)) return null
  const keys = Object.keys(obj)
  const standard = Object.hasOwn(obj, 't')
  if (!standard) {
    if (keys.length !== 1) return null
    const t = keys[0]
    // 富块也兼容"类型当字段名"：{"cards":[...]}、{"table":{head,rows}}、{"chart":{...}}
    if (RICH_BLOCKS.has(t)) {
      const value = obj[t]
      if (isRecord(value)) return richBlock({ t, ...value }, t)
      if (Array.isArray(value)) return richBlock({ t, [t]: value }, t)
      return null
    }
    if (t !== 'h' && t !== 'p' && t !== 'ul' && t !== 'code' && t !== 'note' && t !== 'think') return null
    let value: unknown = obj[t]
    if (isRecord(value)) {
      if (Object.keys(value).some((k) => k !== 'text' && k !== 'items')) return null
      value = t === 'ul' ? value.items : value.text
    }
    if (t === 'ul') return Array.isArray(value) && value.every((s) => typeof s === 'string') ? { t, items: value } : null
    return typeof value === 'string' ? { t, text: value } : null
  }
  const t = obj.t
  if (typeof t !== 'string') return null
  if (RICH_BLOCKS.has(t)) return richBlock(obj, t)
  if (keys.some((k) => !['t', 'text', 'items'].includes(k))) return null
  if (t !== 'h' && t !== 'p' && t !== 'ul' && t !== 'code' && t !== 'note' && t !== 'think') return null
  const body = t === 'ul' ? obj.items : obj.text
  if (t === 'ul') return Array.isArray(body) && body.every((s) => typeof s === 'string') ? { t, items: body } : null
  return typeof body === 'string' ? { t, text: body } : null
}

/** 只删除字符串外的尾逗号（不能用全局正则：代码/正则里的 `,]`、`, }` 会被改坏） */
function stripTrailingCommas(s: string): string {
  let out = ''
  let inStr = false
  let esc = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (inStr) {
      out += c
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') { inStr = true; out += c; continue }
    if (c === ',') {
      let j = i + 1
      while (j < s.length && /\s/.test(s[j])) j++
      if (s[j] === ']' || s[j] === '}') continue
    }
    out += c
  }
  return out
}

/** 裸数组，或 DeepSeek 的单个 / 逗号并列对象。围栏（包括纯 JSON 围栏）是用户可复制的示例，不是协议。 */
export function parseBlocks(raw?: string, opts: { allowFence?: boolean } = {}): Block[] | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  // 只有"本轮回答"允许剥掉整段代码围栏：模型偶尔把协议 JSON 包进 ```json。
  // 默认保持严格——技术文档里的 JSON 示例不能被误当成回答协议。
  const fenced = opts.allowFence ? /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed) : null
  const t = fenced ? fenced[1].trim() : trimmed
  if (!(t.startsWith('[') && t.endsWith(']')) && !(t.startsWith('{') && t.endsWith('}'))) return null
  // 首个非空行已按 Markdown 缩进为代码时，不因 trim 而把示例升级成回答。
  if (/^(?:[^\S\n]*\n)*(?: {4}|[ ]*\t)/.test(raw)) return null
  try {
    const json = t[0] === '{' ? `[${t}]` : t
    // 本轮回答容错：严格解析失败后才做尾逗号容错（只动字符串外的逗号，不破坏代码内容）
    let arr: unknown[]
    try {
      arr = JSON.parse(json) as unknown[]
    } catch {
      arr = JSON.parse(stripTrailingCommas(json)) as unknown[]
    }
    const blocks: Block[] = []
    for (const item of arr) {
      const block = asReplyBlock(item)
      if (!block) return null
      blocks.push(block)
    }
    return blocks.length ? blocks : null
  } catch { return null }
}

/** 通用 Markdown 兜底（本机 Agent 也直接调用）：不剥围栏、方括号、缩进或截断处的原文。 */
export function looseBlocks(raw?: string): Block[] {
  return parseBlocks(raw) ?? [{ t: 'p', text: raw ?? '' }]
}

/** 本轮回答收尾：严格解析之外，只容忍"短前置说明 + 完整 JSON 外壳"（模型最常见的偏差）。 */
export function parseAnswerBlocks(raw?: string): Block[] | null {
  const strict = parseBlocks(raw, { allowFence: true })
  if (strict) return strict
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  const candidates = ['[', '{']
    .map((mark) => text.indexOf(mark))
    .filter((index) => index > 0)
  if (!candidates.length) return null
  const start = Math.min(...candidates)
  const prefix = text.slice(0, start).trim()
  // 只容忍一行短说明；正文里成段的 JSON 示例仍按原文显示
  if (!prefix || prefix.length > 80 || /\n\s*\n/.test(prefix)) return null
  // 前缀后的围栏可能还带着尾部 ```（模型常写成"说明 + ```json 围栏"）
  const body = text.slice(start).replace(/\n?\s*```\s*$/, '').trim()
  return parseBlocks(body, { allowFence: true })
}

/** 回答完成的最终块：解析 → 已闭合块兜底（截断流不再整段变裸 JSON）→ Markdown 原文。 */
export function finalAnswerBlocks(raw?: string): Block[] {
  const parsed = parseAnswerBlocks(raw)
  if (parsed) return parsed
  const streamed = streamBlocks(raw)
  if (streamed.blocks.length) {
    const note: Block[] = streamed.pending
      ? [{ t: 'note', text: '回答格式不完整（可能被截断），以上为可解析部分。' }]
      : streamed.skipped
        ? [{ t: 'note', text: `有 ${streamed.skipped} 个格式无效的块已跳过，其余内容正常显示。` }]
        : []
    return [...streamed.blocks, ...note]
  }
  return looseBlocks(raw)
}

/** 富视觉块判定（渲染分发与 viz 围栏校验共用） */
export const isRichBlock = (t: Block['t']): boolean =>
  t === 'cards' || t === 'stats' || t === 'table' || t === 'compare' || t === 'timeline' || t === 'chart' || t === 'callout'

/** 流式增量解析：从半截协议 JSON 里捞出已经闭合的块，供边生成边渲染。
 * 只做字符串感知的括号匹配 + JSON.parse，不 eval；形状不对时由调用方回退 Markdown。
 * pending=true 表示还有未闭合的尾部（渲染层用骨架占位，不显示 JSON 原文）。 */
export function streamBlocks(raw?: string): { blocks: Block[]; pending: boolean; skipped?: number } {
  if (typeof raw !== 'string') return { blocks: [], pending: false }
  // 流式也剥离开头的 ```json 围栏：否则整段 JSON 代码块会一直显示到收尾
  let text = raw.trimStart().replace(/^```(?:json)?\s*\r?\n/i, '')
  // 容忍一格短前置说明（"好的，以下是…"）：模型经常违反"只输出数组"的约束
  if (!/^[\[{]/.test(text)) {
    const hit = text.search(/[\[{]/)
    const prefix = hit > 0 ? text.slice(0, hit).trim() : ''
    if (hit > 0 && prefix.length <= 80 && !/\n\s*\n/.test(prefix)) text = text.slice(hit)
  }
  const multi = text.startsWith('[')
  const single = !multi && text.startsWith('{')
  if (!multi && !single) return { blocks: [], pending: false }
  const blocks: Block[] = []
  let skipped = 0
  let i = multi ? 1 : 0
  // 出现非对象内容（如 Markdown 的 [TODO]）即判定"不是协议"，不再等待骨架
  let malformed = false
  while (i < text.length) {
    // 数组与"逗号并列对象"变体都允许对象之间用空白/逗号分隔
    while (i < text.length && /[\s,]/.test(text[i])) i++
    if (i >= text.length) break
    if (text[i] !== '{') { malformed = true; break }
    const start = i
    let depth = 0
    let inString = false
    let escaped = false
    for (; i < text.length; i++) {
      const ch = text[i]
      if (inString) {
        if (escaped) escaped = false
        else if (ch === '\\') escaped = true
        else if (ch === '"') inString = false
        continue
      }
      if (ch === '"') inString = true
      else if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        if (depth === 0) { i++; break }
      }
    }
    if (depth !== 0) return { blocks, pending: true, skipped }
    try {
      const block = asReplyBlock(JSON.parse(text.slice(start, i)))
      // 单个坏块（如图表值全非法）只跳过它，继续解析后面的块；不能丢掉其后整段回答
      if (block) blocks.push(block)
      else skipped++
    } catch { skipped++ }
  }
  return { blocks, pending: !malformed && multi && !/\]\s*$/.test(text), skipped }
}

/** 旧存档把整份回复塞进唯一正文 p；只读解包一层，不改存档、不在多个正文块之间挑出“示例”。 */
export function answerBlocks(blocks: Block[]): Block[] {
  const body = blocks.filter((b) => b.t !== 'think' && b.t !== 'steps' && b.t !== 'note')
  if (body.length !== 1 || body[0].t !== 'p') return blocks
  const decoded = parseBlocks(body[0].text)
  return decoded ? blocks.flatMap((b) => b === body[0] ? decoded : [b]) : blocks
}
