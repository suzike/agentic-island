// 可选本机集成（非 npm test）：node --experimental-strip-types scripts/audit-super-matlab.mjs
// 0=真实链路通过，1=失败，77=前置条件不足/跳过。只用 R2023b batch，无 worker、Agent、Electron、真实配置。
import { fork, spawn, execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, readFileSync, writeFileSync, realpathSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const FILE = fileURLToPath(import.meta.url), APP = join(homedir(), '.agent-autoloop', 'app')
const MATLAB = String.raw`C:\Program Files\MATLAB\R2023b\bin\matlab.exe`
const SOURCE = 'matlab-audit', TYPE = 'sim.fail', SUBJECT = 'bench/thermal:1', RULE = 'M2-thermal-review', AGENT = 'audit-agent'
const HOST = '127.0.0.1', PREFIX = 'island-m2-matlab-'
// 安装为无 .git 的分发副本，package.json 也无版本号。固定本机 v1.8.4 基线的实际导入闭包，
// 不调用 git/安装器，不以伪造的版本变量冒充 tag；变更需重新审查，不能自动放行新指纹。
const PIN = 'ceb4b4076b5bc77a513dc113ff0dc690cb6a41d4ab35a142a25d54440c630cf5'
const MODULES = 'cli/explain.ts host/command.ts host/files.ts host/home.ts host/http.ts host/plugins.ts host/runtime.ts host/server.ts host/state.ts kernel/card-page.ts kernel/credentials.ts kernel/cron.ts kernel/decide.ts kernel/due.ts kernel/errors.ts kernel/evolve.ts kernel/http.ts kernel/query.ts kernel/rules.ts kernel/store.ts protocol/job.ts protocol/rules.ts protocol/validate.ts'.split(' ')
class Finding extends Error {
  constructor(message, skip = false) { super(message); this.skip = skip }
}
const check = (ok, message) => { if (!ok) throw new Finding(message) }
const skip = (message) => { throw new Finding(message, true) }
const load = (app, name) => import(pathToFileURL(join(app, name)).href)
function checkSource(app) {
  if (!isAbsolute(app) || /^[\\/]{2}/.test(app) || !existsSync(join(app, 'host/http.ts'))) skip('未找到本机安装的上游源码')
  const h = createHash('sha256')
  for (const file of MODULES) {
    const p = join(app, file)
    if (!existsSync(p) || relative(realpathSync(app), realpathSync(p)) !== file.split('/').join(sep)) skip('上游模块缺失或不是所选安装目录中的文件')
    h.update(file + '\0' + readFileSync(p, 'utf8').replaceAll('\r\n', '\n') + '\0')
  }
  if (h.digest('hex') !== PIN) skip('上游源码与已审查版本指纹不符，未启动 Hub')
}
const watchExit = (p) => new Promise((done) => {
  p.once('error', () => done(-1)); p.once('exit', (code) => done(code ?? -1))
})
async function killTree(p) {
  if (!p?.pid || p.exitCode !== null || p.signalCode !== null) return
  try { await promisify(execFile)(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(p.pid), '/T', '/F'], { timeout: 8000, windowsHide: true }) }
  catch { if (p.exitCode === null && p.signalCode === null) throw new Finding('未能确认本次子进程树清理成功') }
}
const environment = () => Object.fromEntries(['SystemRoot', 'windir', 'SystemDrive', 'ComSpec', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'ProgramData', 'USERNAME', 'USERDOMAIN', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]))

// 子进程只导入 host/http.serve 和只读 previewEvent，不导入 up/CLI/worker，不需要 config.json。
async function hubChild() {
  check(process.send && process.argv.length === 5, 'Hub harness 只能由审计父进程启动')
  const app = process.argv[3], root = realpathSync(process.argv[4]), home = join(root, 'hub'), rulesFile = join(home, 'rules.json')
  check(basename(root).startsWith(PREFIX) && realpathSync(home) === home && realpathSync(process.cwd()) === root &&
    process.env.AGENT_AUTOLOOP_HOME === home && process.env.AGENT_AUTOLOOP_RULES === rulesFile && readdirSync(home).length === 0, '临时 Hub 的路径或初始状态不安全')
  checkSource(app)
  const { HOME, RULES_FILE } = await load(app, 'host/home.ts')
  check(HOME === home && RULES_FILE === rulesFile, '上游未使用临时 home/rules')
  const draft = { timezone: 'UTC', sources: { [SOURCE]: { name: 'MATLAB fixture' } }, agents: { [AGENT]: { name: 'Queue only', use: 'audit-inert', worker: 'not-started', access: 'read' } }, channels: {},
    rules: [ { name: RULE, when: { source: SOURCE, types: ['sim.*'] }, to: AGENT, cwd: root, parallel: 2, prompt: 'Queue only' },
      { name: 'No-match', when: { source: SOURCE, types: ['test.*'] }, to: AGENT, cwd: root, prompt: 'Queue only' } ] }
  const text = JSON.stringify(draft)
  writeFileSync(rulesFile, text, { flag: 'wx' })
  const { previewEvent } = await load(app, 'cli/explain.ts')
  const preview = previewEvent(text, SOURCE, { id: 'preview-only', type: TYPE, subject: SUBJECT })
  const hub = await load(app, 'host/runtime.ts'), { serve } = await load(app, 'host/http.ts')
  const database = hub.db.prepare('PRAGMA database_list').all().find((r) => r.name === 'main')
  check(database && realpathSync(database.file) === realpathSync(join(home, 'hub.db')), 'SQLite 不在临时 home')
  const owner = hub.addKey('owner', 'fixture'), key = hub.addKey('source', SOURCE)
  const server = serve(0, HOST) // OS 在真正的监听套接字上分配端口，不探测空闲端口再释放重绑。
  try {
    await once(server, 'listening'); const addr = server.address()
    check(addr?.address === HOST && addr.port > 0 && addr.port !== 3350, '拒绝非隔离的监听地址')
    // 私有 IPC 传内存密钥，绝不经过 argv/文件/stdout。父级退出即回收。
    const closing = once(process, 'disconnect')
    process.send({ kind: 'ready', port: addr.port, owner, key, draft, preview })
    await closing
  } finally {
    server.closeAllConnections(); await new Promise((done) => server.close(done)); hub.db.close()
  }
}

async function audit() {
  if (process.platform !== 'win32' || Number(process.versions.node.split('.')[0]) < 24) skip('需要 Windows 和 Node >=24（内置 SQLite、TypeScript）')
  if (!existsSync(MATLAB)) skip('未找到固定路径的 MATLAB R2023b；不回退 PATH')
  checkSource(APP)
  const { sourceSnippet, simulateRoute } = await import('../src/shared/super-source.ts')
  const { AutoloopProvider } = await import('../src/main/autoloop-provider.ts')
  const { SuperAgentStore } = await import('../src/main/super-agent.ts')
  const root = realpathSync(mkdtempSync(join(tmpdir(), PREFIX))), home = join(root, 'hub'), work = join(root, 'matlab')
  const controller = new AbortController(), { signal } = controller
  const cancel = () => controller.abort(new Finding('审计收到终止信号'))
  // MATLAB R2023b 冷启动 + 许可证检出在低配/首次运行可达 90s+；给足 240s，避免把环境慢误判成链路失败。
  const timer = setTimeout(() => controller.abort(new Finding(`${phase}超时，未取得全部证据`)), 240_000)
  const guarded = (p) => new Promise((done, fail) => {
    const stop = () => fail(signal.reason)
    if (signal.aborted) return stop()
    signal.addEventListener('abort', stop, { once: true })
    Promise.resolve(p).then(done, fail).finally(() => signal.removeEventListener('abort', stop))
  })
  process.once('SIGINT', cancel); process.once('SIGTERM', cancel)
  let hub, matlab, hubExit, matlabExit, provider, closing = false, phase = '创建隔离目录'
  const prefs = join(root, 'prefs'), temp = join(root, 'temp'), profile = join(root, 'profile')
  try {
    for (const dir of [home, work, prefs, temp, profile, join(profile, 'AppData', 'Roaming'), join(profile, 'AppData', 'Local')]) mkdirSync(dir, { recursive: true })
    const env = { ...environment(), TEMP: temp, TMP: temp, USERPROFILE: profile, HOME: profile, APPDATA: join(profile, 'AppData', 'Roaming'), LOCALAPPDATA: join(profile, 'AppData', 'Local'),
      Path: join(process.env.SystemRoot || 'C:\\Windows', 'System32'), NO_PROXY: HOST, no_proxy: HOST }
    phase = '启动临时 Hub'
    hub = fork(FILE, ['--fixture-hub', APP, root], { cwd: root, windowsHide: true, execArgv: ['--experimental-strip-types', '--disable-warning=ExperimentalWarning'],
      env: { ...env, AGENT_AUTOLOOP_HOME: home, AGENT_AUTOLOOP_RULES: join(home, 'rules.json') }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
    hubExit = watchExit(hub); void hubExit.then(() => { if (!closing) controller.abort(new Finding('临时 Hub 未就绪或意外退出')) })
    const [m] = await guarded(once(hub, 'message'))
    check(m.kind === 'ready' && Number.isInteger(m.port) && m.port > 0 && m.port <= 65535 && m.port !== 3350 && /^[\w-]{43}$/.test(m.key) && /^[\w-]{43}$/.test(m.owner) && m.key !== m.owner, 'Hub 未返回合法的临时身份/端口')
    const base = `http://${HOST}:${m.port}`
    phase = '比对预演与只读初态'
    const simulated = simulateRoute(m.draft, SOURCE, TYPE, new Set())
    check(!simulated.unknownSource && simulated.routed.length === 1 && simulated.matched.length === 1 && !simulated.paused.length && simulated.routed[0].rule === RULE, '岛端预演不符')
    const predicted = simulated.routed.map((r) => `  ${r.rule} → ${r.to} · ${r.cwd}`)
    check(JSON.stringify(m.preview) === JSON.stringify([`事件：${SOURCE} ${TYPE} ${SUBJECT}`, '会派给：', ...predicted]), '上游 previewEvent 与岛端路由不一致')
    const localFetch = (url, opt = {}) => {
      const u = new URL(url)
      check(u.origin === base && (u.pathname === '/v1/state' || u.pathname === '/v1/stream') && !u.username && !u.password && (!opt.method || opt.method === 'GET'), '观察器拒绝访问非夹具只读端点')
      return fetch(u, { ...opt, redirect: 'error', signal: opt.signal ? AbortSignal.any([opt.signal, signal]) : signal })
    }
    // homeDir 是刻意不存在的隔离路径：不启用 fs.watch，120s 轮询晚于审计截止时间。发送后只能靠 SSE 拉新状态。
    provider = new AutoloopProvider({ homeDir: join(root, 'observer-no-watch'), fetchImpl: localFetch, spawnImpl: async () => { throw new Finding('禁止 CLI 后备') } })
    const store = new SuperAgentStore(); store.register(provider)
    const waitSnapshot = (predicate) => guarded(new Promise((done) => {
      const scan = () => { const s = store.snapshot(); if (predicate(s)) { store.off('change', scan); done(s) } }
      store.on('change', scan); scan()
    }))
    provider.configure({ enabled: true, url: base, ownerKey: m.owner, pollMs: 120 })
    const initial = await waitSnapshot((s) => s.providers[0]?.live && s.providers[0]?.connected)
    check(!initial.work.length && !initial.history.length && initial.pipeline.queued === 0, '预演之后不应已有轮次')
    console.log(`临时 Hub ${base}；SQLite=临时 home；previewEvent = simulateRoute → ${RULE}；初态 queued=0`)
    phase = '执行 MATLAB R2023b batch'
    const snippet = sourceSnippet('matlab', base, TYPE, SUBJECT)
    check(snippet.includes("getenv('AUTOLOOP_KEY')") && !snippet.includes(m.key) && snippet.includes(`webwrite('${base}/v1/events', body, opt);`), '片段未使用隔离端点与环境变量模式')
    const startup = join(work, 'startup.m'), batch = join(work, 'm2_event.m')
    writeFileSync(startup, '% Audit startup: intentionally empty.\n', { flag: 'wx' })
    // 原片段逐字执行，不另写 webwrite 或重发。R2023b 将这个未赋值的函数结果留在 ans。
    writeFileSync(batch, ["assert(strcmp(version('-release'),'2023b'));", "assert(strcmpi(which('startup'),fullfile(pwd,'startup.m')));",
      "assert(strcmpi(prefdir,getenv('MATLAB_PREFDIR'))); clear ans;", snippet, 'receipt = ans;',
      "fid=fopen('receipt.json','w','n','UTF-8'); assert(fid~=-1); fwrite(fid,unicode2native(jsonencode(receipt),'UTF-8'),'uint8'); fclose(fid);"
    ].join('\n'), { flag: 'wx' })
    matlab = spawn(MATLAB, ['-wait', '-noFigureWindows', '-sd', work, '-batch', 'm2_event'], { cwd: work, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...env, MATLABPATH: work, MATLAB_PREFDIR: prefs, AUTOLOOP_KEY: m.key, MW_DIAGNOSTIC_LOG_SPEC: '' } })
    let diagnostic = ''
    const collect = (b) => { diagnostic = (diagnostic + b.toString()).slice(-12_000) } // never log subprocess output (including stack/source lines)
    matlab.stdout.on('data', collect); matlab.stderr.on('data', collect); matlabExit = watchExit(matlab)
    const exit = await guarded(matlabExit)
    if (exit !== 0 && /license manager error|license checkout failed|licensing error|许可证|license could not/i.test(diagnostic)) skip('R2023b 批处理许可证不可用；未使用其他版本或交互登录')
    check(exit === 0, `R2023b batch 未成功（退出码 ${exit}；不输出原始日志）`)
    phase = '核对回执、SSE 与真实排队轮次'
    const receipt = JSON.parse(readFileSync(join(work, 'receipt.json'), 'utf8'))
    check(Number.isSafeInteger(receipt.event) && receipt.event > 0 && receipt.duplicate === false && Array.isArray(receipt.paused) && !receipt.paused.length && JSON.stringify(receipt.routed) === JSON.stringify(simulated.routed.map((r) => r.rule)), 'MATLAB 取得的真实回执与预演不符')
    const matches = (f) => f.type === 'ingest' && f.source === SOURCE && f.rule === RULE && f.lane === SUBJECT
    const s = await waitSnapshot((s) => s.facts.some(matches) && s.pipeline.queued === 1 && s.work.length === 1)
    const run = s.work[0], fact = s.facts.find(matches)
    check(run.provider === 'autoloop' && run.rule === RULE && run.state === 'queued' && run.attempts === 0 && !s.history.length && s.pipeline.running === 0, '真实轮次并非唯一、未领取的夹具任务')
    // v1.8.4 stateOf 不投影 runs[].lane；不可要求快照编造它。SSE 的 lane 已断言，再独立核对真实轮次关联的事件与领取时间。
    const verify = await guarded(localFetch(`${base}/v1/state`, { headers: { Authorization: `Bearer ${m.owner}` } }))
    check(verify.ok, '无法读取最后的上游轮次')
    const row = (await guarded(verify.json())).runs?.find((r) => r.id === run.runId)
    check(row?.state === 'queued' && row.rule === RULE && row.agent === AGENT && row.claimedAt === null && row.finishedAt === null && row.events?.length === 1 &&
      row.events[0].source === SOURCE && row.events[0].type === TYPE && row.events[0].subject === SUBJECT, '上游轮次没有关联唯一的 MATLAB 事件或已被领取')
    return `PASS R2023b webwrite → HTTP event #${receipt.event} (${receipt.routed.join(', ')}) → SSE seq=${fact.seq} ${fact.type}/${fact.source}/${fact.rule} → run #${run.runId} ${run.state}，running=0；已核对真实归一化快照，非 UI 动画目检。`
  } catch (e) { throw e instanceof Finding ? e : new Finding(`${phase}失败（不回显响应体、脚本或凭据）`) }
  finally {
    closing = true; clearTimeout(timer); controller.abort(); provider?.stop()
    try { await killTree(matlab) } finally {
      try {
        if (hub?.connected) hub.disconnect()
        if (hubExit) {
          let deadline
          try { await Promise.race([hubExit, new Promise((done) => { deadline = setTimeout(done, 3000) })]) }
          finally { clearTimeout(deadline) }
          await killTree(hub)
        }
      } finally {
        process.off('SIGINT', cancel); process.off('SIGTERM', cancel)
        rmSync(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 })
      }
    }
  }
}
try {
  if (process.argv[2] === '--fixture-hub') await hubChild()
  else { check(process.argv.length === 2, '不接受自定义 URL、端口或密钥'); console.log(await audit()) }
} catch (e) {
  console.error(`${e instanceof Finding && e.skip ? 'SKIP' : 'FAIL'} ${e instanceof Finding ? e.message : '审计未正常完成（不输出原始异常）'}`)
  process.exitCode = e instanceof Finding && e.skip ? 77 : 1
}
