// 误收起探针：取证并回归「鼠标在岛上操作、未离开岛，岛偶发突然收回（收起态）」。
// 用户场景：终端分区跑命令（真实 claude 轮次）时高发。假设链：收起判定只看 focusout/mousemove，
// 不看「指针是否还在岛内」与「焦点是否真的离开窗口」——终端输出洪泛重渲染把焦点元素卸载 /
// 子进程 spawn 瞬间抢激活都会产生 focusout → scheduleHide → 误收起。
//
// 用法：先 npm run build，再 node scripts/probe-collapse.mjs [--evidence | --regression]（默认两段都跑）
//   取证段：面板展开 + 鼠标停在岛内 + 终端真跑命令（含控制台窗口闪现类 spawn），
//           期间制造「焦点元素被卸载」，读 window.__collapseProbe + 主进程 blur/focus 落盘，打印触发链。
//   回归段：① focusout 且指针在岛内且焦点还在 → 不收起；② focusout 且焦点真没了（真被别的窗口抢走）
//           → 照常收起；③ 鼠标移出面板矩形 → 照常收起；④ 外部让位（terminalOpenPath）→ 照常收起；
//           ⑤ 连续 10 次终端命令 + 焦点抖动 + 指针停在岛内 → 零误收起。
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const mode = process.argv.includes('--evidence') ? 'evidence' : process.argv.includes('--regression') ? 'regression' : 'both'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const profile = await mkdtemp(join(tmpdir(), 'aiisland-collapse-'))
const mainProbeLog = join(profile, 'main-focus.log')
const port = 9421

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
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())
      const target = targets.find((item) => item.type === 'page' && item.title === 'Agentic-Island')
      if (target) return target
    } catch { /* renderer is still starting */ }
    await sleep(250)
  }
  throw new Error('等待 Electron renderer 超时')
}

const app = spawn(electron, [root, `--remote-debugging-port=${port}`], {
  cwd: root,
  env: {
    ...process.env,
    AIISLAND_SKIP_HOOKS: '1',
    AIISLAND_ALLOW_AUDIT_INSTANCE: '1',
    AIISLAND_AUDIT_USER_DATA: profile,
    AIISLAND_COLLAPSE_PROBE: '1',
    AIISLAND_COLLAPSE_PROBE_LOG: mainProbeLog
  },
  stdio: 'ignore',
  windowsHide: true
})

const readMainLog = () => {
  try { return readFileSync(mainProbeLog, 'utf8').trim().split('\n').filter(Boolean) } catch { return [] }
}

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
  const until = async (expr, label, timeout = 12000) => {
    for (let attempt = 0; attempt < timeout / 100; attempt += 1) {
      if (await evaluate(expr).catch(() => false)) return
      await sleep(100)
    }
    throw new Error(`等待超时：${label}`)
  }
  const probeEvents = () => evaluate(`(window.__collapseProbe||[]).map((e)=>e.t+' '+e.kind+' '+JSON.stringify(e))`)
  const lastRevealed = () => evaluate(`(() => { const buf=(window.__collapseProbe||[]); for (let i=buf.length-1;i>=0;i--) if (buf[i].kind==='revealed') return buf[i].value; return null })()`)
  const panelShown = async () => evaluate(`(() => { const el=document.querySelector('[role="tablist"]')?.closest('[data-solid]'); return el ? el.style.transform.startsWith('translateY(0') : false })()`)
  const waitRevealed = async (value, label) => { await until(`(() => { const buf=(window.__collapseProbe||[]); for (let i=buf.length-1;i>=0;i--) if (buf[i].kind==='revealed') return buf[i].value===${value}; return false })()`, label) }
  const clearProbe = () => evaluate(`(window.__collapseProbe||[]).length=0;true`)
  const ensurePanelOpen = async () => {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (await panelShown()) return
      await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'\`',ctrlKey:true,bubbles:true}));true`)
      await waitRevealed(true, '面板展开')
      await sleep(600)
    }
  }
  const switchTab = async (prefix) => {
    const ok = await evaluate(`(() => { const tab=[...document.querySelectorAll('[role="tab"][data-main-tab]')].find((item)=>item.textContent?.trim().startsWith(${JSON.stringify(prefix)})); tab?.click(); return Boolean(tab) })()`)
    assert.ok(ok, `应能切换到 ${prefix} 分区`)
    await sleep(600)
  }
  // 模拟「鼠标在岛内」：向面板中心派发真实坐标的 mousemove（渲染层据它更新 lastMouse/keepOpen）
  const mouseInside = async () => {
    await evaluate(`(() => { const pr=document.querySelector('[data-solid]')?.getBoundingClientRect(); if(!pr) return false;
      const x=pr.left+pr.width/2, y=Math.min(pr.top+pr.height/2, pr.bottom-40);
      window.dispatchEvent(new MouseEvent('mousemove', {clientX:x, clientY:y, bubbles:true})); return true })()`)
    await sleep(80)
  }
  const mouseOutside = async () => {
    await evaluate(`(() => { const pr=document.querySelector('[data-solid]')?.getBoundingClientRect(); if(!pr) return false;
      window.dispatchEvent(new MouseEvent('mousemove', {clientX:pr.left+pr.width/2, clientY:pr.bottom+260, bubbles:true})); return true })()`)
    await sleep(80)
  }
  // 「焦点元素被重渲染卸载」的最小忠实复现：面板内造一个按钮、程序化聚焦（不触发 :focus-visible）、再移除 → 真实 focusout
  const focusChurn = async () => {
    await evaluate(`(() => { const panel=document.querySelector('[data-solid]'); if(!panel) return false;
      const b=document.createElement('button'); b.setAttribute('data-probe-focus','1'); b.textContent='probe';
      panel.appendChild(b); b.focus(); window.__probeBtn=b; return true })()`)
    await sleep(60)
    await evaluate(`(() => { window.__probeBtn?.remove(); return true })()`)
    await sleep(30)
  }
  const activeTerminalId = () => evaluate(`document.querySelector('[data-terminal-host]')?.getAttribute('data-terminal-session-id')`)
  const ptySend = async (command) => {
    const id = await activeTerminalId()
    assert.ok(id, '应有活跃终端会话')
    await evaluate(`window.island.ptyInput(${JSON.stringify(id)}, ${JSON.stringify(command + '\r')});true`)
  }
  const untilBuffer = async (needle, label, timeout = 20000) => {
    for (let attempt = 0; attempt < timeout / 150; attempt += 1) {
      const text = await evaluate(`(() => { const t=document.querySelector('[data-terminal-host] > div').__xterm; const b=t.buffer.active; let out=''; for (let i=0;i<b.length;i++) out += (b.getLine(i)?.translateToString(true)||'') + '\\n'; return out })()`).catch(() => '')
      if (text && text.includes(needle)) return
      await sleep(150)
    }
    throw new Error(`等待超时：${label}`)
  }
  const collapseCount = (source) => evaluate(`(window.__collapseProbe||[]).filter((e)=>e.kind==='collapse'&&(!${JSON.stringify(source)}||e.source===${JSON.stringify(source)})).length`)
  const decisions = (source) => evaluate(`(window.__collapseProbe||[]).filter((e)=>e.kind==='hide-decision'&&(!${JSON.stringify(source)}||e.source===${JSON.stringify(source)})).map((e)=>JSON.stringify(e))`)

  // ===== 启动：面板展开 + 终端分区 + 真 PTY 会话 =====
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (await evaluate(`Boolean(document.querySelector('[role="tablist"]'))`)) break
    await sleep(100)
  }
  await ensurePanelOpen()
  await switchTab('终端')
  await until(`Boolean(document.querySelector('[data-terminal-host] .xterm'))`, 'xterm 宿主就绪')
  await sleep(1500) // ConPTY spawn 落地
  assert.ok(await activeTerminalId(), '终端会话应存在')
  await ptySend('echo BOOT_OK')
  await untilBuffer('BOOT_OK', '终端回显')
  await sleep(400)
  // B1/B5 的「焦点还在」前提要求岛窗口真实持有前台焦点；探针全程 CDP 驱动，必须显式激活一次
  await cdp.send('Page.bringToFront', {})
  await sleep(400)
  await mouseInside()

  const printTimeline = async (label) => {
    const events = await probeEvents()
    console.log(`---- ${label} 渲染层时间线 ----`)
    for (const line of events) console.log('  ', line)
    console.log(`---- 主进程窗口焦点日志 ----`)
    for (const line of readMainLog().slice(-12)) console.log('  ', line)
  }

  // ===== 取证段：三类触发源逐一复现 =====
  if (mode !== 'regression') {
    console.log('\n===== 取证 A1：焦点元素卸载型 focusout（指针在岛内、焦点还在）=====')
    await clearProbe()
    await mouseInside()
    const before1 = await lastRevealed()
    await focusChurn()
    await sleep(1300)
    console.log(`revealed before=${before1} after=${await lastRevealed()} focusout_collapses=${await collapseCount('focusout')}`)
    const d1 = await decisions('focusout')
    console.log('决策行:', d1.join(' | ') || '(无)')
    await printTimeline('A1')

    console.log('\n===== 取证 A2：终端真跑重 spawn 命令 + 控制台窗口闪现（激活抢夺类）=====')
    await clearProbe()
    await mouseInside()
    if (!(await lastRevealed())) { await ensurePanelOpen(); await mouseInside() }
    await ptySend("1..3 | ForEach-Object { node --version }; Start-Process cmd -ArgumentList '/c exit' -WindowStyle Minimized; Start-Sleep 1; echo SPAWN_DONE")
    await untilBuffer('SPAWN_DONE', 'spawn 命令完成')
    await sleep(1500)
    console.log(`revealed=${await lastRevealed()} collapses=${await collapseCount()}`)
    await printTimeline('A2')
    console.log('主进程 blur/focus 全量：', readMainLog().join(' | ') || '(无)')
    if (mode === 'evidence') {
      console.log('\n取证段结束（仅打印，不设断言）。')
    }
  }

  // ===== 回归段 =====
  if (mode !== 'evidence') {
    console.log('\n===== 回归 B1：focusout + 指针在岛内 + 焦点还在 → 绝不收起 =====')
    await clearProbe()
    await cdp.send('Page.bringToFront', {})
    await sleep(400)
    assert.equal(await evaluate('document.hasFocus()'), true, 'B1 前提不满足：岛窗口未持有前台焦点（先点一下岛窗口再跑探针）')
    await ensurePanelOpen(); await mouseInside()
    await focusChurn()
    await sleep(1400)
    assert.equal(await collapseCount('focusout'), 0, 'B1 失败：指针在岛内且焦点还在时发生 focusout 收起')
    assert.equal(await lastRevealed(), true, 'B1 失败：面板应保持展开')

    console.log('===== 回归 B2：focusout + 焦点真被别的窗口夺走 → 照常收起 =====')
    await clearProbe()
    await mouseInside()
    await cdp.send('Page.bringToFront', {})
    await sleep(400)
    // 先给面板一个已聚焦元素（真实 deactivated 时才会产生 focusout）
    await evaluate(`(() => { const panel=document.querySelector('[data-solid]'); const b=document.createElement('button'); b.setAttribute('data-probe-focus','1'); panel.appendChild(b); b.focus(); window.__probeBtn2=b; return true })()`)
    await sleep(200)
    const helperPath = join(profile, 'helper.cjs')
    writeFileSync(helperPath, `const {app,BrowserWindow}=require('electron');app.disableHardwareAcceleration();app.whenReady().then(()=>{const w=new BrowserWindow({width:320,height:200,x:60,y:420});w.loadURL('data:text/html,<h1>probe-helper</h1>');w.show()})`)
    const helper = spawn(electron, [helperPath], { env: { ...process.env, AIISLAND_SKIP_HOOKS: '1' }, stdio: 'ignore', windowsHide: false })
    // helper 窗口弹出抢走前台
    let focusGoneDecision = null
    for (let attempt = 0; attempt < 60; attempt += 1) {
      focusGoneDecision = await evaluate(`(window.__collapseProbe||[]).filter((e)=>e.kind==='hide-decision'&&e.source==='focusout').map((e)=>e.focusGone).pop() ?? null`)
      if (focusGoneDecision === true) break
      await sleep(150)
    }
    assert.equal(focusGoneDecision, true, 'B2 失败：真实前台切换应产生 focusGone=true 的收起决策')
    await until(`(() => { const buf=(window.__collapseProbe||[]); for (let i=buf.length-1;i>=0;i--) if (buf[i].kind==='collapse'&&buf[i].source==='focusout') return true; return false })()`, 'B2 focusout 收起')
    try { spawnSync('taskkill', ['/pid', String(helper.pid), '/t', '/f'], { windowsHide: true }) } catch { /* */ }

    console.log('===== 回归 B3：鼠标移出面板矩形 → 照常自动收起 =====')
    await clearProbe()
    await ensurePanelOpen(); await mouseInside(); await sleep(200)
    await mouseOutside()
    await until(`(() => { const buf=(window.__collapseProbe||[]); for (let i=buf.length-1;i>=0;i--) if (buf[i].kind==='collapse'&&buf[i].source==='move') return true; return false })()`, 'B3 move 收起')
    assert.equal(await lastRevealed(), false, 'B3 失败：鼠标移出后面板应收起')

    console.log('===== 回归 B4：外部让位（terminalOpenPath → external-yield）→ 照常收起 =====')
    await clearProbe()
    await ensurePanelOpen(); await sleep(300)
    await evaluate(`window.island.terminalOpenPath('E:\\\\__nonexistent__collapse_probe__');true`)
    await until(`(() => { const buf=(window.__collapseProbe||[]); for (let i=buf.length-1;i>=0;i--) if (buf[i].kind==='collapse'&&buf[i].source==='external-yield') return true; return false })()`, 'B4 external-yield 收起')

    console.log('===== 回归 B5：连续 10 次终端命令 + 焦点抖动 + 指针停在岛内 → 零误收起 =====')
    await clearProbe()
    await cdp.send('Page.bringToFront', {})
    await sleep(400)
    assert.equal(await evaluate('document.hasFocus()'), true, 'B5 前提不满足：岛窗口未持有前台焦点（先点一下岛窗口再跑探针）')
    await ensurePanelOpen(); await sleep(300)
    for (let i = 1; i <= 10; i += 1) {
      await mouseInside()
      await ptySend(`echo ROUND_${i}; node --version; Start-Sleep 1; echo ROUND_${i}_DONE`)
      await untilBuffer(`ROUND_${i}_DONE`, `第 ${i} 轮命令完成`)
      await focusChurn() // 命令进行中/结束后焦点元素被卸载（用户场景的焦点抖动）
      await mouseInside()
      await sleep(350)
    }
    await sleep(1200)
    assert.equal(await collapseCount('focusout'), 0, 'B5 失败：连续命令期间发生 focusout 误收起')
    assert.equal(await lastRevealed(), true, 'B5 失败：连续命令期间面板被收回')
    console.log(`B5 通过：10 轮命令 + 焦点抖动，误收起 0 次；revealed=${await lastRevealed()}`)

    const errs = await evaluate(`(window.__collapseProbe||[]).length`)
    console.log(`\n回归段全部通过（探针事件 ${errs} 条）。`)
  }
  console.log('PROBE_OK')
} catch (error) {
  console.error('PROBE_FAIL:', error.message)
  try {
    const events = await evaluate(`(window.__collapseProbe||[]).map((e)=>e.t+' '+e.kind+' '+JSON.stringify(e))`)
    console.error('渲染层时间线（末 60 条）:')
    for (const line of events.slice(-60)) console.error('  ', line)
    console.error('主进程焦点日志:')
    for (const line of readMainLog().slice(-20)) console.error('  ', line)
  } catch { /* instance may be gone */ }
  process.exitCode = 1
} finally {
  try { spawnSync('taskkill', ['/pid', String(app.pid), '/t', '/f'], { windowsHide: true }) } catch { /* */ }
  await sleep(600)
  try { rmSync(profile, { recursive: true, force: true }) } catch { /* 留存亦无妨 */ }
}
