// 一次性探针：隔离实例打开「提示词」分区并截图（诊断现有视觉用，不进 package.json）。
// 用法：先 npm run build，然后 node scripts/probe-prompts-shot.mjs [输出路径] [视口宽度]
//   宽度 >= 640 时会预置 largeSize=true（面板 880px 走宽档三栏），否则标准 468px 走窄档单列。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const out = process.argv[2] || join(root, 'screenshots', 'probe-prompts.png')
const viewWidth = Number(process.argv[3]) || 1440
const openMenu = process.argv[4] === 'menu' // 截「⋯更多」浮层菜单（窄档工具条）
const electron = process.env.ELECTRON_BIN || join(root, 'node_modules', 'electron', 'dist', 'electron.exe')

const profile = await mkdtemp(join(tmpdir(), 'island-promptshot-'))
await mkdir(join(profile, 'demo-autoloop'), { recursive: true })
if (viewWidth >= 640) await writeFile(join(profile, 'config.json'), JSON.stringify({ settings: { largeSize: true } }))
const child = spawn(electron, [root, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`], {
  cwd: root,
  env: { ...process.env, AIISLAND_ALLOW_AUDIT_INSTANCE: '1', AIISLAND_AUDIT_USER_DATA: profile, AIISLAND_SKIP_HOOKS: '1', AIISLAND_DEMO_SUPER: '1' },
  stdio: ['ignore', 'pipe', 'pipe']
})
child.stderr.on('data', () => {})
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
let port = null
for (let i = 0; i < 80 && !port; i++) {
  await sleep(250)
  try { port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]) } catch {}
}
assert.ok(port, 'DevTools 端口未就绪')
const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json())
const page = targets.find(t => t.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }) })
let seq = 0
const pending = new Map()
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(String(event.data))
  if (!msg.id) return
  const w = pending.get(msg.id)
  if (!w) return
  pending.delete(msg.id)
  msg.error ? w.reject(new Error(msg.error.message)) : w.resolve(msg.result)
})
const send = (method, params = {}) => { const id = ++seq; return new Promise((res, rej) => { pending.set(id, { resolve: res, reject: rej }); ws.send(JSON.stringify({ id, method, params })) }) }
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text)
  return r.result?.value
}
await send('Runtime.enable'); await send('Page.enable')
await send('Emulation.setDeviceMetricsOverride', { width: viewWidth, height: 1000, deviceScaleFactor: 1, mobile: false })
for (let i = 0; i < 60; i++) {
  if (await evaluate(`Boolean(window.island) && document.querySelectorAll('[role="tab"][data-main-tab]').length >= 12`).catch(() => false)) break
  await sleep(300)
}
// 展开岛面板（收起态整块移出视口，截图只会是黑底）：展开热键监听在 document 上。
const panelVisible = `(() => { const b = document.querySelector('#main-tab-panel')?.closest('.ai-scroll') || document.querySelector('#main-tab-panel'); const r = b?.getBoundingClientRect(); return !!r && r.top >= 0 && r.height > 80 })()`
for (let i = 0; i < 20; i++) {
  if (await evaluate(panelVisible).catch(() => false)) break
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '\\u0060', ctrlKey: true, bubbles: true })); true`)
  await sleep(700)
}
assert.ok(await evaluate(panelVisible).catch(() => false), '面板未展开')
await evaluate(`document.querySelector('[role="tab"][data-main-tab="prompts"]')?.click(); true`)
await sleep(900)
// 点开第一条提示词让详情栏有内容（列表行带 data-prompt-row 标记；面板容器是 data-main-tab-content）
await evaluate(`(() => { const row = document.querySelector('[data-main-tab-content] [data-prompt-row]'); row?.click(); return Boolean(row) })()`)
await sleep(600)
// menu 模式：返回列表并点开工具条「⋯更多」浮层
if (openMenu) {
  await evaluate(`(() => { const btn = [...document.querySelectorAll('[data-main-tab-content] button')].find(b => b.title === '返回列表'); btn?.click(); return true })()`)
  await sleep(400)
  await evaluate(`(() => { const btn = [...document.querySelectorAll('[data-main-tab-content] button')].find(b => b.title === '导入 / 导出 / AI 体检'); btn?.click(); return true })()`)
  await sleep(400)
}
for (let i = 0; i < 20; i++) { await evaluate(`new Promise(d => requestAnimationFrame(() => requestAnimationFrame(d)))`); await sleep(80) }
const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false })
await mkdir(out.slice(0, out.lastIndexOf('/')) || '.', { recursive: true })
await writeFile(out, Buffer.from(shot.data, 'base64'))
console.log('saved', out)
child.kill()
process.exit(0)
