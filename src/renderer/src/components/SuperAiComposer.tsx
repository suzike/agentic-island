// AI 编排面板（循环链路的自然语言入口）：规划基座 = **本机 Agent CLI**（Claude Code / Codex 无头模式，
// 裸 llmComplete 规划路径已退役）。输入态（选规划 Agent）→ 澄清闸门（本地启发式，零模型调用）→
// superAiPlan：装配任务书（requirement/contextJson/specMd 三文件）→ Agent 无头分析 → 读回 plan.json
// → extractPlanReply 校验（失败或 plan 缺失 → superAiRepair 带 feedback.md 修复，最多 2 轮）
// → 候选态（rationale + 人可读摘要 + 修订 diff + 触发重叠预警）→「在向导中打开」灌入既有五步向导审查保存
// （新建链**不提供绕过审查的保存路径**）；修订态同走 Agent 路径：当前规则 JSON + 问题描述组装成需求，
// 保存按 buildChain 的 replaceRule 语义原位替换（保存回调由 Studio 提供）。保存成功后可自动试跑一轮
// （**真实执行、消耗资源**；默认开、保存前可勾掉），随后轮询快照（5s × 72 次，超时 360s）等该规则
// 最新轮终态 → 结论卡 + 一次性场景提示（watch→陪伴心跳路径 / schedule→cron 人话预览）；失败/超时可
// 「AI 诊断」（同走 Agent 通道：diagnosis-request.md + evidence.json 进工作区，读回 plan.json 过
// extractDiagnose；**失败不回退 LLM**）→诊断+建议卡→一键预填修订态。
// 多轮迭代记忆：本面板会话维护 turns（需求/候选说明/问题），修复回路与崩溃重试随 extraFiles 把
// history.md（≤4KB 摘要）写进工作区，Agent 看得到完整迭代脉络。Agent 中途崩（run 相失败）→ 工作区
// 保留，错误卡「重试」复用同一工作区走修复回路，不重新装配。
// 候选持久化与真实进度（再增强）：候选态产生时把 plan.json 原文随会话历史存档（≤64KB 截断保护），
// 「继续优化/重新打开」凭存档直接恢复候选态（不依赖岛重启前的组件状态）；规划期间 1s 轮询工作区
// 文件名（super-ai-plan-progress，只报名单、绝不读内容），Agent 开始写文件 → 阶段指示从
// 「Agent 分析中」切「生成编排中」。
// 视觉对齐 v21（PromptsTab 色彩身份做法）：面板头部 promptHero 色带、输入 inset 井+聚焦描边、
// 候选摘要 surface.group()+左缘 3px promptMark 色条、规划阶段指示（纯文字+opacity 过渡）。
// LLM 配置懒读持久化状态（只供澄清问题打磨；规划与诊断都不再依赖 llmReady）。
// logic 层新能力（澄清/诊断/重叠预警）一律「能力探测」式调用：函数缺失/抛错/返回畸形时回退
// 本组件内置的降级路径，绝不硬耦合（aiOrchestrator 由独立代理并行升级，微小签名出入由集成轮对齐）。
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { AiPlanPreviewResult, AiPlanResult, AiPlanSession, AiPlanSessionStatus, AutoloopRuleDef, AutoloopRules, LlmRequestConfig, SuperAgentRuntime, SuperHistoryItem, SuperVerifyConfig, SuperVerifyResult } from '../../../shared/protocol'
import { island } from '../bridge'
import {
  buildClarifyUser, buildDiagnoseUser, buildHistoryMd, clarifyQuestions, detectScenario, diffChain,
  extractBundleReply, extractClarify, extractDiagnose, extractPlanReply, needsClarification, orchestrationContext,
  planSystemFor, planSystemForBundle, triggerOverlap, withDefaultVerify
} from '../logic/aiOrchestrator'
import type { ChainDiffRow, OrchestratorTurn, PackTemplateInfo, PlanScenario } from '../logic/aiOrchestrator'
import { bundleActivationHint, messageOf, prettyChain, triggerOf } from '../logic/chainComposer'
import type { ChainBundleDoc, ChainDoc, ChainSeed } from '../logic/chainComposer'
import { chainBundleFromPlan, chainDocFromPlan, diffPlans, planFlowOrder, planFromChainDoc, planFromRuleBundle, stableStringify } from '../../../shared/plan-compiler'
import type { OrchestrationPlan, PlanSummary } from '../../../shared/super-orchestration'
import { Button, Card, Chip, Input, Switch } from '../ui/components'
import { SuperPlanWorkbench } from './SuperPlanWorkbench'
import { SuperPlanTranscript } from './SuperPlanTranscript'
import { SuperPlanSimulation } from './SuperPlanSimulation'
import { SuperPlanRisk } from './SuperPlanRisk'
import { SuperPlanBundleReview } from './SuperPlanBundleReview'
import { SuperPlanGraph } from './SuperPlanGraph'
import { SuperCandidateVerify } from './SuperCandidateVerify'
import { Ico } from '../ui/icons'
import { accent, accentText, fill, FS, gradient, hairline, ink, paneRecessed, promptHero, promptMark, R, sem, semBg, SP, surface, text } from '../ui/tokens'

const PROVIDER = 'autoloop'
const POLL_MS = 5000
const POLL_TIMEOUT_MS = 360000
// 修复轮预算：与主进程规划基座的反馈回路共用语义（工作区 feedback.md → Agent 修订 → 重读 plan.json）
const MAX_REPAIRS = 2
const fmtElapsed = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

// ===== 规划 Agent（本机 CLI）：默认 claude；选择只在组件态，不持久化 =====
type PlanAgent = 'claude' | 'codex'
const AGENT_LABEL: Record<PlanAgent, string> = { claude: 'Claude Code', codex: 'Codex' }

// super-ai-repair 的扩展调用面：可选第 6 参 extraFiles（附加文件白名单装配在主进程侧，preload 已透传；
// protocol 契约未扩——多出的可选参数对既有 5 参调用完全兼容，渲染层经本签名窄化调用）
type SuperAiRepairEx = (workspaceDir: string, feedbackMd: string, agent: PlanAgent, cliPath?: string, timeoutMs?: number, extraFiles?: Record<string, string>) => Promise<AiPlanResult>
const superAiRepairEx = island.superAiRepair as unknown as SuperAiRepairEx

const EXAMPLES = [
  '每晚 22 点检查这个仓库当天的提交，整理成三句话摘要发给我；发现问题先汇报，不要自行修改。',
  '收到仿真失败事件（sim.*）时自动分诊：读日志定位原因，结论整理成卡片发给我，不要改文件。'
]

// ===== AI 面板色彩身份（v21 提示词库做法：固定标记色 → hero 带底色 / 左缘色条；无标记回退强调色） =====
const AI_MARK = 'purple'
const aiMark = (): string => promptMark(AI_MARK) ?? accent()

// ===== 规划阶段指示（纯文字 + opacity 过渡；禁 transform 外动画红线照旧） =====
// 进度态映射：装配任务书（三文件落工作区）→ Agent 分析中（无头运行）→ 生成编排中（工作区出现新文件名，
// Agent 开始写 plan.json 的真实信号）→ 校验候选（extractPlanReply）→ 修复轮 N（feedback.md 驳回修订）。
// 阶段由规划流程显式推进（Agent 回合时长不可预估，不按时间猜）；「生成编排中」由 super-ai-plan-progress
// 的文件名轮询触发（只报名单、绝不读内容——隐私+性能边界）。
const PLAN_STAGES = ['装配任务书', 'Agent 分析中', '生成编排中', '校验候选', '修复轮']

// ===== 澄清契约镜像（独立声明，不 import logic 层类型；默认问题文案与 logic 层同源镜像，畸形回退用） =====
type ClarifyKey = 'trigger' | 'cwd' | 'target'
interface ClarifyQuestion { key: ClarifyKey; question: string; options: string[] }
interface DiagnoseInfo { diagnosis: string; suggestion: string; reviseHint?: string }
interface OverlapRow { rule: string; detail: string }

const CLARIFY_KEYS: ClarifyKey[] = ['trigger', 'cwd', 'target']
const CLARIFY_LABELS: Record<ClarifyKey, string> = { trigger: '触发方式', cwd: '执行目录', target: '执行内容' }
const DEFAULT_ASKS: Record<ClarifyKey, { question: string; options: string[] }> = {
  trigger: { question: '这条链路什么时候触发？', options: ['每天早上 9 点', '每小时', '事件触发'] },
  cwd: { question: '任务在哪个目录下执行？', options: ['~/（主目录）', '当前项目根目录', '自定义绝对路径'] },
  target: { question: '具体要执行什么内容？', options: ['跑一遍项目测试并汇总失败', '检查仓库改动并写简报', '盯日志里的报错并分诊'] }
}

// 能力探测式调用：逻辑层函数缺失/抛错/返回畸形 → 本地默认问题兜底，永不阻塞规划主流程。
const normalizeQuestions = (raw: unknown): ClarifyQuestion[] => {
  if (!Array.isArray(raw)) return []
  const out: ClarifyQuestion[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const o = item as Record<string, unknown>
    if (typeof o.key !== 'string' || !CLARIFY_KEYS.includes(o.key as ClarifyKey)) continue
    const key = o.key as ClarifyKey
    if (out.some(q => q.key === key)) continue
    const fallback = DEFAULT_ASKS[key]
    const question = typeof o.question === 'string' && o.question.trim() ? o.question.trim() : fallback.question
    const options = Array.isArray(o.options)
      ? o.options.filter((x): x is string => typeof x === 'string' && !!x.trim()).map(x => x.trim()).slice(0, 3)
      : []
    out.push({ key, question, options: options.length ? options : [...fallback.options] })
  }
  return out
}

/** 只替换已澄清问题的文案与建议（按 key 合并，用户已输入的答案由组件层按 key 保留）。 */
const mergeQuestions = (prev: ClarifyQuestion[], polished: ClarifyQuestion[]): ClarifyQuestion[] =>
  prev.map(q => {
    const p = polished.find(x => x.key === q.key)
    return p ? { key: q.key, question: p.question || q.question, options: p.options.length ? p.options : q.options } : q
  })

/** 触发重叠行归一化：同时接受 {rule,pattern,type,source}（现实现）与 {ruleA,ruleB,type}（契约形状）。 */
const normalizeOverlap = (h: unknown): OverlapRow | null => {
  if (!h || typeof h !== 'object' || Array.isArray(h)) return null
  const o = h as Record<string, unknown>
  const str = (v: unknown): string => (typeof v === 'string' && v.trim() ? v.trim() : '')
  const rule = str(o.ruleA) || str(o.rule)
  const ruleB = str(o.ruleB)
  const pattern = str(o.pattern)
  const type = str(o.type)
  const detail = pattern && type && pattern !== type ? `${type}（撞上 ${pattern}）` : type || pattern || ruleB
  if (!rule || !detail) return null
  return { rule, detail }
}

// 澄清的系统提示（本地小提示词；输出协议写在 buildClarifyUser 消息里，由 logic 层契约给定）
// 诊断不再走 LLM 通道（切到规划 Agent 的 super-ai-repair + extraFiles，失败不回退），故无 DIAGNOSE_SYSTEM。
const CLARIFY_SYSTEM = '你是循环链路编排助手：在动手编排前，把信息不全的诉求向用户澄清。严格按用户消息里的输出协议回复。'

// ===== spec.md 契约文本：场景感知系统提示（planSystemFor = PLAN_SYSTEM + 场景适配段）+ 无头工作区的输出方式 =====
// 主进程把它原样写进工作区 spec.md；Agent 按它产出 plan.json，渲染层再用 extractPlanReply 校验读回。
const buildSpecMd = (requirement: string, bundle = false): string => [
  bundle ? planSystemForBundle(requirement) : planSystemFor(requirement),
  '',
  '## 工作区输出方式（无头模式；覆盖上面「只输出一个 ```json 代码块」的对话协议）',
  '',
  '- 把最终候选编排写入工作区根目录的 plan.json：UTF-8 原始 JSON 文本——不要 Markdown 围栏、不要代码块标记、不要任何额外说明文字。',
  bundle
    ? '- plan.json 顶层字段：rationale（≤80字，说明为什么拆成这几条）、rules（1-5 条）、verify（可省略，整批共用）。不要出现 sources/agents（只引用已有资源）。'
    : '- plan.json 顶层字段：rationale（≤80字，说明触发方式/Agent/验证的设计取舍）、sources、agents、rules、verify（verify 可省略，缺省时岛侧按「仅 git 证据」容错处理）。',
  bundle
    ? '- 岛侧校验：rules 是 1-5 条数组、每条字段与单链路一致、rule.name 唯一、to 必须是已有 Agent id、when.source 必须是已有来源 id；绝不发明字段。'
    : '- 上面「逐字段约束」就是岛侧校验规则（readChainJson 同款形状）：rules 恰一条、已有资源只写引用 id、绝不发明字段。',
  '- 若工作区存在 feedback.md：那是上一版被驳回的修改意见，先读它，修订后整体重写 plan.json。',
  '- 若工作区存在 history.md：那是本次会话的迭代脉络摘要（每轮需求 / 候选说明 / 用户问题），修订时按它延续上下文，不要推翻已确认的方向。'
].join('\n')

// ===== 修复回路的 feedback.md：校验错误原文 + 上下文重申（ Agent 按它修订后重写 plan.json） =====
const buildAgentFeedback = (error: string, contextJson: string): string => [
  '# 驳回：上一版 plan.json 未通过岛侧链路校验',
  '',
  '## 校验错误（原文，必须解决）',
  '',
  error,
  '',
  '## 修复要求',
  '',
  '- 只修校验错误指出的问题，其余字段一律不动；修订后**整体重写**工作区根目录的 plan.json（UTF-8 原始 JSON 文本，不要 Markdown 围栏、不要额外说明）。',
  '- 形状契约以 spec.md 为准（顶层 rationale/sources/agents/rules/verify；rules 恰一条）。',
  '',
  '## 上下文重申（岛侧现状：已有 sources/agents 一律只写引用 id，绝不重复登记；rules[].when 为已有规则的触发原文，新触发不要与之重复或前缀重叠）',
  '',
  '```json',
  contextJson,
  '```'
].join('\n')

// ===== 崩溃重试的 feedback.md：Agent 上一回合中途失败，任务书仍在工作区，从头重产出 plan.json =====
const buildAgentRetryFeedback = (): string => [
  '# 重试：上一回合没有产出可用的 plan.json',
  '',
  '上一回合的 Agent 进程中途失败或超时，工作区里可能没有 plan.json、或残留不完整/损坏的内容。',
  '- 忽略旧残留，从头按 spec.md 的契约重新完成规划，整体重写工作区根目录的 plan.json（UTF-8 原始 JSON 文本，不要围栏）。',
  '- 若存在 history.md，按它延续本会话已确认的方向，不要推翻用户已经认可的取舍。'
].join('\n')

// ===== 诊断任务的 feedback.md：不是修复回路——产出诊断 JSON 写入 plan.json（形状以 diagnosis-request.md 为准） =====
const buildDiagnoseFeedback = (): string => [
  '# 诊断任务（不是修复回路）',
  '',
  '- 本次不是编排修订：忽略旧 plan.json 里的编排内容，也不要按 spec.md 的编排契约输出。',
  '- 读工作区的 diagnosis-request.md（诊断请求 + 输出协议）与 evidence.json（本轮运行证据，若存在）。',
  '- 按 diagnosis-request.md 末尾的输出协议生成诊断 JSON，整体写入工作区根目录 plan.json（UTF-8 原始 JSON 文本，不要围栏、不要额外说明）。'
].join('\n')

// ===== 后置场景提示（保存成功后一次性，一行淡提示）：watch→陪伴心跳路径；schedule→cron 人话预览 =====
const scenarioTip = (scenario: PlanScenario): string => {
  if (scenario === 'watch') return '监控类链路：可在 循环分区 › 规则行 ›「陪伴设置」配置产物心跳（watchFiles），跑偏时岛会提示。'
  if (scenario === 'schedule') return '定时类链路：可在循环分区规则行看 cron 人话预览，确认触发时刻符合预期。'
  return ''
}

// ===== 规划 Agent 缺失检测：指引卡的触发条件 =====
// 两条来源：① spawn ENOENT（「未找到 claude，请安装或改用另一个 Agent」）；
// ② Windows 上 npm 垫片经 cmd.exe 拉起，CLI 不存在时是 cmd 的「非零退出（code 1）」——错误原文里恒有
//    ASCII 引号命令名 `'claude'`（cmd 回显），后半句随系统语言本地化且 GBK 读回是乱码，不能只认中文/英文原文。
const agentMissingIn = (error: string, agent: PlanAgent): boolean => {
  if (!error) return false
  if (error.includes(`未找到 ${agent}`)) return true
  return error.includes(`'${agent}'`) && /非零退出|exit code|not recognized|不是内部或外部命令/.test(error)
}

export interface AiReplaceResult { ok: boolean; rules?: AutoloopRules; ruleName?: string; warn?: string; error?: string }
export interface AiBundleResult { ok: boolean; rules?: AutoloopRules; ruleNames?: string[]; warn?: string; error?: string }
export interface AiRollbackResult { ok: boolean; error?: string; warn?: string }

export interface SuperAiComposerProps {
  base: AutoloopRules
  packTemplates: PackTemplateInfo[]
  /** Domain Pack v2 任务种子（只预填输入，不进规划上下文以外的东西） */
  planSeeds?: { label: string; requirement: string }[]
  llmReady: boolean
  demo?: boolean
  /** 全岛入口预填需求（终端「转 AI 编排」等）：初始 requirement，用户仍可改写后再编排 */
  initialRequirement?: string
  /** 诊断 → 修订：打开时直接进入该规则的修订态，问题描述预填诊断建议 */
  initialReviseRule?: string
  initialProblem?: string
  onClose: () => void
  /** AI 流保存成功（向导保存命中候选 / 修订原位替换）后面板调用；Studio 据此刷新草稿与外层快照 */
  onSaved: (rules: AutoloopRules) => void
  /** 候选交给既有五步向导审查保存；aiRuleName 供 Studio 判断「保存来自 AI 流」 */
  openChain: (seed: ChainSeed, aiRuleName?: string) => void
  /** 交给向导前的闸（表单脏/忙时给理由），返回 null 才放行 */
  chainGate?: () => string | null
  /** 修订态原位替换保存（Studio：读最新盘上规则 → buildChain replaceRule → 官方 check 保存 → 验证门跟随） */
  saveReplace: (doc: ChainDoc, replaceRule: string) => Promise<AiReplaceResult>
  /** 多规则 Bundle 原子合并保存（Studio：读最新 → buildBundle → 官方 check → 写盘 + 逐条验证门） */
  saveBundle?: (bundle: ChainBundleDoc) => Promise<AiBundleResult>
  /** 回滚到某个已部署计划版本：只替换仍绑定到该计划的规则，官方 check 后原子写盘 */
  rollbackPlan?: (planId: string, revision: number) => Promise<AiRollbackResult>
  /** Studio 注册回调：向导保存命中 AI 候选时通知面板（触发自动试跑 / 已保存态） */
  bindNotify?: (notify: (rules: AutoloopRules, ruleName: string) => void) => void
  /** R8-6 结论卡「在终端查看」：把该轮次输出摘要送进终端分区的只读视图（App 切分区；不执行任何内容） */
  onOpenTerminalRun?: (title: string, text: string) => void
}

type PanelState = 'input' | 'planning' | 'clarify' | 'candidate' | 'await' | 'watch' | 'done'

interface Candidate {
  doc: ChainDoc
  /** 多规则候选：存在时走 Bundle 合并保存，doc 只是第一条规则的兼容视图 */
  bundle?: ChainBundleDoc
  rationale: string
  revise: boolean
  replaceRule: string
  repairs: number
  note?: string
  /** Plan Store 记录（候选生成即记一版）：planId 稳定、revision 由主进程分配、hash 为内容指纹 */
  planId?: string
  planRevision?: number
  planHash?: string
  /** Plan IR 原文：候选卡的结构化预览（节点流 + 策略 + 验收项） */
  plan?: OrchestrationPlan
  /** 与同 planId 上一版的结构差异（仅 revision>1 时可得） */
  planDiff?: { added: string[]; removed: string[]; ruleChanged: string[]; policyChanged: string[] }
}
interface RunResult { rule: string; item?: SuperHistoryItem; timeout?: boolean; runError?: string; warn?: string; tip?: string }
interface ClarifySession { questions: ClarifyQuestion[]; answers: Record<string, string>; polished: boolean }
interface DiagSession { rule: string; loading: boolean; info?: DiagnoseInfo; error?: string }

const stack: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: SP.sm, minWidth: 0 }
const row: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 }
const column: React.CSSProperties = { ...stack, width: '100%', maxWidth: 720, margin: '0 auto', padding: `${SP.md}px ${SP.md}px ${SP.xl}px`, boxSizing: 'border-box' }
const control: React.CSSProperties = { ...surface.inset(), color: ink(1), fontFamily: 'inherit', fontSize: FS.body, padding: '6px 9px', width: '100%', minWidth: 0, boxSizing: 'border-box', outline: 'none', border: 0 }
const code: React.CSSProperties = { ...text.mono(), whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: 0, lineHeight: 1.55 }

/** hero 带 / 卡片头的小胶囊（PromptsTab heroPill 同款：fill(3) 中性底 + 二级墨色） */
const metaPill: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 4, maxWidth: 170, flexShrink: 0,
  background: fill(3), borderRadius: R.pill, padding: '2px 8px',
  overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis',
  color: ink(2), fontSize: FS.tiny, fontWeight: 600, letterSpacing: '-0.002em', fontVariantNumeric: 'tabular-nums'
}

const trunc = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s)

// ===== 会话历史（「最近 AI 编排」折叠区）：状态 pill 与时间戳沿用全岛小胶囊语言 =====
const SESSION_STATUS: Record<AiPlanSessionStatus, { label: string; tone: string }> = {
  running: { label: '进行中', tone: 'run' },
  saved: { label: '已保存', tone: 'calm' },
  discarded: { label: '已放弃', tone: '' },
  failed: { label: '失败', tone: 'danger' }
}

/** 当天给 HH:MM，跨天给 M/D HH:MM（SuperTab 同款口径） */
const timeLabel = (ts: number): string => {
  if (!ts) return ''
  const d = new Date(ts)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return d.toDateString() === new Date().toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`
}

/** 候选链的人类可读摘要：名称/触发/执行方/目录/任务/验证逐行列出（外部数据，纯文本渲染） */
function chainLines(doc: ChainDoc, base: AutoloopRules): string[] {
  const r = doc.rules[0]
  const trigger = !r.when ? '（未配置——保存前需在向导补齐）'
    : triggerOf(r.when) === 'manual' ? '仅手动（保存后由人确认试跑）'
      : triggerOf(r.when) === 'cron' ? `定时 ${r.when.cron || '（未填）'}`
        : `事件 ${r.when.source} · ${(r.when.types || []).join('、')}`
  const agentName = doc.agents[r.to]?.name || base.agents[r.to]?.name || ''
  const task = r.prompt?.trim() ? trunc(r.prompt.trim(), 140) : r.skill?.trim() ? `skill：${r.skill.trim()}` : '（未填——command 插件 Agent 可留空）'
  const lines = [
    `名称：${r.name}`,
    `触发：${trigger}`,
    `执行方：${r.to || '（未选）'}${agentName && agentName !== r.to ? `（${agentName}）` : ''}${doc.agents[r.to] ? ' · 本链新增' : ''}`,
    `目录：${r.cwd || '（未填）'}`,
    `任务：${task}`
  ]
  if (doc.verify) lines.push(`验证门：${doc.verify.enabled ? '启用' : '停用'} · ${doc.verify.commands.length ? `${doc.verify.commands.length} 条命令` : '只取 git 证据'}`)
  else lines.push('验证门：未配置')
  if (Object.keys(doc.sources).length) lines.push(`本链新增来源：${Object.keys(doc.sources).join('、')}`)
  if (r.emits) lines.push(`允许回发：${r.emits.source} · ${(r.emits.types || []).join('、')}`)
  return lines
}

/** 结论卡的大图标 + 标题：⏳ 超时/未试跑，✅ 完成/无事，⚠️ 取消/未取到 */
const outcomeLabel = (h?: SuperHistoryItem, timeout?: boolean, savedOnly?: boolean): { icon: string; title: string; tone: 'calm' | 'warn' | 'wait' } => {
  if (timeout) return { icon: '⏳', title: '360 秒内未等到终态——这一轮可能仍在执行，请到循环分区查看。', tone: 'wait' }
  if (savedOnly) return { icon: '⏳', title: '已保存（这一轮没有自动试跑）', tone: 'wait' }
  if (!h) return { icon: '⚠️', title: '未取到结论。', tone: 'warn' }
  if (h.outcome === 'done') return { icon: '✅', title: '已完成', tone: 'calm' }
  if (h.outcome === 'nothing') return { icon: '✅', title: '无事可做', tone: 'calm' }
  return { icon: '⚠️', title: '已取消', tone: 'warn' }
}

export function SuperAiComposer({ base, packTemplates, planSeeds = [], llmReady, demo = false, initialRequirement, initialReviseRule, initialProblem, onClose, onSaved, openChain, chainGate, saveReplace, saveBundle, rollbackPlan, bindNotify, onOpenTerminalRun }: SuperAiComposerProps): React.JSX.Element {
  const [panel, setPanel] = useState<PanelState>('input')
  const [reviseRule, setReviseRule] = useState<string | null>(initialReviseRule || null)
  /** 多规则拆解模式（默认关）：AI 一次产出 1-5 条独立规则，审阅后原子合并保存 */
  const [bundleMode, setBundleMode] = useState(false)
  const [requirement, setRequirement] = useState(initialReviseRule ? '' : (initialRequirement || ''))
  const [problem, setProblem] = useState(initialProblem || '')
  const [status, setStatus] = useState('')
  const [error, setErrorState] = useState('')
  const [notice, setNotice] = useState('')
  const [cand, setCand] = useState<Candidate | null>(null)
  const [clarify, setClarify] = useState<ClarifySession | null>(null)
  const [diag, setDiag] = useState<DiagSession | null>(null)
  const [autoRun, setAutoRun] = useState(!demo)
  const [saving, setSaving] = useState(false)
  const [saveArmed, setSaveArmed] = useState(false)
  const [bundleArmed, setBundleArmed] = useState(false)
  /** 回滚两步确认：'planId:revision' */
  const [rollbackArmed, setRollbackArmed] = useState<string | null>(null)
  const [copyHint, setCopyHint] = useState('')
  const [watch, setWatch] = useState<{ rule: string; startedAt: number; note: string } | null>(null)
  const [result, setResult] = useState<RunResult | null>(null)
  const [evidence, setEvidence] = useState<{ loading: boolean; data?: SuperVerifyResult; error?: string } | null>(null)
  const [taFocus, setTaFocus] = useState(false)
  const [stage, setStage] = useState(0)
  const [retryFn, setRetryFn] = useState<(() => void) | null>(null)
  // Agent Runtime Catalog：本机 CLI 可用性（65s 缓存；只影响提示，不阻塞用户继续操作）
  const [runtimes, setRuntimes] = useState<SuperAgentRuntime[]>([])
  useEffect(() => {
    let alive = true
    island.superAgentRuntimes().then((r) => { if (alive && r.ok && r.runtimes) setRuntimes(r.runtimes) }).catch(() => { /* 探测失败不阻塞 */ })
    return () => { alive = false }
  }, [])

  // 规划 Agent 选择（组件态，不持久化；ref 供异步流程读到最新值，切换指引卡立即生效）
  const [agent, setAgent] = useState<PlanAgent>('claude')
  const agentRef = useRef<PlanAgent>('claude')
  agentRef.current = agent
  const [repairRound, setRepairRound] = useState(0)
  // ===== 多轮迭代记忆：本面板会话的 turns（需求 / 每轮候选 rationale / 用户问题）；修复回路随 extraFiles 落 history.md =====
  const [turns, setTurns] = useState<OrchestratorTurn[]>([])
  const turnsRef = useRef<OrchestratorTurn[]>([])
  const pushTurn = (t: OrchestratorTurn): void => {
    turnsRef.current = [...turnsRef.current, t]
    setTurns(turnsRef.current)
  }
  const resetTurns = (): void => {
    turnsRef.current = []
    setTurns([])
  }
  // 规划工作区与最近一次规划诉求：诊断（Agent 通道）与崩溃重试都要回到同一工作区
  const wsRef = useRef('')
  const lastReqRef = useRef('')
  // ===== 会话历史（「最近 AI 编排」折叠区）：规划开始即记一条，终态（保存/放弃/失败）回写 =====
  const [recentPlans, setRecentPlans] = useState<AiPlanSession[]>([])
  /** 计划库（Plan Store）：候选生成时已按 revision 落盘，这里展示最近更新的计划并支持恢复审阅 */
  const [planLibrary, setPlanLibrary] = useState<PlanSummary[]>([])
  /** 展开某计划的版本历史（点版本数切换；一次只展开一个，避免面板过长） */
  const [expandedPlan, setExpandedPlan] = useState<string | null>(null)
  const activeSessionRef = useRef<string | null>(null)
  const loadRecent = (): void => {
    island.superAiPlanHistory('list').then((r) => {
      if (r.ok && r.sessions) setRecentPlans(r.sessions.slice(0, 5))
    }).catch(() => { /* 历史读不到就不展示，绝不阻塞规划 */ })
  }
  const loadPlanLibrary = (): void => {
    island.superPlanList().then((r) => {
      if (r.ok && r.plans) setPlanLibrary(r.plans.slice(0, 5))
    }).catch(() => { /* 计划库读不到就不展示 */ })
  }
  /** 终态回写（fire-and-forget）：历史记录失败不影响任何主流程；置空 ref 防重复结算。 */
  const settleSession = (status: 'saved' | 'discarded' | 'failed', extra?: { ruleName?: string; rationale?: string }): void => {
    const id = activeSessionRef.current
    activeSessionRef.current = null
    if (!id) return
    void island.superAiPlanHistory('update', { id, status, ...(extra?.ruleName ? { ruleName: extra.ruleName } : {}), ...(extra?.rationale ? { rationale: extra.rationale } : {}) }).catch(() => {})
  }

  const aliveRef = useRef(true)
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const autoRunRef = useRef(autoRun)
  autoRunRef.current = autoRun
  const runStartRef = useRef(0)
  const handleSavedRef = useRef<(rules: AutoloopRules, ruleName: string) => void>(() => {})

  /** 错误卡 + 重试：瞬态错误（Agent 超时/拉起失败等）重放同一条动作路径。
   * retry 是函数值——直接 setRetryFn(retry) 会被 React 当成 lazy updater 在每次提交时调用（重放风暴），
   * 必须包一层真正的 updater 把它作为「值」存进去。 */
  const setError = (msg: string, retry?: () => void): void => {
    setErrorState(msg)
    setRetryFn(retry ? () => retry : null)
  }

  // LLM 配置懒读持久化状态（问答供应商；llmReady 闸来自 App 经 Studio 传入）
  const [cfg, setCfg] = useState<LlmRequestConfig | null>(null)
  const cfgRef = useRef<LlmRequestConfig | null>(null)
  cfgRef.current = cfg
  useEffect(() => {
    let alive = true
    island.loadState().then((s) => {
      if (!alive) return
      const raw = (s && typeof s.llm === 'object' && s.llm ? s.llm : {}) as Record<string, unknown>
      setCfg({ baseUrl: String(raw.baseUrl || ''), apiKey: String(raw.apiKey || ''), model: String(raw.model || '') })
    }).catch(() => { /* 读不到就保持 null：开始规划时会给出明确错误 */ })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    aliveRef.current = true
    bindNotify?.((rules, ruleName) => { if (aliveRef.current) handleSavedRef.current(rules, ruleName) })
    return () => {
      aliveRef.current = false
      if (pollRef.current) clearTimeout(pollRef.current)
      // 卸载时仍有进行中的会话（如从 Studio 直接关闭整层）：按「放弃」结算，文件里不留挂着的 running
      settleSession('discarded')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 输入态（含从候选/结论卡回到输入态）刷新「最近 AI 编排」与计划库——会话刚结算完 / 候选刚记版，列表要跟上
  useEffect(() => {
    if (panel === 'input') { loadRecent(); loadPlanLibrary() }
  }, [panel])

  // ===== 真实进度信号：规划期间 1s 轮询工作区文件名（super-ai-plan-progress 只报名单，绝不读内容）。
  // 首个非空名单记为基线（装配三文件）；此后出现新文件名 = Agent 开始写文件（如 plan.json），
  // 阶段从「Agent 分析中」推进到「生成编排中」。只在 planning 态存活；读不到/异常一律静默停在原阶段。
  const planProgressRef = useRef<{ baseline: string[]; advanced: boolean }>({ baseline: [], advanced: false })
  const [planPreview, setPlanPreview] = useState<AiPlanPreviewResult | null>(null)
  const [planningElapsed, setPlanningElapsed] = useState(0)
  const [cancelling, setCancelling] = useState(false)
  const [repairReason, setRepairReason] = useState('')
  useEffect(() => {
    if (panel !== 'planning') { setCancelling(false); return }
    planProgressRef.current = { baseline: [], advanced: false }
    setPlanPreview(null)
    setCancelling(false)
    setRepairReason('')
    const startedAt = Date.now()
    setPlanningElapsed(0)
    let stopped = false
    let timer: ReturnType<typeof setInterval> | null = null
    const tick = (): void => {
      setPlanningElapsed(Date.now() - startedAt)
      island.superAiPlanProgress().then((r) => {
        if (stopped || !aliveRef.current) return
        if (!r.ok || !Array.isArray(r.files)) return
        const cur = planProgressRef.current
        if (!cur.baseline.length) { cur.baseline = r.files; return } // 空名单（工作区未建好）不记基线
        if (cur.advanced || !r.files.length) return
        if (r.files.some((f) => !cur.baseline.includes(f))) {
          cur.advanced = true
          if (timer) clearInterval(timer)
          setStage((s) => (s === 1 ? 2 : s)) // 只在「Agent 分析中」推进；校验/修复轮态不回跳
        }
      }).catch(() => { /* 进度读不到就停在「Agent 分析中」，绝不影响规划主流程 */ })
      // 实时产出预览：文件时间线 + plan.json 只读原文（只读这一个产出，不碰其它文件内容）
      island.superAiPlanPreview().then((r) => {
        if (stopped || !aliveRef.current) return
        if (r.ok) setPlanPreview(r)
      }).catch(() => { /* 预览失败不影响规划 */ })
    }
    tick()
    timer = setInterval(tick, 1000)
    return () => { stopped = true; if (timer) clearInterval(timer) }
  }, [panel])

  useEffect(() => {
    if (!saveArmed) return
    const t = setTimeout(() => setSaveArmed(false), 3200)
    return () => clearTimeout(t)
  }, [saveArmed])
  useEffect(() => {
    if (!bundleArmed) return
    const t = setTimeout(() => setBundleArmed(false), 3200)
    return () => clearTimeout(t)
  }, [bundleArmed])

  // ===== 澄清问题打磨（可选增强）：本地默认问题先行渲染，LLM 可用则后台把问题润色得更贴合诉求 =====
  const polishClarify = async (local: ClarifyQuestion[], req: string): Promise<void> => {
    const c = cfgRef.current
    if (!c || !llmReady || typeof buildClarifyUser !== 'function' || typeof extractClarify !== 'function') return
    const missing = local.map(q => q.key)
    let user = ''
    try { user = buildClarifyUser(missing, req) } catch { return }
    if (!user) return
    try {
      const r = await island.llmComplete(c, CLARIFY_SYSTEM, user, false)
      if (!r.ok || !r.text?.trim()) return
      const parsed = extractClarify(r.text)
      if (!parsed.ok) return
      const polished = normalizeQuestions(parsed.questions)
      if (!polished.length) return
      if (!aliveRef.current) return
      setClarify(prev => prev ? { ...prev, questions: mergeQuestions(prev.questions, polished), polished: true } : prev)
    } catch { /* 打磨失败：保留本地默认问题 */ }
  }

  // ===== Agent 规划主流程（新建/修订共用）：装配任务书 → superAiPlan → 校验 → superAiRepair 修复（最多 MAX_REPAIRS 轮） =====
  // 多轮记忆：turns 会话摘要随 extraFiles 落 history.md；崩溃重试（run 相失败）复用同一工作区走修复回路。
  const historyFiles = (): Record<string, string> => {
    const md = buildHistoryMd(turnsRef.current)
    return md ? { 'history.md': md } : {}
  }
  const runAgentPlan = async (reqText: string, opts: { revise: boolean; replaceRule?: string; wsDir?: string; isRetry?: boolean }): Promise<void> => {
    const ag = agentRef.current
    setError('')
    setCand(null)
    setDiag(null)
    setRepairRound(0)
    setPanel('planning')
    setStage(0)
    if (!opts.isRetry) {
      pushTurn({ role: 'user', text: reqText }) // 崩溃重试不重复记轮
      // 会话历史：每次规划开始记一条（崩溃重试沿用同一记录）；用户可读诉求用 lastReqRef（非装配后的长任务书）
      const reqDisplay = (lastReqRef.current || reqText).trim().slice(0, 2000)
      if (reqDisplay) {
        void island.superAiPlanHistory('start', { requirement: reqDisplay, agent: ag }).then((r) => {
          // 慢回包防御：若期间已有更新的会话占住槽位（快速连续规划），不覆盖
          if (r.ok && r.session && !activeSessionRef.current) activeSessionRef.current = r.session.id
        }).catch(() => { /* 历史写不进去就少一条记录，规划照常 */ })
      }
    }
    const retry = (): void => { void runAgentPlan(reqText, opts) }
    try {
      const contextJson = orchestrationContext(base, packTemplates)
      const specMd = buildSpecMd(reqText, bundleMode)
      let res: AiPlanResult
      if (opts.wsDir) {
        // 崩溃重试：任务书/上下文/契约都在盘上，直接走修复回路（history.md 随 extraFiles 更新）
        setStage(4)
        setStatus(`复用上次工作区重试：${AGENT_LABEL[ag]} 继续分析…`)
        res = await superAiRepairEx(opts.wsDir, buildAgentRetryFeedback(), ag, undefined, undefined, historyFiles())
      } else {
        // 让「装配任务书」先渲染一帧（装配本身在主进程瞬时完成，大部分时间在 Agent 分析）
        setStatus('装配任务书…')
        await new Promise(r => setTimeout(r, 350))
        if (!aliveRef.current) return
        setStage(1)
        setStatus(`${opts.revise ? '正在生成修订' : '正在规划'}：${AGENT_LABEL[ag]} 分析中…`)
        res = await island.superAiPlan({ requirement: reqText, contextJson, specMd, agent: ag })
      }
      if (res.workspaceDir) wsRef.current = res.workspaceDir
      let planRaw = res.ok ? (res.plan || '') : ''
      let repairs = 0
      while (true) {
        if (!aliveRef.current) return
        const wsDir = res.workspaceDir || ''
        setStage(3)
        setStatus(repairs ? `修复轮 ${repairs} 候选校验中…` : '校验候选…')
        const parsed = planRaw.trim()
          ? (bundleMode ? extractBundleReply(planRaw) : extractPlanReply(planRaw))
          : { ok: false as const, error: res.ok ? '结果里没有 plan 文本' : (res.error || 'Agent 没有产出可校验的 plan.json') }
        if (parsed.ok) {
          // 候选持久化：plan 原文随会话存（≤64KB 由存储层截断保护）——岛重启后「继续优化/重新打开」
          // 仍能凭它恢复候选态。fire-and-forget：历史写不进去绝不阻塞候选展示。
          const sid = activeSessionRef.current
          if (sid && planRaw.trim()) void island.superAiPlanHistory('update', { id: sid, planText: planRaw }).catch(() => { /* 少一份候选存档，流程照常 */ })
          // Plan Store：候选生成即记一版（主进程分配 revision 并读回核对）。写失败不阻塞候选展示——
          // 计划库是追溯与审阅的增强，不是生成链路的单点。
          let planMeta: Pick<Candidate, 'planId' | 'planRevision' | 'planHash' | 'plan' | 'planDiff'> = {}
          if (parsed.plan) {
            planMeta = { plan: parsed.plan }
            try {
              const rec = await island.superPlanRecord(parsed.plan)
              if (rec.ok) {
                planMeta = { ...planMeta, planId: rec.planId, planRevision: rec.revision, planHash: rec.hash }
                // 同 planId 的后续 revision：给出与上一版的结构差异（审阅才知道改了什么）
                if (rec.revision && rec.revision > 1 && rec.planId) {
                  const prev = await island.superPlanGet(rec.planId, rec.revision - 1)
                  if (prev.ok && prev.plan) planMeta = { ...planMeta, planDiff: diffPlans(prev.plan, parsed.plan) }
                }
              }
            } catch { /* 计划库异常 → 候选照常 */ }
          }
          // 多规则：候选里携带完整 bundle；doc 只做第一条规则的兼容视图（向导不参与多规则保存）
          if (bundleMode) {
            const bundle = (parsed as Extract<typeof parsed, { ok: true }>).doc as ChainBundleDoc
            const first = bundle.rules[0]
            const filledDoc: ChainDoc = {
              sources: {},
              agents: {},
              rules: [first] as [AutoloopRuleDef],
              ...(bundle.verify ? { verify: bundle.verify } : {})
            }
            setCand({
              doc: filledDoc,
              bundle,
              rationale: parsed.rationale || '',
              revise: false,
              replaceRule: first.name,
              repairs,
              note: bundleActivationHint(bundle.rules.length),
              ...planMeta
            })
            pushTurn({ role: 'assistant', text: (parsed.rationale || '').trim() || `候选：${bundle.rules.length} 条规则` })
            setPanel('candidate')
            return
          }
          // 容错：plan.json 缺顶层 verify → 补默认 {enabled:false,commands:[]}（仅 git 证据），候选摘要带标注
          const singleDoc = (parsed as Extract<typeof parsed, { ok: true }>).doc as ChainDoc
          const filled = withDefaultVerify(singleDoc)
          setCand({
            doc: filled.doc, rationale: parsed.rationale || '', revise: opts.revise,
            replaceRule: opts.replaceRule || singleDoc.rules[0].name, repairs,
            ...(filled.defaulted ? { note: 'AI 未含验证门，已默认仅 git 证据' } : {}),
            ...planMeta
          })
          pushTurn({ role: 'assistant', text: (parsed.rationale || '').trim() || `候选：${filled.doc.rules[0].name}` })
          setPanel('candidate')
          return
        }
        // 修复回路：校验失败或 plan 缺失（read 阶段失败）→ 写 feedback.md 重跑；拉起失败/预算耗尽就地报错
        const repairable = !!wsDir && repairs < MAX_REPAIRS && (!!res.ok || res.phase === 'read')
        if (!repairable) {
          // run 相崩溃（非零退出/超时）且工作区在：错误卡「重试」复用同一工作区（不重新装配、任务书不重写）。
          // 可重试的崩溃不算失败——会话保持 running，重试沿用同一记录；无工作区/预算耗尽才结算 failed。
          const crashWs = !res.ok && res.phase === 'run' && !!wsDir ? wsDir : ''
          if (!crashWs) settleSession('failed')
          setError(parsed.error, crashWs ? () => { void runAgentPlan(reqText, { ...opts, wsDir: crashWs, isRetry: true }) } : retry)
          setPanel('input')
          return
        }
        repairs++
        setRepairRound(repairs)
        setRepairReason(parsed.error || '候选未通过校验')
        setStage(4)
        setStatus(`校验未通过 · 修复轮 ${repairs}/${MAX_REPAIRS}：${AGENT_LABEL[ag]} 按驳回意见修订…`)
        res = await superAiRepairEx(wsDir, buildAgentFeedback(parsed.error, contextJson), ag, undefined, undefined, historyFiles())
        planRaw = res.ok ? (res.plan || '') : ''
      }
    } catch (e) {
      settleSession('failed')
      setError(messageOf(e), retry)
      setPanel('input')
    }
  }

  const startPlan = async (opts?: { requirementOverride?: string; skipClarify?: boolean }): Promise<void> => {
    const revising = !!reviseRule
    setError('')
    if (revising) {
      // 修订：当前规则 JSON + 问题描述组装成规划需求（同一 Agent 路径；候选保存走 replaceRule 原位替换）
      const reqText = [
        '修订一条已保存的循环链路规则：只按「问题描述」修改，其余内容一律不动；输出修订后的完整链路（rules 恰一条，name 保持不变）。',
        '',
        '当前已存规则 JSON：',
        prettyChain(currentRule ?? {}),
        '',
        '问题描述：',
        problem.trim()
      ].join('\n')
      wsRef.current = ''
      lastReqRef.current = problem.trim()
      void runAgentPlan(reqText, { revise: true, replaceRule: reviseRule || undefined })
      return
    }
    const req = (opts?.requirementOverride ?? requirement).trim()
    // 新建：本地澄清闸门（纯启发式，零模型调用；命中缺口先出题，补全后带答案重规划）
    if (!opts?.skipClarify && typeof needsClarification === 'function') {
      try {
        const missing = needsClarification(req, base)
        if (Array.isArray(missing) && missing.length) {
          const qs = normalizeQuestions(clarifyQuestions(missing))
          if (qs.length) {
            setClarify({ questions: qs, answers: {}, polished: false })
            setPanel('clarify')
            void polishClarify(qs, req)
            return
          }
        }
      } catch { /* 澄清探测失败就当信息齐全 */ }
    }
    wsRef.current = ''
    lastReqRef.current = req
    void runAgentPlan(req, { revise: false })
  }

  // ===== 澄清 → 带答案重新规划：答案按维度拼进诉求（skipClarify 防止闸门对同一缺口二次拦截打环） =====
  const replanWithAnswers = (): void => {
    if (!clarify) return
    const lines = clarify.questions
      .map(q => ({ key: q.key, v: (clarify.answers[q.key] || '').trim() }))
      .filter(x => x.v)
      .map(x => `• ${CLARIFY_LABELS[x.key]}：${x.v}`)
    const merged = [requirement.trim(), lines.length ? `补充说明：\n${lines.join('\n')}` : ''].filter(Boolean).join('\n')
    setRequirement(merged)
    setClarify(null)
    void startPlan({ requirementOverride: merged, skipClarify: true })
  }

  // ===== 失败自动诊断（Agent 通道，单一基座不回退 LLM）：规则 JSON + 失败证据 → super-ai-repair + extraFiles =====
  // diagnosis-request.md（诊断请求+输出协议）与 evidence.json（superEvidence 结果）进规划工作区；读回的 plan 文本过 extractDiagnose。
  const runDiagnose = async (): Promise<void> => {
    if (!result) return
    const ruleName = result.rule
    const ws = wsRef.current
    setDiag({ rule: ruleName, loading: true })
    if (!ws) { setDiag({ rule: ruleName, loading: false, error: '本次会话没有规划工作区（诊断由规划 Agent 在工作区里完成）；请重新规划或修订一次后再试。' }); return }
    if (typeof buildDiagnoseUser !== 'function' || typeof extractDiagnose !== 'function') {
      setDiag({ rule: ruleName, loading: false, error: '诊断能力在当前构建中不可用（logic 层版本未含该导出）。' }); return
    }
    try {
      // 证据尽力带上：superEvidence 拿不到就不附 evidence.json（诊断请求里已含 outcome/小结）
      let evData = evidence?.data
      if (!evData && result.item) {
        try {
          const r = await island.superEvidence(PROVIDER, result.item.runId)
          if (r.ok && r.evidence) {
            evData = r.evidence
            if (aliveRef.current) setEvidence({ loading: false, data: r.evidence })
          }
        } catch { /* 没证据就少一个文件 */ }
      }
      const saved = base.rules.find(r => r.name === ruleName)
      const failure = {
        outcome: result.item?.outcome || (result.timeout ? '超时（未等到终态）' : '未取到结论'),
        ...(result.runError ? { error: result.runError } : {}),
        ...(result.item?.summary ? { summary: result.item.summary } : {})
      }
      const extraFiles: Record<string, string> = {
        'diagnosis-request.md': buildDiagnoseUser(saved ? prettyChain(saved) : '（空）', failure),
        ...(evData ? { 'evidence.json': JSON.stringify(evData, null, 2) } : {})
      }
      const res = await superAiRepairEx(ws, buildDiagnoseFeedback(), agentRef.current, undefined, undefined, extraFiles)
      if (!res.ok) { if (aliveRef.current) setDiag({ rule: ruleName, loading: false, error: res.error || '诊断 Agent 运行失败' }); return }
      const parsed = extractDiagnose(res.plan || '')
      if (!parsed.ok) { if (aliveRef.current) setDiag({ rule: ruleName, loading: false, error: parsed.error }); return }
      if (!aliveRef.current) return
      setDiag({ rule: ruleName, loading: false, info: { diagnosis: parsed.diagnosis, suggestion: parsed.suggestion, ...(parsed.reviseHint ? { reviseHint: parsed.reviseHint } : {}) } })
    } catch (e) {
      if (aliveRef.current) setDiag({ rule: ruleName, loading: false, error: messageOf(e) })
    }
  }

  /** 「按建议生成修订」：预填修订态问题框（建议 + 修订提示），后续走既有修订流 */
  const applyDiagRevise = (): void => {
    if (!diag?.info || !result) return
    const text = [diag.info.suggestion, diag.info.reviseHint ? `修订提示：${diag.info.reviseHint}` : ''].filter(Boolean).join('\n')
    enterRevise(result.rule)
    setProblem(text)
  }

  // ===== 自动试跑：提交 run → 轮询快照等该规则最新轮终态（真实执行，面板已显著告知代价） =====
  const watchRef = useRef(watch)
  watchRef.current = watch
  const startRun = async (ruleName: string, warn?: string, tip?: string): Promise<void> => {
    setPanel('watch')
    setEvidence(null)
    setDiag(null)
    runStartRef.current = Date.now()
    setWatch({ rule: ruleName, startedAt: runStartRef.current, note: '正在提交试跑…' })
    let baseline = 0
    try {
      const s = await island.superSnapshot()
      baseline = Math.max(0, ...(s.history || []).filter(h => h.provider === PROVIDER && h.rule === ruleName).map(h => h.runId))
    } catch { /* 取不到基线按 0：runId 一定 > 0，不会误伤 */ }
    const r = await island.superRuleAction(PROVIDER, ruleName, 'run').catch((e): { ok: false; error: string } => ({ ok: false, error: messageOf(e) }))
    if (!r.ok) {
      setResult({ rule: ruleName, runError: r.error || '试跑提交失败（规则未运行）', ...(warn ? { warn } : {}), ...(tip ? { tip } : {}) })
      setWatch(null)
      setPanel('done')
      return
    }
    const deadline = Date.now() + POLL_TIMEOUT_MS
    const finish = (v: RunResult): void => {
      setResult({ ...v, ...(warn ? { warn } : {}), ...(tip ? { tip } : {}) })
      setWatch(null)
      setPanel('done')
    }
    const tick = async (): Promise<void> => {
      if (!aliveRef.current) return
      let found: SuperHistoryItem | undefined
      let workNote = ''
      try {
        const s = await island.superSnapshot()
        found = (s.history || []).find(h => h.provider === PROVIDER && h.rule === ruleName && h.runId > baseline && h.finishedAt != null)
        if (!found) {
          const w = (s.work || []).find(x => x.provider === PROVIDER && x.rule === ruleName)
          if (w) workNote = w.stopping ? '已请求停止，等进程确认…' : w.state === 'claimed' ? '执行中' : w.state === 'queued' ? (w.attempts > 0 ? `等待重试（已试 ${w.attempts} 次）` : '排队等待') : '状态不确定（接单程序失联）'
        }
      } catch { /* 快照抖动下一轮再试 */ }
      if (found) { finish({ rule: ruleName, item: found }); return }
      if (Date.now() >= deadline) { finish({ rule: ruleName, timeout: true }); return }
      const waited = Math.round((Date.now() - (watchRef.current?.startedAt ?? Date.now())) / 1000)
      setWatch(w => w ? { ...w, note: workNote ? `${workNote} · 已等 ${waited} 秒` : `已等 ${waited} 秒…` } : w)
      pollRef.current = setTimeout(() => { void tick() }, POLL_MS)
    }
    pollRef.current = setTimeout(() => { void tick() }, POLL_MS)
  }

  // ===== 保存成功（两个路径汇合）：通知外层刷新 → 自动试跑或进入已保存态；一次性场景提示按诉求/规则触发判定 =====
  /** 保存后把计划库对账到「实际落盘的规则」：候选未被向导改动 → 只推进状态；
   *  向导里改过规则 → 在同一 planId 下记一版新 revision 并标 saved（计划库不保留与生产配置不一致的假快照）。 */
  const reconcileSavedPlan = async (rules: AutoloopRules, ruleName: string, bundleNames?: string[]): Promise<void> => {
    // 多规则 Bundle：一个计划版本绑定到本批每条规则（同一 planId/revision/hash）
    if (bundleNames?.length && cand?.planId && cand.planRevision) {
      try {
        await island.superPlanMark(cand.planId, cand.planRevision, 'deployed', { ruleNames: bundleNames })
        for (const name of bundleNames) {
          await island.superPlanBind(cand.planId, cand.planRevision, cand.planHash || '', name)
        }
        loadPlanLibrary()
      } catch { /* 计划库对账失败不影响保存 */ }
      return
    }
    const savedRule = rules.rules.find((r) => r.name === ruleName)
    if (!savedRule) return
    const unchanged = !!cand?.planId && !!cand.planRevision && !!cand.doc.rules[0] &&
      stableStringify(cand.doc.rules[0]) === stableStringify(savedRule)
    try {
      if (unchanged && cand?.planId && cand.planRevision) {
        await island.superPlanMark(cand.planId, cand.planRevision, 'deployed', { ruleNames: [ruleName] })
        // 绑定规则 → 当前计划版本（运行/历史条目据此显示"按哪版计划在跑"）
        await island.superPlanBind(cand.planId, cand.planRevision, cand.planHash || '', ruleName)
      } else {
        const plan = planFromChainDoc(
          { rules: [savedRule] as [AutoloopRuleDef], verify: cand?.doc.verify },
          { planId: cand?.planId, title: ruleName, source: ruleName }
        )
        const rec = await island.superPlanRecord(plan)
        if (rec.ok && rec.planId && rec.revision) {
          await island.superPlanMark(rec.planId, rec.revision, 'deployed', { ruleNames: [ruleName] })
          await island.superPlanBind(rec.planId, rec.revision, rec.hash || '', ruleName)
        }
      }
      loadPlanLibrary()
    } catch { /* 计划库对账失败不影响保存 */ }
  }

  const handleSaved = (rules: AutoloopRules, ruleName: string, warn?: string, bundleNames?: string[]): void => {
    onSaved(rules)
    settleSession('saved', { ruleName, rationale: cand?.rationale })
    void reconcileSavedPlan(rules, ruleName, bundleNames)
    // 后置建议：定时规则直接给 schedule 提示；其余按本轮诉求文本（新建=requirement，修订=problem）做场景判定
    const tip = currentRule && triggerOf(currentRule.when) === 'cron'
      ? scenarioTip('schedule')
      : scenarioTip(detectScenario(reviseRule !== null ? problem : lastReqRef.current))
    // 多规则 Bundle：不自动只试跑第一条（会误导成"整批已验证"）；逐条试跑交给循环分区
    if (bundleNames?.length) {
      runStartRef.current = 0
      setDiag(null)
      setResult({ rule: bundleNames.join('、'), warn: warn || `已合并保存 ${bundleNames.length} 条规则；未自动试跑——请到循环分区逐条运行。`, ...(tip ? { tip } : {}) })
      setPanel('done')
      return
    }
    if (autoRunRef.current) {
      void startRun(ruleName, warn, tip)
    } else {
      runStartRef.current = 0
      setDiag(null)
      setResult({ rule: ruleName, warn: warn || '未开启自动试跑——保存不会派发任务；可在循环分区手动「试跑一轮」。', ...(tip ? { tip } : {}) })
      setPanel('done')
    }
  }
  handleSavedRef.current = (rules, ruleName) => handleSaved(rules, ruleName)

  // ===== 候选 → 五步向导（唯一的新建保存路径，绕过审查不存在） =====
  const toWizard = (): void => {
    if (!cand) return
    const gate = chainGate?.()
    if (gate) { setError(gate); return }
    openChain({ json: prettyChain(cand.doc) }, cand.doc.rules[0].name)
    setPanel('await')
  }

  // ===== 关闭面板：仍有进行中的会话（未保存候选/中断规划）按「放弃」结算 =====
  const closePanel = (): void => {
    settleSession('discarded')
    onClose()
  }

  // ===== 修订保存：原位替换（两步 armed 确认，替代原生 confirm——渲染层没有） =====
  const doSaveReplace = async (): Promise<void> => {
    if (!cand?.revise || saving) return
    if (!saveArmed) { setSaveArmed(true); return }
    setSaveArmed(false)
    setSaving(true)
    setError('')
    try {
      const r = await saveReplace(cand.doc, cand.replaceRule)
      if (!r.ok) { setError(r.error || '保存失败', () => void doSaveReplace()); return }
      handleSaved(r.rules || base, r.ruleName || cand.doc.rules[0].name, r.warn)
    } catch (e) {
      setError(messageOf(e), () => void doSaveReplace())
    } finally {
      setSaving(false)
    }
  }

  // ===== 多规则 Bundle 保存：两步 armed 确认 → 读最新 → buildBundle → 官方 check → 原子写盘 =====
  /** 候选验收配置：更新 doc/bundle 的 verify，重算 Plan IR 并记一版新 revision。 */
  const applyCandidateVerify = async (verify: SuperVerifyConfig): Promise<void> => {
    if (!cand) return
    const doc: ChainDoc = { ...cand.doc, verify }
    const bundle: ChainBundleDoc | undefined = cand.bundle ? { ...cand.bundle, verify } : undefined
    const plan = bundle
      ? planFromRuleBundle(bundle, { planId: cand.planId, source: bundle.rules[0]?.name })
      : planFromChainDoc({ rules: doc.rules, verify }, { planId: cand.planId, source: doc.rules[0]?.name })
    let meta: Pick<Candidate, 'plan' | 'planId' | 'planRevision' | 'planHash'> = {
      plan, planId: cand.planId, planRevision: cand.planRevision, planHash: cand.planHash
    }
    try {
      const rec = await island.superPlanRecord(plan)
      if (rec.ok) meta = { plan: { ...plan, revision: rec.revision ?? plan.revision }, planId: rec.planId, planRevision: rec.revision, planHash: rec.hash }
    } catch { /* 计划库失败：本地仍更新验收配置与预览 */ }
    setCand(c => c ? { ...c, doc, bundle, note: bundle ? bundleActivationHint(bundle.rules.length) : c.note, ...meta } : c)
    setSaveArmed(false)
    setBundleArmed(false)
  }

  /** Bundle 编辑（删除/排序）：立即重算 Plan IR 并记一版新 revision，保存时以最新版本绑定。 */
  const editBundle = async (rules: AutoloopRuleDef[]): Promise<void> => {
    if (!cand?.bundle || !rules.length) return
    const bundle: ChainBundleDoc = { ...cand.bundle, rules }
    const doc: ChainDoc = {
      ...cand.doc,
      rules: [rules[0]] as [AutoloopRuleDef],
      ...(bundle.verify ? { verify: bundle.verify } : {})
    }
    const plan = planFromRuleBundle(bundle, { planId: cand.planId, source: rules[0].name })
    let meta: Pick<Candidate, 'planId' | 'planRevision' | 'planHash' | 'plan'> = { plan }
    try {
      const rec = await island.superPlanRecord(plan)
      if (rec.ok) meta = { plan, planId: rec.planId, planRevision: rec.revision, planHash: rec.hash }
    } catch { /* 计划库失败：至少本地预览更新 */ }
    setCand(c => c ? { ...c, bundle, doc, note: bundleActivationHint(rules.length), ...meta } : c)
  }

  /** 复制计划摘要（可贴到飞书/工单/PR）：不自动外发，避免把计划泄露到未授权通道。 */
  const copyPlanSummary = async (): Promise<void> => {
    if (!cand) return
    const lines: string[] = []
    if (cand.planId) lines.push(`计划 ${cand.planId} rev ${cand.planRevision} #${cand.planHash}`)
    if (cand.plan) lines.push(`目标：${cand.plan.intent.goal || '—'}`)
    const rules = cand.bundle?.rules || cand.doc.rules
    rules.forEach((r, i) => lines.push(`${i + 1}. ${r.name} · ${r.when?.cron ? `定时 ${r.when.cron}` : r.when?.source ? `事件 ${r.when.source}` : '未配置'} · ${r.to} · ${r.cwd || '未设目录'}`))
    if (cand.doc.verify?.enabled) {
      const v = cand.doc.verify
      lines.push(`验收：命令 ${v.commands?.length || 0} · 产物 ${v.artifacts?.length || 0} · JSON ${v.jsonArtifacts?.length || 0} · 读回 ${v.readback?.length || 0}`)
    } else lines.push('验收：未启用（只有 Agent 自述）')
    try {
      await navigator.clipboard.writeText(lines.join('\n'))
      setCopyHint('计划摘要已复制（可贴到飞书/工单）')
      setTimeout(() => setCopyHint(''), 3000)
    } catch { setCopyHint('复制失败：请手动选择文本') }
  }

  const doSaveBundle = async (): Promise<void> => {
    if (!cand?.bundle || saving) return
    if (!saveBundle) { setError('当前入口不支持多规则保存'); return }
    if (!bundleArmed) { setBundleArmed(true); return }
    setBundleArmed(false)
    setSaving(true)
    setError('')
    try {
      const r = await saveBundle(cand.bundle)
      if (!r.ok) { setError(r.error || '合并保存失败', () => void doSaveBundle()); return }
      handleSaved(r.rules || base, r.ruleNames?.[0] || cand.bundle.rules[0].name, r.warn, r.ruleNames || cand.bundle.rules.map((x) => x.name))
    } catch (e) {
      setError(messageOf(e), () => void doSaveBundle())
    } finally {
      setSaving(false)
    }
  }

  const doRollback = async (planId: string, revision: number): Promise<void> => {
    if (!rollbackPlan) return
    const key = `${planId}:${revision}`
    if (rollbackArmed !== key) { setRollbackArmed(key); return }
    setRollbackArmed(null)
    try {
      const r = await rollbackPlan(planId, revision)
      if (!r.ok) { setError(r.error || '回滚失败'); return }
      setError('')
      setNotice(r.warn || '')
      loadPlanLibrary()
    } catch (e) {
      setError(messageOf(e))
    }
  }

  const loadEvidence = async (): Promise<void> => {
    if (!result?.item) return
    setEvidence({ loading: true })
    try {
      const r = await island.superEvidence(PROVIDER, result.item.runId)
      setEvidence(r.ok && r.evidence ? { loading: false, data: r.evidence } : { loading: false, error: r.error || '没有取到验证证据' })
    } catch (e) { setEvidence({ loading: false, error: messageOf(e) }) }
  }

  const enterRevise = (name: string): void => {
    setReviseRule(name)
    setProblem('')
    setError('')
    setCand(null)
    setClarify(null)
    setDiag(null)
    setEvidence(null)
    resetTurns() // 新一轮修订会话：迭代脉络从这一条需求重新记
    setPanel('input')
  }

  // ===== 「继续优化」（最近 AI 编排折叠区）：载入一条历史会话 =====
  // 候选持久化：会话带 plan 原文（planText）→ 直接恢复候选态，不再依赖岛重启前的组件状态——
  // 规则还在按修订候选恢复（diff 对着已存规则核对），否则按新建候选恢复；恢复失败（plan 缺失/
  // 校验不过/畸形）静默回退到原路径（修订态或填回输入框）。
  // 无 planText：有 ruleName 且规则还在 → 直接进该规则的修订态（原诉求作为问题描述起点）；
  // 否则（没保存过/规则已删）→ 回到新建输入态把诉求原文填回去。
  const resumeSession = (s: AiPlanSession): void => {
    settleSession('discarded') // 若真有挂着的会话先结算（正常路径早已终态，此处是防御）
    if (s.planText && typeof extractPlanReply === 'function') {
      try {
        const parsed = extractPlanReply(s.planText)
        if (parsed.ok) {
          const filled = withDefaultVerify(parsed.doc)
          const revise = !!(s.ruleName && base.rules.some(r => r.name === s.ruleName))
          setReviseRule(revise ? s.ruleName! : null)
          setError('')
          setCand(null)
          setClarify(null)
          setDiag(null)
          resetTurns()
          setCand({
            doc: filled.doc, rationale: parsed.rationale || s.rationale || '', revise,
            replaceRule: revise ? s.ruleName! : parsed.doc.rules[0].name, repairs: 0,
            ...(parsed.plan ? { plan: parsed.plan } : {}),
            ...(filled.defaulted ? { note: 'AI 未含验证门，已默认仅 git 证据' } : {})
          })
          if (revise) setProblem(trunc(s.requirement, 500))
          else setRequirement(s.requirement)
          setPanel('candidate')
          return
        }
      } catch { /* 恢复失败按无候选处理，走下面的回退路径 */ }
    }
    if (s.ruleName && base.rules.some(r => r.name === s.ruleName)) {
      enterRevise(s.ruleName)
      setProblem(trunc(s.requirement, 500))
    } else {
      setReviseRule(null)
      setError('')
      setCand(null)
      setClarify(null)
      resetTurns()
      setRequirement(s.requirement)
      setPanel('input')
    }
  }

  // ===== 「打开审阅」（计划库）：从 Plan Store 取指定 revision → 还原为单规则候选走同一审阅面 =====
  const resumePlan = async (p: PlanSummary, revision = p.latestRevision): Promise<void> => {
    settleSession('discarded')
    try {
      const r = await island.superPlanGet(p.planId, revision)
      if (!r.ok || !r.plan) { setError(r.error || '计划读取失败'); return }
      // 多规则计划：恢复成 Bundle 候选（合并保存），不假装成单规则向导
      const bundle = chainBundleFromPlan(r.plan)
      const isBundle = bundle.ok && bundle.rules.length > 1
      if (isBundle) {
        const first = bundle.rules[0]
        const doc: ChainDoc = { sources: {}, agents: {}, rules: [first] as [AutoloopRuleDef], ...(bundle.verify ? { verify: bundle.verify } : {}) }
        setReviseRule(null)
        setError('')
        setCand(null)
        setClarify(null)
        setDiag(null)
        resetTurns()
        setCand({
          doc,
          bundle: { sources: {}, agents: {}, rules: bundle.rules, ...(bundle.verify ? { verify: bundle.verify } : {}) },
          rationale: `从计划库恢复 ${p.planId} rev ${revision}（多规则）`,
          revise: false,
          replaceRule: first.name,
          repairs: 0,
          note: bundleActivationHint(bundle.rules.length),
          planId: p.planId,
          planRevision: revision,
          planHash: r.hash,
          plan: r.plan
        })
        setPanel('candidate')
        return
      }
      const back = chainDocFromPlan(r.plan)
      if (!back.ok) { setError(back.error); return }
      const filled = withDefaultVerify(back.doc)
      setReviseRule(null)
      setError('')
      setCand(null)
      setClarify(null)
      setDiag(null)
      resetTurns()
      setCand({
        doc: filled.doc,
        rationale: `从计划库恢复 ${p.planId} rev ${revision}`,
        revise: false,
        replaceRule: back.doc.rules[0].name,
        repairs: 0,
        planId: p.planId,
        planRevision: revision,
        planHash: r.hash,
        plan: r.plan,
        ...(filled.defaulted ? { note: '该计划未含验证门，已默认仅 git 证据' } : {})
      })
      setPanel('candidate')
    } catch (e) {
      setError(messageOf(e))
    }
  }

  const currentRule: AutoloopRuleDef | undefined = useMemo(
    () => (reviseRule ? base.rules.find(r => r.name === reviseRule) : undefined),
    [reviseRule, base]
  )

  // ===== 上下文截断探测：orchestrationContext 超预算时砍规则摘要并带 rulesNote 标注 → 提示不静默 =====
  const contextNote = useMemo(() => {
    try {
      const parsed = JSON.parse(orchestrationContext(base, packTemplates)) as { rules?: unknown[]; rulesNote?: unknown }
      const kept = Array.isArray(parsed.rules) ? parsed.rules.length : base.rules.length
      if (typeof parsed.rulesNote === 'string' || (base.rules.length > 0 && kept < base.rules.length)) {
        return `规则较多，已精简上下文（规划时只带靠前的 ${kept}/${base.rules.length} 条规则摘要）。`
      }
    } catch { /* 探测失败就当没截断 */ }
    return ''
  }, [base, packTemplates])

  // ===== 澄清前置提示（本地启发式，能力探测式）：输入态就告诉用户诉求缺什么，规划时会先澄清 =====
  const missingHint = useMemo(() => {
    if (reviseRule !== null || !requirement.trim()) return ''
    try {
      if (typeof needsClarification !== 'function') return ''
      const missing = needsClarification(requirement, base)
      if (!Array.isArray(missing) || !missing.length) return ''
      const labels = missing.filter((k): k is ClarifyKey => typeof k === 'string' && CLARIFY_KEYS.includes(k as ClarifyKey)).map(k => CLARIFY_LABELS[k])
      return labels.length ? `诉求可能还缺：${labels.join('、')}——可直接规划，命中时会先向你澄清。` : ''
    } catch { return '' }
  }, [requirement, base, reviseRule])

  // ===== 候选态触发重叠预警（能力探测式：非事件触发/函数缺失/畸形返回 → 不预警） =====
  const overlaps = useMemo<OverlapRow[]>(() => {
    if (!cand) return []
    try {
      if (typeof triggerOverlap !== 'function') return []
      const hits = triggerOverlap(cand.doc, base)
      if (!Array.isArray(hits)) return []
      return hits.map(normalizeOverlap).filter((x): x is OverlapRow => !!x)
    } catch { return [] }
  }, [cand, base])

  // ===== 候选态修订 diff（能力探测式）：候选 vs 当前已存规则逐顶层字段对比；新建链无前置规则，不渲染 diff =====
  const diffRows = useMemo<ChainDiffRow[]>(() => {
    if (!cand?.revise || !currentRule) return []
    try {
      if (typeof diffChain !== 'function') return []
      const rows = diffChain({ rules: [currentRule] }, cand.doc)
      return Array.isArray(rows) ? rows : []
    } catch { return [] }
  }, [cand, currentRule])

  const unchangedFields = useMemo<string[]>(() => {
    if (!cand?.revise || !currentRule) return []
    const prev = currentRule as unknown as Record<string, unknown>
    const next = ((cand.doc.rules[0] ?? {}) as unknown) as Record<string, unknown>
    const changed = new Set(diffRows.map(d => d.field))
    return [...new Set([...Object.keys(prev), ...Object.keys(next)])].filter(f => !changed.has(f))
  }, [cand, currentRule, diffRows])

  const allAnswered = !!clarify && clarify.questions.every(q => (clarify.answers[q.key] || '').trim())
  const setAnswer = (key: ClarifyKey, v: string): void =>
    setClarify(prev => prev ? { ...prev, answers: { ...prev.answers, [key]: v } } : prev)

  // 结论卡失败面：提交失败 / 超时 / 终态非 done·nothing → 给「AI 诊断」
  const runFailed = !!result && (!!result.runError || !!result.timeout || (!!result.item && result.item.outcome !== 'done' && result.item.outcome !== 'nothing'))
  const savedOnly = !!result && !result.runError && !result.timeout && !result.item && !!result.warn
  // 规划 Agent 缺失 → 指引卡（含「切换到另一个 Agent」按钮）
  const agentMissing = panel === 'input' && agentMissingIn(error, agent)

  // 头部状态副题（hero 带第二行，随面板状态演进）
  const heroSub: string =
    panel === 'input' ? (reviseRule !== null ? '修订已有规则 · 原位替换保存' : '自然语言 → 候选链路 → 五步向导审查保存（AI 不直接改规则）')
      : panel === 'planning' ? (reviseRule ? `正在修订「${reviseRule}」…` : `正在由本机 ${AGENT_LABEL[agent]} 规划…`)
        : panel === 'clarify' ? '诉求信息不全——先澄清再规划'
          : panel === 'candidate' ? (cand?.revise ? '修订候选已生成 · 待确认保存' : '候选已生成 · 待向导审查保存')
            : panel === 'await' ? '已交给链路向导审查'
              : panel === 'watch' ? (watch?.note || '自动试跑中（真实执行）')
                : '试跑结论'

  // 编排预检（零模型调用）：实时判断诉求是否具备触发/目录/目标三要素，缺哪项提示哪项
  const activeInput = reviseRule !== null ? problem : requirement
  const precheck = useMemo(() => {
    try {
      const missing = needsClarification(activeInput || '', base)
      return { scenario: detectScenario(activeInput || ''), missing }
    } catch { return { scenario: 'general' as const, missing: [] as string[] } }
  }, [activeInput, base])

  // 输入态展示"将发送的上下文"：与真正规划用同一个白名单装配函数，所见即所发
  const contextPreview = useMemo(() => {
    try { return orchestrationContext(base, packTemplates) } catch { return '{（上下文装配失败，规划时会再次尝试）}' }
  }, [base, packTemplates])

  const autoRunBlock = (hint: string): React.JSX.Element => (
    <div style={{ ...surface.section(), padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span style={{ ...text.dim(), color: sem.warn, fontWeight: 650 }}>
        ⚠️ 自动试跑会真实执行一轮，消耗资源（token 与时间）。
      </span>
      <div style={row}>
        <Switch on={autoRun} onChange={setAutoRun} label="保存后自动试跑" />
        <span style={text.faint()}>保存后自动试跑（默认{demo ? '关 · 隔离演示' : '开'}）</span>
      </div>
      {demo && <span style={text.faint()}>隔离演示：保存不派发真实任务，试跑也走演示回执。</span>}
      {hint && <span style={text.faint()}>{hint}</span>}
    </div>
  )

  return (
    <div
      data-ai-composer=""
      data-ai-state={panel}
      data-plan-agent={agent}
      role="dialog"
      aria-modal="true"
      aria-label="AI 编排"
      tabIndex={-1}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape' && panel !== 'planning' && !saving) { e.preventDefault(); closePanel() }
      }}
      style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', overflowWrap: 'anywhere', outline: 'none' }}
    >
      {/* ===== 头部 hero 带（v21 色彩身份：标记色 tinted band + 图标 + 标题 + 状态副题） ===== */}
      <header style={{ flex: 'none', padding: `${SP.md}px`, borderBottom: `0.5px solid ${hairline()}` }}>
        <div style={{ ...column, padding: 0 }}>
          <div style={{
            padding: `${SP.sm + 2}px ${SP.sm + 4}px`, borderRadius: R.lg,
            background: promptHero(promptMark(AI_MARK)), border: `0.5px solid ${hairline(0.06)}`,
            display: 'flex', alignItems: 'center', gap: 9,
          }}>
            <span aria-hidden style={{ width: 26, height: 26, borderRadius: 8, background: gradient.brand(), display: 'grid', placeItems: 'center', flex: 'none', color: gradient.onPrimary() }}>
              <Ico.ai size={13} strokeWidth={2} />
            </span>
            <div style={{ ...stack, gap: 2, flex: 1, minWidth: 0 }}>
              <div style={row}>
                <strong style={text.title()}>AI 编排</strong>
                {demo && <span style={{ ...text.dim(), color: accentText() }}>隔离演示</span>}
              </div>
              <span style={{ ...text.dim(), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} role="status">{heroSub}</span>
            </div>
            <Button sm disabled={panel === 'planning' || saving} onClick={closePanel}>关闭</Button>
          </div>
        </div>
      </header>

      <div className="ai-scroll" style={{ flex: '1 1 0', minHeight: 0, minWidth: 0, overflowY: 'auto', overscrollBehavior: 'contain' }}>
        <div style={column}>
          {notice && (
            <div role="status" style={{ ...surface.card(), padding: '9px 11px', background: semBg(sem.warn, 0.12), border: `0.5px solid ${semBg(sem.warn, 0.3)}`, display: 'flex', alignItems: 'flex-start', gap: 8 }}>
              <span style={{ fontSize: FS.small, color: sem.warn, flex: 1, minWidth: 0, lineHeight: 1.5 }}>{notice}</span>
              <Button sm variant="ghost" style={{ flex: 'none' }} onClick={() => setNotice('')}>知道了</Button>
            </div>
          )}
          {error && (
            <div role="alert" style={{ ...surface.card(), padding: '9px 11px', background: semBg(sem.danger, 0.12), border: `0.5px solid ${semBg(sem.danger, 0.3)}`, display: 'flex', alignItems: 'flex-start', gap: 8 }}>
              <pre style={{ ...code, color: sem.danger, fontSize: FS.small, flex: 1, minWidth: 0 }}>{error}</pre>
              {retryFn && (
                <Button sm icon={Ico.refresh} style={{ flex: 'none' }}
                  onClick={() => { const fn = retryFn; setError(''); fn() }}
                >重试</Button>
              )}
            </div>
          )}

          {/* ===== 规划 Agent 未安装指引卡：安装提示 + 一键切到另一个 Agent 并重试 ===== */}
          {agentMissing && (
            <div data-ai-plan-guidance="" role="alert" style={{ ...surface.card(), padding: '9px 11px', background: semBg(sem.warn, 0.12), border: `0.5px solid ${semBg(sem.warn, 0.3)}`, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <strong style={{ ...text.body(), color: sem.warn }}>未找到 {agent === 'claude' ? 'claude' : 'codex'} 命令</strong>
              <span style={text.dim()}>
                规划由本机 CLI Agent 完成，但 PATH 里没有这个命令。安装 {agent === 'claude' ? 'Claude Code（npm i -g @anthropic-ai/claude-code）' : 'Codex（npm i -g @openai/codex）'} 后重试，
                或切换到另一个 Agent（两者都装了可任选）。
              </span>
              <div style={row}>
                <Button
                  sm
                  variant="tinted"
                  icon={Ico.refresh}
                  onClick={() => {
                    const other: PlanAgent = agent === 'claude' ? 'codex' : 'claude'
                    agentRef.current = other
                    setAgent(other)
                    setError('')
                    const fn = retryFn
                    if (fn) fn()
                  }}
                >切换到 {agent === 'claude' ? 'Codex' : 'Claude Code'} 并重试</Button>
              </div>
            </div>
          )}

          {/* ===== 输入态（新建 / 修订共用，修订多一个规则选择与已存 JSON 上下文） ===== */}
          {panel === 'input' && (
            <div style={stack}>
              {/* 「最近 AI 编排」折叠区（会话历史，最近 5 条）：v21 语言——section 底、发型线分隔行、状态小胶囊 */}
              {recentPlans.length > 0 && (
                <details data-ai-recent="" style={{ ...surface.section(), borderRadius: R.md, padding: '7px 10px' }}>
                  <summary style={{ ...text.overline(), cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, listStyle: 'none' }}>
                    最近 AI 编排
                    <span style={{ ...text.faint(), fontWeight: 500 }}>{recentPlans.length} 条</span>
                  </summary>
                  <div style={{ ...stack, gap: 0, marginTop: 4 }}>
                    {recentPlans.map((s, i) => {
                      const st = SESSION_STATUS[s.status]
                      return (
                        <div key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', borderTop: i ? `0.5px solid ${hairline(0.06)}` : undefined, minWidth: 0 }}>
                          <span title={s.requirement} style={{ flex: 1, minWidth: 0, ...text.body(), fontSize: FS.small, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{trunc(s.requirement, 46)}</span>
                          <span style={{
                            flex: 'none', fontSize: FS.tiny, fontWeight: 700, padding: '1px 7px', borderRadius: R.sm,
                            background: st.tone ? semBg(sem[st.tone as 'calm' | 'run' | 'danger'], 0.14) : fill(2),
                            color: st.tone ? sem[st.tone as 'calm' | 'run' | 'danger'] : ink(3)
                          }}>{st.label}</span>
                          <span style={{ flex: 'none', ...text.faint(), fontSize: FS.tiny, fontVariantNumeric: 'tabular-nums' }}>{timeLabel(s.at)}</span>
                          <Button sm variant="ghost" title={s.ruleName ? `载入「${s.ruleName}」的修订态（原诉求作为问题描述）` : '把这条诉求填回输入框重新规划'} onClick={() => resumeSession(s)}>继续优化</Button>
                        </div>
                      )
                    })}
                  </div>
                </details>
              )}
              {/* 计划库（Plan Store）：候选每次生成按 revision 落盘；恢复走同一候选审阅面，不绕过向导 */}
              {planLibrary.length > 0 && (
                <details data-ai-plan-library="" style={{ ...surface.section(), borderRadius: R.md, padding: '7px 10px' }}>
                  <summary style={{ ...text.overline(), cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, listStyle: 'none' }}>
                    计划库
                    <span style={{ ...text.faint(), fontWeight: 500 }}>{planLibrary.length} 个</span>
                  </summary>
                  <div style={{ ...stack, gap: 0, marginTop: 4 }}>
                    {planLibrary.map((p, i) => {
                      const state = p.revisions.find(r => r.revision === p.latestRevision)?.state || 'candidate'
                      const open = expandedPlan === p.planId
                      return (
                      <Fragment key={p.planId}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', borderTop: i ? `0.5px solid ${hairline(0.06)}` : undefined, minWidth: 0 }}>
                        <span title={p.title} style={{ flex: 1, minWidth: 0, ...text.body(), fontSize: FS.small, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{trunc(p.title, 40)}</span>
                        <span style={{ flex: 'none', fontSize: FS.tiny, fontWeight: 700, padding: '1px 7px', borderRadius: R.sm, background: state === 'deployed' ? semBg(accent(), 0.2) : state === 'saved' ? semBg(accent(), 0.14) : fill(2), color: state === 'deployed' || state === 'saved' ? accentText() : ink(3) }}>{state === 'deployed' ? '已部署' : state === 'saved' ? '已保存' : state === 'discarded' ? '已放弃' : '候选'}</span>
                        <span style={{ flex: 'none', fontSize: FS.tiny, fontWeight: 700, padding: '1px 7px', borderRadius: R.sm, background: fill(2), color: ink(3) }}>rev {p.latestRevision}</span>
                        <span style={{ flex: 'none', ...text.faint(), fontSize: FS.tiny, fontVariantNumeric: 'tabular-nums' }}>#{p.latestHash}</span>
                        <span style={{ flex: 'none', ...text.faint(), fontSize: FS.tiny, fontVariantNumeric: 'tabular-nums' }}>{timeLabel(p.updatedAt)}</span>
                        <Button sm variant="ghost" title={`展开 ${p.revisions.length} 个版本的审阅入口`} onClick={() => setExpandedPlan(open ? null : p.planId)}>版本 {p.revisions.length}</Button>
                        <Button sm variant="ghost" title={`读取 ${p.planId} rev ${p.latestRevision} 并回到候选审阅`} onClick={() => { void resumePlan(p) }}>打开审阅</Button>
                      </div>
                      {open && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 1, padding: '2px 0 7px 12px' }}>
                          {[...p.revisions].sort((a, b) => b.revision - a.revision).map((r) => (
                            <div key={r.revision} style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                              <span style={{ ...text.mono(8.5), color: ink(3), flex: 'none', fontVariantNumeric: 'tabular-nums' }}>rev {r.revision}</span>
                              <span style={{
                                flex: 'none', fontSize: FS.tiny, fontWeight: 700, padding: '0 6px', borderRadius: R.sm,
                                background: r.state === 'deployed' ? semBg(accent(), 0.18) : r.state === 'saved' ? semBg(accent(), 0.12) : fill(1), color: r.state === 'deployed' || r.state === 'saved' ? accentText() : ink(3)
                              }}>{r.state === 'deployed' ? '已部署' : r.state === 'saved' ? '已保存' : r.state === 'discarded' ? '已放弃' : '候选'}</span>
                              <span style={{ flex: 'none', ...text.faint(), fontSize: FS.tiny, fontVariantNumeric: 'tabular-nums' }}>{timeLabel(r.at)}</span>
                              <span style={{ flex: 'none', ...text.faint(), fontSize: FS.tiny }}>#{r.hash}</span>
                              {r.state === 'deployed' && (
                                <span title={`部署于 ${r.deployedAt ? new Date(r.deployedAt).toLocaleString() : '—'}${r.ruleNames?.length ? ` · 规则 ${r.ruleNames.join('、')}` : ''}`} style={{ flex: 'none', ...text.faint(), fontSize: FS.tiny }}>
                                  {r.deployedAt ? new Date(r.deployedAt).toLocaleDateString() : ''}
                                </span>
                              )}
                              <Button sm variant="ghost" title={`读取 ${p.planId} rev ${r.revision} 并回到候选审阅`} onClick={() => { void resumePlan(p, r.revision) }}>打开</Button>
                              {r.state === 'deployed' && rollbackPlan && (
                                <Button
                                  sm
                                  variant={rollbackArmed === `${p.planId}:${r.revision}` ? 'warn' : 'ghost'}
                                  title="把仍绑定到本计划的规则回滚到这一版（先核对影响再确认）"
                                  onClick={() => { void doRollback(p.planId, r.revision) }}
                                >{rollbackArmed === `${p.planId}:${r.revision}` ? '确认回滚' : '回滚'}</Button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                      </Fragment>
                      )
                    })}
                  </div>
                </details>
              )}
              <div style={{ ...row, gap: 2, ...surface.inset(), alignSelf: 'flex-start', padding: 2, borderRadius: R.md }}>
                {([{ k: false, label: '规划新链路' }, { k: true, label: '修订已有规则' }] as const).map(m => (
                  <button
                    key={String(m.k)}
                    type="button"
                    onClick={() => { setReviseRule(m.k ? (reviseRule || base.rules[0]?.name || '') : null); setError(''); resetTurns() }}
                    style={{
                      border: 0, borderRadius: R.sm - 1, padding: '4px 12px', fontFamily: 'inherit', cursor: 'pointer',
                      background: (!!reviseRule) === m.k ? fill(4) : 'transparent', color: (!!reviseRule) === m.k ? ink(1) : ink(3),
                      fontSize: FS.small, fontWeight: (!!reviseRule) === m.k ? 700 : 500
                    }}
                  >{m.label}</button>
                ))}
              </div>

              {reviseRule === null && (
                <div style={{ ...row, gap: 8 }}>
                  <Switch on={bundleMode} onChange={setBundleMode} label="多规则拆解" />
                  <span style={{ ...text.body(), fontSize: FS.small, fontWeight: 650, color: ink(2), flex: 'none' }}>多规则拆解</span>
                  <span style={text.faint()}>适合并行检查 / 多来源任务：AI 一次拆成 1-5 条独立规则，审阅后原子合并保存</span>
                </div>
              )}

              {reviseRule !== null && (
                <div style={stack}>
                  <label style={{ ...stack, gap: 4 }}>
                    <span style={text.overline()}>要修订的规则</span>
                    <select value={reviseRule} onChange={e => setReviseRule(e.target.value)} style={control}>
                      {!base.rules.length && <option value="">（还没有任何规则）</option>}
                      {base.rules.map(r => <option key={r.name} value={r.name}>{r.name}</option>)}
                    </select>
                  </label>
                  {currentRule ? (
                    <details style={{ ...surface.section(), background: paneRecessed(), padding: 10 }}>
                      <summary style={{ ...text.dim(), cursor: 'pointer' }}>当前已存规则 JSON（修订的上下文）</summary>
                      <pre style={{ ...code, marginTop: SP.sm }}>{prettyChain(currentRule)}</pre>
                    </details>
                  ) : (
                    <span style={{ ...text.dim(), color: sem.warn }}>
                      {base.rules.length ? '找不到这条规则——它可能已被删除或改名；请重新选择。' : '还没有已保存的规则——先「规划新链路」或在向导里建一条。'}
                    </span>
                  )}
                </div>
              )}

              <label style={{ ...stack, gap: 4 }}>
                <span style={text.overline()}>{reviseRule !== null ? '问题描述（想改哪里）' : '用一句话描述想要的循环链路'}</span>
                <textarea
                  rows={4}
                  value={reviseRule !== null ? problem : requirement}
                  onChange={e => (reviseRule !== null ? setProblem(e.target.value) : setRequirement(e.target.value))}
                  onFocus={() => setTaFocus(true)}
                  onBlur={() => setTaFocus(false)}
                  placeholder={reviseRule !== null
                    ? '例如：验证经常空转——改成只在有提交的晚上跑；并且把汇报精简到三句话。'
                    : `例如：\n① ${EXAMPLES[0]}\n② ${EXAMPLES[1]}`}
                  style={{
                    ...control, resize: 'vertical', lineHeight: 1.5,
                    // inset 井 + 聚焦描边（PromptsTab 焦点态做法）：只过渡 border-color，失焦回发型线
                    border: `0.5px solid ${taFocus ? accent(0.82, 0.4) : hairline(0.06)}`,
                    transition: 'border-color 0.2s ease',
                  }}
                />
              </label>

              {reviseRule === null && (
                <div style={row}>
                  <span style={text.faint()}>示例：</span>
                  {EXAMPLES.map((ex, i) => (
                    <Chip key={i} onClick={() => setRequirement(ex)} title={ex}>示例 {i + 1}</Chip>
                  ))}
                  {planSeeds.map((s, i) => (
                    <Chip key={`seed-${i}`} onClick={() => setRequirement(s.requirement)} title={s.requirement}>领域 · {s.label}</Chip>
                  ))}
                </div>
              )}

              {/* 编排预检：零模型调用，实时告诉用户诉求还缺什么（触发/目录/目标） */}
              {reviseRule === null && activeInput.trim().length > 0 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ ...text.overline(), color: ink(3) }}>编排预检</span>
                  <span style={{ fontSize: 8.5, fontWeight: 700, padding: '1px 7px', borderRadius: R.sm, background: semBg(accent(), 0.12), color: accentText(0.85) }}>
                    {({ schedule: '定时', event: '事件', watch: '监控', general: '通用' } as const)[precheck.scenario]}
                  </span>
                  {([['触发', 'trigger'], ['目录', 'cwd'], ['目标', 'target']] as const).map(([label, key]) => {
                    const missing = precheck.missing.includes(key)
                    return (
                      <span key={key} title={missing ? `诉求里还没识别到${label}信息；可以补充，或在规划时由 Agent 推断` : `${label}信息已识别`} style={{
                        fontSize: 8.5, fontWeight: 700, padding: '1px 7px', borderRadius: R.sm,
                        background: missing ? semBg(sem.warn, 0.12) : semBg(sem.calm, 0.1),
                        color: missing ? sem.warn : sem.calm
                      }}>{missing ? `缺${label}` : `${label} ✓`}</span>
                    )
                  })}
                  {precheck.missing.length > 0 && <span style={{ ...text.faint(), fontSize: 8.5 }}>直接规划也行——Agent 会按上下文推断</span>}
                </div>
              )}

              {/* 发送前透明：本次规划上下文白名单预览（密钥/记忆/终端现场天然不在里面） */}
              <details data-ai-context-preview="" style={{ ...surface.section(), background: paneRecessed(), padding: '7px 10px' }}>
                <summary style={{ ...text.dim(), cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  本次规划会发送什么
                  <span style={{ ...text.faint(), fontSize: 9 }}>
                    {Object.keys(base.sources || {}).length} 来源 · {Object.keys(base.agents || {}).length} Agent · {base.rules?.length || 0} 规则 · {packTemplates.length} 模板
                  </span>
                </summary>
                <div style={{ ...stack, gap: 4, marginTop: SP.sm }}>
                  <span style={{ ...text.faint(), fontSize: 9, lineHeight: 1.5 }}>
                    白名单装配：密钥 / 记忆 / 终端现场不进入上下文；外部卡片与事件文本按不可信纯文本处理。
                  </span>
                  <pre style={{ ...code, maxHeight: 180, overflow: 'auto' }}>{contextPreview}</pre>
                </div>
              </details>

              {/* 规划 Agent 选择（组件态，不持久化）：规划走本机 CLI Agent，不再依赖 LLM 配置 */}
              <div style={row} data-agent-chips="">
                <span style={text.overline()}>规划 Agent</span>
                {(['claude', 'codex'] as PlanAgent[]).map(a => {
                  const rt = runtimes.find((x) => x.id === a)
                  const missing = rt !== undefined && !rt.installed
                  return (
                    <Chip
                      key={a}
                      active={agent === a}
                      title={rt?.installed
                        ? `${AGENT_LABEL[a]} ${rt.version || ''}（${a}）· 本机无头规划，可检查磁盘/仓库`
                        : rt?.error ? `未检测到 ${AGENT_LABEL[a]}：${rt.error}` : `用本机 ${AGENT_LABEL[a]}（${a}）无头规划`}
                      onClick={() => { setAgent(a); setError('') }}
                    >{AGENT_LABEL[a]}{missing ? '（未装）' : ''}</Chip>
                  )
                })}
                <span style={text.faint()}>由本机 CLI Agent 真实规划（可核实磁盘与仓库），不消耗 LLM 配置。</span>
              </div>

              {(() => {
                const rt = runtimes.find((x) => x.id === agent)
                return rt && !rt.installed
                  ? <span style={{ ...text.dim(), color: sem.warn }}>本机未检测到 {AGENT_LABEL[agent]}：{rt.error || '请先安装'}；也可切换另一个 Agent。</span>
                  : null
              })()}
              {missingHint && <span style={{ ...text.dim(), color: sem.warn }}>{missingHint}</span>}
              {contextNote && <span style={text.faint()}>{contextNote}</span>}
              <div style={row}>
                <Button
                  variant="primary"
                  icon={Ico.ai}
                  disabled={reviseRule !== null ? (!problem.trim() || !currentRule) : !requirement.trim()}
                  onClick={() => void startPlan()}
                >{reviseRule !== null ? '生成修订' : '开始规划'}</Button>
                <span style={text.faint()}>校验失败会带 feedback 修复（最多 {MAX_REPAIRS} 轮）；候选必须经向导审查后才会保存。</span>
              </div>
            </div>
          )}

          {/* ===== 规划中：真实过程工作台（任务书 / 现场上下文 / 工作区产出 / 阶段 / 实时 plan.json 预览） ===== */}
          {panel === 'planning' && (
            <div style={stack}>
            <SuperPlanWorkbench
              requirement={reviseRule !== null ? problem : requirement}
              reviseRule={reviseRule}
              agentLabel={AGENT_LABEL[agent]}
              scenario={detectScenario(reviseRule !== null ? problem : requirement)}
              context={{
                sources: Object.keys(base.sources || {}).length,
                agents: Object.keys(base.agents || {}).length,
                rules: base.rules?.length || 0,
                templates: packTemplates.length
              }}
              stages={PLAN_STAGES}
              stage={stage}
              repairRound={repairRound}
              status={status}
              preview={planPreview}
              elapsedMs={planningElapsed}
              turns={turns.length}
              repairReason={repairReason}
              cancelling={cancelling}
              onCancel={() => {
                setCancelling(true)
                island.superAiPlanCancel().then((r) => {
                  if (!r.ok) { setCancelling(false); setStatus(r.error || '取消失败') }
                }).catch(() => setCancelling(false))
              }}
            />
            <SuperPlanTranscript turns={turns} />
            </div>
          )}

          {/* ===== 澄清态：每个问题一行（问题 + 建议 chips 点选即填 + 自由输入）→ 带答案重新规划 ===== */}
          {panel === 'clarify' && clarify && (
            <Card style={stack}>
              <div style={row}>
                <span aria-hidden style={{ width: 22, height: 22, borderRadius: 7, background: promptHero(promptMark(AI_MARK)), display: 'grid', placeItems: 'center', color: accentText(), flex: 'none' }}>
                  <Ico.idea size={12} strokeWidth={2} />
                </span>
                <strong style={text.subtitle()}>先澄清几点再规划</strong>
              </div>
              <span style={text.dim()}>
                这份诉求还缺关键信息（{clarify.questions.map(q => CLARIFY_LABELS[q.key]).join('、')}）。点选建议或自行输入，补全后重新规划。
              </span>
              <div style={{ ...stack, ...surface.group(), padding: `${SP.sm}px ${SP.md}px` }}>
                {clarify.questions.map((q, i) => (
                  <div key={q.key} style={{ ...stack, gap: 6, borderTop: i ? `0.5px solid ${hairline(0.06)}` : undefined, paddingTop: i ? SP.sm : 0 }}>
                    <span style={{ ...text.body(), fontWeight: 650 }}>{q.question}</span>
                    {q.options.length > 0 && (
                      <div style={row}>
                        {q.options.map(op => (
                          <Chip key={op} active={clarify.answers[q.key] === op}
                            onClick={() => setAnswer(q.key, clarify.answers[q.key] === op ? '' : op)}
                          >{op}</Chip>
                        ))}
                      </div>
                    )}
                    <Input value={clarify.answers[q.key] || ''} onChange={v => setAnswer(q.key, v)} placeholder="或自行输入…" />
                  </div>
                ))}
              </div>
              <div style={row}>
                <Button variant="primary" icon={Ico.ai} disabled={!allAnswered} onClick={replanWithAnswers}>带答案重新规划</Button>
                <Button variant="ghost" onClick={replanWithAnswers}>跳过澄清，直接规划</Button>
              </div>
              {!allAnswered && <span style={text.faint()}>每个问题点选一个建议或输入答案；也可跳过——跳过后由模型自行取舍。</span>}
            </Card>
          )}

          {/* ===== 候选态：rationale + 逐行摘要（左缘 3px 标记色条）+ 触发重叠预警 + 动作 ===== */}
          {panel === 'candidate' && cand && (
            <div style={stack}>
              <Card style={stack}>
                <strong style={text.subtitle()}>{cand.revise ? `修订候选 · 原位替换「${cand.replaceRule}」` : '候选链路'}</strong>
                <span style={{ ...text.faint(), fontSize: 9 }}>
                  {AGENT_LABEL[agent]} 规划{cand.repairs > 0 ? ` · 修复 ${cand.repairs} 轮` : ' · 一次通过'} · 用时 {fmtElapsed(planningElapsed)}{cand.plan ? ' · 已生成 Plan IR' : ''}
                </span>
                {cand.rationale && <span style={text.body()}>{cand.rationale}</span>}
                <div style={{
                  ...stack, ...surface.group(), padding: `${SP.sm}px ${SP.md}px`,
                  // 左缘 3px 色条 = AI 面板色彩身份（v21 提示词行做法：一张渐变背景，无额外节点）
                  background: `linear-gradient(90deg, ${aiMark()} 0, ${aiMark()} 3px, transparent 3px), ${fill(2)}`,
                }}>
                  {chainLines(cand.doc, base).map((line, i) => (
                    <span key={i} style={{ ...text.body(), fontSize: FS.small, borderTop: i ? `0.5px solid ${hairline(0.06)}` : undefined, paddingTop: i ? SP.xs : 0, paddingLeft: 1 }}>{line}</span>
                  ))}
                </div>
                {cand.plan && (
                  <div style={{ ...stack, gap: 4, ...surface.inset(), padding: '7px 9px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                      {planFlowOrder(cand.plan).map((n, i) => (
                        <Fragment key={n.id}>
                          {i > 0 && <span style={{ color: ink(4), fontSize: FS.tiny, flex: 'none' }}>→</span>}
                          <span title={`${n.kind}${n.executor?.agentId ? ` · ${n.executor.agentId}` : ''}`} style={{
                            fontSize: FS.tiny, fontWeight: 650, padding: '1px 7px', borderRadius: R.sm, flex: 'none',
                            background: n.kind === 'evaluator' ? semBg(sem.calm, 0.12) : fill(2),
                            color: n.kind === 'evaluator' ? sem.calm : ink(2)
                          }}>{n.label}</span>
                        </Fragment>
                      ))}
                    </div>
                    <span style={{ ...text.faint(), fontSize: FS.tiny }}>
                      策略 {cand.plan.policy.trust} · 审批 {cand.plan.policy.approval} · 失败 {cand.plan.policy.failureMode} · 验收 {cand.plan.evaluation.checks.length} 项 · {cand.plan.compiledArtifacts?.length ? '已编译入库' : '已通过编译闸'}
                    </span>
                  </div>
                )}
                {cand.plan && (
                  <details style={{ ...surface.section(), background: paneRecessed(), padding: '6px 10px' }}>
                    <summary style={{ ...text.dim(), cursor: 'pointer' }}>计划图（只读 · 节点/边/并行分支）</summary>
                    <div style={{ marginTop: SP.sm }}>
                      <SuperPlanGraph plan={cand.plan} />
                    </div>
                  </details>
                )}
                {cand.note && <span style={{ ...text.dim(), color: sem.warn }}>ℹ️ {cand.note}</span>}
                {cand.planId && (
                  <span style={text.faint()} title="计划已按 revision 记入计划库；保存/部署前以此版本审阅">
                    计划 {cand.planId} · rev {cand.planRevision} · #{cand.planHash}
                  </span>
                )}
                {cand.plan && (
                  <details style={{ ...surface.section(), background: paneRecessed(), padding: '6px 10px' }}>
                    <summary style={{ ...text.dim(), cursor: 'pointer' }}>验证与策略（Plan IR）</summary>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: SP.sm }}>
                      <span style={{ ...text.faint(), fontSize: 9 }}>
                        信任 {cand.plan.policy.trust} · 审批 {cand.plan.policy.approval} · 失败 {cand.plan.policy.failureMode}
                        {cand.plan.policy.timeoutMs ? ` · 超时 ${Math.round(cand.plan.policy.timeoutMs / 1000)}s` : ''}
                        {cand.plan.policy.budget ? ` · 预算 ${cand.plan.policy.budget.tokens ?? '—'} tokens` : ''}
                      </span>
                      {cand.plan.evaluation.checks.length === 0 ? (
                        <span style={{ ...text.faint(), fontSize: 9 }}>没有验收检查（仅人工签收）</span>
                      ) : cand.plan.evaluation.checks.map((c) => (
                        <span key={c.id} style={{ ...text.mono(9), color: ink(3) }}>
                          {c.kind}{c.target ? ` · ${c.target}` : ''}{c.required === false ? '（非阻塞）' : ''}
                        </span>
                      ))}
                    </div>
                  </details>
                )}
                {cand.plan && (
                  <details style={{ ...surface.section(), background: paneRecessed(), padding: '6px 10px' }}>
                    <summary style={{ ...text.dim(), cursor: 'pointer' }}>完整计划 JSON（Plan IR · 只读）</summary>
                    <pre style={{ ...code, marginTop: SP.sm, maxHeight: 220, overflow: 'auto' }}>{JSON.stringify(cand.plan, null, 2)}</pre>
                  </details>
                )}
                <details style={{ ...surface.section(), background: paneRecessed(), padding: '6px 10px' }}>
                  <summary style={{ ...text.dim(), cursor: 'pointer' }}>候选规则 JSON（将要保存的内容）</summary>
                  <pre style={{ ...code, marginTop: SP.sm, maxHeight: 220, overflow: 'auto' }}>{prettyChain(cand.doc)}</pre>
                </details>
                {cand.planDiff && (cand.planDiff.added.length + cand.planDiff.removed.length + cand.planDiff.ruleChanged.length + cand.planDiff.policyChanged.length) > 0 && (
                  <span style={{ ...text.faint(), fontSize: FS.tiny }}>
                    较上一版：
                    {cand.planDiff.added.length > 0 && ` 新增节点 ${cand.planDiff.added.length}`}
                    {cand.planDiff.removed.length > 0 && ` 删除节点 ${cand.planDiff.removed.length}`}
                    {cand.planDiff.ruleChanged.length > 0 && ` 规则变更 ${cand.planDiff.ruleChanged.join('、')}`}
                    {cand.planDiff.policyChanged.length > 0 && ` ${cand.planDiff.policyChanged.join('、')}变化`}
                  </span>
                )}
                {cand.bundle ? (
                  <>
                    <SuperPlanBundleReview bundle={cand.bundle} base={base} verify={cand.bundle.verify ?? cand.doc.verify} onEdit={(rules) => { void editBundle(rules) }} />
                    <details style={{ ...surface.section(), background: paneRecessed(), padding: '6px 10px' }}>
                      <summary style={{ ...text.dim(), cursor: 'pointer' }}>验收配置（整批共用 · 保存前可改）</summary>
                      <div style={{ marginTop: SP.sm }}>
                        <SuperCandidateVerify verify={cand.bundle.verify ?? cand.doc.verify} onApply={(cfg) => { void applyCandidateVerify(cfg) }} />
                      </div>
                    </details>
                  </>
                ) : (
                  <>
                <SuperPlanRisk rule={cand.doc.rules[0]} verify={cand.doc.verify} base={base} />
                <details style={{ ...surface.section(), background: paneRecessed(), padding: '6px 10px' }}>
                  <summary style={{ ...text.dim(), cursor: 'pointer' }}>验收配置（保存前可改）</summary>
                  <div style={{ marginTop: SP.sm }}>
                    <SuperCandidateVerify
                      verify={cand.doc.verify}
                      onApply={(cfg) => { void applyCandidateVerify(cfg) }}
                    />
                  </div>
                </details>
                <SuperPlanSimulation rule={cand.doc.rules[0]} verify={cand.doc.verify} base={base} />
                  </>
                )}
                <SuperPlanTranscript turns={turns} />
                {overlaps.length > 0 && (
                  <div style={{ ...stack, gap: 4, background: semBg(sem.warn, 0.1), borderRadius: R.md, padding: '7px 10px' }}>
                    {overlaps.map((o, i) => (
                      <span key={i} style={{ ...text.dim(), color: sem.warn, fontWeight: 600 }}>
                        ⚠️ 与规则「{o.rule}」的触发重叠：{o.detail}——同一事件可能被多条规则同时接住，保存前建议错开触发或合并。
                      </span>
                    ))}
                  </div>
                )}
                {cand.revise && diffRows.length > 0 && (
                  <div data-ai-diff="" style={{ ...stack, gap: 4, ...surface.section(), padding: 10 }}>
                    <span style={text.overline()}>变更字段 {diffRows.length} 个（相对已存「{cand.replaceRule}」）</span>
                    {diffRows.map(d => (
                      <span key={d.field} style={{ ...text.body(), fontSize: FS.small }}>
                        <strong style={text.subtitle()}>{d.field}</strong>（{d.from} → {d.to}）
                      </span>
                    ))}
                    {unchangedFields.length > 0 && (
                      <details>
                        <summary style={{ ...text.faint(), cursor: 'pointer' }}>其余 {unchangedFields.length} 个字段未变更（展开核对）</summary>
                        <span style={text.faint()}>{unchangedFields.join('、')}</span>
                      </details>
                    )}
                  </div>
                )}
                {cand.revise && diffRows.length === 0 && (
                  <span style={text.faint()}>与已存规则逐字段对比：没有检测到字段变更——请回输入态把问题描述写得更具体。</span>
                )}
                <span style={text.faint()}>
                  {cand.bundle
                    ? `审阅确认后一次性合并保存 ${cand.bundle.rules.length} 条规则；任一条冲突则整批不落盘。`
                    : cand.revise
                      ? '保存时按 replaceRule 语义原位替换同名规则（位置不变、不追加）；旧验证门配置跟随处理。'
                      : '「在向导中打开」进入既有五步审查保存流；AI 没有绕过审查的保存路径。'}
                  {cand.repairs > 0 ? `（本次经 ${cand.repairs} 轮自动修复通过校验）` : '（已通过链路校验）'}
                </span>
              </Card>

              {autoRunBlock(cand.revise ? '修订保存成功后（替代原规则）同样按此设置行动。' : '向导里完成「审查并保存」后按此设置行动。')}

              <div style={row}>
                {cand.bundle ? (
                  <Button variant={bundleArmed ? 'warn' : 'primary'} icon={bundleArmed ? Ico.approval : Ico.ai} disabled={saving} onClick={() => void doSaveBundle()}>
                    {saving ? '正在合并保存…' : bundleArmed ? `确认合并保存 ${cand.bundle.rules.length} 条` : `合并保存 ${cand.bundle.rules.length} 条规则…`}
                  </Button>
                ) : null}
                {cand.revise ? (
                  <Button variant={saveArmed ? 'warn' : 'primary'} icon={saveArmed ? Ico.approval : Ico.ai} disabled={saving} onClick={() => void doSaveReplace()}>
                    {saving ? '正在保存…' : saveArmed ? `确认替换「${cand.replaceRule}」` : '保存修订（原位替换）…'}
                  </Button>
                ) : null}
                {!cand.bundle && (
                  <Button variant={cand.revise ? 'tinted' : 'primary'} onClick={toWizard}>在向导中打开</Button>
                )}
                <Button variant="ghost" onClick={() => { void copyPlanSummary() }} title="复制计划摘要（计划版本/规则/验收），可粘贴到飞书、工单或 PR；不会自动外发">复制摘要</Button>
                <Button variant="ghost" disabled={saving} onClick={() => {
                  if (cand?.planId && cand.planRevision) void island.superPlanMark(cand.planId, cand.planRevision, 'discarded').catch(() => { /* 状态写失败不影响交互 */ })
                  settleSession('discarded'); setCand(null); resetTurns(); setPanel('input')
                }}>重新规划</Button>
              </div>
              {copyHint && <span style={{ ...text.faint(), fontSize: 9 }}>{copyHint}</span>}
              {saveArmed && <span style={{ ...text.dim(), color: sem.warn }}>再点一次确认：将用候选替换已保存的「{cand.replaceRule}」，其余规则不动。</span>}
              {bundleArmed && <span style={{ ...text.dim(), color: sem.warn }}>再点一次确认：将一次性合并保存 {cand.bundle?.rules.length || 0} 条规则；任一条冲突则整批不落盘。</span>}
            </div>
          )}

          {/* ===== 已交给向导：等审查保存 ===== */}
          {panel === 'await' && cand && (
            <Card style={stack}>
              <strong style={text.subtitle()}>候选已交给链路向导</strong>
              <span style={text.body()}>在向导里逐步核对（触发 / Agent / 目录 / 任务 / 后续），「审查并保存」通过后才写入规则。</span>
              <span style={text.dim()}>
                {autoRun ? '保存成功后将自动试跑一轮（真实执行）。' : '未开启自动试跑——保存后请到循环分区手动试跑。'}
              </span>
              <span style={{ ...text.dim(), color: sem.warn }}>⚠️ 自动试跑会真实执行一轮，消耗资源。</span>
              <div style={row}>
                <Button onClick={() => { setSaveArmed(false); setPanel('candidate') }}>返回候选</Button>
                <span style={text.faint()}>向导保存命中这条候选时，面板会自动接手（试跑 → 结论卡）。</span>
              </div>
            </Card>
          )}

          {/* ===== 试跑中：轮询状态 ===== */}
          {panel === 'watch' && watch && (
            <Card style={stack}>
              <strong style={text.subtitle()}>自动试跑 · 「{watch.rule}」</strong>
              <span style={text.body()} role="status">{watch.note}</span>
              <span style={text.faint()}>每 5 秒查一次快照，最多等 360 秒；这一轮会真实执行（消耗 token 与时间）。</span>
            </Card>
          )}

          {/* ===== 结论卡（精修）：outcome 大图标 + meta pills + 证据/失败分块 + AI 诊断 ===== */}
          {panel === 'done' && result && (() => {
            const ol = outcomeLabel(result.item, result.timeout, savedOnly)
            const iconBg = ol.tone === 'calm' ? semBg(sem.calm, 0.16) : ol.tone === 'wait' ? semBg(sem.run, 0.14) : semBg(sem.warn, 0.16)
            const sameRuleDiag = diag && diag.rule === result.rule
            return (
              <div style={stack}>
                <Card style={stack}>
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                    <span aria-hidden style={{ width: 34, height: 34, borderRadius: 11, background: iconBg, display: 'grid', placeItems: 'center', fontSize: 17, flex: 'none' }}>{ol.icon}</span>
                    <div style={{ ...stack, gap: 3, flex: 1, minWidth: 0 }}>
                      <strong style={text.subtitle()}>结论 · 「{result.rule}」</strong>
                      <span style={{ ...text.body(), fontWeight: 650 }}>{ol.title}</span>
                    </div>
                  </div>
                  {result.item && (
                    <div style={row}>
                      <span style={metaPill}>{result.item.tokens == null ? 'tokens 未上报' : `${result.item.tokens.toLocaleString('zh-CN')} tokens`}</span>
                      <span style={metaPill}>{result.item.costUsd == null ? 'cost 未上报' : `$${result.item.costUsd.toFixed(4)}`}</span>
                      {result.item.finishedAt && runStartRef.current > 0 && (
                        <span style={metaPill}>耗时 ≈{Math.max(1, Math.round((result.item.finishedAt - runStartRef.current) / 1000))}s</span>
                      )}
                      {result.item.finishedAt && <span style={metaPill}>结束 {new Date(result.item.finishedAt).toLocaleString('zh-CN')}</span>}
                    </div>
                  )}
                  {result && onOpenTerminalRun && (
                    <div style={row}>
                      <Button sm icon={Ico.term} title="在终端分区以只读视图查看这一轮的输出摘要（不执行任何内容）"
                        onClick={() => {
                          const lines = [
                            `规则：${result.rule}`,
                            `结论：${ol.title}`,
                            result.item ? `tokens：${result.item.tokens == null ? '未上报' : result.item.tokens.toLocaleString('zh-CN')}${result.item.costUsd != null ? ` · cost $${result.item.costUsd.toFixed(4)}` : ''}` : '',
                            result.runError ? `失败：${result.runError}` : (result.item?.summary ? `摘要：${result.item.summary}` : ''),
                            ...(evidence?.data?.commands || []).map((c) => `验证：${c.command} → exit ${c.exitCode}${c.outputTail ? ` · ${trunc(c.outputTail, 120)}` : ''}`),
                            result.warn ? `提示：${result.warn}` : '',
                            result.tip ? `建议：${result.tip}` : ''
                          ].filter(Boolean)
                          onOpenTerminalRun(`AI 编排试跑 · ${result.rule}`, lines.join('\n'))
                        }}
                      >在终端查看</Button>
                      <span style={text.faint()}>输出摘要以终端只读视图呈现，不执行任何内容</span>
                    </div>
                  )}
                  {result.runError ? (
                    <div style={{ ...stack, gap: 4, background: semBg(sem.danger, 0.1), borderRadius: R.md, padding: '7px 10px' }}>
                      <span style={text.overline()}>失败信息</span>
                      <span style={{ ...text.body(), color: sem.warn }}>试跑未能提交：{result.runError}</span>
                      <span style={text.faint()}>规则本身可能已保存成功；请到循环分区核对该规则的状态。</span>
                    </div>
                  ) : (
                    result.item?.summary && <span style={text.body()}>{trunc(result.item.summary, 300)}</span>
                  )}
                  {result.item && (
                    <div style={row}>
                      {!evidence && <Button sm onClick={() => void loadEvidence()}>查看验证证据</Button>}
                      {evidence?.loading && <span style={text.faint()} role="status">正在读取证据…</span>}
                      {evidence?.error && (
                        <>
                          <span style={{ ...text.faint(), color: sem.warn }}>{evidence.error}</span>
                          <Button sm onClick={() => void loadEvidence()}>重试</Button>
                        </>
                      )}
                    </div>
                  )}
                  {evidence?.data && (
                    <div style={{ ...stack, gap: 5, ...surface.section(), padding: 10 }}>
                      <span style={text.overline()}>验证证据</span>
                      <span style={text.dim()}>
                        验证：{evidence.data.state === 'pass' ? '✅ 通过' : evidence.data.state === 'fail' ? '❌ 未通过' : '⏭️ 跳过'}{evidence.data.reason ? `（${evidence.data.reason}）` : ''}
                      </span>
                      {(evidence.data.commands || []).map((c, i) => (
                        <span key={i} style={{ ...text.mono(FS.tiny), color: c.exitCode === 0 ? ink(2) : sem.danger }}>`{c.command}` → 退出码 {c.exitCode}{c.outputTail ? ` · ${trunc(c.outputTail, 120)}` : ''}</span>
                      ))}
                      {evidence.data.git?.used && evidence.data.git.worktree && (
                        <span style={text.faint()}>git 窗口：未提交改动 {evidence.data.git.worktree.files} 个文件（+{evidence.data.git.worktree.added}/−{evidence.data.git.worktree.removed}）</span>
                      )}
                    </div>
                  )}
                  {runFailed && !sameRuleDiag && (
                    <div style={row}>
                      <Button sm icon={Ico.brain} disabled={!wsRef.current}
                        title={!wsRef.current ? '诊断由规划 Agent 在本次规划工作区里完成；请先在本面板规划或修订一次' : '把失败信息与运行证据交给本机规划 Agent 复盘，给出下一步建议'}
                        onClick={() => void runDiagnose()}
                      >AI 诊断</Button>
                      {!wsRef.current && <span style={text.faint()}>需要本次会话的规划工作区（重新规划或修订一次即可）。</span>}
                    </div>
                  )}
                  {result.warn && <span style={{ ...text.dim(), color: sem.warn }}>{result.warn}</span>}
                  {result.tip && <span style={{ ...text.dim(), color: accentText() }}>{result.tip}</span>}
                </Card>

                {/* ===== AI 诊断卡：诊断 + 建议 +（可选修订提示）→ 一键预填修订态问题框 ===== */}
                {sameRuleDiag && (
                  <Card style={stack}>
                    <div style={row}>
                      <span aria-hidden style={{ width: 22, height: 22, borderRadius: 7, background: promptHero(promptMark(AI_MARK)), display: 'grid', placeItems: 'center', color: accentText(), flex: 'none' }}>
                        <Ico.brain size={12} strokeWidth={2} />
                      </span>
                      <strong style={text.subtitle()}>AI 诊断</strong>
                    </div>
                    {diag.loading && <span style={text.body()} role="status">正在把失败信息交给规划 Agent 复盘…</span>}
                    {diag.error && (
                      <div style={stack}>
                        <span style={{ ...text.dim(), color: sem.warn }}>{diag.error}</span>
                        {wsRef.current && (
                          <div style={row}>
                            <Button sm icon={Ico.refresh} onClick={() => void runDiagnose()}>重试诊断</Button>
                          </div>
                        )}
                      </div>
                    )}
                    {diag.info && (
                      <>
                        <div style={{ ...stack, gap: 4, ...surface.section(), padding: 10 }}>
                          <span style={text.overline()}>诊断</span>
                          <span style={text.body()}>{diag.info.diagnosis}</span>
                        </div>
                        <div style={{ ...stack, gap: 4, ...surface.section(), padding: 10 }}>
                          <span style={text.overline()}>下一步建议</span>
                          <span style={text.body()}>{diag.info.suggestion}</span>
                          {diag.info.reviseHint && <span style={text.dim()}>修订提示：{diag.info.reviseHint}</span>}
                        </div>
                        <div style={row}>
                          <Button variant="primary" icon={Ico.edit} onClick={applyDiagRevise}>按建议生成修订</Button>
                        </div>
                      </>
                    )}
                  </Card>
                )}

                <div style={row}>
                  <Button variant="tinted" icon={Ico.edit} onClick={() => enterRevise(result.rule)}>描述问题继续优化</Button>
                  <Button onClick={closePanel}>关闭</Button>
                </div>
                <span style={text.faint()}>继续优化会以当前已保存的规则为上下文生成修订候选，保存时原位替换。</span>
              </div>
            )})()}
        </div>
      </div>
    </div>
  )
}
