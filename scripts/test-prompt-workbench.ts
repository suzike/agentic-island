// 运行：node --experimental-strip-types scripts/test-prompt-workbench.ts
// 工作台纯逻辑：编号/树/变量/填槽/token/锚点/搜索/diff/权重
import assert from 'node:assert/strict'
import { groupCode, buildGroupTree, extractVars, fillTemplate, tokenEstimate, langgptSections, searchPrompts, lineDiff, promptScore, sortPromptsDefault, relTime } from '../src/renderer/src/logic/promptWorkbench.ts'
import type { Prompt, PromptGroup } from '../src/shared/protocol'

let n = 0
const ok = (cond: boolean, msg: string): void => { n++; console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) process.exitCode = 1 }

const mk = (over: Partial<Prompt> = {}): Prompt => ({ id: 'x', title: 'T', body: 'B', groupId: null, order: 0, kind: 'snippet', tags: [], useCount: 0, createdAt: 1, updatedAt: 1, ...over })

// 编号：1→A、26→Z、27→A1、53→Z2（层内序列）
ok(groupCode(1) === 'A' && groupCode(26) === 'Z' && groupCode(27) === 'A1', '编号 A/Z/A1 序列')
// 树：多层展平+逐层编号
{
  const groups: PromptGroup[] = [
    { id: 'a', name: '研发', parentId: null, order: 0 },
    { id: 'a1', name: '审查', parentId: 'a', order: 0 },
    { id: 'b', name: '写作', parentId: null, order: 1 },
    { id: 'ghost-child', name: '孤儿', parentId: 'ghost', order: 2 }
    ]
  const nodes = buildGroupTree(groups)
  ok(nodes.length === 4, '孤儿分组按根处理')
  ok(nodes[0].code === 'A' && nodes[1].code === 'A.1' && nodes[2].code === 'B', '树编号 A/A.1/B 逐层生成')
}

// 变量：提取去重保序、填槽回退原样
{
  const body = '用 {{lang}} 审查 {{code}}，输出到 {{lang}} 报告'
  const vars = extractVars(body)
  assert.deepEqual(vars, ['lang', 'code'])
  ok(true, '变量提取去重保序')
  ok(fillTemplate(body, { lang: 'TS' }).includes('用 TS 审查') && fillTemplate(body, { lang: 'TS' }).includes('{{code}}'), '填槽命中与缺省保留')
  ok(tokenEstimate('abc'.repeat(10)) === 10, 'token 估算 chars/3')
  ok(langgptSections('# 角色\n内容\n## 规则\nx').length === 2, '锚点提取 #/##')
}

// 搜索：分词 AND + 字段加权排序
{
  const pool = [
    mk({ id: 'a', title: '代码审查', tags: ['审查'], body: 'review the code', updatedAt: 2 }),
    mk({ id: 'b', title: '周报生成', tags: ['写作'], body: 'weekly', updatedAt: 1 }),
    mk({ id: 'c', title: '审查清单', tags: ['审查'], body: '含 code review 步骤', updatedAt: 3 })
  ]
  const hits = searchPrompts(pool, '审查')
  ok(hits.length >= 2, '命中 2 条（标题+标签）')
  ok(hits[0].prompt.id === 'c', '同分时 updatedAt 新者优先（a/c 均命中标题+标签，c 更新更晚）')
  ok(searchPrompts(pool, '审查 代码').every((h) => ['a', 'c'].includes(h.prompt.id)), '多词 AND')
  ok(searchPrompts(pool, '审查 不存在词').length === 0, 'AND 全命中才保留')
}

// diff：行级增删
{
  const rows = lineDiff('a\nb\nc', 'a\nX\nc')
  ok(rows.some((r) => r.type === 'del' && r.text === 'b') && rows.some((r) => r.type === 'add' && r.text === 'X'), 'diff 识别 del b / add X')
}

// 权重：置顶 > 热度+效果 > 时间
{
  const list = [
    mk({ id: 'hot', useCount: 10, updatedAt: 1 }),
    mk({ id: 'pinned', pinned: true, useCount: 0, updatedAt: 1 }),
    mk({ id: 'recent', useCount: 0, updatedAt: 9 })
  ]
  const sorted = sortPromptsDefault(list)
  ok(sorted[0].id === 'pinned', '置顶恒第一')
  ok(sorted[1].id === 'hot', '热度压过纯新')
}
ok(relTime(Date.now() - 61_000).includes('分钟'), '相对时间分钟档')
console.log(`\n${n} 项断言，${process.exitCode ? '存在失败' : '全部通过'} — test-prompt-workbench`)
process.exit(process.exitCode || 0)
