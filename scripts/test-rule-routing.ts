// 配置面路由诊断：通配匹配、事件试投、引用完整性、重叠、断链、自触发与回发环。
import assert from 'node:assert/strict'
import { diagnoseRouting, eventTypeMatches, patternsOverlap, simulateRoute } from '../src/shared/rule-routing.ts'
import type { AutoloopAgentDef, AutoloopRuleDef, AutoloopSourceDef } from '../src/shared/protocol.ts'

let failed = 0
const ok = (cond: boolean, label: string): void => {
  if (cond) console.log(`  ✓ ${label}`)
  else { console.error(`  ❌ ${label}`); failed++ }
}

const sources: Record<string, AutoloopSourceDef> = {
  shop: { name: '商店' },
  local: { name: '本机' }
}
const agents: Record<string, AutoloopAgentDef> = {
  reader: { name: 'Reader', worker: 'this-pc', use: 'command', command: ['reader'], access: 'read' },
  writer: { name: 'Writer', worker: 'this-pc', use: 'command', command: ['writer'], access: 'edit' }
}

// 1) 通配语义
ok(eventTypeMatches('order.*', 'order.paid'), 'order.* 命中 order.paid')
ok(!eventTypeMatches('order.*', 'refund.paid'), 'order.* 不命中 refund.paid')
ok(eventTypeMatches(undefined, '任意事件'), '空类型=全部事件')
ok(patternsOverlap('order.*', 'order.paid') && !patternsOverlap('order.*', 'refund.*'), '模式重叠判断')

// 2) 干净链路：无错误/警告，事件试投命中
const clean: AutoloopRuleDef[] = [
  { name: '订单', when: { source: 'shop', types: ['order.*'] }, to: 'reader', emits: { source: 'local', types: ['triage.*'] } },
  { name: '分诊', when: { source: 'local', types: ['triage.*'] }, to: 'writer' }
]
ok(simulateRoute(clean, 'shop', 'order.paid').map((m) => m.rule).join(',') === '订单', '事件试投命中「订单」')
ok(simulateRoute(clean, 'shop', '').map((m) => m.rule).join(',') === '订单', '不填类型=列出该来源的全部规则')
ok(simulateRoute(clean, 'shop', 'refund.paid').length === 0, '事件试投：不匹配时无人接手')
const cleanIssues = diagnoseRouting(clean, sources, agents)
ok(!cleanIssues.some((i) => i.severity === 'error' || i.severity === 'warning'), '干净链路无错误/警告', JSON.stringify(cleanIssues))

// 3) 引用完整性
const broken: AutoloopRuleDef[] = [
  { name: '断源', when: { source: 'ghost', types: ['x'] }, to: 'ghost-agent' },
  { name: '断触发', when: { types: ['x'] }, to: 'reader' }
]
const brokenIssues = diagnoseRouting(broken, sources, agents)
ok(brokenIssues.some((i) => i.code === 'source-missing' && i.severity === 'error'), '未定义来源被点名')
ok(brokenIssues.some((i) => i.code === 'agent-missing' && i.severity === 'error'), '未定义 Agent 被点名')
ok(brokenIssues.some((i) => i.code === 'rule-incomplete'), '既无来源也无 cron 被点名')

// 4) 同事件多规则
const overlap: AutoloopRuleDef[] = [
  { name: 'A', when: { source: 'shop', types: ['order.*'] }, to: 'reader' },
  { name: 'B', when: { source: 'shop', types: ['order.paid'] }, to: 'writer' }
]
ok(diagnoseRouting(overlap, sources, agents).some((i) => i.code === 'route-overlap' && i.severity === 'info'), '同事件多规则给出扇出提示')

// 5) 回发未定义来源 / 断链
const emitBad: AutoloopRuleDef[] = [
  { name: '外发', when: { source: 'shop', types: ['order.*'] }, to: 'reader', emits: { source: 'nowhere', types: ['x'] } }
]
const emitIssues = diagnoseRouting(emitBad, sources, agents)
ok(emitIssues.some((i) => i.code === 'emit-unknown-source' && i.severity === 'warning'), '回发到未定义来源被点名')
ok(emitIssues.some((i) => i.code === 'emit-unhandled' && i.severity === 'warning'), '回发无人接手被点名')

// 6) 自触发与回发环
const self: AutoloopRuleDef[] = [
  { name: '自激', when: { source: 'shop', types: ['order.*'] }, to: 'reader', emits: { source: 'shop', types: ['order.*'] } }
]
ok(diagnoseRouting(self, sources, agents).some((i) => i.code === 'emit-self'), '自触发规则被点名')
const ring: AutoloopRuleDef[] = [
  { name: '甲', when: { source: 'shop', types: ['a'] }, to: 'reader', emits: { source: 'local', types: ['b'] } },
  { name: '乙', when: { source: 'local', types: ['b'] }, to: 'writer', emits: { source: 'shop', types: ['a'] } }
]
ok(diagnoseRouting(ring, sources, agents).some((i) => i.code === 'emit-cycle'), 'A→B→A 回发环被点名')

// 7) 闲置来源/Agent 只做 info
const idle = diagnoseRouting([{ name: '只读', when: { source: 'shop', types: ['x'] }, to: 'reader' }], sources, agents)
ok(idle.some((i) => i.code === 'source-unhandled' && i.source === 'local' && i.severity === 'info'), '闲置来源是 info')
ok(idle.some((i) => i.code === 'agent-unused' && i.severity === 'info'), '闲置 Agent 是 info')

// 8) cron 规则不参与事件路由
const cron: AutoloopRuleDef[] = [{ name: '早报', when: { cron: '0 8 * * *' }, to: 'reader' }]
ok(simulateRoute(cron, 'shop', 'order.paid').length === 0, 'cron 规则不接事件')

// 9) 仅手动规则：内置 schedule 来源、不可达类型，不产生断链误报，也不参与事件试投/重叠
const manualPattern = 'island-manual-only'.padEnd(64, '-') + '.*'
const manual: AutoloopRuleDef[] = [
  { name: '手动整理', when: { source: 'schedule', types: [manualPattern] }, to: 'reader' },
  { name: '手动抄写', when: { source: 'schedule', types: [manualPattern] }, to: 'writer' }
]
const manualIssues = diagnoseRouting(manual, {}, agents)
ok(!manualIssues.some((i) => i.code === 'source-missing' || i.code === 'route-overlap' || i.code === 'rule-incomplete'), '仅手动规则不误报断链/重叠', JSON.stringify(manualIssues))
ok(simulateRoute(manual, 'schedule', manualPattern).length === 0, '仅手动规则不参与事件试投（只能人工 run）')

if (failed) {
  console.error(`\n${failed} 项断言失败`)
  process.exitCode = 1
} else {
  console.log('\n✓ 路由体检与事件试投全部通过')
}
