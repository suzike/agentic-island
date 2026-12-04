// 问答富视觉块隔离审计：注入一条含全部七种块（cards/stats/table/compare/timeline/chart/callout）的回答，
// 验证结构、横向溢出、渲染异常与深浅主题，并输出截图供人工复核。
// 运行：node scripts/audit-answer-blocks.mjs   （需先 npm run build）

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms))
const exportRoot = join(root, 'out', 'audit-export')

const demoBlocks = [
  { t: 'p', text: '下面按**交付物 / 结构 / 技术要点**分组说明。普通解释仍然是段落，视觉块只出现在内容本身适合的时候。' },
  {
    t: 'stats',
    stats: [
      { label: '渲染帧率', value: '30', unit: 'fps', delta: '+8%', tone: 'success' },
      { label: '首屏耗时', value: '0.8', unit: 's', delta: '-12%', tone: 'info' },
      { label: '包体积', value: '1.2', unit: 'MB', delta: '+3%', tone: 'warn' }
    ]
  },
  {
    t: 'cards',
    title: '交付物',
    cards: [
      { title: 'SVG 配图', text: '1200×960 纯手写矢量，无外部依赖', icon: 'file', tone: 'accent', tags: ['主交付物'] },
      { title: '预览图', text: '用于快速查看实际渲染效果', icon: 'chart' },
      { title: '生成脚本', text: '改文案后重跑即可；脚本里已经固定了字体、边距与导出尺寸，避免每次手调；并且会把预览图一起重渲染，保证交付物与说明始终一致。如果后续要出公众号版，只需要替换标题与印章两处文案，其余布局会按新内容自动重排，不需要再动 SVG 坐标。导出前还会先跑一次无头渲染，确认所有文字都在画布内；如果发现溢出，会把字号自动降一档并给出提示。', icon: 'code', tone: 'info', tags: ['可编辑'] }
    ]
  },
  {
    t: 'table',
    head: ['文件', '说明', '状态'],
    rows: [
      ['write-docs-while-hot.svg', '主交付物，1200×960', '已渲染'],
      ['preview.png', '渲染预览图', '自检通过'],
      ['gen_svg.py', '生成脚本，改文案后重跑', '可编辑']
    ],
    align: ['l', 'l', 'c'],
    highlight: [0]
  },
  {
    t: 'compare',
    left: { title: '方案 A · 深色终端风', items: ['适合公众号 / GitHub', '对比度高'] },
    right: { title: '方案 B · 浅色阅读版', items: ['适合手机阅读', '800×1200 竖版'], tone: 'success' },
    verdict: '先出深色版，移动端再做竖版'
  },
  {
    t: 'timeline',
    timeline: [
      { title: '采集', text: '12.5Hz 记录光标轨迹；采样频率与录像时钟对齐，导出期再重建运镜', tone: 'info' },
      { title: '合成', text: '画布合成与运镜', tone: 'accent' },
      { title: '导出', text: '读回元数据自检' }
    ]
  },
  {
    t: 'chart',
    kind: 'bar',
    title: '信息保真度衰减',
    unit: '%',
    data: [
      { label: '刚跑通', value: 95 },
      { label: '1 小时后', value: 78 },
      { label: '次日', value: 52 },
      { label: '一周后', value: 30 }
    ]
  },
  {
    t: 'chart',
    kind: 'line',
    title: '长会话留存',
    unit: '%',
    data: [
      { label: 'D1', value: 88 },
      { label: 'D3', value: 64 },
      { label: 'D7', value: 42 },
      { label: 'D14', value: 28 }
    ]
  },
  {
    t: 'chart',
    kind: 'donut',
    title: '耗时分布',
    unit: 's',
    data: [
      { label: '采集', value: 42 },
      { label: '渲染', value: 26 },
      { label: '导出', value: 18 },
      { label: '其他', value: 8 }
    ]
  },
  { t: 'code', text: 'npm run build\n# 输出：out/renderer/index.html' },
  { t: 'p', text: '```island:viz\n{"t":"chart","kind":"bar","title":"围栏图表","data":[{"label":"A","value":3}]}\n```' },
  { t: 'callout', tone: 'danger', title: '边界条件', text: '语义色只表含义：危险用于禁止项，不用来吸引眼球。' },
  { t: 'callout', tone: 'success', title: '自检通过', text: '8.8s · 30fps · H264（读回成品元数据）' },
  { t: 'note', text: '普通说明仍然是 note / p / ul —— 视觉块不是模板。' }
]

const seed = {
  settings: { largeSize: false, autoConnect: false, clipWatch: false, sound: false },
  islandWidth: 760,
  fullscreen: false,
  theme: 'aurora',
  askThread: [
    { role: 'user', text: '把这次交付说明成可视化的一屏', ts: 1 },
    { role: 'agent', modelLabel: 'DeepSeek · deepseek-flash', blocks: demoBlocks, ts: 2 }
  ]
}

/** 压力数据：超长 URL / 无空格串 / 超长数值 / 超长标题，验证不换乱、不越界 */
const stressBlocks = [
  { t: 'p', text: '压力测试：以下内容都超出常规长度，不得乱码、错位或越界。' },
  {
    t: 'stats',
    stats: [
      { label: '一个非常非常长的指标名称用来测试截断与换行行为是否稳定', value: '123456789012', unit: '毫秒每秒', delta: '+123456789%', tone: 'warn' }
    ]
  },
  {
    t: 'cards',
    cards: [
      {
        title: '标题很长很长很长很长很长很长很长很长很长很长的卡片',
        text: `正文包含超长 URL：https://example.com/${'a'.repeat(180)} 以及连续中文${'测'.repeat(120)}`,
        icon: 'file', tone: 'info',
        tags: ['标签很长很长很长很长很长很长的第一个', 'SECOND-VERY-LONG-TAG']
      },
      { title: 'SHORT', text: '短文本' }
    ]
  },
  {
    t: 'table',
    head: ['列一', '列二', '列三', '列四', '列五', '列六'],
    rows: [[`https://example.com/${'b'.repeat(120)}`, '很长的中文单元格'.repeat(12), '12345678901234567890', 'c'.repeat(80), '短', 'x'.repeat(60)]]
  },
  {
    t: 'compare',
    left: { title: `一个非常长的左侧标题用来测试省略号行为${'左'.repeat(20)}`, items: ['项目'.repeat(60)] },
    right: { title: '右', items: ['y'.repeat(150)] }
  },
  { t: 'timeline', timeline: [{ title: '阶段标题'.repeat(20), text: '说明'.repeat(150) }, { title: '第二阶段' }] },
  {
    t: 'chart', kind: 'bar', title: '超长图表标题'.repeat(10), unit: '超长单位',
    data: [{ label: '一个非常长的数据标签'.repeat(4), value: 123456.789 }, { label: 'B', value: -42 }]
  },
  { t: 'chart', kind: 'line', data: [{ label: 'X'.repeat(40), value: 0.123456 }, { label: 'Y', value: 999999999 }] },
  { t: 'chart', kind: 'donut', data: [{ label: 'Z'.repeat(40), value: 123456789 }, { label: 'W', value: 1 }] },
  { t: 'callout', tone: 'danger', title: '标题'.repeat(30), text: '正文'.repeat(300) }
]

const stressSeed = {
  ...seed,
  askThread: [
    { role: 'user', text: '压力测试', ts: 1 },
    { role: 'agent', modelLabel: 'DeepSeek · deepseek-flash', blocks: stressBlocks, ts: 2 }
  ]
}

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

async function audit({ narrow = false, stress = false } = {}) {
  const profile = await mkdtemp(join(tmpdir(), 'aiisland-answer-blocks-audit-'))
  const outDir = join(exportRoot, stress ? 'stress' : narrow ? 'narrow' : 'wide')
  await rm(outDir, { recursive: true, force: true })
  await mkdir(outDir, { recursive: true })
  const theme = narrow ? 'control-center' : 'aurora'
  const width = narrow ? 420 : 760
  await writeFile(join(profile, 'config.json'), JSON.stringify({ ...(stress ? stressSeed : seed), theme, islandWidth: width }), { flag: 'wx' })
  const child = spawn(electron, [root, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`], {
    cwd: root,
    env: {
      ...process.env,
      ELECTRON_RENDERER_URL: '',
      AIISLAND_SKIP_HOOKS: '1',
      AIISLAND_ALLOW_AUDIT_INSTANCE: '1',
      AIISLAND_AUDIT_USER_DATA: profile,
      AIISLAND_AUDIT_EXPORT_DIR: outDir,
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
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.__answerBlockErrors=[]; addEventListener('error', e => window.__answerBlockErrors.push(e.message)); addEventListener('unhandledrejection', e => window.__answerBlockErrors.push(String(e.reason)));`
    })

    const evaluate = async (expression) => {
      const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'evaluate failed')
      return result.result.value
    }
    const until = async (expression, label, timeout = 20000) => {
      const started = Date.now()
      while (Date.now() - started < timeout) {
        if (await evaluate(expression)) return
        await sleep(200)
      }
      throw new Error(`等待超时：${label}`)
    }
    const shot = async (name) => {
      const result = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false })
      const data = Buffer.from(result.data, 'base64')
      const path = join(root, 'out', name)
      await writeFile(path, data)
      return { path, width: data.readUInt32BE(16), height: data.readUInt32BE(20) }
    }

    await until(`!!window.island && !!document.querySelector('[data-main-tab]')`, '问答宿主未就绪')
    await until(`(async () => { const saved = await window.island.loadState(); return (saved?.askThread?.[1]?.blocks?.length || 0) > 5 })()`, '未读到富块隔离存档')
    await cdp.send('Page.reload', { ignoreCache: true })
    await until(`document.documentElement.dataset.theme === '${narrow ? 'light' : 'dark'}' && !!document.querySelector('[data-main-tab="ask"]')`, '主题或问答分区未水合')
    if (await evaluate(`!!document.querySelector('.island-paused')`)) {
      await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'\\u0060',ctrlKey:true,bubbles:true}));true`)
    }
    await until(`!document.querySelector('.island-paused')`, '问答面板仍处于收起态')
    await evaluate(`document.querySelector('[data-main-tab="ask"]').click(); true`)
    await until(`!!document.querySelector('[data-message-index="1"] [data-block="callout"]')`, '富块未渲染')
    // 等 stats 计数与图表绘制动画走完，截图才是稳定态
    await sleep(1400)

    const inspect = await evaluate(`(() => {
      const root = document.querySelector('[data-message-index="1"]')
      const prose = root?.querySelector('.ask-prose')
      const all = (selector) => Array.from(root?.querySelectorAll(selector) || [])
      return {
        blocks: all('[data-block]').map((el) => el.dataset.block),
        cards: all('[data-block="cards"] .answer-card').length,
        tables: all('[data-block="table"] table').length,
        chartKinds: all('[data-block="chart"]').map((el) => el.dataset.chart),
        svgs: all('[data-block="chart"] svg[role="img"]').length,
        timelineItems: all('[data-block="timeline"] > div').length,
        stats: all('[data-block="stats"] > div').length,
        compareSides: all('[data-block="compare"] > div:first-of-type > div').length,
        callouts: all('[data-block="callout"]').map((el) => el.innerText.slice(0, 30)),
        overflow: all('[data-block]').filter((el) => el.scrollWidth > el.clientWidth + 2).map((el) => el.dataset.block),
        proseOverflow: (() => { const prose = root?.querySelector('.ask-prose'); return prose ? prose.scrollWidth - prose.clientWidth : 0 })(),
        bubble: (() => {
          const prose = root?.querySelector('.ask-prose')
          const card = prose?.parentElement
          if (!prose || !card) return null
          const cs = getComputedStyle(card)
          return {
            prose: prose.clientWidth,
            cardInner: Math.round(card.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight))
          }
        })(),
        rawJson: /"t"\\s*:/.test(prose?.innerText || ''),
        errors: window.__answerBlockErrors
      }
    })()`)

    // 两种模式都适用的硬指标：不溢出、不露 JSON、气泡宽度跟随、无渲染异常
    assert.deepEqual(inspect.overflow, [], `${stress ? '压力数据' : '常规数据'}下视觉块不得横向溢出`)
    assert.ok(inspect.proseOverflow <= 2, `正文横向溢出 ${inspect.proseOverflow}px`)
    assert.ok(inspect.bubble && Math.abs(inspect.bubble.prose - inspect.bubble.cardInner) <= 2, `正文应跟随气泡内容区：prose=${inspect.bubble?.prose} cardInner=${inspect.bubble?.cardInner}`)
    assert.ok(inspect.bubble.prose >= (narrow ? 260 : 560), `气泡宽度不得变窄：${inspect.bubble.prose}px`)
    assert.equal(inspect.rawJson, false, '气泡里不得露出协议 JSON 原文')
    assert.deepEqual(inspect.errors, [], '渲染期间不得出现未处理异常')

    if (stress) {
      const only = await shot(`audit-answer-blocks-stress-${narrow ? 'narrow' : 'wide'}.png`)
      console.log(`✓ 压力数据（${narrow ? '窄宽/浅色' : '宽面板/深色'}）：${inspect.blocks.length} 个块，无溢出、无异常`)
      console.log(`  截图 ${only.path}`)
      return inspect
    }

    assert.deepEqual(inspect.chartKinds.slice(0, 3), ['bar', 'line', 'donut'], '三种图表都应渲染')
    assert.ok(inspect.chartKinds.length >= 4, 'island:viz 围栏图表也应渲染')
    assert.ok(inspect.blocks.length >= 10, `视觉块数量不足：${inspect.blocks.join(',')}`)
    assert.equal(inspect.cards, 3, '三张交付物卡片')
    assert.equal(inspect.tables, 1, '表格应渲染')
    assert.equal(inspect.svgs, 2, '折线 + 环形应各有一个 SVG')
    assert.equal(inspect.timelineItems, 3, '时间线三段')
    assert.equal(inspect.stats, 3, '三个指标')
    assert.equal(inspect.compareSides, 2, '对照两栏')
    assert.equal(inspect.callouts.length, 3, '两条语义提示 + note 统一为引文样式')

    // 分段截图：开头（段落/指标/卡片）、中段（表格/对照/时间线）、底部（图表/提示）
    const suffix = narrow ? 'narrow-light' : 'wide-dark'
    await evaluate(`document.querySelector('[data-message-index="0"]')?.scrollIntoView({ block: 'start', behavior: 'instant' }); true`)
    await sleep(500)
    const first = await shot(`audit-answer-blocks-${suffix}-1-top.png`)
    await evaluate(`document.querySelector('[data-message-index="1"] [data-block="table"]')?.scrollIntoView({ block: 'center', behavior: 'instant' }); true`)
    await sleep(400)
    const second = await shot(`audit-answer-blocks-${suffix}-2-mid.png`)
    await evaluate(`document.querySelector('[data-message-index="1"] [data-block="callout"]')?.scrollIntoView({ block: 'center', behavior: 'instant' }); true`)
    await sleep(400)
    const third = await shot(`audit-answer-blocks-${suffix}-3-bottom.png`)

    // —— 交互验证：切换图表类型、折线 crosshair、表格排序、长文展开 ——
    const barsBefore = await evaluate(`document.querySelectorAll('[data-block="chart"][data-chart="bar"]').length`)
    await evaluate(`document.querySelector('[data-block="chart"][data-chart="bar"] [title="切换为折线图"]')?.click(); true`)
    await sleep(350)
    const barsAfter = await evaluate(`document.querySelectorAll('[data-block="chart"][data-chart="bar"]').length`)
    assert.equal(barsAfter, barsBefore - 1, '图表类型切换应把条形改为折线')

    const point = await evaluate(`(() => {
      const svg = document.querySelector('[data-block="chart"][data-chart="line"] svg[role="img"]')
      svg.scrollIntoView({ block: 'center', behavior: 'instant' })
      const rect = svg.getBoundingClientRect()
      svg.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true, pointerType: 'mouse',
        clientX: rect.left + rect.width * 0.42,
        clientY: rect.top + rect.height * 0.5
      }))
      return { x: rect.left, y: rect.top, width: rect.width }
    })()`)
    await sleep(260)
    const tip = await evaluate(`document.querySelector('[data-chart-tip]')?.innerText?.trim() || ''`)
    if (!tip) {
      const debug = await evaluate(`(() => {
        const svg = document.querySelector('[data-block="chart"][data-chart="line"] svg[role="img"]')
        const rect = svg?.getBoundingClientRect()
        return {
          svg: !!svg,
          rect: rect ? { left: Math.round(rect.left), top: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) } : null,
          pointerEvent: typeof PointerEvent,
          charts: Array.from(document.querySelectorAll('[data-block="chart"]')).map((el) => el.dataset.chart),
          tips: document.querySelectorAll('[data-chart-tip]').length
        }
      })()`)
      console.log('  crosshair 诊断：', JSON.stringify(debug))
    }
    assert.ok(tip.length > 0, '折线 crosshair 应显示读数')

    const rowBefore = await evaluate(`document.querySelector('[data-block="table"] tbody tr')?.innerText || ''`)
    await evaluate(`document.querySelector('[data-block="table"] th')?.click(); true`)
    await sleep(200)
    const rowAfter = await evaluate(`document.querySelector('[data-block="table"] tbody tr')?.innerText || ''`)
    assert.notEqual(rowAfter, rowBefore, '点击表头应改变行顺序')
    assert.ok(await evaluate(`!!document.querySelector('[data-block="table"] th svg')`), '排序列表头应显示方向箭头')

    const cardTextSelector = '[data-block="cards"] .answer-card:nth-child(3) > div:nth-of-type(2)'
    const clampBefore = await evaluate(`(() => {
      const el = document.querySelector('${cardTextSelector}')
      return { clamp: getComputedStyle(el).webkitLineClamp, height: el.clientHeight }
    })()`)
    await evaluate(`document.querySelector('[data-block="cards"] .answer-card:nth-child(3)')?.click(); true`)
    await sleep(220)
    const clampAfter = await evaluate(`(() => {
      const el = document.querySelector('${cardTextSelector}')
      return { clamp: getComputedStyle(el).webkitLineClamp, height: el.clientHeight }
    })()`)
    assert.equal(clampBefore.clamp, '3', '长文卡片默认应按 3 行截断')
    assert.ok(clampAfter.height > clampBefore.height + 4, '点击后应展开全文')

    await evaluate(`document.querySelector('[data-block="chart"][data-chart="line"]')?.scrollIntoView({ block: 'center', behavior: 'instant' }); true`)
    await sleep(200)
    const fourth = await shot(`audit-answer-blocks-${suffix}-4-interactive.png`)

    // —— 导出卡：真实渲染 PNG（审计实例把保存框落到 out/audit-export） ——
    const clickText = async (selector, label) => {
      const clicked = await evaluate(`(() => {
        const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((node) => node.textContent?.trim().includes(${JSON.stringify(label)}))
        el?.click()
        return Boolean(el)
      })()`)
      if (!clicked) {
        const labels = await evaluate(`[...document.querySelectorAll('button')].map((button) => (button.textContent || '').trim()).filter(Boolean).slice(0, 50)`)
        throw new Error(`未找到「${label}」；当前按钮：${JSON.stringify(labels)}`)
      }
    }
    await clickText('[data-message-index="1"] button', '更多')
    await sleep(200)
    await clickText('[data-message-index="1"] button', '导出卡片')
    await until(`!!document.querySelector('[data-export-card]')`, '导出卡未渲染')
    await sleep(400)
    // 默认长图：验证长内容按页拆分（每页高度受控）
    await evaluate(`document.querySelector('[data-export-card]')?.scrollIntoView({ block: 'center', behavior: 'instant' }); true`)
    const previewShot = await shot(`audit-answer-blocks-${suffix}-5-export-preview.png`)
    const blockHeights = await evaluate(`[...document.querySelectorAll('[data-export-card] .ask-prose > *')].map((el) => Math.round(el.offsetHeight))`)
    console.log('  分页测量：', JSON.stringify(blockHeights), '合计', blockHeights.reduce((sum, value) => sum + value, 0))
    await clickText('[data-export-studio] button', '导出')
    // 等导出真正结束（按钮从"正在渲染…"恢复），再收集全部落盘文件
    await until(`[...document.querySelectorAll('[data-export-studio] button')].some((el) => (el.textContent || '').includes('导出'))`, '导出未结束', 90000)
    let exportedFiles = []
    for (let i = 0; i < 100; i++) {
      const next = (await readdir(outDir)).filter((name) => name.toLowerCase().endsWith('.png')).sort()
      exportedFiles = next
      if (next.length >= 2) break
      await sleep(400)
    }
    assert.ok(exportedFiles.length >= 2, `长内容应拆成多张：${exportedFiles.length}`)
    const exported = exportedFiles[0]
    const png = await readFile(join(outDir, exported))
    const pngW = png.readUInt32BE(16)
    const pngH = png.readUInt32BE(20)
    assert.equal(await evaluate(`document.querySelectorAll('[data-export-card] .ask-code-bar').length`), 0, '导出卡不出现代码复制工具栏')
    assert.ok(await evaluate(`[...document.querySelectorAll('[data-export-card]')].some((el) => el.innerText.includes('围栏图表'))`), '导出卡应渲染 island:viz 围栏图表')
    assert.equal(pngW, 1080, `长图 2x 宽度应为 1080：${pngW}`)
    assert.ok(pngH <= 3600, `单页高度应受控（≤3600）：${pngH}`)
    console.log(`  导出 PNG：${exportedFiles.length} 张，首张 ${join(outDir, exported)} (${pngW}×${pngH})`)
    console.log(`  导出预览：${previewShot.path}`)

    // 组合巡览：每种画布 × 配色 × 版式各导一张首图，供人工复核设计质量
    if (process.argv.includes('--gallery')) {
      const combos = [
        { format: '3:4', palette: '墨黑', style: '杂志', name: '01-portrait-ink-magazine' },
        { format: '9:16', palette: '极光', style: '终端', name: '02-phone-aurora-terminal' },
        { format: '16:9', palette: '暮紫', style: '极简', name: '03-slide-dusk-minimal' },
        { format: '1:1', palette: '纸白', style: '极简', name: '04-square-paper-minimal' },
        { format: '3:4', palette: '极光', style: '杂志', name: '05-portrait-aurora-magazine' },
        { format: '9:16', palette: '纸白', style: '杂志', name: '06-phone-paper-magazine' }
      ]
      const galleryDir = join(exportRoot, 'gallery')
      await rm(galleryDir, { recursive: true, force: true })
      await mkdir(galleryDir, { recursive: true })
      for (const combo of combos) {
        await clickText('[data-export-studio] button', combo.format)
        await clickText('[data-export-studio] button', combo.palette)
        await clickText('[data-export-studio] button', combo.style)
        await sleep(900)
        await rm(outDir, { recursive: true, force: true })
        await mkdir(outDir, { recursive: true })
        await clickText('[data-export-studio] button', '导出')
        // 等本轮导出真正结束，避免把上一轮残留或半套文件复制成 gallery 图
        await until(`[...document.querySelectorAll('[data-export-studio] button')].some((el) => (el.textContent || '').includes('导出'))`, 'gallery 导出未结束', 90000)
        await sleep(500)
        const files = (await readdir(outDir)).filter((name) => name.toLowerCase().endsWith('.png')).sort()
        assert.ok(files.length >= 1, `gallery「${combo.name}」未产出图片`)
        await copyFile(join(outDir, files[0]), join(galleryDir, `${combo.name}.png`))
        console.log(`  gallery：${combo.name}（${files.length} 张，取首张）`)
      }
    }

    console.log(`✓ ${narrow ? '窄宽/浅色' : '宽面板/深色'}：${inspect.blocks.length} 个视觉块，无溢出、无异常`)
    console.log(`  交互：图表切换 / crosshair 读数「${tip}」/ 表头排序 / 长文展开`)
    console.log(`  截图 ${first.path} (${first.width}×${first.height})`)
    console.log(`       ${second.path}、${third.path}、${fourth.path}`)
    return inspect
  } finally {
    cdp?.close()
    spawnSync('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  }
}

await audit({ narrow: false })
if (process.argv.includes('--gallery')) {
  console.log('\n✅ 导出组合巡览完成（out/audit-export/gallery）')
} else {
  await audit({ narrow: true })
  await audit({ narrow: false, stress: true })
  await audit({ narrow: true, stress: true })
  console.log('\n✅ 问答富视觉块审计通过（含压力数据）')
}
