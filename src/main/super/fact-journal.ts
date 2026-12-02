// WP-8 事实黑匣子：事实到达即推入内存环形（上限 2000——例外于约束 28 的 12：
// 这是查询数据不是动画，纯内存无渲染成本）。
// v2 持久化：可选 dir 时同步追加 JSONL 并在启动时读回尾部——岛重启不再丢掉在线期间的事实；
// 活跃文件超限轮转、只保留最近几个归档（与裁决日志同一策略），读取仍有内存环形上界。
// raw-node 可直载：只依赖 node 内置与类型。
import { appendFile, mkdir, readFile, readdir, rename, stat, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { SuperFactPulse, SuperFactQuery } from '../../shared/protocol'

export const FACT_RING_MAX = 2000
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024
const DEFAULT_MAX_ARCHIVES = 3

export interface FactJournalOptions {
  /** 持久化目录（缺省/null = 纯内存，测试与临时实例默认） */
  dir?: string | null
  now?: () => number
  /** 活跃 JSONL 轮转阈值（字节） */
  maxBytes?: number
  /** 归档保留数 */
  maxArchives?: number
}

type StoredFact = SuperFactPulse & { provider: string }

/** 多 provider 并存时 seq 是 provider 私有单调号，键 = provider:seq 防重放重复入环。 */
export class FactJournal {
  private ring: StoredFact[] = []
  private seen = new Set<string>()
  private dir: string | null
  private now: () => number
  private maxBytes: number
  private maxArchives: number
  /** 串行化落盘；失败静默（查询数据不能阻塞主链路） */
  private queue: Promise<void> = Promise.resolve()
  private loaded = false

  constructor(opts: FactJournalOptions = {}) {
    this.dir = opts.dir || null
    this.now = opts.now || Date.now
    this.maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES
    this.maxArchives = opts.maxArchives ?? DEFAULT_MAX_ARCHIVES
  }

  /** 活跃文件路径（纯内存模式为 null） */
  private get activeFile(): string | null {
    return this.dir ? join(this.dir, 'facts.jsonl') : null
  }

  /** 从磁盘读回尾部事实（最多环形上限）。必须在首次查询前 await 一次；重复调用幂等。 */
  async load(): Promise<void> {
    if (this.loaded || !this.dir) { this.loaded = true; return }
    this.loaded = true
    const stem = 'facts'
    const dir = this.dir
    let names: string[] = []
    try { names = await readdir(dir) } catch { return } // 首次运行无目录
    const archives = names.filter((f) => f.startsWith(`${stem}.`) && f.endsWith('.jsonl')).sort()
    const files = [...archives.map((a) => join(dir, a)), join(dir, 'facts.jsonl')]
    for (const file of files) {
      let text: string
      try { text = await readFile(file, 'utf8') } catch { continue }
      for (const line of text.split('\n')) {
        const t = line.trim()
        if (!t) continue
        try {
          const raw = JSON.parse(t) as Partial<StoredFact>
          const provider = typeof raw.provider === 'string' && raw.provider ? raw.provider : 'autoloop'
          const seq = typeof raw.seq === 'number' && Number.isFinite(raw.seq) ? raw.seq : null
          const type = typeof raw.type === 'string' ? raw.type : null
          if (seq === null || !type) continue
          this.addFact(provider, { seq, type, at: typeof raw.at === 'number' ? raw.at : 0, ...(typeof raw.rule === 'string' ? { rule: raw.rule } : {}), ...(typeof raw.lane === 'string' ? { lane: raw.lane } : {}), ...(typeof raw.source === 'string' ? { source: raw.source } : {}) })
        } catch { /* 坏行跳过 */ }
      }
    }
  }

  /** 只进内存环形（load 读回时用：不能让读回的事实又写回磁盘造成每次重启都重复追加）。 */
  private addFact(provider: string, pulse: SuperFactPulse): boolean {
    const key = `${provider}:${pulse.seq}`
    if (!Number.isFinite(pulse.seq) || this.seen.has(key)) return false
    this.seen.add(key)
    this.ring.push({ ...pulse, provider })
    if (this.ring.length > FACT_RING_MAX) {
      const evicted = this.ring.splice(0, this.ring.length - FACT_RING_MAX)
      for (const e of evicted) this.seen.delete(`${e.provider}:${e.seq}`)
    }
    return true
  }

  push(provider: string, pulse: SuperFactPulse): void {
    if (!this.addFact(provider, pulse)) return
    const fact: StoredFact = { ...pulse, provider }
    if (!this.dir) return
    // 落盘异步串行化：事实是查询数据，写失败不抛给调用方
    const line = JSON.stringify(fact) + '\n'
    const job = this.queue.then(async () => {
      const file = this.activeFile
      if (!file) return
      try {
        await appendFile(file, line, 'utf8')
      } catch {
        await mkdir(dirname(file), { recursive: true })
        await appendFile(file, line, 'utf8')
      }
      await this.maybeRotate().catch(() => {})
    })
    this.queue = job.catch(() => {})
  }

  /** 活跃文件超限 → facts.<时间戳>.jsonl；保留最近 maxArchives 个归档。 */
  private async maybeRotate(): Promise<void> {
    const file = this.activeFile
    if (!file) return
    const st = await stat(file).catch(() => null)
    if (!st || st.size < this.maxBytes) return
    const suffix = new Date(this.now()).toISOString().replace(/[:.]/g, '-')
    const archive = join(dirname(file), `facts.${suffix}-${Math.random().toString(36).slice(2, 6)}.jsonl`)
    await rename(file, archive)
    const dir = dirname(file)
    const names = (await readdir(dir).catch(() => [] as string[]))
      .filter((f) => f.startsWith('facts.') && f.endsWith('.jsonl') && f !== basename(file))
      .sort()
    for (const f of names.slice(0, Math.max(0, names.length - this.maxArchives))) {
      await unlink(join(dir, f)).catch(() => {})
    }
  }

  /** 等待所有落盘完成（测试/退出前用；失败已被吞掉） */
  async flush(): Promise<void> {
    await this.queue
  }

  /** 内存过滤 + 倒序（最新在前）。limit 是单次 IPC 上限（渲染层分页用它翻页）。 */
  query(q: SuperFactQuery = {}): SuperFactPulse[] {
    const types = q.types?.length ? new Set(q.types) : null
    const rule = q.rule?.trim() || null
    const provider = q.provider?.trim() || null
    const limit = Math.min(Math.max(1, Math.floor(q.limit ?? 100)), FACT_RING_MAX)
    const out: SuperFactPulse[] = []
    for (let i = this.ring.length - 1; i >= 0 && out.length < limit; i--) {
      const f = this.ring[i]
      if (types && !types.has(f.type)) continue
      if (rule && f.rule !== rule) continue
      if (provider && f.provider !== provider) continue
      out.push(f)
    }
    return out
  }

  get size(): number { return this.ring.length }
}
