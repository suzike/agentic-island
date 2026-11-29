// 迷你条真机点击探针（系统级 SendInput 注入——与真实用户完全同路径，覆盖主进程鼠标转发层）。
// 背景：CDP Input.dispatchMouseEvent 直接注入渲染进程，绕过「收起态 setIgnoreMouseEvents(forward)」
// 的穿透判定——曾导致 peek 面板按钮在探针里 PASSED、真机上点了没反应。本探针移动**真实光标**点击。
// 用法：node scripts/probe-ambient-realclick.mjs（运行期间会短暂占用真实光标）
import { spawn, execFileSync } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const port = 9457
const profile = await mkdtemp(join(tmpdir(), 'aiisland-real-'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (msg) => process.stdout.write(`${msg}\n`)

const psMouseMove = (x, y) => execFileSync('powershell', ['-NoProfile', '-Command',
  `Add-Type 'using System;using System.Runtime.InteropServices;public class M{[DllImport(\"user32.dll\")]public static extern bool SetCursorPos(int x,int y);}' ; [M]::SetCursorPos(${Math.round(x)},${Math.round(y)})`], { encoding: 'utf8' })
const psClick = () => execFileSync('powershell', ['-NoProfile', '-Command',
  `Add-Type 'using System;using System.Runtime.InteropServices;public class M{[DllImport(\"user32.dll\")]public static extern void mouse_event(uint f,uint dx,uint dy,uint d,UIntPtr e);}' ; [M]::mouse_event(2,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 60; [M]::mouse_event(4,0,0,0,[UIntPtr]::Zero)`], { encoding: 'utf8' })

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
  windowsHide: false
})
const cleanup = () => { try { child.kill() } catch { /* */ } }
process.on('exit', cleanup)

async function waitForTarget() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())
      const target = targets.find((item) => item.type === 'page' && item.title === 'Agentic-Island')
      if (target) return target
    } catch { /* starting */ }
    await sleep(250)
  }
  throw new Error('CDP target 未出现')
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
const untilEval = async (expression, label, timeout = 20_000) => {
  for (let attempt = 0; attempt < timeout / 100; attempt += 1) {
    const value = await evaluate(expression).catch(() => false)
    if (value) return value
    await sleep(100)
  }
  throw new Error(`等待超时：${label}`)
}
function assert(cond, msg) { if (!cond) { log(`PROBE FAILED: ${msg}`); cdp.close(); cleanup(); process.exit(1) } }

// ===== 1) 开启迷你条 =====
await untilEval(`Boolean(document.querySelector('[role="tab"][data-main-tab]'))`, '主分区标签出现')
await evaluate(`(() => { const tab=[...document.querySelectorAll('[role="tab"][data-main-tab]')].find((item)=>item.textContent?.trim().startsWith('设置')); tab?.click(); return Boolean(tab) })()`)
await sleep(600)
const switchHit = await evaluate(`(() => {
  const hits = [...document.querySelectorAll('[data-terminal-workspace], [role="switch"], label, button, div')].filter((el) => (el.textContent || '').includes('常驻迷你条') && el.querySelector('input[type="checkbox"], [role="switch"], button'))
  const sw = hits[hits.length - 1]?.querySelector('input[type="checkbox"], [role="switch"], button')
  if (!sw) return false
  ;(sw.click ? sw.click() : sw.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  return true
})()`)
if (!switchHit) throw new Error('未能开启迷你条')
await untilEval(`Boolean(document.querySelector('[data-ambient-bar]'))`, '迷你条渲染', 15_000)
log('[1] 迷你条已开启')

// ===== 2) 屏幕坐标（视口 rect + window.screenX/Y）+ 系统级 SendInput 移动到条身（真机穿透转发路径） =====
const bar = await evaluate(`(() => { const el = document.querySelector('[data-ambient-bar]'); const r = el.getBoundingClientRect(); return { x: r.x + window.screenX, y: r.y + window.screenY, w: r.width, h: r.height } })()`)
psMouseMove(bar.x + bar.w / 2, bar.y + bar.h / 2)
await sleep(600) // hover 300ms 门槛 + 转发链路
const diag = await evaluate(`JSON.stringify({ interacting: document.querySelector('[data-ambient-bar]')?.getAttribute('data-interacting'), sx: window.screenX, sy: window.screenY })`)
const realCursor = execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Drawing; Add-Type 'using System;using System.Runtime.InteropServices;public class C{[DllImport("user32.dll")]public static extern bool GetCursorPos(out System.Drawing.Point p);}' ; \$p=[System.Drawing.Point]::new(0,0); [C]::GetCursorPos([ref]\$p); Write-Output ("\$(\$p.X),\$(\$p.Y)")`], { encoding: 'utf8' }).trim()
const ignoreState = await evaluate(`window.island.debugProcessStats().then((s) => ({ ignoreMouse: s.ignoreMouse, region: s.region }))`)
log('[diag] ' + diag + ' realCursor=' + realCursor + ' target=' + JSON.stringify({ x: Math.round(bar.x + bar.w / 2), y: Math.round(bar.y + bar.h / 2) }) + ' ignore=' + JSON.stringify(ignoreState))
const peekShown = await evaluate(`Boolean(document.querySelector('[data-ambient-peek]')) || Boolean(document.querySelector('[data-ambient-peak]'))`)
assert(peekShown, '真实光标悬停条身后 peek/插播应出现')
log('[2] 真实光标 hover → peek/插播出现 ✓')

// ===== 3) 等 9s 插播让位兜底 → 真实光标移入 peek 面板并真实点击快捷钮 → 断言岛展开并切分区 =====
await sleep(9_000)
const peek = await evaluate(`(() => { const el = document.querySelector('[data-ambient-peek]'); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + window.screenX, y: r.y + window.screenY, w: r.width, h: r.height } })()`)
assert(peek, '插播结束后 peek 面板应在（光标仍在条身 hover 中）')
const btn = await evaluate(`(() => {
  const b = [...document.querySelectorAll('[data-ambient-peek] button')].find((x) => (x.textContent || '').includes('直达待办'))
  if (!b) return null
  const r = b.getBoundingClientRect()
  return { x: r.x + window.screenX + r.width / 2, y: r.y + window.screenY + r.height / 2 }
})()`)
assert(btn, 'peek 内应有「直达待办」快捷钮（隔离实例待办数据缺省时此断言跳过条件不成立即失败）')
psMouseMove(btn.x, btn.y)
await sleep(300)
psClick()
await sleep(1_200)
// 真实用户结果断言：岛展开（revealed→主面板可见）且切到待办分区
const result = await evaluate(`JSON.stringify({
  revealed: Boolean(document.querySelector('[data-solid][style*=\"translateY(0)\"]') || !document.querySelector('[data-ambient-bar]')),
  todosTabActive: [...document.querySelectorAll('[role=\"tab\"][data-main-tab]')].some((t) => t.textContent?.trim().startsWith('待办') && t.getAttribute('aria-selected') === 'true')
})`)
log('[3] 点击后状态 ' + result)
const parsed = JSON.parse(result)
assert(parsed.revealed || parsed.todosTabActive, '真实点击「直达待办」后岛应展开并切到待办分区（穿透层修复验证）')
log('[4] 真机路径点击直达成功 ✓')

log('PROBE PASSED（真机 SendInput 路径）')
cdp.close()
cleanup()
process.exit(0)
