// 全岛对比度审计：在隔离 Electron 实例里逐分区、逐主题实测"每个带文字的元素"的 WCAG 对比度。
// 覆盖范围包含 input/textarea 的 ::placeholder（它不在 textContent 里，脚本化 DOM 扫描极易漏掉，
// 而"输入框提示读不清"正是漏掉它的后果）。
//
// 判定依据是**真实渲染像素**：每个元素矩形内取"出现最多的量化色"当背景、与背景亮度差最大的像素当文字。
// 不用 CSS 颜色栈推断背景——渐变、半透明层、backdrop-filter 都要正确合成才能得到用户看到的颜色，
// 按颜色栈硬算会在玻璃面板上给出物理上不可能的结论（背景与文字同色 → 1.0:1），把报告变成噪声。
//
// 硬失败线是 3.0（无论字号，属于"看不清"），4.5 以下但因字号/弱化语义而设计的记为 warn 供人工复核：
// 低对比的分级提示（text.faint 等）是本项目的既定视觉语言，不能一律判失败，但必须可见地列出来。
//
// 用法：node scripts/audit-contrast-ui.mjs [--json out.json]

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { inflateSync } from 'node:zlib'

const root = resolve(import.meta.dirname, '..')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const sandbox = await mkdtemp(join(tmpdir(), 'aiisland-contrast-audit-'))
const profile = join(sandbox, 'profile'), home = join(sandbox, 'home')
const autoloopHome = join(profile, 'demo-autoloop')
const bridgeFile = join(profile, 'bridge.json')
await Promise.all([profile, home].map(dir => mkdir(dir)))
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms))

/** 审计的主题：一个深色预设 + 唯一浅色预设（浅色下 accent 明度下移，是最容易出问题的一侧）。 */
const THEMES = ['aurora', 'control-center']
/** 逐分区审计（分区键与 App.tsx 的 TABS 一致）。循环分区靠 AIISLAND_DEMO_SUPER 演示数据点亮（条件显隐，无数据不出现在 Tab 栏）。 */
const TABS = ['agents', 'loop', 'accept', 'ask', 'prompts', 'shortcuts', 'todos', 'notes', 'news', 'review', 'repos', 'term', 'settings']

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

async function waitForTarget() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      // 只认本次新 profile 写出的调试端口，避免并发审计时误连真实窗口。
      const port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0])
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('CDP not ready')
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json())
      const target = targets.find((item) => item.type === 'page' && item.title === 'Agentic-Island' && item.url.startsWith('file:'))
      if (target) return target
    } catch { /* renderer is still starting */ }
    await sleep(250)
  }
  throw new Error('等待 Electron renderer 超时')
}

/**
 * 页内采集器（作为字符串注入渲染进程执行）：只负责收集"带文字的元素的几何与排版信息"。
 * 对比度不在这里算——用 CSS 颜色栈推断背景会在渐变/玻璃面板上失真（半透明层、
 * 渐变端点、backdrop-filter 都要合成）；改成截屏后在 Node 侧量真实像素。
 */
const COLLECTOR = String(function collectTextElements(scope = document.body) {
  if (!scope) throw new Error('待量测的视图不存在')
  const items = []
  /** 元素可测量吗：必须在某个滚动容器的可视区内，且在中心点能被命中测试选中。
      只判 display/visibility 不够——滚动区外的元素矩形照样返回坐标，采样会落到**旁边内容的像素**上，
      于是量出"文字与背景同色 → 1.0:1"这种不存在的结论。 */
  const measurable = (element) => {
    // 关闭的 <details> 内容不渲染，但 elementFromPoint 会命中山级祖先（被 hit.contains(element) 放行），
    // 截图里没有这些像素，采样必然得出 1:1 的假失败（2026-11-27 实测踩过）；summary 内容不受影响。
    for (let n = element; n; n = n.parentElement) {
      if (n.tagName === 'SUMMARY') break
      if (n instanceof HTMLDetailsElement && !n.open) return null
    }
    const rect = element.getBoundingClientRect()
    if (rect.width < 3 || rect.height < 3) return null
    const style = getComputedStyle(element)
    if (style.display === 'none' || style.visibility === 'hidden') return null
    let opacity = 1
    let node = element
    let clip = { top: 0, left: 0, right: innerWidth, bottom: innerHeight }
    while (node && node !== document.documentElement) {
      opacity *= Number(getComputedStyle(node).opacity || '1')
      const overflow = getComputedStyle(node).overflow + getComputedStyle(node).overflowY
      if (/auto|scroll|hidden/.test(overflow)) {
        const box = node.getBoundingClientRect()
        clip = {
          top: Math.max(clip.top, box.top),
          left: Math.max(clip.left, box.left),
          right: Math.min(clip.right, box.right),
          bottom: Math.min(clip.bottom, box.bottom)
        }
      }
      node = node.parentElement
    }
    if (opacity < 0.25) return null
    const left = Math.max(clip.left, rect.left)
    const top = Math.max(clip.top, rect.top)
    const right = Math.min(clip.right, rect.right)
    const bottom = Math.min(clip.bottom, rect.bottom)
    if (right - left < 3 || bottom - top < 3) return null
    // 2026-11-28 实测（循环分区加"夜间静默"行后卡位下移）：滚动容器底缘把输入框/按钮裁到只剩
    // 十几像素时，采样带里只剩字形上缘之外的背景，量出 1.0:1 的假失败。半裁的元素不是"真实可读
    // 的文字"（滚动后完整可见时才会被用户读到）——要求可见高度占到元素自身六成、宽度四成。
    if (bottom - top < (rect.bottom - rect.top) * 0.6 || right - left < (rect.right - rect.left) * 0.4) return null
    const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2)
    if (!hit || !(hit === element || element.contains(hit) || hit.contains(element))) return null
    return { left, top, right, bottom }
  }
  const add = (element, text, kind) => {
    const box = measurable(element)
    if (!box) return
    const style = getComputedStyle(element)
    // 元素路径：报告里能直接定位到"哪一块 UI"，不然只看到一个 "1" 无法回源码。
    const chain = []
    let node = element
    for (let depth = 0; depth < 3 && node && node !== document.body; depth += 1) {
      const title = node.getAttribute?.('title')
      chain.unshift(`${node.tagName.toLowerCase()}${title ? `[${title.slice(0, 20)}]` : ''}`)
      node = node.parentElement
    }
    items.push({
      kind,
      text: (text || '').replace(/\s+/g, ' ').trim().slice(0, 32),
      x: Math.round(box.left),
      y: Math.round(box.top),
      w: Math.max(3, Math.round(box.right - box.left)),
      h: Math.max(3, Math.round(box.bottom - box.top)),
      fontSize: Math.round((parseFloat(style.fontSize) || 12) * 10) / 10,
      weight: Number(style.fontWeight) || 400,
      color: style.color,
      path: chain.join(' > ')
    })
  }
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT)
  let element = scope
  while (element) {
    const own = [...element.childNodes].filter((node) => node.nodeType === 3).map((node) => node.textContent || '').join('')
    if (own.trim()) add(element, own, 'text')
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      const placeholder = element.getAttribute('placeholder')
      if (placeholder && placeholder.trim() && !element.value) add(element, placeholder, 'placeholder')
      else if (element.value) add(element, element.value, 'value')
    }
    element = walker.nextNode()
  }
  return items
})

/** 解析 8 位 PNG（非隔行）→ { width, height, data: RGBA }。只认 Electron 截图会产出的格式。 */
function decodePng(buffer) {
  assert.equal(buffer.readUInt32BE(0), 0x89504e47, 'PNG 签名不匹配')
  let offset = 8
  let width = 0
  let height = 0
  let colorType = 0
  const idat = []
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.toString('ascii', offset + 4, offset + 8)
    const body = buffer.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = body.readUInt32BE(0)
      height = body.readUInt32BE(4)
      assert.equal(body.readUInt8(8), 8, '只支持 8 位深 PNG')
      assert.equal(body.readUInt8(12), 0, '不支持隔行 PNG')
      colorType = body.readUInt8(9)
    } else if (type === 'IDAT') idat.push(body)
    else if (type === 'IEND') break
    offset += 12 + length
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0
  assert.ok(channels, `不支持的 PNG 颜色类型 ${colorType}`)
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const data = Buffer.alloc(width * height * 4)
  let previous = Buffer.alloc(stride)
  for (let row = 0; row < height; row += 1) {
    const filter = raw[row * (stride + 1)]
    const line = Buffer.from(raw.subarray(row * (stride + 1) + 1, (row + 1) * (stride + 1)))
    for (let i = 0; i < stride; i += 1) {
      const a = i >= channels ? line[i - channels] : 0
      const b = previous[i]
      const c = i >= channels ? previous[i - channels] : 0
      if (filter === 1) line[i] = (line[i] + a) & 0xff
      else if (filter === 2) line[i] = (line[i] + b) & 0xff
      else if (filter === 3) line[i] = (line[i] + ((a + b) >> 1)) & 0xff
      else if (filter === 4) {
        const p = a + b - c
        const pa = Math.abs(p - a)
        const pb = Math.abs(p - b)
        const pc = Math.abs(p - c)
        line[i] = (line[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff
      }
    }
    for (let x = 0; x < width; x += 1) {
      const source = x * channels
      const target = (row * width + x) * 4
      data[target] = line[source]
      data[target + 1] = line[source + 1]
      data[target + 2] = line[source + 2]
      data[target + 3] = channels === 4 ? line[source + 3] : 255
    }
    previous = line
  }
  return { width, height, data }
}

const srgb = (value) => {
  const v = value / 255
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
}
const luminance = (r, g, b) => 0.2126 * srgb(r) + 0.7152 * srgb(g) + 0.0722 * srgb(b)
const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)

/**
 * 在元素矩形内量真实像素：众数色（出现最多的量化色）当作背景，
 * 与背景亮度差距最大的像素当作文字（抗锯齿会稀释笔画，取极值才不会被平均掉）。
 */
function measureElement(image, item) {
  const left = Math.max(0, item.x)
  const top = Math.max(0, item.y)
  const right = Math.min(image.width, item.x + item.w)
  const bottom = Math.min(image.height, item.y + item.h)
  if (right - left < 3 || bottom - top < 3) return null
  const buckets = new Map()
  let extreme = null
  let extremeLuminance = 0
  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      const index = (y * image.width + x) * 4
      const r = image.data[index]
      const g = image.data[index + 1]
      const b = image.data[index + 2]
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)
      const bucket = buckets.get(key) || { n: 0, r: 0, g: 0, b: 0 }
      bucket.n += 1
      bucket.r += r
      bucket.g += g
      bucket.b += b
      buckets.set(key, bucket)
    }
  }
  if (!buckets.size) return null
  let best = null
  for (const bucket of buckets.values()) if (!best || bucket.n > best.n) best = bucket
  const background = { r: best.r / best.n, g: best.g / best.n, b: best.b / best.n }
  const backgroundLuminance = luminance(background.r, background.g, background.b)
  for (const bucket of buckets.values()) {
    const r = bucket.r / bucket.n
    const g = bucket.g / bucket.n
    const b = bucket.b / bucket.n
    const value = luminance(r, g, b)
    if (!extreme || Math.abs(value - backgroundLuminance) > Math.abs(extremeLuminance - backgroundLuminance)) {
      extreme = { r, g, b }
      extremeLuminance = value
    }
  }
  return {
    ratio: Math.round(contrast(extremeLuminance, backgroundLuminance) * 100) / 100,
    background: `rgb(${Math.round(background.r)},${Math.round(background.g)},${Math.round(background.b)})`,
    glyph: `rgb(${Math.round(extreme.r)},${Math.round(extreme.g)},${Math.round(extreme.b)})`
  }
}


const child = spawn(electron, [root, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`], {
  cwd: root,
  env: {
    ...process.env,
    HOME: home, USERPROFILE: home, CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
    AGENT_AUTOLOOP_HOME: autoloopHome, ELECTRON_RENDERER_URL: '',
    AIISLAND_SKIP_HOOKS: '1',
    AIISLAND_ALLOW_AUDIT_INSTANCE: '1',
    AIISLAND_AUDIT_USER_DATA: profile,
    AIISLAND_DEMO_SUPER: '1',
    AIISLAND_BRIDGE_FILE: bridgeFile
  },
  // 主进程会把 renderer 的 console.error / 崩溃转发到 stderr：审计失败时要能看到根因，
  // 否则"整页空白"只能靠猜。
  stdio: ['ignore', 'ignore', 'pipe'],
  windowsHide: true
})
let hostErrors = ''
child.stderr?.on('data', (chunk) => { hostErrors += String(chunk) })

/**
 * 种子内容：只覆盖"确定形状"的键，其余一律沿用应用自己写回的规范状态。
 * 猜键名/猜形状会让水合抛错 → 整页空白 → 审计报告变成假绿，这比不测更糟。
 */
const contentSeed = {
  settings: { largeSize: true },
  islandWidth: 880,
  askThread: [
    { role: 'user', text: '我们应该如何降低一个新产品上线的失败风险？请给一个可执行的方案。', ts: Date.now() - 9_000 },
    {
      role: 'agent',
      modelLabel: 'deepseek-chat',
      blocks: [
        { t: 'think', text: '先把问题拆成"可逆/不可逆"两类风险，不可逆的优先用分阶段发布和小流量验证降低暴露面，再考虑观测与回滚。' },
        { t: 'h', text: '上线风险控制' },
        { t: 'p', text: '先明确成功标准与不可接受损失，再用分阶段发布、观测指标和回滚预案降低不可逆风险。' },
        { t: 'ul', items: ['识别关键假设', '小流量验证', '设置停止条件', '准备回滚路径'] },
        { t: 'code', text: 'kubectl rollout undo deploy/api --to-revision=3' },
        { t: 'note', text: '回滚预案必须在发布前演练一次，否则不可用。' }
      ],
      suggestions: ['先做小流量灰度吗？', '成功标准怎么定？'],
      ts: Date.now() - 8_000
    },
    { role: 'user', text: '如果只能做一件事呢？', quotes: [{ id: 'q1', text: '先用分阶段发布降低不可逆风险', note: '这条能不能落到具体动作？' }], ts: Date.now() - 3_000 }
  ],
  askSessions: [],
  todos: [
    { id: 1, text: '把对比度审计脚本接进 CI', done: false, priority: 1, tag: '质量', createdAt: Date.now() },
    { id: 2, text: '浅色主题下输入框提示已核对', done: true, priority: 3, tag: '视觉', createdAt: Date.now() }
  ],
  notes: [{ id: 1, emoji: '', title: '灵感便签示例', md: '便签正文用于抽样对比度。', color: 'amber', tags: ['质量'], createdAt: Date.now(), updatedAt: Date.now() }],
  shortcuts: [{ id: 'sh1', icon: '', name: '写周报', group: '写作', desc: '汇总本周进度', steps: [{ kind: 'ai', system: '你是周报助手', prompt: '帮我写一份周报' }], runCount: 0 }],
  repos: [{ path: 'E:\\proj\\my-repo' }],
  feedItems: [{ id: 'f1', title: '一条资讯标题', source: 'HN', url: 'https://example.com', ts: Date.now(), score: 8 }],
  activityLog: [{ id: 'a1', kind: 'agent', text: '完成一次重构', ts: Date.now() }],
  reviews: { [new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)]: '今天完成了对比度审计脚本。' },
  clipFavs: [{ id: 'c1', text: '一条剪贴板内容', tag: '代码', kind: 'text', ts: Date.now(), fav: true }],
  customThemes: []
}

let cdp
const report = { themes: {}, unavailable: [] }
try {
  const target = await waitForTarget()
  cdp = new Cdp(target.webSocketDebuggerUrl)
  await cdp.open()
  await cdp.send('Runtime.enable')
  await cdp.send('Page.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 960, height: 940, deviceScaleFactor: 1, mobile: false })

  const evaluate = async (expression) => {
    const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result.result?.value
  }

  /** 面板是否已挂载（岛默认收起时分区 DOM 不存在）。用 tab 数量判定：
      不能用 documentElement 属性——data-theme 在收起态也存在，会让断言假通过。 */
  const tabCount = () => evaluate(`document.querySelectorAll('[role="tab"][data-main-tab]').length`)
  /** 面板几何：收起态时分区 DOM 依然挂载但整块被移出视口（y<0 或高 0），
      此时读 innerText 仍有内容——只按文本断言会得到"隐藏 UI 上假通过"的审计结论。
      对比度必须量可见像素，所以这里把"面板真的画在视口里"当作前置条件。 */
  /** 可见视口几何。注意 `#main-tab-panel` 是**被滚动的内部内容**（设置分区可高达 2200px+），
      拿它判"是否在屏上"会误判；真正的可见区域是它外层那个 maxHeight 受限的 .ai-scroll。
      收起态时整块被 translateY(-101%) 移出视口，此时分区 DOM 仍在、innerText 也仍有内容——
      只按文本断言会得到"在隐藏 UI 上假通过"的审计结论，对比度必须量可见像素。 */
  const panelGeometry = () => evaluate(`(() => {
    const content = document.querySelector('#main-tab-panel')
    if (!content) return null
    const viewport = content.closest('.ai-scroll') || content
    const box = viewport.getBoundingClientRect()
    return { top: Math.round(box.top), left: Math.round(box.left), width: Math.round(box.width), height: Math.round(box.height), viewportWidth: innerWidth, viewportHeight: innerHeight }
  })()`)
  const onScreen = (box) => box && box.height > 80 && box.top >= 0 && box.left >= 0
    && box.left + box.width <= box.viewportWidth + 1 && box.top + box.height <= box.viewportHeight + 1

  /** 是否已"贴住"（钉住后面板不会在鼠标移开时收起）。按钮没有状态属性，
      但钉住时图标 transform 为 rotate(0deg)、未钉住是 rotate(38deg)。 */
  const pinnedNow = () => evaluate(`(() => {
    const button = [...document.querySelectorAll('[title="贴住 / 取消贴住"]')][0]
    const icon = button?.querySelector('svg')
    return icon ? String(icon.style.transform || '') : null
  })()`)

  /** 等待渲染层就绪：窗口刚起来时 React 还没挂载，此刻派发热键会丢事件，
      随后每次重试再派发一次就等于"开→关→开"来回翻转，面板永远量不到可见态。 */
  const waitForRenderer = async () => {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const ready = await evaluate(`Boolean(window.island) && Boolean(document.querySelector('#main-tab-panel')) && document.querySelectorAll('[role="tab"][data-main-tab]').length === ${TABS.length}`).catch(() => false)
      if (ready) return true
      await sleep(300)
    }
    return false
  }

  /** 展开并钉住主面板。只有"当前不在屏上"才发热键：已展开时再发一次会把它收起，
      多次重试就会在展开/收起之间来回翻转，导致审计随机地量到隐藏 UI。 */
  const openPanel = async () => {
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const box = await panelGeometry()
      if (await tabCount() === TABS.length && onScreen(box)) {
        const transform = await pinnedNow()
        if (transform && !transform.includes('rotate(0deg)')) {
          await evaluate(`[...document.querySelectorAll('[title="贴住 / 取消贴住"]')][0]?.click(); true`)
          await sleep(300)
        }
        return true
      }
      if (onScreen(box)) { await sleep(400); continue }
      // 展开热键的监听在 document 上；派发到 window 不会传播过去（window 是传播链终点）
      await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'\\u0060',ctrlKey:true,bubbles:true}));true`)
      await sleep(900)
    }
    return false
  }

  // 全新 profile 下应用没有状态变化就不会写盘，loadState 读不到东西——
  // 所以这里不依赖"读回默认态"，只注入内容种子；未覆盖的键一律保留应用自己的默认值。
  // 种子里每个键的形状都必须真实（id 为 number、priority 为 1|2|3 等）：
  // 形状错了水合就抛错 → 整页空白 → 审计报告变成假绿，这比不测更糟。
  const rendererReady = await waitForRenderer()
  if (!rendererReady) throw new Error(`渲染层未就绪\n宿主 stderr:\n${hostErrors.slice(-1500)}`)

  // 在任何 saveState / 草稿交互前验证身份，不把审计夹具写进别的实例。
  const isolated = await evaluate(`(async () => { const r = await window.island.superRulesRead(), s = await window.island.superSnapshot();
    return { rules: r.ok ? r.path : '', demo: s.providers.some(p => p.url === 'demo://agent-autoloop') } })()`)
  assert.ok(isolated.demo && resolve(isolated.rules) === join(autoloopHome, 'rules.json'), '不是临时 demo-autoloop 实例，拒绝继续')
  await readFile(bridgeFile) // discovery 必须也落在此 profile；不输出 token。

  const $ = selector => `document.querySelector(${JSON.stringify(selector)})`
  const findText = (scope, selector, value) => `[...(${scope})?.querySelectorAll(${JSON.stringify(selector)}) || []].find(n => n.textContent.trim() === ${JSON.stringify(value)})`
  const frames = () => evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))')
  async function until(label, condition, attempts = 60) {
    for (let i = 0; i < attempts; i++) { if (await evaluate(`Boolean(${condition})`)) return; await sleep(100) }
    throw new Error(`${label}：未达到预期 UI 状态（${condition}）`)
  }
  // clip/hit-test 交给 COLLECTOR，这里只将真实控件滚入视口，不伪造 DOM/样式或组件状态。
  async function reveal(label, locator, block = 'center') {
    await until(label, locator)
    await evaluate(`(${locator}).scrollIntoView({behavior:'instant', block:${JSON.stringify(block)}, inline:'nearest'}); true`)
    await frames()
  }
  async function click(label, locator) {
    await reveal(label, locator)
    const done = await evaluate(`(() => { const el = (${locator}); if (!el || el.matches(':disabled')) return false;
      const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width/2, r.y + r.height/2);
      if (!hit || !el.contains(hit)) return false; el.click(); return true })()`)
    assert.ok(done, `${label}：控件被遮挡、禁用或不在屏幕上`)
  }
  async function fill(label, locator, value) {
    await reveal(label, locator)
    await evaluate(`(() => { const el = (${locator}); if (!(el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) || el.disabled) throw Error('不是可编辑的表单');
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', {bubbles:true})); return true })()`)
    await frames()
    await until(label, `(${locator})?.value === ${JSON.stringify(value)}`)
  }
  // 主分区与浮层必须走同一条像素采样路径（旧 studio 分支的 Unicode 字符类丢了反斜杠）。
  async function capture(tab, scope = 'document.body', witnesses = []) {
    await frames()
    const collectItems = () => evaluate(`(${COLLECTOR})(${scope})`)
    const shoot = () => cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false })
    const measure = async (items, shot) => {
      const image = decodePng(Buffer.from(shot.data, 'base64')), samples = []
      for (const item of items) {
        if (!/[\p{L}\p{N}\p{P}]/u.test(item.text.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, ''))) continue
        const measured = measureElement(image, item)
        if (!measured) continue
        const large = item.fontSize >= 24 || (item.fontSize >= 18.66 && item.weight >= 700)
        samples.push({ ...item, ...measured, large, tooSmallToMeasure: item.fontSize <= 10 })
      }
      return samples
    }
    // 截图必须被「前后两次观察到同一版面」夹住，矩形才对得上像素：COLLECTOR 与 captureScreenshot
    // 是两次独立的往返，演示快照推送的 250ms 合并渲染、输入框收起的滚动钳制、浮层动画恰好落在
    // 这两步之间时，量到的矩形对不上像素——单次采样会给出 1.1:1 这类不存在的对比度，或把完整
    // 渲染的见证误判成缺席（2026-11-28 实测捕获：loop:recent 7 个样本失败后立刻量 DOM，元素
    // 矩形整体位移 34px）。指纹含文本与矩形：骨架屏→结果的同位换内容同样会被识破。
    // 不稳定就等一帧整帧重采（至多 3 次尝试）；仍不稳定/仍缺见证即如实失败——绝不按对比度择优、
    // 绝不放宽阈值或删见证，accepted 帧必须比旧逻辑更强：版面前后一致且见证齐全。
    const fingerprint = (items) => JSON.stringify(items.map((i) => [i.text, i.x, i.y, i.w, i.h]))
    let samples = []
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const before = await collectItems()
      const shot = await shoot()
      const stable = fingerprint(before) === fingerprint(await collectItems())
      samples = await measure(before, shot)
      const missing = witnesses.filter((w) => !samples.some(s => s.text.includes(w)))
      if (stable && samples.length && !missing.length) break
      await frames()
    }
    assert.ok(samples.length, `${tab}：没有真实可测文字`)
    // 不以“浮层存在”或背景上也有的导航名冒充覆盖；指定视图自己的内容必须出现在实测像素样本里。
    for (const witness of witnesses) assert.ok(samples.some(s => s.text.includes(witness)), `${tab}：可见样本中缺少「${witness}」`)
    return { tab, samples, failures: samples.filter(s => s.ratio < 3 && !s.tooSmallToMeasure),
      warnings: samples.filter(s => s.ratio >= 3 && s.ratio < 4.5), sampled: samples.length }
  }

  async function auditLoop(theme, collected) {
    const main = $('#main-tab-panel'), studio = $('[data-config-studio]'), body = $('[data-config-studio] .ai-scroll')
    const wizard = $('[data-chain-composer]'), btn = (scope, title) => findText(scope, 'button', title)
    const act = id => $(`[data-chain-action="${id}"] button`)
    const press = (title, locator) => click(`${theme}/${title}`, locator)
    const shot = async (view, scope, anchor, witnesses, block = 'center') => {
      await reveal(`${theme}/${view}`, anchor, block)
      collected.push(await capture(view, scope, witnesses))
    }

    await press('打开编排', btn(main, '可视化编排'))
    await shot('loop:studio', studio, btn(studio, '新建链路'), ['可视化编排 · Agent Autoloop', '新建链路'])

    // AI 编排面板（输入态）：真实点击顶栏入口进入——NL 框占位（含示例原文）、示例 chips 与
    // 规划 Agent chips 的像素必须可读。只看不规划：不点「开始规划」，避免拉起本机 Agent。
    await press('打开 AI 编排', $(`[data-ai-composer-start] button`))
    await until(`${theme}/AI 编排输入态挂载`, `(${$('[data-ai-composer]')})?.getAttribute('data-ai-state') === 'input'`)
    await shot('loop:ai-composer', $('[data-ai-composer]'), $('[data-ai-composer]'),
      ['规划新链路', '示例 1', '每晚 22 点检查这个仓库', 'Claude Code'])
    await press('关闭 AI 编排', findText($('[data-ai-composer]'), 'button', '关闭'))
    await until(`${theme}/AI 编排已收起`, `!${$('[data-ai-composer]')}`)

    // M3 链路图（规则分组默认页）：折叠区真点击展开——三列 SVG 拓扑的文字与断链文案同属真实像素。
    // 演示 rules.json 里只有 shop/github 来源被规则引用（「本机」不在图里），来源列见证取「GitHub」。
    await press('展开链路图', `[...(${studio})?.querySelectorAll('button') || []].find(b => (b.textContent || '').includes('链路图（'))`)
    await until(`${theme}/链路图已展开`, `(${$('[data-super-graph]')})?.querySelector('svg')`)
    await shot('loop:studio:graph', $('[data-super-graph]'), $('[data-super-graph]'), ['链路图', 'GitHub', '早报'])

    // 用真实编辑入口粘贴 v1 包（不是裸 rules 的预览）。不应用草稿、不保存、不执行示例命令。
    await press('JSON 校对', btn(studio, 'JSON 校对'))
    const editor = $('textarea[aria-label="规则或 Profile JSON"]')
    const chain = { sources: { 'contrast-in': { name: '审计输入' } },
      agents: { 'contrast-agent': { name: '审计 Agent', worker: 'demo', use: 'command', command: ['node', '--version'], access: 'read' } },
      rules: [{ name: '对比度样例', when: { source: 'contrast-in', types: ['audit.sample'] }, to: 'contrast-agent', cwd: '~/audit', prompt: '只核对示例报告。' }] }
    const verify = { enabled: false, commands: ['Write-Output "contrast-check"'] }
    await fill(`${theme}/Profile`, editor, JSON.stringify({ version: 1, rules: chain, side: { verifyConfigs: { '对比度样例': verify } } }, null, 2))
    await shot('loop:studio:profile-json', body, editor, ['"version": 1', '预览审查清单'])
    await press('进入 Profile 待审查', btn(body, '预览审查清单'))
    const reviewTitle = findText(body, 'strong', 'Profile · 审查预览')
    await shot('loop:studio:profile-review', `(${reviewTitle})?.parentElement`, reviewTitle, ['Profile · 审查预览', '已核对 0 /', '来源「contrast-in」'], 'start')
    await press('退出 Profile 审查', btn(body, '取消审查'))

    await press('事件来源', btn(studio, '事件来源'))
    const source = `(${findText(body, '.sp-entry span', 'github')})?.closest('.sp-entry')`
    await press('展开 GitHub 来源', `(${source})?.querySelector('button:not([title])')`)
    await shot('loop:studio:source', source, findText(source, 'span', '事件 API 密钥'), ['事件 API 密钥', 'Webhook 验签密钥'])
    const emit = `(${findText(source, 'strong', '发射 / 入站与路由')})?.closest('section')`
    await fill(`${theme}/发射事件类型`, `(${emit})?.querySelector('input[placeholder^="事件类型"]')`, 'issues.opened')
    await press('预演（不发送）', btn(emit, '预演当前草稿'))
    const route = `Array.from((${emit})?.querySelectorAll('div') || []).find(el => el.childElementCount === 0 && el.textContent.startsWith('离线预演：github · issues.opened') && el.textContent.includes('处理意见'))`
    await shot('loop:studio:emit-preview', emit, route, ['离线预演：github · issues.opened', '预演当前草稿'])
    await shot('loop:studio:emit-snippet', emit, `(${emit})?.querySelector('pre')`, ['$env:AUTOLOOP_KEY', '复制片段'])

    await press('别处任务', btn(studio, '别处任务'))
    const weekly = findText(body, 'span', '周报')
    await press('展开别处任务', `(${weekly})?.previousElementSibling`)
    await shot('loop:studio:elsewhere', body, findText(body, 'span', '托管在哪（where）'), ['托管在哪（where）', 'Claude 应用的定时任务', '提示词'])

    // M3 工具矩阵（nav 切换进入）：已知阵容行固定渲染（扫描为空也有行）；只读查看，绝不点标注格。
    await press('打开工具矩阵', btn(studio, '工具矩阵'))
    const matrix = `(${findText(studio, 'span', '工具矩阵')})?.parentElement?.parentElement`
    await until(`${theme}/矩阵扫描回填`, `(${matrix})?.textContent.includes('从不代改')`)
    await shot('loop:studio:matrix', matrix, matrix, ['Claude Code', 'MATLAB', '从不代改'])

    // M3 领域包（全局分组）：只读展示；启停 Switch 一律不碰（禁用会让模板/预设立即为空）。
    await press('打开全局分组', btn(studio, '全局'))
    await until(`${theme}/领域包列表就绪`, `(${$('[data-super-packs]')})?.textContent.includes('MATLAB/MBD')`)
    await shot('loop:studio:packs', $('[data-super-packs]'), $('[data-super-packs]'), ['领域包', 'MATLAB/MBD'])

    // 通过向导自己的增量 JSON 入口预填，再切回它的五个真实表单；最后停在保存前审查。
    await press('新建链路', btn(studio, '新建链路'))
    await press('向导 JSON', act('json'))
    await fill(`${theme}/向导夹具`, $('[data-chain-json]'), JSON.stringify({ ...chain, verify }, null, 2))
    await press('返回向导', act('json'))
    const steps = [
      ['when.types', ['事件类型 · 每行一个', 'audit.sample']], ['agent.command', ['命令参数数组', '--version']],
      ['cwd', ['工作目录 cwd', '~/audit']], ['prompt', ['任务描述 prompt', '只核对示例报告。']],
      ['verify.commands', ['验证命令 · 每项独立执行', 'contrast-check']]
    ]
    for (const [index, [field, witnesses]] of steps.entries()) {
      if (index > 0) await press('下一步', act('next'))
      const selector = `[data-chain-composer][data-chain-step="${index + 1}"] [data-chain-field="${field}"]`
      await shot(`loop:studio:chain-${index + 1}`, wizard, $(selector), witnesses)
    }
    await press('进入向导待审查', act('review'))
    const gate = $('[data-chain-review]')
    await shot('loop:studio:chain-review', gate, gate, ['保存前审查 · 第 2 步确认', '包含可能以你的身份执行的命令', '返回编辑', '确认保存链路'], 'start')
    // 折叠态不量：展开「完整执行配置」后，JSON 原文的真实像素也必须可读。
    // 顶对齐：块比可视区高时居中会把 summary 顶出可视区，采样不到见证文字。
    await press('展开完整执行配置', findText(gate, 'summary', '查看完整执行配置（JSON 原文）'))
    const jsonView = $('details[data-chain-review-json]')
    await shot('loop:studio:chain-review-json', jsonView, jsonView, ['查看完整执行配置（JSON 原文）', 'version": 1'], 'start')
    await press('返回向导编辑', btn(gate, '返回编辑'))
    // 明确丢弃临时草稿，保证第二主题不会走“上次未完成”分支；绝不点保存、试跑或发事件。
    await press('丢弃审计草稿', act('discard'))
    await press('确认丢弃临时草稿', btn(wizard, '确认丢弃草稿并返回'))
    await until(`${theme}/退出向导`, `!${wizard}`)
    await press('关闭编排', btn(studio, '关闭'))
    await until(`${theme}/退出 Studio`, `!${studio}`)

    // M1：只认 demo provider 实际交给界面的队列、预算与历史。无终态证据时不造徽章骗覆盖。
    const ask = `document.querySelector('[data-solid] [role="button"][title*="1287"]')`
    await shot('loop:queue', `(${ask})?.closest('[data-solid]')`, ask, ['循环提问', '需要你', '#1287'])
    await press('连接配置', btn(main, '连接'))
    const budget = findText(main, 'span', '预算熔断')
    // 小标题按 start 对齐时距 .ai-scroll 的剪裁上沿实测仅 0.25 DIP。
    // 居中整个编辑器，等同一帧内全部见证可命中才截屏；不按对比度重试或择优。
    const budgetCard = `(${budget})?.parentElement?.parentElement`
    const budgetWitnesses = ['预算熔断', '今天费用上限', '今天 tokens 上限']
    await reveal(`${theme}/loop:budget`, budgetCard)
    await until(`${theme}/loop:budget 见证就绪`, `(() => {const card = (${budgetCard}); if (!card) return false;
      const samples = (${COLLECTOR})(card); return ${JSON.stringify(budgetWitnesses)}.every(w => samples.some(s => s.text.includes(w)))})()`)
    collected.push(await capture('loop:budget', budgetCard, budgetWitnesses))
    await press('收起连接配置', btn(`(${budget})?.parentElement?.parentElement?.parentElement`, '收起'))
    await press('切换近况', btn(main, '近况'))
    await shot('loop:recent', main, findText(main, 'span', '最近的轮次'), ['最近的轮次', '巡检通过'])
    assert.ok(await evaluate('(async () => (await window.island.superSnapshot()).history.some(h => h.evidence))()'), `${theme}：隔离演示历史缺少预期的验证证据`)
    const badge = $('#main-tab-panel button[title^="岛侧验证门证据"]')
    await press('展开验证证据', badge)
    await shot('loop:recent-evidence', `(${badge})?.parentElement`, `(${badge})?.nextElementSibling`,
      ['命令只来自你的规则配置', '演示回执（未运行命令）', '演示数据，不是本机验收记录。'])

    // M3 规则行内面板（「规则」分段，行尾真实控件进入）：信任档位与陪伴设置只打开核对文案——
    // 不点任何档位按钮（避免改写岛侧记录）、不保存陪伴设置。
    await press('切到规则分段', btn(main, '规则'))
    await press('打开信任面板', `document.querySelector('#main-tab-panel button[title^="信任档位："]')`)
    await until(`${theme}/信任面板挂载`, `${$('[data-super-trust]')}`)
    await shot('loop:trust-panel', $('[data-super-trust]'), $('[data-super-trust]'),
      ['信任档位 ·', '中台无分级执行原语', '影子只读', '每轮请你拍板'])
    await press('关闭信任面板', findText(`document.querySelector('[data-super-trust]')`, 'button', '关闭'))
    await until(`${theme}/信任面板已收起`, `!${$('[data-super-trust]')}`)

    await press('打开规则行菜单', `document.querySelector('#main-tab-panel button[title="陪伴设置 / 操作偏好提炼"]')`)
    await press('打开陪伴设置', findText('document.body', 'button', '陪伴设置…'))
    await until(`${theme}/陪伴面板挂载`, `${$('[data-super-companion]')}`)
    await shot('loop:companion', $('[data-super-companion]'), $('[data-super-companion]'),
      ['陪伴设置 ·', '预期时长（分钟）', '产物心跳'])
    await press('关闭陪伴设置', findText(`document.querySelector('[data-super-companion]')`, 'button', '关闭'))
    await until(`${theme}/陪伴面板已收起`, `!${$('[data-super-companion]')}`)

    // WP-7 本周回顾（规则分段尾部折叠小块）：真实点击展开——每规则一行的 done/签收/花费进像素采样。
    // 演示实例的 rule-days 来自运行期 ingest（终态轮总有 done），当周必有数据；块隐藏 = 结构性回退，必须报错而非跳过。
    const weeklyBtn = `[...(${main})?.querySelectorAll('button') || []].find(b => (b.textContent || '').includes('本周回顾'))`
    await press('展开本周回顾', weeklyBtn)
    await until(`${theme}/本周回顾行就绪`, `(${$('[data-super-weekly]')})?.textContent.includes('done')`)
    await shot('loop:weekly', $('[data-super-weekly]'), $('[data-super-weekly]'), ['本周回顾', 'done'])
    await press('收起本周回顾', weeklyBtn)
    await until(`${theme}/本周回顾已收起`, `!((${$('[data-super-weekly]')})?.textContent || '').includes('done')`)

    // M3 事实日志（近况 → 「日志」子分段）：表头 seq/时间/类型/规则 常驻；
    // 演示事实流 6s 一条，有行量行；极端情况下空态文案同样是真实 UI。
    await press('切回近况分段', btn(main, '近况'))
    await press('切到日志子分段', findText(main, 'button', '日志'))
    const factsLog = `document.querySelector('input[placeholder="按规则名过滤（Enter 应用）"]')?.closest('.ui-input')?.parentElement`
    await until(`${theme}/日志条目或空态`, `(() => { const log = (${factsLog}); if (!log) return false
      return log.querySelectorAll(':scope > button').length > 0 || log.textContent.includes('还没有事实记录') })()`)
    await shot('loop:facts-log', factsLog, factsLog, ['seq', '时间', '类型', '规则'])
  }

  for (const theme of THEMES) {
    const seed = { ...contentSeed, theme }
    await evaluate(`window.island.saveState(${JSON.stringify(seed)}); true`)
    await cdp.send('Page.reload', { ignoreCache: true })
    await sleep(1_300)
    await evaluate(`window.__auditErrors=[];window.addEventListener('error',(event)=>window.__auditErrors.push(String(event.message)));window.addEventListener('unhandledrejection',(event)=>window.__auditErrors.push(String(event.reason)));true`)
    if (!(await openPanel())) {
      const diagnostics = await evaluate(`JSON.stringify({ errors: window.__auditErrors || [], geometry: (() => { const box = document.querySelector('#main-tab-panel')?.getBoundingClientRect(); return box ? [box.top, box.left, box.width, box.height] : null })(), body: (document.body.innerText || '').slice(0, 300) })`)
      throw new Error(`${theme}：主面板未真正展开（对比度必须在可见状态量）— ${diagnostics}\n宿主 stderr:\n${hostErrors.slice(-2000)}`)
    }
    assert.equal(await evaluate(`document.documentElement.dataset.themeMode`), theme === 'control-center' ? 'light' : 'dark', `${theme}：主题明暗标记未生效`)
    assert.equal(await evaluate(`getComputedStyle(document.documentElement).getPropertyValue('--accent-text-max-l').trim()`), theme === 'control-center' ? '0.40' : '1', `${theme}：主题令牌未按预期生效`)

    const collected = []
    for (const tab of TABS) {
      const clicked = await evaluate(`(() => {
        const node = document.querySelector('[role="tab"][data-main-tab=${JSON.stringify(tab)}]')
        node?.click()
        return Boolean(node)
      })()`)
      // 分区点击失败/面板被收起都必须停下来说明，静默跳过会让报告看起来"全都测过了"
      if (!clicked) throw new Error(`${theme}：找不到分区 tab「${tab}」`)
      await sleep(360)
      if (!onScreen(await panelGeometry())) {
        const diagnostics = await evaluate(`JSON.stringify({ errors: window.__auditErrors || [], geometry: (() => { const box = document.querySelector('#main-tab-panel')?.getBoundingClientRect(); return box ? [Math.round(box.top), Math.round(box.left), Math.round(box.width), Math.round(box.height)] : null })() })`)
        if (!(await openPanel())) throw new Error(`${theme}：切到分区「${tab}」后面板不再可见 — ${diagnostics}\n宿主 stderr:\n${hostErrors.slice(-1500)}`)
      }
      await until(`${theme}/${tab}`, `document.querySelector('[data-main-tab="${tab}"]')?.getAttribute('aria-selected') === 'true'`)
      // GitHub 拉取是瞬态：collect 与截图之间若恰好完成，骨架屏塌掉，瞬态文字的矩形整体失效，
      // 会量出 1:1 这类不存在的结论（2026-11-27 实测踩过）。先等拉取出结果；超过应用自己的
      // 12 秒慢速上限仍未回，就点真实「取消等待」把状态定住，只量稳定态。
      if (tab === 'repos') {
        try {
          await until(`${theme}/repos 拉取结束`, `!document.body.innerText.includes('正在从 GitHub 拉取') && !document.body.innerText.includes('网络较慢，仍在加载')`, 170)
        } catch {
          await click(`${theme}/repos 取消等待`, findText('document.body', 'button', '取消等待'))
          await until(`${theme}/repos 拉取已取消`, `!document.body.innerText.includes('取消等待')`)
        }
      }
      collected.push(await capture(tab))
      if (tab === 'loop') await auditLoop(theme, collected)
    }
    report.themes[theme] = collected
    process.stdout.write(`\n=== 主题 ${theme} ===\n`)
    for (const entry of collected) {
      const worst = entry.warnings.length ? Math.min(...entry.warnings.map((sample) => sample.ratio)) : null
      process.stdout.write(`  ${entry.tab.padEnd(10)} 样本 ${String(entry.sampled).padStart(3)}  失败 ${entry.failures.length}  偏低 ${entry.warnings.length}${worst ? `（最低 ${worst}）` : ''}\n`)
    }
  }

  const jsonIndex = process.argv.indexOf('--json')
  if (jsonIndex >= 0 && process.argv[jsonIndex + 1]) {
    await writeFile(process.argv[jsonIndex + 1], JSON.stringify(report, null, 2))
  }

  const failures = []
  for (const theme of THEMES) {
    for (const entry of report.themes[theme]) {
      for (const sample of entry.failures) failures.push({ theme, tab: entry.tab, ...sample })
    }
  }
  if (failures.length) {
    process.stdout.write('\n对比度低于 3.0 的样本（必须修复）：\n')
    for (const item of failures) {
      process.stdout.write(`  [${item.theme}/${item.tab}] ${item.ratio}:1  ${item.fontSize}px/${item.weight}${item.kind === 'placeholder' ? ' (placeholder)' : ''}  "${item.text}"  ← ${item.color}  @ ${item.path}\n`)
    }
  }
  const warnings = []
  for (const theme of THEMES) {
    for (const entry of report.themes[theme]) {
      for (const sample of entry.warnings) warnings.push({ theme, tab: entry.tab, ...sample })
    }
  }
  if (warnings.length) {
    process.stdout.write(`\n3.0–4.5 的样本（${warnings.length} 条，多为有意的弱化层级，列出供复核）：\n`)
    for (const item of warnings.slice(0, 40)) {
      process.stdout.write(`  [${item.theme}/${item.tab}] ${item.ratio}:1  ${item.fontSize}px  "${item.text}"\n`)
    }
  }
  const tiny = []
  for (const theme of THEMES) {
    for (const entry of report.themes[theme]) {
      for (const sample of entry.samples) if (sample.tooSmallToMeasure && sample.ratio < 3) tiny.push({ theme, tab: entry.tab, ...sample })
    }
  }
  if (tiny.length) {
    process.stdout.write(`\n小字号（<=10px）低于 3.0 的样本 ${tiny.length} 条（复核项，不作硬失败）：\n`)
    process.stdout.write('  这种字号在像素上只能取到抗锯齿混色，测量值系统性偏低且随亚像素定位抖动。\n')
    for (const item of tiny.slice(0, 12)) process.stdout.write(`  [${item.theme}/${item.tab}] ${item.ratio}:1  ${item.fontSize}px  "${item.text}"\n`)
    if (tiny.length > 12) process.stdout.write(`  …（其余 ${tiny.length - 12} 条见 --json 输出）\n`)
  }
  process.stdout.write(`\n对比度审计完成：硬失败 ${failures.length} 条，偏低 ${warnings.length} 条（另小字号复核 ${tiny.length} 条）。\n`)
  assert.equal(failures.length, 0, `存在 ${failures.length} 条低于 3.0 的文字对比度`)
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
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try { await rm(sandbox, { recursive: true, force: true }); break } catch (error) { if (attempt === 7) throw error; await sleep(150) }
  }
}
