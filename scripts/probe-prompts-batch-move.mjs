// 一次性探针：验收「批量移动到分组」的分组列表不再被面板裁剪。
// 背景：PopMenu 固定向下弹，批量条在面板下缘 → 菜单被面板 overflow:hidden 裁成一条缝（真机复现）。
// 修复：PopMenu 支持 up 锚定（向上弹）。本探针在隔离实例 + 演示库上走完整交互链：
//   进多选 → 勾一条 → 点「移动到分组」→ 断言菜单完整落在面板轮廓内 + 菜单项 elementFromPoint 可点中
//   → 点分组项 → 断言菜单关闭（无菜单残留）。
// 用法：npm run build 后 node scripts/probe-prompts-batch-move.mjs [视口宽度=880]
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const viewWidth = Number(process.argv[2]) || 880
const electron = process.env.ELECTRON_BIN || join(root, 'node_modules', 'electron', 'dist', 'electron.exe')

// 精简演示库（3 组 3 条，足够走通链路）
const demoLibrary = {
  version: 1,
  seedAt: 1,
  updatedAt: Date.now(),
  groups: [
    { id: 'g-a', name: '卡兹克', parentId: null, order: 0 },
    { id: 'g-b', name: '前端设计', parentId: null, order: 1 }
  ],
  prompts: [
    { id: 'd-1', title: '代码审查', groupId: 'g-a', order: 0, kind: 'snippet', tags: [], body: '审查代码' },
    { id: 'd-2', title: '需求拆解', groupId: 'g-a', order: 1, kind: 'snippet', tags: [], body: '拆解需求' },
    { id: 'd-3', title: 'API 文档', groupId: 'g-b', order: 0, kind: 'snippet', tags: [], body: '生成文档' }
  ]
}

const profile = await mkdtemp(join(tmpdir(), 'island-batchmove-'))
await mkdir(join(profile, 'demo-autoloop'), { recursive: true })
const settings = viewWidth >= 640 ? { largeSize: true } : {}
if (Object.keys(settings).length) await writeFile(join(profile, 'config.json'), JSON.stringify({ settings }))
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
const waitReady = async () => {
  for (let i = 0; i < 60; i++) {
    if (await evaluate(`Boolean(window.island) && document.querySelectorAll('[role="tab"][data-main-tab]').length >= 12`).catch(() => false)) return
    await sleep(300)
  }
  throw new Error('App 未就绪')
}
await waitReady()
// 注入演示库并轮询读回确认（App 挂载时自存一次种子库，晚到会覆盖注入——必须读到演示库才算落盘）
for (let i = 0; i < 15; i++) {
  await evaluate(`window.island.promptsSave(${JSON.stringify(demoLibrary)}); true`)
  await sleep(350)
  const got = await evaluate(`window.island.promptsLoad().then((lib) => Boolean(lib && Array.isArray(lib.groups) && lib.groups.some(g => g.id === 'g-b'))).catch(() => false)`)
  if (got) { console.log(`演示库落盘确认（第 ${i + 1} 次）`); break }
}
await evaluate(`location.reload(); true`)
await sleep(1500)
await waitReady()
const libDump = await evaluate(`window.island.promptsLoad().then((lib) => JSON.stringify({ groups: (lib.groups || []).map(g => g.id + ':' + g.name), titles: (lib.prompts || []).map(p => p.title) }))`)
console.log('reload 后 store:', libDump)
const domDump = await evaluate(`(() => {
  const contents = [...document.querySelectorAll('[data-main-tab-content]')]
  return {
    containers: contents.length,
    rowsPerContainer: contents.map(c => c.querySelectorAll('[data-prompt-row]').length),
    totalRows: document.querySelectorAll('[data-prompt-row]').length,
    rowSample: [...document.querySelectorAll('[data-prompt-row]')].slice(0, 4).map(r => r.textContent.slice(0, 16))
  }
})()`)
console.log('DOM:', JSON.stringify(domDump))
// 展开岛面板（收起态整块移出视口）
const panelVisible = `(() => { const b = document.querySelector('#main-tab-panel')?.closest('.ai-scroll') || document.querySelector('#main-tab-panel'); const r = b?.getBoundingClientRect(); return !!r && r.top >= 0 && r.height > 80 })()`
for (let i = 0; i < 20; i++) {
  if (await evaluate(panelVisible).catch(() => false)) break
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '\\u0060', ctrlKey: true, bubbles: true })); true`)
  await sleep(700)
}
assert.ok(await evaluate(panelVisible).catch(() => false), '面板未展开')
await evaluate(`document.querySelector('[role="tab"][data-main-tab="prompts"]')?.click(); true`)
await sleep(900)
const rowCount = `document.querySelectorAll('[data-main-tab-content] [data-prompt-row]').length`
assert.ok(await evaluate(rowCount), '演示提示词未渲染')

// ① 列表分页：把「展开更多」点完（page=8 起步，目标行可能在可见区外）
for (let i = 0; i < 10; i++) {
  const more = await evaluate(`(() => { const b = [...document.querySelectorAll('[data-main-tab-content] button')].find(x => x.textContent.includes('展开更多')); if (!b) return false; b.click(); return true })()`)
  if (!more) break
  await sleep(300)
}
// 进多选并勾选「代码审查」
const multiBtn = await evaluate(`(() => { const b = [...document.querySelectorAll('[data-main-tab-content] button')].find(x => (x.title || '').includes('多选（批量移动')); b?.click(); return Boolean(b) })()`)
assert.ok(multiBtn, '未找到多选开关按钮')
await sleep(600)
const rowClicked = await evaluate(`(() => {
  const rows = [...document.querySelectorAll('[data-main-tab-content] [data-prompt-row]')]
  const r = rows.find(x => x.textContent.includes('代码审查'))
  if (!r) return 'row-missing:' + rows.map(x => x.textContent.slice(0, 18)).join('|')
  r.click()
  return 'ok:' + rows.length
})()`)
console.log('勾选行:', rowClicked)
// 重试勾选：行点击 → 等「已选 ≥1」（React 状态/水合时序抖动已实测两轮，重试消抖）
// 重试勾选：行点击 → 等「已选 ≥1」（React 状态/水合时序抖动已实测两轮，重试消抖）
let picked = 0
for (let i = 0; i < 5 && !picked; i++) {
  await sleep(400)
  await evaluate(`(() => { const r = [...document.querySelectorAll('[data-main-tab-content] [data-prompt-row]')].find(x => x.textContent.includes('代码审查')); if (r && !r.textContent.includes('已选')) r.click(); return true })()`)
  await sleep(400)
  picked = Number(await evaluate(`((document.querySelector('[data-main-tab-content]')?.textContent || '') + document.body.textContent).match(/已选 (\\d+)/)?.[1] || 0`))
  console.log(`  勾选重试 ${i + 1}: 已选=${picked}`)
}
assert.ok(picked >= 1, `多选勾选失败（已选=${picked}）`)

// ② 打开「移动到分组」选择菜单（先把批量条滚进可视区——真实用户场景）
const foundMoveBtn = await evaluate(`(() => {
  const b = [...document.querySelectorAll('[data-main-tab-content] button')].find(x => x.textContent.trim() === '移动到分组')
  if (!b) return false
  b.scrollIntoView({ block: 'nearest' })
  return true
})()`)
assert.ok(foundMoveBtn, '未找到「移动到分组」按钮')
await sleep(300)
const barGeo = await evaluate(`(() => {
  const panel = [...document.querySelectorAll('div')].find(d => (d.style.clipPath || '').startsWith('path('))
  const b = [...document.querySelectorAll('[data-main-tab-content] button')].find(x => x.textContent.trim() === '移动到分组')
  const br = b.getBoundingClientRect(); const pr = panel.getBoundingClientRect()
  return { btnBottom: Math.round(br.bottom), panelBottom: Math.round(pr.bottom), inPanel: br.bottom <= pr.bottom - 1 }
})()`)
assert.ok(barGeo.inPanel, `前置失败：批量条自身在面板外（按钮底 ${barGeo.btnBottom} > 面板底 ${barGeo.panelBottom}）——探针场景失真`)
await evaluate(`(() => { const b = [...document.querySelectorAll('[data-main-tab-content] button')].find(x => x.textContent.trim() === '移动到分组'); b?.click(); return true })()`)
await sleep(500)
const dbg = await evaluate(`(() => {
  const bar = [...document.querySelectorAll('button')].filter(b => b.textContent.trim() === '移动到分组').length
  const items = [...document.querySelectorAll('button')].filter(b => { const t = b.textContent.trim(); return t === '未分组' || t.endsWith('卡兹克') || t.endsWith('前端设计') })
  let menu = items[0] ? items[0].parentElement : null
  while (menu && getComputedStyle(menu).position !== 'absolute') menu = menu.parentElement
  return {
    batchBarBtn: bar,
    itemTexts: items.map(b => b.textContent.trim()),
    itemVisible: items.map(b => { const r = b.getBoundingClientRect(); return r.width + 'x' + r.height + '@' + Math.round(r.x) + ',' + Math.round(r.y) }),
    menuCss: menu ? menu.style.cssText.slice(0, 220) : 'none',
    menuRect: menu ? (() => { const r = menu.getBoundingClientRect(); return Math.round(r.x) + ',' + Math.round(r.y) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height) })() : 'none'
  }
})()`)
console.log('诊断:', JSON.stringify(dbg))

// 菜单项查找统一收进菜单容器（窄档分组 Chips 与菜单项同名，不能全文档找）
const MENU_ITEMS = `(() => {
  const anchor = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '未分组')
  let menu = anchor ? anchor.parentElement : null
  while (menu && getComputedStyle(menu).position !== 'absolute') menu = menu.parentElement
  if (!menu) return []
  return [...menu.querySelectorAll('button')].filter(b => { const t = b.textContent.trim(); return t === '未分组' || t.endsWith('卡兹克') || t.endsWith('前端设计') })
})()`

// ③ 断言：菜单完整落在面板轮廓内（修复前菜单底边超出面板下缘被裁成一条缝）
const geo = await evaluate(`(() => {
  const panel = [...document.querySelectorAll('div')].find(d => (d.style.clipPath || '').startsWith('path('))
  if (!panel) return null
  const pr = panel.getBoundingClientRect()
  const items = ${MENU_ITEMS}
  if (!items.length) return null
  const tops = items.map(b => b.getBoundingClientRect().top)
  const bottoms = items.map(b => b.getBoundingClientRect().bottom)
  return {
    panelBottom: Math.round(pr.bottom), panelTop: Math.round(pr.top),
    itemTop: Math.round(Math.min(...tops)), itemBottom: Math.round(Math.max(...bottoms)),
    itemCount: items.length
  }
})()`)
assert.ok(geo, '未找到面板轮廓或菜单项')
assert.equal(geo.itemCount, 3, `分组菜单项数不对（${geo.itemCount}）`)
assert.ok(geo.itemBottom <= geo.panelBottom - 1, `菜单底边 ${geo.itemBottom} 超出面板下缘 ${geo.panelBottom}（仍被裁剪）`)
assert.ok(geo.itemTop >= geo.panelTop, '菜单顶边超出面板上缘')

// ④ 命中测试：每个菜单项中心 elementFromPoint 必须命中该项自身（不被遮挡/不穿透）
const hit = await evaluate(`(() => {
  const items = ${MENU_ITEMS}
  return items.map(b => { const r = b.getBoundingClientRect(); const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return b.contains(el) || el === b })
})()`)
assert.ok(hit.every(Boolean), `菜单项命中测试失败：${JSON.stringify(hit)}`)

// ⑤ 点「前端设计」→ 菜单应关闭
await evaluate(`(() => { const b = ${MENU_ITEMS}.find(x => x.textContent.trim().endsWith('前端设计')); b?.click(); return true })()`)
await sleep(400)
const stillOpen = await evaluate(`(() => { return [...document.querySelectorAll('button')].some(b => b.textContent.trim() === '未分组') })()`)
assert.equal(stillOpen, false, '点击分组后菜单未关闭')

// ⑥ 移动真实生效：按目标分组过滤，d-1（代码审查）应出现在「前端设计」组下（与 d-3 同列）
await evaluate(`(() => {
  const el = [...document.querySelectorAll('[data-main-tab-content] *')].reverse().find(e => e.textContent.trim().endsWith('前端设计'))
  el?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  return Boolean(el)
})()`)
await sleep(500)
const moved = await evaluate(`(() => {
  const rows = [...document.querySelectorAll('[data-main-tab-content] [data-prompt-row]')]
  return { count: rows.length, texts: rows.map(r => r.textContent.slice(0, 40)), hasReview: rows.some(r => r.textContent.includes('代码审查')) }
})()`)
console.log('移动后前端设计组行:', JSON.stringify(moved))
assert.equal(moved.count, 2, `前端设计组应有 2 条（实得 ${moved.count}）`)
assert.ok(moved.hasReview, '「代码审查」未出现在前端设计组下——移动未生效')

console.log(`batch-move probe PASSED @${viewWidth}px  菜单 y:[${geo.itemTop}, ${geo.itemBottom}] ⊆ 面板 y:[${geo.panelTop}, ${geo.panelBottom}]`)
child.kill()
process.exit(0)
