// 待办分区真实 Electron 审计：脏数据水合、归档箱、二次确认删除、估时输入、看板搜索、筛选空态、浅色原生控件。
// 运行：node scripts/audit-todo-ui.mjs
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

const todo = (i, over = {}) => ({
  id: 100 + i,
  text: `任务 ${i}`,
  done: false,
  priority: 3,
  status: 'todo',
  createdAt: now - i * 60000,
  ...over
})

const todos = [
  todo(1, { text: '准备周会材料', due: now + 3600000 }),
  todo(2, { text: '写季度总结', status: 'doing' }),
  todo(3, { text: '唯一搜索词任务' }),
  todo(4, { text: '已完成测试', done: true, status: 'done', doneAt: now }),
  todo(5, { text: '归档的任务', archived: true }),
  todo(6, { text: '始终归档', archived: true }),
  // 脏数据：缺 text/priority/tags/status
  { id: 9001, due: Number.NaN }
]

const seed = {
  settings: { largeSize: false, autoConnect: false, clipWatch: false, sound: false },
  islandWidth: 468,
  fullscreen: false,
  theme: 'control-center',
  todos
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

const profile = await mkdtemp(join(tmpdir(), 'aiisland-todo-audit-'))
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
    window.__todoAuditErrors=[];
    addEventListener('error', e => window.__todoAuditErrors.push(e.message));
    addEventListener('unhandledrejection', e => window.__todoAuditErrors.push(String(e.reason)));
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
  const clickText = (text) => evaluate(`(() => {
    const el = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === ${JSON.stringify(text)} || b.textContent?.trim().startsWith(${JSON.stringify(text)}))
    el?.click(); return Boolean(el)
  })()`)
  const bodyText = () => evaluate('document.body.innerText')
  const setInput = (placeholder, value) => evaluate(`(() => {
    const el = [...document.querySelectorAll('input')].find((i) => i.placeholder?.includes(${JSON.stringify(placeholder)}))
    if (!el) return false
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(el, ${JSON.stringify(value)})
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)

  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 468, height: 900, deviceScaleFactor: 1, mobile: false })
  await until('!!window.island && !!document.querySelector("[data-main-tab]")', '应用未就绪')
  await until(`(async () => (await window.island.loadState())?.todos?.length === ${todos.length})()`, '未读到隔离待办存档')
  await cdp.send('Page.reload', { ignoreCache: true })
  await until(`!!document.querySelector('[data-main-tab="todos"]')`, '待办分区未水合')
  if (await evaluate(`!!document.querySelector('.island-paused')`)) {
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'\\u0060',ctrlKey:true,bubbles:true}));true`)
  }
  await until(`!document.querySelector('.island-paused')`, '面板仍处于收起态')
  await evaluate(`document.querySelector('[data-main-tab="todos"]').click(); true`)
  await until(`!!document.querySelector('[data-todo-id]')`, '待办行未渲染')

  // 1) 浅色主题下原生控件跟随 color-scheme
  assert.equal(await evaluate('getComputedStyle(document.documentElement).colorScheme'), 'light', '浅色主题应把 color-scheme 设为 light')

  // 2) 脏数据归一化 + 归档任务不进入主列表/统计
  let text = await bodyText()
  assert.ok(text.includes('未命名任务'), '缺字段的旧待办应显示为未命名任务而不是白屏')
  assert.ok(!text.includes('归档的任务') && !text.includes('始终归档'), '归档任务不应出现在待办列表')
  assert.match(text, /全部 4/, '顶部"全部"统计应排除归档任务')

  // 3) 估时输入可正常输入 15（受控输入曾把首字符钳成 5）
  await evaluate(`document.querySelector('[data-todo-id="101"] [title^="详情"]')?.click(); true`)
  await until(`!!document.querySelector('input[placeholder="估时"]')`, '任务详情未展开')
  await evaluate(`(() => { const el = document.querySelector('input[placeholder="估时"]'); el.value = '15'; el.dispatchEvent(new Event('input', { bubbles: true })); el.blur(); return true })()`)
  await until(`document.querySelector('input[placeholder="估时"]')?.value === '15'`, '估时输入 15 后不应被改回 5')

  // 4) 归档箱：查看 → 恢复
  assert.ok(await clickText('归档 2'), '应提供归档入口')
  await until(`document.body.innerText.includes('归档的任务') && document.body.innerText.includes('始终归档')`, '归档箱未显示已归档任务')
  assert.ok(await clickText('恢复'), '归档箱应提供恢复')
  await until(`document.body.innerText.includes('归档的任务') && document.body.innerText.includes('准备周会材料')`, '恢复后任务应回到主列表')
  await sleep(120)

  // 5) 单条删除两段式确认
  const before = await evaluate(`document.querySelectorAll('[data-todo-id]').length`)
  await evaluate(`document.querySelector('[data-todo-id="9001"] button[aria-label="删除任务"]')?.click(); true`)
  await until(`document.body.innerText.includes('再点一次删除这条任务')`, '首次删除应要求二次确认')
  assert.equal(await evaluate(`document.querySelectorAll('[data-todo-id]').length`), before, '第一次点击不能删除任务')
  await evaluate(`document.querySelector('[data-todo-id="9001"] button[aria-label="删除任务"]')?.click(); true`)
  await until(`!document.querySelector('[data-todo-id="9001"]')`, '第二次点击应删除任务')

  // 6) 看板：排除归档 + 搜索生效
  await evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === '看板')?.click(); true`)
  // 看板默认折叠三列（先看计数分布，需要时再展开）
  await until(`document.querySelectorAll('.board-card').length === 0 && document.body.innerText.includes('已完成')`, '看板应默认折叠')
  await evaluate(`[...document.querySelectorAll('[title="展开此栏"]')].forEach((el) => el.click()); true`)
  await until(`document.querySelectorAll('.board-card').length > 0`, '展开列后看板未渲染')
  assert.ok(!(await bodyText()).includes('始终归档'), '看板不应显示归档任务')
  const boardAll = await evaluate(`document.querySelectorAll('.board-card').length`)
  await setInput('搜索', '唯一搜索词任务')
  await until(`document.querySelectorAll('.board-card').length === 1`, '看板搜索应过滤卡片')
  assert.ok(boardAll > 1, '看板初始应有多个任务')
  await evaluate(`(() => { const el = [...document.querySelectorAll('input')].find((i) => i.placeholder?.includes('搜索')); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(el, ''); el.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)

  // 7) 筛选空态 + 清空筛选（种子任务全为普通优先级）
  await evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith('待办 '))?.click(); true`)
  await until(`document.body.innerText.includes('高优先')`, '未回到待办视图')
  assert.ok(await clickText('高优先'), '应有高优先筛选')
  await until(`document.body.innerText.includes('没有符合筛选的任务')`, '筛选无结果时应显示正确空态')
  assert.ok(await clickText('清空筛选'), '空态应提供清空筛选')
  await until(`document.querySelectorAll('[data-todo-id]').length > 0`, '清空筛选后应恢复任务')

  // 8) 清空已完成两段式确认
  await evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === '已完成')?.click(); true`)
  await until(`document.body.innerText.includes('已完成测试')`, '已完成视图未显示任务')
  assert.ok(await clickText('清空'), '已完成视图应提供清空')
  await until(`document.body.innerText.includes('确认清空')`, '清空应要求二次确认')
  assert.ok(await clickText('确认清空'), '确认清空按钮不可用')
  await until(`document.body.innerText.includes('还没有完成的任务')`, '清空后应显示空态')

  // 9) 468 窄面板：搜索框不被挤出、看板列标题不逐字竖排
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 468, height: 900, deviceScaleFactor: 1, mobile: false })
  await evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith('待办 '))?.click(); true`)
  await until(`!!document.querySelector('input[placeholder="搜索…"]')`, '窄面板待办视图未恢复')
  const narrow = await evaluate(`(() => {
    const input = [...document.querySelectorAll('input')].find((i) => i.placeholder === '搜索…')
    const r = input?.getBoundingClientRect()
    return { right: r?.right ?? 9999, width: r?.width ?? 0, viewport: innerWidth, docScroll: document.documentElement.scrollWidth }
  })()`)
  assert.ok(narrow.width > 80 && narrow.right <= narrow.viewport + 1, `468 宽下搜索框必须在面板内：${JSON.stringify(narrow)}`)
  assert.ok(narrow.docScroll <= narrow.viewport + 1, '窄面板不应出现整页横向滚动')
  await evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === '看板')?.click(); true`)
  await until(`document.body.innerText.includes('进行中')`, '看板未渲染')
  const boardLabel = await evaluate(`(() => {
    const labels = [...document.querySelectorAll('span')].filter((s) => s.textContent?.trim() === '进行中').map((s) => {
      const r = s.getBoundingClientRect()
      return { width: Math.round(r.width), height: Math.round(r.height), whiteSpace: getComputedStyle(s).whiteSpace }
    })
    return labels.find((l) => l.whiteSpace === 'nowrap') || labels[0] || null
  })()`)
  assert.ok(boardLabel && boardLabel.height <= 24 && boardLabel.width >= 24 && boardLabel.whiteSpace === 'nowrap', `看板列标题不得逐字竖排：${JSON.stringify(boardLabel)}`)

  assert.deepEqual(await evaluate('window.__todoAuditErrors'), [], '待办交互期间不得出现 renderer 未处理异常')
  console.log('todo hydration, archive, confirmations, estimate input, board search and empty states Electron UI audit passed')
} finally {
  try {
    await Promise.race([cdp?.send('Runtime.evaluate', { expression: 'window.island.quitApp(); true', returnByValue: true }), sleep(800)])
  } catch { /* gone */ }
  cdp?.close()
  if (child.exitCode === null) spawnSync('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  await rm(profile, { recursive: true, force: true, maxRetries: 12, retryDelay: 150 })
}
