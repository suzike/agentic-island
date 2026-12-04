// buildQuotedPrompt 单测：引用片段 + 疑问 + 输入 → 发给模型的完整提问。
// 运行：node --experimental-strip-types scripts/test-quote.ts

import { answerBlocks, blocksToText, buildAgentContextPrompt, buildQuotedPrompt, chatMessageText, compactChatMessages, conversationBusy, conversationContextStats, conversationToMarkdown, exportThreadMarkdown, forkConversation, historyFromThread, looseBlocks, newAskBranchMeta, parseBlocks, sanitizeChatMessages, upsertAnswerAnalysis } from '../src/renderer/src/logic/chat.ts'
import type { Block, ChatMessage, QuoteRef } from '../src/renderer/src/types.ts'

let failed = 0
const ok = (cond: boolean, msg: string): void => {
  
console.log((cond ? '✓' : '✗') + ' ' + msg)
  if (!cond) failed++
}

const q = (id: number, text: string, note?: string): QuoteRef => ({ id, text, note })

// 无引用 → 原样返回
ok(buildQuotedPrompt([], '你好') === '你好', '无引用时原样返回输入')

// 单引用 + 疑问 + 输入
const a = buildQuotedPrompt([q(1, 'useCallback 的依赖数组')], '这个为什么要写全')
ok(a.includes('【引用1】') && a.includes('    useCallback 的依赖数组') && a.includes('这个为什么要写全'), '单引用含引用块与输入问题')

// 引用带 note
const b = buildQuotedPrompt([q(1, '原文片段', '这里没懂')], '')
ok(b.includes('我的疑问：这里没懂'), '引用自带疑问被包含')
ok(!b.includes('请针对以上引用内容展开说明'), '有疑问时不追加默认问题')

// 引用无 note 且无输入 → 追加默认追问
const c = buildQuotedPrompt([q(1, '某段')], '')
ok(c.includes('请针对以上引用内容展开说明'), '无疑问无输入时追加默认追问')

// 多引用编号 + 多行原文逐行缩进（改用缩进而非 markdown `>`，避免把模型带进 markdown 语境丢失 JSON 块协议）
const d = buildQuotedPrompt([q(1, '第一段'), q(2, '第二行A\n第二行B')], '对比一下')
ok(d.includes('【引用1】') && d.includes('【引用2】'), '多引用各自编号')
ok(d.includes('    第二行A') && d.includes('    第二行B'), '多行原文每行缩进')
ok(d.includes('对比一下'), '多引用后附带用户问题')

// 会话上下文：附件持续携带、钉选越过最近窗口、排除项不送入模型、长期记忆置顶
const thread: ChatMessage[] = [
  { role: 'user', text: '固定约束', contextMode: 'pinned', ts: 1 },
  { role: 'agent', blocks: [{ t: 'p', text: '旧回答' }], ts: 2 },
  { role: 'user', text: '不要再发送', contextMode: 'excluded', ts: 3 },
  { role: 'user', text: '分析附件', attachments: [{ type: 'file', name: 'spec.md', content: '# 规格\n必须离线' }], ts: 4 },
  { role: 'agent', blocks: [{ t: 'p', text: '最新回答' }], ts: 5 }
]
const history = historyFromThread(thread, 2, '用户偏好本地优先')
ok(history[0].content.includes('本会话长期记忆') && history[0].content.includes('本地优先'), '长期记忆位于模型历史首部')
ok(history.some((item) => item.content.includes('固定约束')), '钉选消息越过最近窗口仍保留')
ok(!history.some((item) => item.content.includes('不要再发送')), '排除消息不进入模型历史')
ok(history.some((item) => item.content.includes('附件：spec.md') && item.content.includes('必须离线')), '文本附件在后续轮次持续进入上下文')

const stats = conversationContextStats(thread, '记忆', 2)
ok(stats.pinned === 1 && stats.excluded === 1 && stats.attachments === 1, '上下文统计区分钉选、排除与附件')
ok(stats.estimatedTokens > 0 && stats.included === 3, '上下文预算只统计真实送入模型的消息')

const forked = forkConversation([...thread, { role: 'agent', typing: true }], 3)
ok(forked.length === 4 && !forked.some((item) => item.typing), 'Fork 按节点截断且不携带进行中占位')
ok(chatMessageText(thread[3]).includes('规格'), '消息正文序列化包含文本附件')
const markdown = conversationToMarkdown(thread)
ok(markdown.includes('## 用户 · 长期上下文') && markdown.includes('## AI') && !markdown.includes('think'), '对话可稳定序列化为知识库 Markdown')

// 会话导出：标题头 + 当前分支全文 + 归档附录；进行中占位不进导出
const exported = exportThreadMarkdown('测试会话', [...thread, { role: 'agent' as const, typing: true, ts: 9 }], [{ title: '旧分支', count: 3 }])
ok(exported.startsWith('# 测试会话') && exported.includes('## 用户 · 长期上下文'), '导出文档含标题头与分支全文')
ok(exported.includes('归档会话') && exported.includes('旧分支（3 条消息）'), '导出文档列出归档会话附录')
ok(!exported.includes('undefined'), '导出文档不携带占位/未定义内容')

// 回答分析只附着原回答：不增加主会话消息，同类结果覆盖，且不进入后续模型历史。
const analysisBlocks = [{ t: 'p' as const, text: '只用于检查原回答的独立分析' }]
const withAnalysis = upsertAnswerAnalysis(thread, 4, { id: 'critique:1', action: 'critique', label: '检查漏洞', blocks: analysisBlocks, createdAt: 1 })
const replacedAnalysis = upsertAnswerAnalysis(withAnalysis, 4, { id: 'critique:2', action: 'critique', label: '检查漏洞', blocks: [{ t: 'p', text: '更新后的独立分析' }], createdAt: 2 })
ok(withAnalysis.length === thread.length && withAnalysis[4].analyses?.[0].blocks === analysisBlocks, '分析结果附着到指定回答且不生成主消息')
ok(replacedAnalysis[4].analyses?.length === 1 && replacedAnalysis[4].analyses?.[0].id === 'critique:2', '同类回答分析只保留最新结果')
ok(!historyFromThread(replacedAnalysis).some((item) => item.content.includes('独立分析')), '回答分析不进入后续模型上下文')

// 重新生成/流式：首帧把上一版移入 previous，后续帧与收尾沿用，避免把半截结果当"上一版"；持久化丢弃未完成分析。
const streamingAnalysis = upsertAnswerAnalysis(replacedAnalysis, 4, { id: 'critique:3', action: 'critique', label: '检查漏洞', blocks: [{ t: 'p', text: '生成中的半截结果' }], createdAt: 3, streaming: true })
const settledAnalysis = upsertAnswerAnalysis(streamingAnalysis, 4, { id: 'critique:3', action: 'critique', label: '检查漏洞', blocks: [{ t: 'p', text: '重新生成后的最终结果' }], createdAt: 3 })
ok(settledAnalysis[4].analyses?.[0].previous?.blocks[0].text === '更新后的独立分析', '重新生成分析时保留上一版供对比')
ok(!sanitizeChatMessages(streamingAnalysis)[0].analyses?.length, '持久化清理会移除流式中的分析')

// 气泡内追问是回答自身的子线程，不应被主会话历史或知识库正文平铺进去。
const withFollowup = thread.map((message, index) => index === 4 ? { ...message, followups: [{ role: 'user' as const, text: '只追问这条回答', ts: 6 }, { role: 'agent' as const, blocks: [{ t: 'p' as const, text: '气泡内支线回答' }], ts: 7 }] } : message)
ok(withFollowup[4].followups?.length === 2, '气泡内追问保持在原回答的 followups 子线程')
ok(!historyFromThread(withFollowup).some((item) => item.content.includes('气泡内支线回答')), '气泡内追问不会被平铺进主会话上下文')
const withMethod = sanitizeChatMessages([{ role: 'user', text: '用第一性原理回答', answerMethodId: 'first-principles', answerMethodLabel: '第一性原理' }])
ok(withMethod[0].answerMethodId === 'first-principles' && withMethod[0].answerMethodLabel === '第一性原理', '单轮回答方法标记可持久化且不会被清理')

const pendingThread: ChatMessage[] = [{ role: 'user', text: '处理中' }, { role: 'agent', typing: true }]
ok(conversationBusy(pendingThread), '主回答占位会锁定当前分支的再次发送')
ok(conversationBusy([{ role: 'agent', blocks: [{ t: 'p', text: '回答' }], followups: [{ role: 'agent', live: { engine: 'claude', think: '', steps: [], text: '' } }] }]), '气泡追问流式状态也会锁定当前分支')
ok(sanitizeChatMessages(pendingThread).length === 1, '持久化清理会移除主回答占位')
ok(!sanitizeChatMessages([{ role: 'agent', blocks: [{ t: 'p', text: '回答' }], followups: [{ role: 'user', text: '追问' }, { role: 'agent', typing: true }] }])[0].followups?.some((item) => item.typing), '持久化清理会递归移除追问占位')

const longThread: ChatMessage[] = Array.from({ length: 65 }, (_, index) => ({ role: index % 2 ? 'agent' : 'user', text: `消息-${index}`, ts: index }))
longThread[0].contextMode = 'pinned'
const compacted = compactChatMessages(longThread, 60)
ok(compacted.length === 60 && compacted[0].text === '消息-0' && compacted.at(-1)?.text === '消息-64', '会话存储限额优先保留较早的重要消息与最近消息')
const allPinned: ChatMessage[] = Array.from({ length: 70 }, (_, index) => ({ role: 'agent', text: `P-${index}`, ts: index, contextMode: 'pinned' as const }))
ok(compactChatMessages(allPinned, 60).length === 60, '置顶消息占满上限时不会突破 60 条')

const localPrompt = buildAgentContextPrompt([{ role: 'user', content: '上轮约束' }, { role: 'assistant', content: '上轮结论' }], '继续实现', '先说明风险')
ok(localPrompt.includes('岛内会话上下文') && localPrompt.includes('上轮约束') && localPrompt.includes('当前问题') && localPrompt.includes('继续实现'), '本机 Agent 显式携带岛内分支上下文和当前问题')

const hugeAttachment = 'x'.repeat(70000)
const limitedAttachment = chatMessageText({ role: 'user', text: '分析附件', attachments: [{ type: 'file', name: 'large.txt', content: hugeAttachment }] })
ok(limitedAttachment.length < 25000 && limitedAttachment.includes('内容过长已截断'), '历史附件按单文件预算截断，避免后续轮次无限膨胀')


// 分支 id 唯一性：原实现 now*100+random(0..99) 在同一毫秒内新建两个分支有约 1% 概率撞 id，
// 撞上时 patchAskBranchMessages 会同时写两条会话（静默串线）。改为毫秒时间戳 + 单调序列。
const branchIds = Array.from({ length: 2000 }, (_, i) => newAskBranchMeta('分支' + i).id)
ok(new Set(branchIds).size === branchIds.length, '连续创建 2000 个分支 id 不重复（消除同毫秒碰撞）')
ok(branchIds.every((id, i) => i === 0 || id > branchIds[i - 1]), '分支 id 单调递增（便于稳定排序）')
const sameMs = [newAskBranchMeta('a').id, newAskBranchMeta('b').id]
ok(sameMs[0] !== sameMs[1], '同一毫秒内连续两次创建分支 id 不同')

// ===== 块协议解析：变体形状归一化（真实模型会偏离 {"t","text"} 协议） =====
console.log('\n[块协议] parseBlocks / looseBlocks 变体归一化')
{
  // 变体 1：字段名当类型 + 对象并列 + 无数组括号（deepseek-flash 实测输出，会把原样 JSON 糊进气泡）
  const v1 = '{"h":"定位"},{"p":"我是嵌入 Windows 顶部灵动岛工具中的编程助手。"},{"ul":["a","b"]},{"note":"有具体问题直接描述即可。"}'
  const b1 = parseBlocks(v1) || []
  ok(b1.length === 4, '变体①（字段名当类型、对象并列、无括号）解析出 4 个块')
  ok(b1[0]?.t === 'h' && b1[0]?.text === '定位', '变体① h 块映射正确')
  ok(b1[1]?.t === 'p' && b1[1]?.text.includes('编程助手'), '变体① p 块映射正确')
  ok(b1[2]?.t === 'ul' && b1[2]?.items.join() === 'a,b', '变体① ul 块 items 映射正确')
  ok((parseBlocks(v1) || looseBlocks(v1)).length >= 4, '变体① parse 或 loose 至少一边接住（不再原样糊气泡）')

  // 变体 2：带数组括号但元素是变体形状
  const v2 = '[{"h":"工作方式"},{"p":"默认「快速」模式。"}]'
  const b2 = parseBlocks(v2) || []
  ok(b2.length === 2 && b2[0].t === 'h' && b2[1].t === 'p', '变体②（带括号的变体元素）解析正确')

  // 变体 3：值嵌套 {text, items}
  const v3 = '{"ul":{"items":["x","y"]}}'
  const b3 = parseBlocks(v3) || []
  ok(b3.length === 1 && b3[0].t === 'ul' && b3[0].items.join() === 'x,y', '变体③（ul 值为 {items} 对象）解析正确')

  // 变体 4：含转义引号的字符串值
  const v4 = '{"p":"他说\\"你好\\""}'
  const b4 = parseBlocks(v4) || []
  ok(b4.length === 1 && b4[0].text === '他说"你好"', '变体④（转义引号）解析正确')

  // 标准形状回归：{"t","text"} 数组照常工作
  const std = '[{"t":"h","text":"A"},{"t":"ul","items":["1","2"]}]'
  const bs = parseBlocks(std) || []
  ok(bs.length === 2 && bs[0].t === 'h' && bs[1].items.join() === '1,2', '标准形状回归不破坏')

  // 回答路径允许剥整段围栏；默认解析保持严格（技术文档里的 JSON 示例不能被误当协议）
  const fencedJson = '```json\n[{"t":"p","text":"围栏里的回答"}]\n```'
  ok(parseBlocks(fencedJson) === null, '默认解析不把 JSON 围栏当回答协议')
  const bf = parseBlocks(fencedJson, { allowFence: true }) || []
  ok(bf.length === 1 && bf[0].t === 'p' && bf[0].text === '围栏里的回答', 'allowFence 下 ```json 整段包裹可解析')
  const fencedBare = '```\n{"t":"h","text":"裸围栏"}\n```'
  const bb = parseBlocks(fencedBare, { allowFence: true }) || []
  ok(bb.length === 1 && bb[0].t === 'h', 'allowFence 下裸 ``` 整段包裹可解析')
  ok(parseBlocks('```ts\n[{"t":"p","text":"代码示例"}]\n```', { allowFence: true }) === null, '非 json 围栏即使 allowFence 也不当协议')

  // markdown 回归：普通回答仍走 markdown 兜底（不被误判成块）
  const md = '## 标题\n\n- 要点一\n- 要点二'
  const bm = looseBlocks(md)
  ok(bm.length === 1 && bm[0].text.includes('## 标题') && bm[0].text.includes('- 要点一'), '普通 markdown 不被变体解析劫持')

  // 崩坏输入不抛错
  ok(Array.isArray(looseBlocks('{"h":"截断')), '截断 JSON 不抛错（loose 兜底）')
  ok(parseBlocks('{"h":"截断') === null || Array.isArray(parseBlocks('{"h":"截断')), '截断 JSON 不抛错（null 或块皆可，不异常）')
  ok(parseBlocks(undefined) === null, 'undefined 输入返回 null（契约）')

  for (const raw of ['{"t":"p","text":"正文"}', '{"p":"正文"}', '{"p":{"text":"正文"}}']) {
    const single = parseBlocks(raw)
    ok(single?.length === 1 && single[0].text === '正文', '独立的单块也识别：' + raw)
  }
  const mixed = [{ h: '发布判断' }, { t: 'p', text: '功能面已形成完整会话闭环。' }, { ul: { items: ['分支 Fork', '知识沉淀'] } }, { t: 'note', text: '保留旧配置。' }]
  for (const raw of [JSON.stringify(mixed), mixed.map((o) => JSON.stringify(o)).join(',\n')]) {
    const parsed = looseBlocks(raw)
    ok(parsed.map((b) => b.t).join() === 'h,p,ul,note' && parsed[2].items?.[1] === '知识沉淀', '混合标准与简写按原序完整呈现')
  }
  const archive: Block[] = [{ t: 'think', text: '不复制思考' }, { t: 'steps', steps: [] }, { t: 'p', text: v1 }, { t: 'note', text: '依据知识库' }]
  ok(answerBlocks(archive).map((b) => b.t).join() === 'think,steps,h,p,ul,note,note' && archive[2].text === v1, '带思考/步骤/附注的历史正文只读解包')
  const copied = blocksToText(archive)
  ok(copied.startsWith('## 定位\n\n我是嵌入 Windows') && copied.includes('- a\n- b') && !copied.includes('{"') && !copied.includes('不复制思考'), '整条引用、复制和上下文都得到可读正文')
  ok(chatMessageText({ role: 'user', text: v1 }) === v1, '用户问题即使是纯协议样例也不解包')
  const exampleBlocks: Block[] = [{ t: 'h', text: '协议示例' }, { t: 'p', text: v1 }, { t: 'code', text: v1 }]
  ok(answerBlocks(exampleBlocks) === exampleBlocks && blocksToText(exampleBlocks).includes(v1), '技术文档内示例段落与代码不被当作旧存档')
  const literalCode = '```json\n' + v1 + '\n```'
  ok(blocksToText([{ t: 'code', text: literalCode }]) === '````\n' + literalCode + '\n````', '复制含三反引号的代码时外层围栏足够长')

  for (const [label, raw] of Object.entries({
    '行内代码': '字段示例 `{"h":"标题"}` 后还有说明。',
    '技术正文': '下例是标准格式：\n' + std + '\n不要丢掉结尾。',
    '对象开头、后接正文': '{"p":"不是回答"}\n是一个样例。',
    '首尾碰巧皆为对象': '{"h":"一"} 或者 {"p":"二"}',
    '整个 JSON 围栏': literalCode,
    '围栏与正文混排': '前言\n```json\n' + std + '\n```\n结论',
    '普通语言围栏': '```ts\n  const x = {"h":"code"};\n```\n',
    '无标签围栏': '```\n' + std + '\n```',
    '缩进代码': '    {"p":"原样复制"}',
    '普通方括号': '[保留中括号]',
    '业务对象同名键': '{"h":"不是标题","width":10}',
    '混入未知项': '[{"h":"有效"},{"width":10}]',
    '嵌套协议示例': '{"data":' + std + '}',
    '非法列表值': '{"ul":[{"h":"不能 stringify"}]}',
    '截断': '{"h":"已闭合"},{"p":"仍在输入',
  })) {
    const fallback = looseBlocks(raw)
    ok(parseBlocks(raw) === null && fallback.length === 1 && fallback[0].t === 'p' && fallback[0].text === raw && answerBlocks(fallback) === fallback, label + '：新回复与旧存档均保留原文')
  }
}

console.log(failed === 0 ? '\n✅ buildQuotedPrompt 全部通过' : `\n❌ ${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)

