// 通用事件格式化（纯逻辑）：把任意来源的 JSON 载荷按用户声明的路径映射成
// 循环事件需要的 type / subject。绝不 eval、绝不执行载荷；只读白名单路径。
// raw-node 可直载：无运行时依赖。

export interface EventFormatMapping {
  /** 类型取值路径（如 "event.type" / "data[0].kind"）；与 typeLiteral 二选一 */
  typePath?: string
  /** 固定类型（如 "folder.created"）；优先级高于 typePath */
  typeLiteral?: string
  /** 对象编号路径（可选） */
  subjectPath?: string
  /** 事件唯一 id 路径（可选）；同一 id 重试会被中台去重，不填则每次随机 */
  idPath?: string
}

export interface FormattedEvent {
  type: string
  subject: string
  /** 来源自己的事件 id（可选） */
  id?: string
}

export type EventFormatResult =
  | { ok: true; event: FormattedEvent }
  | { ok: false; error: string }

const BLOCKED = new Set(['__proto__', 'prototype', 'constructor'])
const MAX_TEXT = 200
const badText = (v: unknown): boolean => typeof v !== 'string' || v.length > MAX_TEXT || /[\x00-\x1f\x7f-\x9f]/.test(v)

/** 上游事件 id：1-200 字符单行文本，不能含半个代理对（否则会被当成不同事件）。 */
export function eventIdError(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value || value.length > MAX_TEXT || /[\x00-\x1f\x7f-\x9f]/.test(value)) return '事件 id 须是 1-200 字符的单行文本'
  if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value)) return '事件 id 含不完整的 Unicode 字符'
  return undefined
}

export type EventFormatMappingResult =
  | { ok: true; mapping: EventFormatMapping }
  | { ok: false; error: string }

/** 校验并收敛用户声明的映射；入站服务与 UI 共用同一套约束。 */
export function normalizeEventFormatMapping(value: unknown): EventFormatMappingResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, error: '映射须是一个对象' }
  const v = value as Record<string, unknown>
  for (const key of Object.keys(v)) {
    if (!['typePath', 'typeLiteral', 'subjectPath', 'idPath'].includes(key)) return { ok: false, error: `映射里有不认识的字段 ${key}` }
  }
  for (const [key, label] of [['typePath', 'type 路径'], ['typeLiteral', '固定 type'], ['subjectPath', 'subject 路径'], ['idPath', '事件 id 路径']] as const) {
    if (v[key] !== undefined && badText(v[key])) return { ok: false, error: `${label}须是 ${MAX_TEXT} 字符以内的单行文本` }
  }
  const typePath = typeof v.typePath === 'string' ? v.typePath.trim() : ''
  const typeLiteral = typeof v.typeLiteral === 'string' ? v.typeLiteral.trim() : ''
  const subjectPath = typeof v.subjectPath === 'string' ? v.subjectPath.trim() : ''
  const idPath = typeof v.idPath === 'string' ? v.idPath.trim() : ''
  if (!typePath && !typeLiteral) return { ok: false, error: '至少要填 type 路径或固定 type' }
  for (const path of [typePath, subjectPath, idPath]) {
    if (!path) continue
    const parts = path.replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean)
    if (parts.some((part) => BLOCKED.has(part))) return { ok: false, error: '路径不能读取原型链属性' }
  }
  return {
    ok: true,
    mapping: {
      ...(typePath ? { typePath } : {}),
      ...(typeLiteral ? { typeLiteral } : {}),
      ...(subjectPath ? { subjectPath } : {}),
      ...(idPath ? { idPath } : {})
    }
  }
}

/** 解析简单路径：a.b[0].c；只读自有属性，拒绝原型链污染键。 */
export function readJsonPath(value: unknown, path: string): unknown {
  const src = String(path || '').trim()
  if (!src) return undefined
  const parts = src.replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean)
  let cur: unknown = value
  for (const part of parts) {
    if (BLOCKED.has(part)) return undefined
    if (cur === null || typeof cur !== 'object') return undefined
    if (!Object.hasOwn(cur as object, part)) return undefined
    cur = (cur as Record<string, unknown>)[part]
  }
  return cur
}

const asText = (v: unknown): string => {
  if (typeof v === 'string') return v.trim()
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  return ''
}

/** 把原始 JSON 文本按 mapping 格式化；空类型/非法路径给出人话错误。 */
export function formatEventPayload(rawText: string, mapping: EventFormatMapping): EventFormatResult {
  const text = String(rawText || '').replace(/^\uFEFF/, '').trim()
  if (!text) return { ok: false, error: '先粘贴原始事件 JSON' }
  let raw: unknown
  try { raw = JSON.parse(text) } catch { return { ok: false, error: '原始事件不是合法 JSON' } }
  const literal = asText(mapping.typeLiteral)
  const type = literal || asText(readJsonPath(raw, mapping.typePath || ''))
  if (!type) return { ok: false, error: '类型为空：检查 typePath，或填一个固定类型' }
  const subject = asText(readJsonPath(raw, mapping.subjectPath || ''))
  const id = asText(readJsonPath(raw, mapping.idPath || ''))
  if (mapping.idPath && !id) return { ok: false, error: '事件 id 路径取不到值：检查 idPath，或留空让每次生成随机 id' }
  if (id) {
    const idError = eventIdError(id)
    if (idError) return { ok: false, error: `事件 id 路径取到的值无效：${idError}` }
  }
  return { ok: true, event: { type, subject, ...(id ? { id } : {}) } }
}
