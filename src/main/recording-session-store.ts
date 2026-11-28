import { appendFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { RecordingSessionCreateInput, RecordingSessionManifest } from '../shared/protocol'

const safeName = (value: unknown): string => String(value || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim().slice(0, 80) || 'recording'
const positiveInteger = (value: unknown, fallback: number): number => {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(1, Math.round(number)) : fallback
}

export class RecordingSessionStore {
  private readonly root: string
  private manifests = new Map<string, RecordingSessionManifest>()
  private queues = new Map<string, Promise<void>>()
  // 冷启动后台化：initialize 的磁盘扫描改为 fire-and-forget 后，就绪前的调用由这扇门兜住
  private readyPromise: Promise<void> | null = null

  constructor(root: string) { this.root = root }

  private manifestPath(id: string): string { return join(this.root, `${id}.json`) }
  private mediaPath(manifest: RecordingSessionManifest): string { return join(this.root, manifest.fileName) }

  /** 就绪门：扫描进行中写操作必须排队——否则 readdir 撞上新建的活跃 .part，会把录制中的会话误标成 interrupted */
  private gate(): Promise<void> { return this.readyPromise ?? Promise.resolve() }

  /** 供 IPC 读路径等待扫描完成（未就绪时 list/getFile 会短暂返回空表/miss） */
  whenReady(): Promise<void> { return this.gate() }

  /** 幂等：重复调用返回同一份扫描 promise（index.ts 后台化调用 + 测试显式 await 共用） */
  initialize(): Promise<void> {
    if (!this.readyPromise) this.readyPromise = this.scanRoot()
    return this.readyPromise
  }

  /** 同会话磁盘操作串行化：finalize/discard 的 rename/rm 也必须与 append 同队列，否则队列排空后新到的分片会按旧路径重建孤儿文件 */
  private enqueue<T>(id: string, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(id) || Promise.resolve()
    const run = previous.then(task, task)
    this.queues.set(id, run.then(() => undefined, () => undefined))
    return run
  }

  private async persist(manifest: RecordingSessionManifest): Promise<void> {
    const target = this.manifestPath(manifest.id)
    const temporary = `${target}.tmp`
    await writeFile(temporary, JSON.stringify(manifest, null, 2), 'utf8')
    await rename(temporary, target)
  }

  /** 磁盘扫描：把既有会话清单装进内存，并给"录制中"的残留标记 interrupted（上次进程被杀的恢复入口） */
  private async scanRoot(): Promise<void> {
    await mkdir(this.root, { recursive: true })
    const files = await readdir(this.root).catch(() => [])
    for (const file of files.filter((name) => name.endsWith('.json'))) {
      try {
        const manifest = JSON.parse(await readFile(join(this.root, file), 'utf8')) as RecordingSessionManifest
        if (!manifest.id || !manifest.fileName) continue
        const media = await stat(this.mediaPath(manifest)).catch(() => null)
        if (!media?.isFile()) continue
        manifest.bytes = media.size
        if (manifest.status === 'recording') manifest.status = 'interrupted'
        this.manifests.set(manifest.id, manifest)
        await this.persist(manifest)
      } catch { /* ignore corrupt recovery entries */ }
    }
  }

  async create(input: RecordingSessionCreateInput): Promise<RecordingSessionManifest> {
    await this.gate()
    await mkdir(this.root, { recursive: true })
    const id = `recording-${Date.now()}-${randomUUID().slice(0, 8)}`
    const now = Date.now()
    const mimeType = String(input.mimeType || 'video/webm').slice(0, 160)
    const manifest: RecordingSessionManifest = {
      id,
      name: safeName(input.name),
      mimeType,
      sourceName: String(input.sourceName || '未知来源').slice(0, 200),
      sourceKind: input.sourceKind === 'window' ? 'window' : 'screen',
      width: Math.max(2, positiveInteger(input.width, 1920)),
      height: Math.max(2, positiveInteger(input.height, 1080)),
      fps: Math.min(240, positiveInteger(input.fps, 30)),
      hasAudio: Boolean(input.hasAudio),
      status: 'recording',
      createdAt: now,
      updatedAt: now,
      durationMs: 0,
      bytes: 0,
      chunks: 0,
      // 扩展名跟随实际容器：录 MP4 时不能写成 .webm（导出旁路要靠它判断能否直通封装）。
      // 就地推导而不 import '../shared/recording-format'：本文件被 raw-node 测试直接加载，
      // 顶层不得有无扩展名的相对运行时导入（见 AGENTS.md 工程约束 1）。
      fileName: `${id}.${/mp4/i.test(mimeType) ? 'mp4' : 'webm'}.part`
    }
    const mediaPath = this.mediaPath(manifest)
    await writeFile(mediaPath, new Uint8Array())
    try {
      await this.persist(manifest)
    } catch (error) {
      await Promise.all([
        rm(mediaPath, { force: true }),
        rm(this.manifestPath(id), { force: true }),
        rm(`${this.manifestPath(id)}.tmp`, { recursive: true, force: true })
      ]).catch(() => {})
      throw error
    }
    this.manifests.set(id, manifest)
    return { ...manifest }
  }

  async append(id: string, chunkIndex: number, data: ArrayBuffer | Uint8Array): Promise<RecordingSessionManifest> {
    await this.gate()
    const manifest = this.manifests.get(id)
    if (!manifest || manifest.status !== 'recording') throw new Error('录制会话不存在或已结束')
    if (chunkIndex !== manifest.chunks) throw new Error(`录制分片顺序异常：期望 ${manifest.chunks}，收到 ${chunkIndex}`)
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : data
    if (!bytes.byteLength) return { ...manifest }
    if (bytes.byteLength > 128 * 1024 * 1024) throw new Error('单个录制分片超过 128MB')
    await this.enqueue(id, async () => {
      // 任务真正执行时复核：discard/finalize 排在前面时，本分片必须丢弃（否则按旧路径 appendFile 重建孤儿文件）
      if (this.manifests.get(id) !== manifest || manifest.status !== 'recording') return
      await appendFile(this.mediaPath(manifest), bytes)
      manifest.bytes += bytes.byteLength
      manifest.chunks++
      manifest.updatedAt = Date.now()
      if (manifest.chunks % 5 === 0) await this.persist(manifest)
    })
    return { ...manifest }
  }

  async finalize(id: string, durationMs: number): Promise<{ manifest: RecordingSessionManifest; filePath: string }> {
    await this.gate()
    const manifest = this.manifests.get(id)
    if (!manifest) throw new Error('录制会话不存在')
    return this.enqueue(id, async () => {
      const previous = { ...manifest }
      const currentPath = this.mediaPath(previous)
      const finalName = previous.fileName.endsWith('.part') ? previous.fileName.slice(0, -5) : previous.fileName
      const finalPath = join(this.root, finalName)
      const needsRename = currentPath !== finalPath
      if (needsRename) await rename(currentPath, finalPath)
      try {
        const next: RecordingSessionManifest = {
          ...previous,
          fileName: finalName,
          durationMs: Math.max(0, Number(durationMs) || previous.durationMs),
          status: 'ready',
          updatedAt: Date.now(),
          bytes: (await stat(finalPath)).size
        }
        await this.persist(next)
        this.manifests.set(id, next)
        return { manifest: { ...next }, filePath: finalPath }
      } catch (error) {
        if (needsRename) await rename(finalPath, currentPath).catch(() => {})
        throw error
      }
    })
  }

  async recover(id: string): Promise<{ manifest: RecordingSessionManifest; filePath: string }> {
    const manifest = this.manifests.get(id)
    if (!manifest) throw new Error('恢复记录不存在')
    return this.finalize(id, manifest.durationMs)
  }

  list(): RecordingSessionManifest[] {
    return [...this.manifests.values()].sort((a, b) => b.updatedAt - a.updatedAt).map((manifest) => ({ ...manifest }))
  }

  getFile(id: string): { manifest: RecordingSessionManifest; filePath: string } | null {
    const manifest = this.manifests.get(id)
    return manifest ? { manifest: { ...manifest }, filePath: this.mediaPath(manifest) } : null
  }

  async discard(id: string): Promise<void> {
    await this.gate()
    const manifest = this.manifests.get(id)
    if (!manifest) return
    await this.enqueue(id, async () => {
      this.manifests.delete(id)
      await Promise.all([
        rm(this.mediaPath(manifest), { force: true }),
        rm(this.manifestPath(id), { force: true }),
        rm(`${this.manifestPath(id)}.tmp`, { force: true })
      ])
    }).catch(() => {})
    this.queues.delete(id)
  }
}
