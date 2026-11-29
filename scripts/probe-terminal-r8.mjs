// 终端 R8 系统联动深化探针：隔离 Electron 实例 + 真 PTY 终端 + 真临时 git 仓库，逐项断言——
//   [1] cwd git 状态↔仓库分区同步：终端命令完成后仓库分区该卡片刷新（分支/±dirty 与磁盘事实一致）
//   [2] cwd→仓库分区定位：终端标题栏「在仓库分区定位」→ 切分区 + 卡片高亮（boxShadow 光圈）
//   [3] 会话关闭→复盘详细化：复盘条目 detail 带命令清单（关闭会话 + 命令/exit 摘要）
//   [4] 审批卡带最近输出上下文：危险命令确认闸显示「最近输出（末 3 行）」
//   [5] 终端命令接入全局命令面板：岛侧发送历史命中「终端 · <命令>」
//   [6] 命令别名：设置面板定义 gs → git status --short --branch，面板运行按展开命令执行
//   [7] 用户自定义高亮词表：词 → 块输出行旗标 decoration（data-hl-flag）
//   [8] 目录收藏：工作区面板收藏当前目录 → 列表出现 → 「打开」以该目录新开会话
//   [9] 基于历史的命令建议：草稿 'git s' → 建议条出现，Tab 采纳
//  [10] 迷你条终端池插桩：__termAmbient() 会话数/运行中命令数（截图存证）
//  [11] 错误→第二大脑插桩：AI 诊断过的失败命令同命令转成功 → 「存入第二大脑」横幅 → 确认写入
//  [12] 目录列表行点击预览：Get-ChildItem 目录行点击 → 只读浮层列出该目录内容
//  [13] 试跑只读视图插桩：__termRunView → 终端浮层只读呈现（R8-6「在终端查看」的数据通道）
//  [14] 门禁复查：状态栏/标题栏高度全程恒定；全程无 renderer 未处理异常。截图存临时目录（打印路径）。
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const profile = await mkdtemp(join(tmpdir(), 'aiisland-terminal-r8-'))
const shots = join(profile, 'shots')
const exportsDir = join(profile, 'exports')
const repo = join(profile, 'repo-r8')
mkdirSync(shots, { recursive: true })
mkdirSync(exportsDir, { recursive: true })
mkdirSync(join(repo, 'sub-r8'), { recursive: true })
writeFileSync(join(repo, 'README.md'), '# r8 probe repo\n')
writeFileSync(join(repo, 'sub-r8', 'inner.txt'), 'inner content\n')
const gitInit = spawnSync('git', ['init'], { cwd: repo, windowsHide: true })
assert.equal(gitInit.status, 0, 'git init 应成功（探针依赖本机 git）')
spawnSync('git', ['config', 'user.email', 'probe@local'], { cwd: repo, windowsHide: true })
spawnSync('git', ['config', 'user.name', 'probe'], { cwd: repo, windowsHide: true })
spawnSync('git', ['add', '-A'], { cwd: repo, windowsHide: true })
spawnSync('git', ['commit', '-m', 'init'], { cwd: repo, windowsHide: true })
const port = 9399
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

let failures = 0
try {
  const target = await waitForTarget()
  const cdp = new Cdp(target.webSocketDebuggerUrl)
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
  const termOfActive = () => `document.querySelector('[data-terminal-host] > div').__xterm`
  const bufferText = () => evaluate(`(() => { const t=${termOfActive()}; const b=t.buffer.active; let out=''; for (let i=0;i<b.length;i++) out += (b.getLine(i)?.translateToString(true)||'') + '\\n'; return out })()`)
  const untilBuffer = async (needle, label, timeout = 12000) => {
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
  const pressKey = async (key, code, vk, modifiers = 0) => {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, modifiers, windowsVirtualKeyCode: vk })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers, windowsVirtualKeyCode: vk })
    await sleep(120)
  }
  const clickButtonByText = async (rootSelector, text) => {
    const ok = await evaluate(`(() => {
      const spec = ${JSON.stringify(rootSelector)};
      const root = spec === "doc" ? document.body : document.querySelector(spec);
      if (!root) return false
      const btn=[...root.querySelectorAll('button')].find((item)=>item.textContent?.trim() === ${JSON.stringify(text)} || item.textContent?.trim().startsWith(${JSON.stringify(text)}))
      if (!btn) return false
      btn.click(); return true })()`)
    if (!ok) {
      const texts = await evaluate(`(() => ({ cmdInput: Boolean(document.querySelector('[data-terminal-workspace] input[placeholder^="输入 PowerShell 命令"]')), btns: (() => { const spec = ${JSON.stringify(rootSelector)}; const root = spec === "doc" ? document.body : document.querySelector(spec); return root ? [...root.querySelectorAll('button')].map((item) => item.textContent?.trim().slice(0, 12)).slice(0, 30) : null })() }))()`)
      console.log('DEBUG 按钮查找失败:', text, JSON.stringify(texts))
    }
    assert.ok(ok, `应能点击按钮「${text}」（${rootSelector}）`)
    await sleep(350)
  }
  const typeInSelector = async (selector, text) => {
    const focused = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.focus(); if (el.value) document.execCommand('selectAll'); return true })()`)
    assert.ok(focused, `应能聚焦 ${selector}`)
    await sleep(120)
    await cdp.send('Input.insertText', { text })
    await sleep(300)
  }
  // React 受控输入：原生 setter 写值 + input 事件（CDP insertText 对部分受控组件不稳）
  const setInputValue = async (selector, value) => {
    const ok = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(el, ${JSON.stringify(value)})
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return true })()`)
    if (!ok) {
      const dump = await evaluate(`(() => ({ inputs: [...document.querySelectorAll('input')].map((el) => el.getAttribute('placeholder') || el.getAttribute('type') || '?').slice(0, 24), ws: document.querySelectorAll('[data-terminal-workspace]').length, panel: Boolean(document.querySelector('[data-terminal-workspace]')) }))()`)
      console.log('DEBUG 输入框缺失现场:', JSON.stringify(dump))
    }
    assert.ok(ok, `应能写输入框 ${selector}`)
    await sleep(200)
  }
  const clearInput = (selector) => setInputValue(selector, '')
  const statusBarH = () => evaluate(`(() => { const f=document.querySelector('[data-terminal-frame]'); const bar=f && [...f.children].find((el)=>el.querySelector?.('[data-terminal-bar-group]')); return bar?.offsetHeight || 0 })()`)
  const titleBarH = () => evaluate(`(() => { const f=document.querySelector('[data-terminal-frame]'); return f?.firstElementChild?.offsetHeight || 0 })()`)
  const PANEL_CMD_INPUT = '[data-terminal-workspace] input[placeholder^="输入 PowerShell 命令"]'
  const panelInputHas = () => evaluate(`Boolean(document.querySelector(${JSON.stringify(PANEL_CMD_INPUT)}))`)
  const toggleToolsButton = async () => {
    await evaluate(`(() => { document.querySelector('[title^="命令工具、历史与收藏"]')?.click(); return true })()`)
    await sleep(450)
  }
  // 面板命令输入行就绪（自愈：缺失时点工具按钮重开；必须用 el.click()——React 19 不响应合成 dispatchEvent 点击）
  const ensurePanelInput = async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (await panelInputHas()) return
      await toggleToolsButton()
    }
    const st = await evaluate(`(() => ({ frame: document.querySelectorAll('[data-terminal-frame]').length, toolsBtn: document.querySelectorAll('[title^="命令工具"]').length }))()`)
    throw new Error('工具面板命令输入行未出现：' + JSON.stringify(st))
  }
  const openToolsPanel = ensurePanelInput
  // 面板命令输入行运行（走 runCommand：别名展开 + 危险命令闸 + 岛侧历史）。
  // 原子化在页面内完成 开面板 → 等输入行 → 写值 → Enter（executeCommand 成功后会 setWorkspacePanel(null)
  // 自关面板，跨 evaluate 的多步操作会被自关打断）。
  const runViaPanel = async (command) => {
    const ok = await evaluate(`(async () => {
      const sleepPage = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms))
      const sel = ${JSON.stringify(PANEL_CMD_INPUT)}
      for (let attempt = 0; attempt < 4; attempt += 1) {
        let el = document.querySelector(sel)
        if (!el) {
          document.querySelector('[title^="命令工具、历史与收藏"]')?.click()
          await sleepPage(380)
          el = document.querySelector(sel)
        }
        if (!el) continue
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
        setter.call(el, ${JSON.stringify(command)})
        el.dispatchEvent(new Event('input', { bubbles: true }))
        await sleepPage(60)
        el = document.querySelector(sel)
        if (!el) continue
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        return true
      }
      return false
    })()`)
    assert.ok(ok, `面板运行失败：${command}`)
    await sleep(150)
  }
  const switchToolView = async (label) => {
    await evaluate(`(() => { const segs=[...document.querySelectorAll('[data-terminal-workspace] button, [data-terminal-frame] button')]; const btn=segs.find((item)=>item.textContent?.trim()==${JSON.stringify(label)}); btn?.click(); return Boolean(btn) })()`)
    await sleep(300)
  }
  const errorsEmpty = () => evaluate(`(window.__r8errors||[]).length === 0`)

  // ===== 启动 =====
  await evaluate(`window.__r8errors=[];window.addEventListener('error',(e)=>window.__r8errors.push(e.message));window.addEventListener('unhandledrejection',(e)=>window.__r8errors.push(String(e.reason)));true`)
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
  const titleH0 = await titleBarH()
  assert.ok(statusH0 > 0, '状态栏应可见')

  // ===== [准备] 仓库分区收录临时仓库 =====
  assert.equal(await mainTabByText('仓库'), true, '切换到仓库分区')
  await clickButtonByText('doc', '本地')
  await typeInSelector('input[placeholder^="粘贴本地仓库路径"]', repo)
  await evaluate(`(() => { const el = document.querySelector('input[placeholder^="粘贴本地仓库路径"]'); el?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true })()`)
  await sleep(600)
  await until(`(() => { const c = document.querySelector('[data-repo-card]'); return Boolean(c) && /main|master/.test(c.textContent || '') })()`, '仓库卡片显示分支', 10000)
  const repoCardText0 = await evaluate(`document.querySelector('[data-repo-card]')?.textContent || ''`)
  assert.ok(/main|master/.test(repoCardText0), `仓库卡片应显示分支（got: ${repoCardText0.slice(0, 60)}）`)
  // 制造脏工作区：仓库分区此刻未刷新，等终端命令脉冲后来验证
  writeFileSync(join(repo, 'dirty.txt'), 'dirty\n')
  console.log('PASS 准备：仓库分区收录临时仓库并显示分支')

  // ===== [准备] 终端会话切到仓库 cwd =====
  assert.equal(await mainTabByText('终端'), true, '切回终端分区')
  await until(`Boolean(document.querySelector('[data-terminal-host] .xterm'))`, '终端宿主就绪')
  await sleep(600)
  await openToolsPanel()
  await runViaPanel(`Set-Location -LiteralPath ${JSON.stringify(repo)}`)
  await untilBuffer('repo-r8', 'cwd 提示符出现 repo-r8')
  await sleep(500)

  // ===== [1] cwd git 状态↔仓库分区同步 =====
  await sleep(8600) // 等 App 侧同 cwd 8s 脉冲节流过期（Set-Location 完成时已武装）
  await runViaPanel('git status --short --branch')
  await untilBuffer('##', 'git status 输出到达')
  await sleep(1200) // 脉冲经 App 节流后下发（repos 未挂载也持有 state，挂载即消费）
  assert.equal(await mainTabByText('仓库'), true, '切到仓库分区验证 git 同步')
  await clickButtonByText('doc', '本地')
  await until(`(() => { const c=document.querySelector('[data-repo-card]'); return c && c.textContent.includes('±1') })()`, '仓库卡片显示 ±1（终端命令触发的重查）', 15000)
  const repoCardText = await evaluate(`document.querySelector('[data-repo-card]')?.textContent || ''`)
  assert.ok(/main|master/.test(repoCardText), '卡片分支信息随脉冲刷新')
  console.log('PASS [1] cwd git 状态↔仓库分区同步（终端命令后卡片刷新出 ±1）')
  await shot('r8-1-git-sync.png')

  // ===== [2] cwd→仓库分区定位（高亮）=====
  assert.equal(await mainTabByText('终端'), true, '切回终端分区')
  await until(`Boolean(document.querySelector('[data-terminal-host] .xterm'))`, '终端宿主就绪')
  await sleep(400)
  const clickedLocate = await evaluate(`(() => { const btn=document.querySelector('[title^="在仓库分区定位"]'); btn?.click(); return Boolean(btn) })()`)
  assert.ok(clickedLocate, '定位按钮存在且可点')
  await until(`document.querySelector('[data-repo-card]') && document.querySelector('[data-repo-card]').style.boxShadow.includes('3px')`, '仓库卡片高亮光圈出现', 6000)
  console.log('PASS [2] cwd→仓库分区定位（切分区 + 卡片高亮）')
  await shot('r8-2-locate-highlight.png')

  // ===== [3] 会话→复盘详细化 =====
  assert.equal(await mainTabByText('终端'), true, '切回终端分区')
  await until(`Boolean(document.querySelector('[data-terminal-host] .xterm'))`, '终端宿主就绪')
  await sleep(400)
  await openToolsPanel()
  await runViaPanel('echo R8REVIEW-CMD')
  await untilBuffer('R8REVIEW-CMD', '复盘标记命令输出')
  await sleep(1200) // 块收敛（exit 码落历史）
  const closingId = await activeId()
  const clicked = await evaluate(`(() => { const tab=document.querySelector('[role="tab"][data-terminal-session-id="${closingId}"]'); const x=tab?.querySelector('[aria-label^="关闭标签"]'); x?.dispatchEvent(new MouseEvent('click', { bubbles: true })); return Boolean(x) })()`)
  assert.ok(clicked, '关闭标签')
  await until(`document.querySelectorAll('[role="tab"][data-terminal-session-id="${closingId}"]').length === 0`, '旧标签消失')
  await sleep(800)
  assert.equal(await mainTabByText('复盘'), true, '切到复盘分区（确认多行 detail 不破坏渲染）')
  await sleep(800)
  const reviewEntry = await evaluate(`(() => { const log = window.__termReviewLog || []; return log.find((item) => item.command.includes('关闭会话')) || null })()`)
  assert.ok(reviewEntry, '复盘留档镜像出现关闭会话条目')
  assert.ok(reviewEntry.detail.includes('R8REVIEW-CMD'), '复盘 detail 带命令清单（R8REVIEW-CMD）')
  assert.ok(/[0-9]+. echo R8REVIEW-CMD — exit 0/.test(reviewEntry.detail), `detail 为命令+exit 摘要清单（got: ${reviewEntry.detail.slice(0, 120)}）`)
  console.log('PASS [3] 会话关闭→复盘 detail 带命令清单（关闭会话 + R8REVIEW-CMD）')
  await shot('r8-3-review-detail.png')

  // ===== [准备] 新会话切回仓库 cwd（关闭后新会话 cwd 为默认）=====
  assert.equal(await mainTabByText('终端'), true, '切回终端分区')
  await until(`Boolean(document.querySelector('[data-terminal-host] .xterm'))`, '新会话宿主就绪')
  await sleep(800)
  await openToolsPanel()
  await runViaPanel(`Set-Location -LiteralPath ${JSON.stringify(repo)}`)
  await untilBuffer('repo-r8', '新会话 cwd 切到仓库')
  await sleep(400)

  // ===== [4] 审批卡带最近输出上下文 =====
  await runViaPanel('echo R8CONTEXT-OK')
  await untilBuffer('R8CONTEXT-OK', '上下文锚点输出')
  await sleep(400)
  await runViaPanel('git reset --hard')
  await until(`Boolean(document.querySelector('[data-terminal-danger-gate]'))`, '危险命令确认闸出现')
  const gateText = await evaluate(`document.querySelector('[data-terminal-danger-gate]')?.textContent || ''`)
  assert.ok(gateText.includes('内置危险命令识别'), '确认闸给命中原因')
  assert.ok(gateText.includes('最近输出'), '确认闸带最近输出标题')
  assert.ok(gateText.includes('R8CONTEXT-OK'), `确认闸带最近输出尾行（got: ${gateText.slice(0, 160)}）`)
  await clickButtonByText('[data-terminal-danger-gate]', '取消')
  await until(`!document.querySelector('[data-terminal-danger-gate]')`, '确认闸取消后消失')
  console.log('PASS [4] 审批卡带最近输出尾 3 行上下文')
  await shot('r8-4-approval-context.png')

  // ===== [5] 终端命令接入全局命令面板 =====
  // 注意必须走面板运行（recordCommand → 岛侧发送历史 sendLog）；ptySend 直写 PTY 不进历史
  await runViaPanel('echo R8PALETTE-QQ')
  await untilBuffer('R8PALETTE-QQ', '面板命中命令输出')
  await sleep(400)
  await ensurePanelOpen() // 岛自动收起会经 anyOverlay 效应关掉面板，先重新展开 + 打断隐藏计时
  await evaluate(`(() => { document.querySelector('[role="tablist"]')?.closest('[data-solid]')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); return true })()`)
  await sleep(200)
  await evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));true`)
  await until(`Boolean(document.querySelector('input[placeholder^="搜索分区 / 动作 / 主题"]'))`, '全局命令面板打开')
  await setInputValue('input[placeholder^="搜索分区 / 动作 / 主题"]', 'R8PALETTE')
  await sleep(500)
  const dbg = await evaluate(`(async () => { const sleepPage = (ms) => new Promise((r) => setTimeout(r, ms)); const sel = 'input[placeholder^="搜索分区 / 动作 / 主题"]'; const el = document.querySelector(sel); const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; setter.call(el, ''); el.dispatchEvent(new Event('input', { bubbles: true })); await sleepPage(400); const overlay = [...document.querySelectorAll('div')].find((d) => d.style?.zIndex === '210' && d.querySelector('input')); const empty = overlay ? overlay.textContent.includes('没有匹配的命令') : null; setter.call(el, 'R8PALETTE'); el.dispatchEvent(new Event('input', { bubbles: true })); await sleepPage(400); const overlay2 = [...document.querySelectorAll('div')].find((d) => d.style?.zIndex === '210' && d.querySelector('input')); return { emptyWithEmptyQuery: empty, hit: Boolean(overlay2 && overlay2.textContent.includes('终端 ·')), head2: overlay2 ? overlay2.textContent.slice(0, 260) : null } })()`)
  await until(`(() => { const rows=[...document.querySelectorAll('[style*="cursor: pointer"]')]; return rows.some((item)=>item.textContent.includes('终端 · echo R8PALETTE-QQ')) })()`, '命令面板命中终端历史命令', 6000)
  console.log('PASS [5] 全局命令面板命中终端历史命令（终端 · echo R8PALETTE-QQ）')
  await shot('r8-5-palette-hit.png')
  await evaluate(`document.querySelector('input[placeholder^="搜索分区 / 动作 / 主题"]')?.focus();true`)
  await pressKey('Escape', 'Escape', 27)
  await sleep(400)

  // ===== [6] 命令别名 =====
  // ===== [6]/[7]/[8] 面板流程原子化：开面板 → 切视图 → 填表 → 点按钮在同一页面任务内完成 =====
  const withPanel = async (pageFn) => {
    const result = await evaluate(`(async () => {
      const sleepPage = (ms) => new Promise((r) => setTimeout(r, ms))
      const setNative = (selector, value) => {
        const el = document.querySelector(selector)
        if (!el) return false
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(el, value)
        el.dispatchEvent(new Event('input', { bubbles: true }))
        return true
      }
      const clickByText = (rootSelector, text) => {
        const root = document.querySelector(rootSelector)
        const btn = root ? [...root.querySelectorAll('button')].find((item) => item.textContent?.trim() === text || item.textContent?.trim().startsWith(text)) : null
        if (!btn) return false
        btn.click()
        return true
      }
      const openPanel = async () => {
        for (let attempt = 0; attempt < 4; attempt += 1) {
          if (document.querySelector('[data-terminal-workspace] input[placeholder^="输入 PowerShell 命令"]')) return true
          document.querySelector('[title^="命令工具、历史与收藏"]')?.click()
          await sleepPage(380)
        }
        return Boolean(document.querySelector('[data-terminal-workspace] input[placeholder^="输入 PowerShell 命令"]'))
      }
      const run = async () => ${pageFn}
      if (!(await openPanel())) return { ok: false, why: 'panel-not-open' }
      try { return { ok: true, result: await run() } } catch (err) { return { ok: false, why: String(err) } }
    })()`)
    assert.ok(result && result.ok, `面板流程失败：${JSON.stringify(result)}`)
    return result.result
  }

  // ===== [6] 命令别名 =====
  const aliasAdded = await withPanel(`(async () => {
    clickByText('[data-terminal-workspace]', '设置')
    await sleepPage(250)
    setNative('[data-alias-input] input', 'gs')
    setNative('[data-alias-command-input] input', 'echo R8ALIAS-EXPANDED')
    await sleepPage(150)
    const sec = document.querySelector('[data-alias-section]')
    const btn = [...(sec?.querySelectorAll('button') || [])].find((item) => item.textContent?.includes('添加'))
    btn?.click()
    await sleepPage(300)
    return Boolean(document.querySelector('[data-alias-section]')?.textContent.includes('gs'))
  })()`)
  assert.ok(aliasAdded, '别名条目应出现')
  await switchToolView('命令')
  await runViaPanel('gs')
  await untilBuffer('R8ALIAS-EXPANDED', '别名展开后执行输出')
  console.log('PASS [6] 命令别名（gs → echo R8ALIAS-EXPANDED 面板运行展开执行）')

  // ===== [7] 用户自定义高亮词表 =====
  const hlAdded = await withPanel(`(async () => {
    clickByText('[data-terminal-workspace]', '设置')
    await sleepPage(250)
    setNative('[data-highlight-word-input] input', 'R8HLWRD')
    await sleepPage(150)
    const sec = document.querySelector('[data-highlight-words-section]')
    const btn = [...(sec?.querySelectorAll('button') || [])].find((item) => item.textContent?.includes('添加'))
    const disabled = btn?.disabled
    btn?.click()
    await sleepPage(400)
    return { chip: Boolean(document.querySelector('[data-highlight-words-section]')?.textContent.includes('R8HLWRD')), disabled, mirror: (window.__termR8?.words?.words || []).map((w) => w.word) }
  })()`)
  assert.ok(hlAdded && hlAdded.chip, `高亮词条目应出现（got: ${JSON.stringify(hlAdded)}）`)
  await switchToolView('命令')
  await runViaPanel('echo R8HLWRD-line')
  await untilBuffer('R8HLWRD-line', '高亮词测试输出')
  {
    let flags = null
    const trail = []
    for (let attempt = 0; attempt < 60; attempt += 1) {
      flags = await evaluate(`(() => ({ hl: document.querySelectorAll('[data-hl-flag]').length, deco: document.querySelectorAll('.xterm-decoration-container > *').length, containers: document.querySelectorAll('.xterm-decoration-container').length, mirror: (window.__termR8?.words?.words || []).map((item) => item.word) }))()`)
      trail.push(`t${attempt * 150}:hl${flags.hl}/d${flags.deco}/c${flags.containers}`)
      if (flags.hl >= 1) break
      await sleep(150)
    }
    console.log('TRAIL', trail.join(' '))
    assert.ok(flags && flags.hl >= 1, `高亮词行旗标未出现：${JSON.stringify(flags)}`)
  }
  console.log('PASS [7] 自定义高亮词表（词 → 输出行旗标 data-hl-flag）')
  await shot('r8-7-highlight-flag.png')

  // ===== [8] 目录收藏 =====
  const favAdded = await withPanel(`(async () => {
    clickByText('[data-terminal-workspace]', '工作区')
    await sleepPage(250)
    if (!document.querySelector('[data-cwd-favorites]')) return { step: 'fav-section' }
    const btn = [...(document.querySelector('[data-cwd-favorites]')?.querySelectorAll('button') || [])].find((item) => item.textContent?.includes('收藏当前目录'))
    if (!btn) return { step: 'fav-button' }
    btn.click()
    await sleepPage(300)
    return { step: 'done', rows: document.querySelectorAll('[data-terminal-cwd-fav-row]').length }
  })()`)
  assert.ok(favAdded && favAdded.step === 'done' && favAdded.rows >= 1, `收藏行应出现（got: ${JSON.stringify(favAdded)}）`)
  const tabsBefore = await evaluate(`document.querySelectorAll('[role="tab"][data-terminal-session-id]').length`)
  await clickButtonByText('[data-terminal-cwd-fav-row]', '打开')
  await until(`document.querySelectorAll('[role="tab"][data-terminal-session-id]').length === ${tabsBefore + 1}`, '从收藏打开新会话')
  console.log('PASS [8] 目录收藏（收藏当前目录 → 打开即新会话）')
  await shot('r8-8-cwd-favorites.png')
  await sleep(1000)

  // ===== [9] 基于历史的命令建议（原子：开面板 → 写草稿 → 等建议 → Tab 采纳 → 读值 → 清空）=====
  const suggest = await evaluate(`(async () => {
    const sleepPage = (ms) => new Promise((r) => setTimeout(r, ms))
    const sel = '[data-terminal-workspace] input[placeholder^="输入 PowerShell 命令"]'
    for (let attempt = 0; attempt < 4; attempt += 1) {
      let el = document.querySelector(sel)
      if (!el) { document.querySelector('[title^="命令工具、历史与收藏"]')?.click(); await sleepPage(380); el = document.querySelector(sel) }
      if (!el) continue
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(el, 'git s')
      el.dispatchEvent(new Event('input', { bubbles: true }))
      for (let wait = 0; wait < 20; wait++) {
        if (document.querySelectorAll('[data-terminal-suggest-item]').length >= 1) break
        await sleepPage(150)
      }
      el = document.querySelector(sel)
      el.focus()
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
      await sleepPage(120)
      const adopted = document.querySelector(sel)?.value || ''
      setter.call(el, '')
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return { adopted, suggestions: document.querySelectorAll('[data-terminal-suggest-item]').length }
    }
    return { adopted: '', suggestions: 0 }
  })()`)
  assert.ok(suggest.suggestions >= 1 && suggest.adopted.length > 4 && suggest.adopted.startsWith('git s'), `建议条 + Tab 采纳（got: ${JSON.stringify(suggest)}）`)
  const adopted = suggest.adopted
  console.log(`PASS [9] 基于历史的本地命令建议（Tab 采纳 → ${adopted}）`)
  await shot('r8-9-suggest.png')

  // ===== [10] 迷你条终端池插桩 =====
  const ambient0 = await evaluate(`window.__termAmbient ? window.__termAmbient() : null`)
  assert.ok(ambient0 && ambient0.sessions >= 1, `__termAmbient 会话数（got: ${JSON.stringify(ambient0)}）`)
  await evaluate(`${termOfActive()}.input('Write-Output R8AMBIENT; Start-Sleep -Seconds 6\\r'); true`)
  await sleep(700)
  const ambientRun = await evaluate(`window.__termAmbient ? window.__termAmbient() : null`)
  assert.ok(ambientRun && ambientRun.running >= 1, `命令运行中 running≥1（got: ${JSON.stringify(ambientRun)}）`)
  await until(`(window.__termAmbient ? window.__termAmbient().running : 1) === 0`, 'sleep 结束运行归零', 15000)
  console.log('PASS [10] 迷你条终端池快照插桩（sessions/running）')

  // ===== [11] 错误→第二大脑插桩 =====
  const failCmd = "$env:R8CODE='1'; cmd /c exit %R8CODE%"
  const okCmd = "$env:R8CODE='0'; cmd /c exit %R8CODE%"
  await evaluate(`${termOfActive()}.input(${JSON.stringify(failCmd + '\r')}); true`)
  await sleep(1200)
  const diag = await withPanel(`(async () => {
    clickByText('[data-terminal-workspace]', 'AI')
    await sleepPage(250)
    const btn = [...document.querySelectorAll('[data-terminal-workspace] button')].find((item) => item.textContent?.includes('诊断当前现场'))
    if (!btn) return 'no-diag-button'
    btn.click()
    return 'diag-started'
  })()`)
  assert.equal(diag, 'diag-started', '诊断按钮应可点（got: ' + String(diag) + '）')
  await sleep(2500) // 诊断发起（LLM 可能失败，不影响待解登记）
  await evaluate(`${termOfActive()}.input(${JSON.stringify(okCmd + '\r')}); true`)
  await until(`Boolean(document.querySelector('[data-terminal-solved-banner]'))`, '错误→成功配对横幅出现', 15000)
  console.log('PASS [11] 错误解决记录→第二大脑（配对横幅出现）')
  await shot('r8-11-second-brain.png')
  await clickButtonByText('[data-terminal-solved-banner]', '存入第二大脑')
  await until(`!document.querySelector('[data-terminal-solved-banner]')`, '确认写入后横幅消失')
  console.log('PASS [11b] 存入第二大脑确认写入（横幅消失）')

  // ===== [12] 目录列表行点击预览 =====
  await ptySend('Get-ChildItem -Force')
  await untilBuffer('sub-r8', '目录列表输出')
  await sleep(600)
  const clickAt = await evaluate(`(() => {
    const host = document.querySelector('[data-terminal-host] > div')
    const t = host && host.__xterm
    if (!t) return null
    const b = t.buffer.active
    let row = -1
    for (let r = 0; r < b.length; r++) {
      const text = b.getLine(r)?.translateToString(true) || ''
      if (/^\\s*d[a-z-]*\\s{2,}/.test(text) && text.includes('sub-r8')) { row = r; break }
    }
    if (row < 0) return null
    const screen = document.querySelector('.xterm-screen')
    const rect = screen.getBoundingClientRect()
    const cellH = rect.height / t.rows
    const cellW = rect.width / t.cols
    const vp = b.viewportY
    return { x: rect.left + 12 * cellW, y: rect.top + (row - vp + 0.5) * cellH }
  })()`)
  assert.ok(clickAt, '应能在缓冲区里找到 sub-r8 目录行并换算屏幕坐标')
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(clickAt.x), y: Math.round(clickAt.y), button: 'left', clickCount: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(clickAt.x), y: Math.round(clickAt.y), button: 'left', clickCount: 1 })
  await until(`Boolean(document.querySelector('[data-terminal-dir-preview]'))`, '目录预览浮层出现', 8000)
  const previewText = await evaluate(`document.querySelector('[data-terminal-dir-preview]')?.textContent || ''`)
  assert.ok(previewText.includes('inner.txt'), `预览列出子目录内容（got: ${previewText.slice(0, 120)}）`)
  console.log('PASS [12] 目录列表行点击 → 只读预览浮层（inner.txt）')
  await shot('r8-12-dir-preview.png')
  await evaluate(`document.querySelector('[data-terminal-dir-preview] [title="关闭预览"]')?.click();true`)
  await sleep(300)

  // ===== [13] 试跑只读视图插桩 =====
  await evaluate(`window.__termRunView('R8 试跑结论 · probe', 'R8RUNVIEW-BODY 输出摘要插桩')`)
  await until(`Boolean(document.querySelector('[data-terminal-run-view]'))`, '只读视图浮层出现')
  const runViewText = await evaluate(`document.querySelector('[data-terminal-run-view]')?.textContent || ''`)
  assert.ok(runViewText.includes('R8RUNVIEW-BODY'), '只读视图呈现摘要文本')
  console.log('PASS [13] 试跑输出只读视图（openTerminalRunView 通道）')
  await shot('r8-13-run-view.png')

  // ===== [14] 门禁复查 =====
  const statusH1 = await statusBarH()
  const titleH1 = await titleBarH()
  assert.equal(statusH1, statusH0, `状态栏高度恒定（${statusH0} → ${statusH1}）`)
  assert.equal(titleH1, titleH0, `终端标题栏高度恒定（${titleH0} → ${titleH1}）`)
  const audit = await evaluate(`window.__termAudit ? window.__termAudit() : null`)
  assert.ok(audit && audit.sessions >= 1, 'termAudit 可用')
  assert.ok(await errorsEmpty(), '全程无 renderer 未处理异常')
  console.log(`PASS [14] 门禁：状态栏 ${statusH0}px / 标题栏 ${titleH0}px 恒定，无未处理异常`)

  console.log(`\n全部通过。截图目录：${shots}`)
} catch (error) {
  failures = 1
  console.error('PROBE FAILED:', error && error.stack || error)
} finally {
  try { spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true }) } catch { /* */ }
}
process.exit(failures)
