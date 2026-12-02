// 自然语言 → AI 自动编排循环链路（纯逻辑层）。渲染层与测试直载：
// LLM 调用与文件访问全部依赖注入（complete / 参数传入），除 chainComposer（本身零运行时依赖，
// 已确认可被 raw node --experimental-strip-types 直接加载）外不引任何运行时模块。
// 目标 schema 只有 ChainDoc：AI 的每个候选都必须过 readChainJson，绝不发明新形状。
// 本批升级（全部向后兼容：既有导出签名不动，只加可选参数与新导出）：
// ① 澄清优先于猜测（本地启发式，不烧模型调用）② 失败诊断消息与解析 ③ 上下文增强
// （无人接住事件 / 规则触发原文 / 12KB 截断标注）④ complete 超时兜底（超时按传输失败进修复回路）。
// 第二轮增强：⑤ 场景矩阵（detectScenario → planSystemFor 注入「场景适配」段；general 与 PLAN_SYSTEM 逐字相同）
// ⑥ 多轮迭代记忆（buildHistoryMd：会话摘要 ≤4KB 截断，经 super-ai-repair 的 extraFiles 进工作区）
// ⑦ 修订 diff（diffChain：候选与已存规则逐顶层字段 JSON 比较）⑧ plan 缺 verify 的默认补齐（withDefaultVerify）。
import { manualWhen, messageOf, readChainBundleJson, readChainJson, triggerOf } from './chainComposer.ts'
import type { ChainBundleDoc, ChainDoc } from './chainComposer.ts'
import { chainDocToCompiled, compilePlanToAutoloop, formatPlanDiagnostics, planFromRuleBundle } from '../../../shared/plan-compiler.ts'
import type { OrchestrationPlan } from '../../../shared/super-orchestration'
import type { AutoloopRuleWhen, AutoloopRules } from '../../../shared/protocol'

export interface PackTemplateInfo { id: string; label: string; desc?: string }

// ===== 1) 编排上下文：把现有配置压成给 LLM 的紧凑 JSON（白名单挑选，密钥类字段在此天然丢失） =====

/** 上下文的附加线索（全部可选且有界）：无人接住的事件供 AI 顺势补链，最近触发的规则供 AI 避开重复。 */
export interface OrchestrationHints {
  /** 最近无人接住的事件（最多取 8 条）。 */
  unrouted?: { source: string; type: string }[]
  /** 最近已触发过的规则名（最多取 8 个，空白项丢弃）。 */
  recentRuleTriggers?: string[]
}

const CONTEXT_LIMIT_BYTES = 12 * 1024
// renderer 与 raw node 都内置 TextEncoder：不引运行时模块也能按真实字节数算预算（中文 3 字节/字）。
const utf8Bytes = (s: string): number => new TextEncoder().encode(s).length

const triggerSummary = (w?: AutoloopRuleWhen): string => {
  if (!w || (!w.cron && !w.source)) return '未配置'
  const t = triggerOf(w)
  if (t === 'manual') return '仅手动'
  if (t === 'cron') return `定时 ${w.cron || '（未填）'}`
  return `事件 ${w.source} · ${(w.types || []).join('、')}`
}

export function orchestrationContext(base: AutoloopRules, packTemplates: PackTemplateInfo[], hints?: OrchestrationHints): string {
  const sources: Record<string, { name?: string }> = {}
  for (const [id, def] of Object.entries(base.sources || {})) sources[id] = { name: def?.name }
  const agents: Record<string, { use?: string; worker?: string }> = {}
  for (const [id, def] of Object.entries(base.agents || {})) agents[id] = { use: def?.use, worker: def?.worker }
  // rules[].when 是触发原文（含通配模式）：AI 看得见精确模式才避得开重复触发。
  const rules = (base.rules || []).map(r => ({ name: r?.name, trigger: triggerSummary(r?.when), when: r?.when || {}, to: r?.to }))
  const packs = packTemplates.map(t => ({ id: t.id, label: t.label, ...(t.desc?.trim() ? { desc: t.desc.trim().slice(0, 160) } : {}) }))
  const unrouted = (hints?.unrouted || []).slice(0, 8)
    .map(e => ({ source: String(e?.source ?? '').slice(0, 64), type: String(e?.type ?? '').slice(0, 64) }))
    .filter(e => e.source || e.type)
  const recent = (hints?.recentRuleTriggers || []).map(s => String(s ?? '').trim()).filter(Boolean).slice(0, 8)
  const payload: Record<string, unknown> = { sources, agents, rules, packs }
  if (unrouted.length) payload.unroutedEvents = unrouted
  if (recent.length) payload.recentRuleTriggers = recent
  // 绝不含 ownerKey/密钥/记忆内容：每个字段都是上面逐个挑出来的。
  const full = JSON.stringify(payload)
  if (utf8Bytes(full) <= CONTEXT_LIMIT_BYTES) return full
  // 超预算只砍规则摘要段（其余段本来就小且不可再生），截断必须显式标注，绝不静默丢内容。
  const kept = [...rules]
  let out = ''
  do {
    kept.pop()
    out = JSON.stringify({ ...payload, rules: kept, rulesNote: '规则摘要（已截断），仅保留靠前的部分' })
  } while (kept.length > 0 && utf8Bytes(out) > CONTEXT_LIMIT_BYTES)
  return out
}

// ===== 2) 系统提示：编排架构师（manualWhen 精确形状动态嵌入，改 chainComposer 不会失同步） =====

const MANUAL_TRIGGER = JSON.stringify(manualWhen())

export const PLAN_SYSTEM = [
  '你是循环链路编排架构师：把用户的自然语言诉求编译成一条可保存的增量链路文档（ChainDoc）。',
  '输出协议（硬性）：只输出一个 ```json 代码块，代码块外不得有任何文字；顶层字段为',
  '{"rationale"(≤80字,说明触发方式/Agent/验证的设计取舍),"sources","agents","rules","verify"}。',
  '',
  '逐字段约束：',
  '- rules 必须恰有一条规则；name 不与上下文已有规则重名。',
  '- sources 与 agents 只登记本链新增的（各最多一个）；上下文已有的资源一律只写引用 id，绝不重复登记。',
  '- rules[0].when 三选一：',
  `  ① 仅手动（默认优先）：${MANUAL_TRIGGER} —— 用户没有明确要求定时或事件时，一律用它起步：保存后不会自动派发任务，由人确认试跑；`,
  '  ② 定时：{"cron":"分 时 日 月 周"} 五段 cron，例如 "0 22 * * *"；',
  '  ③ 事件：{"source":"来源id","types":["类型或 a.b.* 前缀模式"]}；来源必须是上下文已有 id，或本链 sources 新增的；',
  '    上下文已有规则的 when 触发原文就是用来比对的：新触发不要与之相同、也不要是它的前缀通配重叠。',
  '- rules[0].to：执行 Agent 的 id，必须是上下文 agents 已有的 id 或本链 agents 新增的 id；',
  '  新增 Agent 必须带 name、use、worker，worker 只能填上下文 agents 里已出现的 worker 值，绝不编造机器名。',
  '- rules[0].cwd：绝对路径或 ~/ 开头；不确定就写 "~/"。',
  '- rules[0].prompt：用中文写清任务、边界（改前先问/只读/失败即报）与汇报方式；不写 skill 时 prompt 必填。',
  '- verify 可省略；给出时为 {"enabled":布尔,"commands":[命令数组]}，commands 可留空数组（只取 git 证据），不得编造本链做不到的验证命令。',
  '- 只按以上形状输出；拿不准的细节宁可留空，不要发明字段、不要凭空新增来源或 Agent。'
].join('\n')

// ===== 3) few-shot：从 mbd 领域包三模板提炼的最小 ChainDoc 例（纯 ChainDoc，不带 rationale） =====

const PLAN_EXAMPLES: { title: string; doc: unknown }[] = [
  {
    title: '范例一（定时 · 「模型回归守夜」模板）：每晚自动回归，引用已有 Agent、不新增资源',
    doc: {
      sources: {},
      agents: {},
      rules: [{ name: '模型回归守夜', when: { cron: '0 22 * * *' }, to: 'claude', cwd: '~/sim/project', group: 'matlab', prompt: '按项目说明加载测试并回归；整理失败日志，修改前先提问。' }],
      verify: { enabled: false, commands: [] }
    }
  },
  {
    title: '范例二（事件 · 「需求交付闭环」模板）：回写事件触发，新增一个来源并带读回验证',
    doc: {
      sources: { local: { name: '本机' } },
      agents: {},
      rules: [{ name: '需求交付闭环', when: { source: 'local', types: ['polarion.write.*'] }, to: 'claude', cwd: '~/sim/project',
        prompt: '按事件携带的需求 ID 读取需求详情并实现对应修改；写回前先读字段枚举，任何写失败立即报告、不要重试。',
        emits: { source: 'local', types: ['polarion.done'] } }],
      verify: { enabled: false, commands: ['node ./polarion-readback.mjs'] }
    }
  },
  {
    title: '范例三（事件 · 「仿真失败分诊」模板）：最简分诊，无验证门',
    doc: {
      sources: { local: { name: '本机' } },
      agents: {},
      rules: [{ name: '仿真失败分诊', when: { source: 'local', types: ['sim.*'] }, to: 'claude', cwd: '~/sim/project', prompt: '读取失败日志定位原因；修改前先提问，结论经回问卡汇报。' }]
    }
  }
]

export function buildPlanUser(requirement: string, context: string): string {
  return [
    '用户诉求：',
    requirement.trim(),
    '',
    '现有编排上下文（sources/agents/rules 为已有资源，只能引用 id，不得重复登记；',
    'rules[].when 为已有规则的触发原文，新规则的触发不要与之重复或前缀重叠；',
    'packs 为领域包模板，可借鉴其触发与验证设计；',
    'unroutedEvents 为最近无人接住的事件，若与诉求相关可顺势编排接住；',
    'recentRuleTriggers 为最近已触发过的规则，避开同一时间窗重复触发）：',
    context,
    '',
    '范例（三条最小 ChainDoc，均已通过校验；正式输出请另在顶层加 rationale 字段）：',
    ...PLAN_EXAMPLES.map(ex => `${ex.title}：\n\`\`\`json\n${JSON.stringify(ex.doc, null, 2)}\n\`\`\``),
    '',
    '请按系统提示为上述诉求输出编排 JSON：一个 ```json 代码块，顶层含 rationale。'
  ].join('\n')
}

// ===== 4) 回复解析：围栏/前后缀容错 → 首个能过校验的平衡大括号块 → readChainJson =====

/** 逐个截取文本里平衡的大括号块（字符串感知），前后缀与非 JSON 的花括号自动跳过。 */
function balancedBlocks(text: string): string[] {
  const blocks: string[] = []
  let from = 0
  while (from <= text.length) {
    const start = text.indexOf('{', from)
    if (start < 0) break
    let depth = 0, inStr = false, esc = false, end = -1
    for (let i = start; i < text.length; i++) {
      const c = text[i]
      if (inStr) {
        if (esc) esc = false
        else if (c === '\\') esc = true
        else if (c === '"') inStr = false
        continue
      }
      if (c === '"') inStr = true
      else if (c === '{') depth++
      else if (c === '}') { depth--; if (depth === 0) { end = i; break } }
    }
    if (end < 0) break // 未闭合：后面也不会有完整的块
    blocks.push(text.slice(start, end + 1))
    from = end + 1
  }
  return blocks
}

export type PlanReply =
  | { ok: true; doc: ChainDoc; rationale?: string; plan?: OrchestrationPlan; compiledHash?: string }
  | { ok: false; error: string }

// ===== 4b) AI 候选的严格键校验：readChainJson 的 shapeFields 只查已知字段类型、对未知键宽容
// （chainComposer 刻意设计：JSON 校对必须保留手写未来上游字段的能力，勿改）；但 AI 规划候选不经人工
// 逐字段过目就标「已通过链路校验」，幻觉字段（如 rules[0].trigger）要到向导官方 check 才打回、逼用户
// 手动重新规划——修复回路本应自动兜住。此关卡只加在 AI 规划摄取路径（新建与修订共用 extractPlanReply）：
// 键集与 chainComposer shapeFields 及 shared/protocol 的上游字段严格对齐；已知键类型错误不在此重查
//（readChainJson 已查并原样带出中文错误）。

// 已知键清单（来源：chainComposer.readChainJson 的 shapeFields 键集 + shared/protocol
// AutoloopRuleDef / AutoloopRuleWhen / AutoloopSourceDef / AutoloopAgentDef 的上游字段）：
const PLAN_RULE_KEYS = ['name', 'to', 'cwd', 'prompt', 'skill', 'title', 'group', 'parallel', 'maxActive', 'tell', 'resume', 'channels', 'when', 'emits']
const PLAN_WHEN_KEYS = ['cron', 'source', 'types']
const PLAN_EMITS_KEYS = ['source', 'types']
const PLAN_SOURCE_KEYS = ['name', 'adapter']
const PLAN_AGENT_KEYS = ['name', 'worker', 'use', 'access', 'program', 'command', 'model', 'effort', 'tier', 'maxActive', 'timeout']

const planObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

const planUnknown = (value: unknown, known: string[]): string[] =>
  planObj(value) ? Object.keys(value).filter(k => !known.includes(k)) : []

/** 纯函数，永不抛错：返回「<路径> 不认识的字段 <键>（AI 幻觉字段，请删除）」列表；rules[0]/when/emits/sources/agents 逐路径扫未知键。 */
export function strictPlanIssues(doc: unknown): string[] {
  const issues: string[] = []
  if (!planObj(doc)) return issues
  // 与 readChainJson 的 envelope 判定一致：没有 rules/rule/sources/agents 时整份 JSON 就是裸规则（verify 被读作顶层 verify）
  const bare = !('rules' in doc || 'rule' in doc || 'sources' in doc || 'agents' in doc)
  const rule = bare ? doc : (Array.isArray(doc.rules) ? doc.rules[0] : doc.rule)
  for (const k of planUnknown(rule, PLAN_RULE_KEYS)) {
    if (bare && k === 'verify') continue // 裸形状下顶层 verify 已被 readChainJson 收作信封 verify，属合法
    issues.push(`rules[0] 不认识的字段 ${k}（AI 幻觉字段，请删除）`)
  }
  for (const [part, keys] of [['when', PLAN_WHEN_KEYS], ['emits', PLAN_EMITS_KEYS]] as const)
    for (const k of planUnknown(planObj(rule) ? rule[part] : undefined, keys))
      issues.push(`rules[0].${part} 不认识的字段 ${k}（AI 幻觉字段，请删除）`)
  for (const table of ['sources', 'agents'] as const) {
    if (!planObj(doc[table])) continue
    for (const [id, def] of Object.entries(doc[table]))
      for (const k of planUnknown(def, table === 'sources' ? PLAN_SOURCE_KEYS : PLAN_AGENT_KEYS))
        issues.push(`${table}.${id} 不认识的字段 ${k}（AI 幻觉字段，请删除）`)
  }
  return issues
}

/** rationale 是给评审看的元字段，不属于 ChainDoc：校验前剥掉，非法时错误原样带出。 */
export function extractPlanReply(text: string): PlanReply {
  const blocks = balancedBlocks(String(text ?? ''))
  if (!blocks.length) return { ok: false, error: '回复里没有找到 JSON 对象；请只输出一个 ```json 代码块' }
  let firstError = ''
  for (const block of blocks) {
    let parsed: unknown
    try { parsed = JSON.parse(block) } catch (e) { firstError ||= `JSON 解析失败：${messageOf(e)}`; continue }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { firstError ||= '编排 JSON 顶层须为对象'; continue }
    const obj = parsed as Record<string, unknown>
    const rationale = typeof obj.rationale === 'string' ? obj.rationale.trim().slice(0, 200) : undefined
    delete obj.rationale
    try {
      const doc = readChainJson(JSON.stringify(obj))
      // readChainJson 成功后再跑严格键校验：幻觉字段在摄取处打回修复回路，不再流到向导官方 check
      const issues = strictPlanIssues(obj)
      if (issues.length) {
        firstError ||= issues.length > 1 ? `${issues[0]}（另有 ${issues.length - 1} 处同类幻觉字段）` : issues[0]
        continue
      }
      // Plan IR 闸：候选必须能构成合法计划图并编译到当前目标；不支持的节点/环/结构错误
      // 在摄取处打回修复回路，而不是等到保存或官方 check 才暴露（计划是岛侧真相源）。
      const { plan, compiled } = chainDocToCompiled({ doc, source: doc.rules[0]?.name })
      if (!compiled.ok) {
        firstError ||= `计划编译未通过：${formatPlanDiagnostics(compiled.diagnostics)}`
        continue
      }
      return { ok: true, doc, ...(rationale ? { rationale } : {}), plan, compiledHash: compiled.hash }
    } catch (e) { firstError ||= messageOf(e) }
  }
  return { ok: false, error: firstError || '回复里的 JSON 无法通过链路校验' }
}

// ===== 5) 修复消息：上一版 JSON + 校验错误原文，只修错误不动其余 =====

export function buildRepairUser(prevJson: string, error: string): string {
  return [
    '你上一轮输出的链路 JSON 未通过校验。',
    '',
    '上一版 JSON：',
    prevJson,
    '',
    '校验错误（必须解决这一条）：',
    error,
    '',
    '要求：只修错误指出的问题，其余内容一律不动；重发完整链路 JSON（仍是一个 ```json 代码块，顶层含 rationale）。'
  ].join('\n')
}

// ===== 6) 澄清优先于猜测：本地启发式找出诉求缺口，命中就不烧模型调用 =====

export type ClarifyKey = 'trigger' | 'cwd' | 'target'
export interface ClarifyQuestion { key: ClarifyKey; question: string; options: string[] }

// 触发线索：时间/频率词、事件词；全部在 toLowerCase 后匹配（中文不受影响，英文大小写都命中）。
const TRIGGER_HINTS = [
  '每天', '每日', '每晚', '每周', '每星期', '每月', '每年', '每小时', '每半小时', '每隔', '每逢', '定时', '定期', '周期', '准时', '整点',
  '上午', '中午', '下午', '傍晚', '晚上', '夜里', '夜间', '凌晨', '清晨', '清早', '早上', '早晨', '周末', '工作日', '礼拜',
  '周一', '周二', '周三', '周四', '周五', '周六', '周日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日', '星期天',
  '手动', '事件', '触发', '一旦', '收到', '当有', '有新', '变更', '变化', '失败', '失败时', '失败后',
  '完成后', '跑完', '执行完', '结束后', '做完', '写完', '提交', '推送', '写入', '保存后', '落盘', '报警', '告警', '报错', '异常', '到达',
  'hook', 'webhook', 'cron', 'schedule', 'interval', 'daily', 'weekly', 'monthly', 'hourly'
]
// 目录线索：路径词或路径形状（~/、盘符、POSIX 绝对路径）。
const CWD_HINTS = ['目录', '路径', '文件夹', '仓库', '项目', '根目录', '工作区', '工作目录', 'workspace', 'cwd', 'repo', 'directory', 'folder', 'path']
const CWD_SHAPE = /~[\\/]|[a-z]:[\\/]|(^|[^a-z0-9])\/[^\s/]/
// 执行内容线索：动作/对象词；「帮我/帮忙」本身就是明确的任务表述。
const TARGET_HINTS = [
  '帮我', '帮忙', '跑', '执行', '检查', '分析', '生成', '整理', '统计', '汇总', '回归', '测试', '构建', '编译', '部署', '发布', '备份',
  '监控', '巡检', '维护', '审查', '审核', '评审', '总结', '提醒', '报告', '汇报', '发送', '发消息', '发邮件', '翻译', '清理', '同步',
  '下载', '上传', '记录', '更新', '修复', '排查', '诊断', '查询', '检索', '搜索', '扫描', '抓取', '校验', '验证', '对比', '导出', '导入',
  '合并', '转换', '截图', '录屏', '分诊', '归档', '回复', '答复', '起草', '撰写', '编写', '改写', '盯', '写'
]

const hasAny = (text: string, words: string[]): boolean => words.some(w => text.includes(w))

const TRIGGER_SHAPE = /\d{1,2}[:：]\d{2}|\d{1,2}\s*点|[零一二两三四五六七八九十]+\s*点|每\s*\d+\s*(分钟|小时|天|日|周|秒)|\d+\s*(分钟|小时|秒|天)/

/** 纯启发式，永不抛错：诉求缺哪个关键信息就报哪个；都齐了返回空数组。提到已有来源（id/展示名）视为触发已明确。 */
export function needsClarification(requirement: string, base: AutoloopRules): ClarifyKey[] {
  const text = String(requirement ?? '').toLowerCase()
  if (!text.trim()) return ['trigger', 'cwd', 'target']
  let trigger = hasAny(text, TRIGGER_HINTS) || TRIGGER_SHAPE.test(text)
  if (!trigger) {
    for (const [id, def] of Object.entries(base?.sources || {})) {
      if ((id && text.includes(id.toLowerCase())) || (def?.name && text.includes(String(def.name).toLowerCase()))) { trigger = true; break }
    }
  }
  const missing: ClarifyKey[] = []
  if (!trigger) missing.push('trigger')
  if (!hasAny(text, CWD_HINTS) && !CWD_SHAPE.test(text)) missing.push('cwd')
  if (!hasAny(text, TARGET_HINTS)) missing.push('target')
  return missing
}

// 澄清问题的本地常识值：planChain 的闸门用它零成本出题；buildClarifyUser 把它作为建议喂给 LLM 打磨。
const CLARIFY_ASKS: Record<ClarifyKey, { label: string; question: string; options: string[] }> = {
  trigger: { label: '触发方式', question: '这条链路什么时候触发？', options: ['每天早上 9 点', '每小时', '事件触发'] },
  cwd: { label: '执行目录', question: '任务在哪个目录下执行？', options: ['~/（主目录）', '当前项目根目录', '自定义绝对路径'] },
  target: { label: '执行内容', question: '具体要执行什么内容？', options: ['跑一遍项目测试并汇总失败', '检查仓库改动并写简报', '盯日志里的报错并分诊'] }
}

export function clarifyQuestions(missing: ClarifyKey[]): ClarifyQuestion[] {
  const keys = (Array.isArray(missing) ? missing : []).filter(k => k === 'trigger' || k === 'cwd' || k === 'target')
  return [...new Set(keys)].map(key => ({ key, question: CLARIFY_ASKS[key].question, options: [...CLARIFY_ASKS[key].options] }))
}

/** 给 LLM 的澄清出题消息：只问 missing 的维度，本地常识值随消息给出，LLM 只做贴合诉求的润色。 */
export function buildClarifyUser(missing: ClarifyKey[], requirement: string): string {
  const asks = clarifyQuestions(missing)
  if (!asks.length) return ''
  return [
    '用户诉求：',
    String(requirement ?? '').trim(),
    '',
    '这份诉求信息不全，需要向用户澄清。只问下面列出的维度，不要多问：',
    ...asks.map(q => `- key="${q.key}"（${CLARIFY_ASKS[q.key].label}）${q.question} 本地常识建议：${q.options.join(' / ')}；`),
    '',
    '输出协议（硬性）：只输出一个 ```json 代码块，代码块外不得有任何文字；顶层为',
    '{"questions":[{"key":"trigger|cwd|target","question"(≤60字,一句话问清该维度),"options"(字符串数组,≤3条可选建议)}]}；',
    'questions 只含上面列出的 key，顺序保持一致；建议项用本地常识值或更贴合诉求的变体。'
  ].join('\n')
}

export type ClarifyReply = { ok: true; questions: ClarifyQuestion[] } | { ok: false; error: string }

/** 澄清回复解析：同围栏容错；key 去重、question 缺失回退本地默认、options 只留非空字符串且最多 3 条。 */
export function extractClarify(text: string): ClarifyReply {
  const blocks = balancedBlocks(String(text ?? ''))
  if (!blocks.length) return { ok: false, error: '回复里没有找到 JSON 对象；请只输出一个 ```json 代码块' }
  let firstError = ''
  for (const block of blocks) {
    let parsed: unknown
    try { parsed = JSON.parse(block) } catch (e) { firstError ||= `JSON 解析失败：${messageOf(e)}`; continue }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { firstError ||= '澄清 JSON 顶层须为对象'; continue }
    const raw = (parsed as Record<string, unknown>).questions
    if (!Array.isArray(raw) || !raw.length) { firstError ||= 'questions 须为非空数组'; continue }
    const questions: ClarifyQuestion[] = []
    for (const item of raw) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) { firstError ||= 'questions 项须为对象'; continue }
      const entry = item as Record<string, unknown>
      const key = entry.key
      if (key !== 'trigger' && key !== 'cwd' && key !== 'target') { firstError ||= `不认识的澄清维度 ${JSON.stringify(key)}（只支持 trigger/cwd/target）`; continue }
      if (questions.some(q => q.key === key)) continue
      const options = Array.isArray(entry.options)
        ? entry.options.filter((o): o is string => typeof o === 'string' && !!o.trim()).map(o => o.trim().slice(0, 60)).slice(0, 3)
        : []
      const question = typeof entry.question === 'string' && entry.question.trim() ? entry.question.trim().slice(0, 80) : CLARIFY_ASKS[key].question
      questions.push({ key, question, options })
    }
    if (questions.length) return { ok: true, questions }
  }
  return { ok: false, error: firstError || '回复里的 JSON 无法通过澄清校验' }
}

// ===== 7) 失败诊断：把当前编排 + 失败信息交给 LLM 复盘（供 UI 失败结论卡的「AI 诊断」调用） =====

export interface PlanFailure { outcome: string; error?: string; summary?: string }

export function buildDiagnoseUser(currentDocJson: string, failure: PlanFailure): string {
  const f = failure && typeof failure === 'object' ? failure : ({} as PlanFailure)
  const line = (label: string, v?: string, cap = 600): string => (v && v.trim() ? `${label}：${v.trim().slice(0, cap)}` : '')
  return [
    '当前链路 JSON：',
    String(currentDocJson ?? '').trim() || '（空）',
    '',
    '这轮运行的结果：',
    line('结果', f.outcome, 200) || '结果：未提供',
    line('失败信息', f.error),
    line('运行小结', f.summary),
    '',
    '请以编排架构师身份诊断这次失败的原因，并给出用户能照着做的下一步。',
    '输出协议（硬性）：只输出一个 ```json 代码块，代码块外不得有任何文字；顶层字段为',
    '{"diagnosis"(≤120字,失败原因判断),"suggestion"(≤160字,下一步建议),"reviseHint"(可选,≤120字,若应修订编排,指出改哪个字段、怎么改)}。',
    '宁可承认信息不足，也不要编造上文没有出现的错误细节。'
  ].join('\n')
}

export type DiagnoseReply =
  | { ok: true; diagnosis: string; suggestion: string; reviseHint?: string }
  | { ok: false; error: string }

/** 诊断回复解析：同围栏容错；diagnosis/suggestion 按约定字数截断，reviseHint 可选。 */
export function extractDiagnose(text: string): DiagnoseReply {
  const blocks = balancedBlocks(String(text ?? ''))
  if (!blocks.length) return { ok: false, error: '回复里没有找到 JSON 对象；请只输出一个 ```json 代码块' }
  let firstError = ''
  for (const block of blocks) {
    let parsed: unknown
    try { parsed = JSON.parse(block) } catch (e) { firstError ||= `JSON 解析失败：${messageOf(e)}`; continue }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { firstError ||= '诊断 JSON 顶层须为对象'; continue }
    const obj = parsed as Record<string, unknown>
    const diagnosis = typeof obj.diagnosis === 'string' ? obj.diagnosis.trim().slice(0, 120) : ''
    const suggestion = typeof obj.suggestion === 'string' ? obj.suggestion.trim().slice(0, 160) : ''
    if (!diagnosis || !suggestion) { firstError ||= 'diagnosis 与 suggestion 都须为非空字符串（≤120字 / ≤160字）'; continue }
    const reviseHint = typeof obj.reviseHint === 'string' && obj.reviseHint.trim() ? obj.reviseHint.trim().slice(0, 120) : undefined
    return { ok: true, diagnosis, suggestion, ...(reviseHint ? { reviseHint } : {}) }
  }
  return { ok: false, error: firstError || '回复里的 JSON 无法通过诊断校验' }
}

// ===== 8) 触发重叠预警：新候选的事件类型与已有规则语义重叠时，供 UI 提前点名 =====

export interface TriggerOverlapHit { rule: string; source: string; pattern: string; type: string }

/** 精确相等，或一方为另一方的前缀通配（a.b.* 覆盖 a.b.c，也覆盖更窄的 a.b.c.*）。 */
const typeOverlaps = (a: string, b: string): boolean => {
  if (a === b) return true
  const pa = a.endsWith('.*') ? a.slice(0, -1) : undefined
  const pb = b.endsWith('.*') ? b.slice(0, -1) : undefined
  return (!!pa && b.startsWith(pa)) || (!!pb && a.startsWith(pb))
}

/** 纯函数：候选必须是事件触发，已有规则跳过手动/定时；只比 types（来源不同也可能同型撞车，预警宁多勿漏）。 */
export function triggerOverlap(doc: ChainDoc, base: AutoloopRules): TriggerOverlapHit[] {
  const when = doc?.rules?.[0]?.when
  const candidate = Array.isArray(when?.types) ? when.types.filter((t): t is string => typeof t === 'string') : []
  if (!when || triggerOf(when) !== 'event' || !candidate.length) return []
  const hits: TriggerOverlapHit[] = []
  for (const rule of base?.rules || []) {
    const w = rule?.when
    if (!w || triggerOf(w) !== 'event' || !Array.isArray(w.types)) continue
    for (const pattern of w.types) {
      if (typeof pattern !== 'string') continue
      for (const type of candidate) {
        if (typeOverlaps(pattern, type)) hits.push({ rule: rule.name, source: w.source || '', pattern, type })
      }
    }
  }
  return hits
}

// ===== 9) 完整编排流程：澄清闸门 → 首次生成 → 解析 → 失败带错修复（最多 2 轮）→ complete 超时兜底 =====

export interface CompleteResult { ok: boolean; text?: string; error?: string }
export type Complete = (system: string, user: string) => Promise<CompleteResult>

export interface PlanDeps {
  requirement: string
  base: AutoloopRules
  packTemplates: PackTemplateInfo[]
  complete: Complete
  /** 预留：第二批 UI 传当前时刻（失败重试节流/展示用）；本批纯逻辑不消费。 */
  now?: number
  /** 澄清优先：true 且本地启发式发现诉求缺关键信息时，直接返回澄清问题，不消耗模型调用；默认 false 保持既有行为。 */
  clarify?: boolean
  /** 单次模型调用超时毫秒（默认 120000；传 0 或负数表示不限时）。超时按传输失败进修复回路原样重发，预算耗尽才报错。 */
  llmTimeoutMs?: number
}

export type PlanOutcome =
  | { ok: true; doc: ChainDoc; rationale: string; repairs: number }
  | { ok: false; needInput: true; questions: ClarifyQuestion[]; error: string; attempts: 0 }
  | { ok: false; needInput?: false; questions?: undefined; error: string; attempts: number }

const MAX_REPAIRS = 2
const DEFAULT_LLM_TIMEOUT_MS = 120_000

type AttemptResult = CompleteResult & { timedOut?: boolean }

const withTimeout = async (call: Promise<CompleteResult>, timeoutMs: number): Promise<AttemptResult> => {
  if (!(timeoutMs > 0)) return await call
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      call,
      new Promise<AttemptResult>(resolve => {
        timer = setTimeout(() => resolve({ ok: false, error: `模型调用超时（${Math.round(timeoutMs / 100) / 10}s），未收到完整回复`, timedOut: true }), timeoutMs)
      })
    ])
  } finally { if (timer) clearTimeout(timer) }
}

export async function planChain(deps: PlanDeps): Promise<PlanOutcome> {
  if (deps.clarify) {
    const missing = needsClarification(deps.requirement, deps.base)
    if (missing.length) {
      const ask = missing.map(k => CLARIFY_ASKS[k].label).join('、')
      return { ok: false, needInput: true, questions: clarifyQuestions(missing), error: `诉求还缺：${ask}，请先澄清再规划`, attempts: 0 }
    }
  }
  const context = orchestrationContext(deps.base, deps.packTemplates)
  let user = buildPlanUser(deps.requirement, context)
  // 场景适配：general 场景与 PLAN_SYSTEM 逐字相同，其余按 detectScenario 追加「场景适配」段（全程同一份，含修复轮）
  const system = planSystemFor(deps.requirement)
  let attempts = 0, repairs = 0, lastError = ''
  while (true) {
    const timeoutMs = typeof deps.llmTimeoutMs === 'number' ? deps.llmTimeoutMs : DEFAULT_LLM_TIMEOUT_MS
    const res = await withTimeout(deps.complete(system, user), timeoutMs)
    attempts++
    if (!res.ok) {
      // 超时是传输层失败，但多为暂时抖动：还有预算就原样重发同一消息（已花的等待不白费），预算耗尽才报错。
      if (res.timedOut && repairs < MAX_REPAIRS) { repairs++; continue }
      return { ok: false, error: res.error || '模型调用失败', attempts }
    }
    if (!res.text?.trim()) return { ok: false, error: '模型返回了空回复', attempts }
    const parsed = extractPlanReply(res.text)
    if (parsed.ok) return { ok: true, doc: parsed.doc, rationale: parsed.rationale || '', repairs }
    lastError = parsed.error
    if (repairs >= MAX_REPAIRS) return { ok: false, error: lastError, attempts }
    repairs++
    user = buildRepairUser(balancedBlocks(res.text)[0] ?? res.text, lastError)
  }
}

// ===== 10) 修订消息：对已有编排按用户问题修改；解析复用 extractPlanReply =====

export function buildReviseUser(currentDocJson: string, problem: string, context: string): string {
  return [
    '当前链路 JSON：',
    currentDocJson,
    '',
    '用户对这份编排提出的问题：',
    problem.trim(),
    '',
    '现有编排上下文（已有资源只写引用 id；确需新增的资源仍须在 sources/agents 登记）：',
    context,
    '',
    '要求：按问题修改这份编排；未涉及的字段保持不变；输出修订后的完整链路 JSON（一个 ```json 代码块，顶层 rationale 改写为本次修订说明，≤80字）。'
  ].join('\n')
}

// ===== 11) 场景矩阵：按诉求关键词把规划分派到 schedule / event / watch / general，注入对应指引 =====

export type PlanScenario = 'schedule' | 'event' | 'watch' | 'general'

// 词表按「schedule → event → watch」顺序先命中先得：一个诉求同时命中多类时，最靠前的场景赢
// （如「每天监控构建产物」按 schedule 出指引——它本质是定时任务，cron 格式指引优先级更高）。
const SCENARIO_WORDS: [PlanScenario, string[]][] = [
  ['schedule', ['每天', '每日', '每晚', '每周', '每月', '每年', '每小时', '定时', '定期', '周期', '准时', '整点', 'cron', 'schedule', 'daily', 'weekly', 'monthly', 'hourly', 'interval']],
  ['event', ['事件', '收到', 'webhook', '变更', '触发', 'hook', '一有', '当有']],
  ['watch', ['监控', '巡检', '盯', '看住', 'watch', '观察', '守着']]
]

/** 纯启发式，永不抛错：小写后按固定顺序查词表，全部未命中归 general。 */
export function detectScenario(requirement: string): PlanScenario {
  const text = String(requirement ?? '').toLowerCase()
  for (const [scenario, words] of SCENARIO_WORDS) if (hasAny(text, words)) return scenario
  return 'general'
}

/** 「场景适配」段：追加在 PLAN_SYSTEM 之后；general 返回空串（系统提示保持逐字不变）。 */
export function scenarioSection(scenario: PlanScenario): string {
  switch (scenario) {
    case 'schedule':
      return [
        '场景适配（定时类诉求）：',
        '- rules[0].when.cron 必须是五段表达式（分 时 日 月 周），并在 rationale 里附一句人话解释（如「即每晚 22 点」）。',
        '- 频率词要落到具体时刻：「每天/每晚」→ 给出确切的小时分钟，不要写 "* * * * *" 这类全通配。'
      ].join('\n')
    case 'event':
      return [
        '场景适配（事件类诉求）：',
        '- rules[0].when.types 用小写点分类型（如 sim.fail、polarion.write.done），通配写成 a.b.* 前缀模式；',
        '- rationale 里给一句路由预演：对照上下文 rules[].when 的触发原文，说明该类型会不会被已有规则同时接住。'
      ].join('\n')
    case 'watch':
      return [
        '场景适配（监控类诉求）：',
        '- rules[0].cwd 必须指向被监控对象所在目录（仓库/日志目录），不要写 ~/；',
        '- 产物心跳（岛侧 watchFiles 陪伴设置）不进编排文档：编排只负责把 cwd 指对，心跳由人在岛侧规则行配置。'
      ].join('\n')
    default:
      return ''
  }
}

/** 场景感知的系统提示：general 与 PLAN_SYSTEM 逐字相同；其余在尾部追加「场景适配」段。 */
export function planSystemFor(requirement: string): string {
  const section = scenarioSection(detectScenario(requirement))
  return section ? `${PLAN_SYSTEM}\n\n${section}` : PLAN_SYSTEM
}

// ===== 12) 多轮迭代记忆：会话摘要 history.md（≤4KB，超预算丢最旧轮次）随修复回路进工作区 =====

export interface OrchestratorTurn { role: 'user' | 'assistant'; text: string }

const HISTORY_LIMIT_BYTES = 4 * 1024
const HISTORY_TURN_CAP = 1200

export function buildHistoryMd(turns: OrchestratorTurn[]): string {
  const clean = (Array.isArray(turns) ? turns : [])
    .filter((t): t is OrchestratorTurn => !!t && (t.role === 'user' || t.role === 'assistant') && typeof t.text === 'string' && !!t.text.trim())
    .map(t => ({ role: t.role, text: t.text.trim().slice(0, HISTORY_TURN_CAP) }))
  if (!clean.length) return ''
  let round = 0
  const blocks = clean.map(t => {
    if (t.role === 'user') round++
    return { role: t.role, round, text: t.text }
  })
  const render = (list: typeof blocks, note?: string): string =>
    [
      '# 修订迭代脉络（本面板会话的迭代摘要）',
      ...(note ? ['', note] : []),
      '',
      ...list.map(b => `## 第 ${b.round} 轮 · ${b.role === 'user' ? '用户' : 'AI 候选说明'}\n\n${b.text}`)
    ].join('\n')
  const full = render(blocks)
  if (utf8Bytes(full) <= HISTORY_LIMIT_BYTES) return full
  // 超预算从最旧的块开始丢（保留最近脉络）；单条已被 1200 字截断，丢到剩一块必然 ≤4KB。
  let keep = blocks
  let out = ''
  do {
    keep = keep.slice(1)
    out = render(keep, keep.length < blocks.length ? `（更早的 ${blocks.length - keep.length} 轮已省略，仅保留最近脉络）` : undefined)
  } while (keep.length > 1 && utf8Bytes(out) > HISTORY_LIMIT_BYTES)
  return out
}

// ===== 13) 修订 diff：候选与已存规则逐顶层字段对比（JSON.stringify 值比较，只报变更项） =====

export interface ChainDiffRow { field: string; from: string; to: string }

// 规则字段展示顺序（ChainDoc rules[0] 的已知字段；未见过的字段按出现顺序排在后面）
const DIFF_FIELD_ORDER = ['name', 'when', 'to', 'cwd', 'prompt', 'skill', 'group', 'title', 'parallel', 'maxActive', 'resume', 'tell', 'channels', 'emits']

const diffSummary = (v: unknown): string => {
  if (v === undefined) return '（无）'
  const s = JSON.stringify(v) ?? String(v)
  return s.length > 80 ? `${s.slice(0, 77)}…` : s
}

/** 纯函数，永不抛错：入参可以是整份 ChainDoc（取 rules[0]）、裸规则对象或任意值；逐顶层字段 diff，同名同值不算变更。 */
export function diffChain(prevDoc: unknown, nextDoc: unknown): ChainDiffRow[] {
  const ruleOf = (doc: unknown): Record<string, unknown> => {
    const o = doc && typeof doc === 'object' && !Array.isArray(doc) ? doc as Record<string, unknown> : {}
    const r = Array.isArray(o.rules) && o.rules[0] && typeof o.rules[0] === 'object' && !Array.isArray(o.rules[0]) ? o.rules[0] : o
    return { ...(r as Record<string, unknown>) }
  }
  const prev = ruleOf(prevDoc), next = ruleOf(nextDoc)
  const present = new Set([...Object.keys(prev), ...Object.keys(next)])
  const fields = [
    ...DIFF_FIELD_ORDER.filter(f => present.has(f)),
    ...[...present].filter(f => !DIFF_FIELD_ORDER.includes(f)).sort()
  ]
  const rows: ChainDiffRow[] = []
  for (const f of fields) {
    const a = Object.hasOwn(prev, f) ? prev[f] : undefined
    const b = Object.hasOwn(next, f) ? next[f] : undefined
    if (JSON.stringify(a) === JSON.stringify(b)) continue
    rows.push({ field: f, from: diffSummary(a), to: diffSummary(b) })
  }
  return rows
}

// ===== 14) plan 缺 verify 的容错：补默认 {enabled:false,commands:[]}（只取 git 证据），带标注给摘要提示 =====

export function withDefaultVerify(doc: ChainDoc): { doc: ChainDoc; defaulted: boolean } {
  if (!doc || !Array.isArray(doc.rules) || !doc.rules[0] || doc.verify) return { doc, defaulted: false }
  return { doc: { ...doc, verify: { enabled: false, commands: [] } }, defaulted: true }
}

// ===== 15) 多规则 Bundle：把诉求拆成 1-5 条独立循环规则 =====
// 边界：只引用已有 sources/agents（新增资源仍走单链路向导）；每条规则名唯一；
// 跨规则依赖用规则自身 emits 表达，不伪造 DAG。保存仍必须过官方 check + 人工确认。

export const BUNDLE_SYSTEM = [
  '你是循环链路编排架构师：把用户的自然语言诉求拆成 1-5 条可独立保存的循环规则（Bundle）。',
  '输出协议（硬性）：只输出一个 ```json 代码块，代码块外不得有任何文字；顶层字段为',
  '{"rationale"(≤80字,说明拆分为几条/为什么),"rules","verify"}。',
  '',
  '逐字段约束：',
  '- rules 是数组，1-5 条；每条规则的 name 必须唯一（不含首尾空格）。',
  '- 每条规则字段与单链路一致：{name,when,to,cwd?,skill?,prompt?,group?,parallel?,maxActive?,resume?,tell?,emits?,channels?}。',
  '- when 只能是 {cron} 或 {source,types}；source 必须是下方上下文里已存在的来源 id（或 schedule）。',
  '- to 必须是上下文里已存在的 Agent id；不要新增 sources/agents（顶层不要出现这两个键）。',
  '- 可以并行的检查/读取拆成多条规则；确实只有一件事就输出 1 条，不要为凑数硬拆。',
  '- 跨规则依赖用 emits（回发事件）表达；不要发明流程边/条件边字段。',
  '- verify 可选，是整批规则共用的岛侧验证门：{enabled,commands}。',
  '',
  '质量要求：每条规则都能独立触发、独立验收；不要写空泛的 prompt；cwd 未明确时省略，不要编造路径。'
].join('\n')

export function planSystemForBundle(requirement: string): string {
  return [BUNDLE_SYSTEM, '', '## 场景适配', scenarioSection(detectScenario(requirement))].join('\n')
}

export type BundleReply =
  | { ok: true; doc: ChainBundleDoc; rationale?: string; plan: OrchestrationPlan; compiledHash: string }
  | { ok: false; error: string }

/** 解析多规则候选：逐条复用单规则校验与幻觉键检查，再构建 Plan IR 并过编译闸。 */
export function extractBundleReply(text: string): BundleReply {
  const blocks = balancedBlocks(String(text ?? ''))
  if (!blocks.length) return { ok: false, error: '回复里没有找到 JSON 对象；请只输出一个 ```json 代码块' }
  let firstError = ''
  for (const block of blocks) {
    let parsed: unknown
    try { parsed = JSON.parse(block) } catch (e) { firstError ||= `JSON 解析失败：${messageOf(e)}`; continue }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { firstError ||= '编排 JSON 顶层须为对象'; continue }
    const obj = parsed as Record<string, unknown>
    const rationale = typeof obj.rationale === 'string' ? obj.rationale.trim().slice(0, 200) : undefined
    delete obj.rationale
    try {
      const doc = readChainBundleJson(JSON.stringify(obj))
      const issues: string[] = []
      for (const rule of doc.rules) {
        const one = strictPlanIssues({ rules: [rule] })
        if (one.length) issues.push(...one)
      }
      if (issues.length) {
        firstError ||= issues.length > 1 ? `${issues[0]}（另有 ${issues.length - 1} 处同类问题）` : issues[0]
        continue
      }
      const plan = planFromRuleBundle(doc, { source: doc.rules[0]?.name })
      const compiled = compilePlanToAutoloop(plan)
      if (!compiled.ok) {
        firstError ||= `计划编译未通过：${formatPlanDiagnostics(compiled.diagnostics)}`
        continue
      }
      return { ok: true, doc, ...(rationale ? { rationale } : {}), plan, compiledHash: compiled.hash }
    } catch (e) { firstError ||= messageOf(e) }
  }
  return { ok: false, error: firstError || '回复里的 JSON 无法通过多规则校验' }
}
