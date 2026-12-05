import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'fs'
import type { Prompt, PromptGroup, PromptLibrary, PromptLibraryLoadFailure } from '../shared/protocol'

// 提示词资产层 store：独立文件 userData/prompts.json（DPAPI 可用时整体加密）。
// 不进 config.json——带版本快照会到 MB 级，不能拖累全岛 700ms 全量保存链路（spec 关键决策 4）。

const VERSION_KEEP = 20 // 每条保留最近 20 个版本，星标版本永久（R5）
const LIMITS = {
  prompts: 1000, groups: 200, tags: 8, tagLen: 16, vars: 16, combos: 8, refs: 10,
  titleLen: 80, summaryLen: 200, bodyLen: 30_000, varNameLen: 40, descLen: 200, noteLen: 120,
  bytes: 8 * 1024 * 1024 // R12：序列化超限先截版本，仍超限截正文
}
const COLORS = new Set(['amber', 'blue', 'green', 'purple', 'pink', 'gray'])

function finite(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback
}
function str(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

function usable(raw: unknown): boolean {
  const p = raw as Partial<Prompt>
  return !!((typeof p?.title === 'string' && p.title.trim()) || (typeof p?.body === 'string' && p.body.trim()))
}

/** 全量归一化：白名单字段+钳制+防环（parentId 必须指向存在分组）；坏数据静默丢弃，永不抛错 */
export function normalizePromptLibrary(input: unknown, now = Date.now()): PromptLibrary {
  const base: PromptLibrary = { version: 1, groups: [], prompts: [], updatedAt: now }
  if (!input || typeof input !== 'object') return base
  const raw = input as Partial<PromptLibrary>
  const groups: PromptGroup[] = Array.isArray(raw.groups) ? raw.groups.filter((g) => g && typeof g.id === 'string' && typeof g.name === 'string').slice(0, LIMITS.groups).map((g, i) => ({
    id: g.id,
    name: g.name.slice(0, LIMITS.titleLen), parentId: typeof g.parentId === 'string' ? g.parentId : null,
    order: finite(g.order, i, -1e9, 1e9), collapsed: g.collapsed === true
  })) : []
  const gids = new Set(groups.map((g) => g.id))
  const validGroups = groups.filter((g) => g.parentId === null || (gids.has(g.parentId) && g.parentId !== g.id))
  const prompts: Prompt[] = Array.isArray(raw.prompts) ? raw.prompts.filter(usable).slice(0, LIMITS.prompts).map((p, i) => normalizePrompt(p, i, now)) : []
  const validIds = new Set(validGroups.map((g) => g.id))
  const fixedPrompts = prompts.map((p) => (p.groupId && !validIds.has(p.groupId) ? { ...p, groupId: null } : p))
  return { version: 1, groups: validGroups, prompts: fixedPrompts, seedAt: typeof raw.seedAt === 'number' ? raw.seedAt : undefined, updatedAt: now }
}

/** 单条归一化：字段白名单+钳制；tags/vars/combos/versions/rating/source/refs/时间戳全量处理 */
export function normalizePrompt(p: Partial<Prompt>, index: number, now = Date.now()): Prompt {
  const versions = Array.isArray(p.versions) ? p.versions.filter((v) => v && typeof v.body === 'string').slice(0, 60).map((v, vi) => ({
    id: typeof v.id === 'string' ? v.id : `v-${now}-${index}-${vi}`,
    body: str(v.body, LIMITS.bodyLen), note: str(v.note, LIMITS.noteLen),
    at: finite(v.at, now, 0, Number.MAX_SAFE_INTEGER), starred: v.starred === true,
    origin: typeof v.origin === 'string' ? v.origin.slice(0, 24) : undefined
  })) : []
  const kept = versions.filter((v) => v.starred).concat(versions.filter((v) => !v.starred).slice(-VERSION_KEEP))
  return {
    id: typeof p.id === 'string' ? p.id : `p-${now}-${index}`,
    title: str(p.title, LIMITS.titleLen) || '未命名',
    body: str(p.body, LIMITS.bodyLen),
    groupId: typeof p.groupId === "string" ? p.groupId : null,
    order: finite(p.order, index, -1e9, 1e9),
    kind: p.kind === 'method' || p.kind === 'automation' || p.kind === 'command' || p.kind === 'analysis' ? p.kind : 'snippet',
    layer: p.layer === 'strategy' || p.layer === 'tactic' ? p.layer : undefined,
    tags: Array.isArray(p.tags) ? p.tags.filter((t) => typeof t === 'string' && !!t.trim()).slice(0, LIMITS.tags).map((t) => t.trim().slice(0, LIMITS.tagLen)) : [],
    color: typeof p.color === 'string' && COLORS.has(p.color) ? p.color : undefined,
    pinned: p.pinned === true, starred: p.starred === true, locked: p.locked === true,
    trashed: p.trashed === true, trashedAt: finite(p.trashedAt, 0, 0, Number.MAX_SAFE_INTEGER) || undefined,
    summary: str(p.summary, LIMITS.summaryLen) || undefined,
    vars: Array.isArray(p.vars) ? p.vars.filter((v) => v && typeof v.name === 'string' && /^[A-Za-z_\u4e00-\u9fa5][A-Za-z0-9_\u4e00-\u9fa5]*$/.test(v.name)).slice(0, LIMITS.vars).map((v) => ({ name: v.name.slice(0, LIMITS.varNameLen), defaultValue: str(v.defaultValue, 500) || undefined, required: v.required === true, desc: str(v.desc, LIMITS.descLen) || undefined })) : [],
    combos: Array.isArray(p.combos) ? p.combos.filter((c) => c && typeof c.label === 'string' && c.values && typeof c.values === 'object').slice(0, LIMITS.combos).map((c, ci) => ({ id: typeof c.id === 'string' ? c.id : `c-${now}-${ci}`, label: c.label.slice(0, LIMITS.titleLen), values: sanitizeValues(c.values) })) : [],
    versions: kept,
    useCount: finite(p.useCount, 0, 0, 1e6),
    lastUsedAt: finite(p.lastUsedAt, 0, 0, Number.MAX_SAFE_INTEGER) || undefined,
    rating: p.rating && typeof p.rating === 'object' ? { good: finite(p.rating.good, 0, 0, 1e6), bad: finite(p.rating.bad, 0, 0, 1e6) } : undefined,
    ratedAt: finite(p.ratedAt, 0, 0, Number.MAX_SAFE_INTEGER) || undefined,
    models: Array.isArray(p.models) ? p.models.filter((m) => typeof m === 'string').slice(0, 8).map((m) => m.slice(0, 40)) : undefined,
    source: (() => { const src = p.source; return src && typeof src === 'object' && typeof (src as { kind?: unknown }).kind === 'string' ? { kind: (src as { kind: Prompt['source'] extends { kind: infer K } ? K : never }).kind, ref: typeof src.ref === 'string' ? src.ref.slice(0, 160) : undefined } : undefined })(),
    refs: Array.isArray(p.refs) ? p.refs.filter((r) => typeof r === 'string').slice(0, LIMITS.refs).map((r) => r.slice(0, 160)) : undefined,
    createdAt: finite(p.createdAt, now, 0, Number.MAX_SAFE_INTEGER),
    updatedAt: finite(p.updatedAt, now, 0, Number.MAX_SAFE_INTEGER)
  }
}

function sanitizeValues(values: unknown, now = Date.now()): Record<string, string> {
  const out: Record<string, string> = {}
  if (!values || typeof values !== 'object') return out
  for (const [k, v] of Object.entries(values as Record<string, unknown>).slice(0, LIMITS.vars)) {
    if (typeof v === 'string' && /^[A-Za-z_\u4e00-\u9fa5][A-Za-z0-9_\u4e00-\u9fa5]*$/.test(k)) out[k.slice(0, LIMITS.varNameLen)] = v.slice(0, 500)
  }
  return out
}

/** store：load（坏文件备份 .bad.json 后回默认）/save（normalize+原子写+DPAPI）/gcTrashed（回收站 30 天惰性清理，R2） */
export function createPromptLibraryStore(options: {
  filePath: () => string
  encrypt?: (plain: string) => string
  decrypt?: (cipher: string) => string
}): { load(): PromptLibrary | PromptLibraryLoadFailure; save(lib: PromptLibrary): PromptLibrary; gcTrashed(): PromptLibrary } {
  const atomicWrite = (data: string): void => {
    const path = options.filePath()
    const temp = path + '.tmp'
    writeFileSync(temp, data, { mode: 0o600 })
    try { renameSync(temp, path) } catch { writeFileSync(path, data, { mode: 0o600 }) }
  }
  const load = (): PromptLibrary | PromptLibraryLoadFailure => {
    const path = options.filePath()
    if (!existsSync(path)) return { version: 1, groups: [], prompts: [], updatedAt: Date.now() }
    try {
      const text = readFileSync(path, 'utf8')
      const json = text.startsWith('enc:') && options.decrypt ? options.decrypt(text.slice(4)) : text
      return normalizePromptLibrary(JSON.parse(json))
    } catch (e) {
      const backupPath = path.replace(/\.json$/, '.bad.json')
      try { copyFileSync(path, backupPath) } catch { /* 留证 */ }
      // 不能当空库返回：渲染层会把“空库”当首次启动并播种，直接覆盖原文件
      return { loadFailed: true, backupPath, error: e instanceof Error ? e.message : String(e) }
    }
  }
  const save = (lib: PromptLibrary): PromptLibrary => {
    const state = normalizePromptLibrary({ ...lib, updatedAt: Date.now() })
    let plain = JSON.stringify(state)
    if (plain.length > LIMITS.bytes) {
      // R12：8MB 超限先截版本（只留每条最新一版），仍超限把超长正文截到 8k；截完重串化，返回最终态
      let out = state
      plain = JSON.stringify(normalizePromptLibrary({ ...state, prompts: state.prompts.map((p) => ({ ...p, versions: p.versions?.slice(-1) })) }))
      if (plain.length > LIMITS.bytes) {
        out = normalizePromptLibrary({ ...state, prompts: state.prompts.map((p) => ({ ...p, versions: p.versions?.slice(-1), body: p.body.slice(0, 8000) })) })
        plain = JSON.stringify(out)
      }
      atomicWrite(options.encrypt ? `enc:${options.encrypt(plain)}` : plain)
      return out
    }
    atomicWrite(options.encrypt ? `enc:${options.encrypt(plain)}` : plain)
    return state
  }
  const gcTrashed = (): PromptLibrary => {
    const lib = load()
    // 读取失败时绝不 save：那会把损坏文件覆盖成空库，直接毁掉恢复机会
    if ('loadFailed' in lib) return { version: 1, groups: [], prompts: [], updatedAt: Date.now() }
    const cutoff = Date.now() - 30 * 86_400_000
    return save({ ...lib, prompts: lib.prompts.filter((p) => !(p.trashed && (p.trashedAt || 0) < cutoff)) })
  }
  return { load, save, gcTrashed }
}
