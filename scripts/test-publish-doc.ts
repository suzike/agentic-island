// 精读/精排/发布链路的文档模型与公众号投影单测（零依赖，raw node 直跑）。
// 运行：node --experimental-strip-types scripts/test-publish-doc.ts

import {
  parseDoc, parseInline, inlineText, locateInline, wrapMark, unwrapMark, markAt, annoFence, parseAnno,
  blockRange, insertAfter, removeAnno, replaceAnno, applyPatch, softJoin, vizOf,
  findAnchorBlock, findAnchorBlockLoose, blockAtLine, docPlainText, proseOf,
  type Anno, type InlineToken
} from '../src/renderer/src/logic/docModel.ts'
import { buildWechat, wxTheme, docPlain, lintWechatHtml, WX_THEMES } from '../src/renderer/src/logic/wechatHtml.ts'
import { parseCardScript } from '../src/renderer/src/logic/cardScript.ts'
import { parsePlan } from '../src/renderer/src/logic/editorial.ts'

let failed = 0
const ok = (cond: boolean, msg: string): void => {
  console.log((cond ? '✓' : '✗') + ' ' + msg)
  if (!cond) failed++
}

/* ---------------- 行内解析 ---------------- */

console.log('[行内解析]')
ok(inlineText(parseInline('这是**重点**和`code`以及*斜体*~~删除~~')) === '这是重点和code以及斜体删除', '行内标记剥除')
ok(parseInline('前面==重点==后面==g:金句==尾').filter((t) => t.t === 'mark').length === 2, '划线与带色划线')
ok(inlineText(parseInline('if a == b and c == d')) === 'if a == b and c == d', '等号比较不误判成划线')
ok(parseInline('见 https://example.com/x?y=1). 后文').some((t) => t.t === 'url' && t.v === 'https://example.com/x?y=1'), '裸网址（句末标点除外）')
ok(parseInline('[文字]{注音}').every((t) => t.t === 'text'), '非链接方括号不误判')
ok(parseInline('**粗体里有 `code` 和 [链](https://a.b/c)**').some((t) => t.t === 'strong'), '嵌套行内')

/* ---------------- 软换行 ---------------- */

console.log('[软换行]')
ok(softJoin(['先叠个甲。我说的绝非上学那会儿', '老师逼你凑字数的命题作文']) === '先叠个甲。我说的绝非上学那会儿老师逼你凑字数的命题作文', '中文行拼接不插空格')
ok(softJoin(['the quick', 'brown fox']) === 'the quick brown fox', '西文行拼接插空格')

/* ---------------- 文档块 ---------------- */

console.log('[文档块]')
const md = '# 标题\n\n第一段 **粗** 文字。\n\n- 项一\n- 项二\n  - 子项\n\n> 引用\n\n```ts\nconst a = 1\n```\n\n| a | b |\n|---|:-:|\n| 1 | 2 |\n\n![图](https://x/y.png)\n\n---\n\n$$x^2$$\n'
const doc = parseDoc(md)
ok(doc.map((b) => b.k).join(' ') === 'h p list quote code table img hr math', '块类型齐全')
ok(doc.every((b) => b.line >= 0 && b.lineCount >= 1), '块带源文行号')
const r1 = blockRange(md, doc[1])
ok(md.slice(r1.start, r1.end) === '第一段 **粗** 文字。', '块源文区间（LF）')
const r2 = blockRange(md.replace(/\n/g, '\r\n'), doc[1])
ok(r2.end > r2.start && r2.end <= md.length + 3, '块源文区间（CRLF 不越界）')
ok(findAnchorBlock(doc, '项一') === 2, '逐字锚点找块')
ok(findAnchorBlockLoose(doc, '项一' + String.fromCharCode(10, 10) + '项二') >= 0, '跨块选区也能落到起始块（不再退到文末）')
ok(blockAtLine(doc, 0) === 0, '行号定位')
ok(proseOf(doc).every((b) => b.k !== 'anno' && b.k !== 'viz' && b.k !== 'plan'), 'proseOf 滤掉图层')

/* ---------------- 批注 ---------------- */

console.log('[批注]')
const anno: Anno = { id: 'a1', k: 'note', q: '第一段', t: '我的笔记', by: 'me', at: 1 }
const fence = annoFence(anno)
ok(fence.startsWith('```island:anno\n') && fence.endsWith('\n```'), '批注围栏形状')
const back = parseAnno(fence.split('\n').slice(1, -1).join('\n'))
ok(back?.id === 'a1' && back.k === 'note' && back.t === '我的笔记', '批注往返')
ok(parseAnno('{oops') === null, '坏 JSON 返回 null')
ok(parseAnno('{"k":"ask","t":"问题"}')?.a === undefined, '非 ask 类型不带回答')
const ask = parseAnno('{"k":"ask","t":"问题","a":"回答"}')
ok(ask?.a === '回答', 'ask 带回答')
ok(parseAnno('{"k":"quotes","items":["一","二"]}')?.items?.length === 2, '金句条目')
ok(parseAnno('{"k":"glossary","terms":[{"term":"词","def":"义"}]}')?.terms?.length === 1, '术语表')
ok(parseAnno('{"k":"glossary","terms":' + JSON.stringify(Array.from({ length: 15 }, (_, i) => ({ term: '词' + i, def: '义' }))) + '}')?.terms?.length === 12, '术语上限 12 条截断')
ok(parseAnno('{"k":"quotes","items":' + JSON.stringify(Array.from({ length: 15 }, (_, i) => '条目' + i)) + '}')?.items?.length === 12, '条目上限 12 条截断')
ok(parseAnno('{"k":"glossary","terms":[{"term":"词","def":"义"},null,42,{"def":"没有术语"}]}')?.terms?.length === 1, '畸形术语条目丢弃')
ok(parseAnno('{"t":"只有内容"}') !== null, '未知类型退化为笔记')
ok(parseAnno('{"k":"note"}') === null, '空批注拒绝')
const id1 = parseAnno('{"k":"remark","t":"手写批注"}')?.id
ok(!!id1 && id1 === parseAnno('{"k":"remark","t":"手写批注"}')?.id, '无 id 批注的内容哈希 id 稳定')

const md2 = md.trimEnd() + '\n\n' + annoFence({ id: 'a2', k: 'ask', t: '问题', a: '回答', by: 'ai' }) + '\n'
const p = insertAfter(md2, parseDoc(md2)[1], fence)
const md3 = applyPatch(md2, p)
const annos = parseDoc(md3).filter((b) => b.k === 'anno')
ok(annos.length === 2 && annos[0].k === 'anno' && annos[0].anno.id === 'a1', '段后插入批注')
const rm = removeAnno(md3, 'a1')
ok(!!rm && parseDoc(applyPatch(md3, rm)).filter((b) => b.k === 'anno').length === 1, '按 id 删除批注')
const rep = replaceAnno(md3, 'a2', { ...anno, id: 'a2', k: 'todo', items: ['做一件事'] })
ok(!!rep && (parseDoc(applyPatch(md3, rep)).find((b) => b.k === 'anno' && b.anno.id === 'a2') as { anno: Anno } | undefined)?.anno.k === 'todo', '按 id 替换批注')
ok(removeAnno(md, '不存在') === null, '删除不存在的批注返回 null')

/* ---------------- 逐字锚点 ---------------- */

console.log('[逐字锚点]')
ok(locateInline('前面 **这是被批注的** 重点文字 后面', '这是被批注的重点')?.start === 5, '锚点跨标记定位')
ok(locateInline('abc', 'xyz') === null, '锚点找不到返回 null')
ok(locateInline('写  作   与\n思考', '写作与思考') !== null, '锚点忽略空白差异')

/* ---------------- 划线包裹 ---------------- */

console.log('[划线包裹]')
const marksOf = (tokens: InlineToken[]): string =>
  tokens.map((t) => (t.t === 'mark' ? inlineText((t as { inner: InlineToken[] }).inner) : 'inner' in t ? marksOf((t as { inner: InlineToken[] }).inner) : '')).join('')
const WRAP_CASES: Array<[string, string]> = [
  ['前面**这是重点**后面', '这是重点'],
  ['前面**这是**重点后面', '这是重点'],
  ['前面**这是**重点后面', '这是'],
  ['前面`代码`后面', '代码'],
  ['前面`代码`后面', '面代码后'],
  ['前面`代码`后面', '面`代码'],
  ['看 [链接文字](https://x.y/z) 结尾', '链接文字'],
  ['看 [链接文字](https://x.y/z) 结尾', '链接文'],
  ['已有==划线==内容', '划线'],
  ['已有==划线==内容', '划线内'],
  ['已有==划线==内容', '线内容'],
  ['***粗斜***尾', '粗斜'],
  ['普通文字', '普通文字'],
  ['甲**乙**丙`丁`戊', '乙丙'],
  ['甲**乙**丙`丁`戊', '丙'],
  ['**乙丙**丁', '丙丁'],
  ['**乙丙丁**', '丙丁'],
  ['**乙丙**丁戊', '丙丁'],
  ['甲`乙`**丙**丁', '甲乙丙'],
  ['**乙丙**丁戊', '乙丙丁'],
  ['**乙丙**丁戊', '甲']
]
let wrapBad = 0
for (const [src, a] of WRAP_CASES) {
  const out = wrapMark(src, a)
  if (out === null) continue
  const marked = marksOf(parseInline(out))
  if (marked !== a || inlineText(parseInline(out)) !== inlineText(parseInline(src)) || (out.match(/==/g) || []).length % 2 !== 0) wrapBad++
}
ok(wrapBad === 0, `划线包裹 21 例往返不变量（bad=${wrapBad}）`)
ok(wrapMark('前面**这是重点**后面', '这是重点') === '前面==**这是重点**==后面', '粗体整体划线包在外面')
ok(wrapMark('前面`代码`后面', '面`代码') === null, '切到代码定界符拒绝')
ok(wrapMark('普通文字', '不存在') === null, '找不到锚点拒绝')

/* ---------------- 可视化围栏 ---------------- */

console.log('[可视化围栏]')
ok(vizOf('[{"t":"callout","text":"hi","tone":"info"}]')?.[0]?.t === 'callout', 'viz 围栏解析')
ok(vizOf('not json').length === 0, '坏 viz 返回空')
ok(docPlainText(parseDoc('# A\n\n正文 B\n\n```island:plan\n{}\n```')) === '# A\n\n正文 B', '纯文本只含正文')

/* ---------------- 公众号投影 ---------------- */

console.log('[公众号投影]')
const article = [
  '# 深度随笔',
  '',
  '先叠个甲，我说的绝非上学那会儿老师逼你凑字数的命题作文。我聊的是一样极其强悍的底层武器。',
  '',
  '## 一、互联网没死',
  '',
  '> 文字作为主导媒介，很可能是民主制度得以运转的前提条件 —— 尼尔',
  '',
  '社交媒体和 AI，毫不夸张地讲，正在对人类文明构成直接威胁。详见 [一篇研究](https://example.com/paper) 与 https://example.org/x?a=1 。',
  '',
  '- **短内容**：一分钟一层刺激',
  '- **长随笔**：二十分钟一个想法',
  '',
  '1. 选一个你真正在意的问题',
  '2. 连续写二十分钟',
  '',
  '| 维度 | 快餐 | 随笔 |',
  '| --- | :-: | --- |',
  '| 时长 | 1 分钟 | 20 分钟 |',
  '',
  '```ts',
  'const a = 1',
  '```',
  '',
  '![快餐与随笔](https://example.com/pic.png)',
  '',
  '---',
  '',
  '$x^2$ 结束。'
].join('\n')
const annoDoc = parseDoc(
  article.replace('先叠个甲，我说的绝非上学那会儿老师逼你凑字数的命题作文。我聊的是一样极其强悍的底层武器。',
    '先叠个甲，我说的绝非上学那会儿老师逼你凑字数的命题作文。我聊的是一样极其强悍的底层武器。\n\n' + annoFence({ id: 'n1', k: 'note', q: '底层武器', t: '这个说法有点绝对，但方向我认同。' }) + '\n\n' + annoFence({ id: 'q1', k: 'quotes', items: ['把脑子里散乱的观点打磨得刀刀见血'], by: 'ai' }))
)
const wxDoc = parseDoc(article)
const plan = {
  kicker: '深度 · 认知',
  deck: '快餐让思维混乱，随笔让意识有序。',
  pulls: [{ blockIndex: wxDoc.findIndex((b) => b.k === 'quote'), text: '文字作为主导媒介，很可能是民主制度得以运转的前提条件' }],
  emph: [{ blockIndex: wxDoc.findIndex((b) => b.k === 'p' && b.text.startsWith('社交媒体')), anchor: '正在对人类文明构成直接威胁' }],
  viz: [{ blockIndex: wxDoc.length - 2, blocks: [{ t: 'stats', stats: [{ label: '日均短视频', value: '3.5', unit: '小时' }] }] }],
  takeaways: ['随笔锻炼理解力']
}
const combos = [
  { theme: wxTheme('plain'), magazine: false, plan: null },
  { theme: wxTheme('ink'), magazine: false, plan: null },
  { theme: wxTheme('ink'), magazine: true, plan },
  { theme: wxTheme('noir'), magazine: true, plan }
] as const
for (const [i, c] of combos.entries()) {
  const out = buildWechat(wxDoc, { ...c, meta: { minutes: 6 } })
  ok(out.lint.ok, `组合 ${i}（${c.theme.id}${c.magazine ? '/杂志' : ''}）通过公众号自检 ${JSON.stringify(out.lint.errors)}`)
  ok(!/\n/.test(out.html), `组合 ${i} 输出无换行`)
  ok(out.lint.stats.footnotes === 2, `组合 ${i} 两个外链都转脚注`)
  ok(out.html.includes('参考链接'), `组合 ${i} 有参考链接小节`)
}
const mag = buildWechat(wxDoc, { theme: wxTheme('ink'), magazine: true, plan })
// 标题自带序号（一、）的章节不重复挂 SECTION 标签；无序号章节（由 plan.sections 补在正文段上）才挂
ok(!mag.html.includes('SECTION') && mag.html.includes('一、互联网没死'), '自带序号的章节标题不重复挂编号')
ok(mag.html.includes('“'), '引文模块')
ok(!mag.html.includes('<pre') && !mag.html.includes('class='), '无 pre / class')
ok(mag.plain.startsWith('深度随笔\n\n先叠个甲'), '纯文本以标题开头且不重复')
const withAnno = buildWechat(annoDoc, { theme: wxTheme('ink'), annotations: ['note'] })
ok(withAnno.html.includes('笔记') && !withAnno.html.includes('金句'), '批注按类型过滤')
const noAnno = buildWechat(annoDoc, { theme: wxTheme('ink'), annotations: false })
ok(!noAnno.html.includes('这个说法有点绝对'), 'annotations=false 不带批注')
const annosAll = buildWechat(annoDoc, { theme: wxTheme('ink') })
ok(annosAll.html.includes('笔记') && annosAll.html.includes('金句 · AI'), '默认带全部批注（AI 标注来源）')
ok(docPlain(annoDoc, '深度随笔', ['note']).includes('笔记'), '纯文本带选中的批注')
ok(!docPlain(annoDoc, '深度随笔', false).includes('笔记'), '纯文本不带关闭的批注')

/* ---------------- 强调 / 划线渲染 ---------------- */

console.log('[强调与划线渲染]')
const emphDoc = parseDoc('社交媒体和 AI，毫不夸张地讲，正在对人类文明构成直接威胁。')
const emphOut = buildWechat(emphDoc, { theme: wxTheme('ink'), plan: { emph: [{ blockIndex: 0, anchor: '正在对人类文明构成直接威胁' }] } })
ok(emphOut.html.includes('border-bottom:2px solid'), '精排强调是下划线式')
const markDoc = parseDoc('一句==重点==话')
const markOut = buildWechat(markDoc, { theme: wxTheme('ink') })
ok(markOut.html.includes('background-color:#fff1a8'), '读者划线是荧光底色')
const markOff = buildWechat(markDoc, { theme: wxTheme('ink'), marks: false })
ok(!markOff.html.includes('background-color:#fff1a8') && markOff.html.includes('重点'), 'marks=false 只去样式不删文字')

/* ---------------- 兼容性自检器 ---------------- */

console.log('[兼容性自检]')
ok(lintWechatHtml('<p style="color:#333">好</p>').ok, '干净 HTML 通过')
ok(!lintWechatHtml('<p style="color:#333">a</p>\n<p style="color:#333">b</p>').ok, '块标签间的换行空白判失败')
ok(lintWechatHtml('<p style="color:#333">a <span style="color:#333"> </span> b</p>').ok, '行内元素间的词间空格不误报')
ok(lintWechatHtml('<section style="color:#333"><pre style="color:#333">x</pre></section>').errors.some((e) => e.includes('pre')), 'pre 判失败')
ok(lintWechatHtml('<p style="color:#000000;font-size:16px;line-height:1.8">x</p>').errors.some((e) => e.includes('纯黑')), '纯黑 color 判失败')
ok(lintWechatHtml('<section style="font-size:40px;line-height:0.6;color:#333">”</section>').errors.some((e) => e.includes('行高')), '行高小于字号判失败')
const deep = Array.from({ length: 12 }, () => '<section style="color:#333">').join('') + 'x' + '</section>'.repeat(12)
ok(!lintWechatHtml(deep).ok, '嵌套超 10 层判失败')
ok(lintWechatHtml('<p style="color:#333">a</p><p style="color:#333">b</p>').ok, '相邻块无空白通过')
ok(lintWechatHtml('<img src="https://a/b.png" style="max-width:100%">').stats.images.external === 1, '外链图片计数')
ok(WX_THEMES.length >= 6 && WX_THEMES.every((t) => t.ink !== '#000000'), '六套主题墨色都不是纯黑')
ok(lintWechatHtml('<p style="color:#333">这篇文章讨论 class=box 与 id=main 的写法</p>').ok, '正文提到 class=/id= 不误报')

/* ---------------- 纯文本降级 ---------------- */

console.log('[纯文本降级]')
const vizDoc = parseDoc('```island:viz\n[{"t":"callout","text":"要点框","tone":"info"},{"t":"chart","kind":"donut","data":[{"label":"甲","value":1}]}]\n```')
ok(docPlain(vizDoc, '标题', false).includes('要点框'), '纯文本含 viz 降级文本')
ok(docPlain(parseDoc('```island:viz\n[{"t":"mystery"}]\n```'), '标题', false).length >= 0, '未知 viz 类型不炸')
ok(buildWechat(parseDoc('# 杂志\n\n开头段落，够长 enough for the opener 布局测试。'), { theme: wxTheme('ink'), magazine: true, plan: { viz: [{ blockIndex: 1, blocks: [{ t: 'callout', text: '标题块后的可视化' }] }] } }).html.includes('标题块后的可视化'), '标题开章节上的 viz 不被吞')

/* ---------------- 第二轮极限矩阵回归（2026-12-06 实测缺陷） ---------------- */

console.log('[转义场景划线]')
const esc1 = wrapMark('前缀\\*然后锚点内容尾巴', '锚点内容')
ok(esc1 === '前缀\\*然后==锚点内容==尾巴', `转义后划线位置正确（${JSON.stringify(esc1)}）`)

console.log('[精排强调不产垃圾]')
const emphBad = buildWechat(parseDoc('他强调**核心结论**必须执行，其余可以商量。'), {
  theme: wxTheme('ink'),
  plan: { emph: [{ blockIndex: 0, anchor: '核心结论必须执行' }] }
})
ok(!emphBad.html.includes('==e:'), '跨界强调放弃而非产裸标记')
ok(emphBad.html.includes('核心结论'), '原句文字不丢')

console.log('[lint 不误伤合法内容]')
ok(buildWechat(parseDoc('这篇文章讨论 CSS 选择器，比如 class=box 的写法和 id=main 的写法。'), { theme: wxTheme('ink') }).lint.ok, '正文提到 class=/id= 不误报')
ok(buildWechat(parseDoc('正文段落 **粗** ==划线== `代码` 混排。'), { theme: wxTheme('ink') }).lint.ok, '行内标记之间的词间空格不误报')
ok(buildWechat(parseDoc('多行标题'), { theme: wxTheme('ink'), magazine: true, plan: { kicker: '第一行\n第二行', deck: '导语一\n导语二', editorNote: '编者按\n第二行', takeaways: ['要点一\n续'] } }).lint.ok, '多行编辑文案换行被归一')

console.log('[softJoin 与 CRLF]')
ok(softJoin(['到了 2024', '年才发布']) === '到了 2024年才发布', '数字与汉字硬折行不插空格')
ok(softJoin(['the quick', 'brown fox']) === 'the quick brown fox', '西文行间仍补空格')
const crlfMd = '# 标题\n\n正文段落。\r\n## 二节\r\n第二段。'
const crlfAfter = applyPatch(crlfMd, insertAfter(crlfMd, parseDoc(crlfMd)[1], '占位批注'))
ok(!crlfAfter.includes('\r\n\n占位') && !crlfAfter.includes('。\r'), 'CRLF 插入点不劈行尾')
ok(parseDoc(crlfMd.replace(/\r/g, '')).length === parseDoc(crlfMd).length, 'CRLF 块结构与 LF 一致')

console.log('[代理对与上限]')
const scDoc = parseDoc('# 标题\n\n金句这里有庆祝表情和更多文字内容呀')
const emojiTitle = String.fromCodePoint(0x1f389).repeat(30)
const scScript = parseCardScript(JSON.stringify({ series: '系', pages: [{ k: 'cover', title: emojiTitle }] }), scDoc)
const scTitle = scScript.script?.pages[0]?.title || ''
ok(!/[\uD800-\uDBFF]$/.test(scTitle), `封面标题截断不切代理对（尾码元 ${(scTitle.codePointAt(scTitle.length - 1) || 0).toString(16)}）`)
const capDoc = parseDoc('# 文\n\n如果你之前从没动过笔，那就从今天开始写。')
const capPlan = parsePlan(JSON.stringify({ pulls: Array.from({ length: 6 }, () => ({ text: '如果你之前从没动过笔' })) }), capDoc)
ok(capPlan.rejected.some((r) => r.includes('超过 3 条')), '引文超上限如实记录')
const capEmph = parsePlan(JSON.stringify({ emph: Array.from({ length: 9 }, () => ({ anchor: '如果你之前从没动过笔' })) }), capDoc)
ok(capEmph.rejected.some((r) => r.includes('超过 6 条')), '强调超上限如实记录')

/* ---------------- 汇总 ---------------- */

console.log(failed ? `\n${failed} 项失败` : '\n全部通过')
if (failed) process.exit(1)

// 粗体内部的划线：取消/换色必须能找到内层 mark（此前只遍历顶层 token）
const nestedMark = '**这==重点==句**'
ok(!!markAt(nestedMark, '重点'), '粗体内划线可命中')
ok(unwrapMark(nestedMark, '重点') === '**这重点句**', '粗体内划线可取消（只去掉标记语法）')

// 同一篇文档里复制粘贴同 id 的批注：解析后必须各拿一个新 id
const dupFence = '```island:anno' + String.fromCharCode(10) + '{"id":"x","k":"note","t":"同一段"}' + String.fromCharCode(10) + '```'
const dupDoc = parseDoc([dupFence, '', dupFence].join(String.fromCharCode(10)) + String.fromCharCode(10))
const dupIds = dupDoc.filter((b) => b.k === 'anno').map((b) => (b.k === 'anno' ? b.anno.id : ''))
ok(dupIds.length === 2 && dupIds[0] !== dupIds[1], `重复批注 id 已重新分配（${dupIds.join('/')}）`)

// 章节标题自带 01/（一）/1) 前缀时，杂志章节头不再重复挂大号编号
const secDoc = parseDoc(['# 标题', '', '## 01 起点', '', '正文段落足够长，用来撑开章节。'].join(String.fromCharCode(10)))
const secPlan = { sections: [{ blockIndex: 2, number: 1, title: '01 起点' }] }
const secHtml = buildWechat(secDoc, { theme: wxTheme('ink'), magazine: true, plan: secPlan }).html
ok(!secHtml.includes('width:62px'), '「01 起点」不再重复编号')
const secDoc2 = parseDoc(['# 标题', '', '## （一）背景', '', '正文段落足够长，用来撑开章节。'].join(String.fromCharCode(10)))
const secHtml2 = buildWechat(secDoc2, { theme: wxTheme('ink'), magazine: true, plan: { sections: [{ blockIndex: 2, number: 1, title: '（一）背景' }] } }).html
ok(!secHtml2.includes('width:62px'), '「（一）背景」不再重复编号')
const plainSec = buildWechat(parseDoc(['# 标题', '', '## 起点', '', '正文段落足够长，用来撑开章节。'].join(String.fromCharCode(10))), { theme: wxTheme('ink'), magazine: true, plan: { sections: [{ blockIndex: 2, number: 1, title: '起点' }] } }).html
ok(plainSec.includes('width:62px'), '无序号章节仍显示大号编号')
