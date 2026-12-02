// L4 反馈 Proposal 存储（userData/super/feedback-proposals.json）。
// - 只存建议，不执行；接受/拒绝只是状态，应用永远由用户手动改规则/计划；
// - 同一 rule+kind+title 的提案去重：proposed 覆盖刷新；7 天内已拒绝的不再重复打扰；
// - 原子写 tmp+rename，容量上限 300（超出淘汰最旧的非 proposed 条目），坏文件按空处理。
// raw-node 可直载：只依赖 node 内置与类型。

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { SuperFeedbackProposal, SuperFeedbackStatus } from '../../shared/protocol'
import type { FeedbackDraft } from './feedback.ts'

const MAX_PROPOSALS = 300
const REJECT_MEMORY_MS = 7 * 24 * 3600_000

interface ProposalFile {
  version: 1
  proposals: SuperFeedbackProposal[]
}

const fnv = (s: string): string => {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

const proposalId = (rule: string, kind: string, title: string): string => `${rule}:${kind}:${fnv(title)}`

export class FeedbackProposalStore {
  private file: string
  private now: () => number
  private items: SuperFeedbackProposal[] = []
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
        const raw = JSON.parse(await readFile(this.file, 'utf8')) as Partial<ProposalFile>
        if (raw && raw.version === 1 && Array.isArray(raw.proposals)) {
          this.items = raw.proposals.filter((p): p is SuperFeedbackProposal => !!p && typeof p.id === 'string' && typeof p.rule === 'string')
        }
      } catch { /* 首次运行/坏文件 */ }
      this.loaded = true
    })()
    return this.loadPromise
  }

  /** 按规则列出（proposed 在前，再按时间倒序）。rule 缺省=全部。 */
  list(rule?: string): SuperFeedbackProposal[] {
    const name = String(rule || '').trim()
    return this.items
      .filter((p) => !name || p.rule === name)
      .sort((a, b) => {
        const pa = a.status === 'proposed' ? 0 : 1
        const pb = b.status === 'proposed' ? 0 : 1
        return pa - pb || b.at - a.at
      })
  }

  /** 生成并合并建议：返回该规则当前全部提案。 */
  async scan(rule: string, drafts: FeedbackDraft[]): Promise<SuperFeedbackProposal[]> {
    await this.load()
    const name = String(rule || '').trim()
    if (!name) return this.list()
    const now = this.now()
    for (const d of drafts) {
      const id = proposalId(name, d.kind, d.title)
      const existing = this.items.find((p) => p.id === id)
      if (existing) {
        if (existing.status === 'rejected' && existing.decidedAt && now - existing.decidedAt < REJECT_MEMORY_MS) continue
        if (existing.status === 'accepted' && existing.decidedAt && now - existing.decidedAt < REJECT_MEMORY_MS) continue
        // proposed / 过期记忆：刷新内容与时间，状态回到 proposed（用户仍需重新确认）
        existing.detail = d.detail
        existing.severity = d.severity
        existing.title = d.title
        existing.at = now
        existing.status = 'proposed'
        delete existing.decidedAt
        continue
      }
      this.items.push({ id, rule: name, kind: d.kind, title: d.title, detail: d.detail, severity: d.severity, status: 'proposed', at: now })
    }
    this.prune()
    await this.flush()
    return this.list(name)
  }

  async decide(id: string, status: Extract<SuperFeedbackStatus, 'accepted' | 'rejected'>): Promise<{ ok: boolean; error?: string }> {
    await this.load()
    const hit = this.items.find((p) => p.id === id)
    if (!hit) return { ok: false, error: '提案不存在（可能已被清理）' }
    hit.status = status
    hit.decidedAt = this.now()
    await this.flush()
    return { ok: true }
  }

  private prune(): void {
    if (this.items.length <= MAX_PROPOSALS) return
    // 先保留 proposed，再按时间保留最新的非 proposed
    const proposed = this.items.filter((p) => p.status === 'proposed')
    const decided = this.items.filter((p) => p.status !== 'proposed').sort((a, b) => b.at - a.at)
    this.items = [...proposed, ...decided].slice(0, MAX_PROPOSALS)
  }

  private flush(): Promise<void> {
    const data: ProposalFile = { version: 1, proposals: this.items }
    const job = this.queue.then(async () => {
      const tmp = `${this.file}.${this.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`
      try {
        await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
        await rename(tmp, this.file)
      } catch {
        try { await mkdir(dirname(this.file), { recursive: true }) } catch { /* 交给下面再试 */ }
        await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
        await rename(tmp, this.file)
      }
    })
    this.queue = job.catch(() => {})
    return job
  }
}
