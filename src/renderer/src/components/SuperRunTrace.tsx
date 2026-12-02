// L3-B 统一 Run Trace 面板：一轮运行的规则/计划版本/验证证据/裁决/规则级事实。
// 诚实边界：事实只有规则粒度（上游 fact 不带 runId），面板显式标注"规则级事实"，不伪装成单轮。
import { useState } from 'react'
import type { SuperRunTrace } from '../../../shared/protocol'
import { island } from '../bridge'
import { Button } from '../ui/components'
import { fill, FS, hairline, ink, R, sem, semBg, SP, text } from '../ui/tokens'

const fmt = (ts: number | null | undefined): string => {
  if (!ts) return '—'
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

const STATE_TONE: Record<string, string> = {
  done: sem.calm,
  nothing: ink(3),
  cancelled: sem.warn,
  claimed: sem.focus,
  queued: ink(3),
  unknown: sem.warn
}

export function SuperRunTraceToggle({ provider, runId, onRevise }: { provider: string; runId: number; onRevise?: (rule: string, problem: string) => void }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [trace, setTrace] = useState<SuperRunTrace | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [diag, setDiag] = useState('')
  const [diagBusy, setDiagBusy] = useState(false)
  const [diagError, setDiagError] = useState('')

  const runDiagnose = async (): Promise<void> => {
    setDiagBusy(true)
    setDiagError('')
    try {
      const r = await island.superRunDiagnose(provider, runId)
      if (r.ok && r.text) setDiag(r.text)
      else setDiagError(r.error || '诊断失败')
    } catch (e) {
      setDiagError(String((e as Error)?.message || e))
    } finally {
      setDiagBusy(false)
    }
  }

  const toggle = async (): Promise<void> => {
    if (open) { setOpen(false); return }
    setOpen(true)
    if (trace || busy) return
    setBusy(true)
    setError('')
    try {
      const r = await island.superRunTrace(provider, runId)
      if (r.ok && r.trace) setTrace(r.trace)
      else setError(r.error || '读取失败')
    } catch (e) {
      setError(String((e as Error)?.message || e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <Button sm variant="ghost" onClick={() => { void toggle() }} style={{ alignSelf: 'flex-start' }}>
        {open ? '收起追踪' : '追踪'}
      </Button>
      {open && (
        <div style={{ ...text.body(), fontSize: FS.small, background: fill(1), borderRadius: R.md, padding: '7px 10px', display: 'flex', flexDirection: 'column', gap: 6 }}>
          {busy && <span style={text.faint()}>读取运行追踪…</span>}
          {error && <span style={{ color: sem.danger }}>{error}</span>}
          {trace && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                <span style={{
                  fontSize: FS.tiny, fontWeight: 700, padding: '1px 7px', borderRadius: R.sm,
                  background: semBg(STATE_TONE[trace.state] || ink(3), 0.12), color: STATE_TONE[trace.state] || ink(3)
                }}>{trace.state}</span>
                <span style={{ ...text.mono(9), color: ink(2) }}>{trace.rule || '—'}</span>
                {trace.agent && <span style={{ ...text.mono(9), color: ink(3) }}>{trace.agent}</span>}
                {trace.lane && <span style={{ ...text.faint(), fontSize: FS.tiny }}>事项 {trace.lane}</span>}
                {trace.plan && <span title={`计划 ${trace.plan.planId} · #${trace.plan.hash}`} style={{ ...text.mono(9), color: ink(3) }}>计划 r{trace.plan.revision}</span>}
                {trace.evaluation && (
                  <span title={`${trace.evaluation.checks.length} 项检查`} style={{
                    fontSize: 8.5, fontWeight: 700, padding: '1px 7px', borderRadius: R.sm,
                    background: semBg(trace.evaluation.state === 'passed' ? sem.calm : trace.evaluation.state === 'failed' ? sem.danger : ink(3), 0.12),
                    color: trace.evaluation.state === 'passed' ? sem.calm : trace.evaluation.state === 'failed' ? sem.danger : ink(3)
                  }}>验收 {trace.evaluation.state === 'passed' ? '通过' : trace.evaluation.state === 'failed' ? '未过' : trace.evaluation.state === 'skipped' ? '跳过' : '未知'}</span>
                )}
                <span style={{ marginLeft: 'auto', ...text.faint(), fontSize: FS.tiny }}>{trace.completeness === 'complete' ? '完整' : trace.completeness === 'partial' ? '部分' : '未知'}</span>
                <Button sm variant="ghost" disabled={diagBusy} onClick={() => { void runDiagnose() }} title="本机 Agent 读取本轮追踪并输出诊断（只读建议，不自动改配置）">
                  {diagBusy ? '诊断中…' : 'AI 诊断'}
                </Button>
              </div>
              {trace.notes.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, color: sem.warn, fontSize: FS.tiny }}>
                  {trace.notes.map((n, i) => <span key={i}>ℹ️ {n}</span>)}
                </div>
              )}
              <div style={{ borderTop: `0.5px solid ${hairline(0.07)}`, paddingTop: 5, display: 'flex', flexDirection: 'column', gap: 3 }}>
                <span style={{ ...text.overline(), color: ink(3) }}>验证证据</span>
                {trace.evidence ? (
                  <>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'baseline' }}>
                      <span style={{ fontWeight: 700, color: trace.evidence.state === 'pass' ? sem.calm : trace.evidence.state === 'fail' ? sem.danger : ink(3) }}>
                        {trace.evidence.state === 'pass' ? '通过' : trace.evidence.state === 'fail' ? '失败' : '跳过'}
                      </span>
                      {trace.evidence.reason && <span style={text.faint()}>{trace.evidence.reason}</span>}
                      {trace.evidence.git?.used && <span style={{ ...text.mono(8.5), color: ink(3) }}>git {(trace.evidence.git.from || '').slice(0, 7)} → {(trace.evidence.git.to || '').slice(0, 7)}</span>}
                    </div>
                    {(trace.evidence.commands || []).map((c, i) => (
                      <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'baseline', minWidth: 0 }}>
                        <span style={{ ...text.mono(8.5), color: c.exitCode === 0 ? sem.calm : sem.danger, flex: 'none' }}>exit {c.exitCode}</span>
                        <span style={{ ...text.mono(8.5), color: ink(2), minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={c.command}>{c.command}</span>
                        <span style={{ ...text.faint(), fontSize: FS.tiny, flex: 'none' }}>{Math.round(c.ms / 1000)}s</span>
                      </div>
                    ))}
                  </>
                ) : <span style={text.faint()}>没有独立验证证据</span>}
              </div>
              <div style={{ borderTop: `0.5px solid ${hairline(0.07)}`, paddingTop: 5, display: 'flex', flexDirection: 'column', gap: 3 }}>
                <span style={{ ...text.overline(), color: ink(3) }}>裁决（{trace.decisions.length}）</span>
                {trace.decisions.length === 0 && <span style={text.faint()}>没有相关裁决</span>}
                {trace.decisions.map((d, i) => (
                  <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'baseline', minWidth: 0 }}>
                    <span style={{ ...text.mono(8.5), color: ink(4), flex: 'none' }}>{fmt(d.at)}</span>
                    <span style={{ fontSize: FS.tiny, color: ink(2), flex: 'none' }}>{d.action === 'answer' ? '回答' : d.action === 'resolve' ? '结案' : '信任'}</span>
                    <span style={{ fontSize: FS.tiny, color: ink(3), minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.choiceText || d.text || '—'}{d.channel ? ` · ${d.channel}` : ''}{d.by ? ` · ${d.by}` : ''}</span>
                  </div>
                ))}
              </div>
              <div style={{ borderTop: `0.5px solid ${hairline(0.07)}`, paddingTop: 5, display: 'flex', flexDirection: 'column', gap: 3 }}>
                <span style={{ ...text.overline(), color: ink(3) }}>规则级事实（{trace.facts.length}）</span>
                {trace.facts.length === 0 && <span style={text.faint()}>没有该规则的在线事实</span>}
                {trace.facts.map((f, i) => (
                  <div key={`${f.provider || ''}:${f.seq}:${i}`} style={{ display: 'flex', gap: 6, alignItems: 'baseline', minWidth: 0 }}>
                    <span style={{ ...text.mono(8.5), color: ink(4), flex: 'none' }}>{fmt(f.at)}</span>
                    <span style={{ ...text.mono(8.5), color: ink(2), flex: 'none' }}>{f.seq}</span>
                    <span style={{ ...text.mono(8.5), color: ink(2), flex: 'none' }}>{f.type}</span>
                    {f.lane && <span style={text.faint()}>{f.lane}</span>}
                  </div>
                ))}
                <span style={{ ...text.faint(), fontSize: 8.5 }}>上游事实不携带 runId：这里按规则关联，不代表只属于这一轮。</span>
              </div>
              {(diag || diagError || diagBusy) && (
                <div style={{ borderTop: `0.5px solid ${hairline(0.07)}`, paddingTop: 5, display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <span style={{ ...text.overline(), color: ink(3) }}>AI 诊断</span>
                  {diagBusy && <span style={text.faint()}>本机 Agent 正在读取证据并生成诊断…</span>}
                  {diagError && <span style={{ fontSize: 9, color: sem.danger }}>{diagError}</span>}
                  {diag && (
                    <pre style={{
                      margin: 0, padding: '6px 8px', borderRadius: R.sm, background: fill(1), border: `0.5px solid ${hairline(0.06)}`,
                      fontSize: 9, lineHeight: 1.6, color: ink(2), whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 220, overflow: 'auto'
                    }}>{diag}</pre>
                  )}
                  {diag && onRevise && trace.rule && (
                    <Button sm variant="tinted" onClick={() => onRevise(trace.rule, diag)}>据此生成修订</Button>
                  )}
                  <span style={{ ...text.faint(), fontSize: 8.5 }}>诊断只基于本轮证据；建议需人工判断，不会自动修改规则或权限。</span>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}
