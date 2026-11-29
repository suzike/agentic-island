// 迷你条 Stage 性能采样探针（约束 30 验收）：隔离实例开迷你条，静置后采样 GPU 进程 CPU——idle 态增量必须 <5%（单核）。
// 口径（见 memory transparent-window-perf / m1-v090-trusted-line）：GPU 进程 CPU%；对照状态确认迷你条仍在屏。
// 用法：node scripts/probe-ambient-perf.mjs
import { spawn, execFileSync } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const port = 9453
const profile = await mkdtemp(join(tmpdir(), 'aiisland-ambperf-'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (msg) => process.stdout.write(`${msg}\n`)

class Cdp {
  constructor(url) { this.seq = 0; this.pending = new Map(); this.ws = new WebSocket(url) }
  async open() {
    await new Promise((resolveOpen, reject) => {
      this.ws.addEventListener('open', resolveOpen, { once: true })
      this.ws.addEventListener('error', reject)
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
    return new Promise((resolveSend, reject) => { this.pending.set(id, { resolve: resolveSend, reject }); this.ws.send(JSON.stringify({ id, method, params })) })
  }
  close() { this.ws.close() }
}

const child = spawn(electron, [root, `--remote-debugging-port=${port}`], {
  cwd: root,
  env: { ...process.env, AIISLAND_SKIP_HOOKS: '1', AIISLAND_ALLOW_AUDIT_INSTANCE: '1', AIISLAND_AUDIT_USER_DATA: profile },
  stdio: 'ignore',
  windowsHide: true
})
const cleanup = () => { try { child.kill() } catch { /* */ } }
process.on('exit', cleanup)

async function waitForTarget() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())
      const target = targets.find((item) => item.type === 'page' && item.title === 'Agentic-Island')
      if (target) return target
    } catch { /* starting */ }
    await sleep(250)
  }
  throw new Error('CDP target 未出现')
}

const target = await waitForTarget()
const cdp = new Cdp(target.webSocketDebuggerUrl)
await cdp.open()
await cdp.send('Runtime.enable')
const evaluate = async (expression) => {
  const out = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (out.exceptionDetails) throw new Error(`${out.exceptionDetails.text} ${out.exceptionDetails.exception?.description || ''}`.trim())
  return out.result?.value
}
const untilEval = async (expression, label, timeout = 20_000) => {
  for (let attempt = 0; attempt < timeout / 100; attempt += 1) {
    const value = await evaluate(expression).catch(() => false)
    if (value) return value
    await sleep(100)
  }
  throw new Error(`等待超时：${label}`)
}

// ===== 1) 开启迷你条（同 stage 探针路径） =====
await untilEval(`Boolean(document.querySelector('[role="tab"][data-main-tab]'))`, '主分区标签出现')
await evaluate(`(() => { const tab=[...document.querySelectorAll('[role="tab"][data-main-tab]')].find((item)=>item.textContent?.trim().startsWith('设置')); tab?.click(); return Boolean(tab) })()`)
await sleep(600)
const switchHit = await evaluate(`(() => {
  const hits = [...document.querySelectorAll('[data-terminal-workspace], [role="switch"], label, button, div')].filter((el) => (el.textContent || '').includes('常驻迷你条') && el.querySelector('input[type="checkbox"], [role="switch"], button'))
  const sw = hits[hits.length - 1]?.querySelector('input[type="checkbox"], [role="switch"], button')
  if (!sw) return false
  ;(sw.click ? sw.click() : sw.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  return true
})()`)
if (!switchHit) throw new Error('未能开启迷你条')
await untilEval(`Boolean(document.querySelector('[data-ambient-bar]'))`, '迷你条渲染', 15_000)
log('[1] 迷你条已开启')

// ===== 2) 静置 20s（插播/入场动画平息，进入 idle 档） =====
await sleep(20_000)
const state = await evaluate(`JSON.stringify({ idle: document.querySelector('[data-ambient-bar]')?.getAttribute('data-idle'), stow: document.querySelector('[data-ambient-bar]')?.getAttribute('data-stow'), calm: document.querySelector('[data-ambient-bar]')?.getAttribute('data-calm') })`)
log('[2] 静置后状态 ' + state)

// ===== 3) GPU 进程 CPU 采样（30s 窗，PowerShell TotalProcessorTime 差值） =====
const psScript = (label) => `\$procs = Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | Where-Object { \$_.CommandLine -match '${label}' }; \$sum = 0; foreach (\$p in \$procs) { \$os = Get-Process -Id \$p.ProcessId -ErrorAction SilentlyContinue; if (\$os) { \$sum += \$os.TotalProcessorTime.TotalSeconds } }; Write-Output \$sum`
const gpuBefore = Number(execFileSync('powershell', ['-NoProfile', '-Command', psScript('--type=gpu-process')], { encoding: 'utf8' }).trim())
const t0 = Date.now()
await sleep(30_000)
const gpuAfter = Number(execFileSync('powershell', ['-NoProfile', '-Command', psScript('--type=gpu-process')], { encoding: 'utf8' }).trim())
const elapsedS = (Date.now() - t0) / 1000
const gpuCores = (gpuAfter - gpuBefore) / elapsedS // 单核占比（1=100% 一个核）
const barAlive = await evaluate(`Boolean(document.querySelector('[data-ambient-bar]'))`)
log(`[3] GPU 进程 CPU：${(gpuCores * 100).toFixed(1)}% 核（30s 窗）· 迷你条仍在屏=${barAlive}`)

const passed = gpuCores < 0.05 && barAlive
log(passed ? 'PERF PASSED（idle GPU 增量 <5%）' : `PERF FAILED（GPU ${(gpuCores * 100).toFixed(1)}% ≥ 5% 或条不在屏）`)
cdp.close()
cleanup()
process.exit(passed ? 0 : 1)
