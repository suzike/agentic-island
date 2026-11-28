// WP-1：A 收起/条关、B 收起/条开（门禁）、C 展开/循环（参考）。同一实例、同一套默认迷你条配置。
// CPU 的 100% = 一个逻辑核；GPU 进程 CPU 才与 v085 的 153% 核同量纲。引擎忙时是另一把尺。
// node scripts/bench-ui-load.mjs --self-test 只测采样器，不启动 Electron；无参数才运行正式门禁。
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, parse, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const renderer = pathToFileURL(join(root, 'out', 'renderer', 'index.html')).href
const windows = 5, windowMs = 2100 // 首次读数间隔；CPU 与引擎各用自己的实测时间作分母。
const minWindowMs = 2000, windowDeadlineMs = 12000, ticksPerMs = 10000
const signal = new AbortController()
const system32 = join(process.env.SystemRoot || 'C:\\Windows', 'System32')

// 采样器在 Job 外。先挂起创建进程，绑定独占 Job 后才运行第一条指令：不会漏掉早生的 GPU 子进程。
// Job 累计 user/kernel 包含已退出的短命子进程；最后一个句柄关闭由内核杀整树（包括父进程先死的情况）。
const jobApi = String.raw`
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public static class BenchJob {
  [StructLayout(LayoutKind.Sequential)] struct Limits { public long perProcess, perJob; public uint flags; public UIntPtr minWs,maxWs; public uint maxProcesses; public UIntPtr affinity; public uint priority,scheduling; }
  [StructLayout(LayoutKind.Sequential)] struct Extended { public Limits limits; public ulong readOps,writeOps,otherOps,readBytes,writeBytes,otherBytes; public UIntPtr procMem,jobMem,peakProc,peakJob; }
  [StructLayout(LayoutKind.Sequential)] struct Startup { public int size; public IntPtr reserved,desktop,title; public uint x,y,w,h,cols,rows,fill,flags; public ushort show,reservedSize; public IntPtr reserved2,stdin,stdout,stderr; }
  [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process,thread; public int pid,tid; }
  [StructLayout(LayoutKind.Sequential)] public struct Accounting { public long user,kernel,periodUser,periodKernel; public uint faults,count,active,terminated; }
  [DllImport("kernel32", SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attrs, IntPtr name);
  [DllImport("kernel32", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int cls,ref Extended limits,int size);
  [DllImport("kernel32", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int cls,out Accounting result,int size,IntPtr length);
  [DllImport("kernel32", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int cls,IntPtr result,int size,IntPtr length);
  [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CreateProcessW(string exe,StringBuilder args,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr env,string cwd,ref Startup si,out ProcessInfo pi);
  [DllImport("kernel32", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
  [DllImport("kernel32", SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32")] static extern bool TerminateProcess(IntPtr process,uint code);
  [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);
  static IntPtr job;
  static void Check(bool ok) { if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error()); }
  public static int Launch(string exe,string args,string cwd) {
    job=CreateJobObject(IntPtr.Zero,IntPtr.Zero); Check(job!=IntPtr.Zero);
    var lim=new Extended(); lim.limits.flags=0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    Check(SetInformationJobObject(job,9,ref lim,Marshal.SizeOf(lim)));
    var si=new Startup(); si.size=Marshal.SizeOf(si); ProcessInfo p;
    Check(CreateProcessW(exe,new StringBuilder(args),IntPtr.Zero,IntPtr.Zero,false,0x08000004,IntPtr.Zero,cwd,ref si,out p)); // NO_WINDOW | SUSPENDED
    try { Check(AssignProcessToJobObject(job,p.process)); Check(ResumeThread(p.thread)!=uint.MaxValue); return p.pid; }
    catch { TerminateProcess(p.process,1); throw; }
    finally { CloseHandle(p.thread); CloseHandle(p.process); }
  }
  public static Accounting Times() { Accounting a; Check(QueryInformationJobObject(job,1,out a,Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero)); return a; }
  public static int[] Pids() {
    int size=8192; IntPtr buf=Marshal.AllocHGlobal(size);
    try { Check(QueryInformationJobObject(job,3,buf,size,IntPtr.Zero)); int n=Marshal.ReadInt32(buf,4); var ids=new int[n];
      for(int i=0;i<n;i++) ids[i]=Marshal.ReadIntPtr(buf,8+i*IntPtr.Size).ToInt32(); return ids; }
    finally { Marshal.FreeHGlobal(buf); }
  }
  public static void Close() { if(job!=IntPtr.Zero) { CloseHandle(job); job=IntPtr.Zero; } }
}`

// 一次 ReadCategory 读同一批原始引擎计数；避免 CIM Formatted 的首读、整数取整和 WMI 提供程序超时。
// Timer100Ns 的 RawValue 为忙时累计（100ns）。绝不把空集合的 Sum/null 转成 0。
const collector = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Set-StrictMode -Version Latest
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
function Reply($obj) { [Console]::WriteLine((ConvertTo-Json -InputObject $obj -Depth 5 -Compress)) }
function Times($p) {
  $p.Refresh()
  if ($p.HasExited) { throw "process $($p.Id) exited" }
  return @{ user=$p.UserProcessorTime.Ticks; kernel=$p.PrivilegedProcessorTime.Ticks }
}
try {
  Add-Type -TypeDefinition @'
${jobApi}
'@
  $rootId = [BenchJob]::Launch($env:WP1_EXE, $env:WP1_ARGS, $env:WP1_CWD)
  $main = [Diagnostics.Process]::GetProcessById($rootId)
  $gpu = $null
  $category = [Diagnostics.PerformanceCounterCategory]::new('GPU Engine')
  $clock = [Diagnostics.Stopwatch]::StartNew()
  $lastMs = -${windowMs}
  Reply @{ pid=$rootId }
  while ($null -ne ($cmd = [Console]::ReadLine())) {
    # 按采样时刻定窗，不能把 ReadCategory/JSON/状态检查的耗时再叠到 2s 上。
    $wait = [int][math]::Ceiling($lastMs + ${windowMs} - $clock.Elapsed.TotalMilliseconds)
    if ($wait -gt 0) { [Threading.Thread]::Sleep($wait) }
    $gpuId = [int]$cmd
    $ids = [BenchJob]::Pids()
    if ($ids -notcontains $rootId -or $ids -notcontains $gpuId) { throw "PID mismatch: main=$rootId GPU=$gpuId job=$ids" }
    if (!$gpu) { $gpu = [Diagnostics.Process]::GetProcessById($gpuId) }
    if ($gpu.Id -ne $gpuId) { throw 'GPU process changed' }
    $mainTime = Times $main
    $gpuTime = Times $gpu
    $job = [BenchJob]::Times()
    $ms = $clock.Elapsed.TotalMilliseconds
    $lastMs = $ms
    $engines = $category.ReadCategory()['Utilization Percentage']
    if ($null -eq $engines -or !$engines.Count) { throw 'GPU Engine/Utilization Percentage missing: check WDDM driver and PerfLib' }
    $rows = @(foreach ($entry in $engines.Values) {
      if ($entry.InstanceName -notmatch '^pid_(\d+)_' -or $ids -notcontains [int]$Matches[1]) { continue }
      $s = $entry.Sample
      if ($s.CounterType -ne [Diagnostics.PerformanceCounterType]::Timer100Ns) { throw "Unexpected GPU counter type: $($s.CounterType)" }
      @{ name=$entry.InstanceName; busy=$s.RawValue; at=[string]$s.TimeStamp100nSec }
    })
    Reply @{ pid=$rootId; gpuPid=$gpuId; pids=$ids; ms=$ms; main=$mainTime; gpu=$gpuTime; tree=@{user=$job.user; kernel=$job.kernel}; engines=$rows }
  }
} catch { [Console]::Error.WriteLine($_.Exception.ToString()); exit 1 }
finally { if ('BenchJob' -as [type]) { [BenchJob]::Close() } }
`

function timed(promise, ms, what) {
  let timer
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error(`${what} 超时（${ms}ms）`)), ms) })]).finally(() => clearTimeout(timer))
}

function startCollector(env, exe, args) {
  const child = spawn(join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(collector, 'utf16le').toString('base64')
  ], { cwd: root, windowsHide: true, env: { ...env, WP1_CWD: root, WP1_EXE: exe, WP1_ARGS: [exe, ...args].map(x => `"${x}"`).join(' ') } })
  let diagnostic = ''
  child.stderr.setEncoding('utf8').on('data', s => { diagnostic = (diagnostic + s).slice(-4000) })
  const closed = new Promise(resolve => child.once('close', (code, sig) => resolve(`${code ?? sig}`)))
  child.on('error', e => { diagnostic += e.message })
  child.stdin.on('error', e => { diagnostic += e.message })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const next = async () => {
    signal.signal.throwIfAborted()
    const row = await timed(lines.next(), 30000, 'Windows 采样器')
    if (row.done) throw Error(`采样器退出 ${await closed}：${diagnostic.trim()}`)
    return JSON.parse(row.value)
  }
  return {
    next, snapshot(pid) { child.stdin.write(`${pid}\n`); return next() },
    async close() {
      // 正常/异常/中断均从 finally 到这里。Job 句柄还兜住 taskkill 无法枚举的孤儿，以及父 Node 被杀后 stdin EOF。
      const live = child.pid && child.exitCode === null && child.signalCode === null
      let killed
      try {
        if (live) killed = spawnSync(join(system32, 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 8000 })
      } finally { child.stdin.end(); await timed(closed, 12000, '结束采样器和独占 Job') }
      if (killed?.error) throw killed.error
      if (live && killed.status !== 0 && child.exitCode !== 0) throw Error(`taskkill 退出 ${killed.status}；${diagnostic.trim()}`)
    }
  }
}

function cpuPercent(a, b, ms) {
  for (const k of ['user', 'kernel']) {
    assert.ok(Number.isSafeInteger(a?.[k]) && a[k] >= 0 && Number.isSafeInteger(b?.[k]) && b[k] >= a[k], `无效或倒退的累计 CPU ${k}`)
  }
  return ((b.user - a.user) + (b.kernel - a.kernel)) / (ms * ticksPerMs) * 100
}

function engineMap(s, main, gpu) {
  assert.ok(s.pid === main && s.gpuPid === gpu && s.pids.includes(main) && s.pids.includes(gpu), '快照 PID 与已验明的实例不匹配')
  const rows = new Map()
  let gpuMatches = 0
  for (const row of s.engines) {
    const pid = Number(/^pid_(\d+)_/i.exec(row.name)?.[1])
    assert.ok(s.pids.includes(pid) && !rows.has(row.name), `非本树或重复引擎 ${row.name}`)
    assert.ok(Number.isSafeInteger(row.busy) && row.busy >= 0 && typeof row.at === 'string' && /^[1-9]\d*$/.test(row.at), `引擎计数/时基缺失 ${row.name}`)
    rows.set(row.name, row)
    if (pid === gpu) gpuMatches++
  }
  assert.ok(gpuMatches, `引擎无 GPU PID ${gpu} 的实例（匹配树中 ${rows.size} 项）；检查 WDDM 驱动、PerfLib 或进程重启，不能按 0% 通过`)
  return rows
}

// start 固定为上一已验收窗的终点。累计时长看 start→end，连续性看 last→end，补读不跳过中间坏样本。
function measure(start, end, main, gpu, last = start) {
  const ms = end.ms - start.ms, stepMs = end.ms - last.ms
  assert.ok([start.ms, end.ms, ms, stepMs].every(Number.isFinite) && stepMs > 0 && ms >= minWindowMs, 'CPU 窗不足 2 秒或缺失/倒退的时间戳')
  const cpu = {}
  for (const key of ['main','gpu','tree']) {
    if (last !== start) cpuPercent(last[key], end[key], stepMs)
    cpu[key] = cpuPercent(start[key], end[key], ms)
  }
  const anchor = engineMap(start, main, gpu), current = engineMap(end, main, gpu)
  const previous = last === start ? anchor : engineMap(last, main, gpu)
  assert.equal(anchor.size, current.size, '窗口内 GPU 引擎实例数变化，无法对齐')
  let engine = 0, minTicks = Infinity, slowest
  for (const [name, sample] of current) {
    const first = anchor.get(name), prev = previous.get(name)
    assert.ok(first && prev && sample.busy >= prev.busy, `引擎实例变化或计数器重置 ${name}`)
    const stamp = BigInt(sample.at), prevStamp = BigInt(prev.at)
    assert.ok(stamp >= prevStamp, `引擎时间戳倒退 ${name}`)
    assert.ok(stamp !== prevStamp || sample.busy === prev.busy, `同一引擎时间戳的忙时发生变化 ${name}`)
    const ticks = Number(stamp - BigInt(first.at))
    assert.ok(Number.isSafeInteger(ticks) && ticks >= 0, `无效的累计引擎时基 ${name}`)
    if (ticks < minTicks) { minTicks = ticks; slowest = name }
    if (ticks >= minWindowMs * ticksPerMs) engine += (sample.busy - first.busy) / ticks * 100
  }
  const engineMs = minTicks / ticksPerMs
  // 即使只有一个引擎尚未覆盖 2s，整窗都无数值，不发布部分合计；其他引擎的错误仍已检查。
  return { row: engineMs >= minWindowMs ? { ...cpu, engine } : null, engineMs, slowest }
}

async function readWindow(start, main, gpu, readNext, budgetMs = windowDeadlineMs) {
  const deadline = performance.now() + budgetMs
  let last = start, reads = 0, detail = '等待完整原始快照'
  for (;;) {
    signal.signal.throwIfAborted()
    const left = deadline - performance.now()
    if (left <= 0) throw Error(`引擎采样超时：${detail}`)
    const next = await timed(Promise.resolve(readNext()), left, `引擎采样（整窗限时 ${budgetMs}ms；${detail}）`)
    const { row, engineMs, slowest } = measure(start, next, main, gpu, last)
    reads++
    if (row) return { next, row, engineMs, reads }
    detail = `${slowest} 只累计 ${engineMs.toFixed(3)}ms / ${minWindowMs}ms（${reads} 次读取）`
    if (next.ms - start.ms >= budgetMs) throw Error(`引擎采样超时：${detail}`)
    last = next // 仍用 start 作分母起点；采样器按正常间隔再读，不空转。
  }
}

const keys = ['main', 'gpu', 'tree', 'engine']
function medians(rows) {
  assert.equal(rows.length, windows, '缺失采样窗')
  return Object.fromEntries(keys.map(k => {
    const values = rows.map(row => row[k])
    assert.ok(values.every(n => Number.isFinite(n) && n >= 0), `缺少有效的 ${k} 读数`)
    return [k, values.sort((a, b) => a - b)[Math.floor(values.length / 2)]]
  }))
}
// 保留原引擎合计 <30% 门槛，另对可与历史同量纲的 GPU 进程单核占用设闸。不拿 tree 替代 main。
const passes = r => keys.every(k => Number.isFinite(r[k]) && r[k] >= 0) && r.main <= 8 && r.gpu < 30 && r.engine < 30
const format = r => keys.map(k => r[k].toFixed(3).padStart(9)).join(' ')

async function privateEnv(base) {
  const home = join(base, 'home'), profile = join(base, 'userData'), temp = join(base, 'tmp')
  const roaming = join(home, 'AppData', 'Roaming'), local = join(home, 'AppData', 'Local')
  await Promise.all([profile, temp, roaming, local].map(p => mkdir(p, { recursive: true })))
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(systemroot|windir|systemdrive|comspec|pathext|processor_architecture|number_of_processors|programfiles(?:\(x86\))?|commonprogramfiles(?:\(x86\))?|programdata|username|userdomain|computername)$/i.test(k)))
  return { ...env, PATH: [system32, join(system32, 'WindowsPowerShell', 'v1.0')].join(';'), HOME: home, USERPROFILE: home,
    HOMEDRIVE: parse(home).root.slice(0, -1), HOMEPATH: home.slice(parse(home).root.length - 1), APPDATA: roaming, LOCALAPPDATA: local,
    TEMP: temp, TMP: temp, CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'), AGENT_AUTOLOOP_HOME: join(home, '.agent-autoloop'),
    AIISLAND_AUDIT_USER_DATA: profile, AIISLAND_ALLOW_AUDIT_INSTANCE: '1', AIISLAND_BRIDGE_FILE: join(profile, 'bridge.json'), AIISLAND_SKIP_HOOKS: '1', AIISLAND_DEMO_SUPER: '1' }
}

async function freePort() {
  const server = createServer()
  try { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return server.address().port }
  finally { if (server.listening) await new Promise(resolve => server.close(resolve)) }
}

async function waitFor(label, fn, timeout = 7000) {
  const end = Date.now() + timeout
  do {
    signal.signal.throwIfAborted()
    const value = await fn()
    if (value) return value
    await sleep(100, undefined, { signal: signal.signal })
  } while (Date.now() < end)
  throw Error(`${label} 超时`)
}

async function connect(port) {
  const url = await waitFor('等待本次启动的 CDP', async () => {
    try { const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1000), redirect: 'error' }); return (await r.json()).webSocketDebuggerUrl }
    catch { return null }
  }, 20000)
  const address = new URL(url)
  assert.ok(address.origin === `ws://127.0.0.1:${port}` && address.pathname.startsWith('/devtools/browser/'), '非本地浏览器端点')
  const ws = new WebSocket(url), pending = new Map()
  let seq = 0
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(String(data)), p = pending.get(m.id)
    if (p) { pending.delete(m.id); if (m.error) p.reject(Error(`${p.method}: ${m.error.message}`)); else p.resolve(m.result) }
  }
  ws.onclose = () => { for (const p of pending.values()) p.reject(Error(`CDP 已断开：${p.method}`)); pending.clear() }
  try { await timed(new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(Error('无法连接 CDP')) }), 5000, 'CDP 握手') }
  catch (e) { ws.close(); throw e }
  return { close: () => ws.close(), async send(method, params = {}, sessionId) {
    signal.signal.throwIfAborted()
    const id = ++seq
    try { return await timed(new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject, method }); ws.send(JSON.stringify({ id, method, params, sessionId }))
    }), 5000, method) } finally { pending.delete(id) }
  } }
}

function ownGpu(processInfo, main) {
  const ids = type => processInfo.filter(p => type.test(p.type)).map(p => p.id)
  assert.deepEqual(ids(/^browser$/i), [main], 'CDP browser PID 不是刚启动的 Electron，不触碰该页面')
  const gpu = ids(/^gpu(?:[ -]process)?$/i)
  assert.ok(gpu.length === 1 && Number.isInteger(gpu[0]) && gpu[0] > 0 && gpu[0] !== main, '缺少唯一的 GPU 进程')
  return gpu[0]
}

// 状态以真实面板几何、开关的下一动作、已选 Tab 和可见的迷你条共同作证；不把“节点存在”当作“已展开”。
const uiExpression = `(() => {
  const tabs = document.querySelector('[role=tablist][aria-label="主功能"]'), panel = tabs?.closest('[data-solid]');
  if (!panel) return null;
  const r = panel.getBoundingClientRect(), css = getComputedStyle(panel), bar = document.querySelector('[data-ambient-bar]');
  const visible = el => {
    if (!el?.checkVisibility({opacityProperty:true,visibilityProperty:true})) return false;
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.left < innerWidth && box.right > 0 && box.top < innerHeight && box.bottom > 0;
  };
  const off = panel.querySelector('[title="开启常驻迷你条"]'), on = panel.querySelector('[title="关闭常驻迷你条"]');
  return { open: !panel.classList.contains('island-paused') && css.opacity === '1' && r.top >= -1 && r.top < innerHeight && r.height > 44,
    closed: panel.classList.contains('island-paused') && css.opacity === '0' && r.bottom <= 1,
    enabled: !!on === !!off ? null : !!on, bar: !!bar, visibleBar: !!visible(bar) && !!bar?.querySelector('.ambient-stage') && bar.getBoundingClientRect().width >= 240,
    hover: !!bar?.matches(':hover,:focus-within'), status: bar?.querySelector('.ambient-status')?.title ?? '',
    tab: tabs.querySelector('[aria-selected=true]')?.dataset.mainTab, content: !!document.querySelector('#main-tab-panel')?.childElementCount,
    loop: !!visible(panel.querySelector('#main-tab-panel .sp-track')), shown: document.visibilityState === 'visible' };
})()`
const matches = (s, phase) => !!s?.shown && !!s.content && (phase === 'C' ? s.open && s.tab === 'loop' && s.loop : s.closed && s.tab === 'agents') &&
  s.enabled === (phase !== 'A') && s.bar === (phase === 'B') && s.visibleBar === s.bar && !s.hover

async function benchmark(env, port, probe, main, cdp) {
  const identify = async () => ownGpu((await cdp.send('SystemInfo.getProcessInfo')).processInfo, main)
  const gpu = await identify() // 必须在 attach/evaluate/click 之前；临时端口被抢占也只会失败。
  const { gpu: hw } = await cdp.send('SystemInfo.getInfo')
  const adapter = hw.auxAttributes?.glRenderer || hw.devices?.[0]?.deviceString
  assert.ok(adapter && !/swiftshader|llvmpipe|basic render driver|\bwarp\b|software rasterizer/i.test(adapter) && /^enabled/.test(hw.featureStatus?.gpu_compositing), `无硬件合成证据：${adapter} / ${hw.featureStatus?.gpu_compositing}`)
  const target = await waitFor('本仓库主 renderer', async () => {
    const { targetInfos } = await cdp.send('Target.getTargets')
    const pages = targetInfos.filter(t => t.type === 'page' && t.url.toLowerCase() === renderer.toLowerCase())
    assert.ok(pages.length <= 1, '主 renderer 不唯一'); return pages[0]
  })
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: true })
  const evaluate = async expression => {
    const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId)
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
    return r.result.value
  }
  const click = selector => evaluate(`(() => { const e=document.querySelector(${JSON.stringify(selector)}); if(!e) throw Error('缺少 UI 控件'); e.click() })()`)
  const move = (x,y) => cdp.send('Input.dispatchMouseEvent', { type:'mouseMoved', x, y }, sessionId)
  await waitFor('主面板水合', () => evaluate('!!window.island && !!document.querySelector("#main-tab-panel")'))
  const bridge = JSON.parse(await readFile(env.AIISLAND_BRIDGE_FILE, 'utf8'))
  assert.ok(Number.isInteger(bridge.port) && bridge.port > 0 && bridge.token, '未写出独占的 bridge discovery')
  const isolated = await evaluate(`(async () => { const s=await window.island.loadState(), hub=await window.island.superSnapshot();
    return s?.calcSheet === ${JSON.stringify(env.AIISLAND_AUDIT_USER_DATA)} && s.settings.clipWatch === false && s.settings.autoConnect === false && s.superAgent?.enabled === false && hub.providers.length === 1 && hub.providers[0].url === 'demo://agent-autoloop' })()`)
  assert.ok(isolated, 'profile 标记、剪贴板、hooks 或演示中台隔离不符')
  console.log(`实例 main=${main} GPU=${gpu} CDP=127.0.0.1:${port} target=${target.targetId}\n硬件合成：${adapter}\n隔离 profile/bridge 已核对；剪贴板关、跳过 hooks、中台为演示 fixture。`)
  console.log('每行： main-CPU   GPU-CPU  tree-CPU  引擎合计%（前三列为单核%；引擎跨 PID/引擎可超过 100%，不与 153% 比较）')
  const values = {}
  async function sample(phase, label) {
    let state
    try { await waitFor(`状态 ${phase}`, async () => matches(state = await evaluate(uiExpression), phase)) }
    catch (e) { throw Error(`${e.message}: ${JSON.stringify(state)}`) }
    const check = async () => { state = await evaluate(uiExpression); assert.ok(matches(state, phase), `采样时 ${phase} 态改变：${JSON.stringify(state)}`) }
    console.log(`${phase} ${label}，开关=${state.enabled}，tab=${state.tab}${state.status ? '，' + state.status : ''}`)
    assert.equal(await identify(), gpu, 'GPU 进程重启')
    const rows = []
    let prev = await probe.snapshot(gpu)
    for (let i = 1; i <= windows; i++) {
      const { next, row, engineMs, reads } = await readWindow(prev, main, gpu, async () => {
        await check()
        const snapshot = await probe.snapshot(gpu); await check()
        return snapshot
      })
      rows.push(row)
      console.log(`${phase}${i} ${format(row)}   CPU ${(next.ms - prev.ms).toFixed(0)}ms，引擎最短 ${engineMs.toFixed(2)}ms，${next.engines.length} 个实例，补读 ${reads - 1} 次`)
      prev = next
    }
    assert.equal(await identify(), gpu, '采样期间 GPU 进程重启')
    values[phase] = medians(rows)
  }
  const bottom = await evaluate('innerHeight-2')
  await move(2,bottom)
  // 演示 ask/指针初始位置可能展开岛，走真实收起操作。A/B 保持相同后台 Tab，只改变条开关。
  await click('[title^="收起（Esc）"]')
  await sample('A', '收起 · 条关')
  // A/B 比较的是常驻成本，不是 Windows 透传 mousemove 的投递。用岛已有的键盘入口展开，再断言真实几何。
  await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: String.fromCharCode(96), ctrlKey: true, bubbles: true })); true")
  await waitFor('快捷键展开', () => evaluate(`(${uiExpression})?.open`))
  await click('[title="开启常驻迷你条"]')
  await waitFor('开关已打开', () => evaluate(`(${uiExpression})?.enabled === true`))
  await move(2,bottom); await click('[title^="收起（Esc）"]')
  await sample('B', '收起 · 条开')
  await click('[data-ambient-bar]')
  // 参考态要持续展开。用实际的「贴住」控件保持，避免 Windows 转发的鼠标离开事件在首帧后又把面板收起。
  await click('[title="贴住 / 取消贴住"]')
  await waitFor('展开且贴住', () => evaluate(`(${uiExpression})?.open && document.querySelector('[title="贴住 / 取消贴住"] svg')?.style.transform === 'rotate(0deg)'`))
  await click('[data-main-tab="loop"]'); await sample('C', '展开 · 循环')
  console.log(`=== ${windows} 窗中位数（完整精度判定） ===`)
  for (const [phase, v] of Object.entries(values)) console.log(`${phase}  ${format(v)}`)
  assert.ok(passes(values.B), `WP-1 超线：B main CPU ≤8%、GPU 进程 CPU <30%、树内引擎合计 <30%；实测 ${JSON.stringify(values.B)}`)
}

async function testMath() {
  const a = { pid:11,gpuPid:12,pids:[11,12],ms:100,main:{user:200,kernel:800},gpu:{user:600,kernel:100},tree:{user:800,kernel:900},
    engines:[{name:'pid_12_luid_0_phys_0_eng_0_engtype_3D',busy:2,at:'134402500000000000'}] }
  const b = structuredClone(a); b.ms += 2000; b.main.user += 1000000; b.main.kernel += 600000
  b.gpu.user += 30600000; b.tree.kernel += 32200000; b.engines[0].at='134402500020000000'; b.engines[0].busy+=1200000
  // 实际失败模式：墙钟过 2 秒，两条同 PID 引擎中只有一条过线，必须沿原起点再读。
  const cached = structuredClone(b); cached.ms = a.ms + 2100
  const start = structuredClone(a); start.engines.push({ ...a.engines[0], name:'pid_12_luid_0_phys_0_eng_7_engtype_' })
  cached.engines.push({ ...start.engines[1], at:'134402500019500000', busy:600002 })
  const end = structuredClone(cached); end.ms = a.ms + 4000
  end.engines[0].at = '134402500040000000'; end.engines[0].busy = 2400002
  end.engines[1].at = '134402500030000000'; end.engines[1].busy = 1500002
  const samples = [cached, end]
  const result = await readWindow(start, 11, 12, () => { assert.ok(samples.length); return samples.shift() })
  assert.equal(result.next, end); assert.equal(result.reads, 2); assert.equal(result.engineMs, 3000)
  assert.deepEqual(result.row, { main:4, gpu:76.5, tree:80.5, engine:11 })
  for (const [bad, expected] of [
    [{gpuPid:13}, /PID/], [{engines:[end.engines[0]]}, /实例数/],
    [{engines:[end.engines[0], {...end.engines[1], at:'134402500010000000'}]}, /时间戳倒退/],
    [{engines:[end.engines[0], {...end.engines[1], busy:1000}]}, /计数器重置/]
  ]) {
    const sequence = [cached, {...end,...bad}, end]
    await assert.rejects(readWindow(start, 11, 12, () => sequence.shift()), expected)
    assert.equal(sequence.length, 1, '坏的中间样本必须立即失败')
  }
  let ms = start.ms
  await assert.rejects(readWindow(start, 11, 12, () => ({...start, ms: ms += 2100}), 5000), /引擎采样超时.*只累计 0\.000ms/)
  assert.deepEqual(measure(a,b,11,12).row, { main:8, gpu:153, tree:161, engine:6 })
  assert.ok(!passes(measure(a,b,11,12).row), '引擎 6% 不能替 GPU 进程 153% 通过')
  const idle = {...b,main:a.main,gpu:a.gpu,tree:a.tree,engines:[{...b.engines[0],busy:2}]}
  assert.deepEqual(measure(a,idle,11,12).row, {main:0,gpu:0,tree:0,engine:0})
  const edge = {main:8,gpu:29.999,tree:180,engine:29.999}; assert.ok(passes(edge))
  for (const invalid of [{main:8.0001},{gpu:30},{engine:30},{main:null},{engine:NaN}]) assert.ok(!passes({...edge,...invalid}))
  for (const invalid of [{ms:1000},{engines:[]},{engines:[{...b.engines[0],name:'pid_11_eng_0'}]}, {pids:[11]},
    {gpu:{user:null,kernel:100}}, {tree:{user:1,kernel:0}}, {engines:[{...b.engines[0],at:a.engines[0].at}]}]) assert.throws(() => measure(a,{...b,...invalid},11,12))
  assert.throws(() => medians([])); assert.equal(medians([9,8,1,7,16].map(main => ({...edge,main}))).main,8)
  assert.throws(() => ownGpu([{type:'browser',id:99},{type:'GPU',id:12}],11))
  const off = { shown:true, content:true, open:false, closed:true, tab:'agents', enabled:false, bar:false, visibleBar:false, hover:false }
  const on = { ...off, enabled:true, bar:true, visibleBar:true }
  const loop = { ...off, closed:false, open:true, enabled:true, tab:'loop', loop:true }
  assert.ok(matches(off,'A') && matches(on,'B') && matches(loop,'C'))
  assert.ok(!matches({...off,enabled:null},'A') && !matches({...on,visibleBar:false},'B') && !matches({...on,hover:true},'B') && !matches({...loop,open:false},'C') && !matches({...loop,loop:false},'C'))
  console.log('采样算术、PID/缺测、时基、窗数、A/B/C 状态与门槛边界通过。')
}

async function run(selfTest) {
  if (selfTest) await testMath()
  assert.equal(process.platform, 'win32', '需要 Windows / WDDM 计数器')
  if (!selfTest) await Promise.all([electron, join(root,'out/main/index.js'), join(root,'out/preload/index.js'), join(root,'out/renderer/index.html')].map(p => access(p)))
  const base = await mkdtemp(join(tmpdir(), 'aiisland-wp1-'))
  let probe, cdp
  try {
    const env = await privateEnv(base), profile = env.AIISLAND_AUDIT_USER_DATA
    // 冷启动先读 config 再起 clipboard-watch；不能启动后才点开关。刻意不写 autostart（会改系统登录项）。
    await writeFile(join(profile,'config.json'), JSON.stringify({ calcSheet:profile, settings:{ autoConnect:false, clipWatch:false, ambientBar:false, sound:false }, superAgent:{ enabled:false, url:'', ownerKey:'' } }), {flag:'wx'})
    const port = selfTest ? 0 : await freePort()
    probe = selfTest ? startCollector(env, process.execPath, ['-e','const end=Date.now()+20000;while(Date.now()<end){}']) :
      startCollector(env, electron, [root, `--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1', `--user-data-dir=${profile}`])
    const {pid} = await probe.next(); assert.ok(Number.isInteger(pid) && pid > 0)
    if (selfTest) {
      // 独立 CPU 工作进程，不启动 GUI；不把它冒称 GPU。实测系统累计时间 + Job 归属，GPU 同量纲/缺测用上面的 fixture 校准。
      const a = await probe.snapshot(pid), b = await probe.snapshot(pid), ms = b.ms - a.ms
      assert.ok(ms >= 2000 && a.pids.includes(pid) && b.pids.includes(pid))
      const main = cpuPercent(a.main,b.main,ms), tree = cpuPercent(a.tree,b.tree,ms)
      assert.ok(main > 0 && Math.abs(main-tree) < 4, `单进程实测 CPU/Job 不一致：${main}/${tree}`)
      console.log(`独立 Windows 采样通过：PID ${pid}，${ms.toFixed(0)}ms，main ${main.toFixed(2)}% / Job ${tree.toFixed(2)}% 单核；不代表 WP-1 实测。`)
    } else { cdp = await connect(port); await benchmark(env, port, probe, pid, cdp) }
  } finally {
    try { cdp?.close() } finally {
      try { await probe?.close() } finally { await rm(base, {recursive:true, force:true, maxRetries:16, retryDelay:150}) }
    }
  }
  signal.signal.throwIfAborted()
  if (!selfTest) console.log('PASS WP-1：B 态主进程、GPU 进程与引擎门槛均通过。')
}

for (const name of ['SIGINT','SIGTERM','SIGBREAK']) process.once(name, () => signal.abort(Error(`收到 ${name}`)))
try {
  const args = process.argv.slice(2)
  assert.ok(!args.length || (args.length === 1 && args[0] === '--self-test'), '参数仅支持 --self-test')
  await run(args.length > 0)
} catch (e) { console.error('[WP-1 FAIL]', e.message); process.exitCode = 1 }
