// 别处任务管理（WP-11.2）：elsewhere[] 增删改——托管在别处（Codex Cloud / 外部应用定时）的任务，
// 中台不启动它们、只列出与回问。studio 新 nav「别处任务」。

import { useState } from 'react'
import { Plus, X } from 'lucide-react'
import type { AutoloopElsewhereDef } from '../../../shared/protocol'
import { Button, Input } from '../ui/components'
import { fill, FS, ink, R, surface, text } from '../ui/tokens'

interface Props {
  items: AutoloopElsewhereDef[]
  onPatchAll: (items: AutoloopElsewhereDef[]) => void
}

export function SuperElsewhere({ items, onPatchAll }: Props): React.JSX.Element {
  const [openIdx, setOpenIdx] = useState<number | null>(null)
  const patch = (i: number, next: AutoloopElsewhereDef): void => onPatchAll(items.map((x, j) => (j === i ? next : x)))
  const add = (): void => {
    onPatchAll([...items, { name: `任务 ${items.length + 1}`, source: '', to: 'claude', cron: '0 9 * * *', where: 'Codex Cloud' }])
    setOpenIdx(items.length)
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {items.length === 0 && <div style={{ ...text.faint(), fontSize: 10, padding: '10px 2px' }}>还没有别处任务——点右上「新增别处任务」开始。</div>}
      {items.map((t, i) => (
        <div key={i} style={{ ...surface.card(), padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
            <button type="button" onClick={() => setOpenIdx(openIdx === i ? null : i)} style={{ border: 0, background: 'transparent', color: ink(2), cursor: 'pointer', padding: 2, fontSize: 10 }}>{openIdx === i ? '▾' : '▸'}</button>
            <span style={{ fontSize: FS.small, fontWeight: 650, color: ink(1) }}>{t.name || `任务 ${i + 1}`}</span>
            <span style={{ ...text.faint(), fontSize: 9, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.where ? `托管在 ${t.where}` : ''}{t.cron ? ` · ${t.cron}` : ''} → {t.to}</span>
            <button type="button" title="删除" onClick={() => onPatchAll(items.filter((_, j) => j !== i))} style={{ border: 0, background: 'transparent', color: ink(4), cursor: 'pointer', padding: 2 }}><X size={11} /></button>
          </div>
          {openIdx === i && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 7 }}>
              <L label="名称"><Input value={t.name || ''} onChange={(v) => patch(i, { ...t, name: v })} /></L>
              <L label="托管在哪（where）"><Input value={t.where || ''} onChange={(v) => patch(i, { ...t, where: v || undefined })} placeholder="Codex Cloud / Claude 应用定时" /></L>
              <L label="来源（回问事件从哪来）"><Input value={t.source || ''} onChange={(v) => patch(i, { ...t, source: v })} placeholder="如 shop" /></L>
              <L label="交给（to）"><Input value={t.to || ''} onChange={(v) => patch(i, { ...t, to: v })} placeholder="agents 编号" /></L>
              <L label="定时（cron）"><Input value={t.cron || ''} onChange={(v) => patch(i, { ...t, cron: v })} placeholder="0 9 * * *" /></L>
              <L label="目录（有 cwd 可回问）"><Input value={t.cwd || ''} onChange={(v) => patch(i, { ...t, cwd: v || undefined })} placeholder="~/code/app" /></L>
              <L label="模型（可选）"><Input value={t.model || ''} onChange={v => patch(i, { ...t, model: v || undefined })} /></L>
              <L label="推理强度（可选）"><Input value={t.effort || ''} onChange={v => patch(i, { ...t, effort: v || undefined })} /></L>
              <L label="Skill"><Input value={t.skill || ''} onChange={(v) => patch(i, { ...t, skill: v || undefined })} /></L>
              <L label="提示词"><Input value={t.prompt || ''} onChange={(v) => patch(i, { ...t, prompt: v || undefined })} /></L>
            </div>
          )}
        </div>
      ))}
      <Button sm icon={Plus} onClick={add} style={{ alignSelf: 'flex-start' }}>新增别处任务</Button>
    </div>
  )
}

function L({ label, children }: { label: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
      <span style={{ ...text.overline(), color: ink(3) }}>{label}</span>
      {children}
    </label>
  )
}
