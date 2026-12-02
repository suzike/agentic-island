// 循环平台 v2：Plan IR 兼容编译器（纯逻辑，raw-node 可直载）。
// 职责：
// - ChainDoc（当前 AI 编排的候选形状）→ Plan Graph（单规则兼容形态）；
// - Plan Graph 静态校验（schema 外壳、可达性、环、loop 上限）；
// - Plan Graph → autoloop rules 片段（首批 target）；
// - 确定性 hash（同一计划同一编译器版本 → 同一 hash，供 revision/审批/回读核对）。
// 不支持的节点类型必须显式 unsupported，绝不静默扁平化。

import type { AutoloopRuleDef, SuperVerifyConfig } from './protocol'
import type {
  CompiledPlanArtifact,
  EvaluationCheck,
  OrchestrationPlan,
  PlanCompileResult,
  PlanDiagnostic,
  PlanEdge,
  PlanEvaluationSpec,
  PlanExecutionPolicy,
  PlanGraph,
  PlanNode,
  PLAN_SCHEMA_VERSION
} from './super-orchestration'

/** 与 ChainDoc 结构兼容的最小输入（sources/agents 不参与编译） */
export interface ChainDocLike {
  rules: AutoloopRuleDef[]
  verify?: SuperVerifyConfig
}

export interface PlanFromChainOptions {
  planId?: string
  revision?: number
  title?: string
  goal?: string
  now?: number
  source?: string
}

const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

export const planSlug = (raw: string): string => {
  const s = String(raw || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
  return s || 'plan'
}

/** 键排序后的稳定序列化：hash/比较不受对象键顺序影响 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const o = value as Record<string, unknown>
  const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(',')}}`
}

/** FNV-1a 32 位（纯 JS，渲染层/主进程/测试同一实现；非安全哈希，只做内容指纹） */
export function fnv1a(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/** 计划内容 hash（排除编译产物本身，避免自引用） */
export function planHash(plan: OrchestrationPlan): string {
  const { compiledArtifacts: _drop, ...rest } = plan
  return fnv1a(`plan:1:${stableStringify(rest)}`)
}

const DEFAULT_POLICY: PlanExecutionPolicy = {
  trust: 'suggest',
  approval: 'dangerous',
  failureMode: 'stop'
}

const evaluationOf = (verify?: SuperVerifyConfig): PlanEvaluationSpec => {
  const checks: EvaluationCheck[] = []
  if (verify?.enabled) {
    if (verify.commands.length) {
      verify.commands.forEach((command, i) => {
        checks.push({ id: `cmd-${i}`, kind: 'command', target: command, required: true })
      })
    }
    ;(verify.artifacts || []).forEach((p, i) => {
      checks.push({ id: `artifact-${i}`, kind: 'artifact', target: p, required: true })
    })
    ;(verify.jsonArtifacts || []).forEach((p, i) => {
      checks.push({ id: `json-${i}`, kind: 'schema', target: p, required: true })
    })
    ;(verify.readback || []).forEach((r, i) => {
      checks.push({ id: `readback-${i}`, kind: 'readback', target: r.command, required: true })
    })
    // 验证门开启即有 git 双锚点证据（非 git 时由证据层标 skip，不在计划期判断）
    checks.push({ id: 'git-evidence', kind: 'git', required: false })
  }
  return { checks, humanAcceptance: 'required' }
}

/**
 * 当前 ChainDoc（恰一条规则）→ 最小 Plan Graph：
 *   trigger → agent → evaluator(可选) → output
 * 这是兼容形态，不假装拥有分支/循环能力；后续多节点计划用同一 IR 直接构造。
 */
export function planFromChainDoc(doc: ChainDocLike, opts: PlanFromChainOptions = {}): OrchestrationPlan {
  const rule = doc.rules[0]
  const when = rule && obj(rule.when) ? rule.when : {}
  const now = opts.now ?? Date.now()
  // 纯中文规则名 slug 会退化成常量 'plan'：必须补规则名 hash，否则不同规则会共用同一 planId
  // 并把 revision 记到同一条计划上（计划库/绑定都会串）。
  const slug = planSlug(rule?.name || 'plan')
  const idBase = slug === 'plan' && rule?.name ? `plan-${fnv1a(rule.name).slice(0, 6)}` : slug
  const planId = opts.planId || `compat-${idBase}`
  const verifyOn = !!doc.verify?.enabled
  const trigger: PlanNode = {
    id: 'trigger',
    label: `触发：${rule?.name || '未命名'}`,
    kind: 'trigger',
    params: { rule: rule?.name || '', when }
  }
  const agent: PlanNode = {
    id: 'agent',
    label: `执行：${rule?.to || '未指定 Agent'}`,
    kind: 'agent',
    executor: rule?.to ? { runtimeId: 'autoloop', agentId: rule.to } : undefined,
    params: { rule }
  }
  const nodes: PlanNode[] = [trigger, agent]
  const edges: PlanEdge[] = [{ id: 'e-trigger-agent', from: 'trigger', to: 'agent' }]
  let exit = 'agent'
  if (verifyOn) {
    nodes.push({
      id: 'evaluator',
      label: '验收：岛侧验证门',
      kind: 'evaluator',
      params: { verify: doc.verify }
    })
    edges.push({ id: 'e-agent-evaluator', from: 'agent', to: 'evaluator' })
    exit = 'evaluator'
  }
  nodes.push({ id: 'output', label: '产出', kind: 'output', params: {} })
  edges.push({ id: `e-${exit}-output`, from: exit, to: 'output' })
  return {
    schemaVersion: 1 as typeof PLAN_SCHEMA_VERSION,
    id: planId,
    revision: opts.revision ?? 1,
    title: opts.title || rule?.name || '未命名计划',
    intent: {
      goal: opts.goal?.trim() || rule?.prompt?.trim() || rule?.name || '',
      constraints: [],
      exclusions: [],
      successCriteria: []
    },
    graph: { nodes, edges, entry: ['trigger'], exit: ['output'] },
    policy: { ...DEFAULT_POLICY },
    evaluation: evaluationOf(doc.verify),
    provenance: {
      createdBy: 'chain-compat',
      createdAt: now,
      source: opts.source || rule?.name
    }
  }
}

/** Plan IR 外形校验：策略/验收/意图/来源若无形状，UI 会在解引用时崩，必须当作 fatal 拒绝落库。 */
export function validatePlanShape(plan: unknown): PlanDiagnostic[] {
  const out: PlanDiagnostic[] = []
  const p = obj(plan) ? plan as Record<string, unknown> : null
  if (!p) return [{ severity: 'error', code: 'plan-shape', message: '计划必须是对象' }]
  if (p.schemaVersion !== 1) out.push({ severity: 'error', code: 'plan-shape', message: '计划 schemaVersion 必须是 1' })
  if (!str(p.id)) out.push({ severity: 'error', code: 'plan-id', message: '计划缺少 id' })
  if (!str(p.title)) out.push({ severity: 'warning', code: 'plan-title', message: '计划缺少标题' })
  if (!obj(p.intent)) out.push({ severity: 'error', code: 'plan-intent', message: '计划缺少 intent（目标/约束）' })
  if (!obj(p.provenance)) out.push({ severity: 'error', code: 'plan-provenance', message: '计划缺少 provenance（来源/时间）' })
  const policy = obj(p.policy) ? p.policy : null
  if (!policy) out.push({ severity: 'error', code: 'plan-policy', message: '计划缺少 policy（执行策略）' })
  else {
    if (!['shadow', 'suggest', 'bounded', 'auto'].includes(String(policy.trust))) out.push({ severity: 'error', code: 'plan-policy', message: 'policy.trust 非法' })
    if (!['always', 'dangerous', 'never'].includes(String(policy.approval))) out.push({ severity: 'error', code: 'plan-policy', message: 'policy.approval 非法' })
    if (!['stop', 'continue', 'retry', 'propose-repair'].includes(String(policy.failureMode))) out.push({ severity: 'error', code: 'plan-policy', message: 'policy.failureMode 非法' })
  }
  const evaluation = obj(p.evaluation) ? p.evaluation : null
  if (!evaluation || !Array.isArray(evaluation.checks)) out.push({ severity: 'error', code: 'plan-evaluation', message: '计划缺少 evaluation.checks' })
  return out
}

/** 图静态校验：ID、边端点、可达性、环与 loop 上限。返回 error 级诊断时计划不可编译。 */
export function validatePlanGraph(plan: OrchestrationPlan): PlanDiagnostic[] {
  const out: PlanDiagnostic[] = []
  const graph = plan.graph
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    return [{ severity: 'error', code: 'graph-shape', message: '计划图缺少 nodes/edges' }]
  }
  const ids = new Set<string>()
  for (const n of graph.nodes) {
    if (!n || !str(n.id)) out.push({ severity: 'error', code: 'node-id', message: '节点缺少 id' })
    else if (ids.has(n.id)) out.push({ severity: 'error', code: 'node-dup', message: `节点 id 重复：${n.id}`, nodeId: n.id })
    else ids.add(n.id)
  }
  for (const n of graph.nodes) {
    if (!n || typeof n !== 'object') {
      out.push({ severity: 'error', code: 'node-shape', message: '计划图包含空节点或非对象节点' })
      continue
    }
    if (n.kind === 'loop') {
      const max = num((n.params as Record<string, unknown> | undefined)?.maxIterations)
      if (max === null || max <= 0) {
        out.push({ severity: 'error', code: 'loop-limit', message: `循环节点「${n.label || n.id}」必须声明正整数 maxIterations`, nodeId: n.id })
      }
    }
  }
  for (const e of graph.edges) {
    if (!e || typeof e !== 'object') {
      out.push({ severity: 'error', code: 'edge-shape', message: '计划图包含空边或非对象边' })
      continue
    }
    if (!ids.has(e.from) || !ids.has(e.to)) {
      out.push({ severity: 'error', code: 'edge-endpoint', message: `边 ${e.id} 指向不存在的节点（${e.from} → ${e.to}）` })
    }
  }
  const entry = Array.isArray(graph.entry) ? graph.entry : []
  const exit = Array.isArray(graph.exit) ? graph.exit : []
  if (!entry.length) out.push({ severity: 'error', code: 'entry-missing', message: '计划缺少入口节点' })
  if (!exit.length) out.push({ severity: 'error', code: 'exit-missing', message: '计划缺少出口节点' })
  for (const id of [...entry, ...exit]) {
    if (!ids.has(id)) out.push({ severity: 'error', code: 'entry-exit-missing', message: `入口/出口节点不存在：${id}` })
  }
  if (out.some((d) => d.severity === 'error')) return out

  // 可达性（从 entry 出发）
  const reach = new Set<string>()
  const stack = [...entry]
  while (stack.length) {
    const id = stack.pop() as string
    if (reach.has(id)) continue
    reach.add(id)
    for (const e of graph.edges) if (e.from === id) stack.push(e.to)
  }
  for (const n of graph.nodes) {
    if (!reach.has(n.id)) out.push({ severity: 'error', code: 'unreachable', message: `节点「${n.label || n.id}」不可达`, nodeId: n.id })
  }

  // 环检测：纯 DFS 颜色；含合法 loop 节点的环允许
  const color = new Map<string, 0 | 1 | 2>()
  const loopIds = new Set(graph.nodes.filter((n) => n.kind === 'loop').map((n) => n.id))
  const cycleNodes: string[] = []
  let cycleFound = false
  const visit = (id: string, path: string[]): void => {
    if (cycleFound) return
    color.set(id, 1)
    for (const e of graph.edges) {
      if (e.from !== id) continue
      const c = color.get(e.to) ?? 0
      if (c === 1) {
        cycleFound = true
        cycleNodes.push(...path.slice(path.indexOf(e.to)), e.to)
        return
      }
      if (c === 0) visit(e.to, [...path, e.to])
      if (cycleFound) return
    }
    color.set(id, 2)
  }
  for (const n of graph.nodes) if (!color.get(n.id)) visit(n.id, [n.id])
  if (cycleFound && !cycleNodes.some((id) => loopIds.has(id))) {
    out.push({ severity: 'error', code: 'graph-cycle', message: `计划图存在未受控循环：${cycleNodes.join(' → ')}` })
  }
  return out
}

/** 计划节点的展示顺序：从入口 BFS 沿边推进，剩余节点（不可达）按原序追加。
 *  UI 用同一顺序画"执行会怎么走"，不依赖 graph.nodes 的手写顺序。 */
export function planFlowOrder(plan: OrchestrationPlan): PlanNode[] {
  const nodes = plan.graph?.nodes || []
  const edges = plan.graph?.edges || []
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const out: PlanNode[] = []
  const seen = new Set<string>()
  const queue = [...(plan.graph?.entry || [])]
  while (queue.length) {
    const id = queue.shift() as string
    if (seen.has(id)) continue
    seen.add(id)
    const n = byId.get(id)
    if (n) out.push(n)
    for (const e of edges) if (e.from === id) queue.push(e.to)
  }
  for (const n of nodes) if (!seen.has(n.id)) out.push(n)
  return out
}

const ruleOfNode = (n: PlanNode): AutoloopRuleDef | null => {
  const rule = obj(n.params) ? (n.params as Record<string, unknown>).rule : null
  return obj(rule) ? (rule as unknown as AutoloopRuleDef) : null
}

/** 当前执行器真正能承载的节点类型；白名单之外的任何 kind（含未来/未知类型）一律显式 unsupported。 */
const SUPPORTED_KINDS = new Set<PlanNode['kind']>(['trigger', 'agent', 'evaluator', 'output'])
/** 编译器能理解的边形态；其它连接或带 when/join 的条件边不能静默当成无条件执行。 */
const isSupportedEdge = (e: PlanEdge, kindOf: (id: string) => PlanNode['kind'] | undefined): boolean => {
  if (e.when || e.join) return false
  const from = kindOf(e.from), to = kindOf(e.to)
  return (from === 'trigger' && to === 'agent') ||
    (from === 'agent' && to === 'evaluator') ||
    (from === 'agent' && to === 'output') ||
    (from === 'evaluator' && to === 'output')
}

/**
 * Plan Graph → autoloop rules 片段（首批 target）。
 * 支持 trigger/agent/evaluator/output；其余节点显式 unsupported。
 */
export function compilePlanToAutoloop(plan: OrchestrationPlan): PlanCompileResult {
  const diagnostics = [...validatePlanShape(plan), ...validatePlanGraph(plan)]
  const nodes = plan.graph?.nodes || []
  const edges = plan.graph?.edges || []
  const kindOf = (id: string): PlanNode['kind'] | undefined => nodes.find((n) => n && n.id === id)?.kind
  for (const n of nodes) {
    if (!n || typeof n !== 'object') continue
    if (!SUPPORTED_KINDS.has(n.kind)) {
      diagnostics.push({
        severity: 'unsupported',
        code: 'unsupported-node',
        message: `目标执行器暂不支持「${n.kind}」节点「${n.label || n.id}」，请更换目标或删除该节点`,
        nodeId: n.id
      })
    }
  }
  for (const e of edges) {
    if (!e || typeof e !== 'object') continue
    if (!isSupportedEdge(e, kindOf)) {
      diagnostics.push({
        severity: 'unsupported',
        code: e.when || e.join ? 'unsupported-edge-condition' : 'unsupported-edge',
        message: `边 ${e.id || `${e.from} → ${e.to}`} 带有条件/汇合或不属于当前执行器支持的连接形态，不能静默按无条件执行`,
        nodeId: e.from
      })
    }
  }
  const rules: AutoloopRuleDef[] = []
  let verify: SuperVerifyConfig | undefined
  const names = new Set<string>()
  for (const n of nodes) {
    if (!n || n.kind !== 'agent') continue
    const rule = ruleOfNode(n)
    if (!rule || !rule.name || !rule.to) {
      diagnostics.push({ severity: 'error', code: 'agent-node-shape', message: `执行节点「${n.label || n.id}」缺少完整规则定义（name/to）`, nodeId: n.id })
      continue
    }
    if (names.has(rule.name)) {
      diagnostics.push({ severity: 'error', code: 'rule-dup', message: `编译结果出现重复规则名：${rule.name}`, nodeId: n.id })
      continue
    }
    names.add(rule.name)
    const upstream = edges.filter((e) => e.to === n.id).map((e) => nodes.find((x) => x.id === e.from)).filter((x): x is PlanNode => !!x)
    const trigger = upstream.find((x) => x.kind === 'trigger')
    if (!trigger || !obj((trigger.params as Record<string, unknown>)?.when)) {
      diagnostics.push({ severity: 'error', code: 'trigger-missing', message: `规则「${rule.name}」缺少触发节点`, nodeId: n.id })
      continue
    }
    const verifier = edges.filter((e) => e.from === n.id).map((e) => nodes.find((x) => x.id === e.to)).find((x) => x?.kind === 'evaluator')
    if (verifier) {
      const rawVerify = (verifier.params as Record<string, unknown>)?.verify
      if (obj(rawVerify)) verify = rawVerify as unknown as SuperVerifyConfig
    }
    rules.push(rule)
  }
  if (!rules.length) diagnostics.push({ severity: 'error', code: 'no-rules', message: '计划里没有可编译的执行节点' })
  const fatal = diagnostics.some((d) => d.severity === 'error' || d.severity === 'unsupported')
  const hash = fnv1a(`autoloop:1:${stableStringify({ rules, verify: verify ?? null })}`)
  return fatal
    ? { ok: false, hash, diagnostics }
    : { ok: true, rules, verify, hash, diagnostics }
}

/**
 * Plan → ChainDoc（仅当前向导支持的单规则形态）。计划库恢复候选、修订入口共用。
 * 多执行节点计划明确拒绝：向导一次只审一条规则，不能假装恢复了全部。
 */
export function chainDocFromPlan(plan: OrchestrationPlan): { ok: true; doc: { sources: Record<string, never>; agents: Record<string, never>; rules: [AutoloopRuleDef]; verify?: SuperVerifyConfig } } | { ok: false; error: string } {
  const fatal = validatePlanGraph(plan).filter((d) => d.severity === 'error')
  if (fatal.length) return { ok: false, error: fatal[0].message }
  const agents = (plan.graph?.nodes || []).filter((n) => n.kind === 'agent')
  if (agents.length !== 1) return { ok: false, error: `当前向导只支持单条规则，计划里有 ${agents.length} 个执行节点` }
  const rule = ruleOfNode(agents[0])
  if (!rule) return { ok: false, error: '执行节点缺少规则定义' }
  const evaluator = (plan.graph.nodes || []).find((n) => n.kind === 'evaluator')
  const rawVerify = evaluator ? (evaluator.params as Record<string, unknown>)?.verify : undefined
  return {
    ok: true,
    doc: {
      sources: {},
      agents: {},
      rules: [rule] as [AutoloopRuleDef],
      ...(obj(rawVerify) ? { verify: rawVerify as unknown as SuperVerifyConfig } : {})
    }
  }
}

/** 多规则 Bundle → Plan Graph：每条规则一条 trigger→agent(→evaluator)→output 支路。
 *  记录的是"同一批提交的独立回路"，不伪造跨规则 DAG；跨规则依赖由规则自身的 emits 表达。 */
export function planFromRuleBundle(
  doc: { rules: AutoloopRuleDef[]; verify?: SuperVerifyConfig },
  opts: PlanFromChainOptions = {}
): OrchestrationPlan {
  const rules = Array.isArray(doc.rules) ? doc.rules : []
  const now = opts.now ?? Date.now()
  const first = rules[0]
  const slug = planSlug(first?.name || 'bundle')
  const idBase = slug === 'bundle' || slug === 'plan'
    ? `bundle-${fnv1a(rules.map((r) => r?.name || '').join('|')).slice(0, 6)}`
    : slug
  const nodes: PlanNode[] = []
  const edges: PlanEdge[] = []
  const entry: string[] = []
  const exit: string[] = []
  const verifyOn = !!doc.verify?.enabled
  rules.forEach((rule, i) => {
    const t = `trigger-${i}`, a = `agent-${i}`, v = `evaluator-${i}`, o = `output-${i}`
    nodes.push({ id: t, label: `触发：${rule?.name || `规则 ${i + 1}`}`, kind: 'trigger', params: { rule: rule?.name || '', when: obj(rule?.when) ? rule.when : {} } })
    nodes.push({ id: a, label: `执行：${rule?.to || '未指定 Agent'}`, kind: 'agent', executor: rule?.to ? { runtimeId: 'autoloop', agentId: rule.to } : undefined, params: { rule } })
    edges.push({ id: `e-${t}-${a}`, from: t, to: a })
    let last = a
    if (verifyOn) {
      nodes.push({ id: v, label: '验收：岛侧验证门', kind: 'evaluator', params: { verify: doc.verify } })
      edges.push({ id: `e-${a}-${v}`, from: a, to: v })
      last = v
    }
    nodes.push({ id: o, label: `产出：${rule?.name || i + 1}`, kind: 'output', params: {} })
    edges.push({ id: `e-${last}-${o}`, from: last, to: o })
    entry.push(t)
    exit.push(o)
  })
  return {
    schemaVersion: 1 as typeof PLAN_SCHEMA_VERSION,
    id: opts.planId || `compat-${idBase}`,
    revision: opts.revision ?? 1,
    title: opts.title || (rules.length > 1 ? `${rules.length} 条规则` : (first?.name || '未命名计划')),
    intent: {
      goal: opts.goal?.trim() || first?.prompt?.trim() || first?.name || '',
      constraints: [],
      exclusions: [],
      successCriteria: []
    },
    graph: { nodes, edges, entry, exit },
    policy: { ...DEFAULT_POLICY },
    evaluation: evaluationOf(doc.verify),
    provenance: { createdBy: 'chain-compat', createdAt: now, source: opts.source || first?.name }
  }
}

export interface PlanDiffSummary {
  added: string[]
  removed: string[]
  ruleChanged: string[]
  policyChanged: string[]
}

/** 两个计划版本的结构差异（UI 审阅用）：节点增删、同名规则内容变化、策略/验收变化。 */
export function diffPlans(prev: OrchestrationPlan, next: OrchestrationPlan): PlanDiffSummary {
  const prevNodes = new Map((prev.graph?.nodes || []).map((n) => [n.id, n]))
  const nextNodes = new Map((next.graph?.nodes || []).map((n) => [n.id, n]))
  const label = (n?: PlanNode): string => n?.label || n?.id || ''
  const added = [...nextNodes.keys()].filter((id) => !prevNodes.has(id)).map((id) => label(nextNodes.get(id)))
  const removed = [...prevNodes.keys()].filter((id) => !nextNodes.has(id)).map((id) => label(prevNodes.get(id)))
  const ruleMap = (plan: OrchestrationPlan): Map<string, string> => {
    const m = new Map<string, string>()
    for (const n of plan.graph?.nodes || []) {
      if (n.kind !== 'agent') continue
      const rule = ruleOfNode(n)
      if (rule?.name) m.set(rule.name, stableStringify(rule))
    }
    return m
  }
  const prevRules = ruleMap(prev), nextRules = ruleMap(next)
  const ruleChanged = [...nextRules.keys()].filter((name) => prevRules.has(name) && prevRules.get(name) !== nextRules.get(name))
  const policyChanged: string[] = []
  if (stableStringify(prev.policy) !== stableStringify(next.policy)) policyChanged.push('执行策略')
  if (stableStringify(prev.evaluation) !== stableStringify(next.evaluation)) policyChanged.push('验收条件')
  return { added, removed, ruleChanged, policyChanged }
}

/** Plan → 多规则 Bundle（计划库恢复用）：提取全部 agent 节点规则与共用验证门。
 *  单执行节点也返回 1 条；没有执行节点/规则缺失时报错。 */
export function chainBundleFromPlan(plan: OrchestrationPlan): { ok: true; rules: AutoloopRuleDef[]; verify?: SuperVerifyConfig } | { ok: false; error: string } {
  const fatal = validatePlanGraph(plan).filter((d) => d.severity === 'error')
  if (fatal.length) return { ok: false, error: fatal[0].message }
  const rules: AutoloopRuleDef[] = []
  for (const n of plan.graph?.nodes || []) {
    if (n.kind !== 'agent') continue
    const rule = ruleOfNode(n)
    if (!rule) return { ok: false, error: `执行节点「${n.label || n.id}」缺少规则定义` }
    rules.push(rule)
  }
  if (!rules.length) return { ok: false, error: '计划里没有执行节点' }
  const evaluator = (plan.graph?.nodes || []).find((n) => n.kind === 'evaluator')
  const rawVerify = evaluator ? (evaluator.params as Record<string, unknown>)?.verify : undefined
  return { ok: true, rules, ...(obj(rawVerify) ? { verify: rawVerify as unknown as SuperVerifyConfig } : {}) }
}

/** 集成入口：ChainDoc → Plan → 编译。返回计划与编译结果（AI 摄取/保存前校验共用）。 */
export function chainDocToCompiled(opts: PlanFromChainOptions & { doc: ChainDocLike }): {
  plan: OrchestrationPlan
  compiled: PlanCompileResult
  artifact?: CompiledPlanArtifact
} {
  const plan = planFromChainDoc(opts.doc, opts)
  const compiled = compilePlanToAutoloop(plan)
  const artifact = compiled.ok && compiled.rules
    ? { target: 'autoloop-rules' as const, rules: compiled.rules, verify: compiled.verify, hash: compiled.hash }
    : undefined
  return { plan, compiled, artifact }
}

/** 编译诊断压成一句人话（AI 修复回路/保存错误用） */
export function formatPlanDiagnostics(diagnostics: PlanDiagnostic[], limit = 3): string {
  const bad = diagnostics.filter((d) => d.severity !== 'warning')
  if (!bad.length) return ''
  const first = bad.slice(0, limit).map((d) => d.message)
  return bad.length > limit ? `${first.join('；')}（另有 ${bad.length - limit} 项）` : first.join('；')
}
