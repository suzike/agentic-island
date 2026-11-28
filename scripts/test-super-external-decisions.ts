// §F.3 外部通道拍板入账（离线验证）：飞书/CLI 等岛外通道对卡片的 answer/resolve 也要进
// 裁决日志（channel/by 通道身份）与健康分 accepted/rejected——否则 14 天签收率系统性低估。
// 覆盖：
// 1. settlesOfFact 纯函数：SSE fact（type=answer/resolve）→ 卡片结案迁移（by/choice/choiceText/text
//    映射：resolve 的原因在 result、answer 的文本在 answer；options 兼容 JSON 字符串与数组），
//    其它类型/畸形事实安全返回空。
// 2. SuperDecisionDedupe：岛内 IPC/MCP 与外部迁移事件共享判重，同卡不双计（环形封顶）。
// 3. 假中台端到端（真实 node:http SSE）：外部 answer fact → 裁决日志恰一行（channel=external、
//    by=飞书身份、choiceText、latencyMs）+ 健康分 accepted+1 + cadence 计数；同一卡重复迁移/岛内
//    先拍板不双计；owner resolve（by=本人）与无 by 字段兜底（channel 恒 external，不虚构）。
// 4. recentCards 轮询兜底（SSE 不可用）：上次 open 的卡片出现在 recentCards 终态 → 入账；
//    closed + 通道身份 by 映射为 answer（上游 resolve 端点仅 owner 密钥可调）；by=本人 → resolve。
// 测试不碰真实 ~/.agent-autoloop（homeDir 指向临时目录），落盘全在临时目录。

import { createServer, type Server } from 'node:http'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AutoloopProvider, settlesOfFact } from '../src/main/autoloop-provider.ts'
import type { SuperCardSettled } from '../src/main/super-agent.ts'
import { recordExternalSettle, SuperDecisionDedupe } from '../src/main/super/external-decisions.ts'
import { DecisionLog } from '../src/main/super/decision-log.ts'
import { RuleHealth } from '../src/main/super/rule-health.ts'

let failed = 0
const ok = (cond: boolean, label: string): void => {
  if (cond) console.log(`  ✓ ${label}`)
  else { console.error(`  ❌ ${label}`); failed++ }
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
async function waitFor(label: string, cond: () => boolean, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (cond()) { ok(true, label); return true }
    if (Date.now() > deadline) { ok(false, label); return false }
    await sleep(50)
  }
}

const CREATED_AT = Date.parse('2026-11-28T10:00:00.000+08:00')

// ---- 假中台的 /v1/state（cards 为当前 open 集；recentCards 为终态卡） ----
const openAsk = (id: number, rule: string): Record<string, unknown> => ({
  id, version: 1, ref: null, kind: 'ask', state: 'open', title: `卡${id}`, text: '', options: ['a', 'b'],
  recommend: null, choice: null, answer: null, by: null, result: null, rule, lane: '', about: null,
  createdAt: '2026-11-28T10:00:00.000+08:00', decidedAt: null, closedAt: null
})
const openNotice = (id: number, rule: string): Record<string, unknown> => ({ ...openAsk(id, rule), kind: 'notice' })
const stateOf = (cards: Record<string, unknown>[], recent: Record<string, unknown>[], seq: number): Record<string, unknown> => ({
  seq, now: '2026-11-28T12:00:00.000+08:00', timezone: 'Asia/Shanghai',
  totals: { running: 0, queued: 0, retrying: 0, unknown: 0, done: 0, doneToday: 0, nothing: 0, attention: cards.length },
  cards, recentCards: recent, agents: [], channels: [], sources: [],
  lines: [{ id: '订单', name: '订单', group: '订单', agent: 'claude', source: 'schedule', types: [], every: '每天', next: null, paused: null, skippedAt: null, totals: {} }],
  runs: [], timers: [], skipped: [], elsewhere: [], unrouted: [], nextBefore: null, hasMore: false
})

/** 读裁决日志（JSONL 原文；文件还没落盘时视为空） */
const logLines = (file: string): Array<Record<string, unknown>> => {
  try {
    return readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as Record<string, unknown>)
  } catch {
    return []
  }
}

async function run(): Promise<void> {
  // ===== 1. settlesOfFact 纯函数 =====
  console.log('[1] settlesOfFact（SSE 事实 → 结案迁移）')
  {
    const fact = {
      version: 1, seq: 2, at: Date.parse('2026-11-28T11:00:00.000+08:00'), type: 'answer',
      changes: [
        { table: 'cards', key: '7', row: { id: 7, state: 'decided', rule: '订单', lane: '#7', by: 'ou_feishu_abcd', choice: 1, answer: null, options: '["快递","自提"]', created_at: '2026-11-28T10:00:00.000+08:00' } },
        { table: 'runs', key: '41', row: { id: 41, rule: '订单', state: 'queued' } } // 同一事实里的其它表，忽略
      ]
    }
    const got = settlesOfFact(fact)
    ok(got.length === 1 && got[0].cardId === 7, 'answer 事实提取 1 条卡片迁移（忽略 runs 等其它表）')
    ok(got[0].action === 'answer' && got[0].state === 'decided', 'action/state 按上游输入与终态')
    ok(got[0].by === 'ou_feishu_abcd', 'by（通道身份）透传')
    ok(got[0].channel === 'external', 'channel=external（上游不持久化通道 id，不虚构）')
    ok(got[0].choice === 1 && got[0].choiceText === '自提', 'choice/choiceText：options 为 JSON 字符串时也能取到选项文本')
    ok(got[0].rule === '订单' && got[0].lane === '#7', 'rule/lane 透传')
    ok(got[0].createdAt === CREATED_AT && got[0].at > 0, 'created_at/fact.at → latency 输入')
    const resolveFact = {
      version: 1, seq: 3, at: Date.now(), type: 'resolve',
      changes: [{ table: 'cards', key: '9', row: { id: 9, state: 'closed', rule: '订单', by: '本人', result: '无需决定', answer: null } }]
    }
    const gotR = settlesOfFact(resolveFact)
    ok(gotR.length === 1 && gotR[0].action === 'resolve' && gotR[0].text === '无需决定', 'resolve 的处理说明在 result（answer 为空）')
    // options 为数组（recentCards/cardView 形状）与畸形输入
    const arrOpts = settlesOfFact({ seq: 4, type: 'answer', changes: [{ table: 'cards', key: '8', row: { id: 8, state: 'closed', by: 'ou_x', options: ['已处理'] } }] })
    ok(arrOpts.length === 1 && arrOpts[0].state === 'closed' && arrOpts[0].choice === undefined, 'notice 被处理（closed，无 choice）也计入')
    ok(settlesOfFact({ seq: 5, type: 'finish', changes: [{ table: 'cards', key: '1', row: { id: 1, state: 'closed' } }] }).length === 0, '非 answer/resolve 事实不计入')
    ok(settlesOfFact({ seq: 6, type: 'answer', changes: [{ table: 'cards', key: 'x', row: { state: 'open' } }, { junk: 1 }, null] }).length === 0, '无 id/open 态/垃圾 change 安全跳过')
    ok(settlesOfFact(null).length === 0 && settlesOfFact('x' as unknown as Record<string, unknown>).length === 0, 'null/非对象事实不抛错')
    const badOpts = settlesOfFact({ seq: 7, type: 'answer', changes: [{ table: 'cards', key: '2', row: { id: 2, state: 'decided', choice: 0, options: 'not-json' } }] })
    ok(badOpts.length === 1 && badOpts[0].choiceText === undefined, 'options 解析失败不抛错（choiceText 缺省）')
  }

  // ===== 2. SuperDecisionDedupe 幂等集 =====
  console.log('[2] SuperDecisionDedupe（岛内/外部共享判重）')
  {
    const d = new SuperDecisionDedupe()
    ok(d.mark('autoloop', 7) === true, '首次 mark → true（本次入账）')
    ok(d.mark('autoloop', 7) === false, '同卡重复 mark → false（不双计）')
    ok(d.mark('autoloop', 8) === true && d.mark('other', 7) === true, '不同卡/不同 provider 各自独立')
    for (let i = 0; i < 1200; i++) d.mark('p', i)
    ok(d.mark('p', 0) === true, '环形封顶：最旧的键被逐出后可重新入账')
  }

  // ===== 3. 假中台端到端（SSE 事实流） =====
  console.log('[3] SSE 事实流：外部拍板 → 裁决日志 + 健康分')
  let stateSeq = 100
  let cards = [openAsk(7, '订单'), openNotice(8, '订单'), openAsk(9, '订单'), openAsk(10, '订单')]
  let recent: Record<string, unknown>[] = []
  const sse = { sockets: [] as { write: (s: string) => void }[] }
  const hub = await new Promise<{ server: Server; port: number }>((resolve) => {
    const server = createServer((req, res) => {
      const send = (code: number, body: unknown): void => {
        res.writeHead(code, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(body))
      }
      if (req.headers.authorization !== 'Bearer k-owner') return send(401, { error: 'bad key' })
      if (req.method === 'GET' && req.url === '/v1/state') return send(200, stateOf(cards, recent, stateSeq))
      if (req.method === 'GET' && req.url?.startsWith('/v1/stream')) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
        res.write('id: 0\nevent: hello\ndata: {}\n\n') // 首块冲刷响应头（Node http 不 write 不发送）
        const sock = { write: (s: string) => res.write(s) }
        sse.sockets.push(sock)
        res.on('close', () => { const i = sse.sockets.indexOf(sock); if (i >= 0) sse.sockets.splice(i, 1) })
        return
      }
      send(404, { error: 'not found' })
    })
    server.listen(0, '127.0.0.1', () => resolve({ server, port: (server.address() as { port: number }).port }))
  })

  const tmp = mkdtempSync(join(tmpdir(), 'aiisland-extdec-'))
  const logFile = join(tmp, 'decisions.jsonl')
  const log = new DecisionLog(logFile)
  const health = new RuleHealth(tmp)
  await health.load()
  const cadenceCalls: string[] = []
  const settle = (s: SuperCardSettled): void => recordExternalSettle({ log, health, cadence: { observeDecision: (r) => cadenceCalls.push(r) } }, 'autoloop', s)

  const provider = new AutoloopProvider({
    fetchImpl: (url, init) => globalThis.fetch(url, init),
    spawnImpl: async () => ({ code: 127, stdout: '', stderr: 'not installed' }),
    homeDir: join(tmp, 'home')
  })
  const dedupe = new SuperDecisionDedupe()
  provider.on('card-settled', (s: SuperCardSettled) => { if (dedupe.mark('autoloop', s.cardId)) settle(s) })
  provider.configure({ enabled: true, url: `http://127.0.0.1:${hub.port}`, ownerKey: 'k-owner', pollMs: 60 })
  await provider.pollOnce()
  ok(await waitFor('SSE 建流', () => provider.status().live), 'SSE 流连上（live=true）')
  // 追赶窗口（after=0 的重放只推进水位）：等窗口过掉再推"实时"事实
  await sleep(2200)

  const sendFact = (seq: number, fact: Record<string, unknown>): void => {
    sse.sockets[sse.sockets.length - 1]?.write(`id: ${seq}\nevent: fact\ndata: ${JSON.stringify({ ...fact, seq })}\n\n`)
  }
  // 外部通道（飞书）answer ask 卡 7
  sendFact(2, { version: 1, at: Date.now(), type: 'answer', changes: [{ table: 'cards', key: '7', row: { id: 7, state: 'decided', rule: '订单', lane: '#7', by: 'ou_feishu_abcd', choice: 1, answer: null, options: '["快递","自提"]', decided_at: '2026-11-28T11:00:00.000+08:00', created_at: '2026-11-28T10:00:00.000+08:00' } }] })
  ok(await waitFor('外部拍板入账', () => logLines(logFile).length === 1), '外部 answer fact → 裁决日志恰一行')
  {
    const r = logLines(logFile)[0]
    ok(r.provider === 'autoloop' && r.rule === '订单' && r.cardId === 7 && r.action === 'answer', 'provider/rule/cardId/action 正确')
    ok(r.channel === 'external' && r.by === 'ou_feishu_abcd', 'channel=external + by 记录通道身份（WP-15）')
    ok(r.choiceText === '自提' && r.choice === 1 && r.text === undefined, 'choiceText 取上游选项文本、无自由文本时无 text')
    ok(typeof r.latencyMs === 'number' && (r.latencyMs as number) > 0, 'latencyMs（卡片创建→裁决）入账')
    ok(cadenceCalls.includes('订单'), '记忆回写节奏 observeDecision 被通知')
  }
  ok(await waitFor('健康分签收入账', () => (health.weeklyOf('订单')[0]?.accepted ?? 0) === 1), 'ruleHealth.accepted +1（外部拍板同权重）')

  // 同一张卡的第二次迁移事实（重复/乱序重放）→ 不双计
  const afterFirst = logLines(logFile).length
  sendFact(3, { version: 1, at: Date.now(), type: 'resolve', changes: [{ table: 'cards', key: '7', row: { id: 7, state: 'closed', rule: '订单', by: '本人', result: '改主意' } }] })
  await sleep(400)
  ok(logLines(logFile).length === afterFirst, '同一 cardId 的再次迁移不重复入账（幂等集）')

  // 岛内已拍板（IPC/MCP 路径先 mark）→ 外部迁移事件不再入账
  ok(dedupe.mark('autoloop', 8) === true, '岛内拍板路径先 mark 卡 8')
  sendFact(4, { version: 1, at: Date.now(), type: 'answer', changes: [{ table: 'cards', key: '8', row: { id: 8, state: 'closed', rule: '订单', by: '本人', result: '已处理', answer: '看过了' } }] })
  await sleep(400)
  ok(logLines(logFile).length === afterFirst, '岛内已拍板的卡，外部迁移事件不再入账（去重与 IPC/MCP 共享）')

  // owner resolve（岛外另一个 owner 客户端，岛未发起）→ 入账 action=resolve、健康分 rejected
  sendFact(5, { version: 1, at: Date.now(), type: 'resolve', changes: [{ table: 'cards', key: '9', row: { id: 9, state: 'closed', rule: '订单', by: '本人', result: '无需决定' } }] })
  ok(await waitFor('owner resolve 入账', () => logLines(logFile).length === afterFirst + 1), '岛外 owner resolve → 裁决日志新增一行')
  {
    const r = logLines(logFile).at(-1)!
    ok(r.action === 'resolve' && r.channel === 'external' && r.by === '本人' && r.text === '无需决定', 'action=resolve、by=本人、text=处理说明')
  }
  ok(await waitFor('健康分拒绝入账', () => (health.weeklyOf('订单')[0]?.rejected ?? 0) === 1), 'ruleHealth.rejected +1')

  // 无 by 字段的迁移 → channel 仍为 external 兜底（不虚构通道身份）
  sendFact(6, { version: 1, at: Date.now(), type: 'resolve', changes: [{ table: 'cards', key: '10', row: { id: 10, state: 'closed', rule: '订单', result: '清理' } }] })
  ok(await waitFor('无 by 兜底入账', () => logLines(logFile).length === afterFirst + 2), '无 by 字段的事实 → 仍入账')
  {
    const r = logLines(logFile).at(-1)!
    ok(r.channel === 'external' && r.by === undefined, 'channel=external 兜底、不虚构 by')
  }
  ok((health.weeklyOf('订单')[0]?.rejected ?? 0) === 2, '健康分 rejected 累计 2')

  // 追赶窗口内的历史重放（after=0 全量重放）不入账：新实例连上后收到的旧 seq 事实被窗口拦住
  {
    const p2 = new AutoloopProvider({
      fetchImpl: (url, init) => globalThis.fetch(url, init),
      spawnImpl: async () => ({ code: 127, stdout: '', stderr: '' }),
      homeDir: join(tmp, 'home')
    })
    const d2 = new SuperDecisionDedupe()
    p2.on('card-settled', (s: SuperCardSettled) => { if (d2.mark('autoloop', s.cardId)) settle(s) })
    p2.configure({ enabled: true, url: `http://127.0.0.1:${hub.port}`, ownerKey: 'k-owner', pollMs: 60 })
    // 不等追赶窗口：立刻推"实时"事实（实为追赶期重放）
    await sleep(300)
    if (sse.sockets.length) sse.sockets[sse.sockets.length - 1]?.write(`id: 99\nevent: fact\ndata: ${JSON.stringify({ version: 1, seq: 99, at: Date.now(), type: 'answer', changes: [{ table: 'cards', key: '77', row: { id: 77, state: 'decided', rule: '订单', by: 'ou_replay' } }] })}\n\n`)
    await sleep(500)
    ok(logLines(logFile).length === afterFirst + 2, '追赶窗口内的重放事实不入账（岛离线期间迁移不回溯）')
    p2.stop()
  }
  provider.stop()
  await sleep(100)

  // ===== 4. recentCards 轮询兜底（SSE 不可用） =====
  console.log('[4] recentCards 轮询兜底（SSE 缺席）')
  {
    let seq4 = 5
    let cards4 = [openAsk(21, '订单'), openNotice(22, '订单'), openAsk(23, '订单')]
    let recent4: Record<string, unknown>[] = []
    const hub4 = await new Promise<{ server: Server; port: number }>((resolve) => {
      const server = createServer((req, res) => {
        const send = (code: number, body: unknown): void => {
          res.writeHead(code, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(body))
        }
        if (req.headers.authorization !== 'Bearer k-owner') return send(401, { error: 'bad key' })
        if (req.method === 'GET' && req.url === '/v1/state') return send(200, stateOf(cards4, recent4, seq4))
        if (req.method === 'GET' && req.url?.startsWith('/v1/stream')) return send(500, { error: 'no stream' }) // SSE 不可用
        send(404, { error: 'not found' })
      })
      server.listen(0, '127.0.0.1', () => resolve({ server, port: (server.address() as { port: number }).port }))
    })
    const log4 = new DecisionLog(join(tmp, 'decisions-poll.jsonl'))
    const health4 = new RuleHealth(join(tmp, 'poll-health'))
    await health4.load()
    const p = new AutoloopProvider({
      id: 'auto2',
      fetchImpl: (url, init) => globalThis.fetch(url, init),
      spawnImpl: async () => ({ code: 127, stdout: '', stderr: '' }),
      homeDir: join(tmp, 'home')
    })
    const d = new SuperDecisionDedupe()
    p.on('card-settled', (s: SuperCardSettled) => { if (d.mark('auto2', s.cardId)) recordExternalSettle({ log: log4, health: health4 }, 'auto2', s) })
    p.configure({ enabled: true, url: `http://127.0.0.1:${hub4.port}`, ownerKey: 'k-owner', pollMs: 60 })
    await p.pollOnce()
    ok(p.status().live === false, 'SSE 不可用 → live=false（轮询兜底生效）')
    // 三张卡在岛眼皮底下被外部结案：21 通道 answer ask、22 通道 answer notice（closed+通道 by）、23 owner resolve
    cards4 = []
    recent4 = [
      { id: 21, kind: 'ask', state: 'decided', rule: '订单', lane: '', by: 'ou_fei2', choice: 0, answer: null, result: null, options: ['a', 'b'], createdAt: '2026-11-28T10:00:00.000+08:00', decidedAt: '2026-11-28T11:05:00.000+08:00' },
      { id: 22, kind: 'notice', state: 'closed', rule: '订单', lane: '', by: 'ou_fei3', choice: null, answer: '看过了', result: '已处理', options: [], createdAt: '2026-11-28T10:00:00.000+08:00', decidedAt: '2026-11-28T11:06:00.000+08:00' },
      { id: 23, kind: 'ask', state: 'closed', rule: '订单', lane: '', by: '本人', choice: null, answer: null, result: '无需决定', options: ['a', 'b'], createdAt: '2026-11-28T10:00:00.000+08:00', decidedAt: '2026-11-28T11:07:00.000+08:00' }
    ]
    seq4 = 6
    await p.pollOnce()
    ok(await waitFor('轮询迁移入账 3 行', () => logLines(join(tmp, 'decisions-poll.jsonl')).length === 3), 'recentCards 迁移 → 3 张卡各入账一行')
    {
      const rows = logLines(join(tmp, 'decisions-poll.jsonl'))
      const r21 = rows.find((r) => r.cardId === 21)!
      ok(r21.action === 'answer' && r21.channel === 'external' && r21.by === 'ou_fei2' && r21.choiceText === 'a', 'ask 被通道 answer（decided）→ action=answer + 选项文本')
      const r22 = rows.find((r) => r.cardId === 22)!
      ok(r22.action === 'answer' && r22.text === '看过了', 'notice 被通道处理（closed+通道 by，resolve 端点仅 owner 可调）→ 映射 answer、text 取 answer 而非"已处理"')
      const r23 = rows.find((r) => r.cardId === 23)!
      ok(r23.action === 'resolve' && r23.by === '本人' && r23.text === '无需决定', 'closed+by=本人 → resolve、text 取 result')
      ok(rows.every((r) => r.provider === 'auto2'), 'provider id 透传')
    }
    ok((health4.weeklyOf('订单')[0]?.accepted ?? 0) === 2 && (health4.weeklyOf('订单')[0]?.rejected ?? 0) === 1, '健康分 accepted+2 / rejected+1（14 天签收率不再低估）')
    // 再拉一次（状态未变）：prevOpen 已刷新、幂等集已记 → 不重复入账
    await p.pollOnce()
    await sleep(200)
    ok(logLines(join(tmp, 'decisions-poll.jsonl')).length === 3, '状态未变的再次轮询不重复入账')
    // 群发新卡在岛离线期间结案（岛从未见过它 open）→ 不回溯补账
    cards4 = []
    recent4 = [...recent4, { id: 99, kind: 'ask', state: 'decided', rule: '订单', by: 'ou_x', choice: 0, options: ['a', 'b'], createdAt: '2026-11-28T09:00:00.000+08:00', decidedAt: '2026-11-28T09:30:00.000+08:00' }]
    seq4 = 7
    await p.pollOnce()
    await sleep(200)
    ok(logLines(join(tmp, 'decisions-poll.jsonl')).length === 3, '岛没亲眼见过 open 的卡不补账（离线期间迁移不回溯）')
    p.stop()
    ;(hub4.server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.()
    hub4.server.close()
  }
  ;(hub.server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.()
  hub.server.close()

  console.log(failed === 0 ? '\n全部通过。' : `\n${failed} 条断言失败。`)
  process.exit(failed === 0 ? 0 : 1)
}

void run().catch((e) => { console.error(e); process.exit(1) })
