// 草稿的人话预览，不自行安排任务；保存后以 hub 的 every/next 为准。
export interface CronDesc { desc: string; fallback: boolean }
const DAYS = ['日', '一', '二', '三', '四', '五', '六']
const pad = (n: string) => String(Number(n)).padStart(2, '0')
const bounded = (s: string, min: number, max: number) => /^\d+$/.test(s) && Number(s) >= min && Number(s) <= max

export function describeCron(expr: string): CronDesc {
  const raw = String(expr || '').trim(), parts = raw.split(/\s+/)
  const fallback = { desc: raw || '未设置', fallback: !!raw }
  if (parts.length !== 5) return fallback
  const [m, h, day, month, week] = parts
  if (month !== '*' || (day !== '*' && week !== '*')) return fallback
  let when = '每天'
  if (day !== '*') {
    if (!bounded(day, 1, 31)) return fallback
    when = `每月 ${Number(day)} 日`
  } else if (week === '1-5') when = '工作日'
  else if (week !== '*') {
    const labels: string[] = []
    for (const part of week.split(',')) {
      const pair = part.split('-')
      if (pair.length > 2 || !pair.every(s => bounded(s, 0, 7)) || Number(pair[0]) > Number(pair.at(-1))) return fallback
      labels.push(pair.map(s => DAYS[Number(s) % 7]).join('至周'))
    }
    when = `每周${labels.join('、')}`
  }
  const stepM = /^\*\/(\d+)$/.exec(m), stepH = /^\*\/(\d+)$/.exec(h)
  let time: string
  if (m === '*' && h === '*') time = '每分钟'
  else if (stepM && bounded(stepM[1], 1, 59) && h === '*') {
    const step = Number(stepM[1]); time = 60 % step === 0 ? `每 ${step} 分钟` : `每小时从 00 分起每 ${step} 分钟`
  } else if (stepH && bounded(stepH[1], 1, 23) && bounded(m, 0, 59)) time = `从 00:${pad(m)} 起每 ${Number(stepH[1])} 小时`
  else if (m.split(',').every(s => bounded(s, 0, 59))) {
    if (h === '*') time = `每小时 ${m.split(',').map(pad).join('、')} 分`
    else if (h.split(',').every(s => bounded(s, 0, 23))) {
      const clock = h.split(',').flatMap(hour => m.split(',').map(min => `${pad(hour)}:${pad(min)}`))
      if (clock.length > 8) return fallback
      time = clock.join('、')
    } else return fallback
  } else return fallback
  if (when === '每天' && time.startsWith('每')) return { desc: time, fallback: false }
  return { desc: `${when} ${time}`, fallback: false }
}
