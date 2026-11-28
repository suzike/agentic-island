// WP-11.6：真实形状的数据穿过与 Studio/向导相同的入口；不启动中台、不执行清单里的命令。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { armProfileReview, confirmedProfile, exportSuperProfile, markProfileLine, parseProfileInput, previewProfileReview, reviewGateSummary } from '../src/renderer/src/logic/reviewGate.ts'

const rules = {
  timezone: 'Asia/Shanghai', askFirst: ['花钱'],
  sources: { ci: { name: '回归流水线', adapter: 'gitlab', filters: { projects: ['powertrain'] } } },
  agents: {
    report: { name: '复核', use: 'codex', worker: 'desktop', access: 'read', program: 'C:\\Program Files\\review.cmd' },
    collect: { name: '采集', use: 'command', worker: 'win', command: ['node', 'C:\\my scripts\\read.mjs', '{prompt}'] }
  },
  channels: { desk: { name: '桌面', links: true } }, defaultChannels: ['desk'],
  rules: Array.from({ length: 45 }, (_, i) => ({ name: `回归-${i}`, when: { source: 'ci', types: ['sim.fail'] }, to: 'report',
    cwd: `D:\\bench ${i}`, prompt: `核对 <report-${i}> 与日志`, skill: `review-${i}` })),
  elsewhere: Array.from({ length: 12 }, (_, i) => ({ name: `云任务-${i}`, source: 'ci', to: 'report', where: 'Codex Cloud',
    cron: '15 9 * * 1', cwd: `/work/cloud-${i}`, skill: `cloud-skill-${i}`, prompt: `云端复查 ${i}` }))
}
const summary = reviewGateSummary(JSON.stringify(rules))
assert.equal(summary.ok, true)
assert.deepEqual(summary.counts, { rules: 45, elsewhere: 12, agents: 2, commandAgents: 1, sources: 1, channels: 1 })
for (const needle of ['review.cmd', 'my scripts', 'rules', 'sim.fail', '回归-44', 'bench 44', '<report-44>', 'review-44',
  '云任务-11', 'cloud-skill-11', '云端复查 11', '/work/cloud-11', 'gitlab', 'powertrain']) {
  assert.ok(summary.lines.some(line => line.includes(needle)), `清单必须可见：${needle}`)
}
console.log('通过：大规则文件的程序、参数、规则、别处任务与扩展参数全量可见')

const commands = Array.from({ length: 37 }, (_, i) => `Write-Output "验收 ${i}"`)
const side = {
  verifyConfigs: { '回归-44': { enabled: false, commands, timeoutMs: 8000 }, '旧规则': { enabled: true, commands: [] } },
  trust: { '回归-44': 'auto', '云任务-11': 'bounded' } as const,
  budget: { enabled: true, dailyTokens: 12000, weekCostUsd: 3.75, tripped: { at: 42, rules: ['本机运行态'] } },
  ruleSettings: { 'autoloop:回归-44': { expectedMinutes: 45, watchFiles: ['results/*.mat'], requiredTools: ['Simulink'] } },
  ownerKey: 'NEVER-owner', sourceKeys: { ci: 'NEVER-source' }, freeze: { reason: 'NEVER-freeze' }, decisions: ['NEVER-log']
}
const exported = exportSuperProfile(rules, side)
assert.ok(exported.ok, exported.ok ? '' : exported.error)
assert.doesNotMatch(exported.json, /NEVER-|tripped|本机运行态|ownerKey|sourceKeys|freeze|decisions/)
const bundle = JSON.parse(exported.json)
assert.equal(bundle.version, 1)
assert.deepEqual(bundle.rules, rules)
assert.deepEqual(bundle.side.trust, side.trust, '导出保留级别；只在导入时降级')
const imported = parseProfileInput(exported.json)
assert.ok(imported.ok, imported.ok ? '' : imported.error)
assert.equal(imported.kind, 'profile')
assert.deepEqual(imported.rules, rules)
assert.deepEqual(imported.side?.verifyConfigs, side.verifyConfigs)
assert.deepEqual(imported.side?.budget, { enabled: true, dailyTokens: 12000, weekCostUsd: 3.75 })
assert.deepEqual(imported.side?.ruleSettings, side.ruleSettings)
assert.equal(imported.side?.trust?.['回归-0'], 'suggest')
assert.equal(imported.side?.trust?.['云任务-11'], 'suggest')
assert.deepEqual([...new Set(Object.values(imported.side?.trust || {}))], ['suggest'])
assert.equal(side.trust['回归-44'], 'auto', '不修改父层设置')
assert.deepEqual(reviewGateSummary(exported.json), imported.review)
for (let i = 0; i < commands.length; i++) assert.ok(imported.review.lines.some(l => l.includes(`commands[${i}]`) && l.includes(`验收 ${i}`) && l.includes('回归-44')), `缺验证命令 ${i}`)
const bare = parseProfileInput(JSON.stringify(rules))
assert.ok(bare.ok && bare.kind === 'rules' && bare.side === undefined)
const noTrust = parseProfileInput(JSON.stringify({ version: 1, rules }))
assert.ok(noTrust.ok && noTrust.side?.trust?.['回归-0'] === 'suggest')
console.log('通过：Profile 白名单往返、裸规则不改岛侧、停用命令不漏审、L1 强制重置')

const small = { sources: {}, agents: {}, rules: [] }
function rejectsJson(raw: string, hint?: RegExp): void {
  const response = parseProfileInput(raw)
  assert.ok(!response.ok, '不应接受此输入')
  if (hint) assert.match(response.error, hint)
  const gate = reviewGateSummary(raw)
  assert.equal(gate.ok, false)
  assert.equal(gate.lines.length, 0)
  assert.doesNotMatch(response.error, /NEVER-expose/)
}
for (const [key, value] of Object.entries({ auth: 'NEVER-expose', 'X-API-Key': 'NEVER-expose', authorization: 'NEVER-expose',
  app_secret: 'NEVER-expose', sourceKeys: {}, ownerKey: 'NEVER-expose', AGENT_AUTOLOOP_SECRET_CI: 'NEVER-expose',
  'secrets.env': 'NEVER-expose', 'decisions.jsonl': ['NEVER-expose'], decisionsLog: [], freeze: {}, tripped: {}, cookie: 'NEVER-expose' })) {
  const input = { ...small, sources: { ci: { name: 'CI', adapterOptions: { [key]: value } } } }
  rejectsJson(JSON.stringify(input), /adapterOptions/)
  const result = exportSuperProfile(input, {})
  assert.ok(!result.ok && !('json' in result) && !result.error.includes('NEVER-expose'), `禁止导出 ${key}`)
}
for (const leak of ['Authorization: Bearer NEVER-expose', 'https://reader:NEVER-expose@example.invalid/x',
  'https://example.invalid/path?access_token=NEVER-expose', 'API_KEY = "NEVER-expose"', '-----BEGIN PRIVATE KEY-----',
  'x-auth-token: NEVER-expose', 'AGENT_AUTOLOOP_SECRET_CI=NEVER-expose', 'agent-autoloop emit sample --key NEVER-expose']) {
  rejectsJson(JSON.stringify({ ...small, misc: [{ note: leak }] }), /misc/)
}
for (const key of ['__proto__', 'prototype', 'constructor', 'toString', '\\u005f_proto__']) {
  rejectsJson(`{"sources":{},"agents":{},"rules":[],"custom":[{"${key}":{"x":1}}]}`, /custom/)
}
assert.equal(({} as { x?: number }).x, undefined)
rejectsJson('{"sources":{},"agents":{},"rules":[],"note":1,"n\\u006fte":2}', /重复/)
rejectsJson('{"sources":{},"agents":{},"rules":[],"note":' + '['.repeat(6000) + '0' + ']'.repeat(6000) + '}', /层/)
rejectsJson(JSON.stringify({ ...small, note: '汉'.repeat(200000) }), /大小|KiB/)
rejectsJson(JSON.stringify({ ...small, note: '\u202Ehidden' }))
rejectsJson('{"agents":{},"sources":{},"rules":[],"stats":1e999}', /stats/)
rejectsJson(JSON.stringify({ ...small, side: { budget: { enabled: true } } }))
console.log('通过：危险键、嵌套凭据及运行态、重复键、UTF-8 大小、深度与结构边界')

const source = exported.json, basis = {}
const preview = previewProfileReview(source, basis)
assert.ok(preview.ok)
let gateState = preview.session
const n = gateState.draft.review.lines.length
assert.equal(confirmedProfile(gateState, source, basis), undefined)
for (let i = 0; i < n - 1; i++) gateState = markProfileLine(gateState, i, true)
assert.equal(armProfileReview(gateState).armed, false, '即使只差最后一项也不能确认')
gateState = markProfileLine(gateState, n - 1, true)
assert.equal(confirmedProfile(gateState, source, basis), undefined, '已勾全不等于已武装')
gateState = armProfileReview(gateState)
assert.deepEqual(confirmedProfile(gateState, source, basis)?.side, imported.side)
assert.equal(confirmedProfile(gateState, source + ' ', basis), undefined, '改一个空格也须重审')
assert.equal(confirmedProfile(gateState, source, {}), undefined, '父层草稿/岛侧设置换代不能沿用确认')
const unchecked = markProfileLine(gateState, n - 1, false)
assert.equal(unchecked.armed, false)
assert.equal(confirmedProfile(unchecked, source, basis), undefined)
console.log('通过：完整勾选→armed→确认；文本、父草稿与勾选变化均使确认失效')

const badRules = [null, [], 'rules', 0, {}, { ...small, sources: [] }, { ...small, agents: { a: [] } }, { ...small, channels: null },
  { ...small, askFirst: [false] }, { ...small, elsewhere: {} }, { ...small, elsewhere: [null] }, { ...small, rules: [null] },
  { ...small, agents: { a: { program: 12 } } }, { ...small, agents: { a: { use: 'command' } } }, { ...small, agents: { a: { command: [22] } } },
  { ...small, rules: [{ name: 'x', to: 'a' }] }, { ...small, rules: [{ name: 'x', to: 'a', when: { cron: '* * * * *', source: 'ci' } }] },
  { ...small, rules: [{ ...rules.rules[0], prompt: {} }] }, { ...small, rules: [{ ...rules.rules[0], cwd: [] }] },
  { ...small, elsewhere: [{ ...rules.elsewhere[0], skill: false }] }, { ...small, rules: [{ ...rules.rules[0], name: '__proto__' }] },
  { ...small, verifyConfigs: side.verifyConfigs }, { version: 2, rules: small }, { rules: small }, { version: 1, rules: small, side: [] },
  { version: 1, rules: small, verifyConfigs: side.verifyConfigs }, { version: 1, rules: small, extra: 'must not silently ignore' }]
for (const r of badRules) rejectsJson(JSON.stringify(r))
const badSides = [ { verifyConfigs: [] }, { verifyConfigs: { x: null } }, { trust: [] }, { trust: { x: 'L8' } }, { trust: { x: { level: 'auto' } } },
  { verifyConfigs: { x: { enabled: true, commands: [3] } } }, { verifyConfigs: { x: { enabled: 1, commands: [] } } },
  { verifyConfigs: { x: { enabled: true, commands: [], cwd: '~' } } }, { verifyConfigs: { x: { enabled: false, commands: [], timeoutMs: 2**32 } } },
  { budget: { enabled: true, dailyTokens: -1 } }, { budget: { enabled: true, weekTokens: 2.5 } }, { budget: { enabled: false, unknown: 88 } },
  { ruleSettings: { x: { requiredTools: 'matlab' } } }, { ruleSettings: { x: { watchFiles: ['../out.log'] } } },
  { ruleSettings: { x: { expectedMinutes: '60' } } }, { ruleSettings: { x: { autoPromote: true } } }, { anything: {} },
  { budget: side.budget }, { sourceKeys: side.sourceKeys }, { ownerKey: 'NEVER-expose' }, { freeze: {} }, { decisions: ['NEVER-expose'] } ]
for (const s of badSides) rejectsJson(JSON.stringify({ version: 1, rules: small, side: s }))
for (const bad of ['', '{"note":"NEVER-expose",}', '{/* NEVER-expose */}', '{"rules":[1,]}']) rejectsJson(bad)
const duplicateRule = { ...rules, rules: [rules.rules[0], rules.rules[0]] }
rejectsJson(JSON.stringify(duplicateRule), /name/)
rejectsJson(JSON.stringify({ ...small, rules: [{ ...rules.rules[0], when: { cron: '* * * * *', types: ['event'] } }] }), /when/)
for (const hidden of ['\u009b31m', '\u2060', '\u200e']) rejectsJson(JSON.stringify({ ...small, misc: hidden + 'hidden' }))
for (const key of ['authValue', 'authenticationValue', 'authz', 'xAuthToken', 'refreshToken', 'client_secret', 'accessKeyId',
  'private_key', 'passwordHash', 'passPhrase', 'secrets.env', 'sessionCookie', 'decision_log', 'decisionLogs', 'decisionJournal', '裁决日志']) {
  rejectsJson(JSON.stringify({ ...small, sources: { custom: { params: { [key]: 'NEVER-expose' } } } }), /params/)
}
const jsonExtensions = { ...small, custom: { groups: ['red', { prompt: '原样保留 <b>text</b>、"转义"、[{}]、: 与 \\ 路径' }],
  example: '{"cmd":"不解析成程序"}', nil: null, bool: false, n: 0 }, sources: { local: { name: '本机', colors: ['amber'] } } }
const withBom = parseProfileInput('\uFEFF' + JSON.stringify(jsonExtensions))
assert.ok(withBom.ok && withBom.kind === 'rules')
assert.deepEqual(withBom.rules, jsonExtensions)
const validEmpty = reviewGateSummary(JSON.stringify(small))
assert.ok(validEmpty.ok && validEmpty.lines.length && !validEmpty.hasCommands)
const oneProgram = reviewGateSummary(JSON.stringify({ ...small, agents: { read: { program: 'reader.exe' } } }))
assert.ok(oneProgram.ok && oneProgram.hasCommands && oneProgram.counts.commandAgents === 0)
const verifyOnly = reviewGateSummary(JSON.stringify({ version: 1, rules: small, side: { verifyConfigs: side.verifyConfigs } }))
assert.ok(verifyOnly.ok && verifyOnly.hasCommands && verifyOnly.lines.some(line => line.includes('commands[36]')))
console.log(`通过：${badRules.length} 个规则/封装反例与 ${badSides.length} 个岛侧字段反例；扩展字段逐值往返`)

const temp = mkdtempSync(join(tmpdir(), 'island-wp11-profile-'))
try {
  const file = join(temp, '审查配置.json')
  writeFileSync(file, exported.json, 'utf8')
  const disk = parseProfileInput(readFileSync(file, 'utf8'))
  assert.ok(disk.ok && disk.kind === 'profile' && disk.side?.trust?.['回归-44'] === 'suggest')
  assert.deepEqual(disk.rules, rules)
} finally { rmSync(temp, { recursive: true, force: true }) }
console.log('通过：导出临时 UTF-8 Profile 文件 → 回读；无服务调用，无本机配置依赖')

// 字段名不能区分“ID 恰叫 token”与“配置项里存着 token”；只在 ID 表位允许前者。
const namedToken = { ...small, sources: { token: { name: '本机' } }, rules: [{ name: 'token', to: 'a', when: { source: 'token', types: ['try'] } }] }
const namedExport = exportSuperProfile(namedToken, { verifyConfigs: { token: { enabled: true, commands: [] } } })
assert.ok(namedExport.ok, namedExport.ok ? '' : namedExport.error)
const importedNamed = parseProfileInput(namedExport.json)
assert.ok(importedNamed.ok && importedNamed.side?.trust?.token === 'suggest')
assert.ok(exportSuperProfile(namedToken, importedNamed.side || {}).ok, '输出的信任映射可再次导出')
rejectsJson(JSON.stringify({ ...small, options: { agents: { token: 'NEVER-expose' } } }), /options/)
const longWord = { ...small, options: { description: 'a'.repeat(64000) } }
assert.ok(reviewGateSummary(JSON.stringify(longWord)).ok, '长度在限内的长标识符不会阻塞审查')
for (const [key, value] of Object.entries({ shell: 'node -e "process.exit(0)"', program: 'runner.exe', command: ['node', '{prompt}'] })) {
  const ext = { ...small, sources: { ci: { pluginOptions: { [key]: value } } } }
  const s = reviewGateSummary(JSON.stringify(ext))
  assert.ok(s.ok && s.lines.some(l => l.includes('pluginOptions') && l.includes(key)))
}
const neverRead = Object.defineProperty({ ...side }, 'ownerKey', { get() { throw new Error('NEVER-read') } })
assert.ok(exportSuperProfile(rules, neverRead).ok, '不能先序列化整份 superCfg 再删密钥')
console.log('通过：ID 与凭据字段分离、只读取导出白名单、元数据长串在限内可审查')
