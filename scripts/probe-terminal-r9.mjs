// 终端 R9 打磨与可达探针：隔离 Electron 实例 + 真终端，逐项验证——
//   1) 快捷键速查浮层：标题栏键盘按钮打开 → 分组与键位渲染 → Esc 关闭；? 键打开（焦点不在终端时）
//   2) 无障碍焦点环：全局 :focus-visible 样式表存在；键盘 Tab 聚焦按钮产生 outline
//   3) 搜索历史：两次搜索提交后重开搜索条聚焦 → 下拉展示历史 → 点击回填
//   4) 默认值：状态栏字号显示 12px（R9 调优 12.5 → 12）
// 门禁之外这不算硬门禁，供人工复核；Electron 桌面资源不可用时允许跳过。
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const profile = await mkdtemp(join(tmpdir(), 'aiisland-terminal-r9-'))
const shots = join(profile, 'shots')
mkdirSync(shots, { recursive: true })
const port = 9369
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
  await cdp.send('Page.enable')
  const evaluate = async (expression) => {
    const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw new Error(`${result.exceptionDetails.text} ${result.exceptionDetails.exception?.description || ''}`.trim())
    return result.result?.value
  }
  const shot = async (name) => {
    const data = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const file = join(shots, name)
    writeFileSync(file, Buffer.from(data.data, 'base64'))
    return file
  }
  const until = async (expr, label, timeout = 8000) => {
    for (let attempt = 0; attempt < timeout / 100; attempt += 1) {
      if (await evaluate(expr).catch(() => false)) return
      await sleep(100)
    }
    throw new Error(`等待超时：${label}`)
  }

  // 展开面板（Ctrl+`，与 probe-terminal-r1 同款三重试）→ 终端分区
  await until(`Boolean(document.querySelector('[role="tablist"]'))`, '面板就绪')
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (await evaluate(`document.querySelector('[role="tablist"]')?.closest('[data-solid]')?.style.transform.startsWith('translateY(0')`)) break
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'\`',ctrlKey:true,bubbles:true}));true`)
    for (let poll = 0; poll < 12; poll += 1) {
      await sleep(100)
      if (await evaluate(`document.querySelector('[role="tablist"]')?.closest('[data-solid]')?.style.transform.startsWith('translateY(0')`)) break
    }
  }
  assert.equal(await evaluate(`(() => { const tab=[...document.querySelectorAll('[role="tab"][data-main-tab]')].find((item)=>item.textContent?.trim().startsWith('终端'));tab?.click();return Boolean(tab) })()`), true, '应能切换到终端分区')
  await until(`Boolean(document.querySelector('[data-terminal-host] .xterm'))`, 'xterm 宿主就绪')
  await sleep(1000)

  // ===== 1) 快捷键速查浮层 =====
  assert.equal(await evaluate(`Boolean(document.querySelector('[title="快捷键速查（?）"]'))`), true, '标题栏应有速查按钮')
  await evaluate(`document.querySelector('[title="快捷键速查（?）"]')?.click();true`)
  await until(`Boolean(document.querySelector('[data-terminal-keymap]'))`, '速查浮层打开')
  const groupCount = await evaluate(`document.querySelectorAll('[data-terminal-keymap] [data-keymap-group]').length`)
  assert.ok(groupCount >= 4, `速查浮层应按功能分组渲染（实际 ${groupCount} 组）`)
  const keyRows = await evaluate(`document.querySelectorAll('[data-terminal-keymap] [data-keymap-group]').length > 0 && document.querySelector('[data-terminal-keymap]').textContent.includes('Ctrl+Shift+F')`)
  assert.ok(keyRows, '速查浮层应列出 Ctrl+Shift+F 等键位')
  await shot('r9-1-keymap-overlay.png')
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await sleep(250)
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-terminal-keymap]'))`), false, 'Esc 应关闭速查浮层')
  // ? 键打开（焦点在 body，不在终端/输入框）
  await evaluate(`document.activeElement?.blur?.();document.body.focus?.();true`)
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: '?', code: 'Slash', windowsVirtualKeyCode: 191, modifiers: 8 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: '?', code: 'Slash', windowsVirtualKeyCode: 191, modifiers: 8 })
  await sleep(250)
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-terminal-keymap]'))`), true, '? 键应打开速查浮层')
  await evaluate(`document.querySelector('[data-terminal-keymap]')?.click();true`)
  await sleep(200)
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-terminal-keymap]'))`), false, '点暗底应关闭速查浮层')
  process.stdout.write(`[1] 快捷键速查浮层 OK（${groupCount} 组，Esc/暗底/? 三路开关）\n`)

  // ===== 2) 无障碍焦点环 =====
  const hasRule = await evaluate(`(() => { for (const sheet of document.styleSheets) { try { for (const rule of sheet.cssRules) { if (rule.selectorText && rule.selectorText.includes(':focus-visible') && rule.selectorText.includes('data-terminal-workspace')) return true } } catch { /* 跨源跳过 */ } } return false })()`)
  assert.equal(hasRule, true, '全局样式表应有终端 :focus-visible 焦点环规则')
  await evaluate(`(() => { const btn=document.querySelector('[data-terminal-workspace] button'); btn?.focus({preventScroll:true}); return true })()`)
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
  await sleep(150)
  const outline = await evaluate(`(() => { const el=document.activeElement; if (!el) return ''; const st=getComputedStyle(el); return st.outlineStyle + '|' + st.outlineWidth })()`)
  assert.ok(outline.startsWith('solid') && !outline.startsWith('solid|0px'), `键盘聚焦后应有可见焦点环，实际 ${outline}`)
  await shot('r9-2-focus-ring.png')
  process.stdout.write(`[2] 无障碍焦点环 OK（:focus-visible 规则生效 ${outline}）\n`)

  // ===== 3) 搜索历史 =====
  await evaluate(`document.querySelector('[title="搜索终端输出（Ctrl+Shift+F）"]')?.click();true`)
  await sleep(250)
  const searchInput = `document.querySelector('input[aria-label="搜索当前终端缓冲区"]')`
  assert.equal(await evaluate(`Boolean(${searchInput})`), true, '搜索条应出现（aria-label 定位）')
  await evaluate(`${searchInput}?.focus({preventScroll:true});true`)
  await cdp.send('Input.insertText', { text: 'alpha-bravo' })
  await sleep(150)
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await sleep(350)
  // 清空后提交第二条（受控输入需经原生 setter 走 React onChange）
  await evaluate(`(function(){ const input=document.querySelector('input[aria-label="搜索当前终端缓冲区"]'); const setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set; setter.call(input, ''); input.dispatchEvent(new Event('input',{bubbles:true})); return true })()`)
  await sleep(250)
  await cdp.send('Input.insertText', { text: 'charlie-delta' })
  await sleep(150)
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await sleep(350)
  // 失焦再聚焦（focus 过渡）→ 下拉出现最近搜索
  await evaluate(`${searchInput}?.blur();true`)
  await sleep(150)
  await evaluate(`${searchInput}?.focus({preventScroll:true});true`)
  await sleep(250)
  const histItems = await evaluate(`[...document.querySelectorAll('[data-search-history-item]')].map((el)=>el.textContent.trim())`)
  assert.ok(histItems.includes('charlie-delta') && histItems.includes('alpha-bravo'), `搜索历史应展示两条提交，实际 ${JSON.stringify(histItems)}`)
  await evaluate(`(() => { const item=[...document.querySelectorAll('[data-search-history-item]')].find((el)=>el.textContent.trim()==='alpha-bravo'); item?.dispatchEvent(new MouseEvent('click',{bubbles:true})); return true })()`)
  await sleep(300)
  const filled = await evaluate(`${searchInput}?.value || ''`)
  assert.equal(filled, 'alpha-bravo', '点击历史项应回填输入框')
  await shot('r9-3-search-history.png')
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await sleep(200)
  process.stdout.write(`[3] 搜索历史 OK（2 条提交展示 + 点击回填）\n`)

  // ===== 4) 默认字号 12（状态栏渲染信息段）=====
  const renderSeg = await evaluate(`document.querySelector('[data-terminal-bar-group="render"]')?.textContent || ''`)
  assert.ok(/12px/.test(renderSeg), `状态栏渲染段应显示 12px（R9 默认字号调优），实际「${renderSeg}」`)
  process.stdout.write(`[4] 默认字号 12 OK\n`)

  const shotDir = shots
  process.stdout.write(`probe-terminal-r9 passed\n截图目录：${shotDir}\n`)
  await evaluate(`window.island.quitApp(); true`).catch(() => {})
  await sleep(500)
} finally {
  cdp?.close()
  if (child.pid) spawnSync('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
}
