// 分组改名回归：在番茄钟每秒刷新父组件时走 Chromium 的 IME 合成路径，而非直接粘贴中文。
// npm run build && node scripts/probe-group-rename.mjs [880|468] [--multi]
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const width = Number(process.argv[2]) || 880
const narrow = width < 640, multi = process.argv.includes('--multi')
const profile = await mkdtemp(join(tmpdir(), 'island-rename-ime-'))
const original = '新分组', renamed = '中文分组'
const rowSelector = '#main-tab-panel [draggable]'
const editorSelector = `${rowSelector} input`
const timerSelector = '[title^="专注中 · 点击停止"] span'
let child, ws

async function until(check, message, timeout = 10000) {
  const end = Date.now() + timeout
  do { const result = await check(); if (result) return result; await sleep(60) } while (Date.now() < end)
  throw new Error(message)
}

try {
  // 冷启动前只在隔离目录写夹具，不和已经启动的工作台抢写提示词库。
  await writeFile(join(profile, 'config.json'), JSON.stringify({ islandWidth: width, settings: { largeSize: !narrow, autoConnect: false, clipWatch: false, sound: false }, pomo: { phase: 'work', round: 0, endsAt: Date.now() + 300000 } }))
  await writeFile(join(profile, 'prompts.json'), JSON.stringify({ version: 1, seedAt: 1, groups: [{ id: 'rename-fixture', name: original, parentId: null, order: 0 }], prompts: [{ id: 'fixture-method', title: '测试条目', body: '仅用作夹具', kind: 'method', groupId: 'rename-fixture' }] }))
  child = spawn(join(root, 'node_modules/electron/dist/electron.exe'), [root, `--user-data-dir=${profile}`, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0'], {
    cwd: root, stdio: 'ignore', env: { ...process.env, ELECTRON_RENDERER_URL: '', AIISLAND_ALLOW_AUDIT_INSTANCE: '1', AIISLAND_SKIP_HOOKS: '1', AIISLAND_AUDIT_USER_DATA: profile, AIISLAND_BRIDGE_FILE: join(profile, 'bridge.json') }
  })
  const url = pathToFileURL(join(root, 'out/renderer/index.html')).href
  const target = await until(async () => {
    try {
      const port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0])
      const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      return pages.find(t => t.type === 'page' && t.url === url)
    } catch { return null }
  }, '隔离实例未就绪', 20000)
  ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = fail })
  let id = 0
  const pending = new Map()
  ws.onmessage = ({ data }) => { const r = JSON.parse(data); const f = pending.get(r.id); if (f) { pending.delete(r.id); f(r) } }
  const send = (method, params = {}) => new Promise((ok, fail) => {
    const seq = ++id
    const timeout = setTimeout(() => { pending.delete(seq); fail(new Error(`CDP 超时: ${method}`)) }, 6000)
    pending.set(seq, r => { clearTimeout(timeout); r.error ? fail(new Error(r.error.message)) : ok(r.result) })
    ws.send(JSON.stringify({ id: seq, method, params }))
  })
  const evaluate = async expression => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
    return r.result.value
  }
  const $ = selector => `document.querySelector(${JSON.stringify(selector)})`
  const storedName = () => evaluate(`window.island.promptsLoad().then(lib => lib.groups.find(g => g.id === 'rename-fixture')?.name)`)
  const key = async (name, code) => {
    for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code })
  }
  const preedit = text => send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
  const sameEditor = () => evaluate(`window.__renameInput === ${$(editorSelector)} && window.__renameInput === document.activeElement && window.__renameInput.isConnected`)
  await send('Emulation.setDeviceMetricsOverride', { width: Math.max(width, 1000), height: 950, deviceScaleFactor: 1, mobile: false })
  await until(() => evaluate(`Boolean(${$('[title="贴住 / 取消贴住"]')} && ${$(timerSelector)})`), '番茄钟或面板未水合')
  await evaluate(`${$('[title="贴住 / 取消贴住"]')}.click(); ${$('[data-main-tab="prompts"]')}.click()`)
  if (multi) await evaluate(`${$('[title^="多选（批量移动"]')}.click()`)
  if (narrow) await evaluate(`${$('[title^="分组管理（"]')}.click()`)

  const openEditor = async name => {
    const label = `[...document.querySelectorAll('${rowSelector} span')].find(s => s.textContent === ${JSON.stringify(name)})`
    // 等待进入动画结束：不能把 CDP click 发到尚在滑动或被裁剪的元素上。
    const point = await until(() => evaluate(`(async () => { const el = ${label}; if (!el) return null; el.scrollIntoView({block:'nearest'}); const r = el.getBoundingClientRect(); await new Promise(f => requestAnimationFrame(() => requestAnimationFrame(f))); const s = el.getBoundingClientRect(); const x=s.x+s.width/2,y=s.y+s.height/2; return r.y === s.y && el === document.elementFromPoint(x,y) ? {x,y} : null })()`), `分组行不可点击：${name}`)
    for (const clickCount of [1, 2]) for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { ...point, type, button: 'left', clickCount })
    await until(() => evaluate(`Boolean(${$(editorSelector)} && ${$(editorSelector)} === document.activeElement)`), '双击未打开输入框')
    await evaluate(`window.__renameInput = ${$(editorSelector)}; window.__imeEvents = []; for (const type of ['compositionstart','compositionend']) window.__renameInput.addEventListener(type, () => window.__imeEvents.push(type)); window.__renameInput.select()`)
  }

  await openEditor(original)
  await evaluate(`void (window.__promptRow = ${$('[data-main-tab-content] [data-prompt-row]')})`)
  await preedit('zhong'); await preedit('zhongwen')
  assert.ok(await sameEditor(), '预编辑拼音时原 input 已被替换')
  const before = await evaluate(`${$(timerSelector)}.textContent`)
  await until(() => evaluate(`${$(timerSelector)}.textContent !== ${JSON.stringify(before)}`), '没有观察到父组件刷新')
  assert.ok(await sameEditor(), '番茄钟刷新打断了原 input 的 IME 合成')
  assert.ok(await evaluate(`window.__promptRow?.isConnected && window.__promptRow === ${$('[data-main-tab-content] [data-prompt-row]')}`), '番茄钟刷新重建了提示词行')
  assert.deepEqual(await evaluate('window.__imeEvents'), ['compositionstart'], '选词前合成已被中断')
  await key('Enter', 229) // 输入法处理的候选键，不是用户要求保存分组。
  assert.ok(await sameEditor(), '选词的 Enter 误结束了改名')
  assert.equal(await storedName(), original)
  await send('Input.insertText', { text: '中文' }) // Chromium 提交正在进行的 composition
  await preedit('fenzu'); await send('Input.insertText', { text: '分组' })
  assert.equal(await evaluate('window.__renameInput.value'), renamed)
  assert.deepEqual(await evaluate('window.__imeEvents'), ['compositionstart', 'compositionend', 'compositionstart', 'compositionend'])
  await key('Enter', 13)
  await until(async () => (await storedName()) === renamed, '普通 Enter 未将完整中文名持久化')

  await openEditor(renamed)
  await preedit('quxiao'); await key('Escape', 229)
  assert.ok(await sameEditor(), '取消候选的 Esc 误关闭了编辑框')
  await preedit(''); await send('Input.insertText', { text: '不应保存' }); await key('Escape', 27)
  await until(() => evaluate(`!${$(editorSelector)}`), '普通 Esc 未退出编辑')
  await sleep(850) // 超过提示词库 700ms 的保存防抖，排除迟到的 blur 提交。
  assert.equal(await storedName(), renamed, '取消的改名被写入库')

  await openEditor(renamed)
  await preedit('qita'); await send('Input.insertText', { text: '其他' })
  await evaluate(`${$('input[placeholder^="搜索标题"]')}.focus()`)
  await until(async () => (await storedName()) === '其他', '点出输入框未保存已确认的名称')
  console.log(`PASS ${width}px${multi ? ' 多选' : ''}：跨番茄钟刷新拼音合成保持，选词/取消候选、Enter 保存、Esc 放弃与失焦保存通过`)
} finally {
  ws?.close()
  if (child?.pid && child.exitCode === null) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
  await rm(profile, { recursive: true, force: true, maxRetries: 12, retryDelay: 150 })
}
