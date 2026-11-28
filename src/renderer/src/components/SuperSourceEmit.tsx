import { useEffect, useState } from 'react'
import { Copy, Send } from 'lucide-react'
import type { AutoloopRules, SuperEmitRoute, SuperSourceStatus } from '../../../shared/protocol'
import { eventInputError } from '../../../shared/super-source'
import { island } from '../bridge'
import { sourceSnippet, type SourceLanguage } from '../logic/super-source-snippets'
import { Button, Input, Segmented } from '../ui/components'
import { fill, FS, ink, R, sem, text } from '../ui/tokens'

interface Props {
  id: string
  /** 兼容参数；片段和真发都不会使用父组件传来的密钥。 */
  apiKey?: string
  draft?: AutoloopRules | null
}
const languages: { key: SourceLanguage; label: string }[] = [
  { key: 'powershell', label: 'PowerShell' }, { key: 'matlab', label: 'MATLAB' }, { key: 'python', label: 'Python' }, { key: 'curl', label: 'curl' }
]
const row = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 } as const
export function SuperSourceEmit(props: Props): React.JSX.Element { return <Emitter key={props.id} {...props} /> }
function Emitter({ id, draft }: Props): React.JSX.Element {
  const matlab = /^matlab(?:-\d+)?$/.test(id)
  const [lang, setLang] = useState<SourceLanguage>(matlab ? 'matlab' : 'powershell')
  const [type, setType] = useState(matlab ? 'sim.fail' : /^folder(?:-\d+)?$/.test(id) ? 'folder.created' : 'order.failed')
  const [subject, setSubject] = useState('')
  const [state, setState] = useState<SuperSourceStatus>()
  const [plan, setPlan] = useState<SuperEmitRoute>()
  const [revealed, setRevealed] = useState('')
  const [confirm, setConfirm] = useState<'reveal' | 'send' | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  useEffect(() => {
    let active = true
    const load = () => { void island.superSourceKeyStatus(id).then((s) => { if (active) setState(s) }).catch(() => { if (active) setMsg('无法读取来源状态') }) }
    const changed = (e: Event) => { if ((e as CustomEvent).detail === id) { setRevealed(''); setConfirm(null); load() } }
    load(); window.addEventListener('super-source-key-changed', changed)
    return () => { active = false; window.removeEventListener('super-source-key-changed', changed) }
  }, [id])
  useEffect(() => {
    if (!revealed) return
    const hide = () => setRevealed('')
    const timer = setTimeout(hide, 30_000)
    window.addEventListener('blur', hide)
    return () => { clearTimeout(timer); window.removeEventListener('blur', hide) }
  }, [revealed])
  useEffect(() => { setPlan(undefined); setConfirm(null) }, [draft])
  const base = state?.endpoint ? new URL(state.endpoint).origin : 'http://127.0.0.1:3350'
  const invalid = eventInputError(type, subject)
  const snippet = invalid ? '' : sourceSnippet(lang, base, type, subject, revealed || undefined)
  const edit = (fn: (s: string) => void, s: string): void => { fn(s); setConfirm(null); setPlan(undefined); setMsg('') }
  const preview = async (): Promise<void> => {
    setBusy(true); setConfirm(null)
    try {
      const r = await island.superEmitPreview(id, type, subject, draft ?? undefined)
      setPlan(r.route); setMsg(r.ok ? '' : r.error || '预演不可用')
    } catch { setMsg('无法预演'); setPlan(undefined) } finally { setBusy(false) }
  }
  const perform = async (): Promise<void> => {
    if (!confirm || busy) return
    setBusy(true)
    try {
      if (confirm === 'reveal') {
        const r = await island.superSourceKeyReveal(id, true)
        if (r.ok && r.key) { setRevealed(r.key); setMsg('') } else setMsg(r.error || '无法显示实值片段')
      } else {
        const r = await island.superEmitTest(id, type, subject, true)
        setMsg(r.ok ? r.lines?.join(' · ') || '中台已确认' : r.error || '没有收到确认')
      }
    } catch { setMsg('未取得操作结果，请检查状态后再试。') }
    finally { setConfirm(null); setBusy(false) }
  }
  return <section style={{ display: 'grid', gap: 8, padding: 10, borderRadius: R.md, background: fill(1), color: ink(1) }}>
    <div style={row}><Send size={13} /><strong style={{ fontSize: FS.body }}>发射片段与路由</strong>
      {state?.simulated && <span style={{ color: sem.warn }}>演示 / 审计 · 测试只模拟</span>}</div>
    <div style={row}><Input value={type} onChange={(s) => edit(setType, s)} placeholder="事件类型，如 sim.fail" style={{ flex: 1, minWidth: 120 }} />
      <Input value={subject} onChange={(s) => edit(setSubject, s)} placeholder="对象编号（可选，如 #12）" style={{ flex: 1, minWidth: 120 }} /></div>
    <div style={row}><Segmented options={languages} value={lang} onChange={(l) => { setLang(l); setConfirm(null) }} /></div>
    {!state?.endpoint && <span style={text.faint()}>以下为默认本机地址示例；真实操作须启用本机中台并保存来源。</span>}
    {invalid ? <span style={{ color: sem.warn }}>{invalid}</span> : <pre style={{ ...text.mono(11), color: ink(1), background: fill(2), padding: 9, borderRadius: R.sm, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', userSelect: 'text', margin: 0 }}>{snippet}</pre>}
    {!revealed ? <div style={row}><Button sm icon={Copy} disabled={!snippet} onClick={() => { island.clipWriteText(snippet); setMsg('已复制环境变量片段，不含密钥。') }}>复制片段</Button>
      <Button sm disabled={!state?.exists || busy || !snippet} onClick={() => setConfirm('reveal')}>显示实值片段</Button></div>
      : <div style={row}><span style={{ color: sem.danger }}>此文本含密钥，勿提交仓库或聊天。30 秒后隐藏。</span><Button sm onClick={() => setRevealed('')}>恢复环境变量</Button></div>}
    <div style={row}><Button sm disabled={busy || !!invalid} onClick={() => void preview()}>预演{draft ? '当前草稿' : '已保存规则'}</Button>
      <Button sm disabled={busy || !!invalid || !state?.exists} onClick={() => setConfirm('send')}>{state?.simulated ? '模拟测试事件' : '发送测试事件'}</Button></div>
    {confirm && <div style={row}><span style={{ color: sem.danger, fontSize: FS.small }}>{confirm === 'reveal' ? '此文本含密钥，勿提交仓库或聊天。确认显示？' : state?.simulated ? `模拟 ${id} 的 ${type}，不会连接中台。` : `向 ${base}/v1/events 发送 ${id} 的 ${type}${subject ? ` (${subject})` : ''}？将按已保存规则实际启动匹配的 Agent，与草稿预演无关。`}</span>
      <Button sm disabled={busy} variant="warn" onClick={() => void perform()}>{confirm === 'reveal' ? '确认显示实值' : '确认发送'}</Button><Button sm disabled={busy} onClick={() => setConfirm(null)}>取消</Button></div>}
    {plan && <div style={{ ...text.faint(), whiteSpace: 'pre-wrap' }}>{plan.lines.join('\n')}</div>}
    {(msg || state?.error) && <span role="status" style={text.faint()}>{msg || state?.error}</span>}
  </section>
}
