// 终端 R2 块状输出纯逻辑：块状态判定 / 角标文案 / 折叠摘要与阈值 / 块导航 / 上限裁剪。
// R3 追加：错误行旗标 / 引号智能选中 / 正则搜索匹配 / 块 Markdown 围栏 / 搜索命中→块映射。
// R4 追加：TODO 词表 / 脚本路径识别 / 拖拽引号 / 发送历史 / 会话导出。
// 全部走 logic/terminal.ts 的纯函数（raw-node 直跑，无 electron / DOM 依赖）。
import assert from 'node:assert/strict'
import { addTerminalSend, buildTerminalSearchMatcher, buildTerminalSessionExport, capTerminalBlocks, dropTerminalPaths, filterTerminalSends, findTerminalErrorLines, isTerminalScriptPath, shouldCollapseTerminalBlock, terminalBlockHits, terminalBlockMarkdown, terminalBlockNavTarget, terminalBlockPill, terminalBlockStatus, terminalBlockSummary, terminalQuoteSpan, TERMINAL_ERROR_WORDS, TERMINAL_TODO_WORDS } from '../src/renderer/src/logic/terminal.ts'

// 块状态：未收到退出码 = 运行中；0 = 成功；非零 = 失败
assert.equal(terminalBlockStatus(undefined), 'running')
assert.equal(terminalBlockStatus(0), 'ok')
assert.equal(terminalBlockStatus(7), 'fail')
assert.equal(terminalBlockStatus(-1), 'fail')

// 角标文案：✓ / ✗ / 运行中；长块（>40 行，R9 调优 50→40）追加行数，未量出高度（null/undefined）不追加
assert.equal(terminalBlockPill(undefined), '● 运行中')
assert.equal(terminalBlockPill(0), '✓ 0')
assert.equal(terminalBlockPill(7), '✗ 7')
assert.equal(terminalBlockPill(0, null), '✓ 0')
assert.equal(terminalBlockPill(0, 12), '✓ 0')
assert.equal(terminalBlockPill(0, 40), '✓ 0')
assert.equal(terminalBlockPill(0, 41), '✓ 0 · 41行')
assert.equal(terminalBlockPill(3, 120), '✗ 3 · 120行')

// 折叠摘要：exit + 耗时 + 首行（首行截 60 字）
assert.equal(terminalBlockSummary({ exitCode: 0, durationMs: 900, firstLine: 'README.md' }), '✓ 0 · 900ms · README.md')
assert.equal(terminalBlockSummary({ exitCode: 2, durationMs: 4300, firstLine: '' }), '✗ 2 · 4.3s')
assert.equal(terminalBlockSummary({}), '● 运行中')
assert.equal(terminalBlockSummary({ exitCode: 0, durationMs: 10, firstLine: 'x'.repeat(80) }).length, '✓ 0 · 10ms · '.length + 60)
assert.ok(terminalBlockSummary({ exitCode: 1, firstLine: '错误信息' }).includes('错误信息'))

// 折叠阈值：>40 行才可折叠（R9 调优 50→40）；运行中（null/undefined）一律不可；阈值可自定义
assert.equal(shouldCollapseTerminalBlock(null), false)
assert.equal(shouldCollapseTerminalBlock(undefined), false)
assert.equal(shouldCollapseTerminalBlock(0), false)
assert.equal(shouldCollapseTerminalBlock(40), false)
assert.equal(shouldCollapseTerminalBlock(41), true)
assert.equal(shouldCollapseTerminalBlock(80, 60), true)
assert.equal(shouldCollapseTerminalBlock(59, 60), false)

// 块导航：块起始行中找相邻目标；无候选（顶到底）返回 null；乱序输入也能正确取相邻
const starts = [12, 40, 90, 130]
assert.equal(terminalBlockNavTarget(starts, 12, -1), null, '已在最顶块，向上无目标')
assert.equal(terminalBlockNavTarget(starts, 12, 1), 40)
assert.equal(terminalBlockNavTarget(starts, 13, -1), 12)
assert.equal(terminalBlockNavTarget(starts, 41, -1), 40)
assert.equal(terminalBlockNavTarget(starts, 41, 1), 90)
assert.equal(terminalBlockNavTarget(starts, 130, 1), null, '已在最底块，向下无目标')
assert.equal(terminalBlockNavTarget(starts, 200, 1), null)
assert.equal(terminalBlockNavTarget(starts, 0, 1), 12)
assert.equal(terminalBlockNavTarget([90, 12, 130, 40], 50, -1), 40, '乱序输入取相邻仍正确')
assert.equal(terminalBlockNavTarget([], 5, 1), null)

// 上限裁剪：只保留最近 max 块（头部为最旧被丢弃）；未超限保持原数组
const seq = [1, 2, 3, 4, 5]
assert.deepEqual(capTerminalBlocks(seq, 3), [3, 4, 5])
assert.deepEqual(capTerminalBlocks(seq, 5), seq)
assert.deepEqual(capTerminalBlocks(seq, 10), seq)
assert.deepEqual(capTerminalBlocks([], 1), [])
assert.equal(capTerminalBlocks(seq, 3)[0], 3, '丢弃方向必须是最旧（头部），最新块永远保留')

// ===== R3 输出智能与导航纯逻辑 =====

// 错误行旗标：默认词表（ERROR/FATAL/失败，不分大小写）；行号 0 起始、内容去尾空格截 120 字；词表可整体替换
assert.deepEqual(TERMINAL_ERROR_WORDS, ['ERROR', 'FATAL', '失败'])
const errText = ['build ok', 'ERROR: cannot find module', 'warning: deprecated', 'FATAL _boot failure_', '  编译失败：3 个错误  ', '']
assert.deepEqual(findTerminalErrorLines(errText.join('\n')).map((x) => x.row), [1, 3, 4])
assert.equal(findTerminalErrorLines(errText.join('\n'))[2].text, '编译失败：3 个错误')
assert.equal(findTerminalErrorLines(errText.join('\n'))[1].text, 'FATAL _boot failure_')
assert.deepEqual(findTerminalErrorLines('errorlevel is fine\nall good\n带 error 也算'), findTerminalErrorLines('errorlevel is fine\nall good\n带 error 也算'))
assert.ok(findTerminalErrorLines(errText.join('\n')).every((x) => !x.text.includes('warning')))
assert.deepEqual(findTerminalErrorLines('nothing wrong here'), [])
assert.deepEqual(findTerminalErrorLines('CUSTOM: boom', ['custom']), [{ row: 0, text: 'CUSTOM: boom' }], '词表可通过参数替换')
assert.deepEqual(findTerminalErrorLines('any thing', []), [], '空词表 = 全部忽略')
assert.equal(findTerminalErrorLines('x'.repeat(200) + ' ERROR')[0].text.length, 120, '行内容截 120 字')

// 引号智能选中：双引号/单引号/反引号成对配对（按出现次序奇偶）；col 可在引号上；未闭合不选中；引号外不选中
const qline = `PS C:\\> Write-Output "hello world" 'a b'`
assert.deepEqual(terminalQuoteSpan(qline, qline.indexOf('hello')), { start: qline.indexOf('"') + 1, end: qline.indexOf('world') + 'world'.length })
assert.deepEqual(terminalQuoteSpan(qline, qline.indexOf('"')), terminalQuoteSpan(qline, qline.indexOf('hello')), 'col 在开引号上=选右侧内容')
assert.deepEqual(terminalQuoteSpan(qline, qline.indexOf('"hello world"') + 12), terminalQuoteSpan(qline, qline.indexOf('hello')), 'col 在闭引号上=选左侧内容')
assert.deepEqual(terminalQuoteSpan(qline, qline.indexOf(`'a b'`) + 2), { start: qline.indexOf(`'a b'`) + 1, end: qline.indexOf(`'a b'`) + 4 })
assert.equal(terminalQuoteSpan(qline, 0), null, '行首不在引号内')
assert.equal(terminalQuoteSpan(`"unclosed`, 3), null, '未闭合引号不选中')
assert.equal(terminalQuoteSpan(`before "x" after`, 2), null, '引号外不选中')
assert.equal(terminalQuoteSpan('empty "" quote', 8), null, '空引号对（close <= open+1）不选中')
assert.deepEqual(terminalQuoteSpan('a `b c` d', 4), { start: 3, end: 6 }, '反引号同样处理')
assert.equal(terminalQuoteSpan('plain', -1), null)
assert.equal(terminalQuoteSpan('plain', 99), null)

// 正则搜索匹配器：普通=不分大小写子串；正则=RegExp 全命中；坏正则降级为普通并给提示；空查询不命中
const plain = buildTerminalSearchMatcher('AbC', false)
assert.equal(plain.ok, true)
assert.deepEqual(plain.matchAll('xx abc yy ABC'), [{ index: 3, length: 3 }, { index: 10, length: 3 }])
assert.deepEqual(plain.matchAll('no match'), [])
const re = buildTerminalSearchMatcher('\\d{2,}', true)
assert.equal(re.ok, true)
assert.deepEqual(re.matchAll('a 12 b 345 c'), [{ index: 2, length: 2 }, { index: 7, length: 3 }])
assert.equal(buildTerminalSearchMatcher('r3[a-z]+', true).ok, true)
assert.deepEqual(buildTerminalSearchMatcher('r3[a-z]+', true).matchAll('run r3abcx now'), [{ index: 4, length: 6 }])
const bad = buildTerminalSearchMatcher('a[b', true) // 未闭合字符组 = 坏正则
assert.equal(bad.ok, false)
assert.equal(bad.hint, '正则无效，按原文搜索')
assert.deepEqual(bad.matchAll('has a[b inside'), [{ index: 4, length: 3 }], '坏正则降级为原文搜索')
assert.deepEqual(buildTerminalSearchMatcher('  ', true).matchAll('anything'), [])
assert.deepEqual(buildTerminalSearchMatcher('a*', true).matchAll('aaa'), [{ index: 0, length: 3 }, { index: 3, length: 1 }], '零宽命中钳为 1 长度（确定性终止，不会死循环）')

// 块 Markdown 围栏：```powershell + 命令注释 + 正文；正文含 ``` 自动升围栏长度；换行命令折叠为空格
assert.equal(terminalBlockMarkdown({ command: 'npm test', text: 'ok 12ms' }), '```powershell\n# npm test\nok 12ms\n```')
assert.equal(terminalBlockMarkdown({ command: 'a\nb', text: 'x' }), '```powershell\n# a b\nx\n```')
const fenced = terminalBlockMarkdown({ command: 'gen', text: 'code:\n```\nraw\n```' })
assert.ok(fenced.startsWith('````powershell'), '正文含 ``` 时围栏升为 4 个反引号')
assert.ok(fenced.endsWith('````'))
assert.ok(terminalBlockMarkdown({ command: 'c', text: '````' }).startsWith('`````powershell'))

// 搜索命中 → 块映射：命中行落在 [start, next) 归该块；块按起始行升序（追加序）；最后一块无上界
const blocks = [{ historyId: 1, line: 0 }, { historyId: 2, line: 10 }, { historyId: 3, line: 20 }]
assert.deepEqual(terminalBlockHits(blocks, [0, 5]), [1])
assert.deepEqual(terminalBlockHits(blocks, [10, 15]), [2])
assert.deepEqual(terminalBlockHits(blocks, [25, 999]), [3])
assert.deepEqual(terminalBlockHits(blocks, [0, 12, 30]), [1, 2, 3])
assert.deepEqual(terminalBlockHits(blocks, []), [])
assert.deepEqual(terminalBlockHits([{ historyId: 9, line: 4 }], [4, 3]), [9], '末块无上界；越界行（3 < 4）不归属')
assert.deepEqual(terminalBlockHits([], [1]), [])

// ===== R4：TODO 词表 / 脚本路径 / 拖拽引号 / 发送历史 / 会话导出 =====

// TODO 行检测：与错误行同一机制、不同词表（不分大小写；行去尾空格、截 120）
const todoLines = findTerminalErrorLines('ok line\n// TODO: 补测试\nFIXME crash\n待办：整理\nnothing', TERMINAL_TODO_WORDS)
assert.deepEqual(todoLines.map((l) => l.text), ['// TODO: 补测试', 'FIXME crash', '待办：整理'])
assert.equal(todoLines[0].row, 1)
assert.equal(findTerminalErrorLines('todo lower case', TERMINAL_TODO_WORDS).length, 1, '小写 todo 也命中')

// 脚本路径识别：ps1/cmd/bat/exe 算脚本；目录与普通文件不算；不分大小写
assert.equal(isTerminalScriptPath('C:\\x\\run.ps1'), true)
assert.equal(isTerminalScriptPath('C:\\x\\RUN.CMD'), true)
assert.equal(isTerminalScriptPath('C:\\x\\setup.bat'), true)
assert.equal(isTerminalScriptPath('C:\\x\\inst.exe'), true)
assert.equal(isTerminalScriptPath('C:\\x\\notes.txt'), false)
assert.equal(isTerminalScriptPath('C:\\x\\src'), false)

// 拖拽路径：PowerShell 单引号字面量、内含 ' 翻倍、多文件空格分隔；脚本计数给提示用
const dropped = dropTerminalPaths(['C:\\my dir\\a.txt', "C:\\it's.ps1"])
assert.equal(dropped.text, "'C:\\my dir\\a.txt' 'C:\\it''s.ps1'")
assert.equal(dropped.count, 2)
assert.equal(dropped.scriptCount, 1)
assert.deepEqual(dropTerminalPaths([]), { text: '', count: 0, scriptCount: 0 }, '空拖拽不产出粘贴文本')

// 发送历史：去重（同命令挪到最前）、上限裁剪、空命令忽略
let sends = addTerminalSend([], 'npm test', 3)
sends = addTerminalSend(sends, 'git status', 3)
sends = addTerminalSend(sends, 'npm test', 3)
assert.deepEqual(sends.map((s) => s.command), ['npm test', 'git status'], '重复命令去重且置顶')
sends = addTerminalSend(sends, 'a', 3)
sends = addTerminalSend(sends, 'b', 3)
assert.equal(sends.length, 3, '上限裁剪')
assert.equal(addTerminalSend(sends, '  ').length, sends.length, '空命令不记录')
assert.deepEqual(filterTerminalSends(sends, 'NPM').map((s) => s.command), ['npm test'], '检索不分大小写')
assert.equal(filterTerminalSends(sends, '').length, 3, '空查询返回全量')

// 会话导出：md 用围栏 + 命令行内码；txt 用分隔线；头部含会话名/目录/块数
const mdExport = buildTerminalSessionExport({
  name: 'PowerShell 1', cwd: 'E:\\work\\repo', format: 'md',
  blocks: [{ command: 'npm test', exitCode: 0, durationMs: 4300, ts: Date.UTC(2026, 0, 2, 3, 4, 5), text: 'all green\n```inner```' }]
})
assert.ok(mdExport.startsWith('# 终端会话记录'))
assert.ok(mdExport.includes('PowerShell 1') && mdExport.includes('E:\\work\\repo'))
assert.ok(mdExport.includes('`npm test`'), '命令用行内码')
assert.ok(mdExport.includes('exit 0') && mdExport.includes('4.3s'))
assert.ok(mdExport.includes('````\nall green\n```inner```\n````'), '正文含 ``` 时围栏升级')
const txtExport = buildTerminalSessionExport({ name: 'S', format: 'txt', blocks: [{ command: 'echo hi', exitCode: 1, ts: 0, text: 'hi' }] })
assert.ok(txtExport.includes('PS> echo hi') && txtExport.includes('exit 1') && txtExport.includes('hi'))
assert.ok(buildTerminalSessionExport({ name: 'S', format: 'md', blocks: [{ command: 'x', ts: 0, text: '' }] }).includes('（无输出）'))

process.stdout.write('test-terminal-blocks.ts: 块状态/角标/摘要/折叠阈值/导航/上限/R3(旗标·引号选中·正则·MD·命中块)/R4(TODO·脚本路径·拖拽引号·发送历史·会话导出) 全部通过\n')
