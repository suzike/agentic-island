// 循环平台 v2：规则 → 当前生效计划版本的绑定（userData/super/plan-bindings.json）。
// 作用：运行/历史条目能回答「它当时按哪一版计划在跑」——计划审阅不只是生成期产物。
// - 键 = 规则名（本机中台的规则名唯一）；值 = planId/revision/hash/绑定时间；
// - 原子写 tmp+rename；条目上限 500（超出淘汰最旧）；
// - 读失败/坏文件按空处理，绝不阻塞循环主链路。
// raw-node 可直载：只依赖 node 内置。

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export interface PlanBinding {
  rule: string
  planId: string
  revision: number
  hash: string
  at: number
}

interface BindingFile {
  version: 1
  bindings: Record<string, PlanBinding>
}

const MAX_BINDINGS = 500
const PLAN_ID_RE = /^[a-z0-9][a-z0-9-]*$/

export class PlanBindingStore {
  private file: string
  private now: () => number
  private map = new Map<string, PlanBinding>()
  private loaded = false
  private loadPromise: Promise<void> | null = null
  private queue: Promise<void> = Promise.resolve()

  constructor(file: string, now: () => number = Date.now) {
    this.file = file
    this.now = now
  }

  async load(): Promise<void> {
    if (this.loaded) return
    if (this.loadPromise) return this.loadPromise
    this.loadPromise = (async () => {
      try {
        const raw = JSON.parse(await readFile(this.file, 'utf8')) as Partial<BindingFile>
        if (raw && raw.version === 1 && raw.bindings && typeof raw.bindings === 'object') {
          for (const [rule, b] of Object.entries(raw.bindings)) {
            if (!rule || !b || !PLAN_ID_RE.test(String(b.planId || ''))) continue
            if (!Number.isSafeInteger(b.revision) || b.revision < 1) continue
            this.map.set(rule, { rule, planId: b.planId, revision: b.revision, hash: String(b.hash || ''), at: Number(b.at) || 0 })
          }
        }
      } catch { /* 首次运行/坏文件：空绑定 */ }
      this.loaded = true
    })()
    return this.loadPromise
  }

  get(rule: string): PlanBinding | null {
    return this.map.get(String(rule || '')) || null
  }

  /** 全部绑定（最新绑定在前）；只读副本。 */
  list(): PlanBinding[] {
    return [...this.map.values()].sort((a, b) => b.at - a.at).map((b) => ({ ...b }))
  }

  /** 绑定/覆盖一条规则的当前计划版本。失败返回 error（不抛）。 */
  async bind(rule: string, planId: string, revision: number, hash: string): Promise<{ ok: true; binding: PlanBinding } | { ok: false; error: string }> {
    const name = String(rule || '').trim()
    if (!name) return { ok: false, error: '规则名为空' }
    if (!PLAN_ID_RE.test(String(planId || ''))) return { ok: false, error: '计划 id 不合法' }
    if (!Number.isSafeInteger(revision) || revision < 1) return { ok: false, error: '计划 revision 不合法' }
    await this.load()
    const binding: PlanBinding = { rule: name, planId, revision, hash: String(hash || ''), at: this.now() }
    this.map.set(name, binding)
    // 条目上限：淘汰最旧（按绑定时间）
    if (this.map.size > MAX_BINDINGS) {
      const oldest = [...this.map.values()].sort((a, b) => a.at - b.at).slice(0, this.map.size - MAX_BINDINGS)
      for (const b of oldest) this.map.delete(b.rule)
    }
    const ok = await this.flush()
    return ok ? { ok: true, binding } : { ok: false, error: '绑定写入失败' }
  }

  private flush(): Promise<boolean> {
    const job = this.queue.then(async (): Promise<boolean> => {
      const data: BindingFile = { version: 1, bindings: Object.fromEntries(this.map) }
      const tmp = `${this.file}.${this.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`
      try {
        await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
        await rename(tmp, this.file)
        return true
      } catch {
        try { await mkdir(dirname(this.file), { recursive: true }) } catch { /* 交给失败返回 */ }
        try {
          await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
          await rename(tmp, this.file)
          return true
        } catch { return false }
      }
    })
    this.queue = job.then(() => {}).catch(() => {})
    return job
  }
}
