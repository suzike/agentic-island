// 通用事件入站映射：按来源保存"任意 JSON → type/subject"的路径声明。
// 不存在上游 rules.json 里（上游 check 会拒绝未知字段），只属于岛侧的接入配置。
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { EventFormatMapping } from '../../shared/event-format.ts'
import { normalizeEventFormatMapping } from '../../shared/event-format.ts'
import { eventInputError } from '../../shared/super-source.ts'

const FILE_LIMIT = 256 * 1024
const literalError = (mapping: EventFormatMapping): string | undefined =>
  mapping.typeLiteral ? eventInputError(mapping.typeLiteral) : undefined

export class SourceFormatStore {
  private readonly path: string
  private readonly validSourceId: (id: string) => boolean
  private cache: Record<string, EventFormatMapping> | null = null

  constructor(path: string, validSourceId: (id: string) => boolean) {
    this.path = path
    this.validSourceId = validSourceId
  }

  private load(): Record<string, EventFormatMapping> {
    if (this.cache) return this.cache
    this.cache = {}
    let raw: string
    try {
      raw = readFileSync(this.path, 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.quarantine('读取失败')
      return this.cache
    }
    if (raw.length > FILE_LIMIT) { this.quarantine('文件过大'); return this.cache }
    let value: unknown
    try { value = JSON.parse(raw) } catch { this.quarantine('JSON 损坏'); return this.cache }
    if (!value || typeof value !== 'object' || Array.isArray(value)) { this.quarantine('结构无效'); return this.cache }
    for (const [source, mapping] of Object.entries(value)) {
      if (!this.validSourceId(source)) continue
      const checked = normalizeEventFormatMapping(mapping)
      if (checked.ok && !literalError(checked.mapping)) this.cache[source] = checked.mapping
    }
    return this.cache
  }

  /** 损坏文件先改名保留，再按空配置继续；下次保存不会把原数据静默覆盖。 */
  private quarantine(reason: string): void {
    try {
      renameSync(this.path, `${this.path}.corrupt-${Date.now()}`)
      console.error(`[source-formats] 入站映射文件${reason}，已保留备份并重新开始`)
    } catch { console.error(`[source-formats] 入站映射文件${reason}，且无法保留备份`) }
  }

  get(source: string): EventFormatMapping | undefined {
    const entries = this.load()
    return Object.hasOwn(entries, source) ? entries[source] : undefined
  }

  hasAny(): boolean {
    return Object.keys(this.load()).length > 0
  }

  set(source: string, mapping: EventFormatMapping | null): { ok: boolean; error?: string } {
    if (!this.validSourceId(source)) return { ok: false, error: '来源编号无效' }
    const entries = { ...this.load() }
    if (mapping === null) delete entries[source]
    else {
      const checked = normalizeEventFormatMapping(mapping)
      if (!checked.ok) return { ok: false, error: checked.error }
      const invalid = literalError(checked.mapping)
      if (invalid) return { ok: false, error: invalid }
      entries[source] = checked.mapping
    }
    return this.persist(entries)
  }

  /**
   * 规则保存成功后统一对账：先按改名迁移，再删除已不在保存后来源列表里的映射。
   * 编辑期不落盘，所以"放弃改动/保存被拒"不会留下半套配置。
   */
  reconcile(input: unknown): { ok: boolean; error?: string; renamed?: { from: string; to: string }[]; moved?: { from: string; to: string }[] } {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: '入站映射对账参数无效' }
    const value = input as Record<string, unknown>
    if (!Array.isArray(value.sources) || !Array.isArray(value.renames)) return { ok: false, error: '入站映射对账参数无效' }
    if (value.sources.length > 256 || value.renames.length > 128) return { ok: false, error: '入站映射对账参数过多' }
    const sources: string[] = []
    for (const source of value.sources) {
      if (typeof source !== 'string' || !this.validSourceId(source)) return { ok: false, error: '保存后的来源编号无效' }
      sources.push(source)
    }
    const renames: { from: string; to: string }[] = []
    for (const item of value.renames) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return { ok: false, error: '改名记录无效' }
      const pair = item as Record<string, unknown>
      if (typeof pair.from !== 'string' || typeof pair.to !== 'string' || !this.validSourceId(pair.from) || !this.validSourceId(pair.to)) {
        return { ok: false, error: '改名记录里的来源编号无效' }
      }
      if (pair.from !== pair.to) renames.push({ from: pair.from, to: pair.to })
    }
    const entries = { ...this.load() }
    // 只采纳"最终目标确实在保存结果里、旧编号确实消失"的改名。
    // 用户在 JSON 页签把编号改回去时，旧映射必须留在旧编号，不能被误迁/误删。
    const keep = new Set(sources)
    const effective = renames.filter(({ from, to }) => keep.has(to) && !keep.has(from))
    // 先按"生效后占用"预演，链式改名 A→B→C 也不能静默覆盖 C 的映射。
    const occupied = new Set(Object.keys(entries))
    for (const { from, to } of effective) {
      if (occupied.has(from) && occupied.has(to)) return { ok: false, error: `来源 ${to} 已有入站映射，未迁移` }
      if (occupied.has(from)) { occupied.delete(from); occupied.add(to) }
    }
    const moved: { from: string; to: string }[] = []
    for (const { from, to } of effective) {
      if (!Object.hasOwn(entries, from)) continue
      const mapping = entries[from]
      delete entries[from]
      entries[to] = mapping
      moved.push({ from, to })
    }
    for (const key of Object.keys(entries)) if (!keep.has(key)) delete entries[key]
    const result = this.persist(entries)
    return result.ok ? { ...result, renamed: effective, moved } : result
  }

  private persist(entries: Record<string, EventFormatMapping>): { ok: boolean; error?: string } {
    if (Object.keys(entries).length > 64) return { ok: false, error: '入站映射最多 64 个来源' }
    const temp = `${this.path}.${randomUUID()}.tmp`
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      const text = JSON.stringify(entries)
      if (Buffer.byteLength(text, 'utf8') > FILE_LIMIT) return { ok: false, error: '入站映射文件过大，未保存' }
      writeFileSync(temp, text, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      renameSync(temp, this.path)
      this.cache = entries
      return { ok: true }
    } catch {
      return { ok: false, error: '入站映射未落盘；已保留原文件，可重试' }
    } finally {
      try { unlinkSync(temp) } catch { /* rename 完成或未创建临时文件 */ }
    }
  }
}
