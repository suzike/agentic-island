// 通用事件入站口：真实 HTTP 回环、来源密钥校验、映射归一化、失败与日志边界。
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SuperIngressServer, type IngressRelayResult } from '../src/main/super/ingress-server.ts'
import { SourceFormatStore } from '../src/main/super/source-format-store.ts'

let failed = 0
const ok = (cond: boolean, label: string, detail = ''): void => {
  if (cond) console.log(`  ✓ ${label}`)
  else { console.error(`  ❌ ${label}${detail ? ` — ${detail}` : ''}`); failed++ }
}

const dir = mkdtempSync(join(tmpdir(), 'aiisland-ingress-'))

// 映射存储：校验、持久化、改名迁移、删除；坏文件按"没有映射"回退，绝不覆盖/崩溃。
const store = new SourceFormatStore(join(dir, 'formats.json'), (id) => id === 'shop' || id === 'local' || id === 'constructor')
ok(store.set('shop', { typePath: 'event.type', subjectPath: 'event.id' }).ok, '保存映射')
ok(store.get('shop')?.typePath === 'event.type', '读回映射（同进程缓存）')
ok(!store.set('shop', { typePath: '__proto__.x' }).ok, '非法映射拒绝且不覆盖旧值')
ok(store.get('shop')?.typePath === 'event.type', '拒绝后旧映射仍在')
ok(!store.set('Bad', { typePath: 'x' }).ok, '非法来源编号拒绝')
ok(!store.set('local', { typeLiteral: 'Order Paid' }).ok, '非法固定 type 拒绝')
ok(store.set('local', { typeLiteral: 'local.event' }).ok, '保存第二个来源映射')
ok(!store.reconcile({ renames: [{ from: 'shop', to: 'local' }], sources: ['local'] }).ok && store.get('shop')?.typePath === 'event.type' && store.get('local')?.typeLiteral === 'local.event', '目标已有映射时对账拒绝')
ok(store.set('local', null).ok, '删除目标映射')
const reverted = store.reconcile({ renames: [{ from: 'shop', to: 'local' }], sources: ['shop'] })
ok(reverted.ok && reverted.renamed?.length === 0 && store.get('shop')?.typePath === 'event.type', 'JSON 页签保留旧编号时不误迁映射')
const renamed = store.reconcile({ renames: [{ from: 'shop', to: 'local' }], sources: ['local'] })
ok(renamed.ok && renamed.renamed?.[0]?.to === 'local' && renamed.moved?.[0]?.to === 'local' && !store.get('shop') && store.get('local')?.typePath === 'event.type', '规则保存后按改名迁移并清理旧编号')
ok(store.reconcile({ renames: [], sources: [] }).ok && !store.get('local'), '删除来源后对账清理映射')
ok(store.get('constructor') === undefined, '保留名来源不命中原型')
ok(store.set('constructor', { typeLiteral: 'custom.event' }).ok && store.get('constructor')?.typeLiteral === 'custom.event', '保留名来源可存映射')
const unmapped = store.reconcile({ renames: [{ from: 'local', to: 'shop' }], sources: ['shop', 'constructor'] })
ok(unmapped.ok && unmapped.renamed?.length === 1 && (unmapped.moved?.length ?? 0) === 0, '无映射改名仍报告改名（密钥风险）但不算迁移')
const reread = new SourceFormatStore(join(dir, 'formats.json'), (id) => id === 'shop' || id === 'local' || id === 'constructor')
ok(reread.get('constructor')?.typeLiteral === 'custom.event', '重新加载后保留名映射仍在')
ok(reread.set('shop', { typeLiteral: 'fixed.event' }).ok && reread.get('shop')?.typeLiteral === 'fixed.event', '重新加载后仍可写')
const corruptPath = join(dir, 'corrupt.json')
writeFileSync(corruptPath, '{bad')
const corruptStore = new SourceFormatStore(corruptPath, () => true)
ok(corruptStore.get('shop') === undefined, '损坏文件按没有映射处理')
ok(readdirSync(dir).some((name) => name.startsWith('corrupt.json.corrupt-')), '损坏文件保留备份而不是静默覆盖')
ok(corruptStore.set('shop', { typePath: 'event.type' }).ok && corruptStore.get('shop')?.typePath === 'event.type', '备份后可重新保存')
const discovery = join(dir, 'super-ingress.json')
const calls: { source: string; type: string; subject: string; id?: string }[] = []
let failNext = false
const deps = {
  validSourceId: (id: string) => id === 'shop' || id === 'local',
  mapping: (source: string) => source === 'shop' ? { typePath: 'event.type', subjectPath: 'event.id', idPath: 'event.event_id' } : undefined,
  verify: (_source: string, key: string) => key === 'secret-key' ? { ok: true } : { ok: false, error: '来源密钥不正确' },
  relay: async (source: string, type: string, subject: string, id?: string): Promise<IngressRelayResult> => {
    calls.push({ source, type, subject, id })
    if (failNext) { failNext = false; return { ok: false, error: '中台未接受事件（HTTP 500）' } }
    return { ok: true, simulated: true, lines: ['模拟发送，未连接中台、未启动 Agent。'] }
  }
}
const server = new SuperIngressServer({ ...deps, discoveryFile: discovery, port: 0 })

try {
  const started = await server.start()
  ok(started.ok && started.running && !!started.base, '入站口启动并给出回环地址', started.base)
  ok(started.base?.startsWith('http://127.0.0.1:') === true, '只监听 127.0.0.1')
  ok(existsSync(discovery), '写出发现文件')
  const disc = JSON.parse(readFileSync(discovery, 'utf8')) as { pid: number; port: number; base: string }
  ok(disc.port === started.port && disc.base === started.base && disc.pid === process.pid, '发现文件记录实际端口')

  const post = (path: string, body: string, key?: string): Promise<Response> => fetch(`${started.base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body
  })

  const health = await fetch(`${started.base}/health`)
  ok(health.status === 200, '健康检查')

  const mapped = await post('/ingest/shop', JSON.stringify({ event: { type: 'order.paid', id: '#1287', event_id: 'evt-1001' } }), 'secret-key')
  const ack = await mapped.json() as Record<string, unknown>
  ok(mapped.status === 200 && ack.ok === true && ack.mode === 'mapped' && ack.type === 'order.paid' && ack.subject === '#1287', '映射原始 JSON 后转发', JSON.stringify(ack))
  ok(calls.length === 1 && calls[0].source === 'shop' && calls[0].type === 'order.paid' && calls[0].subject === '#1287' && calls[0].id === 'evt-1001', '转发参数含来源事件 id（重试可去重）')

  const bom = await post('/ingest/shop', '\uFEFF' + JSON.stringify({ event: { type: 'order.paid', id: '#1288', event_id: 'evt-1002' } }), 'secret-key')
  ok(bom.status === 200, '容忍带 BOM 的 UTF-8 报文', `HTTP ${bom.status}`)

  const wrong = await post('/ingest/shop', '{}', 'wrong')
  ok(wrong.status === 401, '错误密钥拒绝', `HTTP ${wrong.status}`)
  const missing = await post('/ingest/shop', '{}')
  ok(missing.status === 401, '缺少密钥拒绝', `HTTP ${missing.status}`)
  const unknown = await post('/ingest/nope', '{}', 'secret-key')
  ok(unknown.status === 404, '未知来源拒绝', `HTTP ${unknown.status}`)
  const badJson = await post('/ingest/shop', '{bad', 'secret-key')
  ok(badJson.status === 400 && /合法 JSON/.test(String((await badJson.json() as Record<string, unknown>).error)), '坏 JSON 给出人话错误')
  const badType = await post('/ingest/shop', JSON.stringify({ event: { type: 'Order Paid', id: '#1', event_id: 'evt-1003' } }), 'secret-key')
  ok(badType.status === 400, '映射出的非法事件类型拒绝', `HTTP ${badType.status}`)

  const direct = await post('/ingest/local', JSON.stringify({ type: 'folder.created', subject: 'D:/work', id: 'evt-direct' }), 'secret-key')
  const directAck = await direct.json() as Record<string, unknown>
  ok(direct.status === 200 && directAck.mode === 'direct' && directAck.type === 'folder.created', '无映射来源接受自带 type/subject/id')
  ok(calls.at(-1)?.id === 'evt-direct', '直收模式透传事件 id')
  const noType = await post('/ingest/local', JSON.stringify({ subject: 'x' }), 'secret-key')
  ok(noType.status === 400 && /自带 type/.test(String((await noType.json() as Record<string, unknown>).error)), '无映射且无 type 拒绝')

  failNext = true
  const upstream = await post('/ingest/shop', JSON.stringify({ event: { type: 'order.paid', id: '#2', event_id: 'evt-1004' } }), 'secret-key')
  ok(upstream.status === 502, '中台拒绝时返回 502', `HTTP ${upstream.status}`)

  const tooLarge = await post('/ingest/shop', JSON.stringify({ event: { type: 'order.paid', id: 'x'.repeat(513 * 1024) } }), 'secret-key')
  ok(tooLarge.status === 413, '超过 512 KiB 拒绝', `HTTP ${tooLarge.status}`)

  const method = await fetch(`${started.base}/ingest/shop`, { method: 'GET' })
  ok(method.status === 405, '非 POST 拒绝', `HTTP ${method.status}`)

  const logs = server.recent('shop')
  ok(logs.length >= 4, '入站记录可查', String(logs.length))
  ok(logs.every((r) => r.source === 'shop'), '按来源过滤记录')
  ok(!JSON.stringify(logs).includes('secret-key'), '记录不包含密钥')
  ok(logs.some((r) => r.mode === 'rejected'), '鉴权失败也进面板记录（mode=rejected）')
  ok(logs.some((r) => r.ok && r.type === 'order.paid'), '成功记录带归一化结果')
  ok(logs.some((r) => !r.ok && /HTTP 500/.test(r.error || '')), '失败记录带人话原因')
  ok(!JSON.stringify(logs).includes('x'.repeat(100)), '记录不落原始载荷')

  for (let i = 0; i < 12; i += 1) await post('/ingest/shop', '{}')
  const afterFlood = server.recent('shop')
  ok(afterFlood.filter((r) => r.mode === 'rejected').length <= 8, '未认证请求最多占用 8 条拒绝记录', String(afterFlood.filter((r) => r.mode === 'rejected').length))
  ok(afterFlood.some((r) => r.ok && r.type === 'order.paid'), '刷拒绝记录不会挤掉真实成功记录')

  // 环形记录已满时，未认证请求也不能驱逐真实记录。
  for (let i = 0; i < 40; i += 1) await post('/ingest/local', JSON.stringify({ type: 'folder.created', subject: 'x' }), 'secret-key')
  for (let i = 0; i < 8; i += 1) await post('/ingest/shop', '{}')
  const localLogs = server.recent('local')
  ok(localLogs.length === 20 && localLogs.every((r) => r.ok), '记录满时拒绝请求不会挤掉真实业务记录', String(localLogs.length))

  // 首选端口被占用时必须回退，而不是让入站口静默不可用。
  const blocker = createServer((_req, res) => res.end())
  blocker.listen(0, '127.0.0.1'); await once(blocker, 'listening')
  const blockedPort = (blocker.address() as { port: number }).port
  const fallbackDiscovery = join(dir, 'fallback.json')
  const fallback = new SuperIngressServer({ ...deps, discoveryFile: fallbackDiscovery, port: blockedPort })
  const fb = await fallback.start()
  ok(fb.ok && fb.running && fb.port !== blockedPort, '首选端口被占用时回退随机端口', `${blockedPort} → ${fb.port}`)
  fallback.stop()
  blocker.closeAllConnections(); await new Promise<void>((done) => blocker.close(() => done()))
  ok(!existsSync(fallbackDiscovery), '回退实例停止时清理自己的发现文件')

  server.stop()
  ok(!existsSync(discovery), '停止时删除自己的发现文件')
} finally {
  server.stop()
  rmSync(dir, { recursive: true, force: true })
}

if (failed) {
  console.error(`\n${failed} 项断言失败`)
  process.exitCode = 1
} else {
  console.log('\n✓ 通用事件入站口全部通过')
}
