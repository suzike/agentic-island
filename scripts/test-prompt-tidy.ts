// 运行：node --experimental-strip-types scripts/test-prompt-tidy.ts
// 排版保守档/密钥检测/pack 与 CSV 解析（含导出与幂等导入）/收录候选启发式
import assert from 'node:assert/strict'
import { tidyPromptText, detectSecrets, parsePromptPack, parsePromptsCsv, isPromptCandidate, buildPromptsCsv, planPromptsCsvImport, promptDupKey } from '../src/renderer/src/logic/promptTidy.ts'

let n = 0
const ok = (cond: boolean, msg: string): void => { n++; console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) process.exitCode = 1 }

// 排版：去引用符/行尾空白/压缩空行/代码块内不动
{
  const raw = '> 你是专家\n\n\n> 规则一\n代码:\n```\nconst a = 1,  \nb = 2\n```\n\n\n\n结尾'
  const out = tidyPromptText(raw)
  ok(!out.includes('>'), '去行首引用符')
  ok(out.split('\n').filter((l) => !/^\s*(const|b =)/.test(l)).every((l) => !/\s+$/.test(l)), '代码块外去行尾空白（代码内原样保留）')
  ok(!out.includes('\n\n\n'), '空行压缩到 1')
  ok(out.includes('const a = 1,') , '代码块内半角逗号不动（不受全角化影响）')
  ok(out.includes('结尾'), '首尾空行去除')
}
// 嵌套围栏：4 反引号里的 ``` 是内容，不能提前闭合或被缩短
{
  const raw = '````markdown\n```js\nconst a = 1,\n```\n中文,测试\n````\n结束,句子'
  const out = tidyPromptText(raw)
  ok(out.startsWith('````markdown') && out.includes('```js'), '嵌套围栏的长度不被改写')
  ok(out.includes('中文,测试'), '嵌套围栏内的中文逗号不被全角化')
  ok(out.includes('结束，句子'), '嵌套围栏结束后的正文仍正常排版')
}
// 全半角：中文语境半角逗号→全角
{
  const out = tidyPromptText('你是专家,请审查,这份代码')
  ok(out.includes('你是专家，请审查，这份代码'), '中文语境半角逗号转全角')
  ok(tidyPromptText('版本 1.2.3').includes('1.2.3'), '数字间句点不动')
  ok(tidyPromptText('1. 先做 X').includes('1. 先做 X'), '有序列表标记不被改成句号')
  ok(tidyPromptText('1,000 tokens').includes('1,000 tokens'), '千分位逗号不被改成全角')
  ok(tidyPromptText('See the API. Then run.').includes('See the API. Then run.'), '英文句末点不被改成中文句号')
}
// 密钥检测：五类样式
{
  const hits = detectSecrets('key sk-abc123456789012345 和 ghp_aaaaaaaaaaaaaaaaaaaa 与 AKIAIOSFODNN7EXAMPLE 加 xoxb-123456789012 Bearer eyJhbGciOiJIUzI1Nixxx')
  const kinds = hits.map((h) => h.kind).join(',')
  ok(hits.length >= 5, `五类密钥样式全命中（${kinds}）`)
  ok(hits.every((h) => h.preview.includes('***')), '预览脱敏')
  ok(detectSecrets('普通文本没有密钥').length === 0, '无密钥零误报')
}

// pack 解析：形状校验与拉平
{
  const pack = parsePromptPack(JSON.stringify({
    id: 'x', label: '包', version: 1,
    groups: [{ id: 'g', name: '组', parentId: null, order: 0 }],
    prompts: [{ id: 'p', title: 'T', body: 'B', groupId: 'g' }, { title: '', body: '无标题也收' }]
  }))
  ok(!!pack && pack.groups.length === 1 && pack.prompts.length === 2, 'pack 解析：1 组 2 条')
  ok(!!pack && pack.groups[0].parentId === null, '导入时拉平层级防 id 冲突')
  ok(!!pack && pack.prompts[0].groupId === pack.groups[0].id, '导入包保留提示词与分组的关联')
  ok(parsePromptPack('not json') === null, '坏 JSON 返回 null')
  ok(parsePromptPack('{"a":1}') === null, '无 prompts 字段返回 null')
}
// CSV（prompts.chat 格式）：引号内逗号/换行/双引号转义
{
  const csv = 'act,prompt\n"Linux Terminal","I want you to act as a linux terminal, line by line"\n"翻译","第一行\n第二行 ""引用"""'
  const rows = parsePromptsCsv(csv)
  ok(rows.length === 2, 'CSV 两行数据')
  ok(rows[0].title === 'Linux Terminal' && rows[0].body.includes('terminal, line'), '引号内逗号不切列')
  ok(rows[1].body.includes('\n') && rows[1].body.includes('"引用"'), '引号内换行与双引号转义')
}
// P0-2 CSV 导出：RFC4180 转义 + 与导入解析对称（导出→解析往返一致）
{
  const csv = buildPromptsCsv([
    { title: '简单标题', body: '第一行\n第二行', tags: ['code', '审查'], summary: '一句摘要' },
    { title: '带,逗号和"引号"', body: '正文含,逗号与\n换行与"引用"', tags: [], summary: '' }
  ])
  ok(csv.startsWith('title,body,tags,summary\r\n'), '表头行存在（解析器跳首行，导出必须带）')
  const back = parsePromptsCsv(csv)
  ok(back.length === 2, '导出→导入往返条数一致')
  ok(back[0].title === '简单标题' && back[0].body === '第一行\n第二行', '无特殊字符字段往返一致')
  ok(back[1].title === '带,逗号和"引号"', '标题含逗号/引号：转义后往返一致')
  ok(back[1].body === '正文含,逗号与\n换行与"引用"', '正文含逗号/换行/引号：转义后往返一致')
  ok(buildPromptsCsv([{ title: 't', body: 'b' }]).endsWith('\r\n'), '末行 CRLF 收尾（RFC4180）')
}
// P0-3 判重键：CRLF/LF 等价、首尾空白不敏感、正文内部空白保留语义
{
  ok(promptDupKey('A', 'x\r\ny') === promptDupKey('A', 'x\ny'), 'CRLF 与 LF 同键')
  ok(promptDupKey(' A ', ' x ') === promptDupKey('A', 'x'), '首尾空白不参与判重')
  ok(promptDupKey('A', 'x\n  y') !== promptDupKey('A', 'x\ny'), '正文内部缩进语义保留（不同键）')
}
// P0-3 幂等导入计划：库内已存在/回收站内/批内重复 → skipped，结果汇报 {added, skipped}
{
  const mk = (id: string, title: string, body: string, trashed = false): { id: string; title: string; body: string; trashed: boolean } => ({ id, title, body, trashed })
  const lib = [mk('a', '已有', '正文一'), mk('b', '已删', '正文二', true)]
  const plan = planPromptsCsvImport([
    { title: '已有', body: '正文一' },        // 库内未回收 → skip
    { title: '已删', body: '正文二' },        // 回收站 → skip（不复活）
    { title: '新条目', body: '正文三' },      // → add
    { title: '新条目', body: '正文三' },      // 批内重复 → skip
    { title: '变体', body: '正文三\r\n附行' } // 不同键 → add
  ], lib, 12345)
  ok(plan.added === 2 && plan.skipped === 3, `汇报 {added:2, skipped:3}（实际 added=${plan.added}, skipped=${plan.skipped}）`)
  ok(plan.items[0].id.startsWith('csv-12345-') && plan.items[0].title === '新条目', '新增条目 id/标题正确')
  ok(plan.items[0].source?.kind === 'import', '新增条目 source=import')
  ok(plan.items[0].body === '正文三' && plan.items[1].body.includes('附行'), 'CRLF 归一后仍按内容判重')
  const again = planPromptsCsvImport([{ title: '新条目', body: '正文三' }], [...lib, ...plan.items], 9999)
  ok(again.added === 0 && again.skipped === 1, '重复导入同一份 CSV：第二次全部跳过（幂等）')
}
// 收录候选启发式
{
  ok(isPromptCandidate(`# 角色
你是资深工程师，负责以下代码变更的质量把关与风险识别，对正确性、边界条件、并发安全和错误处理有丰富实战经验。
# 规则
1. 逐文件审查，先扬后抑；2. 每条意见给出可执行的修复建议；3. 不确定处标注需确认。`), "结构特征命中（标题+角色+编号规则）")
  ok(!isPromptCandidate('这是一段普通聊天消息'), '普通聊天不误报')
  ok(isPromptCandidate('你是专家。'.repeat(80)), '长文本（>300 字）+角色词命中')
  ok(!isPromptCandidate('short'), '过短不报')
}
console.log(`\n${n} 项断言，${process.exitCode ? '存在失败' : '全部通过'} — test-prompt-tidy`)
process.exit(process.exitCode || 0)
