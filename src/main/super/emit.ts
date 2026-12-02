// 来源动作边界：每次按主进程配置 + 安装目录 + 当前已保存来源重新授权。预演不走该动作链。
import { execFile } from 'node:child_process'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import type { AutoloopRules, SuperActionResult, SuperSecretStatus, SuperSourceStatus } from '../../shared/protocol'
import type { SourceKeyVault } from './source-key-vault'
import type { SuperSecretsStore } from './secrets'
import type { SourceContract } from '../../shared/super-source'

type CliResult = { code: number; stdout: string; stderr: string }
/** 固定本机安装入口，绝不走 PATH、.cmd 或 shell。仅允许岛实际使用的四种调用。 */
export function isLocalAutoloopHome(home: string): boolean {
  return isAbsolute(home) && !/^[/\\]{2}/.test(home) && (process.platform !== 'win32' || /^[A-Za-z]:[\\/]/.test(home))
}
export function runAutoloopCli(home: string, args: string[], validSourceId: SourceContract['validSourceId']): Promise<CliResult> {
  const fail = { code: -1, stdout: '', stderr: '无法运行本机安装的 agent-autoloop' }
  if (!isLocalAutoloopHome(home) || !(
    (args.length === 1 && args[0] === '--version') || (args.length === 2 && args[0] === 'status' && args[1] === '--json') ||
    (args.length === 2 && args[0] === 'check' && isAbsolute(args[1]) && resolve(args[1], '..') === resolve(home) && /[\\/]\.island-check-[\w-]+\.json$/.test(args[1])) ||
    (args.length === 4 && args[0] === 'key' && args[1] === 'new' && args[2] === 'source' && validSourceId(args[3]))
  )) return Promise.resolve(fail)
  try {
    const root = realpathSync(home)
    const entry = join(root, 'app', 'bin', 'agent-autoloop.ts')
    if (!isLocalAutoloopHome(root) || realpathSync(entry) !== entry || !lstatSync(entry).isFile()) return Promise.resolve(fail)
    if (args[0] === 'key' && !['hub.db', 'master.key'].every((n) => lstatSync(join(root, n), { throwIfNoEntry: false })?.isFile())) return Promise.resolve(fail)
    // 不继承 renderer/宿主的凭据、Node 预加载器、数据库重定向等环境。Node 本身用绝对路径启动。
    const env: NodeJS.ProcessEnv = { AGENT_AUTOLOOP_HOME: root, ELECTRON_RUN_AS_NODE: '1' }
    for (const k of ['SystemRoot', 'WINDIR', 'USERPROFILE', 'HOME', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'PATH', 'LANG', 'TZ']) {
      if (process.env[k] !== undefined) env[k] = process.env[k]
    }
    return new Promise((done) => execFile(process.execPath, ['--disable-warning=ExperimentalWarning', entry, ...args], {
      cwd: root, env, shell: false, windowsHide: true, timeout: 10_000, maxBuffer: args[0] === 'key' ? 8192 : 4_000_000, encoding: 'utf8'
    }, (err, stdout, stderr) => {
      if (args[0] === 'key') return done(err ? fail : { code: 0, stdout, stderr: '' })
      done({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout, stderr })
    }))
  } catch { return Promise.resolve(fail) }
}

/** url 与 hub.listen 须属于同一份本机中台安装；仅 worker 的配置不具备发钥权限。
 * 这里只取连接元数据，不传送或输出 config 中可能有的 owner/worker 凭据。 */
export function installedHubBase(home: string): string | null {
  try {
    if (!isLocalAutoloopHome(home) || !isLocalAutoloopHome(realpathSync(home))) return null
    const file = join(home, 'config.json')
    const st = lstatSync(file)
    if (!st.isFile() || st.size > 2 * 1024 * 1024) return null
    const cfg = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof cfg?.url !== 'string' || typeof cfg.hub?.listen !== 'string') return null
    const listen = /^(127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0|\[::\]):([1-9][0-9]{0,4})$/.exec(cfg.hub.listen)
    if (!listen || Number(listen[2]) > 65535) return null
    // 此处验证的是安装文件的交叉字段约束：仅接受该 listener 实际能服务的规范根地址。
    // 从 listener 构造有限个候选做精确比较，绝不把 cfg.url 当请求地址或交给宽松 URL 解析。
    const hosts = listen[1] === '[::1]' ? ['[::1]'] : ['127.0.0.1', 'localhost']
    if (listen[1] === '[::]') hosts.push('[::1]')
    for (const host of hosts) for (const scheme of ['http', 'https']) {
      const address = `${scheme}://${host}:${listen[2]}`
      const origin = new URL(address).origin
      if ([address, origin].some((root) => cfg.url === root || cfg.url === `${root}/`)) return origin.replace('://localhost', '://127.0.0.1')
    }
    return null
  } catch { return null }
}

export interface SourceDeps {
  contract: SourceContract
  simulated: boolean
  settings: () => { enabled: boolean; url: string }
  installedBase: () => string | null
  readRules: () => AutoloopRules | undefined
  paused: () => ReadonlySet<string> | undefined
  vault: Pick<SourceKeyVault, 'prepare' | 'get' | 'put'>
  secrets: Pick<SuperSecretsStore, 'status' | 'set'>
  mint: (source: string) => Promise<CliResult>
  request: typeof fetch
}
class Denied extends Error {}
const deny = (reason: string): never => { throw new Denied(reason) }
const message = (e: unknown, fallback: string): string => e instanceof Denied ? e.message : fallback
const defaultBase = 'http://127.0.0.1:3350'

export class SuperEmit {
  private readonly d: SourceDeps
  private readonly modelKeys = new Map<string, string>()
  private readonly modelHooks = new Map<string, SuperSecretStatus>()
  private readonly busy = new Set<string>()
  constructor(deps: SourceDeps) { this.d = deps }

  private target(): { endpoint: string; simulated: boolean } {
    const { localEventsEndpoint } = this.d.contract
    if (this.d.simulated) return { endpoint: localEventsEndpoint(defaultBase)!, simulated: true }
    const { enabled, url } = this.d.settings()
    if (enabled !== true) deny('请先启用本机中台连接')
    if (url !== '' && !localEventsEndpoint(url)) deny('密钥操作与测试发送仅支持本机回环地址')
    const installed = this.d.installedBase()
    const endpoint = localEventsEndpoint(installed)
    if (!endpoint || (url !== '' && localEventsEndpoint(url) !== endpoint)) return deny('连接目标与本机安装不一致或不可识别')
    return { endpoint, simulated: false }
  }
  private authorize(source: string, adapter = false) {
    if (!this.d.contract.validSourceId(source)) deny('来源编号须是小写字母开头的字母、数字或短横线，且不能是 schedule')
    const target = this.target()
    const sources = this.d.readRules()?.sources
    const def = sources && Object.hasOwn(sources, source) && sources[source]
    if (!def || typeof def !== 'object' || Array.isArray(def)) return deny('请先保存这个来源，再进行密钥操作或发送测试事件')
    const hasAdapter = typeof def.adapter === 'string' && /^[a-z][a-z0-9-]*$/.test(def.adapter)
    if (adapter && !hasAdapter) deny('只有已保存且配置了适配器的来源可以设置 Webhook 验签密钥')
    return { ...target, hasAdapter }
  }
  private key(endpoint: string, source: string): string | undefined {
    return this.d.simulated ? this.modelKeys.get(source) : this.d.vault.get(endpoint, source)
  }
  private confirm(confirmed?: boolean): void { if (confirmed !== true) deny('需要用户明确确认') }
  private failure(e: unknown, fallback: string): SuperSourceStatus {
    return { ok: false, exists: false, simulated: this.d.simulated, error: message(e, fallback) }
  }
  status(source: string): SuperSourceStatus {
    try {
      const target = this.authorize(source)
      const key = this.key(target.endpoint, source)
      return { ok: true, ...target, exists: !!key, tail: key?.slice(-4) }
    } catch (e) { return this.failure(e, '无法读取本机密钥库') }
  }
  webhookStatus(source: string): SuperSecretStatus {
    try {
      const { simulated } = this.authorize(source, true)
      if (simulated) return this.modelHooks.get(source) ?? { ok: true, exists: false, simulated }
      return this.d.secrets.status(source)
    } catch (e) { return this.failure(e, '无法读取验签配置') }
  }
  webhookSet(source: string, key?: string, confirmed?: boolean): SuperSecretStatus {
    try {
      this.confirm(confirmed)
      const { simulated } = this.authorize(source, true)
      if (!simulated) return this.d.secrets.set(source, key)
      if (key !== undefined && (typeof key !== 'string' || !key.length || key.length > 4096 || /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(key))) deny('验签密钥须为非空单行文本')
      const value = key ?? randomBytes(32).toString('base64url')
      const status = { ok: true, exists: true, simulated, tail: [...value].length > 4 ? [...value].slice(-4).join('') : undefined }
      this.modelHooks.set(source, status)
      return status
    } catch (e) { return this.failure(e, '无法保存验签配置') }
  }
  async keyNew(source: string, confirmed?: boolean): Promise<SuperSourceStatus> {
    let locked = false
    try {
      this.confirm(confirmed)
      const target = this.authorize(source)
      if (this.busy.has(source)) deny('该来源正在换钥，请稍候')
      this.busy.add(source); locked = true
      let key: string
      if (target.simulated) {
        key = randomBytes(32).toString('base64url')
        this.modelKeys.set(source, key)
      } else {
        this.d.vault.prepare()
        const r = await this.d.mint(source)
        // 上游只打印一个 base64url(32 bytes)，可有一个行尾。拒绝夹带额外输出，绝不回显进程诊断。
        key = r.stdout.replace(/\r?\n$/, '')
        if (r.code !== 0 || !this.d.contract.validSourceKey(key)) deny('未取得可用的新密钥；请检查本机安装后重新生成')
        try { this.d.vault.put(target.endpoint, source, key) } catch { deny('中台已生成新密钥但岛未能保存；修复密钥库后请再次轮换') }
      }
      return { ok: true, ...target, exists: true, tail: key.slice(-4) }
    } catch (e) { return this.failure(e, '生成失败，请确认 Windows 加密可用、本机安装完整且目录可写') }
    finally { if (locked) this.busy.delete(source) }
  }
  reveal(source: string, confirmed?: boolean): SuperSourceStatus & { key?: string } {
    try {
      this.confirm(confirmed)
      const target = this.authorize(source)
      const key = this.key(target.endpoint, source)
      if (!this.d.contract.validSourceKey(key)) deny('本机未保存此来源的 API 密钥')
      return { ok: true, ...target, exists: true, key }
    } catch (e) { return this.failure(e, '无法读取本机密钥库') }
  }
  preview(source: string, type: string, subject?: string, draft?: AutoloopRules) {
    const simulated = this.d.simulated
    try {
      if (!this.d.contract.validSourceId(source)) deny('来源编号无效')
      const error = this.d.contract.eventInputError(type, subject)
      if (error) deny(error)
      const rules = draft === undefined ? this.d.readRules() : draft
      return { ok: true, simulated, route: this.d.contract.simulateRoute(rules, source, type, this.d.paused()) }
    } catch (e) { return { ok: false, simulated, error: message(e, '无法预演，请检查草稿或本机规则文件') } }
  }
  /** 测试按钮：仍需用户明确确认；与入站转发共用同一条发送实现。 */
  async emitTest(source: string, type: string, subject?: string, confirmed?: boolean): Promise<SuperActionResult & { lines?: string[]; simulated: boolean }> {
    try { this.confirm(confirmed) } catch (e) { return { ok: false, simulated: this.d.simulated, error: message(e, '需要用户明确确认') } }
    return this.ingest(source, type, subject)
  }

  /** 入站口在密钥校验通过后调用；确认由来源密钥承担，不再弹二次确认。 */
  async ingest(source: string, type: string, subject?: string, eventId?: string): Promise<SuperActionResult & { lines?: string[]; simulated: boolean }> {
    const simulated = this.d.simulated
    try {
      const error = this.d.contract.eventInputError(type, subject)
      if (error) deny(error)
      const { endpoint } = this.authorize(source)
      if (this.busy.has(source)) deny('请等待该来源换钥完成')
      const key = this.key(endpoint, source)
      if (!this.d.contract.validSourceKey(key)) deny('请先在来源卡生成 API 密钥')
      if (simulated) return { ok: true, simulated, lines: ['模拟发送，未连接中台、未启动 Agent。'] }
      const id = typeof eventId === 'string' && eventId.length > 0 && eventId.length <= 200 ? eventId : randomUUID()
      const res = await this.d.request(endpoint, { method: 'POST', redirect: 'error', credentials: 'omit',
        signal: AbortSignal.timeout(6000), headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ id, type, ...(subject ? { subject } : {}) }) })
      if (!res.ok) { await res.body?.cancel(); deny(`中台未接受事件（HTTP ${res.status}）`) }
      const ack = await readAck(res)
      return { ok: true, simulated, lines: [`中台记录 #${ack.event}${ack.duplicate ? '（重复事件，已去重）' : ''}：${ack.routed.length} 条派发，${ack.paused?.length ?? 0} 条暂停。`] }
    } catch (e) { return { ok: false, simulated, error: message(e, '未取得有效回执；请检查中台的事件记录再决定是否重发') } }
  }

  /** 入站口只做常量时间比较；错误信息不回显密钥。 */
  verifyIngress(source: string, presented: string): { ok: boolean; error?: string } {
    // 便宜格式预检：随机垃圾不必触发 rules/vault 读取与 DPAPI 解密。
    if (!this.d.contract.validSourceKey(presented)) return { ok: false, error: '来源密钥不正确' }
    try {
      const target = this.authorize(source)
      const key = this.key(target.endpoint, source)
      if (!key) return { ok: false, error: '这个来源还没有 API 密钥；请先在来源卡生成' }
      const a = Buffer.from(key, 'utf8')
      const b = Buffer.from(String(presented || ''), 'utf8')
      if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, error: '来源密钥不正确' }
      return { ok: true }
    } catch (e) { return { ok: false, error: message(e, '无法校验来源密钥') } }
  }
}

/** 只取回执序号与数量；即使本机服务把 header/秘密回显到文本字段，也不送去 UI/日志。 */
async function readAck(response: Response): Promise<{ event: number; duplicate: boolean; routed: string[]; paused?: string[] }> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('ack')
  let size = 0
  const chunks: Uint8Array[] = []
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > 64 * 1024) { await reader.cancel(); throw new Error('ack') }
    chunks.push(value)
  }
  const r = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  const list = (v: unknown): boolean => Array.isArray(v) && v.every((x) => typeof x === 'string')
  if (!r || !Number.isSafeInteger(r.event) || r.event <= 0 || typeof r.duplicate !== 'boolean' || !list(r.routed) || (r.paused !== undefined && !list(r.paused))) throw new Error('ack')
  return r
}
