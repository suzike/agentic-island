// 循环平台 v2 · 配置面路由诊断（纯逻辑，raw-node 可直载）。
// 边界：只读 rules/sources/agents 的声明，不连中台、不重放真实事件；事件类型按 `*` 通配推断。
// 运行时事实（签名失败、投递失败、实际 pause 跳过）仍以 Provider 快照为准，不在本文件冒充。

import type { AutoloopAgentDef, AutoloopRuleDef, AutoloopSourceDef } from './protocol'

export type RoutingIssueCode =
  | 'rule-incomplete'
  | 'source-missing'
  | 'agent-missing'
  | 'route-overlap'
  | 'emit-unknown-source'
  | 'emit-unhandled'
  | 'emit-self'
  | 'emit-cycle'
  | 'source-unhandled'
  | 'agent-unused'

export type RoutingSeverity = 'error' | 'warning' | 'info'

export interface RoutingIssue {
  code: RoutingIssueCode
  severity: RoutingSeverity
  /** 相关规则名（能定位到规则时给出） */
  rule?: string
  /** 相关来源 id */
  source?: string
  message: string
  hint?: string
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 事件类型匹配：空模式=全部；`*` 匹配任意串（与领域包 `order.*` 写法一致）。 */
export function eventTypeMatches(pattern: string | undefined, type: string): boolean {
  if (!pattern || pattern === '*') return true
  if (!pattern.includes('*')) return pattern === type
  return new RegExp(`^${pattern.split('*').map(escapeRe).join('.*')}$`).test(type)
}

/** 两个类型模式是否可能命中同一事件（保守判断：非通配只认完全相等）。 */
export function patternsOverlap(a: string | undefined, b: string | undefined): boolean {
  const pa = a || '*', pb = b || '*'
  if (pa === pb || pa === '*' || pb === '*') return true
  const aw = pa.includes('*'), bw = pb.includes('*')
  if (!aw && !bw) return false
  const preA = pa.split('*')[0], preB = pb.split('*')[0]
  if (aw && bw) return preA.startsWith(preB) || preB.startsWith(preA)
  return aw ? pb.startsWith(preA) : pa.startsWith(preB)
}

export const isCronRule = (r: AutoloopRuleDef): boolean => !!r.when?.cron && !r.when?.source

/** 内置来源 schedule：不需要在 sources 里登记；手动规则用它 + 不可达类型表达“只能人工 run”。 */
const isBuiltinSource = (s: string | undefined): boolean => s === 'schedule'
const isManualRule = (r: AutoloopRuleDef): boolean =>
  r.when?.source === 'schedule' && r.when.types?.length === 1 && /^island-manual-only.*\.\*$/.test(r.when.types[0])

/** 规则是否接得住某条事件（cron/仅手动规则不参与事件路由）。 */
export function ruleMatchesEvent(r: AutoloopRuleDef, source: string, type: string): boolean {
  if (isManualRule(r) || !r.when?.source || r.when.source !== source) return false
  const types = r.when.types || []
  if (!types.length) return true
  return types.some((t) => eventTypeMatches(t, type))
}

/** 一条规则回发的事件是否会被另一条规则接住（用于断链与环路诊断）。 */
function emitsReach(sender: AutoloopRuleDef, target: AutoloopRuleDef): boolean {
  const emits = sender.emits
  if (!emits?.source || !target.when?.source || emits.source !== target.when.source) return false
  const emitted = emits.types || []
  const accepted = target.when.types || []
  if (!emitted.length || !accepted.length) return true
  return emitted.some((t) => accepted.some((p) => patternsOverlap(p, t)))
}

export interface RouteMatch { rule: string; agent: string; group?: string }

/** 事件试投：返回会命中的规则（用于回答“这条事件到底谁接”）。 */
export function simulateRoute(rules: AutoloopRuleDef[], source: string, type: string): RouteMatch[] {
  const src = source.trim()
  const typ = type.trim()
  if (!src) return []
  return rules
    .filter((r) => !isManualRule(r))
    .filter((r) => typ ? ruleMatchesEvent(r, src, typ) : r.when?.source === src)
    .map((r) => ({ rule: r.name, agent: r.to, ...(r.group ? { group: r.group } : {}) }))
}

/** 静态路由体检：引用完整性、同事件多规则、回发断链、自触发与回发环、来源/Agent 闲置。 */
export function diagnoseRouting(
  rules: AutoloopRuleDef[],
  sources: Record<string, AutoloopSourceDef>,
  agents: Record<string, AutoloopAgentDef>
): RoutingIssue[] {
  const out: RoutingIssue[] = []
  const list = (rules || []).filter((r) => r && typeof r.name === 'string')

  for (const r of list) {
    const when = r.when || {}
    if (!when.cron && !when.source) {
      out.push({ code: 'rule-incomplete', severity: 'error', rule: r.name, message: `规则「${r.name}」既没有事件来源也没有 cron，永远不会触发`, hint: '在「触发方式」里补事件来源或定时表达式' })
    }
    if (!r.to) {
      out.push({ code: 'rule-incomplete', severity: 'error', rule: r.name, message: `规则「${r.name}」没有执行 Agent`, hint: '在「交给谁」里选择 Agent' })
    } else if (!agents?.[r.to]) {
      out.push({ code: 'agent-missing', severity: 'error', rule: r.name, message: `规则「${r.name}」指向的 Agent「${r.to}」不存在`, hint: '检查 Agent 编号是否被改名或删除' })
    }
    if (when.source && !isBuiltinSource(when.source) && !sources?.[when.source]) {
      out.push({ code: 'source-missing', severity: 'error', rule: r.name, source: when.source, message: `规则「${r.name}」的事件来源「${when.source}」未定义`, hint: '先新增这个来源，或把规则改到已有来源' })
    }
    if (r.emits?.source && !isBuiltinSource(r.emits.source) && !sources?.[r.emits.source]) {
      out.push({ code: 'emit-unknown-source', severity: 'warning', rule: r.name, source: r.emits.source, message: `规则「${r.name}」回发到未定义的来源「${r.emits.source}」`, hint: '回发的来源必须能在来源表里找到' })
    }
  }

  // 同事件多规则：默认可能是故意的扇出，所以只提示“会同时命中”，不判错。
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j]
      if (!a.when?.source || a.when.source !== b.when?.source) continue
      if (isManualRule(a) || isManualRule(b)) continue
      const ta = a.when.types || [], tb = b.when.types || []
      const overlap = !ta.length || !tb.length || ta.some((x) => tb.some((y) => patternsOverlap(x, y)))
      if (!overlap) continue
      out.push({
        code: 'route-overlap', severity: 'info',
        rule: a.name, source: a.when.source,
        message: `「${a.name}」与「${b.name}」会同时接住来源「${a.when.source}」的同一类事件`,
        hint: '如果是刻意扇出可忽略；否则收窄类型或合并规则'
      })
    }
  }

  // 回发链：自触发、断链、环。
  const edges = list.map((r) => list.map((t, j) => (emitsReach(r, t) ? j : -1)).filter((j) => j >= 0))
  list.forEach((r, i) => {
    if (!r.emits?.source) return
    if (edges[i].includes(i)) {
      out.push({ code: 'emit-self', severity: 'warning', rule: r.name, message: `规则「${r.name}」回发的事件会被自己接住，可能自触发`, hint: '拆成两条规则，或让执行器 hops 熔断兜底' })
    }
    if (edges[i].length === 0) {
      out.push({ code: 'emit-unhandled', severity: 'warning', rule: r.name, message: `规则「${r.name}」回发的事件在本配置里没有规则接手`, hint: '补一条下游规则；若由外部系统消费可忽略' })
    }
  })
  // 环检测：DFS 找第一个环并点名路径（只报一次，避免刷屏）。
  const color = new Map<number, 0 | 1 | 2>()
  const path: number[] = []
  const cycleNodes: number[] = []
  const visit = (i: number): void => {
    if (cycleNodes.length) return
    color.set(i, 1); path.push(i)
    for (const j of edges[i]) {
      if (j === i) continue
      const c = color.get(j) ?? 0
      if (c === 1) { cycleNodes.push(...path.slice(path.indexOf(j)), j); return }
      if (c === 0) visit(j)
      if (cycleNodes.length) return
    }
    path.pop(); color.set(i, 2)
  }
  for (let i = 0; i < list.length && !cycleNodes.length; i++) if (!color.get(i)) visit(i)
  if (cycleNodes.length) {
    const names = cycleNodes.map((i) => `「${list[i].name}」`).join(' → ')
    out.push({ code: 'emit-cycle', severity: 'warning', rule: list[cycleNodes[0]].name, message: `回发链存在环：${names}`, hint: '拆环或依赖执行器 hops 熔断；环上的事件可能反复触发' })
  }

  // 闲置来源 / Agent：不一定是错，只作为 info 帮清理。
  const usedSources = new Set<string>()
  const usedAgents = new Set<string>()
  for (const r of list) {
    if (r.when?.source) usedSources.add(r.when.source)
    if (r.emits?.source) usedSources.add(r.emits.source)
    if (r.to) usedAgents.add(r.to)
  }
  for (const id of Object.keys(sources || {})) {
    if (!usedSources.has(id)) out.push({ code: 'source-unhandled', severity: 'info', source: id, message: `来源「${id}」没有任何规则接手`, hint: '事件会进“无人接手”排错入口；不需要就删掉来源' })
  }
  for (const id of Object.keys(agents || {})) {
    if (!usedAgents.has(id)) out.push({ code: 'agent-unused', severity: 'info', message: `Agent「${id}」已定义但没有规则使用` })
  }

  const rank: Record<RoutingSeverity, number> = { error: 0, warning: 1, info: 2 }
  return out.sort((a, b) => rank[a.severity] - rank[b.severity])
}
