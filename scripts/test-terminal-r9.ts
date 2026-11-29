// 终端 R9 打磨与可达：TERMINAL_KEYMAP 键位表（结构完整 + 零冲突自检，性能守卫）/
// decoration 与块跟踪上限常量存在性 / 折叠阈值 50→40 的块语义 / 搜索历史纯函数 / 默认字号 12.5→12。
// 全部 raw-node 直跑（无 electron / DOM 依赖；logic/terminal.ts 纯函数）。
import assert from 'node:assert/strict'
import {
  findTerminalKeymapConflicts, normalizeTerminalAppearance, pushTerminalSearchHistory,
  shouldCollapseTerminalBlock, terminalBlockPill, TERMINAL_BLOCK_COLLAPSE_LINES,
  TERMINAL_BLOCK_TRACK_LIMIT, TERMINAL_KEYMAP, TERMINAL_SEARCH_DECORATION_LIMIT,
  TERMINAL_SEARCH_HISTORY_MAX, type TerminalKeymapEntry
} from '../src/renderer/src/logic/terminal.ts'

// ---- R9-1 / R9-6 键位表：结构完整 + 正式表零冲突（速查浮层与实际键位共用同一数据源）----
assert.ok(TERMINAL_KEYMAP.length >= 12, `键位表应覆盖终端全部自定义键位，实际 ${TERMINAL_KEYMAP.length} 条`)
for (const entry of TERMINAL_KEYMAP) {
  assert.ok(entry.keys.trim(), '每条键位必须有组合键文本')
  assert.ok(entry.action.trim(), '每条键位必须有动作说明（中文，描述用途）')
  assert.ok(entry.group, '每条键位必须属于一个功能分组')
}
assert.ok(TERMINAL_KEYMAP.some((e) => e.keys === '?'), '速查浮层入口 ? 必须在表中')
assert.ok(TERMINAL_KEYMAP.some((e) => e.keys === 'Ctrl+Shift+F'), '搜索键位在表中')
assert.ok(TERMINAL_KEYMAP.some((e) => e.keys.startsWith('Alt+↑')), '块导航键位在表中')
assert.ok(TERMINAL_KEYMAP.some((e) => e.keys === 'Ctrl+Shift+P'), '提示词库直发键位在表中')
assert.ok(TERMINAL_KEYMAP.some((e) => e.keys === 'Ctrl+Shift+K'), '快捷命令面板键位在表中')
assert.deepEqual(findTerminalKeymapConflicts(TERMINAL_KEYMAP), [], '正式键位表必须零冲突（冲突即改绑后入库）')
// 冲突检测器自身行为：归一化（去空白 + 小写）判同键；/ 拆变体参与判重
const dup: TerminalKeymapEntry[] = [
  { keys: 'Ctrl+J', action: '动作一', group: '搜索' },
  { keys: 'ctrl  j', action: '动作二', group: '剪贴板' }
]
const dupHit = findTerminalKeymapConflicts(dup)
assert.equal(dupHit.length, 1, '同键不同写法应判冲突')
assert.equal(dupHit[0].actions.length, 2, '冲突组收集全部动作')
assert.equal(
  findTerminalKeymapConflicts([{ keys: 'A / B', action: 'x', group: '搜索' }, { keys: 'B', action: 'y', group: '搜索' }]).length,
  1, '/ 拆变体后与单键判冲突'
)
assert.deepEqual(findTerminalKeymapConflicts([{ keys: 'Ctrl+A', action: 'x', group: '搜索' }, { keys: 'Ctrl+B', action: 'y', group: '搜索' }]), [], '不同键不误报')

// ---- R9-10 性能守卫：decoration / 块跟踪上限常量存在且不得放松 ----
assert.equal(TERMINAL_BLOCK_TRACK_LIMIT, 500, '块跟踪上限 = decoration 上限（1 块 1 decoration）')
assert.equal(TERMINAL_SEARCH_DECORATION_LIMIT, 400, '搜索高亮 decoration 上限（长缓冲 DOM 风暴保护）')
assert.ok(TERMINAL_BLOCK_TRACK_LIMIT <= 500, '块跟踪上限不得高于 500')
assert.ok(TERMINAL_SEARCH_DECORATION_LIMIT <= 400, '搜索 decoration 上限不得高于 400')
// R9-5 折叠阈值调优：50 → 40（更早折叠、块扫描更快）
assert.equal(TERMINAL_BLOCK_COLLAPSE_LINES, 40, '折叠阈值默认 40')
assert.equal(shouldCollapseTerminalBlock(null), false, '未量出高度的块不折叠')
assert.equal(shouldCollapseTerminalBlock(40), false, '阈值语义：40 行不折叠（严格大于才折叠）')
assert.equal(shouldCollapseTerminalBlock(41), true, '41 行可折叠')
assert.equal(terminalBlockPill(0, 40), '✓ 0', 'pill 行数角标与折叠阈值同档：40 行不追加')
assert.equal(terminalBlockPill(0, 41), '✓ 0 · 41行', 'pill 41 行追加行数角标')

// ---- R9-11 搜索历史：去重置顶、trim、上限 8、空查询不入 ----
assert.deepEqual(pushTerminalSearchHistory([], 'git status'), ['git status'], '首条入历史')
assert.deepEqual(pushTerminalSearchHistory(['a', 'b'], 'a'), ['a', 'b'], '重复查询去重置顶')
assert.deepEqual(pushTerminalSearchHistory(['a', 'b'], '  a  '), ['a', 'b'], '查询先 trim 再判重')
assert.deepEqual(pushTerminalSearchHistory(['a'], '   '), ['a'], '空查询不入历史且不破坏原数组')
const capped = pushTerminalSearchHistory(['1', '2', '3', '4', '5', '6', '7', '8'], '9')
assert.equal(capped.length, TERMINAL_SEARCH_HISTORY_MAX, '默认上限 8 条')
assert.equal(capped[0], '9', '最新查询在最前')
assert.deepEqual(pushTerminalSearchHistory(['1', '2'], '3', 2), ['3', '1'], '自定义上限生效')

// ---- R9-5 默认值调优：字号 12.5 → 12（与岛整体排版一致）；旧显式值仍兼容 ----
assert.equal(normalizeTerminalAppearance({}).fontSize, 12, '缺省字号默认 12')
assert.equal(normalizeTerminalAppearance({ fontSize: 12.5 }).fontSize, 12.5, '旧配置里的显式 12.5 仍接受（向后兼容，不强制迁移）')
assert.equal(normalizeTerminalAppearance({ fontSize: 99 }).fontSize, 20, '越界仍钳制到上界')

process.stdout.write('test-terminal-r9: 键位表 16 条零冲突 · 上限常量（块 500 / 搜索 decoration 400）· 折叠阈值 40 · 搜索历史上限 8 · 默认字号 12 全部通过\n')
