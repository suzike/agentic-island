// WP-9：layoutRuleGraph 纯函数——两规则链 + 一条断链的 fixture；
// 断言节点去重、三列坐标（20/260/500，行高 34，y 从 24 起）、paused 传递与断链原因。
// 不连中台、不读文件、不 import electron（AGENTS.md 约束 1）。
import assert from 'node:assert/strict'
import { layoutRuleGraph } from '../src/renderer/src/logic/rule-graph.ts'
import type { AutoloopRules } from '../src/shared/protocol.ts'

const rules: AutoloopRules = {
  sources: { lab: { name: '实验台' } },
  agents: { claude: { name: 'Claude Code' }, reviewer: { name: '复核员' } },
  rules: [
    { name: '报告分诊', when: { source: 'lab', types: ['report.*'] }, to: 'claude', emits: { source: 'lab', types: ['triage.done', 'triage.ghost'] } },
    { name: '结果复核', when: { source: 'lab', types: ['triage.done'] }, to: 'reviewer' },
    { name: '夜巡', when: { cron: '0 23 * * *' }, to: 'claude', emits: { source: 'ghost-src', types: ['ping.lost'] } }
  ]
}

const g = layoutRuleGraph(rules)
// 来源去重：两条规则都听 lab，只画一个节点；label 取 sources 登记的显示名
assert.deepEqual(g.nodes.sources, [{ id: 'lab', label: '实验台', x: 20, y: 24 }])
// 规则三行，中列 x=260，行高 34
assert.deepEqual(g.nodes.rules.map((r) => [r.id, r.x, r.y, r.paused]), [
  ['报告分诊', 260, 24, false],
  ['结果复核', 260, 58, false],
  ['夜巡', 260, 92, false]
])
// 目标去重（夜巡与报告分诊同去 claude）；label 取 agents 登记的显示名
assert.deepEqual(g.nodes.targets, [
  { id: 'claude', label: 'Claude Code', x: 500, y: 24 },
  { id: 'reviewer', label: '复核员', x: 500, y: 58 }
])
// 边：lab→分诊、分诊→claude、lab→复核、复核→reviewer、夜巡→claude（定时规则无来源入边）
assert.equal(g.edges.length, 5)
assert.deepEqual(g.edges[0], { from: { kind: 'source', id: 'lab' }, to: { kind: 'rule', id: '报告分诊' } })
assert.deepEqual(g.edges[1], { from: { kind: 'rule', id: '报告分诊' }, to: { kind: 'target', id: 'claude' } })
assert.deepEqual(g.edges[4], { from: { kind: 'rule', id: '夜巡' }, to: { kind: 'target', id: 'claude' } })
// 断链：triage.done 有人接手不算；triage.ghost 与 ping.lost 无人接手
assert.deepEqual(g.broken.map((b) => [b.rule, b.type]), [['报告分诊', 'triage.ghost'], ['夜巡', 'ping.lost']])
assert.match(g.broken[0].reason, /规则「报告分诊」发出的 lab · triage\.ghost 事件无人接手/)
assert.match(g.broken[1].reason, /规则「夜巡」发出的 ghost-src · ping\.lost 事件无人接手/)
console.log('通过：两规则链 + 一条断链；来源/目标去重、三列坐标、边与断链原因逐条对上。')

// paused：名字命中的规则节点与它的两条边（来源入边 + 目标出边）都带 paused 标记
const paused = layoutRuleGraph(rules, new Set(['结果复核']))
assert.equal(paused.nodes.rules.find((r) => r.id === '结果复核')?.paused, true)
assert.equal(paused.nodes.rules.find((r) => r.id === '报告分诊')?.paused, false)
assert.deepEqual(
  paused.edges.filter((e) => e.paused),
  [
    { from: { kind: 'source', id: 'lab' }, to: { kind: 'rule', id: '结果复核' }, paused: true },
    { from: { kind: 'rule', id: '结果复核' }, to: { kind: 'target', id: 'reviewer' }, paused: true }
  ]
)

// 空库与畸形条目不抛错（防御式取值，AGENTS.md 约束 29）
const empty = layoutRuleGraph({ sources: {}, agents: {}, rules: [] })
assert.deepEqual(empty.nodes.sources, [])
assert.deepEqual(empty.nodes.rules, [])
assert.deepEqual(empty.edges, [])
assert.deepEqual(empty.broken, [])
const weird = layoutRuleGraph({ sources: {}, agents: {}, rules: [{ name: '', when: {}, to: '', emits: { source: 'x', types: ['t'] } } as unknown as AutoloopRules['rules'][number]] })
assert.equal(weird.nodes.rules[0].id, '(未命名)')
assert.deepEqual(weird.edges, [], '空 when.source 与空 to 都不产生边')
assert.deepEqual(weird.broken.map((b) => [b.rule, b.type]), [['(未命名)', 't']])
console.log('通过：paused 传递、空库与畸形条目不抛错。')
