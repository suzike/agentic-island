// 循环分区 · 计划库（只读）：计划列表 + 版本状态 + 图缩略 + 规则绑定。
// 审阅/编辑入口在 AI 编排（计划库）；这里回答"岛上有哪些计划、各自按哪版在跑"。
import { useEffect, useState } from 'react'
import type { PlanSummary } from '../../../shared/super-orchestration'
import type { OrchestrationPlan } from '../../../shared/super-orchestration'
import { island } from '../bridge'
import { Button } from '../ui/components'
import { fill, FS, hairline, ink, R, sem, semBg, text } from '../ui/tokens'
import { SuperPlanGraph } from './SuperPlanGraph'

interface Binding { rule: string; planId: string; revision: number; hash: string; at: number }

const stateLabel = (s?: string): string =>
  s === 'deployed' ? '已部署' : s === 'saved' ? '已保存' : s === 'discarded' ? '已放弃' : '候选'
const stateTone = (s?: string): string =>
  s === 'deployed' ? sem.calm : s === 'saved' ? ink(3) : s === 'discarded' ? ink(4) : sem.focus

export function SuperPlansOverview(): React.JSX.Element | null {
  const [plans, setPlans] = useState<PlanSummary[]>([])
  const [bindings, setBindings] = useState<Binding[]>([])
  const [expanded, setExpanded] = useState<string | null>(null)
  const [graphs, setGraphs] = useState<Record<string, OrchestrationPlan | null | undefined>>({})
  const [graphErrors, setGraphErrors] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)

  const load = async (isAlive: () => boolean = () => true): Promise<void> => {
    setLoaded(false); setError('')
    try {
      const [pl, bd] = await Promise.all([island.superPlanList(), island.superPlanBindings()])
      if (!isAlive()) return
      if (pl.ok) setPlans(pl.plans || [])
      if (bd.ok) setBindings(bd.bindings || [])
      const errs = [!pl.ok ? (pl.error || '计划列表读取失败') : '', !bd.ok ? (bd.error || '计划绑定读取失败') : ''].filter(Boolean)
      if (errs.length) setError(errs.join('；'))
    } catch (e) {
      if (isAlive()) setError(String((e as Error)?.message || e))
    } finally {
      if (isAlive()) setLoaded(true)
    }
  }

  useEffect(() => {
    let alive = true
    void load(() => alive)
    return () => { alive = false }
  }, [])

  const loadGraph = async (planId: string): Promise<void> => {
    setGraphs((g) => ({ ...g, [planId]: null }))
    setGraphErrors((e) => { const n = { ...e }; delete n[planId]; return n })
    try {
      const r = await island.superPlanGet(planId)
      setGraphs((g) => ({ ...g, [planId]: r.ok && r.plan ? r.plan : undefined }))
      if (!r.ok) setGraphErrors((e) => ({ ...e, [planId]: r.error || '读取计划图失败' }))
    } catch (e) {
      setGraphs((g) => ({ ...g, [planId]: undefined }))
      setGraphErrors((er) => ({ ...er, [planId]: String((e as Error)?.message || e) }))
    }
  }

  const toggle = async (planId: string): Promise<void> => {
    if (expanded === planId) { setExpanded(null); return }
    setExpanded(planId)
    if (graphs[planId] !== undefined || graphErrors[planId]) return
    await loadGraph(planId)
  }

  const retryGraph = (planId: string): void => {
    void loadGraph(planId)
  }

  if (!loaded && !error) return <div style={{ ...text.faint(), fontSize: 8.5, paddingTop: 6 }}>读取计划库…</div>
  if (error && plans.length === 0 && bindings.length === 0) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 7, paddingTop: 6 }}>
        <span style={{ fontSize: 8.5, color: sem.warn, lineHeight: 1.5 }}>计划库读取失败：{error}</span>
        <Button sm variant="ghost" onClick={() => { void load() }}>重试</Button>
      </div>
    )
  }
  if (plans.length === 0 && bindings.length === 0) return null
  const shown = plans.slice(0, 6)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 5, paddingTop: 6 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ ...text.overline(), color: ink(3) }}>计划库</span>
        <span style={{ ...text.faint(), fontSize: 8.5 }}>{plans.length} 个计划 · {bindings.length} 条规则绑定 · 点开看计划图</span>
        <span style={{ flex: 1, height: 0.5, background: hairline(0.07) }} />
      </div>
      {error && <span style={{ fontSize: 8.5, color: sem.warn }}>部分数据读取失败：{error} <span style={{ ...text.faint(), cursor: 'pointer' }} onClick={() => { void load() }}>重试</span></span>}

      {shown.map((p) => {
        const latest = p.revisions.find((r) => r.revision === p.latestRevision)
        const open = expanded === p.planId
        const bound = bindings.filter((b) => b.planId === p.planId)
        const plan = graphs[p.planId]
        const graphError = graphErrors[p.planId]
        return (
          <div key={p.planId} style={{ display: 'flex', flexDirection: 'column', gap: 3, background: fill(1), borderRadius: R.md, padding: '6px 9px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 10, fontWeight: 650, color: ink(1), minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.title}</span>
              <span style={{ ...text.mono(8.5), color: ink(3), flex: 'none' }}>{p.planId}</span>
              <span style={{ fontSize: 8, fontWeight: 700, padding: '0 6px', borderRadius: R.sm, background: semBg(stateTone(latest?.state), 0.12), color: stateTone(latest?.state), flex: 'none' }}>
                {stateLabel(latest?.state)}
              </span>
              <span style={{ fontSize: 8, fontWeight: 700, padding: '0 6px', borderRadius: R.sm, background: fill(2), color: ink(3), flex: 'none' }}>r{p.latestRevision}</span>
              <span style={{ ...text.faint(), fontSize: 8, flex: 'none', fontVariantNumeric: 'tabular-nums' }}>{new Date(p.updatedAt).toLocaleDateString()}</span>
              <span style={{ marginLeft: 'auto', flex: 'none' }}>
                <Button sm variant="ghost" onClick={() => { void toggle(p.planId) }}>{open ? '收起' : '看计划图'}</Button>
              </span>
            </div>
            {bound.length > 0 && (
              <span style={{ ...text.faint(), fontSize: 8.5, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={bound.map((b) => b.rule).join('、')}>
                绑定规则：{bound.map((b) => `${b.rule}（r${b.revision}）`).join('、')}
              </span>
            )}
            {open && (
              graphError
                ? <span style={{ fontSize: 8.5, color: sem.warn }}>计划图读取失败：{graphError} <span style={{ ...text.faint(), cursor: 'pointer' }} onClick={() => retryGraph(p.planId)}>重试</span></span>
                : plan
                  ? <SuperPlanGraph plan={plan} maxHeight={200} />
                  : <span style={text.faint()}>读取计划图中…</span>
            )}
          </div>
        )
      })}
      {plans.length > shown.length && (
        <span style={{ ...text.faint(), fontSize: 8 }}>只显示最近 {shown.length} 个；全部版本与审阅入口在 AI 编排 → 计划库。</span>
      )}
    </div>
  )
}
