// WP-2：快照只提供轮次身份和生命周期；命令与 cwd 的授权都来自主进程，不能来自事实文本。
import { execFile, spawn } from 'node:child_process'
import { readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, normalize, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import type { ChangeSummary, SuperVerifyConfig, SuperVerifyResult } from '../../shared/protocol'
import type { WorktreeBaseline } from '../git-baseline'
import type { SuperProviderData } from '../super-agent'
// M4：本文件会被 scripts/test-super-*.ts 以 raw node 直跑，相对导入必须带 .ts 扩展名；
// 而 tsconfig.node.json 未开 allowImportingTsExtensions（不在本次可改清单），所以只能带扩展名
// 导入并压制这一行 TS5097——electron-vite 打包时 vite 按真实文件路径正常解析。
// @ts-expect-error 5097: allowImportingTsExtensions is off, but raw-node tests need the .ts suffix
import { extractRequirementIds } from '../../shared/polarion-ids.ts'

type CommandResults = NonNullable<SuperVerifyResult['commands']>
type CwdOf = (rule: string) => string | null
type Terminal = 'finish' | 'cancel'
const CACHE_LIMIT = 200
const LIVE_INTERVAL = 30_000
const FRESH = 60_000
const exec = promisify(execFile)

export interface SuperVerifyGateDeps {
  runCommands: (commands: string[], timeoutMs: number, cwd: string) => Promise<CommandResults>
  capture: (cwd: string) => Promise<WorktreeBaseline | null>
  diff: (b: WorktreeBaseline) => Promise<ChangeSummary | null>
  now?: () => number
  /** 主进程按实际 provider 实例/本机接入及本机规则授权。缺省拒绝；不能仅比较可重名的 rule/providerId。 */
  isTrustedLocal?: (providerId: string, rule: string, cwd: string) => boolean
  /** 只通知展示层：重新装饰缓存即可，不必 refresh provider。 */
  onChange?: (kind: 'evidence' | 'live', providerId: string, runId: number) => void
  /** 本机前台占用、resume 元数据；不根据非空 session 或报告文本推测。 */
  contextOf?: (providerId: string, runId: number, rule: string, cwd: string) => { foregroundActive?: boolean; crossRound?: boolean } | undefined
}

export const expandCwd = (p: string): string => {
  const s = typeof p === 'string' ? p.trim() : ''
  if (s === '~') return homedir()
  return /^~[/\\]/.test(s) ? join(homedir(), s.slice(2)) : s
}
const localPath = (p: string): string => {
  // Windows 的 isAbsolute('\\foo') 也为 true，但会借用进程的当前盘符。UNC/设备路径也不是本机授权。
  if (!p || p.includes('\0') || !isAbsolute(p) || /^[/\\]{2}/.test(p)) return ''
  if (process.platform === 'win32' && !/^[a-z]:[/\\]/i.test(p)) return ''
  return normalize(p)
}
const pathKey = (s: string): string => process.platform === 'win32' ? s.toLowerCase() : s
const readCwd = (fn: CwdOf, rule: string): string => {
  try { return localPath(expandCwd(fn(rule) || '')) } catch { return '' }
}
const oid = (s?: string | null): string | null => s && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(s) ? s : null
const gitOut = async (cwd: string, args: string[]): Promise<string | null> => {
  try {
    const r = await exec('git', ['-C', cwd, ...args], { timeout: 8000, windowsHide: true, env: { ...process.env, LC_ALL: 'C' } })
    return r.stdout.trim()
  } catch { return null } // rev-parse 在失败时也可能输出字面量 HEAD，不采信部分 stdout
}
interface Repository { cwd: string; root: string; identity: string }
const repository = async (requested: string): Promise<Repository | null> => {
  try {
    if (process.env.GIT_DIR || process.env.GIT_WORK_TREE || process.env.GIT_COMMON_DIR) return null
    const cwd = localPath(await realpath(requested))
    if (!cwd) return null
    const out = await gitOut(cwd, ['rev-parse', '--is-inside-work-tree', '--show-toplevel', '--absolute-git-dir'])
    const [inside, top, dir] = out?.split(/\r?\n/) || []
    if (inside !== 'true' || !top || !dir) return null
    const root = localPath(await realpath(top)), gitDir = localPath(await realpath(dir))
    if (!root || !gitDir) return null
    const rel = relative(root, cwd)
    if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) return null
    const st = await stat(gitDir, { bigint: true })
    return { cwd, root, identity: `${pathKey(gitDir)}:${st.dev}:${st.ino}` }
  } catch { return null }
}

const system32 = (...parts: string[]): string => join(process.env.SystemRoot || 'C:\\Windows', 'System32', ...parts)
const runPowerShell = (command: string, timeout: number, cwd: string): Promise<CommandResults[number]> => new Promise((resolve, reject) => {
  if (process.platform !== 'win32') return reject(new Error('没有 Windows PowerShell'))
  const started = Date.now()
  const script = `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n$ErrorActionPreference = 'Stop'\n$ProgressPreference = 'SilentlyContinue'\n$global:LASTEXITCODE = 0\n${command}\n$islandOk = $?\nif ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }\nif (-not $islandOk) { exit 1 }\nexit 0`
  const ps = spawn(system32('WindowsPowerShell', 'v1.0', 'powershell.exe'), [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')
  ], { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let text = '', timedOut = false, killError = false, tree: Promise<void> | undefined
  const append = (chunk: string): void => { text = (text + chunk).slice(-1600) }
  ps.stdout.setEncoding('utf8').on('data', append)
  ps.stderr.setEncoding('utf8').on('data', append)
  const timer = setTimeout(() => {
    timedOut = true
    // 不能先 ps.kill()：taskkill /T 要靠仍在的根 PID 找到整棵树。
    if (ps.pid && ps.exitCode === null && ps.signalCode === null) {
      tree = exec(system32('taskkill.exe'), ['/PID', String(ps.pid), '/T', '/F'], { windowsHide: true, timeout: 8000 }).then(() => {}, () => {
        killError = true
        ps.kill(); ps.stdout.destroy(); ps.stderr.destroy()
      })
    } else { killError = true; ps.stdout.destroy(); ps.stderr.destroy() }
  }, timeout)
  ps.once('error', (err) => { clearTimeout(timer); reject(err) })
  ps.once('close', async (code) => {
    clearTimeout(timer); await tree
    if (timedOut) append(killError ? '\n超时，未确认进程树退出' : '\n验证命令超时')
    resolve({ command, exitCode: timedOut ? 124 : code ?? 1, ms: Date.now() - started, outputTail: text.trim().slice(-400) || undefined })
  })
})

interface VerifyWindow {
  provider: string; runId: number; rule: string; config: SuperVerifyConfig
  requested: string; cwdOf: CwdOf; claimedAt: number; missingSince?: number
  repo?: Repository; baseline?: WorktreeBaseline; reason?: string
  ready: Promise<void>; sampling?: Promise<void>; closing?: Promise<void>; nextSample: number; live?: number
  peers: Set<string>; foreground?: boolean; crossRound?: boolean
  /** M4：本轮文本证据（工作卡 summary + 终态 summary），证据组装时提取需求 ID 用；不影响状态机 */
  text?: string
}
const keyOf = (provider: string, id: number): string => `${provider}:${id}`
const validId = (id: number): boolean => Number.isSafeInteger(id) && id > 0

export class SuperVerifyGate {
  private readonly deps: Partial<SuperVerifyGateDeps>
  private configs = new Map<string, SuperVerifyConfig>()
  private windows = new Map<string, VerifyWindow>()
  private results = new Map<string, SuperVerifyResult>()
  // 原生 runId 是递增编号，但 claim/finish 可以乱序。与证据分开保留最近编号；超出范围拒绝旧轮重放。
  private retired = new Map<string, { floor: number; ids: Set<number> }>()

  constructor(deps: Partial<SuperVerifyGateDeps> = {}) { this.deps = deps }
  private now(): number { return this.deps.now?.() ?? Date.now() }

  setConfigs(cfg: Record<string, SuperVerifyConfig> | undefined): void {
    const next = new Map<string, SuperVerifyConfig>()
    for (const [rule, c] of Object.entries(cfg || {})) {
      if (!c || typeof c !== 'object') continue
      const commands = Object.hasOwn(c, 'commands') && Array.isArray(c.commands) ? c.commands.filter((s) => typeof s === 'string' && s.trim()) : []
      const artifacts = Object.hasOwn(c, 'artifacts') && Array.isArray(c.artifacts)
        ? c.artifacts.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim()).slice(0, 12)
        : []
      const jsonArtifacts = Object.hasOwn(c, 'jsonArtifacts') && Array.isArray(c.jsonArtifacts)
        ? c.jsonArtifacts.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim()).slice(0, 12)
        : []
      const readback: { command: string; expect: string }[] = []
      for (const x of Array.isArray(c.readback) ? c.readback : []) {
        if (!x || typeof x !== 'object') continue
        const o = x as Record<string, unknown>
        const command = typeof o.command === 'string' ? o.command.trim() : ''
        const expect = typeof o.expect === 'string' ? o.expect.trim() : ''
        if (command && expect) readback.push({ command: command.slice(0, 1000), expect: expect.slice(0, 300) })
        if (readback.length >= 12) break
      }
      const timeoutMs = Number.isSafeInteger(c.timeoutMs) && c.timeoutMs! > 0 && c.timeoutMs! <= 0x7fffffff ? c.timeoutMs : undefined
      const pattern = typeof c.requirementIdPattern === 'string' ? c.requirementIdPattern : undefined
      const value = { enabled: Object.hasOwn(c, 'enabled') && c.enabled === true, commands, artifacts, jsonArtifacts, readback, timeoutMs, requirementIdPattern: pattern }
      const old = this.configs.get(rule)
      // save-state 经常下发等值副本。相同授权沿用；不同的一律只供下一轮使用。
      next.set(rule, old && old.enabled === value.enabled && old.timeoutMs === timeoutMs && old.requirementIdPattern === pattern
        && old.commands.length === commands.length && commands.every((s, i) => s === old.commands[i])
        && (old.artifacts || []).length === artifacts.length && artifacts.every((s, i) => s === (old.artifacts || [])[i])
        && (old.jsonArtifacts || []).length === jsonArtifacts.length && jsonArtifacts.every((s, i) => s === (old.jsonArtifacts || [])[i])
        && JSON.stringify(old.readback || []) === JSON.stringify(readback)
        ? old : value)
    }
    this.configs = next
  }
  getConfig(rule: string): SuperVerifyConfig {
    const c = this.configs.get(rule)
    if (!c) return { enabled: false, commands: [] }
    const { artifacts, jsonArtifacts, readback, ...rest } = c
    return {
      ...rest,
      commands: [...c.commands],
      ...(artifacts?.length ? { artifacts: [...artifacts] } : {}),
      ...(jsonArtifacts?.length ? { jsonArtifacts: [...jsonArtifacts] } : {}),
      ...(readback?.length ? { readback: readback.map((r) => ({ ...r })) } : {})
    }
  }
  evidenceOf(provider: string, runId: number): SuperVerifyResult | undefined { return this.results.get(keyOf(provider, runId)) }
  liveCountOf(rule: string, provider?: string): number | undefined {
    let best: VerifyWindow | undefined
    for (const w of this.windows.values()) {
      if (w.rule !== rule || (provider && provider !== w.provider) || w.reason || w.closing || w.missingSince !== undefined || w.config !== this.configs.get(rule)) continue
      if (!best || w.claimedAt > best.claimedAt || (w.claimedAt === best.claimedAt && w.runId > best.runId)) best = w
    }
    return best?.live
  }
  private notify(kind: 'evidence' | 'live', w: VerifyWindow): void {
    try { this.deps.onChange?.(kind, w.provider, w.runId) } catch { /* 展示回调不能改变裁决或触发重试 */ }
  }
  private remember(provider: string, id: number): void {
    let r = this.retired.get(provider)
    if (!r) { r = { floor: 0, ids: new Set() }; this.retired.set(provider, r) }
    if (id <= r.floor) return
    r.ids.add(id)
    if (r.ids.size > CACHE_LIMIT) { r.floor = Math.min(...r.ids); r.ids.delete(r.floor) }
  }
  private discard(w: VerifyWindow): void {
    w.reason = '轮次身份或终态不匹配'
    this.windows.delete(keyOf(w.provider, w.runId)); this.remember(w.provider, w.runId)
  }
  private allowed(w: VerifyWindow): boolean {
    if (w.reason) return false
    if (this.configs.get(w.rule) !== w.config) w.reason = '本轮本机验证配置已变更'
    else if (!w.requested) w.reason = '规则缺少有效的本机绝对 cwd'
    else if (pathKey(readCwd(w.cwdOf, w.rule)) !== pathKey(w.requested)) w.reason = '规则 cwd 已变更'
    else {
      try { if (this.deps.isTrustedLocal?.(w.provider, w.rule, w.requested) === true) return true } catch { /* 未能证明本机授权 */ }
      w.reason = '未确认来自已授权的本机提供方和规则'
    }
    return false
  }
  private async checkedRepo(w: VerifyWindow): Promise<Repository | null> {
    if (!this.allowed(w)) return null
    const r = await repository(w.requested)
    if (!r || (w.repo && (w.repo.identity !== r.identity || pathKey(w.repo.cwd) !== pathKey(r.cwd) || pathKey(w.repo.root) !== pathKey(r.root)))) {
      w.reason = 'cwd 不存在、不是 Git 工作区或已更换仓库'; return null
    }
    // 即使配置的路径是 junction，也不能把授权悄悄转移到未授权的解析目标。
    if (pathKey(r.cwd) !== pathKey(w.requested)) {
      try { if (this.deps.isTrustedLocal?.(w.provider, w.rule, r.cwd) !== true) w.reason = '未授权 cwd 的真实目标' }
      catch { w.reason = '未授权 cwd 的真实目标' }
    }
    return this.allowed(w) ? r : null
  }
  private context(w: VerifyWindow): void {
    if (!w.repo || !this.allowed(w)) return
    try {
      const c = this.deps.contextOf?.(w.provider, w.runId, w.rule, w.repo.cwd)
      w.foreground ||= c?.foregroundActive === true; w.crossRound ||= c?.crossRound === true
    } catch { /* 可选标注取不到，保持未知 */ }
  }
  private markPeers(w: VerifyWindow): void {
    for (const o of this.windows.values()) {
      if (o === w || o.reason || o.closing || o.missingSince !== undefined) continue
      if (pathKey(o.requested) !== pathKey(w.requested) && (!w.repo || o.repo?.identity !== w.repo.identity)) continue
      w.peers.add(keyOf(o.provider, o.runId)); o.peers.add(keyOf(w.provider, w.runId))
    }
  }
  private async capture(w: VerifyWindow): Promise<void> {
    const r = await this.checkedRepo(w)
    if (!r) return
    w.repo = r
    if (!w.closing) this.markPeers(w)
    this.context(w)
    // git-baseline 按仓库根解释 status 路径；命令却必须在用户选中的（可能是子目录的）cwd。
    const b = await this.deps.capture?.(r.root)
    if (!b || pathKey(normalize(b.cwd)) !== pathKey(r.root)) w.reason = '未取得本轮工作区基线'
    else w.baseline = { ...b, head: oid(b.head) ?? undefined }
  }
  private sample(w: VerifyWindow): Promise<void> | undefined {
    if (w.sampling || w.closing || !this.allowed(w) || this.now() < w.nextSample) return w.sampling
    w.nextSample = this.now() + LIVE_INTERVAL
    w.sampling = (async () => {
      await w.ready
      if (w.closing || !w.baseline || !this.deps.diff || !await this.checkedRepo(w)) return
      if (w.closing || !this.allowed(w)) return
      const n = (await this.deps.diff(w.baseline))?.files ?? 0
      if (!w.closing && w.missingSince === undefined && this.allowed(w) && w.live !== n) {
        w.live = n; this.notify('live', w)
      }
    })().catch(() => { /* 没有新样本，不能虚报为零 */ }).finally(() => { w.sampling = undefined })
    return w.sampling
  }

  /** 一次 provider 状态观察。忽略返回值与旧 index.ts 兼容；需要同步锚点时可以 await。 */
  async observe(data: SuperProviderData, providerId: string, cwdOf: CwdOf): Promise<void> {
    try {
      const now = this.now(), jobs: Promise<void>[] = []
      const active = new Map<number, SuperProviderData['work'][number]>(), ended = new Map<number, SuperProviderData['history'][number]>()
      const conflicts = new Set<number>()
      for (const x of data.work || []) {
        if (x?.provider !== providerId || !validId(x.runId) || !x.rule) continue
        const old = active.get(x.runId)
        if (old && (old.rule !== x.rule || old.state !== x.state)) conflicts.add(x.runId)
        active.set(x.runId, x)
      }
      for (const x of data.history || []) {
        if (x?.provider !== providerId || !validId(x.runId) || !x.rule) continue
        const old = ended.get(x.runId)
        if (active.has(x.runId) || (old && (old.rule !== x.rule || old.outcome !== x.outcome))) conflicts.add(x.runId)
        ended.set(x.runId, x)
      }
      // 先结束旧轮再开新窗；别的 provider 的 change 不准触碰本 provider 的窗口。
      for (const w of this.windows.values()) {
        if (w.provider !== providerId) continue
        const a = active.get(w.runId), h = ended.get(w.runId)
        if (conflicts.has(w.runId) || (a && a.rule !== w.rule) || (h && h.rule !== w.rule)) { this.discard(w); continue }
        w.cwdOf = cwdOf
        if (w.closing) { jobs.push(w.closing); continue }
        this.context(w)
        if (a) {
          w.missingSince = undefined
          continue
        }
        if (h) {
          if (h.summary) w.text = w.text ? `${w.text}\n${h.summary}` : h.summary // M4：终态 summary 拼进证据文本
          const t = h.finishedAt
          if (t != null && t >= w.claimedAt && t <= now && now - t <= FRESH && ['done', 'nothing', 'cancelled'].includes(h.outcome)) {
            jobs.push(this.finish(providerId, w.runId, w.rule, h.outcome === 'cancelled' ? 'cancel' : 'finish'))
          } else this.discard(w)
        } else {
          w.missingSince ??= now
          if (now - w.missingSince > FRESH) this.discard(w)
        }
      }
      for (const id of ended.keys()) this.remember(providerId, id) // history 单独到达绝不凭空开窗
      for (const x of active.values()) {
        if (x.state !== 'claimed') continue
        const key = keyOf(providerId, x.runId)
        let w = this.windows.get(key)
        if (!w) {
          const retired = this.retired.get(providerId)
          if (conflicts.has(x.runId)) { this.remember(providerId, x.runId); continue }
          if (retired && (x.runId <= retired.floor || retired.ids.has(x.runId))) continue
          const config = this.configs.get(x.rule)
          if (!config?.enabled) { this.remember(providerId, x.runId); continue }
          w = { provider: providerId, runId: x.runId, rule: x.rule, config, cwdOf, requested: readCwd(cwdOf, x.rule), claimedAt: now, ready: Promise.resolve(), nextSample: 0, peers: new Set() }
          this.windows.set(key, w)
          if (this.allowed(w)) {
            this.markPeers(w)
            const opened = w
            w.ready = this.capture(w).catch(() => { opened.reason = '未取得本轮工作区基线' })
          }
        }
        if (x.summary) w.text = x.summary // M4：工作卡 summary 随快照滚动更新（证据文本，只读；新建窗口即捕获首份）
        const job = this.sample(w)
        if (job) jobs.push(job)
      }
      await Promise.all(jobs)
    } catch { /* 验证门是旁路，永不阻塞 provider */ }
  }

  /** 只接收主进程从新鲜 runs 行提取的真实终态，不从卡片、动画脉冲或历史重放创建窗口。 */
  finish(providerId: string, runId: number, rule: string, type: Terminal): Promise<void> {
    const w = this.windows.get(keyOf(providerId, runId))
    if (!w || w.rule !== rule || (type !== 'finish' && type !== 'cancel')) return Promise.resolve()
    return w.closing ??= this.finalize(w, type)
  }
  private async finalize(w: VerifyWindow, type: Terminal): Promise<void> {
    const started = this.now(), ev: SuperVerifyResult = { state: 'skip', git: { used: false, from: null, to: null }, ms: 0, notes: [] }
    try {
      await w.ready; await w.sampling
      const r = await this.checkedRepo(w), b = w.baseline
      if (r && b) {
        this.context(w)
        const from = b.head || null, to = oid(await gitOut(r.root, ['rev-parse', '--verify', 'HEAD']))
        ev.git = { used: true, from, to }
        // diffSinceBaseline 原本也计入已提交路径。工作区段单独算，不要把 committed 再算一次。
        const wt = await this.deps.diff?.({ ...b, head: undefined, cache: undefined })
        if (wt) ev.git.worktree = { files: wt.files, added: wt.added, removed: wt.removed, paths: (wt.paths || []).map(({ path, status }) => ({ path, status })) }
        if (!from || !to) ev.notes!.push('HEAD 缺失，跳过提交区间统计')
        else if (from !== to) {
          const out = await gitOut(r.root, ['diff', '--no-ext-diff', '--no-textconv', '--shortstat', from, to, '--'])
          const m = /^(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?$/.exec(out ?? '')
          if (m) ev.git.committed = { files: +m[1], added: +(m[2] || 0), removed: +(m[3] || 0) }
          else if (out === '') ev.git.committed = { files: 0, added: 0, removed: 0 }
          else ev.notes!.push('未取得提交区间统计')
        }
        const arts = w.config.artifacts || []
        const jsons = w.config.jsonArtifacts || []
        const readbacks = w.config.readback || []
        if (!w.config.commands.length && !arts.length && !jsons.length && !readbacks.length) ev.reason = '未配置验证命令，仅提供 Git 证据'
        else if (!w.config.commands.length && (arts.length || jsons.length || readbacks.length)) ev.reason = '未配置验证命令，仅做产物/JSON/读回检查与 Git 证据'
        for (const command of w.config.commands) {
          if (!await this.checkedRepo(w) || !this.allowed(w)) break // 每次 spawn 前重验；不能借前一条命令的 cwd/授权
          const timeout = w.config.timeoutMs ?? 120_000
          const rows = this.deps.runCommands ? await this.deps.runCommands([command], timeout, r.cwd) : [await runPowerShell(command, timeout, r.cwd)]
          if (rows.length !== 1 || rows[0]?.command !== command || !Number.isInteger(rows[0].exitCode)) { ev.reason = '未取得命令的退出码'; break }
          ev.commands ??= []
          ev.commands.push(rows[0])
        }
        // 产物检查：相对 cwd 的路径，存在且非空（size>0）才算通过；越出 cwd 直接失败，防止借产物检查探测任意文件。
        if (arts.length && this.allowed(w)) {
          ev.artifacts = []
          for (const p of arts) {
            if (!this.allowed(w)) break
            const target = normalize(join(r.cwd, p))
            const rel = relative(r.cwd, target)
            if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
              ev.artifacts.push({ path: p, exists: false, size: 0 })
              ev.notes!.push(`产物路径越出 cwd：${p}`)
              continue
            }
            try {
              const st = await stat(target)
              const ok = st.isFile() && st.size > 0
              ev.artifacts.push({ path: p, exists: ok, size: st.size })
            } catch {
              ev.artifacts.push({ path: p, exists: false, size: 0 })
            }
          }
          for (const a of ev.artifacts) if (!a.exists) ev.notes!.push(`产物缺失或为空：${a.path}`)
        }
        // JSON 产物：必须存在且可解析（schema evaluator 的最小形态；不做业务字段校验）
        if (jsons.length && this.allowed(w)) {
          ev.jsonArtifacts = []
          for (const p of jsons) {
            if (!this.allowed(w)) break
            const target = normalize(join(r.cwd, p))
            const rel = relative(r.cwd, target)
            if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
              ev.jsonArtifacts.push({ path: p, valid: false, error: '路径越出 cwd' })
              continue
            }
            try {
              const text = await readFile(target, 'utf8')
              JSON.parse(text)
              ev.jsonArtifacts.push({ path: p, valid: true })
            } catch (e) {
              ev.jsonArtifacts.push({ path: p, valid: false, error: String((e as Error)?.message || e).slice(0, 120) })
            }
          }
          for (const j of ev.jsonArtifacts) if (!j.valid) ev.notes!.push(`JSON 产物无效：${j.path}${j.error ? `（${j.error}）` : ''}`)
        }
        // 外部读回：执行只读命令，输出必须包含期望文本（如回写后读回目标状态）
        if (readbacks.length && this.allowed(w)) {
          ev.readback = []
          for (const rb of readbacks) {
            if (!this.allowed(w)) break
            const timeout = w.config.timeoutMs ?? 120_000
            const rows = this.deps.runCommands ? await this.deps.runCommands([rb.command], timeout, r.cwd) : [await runPowerShell(rb.command, timeout, r.cwd)]
            const row = rows[0]
            if (!row || rows.length !== 1) {
              ev.readback.push({ command: rb.command, expect: rb.expect, found: false, exitCode: -1, ms: 0 })
              continue
            }
            const found = row.exitCode === 0 && String(row.outputTail || '').includes(rb.expect)
            ev.readback.push({ command: rb.command, expect: rb.expect, found, exitCode: row.exitCode, ms: row.ms, ...(row.outputTail ? { outputTail: row.outputTail.slice(0, 300) } : {}) })
          }
          for (const rb of ev.readback) if (!rb.found) ev.notes!.push(`读回未命中：${rb.command}（期望包含「${rb.expect}」）`)
        }
        const commandsReady = w.config.commands.length === 0 || ev.commands?.length === w.config.commands.length
        const anyCheck = w.config.commands.length > 0 || arts.length > 0 || jsons.length > 0 || readbacks.length > 0
        if (this.allowed(w) && commandsReady && anyCheck) {
          const cmdFail = ev.commands?.some((c) => c.exitCode !== 0) ?? false
          const artFail = ev.artifacts?.some((a) => !a.exists) ?? false
          const jsonFail = ev.jsonArtifacts?.some((j) => !j.valid) ?? false
          const readbackFail = ev.readback?.some((r) => !r.found) ?? false
          ev.state = cmdFail || artFail || jsonFail || readbackFail ? 'fail' : 'pass'
        }
      }
    } catch { ev.reason = '未能完成 Git 取证或启动本机验证命令' }
    if (w.reason) ev.reason = w.reason
    if (w.peers.size) ev.notes!.push(`窗口与 ${w.peers.size} 个并行轮重叠（同工作区，改动归属可能互相污染）`)
    if (w.foreground) ev.notes!.push('窗口与前台会话重叠')
    if (w.crossRound) ev.notes!.push('跨轮会话，改动窗口可能与相邻轮重叠')
    if (type === 'cancel') ev.notes!.push('这一轮被取消，验证门仍然出证据（改动仍在）')
    // M4 Polarion 需求闭环（岛侧只读打标）：本轮 summary+工作卡文本提取需求 ID 进证据，
    // 供展示与「独立读回命令」核验对账；岛仍绝不直接写 Polarion，写回动作只由 Agent 经 MCP 执行。
    // pattern 来自本轮窗口锁定的规则配置快照；缺失/非法由 extractRequirementIds 回退默认。
    const reqIds = extractRequirementIds(w.text || '', w.config.requirementIdPattern)
    if (reqIds.length) ev.requirementIds = reqIds
    const key = keyOf(w.provider, w.runId)
    if (this.windows.get(key) !== w) return
    this.windows.delete(key); this.remember(w.provider, w.runId)
    ev.ms = this.now() - started
    this.results.set(key, ev)
    if (this.results.size > CACHE_LIMIT) this.results.delete(this.results.keys().next().value!)
    this.notify('evidence', w) // 锁已退役、证据已入缓存；回调立即重画同一帧也不会再执行
  }
}
