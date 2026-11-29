// 终端 R4 效率与全岛联动探针：隔离 Electron 实例 + 真 PTY 终端，逐项验证——
//   1) 存为提示词：块动作条「存提示词」→ 命令+标签入 prompt-library-store（kind='command'）→ PromptsTab 可见
//   2) 提示词库直发：工具面板「提示词库」视图点选 → 发送到当前会话 PTY（预置命令条目回显验证）
//   3) 变量填槽：含 {{var}} 的命令条目 → 轻量填槽输入 → fillTemplate 后发送（输出含填充值）
//   4) 多会话广播：工具条广播开关 → 主会话输入回显到其他会话 PTY，逐会话角标
//   5) 冻结输出：状态栏冻结开关 → 渲染暂停（token 不上屏）→ 解冻一次性显示
//   6) 拖拽路径粘贴：合成拖拽 2 文件（含 .ps1）→ PowerShell 安全引号粘贴 + 脚本「回车执行」提示，不执行
//   7) TODO 检测：块输出 TODO 行 → 紫色行旗标（R3 错误旗标同机制）
//   8) 转待办：块动作「转待办」→ 待办分区出现该行
//   9) 快捷命令面板：Ctrl+Shift+K → 最近命令（岛侧发送历史）+ 过滤 + Enter 重发
//  10) 历史检索：历史视图关键词过滤 + Enter 重发第一条
//  11) 快捷工作流直发：终端侧「从快捷发送」列表 + 快捷分区卡片「在终端执行」双向
//  12) 会话导出：输出摘要视图「导出会话 .md」→ 结构化分段落盘（审计免弹窗目录）
//  13) 截取输出：工具条截取 → 截图工坊打开（含当前可视区文本渲染成图）
//  14) 选区问 AI：双击选词 → 浮出「问 AI」→ 选区+最近输出进问答（前缀「来自终端」）
//  15) 转 AI 编排：失败块动作「转编排」→ 循环分区 AI 编排面板打开且需求预填终端现场
// 附：状态栏高度恒定、全程无 renderer 未处理异常。截图存临时目录（打印路径，不删除）。
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync, readdirSync, readFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const profile = await mkdtemp(join(tmpdir(), 'aiisland-terminal-r4-'))
const shots = join(profile, 'shots')
const exportsDir = join(profile, 'exports')
mkdirSync(shots, { recursive: true })
mkdirSync(exportsDir, { recursive: true })
const port = 9388
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms))

// 预置提示词库（kind='command'）：一条纯命令 + 一条带 {{var}}——应用启动时 promptsLoad 读入并传给终端
const seedPrompt = (id, title, body, vars) => JSON.stringify({
  id, title, body, groupId: null, order: -1, kind: 'command', tags: ['终端'], useCount: 0,
  vars: vars || [], createdAt: Date.now(), updatedAt: Date.now()
})
writeFileSync(join(profile, 'prompts.json'), JSON.stringify({
  version: 1, groups: [], updatedAt: Date.now(),
  prompts: [
    JSON.parse(seedPrompt('seed-r4-plain', 'R4预设直发', "Write-Output 'P-SEED-7777'")),
    JSON.parse(seedPrompt('seed-r4-var', 'R4预设填槽', "Write-Output 'V={{R4VAR}}'", [{ name: 'R4VAR', defaultValue: 'seed默认', required: false }]))
  ]
}, null, 2))

const OK_TOKEN = 'R4OK-1'
const BROADCAST_TOKEN = 'R4BC-1'
const FREEZE_TOKEN = 'R4FRZ-1'
const TODO_TOKEN = 'R4TODO-11'
const FAIL_TOKEN = 'R4FAIL-1'
const VAR_VALUE = 'R4FILL-9'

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
    AIISLAND_AUDIT_USER_DATA: profile,
    AIISLAND_AUDIT_EXPORT_DIR: exportsDir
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
  const typeLine = async (text) => {
    await cdp.send('Input.insertText', { text })
    await sleep(30)
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  }
  const pressEnter = async () => {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  }
  const pressEscape = async () => {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  }
  const locateLast = (token) => evaluate(`(() => {
    const rows=[...document.querySelectorAll('.xterm-rows > div')]
    const hits=rows.map((r,i)=>({r,i})).filter((x)=>x.r.textContent && x.r.textContent.includes(${JSON.stringify(token)}))
    if(!hits.length) return null
    const screen=document.querySelector('.xterm-screen').getBoundingClientRect()
    const row=hits[hits.length-1].r.getBoundingClientRect()
    if(row.top < screen.top - 4 || row.bottom > screen.bottom + 4) return null
    return { x: screen.left + screen.width/2, y: row.top + row.height/2, row: hits[hits.length-1].i, left: screen.left }
  })()`)
  const barVisible = () => evaluate(`(() => { const el=document.querySelector('[data-block-actions]'); return el ? { acts: [...el.querySelectorAll('[data-block-act]')].map((b)=>b.dataset.blockAct) } : null })()`)
  const clickAct = async (act) => {
    const box = await evaluate(`(() => { const b=document.querySelector('[data-block-act="${act}"]'); if(!b) return null; const r=b.getBoundingClientRect(); return { x: r.x + r.width/2, y: r.y + r.height/2 } })()`)
    assert.ok(box, `动作按钮 ${act} 应存在`)
    await mouse('mouseMoved', box.x, box.y)
    await sleep(80)
    await mouse('mousePressed', box.x, box.y, { button: 'left', buttons: 1, clickCount: 1 })
    await mouse('mouseReleased', box.x, box.y, { button: 'left' })
    await sleep(300)
  }
  const clipboard = () => evaluate(`window.island.clipReadText()`)
  const ensurePanelOpen = async () => {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (await evaluate(`document.querySelector('[role="tablist"]')?.closest('[data-solid]')?.style.transform.startsWith('translateY(0')`)) break
      await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'\`',ctrlKey:true,bubbles:true}));true`)
      await sleep(600)
    }
  }
  const resetScroll = async () => {
    await ensurePanelOpen()
    await evaluate(`(() => { window.scrollTo(0, 0); let p = document.querySelector('[data-terminal-frame]')?.parentElement; while (p) { if (p.scrollTop > 0) p.scrollTop = 0; p = p.parentElement } return true })()`)
    await sleep(120)
  }
  const hoverBlockRow = async (token) => {
    await resetScroll()
    const pos = await locateLast(token)
    assert.ok(pos, `应能定位可见块行 ${token}`)
    await mouse('mouseMoved', pos.x, pos.y)
    await sleep(250)
    if (!(await barVisible())) {
      await mouse('mouseMoved', pos.x, pos.y + 3, { buttons: 0 })
      await sleep(250)
    }
    return pos
  }
  const hoverAway = async () => {
    const frame = await evaluate(`(() => { const f=document.querySelector('[data-terminal-frame]').getBoundingClientRect(); return { x: f.x + f.width/2, y: f.y + 16 } })()`)
    await mouse('mouseMoved', frame.x, frame.y)
    await sleep(250)
  }
  const mainTabByText = (prefix) => evaluate(`(() => { const tab=[...document.querySelectorAll('[role="tab"][data-main-tab]')].find((item)=>item.textContent?.trim().startsWith(${JSON.stringify(prefix)})); tab?.click(); return Boolean(tab) })()`)
  const activeMainTab = () => evaluate(`document.querySelector('[role="tab"][data-main-tab][aria-selected="true"]')?.textContent?.trim() || ''`)
  const backToTerm = async () => {
    await mainTabByText('终端')
    await until(`Boolean(document.querySelector('[data-terminal-host] .xterm'))`, '回到终端分区')
    await sleep(500)
    await evaluate(`document.querySelector('.xterm-helper-textarea')?.focus({preventScroll:true});true`)
  }
  const scrollBottom = async () => {
    await evaluate(`document.querySelector('[title^="滚动到底部"]')?.click();true`)
    await sleep(300)
  }
  const focusTerm = async () => { await evaluate(`document.querySelector('.xterm-helper-textarea')?.focus({preventScroll:true});true`); await sleep(150) }
  const statusBarH = () => evaluate(`document.querySelector('[data-terminal-frame]')?.lastElementChild?.offsetHeight || 0`)
  const rowsText = () => evaluate(`document.querySelector('.xterm-rows')?.textContent || ''`)
  const openTools = async () => {
    await evaluate(`document.querySelector('[title="命令工具、历史与收藏"]')?.click();true`)
    await sleep(400)
  }
  const closeTools = async () => {
    await evaluate(`(() => { const solids=[...document.querySelectorAll('[data-solid]')]; const panel=solids.find((s)=>s.textContent.includes('恢复与隐私') || s.textContent.includes('提示词库')); panel?.querySelector('[title="关闭面板"]')?.click(); return true })()`)
    await sleep(300)
  }
  const clickSegmented = async (label) => {
    await evaluate(`(() => { const b=[...document.querySelectorAll('[data-solid] button')].find((x)=>x.textContent?.trim().startsWith(${JSON.stringify(label)})); b?.click(); return Boolean(b) })()`)
    await sleep(400)
  }
  // 在工具面板里按占位符找输入框并输入
  const panelType = async (placeholderPrefix, text) => {
    const focused = await evaluate(`(() => { const el=[...document.querySelectorAll('[data-solid] input')].find((i)=>(i.placeholder||'').startsWith(${JSON.stringify(placeholderPrefix)})); if(!el) return false; el.focus(); return true })()`)
    assert.ok(focused, `应找到「${placeholderPrefix}」输入框`)
    await sleep(120)
    await evaluate(`(() => { const el=[...document.querySelectorAll('[data-solid] input')].find((i)=>(i.placeholder||'').startsWith(${JSON.stringify(placeholderPrefix)})); if (el && el.value) document.execCommand('selectAll'); return true })()`)
    await cdp.send('Input.insertText', { text })
    await sleep(400)
  }
  const typeInSelector = async (selector, text) => {
    const focused = await evaluate(`(() => { const el=document.querySelector(${JSON.stringify(selector)}); if(!el) return false; el.focus(); return true })()`)
    assert.ok(focused, `应能聚焦 ${selector}`)
    await sleep(120)
    await evaluate(`(() => { const el=document.querySelector(${JSON.stringify(selector)}); if (el && el.value) document.execCommand('selectAll'); return true })()`)
    await cdp.send('Input.insertText', { text })
    await sleep(300)
  }

  await evaluate(`window.__r4errors=[];window.addEventListener('error',(e)=>window.__r4errors.push(e.message));window.addEventListener('unhandledrejection',(e)=>window.__r4errors.push(String(e.reason)));true`)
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
  const statusH0 = await statusBarH()
  await focusTerm()
  const center = await evaluate(`(() => { const s=document.querySelector('.xterm-screen').getBoundingClientRect();return { x: s.x + s.width/2, y: s.y + Math.min(60, s.height/2) } })()`)
  await mouse('mouseMoved', center.x, center.y)
  await mouse('mousePressed', center.x, center.y, { button: 'left', buttons: 1, clickCount: 1 })
  await mouse('mouseReleased', center.x, center.y, { button: 'left' })
  await focusTerm()
  await typeLine(`Write-Output '${OK_TOKEN}'`)
  await sleep(900)
  assert.ok((await rowsText()).includes(OK_TOKEN), '基础命令应上屏')

  // ===== [1] 存为提示词：块动作「存提示词」→ kind='command' 入库 → PromptsTab 可见 =====
  await hoverBlockRow(OK_TOKEN)
  assert.ok((await barVisible())?.acts.includes('prompt'), '动作条应有 存提示词')
  await clickAct('prompt')
  await until(`window.island.promptsLoad().then((lib)=>Boolean((lib?.prompts||[]).some((p)=>p.kind==='command' && p.body.includes('${OK_TOKEN}') && (p.tags||[]).includes('终端'))))`, '存为提示词应入库（kind=command + 终端标签）')
  await mainTabByText('提示词')
  await until(`document.body.textContent.includes('${OK_TOKEN}')`, 'PromptsTab 应能看到刚存的命令提示词')
  await shot('r4-1-prompt-saved.png')
  await backToTerm()
  process.stdout.write(`[1] 存为提示词 OK（kind=command · 标签[终端] · PromptsTab 可见）\n`)

  // ===== [2] 提示词库直发：工具面板「提示词库」→ 点预置纯命令条目「发送」→ PTY 回显 =====
  await openTools()
  await clickSegmented('提示词库')
  await until(`document.querySelectorAll('[data-terminal-prompt-item]').length >= 2`, '提示词库应列出命令条目（预置 2 条）')
  await evaluate(`(() => {
    const item=[...document.querySelectorAll('[data-terminal-prompt-item]')].find((el)=>el.textContent.includes('P-SEED-7777'))
    const btn=item && [...item.querySelectorAll('button')].find((b)=>b.textContent.includes('发送'))
    btn?.click(); return Boolean(btn)
  })()`)
  await until(`document.querySelector('.xterm-rows').textContent.includes('P-SEED-7777')`, '库直发应上屏（预置命令回显）')
  await shot('r4-2-prompt-send.png')
  process.stdout.write(`[2] 提示词库直发 OK（预置命令发送到 PTY 并回显）\n`)

  // ===== [3] 变量填槽：含 {{R4VAR}} 的条目 → 填槽 → fillTemplate 发送 =====
  // 注：直发（runCommand）会收起工具面板——重开面板再操作填槽
  await openTools()
  await clickSegmented('提示词库')
  await until(`document.querySelectorAll('[data-terminal-prompt-item]').length >= 2`, '重开后面板应再次列出命令条目')
  await evaluate(`(() => {
    const item=[...document.querySelectorAll('[data-terminal-prompt-item]')].find((el)=>el.textContent.includes('R4VAR'))
    const btn=item && [...item.querySelectorAll('button')].find((b)=>b.textContent.includes('填槽'))
    btn?.click(); return Boolean(btn)
  })()`)
  await until(`Boolean(document.querySelector('[data-prompt-fill]'))`, '填槽面板应展开')
  await typeInSelector('[data-prompt-var] input', VAR_VALUE)
  await evaluate(`(() => { const fill=document.querySelector('[data-prompt-fill]'); const btn=fill && [...fill.querySelectorAll('button')].find((b)=>b.textContent.includes('填槽发送')); btn?.click(); return Boolean(btn) })()`)
  await until(`document.querySelector('.xterm-rows').textContent.includes('V=${VAR_VALUE}')`, '填槽发送后输出应含填充值')
  await shot('r4-3-var-fill.png')
  await closeTools()
  process.stdout.write(`[3] 变量填槽 OK（{{R4VAR}} → ${VAR_VALUE}，fillTemplate 后发送）\n`)

  // ===== [4] 多会话广播：开第二会话 → 广播开关 → 主会话输入回显到会话 B =====
  await focusTerm()
  await evaluate(`document.querySelector('[title^="新建终端标签"]')?.click();true`)
  await sleep(900)
  assert.equal(await evaluate(`document.querySelectorAll('[role="tab"][data-terminal-session-id]').length`), 2, '应有两个会话标签')
  await focusTerm() // 先激活会话 B，让其 xterm 实例常驻（广播写入要落到它的缓冲）
  await evaluate(`(() => { const tabs=[...document.querySelectorAll('[role="tab"][data-terminal-session-id]')]; tabs[0]?.click(); return true })()`)
  await sleep(600)
  await focusTerm()
  await evaluate(`document.querySelector('[title^="广播输入"]')?.click();true`)
  await sleep(300)
  assert.ok(await evaluate(`document.querySelectorAll('[data-broadcast-badge]').length >= 2`), '每个会话标签都应有广播角标')
  await typeLine(`Write-Output '${BROADCAST_TOKEN}'`)
  await sleep(900)
  assert.ok((await rowsText()).includes(BROADCAST_TOKEN), '主会话应回显输入')
  await evaluate(`(() => { const tabs=[...document.querySelectorAll('[role="tab"][data-terminal-session-id]')]; tabs[1]?.click(); return true })()`)
  await sleep(600)
  await until(`document.querySelector('.xterm-rows').textContent.includes('${BROADCAST_TOKEN}')`, '广播应回显到会话 B')
  await shot('r4-4-broadcast.png')
  await evaluate(`(() => { const tabs=[...document.querySelectorAll('[role="tab"][data-terminal-session-id]')]; tabs[0]?.click(); return true })()`)
  await sleep(500)
  await focusTerm()
  await evaluate(`document.querySelector('[title^="广播输入"]')?.click();true`) // 关广播，避免污染后续步骤
  await sleep(300)
  process.stdout.write(`[4] 多会话广播 OK（主会话输入回显到会话 B，双标签角标）\n`)

  // ===== [5] 冻结输出：冻结 → 命令输出不上屏 → 解冻一次性显示 =====
  await evaluate(`document.querySelector('[data-terminal-freeze]')?.dispatchEvent(new MouseEvent('click',{bubbles:true}));true`)
  await sleep(200)
  assert.equal(await evaluate(`document.querySelector('[data-terminal-freeze]')?.textContent?.trim()`), '冻结 开', '冻结开关应打开')
  await typeLine(`Write-Output '${FREEZE_TOKEN}'`)
  await sleep(1400)
  assert.ok(!(await rowsText()).includes(FREEZE_TOKEN), '冻结期间输出不应上屏')
  await evaluate(`document.querySelector('[data-terminal-freeze]')?.dispatchEvent(new MouseEvent('click',{bubbles:true}));true`)
  await sleep(400)
  assert.equal(await evaluate(`document.querySelector('[data-terminal-freeze]')?.textContent?.trim()`), '冻结 关', '解冻后开关应还原')
  await until(`document.querySelector('.xterm-rows').textContent.includes('${FREEZE_TOKEN}')`, '解冻后应一次性显示冻结期输出')
  await shot('r4-5-freeze.png')
  assert.equal(await statusBarH(), statusH0, '冻结切换后状态栏高度应恒定')
  process.stdout.write(`[5] 冻结输出 OK（冻结期 ${FREEZE_TOKEN} 不上屏，解冻一次性显示）\n`)

  // ===== [6] 拖拽路径粘贴：合成拖拽（普通文件 + .ps1）→ 安全引号粘贴 + 脚本提示，不执行 =====
  // 注：Chromium 对脚本派发的非受信 DragEvent 不走 React 事件委托（dragenter 可达、drop 不可达，实测），
  // 探针经 React fiber props 直接调用 onDrop（与真实拖拽同一处理函数 dropPaths，断言的是处理逻辑本身）。
  await focusTerm()
  await evaluate(`(() => {
    const frame=document.querySelector('[data-terminal-frame]')
    const k=Object.keys(frame).find((key)=>key.startsWith('__reactProps$'))
    if (!k) return 'NOPROPS'
    const dt=new DataTransfer()
    dt.items.add(new File(['x'], 'R4 drop.txt', { type: 'text/plain' }))
    dt.items.add(new File(['y'], 'R4run.ps1', { type: 'text/plain' }))
    frame[k].onDrop({ preventDefault(){}, stopPropagation(){}, dataTransfer: dt, currentTarget: frame, target: frame })
    return 'OK'
  })()`)
  await sleep(500)
  const hintText = await evaluate(`document.querySelector('[data-terminal-drop-hint]')?.textContent || ''`)
  assert.ok(hintText.includes('回车执行'), `拖拽脚本文件应提示可回车执行（${JSON.stringify(hintText)}）`)
  const pasted = await rowsText()
  assert.ok(pasted.includes("'R4 drop.txt'") && pasted.includes("'R4run.ps1'"), `拖拽路径应带 PowerShell 安全引号粘贴（含空格文件名）`)
  assert.ok(!(await rowsText()).includes('R4run.ps1 : '), '拖拽不应触发执行（无脚本运行错误输出）')
  const sessionId = await evaluate(`document.querySelector('[data-terminal-host]')?.getAttribute('data-terminal-session-id')`)
  await evaluate(`window.island.ptyInput(${JSON.stringify(sessionId)}, '\\x03');true`) // 清掉粘贴行，不执行
  await sleep(500)
  await shot('r4-6-drop.png')
  process.stdout.write(`[6] 拖拽路径粘贴 OK（引号安全粘贴 2 文件，脚本提示「回车执行」且未执行）\n`)

  // ===== [7] TODO 检测：块输出 TODO 行 → 紫色行旗标 =====
  await typeLine(`Write-Output 'TODO: ${TODO_TOKEN}'`)
  await sleep(1200)
  await until(`Boolean(document.querySelector('[data-todo-flag]'))`, 'TODO 行旗标应物化')
  const todoTitle = await evaluate(`[...document.querySelectorAll('[data-todo-flag]')].map((el)=>el.title||'').find((t)=>t.includes('${TODO_TOKEN}')) || ''`)
  assert.ok(todoTitle.includes(TODO_TOKEN), `TODO 旗标 hover 应显示行内容，实际 ${JSON.stringify(todoTitle)}`)
  await shot('r4-7-todoflag.png')
  process.stdout.write(`[7] TODO 行旗标 OK（title=${JSON.stringify(todoTitle.slice(0, 40))}）\n`)

  // ===== [8] 转待办：块动作「转待办」→ 待办分区出现该行 =====
  await hoverBlockRow(TODO_TOKEN)
  const todoBar = await barVisible()
  assert.ok(todoBar?.acts.includes('todo'), `动作条应有 转待办，实际 ${JSON.stringify(todoBar?.acts)}`)
  await clickAct('todo')
  await mainTabByText('待办')
  await until(`document.body.textContent.includes('${TODO_TOKEN}')`, '待办分区应出现转来的 TODO 行')
  await shot('r4-8-todo.png')
  await backToTerm()
  process.stdout.write(`[8] 转待办 OK（TODO 行进入待办分区）\n`)

  // ===== [9] 快捷命令面板：Ctrl+Shift+K → 最近命令 + 过滤 + Enter 重发 =====
  await focusTerm()
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,shiftKey:true,bubbles:true}));true`)
  await sleep(400)
  assert.ok(await evaluate(`Boolean(document.querySelector('[data-terminal-palette]'))`), 'Ctrl+Shift+K 应打开命令面板')
  await until(`[...document.querySelectorAll('[data-palette-row]')].some((r)=>r.textContent.includes('${BROADCAST_TOKEN}'))`, '面板应列出最近发送（岛侧发送历史）')
  await typeInSelector('[data-terminal-palette] input', BROADCAST_TOKEN)
  await sleep(300)
  const bcCountBefore = (await rowsText()).split(BROADCAST_TOKEN).length - 1
  await pressEnter()
  await sleep(900)
  const bcCountAfter = (await rowsText()).split(BROADCAST_TOKEN).length - 1
  assert.ok(bcCountAfter > bcCountBefore, `Enter 应重发第一条命中（${bcCountBefore} → ${bcCountAfter} 次）`)
  await shot('r4-9-palette.png')
  process.stdout.write(`[9] 快捷命令面板 OK（最近命令列表 + 过滤 Enter 重发）\n`)

  // ===== [10] 历史检索：关键词过滤 + Enter 重发第一条 =====
  await openTools()
  await clickSegmented('历史')
  await panelType('按命令', FREEZE_TOKEN)
  await pressEnter()
  await sleep(1000)
  const frzCount = (await rowsText()).split(FREEZE_TOKEN).length - 1
  assert.ok(frzCount >= 2, `历史检索 Enter 应重发第一条命中（FREEZE token 出现 ${frzCount} 次）`)
  await closeTools()
  process.stdout.write(`[10] 历史检索 OK（关键词过滤 + Enter 重发）\n`)

  // ===== [11] 快捷工作流直发：终端侧「从快捷发送」+ 快捷分区「在终端执行」 =====
  // （预置工作流里含脚本步骤的是「生成交付说明」，shell 步输出含 === DIFF STAT === 标记）
  await openTools()
  await clickSegmented('从快捷发送')
  await until(`document.querySelectorAll('[data-terminal-shortcut-row]').length >= 1`, '从快捷发送列表应出现含脚本步骤的工作流')
  const sentRepoStat = await evaluate(`(() => {
    const row=[...document.querySelectorAll('[data-terminal-shortcut-row]')].find((r)=>r.textContent.includes('生成交付说明'))
    const btn=row && [...row.querySelectorAll('button')].find((b)=>b.textContent.includes('发送'))
    btn?.click(); return Boolean(btn)
  })()`)
  assert.ok(sentRepoStat, '应能从列表发送「生成交付说明」的脚本步骤')
  await closeTools()
  await until(`document.querySelector('.xterm-rows').textContent.includes('=== DIFF STAT ===')`, '终端侧直发应执行工作流脚本步骤')
  await shot('r4-11a-shortcut-send.png')
  // 快捷分区侧：卡片「在终端执行」→ 入队 + 切分区 + PTY 注入
  const pillsBefore = await evaluate(`document.querySelectorAll('[data-block-pill]').length`)
  await mainTabByText('快捷')
  await sleep(700)
  const ranInTerm = await evaluate(`(() => {
    const btn=[...document.querySelectorAll('[title*="在终端执行"]')][0]
    btn?.click(); return Boolean(btn)
  })()`)
  assert.ok(ranInTerm, '快捷分区应有「在终端执行」按钮')
  await until(`document.querySelector('[role="tab"][data-main-tab][aria-selected="true"]')?.textContent?.trim().startsWith('终端')`, '点击后应切到终端分区')
  await sleep(1500)
  const pillsAfter = await evaluate(`document.querySelectorAll('[data-block-pill]').length`)
  assert.ok(pillsAfter > pillsBefore, `快捷分区直发应在终端产生新命令块（${pillsBefore} → ${pillsAfter}）`)
  await shot('r4-11b-shortcut-inject.png')
  process.stdout.write(`[11] 快捷工作流直发 OK（终端侧列表发送 + 快捷卡片注入双通道）\n`)

  // ===== [12] 会话导出：结构化分段 .md 落盘 =====
  await openTools()
  await clickSegmented('输出摘要')
  const exportsBefore = readdirSync(exportsDir)
  await evaluate(`(() => { const b=[...document.querySelectorAll('[data-solid] button')].find((x)=>(x.title||'').startsWith('本会话全部完成块按')); b?.click(); return Boolean(b) })()`)
  await sleep(1400)
  const exportsAfter = readdirSync(exportsDir)
  const exportedFile = exportsAfter.find((name) => !exportsBefore.includes(name) && name.endsWith('.md'))
  assert.ok(exportedFile, `导出会话应产生 .md 文件（${JSON.stringify(exportsAfter)}）`)
  const exportedText = readFileSync(join(exportsDir, exportedFile), 'utf8')
  assert.ok(exportedText.startsWith('# 终端会话记录'), '导出应以会话记录标题开头')
  assert.ok(exportedText.includes(OK_TOKEN) && exportedText.includes('## '), '导出应含命令块结构化分段')
  await closeTools()
  process.stdout.write(`[12] 会话导出 OK（${exportedFile}，${exportedText.length} 字）\n`)

  // ===== [13] 截取输出：工具条截取 → 截图工坊打开 =====
  await evaluate(`document.querySelector('[title^="截取输出"]')?.click();true`)
  await sleep(1200)
  assert.ok(await evaluate(`document.body.textContent.includes('截图工坊')`), '截取输出应打开截图工坊')
  await shot('r4-13-shot.png')
  await evaluate(`(() => { const btns=[...document.querySelectorAll('[title="关闭"]')]; btns[btns.length-1]?.click(); return true })()`)
  await sleep(500)
  assert.ok(!(await evaluate(`document.body.textContent.includes('截图工坊')`)), '关闭后截图工坊应收起')
  process.stdout.write(`[13] 截取输出 OK（可视区渲染成图进截图工坊）\n`)

  // ===== [14] 选区问 AI：产生选区 → 浮出「问 AI」→ 选区+最近输出进问答 =====
  // （选区经 __xterm.select 产生——与应用内「双击引号内容」动作条同款入口；实测 CDP 脚本派发的
  //   非受信 dblclick 在本环境不触发 xterm 原生选词，鼠标真实双击链路属 R3 探针覆盖范围。）
  await focusTerm()
  await scrollBottom()
  await typeLine(`Write-Output 'SEL-${TODO_TOKEN}'`) // 重新输出一行保证在视口内（前面步骤已把缓冲推远）
  await sleep(900)
  const selected = await evaluate(`(() => {
    const t=document.querySelector('[data-terminal-host] > div').__xterm
    const buf=t.buffer.active
    for (let row = 0; row < buf.length; row++) {
      const text = buf.getLine(row)?.translateToString(true) || ''
      const col = text.indexOf('SEL-${TODO_TOKEN}')
      if (col >= 0) { t.select(col, row, 'SEL-${TODO_TOKEN}'.length); return t.getSelection() }
    }
    return ''
  })()`)
  assert.equal(selected, `SEL-${TODO_TOKEN}`, `应能产生选区（实际 ${JSON.stringify(selected)}）`)
  await sleep(700)
  assert.ok(await evaluate(`Boolean(document.querySelector('[data-terminal-sel-ask]'))`), '有选区时应浮出「问 AI」')
  await evaluate(`document.querySelector('[data-terminal-sel-ask]')?.click();true`)
  await sleep(700)
  assert.ok((await activeMainTab()).startsWith('问答'), '问 AI 应切到问答分区')
  const askText = await evaluate(`[...document.querySelectorAll('textarea')].map((t)=>t.value).join('\\n')`)
  assert.ok(askText.includes('来自终端') && askText.includes(`SEL-${TODO_TOKEN}`), `问答应带「来自终端」上下文与选区内容`)
  await shot('r4-14-sel-ask.png')
  await backToTerm()
  process.stdout.write(`[14] 选区问 AI OK（选区 + 最近输出带上下文进问答）\n`)

  // ===== [15] 转 AI 编排：失败块「转编排」→ AI 编排面板打开且需求预填 =====
  await typeLine(`powershell -NoProfile -Command "Write-Output '${FAIL_TOKEN}'; exit 3"`)
  await sleep(1500)
  await hoverBlockRow(FAIL_TOKEN)
  const failBar = await barVisible()
  assert.ok(failBar?.acts.includes('chain'), `失败块动作条应有 转编排，实际 ${JSON.stringify(failBar?.acts)}`)
  await clickAct('chain')
  await until(`Boolean(document.querySelector('[data-ai-composer-holder][data-ai-composer-holder]') || document.querySelector('[data-ai-composer-holder]'))`, '应打开循环分区 AI 编排面板')
  await until(`(document.querySelector('[data-ai-composer] textarea')?.value || '').includes('${FAIL_TOKEN}')`, 'AI 编排需求应预填终端失败现场')
  const reqText = await evaluate(`document.querySelector('[data-ai-composer] textarea')?.value || ''`)
  assert.ok(reqText.includes('工作目录'), `需求应携带 cwd（${JSON.stringify(reqText.slice(0, 60))}…）`)
  await shot('r4-15-chain.png')
  await evaluate(`(() => { document.querySelector('[data-ai-composer]')?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); return true })()`)
  await sleep(500)
  await evaluate(`(() => { const studio=document.querySelector('[data-config-studio]'); const btn=studio && [...studio.querySelectorAll('button')].find((b)=>b.textContent.trim()==='关闭'); btn?.click(); return true })()`)
  await sleep(500)
  if (await evaluate(`Boolean(document.querySelector('[data-config-studio]'))`)) {
    // 有未保存改动时第一次点关闭只是武装确认，再点一次
    await evaluate(`(() => { const studio=document.querySelector('[data-config-studio]'); const btn=studio && [...studio.querySelectorAll('button')].find((b)=>b.textContent.includes('放弃改动')); btn?.click(); return true })()`)
    await sleep(500)
  }
  assert.ok(!(await evaluate(`Boolean(document.querySelector('[data-config-studio]') || document.querySelector('[data-ai-composer-holder]'))`)), '编排面板与工作台都应关闭')
  await backToTerm()
  process.stdout.write(`[15] 转 AI 编排 OK（失败现场预填需求，面板可关闭还原）\n`)

  assert.equal(await statusBarH(), statusH0, `全程状态栏高度应恒定（${statusH0} → ${await statusBarH()}）`)
  const finalErrors = await evaluate('window.__r4errors || []')
  assert.deepEqual(finalErrors, [], '全程不得出现 renderer 未处理异常')
  process.stdout.write(`probe-terminal-r4 passed\n截图目录：${shots}\n`)
  await evaluate(`window.island.quitApp(); true`).catch(() => {})
  await sleep(500)
} finally {
  cdp?.close()
  if (child.pid) spawnSync('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
}
