// noteAi 解析器单测：AI 便签 JSON 解析（含围栏/坏输入）与搜索 id 解析。
// 运行：node --experimental-strip-types scripts/test-notes.ts

import { noteSystemPrompt, parseAiNote, parseSearchIds, NOTE_COLORS, colorOf, normalizeNote, noteTextLength } from '../src/renderer/src/logic/noteAi.ts'
import { runNotePowerAction } from '../src/renderer/src/logic/notePower.ts'
import { mdToHtml } from '../src/renderer/src/logic/mdHtml.ts'
import type { StickyNote } from '../src/renderer/src/types.ts'

let failed = 0
const ok = (cond: boolean, msg: string): void => {
  console.log((cond ? '✓' : '✗') + ' ' + msg)
  if (!cond) failed++
}

// 围栏包裹的标准返回
const good = parseAiNote('```json\n{"emoji":"🚀","title":"WebSocket 心跳设计","md":"**核心**\\n\\n- 要点一\\n- 要点二","tags":["网络","架构"],"color":"sky"}\n```')
ok(!!good && good.title === 'WebSocket 心跳设计', '标准 JSON 解析')
ok(good?.color === 'sky' && good?.emoji === '🚀', 'color/emoji 正确')
ok(good?.tags.length === 2, 'tags 解析')

// 前后带废话
const noisy = parseAiNote('好的，这是整理结果：{"emoji":"💡","title":"T","md":"内容","tags":["a"],"color":"amber"} 希望有帮助')
ok(!!noisy && noisy.title === 'T' && noisy.color === 'amber', '带废话包裹仍可解析')

// 非法 color 回退
const badColor = parseAiNote('{"emoji":"x","title":"T","md":"m","tags":[],"color":"rainbow"}')
ok(badColor?.color === 'emerald', '非法 color 回退 emerald')

// 坏输入
ok(parseAiNote('完全不是 JSON') === null, '坏输入返回 null')
ok(parseAiNote('{"title":"没有md"}') === null, '缺 md 返回 null')

// 输出被 max_tokens 截断：md 已完整、后续字段缺失/JSON 未闭合，也要保住 md（v1.14.0 长文只剩 1/4 的回归）
const truncated = parseAiNote('{"title":"长文排版","md":"## 第一节\\n\\n保留全部原文。\\n\\n## 第二节\\n\\n继续保留。","emoji":"📄","tags":["长文"')
ok(!!truncated && truncated.title === '长文排版' && truncated.md.includes('第二节'), '截断 JSON：逐字段提取并保住已生成的 md')
const escaped = parseAiNote('{"title":"引号","md":"代码：`printf(\\"hi\\")` 与反斜杠 \\\\ 与换行\\n第二行","tags":[]}')
ok(!!escaped && escaped.md.includes('printf("hi")') && escaped.md.includes('\\') && escaped.md.includes('第二行'), 'md 内转义引号/反斜杠/换行正确反转义')
const noClose = parseAiNote('{"title":"T","md":"只有一半的正文')
ok(!!noClose && noClose.md === '只有一半的正文', 'JSON 完全未闭合时仍取回 md 原文')
// 截断点之前 md 里恰好有 `}`（代码块）：不能用 lastIndexOf('}') 截断，否则后半段全丢
const braceTrunc = parseAiNote('{"title":"T","md":"代码：\\n```js\\nif (x) { y() }\\n```\\n后半段还没写完')
ok(!!braceTrunc && braceTrunc.md.includes('后半段还没写完'), '截断的 md 含 } 时仍保住尾部内容')
// 模型把字面换行直接写进 JSON 字符串（未转义）：严格解析失败，逐字段提取要能跨行
const literalNl = parseAiNote('{"title":"T","md":"第一行\n第二行","tags":[]}')
ok(!!literalNl && literalNl.md.includes('第一行') && literalNl.md.includes('第二行'), '字符串内未转义换行仍能解析')
// title 缺失时从 md 首个非空行推导，不因标题缺失丢正文
const noTitle = parseAiNote('{"md":"## 从标题推导\\n\\n正文"}')
ok(!!noTitle && noTitle.title === '从标题推导', '缺 title 时从正文首行推导')

// 提示词：长文必须保留全文（不是 150–500 字提炼）
const prompt = noteSystemPrompt()
ok(prompt.includes('保留原文的全部信息') && prompt.includes('不少于原文的 80%'), '长文排版提示：保留全文')
ok(!prompt.includes('总长 150–500 字'), '长文不再被要求压到 500 字')

// 搜索 id
ok(parseSearchIds('结果：[3, 1, 8]')?.join() === '3,1,8', '搜索 id 解析')
ok(parseSearchIds('[]')?.length === 0, '空数组')
ok(parseSearchIds('没有数组') === null, '无数组返回 null')
ok(parseSearchIds('["3","1",3]')?.join() === '3,1', '字符串 id / 重复 id 归一化')
ok(parseSearchIds('共 12 条便签，没有相关') === null, '说明文字里的数字不当作 id')
ok((parseSearchIds(JSON.stringify(Array.from({ length: 30 }, (_, i) => i + 1))) || []).length === 12, '搜索结果最多 12 条')

// hydration 归一化：缺字段/脏类型不能把整页便签带崩
const dirty = normalizeNote({ title: 42, md: null, tags: ['  a  ', 7, 'a', ''], color: 'rainbow' }, 100, 1700000000000)
ok(!!dirty && dirty.title === '未命名便签' && dirty.md === '' && dirty.color === 'emerald', '脏便签字段归一化')
ok(dirty?.tags.join() === 'a', '标签去重/去非字符串')
ok(normalizeNote(null, 1) === null && normalizeNote([1], 1) === null, '非对象条目被丢弃')
const legacy = normalizeNote({ id: 7, title: '旧便签', md: '正文' }, 1, 1700000000000)
ok(!!legacy && legacy.id === 7 && legacy.emoji === '💡' && legacy.createdAt === 1700000000000, '旧数据补默认字段')

// 字数统计排除图片（base64 dataURL 曾让一条截图便签显示几十万字）
ok(noteTextLength('你好 ![图](data:image/png;base64,AAAA) 世界') === 6, '字数排除内嵌图片')
ok(noteTextLength('[链接](https://example.com) 正文') === 5, '字数按链接文字计')

// 管理工具：只回传真实变化（否则一次"清理空行"会把全库 updatedAt 改成现在）
const mkNote = (over: Partial<StickyNote>): StickyNote => ({ id: 1, emoji: '💡', title: 'T', md: 'a', color: 'emerald', tags: [], createdAt: 1, updatedAt: 1, ...over })
const space = runNotePowerAction('space', [mkNote({ md: 'a  \nb\n\n\n\nc' }), mkNote({ id: 2, md: '干净' })])
ok(space.updates?.length === 1, '清理空行只回传变化的便签')
ok(space.updates?.[0].md === 'a  \nb\n\nc', '清理空行保留 Markdown 硬换行')
const noop = runNotePowerAction('tasks', [mkNote({ md: '- [ ] 已经是规范格式' })])
ok(noop.updates?.length === 0, '任务格式无变化时不改 updatedAt')
const csv = runNotePowerAction('csv', [mkNote({ createdAt: Number.NaN })])
ok(!!csv.content && !csv.content.includes('Invalid'), 'CSV 导出对非法时间戳不抛错')
const csvInj = runNotePowerAction('csv', [mkNote({ title: '=1+1' })])
ok(!!csvInj.content && csvInj.content.includes(`"'=1+1"`), 'CSV 导出防公式注入')

// 配色盘
ok(NOTE_COLORS.length === 8 && colorOf('violet') === 300 && colorOf('不存在') === 155, '配色盘与回退')

// 富文本导出：表格与有序列表必须保留结构（粘贴到飞书/Word 不丢失）
const tableHtml = mdToHtml('| 名称 | 值 |\n| --- | --- |\n| A | 1 |')
ok(tableHtml.includes('<table') && tableHtml.includes('<th') && tableHtml.includes('<td'), 'mdToHtml 保留表格结构')
const olHtml = mdToHtml('1. 第一步\n2. 第二步')
ok(olHtml.includes('<ol') && olHtml.includes('</ol>'), 'mdToHtml 有序列表输出 ol')
const ulHtml = mdToHtml('- 甲\n- 乙')
ok(ulHtml.includes('<ul') && !ulHtml.includes('<ol'), 'mdToHtml 无序列表仍输出 ul')

console.log(failed === 0 ? '\n✅ noteAi 全部通过' : `\n❌ ${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
