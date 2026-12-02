// aiOrchestrator 单测：编排上下文压缩（白名单防泄漏 + when 触发原文 + unrouted 线索 + 12KB 截断标注）、
// 系统提示与 few-shot、回复解析容错、修复回路（假 complete 注入）、修订消息、
// 澄清启发式与澄清 JSON 往返、失败诊断 JSON、触发重叠、complete 超时兜底、
// 场景矩阵（schedule/event/watch/general + 场景适配段）、多轮迭代记忆（history.md ≤4KB）、
// 修订 diff（逐顶层字段）、plan 缺 verify 的默认补齐、AI 幻觉字段严格校验
//（strictPlanIssues 各路径 + 摄取打回修复回路；readChainJson 的 JSON 校对宽容语义不受影响）。
// 全程离线，不调真实模型。
// 运行：node --experimental-strip-types scripts/test-ai-orchestrator.ts

import { PLAN_SYSTEM, buildClarifyUser, buildDiagnoseUser, buildHistoryMd, buildPlanUser, buildRepairUser, buildReviseUser, detectScenario, diffChain, extractClarify, extractDiagnose, extractPlanReply, needsClarification, orchestrationContext, planChain, planSystemFor, strictPlanIssues, triggerOverlap, withDefaultVerify } from '../src/renderer/src/logic/aiOrchestrator.ts'
import type { Complete, CompleteResult, OrchestratorTurn, PackTemplateInfo } from '../src/renderer/src/logic/aiOrchestrator.ts'
import { manualWhen, readChainJson } from '../src/renderer/src/logic/chainComposer.ts'
import type { ChainDoc } from '../src/renderer/src/logic/chainComposer.ts'
import type { AutoloopRules } from '../src/shared/protocol.ts'

let failed = 0
const ok = (cond: boolean, msg: string): void => {
  console.log((cond ? '✓' : '✗') + ' ' + msg)
  if (!cond) failed++
}

// ===== 基座：一份带"密钥脏字段"的现有配置（AutoloopSourceDef 有索引签名，脏字段 TS 也放得进来） =====
const base: AutoloopRules = {
  sources: { local: { name: '本机', sourceKey: 'sk-secret-123' } },
  agents: { claude: { name: 'Claude', use: 'claude', worker: 'main-pc' } },
  rules: [
    { name: '需求雷达', when: { cron: '30 8 * * 1-5' }, to: 'claude', cwd: '~/sim/project' },
    { name: '手动分诊', when: manualWhen(), to: 'claude', cwd: '~/sim/project' },
    { name: '交付闭环', when: { source: 'local', types: ['polarion.write.*'] }, to: 'claude', cwd: '~/sim/project' }
  ]
}
const packs: PackTemplateInfo[] = [
  { id: 'mbd-regression-night', label: '模型回归守夜', desc: '每晚 22:00 · MATLAB 许可证串行 · R2023b 验证预设' },
  { id: 'mbd-polarion-radar', label: 'Polarion 需求变更雷达' }
]

// 一份合法 ChainDoc（含 rationale 的回复用它拼）
const goodDoc = {
  sources: {},
  agents: {},
  rules: [{ name: '夜间回归', when: { cron: '0 22 * * *' }, to: 'claude', cwd: '~/sim/project', prompt: '回归并整理失败日志；修改前先提问。' }],
  verify: { enabled: false, commands: [] as string[] }
}
const fenced = (json: unknown): string => '```json\n' + JSON.stringify(json, null, 2) + '\n```'

// ===== 1) 编排上下文：压缩与白名单 =====
const ctx = orchestrationContext(base, packs)
const parsed = JSON.parse(ctx) as {
  sources: Record<string, { name?: string }>; agents: Record<string, { use?: string; worker?: string }>;
  rules: { name?: string; trigger: string; when?: { cron?: string; source?: string; types?: string[] }; to?: string }[]; packs: { id: string; label: string; desc?: string }[]
}
ok(parsed.sources.local?.name === '本机', '上下文带来源 id 与名称')
ok(parsed.agents.claude?.use === 'claude' && parsed.agents.claude?.worker === 'main-pc', '上下文带 Agent 的 use 与 worker')
ok(parsed.rules.length === 3, '上下文带全部已有规则')
ok(parsed.rules[0].trigger === '定时 30 8 * * 1-5', 'cron 规则触发摘要')
ok(parsed.rules[1].trigger === '仅手动', '手动规则触发摘要（manualWhen 识别为仅手动）')
ok(parsed.rules[2].trigger === '事件 local · polarion.write.*', '事件规则触发摘要')
ok(parsed.rules[0].to === 'claude', '上下文带规则执行者')
ok(parsed.packs[0]?.id === 'mbd-regression-night' && parsed.packs[0].label === '模型回归守夜', '上下文带领域包模板 id/label')
ok(parsed.packs[0].desc?.includes('R2023b') === true, '领域包 desc 一并带出')
ok(!ctx.includes('sourceKey') && !ctx.includes('sk-secret-123'), '塞进 base 的假 sourceKey 字段与值绝不出现在上下文')
ok(!ctx.includes('ownerKey') && !ctx.includes('answerers'), '上下文不含密钥/拍板人等敏感字段')
const emptyCtx = JSON.parse(orchestrationContext({ sources: {}, agents: {}, rules: [] }, [])) as { rules: unknown[]; packs: unknown[] }
ok(Array.isArray(emptyCtx.rules) && emptyCtx.rules.length === 0 && emptyCtx.packs.length === 0, '空配置压成合法空上下文')
ok(parsed.rules[0].when?.cron === '30 8 * * 1-5', '规则摘要带 when 触发原文（cron）')
ok(parsed.rules[2].when?.types?.[0] === 'polarion.write.*', '规则摘要带 when 触发原文（事件模式）')
const hintedParsed = JSON.parse(orchestrationContext(base, packs, {
  unrouted: [{ source: 'local', type: 'polarion.write.done' }, { source: 'local', type: 'sim.fail' }, { source: 'local', type: 'x.y' }, { source: 'local', type: 'x.z' }, { source: 'local', type: 'x.w' }, { source: 'local', type: 'x.v' }, { source: 'local', type: 'x.u' }, { source: 'local', type: 'x.t' }, { source: 'local', type: 'x.s' }, { source: 'local', type: 'x.r' }],
  recentRuleTriggers: ['需求雷达', '   ', '交付闭环']
})) as { unroutedEvents?: { source: string; type: string }[]; recentRuleTriggers?: string[] }
ok(hintedParsed.unroutedEvents?.length === 8, 'unrouted 超额裁到 8 条')
ok(hintedParsed.unroutedEvents?.[0]?.source === 'local' && hintedParsed.unroutedEvents?.[0]?.type === 'polarion.write.done', 'unroutedEvents 带来源与类型原文')
ok(JSON.stringify(hintedParsed.recentRuleTriggers) === JSON.stringify(['需求雷达', '交付闭环']), 'recentRuleTriggers 带入且空白项被丢弃')
const noHintParsed = JSON.parse(orchestrationContext(base, packs, {})) as { unroutedEvents?: unknown; recentRuleTriggers?: unknown }
ok(!('unroutedEvents' in noHintParsed) && !('recentRuleTriggers' in noHintParsed), '无线索时不带 unrouted/recent 空字段')

// ===== 1b) 上下文 12KB 预算：超限只砍规则摘要段并显式标注 =====
const bigName = '规则名占位'.repeat(16) // 80 个汉字 → 单条摘要约 300+ 字节
const bigBase: AutoloopRules = {
  sources: base.sources, agents: base.agents,
  rules: Array.from({ length: 120 }, (_, i) => ({ name: `${bigName}${i}`, when: { cron: '0 8 * * *' }, to: 'claude' }))
}
const bigCtx = orchestrationContext(bigBase, packs)
ok(bigCtx.includes('（已截断）'), '超 12KB 的上下文截断规则摘要并加「（已截断）」标注')
const bigParsed = JSON.parse(bigCtx) as { rules: { name?: string }[]; sources?: Record<string, unknown>; packs: unknown[] }
ok(bigParsed.rules.length < 120 && bigParsed.rules.length > 0, `截断后规则摘要少于全部（保留 ${bigParsed.rules.length}/120 条）`)
ok(bigParsed.sources?.local !== undefined, '截断不伤 sources 段')
ok(bigParsed.packs.length === 2, '截断不伤 packs 段')
ok(!orchestrationContext(base, packs).includes('（已截断）'), '正常体量不出现截断标注')

// ===== 2) 系统提示与 few-shot =====
ok(PLAN_SYSTEM.includes(JSON.stringify(manualWhen())), '系统提示含 manualWhen 的精确形状')
ok(PLAN_SYSTEM.includes('仅手动') && PLAN_SYSTEM.includes('默认优先'), '系统提示让 AI 优先选仅手动起步')
ok(PLAN_SYSTEM.includes('五段 cron'), '系统提示给出 cron 五段约束')
ok(PLAN_SYSTEM.includes('```json') && PLAN_SYSTEM.includes('一个'), '系统提示要求只输出一个 json 代码块')
ok(PLAN_SYSTEM.includes('rationale') && PLAN_SYSTEM.includes('≤80字'), '系统提示要求 rationale ≤80 字')
ok(PLAN_SYSTEM.includes('worker') && PLAN_SYSTEM.includes('绝不编造'), '系统提示约束 worker 必须真实存在')
ok(PLAN_SYSTEM.includes('~/') && PLAN_SYSTEM.includes('绝对路径'), '系统提示约束 cwd 形状')
ok(PLAN_SYSTEM.includes('git 证据'), '系统提示说明 verify.commands 可留空只取 git 证据')
ok(PLAN_SYSTEM.includes('只写引用 id'), '系统提示说明已有资源只写引用')
ok(PLAN_SYSTEM.includes('前缀通配重叠') || PLAN_SYSTEM.includes('前缀重叠'), '系统提示提醒 AI 避开已有触发的前缀重叠')

const planUser = buildPlanUser('每晚十一点帮我把仿真回归跑一遍，失败第二天早上告诉我', ctx)
ok(planUser.includes('每晚十一点帮我把仿真回归跑一遍'), '用户消息含诉求原文')
ok(planUser.includes(ctx), '用户消息含上下文 JSON')
ok(planUser.includes('when') && planUser.includes('unroutedEvents') && planUser.includes('recentRuleTriggers'), '用户消息解释 when 原文与 unrouted/recent 线索')
const exampleBlocks = [...planUser.matchAll(/```json\n([\s\S]*?)```/g)].map(m => m[1])
ok(exampleBlocks.length === 3, `用户消息恰含三条 few-shot 范例（实际 ${exampleBlocks.length} 条）`)
ok(exampleBlocks.every(b => { try { readChainJson(b); return true } catch { return false } }), '三条范例全部能通过 readChainJson 校验')
ok(planUser.includes('模型回归守夜') && planUser.includes('需求交付闭环') && planUser.includes('仿真失败分诊'), '范例来自 mbd 包三模板')

// ===== 3) 回复解析 =====
const replyGood = `好的，方案如下。\n${fenced({ rationale: '夜间定时回归，引用已有 Agent，验证门先关。', ...goodDoc })}\n请查收。`
const parsedGood = extractPlanReply(replyGood)
ok(parsedGood.ok && parsedGood.doc.rules[0].name === '夜间回归', '围栏 + 前后缀文本下解析出合法 doc')
ok(parsedGood.ok && parsedGood.rationale === '夜间定时回归，引用已有 Agent，验证门先关。', 'rationale 原样提出')
ok(parsedGood.ok && !('rationale' in (parsedGood.doc as unknown as Record<string, unknown>)), 'rationale 在校验前被剥掉，不进 ChainDoc')
ok(parsedGood.ok && parsedGood.doc.verify?.commands.length === 0, '空 commands 的 verify 原样保留')
ok(parsedGood.ok && parsedGood.plan?.schemaVersion === 1 && parsedGood.plan.graph.nodes.some(n => n.kind === 'agent'), '合法候选同时产出 Plan IR（计划是岛侧真相）')
ok(parsedGood.ok && /^[0-9a-f]{8}$/.test(parsedGood.compiledHash || ''), '合法候选带编译 hash（供 revision/审批追溯）')

const bareReply = JSON.stringify({ rationale: '直接给 JSON', ...goodDoc })
ok(extractPlanReply(bareReply).ok, '无围栏裸 JSON 也能解析')

const decoyReply = '先看这个{不是 JSON 的花括号}再给你结论\n' + fenced({ rationale: '绕过诱饵', ...goodDoc }) + '\n尾注 {也没有内容}'
ok(extractPlanReply(decoyReply).ok && extractPlanReply(decoyReply).rationale === '绕过诱饵', '前后缀里非 JSON 的平衡花括号被跳过')

const twoRules = { sources: {}, agents: {}, rules: [...goodDoc.rules, ...goodDoc.rules] }
const parsedTwo = extractPlanReply(fenced(twoRules))
ok(!parsedTwo.ok && parsedTwo.error.includes('一次只编排一条规则'), 'readChainJson 中文校验错误原样带出（rules 两条）')
const unknownKey = extractPlanReply(fenced({ foo: 1, ...goodDoc }))
ok(!unknownKey.ok && unknownKey.error.includes('链路不导入顶层 foo'), '未知顶层字段的中文错误原样带出')
const badJson = extractPlanReply('```json\n{sources: ,}\n```')
ok(!badJson.ok && badJson.error.includes('JSON 解析失败'), '平衡但非法的 JSON 给出解析失败错误')
ok(!extractPlanReply('{"sources": {},').ok, '截断未闭合的输入不产出候选')
const noJson = extractPlanReply('这个需求我做不了，请你换个说法。')
ok(!noJson.ok && noJson.error.includes('没有找到 JSON'), '无 JSON 回复报「没有找到 JSON」')

// ===== 4) 修复与修订消息 =====
const prevBad = JSON.stringify({ rationale: 'x', sources: {}, agents: {}, rules: [{ name: '夜间回归', when: {}, to: 'claude' }] })
const repairMsg = buildRepairUser(prevBad, 'rules[0].when.cron：请填写五段 cron')
ok(repairMsg.includes(prevBad), '修复消息含上一版 JSON 原文')
ok(repairMsg.includes('rules[0].when.cron：请填写五段 cron'), '修复消息含校验错误原文')
ok(repairMsg.includes('只修错误') && repairMsg.includes('其余内容一律不动'), '修复消息约束只修错误不动其余')

const reviseMsg = buildReviseUser(JSON.stringify(goodDoc, null, 2), '改成每天早上八点跑，跑完给我发一张卡', ctx)
ok(reviseMsg.includes('"夜间回归"'), '修订消息含当前编排 JSON')
ok(reviseMsg.includes('改成每天早上八点跑，跑完给我发一张卡'), '修订消息含用户问题原文')
ok(reviseMsg.includes(ctx), '修订消息含编排上下文')
ok(reviseMsg.includes('未涉及的字段保持不变') && reviseMsg.includes('修订说明'), '修订消息要求保持未涉及字段并给修订说明')
ok(extractPlanReply(fenced({ rationale: '改为早八定时', ...goodDoc, rules: [{ ...goodDoc.rules[0], when: { cron: '0 8 * * *' } }] })).ok, '修订回复走同一个 extractPlanReply 可解析')

// ===== 5) planChain 完整流程（假 complete 注入） =====
const recorded: { system: string; user: string }[] = []
const completeOnce = (reply: CompleteResult, after?: () => CompleteResult): { complete: Complete; calls: () => number } => {
  let n = 0
  return {
    complete: async (system, user) => {
      n++
      recorded.push({ system, user })
      if (n === 1) return reply
      return after ? after() : reply
    },
    calls: () => n
  }
}

const happy = completeOnce({ ok: true, text: replyGood })
const happyOut = await planChain({ requirement: '夜间自动回归', base, packTemplates: packs, complete: happy.complete })
ok(happyOut.ok && happyOut.repairs === 0, `一次成功：repairs=0（${JSON.stringify(happyOut)}）`)
ok(happyOut.ok && happyOut.rationale.includes('夜间定时回归'), '成功结果带 rationale')
ok(happyOut.ok && happyOut.doc.rules[0].name === '夜间回归', '成功结果 doc 是校验过的 ChainDoc')
ok(happy.calls() === 1, '一次成功只调一次模型')
ok(recorded[0].system === PLAN_SYSTEM, '模型首条调用收到 PLAN_SYSTEM')
ok(recorded[0].user.includes('夜间自动回归') && recorded[0].user.includes(ctx), '模型首条调用含诉求与上下文')

const repairRun = completeOnce(
  { ok: true, text: fenced({ rationale: '验证命令放错了位置', sources: {}, agents: {}, rules: [{ name: '夜间回归', when: { cron: '0 22 * * *' }, to: 'claude', cwd: '~/', commands: ['npm test'] }] }) },
  () => ({ ok: true, text: replyGood })
)
const repairOut = await planChain({ requirement: '夜间自动回归', base, packTemplates: packs, complete: repairRun.complete })
ok(repairOut.ok && repairOut.repairs === 1, '第二轮修复收敛：repairs=1')
ok(repairRun.calls() === 2, '修复收敛总共调用两次模型')
ok(recorded[1].user.includes(ctx) && !recorded[1].user.includes('只修错误'), '首轮消息是诉求+上下文，不带修复指令')
ok(recorded[2].user.includes('rules[0].commands 不属于中台'), '修复消息带校验错误原文')
ok(recorded[2].user.includes('"commands": [') && recorded[2].user.includes('"npm test"'), '修复消息带上一版坏 JSON')
ok(recorded[2].user.includes('只修错误'), '修复消息带修复指令')
ok(recorded[2].system === PLAN_SYSTEM, '修复轮沿用同一系统提示')

const exhausted = completeOnce({ ok: true, text: fenced(twoRules) })
const exhaustedOut = await planChain({ requirement: '夜间自动回归', base, packTemplates: packs, complete: exhausted.complete })
ok(!exhaustedOut.ok && exhaustedOut.attempts === 3, `两轮修复耗尽：attempts=3（${JSON.stringify(exhaustedOut)}）`)
ok(!exhaustedOut.ok && exhaustedOut.error.includes('一次只编排一条规则'), '耗尽后返回最后一次校验错误原文')
ok(exhausted.calls() === 3, '耗尽路径恰好调用三次模型')

const transport = completeOnce({ ok: false, error: '中台不可达' })
const transportOut = await planChain({ requirement: '夜间自动回归', base, packTemplates: packs, complete: transport.complete })
ok(!transportOut.ok && transportOut.error === '中台不可达' && transportOut.attempts === 1, '模型调用失败直接短路并透传错误')

const blank = completeOnce({ ok: true, text: '   ' })
const blankOut = await planChain({ requirement: '夜间自动回归', base, packTemplates: packs, complete: blank.complete })
ok(!blankOut.ok && blankOut.error.includes('空回复') && blankOut.attempts === 1, '空回复按失败处理且不再修复')

// ===== 6) 澄清启发式：命中与不误伤 =====
ok(JSON.stringify(needsClarification('把这个弄一下', base)) === JSON.stringify(['trigger', 'cwd', 'target']), '三缺齐全的模糊诉求报全部澄清维度')
ok(JSON.stringify(needsClarification('   ', base)) === JSON.stringify(['trigger', 'cwd', 'target']), '空白诉求等同全缺')
ok(JSON.stringify(needsClarification('每天早上 9 点检查仿真回归', base)) === JSON.stringify(['cwd']), '「每天/9 点」命中触发、动词命中内容，只缺目录')
ok(JSON.stringify(needsClarification('cron 0 22 * * * 跑回归并汇总', base)) === JSON.stringify(['cwd']), '「cron」命中触发，只缺目录')
ok(JSON.stringify(needsClarification('收到 polarion.write 事件就分诊失败用例', base)) === JSON.stringify(['cwd']), '「收到/事件」命中事件触发，不误报触发不明')
ok(JSON.stringify(needsClarification('每天在 ~/sim/project 目录里跑测试', base)) === JSON.stringify([]), '触发/目录/内容都齐的诉求不触发澄清')
ok(JSON.stringify(needsClarification('在 E:\\proj 目录生成报告', base)) === JSON.stringify(['trigger']), '「目录/E:\\」命中目录、动词命中内容，只缺触发')
ok(needsClarification('有动静就在 ~/proj 整理归档', base).includes('trigger'), '没有时间词也没有事件词时触发方式报缺')
ok(!needsClarification('本机 一有动静就在 ~/proj 整理归档', base).includes('trigger'), '提到已有来源展示名「本机」即视为触发已明确')
ok(!needsClarification('每周巡检 repo 工作目录', base).includes('cwd'), '「repo/工作目录」等路径线索词不误报目录不明')

// ===== 7) 澄清消息与澄清 JSON 往返 =====
const clarifyMsg = buildClarifyUser(['trigger', 'cwd'], '把这个弄一下')
ok(clarifyMsg.includes('把这个弄一下'), '澄清消息含诉求原文')
ok(clarifyMsg.includes('trigger') && clarifyMsg.includes('cwd') && !clarifyMsg.includes('具体要执行什么内容'), '澄清消息只覆盖缺失维度')
ok(clarifyMsg.includes('每天早上 9 点'), '澄清消息带本地常识建议值')
ok(buildClarifyUser([], 'x') === '', '没有缺失维度时澄清消息为空')

const clarifyReply = extractClarify(`开场白。\n${fenced({ questions: [{ key: 'trigger', question: '什么时候跑？', options: ['每天早上 9 点', '每小时'] }, { key: 'cwd', question: '在哪个目录？', options: [] }] })}\n收尾。`)
ok(clarifyReply.ok && clarifyReply.questions.length === 2 && clarifyReply.questions[0].key === 'trigger' && clarifyReply.questions[0].options.length === 2, '围栏 + 前后缀下的澄清 JSON 往返')
ok(clarifyReply.ok && clarifyReply.questions[1].question === '在哪个目录？' && clarifyReply.questions[1].options.length === 0, '空建议数组的澄清项原样保留')
const clarifyBadKey = extractClarify(fenced({ questions: [{ key: 'when', question: 'x', options: [] }] }))
ok(!clarifyBadKey.ok && clarifyBadKey.error.includes('只支持'), '非法澄清维度被拒绝并给出支持范围')
const clarifyTrim = extractClarify(fenced({ questions: [{ key: 'trigger', question: 'q', options: ['a', 'b', 'c', 'd'] }, { key: 'trigger', question: '重复项', options: [] }] }))
ok(clarifyTrim.ok && clarifyTrim.questions.length === 1 && clarifyTrim.questions[0].options.length === 3, '建议最多 3 条、同 key 去重')
const clarifyNoQ = extractClarify(fenced({ questions: [{ key: 'cwd', options: ['~/'] }] }))
ok(clarifyNoQ.ok && clarifyNoQ.questions[0].question === '任务在哪个目录下执行？', 'question 缺失回退本地默认问法')
ok(!extractClarify('我想想该怎么问').ok, '澄清回复无 JSON 时报「没有找到 JSON」')
ok(!extractClarify(fenced({ questions: '不是数组' })).ok, 'questions 非数组被拒绝')

// ===== 8) planChain 澄清闸门：命中不调 LLM；补齐后正常规划；默认关闭保持既有行为 =====
const clarifyHold = completeOnce({ ok: true, text: replyGood })
const clarifyOut = await planChain({ requirement: '把这个弄一下', base, packTemplates: packs, complete: clarifyHold.complete, clarify: true })
ok(!clarifyOut.ok && clarifyOut.needInput === true, '诉求缺关键信息时返回 needInput')
ok(!clarifyOut.ok && clarifyOut.needInput === true && clarifyOut.questions.map(q => q.key).join(',') === 'trigger,cwd,target', '澄清问题按 trigger/cwd/target 顺序覆盖全部缺失')
ok(!clarifyOut.ok && clarifyOut.needInput === true && clarifyOut.questions[0].options.join('|') === '每天早上 9 点|每小时|事件触发', '澄清问题带本地常识建议')
ok(clarifyHold.calls() === 0, '澄清命中不消耗模型调用')
ok(!clarifyOut.ok && clarifyOut.attempts === 0 && clarifyOut.error.includes('触发方式'), '澄清结果的错误说明指出缺的维度')

const clarifiedReq = '把这个弄一下（补充：每天早上 9 点触发；目录 ~/sim/project；跑回归并汇总结果）'
const clarifyGo = completeOnce({ ok: true, text: replyGood })
const clarifyGoOut = await planChain({ requirement: clarifiedReq, base, packTemplates: packs, complete: clarifyGo.complete, clarify: true })
ok(clarifyGoOut.ok && clarifyGoOut.repairs === 0, '答案补齐后 clarify 复判通过、正常规划')
ok(clarifyGo.calls() === 1, '补齐后恰好调用一次模型')

const clarifyOff = completeOnce({ ok: true, text: replyGood })
const clarifyOffOut = await planChain({ requirement: '把这个弄一下', base, packTemplates: packs, complete: clarifyOff.complete })
ok(clarifyOffOut.ok && clarifyOffOut.repairs === 0 && clarifyOff.calls() === 1, '不传 clarify（默认 false）时模糊诉求照旧进模型')

// ===== 9) 触发重叠预警 =====
const evDoc = (types: string[]): ChainDoc => readChainJson(JSON.stringify({ sources: {}, agents: {}, rules: [{ name: '候选', when: { source: 'local', types }, to: 'claude', cwd: '~/', prompt: '占位' }] }))
const overlapExact = triggerOverlap(evDoc(['sim.fail']), { ...base, rules: [{ name: '失败分诊', when: { source: 'local', types: ['sim.fail'] }, to: 'claude' }] })
ok(overlapExact.length === 1 && overlapExact[0].rule === '失败分诊' && overlapExact[0].pattern === 'sim.fail' && overlapExact[0].type === 'sim.fail', '精确相等的类型判为重叠并点名规则')
const overlapPrefix = triggerOverlap(evDoc(['polarion.write.done']), base)
ok(overlapPrefix.length === 1 && overlapPrefix[0].rule === '交付闭环' && overlapPrefix[0].pattern === 'polarion.write.*', '候选类型落在已有前缀通配内判为重叠')
const overlapCover = triggerOverlap(evDoc(['polarion.*']), base)
ok(overlapCover.length === 1 && overlapCover[0].pattern === 'polarion.write.*', '更宽的前缀通配覆盖已有模式同样判重叠')
ok(JSON.stringify(triggerOverlap(evDoc(['sim.fail']), base)) === JSON.stringify([]), '类型无关且手动/定时规则不参与时不报重叠')
const cronDoc = readChainJson(JSON.stringify({ sources: {}, agents: {}, rules: [{ name: '定时候选', when: { cron: '0 22 * * *' }, to: 'claude', cwd: '~/' }] }))
ok(JSON.stringify(triggerOverlap(cronDoc, base)) === JSON.stringify([]), '候选本身是定时触发时不做事件重叠预警')

// ===== 10) complete 超时兜底：超时进修复回路原样重发，预算耗尽才报错 =====
const sentUsers: string[] = []
let hangCalls = 0
const hangThenGood: Complete = async (system, user) => {
  hangCalls++
  sentUsers.push(user)
  if (hangCalls === 1) return new Promise<CompleteResult>(() => { /* 悬挂：模拟模型不回 */ })
  recorded.push({ system, user })
  return { ok: true, text: replyGood }
}
const hangOut = await planChain({ requirement: '夜间自动回归', base, packTemplates: packs, complete: hangThenGood, llmTimeoutMs: 40 })
ok(hangOut.ok && hangOut.repairs === 1, '首次超时按传输失败进修复回路并重发')
ok(hangCalls === 2 && hangOut.ok && hangOut.doc.rules[0].name === '夜间回归', '超时重发后第二次成功拿到编排')
ok(sentUsers.length === 2 && sentUsers[0] === sentUsers[1], '超时重发的是同一条消息（未丢上下文）')

const alwaysHang: Complete = async () => new Promise<CompleteResult>(() => { /* 永远悬挂 */ })
const exhaustT0 = Date.now()
const timeoutExhausted = await planChain({ requirement: '夜间自动回归', base, packTemplates: packs, complete: alwaysHang, llmTimeoutMs: 30 })
ok(!timeoutExhausted.ok && timeoutExhausted.error.includes('超时') && timeoutExhausted.attempts === 3, '超时耗尽修复预算后报「超时」错误')
ok(Date.now() - exhaustT0 < 5000, '超时兜底真的会中断，调用不会悬挂整个流程')

// ===== 11) 失败诊断：消息拼装与诊断 JSON 往返 =====
const diagMsg = buildDiagnoseUser(JSON.stringify(goodDoc, null, 2), { outcome: '保存后被验证门拦下', error: 'verify.commands：npm test 不可用', summary: '跑了 2 轮，git 无改动' })
ok(diagMsg.includes('"夜间回归"'), '诊断消息含当前编排 JSON')
ok(diagMsg.includes('verify.commands：npm test 不可用'), '诊断消息含失败信息原文')
ok(diagMsg.includes('git 无改动'), '诊断消息含运行小结')
ok(diagMsg.includes('≤120字') && diagMsg.includes('≤160字'), '诊断消息声明字段字数上限')

const diagGood = extractDiagnose(`结论如下。\n${fenced({ diagnosis: '失'.repeat(150), suggestion: '议'.repeat(200), reviseHint: '改'.repeat(150) })}\n仅供参考。`)
ok(diagGood.ok && diagGood.diagnosis.length === 120 && diagGood.suggestion.length === 160, 'diagnosis/suggestion 按 ≤120/≤160 截断')
ok(diagGood.ok && diagGood.reviseHint === '改'.repeat(120), 'reviseHint 保留并截到 120 字')
const diagNoHint = extractDiagnose(fenced({ diagnosis: '原因是超时', suggestion: '重试一次即可' }))
ok(diagNoHint.ok && !('reviseHint' in diagNoHint), '无 reviseHint 时不产出该字段')
ok(!extractDiagnose(fenced({ diagnosis: '', suggestion: '只有建议' })).ok, 'diagnosis 为空时拒绝')
ok(!extractDiagnose(fenced({ diagnosis: '只有诊断' })).ok, '缺 suggestion 时拒绝')
ok(!extractDiagnose('这个失败我没法判断。').ok, '诊断回复无 JSON 时报「没有找到 JSON」')

// ===== 12) 场景矩阵：词表命中与优先级（schedule → event → watch → general） =====
ok(detectScenario('每天早上 9 点检查仿真回归') === 'schedule', '「每天」命中 schedule')
ok(detectScenario('定时清理构建产物') === 'schedule', '「定时」命中 schedule')
ok(detectScenario('cron 0 22 * * * 跑回归') === 'schedule', '「cron」命中 schedule')
ok(detectScenario('每晚十一点回归') === 'schedule', '「每晚」命中 schedule')
ok(detectScenario('收到仿真失败事件就分诊') === 'event', '「收到/事件」命中 event')
ok(detectScenario('webhook 一到就整理摘要') === 'event', '「webhook」命中 event')
ok(detectScenario('需求一有变更就同步到看板') === 'event', '「变更」命中 event')
ok(detectScenario('监控构建产物目录') === 'watch', '「监控」命中 watch')
ok(detectScenario('每小时巡检一次日志') === 'schedule', 'schedule 优先于 watch（「每小时巡检」按定时出指引）')
ok(detectScenario('看住测试报告目录，盯新失败') === 'watch', '「看住/盯」命中 watch')
ok(detectScenario('watch the build folder') === 'watch', '英文「watch」命中 watch（小写匹配）')
ok(detectScenario('帮我整理这份报告') === 'general', '无场景词归 general')
ok(detectScenario('') === 'general', '空诉求归 general')
ok(detectScenario(undefined as unknown as string) === 'general', '非字符串入参不抛错且归 general')

// ===== 13) 场景适配段：general 与 PLAN_SYSTEM 逐字相同，其余注入对应指引 =====
ok(planSystemFor('帮我整理这份报告') === PLAN_SYSTEM, 'general 场景系统提示与 PLAN_SYSTEM 逐字相同')
ok(planSystemFor('每天回归') === `${PLAN_SYSTEM}\n\n场景适配（定时类诉求）：\n- rules[0].when.cron 必须是五段表达式（分 时 日 月 周），并在 rationale 里附一句人话解释（如「即每晚 22 点」）。\n- 频率词要落到具体时刻：「每天/每晚」→ 给出确切的小时分钟，不要写 "* * * * *" 这类全通配。`, 'schedule 场景注入五段 cron + 人话解释指引')
ok(planSystemFor('收到事件就分诊').includes('小写点分') && planSystemFor('收到事件就分诊').includes('路由预演'), 'event 场景注入小写点分类型 + 路由预演提醒')
ok(planSystemFor('监控产物目录').includes('watchFiles') && planSystemFor('监控产物目录').includes('cwd 必须指向被监控对象'), 'watch 场景注入 watchFiles 心跳不进编排 + cwd 指向被监控物')
ok(planSystemFor('每天回归').startsWith(PLAN_SYSTEM), '场景适配段追加在 PLAN_SYSTEM 之后（逐字段约束保持完整）')

// ===== 14) 多轮迭代记忆：history.md 构建与 ≤4KB 截断 =====
ok(buildHistoryMd([]) === '', '空会话出空 history')
ok(buildHistoryMd(undefined as unknown as OrchestratorTurn[]) === '', '非数组入参不抛错出空 history')
const turnsSample: OrchestratorTurn[] = [
  { role: 'user', text: '每晚十点回归，失败第二天早上告诉我' },
  { role: 'assistant', text: '定时 22 点起步，验证门先关，只取 git 证据。' },
  { role: 'user', text: '改成只在工作日跑' },
  { role: 'assistant', text: 'cron 改为周一到周五。' }
]
const hist = buildHistoryMd(turnsSample)
ok(hist.startsWith('# 修订迭代脉络'), 'history 以会话摘要标题开头')
ok(hist.includes('第 1 轮 · 用户') && hist.includes('第 1 轮 · AI 候选说明'), '同轮的用户与候选说明同轮次编号')
ok(hist.includes('第 2 轮 · 用户'), '新用户发言开启新轮次')
ok(hist.includes('每晚十点回归') && hist.includes('cron 改为周一到周五'), 'history 含全部轮次原文')
const longTurns: OrchestratorTurn[] = Array.from({ length: 40 }, (_, i) => ({ role: i % 2 ? ('assistant' as const) : ('user' as const), text: `第${i}条 ${'脉络内容很长的一段话'.repeat(20)}` }))
const histBig = buildHistoryMd(longTurns)
ok(new TextEncoder().encode(histBig).length <= 4 * 1024, `history 超 4KB 时截断到预算内（实际 ${new TextEncoder().encode(histBig).length} 字节）`)
ok(histBig.includes('已省略'), '截断带「已省略」显式标注，绝不静默丢轮次')
ok(histBig.includes('第39条'), '截断保留最近脉络（最后一条仍在）')
ok(!buildHistoryMd([{ role: 'user', text: '   ' }]) || buildHistoryMd([{ role: 'user', text: '   ' }]) === '', '空白发言不计入会话')

// ===== 15) 修订 diff：候选与已存规则逐顶层字段对比 =====
const savedRule = { name: '夜间回归', when: { cron: '0 22 * * *' }, to: 'claude', cwd: '~/sim/project', prompt: '回归并整理失败日志。' }
const nextRule = { name: '夜间回归', when: { cron: '0 8 * * 1-5' }, to: 'claude', cwd: '~/sim/project', prompt: '回归并整理失败日志；只读。', skill: '' }
const rows = diffChain({ sources: {}, agents: {}, rules: [savedRule] }, { sources: {}, agents: {}, rules: [nextRule] })
ok(rows.length === 3, `diff 只报变更字段（实际 ${rows.length} 行：when/prompt/skill）`)
ok(rows[0].field === 'when' && rows[0].from.includes('0 22 * * *') && rows[0].to.includes('0 8 * * 1-5'), 'when 变更行带旧→新摘要')
ok(rows.some(r => r.field === 'prompt' && r.to.includes('只读')), 'prompt 变更行带新值摘要')
ok(rows.some(r => r.field === 'skill' && r.from === '（无）'), '新增字段旧值为「（无）」')
const sameRows = diffChain({ rules: [savedRule] }, { rules: [savedRule] })
ok(sameRows.length === 0, '完全相同的规则零 diff')
const bareRuleRows = diffChain(savedRule, nextRule) // 裸规则对象也接受
ok(bareRuleRows.length === rows.length, '裸规则对象与整份文档两种形状得到同一 diff')
ok(diffChain(null, savedRule).every(r => r.field in savedRule), 'prev 为空时全部字段按新增报（不抛错）')
ok(diffChain(savedRule, null).length > 0, 'next 为空时按删除报（不抛错）')
const longValRows = diffChain({ rules: [{ name: 'x', prompt: '长'.repeat(120) }] }, { rules: [{ name: 'x', prompt: '短' }] })
ok(longValRows.length === 1 && longValRows[0].from.length <= 80, '超长旧值摘要截到 80 字符内')

// ===== 16) plan 缺 verify 的容错补齐 =====
const noVerify = extractPlanReply(fenced({ rationale: 'r', sources: {}, agents: {}, rules: goodDoc.rules }))
ok(noVerify.ok && !noVerify.doc.verify, '缺 verify 的 plan 照常通过链路校验（verify 可省略）')
const filledVerify = withDefaultVerify(noVerify.ok ? noVerify.doc : goodDoc)
ok(filledVerify.defaulted === true, '缺 verify 时 defaulted=true')
ok(filledVerify.doc.verify?.enabled === false && Array.isArray(filledVerify.doc.verify?.commands) && filledVerify.doc.verify.commands.length === 0, '补的默认 verify 是 {enabled:false,commands:[]}（仅 git 证据）')
const hasVerify = withDefaultVerify(goodDoc)
ok(hasVerify.defaulted === false && hasVerify.doc.verify?.enabled === false, '已带 verify 的 doc 原样返回且不标注')

// ===== 17) AI 幻觉字段严格校验：strictPlanIssues 各路径 + 摄取打回修复回路；JSON 校对宽容语义不受影响 =====
// readChainJson 对未知键宽容是 chainComposer 的刻意设计（JSON 校对要能手写未来上游字段）：严格性只加在
// AI 规划摄取路径（extractPlanReply），chainComposer 本身零改动。
let lenientOk = false
try { readChainJson(JSON.stringify({ sources: {}, agents: {}, rules: [{ ...goodDoc.rules[0], trigger: 'x' }] })); lenientOk = true } catch { lenientOk = false }
ok(lenientOk, 'readChainJson 对 rules[0].trigger 仍然宽容（JSON 校对路径不受影响）')

const hallucinated = {
  sources: { local: { name: '本机', url: 'http://x' } },
  agents: { claude: { name: 'Claude', use: 'claude', worker: 'main-pc', temperature: 0.2 } },
  rules: [{ ...goodDoc.rules[0], trigger: 'x', when: { ...goodDoc.rules[0].when, interval: '5m' }, emits: { source: 'local', types: ['a.b'], cron: '0 9 * * *' } }]
}
const issues = strictPlanIssues(hallucinated)
ok(issues.length === 5, `五处幻觉字段全部点名（实际 ${issues.length} 条：${JSON.stringify(issues)}）`)
ok(issues[0] === 'rules[0] 不认识的字段 trigger（AI 幻觉字段，请删除）', 'rules[0] 未知键报「不认识的字段」并置首')
ok(issues.includes('rules[0].when 不认识的字段 interval（AI 幻觉字段，请删除）'), 'when 未知键带 when 路径')
ok(issues.includes('rules[0].emits 不认识的字段 cron（AI 幻觉字段，请删除）'), 'emits 未知键带 emits 路径（cron 只属于 when）')
ok(issues.includes('sources.local 不认识的字段 url（AI 幻觉字段，请删除）'), 'sources 未知键带编号路径')
ok(issues.includes('agents.claude 不认识的字段 temperature（AI 幻觉字段，请删除）'), 'agents 未知键带编号路径')
ok(JSON.stringify(strictPlanIssues(goodDoc)) === '[]', '合法 doc（全部已知键）零报告')
const fullKnown = {
  sources: { local: { name: '本机', adapter: 'webhook' } },
  agents: { claude: { name: 'Claude', worker: 'main-pc', use: 'claude', access: 'edit', program: 'p', command: ['x'], model: 'm', effort: 'high', tier: 'priority', maxActive: 2, timeout: 600 } },
  rules: [{ name: 'n', to: 'claude', cwd: '~/', prompt: 'p', skill: 's', title: 't', group: 'g', parallel: 1, maxActive: 1, tell: 'always', resume: true, channels: ['c'],
    when: { cron: '0 9 * * *', source: 'local', types: ['a.b'] }, emits: { source: 'local', types: ['a.done'] } }]
}
ok(JSON.stringify(strictPlanIssues(fullKnown)) === '[]', 'rules[0]/when/emits/sources/agents 的全部已知键逐个列出不误报（含 agent 的 model/effort/tier/maxActive/timeout）')
ok(JSON.stringify(strictPlanIssues({ name: 'n', trigger: 'x', verify: { enabled: false, commands: [] } })) === JSON.stringify(['rules[0] 不认识的字段 trigger（AI 幻觉字段，请删除）']), '裸规则形状按 rules[0] 扫未知键，且不误伤被收作顶层 verify 的字段')
ok(JSON.stringify(strictPlanIssues(null)) === '[]' && JSON.stringify(strictPlanIssues(undefined)) === '[]' && JSON.stringify(strictPlanIssues(42)) === '[]' && JSON.stringify(strictPlanIssues('x')) === '[]', '非对象入参不抛错且零报告')
ok(JSON.stringify(strictPlanIssues({ sources: {}, agents: {}, rules: [] })) === '[]', 'rules 空数组不抛错且零报告')
ok(JSON.stringify(strictPlanIssues({ sources: {}, agents: {}, rules: [{ ...goodDoc.rules[0] }, '不是对象'] })) === '[]', '畸形 rules[1] 不抛错（只扫 rules[0]）')

const hallucinatedReply = extractPlanReply(fenced({ rationale: '带幻觉字段', ...hallucinated }))
ok(!hallucinatedReply.ok && hallucinatedReply.error.includes('rules[0] 不认识的字段 trigger'), '幻觉字段候选在摄取处打回，不再误标「已通过链路校验」')
ok(!hallucinatedReply.ok && hallucinatedReply.error.includes('AI 幻觉字段，请删除'), '幻觉字段错误带可执行措辞「AI 幻觉字段，请删除」')
ok(!hallucinatedReply.ok && hallucinatedReply.error.includes('另有 4 处'), `首条之外给其余计数（实际错误：${hallucinatedReply.ok ? '' : hallucinatedReply.error}）`)
ok(!extractPlanReply(fenced(twoRules)).error.includes('幻觉'), 'readChainJson 能拒的错误（rules 两条）仍由它先报，不掺幻觉措辞')
const reviseHallucinated = extractPlanReply(fenced({ rationale: '修订说明', ...goodDoc, rules: [{ ...goodDoc.rules[0], trigger: 'x' }] }))
ok(!reviseHallucinated.ok && reviseHallucinated.error.includes('rules[0] 不认识的字段 trigger'), '修订回复共用 extractPlanReply，同样受严格键校验保护')
const badTrigger = completeOnce(
  { ok: true, text: fenced({ rationale: 'trigger 是编造的字段', sources: {}, agents: {}, rules: [{ ...goodDoc.rules[0], trigger: 'x' }] }) },
  () => ({ ok: true, text: replyGood })
)
const triggerOut = await planChain({ requirement: '夜间自动回归', base, packTemplates: packs, complete: badTrigger.complete })
ok(triggerOut.ok && triggerOut.repairs === 1, '幻觉字段触发修复回路：第二轮删掉未知字段后收敛（repairs=1）')
ok(badTrigger.calls() === 2, '幻觉字段修复总共调用两次模型')
ok(triggerOut.ok && triggerOut.doc.rules[0].name === '夜间回归' && !('trigger' in (triggerOut.doc.rules[0] as unknown as Record<string, unknown>)), '收敛后的 doc 不再含幻觉字段')
ok(recorded[recorded.length - 1]!.user.includes('rules[0] 不认识的字段 trigger（AI 幻觉字段，请删除）'), '修复消息带幻觉字段错误原文')
ok(recorded[recorded.length - 1]!.user.includes('只修错误') && recorded[recorded.length - 1]!.user.includes('"trigger": "x"'), '修复消息带修复指令与上一版坏 JSON')

console.log(failed === 0 ? '\n✅ aiOrchestrator 全部通过' : `\n❌ ${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
