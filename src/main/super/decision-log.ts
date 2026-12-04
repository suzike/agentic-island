// WP-5 裁决日志：JSONL 追加 + 分页读。明文但写死**不进任何导出 bundle**
//（Profile 导出白名单只有 verifyConfigs/budget/trust/ruleSettings；记忆文件不在导出面里）。
// 全程本地；LLM 提炼失败时原始裁决列表直接作为草稿——不依赖模型也能用。
import { appendFile, mkdir, readFile, readdir, rename, stat, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { SuperDecisionRecord } from '../../shared/protocol'

export type DecisionAppend = Omit<SuperDecisionRecord, 'at'> & { at?: number }

/** 活跃日志超过 2MB 即轮转；保留最近 3 个归档（更早的自动删除）。
 *  裁决日志是长期追加文件：不设上限会让每次查询都全量读取并永久增长。 */
const MAX_ACTIVE_BYTES = 2 * 1024 * 1024
const MAX_ARCHIVES = 3

export class DecisionLog {
  private queue: Promise<void> = Promise.resolve()
  private file: string
  private now: () => number
  private maxBytes: number
  private maxArchives: number
  constructor(file: string, now: () => number = Date.now, opts?: { maxBytes?: number; maxArchives?: number }) {
    this.file = file
    this.now = now
    this.maxBytes = opts?.maxBytes ?? MAX_ACTIVE_BYTES
    this.maxArchives = opts?.maxArchives ?? MAX_ARCHIVES
  }

  /** 追加一行；串行化写（快速连拍/答不交错字节）。超过大小上限时先轮转再写。 */
  append(rec: DecisionAppend): Promise<void> {
    const job = this.queue.then(async () => {
      const line = JSON.stringify({ ...rec, at: rec.at ?? this.now() })
      try { await appendFile(this.file, line + '\n', 'utf8') }
      catch {
        await mkdir(dirname(this.file), { recursive: true })
        await appendFile(this.file, line + '\n', 'utf8')
      }
      await this.maybeRotate().catch(() => {})
    })
    this.queue = job.catch(() => {})
    return job
  }

  /** 活跃文件超过上限 → 改名成 decisions.<时间戳>.jsonl，并清理超出保留数的归档。
   *  失败静默：轮转不是主链路，写裁决不能因归档失败而丢。 */
  private async maybeRotate(): Promise<void> {
    const st = await stat(this.file).catch(() => null)
    if (!st || st.size < this.maxBytes) return
    const suffix = new Date(this.now()).toISOString().replace(/[:.]/g, '-')
    const stem = basename(this.file).replace(/\.jsonl$/i, '')
    const archive = join(dirname(this.file), `${stem}.${suffix}-${Math.random().toString(36).slice(2, 6)}.jsonl`)
    await rename(this.file, archive)
    const dir = dirname(this.file)
    const prefix = `${stem}.`
    const archives = (await readdir(dir).catch(() => [] as string[]))
      .filter((f) => f.startsWith(prefix) && f.endsWith('.jsonl') && f !== basename(this.file))
      .sort() // 时间戳前缀 → 字典序即时间序
    const overflow = archives.length - this.maxArchives
    for (const f of archives.slice(0, Math.max(0, overflow))) {
      await unlink(join(dir, f)).catch(() => {})
    }
  }

  /** 倒序分页（最新在前）。rule/provider 缺省=全部。 */
  async page(rule?: string, limit = 50, provider?: string): Promise<SuperDecisionRecord[]> {
    const hits = (await this.all()).filter((r) => (!rule || r.rule === rule) && (!provider || r.provider === provider || (r.action === 'trust' && !r.provider)))
    return hits.slice(-limit).reverse()
    return hits.slice(-limit).reverse()
  }

  /** 提炼输入：该规则近 N 条裁决（最早在前，给 LLM 看时间顺序）。provider 用于多实例同名规则隔离。 */
  async recent(rule: string, limit = 30, provider?: string): Promise<SuperDecisionRecord[]> {
    // 信任变更不参与"操作偏好提炼"（它不是用户对卡片的回答）
    return (await this.all()).filter((r) => r.rule === rule && r.action !== 'trust' && (!provider || r.provider === provider)).slice(-limit)
  }

  /** 归档按时间升序在前、活跃文件在后（全量读取上界 = 活跃 2MB + 3 个归档）。 */
  private async all(): Promise<SuperDecisionRecord[]> {
    const stem = basename(this.file).replace(/\.jsonl$/i, '')
    const dir = dirname(this.file)
    const archives = (await readdir(dir).catch(() => [] as string[]))
      .filter((f) => f.startsWith(`${stem}.`) && f.endsWith('.jsonl') && f !== basename(this.file))
      .sort()
    const out: SuperDecisionRecord[] = []
    for (const f of [...archives.map((a) => join(dir, a)), this.file]) {
      try {
        const text = await readFile(f, 'utf8')
        for (const line of text.split('\n')) {
          const t = line.trim()
          if (!t) continue
          try {
            const r = JSON.parse(t) as SuperDecisionRecord
            if (r.action === 'answer' || r.action === 'resolve') out.push(r)
          } catch { /* 坏行跳过 */ }
        }
      } catch { /* 文件不存在/读失败跳过 */ }
    }
    return out
  }
}
