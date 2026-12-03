import assert from 'node:assert/strict'
import {
  ADVANCE_PROMPTS,
  ANALYSIS_METHOD_GROUPS,
  ANALYSIS_METHODS,
  ANSWER_METHOD_GROUPS,
  ANSWER_METHODS,
  analysisMethodById,
  analysisMethodsFromLibrary,
  answerMethodById,
  answerMethodInstruction,
  answerMethodsFromLibrary,
  methodSeedsFromCatalog,
  recommendAnalysisMethods,
  recommendAnswerMethods
} from '../src/renderer/src/logic/methodologies.ts'
import type { PromptLibrary } from '../src/shared/protocol.ts'

assert.ok(ANSWER_METHODS.length >= 15, '发送前回答方法不少于 15 种')
assert.equal(new Set(ANSWER_METHODS.map((method) => method.id)).size, ANSWER_METHODS.length, '回答方法 id 不得重复')
assert.ok(ANSWER_METHOD_GROUPS.every((group) => ANSWER_METHODS.some((method) => method.group === group.id)), '每个回答方法分组必须有内容')
assert.ok(ANSWER_METHODS.every((method) => method.prompt.length > 30 && method.description && method.outcome), '回答方法必须包含提示词、说明和产出')
assert.equal(answerMethodInstruction(), '', '未选择方法时不得注入隐藏指令')
assert.match(answerMethodInstruction('first-principles'), /仅本轮生效/)
assert.match(answerMethodInstruction('first-principles'), /第一性原理/)
assert.equal(recommendAnswerMethods('请比较 React 和 Vue，帮我做技术选型')[0].id, 'decision-matrix')
assert.equal(recommendAnswerMethods('请通俗解释这个算法的工作原理')[0].id, 'feynman')

assert.ok(ANALYSIS_METHODS.length >= 32, '气泡分析方法不少于 32 种（新增实验/安全/创新 9 种）')
assert.equal(new Set(ANALYSIS_METHODS.map((method) => method.id)).size, ANALYSIS_METHODS.length, '分析方法 id 不得重复')
assert.ok(ANALYSIS_METHOD_GROUPS.every((group) => ANALYSIS_METHODS.some((method) => method.group === group.id)), '每个分析方法分组必须有内容')
assert.ok(ANALYSIS_METHODS.every((method) => method.prompt.length > 30 && method.framework && method.outcome), '分析方法必须包含方法论、提示词和产出')
assert.deepEqual(Object.keys(ADVANCE_PROMPTS).sort(), ANALYSIS_METHODS.map((method) => method.id).sort(), '模型分析提示词必须与目录同源')
for (const id of ['ablation', 'doe', 'bayesian', 'fta', 'stpa', 'pareto', 'scamper', 'analogy', 'morphological']) {
  assert.ok(analysisMethodById(id).prompt.length > 30, `新增方法 ${id} 必须在目录且提示词完整`)
}
assert.equal(analysisMethodById('fmea').framework, 'Failure Mode and Effects Analysis')
assert.ok(recommendAnalysisMethods('这个 bug 为什么反复出现？', '系统出现异常和失败，需要寻找根因').slice(0, 3).some((method) => method.id === 'five-whys'))
assert.equal(recommendAnalysisMethods('制定上线迁移计划', '准备实施并交付这个项目')[0].id, 'premortem')
assert.ok(new Set(recommendAnalysisMethods('制定上线迁移计划', '准备实施并交付这个项目', 4).map((method) => method.group)).size >= 2, '推荐必须跨组，避免四个风险方法堆在一起')

// ---- 自定义分析方法：提示词库 kind='analysis' 覆盖/追加到出厂目录 ----
{
  const lib: PromptLibrary = {
    version: 1, groups: [], updatedAt: 0,
    prompts: [{
      id: 'my-analysis', title: '自定义安全分析', body: '请从安全角度逐条检查目标回答，给出风险与防护。',
      groupId: null, order: 0, kind: 'analysis', summary: '自定义安全审查',
      tags: ['analysis-group:risk', 'framework:Custom Safety', 'outcome:风险 → 防护', '安全', '防护'],
      useCount: 0, createdAt: 0, updatedAt: 0
    }] as PromptLibrary['prompts']
  }
  const defs = analysisMethodsFromLibrary(lib)
  const custom = defs.find((method) => method.id === 'my-analysis')
  assert.ok(custom && custom.group === 'risk' && custom.framework === 'Custom Safety' && custom.outcome === '风险 → 防护', '自定义分析方法的组/框架/产出从标签解析')
  assert.ok(custom && custom.keywords.includes('安全') && !custom.keywords.includes('analysis-group:risk'), '自定义关键词过滤元标签')
  assert.equal(analysisMethodById('my-analysis', defs).label, '自定义安全分析', '自定义方法可按 id 查回')
  assert.equal(analysisMethodsFromLibrary(null).length, ANALYSIS_METHODS.length, '无库时回退出厂目录')
}

// ---- P13/§F.5.4 问答选择器读库：kind='method' 条目摄取（R11：改标题不破坏，正文以库为准） ----
{
  assert.equal(answerMethodsFromLibrary(null).length, ANSWER_METHODS.length, '库为空 → 回退出厂目录')
  const seeds = methodSeedsFromCatalog()
  assert.ok(seeds.every((p) => p.kind === 'method'), 'P13 方法条目 kind=method')
  assert.deepEqual(seeds.map((p) => p.id).sort(), [...ANSWER_METHODS.map((m) => m.id)].sort(), '方法条目 id 与出厂目录逐一稳定一致（R11）')
  const mkLib = (prompts: Partial<PromptLibrary['prompts'][number]>[]): PromptLibrary => ({
    version: 1, groups: [], prompts: prompts as PromptLibrary['prompts'], updatedAt: 0
  })
  // 种子方法改了标题、润色了正文；另有一条自建方法（未知 id）与一条回收站里的方法
  const lib = mkLib([
    { id: 'pyramid', title: '金字塔汇报（改名）', body: '改造后的金字塔提示词', kind: 'method', summary: '', tags: [], useCount: 0, createdAt: 0, updatedAt: 0 },
    { id: 'my-own-method', title: '自建：反讲法', body: '先讲给别人听，再纠错', kind: 'method', summary: '费曼变体', tags: ['教学'], useCount: 0, createdAt: 0, updatedAt: 0 },
    { id: 'triz', title: 'TRIZ（已删）', body: 'x', kind: 'method', trashed: true, tags: [], useCount: 0, createdAt: 0, updatedAt: 0 }
  ])
  const defs = answerMethodsFromLibrary(lib)
  assert.equal(defs.length, 2, '回收站里的方法条目不进选择器')
  const pyramid = defs.find((m) => m.id === 'pyramid')
  assert.ok(pyramid && pyramid.label === '金字塔汇报（改名）', '标题以库为准（R11：改标题不破坏）')
  assert.ok(pyramid && pyramid.group === 'structure' && pyramid.framework === 'Pyramid Principle' && pyramid.outcome !== '', '种子条目沿用出厂目录静态元数据')
  const own = defs.find((m) => m.id === 'my-own-method')
  assert.ok(own && own.group === 'library' && own.keywords.length === 1, '自建条目归 library 组，keywords 取标签')
  assert.equal(answerMethodById('my-own-method', defs)?.prompt, '先讲给别人听，再纠错', '正文以库为准（润色方法即时生效）')
  assert.match(answerMethodInstruction('pyramid', defs), /改造后的金字塔提示词/, '注入指令使用库正文')
  assert.equal(answerMethodsFromLibrary(mkLib([{ id: 'triz', title: 't', body: 'b', kind: 'method', trashed: true, tags: [], useCount: 0, createdAt: 0, updatedAt: 0 }])).length, ANSWER_METHODS.length, '方法条目全在回收站 → 回退出厂目录，选择器永不空转')
  assert.ok(recommendAnswerMethods('帮我教学讲解一个概念', 3, defs).some((m) => m.id === 'my-own-method'), '自建条目可被关键词推荐')
}

console.log(`methodology tests passed: ${ANSWER_METHODS.length} answer methods, ${ANALYSIS_METHODS.length} analysis methods`)
