// 终端 R2 块状输出（岛化）探针：隔离 Electron 实例 + 真 PTY 终端，逐项验证——
//   1) 分块边界渲染：xterm decoration 块边界 + 右上 exit pill（✓0 / ✗7 / 长块行数）
//   2) hover 动作条：悬停块浮出（转问答/存便签/复盘留档/重跑；失败块多 AI 诊断），收鼠标即隐
//   3) 转问答：块文本带「来自终端 …」前缀进问答输入框
//   4) 存便签 / 复盘留档 / 一键重跑（回显插桩断言）
//   5) 折叠/展开（>50 行）+ 折叠状态跨分区重挂载恢复（会话态）
//   6) Alt+↑/↓ 块导航（视口滚动定位）
//   7) 状态栏「分块 开/关」开关（关=回到纯输出流，状态栏高度不变）
//   8) 多会话隔离（每会话独立块状态）
//   9) 性能：≥1000 条命令（150 条真实命令走块全链路 + 850 条快速写入）后无报错、块动作仍可用
// 说明：xterm decoration 的 DOM 元素在锚行进入视口时才创建（锚行出视口 display:none），
// 所以「块已渲染」以 pill 元素出现为准，计数断言都在对应块可见的前提下做。
// 截图存临时目录（打印路径，不删除）。门禁之外这不算硬门禁，供人工复核。
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const profile = await mkdtemp(join(tmpdir(), 'aiisland-terminal-r2-'))
const shots = join(profile, 'shots')
mkdirSync(shots, { recursive: true })
const port = 9367
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms))

const OK_TOKEN = 'R2OK-9201'
const LONG_TOKEN_PREFIX = 'R2LONG-'
const RERUN_TOKEN = 'R2RERUN-7741'
const SESB_TOKEN = 'R2SESB-3312'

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
  env: {
    ...process.env,
    AIISLAND_SKIP_HOOKS: '1',
    AIISLAND_ALLOW_AUDIT_INSTANCE: '1',
    AIISLAND_AUDIT_USER_DATA: profile
  },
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
  const mouse = (type, x, y, extra = {}) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: extra.button || 'none', buttons: extra.buttons || 0, clickCount: extra.clickCount || 0, modifiers: extra.modifiers || 0 })
  // 整串 insertText（textarea 输入事件→xterm onData）+ Enter：consumeTerminalInput 照常聚合提交
  const typeLine = async (text) => {
    await cdp.send('Input.insertText', { text })
    await sleep(30)
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  }
  const wheel = async (deltaY, times = 1) => {
    for (let i = 0; i < times; i += 1) {
      const at = await evaluate(`(() => { const s=document.querySelector('.xterm-screen').getBoundingClientRect(); return { x: s.x + s.width/2, y: s.y + s.height/2 } })()`)
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY })
      await sleep(60)
    }
  }
  // 在 xterm 行里定位 token 的屏幕像素坐标（行必须在视口内，否则返回 null）
  const locate = (token) => evaluate(`(() => {
    const rows=[...document.querySelectorAll('.xterm-rows > div')]
    const hits=rows.map((r,i)=>({r,i})).filter((x)=>x.r.textContent && x.r.textContent.includes(${JSON.stringify(token)}))
    if(!hits.length) return null
    const screen=document.querySelector('.xterm-screen').getBoundingClientRect()
    const row=hits[0].r.getBoundingClientRect()
    if(row.top < screen.top - 4 || row.bottom > screen.bottom + 4) return null
    return { x: screen.left + screen.width/2, y: row.top + row.height/2, row: hits[0].i }
  })()`)
  const decoCount = () => evaluate(`document.querySelectorAll('.xterm-decoration-container .xterm-decoration').length`)
  const pillCount = () => evaluate(`document.querySelectorAll('[data-block-pill]').length`)
  const pillTexts = () => evaluate(`[...document.querySelectorAll('[data-block-pill]')].map((el)=>el.textContent)`)
  const barVisible = () => evaluate(`(() => { const el=document.querySelector('[data-block-actions]'); return el ? { acts: [...el.querySelectorAll('[data-block-act]')].map((b)=>b.dataset.blockAct) } : null })()`)
  const overlayCount = () => evaluate(`document.querySelectorAll('[data-block-overlay]').length`)
  const clickAct = async (act) => {
    const box = await evaluate(`(() => { const b=document.querySelector('[data-block-act="${act}"]'); if(!b) return null; const r=b.getBoundingClientRect(); return { x: r.x + r.width/2, y: r.y + r.height/2 } })()`)
    assert.ok(box, `动作按钮 ${act} 应存在`)
    await mouse('mouseMoved', box.x, box.y)
    await sleep(80)
    await mouse('mousePressed', box.x, box.y, { button: 'left', buttons: 1, clickCount: 1 })
    await mouse('mouseReleased', box.x, box.y, { button: 'left' })
    await sleep(300)
  }
  // 面板空闲自动收起（translateY(-101%) + island-paused）会让终端屏幕 rect 变负、CDP 鼠标落进窗口外——
  // 鼠标交互前确保面板展开、并把 window 与终端所有可滚动祖先归零
  const ensurePanelOpen = async () => {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (await evaluate(`document.querySelector('[role="tablist"]')?.closest('[data-solid]')?.style.transform.startsWith('translateY(0')`)) break
      await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'\`',ctrlKey:true,bubbles:true}));true`)
      await sleep(600)
    }
  }
  const resetScroll = async () => {
    await ensurePanelOpen()
    await evaluate(`(() => {
      window.scrollTo(0, 0)
      let p = document.querySelector('[data-terminal-frame]')?.parentElement
      while (p) { if (p.scrollTop > 0) p.scrollTop = 0; p = p.parentElement }
      return true
    })()`)
    await sleep(120)
  }
  const hoverBlockRow = async (token) => {
    await resetScroll()
    const pos = await locate(token)
    assert.ok(pos, `应能定位可见块行 ${token}`)
    await mouse('mouseMoved', pos.x, pos.y)
    await sleep(250) // mousemove→rAF sync
    if (!(await barVisible())) {
      // Chromium 偶发吞掉单次 mouseMoved：补发一次同级移动事件再等一拍
      await mouse('mouseMoved', pos.x, pos.y + 3, { buttons: 0 })
      await sleep(250)
    }
    return pos
  }
  const hoverAway = async () => {
    const frame = await evaluate(`(() => { const f=document.querySelector('[data-terminal-frame]').getBoundingClientRect(); return { x: f.x + f.width/2, y: f.y + 16 } })()`)
    await mouse('mouseMoved', frame.x, frame.y) // 工具条区域=离开宿主→收动作条
    await sleep(250)
  }
  const mainTabByText = (prefix) => evaluate(`(() => { const tab=[...document.querySelectorAll('[role="tab"][data-main-tab]')].find((item)=>item.textContent?.trim().startsWith(${JSON.stringify(prefix)})); tab?.click(); return Boolean(tab) })()`)
  const occToken = (token) => evaluate(`document.querySelector('.xterm-rows').textContent.split(${JSON.stringify(token)}).length - 1`)
  const backToTerm = async () => {
    await mainTabByText('终端')
    await until(`Boolean(document.querySelector('[data-terminal-host] .xterm'))`, '回到终端分区')
    await sleep(500)
    await evaluate(`document.querySelector('.xterm-helper-textarea')?.focus({preventScroll:true});true`)
  }
  const scrollBottom = async () => {
    await evaluate(`document.querySelector('[title="滚动到底部"]')?.click();true`)
    await sleep(300)
  }
  // 向上滚直到长块 pill 元素物化（xterm 只在锚行进入视口时创建 decoration 元素）
  const wheelUntilPill = async (maxTimes = 50) => {
    for (let i = 0; i < maxTimes; i += 1) {
      if (await evaluate(`[...document.querySelectorAll('[data-block-pill]')].some((el)=>/✓ 0 · \\d+行/.test(el.textContent))`)) return i
      await wheel(-360)
    }
    return -1
  }

  await evaluate(`window.__r2errors=[];window.addEventListener('error',(e)=>window.__r2errors.push(e.message));window.addEventListener('unhandledrejection',(e)=>window.__r2errors.push(String(e.reason)));true`)
  await sleep(800)
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (await evaluate(`Boolean(document.querySelector('[role="tablist"]'))`)) break
    await sleep(100)
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (await evaluate(`document.querySelector('[role="tablist"]')?.closest('[data-solid]')?.style.transform.startsWith('translateY(0')`)) break
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'\`',ctrlKey:true,bubbles:true}));true`)
    for (let poll = 0; poll < 12; poll += 1) {
      await sleep(100)
      if (await evaluate(`document.querySelector('[role="tablist"]')?.closest('[data-solid]')?.style.transform.startsWith('translateY(0')`)) break
    }
  }
  assert.equal(await mainTabByText('终端'), true, '应能切换到终端分区')
  await until(`Boolean(document.querySelector('[data-terminal-host] .xterm'))`, 'xterm 宿主就绪')
  await sleep(1200)

  // 聚焦终端
  const center = await evaluate(`(() => { const s=document.querySelector('.xterm-screen').getBoundingClientRect();return { x: s.x + s.width/2, y: s.y + Math.min(60, s.height/2) } })()`)
  await mouse('mouseMoved', center.x, center.y)
  await mouse('mousePressed', center.x, center.y, { button: 'left', buttons: 1, clickCount: 1 })
  await mouse('mouseReleased', center.x, center.y, { button: 'left' })
  await evaluate(`document.querySelector('.xterm-helper-textarea')?.focus({preventScroll:true});true`)
  await sleep(200)

  // ===== 1) 分块边界渲染：两条命令 → 两块（成功 / 失败），pill 随 exit 码变色 =====
  await typeLine(`Write-Output '${OK_TOKEN}'`)
  await sleep(600)
  await typeLine('cmd /c exit 7')
  await sleep(800)
  const decos = await decoCount()
  assert.ok(decos >= 2, `块边界 decoration 应 ≥ 2，实际 ${decos}`)
  const pills = await pillTexts()
  assert.ok(pills.some((t) => t === '✓ 0'), `成功块 pill 应为 ✓ 0，实际 ${JSON.stringify(pills)}`)
  assert.ok(pills.some((t) => t === '✗ 7'), `失败块 pill 应为 ✗ 7，实际 ${JSON.stringify(pills)}`)
  await shot('r2-1-blocks.png')
  process.stdout.write(`[1] 分块边界渲染 OK（decoration ${decos}，pill ${JSON.stringify(pills)}）\n`)

  // ===== 2) hover 动作条：悬停成功块 → 四按钮（无 AI 诊断）；移开 → 隐藏；失败块有 AI 诊断 =====
  await hoverBlockRow(OK_TOKEN)
  let bar = await barVisible()
  assert.ok(bar, '悬停块行后应浮出动作条')
  assert.ok(bar.acts.includes('ask') && bar.acts.includes('note') && bar.acts.includes('review') && bar.acts.includes('rerun'), `动作条应有 转问答/存便签/复盘留档/重跑，实际 ${JSON.stringify(bar.acts)}`)
  assert.ok(!bar.acts.includes('ai'), '成功块动作条不应有 AI 诊断')
  await hoverAway()
  assert.equal(await barVisible(), null, '鼠标移开后动作条应收起')
  await hoverBlockRow('cmd /c exit 7')
  bar = await barVisible()
  assert.ok(bar?.acts.includes('ai'), `失败块动作条应有 AI 诊断，实际 ${JSON.stringify(bar?.acts)}`)
  await shot('r2-2-actions.png')
  await hoverAway()
  process.stdout.write(`[2] hover 动作条 OK（${bar.acts.join('/')}，移开即隐）\n`)

  // ===== 3) 转问答：块文本带「来自终端」前缀进问答输入框 =====
  await hoverBlockRow(OK_TOKEN)
  await clickAct('ask')
  await until(`[...document.querySelectorAll('[role="tab"][data-main-tab]')].some((t)=>t.getAttribute('aria-selected')==='true' && t.textContent?.trim().startsWith('问答'))`, '应切到问答分区')
  await until(`(() => { const ta=[...document.querySelectorAll('textarea')].find((el)=>(el.placeholder||'').includes('随时问')); return ta && ta.value.includes('来自终端') && ta.value.includes('${OK_TOKEN}') })()`, '问答输入框应带终端块上下文')
  const askDraft = await evaluate(`(() => { const ta=[...document.querySelectorAll('textarea')].find((el)=>(el.placeholder||'').includes('随时问')); return ta ? ta.value.slice(0, 80) : '' })()`)
  assert.ok(askDraft.includes('来自终端'), `前缀应含「来自终端」，实际 ${JSON.stringify(askDraft)}`)
  await shot('r2-3-ask.png')
  await backToTerm()
  process.stdout.write(`[3] 转问答 OK（输入框=${JSON.stringify(askDraft.slice(0, 40))}…）\n`)

  // ===== 4) 存便签 + 复盘留档 + 一键重跑 =====
  await hoverBlockRow(OK_TOKEN)
  await clickAct('note')
  assert.equal(await mainTabByText('灵感便签'), true, '应能切到灵感便签分区')
  await until(`document.body.textContent.includes('${OK_TOKEN}')`, '便签应包含块文本')
  await backToTerm()
  await hoverBlockRow(OK_TOKEN)
  await clickAct('review')
  assert.equal(await mainTabByText('复盘'), true, '应能切到复盘分区')
  await until(`document.body.textContent.includes('[终端]')`, '复盘活动流水应出现终端条目')
  await backToTerm()
  await typeLine(`Write-Output '${RERUN_TOKEN}'`)
  await sleep(700)
  const rerunBefore = await occToken(RERUN_TOKEN)
  assert.ok(rerunBefore >= 2, `重跑前应已有回显（命令行+输出 ≥2），实际 ${rerunBefore}`)
  await hoverBlockRow(RERUN_TOKEN)
  await clickAct('rerun')
  await until(`document.querySelector('.xterm-rows').textContent.split('${RERUN_TOKEN}').length - 1 >= ${rerunBefore + 2}`, '重跑后应再次回显（命令行+输出）')
  process.stdout.write(`[4] 存便签/复盘留档/重跑 OK（重跑后回显 ${await occToken(RERUN_TOKEN)} 次 / 前值 ${rerunBefore}）\n`)

  // ===== 5) 长块折叠/展开 + 跨分区重挂载恢复 =====
  await typeLine(`1..80 | ForEach-Object { "${LONG_TOKEN_PREFIX}$($_)" }`)
  await sleep(1400)
  assert.equal(await overlayCount(), 0, '未折叠前不应有覆盖层')
  const wheelHits = await wheelUntilPill()  // 匹配 ✓ 0 · N行（行数随折行游标修正为 81-83）
  assert.ok(wheelHits >= 0, `向上滚动后长块 pill（· 80行）应物化，滚动 ${wheelHits} 次`)
  await evaluate(`[...document.querySelectorAll('[data-block-pill]')].find((el)=>/✓ 0 · \\d+行/.test(el.textContent))?.click();true`)
  await sleep(400)
  assert.ok(await overlayCount() >= 1, `折叠后应出现一行摘要覆盖层，实际 ${await overlayCount()}`)
  const overlayText = await evaluate(`document.querySelector('[data-block-overlay]')?.textContent || ''`)
  assert.ok(overlayText.includes('✓'), `覆盖层摘要应含 exit 信息，实际 ${JSON.stringify(overlayText.slice(0, 60))}`)
  await shot('r2-5-collapse.png')
  // 跨分区重挂载（模块级会话态）后折叠状态仍在
  await mainTabByText('问答')
  await sleep(400)
  await mainTabByText('终端')
  await until(`Boolean(document.querySelector('[data-terminal-host] .xterm'))`, '回到终端分区')
  await sleep(900) // 等待 400ms 节拍重算覆盖层
  assert.ok(await overlayCount() >= 1, `重挂载后折叠状态应恢复，实际 ${await overlayCount()}`)
  await evaluate(`document.querySelector('[data-block-overlay]')?.click();true`)
  await sleep(300)
  assert.equal(await overlayCount(), 0, '点击覆盖层应展开（覆盖层消失）')
  await scrollBottom()
  process.stdout.write(`[5] 折叠/展开 + 重挂载恢复 OK\n`)

  // ===== 6) Alt+↑/↓ 块导航 =====
  // 注：此版 xterm 用 VS Code 式自定义滚动条，viewport.scrollTop 恒为 0——以「顶行内容变化」断言跳块
  const altArrow = async (key, code, vk) => {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, modifiers: 1 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers: 1 })
    await sleep(400)
  }
  await evaluate(`document.querySelector('.xterm-helper-textarea')?.focus({preventScroll:true});true`)
  await sleep(150)
  const topVisibleRow = () => evaluate(`document.querySelector('.xterm-rows > div')?.textContent?.trim() || ''`)
  const row0 = await topVisibleRow()
  await altArrow('ArrowUp', 'ArrowUp', 38)
  const row1 = await topVisibleRow()
  assert.ok(row0 !== row1, `Alt+↑ 应向上跳块（顶行内容应变化，前=${JSON.stringify(row0.slice(0, 24))} 后=${JSON.stringify(row1.slice(0, 24))}）`)
  assert.ok(row1.includes('>'), `跳块后顶行应是块首提示行，实际 ${JSON.stringify(row1.slice(0, 40))}`)
  await altArrow('ArrowUp', 'ArrowUp', 38)
  const row2 = await topVisibleRow()
  assert.ok(row2 !== row1, `Alt+↑ 第二跳应到更早的块（${JSON.stringify(row1.slice(0, 20))} → ${JSON.stringify(row2.slice(0, 20))}）`)
  await altArrow('ArrowDown', 'ArrowDown', 40)
  const row3 = await topVisibleRow()
  assert.equal(row3, row1, `Alt+↓ 应回到上一跳的块（${JSON.stringify(row3.slice(0, 24))} === ${JSON.stringify(row1.slice(0, 24))}）`)
  await shot('r2-6-nav.png')
  process.stdout.write(`[6] Alt+↑/↓ 块导航 OK（顶行 ${JSON.stringify(row0.slice(0, 12))} → ↑ ${JSON.stringify(row1.slice(0, 12))} → ↑ ${JSON.stringify(row2.slice(0, 12))} → ↓ 回到 ${JSON.stringify(row3.slice(0, 12))}）\n`)

  // ===== 7) 分块开关：关=纯输出流（decoration 全清），开=恢复；状态栏高度不变 =====
  assert.equal(await evaluate(`document.querySelector('[data-terminal-blocks]')?.textContent?.trim()`), '分块 开', '状态栏应显示分块开关（默认开）')
  const statusBar = () => evaluate(`document.querySelector('[data-terminal-frame]')?.lastElementChild?.offsetHeight || 0`)
  const decosBeforeToggle = await decoCount()
  const statusH0 = await statusBar()
  await evaluate(`document.querySelector('[data-terminal-blocks]')?.dispatchEvent(new MouseEvent('click',{bubbles:true}));true`)
  await sleep(300)
  assert.equal(await evaluate(`document.querySelector('[data-terminal-blocks]')?.textContent?.trim()`), '分块 关', '点击后应切换为关')
  assert.equal(await decoCount(), 0, '关闭分块后块 decoration 应全部清除')
  assert.equal(await pillCount(), 0, '关闭分块后 pill 应全部清除')
  const statusH1 = await statusBar()
  assert.equal(statusH1, statusH0, `状态栏高度必须恒定（${statusH0} → ${statusH1}）`)
  await evaluate(`document.querySelector('[data-terminal-blocks]')?.dispatchEvent(new MouseEvent('click',{bubbles:true}));true`)
  await sleep(500)
  // 重新开启后：视口内可见块首的 decoration 立即物化（出视口的块等滚回视口时再创建，xterm 行为）
  assert.ok((await decoCount()) >= 1, `重新开启后应恢复可见块的 decoration（${await decoCount()} / 关前 ${decosBeforeToggle}，物化数随视口）`)
  assert.equal(await pillCount(), await decoCount(), 'pill 与 decoration 元素应一一对应')
  process.stdout.write(`[7] 分块开关 OK（状态栏高度恒定 ${statusH0}px，恢复 ${await decoCount()} 块/关前 ${decosBeforeToggle}）\n`)

  // ===== 8) 多会话隔离 =====
  const pillsA = await pillCount()
  await evaluate(`document.querySelector('[title^="新建终端标签"]')?.click();true`)
  await sleep(1500)
  await evaluate(`document.querySelector('.xterm-helper-textarea')?.focus({preventScroll:true});true`)
  await sleep(300)
  await typeLine(`Write-Output '${SESB_TOKEN}'`)
  await sleep(1500)
  const pillB = await pillCount()
  assert.equal(pillB, 1, `会话 B 应只有自己的 1 个块，实际 ${pillB}`)
  await evaluate(`(() => { const tabs=[...document.querySelectorAll('[role="tab"][data-terminal-session-id]')]; tabs[0]?.click(); return true })()`)
  await sleep(700)
  const pillsA2 = await pillCount()
  assert.equal(pillsA2, pillsA, `切回会话 A 块状态应原样保留（${pillsA} → ${pillsA2}）`)
  process.stdout.write(`[8] 多会话隔离 OK（A=${pillsA2} 块 / B=1 块）\n`)

  // ===== 9) 性能：≥1000 条命令后无报错、decoration ≤ 500、块导航/动作条仍可用 =====
  await evaluate(`document.querySelector('.xterm-helper-textarea')?.focus({preventScroll:true});true`)
  for (let i = 0; i < 150; i += 1) {
    await typeLine(`echo p${i}`)
    if (i % 25 === 24) await sleep(120)
  }
  const sessionId = await evaluate(`document.querySelector('[data-terminal-host]')?.getAttribute('data-terminal-session-id')`)
  assert.ok(sessionId, '应能取到当前会话 id')
  for (let chunk = 0; chunk < 17; chunk += 1) {
    const expr = `(() => { for (let i = ${chunk * 50}; i < ${Math.min((chunk + 1) * 50, 850)}; i++) { window.island.ptyInput(${JSON.stringify(sessionId)}, 'echo r' + i + '\\r') } return true })()`
    await evaluate(expr)
    await sleep(220)
  }
  await sleep(2500) // 等 PowerShell 消化写入
  const errors = await evaluate('window.__r2errors || []')
  assert.deepEqual(errors, [], '1000+ 命令后不得出现 renderer 未处理异常')
  const decosAfter = await decoCount()
  assert.ok(decosAfter <= 500, `decoration 数量必须 ≤ 500 上限，实际 ${decosAfter}`)
  // 块导航在千条命令后仍可用：Alt+↑ 一次跳到最近的真实块（echo p149）
  await scrollBottom()
  await evaluate(`document.querySelector('.xterm-helper-textarea')?.focus({preventScroll:true});true`)
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38, modifiers: 1 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowUp', code: 'ArrowUp', modifiers: 1 })
  await sleep(400)
  assert.ok(await locate('echo p149'), 'Alt+↑ 后应定位到 echo p149 的块首（块仍在跟踪）')
  await hoverBlockRow('echo p149')
  const barAfter = await barVisible()
  assert.ok(barAfter?.acts.includes('ask'), '性能段后 hover 动作条应仍可用')
  await hoverAway()
  await shot('r2-9-perf.png')
  process.stdout.write(`[9] 性能 OK（150 真实命令全链路 + 850 快速写入，decoration ${decosAfter}/500，无报错，导航/动作条可用）\n`)

  const finalErrors = await evaluate('window.__r2errors || []')
  assert.deepEqual(finalErrors, [], '全程不得出现 renderer 未处理异常')
  process.stdout.write(`probe-terminal-r2 passed\n截图目录：${shots}\n`)
  await evaluate(`window.island.quitApp(); true`).catch(() => {})
  await sleep(500)
} finally {
  cdp?.close()
  if (child.pid) spawnSync('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
}
