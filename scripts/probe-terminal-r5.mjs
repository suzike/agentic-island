// 终端 R5 外观与设置探针：隔离 Electron 实例 + 真 PTY 终端，逐项验证——
//   1) 配色预设 ×4：岛默认/One Dark/Dracula/Solarized 切换即时生效（xterm theme 色值断言）
//   2) 跟随岛主题：开关开启后背景/前景从 --th 派生；改 --th 色相实时跟随；关闭回预设
//   3) 设置面板全控件：背景淡色/最小对比度/亮色加粗/光标样式+闪烁/字号/回滚行数/字体族/交互开关
//   4) 持久化：改「启动恢复=自动」后 reload，外观设置与会话一起恢复（theme 色值 + 面板选中态）
//   5) 每项目偏好：cwd 为键记录 preset（loadTerminalWorkspace().projectPrefs 断言）
//   6) 会话环境变量：键名校验（非法/PATH 类追加语义提示）+ 新会话真注入（$env:PATH 尾部含追加目录）
//   7) 默认启动目录：存在/不存在校验徽标 + defaultCwd 持久化
//   8) 默认 Profile：切换 CMD 持久化（loadTerminalWorkspace().settings.defaultProfile）
//   9) 设置导出/导入：导出 JSON 落盘（审计免弹窗目录）→ 改预设后经剪贴板导入生效；坏 JSON 拒绝
//  10) IME 组合视觉：compositionstart/update → 光标处高亮浮层显示组合文本；compositionend 隐藏
//  11) 状态栏五段分组（hairline 分隔）+ 全程高度恒定
// 附：全程无 renderer 未处理异常。截图存临时目录（打印路径，不删除）。
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync, readdirSync, readFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const profile = await mkdtemp(join(tmpdir(), 'aiisland-terminal-r5-'))
const shots = join(profile, 'shots')
const exportsDir = join(profile, 'exports')
mkdirSync(shots, { recursive: true })
mkdirSync(exportsDir, { recursive: true })
const port = 9389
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
  const until = async (expr, label, timeout = 8000) => {
    for (let attempt = 0; attempt < timeout / 100; attempt += 1) {
      if (await evaluate(expr).catch(() => false)) return
      await sleep(100)
    }
    throw new Error(`等待超时：${label}`)
  }
  const mainTabByText = (prefix) => evaluate(`(() => { const tab=[...document.querySelectorAll('[role="tab"][data-main-tab]')].find((item)=>item.textContent?.trim().startsWith(${JSON.stringify(prefix)})); tab?.click(); return Boolean(tab) })()`)
  const ensurePanelOpen = async () => {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (await evaluate(`document.querySelector('[role="tablist"]')?.closest('[data-solid]')?.style.transform.startsWith('translateY(0')`)) break
      await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'\`',ctrlKey:true,bubbles:true}));true`)
      await sleep(600)
    }
  }
  const statusBarH = () => evaluate(`(() => { const f=document.querySelector('[data-terminal-frame]'); const bar=f && [...f.children].find((el)=>el.querySelector?.('[data-terminal-bar-group]')); return bar?.offsetHeight || 0 })()`)
  const rowsText = () => evaluate(`document.querySelector('.xterm-rows')?.textContent || ''`)
  const termOption = (name) => evaluate(`document.querySelector('[data-terminal-host] > div').__xterm?.options?.[${JSON.stringify(name)}]`)
  const openTools = async () => {
    await evaluate(`document.querySelector('[title="命令工具、历史与收藏"]')?.click();true`)
    await sleep(400)
  }
  // 终端工具浮层的准确定位：主面板也是 [data-solid] 且包含一切（含主分区导航），
  // 必须从内向外找、并排除含主导航的容器——否则『设置』会命中主分区 tab
  const toolsPanelExpr = `(() => [...document.querySelectorAll('[data-solid]')].reverse().find((s)=>s.querySelector('[title="关闭面板"]') && (s.textContent.includes('PowerShell 工具') || s.querySelector('[data-appearance-section]')) && !s.querySelector('[data-main-tab]')) || null)()`
  const closeTools = async () => {
    await evaluate(`(() => { const panel=${toolsPanelExpr}; panel?.querySelector('[title="关闭面板"]')?.click(); return Boolean(panel) })()`)
    await sleep(300)
  }
  const openSettingsView = async () => {
    await openTools()
    await until(`(() => { const p=${toolsPanelExpr}; return Boolean(p && [...p.querySelectorAll('button')].some((b)=>b.textContent?.trim()==='设置')) })()`, '工具面板出现「设置」分段')
    await evaluate(`(() => { const p=${toolsPanelExpr}; const b=[...p.querySelectorAll('button')].find((x)=>x.textContent?.trim()==='设置'); b?.click(); return true })()`)
    await until(`Boolean(document.querySelector('[data-appearance-section]'))`, '外观设置段挂载')
    await sleep(250)
  }
  const clickDataButton = async (selector) => {
    const ok = await evaluate(`(() => { const wrap=document.querySelector(${JSON.stringify(selector)}); const btn=wrap && (wrap.matches('button') ? wrap : wrap.querySelector('button')); if(!btn) return false; btn.click(); return true })()`)
    assert.ok(ok, `应能点击 ${selector}`)
    await sleep(350)
  }
  const typeInSelector = async (selector, text) => {
    const focused = await evaluate(`(() => { const el=document.querySelector(${JSON.stringify(selector)}); if(!el) return false; el.focus(); return true })()`)
    assert.ok(focused, `应能聚焦 ${selector}`)
    await sleep(120)
    await evaluate(`(() => { const el=document.querySelector(${JSON.stringify(selector)}); if (el && el.value) document.execCommand('selectAll'); return true })()`)
    await cdp.send('Input.insertText', { text })
    await sleep(300)
  }
  const xtermBg = () => termOption('theme').then((theme) => theme?.background)
  const xtermFg = () => termOption('theme').then((theme) => theme?.foreground)
  const persistedWorkspace = () => evaluate(`(async () => { const s = await window.island.loadTerminalWorkspace(); return { preset: s.settings.appearance.preset, bgOpacity: s.settings.appearance.bgOpacity, scrollback: s.settings.appearance.scrollback, cursorStyle: s.settings.appearance.cursorStyle, minContrast: s.settings.appearance.minContrast, defaultProfile: s.settings.defaultProfile, defaultCwd: s.settings.defaultCwd, projectPrefs: s.projectPrefs } })()`)

  await evaluate(`window.__r5errors=[];window.addEventListener('error',(e)=>window.__r5errors.push(e.message));window.addEventListener('unhandledrejection',(e)=>window.__r5errors.push(String(e.reason)));true`)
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
  assert.equal(await evaluate(`document.querySelectorAll('[data-terminal-bar-group]').length`), 5, '状态栏应有五段分组')
  assert.equal(await evaluate(`document.querySelectorAll('[data-terminal-bar-sep]').length`), 4, '五段之间应有 4 条 hairline 分隔')

  // 先跑一条命令建立会话 cwd（每项目偏好按 cwd 记录）
  await evaluate(`document.querySelector('.xterm-helper-textarea')?.focus({preventScroll:true});true`)
  await cdp.send('Input.insertText', { text: `Write-Output 'R5-BOOT'` })
  await sleep(60)
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await sleep(900)
  assert.ok((await rowsText()).includes('R5-BOOT'), '基础命令应上屏')

  // ===== [1] 配色预设 ×4：切换即时生效 =====
  await openSettingsView()
  assert.equal(await xtermBg(), 'rgba(0,0,0,0)', '初始应为岛默认（背景透明）')
  await clickDataButton('[data-terminal-preset="dracula"]')
  await until(`document.querySelector('[data-terminal-host] > div').__xterm?.options?.theme?.background === '#282a36'`, 'Dracula 背景即时生效')
  await clickDataButton('[data-terminal-preset="solarized"]')
  await until(`document.querySelector('[data-terminal-host] > div').__xterm?.options?.theme?.background === '#002b36'`, 'Solarized 背景即时生效')
  await clickDataButton('[data-terminal-preset="onedark"]')
  await until(`document.querySelector('[data-terminal-host] > div').__xterm?.options?.theme?.background === '#282c34'`, 'One Dark 背景即时生效')
  await clickDataButton('[data-terminal-preset="island"]')
  await until(`document.querySelector('[data-terminal-host] > div').__xterm?.options?.theme?.background === 'rgba(0,0,0,0)'`, '岛默认背景即时生效')
  await shot('r5-1-presets.png')
  // 探针选定 Dracula 作为后续步骤的基底（也写入项目偏好）
  await clickDataButton('[data-terminal-preset="dracula"]')
  await until(`document.querySelector('[data-terminal-host] > div').__xterm?.options?.theme?.background === '#282a36'`, '回到 Dracula')
  process.stdout.write(`[1] 配色预设 ×4 OK（岛默认/One Dark/Dracula/Solarized 色值即时生效）\n`)

  // ===== [2] 跟随岛主题：--th 派生 + 实时跟随 + 关闭回预设 =====
  const presetBg = await xtermBg()
  const cursorBeforeHue = await termOption('theme').then((theme) => theme?.cursor)
  await clickDataButton('[data-terminal-follow-theme]')
  await until(`(document.querySelector('[data-terminal-host] > div').__xterm?.options?.theme?.background || '') !== ${JSON.stringify(presetBg)}`, '跟随岛主题后背景应偏离预设')
  const followBg1 = await xtermBg()
  const followFg1 = await xtermFg()
  assert.ok(!/^#282a36$/i.test(followBg1 || ''), `派生背景不应等于 Dracula 预设（实际 ${followBg1}）`)
  // 改 --th 色相 → 实时跟随（MutationObserver → 重新派生，强调色随色相漂移）
  const originalTh = await evaluate(`document.documentElement.style.getPropertyValue('--th') || getComputedStyle(document.documentElement).getPropertyValue('--th').trim()`)
  await evaluate(`document.documentElement.style.setProperty('--th','300');true`)
  await until(`(document.querySelector('[data-terminal-host] > div').__xterm?.options?.theme?.cursor || '') !== ${JSON.stringify(cursorBeforeHue)}`, '改 --th 后光标强调色应实时重派生')
  const followBg2 = await xtermBg()
  await evaluate(originalTh ? `document.documentElement.style.setProperty('--th',${JSON.stringify(originalTh)});true` : `document.documentElement.style.removeProperty('--th');true`)
  await until(`(document.querySelector('[data-terminal-host] > div').__xterm?.options?.theme?.background || '') === ${JSON.stringify(followBg1)}`, '还原 --th 后背景应复原')
  const followBg3 = await xtermBg()
  assert.notEqual(followBg1, followBg2, '色相 168→300 背景应漂移')
  assert.equal(followBg3, followBg1, '还原 --th 后背景应复原')
  // 派生前景 vs 派生背景的实际对比度（用纯逻辑同款算法在页内复算）
  const pageContrast = await evaluate(`(() => {
    const parse=(v)=>{const m=/^#([0-9a-f]{6})$/i.exec(v); if(m) return {r:parseInt(m[1].slice(0,2),16),g:parseInt(m[1].slice(2,4),16),b:parseInt(m[1].slice(4,6),16),a:1}; const f=/^rgba?\\(([\\d.]+),\\s*([\\d.]+),\\s*([\\d.]+)(?:,\\s*([\\d.]+))?\\)$/i.exec(v); if(!f) return null; return {r:+f[1],g:+f[2],b:+f[3],a:f[4]===undefined?1:+f[4]}};
    const lum=(c)=>{const s=(x)=>{const v=Math.max(0,Math.min(255,x))/255; return v<=0.03928? v/12.92 : ((v+0.055)/1.055)**2.4}; return 0.2126*s(c.r)+0.7152*s(c.g)+0.0722*s(c.b)};
    const th=document.querySelector('[data-terminal-host] > div').__xterm.options.theme
    const bg=parse(th.background), bd={r:16,g:20,b:26,a:1}, a=bg.a
    const bgSolid={r:bg.r*a+bd.r*(1-a),g:bg.g*a+bd.g*(1-a),b:bg.b*a+bd.b*(1-a),a:1}
    const fg=parse(th.foreground)
    const la=lum(fg), lb=lum(bgSolid)
    return Math.round(((Math.max(la,lb)+0.05)/(Math.min(la,lb)+0.05))*100)/100
  })()`)
  assert.ok(pageContrast >= 4.5, `跟随岛主题的前景对实际背景对比度应 ≥4.5（实际 ${pageContrast}）`)
  await clickDataButton('[data-terminal-follow-theme]')
  await until(`document.querySelector('[data-terminal-host] > div').__xterm?.options?.theme?.background === '#282a36'`, '关闭跟随应回预设 Dracula')
  await shot('r5-2-follow-theme.png')
  process.stdout.write(`[2] 跟随岛主题 OK（--th 派生 + 实时跟随 + 关闭回预设，实测对比度 ${pageContrast}:1）\n`)

  // ===== [3] 设置面板全控件 =====
  // 背景淡色 90%
  await evaluate(`(() => { const wrap=document.querySelector('[data-terminal-bgopacity]'); const btn=[...wrap.querySelectorAll('button')].find((b)=>b.textContent.trim()==='90%'); btn?.click(); return Boolean(btn) })()`)
  await until(`document.querySelector('[data-terminal-host] > div').__xterm?.options?.theme?.background === 'rgba(40,42,54,0.9)'`, '背景淡色 90% 应作用于背景 alpha')
  assert.equal(await xtermFg(), '#f8f8f2', '前景不受背景淡色影响')
  // 最小对比度
  await clickDataButton('[data-terminal-mincontrast]')
  await until(`(document.querySelector('[data-terminal-contrast-info]')?.textContent || '').includes('实测')`, '对比度信息应显示实测值')
  const contrastText = await evaluate(`document.querySelector('[data-terminal-contrast-info]')?.textContent || ''`)
  const contrastValue = Number(/实测\s*([\d.]+):1/.exec(contrastText)?.[1])
  assert.ok(contrastValue >= 4.5, `最小对比度信息应 ≥4.5:1（${contrastText}）`)
  await clickDataButton('[data-terminal-mincontrast]') // 关回
  // 亮色加粗
  assert.equal(await termOption('drawBoldTextInBrightColors'), true)
  await clickDataButton('[data-terminal-brightbold]')
  assert.equal(await termOption('drawBoldTextInBrightColors'), false, '亮色加粗关闭应即时生效')
  await clickDataButton('[data-terminal-brightbold]')
  // 光标样式 + 闪烁
  await evaluate(`(() => { const wrap=document.querySelector('[data-terminal-cursorstyle]'); const btn=[...wrap.querySelectorAll('button')].find((b)=>b.textContent.trim()==='块'); btn?.click(); return true })()`)
  assert.equal(await termOption('cursorStyle'), 'block', '光标块样式即时生效')
  await evaluate(`(() => { const wrap=document.querySelector('[data-terminal-cursorstyle]'); const btn=[...wrap.querySelectorAll('button')].find((b)=>b.textContent.trim()==='下划线'); btn?.click(); return true })()`)
  assert.equal(await termOption('cursorStyle'), 'underline')
  await evaluate(`(() => { const wrap=document.querySelector('[data-terminal-cursorstyle]'); const btn=[...wrap.querySelectorAll('button')].find((b)=>b.textContent.trim()==='竖线'); btn?.click(); return true })()`)
  assert.equal(await termOption('cursorStyle'), 'bar')
  assert.equal(await termOption('cursorBlink'), true)
  await clickDataButton('[data-terminal-cursorblink]')
  assert.equal(await termOption('cursorBlink'), false, '光标闪烁关闭即时生效')
  await clickDataButton('[data-terminal-cursorblink]')
  // 字号（+0.5 ×2 → +1px）
  const sizeLabel0 = await evaluate(`document.querySelector('[data-terminal-fontsize-label]')?.textContent || ''`)
  await clickDataButton('[title="字号 +0.5"]')
  await clickDataButton('[title="字号 +0.5"]')
  await until(`document.querySelector('[data-terminal-fontsize-label]')?.textContent !== ${JSON.stringify(sizeLabel0)}`, '字号标签应更新')
  const sizeLabel1 = await evaluate(`document.querySelector('[data-terminal-fontsize-label]')?.textContent || ''`)
  assert.equal(Number(sizeLabel1.replace('px', '')) - Number(sizeLabel0.replace('px', '')), 1, '字号应 +1px')
  assert.equal(await termOption('fontSize'), Number(sizeLabel1.replace('px', '')), 'xterm 字号即时生效')
  // 回滚行数
  await evaluate(`(() => { const wrap=document.querySelector('[data-terminal-scrollback]'); const btn=[...wrap.querySelectorAll('button')].find((b)=>b.textContent.trim()==='32k'); btn?.click(); return true })()`)
  assert.equal(await termOption('scrollback'), 32000, '回滚行数 32k 即时生效')
  // 字体族
  await typeInSelector('[data-terminal-fontfamily] input', "'Cascadia Code', Consolas, monospace")
  assert.ok((await termOption('fontFamily')).includes('Cascadia Code'), '字体族即时生效')
  // 交互开关（分块持久化：状态栏同步 + decorations 清理）
  await clickDataButton('[data-terminal-blocks-setting]')
  await until(`document.querySelector('[data-terminal-blocks]')?.textContent?.trim() === '分块 关'`, '关闭分块后状态栏应同步为关')
  await clickDataButton('[data-terminal-blocks-setting]')
  await until(`document.querySelector('[data-terminal-blocks]')?.textContent?.trim() === '分块 开'`, '重新开启分块应同步')
  await shot('r5-3-settings.png')
  process.stdout.write(`[3] 设置面板全控件 OK（淡色/对比度/加粗/光标/字号/回滚/字体/交互开关全部即时生效）\n`)

  // ===== [4] 每项目偏好：cwd 为键记录 preset =====
  // 工作区保存走 700ms 防抖（连续变更会不断顺延），先留出落盘窗口再读
  await sleep(900)
  let prefEntry
  for (let attempt = 0; attempt < 10 && !prefEntry; attempt += 1) {
    const persisted = await persistedWorkspace()
    prefEntry = (persisted.projectPrefs || []).find((entry) => typeof entry.pref?.preset === 'string' && entry.pref.preset === 'dracula')
    if (!prefEntry) await sleep(400)
  }
  assert.ok(prefEntry, '切预设应按 cwd 记入项目偏好')
  assert.ok(prefEntry.key.length > 3, '偏好键应为归一化 cwd')
  process.stdout.write(`[5] 每项目偏好 OK（key=${prefEntry.key.slice(-24)} → preset=dracula）\n`)

  // ===== [6] 会话环境变量：校验 + 追加语义 + 新会话真注入 =====
  await typeInSelector('[data-env-key-input] input', '9BAD-KEY')
  await until(`(document.querySelector('[data-terminal-envhint]')?.textContent || '').includes('仅允许')`, '非法键名应显示校验错误')
  await typeInSelector('[data-env-key-input] input', 'PATH')
  await until(`(document.querySelector('[data-terminal-envhint]')?.textContent || '').includes('追加')`, 'PATH 应显示追加语义说明')
  await typeInSelector('[data-env-key-input] input', 'R5_TEST_KEY')
  await until(`(document.querySelector('[data-terminal-envhint]')?.textContent || '').includes('变量名可用')`, '合法键名应提示可用')
  // 值输入（password input）
  await typeInSelector('input[type="password"]', 'r5-secret-1')
  await evaluate(`(() => { const row=document.querySelector('[data-session-default-section]'); const btn=row && [...row.querySelectorAll('button')].find((b)=>b.textContent.trim()==='添加'); btn?.click(); return Boolean(btn) })()`)
  await until(`[...document.querySelectorAll('[data-session-default-section] [title*="由应用安全存储"]')].some((c)=>c.textContent.includes('· 1'))`, '应生成含 1 个变量的环境配置')
  // PATH 追加语义端到端：再添 PATH 变量（追加 E:\r5-probe），选配置后新会话 $env:PATH 尾部应含该目录
  await typeInSelector('[data-env-key-input] input', 'PATH')
  await until(`(document.querySelector('[data-terminal-envhint]')?.textContent || '').includes('追加')`, 'PATH 追加说明应再现')
  await typeInSelector('input[type="password"]', 'E:\\r5-probe')
  await evaluate(`(() => { const row=document.querySelector('[data-session-default-section]'); const btn=row && [...row.querySelectorAll('button')].find((b)=>b.textContent.trim()==='添加'); btn?.click(); return true })()`)
  await sleep(300)
  // 选中刚生成的环境配置（第 2 个 chip = 命名环境）
  await evaluate(`(() => { const chips=[...document.querySelectorAll('[data-session-default-section] [title*="由应用安全存储"]')]; chips[0]?.click(); return chips.length })()`)
  await sleep(300)
  await evaluate(`document.querySelector('[title^="新建终端标签"]')?.click();true`)
  await until(`document.querySelectorAll('[role="tab"][data-terminal-session-id]').length === 2`, '第二个会话标签出现')
  await sleep(1000)
  await evaluate(`document.querySelector('.xterm-helper-textarea')?.focus({preventScroll:true});true`)
  await cdp.send('Input.insertText', { text: `Write-Output "E=$env:R5_TEST_KEY"` })
  await sleep(60)
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await until(`document.querySelector('.xterm-rows')?.textContent.includes('E=r5-secret-1')`, '新会话应注入 R5_TEST_KEY', 12000)
  // 直接验证追加语义：新会话 $env:PATH 以追加目录结尾（PS 单引号字面量，无反斜杠转义）
  await cdp.send('Input.insertText', { text: `Write-Output ("P=" + $env:PATH.EndsWith('E:\\r5-probe'))` })
  await sleep(60)
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await until(`document.querySelector('.xterm-rows')?.textContent.includes('P=True')`, 'PATH 应以追加目录结尾', 12000)
  await shot('r5-6-env.png')
  // 关掉第二个会话，回主会话继续
  await evaluate(`(() => { const tabs=[...document.querySelectorAll('[role="tab"][data-terminal-session-id]')]; const close=tabs[1]?.querySelector('[aria-label*="关闭标签"]'); close?.dispatchEvent(new MouseEvent('click',{bubbles:true})); return tabs.length })()`)
  await sleep(600)
  process.stdout.write(`[6] 会话环境变量 OK（键名校验 + PATH 追加说明 + 新会话真注入 + PATH 尾部追加验证）\n`)

  // ===== [7] 默认启动目录：校验徽标 + 持久化 =====
  await typeInSelector('[data-terminal-defaultcwd] input', 'E:\\__no_such_dir_r5__')
  await clickDataButton('[data-terminal-defaultcwd-check]')
  await until(`document.querySelector('[data-terminal-defaultcwd-status]')?.textContent?.includes('目录不存在')`, '不存在目录应报目录不存在')
  await typeInSelector('[data-terminal-defaultcwd] input', root)
  await clickDataButton('[data-terminal-defaultcwd-check]')
  await until(`document.querySelector('[data-terminal-defaultcwd-status]')?.textContent?.includes('目录存在')`, '存在目录应报目录存在')
  process.stdout.write(`[7] 默认启动目录 OK（存在/不存在校验徽标）\n`)

  // ===== [8] 默认 Profile：切换 CMD 持久化 =====
  let profilePersisted = false
  for (let attempt = 0; attempt < 10 && !profilePersisted; attempt += 1) {
    const clicked = await evaluate(`(() => { const wrap=document.querySelector('[data-terminal-defaultprofile]'); if(!wrap) return false; const btn=[...wrap.querySelectorAll('button')].find((b)=>b.textContent.trim()==='CMD'); btn?.click(); return Boolean(btn) })()`)
    assert.ok(clicked, '默认 Profile 分段应存在 CMD 档')
    await sleep(900)
    profilePersisted = await evaluate(`(async () => (await window.island.loadTerminalWorkspace()).settings.defaultProfile === 'cmd')()`)
  }
  assert.ok(profilePersisted, '默认 Profile 应持久化为 cmd')
  await evaluate(`(() => { const wrap=document.querySelector('[data-terminal-defaultprofile]'); const btn=[...wrap.querySelectorAll('button')].find((b)=>b.textContent.trim()==='PowerShell'); btn?.click(); return true })()`)
  await sleep(400)
  const wslNote = await evaluate(`[...document.querySelectorAll('[data-session-default-section] span')].some((s)=>s.textContent.includes('WSL'))`)
  process.stdout.write(`[8] 默认 Profile OK（cmd 持久化后还原；WSL 档${wslNote ? '按探测显示' : '未检出时隐藏'}）\n`)

  // ===== [9] 设置导出 / 导入往返 =====
  const exportsBefore = readdirSync(exportsDir)
  await clickDataButton('[data-settings-export]')
  await sleep(1400)
  const exportsAfter = readdirSync(exportsDir)
  const exportedFile = exportsAfter.find((name) => !exportsBefore.includes(name) && name.endsWith('.json'))
  assert.ok(exportedFile, `导出设置应产生 JSON 文件（${JSON.stringify(exportsAfter)}）`)
  const exported = JSON.parse(readFileSync(join(exportsDir, exportedFile), 'utf8'))
  assert.equal(exported.version, 1)
  assert.ok(exported.settings && exported.settings.appearance, '导出应含外观设置段')
  assert.ok(Array.isArray(exported.projectPrefs), '导出应含项目偏好')
  // 改文件预设 → 剪贴板导入 → 立即生效（背景淡色还原 100%，保证断言精确命中预设底色）
  exported.settings.appearance.preset = 'solarized'
  exported.settings.appearance.bgOpacity = 1
  await evaluate(`window.island.clipWriteText(${JSON.stringify(JSON.stringify(exported))});true`)
  await clickDataButton('[data-settings-import]')
  await until(`document.querySelector('[data-terminal-host] > div').__xterm?.options?.theme?.background === '#002b36'`, '导入设置后 Solarized 应即时生效')
  assert.ok((await evaluate(`document.querySelector('[data-settings-notice]')?.textContent || ''`)).includes('已导入'), '应显示导入成功提示')
  // 坏 JSON 拒绝
  await evaluate(`window.island.clipWriteText('{"version":9,"settings":{}}');true`)
  await clickDataButton('[data-settings-import]')
  await until(`(document.querySelector('[data-settings-notice]')?.textContent || '').includes('导入失败')`, '坏版本应拒绝导入')
  assert.equal(await xtermBg(), '#002b36', '拒绝导入不得改变当前设置')
  await shot('r5-9-transfer.png')
  await closeTools()
  process.stdout.write(`[9] 设置导出/导入 OK（JSON 落盘 → 改预设导入即时生效；坏 JSON 拒绝且不改现状）\n`)

  // ===== [10] IME 组合视觉 =====
  await evaluate(`(() => {
    const ta=document.querySelector('[data-terminal-host] .xterm-helper-textarea')
    ta.dispatchEvent(new CompositionEvent('compositionstart', { data: 'n', bubbles: true }))
    ta.dispatchEvent(new CompositionEvent('compositionupdate', { data: '你好世界', bubbles: true }))
    return true
  })()`)
  await until(`Boolean(document.querySelector('[data-terminal-ime]'))`, '组合开始应浮出 IME 视觉层')
  const imeText = await evaluate(`document.querySelector('[data-terminal-ime]')?.textContent || ''`)
  assert.ok(imeText.includes('你好世界'), `IME 浮层应显示组合文本（实际 ${JSON.stringify(imeText)}）`)
  await shot('r5-10-ime.png')
  await evaluate(`(() => {
    const ta=document.querySelector('[data-terminal-host] .xterm-helper-textarea')
    ta.dispatchEvent(new CompositionEvent('compositionend', { data: '你好世界', bubbles: true }))
    return true
  })()`)
  await until(`!Boolean(document.querySelector('[data-terminal-ime]'))`, '组合结束应隐藏 IME 视觉层')
  process.stdout.write(`[10] IME 组合视觉 OK（组合中文本高亮浮层显示，结束隐藏）\n`)

  // ===== [4] 持久化：启动恢复=自动 + reload 后外观设置原样恢复 =====
  await openSettingsView()
  await evaluate(`(() => { const p=${toolsPanelExpr}; const b=[...p.querySelectorAll('button')].find((x)=>x.textContent?.trim()==='自动'); b?.click(); return true })()`)
  await sleep(1400) // 保存防抖 700ms 留裕量
  const saved = await persistedWorkspace()
  assert.equal(saved.preset, 'solarized')
  assert.equal(saved.scrollback, 32000)
  assert.equal(saved.cursorStyle, 'bar')
  assert.equal(saved.bgOpacity, 1, '背景淡色应停在面板所选档')
  assert.equal(saved.defaultProfile, 'powershell')
  assert.ok(saved.defaultCwd, '默认目录应持久化')
  await cdp.send('Page.reload', { ignoreCache: true })
  await sleep(1600)
  await ensurePanelOpen()
  assert.equal(await mainTabByText('终端'), true, 'reload 后应回到终端分区')
  await until(`Boolean(document.querySelector('[data-terminal-host] .xterm'))`, 'reload 后 xterm 宿主就绪（恢复模式=自动）')
  await sleep(900)
  assert.equal(await termOption('scrollback'), 32000, 'reload 后回滚行数应持久化')
  assert.equal(await termOption('cursorBlink'), true)
  // reload 后全局设置为导入的 solarized（持久化生效）；当前项目的每项目偏好（dracula）按设计覆盖生效
  const savedAfterReload = await persistedWorkspace()
  assert.equal(savedAfterReload.preset, 'solarized', 'reload 后全局配色设置应为导入的 solarized')
  await until(`document.querySelector('[data-terminal-host] > div').__xterm?.options?.theme?.background === '#282a36'`, 'reload 后项目偏好（dracula）应覆盖全局设置')
  await openSettingsView()
  const chipDiff = await evaluate(`(() => {
    const bgOf = (id) => { const btn = document.querySelector('[data-terminal-preset="' + id + '"] button'); return btn ? getComputedStyle(btn).backgroundColor : '' }
    return bgOf('solarized') !== '' && bgOf('solarized') !== bgOf('island')
  })()`)
  assert.ok(chipDiff, 'reload 后设置面板应显示已选预设（Solarized chip 高亮异于未选）')
  const statusH1 = await statusBarH()
  assert.equal(statusH1, statusH0, `全程状态栏高度应恒定（${statusH0} → ${statusH1}）`)
  await shot('r5-4-persist.png')
  await closeTools()
  process.stdout.write(`[4] 持久化 OK（reload 后预设/回滚/光标/默认目录/恢复模式全部还原）\n`)

  // ===== [11] 状态栏五段 + 高度恒定复核 =====
  assert.equal(await evaluate(`document.querySelectorAll('[data-terminal-bar-group]').length`), 5)
  assert.equal(await statusBarH(), statusH0, '结尾状态栏高度应恒定')
  const finalErrors = await evaluate('window.__r5errors || []')
  assert.deepEqual(finalErrors, [], '全程不得出现 renderer 未处理异常')
  process.stdout.write(`[11] 状态栏五段分组 OK（4 条 hairline 分隔，高度恒定 ${statusH0}px）\n`)

  process.stdout.write(`probe-terminal-r5 passed\n截图目录：${shots}\n`)
  await evaluate(`window.island.quitApp(); true`).catch(() => {})
  await sleep(500)
} finally {
  cdp?.close()
  if (child.pid) spawnSync('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
}
