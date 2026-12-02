// 冷启动审计（npm run audit:startup）：
// 隔离实例（AIISLAND_ALLOW_AUDIT_INSTANCE + AIISLAND_AUDIT_USER_DATA + AIISLAND_SKIP_HOOKS）
// spawn 构建产物，解析主进程 [startup] 计时标记，量三个时刻：
//   ① 主进程 ready → did-finish-load（渲染层首屏）
//   ② 主进程 ready → 窗口 show
//   ③ 进程 spawn → 窗口 show（含 Electron 启动本身的端到端冷启动）
// 并断言：spawn→show 低于阈值、bridge 最终起来（事件端口可连）、hooks 延迟路径执行过。
//
// 背景：whenReady 曾把 bridge.start → 录屏两存储磁盘扫描 → hooks 安装全部 await 完才建窗，
// 开机冷启动后岛要等后台全部加载完才能操作。本审计守住"窗口先可用"的重排不被回退。
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const electron = process.env.ELECTRON_BIN || join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const entry = join(root, 'out', 'main', 'index.js')
if (!existsSync(entry)) {
  console.error('未找到构建产物 out/main/index.js——先跑 npm run build 再审计。')
  process.exit(1)
}

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms))

// spawn→show 的硬失败线：8000ms。依据：本机（win32，开发机）实测重排后 1516ms（2026-11-28，
// 审计实际输出），8s ≈ 5 倍余量，覆盖冷盘 + 杀软实时扫描的机器；超过 8s 说明启动序列
// 又被同步重活（磁盘扫描/hooks 安装/桥等待）堵住，即用户报的"冷启动后岛要等全部加载完才能操作"复发。
const SPAWN_TO_SHOW_LIMIT_MS = 8000

const profile = await mkdtemp(join(tmpdir(), 'aiisland-startup-audit-'))
const t0 = Date.now() // 同机墙钟，与子进程日志里的 epoch 可比
const child = spawn(electron, [root], {
  cwd: root,
  env: { ...process.env, AIISLAND_SKIP_HOOKS: '1', AIISLAND_ALLOW_AUDIT_INSTANCE: '1', AIISLAND_AUDIT_USER_DATA: profile },
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true
})

let output = ''
child.stdout.on('data', (chunk) => { output += String(chunk) })
child.stderr.on('data', (chunk) => { output += String(chunk) })

try {
  // 等全部标记到齐（45s 上限：机器慢时启动本身可能数秒，超时即失败并打印已收集输出）
  const marks = new Map()
  const deadline = Date.now() + 45_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`岛进程提前退出（code=${child.exitCode}）\n${output}`)
    for (const match of output.matchAll(/\[startup\] ([\w-]+) t=\+(\d+)ms epoch=(\d+)/g)) {
      if (!marks.has(match[1])) marks.set(match[1], { t: Number(match[2]), epoch: Number(match[3]) })
    }
    if (marks.has('did-finish-load') && marks.has('window-show') && marks.has('bridge-ready') && /hooks-deferred-(?:fire|skip)/.test(output)) break
    await sleep(100)
  }
  assert.ok(marks.has('main-ready'), `缺少 main-ready 标记\n${output}`)
  assert.ok(marks.has('window-show'), `缺少 window-show 标记（主进程起来了但窗口未显示）\n${output}`)
  assert.ok(marks.has('did-finish-load'), `缺少 did-finish-load 标记（渲染层没加载完）\n${output}`)
  assert.ok(marks.has('bridge-ready'), `缺少 bridge-ready 标记（本地桥未起来）\n${output}`)
  assert.match(output, /hooks-deferred-(?:fire|skip)/, `缺少 hooks 延迟路径标记（scheduleDeferredHooks 没执行）\n${output}`)

  const readyToShow = marks.get('window-show').t - marks.get('main-ready').t
  const readyToLoad = marks.get('did-finish-load').t - marks.get('main-ready').t
  const spawnToShow = marks.get('window-show').epoch - t0

  assert.ok(spawnToShow < SPAWN_TO_SHOW_LIMIT_MS, `spawn→窗口 show 耗时 ${spawnToShow}ms ≥ 阈值 ${SPAWN_TO_SHOW_LIMIT_MS}ms——冷启动序列疑似被同步重活堵住\n${output}`)
  assert.ok(!/\[renderer\] crashed/.test(output), `渲染进程崩溃：\n${output}`)

  // bridge 断言：事件端口可连（隔离实例的发现文件落在隔离 userData 里；带错 token 应得 403，
  // 证明 HTTP 服务真实应答且不产生任何副作用）
  let bridge = null
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      bridge = JSON.parse(await readFile(join(profile, 'bridge.json'), 'utf8'))
      if (bridge.port && bridge.token) break
    } catch { /* bridge.json 尚未写好 */ }
    await sleep(250)
  }
  assert.ok(bridge?.port && bridge?.token, `隔离实例未产出 bridge.json（桥未启动）\n${output}`)
  const probe = await fetch(`http://127.0.0.1:${bridge.port}/event`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: 'wrong-token-on-purpose', kind: 'activity' })
  })
  assert.equal(probe.status, 403, `桥端口 ${bridge.port} 应拒绝错误 token（403），实际 ${probe.status}`)

  console.log(`startup audit ok`)
  console.log(`  main ready → did-finish-load : ${readyToLoad} ms`)
  console.log(`  main ready → window show     : ${readyToShow} ms`)
  console.log(`  spawn → window show          : ${spawnToShow} ms (limit ${SPAWN_TO_SHOW_LIMIT_MS})`)
  console.log(`  bridge port ${bridge.port} reachable (403 on bad token)`)
} finally {
  // 必须杀整棵进程树：残留的 Electron 子进程会让后续审计/NSIS 静默出问题（AGENTS.md 工作约定）
  if (child.pid) spawnSync('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  await rm(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 }).catch(() => {})
}
