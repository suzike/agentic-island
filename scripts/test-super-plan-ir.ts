// 循环平台 v2 Plan IR：ChainDoc 兼容适配、图校验、编译、确定性 hash、Plan Store 版本库。
// 纯逻辑 + 临时目录夹具，零网络。被 scripts/run-tests.mjs 自动收集。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  chainDocFromPlan,
  chainDocToCompiled,
  diffPlans,
  compilePlanToAutoloop,
  fnv1a,
  formatPlanDiagnostics,
  planFlowOrder,
  planFromChainDoc,
  planHash,
  planSlug,
  stableStringify,
  validatePlanGraph
} from '../src/shared/plan-compiler.ts'
import { PlanStore } from '../src/main/super/orchestration/plan-store.ts'
import { PlanBindingStore } from '../src/main/super/orchestration/plan-bindings.ts'
import type { OrchestrationPlan, PlanNode } from '../src/shared/super-orchestration.ts'
import type { AutoloopRuleDef, SuperVerifyConfig } from '../src/shared/protocol.ts'

const root = mkdtempSync(join(tmpdir(), 'island-plan-'))
let failed = 0
const ok = (cond: boolean, label: string): void => {
  if (cond) console.log(`  ✓ ${label}`)
  else { console.error(`  ❌ ${label}`); failed++ }
}

const rule = (over: Partial<AutoloopRuleDef> = {}): AutoloopRuleDef => ({
  name: '夜间回归守夜',
  when: { cron: '0 22 * * *' },
  to: 'claude',
  cwd: '~/code/app',
  prompt: '检查两份回归报告，按提交号汇合；缺报告或版本不一致时提问。',
  ...over
})
const verify: SuperVerifyConfig = { enabled: true, commands: ['npm run typecheck'], timeoutMs: 120000 }

const run = async (): Promise<void> => {
  // ===== 1. 基础纯函数 =====
  console.log('[1] 纯函数（slug/stableStringify/fnv1a）')
  ok(planSlug('夜间 回归-守夜!') === 'plan', '纯中文名回退 plan（id 只允许 ASCII）')
  ok(planSlug('Nightly Regression!!') === 'nightly-regression', 'ASCII 名折叠为 kebab')
  ok(stableStringify({ b: 1, a: { d: 2, c: 3 } }) === '{"a":{"c":3,"d":2},"b":1}', '键排序稳定序列化')
  ok(fnv1a('abc') === fnv1a('abc') && fnv1a('abc') !== fnv1a('abd'), 'FNV 确定且敏感')

  // ===== 2. ChainDoc → Plan =====
  console.log('[2] ChainDoc → Plan 兼容形态')
  const { plan, compiled, artifact } = chainDocToCompiled({ doc: { rules: [rule()], verify }, planId: 'nightly', goal: '每晚检查两份报告' })
  const kinds = plan.graph.nodes.map((n) => n.kind)
  ok(kinds.join(',') === 'trigger,agent,evaluator,output', '节点为 trigger→agent→evaluator→output')
  ok(plan.graph.entry.join() === 'trigger' && plan.graph.exit.join() === 'output', '入口/出口正确')
  ok(plan.graph.nodes.find((n) => n.kind === 'agent')?.executor?.agentId === 'claude', '执行节点记录执行器（Inspector 不再显示未声明）')
  ok(plan.graph.edges.length === 3, '三条边')
  ok(planFlowOrder(plan).map((n) => n.id).join(',') === 'trigger,agent,evaluator,output', '展示顺序按入口 BFS（不依赖节点数组手写顺序）')
  ok(plan.intent.goal === '每晚检查两份报告', '目标写入 intent')
  ok(plan.evaluation.checks.some((c) => c.kind === 'command') && plan.evaluation.checks.some((c) => c.kind === 'git'), '验证门展开为 command + git 检查')
  ok(plan.policy.trust === 'suggest' && plan.policy.approval === 'dangerous', '默认策略保守（suggest/dangerous）')
  ok(compiled.ok && compiled.rules?.length === 1 && compiled.rules[0].name === '夜间回归守夜', '编译回一条规则')
  ok(compiled.verify?.enabled === true && compiled.verify.commands[0] === 'npm run typecheck', '验证门随编译产物带出')
  ok(artifact?.hash === compiled.hash, 'artifact hash 与编译 hash 一致')
  ok(validatePlanGraph(plan).length === 0, '兼容形态通过图校验')
  // 纯中文规则名不能共用同一个 planId（否则不同规则的 revision 会挤进同一条计划）
  const zhA = planFromChainDoc({ rules: [rule({ name: '回归守夜' })] })
  const zhB = planFromChainDoc({ rules: [rule({ name: '需求雷达' })] })
  ok(zhA.id !== zhB.id, '中文规则名生成不同 planId')
  ok(/^compat-plan-[0-9a-f]{6}$/.test(zhA.id), '中文名补规则名 hash 后缀')
  const back = chainDocFromPlan(plan)
  ok(back.ok && back.doc.rules[0].name === rule().name && back.doc.rules[0].prompt === rule().prompt, 'Plan → ChainDoc 往返保持规则内容')
  ok(back.ok && back.doc.verify?.commands[0] === 'npm run typecheck', '往返带回验证门')
  const multiAgent: OrchestrationPlan = {
    ...plan,
    graph: {
      ...plan.graph,
      nodes: [...plan.graph.nodes, { id: 'agent2', label: '第二执行者', kind: 'agent', params: { rule: rule({ name: '另一条' }) } }],
      edges: [...plan.graph.edges, { id: 'e2', from: 'trigger', to: 'agent2' }]
    }
  }
  ok(!chainDocFromPlan(multiAgent).ok, '多执行节点计划不能伪装成单规则恢复')

  // 手动触发 / 无验证门
  const manual = planFromChainDoc({ rules: [rule({ when: { source: 'schedule', types: ['island-manual-only--'] } })] })
  ok(manual.graph.nodes.every((n) => n.kind !== 'evaluator'), '无验证门时不生成 evaluator 节点')
  ok(compilePlanToAutoloop(manual).ok, '无验证门计划可编译')

  // ===== 3. 图校验 =====
  console.log('[3] 图校验（可达性/环/loop 上限/重复 id）')
  const broken = (nodes: PlanNode[], edges: OrchestrationPlan['graph']['edges']): OrchestrationPlan => ({ ...plan, graph: { ...plan.graph, nodes, edges } })
  const dup = broken([...plan.graph.nodes, { id: 'agent', label: 'dup', kind: 'output', params: {} }], plan.graph.edges)
  ok(validatePlanGraph(dup).some((d) => d.code === 'node-dup'), '重复节点 id 报错')
  const missingEdge = broken(plan.graph.nodes, [...plan.graph.edges, { id: 'bad', from: 'nope', to: 'agent' }])
  ok(validatePlanGraph(missingEdge).some((d) => d.code === 'edge-endpoint'), '边指向不存在节点报错')
  const unreachable = broken([...plan.graph.nodes, { id: 'orphan', label: '孤儿', kind: 'output', params: {} }], plan.graph.edges)
  ok(validatePlanGraph(unreachable).some((d) => d.code === 'unreachable' && d.nodeId === 'orphan'), '不可达节点报错')
  const cycle = broken(
    [...plan.graph.nodes, { id: 'a', label: 'A', kind: 'agent', params: { rule: rule({ name: 'A' }) } }, { id: 'b', label: 'B', kind: 'output', params: {} }],
    [...plan.graph.edges, { id: 'ea', from: 'agent', to: 'a' }, { id: 'eb', from: 'a', to: 'b' }, { id: 'ec', from: 'b', to: 'a' }]
  )
  ok(validatePlanGraph(cycle).some((d) => d.code === 'graph-cycle'), '无 loop 节点的环报错')
  const loopNoLimit = broken(
    [...plan.graph.nodes, { id: 'lp', label: '循环', kind: 'loop', params: {} }],
    [...plan.graph.edges, { id: 'el', from: 'agent', to: 'lp' }, { id: 'el2', from: 'lp', to: 'agent' }]
  )
  ok(validatePlanGraph(loopNoLimit).some((d) => d.code === 'loop-limit'), 'loop 缺 maxIterations 报错')
  const loopOk = broken(
    [...plan.graph.nodes, { id: 'lp', label: '循环', kind: 'loop', params: { maxIterations: 3 } }],
    [...plan.graph.edges, { id: 'el', from: 'agent', to: 'lp' }, { id: 'el2', from: 'lp', to: 'agent' }]
  )
  ok(!validatePlanGraph(loopOk).some((d) => d.code === 'graph-cycle' || d.code === 'loop-limit'), '有上限的 loop 环允许')

  // ===== 4. 编译器边界 =====
  console.log('[4] 编译器边界（unsupported / 缺触发 / 重复规则）')
  const withBranch = broken([...plan.graph.nodes, { id: 'br', label: '分支', kind: 'branch', params: {} }], [...plan.graph.edges, { id: 'ebr', from: 'agent', to: 'br' }])
  const br = compilePlanToAutoloop(withBranch)
  ok(!br.ok && br.diagnostics.some((d) => d.severity === 'unsupported' && d.nodeId === 'br'), 'branch 节点显式 unsupported（不静默扁平化）')
  const unknownKind = broken(
    [...plan.graph.nodes, { id: 'ck', label: '未来节点', kind: 'checkpoint' as never, params: {} }],
    [...plan.graph.edges, { id: 'eck1', from: 'agent', to: 'ck' }, { id: 'eck2', from: 'ck', to: 'output' }]
  )
  ok(!compilePlanToAutoloop(unknownKind).ok, '未知节点类型（checkpoint）按白名单拒绝')
  const condEdge = broken(plan.graph.nodes, plan.graph.edges.map((e) => e.id === 'e-agent-evaluator' ? { ...e, when: { kind: 'always' as const } } : e))
  const cond = compilePlanToAutoloop(condEdge)
  ok(!cond.ok && cond.diagnostics.some((d) => d.code === 'unsupported-edge-condition'), '带条件/汇合的边显式拒绝（不静默当无条件执行）')
  const noTrigger = broken(plan.graph.nodes, plan.graph.edges.filter((e) => e.to !== 'agent'))
  ok(!compilePlanToAutoloop(noTrigger).ok, '缺触发节点的计划不可编译')
  const dupRulePlan = broken(
    [...plan.graph.nodes, { id: 'agent2', label: 'again', kind: 'agent', params: { rule: rule() } }],
    [...plan.graph.edges, { id: 'e0', from: 'trigger', to: 'agent2' }]
  )
  ok(compilePlanToAutoloop(dupRulePlan).diagnostics.some((d) => d.code === 'rule-dup'), '重复规则名报错')
  ok(formatPlanDiagnostics(br.diagnostics).includes('分支'), '诊断可压成人话给修复回路')

  // ===== 5. hash 确定性 =====
  console.log('[5] hash 确定性')
  const p1 = planFromChainDoc({ rules: [rule()], verify }, { planId: 'h1', now: 1 })
  const p2 = planFromChainDoc({ rules: [rule()], verify }, { planId: 'h1', now: 1 })
  ok(planHash(p1) === planHash(p2), '同输入同 hash')
  ok(planHash(p1) !== planHash({ ...p1, title: '改标题' }), '内容变化 hash 变化')
  ok(planHash(p1) === planHash({ ...p1, compiledArtifacts: [{ target: 'autoloop-rules', rules: [rule()], hash: 'x' }] }), '编译产物不参与计划 hash（防自引用）')
  const d0 = diffPlans(p1, p1)
  ok(d0.added.length === 0 && d0.removed.length === 0 && d0.ruleChanged.length === 0 && d0.policyChanged.length === 0, '同版本零差异')
  const p2diff = planFromChainDoc({ rules: [rule({ prompt: '改过的提示词' })], verify }, { planId: 'h1', now: 1 })
  const d1 = diffPlans(p1, p2diff)
  ok(d1.ruleChanged.includes('夜间回归守夜') && d1.added.length === 0, '同名规则内容变化被识别')
  const d2 = diffPlans(p1, { ...p1, policy: { ...p1.policy, approval: 'always' } })
  ok(d2.policyChanged.includes('执行策略'), '策略变化被识别')
  const d3 = diffPlans(p1, { ...p1, graph: { ...p1.graph, nodes: [...p1.graph.nodes, { id: 'extra', label: '新增', kind: 'output', params: {} }] } })
  ok(d3.added.includes('新增'), '新增节点被识别')

  // ===== 6. Plan Store =====
  console.log('[6] Plan Store（revision/manifest/幂等/拒绝覆盖/裁剪）')
  const storeRoot = join(root, 'plans')
  const store = new PlanStore(storeRoot, () => 1000)
  const rev1: OrchestrationPlan = { ...planFromChainDoc({ rules: [rule()], verify }, { planId: 'nightly', now: 1000 }), revision: 1 }
  const s1 = await store.save(rev1, planHash(rev1))
  ok(s1.ok && s1.created && s1.hash === planHash(rev1), '保存 revision 1 并读回核对 hash')
  ok(existsSync(join(storeRoot, 'nightly', 'manifest.json')) && existsSync(join(storeRoot, 'nightly', 'revisions', '1', 'plan.json')), 'manifest 与 revision 文件落盘')
  const s1again = await store.save(rev1, planHash(rev1))
  ok(s1again.ok && !s1again.created, '同 revision 同内容幂等')
  const s1conflict = await store.save({ ...rev1, title: '另一份内容' }, planHash({ ...rev1, title: '另一份内容' }))
  ok(!s1conflict.ok && s1conflict.error.includes('不可复用'), '同 revision 异内容拒绝覆盖')
  const rev2: OrchestrationPlan = { ...planFromChainDoc({ rules: [rule({ prompt: '第二版' })], verify }, { planId: 'nightly', now: 2000 }), revision: 2 }
  const s2 = await store.save(rev2, planHash(rev2))
  ok(s2.ok && s2.manifest.latestRevision === 2, 'revision 2 更新 manifest 最新版')
  const listed = await store.list()
  ok(listed.length === 1 && listed[0].planId === 'nightly' && listed[0].revisions.length === 2, '列表含两版')
  const got2 = await store.get('nightly')
  ok(got2.ok && got2.plan.revision === 2 && got2.hash === planHash(rev2), 'get 默认最新版且 hash 一致')
  const got1 = await store.get('nightly', 1)
  ok(got1.ok && got1.plan.revision === 1, '按 revision 取旧版')
  ok(!(await store.get('missing')).ok, '不存在的计划报错')
  const marked = await store.mark('nightly', 2, 'saved')
  ok(marked.ok && marked.manifest.revisions.find((r) => r.revision === 2)?.state === 'saved', 'mark 推进版本状态（候选 → 已保存）')
  const listedState = (await store.list())[0]
  ok(listedState.revisions.find((r) => r.revision === 2)?.state === 'saved', '列表摘要携带版本状态')
  const deployed = await store.mark('nightly', 2, 'deployed', { ruleNames: ['夜间回归守夜', '需求雷达'] })
  ok(deployed.ok && deployed.manifest.revisions.find((r) => r.revision === 2)?.state === 'deployed', '部署状态落库')
  ok(deployed.manifest.revisions.find((r) => r.revision === 2)?.ruleNames?.length === 2, '部署记录覆盖规则名（回滚审计）')
  ok(typeof deployed.manifest.revisions.find((r) => r.revision === 2)?.deployedAt === 'number', '部署时间落库')
  ok((await store.mark('nightly', 1, 'candidate')).ok, '状态可回退（如重新打开为候选审阅）')
  ok(!(await store.mark('nightly', 99, 'saved')).ok, '不存在的 revision 拒绝推进状态')
  ok(!(await store.save({ ...rev1, id: 'BAD ID' }, planHash(rev1))).ok, '非法 planId 拒绝')
  ok(!(await store.save({ ...rev1, revision: 0 }, planHash(rev1))).ok, '非法 revision 拒绝')

  // 裁剪：连续写 22 版，只保留最近 20 版（旧目录尽力清理）
  for (let i = 3; i <= 22; i++) {
    const p: OrchestrationPlan = { ...planFromChainDoc({ rules: [rule({ prompt: `v${i}` })], verify }, { planId: 'prune', now: 1000 + i }), revision: i }
    const r = await store.save(p, planHash(p))
    if (!r.ok) { failed++; console.error(`  保存 revision ${i} 失败：${r.error}`) }
  }
  const pruneManifest = JSON.parse(readFileSync(join(storeRoot, 'prune', 'manifest.json'), 'utf8')) as { revisions: { revision: number }[] }
  ok(pruneManifest.revisions.length === 20 && pruneManifest.revisions[0].revision === 3, 'manifest 只保留最近 20 版')
  const pruneRevs = readdirSync(join(storeRoot, 'prune', 'revisions')).map(Number).sort((a, b) => a - b)
  ok(!pruneRevs.includes(1) && pruneRevs.includes(22), '旧 revision 目录被清理、最新保留')
  // 已部署版本即使超出 20 版也不能被裁剪（规则绑定/回滚仍可能引用）
  const keep1: OrchestrationPlan = { ...planFromChainDoc({ rules: [rule({ prompt: '部署版' })], verify }, { planId: 'keep-deployed', now: 4000 }), revision: 1 }
  ok((await store.save(keep1, planHash(keep1))).ok, '裁剪夹具：部署版落盘')
  ok((await store.mark('keep-deployed', 1, 'deployed', { ruleNames: ['夜间回归守夜'] })).ok, '裁剪夹具：标记已部署')
  for (let i = 2; i <= 22; i++) {
    const p: OrchestrationPlan = { ...planFromChainDoc({ rules: [rule({ prompt: `k${i}` })], verify }, { planId: 'keep-deployed', now: 4000 + i }), revision: i }
    const r = await store.save(p, planHash(p))
    if (!r.ok) { failed++; console.error(`  保存 keep revision ${i} 失败：${r.error}`) }
  }
  const keepManifest = JSON.parse(readFileSync(join(storeRoot, 'keep-deployed', 'manifest.json'), 'utf8')) as { revisions: { revision: number; state?: string }[] }
  ok(keepManifest.revisions.some((r) => r.revision === 1 && r.state === 'deployed'), '已部署 revision 不被裁剪（manifest）')
  ok(existsSync(join(storeRoot, 'keep-deployed', 'revisions', '1', 'plan.json')), '已部署 revision 内容仍在磁盘')

  // ===== 7. 规则 → 计划版本绑定 =====
  console.log('[7] PlanBindingStore（规则绑定计划版本）')
  const bindFile = join(root, 'plan-bindings.json')
  const bindings = new PlanBindingStore(bindFile, () => 9000)
  const b1 = await bindings.bind('夜间回归守夜', 'nightly', 2, 'abcd1234')
  ok(b1.ok && bindings.get('夜间回归守夜')?.revision === 2, '绑定规则 → 计划版本')
  const bindings2 = new PlanBindingStore(bindFile)
  await bindings2.load()
  ok(bindings2.get('夜间回归守夜')?.planId === 'nightly', '重启后绑定仍在（原子落盘读回）')
  await bindings2.bind('夜间回归守夜', 'nightly', 3, 'ef567890')
  ok(bindings2.get('夜间回归守夜')?.revision === 3, '重新保存推进到新 revision')
  ok(!(await bindings2.bind('', 'nightly', 1, 'x')).ok, '空规则名拒绝')
  ok(!(await bindings2.bind('r', 'BAD ID', 1, 'x')).ok, '非法 planId 拒绝')

  if (failed) {
    console.error(`\n${failed} 项断言失败`)
    process.exitCode = 1
  } else {
    console.log('\n✓ Plan IR / 编译器 / Plan Store / 规则绑定 全部通过')
  }
}

run().catch((e) => { console.error(e); process.exitCode = 1 }).finally(() => {
  rmSync(root, { recursive: true, force: true })
})
