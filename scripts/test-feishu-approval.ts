// 飞书远程审批（P0）：卡片构造、配置白名单、动作解析、网关去重/身份校验/回执。
// 零网络、零真实 lark-cli：CLI 通过注入的 fake 运行；只验证真实数据结构与安全分支。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildFeishuAgentApprovalCard, buildFeishuRuleCard, buildFeishuTestCard, parseFeishuActionValue } from '../src/main/feishu/card.ts'
import { DEFAULT_FEISHU_CONFIG, feishuConfigErrors, normalizeFeishuConfig } from '../src/main/feishu/config.ts'
import { FeishuApprovalGateway, type FeishuApprovalSource, type FeishuCliPort } from '../src/main/feishu/gateway.ts'
import { FeishuCli } from '../src/main/feishu/cli.ts'
import type { FeishuApprovalConfig } from '../src/shared/protocol.ts'

let failed = 0
const ok = (cond: boolean, label: string): void => {
  if (cond) console.log(`  ✓ ${label}`)
  else { console.error(`  ❌ ${label}`); failed++ }
}
const root = mkdtempSync(join(tmpdir(), 'island-feishu-'))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = async (probe: () => boolean, timeout = 3000): Promise<boolean> => {
  const end = Date.now() + timeout
  while (Date.now() < end) { if (probe()) return true; await sleep(20) }
  return probe()
}

type AnyCard = Record<string, unknown>
const buttonsOf = (card: AnyCard): Record<string, unknown>[] => {
  const body = card.body as { elements?: Record<string, unknown>[] } | undefined
  return (body?.elements || []).filter((e) => e.tag === 'button')
}
const actionOf = (card: AnyCard, action: 'allow' | 'deny'): Record<string, unknown> => {
  const hit = buttonsOf(card).find((b) => {
    const behaviors = b.behaviors as { value?: { action?: string } }[] | undefined
    return behaviors?.[0]?.value?.action === action
  })
  return (hit?.behaviors as { value: Record<string, unknown> }[])[0].value
}

const run = async (): Promise<void> => {
  console.log('[1] 配置归一化与白名单')
  const cfg0 = normalizeFeishuConfig({ pollSec: 1, answerers: ['ou_owner', 'bad', 'ou_owner', 'ou_second'], identity: 'user', recipientKind: 'chat', recipientId: 'oc_room', enableRuleCards: true })
  ok(cfg0.pollSec === 2, 'pollSec 下限夹到 2s')
  ok(cfg0.answerers.join(',') === 'ou_owner,ou_second', 'answerers 去重并过滤非法 id')
  ok(cfg0.enableRuleCards === true, '规则操作卡开关归一化')
  ok(!cfg0.enabled, '缺省不启用')
  ok(feishuConfigErrors({ ...DEFAULT_FEISHU_CONFIG, enabled: true }).length >= 2, '启用但无收件人/白名单 → 硬错误')
  const good: FeishuApprovalConfig = { ...DEFAULT_FEISHU_CONFIG, enabled: true, recipientId: 'ou_owner', answerers: ['ou_owner'] }
  ok(feishuConfigErrors(good).length === 0, '合法配置无硬错误')

  console.log('[1b] 卡片动作回调预检（--dry-run 解析）')
  const blockedCli = new FeishuCli({
    scriptPath: 'C:\\fake\\lark-cli.js',
    execImpl: async () => ({
      code: 0,
      stderr: '',
      stdout: JSON.stringify({ ok: true, data: { decision: { status: 'blocked', preconditions: [
        { name: 'credentials_available', status: 'ok' },
        { name: 'console_event_published', status: 'blocked', detail: 'requires callbacks not subscribed in console: card.action.trigger', hint: 'subscribe these callbacks by scanning: https://open.feishu.cn/page/launcher?clientID=cli_x' }
      ] } } })
    })
  })
  const blockedPre = await blockedCli.consumePrecheck()
  ok(blockedPre?.ok === false && /card\.action\.trigger/.test(blockedPre.detail || '') && /open\.feishu\.cn/.test(blockedPre.hint || ''), '未订阅回调：预检返回缺口与订阅入口')
  const readyCli = new FeishuCli({
    scriptPath: 'C:\\fake\\lark-cli.js',
    execImpl: async () => ({ code: 0, stderr: '', stdout: JSON.stringify({ ok: true, data: { decision: { status: 'ok', preconditions: [] } } }) })
  })
  ok((await readyCli.consumePrecheck())?.ok === true, '已订阅：预检放行')

  console.log('[2] 卡片与动作值')
  const card = buildFeishuAgentApprovalCard({
    requestId: 'req-aaa-1', nonce: 'abcdef1234567890', tool: 'Claude Code CLI', proj: 'demo', cwd: 'C:/work/demo',
    command: 'npm run build', isPlan: false, includeCommand: true
  })
  ok(card.schema === '2.0' && (card.header as AnyCard).template === 'orange', 'Card 2.0 + 审批 header')
  ok(JSON.stringify(card).includes('npm run build'), '默认展示命令')
  ok(buttonsOf(card).length === 2, '允许/拒绝两个按钮')
  const allow = actionOf(card, 'allow')
  const parsed = parseFeishuActionValue(allow)
  ok(parsed?.requestId === 'req-aaa-1' && parsed.nonce === 'abcdef1234567890' && parsed.action === 'allow', '动作值可解析且带 requestId/nonce')
  ok(parseFeishuActionValue({ ...allow, v: 2 }) === null, '版本不符的动作拒绝')
  ok(parseFeishuActionValue({ ...allow, requestId: 'bad' }) === null, '非法 requestId 拒绝')
  ok(parseFeishuActionValue({ ...allow, nonce: 'short' }) === null, '非法 nonce 拒绝')
  const planCard = buildFeishuAgentApprovalCard({ requestId: 'req-bbb-2', nonce: 'abcdef1234567890', tool: 'Claude Code', proj: 'x', isPlan: true, includeCommand: true, command: 'plan body' })
  ok((planCard.header as AnyCard).template === 'blue' && JSON.stringify(planCard).includes('批准计划'), '计划审阅卡使用批准计划/打回修改')
  const ruleCard = buildFeishuRuleCard({ provider: 'autoloop', rule: '夜间报告', reason: '规则已暂停', paused: true, grade: 'D', nonce: 'abcdef1234567890' })
  const ruleActions = buttonsOf(ruleCard).map((b) => (b.behaviors as { value: Record<string, unknown> }[])[0].value)
  ok(ruleActions.length === 2 && ruleActions.every((v) => v.kind === 'rule-action'), '规则卡只有规则动作按钮')
  ok(ruleActions.some((v) => v.action === 'resume') && ruleActions.some((v) => v.action === 'run'), '暂停规则卡提供恢复/立即运行')
  const parsedRule = parseFeishuActionValue(ruleActions.find((v) => v.action === 'resume'))
  ok(parsedRule?.kind === 'rule-action' && parsedRule.provider === 'autoloop' && parsedRule.rule === '夜间报告', '规则动作值可解析')
  ok(parseFeishuActionValue({ ...parsedRule, provider: 'BAD PROVIDER' }) === null, '非法 provider 拒绝')
  ok(parseFeishuActionValue({ ...parsedRule, rule: '' }) === null, '空规则名拒绝')
  const hidden = buildFeishuAgentApprovalCard({ requestId: 'req-ccc-3', nonce: 'abcdef1234567890', tool: 'Claude Code', proj: 'x', detail: '请求执行命令：SECRET_COMMAND https://secret.example/x', isPlan: false, includeCommand: false, command: 'SECRET_COMMAND' })
  ok(!JSON.stringify(hidden).includes('SECRET_COMMAND') && !JSON.stringify(hidden).includes('secret.example'), '关闭展示后命令与 detail 原文都不进卡片')
  ok((hidden.config as Record<string, unknown>).enable_forward === false, '审批卡禁止转发')
  const linkCard = buildFeishuAgentApprovalCard({ requestId: 'req-eee-5', nonce: 'abcdef1234567890', tool: 'Claude Code', proj: 'x', detail: '[点我](https://evil.example)', isPlan: false, includeCommand: true })
  ok(!JSON.stringify(linkCard.body).includes('](https://evil.example)'), 'detail 中的 markdown 链接被转义')
  const injected = buildFeishuAgentApprovalCard({ requestId: 'req-ddd-4', nonce: 'abcdef1234567890', tool: 'Claude Code', proj: '<at id=all></at>', detail: '<at id=all></at>', isPlan: false, includeCommand: false })
  const injectedBody = JSON.stringify(injected.body)
  ok(!injectedBody.includes('<at id=all>') && injectedBody.includes('&lt;at'), '外部文本在 markdown 正文中的 HTML/at 标签被转义（header 为 plain_text）')
  ok((buildFeishuTestCard().schema as string) === '2.0', '测试卡可构造')
  const noActions = buildFeishuAgentApprovalCard({ requestId: 'req-fff-6', nonce: 'abcdef1234567890', tool: 'Claude Code', proj: 'x', isPlan: false, includeCommand: true, actionsReady: false })
  ok(buttonsOf(noActions).length === 0 && JSON.stringify(noActions).includes('回调尚未订阅'), '回调未订阅的卡片不渲染按钮，避免点了没反应')
  const resolvedLocal = buildFeishuAgentApprovalCard({ requestId: 'req-ggg-7', nonce: 'abcdef1234567890', tool: 'Claude Code', proj: 'x', isPlan: false, includeCommand: true, resolved: 'local' })
  ok(buttonsOf(resolvedLocal).length === 0 && JSON.stringify(resolvedLocal).includes('已在桌面端处理'), '本机已处理的卡片去掉按钮并标记状态')

  console.log('[3] 网关：发卡/白名单/去重/本地裁决')
  const sent: { card: AnyCard; dryRun: boolean }[] = []
  let decideCalls: { requestId: string; decision: string }[] = []
  const cli: FeishuCliPort = {
    available: true,
    version: async () => '1.0.100',
    whoami: async () => ({ appId: 'cli_test', userOpenId: 'ou_owner', userName: 'Owner', botReady: true, identity: 'user' }),
    authStatus: async () => ({ appId: 'cli_test', userOpenId: 'ou_owner', userName: 'Owner', botReady: true, identity: 'user' }),
    sendCard: async (_cfg, c, opts) => { sent.push({ card: c as AnyCard, dryRun: opts?.dryRun === true }); return { ok: true, messageId: `om_${sent.length}`, raw: '{}' } },
    sendText: async () => ({ ok: true, messageId: 'om_receipt', raw: '{}' }),
    consumeActions: () => null
  }
  let approvals: FeishuApprovalSource[] = [
    { requestId: 'req-aaa-1', agentId: 'claude-code:s1', tool: 'Claude Code CLI', proj: 'demo', command: 'npm run build', detail: '请求执行命令', isPlan: false },
    { requestId: 'req-bbb-2', agentId: 'claude-code:s2', tool: 'Codex', proj: 'api', command: 'git push', detail: '请求执行命令', isPlan: false }
  ]
  const gw = new FeishuApprovalGateway({
    cli,
    configPath: join(root, 'feishu', 'config.json'),
    statePath: join(root, 'feishu', 'state.json'),
    auditPath: join(root, 'feishu', 'audit.jsonl'),
    readApprovals: () => approvals,
    decide: (requestId, decision) => { decideCalls.push({ requestId, decision }); return true }
  })
  await gw.load()
  await gw.setConfig({ ...good, updatedAt: 1 })
  gw.setIslandVisible(false)
  await gw.sync()
  gw.start()
  ok(await until(() => sent.length === 2), '两张待审批卡已发出', `sent=${sent.length}`)
  ok(sent.every((s) => !s.dryRun), '真实发送路径不是 dry-run')
  const first = sent.find((s) => JSON.stringify(s.card).includes('req-aaa-1'))?.card
  const second = sent.find((s) => JSON.stringify(s.card).includes('req-bbb-2'))?.card
  assert.ok(first && second)

  ok(await gw.handleEvent({ event_id: 'ev-1', operator_id: 'ou_owner', action_value: JSON.stringify(actionOf(first, 'allow')) }), '白名单操作者放行成功')
  ok(decideCalls.length === 1 && decideCalls[0].requestId === 'req-aaa-1' && decideCalls[0].decision === 'allow', '本地裁决被调用一次')
  ok(!(await gw.handleEvent({ event_id: 'ev-1', operator_id: 'ou_owner', action_value: JSON.stringify(actionOf(first, 'allow')) })), '重复 event_id 不重复裁决')
  ok(!(await gw.handleEvent({ event_id: 'ev-2', operator_id: 'ou_intruder', action_value: JSON.stringify(actionOf(second, 'allow')) })), '非白名单操作者拒绝')
  ok(decideCalls.length === 1, '非白名单没有触发本地裁决')
  ok(!(await gw.handleEvent({ event_id: 'ev-3', operator_id: 'ou_owner', action_value: JSON.stringify({ ...actionOf(second, 'deny'), nonce: 'ffffffffffffffff' }) })), 'nonce 不匹配拒绝')
  ok(decideCalls.length === 1, 'nonce 不匹配没有触发本地裁决')
  ok(await gw.handleEvent({ event_id: 'ev-4', operator_id: 'ou_owner', action_value: JSON.stringify(actionOf(second, 'deny')) }), '第二张卡拒绝成功')
  ok(decideCalls[1]?.decision === 'deny', '拒绝动作映射为 deny')
  const st = gw.getStatus()
  ok(st.handled === 2 && st.tracked === 0, '状态：已处理 2 / 待跟踪 0')
  ok(st.consumeRunning === false, '无事件流时 consumeRunning 如实为 false')
  const test = await gw.test()
  ok(test.ok && test.dryRun && sent.some((s) => s.dryRun), '测试卡只走 dry-run')
  gw.stop()
  const audit = readFileSync(join(root, 'feishu', 'audit.jsonl'), 'utf8').trim().split('\n').map((x) => JSON.parse(x))
  ok(audit.some((a) => a.ok === true) && audit.some((a) => a.ok === false && /白名单/.test(String(a.reason))), '审计记录成功与拒绝动作')

  console.log('[4] 发送失败重试复用 nonce（幂等键不换卡）')
  let attempts = 0
  let fakeNow = 100_000
  const retryCards: AnyCard[] = []
  const cliRetry: FeishuCliPort = {
    ...cli,
    sendCard: async (_cfg, c) => {
      attempts += 1
      retryCards.push(c as AnyCard)
      return attempts === 1
        ? { ok: false, messageId: null, raw: '{"ok":false}', error: 'simulated timeout' }
        : { ok: true, messageId: 'om_retry', raw: '{}' }
    }
  }
  const retryState = join(root, 'feishu', 'retry-state.json')
  const gwRetry = new FeishuApprovalGateway({
    cli: cliRetry,
    configPath: join(root, 'feishu', 'retry-config.json'),
    statePath: retryState,
    auditPath: join(root, 'feishu', 'retry-audit.jsonl'),
    readApprovals: () => [approvals[0]],
    decide: () => true,
    now: () => fakeNow
  })
  await gwRetry.load()
  await gwRetry.setConfig({ ...good, updatedAt: 1 })
  gwRetry.setIslandVisible(false)
  await gwRetry.sync()
  ok(await until(() => attempts === 1), '首次发送失败', `attempts=${attempts}`)
  if (attempts === 0) {
    console.log('  retry approvals=', JSON.stringify(approvals[0]))
    try { console.log('  retry state=', readFileSync(retryState, 'utf8').slice(0, 500)) } catch (e) { console.log('  retry state missing', String(e)) }
    console.log('  retry gateway status=', JSON.stringify(gwRetry.getStatus()))
    gwRetry.stop()
    return
  }
  const firstNonce = String(actionOf(retryCards[0], 'allow').nonce)
  const persisted = JSON.parse(readFileSync(retryState, 'utf8')) as { pending?: Record<string, { nonce: string }> }
  ok(persisted.pending?.['req-aaa-1']?.nonce === firstNonce, '失败时 nonce 已落盘（重启不换卡）')
  fakeNow += 31_000
  await gwRetry.sync()
  ok(await until(() => attempts >= 2), '退避到点后重试')
  ok(String(actionOf(retryCards[1], 'allow').nonce) === firstNonce, '重试复用同一 nonce（旧卡仍可点）')
  gwRetry.stop()

  console.log('[5] 规则暂停卡：远程恢复')
  const ruleSent: AnyCard[] = []
  let ruleCalls: { provider: string; rule: string; action: string }[] = []
  const ruleCli: FeishuCliPort = {
    ...cli,
    sendCard: async (_cfg, c) => { ruleSent.push(c as AnyCard); return { ok: true, messageId: `om_rule_${ruleSent.length}`, raw: '{}' } }
  }
  const gwRule = new FeishuApprovalGateway({
    cli: ruleCli,
    configPath: join(root, 'feishu', 'rule-config.json'),
    statePath: join(root, 'feishu', 'rule-state.json'),
    auditPath: join(root, 'feishu', 'rule-audit.jsonl'),
    readApprovals: () => [],
    decide: () => true,
    readRuleAlerts: () => [{ provider: 'autoloop', rule: '夜间报告', reason: '规则已暂停', paused: true, grade: 'D' }],
    ruleAction: async (provider, rule, action) => { ruleCalls.push({ provider, rule, action }); return { ok: true } },
    now: () => 200_000
  })
  await gwRule.load()
  await gwRule.setConfig({ ...good, enableRuleCards: true, updatedAt: 1 })
  gwRule.setIslandVisible(false)
  await gwRule.sync()
  ok(await until(() => ruleSent.length === 1), '规则卡已发出', `sent=${ruleSent.length}`)
  ok(gwRule.getStatus().trackedRules === 1, '规则卡计入跟踪数')
  const ruleButtons = buttonsOf(ruleSent[0]).map((b) => (b.behaviors as { value: Record<string, unknown> }[])[0].value)
  OK: {
    const resumeValue = ruleButtons.find((v) => v.action === 'resume')
    if (!resumeValue) { ok(false, '规则卡包含恢复按钮'); break OK }
    ok(await gwRule.handleEvent({ event_id: 'rev-1', operator_id: 'ou_owner', action_value: JSON.stringify(resumeValue) }), '规则恢复动作成功')
    ok(ruleCalls.length === 1 && ruleCalls[0].action === 'resume' && ruleCalls[0].rule === '夜间报告', '规则动作直达运行时')
    ok(gwRule.getStatus().trackedRules === 0, '处理后的规则卡不再计入跟踪')
    ok(!(await gwRule.handleEvent({ event_id: 'rev-1', operator_id: 'ou_owner', action_value: JSON.stringify(resumeValue) })), '规则动作重复事件不重复执行')
    ok(ruleCalls.length === 1, '重复事件没有二次执行')
    ok(!(await gwRule.handleEvent({ event_id: 'rev-2', operator_id: 'ou_intruder', action_value: JSON.stringify(resumeValue) })), '规则动作同样校验白名单')
  }
  gwRule.stop()

  console.log('[6] 推送时机：岛展开不推；收起才推；本机处理后就地改卡')
  const localSent: AnyCard[] = []
  const patches: { id: string; card: AnyCard }[] = []
  let localApprovals: FeishuApprovalSource[] = [approvals[0]]
  const cliLocal: FeishuCliPort = {
    ...cli,
    sendCard: async (_cfg, c) => { localSent.push(c as AnyCard); return { ok: true, messageId: `om_local_${localSent.length}`, raw: '{}' } },
    patchCard: async (_cfg, id, card) => { patches.push({ id, card: card as AnyCard }); return { ok: true } }
  }
  const gwLocal = new FeishuApprovalGateway({
    cli: cliLocal,
    configPath: join(root, 'feishu', 'local-config.json'),
    statePath: join(root, 'feishu', 'local-state.json'),
    auditPath: join(root, 'feishu', 'local-audit.jsonl'),
    readApprovals: () => localApprovals,
    decide: () => true,
    now: () => 300_000
  })
  await gwLocal.load()
  await gwLocal.setConfig({ ...good, updatedAt: 1 })
  gwLocal.setIslandVisible(true)
  gwLocal.start()
  await new Promise((r) => setTimeout(r, 150))
  ok(localSent.length === 0, '岛展开时审批留在本地，不推飞书')
  gwLocal.setIslandVisible(false)
  await gwLocal.sync()
  ok(await until(() => localSent.length === 1), '岛收起后补推飞书')
  ok(JSON.stringify(localSent[0]).includes('允许'), '收起后的卡片带审批按钮')
  localApprovals = []
  await gwLocal.sync()
  ok(await until(() => patches.length === 1), '本机处理完成后把飞书卡改为已处理')
  ok(patches[0]?.id === 'om_local_1' && buttonsOf(patches[0].card).length === 0, '已处理卡片不再有按钮')
  ok(JSON.stringify(patches[0].card).includes('已在桌面端处理'), '已处理卡片写明桌面端处理')
  ok(gwLocal.getStatus().tracked === 0, '本机处理后不再计入待跟踪')
  gwLocal.stop()

  if (failed) {
    console.error(`\n${failed} 项断言失败`)
    process.exitCode = 1
  } else {
    console.log('\n✓ 飞书远程审批核心全部通过')
  }
}

run().catch((e) => { console.error(e); process.exitCode = 1 }).finally(() => {
  rmSync(root, { recursive: true, force: true })
})
