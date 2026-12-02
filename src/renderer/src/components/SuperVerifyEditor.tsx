// 岛侧配置单独编辑，不给 rules.json 增加 commands 等非协议字段。
import { useEffect, useMemo, useRef, useState } from 'react'
import type { SuperVerifyConfig, UserVerifyPreset } from '../../../shared/protocol'
import { island } from '../bridge'
import { packPresets, useDomainPacks } from '../logic/domainPacks'
import { Button, Input, Switch } from '../ui/components'
import { fill, FS, ink, R, sem, surface, text } from '../ui/tokens'

// WP-11 预设管理器：用户预设惰性拉取 + 模块级缓存（同 domainPacks 哲学：外部数据永不抛错、失败返回空数组）。
let userPresetCache: UserVerifyPreset[] | null = null
const fetchUserPresets = (): Promise<UserVerifyPreset[]> =>
  island.superUserPresets()
    .then((r) => {
      const list = r?.ok && Array.isArray(r.presets) ? r.presets : []
      userPresetCache = list
      return list
    })
    .catch(() => userPresetCache ?? [])

function useUserPresets(): { presets: UserVerifyPreset[]; ready: boolean; reload: () => void } {
  const [presets, setPresets] = useState<UserVerifyPreset[]>(() => userPresetCache ?? [])
  const [ready, setReady] = useState(userPresetCache !== null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (userPresetCache) return
    let active = true
    fetchUserPresets().then((p) => { if (active) { setPresets(p); setReady(true) } })
    return () => { active = false }
  }, [tick])
  // 增删后调：清缓存重拉（store 的权威在主进程）
  const reload = (): void => {
    userPresetCache = null
    setTick((t) => t + 1)
  }
  return { presets, ready, reload }
}

const parseReadback = (text: string): { command: string; expect: string }[] => {
  const out: { command: string; expect: string }[] = []
  for (const line of text.split('\n')) {
    const idx = line.indexOf('|||')
    if (idx < 0) continue
    const command = line.slice(0, idx).trim()
    const expect = line.slice(idx + 3).trim()
    if (command && expect) out.push({ command, expect })
  }
  return out
}

export function SuperVerifyEditor({ verify, onVerify }: { verify?: SuperVerifyConfig; onVerify: (cfg: SuperVerifyConfig) => void }): React.JSX.Element {
  const { packs, ready } = useDomainPacks()
  const presets = useMemo(() => packPresets(packs), [packs])
  const { presets: mine, reload } = useUserPresets()
  // 「存为我的预设」两步 armed：第一次点只展开命名行，再点（或点行内确认钮）才真正保存
  const [saveArmed, setSaveArmed] = useState(false)
  const [presetName, setPresetName] = useState('')
  const [manageOpen, setManageOpen] = useState(false)
  const [delArmed, setDelArmed] = useState<string | null>(null)
  // toast 式行内提示（4s 自动消退）
  const [hint, setHint] = useState<{ text: string; ok: boolean } | null>(null)
  const hintTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const flash = (msg: string, ok = true): void => {
    if (hintTimer.current) clearTimeout(hintTimer.current)
    setHint({ text: msg, ok })
    hintTimer.current = setTimeout(() => setHint(null), 4000)
  }
  useEffect(() => () => { if (hintTimer.current) clearTimeout(hintTimer.current) }, [])
  const v = verify ?? { enabled: false, commands: [] }
  const patch = (edits: Partial<SuperVerifyConfig>) => onVerify({ ...v, ...edits })
  const keyOf = (p: { packId: string; id: string }): string => `${p.packId}:${p.id}`
  // 预设默认名：当前首条命令前 20 字（Electron 无 prompt，命名走行内 Input）
  const defaultName = (): string => (v.commands.find((c) => c.trim()) || '').trim().slice(0, 20)
  const doSave = (): void => {
    const commands = v.commands.map((c) => c.trim()).filter(Boolean)
    const name = presetName.trim() || defaultName()
    if (!commands.length) { flash('当前没有验证命令可保存', false); return }
    if (!name) { flash('请先给预设起个名字', false); return }
    island.superUserPresetAdd(name, commands)
      .then((r) => {
        if (r?.ok && r.preset) {
          setSaveArmed(false)
          setPresetName('')
          reload()
          flash(`已存为我的预设「${r.preset.label}」`)
        } else flash(r?.error || '保存失败', false)
      })
      .catch(() => flash('保存失败', false))
  }
  const doRemove = (p: UserVerifyPreset): void => {
    if (delArmed !== p.id) { setDelArmed(p.id); return }
    island.superUserPresetRemove(p.id)
      .then((r) => {
        setDelArmed(null)
        if (r?.ok) { reload(); flash(`已删除「${p.label}」`) } else flash(r?.error || '删除失败', false)
      })
      .catch(() => { setDelArmed(null); flash('删除失败', false) })
  }
  const onSelect = (value: string): void => {
    if (value === '__save') {
      if (!saveArmed) {
        if (!v.commands.some((c) => c.trim())) { flash('当前没有验证命令可保存', false); return }
        setPresetName(defaultName())
        setSaveArmed(true)
        flash('已展开命名行：填写名称后再点一次「确认保存」')
      } else doSave()
      return
    }
    if (value.startsWith('mine:')) {
      const p = mine.find((x) => x.id === value.slice(5))
      if (p) patch({ commands: [...p.commands] }) // 预设只预填：覆盖 commands，不改变启用状态
      return
    }
    const preset = presets.find((p) => keyOf(p) === value)
    if (preset) patch({ commands: [...preset.commands] })
  }
  return <section style={{ display: 'grid', gap: 8, padding: 10, borderRadius: R.md, background: fill(1) }}>
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <strong style={{ ...text.subtitle(), flex: 1 }}>验证门</strong>
      <Switch on={v.enabled} onChange={enabled => patch({ enabled })} label="启用本机验证命令" />
    </div>
    <div style={text.dim()}>仅在本机授权的 Git 目录执行。命令全部退出 0 才算通过；留空只记录 Git 证据。</div>
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      <label style={{ ...text.dim(), display: 'grid', flex: '1 1 180px', minWidth: 0 }}>预设（领域包 + 我的，按项目调整）
        <select value="" style={{ ...surface.inset(), font: 'inherit', padding: 6, color: ink(1), minWidth: 0 }} onChange={e => onSelect(e.target.value)}>
          <option value="">{saveArmed ? '确认保存（再点一次）' : '选择预填，不改变启用状态'}</option>
          <optgroup label="领域包预设">
            {presets.length
              ? presets.map(p => <option key={keyOf(p)} value={keyOf(p)}>{p.packLabel} · {p.label}</option>)
              : <option value="__empty-packs" disabled>{ready ? '领域包未提供预设' : '领域包加载中…'}</option>}
          </optgroup>
          <optgroup label="我的预设">
            {mine.length
              ? mine.map(p => <option key={p.id} value={`mine:${p.id}`}>{p.label}（{p.commands.length} 条）</option>)
              : <option value="__empty-mine" disabled>{ready ? '还没有我的预设，可在下方保存' : '加载中…'}</option>}
          </optgroup>
          <option value="__save">{saveArmed ? '确认保存' : '把当前命令存为我的预设…'}</option>
        </select>
      </label>
      <label style={{ ...text.dim(), flex: '0 1 125px' }}>单条超时（毫秒）
        <Input value={v.timeoutMs?.toString() || ''} onChange={s => { const n = Number(s); if (!s || (Number.isSafeInteger(n) && n > 0 && n <= 2147483647)) patch({ timeoutMs: s ? n : undefined }) }} placeholder="120000" />
      </label>
    </div>
    {saveArmed && <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
      <Input value={presetName} onChange={setPresetName} placeholder={`预设名称（默认「${defaultName() || '空'}」）`}
        onKeyDown={e => { if (e.key === 'Enter') doSave() }} autoFocus style={{ flex: '1 1 180px', minWidth: 0 }} />
      <Button variant="tinted" sm onClick={doSave}>确认保存</Button>
      <Button sm onClick={() => { setSaveArmed(false); setPresetName('') }}>取消</Button>
    </div>}
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <button onClick={() => setManageOpen(o => !o)} style={{
        background: fill(2), color: ink(2), border: 'none', cursor: 'pointer', font: 'inherit',
        fontSize: FS.small, padding: '3px 10px', borderRadius: R.md,
      }}>{manageOpen ? '收起我的预设管理' : `我的预设管理（${mine.length}）`}</button>
      {hint && <span style={{ ...text.dim(), color: hint.ok ? sem.calm : sem.warn }}>{hint.text}</span>}
    </div>
    {manageOpen && <div style={{ display: 'grid', gap: 4 }}>
      {!mine.length && <div style={text.dim()}>还没有我的预设：在上方下拉选「把当前命令存为我的预设…」</div>}
      {mine.map(p => <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 8, background: fill(2), borderRadius: R.md, padding: '4px 8px' }}>
        <span title={p.commands.join('\n')} style={{
          ...text.body(), flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        }}>{p.label}</span>
        <span style={text.dim()}>{p.commands.length} 条</span>
        <Button variant={delArmed === p.id ? 'danger' : 'ghost'} sm onClick={() => doRemove(p)}>{delArmed === p.id ? '确认删除' : '删除'}</Button>
      </div>)}
    </div>}
    <textarea aria-label="本机验证命令，每行一条" rows={3} spellCheck={false} value={v.commands.join('\n')}
      onChange={e => patch({ commands: e.target.value ? e.target.value.split('\n') : [] })} placeholder="每行一条 PowerShell 命令；保存后生效"
      style={{ ...surface.inset(), ...text.mono(FS.small), color: ink(1), boxSizing: 'border-box', width: '100%', minHeight: 62, padding: '6px 9px', resize: 'vertical' }} />
    <span style={{ ...text.overline(), color: ink(3), marginTop: 2 }}>产物检查（相对 cwd，每行一个；存在且非空才算通过）</span>
    <textarea aria-label="产物检查，每行一个相对路径" rows={2} spellCheck={false} value={(v.artifacts || []).join('\n')}
      onChange={e => patch({ artifacts: e.target.value ? e.target.value.split('\n') : [] })}
      placeholder="例如 results/report.html（留空 = 不做产物检查）"
      style={{ ...surface.inset(), ...text.mono(FS.small), color: ink(1), boxSizing: 'border-box', width: '100%', minHeight: 44, padding: '6px 9px', resize: 'vertical' }} />
    <span style={{ ...text.overline(), color: ink(3), marginTop: 2 }}>JSON 产物（相对 cwd，每行一个；必须可解析）</span>
    <textarea aria-label="JSON 产物，每行一个相对路径" rows={2} spellCheck={false} value={(v.jsonArtifacts || []).join('\n')}
      onChange={e => patch({ jsonArtifacts: e.target.value ? e.target.value.split('\n') : [] })}
      placeholder="例如 results/report.json（留空 = 不校验 JSON）"
      style={{ ...surface.inset(), ...text.mono(FS.small), color: ink(1), boxSizing: 'border-box', width: '100%', minHeight: 44, padding: '6px 9px', resize: 'vertical' }} />
    <span style={{ ...text.overline(), color: ink(3), marginTop: 2 }}>外部读回（每行：命令 ||| 期望包含的文本）</span>
    <textarea aria-label="外部读回检查，每行命令与期望" rows={2} spellCheck={false}
      value={(v.readback || []).map(r => `${r.command} ||| ${r.expect}`).join('\n')}
      onChange={e => patch({ readback: parseReadback(e.target.value) })}
      placeholder="例如 Get-Content status.txt ||| 已完成（留空 = 不做读回）"
      style={{ ...surface.inset(), ...text.mono(FS.small), color: ink(1), boxSizing: 'border-box', width: '100%', minHeight: 44, padding: '6px 9px', resize: 'vertical' }} />
  </section>
}
