// WP-8 事实黑匣子：SSE fact 到达即推入内存环形（上限 2000——例外于约束 28 的 12：
// 这是查询数据不是动画，纯内存无渲染成本）。只记岛在线期间的事实；查询倒序返回。
import type { SuperFactPulse, SuperFactQuery } from '../../shared/protocol'

export const FACT_RING_MAX = 2000

/** 多 provider 并存时 seq 是 provider 私有单调号，键 = provider:seq 防重放重复入环。 */
export class FactJournal {
  private ring: (SuperFactPulse & { provider: string })[] = []
  private seen = new Set<string>()

  push(provider: string, pulse: SuperFactPulse): void {
    const key = `${provider}:${pulse.seq}`
    if (!Number.isFinite(pulse.seq) || this.seen.has(key)) return
    this.seen.add(key)
    this.ring.push({ ...pulse, provider })
    if (this.ring.length > FACT_RING_MAX) {
      const evicted = this.ring.splice(0, this.ring.length - FACT_RING_MAX)
      for (const e of evicted) this.seen.delete(`${e.provider}:${e.seq}`)
    }
  }

  /** 内存过滤 + 倒序（最新在前）。limit 是单次 IPC 上限（渲染层分页用它翻页）。 */
  query(q: SuperFactQuery = {}): SuperFactPulse[] {
    const types = q.types?.length ? new Set(q.types) : null
    const rule = q.rule?.trim() || null
    const limit = Math.min(Math.max(1, Math.floor(q.limit ?? 100)), FACT_RING_MAX)
    const out: SuperFactPulse[] = []
    for (let i = this.ring.length - 1; i >= 0 && out.length < limit; i--) {
      const f = this.ring[i]
      if (types && !types.has(f.type)) continue
      if (rule && f.rule !== rule) continue
      out.push(f)
    }
    return out
  }

  get size(): number { return this.ring.length }
}
