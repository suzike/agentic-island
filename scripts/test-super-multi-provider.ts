// WP-10 多提供方装配离线验证：planProviders 纯逻辑 + 自定义 id 的 AutoloopProvider 端到端 + store 注销。
// 覆盖：
// 1. slugifyProviderId / planProviders：数组是**额外**实例（不影响单值字段驱动的本机 autoloop）、
//    id 冲突跳过、空 url 跳过、id 去重保留首个、上限 8、pollMs 钳制、label/key 缺省。
// 2. AutoloopProvider 自定义 id/label（WP-10 最小支持）：status 身份一致；假中台（fetchImpl 路由
//    GET /v1/state 与 POST 动作）→ 拉取/拍板/结案/规则暂停全走对应实例；spawnImpl 恒拒（远程实例
//    不做本机 CLI 兜底）。homeDir 指向临时目录，绝不读本机 ~/.agent-autoloop。
// 3. SuperAgentStore.register/unregister：聚合、change 事件、注销后快照不再含该实例、幂等。
// 测试不碰网络与本机 autoloop 安装。

import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AutoloopProvider, type SuperFetch } from '../src/main/autoloop-provider.ts'
import { SuperAgentStore, type SuperProvider, type SuperProviderData } from '../src/main/super-agent.ts'
import { MAX_EXTRA_PROVIDERS, planProviders, slugifyProviderId } from '../src/shared/super-provider-plan.ts'
import type { SuperProviderStatus } from '../src/shared/protocol.ts'

let failed = 0
const ok = (cond: boolean, label: string): void => {
  if (cond) console.log(`  ✓ ${label}`)
  else { console.error(`  ❌ ${label}`); failed++ }
}

type ProviderEntries = NonNullable<Parameters<typeof planProviders>[0]>

// ---- 假提供方（store 聚合/注销语义用；strip 模式不用参数属性） ----
class FakeProvider extends EventEmitter implements SuperProvider {
  readonly id: string
  readonly label: string
  private data: SuperProviderData
  constructor(id: string, label: string, data: SuperProviderData) {
    super()
    this.id = id
    this.label = label
    this.data = data
  }
  status(): SuperProviderStatus {
    return { id: this.id, label: this.label, connected: true, live: false, hubDetected: false, mode: 'http', url: 'http://fake', detail: null, keyConfigured: true, updatedAt: Date.now() }
  }
  collect(): SuperProviderData { return this.data }
  start(): void { /* 空 */ }
  stop(): void { /* 空 */ }
  async refresh(): Promise<void> { /* 空 */ }
}

const fakeData = (id: string): SuperProviderData => ({
  ...SuperAgentStore.emptyData(),
  decisions: [{ id: `${id}:7`, provider: id, cardId: 7, kind: 'ask', state: 'open', title: `来自 ${id}`, text: '', options: ['a'], recommend: 0, createdAt: Date.now() - 60000, decidedAt: null, closedAt: null }]
})

// ---- 最小 /v1/state 夹具（normalizeAutoloopState 防御式取值，缺的字段按空处理） ----
const hubState = (): Record<string, unknown> => ({
  seq: 9,
  now: '2026-11-28T12:00:00.000+08:00',
  totals: { running: 0, queued: 0, retrying: 0, unknown: 0, done: 1, doneToday: 1, nothing: 0, attention: 1, usage: { input: 100, output: 50, cost: 0.01 } },
  cards: [
    { id: 3, version: 1, kind: 'ask', state: 'open', title: '要继续吗', text: '巡检发现异常', options: ['继续', '停'], recommend: 0, rule: '巡检', lane: '', about: null, createdAt: '2026-11-28T11:00:00.000+08:00', decidedAt: null, closedAt: null }
  ],
  runs: [],
  lines: [{ id: '巡检', name: '巡检', agent: 'claude', source: 'schedule', every: '每天 09:00', next: '2026-11-29T09:00:00.000+08:00', paused: null }]
})

/** 假中台 fetchImpl：GET → state 夹具；POST 动作在 fetch 层记录（post() 成功时不读 text） */
function fakeHub(): { fetch: SuperFetch; posts: string[] } {
  const posts: string[] = []
  const fetch: SuperFetch = async (url, init) => {
    const u = String(url)
    const isPost = init?.method === 'POST'
    if (isPost) posts.push(u)
    return { ok: true, status: 200, text: async () => JSON.stringify(isPost ? { ok: true } : hubState()) }
  }
  return { fetch, posts }
}

async function run(): Promise<void> {
  // ===== 1. slugifyProviderId =====
  console.log('[1] slugifyProviderId')
  {
    ok(slugifyProviderId('My Hub-01!!') === 'my-hub-01', '空格/标点折叠、小写化')
    ok(slugifyProviderId('  --a__b--  ') === 'a__b', '首尾连字符裁掉、下划线保留')
    ok(slugifyProviderId('办公室Hub 01') === 'hub-01', '中文折叠成 -，字母数字保留')
    ok(slugifyProviderId('！！！') === '' && slugifyProviderId('办公室 主机!') === '', '无字母数字 → 空串（该 id 会被跳过）')
    ok(slugifyProviderId('x'.repeat(100)).length === 40, '截断到 40 字符')
  }

  // ===== 2. planProviders：过滤 / 冲突 / 去重 / 上限 =====
  console.log('[2] planProviders（装配计划）')
  {
    ok(planProviders(undefined).items.length === 0 && planProviders(null).items.length === 0 && planProviders([]).items.length === 0, '空/缺省 → 空计划')
    ok(planProviders([42] as unknown as ProviderEntries).items.length === 0, '非对象元素不炸、被跳过')

    const r1 = planProviders([{ id: 'office', label: '办公室主机', url: ' http://192.168.1.20:37890 ', key: 'k1', pollMs: 3 }])
    ok(r1.items.length === 1 && r1.skipped.length === 0, '合法项通过')
    ok(r1.items[0].url === 'http://192.168.1.20:37890', 'url 去首尾空白')
    ok(r1.items[0].pollMs === 5, 'pollMs 3 → 钳到下限 5')

    const r2 = planProviders([{ id: 'a', url: 'http://a', key: '', pollMs: 999 }, { id: '', label: '', url: '', key: '', pollMs: 0 }])
    ok(r2.items[0].pollMs === 120, 'pollMs 999 → 钳到上限 120')
    ok(r2.items.length === 1 && r2.skipped.length === 1 && r2.skipped[0].reason.includes('id 无效'), '全空项 → id 无效跳过')

    const r3 = planProviders([{ id: 'autoloop', label: '冒牌本机', url: 'http://x', key: '', pollMs: 15 }, { id: 'dup', url: 'http://d1', key: '', pollMs: 15 }, { id: 'dup', url: 'http://d2', key: '', pollMs: 15 }, { id: 'nourl', url: '  ', key: '', pollMs: 15 }])
    ok(r3.items.length === 1 && r3.items[0].id === 'dup' && r3.items[0].url === 'http://d1', '同 id 保留首个')
    ok(r3.skipped.some((s) => s.id === 'autoloop' && s.reason.includes('冲突')), '与本机 autoloop 同 id → 跳过')
    ok(r3.skipped.some((s) => s.id === 'nourl' && s.reason.includes('url 为空')), 'url 为空 → 跳过')
    ok(r3.skipped.some((s) => s.id === 'dup' && s.reason.includes('重复')), '重复项 → 跳过')

    // id 缺省：从 label/url 推导（兜住手改配置文件的人）
    const r4 = planProviders([{ id: '', label: 'Office Hub', url: 'http://office:1', key: '', pollMs: 15 }])
    ok(r4.items.length === 1 && r4.items[0].id === 'office-hub', 'id 缺省 → 从 label 自动 slug')

    // 上限：只有有效项计入名额（空 url 项跳过且不占位）
    const many = Array.from({ length: MAX_EXTRA_PROVIDERS + 1 }, (_, i) => ({ id: `p${i}`, url: `http://h${i}`, key: '', pollMs: 15 }))
    const r5 = planProviders(many)
    ok(r5.items.length === MAX_EXTRA_PROVIDERS, `上限 ${MAX_EXTRA_PROVIDERS} 个（得到 ${r5.items.length}）`)
    ok(r5.skipped.length === 1 && r5.skipped[0].id === 'p8' && r5.skipped[0].reason.includes('上限'), '超限项如实记 skipped')

    const mixed: ProviderEntries = [
      ...Array.from({ length: 7 }, (_, i) => ({ id: `q${i}`, url: `http://q${i}`, key: '', pollMs: 15 })),
      { id: 'e1', url: '', key: '', pollMs: 15 }, { id: 'e2', url: '', key: '', pollMs: 15 },
      { id: 'q7', url: 'http://q7', key: '', pollMs: 15 }
    ]
    const r6 = planProviders(mixed)
    ok(r6.items.length === 8 && r6.items[7].id === 'q7' && r6.skipped.length === 2, '无效项不占上限名额（第 10 项入列 = 第 8 个有效项）')
  }

  // ===== 3. AutoloopProvider 自定义 id/label：身份 + 端到端动作 =====
  console.log('[3] AutoloopProvider 自定义 id（假中台端到端）')
  {
    const home = join(tmpdir(), `aii-wp10-${process.pid}`, 'remote-home') // 故意不存在：装配用的隔离目录从不创建
    const hub = fakeHub()
    let cliCalls = 0
    const p = new AutoloopProvider({
      id: 'office', label: '办公室主机', homeDir: home, fetchImpl: hub.fetch,
      spawnImpl: async () => { cliCalls++; return { code: -1, stdout: '', stderr: '不应走 CLI' } }
    })
    const st0 = p.status()
    ok(st0.id === 'office' && st0.label === '办公室主机', '构造参数决定 id/label')
    ok(st0.hubDetected === false, '隔离 homeDir 不误报本机中台')

    p.configure({ enabled: true, url: 'http://office.example:37890', ownerKey: 'k1', pollMs: 5 })
    await p.pollOnce()
    const st = p.status()
    ok(st.connected === true && st.mode === 'http' && st.url === 'http://office.example:37890', 'HTTP 直连假中台成功')
    const col = p.collect()
    const caps = p.status().capabilities
    ok(caps?.answer === true && caps.historyPage === true && caps.why === true && caps.ruleAction === true, '能力声明：远程可拍板/规则动作/why/历史')
    ok(caps?.verify === false && caps.freeze === false && caps.budget === false, '能力声明：本机验证/冻结/预算不冒充远程能力')
    ok(col.decisions.length === 1 && col.decisions[0].rule === '巡检', '归一化数据进入该实例')
    ok(col.decisions[0].provider === 'office' && col.decisions[0].id === 'office:3', '卡片 provider/ID 使用实例 id（防动作误路由到本机）')
    ok(col.rules.length === 1 && col.rules[0].provider === 'office', '规则行 provider = 实例 id')
    ok(cliCalls === 0, '配了密钥的远程实例不碰本机 CLI')

    const ans = await p.answer(3, 0)
    ok(ans.ok && hub.posts.some((u) => u.endsWith('/v1/cards/3/answer')), '拍板直达该实例（POST /v1/cards/3/answer）')
    const res = await p.resolve(3, '已在岛上处理')
    ok(res.ok && hub.posts.some((u) => u.endsWith('/v1/cards/3/resolve')), '结案直达该实例')
    const act = await p.ruleAction('巡检', 'pause', { reason: '看一下' })
    ok(act.ok && hub.posts.some((u) => u.endsWith(encodeURI('/v1/rules/巡检/pause'))), '规则暂停直达该实例（路径编码）')

    // 同一中台数据装配两个实例：native id 相同也不能串号（动作按集合里的 id 分发）
    const p2 = new AutoloopProvider({
      id: 'lab', label: '实验室主机', homeDir: home, fetchImpl: hub.fetch,
      spawnImpl: async () => ({ code: -1, stdout: '', stderr: '不应走 CLI' })
    })
    p2.configure({ enabled: true, url: 'http://lab.example:37890', ownerKey: 'k1', pollMs: 5 })
    await p2.pollOnce()
    const c1 = p.collect().decisions[0], c2 = p2.collect().decisions[0]
    ok(c1.id === 'office:3' && c2.id === 'lab:3' && c1.provider !== c2.provider, '两个实例同 native id 不串号（卡片 id 带 provider）')
    p2.stop()
    p.stop()

    // ===== 4. SuperAgentStore：聚合 + 注销 =====
    console.log('[4] SuperAgentStore register/unregister')
    {
      const store = new SuperAgentStore()
      const local = new FakeProvider('autoloop', 'Agent Autoloop', fakeData('autoloop'))
      const remote = new FakeProvider('office', '办公室主机', fakeData('office'))
      store.register(local)
      store.register(remote)
      let changes = 0
      store.on('change', () => { changes++ })
      let snap = store.snapshot()
      ok(snap.providers.map((x) => x.id).join(',') === 'autoloop,office', '快照含本机 + 额外实例')
      ok(snap.decisions.length === 2, '卡片跨实例聚合')
      ok(store.find('office') !== undefined, '按 id 查找到额外实例（动作分发的路径）')

      store.unregister('office')
      snap = store.snapshot()
      ok(snap.providers.length === 1 && snap.providers[0].id === 'autoloop', '注销后快照只剩本机实例')
      ok(snap.decisions.length === 1 && snap.decisions[0].provider === 'autoloop', '卡片只剩本机的')
      ok(changes === 1, '注销触发一次 change（快照推送联动）')
      ok(store.find('office') === undefined, 'find 不再命中')

      store.unregister('office') // 幂等
      store.unregister('never-existed')
      ok(store.snapshot().providers.length === 1, '重复/未知 id 注销是空操作')

      // spend 多实例合并：轮数/缺失相加，token/cost 只合并已上报（null 不折 0）
      const storeSpend = new SuperAgentStore()
      const spendA = { today: { rounds: 2, tokens: 100, cached: 0, costUsd: 0.1, missingTokens: 0, missingCost: 0 }, week: { rounds: 5, tokens: 300, cached: 0, costUsd: 0.3, missingTokens: 1, missingCost: 0 } }
      const spendB = { today: { rounds: 1, tokens: null, cached: null, costUsd: null, missingTokens: 1, missingCost: 1 }, week: { rounds: 2, tokens: 50, cached: 0, costUsd: 0.2, missingTokens: 0, missingCost: 0 } }
      storeSpend.register(new FakeProvider('autoloop', 'A', { ...SuperAgentStore.emptyData(), spend: spendA }))
      storeSpend.register(new FakeProvider('office', 'B', { ...SuperAgentStore.emptyData(), spend: spendB }))
      const sp = storeSpend.snapshot().spend!
      ok(sp.today.rounds === 3 && sp.today.tokens === 100 && sp.today.missingTokens === 1, 'spend 今日：轮数相加、缺失单列（null 不当 0 参与判断）')
      ok(sp.week.tokens === 350 && sp.week.costUsd === 0.5 && sp.week.missingCost === 0, 'spend 周窗口合并已上报口径')

      const remote2 = new FakeProvider('office', '办公室主机 v2', fakeData('office'))
      store.register(remote2)
      store.register(remote2) // 同 id 重复注册被忽略
      ok(store.snapshot().providers.length === 2, '重新注册回到两位；同 id 重复注册不叠加')
      store.unregister('autoloop')
      ok(store.snapshot().providers.length === 1 && store.snapshot().providers[0].id === 'office', '本机实例同样可注销（对称性）')
    }
  }

  console.log(failed === 0 ? '\n全部断言通过。' : `\n${failed} 条断言失败。`)
  if (failed > 0) process.exit(1)
}

run().catch((e) => { console.error(e); process.exit(1) })
