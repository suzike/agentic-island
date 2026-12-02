// 计划风险分级（纯逻辑，raw-node 可直测）：保存前回答"会写什么、会不会外发、有没有独立验收"。
// 只是知情提示，不是安全边界；最终仍由人工确认与执行器权限共同约束。
import type { AutoloopRuleDef, AutoloopRules, SuperVerifyConfig } from './protocol'

export type PlanRiskLevel = 'low' | 'medium' | 'high'

export interface PlanRiskRow {
  label: string
  value: string
  warn: boolean
}

export interface PlanRiskAssessment {
  level: PlanRiskLevel
  reasons: string[]
  rows: PlanRiskRow[]
}

export const PLAN_RISK_META: Record<PlanRiskLevel, { label: string; tone: 'calm' | 'warn' | 'danger' }> = {
  low: { label: '低风险', tone: 'calm' },
  medium: { label: '需注意', tone: 'warn' },
  high: { label: '高风险', tone: 'danger' }
}

export function assessPlanRisk(rule: AutoloopRuleDef, base: AutoloopRules, verify?: SuperVerifyConfig): PlanRiskAssessment {
  const agent = rule?.to ? base?.agents?.[rule.to] : undefined
  const access = agent && typeof agent.access === 'string' ? agent.access : ''
  const writes = access === 'edit' || access === 'full'
  const notifies = Array.isArray(rule?.channels) && rule.channels.length > 0
  const emits = !!rule?.emits?.source
  const verified = !!verify?.enabled
  let level: PlanRiskLevel = 'low'
  if (access === 'full') level = 'high'
  else if (writes && (notifies || emits)) level = 'medium'
  if (level === 'low' && (writes || notifies || emits)) level = 'medium'
  if (level === 'low' && (notifies || emits)) level = 'medium'
  const reasons: string[] = []
  if (writes) reasons.push(access === 'full' ? 'Agent 有完全权限' : 'Agent 可写文件')
  reasons.push(rule?.cwd ? `目录 ${rule.cwd}` : '未设置目录')
  if (notifies) reasons.push(`通知 ${rule.channels!.join('、')}`)
  if (emits) reasons.push(`回发 ${rule.emits!.source}`)
  reasons.push(verified ? (verify?.commands?.length ? `验收 ${verify.commands.length} 条命令` : '验收仅 git 证据') : '没有独立验收')
  const trigger = rule?.when?.cron ? `定时 ${rule.when.cron}` : rule?.when?.source ? `事件 ${rule.when.source}` : '未配置'
  const rows: PlanRiskRow[] = [
    { label: '触发', value: trigger, warn: false },
    { label: '执行权限', value: access ? (access === 'read' ? '只读' : access === 'edit' ? '可写' : '完全权限') : '未登记', warn: access === 'full' },
    { label: '工作目录', value: rule?.cwd || '未设置', warn: !rule?.cwd },
    { label: '外发', value: [notifies ? `通知 ${rule.channels!.join('、')}` : '', emits ? `回发 ${rule.emits!.source}` : ''].filter(Boolean).join(' · ') || '无', warn: notifies || emits },
    { label: '资源', value: [rule?.parallel && rule.parallel > 1 ? `并行 ${rule.parallel}` : '', rule?.group ? `组串行 ${rule.group}` : '', rule?.resume ? '续会话' : ''].filter(Boolean).join(' · ') || '串行单轮', warn: false },
    { label: '独立验收', value: verified ? (verify?.commands?.length ? `${verify.commands.length} 条命令` : '仅 git 证据') : '未启用（不可证）', warn: !verified }
  ]
  return { level, reasons, rows }
}
