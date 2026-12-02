// 通用事件入站口：本机回环 HTTP，任意 JSON 载荷。
// 认证用来源自己的 API 密钥；映射只存在岛侧，归一化后转发到中台 /v1/events。
// 只监听 127.0.0.1；不记录原始载荷（可能含业务数据），只记录映射后的 type/subject 与结果。
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import type { EventFormatMapping } from '../../shared/event-format.ts'
import { eventIdError, formatEventPayload } from '../../shared/event-format.ts'
import { eventInputError } from '../../shared/super-source.ts'

export interface IngressEventRecord {
  at: string
  source: string
  ok: boolean
  mode: 'mapped' | 'direct' | 'rejected'
  type?: string
  subject?: string
  error?: string
  lines?: string[]
  simulated?: boolean
}

export interface IngressRelayResult {
  ok: boolean
  error?: string
  lines?: string[]
  simulated?: boolean
}

export interface IngressDeps {
  validSourceId: (id: string) => boolean
  mapping: (source: string) => EventFormatMapping | undefined
  /** 只比较是否存在、是否匹配；错误信息会回给调用方，不能包含密钥。 */
  verify: (source: string, key: string) => { ok: boolean; error?: string }
  relay: (source: string, type: string, subject: string, eventId?: string) => Promise<IngressRelayResult>
  /** 发现文件（可选）；写端口方便本机脚本读取稳定地址 */
  discoveryFile?: string
  /** 首选端口；占用时回退系统分配（0） */
  port?: number
  logLimit?: number
}

export interface IngressStatus {
  ok: boolean
  running: boolean
  base?: string
  port?: number
  /** 本机脚本可读取端口/地址的发现文件 */
  discoveryFile?: string
  error?: string
}

const BODY_LIMIT = 512 * 1024
const MAX_ERROR = 300
const text = (v: unknown): string => (typeof v === 'string' ? v : '')
const processAlive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

export class SuperIngressServer {
  private readonly d: IngressDeps
  private server: Server | null = null
  private starting: Promise<IngressStatus> | null = null
  private base = ''
  private port = 0
  private error = ''
  private readonly records: IngressEventRecord[] = []

  constructor(deps: IngressDeps) { this.d = deps }

  status(): IngressStatus {
    return this.server
      ? { ok: true, running: true, base: this.base, port: this.port, discoveryFile: this.d.discoveryFile }
      : { ok: !this.error, running: false, discoveryFile: this.d.discoveryFile, error: this.error || undefined }
  }

  recent(source?: string): IngressEventRecord[] {
    const list = source ? this.records.filter((r) => r.source === source) : this.records
    return list.slice(-20).reverse()
  }

  /** 幂等启动；固定端口被占用时回退随机端口，保证调用方总能拿到实际地址。 */
  start(): Promise<IngressStatus> {
    if (this.server) return Promise.resolve(this.status())
    if (this.starting) return this.starting
    this.starting = this.listen(this.d.port ?? 3377, true).finally(() => { this.starting = null })
    return this.starting
  }

  private listen(port: number, retry: boolean): Promise<IngressStatus> {
    return new Promise((resolve) => {
      const server = createServer((req, res) => {
        void this.handle(req, res).catch((err) => {
          console.error('[super-ingress] request failed:', err)
          try { this.reply(res, 500, { ok: false, error: '入站处理失败' }) } catch { /* 响应已发出或连接已断 */ }
        })
      })
      const fail = (err: Error) => {
        const code = (err as NodeJS.ErrnoException).code
        if (retry && port !== 0 && (code === 'EADDRINUSE' || code === 'EACCES')) return resolve(this.listen(0, false))
        this.error = '入站口未能启动'
        resolve(this.status())
      }
      server.once('error', fail)
      server.listen(port, '127.0.0.1', () => {
        server.off('error', fail)
        server.on('error', (err) => console.error('[super-ingress] server error:', err))
        const addr = server.address() as AddressInfo | null
        if (!addr || typeof addr === 'string') { server.close(); this.error = '入站口地址不可用'; return resolve(this.status()) }
        this.server = server
        this.port = addr.port
        this.base = `http://127.0.0.1:${addr.port}`
        this.error = ''
        this.writeDiscovery()
        resolve(this.status())
      })
    })
  }

  stop(): void {
    const server = this.server
    this.server = null
    if (server) {
      server.closeAllConnections()
      server.close()
    }
    this.removeDiscovery()
  }

  private writeDiscovery(): void {
    const file = this.d.discoveryFile
    if (!file) return
    // 不抢别的存活实例的发现文件；崩溃留下的陈旧文件（pid 已死）允许覆盖。
    try {
      const existing = JSON.parse(readFileSync(file, 'utf8')) as { pid?: unknown }
      if (typeof existing.pid === 'number' && existing.pid > 0 && existing.pid !== process.pid && processAlive(existing.pid)) return
    } catch { /* 不存在或损坏，直接重写 */ }
    const temp = `${file}.${randomUUID()}.tmp`
    try {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(temp, JSON.stringify({ pid: process.pid, port: this.port, base: this.base, updatedAt: Date.now() }), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      renameSync(temp, file)
    } catch {
      try { unlinkSync(temp) } catch { /* 尚未创建 */ }
    }
  }

  private removeDiscovery(): void {
    const file = this.d.discoveryFile
    if (!file) return
    try {
      const found = JSON.parse(readFileSync(file, 'utf8')) as { pid?: unknown }
      if (found.pid === process.pid) unlinkSync(file)
    } catch { /* 文件不存在或不是本进程写的 */ }
  }

  private log(record: IngressEventRecord): void {
    const limit = this.d.logLimit ?? 40
    if (record.mode === 'rejected') {
      // 未认证请求不需要密钥就能刷记录：最多 8 条；记录满时优先丢旧拒绝，绝不挤掉真实业务记录。
      if (this.records.filter((r) => r.mode === 'rejected').length >= 8) return
      if (this.records.length >= limit) {
        const oldest = this.records.findIndex((r) => r.mode === 'rejected')
        if (oldest < 0) return
        this.records.splice(oldest, 1)
      }
      this.records.push(record)
      return
    }
    this.records.push(record)
    if (this.records.length > limit) this.records.splice(0, this.records.length - limit)
  }

  private reply(res: ServerResponse, status: number, body: Record<string, unknown>): void {
    const text = JSON.stringify(body)
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(text),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    })
    res.end(text)
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method === 'GET' && req.url === '/health') return this.reply(res, 200, { ok: true })
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      return this.reply(res, 405, { ok: false, error: '只接受 POST' })
    }
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const matched = /^\/ingest\/([A-Za-z0-9-]+)$/.exec(url.pathname)
    if (!matched || !this.d.validSourceId(matched[1])) return this.reply(res, 404, { ok: false, error: '入站地址须为 /ingest/<来源编号>' })
    const source = matched[1]
    const header = req.headers.authorization || ''
    const auth = /^Bearer\s+(\S+)$/i.exec(header)
    if (!auth) return this.reject(res, 401, source, '缺少 Authorization: Bearer <来源 API 密钥>')
    const verified = this.d.verify(source, auth[1])
    if (!verified.ok) return this.reject(res, 401, source, verified.error || '来源密钥不正确')
    const declared = Number(req.headers['content-length'])
    if (Number.isFinite(declared) && declared > BODY_LIMIT) return this.reject(res, 413, source, '载荷超过 512 KiB')
    const body = await this.readBody(req)
    if (!body.ok) {
      return body.tooLarge
        ? this.reject(res, 413, source, '载荷超过 512 KiB')
        : this.reject(res, 400, source, '读取报文失败')
    }
    const raw = body.text

    const mapping = this.d.mapping(source)
    let type = ''
    let subject = ''
    let eventId = ''
    let mode: 'mapped' | 'direct' = 'mapped'
    if (mapping) {
      const formatted = formatEventPayload(raw, mapping)
      if (!formatted.ok) return this.fail(res, source, mode, formatted.error)
      type = formatted.event.type
      subject = formatted.event.subject
      eventId = formatted.event.id || ''
    } else {
      mode = 'direct'
      let body: unknown
      try { body = JSON.parse(raw) } catch { return this.fail(res, source, mode, '报文不是合法 JSON；也可以先为来源保存映射') }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return this.fail(res, source, mode, '报文须是一个 JSON 对象')
      const value = body as Record<string, unknown>
      type = text(value.type).trim()
      subject = text(value.subject).trim()
      eventId = text(value.id).trim()
      if (!type) return this.fail(res, source, mode, '没有为来源保存映射，报文需自带 type')
    }
    const inputError = eventInputError(type, subject || undefined)
    if (inputError) return this.fail(res, source, mode, inputError)
    const idError = eventId ? eventIdError(eventId) : undefined
    if (idError) return this.fail(res, source, mode, idError)

    let relay: IngressRelayResult
    try { relay = await this.d.relay(source, type, subject, eventId || undefined) } catch { relay = { ok: false, error: '转发失败' } }
    if (!relay.ok) {
      const error = (relay.error || '中台未接受事件').slice(0, MAX_ERROR)
      this.log({ at: new Date().toISOString(), source, ok: false, mode, type, subject, error })
      return this.reply(res, 502, { ok: false, source, type, subject, mode, error })
    }
    this.log({ at: new Date().toISOString(), source, ok: true, mode, type, subject, lines: relay.lines, simulated: relay.simulated })
    return this.reply(res, 200, { ok: true, source, type, subject, mode, simulated: !!relay.simulated, lines: relay.lines })
  }

  /** 鉴权/体积等入口拒绝也要进面板日志；只记来源与固定错误，绝不记 Authorization 或载荷。 */
  private reject(res: ServerResponse, status: number, source: string, error: string): void {
    const safe = error.slice(0, MAX_ERROR)
    this.log({ at: new Date().toISOString(), source, ok: false, mode: 'rejected', error: safe })
    this.reply(res, status, { ok: false, source, mode: 'rejected', error: safe })
  }

  private fail(res: ServerResponse, source: string, mode: 'mapped' | 'direct', error: string): void {
    const safe = error.slice(0, MAX_ERROR)
    this.log({ at: new Date().toISOString(), source, ok: false, mode, error: safe })
    this.reply(res, 400, { ok: false, source, mode, error: safe })
  }

  private readBody(req: IncomingMessage): Promise<{ ok: true; text: string } | { ok: false; tooLarge: boolean }> {
    return new Promise((resolve) => {
      const chunks: Buffer[] = []
      let size = 0
      let tooLarge = false
      let settled = false
      const done = (value: { ok: true; text: string } | { ok: false; tooLarge: boolean }) => {
        if (!settled) { settled = true; resolve(value) }
      }
      req.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > BODY_LIMIT) { tooLarge = true; return }
        chunks.push(chunk)
      })
      req.on('end', () => done(tooLarge ? { ok: false, tooLarge: true } : { ok: true, text: Buffer.concat(chunks).toString('utf8') }))
      req.on('error', () => done({ ok: false, tooLarge }))
    })
  }
}
