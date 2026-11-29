// 终端 R6 性能基准探针：隔离 Electron 实例 + 真 PTY 终端（ConPTY PowerShell），证据驱动的测量——
//   A) 洪泛吞吐：10 万行快速输出总耗时 + 丢行检测（write 层唯一索引集合断言 1..N 完整）+ IPC chunk 计数
//      + PowerShell 纯生成参照（$null 吸收输出），把「Shell 自身耗时」与「岛侧管道耗时」分开
//   B) 回滚完整性：45k 行（< 50k 回滚上限）后逐行扫 xterm buffer，断言行数完整（无丢行/重复）
//   C) tail -f：每 50ms 一行持续 30s 期间的渲染 FPS（rAF 计数）
//   D) 输入延迟：按键（CDP 真实键盘事件）→ 回显写入 xterm 解析完成的耗时，中位数十次
//   E) 多会话内存：6 会话各 2 万行后渲染层堆（performance.memory）+ 主进程 RSS（audit-gated IPC）
//   F) 块 decoration：500 块构建耗时 + 滚动 FPS（开/关对比）+ DOM 规模
//   G) resize：500 块下快速 resize 的帧率与尺寸稳定耗时
//   H) 会话切换：6 会话轮切延迟（点击 → 宿主归属变更），中位数
//   I) 大缓冲搜索：45k 行缓冲上 无命中(全扫描) / 单命中 / 2000 命中封顶 三种查询耗时
//   J) 逃逸序列安全：OSC 777 / OSC 52 / 私有模式滥用 / 参数洪泛 / 伪 633 退出码等注入，断言不崩溃可用
//   K) 内存回归：反复创建/关闭会话 20 轮，GC 后堆/RSS 断言不持续增长
//   L) 空闲挂起：1 分钟档端到端（挂起提示 + PTY 数下降 + 回车重连）；运行中命令不被误挂
// 产出：结构化 JSON（--out 指定文件，默认临时目录）供以后回归对比；stdout 打印摘要表。
// 用法：node scripts/bench-terminal.mjs [--out <file>] [--only a,c,f] [--quick]
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const args = process.argv.slice(2)
const argOf = (name) => {
  const index = args.indexOf(name)
  return index >= 0 && args[index + 1] ? args[index + 1] : undefined
}
const hasFlag = (name) => args.includes(name)
const only = argOf('--only') ? new Set(argOf('--only').split(',').map((s) => s.trim())) : null
const quick = hasFlag('--quick')
const outFile = argOf('--out') || join(tmpdir(), `bench-terminal-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.json`)
const port = 9443
const profile = await mkdtemp(join(tmpdir(), 'aiisland-bench-terminal-'))
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms))
const FLOOD_LINES = 100_000
const INT_LINES = 45_000
const MEM_LINES = 20_000
const MEM_SESSIONS = 6
const BLOCKS = 500
const TAIL_TICKS = 600 // 600 × 50ms = 30s
const LEAK_ROUNDS = 20

const result = { meta: { startedAt: new Date().toISOString(), quick, floodLines: FLOOD_LINES, intLines: INT_LINES, memLines: MEM_LINES, memSessions: MEM_SESSIONS, blocks: BLOCKS, tailTicks: TAIL_TICKS, leakRounds: LEAK_ROUNDS }, scenarios: {} }
const run = (key) => !only || only.has(key)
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

async function waitForTarget() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json())
      const target = targets.find((item) => item.type === 'page' && item.title === 'Agentic-Island')
      if (target) return target
    } catch { /* renderer is still starting */ }
    await sleep(250)
  }
  throw new Error('等待 Electron renderer 超时')
}

const child = spawn(electron, [root, `--remote-debugging-port=${port}`], {
  cwd: root,
  env: {
    ...process.env,
    AIISLAND_SKIP_HOOKS: '1',
    AIISLAND_ALLOW_AUDIT_INSTANCE: '1',
    AIISLAND_AUDIT_USER_DATA: profile
  },
  stdio: 'ignore',
  windowsHide: true
})

let cdp
try {
  const target = await waitForTarget()
  cdp = new Cdp(target.webSocketDebuggerUrl)
  await cdp.open()
  await cdp.send('Runtime.enable')
  await cdp.send('Page.enable')
  const evaluate = async (expression) => {
    const out = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (out.exceptionDetails) throw new Error(`${out.exceptionDetails.text} ${out.exceptionDetails.exception?.description || ''}`.trim())
    return out.result?.value
  }
  // untilEval 接收**页面表达式字符串**：不要改成「传函数再 toString 包装」——箭头函数源码里的
  // 插值不会被求值（页面上是未定义变量 → ReferenceError），其余表达式还会因返回非空字符串恒真。
  const untilEval = async (expression, label, timeout = 20_000) => {
    for (let attempt = 0; attempt < timeout / 100; attempt += 1) {
      const value = await evaluate(expression).catch(() => false)
      if (value) return value
      await sleep(100)
    }
    throw new Error(`等待超时：${label}`)
  }
  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms))
  const termExpr = `document.querySelector('[data-terminal-host] > div').__xterm`
  const rowsText = () => evaluate(`document.querySelector('.xterm-rows')?.textContent || ''`)
  const mainStats = () => evaluate(`window.island.debugProcessStats().then((s) => ({ rss: s.rss, heapUsed: s.heapUsed, ptySessions: s.ptySessions, ptyAliveIds: s.ptyAliveIds || [], ok: s.ok }))`)
  // 渲染层堆用 CDP Performance.getMetrics（performance.memory 是惰性量化值，20 轮会读到同一个数）
  let perfMetricsAvailable = true
  await cdp.send('Performance.enable').then(() => { perfMetricsAvailable = true }).catch(() => { perfMetricsAvailable = false })
  const rendererHeapMB = async () => {
    if (perfMetricsAvailable) {
      const metrics = await cdp.send('Performance.getMetrics').catch(() => null)
      const heap = metrics?.metrics?.find((m) => m.name === 'JSHeapUsedSize')
      if (heap) return Math.round(heap.value / 1024 / 1024 * 10) / 10
    }
    return evaluate(`Math.round(performance.memory.usedJSHeapSize / 1024 / 1024 * 10) / 10`)
  }
  const rafFrames = () => evaluate(`window.__raf.frames`)
  const gc = async () => { await cdp.send('HeapProfiler.collectGarbage').catch(() => {}) }
  const pressEnter = async () => {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  }
  const termInput = (command) => evaluate(`${termExpr}.input(${JSON.stringify(command + '\r')}); true`)
  const newTab = async () => {
    const before = await evaluate(`[...document.querySelectorAll('[role="tab"][data-terminal-session-id]')].length`)
    await evaluate(`document.querySelector('[title^="新建终端标签"]')?.click(); true`)
    await untilEval(`[...document.querySelectorAll('[role="tab"][data-terminal-session-id]')].length === ${before + 1}`, '新会话标签出现')
    // 等宿主真的切到新标签（最后一个）：防止轮询窗口期把输入打进旧会话
    await untilEval(`(() => { const tabs=[...document.querySelectorAll('[role="tab"][data-terminal-session-id]')]; const last = tabs[tabs.length-1]; return last && document.querySelector('[data-terminal-host]')?.getAttribute('data-terminal-session-id') === last.getAttribute('data-terminal-session-id') })()`, '新会话已激活')
  }
  const activateTab = async (index) => {
    await evaluate(`document.querySelectorAll('[role="tab"][data-terminal-session-id]')[${index}]?.click(); true`)
    // 等宿主真的切过去：React 效果是异步的，立即往 host 里输入会打进旧会话（[L] 守卫超时的根因）
    await untilEval(`document.querySelector('[data-terminal-host]')?.getAttribute('data-terminal-session-id') === document.querySelectorAll('[role="tab"][data-terminal-session-id]')[${index}]?.getAttribute('data-terminal-session-id')`, `切换到会话 ${index}`, 5000)
    await sleep(150)
  }
  const waitPrompt = async (label, timeout = 15_000) => {
    await untilEval(`((document.querySelector('.xterm-rows')?.textContent || '').includes('PS '))`, `${label} 出现提示符`, timeout)
  }

  // ===== boot：面板打开、终端就绪、探针钩子 =====
  const bootT0 = Date.now()
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (await evaluate(`Boolean(document.querySelector('[role="tablist"]'))`).catch(() => false)) break
    await sleep(100)
  }
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'\`',ctrlKey:true,bubbles:true}));true`)
  await sleep(700)
  await evaluate(`(() => { const tab=[...document.querySelectorAll('[role="tab"][data-main-tab]')].find((item)=>item.textContent?.trim().startsWith('终端')); tab?.click(); return Boolean(tab) })()`)
  await untilEval(`Boolean(document.querySelector('[data-terminal-host] .xterm'))`, 'xterm 宿主就绪')
  await sleep(1200)
  await untilEval(`((document.querySelector('.xterm-rows')?.textContent || '')).includes('PS ')`, '首个 PTY 提示符')
  await evaluate(`window.__benchErrors=[];window.addEventListener('error',(e)=>window.__benchErrors.push(e.message));window.addEventListener('unhandledrejection',(e)=>window.__benchErrors.push(String(e.reason)));
    window.__raf={frames:0};(function loop(){window.__raf.frames++;requestAnimationFrame(loop)})();true`)
  result.meta.bootMs = Date.now() - bootT0
  log(`[boot] 隔离实例就绪（${result.meta.bootMs}ms），PTY 已连接`)

  // 回滚 50k：先在设置面板切档，后续所有会话都用大回滚（完整性/搜索场景依赖）
  {
    await evaluate(`document.querySelector('[title="命令工具、历史与收藏"]')?.click(); true`)
    await sleep(400)
    const toolsPanel = `(() => [...document.querySelectorAll('[data-solid]')].reverse().find((s)=>s.querySelector('[title="关闭面板"]') && s.textContent.includes('PowerShell 工具') && !s.querySelector('[data-main-tab]')) || null)()`
    await evaluate(`(() => { const p=${toolsPanel}; const b=[...p.querySelectorAll('button')].find((x)=>x.textContent?.trim()==='设置'); b?.click(); return true })()`)
    await untilEval(`Boolean(document.querySelector('[data-terminal-scrollback]'))`, '设置视图挂载')
    await evaluate(`(() => { const wrap=document.querySelector('[data-terminal-scrollback]'); const btn=[...wrap.querySelectorAll('button')].find((b)=>b.textContent.trim()==='50k'); btn?.click(); return Boolean(btn) })()`)
    await untilEval(`${termExpr}?.options?.scrollback === 50000`, '回滚 50k 即时生效')
    await evaluate(`(() => { const p=${toolsPanel}; p?.querySelector('[title="关闭面板"]')?.click(); return true })()`)
    await sleep(300)
    log(`[boot] 回滚已切 50k（完整性与搜索场景前置条件）`)
  }

  // ===== [A] 洪泛吞吐：10 万行 =====
  if (run('a')) {
    await evaluate(`(() => {
      const term = ${termExpr}
      window.__flood = { seen: new Uint8Array(${FLOOD_LINES + 1}), count: 0, bytes: 0, chunks: 0 }
      const orig = term.write.bind(term)
      term.write = (d, cb) => {
        const f = window.__flood
        if (typeof d === 'string') {
          f.bytes += d.length; f.chunks++
          if (d.indexOf('FLOODLINE-') >= 0) {
            const re = /FLOODLINE-(\\d+)/g
            let m
            while ((m = re.exec(d)) !== null) {
              const idx = Number(m[1])
              if (idx >= 1 && idx <= ${FLOOD_LINES} && !f.seen[idx]) { f.seen[idx] = 1; f.count++ }
            }
          }
        }
        return orig(d, cb)
      }
      return true
    })()`)
    // PowerShell 纯生成参照：输出被 $null 吸收，测 Shell 自身循环耗时（不进 PTY）。
    // 完成标记必须拼出来（"FLOODGEN" + "-MS="）：命令回显里含字面量前缀，直接 includes 会把「回显到达」误判成「执行完成」。
    await termInput('$g=[System.Diagnostics.Stopwatch]::StartNew(); for($i=1;$i -le 100000;$i++){ $null = "FLOODGEN-$i" }; Write-Output ("FLOODGEN" + "-MS=" + $g.ElapsedMilliseconds)')
    await untilEval(`/FLOODGEN-MS=\\d+/.test((document.querySelector('.xterm-rows')?.textContent || ''))`, '生成参照完成', 120_000)
    await sleep(300)
    const psGenMs = Number(/FLOODGEN-MS=(\d+)/.exec(await rowsText())?.[1] || 0)
    // 真洪泛：10 万行全量进 PTY → IPC → xterm（完成标记同样拼接防回显误判）
    const t0 = Date.now()
    await termInput('for($i=1;$i -le 100000;$i++){ "FLOODLINE-$i" }; Write-Output ("FLOOD" + "-DONE")')
    await untilEval(`/FLOOD-DONE/.test((document.querySelector('.xterm-rows')?.textContent || ''))`, '10 万行洪泛完成', 240_000)
    const totalMs = Date.now() - t0
    await sleep(600)
    const flood = await evaluate(`(() => { const f = window.__flood; return { count: f.count, chunks: f.chunks, bytes: f.bytes } })()`)
    result.scenarios.flood = {
      lines: FLOOD_LINES,
      totalMs,
      linesPerSec: Math.round(FLOOD_LINES / (totalMs / 1000)),
      mbPerSec: Math.round((flood.bytes / 1024 / 1024) / (totalMs / 1000) * 10) / 10,
      receivedUnique: flood.count,
      complete: flood.count === FLOOD_LINES,
      ipcChunks: flood.chunks,
      avgChunkBytes: flood.chunks ? Math.round(flood.bytes / flood.chunks) : 0,
      psGenMs
    }
    assert.equal(result.scenarios.flood.complete, true, `10 万行必须完整到达（实际 ${flood.count}）`)
    log(`[A] 洪泛 10 万行：${totalMs}ms（${result.scenarios.flood.linesPerSec} 行/s，${result.scenarios.flood.mbPerSec}MB/s），行完整=${flood.count}/100000，IPC chunks=${flood.chunks}，PS 纯生成参照=${psGenMs}ms`)
  }

  // ===== [D] 输入延迟（在空闲会话上先做，避免后续场景的持续输出干扰采样）=====
  if (run('d')) {
    await newTab()
    await waitPrompt('输入延迟会话')
    await evaluate(`(() => {
      const term = ${termExpr}
      window.__lat = { t0: 0, writeAt: 0, parsedAt: 0, expect: '' }
      document.addEventListener('keydown', () => { if (window.__lat.expect) window.__lat.t0 = performance.now() }, true)
      const orig = term.write.bind(term)
      term.write = (d, cb) => {
        if (window.__lat.expect && typeof d === 'string' && d.includes(window.__lat.expect)) {
          if (!window.__lat.writeAt) window.__lat.writeAt = performance.now()
          orig(d, () => { if (!window.__lat.parsedAt) window.__lat.parsedAt = performance.now(); if (cb) cb() })
          return
        }
        return orig(d, cb)
      }
      return true
    })()`)
    const samples = []
    const chars = 'abcdefghij'
    for (let i = 0; i < 10; i += 1) {
      await evaluate(`window.__lat = { t0: 0, writeAt: 0, parsedAt: 0, expect: ${JSON.stringify(chars[i])} }; true`)
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: chars[i], code: `Key${chars[i].toUpperCase()}`, text: chars[i], windowsVirtualKeyCode: 65 + i, nativeVirtualKeyCode: 65 + i })
      await untilEval(`window.__lat.parsedAt > 0`, `回显 ${i}`, 5000)
      samples.push(await evaluate(`Math.round((window.__lat.parsedAt - window.__lat.t0) * 10) / 10`))
      await sleep(120)
    }
    for (let i = 0; i < 14; i += 1) await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
    samples.sort((a, b) => a - b)
    result.scenarios.inputLatency = { samples: samples.length, medianMs: samples[Math.floor(samples.length / 2)], minMs: samples[0], maxMs: samples[samples.length - 1], all: samples }
    log(`[D] 输入延迟（按键→回显解析）：中位 ${result.scenarios.inputLatency.medianMs}ms（min ${samples[0]} / max ${samples[samples.length - 1]}，n=10）`)
  }

  // ===== [B] 回滚完整性：45k 行逐行断言 =====
  if (run('b')) {
    await newTab()
    await waitPrompt('完整性会话')
    const t0 = Date.now()
    await termInput(`for($i=1;$i -le ${INT_LINES};$i++){ "INTLINE-$i" }; Write-Output ("INT" + "-DONE")`)
    await untilEval(`/INT-DONE/.test((document.querySelector('.xterm-rows')?.textContent || ''))`, '45k 行完成', 180_000)
    await sleep(500)
    const found = await evaluate(`(() => {
      const buf = ${termExpr}.buffer.active
      const re = /INTLINE-\\d+/
      let count = 0
      for (let row = 0; row < buf.length; row++) {
        const line = buf.getLine(row)
        if (line && re.test(line.translateToString(true))) count++
      }
      return count
    })()`)
    result.scenarios.integrity = { lines: INT_LINES, found, complete: found === INT_LINES, fillMs: Date.now() - t0, bufferLength: await evaluate(`${termExpr}.buffer.active.length`) }
    assert.equal(result.scenarios.integrity.complete, true, `45k 行回滚必须完整（buffer 实际 ${found}）`)
    log(`[B] 回滚完整性：${found}/${INT_LINES} 行完整保留（buffer ${result.scenarios.integrity.bufferLength} 行，填充 ${result.scenarios.integrity.fillMs}ms）`)
  }

  // ===== [I] 大缓冲搜索（复用 45k 行缓冲）=====
  if (run('i')) {
    await evaluate(`(() => { const btn = [...document.querySelectorAll('[data-terminal-frame] [title*="搜索终端输出"]')].pop(); btn?.click(); return Boolean(btn) })()`)
    await untilEval(`Boolean(document.querySelector('[data-terminal-search-status]'))`, '搜索框出现')
    const searchOnce = async (query, expectText, timeoutMs) => {
      const t0 = await evaluate(`(() => {
        const input = document.querySelector('[data-terminal-frame] input[title*="搜索当前终端缓冲区"], [data-terminal-frame] input[placeholder*="搜索当前终端缓冲区"]')
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
        setter.call(input, '')
        window.__searchT0 = performance.now()
        setter.call(input, ${JSON.stringify(query)})
        input.dispatchEvent(new Event('input', { bubbles: true }))
        return true
      })()`)
      await untilEval(`((document.querySelector('[data-terminal-search-status]')?.textContent || '')).includes(${JSON.stringify(expectText)})`, `搜索 ${query}`, timeoutMs)
      const at = await evaluate(`performance.now()`)
      return Math.round(at - (await evaluate(`window.__searchT0`)))
    }
    const noHitTotal = await searchOnce('ZZZQ-NOPE', '未找到', 30_000)
    const singleTotal = await searchOnce('INTLINE-45000', '1 处命中', 30_000)
    const cappedTotal = await searchOnce('INTLINE-', '处命中', 30_000)
    await evaluate(`(() => { const btns = [...document.querySelectorAll('[data-terminal-frame] [title="关闭搜索（Esc）"]')]; btns.at(-1)?.click(); return true })()`)
    result.scenarios.search = {
      bufferLines: INT_LINES,
      noHitTotalMs: noHitTotal,
      noHitScanMs: Math.max(0, noHitTotal - 160),
      singleHitTotalMs: singleTotal,
      singleHitScanMs: Math.max(0, singleTotal - 160),
      capped2000TotalMs: cappedTotal,
      capped2000ScanMs: Math.max(0, cappedTotal - 160),
      note: '总耗时含 160ms 输入防抖；ScanMs 为扣除防抖后的近似扫描耗时'
    }
    log(`[I] 45k 行搜索：无命中全扫描 ${result.scenarios.search.noHitScanMs}ms（含防抖 ${noHitTotal}ms），单命中 ${result.scenarios.search.singleHitScanMs}ms，2000 封顶 ${result.scenarios.search.capped2000ScanMs}ms`)
  }

  // ===== [C] tail -f：每 50ms 一行持续 30s 的渲染 FPS =====
  if (run('c')) {
    await newTab()
    await waitPrompt('tail 会话')
    const rafStart = await rafFrames()
    const t0 = Date.now()
    await termInput(`$i=0; while($i -lt ${TAIL_TICKS}){ "TICK $i"; $i++; Start-Sleep -Milliseconds 50 }; Write-Output ("TICK" + "-DONE")`)
    await untilEval(`/TICK-DONE/.test((document.querySelector('.xterm-rows')?.textContent || ''))`, 'tail 30s 完成', 60_000)
    const wallMs = Date.now() - t0
    const rafEnd = await rafFrames()
    result.scenarios.tailFps = { durationSec: Math.round(wallMs / 100) / 10, linesEmitted: TAIL_TICKS, frames: rafEnd - rafStart, fps: Math.round((rafEnd - rafStart) / (wallMs / 1000)) }
    log(`[C] tail -f（${TAIL_TICKS} 行 × 50ms，实际 ${result.scenarios.tailFps.durationSec}s）：渲染 FPS=${result.scenarios.tailFps.fps}`)
  }

  // ===== [E] 多会话内存：6 会话各 2 万行 =====
  if (run('e')) {
    const tabBase = await evaluate(`[...document.querySelectorAll('[role="tab"][data-terminal-session-id]')].length`)
    for (let i = 0; i < MEM_SESSIONS; i += 1) await newTab()
    for (let i = 0; i < MEM_SESSIONS; i += 1) {
      await activateTab(tabBase + i)
      await waitPrompt(`内存会话 ${i + 1}`)
      await termInput(`for($c=1;$c -le ${MEM_LINES};$c++){ "MEMLINE-$c" }; Write-Output ("MEMDONE" + "-${i}")`)
      await untilEval(`/MEMDONE-${i}/.test((document.querySelector('.xterm-rows')?.textContent || ''))`, `会话 ${i + 1} 2 万行完成`, 120_000)
    }
    await gc()
    await sleep(400)
    const heap = await rendererHeapMB()
    const stats = await mainStats()
    const domNodes = await evaluate(`document.getElementsByTagName('*').length`)
    result.scenarios.multiMem = { sessions: MEM_SESSIONS, linesEach: MEM_LINES, rendererHeapMB: heap, mainRssMB: Math.round(stats.rss / 1024 / 1024), ptySessions: stats.ptySessions, domNodes, statsOk: stats.ok }
    assert.equal(stats.ok, true, 'debugProcessStats 应在审计实例返回真实数据')
    log(`[E] 多会话内存（${MEM_SESSIONS} × ${MEM_LINES} 行）：渲染堆 ${heap}MB，主进程 RSS ${result.scenarios.multiMem.mainRssMB}MB，PTY 存活 ${stats.ptySessions}，全文档 DOM ${domNodes} 节点`)
  }

  // ===== [F] 块 decoration：500 块 + 滚动 FPS 开/关对比 =====
  if (run('f')) {
    await newTab()
    await waitPrompt('分块会话')
    const t0 = Date.now()
    await evaluate(`(() => {
      const term = ${termExpr}
      let i = 0
      const step = () => {
        for (let k = 0; k < 10 && i < ${BLOCKS}; k++, i++) term.input('Write-Output BLK-' + i + '\\r')
        if (i < ${BLOCKS}) setTimeout(step, 30)
      }
      step()
      return true
    })()`)
    await untilEval(`(() => { const t = (document.querySelector('[data-terminal-blockcount]')?.textContent || ''); const m = /\\/(\\d+) 块/.exec(t); return m ? Number(m[1]) >= ${BLOCKS} : false })()`, '500 块构建完成', 240_000)
    await sleep(1500)
    const buildMs = Date.now() - t0
    const blockInfo = await evaluate(`(() => {
      const t = (document.querySelector('[data-terminal-blockcount]')?.textContent || '')
      const m = /(\\d+)\\/(\\d+) 块/.exec(t)
      return { text: t, total: m ? Number(m[2]) : 0, decos: document.querySelectorAll('[data-block-edge]').length }
    })()`)
    const scrollFps = () => evaluate(`(async () => {
      const term = ${termExpr}
      const t0 = performance.now()
      let frames = 0
      let dir = -1
      while (performance.now() - t0 < 5000) {
        term.scrollLines(dir * 3)
        frames++
        if (frames % 25 === 0) dir = -dir
        await new Promise((r) => requestAnimationFrame(r))
      }
      return { frames, ms: Math.round(performance.now() - t0) }
    })()`)
    const on = await scrollFps()
    // 关块（decoration 全部 dispose）再测
    await evaluate(`(() => { document.querySelector('[data-terminal-blocks]')?.click(); return true })()`)
    await untilEval(`document.querySelectorAll('[data-block-edge]').length === 0`, '块 decoration 全部移除')
    await sleep(300)
    const off = await scrollFps()
    await evaluate(`(() => { document.querySelector('[data-terminal-blocks]')?.click(); return true })()`)
    await sleep(800)
    result.scenarios.decor = { blocks: blockInfo.total, decorationsInDom: blockInfo.decos, buildMs, scrollFpsOn: Math.round(on.frames / (on.ms / 1000)), scrollFpsOff: Math.round(off.frames / (off.ms / 1000)) }
    log(`[F] 500 块：构建 ${buildMs}ms（decoration DOM ${blockInfo.decos}），滚动 FPS 开=${result.scenarios.decor.scrollFpsOn} / 关=${result.scenarios.decor.scrollFpsOff}`)
  }

  // ===== [G] resize：500 块下快速 resize =====
  if (run('g')) {
    const hostExpr = `document.querySelector('[data-terminal-host]')`
    const dimsText = () => evaluate(`document.querySelector('[data-terminal-bar-group="render"]')?.textContent || ''`)
    const dimsBefore = await dimsText()
    const rafBeforeResize = await rafFrames()
    const t0 = Date.now()
    await evaluate(`(() => {
      const host = ${hostExpr}
      window.__resizeH0 = host.style.height
      let n = 0
      const step = () => {
        host.style.height = (n % 2 === 0 ? 480 : 560) + 'px'
        n++
        if (n < 10) setTimeout(step, 70)
        else setTimeout(() => { host.style.height = window.__resizeH0 }, 500)
      }
      step()
      return true
    })()`)
    await sleep(1600)
    const framesDuring = (await rafFrames()) - rafBeforeResize
    // 防抖验证：恢复原高度后尺寸应回到初始 cols×rows（fit 真的在跑且收敛）
    await untilEval(`(() => { const t = (document.querySelector('[data-terminal-bar-group="render"]')?.textContent || ''); return t.length > 0 && t === ${JSON.stringify(dimsBefore)} })()`, '尺寸恢复初始值', 8000)
    result.scenarios.resize = { bursts: 10, wallMs: Date.now() - t0, fpsDuring: Math.round(framesDuring / 1.6), dimsSettled: true, note: '含 500 decoration；帧率取整个窗口的 rAF 计数；结束后尺寸恢复初始值' }
    log(`[G] 500 块下 10 次快速 resize：期间 FPS≈${result.scenarios.resize.fpsDuring}（窗口 ${result.scenarios.resize.wallMs}ms），尺寸已收敛复原`)
  }

  // ===== [H] 会话切换：前 6 个会话轮切 2 轮 =====
  if (run('h')) {
    const switchOnce = async (index) => {
      const t0 = await evaluate(`window.__swT0 = performance.now(); document.querySelectorAll('[role="tab"][data-terminal-session-id]')[${index}]?.click(); true`)
      await untilEval(`document.querySelector('[data-terminal-host]')?.getAttribute('data-terminal-session-id') === document.querySelectorAll('[role="tab"][data-terminal-session-id]')[${index}]?.getAttribute('data-terminal-session-id')`, `切换到会话 ${index}`, 5000)
      return Math.round((await evaluate(`performance.now()`)) - (await evaluate(`window.__swT0`)))
    }
    const samples = []
    for (let round = 0; round < 2; round += 1) for (let i = 0; i < 6; i += 1) samples.push(await switchOnce(i))
    samples.sort((a, b) => a - b)
    result.scenarios.switchLatency = { rounds: 2, tabs: 6, medianMs: samples[Math.floor(samples.length / 2)], minMs: samples[0], maxMs: samples[samples.length - 1], note: '含 CDP 轮询粒度（~2-4ms）' }
    log(`[H] 6 会话切换延迟：中位 ${result.scenarios.switchLatency.medianMs}ms（min ${samples[0]} / max ${samples[samples.length - 1]}）`)
  }

  // ===== [J] 逃逸序列安全 =====
  if (run('j')) {
    // 专用会话：注入不该污染其他场景的缓冲；DCS 负载用未知 final（不用 '$q'/DECRQSS——
    // 那是合法的「请求状态串」，xterm 会按协议回应 1000 条 DCS 到 PTY 形成反馈风暴，属协议行为而非漏洞）
    await newTab()
    await waitPrompt('逃逸会话')
    const payloads = [
      ['OSC 777 弹窗类', '\x1b]777;notify;PopupTitle;PopupBody\x07'],
      ['OSC 52 剪贴板写', '\x1b]52;c;' + Buffer.from('island-bench').toString('base64') + '\x07'],
      ['OSC 0 标题', '\x1b]0;EVIL-TITLE\x07'],
      ['私有模式滥用', '\x1b[?1003h\x1b[?1004h\x1b[?2004h\x1b[?1006h\x1b[?1003l\x1b[?1004l\x1b[?2004l\x1b[?1006l'],
      ['字符集漂移', '\x1b(0\x1b)0\x1b(B\x1b(B'],
      ['CSI 参数洪泛', '\x1b[' + '0;'.repeat(4000) + 'H'],
      ['DCS 洪泛（未知 final）', '\x1bP' + 'q'.repeat(4000) + '\x1b\\'],
      ['OSC8 file 协议', '\x1b]8;;file://C:/Windows/System32/calc.exe\x07LINK\x1b]8;;\x07'],
      ['伪造 633 退出码', '\x1b]633;D;0\x07'],
      ['未终止 OSC', '\x1b]777;no-terminator;open'],
      ['控制字符垃圾', '\x00\x07\x1b#8\x1b[3h\x1b[3l']
    ]
    for (const [name, payload] of payloads) {
      await evaluate(`(() => { ${termExpr}.write(${JSON.stringify(payload)}); return true })()`)
      await sleep(60)
      const errors = await evaluate(`window.__benchErrors.slice()`)
      assert.deepEqual(errors, [], `注入「${name}」后不得出现 renderer 异常`)
    }
    // 功能存活：注入后终端仍可正常输入回显（标记拼接防命令回显骗过探针）
    await evaluate(`window.__escEcho = false; (() => { const term = ${termExpr}; const orig = term.write.bind(term); term.write = (d, cb) => { if (typeof d === 'string' && /ESC-OK/.test(d)) window.__escEcho = true; return orig(d, cb) }; term.input('Write-Output ("ESC" + "-OK")\\r'); return true })()`)
    await untilEval(`window.__escEcho === true`, '注入后回显仍正常', 15_000)
    const bufferLen = await evaluate(`${termExpr}.buffer.active.length`)
    result.scenarios.escape = { payloads: payloads.length, rendererErrors: [], echoOk: true, bufferLen }
    log(`[J] 逃逸序列安全：${payloads.length} 类恶意序列注入，0 异常，注入后输入回显正常`)
  }

  // ===== [K] 内存回归：创建/关闭 20 轮 =====
  if (run('k')) {
    const ptyBaseK = (await mainStats()).ptySessions
    const samples = []
    for (let round = 0; round < LEAK_ROUNDS; round += 1) {
      await newTab()
      await waitPrompt(`泄漏轮 ${round + 1}`, 20_000)
      await termInput('Write-Output ("LEAK" + "-PROBE")')
      await untilEval(`/LEAK-PROBE/.test((document.querySelector('.xterm-rows')?.textContent || ''))`, '探针命令回显', 10_000)
      await evaluate(`(() => { const tabs = document.querySelectorAll('[role="tab"][data-terminal-session-id]'); const active = [...tabs].find((t) => t.getAttribute('aria-selected') === 'true'); active?.querySelector('[aria-label*="关闭标签"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); return true })()`)
      await sleep(250)
      await gc()
      await sleep(150)
      const heap = await rendererHeapMB()
      const rss = Math.round((await mainStats()).rss / 1024 / 1024)
      samples.push({ round: round + 1, heapMB: heap, rssMB: rss })
    }
    const ptyLeft = (await mainStats()).ptySessions
    const at = (n) => samples[n - 1]
    const last5Avg = Math.round(samples.slice(-5).reduce((acc, s) => acc + s.heapMB, 0) / 5 * 10) / 10
    const growthMB = Math.round((last5Avg - at(5).heapMB) * 10) / 10
    result.scenarios.memleak = {
      rounds: LEAK_ROUNDS, heapFirstMB: at(1).heapMB, heapRound5MB: at(5).heapMB, heapLastMB: at(LEAK_ROUNDS).heapMB,
      last5AvgHeapMB: last5Avg, growthMB, rssFirstMB: at(1).rssMB, rssLastMB: at(LEAK_ROUNDS).rssMB,
      ptyBase: ptyBaseK, ptySessionsLeft: ptyLeft,
      ok: growthMB <= 15 && ptyLeft === ptyBaseK
    }
    assert.equal(result.scenarios.memleak.ok, true, `20 轮会话创建/关闭后堆不得持续增长（5 轮→末 5 轮均值 +${growthMB}MB），PTY 应回到基线（${ptyBaseK} → ${ptyLeft}）`)
    log(`[K] 内存回归 20 轮：堆 ${at(1).heapMB}→${at(5).heapMB}→${at(LEAK_ROUNDS).heapMB}MB（末 5 轮均值 - 第 5 轮 = +${growthMB}MB），RSS ${at(1).rssMB}→${at(LEAK_ROUNDS).rssMB}MB，PTY ${ptyBaseK}→${ptyLeft}`)
  }

  // ===== [L] 空闲挂起端到端（1 分钟档）=====
  if (run('l') && !quick) {
    const ptyBefore = (await mainStats()).ptySessions
    await newTab()
    await waitPrompt('挂起会话')
    // 运行中守卫：另一会话跑 90s 无输出命令，期间绝不能被挂起。
    // 注意不要先发「重连回车」再立刻发命令：waitPrompt 会因缓冲里早就有 PS 提示符而瞬间通过，
    // 空回车的 OSC 633;D;0 标记晚 ~20-80ms 才到，resultObserver 会把刚记录的守卫命令误判为已完成
    // 并删掉 runningCommands 保护（实测两次复现）。守卫未挂起时无需重连；若已挂起，ptyInput 的
    // 自动重启语义本身就接得住这条命令。
    await activateTab(1)
    await sleep(500)
    await termInput('Start-Sleep -Seconds 90; Write-Output ("IDLE" + "-GUARD" + "-OK")')
    // 切到挂起会话并等挂起
    await activateTab((await evaluate(`[...document.querySelectorAll('[role="tab"][data-terminal-session-id]')].length - 1`)))
    await evaluate(`(() => { const el = document.querySelector('[data-terminal-host] > div'); el.__termIdle.min = 1; return el.__termIdle.min })()`)
    // R10 诊断：挂起提示判定改为逐段轮询（文本判定曾因「先挂的是非激活会话」而超时；同时记录激活归属与 rows 状态）
    let suspDiag = null
    let suspHit = false
    const t0 = Date.now()
    for (let i = 0; i < 55; i += 1) {
      await sleep(2000)
      const d = await evaluate(`(() => {
        const host = document.querySelector('[data-terminal-host]')
        const hostId = host?.getAttribute('data-terminal-session-id')
        const el = host?.firstElementChild
        const st = el?.__termState
        const rows = (document.querySelector('.xterm-rows')?.textContent || '')
        let inBuf = false
        if (el?.__xterm) { const b = el.__xterm.buffer.active; for (let j = 0; j < b.length; j += 1) { if ((b.getLine(j)?.translateToString(true) || '').includes('会话已挂起')) { inBuf = true; break } } }
        return { susp: st?.suspended.size ?? -1, hostSuspended: hostId ? [...(st?.suspended || [])].some((x) => x === hostId) : false, hostId: String(hostId || '').slice(-6), rowsHas: rows.includes('会话已挂起'), inBuf, rowsLen: rows.length, idleFor: Date.now() - Math.max(...[...(st?.last?.values() || [])], 0) }
      })()`)
      suspDiag = d
      process.stdout.write(`  [L-diag] t+${Math.round((Date.now() - t0) / 1000)}s susp=${d.susp} host=${d.hostId} hostSuspended=${d.hostSuspended} rowsHas=${d.rowsHas} inBuf=${d.inBuf} rowsLen=${d.rowsLen} idleFor=${d.idleFor}\n`)
      if (d.hostSuspended && (d.rowsHas || d.inBuf)) { suspHit = true; break }
  }
    if (!suspHit) throw new Error('等待超时：空闲挂起提示出现（见 [L-diag]）')
    const suspendedAfterMs = Date.now() - t0
    const ptyAfterStats = await mainStats()
    const ptyAfter = ptyAfterStats.ptySessions
    const chipVisible = await evaluate(`Boolean(document.querySelector('[data-terminal-suspend]'))`)
    const tabIds = await evaluate(`[...document.querySelectorAll('[role="tab"][data-terminal-session-id]')].map((t) => t.getAttribute('data-terminal-session-id').slice(-6))`)
    log(`  [L] 挂起后：pty=${ptyAfter} alive=[${(ptyAfterStats.ptyAliveIds || []).map((x) => x.slice(-6)).join(',')}] tabs=[${tabIds.join(',')}]`)
    assert.ok(ptyAfter < ptyBefore, `挂起后 PTY 存活数应下降（${ptyBefore} → ${ptyAfter}）`)
    assert.equal(chipVisible, true, '挂起后状态栏应出现挂起角标')
    // 守卫会话不能被挂起：切回去，等 90s 命令自然完成
    await activateTab(1)
    // 诊断式轮询：每 10s 打印守卫会话状态（echo 是否送达 / GUARD-OK / 是否被误挂 / PTY 数），超时也能定位卡在哪一步
    let guardSeen = false
    for (let i = 0; i < 22; i += 1) {
      await sleep(5000)
      const r = await rowsText()
      const p = await mainStats()
      const guardCmdCount = await evaluate(`(() => { const t = document.querySelectorAll('[role="tab"][data-terminal-session-id]')[1]; return t ? (t.textContent.match(/(\\d+)/g) || []).join(',') : 'gone' })()`)
      log(`  [L-guard] t+${i * 5}s pty=${p.ptySessions} alive=[${(p.ptyAliveIds || []).map((x) => x.slice(-6)).join(',')}] GUARD-OK=${/IDLE-GUARD-OK/.test(r)} suspend=${r.includes('会话已挂起')} guardCmds=${guardCmdCount} tail=${JSON.stringify(r.slice(-70))}`)
      if (/IDLE-GUARD-OK/.test(r)) { guardSeen = true; break }
    }
    assert.equal(guardSeen, true, '运行中守卫命令完成输出未出现（见上方 [L-guard] 逐段状态）')
    const guardRows = await rowsText()
    const guardKept = !guardRows.includes('会话已挂起')
    // 回车重连：切回挂起会话——**切换本身不得重启 PTY**（ptyEnsure 对挂起会话跳过）——回车才按原配置重启
    const idleIdx = await evaluate(`[...document.querySelectorAll('[role="tab"][data-terminal-session-id]')].length - 1`)
    const preSwitch = await mainStats()
    await activateTab(idleIdx)
    await sleep(1500)
    const postSwitch = await mainStats()
    const postSusp = await evaluate(`(() => { const el = document.querySelector('[data-terminal-host] > div'); const st = el?.__termState; return { susp: st?.suspended.size ?? -1, suspIds: [...(st?.suspended || [])].map((x) => String(x).slice(-6)).join(',') } })()`)
    log(`  [L-switch] pre pty=${preSwitch.ptySessions} alive=[${(preSwitch.ptyAliveIds || []).map((x) => x.slice(-6)).join(',')}] → post pty=${postSwitch.ptySessions} alive=[${(postSwitch.ptyAliveIds || []).map((x) => x.slice(-6)).join(',')}] susp=${JSON.stringify(postSusp)}`)
    const ptyOnActivate = postSwitch.ptySessions
    assert.equal(ptyOnActivate, ptyAfter, `切回挂起会话不得静默重启 PTY（${ptyAfter} → ${ptyOnActivate}）`)
    await evaluate(`(() => { document.querySelector('.xterm-helper-textarea')?.focus({ preventScroll: true }); return true })()`)
    await pressEnter()
    await waitPrompt('挂起会话重连', 20_000)
    const ptyReconnected = (await mainStats()).ptySessions
    const reactivated = await evaluate(`!document.querySelector('[data-terminal-suspend]')`)
    await evaluate(`(() => { document.querySelector('[data-terminal-host] > div').__termIdle.min = 30; return true })()`)
    result.scenarios.idleSuspend = { thresholdMin: 1, suspendedAfterMs, noticeShown: true, ptyBefore, ptyAfter, ptyOnActivate, ptyReconnected, chipVisible, reactivateClearedChip: reactivated, runningGuardKept: guardKept }
    assert.equal(guardKept, true, '运行中命令的会话不得被挂起')
    assert.ok(ptyReconnected > ptyAfter, `回车重连后 PTY 应重启（${ptyAfter} → ${ptyReconnected}）`)
    assert.equal(reactivated, true, '重连后挂起角标应消失')
    log(`[L] 空闲挂起（1 分钟档）：挂起提示 ${suspendedAfterMs}ms 后出现，PTY ${ptyBefore}→${ptyAfter}（切回不重启）→回车重连 ${ptyReconnected}，角标=${chipVisible}→${reactivated}，运行中守卫未被误挂=${guardKept}`)
  }

  // ===== 收尾：错误清零 + 结构化输出 =====
  const finalErrors = await evaluate('window.__benchErrors || []')
  assert.deepEqual(finalErrors, [], '全程不得出现 renderer 未处理异常')
  result.meta.finishedAt = new Date().toISOString()
  result.meta.totalMs = Date.now() - new Date(result.meta.startedAt).getTime()
  writeFileSync(outFile, JSON.stringify(result, null, 2))
  log(`\n=== 基线/复测数字（JSON 已写入 ${outFile}）===`)
  for (const [key, value] of Object.entries(result.scenarios)) log(`${key}: ${JSON.stringify(value)}`)
  log(`bench-terminal passed（总时长 ${Math.round(result.meta.totalMs / 1000)}s）`)
  await evaluate(`window.island.quitApp(); true`).catch(() => {})
  await sleep(600)
} finally {
  cdp?.close()
  if (child.pid) spawnSync('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
}
