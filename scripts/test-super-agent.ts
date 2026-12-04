// Super-Agent（循环分区）离线验证：归一化纯函数 + 假中台端到端。
// 覆盖：
// 1. normalizeAutoloopState：文档形状的 /v1/state → 归一化模型（卡片排序/轮次映射/规则暂停/
//    用量诚实显示/部件在线），外加"未知字段忽略 + 畸形输入不抛错"（协议承诺新增字段不算破坏）。
// 2. AutoloopProvider + SuperAgentStore 端到端：真实 node:http 假中台（校验 Bearer、记录动作）→
//    http 直连拉取 → 拍板/停止/规则动作/why 全链路；离线不崩；CLI 只读兜底。
// 测试不碰真实 ~/.agent-autoloop（homeDir 指向临时目录）。

import { execFile } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { appendFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeAutoloopState, normalizeAutoloopWhy, AutoloopProvider } from '../src/main/autoloop-provider.ts'
import { AutoloopRulesStore, parseRulesText } from '../src/main/autoloop-config.ts'
import { SuperAgentStore } from '../src/main/super-agent.ts'
import { SuperVerifyGate } from '../src/main/super/verify-gate.ts'
import { captureBaseline, diffSinceBaseline } from '../src/main/git-baseline.ts'
import { SuperFreezeEngine } from '../src/main/super/freeze.ts'
import { buildDecisionQueue, queueBacklogHint } from '../src/renderer/src/logic/decisionQueue.ts'

let failed = 0
const ok = (cond: boolean, label: string): void => {
  if (cond) console.log(`  ✓ ${label}`)
  else { console.error(`  ❌ ${label}`); failed++ }
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

// ---- 文档形状的 /v1/state 夹具（含未知字段 junk，验证"忽略未知"） ----
const fixture = (): Record<string, unknown> => ({
  seq: 1207,
  now: '2026-11-14T12:00:00.000+08:00',
  timezone: 'Asia/Shanghai',
  // 实现里的 tally 结构：doneToday 派生不出来（历史只保留 14 条），必须来自 totals
  totals: { running: 1, queued: 1, retrying: 1, unknown: 1, done: 6, doneToday: 3, nothing: 2, attention: 2, usage: { input: 64000, output: 12000, cost: 0.18 } },
  junkTopLevel: { ignore: 'me' },
  cards: [
    { id: 9, version: 1, ref: null, kind: 'ask', state: 'open', title: '怎么发货？', text: '两种方式今天都能发出。', options: ['快递', '自提'], recommend: 0, choice: null, answer: null, by: null, result: null, link: null, rule: '订单', lane: '#9', about: '发货后核对物流单', createdAt: '2026-11-14T11:30:00.000+08:00', decidedAt: null, closedAt: null, junkCard: 1 },
    { id: 8, version: 1, ref: null, kind: 'notice', state: 'open', title: '早报已生成', text: 'briefs/2026-11-14.md 已写入。', options: ['已处理'], recommend: null, rule: '早报', lane: '', about: null, createdAt: '2026-11-14T08:05:00.000+08:00', decidedAt: null, closedAt: null },
    { id: 55, version: 2, ref: null, kind: 'ask', state: 'open', title: '巡检：要重启网关吗？', text: '错误率 2.3%', options: ['重启', '观察'], recommend: 1, rule: '网站巡检', lane: 'prod', about: null, createdAt: '2026-11-14T11:20:00.000+08:00' },
    { id: 7, version: 3, ref: 'om_1', kind: 'ask', state: 'decided', title: '已答过的不应出现', text: '', options: ['a'], rule: '订单', createdAt: '2026-11-13T10:00:00.000+08:00' }
  ],
  recentCards: [],
  agents: [
    { id: 'claude', name: 'Claude Code', use: 'claude', worker: 'w1', seenAt: '2026-11-14T11:59:30.000+08:00', online: true },
    { id: 'hermes', name: 'Hermes', use: 'command', worker: 'w2', seenAt: null, online: false }
  ],
  channels: [
    { id: 'desktop', name: '桌面通知', seenAt: '2026-11-14T11:59:50.000+08:00', online: true },
    { id: 'feishu', name: '飞书', seenAt: '2026-11-14T11:59:40.000+08:00', online: true, lastFailure: { card: 55, tries: 3, error: 'send timeout', givenUp: false } }
  ],
  sources: [{ id: 'github', name: 'GitHub', events: 128 }],
  lines: [
    { id: '早报', name: '早报', group: '早报', agent: 'claude', source: 'schedule', types: [], every: '每天 08:00', next: '2026-11-15T08:00:00.000+08:00', paused: null, skippedAt: null },
    { id: '订单', name: '订单', group: '订单', agent: 'hermes', source: 'shop', types: ['order.*'], every: null, next: null, paused: null, skippedAt: null },
    { id: '处理意见', name: '处理意见', group: '处理意见', agent: 'claude', source: 'github', types: ['issues.opened'], every: null, next: null, paused: { by: 'owner', reason: '下游在修', since: '2026-11-13T09:00:00.000+08:00', until: null, skipped: { count: 3, events: [] } }, skippedAt: null }
  ],
  pauses: [{ name: '处理意见', by: 'owner', reason: '下游在修', since: '2026-11-13T09:00:00.000+08:00', until: null, skipped: { count: 3, events: [] } }],
  skipped: [
    { id: 412, source: 'github', type: 'issues.opened', subject: '#231', summary: '登录页白屏', paused: '["处理意见"]', receivedAt: '2026-11-14T09:00:00.000+08:00' },
    { id: 411, source: 'github', type: 'issues.opened', subject: '#230', summary: '导出缺 BOM', paused: '["处理意见"]', receivedAt: '2026-11-14T08:30:00.000+08:00' }
  ],
  elsewhere: [{ id: '周报', name: '周报', source: 'shop', agent: 'claude', cron: '0 18 * * 0', every: '每周日 18:00', next: '2026-11-16T18:00:00.000+08:00', where: 'Claude 应用的定时任务' }],
  runs: [
    { id: 41, rule: '订单', agent: 'hermes', state: 'claimed', attempts: 0, createdAt: '2026-11-14T11:55:00.000+08:00', claimedAt: '2026-11-14T11:56:00.000+08:00', finishedAt: null, notBefore: null, summary: '正在核对库存', error: '', link: 'claude://session/cc-41', session: 'cc-41', usage: null, stopping: false, manual: false },
    { id: 40, rule: '订单', agent: 'hermes', state: 'queued', attempts: 2, createdAt: '2026-11-14T11:40:00.000+08:00', claimedAt: null, finishedAt: null, notBefore: '2026-11-14T12:05:00.000+08:00', summary: '', error: '连接超时', link: '', session: null, usage: null, stopping: false, manual: false },
    { id: 213, rule: '网站巡检', agent: 'codex', state: 'unknown', attempts: 2, createdAt: '2026-11-14T11:00:00.000+08:00', claimedAt: '2026-11-14T11:01:00.000+08:00', finishedAt: null, notBefore: '2026-11-14T12:10:00.000+08:00', summary: '', error: '接单程序 5 分钟未报', link: '', session: 'codex-77', usage: null, stopping: true, manual: false },
    { id: 39, rule: '早报', agent: 'claude', state: 'done', attempts: 0, createdAt: '2026-11-14T08:00:00.000+08:00', claimedAt: '2026-11-14T08:00:01.000+08:00', finishedAt: '2026-11-14T08:05:10.000+08:00', notBefore: null, summary: '早报已写入 briefs/', error: '', link: 'https://claude.ai/chat/demo', session: 'cc-39', usage: { input: 9000, output: 3000, cached: 1000, cost: 0.03 }, stopping: false, manual: false },
    { id: 38, rule: '处理意见', agent: 'claude', state: 'cancelled', attempts: 0, createdAt: '2026-11-13T09:30:00.000+08:00', claimedAt: '2026-11-13T09:31:00.000+08:00', finishedAt: '2026-11-13T10:00:00.000+08:00', notBefore: null, summary: '本人停止', error: '', link: '', session: null, usage: null, stopping: false, manual: false },
    { id: 37, rule: '早报', agent: 'claude', state: 'nothing', attempts: 0, createdAt: '2026-11-13T08:00:00.000+08:00', claimedAt: null, finishedAt: '2026-11-13T08:02:00.000+08:00', notBefore: null, summary: '没事可做：无新笔记', error: '', link: '', session: null, usage: null, stopping: false, manual: false }
  ],
  nextBefore: 37,
  hasMore: true,
  unrouted: [],
  spending: {
    today: { rounds: 2, tokens: 20000, cached: 8000, cost: 0.05, missingTokens: 1, missingCost: 0 },
    week: { rounds: 12, tokens: 150000, cached: 40000, cost: 0.4, missingTokens: 3, missingCost: 2 }
  },
  timers: [{ rule: '网站巡检', lane: '', key: 'health', about: '查首页恢复', at: '2026-11-14T12:30:00.000+08:00' }]
})

async function run(): Promise<void> {
  // ===== 1. 归一化：文档形状 =====
  console.log('[1] normalizeAutoloopState（文档形状）')
  {
    const data = normalizeAutoloopState(fixture(), Date.parse('2026-11-14T12:00:00.000+08:00'))
    ok(data.decisions.length === 3, 'open 卡片恰好 3 张（decided 的被排除）')
    ok(data.decisions[0].kind === 'ask' && data.decisions[0].cardId === 55, 'ask 按年龄从老到新（11:20 的最先）')
    ok(data.decisions[1].kind === 'ask' && data.decisions[1].cardId === 9, '第二张 ask')
    ok(data.decisions[2].kind === 'notice' && data.decisions[2].cardId === 8, 'notice 排最后（可结案）')
    const card9 = data.decisions.find((d) => d.cardId === 9)!
    ok(card9.options.length === 2 && card9.recommend === 0, '选项与推荐下标透传')
    ok(card9.about === '发货后核对物流单', 'about（留给下一轮的说明）透传')
    ok(card9.createdAt === Date.parse('2026-11-14T11:30:00.000+08:00'), '卡片时间读实现键 createdAt（驼峰）')

    ok(data.work.length === 3, '进行中轮次 3 条')
    ok(data.work[0].runId === 213 && data.work[0].state === 'unknown', 'runId 降序（编号键是 id 不是 run）')
    const run41 = data.work.find((w) => w.runId === 41)!
    ok(run41.state === 'claimed' && run41.agent === 'Hermes', 'runs.agent 是 id，用 agents[] 映射成显示名')
    const run40 = data.work.find((w) => w.runId === 40)!
    ok(run40.attempts === 2 && run40.error === '连接超时', '重试次数与失败原因透传')
    ok(run41.link === 'claude://session/cc-41' && run41.session === 'cc-41', '进行中轮次的会话链接/编号透传')

    ok(data.history.length === 3 && data.history[0].runId === 39 && data.history[0].outcome === 'done', '历史 3 条、最新在前')
    ok(data.history[0].tokens === 12000 && data.history[0].costUsd === 0.03, 'tokens 来自 usage.input+output、cost 来自 usage.cost')
    ok(data.history[1].tokens === null, 'usage 为 null 的轮次 tokens 如实为 null（未上报）')
    ok(data.history[0].link === 'https://claude.ai/chat/demo', '历史轮次的会话链接透传')

    const rulePaused = data.rules.find((r) => r.name === '处理意见')
    ok(!!rulePaused && rulePaused.paused && rulePaused.skippedCount === 3 && rulePaused.pauseReason === '下游在修', '规则暂停状态 + 跳过计数（lines 内嵌 paused）')
    const ruleCron = data.rules.find((r) => r.name === '早报')
    ok(!!ruleCron && ruleCron.every === '每天 08:00' && ruleCron.next === Date.parse('2026-11-15T08:00:00.000+08:00'), '定时规则读 every/next（实现的键，非 when.cron）')
    ok(ruleCron?.agent === 'Claude Code', '规则的 agent id 映射成显示名')
    ok(data.rules.length === 3, '规则 3 条')
    ok(data.timers.length === 1 && data.timers[0].rule === '网站巡检', '未来复查 1 条')

    ok(data.spend !== null && data.spend.today.missingTokens === 1 && data.spend.week.missingCost === 2, '用量"未上报轮数"如实单列')
    ok(data.components.length === 5, '部件 5 个（2 agent + 2 channel + 1 source）')
    const feishu = data.components.find((c) => c.name === '飞书')
    ok(!!feishu && !!feishu.detail && feishu.detail.includes('投递失败'), '通道投递失败提示进入 detail')
    const github = data.components.find((c) => c.name === 'GitHub')
    ok(!!github && github.online === null && !!github.detail && github.detail.includes('128'), '事件源无心跳：online=null + 事件计数')

    // 场景：卡片投递失败（lastFailure 按 card id 落到具体卡片）
    const failing = data.decisions.find((d) => d.cardId === 55)
    ok(!!failing && failing.deliveryFailed?.tries === 3 && failing.deliveryFailed?.givenUp === false, '卡片投递失败按 id 匹配到具体卡片')
    ok(data.decisions.find((d) => d.cardId === 8)?.deliveryFailed === null, '其它卡片不带投递告警')
    // 场景：重试等待（notBefore）
    const retrying = data.work.find((w) => w.runId === 213)
    ok(!!retrying && retrying.notBefore !== null && retrying.attempts === 2, '排队/不确定轮次带下次重试时刻')
    // 场景：暂停期间被跳过的事件、别处定时任务
    ok(data.skipped.length === 2 && data.skipped[0].rules[0] === '处理意见', '被跳过事件按时间倒序、带规则归属')
    ok(data.elsewhere.length === 1 && data.elsewhere[0].name === '周报' && data.elsewhere[0].every === '每周日 18:00', 'elsewhere 定时任务透传（含人话频率与下次时刻）')
  }

  // ===== 2. 归一化：畸形输入不抛错（协议允许新增字段，岛端永不崩） =====
  console.log('[2] normalizeAutoloopState（畸形输入）')
  {
    const d1 = normalizeAutoloopState(null, Date.now())
    ok(d1.decisions.length === 0 && d1.work.length === 0, 'null 输入 → 空数据')
    const d2 = normalizeAutoloopState('junk', Date.now())
    ok(d2.rules.length === 0, '字符串输入 → 空数据')
    const d3 = normalizeAutoloopState({
      cards: [null, 42, { id: 'x' }, { id: 3, state: 'open', kind: 'ask' }],
      runs: [{ run: 'NaN' }, { run: 5 }],
      lines: [null, {}],
      spending: 'bad'
    }, Date.now())
    ok(d3.decisions.length === 1 && d3.decisions[0].cardId === 3 && d3.decisions[0].options.length === 0, '坏卡片被跳过、缺省字段取空值')
    ok(d3.spend === null, 'spending 畸形 → null（UI 显示为无数据而非 0）')
  }

  // ===== 3. why 归一化 =====
  console.log('[3] normalizeAutoloopWhy')
  {
    const lines = normalizeAutoloopWhy({
      facts: [
        { kind: 'received', at: '2026-11-14T11:00:00.000+08:00', summary: '来源 shop 发来 feedback.new' },
        { type: 'decided', note: '交给规则「处理意见」' },
        'junk-item'
      ]
    })
    ok(lines.length === 2 && lines[0].text.includes('received'), '事实行提取 kind+可读字段，垃圾行丢弃')
    ok(lines[1].at === null, '缺时间的行为 null（UI 显示 —）')
  }

  // ===== 4. 假中台端到端（http 直连 + 动作回传） =====
  console.log('[4] AutoloopProvider ↔ 假中台（HTTP 直连）')
  const hubAnswers: Array<{ path: string; body: Record<string, unknown> }> = []
  // SSE 联动观测：/v1/state 命中数、/v1/stream 连接数与 URL（验 after=seq 续读）、活跃流
  const sse = { stateHits: 0, streamHits: 0, streamUrls: [] as string[], sockets: [] as { write: (s: string) => void; destroy: () => void }[] }
  const hub = await new Promise<{ server: Server; port: number }>((resolve) => {
    const server = createServer((req, res) => {
      const send = (code: number, body: unknown): void => {
        res.writeHead(code, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(body))
      }
      const auth = req.headers.authorization || ''
      if (!req.url) return send(404, { error: 'no url' })
      if (req.method === 'GET' && req.url === '/v1/state') {
        if (auth !== 'Bearer k-test-owner') return send(401, { error: 'bad key' })
        sse.stateHits++
        return send(200, fixture())
      }
      if (req.method === 'GET' && req.url.startsWith('/v1/state?before=')) {
        if (auth !== 'Bearer k-test-owner') return send(401, { error: 'bad key' })
        return send(200, {
          cards: [], lines: [], sources: [], agents: [], channels: [], timers: [], skipped: [], elsewhere: [],
          runs: [
            { id: 12, rule: '早报', agent: 'claude', state: 'done', attempts: 0, finishedAt: '2026-11-12T08:03:00.000+08:00', summary: '更早的早报', error: '', session: null, usage: { input: 1000, output: 500, cost: 0.01 } },
            { id: 11, rule: '早报', agent: 'claude', state: 'done', attempts: 0, finishedAt: '2026-11-11T08:03:00.000+08:00', summary: '更早的早报 2', error: '', session: null, usage: null }
          ],
          nextBefore: null
        })
      }
      if (req.method === 'GET' && req.url.startsWith('/v1/stream')) {
        if (auth !== 'Bearer k-test-owner') return send(401, { error: 'bad key' })
        sse.streamHits++
        sse.streamUrls.push(req.url)
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
        res.write('id: 1\nevent: fact\ndata: {}\n\n')
        const sock = { write: (s: string) => res.write(s), destroy: () => res.destroy() }
        sse.sockets.push(sock)
        res.on('close', () => { const i = sse.sockets.indexOf(sock); if (i >= 0) sse.sockets.splice(i, 1) })
        return
      }
      if (req.method === 'GET' && req.url === '/v1/runs/41/why') {
        if (auth !== 'Bearer k-test-owner') return send(401, { error: 'bad key' })
        return send(200, { facts: [{ kind: 'claimed', at: '2026-11-14T11:59:00.000+08:00', summary: 'worker 领取' }] })
      }
      if (req.method === 'POST') {
        const chunks: Buffer[] = []
        req.on('data', (c) => chunks.push(c))
        req.on('end', () => {
          let body: Record<string, unknown> = {}
          try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch { /* */ }
          hubAnswers.push({ path: req.url as string, body })
          send(200, { ok: true })
        })
        return
      }
      send(404, { error: 'not found' })
    })
    server.listen(0, '127.0.0.1', () => resolve({ server, port: (server.address() as { port: number }).port }))
  })

  const tmpHome = mkdtempSync(join(tmpdir(), 'aiisland-super-'))
  const deadSpawn = async (): Promise<{ code: number; stdout: string; stderr: string }> => ({ code: 127, stdout: '', stderr: 'not installed' })
  const provider = new AutoloopProvider({
    fetchImpl: (url, init) => globalThis.fetch(url, init),
    spawnImpl: deadSpawn,
    homeDir: tmpHome
  })
  const store = new SuperAgentStore()
  let changes = 0
  store.on('change', () => { changes++ })
  store.register(provider)

  provider.configure({ enabled: true, url: `http://127.0.0.1:${hub.port}`, ownerKey: 'k-test-owner', pollMs: 60 })
  await provider.pollOnce()
  {
    const status = provider.status()
    ok(status.connected && status.mode === 'http', 'http 直连成功、mode=http')
    ok(status.keyConfigured, '已配置密钥（可拍板）')
    ok(status.capabilities?.answer === true && status.capabilities?.verify === true && status.capabilities?.freeze === true && status.capabilities?.budget === true, '本机声明拍板 + 验证/冻结/预算能力')
    const snap = store.snapshot()
    ok(snap.providers.length === 1 && snap.providers[0].id === 'autoloop', 'store 聚合 provider 状态')
    ok(snap.decisions.length === 3 && snap.work.length === 3, '归一化数据进入快照')
    ok(changes >= 1, 'change 事件已广播（渲染层推送链路）')
    ok(status.stale === false, '刚拉到数据不算陈旧')
    ;(provider as unknown as { updatedAt: number }).updatedAt = Date.now() - 200_000
    ok(provider.status().stale === true, '超过 3 个轮询周期 → stale=true（UI 显示数据延迟）')
    ;(provider as unknown as { updatedAt: number }).updatedAt = Date.now()
    // 事实流 cursor：状态 seq 持久化（重启后 from after 续读）
    const cursorFile = join(tmpHome, 'cursor.json')
    const pCursor = new AutoloopProvider({
      id: 'cursor-test', fetchImpl: (url, init) => globalThis.fetch(url, init), spawnImpl: deadSpawn,
      homeDir: tmpHome, cursorFile
    })
    pCursor.configure({ enabled: true, url: `http://127.0.0.1:${hub.port}`, ownerKey: 'k-test-owner', pollMs: 60 })
    await pCursor.pollOnce()
    await sleep(700) // cursor 写入节流 500ms
    const savedCursor = JSON.parse(readFileSync(cursorFile, 'utf8')) as { seq: number | null; streamSeq: number }
    ok(savedCursor.seq === 1207, '状态 seq 持久化到 cursor.json')
    // gap：事实流曾在线、当前离线且水位落后状态 seq
    ;(pCursor as unknown as { streamEverLive: boolean }).streamEverLive = true
    ;(pCursor as unknown as { streamLive: boolean }).streamLive = false
    ;(pCursor as unknown as { streamSeq: number }).streamSeq = 0
    ok(pCursor.status().gap === true, '水位落后 → gap=true（UI 显示事实流缺口）')
    ;(pCursor as unknown as { streamSeq: number }).streamSeq = 1207
    ok(pCursor.status().gap === false, '水位追平 → gap=false')
    pCursor.stop()
  }
  // 错误密钥路径
  {
    const bad = new AutoloopProvider({ fetchImpl: (url, init) => globalThis.fetch(url, init), spawnImpl: deadSpawn, homeDir: tmpHome })
    bad.configure({ enabled: true, url: `http://127.0.0.1:${hub.port}`, ownerKey: 'wrong', pollMs: 60 })
    await bad.pollOnce()
    const badStatus = bad.status()
    ok(badStatus.connected === false && (badStatus.detail || '').includes('密钥被拒绝'), '错误密钥 → 离线并说明密钥被拒')
    bad.stop()
  }
  // 动作链路：拍板 / 停止 / 规则运行 / why
  {
    const ans = await provider.answer(9, 1)
    ok(ans.ok, '回答卡片成功')
    const answerReq = hubAnswers.find((a) => a.path === '/v1/cards/9/answer')
    ok(!!answerReq && answerReq.body.choice === 1, '中台收到 POST /v1/cards/9/answer {choice:1}')
    const dup = await provider.answer(9, 1)
    ok(!dup.ok && (dup.error || '').includes('重复动作'), '2 秒内相同动作重复提交被拒绝（动作幂等护栏）')
    const free = await provider.answer(8, undefined, '用顺丰发货')
    ok(free.ok, '自由文本回答成功')
    const freeReq = hubAnswers.find((a) => a.path === '/v1/cards/8/answer')
    ok(!!freeReq && freeReq.body.text === '用顺丰发货', '自由文本经 JSON 体回传（不拼命令行）')
    const stop = await provider.stopRun(41)
    ok(stop.ok && hubAnswers.some((a) => a.path === '/v1/runs/41/cancel'), '停止轮次 → POST /v1/runs/41/cancel')
    const runAct = await provider.ruleAction('订单', 'run', { reason: '手动跑一轮' })
    ok(runAct.ok && hubAnswers.some((a) => a.path === `/v1/rules/${encodeURIComponent('订单')}/run`), '立即运行 → 规则名 URL 编码进路径')
    const pauseAct = await provider.ruleAction('处理意见', 'pause', { reason: '再缓缓' })
    ok(pauseAct.ok, '暂停规则成功')
    // 补跑：since 是那次暂停的起点（ISO 字符串原样进 JSON 体）
    const replay = await provider.ruleReplay('处理意见', '2026-11-14T09:00:00.000+08:00')
    const replayReq = hubAnswers.find((a) => a.path === `/v1/rules/${encodeURIComponent('处理意见')}/replay`)
    ok(replay.ok && !!replayReq && replayReq.body.since === '2026-11-14T09:00:00.000+08:00', '补跑 → POST /v1/rules/<名>/replay {since}')
    const replayEmpty = await provider.ruleReplay('处理意见', '')
    ok(!replayEmpty.ok && !!replayEmpty.error, '缺 since 时本地拒绝（不发请求）')
    // 历史分页：首页 nextBefore 来自 state → 加载更早一页 → 游标归 null（没有更早的了）
    const more = await provider.historyMore()
    ok(more.ok && (more.items?.length || 0) === 2 && more.nextBefore === null, '历史分页：更早一页 + nextBefore=null')
    const moreAgain = await provider.historyMore()
    ok(moreAgain.ok && (moreAgain.items?.length || 0) === 0, '没有更早的轮次时返回空、不再请求')
    const why = await provider.why(41)
    ok(why.ok && (why.lines?.length || 0) === 1 && why.lines![0].text.includes('claimed'), 'why 时间线返回归一化行')
  }
  provider.stop()

  // ===== 5. 离线中台：连不上不崩、状态如实 =====
  console.log('[5] 离线中台')
  {
    const off = new AutoloopProvider({ fetchImpl: (url, init) => globalThis.fetch(url, init), spawnImpl: deadSpawn, homeDir: tmpHome })
    off.configure({ enabled: true, url: 'http://127.0.0.1:9', ownerKey: 'k', pollMs: 60 })
    await off.pollOnce()
    ok(off.status().connected === false && !!off.status().detail, '连不上 → connected=false + 原因')
    off.stop()
  }

  // ===== 6. CLI 只读兜底（无密钥、本机装有 agent-autoloop） =====
  console.log('[6] CLI 只读兜底')
  {
    // 伪造本机安装痕迹：临时 home 写 config.json（同时验证自动发现）
    mkdirSync(tmpHome, { recursive: true })
    writeFileSync(join(tmpHome, 'config.json'), JSON.stringify({ url: `http://127.0.0.1:${hub.port}`, hub: { listen: `127.0.0.1:${hub.port}` }, owner: 'me' }))
    const canned = JSON.stringify(fixture())
    const cliProvider = new AutoloopProvider({
      fetchImpl: (url, init) => globalThis.fetch(url, init),
      spawnImpl: async (args) => {
        if (args[0] === '--version') return { code: 0, stdout: 'agent-autoloop v1.9.0\n', stderr: '' }
        if (args[0] === 'status' && args[1] === '--json') return { code: 0, stdout: `一些前缀输出\n${canned}\n`, stderr: '' }
        return { code: 1, stdout: '', stderr: 'unexpected args' }
      },
      homeDir: tmpHome
    })
    cliProvider.configure({ enabled: true, pollMs: 60 }) // 无 ownerKey → CLI 兜底
    await cliProvider.pollOnce()
    const st = cliProvider.status()
    ok(st.hubDetected, '本机安装痕迹被检测到（hubDetected）')
    ok(st.connected && st.mode === 'cli', 'CLI 兜底拉取成功、mode=cli')
    ok(st.keyConfigured === false, '未配密钥（只读）')
    ok(cliProvider.collect().decisions.length === 3, 'CLI 输出（含前缀噪音）解析出同样的数据')
    const act = await cliProvider.answer(9, 1)
    ok(!act.ok && !!act.error, '无密钥时动作被拒绝并说明原因')
    cliProvider.stop()
  }

  // ===== 7. SSE 增量流：实时推送 → 断线退避重连 → after=seq 续读 =====
  console.log('[7] SSE 增量流')
  {
    // 等待式断言（有截止时间），不用固定 sleep 猜 provider 的定时器：负载抖动只会推迟条件成立，
    // 不会把"慢"误判成"失败"；截止时间内不成立照样如实失败，语义与原固定睡眠版完全一致。
    const waitFor = async (label: string, check: () => boolean, deadlineMs = 8000): Promise<boolean> => {
      const deadline = Date.now() + deadlineMs
      while (!check()) {
        if (Date.now() > deadline) { console.error(`  ⏳ ${label}：${deadlineMs}ms 内未成立`); return false }
        await sleep(50)
      }
      return true
    }
    const p = new AutoloopProvider({ fetchImpl: (url, init) => globalThis.fetch(url, init), spawnImpl: deadSpawn, homeDir: tmpHome })
    p.configure({ enabled: true, url: `http://127.0.0.1:${hub.port}`, ownerKey: 'k-test-owner', pollMs: 60 })
    // 这里的固定睡眠是窗口数学的一部分：追赶窗口从 configure→建流那刻按真实时钟计 2s，
    // 500 + ≤waitFor + 1800 ≥ 2.3s 保证后面那帧"实时"事实发出时窗口必然已过
    // （睡眠只会因负载更晚返回、绝不提前）。
    await sleep(500)
    ok(await waitFor('SSE 建流', () => p.status().live), 'SSE 流连上 → live=true')
    const hits0 = sse.stateHits
    // 追赶窗口（2s）内 after=0 的历史重放只推进水位、不触发刷新：等窗口过掉再推"实时"帧
    await sleep(1800)
    const sock = sse.sockets[sse.sockets.length - 1]
    // 真实事实形状：{version,seq,at,type,changes}——type 驱动流水线动画
    sock?.write(`id: 2\nevent: fact\ndata: ${JSON.stringify({ version: 1, seq: 2, at: Date.now(), type: 'started', changes: [] })}\n\n`)
    ok(await waitFor('事实触发去抖刷新', () => sse.stateHits > hits0), '实时 fact 到达 → 去抖后触发全量刷新')
    ok((p.status().detail || '').includes('实时流'), 'detail 标注实时流')
    const gotFacts = p.collect().facts
    ok(gotFacts.some((f) => f.type === 'started' && f.seq === 2), 'SSE fact 的 type/seq 被采集（驱动动画的真实事实）')
    // 非 JSON / 无 type 的事实只当变更信号，不产生动画脉冲（等水位推进证明块已被处理，再断言缺席）
    const hitsMalformed = sse.stateHits
    sock?.write('id: 3\nevent: fact\ndata: not-json\n\n')
    ok(await waitFor('畸形事实水位推进', () => sse.stateHits > hitsMalformed), '畸形事实到达 → 只当变更信号触发刷新')
    ok(!p.collect().facts.some((f) => f.seq === 3), '畸形事实不进入动画队列（只推进水位）')
    // 服务端掐断 → 1s 退避重连 → 带最新 seq 续读（不整段重放）
    const hits1 = sse.streamHits
    sock?.destroy()
    ok(await waitFor('退避重连', () => sse.streamHits === hits1 + 1), '断流后按退避重连成功')
    // 最新水位是 3（id:3 的畸形事实也推进水位）——重连必须从 3 续读、不重放历史
    ok((sse.streamUrls[sse.streamUrls.length - 1] || '').includes('after=3'), '重连带 after=<最新 seq> 续读')
    ok(p.status().live === true, '重连后 live 恢复')
    p.stop()
    ok(p.status().live === false, 'stop() 拆流')
  }

  // ===== 8. 流水线计数：totals 优先、缺失时派生 =====
  console.log('[8] 流水线计数')
  {
    const withTotals = normalizeAutoloopState(fixture(), Date.now())
    ok(withTotals.pipeline.running === 1 && withTotals.pipeline.queued === 1 && withTotals.pipeline.retrying === 1, 'totals → running/queued/retrying')
    ok(withTotals.pipeline.doneToday === 3 && withTotals.pipeline.attention === 2, 'totals → doneToday/attention（优先于派生）')
    ok(withTotals.pipeline.sources === 1 && withTotals.pipeline.rules === 3 && withTotals.pipeline.pausedRules === 1, '来源/规则/暂停数派生正确')
    ok(withTotals.pipeline.timers === 1, '复查数 = timers 长度')
    // 无 totals 的旧/精简响应：从本快照派生
    const noTotals = normalizeAutoloopState({ cards: [], runs: [{ id: 1, rule: 'r', state: 'claimed' }, { id: 2, rule: 'r', state: 'queued', attempts: 2 }], lines: [], sources: { a: {} } }, Date.now())
    ok(noTotals.pipeline.running === 1 && noTotals.pipeline.queued === 1 && noTotals.pipeline.retrying === 1, '无 totals 时从 runs 派生（含重试）')
  }

  // ===== 9. 可视化编排：rules.json 读/校验/备份式保存 =====
  console.log('[9] 可视化编排（rules.json）')
  {
    const home9 = mkdtempSync(join(tmpdir(), 'aiisland-rules-'))
    const rp = join(home9, 'rules.json')
    const base = {
      timezone: 'Asia/Shanghai',
      askFirst: ['删数据'],
      sources: { local: { name: '本机' } },
      agents: { claude: { name: 'Claude Code', use: 'claude', access: 'edit' } },
      channels: { desktop: { name: '桌面通知' } },
      rules: [{ name: '早报', when: { cron: '0 8 * * *' }, to: 'claude', cwd: '~/notes', prompt: '写早报' }],
      // 手写未知字段：合并式编辑必须保住它
      customTopLevel: { keep: true }
    }
    writeFileSync(rp, JSON.stringify(base, null, 2))

    // check 的模拟：合法 JSON 通过；含 "bad" 的草稿失败（模拟上游报错原文）
    const spawnCheck = async (args: string[]): Promise<{ code: number; stdout: string; stderr: string }> => {
      const text = readFileSync(args[1], 'utf8')
      if (text.includes('"bad"')) return { code: 1, stdout: '', stderr: 'rules.json 的第 1 条规则：when 要写 cron 或 source\n(Use `node --trace-warnings ...`)' }
      JSON.parse(text)
      return { code: 0, stdout: '', stderr: '' }
    }
    const store9 = new AutoloopRulesStore({ homeDir: home9, spawnImpl: spawnCheck })

    const read = store9.read()
    ok(read.ok && read.rules?.rules.length === 1, '读取规则文件成功')
    ok((read.rules as unknown as Record<string, unknown>).customTopLevel !== undefined, '未知顶层字段原样保留（不被裁剪）')

    // 严格 JSON：注释必须被明确拒绝并给出提示
    const commented = parseRulesText('{\n  // 注释\n  "rules": []\n}')
    ok(!commented.ok && commented.error.includes('不支持'), '注释被拒绝且提示「严格 JSON 不支持注释」')

    // 校验：草稿不合法 → 官方 check 报错（压成整句、过滤 node 警告噪音）
    const bad = await store9.validate(JSON.stringify({ ...base, rules: [{ name: 'bad', when: {}, to: 'claude' }] }))
    ok(!bad.ok && !!bad.error && bad.error.includes('when 要写'), '不合法草稿被 check 拒绝并转述原文')
    ok(bad.error!.includes('ExperimentalWarning') === false, 'check 输出里的 node 警告噪音被过滤')
    const good = await store9.validate(JSON.stringify(base))
    ok(good.ok, '合法草稿通过官方 check')

    // @prompt 展开后必须重新过官方 check：原始 JSON 不含哨兵，展开后的正文才含 "bad"
    const resolverStore = new AutoloopRulesStore({ homeDir: home9, spawnImpl: spawnCheck, promptResolver: () => 'bad' })
    const draftWithRef = { ...base, rules: [{ name: '早报', when: { cron: '0 8 * * *' }, to: 'claude', prompt: '@prompt:p1' }] }
    const rejectedResolved = await resolverStore.save(JSON.stringify(draftWithRef))
    ok(!rejectedResolved.ok && !!rejectedResolved.error && rejectedResolved.error.includes('when 要写'), '保存按展开后的 prompt 校验（不得绕过 check）')
    ok(JSON.parse(readFileSync(rp, 'utf8')).rules.length === 1, '展开校验失败时原文件未动')

    // 保存：备份 + 原子写 + 草稿内容落盘
    const next = { ...base, rules: [...base.rules, { name: '巡检', when: { cron: '*/5 * * * *' }, to: 'claude' }] }
    const saved = await store9.save(JSON.stringify(next))
    ok(saved.ok && !!saved.backupPath && existsSync(saved.backupPath), '保存成功并生成备份')
    ok(JSON.parse(readFileSync(rp, 'utf8')).rules.length === 2, '新内容已原子写入')
    ok(readdirSync(home9).some((f) => f.startsWith('rules.') && f.endsWith('.bak')), '备份文件在同目录')
    const reloaded = JSON.parse(readFileSync(rp, 'utf8')) as Record<string, unknown>
    ok(reloaded.customTopLevel !== undefined, '保存后未知字段仍在（合并式编辑）')

    // 校验失败的保存：原文件不得改动
    const before = readFileSync(rp, 'utf8')
    const rejected = await store9.save(JSON.stringify({ ...base, rules: [{ name: 'bad', when: {}, to: 'claude' }] }))
    ok(!rejected.ok && readFileSync(rp, 'utf8') === before, 'check 不通过时保存被拒、原文件字节不变')

    // 文件缺失：给出人话
    const missing = new AutoloopRulesStore({ homeDir: join(home9, 'nope'), spawnImpl: spawnCheck }).read()
    ok(!missing.ok && missing.error!.includes('还没装'), '文件缺失时说清「还没装 / 路径指错了」')

    // 模板创建：空目录可建；已有文件时拒绝覆盖（防止误抹线上规则）
    const fresh = join(home9, 'fresh')
    const freshStore = new AutoloopRulesStore({ homeDir: fresh, spawnImpl: spawnCheck, skipCheck: true })
    const made = freshStore.createTemplate()
    ok(made.ok && existsSync(join(fresh, 'rules.json')), '空目录可创建最小规则模板')
    const madeRules = JSON.parse(readFileSync(join(fresh, 'rules.json'), 'utf8')) as { rules: unknown[]; agents: Record<string, unknown> }
    ok(madeRules.rules.length === 1 && !!madeRules.agents.claude, '模板含可跑的规则与默认 Agent')
    const again = freshStore.createTemplate()
    ok(!again.ok && again.error!.includes('已存在'), '已有文件时拒绝创建（绝不覆盖）')
  }


  // ===== 10. WP-2：真实 Git + 系统 PowerShell；命令最坏回退 cwd 也在临时目录 =====
  console.log('[10] SuperVerifyGate（授权边界、双锚点、进程树与重放）')
  {
    const { strict: assert } = await import('node:assert')
    const { rmSync, renameSync } = await import('node:fs')
    const { promisify } = await import('node:util')
    const root = mkdtempSync(join(tmpdir(), 'island-wp2-')), repo = join(root, '可信 repo'), plain = join(root, 'plain')
    const original = process.cwd()
    const env = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'no-global-config'), GIT_CEILING_DIRECTORIES: root }
    const saved = new Map(Object.keys(env).map((k) => [k, process.env[k]]))
    const git = async (...args: string[]) => (await promisify(execFile)('git', args, { cwd: repo })).stdout.trim()
    const psQuote = (s: string) => `'${s.replaceAll("'", "''")}'`
    const node = `& ${psQuote(process.execPath)}`
    const rule = '试一下', provider = 'autoloop'
    const claim = (id: number, name = rule) => ({ id, rule: name, state: 'claimed', summary: 'exit 88' })
    let clock = Date.now()
    const done = (id: number, name = rule) => ({ id, rule: name, state: 'done', finishedAt: clock, summary: 'exit 89' })
    const data = (...runs: object[]) => normalizeAutoloopState({ runs }, clock)
    const local = { capture: captureBaseline, diff: diffSinceBaseline, now: () => clock, isTrustedLocal: (id: string) => id === provider }
    const cycle = async (g: SuperVerifyGate, id: number, cwd: string | null) => {
      await g.observe(data(claim(id)), provider, () => cwd)
      await g.observe(data(done(id)), provider, () => cwd)
      return g.evidenceOf(provider, id)
    }
    let childPid: number | undefined
    try {
      mkdirSync(repo); mkdirSync(plain); process.chdir(root); Object.assign(process.env, env)
      await git('init', '--template=', '-b', 'main')
      const commit = (msg: string) => git('-c', 'user.name=Fixture', '-c', 'user.email=wp2@example.invalid', 'commit', '-m', msg)
      writeFileSync(join(repo, 'a.txt'), 'one\n'); await git('add', 'a.txt'); await commit('base')
      const headA = await git('rev-parse', 'HEAD')
      writeFileSync(join(repo, 'already-dirty'), 'not this run\n')
      const sub = join(repo, '子 目录'); mkdirSync(sub)
      const changes: Array<{ kind: string; value?: number | string }> = []
      const gate = new SuperVerifyGate({ ...local, onChange: (kind, p, id) => {
        changes.push({ kind, value: kind === 'live' ? gate.liveCountOf(rule, p) : gate.evidenceOf(p, id)?.state })
      } })
      gate.setConfigs({ [rule]: { enabled: true, commands: ['(Get-Location).Path', 'Write-Output 已验证'] } })
      await gate.observe(data(claim(41)), provider, () => sub)
      assert.equal(gate.liveCountOf(rule), 0, '既有脏文件不算本轮产物')
      appendFileSync(join(repo, 'a.txt'), 'committed\n'); await git('add', 'a.txt'); await commit('during run')
      const headB = await git('rev-parse', 'HEAD')
      appendFileSync(join(repo, 'a.txt'), 'worktree\n'); writeFileSync(join(repo, 'b.txt'), 'new\n')
      await gate.observe(data(claim(41)), provider, () => sub)
      assert.equal(gate.liveCountOf(rule), 0, '30s 内不重复取 live diff')
      clock += 30_000; await gate.observe(data(claim(41)), provider, () => sub)
      assert.equal(gate.liveCountOf(rule), 2, '重复 claimed 会刷新，相对真正基线计数')
      await gate.observe(data(done(41)), 'other-provider', () => plain)
      assert.equal(gate.evidenceOf(provider, 41), undefined); assert.equal(gate.liveCountOf(rule), 2)
      await gate.observe(data(done(41)), provider, () => sub)
      const pass = gate.evidenceOf(provider, 41)
      assert.equal(pass?.state, 'pass'); assert.equal(pass.git.used, true)
      assert.equal(pass.git.from, headA); assert.equal(pass.git.to, headB)
      assert.deepEqual(pass.git.committed, { files: 1, added: 1, removed: 0 })
      assert.deepEqual(pass.git.worktree, { files: 2, added: 2, removed: 0, paths: [{ path: 'a.txt', status: 'M' }, { path: 'b.txt', status: '??' }] })
      // (Get-Location).Path 在 GitHub runner 的 TEMP 8.3 短路径环境返回 RUNNER~1 形态，与 mkdtemp
      // 的长路径不逐字相等——按「指向同一目录」语义断言：输出以测试子目录的唯一尾段结尾即通过。
      assert.deepEqual(pass.commands?.map((c) => [c.exitCode, c.outputTail?.endsWith(sub.slice(-6)) ? sub : c.outputTail]), [[0, sub], [0, '已验证']])
      assert.equal(gate.liveCountOf(rule), undefined)
      assert.deepEqual(changes, [{ kind: 'live', value: 0 }, { kind: 'live', value: 2 }, { kind: 'evidence', value: 'pass' }], '只有真实变化发通知，通知时读得到对应值')
      gate.setConfigs({ [rule]: { enabled: true, commands: [`${node} -e 'process.exit(23)'; Write-Output 原生失败`, 'exit 7', 'Write-Error 失败', "Write-Output ('字' * 500)"] } })
      const fail = await cycle(gate, 42, repo)
      assert.equal(fail?.state, 'fail'); assert.deepEqual(fail.commands?.map((c) => c.exitCode), [23, 7, 1, 0])
      assert.equal(fail.commands?.[3].outputTail, '字'.repeat(400)); assert.equal(fail.git.committed, undefined)

      // 产物检查：存在且非空才算通过；空文件/缺失/越出 cwd 全部失败
      writeFileSync(join(repo, 'report.html'), 'ok\n'); writeFileSync(join(repo, 'empty.txt'), '')
      const artFail = new SuperVerifyGate({ ...local })
      artFail.setConfigs({ [rule]: { enabled: true, commands: [], artifacts: ['report.html', 'empty.txt', 'missing.txt', '../escape'] } })
      const artBad = await cycle(artFail, 70, repo)
      assert.equal(artBad?.state, 'fail', '产物缺失/为空/越界 → fail')
      assert.deepEqual(artBad.artifacts?.map((a) => [a.path, a.exists]), [
        ['report.html', true], ['empty.txt', false], ['missing.txt', false], ['../escape', false]
      ])
      assert.ok(artBad.notes?.some((n) => n.includes('产物缺失或为空')), '证据 notes 点名缺失产物')
      writeFileSync(join(repo, 'empty.txt'), 'x')
      const artPass = new SuperVerifyGate({ ...local })
      artPass.setConfigs({ [rule]: { enabled: true, commands: [], artifacts: ['report.html', 'empty.txt'] } })
      const artGood = await cycle(artPass, 71, repo)
      assert.equal(artGood?.state, 'pass', '产物全部存在且非空 → pass（无需命令）')
      assert.deepEqual(artGood.artifacts?.map((a) => a.exists), [true, true])

      // JSON 产物：必须可解析；坏 JSON/缺失/越界全部失败
      writeFileSync(join(repo, 'report.json'), '{"ok":true}\n'); writeFileSync(join(repo, 'bad.json'), '{oops')
      const jsonGate = new SuperVerifyGate({ ...local })
      jsonGate.setConfigs({ [rule]: { enabled: true, commands: [], jsonArtifacts: ['report.json', 'bad.json', 'missing.json', '../escape.json'] } })
      const jBad = await cycle(jsonGate, 72, repo)
      assert.equal(jBad?.state, 'fail', 'JSON 解析失败 → fail')
      assert.deepEqual(jBad.jsonArtifacts?.map((j) => [j.path, j.valid]), [
        ['report.json', true], ['bad.json', false], ['missing.json', false], ['../escape.json', false]
      ])
      assert.ok(jBad.notes?.some((n) => n.includes('JSON 产物无效')), '证据 notes 点名无效 JSON')
      writeFileSync(join(repo, 'bad.json'), '{"fixed":1}\n')
      const jsonGate2 = new SuperVerifyGate({ ...local })
      jsonGate2.setConfigs({ [rule]: { enabled: true, commands: [], jsonArtifacts: ['report.json', 'bad.json'] } })
      const jGood = await cycle(jsonGate2, 73, repo)
      assert.equal(jGood?.state, 'pass', 'JSON 全部可解析 → pass')

      // 外部读回：命令输出必须包含期望文本
      const rbGate = new SuperVerifyGate({ ...local })
      rbGate.setConfigs({ [rule]: { enabled: true, commands: [], readback: [
        { command: "Write-Output '状态=已完成'", expect: '已完成' },
        { command: "Write-Output '状态=失败'", expect: '已完成' }
      ] } })
      const rb = await cycle(rbGate, 74, repo)
      assert.equal(rb?.state, 'fail', '读回未命中 → fail')
      assert.deepEqual(rb.readback?.map((r) => r.found), [true, false])
      assert.ok(rb.notes?.some((n) => n.includes('读回未命中')), '证据 notes 点名读回未命中')
      const rbGate2 = new SuperVerifyGate({ ...local })
      rbGate2.setConfigs({ [rule]: { enabled: true, commands: [], readback: [{ command: "Write-Output '状态=已完成'", expect: '已完成' }] } })
      const rbOk = await cycle(rbGate2, 75, repo)
      assert.equal(rbOk?.state, 'pass', '读回命中 → pass')

      // 命令若被误执行会留下临时标记，不仅仅检查 skip 标签。
      const marker = join(root, 'unexpected-command'), sentinel = `[IO.File]::WriteAllText(${psQuote(marker)}, 'ran')`
      let captures = 0
      const counted = async (p: string) => { captures++; return captureBaseline(p) }
      const skips = new SuperVerifyGate({ ...local, capture: counted })
      skips.setConfigs({ [rule]: { enabled: true, commands: [sentinel] } })
      for (const [i, cwd] of [null, '.', plain, join(root, 'missing'), join(repo, '.git')].entries()) {
        const ev = await cycle(skips, i + 1, cwd)
        assert.equal(ev?.state, 'skip', `无效 cwd：${cwd}`); assert.ok(ev.reason); assert.equal(ev.commands, undefined); assert.equal(ev.git.used, false)
      }
      const untrusted = new SuperVerifyGate({ capture: counted, diff: diffSinceBaseline })
      untrusted.setConfigs({ [rule]: { enabled: true, commands: [sentinel] } })
      assert.equal((await cycle(untrusted, 1, repo))?.commands, undefined, '来源未证明，同名规则无本机执行权')
      skips.setConfigs({ [rule]: { enabled: false, commands: [sentinel] } })
      assert.equal(await cycle(skips, 6, repo), undefined, '禁用不产生证据')
      assert.equal(captures, 0, '禁用、无效 cwd、不可信来源均不读取工作区基线'); assert.equal(existsSync(marker), false)
      skips.setConfigs({ [rule]: { enabled: true, commands: [' ', '\t'] } })
      await skips.observe(data(claim(7)), provider, () => repo); appendFileSync(join(repo, 'b.txt'), 'evidence only\n')
      await skips.observe(data(done(7)), provider, () => repo)
      const only = skips.evidenceOf(provider, 7)
      assert.equal(only?.state, 'skip'); assert.ok(only.reason); assert.equal(only.commands, undefined)
      assert.equal(only.git.used, true); assert.equal(only.git.worktree?.files, 1); assert.equal(only.git.worktree?.added, 1)
      skips.setConfigs({ [rule]: { enabled: true, commands: [sentinel] } })
      await skips.observe(data(claim(8)), provider, () => repo)
      renameSync(join(repo, '.git'), join(root, 'saved-git'))
      try { await skips.observe(data(done(8)), provider, () => repo) } finally { renameSync(join(root, 'saved-git'), join(repo, '.git')) }
      assert.equal(skips.evidenceOf(provider, 8)?.state, 'skip'); assert.equal(existsSync(marker), false)

      // capture 已取得真实快照但尚未返回；finish、快照和重放竞争同一把锁。
      const captured = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
      let captureCalls = 0, evidenceChanges = 0, liveChanges = 0
      const tally = join(root, 'executions')
      const race = new SuperVerifyGate({ ...local,
        capture: async (p) => { captureCalls++; const b = await captureBaseline(p); captured.resolve(); await release.promise; return b },
        onChange: (kind) => {
          if (kind === 'evidence') { evidenceChanges++; void race.observe(data(done(51)), provider, () => repo) }
          else liveChanges++
        }
      })
      race.setConfigs({ [rule]: { enabled: true, commands: [`[IO.File]::AppendAllText(${psQuote(tally)}, 'x')`] } })
      const opening = race.observe(data(claim(51)), provider, () => repo)
      await captured.promise; appendFileSync(join(repo, 'a.txt'), 'after claim\n')
      const closing = race.finish(provider, 51, rule, 'cancel')
      const history = race.observe(data({ ...done(51), state: 'cancelled' }), provider, () => repo)
      const replay = race.observe(data(claim(51)), provider, () => repo)
      assert.equal(existsSync(tally), false); release.resolve(); await Promise.all([opening, closing, history, replay])
      await cycle(race, 51, repo)
      assert.equal(captureCalls, 1); assert.equal(readFileSync(tally, 'utf8'), 'x'); assert.equal(evidenceChanges, 1)
      assert.equal(liveChanges, 0); assert.equal(race.evidenceOf(provider, 51)?.git.worktree?.files, 1)
      assert.ok(race.evidenceOf(provider, 51)?.notes?.some((n) => n.includes('取消')))

      let foreground = true
      const overlaps = new SuperVerifyGate({ ...local, contextOf: (_p, id) => ({ foregroundActive: foreground, crossRound: id === 62 }) })
      overlaps.setConfigs({ [rule]: { enabled: true, commands: [] } })
      await overlaps.observe(data(claim(61), claim(62)), provider, () => repo)
      foreground = false; await overlaps.observe(data(claim(62), done(61)), provider, () => repo)
      await overlaps.observe(data(done(62)), provider, () => repo)
      for (const id of [61, 62]) {
        const notes = overlaps.evidenceOf(provider, id)?.notes
        assert.ok(notes?.some((n) => n.includes('1 个并行轮重叠')), `两轮都应标注：${id}`)
        assert.ok(notes.some((n) => n.includes('前台会话重叠'))); assert.equal(notes.some((n) => n.includes('跨轮会话')), id === 62)
      }

      const locked = new SuperVerifyGate(local)
      locked.setConfigs({ [rule]: { enabled: true, commands: [] } })
      await locked.observe(data(claim(70)), provider, () => repo)
      locked.setConfigs({ [rule]: { enabled: true, commands: [sentinel] } })
      await locked.observe(data(done(70)), provider, () => repo)
      assert.equal(locked.evidenceOf(provider, 70)?.state, 'skip', '更换配置不给旧轮补授权')
      await locked.observe(data(claim(71)), provider, () => repo)
      await locked.observe(data(done(71, '其它规则')), provider, () => repo)
      await locked.observe(data(done(72)), provider, () => repo); assert.equal(locked.evidenceOf(provider, 72), undefined)
      await locked.observe(data(claim(73)), provider, () => repo)
      await locked.observe(data(done(73)), provider, () => plain); assert.equal(locked.evidenceOf(provider, 73)?.state, 'skip')
      await locked.observe(data(claim(74)), provider, () => repo)
      await locked.observe(data({ ...done(74), finishedAt: clock - 60_001 }), provider, () => repo)
      assert.equal(locked.evidenceOf(provider, 74), undefined); assert.equal(existsSync(marker), false)

      let trust = true
      const revoked = new SuperVerifyGate({ ...local, isTrustedLocal: () => trust })
      revoked.setConfigs({ [rule]: { enabled: true, commands: [sentinel] } })
      await revoked.observe(data(claim(75)), provider, () => repo)
      trust = false; await revoked.finish(provider, 75, rule, 'finish')
      assert.equal(revoked.evidenceOf(provider, 75)?.state, 'skip'); assert.equal(existsSync(marker), false, '在途轮也必须重验本机授权')
      const unborn = join(root, 'unborn'); mkdirSync(unborn)
      await promisify(execFile)('git', ['init', '--template='], { cwd: unborn })
      skips.setConfigs({ [rule]: { enabled: true, commands: ['exit 0'] } })
      await skips.observe(data(claim(9)), provider, () => unborn); writeFileSync(join(unborn, 'new.txt'), 'one\n')
      await skips.observe(data(done(9)), provider, () => unborn)
      const noHead = skips.evidenceOf(provider, 9)
      assert.equal(noHead?.state, 'pass'); assert.equal(noHead.git.from, null); assert.equal(noHead.git.to, null)
      assert.equal(noHead.git.worktree?.added, 1); assert.equal(noHead.git.committed, undefined, '有效但尚无 HEAD 的仓库仅降级提交段')

      let writes = 0
      const cache = new SuperVerifyGate({ ...local, onChange: (kind) => { if (kind === 'evidence') writes++ } })
      cache.setConfigs({ [rule]: { enabled: true, commands: [sentinel] } })
      for (let id = 1; id <= 201; id++) await cycle(cache, id, null)
      assert.equal(cache.evidenceOf(provider, 1), undefined); assert.equal(cache.evidenceOf(provider, 2)?.state, 'skip')
      assert.equal(cache.evidenceOf(provider, 201)?.state, 'skip'); assert.equal(writes, 201)
      await cycle(cache, 1, repo); assert.equal(writes, 201, '淘汰证据不复活已结束轮次'); assert.equal(existsSync(marker), false)

      // 子进程主动留下 PID 和 READY；验证真实进程已消失，不能把只杀 PowerShell 视作成功。
      const pidFile = join(root, 'child.pid')
      writeFileSync(join(sub, 'wait.cjs'), `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); console.log('READY'); setTimeout(() => {}, 30000)`)
      gate.setConfigs({ [rule]: { enabled: true, commands: [`${node} ./wait.cjs`], timeoutMs: 4000 } })
      const timed = await cycle(gate, 80, sub)
      childPid = Number(readFileSync(pidFile, 'utf8'))
      assert.equal(timed?.state, 'fail'); assert.equal(timed.commands?.[0].exitCode, 124); assert.match(timed.commands?.[0].outputTail ?? '', /READY/)
      assert.ok(timed.commands![0].ms < 30000, '不能等子进程自然退出才交证据')
      assert.throws(() => process.kill(childPid!, 0), { code: 'ESRCH' }); childPid = undefined
      // 接线：真实 provider/applyState + SSE reader + 验证门；仅替换传输端，不读真实安装。
      const { installedWorkerName } = await import('../src/main/autoloop-provider.ts')
      const { installedHubBase } = await import('../src/main/super/emit.ts')
      const { localEventsEndpoint } = await import('../src/shared/super-source.ts')
      const home = join(root, 'fixture-hub'); mkdirSync(home)
      const base = 'http://127.0.0.1:3510', remote = 'http://remote.invalid:3510', worker = 'station-test', agent = 'builder'
      writeFileSync(join(home, 'config.json'), JSON.stringify({ url: base, hub: { listen: '127.0.0.1:3510' }, worker: { name: worker } }))
      const when = Date.now(), leased = new Date(when).toISOString()
      const runRow = (id: number) => ({ id, rule, agent, state: 'claimed', claimedAt: leased })
      let state = { seq: 20, agents: [{ id: agent, worker, name: '同名 Agent' }], runs: [runRow(81), runRow(82)] }
      const factsOf = (id: number) => [
        { seq: 3, type: 'rules', changes: [{ table: 'config', key: 'rules', row: { version: 3, value: { agents: { [agent]: { worker: id === 82 ? 'remote-worker' : worker } }, rules: [{ name: rule, to: agent, cwd: repo }] } } }] },
        { seq: 15, type: 'claimNext', changes: [{ table: 'runs', key: String(id), row: { ...runRow(id), claimed_at: leased, rules_version: 3 } }] }
      ]
      const response = (body: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) })
      const oldStarted = Promise.withResolvers<void>(), oldBody = Promise.withResolvers<string>()
      const proofStarted = Promise.withResolvers<void>(), proofBody = Promise.withResolvers<string>()
      let stream!: ReadableStreamDefaultController<Uint8Array>, holdProof = false, stateReads = 0, whyReads = 0
      const wired = new AutoloopProvider({ homeDir: home, spawnImpl: deadSpawn, fetchImpl: async (url, init) => {
        assert.equal(init?.redirect, 'error')
        if (url.includes('/stream?')) return { ...response(null), body: new ReadableStream({ start(c) { stream = c } }) }
        if (url === `${remote}/v1/state`) return { ...response(null), text: () => { oldStarted.resolve(); return oldBody.promise } }
        if (url === `${base}/v1/state`) { stateReads++; return response(state) }
        const id = Number(url.match(/\/runs\/(\d+)\/why$/)?.[1]); assert.ok(id); whyReads++
        if (holdProof) return { ...response(null), text: () => { proofStarted.resolve(); return proofBody.promise } }
        return response(factsOf(id))
      } })
      const route = (url: string, name: string) => name === rule && localEventsEndpoint(url) === localEventsEndpoint(installedHubBase(home)) && installedWorkerName(home) === worker ? { agent, cwd: repo, worker } : null
      const terminals: number[] = [], accepted: number[][] = []
      let statesDone: Promise<void> = Promise.resolve(), finishes: Promise<void> = Promise.resolve(), capturesLocal = 0
      const localTally = join(root, 'wired-tally'), firstFinish = Promise.withResolvers<void>()
      const createGate = () => {
        const gen = wired.verifyGeneration
        const g = new SuperVerifyGate({ capture: async (cwd) => { capturesLocal++; return captureBaseline(cwd) }, diff: diffSinceBaseline,
          isTrustedLocal: () => gen === wired.verifyGeneration && !!route(wired.status().url!, rule) })
        g.setConfigs({ [rule]: { enabled: true, commands: [`[IO.File]::AppendAllText(${psQuote(localTally)}, 'V')`] } }); return g
      }
      let targetGate = createGate()
      wired.setVerifyHooks({ route, reset: () => { targetGate = createGate() }, state: (frame) => {
        accepted.push(frame.work.map((w) => w.runId)); statesDone = targetGate.observe(frame, provider, () => repo)
      }, terminal: (id, name, type) => { terminals.push(id); finishes = targetGate.finish(provider, id, name, type); firstFinish.resolve() } })
      try {
        wired.configure({ enabled: true, ownerKey: 'fixture', url: remote, pollMs: 60 }); const old = wired.pollOnce()
        await oldStarted.promise; const staleStream = stream
        wired.configure({ url: base }); await wired.pollOnce(); await statesDone
        assert.deepEqual(accepted, [[81]], '旧版本派给远端的 82 不能借今天的本机 worker'); assert.equal(capturesLocal, 1)
        oldBody.resolve(JSON.stringify({ ...state, runs: [runRow(999)] })); await old
        assert.deepEqual(wired.collect().work.map((w) => w.runId), [82, 81]); assert.equal(whyReads, 2)
        const send = (c: typeof stream, seq: number, id: number, type: string, s: string, rv = 3) => {
          const at = Date.now(), row = { id, rule, agent, state: s, rules_version: rv, claimed_at: leased, finished_at: new Date(at).toISOString() }
          c.enqueue(new TextEncoder().encode(`id: ${seq}\ndata: ${JSON.stringify({ seq, type, at, changes: [{ table: 'runs', key: String(id), row }] })}\n\n`))
        }
        send(staleStream, 999, 81, 'finish', 'done'); send(stream, 19, 81, 'finish', 'done') // 旧流/追赶水位
        send(stream, 21, 81, 'cancel', 'claimed'); send(stream, 22, 81, 'finish', 'queued') // 停止请求/重试
        send(stream, 23, 81, 'finish', 'done', 9); send(stream, 24, 82, 'finish', 'done') // 规则版本/worker 不符
        send(stream, 25, 81, 'finish', 'cancelled'); send(stream, 25, 81, 'finish', 'cancelled')
        await firstFinish.promise
        // 时钟解耦（2026-11-28 偶发踩过一次）：这条断言必须在终态钩子的同步解析点执行。
        // 事实块若晚于 provider 建流时按真实时钟计的 2s 追赶窗口到达（机器慢时上面的 send 突刺
        // 会越窗），块会按产品语义正确调度一次 200ms 防抖全量刷新；该刷新（以及 finalize 的真实
        // PowerShell）都赶在 `await finishes` 期间落账，旧写法在 finishes 之后数 stateReads 就把
        // 这次纯负载抖动误判成"证据靠下一次状态拉取才可见"。微任务先于定时器：firstFinish 在
        // 处理事实块的同一宏任务里 resolve，此刻防抖回调尚未运行，stateReads 仍必为本段前的一次。
        assert.equal(stateReads, 1, '证据不是靠下一次状态拉取才可见')
        await finishes
        assert.deepEqual(terminals, [81]); assert.ok(targetGate.evidenceOf(provider, 81)?.notes?.some((n) => n.includes('取消')))
        assert.equal(readFileSync(localTally, 'utf8'), 'V')
        // 无 SSE 的另一轮走 history 兜底；已由 SSE 关闭的 81 不能再执行一次。
        state = { ...state, seq: 26, runs: [runRow(84)] }; await wired.pollOnce(); await statesDone
        const finished = { ...runRow(84), state: 'done', finishedAt: Date.now() }
        state = { ...state, seq: 27, runs: [finished, { ...runRow(81), state: 'cancelled', finishedAt: Date.now() }] }; await wired.pollOnce(); await statesDone
        assert.equal(targetGate.evidenceOf(provider, 84)?.state, 'pass'); assert.equal(readFileSync(localTally, 'utf8'), 'VV')
        state = { ...state, seq: 28, runs: [runRow(83)] }; holdProof = true
        const pending = wired.pollOnce(); await proofStarted.promise
        wired.configure({ enabled: false }); proofBody.resolve(JSON.stringify(factsOf(83))); await pending
        assert.deepEqual(accepted, [[81], [84], []], 'stop 后迟到的 why 不能新开窗口'); assert.equal(capturesLocal, 2)
        assert.ok(!wired.status().connected && !wired.status().live)
      } finally { wired.stop() }
      console.log('  WP-2：真实 PowerShell、provider 代际/领取身份、SSE 终态与状态兜底断言通过')
    } finally {
      if (childPid) { try { process.kill(childPid) } catch { /* 已退出 */ } }
      process.chdir(original)
      for (const [k, v] of saved) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
  }

  // ===== 11. WP-4 SuperFreezeEngine =====
  console.log('[11] SuperFreezeEngine（冻结聚合 + 预算 missing 语义 + 重试风暴）')
  {
    const calls: Array<{ op: string; rule: string; reason?: string }> = []
    const engine = new SuperFreezeEngine({
      pause: async (r, reason) => { calls.push({ op: 'pause', rule: r, reason }); return true },
      resume: async (r) => { calls.push({ op: 'resume', rule: r }); return true }
    })
    const r = await engine.freeze(['A', 'C'], 'manual')
    ok(r.rules.sort().join() === 'A,C', '冻结逐条 pause 传入清单（未暂停者由调用方过滤——index.ts 按 lastSuperRules−paused 过滤）')
    ok(calls.length === 2 && calls.every((c) => c.op === 'pause' && c.reason?.startsWith('island-freeze:')), 'pause 带本次冻结的归属标记（重启对账用）')
    await engine.thaw(calls.map(c => ({ name: c.rule, paused: true, pauseReason: c.reason! })))
    const resumes = calls.filter((c) => c.op === 'resume')
    ok(resumes.map((c) => c.rule).sort().join() === 'A,C', '解冻只回滚自己的清单（R9：不动用户手动暂停的）')

    // 预算 missing 语义
    const spend = (missingCost: number, tokens: number | null): unknown => ({
      today: { rounds: 2, tokens, cached: null, costUsd: 0.5, missingTokens: missingCost > 0 ? 2 : 0, missingCost },
      week: { rounds: 12, tokens: 150000, cached: 0, costUsd: 0.4, missingTokens: 0, missingCost: 0 }
    })
    const rulesOne = [{ provider: 'autoloop', name: 'R', paused: false }] as never
    const run2 = async (): Promise<boolean> => {
      const e2 = new SuperFreezeEngine({ pause: async () => true, resume: async () => true })
      await e2.check({ rules: rulesOne, spend: spend(0, null) as never, budget: { enabled: true, dailyCostUsd: 0.01 } as never, work: [] })
      return !!e2.describe()
    }
    ok(await run2() === true, 'missingCost===0 且超 dailyCostUsd → 熔断（source=budget）')
    const e2b = new SuperFreezeEngine({ pause: async () => true, resume: async () => true })
    await e2b.check({ rules: rulesOne, spend: spend(2, null) as never, budget: { enabled: true, dailyCostUsd: 0.01 } as never, work: [] })
    ok(!e2b.describe(), 'missingCost>0 且无 tokens 阈值 → 不熔断（纯 cost 阈值永不触发）')
    ok(e2b.warningsList().some((w) => w.text.includes('成本未上报')), '横幅明示「N 轮成本未上报，熔断可能失效」')
    const e2c = new SuperFreezeEngine({ pause: async () => true, resume: async () => true })
    await e2c.check({
      rules: rulesOne,
      spend: { today: { rounds: 2, tokens: 900000, cached: null, costUsd: 0.5, missingTokens: 0, missingCost: 2 }, week: { rounds: 12, tokens: 150000, cached: 0, costUsd: 0.4, missingTokens: 0, missingCost: 0 } } as never,
      budget: { enabled: true, dailyTokens: 1000 } as never,
      work: []
    })
    ok(e2c.describe() !== null, 'missingCost>0 → 按 tokens 阈值判断并熔断')
    ok(e2c.describe()?.reason?.includes('tokens'), '熔断原因标注 tokens')
    // 重试风暴
    const engine4 = new SuperFreezeEngine({ pause: async () => true, resume: async () => true })
    const mkWork = (id: number): never => ({ provider: 'autoloop', runId: id, rule: '巡检', attempts: 3 } as never)
    await engine4.check({ rules: [], spend: null, budget: undefined, work: [mkWork(1), mkWork(2), mkWork(3)] })
    ok(engine4.warningsList().some((w) => w.id === 'retry-storm:巡检'), '同一规则 10 分钟内 3 次进入重试 → 横幅')
    await engine4.check({ rules: [], spend: null, budget: undefined, work: [mkWork(4)] })
    ok(engine4.warningsList().filter((w) => w.id === 'retry-storm:巡检').length === 1, '同一警示 10 分钟内不重复（warnOnce）')
  }

  // ===== 12. WP-17 统一决策队列 =====
  console.log('[12] 统一决策队列（队列宪法 + notice 不进 + 积压提示）')
  {
    const now = Date.now()
    const askEntry = (id: string, ageMin: number): unknown => ({ id, provider: 'autoloop', cardId: 1, title: id, rule: '巡检', lane: null, createdAt: now - ageMin * 60000 })
    const q = buildDecisionQueue({
      pending: [
        { requestId: 'd1', command: 'rm -rf /', isPlan: false },
        { requestId: 'p1', command: 'plan text', isPlan: true }
      ],
      waiting: [{ id: 'w1' }, { id: 'w2' }],
      asks: [askEntry('老卡', 61), askEntry('新卡', 1)],
      now
    })
    ok(q.map((x) => x.kind).join() === 'danger,ask,plan,ask,waiting,waiting', '宪法排序：危险 > 老龄ask > 计划 > 新ask > 等待')
    ok(q.find((x) => x.requestId === 'd1')?.danger === true && q.find((x) => x.requestId === 'd1')?.requestId === 'd1', '前台审批携带 requestId 并标记真实危险')
    // notice 不进队列：模拟 App 的映射（只收 kind==='ask'）+ 断言 notice 即使混入也不计
    const asks = [askEntry('a', 1)]
    const noticeEntry = { id: 'n1', provider: 'autoloop', cardId: 2, title: '早报已生成', kind: 'notice' }
    const asksOnly = [askEntry('a', 1), noticeEntry].filter((d: unknown) => (d as { kind?: string }).kind === 'ask' || (d as { kind?: string }).kind === undefined)
    const q2 = buildDecisionQueue({ pending: [], waiting: [], asks: asksOnly as never, now })
    ok(q2.length === 1, 'notice 卡不进队列不进计数')
    ok(queueBacklogHint(buildDecisionQueue({ pending: [], waiting: [], asks: Array.from({length: 5}, (_, i) => askEntry(String(i), 1)), now })) !== null, '单类积压 ≥5 → 提示批量处理/冻结来源')
  }

  hub.server.close()
  hub.server.closeAllConnections?.()
  if (failed > 0) {
    console.error(`\n❌ test-super-agent：${failed} 项断言失败`)
    process.exit(1)
  }
  console.log('\n✓ test-super-agent 全部通过')
}

run().catch((e) => {
  console.error('❌ test-super-agent 异常：', e)
  process.exit(1)
})
