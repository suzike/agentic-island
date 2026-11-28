// WP-15 夜间静默：跨午夜静默窗判定 + 战报文案/覆盖日键（纯函数，零网络零 electron）。
import assert from 'node:assert/strict'
import { nightQuietActive, nightReportDays, nightReportText, parseClockMinutes } from '../src/shared/super-night.ts'
import type { SuperNightQuiet } from '../src/shared/protocol.ts'

const q = (over: Partial<SuperNightQuiet> = {}): SuperNightQuiet => ({ enabled: true, from: '22:00', to: '08:00', ...over })
/** 本机时间构造：Date(y, m, d, h, min) 走本机时区，判定语义与主进程一致 */
const at = (h: number, min = 0): Date => new Date(2026, 10, 20, h, min)

// ===== 跨午夜静默窗（22:00–08:00）=====
assert.equal(nightQuietActive(q(), at(22, 0)), true, '22:00 整点进静默')
assert.equal(nightQuietActive(q(), at(23, 30)), true, '深夜静默')
assert.equal(nightQuietActive(q(), at(0, 30)), true, '跨午夜后静默')
assert.equal(nightQuietActive(q(), at(3, 0)), true, '凌晨静默')
assert.equal(nightQuietActive(q(), at(7, 59)), true, '出窗前 1 分钟仍静默')
assert.equal(nightQuietActive(q(), at(8, 0)), false, '08:00 整点出窗（战报在此沿结算）')
assert.equal(nightQuietActive(q(), at(12, 0)), false, '正午不静默')
assert.equal(nightQuietActive(q(), at(18, 45)), false, '傍晚不静默')
assert.equal(nightQuietActive(q(), at(21, 59)), false, '进窗前 1 分钟不静默')

// ===== 开关与畸形配置：绝不因配置错误静默掉提醒 =====
assert.equal(nightQuietActive(q({ enabled: false }), at(23, 0)), false, '默认关')
assert.equal(nightQuietActive(undefined, at(23, 0)), false, '未配置 = 不静默')
assert.equal(nightQuietActive(null, at(3, 0)), false, 'null = 不静默')
assert.equal(nightQuietActive(q({ from: '25:00' }), at(23, 0)), false, '非法时刻 = 不静默')
assert.equal(nightQuietActive(q({ to: 'abc' }), at(3, 0)), false, '非法时刻 = 不静默')
assert.equal(nightQuietActive(q({ from: '22:00', to: '22:00' }), at(22, 30)), false, '零长窗 = 永不静默')
assert.equal(nightQuietActive(q({ from: 700 }), at(23, 0)), false, '非字符串 = 不静默')

// ===== 同日窗（不跨午夜）：13:00–15:00 =====
const day = q({ from: '13:00', to: '15:00' })
assert.equal(nightQuietActive(day, at(12, 59)), false)
assert.equal(nightQuietActive(day, at(14, 0)), true)
assert.equal(nightQuietActive(day, at(15, 0)), false)
assert.equal(nightQuietActive(day, at(20, 0)), false)

// ===== parseClockMinutes =====
assert.equal(parseClockMinutes('08:05'), 8 * 60 + 5)
assert.equal(parseClockMinutes(' 9:7 '), null, '分钟必须两位数字')
assert.equal(parseClockMinutes('23:59'), 23 * 60 + 59)
assert.equal(parseClockMinutes('24:00'), null)
assert.equal(parseClockMinutes(''), null)

// ===== 战报覆盖日键：跨午夜窗覆盖昨天+今天；同日窗只有今天 =====
const crossEnd = new Date('2026-11-21T08:10:00')
assert.deepEqual(nightReportDays(q(), crossEnd), { fromDay: '2026-11-20', toDay: '2026-11-21' })
const sameDayEnd = new Date('2026-11-21T15:05:00')
assert.deepEqual(nightReportDays(q({ from: '13:00', to: '15:00' }), sameDayEnd), { fromDay: '2026-11-21', toDay: '2026-11-21' })

// ===== 战报文案：ask 数 + 规则分布（多者在前）+ 花费"若可得" =====
const text = nightReportText({ asks: 3, byRule: { 早报: 2, 守夜: 1 }, from: '22:00', to: '08:00', costUsd: 1.234 })
assert.ok(text.includes('收到 3 张 ask 卡'), text)
assert.ok(text.includes('早报×2'), text)
assert.ok(text.includes('守夜×1'), text)
assert.ok(text.includes('花费 $1.23'), text)
assert.ok(text.includes('22:00–08:00'), text)
const noCost = nightReportText({ asks: 1, byRule: { 早报: 1 }, from: '22:00', to: '08:00', costUsd: null })
assert.ok(!noCost.includes('$'), '无花费数据不出现 $')
const zeroCost = nightReportText({ asks: 1, byRule: {}, from: '22:00', to: '08:00', costUsd: 0 })
assert.ok(!zeroCost.includes('$'), '花费为 0 也不出现 $（安静原则）')
const bare = nightReportText({ asks: 2, byRule: {}, from: '22:00', to: '08:00' })
assert.ok(bare.includes('收到 2 张 ask 卡') && !bare.includes('×'), '无分布不出现 × 段')

process.stdout.write('test-super-night: WP-15 夜间静默窗判定/日键/战报文案 全部通过\n')
