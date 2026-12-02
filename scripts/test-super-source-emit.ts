// 仅启动一台临时回环 HTTP 服务和我们自己写的假 CLI；不查 PATH 上的 autoloop、不运行上游或真实 Agent。
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { isBuiltin } from 'node:module'
import ts from 'typescript'
import { once } from 'node:events'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SuperEmit, installedHubBase, isLocalAutoloopHome, runAutoloopCli, type SourceDeps } from '../src/main/super/emit.ts'
import { SourceKeyVault, withoutSourceKeys } from '../src/main/super/source-key-vault.ts'
import { SuperSecretsStore } from '../src/main/super/secrets.ts'
import { localEventsEndpoint, simulateRoute, sourceContract } from '../src/shared/super-source.ts'
import type { AutoloopRules } from '../src/shared/protocol.ts'

// spec §2：strip-types 能加载带 .ts 的相对路径，不代表运行时允许依赖它。对限定模块检查实际导入声明。
for (const file of ['main/super/secrets.ts', 'main/super/emit.ts', 'main/super/source-key-vault.ts', 'shared/super-source.ts']) {
  const code = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
  const ast = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, false)
  for (const stmt of ast.statements) {
    if (!(ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt)) || !stmt.moduleSpecifier) continue
    const typeOnly = ts.isImportDeclaration(stmt) ? stmt.importClause?.isTypeOnly : stmt.isTypeOnly
    assert.ok(typeOnly || (ts.isStringLiteral(stmt.moduleSpecifier) && isBuiltin(stmt.moduleSpecifier.text)), `${file} 只允许内置模块或类型导入`)
  }
  assert.doesNotMatch(code, /@ts-(ignore|nocheck|expect-error)/)
}

const home = mkdtempSync(join(tmpdir(), 'island source test '))
const ledger: { path?: string; auth: boolean; body: Record<string, unknown> }[] = []
const seenEventIds = new Set<string>()
let key = '', reply: 'ack' | 'refuse' | 'redirect' | 'malformed' = 'ack'
const hub = createServer(async (req, res) => {
  let data = ''
  for await (const c of req) data += c
  const body = JSON.parse(data || '{}') as Record<string, unknown>
  const duplicate = typeof body.id === 'string' && seenEventIds.has(body.id)
  if (typeof body.id === 'string') seenEventIds.add(body.id)
  ledger.push({ path: req.url, auth: req.method === 'POST' && req.headers.authorization === `Bearer ${key}` && req.headers['content-type'] === 'application/json', body })
  if (reply === 'redirect') { res.writeHead(307, { Location: '/not-an-events-endpoint' }).end(); return }
  if (reply === 'refuse') { res.writeHead(401).end(key); return }
  if (reply === 'malformed') { res.writeHead(200).end(key); return }
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify({ event: ledger.length, duplicate, routed: ['回归', key], paused: ['守夜'] })) // 回显也不泄到 UI。
})
try {
  hub.listen(0, '127.0.0.1'); await once(hub, 'listening')
  const port = (hub.address() as { port: number }).port
  const base = `http://127.0.0.1:${port}`
  const endpoint = `${base}/v1/events`
  const cfgFile = join(home, 'config.json'), rulesFile = join(home, 'rules.json')
  const cfg = { url: base, hub: { listen: `127.0.0.1:${port}` } }
  writeFileSync(cfgFile, JSON.stringify({ url: base }))
  assert.equal(installedHubBase(home), null, 'worker-only 没有本机 hub')
  assert.equal(isLocalAutoloopHome('relative-home'), false); assert.equal(isLocalAutoloopHome('//fileserver/share'), false)
  writeFileSync(cfgFile, JSON.stringify({ ...cfg, hub: { listen: `[::1]:${port}` } })); assert.equal(installedHubBase(home), null)
  writeFileSync(cfgFile, JSON.stringify(cfg)); assert.equal(installedHubBase(home), base)
  for (const raw of ['https://example.invalid', 'file:///tmp', `${base}/other`, `${base}?q=1`, `${base}#fragment`, 'http://user@localhost', 'http://localhost:65536', ` ${base}`]) assert.equal(localEventsEndpoint(raw), null)
  const rules: AutoloopRules = { sources: { github: { name: 'GitHub', adapter: 'github' }, build: { name: '回归' } }, agents: {}, rules: [
    { name: '回归', to: 'one', when: { source: 'build', types: ['sim.*'] } }, { name: '守夜', to: 'two', when: { source: 'build', types: ['*'] } },
    { name: '同类型他源', to: 'three', when: { source: 'github', types: ['sim.fail'] } }, { name: '定时', to: 'four', when: { cron: '* * * * *' } }
  ] }
  writeFileSync(rulesFile, JSON.stringify(rules))
  const bin = join(home, 'app', 'bin'); mkdirSync(bin, { recursive: true })
  const entry = join(bin, 'agent-autoloop.ts')
  writeFileSync(entry, `import { appendFileSync } from 'node:fs'; import { randomBytes } from 'node:crypto'; import { join } from 'node:path';
    const args = process.argv.slice(2);
    if (JSON.stringify(args) !== JSON.stringify(['key','new','source','build']) || process.env.AGENT_AUTOLOOP_HOME !== process.cwd()) process.exit(2);
    appendFileSync(join(process.cwd(),'calls'), 'mint\\n'); console.log(randomBytes(32).toString('base64url'))`)
  // 空文件只模拟一个已初始化过的本机安装；假 CLI 不读写任何数据库或 master.key。
  writeFileSync(join(home, 'hub.db'), 'fixture'); writeFileSync(join(home, 'master.key'), 'fixture')
  const vaultFile = join(home, 'island-profile', 'source-keys.dpapi')
  const secret = randomBytes(32) // 测试替身；真正的 encrypt/decrypt 注入 Windows safeStorage。无明文回退。
  const codec = {
    encrypt: (s: string) => { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', secret, iv); return Buffer.concat([iv, c.update(s, 'utf8'), c.final(), c.getAuthTag()]) },
    decrypt: (b: Buffer) => { const c = createDecipheriv('aes-256-gcm', secret, b.subarray(0, 12)); c.setAuthTag(b.subarray(-16)); return Buffer.concat([c.update(b.subarray(12, -16)), c.final()]).toString() }
  }
  const settings = { enabled: false, url: '' }
  const calls = () => existsSync(join(home, 'calls')) ? readFileSync(join(home, 'calls'), 'utf8').split('\n').filter(Boolean).length : 0
  const deps: SourceDeps = { contract: sourceContract, simulated: false, settings: () => settings, installedBase: () => installedHubBase(home), readRules: () => JSON.parse(readFileSync(rulesFile, 'utf8')),
    paused: () => new Set(['守夜']), vault: new SourceKeyVault(vaultFile, codec, sourceContract), secrets: new SuperSecretsStore({ homeDir: home, validSourceId: sourceContract.validSourceId }),
    mint: (s) => runAutoloopCli(home, ['key', 'new', 'source', s], sourceContract.validSourceId), request: fetch }
  const api = new SuperEmit(deps)
  assert.equal((await api.keyNew('build', true)).ok, false)
  settings.enabled = true
  for (const bad of [`http://127.0.0.1:${port === 9999 ? 9998 : 9999}`, 'https://example.invalid', base + '/v1/events', base + '/ ']) {
    settings.url = bad
    assert.equal((await api.keyNew('build', true)).ok, false); assert.equal((await api.emitTest('build', 'sim.fail', '#72', true)).ok, false)
    assert.equal(api.webhookSet('github', undefined, true).ok, false)
  }
  settings.url = ''
  for (const id of ['draft-only', 'Build', 'build\n', 'schedule', 'constructor']) assert.equal((await api.keyNew(id, true)).ok, false)
  assert.equal((await api.keyNew('build')).ok, false); assert.equal(api.webhookSet('github').ok, false)
  assert.equal(api.webhookSet('build', undefined, true).ok, false)
  assert.ok(!existsSync(vaultFile) && !existsSync(join(home, 'secrets.env')) && calls() === 0 && !ledger.length)
  assert.ok(api.webhookSet('github', 'both-sides#agreed', true).ok)
  assert.equal(api.webhookStatus('github').tail, 'reed'); assert.ok(!JSON.stringify(api.webhookStatus('github')).includes('both-sides'))
  const noCrypto = new SuperEmit({ ...deps, vault: new SourceKeyVault(vaultFile, { ...codec, encrypt: () => { throw new Error('private diagnostic') } }, sourceContract) })
  const noKey = await noCrypto.keyNew('build', true)
  assert.ok(!noKey.ok && !JSON.stringify(noKey).includes('private diagnostic') && !existsSync(vaultFile) && calls() === 0)
  const gen = await api.keyNew('build', true)
  assert.ok(gen.ok && gen.exists && gen.tail?.length === 4 && !('key' in gen)); assert.equal(calls(), 1)
  assert.ok(!api.reveal('build').ok && !('key' in api.status('build')))
  key = api.reveal('build', true).key!
  assert.ok(!!key && !readFileSync(vaultFile).includes(key))
  const restored = new SuperEmit({ ...deps, vault: new SourceKeyVault(vaultFile, codec, sourceContract) })
  assert.ok(restored.reveal('build', true).key === key && !restored.reveal('github', true).ok)
  assert.ok(!JSON.stringify(withoutSourceKeys({ superAgent: { sourceKeys: { build: key }, enabled: true } })).includes(key))
  // v1.8.4 protocol/validate.ts：type 最多 64，subject 可省或为空、ASCII 标识最多 100；均原样转交。
  const boundary = api.preview('build', 't'.repeat(64), 'A9#._:/@-'.padEnd(100, 'a'))
  assert.equal(boundary.ok, true)
  for (const [type, subject] of [['Sim.fail', ''], ['sim. fail', ''], ['s'.repeat(65), ''], ['sim.fail', 'pump 1'], ['sim.fail', '换行\n'], ['sim.fail', 's'.repeat(101)]]) {
    assert.equal((await api.emitTest('build', type, subject, true)).ok, false); assert.equal(api.preview('build', type, subject).ok, false)
  }
  assert.equal((await api.emitTest('build', 'sim.fail', '#72')).ok, false)
  const p = api.preview('build', 'sim.fail', '#72').route!
  assert.deepEqual(p.matched.map((r) => r.rule), ['回归', '守夜']); assert.deepEqual(p.routed.map((r) => r.rule), ['回归']); assert.deepEqual(p.paused.map((r) => r.rule), ['守夜'])
  assert.deepEqual(simulateRoute(rules, 'build', 'similar', new Set()).matched.map((r) => r.rule), ['守夜'])
  const draft = { ...rules, sources: { 'draft-only': {} }, rules: [{ name: '未保存', to: 'two', when: { source: 'draft-only', types: ['sim.fail'] } }] }
  assert.equal(new SuperEmit({ ...deps, readRules: () => { throw new Error('草稿预演不应读盘') } }).preview('draft-only', 'sim.fail', '', draft).route?.routed[0]?.rule, '未保存')
  assert.equal((await api.emitTest('draft-only', 'sim.fail', '', true)).ok, false); assert.equal(ledger.length, 0)
  const sent = await restored.emitTest('build', 'sim.fail', 'model/A#72', true)
  assert.ok(sent.ok && !JSON.stringify(sent).includes(key) && sent.lines?.[0].includes('2 条派发，1 条暂停'))
  assert.equal(ledger.length, 1); const seen = ledger[0]
  assert.ok(seen.auth && seen.path === '/v1/events' && typeof seen.body.id === 'string' && seen.body.id.length === 36)
  assert.deepEqual(Object.keys(seen.body).sort(), ['id', 'subject', 'type']); assert.equal(seen.body.subject, 'model/A#72')
  for (const mode of ['refuse', 'malformed', 'redirect'] as const) {
    reply = mode; const before = ledger.length
    const r = await api.emitTest('build', 'sim.fail', undefined, true)
    assert.ok(!r.ok && !JSON.stringify(r).includes(key) && ledger.length === before + 1)
  }
  assert.equal(new Set(ledger.map((x) => x.body.id)).size, ledger.length)
  const failedCli = new SuperEmit({ ...deps, mint: async () => ({ code: 1, stdout: key, stderr: key }) })
  const fail = await failedCli.keyNew('build', true); assert.ok(!fail.ok && !JSON.stringify(fail).includes(key))
  const rotated = await api.keyNew('build', true); assert.ok(rotated.ok && api.reveal('build', true).key !== key && calls() === 2)
  // 入站鉴权：只认当前密钥，错误不泄值；转发不需要 UI 二次确认（认证由密钥承担）。
  const current = api.reveal('build', true).key!
  const previous = key
  key = current // 假中台按变量校验 Authorization；轮换后同步，测试的是"新密钥可用"
  assert.ok(api.verifyIngress('build', current).ok && !api.verifyIngress('build', previous).ok && !api.verifyIngress('build', 'x'.repeat(43)).ok)
  assert.ok(!api.verifyIngress('build', 'wrong').ok && !JSON.stringify(api.verifyIngress('build', 'wrong')).includes(current))
  assert.ok(!api.verifyIngress('github', current).ok, '没有密钥的来源不能入站')
  reply = 'ack'
  const beforeIngest = ledger.length
  const ingested = await api.ingest('build', 'sim.fail', '#ingress', 'evt-ingress-1')
  assert.ok(ingested.ok && ledger.length === beforeIngest + 1 && ledger[beforeIngest].body.subject === '#ingress' && ledger[beforeIngest].body.id === 'evt-ingress-1' && ledger[beforeIngest].auth)
  const duplicated = await api.ingest('build', 'sim.fail', '#ingress', 'evt-ingress-1')
  assert.ok(duplicated.ok && duplicated.lines?.[0].includes('重复事件，已去重'), '同一来源事件 id 重试被中台去重')
  writeFileSync(rulesFile, JSON.stringify({ ...rules, sources: {} })); assert.equal(api.reveal('build', true).ok, false)
  assert.ok(!api.verifyIngress('build', current).ok, '来源删除后入站鉴权失效')
  const never = (): never => { throw new Error('访问了真实后端') }
  const demo = new SuperEmit({ ...deps, simulated: true, settings: never, installedBase: never, readRules: () => rules, paused: () => new Set(),
    vault: { prepare: never, get: never, put: never }, secrets: { status: never, set: never }, mint: never, request: never })
  assert.ok(demo.status('build').simulated && !demo.status('build').exists)
  assert.ok((await demo.keyNew('build', true)).simulated && demo.reveal('build', true).key !== key)
  assert.ok(demo.webhookSet('github', undefined, true).simulated && demo.webhookStatus('github').exists)
  const fakeSend = await demo.emitTest('build', 'sim.fail', '', true); assert.ok(fakeSend.ok && fakeSend.simulated && fakeSend.lines?.[0].includes('模拟'))
  assert.equal(calls(), 2); assert.equal(ledger.length, 6)
  console.log('PASS 来源动作：离线预演 / 未授权零副作用 / 假 CLI 生成与轮换 / 加密重启 / 回环 HTTP JSON / 错误脱敏 / demo 零外部调用')
} finally { hub.closeAllConnections(); if (hub.listening) await new Promise<void>((r) => hub.close(() => r())); rmSync(home, { recursive: true, force: true }) }
