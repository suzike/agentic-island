import type { TerminalAppearanceSettings, TerminalCursorStyle, TerminalHighlightWord, TerminalProjectPrefEntry, TerminalShellProfile, TerminalThemePresetId, TerminalWorkspaceGroup, TerminalWorkspaceSettings } from '../../../shared/protocol'

export type TerminalCommandGroup = '项目' | 'Git' | 'Node' | '系统'

export interface TerminalCommandPreset {
  id: string
  group: TerminalCommandGroup
  label: string
  command: string
  description: string
}

export interface TerminalHistoryEntry {
  id: number
  sessionId: string
  sessionName: string
  command: string
  cwd?: string
  ts: number
  exitCode?: number
  durationMs?: number
}

export interface TerminalCwdEntry {
  id: string
  cwd?: string
}

/** 历史按会话分组：同一标签页（会话）的记录聚在一起，便于整组查看与批量删除。 */
export interface TerminalHistoryGroup {
  key: string
  sessionId?: string
  sessionName: string
  latestTs: number
  entries: TerminalHistoryEntry[]
}

export const TERMINAL_COMMANDS: TerminalCommandPreset[] = [
  { id: 'location', group: '项目', label: '当前位置', command: 'Get-Location', description: '显示当前工作目录' },
  { id: 'files', group: '项目', label: '目录详情', command: 'Get-ChildItem -Force', description: '列出包含隐藏项的目录内容' },
  { id: 'tree', group: '项目', label: '两层文件', command: 'Get-ChildItem -Depth 2 | Select-Object FullName', description: '快速了解项目文件结构' },
  { id: 'commands', group: '项目', label: '工具版本', command: 'Get-Command git,node,npm,python -ErrorAction SilentlyContinue | Select-Object Name,Version,Source', description: '检查开发工具路径与版本' },
  { id: 'git-status', group: 'Git', label: '仓库状态', command: 'git status --short --branch', description: '查看分支与未提交变更' },
  { id: 'git-diff', group: 'Git', label: '变更统计', command: 'git diff --stat', description: '查看当前改动规模' },
  { id: 'git-log', group: 'Git', label: '最近提交', command: 'git log --oneline --decorate -8', description: '查看最近八条提交' },
  { id: 'git-branches', group: 'Git', label: '分支概览', command: 'git branch --all --verbose --no-abbrev', description: '查看本地与远端分支' },
  { id: 'npm-scripts', group: 'Node', label: '可用脚本', command: 'npm run', description: '列出 package.json scripts' },
  { id: 'npm-test', group: 'Node', label: '运行测试', command: 'npm test', description: '运行项目测试脚本' },
  { id: 'npm-build', group: 'Node', label: '生产构建', command: 'npm run build', description: '运行项目构建脚本' },
  { id: 'node-version', group: 'Node', label: 'Node 环境', command: 'node --version; npm --version', description: '显示 Node 与 npm 版本' },
  { id: 'ps-version', group: '系统', label: 'PowerShell', command: '$PSVersionTable', description: '显示 PowerShell 运行环境' },
  { id: 'processes', group: '系统', label: '高负载进程', command: 'Get-Process | Sort-Object CPU -Descending | Select-Object -First 12 Name,Id,CPU,WorkingSet', description: '查看 CPU 累计占用最高的进程' },
  { id: 'ports', group: '系统', label: '监听端口', command: 'Get-NetTCPConnection -State Listen | Sort-Object LocalPort | Select-Object LocalAddress,LocalPort,OwningProcess', description: '查看本机监听端口' },
  { id: 'env', group: '系统', label: '环境变量', command: 'Get-ChildItem Env: | Sort-Object Name', description: '列出当前会话环境变量' }
]

export function quotePowerShellLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

export function setLocationCommand(path: string): string {
  return `Set-Location -LiteralPath ${quotePowerShellLiteral(path.trim())}`
}

/** 目录未变化时保留原数组引用，避免 PTY 每次字符回显都触发 React 重渲染。 */
export function updateTerminalCwd<T extends TerminalCwdEntry>(entries: T[], id: string, cwd: string): T[] {
  const index = entries.findIndex((entry) => entry.id === id)
  if (index < 0 || entries[index].cwd === cwd) return entries
  const next = entries.slice()
  next[index] = { ...entries[index], cwd }
  return next
}

export function extractPowerShellCwd(output: string): string | null {
  // 提示符前会带 OSC 633 退出码标记；必须在完整尾部再次清理，兼容控制序列跨 PTY chunk 拆分。
  const clean = stripTerminalAnsi(output)
  const matches = [...clean.matchAll(/(?:^|\n)PS\s+([^\n>]+)>/g)]
  return matches.length ? matches[matches.length - 1][1].trim() : null
}

export function extractTerminalExitCode(output: string): number | null {
  const matches = [...output.matchAll(/\x1b\]633;D;(-?\d+)\x07/g)]
  return matches.length ? Number(matches[matches.length - 1][1]) : null
}

export function stripTerminalAnsi(output: string): string {
  return output
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\r/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
}

export function terminalOutputTail(previous: string, chunk: string, maxChars: number): string {
  const clean = stripTerminalAnsi(chunk)
  if (!clean) return previous
  return (previous + clean).slice(-Math.max(2_000, maxChars))
}

export function terminalProjectId(cwd?: string): string | undefined {
  const value = cwd?.trim().replace(/[\\/]+$/, '')
  return value ? value.toLowerCase() : undefined
}

export function isDangerousTerminalCommand(command: string): boolean {
  const clean = command.trim().toLowerCase()
  return [
    // PowerShell 别名（rm/ri/del/erase/rd/rmdir）与 cmd 删除命令都要确认；
    // 只看命令位置，避免把提示词正文里的 "rm" 误判成命令。
    /(?:^|[\n;&|])\s*(?:rm|ri|del|erase|rd|rmdir)\s+(?:-\S+\s+)*\S+/,
    /\bremove-item\b/,
    /\bgit\s+(?:reset\s+--hard|clean\s+-[^\s]*f|push\s+[^\n]*--force|rm\b|checkout\s+--\s+\.|restore\s+\.)/,
    /\bfind\b[^\n]*\s-delete\b/,
    /(?:^|[\n;&|])\s*(?:bash|sh|zsh|cmd|powershell|pwsh)(?:\.exe)?\s+(?:-c|\/c|-command)\b[^\n]*\b(?:rm|ri|del|erase|rd|rmdir)\b/,
    /\bformat(?:-volume)?\b/,
    /\bclear-disk\b/,
    /\bstop-computer\b|\brestart-computer\b/,
    /\b(?:npm|pnpm|yarn)\s+publish\b/
  ].some((pattern) => pattern.test(clean))
}

// ---- R7 用户自定义危险命令拦截表：normalize（sanitize）+ glob 匹配 ----

/** 清洗用户输入的拦截模式：去空白去重、单条 ≤120 字、上限 40 条（坏输入丢弃，绝不抛错） */
export function normalizeTerminalDangerPatterns(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const clean = item.trim().slice(0, 120)
    if (!clean || seen.has(clean.toLowerCase())) continue
    seen.add(clean.toLowerCase())
    out.push(clean)
    if (out.length >= 40) break
  }
  return out
}

/**
 * 用户自定义危险命令匹配：glob 语义（`*` 任意串、`?` 单字符），其余字符按字面量、大小写不敏感、
 * 子串匹配（`rm -rf` 命中 `rm -rf /tmp`，`format *` 命中 `Format C:`）。返回命中的模式文本，
 * 未命中返回 null；坏模式（含正则元字符）按字面量处理，绝不抛错。
 */
export function matchTerminalDangerPattern(command: string, patterns: string[]): string | null {
  const clean = command.toLowerCase()
  for (const pattern of patterns) {
    if (typeof pattern !== 'string' || !pattern.trim()) continue
    let source = ''
    for (const ch of pattern) {
      if (ch === '*') source += '[\\s\\S]*'
      else if (ch === '?') source += '[\\s\\S]'
      else source += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    }
    try {
      if (new RegExp(source, 'i').test(clean)) return pattern
    } catch { /* 不可能：元字符已转义；防御性兜底 */ }
  }
  return null
}

export function summarizeTerminalOutput(output: string): { text: string; originalLines: number; visibleLines: number } {
  const lines = stripTerminalAnsi(output).split('\n')
  const compact: string[] = []
  let previous = ''
  let repeats = 0
  const flush = (): void => {
    if (repeats > 0) compact.push(`  … 相同行重复 ${repeats} 次`)
    repeats = 0
  }
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '')
    if (!line && compact.at(-1) === '') continue
    if (line && line === previous) { repeats++; continue }
    flush()
    compact.push(line)
    previous = line
  }
  flush()
  return { text: compact.join('\n').trim(), originalLines: lines.length, visibleLines: compact.length }
}

export function buildTerminalDiagnosisPrompt(input: { cwd?: string; command?: string; output: string; project?: string }): string {
  return [
    '请作为资深 Windows/PowerShell 开发环境诊断助手分析以下终端现场。',
    '要求：先给出最可能根因，再给出可验证步骤；建议命令必须解释风险，不得自动执行；不确定的信息明确标注。',
    input.project ? `项目类型：${input.project}` : '',
    input.cwd ? `工作目录：${input.cwd}` : '',
    input.command ? `最近命令：${input.command}` : '',
    '最近输出：',
    input.output.slice(-12_000)
  ].filter(Boolean).join('\n')
}

export function buildTerminalHandoffPrompt(input: { cwd?: string; history: TerminalHistoryEntry[]; output: string }): string {
  const commands = input.history.slice(0, 12).reverse().map((item) => `- ${item.command}`).join('\n') || '- 无'
  return [
    '请把以下开发终端现场整理成下一次可直接继续工作的交接摘要。',
    '固定结构：当前目标、已完成、当前状态、阻塞/风险、下一步、关键命令。不要编造未出现的事实。',
    input.cwd ? `工作目录：${input.cwd}` : '',
    `最近命令：\n${commands}`,
    `最近输出：\n${input.output.slice(-12_000)}`
  ].filter(Boolean).join('\n\n')
}

/** 按会话分组（最近使用在前），组内保持最新在前；未知会话名兜底为「已关闭会话」。 */
export function groupTerminalHistory(entries: TerminalHistoryEntry[]): TerminalHistoryGroup[] {
  const groups = new Map<string, TerminalHistoryGroup>()
  for (const entry of entries) {
    const key = entry.sessionId || entry.sessionName || 'unknown'
    const group = groups.get(key)
    if (group) {
      group.entries.push(entry)
      group.latestTs = Math.max(group.latestTs, entry.ts)
    } else {
      groups.set(key, { key, sessionId: entry.sessionId, sessionName: entry.sessionName || '已关闭会话', latestTs: entry.ts, entries: [entry] })
    }
  }
  return [...groups.values()].sort((a, b) => b.latestTs - a.latestTs)
}

/** 按 id 删除历史项；未命中的 id（已被删/会话已回收）直接忽略，不产生空档报错。 */
export function dropTerminalHistory(entries: TerminalHistoryEntry[], ids: Iterable<number>): TerminalHistoryEntry[] {
  const remove = new Set(ids)
  return remove.size ? entries.filter((entry) => !remove.has(entry.id)) : entries
}

/**
 * 从 index 处的 ESC 起跳过一整条转义序列，返回最后被消耗的字符下标。
 * 鼠标上报（ESC [ < … M）、焦点上报（ESC [ I / O）、括号粘贴（ESC [ 200~ … 201~）、
 * OSC 标题（ESC ] … BEL/ST）都属于「终端协议」而不是用户输入；只丢 ESC 会把剩余字节
 * 当成命令记进历史（历史里出现 `[<35;8;30M你好` 这类脏数据的根因）。
 */
function readTerminalEscape(data: string, index: number): { end: number; resets: boolean } {
  const next = data[index + 1]
  if (next === undefined) return { end: index, resets: true } // 单独 ESC 在 PSReadLine 里就是清空当前行
  if (next === '[') {
    let start = index + 2
    if (data[start] === '[') start += 1 // ESC[[A（F1-F4）：第二个 [ 不是终止符
    for (let i = start; i < data.length; i++) {
      const code = data.charCodeAt(i)
      if (code < 0x40 || code > 0x7e) continue
      const body = data.slice(start, i)
      const final = data[i]
      // X10 鼠标上报（ESC [ M + 3 字节）后面跟的是坐标原始字节，不能当输入
      if (final === 'M' && !body) return { end: Math.min(i + 3, data.length - 1), resets: false }
      // 只把光标/编辑键（方向、Home/End、Delete、翻页…）视为「改了输入」；
      // 鼠标、焦点、粘贴标记、光标可见性与 DSR 都只是协议噪声，不能清掉正在键入的命令。
      const editKey = /^[ABCHDFZ]$/.test(final) || (final === '~' && !/^20[01]$/.test(body.split(';')[0]))
      return { end: i, resets: editKey }
    }
    return { end: data.length - 1, resets: true } // 序列跨 chunk 被截断：宁可漏记，不可写脏数据
  }
  if (next === ']') {
    for (let i = index + 2; i < data.length; i++) {
      if (data[i] === '\x07') return { end: i, resets: false }
      if (data[i] === '\x1b' && data[i + 1] === '\\') return { end: i + 1, resets: false }
    }
    return { end: data.length - 1, resets: true }
  }
  // SS3（ESC O + 一个字符，F1-F4/应用模式方向键）与双字节字符集指定：都要吃掉后续字符
  if (next === 'O' || (next >= ' ' && next <= '/')) return { end: Math.min(index + 2, data.length - 1), resets: true }
  return { end: index + 1, resets: true } // Alt+键组合
}

// ===== R2 块状输出（岛化）纯逻辑：块状态/角标文案/折叠摘要/块导航/上限裁剪 =====
// 全部无副作用、raw-node 可直测（scripts/test-terminal-blocks.ts）；xterm 侧只做装配。

// R9 性能守卫常量：组件侧装饰物规模的唯一事实源（TerminalTab 引用装配，test-terminal-r9.ts 断言量级）
export const TERMINAL_BLOCK_TRACK_LIMIT = 500       // 每会话块跟踪上限 = decoration 上限（1 块 1 decoration，超限只标最近 500 块）
export const TERMINAL_SEARCH_DECORATION_LIMIT = 400 // 搜索高亮 decoration 上限（防长缓冲 DOM 风暴；计数仍显示真实命中数）
export const TERMINAL_BLOCK_COLLAPSE_LINES = 40     // R9 调优：超过 40 行的块可折叠（50 → 40，更早折叠、扫描更快）
export const TERMINAL_SEARCH_HISTORY_MAX = 8        // 搜索历史条数上限（会话内记忆，不上盘）

/** 块状态：running（尚未收到退出码）/ ok（exit 0）/ fail（非零） */
export type TerminalBlockStatus = 'running' | 'ok' | 'fail'

export function terminalBlockStatus(exitCode?: number): TerminalBlockStatus {
  return exitCode === undefined ? 'running' : exitCode === 0 ? 'ok' : 'fail'
}

/** 块状态角标文案：✓ 0 / ✗ <code> / ● 运行中；超过折叠阈值的长块追加「· N 行」 */
export function terminalBlockPill(exitCode: number | undefined, lines?: number | null, collapseLines = TERMINAL_BLOCK_COLLAPSE_LINES): string {
  const base = exitCode === undefined ? '● 运行中' : exitCode === 0 ? '✓ 0' : `✗ ${exitCode}`
  return lines !== null && lines !== undefined && lines > collapseLines ? `${base} · ${lines}行` : base
}

/** 折叠一行摘要：exit + 耗时 + 首行（首行截 60 字） */
export function terminalBlockSummary(input: { exitCode?: number; durationMs?: number; firstLine?: string }): string {
  const mark = input.exitCode === undefined ? '● 运行中' : input.exitCode === 0 ? '✓ 0' : `✗ ${input.exitCode}`
  const dur = input.durationMs === undefined ? '' : input.durationMs < 1000 ? ` · ${input.durationMs}ms` : ` · ${(input.durationMs / 1000).toFixed(1)}s`
  const first = input.firstLine ? ` · ${input.firstLine.slice(0, 60)}` : ''
  return `${mark}${dur}${first}`
}

/** 长块判定：超过 threshold 行才允许折叠（未量出高度的运行中块不折叠） */
export function shouldCollapseTerminalBlock(lines: number | null | undefined, threshold = TERMINAL_BLOCK_COLLAPSE_LINES): boolean {
  return lines !== null && lines !== undefined && lines > threshold
}

/** 块导航：在块起始行中找相邻目标（dir<0 向上 / >0 向下），无候选返回 null */
export function terminalBlockNavTarget(starts: number[], current: number, dir: 1 | -1): number | null {
  const sorted = [...starts].sort((a, b) => a - b)
  const hit = dir < 0 ? [...sorted].reverse().find((line) => line < current) : sorted.find((line) => line > current)
  return hit === undefined ? null : hit
}

/** 上限裁剪：只保留最近 max 块（数组头部为最旧，块标记随 marker 释放） */
export function capTerminalBlocks<T>(blocks: T[], max: number): T[] {
  return blocks.length > max ? blocks.slice(blocks.length - max) : blocks
}

// ===== R3 输出智能与导航纯逻辑：错误行旗标 / 引号智能选中 / 正则搜索 / 块 Markdown / 块命中 =====
// 全部无副作用、raw-node 可直测（scripts/test-terminal-blocks.ts）；xterm 侧只做装配。

/** 错误行词表（可配置）：块输出行含任一关键词（不分大小写）→ 行左缘旗标；可通过函数参数整体替换。 */
export const TERMINAL_ERROR_WORDS: string[] = ['ERROR', 'FATAL', '失败']

export interface TerminalErrorLine { row: number; text: string }

/** 找出文本中的错误行：0 起始行号（相对文本首行）+ 行内容（首尾去空格，截 120 字）。 */
export function findTerminalErrorLines(text: string, words: readonly string[] = TERMINAL_ERROR_WORDS): TerminalErrorLine[] {
  const needles = words.map((word) => word.toLowerCase()).filter(Boolean)
  if (!needles.length) return []
  const out: TerminalErrorLine[] = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const clean = lines[i].replace(/\s+$/, '')
    if (!clean) continue
    const lower = clean.toLowerCase()
    if (needles.some((needle) => lower.includes(needle))) out.push({ row: i, text: clean.trim().slice(0, 120) })
  }
  return out
}

/**
 * 双击引号内容扩展：光标列落在成对引号（' " `）内时返回引号内内容区间 [start, end)（不含引号）。
 * col 可落在引号字符上（开引号→选右侧内容；闭引号→选左侧内容）；引号按出现次序奇偶配对，未闭合不选中。
 * 路径与普通词不需要这里处理：xterm 默认 wordSeparator 不含 / \ : . -，原生双击已能整段选中。
 */
export function terminalQuoteSpan(line: string, col: number): { start: number; end: number } | null {
  if (col < 0 || col >= line.length) return null
  for (const quote of ['"', "'", '`']) {
    const idxs: number[] = []
    for (let i = 0; i < line.length; i++) if (line[i] === quote) idxs.push(i)
    if (idxs.length < 2) continue
    if (line[col] === quote) {
      const before = idxs.filter((i) => i < col).length
      if (before % 2 === 0) { // col 在开引号上
        const close = idxs.find((i) => i > col)
        if (close !== undefined && close > col + 1) return { start: col + 1, end: close }
      } else { // col 在闭引号上
        const open = [...idxs].reverse().find((i) => i < col)
        if (open !== undefined && col > open + 1) return { start: open + 1, end: col }
      }
      continue
    }
    const before = idxs.filter((i) => i < col).length
    if (before % 2 === 1) { // col 严格在引号对内
      const open = [...idxs].reverse().find((i) => i < col)!
      const close = idxs.find((i) => i > col)
      if (close !== undefined && close > open + 1) return { start: open + 1, end: close }
    }
  }
  return null
}

/** 搜索匹配器：普通=不分大小写子串；正则=JS RegExp；坏正则降级为普通并给提示（hint）。 */
export interface TerminalSearchMatcher {
  ok: boolean
  hint?: string
  matchAll(line: string): Array<{ index: number; length: number }>
}

function terminalPlainMatchAll(line: string, needle: string): Array<{ index: number; length: number }> {
  const out: Array<{ index: number; length: number }> = []
  const lower = line.toLowerCase()
  const target = needle.toLowerCase()
  const step = Math.max(1, target.length)
  let at = lower.indexOf(target)
  while (at >= 0) {
    out.push({ index: at, length: step })
    at = lower.indexOf(target, at + step)
  }
  return out
}

export function buildTerminalSearchMatcher(query: string, regexMode: boolean): TerminalSearchMatcher {
  const needle = query.trim()
  if (!needle) return { ok: false, matchAll: () => [] }
  if (regexMode) {
    try {
      const re = new RegExp(needle, 'gi')
      return {
        ok: true,
        matchAll: (line) => {
          const out: Array<{ index: number; length: number }> = []
          for (const m of line.matchAll(re)) {
            out.push({ index: m.index, length: Math.max(1, m[0].length) })
            if (out.length >= 200) break
          }
          return out
        }
      }
    } catch {
      return { ok: false, hint: '正则无效，按原文搜索', matchAll: (line) => terminalPlainMatchAll(line, needle) }
    }
  }
  return { ok: true, matchAll: (line) => terminalPlainMatchAll(line, needle) }
}

/** 块输出 Markdown 围栏：命令作注释 + 输出正文；正文本身含 ``` 时自动升围栏长度，保证可粘贴。 */
export function terminalBlockMarkdown(input: { command: string; text: string }): string {
  const command = input.command.replace(/\r?\n/g, ' ').trim()
  const runs = [...input.text.matchAll(/`{3,}/g)].map((m) => m[0].length)
  const fence = '`'.repeat((runs.length ? Math.max(...runs) : 2) + 1)
  return [`${fence}powershell`, `# ${command}`, input.text, fence].join('\n')
}

/** 搜索命中 → 所在块 id：块按起始行升序（追加序），命中行落在 [start, next) 归该块。 */
export function terminalBlockHits(blocks: Array<{ historyId: number; line: number }>, rows: number[]): number[] {
  const hits = new Set<number>()
  for (const row of rows) {
    for (let i = 0; i < blocks.length; i++) {
      const next = blocks[i + 1]
      if (row >= blocks[i].line && (!next || row < next.line)) { hits.add(blocks[i].historyId); break }
    }
  }
  return [...hits]
}

/** 只采集普通可见输入；控制键、方向键与鼠标/焦点上报等终端协议序列不会污染历史。 */
export function consumeTerminalInput(current: string, data: string): { buffer: string; submitted?: string; all?: string[] } {
  let buffer = current
  const all: string[] = []
  for (let i = 0; i < data.length; i++) {
    const ch = data[i]
    if (ch === '\x1b') {
      const escape = readTerminalEscape(data, i)
      if (escape.resets) buffer = ''
      i = escape.end
      continue
    }
    if (ch === '\r' || ch === '\n') {
      const submitted = buffer.trim()
      buffer = ''
      // 多行粘贴会一次写入多条命令：全部收集，不能只记第一行
      if (submitted) all.push(submitted)
      continue
    }
    if (ch === '\x7f' || ch === '\b') { buffer = buffer.slice(0, -1); continue }
    if (ch === '\x03') { buffer = ''; continue }
    if (ch >= ' ' && ch !== '\x7f') buffer += ch
  }
  return all.length ? { buffer, submitted: all[0], all } : { buffer }
}

// ===== R4 效率与全岛联动纯逻辑：TODO 词表 / 脚本路径识别 / 拖拽路径引号 / 会话导出编排 =====
// 全部无副作用、raw-node 可直测（scripts/test-terminal-blocks.ts）；组件侧只做装配。

/** TODO 行词表（块完成时扫描，与 R3 错误旗标同一机制、不同语义色）：词不分大小写。 */
export const TERMINAL_TODO_WORDS: string[] = ['TODO', 'FIXME', '待办']

/** 脚本扩展名：拖拽这类文件 = 只粘贴路径不执行（安全默认），提示可回车执行。 */
export const TERMINAL_SCRIPT_EXTS: readonly string[] = ['.ps1', '.cmd', '.bat', '.exe', '.msi', '.vbs', '.js', '.py']

export function isTerminalScriptPath(path: string): boolean {
  const clean = path.trim().toLowerCase()
  return TERMINAL_SCRIPT_EXTS.some((ext) => clean.endsWith(ext))
}

/**
 * 拖拽落下的路径 → 粘贴文本：逐个按 PowerShell 单引号字面量安全引号（内含 ' 翻倍），多文件空格分隔。
 * 合成 File（审计/自动化测试）拿不到真实路径时回退文件名——粘贴仍安全（带引号、绝不执行）。
 */
export function dropTerminalPaths(paths: string[]): { text: string; count: number; scriptCount: number } {
  const clean = paths.map((p) => p.trim()).filter(Boolean)
  if (!clean.length) return { text: '', count: 0, scriptCount: 0 }
  return {
    text: clean.map(quotePowerShellLiteral).join(' '),
    count: clean.length,
    scriptCount: clean.filter(isTerminalScriptPath).length
  }
}

/** 岛侧发送历史条目（快捷命令面板数据源，上限 100 由 addTerminalSend 维护）。 */
export interface TerminalSendEntry { command: string; ts: number }

/** 记录一条发送：去重连续重复（同命令挪到最前），超限从尾部裁剪。 */
export function addTerminalSend(entries: TerminalSendEntry[], command: string, max = 100, now = Date.now()): TerminalSendEntry[] {
  const clean = command.trim()
  if (!clean) return entries
  const rest = entries.filter((e) => e.command !== clean)
  return [{ command: clean, ts: now }, ...rest].slice(0, max)
}

/** 面板检索：不分大小写子串过滤（命令原样匹配），空查询返回全量。 */
export function filterTerminalSends(entries: TerminalSendEntry[], query: string): TerminalSendEntry[] {
  const q = query.trim().toLowerCase()
  return q ? entries.filter((e) => e.command.toLowerCase().includes(q)) : entries
}

/** 会话导出块（组件侧从块 store 读取后传入，文本上限由读取方决定）。 */
export interface TerminalExportBlock { command: string; exitCode?: number; durationMs?: number; ts: number; text: string }

/**
 * 会话记录导出（.txt / .md）：命令/输出按块结构化分段——
 * md 用围栏代码块（命令行内码 + 输出围栏，正文含 ``` 自动升围栏），txt 用分隔线。
 */
export function buildTerminalSessionExport(input: { name: string; cwd?: string; format: 'txt' | 'md'; blocks: TerminalExportBlock[] }): string {
  const header = [
    input.format === 'md' ? '# 终端会话记录' : '终端会话记录',
    `会话：${input.name}${input.cwd ? ` · ${input.cwd}` : ''}`,
    `导出：${new Date().toLocaleString('zh-CN')} · ${input.blocks.length} 个命令块`,
    ''
  ]
  const parts: string[] = []
  for (const b of input.blocks) {
    const stamp = new Date(b.ts).toLocaleTimeString('zh-CN', { hour12: false })
    const meta = [stamp, b.exitCode !== undefined ? `exit ${b.exitCode}` : '运行中', b.durationMs !== undefined ? (b.durationMs < 1000 ? `${b.durationMs}ms` : `${(b.durationMs / 1000).toFixed(1)}s`) : ''].filter(Boolean).join(' · ')
    if (input.format === 'md') {
      parts.push(`## ${meta}`, '', '`' + b.command.replace(/\r?\n/g, ' ').replace(/`/g, "'") + '`', '')
      const runs = [...b.text.matchAll(/`{3,}/g)].map((m) => m[0].length)
      const fence = '`'.repeat((runs.length ? Math.max(...runs) : 2) + 1)
      parts.push(b.text ? `${fence}\n${b.text}\n${fence}` : '（无输出）', '')
    } else {
      parts.push(`── ${meta} ──`, `PS> ${b.command}`, b.text || '（无输出）', '')
    }
  }
  return [...header, ...parts].join('\n')
}

// ===== R5 外观与设置纯逻辑：配色预设 / 跟随岛主题派生 / 背景淡色 / 最小对比度 / 项目偏好 / 设置导出导入 / ENV 校验 =====
// 全部无副作用、raw-node 可直测（scripts/test-terminal-r5.ts）；组件侧只做装配。

/** xterm 颜色字段（ITheme 的颜色子集，全部 string） */
export type TerminalThemeColors = Record<'foreground' | 'background' | 'cursor' | 'cursorAccent' | 'selectionBackground' | 'black' | 'red' | 'green' | 'yellow' | 'blue' | 'magenta' | 'cyan' | 'white' | 'brightBlack' | 'brightRed' | 'brightGreen' | 'brightYellow' | 'brightBlue' | 'brightMagenta' | 'brightCyan' | 'brightWhite', string>

export interface TerminalThemePreset {
  id: TerminalThemePresetId
  label: string
  desc: string
  colors: TerminalThemeColors
}

/** 岛默认 = R0 起沿用至今的精调 One Dark 风配色（背景透明，由终端框体渐变供底） */
const ISLAND_DEFAULT_COLORS: TerminalThemeColors = {
  background: 'rgba(0,0,0,0)', foreground: '#c6d0e0', cursor: '#7ee0a8', cursorAccent: '#0b0f0d',
  selectionBackground: 'rgba(126,224,168,.28)',
  black: '#2b303b', red: '#e06c75', green: '#98c379', yellow: '#e5c07b',
  blue: '#61afef', magenta: '#c678dd', cyan: '#56b6c2', white: '#c6d0e0',
  brightBlack: '#5c6672', brightRed: '#ef7b85', brightGreen: '#a8d488', brightYellow: '#f0cd8b',
  brightBlue: '#74bbff', brightMagenta: '#d68ee8', brightCyan: '#66c6d2', brightWhite: '#f2f6fc'
}

/** 配色方案预设 ×4：切换即时生效；颜色定义集中于此可测 */
export const TERMINAL_THEME_PRESETS: TerminalThemePreset[] = [
  { id: 'island', label: '岛默认', desc: '岛式精调 · 背景透出框体渐变', colors: ISLAND_DEFAULT_COLORS },
  {
    id: 'onedark', label: 'One Dark', desc: 'Atom 经典 · 中性蓝灰底', colors: {
      background: '#282c34', foreground: '#abb2bf', cursor: '#528bff', cursorAccent: '#282c34',
      selectionBackground: '#3e4451',
      black: '#282c34', red: '#e06c75', green: '#98c379', yellow: '#e5c07b',
      blue: '#61afef', magenta: '#c678dd', cyan: '#56b6c2', white: '#abb2bf',
      brightBlack: '#5c6370', brightRed: '#e06c75', brightGreen: '#98c379', brightYellow: '#e5c07b',
      brightBlue: '#61afef', brightMagenta: '#c678dd', brightCyan: '#56b6c2', brightWhite: '#ffffff'
    }
  },
  {
    id: 'dracula', label: 'Dracula', desc: '高饱和紫底 · 高对比', colors: {
      background: '#282a36', foreground: '#f8f8f2', cursor: '#f8f8f2', cursorAccent: '#282a36',
      selectionBackground: '#44475a',
      black: '#21222c', red: '#ff5555', green: '#50fa7b', yellow: '#f1fa8c',
      blue: '#bd93f9', magenta: '#ff79c6', cyan: '#8be9fd', white: '#f8f8f2',
      brightBlack: '#6272a4', brightRed: '#ff6e6e', brightGreen: '#69ff94', brightYellow: '#ffffa5',
      brightBlue: '#d6acff', brightMagenta: '#ff92df', brightCyan: '#a4ffff', brightWhite: '#ffffff'
    }
  },
  {
    id: 'solarized', label: 'Solarized Dark', desc: '低饱和青蓝 · 护眼', colors: {
      background: '#002b36', foreground: '#839496', cursor: '#93a1a1', cursorAccent: '#002b36',
      selectionBackground: '#274642',
      black: '#073642', red: '#dc322f', green: '#859900', yellow: '#b58900',
      blue: '#268bd2', magenta: '#d33682', cyan: '#2aa198', white: '#eee8d5',
      brightBlack: '#002b36', brightRed: '#cb4b16', brightGreen: '#586e75', brightYellow: '#657b83',
      brightBlue: '#839496', brightMagenta: '#6c71c4', brightCyan: '#93a1a1', brightWhite: '#fdf6e3'
    }
  }
]

export function terminalThemeById(id: TerminalThemePresetId | string | undefined): TerminalThemePreset {
  return TERMINAL_THEME_PRESETS.find((preset) => preset.id === id) || TERMINAL_THEME_PRESETS[0]
}

// ---- 颜色数学（解析 / HSL / 亮度 / 对比度 / 混合）----

export interface RgbaColor { r: number; g: number; b: number; a: number }

/** 解析 #rgb / #rrggbb / rgb() / rgba()；不认识返回 null */
export function parseTerminalColor(input: string): RgbaColor | null {
  const value = input.trim()
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value)
  if (hex) {
    const body = hex[1]
    if (body.length === 3) return { r: parseInt(body[0] + body[0], 16), g: parseInt(body[1] + body[1], 16), b: parseInt(body[2] + body[2], 16), a: 1 }
    return { r: parseInt(body.slice(0, 2), 16), g: parseInt(body.slice(2, 4), 16), b: parseInt(body.slice(4, 6), 16), a: 1 }
  }
  const fn = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)$/i.exec(value)
  if (fn) {
    const alphaRaw = fn[4]
    let alpha = alphaRaw === undefined ? 1 : alphaRaw.endsWith('%') ? parseFloat(alphaRaw) / 100 : parseFloat(alphaRaw)
    if (!Number.isFinite(alpha)) alpha = 1
    return { r: Number(fn[1]), g: Number(fn[2]), b: Number(fn[3]), a: Math.max(0, Math.min(1, alpha)) }
  }
  return null
}

export function rgbaToHex(c: RgbaColor): string {
  const channel = (v: number): string => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')
  return `#${channel(c.r)}${channel(c.g)}${channel(c.b)}`
}

/** rgba(...) 字符串：alpha<1 时保留小数三位；=1 输出 hex */
export function terminalColorString(c: RgbaColor): string {
  const alpha = Math.max(0, Math.min(1, c.a))
  return alpha >= 1 ? rgbaToHex(c) : `rgba(${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)},${Number(alpha.toFixed(3))})`
}

export function hslToHex(h: number, s: number, l: number): string {
  const hue = ((h % 360) + 360) % 360
  const sat = Math.max(0, Math.min(1, s))
  const lig = Math.max(0, Math.min(1, l))
  const c = (1 - Math.abs(2 * lig - 1)) * sat
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1))
  const m = lig - c / 2
  const seg = Math.floor(hue / 60) % 6
  const table: Array<[number, number, number]> = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]]
  const [r1, g1, b1] = table[seg]
  return rgbaToHex({ r: (r1 + m) * 255, g: (g1 + m) * 255, b: (b1 + m) * 255, a: 1 })
}

/** WCAG 相对亮度（线性化 sRGB） */
export function terminalRelativeLuminance(c: RgbaColor): number {
  const srgb = (v: number): number => {
    const x = Math.max(0, Math.min(255, v)) / 255
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * srgb(c.r) + 0.7152 * srgb(c.g) + 0.0722 * srgb(c.b)
}

/** 前景按 alpha 合成到背景上（source-over） */
export function compositeOver(fg: RgbaColor, bg: RgbaColor): RgbaColor {
  const a = fg.a + bg.a * (1 - fg.a)
  if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 }
  const mix = (f: number, b: number): number => (f * fg.a + b * bg.a * (1 - fg.a)) / a
  return { r: mix(fg.r, bg.r), g: mix(fg.g, bg.g), b: mix(fg.b, bg.b), a }
}

export function contrastBetween(a: RgbaColor, b: RgbaColor): number {
  const la = terminalRelativeLuminance(a)
  const lb = terminalRelativeLuminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/** 主题背景合成到终端框体的实际底色上（框体基座恒定深色，供对比度判定用） */
export const TERMINAL_FRAME_BACKDROP: RgbaColor = { r: 16, g: 20, b: 26, a: 1 }

function mixToward(fg: RgbaColor, target: RgbaColor, t: number): RgbaColor {
  const k = Math.max(0, Math.min(1, t))
  return { r: fg.r + (target.r - fg.r) * k, g: fg.g + (target.g - fg.g) * k, b: fg.b + (target.b - fg.b) * k, a: fg.a }
}

/**
 * 最小对比度强制：前景（对合成后的实际背景）不足 min 时，向白/黑方向线性搜索
 * 「恰好达标」的最小混合比例——只挪必要的量，尽量保住主题色相。纯函数，可测。
 */
export function enforceMinContrast(fgHex: string, bgHex: string, min = 4.5): { color: string; contrast: number; adjusted: boolean } {
  const fg = parseTerminalColor(fgHex)
  const bg = parseTerminalColor(bgHex)
  if (!fg || !bg) return { color: fgHex, contrast: 0, adjusted: false }
  const bgSolid = compositeOver(bg, TERMINAL_FRAME_BACKDROP)
  const measure = (c: RgbaColor): number => contrastBetween(compositeOver({ ...c, a: 1 }, bgSolid), bgSolid)
  const current = measure(fg)
  if (current >= min) return { color: terminalColorString({ ...fg, a: 1 }), contrast: current, adjusted: false }
  const target = terminalRelativeLuminance(fg) >= terminalRelativeLuminance(bgSolid) ? { r: 255, g: 255, b: 255, a: 1 } : { r: 0, g: 0, b: 0, a: 1 }
  let low = 0
  let high = 1
  for (let i = 0; i < 24; i++) {
    const mid = (low + high) / 2
    if (measure(mixToward(fg, target, mid)) >= min) high = mid; else low = mid
  }
  const adjustedColor = mixToward(fg, target, high)
  return { color: terminalColorString({ ...adjustedColor, a: 1 }), contrast: measure(adjustedColor), adjusted: true }
}

/** 背景淡色：只调背景 alpha（内容前景不受影响）；已透明的背景按比例缩放 alpha */
export function applyBackgroundAlpha(colors: TerminalThemeColors, opacity: number): TerminalThemeColors {
  const bg = parseTerminalColor(colors.background)
  if (!bg) return colors
  const clamped = Math.max(0, Math.min(1, opacity))
  return { ...colors, background: terminalColorString({ ...bg, a: bg.a * clamped }) }
}

/**
 * 跟随岛主题派生：只覆盖 背景/前景/光标/选区（强调色），ANSI 16 色沿用所选预设——
 * 语义色（红/绿/黄…）是工具输出的信息载体，不随主题漂移。
 */
export function deriveIslandTerminalColors(hue: number, mode: 'dark' | 'light'): Pick<TerminalThemeColors, 'background' | 'foreground' | 'cursor' | 'cursorAccent' | 'selectionBackground'> {
  const h = Number.isFinite(hue) ? hue : 210
  if (mode === 'light') {
    const rgb = parseTerminalColor(hslToHex(h, 0.55, 0.4))!
    return {
      background: hslToHex(h, 0.3, 0.955),
      foreground: hslToHex(h, 0.24, 0.19),
      cursor: hslToHex(h, 0.6, 0.4),
      cursorAccent: hslToHex(h, 0.3, 0.955),
      selectionBackground: terminalColorString({ ...rgb, a: 0.25 })
    }
  }
  const rgb = parseTerminalColor(hslToHex(h, 0.65, 0.62))!
  return {
    background: hslToHex(h, 0.22, 0.11),
    foreground: hslToHex(h, 0.16, 0.85),
    cursor: hslToHex(h, 0.7, 0.66),
    cursorAccent: hslToHex(h, 0.22, 0.11),
    selectionBackground: terminalColorString({ ...rgb, a: 0.3 })
  }
}

export interface TerminalThemeBuildInput {
  preset: TerminalThemePresetId | string
  followIslandTheme?: boolean
  /** 岛主题 --th 色相（0-360；未提供时忽略跟随） */
  islandHue?: number
  islandMode?: 'dark' | 'light'
  /** 背景不透明度 0-1（默认 1） */
  bgOpacity?: number
  minContrast?: boolean
}

export interface TerminalThemeBuilt {
  colors: TerminalThemeColors
  /** 调整后前景对实际合成背景的对比度（供设置面板显示） */
  contrast: number
  /** minContrast 是否真的挪动了前景 */
  fgAdjusted: boolean
}

/** 装配流水线：预设基底 → 跟随岛主题覆盖 → 背景淡色 → 最小对比度强制 */
export function buildTerminalTheme(input: TerminalThemeBuildInput): TerminalThemeBuilt {
  const preset = terminalThemeById(input.preset)
  let colors: TerminalThemeColors = { ...preset.colors }
  const hue = input.islandHue
  if (input.followIslandTheme && hue !== undefined && Number.isFinite(hue)) {
    colors = { ...colors, ...deriveIslandTerminalColors(hue, input.islandMode === 'light' ? 'light' : 'dark') }
  }
  colors = applyBackgroundAlpha(colors, input.bgOpacity ?? 1)
  let contrast = 0
  let fgAdjusted = false
  if (input.minContrast) {
    const result = enforceMinContrast(colors.foreground, colors.background, 4.5)
    if (result.adjusted) {
      colors = { ...colors, foreground: result.color }
      fgAdjusted = true
    }
    contrast = result.contrast
  }
  return { colors, contrast, fgAdjusted }
}

// ---- 每项目偏好（cwd 归一化键；LRU 上限 50）----

export interface TerminalProjectPref { preset?: TerminalThemePresetId; fontSize?: number }

const PROJECT_PREF_MAX = 50

/** 记录/合并某项目偏好：patch 里的 undefined 字段保留旧值；命中项挪到最前（LRU），超限裁尾 */
export function updateProjectPref(entries: TerminalProjectPrefEntry[], cwd: string | undefined, patch: TerminalProjectPref, now = Date.now()): TerminalProjectPrefEntry[] {
  const key = terminalProjectId(cwd)
  if (!key) return entries
  const existing = entries.find((entry) => entry.key === key)
  const pref: TerminalProjectPref = {
    ...(existing?.pref || {}),
    ...(patch.preset !== undefined ? { preset: patch.preset } : {}),
    ...(patch.fontSize !== undefined ? { fontSize: patch.fontSize } : {})
  }
  const next: TerminalProjectPrefEntry = { key, pref, ts: now }
  return [next, ...entries.filter((entry) => entry.key !== key)].slice(0, PROJECT_PREF_MAX)
}

/** 查询某项目偏好：未记录返回 null（不触碰 LRU 顺序） */
export function lookupProjectPref(entries: TerminalProjectPrefEntry[], cwd: string | undefined): TerminalProjectPref | null {
  const key = terminalProjectId(cwd)
  if (!key) return null
  return entries.find((entry) => entry.key === key)?.pref || null
}

// ---- 设置导出 / 导入（JSON；本模块无密钥，导出含偏好全量）----

export interface TerminalSettingsDoc {
  version: 1
  exportedAt: string
  settings: {
    appearance: TerminalAppearanceSettings
    defaultProfile: TerminalShellProfile
    defaultCwd?: string
    /** R6 空闲挂起档（分钟，0=不挂起）；旧导出文件缺省时按 30 处理 */
    idleSuspendMin: number
    /** R7 危险命令拦截表；旧导出文件缺省时按空表处理 */
    dangerPatterns?: string[]
    /** R8 命令别名 / 高亮词表 / 目录收藏；旧导出文件缺省时按空表处理 */
    aliases?: Array<{ alias: string; command: string }>
    highlightWords?: TerminalHighlightWord[]
    cwdFavorites?: string[]
  }
  projectPrefs: TerminalProjectPrefEntry[]
}

export function buildTerminalSettingsDoc(input: { settings: Pick<TerminalWorkspaceSettings, 'appearance' | 'defaultProfile' | 'defaultCwd' | 'idleSuspendMin' | 'dangerPatterns' | 'aliases' | 'highlightWords' | 'cwdFavorites'>; projectPrefs: TerminalProjectPrefEntry[] }): string {
  const doc: TerminalSettingsDoc = {
    version: 1,
    exportedAt: new Date().toISOString(),
    settings: {
      appearance: input.settings.appearance,
      defaultProfile: input.settings.defaultProfile,
      defaultCwd: input.settings.defaultCwd,
      idleSuspendMin: input.settings.idleSuspendMin,
      dangerPatterns: input.settings.dangerPatterns,
      aliases: normalizeTerminalAliases(input.settings.aliases),
      highlightWords: normalizeTerminalHighlightWords(input.settings.highlightWords),
      cwdFavorites: (input.settings.cwdFavorites || []).filter((item) => typeof item === 'string' && item.trim()).slice(0, 20)
    },
    projectPrefs: input.projectPrefs.slice(0, PROJECT_PREF_MAX)
  }
  return JSON.stringify(doc, null, 2)
}

const APPEARANCE_PRESET_IDS: TerminalThemePresetId[] = ['island', 'onedark', 'dracula', 'solarized']
const APPEARANCE_BG_OPACITIES = [1, 0.95, 0.9, 0.85]
const APPEARANCE_SCROLLBACKS = [8000, 16000, 32000, 50000]
const CURSOR_STYLES: TerminalCursorStyle[] = ['block', 'bar', 'underline']
const SHELL_PROFILES: TerminalShellProfile[] = ['powershell', 'pwsh', 'cmd', 'wsl']
const DEFAULT_FONT_FAMILY = "'Cascadia Code','JetBrains Mono',Consolas,'Courier New',monospace"

/** 就近吸附到允许档位（背景淡色/回滚行数用） */
export function snapToAllowed(value: number, allowed: number[]): number {
  let best = allowed[0]
  for (const item of allowed) if (Math.abs(item - value) < Math.abs(best - value)) best = item
  return best
}

function normalizeAppearanceRaw(raw: unknown): TerminalAppearanceSettings {
  const r = (raw || {}) as Partial<TerminalAppearanceSettings>
  const bool = (value: unknown, fallback: boolean): boolean => (typeof value === 'boolean' ? value : fallback)
  const fontSize = typeof r.fontSize === 'number' && Number.isFinite(r.fontSize) ? Math.max(10, Math.min(20, Math.round(r.fontSize * 2) / 2)) : 12
  const bgOpacity = typeof r.bgOpacity === 'number' && Number.isFinite(r.bgOpacity) ? snapToAllowed(Math.max(0, Math.min(1, r.bgOpacity)), APPEARANCE_BG_OPACITIES) : 1
  const scrollback = typeof r.scrollback === 'number' && Number.isFinite(r.scrollback) ? snapToAllowed(r.scrollback, APPEARANCE_SCROLLBACKS) : 8000
  return {
    preset: APPEARANCE_PRESET_IDS.includes(r.preset as TerminalThemePresetId) ? r.preset as TerminalThemePresetId : 'island',
    followIslandTheme: bool(r.followIslandTheme, false),
    bgOpacity,
    minContrast: bool(r.minContrast, false),
    brightBold: bool(r.brightBold, true),
    cursorBlink: bool(r.cursorBlink, true),
    cursorStyle: CURSOR_STYLES.includes(r.cursorStyle as TerminalCursorStyle) ? r.cursorStyle as TerminalCursorStyle : 'bar',
    fontFamily: typeof r.fontFamily === 'string' && r.fontFamily.trim() ? r.fontFamily.trim().slice(0, 160) : DEFAULT_FONT_FAMILY,
    fontSize,
    scrollback,
    selCopy: bool(r.selCopy, true),
    wrap: bool(r.wrap, true),
    blocks: bool(r.blocks, true)
  }
}

export function normalizeTerminalAppearance(raw: unknown): TerminalAppearanceSettings {
  return normalizeAppearanceRaw(raw)
}

/** 导入校验：形状不对 / 字段越界 → ok:false（绝不静默采用半份数据） */
export function parseTerminalSettingsDoc(raw: string): { ok: true; value: TerminalSettingsDoc } | { ok: false; error: string } {
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return { ok: false, error: '不是有效的 JSON' }
  }
  if (!json || typeof json !== 'object') return { ok: false, error: '内容不是对象' }
  const doc = json as Partial<TerminalSettingsDoc>
  if (doc.version !== 1) return { ok: false, error: `不支持的设置文件版本：${String(doc.version)}` }
  if (!doc.settings || typeof doc.settings !== 'object') return { ok: false, error: '缺少 settings 段' }
  const settings = doc.settings as Partial<TerminalSettingsDoc['settings']>
  const appearance = normalizeAppearanceRaw(settings.appearance)
  const defaultProfile = SHELL_PROFILES.includes(settings.defaultProfile as TerminalShellProfile) ? settings.defaultProfile as TerminalShellProfile : 'powershell'
  const defaultCwd = typeof settings.defaultCwd === 'string' && settings.defaultCwd.trim() ? settings.defaultCwd.trim().slice(0, 1024) : undefined
  const idleSuspendMin = typeof settings.idleSuspendMin === 'number' && Number.isFinite(settings.idleSuspendMin) ? Math.max(0, Math.min(120, Math.round(settings.idleSuspendMin))) : 30
  const dangerPatterns = normalizeTerminalDangerPatterns(settings.dangerPatterns)
  const aliases = normalizeTerminalAliases(settings.aliases)
  const highlightWords = normalizeTerminalHighlightWords(settings.highlightWords)
  const cwdFavorites = Array.isArray(settings.cwdFavorites) ? settings.cwdFavorites.filter((item): item is string => typeof item === 'string' && !!item.trim().slice(0, 1024)).map((item) => item.trim().slice(0, 1024)).slice(0, 20) : []
  const projectPrefs: TerminalProjectPrefEntry[] = Array.isArray(doc.projectPrefs) ? doc.projectPrefs
    .filter((entry): entry is TerminalProjectPrefEntry => !!entry && typeof entry.key === 'string' && !!entry.key && typeof entry.ts === 'number' && Number.isFinite(entry.ts) && !!entry.pref && typeof entry.pref === 'object')
    .map((entry) => ({
      key: entry.key.slice(0, 1024),
      pref: {
        ...(APPEARANCE_PRESET_IDS.includes(entry.pref.preset as TerminalThemePresetId) ? { preset: entry.pref.preset as TerminalThemePresetId } : {}),
        ...(typeof entry.pref.fontSize === 'number' && Number.isFinite(entry.pref.fontSize) ? { fontSize: Math.max(10, Math.min(20, Math.round(entry.pref.fontSize * 2) / 2)) } : {})
      },
      ts: entry.ts
    }))
    .filter((entry) => Object.keys(entry.pref).length > 0)
    .slice(0, PROJECT_PREF_MAX) : []
  return {
    ok: true,
    value: { version: 1, exportedAt: typeof doc.exportedAt === 'string' ? doc.exportedAt.slice(0, 40) : '', settings: { appearance, defaultProfile, defaultCwd, idleSuspendMin, dangerPatterns, aliases, highlightWords, cwdFavorites }, projectPrefs }
  }
}

// ---- 会话环境变量可视化编辑：键名校验 + 危险（PATH 类）变量提示 ----

/** PATH 类系统变量：PTY 侧按「追加」语义合并（原值;新值），绝不覆盖系统路径 */

// ===== R6 性能维度纯逻辑：空闲挂起判定与档位表 =====
// 无副作用、raw-node 可直测（scripts/test-terminal-r6.ts）；组件侧只做装配。

/** 空闲挂起档位（设置面板 Segmented；0=不挂起） */
export const TERMINAL_IDLE_SUSPEND_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 0, label: '关' },
  { value: 5, label: '5 分' },
  { value: 10, label: '10 分' },
  { value: 15, label: '15 分' },
  { value: 30, label: '30 分' },
  { value: 60, label: '60 分' }
]

/** 空闲挂起判定：thresholdMin<=0 永不挂起；lastActivity 缺失（0）视为未知也不挂起（防误杀恢复会话） */
export function terminalIdleSuspendDue(lastActivity: number, now: number, thresholdMin: number): boolean {
  if (!(thresholdMin > 0)) return false
  if (!(lastActivity > 0)) return false
  if (!(now >= lastActivity)) return false
  return now - lastActivity >= thresholdMin * 60_000
}
export const TERMINAL_PATHLIKE_ENV_KEYS: readonly string[] = ['PATH', 'PATHEXT', 'PSModulePath', 'LD_LIBRARY_PATH', 'PYTHONPATH', 'NODE_PATH', 'CLASSPATH']

export function validateTerminalEnvKey(key: string): { ok: boolean; error?: string; pathLike?: boolean; hint?: string } {
  const clean = key.trim()
  if (!clean) return { ok: false, error: '变量名不能为空' }
  if (clean.length > 128) return { ok: false, error: '变量名过长（上限 128）' }
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(clean)) return { ok: false, error: '仅允许字母、数字与下划线，且不能以数字开头' }
  if (TERMINAL_PATHLIKE_ENV_KEYS.includes(clean.toUpperCase())) {
    return { ok: true, pathLike: true, hint: `${clean} 属系统路径类变量：将按「追加」语义合并（原值;新值），不会覆盖系统路径` }
  }
  return { ok: true }
}

// ---- R7 环境变量值边界：控制字符 / 超长提示（值经环境块传递、不进命令行，无注入面；
//      NUL 会截断环境块必须拒绝；换行合法但部分子程序会解析异常，提示不阻断）----

/** ENV 值边界校验：NUL 拒绝（ok:false）；换行/接近 8000 字截断上限给提示（ok:true + hint） */
export function validateTerminalEnvValue(value: string): { ok: boolean; error?: string; hint?: string } {
  if (value.includes('\0')) return { ok: false, error: '值包含 NUL 字符：会截断环境块，无法注入' }
  const hasNewline = /\r|\n/.test(value)
  // 落盘 normalize 按 8000 字截断（terminal-workspace-store）；超过 8000 必然丢失尾部，拒绝保存
  if (value.length > 8000) return { ok: false, error: `值过长（${value.length} 字 > 8000 上限，保存时会被截断）` }
  let hint: string | undefined
  if (hasNewline) hint = '值含换行符：可以注入，但部分子程序会把它当成多条值解析异常'
  else if (value.length > 6000) hint = `值 ${value.length} 字，接近 8000 字截断上限`
  return hint ? { ok: true, hint } : { ok: true }
}

// ===== R8 系统联动深化纯逻辑：git 脉冲节流 / 复盘命令清单 / 错误-解法配对 / 历史建议 / 别名 / 高亮词表 / =====
// ===== 目录列表行识别 / 目录收藏 / 仓库分组单向同步。全部无副作用、raw-node 可直测（scripts/test-terminal-r8.ts）=====

/** R8-1 git 脉冲节流：同一 cwd 距上次触发不足 minIntervalMs 时抑制（命令完成 → 仓库分区重查该 cwd） */
export function terminalGitPulseDue(lastAt: number | undefined, now: number, minIntervalMs = 10_000): boolean {
  return lastAt === undefined || !(now >= lastAt) || now - lastAt >= minIntervalMs
}

/** R8-3 会话命令清单（复盘 detail / 会话关闭·导出留档）：该会话按时间正序，`命令 — exit N · 耗时` 行，超 max 折叠计数 */
export function buildTerminalSessionCommandList(entries: TerminalHistoryEntry[], sessionId: string, max = 12): string {
  const items = entries.filter((entry) => entry.sessionId === sessionId).slice().sort((a, b) => a.ts - b.ts)
  if (!items.length) return ''
  const shown = items.slice(0, max)
  const lines = shown.map((entry, index) => {
    const exit = entry.exitCode === undefined ? '运行中' : `exit ${entry.exitCode}`
    const dur = entry.durationMs === undefined ? '' : entry.durationMs < 1000 ? ` · ${entry.durationMs}ms` : ` · ${(entry.durationMs / 1000).toFixed(1)}s`
    return `${index + 1}. ${entry.command} — ${exit}${dur}`
  })
  if (items.length > shown.length) lines.push(`…共 ${items.length} 条`)
  return lines.join('\n')
}

/** R8-7 「问题→解法」配对候选：AI 诊断过的失败命令，后续同命令 exit 0 时配对成对（同会话、命令归一化匹配） */
export interface TerminalSolvedPair { sessionId: string; command: string; problem: string; solution?: string; failedAt: number }

export function normalizeTerminalCommandKey(command: string): string {
  return command.trim().toLowerCase().replace(/\s+/g, ' ')
}

/**
 * 命令完成时驱动：exit 0 → 命中同会话同命令的待解记录则产出配对并从待解表移除；
 * 非零退出 → 更新（或登记）待解记录的现场。返回新数组与本次配对结果（无配对时 solved 为 null）。
 */
export function pairTerminalSolved(pending: TerminalSolvedPair[], sessionId: string, command: string, exitCode: number, problemText: string): { pairs: TerminalSolvedPair[]; solved: TerminalSolvedPair | null } {
  const key = normalizeTerminalCommandKey(command)
  const index = pending.findIndex((item) => item.sessionId === sessionId && normalizeTerminalCommandKey(item.command) === key)
  if (index < 0) return { pairs: pending, solved: null }
  if (exitCode !== 0) {
    const pairs = pending.slice()
    pairs[index] = { ...pending[index], problem: problemText || pending[index].problem }
    return { pairs, solved: null }
  }
  const solved = pending[index]
  const pairs = pending.slice()
  pairs.splice(index, 1)
  return { pairs, solved: { ...solved, problem: solved.problem || problemText } }
}

/** R8-8 本地统计命令建议：cwd 命中权重高 + 草稿前缀加成，按频次排序，纯本地无 LLM */
export interface TerminalCommandSuggestion { command: string; count: number; sameCwd: boolean }

export function suggestTerminalCommands(history: TerminalHistoryEntry[], cwd: string | undefined, draft: string, max = 3): TerminalCommandSuggestion[] {
  const cwdKey = terminalProjectId(cwd)
  const draftClean = draft.trim()
  const draftLower = draftClean.toLowerCase()
  const agg = new Map<string, { command: string; count: number; sameCwd: number; latest: number }>()
  for (const entry of history) {
    const clean = entry.command.trim()
    if (!clean || clean.length > 400) continue
    const key = normalizeTerminalCommandKey(clean)
    const aggItem = agg.get(key) || { command: clean, count: 0, sameCwd: 0, latest: 0 }
    aggItem.count += 1
    if (cwdKey && terminalProjectId(entry.cwd) === cwdKey) aggItem.sameCwd += 1
    aggItem.latest = Math.max(aggItem.latest, entry.ts)
    agg.set(key, aggItem)
  }
  const scored: Array<{ item: { command: string; count: number; sameCwd: number; latest: number }; score: number }> = []
  for (const item of agg.values()) {
    // 空草稿 → 全量 Top；非空草稿 → 只留前缀命中且排除与草稿完全相同的命令
    if (draftLower) {
      const key = normalizeTerminalCommandKey(item.command)
      if (key === draftLower || !item.command.toLowerCase().startsWith(draftLower)) continue
    }
    scored.push({ item, score: item.sameCwd * 3 + item.count })
  }
  scored.sort((a, b) => b.score - a.score || b.item.latest - a.item.latest)
  return scored.slice(0, Math.max(0, max)).map(({ item }) => ({ command: item.command, count: item.count, sameCwd: item.sameCwd > 0 }))
}

/** R8-9 关闭会话时未处理 TODO 收集：各块 todoRows 文本去重（大小写不敏感），上限 20 条 */
export function collectTerminalOpenTodos(blocks: ReadonlyArray<{ todoRows: { row: number; text: string }[] | null } | undefined> | undefined, max = 20): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const block of blocks || []) {
    for (const row of block?.todoRows || []) {
      const clean = row.text.trim()
      if (!clean) continue
      const key = clean.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push(clean)
      if (out.length >= max) return out
    }
  }
  return out
}

// ---- R8-11 命令别名：alias → 完整命令（设置面板定义，面板/快捷发送前展开）----

export function normalizeTerminalAliases(raw: unknown): Array<{ alias: string; command: string }> {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: Array<{ alias: string; command: string }> = []
  for (const item of raw) {
    const alias = typeof (item as { alias?: unknown })?.alias === 'string' ? (item as { alias: string }).alias.trim() : ''
    const command = typeof (item as { command?: unknown })?.command === 'string' ? (item as { command: string }).command.trim() : ''
    if (!alias || !command) continue
    if (/\s/.test(alias) || alias.length > 40 || command.length > 4000) continue
    const key = alias.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ alias, command })
    if (out.length >= 30) break
  }
  return out
}

/** 别名展开：整条命令或首 token 命中（大小写不敏感）→ 用完整命令替换该部分；未命中原样返回 */
export function expandTerminalAlias(command: string, aliases: ReadonlyArray<{ alias: string; command: string }>): string {
  const clean = command.trim()
  if (!clean || !aliases.length) return command
  const lower = clean.toLowerCase()
  for (const entry of aliases) {
    const aliasLower = entry.alias.toLowerCase()
    if (lower === aliasLower) return entry.command
    if (lower.startsWith(aliasLower) && (clean.length === aliasLower.length || /\s/.test(clean[aliasLower.length]))) {
      return `${entry.command}${clean.slice(aliasLower.length)}`
    }
  }
  return command
}

// ---- R8-12 用户自定义高亮词表：词 → 输出行旗标（复用 R3 错误旗标机制，颜色可选）----

export const TERMINAL_HIGHLIGHT_COLOR_KEYS = ['accent', 'warn', 'danger', 'calm', 'focus'] as const
export type TerminalHighlightColorKey = (typeof TERMINAL_HIGHLIGHT_COLOR_KEYS)[number]

export function normalizeTerminalHighlightWords(raw: unknown): TerminalHighlightWord[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: TerminalHighlightWord[] = []
  for (const item of raw) {
    const word = typeof (item as { word?: unknown })?.word === 'string' ? (item as { word: string }).word.trim() : ''
    if (!word || word.length > 40) continue
    const key = word.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const colorRaw = (item as { color?: unknown }).color
    const color = typeof colorRaw === 'string' && (TERMINAL_HIGHLIGHT_COLOR_KEYS as readonly string[]).includes(colorRaw) ? colorRaw : undefined
    out.push({ word, ...(color ? { color } : {}) })
    if (out.length >= 20) break
  }
  return out
}

/** 高亮词行扫描：与 R3 findTerminalErrorLines 同机制，一行命中多个词时取最先命中的词的颜色 */
export function findTerminalHighlightLines(text: string, words: readonly TerminalHighlightWord[]): Array<{ row: number; text: string; color?: string }> {
  if (!words.length) return []
  const lines = text.split('\n')
  const out: Array<{ row: number; text: string; color?: string }> = []
  for (let i = 0; i < lines.length; i++) {
    const clean = lines[i].replace(/\s+$/, '')
    if (!clean) continue
    const lower = clean.toLowerCase()
    const hit = words.find((word) => lower.includes(word.word.toLowerCase()))
    if (hit) out.push({ row: i, text: clean.trim().slice(0, 120), ...(hit.color ? { color: hit.color } : {}) })
  }
  return out
}

// ---- R8-13 目录列表行识别（PowerShell Get-ChildItem 默认表输出：Mode 以 d 开头，末列为名称）----

export function parseTerminalDirListingLine(line: string): { name: string } | null {
  const clean = line.replace(/\s+$/, '')
  if (!clean || clean.length > 200) return null
  const match = /^\s*d[a-z-]{1,9}\s{2,}.*\s{2,}(.{1,120}?)\s*$/.exec(clean)
  if (!match) return null
  const name = match[1].trim()
  if (!name || /^[0-9/]+$/.test(name)) return null
  return { name }
}

// ---- R8-14 工作区目录收藏（cwd 收藏列表：新会话快速选）----

export function toggleTerminalCwdFavorite(list: readonly string[], cwd: string | undefined, max = 20): string[] {
  // 斜杠方向归一（/ 与 \ 等价）+ terminalProjectId（小写、去尾分隔符）：同一目录的正反斜杠写法互认
  const norm = (value: string): string | undefined => terminalProjectId(value)?.replace(/\//g, '\\')
  const key = norm(cwd || '')
  if (!key) return list as string[]
  const existing = list.find((item) => norm(item) === key)
  const next = existing ? list.filter((item) => norm(item) !== key) : [cwd!.trim(), ...list]
  return next.slice(0, max)
}

// ---- R8-15 已收录仓库 → 终端工作区分组单向同步：缺失才补，绝不改用户已有分组 ----

export function mergeRepoWorkspaceGroups(groups: readonly TerminalWorkspaceGroup[], repoPaths: readonly string[]): { groups: TerminalWorkspaceGroup[]; added: number } {
  const next = groups.slice()
  let added = 0
  // 斜杠方向归一 + terminalProjectId：同一仓库的正反斜杠写法互认（与目录收藏同一判重口径）
  const norm = (value: string): string | undefined => terminalProjectId(value)?.replace(/\//g, '\\')
  for (const path of repoPaths) {
    const clean = typeof path === 'string' ? path.trim() : ''
    if (!clean) continue
    const key = norm(clean)
    if (!key || next.some((group) => norm(group.cwd) === key)) continue
    next.push({ id: `repo-${Date.now()}-${next.length}-${Math.random().toString(36).slice(2, 6)}`, name: clean.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() || clean, cwd: clean, lastOpenedAt: 0 })
    added += 1
    if (next.length >= 120) break
  }
  return { groups: next, added }
}

// ===== R9 打磨与可达：快捷键速查表（纯数据）+ 搜索历史纯函数 =====
// 速查浮层（? 或状态栏按钮打开）与 scripts/test-terminal-r9.ts 共享同一份数据，改键位只改这里。
//
// 键位冲突审计（R9，对照 xterm.js / ConPTY / PowerShell PSReadLine 默认键位 / Windows Terminal）：
// - Ctrl+滚轮：被本应用接管并 preventDefault，永不透传给 ConPTY，无冲突；
// - Ctrl+Shift+F/K/P/G/L/T：PSReadLine 默认均未绑定；与 Windows Terminal「查找」一致，无冲突；
// - Alt+↑/↓：PSReadLine 默认未绑定（历史搜索走 Ctrl+r / F8）；分块关闭时不接管、原样透传，vim 等 TUI 不受影响；
// - Alt+单击 / Alt+↑↓ 同源：只接管命中块区间的点击，普通单击仍是 xterm 光标定位；
// - ?（Shift+/）：仅当焦点不在终端 helper 与任何输入框时才打开速查——终端里敲 Get-Help -? 不受影响；
// - Ctrl+C/V、Ctrl+Shift+C/V：与 xterm/ConPTY 语义对齐（有选区=复制、无选区透传 SIGINT），刻意不动；
// - Ctrl+L：刻意不接管、透传 shell（PSReadLine ClearScreen），与 Ctrl+Shift+L（清全部回滚）语义分离并存；
// - Esc：只在本应用自己的浮层（搜索/速查/命令面板）打开时接管，否则透传（PSReadLine 清当前行）。
export type TerminalKeymapGroup = '视图与缩放' | '搜索' | '块导航' | '剪贴板' | '面板与库直发'

export interface TerminalKeymapEntry {
  /** 组合键展示文本（/ 分隔可代表多个变体，冲突检测按 / 拆分） */
  keys: string
  /** 动作说明（中文，描述用途而非外观） */
  action: string
  group: TerminalKeymapGroup
}

export const TERMINAL_KEYMAP: TerminalKeymapEntry[] = [
  { keys: 'Ctrl+滚轮', action: '字号缩放（10–20px，角标提示，结果写回默认设置）', group: '视图与缩放' },
  { keys: 'Ctrl+L', action: '清屏到提示符（透传 shell，不清回滚）', group: '视图与缩放' },
  { keys: 'Ctrl+Shift+L', action: '清空回滚（清视口+全部缓冲，保留会话）', group: '视图与缩放' },
  { keys: 'Ctrl+Shift+G', action: '冻结/解冻输出渲染（长输出防卡，PTY 照常收发）', group: '视图与缩放' },
  { keys: 'Ctrl+Shift+F', action: '打开/关闭搜索（Enter 下一个 · Shift+Enter 上一个）', group: '搜索' },
  { keys: 'Alt+↑ / Alt+↓', action: '在命令块边界间跳转（分块开启时接管）', group: '块导航' },
  { keys: 'Alt+单击', action: '跳到光标所在块块首', group: '块导航' },
  { keys: 'Ctrl+C', action: '有选区=复制；无选区=中断当前命令（SIGINT）', group: '剪贴板' },
  { keys: 'Ctrl+Shift+C', action: '复制选区（不触发中断）', group: '剪贴板' },
  { keys: 'Ctrl+V / Ctrl+Shift+V', action: '粘贴（含换行的文本先经确认弹窗）', group: '剪贴板' },
  { keys: '右键', action: '粘贴；关闭「选区复制」时改为：有选区=复制、无选区=粘贴', group: '剪贴板' },
  { keys: 'Ctrl+Shift+T', action: '新建终端标签', group: '面板与库直发' },
  { keys: 'Ctrl+Shift+K', action: '快捷命令面板（最近发送与收藏，Enter 重发第一条）', group: '面板与库直发' },
  { keys: 'Ctrl+Shift+P', action: '提示词库直发（打开工具面板并落在提示词库视图）', group: '面板与库直发' },
  { keys: '?', action: '快捷键速查浮层（焦点不在终端/输入框时生效）', group: '面板与库直发' },
  { keys: 'Esc', action: '关闭搜索条/速查浮层/命令面板', group: '面板与库直发' }
]

/** 键位查重：同一组合键（去空白与 +、不分大小写，按 / 拆变体）出现多条时返回冲突组；速查表自检与性能守卫测试用。 */
export function findTerminalKeymapConflicts(keymap: TerminalKeymapEntry[]): Array<{ keys: string; actions: string[] }> {
  const byKeys = new Map<string, { keys: string; actions: string[] }>()
  for (const entry of keymap) {
    for (const part of entry.keys.split('/')) {
      const key = part.replace(/[\s+]+/g, '').toLowerCase()
      if (!key) continue
      const bucket = byKeys.get(key)
      if (bucket) bucket.actions.push(entry.action)
      else byKeys.set(key, { keys: part.trim(), actions: [entry.action] })
    }
  }
  return [...byKeys.values()].filter((bucket) => bucket.actions.length > 1)
}

/** R9 搜索历史：去重置顶、上限 max（默认 TERMINAL_SEARCH_HISTORY_MAX）；空查询不入历史，返回新数组。 */
export function pushTerminalSearchHistory(entries: string[], query: string, max = TERMINAL_SEARCH_HISTORY_MAX): string[] {
  const clean = query.trim()
  if (!clean) return entries
  return [clean, ...entries.filter((entry) => entry !== clean)].slice(0, Math.max(1, max))
}
