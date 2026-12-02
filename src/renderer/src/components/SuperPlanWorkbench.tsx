// AI 编排 · 规划工作台：把"只有一个进度条"升级为可观察的真实过程。
// 展示的都是可证实信号：任务书原文、上下文白名单计数、工作区文件时间线、plan.json 只读预览、
// 阶段时间线（由主进程文件信号 + 修复轮驱动）与实际耗时。不伪造 Agent 思维流。
// 性能红线：只动 transform/opacity；不使用 box-shadow/filter/background-position 连续动画。
import { useMemo } from 'react'
import type { AiPlanPreviewResult } from '../../../shared/protocol'
import { planFlowOrder } from '../../../shared/plan-compiler'
import { extractPlanReply } from '../logic/aiOrchestrator'
import { Button } from '../ui/components'
import { Ico } from '../ui/icons'
import { accent, accentText, fill, FS, hairline, ink, promptHero, promptMark, R, sem, semBg, SP, surface, text } from '../ui/tokens'

const SCENARIO_LABEL: Record<'schedule' | 'event' | 'watch' | 'general', string> = {
  schedule: '定时',
  event: '事件',
  watch: '监控',
  general: '通用'
}

const fmtElapsed = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

const fmtClock = (ms: number): string => {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
}

const fmtSize = (n: number): string => n < 1024 ? `${n}B` : `${(n / 1024).toFixed(1)}KB`

export interface PlanWorkbenchProps {
  requirement: string
  reviseRule: string | null
  agentLabel: string
  scenario: 'schedule' | 'event' | 'watch' | 'general'
  context: { sources: number; agents: number; rules: number; templates: number }
  stages: readonly string[]
  stage: number
  repairRound: number
  status: string
  preview: AiPlanPreviewResult | null
  elapsedMs: number
  turns: number
  /** 进入修复轮的原因（上一版候选的校验错误原文摘要） */
  repairReason?: string
  cancelling?: boolean
  onCancel?: () => void
}

export function SuperPlanWorkbench(p: PlanWorkbenchProps): React.JSX.Element {
  const mark = promptMark('purple') ?? accent()
  const files = [...(p.preview?.files || [])].sort((a, b) => b.mtime - a.mtime)
  const planFile = files.find((f) => f.name === 'plan.json')
  const planText = p.preview?.planText || ''
  const planValid = p.preview?.planJsonValid === true
  const stageLabel = (i: number): string => (i === 4 && p.repairRound > 0 ? `修复轮 ${p.repairRound}` : p.stages[i])
  // plan.json 一旦是完整合法 JSON：当场解析成 Plan IR 骨架（含编译闸），让用户先看到"要做成什么样"。
  // 解析失败（半截文件/校验未过）返回 null，不猜。
  const livePlan = useMemo(() => {
    if (!planText || !planValid) return null
    try {
      const r = extractPlanReply(planText)
      return r.ok && r.plan ? r.plan : null
    } catch { return null }
  }, [planText, planValid])

  return (
    <div style={{ ...surface.card(), padding: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
      {/* 顶部 hero：色彩身份 + 活体状态 + 计时 */}
      <div style={{
        padding: `${SP.sm + 4}px ${SP.md}px`, background: promptHero(mark), borderBottom: `0.5px solid ${hairline(0.08)}`,
        display: 'flex', alignItems: 'center', gap: 9, minWidth: 0
      }}>
        <span aria-hidden style={{
          width: 26, height: 26, borderRadius: R.md, background: mark, display: 'grid', placeItems: 'center', color: '#fff', flex: 'none',
          animation: 'ambient-icon-breathe 2.6s ease-in-out infinite'
        }}>
          <Ico.ai size={14} strokeWidth={2} />
        </span>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: 1 }}>
          <span style={{ fontSize: FS.small, fontWeight: 750, color: ink(1), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {p.reviseRule ? `修订「${p.reviseRule}」` : '正在规划链路'} · {p.agentLabel}
          </span>
          <span style={{ ...text.faint(), fontSize: 9 }}>本机 Agent 无头运行 · 产出 plan.json 前不写生产规则</span>
        </div>
        <span style={{
          flex: 'none', fontVariantNumeric: 'tabular-nums', fontSize: 10, fontWeight: 700,
          padding: '2px 8px', borderRadius: R.sm, background: semBg(mark, 0.14), color: accentText(0.9)
        }}>{fmtElapsed(p.elapsedMs)}</span>
        <span aria-hidden style={{ width: 6, height: 6, borderRadius: R.pill, background: mark, flex: 'none', animation: 'ai-dotpulse 1.6s ease-in-out infinite' }} />
        {p.onCancel && (
          <Button sm variant="ghost" disabled={p.cancelling} onClick={p.onCancel} title="停止本机 Agent 规划（保留工作区与已产出文件）">
            {p.cancelling ? '停止中…' : '停止规划'}
          </Button>
        )}
      </div>

      <div style={{ padding: SP.md, display: 'flex', flexDirection: 'column', gap: SP.sm + 2 }}>
        {/* 三栏：任务书 / 现场上下文 / 实时产出（窄屏自动堆叠） */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: SP.sm }}>
          {/* 任务书 */}
          <div style={{ ...surface.section(), borderRadius: R.md, padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
            <span style={{ ...text.overline(), color: ink(3) }}>任务书</span>
            <span style={{ ...text.body(), fontSize: FS.small, lineHeight: 1.55, maxHeight: 74, overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical' }}>
              {p.requirement || '—'}
            </span>
            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 8.5, fontWeight: 700, padding: '0 6px', borderRadius: R.sm, background: semBg(mark, 0.12), color: accentText(0.85) }}>{SCENARIO_LABEL[p.scenario]}</span>
              {p.reviseRule && <span style={{ fontSize: 8.5, fontWeight: 700, padding: '0 6px', borderRadius: R.sm, background: fill(2), color: ink(3) }}>原位替换</span>}
              {p.turns > 1 && <span style={{ fontSize: 8.5, fontWeight: 700, padding: '0 6px', borderRadius: R.sm, background: fill(2), color: ink(3) }}>脉络 {p.turns}</span>}
            </div>
          </div>

          {/* 现场上下文 */}
          <div style={{ ...surface.section(), borderRadius: R.md, padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
            <span style={{ ...text.overline(), color: ink(3) }}>现场上下文</span>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', rowGap: 3, columnGap: 8 }}>
              {([['事件来源', p.context.sources], ['Agent', p.context.agents], ['已有规则', p.context.rules], ['领域模板', p.context.templates]] as const).map(([k, v]) => (
                <FragmentRow key={k} label={k} value={String(v)} />
              ))}
            </div>
            <span style={{ ...text.faint(), fontSize: 8.5 }}>白名单装配：密钥 / 记忆 / 终端现场不进上下文</span>
          </div>

          {/* 实时产出 */}
          <div style={{ ...surface.section(), borderRadius: R.md, padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
              <span style={{ ...text.overline(), color: ink(3) }}>工作区产出</span>
              <span style={{ flex: 1 }} />
              {planFile ? (
                <span style={{ fontSize: 8.5, fontWeight: 700, color: planValid ? sem.calm : sem.warn }}>
                  {planValid ? 'plan.json 已生成' : 'plan.json 写入中'}
                </span>
              ) : <span style={text.faint()}>等待 plan.json…</span>}
            </div>
            {files.length === 0 ? (
              <span style={text.faint()}>等待工作区装配（requirement / context / spec）…</span>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 66, overflow: 'hidden' }}>
                {files.slice(0, 4).map((f) => (
                  <div key={f.name} style={{ display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 }}>
                    <span aria-hidden style={{ width: 4, height: 4, borderRadius: R.pill, background: f.name === 'plan.json' ? (planValid ? sem.calm : sem.warn) : ink(4), flex: 'none' }} />
                    <span style={{
                      ...text.mono(8.5), flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                      color: f.name === 'plan.json' ? ink(1) : ink(3), fontWeight: f.name === 'plan.json' ? 700 : 500
                    }}>{f.name}</span>
                    <span style={{ ...text.faint(), fontSize: 8, flex: 'none', fontVariantNumeric: 'tabular-nums' }}>{fmtSize(f.size)}</span>
                    <span style={{ ...text.faint(), fontSize: 8, flex: 'none', fontVariantNumeric: 'tabular-nums' }}>{fmtClock(f.mtime)}</span>
                  </div>
                ))}
              </div>
            )}
            {planText && (
              <pre style={{
                margin: 0, padding: '5px 7px', borderRadius: R.sm, background: fill(1), border: `0.5px solid ${hairline(0.06)}`,
                fontSize: 8, lineHeight: 1.5, maxHeight: 96, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-all', color: ink(3)
              }}>{planText.slice(0, 1200)}{planText.length > 1200 ? '\n…' : ''}</pre>
            )}
          </div>
        </div>

        {/* 实时计划骨架：plan.json 已完整合法时立刻解析（含编译闸），让用户先看到产出全貌 */}
        {livePlan && (
          <div style={{ ...surface.section(), borderRadius: R.md, padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 5 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 }}>
              <span style={{ ...text.overline(), color: ink(3) }}>实时计划骨架</span>
              <span style={{ ...text.faint(), fontSize: 8.5 }}>plan.json 已可解析 · 编译闸已过</span>
              <span style={{ flex: 1 }} />
              <span style={{ ...text.mono(8.5), color: ink(3) }}>{livePlan.title}</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
              {planFlowOrder(livePlan).map((n, i) => (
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
            <span style={{ ...text.faint(), fontSize: 8.5 }}>
              策略 {livePlan.policy.trust} · 审批 {livePlan.policy.approval} · 失败 {livePlan.policy.failureMode} · 验收 {livePlan.evaluation.checks.length} 项
            </span>
          </div>
        )}

        {/* 预期骨架：plan.json 还没产出时给出"大概会做成什么样"的占位流（明确标注待替换，不冒充真实计划） */}
        {!livePlan && (
          <div style={{ ...surface.section(), borderRadius: R.md, padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 5 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
              <span style={{ ...text.overline(), color: ink(3) }}>预期骨架</span>
              <span style={{ ...text.faint(), fontSize: 8.5 }}>占位示意 · Agent 产出后替换为真实节点图</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', opacity: 0.75 }}>
              {[
                { label: `触发（${SCENARIO_LABEL[p.scenario]}）` },
                { label: `执行（${p.agentLabel}）` },
                { label: '验收（待定）' },
                { label: '产出' }
              ].map((n, i) => (
                <span key={n.label} style={{ display: 'inline-flex', alignItems: 'center', flex: 'none' }}>
                  {i > 0 && <span aria-hidden style={{ color: ink(4), fontSize: 9, padding: '0 2px' }}>→</span>}
                  <span style={{
                    fontSize: 8.5, fontWeight: 600, padding: '1px 7px', borderRadius: R.sm,
                    border: `0.5px dashed ${hairline(0.16)}`, color: ink(3), background: 'transparent'
                  }}>{n.label}</span>
                </span>
              ))}
            </div>
          </div>
        )}

        {/* 阶段轨道：真实信号驱动，不按时间假装推进 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 0, flexWrap: 'wrap', rowGap: 5 }}>
          {p.stages.map((s, i) => {
            const active = i === p.stage
            const passed = i < p.stage
            return (
              <span key={s} style={{ display: 'inline-flex', alignItems: 'center', flex: 'none' }}>
                {i > 0 && <span aria-hidden style={{ width: 14, height: 1, background: passed || active ? semBg(mark, 0.5) : hairline(0.1), flex: 'none' }} />}
                <span data-plan-stage={s} style={{
                  display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 9, padding: '2px 7px', borderRadius: R.sm,
                  fontWeight: active ? 750 : 500,
                  background: active ? semBg(mark, 0.14) : 'transparent',
                  color: active ? accentText(0.95) : passed ? ink(2) : ink(4),
                  opacity: active ? 1 : passed ? 0.85 : 0.55, transition: 'opacity 0.3s ease'
                }}>
                  <span aria-hidden style={{
                    width: 4, height: 4, borderRadius: R.pill, flex: 'none',
                    background: active ? mark : passed ? ink(2) : ink(4),
                    animation: active ? 'ai-dotpulse 1.6s ease-in-out infinite' : undefined
                  }} />
                  {stageLabel(i)}{passed ? ' ✓' : ''}
                </span>
              </span>
            )
          })}
        </div>

        {/* 修复轮原因：让用户知道上一版哪里没过（不是黑箱重试） */}
        {p.repairRound > 0 && p.repairReason && (
          <div style={{ ...surface.section(), borderRadius: R.md, padding: '6px 9px', background: semBg(sem.warn, 0.1), border: `0.5px solid ${semBg(sem.warn, 0.24)}` }}>
            <span style={{ fontSize: 9, color: sem.warn, fontWeight: 650, lineHeight: 1.5 }}>
              修复原因（第 {p.repairRound} 轮）：{p.repairReason.slice(0, 220)}
            </span>
          </div>
        )}

        {/* 状态行 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
          <span aria-hidden style={{ width: 5, height: 5, borderRadius: R.pill, background: mark, flex: 'none', animation: 'ai-dotpulse 1.6s ease-in-out infinite' }} />
          <span role="status" style={{ ...text.body(), fontSize: FS.small, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.status || '正在规划…'}</span>
        </div>
        <span style={{ ...text.faint(), fontSize: 8.5, lineHeight: 1.5 }}>
          候选必须通过链路与计划编译闸；未通过会带 feedback.md 自动修复（最多 2 轮）。整个过程只读本机，不写生产规则。
        </span>
      </div>
    </div>
  )
}

function FragmentRow({ label, value }: { label: string; value: string }): React.JSX.Element {
  return (
    <>
      <span style={{ fontSize: 9, color: ink(3), minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
      <span style={{ fontSize: 9.5, fontWeight: 700, color: ink(1), fontVariantNumeric: 'tabular-nums', textAlign: 'right' }}>{value}</span>
    </>
  )
}
