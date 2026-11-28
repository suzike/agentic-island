// WP-16：只接收向导数据；不写 config、凭据、审批状态或整份 rules.json。路径由主进程/离线夹具注入。
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { SuperChainDraft } from '../../shared/protocol'

const fields = new Set(['version', 'step', 'mode', 'phase', 'pendingRule', 'json'])
const secretField = /^(?:key|.*(?:password|passwd|passphrase|pwd|token|secret|api[-_]?key|source[-_]?keys?|owner[-_]?key|authorization|credential|密钥|密码).*)$/i
// 也检查尚未合法的 JSON、参数数组和用户粘进命令的凭据；不在异常里回显值。
const secretText = /(?:["'](?:[^"'\n]{0,40}(?:password|passwd|passphrase|token|secret|api[-_]?key|owner[-_]?key|source[-_]?keys?|authorization|credential|密码|密钥)[^"'\n]{0,16}|pwd)["']\s*:|--(?:password|passwd|token|secret|api[-_]?key|key)\b|(?:password|passwd|api[-_]?key|token|secret|密码|密钥)\s*[:=]|\bbearer\s+[\w./+=-]+|:\/\/[^\s/"']+:[^\s/"']+@|-----BEGIN [^-]*PRIVATE KEY-----)/i
function containsCredential(raw: string): boolean {
  // 即使内容不完整，也识别完整字符串中的 Unicode 转义（例如粘贴后尚未补全右括号）。
  const decoded = raw.replace(/\\u([\da-f]{4})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
  if (secretText.test(decoded) || /["']key["']\s*:/i.test(decoded) || /\b(?:sk-[\w-]{20,}|gh[pousr]_[A-Za-z0-9]{20,})\b/.test(decoded)) return true
  // JSON 的 Unicode 转义不能绕过检查。
  const visit = (v: unknown): boolean => typeof v === 'string' ? secretText.test(v) : !!v && typeof v === 'object' && Object.entries(v).some(([k, x]) => secretField.test(k) || visit(x))
  try { return visit(JSON.parse(raw)) } catch (e) { if (e instanceof SyntaxError) return false; throw e }
}

export class SuperDraftStore {
  private readonly path: string
  constructor(filePath: string) { this.path = filePath }

  get(): SuperChainDraft {
    try {
      const p: unknown = JSON.parse(readFileSync(this.path, 'utf8'))
      if (!p || typeof p !== 'object' || !('draft' in p) || !('updatedAt' in p) || typeof p.updatedAt !== 'number' ||
        (p.draft !== null && (!p.draft || typeof p.draft !== 'object' || Array.isArray(p.draft)))) throw new Error()
      return { updatedAt: p.updatedAt, draft: p.draft as SuperChainDraft['draft'] }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { updatedAt: 0, draft: null }
      // 「没有」与「读取失败」不能混淆：后者若被空白初态覆盖，会丢失最后一份编辑。
      throw new Error('链路草稿读取失败。原文件未动，请检查 userData/super/drafts.json 后重试。')
    }
  }

  set(draft: Record<string, unknown> | null): { ok: boolean; error?: string } {
    const tmp = `${this.path}.${randomUUID()}.tmp`
    try {
      if (draft !== null) {
        if (!draft || Object.keys(draft).some(k => !fields.has(k)) || draft.version !== 1 ||
          !Number.isInteger(draft.step) || Number(draft.step) < 1 || Number(draft.step) > 5 ||
          ('pendingRule' in draft && (typeof draft.pendingRule !== 'string' || draft.pendingRule.length > 160 || secretText.test(draft.pendingRule))) ||
          !['form', 'json'].includes(String(draft.mode)) || !['edit', 'pending'].includes(String(draft.phase)) || typeof draft.json !== 'string') {
          return { ok: false, error: '不是可保存的链路草稿，未覆盖旧稿' }
        }
        if (Buffer.byteLength(draft.json, 'utf8') > 1024 * 1024) return { ok: false, error: '单条链路草稿超过 1 MiB；本次修改暂留编辑器' }
        if (containsCredential(draft.json)) return { ok: false, error: '检测到凭据字段或密钥参数，本次修改只留在编辑器；请改用环境变量引用，不要粘贴密码' }
      }
      mkdirSync(dirname(this.path), { recursive: true })
      writeFileSync(tmp, JSON.stringify({ updatedAt: Date.now(), draft }), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      renameSync(tmp, this.path)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: `草稿未落盘（${(e as NodeJS.ErrnoException).code || '写入失败'}）；已保留旧稿，可重试` }
    } finally { try { unlinkSync(tmp) } catch { /* rename 完成，或尚未创建临时文件 */ } }
  }
}
