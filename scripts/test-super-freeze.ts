// node --experimental-strip-types scripts/test-super-freeze.ts
// 不启动 Electron/CLI/HTTP 服务，不读真实 home。生产 provider 的 GET/POST 也由内存 transport 接管。
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AutoloopProvider } from '../src/main/autoloop-provider.ts'
import { SuperAgentStore, type SuperProvider } from '../src/main/super-agent.ts'
import { budgetConfig, freezeProvider, SuperFreezeEngine, withDemoPauses } from '../src/main/super/freeze.ts'
import { parseProfileInput } from '../src/renderer/src/logic/reviewGate.ts'
import type { SuperActionResult, SuperBudget, SuperProviderStatus, SuperRule, SuperSpend } from '../src/shared/protocol.ts'

const row = (name: string, reason: string | null = null): SuperRule => ({ name, provider: 'autoloop', agent: null, every: null, sourceType: null, next: null,
  paused: reason !== null, pauseReason: reason, pausedSince: null, skippedCount: 0, today: null })
const win = (costUsd: number | null, tokens: number | null = 0, missingCost = 0, missingTokens = 0) => ({ rounds: 2, costUsd, tokens, missingCost, missingTokens, cached: null })
const spend = (today = win(2), week = win(0)): SuperSpend => ({ today, week })
const budget: SuperBudget = { enabled: true, dailyCostUsd: 1 }
class Hub extends EventEmitter implements SuperProvider {
  readonly id = 'autoloop'; readonly label = 'fixture'
  rows = [row('a'), row('b'), row('manual', '出差暂停')]
  connection: SuperProviderStatus = { id: this.id, label: this.label, mode: 'http', keyConfigured: true, url: 'http://fixture.invalid', connected: true, live: false, detail: null, updatedAt: 1, hubDetected: true }
  calls: string[] = []; reject = new Map<string, string>(); simulated = false
  before?: (op: string) => Promise<void>; onRefresh?: () => void
  start() {} stop() {} status() { return this.connection }
  collect() { return { ...SuperAgentStore.emptyData(), rules: this.rows.map(r => ({ ...r })) } }
  async refresh() { this.onRefresh?.(); this.emit('change') }
  async ruleAction(name: string, action: 'pause' | 'resume' | 'run', opts?: { reason?: string }): Promise<SuperActionResult> {
    const op = action + ':' + name; this.calls.push(op); await this.before?.(op)
    if (this.reject.has(op)) return { ok: false, error: this.reject.get(op) }
    const r = this.rows.find(r => r.name === name); assert.ok(r)
    if (!this.simulated && action !== 'run') Object.assign(r, row(name, action === 'pause' ? opts!.reason! : null))
    this.emit('change'); return { ok: true }
  }
}
const initial = new Date(2026, 10, 24, 10).valueOf()
function setup(h = new Hub()) {
  let now = initial, enabled = true
  const events: boolean[] = [], deps = freezeProvider(() => h, () => enabled)
  const e = new SuperFreezeEngine({ ...deps, now: () => now, onChange: persist => events.push(persist) })
  return { h, e, deps, events, check: (s: SuperSpend | null = spend(), b: SuperBudget = budget) => e.check({ spend: s, budget: b, rules: [], work: [] }),
    time: (ms: number) => { now = ms }, enable: (v: boolean) => { enabled = v } }
}
function latch() { let open!: () => void; const wait = new Promise<void>(r => { open = r }); return { open, wait } }

// 暂停失败不冒充成功；记录的是实收回执，pending 从来不是 resume 的通行证。
{
  const { h, e, events } = setup(); h.reject.set('pause:b', 'HTTP 403 拒绝')
  const r = await e.freeze(undefined, 'manual'); assert.equal(r.ok, false); assert.match(r.error!, /1 条.*1 条.*b.*403/)
  assert.deepEqual(e.describe()?.rules, ['a']); assert.deepEqual(e.exportState().freeze?.pending, ['b']); assert.ok(events.includes(true))
  assert.deepEqual(h.calls, ['pause:a', 'pause:b']); assert.match(h.rows[0].pauseReason!, /^island-freeze:/)
  h.reject.clear(); await e.reconcile([]); assert.deepEqual(e.describe()?.rules, ['a', 'b']); assert.deepEqual(e.exportState().freeze?.pending, [])
  h.reject.set('resume:b', 'HTTP 503 不可用')
  const partial = await e.thaw(); assert.equal(partial.ok, false); assert.match(partial.error!, /1 条.*1 条.*b.*503/); assert.deepEqual(partial.resumed, ['a'])
  const saved = e.exportState(); assert.deepEqual(saved.freeze?.rules, ['b']); assert.equal(saved.freeze?.thawing, true)
  const restart = setup(h); restart.e.load(structuredClone(saved)); const previous = [...h.calls]
  await restart.e.reconcile([]); assert.deepEqual(h.calls, previous, '部分解冻后即使重启也不得再 pause')
  h.reject.clear(); assert.equal((await restart.e.thaw()).ok, true); assert.deepEqual(h.calls.slice(previous.length), ['resume:b'])
  assert.equal(restart.e.describe(), null); assert.equal(h.rows[2].pauseReason, '出差暂停')
}
console.log('通过：部分暂停、仅重试失败项、部分恢复跨重启、他人暂停不动')

// 用最新连接/标签校验：不按旧名字直接恢复；暂时不可见的规则保留到下次。
{
  const { e, h } = setup(), target = h.connection.url!
  e.load({ freeze: { frozen: true, source: 'manual', since: initial, rules: ['a', 'b', 'gone'] } }, target)
  h.rows = [row('a', 'island-freeze'), row('b', 'island-freeze'), row('other', 'island-freeze')]
  h.onRefresh = () => { h.rows[1] = row('b', '用户刚刚手动暂停') }
  h.connection.url = 'http://other.invalid'; assert.equal((await e.thaw()).ok, false); assert.deepEqual(h.calls, [])
  h.connection.url = target; const r = await e.thaw(); assert.match(r.error!, /gone/); assert.deepEqual(h.calls, ['resume:a'])
  assert.deepEqual(e.describe()?.rules, ['gone']); h.rows.push(row('gone')); assert.equal((await e.thaw()).ok, true)
  assert.deepEqual(h.calls, ['resume:a']); assert.equal(h.rows[2].pauseReason, 'island-freeze')
}
{
  const { e, h } = setup(); await e.freeze(undefined, 'manual')
  h.rows[0] = row('a', 'island-freeze:another-session'); h.rows[1] = row('b', '用户暂停')
  await e.reconcile([]); await e.thaw(); assert.deepEqual(h.calls, ['pause:a', 'pause:b'])
}
console.log('通过：迁移 M1 旧标记、在线核对、切换中台/同名异主/规则缺失')

// 排队顺序由门闩固定：对账中的 POST 必须落定，才能读取最新归属来 thaw。
{
  const { e, h, check } = setup(); const entered = latch(), release = latch()
  await check(); h.rows[0] = row('a') // 中台丢了本岛的 pause
  h.before = async op => { if (op === 'pause:a') { entered.open(); await release.wait } }
  const re = e.reconcile([]); await entered.wait
  const thaw = e.thaw(), late = check(); assert.equal(h.calls.includes('resume:a'), false)
  release.open(); await re; assert.equal((await thaw).ok, true); assert.equal((await late).tripped, false)
  assert.deepEqual(h.calls, ['pause:a', 'pause:b', 'pause:a', 'resume:a', 'resume:b']); assert.equal(e.describe(), null)
}
console.log('通过：阻塞中的 reconcile、人工 thaw、动作回显快照按序处理')

// Profile 导入的真阈值 + 生产 provider + 假 /v1/state 与规则 POST + 主进程读改写的完整链路。
{
  const profile = parseProfileInput(JSON.stringify({ version: 1, rules: { agents: {}, sources: {}, rules: [] }, side: { budget } }))
  assert.ok(profile.ok && profile.side?.budget); const b = budgetConfig(profile.side.budget)!
  const home = mkdtempSync(join(tmpdir(), 'island-freeze-fixture-')), url = 'http://in-memory.invalid'
  const lines = new Map<string, string | null>([['一号', null], ['二号', null], ['自己暂停的', '另有安排']]); const posts: string[] = []
  const p = new AutoloopProvider({ homeDir: home, spawnImpl: async () => assert.fail('不允许调用 CLI'), fetchImpl: async (u, init) => {
    const path = new URL(u); assert.equal(path.origin, url); assert.equal(init?.headers?.Authorization, 'Bearer fake-only')
    const out = (body: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) })
    if (path.pathname === '/v1/state') return out({ seq: 1, lines: [...lines].map(([name, reason]) => ({ name, paused: reason && { reason } })),
      spending: { today: { cost: 2, tokens: 50, rounds: 1, missingCost: 0, missingTokens: 0 }, week: { cost: 2 } } })
    const [, , , encoded, op] = path.pathname.split('/'), name = decodeURIComponent(encoded); assert.ok(lines.has(name)); assert.equal(init?.method, 'POST')
    posts.push(op + ':' + name); lines.set(name, op === 'pause' ? JSON.parse(init!.body!).reason : null); return out({ ok: true })
  } })
  try {
    // 手动 refresh；不启动定时器、目录监听、SSE 或别的真实后台设施。
    p.configure({ url, ownerKey: 'fake-only' }); await p.refresh()
    const deps = freezeProvider(() => p, () => true)
    const stale = { notes: ['刚编辑，尚未落盘'], superAgent: { verifyConfigs: { a: { enabled: false } }, trust: { a: 'suggest' },
      budget: { ...b, tripped: { at: 11, value: 70 } }, freeze: { frozen: true, rules: ['自己暂停的'] }, freezeAck: [{ value: 999 }] } }
    let disk: Record<string, unknown> = { old: true }, pending: Record<string, unknown> | null = stale, pushes = 0
    const engine = new SuperFreezeEngine({ ...deps, now: () => initial, onChange(persist) {
      if (persist) { disk = JSON.parse(JSON.stringify(engine.mergeState(pending ?? disk, b))); pending = null; pushes++ }
    } })
    const check = () => engine.check({ ...p.collect(), budget: b }); assert.equal((await check()).tripped, true)
    assert.ok(pushes > 0); assert.deepEqual(posts.toSorted(), ['pause:一号', 'pause:二号']); assert.deepEqual(disk.notes, stale.notes)
    const runtime = () => disk.superAgent as Parameters<SuperFreezeEngine['load']>[0] & { trust: unknown; verifyConfigs: unknown }
    assert.deepEqual(runtime().freeze!.rules.toSorted(), ['一号', '二号']); assert.equal(runtime().budget!.tripped!.value, 2)
    assert.deepEqual(runtime().trust, stale.superAgent.trust); assert.deepEqual(runtime().verifyConfigs, stale.superAgent.verifyConfigs)
    disk = engine.mergeState(stale, b); assert.equal(runtime().budget!.tripped!.value, 2); assert.deepEqual(runtime().freeze!.rules.toSorted(), ['一号', '二号'])
    lines.set('三号', null); await p.refresh(); await check(); assert.ok(posts.includes('pause:三号'), '熔断中新增的 Profile 规则也要保护')
    const reboot = new SuperFreezeEngine({ ...deps, now: () => initial }); reboot.load(runtime())
    lines.set('二号', '人工接手'); assert.equal((await reboot.thaw()).ok, true)
    assert.deepEqual(posts.filter(o => o.startsWith('resume:')), ['resume:一号', 'resume:三号'])
    disk = reboot.mergeState(stale, b); assert.equal(runtime().freeze, undefined); assert.equal(runtime().budget!.tripped, undefined)
    const restored = new SuperFreezeEngine({ ...deps, now: () => initial }); restored.load(runtime()); await p.refresh()
    assert.equal((await restored.check({ ...p.collect(), budget: b })).tripped, false, '陈旧 save-state 不能复活熔断；相同读数跨重启仍被确认')
    assert.deepEqual(stale.superAgent.freeze.rules, ['自己暂停的'], '合并不能反写调用方的对象')
  } finally { p.stop(); rmSync(home, { recursive: true, force: true }) }
}
console.log('通过：Profile → 生产 HTTP provider 假传输 → 自动暂停/主动保存 → 旧快照合并 → 重启解冻')

// 费用缺失时不以 COALESCE 后的费用总额硬判；两者都缺失要告警。无可写通道不能构造冻结记录。
{
  const { e, h, check, events } = setup()
  for (const s of [null, spend(win(null)), spend(win(8, 0, 1, 2)), spend(win(8, 0, 2, 3))]) {
    assert.equal((await check(s, { ...budget, dailyTokens: 100 })).tripped, false)
    assert.match(e.warningsList().find(w => w.id === 'budget-missing')!.text, /成本未上报/)
  }
  assert.deepEqual(h.calls, []); assert.ok(events.includes(false)); assert.ok(!events.includes(true))
  assert.equal((await check(spend(win(8, 120, 1, 0)), { ...budget, dailyTokens: 100 })).tripped, true)
  assert.equal(e.exportState().tripped?.kind, 'tokens')
  await e.thaw(); assert.equal((await check(spend(win(99, 121, 1, 1)), { ...budget, dailyTokens: 100 })).tripped, true,
    '费用不完整仍不得硬判；已上报的 tokens 下界本身过线不能漏保护')
  assert.equal(e.exportState().tripped?.kind, 'tokens'); assert.match(e.warningsList().find(w => w.id === 'budget-missing')!.text, /tokens未上报/)
}
{
  const { h, e, check, enable } = setup()
  h.connection.mode = 'cli'; h.connection.keyConfigured = false; assert.match((await e.freeze(undefined, 'manual')).error!, /密钥/)
  assert.equal((await check()).tripped, false); assert.match(e.warningsList()[0].text, /只读/)
  h.connection.mode = 'http'; h.connection.keyConfigured = true; h.connection.connected = false; h.connection.detail = '本人密钥被拒绝（401）'
  assert.match((await e.freeze(undefined, 'manual')).error!, /401/); assert.equal((await check()).tripped, false)
  enable(false); assert.match((await e.freeze(undefined, 'manual')).error!, /未启用/); assert.deepEqual(h.calls, [])
  enable(true); h.connection.connected = true; for (const name of ['a', 'b']) h.reject.set('pause:' + name, '请求失败：断线')
  assert.equal((await check()).tripped, false); assert.equal(e.describe(), null); assert.equal(e.exportState().tripped, null)
  assert.match(e.warningsList().find(w => w.id === 'freeze-action')!.text, /0 条.*2 条.*断线/)
  h.reject.delete('pause:a'); assert.equal((await check()).tripped, true); assert.deepEqual(e.exportState().tripped?.rules, ['a'])
  h.connection.connected = false; h.connection.detail = '连接中断'; assert.match((await e.thaw()).error!, /连接中断/); assert.deepEqual(e.describe()?.rules, ['a'])
  assert.ok(!h.calls.some(c => c.startsWith('resume:'))); h.connection.connected = true; assert.equal((await e.thaw()).ok, true)
}
console.log('通过：费用/tokens missing、只读、401、断线、零成功不报熔断、剩余可重试')

{
  const { e, h, check, time } = setup(); const b = { ...budget, weekTokens: 100 }; const s = spend(win(2), win(0, 110))
  const repeated = await Promise.all(Array.from({ length: 20 }, () => check(s, b)))
  assert.ok(repeated.some(r => r.tripped)); assert.deepEqual(h.calls, ['pause:a', 'pause:b']); await e.thaw()
  for (let i = 0; i < 3; i++) assert.equal((await check(s, b)).tripped, false, '同一帧多项超限只确认一次')
  assert.equal((await check(spend(win(2), win(0, 111)), b)).tripped, true, '周用量增加应重新熔断')
  assert.equal(e.exportState().tripped?.window, 'week'); await e.thaw()
  assert.equal((await check(s, { ...b, dailyCostUsd: 0.5 })).tripped, true, '新阈值不是旧确认'); await e.thaw()
  time(initial + 86_400_000); assert.equal((await check(s, { ...b, dailyCostUsd: 0.5 })).tripped, true, '新一天同一费用可熔断')
}
{
  const { e, check, time } = setup(); const b = { enabled: true, weekCostUsd: 1 }, s = spend(win(0), win(3))
  assert.equal((await check(s, b)).tripped, true); await e.thaw(); time(initial + 86_400_000); assert.equal((await check(s, b)).tripped, false)
  time(initial + 7 * 86_400_000); assert.equal((await check(s, b)).tripped, true, '滚动七日不是跨周一或跨午夜清零')
}
console.log('通过：确认过的读数不重熔断；用量增长、阈值变化、新日/新七日窗口重新武装')

{
  const h = new Hub(); h.simulated = true; const store = new SuperAgentStore(); store.register(withDemoPauses(h))
  const e = new SuperFreezeEngine(freezeProvider(() => store.find('autoloop'), () => true)); await e.freeze(undefined, 'manual')
  assert.ok(store.snapshot().rules.every(r => r.paused)); await e.reconcile([]); await e.thaw()
  assert.deepEqual(h.calls, ['pause:a', 'pause:b', 'resume:a', 'resume:b']); assert.deepEqual(store.snapshot().rules.filter(r => r.paused).map(r => r.name), ['manual'])
}
console.log('通过：注册的 demo provider 模拟动作与快照一致，不回落真实中台')

// 岛侧本地事实信号通道：飞书空 answerers 类横幅——文本未变不重复推，文本变化/解除重新推，TTL 过期自清。
{
  const { e, events, time } = setup()
  e.signal('feishu-answerers', '飞书通道「飞书」未配 answerers')
  assert.equal(events.length, 1)
  e.signal('feishu-answerers', '飞书通道「飞书」未配 answerers')
  assert.equal(events.length, 1, '文本未变化不重复推')
  e.signal('feishu-answerers', '飞书通道「飞书」未配 answerers，拍板前请补名单')
  assert.equal(events.length, 2, '文本变化重新推送')
  e.signal('feishu-answerers', '')
  assert.equal(events.length, 3, '解除推送撤横幅')
  assert.ok(!e.warningsList().some(w => w.id === 'feishu-answerers'))
  e.signal('feishu-answerers', '再亮一次')
  time(initial + 11 * 60_000)
  assert.ok(!e.warningsList().some(w => w.id === 'feishu-answerers'), 'TTL 过期自清')
}
console.log('通过：本地事实信号通道（去重/解除/TTL）。')
