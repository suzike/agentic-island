// 请求头 ByteString 防御：plain headers 在进入 fetch 前处理；敏感头显式失败。
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { guardHeaders, HeaderValueError, installSafeGlobalFetch } from '../src/main/net-header-safety.ts'

let failed = 0
const ok = (cond: boolean, label: string): void => {
  if (cond) console.log(`  ✓ ${label}`)
  else { console.error(`  ❌ ${label}`); failed++ }
}

const ascii = guardHeaders({ accept: 'application/json', 'x-test': 'plain' })
ok(ascii.error === undefined && (ascii.headers as Record<string, string>).accept === 'application/json', 'ASCII 请求头原样保留')
const dropped = guardHeaders({ link: 'a\u2018b', accept: '*/*' })
ok(!dropped.error && dropped.dropped.join(',') === 'link' && (dropped.headers as Record<string, string>).link === undefined, '非敏感 link 头丢弃而不是发 ?')
const china = guardHeaders({ 'x-title': '订单\u2019' })
ok(!china.error && china.dropped.join(',') === 'x-title', '非敏感中文头丢弃')
const auth = guardHeaders({ authorization: 'Bearer a\u2018b' })
ok(!!auth.error && /authorization/.test(auth.error), '敏感 Authorization 非法值显式失败')
const cookie = guardHeaders({ cookie: 'a\u2018b' })
ok(!!cookie.error && /cookie/.test(cookie.error), '敏感 Cookie 非法值显式失败')
const crlf = guardHeaders({ 'x-test': 'a\r\nb' })
ok(!!crlf.error && /控制字符/.test(crlf.error), '控制字符显式失败（CRLF 注入面）')
const numeric = guardHeaders({ 'x-count': 3 as unknown as string })
ok(!numeric.error && (numeric.headers as Record<string, number>)['x-count'] === 3, '非字符串值原样保留')
const fromArray = guardHeaders([['link', 'a\u2018b'], ['accept', 'text/plain']])
ok(!fromArray.error && fromArray.dropped.join(',') === 'link', '数组形式 headers 也处理')
const fromHeaders = guardHeaders(new Headers({ accept: 'text/plain' }))
ok(!fromHeaders.error && (fromHeaders.headers as Record<string, string>).accept === 'text/plain', 'Headers 形式保留正常值')

// 真实 global fetch：包装后不再触发 WebIDL ByteString，且请求不带 link。
const server = createServer((req, res) => { res.end(String(req.headers.link ?? 'no-link')) })
server.listen(0, '127.0.0.1'); await once(server, 'listening')
const port = (server.address() as { port: number }).port
const url = `http://127.0.0.1:${port}/`
try {
  installSafeGlobalFetch()
  const res = await fetch(url, { headers: { link: 'a\u2018b' } })
  ok(res.status === 200 && (await res.text()) === 'no-link', 'global fetch 丢弃非法 link 后正常发出')
  const before = await fetch(url, { headers: { accept: 'text/plain' } }).then((r) => r.text())
  ok(before === 'no-link', 'global fetch 正常请求不受影响')
  let blocked = false
  try { await fetch(url, { headers: { authorization: 'Bearer a\u2018b' } }) } catch (e) { blocked = e instanceof HeaderValueError }
  ok(blocked, 'global fetch 对敏感头显式拒绝')
} finally {
  server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r()))
}

if (failed) {
  console.error(`\n${failed} 项断言失败`)
  process.exitCode = 1
} else {
  console.log('\n✓ 请求头安全边界全部通过')
}
