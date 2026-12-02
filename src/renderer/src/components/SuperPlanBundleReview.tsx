// 多规则 Bundle 审阅：把 AI 拆出的 1-5 条规则逐条摊开（触发/Agent/目录/风险/提示词）。
// 明确边界：这是同一批提交的独立回路，不是 DAG；跨规则依赖用 emits 表达。
import type { AutoloopRuleDef, SuperVerifyConfig } from '../../../shared/protocol'
import type { ChainBundleDoc } from '../logic/chainComposer'
import { triggerOf } from '../logic/chainComposer'
import type { AutoloopRules } from '../../../shared/protocol'
import { Button } from '../ui/components'
import { fill, FS, hairline, ink, R, sem, semBg, surface, text } from '../ui/tokens'

export function SuperPlanBundleReview({ bundle, base, verify, onEdit }: { bundle: ChainBundleDoc; base: AutoloopRules; verify?: SuperVerifyConfig; onEdit?: (rules: AutoloopRuleDef[]) => void }): React.JSX.Element {
  const rules = bundle.rules
  const move = (index: number, delta: number): void => {
    if (!onEdit || index + delta < 0 || index + delta >= rules.length) return
    const next = [...rules]
    const [x] = next.splice(index, 1)
    next.splice(index + delta, 0, x)
    onEdit(next)
  }
  const remove = (index: number): void => {
    if (!onEdit || rules.length <= 1) return
    onEdit(rules.filter((_, i) => i !== index))
  }
  const verifyOn = !!(verify?.enabled)
  return (
    <div style={{ ...surface.section(), borderRadius: R.md, padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 5 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, flexWrap: 'wrap' }}>
        <span style={{ ...text.overline(), color: ink(3) }}>多规则 Bundle</span>
        <span style={{ fontSize: 8.5, fontWeight: 700, padding: '0 6px', borderRadius: R.sm, background: semBg(sem.focus, 0.12), color: sem.focus }}>{rules.length} 条独立规则</span>
        <span style={{ ...text.faint(), fontSize: 8.5 }}>不是 DAG；跨规则依赖用「回发事件」表达</span>
      </div>
      {rules.map((rule, i) => {
        const agent = rule.to ? base.agents?.[rule.to] : undefined
        const access = agent && typeof agent.access === 'string' ? agent.access : ''
        const trigger = triggerOf(rule.when)
        const tags: { label: string; tone: string }[] = []
        if (access === 'edit' || access === 'full') tags.push({ label: access === 'full' ? '完全权限' : '可写', tone: access === 'full' ? sem.danger : sem.warn })
        if (rule.channels?.length) tags.push({ label: `通知 ${rule.channels.join('/')}`, tone: sem.focus })
        if (rule.emits?.source) tags.push({ label: `回发 ${rule.emits.source}`, tone: sem.focus })
        if (!verifyOn) tags.push({ label: '无独立验收', tone: sem.warn })
        if ((rule.parallel || 1) > 1) tags.push({ label: `并行 ${rule.parallel}`, tone: ink(3) })
        return (
          <div key={rule.name} style={{ display: 'flex', flexDirection: 'column', gap: 2, borderTop: i ? `0.5px solid ${hairline(0.06)}` : undefined, paddingTop: i ? 5 : 0 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 10, fontWeight: 700, color: ink(1) }}>{rule.name}</span>
              <span style={{ ...text.mono(8.5), color: ink(3) }}>
                {trigger === 'manual' ? '仅手动' : trigger === 'cron' ? `定时 ${rule.when?.cron || '—'}` : `事件 ${rule.when?.source} · ${(rule.when?.types || []).join('、')}`}
              </span>
              <span style={{ ...text.mono(8.5), color: ink(2) }}>→ {rule.to}{access ? `（${access === 'read' ? '只读' : access === 'edit' ? '可写' : '完全权限'}）` : ''}</span>
              {rule.cwd && <span style={{ ...text.mono(8.5), color: ink(3) }}>{rule.cwd}</span>}
              {onEdit && (
                <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 3, flex: 'none' }}>
                  <Button sm variant="ghost" disabled={i === 0} title="上移" onClick={() => move(i, -1)}>↑</Button>
                  <Button sm variant="ghost" disabled={i === rules.length - 1} title="下移" onClick={() => move(i, 1)}>↓</Button>
                  <Button sm variant="ghost" disabled={rules.length <= 1} title="从本批移除（不会删除已保存规则）" onClick={() => remove(i)}>移除</Button>
                </span>
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
              {tags.map((t, j) => (
                <span key={j} style={{ fontSize: 8, fontWeight: 700, padding: '0 5px', borderRadius: R.sm, background: semBg(t.tone, 0.12), color: t.tone }}>{t.label}</span>
              ))}
              {rule.prompt && <span style={{ ...text.faint(), fontSize: 8.5, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={rule.prompt}>{rule.prompt.slice(0, 90)}{rule.prompt.length > 90 ? '…' : ''}</span>}
            </div>
          </div>
        )
      })}
      <div style={{ borderTop: `0.5px solid ${hairline(0.06)}`, paddingTop: 4, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span style={{ ...text.faint(), fontSize: 8.5 }}>
          验收：{verifyOn ? `${verify?.commands?.length || 0} 条命令 + git 证据（整批共用）` : '未启用（整批都只有 Agent 自述）'}
        </span>
        <span style={{ ...text.faint(), fontSize: 8.5 }}>合并保存会一次性写入整批（同一份 rules.json 原子提交）；任一条被打回则整批不落盘。</span>
      </div>
    </div>
  )
}
