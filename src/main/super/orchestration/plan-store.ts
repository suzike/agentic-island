// 循环平台 v2：计划版本库（Plan Store）。
// - 每个 planId 一个目录：manifest.json + revisions/<n>/plan.json；
// - 原子写（tmp + rename）；revision 内容不可覆盖（同 hash 幂等，异 hash 拒绝）；
// - 保留最近 MAX_REVISIONS 个 revision，旧目录尽力清理；
// - 写入后读回并核对 hash（这个项目被“写成功但内容不对”坑过，见 AGENTS.md 约束 11）。
// raw-node 可直载：顶层只 import node 内置与类型；运行时共享函数用 .ts 显式扩展名（同 verify-gate 先例）。

import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { OrchestrationPlan, PlanRevisionState, PlanSummary } from '../../../shared/super-orchestration'

const MAX_REVISIONS = 20

export interface PlanRevisionEntry {
  revision: number
  hash: string
  at: number
  title: string
  /** 候选/已保存/已部署/已放弃；旧 manifest 缺省按 candidate 展示 */
  state?: PlanRevisionState
  /** 部署时间（state=deployed 时写入） */
  deployedAt?: number
  /** 本次部署覆盖/新增的规则名（回滚与审计用） */
  ruleNames?: string[]
}

export interface PlanManifest {
  version: 1
  planId: string
  title: string
  latestRevision: number
  latestHash: string
  createdAt: number
  updatedAt: number
  revisions: PlanRevisionEntry[]
}

export type PlanSaveResult =
  | { ok: true; dir: string; manifest: PlanManifest; hash: string; created: boolean }
  | { ok: false; error: string }

const PLAN_ID_RE = /^[a-z0-9][a-z0-9-]*$/

export class PlanStore {
  private root: string
  private now: () => number
  /** 同一 planId 的 save/mark 串行化：manifest 是读-改-写，并发会让后写者覆盖先写条目。 */
  private locks = new Map<string, Promise<void>>()

  constructor(root: string, now: () => number = Date.now) {
    this.root = root
    this.now = now
  }

  private withLock<T>(planId: string, fn: () => Promise<T>): Promise<T> {
    const key = planId || '_'
    const prev = this.locks.get(key) ?? Promise.resolve()
    const run = prev.then(fn, fn)
    this.locks.set(key, run.then(() => undefined, () => undefined))
    return run
  }

  private planDir(planId: string): string {
    return join(this.root, planId)
  }

  private async readManifest(planId: string): Promise<PlanManifest | null> {
    try {
      const raw = JSON.parse(await readFile(join(this.planDir(planId), 'manifest.json'), 'utf8')) as unknown
      if (!raw || typeof raw !== 'object') return null
      const m = raw as PlanManifest
      return m.version === 1 && typeof m.planId === 'string' && Array.isArray(m.revisions) ? m : null
    } catch {
      return null
    }
  }

  private async writeAtomic(path: string, text: string): Promise<void> {
    const tmp = `${path}.${this.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`
    await writeFile(tmp, text, 'utf8')
    await rename(tmp, path)
  }

  /** 保存一版计划。同 revision 同内容幂等；同 revision 异内容拒绝（revision 不可复用）。
   *  hash 由调用方（共享编译器）计算并传入：Store 只负责持久化与读回字节核对，不重复实现内容身份。 */
  save(plan: OrchestrationPlan, hash: string): Promise<PlanSaveResult> {
    return this.withLock(String(plan?.id || ''), () => this.saveLocked(plan, hash))
  }

  private async saveLocked(plan: OrchestrationPlan, hash: string): Promise<PlanSaveResult> {
    if (!plan || plan.schemaVersion !== 1) return { ok: false, error: '计划 schemaVersion 必须是 1' }
    if (!PLAN_ID_RE.test(String(plan.id || ''))) return { ok: false, error: '计划 id 只能用小写字母/数字/连字符，且以字母或数字开头' }
    if (!Number.isSafeInteger(plan.revision) || plan.revision < 1) return { ok: false, error: '计划 revision 必须是正整数' }
    if (!/^[0-9a-f]{8}$/.test(String(hash || ''))) return { ok: false, error: '缺少合法的计划内容 hash' }
    const dir = this.planDir(plan.id)
    const revDir = join(dir, 'revisions', String(plan.revision))
    const revFile = join(revDir, 'plan.json')
    const text = JSON.stringify(plan, null, 2) + '\n'
    try {
      await mkdir(revDir, { recursive: true })
      const existing = await readFile(revFile, 'utf8').catch(() => null)
      if (existing !== null) {
        if (existing !== text) return { ok: false, error: `revision ${plan.revision} 已存在且内容不同——revision 不可复用，请递增后再保存` }
        // 同内容幂等：补齐 manifest 后返回
        const manifest = await this.touchManifest(plan, hash)
        return { ok: true, dir, manifest, hash, created: false }
      }
      await this.writeAtomic(revFile, text)
      // 读回核对：写成功 ≠ 内容正确（字节级一致才算落盘成功）
      const back = await readFile(revFile, 'utf8')
      if (back !== text) return { ok: false, error: '计划写入后读回内容不一致（磁盘内容可能损坏或写入被截断）' }
      const manifest = await this.touchManifest(plan, hash)
      await this.prune(plan.id, manifest)
      return { ok: true, dir, manifest, hash, created: true }
    } catch (e) {
      return { ok: false, error: `计划保存失败：${String((e as Error)?.message || e).slice(0, 200)}` }
    }
  }

  private async touchManifest(plan: OrchestrationPlan, hash: string): Promise<PlanManifest> {
    const at = this.now()
    const prev = await this.readManifest(plan.id)
    const prevEntry = prev?.revisions.find((r) => r.revision === plan.revision)
    const entry: PlanRevisionEntry = {
      revision: plan.revision,
      hash,
      at,
      title: plan.title || plan.id,
      // 同版重新落盘保留既有状态（已保存的版本不会因为幂等重放退回候选）
      state: prevEntry?.state ?? 'candidate'
    }
    const revisions = [...(prev?.revisions || []).filter((r) => r.revision !== plan.revision), entry]
      .sort((a, b) => a.revision - b.revision)
    const manifest: PlanManifest = {
      version: 1,
      planId: plan.id,
      title: plan.title || prev?.title || plan.id,
      latestRevision: Math.max(plan.revision, prev?.latestRevision || 0),
      latestHash: plan.revision >= (prev?.latestRevision || 0) ? hash : (prev?.latestHash || hash),
      createdAt: prev?.createdAt || at,
      updatedAt: at,
      revisions
    }
    await this.writeAtomic(join(this.planDir(plan.id), 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
    return manifest
  }

  /** 只保留最近 MAX_REVISIONS 个 revision；已部署版本永不裁剪（规则绑定/回滚仍可能引用）。 */
  private async prune(planId: string, manifest: PlanManifest): Promise<void> {
    const recent = manifest.revisions.slice(-MAX_REVISIONS)
    const keepRevs = new Set([...recent, ...manifest.revisions.filter((r) => r.state === 'deployed')].map((r) => r.revision))
    const keep = manifest.revisions.filter((r) => keepRevs.has(r.revision))
    const dropped = manifest.revisions.filter((r) => !keepRevs.has(r.revision))
    if (!dropped.length) return
    const next: PlanManifest = { ...manifest, revisions: keep.map((r) => ({ ...r })) }
    await this.writeAtomic(join(this.planDir(planId), 'manifest.json'), JSON.stringify(next, null, 2) + '\n')
    for (const r of dropped) {
      await rm(join(this.planDir(planId), 'revisions', String(r.revision)), { recursive: true, force: true }).catch(() => {})
    }
  }

  async list(): Promise<PlanSummary[]> {
    let names: string[]
    try { names = await readdir(this.root) } catch { return [] }
    const out: PlanSummary[] = []
    for (const name of names) {
      if (!PLAN_ID_RE.test(name)) continue
      const m = await this.readManifest(name)
      if (!m) continue
      out.push({
        planId: m.planId,
        title: m.title,
        latestRevision: m.latestRevision,
        latestHash: m.latestHash,
        createdAt: m.createdAt,
        updatedAt: m.updatedAt,
        revisions: m.revisions
      })
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  async get(planId: string, revision?: number): Promise<{ ok: true; plan: OrchestrationPlan; hash: string } | { ok: false; error: string }> {
    if (!PLAN_ID_RE.test(String(planId || ''))) return { ok: false, error: '计划 id 不合法' }
    const m = await this.readManifest(planId)
    if (!m) return { ok: false, error: `找不到计划 ${planId}` }
    const rev = revision ?? m.latestRevision
    try {
      const plan = JSON.parse(await readFile(join(this.planDir(planId), 'revisions', String(rev), 'plan.json'), 'utf8')) as OrchestrationPlan
      const hash = m.revisions.find((r) => r.revision === rev)?.hash || ''
      return { ok: true, plan, hash }
    } catch {
      return { ok: false, error: `找不到计划 ${planId} 的 revision ${rev}` }
    }
  }

  async manifest(planId: string): Promise<PlanManifest | null> {
    return PLAN_ID_RE.test(String(planId || '')) ? this.readManifest(planId) : null
  }

  /** 推进某一版的状态（候选 → 已保存/已部署/已放弃）。只改 manifest，不改 revision 内容。
   *  部署时记录时间与规则名（回滚审计）。 */
  mark(planId: string, revision: number, state: PlanRevisionState, meta?: { ruleNames?: string[] }): Promise<{ ok: true; manifest: PlanManifest } | { ok: false; error: string }> {
    return this.withLock(String(planId || ''), () => this.markLocked(planId, revision, state, meta))
  }

  private async markLocked(planId: string, revision: number, state: PlanRevisionState, meta?: { ruleNames?: string[] }): Promise<{ ok: true; manifest: PlanManifest } | { ok: false; error: string }> {
    if (!PLAN_ID_RE.test(String(planId || ''))) return { ok: false, error: '计划 id 不合法' }
    if (state !== 'candidate' && state !== 'saved' && state !== 'discarded' && state !== 'deployed') return { ok: false, error: '计划状态不合法' }
    const m = await this.readManifest(planId)
    if (!m) return { ok: false, error: `找不到计划 ${planId}` }
    const hit = m.revisions.find((r) => r.revision === revision)
    if (!hit) return { ok: false, error: `找不到计划 ${planId} 的 revision ${revision}` }
    hit.state = state
    if (state === 'deployed') {
      hit.deployedAt = this.now()
      if (Array.isArray(meta?.ruleNames)) hit.ruleNames = meta.ruleNames.map((s) => String(s)).filter(Boolean).slice(0, 20)
    }
    const next: PlanManifest = { ...m, updatedAt: this.now(), revisions: m.revisions.map((r) => ({ ...r })) }
    try {
      await this.writeAtomic(join(this.planDir(planId), 'manifest.json'), JSON.stringify(next, null, 2) + '\n')
      return { ok: true, manifest: next }
    } catch (e) {
      return { ok: false, error: `计划状态写入失败：${String((e as Error)?.message || e).slice(0, 200)}` }
    }
  }
}
