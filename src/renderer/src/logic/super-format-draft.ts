// 入站映射表单的会话草稿：折叠来源卡、切分区、进链路向导时组件会卸载，
// 用 sessionStorage 保住"还没保存的路径编辑"，避免静默丢失；原始样例 JSON 不落盘。
export interface SuperFormatDraft {
  typePath: string
  subjectPath: string
  idPath: string
  typeLiteral: string
}

const PREFIX = 'island:super-format:'
const text = (v: unknown): string => (typeof v === 'string' ? v : '')
const storage = (): Storage | null => {
  try { return typeof sessionStorage === 'undefined' ? null : sessionStorage } catch { return null }
}

export function readFormatDraft(id: string): SuperFormatDraft | null {
  const s = storage()
  if (!s) return null
  try {
    const value: unknown = JSON.parse(s.getItem(PREFIX + id) || 'null')
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    const v = value as Record<string, unknown>
    return { typePath: text(v.typePath), subjectPath: text(v.subjectPath), idPath: text(v.idPath), typeLiteral: text(v.typeLiteral) }
  } catch { return null }
}

export function writeFormatDraft(id: string, draft: SuperFormatDraft): void {
  try { storage()?.setItem(PREFIX + id, JSON.stringify(draft)) } catch { /* 存储满/禁用时只影响会话恢复 */ }
}

export function clearFormatDraft(id: string): void {
  try { storage()?.removeItem(PREFIX + id) } catch { /* 同上 */ }
}

export function clearAllFormatDrafts(): void {
  const s = storage()
  if (!s) return
  try {
    const keys: string[] = []
    for (let i = 0; i < s.length; i += 1) {
      const key = s.key(i)
      if (key?.startsWith(PREFIX)) keys.push(key)
    }
    for (const key of keys) s.removeItem(key)
  } catch { /* 同上 */ }
}
