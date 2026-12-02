// 飞书远程审批 · 真实隔离审计：隔离 Electron 打开设置，读取本机 lark-cli 身份，生成真实 dry-run 测试卡。
// 不发送任何真实飞书消息；不读写用户真实 userData。用法：npm run build && node scripts/audit-feishu-approval.mjs [截图目录]
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = process.cwd()
const profile = mkdtempSync(join(tmpdir(), 'aiisland-feishu-'))
const outDir = process.argv[2] ? resolve(process.argv[2]) : join(profile, 'shots')
mkdirSync(outDir, { recursive: true })
const port = 9396
const electron = process.env.ELECTRON_BIN || join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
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
    // 岛自身数据隔离到沙箱；lark-cli 认证仍读真实 home（只读身份，不发送消息）
    LARK_CLI_HOME: homedir(),
    // 审计实例不抢真实 bot 的 card.action.trigger 长连接（飞书同一 app 只随机投递给一个消费者）
    AIISLAND_FEISHU_NO_CONSUME: '1',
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
  const waitFor = async (expr, label, timeout = 20000) => {
    const end = Date.now() + timeout
    do { if (await evaluate(expr)) return true; await sleep(150) } while (Date.now() < end)
    throw new Error(`等待超时：${label}`)
  }
  const shot = async (name) => {
    const s = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false })
    const { writeFile } = await import('node:fs/promises')
    const file = join(outDir, name)
    await writeFile(file, Buffer.from(s.data, 'base64'))
    console.log('saved', file)
  }

  await evaluate(`(async () => { await window.island.saveState(${JSON.stringify({
    theme: 'control-center', islandWidth: 880,
    settings: { largeSize: true, autoConnect: false },
    superAgent: { enabled: true, url: '', ownerKey: '', pollMs: 15 }
  })}); return true })()`)
  await cdp.send('Page.reload', { ignoreCache: true })
  await sleep(1600)
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { key: String.fromCharCode(96), ctrlKey: true, bubbles: true })); true")
  await sleep(500)
  await evaluate(`[...document.querySelectorAll('[title="贴住 / 取消贴住"]')][0]?.click(); true`)
  await sleep(400)
  const tab = await evaluate(`(() => { const t=[...document.querySelectorAll('[role="tab"][data-main-tab]')].find(x=>x.textContent.trim()==='设置'); t?.click(); return Boolean(t) })()`)
  check(tab, '进入设置分区')
  await sleep(500)
  await waitFor(`[...document.querySelectorAll('#main-tab-panel *')].some(x => (x.textContent||'').trim() === '飞书远程审批')`, '飞书远程审批卡片')
  check(true, '飞书远程审批卡片已渲染')

  // 状态读取会真实调用 lark-cli version/whoami/auth status（只读）
  await waitFor(`(() => { const t=document.querySelector('#main-tab-panel')?.innerText||''; return /lark-cli\\s+1\\.0\\.100/.test(t) })()`, 'lark-cli 状态', 30000)
  const t1 = await evaluate(`(document.querySelector('#main-tab-panel')?.innerText || '')`)
  check(/lark-cli\s+1\.0\.100/.test(t1), '读取到本机 lark-cli 版本', (t1.match(/lark-cli\s+[^\n]*/) || [''])[0])
  check(/bot 身份未就绪/.test(t1) === false, 'bot 身份就绪（或未显示未就绪）')

  await waitFor(`[...document.querySelectorAll('#main-tab-panel button')].some(x => (x.textContent||'').trim() === '测试卡（dry-run）')`, '测试卡按钮', 30000)
  const clicked = await evaluate(`(() => { const b=[...document.querySelectorAll('#main-tab-panel button')].find(x=>(x.textContent||'').trim()==='测试卡（dry-run）'); b?.click(); return Boolean(b) })()`)
  check(clicked, '点击测试卡（dry-run）')
  await waitFor(`(() => { const t=document.querySelector('#main-tab-panel')?.innerText||''; return /dry-run 通过|测试卡失败|未找到 lark-cli/.test(t) })()`, 'dry-run 结果', 30000)
  const t2 = await evaluate(`(document.querySelector('#main-tab-panel')?.innerText || '')`)
  check(/dry-run 通过/.test(t2), '真实 lark-cli dry-run 通过（未发送消息）', (t2.match(/dry-run 通过[^\n]*/) || [''])[0])
  check(/未发送真实消息/.test(t2), '界面明确标注未发送真实消息')
  check(await evaluate(`[...document.querySelectorAll('#main-tab-panel [role="switch"]')].some(x => (x.getAttribute('aria-label')||'').includes('规则暂停/健康 D'))`), '规则远程操作卡开关可见')

  // 配置 IPC + 启停：用当前账号启用（不发送卡，因为隔离实例没有挂起审批），再停用
  const lifecycle = await evaluate(`(async () => {
    const st = await window.island.feishuApprovalStatus()
    if (!st.userOpenId) return { skip: true }
    const r = await window.island.feishuApprovalConfigSet({ ...st.config, enabled: true, identity: 'bot', recipientKind: 'user', recipientId: st.userOpenId, answerers: [st.userOpenId] })
    const on = await window.island.feishuApprovalStatus()
    await window.island.feishuApprovalConfigSet({ ...on.config, enabled: false })
    const off = await window.island.feishuApprovalStatus()
    return { r, on, off }
  })()`)
  if (lifecycle?.skip) {
    check(false, '当前账号 open_id 不可用，无法验证启停')
  } else {
    check(lifecycle?.r?.ok === true, '配置 IPC 保存成功')
    check(lifecycle?.on?.running === true, '启用后网关开始轮询')
    check(lifecycle?.on?.consumeRunning === false, '审计实例不抢真实 bot 的卡片动作长连接')
    check(lifecycle?.off?.running === false, '停用后网关停止轮询')
  }

  // 滚动到飞书卡并截图
  await evaluate(`(() => { const el=[...document.querySelectorAll('#main-tab-panel *')].find(x=>(x.textContent||'').trim()==='飞书远程审批'); let p=el?.parentElement; while (p && p!==document.body) { const st=getComputedStyle(p); if (/(auto|scroll)/.test(st.overflowY) && p.scrollHeight>p.clientHeight) { p.scrollTop += el.getBoundingClientRect().top - p.getBoundingClientRect().top - 100; return p.scrollTop } p=p.parentElement } return null })()`)
  await sleep(300)
  await shot('01-feishu-remote-approval.png')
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
  console.log('\n✓ 飞书远程审批界面与真实 lark-cli dry-run 审计全部通过')
}
