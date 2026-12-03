import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
// 上一版实测的 DeepSeek 简写 + ask-v085 截图中的「发布判断 / 分支 Fork / 知识沉淀」。
// 保存在一个旧 p 内，而非提前归一化；在 SSR 与隔离水合两条路径上检验同一份内容。
const fixtureCode = 'const gates = [\n  ' + JSON.stringify('发布门禁 / 首次启动 / 旧配置迁移 / 卸载清理 / '.repeat(6)) + '\n];'
const wire = [
  { h: '定位' }, { p: '我是嵌入 Windows 顶部灵动岛工具中的编程助手。' },
  { t: 'h', text: '发布判断' }, { p: '先核对**发布门禁**，再记录 `SHA-256`。' },
  { ul: ['**分支 Fork**、切换、合并和重要上下文持久化', '气泡内追问、分析附着和异步分支隔离'] },
  { code: fixtureCode }, { note: '有具体问题直接描述即可。' },
].map((b) => JSON.stringify(b)).join(',\n')
const jsonExample = '{"h":"仅为示例"}'
const sampleMarkdown = '### 协议示例\n\n保留 `{"p":"内联"}` 与后文。\n\n```json\n' + jsonExample + '\n```\n\n1. 检查输入\n2. 核对结果\n\n| 不是表格 |\n\n![未完成\n\n![远程示意图](https://example.invalid/ask-image.png)'
const seed = {
  settings: { largeSize: true, autoConnect: false, clipWatch: false, sound: false }, islandWidth: 760, fullscreen: false, theme: 'aurora',
  askThread: [
    { role: 'user', text: '我们应该如何降低一个新产品上线的失败风险？', ts: 1 },
    { role: 'agent', modelLabel: 'DeepSeek · deepseek-flash', blocks: [{ t: 'p', text: wire }],
      variants: [{ id: 'v', label: '候选', blocks: [{ t: 'p', text: '{"h":"候选要点"}' }] }],
      analyses: [{ id: 'a', label: '检查漏洞', action: 'critique', blocks: [{ t: 'p', text: '{"note":"检查首次启动。"}' }], createdAt: 2,
        previous: { blocks: [{ t: 'p', text: '上一版分析结论' }], at: 1 } }],
      followups: [{ role: 'agent', blocks: [{ t: 'p', text: sampleMarkdown }] }], ts: 2 },
  ],
}

// 不监听端口、不写 out、不用 Electron/模型；真实 AskTab → IslandChat → Markdown 的源码标记冒烟。
if (process.argv.includes('--smoke')) {
  const { createServer } = await import('vite')
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const server = await createServer({ configFile: false, root, appType: 'custom', esbuild: { jsx: 'automatic' },
    server: { middlewareMode: true, ws: false, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } })
  try {
    // 仅提供惰性 bridge 导入所需的 window；任何意外调用 IPC 都让测试失败。
    globalThis.window = { island: new Proxy({}, { get: (_, key) => { throw new Error(`冒烟测试不应调用 IPC: ${String(key)}`) } }) }
    await server.ssrLoadModule('/src/renderer/src/bridge.ts')
    delete globalThis.window // 模块已捕获 stub；实际渲染仍使用 React/Framer 的 SSR 路径。
    const { AskTab } = await server.ssrLoadModule('/src/renderer/src/components/AskTab.tsx')
    const { looseBlocks } = await server.ssrLoadModule('/src/renderer/src/logic/chat.ts')
    const render = (messages) => renderToStaticMarkup(createElement(AskTab, {
      engine: 'llm', mode: 'fast', modelLabel: 'DeepSeek', models: [], sessions: [], prompts: [], clips: [],
      conv: { composer: { text: '', attachments: [] }, messages, enableQuote: true, onCancelAnalysis: () => {} },
    }))
    const streamingAnalysis = { id: 'b', label: '故障树', action: 'fta', blocks: [{ t: 'p', text: '正在逐层拆解中…' }], createdAt: 3, streaming: true,
      previous: { blocks: [{ t: 'p', text: '上一版故障树结论' }], at: 2 } }
    const smokeThread = [...seed.askThread, { role: 'agent', blocks: [{ t: 'p', text: '第二条回答' }], analyses: [streamingAnalysis], ts: 3 }]
    const html = render(smokeThread)
    const fresh = render(smokeThread.map((message, index) => index === 1 ? { ...message, blocks: looseBlocks(wire) } : message))
    assert.equal(html, fresh, '同样的模型原文经新解析与旧 p 水合应得到相同气泡')
    assert.match(html, /<h2>.*?定位.*?<\/h2>/s)
    assert.match(html, /<strong[^>]*>发布门禁<\/strong>/)
    assert.match(html, /<li[^>]*><strong[^>]*>分支 Fork<\/strong>/)
    assert.match(html, /<code>SHA-256<\/code>/)
    assert.match(html, /<pre[^>]*><code>const gates = \[/)
    assert.match(html, /<aside[^>]*aria-label="提示"[^>]*>.*?有具体问题直接描述即可。/s)
    assert.match(html, /<h2>.*?候选要点.*?<\/h2>/s)
    assert.match(html, /<aside[^>]*>[^]*?检查首次启动。/)
    // 高亮器会把 JSON 拆成 hljs span；先剥展示标签再按原始文本断言，避免把"只复制原文"的语义测丢
    assert.match(html.replace(/<span[^>]*>|<\/span>/g, ''), /<pre[^>]*><code[^>]*>\{&quot;h&quot;:&quot;仅为示例&quot;\}<\/code><\/pre>/)
    assert.match(html, /<ol[^>]*>/)
    assert.match(html, /\| 不是表格 \|/)
    assert.match(html, /!\[未完成/)
    assert.doesNotMatch(html, /<img\b|&quot;h&quot;:&quot;定位/)
    assert.equal((html.match(/aria-label="复制代码"/g) || []).length, 2)
    assert.match(html, /生成中/, '流式分析卡应显示生成中状态')
    assert.match(html, /停止/, '流式分析卡应提供停止入口')
    assert.match(html, /对比上一版/, '有历史版本时应提供对比入口')
    assert.match(html, /正在逐层拆解中/, '流式部分结果应实时渲染')
    console.log('AskTab SSR 通过：新旧主回答相同；候选、分析、追问、列表、提示和两处代码块均已渲染，无远程图片元素。')
  } finally { delete globalThis.window; await server.close() }
  process.exit(0)
}

const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms))

class Cdp {
  constructor(url) { this.seq = 0; this.pending = new Map(); this.ws = new WebSocket(url) }
  async open() {
    await new Promise((resolveOpen, reject) => {
      this.ws.addEventListener('open', resolveOpen, { once: true })
      this.ws.addEventListener('error', reject, { once: true })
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
    return new Promise((resolveSend, reject) => {
      this.pending.set(id, { resolve: resolveSend, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  close() { this.ws.close() }
}

async function waitForTarget(profile) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      // 只连接这个临时 profile 自己的 CDP，避免固定端口碰撞后把夹具写给别的实例。
      const port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0])
      if (!Number.isInteger(port) || port <= 0) throw new Error('CDP not ready')
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json())
      const target = targets.find((item) => item.type === 'page' && item.url === pathToFileURL(join(root, 'out', 'renderer', 'index.html')).href)
      if (target) return target
    } catch { /* renderer is still starting */ }
    await sleep(250)
  }
  throw new Error('等待 Electron renderer 超时')
}

// 每个主题用独立的冷启动存档。运行中的 App 会做 trailing save，不能和它抢写测试夹具。
async function auditTheme(narrow) {
const profile = await mkdtemp(join(tmpdir(), 'aiisland-ask-method-audit-'))
const theme = narrow ? 'control-center' : 'aurora'
await writeFile(join(profile, 'config.json'), JSON.stringify({ ...seed, theme, islandWidth: narrow ? 400 : 760, settings: { ...seed.settings, largeSize: !narrow } }), { flag: 'wx' })
const child = spawn(electron, [root, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`], {
  cwd: root,
  env: {
    ...process.env,
    ELECTRON_RENDERER_URL: '', // 统一构建后的产物，不连开发中的 renderer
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
  await cdp.send('Network.enable')
  await cdp.send('Network.setBlockedURLs', { urls: ['http://*', 'https://*'] })
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__askAuditErrors=[]; window.__askWrites=[];
    addEventListener('error', e => window.__askAuditErrors.push(e.message));
    addEventListener('unhandledrejection', e => window.__askAuditErrors.push(String(e.reason)));
    // 捕获应用实际交给 clipboard 的载荷，不读写用户的系统剪贴板。
    Object.defineProperty(navigator, 'clipboard', { configurable:true, value:{ writeText: async text => { window.__askWrites.push(text) } } });
  ` })

  const evaluate = async (expression) => {
    const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result.result?.value
  }
  const clickButton = (text) => evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find((item) => item.textContent?.trim().includes(${JSON.stringify(text)}))
    button?.click()
    return Boolean(button)
  })()`)
  const bodyText = () => evaluate('document.body.innerText')

  const until = async (expression, message) => {
    for (let i = 0; i < 60; i++) { if (await evaluate(expression).catch(() => false)) return; await sleep(100) }
    throw new Error(message)
  }
  const mainBody = '[data-message-index="1"] .ask-prose'
  const openFixture = async () => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: narrow ? 480 : 920, height: 900, deviceScaleFactor: 1, mobile: false })
    await until('!!window.island && !!document.querySelector("[data-main-tab]")', '问答宿主未就绪')
    await until(`(async () => { const saved = await window.island.loadState(); return saved?.theme === '${theme}' && saved?.askThread?.[1]?.modelLabel === 'DeepSeek · deepseek-flash' })()`, '未读到该主题的隔离存档')
    await cdp.send('Page.reload', { ignoreCache: true })
    await until(`document.documentElement.dataset.theme === '${narrow ? 'light' : 'dark'}' && !!document.querySelector('[data-main-tab="ask"]')`, '主题或问答分区未水合')
    if (await evaluate(`!!document.querySelector('.island-paused')`)) {
      await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'\\u0060',ctrlKey:true,bubbles:true}));true`)
    }
    await until(`!document.querySelector('.island-paused')`, '问答面板仍处于收起态')
    await evaluate(`(() => { const pin = document.querySelector('[title="贴住 / 取消贴住"]'); if (pin?.querySelector('svg')?.style.transform === 'rotate(38deg)') pin.click() })(); true`)
    await evaluate(`document.querySelector('[data-main-tab="ask"]').click(); true`)
    await until(`!!document.querySelector('${mainBody} h2')`, '未出现助手正文标题：检查构建是否包含本次修改')
    await evaluate(`document.querySelector('${mainBody} h2').scrollIntoView({block:'start',behavior:'instant'}); true`)
    await sleep(450)
    const metrics = await evaluate(`(() => {
      const body = document.querySelector('${mainBody}'), h = body.querySelector('h2'), p = body.querySelector('p')
      const pre = body.querySelector('pre'), {left, top, width, height} = h.getBoundingClientRect()
      const visible = h.contains(document.elementFromPoint(left + Math.min(width/2, 8), top + height/2))
      pre.scrollLeft = 32
      const result = { title: h.textContent, visible, heading: parseFloat(getComputedStyle(h).fontSize), font: parseFloat(getComputedStyle(p).fontSize),
        line: parseFloat(getComputedStyle(p).lineHeight), width: body.clientWidth, scroll: body.scrollWidth, viewport: innerWidth,
        // 正文必须跟着气泡内容区走（回归：76ch 固定上限会让宽面板右侧留大片空白）
        cardContent: (() => { const card = body.parentElement, cs = getComputedStyle(card); return card.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) })(),
        codeWidth: pre.clientWidth, codeScroll: pre.scrollWidth, offset: pre.scrollLeft, ink: getComputedStyle(p).color,
        strong: body.querySelector('li strong')?.textContent, inline: body.querySelector('p code')?.textContent, note: body.querySelector('aside')?.textContent,
        examples: [...document.querySelectorAll('${mainBody} pre code')].map(el => el.textContent),
        raw: body.innerText.includes('{"h":"定位"}'), remoteImgs: document.querySelectorAll('${mainBody} img[src^="http"]').length }
      pre.scrollLeft = 0; return result
    })()`)
    assert.equal(metrics.visible, true, '应在屏幕上看到助手标题，而非量到已收起的 DOM')
    assert.equal(metrics.title, '定位'); assert.equal(metrics.strong, '分支 Fork'); assert.equal(metrics.inline, 'SHA-256')
    assert.equal(metrics.note, '有具体问题直接描述即可。'); assert.equal(metrics.raw, false); assert.equal(metrics.remoteImgs, 0)
    assert.deepEqual(metrics.examples, [fixtureCode, jsonExample], '结构化代码与 Markdown 围栏均保持字面值')
    assert.ok(metrics.heading > metrics.font && metrics.font >= 13 && metrics.line >= 1.6 * metrics.font, '标题应有层次，正文有行距')
    assert.ok(metrics.width <= metrics.viewport && metrics.scroll <= metrics.width + 1, '不应撑宽气泡')
    assert.ok(Math.abs(metrics.width - metrics.cardContent) <= 1.5, `正文应填满气泡内容区：正文 ${metrics.width}px / 气泡 ${metrics.cardContent}px`)
    assert.ok(metrics.codeScroll > metrics.codeWidth && metrics.offset > 0, '长代码必须能独立横向滚动')
    console.log(`${theme}: 标题 ${metrics.heading}px / 正文 ${metrics.font}px / 行距 ${metrics.line}px；气泡 ${metrics.width}px；代码 ${metrics.codeWidth}/${metrics.codeScroll}px`)
    if (process.env.AIISLAND_AUDIT_SCREENSHOT) {
      const path = process.env.AIISLAND_AUDIT_SCREENSHOT.replace(/(?:\.png)?$/i, `-${theme}.png`)
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false })
      await writeFile(path, Buffer.from(shot.data, 'base64'))
    }
    assert.deepEqual(await evaluate('window.__askAuditErrors'), [])
    return metrics
  }
  const metrics = await openFixture()
  if (narrow) {
  assert.ok(await clickButton('分析回答'))
  await until(`document.body.innerText.includes('回答分析中心')`, '窄宽度下分析中心未展开')
  const narrowAnalysis = await evaluate(`(() => {
    const group = [...document.querySelectorAll('button')].find(el => el.textContent.trim() === '风险压力')
    const grid = group?.parentElement?.nextElementSibling, panel = grid?.parentElement
    if (!grid || !panel) return null
    return { panelWidth: panel.clientWidth, scroll: panel.scrollWidth, columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length }
  })()`)
  assert.ok(narrowAnalysis && narrowAnalysis.columns === 1 && narrowAnalysis.scroll <= narrowAnalysis.panelWidth + 1,
    `窄面板内方法卡片应单列且不溢出：${JSON.stringify(narrowAnalysis)}`)
    return metrics
  }

  for (const [i, expected] of [fixtureCode, jsonExample].entries()) {
    await evaluate(`document.querySelectorAll('${mainBody} button[aria-label="复制代码"]')[${i}].click(); true`)
    assert.equal(await evaluate('window.__askWrites.at(-1)'), expected, '两种代码块都只复制原始代码')
  }
  const selected = await evaluate(`(() => {
    const node = document.querySelector('${mainBody} li strong'), range = document.createRange(), selection = getSelection()
    range.selectNodeContents(node); selection.removeAllRanges(); selection.addRange(range)
    node.dispatchEvent(new MouseEvent('contextmenu', { bubbles:true, cancelable:true }))
    return selection.toString()
  })()`)
  assert.equal(selected, '分支 Fork')
  await until(`!!document.querySelector('textarea[placeholder^="写下你对这段"]')`, '选区右键应弹出引用备注框')
  assert.ok(await clickButton('贴入输入区'))
  await until(`document.querySelector('[title="移除引用"]')?.parentElement?.innerText.includes('分支 Fork')`, '送入输入区的应是选中原句')
  await evaluate(`document.querySelector('[title="移除引用"]').click(); true`)

  assert.match(await bodyText(), /本轮回答方法/, '输入区应显示本轮回答方法入口')
  assert.equal(await clickButton('默认回答'), true, '默认回答入口应可展开')
  await sleep(180)
  const selectorText = await bodyText()
  assert.match(selectorText, /智能推荐/, '回答方法选择器应提供本地智能推荐')
  assert.match(selectorText, /情景规划/, '当前风险问题应推荐情景规划')
  assert.match(selectorText, /仅影响下一次发送/, '应明确方法的单轮作用域')
  assert.equal(await clickButton('推理求解'), true, '应能切换回答方法分类')
  await sleep(100)
  assert.match(await bodyText(), /第一性原理/, '推理求解分类应包含第一性原理')
  assert.equal(await clickButton('第一性原理'), true, '应能选择第一性原理')
  await sleep(150)
  const selectedText = await bodyText()
  assert.match(selectedText, /第一性原理/, '选择后输入区应清楚显示当前方法')
  assert.match(selectedText, /基本事实 → 约束 → 从零推导/, '选择后应显示方法的预期结构')

  const composer = await evaluate(`(() => {
    const marker = [...document.querySelectorAll('*')].find((item) => item.children.length === 0 && item.textContent?.trim() === '本轮回答方法')
    const panel = marker?.parentElement?.parentElement
    const rect = panel?.getBoundingClientRect()
    return rect ? { left: rect.left, right: rect.right, width: rect.width, viewport: innerWidth, scrollWidth: panel.scrollWidth } : null
  })()`)
  assert.ok(composer, '应找到回答方法输入面板')
  assert.ok(composer.left >= 0 && composer.right <= composer.viewport + 1, `回答方法面板不得越界：${JSON.stringify(composer)}`)
  assert.ok(composer.scrollWidth <= composer.width + 1, `回答方法面板不得产生水平溢出：${JSON.stringify(composer)}`)

  assert.equal(await clickButton('分析回答'), true, '回答气泡应能打开分析中心')
  await sleep(180)
  const analysisText = await bodyText()
  assert.match(analysisText, /回答分析中心/, '应显示回答分析中心')
  assert.match(analysisText, /事实证据/, '分析中心应包含证据类方法')
  assert.match(analysisText, /风险压力/, '分析中心应包含风险类方法')
  assert.match(analysisText, /决策取舍/, '分析中心应包含决策类方法')
  assert.match(analysisText, /不改变后续上下文/, '应明确气泡分析不污染主会话')
  assert.equal(await clickButton('对比上一版'), true, '完成的分析应可展开上一版对比')
  await sleep(120)
  const compareText = await bodyText()
  assert.match(compareText, /上一版 ·/, '对比视图应标注上一版与时间')
  assert.match(compareText, /上一版分析结论/, '对比视图应渲染上一版正文')
  assert.equal(await clickButton('收起对比'), true, '对比视图应可收起')
  await sleep(100)
  assert.doesNotMatch(await bodyText(), /上一版分析结论/, '收起后不应继续占用回答空间')
  if (process.env.AIISLAND_AUDIT_SCREENSHOT) {
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false })
    await writeFile(process.env.AIISLAND_AUDIT_SCREENSHOT, Buffer.from(shot.data, 'base64'))
  }

  assert.equal(await clickButton('分析回答'), true, '应能关闭分析中心')
  await sleep(100)
  assert.equal(await evaluate(`(() => {
    const buttons = [...document.querySelectorAll('button')].filter((item) => item.textContent?.trim() === '更多')
    buttons.at(-1)?.click()
    return buttons.length > 0
  })()`), true, '回答气泡应能打开更多菜单')
  await sleep(100)
  const moreText = await bodyText()
  assert.match(moreText, /上下文/, '更多菜单应按任务分组')
  assert.match(moreText, /引用整条回答/, '更多菜单应提供整条引用')
  assert.match(moreText, /从这里建分支/, '更多菜单应保留气泡级 Fork')
  assert.match(moreText, /保存到知识库/, '更多菜单应保留知识沉淀')
  assert.ok(await clickButton('复制回答'))
  const copied = await evaluate('window.__askWrites.at(-1)')
  assert.ok(copied.startsWith('## 定位\n\n我是嵌入 Windows') && copied.includes('- **分支 Fork**') && copied.includes(fixtureCode) && !copied.includes('{"h":"定位"}'), '整条复制应来自旧存档解包后的正文')
  await evaluate(`document.querySelector('[data-message-index="1"]').querySelectorAll('button').forEach(b => { if (b.textContent.trim() === '更多') b.click() }); true`)
  assert.ok(await clickButton('引用整条回答'))
  assert.equal(await evaluate(`document.querySelector('[title="移除引用"]')?.previousElementSibling?.textContent`), copied, '整条引用与复制必须一致')

  assert.deepEqual(await evaluate('window.__askAuditErrors'), [], '问答交互期间不得出现 renderer 未处理异常')
  return metrics
} finally {
  try {
    await Promise.race([
      cdp?.send('Runtime.evaluate', { expression: 'window.island.quitApp(); true', returnByValue: true }),
      sleep(800)
    ])
  } catch { /* renderer may already be gone */ }
  cdp?.close()
  if (child.exitCode === null) {
    spawnSync('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 12, retryDelay: 150 })
}
}

const light = await auditTheme(true), dark = await auditTheme(false)
assert.ok(light.width < dark.width, '窄屏必须真正减少正文字宽')
assert.notEqual(light.ink, dark.ink, '浅色与深色使用不同的正文墨色')
console.log('ask typography, selection, copy and methodology Electron UI audit passed')
