// 知识卡片脚本层单测：逐字校验 / 结构重组 / 示例脚本（raw node 直跑）。
// 运行：node --experimental-strip-types scripts/test-card-script.ts

import { parseDoc } from '../src/renderer/src/logic/docModel.ts'
import { parseCardScript, demoCardScript, buildCardPrompt, paginateFull, CARD_THEMES } from '../src/renderer/src/logic/cardScript.ts'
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
ok(CARD_THEMES.length === 4 && CARD_THEMES.every((t) => t.bg && t.ink && t.accent && t.rule), '四套主题数据完整')
ok(CARD_THEMES.every((t) => t.bg.toLowerCase() !== '#ffffff' && t.ink.toLowerCase() !== '#000000'), '不用纯白纯黑')

console.log(failed ? `\n${failed} 项失败` : '\n全部通过')
if (failed) process.exit(1)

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

console.log(failed ? `\n${failed} 项失败` : '\n全部通过')
if (failed) process.exit(1)
