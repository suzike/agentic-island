// 探针（回归留存）：全屏模式下主分区滚动容器（.ai-scroll）底部越出量测量。
// 背景：全屏 maxHeight 曾是固定 calc(100vh - 130px)，而「需要你」决策队列条可见时（demo 快照
// 自带 2 张 ask 卡）顶栏多出约几十 px，滚动容器底被屏幕下边缘裁掉。
// 用法：node scripts/probe-fullscreen-terminal.mjs [--outdir DIR] [--label NAME]
// 流程：隔离护栏三件套 + AIISLAND_DEMO_SUPER=1 启动 → 终端分区 → 点「全屏」→ 量两态：
//   A 队列可见（demo ask 卡天然点亮队列条）；B 队列隐藏（注入 CSS 模拟 decisionQueue.length===0）。
// 每态量：innerHeight / 队列条矩形 / .ai-scroll 矩形与 computed maxHeight / 终端 frame 与
//   xterm-screen 底边，越出量 = aiScroll.bottom - innerHeight（门禁 ≤2px），并存截图。
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const argOf = (name, fallback) => {
  const at = process.argv.indexOf(name)
  return at > 0 ? process.argv[at + 1] : fallback
}
const outdir = resolve(root, argOf('--outdir', join('screenshots', 'probe-fullscreen')))
const label = argOf('--label', 'probe')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const profile = await mkdtemp(join(tmpdir(), 'aiisland-fullscreen-probe-'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

class Cdp {
  constructor(url) { this.seq = 0; this.pending = new Map(); this.ws = new WebSocket(url) }
  async open() {
    await new Promise((resolveOpen, reject) => {
      this.ws.addEventListener('open', resolveOpen, { once: true })
      this.ws.addEventListener('error', reject, { once: true })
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

async function waitForTarget(port) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json())
      const target = targets.find((item) => item.type === 'page' && item.title === 'Agentic-Island')
      if (target) return target
    } catch { /* renderer is still starting */ }
    await sleep(250)
  }
  throw new Error('等待 Electron renderer 超时')
}

const child = spawn(electron, [root, '--remote-debugging-port=0', `--user-data-dir=${profile}`], {
  cwd: root,
  env: { ...process.env, AIISLAND_SKIP_HOOKS: '1', AIISLAND_ALLOW_AUDIT_INSTANCE: '1', AIISLAND_AUDIT_USER_DATA: profile, AIISLAND_DEMO_SUPER: '1' },
  stdio: 'ignore',
  windowsHide: true
})

let cdp
try {
  let port = null
  for (let i = 0; i < 80 && !port; i++) {
    await sleep(250)
    try { port = Number((await (await import('node:fs/promises')).readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]) } catch { /* not ready */ }
  }
  assert.ok(port, 'DevTools 端口未就绪')
  const target = await waitForTarget(port)
  cdp = new Cdp(target.webSocketDebuggerUrl)
  await cdp.open()
  await cdp.send('Runtime.enable')
  await cdp.send('Page.enable')
  const evaluate = async (expression) => {
    const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text)
    return result.result?.value
  }
  const shot = async (name) => {
    const data = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false })
    await mkdir(outdir, { recursive: true })
    const file = join(outdir, `${label}-${name}.png`)
    await writeFile(file, Buffer.from(data.data, 'base64'))
    return file
  }

  // 等渲染层就绪
  for (let i = 0; i < 60; i++) {
    if (await evaluate(`Boolean(window.island) && document.querySelectorAll('[role="tab"][data-main-tab]').length >= 12`).catch(() => false)) break
    await sleep(300)
  }
  // 展开面板（Ctrl+`）
  const panelVisible = `(() => { const b = document.querySelector('#main-tab-panel')?.closest('.ai-scroll'); const r = b?.getBoundingClientRect(); return !!r && r.top >= 0 && r.height > 80 })()`
  for (let i = 0; i < 20; i++) {
    if (await evaluate(panelVisible).catch(() => false)) break
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '\\u0060', ctrlKey: true, bubbles: true })); true`)
    await sleep(700)
  }
  assert.ok(await evaluate(panelVisible).catch(() => false), '面板未展开')

  // 切到终端分区，等真实 PTY 会话与 xterm 画布
  assert.equal(await evaluate(`(() => { const tab = document.querySelector('[role="tab"][data-main-tab="term"]'); tab?.click(); return Boolean(tab) })()`), true, '终端分区存在')
  for (let i = 0; i < 40; i++) {
    if (await evaluate(`Boolean(document.querySelector('[data-terminal-host] .xterm-screen'))`).catch(() => false)) break
    await sleep(250)
  }
  assert.ok(await evaluate(`Boolean(document.querySelector('[data-terminal-host] .xterm-screen'))`), '终端未创建 xterm 画布')
  // 打几行真实内容（同 audit-terminal-ui 链路），保证「最后一条内容线」可核对
  const termPoint = await evaluate(`(() => { const r = document.querySelector('[data-terminal-host]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + Math.min(80, r.height / 2) } })()`)
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
    await cdp.send('Input.dispatchMouseEvent', { type, x: termPoint.x, y: termPoint.y, button: 'left', clickCount: 1 })
  }
  await evaluate(`document.querySelector('.xterm-helper-textarea')?.focus({ preventScroll: true }); true`)
  await cdp.send('Input.insertText', { text: "Write-Output 'probe-fullscreen-terminal'" })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await sleep(900)

  // 全屏：点头部按钮（App.tsx setFullscreen → island.setFullMode → display.bounds）
  assert.equal(await evaluate(`(() => { const btn = document.querySelector('[title="全屏（铺满当前显示器）"]'); btn?.click(); return Boolean(btn) })()`), true, '全屏按钮存在')
  const beforeHeight = await evaluate('window.innerHeight')
  for (let i = 0; i < 30; i++) {
    await sleep(300)
    const now = await evaluate('window.innerHeight')
    if (now !== beforeHeight && now === await evaluate('window.innerHeight')) break
  }
  assert.ok(await evaluate(`Boolean(document.querySelector('[title="退出全屏"]'))`), '全屏模式未生效')

  // 队列条定位/隐藏工具：demo 快照自带 2 张 ask 卡 → 队列条出现；隐藏 = 模拟「队列不可见」
  const hideQueue = `(() => {
    const bar = [...document.querySelectorAll('[data-solid]')].find((el) => (el.textContent || '').trim().startsWith('需要你'))
    if (!bar) return false
    bar.dataset.probeHide = '1'
    let style = document.getElementById('probe-hide-queue')
    if (!style) { style = document.createElement('style'); style.id = 'probe-hide-queue'; document.head.appendChild(style) }
    style.textContent = '[data-probe-hide="1"]{display:none !important}'
    return true
  })()`

  const measure = async (queueVisible) => {
    if (!queueVisible) assert.equal(await evaluate(hideQueue), true, '队列条未找到（demo ask 卡未点亮队列？）')
    await sleep(250)
    return evaluate(`(() => {
      const sc = document.querySelector('#main-tab-panel')?.closest('.ai-scroll')
      const frame = document.querySelector('[data-terminal-frame]')
      const screen = document.querySelector('[data-terminal-host] .xterm-screen')
      const rect = (el) => { const r = el?.getBoundingClientRect(); return r ? { top: +r.top.toFixed(1), bottom: +r.bottom.toFixed(1), height: +r.height.toFixed(1) } : null }
      const bar = [...document.querySelectorAll('[data-solid]')].find((el) => (el.textContent || '').trim().startsWith('需要你'))
      return {
        innerHeight: window.innerHeight,
        innerWidth: window.innerWidth,
        queueVisible: bar ? getComputedStyle(bar).display !== 'none' : false,
        queue: rect(bar),
        aiScroll: rect(sc),
        aiScrollMaxHeight: sc ? getComputedStyle(sc).maxHeight : null,
        aiScrollScrollHeight: sc?.scrollHeight ?? null,
        terminalFrame: rect(frame),
        xtermScreen: rect(screen)
      }
    })()`)
  }

  const a = await measure(true)
  const shotA = await shot('fullscreen-queue-visible')
  const queueBarFound = !!a.queue && a.queueVisible === true
  const b = await measure(false)
  const shotB = await shot('fullscreen-queue-hidden')
  const bHidden = (await evaluate(`document.getElementById('probe-hide-queue')?.textContent.includes('data-probe-hide')`)) === true
  // 「最后一条内容线不被屏幕边缘裁切」：滚动容器滚到底后，xterm 画布底边必须完整进入视口
  //（队列可见时内容比容器高属正常滚动；被屏幕边缘硬裁 = 不可达才是 bug）。
  const reachBottom = `(() => { const sc = document.querySelector('#main-tab-panel')?.closest('.ai-scroll'); if (!sc) return null; sc.scrollTop = sc.scrollHeight; return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => { const s = document.querySelector('[data-terminal-host] .xterm-screen'); r(s ? +(s.getBoundingClientRect().bottom - window.innerHeight).toFixed(1) : null) }))) })()`
  const reachA = await evaluate(reachBottom)
  const reachB = await evaluate(reachBottom)

  const verdict = (m, reach) => {
    const overflow = +(m.aiScroll.bottom - m.innerHeight).toFixed(1)
    return {
      overflow,
      gapToEdge: +(m.innerHeight - m.aiScroll.bottom).toFixed(1),
      frameOverflow: m.terminalFrame ? +(m.terminalFrame.bottom - m.innerHeight).toFixed(1) : null,
      screenBottomInside: m.xtermScreen ? m.xtermScreen.bottom <= m.innerHeight + 2 : null,
      scrolledToBottomScreenOverflow: reach,
      lastLineReachable: reach !== null && reach <= 2
    }
  }
  const report = {
    label,
    fullscreen: true,
    // 注：state B 用 CSS 隐藏队列条模拟「队列不可见」；demo/审计实例的 decisionQueue 恒非空，
    // 公式的空队列分支（偏移 140）在隔离实例里只能由构造保证，此处验证的是「条不可见时底部不裁」。
    queueVisibleShot: shotA,
    queueHiddenShot: shotB,
    queueVisible: { ...a, ...verdict(a, reachA) },
    queueHidden: { ...b, ...verdict(b, reachB) },
    checks: {
      queueVisibleOverflowOk: verdict(a, reachA).overflow <= 2,
      queueHiddenOverflowOk: verdict(b, reachB).overflow <= 2,
      queueVisibleGapOk: verdict(a, reachA).gapToEdge >= 8,
      queueVisibleLastLineReachable: verdict(a, reachA).lastLineReachable,
      queueHiddenLastLineReachable: verdict(b, reachB).lastLineReachable,
      queueBarFound,
      hideStyleApplied: bHidden
    }
  }
  report.pass = Object.values(report.checks).every(Boolean)
  console.log(JSON.stringify(report, null, 2))
  const summary = join(outdir, `${label}-metrics.json`)
  await mkdir(outdir, { recursive: true })
  await writeFile(summary, JSON.stringify(report, null, 2))
  process.exitCode = report.pass ? 0 : 1
} finally {
  cdp?.close()
  if (child.pid) spawnSync('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try { await rm(profile, { recursive: true, force: true }); break } catch { await sleep(150) }
  }
}
