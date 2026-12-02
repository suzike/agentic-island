// 飞书 lark-cli 运行器：固定参数、无 shell、whoami 解析、卡片发送参数与事件流解析。
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { FeishuCli, type ChildHandle, type ExecResult } from '../src/main/feishu/cli.ts'
import type { FeishuApprovalConfig } from '../src/shared/protocol.ts'

let failed = 0
const ok = (cond: boolean, label: string): void => {
  if (cond) console.log(`  ✓ ${label}`)
  else { console.error(`  ❌ ${label}`); failed++ }
}

const calls: { cmd: string; args: string[] }[] = []
let failEnvelope = false
const execImpl = async (cmd: string, args: string[], _opts: { timeout: number; maxBuffer: number }): Promise<ExecResult> => {
  calls.push({ cmd, args })
  if (args.includes('--version')) return { code: 0, stdout: 'lark-cli version 1.0.100\n', stderr: '' }
  if (args.includes('whoami')) {
    return { code: 0, stdout: JSON.stringify({ appId: 'cli_test', identity: 'user', available: true, onBehalfOf: { openId: 'ou_owner', userName: 'Owner' } }), stderr: '' }
  }
  if (args.includes('auth')) {
    return { code: 0, stdout: JSON.stringify({ appId: 'cli_test', identity: 'user', identities: { bot: { status: 'ready', available: true }, user: { openId: 'ou_owner', userName: 'Owner' } } }), stderr: '' }
  }
  if (args.includes('+messages-send')) {
    return failEnvelope
      ? { code: 0, stdout: JSON.stringify({ ok: false, error: 'recipient not in availability' }), stderr: '' }
      : { code: 0, stdout: JSON.stringify({ code: 0, data: { message_id: 'om_123' } }), stderr: '' }
  }
  return { code: 1, stdout: '', stderr: 'unexpected' }
}

class FakeChild extends EventEmitter implements ChildHandle {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  kill(): void { this.emit('exit', 0) }
}
let spawned: { cmd: string; args: string[] } | null = null
const child = new FakeChild()
const spawnImpl = (cmd: string, args: string[], _opts: { windowsHide: boolean }): ChildHandle => {
  spawned = { cmd, args }
  return child
}

const run = async (): Promise<void> => {
  const cli = new FeishuCli({ nodePath: 'C:/Program Files/nodejs/node.exe', scriptPath: 'C:/npm/node_modules/@larksuite/cli/scripts/run.js', execImpl, spawnImpl })
  ok(cli.available, '显式 scriptPath 时可用')
  ok(await cli.version() === '1.0.100', '版本解析')
  const who = await cli.whoami()
  ok(who?.appId === 'cli_test' && who.userOpenId === 'ou_owner' && who.botReady === false, 'whoami 解析（该输出未列 bot）')
  const auth = await cli.authStatus()
  ok(auth?.botReady === true && auth.userOpenId === 'ou_owner', 'auth status 提供 bot 就绪权威值')

  const cfg: FeishuApprovalConfig = { enabled: true, identity: 'bot', recipientKind: 'user', recipientId: 'ou_owner', answerers: ['ou_owner'], pollSec: 4, includeCommand: true }
  const sent = await cli.sendCard(cfg, { schema: '2.0' }, { dryRun: true, idempotencyKey: 'island-test-key' })
  ok(sent.ok && sent.messageId === 'om_123', 'sendCard 解析 message_id')
  const sendCall = calls.find((c) => c.args.includes('+messages-send'))
  assert.ok(sendCall)
  ok(sendCall.args.join(' ') === [
    'C:/npm/node_modules/@larksuite/cli/scripts/run.js', 'im', '+messages-send', '--as', 'bot', '--user-id', 'ou_owner',
    '--msg-type', 'interactive', '--content', '{"schema":"2.0"}', '--idempotency-key', 'island-test-key', '--dry-run'
  ].join(' '), '发送参数固定且无 shell 拼接')
  const text = await cli.sendText(cfg, '已处理', { idempotencyKey: 'receipt' })
  ok(text.ok, 'sendText 走同一固定参数路径')
  failEnvelope = true
  const sendFailed = await cli.sendCard(cfg, { schema: '2.0' })
  ok(!sendFailed.ok && /availability/.test(sendFailed.error || ''), '退出码 0 但 JSON ok=false 视为发送失败')
  failEnvelope = false

  const events: unknown[] = []
  const handle = cli.consumeActions((e) => events.push(e), () => {})
  assert.ok(handle)
  ok(spawned?.args.includes('event') && spawned.args.includes('card.action.trigger') && spawned.args.includes('bot'), '事件消费固定 card.action.trigger + bot')
  child.stdout.write(JSON.stringify({ event_id: 'ev-1', operator_id: 'ou_owner' }) + '\n' + JSON.stringify({ event_id: 'ev-2' }) + '\n')
  await new Promise((r) => setTimeout(r, 20))
  ok(events.length === 2 && (events[0] as { event_id: string }).event_id === 'ev-1', 'NDJSON 多行事件解析')
  handle.kill()

  if (failed) {
    console.error(`\n${failed} 项断言失败`)
    process.exitCode = 1
  } else {
    console.log('\n✓ 飞书 CLI 运行器全部通过')
  }
}

run().catch((e) => { console.error(e); process.exitCode = 1 })
