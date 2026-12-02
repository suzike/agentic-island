// Plan Studio 计划图（只读 SVG）：真实 Plan IR 节点/边，按入口深度分列；并行分支并排、汇合后继续。
// 只展示计划结构，不表示运行状态；运行态由 Run Trace/Pipeline 负责。
// 点节点可看 Inspector：执行器、参数、证据要求、节点级策略与进出边条件——计划里每一步都看得见。
import { useId, useState } from 'react'
import type { OrchestrationPlan, PlanCondition, PlanEdge, PlanNode } from '../../../shared/super-orchestration'
import { layoutPlanGraph } from '../logic/plan-layout'
import { accent, fill, hairline, ink, R, sem, semBg, text } from '../ui/tokens'

const KIND_LABEL: Record<string, string> = {
  trigger: '触发', context: '上下文', agent: '执行', tool: '工具',
  branch: '分支', parallel: '并行', join: '汇合', loop: '循环',
  subflow: '子流程', approval: '人工闸', evaluator: '验收',
  handoff: '交接', emit: '回发', output: '产出'
}

/** 与 plan-compiler 的 UNSUPPORTED_KINDS 同口径；只用于 UI 提示，编译闸仍以编译器为准。 */
const UNSUPPORTED_KINDS = new Set(['tool', 'branch', 'parallel', 'join', 'loop', 'subflow', 'approval', 'handoff', 'emit', 'context'])

const trunc = (s: string, n: number): string => (s.length > n ? s.slice(0, n - 1) + '…' : s)

const condText = (c?: PlanCondition): string => {
  if (!c || c.kind === 'always') return '总是'
  const v = c.value === undefined ? '' : ` = ${typeof c.value === 'string' ? c.value : JSON.stringify(c.value)}`
  return `${c.kind}${c.path ? `(${c.path})` : ''}${v}`
}

const paramsText = (n: PlanNode): string => {
  const raw = (() => { try { return JSON.stringify(n.params ?? {}, null, 2) } catch { return '（参数无法序列化）' } })()
  return trunc(raw, 1800)
}

function NodeInspector({ plan, node, onClear }: { plan: OrchestrationPlan; node: PlanNode; onClear: () => void }): React.JSX.Element {
  const nodes = plan.graph?.nodes || []
  const edges = plan.graph?.edges || []
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const incoming = edges.filter((e) => e.to === node.id)
  const outgoing = edges.filter((e) => e.from === node.id)
  const exec = node.executor || {}
  const execText = [exec.providerId, exec.runtimeId, exec.agentId, exec.toolId].filter(Boolean).join(' / ') || '未声明'
  const unsupported = UNSUPPORTED_KINDS.has(node.kind)
  const edgeRow = (e: PlanEdge, dir: 'in' | 'out'): React.JSX.Element => {
    const other = byId.get(dir === 'in' ? e.from : e.to)
    return (
      <div key={e.id} style={{ ...text.faint(), fontSize: 8.5, display: 'flex', gap: 5, minWidth: 0 }}>
        <span style={{ color: ink(2), flex: 'none' }}>{dir === 'in' ? '←' : '→'}</span>
        <span style={{ color: ink(2), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {other?.label || other?.id || '?'}
        </span>
        <span style={{ color: ink(4), flex: 'none' }}>{condText(e.when)}{e.join ? ` · ${e.join}` : ''}</span>
      </div>
    )
  }
  return (
    <div style={{ marginTop: 5, borderRadius: R.md, background: fill(2), padding: '7px 9px', display: 'flex', flexDirection: 'column', gap: 5 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
        <span style={{ fontSize: 10, fontWeight: 650, color: ink(1), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{node.label}</span>
        <span style={{ fontSize: 8, fontWeight: 700, padding: '0 5px', borderRadius: R.sm, flex: 'none', background: semBg(sem.focus, 0.12), color: sem.focus }}>
          {KIND_LABEL[node.kind] || node.kind}
        </span>
        <span style={{ ...text.mono(8), color: ink(4), flex: 'none' }}>{node.id}</span>
        <span style={{ marginLeft: 'auto', flex: 'none', ...text.faint(), fontSize: 8.5, cursor: 'pointer' }} onClick={onClear}>收起</span>
      </div>
      {unsupported && (
        <span style={{ fontSize: 8.5, color: sem.warn, lineHeight: 1.5 }}>
          当前执行器不支持「{KIND_LABEL[node.kind] || node.kind}」节点：保存前编译闸会明确拒绝，不会静默扁平化。
        </span>
      )}
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <span style={{ ...text.faint(), fontSize: 8.5 }}>执行器：<span style={{ color: ink(2) }}>{execText}</span></span>
        {!!node.evidence?.length && <span style={{ ...text.faint(), fontSize: 8.5 }}>证据：<span style={{ color: ink(2) }}>{node.evidence.join('、')}</span></span>}
        {node.policy && <span style={{ ...text.faint(), fontSize: 8.5 }}>节点策略：<span style={{ ...text.mono(8), color: ink(2) }}>{trunc(JSON.stringify(node.policy), 200)}</span></span>}
      </div>
      {(incoming.length > 0 || outgoing.length > 0) && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          {incoming.map((e) => edgeRow(e, 'in'))}
          {outgoing.map((e) => edgeRow(e, 'out'))}
        </div>
      )}
      <div style={{ maxHeight: 150, overflow: 'auto', borderRadius: R.sm, background: fill(1), padding: '5px 7px' }}>
        <pre style={{ margin: 0, ...text.mono(8.5), color: ink(3), whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{paramsText(node)}</pre>
      </div>
    </div>
  )
}

export function SuperPlanGraph({ plan, maxHeight = 260 }: { plan: OrchestrationPlan; maxHeight?: number }): React.JSX.Element {
  const layout = layoutPlanGraph(plan)
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const markerId = `plan-arrow-${uid}`
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = (plan.graph?.nodes || []).find((n) => n.id === selectedId) || null
  const nodeFill = (kind: string): string =>
    kind === 'evaluator' ? semBg(sem.calm, 0.14) : kind === 'trigger' ? semBg(accent(), 0.12) : kind === 'output' ? fill(2) : fill(1)
  const nodeStroke = (kind: string, isSelected: boolean): string =>
    isSelected ? accent(0.95) : kind === 'evaluator' ? sem.calm : kind === 'trigger' ? accent(0.8) : kind === 'agent' ? accent(0.5) : hairline(0.18)
  return (
    <div>
      <div style={{ overflow: 'auto', maxHeight, borderRadius: R.md, background: fill(1), border: `0.5px solid ${hairline(0.06)}` }}>
        <svg width={Math.max(layout.width, 240)} height={Math.max(layout.height, 80)} viewBox={`0 0 ${Math.max(layout.width, 240)} ${Math.max(layout.height, 80)}`} role="img" aria-label="计划图">
          <defs>
            <marker id={markerId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" fill={ink(4)} />
            </marker>
          </defs>
          {layout.edges.map((e) => (
            <path key={e.id} d={e.path} fill="none" stroke={ink(4)} strokeWidth={1} markerEnd={`url(#${markerId})`} opacity={0.8} />
          ))}
          {layout.nodes.map((n) => {
            const isSelected = selectedId === n.id
            return (
              <g key={n.id} style={{ cursor: 'pointer' }} onClick={() => setSelectedId(isSelected ? null : n.id)}>
                <title>{`${n.label} · ${KIND_LABEL[n.kind] || n.kind}（点击查看细节）`}</title>
                <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={10} fill={nodeFill(n.kind)} stroke={nodeStroke(n.kind, isSelected)} strokeWidth={isSelected ? 1.6 : 0.8} />
                <text x={n.x + 9} y={n.y + 16} fontSize={9} fontWeight={650} fill={ink(1)} style={{ fontFamily: 'inherit' }}>
                  {trunc(n.label, 20)}
                </text>
                <text x={n.x + 9} y={n.y + 30} fontSize={8} fill={ink(3)} style={{ fontFamily: 'inherit' }}>
                  {KIND_LABEL[n.kind] || n.kind}
                </text>
              </g>
            )
          })}
        </svg>
      </div>
      {selected
        ? <NodeInspector plan={plan} node={selected} onClear={() => setSelectedId(null)} />
        : <div style={{ ...text.faint(), fontSize: 8, marginTop: 3 }}>点节点看执行器、参数、证据与边条件</div>}
    </div>
  )
}
