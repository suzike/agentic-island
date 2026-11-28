// 主进程专有库。没有明文 fallback；与 renderer 的 save-state / Profile 完全分开。
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { SourceContract } from '../../shared/super-source'

type Crypto = { encrypt: (plain: string) => Buffer; decrypt: (cipher: Buffer) => string }
export class SourceKeyVault {
  private readonly path: string
  private readonly crypto: Crypto
  private readonly contract: Pick<SourceContract, 'validSourceId' | 'validSourceKey'>
  constructor(path: string, crypto: Crypto, contract: Pick<SourceContract, 'validSourceId' | 'validSourceKey'>) {
    this.path = path; this.crypto = crypto; this.contract = contract
  }
  private load(): Map<string, string> {
    const st = lstatSync(this.path, { throwIfNoEntry: false })
    if (!st) return new Map()
    if (!st.isFile() || st.size > 2 * 1024 * 1024) throw new Error('无效的密钥库')
    const value: unknown = JSON.parse(this.crypto.decrypt(readFileSync(this.path)))
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.values(value).some((v) => !this.contract.validSourceKey(v))) throw new Error('无效的密钥库')
    return new Map(Object.entries(value))
  }
  private id(endpoint: string, source: string): string {
    if (!this.contract.validSourceId(source)) throw new Error('来源编号无效')
    return JSON.stringify([endpoint, source])
  }
  get(endpoint: string, source: string): string | undefined { return this.load().get(this.id(endpoint, source)) }
  /** 轮换前真的做一次加密写入；否则磁盘/DPAPI 不可用时会先使中台旧凭据失效。 */
  prepare(): void { this.write(this.load()) }
  put(endpoint: string, source: string, key: string): void {
    if (!this.contract.validSourceKey(key)) throw new Error('来源密钥格式不符')
    const entries = this.load()
    entries.set(this.id(endpoint, source), key)
    this.write(entries)
  }
  private write(entries: Map<string, string>): void {
    const cipher = this.crypto.encrypt(JSON.stringify(Object.fromEntries(entries)))
    mkdirSync(dirname(this.path), { recursive: true })
    const tmp = `${this.path}.${randomUUID()}.tmp`
    try {
      writeFileSync(tmp, cipher, { mode: 0o600, flag: 'wx' })
      renameSync(tmp, this.path)
    } finally { rmSync(tmp, { force: true }) }
  }
}

/** 旧版把 sourceKeys 交给 renderer。新边界不导入未经来源绑定的旧值，也不在旧状态水合/回写时传递它。 */
export function withoutSourceKeys(state: Record<string, unknown> | null): Record<string, unknown> | null {
  const sup = state?.superAgent
  if (!sup || typeof sup !== 'object' || !Object.hasOwn(sup, 'sourceKeys')) return state
  const { sourceKeys: _discard, ...rest } = sup as Record<string, unknown>
  return { ...state, superAgent: rest }
}
