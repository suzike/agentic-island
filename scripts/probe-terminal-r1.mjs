// 终端 R1 增强探针：隔离 Electron 实例 + 真 PTY 终端，逐项验证四项增强——
//   1) Ctrl+滚轮字号缩放（DOM font-size/行高变化 + 角标 2s 淡出）
//   2) 选区即复制（写系统剪贴板，主进程 clip-read-text 读回断言）+ 右键粘贴（PTY 回显断言）+ 状态栏开关
//   3) 路径 Ctrl+点击 → terminal-open-path 调用（审计实例写 AIISLAND_AUDIT_OPEN_PATH_LOG 插桩断言）
//   4) 搜索强化：decoration 高亮计数 + 命中计数 + Enter/Shift+Enter 循环导航
// 截图存临时目录（打印路径，不删除）。门禁之外这不算硬门禁，供人工复核。
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const profile = await mkdtemp(join(tmpdir(), 'aiisland-terminal-r1-'))
const shots = join(profile, 'shots')
mkdirSync(shots, { recursive: true })
const openLog = join(profile, 'open-path-log.jsonl')
const port = 9361
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms))
const repoPath = (p) => join(root, p).replace(/\//g, '\\')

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
    AIISLAND_AUDIT_OPEN_PATH_LOG: openLog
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
  await cdp.send('Input.setIgnoreInputEvents', { ignore: false })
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
    for (const character of text) {
      await cdp.send('Input.insertText', { text: character })
      await sleep(12)
    }
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  }
  // 在 xterm 行里定位 token 的屏幕像素坐标（xterm-rows 每行 div，textContent 与列一一对应，token 全 ASCII）
  const locate = (token, fromEnd = false) => evaluate(`(() => {
    const rows=[...document.querySelectorAll('.xterm-rows > div')]
    const pick=(list)=>list.map((r,i)=>({r,i})).filter((x)=>x.r.textContent && x.r.textContent.includes(${JSON.stringify(token)}))
    const hits=pick(rows)
    if(!hits.length) return null
    const at=${fromEnd ? 'hits[hits.length-1]' : 'hits[0]'}
    const screen=document.querySelector('.xterm-screen').getBoundingClientRect()
    const row=at.r.getBoundingClientRect()
    if(row.top < screen.top - 4 || row.bottom > screen.bottom + 4) return null
    const frame=document.querySelector('[data-terminal-frame]')
    const dims=frame.textContent.match(/(\\d+)×(\\d+)/)
    const cols=dims?Number(dims[1]):0
    const col=at.r.textContent.indexOf(${JSON.stringify(token)})
    const cw=cols?screen.width/cols:0
    return { x0: screen.left + col*cw + 1, x1: screen.left + (col+${JSON.stringify(token)}.length)*cw - 1, y: row.top + row.height/2, cx: screen.left + screen.width/2, cy: screen.top + screen.height/2, cols, ch: row.height }
  })()`)
  const decorationCount = () => evaluate(`document.querySelectorAll('.xterm-decoration-container .xterm-decoration').length`)

  await evaluate(`window.__r1errors=[];window.addEventListener('error',(e)=>window.__r1errors.push(e.message));window.addEventListener('unhandledrejection',(e)=>window.__r1errors.push(String(e.reason)));true`)
  await sleep(800)
  // 展开面板 → 终端分区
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
  assert.equal(await evaluate(`(() => { const tab=[...document.querySelectorAll('[role="tab"][data-main-tab]')].find((item)=>item.textContent?.trim().startsWith('终端'));tab?.click();return Boolean(tab) })()`), true, '应能切换到终端分区')
  await until(`Boolean(document.querySelector('[data-terminal-host] .xterm'))`, 'xterm 宿主就绪')
  await sleep(1200)

  // 聚焦终端（点一下中心）
  const center = await evaluate(`(() => { const s=document.querySelector('.xterm-screen').getBoundingClientRect();return { x: s.x + s.width/2, y: s.y + Math.min(60, s.height/2) } })()`)
  await mouse('mouseMoved', center.x, center.y)
  await mouse('mousePressed', center.x, center.y, { button: 'left', buttons: 1, clickCount: 1 })
  await mouse('mouseReleased', center.x, center.y, { button: 'left' })
  await evaluate(`document.querySelector('.xterm-helper-textarea')?.focus({preventScroll:true});true`)
  await sleep(150)

  // ===== 1) Ctrl+滚轮字号缩放 =====
  // 断言信号：① 角标文本（目标档位）② xterm 几何（cols/行高随字号反向/正向变化，整数信号精确）
  const colsNow = () => evaluate(`(document.querySelector('[data-terminal-frame]').textContent.match(/(\\d+)×(\\d+)/) || [])[1] ? Number(RegExp.$1) : 0`)
  const rowHeightAt = () => evaluate(`document.querySelector('.xterm-rows > div')?.getBoundingClientRect().height || 0`)
  const hintInfo = () => evaluate(`(() => { const el=document.querySelector('[data-terminal-font-hint]');return el?{ text: el.textContent, opacity: Number(getComputedStyle(el).opacity) }:null })()`)
  assert.equal(await hintInfo().then((v) => v?.opacity ?? 1), 0, '初始字号角标应隐藏')
  const cols0 = await colsNow()
  const rowH0 = await rowHeightAt()
  const wheel = (deltaY) => cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: center.x, y: center.y, deltaX: 0, deltaY, modifiers: 2 })
  await wheel(-120)
  await sleep(200)
  await wheel(-120)
  await sleep(500) // 防抖 120ms + fit
  const hint1 = await hintInfo()
  assert.match(hint1?.text || '', /^14px$/, `连续放大两档后角标应显示 14px（12.5→13→14），实际 ${hint1?.text}`)
  assert.ok(hint1.opacity > 0.9, `角标应在显示态，实际 opacity=${hint1.opacity}`)
  const cols1 = await colsNow()
  assert.ok(cols1 > 0 && cols1 < cols0, `字号变大后 fit() 应减少列数：${cols0} → ${cols1}`)
  const rowH1 = await rowHeightAt()
  assert.ok(rowH1 > rowH0 + 0.5, `放大后行高应增大：${rowH0} → ${rowH1}`)
  await wheel(120)
  await sleep(500)
  const hint2 = await hintInfo()
  assert.match(hint2?.text || '', /^13px$/, `缩小一档后角标应显示 13px，实际 ${hint2?.text}`)
  const cols2 = await colsNow()
  assert.ok(cols2 > cols1, `字号变回 13 后列数应回升：${cols1} → ${cols2}`)
  await shot('r1-1-font-zoom.png')
  await sleep(2300)
  const hint3 = await hintInfo()
  assert.ok(hint3.opacity < 0.2, `角标 2 秒后应淡出，实际 opacity=${hint3.opacity}`)
  // 回到基线（-1 → 12），后续测试不受缩放影响
  await wheel(-120)
  await sleep(500)
  process.stdout.write(`[1] Ctrl+滚轮字号缩放 OK（${rowH0}→${rowH1}px 行高，角标显隐正常）\n`)

  // ===== 2) 选区即复制 + 右键粘贴 =====
  const clipToken = 'R1CLIP-9137'
  await typeLine(`Write-Output '${clipToken}'`)
  await sleep(1000)
  assert.ok((await evaluate(`document.querySelector('.xterm-rows').textContent`)).includes(clipToken), 'PTY 应回显输出')
  const sel = await locate(clipToken, true)
  assert.ok(sel, '应能定位输出行上的剪贴板 token')
  await mouse('mouseMoved', sel.x0, sel.y)
  await mouse('mousePressed', sel.x0, sel.y, { button: 'left', buttons: 1, clickCount: 1 })
  for (let stepX = sel.x0; stepX <= sel.x1; stepX += Math.max(2, sel.x1 - sel.x0 > 60 ? 12 : 4)) await mouse('mouseMoved', Math.min(stepX, sel.x1), sel.y, { buttons: 1 })
  await mouse('mouseMoved', sel.x1, sel.y, { buttons: 1 })
  await mouse('mouseReleased', sel.x1, sel.y, { button: 'left' })
  await sleep(200)
  const clipboard = await evaluate(`window.island.clipReadText()`)
  assert.ok(clipboard.includes(clipToken), `选区松开后应自动写入系统剪贴板，实际剪贴板=${JSON.stringify(clipboard.slice(0, 120))}`)
  // 右键粘贴：粘进 PTY，PowerShell 行编辑回显
  await mouse('mouseMoved', center.x, center.y)
  await sleep(120)
  await mouse('mousePressed', center.x, center.y, { button: 'right', buttons: 2, clickCount: 1 })
  await mouse('mouseReleased', center.x, center.y, { button: 'right' })
  await sleep(800)
  const occ = await evaluate(`document.querySelector('.xterm-rows').textContent.split(${JSON.stringify(clipToken)}).length - 1`)
  assert.ok(occ >= 2, `右键粘贴应把剪贴板粘进 PTY（回显次数 ${occ} ≥ 2）`)
  // 状态栏开关：关→选区不再自动复制；开→恢复
  assert.equal(await evaluate(`document.querySelector('[data-terminal-selcopy]')?.textContent?.trim()`), '选区复制 开', '状态栏应显示选区复制开关（默认开）')
  await evaluate(`document.querySelector('[data-terminal-selcopy]')?.dispatchEvent(new MouseEvent('click',{bubbles:true}));true`)
  assert.equal(await evaluate(`document.querySelector('[data-terminal-selcopy]')?.textContent?.trim()`), '选区复制 关', '点击后应切换为关')
  await evaluate(`window.island.clipWriteText(''); true`)
  const sel2 = await locate(clipToken, true)
  await mouse('mousePressed', sel2.x0, sel2.y, { button: 'left', buttons: 1, clickCount: 1 })
  await mouse('mouseMoved', sel2.x1, sel2.y, { buttons: 1 })
  await mouse('mouseReleased', sel2.x1, sel2.y, { button: 'left' })
  await sleep(200)
  assert.equal(await evaluate(`window.island.clipReadText()`), '', '开关关闭后选区不应自动复制')
  await evaluate(`document.querySelector('[data-terminal-selcopy]')?.dispatchEvent(new MouseEvent('click',{bubbles:true}));true`)
  assert.equal(await evaluate(`document.querySelector('[data-terminal-selcopy]')?.textContent?.trim()`), '选区复制 开', '再次点击应恢复开')
  await shot('r1-2-select-copy-paste.png')
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await sleep(200)
  process.stdout.write(`[2] 选区即复制 + 右键粘贴 + 开关 OK（剪贴板读回/回显 ${occ} 次）\n`)

  // ===== 3) 路径 Ctrl+点击打开（审计插桩：主进程写 AIISLAND_AUDIT_OPEN_PATH_LOG）=====
  const filePath = repoPath('package.json')
  const dirPath = repoPath('scripts')
  // 字号缩到 10px 拉宽列数，保证完整路径在一行内不折行（长路径折行由逻辑行拼合兜底，不依赖这里）
  for (let i = 0; i < 3; i += 1) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: center.x, y: center.y, deltaX: 0, deltaY: 120, modifiers: 2 })
    await sleep(160)
  }
  await sleep(500)
  const wideCols = await colsNow()
  assert.ok(wideCols >= 60, `缩字号后列数应足以容纳完整路径，实际 ${wideCols} 列`)
  // 用一条输出带出两个真实路径：目录路径（Ctrl+点击应记 kind=dir）+ 文件路径（kind=file）
  // PS 单引号串里反斜杠是字面量，不需要翻倍
  await typeLine(`Write-Output '${dirPath}'; Write-Output '${filePath}'`)
  await sleep(1000)
  const clickLink = async (token) => {
    const pos = await locate(token, true)
    assert.ok(pos, `应能定位链接文本 ${token}`)
    await mouse('mouseMoved', pos.cx, pos.cy)
    await sleep(80)
    await mouse('mouseMoved', pos.x0, pos.y)
    await sleep(350) // link provider hover 检测
    await mouse('mousePressed', (pos.x0 + pos.x1) / 2, pos.y, { button: 'left', buttons: 1, clickCount: 1, modifiers: 2 })
    await mouse('mouseReleased', (pos.x0 + pos.x1) / 2, pos.y, { button: 'left', modifiers: 2 })
    await sleep(700)
  }
  await clickLink('Vibe-Island\\scripts')
  await clickLink('package.json')
  const logText = readFileSync(openLog, 'utf8')
  const entries = logText.trim().split('\n').map((line) => JSON.parse(line))
  const dirEntry = entries.find((entry) => entry.target.toLowerCase() === dirPath.toLowerCase())
  const fileEntry = entries.find((entry) => entry.target.toLowerCase() === filePath.toLowerCase())
  assert.ok(dirEntry, `Ctrl+点击目录路径应触发 terminal-open-path，日志=${logText.slice(0, 200)}`)
  assert.equal(dirEntry.kind, 'dir', '存在的目录应记为 dir（开目录）')
  assert.ok(fileEntry, 'Ctrl+点击文件路径应触发 terminal-open-path')
  assert.equal(fileEntry.kind, 'file', '存在的文件应记为 file（开所在目录）')
  // 普通点击不触发
  const beforeCount = entries.length
  const plain = await locate('package.json', true)
  await mouse('mouseMoved', plain.cx, plain.cy)
  await sleep(80)
  await mouse('mouseMoved', (plain.x0 + plain.x1) / 2, plain.y)
  await sleep(350)
  await mouse('mousePressed', (plain.x0 + plain.x1) / 2, plain.y, { button: 'left', buttons: 1, clickCount: 1 })
  await mouse('mouseReleased', (plain.x0 + plain.x1) / 2, plain.y, { button: 'left' })
  await sleep(500)
  const entries2 = readFileSync(openLog, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
  assert.equal(entries2.length, beforeCount, '普通点击不得触发打开')
  await shot('r1-3-ctrl-click-path.png')
  process.stdout.write(`[3] 路径 Ctrl+点击 OK（dir/file 插桩断言 + 普通点击不触发）\n`)

  // ===== 4) 搜索强化：decoration 高亮 + 计数 + Enter/Shift+Enter 循环 =====
  await typeLine("Write-Output needleR1; Write-Output needleR1; Write-Output needleR1")
  await sleep(1000)
  assert.equal(await evaluate(`Boolean(document.querySelector('[title^="搜索终端输出"]'))`), true, '应有搜索入口')
  await evaluate(`document.querySelector('[title^="搜索终端输出"]')?.click();true`)
  await sleep(250)
  assert.equal(await evaluate(`Boolean(document.querySelector('input[placeholder*="搜索当前终端缓冲区"]'))`), true, '搜索条应出现')
  await evaluate(`document.querySelector('input[placeholder*="搜索当前终端缓冲区"]')?.focus({preventScroll:true});true`)
  await cdp.send('Input.insertText', { text: 'needleR1' })
  await sleep(700) // 防抖 160ms + 扫描
  const statusText = await evaluate(`document.querySelector('[data-terminal-search-status]')?.textContent?.trim() || ''`)
  const match = statusText.match(/^(\d+) 处命中$/)
  assert.ok(match, `输入后应显示命中计数，实际「${statusText}」`)
  const total = Number(match[1])
  assert.ok(total >= 3, `回显命令 + 输出行至少 6 处命中（≥3 即可证明多命中），实际 ${total}`)
  const baseDecos = await decorationCount()
  assert.equal(baseDecos, total, `全部命中都应有高亮 decoration：${baseDecos}/${total}`)
  const press = async (key, shift) => {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key === 'Enter' ? 'Enter' : 'Enter', windowsVirtualKeyCode: 13, modifiers: shift ? 8 : 0 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: 'Enter', windowsVirtualKeyCode: 13, modifiers: shift ? 8 : 0 })
    await sleep(200)
  }
  await shot('r1-4-search-highlight.png')
  const navStatus = async () => evaluate(`document.querySelector('[data-terminal-search-status]')?.textContent?.trim() || ''`)
  await press('Enter')
  assert.equal(await navStatus(), `1/${total}`, 'Enter 应导航到第 1 个命中')
  assert.equal(await decorationCount(), total + 1, '当前命中应有额外的亮色 decoration')
  for (let i = 0; i < total; i += 1) await press('Enter')
  assert.equal(await navStatus(), `1/${total}`, `Enter 循环 ${total} 次后应回绕到 1/${total}`)
  for (let i = 0; i < 2; i += 1) await press('Enter')
  assert.equal(await navStatus(), `3/${total}`, '连续 Enter 应顺次前进')
  await press('Enter', true)
  assert.equal(await navStatus(), `2/${total}`, 'Shift+Enter 应后退')
  await press('Enter', true)
  await press('Enter', true)
  assert.equal(await navStatus(), `${total}/${total}`, '后退越过第一个应回绕到最后')
  // 关闭搜索 → 高亮清空
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await sleep(300)
  assert.equal(await decorationCount(), 0, '关闭搜索应清空全部高亮 decoration')
  process.stdout.write(`[4] 搜索强化 OK（${total} 处命中全高亮，Enter/Shift+Enter 循环导航，Esc 清空）\n`)

  // ===== [5] 终端交互全矩阵清剿（双写清剿回归）=====
  // 前置：双写真因 = 本应用接管的按键不 preventDefault 时 Chromium 派发原生 paste/copy 事件，
  // xterm 有内建处理器造成第二条写入通道（详见 TerminalTab.tsx 内注释与 probe-terminal-paste-debug.mjs）。
  await evaluate(`document.querySelector('.xterm-helper-textarea')?.focus({preventScroll:true});true`)
  await sleep(150)
  const matToken = 'R1MAT-5588'
  const promptPoint5 = () => evaluate(`(() => { const rows=[...document.querySelectorAll('.xterm-rows > div')]; const r=rows[rows.length-1].getBoundingClientRect(); return { x: r.left + 70, y: r.top + r.height / 2 } })()`)
  const lastNonEmpty = () => evaluate(`(() => { const rs=[...document.querySelectorAll('.xterm-rows > div')].map(r=>r.textContent||''); for(let i=rs.length-1;i>=0;i--) if(rs[i].trim()) return rs[i]; return '' })()`)
  const occLast5 = async (token) => { const line = await lastNonEmpty(); return line.split(token).length - 1 }
  const keyTap5 = async (key, code, modifiers, vk) => {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, modifiers })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers })
    await sleep(130)
  }
  const setClip5 = (t) => evaluate(`window.island.clipWriteText(${JSON.stringify(t)}); true`)
  const getClip5 = () => evaluate(`window.island.clipReadText()`)
  const wheel5 = (deltaY, ctrl = true) => cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: center.x, y: center.y, deltaX: 0, deltaY, modifiers: ctrl ? 2 : 0 })
  const leftClick5 = async (p) => { await mouse('mouseMoved', p.x, p.y); await mouse('mousePressed', p.x, p.y, { button: 'left', buttons: 1, clickCount: 1 }); await mouse('mouseReleased', p.x, p.y, { button: 'left' }); await sleep(150) }
  const rightClick5 = async (p) => { const q = p || await promptPoint5(); await mouse('mouseMoved', q.x, q.y); await mouse('mousePressed', q.x, q.y, { button: 'right', buttons: 2, clickCount: 1 }); await mouse('mouseReleased', q.x, q.y, { button: 'right' }); await sleep(650) }
  const dragSel5 = async (pos) => { await mouse('mouseMoved', pos.x0, pos.y); await mouse('mousePressed', pos.x0, pos.y, { button: 'left', buttons: 1, clickCount: 1 }); await mouse('mouseMoved', pos.x1, pos.y, { buttons: 1 }); await mouse('mouseReleased', pos.x1, pos.y, { button: 'left' }); await sleep(180) }
  const clearHost5 = async () => { await keyTap5('Escape', 'Escape', 0, 27); await typeLine('Clear-Host') }
  const toggleSelcopy5 = async (on) => {
    await evaluate(`(() => { const el=document.querySelector('[data-terminal-selcopy]'); const cur=(el?.textContent||'').includes('开'); if(cur!==${on}) el?.dispatchEvent(new MouseEvent('click',{bubbles:true})); return true })()`)
    await sleep(150)
    assert.equal(await evaluate(`document.querySelector('[data-terminal-selcopy]')?.textContent?.trim()`), on ? '选区复制 开' : '选区复制 关', '选区复制开关应处于目标态')
  }
  // 右键四象限：{开关 × 有/无选区} 语义逐一断言
  await toggleSelcopy5(true)
  // 象限1 开+有选区：右键 = 粘贴一次（选区与右键之间不得夹按键：xterm 对任何 PTY 输入都会清选区，见 onUserInput→clearSelection）
  await clearHost5()
  await typeLine(`Write-Output '${matToken}'`)
  await dragSel5(await locate(matToken, true))
  await rightClick5()
  assert.equal(await occLast5(matToken), 1, `象限1（开+有选区）右键应粘贴一次，末行=${await lastNonEmpty()}`)
  // 象限2 开+无选区：右键 = 粘贴一次
  await clearHost5()
  await typeLine(`Write-Output '${matToken}'`)
  await leftClick5(await promptPoint5()) // 左键点击清除选区
  await setClip5(matToken)
  await rightClick5()
  assert.equal(await occLast5(matToken), 1, `象限2（开+无选区）右键应粘贴一次，末行=${await lastNonEmpty()}`)
  // 象限3 关+有选区：右键 = 只复制不粘贴（剪贴板变为选区内容，提示符行不变）
  await toggleSelcopy5(false)
  await clearHost5()
  await typeLine(`Write-Output '${matToken}'`)
  await dragSel5(await locate(matToken, true))
  await setClip5('KEEPQ3')
  await rightClick5()
  assert.equal(await getClip5(), matToken, '象限3（关+有选区）右键应把选区复制进剪贴板')
  assert.equal(await occLast5(matToken), 0, `象限3（关+有选区）右键不得粘贴，末行=${await lastNonEmpty()}`)
  await leftClick5(await promptPoint5()) // 清除选区
  // 象限4 关+无选区：右键 = 粘贴
  await setClip5(matToken)
  await rightClick5()
  assert.equal(await occLast5(matToken), 1, `象限4（关+无选区）右键应粘贴，末行=${await lastNonEmpty()}`)
  await toggleSelcopy5(true)
  // Ctrl+V / Ctrl+Shift+V 单通道：只有自定义 paste() 一条写入路径（原生 paste 通道已被 preventDefault 掐灭）
  for (const [label, modifiers] of [['Ctrl+V', 2], ['Ctrl+Shift+V', 10]]) {
    await clearHost5()
    await setClip5(matToken)
    await keyTap5('v', 'KeyV', modifiers, 86)
    await sleep(500)
    assert.equal(await occLast5(matToken), 1, `${label} 应只写入一次，末行=${await lastNonEmpty()}`)
  }
  // Ctrl+C：有选区=复制且不写入 PTY；无选区=透传 SIGINT
  await clearHost5()
  await typeLine(`Write-Output '${matToken}'`)
  await dragSel5(await locate(matToken, true))
  await setClip5('')
  await keyTap5('c', 'KeyC', 2, 67)
  await sleep(300)
  assert.ok((await getClip5()).includes(matToken), '有选区 Ctrl+C 应复制选区')
  await keyTap5('Escape', 'Escape', 0, 27)
  await keyTap5('c', 'KeyC', 2, 67) // 无选区 → SIGINT
  await sleep(300)
  assert.ok(((await evaluate(`[...document.querySelectorAll('.xterm-rows > div')].map(r=>r.textContent||'').join('\\n')`))).includes('^C'), '无选区 Ctrl+C 应透传 SIGINT（^C）')
  await keyTap5('c', 'KeyC', 2, 67) // 确保脱离中断状态
  // Ctrl+滚轮边界：上界 20px、下界 10px，越界继续滚不再变化
  const hint5 = () => evaluate(`document.querySelector('[data-terminal-font-hint]')?.textContent?.trim() || ''`)
  for (let i = 0; i < 12; i += 1) { await wheel5(-120); await sleep(110) }
  await sleep(300)
  assert.equal(await hint5(), '20px', `放大到上界应停在 20px，实际 ${await hint5()}`)
  await wheel5(-120)
  await wheel5(-120)
  await sleep(250)
  assert.equal(await hint5(), '20px', `越上界继续滚应保持 20px，实际 ${await hint5()}`)
  for (let i = 0; i < 16; i += 1) { await wheel5(120); await sleep(110) }
  await sleep(300)
  assert.equal(await hint5(), '10px', `缩小到下界应停在 10px，实际 ${await hint5()}`)
  await wheel5(120)
  await sleep(250)
  assert.equal(await hint5(), '10px', `越下界继续滚应保持 10px，实际 ${await hint5()}`)
  // Ctrl+滚轮不得连带滚动视口：滚到回滚区，缩放前后顶部可见行不变
  for (let i = 0; i < 6; i += 1) { await wheel5(-120, false); await sleep(90) }
  await sleep(250)
  const topVisible = () => evaluate(`(() => { const s=document.querySelector('.xterm-screen').getBoundingClientRect(); const rows=[...document.querySelectorAll('.xterm-rows > div')]; for(const r of rows){ const rc=r.getBoundingClientRect(); if(rc.top>=s.top-2 && rc.bottom<=s.bottom+2 && (r.textContent||'').trim()) return r.textContent } return '' })()`)
  const beforeTop = await topVisible()
  assert.ok(beforeTop.trim(), '回滚状态顶部应有内容')
  await wheel5(-120, true) // Ctrl+滚轮：缩放 10→11
  await sleep(350)
  assert.equal(await hint5(), '11px', `Ctrl+滚轮应缩放到 11px，实际 ${await hint5()}`)
  assert.equal(await topVisible(), beforeTop, 'Ctrl+滚轮缩放不得连带滚动视口')
  await wheel5(120, true) // 回到 10px
  await sleep(350)
  await shot('r1-5-matrix.png')
  await evaluate(`document.querySelector('[title="滚动到底部"]')?.click();true`)
  await sleep(250)
  // 中文 IME 组合中右键粘贴：粘贴单次落位，组合结束不产生第二次写入
  await clearHost5()
  await setClip5(matToken)
  await evaluate(`(() => { const ta=document.querySelector('.xterm-helper-textarea'); ta.dispatchEvent(new CompositionEvent('compositionstart',{data:'ni'})); ta.dispatchEvent(new CompositionEvent('compositionupdate',{data:'nihao'})); return true })()`)
  await rightClick5()
  await evaluate(`(() => { const ta=document.querySelector('.xterm-helper-textarea'); ta.dispatchEvent(new CompositionEvent('compositionend',{data:'nihao'})); return true })()`)
  await sleep(400)
  assert.equal(await occLast5(matToken), 1, `IME 组合中右键粘贴应只写入一次，末行=${await lastNonEmpty()}`)
  process.stdout.write(`[5] 交互矩阵 OK（四象限右键 · Ctrl+V/Shift+V/C 单通道 · 缩放边界 20/10 · Ctrl+滚轮不滚屏 · IME 组合中粘贴）\n`)

  const errors = await evaluate('window.__r1errors || []')
  assert.deepEqual(errors, [], '终端交互期间不得出现 renderer 未处理异常')
  const shotDir = shots
  process.stdout.write(`probe-terminal-r1 passed\n截图目录：${shotDir}\n`)
  await evaluate(`window.island.quitApp(); true`).catch(() => {})
  await sleep(500)
} finally {
  cdp?.close()
  if (child.pid) spawnSync('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
}
