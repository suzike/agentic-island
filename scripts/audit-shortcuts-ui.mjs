// 快捷分区真实 Electron 审计：脏指令归一化、浮层 portal/居中、编辑器误触不丢稿、终端直发确认、
// 运行浮层（输入→确认→真实 PowerShell）与删除二次确认。运行：node scripts/audit-shortcuts-ui.mjs
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const shortcuts = [
  {
    id: 'audit-echo', icon: '🧪', name: '审计回显', group: '自定义', trusted: false, runCount: 0,
    desc: '输入一句话，PowerShell 回显', steps: [
      { kind: 'input', label: '说点什么' },
      { kind: 'shell', cmd: 'echo %input%' }
    ]
  },
  {
    id: 'audit-term', icon: '🖥', name: '审计终端', group: '自定义', trusted: false, runCount: 0,
    desc: '无可变占位符的脚本，可用于终端直发', steps: [{ kind: 'shell', cmd: 'echo audit-terminal' }]
  },
  // 脏数据：未知 step kind，hydrate 应整条丢弃而不是让快捷页崩溃
  { id: 'bad', icon: 'x', name: '坏指令', group: '自定义', runCount: 0, steps: [{ kind: 'nope', cmd: 1 }] }
]

const seed = {
  settings: { largeSize: true, autoConnect: false, clipWatch: false, sound: false },
  islandWidth: 760,
  fullscreen: false,
  theme: 'aurora',
  shortcuts
}

class Cdp {
  constructor(url) { this.seq = 0; this.pending = new Map(); this.ws = new WebSocket(url) }
  async open() {
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true })
      this.ws.addEventListener('error', rej, { once: true })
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
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  close() { this.ws.close() }
}

async function waitForTarget(profile) {
  for (let i = 0; i < 80; i++) {
    try {
      const port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0])
      if (!Number.isInteger(port) || port <= 0) throw new Error('CDP not ready')
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())
      const target = targets.find((t) => t.type === 'page' && t.url === pathToFileURL(join(root, 'out', 'renderer', 'index.html')).href)
      if (target) return target
    } catch { /* starting */ }
    await sleep(250)
  }
  throw new Error('等待 Electron renderer 超时')
}

const profile = await mkdtemp(join(tmpdir(), 'aiisland-shortcuts-audit-'))
await writeFile(join(profile, 'config.json'), JSON.stringify(seed), { flag: 'wx' })
const child = spawn(electron, [root, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`], {
  cwd: root,
  env: {
    ...process.env,
    ELECTRON_RENDERER_URL: '',
    AIISLAND_SKIP_HOOKS: '1',
    AIISLAND_ALLOW_AUDIT_INSTANCE: '1',
    AIISLAND_AUDIT_USER_DATA: profile,
    AIISLAND_BRIDGE_FILE: join(profile, 'bridge.json')
  },
  stdio: 'ignore',
  windowsHide: true
})

let cdp
try {
  const target = await waitForTarget(profile)
  cdp = new Cdp(target.webSocketDebuggerUrl)
  await cdp.open()
  await cdp.send('Runtime.enable')
  await cdp.send('Page.enable')
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__scAuditErrors=[];
    addEventListener('error', e => window.__scAuditErrors.push(e.message));
    addEventListener('unhandledrejection', e => window.__scAuditErrors.push(String(e.reason)));
  ` })
  const evaluate = async (expression) => {
    const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result.result?.value
  }
  const until = async (expression, message) => {
    for (let i = 0; i < 100; i++) { if (await evaluate(expression).catch(() => false)) return; await sleep(100) }
    throw new Error(message)
  }
  const clickText = (text) => evaluate(`(() => {
    const el = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === ${JSON.stringify(text)})
    el?.click(); return Boolean(el)
  })()`)
  const bodyText = () => evaluate('document.body.innerText')

  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 920, height: 900, deviceScaleFactor: 1, mobile: false })
  await until('!!window.island && !!document.querySelector("[data-main-tab]")', '应用未就绪')
  await until(`(async () => (await window.island.loadState())?.shortcuts?.length === 3)()`, '未读到隔离指令存档')
  await cdp.send('Page.reload', { ignoreCache: true })
  await until(`!!document.querySelector('[data-main-tab="shortcuts"]')`, '快捷分区未水合')
  if (await evaluate(`!!document.querySelector('.island-paused')`)) {
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'\\u0060',ctrlKey:true,bubbles:true}));true`)
  }
  await until(`!document.querySelector('.island-paused')`, '面板仍处于收起态')
  await evaluate(`document.querySelector('[data-main-tab="shortcuts"]').click(); true`)
  await until(`!!document.querySelector('.shortcut-card')`, '指令卡未渲染')

  // 1) 脏指令被丢弃，正常指令可用
  let text = await bodyText()
  assert.ok(text.includes('审计回显'), '正常指令应渲染')
  assert.ok(!text.includes('坏指令'), '未知 step kind 的脏指令应被归一化丢弃')
  const cardH = await evaluate(`(() => { const c = document.querySelector('.shortcut-card'); const a = c.querySelector('.shortcut-acts'); return { display: getComputedStyle(a).display, height: a.getBoundingClientRect().height } })()`)
  assert.equal(cardH.display, 'none', '指令卡操作条默认隐藏')
  assert.equal(cardH.height, 0, '隐藏的操作条不占高度')
  const echoTerm = await evaluate(`(() => { const card = [...document.querySelectorAll('.shortcut-card')].find((c) => c.innerText.includes('审计回显')); return !!card?.querySelector('[title^="在终端执行"]') })()`)
  assert.equal(echoTerm, false, '含 %input% 的脚本不应显示终端直发入口')

  // 2) 终端直发必须先确认（仅无可变占位符的指令显示入口）
  assert.ok(!(await bodyText()).includes('echo %input%'), '含运行时变量的指令不应展示终端直发入口')
  await evaluate(`(() => { const card = [...document.querySelectorAll('.shortcut-card')].find((c) => c.innerText.includes('审计终端')); card?.querySelector('[title^="在终端执行"]')?.click(); return true })()`)
  await until(`document.body.innerText.includes('终端直发')`, '终端直发未弹出确认')
  const termText = await bodyText()
  assert.match(termText, /echo audit-terminal/, '终端直发确认应展示解析后的脚本内容')
  assert.ok(await clickText('取消'), '终端直发应可取消')
  await until(`!document.body.innerText.includes('请确认命令无误')`, '取消后确认条未关闭')

  // 3) 运行浮层：portal 全屏 + 输入 → 确认 → 真实 shell
  await evaluate(`(() => { const card = [...document.querySelectorAll('.shortcut-card')].find((c) => c.innerText.includes('审计回显')); card?.click(); return true })()`)
  await until(`[...document.body.children].some((el) => el.hasAttribute('data-solid'))`, '运行浮层未打开')
  const runGeom = await evaluate(`(() => { const o = [...document.body.children].find((el) => el.hasAttribute('data-solid')); const r = o.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), vw: innerWidth, vh: innerHeight } })()`)
  assert.ok(runGeom.w === runGeom.vw && runGeom.h === runGeom.vh, `运行浮层应覆盖全屏（portal 未被面板 transform 捕获）：${JSON.stringify(runGeom)}`)
  await until(`document.body.innerText.includes('说点什么')`, '运行时输入未出现')
  await evaluate(`(() => {
    const o = [...document.body.children].find((el) => el.hasAttribute('data-solid'))
    const input = o?.querySelector('input')
    input?.focus()
    return Boolean(input)
  })()`)
  await cdp.send('Input.insertText', { text: '审计通过' })
  await sleep(250)
  const typed = await evaluate(`(() => { const o = [...document.body.children].find((el) => el.hasAttribute('data-solid')); return o?.querySelector('input')?.value ?? null })()`)
  assert.equal(typed, '审计通过', '运行时输入框应收到键入内容')
  assert.ok(await clickText('继续'), '输入后应可继续')
  await sleep(600)
  const debugText = await bodyText()
  if (!debugText.includes('请确认')) console.log('DEBUG after continue:\n' + debugText)
  await until(`document.body.innerText.includes('请确认')`, '未信任脚本应弹确认闸')
  assert.ok((await bodyText()).includes('echo 审计通过'), '确认闸应展示插值后的真实命令')
  assert.ok(await clickText('执行'), '确认执行按钮不可用')
  await until(`document.body.innerText.includes('脚本') && !document.body.innerText.includes('运行中')`, '脚本执行未结束')
  const runText = await bodyText()
  assert.ok(runText.includes('审计通过'), 'PowerShell 回显结果应出现在运行日志')
  assert.ok(await clickText('关闭'), '运行结束后应可关闭')

  // 4) 编辑器：portal 居中；点背景不丢稿；Esc 关闭
  await evaluate(`document.querySelector('.shortcut-card [title="编辑"]')?.click(); true`)
  await until(`[...document.body.children].some((el) => el.hasAttribute('data-solid'))`, '编辑器未打开')
  const editGeom = await evaluate(`(() => {
    const o = [...document.body.children].find((el) => el.hasAttribute('data-solid'))
    const card = o.firstElementChild, r = card.getBoundingClientRect()
    return { w: Math.round(r.width), centered: Math.abs((r.left + r.width / 2) - innerWidth / 2) < 3, top: Math.round(r.top) }
  })()`)
  assert.ok(editGeom.centered && editGeom.w <= 600 && editGeom.top > 0, `编辑器应居中且不超 600px：${JSON.stringify(editGeom)}`)
  await evaluate(`(() => { const o = [...document.body.children].find((el) => el.hasAttribute('data-solid')); o.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); return true })()`)
  await sleep(180)
  assert.ok((await bodyText()).includes('编辑指令'), '点击编辑器背景不应关闭浮层（防止丢稿）')
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); true`)
  await until(`![...document.body.children].some((el) => el.hasAttribute('data-solid'))`, 'Esc 应关闭编辑器')

  // 5) 删除指令二次确认
  const beforeCards = await evaluate(`document.querySelectorAll('.shortcut-card').length`)
  await evaluate(`(() => { const card = [...document.querySelectorAll('.shortcut-card')].find((c) => c.innerText.includes('审计回显')); card?.querySelector('[title^="删除指令"]')?.click(); return true })()`)
  await until(`!!document.querySelector('.shortcut-card [title^="再点一次"]')`, '首次删除应进入待确认')
  assert.ok((await bodyText()).includes('审计回显'), '第一次点击不能删除指令')
  await evaluate(`(() => { const card = [...document.querySelectorAll('.shortcut-card')].find((c) => c.innerText.includes('审计回显')); card?.querySelector('[title^="再点一次"]')?.click(); return true })()`)
  await until(`![...document.querySelectorAll('.shortcut-card')].some((c) => c.innerText.includes('审计回显'))`, '第二次点击应删除指令')
  assert.equal(await evaluate(`document.querySelectorAll('.shortcut-card').length`), beforeCards - 1, '只删除目标指令')

  assert.deepEqual(await evaluate('window.__scAuditErrors'), [], '快捷交互期间不得出现 renderer 未处理异常')
  console.log('shortcuts hydration, portal overlays, editor guard, terminal confirm, run pipeline and delete confirmation audit passed')
} finally {
  try {
    await Promise.race([cdp?.send('Runtime.evaluate', { expression: 'window.island.quitApp(); true', returnByValue: true }), sleep(800)])
  } catch { /* gone */ }
  cdp?.close()
  if (child.exitCode === null) spawnSync('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  await rm(profile, { recursive: true, force: true, maxRetries: 12, retryDelay: 150 })
}
