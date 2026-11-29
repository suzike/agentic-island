// 终端 R6 性能维度纯逻辑：空闲挂起判定与档位表 / PTY 数据洪泛合批（前沿直发+16ms 尾批）/
// 工作区 normalize 与设置导出导入的 idleSuspendMin 兼容。
// 全部 raw-node 直跑（无 electron / DOM 依赖）；合批的定时器可注入假时钟确定性验证。
import assert from 'node:assert/strict'
import { createPtyDataCoalescer } from '../src/main/term-pty.ts'
import { normalizeTerminalWorkspace } from '../src/main/terminal-workspace-store.ts'
import { buildTerminalSettingsDoc, parseTerminalSettingsDoc, terminalIdleSuspendDue, TERMINAL_IDLE_SUSPEND_OPTIONS } from '../src/renderer/src/logic/terminal.ts'

// ---- 空闲挂起判定 ----
const MIN = 60_000
assert.equal(terminalIdleSuspendDue(1000, 1000 + 30 * MIN, 30), true, '恰好达到 30 分钟阈值应判定挂起')
assert.equal(terminalIdleSuspendDue(1000, 1000 + 30 * MIN - 1, 30), false, '差 1ms 未到阈值不挂起')
assert.equal(terminalIdleSuspendDue(1000, 1000 + 120 * MIN, 120), true, '120 分钟上限档可用')
assert.equal(terminalIdleSuspendDue(1000, 1000 + 999 * MIN, 0), false, '档位 0=关闭，永不挂起')
assert.equal(terminalIdleSuspendDue(1000, 1000 + 999 * MIN, -5), false, '负档位视为关闭')
assert.equal(terminalIdleSuspendDue(0, Date.now(), 30), false, '活动时间未知（0）不得挂起（防误杀恢复会话）')
assert.equal(terminalIdleSuspendDue(2000, 1000, 30), false, '时钟倒流（now<last）不挂起')
assert.equal(typeof TERMINAL_IDLE_SUSPEND_OPTIONS.find((option) => option.value === 0)?.label, 'string', '档位表须含「关」')
assert.equal(TERMINAL_IDLE_SUSPEND_OPTIONS.some((option) => option.value === 30), true, '档位表须含默认 30 分钟')
assert.ok(TERMINAL_IDLE_SUSPEND_OPTIONS.every((option) => option.label.length > 0), '档位标签非空')

// ---- PTY 数据洪泛合批：前沿直发 + 尾批合并 ----
// 假时钟：schedule 捕获回调，测试手动触发「16ms 到点」
function makeCoalescer(batchMs = 16): { coalescer: ReturnType<typeof createPtyDataCoalescer>; fireTimer: () => void; timersFired: () => number; flushes: Array<{ id: string; data: string }> } {
  let callback: (() => void) | null = null
  let fired = 0
  const flushes: Array<{ id: string; data: string }> = []
  const coalescer = createPtyDataCoalescer({
    flush: (id, data) => flushes.push({ id, data }),
    batchMs,
    schedule: (cb) => { callback = cb; return 1 },
    cancel: () => { callback = null }
  })
  return {
    coalescer,
    fireTimer: () => { const cb = callback; callback = null; fired++; cb?.() },
    timersFired: () => fired,
    flushes
  }
}

{
  const env = makeCoalescer()
  env.coalescer.feed('s1', 'hello')
  assert.deepEqual(env.flushes, [{ id: 's1', data: 'hello' }], '窗口未开时首包必须立即 flush（交互回显零附加延迟）')
  env.coalescer.feed('s1', 'A')
  env.coalescer.feed('s1', 'B')
  env.coalescer.feed('s2', 'X')
  assert.deepEqual(env.flushes, [{ id: 's1', data: 'hello' }], '窗口开着时到达的 chunk 不应立即发出')
  env.fireTimer()
  assert.deepEqual(env.flushes.slice(-2), [
    { id: 's1', data: 'AB' },
    { id: 's2', data: 'X' }
  ], '窗口关闭应按会话拼接、按序一次性发出')
  env.coalescer.feed('s1', 'again')
  assert.deepEqual(env.flushes.at(-1), { id: 's1', data: 'again' }, '窗口关闭后应回到前沿直发')
  env.coalescer.dispose()
}
{
  // 交叉会话不串扰
  const env = makeCoalescer()
  env.coalescer.feed('a', '1')
  env.coalescer.feed('b', '2')
  env.coalescer.feed('a', '3')
  env.coalescer.feed('b', '4')
  env.fireTimer()
  // 跨会话的 flush 先后是实现细节（Map 插入序），断言按集合比较；会话内顺序必须保持。
  // a 的首包 '1' 走前沿直发（立即已 flush），窗口期只收到 '3'。
  assert.deepEqual([...env.flushes.slice(-2)].sort((x, y) => x.id.localeCompare(y.id)), [
    { id: 'a', data: '3' },
    { id: 'b', data: '24' }
  ], '交叉会话互不串扰，各按到达序拼接')
  // 字节守恒按**会话内**成立（跨会话的 flush 边界可能重排，两路数据本就独立）
  assert.equal(env.flushes.filter((f) => f.id === 'a').map((f) => f.data).join(''), '13', '会话 a 字节守恒')
  assert.equal(env.flushes.filter((f) => f.id === 'b').map((f) => f.data).join(''), '24', '会话 b 字节守恒')
  env.coalescer.dispose()
}
{
  // dispose 排空挂起数据
  const env = makeCoalescer()
  env.coalescer.feed('s', 'first')
  env.coalescer.feed('s', 'pending')
  env.coalescer.dispose()
  assert.ok(env.flushes.some((f) => f.data === 'pending'), 'dispose 必须排空未发出的挂起数据')
  env.coalescer.feed('s', 'after-dispose')
  assert.deepEqual(env.flushes.at(-1), { id: 's', data: 'after-dispose' }, 'dispose 后仍可用（回到前沿直发）')
}
{
  // 大数据合批总量守恒：N 个 chunk 合并后字节总量不变、顺序不变
  const env = makeCoalescer()
  const chunks = Array.from({ length: 1000 }, (_, i) => `chunk-${i};`)
  let received = ''
  const coalescer = createPtyDataCoalescer({ flush: (_id, data) => { received += data }, batchMs: 16, schedule: (cb) => cb(), cancel: () => {} })
  // schedule 同步触发（等价窗口即时关闭）→ 每个 chunk 都走前沿直发（总量守恒的对照路径）
  for (const chunk of chunks) coalescer.feed('s', chunk)
  assert.equal(received, chunks.join(''), '合批前后输出内容与顺序必须逐字节守恒')
  env.coalescer.dispose()
}

// ---- 工作区 normalize：idleSuspendMin ----
{
  const now = Date.now()
  const base = normalizeTerminalWorkspace({ version: 2, sessions: [], settings: {} }, now)
  assert.equal(base.settings.idleSuspendMin, 30, '缺省应为 30 分钟')
  const clamped = normalizeTerminalWorkspace({ version: 2, sessions: [], settings: { idleSuspendMin: 9999 } }, now)
  assert.equal(clamped.settings.idleSuspendMin, 120, '超上限应钳到 120')
  const zero = normalizeTerminalWorkspace({ version: 2, sessions: [], settings: { idleSuspendMin: 0 } }, now)
  assert.equal(zero.settings.idleSuspendMin, 0, '0（不挂起）必须保留')
  const invalid = normalizeTerminalWorkspace({ version: 2, sessions: [], settings: { idleSuspendMin: 'abc' as unknown as number } }, now)
  assert.equal(invalid.settings.idleSuspendMin, 30, '非法类型回默认 30')
}

// ---- 设置导出/导入：idleSuspendMin 往返 ----
{
  const doc = buildTerminalSettingsDoc({
    settings: { restoreMode: 'prompt', captureOutput: false, redactOutput: true, retentionDays: 7, maxSnapshotChars: 30_000, defaultProfile: 'powershell', defaultCwd: undefined, idleSuspendMin: 5, appearance: { preset: 'island', followIslandTheme: false, bgOpacity: 1, minContrast: false, brightBold: true, cursorBlink: true, cursorStyle: 'bar', fontFamily: 'Consolas', fontSize: 12.5, scrollback: 8000, selCopy: true, wrap: true, blocks: true } },
    projectPrefs: []
  })
  const parsed = parseTerminalSettingsDoc(doc)
  assert.ok(parsed.ok, '导出的设置文档必须能原样导入')
  assert.equal(parsed.ok && parsed.value.settings.idleSuspendMin, 5, '空闲挂起档应随导出/导入往返')
  // 旧版导出（无该字段）→ 默认 30，不拒绝
  const legacy = JSON.parse(doc)
  delete legacy.settings.idleSuspendMin
  const legacyParsed = parseTerminalSettingsDoc(JSON.stringify(legacy))
  assert.ok(legacyParsed.ok && legacyParsed.value.settings.idleSuspendMin === 30, '旧版导出缺字段应按 30 处理')
  // 越界钳制
  const bad = JSON.parse(doc)
  bad.settings.idleSuspendMin = -3
  const badParsed = parseTerminalSettingsDoc(JSON.stringify(bad))
  assert.ok(badParsed.ok && badParsed.value.settings.idleSuspendMin === 0, '负值应钳到 0（不挂起）')
}

console.log('test-terminal-r6 passed')
