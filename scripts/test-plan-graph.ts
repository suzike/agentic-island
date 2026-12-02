// Plan 图布局：线性/并行分列、汇合深度、边端点、环不死循环。
import assert from 'node:assert/strict'
import { layoutPlanGraph } from '../src/renderer/src/logic/plan-layout.ts'
import { planFromChainDoc, planFromRuleBundle } from '../src/shared/plan-compiler.ts'
import type { AutoloopRuleDef, SuperVerifyConfig } from '../src/shared/protocol.ts'

const rule = (name = '夜间回归'): AutoloopRuleDef => ({ name, when: { cron: '0 22 * * *' }, to: 'claude', cwd: '~/x', prompt: 'p' })
const verify: SuperVerifyConfig = { enabled: true, commands: ['npm test'] }

let failed = 0
const ok = (cond: boolean, label: string): void => {
  if (cond) console.log(`  ✓ ${label}`)
  else { console.error(`  ❌ ${label}`); failed++ }
}

// 线性：trigger → agent → evaluator → output，四个不同列
const linear = planFromChainDoc({ rules: [rule()], verify })
const l = layoutPlanGraph(linear)
ok(l.nodes.length === 4 && l.edges.length === 3, '线性计划：4 节点 3 边')
const depthOf = (id: string): number => l.nodes.find((n) => n.id === id)?.depth ?? -1
ok(depthOf('trigger') === 0 && depthOf('agent') === 1 && depthOf('evaluator') === 2 && depthOf('output') === 3, '线性计划深度递增')
ok(l.nodes.every((n) => n.x >= 0 && n.y >= 0 && n.w > 0 && n.h > 0), '节点几何合法')
ok(l.width > 0 && l.height > 0, '画布尺寸有效')
const e0 = l.edges[0]
const a = l.nodes.find((n) => n.id === e0.from)!
const b = l.nodes.find((n) => n.id === e0.to)!
ok(e0.path.startsWith(`M ${a.x + a.w} `) && e0.path.endsWith(`${b.x} ${b.y + b.h / 2}`), '边从左节点右侧连到右节点左侧')

// 并行 Bundle：两个 trigger 同列、两个 agent 同列、两个 output 同列
const bundle = planFromRuleBundle({ rules: [rule('A'), rule('B')], verify })
const g = layoutPlanGraph(bundle)
ok(g.nodes.filter((n) => n.kind === 'trigger').every((n) => n.depth === 0), '并行：两个触发同列')
ok(g.nodes.filter((n) => n.kind === 'agent').every((n) => n.depth === 1), '并行：两个执行同列')
ok(new Set(g.nodes.filter((n) => n.depth === 1).map((n) => n.y)).size === 2, '同列节点纵向错开')
ok(g.edges.length === 6, '并行：每条支路 3 条边')

// 环：不应死循环（布局仍返回合法结果）
const cyclic = {
  ...linear,
  graph: { ...linear.graph, edges: [...linear.graph.edges, { id: 'back', from: 'output', to: 'agent' }] }
}
const c = layoutPlanGraph(cyclic)
ok(c.nodes.length === 4 && Number.isFinite(c.width) && c.height > 0, '有环计划布局不死循环')

// 空图
const empty = layoutPlanGraph({ ...linear, graph: { nodes: [], edges: [], entry: [], exit: [] } })
ok(empty.nodes.length === 0 && empty.width >= 0, '空图布局合法')

if (failed) {
  console.error(`\n${failed} 项断言失败`)
  process.exitCode = 1
} else {
  console.log('\n✓ Plan 图布局全部通过')
}
