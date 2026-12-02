// WP-16：草稿保存的是「一条增量链」，不是一份迟早过期的 rules.json 副本。
// JSON 是唯一编辑模型；表单只改自己负责的键。所有 I/O 均由调用方注入。
import type { AutoloopRuleDef, AutoloopRules, AutoloopRuleWhen, IslandBridgeApi, SuperVerifyConfig } from '../../../shared/protocol'

export interface ChainSeed { rule?: Partial<AutoloopRuleDef>; verify?: SuperVerifyConfig; source?: string; type?: string; json?: string }
export type ChainStep = 1 | 2 | 3 | 4 | 5
export interface ChainDraft {
  version: 1
  step: ChainStep
  mode: 'form' | 'json'
  json: string
  /** 写 rules.json 前持久化；崩溃/验证门写失败后，按实际文件对账，不重加规则。不是审批凭据。 */
  phase: 'edit' | 'pending'
  pendingRule?: string
}
export interface ChainDoc { sources: AutoloopRules['sources']; agents: AutoloopRules['agents']; rules: [AutoloopRuleDef]; verify?: SuperVerifyConfig }
export const prettyChain = (value: unknown): string => JSON.stringify(value, null, 2)
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string')
const idOK = (s: string): boolean => /^[a-z][a-z0-9-]*$/.test(s) && !Object.hasOwn(Object.prototype, s)
export const validEventType = (s: string): boolean => /^[a-z][a-z0-9_.-]{0,63}$/.test(s)
const fail = (s: string): never => { throw new Error(s) }
export const messageOf = (e: unknown): string => e instanceof Error ? e.message : String(e)

// v1.8.4 没有 when.manual，也不接受空 types。合法模式是「最多 64 字的前缀 + .*」，
// 而入站事件类型总长最多 64：本模式必须匹配第 65 字的点，故没有一个合法入站事件能唤醒它。
// 用官方内置来源（不新增/签发密钥）；规则 run 按名字直接入队，不经过事件匹配。
const MANUAL_PATTERN = 'island-manual-only'.padEnd(64, '-') + '.*'
export const manualWhen = (): AutoloopRuleWhen => ({ source: 'schedule', types: [MANUAL_PATTERN] })
export const triggerOf = (w: AutoloopRuleWhen): 'manual' | 'cron' | 'event' => w.source === 'schedule' && w.types?.length === 1 && w.types[0] === MANUAL_PATTERN ? 'manual' : Object.hasOwn(w, 'source') ? 'event' : 'cron'

/** 说明保存后的触发方式，不把「没有主动试跑」说成「规则不会自动生效」。 */
export function chainActivationHint(w: AutoloopRuleWhen, demo: boolean): string {
  const trigger = triggerOf(w)
  if (demo) return `${trigger === 'manual' ? '仅手动' : trigger === 'cron' ? `定时 ${w.cron}` : `来源 ${w.source} · ${(w.types || []).join('、')}`}。这是隔离演示，保存不派发真实任务。`
  if (trigger === 'manual') return '仅手动。保存不会触发任务；试跑一轮需要另行确认。'
  if (trigger === 'cron') return `定时 ${w.cron}。保存不会发起试跑；规则生效后，中台会按配置的时间自动派发。`
  return `来自 ${w.source} 的 ${(w.types || []).join('、')}。保存不会重发历史事件；匹配的新事件可能自动派发。`
}

export function createChainDraft(base: AutoloopRules, seed?: ChainSeed): ChainDraft {
  const start: ChainDraft = { version: 1, step: 1, phase: 'edit', mode: 'form', json: '' }
  if (seed?.json !== undefined) return { ...start, mode: 'json', json: seed.json }
  const rule = { to: Object.keys(base.agents || {})[0] || '', cwd: '~/', ...seed?.rule,
    name: seed?.rule?.name || '', when: seed?.source ? { source: seed.source, types: seed.type ? [seed.type] : [] } : seed?.rule?.when || manualWhen() }
  // 复制只新增，不修改原规则；不存在的模板引用留给用户选/登记，不擅自换 Agent。
  const names = new Set([...(base.rules || []), ...(base.elsewhere || [])].map(r => r.name))
  if (names.has(rule.name)) {
    const prefix = `${rule.name} 副本`; rule.name = prefix
    for (let i = 2; names.has(rule.name); i++) rule.name = `${prefix} ${i}`
  }
  if (rule.cwd === '~') rule.cwd = '~/' // 官方 isFolder 要求 ~/，仅规范化预填，不改用户粘贴原文。
  if (!rule.prompt) delete rule.prompt
  if (!rule.skill) delete rule.skill
  const sources = seed?.source && seed.source !== 'schedule' && !Object.hasOwn(base.sources || {}, seed.source) ? { [seed.source]: { name: seed.source } } : {}
  return { ...start, json: prettyChain({ sources, agents: {}, rules: [rule], verify: seed?.verify }) }
}

function shapeFields(value: Record<string, unknown>, where: string, kinds: Record<string, 'text' | 'list' | 'number' | 'bool'>): void {
  for (const [key, kind] of Object.entries(kinds)) {
    if (!Object.hasOwn(value, key)) continue
    const v = value[key]
    if (!(kind === 'list' ? strings(v) : typeof v === ({ text: 'string', number: 'number', bool: 'boolean' } as const)[kind])) fail(`${where}.${key} 类型不对（${kind}）`)
  }
}

/** 支持裸规则、{rule,verify?} 或 {sources,agents,rules:[一条],verify?}；不把整份 Profile 隐式覆盖进 base。 */
export function readChainJson(json: string): ChainDoc {
  const parsed: unknown = JSON.parse(json)
  if (!obj(parsed)) return fail('链路 JSON 顶层须为对象')
  let envelope = parsed
  if (!('rule' in parsed || 'rules' in parsed || 'agents' in parsed || 'sources' in parsed)) {
    const { verify, ...rule } = parsed
    envelope = { rules: [rule], verify }
  }
  for (const k of Object.keys(envelope)) if (!['rule', 'rules', 'sources', 'agents', 'verify'].includes(k)) fail(`链路不导入顶层 ${k}；整份配置请使用 Studio 的 Profile 或 JSON 校对`)
  if ('rule' in envelope && 'rules' in envelope) fail('rule 和 rules 只能提供一份')
  const rules = 'rule' in envelope ? [envelope.rule] : envelope.rules
  if (!Array.isArray(rules) || rules.length !== 1 || !obj(rules[0])) return fail('一次只编排一条规则：rules 必须恰有一个对象')
  const rule = rules[0]
  for (const key of ['verify', 'verifyConfigs', 'commands']) if (key in rule) fail(`rules[0].${key} 不属于中台；验证门请放顶层 verify`)
  shapeFields(rule, 'rules[0]', { name: 'text', to: 'text', cwd: 'text', prompt: 'text', skill: 'text', title: 'text', group: 'text', parallel: 'number', maxActive: 'number', tell: 'text', resume: 'bool', channels: 'list' })
  for (const key of ['when', 'emits']) if (key in rule) {
    const part = rule[key]; if (!obj(part)) return fail(`rules[0].${key} 须为对象`)
    shapeFields(part, `rules[0].${key}`, { cron: 'text', source: 'text', types: 'list' })
  }
  for (const key of ['agents', 'sources'] as const) if (key in envelope) {
    const table = envelope[key]
    if (!obj(table) || Object.keys(table).length > 1) return fail(`${key} 应是对象，本向导每次最多新增一个；已有的只写引用`)
    for (const [id, def] of Object.entries(table)) {
      if (!obj(def)) return fail(`${key}.${id} 须为对象`)
      shapeFields(def, `${key}.${id}`, key === 'sources' ? { name: 'text', adapter: 'text' } : { name: 'text', worker: 'text', use: 'text', access: 'text', program: 'text', command: 'list' })
      for (const own of ['verify', 'verifyConfigs', 'commands']) if (own in def) fail(`${key}.${id}.${own} 不属于中台；验证门请放顶层 verify`)
    }
  }
  if (envelope.verify !== undefined) {
    const v = envelope.verify
    if (!obj(v) || typeof v.enabled !== 'boolean' || !strings(v.commands)) return fail('verify 需要 enabled 布尔值与 commands 字符串数组')
    for (const key of Object.keys(v)) if (!['enabled', 'commands', 'timeoutMs', 'artifacts', 'jsonArtifacts', 'readback'].includes(key)) fail(`verify 不认识字段 ${key}`)
    shapeFields(v, 'verify', { timeoutMs: 'number', artifacts: 'list', jsonArtifacts: 'list' })
    if ('readback' in v) {
      const rb = v.readback
      if (!Array.isArray(rb) || rb.some((x) => !obj(x) || typeof x.command !== 'string' || typeof x.expect !== 'string')) {
        fail('verify.readback 需要 { command, expect } 对象数组')
      }
    }
  }
  return { sources: (envelope.sources || {}) as ChainDoc['sources'], agents: (envelope.agents || {}) as ChainDoc['agents'],
    rules: [rule as unknown as AutoloopRuleDef], ...(envelope.verify !== undefined && { verify: envelope.verify as SuperVerifyConfig }) }
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => same(v, b[i]))
  return obj(a) && obj(b) && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => Object.hasOwn(b, k) && same(a[k], b[k]))
}

export const canReconcile = (draft: ChainDraft, doc: ChainDoc): boolean => draft.phase === 'pending' && (!draft.pendingRule || draft.pendingRule === doc.rules[0].name)
export interface BuiltChain { rules: AutoloopRules; rule: AutoloopRuleDef; verify?: SuperVerifyConfig; alreadySaved: boolean }
/** opts.replaceRule（AI 修订流）：把同名旧规则**原位替换**（base.rules.map，位置不变、不追加）。
 *  同名豁免只限被替换那一条——新名字撞上其它规则/别处任务仍拒绝；目标不存在时报错，绝不静默变新增。
 *  其余校验（引用/worker/cwd/verify 形状）与追加流完全一致；替换后内容已变，alreadySaved 恒为 false（必须写盘）。 */
export function buildChain(base: AutoloopRules, doc: ChainDoc, reconcile = false, opts?: { replaceRule?: string }): BuiltChain {
  if (!obj(base.sources) || !obj(base.agents) || !Array.isArray(base.rules)) return fail('原配置不完整，不能安全追加；请回 Studio 检查 rules.json')
  const rule = doc.rules[0]
  if (!rule.name?.trim() || rule.name !== rule.name.trim() || Object.hasOwn(Object.prototype, rule.name)) fail('rules[0].name：请填写不含首尾空格且非保留字的规则名')
  const target = opts?.replaceRule === undefined ? -1 : base.rules.findIndex(r => r.name === opts.replaceRule)
  if (opts?.replaceRule !== undefined && target < 0) fail(`rules[0].name：要原位替换的规则「${opts.replaceRule}」不存在（可能已删除或改名），未改动`)
  const existing = target >= 0 ? base.rules[target] : base.rules.find(r => r.name === rule.name)
  if (target >= 0) {
    const clash = base.rules.some((r, i) => i !== target && r.name === rule.name) || base.elsewhere?.some(t => t.name === rule.name)
    if (clash) fail('rules[0].name：同名规则或别处任务已存在，请另起名字（不会覆盖）')
  } else if ((existing && !(reconcile && same(existing, rule))) || base.elsewhere?.some(t => t.name === rule.name)) {
    fail('rules[0].name：同名规则或别处任务已存在，请另起名字（不会覆盖）')
  }
  for (const key of ['sources', 'agents'] as const) for (const [id, def] of Object.entries(doc[key])) {
    if (!idOK(id) || (key === 'sources' && id === 'schedule')) fail(`${key}.${id}.id：编号须以小写字母开头，仅用小写字母、数字、连字符，不能用保留编号`)
    if (existing && !same(base[key][id], def)) fail(`${key}.${id}.id：已提交的定义不再相同，请核对现有配置`)
    if (!existing && Object.hasOwn(base[key], id)) fail(`${key}.${id}.id：编号已登记；请选「使用已有」或更换编号`)
  }
  const agents = { ...base.agents, ...doc.agents }, sources = { ...base.sources, ...doc.sources }
  for (const [id, a] of Object.entries(doc.agents)) {
    if (!a.name?.trim()) fail(`agents.${id}.name：请填写 Agent 展示名`)
    if (!a.worker || !idOK(a.worker)) fail(`agents.${id}.worker：请填写实际接单程序编号`)
    if (!a.use || !idOK(a.use)) fail(`agents.${id}.use：请填写插件编号`)
    if (a.use === 'command' && (!a.command?.length || a.command.some(s => !s.trim()))) fail(`agents.${id}.command：请逐项填写程序及参数，不留空项`)
    if (rule.to !== id) fail(`agents.${id}.id：新 Agent 须是这条规则的执行者`)
  }
  for (const [id, s] of Object.entries(doc.sources)) {
    if (!s.name?.trim()) fail(`sources.${id}.name：请填写来源展示名`)
    if (rule.when?.source !== id && rule.emits?.source !== id) fail(`sources.${id}.id：新来源未被 when 或 emits 引用`)
  }
  if (!Object.hasOwn(agents, rule.to)) fail('rules[0].to：请选择或登记执行 Agent')
  if (!rule.cwd || !/^(~[/\\]|\/|[a-z]:[/\\]|\\\\[^\\]+\\[^\\]+)/i.test(rule.cwd)) fail('rules[0].cwd：请输入绝对目录或 ~/ 开头的目录')
  if (!rule.skill?.trim() && !rule.prompt?.trim() && agents[rule.to].use !== 'command') fail('rules[0].prompt：skill 和 prompt 至少写一个')
  if (!rule.when) fail('rules[0].when：请选择触发方式')
  const typesOK = (v?: string[]): boolean => !!v?.length && v.every(t => /^(\*|[a-z][a-z0-9_.-]{0,63}(\.\*)?)$/.test(t))
  if ('source' in rule.when) {
    if (!rule.when.source || (rule.when.source !== 'schedule' && !Object.hasOwn(sources, rule.when.source))) fail('rules[0].when.source：请选择或登记事件来源')
    if (!typesOK(rule.when.types)) fail('rules[0].when.types：至少填写一个有效的事件类型或模式')
  } else if (!rule.when.cron?.trim()) fail('rules[0].when.cron：请填写五段 cron')
  if (rule.emits && !Object.hasOwn(sources, rule.emits.source)) fail('rules[0].emits.source：请选择已登记的来源')
  if (rule.emits && !typesOK(rule.emits.types)) fail('rules[0].emits.types：请填写允许发出的类型')
  if (doc.verify?.timeoutMs !== undefined && (!Number.isSafeInteger(doc.verify.timeoutMs) || doc.verify.timeoutMs <= 0)) fail('verify.timeoutMs：单条超时须为正整数毫秒')
  if (doc.verify?.commands.some(s => !s.trim())) fail('verify.commands：请移除空白命令；只取 git 证据用空数组')
  const merged = { ...base, sources: { ...base.sources, ...doc.sources }, agents: { ...base.agents, ...doc.agents } }
  const rules = target >= 0
    ? { ...merged, rules: base.rules.map((r, i) => (i === target ? rule : r)) }
    : existing ? base : { ...merged, rules: [...base.rules, rule] }
  return { rules, rule, verify: doc.verify, alreadySaved: target >= 0 ? false : !!existing }
}

export function decodeDraft(raw: Record<string, unknown> | null): ChainDraft | null {
  if (!raw) return null
  if (raw.version !== 1 || !Number.isInteger(raw.step) || Number(raw.step) < 1 || Number(raw.step) > 5 ||
    (raw.mode !== 'form' && raw.mode !== 'json') || (raw.phase !== 'pending' && raw.phase !== 'edit') || typeof raw.json !== 'string') {
    return fail('草稿版本或结构无法识别，未覆盖原稿')
  }
  let mode: ChainDraft['mode'] = raw.mode
  try { if (mode === 'form') readChainJson(raw.json) } catch { mode = 'json' }
  // 不恢复任何 reviewed、armed、密钥或授权标记；从磁盘读回不是同意执行。
  return { version: 1, step: raw.step as ChainStep, mode, phase: raw.phase, json: raw.json,
    ...(raw.phase === 'pending' && typeof raw.pendingRule === 'string' && { pendingRule: raw.pendingRule }) }
}

type DraftApi = Pick<IslandBridgeApi, 'superDraftGet' | 'superDraftSet'>
/** 单渲染进程共享队列：跨卸载/重开也遵守先写后读。积压的按键编辑只提交最新一份。 */
export function draftChannel(api: DraftApi) {
  let tail: Promise<unknown> = Promise.resolve(), rev = 0
  // 写失败的最新编辑留在本次应用内存，仍可重开；不得伪报「已落盘」。
  let unsynced: { value: ChainDraft | null; error: string } | undefined
  let hydrated = false
  const serial = <T,>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn); tail = run.catch(() => {}); return run
  }
  const persist = async (value: ChainDraft | null): Promise<void> => {
    try {
      const res = await api.superDraftSet(value ? { ...value } : null)
      if (!res.ok) fail(res.error || '草稿未写入')
      unsynced = undefined
    } catch (e) { unsynced = { value, error: messageOf(e) }; throw e }
  }
  return {
    // 保存事务也是队列屏障：切分区/父层重新挂载时，读必须等替换、验证及清稿全部落定。
    // 事务内用独立 writer，不能套用外层 write（否则会等自己）。
    transaction: <T,>(work: (write: (v: ChainDraft | null) => Promise<void>) => Promise<T>) => serial(async () => {
      if (!hydrated) return fail('草稿未读取，不会覆盖磁盘')
      return work(persist)
    }),
    read: () => serial(async () => {
      if (unsynced) return { draft: unsynced.value, warning: unsynced.error }
      const { draft } = await api.superDraftGet(); const value = decodeDraft(draft)
      hydrated = true; return { draft: value, warning: '' }
    }),
    write: (value: ChainDraft | null): Promise<void> => {
      if (!hydrated) return Promise.reject(new Error('草稿未读取，不会覆盖磁盘'))
      const seq = ++rev
      return serial(async () => {
        if (seq === rev) await persist(value)
      })
    }
  }
}

export interface ChainIssue { message: string; step?: ChainStep; field?: string; line?: number }
/** 官方 check 用中文路径，另兼容 JSON path。只将本链的错误映射到表单，不误把已有规则错误算在新规则上。 */
export function locateChainIssue(message: string, doc: ChainDoc | null, index = 0): ChainIssue {
  const loc = /\bline\s+(\d+)/i.exec(message)
  const fallback = { message, line: loc ? Number(loc[1]) : undefined }
  if (!doc) return fallback
  const rule = doc.rules[0]
  for (const raw of message.split('\n')) {
    const path = raw.replace(/\[['"]([^'"]+)['"]\]/g, '.$1').replace(/\s*的\s*/g, '.').replace(/\s*(?:缺少|有不认识的字段)\s*/g, '.')
    for (const [key, title, prefix, step] of [['agents', 'Agent', 'agent', 2], ['sources', '来源', 'source', 1]] as const) {
      const id = Object.keys(doc[key])[0]
      if (id === undefined) continue
      const start = [`${key}.${id}.`, `${title} ${id} .`, `${title} ${id}.`].find(s => path.includes(s))
      if (start) {
        const part = path.split(start)[1].trim().match(/^[a-zA-Z]+/)?.[0] || 'id'
        if (['id', 'name', 'worker', 'command', 'access', 'use', 'adapter'].includes(part)) return { message, step, field: `${prefix}.${part}` }
        return { message, field: part } // JSON-only 字段
      }
      if (raw.includes(`${title}的编号`) && raw.endsWith(`：${id}`)) return { message, step, field: `${prefix}.id` }
    }
    if (path.includes('verify.')) return { message, step: 5, field: path.includes('timeoutMs') ? 'verify.timeoutMs' : 'verify.commands' }
    if (raw.includes(`组「${rule.group || rule.name}」`) && raw.includes('parallel')) return { message, step: 5, field: 'parallel' }
    if ((raw.includes(`规则名「${rule.name}」`) || raw.includes(`定时任务「${rule.name}」`)) && /重复|重名/.test(raw)) return { message, step: 1, field: 'name' }
    if (!path.includes(`规则「${rule.name || ''}」`) && !path.includes(`rules[${index}]`) && !path.includes(`rules.${index}.`)) continue
    // 规则名本身可以包含英文关键字，只检查路径后半截。
    const rest = path.split(`规则「${rule.name || ''}」`).pop()!.replace(/\s+/g, ' ')
    const map: [RegExp, ChainStep, string][] = [
      [/\.when\s*\.\s*types\b/, 1, 'when.types'], [/\.when\s*\.\s*source\b/, 1, 'when.source'], [/cron\b|定时永远/, 1, 'when.cron'],
      [/\.when\b/, 1, 'when'], [/\.name\b/, 1, 'name'], [/\.to\b/, 2, 'to'], [/\.cwd\b/, 3, 'cwd'], [/skill 和 prompt|\.prompt\b/, 4, 'prompt'], [/\.skill\b/, 4, 'skill'],
      [/\.emits\s*\.\s*types\b/, 5, 'emits.types'], [/\.emits\b/, 5, 'emits.source'], ...(['parallel', 'resume', 'channels', 'tell'] as const).map(f => [new RegExp(`\\.${f}\\b`), 5, f] as [RegExp, ChainStep, string])
    ]
    for (const [test, step, field] of map) if (test.test(rest)) return { message, step, field }
    return { message, field: /\.([\w-]+)(?:\s|$)/.exec(rest)?.[1] }
  }
  return fallback
}

/** 只读估算常用五段 cron，与官方的日/月周 OR、DST 重叠取第一次/跳时略过一致。不轮询。 */
export function nextCronPreview(expr: string, after: number, timezone?: string): number | null {
  const parts = expr.trim().split(/\s+/), ranges = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]]
  if (parts.length !== 5 || expr.length > 256) return null
  const sets: Set<number>[] = []
  for (const [i, part] of parts.entries()) {
    const values = new Set<number>(), [lo, hi] = ranges[i]
    for (const word of part.split(',')) {
      const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(word)
      if (!m) return null
      const start = m[1] === '*' ? lo : Number(m[2]), end = m[1] === '*' ? hi : m[3] ? Number(m[3]) : m[4] ? hi : start, by = Number(m[4] || 1)
      if (start < lo || end > hi || start > end || by < 1) return null
      for (let v = start; v <= end; v += by) values.add(i === 4 && v === 7 ? 0 : v)
    }
    sets.push(values)
  }
  const day = 86400000, minute = 60000
  try {
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hourCycle: 'h23', hour: '2-digit', minute: '2-digit' })
    const wall = (ms: number): number => {
      const v = Object.fromEntries(fmt.formatToParts(ms).map(p => [p.type, Number(p.value)]))
      return Date.UTC(v.year, v.month - 1, v.day, v.hour, v.minute)
    }
    const now = wall(after), today = Math.floor(now / day) * day
    const times = [...sets[1]].flatMap(h => [...sets[0]].map(m => h * 60 + m)).sort((a, b) => a - b)
    for (let d = today; d < today + 8 * 366 * day; d += day) {
      const date = new Date(d), dom = sets[2].has(date.getUTCDate()), dow = sets[4].has(date.getUTCDay())
      if (!sets[3].has(date.getUTCMonth() + 1) || !(parts[2].startsWith('*') || parts[4].startsWith('*') ? dom && dow : dom || dow)) continue
      const offsets = [...new Set([wall(d - day) - (d - day), wall(d + day * 2) - (d + day * 2)])].sort((a, b) => b - a)
      for (const t of times) {
        const target = d + t * minute
        if (target <= now) continue
        const at = offsets.map(offset => target - offset).find(ms => wall(ms) === target)
        if (at !== undefined && at > after) return at
      }
    }
  } catch { /* 非法时区等一律由官方 check 解释 */ }
  return null
}

export function eventExample(pattern?: string): string {
  return !pattern || pattern === '*' ? 'test.event' : pattern.endsWith('.*') ? `${pattern.slice(0, -1)}test` : pattern
}

/** 绑定审查的是完整效果（含被引用的现有 Agent/通道），不是一个可陈旧的布尔 armed。 */
export function chainReviewJson(doc: ChainDoc, base: AutoloopRules): string {
  const r = doc.rules[0], defs = { ...base.agents, ...doc.agents }, sources = { ...base.sources, ...doc.sources }
  const select = <T,>(table: Record<string, T>, ids: (string | undefined)[]) => Object.fromEntries(ids.filter((id): id is string => !!id && Object.hasOwn(table, id)).map(id => [id, table[id]]))
  return prettyChain({ version: 1, rules: { sources: { ...select(sources, [r.when?.source, r.emits?.source]), ...doc.sources }, agents: { ...select(defs, [r.to]), ...doc.agents },
    channels: select(base.channels || {}, r.channels || base.defaultChannels || Object.keys(base.channels || {})), defaultChannels: base.defaultChannels,
    timezone: base.timezone, askFirst: base.askFirst, rules: doc.rules }, side: { verifyConfigs: doc.verify ? { [r.name]: doc.verify } : {} } })
}

type SaveApi = Pick<IslandBridgeApi, 'superRulesRead' | 'superRulesSave' | 'superVerifySet'>
/** 只有用户第二次确认的完整内容仍相同才能保存。磁盘最新版本为基底，绝不重放旧 base。 */
export async function saveReviewedChain(api: SaveApi, draft: ChainDraft, reviewed: string, checkpoint: (d: ChainDraft) => Promise<void>, onRulesSaved: (r: AutoloopRules) => void): Promise<BuiltChain> {
  const doc = readChainJson(draft.json)
  const fresh = await api.superRulesRead()
  if (!fresh.ok || !fresh.rules) return fail(fresh.error || '未读到最新 rules.json，未写入')
  if (reviewed !== chainReviewJson(doc, fresh.rules)) fail('审查后引用的配置发生变化；请重新打开向导，核对最新原文后确认')
  const result = buildChain(fresh.rules, doc, canReconcile(draft, doc))
  // 先写意向：若刚替换 rules.json 就崩溃，重开可以按真实内容辨别是否已提交。
  await checkpoint({ ...draft, phase: 'pending', pendingRule: result.rule.name })
  if (!result.alreadySaved) {
    const saved = await api.superRulesSave(prettyChain(result.rules)) // 自带官方 check + 备份 + 原子替换；只调一次。
    if (!saved.ok) return fail(saved.error || '保存失败，原文件未改动')
    result.rules = saved.rules || result.rules
  }
  onRulesSaved(result.rules)
  if (result.verify) {
    try {
      const v = await api.superVerifySet(result.rule.name, result.verify)
      if (!v.ok) fail(v.error || '岛侧验证门未写入')
    } catch (e) { fail(`verify.commands：规则已保存，验证门尚未完成；草稿仍可续写并单独重试。${messageOf(e)}`) }
  }
  return result
}

export type ChainAction = 'run' | 'emit' | 'key'
export interface ActionTarget { kind: ChainAction; rule: string; provider: string; source?: string; type?: string; demo: boolean }
type ActionApi = Pick<IslandBridgeApi, 'superRuleAction' | 'superEmitTest' | 'superSourceKeyNew'>
/** 二次点击绑定到同一规则、来源、类型及演示模式；确认票不进草稿，也不能跨编辑复用。 */
export const actionTicket = (t: ActionTarget): string => JSON.stringify([t.kind, t.provider, t.rule, t.source, t.type, t.demo])
export async function confirmedChainAction(api: ActionApi, t: ActionTarget, ticket: string) {
  if (ticket !== actionTicket(t)) return fail('请先核对目标并再次确认')
  if (!t.rule || (t.kind !== 'run' && (!t.source || !idOK(t.source) || t.source === 'schedule'))) return fail('缺少已保存的规则或来源')
  if (t.kind === 'emit' && !validEventType(t.type || '')) return fail('请输入具体事件类型')
  if (t.demo) {
    if (t.kind === 'key') return fail('隔离演示不生成密钥')
    return { message: `演示回执 · ${t.kind === 'run' ? `试跑「${t.rule}」` : `事件 ${t.source} / ${t.type}`}；未连接中台、未实际派发。` }
  }
  if (t.kind === 'key') {
    const status = await api.superSourceKeyNew(t.source!, true)
    if (!status.ok) return fail(status.error || '来源密钥生成失败')
    return { status, message: `${status.simulated ? '隔离演示 · ' : ''}密钥已由主进程保存；只显示尾号，不会进入草稿。` }
  }
  if (t.kind === 'emit') {
    const res = await api.superEmitTest(t.source!, t.type!, undefined, true)
    if (!res.ok) return fail(res.error || '测试事件未发送')
    return { message: `${res.simulated ? '隔离演示回执' : '测试事件回执'}：${res.lines?.join('\n') || '已接收'}` }
  }
  const res = await api.superRuleAction(t.provider, t.rule, 'run')
  if (!res.ok) return fail(res.error || '试跑失败')
  return { message: res.message || '已提交试跑请求，请在循环分区查看轮次。' }
}

// ===== 多规则 Plan Bundle（AI 一次拆出 1-5 条独立规则；只引用已有来源/Agent）=====
// 与单链路 ChainDoc 的区别：rules 是数组、不允许新增 sources/agents。
// 保存前仍必须经过官方 check；跨规则依赖（emits 链）由各规则自身的 emits 表达。

export interface ChainBundleDoc {
  sources: AutoloopRules['sources']
  agents: AutoloopRules['agents']
  rules: AutoloopRuleDef[]
  verify?: SuperVerifyConfig
}

export const BUNDLE_MAX_RULES = 5

/** 解析多规则候选：逐条复用单规则校验器（字段类型/未知键/幻觉字段全量），再查重名。 */
export function readChainBundleJson(json: string): ChainBundleDoc {
  const parsed: unknown = JSON.parse(json)
  if (!obj(parsed)) return fail('多规则 JSON 顶层须为对象')
  for (const k of Object.keys(parsed)) {
    if (!['rationale', 'rules', 'sources', 'agents', 'verify'].includes(k)) fail(`多规则 JSON 不导入顶层 ${k}`)
  }
  if (parsed.sources !== undefined && obj(parsed.sources) && Object.keys(parsed.sources).length) {
    fail('多规则编排只引用已有来源：请在单链路向导里登记新来源，再回来拆多规则')
  }
  if (parsed.agents !== undefined && obj(parsed.agents) && Object.keys(parsed.agents).length) {
    fail('多规则编排只引用已有 Agent：请在单链路向导里登记新 Agent，再回来拆多规则')
  }
  const rawRules = parsed.rules
  if (!Array.isArray(rawRules) || rawRules.length < 1 || rawRules.length > BUNDLE_MAX_RULES) {
    fail(`多规则编排需要 1-${BUNDLE_MAX_RULES} 条规则`)
  }
  const list = rawRules as unknown[]
  const rules: AutoloopRuleDef[] = []
  const names = new Set<string>()
  for (let i = 0; i < list.length; i++) {
    if (!obj(list[i])) fail(`rules[${i}] 须为对象`)
    // 复用单规则校验（类型/字段/隐藏键），verify 顶置不放进规则
    const doc = readChainJson(JSON.stringify({ rules: [list[i]] }))
    const r = doc.rules[0]
    if (names.has(r.name)) fail(`规则名重复：${r.name}（多规则编排要求每条规则名唯一）`)
    names.add(r.name)
    rules.push(r)
  }
  return {
    sources: {},
    agents: {},
    rules,
    ...(parsed.verify !== undefined ? { verify: parsed.verify as SuperVerifyConfig } : {})
  }
}

/** 合并式构建：只允许引用 base 里已有的 Agent/来源；任何冲突/未知引用直接拒绝，绝不覆盖。 */
export function buildBundle(base: AutoloopRules, doc: ChainBundleDoc): { rules: AutoloopRuleDef[]; verify?: SuperVerifyConfig } {
  if (!obj(base.sources) || !obj(base.agents) || !Array.isArray(base.rules)) return fail('原配置不完整，不能安全合并；请回 Studio 检查 rules.json')
  if (!Array.isArray(doc.rules) || doc.rules.length < 1 || doc.rules.length > BUNDLE_MAX_RULES) {
    return fail(`多规则编排需要 1-${BUNDLE_MAX_RULES} 条规则`)
  }
  const names = new Set(base.rules.map((r) => r.name))
  const out: AutoloopRuleDef[] = []
  for (const rule of doc.rules) {
    const name = rule.name?.trim()
    if (!name || name !== rule.name) return fail('每条规则都需要不含首尾空格的规则名')
    if (Object.hasOwn(Object.prototype, name)) return fail(`规则名不能使用保留字：${name}`)
    if (names.has(name) || base.elsewhere?.some((t) => t.name === name)) return fail(`规则名已存在：${name}（多规则编排不会覆盖已有规则）`)
    if (!rule.to || !Object.hasOwn(base.agents, rule.to)) return fail(`规则「${name}」的 Agent 未登记：请先在单链路向导里登记 ${rule.to || 'Agent'}`)
    if (!rule.when || (!rule.when.cron && !rule.when.source)) return fail(`规则「${name}」需要 cron 或 source 触发`)
    if (rule.when.source && rule.when.source !== 'schedule' && !Object.hasOwn(base.sources, rule.when.source)) {
      return fail(`规则「${name}」引用了未登记来源：${rule.when.source}`)
    }
    if (rule.emits?.source && rule.emits.source !== 'schedule' && !Object.hasOwn(base.sources, rule.emits.source)) {
      return fail(`规则「${name}」回发引用了未登记来源：${rule.emits.source}`)
    }
    names.add(name)
    out.push(rule)
  }
  return { rules: out, ...(doc.verify !== undefined ? { verify: doc.verify } : {}) }
}

/** 保存后提示：多规则是 N 条独立回路，不是 DAG；跨规则依赖靠 emits。 */
export function bundleActivationHint(count: number): string {
  return `将一次合并保存 ${count} 条独立规则；保存不会试跑。跨规则依赖请用「回发事件」（emits）表达，岛不会把它们伪装成一张 DAG。`
}
