// 统一「需要你」决策队列（WP-17，§F.4 信息架构终态）：前台审批/计划/等待与循环 ask 合流为单一入口。
// 队列宪法（注意力经济学排序）：危险审批 > 计划审阅 > 循环 ask（老龄优先）> 等待回复。
// 跨类老化上浮：ask 挂起 >60 分钟提升到计划审阅之前。只收可决策类——notice（无需决定）
// 不进队列不进计数（「需要你 N」的数字混入无需决定项，唯一入口的信任即失，§7-R31）。
// 纯逻辑零依赖（可被 scripts/test-*.ts 直载）。

export interface DecisionQueueItem {
  id: string
  source: 'front' | 'loop'
  kind: 'danger' | 'plan' | 'ask' | 'waiting'
  title: string
  /** 挂起时刻（ms）；未知给 0 */
  at: number
  rule?: string | null
  lane?: string | null
  provider?: string
  cardId?: number
  requestId?: string | null
  /** 前台审批是否为破坏性命令（false 时只是普通命令审批，不应显示"危险审批"） */
  danger?: boolean
}

export interface DecisionQueueInput {
  pending: { requestId?: string | null; id?: string | number; command?: string; isPlan?: boolean; proj?: string | null }[]
  waiting: { id: string | number; command?: string; proj?: string | null }[]
  asks: { id: string; provider: string; cardId: number; title: string; rule?: string | null; lane?: string | null; createdAt: number }[]
  now: number
}

export const QUEUE_AGE_FLOAT_MIN = 60
const QUEUE_BACKLOG = 5
/** 队列展示用危险判定（与审批策略的强制确认词表对齐；只影响标签与排序，不影响裁决） */
const QUEUE_DANGER_RE = /(rm\s+-[rf]|Remove-Item|del\s+\/[fqs]|erase\s|format\s+[a-z]:|diskpart|reg\s+(add|delete)|shutdown|reboot|taskkill|stop-process|git\s+push\s+.*(--force|-f)|git\s+reset\s+--hard|git\s+clean\s|--force\b|sudo\s|dd\s+if=|mkfs|chmod\s+777|DROP\s+TABLE|TRUNCATE\s+TABLE|>\s*\/dev\/)/i

/** 构建统一队列：notice 永不进入；排序按宪法；aged ask 上浮到计划审阅之前 */
export function buildDecisionQueue(input: DecisionQueueInput): DecisionQueueItem[] {
  const now = input.now
  const out: DecisionQueueItem[] = []
  for (const a of input.asks || []) {
    out.push({
      id: a.id,
      source: 'loop',
      kind: 'ask',
      title: a.title,
      at: a.createdAt || 0,
      rule: a.rule ?? null,
      lane: a.lane ?? null,
      provider: a.provider,
      cardId: a.cardId
    })
  }
  for (const w of input.pending || []) {
    out.push({
      id: `front:${String(w.requestId || w.id)}`,
      source: 'front',
      kind: w.isPlan ? 'plan' : 'danger',
      title: w.command || '（无命令文本）',
      at: 0,
      requestId: w.requestId ?? null,
      danger: !w.isPlan && QUEUE_DANGER_RE.test(w.command || '')
    })
  }
  for (const w of input.waiting || []) {
    out.push({
      id: `front:wait:${String(w.id)}`,
      source: 'front',
      kind: 'waiting',
      title: w.command || w.proj || '等待 Agent 回复',
      at: 0
    })
  }
  const rank = (i: DecisionQueueItem): number => {
    // 老龄 ask（>60min）上浮到计划审阅之前（宪法顺序：危险 0 < aged-ask 0.5 < 计划 1 < ask 2 < 等待 3）
    const aged = i.kind === 'ask' && i.at > 0 && now - i.at > QUEUE_AGE_FLOAT_MIN * 60_000
    if (aged) return 0.5
    if (i.kind === 'danger') return 0
    if (i.kind === 'plan') return 1
    if (i.kind === 'ask') return 2
    return 3
  }
  return out.sort((x, y) => {
    const rx = rank(x)
    const ry = rank(y)
    if (rx !== ry) return rx - ry
    if (x.kind === 'ask' && y.kind === 'ask') return x.at - y.at
    return 0
  })
}

/** 单类积压 ≥5 → 队列条提示「批量处理或冻结来源」 */
export function queueBacklogHint(items: DecisionQueueItem[]): string | null {
  const byKind = new Map<string, number>()
  for (const i of items) byKind.set(i.kind, (byKind.get(i.kind) || 0) + 1)
  for (const [kind, n] of byKind) {
    if (n >= QUEUE_BACKLOG) {
      // 普通命令审批也被 kind='danger' 收纳；只有真正危险项才用「危险审批」文案
      const label = kind === 'danger' && items.filter((i) => i.kind === 'danger').every((i) => i.danger === false)
        ? '命令审批'
        : KIND_LABEL[kind] || kind
      return `${label} 积压 ${n} 项 · 批量处理或冻结来源`
    }
  }
  return null
}

const KIND_LABEL: Record<string, string> = { danger: '危险审批', plan: '计划审阅', waiting: '等待回复', ask: '循环提问' }

// ===== WP-14 requiredTools 绑定横幅：规则要的工具族，其执行 Agent 在矩阵里未配置 =====

/** 矩阵行/规则行的最小结构（结构性兼容 SuperCapabilityMatrix 与 SuperRule 的 name/agent/island，保持零依赖） */
export interface RequiredToolGapInput {
  rules: { name: string; agent?: string | null; island?: { requiredTools?: string[] } | null }[]
  matrix: { agents: { id: string; label: string; tools: { name: string; source: 'scan' | 'manual'; ok: boolean }[] }[] } | null | undefined
}
export interface RequiredToolGap { rule: string; tool: string; agentId: string; agentLabel: string }

const normId = (s: unknown): string => String(s ?? '').trim().toLowerCase()

/**
 * WP-14 验收：规则岛侧设置 island.requiredTools 列了工具族，而该规则执行 Agent 在矩阵中对应工具列
 * ok=false（scan 或 manual 均算已配置——这里只认 ok 布尔）→ 产出横幅条目「规则X 需要 Polarion，但其
 * Agent 未配置该 MCP」。防御式取值永不抛错：矩阵缺失/拉取失败（null）→ 不报（如实不猜）；矩阵没有
 * 该 Agent 的行、或没有该工具列 → 同样不猜。
 */
export function requiredToolGaps(input: RequiredToolGapInput): RequiredToolGap[] {
  const out: RequiredToolGap[] = []
  const rows = input?.matrix?.agents
  if (!Array.isArray(rows) || !Array.isArray(input?.rules)) return out
  for (const r of input.rules) {
    const req = Array.isArray(r?.island?.requiredTools) ? r.island.requiredTools : []
    if (!req.length || !r?.agent || !r?.name) continue
    const row = rows.find((a) => normId(a?.id) === normId(r.agent) || normId(a?.label) === normId(r.agent))
    if (!row || !Array.isArray(row.tools)) continue
    for (const tool of req) {
      const col = row.tools.find((t) => normId(t?.name) === normId(tool))
      if (col && col.ok === false) out.push({ rule: r.name, tool: col.name, agentId: row.id, agentLabel: row.label || row.id })
    }
  }
  return out
}

/** 横幅文案（SuperTab problemsOf 消费；与 spec 验收文案一致） */
export function requiredToolGapText(gap: RequiredToolGap): string {
  return `规则「${gap.rule}」需要 ${gap.tool}，但其 Agent 未配置该 MCP`
}
