// agent-autoloop 提供方：把本机（或局域网）的 Agent Autoloop 中台折算成 Super-Agent 归一化数据。
// 协议依据 github.com/KKKKhazix/agent-autoloop 的 docs/protocol.md（/v1 有版本化兼容承诺，
// 且"新增字段不算破坏"——因此解析全程防御式，未知字段一律忽略、缺省字段一律空值，绝不抛错）。
//
// 连接策略（按优先级）：
// 1. http：设置里配了本人密钥（ownerKey）→ GET /v1/state 直连（毫秒级、无进程开销），动作走 POST。
// 2. cli ：没配密钥但本机装有 agent-autoloop → 只读兜底 `agent-autoloop status --json`
//          （文档明确 scripts 用 --json）。CLI 状态只用于展示，动作一律要求密钥（不把自由文本
//          拼进 shell 命令行，是注入面的硬边界）。
// 3. off ：都没有 → 板块显示引导。
//
// 触发：设置轮询（默认 15s）+ 本机 ~/.agent-autoloop 目录 fs.watch（中台每次提交都写事件日志，
// WAL 会触发目录事件）去抖后立即拉取；以及渲染层手动刷新/动作后的主动 refresh。
//
// raw-node 可加载：运行时依赖（fetch/spawn）全部注入，顶层只有 node 内置与类型导入。

import { EventEmitter } from 'events'
import { existsSync, mkdirSync, readFileSync, watch, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { homedir } from 'os'
import type { SuperActionResult, SuperAgentSettings, SuperComponent, SuperDecision, SuperElsewhere, SuperFactPulse, SuperHistoryItem, SuperPipeline, SuperProviderStatus, SuperRule, SuperSkippedEvent, SuperSpend, SuperTimer, SuperUnroutedEvent, SuperWhyLine, SuperWork } from '../shared/protocol'
import type { SuperCardSettled, SuperProvider, SuperProviderData } from './super-agent'
// raw-node 测试直载本文件：运行时相对导入必须带 .ts（tsconfig.node 已开 allowImportingTsExtensions）
import { manifestOf, type SuperProviderManifest } from '../shared/super-provider-manifest.ts'

// ---- 注入面（index.ts / 测试提供实现） ----

/** 最小 fetch 形状（标准 fetch Response 满足；测试可直接传包装函数。body 供 SSE 读流） */
export type SuperFetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal; redirect?: 'error' }) =>
  Promise<{ ok: boolean; status: number; text: () => Promise<string>; body?: ReadableStream<Uint8Array> | null }>

/** 子进程执行（CLI 兜底用；args 只会是简单 token，绝不含用户自由文本） */
export type SuperSpawn = (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>

export interface AutoloopProviderOptions {
  fetchImpl: SuperFetch
  spawnImpl: SuperSpawn
  /** 覆盖发现根目录（测试用）；默认 $AGENT_AUTOLOOP_HOME 或 ~/.agent-autoloop */
  homeDir?: string
  /** WP-10：覆盖提供方 id（额外循环运行时实例必须用各自 id 注册；默认 'autoloop'） */
  id?: string
  /** WP-10：覆盖显示名（默认 'Agent Autoloop'） */
  label?: string
  /** 事实流水位持久化路径（字符串或惰性函数；缺省=不持久化）。用于重启后从上次 seq 续读 SSE */
  cursorFile?: string | (() => string)
}

// ---- 防御式取值（协议允许新增字段，这里只取文档写明的键） ----

const asObj = (v: unknown): Record<string, unknown> | null =>
  (v && typeof v === 'object' && !Array.isArray(v)) ? v as Record<string, unknown> : null
const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const str = (v: unknown): string | null => (typeof v === 'string' && v) ? v : null
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v)) ? v : null
const bool = (v: unknown): boolean | null => (typeof v === 'boolean') ? v : null
/** ISO 字符串或 epoch 毫秒 → epoch 毫秒；解析不了给 null */
const ts = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v) {
    const t = Date.parse(v)
    if (Number.isFinite(t)) return t
  }
  return null
}

const AUTOLOOP_HOME = (): string => process.env.AGENT_AUTOLOOP_HOME || join(homedir(), '.agent-autoloop')

const emptyPipeline = (): SuperPipeline => ({
  sources: 0, rules: 0, pausedRules: 0, queued: 0, retrying: 0, running: 0,
  unknown: 0, doneToday: 0, nothingToday: 0, attention: 0, timers: 0
})
const clampPollSec = (s: number): number => Math.max(5, Math.min(120, Math.round(s) || 15))

/** 读 ~/.agent-autoloop/config.json → { url }（自动发现；任何异常按未安装处理） */
export function discoverAutoloopUrl(homeDir?: string): string | null {
  try {
    const cfg = JSON.parse(readFileSync(join(homeDir || AUTOLOOP_HOME(), 'config.json'), 'utf8')) as Record<string, unknown>
    return str(cfg.url) || str(asObj(cfg.hub)?.publicUrl) || null
  } catch {
    return null
  }
}

export function autoloopInstalled(homeDir?: string): boolean {
  try {
    const home = homeDir || AUTOLOOP_HOME()
    return existsSync(join(home, 'config.json')) || existsSync(home)
  } catch {
    return false
  }
}

/** 规范化基地址：补协议、去尾斜杠 */
const normalizeBase = (raw: string): string | null => {
  const s = raw.trim()
  if (!s) return null
  const withScheme = /^https?:\/\//i.test(s) ? s : `http://${s}`
  return withScheme.replace(/\/+$/, '') || null
}

// ---- 归一化（纯函数，测试直测） ----

/** agent-autoloop GET /v1/state（或 CLI status --json 同形输出）→ 归一化数据。永不抛错。
 *  字段名以实现为准（host/state.ts 的 stateOf + kernel/query.ts 的 cardView，2026-11 主分支），
 *  与 docs/protocol.md 的文字描述有出入处一律按实现：runs 编号键是 id（不是 run）、时间戳驼峰
 *  （createdAt/finishedAt）、卡片时间 createdAt、tokens 在 usage.input+output、lines 用 every/next
 *  描述定时而非 when.cron、sources 无 online（只有事件计数）。防御式兼容旧文档形态作回退。 */
export function normalizeAutoloopState(raw: unknown, now: number, providerId = 'autoloop', historyLimit = 14): SuperProviderData {
  const root = asObj(raw)
  if (!root) return { decisions: [], work: [], rules: [], history: [], timers: [], spend: null, components: [], pipeline: emptyPipeline(), skipped: [], elsewhere: [], unrouted: [], facts: [] }

  // agents: id → 显示名（runs/lines 里的 agent 字段是 id，不是名字）
  const agentName = new Map<string, string>()
  for (const a of asArr(root.agents)) {
    const o = asObj(a)
    const id = str(o?.id)
    const name = str(o?.name) || id
    if (id && name) agentName.set(id, name)
  }

  // 卡片投递失败索引：channels[].lastFailure.card → 具体卡片（没送达=你可能根本不知道它存在）
  const deliveryFailures = new Map<number, { tries: number; error: string; givenUp: boolean }>()
  for (const ch of asArr(root.channels)) {
    const o = asObj(ch)
    const fail = asObj(o?.lastFailure)
    const cardId = num(fail?.card)
    if (!fail || cardId === null) continue
    deliveryFailures.set(cardId, {
      tries: num(fail.tries) || 0,
      error: str(fail.error) || '投递失败',
      givenUp: bool(fail.givenUp) === true
    })
  }

  // 卡片：state 为 open 的进入"待拍板"（ask 前置、同 kind 按年龄老→新；未知年龄排最后）
  const decisions: SuperDecision[] = []
  for (const c of asArr(root.cards)) {
    const o = asObj(c)
    if (!o || str(o.state) !== 'open') continue
    const cardId = num(o.id)
    if (cardId === null) continue
    const kind = str(o.kind) === 'notice' ? 'notice' : 'ask'
    decisions.push({
      id: `${providerId}:${cardId}`,
      provider: providerId,
      cardId,
      kind,
      title: str(o.title) || '(无标题)',
      text: str(o.text) || '',
      options: asArr(o.options).map((x) => String(x)).slice(0, 12),
      recommend: num(o.recommend),
      rule: str(o.rule),
      lane: str(o.lane) || null,
      about: str(o.about) || null,
      link: str(o.link) || null,
      createdAt: ts(o.createdAt) ?? ts(o.at) ?? ts(o.created_at) ?? 0,
      deliveryFailed: deliveryFailures.get(cardId) || null
    })
  }
  decisions.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'ask' ? -1 : 1
    const av = a.createdAt || Number.MAX_SAFE_INTEGER
    const bv = b.createdAt || Number.MAX_SAFE_INTEGER
    return av - bv
  })

  // 轮次：进行中/排队/不确定 → work；已结束 → history（近 14 条）
  const work: SuperWork[] = []
  const history: SuperHistoryItem[] = []
  for (const r of asArr(root.runs)) {
    const o = asObj(r)
    if (!o) continue
    const runId = num(o.id) ?? num(o.run) // 实现是 id；文档写 run，双兼容
    const rule = str(o.rule)
    if (runId === null || !rule) continue
    const agentId = str(o.agent)
    const agent = (agentId && agentName.get(agentId)) || agentId || null
    const usage = asObj(o.usage)
    // 用量口径与中台一致：input/output 任一存在才算已报 tokens；cost 单独算
    const input = num(usage?.input)
    const output = num(usage?.output)
    const tokens = usage && (input !== null || output !== null) ? (input || 0) + (output || 0) : null
    const state = str(o.state)
    if (state === 'queued' || state === 'claimed' || state === 'unknown') {
      work.push({
        id: `${providerId}:${runId}`,
        provider: providerId,
        runId,
        rule,
        lane: str(o.lane) || null,
        agent,
        state,
        attempts: num(o.attempts) || 0,
        error: str(o.error) || null,
        summary: str(o.summary) || null,
        manual: bool(o.manual) === true,
        stopping: bool(o.stopping) === true,
        notBefore: ts(o.notBefore),
        link: str(o.link) || null,
        session: str(o.session) || null
      })
    } else if (state === 'done' || state === 'nothing' || state === 'cancelled') {
      history.push({
        id: `${providerId}:${runId}`,
        provider: providerId,
        runId,
        rule,
        lane: str(o.lane) || null,
        agent,
        outcome: state,
        finishedAt: ts(o.finishedAt) ?? ts(o.finished_at),
        summary: str(o.summary) || null,
        tokens,
        costUsd: num(usage?.cost),
        link: str(o.link) || null,
        session: str(o.session) || null
      })
    }
  }
  work.sort((a, b) => b.runId - a.runId)
  history.sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))
  history.splice(historyLimit)

  // 规则：lines（paused 直接内嵌；顶层 pauses 兜底）
  const pauses = new Map<string, Record<string, unknown>>()
  for (const p of asArr(root.pauses)) {
    const o = asObj(p)
    const name = str(o?.name)
    if (o && name) pauses.set(name, o)
  }
  const rules: SuperRule[] = []
  for (const l of asArr(root.lines)) {
    const o = asObj(l)
    if (!o) continue
    const name = str(o.name) || str(o.id) || str(o.rule)
    if (!name) continue
    const pausedObj = asObj(o.paused) || pauses.get(name) || null
    const skippedObj = asObj(pausedObj?.skipped)
    const agentId = str(o.agent)
    // lines[].totals 是中台的 tally（running/queued/retrying/doneToday/nothing）
    const tally = asObj(o.totals)
    const today = tally
      ? {
          done: num(tally.doneToday) ?? 0,
          nothing: num(tally.nothing) ?? 0,
          retrying: num(tally.retrying) ?? 0,
          running: num(tally.running) ?? 0,
          queued: num(tally.queued) ?? 0
        }
      : null
    rules.push({
      provider: providerId,
      name,
      agent: (agentId && agentName.get(agentId)) || agentId || null,
      every: str(o.every) || str(asObj(o.when)?.cron),
      sourceType: str(o.source) || str(asObj(o.when)?.source),
      next: ts(o.next),
      paused: !!pausedObj,
      pauseReason: str(pausedObj?.reason),
      pausedSince: ts(pausedObj?.since),
      skippedCount: num(skippedObj?.count) || 0,
      today
    })
  }
  rules.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))

  // 未来复查
  const timers: SuperTimer[] = []
  for (const t of asArr(root.timers)) {
    const o = asObj(t)
    if (!o) continue
    const at = ts(o.at)
    const rule = str(o.rule)
    if (at === null || !rule) continue
    timers.push({ provider: providerId, rule, lane: str(o.lane) || null, key: str(o.key) || '', about: str(o.about) || '', at })
  }
  timers.sort((a, b) => a.at - b.at)

  // 用量：未上报的轮数单列（诚实显示，不当 0）
  const win = (v: unknown): SuperSpend['today'] => {
    const o = asObj(v) || {}
    return {
      rounds: num(o.rounds) || 0,
      tokens: num(o.tokens),
      cached: num(o.cached),
      costUsd: num(o.cost),
      missingTokens: num(o.missingTokens) || 0,
      missingCost: num(o.missingCost) || 0
    }
  }
  const spending = asObj(root.spending)
  const spend: SuperSpend | null = spending ? { today: win(spending.today), week: win(spending.week) } : null

  // 暂停期间被跳过的事件（skippedView：{...event, receivedAt, rules: JSON.parse(paused)}）
  const skipped: SuperSkippedEvent[] = []
  for (const s of asArr(root.skipped)) {
    const o = asObj(s)
    const id = num(o?.id)
    const type = str(o?.type)
    const source = str(o?.source)
    if (!o || id === null || !type || !source) continue
    let rulesOf: string[] = []
    try {
      const raw = o.rules ?? o.paused
      if (Array.isArray(raw)) rulesOf = raw.map((x) => String(x))
      else if (typeof raw === 'string') rulesOf = (JSON.parse(raw) as unknown[]).map((x) => String(x))
    } catch { /* 保留空 */ }
    skipped.push({
      id,
      provider: providerId,
      source,
      type,
      subject: str(o.subject),
      summary: str(o.summary),
      at: ts(o.receivedAt) ?? ts(o.received_at),
      rules: rulesOf
    })
  }

  // elsewhere：托管在别处的定时任务
  const elsewhere: SuperElsewhere[] = []
  for (const e of asArr(root.elsewhere)) {
    const o = asObj(e)
    const name = str(o?.name)
    if (!o || !name) continue
    elsewhere.push({
      name,
      source: str(o.source) || '',
      agent: str(o.agent) || '',
      cron: str(o.cron) || '',
      every: str(o.every),
      next: ts(o.next),
      where: str(o.where)
    })
  }

  // 无规则接住的事件（WP-12 排错回路）：events 表 routed=[] 的行，防御式取值
  const unrouted: SuperUnroutedEvent[] = []
  for (const u of asArr(root.unrouted)) {
    const o = asObj(u)
    const id = num(o?.id)
    const type = str(o?.type)
    const source = str(o?.source)
    if (!o || id === null || !type || !source) continue
    unrouted.push({ id, provider: providerId, source, type, subject: str(o?.subject), summary: str(o?.summary), at: ts(o?.receivedAt) ?? ts(o?.received_at) ?? ts(o?.at) })
  }

  // 部件在线状态：Agent 接单程序 / 通道（online=心跳 2 分钟）/ 事件源（无心跳，online=null + 事件计数）
  const components: SuperComponent[] = []
  const pushComponents = (v: unknown, kind: SuperComponent['kind']): void => {
    for (const c of asArr(v)) {
      const o = asObj(c)
      if (!o) continue
      const name = str(o.name) || str(o.id) || str(o.label)
      if (!name) continue
      const online = bool(o.online)
      const fail = asObj(o.lastFailure)
      const events = num(o.events)
      const worker = str(o.worker)
      // Agent 部件的 detail 优先给 worker 归属（多机部署时"这台接单程序是谁"一眼可见）
      components.push({
        kind,
        name,
        online: kind === 'source' && online === null ? null : online === true,
        detail: str(o.detail)
          || (kind === 'agent' && worker ? `接单程序 ${worker}` : null)
          || (fail ? `最近投递失败 ${num(fail.tries) || '?'} 次` : null)
          || (kind === 'source' && events !== null ? `${events} 条事件` : null)
      })
    }
  }
  pushComponents(root.agents, 'agent')
  pushComponents(root.channels, 'channel')
  pushComponents(root.sources, 'source')

  // 流水线计数：优先用中台 totals（实现里的 tally 结构），缺失时用本条快照派生
  const totals = asObj(root.totals)
  const running = num(totals?.running) ?? work.filter((w) => w.state === 'claimed').length
  const queued = num(totals?.queued) ?? work.filter((w) => w.state === 'queued').length
  const pipeline: SuperPipeline = {
    sources: Object.keys(asObj(root.sources) || {}).length || asArr(root.sources).length,
    rules: rules.length,
    pausedRules: rules.filter((r) => r.paused).length,
    queued,
    retrying: num(totals?.retrying) ?? work.filter((w) => w.state === 'queued' && w.attempts > 0).length,
    running,
    unknown: num(totals?.unknown) ?? work.filter((w) => w.state === 'unknown').length,
    doneToday: num(totals?.doneToday) ?? 0,
    nothingToday: num(totals?.nothing) ?? 0,
    attention: num(totals?.attention) ?? decisions.length,
    timers: timers.length
  }

  return { decisions, work, rules, history, timers, spend, components, pipeline, skipped, elsewhere, unrouted, facts: [] }
}

/** why 事实 → 时间线行（形状防御：只挑常见可读字段，其余紧凑 JSON） */
export function normalizeAutoloopWhy(raw: unknown): SuperWhyLine[] {
  const root = asObj(raw)
  const list = asArr(root?.facts ?? raw)
  const lines: SuperWhyLine[] = []
  for (const f of list) {
    const o = asObj(f)
    if (!o) continue
    const when = ts(o.at) ?? ts(o.time)
    const kind = str(o.kind) || str(o.type) || str(o.event) || ''
    const human = str(o.summary) || str(o.detail) || str(o.note) || str(o.message) || str(o.reason) || str(o.text)
    const text = human ? (kind ? `${kind} · ${human}` : human) : (kind || JSON.stringify(o).slice(0, 160))
    lines.push({ at: when, text: text.slice(0, 300) })
  }
  return lines.slice(0, 60)
}

// 仅主进程消费，不进 collect()/IPC。worker 身份取本机安装配置的 worker.name，不是 hostname/展示名。
export function installedWorkerName(home: string): string | null {
  try { return str(asObj(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).worker)?.name) } catch { return null }
}
export interface VerifyRoute { agent: string; worker: string; cwd: string }
interface LeasedRoute extends VerifyRoute { version: number; resume: boolean }
export interface AutoloopVerifyHooks {
  route: (base: string, rule: string) => VerifyRoute | null
  state: (data: SuperProviderData) => void
  terminal: (id: number, rule: string, type: 'finish' | 'cancel') => void
  reset: () => void
}
const sameRoute = (a: VerifyRoute | null, b: VerifyRoute): boolean => !!a && a.agent === b.agent && a.worker === b.worker && a.cwd === b.cwd
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0
interface VerifyClaim { id: number; rule: string; agent: string; at: number }
// state 的 agents 是「当前」配置；上游 workerOf(view, run) 查领取时的 rules_version。
// why 包含该轮的 claimNext 和它引用的 rules fact。只提取身份，不保留 fact/claim token/文本。
function leasedRoute(raw: unknown, c: VerifyClaim, stateSeq: number): LeasedRoute | null {
  const facts = asArr(asObj(raw)?.facts ?? raw).map(asObj)
  let version: number | null = null, resume = false
  for (const f of facts) {
    if (f?.type !== 'claimNext' || !positive(f.seq) || f.seq > stateSeq) continue
    for (const change of asArr(f.changes)) {
      const x = asObj(change), r = asObj(x?.row)
      if (x?.table !== 'runs' || x.key !== String(c.id) || r?.id !== c.id || r.state !== 'claimed' || ts(r.claimed_at) !== c.at) continue
      if (r.rule !== c.rule || r.agent !== c.agent || !positive(r.rules_version) || r.rules_version > f.seq || (version !== null && version !== r.rules_version)) return null
      version = r.rules_version; resume = !!str(r.resume)
    }
  }
  if (!version) return null
  const configs = facts.filter((f) => f?.type === 'rules' && f.seq === version)
  if (configs.length !== 1) return null
  const row = asObj(asArr(configs[0]?.changes).map(asObj).find((x) => x?.table === 'config' && x.key === 'rules')?.row)
  if (row?.version !== version) return null
  const rules = asObj(row.value), agents = asObj(rules?.agents)
  const matches = asArr(rules?.rules).map(asObj).filter((r) => r?.name === c.rule)
  const cwd = str(matches[0]?.cwd), worker = agents && Object.hasOwn(agents, c.agent) ? str(asObj(agents[c.agent])?.worker) : null
  return matches.length === 1 && matches[0]?.to === c.agent && cwd && worker ? { cwd, worker, agent: c.agent, version, resume } : null
}

/** §F.3 外部拍板事实 → 可入账的卡片结案迁移（纯函数，测试直测）。
 *  上游实现（kernel/decide.ts）：answer 把 ask 卡置 decided（row 带 choice/answer/by）、把 notice 卡
 *  closeCard（result='已处理'、说明在 answer）；resolve 把卡 closeCard（原因在 result，仅 owner 密钥）。
 *  事实里没有 channel 字段（不虚构）；by 是唯一通道身份。防御式：畸形事实返回空数组、永不抛错。 */
export function settlesOfFact(fact: Record<string, unknown> | null | undefined): SuperCardSettled[] {
  const type = str(asObj(fact)?.type)
  if (type !== 'answer' && type !== 'resolve') return []
  const out: SuperCardSettled[] = []
  for (const ch of asArr(asObj(fact)?.changes)) {
    const o = asObj(ch), row = asObj(o?.row)
    if (!o || !row || o.table !== 'cards') continue
    const cardId = num(row.id)
    const state = str(row.state)
    if (cardId === null || (state !== 'decided' && state !== 'closed')) continue
    const choice = num(row.choice)
    let options: string[] = []
    try {
      const raw = row.options
      if (Array.isArray(raw)) options = raw.map((x) => String(x))
      else if (typeof raw === 'string') options = (JSON.parse(raw) as unknown[]).map((x) => String(x))
    } catch { /* options 解析失败保留空（choiceText 缺省） */ }
    const text = type === 'resolve' ? str(row.result) : str(row.answer)
    out.push({
      cardId,
      rule: str(row.rule),
      lane: str(row.lane),
      action: type,
      state,
      by: str(row.by),
      channel: 'external',
      ...(choice !== null ? { choice } : {}),
      ...(choice !== null && options[choice] ? { choiceText: options[choice] } : {}),
      ...(text ? { text } : {}),
      at: ts(asObj(fact)?.at) ?? ts(row.decided_at) ?? ts(row.closed_at) ?? Date.now(),
      createdAt: ts(row.created_at) ?? ts(row.createdAt)
    })
  }
  return out
}

// ---- Provider ----

export class AutoloopProvider extends EventEmitter implements SuperProvider {
  /** id 是 store 分发与动作路由的键：本机实例恒为 'autoloop'，额外实例用配置项 id（WP-10） */
  readonly id: string
  readonly label: string

  private cfg: SuperAgentSettings = { enabled: false, url: '', ownerKey: '', pollMs: 15 }
  private fetchImpl: SuperFetch
  private spawnImpl: SuperSpawn
  private home: string
  private data: SuperProviderData = { decisions: [], work: [], rules: [], history: [], timers: [], spend: null, components: [], pipeline: emptyPipeline(), skipped: [], elsewhere: [], unrouted: [], facts: [] }
  /** 真实事实环形队列（最近 12 条），随快照交给渲染层播放流动动画 */
  private facts: SuperFactPulse[] = []
  private connected = false
  private detail: string | null = null
  private seq: number | null = null
  /** 历史分页游标（null = 没有更早的了；undefined 未取过） */
  private nextBefore: number | null = null
  /** 历史分页独立游标：undefined=尚未取过快照，null=已到底；全量快照刷新不得重置 */
  private historyCursor: number | null | undefined = undefined
  private updatedAt: number | null = null
  private timer: NodeJS.Timeout | null = null
  private watcher: ReturnType<typeof watch> | null = null
  private watchDebounce: NodeJS.Timeout | null = null
  /** 事实流 cursor 持久化（streamSeq 重启续读；仅本机/远程 HTTP 实例用） */
  private cursorFile: string | (() => string) | null
  private cursorLoaded = false
  private cursorTimer: NodeJS.Timeout | null = null
  /** SSE 曾在线过：只有在线过才把“当前离线且水位落后”标成 gap */
  private streamEverLive = false
  private inFlight: Promise<void> | null = null
  private cliState: 'unknown' | 'yes' | 'no' = 'unknown'
  private cliProbedAt = 0
  private mode: SuperProviderStatus['mode'] = 'off'
  private base: string | null = null
  // SSE 增量流（官方为看板设计的 /v1/stream）：变更秒级可见，轮询退为兜底
  private streamLive = false
  private streamAbort: AbortController | null = null
  private streamTimer: NodeJS.Timeout | null = null
  private streamSeq = 0
  private streamRetry = 0
  private refreshDeb: NodeJS.Timeout | null = null
  private tickCount = 0
  private generation = 0
  private verify?: AutoloopVerifyHooks
  private leases = new Map<number, { at: number; rule: string; route: LeasedRoute }>()
  // §F.3 外部拍板观察：已入账的 cardId 幂等集（SSE 事实与 recentCards 迁移两条路径共享，
  // 防同一张卡被两条链路重复上报）+ 上次快照里 open 的卡片集（迁移检测基准）
  private settledSeen = new Set<number>()
  private prevOpen = new Set<number>()

  setVerifyHooks(hooks: AutoloopVerifyHooks): void { this.verify = hooks }
  get verifyGeneration(): number { return this.generation }
  verifyResume(id: number): boolean { return this.leases.get(id)?.route.resume === true }
  hasVerifyRoute(rule: string, route: VerifyRoute): boolean {
    for (const l of this.leases.values()) if (l.rule === rule && sameRoute(route, l.route)) return true
    return false
  }
  private invalidateTarget(): void {
    this.generation++; this.inFlight = null; this.leases.clear(); this.seq = null; this.nextBefore = null; this.historyCursor = undefined
    this.streamSeq = 0; this.facts = []; this.connected = false; this.updatedAt = null; this.mode = 'off'; this.detail = null
    this.settledSeen.clear(); this.prevOpen.clear()
    this.data = normalizeAutoloopState(null, Date.now(), this.id); this.verify?.reset()
    // 停用/改地址后必须广播：否则渲染层继续显示停用前的在线快照，旧卡片按钮也能点
    this.emit('change')
  }

  /** §F.3 结案事件广播（每卡一次：幂等集去重，环形封顶防长期膨胀）。 */
  private emitSettled(s: SuperCardSettled): void {
    if (this.settledSeen.has(s.cardId)) return
    this.settledSeen.add(s.cardId)
    if (this.settledSeen.size > 500) {
      let drop = 100
      for (const k of this.settledSeen) { this.settledSeen.delete(k); if (--drop <= 0) break }
    }
    this.emit('card-settled', s)
  }

  /** §F.3 轮询兜底：上次快照 open 的卡片这次出现在 recentCards（终态）→ 岛外发生了拍板。
   *  SSE 在线时事实流是权威（实时、带输入类型），此路径不启用，避免同一迁移双报。
   *  只认"亲眼看过它 open"的卡片——岛离线期间的迁移不回溯补账（与事实黑匣子同语义）。 */
  private observeRecentSettles(root: Record<string, unknown>, data: SuperProviderData): void {
    const prev = this.prevOpen
    this.prevOpen = new Set(data.decisions.map((d) => d.cardId))
    if (this.streamLive) return
    for (const c of asArr(root.recentCards)) {
      const o = asObj(c)
      const cardId = num(o?.id)
      if (cardId === null || !prev.has(cardId)) continue
      const state = str(o?.state)
      const raw = state === 'decided' ? 'answer' : state === 'closed' ? 'resolve' : null
      if (!raw) continue
      const by = str(o?.by)
      // 上游 resolve 端点仅 owner 密钥可调（kernel/http.ts）：closed 但 by 是通道身份 → 实为通道 answer（notice）
      const action = raw === 'resolve' && by !== null && by !== '本人' ? 'answer' : raw
      let options: string[] = Array.isArray(o?.options) ? (o!.options as unknown[]).map((x) => String(x)) : []
      const choice = num(o?.choice)
      const text = action === 'resolve' ? str(o?.result) : str(o?.answer)
      this.emitSettled({
        cardId,
        rule: str(o?.rule),
        lane: str(o?.lane),
        action,
        state,
        by,
        channel: 'external',
        ...(choice !== null ? { choice } : {}),
        ...(choice !== null && options[choice] ? { choiceText: options[choice] } : {}),
        ...(text ? { text } : {}),
        at: ts(o?.decidedAt) ?? Date.now(),
        createdAt: ts(o?.createdAt)
      })
    }
  }

  constructor(opts: AutoloopProviderOptions) {
    super()
    this.fetchImpl = opts.fetchImpl
    this.spawnImpl = opts.spawnImpl
    this.home = opts.homeDir || AUTOLOOP_HOME()
    this.id = opts.id || 'autoloop'
    this.label = opts.label || 'Agent Autoloop'
    this.cursorFile = opts.cursorFile || null
  }

  /** 懒启动：停用后 refreshAll 不再发网络/CLI 请求（手动 provider.refresh 不受影响） */
  enabled(): boolean { return this.cfg.enabled }

  /** 配置更新（save-state / 启动装载）。enabled 变化即时启停；地址/密钥变化重建流。 */
  configure(cfg: Partial<SuperAgentSettings>): void {
    const prev = this.cfg, oldBase = this.base
    this.cfg = { ...prev, ...cfg }
    this.base = this.resolveBase()
    const changed = oldBase !== this.base || prev.url !== this.cfg.url || prev.ownerKey !== this.cfg.ownerKey || prev.enabled !== this.cfg.enabled
    if (changed) this.stop() // 同步撤销旧代（包括尚未读完 body 的 HTTP、CLI、SSE、why）
    if (this.cfg.enabled && changed) this.start()
    else if (this.timer && this.cfg.pollMs !== prev.pollMs) {
      clearInterval(this.timer); this.armInterval()
    }
  }

  /** 轮询定时器装配（start 与 configure 共用；流在线时退为 12 倍间隔兜底） */
  private armInterval(): void {
    this.timer = setInterval(() => {
      if (this.streamLive && this.tickCount++ % 12 !== 0) return
      void this.refresh()
    }, clampPollSec(this.cfg.pollMs) * 1000)
    this.timer.unref?.()
  }

  private resolveBase(): string | null {
    return normalizeBase(this.cfg.url) || normalizeBase(discoverAutoloopUrl(this.home) || '')
  }

  manifest(): SuperProviderManifest {
    return manifestOf(this, { runtime: 'autoloop', supportsCursor: !!this.cursorFile, supportsActionTicket: true })
  }

  status(): SuperProviderStatus {
    // 陈旧判定：已连接但最近一次成功拉取超过 3 个轮询周期（或至少 60s）。
    // 旧帧继续展示是诚实（带"数据截至"），但必须让 UI 能把它标记成延迟。
    const stale = this.connected && this.updatedAt !== null &&
      Date.now() - this.updatedAt > Math.max(60_000, clampPollSec(this.cfg.pollMs) * 1000 * 3)
    // 事实流曾在线、当前离线且水位落后状态 seq → UI 标「事实流缺口」（状态仍由轮询更新，不冒充完整事实）
    const gap = this.connected && this.streamEverLive && !this.streamLive && this.seq !== null && this.streamSeq < this.seq
    return {
      id: this.id,
      label: this.label,
      connected: this.connected,
      live: this.streamLive,
      stale,
      gap,
      // 能力按实例真实条件声明：动作需要密钥+地址；验证/冻结/预算是本机中台的岛侧能力
      capabilities: {
        answer: !!this.cfg.ownerKey && !!this.base,
        ruleAction: !!this.cfg.ownerKey && !!this.base,
        historyPage: !!this.cfg.ownerKey && !!this.base,
        why: !!this.cfg.ownerKey && !!this.base,
        verify: this.id === 'autoloop',
        freeze: this.id === 'autoloop',
        budget: this.id === 'autoloop',
        // autoloop 没有节点级检查点与多 Agent 交接原语：如实声明 false，计划编译器会显式拒绝这些节点
        checkpoint: false,
        handoff: false
      },
      hubDetected: autoloopInstalled(this.home),
      mode: this.mode,
      url: this.base,
      detail: this.detail,
      keyConfigured: !!this.cfg.ownerKey,
      updatedAt: this.updatedAt
    }
  }

  collect(): SuperProviderData {
    // facts 是独立维护的最新队列：与 data 一起交给渲染层（data 本身由全量 state 归一化得到）
    return { ...this.data, facts: this.facts.slice(-12) }
  }

  start(): void {
    if (this.timer) return
    // 定期轮询（SSE 流/目录监听只是加速，轮询是兜底——前者在远程中台/受限环境可能不可用）
    this.armInterval()
    this.attachWatcher()
    void this.bootstrap()
  }

  /** 先读回持久 cursor 再拉状态/连流：重启后从上次事实水位续读，不整段重放。 */
  private async bootstrap(): Promise<void> {
    await this.loadCursor()
    void this.refresh()
    void this.connectStream()
  }

  private async loadCursor(): Promise<void> {
    if (this.cursorLoaded) return
    this.cursorLoaded = true
    if (!this.cursorFile) return
    try {
      const path = typeof this.cursorFile === 'function' ? this.cursorFile() : this.cursorFile
      const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
      const s = num(raw.streamSeq)
      if (s !== null && s > 0) this.streamSeq = s
    } catch { /* 首次运行/坏文件：从 0 开始 */ }
  }

  /** 水位持久化（节流 500ms；失败静默——cursor 只是加速，不是真相源）。 */
  private scheduleCursorSave(): void {
    const cursor = this.cursorFile
    if (!cursor || this.cursorTimer) return
    this.cursorTimer = setTimeout(() => {
      this.cursorTimer = null
      try {
        const path = typeof cursor === 'function' ? cursor() : cursor
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, JSON.stringify({ streamSeq: this.streamSeq, seq: this.seq, at: Date.now() }), 'utf8')
      } catch { /* 静默 */ }
    }, 500)
    this.cursorTimer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (this.watchDebounce) clearTimeout(this.watchDebounce)
    this.watchDebounce = null
    if (this.cursorTimer) clearTimeout(this.cursorTimer)
    this.cursorTimer = null
    this.watcher?.close()
    this.watcher = null
    this.teardownStream()
    this.invalidateTarget()
  }

  /** 供测试：直接跑一次拉取（跳过定时器） */
  pollOnce(): Promise<void> {
    return this.refresh()
  }

  /** 本机目录变更触发（去抖 400ms）。目录不存在时静默跳过。 */
  private attachWatcher(): void {
    if (this.watcher || !autoloopInstalled(this.home)) return
    try {
      this.watcher = watch(this.home, () => {
        if (this.watchDebounce) clearTimeout(this.watchDebounce)
        this.watchDebounce = setTimeout(() => { void this.refresh() }, 400)
        this.watchDebounce.unref?.()
      })
      // unref：不让目录监听单独吊住事件循环（脚本型消费 provider 时进程退不出去，实测踩过）
      this.watcher.unref?.()
      this.watcher.on('error', () => { /* 监听失败静默降级为纯轮询 */ })
    } catch {
      this.watcher = null
    }
  }

  // ---- SSE 增量流（GET /v1/stream?after=<seq>，官方语义：先取状态再从 seq 接着读，不漏不重） ----

  /** 连接增量流。fact 到达只当"变更信号"（去抖后拉全量 state）——不做增量应用，简单且不会算错。 */
  private async connectStream(): Promise<void> {
    if (!this.base || !this.cfg.ownerKey) return
    const ac = new AbortController(), gen = this.generation
    this.streamAbort = ac
    const current = () => gen === this.generation && this.streamAbort === ac && !ac.signal.aborted
    // after=0 会全量重放历史事实：给 2 秒追赶窗口，期间只推进水位不触发刷新。
    // 本地/局域网中台重放毫秒级；极端大历史下多出的几次 refresh 无害（refresh 本就是幂等全量拉取）。
    const catchupUntil = Date.now() + 2000
    try {
      const res = await this.fetchImpl(`${this.base}/v1/stream?after=${this.streamSeq}`, {
        headers: { Authorization: `Bearer ${this.cfg.ownerKey}` },
        signal: ac.signal, redirect: 'error'
      })
      if (!current()) return
      if (!res.ok || !res.body) { this.scheduleStreamRetry(); return }
      this.streamLive = true
      this.streamEverLive = true
      this.streamRetry = 0
      this.emit('change')
      const reader = res.body.getReader()
      const dec = new TextDecoder()
      let buf = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (!current()) { void reader.cancel().catch(() => {}); return }
        if (done) break
        buf = (buf + dec.decode(value, { stream: true })).replace(/\r\n/g, '\n')
        let idx: number
        while (current() && (idx = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, idx)
          buf = buf.slice(idx + 2)
          this.handleStreamBlock(block, catchupUntil)
        }
      }
    } catch {
      /* aborted（stop/换目标）或网络断开：走重连 */
    }
    if (this.streamAbort === ac) {
      this.streamLive = false
      this.emit('change')
      this.scheduleStreamRetry()
    }
  }

  private handleStreamBlock(block: string, catchupUntil: number): void {
    const water = this.streamSeq
    let seq = 0
    let data = ''
    for (const line of block.split('\n')) {
      if (line.startsWith('id:')) {
        const n = Number(line.slice(3).trim())
        if (Number.isFinite(n) && n > this.streamSeq) this.streamSeq = n
        if (Number.isFinite(n)) seq = n
      } else if (line.startsWith('data:')) {
        data += line.slice(5).trim()
      }
    }
    if (seq > 0) this.scheduleCursorSave()
    // 追赶窗口（after=0 的历史重放）只推进水位：不播动画、不触发刷新
    const catchingUp = Date.now() < catchupUntil
    // 真实事实 → 动画脉冲。Fact 形状：{ version, seq, at, type, changes }（type 是上游输入类型）
    if (data && seq > 0) {
      let fact: Record<string, unknown> | null = null
      try { fact = asObj(JSON.parse(data)) } catch { /* 非 JSON 事实只当变更信号 */ }
      const type = str(fact?.type) || ''
      if ((type === 'finish' || type === 'cancel') && fact && fact.seq === seq && seq > water && this.seq !== null && seq > this.seq && this.connected) {
        this.verifyTerminal(fact, type)
      }
      if (catchingUp) return // 终态有独立 state.seq 水位；动画追赶策略不影响已证明的新终态
      // §F.3 外部拍板观察：answer/resolve 事实里的 cards 行终态迁移 → 结案事件（追赶重放不触发）
      if (type === 'answer' || type === 'resolve') for (const s of settlesOfFact(fact)) this.emitSettled(s)
      if (type) {
        const last = this.facts[this.facts.length - 1]
        if (!last || seq > last.seq) {
          // 从 changes 提取这条事实真实作用的规则 / 事项 / 来源（动画落到对应规则行）
          let rule: string | null = null
          let lane: string | null = null
          let source: string | null = null
          for (const ch of asArr(fact?.changes)) {
            const o = asObj(ch)
            const row = asObj(o?.row)
            if (!row) continue
            const table = str(o?.table)
            if ((table === 'runs' || table === 'cards') && !rule) {
              rule = str(row.rule)
              lane = str(row.lane)
            }
            if (table === 'events' && !source) source = str(row.source)
          }
          this.facts.push({ provider: this.id, seq, type, at: Date.now(), rule, lane, source })
          if (this.facts.length > 12) this.facts.splice(0, this.facts.length - 12)
          // 立即广播：动画不等全量刷新（这才是"实时看到管道在流"）
          this.emit('change')
        }
      }
    }
    // 去抖 200ms 合并成一次全量拉取（动画靠上面的 facts，刷新只为更新计数/列表）
    if (catchingUp || this.refreshDeb) return
    this.refreshDeb = setTimeout(() => { this.refreshDeb = null; void this.refresh() }, 200)
    this.refreshDeb.unref?.()
  }

  private verifyTerminal(fact: Record<string, unknown>, type: 'finish' | 'cancel'): void {
    const now = Date.now(), at = ts(fact.at)
    if (!this.verify || !this.base || !this.cfg.enabled || at === null || at > now || now - at > 60_000) return
    // put 是整行且一条事实可多次写同一轮；只认最终行。cancel_at、finish 后重排 queued 都不是终态。
    const rows = new Map<string, Record<string, unknown> | null>()
    for (const ch of asArr(fact.changes).map(asObj)) if (ch?.table === 'runs' && typeof ch.key === 'string') rows.set(ch.key, asObj(ch.row))
    for (const [key, r] of rows) {
      if (!r || !positive(r.id) || key !== String(r.id) || ts(r.finished_at) !== at) continue
      const lease = this.leases.get(r.id)
      if (!lease || lease.rule !== r.rule || lease.at !== ts(r.claimed_at) || lease.route.agent !== r.agent || lease.route.version !== r.rules_version) continue
      if (!sameRoute(this.verify.route(this.base, lease.rule), lease.route)) continue
      if (r.state === 'cancelled') this.verify.terminal(r.id, lease.rule, 'cancel')
      else if (type === 'finish' && (r.state === 'done' || r.state === 'nothing')) this.verify.terminal(r.id, lease.rule, 'finish')
    }
  }

  /** 断线重连：1s 起指数退避、上限 30s；连上即归零（stop 后不再排程） */
  private scheduleStreamRetry(): void {
    if (!this.timer || this.streamTimer) return
    const delay = Math.min(30000, 1000 * 2 ** this.streamRetry++)
    this.streamTimer = setTimeout(() => { this.streamTimer = null; void this.connectStream() }, delay)
    this.streamTimer.unref?.()
  }

  private teardownStream(): void {
    this.streamAbort?.abort()
    this.streamAbort = null
    if (this.streamTimer) clearTimeout(this.streamTimer)
    this.streamTimer = null
    if (this.refreshDeb) clearTimeout(this.refreshDeb)
    this.refreshDeb = null
    this.streamLive = false
    this.streamRetry = 0
  }

  async refresh(): Promise<void> {
    // 并发调用（定时器/目录触发/手动刷新撞车）共享同一次拉取：手动刷新绝不能被静默吞掉
    const base = this.resolveBase()
    if (base !== this.base) { // 自动发现的地址也可能换掉，不能仅比较 configure 入参
      this.base = base; this.teardownStream(); this.invalidateTarget()
      if (this.timer) void this.connectStream()
    }
    if (this.inFlight) return this.inFlight
    const gen = this.generation
    const job = this.base && this.cfg.ownerKey ? this.refreshHttp(gen, this.base, this.cfg.ownerKey) : this.refreshCli(gen)
    const p = job.finally(() => { if (this.inFlight === p) this.inFlight = null })
    this.inFlight = p
    return p
  }

  private async refreshHttp(gen: number, base: string, key: string): Promise<void> {
    this.mode = 'http'
    try {
      // 显式超时：中台半死不活时轮询不能无限挂起（连不上按离线处理，下一轮自然重试）
      const res = await this.fetchImpl(`${base}/v1/state`, { headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(15_000) })
      if (gen !== this.generation) return
      if (res.status === 401 || res.status === 403) {
        this.setOffline(`本人密钥被拒绝（${res.status}）——请检查设置里的密钥`)
        return
      }
      if (!res.ok) {
        this.setOffline(`中台返回 ${res.status}`)
        return
      }
      const raw = JSON.parse(await res.text()) as unknown
      await this.applyState(raw, '本人密钥直连', gen, { base, key })
    } catch (e) {
      if (gen !== this.generation) return
      // 网络失败时降级尝试 CLI（本机装了且没配密钥的场景已在 refresh 分流；这里只兜"配了密钥但中台搬家"）
      this.setOffline(`连不上中台：${String((e as Error)?.message || e).slice(0, 120)}`)
    }
  }

  private async refreshCli(gen: number): Promise<void> {
    const available = await this.probeCli()
    if (gen !== this.generation) return
    if (!available) {
      this.mode = 'off'
      if (this.base) {
        this.setOffline('未配置本人密钥——只读兜底不可用（未检测到 agent-autoloop 命令）')
      } else {
        this.setOffline(null) // 未安装是正常态，不算错误
      }
      return
    }
    this.mode = 'cli'
    try {
      const r = await this.spawnImpl(['status', '--json'])
      if (gen !== this.generation) return
      if (r.code !== 0) {
        this.setOffline(`agent-autoloop status 退出码 ${r.code}${r.stderr ? `：${r.stderr.slice(0, 120)}` : ''}`)
        return
      }
      const text = r.stdout
      const start = text.indexOf('{')
      const end = text.lastIndexOf('}')
      if (start < 0 || end <= start) {
        this.setOffline('CLI 输出不是 JSON（版本过旧？需要支持 --json 的版本）')
        return
      }
      const raw = JSON.parse(text.slice(start, end + 1)) as unknown
      await this.applyState(raw, '命令行只读（配置本人密钥后可拍板）', gen)
    } catch (e) {
      if (gen !== this.generation) return
      this.setOffline(`CLI 拉取失败：${String((e as Error)?.message || e).slice(0, 120)}`)
    }
  }

  private async applyState(raw: unknown, modeLabel: string, gen: number, http?: { base: string; key: string }): Promise<void> {
    if (gen !== this.generation) return
    const root = asObj(raw), seq = num(root?.seq), data = normalizeAutoloopState(raw, Date.now(), this.id)
    // 上游重置（中台重装/回滚后 seq 变小）：必须接受新快照并清掉沿用旧中台的游标/租约，
    // 否则 this.seq 永远停在旧值、后续状态全被当成过期丢弃，界面只剩"数据延迟"。
    if (http && seq !== null && this.seq !== null && seq < this.seq) {
      this.historyCursor = undefined
      this.nextBefore = null
      this.leases.clear()
    }
    // 持久水位超过当前状态 seq：把事实水位收回，避免续读 after 永远超前
    if (http && seq !== null && this.streamSeq > seq) this.streamSeq = seq
    this.data = data; this.seq = seq; this.nextBefore = num(root?.nextBefore)
    // 游标必须指向"已看到的最老一轮"（快照只展示 14 条，而一页是 60 轮；用原始 nextBefore 会跳过 46 轮）
    if (this.historyCursor === undefined) {
      this.historyCursor = data.history.length ? Math.min(...data.history.map((h) => h.runId)) : this.nextBefore
    }
    this.scheduleCursorSave()
    this.connected = true; this.updatedAt = Date.now()
    this.detail = `${modeLabel}${http && seq !== null ? ` · seq ${seq}` : ''}${this.streamLive ? ' · 实时流' : ''}`
    const verification = http && this.verify && this.cfg.enabled && positive(seq) ? this.observeVerified(data, root!, seq, gen, http) : undefined
    // §F.3 轮询兜底：SSE 缺席时从 recentCards 状态迁移观察外部拍板（每次快照都更新 open 基准集）
    if (http) this.observeRecentSettles(root!, data)
    this.emit('change') // 取 worker 证明不拖慢状态展示；命令执行也不阻塞下一次拉取
    await verification
  }

  private async observeVerified(data: SuperProviderData, root: Record<string, unknown>, seq: number, gen: number, http: { base: string; key: string }): Promise<void> {
    const hooks = this.verify!
    const rows = new Map<number, Record<string, unknown> | null>()
    for (const r of asArr(root.runs).map(asObj)) if (r && positive(r.id)) rows.set(r.id, rows.has(r.id) ? null : r)
    const allowed = new Set<number>()
    for (const x of [...data.work, ...data.history]) {
      const r = rows.get(x.runId), at = ts(r?.claimedAt), agent = str(r?.agent)
      if (!r || at === null || !agent || !this.currentTarget(gen)) continue
      const route = hooks.route(http.base, x.rule)
      const workers = asArr(root.agents).map(asObj).filter((a) => a?.id === agent)
      if (!route || route.agent !== agent || workers.length !== 1 || workers[0]?.worker !== route.worker) continue
      let lease = this.leases.get(x.runId)
      if (!lease && r.state === 'claimed') {
        try {
          const res = await this.fetchImpl(`${http.base}/v1/runs/${x.runId}/why`, { headers: { Authorization: `Bearer ${http.key}` }, redirect: 'error', signal: AbortSignal.timeout(5000) })
          if (!this.currentTarget(gen)) return
          if (!res.ok) continue
          const proof = leasedRoute(JSON.parse(await res.text()), { id: x.runId, rule: x.rule, agent, at }, seq)
          if (!this.currentTarget(gen)) return
          if (!proof || !sameRoute(hooks.route(http.base, x.rule), proof)) continue
          lease = { at, rule: x.rule, route: proof }; this.leases.set(x.runId, lease)
        } catch { continue } // 没拿到领取版本就不采集、不执行；下一份状态可重试
      }
      if (lease?.rule === x.rule && lease.at === at && sameRoute(route, lease.route)) allowed.add(x.runId)
    }
    if (!this.currentTarget(gen)) return
    for (const id of this.leases.keys()) if (!allowed.has(id)) this.leases.delete(id)
    hooks.state({ ...data, work: data.work.filter((x) => allowed.has(x.runId)), history: data.history.filter((x) => allowed.has(x.runId)) })
  }
  private currentTarget(gen: number): boolean { return this.generation === gen && this.cfg.enabled && !!this.timer && this.connected }

  private setOffline(detail: string | null): void {
    const wasConnected = this.connected
    this.connected = false
    this.detail = detail
    this.updatedAt = Date.now()
    // 清空数据与否：离线保留最后一帧（渲染层显示"数据截至 xx:xx"比闪成空列表诚实），
    // 但从"在线→离线"的跳变必须广播一次让 UI 更新状态条。
    if (wasConnected || this.data.decisions.length > 0) this.emit('change')
  }

  /** CLI 可用性探测（结果缓存 10 分钟，避免未安装时空转 spawn） */
  private async probeCli(): Promise<boolean> {
    const now = Date.now()
    if (this.cliState !== 'unknown' && now - this.cliProbedAt < 10 * 60 * 1000) return this.cliState === 'yes'
    try {
      const r = await this.spawnImpl(['--version'])
      this.cliState = r.code === 0 ? 'yes' : 'no'
    } catch {
      this.cliState = 'no'
    }
    this.cliProbedAt = now
    return this.cliState === 'yes'
  }

  // ---- 动作（仅 HTTP 直连；不把用户文本拼进命令行） ----

  /** 动作幂等护栏：同一路径+同一 JSON 体 2 秒内重复提交视为重复点击/重复 IPC，直接拒绝。
   *  上游没有幂等原语；这层只防"用户在岛侧连点/双通道同时到达"，不承诺跨进程恰好一次。 */
  private actionSeen = new Map<string, number>()

  private async post(path: string, body: Record<string, unknown>): Promise<SuperActionResult> {
    const actionKey = `${path}:${JSON.stringify(body)}`
    const now = Date.now()
    const last = this.actionSeen.get(actionKey)
    if (last !== undefined && now - last < 2000) return { ok: false, error: '重复动作已忽略（2 秒内相同请求）' }
    this.actionSeen.set(actionKey, now)
    if (this.actionSeen.size > 100) {
      for (const [k, t] of this.actionSeen) if (now - t > 10_000) this.actionSeen.delete(k)
    }
    return this.postOnce(path, body)
  }

  private async postOnce(path: string, body: Record<string, unknown>): Promise<SuperActionResult> {
    if (!this.base || !this.cfg.ownerKey) {
      return { ok: false, error: '需要先在板块设置里配置中台地址与本人密钥（只读兜底无法执行动作）' }
    }
    try {
      const res = await this.fetchImpl(`${this.base}${path}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.cfg.ownerKey}`,
          'Content-Type': 'application/json',
          // 可审计动作票据（上游忽略未知头也无害；岛侧日志/排障可对照）
          'X-Island-Action-Ticket': `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000)
      })
      if (!res.ok) {
        const t = await res.text()
        let msg = t.slice(0, 200)
        try { msg = str(asObj(JSON.parse(t))?.error) || msg } catch { /* 保留原文 */ }
        return { ok: false, error: `中台返回 ${res.status}${msg ? `：${msg}` : ''}` }
      }
      return { ok: true }
    } catch (e) {
      return { ok: false, error: `请求失败：${String((e as Error)?.message || e).slice(0, 160)}` }
    }
  }

  async answer(cardId: number, choice?: number, text?: string): Promise<SuperActionResult> {
    const body: Record<string, unknown> = {}
    if (typeof choice === 'number') body.choice = choice
    else if (text) body.text = text.slice(0, 4000)
    else return { ok: false, error: '回答内容为空' }
    const r = await this.post(`/v1/cards/${cardId}/answer`, body)
    if (r.ok) void this.refresh()
    return r
  }

  async resolve(cardId: number, reason: string): Promise<SuperActionResult> {
    const r = await this.post(`/v1/cards/${cardId}/resolve`, { reason: reason.slice(0, 500) || '无需决定' })
    if (r.ok) void this.refresh()
    return r
  }

  async stopRun(runId: number): Promise<SuperActionResult> {
    const r = await this.post(`/v1/runs/${runId}/cancel`, {})
    if (r.ok) void this.refresh()
    return r
  }

  async ruleAction(rule: string, action: 'pause' | 'resume' | 'run', opts?: { reason?: string }): Promise<SuperActionResult> {
    const body: Record<string, unknown> = {}
    if (action === 'pause' && opts?.reason) body.reason = opts.reason.slice(0, 300)
    if (action === 'run' && opts?.reason) body.reason = opts.reason.slice(0, 300)
    const r = await this.post(`/v1/rules/${encodeURIComponent(rule)}/${action}`, body)
    if (r.ok) void this.refresh()
    return r
  }

  /** 补跑暂停期间跳过的事件（协议：POST /v1/rules/<名>/replay {since}，since 必须带时区） */
  async ruleReplay(rule: string, since: string): Promise<SuperActionResult> {
    if (!since) return { ok: false, error: '缺少暂停起点（since）' }
    const r = await this.post(`/v1/rules/${encodeURIComponent(rule)}/replay`, { since })
    if (r.ok) void this.refresh()
    return r
  }

  /** 历史分页：GET /v1/state?before=<nextBefore>（中台一次 60 轮，返回更早的一页） */
  async historyMore(): Promise<{ ok: boolean; items?: SuperHistoryItem[]; nextBefore?: number | null; error?: string }> {
    if (!this.base || !this.cfg.ownerKey) return { ok: false, error: '需要配置本人密钥' }
    if (this.historyCursor === undefined || this.historyCursor === null) return { ok: true, items: [], nextBefore: null }
    try {
      const res = await this.fetchImpl(`${this.base}/v1/state?before=${this.historyCursor}`, {
        headers: { Authorization: `Bearer ${this.cfg.ownerKey}` }, signal: AbortSignal.timeout(15_000)
      })
      if (!res.ok) return { ok: false, error: `中台返回 ${res.status}` }
      const raw = JSON.parse(await res.text()) as unknown
      // 分页一次取整页（60），不能被快照展示用的 14 条上限截断
      const data = normalizeAutoloopState(raw, Date.now(), this.id, 60)
      const rawNext = num(asObj(raw)?.nextBefore)
      this.nextBefore = rawNext
      const oldest = data.history.length ? Math.min(...data.history.map((h) => h.runId)) : null
      // 上游明确没有更早页（nextBefore=null）时才是终态；否则用本页最老 runId 继续往前翻
      this.historyCursor = rawNext === null ? null : (oldest ?? rawNext)
      return { ok: true, items: data.history, nextBefore: this.historyCursor }
    } catch (e) {
      return { ok: false, error: `请求失败：${String((e as Error)?.message || e).slice(0, 160)}` }
    }
  }

  async why(runId: number): Promise<{ ok: boolean; lines?: SuperWhyLine[]; error?: string }> {
    if (!this.base || !this.cfg.ownerKey) return { ok: false, error: '需要配置本人密钥才能查看来龙去脉' }
    try {
      const res = await this.fetchImpl(`${this.base}/v1/runs/${runId}/why`, { headers: { Authorization: `Bearer ${this.cfg.ownerKey}` }, signal: AbortSignal.timeout(15_000) })
      if (!res.ok) return { ok: false, error: `中台返回 ${res.status}` }
      return { ok: true, lines: normalizeAutoloopWhy(JSON.parse(await res.text())) }
    } catch (e) {
      return { ok: false, error: `请求失败：${String((e as Error)?.message || e).slice(0, 160)}` }
    }
  }
}
