// WP-11.6 / §7-R32。审查的是将交给 Studio 的同一份数据，不执行内容，也不代替官方 check。
// 只有 type import：离线 raw-node 测试与向导可直接复用。
import type { AutoloopRules, SuperBudget, SuperVerifyConfig } from '../../../shared/protocol'

export interface ProfileSide {
  verifyConfigs?: Record<string, SuperVerifyConfig>
  budget?: Omit<SuperBudget, 'tripped'>
  trust?: Record<string, 'shadow' | 'suggest' | 'bounded' | 'auto'>
  ruleSettings?: Record<string, { expectedMinutes?: number; watchFiles?: string[]; requiredTools?: string[] }>
}
export interface ReviewSummary {
  ok: boolean
  error?: string
  lines: string[]
  counts: { rules: number; agents: number; sources: number; channels: number; elsewhere: number; commandAgents: number }
  /** 包括 program、command 和验证命令；false 也不能跳过人工审查。 */
  hasCommands: boolean
}

type Obj = Record<string, unknown>
type Check = (value: unknown, path: string) => unknown
const fail = (path: string, reason: string): never => { throw new Error(`${path}：${reason}`) }
const isObject = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const object = (v: unknown, p: string): Obj => isObject(v) ? v : fail(p, '应为 JSON 对象')
const array = (v: unknown, p: string): unknown[] => Array.isArray(v) ? v : fail(p, '应为数组')
const string = (v: unknown, p: string): string => typeof v === 'string' ? v : fail(p, '应为字符串')
const word = (v: unknown, p: string): string => string(v, p).trim() ? v as string : fail(p, '不能为空')
const flag = (v: unknown, p: string): void => { if (typeof v !== 'boolean') fail(p, '应为布尔值') }
const positive = (v: unknown, p: string): void => { if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) fail(p, '应为有限正数') }
const count = (v: unknown, p: string): void => { if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) fail(p, '应为正整数') }
const words = (v: unknown, p: string): void => { array(v, p).forEach((s, i) => word(s, `${p}[${i}]`)) }
const keyPath = (p: string, k: string): string => /^[a-zA-Z_$][\w$]*$/.test(k) ? `${p}.${k}` : `${p}[${JSON.stringify(k)}]`
const unsafeKey = (k: string): boolean => k === 'prototype' || Object.hasOwn(Object.prototype, k)
const name = (v: unknown, p: string): string => {
  const s = word(v, p)
  if (unsafeKey(s) || s.length > 160 || /[\x00-\x1f\x7f]/.test(s)) fail(p, '名称不可用或超过 160 字符')
  return s
}
export const PROFILE_MAX_BYTES = 512 * 1024
/** 文件先按 File.size 拦截；粘贴与导出按 UTF-8 字节，不按 JS 的 UTF-16 长度算。 */
export function withinProfileSize(json: string): boolean {
  return typeof json === 'string' && json.length <= PROFILE_MAX_BYTES && new TextEncoder().encode(json).length <= PROFILE_MAX_BYTES
}

// JSON.parse 已校验语法；它会覆盖重复键。这里只扫描结构符号/完整字符串，不另写一套 JSON 解析器。
function checkObjectKeys(json: string): void {
  const stack: (Set<string> | null)[] = []
  const tokens = /"(?:\\[\s\S]|[^"\\])*"[\t\n\r ]*:?|[{}\[\]]/g
  for (const [token] of json.matchAll(tokens)) {
    if (token === '{' || token === '[') {
      if (stack.length >= 32) fail('$', '超过 32 层嵌套')
      stack.push(token === '{' ? new Set() : null)
    } else if (token === '}' || token === ']') stack.pop()
    else if (token.endsWith(':')) {
      const keys = stack[stack.length - 1]!, k = JSON.parse(token.slice(0, -1)) as string
      if (keys.has(k)) fail('$', '存在重复字段，不能确定审查的是哪一个值')
      keys.add(k)
    }
  }
}

// 规则是可扩展的，不是只 pick 已知字段；凭据/运行态则整份拒绝，绝不静默删掉用户原有配置。
// 这是对常见键名和明文凭据格式的防线，不是任意自由文本的泄密检测保证。
function privateField(key: string): boolean {
  const k = key.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g, '')
  return /secret|password|passwd|passphrase|credential|authorization|authentication|bearer|cookie|privatekey|decisions?(?:log|journal|record|history|jsonl)/.test(k)
    || /(?:apikey|accesskey(?:id)?|ownerkey|sourcekey|masterkey|signingkey|webhookkey|clientkey|token|authz?|authvalue|authheader|authkey|sessionid|sessionkey)s?$/.test(k)
    || /^(?:keys?|pwd|decisions?|tripped|freeze)$/.test(k) || /密钥|密码|令牌|鉴权|裁决日志/.test(key)
}
const authText = [
  /\b(?:bearer|basic)\s+[A-Za-z0-9+/_=.~-]+/i,
  /(?:secret|password|passwd|api[_-]?key|token|owner[_-]?key|source[_-]?key|\bauth(?:orization)?|cookie|pwd|AGENT_AUTOLOOP_SECRET_[\w-]+)\s*["']?\s*[:=]\s*\S/i,
  /(?:[?&](?:key|sig|signature)=|\b[a-z][a-z\d+.-]*:\/\/[^\s/@]+@|-----BEGIN (?:[\w ]* )?PRIVATE KEY-----)/i,
  /(?:^|\s)--(?:key|api-key|token|secret|password|owner-key|source-key)(?:[\s=]|$)/i,
  /\b(?:sk-[\w-]{12,}|gh[pousr]_[\w]{12,}|github_pat_[\w]{12,}|xox[baprs]-[\w-]{12,}|AKIA[A-Z0-9]{16}|eyJ[\w-]{6,}\.eyJ[\w-]+\.[\w-]+)/,
  /(?:^|[\\/\s"'])secrets\.env(?:$|[\s"'])|(?:^|[\\/\s"'])decisions\.jsonl(?:$|[\s"'])/i
]
const secretText = (s: string): boolean => authText.some(re => re.test(s))
const unsafeText = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/
function inspectTree(root: unknown): void {
  const wrapped = isObject(root) && isObject(root.rules), base = wrapped ? '$.rules' : '$'
  const idTables = new Set([`${base}.sources`, `${base}.agents`, `${base}.channels`])
  if (wrapped) for (const k of ['verifyConfigs', 'ruleSettings', 'trust']) idTables.add(`$.side.${k}`)
  let nodes = 0
  function visit(v: unknown, p: string): void {
    if (++nodes > 24000) fail('$', '配置节点超过 24000 个，请拆分后审查')
    if (typeof v === 'number' && !Number.isFinite(v)) fail(p, '数值必须有限')
    if (typeof v === 'string') {
      if (v.length > 65536 || unsafeText.test(v)) fail(p, '文字过长或含不可见控制字符')
      if (secretText(v)) fail(p, '疑似含凭据或私有文件内容，请移除后重试')
    } else if (Array.isArray(v)) {
      if (v.length > 1024) fail(p, '数组超过 1024 项，请拆分后审查')
      v.forEach((s, i) => visit(s, `${p}[${i}]`))
    } else if (isObject(v)) {
      const entries = Object.entries(v)
      if (entries.length > 1024) fail(p, '字段超过 1024 个，请拆分后审查')
      for (const [k, value] of entries) {
        if (!k.trim() || k.length > 160 || unsafeText.test(k) || /[\t\n\r]/.test(k) || secretText(k)) fail(p, '字段名不可用')
        const path = keyPath(p, k)
        if (unsafeKey(k)) fail(path, '不允许使用原型或保留键')
        const budgetCount = p === '$.side.budget' && (k === 'dailyTokens' || k === 'weekTokens')
        if (!idTables.has(p) && !budgetCount && privateField(k)) fail(path, '疑似凭据、裁决日志或本机运行态，不可携带')
        visit(value, path)
      }
    }
  }
  visit(root, '$')
}

function fields(o: Obj, p: string, schema: Record<string, Check>, required: string[] = [], closed = false): void {
  for (const k of required) if (!Object.hasOwn(o, k)) fail(keyPath(p, k), '缺少必填字段')
  for (const [k, v] of Object.entries(o)) {
    if (Object.hasOwn(schema, k)) schema[k](v, keyPath(p, k))
    else if (closed) fail(keyPath(p, k), '不属于 Profile v1 可携带的字段')
  }
}
function table(v: unknown, p: string, visit: (entry: unknown, path: string) => void): void {
  for (const [id, entry] of Object.entries(object(v, p))) {
    name(id, p)
    visit(entry, keyPath(p, id))
  }
}

const routing = (v: unknown, p: string): void => fields(object(v, p), p, { source: name, types: words }, ['source', 'types'])
function validateRules(v: unknown, p: string): AutoloopRules {
  const o = object(v, p)
  for (const k of ['side', ...SIDE_KEYS]) if (Object.hasOwn(o, k)) fail(keyPath(p, k), '岛侧字段只能位于 Profile.side，不能混入 rules.json')
  fields(o, p, { timezone: word, askFirst: words, defaultChannels: words }, ['sources', 'agents', 'rules'])
  table(o.sources, `${p}.sources`, (v, p) => fields(object(v, p), p, { name: string, adapter: word }))
  if (o.channels !== undefined) table(o.channels, `${p}.channels`, (v, p) => fields(object(v, p), p, { name: string, answerers: words, links: flag }))
  table(o.agents, `${p}.agents`, (v, p) => {
    const a = object(v, p)
    fields(a, p, { name: string, use: word, worker: name, access: word, model: string, effort: string, tier: string,
      program: word, command: words, maxActive: count, timeout: count }, a.use === 'command' ? ['command'] : [])
    if (Array.isArray(a.command) && !a.command.length) fail(`${p}.command`, '命令参数数组不能为空')
  })
  const names = new Set<string>()
  const uniqueName = (v: unknown, path: string): void => {
    const id = name(v, path)
    if (names.has(id)) fail(path, '规则或别处任务重名，无法唯一关联验证/信任设置')
    names.add(id)
  }
  array(o.rules, `${p}.rules`).forEach((v, i) => {
    const path = `${p}.rules[${i}]`, r = object(v, path)
    fields(r, path, { name: uniqueName, to: name, cwd: string, skill: string, prompt: string, title: string, group: string,
      parallel: count, maxActive: count, resume: flag, tell: string, emits: routing, channels: words }, ['name', 'when', 'to'])
    const wp = `${path}.when`, w = object(r.when, wp)
    if (w.source !== undefined) {
      if (w.cron !== undefined) fail(wp, '来源事件和定时触发只能选一种')
      routing(w, wp)
    } else {
      if (w.types !== undefined) fail(`${wp}.types`, '事件类型需要对应的 source')
      fields(w, wp, { cron: word }, ['cron'])
    }
  })
  if (o.elsewhere !== undefined) array(o.elsewhere, `${p}.elsewhere`).forEach((v, i) => {
    const path = `${p}.elsewhere[${i}]`
    fields(object(v, path), path, { name: uniqueName, source: name, to: name, cron: word, where: string, model: string,
      effort: string, cwd: string, skill: string, prompt: string }, ['name', 'source', 'to', 'cron'])
  })
  // 未知 rules 字段原样保留；这里仅做安全/形状校验，引用、cron、插件语义等以官方 check 为准。
  return o as unknown as AutoloopRules
}

const SIDE_KEYS = ['verifyConfigs', 'budget', 'trust', 'ruleSettings'] as const
const BUDGET_KEYS = ['enabled', 'dailyCostUsd', 'weekCostUsd', 'dailyTokens', 'weekTokens'] as const

// 只读白名单属性，不序列化整个 settings（哪怕调用者传了带凭据/运行态的超集）。
function pick(o: object, keys: readonly string[]): Obj {
  const src = o as Obj
  return Object.fromEntries(keys.filter(k => Object.hasOwn(src, k) && src[k] !== undefined).map(k => [k, src[k]]))
}
function validateSide(raw: unknown): ProfileSide {
  const side = object(raw, '$.side')
  const verify: Check = (v, p) => fields(object(v, p), p, { enabled: flag, commands: words, timeoutMs: (n, path) => {
    count(n, path)
    if ((n as number) > 2_147_483_647) fail(path, '超过单条命令定时器上限')
  } }, ['enabled', 'commands'], true)
  const watchPaths: Check = (v, p) => {
    array(v, p).forEach((item, i) => {
      const s = word(item, `${p}[${i}]`)
      if (/^(?:[\\/~]|[a-z]:)|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(s)) fail(`${p}[${i}]`, '心跳文件应是 cwd 内的相对路径')
    })
  }
  fields(side, '$.side', {
    budget: (v, p) => fields(object(v, p), p, { enabled: flag, dailyCostUsd: positive, weekCostUsd: positive, dailyTokens: count, weekTokens: count }, ['enabled'], true),
    verifyConfigs: (v, p) => table(v, p, verify),
    trust: (v, p) => table(v, p, (level, path) => {
      if (typeof level !== 'string' || !['shadow', 'suggest', 'bounded', 'auto'].includes(level)) fail(path, '信任级别应为 shadow / suggest / bounded / auto')
    }),
    ruleSettings: (v, p) => table(v, p, (v, p) => fields(object(v, p), p, { expectedMinutes: positive, watchFiles: watchPaths, requiredTools: words }, [], true))
  }, [], true)
  return side as ProfileSide
}

function summarize(r: AutoloopRules, side?: ProfileSide, context: 'profile' | 'chain' = 'profile'): ReviewSummary {
  const lines: string[] = []
  let commandAgents = 0, hasCommands = false
  // 每个动作有自己的路径与所属实体；其余上下文（含自定义字段）也完整显示，不拼 argv、不省略尾项。
  function entity(title: string, path: string, value: object, separate: string[] = []): void {
    const entries = Object.entries(value)
    const rest = Object.fromEntries(entries.filter(([k]) => !separate.includes(k)))
    lines.push(`${title} · ${path}：${JSON.stringify(rest)}`)
    for (const [k, v] of entries) if (separate.includes(k)) lines.push(`${title} · ${path}.${k}：${JSON.stringify(v)}`)
  }
  for (const [k, v] of Object.entries(r)) if (!['sources', 'agents', 'channels', 'rules', 'elsewhere'].includes(k)) {
    lines.push(`全局 · ${keyPath('rules.json', k)}：${JSON.stringify(v)}`)
  }
  for (const [id, s] of Object.entries(r.sources)) entity(`来源「${id}」`, keyPath('sources', id), s)
  for (const [id, a] of Object.entries(r.agents)) {
    if (a.command) commandAgents++
    if (a.command || a.program) hasCommands = true
    entity(`Agent「${id}」`, keyPath('agents', id), a, ['command', 'program'])
  }
  for (const [id, c] of Object.entries(r.channels || {})) entity(`通道「${id}」`, keyPath('channels', id), c)
  r.rules.forEach((v, i) => entity(`规则「${v.name}」 → ${v.to}`, `rules[${i}]`, v, ['cwd', 'prompt', 'skill']))
  r.elsewhere?.forEach((v, i) => entity(`别处任务「${v.name}」 → ${v.to}`, `elsewhere[${i}]`, v, ['cwd', 'prompt', 'skill']))
  if (!r.rules.length) lines.push('rules：规则列表为空；交给 Studio 后将替换现有的全部规则。')
  if (side) {
    if (side.budget) entity('岛侧预算', 'side.budget', side.budget)
    for (const [id, s] of Object.entries(side.ruleSettings || {})) entity(`规则设置「${id}」`, keyPath('side.ruleSettings', id), s)
    for (const [id, c] of Object.entries(side.verifyConfigs || {})) {
      const path = keyPath('side.verifyConfigs', id)
      const title = `验证门「${id}」 · ${c.enabled ? '启用' : '停用'} · 单条 ${c.timeoutMs ?? 120000} ms`
      if (!c.commands.length) lines.push(`${title}：无验证命令`)
      c.commands.forEach((cmd, i) => { hasCommands = true; lines.push(`${title} · ${path}.commands[${i}]：${JSON.stringify(cmd)}`) })
    }
    if (context === 'profile') lines.push(`仅在应用为 Profile 时：以下信任条目全部置为 L1（suggest），不继承自动执行级别：${JSON.stringify(Object.keys(side.trust || {}))}`)
  }
  return { ok: true, lines, counts: { rules: r.rules.length, agents: Object.keys(r.agents).length, sources: Object.keys(r.sources).length,
    channels: Object.keys(r.channels || {}).length, elsewhere: r.elsewhere?.length || 0, commandAgents }, hasCommands }
}

/** 不触碰连接凭据/冻结状态；渲染层也用这份投影比较草稿基线，而非序列化整个 superCfg。 */
export function portableProfileSide(side: ProfileSide): ProfileSide {
  const portable = pick(side, SIDE_KEYS)
  if (isObject(portable.budget)) portable.budget = pick(portable.budget, BUDGET_KEYS)
  return portable as ProfileSide
}

type Failure = { ok: false; error: string }
export type ProfileImport = { ok: true; kind: 'rules' | 'profile'; rules: AutoloopRules; side?: ProfileSide; review: ReviewSummary } | Failure
const failure = (e: unknown): Failure => ({ ok: false, error: e instanceof Error ? e.message : '无法读取配置' })

/** Profile v1 形状：{version:1, rules:<完整 rules.json>, side?:<白名单>}；裸 rules 不碰岛侧设置。 */
function parseReviewedInput(json: string, context: 'profile' | 'chain'): ProfileImport {
  try {
    if (!withinProfileSize(json)) return { ok: false, error: 'JSON 大小上限为 512 KiB（UTF-8）' }
    const input = json.replace(/^\uFEFF/, '')
    let parsed: unknown
    try { parsed = JSON.parse(input) } catch (e) {
      // V8 的 message 可能包含明文片段，只取位置。
      const pos = /\bposition (\d+)\b/i.exec(e instanceof Error ? e.message : '')?.[1]
      return { ok: false, error: `JSON 语法错误${pos ? `（字符位置 ${pos}）` : ''}：不支持注释或尾逗号` }
    }
    checkObjectKeys(input)
    inspectTree(parsed)
    const root = object(parsed, '$')
    if (isObject(root.rules)) {
      fields(root, '$', { version: (v, p) => { if (v !== 1) fail(p, '只支持 Profile v1') }, rules: object, side: object }, ['version', 'rules'], true)
      const rules = validateRules(root.rules, '$.rules'), original = validateSide(root.side ?? {})
      const names = [...Object.keys(original.trust || {}), ...rules.rules.map(r => r.name), ...(rules.elsewhere || []).map(r => r.name)]
      const side: ProfileSide = { ...original, trust: Object.fromEntries(names.map(id => [id, 'suggest' as const])) }
      return { ok: true, kind: 'profile', rules, side, review: summarize(rules, side, context) }
    }
    const rules = validateRules(root, '$')
    return { ok: true, kind: 'rules', rules, review: summarize(rules) }
  } catch (e) { return failure(e) }
}

export function parseProfileInput(json: string): ProfileImport { return parseReviewedInput(json, 'profile') }

/** 仅导出父层草稿和明确允许携带的设置；导出保留 trust 等级，不修改入参。 */
export function exportSuperProfile(rules: AutoloopRules, side: ProfileSide): { ok: true; json: string } | Failure {
  try {
    const json = JSON.stringify({ version: 1, rules, side: portableProfileSide(side) }, null, 2) + '\n'
    const check = parseProfileInput(json)
    return check.ok ? { ok: true, json } : check
  } catch (e) { return failure(e) }
}

/** basis 标识预览时的父草稿版本（内容相同的普通重渲染不应换代）。不把确认状态写进 Profile。 */
export interface ProfileReviewSession {
  source: string
  basis: object
  draft: Extract<ProfileImport, { ok: true }>
  checked: ReadonlySet<number>
  armed: boolean
}
export function previewProfileReview(source: string, basis: object): { ok: true; session: ProfileReviewSession } | Failure {
  const draft = parseProfileInput(source)
  return draft.ok ? { ok: true, session: { source, basis, draft, checked: new Set(), armed: false } } : draft
}
export function markProfileLine(s: ProfileReviewSession, i: number, seen: boolean): ProfileReviewSession {
  if (!Number.isInteger(i) || i < 0 || i >= s.draft.review.lines.length) return s
  const checked = new Set(s.checked)
  if (seen) checked.add(i); else checked.delete(i)
  return { ...s, armed: false, checked }
}
export function armProfileReview(s: ProfileReviewSession): ProfileReviewSession {
  return { ...s, armed: s.checked.size === s.draft.review.lines.length }
}
export function confirmedProfile(s: ProfileReviewSession, source: string, basis: object): ProfileReviewSession['draft'] | undefined {
  return s.armed && s.source === source && s.basis === basis && s.checked.size === s.draft.review.lines.length ? s.draft : undefined
}

/** 保留向导使用的契约；失败没有可确认的清单。 */
export function reviewGateSummary(json: string, context: 'profile' | 'chain' = 'profile'): ReviewSummary {
  const parsed = parseReviewedInput(json, context)
  return parsed.ok ? parsed.review : { ...parsed, lines: [], hasCommands: false,
    counts: { rules: 0, agents: 0, sources: 0, channels: 0, elsewhere: 0, commandAgents: 0 } }
}
