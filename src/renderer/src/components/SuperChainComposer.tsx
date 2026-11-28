// WP-16：五步共同编辑一个单链 JSON 增量。打开、预演、校验、续写都不派任务。
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { AutoloopAgentDef, AutoloopRuleDef, AutoloopRules, SuperSourceStatus, SuperVerifyConfig } from '../../../shared/protocol'
import { island } from '../bridge'
import { actionTicket, buildChain, canReconcile, chainActivationHint, chainReviewJson, confirmedChainAction, createChainDraft, draftChannel, eventExample, locateChainIssue, manualWhen, messageOf, nextCronPreview, prettyChain, readChainJson, saveReviewedChain, triggerOf, validEventType } from '../logic/chainComposer'
import type { ActionTarget, BuiltChain, ChainAction, ChainDoc, ChainDraft, ChainIssue, ChainSeed, ChainStep } from '../logic/chainComposer'
import { describeCron } from '../logic/cronDesc'
import { reviewGateSummary, type ReviewSummary } from '../logic/reviewGate'
import { Button, Card, Input, Switch } from '../ui/components'
import { accentText, fill, FS, hairline, ink, R, sem, SP, surface, text } from '../ui/tokens'

export type { ChainSeed } from '../logic/chainComposer'
export interface SuperChainComposerProps {
  base: AutoloopRules; seed?: ChainSeed; onClose: () => void; onSaved: (rules: AutoloopRules) => void
  provider?: string; demo?: boolean; recentCwds?: string[]; skills?: string[]
}
const drafts = draftChannel(island)
const titles = ['什么时候触发？', '谁来干？', '在哪干？', '干什么？', '之后呢？']
const stack: CSSProperties = { display: 'flex', flexDirection: 'column', gap: SP.sm, minWidth: 0 }
const row: CSSProperties = { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 }
const code: CSSProperties = { ...text.mono(), whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: 0, lineHeight: 1.55 }
const control: CSSProperties = { ...surface.inset(), color: ink(1), fontFamily: 'inherit', fontSize: FS.body, padding: '6px 9px', width: '100%', minWidth: 0, boxSizing: 'border-box' }
const all = (items: (string | undefined)[]) => [...new Set(items.filter((s): s is string => !!s))]
const freshId = (prefix: string, table: object) => { let id = prefix; for (let i = 2; Object.hasOwn(table, id); i++) id = `${prefix}-${i}`; return id }
const column: CSSProperties = { ...stack, width: '100%', maxWidth: 740, margin: '0 auto', boxSizing: 'border-box' }
const scrollBody: CSSProperties = { flex: '1 1 0', minHeight: 0, minWidth: 0, overflowY: 'auto', overscrollBehavior: 'contain', padding: `0 ${SP.md}px ${SP.md}px` }
const footer: CSSProperties = { flex: 'none', borderTop: `0.5px solid ${hairline()}`, padding: `${SP.sm}px ${SP.md}px` }
function Action({ id, ...props }: React.ComponentProps<typeof Button> & { id: string }) { return <span data-chain-action={id}><Button sm {...props} /></span> }
function Field({ id, title, error, children }: { id: string; title: string; error?: string; children: ReactNode }) {
  return <div data-chain-field={id} tabIndex={-1} aria-label={title} style={{ ...stack, gap: 4, padding: 3, borderRadius: R.sm, outline: error === id ? `2px solid ${sem.danger}` : undefined }}>
    <span style={text.dim()}>{title}</span>{children}</div>
}
function Select({ label, value, options, onChange }: { label: string; value: string; options: (string | [string, string])[]; onChange: (s: string) => void }) {
  const opts = options.map(v => typeof v === 'string' ? [v, v] : v)
  if (value && !opts.some(([k]) => k === value)) opts.unshift([value, value])
  return <select aria-label={label} value={value} onChange={e => onChange(e.target.value)} style={control}>{opts.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
}
function Area({ label, value, onChange, rows = 3 }: { label: string; value: string; onChange: (s: string) => void; rows?: number }) {
  return <textarea aria-label={label} spellCheck={false} rows={rows} value={value} onChange={e => onChange(e.target.value)} style={{ ...control, ...text.mono(), resize: 'vertical' }} />
}
/** 参数（含空格/引号）是一项一个输入框，不按空白拆 argv；中途空项也能保存草稿。 */
function Entries({ value, change, label, multiline = false }: { value: string[]; change: (v: string[]) => void; label: string; multiline?: boolean }) {
  const [limit, setLimit] = useState(8)
  return <div style={stack}>{value.slice(0, limit).map((s, i) => <div key={i} style={row}>
    <span style={text.dim()}>{i + 1}</span><div style={{ flex: '1 1 120px', minWidth: 0 }}>{multiline ? <Area label={`${label} ${i + 1}`} rows={2} value={s} onChange={v => change(value.map((x, n) => n === i ? v : x))} /> : <Input value={s} onChange={v => change(value.map((x, n) => n === i ? v : x))} />}</div>
    <Button sm title={`移除${label} ${i + 1}`} onClick={() => change(value.filter((_, n) => n !== i))}>移除</Button></div>)}
    <div style={row}>{value.length > limit && <Button sm onClick={() => setLimit(limit + 8)}>再看 8 项</Button>}<Button sm onClick={() => { setLimit(Math.max(limit, value.length + 1)); change([...value, '']) }}>添加{label}</Button></div></div>
}
function Lines({ lines }: { lines: string[] }) {
  const [limit, setLimit] = useState(8)
  return <div style={stack}><pre style={code}>{lines.slice(0, limit).join('\n')}</pre>{lines.length > limit && <div><Button sm onClick={() => setLimit(limit + 8)}>再看 8 行（余 {lines.length - limit}）</Button></div>}</div>
}
function CronHint({ expr, timezone }: { expr: string; timezone?: string }) {
  const next = useMemo(() => nextCronPreview(expr, Date.now(), timezone), [expr, timezone]); const desc = describeCron(expr)
  return <span style={text.dim()}>{desc.desc} · {next === null ? '暂无下次时间' : `预计下次 ${new Date(next).toLocaleString('zh-CN', { timeZone: timezone, hour12: false })}`}（{timezone || '本机时区'}，以中台为准）</span>
}
/** 只读路由预演，旧 IPC 晚返回不覆盖新输入；草稿绝不交给真发接口。 */
function RoutePreview({ source, type, rules, onReady }: { source: string; type: string; rules?: AutoloopRules; onReady?: (ok: boolean) => void }) {
  const [lines, setLines] = useState<string[]>([])
  useEffect(() => {
    let live = true; setLines([]); onReady?.(false)
    if (!source || !validEventType(type)) return
    const timer = setTimeout(() => {
      void island.superEmitPreview(source, type, undefined, rules).then(r => {
        if (!live) return
        setLines(r.ok && r.route ? r.route.lines : [r.error || '无法预演路由']); onReady?.(!!(r.ok && r.route && !r.route.unknownSource))
      }).catch(e => { if (live) setLines([messageOf(e)]) })
    }, 180)
    return () => { live = false; clearTimeout(timer) }
  }, [source, type, rules, onReady])
  return <div style={{ ...stack, ...text.dim() }}><strong>派发预演 · 不发送事件</strong>{!validEventType(type) ? '请输入具体事件类型（不是 * 或模式）' : lines.length ? <Lines lines={lines} /> : '正在核对来源与匹配规则…'}</div>
}

interface FormProps { doc: ChainDoc; base: AutoloopRules; step: ChainStep; issue?: ChainIssue | null; change: (d: ChainDoc) => void; recentCwds: string[]; skills: string[] }
function ChainForm({ doc, base, step, issue, change, recentCwds, skills }: FormProps) {
  const r = doc.rules[0], w = r.when || {}, trigger = triggerOf(w), v = doc.verify || { enabled: false, commands: [] }
  const src = Object.entries(doc.sources)[0], agent = Object.entries(doc.agents)[0]
  const sourceIds = Object.keys(base.sources || {}), agents = Object.keys(base.agents || {})
  const updateRule = (fields: Partial<AutoloopRuleDef>) => change({ ...doc, rules: [{ ...r, ...fields }] })
  const setAgent = (fields: Partial<AutoloopAgentDef>) => { if (agent) change({ ...doc, agents: { [agent[0]]: { ...agent[1], ...fields } } }) }
  const setVerify = (fields: Partial<SuperVerifyConfig>) => change({ ...doc, verify: { ...v, ...fields } })
  const field = (id: string, title: string, body: ReactNode) => <Field id={id} title={title} error={issue?.field}>{body}</Field>
  const [example, setExample] = useState<string | null>(null), [pickerMsg, setPickerMsg] = useState('')
  // 未确认的外部 JSON 不跨预演边界携带 prompt、命令、适配器或凭据；路由只需这几个键。
  const previewRules = useMemo((): AutoloopRules => ({ sources: Object.fromEntries(all([...Object.keys(base.sources), ...Object.keys(doc.sources)]).map(id => [id, {}])), agents: {},
    rules: [...base.rules, doc.rules[0]].filter(x => x && typeof x === 'object').map(x => ({ name: x.name || '（本条草稿）', to: x.to || '（待选）', cwd: x.cwd, when: { source: x.when?.source, types: x.when?.types } })) }), [base, doc])
  const pickerTicket = useRef(0), latestDoc = useRef(doc); latestDoc.current = doc
  useEffect(() => () => { pickerTicket.current++ }, [])
  const pick = async () => {
    const ticket = ++pickerTicket.current, before = r.cwd; setPickerMsg('')
    try {
      const res = await island.pickDirectory(before)
      if (ticket !== pickerTicket.current || latestDoc.current !== doc) return
      if (res.ok && res.path) updateRule({ cwd: res.path }); else if (!res.canceled) setPickerMsg(res.error || '未能选择目录')
    } catch (e) { if (ticket === pickerTicket.current) setPickerMsg(messageOf(e)) }
  }
  function selectAgent(id: string) {
    const to = id === '$new' ? freshId('new-agent', base.agents) : id
    // 空库没有可证明的接单方，不把「this-pc」占位符写进规则。
    change({ ...doc, agents: id === '$new' ? { [to]: { name: '新 Agent', use: 'claude', access: 'read', worker: '' } } : {}, rules: [{ ...r, to }] })
  }
  if (step === 1) return <>
    {!base.rules.length && trigger === 'manual' && <p style={{ ...text.body(), margin: 0 }}>第一次建链？先取个名字，保留「仅手动」。接下来选执行方、项目目录，写一句任务就能审查，不需要事件来源或密钥。</p>}
    {field('name', '规则名 · 保存后以此识别链路', <Input value={r.name || ''} onChange={name => updateRule({ name })} placeholder="如：早间仓库检查" />)}
    {field('when', '触发方式', <Select label="触发方式" value={trigger} options={[[ 'manual', '仅手动' ], [ 'cron', '定时 cron' ], [ 'event', '某来源的事件' ]]} onChange={kind => {
      setExample(null); const when = kind === 'manual' ? manualWhen() : kind === 'cron' ? { cron: '0 9 * * *' } : { source: src?.[0] || sourceIds[0] || '', types: [] }
      change({ ...doc, sources: kind === 'event' || (src && r.emits?.source === src[0]) ? doc.sources : {}, rules: [{ ...r, when }] })
    }} />)}
    {trigger === 'manual' ? <span style={text.dim()}>没有定时器，也不监听业务事件。保存后，只有你另行确认「试跑一轮」才会手动派发。</span> : trigger === 'cron' ? <>
      {field('when.cron', 'cron · 分 时 日 月 周', <Input value={w.cron || ''} onChange={cron => updateRule({ when: { ...w, cron } })} />)}<CronHint expr={w.cron || ''} timezone={base.timezone} />
    </> : <>
      {field('when.source', '事件来源', <Select label="选择来源或现场登记" value={src ? '$new' : w.source || ''} options={[[ '', '选择已有来源' ], ...sourceIds, [ '$new', '现场登记 HTTP 来源…' ]]} onChange={s => {
        const id = s === '$new' ? freshId('http-source', base.sources) : s
        change({ ...doc, sources: s === '$new' ? { [id]: { name: 'HTTP 来源' } } : {}, rules: [{ ...r, when: { ...w, source: id } }] })
      }} />)}
      {src && <>{field('source.id', '新来源编号', <Input value={src[0]} onChange={id => change({ ...doc, sources: { [id]: src[1] }, rules: [{ ...r, when: { ...w, source: id }, ...(r.emits?.source === src[0] && { emits: { ...r.emits, source: id } }) }] })} />)}
        {field('source.name', '来源展示名', <Input value={src[1].name || ''} onChange={name => change({ ...doc, sources: { [src[0]]: { ...src[1], name } } })} />)}
        {field('source.adapter', 'Webhook 适配器（普通 HTTP 来源留空）', <Input value={src[1].adapter || ''} onChange={adapter => change({ ...doc, sources: { [src[0]]: { ...src[1], adapter: adapter || undefined } } })} />)}
        <span style={text.dim()}>目前只登记在草稿里。链路保存后可单独确认生成来源密钥；请勿在 JSON 中粘贴密码。</span></>}
      {field('when.types', '事件类型 · 每行一个，可用 report.* 或 *', <Area label="触发事件类型" value={(w.types || []).join('\n')} onChange={s => { setExample(null); updateRule({ when: { ...w, types: s.split('\n') } }) }} />)}
      {field('sample', '试填一个具体事件，用草稿查看派给谁', <Input value={example ?? eventExample(w.types?.[0])} onChange={setExample} />)}
      <RoutePreview source={w.source || ''} type={example ?? eventExample(w.types?.[0])} rules={previewRules} />
    </>}
  </>
  if (step === 2) return <>
    {!agents.length && !agent && <div style={stack}><span style={text.body()}>还没有登记执行方。先登记一个 Agent，让这条规则知道由谁接单。登记只改草稿，不安装或启动程序。</span><div><Action id="register-agent" variant="tinted" onClick={() => selectAgent('$new')}>登记第一个 Agent</Action></div></div>}
    {field('to', '执行 Agent', <Select label="选择或现场登记 Agent" value={agent ? '$new' : r.to || ''} options={[[ '', '选择已有 Agent' ], ...agents, [ '$new', '现场登记 Agent…' ]]} onChange={selectAgent} />)}
    {agent ? <>
      {field('agent.id', '新 Agent 编号', <Input value={agent[0]} onChange={to => change({ ...doc, agents: { [to]: agent[1] }, rules: [{ ...r, to }] })} />)}
      {field('agent.name', '展示名', <Input value={agent[1].name || ''} onChange={name => setAgent({ name })} />)}
      {field('agent.worker', '接单程序 worker · 填实际编号', <><Input value={agent[1].worker || ''} placeholder="正在接单的 worker 编号" onChange={worker => setAgent({ worker })} /><span style={text.dim()}>在接单电脑的 agent-autoloop 配置里找 config.json → worker.name。只填编号，不要粘贴整份配置；暂时不知道可以先关向导保留草稿。</span></>)}
      {field('agent.use', '插件（任意 CLI 用 command）', <Input value={agent[1].use || ''} onChange={use => setAgent({ use })} />)}
      {field('agent.access', '访问权限', <Select label="访问权限" value={agent[1].access || ''} options={[[ '', '插件默认' ], 'read', 'edit', 'full']} onChange={access => setAgent({ access: access || undefined })} />)}
      {(agent[1].use === 'command' || agent[1].command !== undefined) && field('agent.command', '命令参数数组 · 第 1 项是程序；每行输入框是一项，空格不拆词', <Entries value={agent[1].command || []} label="参数" change={command => setAgent({ command })} />)}
    </> : r.to && Object.hasOwn(base.agents, r.to) && <pre style={code}>{prettyChain(base.agents[r.to])}</pre>}
  </>
  if (step === 3) return <>
    {field('cwd', '工作目录 cwd · 绝对路径或 ~/ 开头', <Input value={r.cwd || ''} placeholder="~/code/project" onChange={cwd => updateRule({ cwd })} />)}
    {field('recent', '已有项目 / 仓库目录', <Select label="已有工作目录" value="" options={[[ '', '从已有目录选择…' ], ...all([...recentCwds, ...base.rules.map(x => x.cwd)])]} onChange={cwd => { if (cwd) updateRule({ cwd }) }} />)}
    <div><Button sm onClick={() => void pick()}>浏览本机目录…</Button></div>{pickerMsg && <span role="alert">{pickerMsg}</span>}
    <span style={text.dim()}>目录必须存在于接单电脑上。「~/」是那台电脑的用户目录；检查某个仓库时，建议选它的项目目录。</span>
  </>
  if (step === 4) return <>
    {field('prompt', '任务描述 prompt', <><Area label="任务描述" value={r.prompt || ''} rows={4} onChange={prompt => updateRule({ prompt: prompt || undefined })} /><span style={text.dim()}>例如：只读检查这个仓库最近的改动，列出三件值得我关注的事。</span></>)}
    {field('skill', 'Skill 名称（可选）', <Input value={r.skill || ''} onChange={skill => updateRule({ skill: skill || undefined })} />)}
    <Select label="选已有 Skill" value="" options={[[ '', '从已用 Skill 选择…' ], ...all([...skills, ...base.rules.map(x => x.skill)])]} onChange={skill => { if (skill) updateRule({ skill }) }} />
    <span style={text.dim()}>Skill 在执行 Agent 的技能目录中查找；可以同时写 prompt。除 command 插件外，至少填写一项。</span>
  </>
  return <>
    <span style={text.body()}>这一步全部可选。第一次可以保留默认，直接审查；以后仍能调整汇报方式和验证命令。</span>
    {field('tell', '汇报口径', <Select label="汇报口径" value={r.tell || ''} options={[[ '', '上游默认（需要时）' ], [ 'needed', '需要时' ], [ 'always', '每轮汇报' ], [ 'never', '不发普通通知' ]]} onChange={tell => updateRule({ tell: tell || undefined })} />)}
    {field('channels', '通知通道 · 留空继承默认；每行一个编号', <><Area label="通知通道" rows={2} value={(r.channels || []).join('\n')} onChange={s => updateRule({ channels: s ? s.split('\n') : undefined })} /><Select label="添加已登记通道" value="" options={[[ '', '添加已登记通道…' ], ...Object.keys(base.channels || {})]} onChange={s => { if (s) updateRule({ channels: all([...(r.channels || []), s]) }) }} /></>)}
    {field('parallel', '按事项并行上限 · 留空为同组串行', <Input value={r.parallel === undefined ? '' : String(r.parallel)} type="number" onChange={s => updateRule({ parallel: s ? Number(s) : undefined })} />)}
    {field('resume', '复用同一事项的会话', <Switch on={!!r.resume} label="resume" onChange={resume => updateRule({ resume })} />)}
    {field('emits.source', '允许回执发出的来源', <Select label="允许发出的来源" value={r.emits?.source || ''} options={[[ '', '不允许发事件' ], ...all([...sourceIds, src?.[0]])]} onChange={source => updateRule({ emits: source ? { source, types: r.emits?.types || [] } : undefined })} />)}
    {r.emits && field('emits.types', '允许发出的类型 · 每行一个', <Area label="允许发出的类型" value={r.emits.types?.join('\n') || ''} onChange={s => updateRule({ emits: { source: r.emits!.source, types: s.split('\n') } })} />)}
    <span style={text.dim()}>later 是 Agent 回执中的复查安排，不是规则字段。需要稍后复查，可在任务描述里说明。</span>
    {field('verify.enabled', '岛侧验证门 · 不进 rules.json，保存不会执行命令', <Switch on={v.enabled} label="启用验证门" onChange={enabled => setVerify({ enabled })} />)}
    {field('verify.commands', '验证命令 · 每项独立执行；留空仅取 git 证据', <Entries multiline value={v.commands} label="验证命令" change={commands => setVerify({ commands })} />)}
    {field('verify.timeoutMs', '单条超时（毫秒，默认 120000）', <Input type="number" value={v.timeoutMs?.toString() || ''} onChange={s => setVerify({ timeoutMs: s ? Number(s) : undefined })} />)}
  </>
}

function SavedChain({ saved, provider, demo }: { saved: BuiltChain; provider: string; demo: boolean }) {
  const r = saved.rule, source = triggerOf(r.when) === 'event' ? r.when.source : undefined
  const [type, setType] = useState(eventExample(r.when.types?.[0])), [ready, setReady] = useState(false)
  const [status, setStatus] = useState<SuperSourceStatus | null>(null), [ticket, setTicket] = useState(''), [msg, setMsg] = useState(''), [busy, setBusy] = useState(false)
  const target = (kind: ChainAction): ActionTarget => ({ kind, rule: r.name, provider, source, type, demo })
  const armed = (['run', 'emit', 'key'] as const).find(kind => ticket === actionTicket(target(kind)))
  const lock = useRef(false)
  useEffect(() => {
    let live = true
    if (!demo && source && source !== 'schedule') void island.superSourceKeyStatus(source).then(v => { if (live) setStatus(v) }).catch(() => { if (live) setStatus(null) })
    return () => { live = false }
  }, [source, demo])
  const action = async (id: 'run' | 'emit' | 'key') => {
    if (lock.current) return
    if (id !== 'run' && (!source || source === 'schedule')) return
    if (id === 'emit' && (!ready || !validEventType(type) || (!demo && !status?.exists))) return
    if (id === 'key' && (demo || status?.exists)) return
    const t = target(id)
    if (armed !== id) { setTicket(actionTicket(t)); setMsg(''); return }
    setTicket(''); lock.current = true; setBusy(true)
    try {
      const res = await confirmedChainAction(island, t, ticket)
      if (res.status) setStatus(res.status)
      setMsg(res.message)
    } catch (e) { setMsg(messageOf(e)) } finally { lock.current = false; setBusy(false) }
  }
  return <Card style={stack}><strong style={text.title()}>{demo ? '隔离演示 · ' : ''}链路已保存</strong>
    <span>{r.name} → {r.to} · {r.cwd}</span><span style={text.dim()}>{demo ? '下方操作只模拟回执，不执行真实任务或生成密钥。' : chainActivationHint(r.when, false)}</span>
    <div style={row}><Action id="run" disabled={busy} variant={armed === 'run' ? 'warn' : 'tinted'} onClick={() => void action('run')}>{armed === 'run' ? '确认试跑这一轮' : '试跑一轮'}</Action></div>
    {source && source !== 'schedule' && <>
      <Field id="test.type" title={`已保存来源 ${source} · 测试事件类型`}><Input value={type} onChange={s => { setType(s); setTicket(''); setReady(false) }} /></Field>
      <RoutePreview source={source} type={type} onReady={setReady} />
      <span style={text.dim()}>{demo ? '演示模式不需要来源密钥。' : status?.exists ? `已存来源密钥 · 尾号 ${status.tail || '不显示'}` : status?.error || '需要已保存来源的 API 密钥；Webhook 验签密钥不能用于发送事件。'}</span>
      <div style={row}>{!demo && status?.ok && !status.exists && <Action id="key" disabled={busy} variant={armed === 'key' ? 'warn' : 'ghost'} onClick={() => void action('key')}>{armed === 'key' ? '确认生成并存入凭据库' : '生成来源密钥'}</Action>}
        <Action id="emit" disabled={busy || !ready || (!demo && !status?.exists)} variant={armed === 'emit' ? 'warn' : 'tinted'} onClick={() => void action('emit')}>{armed === 'emit' ? (demo ? '确认模拟发送' : '确认向中台发送') : '发测试事件'}</Action></div>
    </>}
    {armed && <div style={row}><span style={{ ...text.dim(), color: sem.warn }}>{armed === 'emit' ? `来源 ${source} 的 ${type} 可能触发多条匹配规则。` : armed === 'key' ? `仅为已保存的 ${source} 生成来源密钥。` : `即将试跑「${r.name}」。`}</span><Button sm onClick={() => setTicket('')}>取消</Button></div>}
    {msg && <pre role="status" style={code}>{msg}</pre>}
  </Card>
}

export function SuperChainComposer({ base, seed, onClose, onSaved, provider = 'autoloop', demo = false, recentCwds = [], skills = [] }: SuperChainComposerProps) {
  const initial = useRef({ base, seed }), alive = useRef(false), revision = useRef(0), actionLock = useRef(false), edited = useRef(false)
  const [draft, setDraft] = useState<ChainDraft | null>(null), current = useRef<ChainDraft | null>(null)
  const [replace, setReplace] = useState(false), [loadingError, setLoadingError] = useState(''), [attempt, retryLoad] = useState(0)
  const [persistence, setPersistence] = useState(''), [busy, setBusy] = useState(false), [msg, setMsg] = useState(''), [discard, setDiscard] = useState(false)
  const [issue, setIssue] = useState<ChainIssue | null>(null), [review, setReview] = useState<ChainReview | null>(null)
  const [saved, setSaved] = useState<BuiltChain | null>(null), [inspectBase, setInspectBase] = useState(false)
  const root = useRef<HTMLDivElement>(null), formScroll = useRef<HTMLDivElement>(null), jsonBox = useRef<HTMLTextAreaElement>(null)
  const returnToEdit = useRef(false)
  useEffect(() => {
    const previous = document.activeElement
    root.current?.focus({ preventScroll: true })
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true }) }
  }, [])
  function remember(d: ChainDraft) { current.current = d; setDraft(d) }
  function store(d: ChainDraft) {
    edited.current = true; const seq = ++revision.current; setPersistence('正在保存草稿…')
    const job = drafts.write(d)
    job.then(() => { if (alive.current && seq === revision.current) setPersistence('草稿已存入本机') }, e => { if (alive.current && seq === revision.current) setPersistence(`草稿未落盘：${messageOf(e)}`) })
    return job
  }
  useEffect(() => {
    let live = true; alive.current = true; setLoadingError('')
    void drafts.read().then(({ draft: previous, warning }) => {
      if (!live) return
      const start = initial.current, next = previous || createChainDraft(start.base, start.seed)
      remember(next); setReplace(!!previous && start.seed !== undefined); setPersistence(warning || (previous ? '已恢复上次草稿' : '尚未编辑'))
      if (warning) edited.current = true
      // 无 seed 的首次空状态不落盘。显式入口也先等 read 决定是否要保护旧稿。
      if (!previous && start.seed !== undefined && (start.seed.rule || start.seed.verify || start.seed.source || start.seed.json)) void store(next)
    }).catch(e => { if (live) setLoadingError(messageOf(e)) })
    return () => { live = false; alive.current = false }
  }, [attempt])
  const parsed = useMemo(() => { try { return { doc: readChainJson(draft?.json || '') } } catch (e) { return { error: messageOf(e) } } }, [draft?.json])
  function edit(next: ChainDraft) {
    if (actionLock.current) return
    remember(next); setReview(null); setMsg(''); setIssue(null); setInspectBase(false); setDiscard(false); void store(next)
  }
  function changeJson(json: string) { if (draft) edit({ ...draft, json }) }
  function go(step: ChainStep) {
    if (!draft) return
    if (!parsed.doc) { setIssue(locateChainIssue(parsed.error || '无法解析 JSON', null)); return }
    edit({ ...draft, step, mode: 'form' })
  }
  function problem(e: unknown) {
    const d = current.current; if (!d || !alive.current) return
    const err = messageOf(e), loc = locateChainIssue(err, parsed.doc || null, /^(?:rules\[0\]|agents\.|sources\.|verify\.)/.test(err) ? 0 : base.rules.length)
    const next = { ...d, step: loc.step || d.step, mode: loc.step && parsed.doc ? 'form' as const : 'json' as const }
    remember(next); void store(next); setIssue(loc); setMsg(''); setReview(null)
  }
  useEffect(() => {
    if (formScroll.current) formScroll.current.scrollTop = 0
    if (!review && returnToEdit.current) {
      returnToEdit.current = false
      root.current?.querySelector<HTMLButtonElement>('[data-chain-action="review"] button')?.focus({ preventScroll: true })
    }
    if (saved) root.current?.focus({ preventScroll: true })
  }, [draft?.step, draft?.mode, review, saved])
  useEffect(() => {
    if (!issue) return
    if (issue.step && issue.field && draft?.mode === 'form') {
      const group = root.current?.querySelector<HTMLElement>(`[data-chain-field="${CSS.escape(issue.field)}"]`)
      group?.scrollIntoView({ block: 'nearest' }); (group?.querySelector<HTMLElement>('input, textarea, select, button') || group)?.focus({ preventScroll: true })
    } else if (jsonBox.current) {
      const el = jsonBox.current; el.focus(); const pos = /\bposition (\d+)/i.exec(issue.message)
      const index = issue.line ? el.value.split('\n').slice(0, issue.line - 1).reduce((s, l) => s + l.length + 1, 0) : pos ? Number(pos[1]) : issue.field ? el.value.indexOf(JSON.stringify(issue.field)) : 0
      el.setSelectionRange(Math.max(index, 0), Math.max(index, 0) + 1)
    }
  }, [issue, draft?.mode])
  function cancelReview() {
    if (actionLock.current) return
    returnToEdit.current = true; setReview(null)
  }
  function gate() {
    if (!draft || !parsed.doc) throw new Error(parsed.error || '请先填写 JSON')
    const candidate = buildChain(base, parsed.doc, canReconcile(draft, parsed.doc)), json = chainReviewJson(parsed.doc, base), summary = reviewGateSummary(json, 'chain')
    if (!summary.ok) throw new Error(summary.error || '未通过公共审查闸')
    return { candidate, json, summary }
  }
  async function check() {
    if (actionLock.current) return
    actionLock.current = true; setBusy(true); setIssue(null); setMsg(''); setReview(null)
    try {
      const { candidate } = gate(), res = await island.superRulesValidate(prettyChain(candidate.rules))
      if (!res.ok) throw new Error(res.error || '校验失败')
      if (alive.current) setMsg(demo ? '隔离演示：结构校验通过（不代表已运行官方 CLI）。' : '官方 check 已通过；未保存、未发起任务。')
    } catch (e) { problem(e) } finally { actionLock.current = false; if (alive.current) setBusy(false) }
  }
  function beginReview() {
    try {
      const { candidate: { rule }, json, summary } = gate()
      setIssue(null); setMsg(''); setReview({ json, summary, rule, scope: chainActivationHint(rule.when, demo) }); setDiscard(false)
    } catch (e) { problem(e) }
  }
  async function save() {
    if (!draft || !review || actionLock.current) return
    actionLock.current = true; setBusy(true)
    try {
      const { result, state } = await drafts.transaction(async write => {
        const result = await saveReviewedChain(island, draft, review.json, async d => {
          if (alive.current) { remember(d); setPersistence('正在保存…') }
          await write(d)
        }, rules => { if (alive.current) onSaved(rules) })
        let state = '草稿已清除'
        try { await write(null) } catch (e) { state = `链路已保存，但旧草稿未清除：${messageOf(e)}` }
        return { result, state }
      })
      if (alive.current) { setReview(null); setIssue(null); setSaved(result); ++revision.current; setPersistence(state) }
    } catch (e) { problem(e) } finally { actionLock.current = false; if (alive.current) setBusy(false) }
  }
  async function close() {
    if (actionLock.current) return
    if (saved || replace || !edited.current || !current.current) { onClose(); return }
    actionLock.current = true; setBusy(true)
    try { await store(current.current); onClose() } catch { /* 保持向导打开，可修正内容或重试 */ }
    finally { actionLock.current = false; if (alive.current) setBusy(false) }
  }
  async function discardDraft() {
    if (!discard) { setDiscard(true); return }
    if (actionLock.current) return
    actionLock.current = true; setBusy(true)
    try { await drafts.write(null); onClose() } catch (e) { setPersistence(`草稿未能丢弃：${messageOf(e)}`) }
    finally { actionLock.current = false; if (alive.current) setBusy(false) }
  }
  const editing = !!draft && !replace && !saved && !review
  return <div data-chain-composer="" data-chain-step={draft?.step} ref={root} tabIndex={-1} role="dialog" aria-modal="true" aria-label="链路向导" onKeyDown={e => {
    e.stopPropagation()
    if (e.key === 'Escape') { e.preventDefault(); if (review) cancelReview(); else void close() }
    if (e.key === 'Tab') {
      const stops = [...e.currentTarget.querySelectorAll<HTMLElement>('button:enabled, input:enabled, select:enabled, textarea:enabled, summary, [tabindex="0"]')].filter(el => el.checkVisibility())
      const first = stops[0], last = stops.at(-1)
      if (!first) e.preventDefault()
      else if (e.shiftKey && (e.target === first || !stops.includes(e.target as HTMLElement))) { e.preventDefault(); last?.focus() }
      else if (!e.shiftKey && e.target === last) { e.preventDefault(); first.focus() }
    }
  }} style={{ position: 'absolute', inset: 0, zIndex: 72, display: 'flex', flexDirection: 'column', overflow: 'hidden', background: 'oklch(var(--panel-l) var(--surface-c) var(--ths))', color: ink(1), overflowWrap: 'anywhere' }}>
    <header style={{ flex: 'none', padding: SP.md }}><div style={{ ...column, gap: SP.xs }}>
      <div style={row}><strong style={text.title()}>链路向导</strong>{demo && <span style={{ ...text.dim(), color: accentText() }}>隔离演示</span>}<div style={{ flex: 1 }} /><Action id="close" disabled={busy} onClick={() => void close()}>关闭向导</Action></div>
      {persistence && <span role="status" style={text.dim()}>{persistence}</span>}
    </div></header>
    {review ? <ReviewPane {...review} busy={busy} confirm={() => void save()} cancel={cancelReview} /> : <>
      <div ref={formScroll} data-chain-scroll="" className="ai-scroll" style={scrollBody}><div style={column}>
      {!draft ? <Card>{loadingError || '正在读取本机草稿…'}{loadingError && <Button sm onClick={() => retryLoad(n => n + 1)}>重试读取</Button>}</Card> : replace ? <Card style={stack}>
        <strong>已有未完成链路 · 第 {draft.step} 步</strong><span style={text.dim()}>可继续旧稿，或用刚选的入口替换它。不会改动已保存的规则。</span><div style={row}>
          <Action id="resume" onClick={() => setReplace(false)}>继续上次草稿</Action><Action id="replace" variant="warn" onClick={() => { setReplace(false); edit(createChainDraft(base, initial.current.seed)) }}>替换草稿并新建</Action></div>
      </Card> : saved ? <SavedChain saved={saved} provider={provider} demo={demo} /> : <fieldset disabled={busy} style={{ ...stack, border: 0, padding: 0, margin: 0 }}>
          <nav aria-label="链路步骤" style={row}>{titles.map((t, i) => <span key={t} aria-current={draft.mode === 'form' && draft.step === i + 1 ? 'step' : undefined}><Button sm variant={draft.mode === 'form' && draft.step === i + 1 ? 'tinted' : 'ghost'} onClick={() => go((i + 1) as ChainStep)}>{i + 1} · {['触发', 'Agent', '目录', '任务', '后续'][i]}</Button></span>)}</nav>
          <Card style={stack}><div style={row}><strong style={text.subtitle()}>{draft.mode === 'form' ? `${draft.step} / 5　${titles[draft.step - 1]}` : '链路原始 JSON'}</strong><div style={{ flex: 1 }} />
            <Action id="json" onClick={() => draft.mode === 'form' ? edit({ ...draft, mode: 'json' }) : go(draft.step)}>{draft.mode === 'form' ? 'JSON 校对' : '返回向导'}</Action></div>
            {draft.mode === 'json' || !parsed.doc ? <>
              <span style={text.dim()}>粘一条裸规则，或含 sources、agents、rules:[一条] 的增量。验证门放顶层 verify；全量规则文件请在 Studio 编辑。修改或恢复不会授予执行许可。</span>
              <textarea data-chain-json="" aria-label="链路原始 JSON" ref={jsonBox} rows={12} value={draft.json} onChange={e => changeJson(e.target.value)} spellCheck={false} style={{ ...control, ...text.mono(), resize: 'vertical' }} />
              {parsed.error && draft.json && <span style={{ ...text.dim(), color: sem.warn }}>{parsed.error}</span>}
            </> : <ChainForm key={draft.step} doc={parsed.doc} base={base} step={draft.step} issue={issue} recentCwds={recentCwds} skills={skills} change={d => changeJson(prettyChain(d))} />}
          </Card>
          {issue && <Card style={stack}><strong style={{ color: sem.danger }}>未完成 · {issue.step ? `第 ${issue.step} 步 / ${issue.field}` : '请核对原文'}</strong><pre role="alert" style={code}>{issue.message}</pre>
            <div style={row}><Button sm onClick={() => { const next = { ...draft, mode: 'json' as const }; remember(next); void store(next); setIssue({ ...issue }) }}>打开 JSON 定位</Button>
            {!issue.step && <Button sm onClick={() => setInspectBase(!inspectBase)}>{inspectBase ? '收起' : '查看送检的 rules.json'}</Button>}</div>
            {inspectBase && parsed.doc && <pre style={code}>{prettyChain({ ...base, sources: { ...base.sources, ...parsed.doc.sources }, agents: { ...base.agents, ...parsed.doc.agents }, rules: [...base.rules, ...parsed.doc.rules] })}</pre>}</Card>}
          <div style={row}><Action id="discard" variant={discard ? 'danger' : 'ghost'} onClick={() => void discardDraft()}>{discard ? '确认丢弃草稿并返回' : '丢弃草稿…'}</Action>{discard && <Button sm onClick={() => setDiscard(false)}>保留</Button>}</div>
        </fieldset>}
      </div></div>
      {editing && draft && <footer style={footer}><div style={column}>
        <span role="status" style={text.dim()}>{issue ? (issue.step ? `暂不能保存：请核对第 ${issue.step} 步标出的字段。` : '暂不能保存：请查看正文中的错误与原始配置。') : msg || '可跳步，也可随时关闭续写。审查通过后才会写入规则。'}</span>
        <div style={row}>{draft.mode === 'form' && <Action id="previous" disabled={busy || draft.step === 1} onClick={() => go((draft.step - 1) as ChainStep)}>上一步</Action>}
          <Action id="check" disabled={busy} onClick={() => void check()}>只校验</Action><div style={{ flex: 1 }} />
          <Action id="review" disabled={busy} variant={draft.mode === 'json' || draft.step === 5 ? 'tinted' : 'ghost'} onClick={beginReview}>审查并保存…</Action>
          {draft.mode === 'form' && draft.step < 5 && <Action id="next" disabled={busy} variant="tinted" onClick={() => go((draft.step + 1) as ChainStep)}>下一步</Action>}
        </div>
      </div></footer>}
    </>}
  </div>
}

interface ChainReview { json: string; summary: ReviewSummary; rule: AutoloopRuleDef; scope: string }
const PAGE_SIZE = 5
function ReviewPane({ json, summary, rule, scope, busy, confirm, cancel }: ChainReview & { busy: boolean; confirm: () => void; cancel: () => void }) {
  const [page, setPage] = useState(0), [checkedPages, setCheckedPages] = useState(0)
  const bodyRef = useRef<HTMLDivElement>(null), heading = useRef<HTMLHeadingElement>(null), pageTitle = useRef<HTMLHeadingElement>(null)
  const progressRef = useRef<HTMLSpanElement>(null)
  const pages = Math.ceil(summary.lines.length / PAGE_SIZE), complete = pages > 0 && checkedPages === pages
  const start = page * PAGE_SIZE, items = summary.lines.slice(start, start + PAGE_SIZE)
  useEffect(() => { heading.current?.focus({ preventScroll: true }) }, [])
  // 末页按钮会卸载。把焦点交给状态文字而不是「确认保存」，避免连按回车写盘。
  useEffect(() => { if (complete) progressRef.current?.focus({ preventScroll: true }) }, [complete])
  useEffect(() => {
    if (page === 0) { if (bodyRef.current) bodyRef.current.scrollTop = 0 }
    else { pageTitle.current?.scrollIntoView({ block: 'start' }); pageTitle.current?.focus({ preventScroll: true }) }
  }, [page])
  function acknowledge() {
    if (page > checkedPages || busy) return
    setCheckedPages(Math.max(checkedPages, page + 1))
    if (page + 1 < pages) setPage(page + 1)
  }
  return <section data-chain-review="" aria-label="保存前审查" style={{ display: 'flex', flex: '1 1 0', flexDirection: 'column', minHeight: 0, minWidth: 0 }}>
    <div ref={bodyRef} data-chain-scroll="" className="ai-scroll" style={scrollBody}><div style={column}>
      <Card style={stack}>
        <h2 ref={heading} tabIndex={-1} style={{ ...text.title(), margin: 0 }}>保存前审查 · 第 2 步确认</h2>
        <strong style={text.subtitle()}>{rule.name}</strong>
        <div style={text.body()}>{scope}</div><span style={text.dim()}>执行方：{rule.to}　·　工作目录：{rule.cwd}</span>
        {summary.hasCommands && <strong style={{ ...text.body(), color: sem.warn }}>包含可能以你的身份执行的命令。请核对程序、参数和验证命令，包括当前停用的项。</strong>}
      </Card>
      <div style={stack}>
        <h3 ref={pageTitle} tabIndex={-1} style={{ ...text.subtitle(), margin: 0 }}>核对配置 · 第 {page + 1} / {pages} 页</h3>
        <ol data-chain-review-list="" start={start + 1} aria-label="本页配置" style={{ ...stack, ...surface.group(), margin: 0, padding: `${SP.sm}px ${SP.md}px ${SP.sm}px 36px` }}>
          {items.map((line, i) => <li key={start + i} style={{ minWidth: 0, padding: `${SP.xs}px 0`, borderTop: i ? `0.5px solid ${hairline()}` : undefined }}><code style={code}>{line}</code></li>)}
        </ol>
        <div style={row}>{page > 0 && <Button sm disabled={busy} onClick={() => setPage(page - 1)}>上一页</Button>}
          {(page + 1 < pages || !complete) && <Action id="ack-page" variant="tinted" disabled={busy} onClick={acknowledge}>{page + 1 < pages ? (page < checkedPages ? '下一页' : '已核对本页，下一页') : '已核对最后一页'}</Action>}
        </div>
        <details data-chain-review-json="" style={{ ...surface.section(), padding: SP.sm }}><summary style={{ ...text.dim(), cursor: 'pointer' }}>查看完整执行配置（JSON 原文）</summary><pre style={{ ...code, marginTop: SP.sm }}>{json}</pre></details>
      </div>
    </div></div>
    <footer style={footer}><div style={column}>
      <span ref={progressRef} tabIndex={-1} role="status" style={text.dim()}>{busy ? '正在保存规则…' : complete ? `已核对全部 ${summary.lines.length} 项；保存不等于试跑。` : `已核对 ${Math.min(checkedPages * PAGE_SIZE, summary.lines.length)} / ${summary.lines.length} 项。请逐页核对后再保存。`}</span>
      <div style={{ ...row, justifyContent: 'space-between' }}><Action id="cancel" disabled={busy} onClick={cancel}>返回编辑</Action><Action id="save" variant="tinted" disabled={busy || !complete} onClick={() => { if (complete && !busy) confirm() }}>确认保存链路</Action></div>
    </div></footer>
  </section>
}
