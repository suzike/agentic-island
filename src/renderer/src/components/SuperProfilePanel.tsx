// WP-11.6。这里只编辑/审查草稿；唯一的文件写入是用户主动选择的 JSON 导出。
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AutoloopRules } from '../../../shared/protocol'
import { island } from '../bridge'
import { PROFILE_MAX_BYTES, armProfileReview, confirmedProfile, exportSuperProfile, markProfileLine, portableProfileSide,
  previewProfileReview, withinProfileSize, type ProfileReviewSession, type ProfileSide } from '../logic/reviewGate'
import { Button, Card } from '../ui/components'
import { Ico } from '../ui/icons'
import { accent, ink, sem, SP, surface, text } from '../ui/tokens'

interface Props { rules: AutoloopRules; side: ProfileSide; onApply: (rules: AutoloopRules, side?: ProfileSide) => void }
const stack: React.CSSProperties = { display: 'grid', gap: SP.sm, minWidth: 0 }
const row: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: SP.sm }
const PAGE = 8
const tooLarge = 'JSON 超过 512 KiB，未导入；请先拆分文件。'
type Notice = { text: string; error?: boolean }

export function SuperProfilePanel({ rules, side, onApply }: Props): React.JSX.Element {
  const rulesText = useMemo(() => JSON.stringify(rules, null, 2), [rules])
  const sideText = useMemo(() => JSON.stringify(portableProfileSide(side)), [side])
  const basis = useMemo(() => ({}), [rulesText, sideText])
  const [edited, setEdited] = useState<string | null>(null)
  const source = edited ?? rulesText
  const [session, setSession] = useState<ProfileReviewSession | null>(null)
  const [page, setPage] = useState(0)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [reading, setReading] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const generation = useRef(0)
  const visible = session?.basis === basis && session.source === source ? session : null
  const review = visible?.draft.review
  const lines = review?.lines || []
  const pages = Math.ceil(lines.length / PAGE)

  // 父层修改/卸载立即作废异步读文件与已武装的确认。无本地编辑时 textarea 直接跟随表单。
  useLayoutEffect(() => {
    setSession(null); setPage(0); setReading(false); setNotice(null)
    return () => { generation.current++ }
  }, [basis])
  useEffect(() => {
    // 新输入通过事件/文件显式进入；本地编辑保留到提交或“还原”，不因外部重渲染丢失。
    if (edited !== null && edited === rulesText) setEdited(null)
  }, [edited, rulesText])

  function invalidate(): number {
    setSession(null); setPage(0); setNotice(null); setReading(false)
    return ++generation.current
  }
  function edit(value: string): void {
    invalidate()
    if (!withinProfileSize(value)) { setNotice({ text: tooLarge, error: true }); return }
    setEdited(value)
  }
  async function openFile(file?: File): Promise<void> {
    const id = invalidate()
    if (!file) return
    if (file.size > PROFILE_MAX_BYTES) { setNotice({ text: tooLarge, error: true }); return }
    setReading(true)
    try {
      const value = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      if (generation.current !== id) return
      edit(value)
    } catch {
      if (generation.current === id) { setReading(false); setNotice({ text: '未能按 UTF-8 读取 JSON 文件。原草稿未改动。', error: true }) }
    }
  }
  async function saveFile(): Promise<void> {
    const id = invalidate()
    const out = exportSuperProfile(rules, side)
    if (!out.ok) { setNotice({ text: out.error, error: true }); return }
    try {
      const res = await island.saveText(out.json, 'Agentic-Island-Profile', 'json')
      if (generation.current === id) setNotice(res.ok ? { text: '已导出 Studio 草稿的 Profile JSON 文件。' }
        : { text: res.error ? '写入失败，请检查保存位置与权限。' : '已取消导出。', error: !!res.error })
    } catch { if (generation.current === id) setNotice({ text: '导出失败，未收到文件保存确认。', error: true }) }
  }
  function preview(): void {
    invalidate()
    const result = previewProfileReview(source, basis)
    if (result.ok) setSession(result.session)
    else setNotice({ text: result.error, error: true })
  }
  function apply(): void {
    if (!visible) return
    const draft = confirmedProfile(visible, source, basis)
    if (!draft) return
    invalidate()
    onApply(draft.rules, draft.side)
    setEdited(null)
    setNotice({ text: '已交给 Studio 草稿。尚未保存或运行，请在 Studio 中校验并保存。' })
  }

  return <div style={stack}>
    <Card style={stack}>
      <strong style={text.subtitle()}>JSON 校对</strong>
      <div style={text.dim()}>编辑或粘贴完整 rules.json，也可打开 Profile 文件。裸规则不改变岛侧设置；交给草稿前须逐项核对。</div>
      <textarea aria-label="规则或 Profile JSON" spellCheck={false} value={source} onChange={e => edit(e.currentTarget.value)} rows={12}
        style={{ ...surface.inset(), ...text.mono(), minWidth: 0, width: '100%', boxSizing: 'border-box', padding: SP.sm, color: ink(1), lineHeight: 1.5, resize: 'vertical' }} />
      <input ref={fileInput} hidden type="file" aria-label="选择 JSON 文件" accept=".json,application/json" onChange={e => {
        const file = e.currentTarget.files?.[0]; e.currentTarget.value = ''; void openFile(file)
      }} />
      <div style={row}>
        <Button sm variant="tinted" icon={Ico.accept} onClick={preview} disabled={reading}>预览审查清单</Button>
        <Button sm icon={Ico.attach} onClick={() => { invalidate(); fileInput.current?.click() }}>{reading ? '读取中…' : '打开 JSON 文件'}</Button>
        <Button sm icon={Ico.refresh} onClick={() => { invalidate(); setEdited(null) }} disabled={edited === null && !visible && !reading}>还原为表单草稿</Button>
      </div>
    </Card>
    {visible && review && <Card style={stack}>
      <strong style={text.subtitle()}>{visible.draft.kind === 'profile' ? 'Profile' : '裸 rules.json'} · 审查预览</strong>
      <div style={text.dim()}>{review.counts.rules} 条规则 · {review.counts.agents} 个 Agent · {review.counts.sources} 个来源 · {review.counts.channels} 个通道 · {review.counts.elsewhere} 个别处任务。导入将替换整份规则草稿，不是追加。</div>
      {visible.draft.kind === 'profile' && <div style={text.dim()}>岛侧仅携带下列设置，所有导入规则的信任降为 L1（suggest），不导入本机冻结或熔断记录。</div>}
      {review.hasCommands && <div style={{ ...text.dim(), color: sem.warn }}>包含启动程序或命令。生效后可能以用户身份执行；停用的验证门也须核对全部命令。</div>}
      <div style={text.dim()}>已核对 {visible.checked.size} / {lines.length} 项 · 第 {page + 1} / {pages} 页</div>
      {lines.slice(page * PAGE, (page + 1) * PAGE).map((line, offset) => {
        const i = page * PAGE + offset
        return <label key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: SP.sm, ...text.body() }}>
          <input type="checkbox" checked={visible.checked.has(i)} style={{ accentColor: accent(), flex: 'none' }}
            onChange={e => setSession(markProfileLine(visible, i, e.currentTarget.checked))} />
          <span style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', minWidth: 0 }}>{i + 1}. {line}</span>
        </label>
      })}
      {pages > 1 && <div style={row}>
        <Button sm onClick={() => setPage(page - 1)} disabled={page === 0}>上一页</Button>
        <Button sm onClick={() => setPage(page + 1)} disabled={page + 1 === pages}>下一页</Button>
      </div>}
      <div style={row}>
        {!visible.armed ? <Button sm variant="tinted" disabled={visible.checked.size !== lines.length} onClick={() => setSession(armProfileReview(visible))}>已逐项审查，准备应用</Button>
          : <Button sm variant="warn" icon={Ico.approval} onClick={apply}>确认替换 Studio 草稿</Button>}
        <Button sm onClick={() => invalidate()}>取消审查</Button>
      </div>
    </Card>}
    <Card style={stack}>
      <strong style={text.subtitle()}>导出 Profile</strong>
      <div style={text.dim()}>包含 Studio 当前规则草稿、验证门、预算、信任和规则设置。非敏感的 rules 自定义字段原样保留，是否受中台支持以官方 check 为准。不会打包岛的连接凭据、来源密钥、运行态或裁决日志。</div>
      <div style={text.dim()}>疑似凭据会阻止导出。分享前仍请人工检查命令、提示词、路径和自定义字段；无法识别任意自由文本里的所有秘密。</div>
      <div style={row}><Button sm icon={Ico.send} disabled={reading || source !== rulesText} onClick={() => void saveFile()}>导出表单草稿为 JSON</Button>
        {source !== rulesText && <span style={text.dim()}>编辑区尚未交给表单，请先审查或还原。</span>}</div>
    </Card>
    {notice && <div role={notice.error ? 'alert' : 'status'} style={{ ...text.dim(), color: notice.error ? sem.danger : ink(2), overflowWrap: 'anywhere' }}>{notice.text}</div>}
  </div>
}
