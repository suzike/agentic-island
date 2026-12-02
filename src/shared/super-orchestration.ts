// 循环平台 v2：Plan IR（AI 编排控制平面的共享数据形状）。
// 设计边界（docs/specs/loop-platform-v2.md §5）：
// - Plan 是岛侧真相源，rules.json 是编译目标；
// - AI 只能产出 Plan/Proposal，保存/部署/运行必须经过确定性校验和人工闸；
// - 不支持的能力显式诊断（unsupported），不得静默扁平化。
// 本文件只含类型与常量（无运行时依赖），可被 raw-node 测试直接加载。

import type { AutoloopRuleDef, SuperVerifyConfig } from './protocol'

export const PLAN_SCHEMA_VERSION = 1 as const

/** 计划节点的能力类型（与执行器字段解耦：执行器只通过 executor 声明） */
export type PlanNodeKind =
  | 'trigger' | 'context' | 'agent' | 'tool'
  | 'branch' | 'parallel' | 'join' | 'loop'
  | 'subflow' | 'approval' | 'evaluator'
  | 'handoff' | 'emit' | 'output'

export type PlanSeverity = 'error' | 'warning' | 'unsupported' | 'stale'

export interface PlanDiagnostic {
  severity: PlanSeverity
  /** 稳定机器码（测试/UI 分组用），如 graph-cycle / unsupported-node / capability-missing */
  code: string
  message: string
  nodeId?: string
}

export interface PlanIntent {
  /** 用户可读目标（来自自然语言需求） */
  goal: string
  /** 必须遵守的约束（“不要自动改代码”等） */
  constraints: string[]
  /** 明确排除项 */
  exclusions: string[]
  /** 验收标准（人话；确定性检查在 evaluation） */
  successCriteria: string[]
}

/** 边条件：声明式，绝不承载可执行 JS（Inject 面） */
export interface PlanCondition {
  kind: 'always' | 'equals' | 'contains' | 'truthy' | 'exists'
  /** 被判断的产物/字段引用（如 "agent.result"） */
  path?: string
  value?: unknown
}

export interface PlanEdge {
  id: string
  from: string
  to: string
  when?: PlanCondition
  join?: 'all' | 'any' | 'first-success' | 'threshold'
}

export interface PlanExecutorRef {
  providerId?: string
  runtimeId?: string
  agentId?: string
  toolId?: string
}

export interface PlanNode {
  id: string
  label: string
  kind: PlanNodeKind
  executor?: PlanExecutorRef
  /** 节点参数（结构化 JSON；不允许被拼成 shell 命令） */
  params: Record<string, unknown>
  /** 节点级策略只能收紧父策略（compile 时校验） */
  policy?: Partial<PlanExecutionPolicy>
  /** 该节点必须留下的证据类型 */
  evidence?: string[]
}

export interface PlanGraph {
  nodes: PlanNode[]
  edges: PlanEdge[]
  entry: string[]
  exit: string[]
}

export interface PlanBudget {
  tokens?: number
  costUsd?: number
  wallTimeMs?: number
  notifications?: number
}

export interface PlanScopes {
  filesystem?: { path: string; mode: 'read' | 'write' }[]
  repositories?: { path: string; mode: 'read' | 'write' }[]
  networkDomains?: string[]
  tools?: string[]
  externalTargets?: string[]
}

export interface PlanExecutionPolicy {
  trust: 'shadow' | 'suggest' | 'bounded' | 'auto'
  approval: 'always' | 'dangerous' | 'never'
  timeoutMs?: number
  retry?: { max: number; backoffMs: number; retryOn?: string[] }
  replan?: { max: number; on?: string[] }
  budget?: PlanBudget
  scopes?: PlanScopes
  concurrency?: number
  failureMode: 'stop' | 'continue' | 'retry' | 'propose-repair'
}

export type EvaluationCheckKind = 'command' | 'git' | 'artifact' | 'schema' | 'requirement' | 'readback' | 'human'

export interface EvaluationCheck {
  id: string
  kind: EvaluationCheckKind
  /** 检查对象/命令/路径的引用；命令只能来自用户配置或已审阅计划 */
  target?: string
  /** 预期值/阈值（可选） */
  expect?: unknown
  /** 该检查是否阻塞整体通过（默认 true） */
  required?: boolean
}

export interface PlanEvaluationSpec {
  checks: EvaluationCheck[]
  /** 人工最终签收的口径；缺省 required */
  humanAcceptance?: 'required' | 'optional' | 'none'
}

export interface PlanProvenance {
  createdBy: 'ai-composer' | 'chain-compat' | 'user' | 'import'
  createdAt: number
  /** 规划 Agent（claude/codex）与模型（可得时） */
  agent?: string
  model?: string
  /** 来源计划/规则名，便于追溯 */
  source?: string
}

/** 编译产物：当前首批目标是 agent-autoloop 的 rules.json 片段与岛侧验证门配置 */
export interface CompiledPlanArtifact {
  target: 'autoloop-rules'
  rules: AutoloopRuleDef[]
  verify?: SuperVerifyConfig
  /** 编译输入的确定性 hash（同一 plan + compiler 版本 → 同一 hash） */
  hash: string
}

export interface OrchestrationPlan {
  schemaVersion: typeof PLAN_SCHEMA_VERSION
  /** 跨 revision 稳定；[a-z0-9][a-z0-9-]* */
  id: string
  /** 每次内容变化递增；审批绑定 revision */
  revision: number
  title: string
  intent: PlanIntent
  graph: PlanGraph
  policy: PlanExecutionPolicy
  evaluation: PlanEvaluationSpec
  provenance: PlanProvenance
  /** 编译后才出现；保存前可为空 */
  compiledArtifacts?: CompiledPlanArtifact[]
}

/** 计划版本状态：候选（AI 已生成）/ 已保存（进入 rules.json）/ 已部署（本批规则已落盘并绑定）/ 已放弃 */
export type PlanRevisionState = 'candidate' | 'saved' | 'discarded' | 'deployed'

/** 计划列表摘要（Plan Store / UI 列表用） */
export interface PlanSummary {
  planId: string
  title: string
  latestRevision: number
  latestHash: string
  createdAt: number
  updatedAt: number
  revisions: { revision: number; hash: string; at: number; title: string; state?: PlanRevisionState; deployedAt?: number; ruleNames?: string[] }[]
}

/** 编译/校验的统一结果 */
export interface PlanCompileResult {
  ok: boolean
  /** 仅在 ok 时给出 */
  rules?: AutoloopRuleDef[]
  verify?: SuperVerifyConfig
  hash: string
  diagnostics: PlanDiagnostic[]
}
