// 实例级原始 JSON 编辑器（WP-11.1）：adapter 之外的自定义字段不猜 schema——直接给 JSON。
// 顶层 name/adapter 由表单管；这里编辑其余字段的并集（合并式，不丢未知键）。

import { useState } from 'react'
import type { AutoloopSourceDef } from '../../../shared/protocol'
import { Button } from '../ui/components'
import { ink, sem, surface, text } from '../ui/tokens'

interface Props {
  def: AutoloopSourceDef
  onPatch: (v: AutoloopSourceDef) => void
}

export function SuperSourceRaw({ def, onPatch }: Props): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [text1, setText1] = useState('')
  const [err, setErr] = useState('')
  const [original, setOriginal] = useState('')
  const extras = (): string => {
    const { name: _name, adapter: _adapter, ...rest } = def
    return JSON.stringify(rest, null, 2)
  }
  const openEditor = (): void => {
    const json = extras()
    setOriginal(json)
    setText1(json)
    setErr('')
    setOpen(true)
  }
  const apply = (): void => {
    try {
      if (original !== extras()) { setErr('来源已被其它编辑更新，请重新打开后修改。'); return }
      const extra: unknown = JSON.parse(text1)
      if (!extra || typeof extra !== 'object' || Array.isArray(extra)) { setErr('自定义字段须为 JSON 对象。'); return }
      if (Object.hasOwn(extra, 'name') || Object.hasOwn(extra, 'adapter')) { setErr('name 和 adapter 请在上方表单修改。'); return }
      onPatch({ ...extra, ...(def.name !== undefined ? { name: def.name } : {}), ...(def.adapter !== undefined ? { adapter: def.adapter } : {}) })
      setErr('')
      setOpen(false)
    } catch {
      setErr('不是有效的 JSON 对象，草稿未更改。')
    }
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <button type="button" onClick={() => (open ? setOpen(false) : openEditor())} style={{ border: 0, background: 'transparent', color: ink(3), fontSize: 9.5, fontWeight: 650, cursor: 'pointer', fontFamily: 'inherit', padding: 0 }}>
          {open ? '▾ 收起原始 JSON' : '▸ 原始 JSON（自定义字段）'}
        </button>
        <span style={{ ...text.faint(), fontSize: 8.5 }}>不猜 schema——adapter 之外的字段直接编辑；官方 check 在保存时兜底</span>
      </div>
      {open && (
        <>
              <textarea aria-label="来源自定义字段 JSON"
            value={text1}
            rows={5}
            onChange={(e) => setText1(e.target.value)}
            style={{ ...surface.inset(), width: '100%', boxSizing: 'border-box', resize: 'vertical', color: ink(1), fontSize: 9.5, lineHeight: 1.5, fontFamily: "ui-monospace,'Cascadia Code',monospace", padding: '7px 9px', outline: 'none', border: 0 }}
          />
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <Button sm onClick={apply}>应用到草稿</Button>
            <Button sm onClick={() => setOpen(false)}>取消</Button>
            {err && <span style={{ fontSize: 9, color: sem.danger }}>{err}</span>}
          </div>
        </>
      )}
    </div>
  )
}

