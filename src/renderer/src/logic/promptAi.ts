// AI 协议（spec P6-P9）：起草/结构化重组/润色/语义搜索/元数据/体检 —— noteAi 三件套（JSON 协议+尽力解析+失败返回 null）
// 渲染层消费：island.llmComplete(cfg, system, user, deep, history) 返回 { text, reasoning? }

export interface AiTidyResult { title: string; summary: string; tags: string[]; body: string; vars: { name: string; defaultValue?: string; required?: boolean; desc?: string }[] }
export interface AiPolishResult { body: string; changes: string[] }
export interface AiDraftResult { title: string; body: string; summary: string; tags: string[] }
export interface AiSearchResult { ids: string[]; reason: string }
export interface AiMetaResult { title: string; summary: string; tags: string[] }

function jsonOf(text: string): unknown {
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/)
  const raw = fence ? fence[1] : text
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try { return JSON.parse(raw.slice(start, end + 1)) } catch { return null }
}
const strOf = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '')
const arrOf = (v: unknown, max: number, len: number): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, max).map((x) => x.slice(0, len)) : [])

// ===== 系统提示 =====

export const PROMPT_TIDY_SYSTEM = [
  '你是提示词结构化助手。把用户给的原始提示词按 LangGPT 范式重组，输出一个 JSON 对象：',
  '{"title"(≤20字,概括用途),"summary"(≤60字,一句话场景描述),"tags"(2-4个短标签),',
  ' "body"(重组后的完整提示词：# 角色/# 目标/# 规则/# 工作流/# 初始化 分区,保留原文全部语义,把可变部分抽成 {{变量名}}),',
  ' "vars"(数组,每项{"name","defaultValue"?,"required"?,"desc"?},与 body 中的 {{变量}} 一一对应)}',
  '要求：中文；不丢原文信息；只输出 JSON。'
].join('\n')

export function parseAiTidy(text: string): AiTidyResult | null {
  const d = jsonOf(text) as Record<string, unknown> | null
  if (!d || typeof d.body !== 'string' || !d.body.trim()) return null
  const vars = Array.isArray(d.vars) ? d.vars.filter((v) => v && typeof (v as { name?: unknown }).name === 'string').slice(0, 16).map((v) => {
    const x = v as { name: string; defaultValue?: unknown; required?: unknown; desc?: unknown }
    return { name: String(x.name).slice(0, 40), defaultValue: typeof x.defaultValue === 'string' ? x.defaultValue.slice(0, 200) : undefined, required: x.required === true, desc: typeof x.desc === 'string' ? x.desc.slice(0, 120) : undefined }
  }) : []
  return {
    title: strOf(d.title, 40) || '未命名', summary: strOf(d.summary, 120), tags: arrOf(d.tags, 4, 16),
    body: strOf(d.body, 30000), vars
  }
}

// ===== 润色协议（P8）=====
export const POLISH_PRESETS: { id: string; label: string; instruction: string }[] = [
  { id: 'specific', label: '更具体', instruction: '把模糊表述换成可执行的具体指令，补齐缺失的验收标准。' },
  { id: 'concise', label: '更精简', instruction: '删掉冗余与重复，保留全部约束与语义，压缩到最短可执行版本。' },
  { id: 'structure', label: '更结构化', instruction: '按 LangGPT 分区（# 角色/# 目标/# 规则/# 工作流/# 初始化）重组。' },
  { id: 'vars', label: '抽取变量', instruction: '把可变内容抽成 {{变量名}}，并给出变量说明。' }
]

export const PROMPT_POLISH_SYSTEM = [
  '你是提示词优化助手。按指令改写用户的提示词，输出 JSON：',
  '{"body"(改写后的完整提示词),"changes"(数组,2-4条改动说明,每条≤40字)}',
  '要求：中文；保留原意；只输出 JSON。'
].join('\n')

export function polishInstruction(presetId: string, custom?: string): string {
  if (custom && custom.trim()) return `改写指令：${custom.trim()}\n\n提示词原文：`
  const p = POLISH_PRESETS.find((x) => x.id === presetId)
  return `改写指令：${p ? p.instruction : '优化这段提示词'}\n\n提示词原文：`
}

export function parseAiPolish(text: string): AiPolishResult | null {
  const d = jsonOf(text) as Record<string, unknown> | null
  if (!d || typeof d.body !== 'string' || !d.body.trim()) return null
  return { body: strOf(d.body, 30000), changes: arrOf(d.changes, 4, 60) }
}

// ===== 起草协议（P6，人给意图 → AI 起草）=====
export const PROMPT_DRAFT_SYSTEM = [
  '你是提示词工程师。用户给你一句意图描述，你起草一条完整可用的提示词，输出 JSON：',
  '{"title"(≤20字),"summary"(≤60字),"tags"(2-4个),',
  ' "body"(LangGPT 范式：# 角色/# 目标/# 规则/# 工作流/# 初始化；可变处用 {{变量名}}；变量在 vars 中说明)}',
  ' "vars"(数组,{"name","defaultValue"?,"required"?,"desc"?})',
  '要求：中文；即拿即用；只输出 JSON。'
].join('\n')

export function parseAiDraft(text: string): AiDraftResult | null {
  const d = jsonOf(text) as Record<string, unknown> | null
  if (!d || typeof d.body !== 'string' || !d.body.trim()) return null
  return { title: strOf(d.title, 40) || 'AI 起草', summary: strOf(d.summary, 120), tags: arrOf(d.tags, 4, 16), body: strOf(d.body, 30000) }
}

// ===== 语义搜索协议（P9）=====
export const PROMPT_SEARCH_SYSTEM = [
  '你是提示词库检索助手。用户给一个自然语言需求与库的目录（id|标题|摘要|标签），',
  '选出最匹配的条目 id，输出 JSON：{"ids"(最多5个,按匹配度排序),"reason"(≤40字理由)}。只输出 JSON。'
].join('\n')

export function searchIndexLines(items: { id: string; title: string; summary?: string; tags: string[] }[]): string {
  return items.map((x) => `${x.id}|${x.title}|${x.summary || ''}|${x.tags.join('/')}`).join('\n')
}

export function parseAiSearch(text: string): AiSearchResult | null {
  const d = jsonOf(text) as Record<string, unknown> | null
  if (!d) return null
  const ids = arrOf(d.ids, 5, 80)
  if (!ids.length) return null
  return { ids, reason: strOf(d.reason, 80) }
}

// ===== 元数据协议（P9：起名/摘要/标签）=====
export const PROMPT_META_SYSTEM = [
  '你是提示词编目助手。看正文给元数据，输出 JSON：',
  '{"title"(≤20字,概括用途),"summary"(≤60字,一句话场景),"tags"(2-4个短标签)}。只输出 JSON。'
].join('\n')

export function parseAiMeta(text: string): AiMetaResult | null {
  const d = jsonOf(text) as Record<string, unknown> | null
  if (!d) return null
  return { title: strOf(d.title, 40), summary: strOf(d.summary, 120), tags: arrOf(d.tags, 4, 16) }
}

// ===== 体检协议（P14）=====
export const PROMPT_AUDIT_SYSTEM = [
  '你是提示词库体检员。给你库的目录（id|标题|摘要|标签|使用次数），找出问题，输出 JSON：',
  '{"issues"(数组,每项{"kind":"duplicate"|"stale"|"structure"|"tag","ids"(涉及的id数组,≤3),"note"(≤50字建议)})}',
  'kind 语义：duplicate=疑似重复可合并、stale=长期未用且低效、structure=缺角色/规则/验收结构、tag=标签不规范。只输出 JSON。'
].join('\n')

export interface AiAuditIssue { kind: string; ids: string[]; note: string }

export function parseAiAudit(text: string): AiAuditIssue[] | null {
  const d = jsonOf(text) as Record<string, unknown> | null
  if (!d || !Array.isArray(d.issues)) return null
  return d.issues.filter((x) => x && typeof (x as { kind?: unknown }).kind === 'string').slice(0, 20).map((x) => {
    const it = x as { kind: string; ids?: unknown; note?: unknown }
    return { kind: it.kind.slice(0, 16), ids: arrOf(it.ids, 3, 80), note: strOf(it.note, 100) }
  })
}
