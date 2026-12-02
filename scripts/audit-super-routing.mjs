// 编排工作台 · 路由体检与事件试投 隔离审计（零模型/零真实中台）。
// 验证：演示规则草稿能给出静态体检结论；事件试投命中「订单跟进」；不匹配时明确说“无人接手”。
// 用法：npm run build && node scripts/audit-super-routing.mjs [截图输出目录]
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = process.cwd()
const profile = mkdtempSync(join(tmpdir(), 'aiisland-super-routing-'))
const outDir = process.argv[2] ? resolve(process.argv[2]) : join(profile, 'shots')
mkdirSync(outDir, { recursive: true })
const port = 9395
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const child = spawn(electron, [root, `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`], {
  cwd: root,
  env: {
    ...process.env,
    AIISLAND_SKIP_HOOKS: '1',
    AIISLAND_ALLOW_AUDIT_INSTANCE: '1',
    AIISLAND_AUDIT_USER_DATA: profile,
    AIISLAND_DEMO_SUPER: '1',
    AIISLAND_BRIDGE_FILE: join(profile, 'bridge.json'),
    HOME: profile,
    USERPROFILE: profile
  },
  stdio: 'ignore',
  windowsHide: false
})

class Cdp {
  constructor(url) { this.seq = 0; this.pending = new Map(); this.ws = new WebSocket(url) }
  async open() {
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true })
      this.ws.addEventListener('error', rej, { once: true })
    })
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data))
      const w = this.pending.get(m.id)
      if (!w) return
      this.pending.delete(m.id)
      m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result)
    })
  }
  send(method, params = {}) {
    const id = ++this.seq
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })) })
  }
  close() { this.ws.close() }
}

async function waitTarget() {
  for (let i = 0; i < 100; i += 1) {
    try {
      const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())
      const t = list.find((x) => x.type === 'page' && x.title === 'Agentic-Island')
      if (t) return t
    } catch { /* 端口未就绪 */ }
    await sleep(250)
  }
  throw new Error('找不到渲染页面')
}

let cdp
const results = []
const check = (ok, label, detail = '') => {
  results.push({ ok, label, detail })
  console.log(`${ok ? '✓' : '❌'} ${label}${detail ? ` — ${detail}` : ''}`)
}

try {
  const target = await waitTarget()
  cdp = new Cdp(target.webSocketDebuggerUrl)
  await cdp.open()
  await cdp.send('Runtime.enable')
  await cdp.send('Page.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 960, deviceScaleFactor: 1, mobile: false })
  const evaluate = async (expr) => {
    const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
    return r.result?.value
  }
  const shot = async (name) => {
    const s = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false })
    const { writeFile } = await import('node:fs/promises')
    const file = join(outDir, name)
    await writeFile(file, Buffer.from(s.data, 'base64'))
    console.log('saved', file)
  }
  const waitFor = async (expr, label, timeout = 8000) => {
    const end = Date.now() + timeout
    do {
      if (await evaluate(expr)) return true
      await sleep(120)
    } while (Date.now() < end)
    throw new Error(`等待超时：${label}`)
  }

  await evaluate(`(async () => { await window.island.saveState(${JSON.stringify({
    theme: 'control-center',
    islandWidth: 880,
    settings: { largeSize: true, autoConnect: false },
    superAgent: { enabled: true, url: '', ownerKey: '', pollMs: 15 }
  })}); return true })()`)
  await cdp.send('Page.reload', { ignoreCache: true })
  await sleep(1600)
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { key: String.fromCharCode(96), ctrlKey: true, bubbles: true })); true")
  await sleep(500)
  await evaluate(`[...document.querySelectorAll('[title="贴住 / 取消贴住"]')][0]?.click(); true`)
  await sleep(400)
  const tabOk = await evaluate(`(() => { const t=[...document.querySelectorAll('[role="tab"][data-main-tab]')].find(x=>x.textContent.trim().startsWith('循环')); t?.click(); return Boolean(t) })()`)
  check(tabOk, '进入循环分区')
  await sleep(600)
  const openStudio = await evaluate(`(() => {
    const b=[...document.querySelectorAll('#main-tab-panel button')].find(x=>(x.textContent||'').trim()==='可视化编排')
    b?.click(); return Boolean(b)
  })()`)
  check(openStudio, '打开可视化编排')
  await waitFor(`Boolean(document.querySelector('[data-config-studio]'))`, '编排工作台')
  await sleep(700)

  const panelText = async () => evaluate(`(document.querySelector('[data-routing-diagnostics]')?.innerText || '')`)
  const t1 = await panelText()
  check(/路由体检/.test(t1) && /事件试投/.test(t1), '路由体检与事件试投区已渲染')
  check(/未发现断链|个断链|个提醒|个闲置/.test(t1), '静态体检给出结论', t1.split('\n')[0] || '')

  // 事件试投：shop / order.paid 应命中演示规则「订单跟进」
  const setInput = async (placeholder, value) => evaluate(`(() => {
    const el=[...document.querySelectorAll('[data-routing-diagnostics] input')].find(x=>(x.getAttribute('placeholder')||'').startsWith(${JSON.stringify(placeholder)}))
    if (!el) return false
    const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set
    setter.call(el, ${JSON.stringify(value)})
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)
  check(await setInput('来源，如 shop', 'shop'), '填写事件来源')
  check(await setInput('类型，如 order.paid', 'order.paid'), '填写事件类型')
  const testClick = async () => evaluate(`(() => {
    const b=[...document.querySelectorAll('[data-routing-diagnostics] button')].find(x=>(x.textContent||'').trim()==='试投')
    b?.click(); return Boolean(b)
  })()`)
  check(await testClick(), '点击试投')
  await sleep(300)
  const t2 = await panelText()
  check(/命中 1 条/.test(t2) && /订单跟进/.test(t2) && /hermes/.test(t2), '试投命中「订单跟进（hermes）」', (t2.match(/命中[^\n]*/) || [''])[0])

  // 不匹配：refund.paid 应明确“无人接手”
  check(await setInput('类型，如 order.paid', 'refund.paid'), '改填不匹配事件类型')
  check(await testClick(), '再次试投')
  await sleep(300)
  const t3 = await panelText()
  check(/无人接手/.test(t3) && /排错入口/.test(t3), '不匹配事件明确提示“无人接手”')

  // 截图（滚到体检面板；只滚内部滚动容器）
  await evaluate(`(() => {
    const panel=document.querySelector('[data-routing-diagnostics]')
    if (!panel) return null
    let p=panel.parentElement
    while (p && p !== document.body) {
      const st=getComputedStyle(p)
      if (/(auto|scroll)/.test(st.overflowY) && p.scrollHeight > p.clientHeight) {
        p.scrollTop += panel.getBoundingClientRect().top - p.getBoundingClientRect().top - 120
        return p.scrollTop
      }
      p=p.parentElement
    }
    return null
  })()`)
  await sleep(300)
  await shot('01-routing-diagnostics.png')
} finally {
  try { await Promise.race([cdp?.send('Runtime.evaluate', { expression: 'window.island.quitApp(); true' }), sleep(1000)]) } catch { /* 忽略退出竞态 */ }
  cdp?.close()
  await sleep(700)
  if (child.exitCode === null) {
    const { spawnSync } = await import('node:child_process')
    spawnSync('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  }
}

const failed = results.filter((r) => !r.ok).length
if (failed) {
  console.error(`\n${failed} 项审计断言失败`)
  process.exitCode = 1
} else {
  console.log('\n✓ 路由体检与事件试投审计全部通过')
}
