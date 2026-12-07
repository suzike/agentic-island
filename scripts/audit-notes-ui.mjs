// 便签分区真实 Electron 审计：分页、脏数据水合、底部操作条不遮挡/不重排、阅读/闪卡/放映浮层、
// AI 搜索失败回退提示、筛选空态与清空。运行：node scripts/audit-notes-ui.mjs
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const now = Date.now()

const longMd = [
  '# 长文测试',
  '',
  '这是第一段，用来验证闪卡与放映的长内容从顶部开始显示，而不是被居中裁掉。',
  '',
  ...Array.from({ length: 40 }, (_, i) => `- 第 ${i + 1} 条内容，填充到超过一屏高度。`),
  '',
  '```js',
  'function demo(x) {',
  '  if (x) { return { ok: true } }',
  '}',
  '```',
  '',
  '- [ ] 未完成任务',
  '- [x] 已完成任务'
].join('\n')

const mkNote = (i, over = {}) => ({
  id: 1000 + i,
  emoji: '💡',
  title: `便签 ${i + 1}`,
  md: `第 ${i + 1} 条便签正文。`,
  color: 'emerald',
  tags: i % 3 === 0 ? ['日报'] : [],
  createdAt: now - i * 60000,
  updatedAt: now - i * 60000,
  ...over
})

const notes = [
  mkNote(0, { title: '长文测试', md: longMd, tags: ['长文'] }),
  ...Array.from({ length: 124 }, (_, i) => mkNote(i + 1, i === 1 ? { md: '第一行  \n\n\n\n第二行  ' } : {})),
  // 缺字段的旧数据：hydrate 必须补齐，不能让便签页崩溃/白屏（createdAt 置旧，避免抢到列表首位）
  { id: 99999, title: '脏数据便签', createdAt: 1, updatedAt: 1 },
  // 带图片的便签：点击后不能触发整列表闪烁/重排循环
  mkNote(900, { title: '图片便签', md: '图片测试\n\n![图](https://picsum.photos/400/300)' })
]

const seed = {
  settings: { largeSize: true, autoConnect: false, clipWatch: false, sound: false },
  islandWidth: 760,
  fullscreen: false,
  theme: 'aurora',
  notes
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
    } catch { /* still starting */ }
    await sleep(250)
  }
  throw new Error('等待 Electron renderer 超时')
}

const profile = await mkdtemp(join(tmpdir(), 'aiisland-notes-audit-'))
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
    window.__notesAuditErrors=[];
    addEventListener('error', e => window.__notesAuditErrors.push(e.message));
    addEventListener('unhandledrejection', e => window.__notesAuditErrors.push(String(e.reason)));
  ` })
  const evaluate = async (expression) => {
    const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result.result?.value
  }
  const until = async (expression, message) => {
    for (let i = 0; i < 80; i++) { if (await evaluate(expression).catch(() => false)) return; await sleep(100) }
    throw new Error(message)
  }
  const clickText = (text, scope = 'document') => evaluate(`(() => {
    const el = [...${scope}.querySelectorAll('button')].find((b) => b.textContent?.trim().includes(${JSON.stringify(text)}))
    el?.click(); return Boolean(el)
  })()`)
  const setInput = (placeholder, value) => evaluate(`(() => {
    const el = [...document.querySelectorAll('input')].find((i) => i.placeholder?.includes(${JSON.stringify(placeholder)}))
    if (!el) return false
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(el, ${JSON.stringify(value)})
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)
  const closeOverlay = async () => {
    await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); true`)
    await sleep(220)
  }

  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 920, height: 900, deviceScaleFactor: 1, mobile: false })
  await until('!!window.island && !!document.querySelector("[data-main-tab]")', '应用未就绪')
  await until(`(async () => (await window.island.loadState())?.notes?.length === ${notes.length})()`, '未读到隔离便签存档')
  await cdp.send('Page.reload', { ignoreCache: true })
  await until(`!!document.querySelector('[data-main-tab="notes"]')`, '便签分区未水合')
  if (await evaluate(`!!document.querySelector('.island-paused')`)) {
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'\\u0060',ctrlKey:true,bubbles:true}));true`)
  }
  await until(`!document.querySelector('.island-paused')`, '面板仍处于收起态')
  await evaluate(`document.querySelector('[data-main-tab="notes"]').click(); true`)
  await until(`!!document.querySelector('.notes-shell .ai-card')`, '便签卡片未渲染')

  // 1) 脏数据水合 + 分页：130 条先挂一屏，点「显示更多」再展开
  const initial = await evaluate(`(() => {
    const cards = [...document.querySelectorAll('.notes-shell .ai-card')]
    return { count: cards.length }
  })()`)
  assert.ok(initial.count <= 120, `首屏应分页渲染（最多 120），实际 ${initial.count}`)
  assert.ok(await clickText('显示更多'), '超过首屏条数时应提供"显示更多"')
  await until(`document.querySelectorAll('.notes-shell .ai-card').length > ${initial.count}`, '显示更多后卡片数未增加')
  assert.ok((await evaluate(`document.querySelector('.notes-shell').innerText`)).includes('脏数据便签'), '缺字段的旧便签应被归一化后正常显示')
  console.log(`首屏 ${initial.count} 张卡，展开后 ${await evaluate(`document.querySelectorAll('.notes-shell .ai-card').length`)} 张；脏数据便签正常渲染`)

  // 2) 操作条固定在卡片底部：高度常驻、悬停只改透明度，不盖正文也不触发瀑布流重排
  const acts = await evaluate(`(() => {
    const card = document.querySelector('.notes-shell .ai-card')
    const acts = card.querySelector('.row-acts')
    if (!acts) return null
    const r = card.getBoundingClientRect(), a = acts.getBoundingClientRect()
    return { display: getComputedStyle(acts).display, opacity: Number(getComputedStyle(acts).opacity), height: a.height, buttons: acts.querySelectorAll('button').length, cardHeight: r.height, cardBottom: r.bottom, actsBottom: a.bottom, x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })()`)
  assert.ok(acts, '卡片内应有底部操作条')
  assert.equal(acts.display, 'flex', '操作条应常驻文档流（高度固定），避免悬停时重排')
  assert.ok(acts.height > 10, `操作条应保留固定高度，实际 ${acts.height}`)
  assert.ok(acts.buttons >= 10, `操作条应使用可聚焦按钮，实际 ${acts.buttons} 个`)
  assert.ok(acts.actsBottom <= acts.cardBottom + 1, '操作条必须位于卡片内部，不能盖住正文')
  assert.equal(Math.round(acts.opacity), 0, '未悬停时操作条应透明')
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: acts.x, y: acts.y })
  await until(`Number(getComputedStyle(document.querySelector('.notes-shell .ai-card .row-acts')).opacity) > 0.9`, '悬停后操作条应浮现')
  await sleep(80)
  const hovered = await evaluate(`(() => {
    const card = document.querySelector('.notes-shell .ai-card')
    const acts = card.querySelector('.row-acts')
    return { opacity: Number(getComputedStyle(acts).opacity), cardHeight: card.getBoundingClientRect().height }
  })()`)
  assert.ok(hovered.opacity > 0.9, `悬停后操作条应可见，实际透明度 ${hovered.opacity}`)
  assert.equal(Math.round(hovered.cardHeight), Math.round(acts.cardHeight), '悬停显示操作条不应改变卡片高度')
  console.log(`底部操作条含 ${acts.buttons} 个按钮，高 ${Math.round(acts.height)}px；悬停后卡片高 ${Math.round(acts.cardHeight)}px 不变`)

  // 3) 阅读浮层：portal 到 body、居中、头部完整可见
  await evaluate(`(() => { const c = [...document.querySelectorAll('.notes-shell .ai-card')].find((x) => x.innerText.includes('长文测试')); c.click(); return true })()`)
  await until(`[...document.body.children].some((el) => el.hasAttribute('data-solid'))`, '阅读浮层未打开')
  const read = await evaluate(`(() => {
    const overlay = [...document.body.children].find((el) => el.hasAttribute('data-solid'))
    const card = overlay?.querySelector(':scope > div')
    if (!card) return null
    const r = card.getBoundingClientRect(), head = card.firstElementChild?.getBoundingClientRect()
    const scroller = card.querySelector('.ai-scroll')
    return { w: Math.floor(r.width), top: Math.round(r.top), centered: Math.abs((r.left + r.width / 2) - innerWidth / 2) < 3,
      headVisible: !!head && head.top >= r.top - 1 && head.bottom <= r.bottom + 1, scrollable: !!scroller && scroller.scrollHeight > scroller.clientHeight }
  })()`)
  assert.ok(read && read.centered && read.top > 0 && read.w <= 680, `阅读浮层应居中且不超过 680px：${JSON.stringify(read)}`)
  assert.equal(read.headVisible, true, '阅读浮层头部不得被裁切')
  await closeOverlay()

  // 3b) 图片便签：点击阅读不能触发整列表高频重排/闪烁
  await evaluate(`(() => { const c = [...document.querySelectorAll('.notes-shell .ai-card')].find((x) => x.innerText.includes('图片便签')); c.click(); return true })()`)
  await until(`[...document.body.children].some((el) => el.hasAttribute('data-solid'))`, '图片便签阅读浮层未打开')
  const flicker = await evaluate(`new Promise((resolve) => {
    let mutations = 0
    const grid = document.querySelector('.notes-grid')
    const obs = new MutationObserver((list) => { mutations += list.length })
    if (grid) obs.observe(grid, { subtree: true, childList: true, attributes: true })
    setTimeout(() => { obs.disconnect(); resolve(mutations) }, 900)
  })`)
  assert.ok(flicker < 5000, `点击图片便签后整列表变更次数过高（${flicker}），疑似重排/重挂循环`)
  console.log(`图片便签阅读：900ms 内列表 DOM 变更 ${flicker} 次`)
  await closeOverlay()

  // 4) 闪卡：长文翻面后从顶部开始、可滚动（工具面板默认收起）
  await clickText('工具')
  await sleep(200)
  await clickText('闪卡')
  await until(`[...document.body.children].some((el) => el.hasAttribute('data-solid'))`, '闪卡浮层未打开')
  await evaluate(`(() => { const overlay = [...document.body.children].find((el) => el.hasAttribute('data-solid')); overlay.querySelector('.ai-scroll')?.click(); return true })()`)
  await sleep(260)
  const flash = await evaluate(`(() => {
    const overlay = [...document.body.children].find((el) => el.hasAttribute('data-solid'))
    const card = overlay?.querySelector('.ai-scroll')
    if (!card) return null
    const inner = card.firstElementChild, cr = card.getBoundingClientRect(), ir = inner?.getBoundingClientRect()
    return { scrollTop: card.scrollTop, scrollable: card.scrollHeight > card.clientHeight, innerTop: Math.round(ir?.top ?? -1), cardTop: Math.round(cr.top), text: card.innerText.slice(0, 30) }
  })()`)
  assert.ok(flash && flash.text.includes('长文测试'), '闪卡第一张应是长文测试')
  assert.equal(flash.scrollTop, 0, '闪卡翻面后应从顶部开始，而不是居中裁掉头部')
  assert.ok(flash.innerTop >= flash.cardTop, `闪卡正文顶部不得高于卡片：${flash.innerTop} < ${flash.cardTop}`)
  assert.equal(flash.scrollable, true, '长文闪卡应可滚动')
  await closeOverlay()

  // 5) 放映：长文从顶部开始，←/→ 可翻页
  await clickText('放映')
  await until(`[...document.body.children].some((el) => el.hasAttribute('data-solid'))`, '放映浮层未打开')
  const show = await evaluate(`(() => {
    const overlay = [...document.body.children].find((el) => el.hasAttribute('data-solid'))
    const scroller = overlay?.querySelector('.ai-scroll')
    const title = [...(overlay?.querySelectorAll('div') || [])].find((el) => el.textContent === '长文测试')
    return { counter: overlay?.innerText.split('\\n')[0], scrollTop: scroller?.scrollTop, scrollable: !!scroller && scroller.scrollHeight > scroller.clientHeight,
      titleTop: Math.round(title?.getBoundingClientRect().top ?? -1), scrollerTop: Math.round(scroller?.getBoundingClientRect().top ?? -1) }
  })()`)
  assert.ok(show && /^1 \/ \d+$/.test(show.counter), `放映计数应从 1 开始：${JSON.stringify(show)}`)
  assert.equal(show.scrollTop, 0, '放映应从顶部开始')
  assert.ok(show.titleTop >= show.scrollerTop, '长文标题不得被居中裁到视口上方')
  assert.equal(show.scrollable, true, '长文放映应可滚动')
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true})); true`)
  await until(`[...document.body.children].find((el) => el.hasAttribute('data-solid'))?.innerText.startsWith('2 / ')`, '→ 键未翻页')
  await closeOverlay()

  // 6) AI 搜索不可用时明确回退提示（而不是静默什么都不发生）
  await setInput('搜索便签', '长文')
  await sleep(120)
  await clickText('AI 搜')
  await until(`document.body.innerText.includes('AI 搜索不可用')`, 'AI 搜索不可用时应提示已回退关键词匹配')
  await closeOverlay()

  // 7) 筛选空态 + 清空筛选（筛选收在「筛选」面板里，默认不占行）
  await evaluate(`(() => { const input = [...document.querySelectorAll('input')].find((i) => i.placeholder?.includes('搜索便签')); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(input, ''); input.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
  await sleep(150)
  await clickText('筛选')
  await sleep(160)
  await clickText('星标')
  await until(`document.querySelector('.notes-shell')?.innerText.includes('没有匹配的便签')`, '无结果时应显示空态')
  assert.ok(await clickText('清空筛选'), '空态应提供"清空筛选"')
  await until(`document.querySelectorAll('.notes-shell .ai-card').length > 0`, '清空筛选后应恢复卡片')

  // 8) 管理工具：只改真正有变化的便签（清理空行）
  await clickText('管理工具')
  await sleep(180)
  assert.ok(await clickText('清理空行'), '管理工具应包含"清理空行"')
  await until(`document.body.innerText.includes('已清理空行')`, '管理工具执行后应给出结果反馈')
  assert.ok(!/已清理空行 · 0 条/.test(await evaluate('document.body.innerText')), '有可清理便签时不应报 0 条')

  assert.deepEqual(await evaluate('window.__notesAuditErrors'), [], '便签交互期间不得出现 renderer 未处理异常')
  console.log('notes pagination, hydration, overlays, AI fallback and power tools Electron UI audit passed')
} finally {
  try {
    await Promise.race([cdp?.send('Runtime.evaluate', { expression: 'window.island.quitApp(); true', returnByValue: true }), sleep(800)])
  } catch { /* renderer may be gone */ }
  cdp?.close()
  if (child.exitCode === null) spawnSync('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  await rm(profile, { recursive: true, force: true, maxRetries: 12, retryDelay: 150 })
}
