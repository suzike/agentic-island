// 终端 R7 稳定性边界纯逻辑：危险命令拦截表（normalize + glob 匹配）/ ENV 值边界（NUL/换行/超长）/
// PTY 尺寸钳位（极小 10 列不再钳到 20）/ 设置导出导入的 dangerPatterns 兼容。
// 全部 raw-node 直跑（无 electron / DOM 依赖）。
import assert from 'node:assert/strict'
import { mergeTerminalEnv, normalizedSize } from '../src/main/term-pty.ts'
import { normalizeTerminalWorkspace } from '../src/main/terminal-workspace-store.ts'
import {
  buildTerminalSettingsDoc, matchTerminalDangerPattern, normalizeTerminalDangerPatterns,
  parseTerminalSettingsDoc, validateTerminalEnvValue
} from '../src/renderer/src/logic/terminal.ts'

// ---- 危险命令拦截表 normalize ----
assert.deepEqual(normalizeTerminalDangerPatterns(['format *', '  rm -rf  ', '', '   ', 'format *', 123, null, 'git push --force']), ['format *', 'rm -rf', 'git push --force'], '应去空白、去空串、去重、丢非字符串')
assert.equal(normalizeTerminalDangerPatterns('not an array').length, 0, '非数组输入返回空表')
assert.equal(normalizeTerminalDangerPatterns(undefined).length, 0, 'undefined 返回空表')
assert.equal(normalizeTerminalDangerPatterns([`x${'y'.repeat(300)}`])[0].length, 120, '单条模式截断到 120 字')
const many = normalizeTerminalDangerPatterns(Array.from({ length: 60 }, (_, i) => `pattern-${i}`))
assert.equal(many.length, 40, '拦截表上限 40 条')
assert.deepEqual(many.slice(0, 3), ['pattern-0', 'pattern-1', 'pattern-2'], '上限截断保留先加入的条目')
assert.deepEqual(normalizeTerminalDangerPatterns(['A', 'a']), ['A'], '去重按大小写不敏感（保留先出现的原文）')

// ---- 危险命令拦截表匹配：glob 语义、大小写不敏感、子串命中 ----
assert.equal(matchTerminalDangerPattern('Format C:', ['format *']), 'format *', 'format * 应命中 Format C:（大小写不敏感）')
assert.equal(matchTerminalDangerPattern('format c: /q', ['format *']), 'format *', 'format * 应命中带参数的 format')
assert.equal(matchTerminalDangerPattern('rm -rf /tmp/build', ['rm -rf']), 'rm -rf', '无通配模式按子串命中')
assert.equal(matchTerminalDangerPattern('shutdown /r /t 0', ['shutdown']), 'shutdown', '裸词命中子串')
assert.equal(matchTerminalDangerPattern('Remove-Item x -Recurse', ['remove-item *-recurse*']), 'remove-item *-recurse*', '* 应跨空格匹配任意串')
assert.equal(matchTerminalDangerPattern('git push origin main --force', ['git push*--force']), 'git push*--force', '首尾通配应命中中段')
assert.equal(matchTerminalDangerPattern('git status', ['git push*--force']), null, '安全命令不得误报')
assert.equal(matchTerminalDangerPattern('info format', ['format *']), null, 'format * 不命中无参 format（模式含空格）')
assert.equal(matchTerminalDangerPattern('npm run format', ['format *']), null, 'npm run format 不是 format 命令')
assert.equal(matchTerminalDangerPattern('echo format * literally', ['format *']), 'format *', '子串语义：正文提及也命中（拦截表从宽，确认闸可放行）')
assert.equal(matchTerminalDangerPattern('del x?', ['del ?']), 'del ?', '? 应匹配单个字符')
assert.equal(matchTerminalDangerPattern('del', ['del ?']), null, '? 需要占位字符：裸 del 不命中 del ?')
// 正则元字符按字面量处理（用户输入绝不能变成正则注入面）
assert.equal(matchTerminalDangerPattern('echo (a)+', ['(a)+']), '(a)+', '括号/加号按字面量匹配')
assert.equal(matchTerminalDangerPattern('echo .*x', ['.*x']), '.*x', '点号按字面量匹配，不当正则通配')
assert.equal(matchTerminalDangerPattern('echo x', []), null, '空表不命中')
assert.equal(matchTerminalDangerPattern('echo x', ['', '   ']), null, '空白模式被跳过')
// 坏输入防御
assert.equal(matchTerminalDangerPattern('echo ok', [null as unknown as string, 42 as unknown as string]), null, '非字符串模式被跳过不抛错')

// ---- ENV 值边界：NUL 拒绝 / 换行提示不阻断 / 超长拒绝 / 正常放行 ----
const nul = validateTerminalEnvValue('abc\0def')
assert.equal(nul.ok, false, '含 NUL 必须拒绝（会截断环境块）')
assert.ok(nul.error, '拒绝时给出原因')
const nl = validateTerminalEnvValue('line1\nline2')
assert.equal(nl.ok, true, '换行合法可注入（不阻断）')
assert.ok(nl.hint && nl.hint.includes('换行'), '换行给提示')
assert.equal(validateTerminalEnvValue('a\rb').ok, true, 'CR 与 LF 同语义（提示放行）')
const tooLong = validateTerminalEnvValue('x'.repeat(8001))
assert.equal(tooLong.ok, false, '超过 8000 字拒绝（落盘截断必然丢尾部）')
const nearLimit = validateTerminalEnvValue('x'.repeat(6500))
assert.equal(nearLimit.ok, true, '接近上限仍放行')
assert.ok(nearLimit.hint && nearLimit.hint.includes('8000'), '接近上限给截断提示')
assert.deepEqual(validateTerminalEnvValue('He said "hi" & ok'), { ok: true }, '引号/& 等特殊字符无注入面（经环境块传递，不进命令行），直接放行')
assert.deepEqual(validateTerminalEnvValue(''), { ok: true }, '空值放行（UI 层另拦）')

// ---- PTY 尺寸钳位：极小/极大/异常值（ConPTY resize 边界，UI 与 PTY 一致）----
assert.deepEqual(normalizedSize(10, 10), { cols: 10, rows: 10 }, '10 列极窄必须原样通过（此前钳 20 会造成 UI/PTY 不一致）')
assert.deepEqual(normalizedSize(2, 2), { cols: 2, rows: 2 }, 'xterm.fit 最小值 2 可通过')
assert.deepEqual(normalizedSize(500, 40), { cols: 500, rows: 40 }, '500 列极大可通过')
assert.deepEqual(normalizedSize(5000, 2000), { cols: 1000, rows: 1000 }, '异常大值钳到 1000')
assert.deepEqual(normalizedSize(0, -3), { cols: 2, rows: 2 }, '非法小值钳到下限')
assert.deepEqual(normalizedSize(Number.NaN, Number.POSITIVE_INFINITY), { cols: 100, rows: 28 }, '非有限值回退默认 100x28')
assert.deepEqual(normalizedSize(10.6, 27.4), { cols: 11, rows: 27 }, '小数四舍五入取整')
assert.ok(mergeTerminalEnv({ PATH: 'a;b' }, { PATH: 'c' }).PATH.includes('c'), 'ENV 合并回归：PATH 类追加语义不破坏')

// ---- 工作区 normalize：dangerPatterns 落盘清洗（主进程侧独立实现，规则一致）----
const normalized = normalizeTerminalWorkspace({ version: 2, settings: { dangerPatterns: ['format *', ' dup ', 'dup', 42], idleSuspendMin: 30 } })
assert.deepEqual(normalized.settings.dangerPatterns, ['format *', 'dup'], '落盘侧同样去空白去重丢非字符串')
assert.deepEqual(normalizeTerminalWorkspace({ version: 2 }).settings.dangerPatterns, [], '旧存档缺字段 → 空表（不崩）')

// ---- 设置导出导入：dangerPatterns 随文档走，旧文档缺省按空表 ----
const doc = buildTerminalSettingsDoc({
  settings: { dangerPatterns: ['format *', 'rm -rf'], idleSuspendMin: 10, defaultProfile: 'powershell', defaultCwd: 'E:\\demo' },
  projectPrefs: []
})
const parsed = parseTerminalSettingsDoc(doc)
assert.ok(parsed.ok, '含 dangerPatterns 的文档应能解析')
if (parsed.ok) {
  assert.deepEqual(parsed.value.settings.dangerPatterns, ['format *', 'rm -rf'], '导出导入往返保留拦截表')
  assert.equal(parsed.value.settings.idleSuspendMin, 10, '其余设置不受影响')
}
const legacy = parseTerminalSettingsDoc(JSON.stringify({ version: 1, exportedAt: 'x', settings: { appearance: { preset: 'island' } }, projectPrefs: [] }))
assert.ok(legacy.ok && legacy.value.settings.dangerPatterns?.length === 0, '旧版文档缺 dangerPatterns → 空表，不拒绝')
const dirty = parseTerminalSettingsDoc(JSON.stringify({ version: 1, exportedAt: 'x', settings: { dangerPatterns: ['ok', 42, ' ', 'dup', 'dup'] }, projectPrefs: [] }))
assert.ok(dirty.ok && dirty.value.settings.dangerPatterns?.join(',') === 'ok,dup', '坏条目清洗后导入（去重去空白丢非字符串）')

process.stdout.write('terminal R7 纯逻辑 OK：拦截表 normalize/glob 匹配、ENV 值边界、PTY 尺寸钳位、落盘与设置文档往返\n')
