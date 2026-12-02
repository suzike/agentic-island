// Agent Runtime Catalog：本机规划/诊断 Agent 的可用性与版本缓存。
// 探测由调用方注入（主进程用 CLI --version），测试注入假探针；65s 缓存避免每次打开面板都 spawn。
// raw-node 可直载：只依赖类型。

export type AgentRuntimeId = 'claude' | 'codex'

export interface AgentRuntimeProbe {
  installed: boolean
  version?: string | null
  error?: string
}

export interface AgentRuntimeInfo {
  id: AgentRuntimeId
  label: string
  installed: boolean
  version: string | null
  error?: string
  /** 该运行时可用于哪些能力（当前两者规划/诊断同权） */
  capabilities: { plan: boolean; diagnose: boolean }
}

const LABEL: Record<AgentRuntimeId, string> = { claude: 'Claude Code', codex: 'Codex' }
const TTL_MS = 65_000

export class AgentRuntimeCatalog {
  private probeImpl: (id: AgentRuntimeId) => Promise<AgentRuntimeProbe>
  private now: () => number
  private cache: { at: number; items: AgentRuntimeInfo[] } | null = null
  private inFlight: Promise<AgentRuntimeInfo[]> | null = null

  constructor(opts: { probe: (id: AgentRuntimeId) => Promise<AgentRuntimeProbe>; now?: () => number }) {
    this.probeImpl = opts.probe
    this.now = opts.now || Date.now
  }

  private info(id: AgentRuntimeId, p: AgentRuntimeProbe): AgentRuntimeInfo {
    return {
      id,
      label: LABEL[id],
      installed: p.installed === true,
      version: p.installed ? (p.version || null) : null,
      ...(p.error ? { error: String(p.error).slice(0, 200) } : {}),
      capabilities: { plan: true, diagnose: true }
    }
  }

  /** 探测两个运行时（并发）；缓存 65s。force=true 跳过缓存。永不抛错（单个失败按未安装）。 */
  async list(force = false): Promise<AgentRuntimeInfo[]> {
    if (!force && this.cache && this.now() - this.cache.at < TTL_MS) return this.cache.items
    if (this.inFlight) return this.inFlight
    this.inFlight = (async () => {
      const ids: AgentRuntimeId[] = ['claude', 'codex']
      const results = await Promise.all(ids.map(async (id) => {
        try {
          const p = await this.probeImpl(id)
          return this.info(id, p)
        } catch (e) {
          return this.info(id, { installed: false, error: String((e as Error)?.message || e) })
        }
      }))
      this.cache = { at: this.now(), items: results }
      return results
    })()
    try { return await this.inFlight } finally { this.inFlight = null }
  }
}
