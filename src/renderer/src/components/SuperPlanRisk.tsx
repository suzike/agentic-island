// AI 编排 · 计划风险审阅：保存前用真实配置回答"它会动什么、会不会外发、有没有独立验收"。
// 判定逻辑在 shared/plan-risk（可单测）；本组件只负责展示。
import type { AutoloopRuleDef, AutoloopRules, SuperVerifyConfig } from '../../../shared/protocol'
import { assessPlanRisk, PLAN_RISK_META } from '../../../shared/plan-risk'
import { ink, R, sem, semBg, surface, text } from '../ui/tokens'

export interface PlanRiskProps {
  rule: AutoloopRuleDef
  verify?: SuperVerifyConfig
  base: AutoloopRules
}

export function SuperPlanRisk({ rule, verify, base }: PlanRiskProps): React.JSX.Element {
  const { level, reasons, rows } = assessPlanRisk(rule, base, verify)
  const meta = PLAN_RISK_META[level]
  const tone = meta.tone === 'calm' ? sem.calm : meta.tone === 'warn' ? sem.warn : sem.danger
  return (
    <div style={{ ...surface.section(), borderRadius: R.md, padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 5 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <span style={{ ...text.overline(), color: ink(3) }}>风险审阅</span>
        <span style={{
          fontSize: 8.5, fontWeight: 750, padding: '1px 7px', borderRadius: R.sm,
          background: semBg(tone, 0.14), color: tone
        }}>{meta.label}</span>
        <span style={{ ...text.faint(), fontSize: 8.5, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{reasons.slice(0, 3).join(' · ')}</span>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '2px 12px' }}>
        {rows.map((r) => (
          <div key={r.label} style={{ display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 }}>
            <span style={{ fontSize: 8.5, color: ink(4), flex: 'none', width: 48 }}>{r.label}</span>
            <span style={{ fontSize: 9, color: r.warn ? sem.warn : ink(2), fontWeight: r.warn ? 650 : 500, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.value}>{r.value}</span>
          </div>
        ))}
      </div>
      <span style={{ ...text.faint(), fontSize: 8.5 }}>风险分级只做知情提示；保存后仍由人工拍板与执行器权限共同约束。</span>
    </div>
  )
}
