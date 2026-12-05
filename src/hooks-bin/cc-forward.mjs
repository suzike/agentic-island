#!/usr/bin/env node
// Claude Code hook 转发脚本。由 Claude Code 以 `node cc-forward.mjs <backend> <EventName>` 调用。
// 从 stdin 读 hook 事件 JSON，转发到岛的本地桥，阻塞等待用户裁决，再向 stdout 打印决定。
//
// 关键：任何异常都必须 fail-open（静默 exit 0）—— 岛没开/桥不可达时绝不能卡住用户的 CLI。

import { readFileSync, appendFileSync, writeFileSync, renameSync, openSync, readSync, closeSync, statSync, existsSync, mkdirSync, unlinkSync, readdirSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'
import { request } from 'http'
import { execFile } from 'child_process'

// AIISLAND_BRIDGE_FILE：测试专用的发现文件覆盖（避免测试桥覆盖真实 bridge.json）
const BRIDGE_FILE = process.env.AIISLAND_BRIDGE_FILE || join(homedir(), '.agentic-island', 'bridge.json')
// 接管范围：scope=all（默认，全机接管）或 managed（只接管岛内会话）。
// 岛内拉起的会话额外带 AGENTIC_ISLAND_MANAGED=1；scope 由 bridge.json 下发，外部会话在全机模式下照常转发。
const scopeAllows = () => {
  // 测试/诊断桥：测试直接用临时 discovery 文件驱动转发器，不套用生产接管策略
  if (process.env.AIISLAND_BRIDGE_FILE) return true
  if (String(process.env.AGENTIC_ISLAND_MANAGED || '') === '1') return true
  try {
    const bridge = JSON.parse(readFileSync(BRIDGE_FILE, 'utf8'))
    return bridge && bridge.scope === 'all'
  } catch {
    // 读不到桥文件（岛没开/文件损坏）时直接放行：绝不误伤外部会话
    return false
  }
}
if (!scopeAllows()) process.exit(0)
const EVENTS_LOG = join(homedir(), '.agentic-island', 'events.log')
// 验证命令的起跑时刻：PreToolUse 落盘、PostToolUse 读取并删除，用来给"耗时"一个真实数字
const TOOL_START_DIR = join(homedir(), '.agentic-island', 'tool-start')
// 目录里只留少量近期文件；超过 2 小时的起跑标记视为被拒绝/中断的残留
const pruneToolStarts = () => {
  try {
    const names = readdirSync(TOOL_START_DIR)
    // 目录不大就不逐个 stat：每次 Bash 都会走到这里，避免高频 IO
    if (names.length <= 200) return
    const cutoff = Date.now() - 2 * 60 * 60 * 1000
    for (const name of names) {
      const p = join(TOOL_START_DIR, name)
      try { if (statSync(p).mtimeMs < cutoff) unlinkSync(p) } catch { /* */ }
    }
  } catch { /* 目录不存在时跳过 */ }
}
const T0 = Date.now()
// 延迟诊断日志：记录 hook 启动与桥响应耗时（排查"终端先弹、岛后弹"用）；超 1MB 轮转为 .old，不无限增长
const trace = (msg) => {
  try {
    try { if (existsSync(EVENTS_LOG) && statSync(EVENTS_LOG).size > 1_000_000) renameSync(EVENTS_LOG, EVENTS_LOG + '.old') } catch { /* 首次写入前无文件 */ }
    appendFileSync(EVENTS_LOG, `${new Date().toISOString()} +${Date.now() - T0}ms ${msg}\n`)
  } catch { /* */ }
}

const readStdin = () =>
  new Promise((resolve) => {
    let data = ''
    let done = false
    let idleTimer = null
    const finish = () => {
      if (done) return
      done = true
      if (idleTimer) clearTimeout(idleTimer)
      resolve(data)
    }
    // 无 stdin 的事件不能等太久；但一旦开始收到 data，就必须等 end（大计划/长回复可能跨多个 chunk）。
    // 用“无数据 1s”兜底，而不是固定 50ms 把半截 JSON 提前解析。
    const bump = () => {
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = setTimeout(finish, 1000)
    }
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (c) => { data += c; bump() })
    process.stdin.on('end', finish)
    bump()
  })

// WP-18 循环拉起标记：上游 autoloop 直接拉起的会话进程带 AGENT_AUTOLOOP_RUN=<runId>（嵌套会话不继承），
// 透传给岛后卡片可标「循环拉起」。读取包在 try 里保持 fail-open——环境变量访问的任何异常都不能阻断转发主路径。
const loopRunOf = () => {
  try {
    return String(process.env.AGENT_AUTOLOOP_RUN || '')
  } catch {
    return ''
  }
}

const postEvent = (bridge, payload, timeoutMs = 10 * 60 * 1000) =>
  new Promise((resolve, reject) => {
    // 附带父进程 PID（= 调用本 hook 的 claude 进程）、入口类型（cli/桌面端）与循环拉起标记（WP-18）
    const body = JSON.stringify({ ...payload, ppid: process.ppid, entry: process.env.CLAUDE_CODE_ENTRYPOINT || '', loopRun: loopRunOf() })
    const req = request(
      {
        host: '127.0.0.1',
        port: bridge.port,
        path: '/event',
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }
      },
      (res) => {
        // 显式按 UTF-8 流解码：分片边界可能落在多字节字符中间
        res.setEncoding('utf8')
        let out = ''
        res.on('data', (c) => (out += c))
        res.on('end', () => {
          try {
            resolve(JSON.parse(out))
          } catch {
            resolve({})
          }
        })
      }
    )
    req.on('error', reject)
    // 只有 PermissionRequest 可以长等；活动上报必须快速 fail-open。
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')))
    req.write(body)
    req.end()
  })

async function main() {
  const backend = process.argv[2] || 'claude-code'
  const eventName = process.argv[3] || 'PreToolUse'

  let bridge
  try {
    bridge = JSON.parse(readFileSync(BRIDGE_FILE, 'utf8'))
  } catch {
    process.exit(0) // 岛未运行 → fail-open
  }

  const raw = await readStdin()
  let input = {}
  try {
    input = raw ? JSON.parse(raw) : {}
  } catch {
    input = {}
  }

  const cwd = input.cwd || process.cwd()
  const sessionId = input.session_id || ''
  trace(`${eventName} tool=${input.tool_name || '-'} sess=${String(sessionId).slice(0, 8)}`)

  // 工具名 → 人类可读的活动描述
  const activityDetail = (tool) => {
    if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) return '正在编辑文件…'
    if (/^Read$/.test(tool)) return '正在读取文件…'
    if (/^(Grep|Glob|LS)$/.test(tool)) return '正在检索代码…'
    if (/^(WebFetch|WebSearch)$/.test(tool)) return '正在联网查询…'
    if (/Task|Agent/.test(tool)) return '正在派生子任务…'
    if (/Bash/.test(tool)) return '正在运行命令…'
    return `正在使用 ${tool}…`
  }

  // 验证命令的起跑/收尾标记：Claude Code 的 PostToolUse 不回传退出码，但耗时可以自己量
  const hashCmd = (text) => {
    let h = 5381
    for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0
    return h.toString(36)
  }
  const startFile = (cmd) => join(TOOL_START_DIR, `${String(sessionId).replace(/[^\w-]/g, '')}-${hashCmd(cmd)}.json`)
  const stampToolStart = (cmd) => {
    try {
      mkdirSync(TOOL_START_DIR, { recursive: true })
      pruneToolStarts()
      writeFileSync(startFile(cmd), JSON.stringify({ ts: Date.now() }))
    } catch { /* 量不到耗时不影响主流程 */ }
  }
  const takeToolStart = (cmd) => {
    try {
      const f = startFile(cmd)
      if (!existsSync(f)) return 0
      const ts = Number(JSON.parse(readFileSync(f, 'utf8')).ts) || 0
      unlinkSync(f)
      return ts
    } catch {
      return 0
    }
  }

  // 工具 → 审批卡展示的 { command(展示在等宽框), detail(一句说明) }
  const describeTool = (tool, input) => {
    const ti = input.tool_input || {}
    if (tool === 'Bash') { const c = ti.command || ti.cmd || ''; return { command: c, detail: `请求执行命令：${c}` } }
    if (/^(Edit|MultiEdit|Write|NotebookEdit)$/.test(tool)) { const f = ti.file_path || ti.path || ''; return { command: `${tool}  ${f}`, detail: `请求修改文件：${f || '(未知)'}` } }
    if (tool === 'WebFetch') { const u = ti.url || ''; return { command: u, detail: `请求联网抓取：${u}` } }
    if (tool === 'WebSearch') { const q = ti.query || ''; return { command: q, detail: `请求联网搜索：${q}` } }
    if (tool.startsWith('mcp__')) {
      const parts = tool.split('__'); const name = parts.slice(1).join(' · ')
      const arg = ti.path || ti.url || ti.query || ti.command || ''
      return { command: `${tool}${arg ? '  ' + arg : ''}`, detail: `请求使用 MCP 工具：${name}` }
    }
    // 兜底：展示参数 JSON（截断），保证审批卡永远有具体内容可看
    let args = ''
    try { args = JSON.stringify(ti).slice(0, 260) } catch { /* */ }
    return { command: `${tool}${args && args !== '{}' ? '  ' + args : ''}`, detail: `请求使用工具：${tool}` }
  }

  // ===== PreToolUse：只上报活动，不接管权限 =====
  // PreToolUse 在每次工具调用前都会触发，即使 Claude Code 本来会直接放行。
  // 在这里阻塞会把正常自动化变成"每个工具都等审批"，所以决策只能放在
  // PermissionRequest（只有 Claude Code 真要弹权限时才触发）。
  if (eventName === 'PreToolUse') {
    const tool = input.tool_name || ''
    // Claude 向你提问（AskUserQuestion）：只把问题原文推到岛上。
    // 这是交互工具，不是权限请求；答案仍由 Claude Code 自己的提问 UI 收集。
    if (tool === 'AskUserQuestion') {
      const qs = (input.tool_input && input.tool_input.questions) || []
      const text = Array.isArray(qs)
        ? qs.map((q) => {
            const opts = Array.isArray(q.options) ? q.options.map((o) => (o && o.label) || o).filter(Boolean).join(' / ') : ''
            return `${q.question || ''}${opts ? `（${opts}）` : ''}`
          }).filter(Boolean).join('\n')
        : ''
      await Promise.all([
        report(bridge, { backend, kind: 'notification', sessionId, cwd, detail: text ? `Claude 提问：${text}` : 'Claude 向你提问，等待你的回复…' }),
        ensureTermInfo(bridge, backend, sessionId, cwd)
      ])
      process.exit(0)
    }
    // 验证/构建命令先记起跑时刻，PostToolUse 回来时才能给出真实耗时
    const cmd = tool === 'Bash' ? String((input.tool_input || {}).command || (input.tool_input || {}).cmd || '') : ''
    // 所有 Bash 命令都记起跑时刻：是不是"验证命令"由主进程按统一规则判定
    if (cmd) stampToolStart(cmd)
    await report(bridge, { backend, kind: 'activity', sessionId, cwd, tool, detail: activityDetail(tool) })
    process.exit(0)
  }

  // ===== PermissionRequest：仅接管 Claude Code 真正准备弹权限提示的请求 =====
  // 输出协议来自 Claude Code hooks 文档：decision.behavior=allow/deny。
  // ExitPlanMode 必须回传 updatedInput，否则 Claude Code 不认为该交互工具已被批准。
  if (eventName === 'PermissionRequest') {
    const tool = input.tool_name || ''
    // AskUserQuestion 的答案必须在 Claude Code 原生提问 UI 中收集；这里不抢答。
    if (tool === 'AskUserQuestion') process.exit(0)
    const isPlan = tool === 'ExitPlanMode' || tool === 'exit_plan_mode'
    const plan = isPlan ? (input.tool_input && (input.tool_input.plan || input.tool_input.markdown)) || '' : ''
    const { command, detail } = describeTool(tool, input)
    let reply
    try {
      ;[reply] = await Promise.all([
        postEvent(bridge, {
          token: bridge.token, backend, kind: 'permission', sessionId, cwd, tool,
          command: isPlan ? plan : command,
          detail: isPlan ? '📋 待你审阅的实施计划' : detail,
          isPlan
        }),
        ensureTermInfo(bridge, backend, sessionId, cwd)
      ])
    } catch {
      process.exit(0) // 桥不可达 → fail-open，交回 CLI 自身提示
    }
    const decision = reply && reply.decision ? reply.decision : 'ask'
    const userReason = reply && reply.reason ? String(reply.reason) : ''
    if (decision === 'allow') {
      const permission = { behavior: 'allow', ...(isPlan ? { updatedInput: input.tool_input || {} } : {}) }
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: permission } }))
    } else if (decision === 'deny') {
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PermissionRequest',
          decision: { behavior: 'deny', message: userReason || (isPlan ? 'Agentic-Island: 继续规划' : 'Agentic-Island: 用户已拒绝') }
        }
      }))
    }
    process.exit(0)
  }

  // ===== Notification：按类型区分 =====
  if (eventName === 'Notification') {
    const nt = input.notification_type || ''
    // 权限类由 PermissionRequest 处理、登录成功无需打扰 —— 都跳过，避免和审批重复或误报"等待"
    if (nt === 'permission_prompt' || nt === 'auth_success') process.exit(0)
    // idle_prompt / elicitation_dialog 等 = 真的在等你输入/反问你
    await Promise.all([
      report(bridge, { backend, kind: 'notification', sessionId, cwd, detail: input.message ? String(input.message) : '等待你的回复…' }),
      ensureTermInfo(bridge, backend, sessionId, cwd)
    ])
    process.exit(0)
  }

  // ===== 其余生命周期事件：非阻塞实时上报 =====
  let kind = 'notification'
  let detail = input.message ? String(input.message) : '等待你的回复…'
  let withTermInfo = false
  let check
  if (eventName === 'SessionStart') { kind = 'session'; detail = '会话已开始，待命中…'; withTermInfo = true }
  else if (eventName === 'UserPromptSubmit') { kind = 'prompt'; detail = '对话中 · 正在处理你的消息…' }
  else if (eventName === 'Stop') {
    // 每轮结束 = Claude 在等你回复 → 立即弹岛提醒（不等 CC 自身迟到的 idle 通知），并附上最后一条回复。
    // 通知预览与验收留档共用同一份提取结果——预览可以短，留档不能截（曾把 500 字预览当全文存进验收台）。
    const last = lastAssistantText(input.transcript_path)
    kind = 'notification'
    detail = last ? `本轮完成 · 等待你的回复\n\n${last.slice(0, 500)}` : '本轮完成 · 等待你的回复…'
    withTermInfo = true
    // 标记轮次结束：岛端据此采集 git 变更小结；顺带携带模型/上下文占用（岛卡片展示）
    const usage = lastUsage(input.transcript_path) || {}
    const jobs2 = [report(bridge, { backend, kind, sessionId, cwd, detail, turnEnd: true, model: usage.model, contextTokens: usage.contextTokens, lastReply: last ? last.slice(0, 30000) : undefined }), ensureTermInfo(bridge, backend, sessionId, cwd)]
    await Promise.all(jobs2)
    process.exit(0)
  }
  else if (eventName === 'SubagentStop') { kind = 'activity'; detail = '子任务完成…' }
  else if (eventName === 'SessionEnd') { kind = 'end'; detail = '会话已结束' }
  else if (eventName === 'PostToolUse') {
    kind = 'activity'
    detail = activityDetail(input.tool_name || '')
    const tool = input.tool_name || ''
    const ti = input.tool_input || {}
    const cmd = tool === 'Bash' ? String(ti.command || ti.cmd || '') : ''
    if (cmd) {
      // Claude Code 的 tool_response 只有 stdout/stderr/interrupted/isImage —— 没有退出码，
      // 所以这里只填能拿到的字段；缺退出码就不编一个。
      const resp = input.tool_response || {}
      const started = takeToolStart(cmd)
      const interrupted = resp.interrupted === true || resp.is_error === true
      const errText = String(resp.stderr || '')
      const outText = String(resp.stdout || '')
      check = {
        command: cmd.slice(0, 400),
        at: Date.now(),
        ms: started ? Math.max(0, Date.now() - started) : undefined,
        ok: interrupted ? false : undefined,
        outputTail: interrupted ? (errText || outText || '用户中断').slice(-400) : undefined
      }
    }
  }

  const jobs = [report(bridge, { backend, kind, sessionId, cwd, detail, check })]
  if (withTermInfo) jobs.push(ensureTermInfo(bridge, backend, sessionId, cwd))
  await Promise.all(jobs)
  process.exit(0)
}

// 非阻塞上报（失败静默）
async function report(bridge, payload) {
  try {
    await postEvent(bridge, { token: bridge.token, ...payload }, 2000)
  } catch {
    /* fail-open */
  }
}

/* ================= 终端窗口句柄（跳转用） =================
 * 关键教训：hook 的父进程常是 cmd.exe 中转，hook 一结束就死 → 之前存 ppid 事后反查必失败。
 * 正确做法：hook 存活期间（进程链都活着）沿父链解析终端窗口 HWND，缓存 + 补报给岛。
 * HWND 在终端窗口存续期间一直有效，与进程无关。 */

const resolveHwnd = (pid) =>
  new Promise((resolve) => {
    const ps = `
$ErrorActionPreference='SilentlyContinue'
$terminals = @('WindowsTerminal','pwsh','powershell','cmd','conhost','wt','ConEmu64','ConEmu','alacritty','Hyper','wezterm-gui','wezterm','Code','Claude','ChatGPT','Codex')
$cur = ${pid}
for ($i=0; $i -lt 12; $i++) {
  $p = Get-CimInstance Win32_Process -Filter "ProcessId=$cur"
  if (-not $p) { break }
  $name = $p.Name -replace '\\.exe$',''
  if ($terminals -contains $name) {
    $proc = Get-Process -Id $cur
    if ($proc -and $proc.MainWindowHandle -ne 0) { [int64]$proc.MainWindowHandle; break }
  }
  if (-not $p.ParentProcessId) { break }
  $cur = [int]$p.ParentProcessId
}`
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 5000 }, (_err, stdout) => {
      const out = (stdout || '').toString().trim()
      resolve(/^\d+$/.test(out) ? out : '')
    })
  })

// 解析并补报终端句柄：按会话缓存（10 分钟），岛重启（token 变化）后自动重报一次
async function ensureTermInfo(bridge, backend, sessionId, cwd) {
  try {
    const sid = String(sessionId || process.ppid).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'x'
    const cacheFile = join(homedir(), '.agentic-island', `tc-${sid}.json`)
    const tok = String(bridge.token).slice(0, 8)
    let cached = null
    try { cached = JSON.parse(readFileSync(cacheFile, 'utf8')) } catch { /* */ }

    if (cached && Date.now() - cached.ts < 600000) {
      if (cached.tok === tok) return // 本轮岛已知晓，无需重报
      if (cached.hwnd) {
        await postEvent(bridge, { token: bridge.token, backend, kind: 'terminfo', sessionId, cwd, termHwnd: cached.hwnd }, 2000)
      }
      try { writeFileSync(cacheFile, JSON.stringify({ ...cached, tok })) } catch { /* */ }
      return
    }

    const hwnd = await resolveHwnd(process.ppid)
    try { writeFileSync(cacheFile, JSON.stringify({ hwnd, ts: Date.now(), tok })) } catch { /* */ }
    if (hwnd) {
      await postEvent(bridge, { token: bridge.token, backend, kind: 'terminfo', sessionId, cwd, termHwnd: hwnd }, 2000)
    }
  } catch {
    /* fail-open */
  }
}

/* ============ 从会话 transcript 尾部提取 Claude 最后一条回复 ============ */
function lastAssistantText(transcriptPath) {
  try {
    if (!transcriptPath) return ''
    const size = statSync(transcriptPath).size
    // 单条长回复（中文 3 字节/字）可能超过 128KB：读尾部 1MB，避免最后一行被切断后回退到上一条消息
    const want = Math.min(size, 1048576)
    const fd = openSync(transcriptPath, 'r')
    const buf = Buffer.alloc(want)
    readSync(fd, buf, 0, want, size - want)
    closeSync(fd)
    const lines = buf.toString('utf8').split('\n').filter((l) => l.trim())
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const j = JSON.parse(lines[i])
        if (j.type === 'assistant' && j.message && Array.isArray(j.message.content)) {
          const text = j.message.content.filter((c) => c && c.type === 'text').map((c) => c.text).join('\n').trim()
          // 返回全文：调用方自己决定预览长度；验收留档需要完整内容
          if (text) return text
        }
      } catch { /* 跳过不完整行 */ }
    }
    return ''
  } catch {
    return ''
  }
}

/* ============ 从 transcript 尾部提取模型与上下文占用（Stop 时给岛卡片） ============ */
// 上下文占用 = 最近一次 API 调用的 input + cache_read + cache_creation（反映整个会话的真实上下文压力）
function lastUsage(transcriptPath) {
  try {
    if (!transcriptPath) return null
    const size = statSync(transcriptPath).size
    const want = Math.min(size, 131072)
    const fd = openSync(transcriptPath, 'r')
    const buf = Buffer.alloc(want)
    readSync(fd, buf, 0, want, size - want)
    closeSync(fd)
    const lines = buf.toString('utf8').split('\n').filter((l) => l.trim())
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const j = JSON.parse(lines[i])
        const msg = j && j.type === 'assistant' && j.message
        if (msg && msg.usage) {
          const u = msg.usage
          const contextTokens = (Number(u.input_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0)
          return {
            model: typeof msg.model === 'string' ? msg.model.slice(0, 60) : undefined,
            contextTokens: contextTokens > 0 ? contextTokens : undefined
          }
        }
      } catch { /* 跳过不完整行 */ }
    }
    return null
  } catch {
    return null
  }
}

main().catch(() => process.exit(0))
