// AI 编排 · 执行预演（只读）：保存前把"会发生什么"按步骤摊开。
// 数据全部来自候选规则与现有配置；不执行任何命令、不派发事件、不代表真实运行结果。
import type { AutoloopRuleDef, AutoloopRules, SuperVerifyConfig } from '../../../shared/protocol'
import { triggerOf } from '../logic/chainComposer'
import { fill, FS, hairline, ink, R, sem, semBg, SP, surface, text } from '../ui/tokens'

const ACCESS_RISK: Record<string, { label: string; tone: string }> = {
  read: { label: '只读', tone: sem.calm },
  edit: { label: '可写', tone: sem.warn },
  full: { label: '完全权限', tone: sem.danger }
}

export interface PlanSimulationProps {
  rule: AutoloopRuleDef
  verify?: SuperVerifyConfig
  base: AutoloopRules
}

export function SuperPlanSimulation({ rule, verify, base }: PlanSimulationProps): React.JSX.Element {
  const trigger = triggerOf(rule.when)
  const agent = rule.to ? base.agents?.[rule.to] : undefined
  const access = agent && typeof agent.access === 'string' ? agent.access : null
  const risk = access ? ACCESS_RISK[access] : null
  const steps: { n: number; title: string; detail: string; tags: { label: string; tone: string }[] }[] = []

  steps.push({
    n: 1,
    title: '触发',
    detail: trigger === 'manual'
      ? '仅手动运行（不会自动派发）'
      : trigger === 'cron'
        ? `定时 ${rule.when?.cron || '（未填）'}`
        : `事件来源 ${rule.when?.source || '—'} · ${(rule.when?.types || []).join('、') || '（未填类型）'}`,
    tags: [{ label: trigger === 'manual' ? '手动' : trigger === 'cron' ? '定时' : '事件', tone: sem.focus }]
  })
  steps.push({
    n: 2,
    title: `执行：${rule.to || '未选择 Agent'}`,
    detail: [
      rule.cwd ? `目录 ${rule.cwd}` : '未设置目录（按 Agent 默认）',
      rule.skill ? `skill ${rule.skill}` : null,
      rule.prompt ? `提示词「${rule.prompt.slice(0, 80)}${rule.prompt.length > 80 ? '…' : ''}」` : null,
      rule.parallel ? `并行 ${rule.parallel}` : null,
      rule.resume ? '续上一轮会话' : null
    ].filter(Boolean).join(' · '),
    tags: [
      ...(risk ? [{ label: risk.label, tone: risk.tone }] : [{ label: '权限未知', tone: ink(3) }]),
      ...(rule.group ? [{ label: `组串行 ${rule.group}`, tone: ink(3) }] : [])
    ]
  })
  if (rule.emits) {
    steps.push({
      n: 3,
      title: '回发事件',
      detail: `执行结束后向来源 ${rule.emits.source} 发送 ${(rule.emits.types || []).join('、')}`,
      tags: [{ label: '内部事件', tone: sem.focus }]
    })
  }
  const verifyCommands = verify?.enabled ? (verify.commands || []) : []
  steps.push({
    n: steps.length + 1,
    title: '独立验收',
    detail: verify?.enabled
      ? (verifyCommands.length ? `运行 ${verifyCommands.length} 条验证命令 + git 证据` : '仅 git 证据（未配置命令）')
      : '未启用验证门（只有 Agent 自述，没有独立证据）',
    tags: verify?.enabled ? [{ label: '可证', tone: sem.calm }] : [{ label: '不可证', tone: sem.warn }]
  })
  if (rule.channels?.length) {
    steps.push({
      n: steps.length + 1,
      title: '通知通道',
      detail: `卡片/通知只发到 ${rule.channels.join('、')}`,
      tags: [{ label: '通知', tone: sem.focus }]
    })
  }

  return (
    <div style={{ ...surface.section(), borderRadius: R.md, padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 5 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
        <span style={{ ...text.overline(), color: ink(3) }}>执行预演</span>
        <span style={{ ...text.faint(), fontSize: 8.5 }}>只读推演 · 不执行命令、不派发事件</span>
      </div>
      {steps.map((s, i) => (
        <div key={s.n} style={{ display: 'flex', gap: 7, alignItems: 'flex-start', borderTop: i ? `0.5px solid ${hairline(0.06)}` : undefined, paddingTop: i ? 5 : 0 }}>
          <span style={{
            flex: 'none', width: 16, height: 16, borderRadius: R.sm, display: 'grid', placeItems: 'center',
            fontSize: 8.5, fontWeight: 750, background: fill(2), color: ink(3), fontVariantNumeric: 'tabular-nums'
          }}>{s.n}</span>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
              <span style={{ fontSize: FS.small, fontWeight: 700, color: ink(1) }}>{s.title}</span>
              {s.tags.map((t, j) => (
                <span key={j} style={{
                  fontSize: 8, fontWeight: 700, padding: '0 5px', borderRadius: R.sm,
                  background: semBg(t.tone, 0.12), color: t.tone
                }}>{t.label}</span>
              ))}
            </div>
            <span style={{ fontSize: 9, color: ink(3), lineHeight: 1.5, overflowWrap: 'anywhere' }}>{s.detail}</span>
          </div>
        </div>
      ))}
      <span style={{ ...text.faint(), fontSize: 8.5 }}>预演只反映配置意图；真实执行结果以运行后的证据与验收为准。</span>
    </div>
  )
}
