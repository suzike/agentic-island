// 粘贴通道插桩探针（双写真因定位 + 修复回归）：隔离 Electron 实例 + 真 PTY 终端。
// 对每条写入通道计数：nativePaste（document 捕获的原生 paste 事件 = Chromium 默认动作通道，
// xterm 对它有内建处理器 handlePasteEvent）、contextmenu、xterm rightClickHandler 的 textarea.select()、
// mouseup（分按键）。ourPaste 走主进程 clipReadText（contextBridge 不可包装），以「屏幕末行标记出现次数」
// 作为写入次数的真值。逐场景复现矩阵手势并断言单通道语义。
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const profile = await mkdtemp(join(tmpdir(), 'aiisland-paste-debug-'))
const port = 9363
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms))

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

async function waitForTarget() {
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

const child = spawn(electron, [root, `--remote-debugging-port=${port}`], {
  cwd: root,
  env: { ...process.env, AIISLAND_SKIP_HOOKS: '1', AIISLAND_ALLOW_AUDIT_INSTANCE: '1', AIISLAND_AUDIT_USER_DATA: profile },
  stdio: 'ignore',
  windowsHide: true
})

let cdp
try {
  const target = await waitForTarget()
  cdp = new Cdp(target.webSocketDebuggerUrl)
  await cdp.open()
  await cdp.send('Runtime.enable')
  const evaluate = async (expression) => {
    const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text + ' ' + JSON.stringify(result.exceptionDetails))
    return result.result?.value
  }

  // 展开岛面板 → 终端分区
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (await evaluate(`Boolean(document.querySelector('[role="tablist"]'))`)) break
    await sleep(100)
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (await evaluate(`document.querySelector('[role="tablist"]')?.closest('[data-solid]')?.style.transform.startsWith('translateY(0')`)) break
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'\`',ctrlKey:true,bubbles:true}));true`)
    await sleep(400)
  }
  assert.equal(await evaluate(`(() => { const tab=[...document.querySelectorAll('[role="tab"][data-main-tab]')].find((item)=>item.textContent?.trim().startsWith('终端'));tab?.click();return Boolean(tab) })()`), true)
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (await evaluate(`Boolean(document.querySelector('[data-terminal-host] .xterm'))`)) break
    await sleep(100)
  }
  await sleep(1800) // 等 PowerShell 就绪

  // ── 插桩：通道计数器 ──
  await evaluate(`(() => {
    const probe = window.__pasteProbe = { ctx: 0, np: 0, npValues: [], tas: 0, mu: {}, cw: 0, log: [] }
    document.addEventListener('contextmenu', () => { probe.ctx += 1; probe.log.push('ctx') }, true)
    document.addEventListener('paste', (ev) => { probe.np += 1; const v = ev.clipboardData?.getData('text/plain') || ''; probe.npValues.push(v); probe.log.push('np') }, true)
    const origSelect = HTMLTextAreaElement.prototype.select
    HTMLTextAreaElement.prototype.select = function (...args) { if (this.classList.contains('xterm-helper-textarea')) { probe.tas += 1; probe.log.push('tas') } return origSelect.apply(this, args) }
    document.addEventListener('mouseup', (ev) => { const k = 'b' + ev.button; probe.mu[k] = (probe.mu[k] || 0) + 1 }, true)
    const origWrite = navigator.clipboard.writeText.bind(navigator.clipboard)
    navigator.clipboard.writeText = async (v, ...args) => { probe.cw += 1; probe.log.push('cw:' + String(v).slice(0, 24)); return origWrite(v, ...args) }
    return true
  })()`)

  await evaluate(`document.querySelector('.xterm-helper-textarea')?.focus({preventScroll:true});true`)

  const rows = () => evaluate(`(() => [...document.querySelectorAll('.xterm-rows > div')].map((r) => r.textContent).filter((t) => t !== null))()`)
  const cols = () => evaluate(`(() => { const m = document.querySelector('[data-terminal-frame]')?.textContent.match(/(\\d+)×(\\d+)/); return m ? Number(m[1]) : 0 })()`)
  const resetCounters = () => evaluate(`(() => { const p = window.__pasteProbe; p.ctx = 0; p.np = 0; p.npValues = []; p.tas = 0; p.mu = {}; p.cw = 0; p.log = []; return true })()`)
  const counters = () => evaluate(`(() => { const p = window.__pasteProbe; return { ctx: p.ctx, np: p.np, npValues: p.npValues, tas: p.tas, mu: p.mu, cw: p.cw, log: p.log } })()`)
  const keyTap = async (key, code, modifiers = 0, vk = 0) => {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, modifiers })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers })
  }
  const escLine = async () => { await keyTap('Escape', 'Escape', 0, 27); await sleep(150) } // PSReadLine 清空当前输入行
  const typeLine = async (text) => {
    await cdp.send('Input.insertText', { text })
    await sleep(40)
    await keyTap('Enter', 'Enter', 0, 13)
    await sleep(800)
  }
  const clearHost = async () => { await escLine(); await typeLine('Clear-Host') }
  // 定位某行里 token 的像素坐标（列宽 = 屏宽 / cols）
  const locate = async (token) => {
    const colsN = await cols()
    assert.ok(colsN > 0, '应能读到终端列数')
    const pos = await evaluate(`(() => {
      const token = ${JSON.stringify(token)}
      const colsN = ${colsN}
      const rows = [...document.querySelectorAll('.xterm-rows > div')]
      const list = rows.map((r) => ({ text: r.textContent || '', r })).filter((x) => x.text.includes(token))
      if (!list.length) return null
      const at = list[list.length - 1]
      const screen = document.querySelector('.xterm-screen').getBoundingClientRect()
      const row = at.r.getBoundingClientRect()
      if (row.top < screen.top - 4 || row.bottom > screen.bottom + 4) return null
      const cw = screen.width / colsN
      const col = at.text.indexOf(token)
      return { x0: screen.left + col * cw + 1, x1: screen.left + (col + token.length) * cw - 1, y: row.top + row.height / 2 }
    })()`)
    assert.ok(pos, `应能定位 ${token} 的像素坐标`)
    return pos
  }
  const promptPoint = () => evaluate(`(() => { const rows=[...document.querySelectorAll('.xterm-rows > div')]; const r=rows[rows.length-1].getBoundingClientRect(); return { x: r.left + 70, y: r.top + r.height / 2 } })()`)
  const dragSelect = async (token) => {
    const pos = await locate(token)
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x0, y: pos.y })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x0, y: pos.y, button: 'left', buttons: 1, clickCount: 1 })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x1, y: pos.y, buttons: 1 })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x1, y: pos.y, button: 'left' })
    await sleep(180)
  }
  const rightClick = async (at) => {
    const p = at || await promptPoint()
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'right', buttons: 2, clickCount: 1 })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'right' })
  }
  const clip = () => evaluate(`window.island.clipReadText()`)
  const lastLine = async () => { const rs = await rows(); for (let i = rs.length - 1; i >= 0; i -= 1) { if ((rs[i] || '').trim()) return rs[i] } return '' }
  const occurrences = (text, token) => text.split(token).length - 1

  // ===== 场景 1：选区自动复制 → 右键点在提示符（用户主流程）=====
  await typeLine(`Write-Output 'PX1alpha'`)
  await dragSelect('PX1alpha')
  assert.ok((await clip()).includes('PX1alpha'), '选区松开应自动复制')
  await resetCounters()
  await clearHost()
  await rightClick()
  await sleep(700)
  {
    const c = await counters()
    const line = await lastLine()
    console.log('场景1 选区→右键粘贴:', JSON.stringify(c), '末行 =', JSON.stringify(line))
    assert.equal(c.ctx, 1, '右键一次应只有一个 contextmenu')
    assert.equal(c.np, 0, '右键粘贴不得触发原生 paste 通道')
    assert.equal(occurrences(line, 'PX1alpha'), 1, `右键粘贴应只写入一次，末行=${line}`)
  }

  // ===== 场景 2：Ctrl+V 单通道（双写真因回归：原生 paste 通道必须被 preventDefault 掐灭）=====
  await clearHost()
  await resetCounters()
  await keyTap('v', 'KeyV', 2, 86)
  await sleep(700)
  {
    const c = await counters()
    const line = await lastLine()
    console.log('场景2 仅 Ctrl+V:', JSON.stringify(c), '末行 =', JSON.stringify(line))
    assert.equal(c.np, 0, `Ctrl+V 默认动作必须被 preventDefault（否则原生 paste 通道双写），实际 nativePaste=${c.np}`)
    assert.equal(occurrences(line, 'PX1alpha'), 1, `Ctrl+V 应只写入一次，末行=${line}`)
  }

  // ===== 场景 3：右键后接 Ctrl+V（混合手势各写一次）=====
  await clearHost()
  await resetCounters()
  await rightClick()
  await sleep(250)
  await keyTap('v', 'KeyV', 2, 86)
  await sleep(700)
  {
    const c = await counters()
    const line = await lastLine()
    console.log('场景3 右键+Ctrl+V:', JSON.stringify(c), '末行 =', JSON.stringify(line))
    assert.equal(c.ctx, 1, '一次右键')
    assert.equal(c.np, 0, '混合手势仍不得有原生 paste 通道')
    assert.equal(occurrences(line, 'PX1alpha'), 2, `右键一次 + Ctrl+V 一次应共两次写入，末行=${line}`)
  }

  // ===== 场景 4：Ctrl+Shift+V 单通道 =====
  await clearHost()
  await resetCounters()
  await keyTap('v', 'KeyV', 6, 86) // Ctrl+Shift
  await sleep(700)
  {
    const c = await counters()
    const line = await lastLine()
    console.log('场景4 Ctrl+Shift+V:', JSON.stringify(c), '末行 =', JSON.stringify(line))
    assert.equal(c.np, 0, 'Ctrl+Shift+V 不得有原生 paste 通道')
    assert.equal(occurrences(line, 'PX1alpha'), 1, `Ctrl+Shift+V 应只写入一次，末行=${line}`)
  }

  // ===== 场景 5：右键时有旧选区，剪贴板哨兵不得被右键 mouseup 覆盖 =====
  await escLine()
  await typeLine(`Write-Output 'PX2beta'`)
  await dragSelect('PX2beta') // 留下活跃选区
  await evaluate(`window.island.clipWriteText('SENTINEL5'); true`)
  await sleep(120)
  await resetCounters()
  await rightClick() // 右键粘贴：应粘 SENTINEL5，且剪贴板不被旧选区覆盖
  await sleep(700)
  {
    const c = await counters()
    const line = await lastLine()
    const nowClip = await clip()
    console.log('场景5 右键不覆盖剪贴板:', JSON.stringify(c), '末行 =', JSON.stringify(line), '剪贴板 =', JSON.stringify(nowClip))
    assert.equal(c.cw, 0, `右键松开不得重写剪贴板（cw=${c.cw}）`)
    assert.equal(nowClip, 'SENTINEL5', '右键粘贴不得改变剪贴板内容')
    assert.equal(occurrences(line, 'SENTINEL5'), 1, `右键应粘贴哨兵内容且只写一次，末行=${line}`)
  }

  // ===== 场景 6：有选区 Ctrl+C = 只复制不写入 PTY；无选区 Ctrl+C = SIGINT 透传 =====
  await clearHost()
  await typeLine(`Write-Output 'PX3gamma'`)
  await dragSelect('PX3gamma')
  await evaluate(`window.island.clipWriteText(''); true`)
  await sleep(100)
  await resetCounters()
  await keyTap('c', 'KeyC', 2, 67)
  await sleep(400)
  {
    const c = await counters()
    const nowClip = await clip()
    console.log('场景6 有选区 Ctrl+C:', JSON.stringify(c), '剪贴板 =', JSON.stringify(nowClip.slice(0, 30)))
    assert.equal(c.cw, 1, 'Ctrl+C 应复制一次')
    assert.ok(nowClip.includes('PX3gamma'), 'Ctrl+C 应把选区写入剪贴板')
    assert.equal(c.np, 0, '不得有原生通道')
  }
  await clearHost()
  await resetCounters()
  await keyTap('c', 'KeyC', 2, 67) // 无选区 → SIGINT
  await sleep(300)
  {
    const c = await counters()
    const text = (await rows()).join('\n')
    console.log('场景6b 无选区 Ctrl+C: 屏面含^C =', text.includes('^C'), JSON.stringify(c))
    assert.ok(text.includes('^C'), '无选区 Ctrl+C 应透传 SIGINT（PSReadLine 显示 ^C）')
    assert.equal(c.cw, 0, '无选区 Ctrl+C 不得写剪贴板')
  }

  // ===== 场景 7：连续快速右键 = 每次点击各粘贴一次（平台一致语义，非双写）=====
  await clearHost()
  await evaluate(`window.island.clipWriteText('SENTINEL7'); true`)
  await sleep(100)
  await resetCounters()
  await rightClick()
  await sleep(120)
  await rightClick()
  await sleep(700)
  {
    const c = await counters()
    const line = await lastLine()
    console.log('场景7 连续右键×2:', JSON.stringify(c), '末行 =', JSON.stringify(line))
    assert.equal(c.ctx, 2, '两次右键')
    assert.equal(occurrences(line, 'SENTINEL7'), 2, `两次右键应各写入一次（共两次），末行=${line}`)
  }

  // ===== 场景 8：右键在回滚区（旧输出上）——粘贴仍落在提示符光标处且只写一次 =====
  await clearHost()
  for (let i = 0; i < 6; i += 1) await typeLine(`Write-Output 'filler-${i}'`)
  const filler = await locate('filler-2')
  await resetCounters()
  await rightClick({ x: (filler.x0 + filler.x1) / 2, y: filler.y })
  await sleep(700)
  {
    const c = await counters()
    const last = await lastLine()
    console.log('场景8 回滚区右键:', JSON.stringify(c), '末行 =', JSON.stringify(last))
    assert.equal(c.ctx, 1, '回滚区右键一次')
    assert.equal(occurrences(last, 'SENTINEL7'), 1, '粘贴应落在提示符行且只写一次，末行=' + last)
  }

  console.log('\nPASTE_DEBUG_ALL_OK')
} catch (error) {
  console.error('PROBE_FAILED:', error.message)
  process.exitCode = 1
} finally {
  try { cdp?.close() } catch { /* */ }
  if (child.pid) spawnSync('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  await sleep(400)
  const { rm } = await import('node:fs/promises')
  await rm(profile, { recursive: true, force: true }).catch(() => {})
}
