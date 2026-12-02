// M3 主进程纯逻辑：裁决日志 / 事实黑匣子 / 健康分 / 领域包归一化。临时目录夹具，零网络。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DecisionLog } from '../src/main/super/decision-log.ts'
import { FactJournal } from '../src/main/super/fact-journal.ts'
import { RuleHealth, score, weekly } from '../src/main/super/rule-health.ts'
import { DomainPackRegistry, normalizePack } from '../src/main/super/domain-packs.ts'

const root = mkdtempSync(join(tmpdir(), 'island-m3-'))
try {
  // ===== WP-5 裁决日志 =====
  const log = new DecisionLog(join(root, 'super', 'decisions.jsonl'), () => 1000)
  await log.append({ provider: 'autoloop', rule: '回归', cardId: 1, action: 'answer', choice: 0, choiceText: '采纳', latencyMs: 42 })
  await log.append({ provider: 'autoloop', rule: '回归', cardId: 2, action: 'resolve', text: '无需决定' })
  await log.append({ provider: 'autoloop', rule: '雷达', cardId: 3, action: 'answer', text: '先别删' })
  const page = await log.page(undefined, 2)
  assert.equal(page.length, 2); assert.equal(page[0].cardId, 3, '倒序：最新在前')
  assert.equal((await log.page('回归')).length, 2)
  const recent = await log.recent('回归', 1)
  assert.equal(recent[0].cardId, 2, 'recent 取最近 N 条且保持时间正序')
  assert.equal(readFileSync(join(root, 'super', 'decisions.jsonl'), 'utf8').split('\n').filter(Boolean).length, 3)
  // 多实例同名规则：page/recent 按 provider 隔离
  await log.append({ provider: 'office', rule: '回归', cardId: 9, action: 'answer', choice: 1 })
  assert.equal((await log.page('回归', 10, 'office')).length, 1, 'page 按 provider 过滤')
  assert.ok((await log.recent('回归', 10, 'autoloop')).every((d) => d.provider === 'autoloop'), 'recent 按 provider 过滤')
  // 坏行跳过不抛
  writeFileSync(join(root, 'super', 'bad.jsonl'), '{oops\n', 'utf8')
  // 轮转：活跃文件超限 → 归档；跨归档查询仍完整；归档保留数受限
  const rotDir = join(root, 'rot')
  const rot = new DecisionLog(join(rotDir, 'decisions.jsonl'), () => 2000, { maxBytes: 200, maxArchives: 2 })
  for (let i = 0; i < 8; i++) await rot.append({ provider: 'autoloop', rule: '回归', cardId: i, action: 'answer' })
  const rotFiles = readdirSync(rotDir)
  const archives = rotFiles.filter((f) => f.startsWith('decisions.') && f.endsWith('.jsonl') && f !== 'decisions.jsonl')
  assert.ok(archives.length >= 1, '超限后生成归档文件')
  assert.ok(archives.length <= 2, '归档保留数受限（maxArchives）')
  assert.equal((await rot.page(undefined, 100)).length, 8, '跨活跃文件+归档查询不丢记录')

  // ===== WP-8 黑匣子 =====
  const journal = new FactJournal()
  journal.push('autoloop', { seq: 1, type: 'started', at: 1, rule: '回归' })
  journal.push('autoloop', { seq: 1, type: 'started', at: 1, rule: '回归' }) // 去重
  journal.push('autoloop', { seq: 2, type: 'finish', at: 2, rule: '回归' })
  journal.push('demo', { seq: 1, type: 'started', at: 3, rule: '早报' }) // 跨 provider 同 seq 不撞
  assert.equal(journal.size, 3)
  assert.deepEqual(journal.query({ types: ['started'] }).map((f) => f.rule), ['早报', '回归'], '倒序')
  assert.equal(journal.query({ rule: '回归', limit: 1 }).length, 1)
  journal.push('office', { seq: 1, type: 'finish', at: 4, rule: '早报' })
  assert.equal(journal.query({ provider: 'office' }).length, 1, 'provider 过滤（多实例同 seq 不混）')
  for (let i = 0; i < 2100; i++) journal.push('p', { seq: i + 10, type: 'tick', at: i })
  assert.ok(journal.size <= 2000, '环形封顶 2000')

  // 持久化：重启读回、provider 命名空间保留、坏行跳过、轮转与归档上限
  const factDir = join(root, 'facts')
  const j1 = new FactJournal({ dir: factDir, now: () => 5000 })
  j1.push('autoloop', { seq: 1, type: 'started', at: 1, rule: '回归' })
  j1.push('autoloop', { seq: 2, type: 'finish', at: 2, rule: '回归' })
  j1.push('office', { seq: 1, type: 'finish', at: 3, rule: '巡检' })
  await j1.flush()
  const j2 = new FactJournal({ dir: factDir })
  await j2.load()
  assert.equal(j2.query().length, 3, '重启后从磁盘读回事实')
  assert.equal(j2.query({ provider: 'office' }).length, 1, '读回保留 provider 命名空间')
  assert.equal(readFileSync(join(factDir, 'facts.jsonl'), 'utf8').split('\n').filter(Boolean).length, 3, '读回事实不重复写盘')
  writeFileSync(join(factDir, 'facts.jsonl'), readFileSync(join(factDir, 'facts.jsonl'), 'utf8') + '{bad line\n', 'utf8')
  const j3 = new FactJournal({ dir: factDir })
  await j3.load()
  assert.equal(j3.query().length, 3, '坏行被跳过且不影响其余事实')
  const factRotDir = join(root, 'facts-rot')
  const jr = new FactJournal({ dir: factRotDir, now: () => 6000, maxBytes: 300, maxArchives: 2 })
  for (let i = 1; i <= 13; i++) jr.push('autoloop', { seq: i, type: 'tick', at: i })
  await jr.flush()
  const factArchives = readdirSync(factRotDir).filter((f) => f.startsWith('facts.') && f.endsWith('.jsonl') && f !== 'facts.jsonl')
  assert.ok(factArchives.length >= 1 && factArchives.length <= 2, '事实日志轮转且归档保留受限')
  const jr2 = new FactJournal({ dir: factRotDir })
  await jr2.load()
  assert.ok(jr2.query().length > 0 && jr2.query()[0].seq === 13, '轮转后重启仍能读到最新事实')

  // ===== WP-7 健康分（表驱动：spec 边界：全 nothing / 零成本多签收 / verify fail）=====
  const day = (d: string, over: Partial<import('../src/main/super/rule-health.ts').RuleDay> = {}) =>
    ({ day: d, rule: 'r', done: 0, nothing: 0, cancelled: 0, tokens: null, cost: null, accepted: 0, rejected: 0, asks: 0, retries: 0, ...over })
  const now = Date.parse('2026-11-27T00:00:00Z')
  const allNothing = score([day('2026-11-26', { nothing: 5 })], now)
  assert.equal(allNothing.successRate14d, 0); assert.ok(allNothing.flags.includes('7 天无成功')); assert.equal(allNothing.grade, 'C')
  const good = score([day('2026-11-26', { done: 9, nothing: 1, accepted: 5, cost: 0 })], now, 1)
  assert.equal(good.grade, 'A'); assert.equal(good.costPerAccepted14d, 0)
  const verifyFail = score([day('2026-11-26', { done: 10 })], now, 0.5)
  assert.ok(verifyFail.flags.includes('验证未全过')); assert.equal(verifyFail.grade, 'B', 'success≥0.7 但验证差 → B（A 需 verify≥0.95）')
  const dying = score([day('2026-11-01', { done: 3 })], now) // 14 天外
  assert.equal(dying.grade, 'C'); assert.equal(dying.daysSinceLastSuccess, 26)
  const noisy = score([day('2026-11-26', { done: 4, asks: 5, retries: 2 })], now)
  assert.ok(noisy.flags.includes('每产出打断 >0.8')); assert.ok(noisy.flags.includes('重试率 >0.3'))
  const wk = weekly([day('2026-11-24', { done: 2, accepted: 1 }), day('2026-11-26', { done: 1 })], now)
  assert.equal(wk.length, 1); assert.equal(wk[0].done, 3)
  // ===== WP-7 周聚合（weekly 纯函数）：跨周按 UTC 周一分桶、升序、字段求和、cost null 并入 0 =====
  // 2026-11-23 是周一：23/24 属于 week 2026-11-23；11-17/11-22 属于 week 2026-11-16
  const wkCross = weekly([
    day('2026-11-17', { done: 1, nothing: 2, cancelled: 1, accepted: 3, rejected: 1, cost: 0.5 }),
    day('2026-11-22', { done: 1, cost: 0.25 }),
    day('2026-11-23', { done: 4, accepted: 2, cost: 0.1 }),
    day('2026-11-24', { done: 1, rejected: 2, cost: null })
  ], now)
  assert.equal(wkCross.length, 2, '按自然周分两桶')
  assert.equal(wkCross[0].week, '2026-11-16'); assert.equal(wkCross[1].week, '2026-11-23', '按周升序')
  assert.equal(wkCross[0].done, 2); assert.equal(wkCross[0].nothing, 2); assert.equal(wkCross[0].cancelled, 1)
  assert.equal(wkCross[0].accepted, 3); assert.equal(wkCross[0].rejected, 1)
  assert.ok(Math.abs(wkCross[0].cost - 0.75) < 1e-9, 'cost 求和')
  assert.equal(wkCross[1].done, 5); assert.equal(wkCross[1].accepted, 2); assert.equal(wkCross[1].rejected, 2)
  assert.ok(Math.abs(wkCross[1].cost - 0.1) < 1e-9, 'cost null 的行并入 0 不抛')
  assert.equal(weekly([], now).length, 0, '空 days 空桶')
  // 类实例：重启不重复计数
  const health = new RuleHealth(join(root, 'super'))
  await health.load()
  const hItem = (runId: number): import('../src/shared/protocol.ts').SuperHistoryItem => ({ id: `autoloop:${runId}`, provider: 'autoloop', runId, rule: '回归', agent: 'claude', outcome: 'done', finishedAt: now, summary: null, tokens: 10, costUsd: 0.01, link: null, session: null })
  health.ingest([hItem(1), hItem(2)])
  health.ingest([hItem(1), hItem(3)])
  assert.deepEqual(health.score('回归').successRate14d, 1, '重复 runId 只入账一次')
  health.decide('回归', 'answer')
  // WP-7 补真：ask 打断与重试从真实快照入账（同卡去重、notice 不计、provider 命名空间）
  health.ingestAsks([
    { provider: 'autoloop', cardId: 1, kind: 'ask', rule: '回归' },
    { provider: 'autoloop', cardId: 1, kind: 'ask', rule: '回归' }, // 同一张卡多次快照只算一次
    { provider: 'autoloop', cardId: 2, kind: 'notice', rule: '回归' }, // notice 不是决策，不计打断
    { provider: 'office', cardId: 1, kind: 'ask', rule: '回归' } // 另一实例同 native id 仍独立计数
  ])
  health.ingestWork([
    { provider: 'autoloop', runId: 9, rule: '回归', attempts: 2 },
    { provider: 'autoloop', runId: 9, rule: '回归', attempts: 3 }, // 增量 1（同一轮多次重试都算）
    { provider: 'office', runId: 9, rule: '回归', attempts: 1 } // 跨实例同号不混
  ])
  const sc = health.score('回归')
  assert.ok(Math.abs(sc.askPerOutcome - 2 / 3) < 1e-9, 'askPerOutcome 用真实打断数（3 个终态：2 张 ask）')
  assert.ok(Math.abs(sc.retryRate14d - 4 / 3) < 1e-9, 'retryRate 用增量 attempts（本机 2+1 与远程 1 各自累加 = 4）')
  // 启动早期 decide 不被异步 load 覆盖：未 ready 时排队到水合完成
  const early = new RuleHealth(join(root, 'super-early'))
  early.decide('早报', 'answer')
  await early.ensureLoaded()
  await new Promise((r) => setImmediate(r))
  assert.equal(early.weeklyOf('早报').at(-1)?.accepted, 1, 'load 前 decide 排队入账（不被加载覆盖）')
  // WP-7/WP-15 类实例方法：weeklyOf（super-health.weekly 数据源）与 costOfDays（静默窗战报花费归因）。
  // ingest 按"入账日"（实例 now）落桶，测试里推进时钟分别落在两个自然周（2026-11-16 / 2026-11-23 都是周一）。
  const hItem2 = (runId: number): import('../src/shared/protocol.ts').SuperHistoryItem =>
    ({ id: `autoloop:${runId}`, provider: 'autoloop', runId, rule: '回归', agent: 'claude', outcome: 'done', finishedAt: clock, summary: null, tokens: 10, costUsd: 0.01, link: null, session: null })
  let clock = Date.parse('2026-11-17T12:00:00Z')
  const health2 = new RuleHealth(join(root, 'super2'), () => clock)
  await health2.load()
  health2.ingest([hItem2(1)])
  clock = Date.parse('2026-11-18T12:00:00Z'); health2.ingest([hItem2(2)])
  clock = Date.parse('2026-11-23T12:00:00Z'); health2.ingest([hItem2(3)])
  clock = Date.parse('2026-11-24T12:00:00Z'); health2.ingest([hItem2(4)])
  const wkOf = health2.weeklyOf('回归')
  assert.equal(wkOf.length, 2, 'weeklyOf 两周两桶')
  assert.equal(wkOf[0].week, '2026-11-16'); assert.equal(wkOf[0].done, 2)
  assert.equal(wkOf[1].week, '2026-11-23'); assert.equal(wkOf[1].done, 2)
  assert.equal(health2.weeklyOf('没有数据').length, 0, '无数据规则空数组')
  // costOfDays：覆盖日键内、限指定规则的花费合计；无任何花费数据 → null（"若可得"）
  assert.ok(Math.abs(health2.costOfDays(['回归'], '2026-11-23', '2026-11-24')! - 0.02) < 1e-9, '窗口内合计')
  assert.ok(Math.abs(health2.costOfDays(['回归'], '2026-11-16', '2026-11-27')! - 0.04) < 1e-9, '跨窗全量')
  assert.equal(health2.costOfDays(['回归'], '2026-11-25', '2026-11-26'), null, '窗外无数据 → null')
  assert.equal(health2.costOfDays(['别的规则'], '2026-11-16', '2026-11-27'), null, '规则不沾 → null')
  assert.ok(Math.abs(health2.costOfDays(['回归', '别的规则'], '2026-11-23', '2026-11-24')! - 0.02) < 1e-9, '多规则取交集内的数据')

  // ===== WP-19 领域包归一化 =====
  const goodPack = { id: 't1', label: '测试包', version: 1, verifyPresets: [{ id: 'p', label: '预设', commands: ['echo hi'] }], chainTemplates: [{ id: 't', label: '模板', rule: { name: 'x', when: { cron: '0 9 * * *' }, to: 'claude' } }] }
  assert.equal(normalizePack(goodPack)?.id, 't1')
  assert.equal(normalizePack({ ...goodPack, id: 'BAD ID' }), null, 'id 大写拒绝')
  assert.equal(normalizePack({ ...goodPack, verifyPresets: [] })?.id, 't1', '空预设合法（允许只有模板的包）')
  assert.equal(normalizePack({ ...goodPack, version: 2 }), null)
  assert.equal(normalizePack('nope'), null)
  const seeded = normalizePack({ ...goodPack, planSeeds: [{ id: 's', label: '守夜', requirement: '每晚检查报告' }, { id: '', label: '坏', requirement: 'x' }] })
  assert.equal(seeded?.planSeeds?.length, 1, 'planSeeds 归一化保留合法项')
  assert.equal(seeded?.planSeeds?.[0].requirement, '每晚检查报告')
  const packsDir = join(root, 'packs'); mkdirSync(join(packsDir, 'nested'), { recursive: true })
  writeFileSync(join(packsDir, 'good.json'), JSON.stringify(goodPack))
  writeFileSync(join(packsDir, 'bad.json'), '{broken')
  const reg = new DomainPackRegistry(packsDir, join(root, 'user-packs'), join(root, 'super', 'packs.json'))
  await reg.load()
  const listed = await reg.list()
  assert.deepEqual(listed.map((p) => p.id), ['t1'], '坏包跳过')
  await reg.setEnabled('t1', false)
  assert.equal(reg.enabled(await reg.list()).length, 0)
  const reg2 = new DomainPackRegistry(packsDir, join(root, 'user-packs'), join(root, 'super', 'packs.json'))
  await reg2.load()
  assert.equal(reg2.enabled(await reg2.list()).length, 0, '装卸状态持久')
  console.log('通过：M3 纯逻辑（裁决日志/黑匣子/健康分边界/领域包归一化与装卸持久）。')
} finally { rmSync(root, { recursive: true, force: true }) }
