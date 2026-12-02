// L4 反馈 Proposal 面板：按规则展示可审查的优化建议。
// 边界：采纳/忽略只记录状态，不自动修改规则/prompt/验证门；应用永远由用户手动完成。
import { useEffect, useState } from 'react'
import type { SuperFeedbackProposal } from '../../../shared/protocol'
import { island } from '../bridge'
import { Button } from '../ui/components'
import { fill, FS, hairline, ink, R, sem, semBg, SP, text } from '../ui/tokens'

const TONE = { danger: sem.danger, warn: sem.warn, info: ink(3) } as const

const STATUS_LABEL: Record<SuperFeedbackProposal['status'], string> = {
  proposed: '待审查',
  accepted: '已采纳',
  rejected: '已忽略',
  expired: '已过期'
}

export function SuperFeedbackPanel({ rule, onRevise, onClose }: { rule: string; onRevise?: (rule: string, problem: string) => void; onClose: () => void }): React.JSX.Element {
  const [items, setItems] = useState<SuperFeedbackProposal[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [aiText, setAiText] = useState('')
  const [aiBusy, setAiBusy] = useState(false)
  const [aiError, setAiError] = useState('')

  const load = async (): Promise<void> => {
    try {
      const r = await island.superFeedbackList(rule)
      if (r.ok && r.proposals) setItems(r.proposals)
    } catch { /* 读取失败保留空列表 */ }
  }
  const scan = async (): Promise<void> => {
    setBusy(true); setError('')
    try {
      const r = await island.superFeedbackScan(rule)
      if (r.ok && r.proposals) setItems(r.proposals)
      else setError(r.error || '生成失败')
    } catch (e) { setError(String((e as Error)?.message || e)) } finally { setBusy(false) }
  }
  /** 全链路 AI：把健康分/最近轮次/验证证据/裁决交给本机 Agent 解读（只读建议） */
  const interpret = async (): Promise<void> => {
    setAiBusy(true)
    setAiError('')
    try {
      const r = await island.superRuleDiagnose(rule)
      if (r.ok && r.text) setAiText(r.text)
      else setAiError(r.error || 'AI 解读失败')
    } catch (e) {
      setAiError(String((e as Error)?.message || e))
    } finally {
      setAiBusy(false)
    }
  }

  const decide = async (id: string, status: 'accepted' | 'rejected'): Promise<void> => {
    setBusy(true)
    try {
      const r = await island.superFeedbackDecide(id, status)
      if (!r.ok) setError(r.error || '状态写入失败')
      await load()
    } finally { setBusy(false) }
  }

  useEffect(() => { void load() }, [rule])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 7, padding: '8px 10px', borderRadius: R.md, background: fill(1) }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
        <span style={{ ...text.overline(), color: ink(2) }}>优化建议</span>
        <span style={{ ...text.faint(), fontSize: 9 }}>只生成建议，不自动改规则</span>
        <span style={{ flex: 1 }} />
        <Button sm variant="ghost" disabled={busy} onClick={() => { void scan() }}>{busy ? '生成中…' : '重新扫描'}</Button>
        <Button sm variant="ghost" disabled={aiBusy} onClick={() => { void interpret() }} title="本机 Agent 解读健康分/最近轮次/验证证据（只读）">{aiBusy ? '解读中…' : 'AI 解读'}</Button>
        <Button sm variant="ghost" onClick={onClose}>关闭</Button>
      </div>
      {error && <span style={{ ...text.dim(), color: sem.danger }}>{error}</span>}
      {(aiText || aiError || aiBusy) && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3, padding: '6px 8px', borderRadius: R.sm, background: fill(1) }}>
          <span style={{ ...text.overline(), color: ink(3) }}>AI 解读</span>
          {aiBusy && <span style={text.faint()}>本机 Agent 正在读取健康与证据…</span>}
          {aiError && <span style={{ fontSize: 9, color: sem.danger }}>{aiError}</span>}
          {aiText && <pre style={{ margin: 0, fontSize: 9, lineHeight: 1.6, color: ink(2), whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 200, overflow: 'auto' }}>{aiText}</pre>}
          {aiText && onRevise && (
            <Button sm variant="tinted" onClick={() => onRevise(rule, aiText)}>据此生成修订</Button>
          )}
          <span style={{ ...text.faint(), fontSize: 8.5 }}>解读只基于现有证据；建议需人工判断，不会自动改规则。</span>
        </div>
      )}
      {items.length === 0 && !busy && (
        <span style={text.faint()}>还没有建议——点「重新扫描」按健康分、最近验证与重试数据生成。</span>
      )}
      {items.map((p) => (
        <div key={p.id} style={{ display: 'flex', flexDirection: 'column', gap: 3, padding: '6px 8px', borderRadius: R.sm, background: fill(2) }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <span style={{ width: 5, height: 5, borderRadius: 999, background: TONE[p.severity], flex: 'none' }} />
            <span style={{ fontSize: 10, fontWeight: 700, color: ink(1), minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.title}</span>
            <span style={{
              marginLeft: 'auto', flex: 'none', fontSize: 8.5, fontWeight: 700, padding: '0 6px', borderRadius: R.sm,
              background: p.status === 'proposed' ? semBg(TONE[p.severity], 0.12) : fill(1),
              color: p.status === 'proposed' ? TONE[p.severity] : ink(3)
            }}>{STATUS_LABEL[p.status]}</span>
          </div>
          <span style={{ fontSize: 9.5, color: ink(3), lineHeight: 1.5 }}>{p.detail}</span>
          {p.status === 'proposed' && (
            <div style={{ display: 'flex', gap: 6, paddingTop: 1 }}>
              <Button sm variant="ghost" disabled={busy} onClick={() => { void decide(p.id, 'accepted') }}>采纳</Button>
              <Button sm variant="ghost" disabled={busy} onClick={() => { void decide(p.id, 'rejected') }}>忽略</Button>
            </div>
          )}
          {p.decidedAt && <span style={{ ...text.faint(), fontSize: 8.5 }}>处理于 {new Date(p.decidedAt).toLocaleString()}</span>}
        </div>
      ))}
      <div style={{ height: 0.5, background: hairline(0.06) }} />
      <span style={{ ...text.faint(), fontSize: 8.5 }}>采纳只表示你认可方向；请到规则/计划编辑器手动调整并重新审阅部署。</span>
    </div>
  )
}
