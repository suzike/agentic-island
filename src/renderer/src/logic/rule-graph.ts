// WP-9 规则链路图：把 rules.json 的「事件来源 → 规则 → Agent」拍成三列纯数据，
// 供 Studio 的静态 SVG 消费。零运行时依赖（raw node 直跑，AGENTS.md 约束 1）；
// type 匹配语义与上游 kernel 一致：精确相等或 `prefix.*` 前缀通配（同 shared/super-source.ts）。
import type { AutoloopRules } from '../../../shared/protocol'

/** 三列坐标：sources 左列 x=20、rules 中列 x=260、targets 右列 x=500，每行高 34，y 从 24 起 */
export const GRAPH_X = { source: 20, rule: 260, target: 500 } as const
export const GRAPH_ROW_H = 34
export const GRAPH_Y0 = 24

export interface GraphNode { id: string; label: string; x: number; y: number }
export interface GraphRuleNode extends GraphNode { paused: boolean }
export interface GraphEdge {
  from: { kind: 'source' | 'rule'; id: string }
  to: { kind: 'rule' | 'target'; id: string }
  /** 边所属规则处于暂停态（节点与边一起降透明度） */
  paused?: boolean
}
/** 断链：规则 emits 指向的 (source, types) 没有任何规则的 when 匹配——发出去也没人接手 */
export interface BrokenEmit { rule: string; type: string; reason: string }

export interface RuleGraph {
  nodes: { sources: GraphNode[]; rules: GraphRuleNode[]; targets: GraphNode[] }
  edges: GraphEdge[]
  broken: BrokenEmit[]
}

const typeMatch = (pattern: string, type: string): boolean =>
  pattern === '*' || pattern === type || (pattern.endsWith('.*') && type.startsWith(pattern.slice(0, -1)))

const typesMatch = (patterns: unknown, type: string): boolean =>
  Array.isArray(patterns) && patterns.some((p) => typeof p === 'string' && typeMatch(p, type))

const ruleName = (r: { name?: string }): string => (typeof r?.name === 'string' && r.name ? r.name : '(未命名)')

export function layoutRuleGraph(rules: AutoloopRules, pausedNames?: ReadonlySet<string>): RuleGraph {
  const paused = pausedNames ?? new Set<string>()
  const list = Array.isArray(rules?.rules) ? rules.rules : []
  const seenSources = new Set<string>()
  const seenTargets = new Set<string>()
  const sources: GraphNode[] = []
  const ruleNodes: GraphRuleNode[] = []
  const targets: GraphNode[] = []
  const edges: GraphEdge[] = []
  for (const r of list) {
    if (!r || typeof r !== 'object') continue
    const name = ruleName(r)
    const isPaused = paused.has(name)
    ruleNodes.push({ id: name, label: name, paused: isPaused, x: GRAPH_X.rule, y: GRAPH_Y0 + ruleNodes.length * GRAPH_ROW_H })
    if (typeof r.when?.source === 'string' && r.when.source) {
      const s = r.when.source
      // 节点去重：多规则监听同一来源只画一个来源节点
      if (!seenSources.has(s)) {
        seenSources.add(s)
        sources.push({ id: s, label: rules.sources?.[s]?.name || s, x: GRAPH_X.source, y: GRAPH_Y0 + sources.length * GRAPH_ROW_H })
      }
      edges.push({ from: { kind: 'source', id: s }, to: { kind: 'rule', id: name }, ...(isPaused ? { paused: true } : {}) })
    }
    if (typeof r.to === 'string' && r.to) {
      const t = r.to
      if (!seenTargets.has(t)) {
        seenTargets.add(t)
        targets.push({ id: t, label: rules.agents?.[t]?.name || t, x: GRAPH_X.target, y: GRAPH_Y0 + targets.length * GRAPH_ROW_H })
      }
      edges.push({ from: { kind: 'rule', id: name }, to: { kind: 'target', id: t }, ...(isPaused ? { paused: true } : {}) })
    }
  }
  const broken: BrokenEmit[] = []
  for (const r of list) {
    if (!r || typeof r !== 'object') continue
    const src = r.emits?.source
    if (typeof src !== 'string' || !src || !Array.isArray(r.emits?.types)) continue
    const name = ruleName(r)
    for (const type of r.emits.types) {
      if (typeof type !== 'string' || !type) continue
      const caught = list.some((other) => !!other && typeof other === 'object' &&
        other.when?.source === src && typesMatch(other.when?.types, type))
      if (!caught) broken.push({ rule: name, type, reason: `规则「${name}」发出的 ${src} · ${type} 事件无人接手` })
    }
  }
  return { nodes: { sources, rules: ruleNodes, targets }, edges, broken }
}
