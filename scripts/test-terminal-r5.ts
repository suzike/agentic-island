// 终端 R5 外观与设置纯逻辑：配色预设 ×4 / 颜色数学 / 最小对比度强制 / 背景淡色 / 跟随岛主题派生 /
// 项目偏好 LRU / 设置导出导入校验 / ENV 键名校验 / PATH 类变量追加合并 / Shell 探测 / 工作区 normalize 兼容。
// 全部 raw-node 直跑（无 electron / DOM 依赖）。
import assert from 'node:assert/strict'
import { detectTerminalShells, mergeTerminalEnv } from '../src/main/term-pty.ts'
import { normalizeTerminalWorkspace } from '../src/main/terminal-workspace-store.ts'
import {
  applyBackgroundAlpha, buildTerminalSettingsDoc, buildTerminalTheme, contrastBetween, deriveIslandTerminalColors,
  enforceMinContrast, hslToHex, lookupProjectPref, parseTerminalColor, parseTerminalSettingsDoc, snapToAllowed,
  terminalColorString, terminalRelativeLuminance, terminalThemeById, updateProjectPref,
  validateTerminalEnvKey, TERMINAL_PATHLIKE_ENV_KEYS, TERMINAL_THEME_PRESETS
} from '../src/renderer/src/logic/terminal.ts'

// ---- 配色方案预设 ×4 ----
assert.deepEqual(TERMINAL_THEME_PRESETS.map((preset) => preset.id), ['island', 'onedark', 'dracula', 'solarized'])
const island = terminalThemeById('island')
assert.equal(island.colors.background, 'rgba(0,0,0,0)', '岛默认背景保持透明（框体渐变供底）')
assert.equal(island.colors.foreground, '#c6d0e0')
assert.equal(terminalThemeById('nope').id, 'island', '未知 id 兜底岛默认')
assert.equal(terminalThemeById(undefined).id, 'island')
const bgs = new Set(TERMINAL_THEME_PRESETS.map((preset) => preset.colors.background))
assert.equal(bgs.size, 4, '四套预设背景色互不相同')
assert.equal(terminalThemeById('dracula').colors.background, '#282a36')
assert.equal(terminalThemeById('solarized').colors.background, '#002b36')
assert.equal(terminalThemeById('onedark').colors.background, '#282c34')

// ---- 颜色解析 / HSL / 亮度 / 对比度 ----
assert.deepEqual(parseTerminalColor('#c6d0e0'), { r: 198, g: 208, b: 224, a: 1 })
assert.deepEqual(parseTerminalColor('#abc'), { r: 170, g: 187, b: 204, a: 1 })
assert.deepEqual(parseTerminalColor('rgba(0,0,0,0)'), { r: 0, g: 0, b: 0, a: 0 })
assert.deepEqual(parseTerminalColor('rgba(126,224,168,.28)'), { r: 126, g: 224, b: 168, a: 0.28 })
assert.equal(parseTerminalColor('not-a-color'), null)
assert.equal(hslToHex(0, 1, 0.5), '#ff0000')
assert.equal(hslToHex(120, 1, 0.5), '#00ff00')
assert.equal(hslToHex(240, 1, 0.5), '#0000ff')
assert.equal(hslToHex(360, 1, 0.5), '#ff0000', '色相 360=0')
assert.equal(hslToHex(-60, 1, 0.5), '#ff00ff', '负色相归一化（-60≡300）')
assert.equal(terminalColorString({ r: 1, g: 2, b: 3, a: 1 }), '#010203')
assert.equal(terminalColorString({ r: 1, g: 2, b: 3, a: 0.85 }), 'rgba(1,2,3,0.85)')
assert.equal(terminalRelativeLuminance({ r: 255, g: 255, b: 255, a: 1 }), 1)
assert.equal(terminalRelativeLuminance({ r: 0, g: 0, b: 0, a: 1 }), 0)
assert.equal(Math.round(contrastBetween({ r: 255, g: 255, b: 255, a: 1 }, { r: 0, g: 0, b: 0, a: 1 })), 21)
assert.ok(terminalRelativeLuminance({ r: 128, g: 128, b: 128, a: 1 }) > 0.2 && terminalRelativeLuminance({ r: 128, g: 128, b: 128, a: 1 }) < 0.22, '中灰亮度 ≈ 0.216')

// ---- 最小对比度强制（纯函数）----
const darkBg = '#282a36'
const dimFg = enforceMinContrast('#6b7280', darkBg, 4.5)
assert.ok(dimFg.adjusted, '低对比前景必须被调整')
assert.ok(dimFg.contrast >= 4.5, `调整后必须达标，实际 ${dimFg.contrast}`)
const goodFg = enforceMinContrast('#f8f8f2', darkBg, 4.5)
assert.equal(goodFg.adjusted, false, '已达标的前景原样保留')
assert.equal(goodFg.color, '#f8f8f2')
// 淡色背景（alpha<1）按合成到框体基座后的实际背景计算
const tinted = enforceMinContrast('#839496', 'rgba(0,43,54,0.85)', 4.5)
assert.ok(tinted.contrast >= 4.5)
// 反向：亮背景上的暗前景向黑方向调整
const lightCase = enforceMinContrast('#8a9aa5', '#f4f6f8', 4.5)
assert.ok(lightCase.adjusted && lightCase.contrast >= 4.5)

// ---- 背景淡色（纯背景 alpha，内容不受影响）----
const solid = applyBackgroundAlpha(terminalThemeById('dracula').colors, 0.9)
assert.equal(solid.background, 'rgba(40,42,54,0.9)')
assert.equal(solid.foreground, '#f8f8f2', '前景不受背景淡色影响')
const fullOpacity = applyBackgroundAlpha(terminalThemeById('dracula').colors, 1)
assert.equal(fullOpacity.background, '#282a36', '100% 时保持 hex')
const transparentIsland = applyBackgroundAlpha(island.colors, 0.85)
assert.equal(transparentIsland.background, 'rgba(0,0,0,0)', '已透明背景 alpha 相乘仍为 0')

// ---- 跟随岛主题派生（只覆盖背景/前景/强调色）----
const followDark = buildTerminalTheme({ preset: 'dracula', followIslandTheme: true, islandHue: 168, islandMode: 'dark', bgOpacity: 1 })
assert.notEqual(followDark.colors.background, '#282a36', '跟随岛主题必须覆盖背景')
assert.notEqual(followDark.colors.foreground, '#f8f8f2', '跟随岛主题必须覆盖前景')
assert.equal(followDark.colors.red, '#ff5555', 'ANSI 16 色保持所选预设')
const followHue300 = buildTerminalTheme({ preset: 'dracula', followIslandTheme: true, islandHue: 300, islandMode: 'dark' })
assert.notEqual(followDark.colors.cursor, followHue300.colors.cursor, '强调色随色相漂移')
// 派生色自身对比度（前景 vs 背景合成到框体基座）
const derived = deriveIslandTerminalColors(168, 'dark')
function composite(backdrop: { r: number; g: number; b: number; a: number }, colorHex: string): { r: number; g: number; b: number; a: number } {
  const c = parseTerminalColor(colorHex)!
  const a = c.a
  return { r: c.r * a + backdrop.r * (1 - a), g: c.g * a + backdrop.g * (1 - a), b: c.b * a + backdrop.b * (1 - a), a: 1 }
}
const derivedContrast = contrastBetween(parseTerminalColor(derived.foreground)!, composite({ r: 16, g: 20, b: 26, a: 1 }, derived.background))
assert.ok(derivedContrast >= 4.5, `深色派生前景对实际背景必须 ≥4.5:1，实际 ${derivedContrast.toFixed(2)}`)
const lightDerived = deriveIslandTerminalColors(252, 'light')
assert.ok(parseTerminalColor(lightDerived.background)!.r > 200, '浅色模式派生背景必须是亮色')
assert.ok(parseTerminalColor(lightDerived.foreground)!.r < 90, '浅色模式派生前景必须是暗色')
const lightContrast = contrastBetween(parseTerminalColor(lightDerived.foreground)!, parseTerminalColor(lightDerived.background)!)
assert.ok(lightContrast >= 7, `浅色派生前景/背景对比度必须充裕，实际 ${lightContrast.toFixed(2)}`)
// minContrast 全流水线：淡色 + 低对比预设也必须达标
const pipeline = buildTerminalTheme({ preset: 'solarized', bgOpacity: 0.85, minContrast: true })
assert.ok(pipeline.contrast >= 4.5, `全流水线后对比度达标，实际 ${pipeline.contrast}`)
assert.ok(pipeline.fgAdjusted || contrastBetween(parseTerminalColor(pipeline.colors.foreground)!, composite({ r: 16, g: 20, b: 26, a: 1 }, pipeline.colors.background)) >= 4.5)
// 跟随开关关闭时保持预设
const plain = buildTerminalTheme({ preset: 'onedark' })
assert.equal(plain.colors.background, '#282c34')
// hue 缺失时忽略跟随
const noHue = buildTerminalTheme({ preset: 'onedark', followIslandTheme: true })
assert.equal(noHue.colors.background, '#282c34', '未取到 --th 时安全回退预设')

// ---- 档位吸附 ----
assert.equal(snapToAllowed(0.92, [1, 0.95, 0.9, 0.85]), 0.9)
assert.equal(snapToAllowed(12000, [8000, 16000, 32000, 50000]), 8000)
assert.equal(snapToAllowed(60000, [8000, 16000, 32000, 50000]), 50000)

// ---- 每项目偏好（cwd 归一化键；LRU 上限 50）----
let prefs = updateProjectPref([], 'E:\\Work\\RepoA', { preset: 'dracula' }, 1000)
assert.deepEqual(prefs, [{ key: 'e:\\work\\repoa', pref: { preset: 'dracula' }, ts: 1000 }])
prefs = updateProjectPref(prefs, 'e:\\work\\repoa\\', { fontSize: 14 }, 2000) // 同项目（大小写/尾斜杠归一）
assert.equal(prefs.length, 1)
assert.deepEqual(prefs[0].pref, { preset: 'dracula', fontSize: 14 }, 'patch 合并保留旧字段')
assert.equal(prefs[0].ts, 2000)
prefs = updateProjectPref(prefs, 'D:\\other', { preset: 'solarized' }, 3000)
assert.equal(prefs[0].key, 'd:\\other', '新记录挪到最前')
assert.equal(lookupProjectPref(prefs, 'E:\\WORK\\REPOA')?.preset, 'dracula')
assert.equal(lookupProjectPref(prefs, undefined), null, '无 cwd 不查偏好')
assert.equal(lookupProjectPref(prefs, '   '), null)
assert.equal(lookupProjectPref([], 'e:\\work\\repoa'), null)
for (let i = 0; i < 60; i++) prefs = updateProjectPref(prefs, `E:\\proj\\p${i}`, { preset: 'island' }, 4000 + i)
assert.equal(prefs.length, 50, 'LRU 上限 50')
assert.equal(prefs[0].key, 'e:\\proj\\p59', '最新在前')
assert.ok(!prefs.some((entry) => entry.key === 'e:\\work\\repoa'), '最旧被裁掉')

// ---- 设置导出 / 导入（JSON；形状校验）----
const doc = buildTerminalSettingsDoc({
  settings: { ...normalizeTerminalWorkspace({}).settings, appearance: { ...normalizeTerminalWorkspace({}).settings.appearance, preset: 'dracula', fontSize: 14 }, defaultProfile: 'cmd', defaultCwd: 'E:\\work' },
  projectPrefs: [{ key: 'e:\\x', pref: { preset: 'island', fontSize: 12 }, ts: 1 }]
})
const parsed = parseTerminalSettingsDoc(doc)
assert.ok(parsed.ok)
assert.equal(parsed.value.settings.appearance.preset, 'dracula')
assert.equal(parsed.value.settings.defaultProfile, 'cmd')
assert.equal(parsed.value.settings.defaultCwd, 'E:\\work')
assert.equal(parsed.value.projectPrefs.length, 1)
const bad = parseTerminalSettingsDoc('not json')
assert.equal(bad.ok, false)
const badVersion = parseTerminalSettingsDoc('{"version":2,"settings":{}}')
assert.equal(badVersion.ok, false, '版本不匹配拒绝导入')
const noSettings = parseTerminalSettingsDoc('{"version":1}')
assert.equal(noSettings.ok, false, '缺 settings 段拒绝导入')
const clamped = parseTerminalSettingsDoc(JSON.stringify({ version: 1, settings: { appearance: { preset: 'nope', fontSize: 99, bgOpacity: 0.7, scrollback: 999, cursorStyle: 'dots' }, defaultProfile: 'fish' }, projectPrefs: [{ key: 'k', pref: { preset: 'nope', fontSize: 3 }, ts: 'x' }, { key: 'ok', pref: { preset: 'dracula' }, ts: 5 }] }))
assert.ok(clamped.ok)
if (clamped.ok) {
  assert.equal(clamped.value.settings.appearance.preset, 'island', '未知预设回退岛默认')
  assert.equal(clamped.value.settings.appearance.fontSize, 20, '越界字号钳制')
  assert.equal(clamped.value.settings.appearance.bgOpacity, 0.85, '档位外就近吸附')
  assert.equal(clamped.value.settings.appearance.scrollback, 8000)
  assert.equal(clamped.value.settings.appearance.cursorStyle, 'bar')
  assert.equal(clamped.value.settings.defaultProfile, 'powershell')
  assert.deepEqual(clamped.value.projectPrefs, [{ key: 'ok', pref: { preset: 'dracula' }, ts: 5 }], '无效偏好项剔除')
}
assert.equal(parseTerminalSettingsDoc(JSON.stringify({ version: 1, settings: {}, projectPrefs: 'x' })).ok, true, '坏 projectPrefs 段降级为空而不是拒绝')

// ---- ENV 键名校验（危险/PATH 类变量提示）----
assert.deepEqual(validateTerminalEnvKey(''), { ok: false, error: '变量名不能为空' })
assert.ok(!validateTerminalEnvKey('1BAD').ok)
assert.ok(!validateTerminalEnvKey('HAS SPACE').ok)
assert.ok(!validateTerminalEnvKey('A'.repeat(129)).ok)
const pathCheck = validateTerminalEnvKey('PATH')
assert.ok(pathCheck.ok && pathCheck.pathLike && pathCheck.hint!.includes('追加'), 'PATH 类变量给追加语义说明')
assert.ok(validateTerminalEnvKey('path').pathLike, '不分大小写')
assert.ok(validateTerminalEnvKey('API_KEY').ok && !validateTerminalEnvKey('API_KEY').pathLike)
assert.ok(TERMINAL_PATHLIKE_ENV_KEYS.includes('PATH'))

// ---- PATH 类变量追加合并（main/term-pty）----
const base = { PATH: 'C:\\Windows;C:\\Windows\\System32', TERM: 'xterm' }
const merged = mergeTerminalEnv(base, { PATH: 'E:\\tools', TERM: 'overwrite', NEW_KEY: 'v' })
assert.equal(merged.PATH, 'C:\\Windows;C:\\Windows\\System32;E:\\tools', 'PATH 追加（原值;新值）')
assert.equal(merged.TERM, 'overwrite', '普通键覆盖')
assert.equal(merged.NEW_KEY, 'v')
assert.equal(mergeTerminalEnv(base, {}).PATH, base.PATH)
assert.equal(mergeTerminalEnv(base).PATH, base.PATH, 'extra 缺省原样返回')
assert.equal(mergeTerminalEnv({}, { PATH: 'E:\\only' }).PATH, 'E:\\only', '基座无 PATH 时直接采用')
assert.equal(mergeTerminalEnv({ PATH: 'E:\\tools' }, { PATH: 'E:\\tools' }).PATH, 'E:\\tools', '重复追加去重')
assert.ok(mergeTerminalEnv({ PATH: 'a' }, { PYTHONPATH: 'b' }).PYTHONPATH, 'PYTHONPATH 同属追加类')

// ---- Shell 探测（注入 lookup，不发真实子进程）----
const shells = detectTerminalShells((file) => file.endsWith('wsl.exe') || file.endsWith('powershell.exe') || file.endsWith('cmd.exe'))
assert.equal(shells.powershell, true)
assert.equal(shells.cmd, true)
assert.equal(shells.wsl, true)
assert.equal(shells.pwsh, false, '未检出如实上报')

// ---- 工作区 normalize：旧文件兼容 + 新字段 ----
const oldState = normalizeTerminalWorkspace({ sessions: [], settings: { captureOutput: true } })
assert.equal(oldState.settings.defaultProfile, 'powershell', '旧文件补默认 Profile')
assert.equal(oldState.settings.appearance.preset, 'island')
assert.equal(oldState.settings.appearance.fontSize, 12) // R9 调优：默认 12.5 → 12
assert.equal(oldState.settings.appearance.scrollback, 8000)
assert.equal(oldState.settings.appearance.selCopy, true)
assert.equal(oldState.settings.appearance.blocks, true)
assert.deepEqual(oldState.projectPrefs, [], '旧文件补空项目偏好')
const presetState = normalizeTerminalWorkspace({
  settings: { appearance: { preset: 'nope', fontSize: 33, bgOpacity: 0.5, scrollback: 12345, cursorStyle: 'dots', selCopy: false, wrap: false, blocks: false } },
  projectPrefs: [{ key: 'e:\\a', pref: { preset: 'dracula', fontSize: 16 }, ts: 9 }, { bad: true }, { key: 'e:\\b', pref: { preset: 'zzz' }, ts: 8 }]
})
assert.equal(presetState.settings.appearance.preset, 'island', '非法预设回退')
assert.equal(presetState.settings.appearance.fontSize, 20)
assert.equal(presetState.settings.appearance.bgOpacity, 0.85)
assert.equal(presetState.settings.appearance.scrollback, 16000)
assert.equal(presetState.settings.appearance.cursorStyle, 'bar')
assert.equal(presetState.settings.appearance.selCopy, false, '显式关闭保留')
assert.equal(presetState.projectPrefs.length, 1, '无有效 pref 的项剔除')
assert.equal(presetState.projectPrefs[0].key, 'e:\\a')
assert.equal(presetState.projectPrefs[0].pref.preset, 'dracula')
assert.equal(presetState.projectPrefs[0].pref.fontSize, 16)

process.stdout.write('test-terminal-r5 passed\n')
