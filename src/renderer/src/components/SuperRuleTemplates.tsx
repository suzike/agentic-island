import { useMemo, useState } from 'react'
import { Plus } from 'lucide-react'
import type { AutoloopRules } from '../../../shared/protocol'
import { fromTemplate } from '../logic/studioPresets'
import { packTemplates, useDomainPacks } from '../logic/domainPacks'
import { Button } from '../ui/components'
import { FS, ink, surface, text } from '../ui/tokens'

/** 选模板只打开向导，不创建规则或启用验证命令。模板来自领域包；包为空不阻塞，用「新建链路」从空白开始。 */
export function SuperRuleTemplates({ base, onPick }: {
  base: AutoloopRules
  onPick: (seed: ReturnType<typeof fromTemplate>) => void
}): React.JSX.Element {
  const { packs, ready } = useDomainPacks()
  const [open, setOpen] = useState(false)
  const templates = useMemo(() => packTemplates(packs), [packs])
  const cards = open ? templates : base.rules.length ? [] : templates.slice(0, 3)
  return <div style={{ display: 'grid', gap: 6, maxWidth: 720 }}>
    <Button sm icon={Plus} variant="ghost" onClick={() => setOpen(!open)} style={{ justifySelf: 'start' }}>{open ? '收起模板' : '从域模板新建'}</Button>
    {!!cards.length && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(155px, 100%), 1fr))', gap: 6 }}>
      {cards.map(t => <button key={`${t.packId}:${t.id}`} type="button" onClick={() => onPick(fromTemplate({ ...t, desc: t.desc || '' }, base))}
        style={{ ...surface.card(), padding: '8px 10px', cursor: 'pointer', border: 0, textAlign: 'left', fontFamily: 'inherit' }}>
        <strong style={{ display: 'block', fontSize: FS.small, color: ink(1) }}>{t.label}</strong>
        <span style={{ ...text.faint(), color: ink(2) }}>{t.desc || `来自领域包 ${t.packLabel}`}</span>
      </button>)}
    </div>}
    {ready && !templates.length && <span style={{ ...text.faint(), color: ink(3) }}>领域包未提供模板；用「新建链路」从空白开始</span>}
  </div>
}
