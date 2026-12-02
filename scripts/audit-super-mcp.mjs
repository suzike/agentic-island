// M5 拍板 MCP 隔离审计（真实构建产物 + 真实 stdio 管道）：不 mock 协议层，spawn electron --super-mcp 逐行喂 JSON-RPC。
// 覆盖：与常驻 GUI 并存无冲突（同一隔离 userData 上先起 GUI 岛再拉 MCP 无头进程，两者都活着）、
// initialize 豁免鉴权、无/错 token -32001 且不回显期望值、tools/list 四工具与鉴权描述、
// list_decisions 摘要（无 link/about）、get_decision 全文详情（含 link/about/lane/rule/年龄）、
// 未 confirm 拒绝、confirm 后真执行且 decisions.jsonl 落盘恰好一行、stdin 关闭 exit 0。
// 已知边界（index.ts 注释同源）：Windows 上 Electron 子进程会在 stdout 先写一对 \r\n（electron#28072）——解析器跳过非 JSON 行。
// node scripts/audit-super-mcp.mjs [--self-test]
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const root = resolve(import.meta.dirname, '..')
const electron = join(root, 'node_modules/electron/dist/electron.exe')
const main = join(root, 'out/main/index.js'), page = join(root, 'out/renderer/index.html')
const TOKEN = 'audit-mcp-shared-secret-42'
const json = JSON.stringify
const args = process.argv.slice(2)
if (args.length > 1 || (args.length && args[0] !== '--self-test')) throw Error('只接受 --self-test；路径与端口不得从外部指定')

// 夹具全部由新 mkdtemp 根衍生；不继承真实 Autoloop/Claude/Codex/审计配置（同 audit-super-chain 的过滤面）。
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'aiisland-mcp-'))
  const home = join(dir, 'home'), profile = join(dir, 'userData'), tmp = join(dir, 'tmp')
  try {
    for (const folder of [home, profile, tmp, join(home, '.claude'), join(home, '.codex'), join(home, 'AppData/Roaming'), join(home, 'AppData/Local'), join(profile, 'super')]) await mkdir(folder, { recursive: true })
    // 不写 superAgent 配置：headless 走隔离演示 provider（audit 实例自动注册），鉴权与协议与数据源无关
    await writeFile(join(profile, 'config.json'), json({ theme: 'control-center', settings: { autoConnect: false, autostart: false, sound: false }, feedSources: [] }), { flag: 'wx' })
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(AIISLAND_|AGENT_AUTOLOOP_|AUTOLOOP_|CLAUDE_|CODEX_|ELECTRON_|NODE_|VITE_|HOME$|USERPROFILE$|HOMEDRIVE$|HOMEPATH$|APPDATA$|LOCALAPPDATA$|TEMP$|TMP$)/i.test(k)))
    Object.assign(env, {
      HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData/Roaming'), LOCALAPPDATA: join(home, 'AppData/Local'), TEMP: tmp, TMP: tmp,
      CLAUDE_CONFIG_DIR: join(home, '.claude'), CODEX_HOME: join(home, '.codex'), AGENT_AUTOLOOP_HOME: join(profile, 'demo-autoloop'),
      AIISLAND_ALLOW_AUDIT_INSTANCE: '1', AIISLAND_AUDIT_USER_DATA: profile, AIISLAND_SKIP_HOOKS: '1', AIISLAND_BRIDGE_FILE: join(profile, 'bridge.json')
    })
    return { dir, home, profile, journal: join(profile, 'super', 'decisions.jsonl'), env }
  } catch (e) { await rm(dir, { recursive: true, force: true }); throw e }
}

function killTree(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode) return
  const result = spawnSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32/taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { encoding: 'utf8', windowsHide: true, timeout: 10000 })
  // 128/255 = PID 已不存在（Windows taskkill 在进程刚好自行退出时返回 255）：
  // 与退出检查之间存在竞态时不算清理失败，否则会把"已经退出"误报成审计失败。
  if (result.error || ![0, 128, 255].includes(result.status)) throw Error(`无法清理进程树（PID ${child.pid}）：${result.error?.message || result.status}`)
}

async function until(label, probe, timeout = 12000) {
  const end = Date.now() + timeout
  do { const value = await probe(); if (value) return value; await delay(80) } while (Date.now() < end)
  throw Error(`等待超时：${label}`)
}

/** 等常驻 GUI 岛真正起窗：读本次 userData 自己的 DevToolsActivePort → /json/list 里找到我们的渲染页。 */
async function waitGuiUp(profile, child) {
  return until('常驻 GUI 岛窗口', async () => {
    if (child.exitCode !== null || child.signalCode) throw Error(`GUI 实例提前退出：${child.exitCode ?? child.signalCode}`)
    let port
    try { port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0]) } catch (e) { if (e.code === 'ENOENT') return; throw e }
    if (!(port > 0 && port < 65536)) return
    let targets
    try { targets = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(800) }).then(r => r.json()) } catch { return }
    return targets.find(t => t.type === 'page' && t.url.startsWith('file:') && resolve(fileURLToPath(t.url)).toLowerCase() === page.toLowerCase())
  }, 30000)
}

/** 最小 MCP stdio 客户端：按 id 关联回帧；非 JSON 行（Electron 开场 \r\n 等）按 MCP SDK 同款语义跳过。 */
class Mcp {
  seq = 0
  pending = new Map()
  constructor(child) {
    this.child = child
    child.stdout.setEncoding('utf8')
    const rl = createInterface({ input: child.stdout })
    rl.on('line', (line) => {
      let msg
      try { msg = JSON.parse(line) } catch { return } // 官方 SDK 对解析失败的行同样按错误跳过后继续
      const w = this.pending.get(msg.id)
      if (!w) return
      clearTimeout(w.timer); this.pending.delete(msg.id)
      w.yes(msg)
    })
    // spawn 失败/提前退出：立即拒绝所有在途请求（fail fast，不等 10s 超时）
    const boom = (why) => { for (const [id, w] of this.pending) { clearTimeout(w.timer); w.no(Error(why)); this.pending.delete(id) } }
    child.once('error', (e) => boom(`MCP 进程启动失败：${e.message}`))
    child.once('exit', (code, signal) => { if (this.pending.size) boom(`MCP 进程提前退出：${code ?? signal}`) })
  }
  request(method, params = {}, timeout = 10000) {
    const id = ++this.seq
    return new Promise((yes, no) => {
      const timer = setTimeout(() => { this.pending.delete(id); no(Error(`MCP 超时：${method}`)) }, timeout)
      this.pending.set(id, { yes, no, timer })
      this.child.stdin.write(json({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
  }
  /** 反复调用直到 probe 从响应里拿到想要的东西（演示快照就绪前 decisions 可能短暂为空）；错误帧直接硬失败不重试。 */
  async untilReq(label, method, params, probe, timeout = 15000) {
    return until(label, async () => {
      if (this.child.exitCode !== null || this.child.signalCode) throw Error(`MCP 进程提前退出：${this.child.exitCode ?? this.child.signalCode}`)
      const r = await this.request(method, params, 8000)
      if (r.error) throw Error(`${method} 被拒（${r.error.code}）：${r.error.message}`)
      return probe(r)
    }, timeout)
  }
}

async function audit() {
  if (process.platform !== 'win32') throw Error('该审计用于 Windows Electron 桌面应用')
  // 旧构建不能用来测新工具与鉴权：构建产物必须已包含 get_decision 与 --mcp-token 接线。
  const built = await readFile(main, 'utf8')
  assert.ok(built.includes('get_decision') && built.includes('--mcp-token'), '构建产物过旧（缺 get_decision/--mcp-token）：请先 npm run build')
  const f = await fixture()
  let gui, mcp, failure
  const errors = []
  try {
    // 1) 先起常驻 GUI 岛（与 MCP 同一份隔离 userData——生产语义：岛在跑，Agent 客户端随时拉起无头 MCP）
    gui = spawn(electron, [root, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${f.profile}`, '--disable-background-networking'], { cwd: root, env: f.env, stdio: 'ignore', windowsHide: true })
    console.log(`隔离 GUI 实例启动；userData=${f.profile}`)
    await waitGuiUp(f.profile, gui)
    console.log('通过：常驻 GUI 岛在隔离 userData 上起窗（并存前置就位）。')

    // 2) 同一 userData 上拉起无头 MCP（单实例锁必须对 --super-mcp 跳过，否则这里直接死锁/退出）
    mcp = spawn(electron, [root, '--super-mcp', '--mcp-token', TOKEN, '--disable-background-networking'], { cwd: root, env: f.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let stderrTail = ''
    mcp.stderr.setEncoding('utf8'); mcp.stderr.on('data', (d) => { stderrTail = (stderrTail + d).slice(-4000) })
    const client = new Mcp(mcp) // spawn 错误/提前退出由 Mcp 内部 fail-fast 转为请求拒绝

    // initialize：豁免鉴权（此时没带 token 也能过闸，正好证明豁免）
    const init = await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'audit', version: '0' } })
    assert.equal(init.result?.serverInfo?.name, 'agentic-island')
    assert.ok(init.result.protocolVersion, '握手必须回 protocolVersion')
    console.log(`通过：initialize 握手（serverInfo=${init.result.serverInfo.name} ${init.result.serverInfo.version}，协议 ${init.result.protocolVersion}）；鉴权豁免成立。`)

    // 无 token → -32001；错 token → -32001；错误信息绝不回显期望值
    const noTok = await client.request('tools/list')
    assert.equal(noTok.error?.code, -32001, '无 token 必须拒绝')
    const badTok = await client.request('tools/list', { _meta: { token: 'totally-wrong-guess' } })
    assert.equal(badTok.error?.code, -32001, '错 token 必须拒绝')
    for (const frame of [noTok, badTok]) {
      const text = json(frame)
      assert.ok(!text.includes(TOKEN), '错误帧不得回显期望令牌')
      assert.ok(!text.includes('totally-wrong-guess'), '错误帧不得回显提交令牌')
    }
    console.log('通过：无 token / 错 token 一律 -32001，且错误信息不回显期望值。')

    // 带对 token：四工具齐全，描述写明鉴权约定与「拍板前先读全文」
    const tl = await client.request('tools/list', { _meta: { token: TOKEN } })
    const tools = tl.result?.tools
    assert.deepEqual(tools.map((t) => t.name).sort(), ['answer', 'get_decision', 'get_plan', 'get_trace', 'list_decisions', 'list_feedback', 'list_plans', 'resolve'])
    assert.ok(tools.every((t) => t.description.includes('_meta.token')), '共享密钥模式描述必须写明 _meta.token 约定')
    const getTool = tools.find((t) => t.name === 'get_decision')
    assert.ok(getTool.description.includes('拍板前必须先 get_decision 读全文'))
    console.log('通过：tools/list 八工具（拍板 4 + 只读审阅 list_plans/get_plan/get_trace/list_feedback），描述含鉴权约定与先读全文。')

    // list_decisions 摘要：演示卡就绪后断言白名单字段（摘要无 link/about）
    const cards = await client.untilReq('演示待拍板卡就绪', 'tools/call', { name: 'list_decisions', arguments: {}, _meta: { token: TOKEN } }, (r) => {
      const list = r.result ? JSON.parse(r.result.content[0].text) : null
      return Array.isArray(list) && list.length >= 3 ? list : null
    })
    const summary56 = cards.find((c) => c.id === 'autoloop:56')
    assert.ok(summary56, '列表必须有演示 ask 卡 autoloop:56')
    assert.deepEqual(Object.keys(summary56).sort(), ['ageMinutes', 'createdAt', 'id', 'kind', 'lane', 'options', 'recommend', 'rule', 'text', 'title'])
    assert.ok(!('link' in summary56) && !('about' in summary56), '摘要不带 link/about')
    console.log('通过：list_decisions 摘要白名单（无 link/about），演示三卡就绪。')

    // get_decision 全文：不截断 text + link/about/lane/rule/年龄上下文
    const gd = await client.request('tools/call', { name: 'get_decision', arguments: { cardId: 'autoloop:56' }, _meta: { token: TOKEN } })
    const d = JSON.parse(gd.result.content[0].text)
    assert.equal(d.text, '两种方式今天都能发出。快递可追踪但贵 12 元，自提需客户到店。', '详情全文与演示卡逐字一致')
    assert.deepEqual(Object.keys(d).sort(), ['about', 'ageMinutes', 'createdAt', 'id', 'kind', 'lane', 'link', 'options', 'recommend', 'rule', 'text', 'title'])
    assert.equal(d.link, 'https://shop.example.com/orders/1287'); assert.equal(d.lane, '#1287'); assert.equal(d.rule, '订单跟进')
    assert.equal(d.about, '发货后把物流单号回填到工单'); assert.deepEqual(d.options, ['顺丰快递', '门店自提', '顺丰到付']); assert.equal(d.recommend, 0)
    assert.ok(d.ageMinutes >= 5 && d.ageMinutes <= 10, `年龄分钟应≈7，实测 ${d.ageMinutes}`)
    const gdMiss = await client.request('tools/call', { name: 'get_decision', arguments: { cardId: 'autoloop:9999' }, _meta: { token: TOKEN } })
    assert.equal(gdMiss.error?.code, -32000, '查无卡片 → 业务错')
    console.log(`通过：get_decision 全文+link/about 上下文（年龄 ${d.ageMinutes} 分）；查无卡片报业务错。`)

    // answer 两步闸：未 confirm 拒绝不落盘；confirm 真执行且 decisions.jsonl 恰好新增一行
    const aNo = await client.request('tools/call', { name: 'answer', arguments: { cardId: 'autoloop:56', choice: 0 }, _meta: { token: TOKEN } })
    assert.equal(aNo.error?.code, -32000, '未 confirm 必须业务拒')
    assert.ok(aNo.error.message.includes('confirm:true'), '拒绝信息必须指路 confirm:true')
    const before = await readdir(f.journal).then(() => readFile(f.journal, 'utf8')).catch(() => '')
    const aOk = await client.request('tools/call', { name: 'answer', arguments: { cardId: 'autoloop:56', choice: 0, confirm: true }, _meta: { token: TOKEN } })
    assert.equal(JSON.parse(aOk.result.content[0].text).ok, true, 'confirm 后真执行')
    const line = await until('decisions.jsonl 落盘', async () => {
      const text = await readFile(f.journal, 'utf8').catch(() => '')
      return text !== before && text.trim().split('\n').filter(Boolean).length >= 1 ? text.trim().split('\n').filter(Boolean) : null
    })
    assert.equal(line.length, 1, '裁决日志恰好新增一行')
    const rec = JSON.parse(line[0])
    assert.deepEqual({ provider: rec.provider, cardId: rec.cardId, action: rec.action, choice: rec.choice, choiceText: rec.choiceText, rule: rec.rule, lane: rec.lane },
      { provider: 'autoloop', cardId: 56, action: 'answer', choice: 0, choiceText: '顺丰快递', rule: '订单跟进', lane: '#1287' })
    console.log('通过：answer 未 confirm 拒绝；confirm 后执行且 decisions.jsonl 落盘一行（provider/cardId/choice/裁决上下文齐全）。')

    // 并存收尾 + stdin 关闭 exit 0。退出码 0 是硬断言；退出耗时另记（Chromium 收尾在本机波动 0.5–13s，
    // 与并存/流量相关但与退出码无关——「无僵尸进程」才是协议契约，45s 上限防慢机误报）。
    assert.equal(gui.exitCode, null, '整个协议流程期间常驻 GUI 必须一直活着')
    assert.ok(!/Uncaught|FATAL|Cannot find module/i.test(stderrTail), `MCP stderr 不应有崩溃：${stderrTail.slice(0, 200)}`)
    const quitAt = Date.now()
    mcp.stdin.end()
    const [code] = await Promise.all([
      // 注意 until 以真值判断返回：exit 0 是 falsy，这里包一层对象再解包
      until('MCP stdin 关闭后退出', () => (mcp.exitCode !== null ? { code: mcp.exitCode } : null), 45000),
      delay(300)
    ])
    assert.equal(code.code, 0, `stdin 关闭后必须 exit 0，实测 ${code.code}`)
    assert.equal(gui.exitCode, null, 'MCP 退出后常驻 GUI 仍须活着')
    console.log(`通过：与常驻 GUI 全程并存无冲突（同一 userData，两进程都活到收尾）；MCP stdin 关闭 exit 0（收尾耗时 ${((Date.now() - quitAt) / 1000).toFixed(1)}s）。`)
  } catch (e) { failure = e } finally {
    try { if (mcp) killTree(mcp) } catch (e) { errors.push(e) }
    try { killTree(gui) } catch (e) { errors.push(e) }
    try { await rm(f.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 }) } catch (e) { errors.push(e) }
    if (failure) errors.unshift(failure)
    if (errors.length === 1) throw errors[0]
    if (errors.length) throw new AggregateError(errors, '审计与清理错误，保留所有原因')
  }
}

async function selfTest() {
  const f = await fixture()
  try {
    assert.equal(f.env.AIISLAND_ALLOW_AUDIT_INSTANCE, '1'); assert.equal(f.env.AIISLAND_SKIP_HOOKS, '1')
    assert.equal(f.env.AIISLAND_AUDIT_USER_DATA, f.profile, '护栏 userData 必须指向夹具 profile')
    for (const key of ['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'AGENT_AUTOLOOP_HOME', 'AIISLAND_BRIDGE_FILE']) assert.ok(f.env[key].startsWith(f.dir), `${key} 必须隔离在夹具内`)
    assert.ok(!('ELECTRON_RUN_AS_NODE' in f.env))
    assert.deepEqual(await readdir(join(f.profile, 'super')), [], 'super 目录应存在且为空（裁决日志由本次 answer 现写）')
    const cfg = JSON.parse(await readFile(join(f.profile, 'config.json'), 'utf8'))
    assert.ok(!('superAgent' in cfg), '夹具不预置 superAgent：数据面走隔离演示 provider')
  } finally { await rm(f.dir, { recursive: true, force: true }) }
  console.log('自检通过：夹具护栏（ALLOW_AUDIT_INSTANCE/AUDIT_USER_DATA/SKIP_HOOKS）与 HOME/配置全部隔离，未启动 Electron。')
}

if (args[0] === '--self-test') await selfTest()
else {
  let interrupted = false
  const stop = () => { interrupted = true; process.exitCode = 130 }
  process.once('SIGINT', stop); process.once('SIGTERM', stop)
  try { await audit(); if (interrupted) throw Error('用户中止') }
  finally { process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop) }
}
