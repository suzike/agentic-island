// WP-19 领域包注册表：内置包随资源分发（resources/domain-packs/*.json），
// 用户包 userData/domains/*.json 同 id 覆盖内置；装卸状态持久在 userData/super/domain-packs.json。
// 防御式：坏包跳过不抛错（AGENTS.md 29——外部数据永不抛错）；导入审查在渲染层统一闸（约束 9）。
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { SuperDomainPack } from '../../shared/protocol'

export type PackSettings = { disabled: string[] }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const strArr = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string')

export function normalizePack(raw: unknown): SuperDomainPack | null {
  if (!isObj(raw)) return null
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  if (!/^[a-z][a-z0-9-]*$/.test(id) || typeof raw.label !== 'string' || raw.label.length > 120) return null
  if (raw.version !== 1) return null
  const presets = normalizePresets(raw.verifyPresets)
  const templates = normalizeTemplates(raw.chainTemplates)
  if (!presets || !templates) return null
  return {
    id, label: raw.label, version: 1,
    verifyPresets: presets,
    chainTemplates: templates,
    ...(Array.isArray(raw.planSeeds) && { planSeeds: normalizePlanSeeds(raw.planSeeds) }),
    ...(Array.isArray(raw.emitters) && { emitters: normalizeEmitters(raw.emitters) }),
    ...(Array.isArray(raw.companions) && { companions: normalizeCompanions(raw.companions) }),
  }
}

const normalizePresets = (v: unknown): SuperDomainPack['verifyPresets'] | null => {
  if (!Array.isArray(v)) return null
  const out: SuperDomainPack['verifyPresets'] = []
  for (const e of v) {
    if (!isObj(e) || typeof e.id !== 'string' || typeof e.label !== 'string' || !strArr(e.commands)) return null
    out.push({ id: e.id.slice(0, 60), label: e.label.slice(0, 120), commands: e.commands.slice(0, 12) })
  }
  return out
}

const normalizeTemplates = (v: unknown): SuperDomainPack['chainTemplates'] | null => {
  if (!Array.isArray(v)) return null
  const out: SuperDomainPack['chainTemplates'] = []
  for (const t of v) {
    if (!isObj(t) || typeof t.id !== 'string' || !t.id || typeof t.label !== 'string' || !t.label) continue
    if (!isObj(t.rule)) continue
    out.push({
      id: t.id.slice(0, 60), label: t.label.slice(0, 120),
      ...(typeof t.desc === 'string' && { desc: t.desc.slice(0, 200) }),
      rule: t.rule as unknown as SuperDomainPack['chainTemplates'][number]['rule'],
      ...(isObj(t.verify) && { verify: t.verify as unknown as SuperDomainPack['chainTemplates'][number]['verify'] }),
      ...(isObj(t.source) && isObj(t.source.def) && { source: { id: String(t.source.id ?? '').slice(0, 60), def: t.source.def as SuperDomainPack['chainTemplates'][number]['source'] extends { def: infer D } ? D : never } }),
    })
  }
  return out
}

const normalizePlanSeeds = (v: unknown): NonNullable<SuperDomainPack['planSeeds']> => {
  const out: NonNullable<SuperDomainPack['planSeeds']> = []
  for (const e of Array.isArray(v) ? v : []) {
    if (!isObj(e) || typeof e.id !== 'string' || typeof e.label !== 'string' || typeof e.requirement !== 'string') continue
    if (!e.id.trim() || !e.label.trim() || !e.requirement.trim()) continue
    out.push({ id: e.id.slice(0, 60), label: e.label.slice(0, 120), requirement: e.requirement.slice(0, 2000) })
  }
  return out
}

const normalizeEmitters = (v: unknown): SuperDomainPack['emitters'] => {
  if (!Array.isArray(v)) return undefined as never
  const out: SuperDomainPack['emitters'] = []
  for (const e of v) {
    if (!isObj(e) || typeof e.id !== 'string' || typeof e.label !== 'string') continue
    if (typeof e.language !== 'string' || typeof e.snippet !== 'string' || !(['matlab', 'python', 'powershell', 'curl'] as const).includes(e.language as 'matlab')) continue
    out.push({ id: e.id.slice(0, 60), label: e.label.slice(0, 120), language: e.language as 'matlab', snippet: e.snippet.slice(0, 8192) })
  }
  return out
}

const normalizeCompanions = (v: unknown): SuperDomainPack['companions'] => {
  if (!Array.isArray(v)) return undefined as never
  const out: NonNullable<SuperDomainPack['companions']> = []
  for (const c of v) {
    if (!isObj(c) || typeof c.id !== 'string' || typeof c.label !== 'string') continue
    out.push({
      id: c.id.slice(0, 60), label: c.label.slice(0, 120),
      ...(typeof c.expectedMinutes === 'number' && c.expectedMinutes > 0 && { expectedMinutes: c.expectedMinutes }),
      ...(strArr(c.watchFiles) && c.watchFiles.length && { watchFiles: c.watchFiles.slice(0, 12) }),
    })
  }
  return out
}

export class DomainPackRegistry {
  private disabled = new Set<string>()
  private cached: SuperDomainPack[] | null = null
  private builtinDir: string
  private userDir: string
  private settingsFile: string

  constructor(builtinDir: string, userDir: string, settingsFile: string) {
    this.builtinDir = builtinDir
    this.userDir = userDir
    this.settingsFile = settingsFile
  }

  async load(): Promise<void> {
    try {
      const s: PackSettings = JSON.parse(await readFile(this.settingsFile, 'utf8'))
      this.disabled = new Set(Array.isArray(s.disabled) ? s.disabled.filter((x) => typeof x === 'string') : [])
    } catch { /* 首次运行 */ }
  }

  /** 内置 + 用户包；同 id 用户覆盖内置。坏文件跳过，永不抛错。 */
  async list(): Promise<SuperDomainPack[]> {
    if (this.cached) return this.cached
    const packs: SuperDomainPack[] = []
    const read = async (dir: string): Promise<void> => {
      let names: string[] = []
      try { names = (await readdir(dir)).filter((n) => n.endsWith('.json')) } catch { return }
      for (const name of names) {
        try {
          const pack = normalizePack(JSON.parse(await readFile(join(dir, name), 'utf8')))
          if (!pack) continue
          const existing = packs.findIndex((p) => p.id === pack.id)
          if (existing >= 0) packs.splice(existing, 1)
          packs.push(pack)
        } catch { /* 坏包跳过 */ }
      }
    }
    await read(this.builtinDir)
    await read(this.userDir)
    this.cached = packs
    return packs
  }

  enabled(packs: SuperDomainPack[]): SuperDomainPack[] {
    return packs.filter((p) => !this.disabled.has(p.id))
  }

  async setEnabled(id: string, enabled: boolean): Promise<PackSettings> {
    if (enabled) this.disabled.delete(id)
    else this.disabled.add(id)
    const settings: PackSettings = { disabled: [...this.disabled] }
    try {
      await mkdir(dirname(this.settingsFile), { recursive: true })
      await writeFile(this.settingsFile, JSON.stringify(settings), 'utf8')
    } catch { /* 磁盘异常下次重试 */ }
    this.cached = null
    return settings
  }
}
