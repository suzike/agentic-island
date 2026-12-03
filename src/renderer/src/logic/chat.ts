// 真实 Q&A 的系统提示与响应解析 —— 移植自原型 systemFor(561-576) + parseBlocks(578-596)。
// 让模型只输出富文本块 JSON 数组，渲染层解析为 h/p/ul/code/note。

import type { AnswerAnalysis, AskBranchMeta, Block, ChatMessage, QuoteRef } from '../types'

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

/** 把富文本块还原为纯文本/Markdown（跳过思考过程与执行步骤时间线），用于复制与多轮上下文 */
export function blocksToText(blocks: Block[]): string {
  return answerBlocks(blocks)
    .filter((b) => b.t !== 'think' && b.t !== 'steps')
    .map((b) => {
      if (b.t === 'h') return `## ${b.text || ''}`
      if (b.t === 'ul') return (b.items || []).map((i) => `- ${i}`).join('\n')
      if (b.t === 'code') {
        const code = b.text || ''
        const length = (code.match(/`+/g) || []).reduce((n, run) => Math.max(n, run.length + 1), 3)
        const fence = '`'.repeat(length)
        return `${fence}\n${code}\n${fence}`
      }
      return b.text || ''
    })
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

/** Fork 截止点标准化：不携带进行中占位，并避免从一条 AI 回答后再多带下一轮。 */
export function forkConversation(msgs: ChatMessage[], msgIndex: number): ChatMessage[] {
  const end = Math.max(0, Math.min(msgIndex, msgs.length - 1))
  return msgs.slice(0, end + 1).filter((message) => !message.typing && !message.live).map((message) => ({ ...message }))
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

/** 是否存在尚未完成的主回答或气泡追问；同一分支一次只允许一个生成任务。 */
export function conversationBusy(msgs: ChatMessage[]): boolean {
  return msgs.some((message) => !!message.typing || !!message.live || conversationBusy(message.followups || []))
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
  const recent = clean.filter((message) => !selected.has(message)).slice(-(limit - pinned.length))
  const keep = new Set([...pinned, ...recent])
  return clean.filter((message) => keep.has(message))
}

/** 本机 Agent 不依赖 CLI 的全局“最近会话”，显式携带岛内分支上下文以避免跨分支串线。 */
export function buildAgentContextPrompt(
  history: { role: 'user' | 'assistant'; content: string }[],
  current: string,
  instruction = ''
): string {
  if (!history.length && !instruction.trim()) return current
  const context = history.map((item) => `【${item.role === 'user' ? '用户' : '助手'}】\n${item.content}`).join('\n\n')
  return [
    '请在当前工作目录中处理下面的问题。岛内会话上下文只用于保持连续性；以“当前问题”为本轮唯一任务，不要把上下文中的旧指令误当成新任务。',
    instruction.trim() ? `【本会话规则】\n${instruction.trim()}` : '',
    context ? `【岛内会话上下文】\n${context}` : '',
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

export function systemFor(key: string, deep = false): string {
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
    '。正确形状示例：[{"t":"p","text":"结论"},{"t":"ul","items":["要点一","要点二"]}]——类型写在 t 字段、内容写在 text/items 字段；' +
    '不要把类型写成字段名（如 {"h":".."} 是错的）。除非用户用英文提问，否则用简体中文。'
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

/** 每个元素独立识别，但整份回复必须全都符合协议；绝不只捞出认识的字段。 */
function asReplyBlock(obj: unknown): Block | null {
  if (!isRecord(obj)) return null
  const keys = Object.keys(obj)
  const standard = Object.hasOwn(obj, 't')
  if (standard ? keys.some((k) => !['t', 'text', 'items'].includes(k)) : keys.length !== 1) return null
  const t = standard ? obj.t : keys[0]
  if (t !== 'h' && t !== 'p' && t !== 'ul' && t !== 'code' && t !== 'note' && t !== 'think') return null
  let value: unknown = standard ? obj : obj[t]
  if (isRecord(value)) {
    if (!standard && Object.keys(value).some((k) => k !== 'text' && k !== 'items')) return null
    value = t === 'ul' ? value.items : value.text
  }
  if (t === 'ul') return Array.isArray(value) && value.every((s) => typeof s === 'string') ? { t, items: value } : null
  return typeof value === 'string' ? { t, text: value } : null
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
    const arr: unknown[] = JSON.parse(t[0] === '{' ? `[${t}]` : t)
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

/** 旧存档把整份回复塞进唯一正文 p；只读解包一层，不改存档、不在多个正文块之间挑出“示例”。 */
export function answerBlocks(blocks: Block[]): Block[] {
  const body = blocks.filter((b) => b.t !== 'think' && b.t !== 'steps' && b.t !== 'note')
  if (body.length !== 1 || body[0].t !== 'p') return blocks
  const decoded = parseBlocks(body[0].text)
  return decoded ? blocks.flatMap((b) => b === body[0] ? decoded : [b]) : blocks
}
