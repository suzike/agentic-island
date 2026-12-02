// 多规则 Plan Bundle：解析/合并/Plan IR 编译/AI 摄取（1-5 条独立规则，只引用已有资源）。
import assert from 'node:assert/strict'
import { buildBundle, bundleActivationHint, readChainBundleJson } from '../src/renderer/src/logic/chainComposer.ts'
import { extractBundleReply, planSystemForBundle } from '../src/renderer/src/logic/aiOrchestrator.ts'
import { chainBundleFromPlan, compilePlanToAutoloop, planFlowOrder, planFromRuleBundle, validatePlanGraph } from '../src/shared/plan-compiler.ts'
import type { AutoloopRules, SuperVerifyConfig } from '../src/shared/protocol.ts'

let failed = 0
const ok = (cond: boolean, label: string): void => {
  if (cond) console.log(`  ✓ ${label}`)
  else { console.error(`  ❌ ${label}`); failed++ }
}

const base: AutoloopRules = {
  sources: { shop: { name: '业务系统' }, github: { name: 'GitHub' } },
  agents: {
    claude: { name: 'Claude Code', worker: 'this-pc', use: 'claude', access: 'edit' },
    hermes: { name: 'Hermes', worker: 'this-pc', use: 'command', command: ['hermes'], access: 'read' }
  },
  rules: [{ name: '早报', when: { cron: '0 8 * * *' }, to: 'claude' }]
}
const verify: SuperVerifyConfig = { enabled: true, commands: ['npm test'] }
const rule = (name: string, over: Record<string, unknown> = {}) => ({
  name, when: { source: 'shop', types: ['order.*'] }, to: 'hermes', cwd: '~/shop', prompt: `处理 ${name}`, ...over
})
const fenced = (v: unknown): string => '```json\n' + JSON.stringify(v, null, 2) + '\n```'

// ===== 1. 解析 =====
console.log('[1] readChainBundleJson')
{
  const doc = readChainBundleJson(JSON.stringify({ rationale: '拆两条', rules: [rule('订单A'), rule('订单B')], verify }))
  ok(doc.rules.length === 2 && doc.rules[0].name === '订单A', '解析 1-5 条规则')
  ok(doc.verify?.enabled === true, 'verify 透传')
  const dup = (() => { try { readChainBundleJson(JSON.stringify({ rules: [rule('同一'), rule('同一')] })); return false } catch (e) { return String((e as Error).message).includes('重复') } })()
  ok(dup, '规则名重复拒绝')
  const tooMany = (() => { try { readChainBundleJson(JSON.stringify({ rules: Array.from({ length: 6 }, (_, i) => rule(`r${i}`)) })); return false } catch (e) { return String((e as Error).message).includes('1-5') } })()
  ok(tooMany, '超过 5 条拒绝')
  const newSource = (() => { try { readChainBundleJson(JSON.stringify({ rules: [rule('a')], sources: { x: { name: '新' } } })); return false } catch (e) { return String((e as Error).message).includes('只引用已有来源') } })()
  ok(newSource, '拒绝在 bundle 里新增来源')
  const newAgent = (() => { try { readChainBundleJson(JSON.stringify({ rules: [rule('a')], agents: { x: { name: '新' } } })); return false } catch (e) { return String((e as Error).message).includes('只引用已有 Agent') } })()
  ok(newAgent, '拒绝在 bundle 里新增 Agent')
  const badKey = (() => { try { readChainBundleJson(JSON.stringify({ rules: [rule('a')], foo: 1 })); return false } catch (e) { return String((e as Error).message).includes('不导入顶层 foo') } })()
  ok(badKey, '未知顶层字段拒绝')
  const halluc = extractBundleReply(fenced({ rules: [{ ...rule('a'), trigger: 'x' }] }))
  ok(!halluc.ok && halluc.error.includes('不认识'), '规则幻觉字段在 AI 摄取层被拒绝')
}

// ===== 2. 合并 =====
console.log('[2] buildBundle')
{
  const built = buildBundle(base, readChainBundleJson(JSON.stringify({ rules: [rule('订单A'), rule('订单B')], verify })))
  ok(built.rules.length === 2 && built.verify?.enabled === true, '合并返回两条规则与 verify')
  const unknownAgent = (() => { try { buildBundle(base, readChainBundleJson(JSON.stringify({ rules: [rule('a', { to: 'nobody' })] }))); return false } catch (e) { return String((e as Error).message).includes('Agent 未登记') } })()
  ok(unknownAgent, '未知 Agent 拒绝')
  const unknownSource = (() => { try { buildBundle(base, readChainBundleJson(JSON.stringify({ rules: [rule('a', { when: { source: 'nope', types: ['x'] } })] }))); return false } catch (e) { return String((e as Error).message).includes('未登记来源') } })()
  ok(unknownSource, '未知来源拒绝')
  const unknownEmit = (() => { try { buildBundle(base, readChainBundleJson(JSON.stringify({ rules: [rule('a', { emits: { source: 'nope', types: ['x'] } })] }))); return false } catch (e) { return String((e as Error).message).includes('回发引用了未登记来源') } })()
  ok(unknownEmit, '未知回发来源拒绝')
  const dupBase = (() => { try { buildBundle(base, readChainBundleJson(JSON.stringify({ rules: [rule('早报')] }))); return false } catch (e) { return String((e as Error).message).includes('已存在') } })()
  ok(dupBase, '与已有规则重名拒绝（不覆盖）')
  const manual = buildBundle(base, readChainBundleJson(JSON.stringify({ rules: [rule('手动', { when: { source: 'schedule', types: ['island-manual-only--'] } })] })))
  ok(manual.rules[0].name === '手动', 'schedule 内置来源允许')
  ok(bundleActivationHint(3).includes('3 条独立规则'), '保存提示如实说明是独立规则')
}

// ===== 3. Plan IR / 编译 =====
console.log('[3] planFromRuleBundle / 编译')
{
  const doc = readChainBundleJson(JSON.stringify({ rules: [rule('订单A'), rule('订单B')], verify }))
  const plan = planFromRuleBundle(doc, { now: 1 })
  ok(plan.graph.entry.length === 2 && plan.graph.exit.length === 2, '每条规则一条独立支路')
  ok(validatePlanGraph(plan).length === 0, '多支路图通过校验')
  ok(planFlowOrder(plan).filter((n) => n.kind === 'agent').length === 2, '两个执行节点')
  const compiled = compilePlanToAutoloop(plan)
  ok(compiled.ok && compiled.rules?.length === 2 && compiled.verify?.enabled === true, '编译回两条规则 + 验证门')
  const noVerify = planFromRuleBundle({ rules: [rule('a')] })
  ok(noVerify.graph.nodes.every((n) => n.kind !== 'evaluator'), '无验证门不生成 evaluator')
  const restored = chainBundleFromPlan(plan)
  ok(restored.ok && restored.rules.length === 2 && restored.verify?.enabled === true, '计划库恢复多规则 Bundle（含验证门）')
  ok(!chainBundleFromPlan({ ...plan, graph: { ...plan.graph, nodes: plan.graph.nodes.filter((n) => n.kind !== 'agent'), entry: ['trigger-0'], exit: ['output-0'] } }).ok, '无执行节点不可恢复')
}

// ===== 4. AI 摄取 =====
console.log('[4] extractBundleReply')
{
  const reply = extractBundleReply(fenced({ rationale: '拆成两条并行处理', rules: [rule('订单A'), rule('订单B')], verify }))
  ok(reply.ok && reply.doc.rules.length === 2 && reply.plan.graph.nodes.length >= 6, '合法 bundle 产出 Plan IR')
  ok(reply.ok && /^[0-9a-f]{8}$/.test(reply.compiledHash), '带编译 hash')
  const one = extractBundleReply(fenced({ rules: [rule('只有一条')] }))
  ok(one.ok && one.doc.rules.length === 1, '单条也允许（不强迫拆）')
  const bad = extractBundleReply(fenced({ rules: [{ ...rule('x'), to: '' }] }))
  ok(!bad.ok && !!bad.error, '缺 Agent 的规则被打回')
  const dup = extractBundleReply(fenced({ rules: [rule('同'), rule('同')] }))
  ok(!dup.ok && dup.error.includes('重复'), '重名规则被打回修复回路')
  const sys = planSystemForBundle('每天晚上检查订单，并行处理两个来源')
  ok(sys.includes('1-5') && sys.includes('不要新增 sources/agents'), 'bundle 系统提示写明边界')
  ok(extractBundleReply('这个需求做不了').ok === false, '非 JSON 回复报错')
}

if (failed) {
  console.error(`\n${failed} 项断言失败`)
  process.exitCode = 1
} else {
  console.log('\n✓ 多规则 Plan Bundle 全部通过')
}
