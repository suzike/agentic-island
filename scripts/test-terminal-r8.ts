// 终端 R8 系统联动深化纯逻辑：git 脉冲节流 / 复盘命令清单 / 错误-解法配对 / 本地命令建议 /
// 关闭 TODO 收集 / 命令别名 / 自定义高亮词表 / 目录列表行识别 / 目录收藏 / 仓库分组单向同步 /
// 迷你条终端池状态推导 / 工作区存储与设置导出导入的新字段兼容。
// 全部 raw-node 直跑（无 electron / DOM 依赖）。
import assert from 'node:assert/strict'
import { normalizeTerminalWorkspace } from '../src/main/terminal-workspace-store.ts'
import {
  buildTerminalSessionCommandList, buildTerminalSettingsDoc, collectTerminalOpenTodos,
  expandTerminalAlias, findTerminalHighlightLines, mergeRepoWorkspaceGroups, normalizeTerminalAliases,
  normalizeTerminalHighlightWords, pairTerminalSolved, parseTerminalDirListingLine,
  parseTerminalSettingsDoc, normalizeTerminalCommandKey, suggestTerminalCommands,
  terminalGitPulseDue, toggleTerminalCwdFavorite,
  type TerminalHistoryEntry, type TerminalSolvedPair
} from '../src/renderer/src/logic/terminal.ts'
import { deriveAmbientStatus } from '../src/renderer/src/logic/ambientBar.ts'

// ---- R8-1 git 脉冲节流 ----
assert.equal(terminalGitPulseDue(undefined, 1000, 8000), true, '首脉冲放行')
assert.equal(terminalGitPulseDue(9000, 10000, 8000), false, '同 cwd 间隔内抑制')
assert.equal(terminalGitPulseDue(1000, 9001, 8000), true, '超过间隔放行')
assert.equal(terminalGitPulseDue(5000, 4000, 8000), true, '时钟回拨（now < last）放行不卡死')
assert.equal(terminalGitPulseDue(0, 1000, 0), true, 'minInterval=0 = 不节流，恒放行')

// ---- R8-3 会话命令清单（复盘 detail）----
const hist: TerminalHistoryEntry[] = [
  { id: 3, sessionId: 's1', sessionName: 'PS 1', command: 'git push', cwd: 'E:\\r', ts: 3000, exitCode: 0, durationMs: 1500 },
  { id: 2, sessionId: 's1', sessionName: 'PS 1', command: 'npm test', cwd: 'E:\\r', ts: 2000, exitCode: 1, durationMs: 950 },
  { id: 1, sessionId: 's2', sessionName: 'PS 2', command: 'Get-Location', ts: 1000, exitCode: 0, durationMs: 30 },
  { id: 4, sessionId: 's1', sessionName: 'PS 1', command: 'echo done', ts: 4000 }
]
const list = buildTerminalSessionCommandList(hist, 's1')
assert.ok(list.includes('1. npm test — exit 1 · 950ms'), '按时间正序编号 + exit + 耗时（<1s 用 ms）')
assert.ok(list.includes('2. git push — exit 0 · 1.5s'), '≥1s 用 s 并保留一位小数')
assert.ok(list.includes('3. echo done — 运行中'), '无退出码标运行中')
assert.ok(!list.includes('Get-Location'), '不串其他会话')
const capped = buildTerminalSessionCommandList([
  ...Array.from({ length: 15 }, (_, i): TerminalHistoryEntry => ({ id: i, sessionId: 'sx', sessionName: 'x', command: `cmd-${i}`, ts: i, exitCode: 0, durationMs: 10 }))
], 'sx', 5)
assert.ok(capped.includes('…共 15 条'), '超 max 折叠总数')
assert.equal(capped.split('\n').length, 6, '折叠后 5 条清单 + 1 行总数')
assert.equal(buildTerminalSessionCommandList(hist, 'nope'), '', '无记录返回空串（不写空复盘条目）')

// ---- R8-7 错误→解法配对 ----
assert.equal(normalizeTerminalCommandKey('  Git STATUS  --short\n'), 'git status --short', '归一化：去首尾空白、压缩空白、小写')
let pending: TerminalSolvedPair[] = [{ sessionId: 'a', command: 'npm run build', problem: 'TS2304: x', failedAt: 1 }]
let r1 = pairTerminalSolved(pending, 'a', 'npm run build', 0, '')
assert.ok(r1.solved && r1.solved.problem === 'TS2304: x', '同命令 exit 0 → 配对成功且保留问题现场')
assert.equal(r1.pairs.length, 0, '配对后从待解表移除')
let r2 = pairTerminalSolved(r1.pairs, 'a', 'npm run build', 0, '')
assert.equal(r2.solved, null, '已移除的候选不重复配对')
let r3 = pairTerminalSolved(pending, 'a', 'NPM  RUN  BUILD ', 2, 'new error')
assert.equal(r3.solved, null, '非零退出不配对')
assert.equal(r3.pairs[0].problem, 'new error', '再次失败刷新现场')
let r4 = pairTerminalSolved(r3.pairs, 'b', 'npm run build', 0, '')
assert.equal(r4.solved, null, '不同会话不配对')
const empty = pairTerminalSolved([], 'a', 'x', 0, '')
assert.deepEqual(empty, { pairs: [], solved: null }, '空待解表安全')

// ---- R8-8 本地命令建议 ----
const sugHist: TerminalHistoryEntry[] = [
  { id: 1, sessionId: 'a', sessionName: 'x', command: 'git status', cwd: 'E:\\proj', ts: 1 },
  { id: 2, sessionId: 'a', sessionName: 'x', command: 'git status', cwd: 'E:\\proj', ts: 2 },
  { id: 3, sessionId: 'a', sessionName: 'x', command: 'git status', cwd: 'E:\\other', ts: 3 },
  { id: 4, sessionId: 'a', sessionName: 'x', command: 'npm run typecheck', cwd: 'E:\\proj', ts: 4 },
  { id: 5, sessionId: 'a', sessionName: 'x', command: 'git status --short', cwd: 'E:\\proj', ts: 5 }
]
const sug1 = suggestTerminalCommands(sugHist, 'E:\\proj', '', 3)
assert.equal(sug1[0].command, 'git status', 'cwd 命中权重高：git status（3 次本目录）排第一')
assert.equal(sug1[0].sameCwd, true, 'sameCwd 标记')
const sug2 = suggestTerminalCommands(sugHist, 'E:\\proj', 'git st', 3)
assert.ok(sug2.every((s) => s.command.toLowerCase().startsWith('git st')), '草稿前缀过滤')
assert.ok(!sug2.some((s) => s.command.toLowerCase() === 'git st'), '排除与草稿完全相同的命令')
assert.ok(sug2.length >= 1, '有前缀命中')
assert.deepEqual(suggestTerminalCommands([], 'E:\\x', '', 3), [], '空历史无建议')
assert.deepEqual(suggestTerminalCommands(sugHist, undefined, 'npm', 3).map((s) => s.command), ['npm run typecheck'], '无 cwd 也能按前缀命中')

// ---- R8-9 关闭 TODO 收集 ----
const todos = collectTerminalOpenTodos([
  { todoRows: [{ row: 0, text: 'TODO: 修复登录' }, { row: 3, text: '  FIXME 空指针 ' }] },
  { todoRows: [{ row: 1, text: 'todo: 修复登录' }, { row: 2, text: '' }] },
  undefined,
  { todoRows: null }
])
assert.deepEqual(todos, ['TODO: 修复登录', 'FIXME 空指针'], '去空白、去重（大小写不敏感）、丢空行')
assert.equal(collectTerminalOpenTodos(undefined).length, 0, '无块数据安全')
const manyTodos = collectTerminalOpenTodos(Array.from({ length: 30 }, (_, i) => ({ todoRows: [{ row: 0, text: `todo-${i}` }] })))
assert.equal(manyTodos.length, 20, '上限 20 条')

// ---- R8-11 命令别名 ----
assert.deepEqual(normalizeTerminalAliases([{ alias: ' gs ', command: ' git status --short ' }, { alias: 'gs', command: 'x' }, { alias: 'a b', command: 'x' }, { alias: '', command: 'x' }, { alias: 'ok', command: '' }, 42 as unknown as { alias: string }]), [{ alias: 'gs', command: 'git status --short' }], '去空白、单 token 校验、大小写不敏感去重、丢坏条目')
assert.deepEqual(expandTerminalAlias('gs', [{ alias: 'gs', command: 'git status' }]), 'git status', '整条命中展开')
assert.deepEqual(expandTerminalAlias('GS --short', [{ alias: 'gs', command: 'git status' }]), 'git status --short', '首 token 命中（大小写不敏感）+ 参数保留')
assert.equal(expandTerminalAlias('git status', [{ alias: 'gs', command: 'git status' }]), 'git status', '未命中原样返回')
assert.equal(expandTerminalAlias('gstx', [{ alias: 'gst', command: 'git stash' }]), 'gstx', '前缀粘连非 token 不展开')
assert.equal(expandTerminalAlias('  gs  ', [{ alias: 'gs', command: 'git status' }]), 'git status', '首尾空白展开')
assert.equal(expandTerminalAlias('gs', []), 'gs', '空别名表原样返回')

// ---- R8-12 自定义高亮词表 ----
assert.deepEqual(normalizeTerminalHighlightWords([{ word: ' WARN ', color: 'warn' }, { word: 'warn', color: 'danger' }, { word: '' }, { word: 'ok' }, { word: 'x'.repeat(50) }, { word: 'badcolor', color: 'pink' }]), [{ word: 'WARN', color: 'warn' }, { word: 'ok' }, { word: 'badcolor' }], '去空白、去重（保留首条颜色）、超 40 字丢弃、非法颜色剥离（词保留走默认色）')
const hlLines = findTerminalHighlightLines('all good\nuse WARN level\nfine\nDEPRECATED api', [{ word: 'warn', color: 'warn' }, { word: 'deprecated' }])
assert.deepEqual(hlLines, [{ row: 1, text: 'use WARN level', color: 'warn' }, { row: 3, text: 'DEPRECATED api' }], '行号 0 起 + 首个命中词的颜色 + 行文本截理')
assert.equal(findTerminalHighlightLines('no hits', [{ word: 'zzz' }]).length, 0, '无命中返回空')

// ---- R8-13 目录列表行识别（PowerShell Get-ChildItem 表输出）----
assert.deepEqual(parseTerminalDirListingLine('d-----         2026/11/29   10:00    sub-folder'), { name: 'sub-folder' }, '标准 PS 目录行')
assert.deepEqual(parseTerminalDirListingLine('d-r----  2026/11/29 10:00   my data dir'), { name: 'my data dir' }, '属性位 + 末列含空格目录名')
assert.deepEqual(parseTerminalDirListingLine('-a----  2026/11/29 10:00   file.txt'), null, '文件行（- 开头）不命中')
assert.equal(parseTerminalDirListingLine('Mode                 LastWriteTime         Length Name'), null, '表头 Mode 不命中（大写 M）')
assert.equal(parseTerminalDirListingLine('    Directory: E:\\tmp'), null, 'Directory: 标题行不命中')
assert.equal(parseTerminalDirListingLine('d-----'), null, '无名称列不命中')
assert.equal(parseTerminalDirListingLine(''), null, '空行不命中')
assert.equal(parseTerminalDirListingLine('x'.repeat(300) + '  d-----  name'), null, '超长行不命中')

// ---- R8-14 目录收藏 ----
const favs0: string[] = []
const favs1 = toggleTerminalCwdFavorite(favs0, 'E:\\proj\\repo')
assert.deepEqual(favs1, ['E:\\proj\\repo'], '收藏追加')
const favs2 = toggleTerminalCwdFavorite(favs1, 'e:/proj/repo/')
assert.deepEqual(favs2, [], '归一化键相同 → 再点取消收藏（正反斜杠与尾分隔符等价）')
assert.equal(toggleTerminalCwdFavorite(favs0, undefined).length, 0, '无 cwd 不动')
assert.equal(toggleTerminalCwdFavorite(favs0, '   ').length, 0, '空白 cwd 不动')
const favsMany = Array.from({ length: 25 }, (_, i) => `E:\\r${i}`)
assert.equal(toggleTerminalCwdFavorite(favsMany, 'E:\\new').length, 20, '收藏上限 20')

// ---- R8-15 仓库 → 工作区分组单向同步 ----
const merged = mergeRepoWorkspaceGroups([{ id: 'g1', name: 'proj', cwd: 'E:\\proj\\repo', lastOpenedAt: 9 }], ['E:\\proj\\repo', 'E:\\other\\repo'])
assert.equal(merged.added, 1, '已收录（归一化键相同）不重复入组')
assert.equal(merged.groups.length, 2, '缺失的补入')
assert.equal(merged.groups[0].lastOpenedAt, 9, '用户已有分组原样保留')
assert.deepEqual(mergeRepoWorkspaceGroups([], []).added, 0, '空输入安全')
assert.equal(mergeRepoWorkspaceGroups([], ['', '   ']).added, 0, '坏路径跳过')
assert.equal(mergeRepoWorkspaceGroups([{ id: 'g', name: 'x', cwd: 'e:/proj/repo', lastOpenedAt: 1 }], ['E:\\PROJ\\REPO\\']).added, 0, '键归一化（大小写/斜杠/尾分隔符）判重')

// ---- R8-10 迷你条终端池状态推导 ----
const base = { pending: 0, waiting: 0, dueTodos: 0, runningAgents: 0 }
const stTerm = deriveAmbientStatus({ ...base, terminals: { sessions: 3, running: 2, suspended: 1, lost: 0 } })
assert.equal(stTerm.kind, 'running', '有运行中命令 → 终端执行中')
assert.equal(stTerm.target, 'term', '点击回终端分区')
assert.ok(stTerm.detail.includes('2'), 'detail 带运行数')
const stLost = deriveAmbientStatus({ ...base, terminals: { sessions: 2, running: 1, suspended: 0, lost: 1 } })
assert.equal(stLost.kind, 'quiet', '断连优先于执行中（需要人介入）')
assert.ok(stLost.label.includes('断连'), '断连标签')
const stIdle = deriveAmbientStatus({ ...base, terminals: { sessions: 1, running: 0, suspended: 0, lost: 0 } })
assert.equal(stIdle.kind, 'idle', '无运行/断连不打扰 idle')
const stAgent = deriveAmbientStatus({ ...base, runningAgents: 2, terminals: { sessions: 1, running: 3, suspended: 0, lost: 0 } })
assert.equal(stAgent.kind, 'running', 'Agent 运行优先于终端（同为 running 档）')
assert.equal(stAgent.target, 'agents', 'Agent 目标分区不变')
const stApproval = deriveAmbientStatus({ ...base, pending: 1, terminals: { sessions: 1, running: 3, suspended: 0, lost: 0 } })
assert.equal(stApproval.kind, 'approval', '审批权重恒高于终端状态')

// ---- 工作区存储 normalize：新字段（aliases/highlightWords/cwdFavorites）落盘兼容 ----
const ws = normalizeTerminalWorkspace({
  version: 2,
  settings: {
    aliases: [{ alias: 'gs', command: 'git status' }, { alias: 'bad alias', command: 'x' }, { alias: 'gs', command: 'dup' }],
    highlightWords: [{ word: 'WARN', color: 'warn' }, { word: 'warn' }, { word: 'bad', color: 'nope' }],
    cwdFavorites: ['E:\\proj', 'e:/proj/', '  ', 42]
  }
})
assert.deepEqual(ws.settings.aliases, [{ alias: 'gs', command: 'git status' }], '别名清洗去重')
assert.deepEqual(ws.settings.highlightWords, [{ word: 'WARN', color: 'warn' }, { word: 'bad' }], '高亮词清洗（首条颜色保留、非法颜色剥离、重复丢弃）')
assert.deepEqual(ws.settings.cwdFavorites, ['E:\\proj', 'e:/proj/'], '目录收藏清洗（保留原文、去空白项与非字符串）')
const wsDefault = normalizeTerminalWorkspace({ version: 2 })
assert.deepEqual(wsDefault.settings.aliases, [], '缺省别名空表（旧存档兼容）')
assert.deepEqual(wsDefault.settings.highlightWords, [], '缺省高亮词空表')
assert.deepEqual(wsDefault.settings.cwdFavorites, [], '缺省收藏空表')

// ---- 设置导出 / 导入：R8 字段往返 ----
const doc = JSON.parse(buildTerminalSettingsDoc({
  settings: { aliases: [{ alias: 'gs', command: 'git status' }], highlightWords: [{ word: 'FAIL', color: 'danger' }], cwdFavorites: ['E:\\proj'] },
  projectPrefs: []
} as Parameters<typeof buildTerminalSettingsDoc>[0]['settings'] & Record<string, unknown>) as string)
assert.deepEqual(doc.settings.aliases, [{ alias: 'gs', command: 'git status' }], '导出含别名')
assert.deepEqual(doc.settings.highlightWords, [{ word: 'FAIL', color: 'danger' }], '导出含高亮词')
assert.deepEqual(doc.settings.cwdFavorites, ['E:\\proj'], '导出含目录收藏')
const round = parseTerminalSettingsDoc(JSON.stringify(doc))
assert.ok(round.ok, '导入校验通过')
if (round.ok) {
  assert.deepEqual(round.value.settings.aliases, [{ alias: 'gs', command: 'git status' }], '导入别名往返一致')
  assert.deepEqual(round.value.settings.highlightWords, [{ word: 'FAIL', color: 'danger' }], '导入高亮词往返一致')
  assert.deepEqual(round.value.settings.cwdFavorites, ['E:\\proj'], '导入收藏往返一致')
}
const legacy = parseTerminalSettingsDoc(JSON.stringify({ version: 1, exportedAt: 'x', settings: { appearance: {} }, projectPrefs: [] }))
assert.ok(legacy.ok && legacy.value.settings.aliases?.length === 0, '旧版导出文件（无 R8 字段）导入不报错、按空表处理')

console.log('test-terminal-r8: all assertions passed')
