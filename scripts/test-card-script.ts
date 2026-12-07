// 知识卡片脚本层单测：逐字校验 / 结构重组 / 示例脚本（raw node 直跑）。
// 运行：node --experimental-strip-types scripts/test-card-script.ts

import { parseDoc } from '../src/renderer/src/logic/docModel.ts'
import { parseCardScript, demoCardScript, buildCardPrompt, chunkProse, paginateFull, CARD_THEMES, ACCENT_PRESETS, accentOf } from '../src/renderer/src/logic/cardScript.ts'
import { blockText, type DocBlock } from '../src/renderer/src/logic/docModel.ts'

let failed = 0
const ok = (cond: boolean, msg: string): void => {
  console.log((cond ? '✓' : '✗') + ' ' + msg)
  if (!cond) failed++
}

const md = '# 深度随笔\n\n如果你之前从没动过笔，那就从今天开始写。\n\n先叠个甲，我说的绝非上学那会儿老师逼你凑字数的命题作文。我聊的是一样极其强悍的底层武器：它能让你学得更快、想得更深。\n\n真正的价值创造者，会主动为自己的人生选定一条向上的轨道，死磕那些真正能推动自己往前走的兴趣与技能。\n\n这件事的代价高得吓人，偏偏真正在乎的人寥寥无几。'
const doc = parseDoc(md)

console.log('[合法脚本]')
const good = parseCardScript(JSON.stringify({
  series: '深度随笔',
  pages: [
    { k: 'cover', title: '为什么劝你写深度随笔', sub: '抢救你最宝贵的资产：大脑' },
    { k: 'point', title: '底层武器', body: ['它能让你学得更快、想得更深'], quote: '这件事的代价高得吓人' },
    { k: 'point', title: '价值创造者', body: ['会主动为自己的人生选定一条向上的轨道'] },
    { k: 'end', title: '开始写', sub: '从今天开始', quote: '如果你之前从没动过笔，那就从今天开始写' }
  ]
}), doc)
ok(!good.error && !!good.script, '合法脚本通过')
ok(good.script?.pages.length === 4, '四张卡片')
ok(good.script?.pages[0].k === 'cover' && good.script?.pages[3].k === 'end', '封面在前结尾在后')

console.log('[逐字红线]')
const bad = parseCardScript(JSON.stringify({
  series: '系列',
  pages: [
    { k: 'cover', title: '封面标题在这里' },
    { k: 'point', title: '页一', body: ['这句是编造的要点'], quote: '被改过的金句子' },
    { k: 'point', title: '页二', body: ['它能让你学得更快、想得更深'] }
  ]
}), doc)
ok(bad.script && bad.script.pages.length === 3 && bad.script.pages[bad.script.pages.length - 1].k === 'end', `幻觉要点被拒、干净卡片保留且自动补结尾（${bad.script?.pages.length} 页）`)
ok(bad.rejected.some((r) => r.includes('原文中没有这个句子')), '拒绝原因记录')
ok(!bad.script?.pages.some((p) => p.quote === '被改过的金句子'), '改字金句被剥')
// 幻觉金句不能挤占要点名额：4 条有效要点必须全部保留
const fourBody = parseCardScript(JSON.stringify({
  series: '数量',
  pages: [{ k: 'point', title: '四条要点', body: ['它能让你学得更快、想得更深', '真正的价值创造者，会主动为自己的人生选定一条向上的轨道', '这件事的代价高得吓人', '如果你之前从没动过笔，那就从今天开始写'], quote: '被改过的金句子' }]
}), doc)
const fourPoint = fourBody.script?.pages.find((p) => p.k === 'point')
ok(fourPoint?.body?.length === 4 && fourPoint.quote === undefined, `幻觉金句不影响要点数量（${fourPoint?.body?.length} 条）`)

console.log('[结构重组]')
const messy = parseCardScript(JSON.stringify({
  series: '',
  pages: [
    { k: 'point', title: '开头的要点页' },
    { k: 'cover', title: '迟到的封面', sub: '副题' },
    { k: 'end', title: '结尾一', body: ['它能让你学得更快、想得更深'] },
    { k: 'point', title: '结尾后的要点页', body: ['如果你之前从没动过笔'] },
    { k: 'end', title: '结尾二' }
  ]
}), doc)
ok(messy.script?.pages[0]?.k === 'cover', '封面提到最前（中途出现的封面被提为封面）')
ok(messy.script?.pages[messy.script.pages.length - 1]?.k === 'end', '结尾在最后')
ok(!messy.script?.pages.some((p, i) => i > 0 && i < messy.script!.pages.length - 1 && p.k !== 'point'), '中间只有要点页')
ok(!!messy.script?.series, '空系列名有兜底')

console.log('[防御式解析]')
ok(parseCardScript('not json', doc).error?.includes('不是合法 JSON'), '非 JSON 报错')
ok(parseCardScript('{"series":"x"}', doc).error?.includes('没有产出卡片'), '无卡片报错')
// 代码围栏 / 前后解释文字：模型最常见的长尾偏差，不能整份丢弃
const fenced = parseCardScript('好的，下面是卡片：\n```json\n' + JSON.stringify({
  series: '围栏',
  pages: [{ k: 'point', title: '围栏页', body: ['它能让你学得更快、想得更深'] }]
}) + '\n```\n希望你喜欢。', doc)
ok(!!fenced.script && fenced.script.pages.some((p) => p.title === '围栏页'), '围栏与前后解释被剥离后正常解析')
// 输出被 max_tokens 截断：保留截断前完整的 page，并如实记录
const truncated = '{"series":"截断","pages":[{"k":"point","title":"完整页","body":["它能让你学得更快、想得更深"]},{"k":"point","title":"半页","body":["真正的价值'
const salvaged = parseCardScript(truncated, doc)
ok(!!salvaged.script && salvaged.script.pages.some((p) => p.title === '完整页'), '截断 JSON 救回完整卡片')
ok(salvaged.rejected.some((r) => r.includes('长度上限')), '截断被如实记录（不静默）')
ok(!salvaged.script?.pages.some((p) => p.title === '半页'), '截断处的半页不进入结果')
const empty = parseCardScript(JSON.stringify({ series: 'x', pages: [{ k: 'point', title: '只有标题的空页' }] }), doc)
ok(empty.script === null || empty.script.pages.length === 0, '空要点页全灭')
ok(parseCardScript(JSON.stringify({ series: 'x', pages: [{ k: 'cover', title: '四字标题' }] }), doc).script?.pages[0].k === 'cover', '缺结尾自动补齐')

console.log('[示例脚本]')
const demo = demoCardScript(doc, '深度随笔')
ok(demo.pages[0].k === 'cover' && demo.pages[demo.pages.length - 1].k === 'end', '示例脚本结构完整')
ok(demo.pages.filter((p) => p.k === 'point').length >= 1, '示例有要点页')
ok(demo.pages.every((p) => p.quote === undefined || p.quote.length <= 90), '示例金句长度受限')
const demoAnchored = demo.pages.flatMap((p) => [...(p.body || []), ...(p.quote ? [p.quote] : [])])
ok(demoAnchored.every((t) => t.length > 0), '示例要点非空')

console.log('[提示词]')
const { system, user } = buildCardPrompt(doc, '深度随笔')
ok(system.includes('逐字摘自原文'), '提示词含逐字红线')
ok(system.includes('"k": "cover"'), '提示词含结构契约')
ok(/^\[\d+\] /m.test(user), '输入带编号')

console.log('[主题]')
ok(CARD_THEMES.length === 6 && CARD_THEMES.every((t) => t.bg && t.ink && t.accent && t.rule && t.padX > 40), '六套主题数据完整（含版式签名）')
ok(ACCENT_PRESETS.length >= 9 && ACCENT_PRESETS.every((p) => p.id === 'auto' || p.light), '强调色预设可选')
ok(accentOf(CARD_THEMES[0], 'auto') === CARD_THEMES[0].accent, '随主题 = 主题自带强调色')
ok(accentOf(CARD_THEMES.find((t) => t.mode === 'dark')!, 'indigo') !== accentOf(CARD_THEMES[0], 'indigo'), '深色主题用亮变体')
ok(CARD_THEMES.every((t) => t.bg.toLowerCase() !== '#ffffff' && t.ink.toLowerCase() !== '#000000'), '不用纯白纯黑')

console.log(failed ? `\n[主题] 已有 ${failed} 项失败（继续跑完整套）` : '\n[主题] 全部通过')

/* ---------------- 全文分页（默认卡片模式） ---------------- */

console.log('[全文分页]')
const fullDoc = parseDoc([
  '# 深度随笔',
  '',
  '如果你之前从没动过笔，那就从今天开始写。',
  '',
  '## 一、互联网没死',
  '',
  '社交媒体和 AI，正在对人类文明构成直接威胁。这句话听起来像疯话，但数据支持它。',
  '',
  '真正的价值创造者，会主动为自己的人生选定一条向上的轨道，死磕那些真正能推动自己往前走的兴趣与技能。',
  '',
  '## 二、为什么是随笔',
  '',
  '- 短内容：被动接收',
  '- 长随笔：主动推理',
  '- 关键在停留时长',
  '',
  '| 维度 | 快餐 | 随笔 |',
  '| --- | --- | --- |',
  '| 时长 | 1 分钟 | 20 分钟 |'
].join('\n'))
const full = paginateFull(fullDoc, '深度随笔')
ok(full.pages.length >= 3, `分页出 ${full.pages.length} 页`)
ok(full.pages[0].k === 'cover' && full.pages[full.pages.length - 1].k === 'end', '首尾是封面与结尾')
const allText = full.pages.flatMap((p) => p.blocks.map((b) => blockText(b))).join('').replace(/\s/g, '')
const need = ['如果你之前从没动过笔', '社交媒体和 AI', '真正的价值创造者', '短内容', '关键在停留时长', '时长'].map((x) => x.replace(/\s/g, ''))
ok(need.every((x) => allText.includes(x)), '原文逐字完整（含列表项与表格）')
ok(full.pages.some((p) => p.title === '一、互联网没死') || allText.includes('一、互联网没死'), '章节标题保留')
ok(!allText.startsWith('深度随笔'), '文章题目不在正文重复')
// 结构保留：列表与表格以块存在，而不是被拼成纯文本
const kinds = new Set(full.pages.flatMap((p) => p.blocks.map((b) => b.k)))
ok(kinds.has('list') && kinds.has('table') && kinds.has('p'), `块结构保留（${[...kinds].join(',')}）`)
// 超长段落必须被切开，不能靠裁剪
const longDoc = parseDoc('正文。\n\n' + '这一句很长。'.repeat(200))
const longFull = paginateFull(longDoc, '长文')
ok(longFull.pages.length >= 2 && longFull.pages.every((p) => p.blocks.every((b) => blockText(b).length < 1200)), '超长段落句级切分')
// 连续标题不丢
const twoH = paginateFull(parseDoc('## 甲\n\n## 乙\n\n正文段落够长一些。'), '标题测试')
const twoText = twoH.pages.flatMap((p) => [p.title || '', ...p.blocks.map((b) => blockText(b))]).join('|')
ok(twoText.includes('甲') && twoText.includes('乙'), '连续标题都保留')
// 文档以标题结尾
const tailH = paginateFull(parseDoc('正文段落够长一些。\n\n## 后记'), '后记测试')
ok(tailH.pages.flatMap((p) => [p.title || '', ...p.blocks.map((b) => blockText(b))]).join('|').includes('后记'), '文末标题不丢')
ok(paginateFull(parseDoc(''), '空').pages.length === 2, '空文档也是封面+结尾')

// 长文分部分编排：切块完整、提示词要求覆盖所有小节、无封面也能解析要点
const longText = Array.from({ length: 40 }, (_, i) => `第 ${i + 1} 段：真正的深度写作要求你在一个问题上停留足够久，注意力是可以被训练的肌肉。`).join(String.fromCharCode(10, 10))
const chunkDoc = parseDoc(longText)
const chunks = chunkProse(chunkDoc, 400)
ok(chunks.length >= 3, `长文切成 ${chunks.length} 块`)
const chunkChars = chunks.flat().map((b) => blockText(b)).join('').replace(/\s/g, '')
ok(chunkChars === longText.replace(/\s/g, ''), '分块后字符不丢')
const partPrompt = buildCardPrompt(chunks[1], '长文', { pointsOnly: true, part: { index: 2, total: chunks.length } })
ok(partPrompt.system.includes('不要输出 cover') && partPrompt.system.includes('每页 3-4 条要点'), '分块提示词要求多点覆盖且不要封面')
const pointOnly = parseCardScript(JSON.stringify({ series: '长文', pages: [{ k: 'point', title: '要点一', body: ['真正的深度写作要求你在一个问题上停留足够久'] }] }), chunks[1], { requireCover: false })
ok(!!pointOnly.script && pointOnly.script.pages.some((p) => p.k === 'point'), '无封面时也能解析要点页')

// [实测分页] 2026-12-06 用户实测：导出每页下半页整片空白。
// 根因是估算器把标题估高、把容量算小；实测模式必须按真实高度装满每一页。
console.log('[实测分页]')
const measDoc = parseDoc(['## 章一', '', ...Array.from({ length: 20 }, (_, i) => `第 ${i + 1} 段。`), '', '## 章二', '', ...Array.from({ length: 4 }, (_, i) => `后记 ${i + 1}。`)].join('\n\n'))
// 每块统一 100px、有标题页容量 500、无标题页容量 600：无标题页应装 6 块（不是 4 块）
const meas = { blockH: () => 100, capNoTitle: 600, capWithTitle: 500 }
const mp = paginateFull(measDoc, '实测', { measure: meas })
const mPages = mp.pages.filter((p) => p.k === 'content')
ok(mPages.length >= 3, `实测分页出 ${mPages.length} 个内容页`)
const filled = mPages.filter((p) => !p.title).map((p) => p.blocks.length)
ok(filled.some((n) => n === 6), `无标题页按实测容量装满 6 块（实测 ${filled.join('/')}）`)
ok(mPages.every((p) => p.blocks.length > 0 || p.title), '每页都有内容或标题')
const titled = mPages.filter((p) => p.title)
ok(titled.every((p) => p.blocks.length <= 5), '有标题页用更小的实测容量（≤5 块）')
// 结尾页数据：文末金句逐字取自原文 + 字数/时长
const endPage = mp.pages[mp.pages.length - 1]
ok(endPage.k === 'end' && !!endPage.quote && endPage.quote.includes('后记'), '结尾页金句取自原文末段')
ok(typeof endPage.chars === 'number' && endPage.chars > 0, '结尾页带全文字数')
ok(typeof endPage.minutes === 'number' && endPage.minutes >= 1, '结尾页带阅读时长')
// 页首标题 + 首块在标题容量下放不下、但在无标题容量下放得下：不能留下「只有标题」的半空页
const NL = String.fromCharCode(10)
const demote = paginateFull(parseDoc(['## 章节标题', '', '这一段足够长，长到无法和有标题的页面共存。'].join(NL)), '降级测试', {
  measure: { blockH: (b) => (b.k === 'h' ? 100 : 600), capNoTitle: 700, capWithTitle: 500 }
})
ok(demote.pages.every((p) => p.k !== 'content' || p.blocks.length > 0), '不会生成只有标题的空白内容页')
// 批注围栏语言名变体：预览认识的写法，解析/精读笔记也必须认识
const variant = parseDoc(['正文。', '', '```anno', '{"k":"note","t":"变体围栏也要识别"}', '```'].join(NL))
ok(variant.some((b) => b.k === 'anno'), 'anno/island-anno 围栏变体识别一致')
// 超长单行代码：按 36 字符折断（字符一个不丢），否则一行就溢出整页
const hugeLine = 'x'.repeat(500)
const codeDoc = parseDoc(['```js', hugeLine, '```'].join(NL))
const codePages = paginateFull(codeDoc, '代码', { measure: { blockH: () => 5000, capNoTitle: 1000, capWithTitle: 800 } })
const codeLines = codePages.pages.flatMap((p) => p.blocks.filter((b) => b.k === 'code').map((b) => (b.k === 'code' ? b.code : '').split(NL))).flat()
ok(codeLines.length > 1 && codeLines.every((l) => [...l].length <= 36), `超长单行被折断（${codeLines.length} 行）`)
ok(codeLines.join('') === hugeLine, '折断后字符一个不丢')
// 超长单行引用/列表项：按句切分，字符一个不丢，且不会一行占满整页
const hugeQuote = '这是一句非常长的引用，'.repeat(40)
const qDoc = parseDoc(['> ' + hugeQuote].join(NL))
const qPages = paginateFull(qDoc, '引用', { measure: { blockH: () => 5000, capNoTitle: 1000, capWithTitle: 800 } })
const qLines = qPages.pages.flatMap((p) => p.blocks.filter((b) => b.k === 'quote').flatMap((b) => (b.k === 'quote' ? b.lines : [])))
ok(qLines.length > 1 && qLines.every((l) => [...l].length <= 200), `超长引用按句切分（${qLines.length} 行）`)
ok(qLines.join('').replace(/\s/g, '') === hugeQuote.replace(/\s/g, ''), '引用切分后字符不丢')
const hugeItem = '这是一个非常长的列表项，'.repeat(30)
const lDoc = parseDoc(['- ' + hugeItem].join(NL))
const lPages = paginateFull(lDoc, '列表', { measure: { blockH: () => 5000, capNoTitle: 1000, capWithTitle: 800 } })
const lItems = lPages.pages.flatMap((p) => p.blocks.filter((b) => b.k === 'list').flatMap((b) => (b.k === 'list' ? b.items.map((x) => x.text) : [])))
ok(lItems.length > 1 && lItems.join('').replace(/\s/g, '') === hugeItem.replace(/\s/g, ''), '超长列表项按句切分且字符不丢')
// 任务项：只有第一片保留勾选框，其余片降为普通条目
const hugeTask = '完成这个非常长的任务描述，'.repeat(30)
const tDoc = parseDoc(['- [ ] ' + hugeTask].join(NL))
const tPages = paginateFull(tDoc, '任务', { measure: { blockH: () => 5000, capNoTitle: 1000, capWithTitle: 800 } })
const tItems = tPages.pages.flatMap((p) => p.blocks.filter((b) => b.k === 'list').flatMap((b) => (b.k === 'list' ? b.items : [])))
ok(tItems.length > 1 && tItems[0].task === true && tItems.slice(1).every((x) => x.task !== true), '超长任务项只保留一个勾选框')
ok(tItems.map((x) => x.text).join('').replace(/\s/g, '') === hugeTask.replace(/\s/g, ''), '任务项切分后字符不丢')
// 单个超长表格单元格：整行展开为「表头：内容」段落，数据完整、可跨页
const hugeCell = '这是一段极其冗长的表格单元格内容，'.repeat(60)
const tableDoc = parseDoc(['| 字段 | 说明 |', '| --- | --- |', `| 长字段 | ${hugeCell} |`].join(NL))
const tbPages = paginateFull(tableDoc, '表格', { measure: { blockH: () => 5000, capNoTitle: 1000, capWithTitle: 800 } })
const tbTexts = tbPages.pages.flatMap((p) => p.blocks.map((b) => blockText(b)))
const tbCellText = tbTexts.filter((x) => x.startsWith('说明：')).map((x) => x.replace(/^说明：/, '')).join('')
ok(tbTexts.some((x) => x.startsWith('字段：')) && tbCellText.replace(/\s/g, '') === hugeCell.replace(/\s/g, ''), '超长表格行展开为表头:内容且数据完整')
ok(tbPages.pages.every((p) => p.k !== 'content' || p.blocks.every((b) => b.k !== 'table' || (b.k === 'table' && b.rows.length <= 8))), '表格按行分页（每页 ≤8 行）')

console.log(failed ? `\n${failed} 项失败` : '\n全部通过')
if (failed) process.exit(1)
