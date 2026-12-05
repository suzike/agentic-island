// 灵感便签的 AI 逻辑：内容 → 结构化便签（标题/emoji/Markdown/标签/配色）+ AI 增强搜索。

import type { StickyNote } from '../types'

/** 便签配色盘：色相令牌（卡片背景/边框由色相推导），AI 自动挑 + 用户可手动换 */
export const NOTE_COLORS: { key: string; label: string; h: number }[] = [
  { key: 'emerald', label: '青翠', h: 155 },
  { key: 'sky', label: '晴空', h: 230 },
  { key: 'violet', label: '星紫', h: 300 },
  { key: 'amber', label: '暖阳', h: 75 },
  { key: 'rose', label: '樱粉', h: 350 },
  { key: 'lime', label: '新芽', h: 120 },
  { key: 'coral', label: '珊瑚', h: 40 },
  { key: 'slate', label: '石板', h: 250 }
]

export const colorOf = (key: string): number => NOTE_COLORS.find((c) => c.key === key)?.h ?? 155

/** 正文可读字数：排除图片（内嵌 base64 一张截图就几十万字符，曾把便签字数/阅读时间/高频词全带偏） */
export function noteTextLength(md: string): number {
  return String(md || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\((?:https?:\/\/|data:)[^)]*\)/g, '$1')
    .length
}

/** 把外部/持久化数据收敛成合法便签：一条缺字段的旧数据不能让整页便签崩掉（hydration 不再盲信 JSON） */
export function normalizeNote(raw: unknown, fallbackId: number, now = Date.now()): StickyNote | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const pickStr = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d)
  const pickTime = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : d)
  const md = pickStr(r.md)
  const title = pickStr(r.title).trim() || md.split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find(Boolean)?.slice(0, 40) || '未命名便签'
  const rawTags = Array.isArray(r.tags) ? r.tags : []
  const tags = Array.from(
    new Set(
      rawTags
        .filter((t): t is string => typeof t === 'string')
        .map((t) => t.trim().slice(0, 16))
        .filter(Boolean)
    )
  ).slice(0, 20)
  const color = pickStr(r.color)
  return {
    id: typeof r.id === 'number' && Number.isFinite(r.id) ? r.id : fallbackId,
    emoji: pickStr(r.emoji).trim() || '💡',
    title: title.slice(0, 60),
    md,
    tags,
    color: NOTE_COLORS.some((c) => c.key === color) ? color : 'emerald',
    source: typeof r.source === 'string' ? r.source : undefined,
    createdAt: pickTime(r.createdAt, now),
    updatedAt: pickTime(r.updatedAt, now),
    pinned: r.pinned === true,
    starred: r.starred === true,
    later: r.later === true,
    locked: r.locked === true,
    trashed: r.trashed === true,
    trashedAt: typeof r.trashedAt === 'number' && Number.isFinite(r.trashedAt) ? r.trashedAt : undefined
  }
}

/** AI 生成便签的系统提示：把任意内容整理成图文并茂、排版优美的知识卡片。
 *  关键：长文必须保留全文信息，只重组排版；短碎片才精炼（曾把长文压成 150–500 字，用户 1851 字只剩 1/4）。 */
export function noteSystemPrompt(): string {
  return (
    '你是知识卡片排版师。把用户给的内容整理成一张排版优美的知识便签。' +
    '\n只输出一个 JSON 对象（不要任何其它文字），字段顺序必须是 title、md、emoji、tags、color：' +
    '\n{"title":"简洁有力的标题(≤18字)","md":"Markdown 正文","emoji":"一个最贴切的 emoji","tags":["标签1","标签2","标签3"],"color":"emerald|sky|violet|amber|rose|lime|coral|slate 之一"}' +
    '\nmd 排版规则（重要）：' +
    '\n- 原文是文章/长文（超过约 600 字）时，必须保留原文的全部信息与段落：所有事实、数字、代码、引用、作者观点都不得删减或摘要；只做排版重组（加小标题、列表、加粗重点、引用块），总长不少于原文的 80%；' +
    '\n- 原文是短碎片（不到约 200 字）时，可以精炼成 150–500 字的卡片；' +
    '\n- 代码用 ``` 围栏保留原样；原文中的链接与图片 Markdown 原样保留，不要删除；' +
    '\n- 开头一句话核心观点（**加粗**），结尾一行"💡 启发"；' +
    '\ntags 恰好 2-4 个中文短标签（如：架构、效率、AI、管理）。color 按内容气质挑选。除非原文是英文，否则用简体中文。'
  )
}

/** 从 start 处的 `{` 找配对的结束 `}`（跳过字符串里的括号）；未闭合返回 -1。
 *  不能用 lastIndexOf('}')：截断时 md 里可能刚好有 `}`（代码块/公式），会把后半段内容一起切掉。 */
export function scanJsonObjectEnd(s: string, start: number): number {
  let depth = 0
  let inStr = false
  let esc = false
  for (let i = start; i < s.length; i++) {
    const c = s[i]
    if (inStr) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') inStr = true
    else if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

/** 解析 AI 返回的便签 JSON（先严格解析；截断时按字段提取，保住已生成的 md） */
export function parseAiNote(raw?: string): Pick<StickyNote, 'emoji' | 'title' | 'md' | 'tags' | 'color'> | null {
  if (!raw) return null
  const text = String(raw).trim()
  // 只在整段以围栏开头并结尾时剥外层；否则会把正文里的代码块当成外层围栏（含代码文章必失败）
  const fence = text.match(/^\s*```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i)
  const body0 = fence ? fence[1].trim() : text
  const start = body0.indexOf('{')
  if (start === -1) return null
  const end = scanJsonObjectEnd(body0, start)
  const body = end > start ? body0.slice(start, end + 1) : body0.slice(start)
  const deriveTitle = (md: string): string =>
    md
      .split('\n')
      .map((l) => l.replace(/^#+\s*/, '').trim())
      .find(Boolean)
      ?.slice(0, 40) || ''
  const finish = (o: Record<string, unknown>): Pick<StickyNote, 'emoji' | 'title' | 'md' | 'tags' | 'color'> | null => {
    // 剪藏/模型偶尔把 YAML frontmatter 原样写进正文（title:/source:/author:），阅读器里非常脏
    const md = (typeof o.md === 'string' ? o.md : '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim()
    const title = (typeof o.title === 'string' ? o.title.trim() : '') || deriveTitle(md)
    if (!md) return null
    return {
      emoji: typeof o.emoji === 'string' && o.emoji ? Array.from(o.emoji)[0] : '💡',
      title: title.slice(0, 40),
      md,
      tags: Array.isArray(o.tags) ? o.tags.map((x) => String(x).slice(0, 12)).filter(Boolean).slice(0, 4) : [],
      color: NOTE_COLORS.some((c) => c.key === o.color) ? String(o.color) : 'emerald'
    }
  }
  try {
    return finish(JSON.parse(body) as Record<string, unknown>)
  } catch {
    // 输出被截断（JSON 未闭合）或含未转义换行时逐字段提取：md 保留已生成部分，不整条失败
    const decode = (raw: string): string =>
      raw.replace(/\\(u[0-9a-fA-F]{4}|["\\/bfnrt])/g, (m, c: string) => {
        if (c.length === 5) return String.fromCharCode(parseInt(c.slice(1), 16))
        const map: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }
        return map[c] ?? m
      })
    // 允许字符串未闭合：捕获到下一个未转义引号或文本末尾（模型常把换行/TAB 直接写进字符串）
    const pickLoose = (key: string): string | undefined => {
      const m = new RegExp('"' + key + '"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)').exec(body)
      return m ? decode(m[1]) : undefined
    }
    const md = pickLoose('md')
    if (!md) return null
    const title = pickLoose('title') || deriveTitle(md)
    const tagsText = /"tags"\s*:\s*\[([^\]]*)\]/.exec(body)?.[1] || ''
    const quoted = [...tagsText.matchAll(/"((?:\\.|[^"\\])*)"/g)].map((m) => decode(m[1]))
    const tags = (quoted.length ? quoted : tagsText.split(',').map((x) => x.trim().replace(/^"|"$/g, '')))
      .map((x) => x.trim().slice(0, 12))
      .filter(Boolean)
      .slice(0, 4)
    const emoji = pickLoose('emoji')
    const color = pickLoose('color')
    return {
      emoji: emoji ? Array.from(emoji.trim())[0] : '💡',
      title: title.slice(0, 40),
      md,
      tags,
      color: NOTE_COLORS.some((c) => c.key === color) ? String(color) : 'emerald'
    }
  }
}

/** AI 搜索提示：给出便签索引 + 查询，返回匹配 id 数组（语义匹配，不只是关键词） */
export function noteSearchPrompt(notes: StickyNote[], query: string): string {
  // 索引按条数与总字符双上限：几百条便签全塞进去会超上下文，模型反而只挑前几条
  const rows: string[] = []
  let budget = 6000
  for (const n of notes.slice(0, 200)) {
    const row = `${n.id}｜${n.title}｜${n.tags.join(',')}｜${n.md.replace(/\s+/g, ' ').slice(0, 50)}`
    if (row.length > budget) break
    budget -= row.length + 1
    rows.push(row)
  }
  return (
    `根据用户的查询意图，在下面的便签索引里找出所有相关的便签（语义相关即可，不必字面匹配）。` +
    `\n只输出一个 JSON 数组，元素是便签 id 数字，按相关度排序，最多 12 个，没有则输出 []。` +
    `\n\n查询：${query}\n\n便签索引（id｜标题｜标签｜摘要）：\n${rows.join('\n')}`
  )
}

export function parseSearchIds(raw?: string): number[] | null {
  if (!raw) return null
  const s = String(raw)
  let arr: unknown[] | null = null
  const m = s.match(/\[[^\[\]]*\]/)
  if (m) {
    try {
      const parsed: unknown = JSON.parse(m[0])
      if (Array.isArray(parsed)) arr = parsed
    } catch {
      /* 落到数字兜底 */
    }
  }
  // 模型偶尔输出 ["3","1"] 或 "3, 1"：兜底按数字扫描。但只在"整段就是数字列表"时启用，
  // 否则「共 12 条便签，没有相关」这类说明里的数字会被误当成便签 id。
  if (!arr) {
    if (!/^[\s\d,[\]"']+$/.test(s)) return null
    const nums = s.match(/\d+/g)
    if (!nums || nums.length === 0) return null
    arr = nums
  }
  const ids = Array.from(
    new Set(
      arr
        .map((x) => Number(x))
        .filter((x) => Number.isFinite(x) && Number.isInteger(x) && x > 0)
    )
  ).slice(0, 12)
  return ids
}
