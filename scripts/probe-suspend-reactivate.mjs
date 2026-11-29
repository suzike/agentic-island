// 复现探针 v2：专测「挂起 → 回车重连」链路。
// 背景：bench L 断言「切回挂起会话不得静默重启 PTY」失败（1→2）+ bench --only l「挂起提示」超时
// + 探针「守卫 echo 无回显」三案并案。本探针把链路拆步验证：挂起是否发生 → 回车是否触达 onData
// → island.ptyInput 是否被调 → PTY 是否重启 → 提示符是否回来。每步独立打印，失败点即根因所在。
// 用法：node scripts/probe-suspend-reactivate.mjs
import { spawn } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const port = 9445
const profile = await mkdtemp(join(tmpdir(), 'aiisland-susp-'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (msg) => process.stdout.write(`${msg}\n`)

class Cdp {
  constructor(url) { this.seq = 0; this.pending = new Map(); this.ws = new WebSocket(url) }
  async open() {
    await new Promise((resolveOpen, reject) => {
      this.ws.addEventListener('open', resolveOpen, { once: true })
      this.ws.addEventListener('error', reject)
    })
    this.ws.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data))
      const waiter = this.pending.get(message.id)
      if (!waiter) return
      this.pending.delete(message.id)
      if (message.error) waiter.reject(new Error(message.error.message)); else waiter.resolve(message.result)
    })
  }
  send(method, params = {}) {
    const id = ++this.seq
    return new Promise((resolveSend, reject) => { this.pending.set(id, { resolve: resolveSend, reject }); this.ws.send(JSON.stringify({ id, method, params })) })
  }
  close() { this.ws.close() }
}

const child = spawn(electron, [root, `--remote-debugging-port=${port}`], {
  cwd: root,
  env: { ...process.env, AIISLAND_SKIP_HOOKS: '1', AIISLAND_ALLOW_AUDIT_INSTANCE: '1', AIISLAND_AUDIT_USER_DATA: profile },
  stdio: 'ignore',
  windowsHide: true
})
const cleanup = () => { try { child.kill() } catch { /* */ } }
process.on('exit', cleanup)
process.on('SIGINT', () => { cleanup(); process.exit(1) })

async function waitForTarget() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const targets = await fetch(`http://127.0.0.1:9445/json/list`).then((response) => response.json())
      const target = targets.find((item) => item.type === 'page' && item.title === 'Agentic-Island')
      if (target) return target
    } catch { /* renderer is still starting */ }
    await sleep(250)
  }
  throw new Error('CDP target 未出现（实例未启动？）')
}

const target = await waitForTarget()
const cdp = new Cdp(target.webSocketDebuggerUrl)
await cdp.open()
await cdp.send('Runtime.enable')
const evaluate = async (expression) => {
  const out = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (out.exceptionDetails) throw new Error(`${out.exceptionDetails.text} ${out.exceptionDetails.exception?.description || ''}`.trim())
  return out.result?.value
}
const untilEval = async (expression, label, timeout = 30_000) => {
  for (let attempt = 0; attempt < timeout / 100; attempt += 1) {
    const value = await evaluate(expression).catch(() => false)
    if (value) return value
    await sleep(100)
  }
  throw new Error(`等待超时：${label}`)
}

// ===== 1) 切到终端分区 =====
await untilEval(`Boolean(document.querySelector('[role="tablist"]'))`, '主分区标签出现')
await evaluate(`(() => { const tab=[...document.querySelectorAll('[role="tab"][data-main-tab]')].find((item)=>item.textContent?.trim().startsWith('终端')); tab?.click(); return Boolean(tab) })()`)
await untilEval(`Boolean(document.querySelector('[title^="新建终端标签"]'))`, '终端标题栏挂载')

// ===== 2) hook ptyInput =====
await evaluate(`(() => {
  const raw = window.island.ptyInput.bind(window.island)
  window.__ptyLog = []
  window.island.ptyInput = (id, data) => { window.__ptyLog.push({ t: Date.now(), id: String(id).slice(-6), data: String(data).slice(0, 60) }); return raw(id, data) }
  return true
})()`)

// ===== 3) newTab A + 等活动 =====
const tabs0 = await evaluate(`[...document.querySelectorAll('[role="tab"][data-terminal-session-id]')].length`)
await evaluate(`document.querySelector('[title^="新建终端标签"]')?.click(); true`)
await untilEval(`[...document.querySelectorAll('[role="tab"][data-terminal-session-id]')].length === ${tabs0 + 1}`, '新会话标签出现')
await untilEval(`(() => { const tabs=[...document.querySelectorAll('[role="tab"][data-terminal-session-id]')]; const last = tabs[tabs.length-1]; return last && document.querySelector('[data-terminal-host]')?.getAttribute('data-terminal-session-id') === last.getAttribute('data-terminal-session-id') })()`, '新会话已激活')
await untilEval(`(() => { const m = document.querySelector('[data-terminal-host] > div')?.__termState?.last; if (!m) return false; for (const v of m.values()) return v > 0; return false })()`, '新会话有活动记录')

// ===== 4) min=1 → 轮询等挂起（挂起 Set size） =====
const idleProbe = await evaluate(`(() => { const el = document.querySelector('[data-terminal-host] > div'); if (!el?.__termIdle) return { err: 'no-termIdle' }; el.__termIdle.min = 1; return { minNow: el.__termIdle.min } })()`)
log(`[idle] ${JSON.stringify(idleProbe)}`)
let suspendedAt = -1
for (let i = 0; i < 60; i += 1) {
  await sleep(2000)
  const d = await evaluate(`(() => { const el=document.querySelector('[data-terminal-host] > div'); const st=el.__termState; return { suspended: st.suspended.size, pty: 0 } })()`)
  if (d.suspended >= 1) { suspendedAt = i * 2; break }
}
if (suspendedAt < 0) throw new Error('等待超时：挂起未发生')
log(`[1] 挂起发生 @ t+${suspendedAt}s`)

// ===== 5) 回车重连：激活 A → __xterm.input('\r') → 3s 后查全链路 =====
const before = await evaluate(`window.island.debugProcessStats().then((s) => s.ptySessions)`)
await evaluate(`document.querySelector('[data-terminal-host] > div').__xterm.input('\\r'); true`)
await sleep(3000)
const after = await evaluate(`window.island.debugProcessStats().then((s) => ({ pty: s.ptySessions, alive: s.ptyAliveIds || [] }))`)
const ptyLog = await evaluate('window.__ptyLog')
const rowsTail = await evaluate(`(document.querySelector('.xterm-rows')?.textContent || '').slice(-60)`)
const suspSize = await evaluate(`(() => { const el=document.querySelector('[data-terminal-host] > div'); return el.__termState.suspended.size })()`)
const hookAlive = await evaluate(`window.island.ptyInput.toString().includes('__ptyLog')`)
log(`[2] 回车重连：pty ${before}→${after.pty} alive=[${(after.alive || []).map((x) => x.slice(-6)).join(',')}] susp=${suspSize} hookAlive=${hookAlive}`)
log(`[2] ptyInput 调用=${JSON.stringify(ptyLog)}`)
log(`[2] rowsTail=${JSON.stringify(rowsTail)}`)
const reconnected = after.pty > before && suspSize === 0 && (rowsTail || '').includes('PS')
log(`[结论] ${reconnected ? '回车重连链路 OK' : '回车重连失效——见上方各步'}`)

cdp.close()
cleanup()
process.exit(reconnected ? 0 : 1)
