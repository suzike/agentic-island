// 富视觉块协议单测：解析校验 / 文本降级 / 流式增量。
// 运行：node --experimental-strip-types scripts/test-answer-blocks.ts

import { blockToText, blocksToText, buildAgentContextPrompt, finalAnswerBlocks, isRichBlock, parseBlocks, streamBlocks } from '../src/renderer/src/logic/chat.ts'
import type { Block } from '../src/renderer/src/types.ts'

let failed = 0
const ok = (cond: boolean, msg: string): void => {
  console.log((cond ? '✓' : '✗') + ' ' + msg)
  if (!cond) failed++
}

/** 单块快捷解析：整份只有一个元素时返回它 */
const one = (raw: string): Block | null => {
  const blocks = parseBlocks(raw)
  return blocks && blocks.length === 1 ? blocks[0] : null
}

console.log('[富块解析] 七种视觉块的合法形状')

const cards = one('[{"t":"cards","title":"交付物","cards":[{"title":"SVG 配图","text":"主交付物","icon":"file","tone":"accent","tags":["1200×960"]},{"title":"预览图","icon":"chart"}]}]')
ok(cards?.t === 'cards' && cards.cards?.length === 2 && cards.cards[0].tags?.[0] === '1200×960', 'cards：卡片组（图标/色调/标签）')

const stats = one('[{"t":"stats","stats":[{"label":"帧率","value":"30","unit":"fps","delta":"+8%"},{"label":"码率","value":"1.2k","unit":"kbps"}]}]')
ok(stats?.t === 'stats' && stats.stats?.length === 2 && stats.stats[1].value === '1.2k', 'stats：指标网格（字符串数值保留）')

const table = one('[{"t":"table","head":["文件","说明"],"rows":[["a.svg","主交付物"],["b.png","预览"]],"align":["l","c"],"highlight":[0]}]')
ok(table?.t === 'table' && table.rows?.length === 2 && table.align?.[1] === 'c' && table.highlight?.[0] === 0, 'table：表头/行/对齐/强调列')

const compare = one('[{"t":"compare","left":{"title":"方案 A","items":["快"]},"right":{"title":"方案 B","items":["稳"],"tone":"success"},"verdict":"先 A 后 B"}]')
ok(compare?.t === 'compare' && compare.left?.title === '方案 A' && compare.right?.tone === 'success' && compare.verdict === '先 A 后 B', 'compare：左右对照与结论')

const timeline = one('[{"t":"timeline","timeline":[{"title":"采集","text":"12.5Hz"},{"title":"导出"}]}]')
ok(timeline?.t === 'timeline' && timeline.timeline?.length === 2, 'timeline：阶段列表')

const chart = one('[{"t":"chart","kind":"line","title":"信息保真度","unit":"%","data":[{"label":"刚跑通","value":95},{"label":"一小时后","value":70}]}]')
ok(chart?.t === 'chart' && chart.kind === 'line' && chart.data?.length === 2 && chart.unit === '%', 'chart：折线数据点与单位')

const callout = one('[{"t":"callout","tone":"warn","title":"风险","text":"内存泄漏未验证"}]')
ok(callout?.t === 'callout' && callout.tone === 'warn' && callout.title === '风险', 'callout：语义提示')

console.log('\n[富块解析] 非法形状整份降级（协议一致性仍是硬要求）')

ok(parseBlocks('[{"t":"cards","cards":[{"text":"缺标题"}]}]') === null, 'cards 缺 title → null')
const numericStats = one('[{"t":"stats","stats":[{"label":"X","value":1}]}]')
ok(numericStats?.t === 'stats' && numericStats.stats?.[0].value === '1', 'stats 的数字 value 转为字符串（模型最自然的输出）')
ok(parseBlocks('[{"t":"table","head":[],"rows":[["a"]]}]') === null, 'table 空表头 → null')
const numericString = one('[{"t":"chart","data":[{"label":"X","value":"42"}]}]')
ok(numericString?.data?.[0].value === 42, 'chart 的字符串数字容忍为数值')
const unitString = one('[{"t":"chart","data":[{"label":"A","value":"42%"},{"label":"B","value":"1,234"}]}]')
ok(unitString?.data?.length === 2 && unitString.data[0].value === 42 && unitString.data[1].value === 1234, 'chart 容忍百分号与千分位')
const trailing = parseBlocks('[{"t":"p","text":"regex /[,]/"},{"t":"p","text":"b"},]', { allowFence: true })
ok(trailing?.length === 2 && trailing[0].t === 'p' && trailing[0].text === 'regex /[,]/', '尾逗号容错不破坏字符串里的 ,]')
ok(parseBlocks('[{"t":"chart","data":[{"label":"X","value":"abc"}]}]') === null, 'chart 的非数字 value 仍拒绝')
ok(parseBlocks('[{"t":"compare","left":{"title":"A","items":["1"]}}]') === null, 'compare 缺右侧 → null')
ok(parseBlocks('[{"t":"p","text":"ok"},{"t":"unknown","text":"x"}]') === null, '未知块类型 → 整份 null')
const manyCards = one(`[{"t":"cards","cards":[${Array.from({ length: 13 }, (_, i) => `{"title":"C${i}"}`).join(',')}]}]`)
ok(manyCards?.cards?.length === 12, 'cards 超限截到 12 张（不整份降级）')
const manyStats = one(`[{"t":"stats","stats":[${Array.from({ length: 9 }, (_, i) => `{"label":"L${i}","value":"1"}`).join(',')}]}]`)
ok(manyStats?.stats?.length === 8, 'stats 超限截到 8 个')
const manyRows = one(`[{"t":"table","head":["a"],"rows":[${Array.from({ length: 41 }, (_, i) => `["r${i}"]`).join(',')}]}]`)
ok(manyRows?.rows?.length === 40, 'table 超限截到 40 行')
const manyPoints = one(`[{"t":"chart","data":[${Array.from({ length: 25 }, (_, i) => `{"label":"P${i}","value":${i}}`).join(',')}]}]`)
ok(manyPoints?.data?.length === 8, 'chart 超限截到 8 点（与渲染/复制一致）')
const cardVariant = one('[{"cards":[{"title":"A"}]}]')
ok(cardVariant?.t === 'cards' && cardVariant.cards?.[0].title === 'A', '富块兼容「类型当字段名」变体')
const protoIcon = one('[{"t":"cards","cards":[{"title":"X","icon":"__proto__"}]}]')
ok(protoIcon?.t === 'cards', 'icon 原型键不导致解析崩溃')

console.log('\n[富块解析] 新块宽容/基础块严格')

const extra = one('[{"t":"stats","note":"多余字段","stats":[{"label":"X","value":"1","extra":true}]}]')
ok(extra?.t === 'stats' && extra.stats?.[0].label === 'X', '新块忽略未知字段，不整份降级')
ok(parseBlocks('[{"t":"p","text":"x","tone":"warn"}]') === null, '基础块仍严格（保持历史误判防护）')
ok(parseBlocks('```json\n[{"t":"stats","stats":[{"label":"a","value":"1"}]}]\n```', { allowFence: true })?.length === 1, 'allowFence 下围栏里的富块可解析')

console.log('\n[文本降级] blocksToText / blockToText')

const tableText = blocksToText([{ t: 'table', head: ['文件', '说明'], rows: [['a', 'b']] }])
ok(tableText.includes('| 文件 | 说明 |') && tableText.includes('| --- | --- |') && tableText.includes('| a | b |'), '表格降级为 Markdown 表')
ok(blocksToText([{ t: 'cards', title: '交付物', cards: [{ title: 'A', text: '主交付物', tags: ['x'] }] }]).includes('- **A**：主交付物（x）'), '卡片降级为列表（含标签）')
ok(blocksToText([{ t: 'chart', kind: 'bar', unit: '%', data: [{ label: 'X', value: 42 }] }]).includes('- X：42%'), '图表降级为数值清单')
ok(blocksToText([{ t: 'callout', tone: 'warn', text: '注意内存' }]).startsWith('【注意】'), '提示块降级带语义前缀')
ok(blocksToText([{ t: 'compare', left: { title: 'A', items: ['1'] }, right: { title: 'B', items: ['2'] }, verdict: '选 A' }]).includes('结论：选 A'), '对照降级保留结论')
ok(blocksToText([{ t: 'timeline', timeline: [{ title: '采集' }, { title: '导出' }] }]).includes('1. **采集**'), '时间线降级为有序列表')
ok(blockToText({ t: 'stats', stats: [{ label: '帧率', value: '30', unit: 'fps' }] }) === '- 帧率：30fps', '单指标降级格式稳定')

console.log('\n[流式增量] streamBlocks 只吐出已闭合的块')

const partial = streamBlocks('[{"t":"p","text":"结论"},{"t":"ca')
ok(partial.blocks.length === 1 && partial.blocks[0].t === 'p' && partial.pending, '已闭合的 p 先渲染，尾部 pending')

const tricky = streamBlocks('[{"t":"cards","cards":[{"title":"A","text":"含 } 和 \\" 的文本"}]},{"t":"sta')
ok(tricky.blocks.length === 1 && tricky.blocks[0].t === 'cards' && tricky.pending, '字符串里的括号与转义不破坏切块')

const done = streamBlocks('[{"t":"p","text":"a"}]')
ok(done.blocks.length === 1 && !done.pending, '完整数组：无 pending')

ok(streamBlocks('普通回答，不是协议').blocks.length === 0 && !streamBlocks('普通回答，不是协议').pending, '普通 Markdown 不进入协议态')
ok(streamBlocks('[TODO] 待办').blocks.length === 0 && !streamBlocks('[TODO] 待办').pending, 'Markdown 方括号开头不被误判')
ok(streamBlocks('[').pending, '刚开头的 [ 进入 pending（骨架态）')

const single = streamBlocks('{"t":"table","head":["a"],"rows":[["b"]]}')
ok(single.blocks.length === 1 && single.blocks[0].t === 'table' && !single.pending, '单对象变体可增量解析')

const broken = streamBlocks('[{"t":"p","text":"ok"},{"t":"cards"}]')
ok(broken.blocks.length === 1 && !broken.pending, '遇到非法块停止，不抛错')

console.log('\n[判定] isRichBlock')
ok(isRichBlock('chart') && isRichBlock('callout') && !isRichBlock('p') && !isRichBlock('steps'), '富块判定只覆盖七个视觉块')

console.log('\n[健壮性] 审查修复回归')

const comma = streamBlocks('{"h":"a"},{"p":"b"}')
ok(comma.blocks.length === 2 && comma.blocks[1].t === 'p' && !comma.pending, '流式逗号并列对象全部解析')
const fencedStream = streamBlocks('```json\n[{"t":"p","text":"x"}]')
ok(fencedStream.blocks.length === 1 && fencedStream.blocks[0].t === 'p', '流式剥离开头 ```json 围栏')
const escaped = blocksToText([{ t: 'table', head: ['a', 'b'], rows: [['x|y', 'l1\nl2']] }])
ok(escaped.includes('x\\|y') && escaped.includes('l1 l2') && escaped.split('\n').length === 3, '表格降级转义竖线并折叠换行')
const blankRow = one('[{"t":"table","head":["a"],"rows":[[""],["ok"]]}]')
ok(blankRow?.rows?.length === 1, '表格全空行跳过而不是整份降级')
const truncated = finalAnswerBlocks('[{"t":"p","text":"先出现"},{"t":"cards"}]')
ok(truncated.length === 2 && truncated[0].t === 'p' && truncated[1].t === 'note', '截断/非法后段：保留已解析块并提示')
const skippedMiddle = finalAnswerBlocks('[{"t":"chart","data":[]},{"t":"p","text":"后续正文"}]')
ok(skippedMiddle.some((b) => b.t === 'p' && b.text === '后续正文') && skippedMiddle.some((b) => b.t === 'note' && b.text.includes('跳过')), '坏块只跳过自身，后续正文仍保留')
const cnUnit = one('[{"t":"chart","data":[{"label":"华东","value":"1.2万"},{"label":"华北","value":"8千"}]}]')
ok(cnUnit?.t === 'chart' && cnUnit.data?.[0].value === 12000 && cnUnit.data?.[1].value === 8000, '图表数值支持万/千单位')
const prefixed = finalAnswerBlocks('好的，以下是分析：\n[{"t":"p","text":"结论"}]')
ok(prefixed?.length === 1 && prefixed[0].t === 'p', '容忍一行短前置说明')
const trailingComma = finalAnswerBlocks('[{"t":"p","text":"x"},]')
ok(trailingComma?.length === 1 && trailingComma[0].t === 'p', '本轮回答容忍尾逗号')
const longEmoji = one(`[{"t":"cards","cards":[{"title":"${'🧑🏽‍💻'.repeat(20)}"}]}]`)
ok(!!longEmoji && !/[\uD800-\uDBFF]$/.test(longEmoji.cards?.[0].title || ''), '按码点截断，不切出孤立代理')

console.log('\n[本机 Agent] 可视化协议与关键词')
const agentPrompt = buildAgentContextPrompt([], '用图表说明这次交付')
ok(agentPrompt.includes('island:viz') && agentPrompt.includes('至少输出 1 个'), '关键词问题：带可视化协议并强制至少一个富块')
const plainPrompt = buildAgentContextPrompt([], '解释这段代码')
ok(plainPrompt.includes('island:viz') && !plainPrompt.includes('至少输出 1 个'), '普通问题：带协议说明但不强制可视化')
ok(agentPrompt.indexOf('【当前问题】') > agentPrompt.indexOf('island:viz'), '当前问题放在协议说明之后（最后一条是任务）')

console.log(failed === 0 ? '\n✅ 富视觉块协议全部通过' : `\n❌ ${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
