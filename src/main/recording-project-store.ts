import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { RecordingCursorSample, RecordingProjectDocument, RecordingProjectSaveInput, RecordingProjectSummary } from '../shared/protocol'

const MAX_PROJECT_BYTES = 8 * 1024 * 1024
const safeText = (value: unknown, limit: number): string => String(value || '').trim().slice(0, limit)
const finite = (value: unknown, fallback = 0): number => Number.isFinite(Number(value)) ? Number(value) : fallback
const clamp = (value: unknown, min: number, max: number, fallback = min): number => Math.min(max, Math.max(min, finite(value, fallback)))

/**
 * 光标轨迹按固定上限落盘：9 分钟 @12.5Hz 约 6.7k 个点（~190KB），仍远小于 8MB 工程上限。
 * 超过上限时按等间隔抽稀（保留首尾）而不是截断，否则长录制的后半段会完全没有轨迹。
 */
const MAX_CURSOR_SAMPLES = 60_000
function normalizeCursorTrack(input: unknown, durationMs: number): RecordingCursorSample[] {
  if (!Array.isArray(input) || !input.length) return []
  const cleaned: RecordingCursorSample[] = []
  for (const item of input) {
    const point = item as Partial<RecordingCursorSample>
    const t = clamp(point.t, 0, durationMs)
    const x = clamp(point.x, 0, 1, Number.NaN)
    const y = clamp(point.y, 0, 1, Number.NaN)
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    // 速度与实时运镜同量纲：归一化位移 × 10000。整屏横穿约 10000，上限取 5 倍余量防脏数据
    cleaned.push({ t, x, y, s: Math.max(0, Math.min(50_000, finite(point.s, 0))) })
    if (cleaned.length >= MAX_CURSOR_SAMPLES * 2) break
  }
  if (cleaned.length <= MAX_CURSOR_SAMPLES) return cleaned
  const stride = Math.ceil(cleaned.length / MAX_CURSOR_SAMPLES)
  const thinned = cleaned.filter((_, index) => index % stride === 0)
  const last = cleaned[cleaned.length - 1]
  if (thinned[thinned.length - 1] !== last) thinned.push(last)
  return thinned
}

export class RecordingProjectStore {
  private readonly root: string
  private projects = new Map<string, RecordingProjectDocument>()
  // 冷启动后台化：initialize 的磁盘扫描改为 fire-and-forget 后，就绪前的调用由这扇门兜住
  private readyPromise: Promise<void> | null = null

  constructor(root: string) { this.root = root }

  private projectPath(id: string): string { return join(this.root, `${id}.json`) }

  /** 就绪门：扫描进行中写操作排队——否则编辑旧工程会在项目表为空时被当成新建（丢掉原 id/createdAt） */
  private gate(): Promise<void> { return this.readyPromise ?? Promise.resolve() }

  /** 供 IPC 读路径等待扫描完成（未就绪时 list/load 短暂返回空表/miss） */
  whenReady(): Promise<void> { return this.gate() }

  /** 幂等：重复调用返回同一份扫描 promise（index.ts 后台化调用 + 测试显式 await 共用） */
  initialize(): Promise<void> {
    if (!this.readyPromise) this.readyPromise = this.scanRoot()
    return this.readyPromise
  }

  private async persist(project: RecordingProjectDocument): Promise<void> {
    const body = JSON.stringify(project, null, 2)
    if (Buffer.byteLength(body, 'utf8') > MAX_PROJECT_BYTES) throw new Error('录屏工程超过 8MB，请清理过长的 AI 结果后重试')
    const target = this.projectPath(project.id)
    const temporary = `${target}.tmp`
    await writeFile(temporary, body, 'utf8')
    await rename(temporary, target)
  }

  /** 磁盘扫描：把既有工程装进内存，并给旧版本工程补默认字段 */
  private async scanRoot(): Promise<void> {
    await mkdir(this.root, { recursive: true })
    const files = await readdir(this.root).catch(() => [])
    for (const file of files.filter((name) => name.startsWith('project-') && name.endsWith('.json'))) {
      try {
        const project = JSON.parse(await readFile(join(this.root, file), 'utf8')) as RecordingProjectDocument
        if (project.schema !== 'agentic-island-recording-project/v2' || !project.id || !project.sessionId) continue
        // v0.6.14 之前的工程没有光标轨迹字段，补成空数组，避免下游到处判 undefined
        if (!Array.isArray(project.cursorTrack)) project.cursorTrack = []
        if (!Array.isArray(project.clickTrack)) project.clickTrack = []
        if (!Array.isArray(project.motionKeyframes)) project.motionKeyframes = []
        if (!Array.isArray(project.keyTrack)) project.keyTrack = []
        if (typeof project.exportMotionReady !== 'boolean') project.exportMotionReady = false
        this.projects.set(project.id, project)
      } catch { /* ignore damaged project files without blocking app startup */ }
    }
  }

  async save(input: RecordingProjectSaveInput): Promise<RecordingProjectDocument> {
    await this.gate()
    const sessionId = safeText(input.sessionId, 160)
    if (!sessionId) throw new Error('录屏工程缺少素材会话')
    const previous = input.id ? this.projects.get(input.id) : undefined
    const id = previous?.id || `project-${Date.now()}-${randomUUID().slice(0, 8)}`
    const now = Date.now()
    const durationMs = clamp(input.durationMs, 0, 7 * 24 * 60 * 60 * 1000)
    const segments = (input.edit?.segments || []).slice(0, 200).map((segment, index) => ({
      id: safeText(segment.id, 120) || `segment-${index + 1}`,
      startMs: clamp(segment.startMs, 0, durationMs),
      endMs: clamp(segment.endMs, 0, durationMs),
      enabled: segment.enabled !== false,
      label: safeText(segment.label, 120)
    })).filter((segment) => segment.endMs > segment.startMs)
    const project: RecordingProjectDocument = {
      schema: 'agentic-island-recording-project/v2',
      id,
      sessionId,
      name: safeText(input.name, 100) || '未命名录屏工程',
      createdAt: previous?.createdAt || now,
      updatedAt: now,
      source: input.source ? { name: safeText(input.source.name, 200), kind: input.source.kind === 'window' ? 'window' : 'screen', displayId: safeText(input.source.displayId, 100) || undefined } : null,
      durationMs,
      size: { width: Math.round(clamp(input.size?.width, 2, 16384, 1920)), height: Math.round(clamp(input.size?.height, 2, 16384, 1080)) },
      fps: Math.round(clamp(input.fps, 1, 240, 30)),
      hasAudio: Boolean(input.hasAudio),
      edit: { ...input.edit, speed: clamp(input.edit?.speed, 0.1, 8, 1), segments },
      timeline: (input.timeline || []).slice(0, 500).map((item) => ({ at: clamp(item.at, 0, durationMs), type: item.type, label: safeText(item.label, 160) })),
      transcript: {
        model: safeText(input.transcript?.model, 120) || 'whisper-1',
        language: input.transcript?.language === 'zh' || input.transcript?.language === 'en' ? input.transcript.language : 'auto',
        segments: (input.transcript?.segments || []).slice(0, 20_000).map((item) => ({ startMs: clamp(item.startMs, 0, durationMs), endMs: clamp(item.endMs, 0, durationMs), text: safeText(item.text, 2000) })).filter((item) => item.text && item.endMs >= item.startMs)
      },
      cursorTrack: normalizeCursorTrack(input.cursorTrack, durationMs),
      clickTrack: normalizeCursorTrack(input.clickTrack, durationMs),
      // 按键角标：只存"快捷键与导航键"的标签，不含任何正文内容
      keyTrack: (input.keyTrack || [])
        .slice(0, 20_000)
        .map((item) => ({ t: clamp(item.t, 0, durationMs), label: safeText(item.label, 24) }))
        .filter((item) => item.label)
        .sort((a, b) => a.t - b.t),
      // 运镜点是人工编辑的结果，按素材时间归一化后原样保留（数量本来就只有几十个）
      motionKeyframes: (input.motionKeyframes || [])
        .slice(0, 500)
        .map((point) => ({
          t: clamp(point.t, 0, durationMs),
          x: clamp(point.x, 0, 1, 0.5),
          y: clamp(point.y, 0, 1, 0.5),
          zoom: clamp(point.zoom, 1, 4, 1)
        }))
        .sort((a, b) => a.t - b.t),
      exportMotionReady: Boolean(input.exportMotionReady),
      workspace: {
        timelineZoom: clamp(input.workspace?.timelineZoom, 0.5, 8, 1),
        timelineSnap: input.workspace?.timelineSnap !== false,
        videoTrackLocked: Boolean(input.workspace?.videoTrackLocked),
        markerTrackLocked: Boolean(input.workspace?.markerTrackLocked),
        aiEditMode: input.workspace?.aiEditMode === 'tutorial' || input.workspace?.aiEditMode === 'dynamic' ? input.workspace.aiEditMode : 'conservative'
      },
      aiResults: (input.aiResults || []).slice(0, 80).map((item) => ({ id: finite(item.id, now), label: safeText(item.label, 120), text: safeText(item.text, 20_000), error: Boolean(item.error) }))
    }
    await this.persist(project)
    this.projects.set(id, project)
    return structuredClone(project)
  }

  list(): RecordingProjectSummary[] {
    return [...this.projects.values()].sort((a, b) => b.updatedAt - a.updatedAt).map((project) => ({
      id: project.id,
      sessionId: project.sessionId,
      name: project.name,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      durationMs: project.durationMs,
      width: project.size.width,
      height: project.size.height,
      hasAudio: project.hasAudio,
      segmentCount: project.edit.segments.length,
      transcriptCount: project.transcript.segments.length
    }))
  }

  load(id: string): RecordingProjectDocument | null {
    const project = this.projects.get(id)
    return project ? structuredClone(project) : null
  }

  async duplicate(id: string): Promise<RecordingProjectDocument> {
    await this.gate()
    const source = this.projects.get(id)
    if (!source) throw new Error('录屏工程不存在')
    return this.save({ ...structuredClone(source), id: undefined, name: `${source.name} 副本` })
  }

  async delete(id: string): Promise<void> {
    await this.gate()
    // id 用于拼文件路径，只允许删除已登记在册的工程，防路径穿越
    if (!this.projects.has(id)) return
    await Promise.all([rm(this.projectPath(id), { force: true }), rm(`${this.projectPath(id)}.tmp`, { force: true })])
    this.projects.delete(id)
  }

  async deleteBySession(sessionId: string): Promise<void> {
    await this.gate()
    const ids = [...this.projects.values()].filter((project) => project.sessionId === sessionId).map((project) => project.id)
    await Promise.all(ids.map((id) => this.delete(id)))
  }
}
