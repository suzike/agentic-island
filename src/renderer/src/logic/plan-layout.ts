// Plan Studio 图布局（纯逻辑，raw-node 可直测）：按入口 BFS 深度分列，渲染节点图。
// 目标是把 Plan IR 的结构忠实画出来（分支并排、汇合后继续），不做力导向/无限画布。
import type { OrchestrationPlan, PlanNode } from '../../../shared/super-orchestration'

export interface LaidNode {
  id: string
  label: string
  kind: PlanNode['kind']
  x: number
  y: number
  w: number
  h: number
  depth: number
}

export interface LaidEdge {
  id: string
  from: string
  to: string
  /** SVG path（三次贝塞尔） */
  path: string
}

export interface PlanLayout {
  nodes: LaidNode[]
  edges: LaidEdge[]
  width: number
  height: number
}

export interface PlanLayoutOptions {
  nodeW?: number
  nodeH?: number
  gapX?: number
  gapY?: number
  padding?: number
  maxDepth?: number
}

const DEFAULTS = { nodeW: 156, nodeH: 42, gapX: 46, gapY: 18, padding: 12, maxDepth: 24 }

/** 计算布局：深度取“从入口到该节点的最长路径”（汇合节点落在分支之后），环回退到已知最小深度。 */
export function layoutPlanGraph(plan: OrchestrationPlan, opts: PlanLayoutOptions = {}): PlanLayout {
  const o = { ...DEFAULTS, ...opts }
  const nodes = plan.graph?.nodes || []
  const edges = plan.graph?.edges || []
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const depth = new Map<string, number>()
  for (const id of plan.graph?.entry || []) depth.set(id, 0)
  // 迭代松弛（图可能有环）：最多 N*2 轮，避免无限
  const limit = Math.min(o.maxDepth, nodes.length + 1)
  for (let round = 0; round < nodes.length * 2; round++) {
    let changed = false
    for (const e of edges) {
      const d = depth.get(e.from)
      if (d === undefined) continue
      const nd = Math.min(limit, d + 1)
      if ((depth.get(e.to) ?? -1) < nd) { depth.set(e.to, nd); changed = true }
    }
    if (!changed) break
  }
  for (const n of nodes) if (!depth.has(n.id)) depth.set(n.id, 0)
  // 按列分组（同列按 kind 顺序：trigger/context/agent/tool/evaluator/output，稳定）
  const order: Record<string, number> = { trigger: 0, context: 1, agent: 2, tool: 3, parallel: 4, join: 5, evaluator: 6, output: 7 }
  const columns = new Map<number, PlanNode[]>()
  for (const n of nodes) {
    const d = depth.get(n.id) || 0
    const col = columns.get(d) || []
    col.push(n)
    columns.set(d, col)
  }
  const maxRows = Math.max(1, ...[...columns.values()].map((c) => c.length))
  const laid: LaidNode[] = []
  for (const [d, col] of [...columns.entries()].sort((a, b) => a[0] - b[0])) {
    col.sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9) || a.id.localeCompare(b.id))
    col.forEach((n, i) => {
      laid.push({
        id: n.id,
        label: n.label || n.id,
        kind: n.kind,
        x: o.padding + d * (o.nodeW + o.gapX),
        y: o.padding + i * (o.nodeH + o.gapY),
        w: o.nodeW,
        h: o.nodeH,
        depth: d
      })
    })
  }
  const pos = new Map(laid.map((n) => [n.id, n]))
  const laidEdges: LaidEdge[] = []
  for (const e of edges) {
    const a = pos.get(e.from), b = pos.get(e.to)
    if (!a || !b) continue
    const x1 = a.x + a.w, y1 = a.y + a.h / 2
    const x2 = b.x, y2 = b.y + b.h / 2
    const dx = Math.max(24, (x2 - x1) / 2)
    laidEdges.push({ id: e.id, from: e.from, to: e.to, path: `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}` })
  }
  const maxDepth = Math.max(0, ...[...columns.keys()])
  return {
    nodes: laid,
    edges: laidEdges,
    width: o.padding * 2 + (maxDepth + 1) * o.nodeW + maxDepth * o.gapX,
    height: o.padding * 2 + maxRows * o.nodeH + (maxRows - 1) * o.gapY
  }
}
