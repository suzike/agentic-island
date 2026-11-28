// 预设管理器数据层（spec 开放问题 #5，承诺 v1.1）：用户自定义「验证门预设」的增删改。
// 只管验证门预设；链路模板的收藏是后续批次，勿扩 scope。存储 userData/super/user-presets.json。
// raw-node 可载（scripts/test-super-user-presets.ts 直跑）：顶层只 import node 内置，无参数属性；
// 时间经依赖注入（options.now），测试用它控制 updatedAt 排序而无需真实等待。
//
// UI 接线（后续批次）：主进程 index.ts 里
//   const userPresets = new UserPresetsStore(join(app.getPath('userData'), 'super', 'user-presets.json'))
// 启动时 userPresets.load() 一次，再经 IPC 暴露 list/add/rename/remove 四个方法（返回值见 UserPresetWriteResult）。
// 构造参数形状：new UserPresetsStore(filePath: string, options?: { now?: () => number })。
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'

/** 用户验证门预设：与内置 domain-pack 的 verifyPresets 同形（id/label/commands），外加双时间戳。 */
export type UserVerifyPreset = { id: string; label: string; commands: string[]; updatedAt: number; createdAt: number }

/** 所有写方法的统一返回：成功带写后的 preset（remove 带删除后的全表）；失败带中文 error、永不抛错。 */
export type UserPresetWriteResult = { ok: boolean; preset?: UserVerifyPreset; presets?: UserVerifyPreset[]; error?: string }

export const USER_PRESET_LIMITS = { labelMax: 80, commandMax: 500, commandsMax: 12, presetsMax: 100 } as const

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

// label：去空白后须 1..80 字；不合则返回 null。
const cleanLabel = (v: unknown): string | null => {
  const s = typeof v === 'string' ? v.trim() : ''
  return s && s.length <= USER_PRESET_LIMITS.labelMax ? s : null
}

// commands：非字符串条目过滤 → 逐条 trim → 滤空；结果须 1..12 条且每条 1..500 字，否则返回 null。
const cleanCommands = (v: unknown): string[] | null => {
  if (!Array.isArray(v)) return null
  const out: string[] = []
  for (const c of v) {
    if (typeof c !== 'string') continue
    const s = c.trim()
    if (s) out.push(s)
  }
  if (!out.length || out.length > USER_PRESET_LIMITS.commandsMax) return null
  if (out.some((s) => s.length > USER_PRESET_LIMITS.commandMax)) return null
  return out
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

export class UserPresetsStore {
  private readonly filePath: string
  private readonly now: () => number
  private presets: UserVerifyPreset[] = []

  constructor(filePath: string, options: { now?: () => number } = {}) {
    this.filePath = filePath
    this.now = options.now ?? Date.now
  }

  /** 启动时调用一次。坏 JSON / 非对象 / 坏条目 → 空表或逐条跳过，永不抛错（AGENTS.md 29 防御式取值）。 */
  load(): void {
    let raw: unknown
    try {
      raw = JSON.parse(readFileSync(this.filePath, 'utf8'))
    } catch {
      this.presets = []
      return
    }
    if (!isObj(raw) || !Array.isArray(raw.presets)) {
      this.presets = []
      return
    }
    const out: UserVerifyPreset[] = []
    for (const e of raw.presets) {
      if (!isObj(e) || typeof e.id !== 'string' || !e.id) continue
      const label = cleanLabel(e.label)
      const commands = cleanCommands(e.commands)
      if (!label || !commands) continue
      out.push({ id: e.id, label, commands, updatedAt: num(e.updatedAt), createdAt: num(e.createdAt) })
    }
    this.presets = out.slice(0, USER_PRESET_LIMITS.presetsMax)
  }

  /** 全表；updatedAt 倒序（新改动的在前），并列时按 id 兜底保证次序稳定。 */
  list(): UserVerifyPreset[] {
    return [...this.presets].sort((a, b) => (b.updatedAt - a.updatedAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  }

  /**
   * 新增：id 形如 up-<毫秒时间戳>-<4 位随机>，createdAt === updatedAt === now()。
   * label/commands 校验见 cleanLabel/cleanCommands；已达 100 条上限时 {ok:false}。
   */
  add(input: { label: unknown; commands: unknown }): UserPresetWriteResult {
    return this.commit(() => {
      const label = cleanLabel(input?.label)
      const commands = cleanCommands(input?.commands)
      if (!label) return { ok: false, error: `预设名需去空白后 1~${USER_PRESET_LIMITS.labelMax} 字` }
      if (!commands) return { ok: false, error: `验证命令需滤除空行后 1~${USER_PRESET_LIMITS.commandsMax} 条、每条 1~${USER_PRESET_LIMITS.commandMax} 字` }
      if (this.presets.length >= USER_PRESET_LIMITS.presetsMax) return { ok: false, error: `预设已达上限 ${USER_PRESET_LIMITS.presetsMax} 条；请先删除不用的预设` }
      const ts = this.now()
      const preset: UserVerifyPreset = { id: `up-${ts}-${randomBytes(2).toString('hex')}`, label, commands, updatedAt: ts, createdAt: ts }
      this.presets = [...this.presets, preset]
      return { ok: true, preset }
    })
  }

  /** 改名：同 label 校验；更新 updatedAt、保留 createdAt（列表因此前移）。id 不存在 → {ok:false}。 */
  rename(id: unknown, label: unknown): UserPresetWriteResult {
    return this.commit(() => {
      const next = cleanLabel(label)
      if (!next) return { ok: false, error: `预设名需去空白后 1~${USER_PRESET_LIMITS.labelMax} 字` }
      const key = typeof id === 'string' ? id : ''
      const prev = this.presets.find((p) => p.id === key)
      if (!prev) return { ok: false, error: '没有找到这条预设，可能已被删除' }
      const updated: UserVerifyPreset = { ...prev, label: next, updatedAt: this.now() }
      this.presets = this.presets.map((p) => (p.id === key ? updated : p))
      return { ok: true, preset: updated }
    })
  }

  /** 删除：id 不存在 → {ok:false}；成功带删除后的全表（已按 updatedAt 倒序）。 */
  remove(id: unknown): UserPresetWriteResult {
    return this.commit(() => {
      const key = typeof id === 'string' ? id : ''
      const prev = this.presets.find((p) => p.id === key)
      if (!prev) return { ok: false, error: '没有找到这条预设，可能已被删除' }
      this.presets = this.presets.filter((p) => p.id !== key)
      return { ok: true, presets: this.list() }
    })
  }

  // 写方法骨架：先在内存完成变更（纯新建数组，便于回滚），再 tmp+rename 原子落盘；
  // 落盘失败回滚内存并转 {ok:false}，内存与磁盘永不分离。label 重名不拦（id 才是主键）。
  private commit(mutate: () => UserPresetWriteResult): UserPresetWriteResult {
    const prev = this.presets
    try {
      const result = mutate()
      if (!result.ok) return result
      const tmp = `${this.filePath}.${randomUUID()}.tmp`
      try {
        mkdirSync(dirname(this.filePath), { recursive: true })
        writeFileSync(tmp, JSON.stringify({ version: 1, presets: this.presets }), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
        renameSync(tmp, this.filePath)
      } finally {
        try { unlinkSync(tmp) } catch { /* rename 已完成，或临时文件尚未创建 */ }
      }
      return result
    } catch (e) {
      this.presets = prev
      return { ok: false, error: `预设未落盘（${(e as NodeJS.ErrnoException).code || '写入失败'}）；请检查 userData/super/ 目录后重试` }
    }
  }
}
