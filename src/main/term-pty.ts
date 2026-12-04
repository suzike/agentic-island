// 真 PTY 终端（@lydell/node-pty，N-API 预编译免 rebuild）：每个标签页一个真实的
// ConPTY PowerShell —— 与本地 Windows 终端完全同源：TUI（vim/top）、交互式 CLI
// （Claude Code / Codex）、颜色、光标控制全部原生支持。

import { homedir } from 'os'
import { existsSync } from 'fs'
import { join } from 'path'
import { spawnSync } from 'child_process'
import type { TerminalShellProfile } from '../shared/protocol'

// 类型最小声明（避免给原生包再引类型依赖）
interface IPty {
  onData: (cb: (data: string) => void) => void
  onExit: (cb: (e: { exitCode: number }) => void) => void
  write: (data: string) => void
  resize: (cols: number, rows: number) => void
  kill: () => void
}
interface PtyModule {
  spawn: (file: string, args: string[], opts: Record<string, unknown>) => IPty
}

let ptyMod: PtyModule | null | undefined
function loadPty(): PtyModule | null {
  if (ptyMod !== undefined) return ptyMod
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    ptyMod = require('@lydell/node-pty') as PtyModule
  } catch {
    ptyMod = null // 原生模块加载失败 → 上层如实提示
  }
  return ptyMod
}

const sessions = new Map<string, IPty>()
const sessionSizes = new Map<string, { cols: number; rows: number }>()
// 会话元数据：会话退出后保留，ptyInput 的"输入任意内容自动重启"据此还原 profile/cwd/env/尺寸，
// 而不是静默退回默认 powershell + 主目录 + 100x28
interface PtyMeta { cwd?: string; profile: TerminalShellProfile; environment?: Record<string, string> }
const sessionMeta = new Map<string, PtyMeta>()
let sink: ((id: string, data: string) => void) | null = null
// R7 断连韧性：自动重启失败时通知渲染层（显示「PTY 已断开 · 点击重连」指引，而不是静默无反应）
let lostSink: ((id: string) => void) | null = null
// R7 审计开口：隔离探针模拟「PTY spawn 必失败」验证断连韧性 UI（setPtySpawnFailHook 内有审计实例门槛）
let spawnFailHook = false

export const POWERSHELL_BOOTSTRAP = '[Console]::InputEncoding=[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new();$OutputEncoding=[Console]::OutputEncoding;$global:__AIIslandPrompt=(Get-Item Function:\\prompt).ScriptBlock;function global:prompt{$__ok=$?;$__native=$global:LASTEXITCODE;$__code=if($__ok){0}elseif($__native -is [int] -and $__native -ne 0){$__native}else{1};[Console]::Write(([char]27)+"]633;D;$__code"+([char]7));&$global:__AIIslandPrompt}'

// R7 ConPTY resize 边界：下限 2（xterm.fit 的最小值；此前钳 20 会让 10 列极窄 fit 时 UI=10、PTY=20
// 不一致），上限 1000（防 IPC 异常值冲击 ConPTY；正常 fit 的列数远达不到）
export function normalizedSize(cols: number, rows: number): { cols: number; rows: number } {
  return {
    cols: Math.min(1000, Math.max(2, Number.isFinite(cols) ? Math.round(cols) : 100)),
    rows: Math.min(1000, Math.max(2, Number.isFinite(rows) ? Math.round(rows) : 28))
  }
}

export function setPtySink(cb: (id: string, data: string) => void): void {
  sink = cb
}

export function setPtyLostSink(cb: (id: string) => void): void {
  lostSink = cb
}

/** R7 审计开口：开启后 ptyEnsure 恒失败（模拟原生模块缺失/Shell 不存在），仅审计实例可开 */
export function setPtySpawnFailHook(on: boolean): void {
  spawnFailHook = on && !!process.env.AIISLAND_ALLOW_AUDIT_INSTANCE
}

function shellCommand(profile: TerminalShellProfile): { file: string; args: string[] } {
  if (profile === 'pwsh') return { file: 'pwsh.exe', args: ['-NoLogo', '-NoExit', '-Command', POWERSHELL_BOOTSTRAP] }
  if (profile === 'cmd') return { file: 'cmd.exe', args: ['/Q'] }
  if (profile === 'wsl') return { file: 'wsl.exe', args: [] }
  return { file: 'powershell.exe', args: ['-NoLogo', '-NoExit', '-Command', POWERSHELL_BOOTSTRAP] }
}

// R5 会话环境变量：PATH 类系统变量按「追加」语义合并（原值;新值），绝不覆盖系统路径——
// 与渲染层 logic/terminal.ts 的 TERMINAL_PATHLIKE_ENV_KEYS 同表（主进程不得 import 渲染层源码）。
const PATHLIKE_ENV_KEYS = new Set(['PATH', 'PATHEXT', 'PSMODULEPATH', 'LD_LIBRARY_PATH', 'PYTHONPATH', 'NODE_PATH', 'CLASSPATH'])

/** 用户环境合并进进程环境：普通键覆盖；PATH 类键追加（Windows 分号分隔，去重不重复追加） */
export function mergeTerminalEnv(base: Record<string, string | undefined>, extra?: Record<string, string>): Record<string, string> {
  const merged: Record<string, string> = {}
  for (const [key, value] of Object.entries(base)) if (typeof value === 'string') merged[key] = value
  if (!extra) return merged
  for (const [key, value] of Object.entries(extra)) {
    const upper = key.toUpperCase()
    // Windows 环境键大小写不敏感：用户写 Path 时也要与已有 PATH 合并，不能另开一个键覆盖
    const existingKey = Object.keys(merged).find((k) => k.toUpperCase() === upper)
    const existing = existingKey ? merged[existingKey] : undefined
    if (PATHLIKE_ENV_KEYS.has(upper) && existingKey && typeof existing === 'string' && existing.length > 0) {
      const parts = existing.split(';')
      const seen = new Set(parts.map((p) => p.toLowerCase()))
      if (!seen.has(value.toLowerCase())) parts.push(value)
      merged[existingKey] = parts.join(';')
    } else {
      merged[key] = value
    }
  }
  return merged
}

/** R5 默认 Profile 探测：PowerShell/CMD 恒可用；pwsh/WSL 按本机文件/PATH 判定（可注入 lookup 便于测试） */
export function detectTerminalShells(lookup: (file: string) => boolean = defaultShellLookup): { powershell: boolean; pwsh: boolean; cmd: boolean; wsl: boolean } {
  const root = process.env.SystemRoot || 'C:\\Windows'
  const system32 = (name: string): string => join(root, 'System32', name)
  return {
    powershell: lookup(join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')),
    pwsh: lookup('pwsh.exe'),
    cmd: lookup(system32('cmd.exe')),
    wsl: lookup(system32('wsl.exe'))
  }
}

function defaultShellLookup(file: string): boolean {
  if (/[\\/]/.test(file)) return existsSync(file)
  // PATH 上的可执行（pwsh.exe）：where.exe 一次查询；失败按不可用如实上报
  try {
    const result = spawnSync('where.exe', [file], { windowsHide: true })
    return result.status === 0 && String(result.stdout || '').trim().length > 0
  } catch {
    return false
  }
}

/** 确保会话存活；返回是否可用（原生模块加载失败时 false） */
export function ptyEnsure(id: string, cols: number, rows: number, cwd?: string, profile: TerminalShellProfile = 'powershell', environment?: Record<string, string>): boolean {
  const mod = loadPty()
  if (!mod) return false
  if (sessions.has(id)) {
    ptyResize(id, cols, rows)
    return true
  }
  if (spawnFailHook) return false // R7 审计开口：模拟「新 spawn 必失败」（断连韧性 UI 验证；存活会话不受影响）
  const size = normalizedSize(cols, rows)
  const shell = shellCommand(profile)
  let p: IPty
  try {
    p = mod.spawn(shell.file, shell.args, {
      name: 'xterm-256color',
      cols: size.cols,
      rows: size.rows,
      cwd: cwd && existsSync(cwd) ? cwd : homedir(),
      // 岛内终端启动的 Agent 属于岛内会话：审批回岛；终端外自己跑的 Agent 不带这个标记
      env: { ...mergeTerminalEnv(process.env as Record<string, string>, environment), TERM: 'xterm-256color', PYTHONUTF8: '1', AGENTIC_ISLAND_MANAGED: '1' },
      useConpty: true
    })
  } catch {
    return false
  }
  sessions.set(id, p)
  sessionSizes.set(id, size)
  sessionMeta.set(id, { cwd, profile, environment })
  p.onData((data) => sink?.(id, data))
  p.onExit(({ exitCode }) => {
    sink?.(id, `\r\n\x1b[90m[会话已退出 code=${exitCode}，输入任意内容自动重启]\x1b[0m\r\n`)
    // 只移除进程句柄：尺寸与元数据保留给自动重启用（真正关标签时 ptyKill 统一清理）
    if (sessions.get(id) === p) sessions.delete(id)
  })
  return true
}

export function ptyInput(id: string, data: string): void {
  if (!sessions.has(id)) {
    const meta = sessionMeta.get(id)
    const size = sessionSizes.get(id)
    ptyEnsure(id, size?.cols ?? 100, size?.rows ?? 28, meta?.cwd, meta?.profile ?? 'powershell', meta?.environment)
    // R7 断连韧性：自动重启失败（模块缺失/Shell 不存在）→ 通知渲染层显示重连指引，绝不静默吞掉输入
    if (!sessions.has(id)) lostSink?.(id)
  }
  sessions.get(id)?.write(data)
}

export function ptyResize(id: string, cols: number, rows: number): void {
  const size = normalizedSize(cols, rows)
  const current = sessionSizes.get(id)
  if (current?.cols === size.cols && current.rows === size.rows) return
  try {
    sessions.get(id)?.resize(size.cols, size.rows)
    if (sessions.has(id)) sessionSizes.set(id, size)
  } catch { /* */ }
}

// R7 僵尸进程语义：ConPTY 关闭（kill）时附着该 console 的进程树随控制台一起终止——shell 及其
// 在同一 console 内派生的子进程（ping/node 等 console 程序）跟随关闭；Start-Process 等**显式脱离
// console 的 GUI/分离进程**不属于本承诺（它们本就不占终端）。UI 侧关闭按钮 tooltip 已标注该语义。
export function ptyKill(id: string): void {
  try { sessions.get(id)?.kill() } catch { /* */ }
  sessions.delete(id)
  sessionSizes.delete(id)
  sessionMeta.delete(id)
}

/**
 * R6 空闲挂起：结束 PTY 进程释放资源，但保留尺寸与元数据——下次 ptyInput 仍按原
 * profile/cwd/env/尺寸自动重启（ptyKill 会连元数据一起删，重连会静默退回默认 shell）。
 * 返回挂起前会话是否存活（供调用方判断；已退出的会话无需挂起）。
 */
export function ptySuspend(id: string): boolean {
  const alive = sessions.has(id)
  try { sessions.get(id)?.kill() } catch { /* */ }
  sessions.delete(id)
  return alive
}

/** R6 基准探针：当前存活的 PTY 会话数（只读，无副作用） */
export function ptyAliveCount(): number {
  return sessions.size
}

/** R6 基准探针：存活 PTY 的会话 id（只读；审计实例诊断挂起/重生路径用） */
export function ptyAliveIds(): string[] {
  return [...sessions.keys()]
}

// ===== R6 输出洪泛合批（前沿直发 + 8ms 尾批合并）=====
// 基准实测（scripts/bench-terminal.mjs 场景 A）：PowerShell 10 万行洪泛把 ConPTY 输出拆成
// ~9.5 万个平均 18 字节的小 chunk，每 chunk 独占一条 IPC。合批只在高频流到达期间生效：
// 窗口未开时首包立即 flush，窗口开着时到达的 chunk 按会话原序拼接，窗口关闭时一次性发出——
// 输出内容与顺序完全不变，只减少消息条数。窗口取 8ms 而非常规 16ms：场景 D 实测 PSReadLine
// 的整行重绘拆成多 chunk（光标序列 + 正文两段），16ms 窗口会把「正文」那一段吃进窗口，
// 输入回显中位数 15→28.8ms；8ms 把附加延迟钳在 ≤8ms，洪泛 IPC 降幅基本不变（−96%）。

export interface PtyCoalescerOptions {
  flush: (id: string, data: string) => void
  batchMs?: number
  /** 可注入定时器（raw-node 测试用假时钟手动触发，不真等 8ms） */
  schedule?: (cb: () => void, ms: number) => unknown
  cancel?: (handle: unknown) => void
}

export function createPtyDataCoalescer(options: PtyCoalescerOptions): { feed: (id: string, data: string) => void; dispose: () => void } {
  const batchMs = options.batchMs ?? 8
  const schedule = options.schedule ?? ((cb, ms) => setTimeout(cb, ms))
  const cancel = options.cancel ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  const pending = new Map<string, string>()
  let windowOpen = false
  let cancelFn: (() => void) | null = null
  const doFlush = (): void => {
    windowOpen = false
    cancelFn = null
    if (pending.size === 0) return
    for (const [id, data] of pending) options.flush(id, data)
    pending.clear()
  }
  return {
    feed(id: string, data: string): void {
      if (!windowOpen) {
        options.flush(id, data) // 前沿直发：空闲期首包不进窗口，回显路径不加延迟
        windowOpen = true // 先占位再排定时器：schedule 若同步触发（假时钟），doFlush 会把 windowOpen 复位
        const handle = schedule(doFlush, batchMs)
        if (windowOpen) cancelFn = () => cancel(handle)
        return
      }
      const existing = pending.get(id)
      pending.set(id, existing !== undefined ? existing + data : data)
    },
    dispose(): void {
      if (cancelFn) { cancelFn(); cancelFn = null }
      windowOpen = false
      doFlush()
    }
  }
}

export function ptyKillAll(): void {
  for (const id of [...sessions.keys()]) ptyKill(id)
}
