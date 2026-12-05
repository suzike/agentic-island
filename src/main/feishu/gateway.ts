// 飞书远程审批 · 网关：把岛内挂起的 Agent/Plan 审批推成飞书卡片，并消费 card.action.trigger。
// 安全边界：
// - 配置/状态/审计都在 userData/feishu 下；不存任何 token（认证由 lark-cli 持有）。
// - 卡片动作必须同时匹配：已发送的 requestId + 一次性 nonce + 操作人 open_id 白名单 + event_id 去重。
// - 本地裁决仍由 AgentsStore 权威执行；飞书只是第二入口，重复/过期动作只回执，不重复放行。
// - CLI 缺失/认证失败/发送失败一律降级为状态错误，绝不阻塞或影响岛内审批。

import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomBytes } from 'node:crypto'
import type { FeishuApprovalConfig, FeishuApprovalStatus, FeishuApprovalTestResult } from '../../shared/protocol'
// raw-node 直载要求显式 .ts 扩展名
import { buildFeishuAgentApprovalCard, buildFeishuRuleCard, buildFeishuTestCard, parseFeishuActionValue, type FeishuRuleAction } from './card.ts'
import { DEFAULT_FEISHU_CONFIG, feishuConfigErrors, feishuConfigWarning, feishuOperatorAllowed, normalizeFeishuConfig } from './config.ts'
import type { ChildHandle, FeishuWhoami } from './cli'
import { APPROVAL_DANGER_RE } from '../approval-policy.ts'

export interface FeishuApprovalSource {
  requestId: string
  agentId: string
  tool: string
  proj: string
  cwd?: string
  command?: string
  detail?: string
  isPlan: boolean
  createdAt?: number
}

export interface FeishuRuleAlert {
  provider: string
  rule: string
  reason: string
  paused: boolean
  grade: 'A' | 'B' | 'C' | 'D' | null
}

export interface FeishuCliPort {
  available: boolean
  version(): Promise<string | null>
  whoami(): Promise<FeishuWhoami | null>
  authStatus?(): Promise<FeishuWhoami | null>
  refresh?(): void
  sendCard(cfg: FeishuApprovalConfig, card: Record<string, unknown>, opts?: { dryRun?: boolean; idempotencyKey?: string }): Promise<{ ok: boolean; messageId: string | null; raw: string; error?: string }>
  sendText(cfg: FeishuApprovalConfig, text: string, opts?: { dryRun?: boolean; idempotencyKey?: string }): Promise<{ ok: boolean; messageId: string | null; raw: string; error?: string }>
  /** 更新已发卡片（去掉按钮 / 标记已处理） */
  patchCard?(cfg: FeishuApprovalConfig, messageId: string, card: Record<string, unknown>): Promise<{ ok: boolean; error?: string }>
  /** 预检卡片动作回调是否已订阅（--dry-run，不起长连接） */
  consumePrecheck?(): Promise<{ ok: boolean; detail?: string; hint?: string } | null>
  consumeActions(onEvent: (event: unknown) => void, onDiag?: (line: string) => void): ChildHandle | null
}

interface SentCard {
  nonce: string
  messageId: string | null
  at: number
  agentId: string
  tool: string
  proj?: string
  isPlan: boolean
  /** 危险命令不在飞书直接放行：必须回桌面端二次确认 */
  danger?: boolean
  /** 配置代次：收件人/白名单/展示开关变化后旧卡立即失效 */
  gen: number
  handledAt?: number
  /** 已把卡片改成"已处理"状态（防重复 patch） */
  resolvedAt?: number
}

interface PendingCard { nonce: string; at: number; gen: number }

interface RuleCard {
  nonce: string
  at: number
  gen: number
  provider: string
  rule: string
  handledAt?: number
  action?: 'pause' | 'resume' | 'run'
}

interface GatewayState {
  version: 1
  /** 每次保存配置递增；旧卡动作与旧 pending 都不再生效 */
  generation: number
  sent: Record<string, SentCard>
  pending: Record<string, PendingCard>
  rules: Record<string, RuleCard>
  seen: Record<string, number>
  handled: number
}

export interface FeishuApprovalGatewayOptions {
  cli: FeishuCliPort
  configPath: string
  statePath: string
  auditPath: string
  readApprovals: () => FeishuApprovalSource[]
  decide: (requestId: string, decision: 'allow' | 'deny', reason?: string) => boolean
  /** 规则异常/暂停卡：读当前需要关注的规则 */
  readRuleAlerts?: () => FeishuRuleAlert[]
  /** 规则动作（暂停/恢复/运行）：只走本机运行时 HTTP/既有通道 */
  ruleAction?: (provider: string, rule: string, action: 'pause' | 'resume' | 'run') => Promise<{ ok: boolean; error?: string }>
  now?: () => number
  onStatus?: (s: FeishuApprovalStatus) => void
}

const EMPTY_STATE: GatewayState = { version: 1, generation: 1, sent: {}, pending: {}, rules: {}, seen: {}, handled: 0 }
const MAX_SEEN = 1000
const SEEN_TTL = 7 * 24 * 3_600_000
const SENT_TTL = 24 * 3_600_000
/** 新审批先给桌面端 10s 处理窗口：人在电脑前通常直接批了，不必再推飞书。 */
const PUSH_GRACE_MS = 10_000

const writeAtomic = async (path: string, text: string): Promise<void> => {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}-${randomBytes(3).toString('hex')}.tmp`
  await writeFile(tmp, text, 'utf8')
  await rename(tmp, path)
}

const readJson = async <T>(path: string, fallback: T): Promise<T> => {
  try {
    const raw = JSON.parse(await readFile(path, 'utf8')) as unknown
    return raw && typeof raw === 'object' ? raw as T : fallback
  } catch { return fallback }
}

export class FeishuApprovalGateway {
  private cli: FeishuCliPort
  private configPath: string
  private statePath: string
  private auditPath: string
  private readApprovals: () => FeishuApprovalSource[]
  private decideFn: (requestId: string, decision: 'allow' | 'deny', reason?: string) => boolean
  private readRuleAlerts?: () => FeishuRuleAlert[]
  private ruleActionFn?: (provider: string, rule: string, action: 'pause' | 'resume' | 'run') => Promise<{ ok: boolean; error?: string }>
  private now: () => number
  private onStatus?: (s: FeishuApprovalStatus) => void

  private config: FeishuApprovalConfig = { ...DEFAULT_FEISHU_CONFIG }
  private state: GatewayState = { ...EMPTY_STATE, sent: {}, pending: {}, rules: {}, seen: {} }
  private errors: string[] = []
  private version: string | null = null
  private whoami: FeishuWhoami | null = null
  /** 卡片动作回调是否可用；null=未探测。未订阅时卡片不渲染按钮，避免"点了没反应" */
  private callbackReady: boolean | null = null
  private callbackDetail: string | null = null
  private callbackHint: string | null = null
  /** 岛是否展开（默认按展开处理：启动瞬间不急于推卡） */
  private islandVisible = true
  private running = false
  private pollTimer: NodeJS.Timeout | null = null
  private restartTimer: NodeJS.Timeout | null = null
  private consumeChild: ChildHandle | null = null
  private consumeRestartMs = 3000
  private lastPollAt: number | null = null
  private lastEventAt: number | null = null
  private lastProbeAt = 0
  private handled = 0
  private nextAttempt = new Map<string, number>()
  private nextRuleAttempt = new Map<string, number>()
  private active = new Set<string>()
  private syncing = false
  private probing: Promise<void> | null = null
  private stateWrite: Promise<void> = Promise.resolve()

  constructor(opts: FeishuApprovalGatewayOptions) {
    this.cli = opts.cli
    this.configPath = opts.configPath
    this.statePath = opts.statePath
    this.auditPath = opts.auditPath
    this.readApprovals = opts.readApprovals
    this.decideFn = opts.decide
    this.readRuleAlerts = opts.readRuleAlerts
    this.ruleActionFn = opts.ruleAction
    this.now = opts.now || Date.now
    this.onStatus = opts.onStatus
  }

  async load(): Promise<void> {
    this.config = normalizeFeishuConfig(await readJson<unknown>(this.configPath, null))
    const s = await readJson<GatewayState>(this.statePath, EMPTY_STATE)
    this.state = {
      version: 1,
      generation: Number.isSafeInteger(s.generation) && s.generation > 0 ? s.generation : 1,
      sent: s.sent && typeof s.sent === 'object' ? { ...s.sent } : {},
      pending: s.pending && typeof s.pending === 'object' ? { ...s.pending } : {},
      rules: s.rules && typeof s.rules === 'object' ? { ...s.rules } : {},
      seen: s.seen && typeof s.seen === 'object' ? { ...s.seen } : {},
      handled: Number.isFinite(s.handled) ? s.handled : 0
    }
    this.handled = this.state.handled
  }

  private status(): FeishuApprovalStatus {
    const errors = feishuConfigErrors(this.config)
    const warning = !this.cli.available
      ? '未找到 lark-cli（npm i -g @larksuite/cli）'
      : !this.whoami
        ? '尚未读取到飞书身份（检查 lark-cli auth status）'
        : !this.whoami.botReady
          ? 'lark-cli bot 身份未就绪（卡片动作需要 bot）'
          : feishuConfigWarning(this.config)
          ?? (errors.length ? errors[0] : null)
    const callbackWarning = this.config.enabled && this.callbackReady === false
      ? '飞书卡片回调未订阅：按钮点了没反应；请在开放平台订阅 card.action.trigger（订阅前卡片不显示按钮）'
      : null
    return {
      available: this.cli.available,
      version: this.version,
      appId: this.whoami?.appId ?? null,
      userOpenId: this.whoami?.userOpenId ?? null,
      botReady: this.whoami?.botReady === true,
      callbackReady: this.callbackReady,
      callbackDetail: this.callbackDetail,
      callbackHint: this.callbackHint,
      running: this.running,
      consumeRunning: !!this.consumeChild,
      lastEventAt: this.lastEventAt,
      lastPollAt: this.lastPollAt,
      tracked: Object.entries(this.state.sent).filter(([id, v]) => !v.handledAt && v.gen === this.state.generation && this.active.has(id)).length,
      trackedRules: Object.values(this.state.rules).filter((v) => !v.handledAt && v.gen === this.state.generation).length,
      handled: this.handled,
      errors: this.errors.slice(-5),
      config: this.config,
      warning: callbackWarning || warning
    }
  }

  private pushStatus(): void { this.onStatus?.(this.status()) }

  private addError(msg: string): void {
    const text = String(msg || '').slice(0, 400)
    this.errors = [...this.errors.filter((x) => x !== text), text].slice(-5)
  }

  async probe(force = false): Promise<void> {
    if (this.probing) return this.probing
    this.probing = this.probeInner(force).finally(() => { this.probing = null })
    return this.probing
  }

  private async probeInner(force: boolean): Promise<void> {
    if (!this.cli.available) this.cli.refresh?.()
    if (!this.cli.available) { this.pushStatus(); return }
    if (!force && this.version && this.now() - this.lastProbeAt < 60_000) { this.pushStatus(); return }
    try {
      this.version = await this.cli.version()
      const who = await this.cli.whoami()
      const auth = this.cli.authStatus ? await this.cli.authStatus() : null
      this.whoami = who && auth
        ? {
            ...who,
            appId: who.appId || auth.appId,
            userOpenId: who.userOpenId || auth.userOpenId,
            userName: who.userName || auth.userName,
            botReady: auth.botReady
          }
        : who || auth
      if (!this.whoami) this.addError('读取飞书身份失败（whoami）')
      // 卡片按钮能不能用，取决于开放平台是否订阅了 card.action.trigger——用 lark-cli 预检，
      // 未订阅的卡片不再渲染按钮（否则用户点了毫无反应，比没有按钮更糟）。
      if (this.cli.consumePrecheck && this.whoami?.botReady) {
        const pre = await this.cli.consumePrecheck().catch(() => null)
        if (pre) {
          this.callbackReady = pre.ok
          this.callbackDetail = pre.ok ? null : (pre.detail || null)
          this.callbackHint = pre.ok ? null : (pre.hint || null)
        }
      }
    } catch (e) { this.addError(String((e as Error)?.message || e)) }
    this.lastProbeAt = this.now()
    // 用户可能在应用启动后才安装/登录 lark-cli：探测成功后自愈，不用重启应用
    if (this.config.enabled && !this.running && this.whoami?.botReady && feishuConfigErrors(this.config).length === 0) this.start()
    this.pushStatus()
  }

  /** 岛面板展开状态：展开时审批眼前可见，不推飞书；收起/离开时才推。 */
  setIslandVisible(visible: boolean): void { this.islandVisible = visible }

  async setConfig(raw: FeishuApprovalConfig): Promise<FeishuApprovalConfig> {
    this.config = { ...normalizeFeishuConfig(raw), updatedAt: this.now() }
    await writeAtomic(this.configPath, JSON.stringify(this.config, null, 2) + '\n')
    if (this.running) this.stop()
    // 收件人/白名单/展示开关可能已变：旧卡动作全部作废，未发出的 pending 换新 nonce 重发
    this.state.generation = (this.state.generation || 1) + 1
    this.state.pending = {}
    await this.persistState()
    if (this.config.enabled) {
      await this.probe()
      this.start()
    } else this.pushStatus()
    return this.config
  }

  getConfig(): FeishuApprovalConfig { return this.config }

  start(): void {
    if (this.running) return
    const errors = feishuConfigErrors(this.config)
    if (!this.config.enabled || !this.cli.available || !this.whoami?.botReady || errors.length) { this.pushStatus(); return }
    this.running = true
    this.armPoll()
    this.startConsume()
    void this.sync()
    this.pushStatus()
  }

  stop(): void {
    this.running = false
    if (this.pollTimer) clearTimeout(this.pollTimer)
    this.pollTimer = null
    if (this.restartTimer) clearTimeout(this.restartTimer)
    this.restartTimer = null
    try { this.consumeChild?.kill() } catch { /* 已退出 */ }
    this.consumeChild = null
    this.pushStatus()
  }

  private armPoll(): void {
    if (!this.running) return
    if (this.pollTimer) clearTimeout(this.pollTimer)
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null
      void this.sync().finally(() => this.armPoll())
    }, Math.max(2, this.config.pollSec) * 1000)
    this.pollTimer.unref?.()
  }

  /** 读当前挂起审批 → 给未发过的请求发卡；发送失败按请求退避重试。 */
  async sync(): Promise<void> {
    if (this.syncing) return
    this.syncing = true
    try { await this.syncInner() } finally { this.syncing = false }
  }

  private async syncInner(): Promise<void> {
    if (!this.running) return
    const cfg = { ...this.config }
    const gen = this.state.generation
    const errors = feishuConfigErrors(cfg)
    if (!this.cli.available || !this.whoami?.botReady || errors.length) { this.pushStatus(); return }
    let list: FeishuApprovalSource[] = []
    try { list = this.readApprovals() } catch (e) { this.addError(`读取审批失败：${String((e as Error)?.message || e)}`); return }
    this.lastPollAt = this.now()
    this.active = new Set(list.map((a) => a.requestId))
    const now = this.now()
    // 清理已结束/过期的追踪记录（保留 24h 供迟到动作回执）
    for (const [id, s] of Object.entries(this.state.sent)) {
      if (!this.active.has(id) && now - s.at > SENT_TTL) delete this.state.sent[id]
    }
    for (const [id, p] of Object.entries(this.state.pending)) {
      if (!this.active.has(id) && now - p.at > SENT_TTL) delete this.state.pending[id]
    }
    // 岛展开时审批就在眼前：先不发卡（收起后下一轮 sync 会补发），本地处理也不会产生飞书待办。
    const todo = this.islandVisible ? [] : list
      .filter((a) => {
        const s = this.state.sent[a.requestId]
        if (s && s.gen === gen) return false
        if ((this.nextAttempt.get(a.requestId) ?? 0) > now) return false
        // 新审批给桌面端一个处理窗口：刚出现就推到飞书会打扰正在电脑前的人。
        if (a.createdAt && now - a.createdAt < PUSH_GRACE_MS) return false
        return true
      })
      .slice(0, 5)
    for (const a of todo) {
      if (!this.running || this.state.generation !== gen) return
      // nonce 在发送前落盘：CLI 超时/输出解析失败时重试复用同一 nonce 与幂等键，旧卡仍可点
      let pending = this.state.pending[a.requestId]
      if (!pending || pending.gen !== gen) {
        pending = { nonce: randomBytes(8).toString('hex'), at: now, gen }
        this.state.pending[a.requestId] = pending
        await this.persistState()
      }
      const card = buildFeishuAgentApprovalCard({
        requestId: a.requestId, nonce: pending.nonce, tool: a.tool, proj: a.proj,
        cwd: cfg.includeCommand ? a.cwd : undefined,
        command: a.command,
        // includeCommand=false 时连 detail 也不传：cc-forward 的 detail 常是命令/URL/搜索词原文
        detail: cfg.includeCommand ? a.detail : undefined,
        isPlan: a.isPlan, includeCommand: cfg.includeCommand, createdAt: a.createdAt,
        actionsReady: this.callbackReady !== false
      })
      const r = await this.cli.sendCard(cfg, card, { idempotencyKey: `island-approval-${a.requestId}-${gen}` })
      if (!this.running || this.state.generation !== gen) return
      if (!r.ok) {
        this.addError(`发送审批卡失败：${r.error || '未知错误'}`)
        this.nextAttempt.set(a.requestId, now + 30_000)
        continue
      }
      this.state.sent[a.requestId] = { nonce: pending.nonce, messageId: r.messageId, at: now, agentId: a.agentId, tool: a.tool, proj: a.proj, isPlan: a.isPlan, danger: !a.isPlan && APPROVAL_DANGER_RE.test(a.command || ''), gen }
      delete this.state.pending[a.requestId]
      this.nextAttempt.delete(a.requestId)
      await this.persistState()
    }
    // 本机已处理/会话已结束：把仍在跟踪的卡片改成"已处理"，避免飞书继续要求审批。
    const stale = Object.entries(this.state.sent).filter(([id, s]) =>
      !s.handledAt && !s.resolvedAt && s.gen === gen && !this.active.has(id) && !!s.messageId
    ).slice(0, 5)
    for (const [id, sent] of stale) {
      if (!this.running || this.state.generation !== gen) return
      await this.resolveCard(id, sent, 'local')
    }
    // 规则异常/暂停卡（可选）：一张规则一张活跃卡，动作走既有 ruleAction；同样只在岛收起时推
    if (cfg.enableRuleCards && this.readRuleAlerts && !this.islandVisible) {
      let alerts: FeishuRuleAlert[] = []
      try { alerts = this.readRuleAlerts() } catch (e) { this.addError(`读取规则告警失败：${String((e as Error)?.message || e)}`) }
      for (const [key, card] of Object.entries(this.state.rules)) {
        if (!alerts.some((a) => `${a.provider}:${a.rule}` === key) && now - card.at > SENT_TTL) delete this.state.rules[key]
      }
      for (const a of alerts.slice(0, 5)) {
        if (!this.running || this.state.generation !== gen) return
        const key = `${a.provider}:${a.rule}`
        const existing = this.state.rules[key]
        if (existing && existing.gen === gen && !existing.handledAt) continue
        if ((this.nextRuleAttempt.get(key) ?? 0) > now) continue
        const nonce = randomBytes(8).toString('hex')
        const card = buildFeishuRuleCard({ provider: a.provider, rule: a.rule, reason: a.reason, paused: a.paused, grade: a.grade, nonce, actionsReady: this.callbackReady !== false })
        const r = await this.cli.sendCard(cfg, card, { idempotencyKey: `island-rule-${a.provider}-${a.rule}-${gen}` })
        if (!this.running || this.state.generation !== gen) return
        if (!r.ok) {
          this.addError(`发送规则卡失败：${r.error || '未知错误'}`)
          this.nextRuleAttempt.set(key, now + 30_000)
          continue
        }
        this.state.rules[key] = { nonce, at: now, gen, provider: a.provider, rule: a.rule }
        this.nextRuleAttempt.delete(key)
        await this.persistState()
      }
    }
    this.pushStatus()
  }

  private startConsume(): void {
    if (!this.running || this.consumeChild) return
    const startedAt = this.now()
    let settled = false
    const child = this.cli.consumeActions((event) => { void this.handleEvent(event) }, (line) => {
      if (/error|failed|denied|invalid|expired/i.test(line)) this.addError(`事件流：${line}`)
    })
    if (!child) return
    this.consumeChild = child
    const settle = (): void => {
      if (settled) return
      settled = true
      if (this.consumeChild === child) this.consumeChild = null
      if (!this.running) return
      // 跑稳过一段时间的退出才算“重新开始”；秒退（认证/订阅失败）按指数退避
      if (this.now() - startedAt >= 10_000) this.consumeRestartMs = 3000
      const delay = Math.min(60_000, this.consumeRestartMs)
      this.consumeRestartMs = Math.min(60_000, this.consumeRestartMs * 2)
      this.restartTimer = setTimeout(() => { this.restartTimer = null; this.startConsume(); this.pushStatus() }, delay)
      this.restartTimer.unref?.()
      this.pushStatus()
    }
    child.on('exit', settle)
    child.on('close', settle)
    child.on('error', (e) => { this.addError(`事件流异常：${String(e?.message || e)}`); settle() })
    this.consumeRestartMs = 3000
    this.pushStatus()
  }

  /** 处理一条 card.action.trigger。返回是否执行了本地裁决（测试/审计可直接调用）。 */
  async handleEvent(raw: unknown): Promise<boolean> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
    const e = raw as Record<string, unknown>
    const eventId = String(e.event_id || e.eventId || `${String(e.message_id || '')}:${String(e.action_value || '')}`)
    const now = this.now()
    this.lastEventAt = now
    this.pruneSeen(now)
    if (this.state.seen[eventId]) { this.pushStatus(); return false }
    this.state.seen[eventId] = now
    await this.persistState()

    const action = parseFeishuActionValue(e.action_value)
    if (!action) { await this.audit({ eventId, ok: false, reason: '动作值不合法' }); this.pushStatus(); return false }
    const operator = String(e.operator_id || '')
    if (!feishuOperatorAllowed(operator, this.config)) {
      await this.audit({ eventId, ok: false, requestId: action.kind === 'agent-approval' ? action.requestId : undefined, action: action.action, operator, reason: '操作人不在白名单' })
      await this.receipt('这张卡的操作人不在白名单内，动作已忽略。')
      this.pushStatus()
      return false
    }
    if (action.kind === 'rule-action') return this.handleRuleAction(eventId, action, operator, now)
    const sent = this.state.sent[action.requestId]
    if (!sent || sent.nonce !== action.nonce || sent.gen !== this.state.generation) {
      await this.audit({ eventId, ok: false, requestId: action.requestId, action: action.action, operator, reason: '请求不存在/已换卡/配置已变更' })
      await this.receipt('这张审批已失效（请求不存在、已换卡或审批配置已变更）。')
      this.pushStatus()
      return false
    }
    if (sent.handledAt) {
      await this.audit({ eventId, ok: false, requestId: action.requestId, action: action.action, operator, reason: '重复动作' })
      await this.receipt('这条审批已经在飞书处理过了。')
      this.pushStatus()
      return false
    }
    // 破坏性命令不允许在飞书一键放行：远程入口没有本地的二次确认态
    if (action.action === 'allow' && sent.danger) {
      await this.audit({ eventId, ok: false, requestId: action.requestId, action: action.action, operator, reason: '危险命令需桌面端确认' })
      await this.receipt('这是危险命令，飞书不能直接放行；请回桌面端二次确认。')
      this.pushStatus()
      return false
    }
    const denyReason = sent.isPlan ? '请继续规划（飞书打回）' : '飞书拒绝（未附理由）'
    let decided = false
    try {
      decided = this.decideFn(action.requestId, action.action, action.action === 'deny' ? denyReason : undefined)
    } catch (e) {
      this.addError(`本地裁决失败：${String((e as Error)?.message || e)}`)
      await this.audit({ eventId, ok: false, requestId: action.requestId, action: action.action, operator, reason: '本地裁决异常' })
      await this.receipt('本地裁决失败，请在桌面端处理这条审批。')
      this.pushStatus()
      return false
    }
    if (!decided) {
      await this.audit({ eventId, ok: false, requestId: action.requestId, action: action.action, operator, reason: '本地已处理或超时' })
      await this.receipt('这条审批已在桌面端处理或已超时，飞书动作未重复生效。')
      await this.resolveCard(action.requestId, sent, 'local')
      this.pushStatus()
      return false
    }
    sent.handledAt = now
    this.handled += 1
    this.state.handled = this.handled
    await this.persistState()
    await this.audit({ eventId, ok: true, requestId: action.requestId, action: action.action, operator })
    await this.receipt(action.action === 'allow' ? '已在飞书放行，本机 Agent 将继续。' : '已在飞书拒绝，本机 Agent 会收到拒绝理由。')
    await this.resolveCard(action.requestId, sent, action.action)
    this.pushStatus()
    return true
  }

  private async handleRuleAction(eventId: string, action: FeishuRuleAction, operator: string, now: number): Promise<boolean> {
    const key = `${action.provider}:${action.rule}`
    const card = this.state.rules[key]
    if (!card || card.nonce !== action.nonce || card.gen !== this.state.generation) {
      await this.audit({ eventId, ok: false, provider: action.provider, rule: action.rule, action: action.action, operator, reason: '规则卡不存在/已换卡/配置已变更' })
      await this.receipt('这张规则卡已失效（规则卡不存在、已换卡或配置已变更）。')
      this.pushStatus()
      return false
    }
    if (card.handledAt) {
      await this.audit({ eventId, ok: false, provider: action.provider, rule: action.rule, action: action.action, operator, reason: '重复动作' })
      await this.receipt('这条规则操作已经在飞书处理过了。')
      this.pushStatus()
      return false
    }
    if (!this.ruleActionFn) {
      await this.audit({ eventId, ok: false, provider: action.provider, rule: action.rule, action: action.action, operator, reason: '未接线规则动作' })
      await this.receipt('规则远控未接线，请在桌面端处理。')
      this.pushStatus()
      return false
    }
    let r: { ok: boolean; error?: string }
    try {
      r = await this.ruleActionFn(action.provider, action.rule, action.action)
    } catch (e) {
      r = { ok: false, error: String((e as Error)?.message || e) }
    }
    if (!r.ok) {
      this.addError(`规则远程操作失败：${r.error || '未知错误'}`)
      await this.audit({ eventId, ok: false, provider: action.provider, rule: action.rule, action: action.action, operator, reason: r.error || '执行失败' })
      await this.receipt(`规则操作失败：${r.error || '未知错误'}`)
      this.pushStatus()
      return false
    }
    card.handledAt = now
    card.action = action.action
    this.handled += 1
    this.state.handled = this.handled
    await this.persistState()
    await this.audit({ eventId, ok: true, provider: action.provider, rule: action.rule, action: action.action, operator })
    await this.receipt(action.action === 'pause' ? '已在飞书暂停该规则。' : action.action === 'resume' ? '已在飞书恢复该规则。' : '已在飞书触发一次运行。')
    this.pushStatus()
    return true
  }

  /** 把已结束的卡片改成"已处理"（去掉按钮），避免本地批完飞书还在等。 */
  private async resolveCard(requestId: string, sent: SentCard, resolved: 'allow' | 'deny' | 'local'): Promise<void> {
    if (!sent.messageId || sent.resolvedAt) return
    if (!this.cli.patchCard) { sent.resolvedAt = this.now(); return }
    const card = buildFeishuAgentApprovalCard({
      requestId, nonce: sent.nonce, tool: sent.tool, proj: sent.proj || '',
      isPlan: sent.isPlan, includeCommand: false, resolved
    })
    let r: { ok: boolean; error?: string }
    try { r = await this.cli.patchCard(this.config, sent.messageId, card) } catch (e) {
      r = { ok: false, error: String((e as Error)?.message || e) }
    }
    sent.resolvedAt = this.now()
    // 本机处理掉的请求同样标记 handled：飞书迟到点击只回执，不再执行本地裁决
    if (!sent.handledAt) sent.handledAt = sent.resolvedAt
    if (!r.ok) this.addError(`更新飞书卡片失败：${r.error || '未知错误'}`)
    await this.persistState()
  }

  private async receipt(text: string): Promise<void> {
    try { await this.cli.sendText(this.config, text, { idempotencyKey: `island-receipt-${this.now()}` }) } catch { /* 回执失败不影响裁决 */ }
  }

  private async audit(entry: Record<string, unknown>): Promise<void> {
    try {
      await mkdir(dirname(this.auditPath), { recursive: true })
      await appendFile(this.auditPath, JSON.stringify({ at: new Date(this.now()).toISOString(), ...entry }) + '\n', 'utf8')
    } catch { /* 审计写失败不阻塞 */ }
  }

  private pruneSeen(now: number): void {
    const entries = Object.entries(this.state.seen).filter(([, at]) => now - at <= SEEN_TTL)
    entries.sort((a, b) => b[1] - a[1])
    this.state.seen = Object.fromEntries(entries.slice(0, MAX_SEEN))
  }

  private persistState(): Promise<void> {
    // 串行化：并发事件/发送各自 rename 会让旧快照覆盖新快照，重启后可能重发卡片或丢去重
    this.stateWrite = this.stateWrite.then(async () => {
      try { await writeAtomic(this.statePath, JSON.stringify(this.state, null, 2) + '\n') } catch (e) { this.addError(`状态落盘失败：${String((e as Error)?.message || e)}`) }
    })
    return this.stateWrite
  }

  /** 只做 dry-run 预览，绝不发送真实消息。 */
  async test(): Promise<FeishuApprovalTestResult> {
    if (!this.cli.available) return { ok: false, dryRun: true, error: '未找到 lark-cli（npm i -g @larksuite/cli）' }
    const cfg = this.config.recipientId ? this.config : { ...this.config, recipientId: this.config.recipientKind === 'user' ? 'ou_test' : 'oc_test' }
    const r = await this.cli.sendCard(cfg, buildFeishuTestCard(), { dryRun: true, idempotencyKey: 'island-feishu-test' })
    return { ok: r.ok, dryRun: true, detail: r.ok ? r.raw : undefined, error: r.ok ? undefined : r.error }
  }

  getStatus(): FeishuApprovalStatus { return this.status() }
}
