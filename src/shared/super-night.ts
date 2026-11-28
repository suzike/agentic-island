// WP-15 夜间静默（守夜场景）：静默窗判定与「昨夜战报」文案（纯函数，raw-node 可单测）。
// 静默语义：窗内循环 ask 卡照常进决策队列，但主进程不响铃、不弹岛；出窗瞬间（to 时刻后）
// 把静默期账本结成一条战报横幅（复用快照 warnings 通道，不新增通知面）。
// 无运行时 import（AGENTS.md 约束 1：被 scripts/test-*.ts 直接加载的文件顶层不得引 electron/无扩展名模块）。
import type { SuperNightQuiet } from './protocol'

/** 'HH:MM' → 当日分钟数；非法输入返回 null（判定按"不静默"处理，绝不因配置错误吞掉提醒） */
export function parseClockMinutes(v: unknown): number | null {
  if (typeof v !== 'string') return null
  const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim())
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  if (h > 23 || min > 59) return null
  return h * 60 + min
}

/** 本机时间是否处于静默窗内。from>to 视为跨午夜（22:00–08:00）；from===to 零长窗 = 永不静默。 */
export function nightQuietActive(q: SuperNightQuiet | null | undefined, now: Date): boolean {
  if (!q || q.enabled !== true) return false
  const from = parseClockMinutes(q.from)
  const to = parseClockMinutes(q.to)
  if (from === null || to === null || from === to) return false
  const cur = now.getHours() * 60 + now.getMinutes()
  return from > to ? cur >= from || cur < to : cur >= from && cur < to
}

/** 战报覆盖的自然日键（UTC，与 rule-health 的 dayKey 同基）：跨午夜窗覆盖昨天+今天，同日窗只有今天。 */
export function nightReportDays(q: SuperNightQuiet, now: Date): { fromDay: string; toDay: string } {
  const from = parseClockMinutes(q.from)
  const to = parseClockMinutes(q.to)
  const cross = from !== null && to !== null && from > to
  const toDay = now.toISOString().slice(0, 10)
  return { fromDay: cross ? new Date(now.getTime() - 86400000).toISOString().slice(0, 10) : toDay, toDay }
}

/** 昨夜战报文案（横幅一行）：ask 数 + 规则分布；花费仅在拿到数据时出现（"若可得"）。 */
export function nightReportText(r: { asks: number; byRule: Record<string, number>; from: string; to: string; costUsd?: number | null }): string {
  const dist = Object.entries(r.byRule).sort((a, b) => b[1] - a[1]).map(([rule, n]) => `${rule}×${n}`).join('、')
  const cost = typeof r.costUsd === 'number' && r.costUsd > 0 ? ` · 花费 $${r.costUsd.toFixed(2)}` : ''
  return `昨夜战报（${r.from}–${r.to} 静默）：收到 ${r.asks} 张 ask 卡${dist ? ` · ${dist}` : ''}${cost}，已入决策队列待拍板`
}
