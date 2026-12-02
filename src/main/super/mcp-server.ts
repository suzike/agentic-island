// M5（v1.2）拍板 MCP 服务：把岛上的「待拍板卡片」经 Model Context Protocol（stdio 传输）暴露给外部 AI Agent。
// JSON-RPC 2.0，方法面：initialize → tools/list → tools/call；notification（无 id）一律不回帧。
// 分帧：MCP stdio 传输就是每行一个 JSON-RPC 消息——按换行分帧，Content-Length 头不需要。
// raw-node 约束：顶层只许 node 内置 import + protocol 类型 import；能力全部构造注入（handleLine 逐行可直测，attach 接真实 stdio）。
// 安全红线：① answer/resolve 必须带 confirm:true 才真执行（MCP 客户端多为 Agent——不给人留 armed UI，协议层两步），
// 否则一律拒绝并返回「将执行的动作摘要」；② 响应只按字段白名单组装，注入对象上多出来的属性（含 ownerKey 等凭据）一律丢弃，绝不透传；
// ③ 工具自身对卡片文本零解析——注入文本（含提示注入）原样回传给人/Agent 判断，岛只做搬运；
// ④ 调用方鉴权双模式：未给 token = 本机信任（stdio 对端即本机用户，零配置）；给了 token（options.token，接线自 --mcp-token）
// = 共享密钥，除 initialize 外每个请求的 params._meta.token 必须一致，否则 -32001（sha256+timingSafeEqual 恒时比较，
// 错误信息不回显期望值）。
import { createHash, timingSafeEqual } from 'node:crypto'
import { createInterface } from 'node:readline'
import type { SuperDecision, SuperActionResult, SuperFeedbackProposal, SuperRunTrace } from '../../shared/protocol'
import type { OrchestrationPlan, PlanSummary } from '../../shared/super-orchestration'

/** 注入能力面：接线层适配岛内真实数据/动作。cardId 用完整决策 id（'provider:编号'），拆 provider 在接线层做。 */
export interface SuperMcpDeps {
  /** 待拍板卡片摘要（已按 limit 截取，最新在前） */
  decisions: (limit: number) => Promise<SuperDecision[]>
  /** 回答卡片（choice 选项下标 或 text 自由回答，二选一） */
  answer: (cardId: string, choice?: number, text?: string) => Promise<SuperActionResult>
  /** 结案（无需决定/已另行处理） */
  resolve: (cardId: string, reason: string) => Promise<SuperActionResult>
  /** 服务器自报名称/版本（缺省用岛默认值） */
  serverInfo?: { name?: string; version?: string }
  /** 注入时钟（年龄分钟计算的确定性；缺省 Date.now） */
  now?: () => number
  // ===== 只读审阅面（L2/L3/L4）：计划库、运行追踪、优化建议 =====
  plans?: (limit: number) => Promise<PlanSummary[]>
  plan?: (planId: string, revision?: number) => Promise<{ plan: OrchestrationPlan; hash: string } | null>
  trace?: (provider: string, runId: number) => Promise<SuperRunTrace | null>
  feedback?: (rule?: string) => Promise<SuperFeedbackProposal[]>
}

/** JSON-RPC 2.0 错误码：-32602 参数错、-32000 业务拒（含未二次确认）、-32001 鉴权失败。 */
const ERR_REQUEST = -32600
const ERR_METHOD = -32601
const ERR_PARAMS = -32602
const ERR_BIZ = -32000
const ERR_AUTH = -32001

/** initialize 未带 protocolVersion 时自报的协议版本（客户端带了则原样回显，互通最稳）。 */
const DEFAULT_PROTOCOL_VERSION = '2025-06-18'
/** 摘要正文截断（卡片文本来自外部系统，不可信输入，限量回传）。 */
const TEXT_LIMIT = 300
const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100

/** 业务内异常：携带 JSON-RPC 错误码向上抛，handleLine 统一转错误帧。 */
class RpcError extends Error {
  code: number
  constructor(code: number, message: string) {
    super(message)
    this.code = code
  }
}

const clip = (s: string, n: number): string => String(s).slice(0, n)

/** 四个工具的 MCP 描述（tools/list 直接回这份）；描述里写明动作权重、二次确认语义与「拍板前先读全文」。 */
const TOOLS = [
  {
    name: 'list_decisions',
    description:
      '列出灵动岛（Agentic-Island）当前等待本人拍板的卡片（ask 带选项提问 / notice 通知）。' +
      '返回卡片摘要（id/kind/rule/lane/title/text/options/recommend/createdAt/ageMinutes），摘要正文截断 300 字。' +
      '拍板前必须先用 get_decision 读全文；cardId 用返回的 id 字段传给 get_decision/answer/resolve。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: '返回条数，默认 20，上限 100' }
      },
      required: []
    }
  },
  {
    name: 'get_decision',
    description:
      '读取一张待拍板卡片的完整详情（读操作，无需 confirm）。拍板前必须先 get_decision 读全文——' +
      'list_decisions 的摘要正文只截断展示 300 字，本工具返回不截断的全文与完整上下文：' +
      'text/options/recommend/rule/lane/link/about/createdAt/ageMinutes。cardId 不存在时报业务错误。',
    inputSchema: {
      type: 'object',
      properties: {
        cardId: { type: 'string', description: '卡片 id（来自 list_decisions 的 id，形如 provider:编号）' }
      },
      required: ['cardId']
    }
  },
  {
    name: 'answer',
    description:
      '代替本人在灵动岛回答一张待拍板卡片（choice 选选项下标，或 text 自由回答，二选一）。' +
      '拍板前必须先 get_decision 读全文。注意：这些动作等同本人在岛拍板，具有完整执行权重。' +
      '二次确认：请求必须带 confirm:true 才真执行；否则拒绝执行并返回将执行的动作摘要，需再次发起带 confirm:true 的请求。',
    inputSchema: {
      type: 'object',
      properties: {
        cardId: { type: 'string', description: '卡片 id（来自 list_decisions）' },
        choice: { type: 'number', description: '选项下标（与 text 二选一）' },
        text: { type: 'string', description: '自由回答文本（与 choice 二选一）' },
        confirm: { type: 'boolean', description: '二次确认：仅 true 时真执行' }
      },
      required: ['cardId']
    }
  },
  {
    name: 'resolve',
    description:
      '代替本人在灵动岛把一张待拍板卡片结案（无需决定/已另行处理，附 reason 说明）。' +
      '拍板前必须先 get_decision 读全文。注意：这些动作等同本人在岛拍板，具有完整执行权重。' +
      '二次确认：请求必须带 confirm:true 才真执行；否则拒绝执行并返回将执行的动作摘要，需再次发起带 confirm:true 的请求。',
    inputSchema: {
      type: 'object',
      properties: {
        cardId: { type: 'string', description: '卡片 id（来自 list_decisions）' },
        reason: { type: 'string', description: '结案理由' },
        confirm: { type: 'boolean', description: '二次确认：仅 true 时真执行' }
      },
      required: ['cardId', 'reason']
    }
  },
  {
    name: 'list_plans',
    description:
      '列出灵动岛计划库（只读）：每个计划的 planId/title/最新 revision/hash/更新时间与版本状态。' +
      '计划是岛侧真相源，rules.json 是编译产物；审查计划用 get_plan。',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number', description: '返回条数，默认 20，上限 50' } },
      required: []
    }
  },
  {
    name: 'get_plan',
    description:
      '读取一个计划版本的完整 Plan IR（只读）：目标、节点图、执行策略、验收条件、编译产物与 hash。' +
      'revision 缺省读最新版；不存在的 planId/revision 报业务错误。只读，不会部署或运行。',
    inputSchema: {
      type: 'object',
      properties: {
        planId: { type: 'string', description: '计划 id（来自 list_plans）' },
        revision: { type: 'number', description: '版本号（缺省最新版）' }
      },
      required: ['planId']
    }
  },
  {
    name: 'get_trace',
    description:
      '读取一轮运行的统一追踪（只读）：规则、计划版本、验证证据、裁决与规则级事实。' +
      '事实只有规则粒度（上游不携带 runId），返回里 factsScope 恒为 rule。找不到该轮时报业务错误。',
    inputSchema: {
      type: 'object',
      properties: {
        provider: { type: 'string', description: '循环实例 id（如 autoloop）' },
        runId: { type: 'number', description: '轮次编号' }
      },
      required: ['provider', 'runId']
    }
  },
  {
    name: 'list_feedback',
    description:
      '列出灵动岛按规则生成的优化建议（只读）：重试率、人工打断、长期无成功、验证失败、成本等。' +
      '建议只是 Proposal，采纳/应用必须在岛内人工确认；本工具不会修改任何规则。',
    inputSchema: {
      type: 'object',
      properties: { rule: { type: 'string', description: '只看某条规则（缺省全部）' } },
      required: []
    }
  }
]

/** 卡片摘要：字段白名单 + 防御式取值（外部输入永不抛错、缺省置空），多余属性不进响应。 */
function cardSummary(d: SuperDecision, now: number) {
  return {
    id: typeof d.id === 'string' ? d.id : '',
    kind: d.kind,
    rule: d.rule ?? null,
    lane: d.lane ?? null,
    title: typeof d.title === 'string' ? d.title : '',
    text: typeof d.text === 'string' ? d.text.slice(0, TEXT_LIMIT) : '',
    options: Array.isArray(d.options) ? d.options : [],
    recommend: typeof d.recommend === 'number' ? d.recommend : null,
    createdAt: typeof d.createdAt === 'number' ? d.createdAt : 0,
    ageMinutes:
      typeof d.createdAt === 'number' && d.createdAt > 0
        ? Math.max(0, Math.round((now - d.createdAt) / 60000))
        : null
  }
}

/** 动作结果也走白名单：注入方就算在返回对象上带出凭据字段，也进不了响应。 */
function actionResult(r: SuperActionResult) {
  return { ok: !!r.ok, message: r.message }
}

/** 卡片详情（get_decision）：与摘要同一套白名单/防御式取值，唯一区别是正文**不截断**——拍板要看到全文；
 *  另带 link/about（摘要不含，属拍板上下文）。多余属性（provider/cardId 等内部字段与混入凭据）一律不进响应。 */
function cardDetail(d: SuperDecision, now: number) {
  return {
    id: typeof d.id === 'string' ? d.id : '',
    kind: d.kind,
    title: typeof d.title === 'string' ? d.title : '',
    text: typeof d.text === 'string' ? d.text : '',
    options: Array.isArray(d.options) ? d.options : [],
    recommend: typeof d.recommend === 'number' ? d.recommend : null,
    rule: d.rule ?? null,
    lane: d.lane ?? null,
    about: d.about ?? null,
    link: d.link ?? null,
    createdAt: typeof d.createdAt === 'number' ? d.createdAt : 0,
    ageMinutes:
      typeof d.createdAt === 'number' && d.createdAt > 0
        ? Math.max(0, Math.round((now - d.createdAt) / 60000))
        : null
  }
}

interface RpcRequest {
  jsonrpc?: unknown
  id?: unknown
  method?: unknown
  params?: unknown
}

export class SuperMcpServer {
  private deps: SuperMcpDeps
  /** 共享密钥（--mcp-token）：空 = 本机信任模式（不鉴权）；非空 = 除 initialize 外每个请求必须带相同 _meta.token。 */
  private token: string
  constructor(deps: SuperMcpDeps, options?: { token?: string }) {
    this.deps = deps
    this.token = typeof options?.token === 'string' && options.token.trim() ? options.token : ''
  }

  /** 处理一行输入：返回要写回的一行 JSON；notification/畸形行/空行返回 null（fail-open，绝不抛错崩进程）。 */
  async handleLine(line: string): Promise<string | null> {
    let msg: unknown
    try { msg = JSON.parse(line) } catch { return null } // 畸形行：忽略不崩溃
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return null
    const req = msg as RpcRequest
    if (typeof req.method !== 'string') {
      // 有 id 却连 method 都没有：回 Invalid Request；连 id 都没有（无法归属）就静默丢弃
      return req.id !== undefined && req.id !== null
        ? this.errorLine(req.id, ERR_REQUEST, 'Invalid Request：缺少 method')
        : null
    }
    if (req.id === undefined || req.id === null) return null // notification：不回帧
    if (this.token && req.method !== 'initialize') {
      // 共享密钥模式：错误信息只说清要求，绝不回显期望值（防探针枚举）
      if (!this.tokenMatches(this.metaTokenOf(req.params))) {
        return this.errorLine(req.id, ERR_AUTH, '鉴权失败：本服务器以 --mcp-token 启用共享密钥，除 initialize 外每个请求必须在 params._meta.token 带上正确令牌')
      }
    }
    try {
      const result = await this.dispatch(req.method, req.params)
      return JSON.stringify({ jsonrpc: '2.0', id: req.id, result })
    } catch (e) {
      if (e instanceof RpcError) return this.errorLine(req.id, e.code, e.message)
      // 注入方抛错也归入业务拒：带上原始信息便于 Agent 自查，截断防刷屏
      return this.errorLine(req.id, ERR_BIZ, `处理失败：${clip(String((e as Error)?.message || e), 200)}`)
    }
  }

  /** 接真实 stdio：每行一个 JSON-RPC 消息，逐行处理、逐行写回。 */
  attach(readable: NodeJS.ReadableStream, writable: NodeJS.WritableStream): void {
    const rl = createInterface({ input: readable })
    rl.on('line', (line: string) => {
      void this.handleLine(line).then((out) => {
        if (out !== null) writable.write(out + '\n')
      })
    })
  }

  private async dispatch(method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case 'initialize':
        return this.initialize(params)
      case 'ping':
        return {}
      case 'tools/list':
        return this.toolsListing()
      case 'tools/call':
        return await this.toolsCall(params)
      default:
        throw new RpcError(ERR_METHOD, `未知方法：${method}`)
    }
  }

  /** 共享密钥模式下在工具描述前补鉴权约定（能走到 tools/list 说明已过闸，写明便于 Agent 自述调用）。 */
  private toolsListing(): unknown {
    if (!this.token) return { tools: TOOLS }
    const note =
      `【鉴权】本服务器以 --mcp-token 启用共享密钥：除 initialize 外的每个请求都必须在 params._meta.token 带上正确令牌，` +
      `缺失或不匹配返回 -32001。`
    return { tools: TOOLS.map((t) => ({ ...t, description: note + t.description })) }
  }

  /** 读请求 params._meta.token（MCP 的 params._meta 是客户端可见性元数据槽，放共享密钥不经查询串/环境变量）。 */
  private metaTokenOf(params: unknown): string {
    if (!params || typeof params !== 'object' || Array.isArray(params)) return ''
    const meta = (params as Record<string, unknown>)._meta
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return ''
    const t = (meta as Record<string, unknown>).token
    return typeof t === 'string' ? t : ''
  }

  /** 恒时比较：两侧各 sha256 成等长摘要再 timingSafeEqual，长度差与内容差都不从耗时侧漏。 */
  private tokenMatches(given: string): boolean {
    const want = createHash('sha256').update(this.token, 'utf8').digest()
    const got = createHash('sha256').update(given, 'utf8').digest()
    return timingSafeEqual(want, got)
  }

  private initialize(params: unknown) {
    const p = this.obj(params)
    const requested = typeof p.protocolVersion === 'string' && p.protocolVersion ? p.protocolVersion : DEFAULT_PROTOCOL_VERSION
    return {
      protocolVersion: requested,
      capabilities: { tools: { listChanged: false } },
      serverInfo: {
        name: this.deps.serverInfo?.name || 'agentic-island-super',
        version: this.deps.serverInfo?.version || '1.2.0'
      }
    }
  }

  private async toolsCall(params: unknown): Promise<unknown> {
    const p = this.obj(params)
    const name = typeof p.name === 'string' ? p.name : ''
    if (!name) throw new RpcError(ERR_PARAMS, 'params.name 必须是工具名字符串')
    const args = this.obj(p.arguments)
    if (name === 'list_decisions') return await this.toolListDecisions(args)
    if (name === 'get_decision') return await this.toolGetDecision(args)
    if (name === 'answer') return await this.toolAnswer(args)
    if (name === 'resolve') return await this.toolResolve(args)
    if (name === 'list_plans') return await this.toolListPlans(args)
    if (name === 'get_plan') return await this.toolGetPlan(args)
    if (name === 'get_trace') return await this.toolGetTrace(args)
    if (name === 'list_feedback') return await this.toolListFeedback(args)
    throw new RpcError(ERR_PARAMS, `未知工具：${name}`)
  }

  /** get_decision：按完整卡片 id 找卡并回不截断全文+上下文；查不到是业务错（-32000），不是参数错。 */
  private async toolGetDecision(args: Record<string, unknown>): Promise<unknown> {
    const cardId = this.requireCardId(args)
    const cards = await this.deps.decisions(MAX_LIMIT)
    const found = (Array.isArray(cards) ? cards : []).find((d) => d && d.id === cardId)
    if (!found) throw new RpcError(ERR_BIZ, `找不到卡片：${cardId}（不存在、已裁决或不在当前列表；用 list_decisions 取最新 id）`)
    const now = this.deps.now ? this.deps.now() : Date.now()
    return { content: [{ type: 'text', text: JSON.stringify(cardDetail(found, now)) }] }
  }

  private async toolListDecisions(args: Record<string, unknown>): Promise<unknown> {
    const raw = args.limit
    if (raw !== undefined && (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 1 || Math.floor(raw) !== raw)) {
      throw new RpcError(ERR_PARAMS, 'limit 必须是正整数')
    }
    const limit = Math.min(Math.floor(raw ?? DEFAULT_LIMIT), MAX_LIMIT)
    const cards = await this.deps.decisions(limit)
    const now = this.deps.now ? this.deps.now() : Date.now()
    const list = Array.isArray(cards) ? cards.map((c) => cardSummary(c, now)) : []
    return { content: [{ type: 'text', text: JSON.stringify(list) }] }
  }

  private async toolAnswer(args: Record<string, unknown>): Promise<unknown> {
    const cardId = this.requireCardId(args)
    const hasChoice = args.choice !== undefined && args.choice !== null
    if (hasChoice && (typeof args.choice !== 'number' || !Number.isFinite(args.choice))) {
      throw new RpcError(ERR_PARAMS, 'choice 必须是数字（选项下标）')
    }
    const hasText = typeof args.text === 'string' && args.text.length > 0
    if (!hasChoice && !hasText) throw new RpcError(ERR_PARAMS, '缺少回答内容：需提供 choice（选项下标）或 text（自由回答）')
    const text = hasText ? (args.text as string) : undefined
    const choice = hasChoice ? (args.choice as number) : undefined
    if (args.confirm !== true) {
      const brief = hasChoice ? `选项 ${choice}` : `自由回答「${clip(text!, 60)}」`
      throw new RpcError(
        ERR_BIZ,
        `需要二次确认，未执行：即将代替本人在岛回答卡片 ${cardId}（${brief}）。` +
          `请带 confirm:true 再次发起同一请求以执行。这些动作等同本人在岛拍板。`
      )
    }
    const r = await this.deps.answer(cardId, choice, text)
    if (!r.ok) throw new RpcError(ERR_BIZ, clip(r.error || '岛拒绝了这个动作', 200))
    return { content: [{ type: 'text', text: JSON.stringify(actionResult(r)) }] }
  }

  private async toolResolve(args: Record<string, unknown>): Promise<unknown> {
    const cardId = this.requireCardId(args)
    if (typeof args.reason !== 'string' || args.reason.trim().length === 0) {
      throw new RpcError(ERR_PARAMS, 'reason 必须是非空字符串（结案理由）')
    }
    if (args.confirm !== true) {
      throw new RpcError(
        ERR_BIZ,
        `需要二次确认，未执行：即将代替本人在岛结案卡片 ${cardId}（理由「${clip(args.reason, 60)}」）。` +
          `请带 confirm:true 再次发起同一请求以执行。这些动作等同本人在岛拍板。`
      )
    }
    const r = await this.deps.resolve(cardId, args.reason)
    if (!r.ok) throw new RpcError(ERR_BIZ, clip(r.error || '岛拒绝了这个动作', 200))
    return { content: [{ type: 'text', text: JSON.stringify(actionResult(r)) }] }
  }

  // ===== 只读审阅工具：计划库 / 运行追踪 / 优化建议（绝不产生副作用） =====
  private async toolListPlans(args: Record<string, unknown>): Promise<unknown> {
    if (!this.deps.plans) throw new RpcError(ERR_BIZ, '计划库未接线')
    const raw = args.limit
    if (raw !== undefined && (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 1 || Math.floor(raw) !== raw)) {
      throw new RpcError(ERR_PARAMS, 'limit 必须是正整数')
    }
    const limit = Math.min(Math.floor(raw ?? DEFAULT_LIMIT), 50)
    const plans = await this.deps.plans(limit)
    return { content: [{ type: 'text', text: JSON.stringify(Array.isArray(plans) ? plans.slice(0, limit) : []) }] }
  }

  private async toolGetPlan(args: Record<string, unknown>): Promise<unknown> {
    if (!this.deps.plan) throw new RpcError(ERR_BIZ, '计划库未接线')
    const planId = typeof args.planId === 'string' ? args.planId.trim() : ''
    if (!planId) throw new RpcError(ERR_PARAMS, 'planId 必须是非空字符串（来自 list_plans）')
    const revRaw = args.revision
    if (revRaw !== undefined && (typeof revRaw !== 'number' || !Number.isSafeInteger(revRaw) || revRaw < 1)) {
      throw new RpcError(ERR_PARAMS, 'revision 必须是正整数')
    }
    const r = await this.deps.plan(planId, revRaw as number | undefined)
    if (!r) throw new RpcError(ERR_BIZ, `找不到计划：${planId}${revRaw !== undefined ? ` rev ${String(revRaw)}` : ''}`)
    return { content: [{ type: 'text', text: JSON.stringify({ plan: r.plan, hash: r.hash }) }] }
  }

  private async toolGetTrace(args: Record<string, unknown>): Promise<unknown> {
    if (!this.deps.trace) throw new RpcError(ERR_BIZ, '运行追踪未接线')
    const provider = typeof args.provider === 'string' ? args.provider.trim() : ''
    if (!provider) throw new RpcError(ERR_PARAMS, 'provider 必须是非空字符串（如 autoloop）')
    const runId = args.runId
    if (typeof runId !== 'number' || !Number.isSafeInteger(runId) || runId < 0) {
      throw new RpcError(ERR_PARAMS, 'runId 必须是非负整数')
    }
    const trace = await this.deps.trace(provider, runId)
    if (!trace) throw new RpcError(ERR_BIZ, `找不到这一轮：${provider}:${runId}（可能已超出历史窗口或提供方已断开）`)
    return { content: [{ type: 'text', text: JSON.stringify(trace) }] }
  }

  private async toolListFeedback(args: Record<string, unknown>): Promise<unknown> {
    if (!this.deps.feedback) throw new RpcError(ERR_BIZ, '反馈建议未接线')
    const rule = typeof args.rule === 'string' && args.rule.trim() ? args.rule.trim() : undefined
    const list = await this.deps.feedback(rule)
    return { content: [{ type: 'text', text: JSON.stringify(Array.isArray(list) ? list : []) }] }
  }

  private requireCardId(args: Record<string, unknown>): string {
    const cardId = args.cardId
    if (typeof cardId !== 'string' || cardId.trim().length === 0) {
      throw new RpcError(ERR_PARAMS, 'cardId 必须是非空字符串（来自 list_decisions 的 id）')
    }
    return cardId
  }

  private obj(value: unknown): Record<string, unknown> {
    if (value === undefined || value === null) return {}
    if (typeof value !== 'object' || Array.isArray(value)) throw new RpcError(ERR_PARAMS, 'params 必须是对象')
    return value as Record<string, unknown>
  }

  private errorLine(id: unknown, code: number, message: string): string {
    return JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })
  }
}
