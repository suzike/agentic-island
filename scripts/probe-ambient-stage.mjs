// 迷你条 Stage 冒烟探针（隔离实例）：开启迷你条 → hover peek → 右键场景菜单 → 状态舱直达。
// 用法：node scripts/probe-ambient-stage.mjs
import { spawn } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const port = 9451
const profile = await mkdtemp(join(tmpdir(), 'aiisland-amb-'))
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

async function waitForTarget() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json())
      const target = targets.find((item) => item.type === 'page' && item.title === 'Agentic-Island')
      if (target) return target
    } catch { /* renderer is still starting */ }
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

// ===== 1) 开启迷你条（设置分区 → 找迷你条开关） =====
await untilEval(`Boolean(document.querySelector('[role="tab"][data-main-tab]'))`, '主分区标签出现')
await evaluate(`(() => { const tab=[...document.querySelectorAll('[role="tab"][data-main-tab]')].find((item)=>item.textContent?.trim().startsWith('设置')); tab?.click(); return Boolean(tab) })()`)
await sleep(600)
const switchHit = await evaluate(`(() => {
  const hits = [...document.querySelectorAll('[data-terminal-workspace], [role="switch"], label, button, div')].filter((el) => (el.textContent || '').includes('常驻迷你条') && el.querySelector('input[type="checkbox"], [role="switch"], button'))
  const el = hits[hits.length - 1]
  const sw = el?.querySelector('input[type="checkbox"], [role="switch"], button')
  if (!sw) return false
  ;(sw.click ? sw.click() : sw.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  return true
})()`)
if (!switchHit) throw new Error('未能开启迷你条开关（选择器未命中）')
await untilEval(`Boolean(document.querySelector('[data-ambient-bar]'))`, '迷你条渲染出现', 15_000)
log('[1] 迷你条已开启并渲染 ✓')

// ===== 2) hover peek：鼠标悬停条身 ≥300ms → peek 面板出现；移出后消失 =====
const barBox = await evaluate(`(() => { const el = document.querySelector('[data-ambient-bar]'); const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } })()`)
await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(barBox.x + barBox.w / 2), y: Math.round(barBox.y + barBox.h / 2) })
await sleep(500) // > 300ms 门槛
// 插播让位（spec 设计：peakOn 时 peek 不渲染）——无条件等 9s 兜底（新实例常有 P0 种子事件插播）
await sleep(9_000)
const peekShown = await evaluate(`Boolean(document.querySelector('[data-ambient-peek]'))`)
assert(peekShown, 'hover 后 peek 应出现（插播已结束）')
log('[2] hover peek 出现 ✓')
// ===== 2b) 命中区合并（真机反馈 bug）：鼠标从条身移入 peek 面板，面板必须保持可交互 =====
const peekBox = await evaluate(`(() => { const el = document.querySelector('[data-ambient-peek]'); const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } })()`)
await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(peekBox.x + peekBox.w / 2), y: Math.round(peekBox.y + peekBox.h / 2) })
await sleep(450) // 超过 100ms 宽限：若命中区没合并，面板此刻已消失
const peekKept = await evaluate(`Boolean(document.querySelector('[data-ambient-peek]'))`)
assert(peekKept, '鼠标移入 peek 面板后面板必须保持（命中区合并）')
const btnClickable = await evaluate(`(() => { const b=[...document.querySelectorAll('[data-ambient-peek] button')].find((x)=>(x.textContent||'').trim().length > 0); if (!b) return 'no-btn'; b.click(); return 'clicked' })()`)
assert(btnClickable === 'clicked', 'peek 面板内应有可点击的快捷按钮')
// ===== 2c-0) CDP mousemove 到达性验证：穿透模式下渲染层是否真的收到 mousemove =====
  const armCount = await evaluate(`(() => { window.__mm = 0; window.addEventListener('mousemove', () => { window.__mm += 1 }); return true })()`)
  const peekBox0 = await evaluate(`(() => { const el = document.querySelector('[data-ambient-peek]'); const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } })()`)
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(peekBox0.x + peekBox0.w / 2), y: Math.round(peekBox0.y + peekBox0.h / 2) })
  await sleep(300)
  const mm = await evaluate(`window.__mm`)
  log('[2c-0] CDP mouseMoved 到达渲染层计数=' + mm)
// ===== 2c) 穿透豁免（v1.5.1 真机反馈的核心修复）：指针落在 peek 区域时主进程必须关闭点击穿透，
// 否则系统吞掉 click（CDP 注入测不到这一层——本断言直接读主进程穿透状态） =====
const zoneDiag = await evaluate(`JSON.stringify({
  hit: (() => { const b = document.querySelector('[data-ambient-peek]'); const r = b.getBoundingClientRect(); const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); if (!el) return 'none'; const chain = []; let cur = el; for (let i = 0; i < 4 && cur; i += 1) { chain.push(cur.tagName + '|' + String(cur.className).slice(0, 24) + '|' + Object.keys(cur.dataset || {}).slice(0, 3).join(',')); cur = cur.parentElement } return chain.join(' <- ') })(),
  openReported: Boolean(document.querySelector('[data-ambient-peek]'))
})`)
log('[2c-diag] ' + zoneDiag)
const stats = await evaluate(`window.island.debugProcessStats().then((s) => ({ ignoreMouse: s.ignoreMouse, region: s.region }))`)
log('[2c-stats] ' + JSON.stringify(stats))
const ign = stats ? stats.ignoreMouse : null
assert(ign === false, `指针在 peek 区域时点击穿透应关闭（ignoreMouse=false），实际 ${ign}`)
log('[2c] 指针在 peek 区域 → 主进程穿透已关闭 ✓')
log('[2b] 移入 peek 面板保持 + 按钮可点 ✓')
await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 10, y: 300 })
await sleep(400) // > 100ms 宽限
const peekGone = await evaluate(`!Boolean(document.querySelector('[data-ambient-peek]'))`)
assert(peekGone, '鼠标移出后 peek 应收回')
log('[3] peek 移出收回 ✓')

// ===== 3) 右键场景菜单：菜单出现 + 场景组四项 + 点「会议」后菜单关闭 =====
await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(barBox.x + 60), y: Math.round(barBox.y + barBox.h / 2), button: 'right', clickCount: 1 })
await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(barBox.x + 60), y: Math.round(barBox.y + barBox.h / 2), button: 'right', clickCount: 1 })
await sleep(300)
const menuOk = await evaluate(`(() => { const els = [...document.querySelectorAll('div')].filter((el) => el.textContent?.includes('场景') && el.textContent?.includes('写码') && el.textContent?.includes('会议')); return els.length > 0 })()`)
assert(menuOk, '右键菜单应含场景组四项')
await evaluate(`(() => { const btns=[...document.querySelectorAll('button')].find((b)=>b.textContent?.includes('会议')); btns?.click(); return true })()`)
await sleep(250)
// 场景切换生效断言：重开菜单应看到「✓ 会议」勾选标记（状态真的切了，不是点了没反应）
await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(barBox.x + 60), y: Math.round(barBox.y + barBox.h / 2), button: 'right', clickCount: 1 })
await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(barBox.x + 60), y: Math.round(barBox.y + barBox.h / 2), button: 'right', clickCount: 1 })
await sleep(250)
const sceneChecked = await evaluate(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>x.textContent?.includes('会议')); return Boolean(b && b.textContent.includes('✓')) })()`)
assert(sceneChecked, '重开菜单「会议」应带 ✓（场景切换生效）')
await evaluate(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>x.textContent?.includes('写码')); b?.click(); return true })()`)
await sleep(200)
log('[4] 场景菜单切换「会议」并生效 ✓')

// ===== 5) 密度组：右键 → 密度三项 → 点「舒适」→ data-density 变 cozy =====
await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(barBox.x + 60), y: Math.round(barBox.y + barBox.h / 2), button: 'right', clickCount: 1 })
await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(barBox.x + 60), y: Math.round(barBox.y + barBox.h / 2), button: 'right', clickCount: 1 })
await sleep(250)
const densMenu = await evaluate(`(() => { const els = [...document.querySelectorAll('div')].filter((el) => el.textContent?.includes('密度') && el.textContent?.includes('舒适')); return els.length > 0 })()`)
assert(densMenu, '右键菜单应含密度组三档')
await evaluate(`(() => { const btns=[...document.querySelectorAll('button')].find((b)=>b.textContent?.includes('舒适')); btns?.click(); return true })()`)
await sleep(250)
const densApplied = await evaluate(`document.querySelector('[data-ambient-bar]')?.getAttribute('data-density') === 'cozy'`)
assert(densApplied, '点「舒适」后 data-density 应为 cozy')
// 菜单在选完「舒适」后已关闭——切回「紧凑」前重开右键菜单
await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(barBox.x + 60), y: Math.round(barBox.y + barBox.h / 2), button: 'right', clickCount: 1 })
await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(barBox.x + 60), y: Math.round(barBox.y + barBox.h / 2), button: 'right', clickCount: 1 })
await sleep(250)
await evaluate(`(() => { const btns=[...document.querySelectorAll('button')].find((b)=>b.textContent?.includes('紧凑')); btns?.click(); return true })()`)
await sleep(200)
const densBack = await evaluate(`document.querySelector('[data-ambient-bar]')?.getAttribute('data-density') !== 'cozy'`)
assert(densBack, '点「紧凑」应切回')
log('[5] 密度皮肤三档切换 ✓')

// ===== 6) expanded 面板：右键 → 速记同路验证「+」钮存在；面板经 peek 快捷钮打开（数据非空时） =====
const plusBtn = await evaluate(`Boolean(document.querySelector('[data-ambient-bar] button[title="速记一条"]'))`)
assert(plusBtn, '「+」捕获钮应常驻（非插播/非极简）')
log('[6] 「+」捕获钮常驻 ✓')

function assert(cond, msg) { if (!cond) { log(`PROBE FAILED: ${msg}`); cdp.close(); cleanup(); process.exit(1) } }
log('PROBE PASSED')
cdp.close()
cleanup()
process.exit(0)
