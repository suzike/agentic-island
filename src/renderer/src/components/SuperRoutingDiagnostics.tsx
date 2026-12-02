// 编排工作台 · 路由体检：配置面静态诊断 + 事件试投。
// 只回答“按当前草稿，这条事件会命中谁、哪些链路断了”；实际投递仍以执行器为准。
import { useState } from 'react'
import type { AutoloopAgentDef, AutoloopRuleDef, AutoloopSourceDef } from '../../../shared/protocol'
import { diagnoseRouting, simulateRoute, type RouteMatch, type RoutingIssue } from '../../../shared/rule-routing'
import { Button, Input } from '../ui/components'
import { Ico } from '../ui/icons'
import { accentText, fill, hairline, ink, R, sem, semBg, surface, text } from '../ui/tokens'

const toneOf = (s: RoutingIssue['severity']): string =>
  s === 'error' ? sem.danger : s === 'warning' ? sem.warn : ink(3)

export function SuperRoutingDiagnostics({ rules, sources, agents }: {
  rules: AutoloopRuleDef[]
  sources: Record<string, AutoloopSourceDef>
  agents: Record<string, AutoloopAgentDef>
}): React.JSX.Element | null {
  const issues = diagnoseRouting(rules, sources, agents)
  const errors = issues.filter((i) => i.severity === 'error').length
  const warnings = issues.filter((i) => i.severity === 'warning').length
  const infos = issues.filter((i) => i.severity === 'info').length
  const [open, setOpen] = useState(issues.length > 0)
  const [all, setAll] = useState(false)
  const [src, setSrc] = useState(Object.keys(sources)[0] || '')
  const [type, setType] = useState('')
  const [tested, setTested] = useState<{ source: string; type: string; matches: RouteMatch[]; sig: string } | null>(null)
  if (!rules.length) return null
  // 试投结果绑定当时的草稿快照；规则/来源/Agent 一变，旧结论立即标为过期，不冒充当前草稿
  const sig = JSON.stringify({ rules, sources, agents })
  const fresh = tested?.sig === sig ? tested : null

  const runTest = (): void => {
    const s = src.trim()
    if (!s) { setTested({ source: '', type: type.trim(), matches: [], sig }); return }
    setTested({ source: s, type: type.trim(), matches: simulateRoute(rules, s, type), sig })
  }

  return (
    <div data-routing-diagnostics style={{ ...surface.section(), padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <Ico.loop size={12} strokeWidth={2} style={{ color: accentText(), flex: 'none' }} />
        <span style={{ ...text.overline(), color: ink(3) }}>路由体检</span>
        {errors > 0 && <span style={{ fontSize: 8.5, fontWeight: 700, padding: '1px 6px', borderRadius: R.sm, background: semBg(sem.danger, 0.14), color: sem.danger }}>{errors} 个断链</span>}
        {warnings > 0 && <span style={{ fontSize: 8.5, fontWeight: 700, padding: '1px 6px', borderRadius: R.sm, background: semBg(sem.warn, 0.14), color: sem.warn }}>{warnings} 个提醒</span>}
        {infos > 0 && <span style={{ ...text.faint(), fontSize: 8.5 }}>{infos} 个闲置</span>}
        {errors + warnings + infos === 0 && <span style={{ fontSize: 8.5, color: sem.calm, fontWeight: 650 }}>未发现断链</span>}
        <span style={{ flex: 1 }} />
        <Button sm variant="ghost" onClick={() => setOpen((v) => !v)}>{open ? '收起' : '展开'}</Button>
      </div>
      <span style={{ ...text.faint(), fontSize: 8.5, lineHeight: 1.5 }}>
        静态检查当前草稿：来源/Agent 引用、同事件多规则、回发断链、自触发与回发环。事件类型按 <span style={text.mono(8.5)}>*</span> 通配推断，实际投递以执行器为准。
      </span>
      {open && (
        <>
          {issues.length === 0
            ? <span style={{ fontSize: 9, color: sem.calm }}>每条规则都有来源与 Agent，回发也都有接手；事件试投可直接验证。</span>
            : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                {issues.slice(0, all ? 40 : 6).map((i, idx) => (
                  <div key={`${i.code}:${i.rule || i.source || ''}:${idx}`} style={{ display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 }}>
                    <span style={{ width: 5, height: 5, borderRadius: 999, background: toneOf(i.severity), flex: 'none', transform: 'translateY(-1px)' }} />
                    <span style={{ fontSize: 9, color: i.severity === 'info' ? ink(3) : ink(1), minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={i.message}>
                      {i.message}
                    </span>
                    {i.hint && <span style={{ ...text.faint(), fontSize: 8.5, flex: 'none' }}>{i.hint}</span>}
                  </div>
                ))}
                {issues.length > 6 && <Button sm variant="ghost" onClick={() => setAll((v) => !v)}>{all ? '收起' : `再看 ${issues.length - 6} 条`}</Button>}
              </div>
            )}

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', borderTop: `0.5px solid ${hairline(0.08)}`, paddingTop: 6 }}>
            <span style={{ fontSize: 9, fontWeight: 650, color: ink(2), flex: 'none' }}>事件试投</span>
            <div style={{ width: 120 }}><Input value={src} onChange={setSrc} placeholder="来源，如 shop" /></div>
            <div style={{ width: 160 }}><Input value={type} onChange={setType} placeholder="类型，如 order.paid" /></div>
            <Button sm variant="tinted" onClick={runTest}>试投</Button>
            {tested && !fresh && <span style={{ fontSize: 9, color: sem.warn }}>草稿已变化，请重新试投</span>}
            {fresh && (
              fresh.source === ''
                ? <span style={{ fontSize: 9, color: sem.warn }}>先填事件来源</span>
                : fresh.matches.length === 0
                  ? <span style={{ fontSize: 9, color: sem.warn }}>无人接手：这条事件会进「无人接手」排错入口</span>
                  : (
                    <span style={{ fontSize: 9, color: ink(2), minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      命中 {fresh.matches.length} 条：{fresh.matches.map((m) => `${m.rule}（${m.agent}${m.group ? ` · 组 ${m.group}` : ''}）`).join('、')}
                    </span>
                  )
            )}
          </div>
          <span style={{ ...text.faint(), fontSize: 8 }}>试投不发送真实事件，也不启动任何轮次；只按当前草稿推演。</span>
        </>
      )}
    </div>
  )
}
