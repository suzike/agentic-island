// §F.6 决策记忆深化（北极星④）：记忆回写节奏。保守边界——**只提醒、绝不自动跑 LLM**，
// 提炼动作永远由人在记忆面板手动发起。提醒走 freezeEngine.signal（岛侧本地事实横幅通道，
// 10 分钟 TTL 自然消退），文本里带打开路径提示。
// raw-node 测试约束：顶层零运行时 import（连 electron 都不许）；路径/时钟/提醒通道全部注入。
// 持久化：userData/super/memory-cadence.json（复用 health.json 同目录小文件先例）——
// 计数与「上次提醒后是否发生过记忆写入」重启不丢，off 档不读不写（懒启动零 IO）。
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import type { SuperMemoryCadence } from '../../shared/protocol'
export type { SuperMemoryCadence }

const PER20_THRESHOLD = 20
const WEEKLY_PENDING_MIN = 5
const WEEKDAY_MONDAY = 1

/** 落盘形状（私有）：counts=每规则累计裁决数；writtenAt=该规则记忆文件上次写入时的 counts 快照（差值=未提炼数）；lastWeeklyDay=上次 weekly 检查的本地日期 */
type CadenceFile = { counts?: Record<string, number>; writtenAt?: Record<string, number>; lastWeeklyDay?: string }

const isRecord = (v: unknown): v is Record<string, number> =>
  !!v && typeof v === 'object' && !Array.isArray(v) &&
  Object.values(v).every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)

const dayKey = (ms: number): string => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export interface MemoryCadenceDeps {
  /** 计数小文件绝对路径（惰性求值，同 AutoPromoter 的 file() 先例） */
  file: () => string
  now?: () => number
  /** 提醒出口：接 freezeEngine.signal(id, text)；text 为空串按该通道语义=撤横幅（本模块不撤） */
  signal: (id: string, text: string) => void
}

export class MemoryCadence {
  private readonly deps: MemoryCadenceDeps
  private readonly now: () => number
  private mode: SuperMemoryCadence = 'off'
  private counts: Record<string, number> = {}
  private writtenAt: Record<string, number> = {}
  private lastWeeklyDay = ''
  private queue: Promise<void> = Promise.resolve()
  /** load() 完成前不计数不提醒——重启后 counts 未就绪时计数会丢段。 */
  private ready = false

  constructor(deps: MemoryCadenceDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
  }

  setMode(mode: unknown): void {
    this.mode = mode === 'per20' || mode === 'weekly' ? mode : 'off'
  }

  get modeOf(): SuperMemoryCadence {
    return this.mode
  }

  async load(): Promise<void> {
    try {
      const data = JSON.parse(await readFile(this.deps.file(), 'utf8')) as CadenceFile
      if (isRecord(data.counts)) this.counts = { ...data.counts }
      if (isRecord(data.writtenAt)) this.writtenAt = { ...data.writtenAt }
      if (typeof data.lastWeeklyDay === 'string') this.lastWeeklyDay = data.lastWeeklyDay
    } catch { /* 首次运行无状态文件 */ }
    this.ready = true
  }

  /** 裁决追加路径挂点（answer/resolve；trust 不是裁决不计数）。每满 20 条发一次提醒（off 静默）。 */
  async observeDecision(rule: string): Promise<void> {
    const name = String(rule || '').trim()
    if (!this.ready || !name) return
    const n = (this.counts[name] ?? 0) + 1
    this.counts[name] = n
    await this.flush()
    if (this.mode !== 'per20' || n % PER20_THRESHOLD !== 0) return
    this.deps.signal(`memory-per20:${name}`, `规则「${name}」已积累 ${n} 条裁决，可提炼操作偏好：循环 → 规则行菜单 →「提炼操作偏好」`)
  }

  /** super-memory-write 挂点：差值基线重置（未提炼数归零）。与档位无关地记录，切档后基线即正确。 */
  async noteMemoryWrite(rule: string): Promise<void> {
    const name = String(rule || '').trim()
    if (!this.ready || !name) return
    this.writtenAt[name] = this.counts[name] ?? 0
    await this.flush()
  }

  /** 快照挂点（off 时零成本返回）：每周一第一次快照，对未提炼裁决 ≥5 的规则各提醒一次。 */
  weeklyTick(rules: readonly string[]): void {
    if (!this.ready || this.mode !== 'weekly') return
    const now = this.now()
    if (new Date(now).getDay() !== WEEKDAY_MONDAY) return
    const today = dayKey(now)
    if (this.lastWeeklyDay === today) return
    this.lastWeeklyDay = today
    void this.flush()
    for (const rule of rules) {
      const name = String(rule || '').trim()
      if (!name) continue
      const pending = (this.counts[name] ?? 0) - (this.writtenAt[name] ?? 0)
      if (pending < WEEKLY_PENDING_MIN) continue
      this.deps.signal(`memory-weekly:${name}`, `规则「${name}」已积累 ${pending} 条未提炼裁决，可提炼操作偏好：循环 → 规则行菜单 →「提炼操作偏好」`)
    }
  }

  /** 测试与诊断用：当前每规则计数 */
  countsOf(rule: string): number {
    return this.counts[String(rule || '').trim()] ?? 0
  }

  private flush(): Promise<void> {
    const job = this.queue.then(async () => {
      const data: CadenceFile = { counts: this.counts, writtenAt: this.writtenAt, ...(this.lastWeeklyDay ? { lastWeeklyDay: this.lastWeeklyDay } : {}) }
      const file = this.deps.file()
      try {
        await writeFile(file, JSON.stringify(data), 'utf8')
      } catch {
        await mkdir(dirname(file), { recursive: true })
        await writeFile(file, JSON.stringify(data), 'utf8')
      }
    })
    this.queue = job.catch(() => {})
    return job
  }

  /** 等待挂起的落盘完成（测试用：weeklyTick 的 flush 是 fire-and-forget，读侧要等到它落定） */
  flushed(): Promise<void> {
    return this.queue
  }
}
