// 循环分区 · 规则内联计划快览：规则行「计划 rN」点开，直接看这一版计划的真实内容。
// 只读；编辑/恢复审阅入口在 AI 编排的计划库（避免在运行面误改计划）。
import { useEffect, useState } from 'react'
import type { SuperRunPlanRef } from '../../../shared/protocol'
import type { OrchestrationPlan } from '../../../shared/super-orchestration'
import { planFlowOrder } from '../../../shared/plan-compiler'
import { island } from '../bridge'
import { SuperPlanGraph } from './SuperPlanGraph'
import { Button } from '../ui/components'
import { fill, FS, hairline, ink, R, sem, semBg, text } from '../ui/tokens'

export function SuperRulePlanPanel({ rule, plan, onClose }: { rule: string; plan: SuperRunPlanRef; onClose: () => void }): React.JSX.Element {
  const [loaded, setLoaded] = useState<OrchestrationPlan | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    island.superPlanGet(plan.planId, plan.revision).then((r) => {
      if (!alive) return
      if (r.ok && r.plan) setLoaded(r.plan)
      else setError(r.error || '计划读取失败')
    }).catch((e) => { if (alive) setError(String((e as Error)?.message || e)) })
    return () => { alive = false }
  }, [plan.planId, plan.revision])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 10px', borderRadius: R.md, background: fill(1) }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <span style={{ ...text.overline(), color: ink(3) }}>当前计划</span>
        <span style={{ ...text.mono(9), color: ink(2) }}>{plan.planId}</span>
        <span style={{ fontSize: 8.5, fontWeight: 700, padding: '0 6px', borderRadius: R.sm, background: fill(2), color: ink(3) }}>rev {plan.revision}</span>
        <span style={{ ...text.faint(), fontSize: 8.5 }}>#{plan.hash}</span>
        <span style={{ flex: 1 }} />
        <Button sm variant="ghost" onClick={onClose}>关闭</Button>
      </div>
      {error && <span style={{ fontSize: 9, color: sem.danger }}>{error}</span>}
      {!loaded && !error && <span style={text.faint()}>读取计划…</span>}
      {loaded && (
        <>
          {(() => { const checks = loaded.evaluation?.checks || []; const policy = loaded.policy; return (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                {planFlowOrder(loaded).map((n, i) => (
                  <span key={n.id} style={{ display: 'inline-flex', alignItems: 'center', flex: 'none' }}>
                    {i > 0 && <span aria-hidden style={{ color: ink(4), fontSize: 9, padding: '0 2px' }}>→</span>}
                    <span style={{
                      fontSize: 8.5, fontWeight: 650, padding: '1px 7px', borderRadius: R.sm,
                      background: n.kind === 'evaluator' ? semBg(sem.calm, 0.12) : fill(2),
                      color: n.kind === 'evaluator' ? sem.calm : ink(2)
                    }}>{n.label}</span>
                  </span>
                ))}
              </div>
              <SuperPlanGraph plan={loaded} maxHeight={220} />
              <span style={{ ...text.faint(), fontSize: 8.5 }}>
                {loaded.title} · 策略 {policy?.trust || '—'}/{policy?.approval || '—'} · 验收 {checks.length} 项
                {loaded.compiledArtifacts?.length ? ' · 已编译入库' : ''}
              </span>
              {checks.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, borderTop: `0.5px solid ${hairline(0.06)}`, paddingTop: 4 }}>
                  {checks.map((c) => (
                    <span key={c.id} style={{ ...text.mono(8.5), color: ink(3) }}>{c.kind}{c.target ? ` · ${c.target}` : ''}</span>
                  ))}
                </div>
              )}
            </>
          ) })()}
          <span style={{ ...text.faint(), fontSize: 8.5 }}>计划是岛侧真相源；规则由计划编译。恢复/审阅任意版本请到 AI 编排 → 计划库。</span>
        </>
      )}
    </div>
  )
}
