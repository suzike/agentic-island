// 「AI 编排」真实环境端到端探针（可重复执行；不进 package.json）。
// 用法：先 npm run build，然后
//   node scripts/probe-ai-e2e.mjs [--keep] [--outdir <目录>] [--planning-timeout <秒>]
//
// 与 probe-ai-composer-shot 的演示隔离不同，本探针跑**真实链路**：
//   - 本机 claude CLI 真实规划（真实消耗 token）；
//   - 自建一个隔离的 agent-autoloop 中台（复制本机真实安装 ~/.agent-autoloop 的 app+master.key+hub.db 到临时目录，
//     端口换 37891，规则文件/数据库都不碰真实目录），worker 真实拉起 claude 执行试跑轮次；
//   - 岛实例用 --user-data-dir 沙箱（**不要设 AIISLAND_ALLOW_AUDIT_INSTANCE / AIISLAND_DEMO_SUPER**：
//     审计/演示实例会被 DemoSuperProvider 顶替真实 provider，ruleAction 只给「演示模式：未真实执行」回执）；
//   - AGENT_AUTOLOOP_HOME 指向临时中台目录：编排保存/官方 check/试跑动作全部落在沙箱。
//   - AIISLAND_SKIP_HOOKS=1：本实例不安装全局 hooks（已装的真实 hooks 不动，fail-open 仅上报）。
//
// 场景：真实 git 靶场仓库 → 自然语言规划（claude）→ 候选校验 → 向导只校验（官方 check）→ 审查保存
// → rules.json 落盘+备份 → 自动试跑（真实 claude 轮次）→ 结论卡+证据 → 修订迭代 → 再试跑
// → 会话历史两条 → 失败路径（要求不存在的执行方编号 → 官方 check 报错的呈现）。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, cpSync, writeFileSync, readFileSync, readdirSync, rmSync, copyFileSync } from 'node:fs'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const electron = process.env.ELECTRON_BIN || join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const argOf = (name, fallback) => {
  const i = process.argv.indexOf(name)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const keep = process.argv.includes('--keep')
const PLANNING_TIMEOUT_MS = Number(argOf('--planning-timeout', '1200')) * 1000
const RUN_TIMEOUT_MS = Number(argOf('--run-timeout', '600')) * 1000
const HUB_PORT = '37891'

const keepDir = argOf('--outdir', '') ? resolve(argOf('--outdir', '')) : join(tmpdir(), `ai-e2e-keep-${Date.now()}`)
mkdirSync(keepDir, { recursive: true })
const testRoot = await mkdtemp(join(tmpdir(), 'ai-e2e-'))
const repoDir = join(testRoot, 'repo')
const alHome = join(testRoot, 'al-home')
const profile = join(testRoot, 'island-profile')
const shots = join(testRoot, 'shots')
for (const d of [repoDir, alHome, profile, shots]) mkdirSync(d, { recursive: true })

const steps = []
const step = (name, pass, detail = '', extra = {}) => {
  const soft = extra.soft === true
  steps.push({ name, pass: pass === null ? null : !!pass, soft, detail: String(detail).slice(0, 2000), ...extra })
  console.log(`[STEP] ${pass === false ? 'FAIL' : pass === null ? 'SOFT' : 'PASS'} · ${name}${detail ? ` — ${String(detail).slice(0, 400)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ===== 步骤 1：真实靶场仓库（git init，3 个文件，其中一个是会变化的脚本） =====
await (async () => {
  const g = (args) => new Promise((res) => {
    const r = spawn('git', args, { cwd: repoDir, shell: false, windowsHide: true })
    let out = ''; r.stdout.on('data', (d) => { out += d }); r.stderr.on('data', (d) => { out += d })
    r.on('close', (code) => res({ code, out }))
  })
  await g(['init', '-q'])
  writeFileSync(join(repoDir, 'README.md'), '# 靶场仓库\n\nAI 编排 E2E 的真实目标仓库。\n')
  writeFileSync(join(repoDir, 'run.sh'), 'echo hello\n')
  writeFileSync(join(repoDir, 'counter.py'), 'count = 1\nprint(count)\n')
  await g(['add', '-A'])
  await g(['-c', 'user.email=probe@example.com', '-c', 'user.name=probe', 'commit', '-qm', 'init'])
  // 会变化的脚本：制造未提交改动 + 未跟踪文件，给「检查 git 状态」留真实素材
  writeFileSync(join(repoDir, 'counter.py'), 'count = 2\nprint(count * 2)\n')
  writeFileSync(join(repoDir, 'notes.txt'), '新的未跟踪文件\n')
  const st = await g(['status', '--porcelain'])
  step('1 靶场仓库就绪', st.code === 0 && st.out.trim().length >= 2, `git status: ${st.out.trim().replace(/\n/g, ' | ')}`)
})()

// ===== 隔离中台（复制真实安装；绝不写真实目录） =====
const realHome = join(homedir(), '.agent-autoloop')
let hubProc = null
let ownerKey = ''
try {
  cpSync(join(realHome, 'app'), join(alHome, 'app'), { recursive: true })
  for (const f of ['master.key', 'hub.db', 'hub.db-wal', 'hub.db-shm', 'owner-key.txt']) {
    const src = join(realHome, f)
    if (existsSync(src)) copyFileSync(src, join(alHome, f))
  }
  const cfg = JSON.parse(readFileSync(join(realHome, 'config.json'), 'utf8'))
  ownerKey = cfg.owner
  const patched = JSON.parse(JSON.stringify(cfg))
  const retarget = (v) => String(v).replace(/:3350/g, `:${HUB_PORT}`)
  patched.url = retarget(cfg.url); patched.hub = { ...cfg.hub, listen: retarget(cfg.hub?.listen || ''), publicUrl: retarget(cfg.hub?.publicUrl || '') }
  delete patched.channels // 不起桌面通知通道：试跑轮次别弹系统通知
  writeFileSync(join(alHome, 'config.json'), JSON.stringify(patched, null, 2))
  writeFileSync(join(alHome, 'rules.json'), JSON.stringify({
    timezone: 'Asia/Shanghai',
    askFirst: ['删数据', '停服', '花钱', '对外发消息'],
    sources: { local: { name: '本机' } },
    agents: {
      claude: { name: 'Claude Code', use: 'claude', worker: patched.worker?.name || 'this-pc', access: 'edit' },
      codex: { name: 'Codex', use: 'codex', worker: patched.worker?.name || 'this-pc', access: 'edit' }
    },
    channels: { desktop: { name: '桌面通知' } },
    rules: [
      { name: '仓库巡检', when: { cron: '0 8 * * *' }, to: 'claude', cwd: repoDir, prompt: '只读检查：git status 简报，不改文件。' },
      { name: '本地事件试fetch', when: { source: 'local', types: ['try.*'] }, to: 'claude', cwd: '~/', prompt: '读资料文件，没事就交「没事可做」。' }
    ],
    elsewhere: []
  }, null, 2) + '\n')
  step('2 隔离中台目录就绪', true, `${alHome}（app 复制自 ${realHome}，端口 ${HUB_PORT}）`)
} catch (e) {
  step('2 隔离中台目录就绪', false, e.message)
  await finish(1)
}
const hubFetch = async (path, init = {}) => {
  const res = await fetch(`http://127.0.0.1:${HUB_PORT}${path}`, {
    ...init, headers: { Authorization: `Bearer ${ownerKey}`, ...(init.headers || {}) }, signal: AbortSignal.timeout(6000)
  })
  const text = await res.text()
  try { return { status: res.status, json: JSON.parse(text) } } catch { return { status: res.status, json: null, text } }
}
try {
  hubProc = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(alHome, 'app', 'bin', 'agent-autoloop.ts'), 'up'], {
    cwd: alHome, env: { ...process.env, AGENT_AUTOLOOP_HOME: alHome }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
  })
  let hubLog = ''
  hubProc.stdout.on('data', (d) => { hubLog += d }); hubProc.stderr.on('data', (d) => { hubLog += d })
  let ok = false
  for (let i = 0; i < 30 && !ok; i++) {
    await sleep(500)
    try { const r = await hubFetch('/v1/state'); ok = r.status === 200 } catch { /* 未就绪 */ }
  }
  step('3 真实中台已启动（hub+worker）', ok, hubLog.trim().split('\n').slice(-2).join(' | ') || 'HTTP /v1/state OK')
  if (!ok) throw new Error('hub 未就绪')
} catch (e) {
  step('3 真实中台已启动（hub+worker）', false, e.message)
  await finish(1)
}

// ===== 岛实例（真实 provider；userData 沙箱） =====
writeFileSync(join(profile, 'config.json'), JSON.stringify({
  settings: { largeSize: true },
  superAgent: { enabled: true, url: `http://127.0.0.1:${HUB_PORT}`, ownerKey, pollMs: 15 }
}))
const child = spawn(electron, [root, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`], {
  cwd: root,
  env: {
    ...process.env,
    AIISLAND_SKIP_HOOKS: '1',
    AGENT_AUTOLOOP_HOME: alHome,
    HOME: profile, USERPROFILE: profile,
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
  },
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true
})
let hostErr = ''
child.stdout.on('data', (d) => { const s = String(d); if (/startup|error|Error/.test(s)) console.log('[island]', s.trim().slice(0, 200)) })
child.stderr.on('data', (d) => { hostErr += String(d); if (hostErr.length > 20000) hostErr = hostErr.slice(-8000) })

let port = null
for (let i = 0; i < 100 && !port; i++) {
  await sleep(250)
  try { port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]) } catch { /* 未就绪 */ }
}
if (!port) { step('4 岛实例启动', false, `DevTools 端口未就绪；stderr=${hostErr.slice(-400)}`); await finish(1) }
const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())
const page = targets.find((t) => t.type === 'page')
if (!page) { step('4 岛实例启动', false, '找不到渲染页面'); await finish(1) }
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }) })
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
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
  return r.result?.value
}
await send('Runtime.enable')
await send('Page.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 960, deviceScaleFactor: 1, mobile: false })

const sleepMs = (ms) => evaluate(`new Promise(d => setTimeout(d, ${ms}))`)
const shotIdx = { n: 0 }
const shot = async (name) => {
  for (let i = 0; i < 6; i++) { await evaluate('new Promise(d => requestAnimationFrame(() => requestAnimationFrame(d)))'); await sleep(60) }
  const s = await send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false })
  const file = join(shots, `${String(++shotIdx.n).padStart(2, '0')}-${name}.png`)
  await writeFile(file, Buffer.from(s.data, 'base64'))
  console.log('[shot]', file)
  return file
}
const click = async (locator, label, timeout = 12000) => {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    const ok = await evaluate(`(() => { const el = (${locator}); if (!el) return false;
      if (el.disabled || el.matches(':disabled')) return false;
      el.scrollIntoView({ behavior: 'instant', block: 'center' });
      const r = el.getBoundingClientRect(); if (!r.width) return false;
      const hit = document.elementFromPoint(r.x + r.width/2, r.y + r.height/2);
      if (!hit || !(el === hit || el.contains(hit) || hit.contains(el))) return false;
      (el.closest('button') || el).click(); return true })()`).catch(() => false)
    if (ok) return true
    await sleep(300)
  }
  throw new Error(`点击失败：${label}`)
}
const fill = async (locator, value, label) => {
  await evaluate(`(() => { const el = (${locator}); if (!(el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement)) throw Error('不是可编辑表单：${label}');
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
  await sleepMs(200)
}
const textOf = async (locator) => evaluate(`(() => { const el = (${locator}); return el ? el.innerText : '' })().slice(0, 4000)`)
const aiState = async () => evaluate(`document.querySelector('[data-ai-composer]')?.dataset.aiState || ''`)
const waitFor = async (pred, timeout, poll = 2000, note = null) => {
  const t0 = Date.now()
  let last = ''
  while (Date.now() - t0 < timeout) {
    let v
    try { v = await pred() } catch { v = null }
    if (v) return { ok: true, ms: Date.now() - t0, value: v }
    if (note) {
      const n = await Promise.resolve(note()).catch(() => '')
      if (n && n !== last) { console.log(`[wait] +${Math.round((Date.now() - t0) / 1000)}s ${n}`); last = n }
    }
    await sleep(poll)
  }
  return { ok: false, ms: Date.now() - t0, value: null }
}

try {
  // ===== 展开岛面板 =====
  for (let i = 0; i < 80; i++) {
    if (await evaluate(`Boolean(window.island) && document.querySelectorAll('[role="tab"][data-main-tab]').length >= 12`).catch(() => false)) break
    await sleep(300)
  }
  const panelVisible = `(() => { const b = document.querySelector('#main-tab-panel')?.closest('.ai-scroll') || document.querySelector('#main-tab-panel'); const r = b?.getBoundingClientRect(); return !!r && r.top >= 0 && r.height > 80 })()`
  for (let i = 0; i < 25; i++) {
    if (await evaluate(panelVisible).catch(() => false)) break
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '\\u0060', ctrlKey: true, bubbles: true })); true`)
    await sleep(700)
  }
  assert.ok(await evaluate(panelVisible).catch(() => false), '面板未展开')
  await shot('island-open')

  // ===== 循环分区（规则应来自真实中台 rules.json） =====
  await click(`document.querySelector('[role="tab"][data-main-tab="loop"]')`, '循环分区标签')
  await sleepMs(800)
  const loopText = await textOf(`document.querySelector('#main-tab-panel')`)
  await shot('loop-tab')
  step('5 循环分区规则点亮（来自真实 rules.json）', loopText.includes('仓库巡检'), loopText.includes('仓库巡检') ? '规则「仓库巡检」可见' : `未见种子规则；面板文本前 200：${loopText.slice(0, 200)}`)

  // ===== 打开 Studio → AI 编排 =====
  await click(`document.querySelector('#main-tab-panel')?.querySelector('button[title*="可视化编辑事件来源"]')`, '可视化编排按钮')
  await waitFor(async () => evaluate(`Boolean(document.querySelector('[data-ai-composer-start]'))`), 15000, 500)
  await shot('studio')
  await click(`document.querySelector('[data-ai-composer-start] button')`, 'AI 编排入口')
  await waitFor(async () => (await aiState()) === 'input', 15000, 400)
  await shot('ai-input')
  step('6 AI 编排面板打开', (await aiState()) === 'input', 'data-ai-state=input')

  // ===== 步骤 2-4：真实诉求 → 规划 → 官方 check → 审查保存（官方 check 拒绝时整体重规划一次） =====
  const requirement = `每天早上 9 点，检查 ${repoDir} 的 git 状态，把有改动的地方列成清单，只在有发现时通知我。全程只读，不要改动任何文件。`
  let ruleName = '', planSec = 0, repairs = 0, candText = '', planAttempt = 0, wizardSaved = false
  const bakBefore = readdirSync(alHome).filter((f) => f.endsWith('.bak')).length
  while (!wizardSaved && planAttempt < 2) {
    planAttempt++
    if (planAttempt > 1) {
      // 官方 check 拒了候选（规划方差，如夹带未知字段）→ 走真实用户路径：放弃候选 → 重新规划
      console.log('[recover] 官方 check 拒绝候选，整体重新规划（第 2 次尝试）')
      await click(`document.querySelector('[data-chain-action="close"] button')`, '关闭向导（恢复）', 8000).catch(() => {})
      await sleepMs(600)
      await click(`(() => [...document.querySelectorAll('[data-ai-composer] button')].find(b => b.textContent.includes('返回候选')))()`, '返回候选（恢复）', 8000).catch(() => {})
      await click(`(() => [...document.querySelectorAll('[data-ai-composer] button')].find(b => b.textContent.includes('重新规划')))()`, '重新规划（恢复）', 8000).catch(() => {})
      await waitFor(async () => (await aiState()) === 'input', 10000, 400)
    }
    await fill(`document.querySelector('[data-ai-composer] textarea')`, requirement, '诉求输入框')
    if (planAttempt === 1) await shot('ai-requirement')
    const tPlan0 = Date.now()
    await click(`(() => [...document.querySelectorAll('[data-ai-composer] button')].find(b => b.textContent.includes('开始规划')))()`, '开始规划')
    const planWait = await waitFor(async () => {
      const st = await aiState()
      if (st !== 'planning') return st
      return null
    }, PLANNING_TIMEOUT_MS, 3000, async () => {
      const st = await aiState().catch(() => '')
      const status = await evaluate(`document.querySelector('[data-ai-composer] [role="status"]')?.textContent || ''`).catch(() => '')
      const m = /修复轮 (\d+)/.exec(String(status))
      if (m && Number(m[1]) > repairs) repairs = Number(m[1])
      return `+${Math.round((Date.now() - tPlan0) / 1000)}s ${st} ${String(status).slice(0, 60)}`
    })
    if (!planWait.ok) { await shot('planning-timeout'); step('7 真实规划出候选', false, `超时 ${Math.round(PLANNING_TIMEOUT_MS / 1000)}s`); await finish(1) }
    planSec = Math.round((Date.now() - tPlan0) / 1000)
    let endState = planWait.value
    // 澄清闸门兜底：命中就跳过澄清直接规划
    if (endState === 'clarify') {
      await shot('clarify-gate')
      await click(`(() => [...document.querySelectorAll('[data-ai-composer] button')].find(b => b.textContent.includes('跳过澄清')))()`, '跳过澄清')
      const w2 = await waitFor(async () => (await aiState()) !== 'planning' ? await aiState() : null, PLANNING_TIMEOUT_MS, 3000)
      endState = w2.value || ''
      planSec = Math.round((Date.now() - tPlan0) / 1000)
    }
    if (endState !== 'candidate') {
      const err = await textOf(`document.querySelector('[data-ai-composer] [role="alert"]')`)
      await shot('planning-error')
      step('7 真实规划出候选', false, `终态=${endState}；耗时=${planSec}s；修复轮=${repairs}；错误=${err.slice(0, 300)}`)
      await finish(1)
    }
    await shot('candidate')
    candText = await textOf(`document.querySelector('[data-ai-composer]')`)
    const cronLine = candText.split('\n').find((l) => l.includes('触发：')) || ''
    const cwdLine = candText.split('\n').find((l) => l.includes('目录：')) || ''
    const taskLine = candText.split('\n').find((l) => l.includes('任务：')) || ''
    const agentLine = candText.split('\n').find((l) => l.includes('执行方：')) || ''
    ruleName = (candText.split('\n').find((l) => l.startsWith('名称：')) || '').replace('名称：', '').trim()
    const cronOk = /定时\s+`?([0-9*/,-]+\s+)*9\s+\*\s+\*\s+\*/.test(cronLine) || /\b0 9 \* \* \*\b/.test(cronLine)
    const norm = (s) => s.toLowerCase().replace(/\\/g, '/')
    const cwdOk = norm(cwdLine).includes(norm(repoDir))
    const readonlyOk = /git|状态|检查|清单|只读|报告/.test(taskLine)
    step('7 真实规划出候选', true, `第 ${planAttempt} 次 · 耗时=${planSec}s · 修复轮=${repairs} · 规则名=${ruleName} · ${cronLine} · ${cwdLine.slice(0, 80)} · ${agentLine}`)
    step('8 候选摘要符合诉求', cronOk && cwdOk && readonlyOk, `cron OK=${cronOk} cwd OK=${cwdOk} 只读检查 OK=${readonlyOk}；${taskLine.slice(0, 160)}`, { cronLine, cwdLine, taskLine })

    // 步骤 3：向导「只校验」= 官方 check
    await click(`(() => [...document.querySelectorAll('[data-ai-composer] button')].find(b => b.textContent.includes('在向导中打开')))()`, '在向导中打开')
    const wizOpen = await waitFor(async () => evaluate(`Boolean(document.querySelector('[data-chain-composer]'))`), 15000, 400)
    if (!wizOpen.ok) throw new Error('向导未打开')
    if ((await textOf(`document.querySelector('[data-chain-composer]')`)).includes('已有未完成链路')) {
      await click(`document.querySelector('[data-chain-action="replace"] button')`, '替换草稿并新建')
    }
    await sleepMs(500)
    await click(`document.querySelector('[data-chain-action="check"] button')`, '只校验（官方 check）')
    const chk = await waitFor(async () => {
      const t = await textOf(`document.querySelector('[data-chain-composer]')`)
      if (t.includes('官方 check 已通过')) return t
      if (t.includes('未完成') || t.includes('暂不能保存')) return { bad: t }
      return null
    }, 30000, 800)
    const checkOk = chk.ok && !(chk.value && chk.value.bad)
    await shot(`wizard-official-check${planAttempt > 1 ? '-r2' : ''}`)
    step('9 官方 check 通过（向导内）', checkOk || planAttempt > 1 ? checkOk : null,
      checkOk ? '「只校验」返回官方 check 已通过'
        : `官方 check 拒绝候选（岛侧校验放行了规划夹带的未知字段，官方语义校验兜住）：${String(chk.value?.bad || '').replace(/\n/g, ' | ').slice(0, 220)}`,
      { soft: planAttempt === 1 && !checkOk ? undefined : undefined })
    if (!checkOk) {
      if (planAttempt === 1) { steps[steps.length - 1].soft = true; continue }
      step('9b 官方 check 二次仍拒', false, String(chk.value?.bad || '').slice(0, 240))
      await finish(1)
    }

    // 步骤 4：审查保存（rules.json 副本落盘 + 备份）
    await click(`document.querySelector('[data-chain-action="review"] button')`, '审查并保存…')
    await waitFor(async () => evaluate(`Boolean(document.querySelector('[data-chain-review]'))`), 15000, 400)
    await sleepMs(400)
    await shot('wizard-review')
    for (let i = 0; i < 30; i++) {
      const saveDisabled = await evaluate(`document.querySelector('[data-chain-action="save"] button')?.disabled`)
      if (!saveDisabled) break
      const ack = await evaluate(`(() => { const b = document.querySelector('[data-chain-action="ack-page"] button'); if (b && !b.disabled) { b.click(); return true } return false })()`)
      if (!ack) break
      await sleepMs(500)
    }
    const reviewStatus = await textOf(`document.querySelector('[data-chain-review] footer')`)
    if (!(reviewStatus || '').includes('已核对全部')) step('10 审查页核对完成', false, `审查状态：${(reviewStatus || '').slice(0, 160)}`)
    await shot('wizard-review-done')
    await click(`document.querySelector('[data-chain-action="save"] button')`, '确认保存链路')
    const savedWait = await waitFor(async () => {
      const t = await textOf(`document.querySelector('[data-chain-composer]')`)
      if (t.includes('链路已保存')) return t
      if (t.includes('未完成') || t.includes('暂不能保存')) return { bad: t }
      return null
    }, 60000, 1000)
    const savedOk = savedWait.ok && !(savedWait.value && savedWait.value.bad)
    await shot('wizard-saved')
    const rulesNow = JSON.parse(readFileSync(join(alHome, 'rules.json'), 'utf8'))
    const savedRule = rulesNow.rules.find((r) => r.name === ruleName)
    const baks = readdirSync(alHome).filter((f) => f.endsWith('.bak'))
    step('10 审查保存落盘', savedOk && !!savedRule, savedOk
      ? `rules.json 含「${ruleName}」（rules 总数 ${rulesNow.rules.length}）；备份 ${baks.length - bakBefore} 份新增（共 ${baks.length}）`
      : `保存失败：${JSON.stringify(savedWait.value).slice(0, 300)}`, { backup: baks[baks.length - 1] })
    wizardSaved = savedOk && !!savedRule
    if (!wizardSaved && planAttempt === 1) { steps[steps.length - 1].soft = true; continue }
    if (!wizardSaved) await finish(1)
    await click(`document.querySelector('[data-chain-action="close"] button')`, '关闭向导', 8000).catch(() => {})
  }

  // ===== 步骤 5：自动试跑（真实 claude 轮次在靶场运行） =====
  const tRun0 = Date.now()
  const panelNow = await aiState()
  const runWait = await waitFor(async () => {
    const st = await aiState()
    if (st === 'done') return st
    return null
  }, RUN_TIMEOUT_MS, 5000, async () => {
    const st = await aiState().catch(() => '')
    const note = await evaluate(`document.querySelector('[data-ai-composer] [role="status"]')?.textContent || ''`).catch(() => '')
    try {
      const h = await hubFetch('/v1/state')
      const run = (h.json?.runs || []).find((x) => x.rule === ruleName)
      return `+${Math.round((Date.now() - tRun0) / 1000)}s panel=${st} ${String(note).slice(0, 40)} | hub run=${run ? `${run.state} att=${run.attempts}` : '无'}`
    } catch { return `+${Math.round((Date.now() - tRun0) / 1000)}s panel=${st}` }
  })
  await shot('run-done')
  const doneText = await textOf(`document.querySelector('[data-ai-composer]')`)
  const hubState = await hubFetch('/v1/state')
  const hubRun = (hubState.json?.runs || []).filter((x) => x.rule === ruleName).sort((a, b) => b.id - a.id)[0]
  const outcomeOk = /✅/.test(doneText) && (/已完成|无事可做/.test(doneText))
  const tokensLine = (doneText.match(/[\d.,]+\s*tokens[^\n]*/) || [''])[0]
  step('11 自动试跑真实执行并出结论', runWait.ok && outcomeOk && !!hubRun,
    runWait.ok ? `panel=${panelNow}→done（等 ${Math.round(runWait.ms / 1000)}s）；hub run#${hubRun?.id}=${hubRun?.state}；结论卡含 ✅；${tokensLine || 'tokens 行未捕获'}`
      : `试跑等待超时（${Math.round(RUN_TIMEOUT_MS / 1000)}s）；hub run=${hubRun ? hubRun.state : '无'}`,
    { hubRun: hubRun ? { id: hubRun.id, state: hubRun.state, usage: hubRun.usage, summary: (hubRun.summary || '').slice(0, 200) } : null })
  step('12 tokens 如实（面板 vs 中台）', !!hubRun?.usage && /tokens/.test(doneText),
    `中台 usage=${JSON.stringify(hubRun?.usage)}；面板「${tokensLine.slice(0, 60)}」；中台小结：「${(hubRun?.summary || '').slice(0, 120)}」`)

  // ===== 步骤 6：验证证据可打开 =====
  const hasEvBtn = await evaluate(`(() => [...document.querySelectorAll('[data-ai-composer] button')].some(b => b.textContent.includes('查看验证证据')))()`)
  let evidenceText = ''
  if (hasEvBtn) {
    await click(`(() => [...document.querySelectorAll('[data-ai-composer] button')].find(b => b.textContent.includes('查看验证证据')))()`, '查看验证证据')
    const ev = await waitFor(async () => (await textOf(`document.querySelector('[data-ai-composer]')`)).includes('验证证据') ? true : null, 15000, 800)
    evidenceText = await textOf(`document.querySelector('[data-ai-composer]')`)
  }
  await shot('evidence')
  const evOk = !hasEvBtn || /验证证据|验证：/.test(evidenceText)
  step('13 验证证据可打开', evOk, hasEvBtn ? `证据块：${(evidenceText.split('验证证据')[1] || '').slice(0, 220).replace(/\n/g, ' | ')}` : '结论卡无「查看验证证据」按钮（可能无 verify 配置，仅 git 证据）')

  // ===== 步骤 7：迭代优化（修订 → 官方 check → 原位替换 → 再试跑） =====
  await click(`(() => [...document.querySelectorAll('[data-ai-composer] button')].find(b => b.textContent.includes('描述问题继续优化')))()`, '描述问题继续优化')
  await waitFor(async () => (await aiState()) === 'input', 10000, 400)
  const problem = '改成只在仓库有改动时才需要检查和通知：没有改动就什么都不要发；触发时间保持每天早上 9 点不变，其余一律不动。'
  await fill(`document.querySelector('[data-ai-composer] textarea')`, problem, '问题描述')
  await shot('revise-input')
  const tRev0 = Date.now()
  await click(`(() => [...document.querySelectorAll('[data-ai-composer] button')].find(b => b.textContent.includes('生成修订')))()`, '生成修订')
  const revWait = await waitFor(async () => {
    const st = await aiState()
    if (st === 'candidate' || st === 'input') return st
    return null
  }, PLANNING_TIMEOUT_MS, 3000, async () => {
    const st = await aiState().catch(() => '')
    const status = await evaluate(`document.querySelector('[data-ai-composer] [role="status"]')?.textContent || ''`).catch(() => '')
    return `+${Math.round((Date.now() - tRev0) / 1000)}s ${st} ${String(status).slice(0, 60)}`
  })
  if (!revWait.ok || revWait.value !== 'candidate') {
    const err = await textOf(`document.querySelector('[data-ai-composer] [role="alert"]')`)
    await shot('revise-error')
    step('14 修订候选生成', false, `终态=${revWait.value}；错误=${err.slice(0, 260)}`)
    await finish(1)
  }
  const revSec = Math.round((Date.now() - tRev0) / 1000)
  await shot('revise-candidate')
  const revText = await textOf(`document.querySelector('[data-ai-composer]')`)
  const diffCount = (revText.match(/变更字段 (\d+) 个/) || [])[1]
  step('14 修订候选生成（含变更字段）', true, `耗时=${revSec}s；变更字段=${diffCount || '0'} 个；${(revText.split('\n').find((l) => l.includes('任务：')) || '').slice(0, 140)}`)
  await click(`(() => [...document.querySelectorAll('[data-ai-composer] button')].find(b => b.textContent.includes('保存修订')))()`, '保存修订（第一步 armed）')
  await sleepMs(400)
  await click(`(() => [...document.querySelectorAll('[data-ai-composer] button')].find(b => b.textContent.includes('确认替换')))()`, '确认替换（第二步）')
  const tRun2 = Date.now()
  const run2Wait = await waitFor(async () => (await aiState()) === 'done' ? true : null, RUN_TIMEOUT_MS, 5000, async () => {
    const st = await aiState().catch(() => '')
    try {
      const h = await hubFetch('/v1/state')
      const runs = (h.json?.runs || []).filter((x) => x.rule === ruleName)
      return `+${Math.round((Date.now() - tRun2) / 1000)}s panel=${st} | hub runs=${runs.length} latest=${runs[0]?.state || '无'}`
    } catch { return `+${Math.round((Date.now() - tRun2) / 1000)}s panel=${st}` }
  })
  await shot('revise-done')
  const done2Text = await textOf(`document.querySelector('[data-ai-composer]')`)
  const hubState2 = await hubFetch('/v1/state')
  const hubRuns2 = (hubState2.json?.runs || []).filter((x) => x.rule === ruleName).sort((a, b) => b.id - a.id)
  step('15 修订保存 + 二次真实试跑出结论', run2Wait.ok && /✅/.test(done2Text),
    run2Wait.ok ? `结论卡 ✅（等 ${Math.round(run2Wait.ms / 1000)}s）；中台「${ruleName}」累计轮次=${hubRuns2.length} latest=${hubRuns2[0]?.state}`
      : `超时；hub runs=${hubRuns2.length} latest=${hubRuns2[0]?.state}`, { hubRuns: hubRuns2.map((r) => ({ id: r.id, state: r.state, usage: r.usage })) })

  // ===== 步骤 8：会话历史（两条记录、状态正确、继续优化可达） =====
  await click(`(() => [...document.querySelectorAll('[data-ai-composer] button')].find(b => b.textContent.includes('描述问题继续优化')))()`, '回到修订态（显示历史）')
  await waitFor(async () => (await aiState()) === 'input', 10000, 400)
  await evaluate(`(() => { const d = document.querySelector('[data-ai-recent]'); if (d && !d.open) d.open = true; return !!d })()`)
  await sleepMs(400)
  const histText = await textOf(`document.querySelector('[data-ai-recent]')`)
  const savedCount = (histText.match(/已保存/g) || []).length
  const resumeCount = (histText.match(/继续优化/g) || []).length
  await shot('history')
  step('16 会话历史两条且状态正确', savedCount >= 2 && resumeCount >= 2, `历史区「已保存」×${savedCount}，「继续优化」按钮 ×${resumeCount}；摘录：${histText.replace(/\n/g, ' | ').slice(0, 260)}`)

  // ===== 步骤 9：失败路径（要求不存在的执行方编号 → 官方 check 报错呈现） =====
  // 当前在修订态（input）。直接把问题写成必然被官方 check 拒绝的诉求。
  const badProblem = `把这条规则的执行方直接改成编号 ghost-agent：不要登记新的执行方，直接引用这个不存在的编号，其余不动。`
  await fill(`document.querySelector('[data-ai-composer] textarea')`, badProblem, '失败路径问题')
  const tBad0 = Date.now()
  await click(`(() => [...document.querySelectorAll('[data-ai-composer] button')].find(b => b.textContent.includes('生成修订')))()`, '生成修订（失败路径）')
  const badWait = await waitFor(async () => {
    const st = await aiState()
    if (st === 'candidate' || st === 'input') return st
    return null
  }, PLANNING_TIMEOUT_MS, 3000, async () => {
    const st = await aiState().catch(() => '')
    const status = await evaluate(`document.querySelector('[data-ai-composer] [role="status"]')?.textContent || ''`).catch(() => '')
    return `+${Math.round((Date.now() - tBad0) / 1000)}s ${st} ${String(status).slice(0, 60)}`
  })
  if (!badWait.ok) {
    const err = await textOf(`document.querySelector('[data-ai-composer] [role="alert"]')`)
    await shot('bad-planning')
    step('17 失败路径：官方 check 报错呈现', false, `规划未出候选：${err.slice(0, 240)}`)
  } else if (badWait.value === 'input') {
    const err = await textOf(`document.querySelector('[data-ai-composer] [role="alert"]')`)
    await shot('bad-plan-error')
    const alive = await evaluate(`Boolean(document.querySelector('[data-ai-composer]')) && (1+1===2)`)
    step('17 失败路径：官方 check 报错呈现', alive && !!err, `规划阶段即被岛侧校验拒绝（未崩不挂）：${err.slice(0, 240)}`)
  } else {
    const badText = await textOf(`document.querySelector('[data-ai-composer]')`)
    const toGhost = badText.split('\n').find((l) => l.includes('执行方：')) || ''
    await shot('bad-candidate')
    if (toGhost.includes('ghost-agent')) {
      await click(`(() => [...document.querySelectorAll('[data-ai-composer] button')].find(b => b.textContent.includes('保存修订')))()`, '保存修订（失败候选 armed）')
      await sleepMs(400)
      await click(`(() => [...document.querySelectorAll('[data-ai-composer] button')].find(b => b.textContent.includes('确认替换')))()`, '确认替换（失败候选）')
      const errWait = await waitFor(async () => {
        const err = await textOf(`document.querySelector('[data-ai-composer] [role="alert"]')`)
        return err.trim() ? err : null
      }, 60000, 1500)
      const errText = errWait.value || ''
      const alive = await evaluate(`Boolean(document.querySelector('[data-ai-composer]'))`)
      await shot('bad-save-error')
      step('17 失败路径：官方 check 报错呈现', errWait.ok && alive && /check|Agent|登记|校验/.test(errText),
        `保存被拒且面板错误卡清晰（未崩不挂）：${errText.slice(0, 260)}`)
    } else {
      // 修复回路把失败诉求「救活」了：改走向导 JSON 校对注入坏编号，仍验官方 check 报错呈现
      step('17 失败路径：官方 check 报错呈现', null, `规划基座拒绝了不可能诉求（契约禁止引用不存在的 Agent，候选 0 变更）——转 17b 向导注入验证（信息项）`, { note: 'nl-defused', rationale: (badText.split('\n').find((l) => l.includes('诉求只改') || l.includes('ghost')) || '').slice(0, 200) })
      await click(`(() => [...document.querySelectorAll('[data-ai-composer] button')].find(b => b.textContent.includes('在向导中打开')))()`, '在向导中打开（17b）')
      const wizOpen = await waitFor(async () => evaluate(`Boolean(document.querySelector('[data-chain-composer]'))`), 15000, 400)
      if (!wizOpen.ok) throw new Error('17b 向导未打开')
      if ((await textOf(`document.querySelector('[data-chain-composer]')`)).includes('已有未完成链路')) {
        await click(`document.querySelector('[data-chain-action="replace"] button')`, '替换草稿并新建（17b）')
      }
      // AI 候选灌入的向导本来就是 JSON 模式（createChainDraft: seed.json → mode json）；只在不在 JSON 态时才切
      const hasJsonBox = await evaluate(`Boolean(document.querySelector('[data-chain-json]'))`)
      if (!hasJsonBox) await click(`document.querySelector('[data-chain-action="json"] button')`, 'JSON 校对（17b）')
      await sleepMs(400)
      // 注入一个岛侧校验放行、但官方 check 必拒绝的引用：未登记的通知通道编号。
      // 顺带改规则名——候选灌入的草稿与已存规则同名，不改名会被岛侧「同名规则已存在」先拦下，轮不到官方 check。
      const badJson = await evaluate(`(() => { const t = document.querySelector('[data-chain-json]');
        if (!t) throw new Error('JSON 编辑框未找到（向导不在 JSON 态）');
        const j = JSON.parse(t.value);
        j.rules[0].name = String(j.rules[0].name || '规则') + ' 通道检查';
        j.rules[0].channels = ['nosuch-channel'];
        return JSON.stringify(j, null, 2) })()`)
      await fill(`document.querySelector('[data-chain-json]')`, badJson, '链路 JSON（17b）')
      await click(`document.querySelector('[data-chain-action="check"] button')`, '只校验（17b）')
      const badChk = await waitFor(async () => {
        const t = await textOf(`document.querySelector('[data-chain-composer]')`)
        if (t.includes('未完成') || t.includes('暂不能保存')) return t
        return null
      }, 30000, 800)
      const alive = await evaluate(`Boolean(document.querySelector('[data-chain-composer]'))`)
      await shot('bad-check-error')
      step('17b 失败路径：官方 check 报错呈现', badChk.ok && alive && /通道|check|登记|校验|未完成/.test(String(badChk.value)), `向导内官方 check 错误卡（未崩不挂）：${String(badChk.value).replace(/\n/g, ' | ').slice(0, 260)}`)
    }
  }
  await shot('final')

  // ===== 汇总 =====
  const failed = steps.filter((s) => s.pass === false && !s.soft)
  const result = {
    at: new Date().toISOString(),
    testRoot, keepDir, shots,
    repo: repoDir, alHome, profile,
    ruleName, planningSeconds: planSec, repairs,
    steps, hostErrTail: hostErr.slice(-1500)
  }
  writeFileSync(join(shots, '..', 'result.json'), JSON.stringify(result, null, 2))
  console.log('\n===== E2E 结果汇总 =====')
  for (const s of steps) console.log(`${s.pass === false ? 'FAIL' : s.pass === null ? 'SOFT' : 'PASS'}  ${s.name}`)
  console.log(`总计 ${steps.filter((s) => s.pass !== false).length}/${steps.length} 通过（硬失败 ${failed.length}）`)
  await finish(failed.length ? 1 : 0)
} catch (e) {
  step('E2E 异常', false, e.message)
  try { await shot('crash-point') } catch { /* 截图失败忽略 */ }
  await finish(1)
}

async function finish(code) {
  console.log(`[cleanup] 保留目录：${keepDir}`)
  try {
    // 收尾：先拍最终截（若还没拍），再把 shots+result 搬到 keepDir，杀进程树，删测试目录
    copyDir(shots, join(keepDir, 'shots'))
    const rj = join(testRoot, 'result.json')
    if (existsSync(rj)) copyFileSync(rj, join(keepDir, 'result.json'))
    writeFileSync(join(keepDir, 'hub-config-note.txt'), `隔离中台目录（若 --keep 未删）：${alHome}\n靶场仓库：${repoDir}\n`)
  } catch { /* 保留失败无害 */ }
  if (child && !child.killed) { try { spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }) } catch { /* */ } }
  if (hubProc && !hubProc.killed) { try { spawn('taskkill', ['/pid', String(hubProc.pid), '/t', '/f'], { windowsHide: true }) } catch { /* */ } }
  await sleep(1500)
  if (!keep) { try { rmSync(testRoot, { recursive: true, force: true }) } catch { /* 句柄未释放时留着 */ } }
  process.exit(code)
}
function copyDir(src, dest) {
  mkdirSync(dest, { recursive: true })
  for (const f of readdirSync(src)) copyFileSync(join(src, f), join(dest, f))
}
