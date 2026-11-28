// §F.6 决策记忆深化（北极星④）：记忆导出 / 跨规则共享的**纯逻辑**。
// raw-node 测试约束：本文件零运行时 import，渲染层与 scripts/test-super-memory-cadence.ts 共用。
// 硬边界（spec）：decisions.jsonl 原始裁决日志绝不进导出——本模块只接受**记忆 md 文本**，
// 调用方（SuperMemoryPanel）从 userData/super/memory/<rule>.md 读内容，裁决记录永远不进这里。

/** 一条记忆条目：text=偏好描述；source=来源卡片 ID（可空，共享/手写条目可能没有） */
export interface SuperMemoryEntry {
  text: string
  source: string
}

/** 单规则记忆导出文件形状（v1） */
export interface SuperMemoryExportFile {
  version: 1
  /** ISO 8601 导出时刻 */
  exportedAt: string
  /** 导出时的规则名（冗余 sourceRule 便于人读） */
  rule: string
  sourceRule: string
  entries: SuperMemoryEntry[]
}

/** 全部规则合并导出文件形状（v1）：rules 键 = 规则名 */
export interface SuperMemoryExportAllFile {
  version: 1
  exportedAt: string
  rules: Record<string, { entries: SuperMemoryEntry[] }>
}

/** 记忆 md 的条目行形状（SuperRulePanels 写入格式）：`- 文本` 或 `- 文本（来源卡 #id）` */
export const memoryLine = (text: string, source?: string): string =>
  `- ${text}${source ? `（来源卡 #${source}）` : ''}`

const SOURCE_TAIL = /（来源卡 #([^（）]+)）\s*$/
const MAX_ENTRY_TEXT = 400

/**
 * 从记忆 md 里解析条目（跳过标题/空行/说明文字；共享节的标题也不算条目）。
 * 只认 `- ` 开头的行——与 memoryLine 写入格式对称，解析不出来源就是空串。
 */
export function parseMemoryEntries(md: string): SuperMemoryEntry[] {
  const out: SuperMemoryEntry[] = []
  for (const raw of String(md || '').split('\n')) {
    const line = raw.trim()
    if (!line.startsWith('- ')) continue
    let text = line.slice(2).trim()
    let source = ''
    const m = text.match(SOURCE_TAIL)
    if (m) {
      source = m[1].trim()
      text = text.slice(0, text.length - m[0].length).trim()
    }
    if (!text) continue
    out.push({ text: text.slice(0, MAX_ENTRY_TEXT), source })
  }
  return out
}

/** 本地日期戳 YYYY-MM-DD（共享节标题与导出文件名用） */
export const memoryDayStamp = (ms: number): string => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** 单规则导出对象（调用方负责 saveText 落盘；只含记忆条目，无裁决原文） */
export function buildMemoryExport(rule: string, md: string, now: number): SuperMemoryExportFile {
  return { version: 1, exportedAt: new Date(now).toISOString(), rule, sourceRule: rule, entries: parseMemoryEntries(md) }
}

/** 全部规则合并导出对象：只收非空记忆；规则名保持原样（不 sanitize，便于回读） */
export function buildMemoryExportAll(memories: Record<string, string>, now: number): SuperMemoryExportAllFile {
  const rules: Record<string, { entries: SuperMemoryEntry[] }> = {}
  for (const [rule, md] of Object.entries(memories)) {
    const entries = parseMemoryEntries(md)
    if (entries.length) rules[rule] = { entries }
  }
  return { version: 1, exportedAt: new Date(now).toISOString(), rules }
}

/**
 * 跨规则共享：把来源规则记忆 md 拼成一小节（标题带来源与日期），**保留目标文件原内容**追加在末尾。
 * 目标为空时直接以标题开头；md 里非条目行（标题等）原样带过去，保持人可读。
 */
export function appendSharedMemory(targetMd: string, fromRule: string, md: string, day: string): string {
  const heading = `## ← 来自规则${fromRule}（${day}）`
  const body = String(md || '').trim()
  const base = String(targetMd || '').replace(/\s+$/, '')
  const parts = [base, heading, body].filter((s) => s.length > 0)
  return parts.join('\n\n') + '\n'
}
