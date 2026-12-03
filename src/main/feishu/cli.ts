// 飞书远程审批 · lark-cli 运行器（固定参数，shell:false）。
// 认证由 lark-cli 自身持有；这里只负责调用固定的 CLI 命令并解析输出。
// raw-node 可直载：只 import node 内置；执行器可注入（测试不启动真实 CLI）。

import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { FeishuApprovalConfig } from '../../shared/protocol'
// raw-node 直载要求显式 .ts 扩展名
import { feishuRecipientArgs } from './config.ts'

export interface ExecResult { code: number; stdout: string; stderr: string }
export type ExecImpl = (cmd: string, args: string[], opts: { timeout: number; maxBuffer: number; env?: NodeJS.ProcessEnv }) => Promise<ExecResult>

export interface ChildHandle {
  stdin: NodeJS.WritableStream | null
  stdout: NodeJS.ReadableStream | null
  stderr: NodeJS.ReadableStream | null
  on(event: 'exit', cb: (code: number | null) => void): void
  on(event: 'close', cb: (code: number | null) => void): void
  on(event: 'error', cb: (err: Error) => void): void
  kill(): void
}
export type SpawnImpl = (cmd: string, args: string[], opts: { windowsHide: boolean; env?: NodeJS.ProcessEnv }) => ChildHandle

export interface FeishuWhoami {
  appId: string | null
  userOpenId: string | null
  userName: string | null
  botReady: boolean
  identity: string | null
}

export interface FeishuSendResult {
  ok: boolean
  messageId: string | null
  raw: string
  error?: string
}

const defaultExec: ExecImpl = (cmd, args, opts) => new Promise((resolve) => {
  execFile(cmd, args, { ...opts, windowsHide: true }, (err, stdout, stderr) => {
    const rawCode = (err as NodeJS.ErrnoException | null)?.code
    const code = typeof rawCode === 'number' ? rawCode : err ? 1 : 0
    resolve({ code, stdout: String(stdout || ''), stderr: String(stderr || '') })
  })
})

const defaultSpawn: SpawnImpl = (cmd, args, opts) => spawn(cmd, args, { ...opts, stdio: ['pipe', 'pipe', 'pipe'] }) as unknown as ChildHandle

/** 找到 lark-cli 入口：优先原生二进制（无 node 包装进程，停止时能直接杀）；退回 run.js + node。 */
export function resolveLarkCliJs(): string | null {
  const explicit = process.env.LARK_CLI_JS
  if (explicit && existsSync(explicit)) return explicit
  const roots = [
    process.env.APPDATA ? join(process.env.APPDATA, 'npm', 'node_modules', '@larksuite', 'cli') : '',
    process.env.HOME ? join(process.env.HOME, '.npm-global', 'lib', 'node_modules', '@larksuite', 'cli') : '',
    '/usr/local/lib/node_modules/@larksuite/cli',
    '/usr/lib/node_modules/@larksuite/cli'
  ].filter(Boolean)
  const binName = process.platform === 'win32' ? 'lark-cli.exe' : 'lark-cli'
  for (const root of roots) {
    const bin = join(root, 'bin', binName)
    if (existsSync(bin)) return bin
  }
  for (const root of roots) {
    const js = join(root, 'scripts', 'run.js')
    if (existsSync(js)) return js
  }
  return null
}

const deepFind = (value: unknown, key: string): string | null => {
  if (!value || typeof value !== 'object') return null
  if (Array.isArray(value)) {
    for (const v of value) { const hit = deepFind(v, key); if (hit) return hit }
    return null
  }
  const o = value as Record<string, unknown>
  if (typeof o[key] === 'string' && o[key]) return o[key] as string
  for (const v of Object.values(o)) { const hit = deepFind(v, key); if (hit) return hit }
  return null
}

/** lark-cli 存在“退出码 0 但 JSON 报错”的形态；发送成功必须以信封为准。 */
const envelopeError = (stdout: string): string | null => {
  try {
    const o = JSON.parse(stdout) as Record<string, unknown>
    if (o && typeof o === 'object') {
      if (o.ok === false) return String(o.error ?? o.message ?? 'lark-cli 返回 ok=false').slice(0, 600)
      if (o.error) return String(typeof o.error === 'object' ? JSON.stringify(o.error) : o.error).slice(0, 600)
    }
  } catch { /* 成功输出不一定是 JSON */ }
  return null
}

export class FeishuCli {
  private nodePath: string
  private scriptPath: string | null
  private explicitScriptPath: string | null | undefined
  private execImpl: ExecImpl
  private spawnImpl: SpawnImpl
  private timeoutMs: number
  /** 审计实例会把 USERPROFILE/HOME 指向沙箱；lark-cli 的认证仍在真实 home。
   *  LARK_CLI_HOME 只影响 lark-cli 子进程，不影响岛自身的数据目录。 */
  private childEnv: NodeJS.ProcessEnv | undefined

  constructor(opts: { nodePath?: string; scriptPath?: string | null; execImpl?: ExecImpl; spawnImpl?: SpawnImpl; timeoutMs?: number } = {}) {
    this.nodePath = opts.nodePath || process.execPath
    this.explicitScriptPath = opts.scriptPath
    this.scriptPath = opts.scriptPath === undefined ? resolveLarkCliJs() : opts.scriptPath
    this.execImpl = opts.execImpl || defaultExec
    this.spawnImpl = opts.spawnImpl || defaultSpawn
    this.timeoutMs = opts.timeoutMs ?? 20000
    // Electron 主进程的 execPath 是 electron.exe：子进程必须带 ELECTRON_RUN_AS_NODE=1 才会按 node 跑脚本。
    // 审计实例会把 USERPROFILE/HOME 指向沙箱；lark-cli 的认证仍在真实 home（LARK_CLI_HOME 只影响子进程）。
    const env = { ...process.env }
    if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1'
    const home = process.env.LARK_CLI_HOME
    if (home) { env.USERPROFILE = home; env.HOME = home }
    this.childEnv = env
  }

  get available(): boolean { return !!this.scriptPath }

  /** npm 全局安装在应用启动后才发生：允许重新解析入口，不必重启岛。 */
  refresh(): void {
    if (this.explicitScriptPath === undefined) this.scriptPath = resolveLarkCliJs()
  }

  private run(args: string[]): Promise<ExecResult> {
    if (!this.scriptPath) return Promise.resolve({ code: 127, stdout: '', stderr: '未找到 lark-cli（npm i -g @larksuite/cli）' })
    const viaNode = this.scriptPath.endsWith('.js')
    return this.execImpl(
      viaNode ? this.nodePath : this.scriptPath,
      viaNode ? [this.scriptPath, ...args] : args,
      { timeout: this.timeoutMs, maxBuffer: 8 * 1024 * 1024, ...(this.childEnv ? { env: this.childEnv } : {}) }
    )
  }

  async version(): Promise<string | null> {
    const r = await this.run(['--version'])
    if (r.code !== 0) return null
    const m = r.stdout.match(/lark-cli\s+version\s+([^\s]+)/i)
    return m ? m[1] : r.stdout.trim().split(/\r?\n/)[0] || null
  }

  async whoami(): Promise<FeishuWhoami | null> {
    const r = await this.run(['whoami', '--json'])
    if (r.code !== 0) return null
    try {
      const o = JSON.parse(r.stdout) as Record<string, unknown>
      const bot = o.botReady ?? (o.identities as Record<string, unknown> | undefined)?.bot
      return {
        appId: typeof o.appId === 'string' ? o.appId : null,
        userOpenId: typeof (o.onBehalfOf as Record<string, unknown> | undefined)?.openId === 'string'
          ? (o.onBehalfOf as Record<string, string>).openId : null,
        userName: typeof (o.onBehalfOf as Record<string, unknown> | undefined)?.userName === 'string'
          ? (o.onBehalfOf as Record<string, string>).userName : null,
        botReady: bot === true || (!!bot && typeof bot === 'object' && (bot as Record<string, unknown>).status === 'ready'),
        identity: typeof o.identity === 'string' ? o.identity : null
      }
    } catch { return null }
  }

  /** auth status 的 identities.bot.status 是 bot 可用性的权威来源（whoami 在部分版本不列 bot）。 */
  async authStatus(): Promise<FeishuWhoami | null> {
    const r = await this.run(['auth', 'status'])
    if (r.code !== 0) return null
    try {
      const o = JSON.parse(r.stdout) as Record<string, unknown>
      const identities = o.identities && typeof o.identities === 'object' ? o.identities as Record<string, unknown> : {}
      const bot = identities.bot as Record<string, unknown> | undefined
      const user = identities.user as Record<string, unknown> | undefined
      return {
        appId: typeof o.appId === 'string' ? o.appId : null,
        userOpenId: typeof user?.openId === 'string' ? user.openId : null,
        userName: typeof user?.userName === 'string' ? user.userName : null,
        botReady: !!bot && (bot.status === 'ready' || bot.available === true),
        identity: typeof o.identity === 'string' ? o.identity : null
      }
    } catch { return null }
  }

  private sendArgs(cfg: FeishuApprovalConfig, recipient: { kind: 'user' | 'chat'; id: string }, contentFlag: '--content' | '--text', content: string, dryRun: boolean, idempotencyKey?: string): string[] {
    const effective = recipient.id ? recipient : { kind: cfg.recipientKind, id: cfg.recipientKind === 'user' ? 'ou_test' : 'oc_test' }
    const args = ['im', '+messages-send', '--as', cfg.identity, ...feishuRecipientArgs({ ...cfg, recipientKind: effective.kind, recipientId: effective.id })]
    if (contentFlag === '--content') args.push('--msg-type', 'interactive')
    args.push(contentFlag, content)
    if (idempotencyKey) args.push('--idempotency-key', idempotencyKey.slice(0, 50))
    if (dryRun) args.push('--dry-run')
    return args
  }

  async sendCard(cfg: FeishuApprovalConfig, card: Record<string, unknown>, opts: { dryRun?: boolean; idempotencyKey?: string } = {}): Promise<FeishuSendResult> {
    const r = await this.run(this.sendArgs(cfg, { kind: cfg.recipientKind, id: cfg.recipientId }, '--content', JSON.stringify(card), opts.dryRun === true, opts.idempotencyKey))
    if (r.code !== 0) return { ok: false, messageId: null, raw: r.stdout || r.stderr, error: (r.stderr || r.stdout || `lark-cli 退出码 ${r.code}`).trim().slice(0, 600) }
    const envErr = envelopeError(r.stdout)
    if (envErr) return { ok: false, messageId: null, raw: r.stdout, error: envErr }
    let messageId: string | null = null
    try { messageId = deepFind(JSON.parse(r.stdout), 'message_id') } catch { /* 输出可能不是 JSON */ }
    return { ok: true, messageId, raw: r.stdout.slice(0, 4000) }
  }

  async sendText(cfg: FeishuApprovalConfig, text: string, opts: { dryRun?: boolean; idempotencyKey?: string } = {}): Promise<FeishuSendResult> {
    const r = await this.run(this.sendArgs(cfg, { kind: cfg.recipientKind, id: cfg.recipientId }, '--text', text.slice(0, 2000), opts.dryRun === true, opts.idempotencyKey))
    if (r.code !== 0) return { ok: false, messageId: null, raw: r.stdout || r.stderr, error: (r.stderr || r.stdout || `lark-cli 退出码 ${r.code}`).trim().slice(0, 600) }
    const envErr = envelopeError(r.stdout)
    if (envErr) return { ok: false, messageId: null, raw: r.stdout, error: envErr }
    let messageId: string | null = null
    try { messageId = deepFind(JSON.parse(r.stdout), 'message_id') } catch { /* 输出可能不是 JSON */ }
    return { ok: true, messageId, raw: r.stdout.slice(0, 4000) }
  }

  /** 更新已发送的交互卡片（去掉按钮/改状态）；用于"本机已处理，飞书不用再批"。 */
  async patchCard(cfg: FeishuApprovalConfig, messageId: string, card: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> {
    if (!messageId) return { ok: false, error: '缺少 messageId' }
    const data = JSON.stringify({ content: JSON.stringify(card) })
    const r = await this.run(['im', 'messages', 'patch', '--as', cfg.identity, '--message-id', messageId, '--data', data])
    if (r.code !== 0) return { ok: false, error: (r.stderr || r.stdout || `lark-cli 退出码 ${r.code}`).trim().slice(0, 600) }
    const envErr = envelopeError(r.stdout)
    return envErr ? { ok: false, error: envErr } : { ok: true }
  }

  /** 预检卡片动作通道：读取开放平台是否已订阅 card.action.trigger（不建立长连接）。 */
  async consumePrecheck(): Promise<{ ok: boolean; detail?: string; hint?: string } | null> {
    const r = await this.run(['event', 'consume', 'card.action.trigger', '--as', 'bot', '--dry-run'])
    if (r.code !== 0) return null
    try {
      const o = JSON.parse(r.stdout) as Record<string, unknown>
      const data = (o.data || {}) as Record<string, unknown>
      const decision = (data.decision || {}) as Record<string, unknown>
      if (!decision.status || decision.status === 'ok') return { ok: true }
      const pre = Array.isArray(decision.preconditions) ? decision.preconditions as Record<string, unknown>[] : []
      const blocked = pre.filter((p) => p.status && p.status !== 'ok')
      const consoleBlocked = blocked.find((p) => p.name === 'console_event_published') || blocked[0]
      return {
        ok: false,
        detail: String(consoleBlocked?.detail || decision.status || '卡片回调未就绪').slice(0, 400),
        hint: typeof consoleBlocked?.hint === 'string' ? consoleBlocked.hint : undefined
      }
    } catch { return null }
  }

  /** 订阅卡片动作；返回句柄用于 stop。stderr 仅作为诊断，不当作审批结果。
   *  审计实例可设 AIISLAND_FEISHU_NO_CONSUME=1：只验证配置/发送预览，不抢真实 bot 的长连接。 */
  consumeActions(onEvent: (event: unknown) => void, onDiag?: (line: string) => void): ChildHandle | null {
    if (!this.scriptPath || process.env.AIISLAND_FEISHU_NO_CONSUME === '1') return null
    const viaNode = this.scriptPath.endsWith('.js')
    const child = this.spawnImpl(
      viaNode ? this.nodePath : this.scriptPath,
      viaNode ? [this.scriptPath, 'event', 'consume', 'card.action.trigger', '--as', 'bot'] : ['event', 'consume', 'card.action.trigger', '--as', 'bot'],
      { windowsHide: true, ...(this.childEnv ? { env: this.childEnv } : {}) }
    )
    let buf = ''
    child.stdout?.on('data', (d: Buffer | string) => {
      buf += String(d)
      let idx = buf.indexOf('\n')
      while (idx >= 0) {
        const line = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        if (line) {
          try { onEvent(JSON.parse(line)) } catch { onDiag?.(`无法解析事件行：${line.slice(0, 120)}`) }
        }
        idx = buf.indexOf('\n')
      }
    })
    child.stderr?.on('data', (d: Buffer | string) => onDiag?.(String(d).trim().slice(0, 300)))
    return child
  }
}
