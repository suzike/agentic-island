// node --experimental-strip-types scripts/test-super-capability.ts
// WP-14 能力矩阵：MCP 键名映射、~/.claude.json 与 ~/.codex/config.toml 简易解析、行列规范、人工标注覆盖。
// 临时目录夹具 + 注入 readFile，不读真实 home，缺文件/坏文件一律空集不抛错。
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildMatrix, familiesOf, scanHome, TOOL_FAMILIES, TOOL_FAMILY_NOTES } from '../src/main/super/capability.ts'
import type { ToolFamily } from '../src/main/super/capability.ts'

// MCP 服务器键名 → 标准工具族
assert.deepEqual(familiesOf('matlab'), ['MATLAB'])
assert.deepEqual(familiesOf('matlab-simulink'), ['MATLAB', 'Simulink'], '一个名字可命中多族')
assert.deepEqual(familiesOf('Feishu-Tools'), ['飞书'])
assert.deepEqual(familiesOf('lark-mcp'), ['飞书'])
assert.deepEqual(familiesOf('canoe-restbus'), ['CANoe'])
assert.deepEqual(familiesOf('Polarion-MCP'), ['Polarion'])
assert.deepEqual(familiesOf('playwright-browser'), ['Browser'])
assert.deepEqual(familiesOf('zcode'), ['ZCode'])
assert.deepEqual(familiesOf('sequential-thinking'), [])
assert.equal(TOOL_FAMILIES.length, 7)
assert.equal(TOOL_FAMILIES[0], 'MATLAB')
assert.equal(TOOL_FAMILIES[TOOL_FAMILIES.length - 1], 'ZCode')
assert.match(TOOL_FAMILY_NOTES.MATLAB!, /全量 MBD 自动化：看模型\/自动建模\/批量处理\/写需求\/写测试模型/)
console.log('通过：MCP 键名到标准工具族的映射与固定列序。')

// 注入 readFile 包装（不碰真实 home）
{
  const set = await scanHome('/home/fixture', ['claude'], async () =>
    '{"mcpServers":{"canoe":{}},"projects":{"E:/x":{"mcpServers":{"feishu":{}}}}}')
  assert.deepEqual([...set].sort(), ['CANoe', '飞书'], 'user 级与 projects 级都计入')
}
{
  const set = await scanHome('/home/fixture', ['codex'], async () =>
    'model = "x"\n[mcp_servers.polarion]\nurl = "u"\n\n[mcp_servers."browser-mcp"]\ncommand = "npx"\n')
  assert.deepEqual([...set].sort(), ['Browser', 'Polarion'], 'toml 段名裸写与带引号都算')
}
{
  const set = await scanHome('/home/fixture', ['zcode'], async () => { throw new Error('不应读文件') })
  assert.deepEqual([...set], ['ZCode'], 'zcode 内置插件原生驱动，无需配置文件')
}
{
  const set = await scanHome('/home/fixture', ['claude', 'codex'], async () => { throw new Error('boom') })
  assert.equal(set.size, 0, '读文件抛错 → 空集不抛')
}
console.log('通过：readFile 注入、按 use 过滤、zcode 内置族。')

// 临时目录夹具：真实文件布局
const home = mkdtempSync(join(tmpdir(), 'island-capability-'))
try {
  writeFileSync(join(home, '.claude.json'), JSON.stringify({
    mcpServers: { matlab: { command: 'npx' }, 'feishu-tools': {}, 'canoe-restbus': {} },
    projects: { 'E:/proj': { mcpServers: { 'Polarion-MCP': {} } }, other: {} },
  }))
  mkdirSync(join(home, '.codex'))
  writeFileSync(join(home, '.codex', 'config.toml'), 'model = "x"\n[mcp_servers.polarion]\nurl = "u"\n\n[mcp_servers."browser-mcp"]\ncommand = "npx"\n')
  const both = await scanHome(home, ['claude', 'codex'])
  assert.deepEqual([...both].sort(), ['Browser', 'CANoe', 'MATLAB', 'Polarion', '飞书'])
  const claudeOnly = await scanHome(home, ['claude'])
  assert.deepEqual([...claudeOnly].sort(), ['CANoe', 'MATLAB', 'Polarion', '飞书'])
  const codexOnly = await scanHome(home, ['codex'])
  assert.deepEqual([...codexOnly].sort(), ['Browser', 'Polarion'])
  const unused = await scanHome(home, ['command', 'acp'])
  assert.equal(unused.size, 0, '阵列里没用的插件不去读它的配置')
  console.log('通过：真实临时目录扫描与按 use 过滤。')
} finally {
  rmSync(home, { recursive: true, force: true })
}

// 缺文件 / 坏文件 → 空集不抛错
{
  const empty = mkdtempSync(join(tmpdir(), 'island-capability-empty-'))
  try {
    assert.equal((await scanHome(empty, ['claude', 'codex'])).size, 0)
    writeFileSync(join(empty, '.claude.json'), '{bad json')
    assert.equal((await scanHome(empty, ['claude', 'codex'])).size, 0)
  } finally {
    rmSync(empty, { recursive: true, force: true })
  }
  console.log('通过：缺文件与坏文件按空集处理。')
}

// 矩阵行列规范：行=已知阵容+rules agents（去重），列=固定工具族；manual 覆盖 scan
{
  const set = (xs: ToolFamily[]) => new Set<ToolFamily>(xs)
  const scanned = { claude: set(['MATLAB', '飞书', 'Polarion']), codex: set(['Polarion', 'Browser']), zcode: set(['ZCode']) }
  const manual = { dsh: { MATLAB: true, CANoe: false }, claude: { Simulink: true } }
  const m = buildMatrix(scanned, manual, [{ id: 'claude', label: 'Claude Code' }, { id: 'modeler', label: '建模工' }])
  assert.deepEqual(m.agents.map((a) => a.id), ['codex', 'claude', 'zcode', 'dsh', 'modeler'], '已知阵容在前，rules agents 追加且同 id 去重')
  for (const row of m.agents) assert.deepEqual(row.tools.map((t) => t.name), [...TOOL_FAMILIES], '列固定且同序')
  const claude = m.agents[1]!
  assert.equal(claude.label, 'Claude Code')
  const matlab = claude.tools.find((t) => t.name === 'MATLAB')!
  assert.equal(matlab.source, 'scan')
  assert.equal(matlab.ok, true)
  const simulink = claude.tools.find((t) => t.name === 'Simulink')!
  assert.equal(simulink.source, 'manual', '人工标注覆盖扫描 miss')
  assert.equal(simulink.ok, true)
  assert.equal(claude.tools.find((t) => t.name === 'Browser')!.ok, false)
  const zcode = m.agents[2]!
  assert.equal(zcode.note, 'autoloop 内置 zcode 插件原生驱动')
  assert.equal(zcode.tools.find((t) => t.name === 'ZCode')!.ok, true)
  const dsh = m.agents[3]!
  const dshMatlab = dsh.tools.find((t) => t.name === 'MATLAB')!
  assert.equal(dshMatlab.source, 'manual')
  assert.equal(dshMatlab.ok, true)
  const dshCanoe = dsh.tools.find((t) => t.name === 'CANoe')!
  assert.equal(dshCanoe.source, 'manual', '人工标注 false 也算 manual')
  assert.equal(dshCanoe.ok, false)
  const modeler = m.agents[4]!
  assert.equal(modeler.label, '建模工')
  assert.ok(modeler.tools.every((t) => t.source === 'scan' && !t.ok), '无任何数据的 rules agent 全列 scan false')
  console.log('通过：行列规范、scan/manual 取值优先级、ZCode 行 note 与 MATLAB 列说明。')
}

console.log('test-super-capability 全部通过。')
