// 运行：node --experimental-strip-types scripts/test-prompt-ai.ts
// AI 协议解析：畸形 JSON 兜底/围栏剥离/字段钳制
import assert from 'node:assert/strict'
import { parseAiTidy, parseAiPolish, parseAiDraft, parseAiSearch, parseAiMeta, parseAiAudit, polishInstruction, searchIndexLines } from '../src/renderer/src/logic/promptAi.ts'

let n = 0
const ok = (cond: boolean, msg: string): void => { n++; console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) process.exitCode = 1 }

const tidyJson = JSON.stringify({ title: '代码审查', summary: '审查变更', tags: ['审查', '质量'], body: '# 角色\n审查官 {{lang}}', vars: [{ name: 'lang', required: true }] })
ok(parseAiTidy('```json\n' + tidyJson + '\n```')?.body.includes('# 角色') === true, '围栏 JSON 解析')
ok(parseAiTidy('前置说明 ' + tidyJson + ' 后缀')?.title === '代码审查', '混杂文本提取 JSON')
ok(parseAiTidy('{"body": ""}') === null, '空 body 拒绝')
ok(parseAiTidy('不是 JSON') === null, '纯文本返回 null')
const tidy = parseAiTidy(tidyJson)
ok(tidy?.vars[0].required === true && tidy.tags.length === 2, 'vars/tags 结构')
ok(parseAiPolish(JSON.stringify({ body: 'B', changes: ['c1', 'c2'] }))?.changes.length === 2, 'polish 解析')
ok(parseAiDraft(JSON.stringify({ title: 'T', body: 'B', summary: 'S', tags: ['a'] }))?.body === 'B', 'draft 解析')
ok(parseAiSearch(JSON.stringify({ ids: ['a', 'b'], reason: 'r' }))?.ids.length === 2, 'search 解析')
ok(parseAiSearch(JSON.stringify({ ids: [] })) === null, 'search 空 ids 拒绝')
ok(parseAiMeta(JSON.stringify({ title: 'T', summary: 'S', tags: ['t'] }))?.title === 'T', 'meta 解析')
const issues = parseAiAudit(JSON.stringify({ issues: [{ kind: 'duplicate', ids: ['a', 'b'], note: '合并' }] }))
ok(issues?.[0].kind === 'duplicate' && issues[0].ids.length === 2, 'audit 解析')
ok(polishInstruction('specific').includes('具体指令'), '润色预设指令（instruction 内容）')
ok(polishInstruction('x', '自定义指令').includes('自定义指令'), '自定义指令优先')
ok(searchIndexLines([{ id: 'a', title: 'T', tags: ['t'] }]).includes('a|T||t'), '目录行格式')
console.log(`\n${n} 项断言，${process.exitCode ? '存在失败' : '全部通过'} — test-prompt-ai`)
process.exit(process.exitCode || 0)
