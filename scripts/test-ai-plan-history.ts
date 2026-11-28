// AI 编排会话历史数据层（src/main/super/ai-plan-history.ts）离线测试：临时目录夹具，不触碰真实 userData。
// 覆盖：start/update 全路径、环形 50 条上限、requirement/agent 校验、update 只收终态、
// 已终态幂等不覆盖、planText 候选持久化（running 可挂/覆盖、64KB 截断、终态不可改写、落盘回读）、
// 坏 JSON 容错、未知 status 归 failed、tmp+rename 落盘、at 倒序列表。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AI_PLAN_HISTORY_LIMITS, AiPlanHistoryStore } from '../src/main/super/ai-plan-history.ts'

const fixture = mkdtempSync(join(tmpdir(), 'island-ai-plan-history-'))
try {
  let tick = 1_700_000_000_000
  const now = (): number => (tick += 1000)

  // —— start/update 全路径 ——
  const store = new AiPlanHistoryStore(join(fixture, 'super', 'ai-plan-history.json'), { now })
  store.load()
  assert.deepEqual(store.list(), [], '新库 load 后应为空表')
  assert.equal(store.start({ requirement: '   ', agent: 'claude' }).ok, false, '空需求应被拒绝')
  assert.equal(store.start({ requirement: '每晚检查提交', agent: 'gpt' }).ok, false, '未知 agent 应被拒绝')
  const a = store.start({ requirement: '  每晚 22 点检查仓库提交  ', agent: 'claude' })
  assert.ok(a.ok && a.session, '第一条会话应记录成功')
  assert.match(a.session!.id, /^aph-\d+-[0-9a-f]{4}$/, 'id 形如 aph-<毫秒时间戳>-<4 位随机>')
  assert.equal(a.session!.requirement, '每晚 22 点检查仓库提交', '需求去首尾空白')
  assert.equal(a.session!.status, 'running', '新会话从 running 开始')
  const b = store.start({ requirement: '仿真失败自动分诊', agent: 'codex' })
  assert.ok(b.ok && b.session, '第二条会话应记录成功')
  const saved = store.update(a.session!.id, { status: 'saved', ruleName: '晚提交摘要', rationale: '定时触发+只读检查' })
  assert.ok(saved.ok && saved.session, '终态更新应成功')
  assert.equal(saved.session!.status, 'saved', '终态应为 saved')
  assert.equal(saved.session!.ruleName, '晚提交摘要', 'ruleName 应随更新写入')
  assert.equal(store.update(b.session!.id, { status: 'running' }).ok, false, 'running 不是终态，应被拒绝')
  assert.equal(store.update('aph-0-0000', { status: 'failed' }).ok, false, '不存在的 id 应失败')
  assert.equal(store.update(saved.session!.id, { status: 'failed' }).ok, true, '已终态再更新应幂等成功')
  assert.equal(store.list().find((s) => s.id === saved.session!.id)!.status, 'saved', '已终态会话不被覆盖')
  assert.deepEqual(store.list().map((s) => s.id), [b.session!.id, a.session!.id], '列表按 at 倒序（最新的在前）')
  console.log('通过：start/update 全路径，终态只收 saved/discarded/failed，已终态幂等不覆盖。')

  // —— planText 候选持久化：running 态挂 plan 原文（64KB 截断保护），终态不可改写，落盘回读仍在 ——
  const cStore = new AiPlanHistoryStore(join(fixture, 'plan-text.json'), { now })
  cStore.load()
  const c = cStore.start({ requirement: '带候选的会话', agent: 'claude' })
  assert.ok(c.ok && c.session, 'planText 用例会话应记录成功')
  const emptyPlan = cStore.update(c.session!.id, { planText: '   ' })
  assert.ok(emptyPlan.ok && emptyPlan.session!.planText === undefined, '空白 planText 视为没变化，不写入')
  const attach = cStore.update(c.session!.id, { planText: '{"rationale":"定时触发"}' })
  assert.ok(attach.ok && attach.session, '候选态产生时挂 plan 应成功')
  assert.equal(attach.session!.status, 'running', '挂 plan 不改变 running 状态')
  assert.equal(attach.session!.planText, '{"rationale":"定时触发"}', 'plan 原文随会话存下')
  const big = 'x'.repeat(AI_PLAN_HISTORY_LIMITS.planTextMax + 4096)
  const attachBig = cStore.update(c.session!.id, { planText: big })
  assert.ok(attachBig.ok && attachBig.session, '修复轮产出新候选覆盖旧候选应成功')
  assert.equal(attachBig.session!.planText!.length, AI_PLAN_HISTORY_LIMITS.planTextMax, '超长 plan 原文按 64KB 上限截断')
  assert.equal(cStore.update(c.session!.id, { status: 'running' }).ok, false, '显式 status=running 仍被拒绝（挂 plan 走不带 status 的路径）')
  const savedPlan = cStore.update(c.session!.id, { status: 'saved', ruleName: '晚提交摘要' })
  assert.ok(savedPlan.ok && savedPlan.session!.status === 'saved', '带候选的会话照常推进终态')
  assert.equal(savedPlan.session!.planText!.length, AI_PLAN_HISTORY_LIMITS.planTextMax, '终态保留已挂的 plan 原文')
  const afterTerminal = cStore.update(c.session!.id, { planText: 'later-candidate' })
  assert.ok(afterTerminal.ok, '已终态再挂 plan 幂等成功（不抛错）')
  assert.equal(afterTerminal.session!.planText!.length, AI_PLAN_HISTORY_LIMITS.planTextMax, '已终态的 plan 原文不被覆盖')
  const reloaded = new AiPlanHistoryStore(join(fixture, 'plan-text.json'), { now })
  reloaded.load()
  const hit = reloaded.list().find((s) => s.id === c.session!.id)
  assert.ok(hit && hit.planText && hit.planText.length === AI_PLAN_HISTORY_LIMITS.planTextMax, 'plan 原文落盘并随 load 回读（截断后形状一致）')
  console.log('通过：planText 候选持久化——running 可挂/覆盖、64KB 截断、终态不可改写、落盘回读仍在。')

  // —— 环形上限：第 51 条挤掉最旧 ——
  tick = 2_000_000_000_000
  const ring = new AiPlanHistoryStore(join(fixture, 'ring.json'), { now })
  ring.load()
  for (let i = 0; i < AI_PLAN_HISTORY_LIMITS.sessionsMax; i++) {
    assert.ok(ring.start({ requirement: `会话 ${i}`, agent: 'claude' }).ok, `第 ${i + 1} 条应记录成功`)
  }
  const overflow = ring.start({ requirement: '第 51 条', agent: 'claude' })
  assert.ok(overflow.ok, '第 51 条仍应成功（环形丢最旧，不拒绝）')
  assert.equal(ring.list().length, AI_PLAN_HISTORY_LIMITS.sessionsMax, '库存恒为 50 条')
  assert.equal(ring.list()[0].requirement, '第 51 条', '最新的在最前')
  assert.equal(ring.list().at(-1)!.requirement, '会话 1', '最旧的「会话 0」已被挤出')
  console.log('通过：环形上限 50 条，超出丢最旧而不是拒绝。')

  // —— requirement/planText 截断 + load 容错（坏 JSON / 坏条目 / 未知 status 归 failed）——
  const raw = {
    version: 1,
    sessions: [
      { id: 'aph-1-aaaa', at: 1, requirement: 'x'.repeat(AI_PLAN_HISTORY_LIMITS.requirementMax + 100), agent: 'claude', status: 'saved', ruleName: 'r1' },
      { id: 'aph-2-bbbb', at: 2, requirement: '缺 agent 的条目' },
      { id: 'aph-3-cccc', at: 3, requirement: '进程崩了的会话', agent: 'codex', status: 'running' },
      { id: 'aph-4-dddd', at: 4, requirement: '', agent: 'claude' },
      { id: 'aph-5-eeee', at: 5, requirement: '带候选原文的崩溃会话', agent: 'claude', status: 'running', planText: 'p'.repeat(AI_PLAN_HISTORY_LIMITS.planTextMax + 10) },
      'not-an-object'
    ]
  }
  writeFileSync(join(fixture, 'messy.json'), JSON.stringify(raw), 'utf8')
  const messy = new AiPlanHistoryStore(join(fixture, 'messy.json'), { now })
  messy.load()
  const messyList = messy.list()
  assert.equal(messyList.length, 3, '坏条目（缺 agent / 空 requirement / 非对象）应被逐条跳过')
  assert.equal(messyList[0].status, 'failed', '残留 running（进程崩溃）载入后归为 failed')
  assert.equal(messyList[0].planText!.length, AI_PLAN_HISTORY_LIMITS.planTextMax, '超长 plan 原文载入时按上限截断保留')
  assert.equal(messyList[1].status, 'failed', '残留 running（无候选）载入后归为 failed')
  assert.equal(messyList[2].status, 'saved', '合法终态原样保留')
  assert.equal(messyList[2].requirement.length, AI_PLAN_HISTORY_LIMITS.requirementMax, '超长需求按上限截断')
  writeFileSync(join(fixture, 'broken.json'), '{not json', 'utf8')
  const broken = new AiPlanHistoryStore(join(fixture, 'broken.json'), { now })
  broken.load()
  assert.deepEqual(broken.list(), [], '坏 JSON 载入应为空表且不抛错')
  assert.ok(broken.start({ requirement: '坏库后的第一条', agent: 'claude' }).ok, '坏库后仍可写入')
  const persisted = JSON.parse(readFileSync(join(fixture, 'broken.json'), 'utf8'))
  assert.equal(persisted.version, 1, '落盘文件带 version:1')
  assert.equal(persisted.sessions.length, 1, '落盘文件只含内存中的合法会话')
  console.log('通过：载入容错（坏 JSON / 坏条目 / 未知 status→failed），tmp+rename 落盘形状正确。')
} finally {
  rmSync(fixture, { recursive: true, force: true })
}
