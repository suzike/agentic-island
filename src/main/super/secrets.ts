// Webhook 验签秘密，不是 /v1/events 的凭据。与上游 process.loadEnvFile 一致；
// 只解码目标赋值，不把其它键物化为字符串/字典。调用方显式指定 home，绝不自行发现真实目录。
import { randomBytes, randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { EOL } from 'node:os'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import type { SuperSecretStatus } from '../../shared/protocol'
import type { SourceContract } from '../../shared/super-source'

export const SECRETS_FILENAME = 'secrets.env'

const space = (b: number): boolean => b === 32 || b === 9
const newline = (b: number): boolean => b === 10 || b === 13
const quote = (b: number): boolean => b === 34 || b === 39 || b === 96
const bom = Buffer.from([0xef, 0xbb, 0xbf])
const exportWord = Buffer.from('export')
const malformed = (): never => { throw new Error('ambiguous dotenv') }

/** 返回目标值（含原引号）的字节区间。跳过注释，以及其它键引号内的跨行文本。 */
function locate(buf: Buffer, name: Buffer): [number, number] | undefined {
  let pos = buf.subarray(0, 3).equals(bom) ? 3 : 0
  let found: [number, number] | undefined
  const skipLine = (): void => {
    while (pos < buf.length && !newline(buf[pos])) pos++
    if (buf[pos] === 13) pos++
    if (buf[pos] === 10) pos++
  }
  while (pos < buf.length) {
    while (space(buf[pos])) pos++
    if (buf[pos] === 35 || newline(buf[pos])) { skipLine(); continue }
    if (buf.subarray(pos, pos + 6).equals(exportWord) && space(buf[pos + 6])) {
      pos += 6
      while (space(buf[pos])) pos++
    }
    const start = pos
    while (pos < buf.length && buf[pos] !== 61 && !space(buf[pos]) && !newline(buf[pos])) pos++
    const target = buf.subarray(start, pos).equals(name)
    while (space(buf[pos])) pos++
    if (buf[pos] !== 61) { skipLine(); continue }
    pos++
    while (space(buf[pos])) pos++
    const from = pos
    let end: number
    if (quote(buf[pos])) {
      const close = buf.indexOf(buf[pos], pos + 1)
      if (close < 0) malformed()
      pos = close + 1
      end = pos
      while (space(buf[pos])) pos++
      if (pos < buf.length && !newline(buf[pos]) && buf[pos] !== 35) malformed()
    } else {
      while (pos < buf.length && !newline(buf[pos]) && buf[pos] !== 35) pos++
      end = pos
      while (end > from && space(buf[end - 1])) end--
    }
    if (target) {
      if (found) malformed() // 重复的键不猜优先级，更不静默改其中一个。
      found = [from, end]
    }
    skipLine()
  }
  return found
}

const validWebhook = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 4096 &&
  !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(v) && Buffer.from(v).toString() === v

/** 用 Node 自己的 dotenv 解析器验证精确往返；既不 trim，也不让 # 截断粘贴值。 */
function encodeValue(value: string): string | undefined {
  if (!validWebhook(value)) return undefined
  return [value, ...["'", '"', '`'].filter((q) => !value.includes(q)).map((q) => q + value + q)]
    .find((s) => parseEnv('K=' + s).K === value)
}
const tailOf = (value: string): string | undefined => [...value].length > 4 ? [...value].slice(-4).join('') : undefined

export class SuperSecretsStore {
  private readonly path: string
  private readonly random: (bytes: number) => string
  private readonly validSourceId: SourceContract['validSourceId']
  constructor(deps: { homeDir: string; validSourceId: SourceContract['validSourceId']; random?: (bytes: number) => string }) {
    this.path = join(deps.homeDir, SECRETS_FILENAME)
    this.random = deps.random ?? ((bytes) => randomBytes(bytes).toString('base64url'))
    this.validSourceId = deps.validSourceId
  }
  private envNameOf(source: string): string {
    return this.validSourceId(source) ? 'AGENT_AUTOLOOP_SECRET_' + source.toUpperCase().replaceAll('-', '_') : ''
  }
  private read(): Buffer {
    const st = lstatSync(this.path, { throwIfNoEntry: false })
    if (!st) return Buffer.alloc(0)
    if (!st.isFile() || st.size > 2 * 1024 * 1024) malformed()
    return readFileSync(this.path)
  }
  status(source: string): SuperSecretStatus {
    const envName = this.envNameOf(source)
    if (!envName) return { ok: false, exists: false, error: '来源编号无效' }
    try {
      const bytes = this.read()
      const range = locate(bytes, Buffer.from(envName))
      if (!range) return { ok: true, exists: false, envName }
      const value = parseEnv('K=' + bytes.toString('utf8', ...range)).K ?? ''
      return { ok: true, exists: true, envName, tail: validWebhook(value) ? tailOf(value) : undefined }
    } catch { return { ok: false, exists: false, envName, error: '无法读取验签配置，请检查权限、引号与重复键' } }
  }
  set(source: string, key?: string): SuperSecretStatus {
    const envName = this.envNameOf(source)
    if (!envName) return { ok: false, exists: false, error: '来源编号无效' }
    let tmp: string | undefined
    try {
      const value = key === undefined ? this.random(32) : key
      const encoded = encodeValue(value)
      if (encoded === undefined) return { ok: false, exists: false, envName, error: '请输入可由 dotenv 原样保存的非空单行密钥（最多 4096 字符）' }
      const bytes = this.read()
      const range = locate(bytes, Buffer.from(envName))
      let out: Buffer
      if (range) out = Buffer.concat([bytes.subarray(0, range[0]), Buffer.from(encoded), bytes.subarray(range[1])])
      else {
        const lf = bytes.lastIndexOf(10)
        const eol = lf >= 0 ? (bytes[lf - 1] === 13 ? '\r\n' : '\n') : bytes.includes(13) ? '\r' : EOL
        const terminated = !bytes.length || newline(bytes[bytes.length - 1])
        out = Buffer.concat([bytes, Buffer.from(`${terminated ? '' : eol}${envName}=${encoded}${terminated ? eol : ''}`)])
      }
      tmp = `${this.path}.${randomUUID()}.tmp`
      writeFileSync(tmp, out, { mode: 0o600, flag: 'wx' }) // 同目录继承 ACL；不创建明文备份。
      renameSync(tmp, this.path)
      return { ok: true, exists: true, envName, tail: tailOf(value) }
    } catch { return { ok: false, exists: false, envName, error: '未写入验签配置，请检查权限、引号与重复键' } }
    finally { if (tmp) { try { rmSync(tmp, { force: true }) } catch { /* 不回显文件或密钥 */ } } }
  }
}
