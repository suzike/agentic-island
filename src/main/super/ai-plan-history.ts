// AI 编排会话历史数据层：每次「规划开始」记一条（status=running），随规划流程推进到终态
// （saved=规则已保存 / discarded=用户放弃 / failed=规划失败）；候选态产生时把 plan.json 原文
// （planText，≤64KB 截断）挂到 running 会话上，「继续优化/重新打开」凭它恢复候选态。
// 存储 userData/super/ai-plan-history.json，环形上限 50 条（超出丢最旧）。只做记录，不参与任何
// 编排决策——写失败绝不阻塞规划主流程（渲染层 fire-and-forget，主进程 handler 也永不抛错）。
// raw-node 可载（scripts/test-ai-plan-history.ts 直跑）：顶层只 import node 内置，无参数属性；
// 时间经依赖注入（options.now），测试用它控制排序而无需真实等待。原子落盘 tmp+rename，
// 内存与磁盘永不分离（UserPresetsStore 同款 commit 骨架）。
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'

export type AiPlanAgent = 'claude' | 'codex'
/** running=规划进行中（瞬态，进程重启后残留如实展示）；其余为终态。 */
export type AiPlanSessionStatus = 'running' | 'saved' | 'discarded' | 'failed'

/** 一条规划会话：requirement 是用户可读的诉求原文（非装配后的长任务书）。 */
export type AiPlanSession = {
  id: string
  at: number
  requirement: string
  agent: AiPlanAgent
  status: AiPlanSessionStatus
  /** 保存成功时的规则名（新建链与修订都填）；未保存的会话没有。 */
  ruleName?: string
  /** 保存成功时候选的规划说明（rationale，供「继续优化」回看取舍）。 */
  rationale?: string
  /**
   * 候选态产生时随会话存的 plan.json 原文（≤64KB 截断保护）——「继续优化/重新打开」凭它直接恢复
   * 候选态，不再依赖岛重启前的组件状态。只在 running 态可挂（候选已产生、终态未定），终态落定后
   * 不可改写（cleanSession 载入时同样按上限截断）。
   */
  planText?: string
}

/** 写方法统一返回：成功带受影响记录；失败带中文 error、永不抛错。 */
export type AiPlanHistoryWriteResult = { ok: boolean; session?: AiPlanSession; error?: string }

export const AI_PLAN_HISTORY_LIMITS = { sessionsMax: 50, requirementMax: 2000, rationaleMax: 600, ruleNameMax: 200, planTextMax: 64 * 1024 } as const

const TERMINAL: readonly AiPlanSessionStatus[] = ['saved', 'discarded', 'failed']

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const str = (v: unknown, max: number): string => {
  const s = typeof v === 'string' ? v.trim() : ''
  return s ? s.slice(0, max) : ''
}
const agentOf = (v: unknown): AiPlanAgent | null => (v === 'claude' || v === 'codex' ? v : null)
const statusOf = (v: unknown): AiPlanSessionStatus | null => {
  if (v === 'running' || v === 'saved' || v === 'discarded' || v === 'failed') return v
  return null
}

/**
 * 载入容错：未知/残留 running 的 status 一律归为 failed——running 只应存在于规划进行中的内存态，
 * 落盘文件里出现它意味着进程中途消失（崩溃/被杀），那次规划没走到终态，按「没成」展示最诚实。
 */
const cleanSession = (e: unknown): AiPlanSession | null => {
  if (!isObj(e) || typeof e.id !== 'string' || !e.id) return null
  const requirement = str(e.requirement, AI_PLAN_HISTORY_LIMITS.requirementMax)
  const agent = agentOf(e.agent)
  if (!requirement || !agent) return null
  const status = statusOf(e.status) === 'running' ? 'failed' : (statusOf(e.status) ?? 'failed')
  const ruleName = str(e.ruleName, AI_PLAN_HISTORY_LIMITS.ruleNameMax)
  const rationale = str(e.rationale, AI_PLAN_HISTORY_LIMITS.rationaleMax)
  const planText = str(e.planText, AI_PLAN_HISTORY_LIMITS.planTextMax)
  return {
    id: e.id,
    at: num(e.at),
    requirement,
    agent,
    status,
    ...(ruleName ? { ruleName } : {}),
    ...(rationale ? { rationale } : {}),
    ...(planText ? { planText } : {})
  }
}

export class AiPlanHistoryStore {
  private readonly filePath: string
  private readonly now: () => number
  private sessions: AiPlanSession[] = []

  constructor(filePath: string, options: { now?: () => number } = {}) {
    this.filePath = filePath
    this.now = options.now ?? Date.now
  }

  /** 启动/首次访问调用一次。坏 JSON / 非对象 / 坏条目逐条跳过，永不抛错。 */
  load(): void {
    let raw: unknown
    try {
      raw = JSON.parse(readFileSync(this.filePath, 'utf8'))
    } catch {
      this.sessions = []
      return
    }
    if (!isObj(raw) || !Array.isArray(raw.sessions)) {
      this.sessions = []
      return
    }
    this.sessions = raw.sessions.map(cleanSession).filter((s): s is AiPlanSession => !!s).slice(-AI_PLAN_HISTORY_LIMITS.sessionsMax)
  }

  /** 全表，最新在前（at 倒序；并列时按 id 兜底保证次序稳定）。 */
  list(): AiPlanSession[] {
    return [...this.sessions].sort((a, b) => (b.at - a.at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  }

  /** 规划开始：status=running；id 形如 aph-<毫秒时间戳>-<4 位随机>；超出 50 条环形丢最旧。 */
  start(input: { requirement: unknown; agent: unknown }): AiPlanHistoryWriteResult {
    return this.commit(() => {
      const requirement = str(input?.requirement, AI_PLAN_HISTORY_LIMITS.requirementMax)
      const agent = agentOf(input?.agent)
      if (!requirement) return { ok: false as const, error: `需求描述需去空白后 1~${AI_PLAN_HISTORY_LIMITS.requirementMax} 字` }
      if (!agent) return { ok: false as const, error: 'agent 必须是 claude 或 codex' }
      const session: AiPlanSession = { id: `aph-${this.now()}-${randomBytes(2).toString('hex')}`, at: this.now(), requirement, agent, status: 'running' }
      this.sessions = [...this.sessions, session].slice(-AI_PLAN_HISTORY_LIMITS.sessionsMax)
      return { ok: true as const, session }
    })
  }

  /**
   * 更新一条会话：带 status（saved/discarded/failed 终态）推进终局，planText/ruleName/rationale 可随终态一并落；
   * 不带 status 是「候选态挂 plan」——把 plan.json 原文（planText）随 running 会话存下，
   * 「继续优化/重新打开」凭它直接恢复候选态。已终态的会话不再改写：带 status 幂等返回原记录，
   * 不带 status 只读确认（planText 不落盘）。
   */
  update(id: unknown, patch: { status?: unknown; ruleName?: unknown; rationale?: unknown; planText?: unknown }): AiPlanHistoryWriteResult {
    return this.commit(() => {
      const key = typeof id === 'string' ? id : ''
      const prev = this.sessions.find((s) => s.id === key)
      if (!prev) return { ok: false as const, error: '没有找到这条会话，可能已被环形上限挤出' }
      const planTextRaw = patch?.planText === undefined ? '' : str(patch.planText, AI_PLAN_HISTORY_LIMITS.planTextMax)
      const planText = planTextRaw || prev.planText
      if (patch?.status === undefined) {
        if (prev.status !== 'running') return { ok: true as const, session: prev } // 已终态：幂等返回，不覆盖
        if (planText === prev.planText) return { ok: true as const, session: prev } // 没变化就不写盘
        const updated: AiPlanSession = { ...prev, ...(planText ? { planText } : {}) }
        this.sessions = this.sessions.map((s) => (s.id === key ? updated : s))
        return { ok: true as const, session: updated }
      }
      const status = statusOf(patch.status)
      if (!status || !TERMINAL.includes(status)) return { ok: false as const, error: 'status 必须是 saved / discarded / failed' }
      if (prev.status !== 'running') return { ok: true as const, session: prev } // 已终态：幂等返回，不覆盖
      const ruleName = patch?.ruleName === undefined ? prev.ruleName : str(patch.ruleName, AI_PLAN_HISTORY_LIMITS.ruleNameMax)
      const rationale = patch?.rationale === undefined ? prev.rationale : str(patch.rationale, AI_PLAN_HISTORY_LIMITS.rationaleMax)
      const updated: AiPlanSession = { ...prev, status, ...(ruleName ? { ruleName } : {}), ...(rationale ? { rationale } : {}), ...(planText ? { planText } : {}) }
      this.sessions = this.sessions.map((s) => (s.id === key ? updated : s))
      return { ok: true as const, session: updated }
    })
  }

  // 写骨架同 UserPresetsStore：内存变更 → tmp+rename 原子落盘；落盘失败回滚内存并转 {ok:false}。
  private commit(mutate: () => AiPlanHistoryWriteResult): AiPlanHistoryWriteResult {
    const prev = this.sessions
    try {
      const result = mutate()
      if (!result.ok) return result
      const tmp = `${this.filePath}.${randomUUID()}.tmp`
      try {
        mkdirSync(dirname(this.filePath), { recursive: true })
        writeFileSync(tmp, JSON.stringify({ version: 1, sessions: this.sessions }), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
        renameSync(tmp, this.filePath)
      } finally {
        try { unlinkSync(tmp) } catch { /* rename 已完成，或临时文件尚未创建 */ }
      }
      return result
    } catch (e) {
      this.sessions = prev
      return { ok: false, error: `会话历史未落盘（${(e as NodeJS.ErrnoException).code || '写入失败'}）；请检查 userData/super/ 目录` }
    }
  }
}
