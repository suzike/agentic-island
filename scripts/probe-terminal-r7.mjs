// 终端 R7 稳定性边界探针：隔离 Electron 实例 + 真 PTY 终端，逐项边界场景断言——
//   [1] IME 中文输入边界：组合中 PTY 输出洪泛（组合浮层不灭、未提交文本不进 PTY）、组合中切会话（浮层复位、
//       切回无幽灵浮层）、组合提交后全文恰好一次上屏（不丢字不重复）
//   [2] DPI/尺寸重适配：Emulation 设备缩放模拟 + host 尺寸变更 → fit/PTY resize 防抖收敛（resizeTimers 归零）
//   [3] 超长行：单行 100KB 无换行符输出——折行正确（逻辑行完整 10 万字符）、渲染不卡（计时断言）
//   [4] 快速 resize 压测：连续拖拽 50 次——rAF 合并 fit、PTY resize 120ms 防抖、结束收敛一致
//   [5] 多会话压力：6 会话各跑真实命令并发输出——标记互不串扰、状态栏计数正确
//   [6] ConPTY resize 边界：极小 10 列 / 极大 500 列（含渲染层极窄 fit）——PTY 与 UI 一致不崩
//   [7] 断连韧性：注入「spawn 必失败」→ 挂起会话再输入（自动重启失败）→「PTY 已断开 · 点击重连」→
//       关闭注入 → 点击重连 → 恢复
//   [8] 多行粘贴注入守卫：Ctrl+V 多行文本 → 确认弹窗（行数）→ 仅首行 / 全部粘贴 / 取消三路验证
//   [9] 危险命令拦截表：设置面板添加自定义模式 → 面板运行命中进确认闸（取消/确认两路）；直接键入命中出
//       警示横幅 + 一键中断；内置识别不受影响
//  [10] 输出响铃：shell 输出 BEL → 状态栏「响铃」角标出现后自动消失
//  [11] 二进制输出：255 个控制/扩展字符写入终端——不崩、后续输入正常
//  [12] 会话泄漏审计：反复创建/关闭会话 20 轮——渲染层 16 类容器 + 主进程 PTY 会话数全部回基线
//  [13] 僵尸进程：会话 console 内跑 ping 子进程 → 关闭标签 → 进程随 ConPTY 一起结束（tasklist 计数）
//  [14] ENV 值边界：引号特殊字符注入后原样读回；超长值提示截断上限、超限拒绝（添加钮禁用）
//  [15] 崩溃恢复精修：恢复中心出现 → 部分勾选 → 「部分恢复」明示 → 恢复所选按勾选落位
// 附：全程无 renderer 未处理异常；状态栏高度全程恒定。截图存临时目录（打印路径，不删除）。
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const profile = await mkdtemp(join(tmpdir(), 'aiisland-terminal-r7-'))
const shots = join(profile, 'shots')
const exportsDir = join(profile, 'exports')
mkdirSync(shots, { recursive: true })
mkdirSync(exportsDir, { recursive: true })
const port = 9397
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms))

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
  const until = async (expr, label, timeout = 12000) => {
    for (let attempt = 0; attempt < timeout / 100; attempt += 1) {
      if (await evaluate(expr).catch(() => false)) return
      await sleep(100)
    }
    throw new Error(`等待超时：${label}`)
  }
  const mainTabByText = (prefix) => evaluate(`(() => { const tab=[...document.querySelectorAll('[role="tab"][data-main-tab]')].find((item)=>item.textContent?.trim().startsWith(${JSON.stringify(prefix)})); tab?.click(); return Boolean(tab) })()`)
  const ensurePanelOpen = async () => {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (await evaluate(`document.querySelector('[role="tablist"]')?.closest('[data-solid]')?.style.transform.startsWith('translateY(0')`)) return
      await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'\`',ctrlKey:true,bubbles:true}));true`)
      await sleep(600)
    }
  }
  const statusBarH = () => evaluate(`(() => { const f=document.querySelector('[data-terminal-frame]'); const bar=f && [...f.children].find((el)=>el.querySelector?.('[data-terminal-bar-group]')); return bar?.offsetHeight || 0 })()`)
  const termOfActive = () => `document.querySelector('[data-terminal-host] > div').__xterm`
  const bufferText = () => evaluate(`(() => { const t=${termOfActive()}; const b=t.buffer.active; let out=''; for (let i=0;i<b.length;i++) out += (b.getLine(i)?.translateToString(true)||'') + '\\n'; return out })()`)
  // 全缓冲轮询断言：内容位置随光标走（新会话只有几行时内容在顶部而非尾部），不能按「末 N 行」读
  const untilBuffer = async (needle, label, timeout = 10000) => {
    for (let attempt = 0; attempt < timeout / 150; attempt += 1) {
      if ((await bufferText()).includes(needle)) return
      await sleep(150)
    }
    throw new Error(`等待超时：${label}`)
  }
  const activeId = () => evaluate(`document.querySelector('[data-terminal-host]')?.getAttribute('data-terminal-session-id')`)
  const ptySend = async (command) => {
    const id = await activeId()
    await evaluate(`window.island.ptyInput(${JSON.stringify(id)}, ${JSON.stringify(command + '\r')});true`)
  }
  const ptyRaw = async (data) => {
    const id = await activeId()
    await evaluate(`window.island.ptyInput(${JSON.stringify(id)}, ${JSON.stringify(data)});true`)
  }
  const focusHelper = async () => { await evaluate(`document.querySelector('.xterm-helper-textarea')?.focus({preventScroll:true});true`) }
  const typeText = async (text) => { await cdp.send('Input.insertText', { text }); await sleep(60) }
  const pressEnter = async () => {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  }
  const pressCtrlV = async () => {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'v', code: 'KeyV', modifiers: 2, windowsVirtualKeyCode: 86 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'v', code: 'KeyV', modifiers: 2, windowsVirtualKeyCode: 86 })
  }
  const clickData = async (selector) => {
    const ok = await evaluate(`(() => { const el=document.querySelector(${JSON.stringify(selector)}); if(!el) return false; el.click(); return true })()`)
    assert.ok(ok, `应能点击 ${selector}`)
    await sleep(300)
  }
  const typeInSelector = async (selector, text) => {
    const focused = await evaluate(`(() => { const el=document.querySelector(${JSON.stringify(selector)}); if(!el) return false; el.focus(); if (el.value) document.execCommand('selectAll'); return true })()`)
    assert.ok(focused, `应能聚焦 ${selector}`)
    await sleep(120)
    await cdp.send('Input.insertText', { text })
    await sleep(300)
  }
  const termAudit = () => evaluate(`window.__termAudit ? window.__termAudit() : null`)
  const procStats = () => evaluate(`window.island.debugProcessStats()`)
  const errorsEmpty = () => evaluate(`(window.__r7errors||[]).length === 0`)
  const addTab = async () => {
    const before = await evaluate(`document.querySelectorAll('[role="tab"][data-terminal-session-id]').length`)
    await evaluate(`document.querySelector('[title^="新建终端标签"]')?.click();true`)
    await until(`document.querySelectorAll('[role="tab"][data-terminal-session-id]').length === ${before + 1}`, '新标签出现')
    await sleep(800) // 挂载 effect 的 ptyEnsure 是异步 spawn，等它落地再谈关闭（防「先关后生」孤儿）
    return evaluate(`document.querySelector('[data-terminal-host]')?.getAttribute('data-terminal-session-id')`)
  }
  const closeTabById = async (id) => {
    // 关闭钮是 lucide 的 <svg>：SVGElement 没有 .click()（click 定义在 HTMLElement），用 MouseEvent 冒泡触发 React onClick
    const clicked = await evaluate(`(() => { const tab=document.querySelector('[role="tab"][data-terminal-session-id="${id}"]'); if (!tab) return 'no-tab'; const x=tab.querySelector('[aria-label^="关闭标签"]'); if (!x) return 'no-x'; x.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); return 'ok' })()`)
    if (clicked !== 'ok') throw new Error(`关闭标签失败（id=${id}）：${clicked}`)
    await until(`document.querySelectorAll('[role="tab"][data-terminal-session-id="${id}"]').length === 0`, '标签消失')
    await sleep(400)
  }
  const switchTab = async (id) => {
    await evaluate(`(() => { document.querySelector('[role="tab"][data-terminal-session-id="${id}"]')?.click(); return true })()`)
    await until(`document.querySelector('[data-terminal-host]')?.getAttribute('data-terminal-session-id') === ${JSON.stringify(id)}`, '切换会话生效')
    await sleep(350)
  }
  const pingCount = () => {
    const result = spawnSync('tasklist', ['/FI', 'IMAGENAME eq ping.exe', '/FO', 'CSV'], { windowsHide: true })
    const text = String(result.stdout || '')
    return text.split('\n').filter((line) => /"?ping\.exe"?/i.test(line)).length
  }

  await evaluate(`window.__r7errors=[];window.addEventListener('error',(e)=>window.__r7errors.push(e.message));window.addEventListener('unhandledrejection',(e)=>window.__r7errors.push(String(e.reason)));true`)
  await sleep(800)
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (await evaluate(`Boolean(document.querySelector('[role="tablist"]'))`)) break
    await sleep(100)
  }
  await ensurePanelOpen()
  assert.equal(await mainTabByText('终端'), true, '应能切换到终端分区')
  await until(`Boolean(document.querySelector('[data-terminal-host] .xterm'))`, 'xterm 宿主就绪')
  await sleep(1500)
  const statusH0 = await statusBarH()
  assert.ok(statusH0 > 0, '状态栏应可见')

  // ===== [1] IME 中文输入边界 =====
  const s1 = await activeId()
  await focusHelper()
  await cdp.send('Input.imeSetComposition', { text: '中文测试', selectionStart: 4, selectionEnd: 4 })
  await until(`Boolean(document.querySelector('[data-terminal-ime]')) && document.querySelector('[data-terminal-ime]').textContent.includes('中文测试')`, '组合浮层显示组合文本')
  // 组合中 PTY 输出洪泛：浮层不灭、文本不变，且未提交的组合串绝不进 PTY
  await ptySend('1..300 | ForEach-Object { Write-Host R7-FLOOD-$_ }')
  await sleep(1500)
  assert.equal(await evaluate(`document.querySelector('[data-terminal-ime]')?.textContent`), '中文测试', '洪泛期间组合浮层文本应保持不变')
  assert.equal((await bufferText()).includes('中文测试'), false, '未提交的组合串不得进入终端缓冲')
  // 组合中切会话：浮层复位；切回无幽灵浮层
  const s2 = await addTab()
  await until(`!document.querySelector('[data-terminal-ime]')`, '切会话后组合浮层应复位')
  await switchTab(s1)
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-terminal-ime]'))`), false, '切回原会话不得出现幽灵组合浮层')
  // 提交后全文恰好一次上屏（不丢字不重复）：看 PSReadLine 输入行（光标行）上的出现次数——
  // 不按 Enter（错误回显会重复出现命令名），只看输入行本身
  await focusHelper()
  await typeText('中文测试')
  await sleep(600)
  const cursorLine = await evaluate(`(() => { const t=${termOfActive()}; const b=t.buffer.active; return b.getLine(b.baseY + b.cursorY)?.translateToString(true) || '' })()`)
  assert.equal(cursorLine.split('中文测试').length - 1, 1, `提交文本应恰好一次出现在输入行（实际「${cursorLine.slice(0, 60)}」）`)
  await pressEnter()
  await sleep(800)
  await switchTab(s2)
  await shot('r7-1-ime.png')
  process.stdout.write(`[1] IME 边界 OK（洪泛不灭/切会话复位/提交恰一次）\n`)

  // ===== [2] DPI/尺寸重适配 + [4] 快速 resize 压测 =====
  // 先铺 onResize 计数（fit 每次改尺寸都会触发）
  await switchTab(s1)
  await evaluate(`${termOfActive()}.onResize(()=>{ window.__r7fit=(window.__r7fit||0)+1 });true`)
  // 尝试拦截 island.ptyResize 统计真正发往 PTY 的 resize 条数（contextBridge 只读时优雅降级）
  const patchResult = await evaluate(`(() => { try { const orig = window.island.ptyResize.bind(window.island); Object.defineProperty(window.island, 'ptyResize', { value: (...a) => { window.__r7pty=(window.__r7pty||0)+1; return orig(...a) }, configurable: true }); return 'patched' } catch (e) { return 'readonly' } })()`)
  const hostExpr = `document.querySelector('[data-terminal-host]')`
  const dimsCols = () => evaluate(`${termOfActive()}?.cols || 0`)
  // 连续快速拖拽 50 次（快速交替 host 高度）
  for (let i = 0; i < 50; i += 1) {
    await evaluate(`${hostExpr}.style.height = '${i % 2 === 0 ? 200 : 400}px';true`)
    await sleep(24)
  }
  await evaluate(`${hostExpr}.style.height = '';true`)
  await sleep(900) // rAF + 120ms 防抖收敛
  const fitCount = await evaluate(`window.__r7fit || 0`)
  assert.ok(fitCount >= 2, `快速 resize 应触发多次 fit 重排（实际 ${fitCount}）`)
  if (patchResult === 'patched') {
    const ptyCount = await evaluate(`window.__r7pty || 0`)
    assert.ok(ptyCount <= 6, `PTY resize 应被防抖合并（50 次拖拽实际只发 ${ptyCount} 条，≤6）`)
    process.stdout.write(`[4] 快速 resize 压测 OK（50 次拖拽 → fit ${fitCount} 次、PTY resize 仅 ${ptyCount} 条）\n`)
  } else {
    assert.equal(await termAudit().then((a) => a.resizeTimers), 0, '防抖计时器应全部收敛归零')
    process.stdout.write(`[4] 快速 resize 压测 OK（fit ${fitCount} 次；contextBridge 只读，以防抖计时器归零为证）\n`)
  }
  assert.equal(await termAudit().then((a) => a.resizeTimers), 0, '结束后防抖计时器应归零')
  assert.ok((await dimsCols()) >= 2, 'resize 后列数应有效')
  // host 尺寸变更 → fit 自适应（UI 与 PTY 同源链路）
  await evaluate(`${hostExpr}.style.height = '500px';true`)
  await sleep(700)
  await evaluate(`${hostExpr}.style.height = '';true`)
  await sleep(700)
  assert.ok((await dimsCols()) >= 2, 'fit 后列数应有效')
  // DPI 模拟（软断言：Emulation 在有头实例可能不生效，只要求不崩且尺寸保持有效）
  try {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 0, height: 0, deviceScaleFactor: 1.5, mobile: false })
    await sleep(800)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 0, height: 0, deviceScaleFactor: 0, mobile: false })
    await sleep(800)
  } catch { /* 无头/有头差异，跳过 */ }
  assert.ok((await dimsCols()) >= 2, 'DPI 模拟往返后尺寸应保持有效')
  assert.equal(await errorsEmpty(), true, 'resize/DPI 全程无未处理异常')
  process.stdout.write(`[2] DPI/尺寸重适配 OK（resolution 监听 refit + 防抖收敛 + 模拟缩放往返不崩）\n`)

  // ===== [3] 超长行：单行 100KB 无换行符 =====
  const longStart = Date.now()
  await ptySend('Write-Output ("x"*100000)')
  // 折行后 10 万字符摊在 ~1800+ 个物理行上（窄面板 ~55 列）：扫描尾部 2600 行
  await until(`(() => { const t=${termOfActive()}; const b=t.buffer.active; let n=0; for (let i=Math.max(0,b.length-2600);i<b.length;i++) n += (b.getLine(i)?.translateToString(true)||'').split('x').length-1; return n >= 100000 })()`, '10 万 x 全部上屏', 20000)
  const longMs = Date.now() - longStart
  assert.ok(longMs < 15000, `100KB 单行渲染应在 15s 内（实际 ${longMs}ms）`)
  // 折行正确性：逻辑行完整——缓冲尾部能拼出连续 100000 个 x（跨物理行拼接）
  const longOk = await evaluate(`(() => { const t=${termOfActive()}; const b=t.buffer.active; let tail=''; for (let i=Math.max(0,b.length-2600);i<b.length;i++) tail += (b.getLine(i)?.translateToString(true)||''); return tail.includes('x'.repeat(100000)) })()`)
  assert.equal(longOk, true, '折行后的逻辑行应完整保留 10 万字符（不丢列）')
  assert.equal(await errorsEmpty(), true, '超长行无异常')
  process.stdout.write(`[3] 超长行 OK（100KB 单行 ${longMs}ms 上屏、折行内容完整）\n`)

  // ===== [5] 多会话压力：6 会话并发真实输出 =====
  await switchTab(s2)
  const ids = [s1, s2]
  while (ids.length < 6) ids.push(await addTab())
  for (let i = 0; i < ids.length; i += 1) {
    await switchTab(ids[i])
    await ptySend(`Write-Output 'R7-SESS-${i}'`)
  }
  await sleep(2500)
  for (let i = 0; i < ids.length; i += 1) {
    await switchTab(ids[i])
    const text = await bufferText()
    assert.ok(text.includes(`R7-SESS-${i}`), `会话 ${i} 应有自己的输出`)
    for (let j = 0; j < ids.length; j += 1) {
      if (j === i) continue
      assert.equal(text.includes(`R7-SESS-${j}`), false, `会话 ${i} 不得串入会话 ${j} 的输出`)
    }
  }
  assert.ok((await evaluate(`document.querySelector('[data-terminal-bar-group="sessions"]')?.textContent || ''`)).includes('6 会话'), '状态栏应显示 6 会话')
  await shot('r7-5-multisession.png')
  process.stdout.write(`[5] 多会话压力 OK（6 会话并发输出零串扰）\n`)

  // ===== [6] ConPTY resize 边界：极小 10 列 / 极大 500 列 =====
  const stats0 = await procStats()
  assert.equal(stats0.ok, true, '审计实例应能读取 PTY 统计')
  await evaluate(`window.island.ptyResize(${JSON.stringify(ids[0])}, 10, 5);true`)
  await evaluate(`window.island.ptyResize(${JSON.stringify(ids[0])}, 500, 60);true`)
  await sleep(600)
  const stats1 = await procStats()
  assert.ok(stats1.ptyAliveIds.includes(ids[0]), '极值 resize 后 PTY 会话应仍存活')
  assert.equal(await errorsEmpty(), true, '极值 resize 无异常')
  // 渲染层极窄 fit：host 压到 120px → cols 落在 [2, 20) 且 PTY 同步不崩
  await switchTab(ids[0])
  await evaluate(`document.querySelector('[data-terminal-host]').style.width = '120px';true`)
  await sleep(800)
  const narrowCols = await dimsCols()
  assert.ok(narrowCols >= 2 && narrowCols < 20, `极窄 fit 列数应落在 [2,20)（实际 ${narrowCols}）`)
  await evaluate(`document.querySelector('[data-terminal-host]').style.width = '';true`)
  await sleep(800)
  await ptySend('Write-Output R7-NARROW-RECOVERED')
  await untilBuffer('R7-NARROW-RECOVERED', '极窄恢复后命令仍可执行', 8000)
  process.stdout.write(`[6] ConPTY resize 边界 OK（10 列/500 列/极窄 fit 一致不崩）\n`)

  // ===== [10] 输出响铃（BEL） =====
  await ptySend('Write-Host "`aR7-BEL-RING"')
  await until(`Boolean(document.querySelector('[data-terminal-bell]'))`, 'BEL 应触发响铃角标')
  await sleep(2600)
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-terminal-bell]'))`), false, '响铃角标应自动消失')
  process.stdout.write(`[10] 输出响铃 OK（BEL → 角标闪烁后自动消失）\n`)

  // ===== [11] 二进制输出守卫 =====
  await ptySend('Write-Output (-join [char[]](1..255))')
  await sleep(1500)
  await ptySend('Write-Output R7-BIN-OK')
  await untilBuffer('R7-BIN-OK', '二进制输出后终端仍可用', 8000)
  assert.equal(await errorsEmpty(), true, '二进制输出无异常')
  process.stdout.write(`[11] 二进制输出 OK（255 控制字符不崩、后续输入正常）\n`)

  // ===== [8] 多行粘贴注入守卫 =====
  await evaluate(`window.island.clipWriteText('R7-L1\\nR7-L2\\nR7-L3\\nR7-L4');true`)
  await sleep(300)
  const guardBtn = (label) => evaluate(`(() => { const g=document.querySelector('[data-terminal-paste-guard]'); if(!g) return false; const b=[...g.querySelectorAll('button')].find((x)=>x.textContent.includes(${JSON.stringify(label)})); b?.click(); return Boolean(b) })()`)
  // 全部粘贴路径
  await focusHelper()
  await pressCtrlV()
  await until(`Boolean(document.querySelector('[data-terminal-paste-guard]'))`, '多行粘贴应弹确认守卫')
  assert.ok((await evaluate(`document.querySelector('[data-terminal-paste-guard]').textContent`)).includes('4 行'), '守卫应列出将执行的行数')
  await shot('r7-8-paste-guard.png')
  assert.equal(await guardBtn('全部粘贴'), true, '应能点击全部粘贴')
  await until(`!document.querySelector('[data-terminal-paste-guard]')`, '全部粘贴后守卫关闭')
  await sleep(1500)
  assert.ok((await bufferText()).includes('R7-L4'), '全部粘贴应写入全部行')
  // 仅首行路径
  await pressCtrlV()
  await until(`Boolean(document.querySelector('[data-terminal-paste-guard]'))`, '守卫应再次出现')
  assert.equal(await guardBtn('仅粘贴首行'), true, '应能点击仅粘贴首行')
  await until(`!document.querySelector('[data-terminal-paste-guard]')`, '仅首行后守卫关闭')
  await sleep(1200)
  const l1Count = (await bufferText()).split('R7-L1').length - 1
  assert.ok(l1Count >= 2, `首行应再次写入（累计 ${l1Count} 次）`)
  // 取消路径
  await pressCtrlV()
  await until(`Boolean(document.querySelector('[data-terminal-paste-guard]'))`, '守卫应第三次出现')
  assert.equal(await guardBtn('取消'), true, '应能点击取消')
  await until(`!document.querySelector('[data-terminal-paste-guard]')`, '取消后守卫关闭')
  process.stdout.write(`[8] 多行粘贴守卫 OK（行数提示/全部粘贴/仅首行/取消三路）\n`)

  // ===== [9] 用户自定义危险命令拦截表 =====
  const toolsOpen = () => evaluate(`Boolean([...document.querySelectorAll('[data-solid]')].some((s)=>s.querySelector('[title="关闭面板"]') && !s.querySelector('[data-main-tab]')))`)
  const ensureToolsOpen = async () => {
    if (!(await toolsOpen())) await evaluate(`(() => { document.querySelector('[title="命令工具、历史与收藏"]')?.click(); return true })()`)
    await sleep(500)
  }
  const ensureToolsClosed = async () => {
    if (await toolsOpen()) await evaluate(`(() => { const p=[...document.querySelectorAll('[data-solid]')].reverse().find((s)=>s.querySelector('[title="关闭面板"]') && !s.querySelector('[data-main-tab]')); p?.querySelector('[title="关闭面板"]')?.click(); return true })()`)
    await sleep(400)
  }
  const toolsView = async (view) => {
    await ensureToolsOpen()
    const current = await evaluate(`Boolean(document.querySelector('[data-danger-patterns-section]'))`)
    if (view === 'settings' && !current) {
      await evaluate(`(() => { const p=[...document.querySelectorAll('[data-solid]')].reverse().find((s)=>s.querySelector('[title="关闭面板"]') && !s.querySelector('[data-main-tab]')); const b=p && [...p.querySelectorAll('button')].find((x)=>x.textContent?.trim()==='设置'); b?.click(); return true })()`)
      await until(`Boolean(document.querySelector('[data-danger-patterns-section]'))`, '设置段出现')
    }
    if (view === 'commands' && current) {
      await evaluate(`(() => { const p=[...document.querySelectorAll('[data-solid]')].reverse().find((s)=>s.querySelector('[title="关闭面板"]') && !s.querySelector('[data-main-tab]')); const b=p && [...p.querySelectorAll('button')].find((x)=>x.textContent?.trim()==='命令'); b?.click(); return true })()`)
      await until(`!document.querySelector('[data-danger-patterns-section]')`, '命令段出现')
    }
    await sleep(250)
  }
  await toolsView('settings')
  await typeInSelector('[data-danger-pattern-input] input', 'r7-fmt *')
  await evaluate(`(() => { const sec=document.querySelector('[data-danger-patterns-section]'); const b=sec && [...sec.querySelectorAll('button')].find((x)=>x.textContent.trim()==='添加'); b?.click(); return Boolean(b) })()`)
  await until(`[...document.querySelectorAll('[data-danger-patterns-section] [title="点击移除此模式"]')].some((c)=>c.textContent.trim()==='r7-fmt *')`, '自定义模式 chip 应出现')
  await until(`(async () => { const s = await window.island.loadTerminalWorkspace(); return (s.settings.dangerPatterns||[]).includes('r7-fmt *') })()`, '拦截表应持久化', 6000)
  await shot('r7-9-danger-patterns.png')
  const runViaPanel = async (command) => {
    await toolsView('commands')
    await typeInSelector('input[placeholder^="输入 PowerShell 命令"]', command)
    await evaluate(`(() => { const p=[...document.querySelectorAll('[data-solid]')].reverse().find((s)=>s.querySelector('[title="关闭面板"]') && !s.querySelector('[data-main-tab]')); const b=p && [...p.querySelectorAll('button')].find((x)=>x.textContent.trim()==='运行'); b?.click(); return Boolean(b) })()`)
    await sleep(500)
  }
  await switchTab(s1)
  await ptyRaw('\x03') // 清掉 [8] 遗留在 PSReadLine 输入行上的粘贴块，保证闸断言纯净
  await sleep(400)
  await runViaPanel('r7-fmt c:')
  await until(`Boolean(document.querySelector('[data-terminal-danger-gate]'))`, '自定义模式命中应进确认闸')
  assert.ok((await evaluate(`document.querySelector('[data-terminal-danger-gate]').textContent`)).includes('自定义危险命令模式'), '确认闸应标明自定义模式命中')
  const gateBtn = (label) => evaluate(`(() => { const g=document.querySelector('[data-terminal-danger-gate]'); const b=g && [...g.querySelectorAll('button')].find((x)=>x.textContent.trim()===${JSON.stringify(label)}); b?.click(); return Boolean(b) })()`)
  assert.equal(await gateBtn('取消'), true, '取消应关闭闸且不执行')
  await sleep(600)
  assert.equal((await bufferText()).includes('r7-fmt'), false, '取消后命令不得执行')
  // 确认路径
  await runViaPanel('r7-fmt c:')
  await until(`Boolean(document.querySelector('[data-terminal-danger-gate]'))`, '确认闸应再现')
  assert.equal(await gateBtn('确认运行'), true, '确认运行应放行')
  await untilBuffer('r7-fmt', '确认后命令应上屏', 8000)
  // 直接键入命中 → 警示横幅 + 一键中断
  await ensureToolsClosed()
  await focusHelper()
  await typeText('r7-fmt d:')
  await pressEnter()
  await until(`Boolean(document.querySelector('[data-terminal-typed-danger]'))`, '直接键入命中应出警示横幅')
  assert.ok((await evaluate(`document.querySelector('[data-terminal-typed-danger]').textContent`)).includes('r7-fmt *'), '横幅应标明命中的模式')
  assert.equal(await evaluate(`(() => { const g=document.querySelector('[data-terminal-typed-danger]'); const b=g && [...g.querySelectorAll('button')].find((x)=>x.textContent.trim()==='立即中断'); b?.click(); return Boolean(b) })()`), true, '应能一键中断')
  await until(`!document.querySelector('[data-terminal-typed-danger]')`, '中断后横幅应消失')
  // 内置识别不受影响
  await runViaPanel('format c:')
  await until(`Boolean(document.querySelector('[data-terminal-danger-gate]'))`, '内置识别应进确认闸')
  assert.ok((await evaluate(`document.querySelector('[data-terminal-danger-gate]').textContent`)).includes('内置危险命令识别'), '确认闸应标明内置识别')
  assert.equal(await gateBtn('取消'), true, '取消内置命中')
  await sleep(400)
  await ensureToolsClosed()
  await shot('r7-9-danger-gate.png')
  process.stdout.write(`[9] 危险命令拦截表 OK（自定义模式持久化/确认闸取消与放行/键入横幅+中断/内置共存）\n`)

  // ===== [14] ENV 值边界 =====
  await toolsView('settings')
  await typeInSelector('[data-env-key-input] input', 'R7_QUOTE')
  await typeInSelector('input[type="password"]', 'He said "hi" & <ok>')
  await evaluate(`(() => { const sec=document.querySelector('[data-session-default-section]'); const b=sec && [...sec.querySelectorAll('button')].find((x)=>x.textContent.trim()==='添加'); b?.click(); return Boolean(b) })()`)
  await until(`[...document.querySelectorAll('[data-session-default-section] [title*="由应用安全存储"]')].some((c)=>c.textContent.includes('· 1'))`, '含引号值应成功入配置')
  // 超长值：6500 → 提示接近上限；9000 → 拒绝（添加钮禁用）
  await typeInSelector('[data-env-key-input] input', 'R7_LONG')
  await typeInSelector('input[type="password"]', 'y'.repeat(6500))
  await until(`(document.querySelector('[data-terminal-envvalue-hint]')?.textContent || '').includes('8000')`, '接近上限应给截断提示')
  await typeInSelector('input[type="password"]', 'z'.repeat(9000))
  await until(`(document.querySelector('[data-terminal-envvalue-hint]')?.textContent || '').includes('上限') && (() => { const sec=document.querySelector('[data-session-default-section]'); const b=sec && [...sec.querySelectorAll('button')].find((x)=>x.textContent.trim()==='添加'); return b ? b.disabled : false })()`, '超限值应拒绝（添加钮禁用）', 20000)
  // 选回 R7_QUOTE 配置 → 新会话真注入原样读回
  await evaluate(`(() => { const chips=[...document.querySelectorAll('[data-session-default-section] [title*="由应用安全存储"]')]; chips[0]?.click(); return chips.length })()`)
  await sleep(300)
  const envSession = await addTab()
  await switchTab(envSession)
  await ptySend('Write-Output "Q=$env:R7_QUOTE"')
  await untilBuffer('Q=He said', 'ENV 特殊字符值应原样注入', 8000)
  await ensureToolsClosed()
  process.stdout.write(`[14] ENV 值边界 OK（引号值原样读回/超长提示与拒绝）\n`)

  // ===== [7] 断连韧性 =====
  assert.equal(await evaluate(`window.island.debugPtyFailSpawn(true)`), true, '审计开口应可开启')
  await evaluate(`window.island.ptySuspend(${JSON.stringify(await activeId())});true`)
  await sleep(400)
  await focusHelper()
  await typeText('x')
  await pressEnter()
  await until(`Boolean(document.querySelector('[data-terminal-lost]'))`, '自动重启失败应显示断连指引')
  assert.ok((await evaluate(`document.querySelector('[data-terminal-lost]').textContent`)).includes('点击重连'), '断连文案应含重连指引')
  await shot('r7-7-lost.png')
  assert.equal(await evaluate(`window.island.debugPtyFailSpawn(false)`), true, '审计开口应可关闭')
  await clickData('[data-terminal-lost]')
  await until(`!document.querySelector('[data-terminal-lost]')`, '点击重连后断连标记应消失')
  await sleep(1200)
  await ptySend('Write-Output R7-RECONNECTED')
  await untilBuffer('R7-RECONNECTED', '重连后命令应可执行', 10000)
  process.stdout.write(`[7] 断连韧性 OK（重启失败 → 断连指引 → 点击重连恢复）\n`)

  // ===== [13] 僵尸进程清扫（跟随关闭语义） =====
  const closeLabel = await evaluate(`(() => { const x=[...document.querySelectorAll('[aria-label^="关闭标签"]')][0]; return x ? x.getAttribute('aria-label') : '' })()`)
  assert.ok(/子进程/.test(closeLabel || ''), `关闭按钮应标注子进程语义（实际 ${closeLabel}）`)
  const pingBefore = pingCount()
  await ptySend('ping -n 30 127.0.0.1')
  await sleep(1500)
  const pingDuring = pingCount()
  assert.ok(pingDuring >= pingBefore + 1, `会话内子进程应真实运行（前 ${pingBefore} → 中 ${pingDuring}）`)
  const zombieVictim = await activeId()
  await closeTabById(zombieVictim)
  await sleep(3000)
  const pingAfter = pingCount()
  assert.equal(pingAfter, pingBefore, `关闭标签应随 ConPTY 结束 console 内子进程（前 ${pingBefore} → 后 ${pingAfter}）`)
  process.stdout.write(`[13] 僵尸进程 OK（ping 子进程随会话关闭被终止，${pingBefore}→${pingDuring}→${pingAfter}）\n`)

  // ===== [15] 崩溃恢复精修（部分恢复明示） =====
  // 启动恢复是默认 prompt 档且本探针从未改过：重载后恢复中心会列出此前真实会话
  await evaluate(`location.reload();true`)
  await sleep(2500)
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (await evaluate(`Boolean(document.querySelector('[role="tablist"]'))`)) break
    await sleep(150)
  }
  await ensurePanelOpen()
  assert.equal(await mainTabByText('终端'), true, '重载后应能回到终端分区')
  await until(`Boolean(document.querySelector('[data-terminal-recovery]'))`, '重载后应出现恢复中心')
  const cardCount = await evaluate(`[...document.querySelectorAll('[data-terminal-recovery] button[type="button"]')].filter((b)=>b.querySelector('.xterm') || b.textContent.includes('条命令')).length`)
  assert.ok(cardCount >= 2, `恢复中心应列出此前会话卡片（实际 ${cardCount}）`)
  // 取消勾选一张卡片 → 部分恢复提示
  await evaluate(`(() => { const cards=[...document.querySelectorAll('[data-terminal-recovery] button[type="button"]')].filter((b)=>b.textContent.includes('条命令')); cards[cards.length - 1]?.click(); return Boolean(cards.length >= 2) })()`)
  await until(`Boolean(document.querySelector('[data-recovery-partial]'))`, '部分勾选应显示部分恢复提示')
  assert.ok((await evaluate(`document.querySelector('[data-recovery-partial]').textContent`)).includes('个会话不会恢复'), '提示应说明未恢复数量')
  await shot('r7-15-recovery.png')
  await evaluate(`(() => { const b=[...document.querySelectorAll('[data-terminal-recovery] button')].find((x)=>x.textContent.includes('恢复所选')); b?.click(); return Boolean(b) })()`)
  await until(`!document.querySelector('[data-terminal-recovery]')`, '恢复后应回到工作台')
  await sleep(1500)
  const restoredCount = await evaluate(`document.querySelectorAll('[role="tab"][data-terminal-session-id]').length`)
  assert.equal(restoredCount, cardCount - 1, `部分恢复应只落位勾选的会话（${cardCount} 张卡片去 1 → 实际 ${restoredCount}）`)
  process.stdout.write(`[15] 崩溃恢复精修 OK（恢复中心/部分恢复明示/按勾选落位 ${cardCount - 1}/${cardCount}）\n`)

  // ===== [12] 会话泄漏审计：反复创建/关闭 20 轮 =====
  await sleep(1200)
  const audit0 = await termAudit()
  const stats2 = await procStats()
  assert.ok(audit0, '应暴露 __termAudit 句柄')
  const numericKeys = Object.keys(audit0).filter((key) => typeof audit0[key] === 'number')
  for (let round = 0; round < 20; round += 1) {
    const fresh = await addTab()
    await closeTabById(fresh)
  }
  await sleep(1500)
  const audit1 = await termAudit()
  for (const key of numericKeys) assert.equal(audit1[key], audit0[key], `20 轮创建/关闭后 ${key} 应回基线（${audit0[key]} → ${audit1[key]}）`)
  const stats3 = await procStats()
  assert.equal(stats3.ptySessions, stats2.ptySessions, `主进程 PTY 会话数应回基线（${stats2.ptySessions} → ${stats3.ptySessions}）`)
  assert.equal(await errorsEmpty(), true, '泄漏审计全程无未处理异常')
  await shot('r7-12-leak-audit.png')
  process.stdout.write(`[12] 会话泄漏审计 OK（20 轮创建/关闭，${numericKeys.length} 项渲染容器 + PTY 会话数全部回基线）\n`)

  // ===== 收尾：状态栏高度恒定 + 无异常 =====
  const statusH1 = await statusBarH()
  assert.equal(statusH1, statusH0, `状态栏高度应全程恒定（${statusH0} → ${statusH1}）`)
  assert.equal(await errorsEmpty(), true, '全程无 renderer 未处理异常')
  process.stdout.write(`\nR7 探针全部通过 · 截图目录：${shots}\n`)
} catch (error) {
  process.stdout.write(`R7 探针失败：${error?.message || error}\n`)
  try {
    const dump = await cdp?.send('Runtime.evaluate', { expression: `(async () => { const id = document.querySelector('[data-terminal-host]')?.getAttribute('data-terminal-session-id'); const t=document.querySelector('[data-terminal-host]')?.querySelector(':scope > div')?.__xterm; window.island.ptyInput(id, 'Write-Output R7-ENV-DEBUG\\r'); await new Promise((r) => setTimeout(r, 2000)); let head=''; { const b=t.buffer.active; const end = b.baseY + b.cursorY + 1; for (let i=Math.max(0, end-8);i<end;i++) head += (b.getLine(i)?.translateToString(true)||'') + ' | '; } return { active: id, solid: document.querySelector('[role="tablist"]')?.closest('[data-solid]')?.style.transform || 'none', status: document.querySelector('[data-terminal-bar-group="sessions"]')?.textContent || '', errors: (window.__r7errors||[]).slice(-4), cursorRow: t.buffer.active.baseY + t.buffer.active.cursorY, bufLen: t.buffer.active.length, head: head.slice(-260) } })()`, awaitPromise: true, returnByValue: true }).catch((e) => ({ result: { value: { dumpError: String(e) } } }))
    if (dump?.result?.value) process.stdout.write(`现场：${JSON.stringify(dump.result.value)}\n`)
  } catch { /* */ }
  try {
    const data = await cdp?.send('Page.captureScreenshot', { format: 'png' }).catch(() => null)
    if (data) {
      const file = join(shots, 'r7-failure.png')
      writeFileSync(file, Buffer.from(data.data, 'base64'))
      process.stdout.write(`失败现场截图：${file}\n`)
    }
  } catch { /* */ }
  process.exitCode = 1
} finally {
  try { spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' }) } catch { /* */ }
  cdp?.close()
}
