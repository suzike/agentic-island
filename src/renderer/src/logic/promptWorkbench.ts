// 提示词工作台纯逻辑（raw-node 可载：顶层零运行时 import）
import type { Prompt, PromptGroup, PromptLibrary } from '../../../shared/protocol'

// ===== 树与编号 =====

export interface GroupNode {
  group: PromptGroup
  depth: number
  code: string        // 编号（A、A.1、A.2.1）——显示层按 order 生成（R1）
  path: string        // 完整编号路径（含根）
}

const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

export function groupCode(sequence: number): string {
  if (sequence < 1) return '?'
  if (sequence <= 26) return ALPHA[sequence - 1]
  const q = Math.floor((sequence - 1) / 26)
  const r = ((sequence - 1) % 26) + 1
  return q <= 26 ? ALPHA[q - 1] + r : 'Z' + (sequence - 26)
}

/** 分组树展平：按 order 排序、递归 depth、逐层编号；坏父引用按根处理 */
export function buildGroupTree(groups: PromptGroup[]): GroupNode[] {
  const childrenOf = new Map<string | null, PromptGroup[]>()
  for (const g of groups) {
    const key = g.parentId && groups.some((x) => x.id === g.parentId) ? g.parentId : null
    if (!childrenOf.has(key)) childrenOf.set(key, childrenOf.get(key) || [])
    const arr = childrenOf.get(key)!
    arr.push(g)
  }
  const out: GroupNode[] = paddingLeftBuild(childrenOf, null, 0, '')
  return out
}

function paddingLeftBuild(childrenOf: Map<string | null, PromptGroup[]>, parent: string | null, depth: number, prefix: string): GroupNode[] {
  const arr = (childrenOf.get(parent) || []).sort((a, b) => a.order - b.order)
  const out: GroupNode[] = []
  let seq = 0
  for (const g of arr) {
    seq++
    // 编号规则（用户口径）：根层字母（A、B…），子层数字（A.1、A.1.1…）
    const label = depth === 0 ? groupCode(seq) : String(seq)
    const code = prefix ? `${prefix}.${label}` : label
    out.push({ group: g, depth, code, path: code })
    out.push(...paddingLeftBuild(childrenOf, g.id, depth + 1, code))
  }
  return out
}

// ===== 变量模板 =====

/** 提取 {{name}} 变量名（去重保序） */
export function extractVars(body: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const m of body.matchAll(/\{\{\s*([A-Za-z_\u4e00-\u9fa5][A-Za-z0-9_\u4e00-\u9fa5]*)\s*\}\}/g)) {
    if (!seen.has(m[1])) { seen.add(m[1]); out.push(m[1]) }
  }
  return out
}

/** 填槽：vars 缺省回退 defaultValue 再回退 {{name}} 原样保留 */
export function fillTemplate(body: string, values: Record<string, string>): string {
  return body.replace(/\{\{\s*([A-Za-z_\u4e00-\u9fa5][A-Za-z0-9_\u4e00-\u9fa5]*)\s*\}\}/g, (raw, name) => {
    const v = values[name]
    return typeof v === 'string' && v.length > 0 ? v : raw
  })
}

export function tokenEstimate(text: string): number {
  return Math.ceil(text.length / 3)
}

// ===== 编辑器辅助：LangGPT 分区锚点 =====

export interface PromptSection { title: string; line: number }

/** 提取 # 开头的分区标题（LangGPT 结构导航） */
export function langgptSections(body: string): PromptSection[] {
  const out: PromptSection[] = []
  body.split('\n').forEach((line, i) => {
    const m = line.match(/^#{1,3}\s+(.+)/)
    if (m) out.push({ title: m[1].trim().slice(0, 40), line: i })
  })
  return out
}

/** 相对时间（分钟/小时/天） */
export function relTime(ts: number | undefined, now = Date.now()): string {
  if (!ts) return ''
  const d = now - ts
  if (d < 60_000) return '刚刚'
  if (d < 3_600_000) return `${Math.floor(d / 60_000)} 分钟前`
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)} 小时前`
  if (d < 30 * 86_400_000) return `${Math.floor(d / 86_400_000)} 天前`
  return new Date(ts).toLocaleDateString()
}

// ===== 搜索（分词 AND × 字段加权：标题 6 > 标签 4 > 摘要 3 > 正文 1）=====

export interface SearchHit { prompt: Prompt; score: number }

export function searchPrompts(prompts: Prompt[], query: string): SearchHit[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return prompts.map((p) => ({ prompt: p, score: 0 }))
  const hits: SearchHit[] = []
  for (const p of prompts) {
    if (p.trashed) continue
    const title = p.title.toLowerCase()
    const tags = p.tags.join(' ').toLowerCase()
    const summary = (p.summary || '').toLowerCase()
    const body = p.body.toLowerCase()
    let total = 0
    let all = true
    for (const t of terms) {
      let s = 0
      if (title.includes(t)) s += 6
      if (tags.includes(t)) s += 4
      if (summary.includes(t)) s += 3
      if (body.includes(t)) s += 1
      if (s === 0) { all = false; break }
      total += s
    }
    if (all) hits.push({ prompt: p, score: total })
  }
  return hits.sort((a, b) => b.score - a.score || b.prompt.updatedAt - a.prompt.updatedAt)
}

// ===== 行级 diff（LCS）=====
export type DiffRow = { type: 'same' | 'add' | 'del'; text: string }

export function lineDiff(a: string, b: string): DiffRow[] {
  const A = a.split('\n')
  const B = b.split('\n')
  const n = A.length, m = B.length
  if (n * m > 200_000) return [{ type: 'same', text: `（差异过大：${n}x${m} 行）` }]
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const rows: DiffRow[] = []
  let i = 0, j = 0
  while (i < n && j < m) {
    if (A[i] === B[j]) { rows.push({ type: 'same', text: A[i] }); i++; j++ }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { rows.push({ type: 'del', text: A[i] }); i++ }
    else { rows.push({ type: 'add', text: B[j] }); j++ }
  }
  while (i < n) rows.push({ type: 'del', text: A[i++] })
  while (j < m) rows.push({ type: 'add', text: B[j++] })
  return rows
}

// ===== 默认排序权重（置顶 > 热度+效果分 > 更新时间）=====
export function promptScore(p: Prompt): number {
  return Math.log1p(p.useCount) * 2 + (p.rating ? p.rating.good - p.rating.bad : 0)
}

export function sortPromptsDefault(list: Prompt[]): Prompt[] {
  return [...list].sort((a, b) => ((b.pinned ? 1 : 0) - (a.pinned ? 1 : 0)) || (promptScore(b) - promptScore(a)) || (b.updatedAt - a.updatedAt))
}
