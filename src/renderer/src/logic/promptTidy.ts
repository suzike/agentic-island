// 一键排版（保守清洁档，纯本地零 LLM）+ 密钥检测 + pack/CSV 解析（raw-node 可载）
import type { Prompt, PromptGroup, PromptPack } from '../../../shared/protocol'

/** 密钥样式检测（R9）：命中即警示，不自动脱敏 */
export interface SecretHit { kind: string; preview: string }

const SECRET_PATTERNS: { kind: string; re: RegExp }[] = [
  { kind: 'OpenAI sk-', re: /\bsk-[A-Za-z0-9_-]{16,}\b/g },
  { kind: 'GitHub token', re: /\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{16,}\b/g },
  { kind: 'AWS AKIA', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { kind: 'Slack token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g },
  { kind: 'Bearer', re: /\bBearer\s+[A-Za-z0-9_.-]{20,}\b/g }
]

export function detectSecrets(text: string): SecretHit[] {
  const hits: SecretHit[] = []
  for (const { kind, re } of SECRET_PATTERNS) {
    for (const m of text.matchAll(re)) hits.push({ kind, preview: m[0].slice(0, 6) + '***' })
  }
  return hits
}

/** 一键排版（保守清洁档）：只清格式噪音，绝不改语义 */
export function tidyPromptText(raw: string): string {
  let lines = raw.replace(/\r\n?/g, '\n').split('\n')
  // 围栏状态先扫一遍：代码块内的 quote 行 / 纯 # 行 / 多反引号必须原样保留。
  // 必须记录开围栏的字符与长度：4 反引号里的 ``` 是内容，不是闭合（曾把嵌套示例改坏）。
  let fence: { char: string; len: number } | null = null
  const fenceLine = (l: string): boolean => {
    const m = /^\s*(`{3,}|~{3,})/.exec(l)
    if (!m) return false
    const char = m[1][0], len = m[1].length
    if (!fence) fence = { char, len }
    else if (char === fence.char && len >= fence.len) fence = null
    return true
  }
  lines = lines.map((l) => {
    if (fenceLine(l)) return l
    if (fence) return l
    // ① 去聊天工具污染：行首引用符、聊天窗口的软换行残留
    return l.replace(/^\s*(?:>\s?|#\s*$)/, '').replace(/[ \t]+$/g, '')
  })
  // ② 标点统一：中文语境把半角逗号句号变全角（代码块内不动）
  fence = null
  lines = lines.map((l) => {
    if (fenceLine(l)) return l
    if (fence) return l
    // 有序列表标记（1. / 1)）与数字千分位不能被标点规则改写
    if (/^\s*\d+[.)]\s/.test(l)) return l
    return l
      .replace(/([\u4e00-\u9fa5）】」]),/g, '$1，')
      .replace(/,(?=[\u4e00-\u9fa5（【「])/g, '，')
      // 只把"中文语境"下的句末点变句号：英文句子、版本号/小数不动
      .replace(/([\u4e00-\u9fa5）】」])\.(?![0-9A-Za-z.])/g, '$1。')
  })
  // ④ 连续空行压缩到 1 行、首尾去空行、去纯空白行残留
  const out: string[] = []
  for (const l of lines) {
    if (l.trim() === '' && (out.length === 0 || out[out.length - 1].trim() === '')) continue
    out.push(l)
  }
  while (out.length && out[out.length - 1].trim() === '') out.pop()
  return out.join('\n')
}

// ===== prompt-pack / prompts.chat CSV 解析 =====

/** 解析提示词包 JSON（PromptPack 形状）；返回 { library 片段 } 或 null */
export function parsePromptPack(text: string): { groups: PromptGroup[]; prompts: Prompt[] } | null {
  let data: unknown
  try { data = JSON.parse(text) } catch { return null }
  const pack = data as Partial<PromptPack> & { prompts?: unknown }
  if (!pack || typeof pack !== 'object' || !Array.isArray((pack as { prompts?: unknown }).prompts)) return null
  const now = Date.now()
  const groupIdMap = new Map<string, string>()
  const groups: PromptGroup[] = Array.isArray(pack.groups) ? pack.groups.filter((g) => g && typeof g.id === 'string' && typeof g.name === 'string').map((g, i) => {
    const id = `imp-${now}-g${i}`
    groupIdMap.set(String(g.id), id)
    return {
      id,
      name: String(g.name).slice(0, 80),
      parentId: null, // 导入时拉平层级防 id 冲突
      order: i
    }
  }) : []
  const prompts: Prompt[] = (pack.prompts || []).filter((p) => p && typeof (p as { title?: unknown; body?: unknown }).body === 'string').map((p, i) => {
    const src = p as unknown as Record<string, unknown>
    const rawKind = String(src.kind || '')
    const kind = rawKind === 'method' || rawKind === 'automation' || rawKind === 'command' || rawKind === 'analysis' ? rawKind : 'snippet'
    return {
      id: `imp-${now}-p${i}`,
      title: String(src.title || '未命名').slice(0, 80),
      body: String(src.body).slice(0, 30000),
      groupId: typeof src.groupId === 'string' ? groupIdMap.get(src.groupId) ?? null : null,
      order: i,
      kind,
      tags: Array.isArray(src.tags) ? src.tags.filter((t): t is string => typeof t === 'string' && !!t.trim()).slice(0, 12) : [],
      summary: typeof src.summary === 'string' ? src.summary.slice(0, 500) : undefined,
      useCount: 0,
      createdAt: now,
      updatedAt: now
    } as Prompt
  })
  return { groups, prompts }
}

// ===== 导出（P0-2）：库 → prompts.chat 收录格式 CSV（与 parsePromptsCsv 对称）=====

/** RFC4180 转义：含逗号/引号/CR/LF 的字段加引号，字段内引号翻倍 */
function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? '"' + value.replace(/"/g, '""') + '"' : value
}

/** 导出 CSV：title,body,tags,summary 四列 + 表头行（parsePromptsCsv 跳过首行，导出必须带表头才对称）。
 *  前两列往返一致；tags 空格连接、summary 可空——重新导入时这两列被解析器忽略，不丢数据。 */
export function buildPromptsCsv(items: { title: string; body: string; tags?: string[]; summary?: string }[]): string {
  const rows: string[] = ['title,body,tags,summary']
  for (const x of items) rows.push([csvField(x.title), csvField(x.body), csvField((x.tags || []).join(' ')), csvField(x.summary || '')].join(','))
  return rows.join('\r\n') + '\r\n'
}

/** 幂等判重键（P0-3）：title+body 归一化（换行统一 \n、去首尾空白）后拼接。
 *  不折叠内部空白——提示词正文里的缩进/连续空格是有语义的。 */
export function promptDupKey(title: string, body: string): string {
  const norm = (s: string): string => s.replace(/\r\n?/g, '\n').trim()
  return norm(title) + '\u0000' + norm(body)
}

export interface CsvImportReport { items: Prompt[]; added: number; skipped: number }

/** CSV 导入幂等计划：对每行算 promptDupKey——
 *  库里已存在（未回收）→ 跳过；在回收站里 → 跳过（用户明确删过，不复活）；
 *  本批已出现过 → 跳过；空正文 → 跳过。全部计入 skipped，结果汇报 {added, skipped}。 */
export function planPromptsCsvImport(rows: { title: string; body: string; tags?: string[]; summary?: string }[], library: Prompt[], now = Date.now()): CsvImportReport {
  const live = new Set(library.filter((p) => !p.trashed).map((p) => promptDupKey(p.title, p.body)))
  const trashed = new Set(library.filter((p) => p.trashed).map((p) => promptDupKey(p.title, p.body)))
  const seen = new Set<string>()
  const items: Prompt[] = []
  let skipped = 0
  for (const r of rows) {
    const key = promptDupKey(r.title, r.body)
    if (!r.body.trim() || live.has(key) || trashed.has(key) || seen.has(key)) { skipped++; continue }
    seen.add(key)
    items.push({
      id: `csv-${now}-${items.length}`, title: r.title, body: r.body, groupId: null,
      order: items.length, kind: 'snippet',
      tags: (r.tags || []).filter((t) => typeof t === 'string' && !!t.trim()).slice(0, 12),
      summary: r.summary?.trim() ? r.summary.trim().slice(0, 500) : undefined,
      useCount: 0, createdAt: now, updatedAt: now,
      source: { kind: 'import' }
    })
  }
  return { items, added: items.length, skipped }
}

/** 解析 prompts.chat 的 prompts.csv（act,prompt[,contributor] 两三列；引号转义）。
 *  同时兼容本应用导出的 title,body,tags,summary 四列。 */
export function parsePromptsCsv(text: string): { title: string; body: string; tags?: string[]; summary?: string }[] {
  const rows: { title: string; body: string; tags?: string[]; summary?: string }[] = []
  const lines: string[][] = []
  let cur: string[] = []
  let field = ''
  let inQuote = false
  const s = text.replace(/\r\n?/g, '\n')
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (inQuote) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i++ }
        else inQuote = false
      } else field += c
    } else if (c === '"') inQuote = true
    else if (c === ',' && !inQuote) { cur.push(field); field = '' }
    else if (c === '\n') { cur.push(field); field = ''; lines.push(cur); cur = [] }
    else field += c
  }
  if (field || cur.length) { cur.push(field); lines.push(cur) }
  const header = (lines[0] || []).map((h) => h.trim().toLowerCase())
  const idx = (...names: string[]): number => header.findIndex((h) => names.includes(h))
  const ti = idx('title', 'act') >= 0 ? idx('title', 'act') : 0
  const bi = idx('body', 'prompt') >= 0 ? idx('body', 'prompt') : 1
  const gi = idx('tags')
  const si = idx('summary')
  for (const cols of lines.slice(1)) {
    const title = (cols[ti] || '').trim()
    const body = (cols[bi] || '').trim()
    if (!title || !body) continue
    const tags = gi >= 0 ? (cols[gi] || '').split(/[\s,，]+/).map((t) => t.trim()).filter(Boolean) : undefined
    const summary = si >= 0 ? (cols[si] || '').trim() : undefined
    rows.push({ title: title.slice(0, 80), body: body.slice(0, 30000), tags, summary })
  }
  return rows
}

/** 收录候选启发式（R10）：长度门槛 + 提示词结构特征（标题/角色词/变量/编号规则），避免误打扰 */
export function isPromptCandidate(text: string): boolean {
  const t = text.trim()
  if (t.length < 80) return false
  const features = [
    /^#{1,3}\s+\S/m.test(t),                       // markdown 标题
    /你是|你将扮演|act as|作为一[名个]/i.test(t),    // 角色词
    /\{\{[A-Za-z_\u4e00-\u9fa5]/.test(t),           // 变量占位
    /(?:^|\n)\s*(?:\d+[.)]|[①②③④⑤])/m.test(t),    // 编号规则
    /规则|约束|要求[:：]/.test(t)                    // 规则词
  ]
  const hits = features.filter(Boolean).length
  return hits >= 2 || (t.length > 300 && hits >= 1)
}
