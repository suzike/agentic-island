// WP-6 信任面板：L0 影子 → L3 自动（岛侧记录，经人工确认才写 rules.json）。
// 边界（写死、必须展示）：v1.0 中台没有分级执行原语——bounded/auto 只是岛侧记录与提示，
// 不会改变中台的实际执行行为；真正起作用的闸门只有 shadow（影子只读复查）与 suggest（每轮拍板）。

import { useEffect, useState } from 'react'
import type { SuperRuleHealth, SuperTrustEntry, SuperTrustPlan, TrustLevel } from '../../../shared/protocol'
import { island } from '../bridge'
import { Button, Switch } from '../ui/components'
import { fill, FS, hairline, ink, R, sem, semBg, text } from '../ui/tokens'

/** TRUST 边界文案（面板与徽章 tooltip 共用；v1.0 中台无分级执行原语） */
export const TRUST_BOUNDARY = 'v1.0 中台无分级执行原语：bounded（L2）/ auto（L3）只是岛侧记录与提示，不会改变中台的实际执行行为。'

/** 四档元数据：短标（L0–L3）、人话标签、色点（shadow=silhouette 灰、suggest=墨色、bounded=蓝、auto=绿） */
export const TRUST_META: Record<TrustLevel, { short: string; label: string; color: string; desc: string }> = {
  shadow: { short: 'L0', label: '影子', color: ink(4), desc: '影子只读：改动交影子 Agent 只读复查，不落原规则现场' },
  suggest: { short: 'L1', label: '建议', color: ink(2), desc: '每轮请你拍板，卡片进岛' },
  bounded: { short: 'L2', label: '有界', color: sem.run, desc: '有界执行：岛侧记录并提示（中台无分级执行原语）' },
  auto: { short: 'L3', label: '自动', color: sem.calm, desc: '全自动：岛侧仅记录与提示' }
}

const fmtTime = (ts: number | null): string => {
  if (!ts) return ''
  const d = new Date(ts)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return `${d.getMonth() + 1}/${d.getDate()} ${hm}`
}

/* ---------------- 信任徽章（规则行右侧；点击开信任面板） ---------------- */

export function TrustBadge({ level, onOpen }: { level: TrustLevel | null | undefined; onOpen?: () => void }): React.JSX.Element {
  const meta = level ? TRUST_META[level] : null
  const title = meta
    ? `信任档位：${meta.short} ${meta.label}（${meta.desc}）\n${TRUST_BOUNDARY}`
    : `信任档位：未记录（默认按 L1 建议对待）\n${TRUST_BOUNDARY}`
  return (
    <button
      type="button"
      title={title}
      onClick={onOpen}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 4, flex: 'none',
        padding: '1px 7px', borderRadius: R.sm, border: 0, fontFamily: 'inherit', cursor: 'pointer',
        background: fill(2), color: ink(2)
      }}
    >
      <span style={{ width: 5, height: 5, borderRadius: 999, background: meta ? meta.color : ink(4), flex: 'none' }} />
      <span style={{ fontSize: 9, fontWeight: 700, color: meta ? ink(2) : ink(4) }}>{meta ? `${meta.short} ${meta.label}` : '未记录'}</span>
    </button>
  )
}

/* ---------------- 健康徽章（A/B/C/D 单字母 + flags 明细 tooltip） ---------------- */

const GRADE_COLOR: Record<SuperRuleHealth['grade'], string> = { A: sem.calm, B: sem.run, C: sem.warn, D: sem.danger }

export function HealthBadge({ health }: { health: SuperRuleHealth | null | undefined }): React.JSX.Element | null {
  if (!health) return null
  const c = GRADE_COLOR[health.grade]
  const parts = [
    `健康 ${health.grade}`,
    `14 天成功率 ${Math.round(health.successRate14d * 100)}%`,
    `重试率 ${Math.round(health.retryRate14d * 100)}%`,
    `每轮打断 ${health.askPerOutcome.toFixed(2)} 次`
  ]
  if (typeof health.verifyPassRate === 'number') parts.push(`验证通过 ${Math.round(health.verifyPassRate * 100)}%`)
  if (typeof health.costPerAccepted14d === 'number') parts.push(`每采纳成本 $${health.costPerAccepted14d.toFixed(3)}`)
  if (health.daysSinceLastSuccess !== null) parts.push(`距上次成功 ${health.daysSinceLastSuccess} 天`)
  if (health.flags.length) parts.push(health.flags.join(' · '))
  return (
    <span
      title={parts.join('\n')}
      style={{
        display: 'inline-grid', placeItems: 'center', flex: 'none',
        width: 15, height: 15, borderRadius: R.sm,
        background: semBg(c, 0.18), color: c, fontSize: 9.5, fontWeight: 800
      }}
    >
      {health.grade}
    </span>
  )
}

/* ---------------- 信任面板（规则行内展开） ---------------- */

interface PendingTrust {
  level: TrustLevel
  plan: SuperTrustPlan | null
  /** 降级被风控拦下（1 小时内已有 2 次自动降级），需人工确认 */
  needConfirm: boolean
}

export function SuperTrustPanel({ rule, provider, trust, autoPromote, onAutoPromoteChange, onClose }: {
  rule: string
  provider: string
  /** 快照里合并的当前档位（无记录时按 L1 建议对待） */
  trust: TrustLevel | null | undefined
  /** WP-6 autoPromote（默认关）：同规则连续 5 轮签收且验证 pass → 自动升一级（不跨影子，只改岛侧记录） */
  autoPromote?: boolean
  onAutoPromoteChange?: (on: boolean) => void
  onClose: () => void
}): React.JSX.Element {
  const [entry, setEntry] = useState<SuperTrustEntry | null>(null)
  const [pending, setPending] = useState<PendingTrust | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // 回读已记录档位（含 since / reason 溯源）
  useEffect(() => {
    let alive = true
    island.superTrustGet(rule).then((e) => { if (alive) setEntry(e) }).catch(() => {})
    return () => { alive = false }
  }, [rule])

  const current: TrustLevel = entry?.level || trust || 'suggest'

  // 第一步：不带 confirmed 调用——中台要改 rules.json 时返回 plan；纯岛侧记录返回无 plan
  const pick = async (level: TrustLevel): Promise<void> => {
    if (busy) return
    setError('')
    setBusy(true)
    try {
      const r = await island.superTrustSet(provider, rule, level)
      if (!r.ok) {
        const controlled = (r.error || '').toLowerCase().includes('needconfirm')
        if (controlled) setPending({ level, plan: null, needConfirm: true })
        else setError(r.error || '设置失败')
        return
      }
      // 未确认前不采纳 entry：档位以确认调用回执为准
      setPending({ level, plan: r.plan && r.plan.changes.length > 0 ? r.plan : null, needConfirm: false })
    } catch (e) {
      setError(String((e as Error)?.message || e).slice(0, 160))
    } finally {
      setBusy(false)
    }
  }

  // 第二步：带 confirmed:true 落地
  const confirm = async (): Promise<void> => {
    if (!pending || busy) return
    setError('')
    setBusy(true)
    try {
      const r = await island.superTrustSet(provider, rule, pending.level, { confirmed: true })
      if (!r.ok) { setError(r.error || '确认失败'); return }
      if (r.entry) setEntry(r.entry)
      setPending(null)
    } catch (e) {
      setError(String((e as Error)?.message || e).slice(0, 160))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div data-super-trust={rule} style={{ display: 'flex', flexDirection: 'column', gap: 7, padding: '9px 11px', borderRadius: R.md, background: fill(1), border: `0.5px solid ${hairline(0.07)}` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
        <span style={{ ...text.subtitle(), fontSize: FS.small }}>信任档位 · {rule}</span>
        <span style={{ flex: 1 }} />
        <Button sm variant="ghost" onClick={onClose}>关闭</Button>
      </div>
      <div style={{ fontSize: FS.small, color: ink(1), fontWeight: 650 }}>
        当前：{TRUST_META[current].short} {TRUST_META[current].label}
        {!entry && !trust && <span style={{ color: ink(3), fontWeight: 500 }}>（未记录，默认按 L1 建议 对待）</span>}
      </div>
      {entry && (
        <div style={{ ...text.faint(), fontSize: 9 }}>
          记录于 {fmtTime(entry.since)}{entry.reason ? ` · 依据：${entry.reason}` : ''}
        </div>
      )}
      <div style={{ ...text.faint(), fontSize: 9, lineHeight: 1.5 }}>{TRUST_BOUNDARY}</div>
      {/* 四档说明（各一行） */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {(Object.keys(TRUST_META) as TrustLevel[]).map((lv) => (
          <div key={lv} style={{ display: 'flex', alignItems: 'baseline', gap: 6, fontSize: 9.5, color: ink(2) }}>
            <span style={{ width: 5, height: 5, borderRadius: 999, background: TRUST_META[lv].color, flex: 'none', position: 'relative', top: -1 }} />
            <span style={{ fontWeight: 700, color: ink(1), flex: 'none' }}>{TRUST_META[lv].short} {TRUST_META[lv].label}</span>
            <span style={{ color: ink(3), minWidth: 0 }}>{TRUST_META[lv].desc}</span>
          </div>
        ))}
      </div>
      {/* 四档按钮组：当前档位高亮不可点；其余点击先试运行（不带 confirmed） */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {(Object.keys(TRUST_META) as TrustLevel[]).map((lv) => {
          const isCurrent = lv === current && !pending
          return (
            <Button
              key={lv}
              sm
              variant={isCurrent ? 'tinted' : 'ghost'}
              disabled={isCurrent || busy}
              title={isCurrent ? '当前档位' : '先试运行：要改 rules.json 时会先给你看变更清单'}
              onClick={() => void pick(lv)}
            >
              {lv === 'shadow' ? '降到影子（L0）' : lv === 'suggest' ? '设为建议（L1）' : lv === 'bounded' ? '有界（L2）' : '自动（L3）'}
            </Button>
          )
        })}
      </div>
      {/* 影子档边界：真实成本 + 升档需人工 */}
      {(current === 'shadow' || pending?.level === 'shadow') && (
        <div style={{ fontSize: 9.5, color: sem.warn, background: semBg(sem.warn, 0.1), borderRadius: R.sm, padding: '4px 8px', lineHeight: 1.5 }}>
          影子轮次有真实 token 成本，预算同样管它；升回 L1 需人工确认。
        </div>
      )}
      {/* 降级风控横幅：1 小时内已有 2 次自动降级 */}
      {pending?.needConfirm && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 9.5, fontWeight: 650, color: sem.warn, background: semBg(sem.warn, 0.12), borderRadius: R.sm, padding: '4px 8px' }}>
          1 小时内已有 2 次自动降级，请人工确认
        </div>
      )}
      {/* 计划改写 rules.json：先给变更清单，确认才写 */}
      {pending?.plan && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div style={{ fontSize: 9.5, fontWeight: 700, color: ink(1) }}>将要改写 rules.json 的变更（影子 Agent：{pending.plan.shadowAgentId}）</div>
          {pending.plan.changes.map((c, i) => (
            <div key={i} style={{ ...text.mono(9), color: ink(2), background: fill(2), borderRadius: R.sm, padding: '4px 8px', wordBreak: 'break-all' }}>{c}</div>
          ))}
          <div style={{ display: 'flex', gap: 6 }}>
            <Button sm variant="warn" disabled={busy} onClick={() => void confirm()}>确认改写</Button>
            <Button sm variant="ghost" disabled={busy} onClick={() => setPending(null)}>取消</Button>
          </div>
        </div>
      )}
      {/* 无 plan（纯岛侧记录）：两步 armed 确认 */}
      {pending && !pending.plan && (
        <div style={{ display: 'flex', gap: 6 }}>
          <Button sm variant="warn" disabled={busy} onClick={() => void confirm()}>
            确认切换到 {TRUST_META[pending.level].short} {TRUST_META[pending.level].label}
          </Button>
          <Button sm variant="ghost" disabled={busy} onClick={() => setPending(null)}>取消</Button>
        </div>
      )}
      {/* WP-6 autoPromote（默认关）：达标自动升一级，横幅 + 裁决日志告知；开关随 saveState.superAgent 落盘 */}
      {onAutoPromoteChange && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 8px', borderRadius: R.sm, background: fill(2) }}>
          <Switch on={autoPromote === true} onChange={onAutoPromoteChange} label="自动晋升" />
          <div style={{ minWidth: 0, fontSize: 9, lineHeight: 1.45, color: ink(2) }}>
            <span style={{ fontWeight: 700, color: ink(1) }}>自动晋升（默认关）</span>
            <span style={{ color: ink(3) }}> · 连续 5 轮签收且验证通过时自动升一级（不跨影子；只改岛侧记录，横幅与裁决日志会告知）</span>
          </div>
        </div>
      )}
      {error && <div style={{ fontSize: 9.5, color: sem.danger, wordBreak: 'break-all' }}>{error}</div>}
    </div>
  )
}
