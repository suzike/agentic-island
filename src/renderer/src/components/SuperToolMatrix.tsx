// WP-14 工具能力矩阵：行 = Agent（显示名 + note 小字），列 = 工具族（列序取返回值第一行的 tools）。
// 格 = ✓（绿）/ ✗（弱墨）；人工标注两步确认（点一次变「确认标注」，再点才写），
// 撤销（标注 false）同样两步。岛只读扫描 + 人工标注，从不代改 Agent 的 MCP 配置。
import { useCallback, useEffect, useState } from 'react'
import type { SuperCapabilityMatrix } from '../../../shared/protocol'
import { island } from '../bridge'
import { Button, EmptyState } from '../ui/components'
import { accent, FS, hairline, ink, R, sem, semBg, surface, text } from '../ui/tokens'

const SCAN_TITLE = '只读扫描：~/.claude.json 与 codex config.toml'
const NOTE = '岛只读扫描+人工标注，从不代改 Agent 的 MCP 配置'

export function SuperToolMatrix(): React.JSX.Element {
  const [matrix, setMatrix] = useState<SuperCapabilityMatrix | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [armed, setArmed] = useState<string | null>(null)

  const load = useCallback(async (): Promise<void> => {
    setBusy(true)
    try {
      const r = await island.superCapabilities()
      if (r.ok && r.matrix) { setMatrix(r.matrix); setError(null) }
      else setError('扫描结果为空——还没有可识别的 Agent 或工具族')
    } catch (e) { setError(String((e as Error)?.message || e).slice(0, 240)) }
    finally { setBusy(false) }
  }, [])
  useEffect(() => { void load() }, [load])

  const agents = matrix?.agents || []
  const columns = agents[0]?.tools.map((t) => t.name) || []

  /** 两步标注：第一次点只 arm（3.2s 自动收回），确认才调 superCapabilityAnnotate（撤销 = 标 false，同样两步） */
  const annotate = (agentId: string, tool: string, currentOk: boolean): void => {
    const key = `${agentId}:${tool}`
    if (armed !== key) {
      setArmed(key)
      window.setTimeout(() => setArmed((cur) => (cur === key ? null : cur)), 3200)
      return
    }
    setArmed(null)
    void (async () => {
      setBusy(true)
      try {
        const r = await island.superCapabilityAnnotate(agentId, tool, !currentOk)
        if (!r.ok) setError(r.error || '标注写入失败')
        await load()
      } catch (e) { setError(String((e as Error)?.message || e).slice(0, 240)) }
      finally { setBusy(false) }
    })()
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 760 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
        <span style={{ ...text.subtitle(), fontSize: 13 }}>工具矩阵</span>
        <span style={{ ...text.faint(), fontSize: 9.5, flex: 1, minWidth: 0 }}>Agent × 工具族：✓ 可用 / ✗ 未见配置；格子可两步人工标注。</span>
        <Button sm variant="ghost" disabled={busy} onClick={() => void load()}>{busy ? '扫描中…' : '重新扫描'}</Button>
      </div>
      {error && <span style={{ color: sem.danger, fontSize: FS.tiny, fontWeight: 600 }}>{error}</span>}
      {!agents.length && !error && (
        <EmptyState title="矩阵为空" desc="还没有可扫描的 Agent。先在「Agent」分区登记，再点「重新扫描」。" />
      )}
      {!!agents.length && (
        <div style={{ ...surface.card(), padding: 10, overflowX: 'auto' }}>
          <div style={{ display: 'grid', gridTemplateColumns: `minmax(150px, 1fr) repeat(${columns.length}, 76px)`, gap: `6px 4px`, alignItems: 'center', minWidth: 300 }}>
            <span style={{ ...text.overline(), color: ink(3) }}>Agent</span>
            {columns.map((tool) => (
              <span key={tool} title={SCAN_TITLE} style={{ ...text.overline(), color: ink(3), textAlign: 'center', fontSize: 9.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{tool}</span>
            ))}
            {agents.map((a) => (
              <FragmentRow key={a.id} agent={a} columns={columns} armed={armed} busy={busy} onAnnotate={annotate} />
            ))}
          </div>
          <div style={{ height: 0.5, background: hairline(0.08), margin: '8px 0 7px' }} />
          <span style={{ ...text.faint(), color: ink(3) }}>{NOTE}</span>
        </div>
      )}
    </div>
  )
}

function FragmentRow({ agent, columns, armed, busy, onAnnotate }: {
  agent: SuperCapabilityMatrix['agents'][number]
  columns: string[]
  armed: string | null
  busy: boolean
  onAnnotate: (agentId: string, tool: string, currentOk: boolean) => void
}): React.JSX.Element {
  return <>
    <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
      <span style={{ fontSize: FS.small, fontWeight: 650, color: ink(1), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{agent.label || agent.id}</span>
      {agent.note && <span style={{ ...text.faint(), fontSize: 9, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={agent.note}>{agent.note}</span>}
    </div>
    {columns.map((tool) => {
      const cell = agent.tools.find((t) => t.name === tool)
      if (!cell) return <span key={tool} style={{ textAlign: 'center', color: ink(4), fontSize: FS.tiny }}>—</span>
      const key = `${agent.id}:${tool}`
      const isArmed = armed === key
      return (
        <button key={tool} type="button" disabled={busy}
          onClick={() => onAnnotate(agent.id, tool, cell.ok)}
          title={cell.source === 'scan' ? SCAN_TITLE : `人工标注${cell.ok ? '（再点一次撤销）' : ''}`}
          style={{
            justifySelf: 'center', border: 0, borderRadius: R.sm, padding: '3px 8px', minWidth: 52,
            background: isArmed ? semBg(accent(), 0.18) : 'transparent',
            color: isArmed ? accent(0.85) : cell.ok ? sem.calm : ink(4),
            fontSize: FS.tiny, fontWeight: isArmed ? 700 : 650, fontFamily: 'inherit', cursor: busy ? 'default' : 'pointer'
          }}
        >
          {isArmed ? (cell.ok ? '确认标注 ✗' : '确认标注 ✓') : cell.ok ? '✓' : '✗'}
        </button>
      )
    })}
  </>
}
