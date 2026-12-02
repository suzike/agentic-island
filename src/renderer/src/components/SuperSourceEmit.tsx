import { useEffect, useMemo, useRef, useState } from 'react'
import { Copy, Send } from 'lucide-react'
import type { AutoloopRules, SuperEmitRoute, SuperIngressRecord, SuperIngressStatus, SuperSourceStatus } from '../../../shared/protocol'
import { eventInputError } from '../../../shared/super-source'
import { formatEventPayload, normalizeEventFormatMapping } from '../../../shared/event-format'
import { island } from '../bridge'
import { sourceSnippet, type SourceLanguage } from '../logic/super-source-snippets'
import { clearFormatDraft, readFormatDraft, writeFormatDraft } from '../logic/super-format-draft'
import { Button, Input, Segmented } from '../ui/components'
import { fill, FS, ink, R, sem, semBg, text } from '../ui/tokens'

interface Props {
  id: string
  /** 兼容参数；片段和真发都不会使用父组件传来的密钥。 */
  apiKey?: string
  draft?: AutoloopRules | null
  /** 规则保存后对账完成时递增，卡片与面板据此重读映射。 */
  formatsNonce?: number
  /** 每次规则保存成功就递增，用来刷新“来源是否已保存/密钥是否可用”的状态。 */
  rulesSavedNonce?: number
  /** 折叠态来源卡据此显示“已配置入站映射”。 */
  onFormatChange?: (active: boolean) => void
  /** 映射表单有未保存修改时上报，纳入工作台的关闭/重载二次确认。 */
  onFormatDirtyChange?: (dirty: boolean) => void
}
const languages: { key: SourceLanguage; label: string }[] = [
  { key: 'powershell', label: 'PowerShell' }, { key: 'matlab', label: 'MATLAB' }, { key: 'python', label: 'Python' }, { key: 'curl', label: 'curl' }
]
const row = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 } as const
export function SuperSourceEmit(props: Props): React.JSX.Element { return <Emitter key={props.id} {...props} /> }
function Emitter({ id, draft, formatsNonce, rulesSavedNonce, onFormatChange, onFormatDirtyChange }: Props): React.JSX.Element {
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
  const [showFormat, setShowFormat] = useState(false)
  const [raw, setRaw] = useState('')
  const initialDraft = useMemo(() => readFormatDraft(id), [id])
  const [typePath, setTypePath] = useState(() => initialDraft ? initialDraft.typePath : 'event.type')
  const [subjectPath, setSubjectPath] = useState(() => initialDraft ? initialDraft.subjectPath : 'event.id')
  const [idPath, setIdPath] = useState(() => initialDraft ? initialDraft.idPath : '')
  const [typeLiteral, setTypeLiteral] = useState(() => initialDraft ? initialDraft.typeLiteral : '')
  const [baseline, setBaseline] = useState({ typePath: 'event.type', subjectPath: 'event.id', idPath: '', typeLiteral: '' })
  // 有草稿时即使草稿恰好等于表单默认值，也不能在映射加载前被当成“没有草稿”清掉。
  const draftRestored = useRef(initialDraft !== null)
  const baselineReady = useRef(false)
  const [formatMsg, setFormatMsg] = useState('')
  const [hasMapping, setHasMapping] = useState(false)
  const [ingress, setIngress] = useState<SuperIngressStatus>()
  const [records, setRecords] = useState<SuperIngressRecord[]>([])
  const [saving, setSaving] = useState(false)
  const [clearArmed, setClearArmed] = useState(false)
  const formDirty = typePath !== baseline.typePath || subjectPath !== baseline.subjectPath || idPath !== baseline.idPath || typeLiteral !== baseline.typeLiteral
  const formDirtyRef = useRef(false)
  formDirtyRef.current = formDirty
  useEffect(() => { onFormatDirtyChange?.(formDirty) }, [formDirty, onFormatDirtyChange])
  useEffect(() => {
    if (formDirty) writeFormatDraft(id, { typePath, subjectPath, idPath, typeLiteral })
    else if (baselineReady.current) clearFormatDraft(id)
  }, [id, formDirty, typePath, subjectPath, idPath, typeLiteral])
  useEffect(() => {
    let active = true
    const load = () => { void island.superSourceKeyStatus(id).then((s) => { if (active) setState(s) }).catch(() => { if (active) setMsg('无法读取来源状态') }) }
    const changed = (e: Event) => { if ((e as CustomEvent).detail === id) { setRevealed(''); setConfirm(null); load() } }
    load(); window.addEventListener('super-source-key-changed', changed)
    return () => { active = false; window.removeEventListener('super-source-key-changed', changed) }
  }, [id, rulesSavedNonce])
  useEffect(() => {
    let active = true
    void island.superSourceFormatGet(id).then((r) => {
      if (!active) return
      if (!r.ok || !r.mapping) {
        setHasMapping(false); onFormatChange?.(false)
        if (r.ok) {
          setBaseline({ typePath: 'event.type', subjectPath: 'event.id', idPath: '', typeLiteral: '' })
          baselineReady.current = true
          draftRestored.current = false
        }
        return
      }
      setHasMapping(true)
      // 用户正在编辑但还没保存时，工作台保存规则触发的重读不能覆盖表单；编辑内容继续留着。
      // 有会话草稿时即使它恰好等于默认值，也不能被映射加载覆盖。
      if (!formDirtyRef.current && !draftRestored.current) {
        setTypePath(r.mapping.typePath || '')
        setTypeLiteral(r.mapping.typeLiteral || '')
        setSubjectPath(r.mapping.subjectPath || '')
        setIdPath(r.mapping.idPath || '')
      }
      // 基线始终对齐“已保存映射”，否则草稿恢复后会把未改的字段误判成 dirty。
      setBaseline({ typePath: r.mapping.typePath || '', subjectPath: r.mapping.subjectPath || '', idPath: r.mapping.idPath || '', typeLiteral: r.mapping.typeLiteral || '' })
      baselineReady.current = true
      draftRestored.current = false
      onFormatChange?.(true)
    }).catch(() => { /* 没有映射或主进程不可达时保持手填 */ })
    void island.superIngressStatus().then((s) => { if (active) setIngress(s) }).catch(() => { if (active) setIngress({ ok: false, running: false, error: '无法读取入站口状态' }) })
    void island.superIngressLog(id).then((list) => { if (active) setRecords(list) }).catch(() => { /* 记录只是辅助信息 */ })
    return () => { active = false }
  }, [id, formatsNonce, onFormatChange])
  useEffect(() => {
    if (!revealed) return
    const hide = () => setRevealed('')
    const timer = setTimeout(hide, 30_000)
    window.addEventListener('blur', hide)
    return () => { clearTimeout(timer); window.removeEventListener('blur', hide) }
  }, [revealed])
  useEffect(() => { setPlan(undefined); setConfirm(null) }, [draft])
  useEffect(() => {
    if (!clearArmed) return
    const timer = setTimeout(() => setClearArmed(false), 3200)
    return () => clearTimeout(timer)
  }, [clearArmed])
  const base = state?.endpoint ? new URL(state.endpoint).origin : 'http://127.0.0.1:3350'
  const invalid = eventInputError(type, subject)
  const snippet = invalid ? '' : sourceSnippet(lang, base, type, subject, revealed || undefined)
  const edit = (fn: (s: string) => void, s: string): void => { fn(s); setConfirm(null); setPlan(undefined); setMsg('') }
  const applyFormat = (): void => {
    const r = formatEventPayload(raw, { typePath, subjectPath, idPath, typeLiteral })
    if (!r.ok) { setFormatMsg(r.error); return }
    const invalidEvent = eventInputError(r.event.type, r.event.subject || undefined)
    if (invalidEvent) { setFormatMsg(`取到的值不合规：${invalidEvent}`); return }
    setType(r.event.type)
    setSubject(r.event.subject)
    setPlan(undefined)
    setConfirm(null)
    setMsg('')
    setFormatMsg(`已填入：type=${r.event.type}${r.event.subject ? ` · subject=${r.event.subject}` : ''}`)
  }
  const refreshIngress = async (): Promise<void> => {
    try {
      const [status, list] = await Promise.all([island.superIngressStatus(), island.superIngressLog(id)])
      setIngress(status); setRecords(list)
    } catch { setIngress({ ok: false, running: false, error: '无法读取入站口状态' }) }
  }
  const saveMapping = async (): Promise<void> => {
    const checked = normalizeEventFormatMapping({ typePath, subjectPath, idPath, typeLiteral })
    if (!checked.ok) { setFormatMsg(checked.error); return }
    if (checked.mapping.typeLiteral) {
      const literalError = eventInputError(checked.mapping.typeLiteral)
      if (literalError) { setFormatMsg(literalError); return }
    }
    if (checked.mapping.idPath && !raw.trim()) {
      setFormatMsg('设置事件 id 路径时请先粘贴一条样例，确认能取到每个事件唯一的 id')
      return
    }
    if (raw.trim()) {
      const sample = formatEventPayload(raw, checked.mapping)
      if (!sample.ok) { setFormatMsg(`样例校验未通过：${sample.error}`); return }
      const invalidEvent = eventInputError(sample.event.type, sample.event.subject || undefined)
      if (invalidEvent) { setFormatMsg(`样例事件不合规：${invalidEvent}`); return }
    }
    setSaving(true)
    try {
      const r = await island.superSourceFormatSet(id, checked.mapping)
      if (!r.ok) { setFormatMsg(r.error || '入站映射未保存'); return }
      setHasMapping(true)
      onFormatChange?.(true)
      setTypePath(checked.mapping.typePath || '')
      setTypeLiteral(checked.mapping.typeLiteral || '')
      setSubjectPath(checked.mapping.subjectPath || '')
      setIdPath(checked.mapping.idPath || '')
      setBaseline({ typePath: checked.mapping.typePath || '', subjectPath: checked.mapping.subjectPath || '', idPath: checked.mapping.idPath || '', typeLiteral: checked.mapping.typeLiteral || '' })
      baselineReady.current = true
      draftRestored.current = false
      setFormatMsg(`入站映射已保存：${checked.mapping.typeLiteral ? `固定 type=${checked.mapping.typeLiteral}` : `type=${checked.mapping.typePath}`}${checked.mapping.subjectPath ? ` · subject=${checked.mapping.subjectPath}` : ''}${checked.mapping.idPath ? ` · id=${checked.mapping.idPath}` : ''}${raw.trim() ? '（已用样例校验）' : ''}`)
      await refreshIngress()
    } catch { setFormatMsg('入站映射未保存；请稍后重试') } finally { setSaving(false) }
  }
  const clearMapping = async (): Promise<void> => {
    setSaving(true)
    try {
      const r = await island.superSourceFormatSet(id, null)
      if (!r.ok) { setFormatMsg(r.error || '无法清除入站映射'); return }
      setHasMapping(false)
      onFormatChange?.(false)
      setBaseline({ typePath, subjectPath, idPath, typeLiteral })
      baselineReady.current = true
      draftRestored.current = false
      setFormatMsg('已清除入站映射；此来源的入站报文需自带 type/subject。')
    } catch { setFormatMsg('无法清除入站映射') } finally { setSaving(false); setClearArmed(false) }
  }
  useEffect(() => {
    const onFocus = (): void => { void refreshIngress() }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
    // refreshIngress 只读稳定 setter；来源切换时重新挂监听即可。
  }, [id])
  const previewValues = async (nextType: string, nextSubject: string): Promise<void> => {
    setBusy(true); setConfirm(null)
    try {
      const r = await island.superEmitPreview(id, nextType, nextSubject, draft ?? undefined)
      setPlan(r.route); setMsg(r.ok ? '' : r.error || '预演不可用')
    } catch { setMsg('无法预演'); setPlan(undefined) } finally { setBusy(false) }
  }
  const preview = (): Promise<void> => previewValues(type, subject)
  const formatAndPreview = async (): Promise<void> => {
    const r = formatEventPayload(raw, { typePath, subjectPath, idPath, typeLiteral })
    if (!r.ok) { setFormatMsg(r.error); return }
    const invalidEvent = eventInputError(r.event.type, r.event.subject || undefined)
    if (invalidEvent) { setFormatMsg(`取到的值不合规：${invalidEvent}`); return }
    setType(r.event.type)
    setSubject(r.event.subject)
    setPlan(undefined)
    setConfirm(null)
    setFormatMsg(`已填入：type=${r.event.type}${r.event.subject ? ` · subject=${r.event.subject}` : ''}`)
    await previewValues(r.event.type, r.event.subject)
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
    <div style={row}><Send size={13} /><strong style={{ fontSize: FS.body }}>发射 / 入站与路由</strong>
      {state?.simulated && <span style={{ color: sem.warn }}>演示 / 审计 · 测试只模拟</span>}</div>
    <div style={row}>
      <Button sm onClick={() => setShowFormat((v) => !v)}>{showFormat ? '收起事件格式化' : '从原始事件格式化'}</Button>
      <span style={{ ...text.faint(), fontSize: FS.small }}>任意来源的 JSON → type / subject；不执行载荷</span>
    </div>
    {showFormat && (
      <div style={{ display: 'grid', gap: 6, padding: 9, borderRadius: R.md, background: fill(2) }}>
        <textarea
          aria-label="原始事件 JSON"
          rows={5}
          spellCheck={false}
          value={raw}
          onChange={(e) => { setRaw(e.target.value); setFormatMsg('') }}
          placeholder={'粘贴任意来源的事件 JSON，例如\n{\n  "event": { "type": "order.paid", "id": "#1287" }\n}'}
          style={{ ...text.mono(11), color: ink(1), background: fill(1), border: `0.5px solid ${semBg(ink(4), 0.16)}`, borderRadius: R.sm, padding: '7px 9px', resize: 'vertical', minHeight: 90, outline: 'none', width: '100%', boxSizing: 'border-box' }}
        />
        <div style={row}>
          <Input value={typePath} onChange={setTypePath} placeholder="type 路径，如 event.type" style={{ flex: 1, minWidth: 120 }} />
          <Input value={typeLiteral} onChange={setTypeLiteral} placeholder="或固定 type（优先）" style={{ flex: 1, minWidth: 120 }} />
          <Input value={subjectPath} onChange={setSubjectPath} placeholder="subject 路径（可选）" style={{ flex: 1, minWidth: 120 }} />
          <Input value={idPath} onChange={setIdPath} placeholder="事件 id 路径（可选，去重）" style={{ flex: 1, minWidth: 120 }} />
          <Button sm variant="tinted" onClick={applyFormat}>格式化填入</Button>
          <Button sm disabled={busy} onClick={() => void formatAndPreview()}>格式化并预演</Button>
        </div>
        <span style={{ ...text.faint(), fontSize: 8.5 }}>路径支持 <span style={text.mono(8.5)}>a.b[0].c</span>；只读载荷、不 eval。事件 id 用于中台去重，必须是每个事件唯一的字段（如 webhook delivery id）；用订单号/type 会把后续合法事件误判重复。预演/格式化按当前填写，外部 POST 按已保存映射；改动需点「保存为入站映射」。</span>
        <div style={{ display: 'grid', gap: 6, borderTop: `0.5px solid ${semBg(ink(4), 0.14)}`, paddingTop: 7 }}>
          <div style={row}>
            <Button sm variant="tinted" disabled={saving} onClick={() => void saveMapping()}>保存为入站映射</Button>
            {hasMapping && (clearArmed
              ? <Button sm variant="warn" disabled={saving} onClick={() => void clearMapping()}>确认清除</Button>
              : <Button sm variant="ghost" disabled={saving} onClick={() => setClearArmed(true)}>清除映射</Button>)}
            <span style={{ ...text.faint(), fontSize: FS.small }}>{hasMapping ? '本来源已配置入站映射：本机原始 JSON 会先按此映射归一化' : '保存后，本机脚本 / CI 可直接 POST 原始 JSON'}</span>
          </div>
          {!state
            ? <span style={{ ...text.faint(), fontSize: 8.5 }}>就绪检查：正在读取来源状态…</span>
            : <span style={{ fontSize: 8.5, color: state.ok && state.exists && ingress?.running ? sem.calm : sem.warn, minWidth: 0, overflowWrap: 'anywhere' }}>
              就绪检查：来源已保存/中台可用 {state.ok ? '✓' : '✗'} · API 密钥 {state.exists ? '✓' : '✗'} · 入站口 {ingress?.running ? '✓' : '✗'}
              {!state.ok && state.error ? `（${state.error}）` : ''}
              {state.ok && !state.exists ? '（先生成来源密钥，否则入站 POST 会 401）' : ''}
            </span>}
          {ingress?.running && ingress.base
            ? <>
              <div style={row}>
                <span style={{ ...text.faint(), fontSize: FS.small }}>入站地址</span>
                <span style={{ ...text.mono(10), color: ink(2), overflowWrap: 'anywhere' }}>{ingress.base}/ingest/{id}</span>
                <Button sm icon={Copy} onClick={() => { void island.clipWriteText(`${ingress.base}/ingest/${id}`); setFormatMsg('已复制入站地址；密钥仍从「显示实值片段」取得。') }}>复制</Button>
                <Button sm onClick={() => void refreshIngress()}>刷新</Button>
              </div>
              {ingress.discoveryFile && <span title={ingress.discoveryFile} style={{ ...text.mono(8), ...text.faint(), overflowWrap: 'anywhere' }}>发现文件：{ingress.discoveryFile}</span>}
              <pre style={{ ...text.mono(9.5), color: ink(2), background: fill(1), padding: 8, borderRadius: R.sm, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: 0 }}>{`curl.exe -sS -X POST "${ingress.base}/ingest/${id}" -H "Authorization: Bearer <来源密钥>" -H "Content-Type: application/json" --data-binary "@payload.json"`}</pre>
              <span style={{ ...text.faint(), fontSize: 8.5 }}>密钥用来源卡生成的 API 密钥；未保存映射时，报文需自带 <span style={text.mono(8.5)}>type</span> / <span style={text.mono(8.5)}>subject</span>。一个来源对应一条映射，同一系统多种载荷形状可建多个来源。本机入站只服务脚本 / CI（云端 webhook 需本机中继或上游适配器）；端口每次启动以本页地址为准。</span>
              <div style={{ display: 'grid', gap: 3 }}>
                <span style={{ ...text.faint(), fontSize: FS.small }}>本次运行最近入站{records.length ? ` · ${records.length}` : ''}</span>
                {records.length === 0
                  ? <span style={{ ...text.faint(), fontSize: 9 }}>还没有外部事件进来。</span>
                  : records.slice(0, 4).map((r) => <span key={`${r.at}-${r.type || r.error || ''}`} style={{ fontSize: 9, color: r.ok ? sem.calm : sem.warn, minWidth: 0, overflowWrap: 'anywhere' }}>
                    {new Date(r.at).toLocaleTimeString('zh-CN', { hour12: false })} · {r.mode === 'mapped' ? '映射' : r.mode === 'direct' ? '直收' : '拒绝'} · {r.ok ? `${r.type || ''}${r.subject ? ` (${r.subject})` : ''} · ${r.lines?.[0] || (r.simulated ? '已模拟' : '已转发')}` : r.error || '失败'}
                  </span>)}
              </div>
            </>
            : <div style={row}><span style={{ ...text.faint(), fontSize: 9, minWidth: 0, overflowWrap: 'anywhere' }}>{ingress === undefined ? '正在读取入站口…' : ingress.error || '入站口未启动'}</span><Button sm onClick={() => void refreshIngress()}>重试启动</Button></div>}
          {formatMsg && <span role="status" style={{ fontSize: FS.small, color: /已填入|已保存|已复制|已清除/.test(formatMsg) ? sem.calm : sem.warn, minWidth: 0, overflowWrap: 'anywhere' }}>{formatMsg}</span>}
        </div>
      </div>
    )}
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
    {(msg || state?.error) && <span role="status" style={{ ...text.faint(), ...(/无法|不可用|失败|未取得|请先|没有|不合规/.test(msg || state?.error || '') ? { color: sem.warn } : {}) }}>{msg || state?.error}</span>}
  </section>
}
