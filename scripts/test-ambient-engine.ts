import assert from 'node:assert/strict'
import {
  deriveAmbientCard, nextTodo, shouldPeak, upcomingMeeting, fmtElapsedMin,
  PEAK_MERGE_WINDOW_MS, PEAK_MIN_GAP_MS, type AmbientPeakState
} from '../src/renderer/src/logic/ambientEngine.ts'
import { deriveAmbientStatus } from '../src/renderer/src/logic/ambientBar.ts'

const NOW = 1_800_000_000_000
const MIN = 60_000

// ===== 关键用例 1：focus 让位 approval（spec §2.3 必修排序）=====
const focusInput = { now: NOW, pomo: { phase: 'work', endsAt: NOW + 10 * MIN, round: 1 } }
assert.equal(deriveAmbientCard({ ...focusInput, pending: 2 }).kind, 'approval')
assert.equal(deriveAmbientStatus({ pending: 2, waiting: 0, dueTodos: 0, runningAgents: 0, focusLabel: '18:42' }).kind, 'approval')
// 无 P0 时专注才占舱
const focusCard = deriveAmbientCard(focusInput)
assert.equal(focusCard.level, 2)
assert.equal(focusCard.kind, 'focus')
assert.equal(focusCard.remainMs, 10 * MIN)

// ===== 关键用例 2：15 分钟日程窗命中与过期退出 =====
const mtg = (leadMs: number) => [{ id: 'm1', title: '产品评审', start: NOW + leadMs, end: NOW + leadMs + 30 * MIN }]
const hit = deriveAmbientCard({ now: NOW, meetings: mtg(10 * MIN) })
assert.equal(hit.level, 0)
assert.equal(hit.kind, 'meeting')
assert.ok(hit.label.includes('产品评审'))
assert.ok(hit.detail.includes('10 分钟后'))
// 20 分钟后开始 → 不进 P0（落到 P4 兜底）
assert.equal(deriveAmbientCard({ now: NOW, meetings: mtg(20 * MIN) }).level, 4)
// 已开始 5 分钟 → 退出窗口（日程开始即退出 P0）
assert.equal(deriveAmbientCard({ now: NOW, meetings: mtg(-5 * MIN) }).level, 4)
assert.equal(upcomingMeeting(mtg(15 * MIN + 1), NOW), null)
assert.ok(upcomingMeeting(mtg(15 * MIN), NOW))

// ===== 关键用例 3：插播合并窗（同类 1 分钟不重复；≤2 次/分钟）=====
const approval = deriveAmbientCard({ now: NOW, pending: 1 })
const last: AmbientPeakState = { key: 'approval', at: NOW }
assert.ok(shouldPeak(approval, null, NOW), '首个 P0 必插播')
assert.equal(shouldPeak(approval, last, NOW + 10_000), false, '同类 10s 合并')
assert.equal(shouldPeak(approval, last, NOW + PEAK_MERGE_WINDOW_MS - 5_000), false, '同类 1 分钟窗内合并')
assert.ok(shouldPeak(approval, last, NOW + PEAK_MERGE_WINDOW_MS + 1_000), '同类过窗后可再插播')
assert.equal(shouldPeak(approval, { key: 'meeting', at: NOW + 10_000 }, NOW + 20_000), false, '不同类也受 ≤2 次/分钟硬顶')
assert.ok(shouldPeak(approval, { key: 'meeting', at: NOW }, NOW + PEAK_MIN_GAP_MS + 1_000), '不同类过 30s 可插播')
// P1 静默更新永不插播；勿扰静态化永不插播
const running = deriveAmbientCard({ now: NOW, agents: [{ id: 'a', status: 'running', startedAt: NOW - 3 * MIN, proj: 'demo-repo' }] })
assert.equal(running.level, 1)
assert.equal(running.motion, 'none')
assert.equal(running.detail, 'demo-repo · 已跑 3m')
assert.equal(shouldPeak(running, null, NOW), false)
const calmCard = deriveAmbientCard({ now: NOW, pending: 1, situation: { dnd: true } })
assert.equal(calmCard.calm, true)
assert.equal(calmCard.motion, 'none')
assert.equal(calmCard.kind, 'approval')
assert.equal(shouldPeak(calmCard, null, NOW), false)

console.log('ambient engine stack tests passed (part 1)')

// ===== 栈排序全序断言：P0 五类 > P1 三类 > P2 > P3 > P4 =====
const lv = (input: Record<string, unknown>): { level: number | undefined; kind: string } => {
  const c = deriveAmbientCard({ now: NOW, ...input } as Parameters<typeof deriveAmbientCard>[0])
  return { level: c.level, kind: c.kind }
}
assert.deepEqual(lv({ waiting: 1 }), { level: 0, kind: 'waiting' })
assert.deepEqual(lv({ loopPending: 3 }), { level: 0, kind: 'loop' })
assert.deepEqual(lv({ frozen: true }), { level: 0, kind: 'quiet' })
assert.deepEqual(lv({ superWarnings: [{ id: 'w', tone: 'warn', text: '预算失效', until: NOW + MIN }] }), { level: 0, kind: 'warning' })
assert.deepEqual(lv({ todos: [{ id: 1, text: '交周报', due: NOW - MIN, done: false }] }), { level: 0, kind: 'due' })
assert.deepEqual(lv({ agents: [{ id: 'a', status: 'running', startedAt: NOW - MIN, proj: 'p' }] }), { level: 1, kind: 'running' })
assert.deepEqual(lv({ terminals: { sessions: 2, running: 1, suspended: 0, lost: 0 } }), { level: 1, kind: 'running' })
assert.deepEqual(lv({ terminals: { sessions: 2, running: 0, suspended: 0, lost: 1 } }), { level: 1, kind: 'quiet' })
assert.deepEqual(lv({ superWork: [{ id: 'w1', rule: '日报' }] }), { level: 1, kind: 'loopwork' })
assert.deepEqual(lv({ todos: [{ id: 7, text: '写 §5 验收节', done: false, due: NOW + 2 * 60 * MIN }] }).kind, 'next')
const nextCard = deriveAmbientCard({ now: NOW, todos: [{ id: 7, text: '写 §5 验收节', done: false, due: NOW + 2 * 60 * MIN, priority: 2 }] })
assert.equal(nextCard.todoId, 7)
assert.ok(nextCard.label.includes('写 §5 验收节'))
assert.ok(nextCard.detail.includes('截止'))
assert.equal(nextCard.target, 'todos')
assert.deepEqual(lv({}), { level: 4, kind: 'idle' })

// ===== P3 One Thing 挑法：due > 置顶 > 优先级；「换一件」取下一条 =====
const pool = [
  { id: 1, text: '无期限普通', done: false, priority: 3 as const },
  { id: 2, text: '明天 due', done: false, due: NOW + 26 * 60 * MIN },
  { id: 3, text: '置顶', done: false, pinned: true },
  { id: 4, text: '紧急', done: false, priority: 1 as const }
]
assert.equal(nextTodo(pool, NOW)?.id, 2, 'due 最近优先')
assert.equal(nextTodo(pool, NOW, 2)?.id, 3, '换一件后置顶优先')
assert.equal(nextTodo(pool.filter((t) => t.id !== 2 && t.id !== 3), NOW)?.id, 4, '无 due 时优先级兜底')
assert.equal(nextTodo(pool.filter((t) => t.id !== 2 && t.id !== 4), NOW, 3)?.id, 1, '换一件穷尽后回到剩余候选')
// 10 分钟内到期/已到期归 P0，不进 P3
assert.equal(nextTodo([{ id: 9, text: '将到期', done: false, due: NOW + 5 * MIN }], NOW), null)

// ===== 收纳态与情境 =====
assert.equal(deriveAmbientCard({ now: NOW, situation: { idleMinutes: 31 } }).stow, true)
assert.equal(deriveAmbientCard({ now: NOW, pending: 1, situation: { idleMinutes: 31 } }).stow, undefined, 'P0 不收纳')
assert.equal(deriveAmbientCard({ now: NOW, situation: { idleMinutes: 12 } }).stow, undefined)
assert.equal(deriveAmbientCard({ now: NOW, situation: { forceStow: true } }).stow, true)
// 勿扰下 P1 让位「会议勿扰 · 下一议程」；深夜守夜卡
const dndCard = deriveAmbientCard({ now: NOW, agents: [{ id: 'a', status: 'running' }], situation: { dnd: true }, meetings: mtg(90 * MIN) })
assert.equal(dndCard.kind, 'quiet')
assert.equal(dndCard.label, '会议勿扰')
assert.ok(dndCard.detail.includes('产品评审'))
assert.equal(deriveAmbientCard({ now: NOW, situation: { night: true } }).label, '守夜')

// ===== 空数据与畸形输入兜底（永不抛错）=====
assert.equal(deriveAmbientCard({}).level, 4)
assert.equal(deriveAmbientCard({ meetings: undefined, todos: undefined, agents: undefined, pomo: null }).kind, 'idle')
assert.doesNotThrow(() => deriveAmbientCard({ now: NaN, pending: NaN, meetings: [null], todos: [null, {} as never], agents: [null], superWork: [null], superWarnings: [null], terminals: { lost: NaN }, situation: { idleMinutes: NaN } }))
assert.equal(fmtElapsedMin(3 * MIN), '3m')
assert.equal(fmtElapsedMin(65 * MIN), '1h 05m')

// ===== 场景模式（spec §3.5）：会议/专注把日程/待办/警示类 P0 静默降级，审批不受影响 =====
{
  const base = { now: Date.now(), meetings: [{ title: '评审', start: Date.now() + 5 * MIN }] }
  // 会议场景：日程 P0 降级（level 3 + 静默标注）
  const meetingCard = deriveAmbientCard({ ...base, situation: { scene: 'meeting' } })
  assert.equal(meetingCard.kind, 'meeting')
  assert.equal(meetingCard.level, 3)
  assert.ok(String(meetingCard.detail).includes('已静默'))
  // 会议场景：审批 P0 不受影响（level 0 保持）
  const approvalCard = deriveAmbientCard({ now: Date.now(), pending: 2, situation: { scene: 'meeting' } })
  assert.equal(approvalCard.kind, 'approval')
  assert.equal(approvalCard.level, 0)
  // 专注场景：到期待办降级
  const dueCard = deriveAmbientCard({ now: Date.now(), todos: [{ id: 1, text: '到期件', done: false, due: Date.now() - 1 }], situation: { scene: 'focus' } })
  assert.equal(dueCard.kind, 'due')
  assert.equal(dueCard.level, 3)
  // 写码场景（默认）：日程 P0 保持
  const codeCard = deriveAmbientCard({ ...base })
  assert.equal(codeCard.level, 0)
  // 降级卡不插播
  assert.equal(meetingCard.motion, 'none')
}

console.log('ambient engine tests passed')
