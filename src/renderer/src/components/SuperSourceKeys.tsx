import { useEffect, useState } from 'react'
import { KeyRound } from 'lucide-react'
import { island } from '../bridge'
import type { SuperSecretStatus, SuperSourceStatus } from '../../../shared/protocol'
import { Button, Input } from '../ui/components'
import { fill, FS, ink, R, sem, text } from '../ui/tokens'

interface Props {
  id: string
  /** 兼容旧 Studio；不消费 apiKey，不经回调传递真实凭据。 */
  apiKey?: string
  onSourceKey?: (id: string, key: string) => void
  hasAdapter?: boolean
  adapter?: string
  /** 规则保存成功后递增，触发重新读取来源是否已落盘（新增/改名后立即可生成密钥）。 */
  refreshNonce?: number
}
type Action = 'api' | 'reveal' | 'generate' | 'paste'
const row = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 } as const
const hint = { ...text.faint(), fontSize: FS.small }

export function SuperSourceKeys(props: Props): React.JSX.Element {
  return <Keys key={`${props.id}:${props.hasAdapter ?? props.adapter ?? ''}`} {...props} />
}
function Keys({ id, hasAdapter, adapter, refreshNonce }: Props): React.JSX.Element {
  const [status, setStatus] = useState<SuperSourceStatus>()
  const [webhook, setWebhook] = useState<SuperSecretStatus>()
  const [revision, refresh] = useState(0)
  const [action, setAction] = useState<Action | null>(null)
  const [paste, setPaste] = useState('')
  const [shown, setShown] = useState('')
  const [justGenerated, setJustGenerated] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const showHook = !!status?.hasAdapter && (hasAdapter ?? (adapter === undefined || !!adapter))
  useEffect(() => {
    let active = true
    void island.superSourceKeyStatus(id).then(async (s) => {
      if (!active) return
      setStatus(s)
      if (s.ok && s.hasAdapter && hasAdapter !== false && adapter !== '') {
        const st = await island.superSecretsStatus(id)
        if (active) setWebhook(st)
      }
    }).catch(() => { if (active) setMsg('无法读取密钥状态') })
    return () => { active = false }
  }, [id, hasAdapter, adapter, revision, refreshNonce])
  useEffect(() => {
    if (!shown) return
    const clear = () => setShown('')
    const timer = setTimeout(clear, 30_000)
    window.addEventListener('blur', clear)
    return () => { clearTimeout(timer); window.removeEventListener('blur', clear) }
  }, [shown])
  const choose = (a: Action | null): void => { setMsg(''); setShown(''); setPaste(''); setAction(a) }
  const apply = async (): Promise<void> => {
    if (!action || busy) return
    setBusy(true)
    try {
      if (action === 'api') {
        const r = await island.superSourceKeyNew(id, true)
        setMsg(r.ok ? (r.simulated ? '模拟密钥已生成；没有更改中台或磁盘。' : '新密钥已保存。可确认查看一次，再更新使用这个来源的脚本。') : r.error || '未生成')
        setJustGenerated(r.ok)
        if (r.ok) { setStatus(r); window.dispatchEvent(new CustomEvent('super-source-key-changed', { detail: id })) }
      } else if (action === 'reveal') {
        const r = await island.superSourceKeyReveal(id, true)
        if (r.ok && r.key) { setShown(r.key); setJustGenerated(false) } else setMsg(r.error || '无法显示')
      } else {
        const st = await island.superSecretsSet(id, action === 'paste' ? paste : undefined, true)
        setMsg(st.ok ? (st.simulated ? '已模拟保存；未写 secrets.env。' : '验签密钥已写入；请手动重启中台，并在 Webhook 发送端配置相同的密钥。') : st.error || '未保存')
        if (st.ok) setWebhook(st)
      }
    } catch { setMsg('操作未确认完成，请刷新状态后检查。') }
    finally { setAction(null); setPaste(''); setBusy(false) }
  }
  const shownStatus = (s?: SuperSecretStatus | SuperSourceStatus) => s?.exists ? (s.tail ? `已保存 · 尾号 ${s.tail}` : '已保存') : '未保存'
  return <section style={{ display: 'grid', gap: 8, padding: 10, borderRadius: R.md, background: fill(1), color: ink(1) }}>
    <div style={row}><KeyRound size={13} /><strong style={{ fontSize: FS.body }}>来源凭据</strong>
      {status?.simulated && <span style={{ color: sem.warn }}>演示 / 审计 · 只模拟</span>}
      <Button sm onClick={() => { choose(null); refresh((n) => n + 1); window.dispatchEvent(new CustomEvent('super-source-key-changed', { detail: id })) }} disabled={busy}>刷新状态</Button></div>
    <div style={row}><span style={text.subtitle()}>事件 API 密钥</span><span style={hint}>{status?.ok ? shownStatus(status) : status?.error || '读取中…'}</span>
      <Button sm disabled={!status?.ok || busy} onClick={() => choose('api')}>{status?.exists ? '轮换密钥' : '生成密钥'}</Button>
      {justGenerated && <Button sm disabled={busy} onClick={() => choose('reveal')}>查看新密钥</Button>}</div>
    {showHook && <><div style={row}><span style={text.subtitle()}>Webhook 验签密钥</span><span style={hint}>{webhook?.error || (webhook ? shownStatus(webhook) : '读取中…')}</span>
      <Button sm disabled={busy} onClick={() => choose('generate')}>生成随机值</Button><Button sm disabled={busy} onClick={() => choose('paste')}>粘贴验签密钥</Button></div>
      <span style={hint}>写入 secrets.env 后需手动重启中台。仅显示尾号；要同步到发送端，请粘贴双方约定的密钥。</span></>}
    {action && <div style={{ display: 'grid', gap: 6 }}>
      <span style={{ color: sem.warn, fontSize: FS.small }}>{action === 'reveal' ? '显示完整密钥 30 秒。勿投屏、勿贴入仓库或聊天。' : action === 'api' ? `为 ${id} 新建钥匙会使中台上同名来源的旧密钥失效，即使岛本机尚未保存旧钥。确认继续？` : `替换 ${id} 的验签密钥？重启后旧签名将不再有效。`}</span>
      {action === 'paste' && <div onPasteCapture={(e) => { if (/[\r\n\u2028\u2029]/.test(e.clipboardData.getData('text/plain'))) { e.preventDefault(); setMsg('拒绝带换行的密钥，未修改输入。') } }}>
        <Input type="password" value={paste} onChange={setPaste} placeholder="粘贴单行 Webhook 验签密钥" /></div>}
      <div style={row}><Button sm variant="warn" disabled={busy || (action === 'paste' && !paste)} onClick={() => void apply()}>{action === 'reveal' ? '确认显示明文' : '确认替换 / 生成'}</Button>
        <Button sm disabled={busy} onClick={() => choose(null)}>取消</Button></div></div>}
    {shown && <div style={row}><code style={{ ...text.mono(11), userSelect: 'all', overflowWrap: 'anywhere' }}>{shown}</code><Button sm onClick={() => setShown('')}>立即隐藏</Button></div>}
    {msg && <span role="status" style={hint}>{msg}</span>}
  </section>
}
