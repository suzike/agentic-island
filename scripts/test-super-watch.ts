// node --experimental-strip-types scripts/test-super-watch.ts
// WP-13 产物心跳：watchLine 文案、moving/stalled/pending 判定、最大 mtime、推送去重、假时钟与重入保护。
// stat/settings/runs/onState/时钟全部注入，不碰真实文件系统与 Electron。
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { watchLine, WatchEngine } from '../src/main/super/watch.ts'
import type { WatchRunRef, WatchState } from '../src/main/super/watch.ts'
import type { SuperRuleIslandSettings } from '../src/shared/protocol.ts'

const MIN = 60_000
const T0 = Date.parse('2026-11-27T10:00:00Z')

// watchLine 三态文案与取整（pending 不出文案）
assert.equal(watchLine('moving', 10, 1.4), '产物 1 分钟前仍在更新')
assert.equal(watchLine('stalled', 62.3, 12.6), '疑似卡住（超预期 62 分钟，最后更新 13 分钟前）')
assert.equal(watchLine('stalled', 47.2, null), '无产物信息，已超预期 47 分钟')
assert.equal(watchLine('pending', 5, 0), '')
console.log('通过：watchLine 三态文案与分钟取整。')

/** 假引擎夹具：stat 按路径查表、runs 可换、假 timer 记录注册与清理 */
function rig(opts: { files?: Record<string, number>; runs?: WatchRunRef[]; settings?: Record<string, SuperRuleIslandSettings> } = {}) {
  const calls: { rule: string; state: WatchState }[] = []
  const registered: { fn: () => void; ms: number }[] = []
  const cleared: unknown[] = []
  const files: Record<string, number> = opts.files ?? {}
  let runs = opts.runs ?? []
  const engine = new WatchEngine({
    stat: async (p) => (p in files ? { mtimeMs: files[p]! } : null),
    settings: (rule) => opts.settings?.[rule],
    runs: () => runs,
    onState: (rule, s) => calls.push({ rule, state: s }),
    now: () => T0,
    timers: {
      setInterval: (fn, ms) => { registered.push({ fn, ms }); return registered.length },
      clearInterval: (h) => { cleared.push(h) },
    },
  })
  return { engine, calls, registered, cleared, files, setRuns: (r: WatchRunRef[]) => { runs = r } }
}

// 30s 缺省间隔 + start/stop 幂等 + 假时钟手动触发
{
  const f = rig()
  f.engine.start()
  f.engine.start()
  assert.equal(f.registered.length, 1, '重复 start 不叠加定时器')
  assert.equal(f.registered[0]!.ms, 30_000)
  f.engine.stop()
  f.engine.stop()
  assert.equal(f.cleared.length, 1, '重复 stop 只清一次')
  f.registered[0]!.fn()
  assert.equal(f.calls.length, 0, '没有 claimed 轮就没有推送')
}

// moving 判定：多 watchFiles 取最大 mtime；同状态去重不重复推
{
  const cwd = '/sim'
  const run: WatchRunRef = { rule: '模型回归', runId: 1, startedAt: T0 - 10 * MIN, cwd }
  const f = rig({
    runs: [run],
    settings: { 模型回归: { expectedMinutes: 45, watchFiles: ['results/a.mat', 'results/b.mat'] } },
    files: { [join(cwd, 'results/a.mat')]: T0 - 20 * MIN, [join(cwd, 'results/b.mat')]: T0 - 1 * MIN },
  })
  await f.engine.tick()
  assert.equal(f.calls.length, 1)
  const s = f.calls[0]!.state
  assert.equal(f.calls[0]!.rule, '模型回归', 'onState 第一参数是规则名')
  assert.equal(s.rule, '模型回归')
  assert.equal(s.runId, 1)
  assert.equal(s.state, 'moving')
  assert.equal(s.lastModified, T0 - MIN, '取最新 mtime')
  assert.equal(s.expectedMinutes, 45)
  await f.engine.tick()
  assert.equal(f.calls.length, 1, '同 rule+runId 状态不变不重复推')
  f.files[join(cwd, 'results/a.mat')] = T0 - 2 * MIN // 最新产物变成 2 分钟前，仍 moving
  await f.engine.tick()
  assert.equal(f.calls.length, 1)
  f.files[join(cwd, 'results/b.mat')] = T0 - 10 * MIN // 停更 10 分钟
  f.files[join(cwd, 'results/a.mat')] = T0 - 10 * MIN
  run.startedAt = T0 - 60 * MIN // 这轮已经跑了 60 分钟，超过预期 45
  await f.engine.tick()
  assert.equal(f.calls.length, 2)
  assert.equal(f.calls[1]!.state.state, 'stalled')
  assert.equal(f.calls[1]!.state.lastModified, T0 - 10 * MIN)
  assert.equal(watchLine(f.calls[1]!.state.state, 60, 10), '疑似卡住（超预期 60 分钟，最后更新 10 分钟前）')
}

// pending：产物停更但轮次还没超预期
{
  const cwd = '/sim'
  const f = rig({
    runs: [{ rule: '模型回归', runId: 2, startedAt: T0 - 20 * MIN, cwd }],
    settings: { 模型回归: { expectedMinutes: 45, watchFiles: ['results/a.mat'] } },
    files: { [join(cwd, 'results/a.mat')]: T0 - 10 * MIN },
  })
  await f.engine.tick()
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0]!.state.state, 'pending')
  assert.equal(watchLine('pending', 20, 10), '')
}

// 无产物信息：没配 watchFiles / 配了但文件还没生成 → 超预期即 stalled（lastModified=null）
{
  const f = rig({
    runs: [
      { rule: '裸跑', runId: 3, startedAt: T0 - 50 * MIN, cwd: '/x' },
      { rule: '裸跑', runId: 4, startedAt: T0 - 5 * MIN, cwd: '/x' },
      { rule: '文件未生成', runId: 5, startedAt: T0 - 60 * MIN, cwd: '/y' },
    ],
    settings: {
      裸跑: { expectedMinutes: 45 },
      文件未生成: { expectedMinutes: 45, watchFiles: ['results/late.mat'] },
    },
  })
  await f.engine.tick()
  assert.equal(f.calls.length, 3)
  const byId = new Map(f.calls.map((c) => [c.state.runId, c.state]))
  assert.equal(byId.get(3)!.state, 'stalled')
  assert.equal(byId.get(3)!.lastModified, null)
  assert.equal(byId.get(4)!.state, 'pending')
  assert.equal(byId.get(5)!.state, 'stalled', 'watchFiles 未命中按无产物信息处理')
  assert.equal(byId.get(5)!.lastModified, null)
}

// expectedMinutes 缺失 → 永不 stalled；坏 settings 不炸
{
  const f = rig({
    runs: [{ rule: '无预期', runId: 6, startedAt: T0 - 999 * MIN, cwd: '/w' }, { rule: '坏行', runId: Number.NaN, startedAt: T0 }],
    settings: {},
  })
  await f.engine.tick()
  assert.equal(f.calls.length, 1, '非法 runId 跳过')
  assert.equal(f.calls[0]!.state.state, 'pending')
  assert.equal(f.calls[0]!.state.expectedMinutes, null)
}

// 轮次消失清理去重键；重新领取后再次推送
{
  const run: WatchRunRef = { rule: '模型回归', runId: 9, startedAt: T0 - MIN, cwd: '/z' }
  const f = rig({
    runs: [run],
    settings: { 模型回归: { expectedMinutes: 45, watchFiles: ['out.log'] } },
    files: { [join('/z', 'out.log')]: T0 - MIN },
  })
  await f.engine.tick()
  assert.equal(f.calls.length, 1)
  f.setRuns([])
  await f.engine.tick()
  f.setRuns([run])
  await f.engine.tick()
  assert.equal(f.calls.length, 2, '终态清理后重领能重新推送')
  assert.equal(f.calls[1]!.state.runId, 9)
}

// tick 重入保护：上一轮 stat 未返回时，新一轮直接跳过
{
  let release!: () => void
  const hold = new Promise<void>((r) => { release = r })
  let statCalls = 0
  const engine = new WatchEngine({
    stat: async () => { statCalls++; await hold; return null },
    settings: () => ({ expectedMinutes: 45, watchFiles: ['a'] }),
    runs: () => [{ rule: 'r', runId: 1, startedAt: T0, cwd: '/w' }],
    onState: () => {},
    now: () => T0,
  })
  const t1 = engine.tick()
  const t2 = engine.tick()
  release()
  await Promise.all([t1, t2])
  assert.equal(statCalls, 1, '重入 tick 直接跳过')
}

console.log('test-super-watch 全部通过。')
