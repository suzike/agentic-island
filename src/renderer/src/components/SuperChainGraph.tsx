// WP-9 链路图：三列静态 SVG（事件来源 → 规则 → Agent），直线连线、无动画
// （AGENTS.md 约束 28/30：这里只允许静态绘制；暂停名单取自岛端冻结状态 superFreeze）。
// 节点坐标与断链检测全部来自 logic/rule-graph.ts 纯函数；SVG 颜色一律走 style（约束 7：属性不解析 var()）。
import { useEffect, useMemo, useState } from 'react'
import type { AutoloopRules } from '../../../shared/protocol'
import { island } from '../bridge'
import { GRAPH_ROW_H, GRAPH_Y0, layoutRuleGraph } from '../logic/rule-graph'
import { Button } from '../ui/components'
import { accent, fill, FS, hairline, ink, R, sem, semBg, surface, text } from '../ui/tokens'

const NODE_H = 22
const W_SOURCE = 190
const W_RULE = 190
const SVG_W = 660

const clip = (s: string, n = 16): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

export function SuperChainGraph({ draft }: { draft: AutoloopRules }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [pausedNames, setPausedNames] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    if (!open) return
    let active = true
    island.superFreeze()
      .then((f) => { if (active) setPausedNames(new Set(f?.rules || [])) })
      .catch(() => { if (active) setPausedNames(new Set()) })
    return () => { active = false }
  }, [open])
  const g = useMemo(() => layoutRuleGraph(draft, pausedNames), [draft, pausedNames])
  const byId = useMemo(() => {
    const m = new Map<string, { x: number; y: number }>()
    for (const n of [...g.nodes.sources, ...g.nodes.rules, ...g.nodes.targets]) m.set(n.id, { x: n.x, y: n.y })
    return m
  }, [g])
  const rows = Math.max(g.nodes.sources.length, g.nodes.rules.length, g.nodes.targets.length, 1)
  const height = GRAPH_Y0 + rows * GRAPH_ROW_H + 8
  const edgeStroke = semBg(accent(), 0.5)
  return (
    <div data-super-graph="" style={{ ...surface.section(), padding: 10, display: 'flex', flexDirection: 'column', gap: 8, maxWidth: 720 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
        <Button sm variant="ghost" onClick={() => setOpen(!open)} style={{ justifySelf: 'start' }}>{open ? '收起链路图' : `链路图（${g.nodes.rules.length} 规则）`}</Button>
        {!open && !!g.broken.length && <span style={{ color: sem.danger, fontSize: FS.tiny, fontWeight: 650 }}>{g.broken.length} 条断链</span>}
        <span style={{ ...text.faint(), fontSize: 9.5, flex: 1, minWidth: 0 }}>来源 → 规则 → Agent 三列拓扑；暂停规则降透明度。</span>
      </div>
      {open && (
        draft.rules.length === 0 ? <span style={{ ...text.faint(), color: ink(3) }}>还没有规则</span> : (
          <>
            <svg role="img" aria-label="规则链路图" viewBox={`0 0 ${SVG_W} ${height}`} style={{ width: '100%', maxWidth: SVG_W, display: 'block' }}>
              {g.edges.map((e, i) => {
                const a = byId.get(e.from.id)
                const b = byId.get(e.to.id)
                if (!a || !b) return null
                const x1 = e.from.kind === 'source' ? a.x + W_SOURCE : a.x + W_RULE
                const y1 = a.y + NODE_H / 2
                const y2 = b.y + NODE_H / 2
                return <line key={`e${i}`} x1={x1} y1={y1} x2={b.x} y2={y2} style={{ stroke: edgeStroke, strokeWidth: 1, opacity: e.paused ? 0.35 : 1 }} />
              })}
              {g.nodes.sources.map((n) => (
                <g key={`s-${n.id}`}>
                  <rect x={n.x} y={n.y} width={W_SOURCE} height={NODE_H} rx={R.sm} style={{ fill: fill(3), stroke: hairline(0.06) }} />
                  <text x={n.x + 8} y={n.y + 15} style={{ fill: ink(2), fontSize: FS.tiny, fontFamily: 'inherit' }}>{clip(n.label)}</text>
                </g>
              ))}
              {g.nodes.rules.map((n) => (
                <g key={`r-${n.id}`} style={{ opacity: n.paused ? 0.45 : 1 }}>
                  <rect x={n.x} y={n.y} width={W_RULE} height={NODE_H} rx={R.sm} style={{ fill: semBg(accent(), 0.12) }} />
                  <text x={n.x + 8} y={n.y + 15} style={{ fill: ink(1), fontSize: FS.tiny, fontWeight: 600, fontFamily: 'inherit' }}>
                    {clip(n.label)}{n.paused ? ' · 暂停' : ''}
                  </text>
                </g>
              ))}
              {g.nodes.targets.map((n) => (
                <g key={`t-${n.id}`}>
                  <rect x={n.x} y={n.y} width={SVG_W - n.x - 8} height={NODE_H} rx={R.sm} style={{ fill: fill(3), stroke: hairline(0.06) }} />
                  <text x={n.x + 8} y={n.y + 15} style={{ fill: ink(2), fontSize: FS.tiny, fontFamily: 'inherit' }}>{clip(n.label, 12)}</text>
                </g>
              ))}
            </svg>
            {!!g.broken.length && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                {g.broken.map((b, i) => (
                  <span key={`b${i}`} style={{ color: sem.danger, fontSize: FS.tiny, fontWeight: 600 }}>· {b.reason}</span>
                ))}
              </div>
            )}
            {!!pausedNames.size && <span style={text.faint()}>暂停名单来自岛端冻结状态（{pausedNames.size} 条）。</span>}
          </>
        )
      )}
    </div>
  )
}
