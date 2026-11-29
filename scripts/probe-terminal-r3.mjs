// 终端 R3 输出智能与导航探针：隔离 Electron 实例 + 真 PTY 终端，逐项验证——
//   1) OSC 8 超链接：PowerShell 写 \x1b]8;;URL… 序列 → xterm 6 内建解析 + linkHandler.hover 触发
//   2) 块时间戳 + 完整命令：hover 动作条时间片（HH:MM:SS）+ pill title（时间 · 完整命令原文）
//   3) 错误行旗标：块内含 ERROR 的行 → 行左缘琥珀旗标 decoration，hover title 显示行内容
//   4) 搜索正则开关：.* 切换（正则命中 / 坏正则降级原文并在状态里提示）
//   5) 块内搜索定位：命中所在块的 pill 琥珀高亮 + 状态「N 处命中 · M 块」，关搜索即清
//   6) 智能选中扩展：双击路径选中整路径（xterm wordSeparator 语义）+ 双击引号内选中引号内容
//   7) 宽输出折行开关：DECAWM 开/关（直写长行观察是否折行），状态栏文本切换、fit 不动
//   8) 复制块为 Markdown：```powershell 围栏（命令注释 + 输出正文）进剪贴板
//   9) 只复制上一条命令输出：悬停旧块点「复制上轮」→ 剪贴板是最近完成块的全文
//  10) Alt+单击跳块：Alt+点击块行 → 视口定位到块首
//  11) 运行中块「停止」：Start-Sleep 悬停点停止 → \x03 透传中断，会话仍可用（非杀会话）
//  12) 块导出 .txt：动作条「导出」→ save-text 通道落盘（审计实例经 AIISLAND_AUDIT_EXPORT_DIR 免弹窗）
//  13) 清屏/清回滚分离：Ctrl+L 透传 shell（清视口滚动到提示符）≠ 工具条「清空回滚」（term.clear）
// 附：块计数（视口可见/总数）、状态栏高度恒定、全程无 renderer 未处理异常。
// 截图存临时目录（打印路径，不删除）。门禁之外这不算硬门禁，供人工复核。
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync, readdirSync, readFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const profile = await mkdtemp(join(tmpdir(), 'aiisland-terminal-r3-'))
const shots = join(profile, 'shots')
const exportsDir = join(profile, 'exports')
mkdirSync(shots, { recursive: true })
mkdirSync(exportsDir, { recursive: true })
const port = 9369
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms))

const OSC8_TOKEN = 'R3OSCLINK'
const OSC8_URI = 'https://example.com/r3'
const OK_TOKEN = 'R3OK-9201'
const ERR_TOKEN = 'R3ERRLINE-4477'
const LONG_CMD_TOKEN = 'R3LONGCMD-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const DIGIT_TOKEN = 'R3DIG-42'
const BADRE_TOKEN = 'R3BADRE a[b'
const PATH_ROW_PREFIX = 'R3PATH='
const QUOTE_INNER = 'R3Q ab cd' // 短引号串：审计实例终端只有 55 列，echo 行必须整行放得下成对引号
const LAST1_TOKEN = 'R3LAST1-11'
const LAST2_TOKEN = 'R3LAST2-22'
const AFTERSTOP_TOKEN = 'R3AFTERSTOP-77'
const MD_TOKEN = 'R3MD-88'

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
  // 在 xterm 行里定位 token 的屏幕像素坐标（行必须在视口内；locateLast=取最后一个匹配行，用于取输出行而非命令回显行）
  const locate = (token) => evaluate(`(() => {
    const rows=[...document.querySelectorAll('.xterm-rows > div')]
    const hits=rows.map((r,i)=>({r,i})).filter((x)=>x.r.textContent && x.r.textContent.includes(${JSON.stringify(token)}))
    if(!hits.length) return null
    const screen=document.querySelector('.xterm-screen').getBoundingClientRect()
    const row=hits[0].r.getBoundingClientRect()
    if(row.top < screen.top - 4 || row.bottom > screen.bottom + 4) return null
    return { x: screen.left + screen.width/2, y: row.top + row.height/2, row: hits[0].i, left: screen.left }
  })()`)
  const locateLast = (token) => evaluate(`(() => {
    const rows=[...document.querySelectorAll('.xterm-rows > div')]
    const hits=rows.map((r,i)=>({r,i})).filter((x)=>x.r.textContent && x.r.textContent.includes(${JSON.stringify(token)}))
    if(!hits.length) return null
    const screen=document.querySelector('.xterm-screen').getBoundingClientRect()
    const row=hits[hits.length-1].r.getBoundingClientRect()
    if(row.top < screen.top - 4 || row.bottom > screen.bottom + 4) return null
    return { x: screen.left + screen.width/2, y: row.top + row.height/2, row: hits[hits.length-1].i, left: screen.left }
  })()`)
  const screenMetrics = () => evaluate(`(() => { const s=document.querySelector('.xterm-screen').getBoundingClientRect(); const m=document.querySelector('[data-terminal-frame]').lastElementChild.textContent.match(/(\\d+)×(\\d+)/); return { left: s.left, top: s.top, w: s.width, h: s.height, cols: m ? Number(m[1]) : 0 } })()`)
  const decoCount = () => evaluate(`document.querySelectorAll('.xterm-decoration-container .xterm-decoration').length`)
  const barVisible = () => evaluate(`(() => { const el=document.querySelector('[data-block-actions]'); return el ? { acts: [...el.querySelectorAll('[data-block-act]')].map((b)=>b.dataset.blockAct), time: el.querySelector('[data-block-time]')?.textContent || '' } : null })()`)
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
  // 面板空闲自动收起会让终端屏幕 rect 变负——鼠标交互前确保面板展开、滚动归零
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
  const hoverBlockRow = async (token, last = false) => {
    await resetScroll()
    const pos = last ? await locateLast(token) : await locate(token)
    assert.ok(pos, `应能定位可见块行 ${token}`)
    await mouse('mouseMoved', pos.x, pos.y)
    await sleep(250) // mousemove→rAF sync
    if (!(await barVisible())) {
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
  const topVisibleRow = () => evaluate(`document.querySelector('.xterm-rows > div')?.textContent?.trim() || ''`)
  const statusBarH = () => evaluate(`document.querySelector('[data-terminal-frame]')?.lastElementChild?.offsetHeight || 0`)
  // 搜索框操作：聚焦帧内唯一 input；已有内容时先 execCommand 全选（insertText 会整体替换）
  const searchType = async (text) => {
    await evaluate(`(() => { const el = document.querySelector('[data-terminal-frame] input'); el?.focus(); return Boolean(el) })()`)
    await sleep(100)
    await evaluate(`(() => { const el = document.querySelector('[data-terminal-frame] input'); if (el && el.value) document.execCommand('selectAll'); return true })()`)
    await sleep(50)
    await cdp.send('Input.insertText', { text })
    await sleep(450) // 防抖 160ms + 扫描/重画
  }
  const searchStatus = () => evaluate(`document.querySelector('[data-terminal-search-status]')?.textContent?.trim() || ''`)

  await evaluate(`window.__r3errors=[];window.addEventListener('error',(e)=>window.__r3errors.push(e.message));window.addEventListener('unhandledrejection',(e)=>window.__r3errors.push(String(e.reason)));true`)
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

  // 聚焦终端
  await focusTerm()
  const center = await evaluate(`(() => { const s=document.querySelector('.xterm-screen').getBoundingClientRect();return { x: s.x + s.width/2, y: s.y + Math.min(60, s.height/2) } })()`)
  await mouse('mouseMoved', center.x, center.y)
  await mouse('mousePressed', center.x, center.y, { button: 'left', buttons: 1, clickCount: 1 })
  await mouse('mouseReleased', center.x, center.y, { button: 'left' })
  await focusTerm()

  // 基础块：成功命令（后续时间戳/复制 MD 用）
  await typeLine(`Write-Output '${OK_TOKEN}'`)
  await sleep(700)

  // ===== [1] OSC 8 超链接：xterm 6 内建解析 + linkHandler 接线（直写验证） =====
  // 实测（build 26200）：ConPTY 会剥掉 PowerShell 输出里的 OSC 8 序列（单元 urlId 为空），
  // 所以应用内路径用 __xterm 直写同一序列验证「解析→hover→安全激活」链路本身。
  await evaluate(`(() => {
    const t = document.querySelector('[data-terminal-host] > div').__xterm
    const ESC = String.fromCharCode(27), BEL = String.fromCharCode(7)
    t.write(ESC + ']8;;${OSC8_URI}' + BEL + '${OSC8_TOKEN}' + ESC + ']8;;' + BEL + String.fromCharCode(13) + String.fromCharCode(10))
    return true
  })()`)
  await until(`document.querySelector('.xterm-rows').textContent.includes('${OSC8_TOKEN}')`, 'OSC8 链接文本上屏')
  await sleep(400)
  const linkPos = await locate(OSC8_TOKEN)
  assert.ok(linkPos, 'OSC8 链接行应在视口内')
  await mouse('mouseMoved', linkPos.x, linkPos.y)
  await sleep(350)
  await until(`document.querySelector('[data-osc8-hover]')?.getAttribute('data-osc8-hover') === '${OSC8_URI}'`, 'OSC8 hover 应命中 linkHandler（text=URI）', 4000)
  await shot('r3-1-osc8.png')
  await hoverAway()
  assert.equal(await evaluate(`document.querySelector('[data-osc8-hover]')?.getAttribute('data-osc8-hover') || ''`), '', '移开后 hover 标记应清除')
  process.stdout.write(`[1] OSC8 超链接 OK（xterm 内建解析+linkHandler 接线；注：ConPTY 剥 OSC8，PS 来源链路不可达）\n`)

  // ===== [2] 块时间戳 + pill 完整命令 + 块计数 =====
  await hoverBlockRow(OK_TOKEN)
  let bar = await barVisible()
  assert.ok(bar, '悬停块行后应浮出动作条')
  assert.ok(/^\d{2}:\d{2}:\d{2}$/.test(bar.time), `动作条应含 HH:MM:SS 时间片，实际 ${JSON.stringify(bar.time)}`)
  const pillTitle = await evaluate(`[...document.querySelectorAll('[data-block-pill]')].map((el)=>el.title||'').find((t)=>t.includes('${OK_TOKEN}')) || ''`)
  assert.ok(/^\d{2}:\d{2}:\d{2} · Write-Output/.test(pillTitle), `pill title 应含 时间 · 完整命令，实际 ${JSON.stringify(pillTitle)}`)
  const countText = await evaluate(`document.querySelector('[data-terminal-blockcount]')?.textContent?.trim() || ''`)
  assert.ok(/^\d+\/\d+ 块$/.test(countText), `状态栏应有块计数，实际 ${JSON.stringify(countText)}`)
  await hoverAway()
  assert.equal(await statusBarH(), statusH0, `状态栏高度必须恒定（${statusH0} → ${await statusBarH()}）`)
  process.stdout.write(`[2] 时间戳/完整命令/块计数 OK（时间片 ${bar.time}，pill=${JSON.stringify(pillTitle.slice(0, 34))}…，计数 ${countText}）\n`)

  // ===== [3] 错误行旗标：ERROR 行 → 行左缘琥珀旗标 + hover title 行内容 =====
  await typeLine('cmd /c echo ERROR: ' + ERR_TOKEN)
  await sleep(1000) // exit 码 + 180ms 延迟扫描
  await until(`Boolean(document.querySelector('[data-error-flag]'))`, '错误旗标 decoration 应物化')
  const flagTitle = await evaluate(`[...document.querySelectorAll('[data-error-flag]')].map((el)=>el.title||'').find((t)=>t.includes('${ERR_TOKEN}')) || ''`)
  assert.ok(flagTitle.includes(`ERROR: ${ERR_TOKEN}`), `旗标 hover title 应显示错误行内容，实际 ${JSON.stringify(flagTitle)}`)
  await shot('r3-3-errorflag.png')
  process.stdout.write(`[3] 错误行旗标 OK（title=${JSON.stringify(flagTitle.slice(0, 40))}）\n`)

  // ===== [4] 搜索正则开关：正则命中 / 坏正则降级原文并提示 =====
  await typeLine(`Write-Output '${DIGIT_TOKEN}'`)
  await typeLine(`Write-Output '${BADRE_TOKEN}'`)
  await sleep(900)
  await scrollBottom()
  await evaluate(`document.querySelector('[title^="搜索终端输出"]')?.click();true`)
  await sleep(300)
  assert.ok(await evaluate(`Boolean(document.querySelector('[data-terminal-search-regex]'))`), '应有 .* 正则开关钮')
  await searchType('R3DIG-[0-9]+') // 正则关：按原文搜索 → 找不到
  assert.equal(await searchStatus(), '未找到', `正则关时应按原文（未找到），实际 ${JSON.stringify(await searchStatus())}`)
  await evaluate(`document.querySelector('[data-terminal-search-regex]')?.click();true`)
  await sleep(600)
  assert.ok((await searchStatus()).includes('处命中'), `正则开后应命中（${JSON.stringify(await searchStatus())}）`)
  await searchType('a[b') // 未闭合字符组 = 坏正则 → 降级原文，状态提示
  const badStatus = await searchStatus()
  assert.ok(badStatus.includes('正则无效'), `坏正则应在状态里提示降级，实际 ${JSON.stringify(badStatus)}`)
  assert.ok(badStatus.includes('处命中'), `坏正则降级后仍应按原文命中，实际 ${JSON.stringify(badStatus)}`)
  await shot('r3-4-regex.png')
  process.stdout.write(`[4] 搜索正则开关 OK（正则命中 / 坏正则降级提示 ${JSON.stringify(badStatus)}）\n`)

  // ===== [5] 块内搜索定位：命中块 pill 琥珀高亮，关搜索即清 =====
  // （命中块数随前序直写 OSC8 造成的行几何浮动，断言按功能契约：状态含命中数与块数、pill 带高亮）
  await searchType('R3DIG-42') // 仍是正则模式
  const hitStatus = await searchStatus()
  assert.ok(hitStatus.includes('处命中') && hitStatus.includes('块'), `状态应含命中数与块数（${JSON.stringify(hitStatus)}）`)
  const hitPills = await evaluate(`document.querySelectorAll('[data-block-pill][data-block-hit]').length`)
  assert.ok(hitPills >= 1, `命中块 pill 应有 data-block-hit 高亮，实际 ${hitPills}`)
  await shot('r3-5-blockhit.png')
  await evaluate(`document.querySelector('[title^="关闭搜索"]')?.click();true`)
  await sleep(400)
  assert.equal(await evaluate(`document.querySelectorAll('[data-block-pill][data-block-hit]').length`), 0, '关搜索后 pill 高亮应清除')
  process.stdout.write(`[5] 块内搜索定位 OK（${JSON.stringify(hitStatus)}，关闭后高亮清空）\n`)

  // ===== [6] 智能选中扩展：双击路径整段选中；双击引号内选中引号内容 =====
  await focusTerm()
  await typeLine(`Write-Output ${PATH_ROW_PREFIX}C:\\Windows\\System32\\drivers\\etc\\hosts`)
  await sleep(700)
  await typeLine(`Write-Output '${QUOTE_INNER}'`)
  await sleep(1000)
  await scrollBottom()
  // 块 hover 动作条会吞掉落在块首行上的双击：双击期间临时关分块，结束后恢复
  await evaluate(`document.querySelector('[data-terminal-blocks]')?.dispatchEvent(new MouseEvent('click',{bubbles:true}));true`)
  await sleep(400)
  // 双击路径：输出行以 R3PATH= 开头，点在 col 12（路径字符内）
  const pathPos = await locateLast(PATH_ROW_PREFIX)
  assert.ok(pathPos, '路径输出行应在视口内')
  const metrics = await screenMetrics()
  assert.ok(metrics.cols >= 40, `应能读到列宽（${metrics.cols}）`)
  const pathX = pathPos.left + 13 * (metrics.w / Math.max(1, metrics.cols))
  await mouse('mouseMoved', pathX, pathPos.y)
  await mouse('mousePressed', pathX, pathPos.y, { button: 'left', buttons: 1, clickCount: 1 })
  await mouse('mouseReleased', pathX, pathPos.y, { button: 'left', clickCount: 1 })
  await sleep(60)
  await mouse('mousePressed', pathX, pathPos.y, { button: 'left', buttons: 1, clickCount: 2 })
  await mouse('mouseReleased', pathX, pathPos.y, { button: 'left', clickCount: 2 })
  await sleep(400)
  const pathSel = await clipboard()
  assert.ok(pathSel.includes('System32\\drivers\\etc\\hosts'), `双击路径应选中整路径，实际 ${JSON.stringify(pathSel.slice(0, 80))}`)
  // 双击引号内：命令回显行含成对单引号，点在引号内容区中段（行中心可能落在引号外）
  const quotePos = await evaluate(`(() => {
    const rows=[...document.querySelectorAll('.xterm-rows > div')]
    const hit=rows.map((r,i)=>({t:r.textContent||'',i})).find((x)=>x.t.includes("'${QUOTE_INNER}'"))
    if(!hit) return null
    const col = hit.t.indexOf("'${QUOTE_INNER}'") + 9 // 跳过 'R3QUOTE 的中段位置
    const screen=document.querySelector('.xterm-screen').getBoundingClientRect()
    const m=document.querySelector('[data-terminal-frame]').lastElementChild.textContent.match(/(\\d+)×(\\d+)/)
    const cols = m ? Number(m[1]) : 0
    const cellW = screen.width / Math.max(1, cols)
    const row=rows[hit.i].getBoundingClientRect()
    if(row.top < screen.top - 4 || row.bottom > screen.bottom + 4) return null
    return { x: screen.left + (col + 0.5) * cellW, y: row.top + row.height/2 }
  })()`)
  assert.ok(quotePos, '引号命令回显行应在视口内')
  await mouse('mouseMoved', quotePos.x, quotePos.y)
  await mouse('mousePressed', quotePos.x, quotePos.y, { button: 'left', buttons: 1, clickCount: 1 })
  await mouse('mouseReleased', quotePos.x, quotePos.y, { button: 'left', clickCount: 1 })
  await sleep(60)
  await mouse('mousePressed', quotePos.x, quotePos.y, { button: 'left', buttons: 1, clickCount: 2 })
  await mouse('mouseReleased', quotePos.x, quotePos.y, { button: 'left', clickCount: 2 })
  await sleep(400)
  const quoteSel = (await clipboard())?.trim()
  assert.equal(quoteSel, QUOTE_INNER, `双击引号内应选中整段引号内容（不含引号），实际 ${JSON.stringify(quoteSel)}`)
  // 恢复分块开关
  await evaluate(`document.querySelector('[data-terminal-blocks]')?.dispatchEvent(new MouseEvent('click',{bubbles:true}));true`)
  await sleep(500)
  await shot('r3-6-smartselect.png')
  process.stdout.write(`[6] 智能选中 OK（路径 ${JSON.stringify(pathSel.slice(0, 30))}… / 引号内容 ${JSON.stringify(quoteSel)}）\n`)

  // ===== [7] 宽输出折行开关：DECAWM 开/关（直写长行观察折行），fit 不动 =====
  await focusTerm()
  await evaluate(`(() => { document.querySelector('[data-terminal-host] > div').__xterm.write('R3WRAPON-' + 'y'.repeat(220) + '\\r\\n'); return true })()`)
  await sleep(400)
  const wrapOnNext = await evaluate(`(() => { const rows=[...document.querySelectorAll('.xterm-rows > div')]; const i=rows.findIndex((r)=>(r.textContent||'').includes('R3WRAPON-')); return i >= 0 && i + 1 < rows.length ? (rows[i+1].textContent || '').trimStart().slice(0, 3) : 'MISS' })()`)
  assert.ok(wrapOnNext.startsWith('yyy'), `折行开：长行应折到下一行（下一行开头 ${JSON.stringify(wrapOnNext)}）`)
  await evaluate(`document.querySelector('[data-terminal-wrap]')?.dispatchEvent(new MouseEvent('click',{bubbles:true}));true`)
  await sleep(300)
  assert.equal(await evaluate(`document.querySelector('[data-terminal-wrap]')?.textContent?.trim()`), '折行 关', '点击后折行开关应变为关')
  await focusTerm()
  await evaluate(`(() => { document.querySelector('[data-terminal-host] > div').__xterm.write('R3WRAPOFF-' + 'z'.repeat(220) + '\\r\\n'); return true })()`)
  await sleep(400)
  const wrapOffNext = await evaluate(`(() => { const rows=[...document.querySelectorAll('.xterm-rows > div')]; const i=rows.findIndex((r)=>(r.textContent||'').includes('R3WRAPOFF-')); return i >= 0 && i + 1 < rows.length ? (rows[i+1].textContent || '').trimStart().slice(0, 3) : 'EOF' })()`)
  assert.ok(!wrapOffNext.startsWith('zzz'), `折行关：超列宽字符应钳在行内（下一行开头 ${JSON.stringify(wrapOffNext)}）`)
  assert.equal(await statusBarH(), statusH0, `折行开关切换后状态栏高度应恒定`)
  await evaluate(`document.querySelector('[data-terminal-wrap]')?.dispatchEvent(new MouseEvent('click',{bubbles:true}));true`)
  await sleep(300)
  assert.equal(await evaluate(`document.querySelector('[data-terminal-wrap]')?.textContent?.trim()`), '折行 开', '应恢复折行开（会话态还原）')
  await shot('r3-7-wrap.png')
  process.stdout.write(`[7] 折行开关 OK（开→${JSON.stringify(wrapOnNext)} / 关→${JSON.stringify(wrapOffNext)}，状态栏高度恒定）\n`)

  // ===== [8] 复制块为 Markdown：```powershell 围栏 =====
  await focusTerm()
  await scrollBottom()
  await typeLine(`Write-Output '${MD_TOKEN}'`)
  await sleep(900)
  await hoverBlockRow(MD_TOKEN)
  assert.ok((await barVisible())?.acts.includes('md'), '动作条应有 复制 MD')
  await clickAct('md')
  const mdText = await clipboard()
  assert.ok(mdText.startsWith('```powershell\n# Write-Output'), 'MD 应以 powershell 围栏 + 命令注释开头，实际 ' + JSON.stringify(mdText.slice(0, 44)))
  assert.ok(mdText.includes(MD_TOKEN) && mdText.endsWith('```'), 'MD 应含块文本并以围栏收尾')
  process.stdout.write(`[8] 复制块 Markdown OK（${JSON.stringify(mdText.slice(0, 40))}…）\n`)

  // ===== [9] 只复制上一条命令输出：悬停旧块 → 剪贴板是最近完成块全文 =====
  await focusTerm()
  await typeLine(`Write-Output '${LAST1_TOKEN}'`)
  await sleep(700)
  await typeLine(`Write-Output '${LAST2_TOKEN}'`)
  await sleep(900)
  await scrollBottom()
  await hoverBlockRow(LAST1_TOKEN) // 悬停较旧的块
  assert.ok((await barVisible()).acts.includes('last'), '动作条应有 复制上轮')
  await clickAct('last')
  const lastText = await clipboard()
  assert.ok(lastText.includes(LAST2_TOKEN), `应复制最近完成块（含 ${LAST2_TOKEN}）`)
  assert.ok(!lastText.includes(LAST1_TOKEN), `不应带更早块的内容（${LAST1_TOKEN}）`)
  process.stdout.write(`[9] 复制上轮输出 OK（剪贴板含 ${LAST2_TOKEN}，不含 ${LAST1_TOKEN}）\n`)

  // ===== [10] Alt+单击跳块：点击块行 → 定位块首 =====
  // 点在较早块的输出行（末块块首受滚动钳制到不了视口顶；hover 动作条贴块首会吞点击——
  // 收条后 move→click 零间隔连发，rAF 来不及物化动作条）
  // 先灌 14 条填充命令把缓冲垫高（缓冲太小则任何块首都越不过底部滚动钳制），再点较早块（LAST2）的输出行。
  // topBefore 在滚动前取（底部锚定的填充块行），与跳块后的 LAST2 块首必然不同。
  await focusTerm()
  for (let i = 0; i < 14; i++) {
    await typeLine(`Write-Output 'R3FILL-${i}'`)
    await sleep(350)
  }
  await scrollBottom()
  await sleep(300)
  const topBefore = await topVisibleRow()
  let altPos = await locateLast(LAST2_TOKEN)
  for (let attempt = 0; attempt < 6 && !altPos; attempt += 1) {
    await wheel(-360)
    altPos = await locateLast(LAST2_TOKEN)
  }
  assert.ok(altPos, 'Alt+点击目标块行应在视口内')
  await hoverAway()
  await mouse('mouseMoved', altPos.x, altPos.y)
  await mouse('mousePressed', altPos.x, altPos.y, { button: 'left', buttons: 1, clickCount: 1, modifiers: 1 }) // modifiers=1 → Alt
  await mouse('mouseReleased', altPos.x, altPos.y, { button: 'left', modifiers: 1 })
  await sleep(500)
  const topAfter = await topVisibleRow()
  assert.ok(topAfter.includes(LAST2_TOKEN), `Alt+单击应定位块首（顶行 ${JSON.stringify(topAfter.slice(0, 40))}）`)
  assert.notEqual(topAfter, topBefore, `视口应发生滚动（前=${JSON.stringify(topBefore.slice(0, 30))}）`)
  await shot('r3-10-altclick.png')
  process.stdout.write(`[10] Alt+单击跳块 OK（顶行 ${JSON.stringify(topBefore.slice(0, 14))} → ${JSON.stringify(topAfter.slice(0, 20))}）\n`)

  // ===== [11] 运行中块「停止」：\x03 透传中断，会话仍可用 =====
  await focusTerm()
  await scrollBottom()
  await typeLine('Start-Sleep -Seconds 9')
  await sleep(700)
  assert.ok((await evaluate(`[...document.querySelectorAll('[data-block-pill]')].some((el)=>el.textContent === '● 运行中')`)), '应有运行中块 pill')
  await hoverBlockRow('Start-Sleep -Seconds 9')
  bar = await barVisible()
  assert.ok(bar?.acts.includes('stop'), `运行中块动作条应有 停止，实际 ${JSON.stringify(bar?.acts)}`)
  await clickAct('stop')
  await until(`![...document.querySelectorAll('[data-block-pill]')].some((el)=>el.textContent === '● 运行中')`, '停止后运行中 pill 应收敛', 6000)
  await focusTerm()
  await typeLine(`Write-Output '${AFTERSTOP_TOKEN}'`)
  await until(`document.querySelector('.xterm-rows').textContent.includes('${AFTERSTOP_TOKEN}')`, '停止后会话应仍可执行命令')
  await hoverAway()
  await shot('r3-11-stop.png')
  process.stdout.write(`[11] 运行中块停止 OK（\\x03 中断 Start-Sleep，会话存活输出 ${AFTERSTOP_TOKEN}）\n`)

  // ===== [12] 块导出 .txt：走 save-text 通道（审计实例经 AIISLAND_AUDIT_EXPORT_DIR 免弹窗落盘） =====
  await scrollBottom()
  await hoverBlockRow(AFTERSTOP_TOKEN)
  assert.ok((await barVisible()).acts.includes('export'), '动作条应有 导出')
  const exportsBefore = readdirSync(exportsDir)
  await clickAct('export')
  await sleep(1200)
  const exportsAfter = readdirSync(exportsDir)
  assert.ok(exportsAfter.length > exportsBefore.length, `导出后应产生 .txt 文件（${JSON.stringify(exportsAfter)}）`)
  const exportedFile = exportsAfter.find((name) => !exportsBefore.includes(name) && name.endsWith('.txt'))
  assert.ok(exportedFile, `应导出 .txt（${JSON.stringify(exportsAfter)}）`)
  const exportedText = readFileSync(join(exportsDir, exportedFile), 'utf8')
  assert.ok(exportedText.includes(AFTERSTOP_TOKEN) && exportedText.includes('Write-Output'), '导出内容应含命令与块文本')
  await hoverAway()
  process.stdout.write(`[12] 块导出 .txt OK（${exportedFile}，${exportedText.length} 字）\n`)

  // ===== [13] 清屏/清回滚分离：Ctrl+L 透传 shell ≠ 工具条「清空回滚」（term.clear） =====
  // 用户上滚时 xterm 正确地保持视口不动（清屏只重绘 shell 屏幕=底部区域），观测须先回到底部
  await focusTerm()
  await scrollBottom()
  await sleep(300)
  // 清屏观测走缓冲层（shell 屏幕=缓冲末 19 行）：ClearScreen 后提示符重绘在屏幕首行、其下旧行被擦空。
  // DOM 顶行在擦除+重绘后存在同步滞后，不做断言依据。
  const clearState = () => evaluate(`(() => {
    const b = document.querySelector('[data-terminal-host] > div').__xterm.buffer.active
    const p = b.baseY + b.cursorY
    return JSON.stringify({
      p,
      promptAt: (b.getLine(p)?.translateToString(true) || '').trim().slice(0, 24),
      belowBlank: !(b.getLine(p + 1)?.translateToString(true) || '').trim() && !(b.getLine(p + 2)?.translateToString(true) || '').trim(),
      len: b.length
    })
  })()`)
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'l', code: 'KeyL', windowsVirtualKeyCode: 76, modifiers: 2 }) // modifiers=2 → Ctrl
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'l', code: 'KeyL', windowsVirtualKeyCode: 76, modifiers: 2 })
  await sleep(2200)
  let cleared = JSON.parse(await clearState())
  if (!(cleared.promptAt.startsWith('PS') && cleared.belowBlank)) {
    // PSReadLine 未绑 Ctrl+L 时兜底走 PTY 直写 \x0c（同一条透传语义）
    const sessionId = await evaluate(`document.querySelector('[data-terminal-host]')?.getAttribute('data-terminal-session-id')`)
    await evaluate(`window.island.ptyInput(${JSON.stringify(sessionId)}, '\\x0c');true`)
    await sleep(1800)
    cleared = JSON.parse(await clearState())
  }
  assert.ok(cleared.promptAt.startsWith('PS'), `清屏后提示符应重绘在 shell 屏幕首行（${JSON.stringify(cleared.promptAt)} @row ${cleared.p}）`)
  assert.ok(cleared.belowBlank, `清屏应擦除提示符以下的旧屏幕内容（${JSON.stringify(cleared)}）`)
  // 「清空回滚」= term.clear()：缓冲清到只剩提示符
  await evaluate(`document.querySelector('[title^="清空回滚"]')?.click();true`)
  await sleep(600)
  const rowsLeft = await evaluate(`(() => { const rows=[...document.querySelectorAll('.xterm-rows > div')]; return { total: rows.length, nonEmpty: rows.filter((r)=>(r.textContent||'').trim()).length, len: document.querySelector('.xterm-rows').textContent.trim().length } })()`)
  assert.ok(rowsLeft.len < 200 && rowsLeft.nonEmpty <= 2, `清空回滚后缓冲应只剩提示符（${JSON.stringify(rowsLeft)}）`)
  assert.equal(await statusBarH(), statusH0, `清屏链路后状态栏高度应恒定`)
  await shot('r3-13-clear.png')
  process.stdout.write(`[13] 清屏/清回滚分离 OK（Ctrl+L 透传：提示符@row ${cleared.p} 其下擦空；清空回滚后 nonEmpty=${rowsLeft.nonEmpty}）\n`)

  const finalErrors = await evaluate('window.__r3errors || []')
  assert.deepEqual(finalErrors, [], '全程不得出现 renderer 未处理异常')
  process.stdout.write(`probe-terminal-r3 passed\n截图目录：${shots}\n`)
  await evaluate(`window.island.quitApp(); true`).catch(() => {})
  await sleep(500)
} finally {
  cdp?.close()
  if (child.pid) spawnSync('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
}
