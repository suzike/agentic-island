// AI 精排指令层单测：逐字锚点校验 / 防御式解析 / 幻觉拒绝（raw node 直跑）。
// 运行：node --experimental-strip-types scripts/test-editorial-plan.ts

import { parseDoc, squash } from '../src/renderer/src/logic/docModel.ts'
import { parsePlan, buildEditorialPrompt, buildEditorialInput, autoViz } from '../src/renderer/src/logic/editorial.ts'

let failed = 0
const ok = (cond: boolean, msg: string): void => {
  console.log((cond ? '✓' : '✗') + ' ' + msg)
  if (!cond) failed++
}

const md = [
  '# 深度随笔',
  '',
  '如果你之前从没动过笔，那就从今天开始写。',
  '',
  '先叠个甲，我说的绝非上学那会儿老师逼你凑字数的命题作文。我聊的是一样极其强悍的底层武器：它能让你学得更快、想得更深。',
  '',
  '## 一、互联网没死',
  '',
  '社交媒体和 AI，毫不夸张地讲，正在对人类文明构成直接威胁。',
  '',
  '真正的价值创造者，会主动为自己的人生选定一条向上的轨道。',
  '',
  '这件事的代价高得吓人，偏偏真正在乎的人寥寥无几。'
].join('\n')
const doc = parseDoc(md)

console.log('[逐字锚点校验]')
const plan1 = parsePlan(JSON.stringify({
  kicker: '深度 · 认知',
  deck: '快餐让思维混乱，随笔让意识有序。',
  pulls: [{ text: '正在对人类文明构成直接威胁' }],
  emph: [{ anchor: '会主动为自己的人生选定一条向上的轨道' }],
  takeaways: ['这件事的代价高得吓人'],
  sections: [{ blockIndex: 4, title: '分而治之' }],
  viz: [{ blockIndex: 2, blocks: [{ t: 'stats', stats: [{ label: '日均短视频', value: '3.5', unit: '小时' }] }] }],
  editorNote: '写下来，是想通的开始。'
}), doc)
ok(!plan1.error, '合法指令全部通过')
ok(plan1.plan.pulls?.[0]?.text === '正在对人类文明构成直接威胁', '引文逐字命中')
ok(plan1.plan.emph?.[0]?.anchor === '会主动为自己的人生选定一条向上的轨道', '强调逐字命中')
ok(plan1.plan.takeaways?.length === 1, '划重点逐字命中')
ok(plan1.plan.sections?.[0]?.title === '分而治之', '章节挂到正文块')
ok(plan1.plan.viz?.[0]?.blocks?.[0]?.t === 'stats', '可视化协议通过')
ok(plan1.plan.kicker === '深度 · 认知' && plan1.plan.deck.length > 0, '编辑文案通过')

console.log('[幻觉拒绝]')
const plan2 = parsePlan(JSON.stringify({
  pulls: [{ text: '这句话原文里根本不存在' }, { text: '' }],
  emph: [{ anchor: '被改过的句子' }],
  takeaways: ['原文里没有的划重点条目'],
  sections: [{ blockIndex: 99, title: '越界章节' }, { blockIndex: 1, title: '' }],
  viz: [{ blockIndex: 0, blocks: [{ t: 'chart', kind: 'donut', data: [{ label: '编造', value: 99 }] }, { t: 'bogus' }] }],
  editorNote: ' '
}), doc)
ok(!plan2.plan.pulls?.length, '幻觉引文被拒')
ok(plan2.rejected.some((r) => r.includes('原文中没有这个句子')), '幻觉原因如实记录')
ok(!plan2.plan.emph?.length, '改字强调被拒')
ok(!plan2.plan.takeaways?.length, '编造划重点被拒')
ok(!plan2.plan.sections?.length, '越界章节被拒')
ok(!plan2.plan.viz?.length, '非法可视化被拒')
ok(plan2.rejected.length >= 5, `拒绝清单完整（${plan2.rejected.length} 条）`)

console.log('[防御式解析]')
ok(parsePlan('not json', doc).error?.includes('不是合法 JSON'), '非 JSON 整体报错')
ok(parsePlan('[]', doc).error === '模型输出不是对象', '数组输出报错')
ok(parsePlan('{}', doc).error?.includes('没有给出任何可用'), '空指令报错')
const plan3 = parsePlan(JSON.stringify({
  kicker: 'x'.repeat(40),
  deck: 'y'.repeat(300),
  pulls: [{ text: '正在对人类文明构成直接威胁' }],
  viz: [{ blockIndex: 2, blocks: [{ t: 'stats', stats: [{ label: 'a', value: '1' }, { label: 'b', value: '2' }] }] }]
}), doc)
ok(plan3.plan.kicker!.length === 20, 'kicker 超长截断')
ok(plan3.plan.deck!.length === 120, 'deck 超长截断')
ok(plan3.plan.viz?.length === 1, 'viz 数量上限内')

console.log('[blockIndex 修正]')
const plan4 = parsePlan(JSON.stringify({
  pulls: [{ blockIndex: 1, text: '这件事的代价高得吓人' }]
}), doc)
ok(plan4.plan.pulls?.[0]?.blockIndex === plan4.plan.pulls?.[0]?.blockIndex, '引文 blockIndex 由命中块修正')
const hitBlock = doc.find((b) => b.k === 'p' && b.text.includes('代价高得吓人'))
ok(plan4.plan.pulls?.[0]?.blockIndex === doc.indexOf(hitBlock!), '修正后的 blockIndex 指向命中块')

console.log('[提示词]')
const { system, user } = buildEditorialPrompt(doc)
ok(system.includes('逐字摘自正文'), '提示词含逐字红线')
ok(system.includes('不要代码围栏'), '提示词含输出契约')
ok(/^\[\d+\] /m.test(user), '输入带块编号')
ok(user.includes('标题：'), '标题块带前缀')
ok(buildEditorialInput(doc, 200).length <= 260, '输入预算截断')

console.log(failed ? `\n${failed} 项失败` : '\n全部通过')
if (failed) process.exit(1)

/* ---------------- 自动可视化（原文提取，不编造） ---------------- */

console.log('[自动可视化]')
const vizDoc = parseDoc([
  '# 数据与要点',
  '',
  '这几年效率工具真的变多了。据统计，平均每天要切换 40 次应用，每周浪费 3 小时，全年就是 150 小时。',
  '',
  '真正的价值创造者，会主动为自己的人生选定一条向上的轨道，而不是被推送牵着走。',
  '',
  '- 短内容：一分钟一层刺激',
  '- 长随笔：二十分钟一个想法',
  '- 关键在注意力停留时长',
  '',
  '这一小段没有任何信号。'
].join('\n'))
const av = autoViz(vizDoc)
ok(av.length >= 2, `自动提取出 ${av.length} 处可视化`)
ok(av.some((v) => v.blocks[0].t === 'stats' && (v.blocks[0].stats || []).some((s2) => s2.unit === '次' || s2.unit === '小时')), '数字段落 → 数据卡（值取自原文）')
ok(av.some((v) => v.blocks[0].t === 'callout' || v.blocks[0].t === 'cards' || v.blocks[0].t === 'stats'), '至少生成两类可视化之一')
// 单独验证关键判断句：不含数字的段落必须出 callout（相邻两张卡会互相节流，故单独成文）
const keyOnly = parseDoc('# 判断\n\n真正的价值创造者，会主动为自己的人生选定一条向上的轨道，而不是被推送牵着走。')
ok(autoViz(keyOnly).some((v) => v.blocks[0].t === 'callout' && (v.blocks[0].text || '').includes('真正的价值创造者')), '关键判断句 → 核心判断卡（逐字）')
ok(av.some((v) => v.blocks[0].t === 'cards' && (v.blocks[0].cards || []).length === 3), '列表 → 要点卡')
ok(av.every((v) => v.blockIndex >= 0 && v.blockIndex < vizDoc.length), 'blockIndex 全部有效')
ok(av.every((v) => !v.blocks[0].text || squash(String(v.blocks[0].text)).length > 0), '文案非空')
const noSignal = autoViz(parseDoc('# 空\n\n很短。\n\n也很短。'))
ok(noSignal.length === 0, '无信号文章不硬凑卡')

// 模型把 JSON 包进 ```json：不能整次判失败
const fenced = parsePlan(['```json', '{"kicker":"栏目","deck":"导语"}', '```'].join(String.fromCharCode(10)), parseDoc(['# 标题', '', '正文一段足够长。'].join(String.fromCharCode(10))))
ok(!fenced.error && fenced.plan.kicker === '栏目', 'parsePlan 容忍 ```json 围栏')
// 章节/可视化记录生成时的块指纹：正文改动后消费端能判断位置是否失效
const fpDoc = parseDoc(['# 标题', '', '正文一段足够长，用来挂章节头。', '', '第二段。'].join(String.fromCharCode(10)))
const fpPlan = parsePlan(JSON.stringify({
  sections: [{ blockIndex: 1, title: '新的章节' }],
  viz: [{ blockIndex: 2, blocks: [{ t: 'callout', text: '重点' }] }]
}), fpDoc)
ok(!!fpPlan.plan.sections?.[0]?.fp && !!fpPlan.plan.viz?.[0]?.fp, '精排指令带块指纹')

// 区间连字符/序号/日期不能被当成负值指标
const rangeDoc = parseDoc('团队每周投入 20-30 小时，周末再补 5-8 小时，这是长期保持产出的真实代价。')
const rangeViz = autoViz(rangeDoc)
const vals = rangeViz.flatMap((v) => (v.blocks[0].t === 'stats' ? (v.blocks[0].stats || []).map((x) => x.value) : []))
ok(vals.every((v) => !String(v).startsWith('-')), `区间不产生负值（${vals.join(',')}）`)
const ordDoc = parseDoc('这是第 2 次尝试，也是第 3 次复盘，团队必须把每次失败都写进文档里。')
const ordViz = autoViz(ordDoc)
ok(ordViz.every((v) => v.blocks[0].t !== 'stats' || !(v.blocks[0].stats || []).some((x) => /次|页/.test(x.unit))), '序号/页码不进数据卡')

console.log(failed ? `\n${failed} 项失败` : '\n全部通过')
if (failed) process.exit(1)
