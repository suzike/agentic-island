// WP-16 + WP-11.6 隔离 UI 门禁。默认依次审计宽屏 fresh 和独立窄屏首建；--both 另含 demo/Profile。不要在脚本内 build。
// node scripts/audit-super-chain.mjs [--fresh | --demo | --both | --narrow | --narrow-screenshot | --self-test]
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const root = resolve(import.meta.dirname, '..'), electron = join(root, 'node_modules/electron/dist/electron.exe')
const main = join(root, 'out/main/index.js'), page = join(root, 'out/renderer/index.html')
const composer = '[data-chain-composer]', studio = '[data-config-studio]'
const json = JSON.stringify, name = '归档检查（向导夹具）', source = 'fixture-inbox', agent = 'fixture-reader', type = 'report.ready'
const argv = ['fixture-only-not-an-executable', '参数 带空格', '{prompt}'], verify = ['fixture-only-verification-never-run']
const blank = { sources: {}, agents: {}, channels: {}, rules: [] }
const ownerCanary = 'AUDIT_OWNER_NOT_A_CREDENTIAL', journalCanary = 'AUDIT_LOCAL_DECISION_NOT_PORTABLE'
const baselineTrust = { '早报': 'auto' }, budget = { enabled: false, dailyTokens: 456789 }, baselineSettings = { '早报': { expectedMinutes: 15, watchFiles: ['report.txt'] } }
const chainAction = id => `${composer} [data-chain-action="${id}"] button`, chainStart = id => `${studio} [data-chain-start="${id}"] button`
const chainReview = '[data-chain-review]', reviewRows = `${chainReview} [data-chain-review-list] li`, reviewJson = `${chainReview} details[data-chain-review-json]`
const mbdName = '模型回归', externalName = '夹具托管回归', model = 'fixture-model-mbd', effort = 'high'
const exportedName = 'Agentic-Island-Profile.json', profileInput = `${studio} textarea[aria-label="规则或 Profile JSON"]`
const args = process.argv.slice(2)
if (args.length > 1 || (args.length && !['--fresh', '--demo', '--both', '--narrow', '--narrow-screenshot', '--self-test', '--help'].includes(args[0]))) throw Error('只接受 --fresh / --demo / --both / --narrow / --narrow-screenshot / --self-test；路径和端口不得从外部指定')
const seconds = start => `${((performance.now() - start) / 1000).toFixed(2)}s`

// 全部路径均由新的 mkdtemp 根衍生。不继承真实 Autoloop/Claude/Codex/审计配置、开发 URL 或 Node 注入参数。
async function fixture(mode) {
  const dir = await mkdtemp(join(tmpdir(), 'aiisland-chain-')), home = join(dir, 'home'), profile = join(dir, 'userData'), hub = join(profile, 'demo-autoloop'), cwd = join(dir, '仓库 X')
  const exportsDir = join(dir, 'exports'), superDir = join(profile, 'super')
  try {
    for (const folder of [home, hub, cwd, exportsDir, superDir, join(home, '.claude'), join(home, '.codex'), join(home, 'AppData/Roaming'), join(home, 'AppData/Local'), join(dir, 'tmp')]) await mkdir(folder, { recursive: true })
    if (mode !== 'demo') await writeFile(join(hub, 'rules.json'), json(blank, null, 2) + '\n', { flag: 'wx' })
    const superCfg = { enabled: true, url: '', ownerKey: mode === 'demo' ? ownerCanary : '', pollMs: 30 }
    if (mode === 'demo') {
      Object.assign(superCfg, { budget, trust: baselineTrust, ruleSettings: baselineSettings })
      await writeFile(join(superDir, 'decisions.jsonl'), json({ text: journalCanary }) + '\n', { flag: 'wx' })
    }
    await writeFile(join(profile, 'config.json'), json({ theme: 'control-center', islandWidth: mode === 'narrow' ? 400 : 760, settings: { largeSize: mode !== 'narrow', autoConnect: false, autostart: false, sound: false },
      superAgent: superCfg, feedSources: [] }), { flag: 'wx' })
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(AIISLAND_|AGENT_AUTOLOOP_|AUTOLOOP_|CLAUDE_|CODEX_|ELECTRON_|NODE_|VITE_|HOME$|USERPROFILE$|HOMEDRIVE$|HOMEPATH$|APPDATA$|LOCALAPPDATA$|TEMP$|TMP$)/i.test(k)))
    Object.assign(env, { HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData/Roaming'), LOCALAPPDATA: join(home, 'AppData/Local'), TEMP: join(dir, 'tmp'), TMP: join(dir, 'tmp'),
      AGENT_AUTOLOOP_HOME: hub, CLAUDE_CONFIG_DIR: join(home, '.claude'), CODEX_HOME: join(home, '.codex'), AIISLAND_ALLOW_AUDIT_INSTANCE: '1', AIISLAND_AUDIT_USER_DATA: profile,
      AIISLAND_BRIDGE_FILE: join(profile, 'bridge.json'), AIISLAND_AUDIT_EXPORT_DIR: exportsDir, AIISLAND_SKIP_HOOKS: '1', AIISLAND_DEMO_SUPER: '1' })
    return { dir, home, profile, hub, cwd, exportsDir, env, mode, draftPath: join(profile, 'super/drafts.json'), rulesPath: join(hub, 'rules.json') }
  } catch (e) { await rm(dir, { recursive: true, force: true }); throw e }
}
const readJson = async path => JSON.parse(await readFile(path, 'utf8'))
async function until(label, probe, timeout = 12000) {
  const end = Date.now() + timeout
  do { const value = await probe(); if (value) return value; await delay(80) } while (Date.now() < end)
  throw Error(`等待超时：${label}`)
}

class Cdp {
  seq = 0; pending = new Map()
  constructor(ws) {
    this.ws = new WebSocket(ws)
    this.open = new Promise((yes, no) => {
      const timer = setTimeout(() => no(Error('CDP 握手超时')), 5000)
      this.ws.addEventListener('open', () => { clearTimeout(timer); yes() }, { once: true })
      this.ws.addEventListener('error', () => { clearTimeout(timer); no(Error('CDP 连接失败')) }, { once: true })
    })
    this.ws.addEventListener('message', ({ data }) => {
      const m = JSON.parse(String(data)), w = this.pending.get(m.id); if (!w) return
      clearTimeout(w.timer); this.pending.delete(m.id); m.error ? w.no(Error(m.error.message)) : w.yes(m.result)
    })
    this.ws.addEventListener('close', () => { for (const w of this.pending.values()) { clearTimeout(w.timer); w.no(Error('审计实例已断开')) }; this.pending.clear() })
  }
  send(method, params = {}) {
    const id = ++this.seq
    return new Promise((yes, no) => {
      const timer = setTimeout(() => { this.pending.delete(id); no(Error(`CDP 超时：${method}`)) }, 7000)
      this.pending.set(id, { yes, no, timer }); this.ws.send(json({ id, method, params }))
    })
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
    return r.result?.value
  }
  async call(fn, ...args) { return this.eval(`(${fn.toString()})(${args.map(v => json(v)).join(',')})`) }
  close() { this.ws.close() }
}
let active
async function connect(f, child, started) {
  // 读取这个全新 userData 自己的 DevToolsActivePort，而不是猜/复用已有实例的调试端口。
  const target = await until('隔离 Electron 窗口', async () => {
    if (started.error) throw started.error
    if (child.exitCode !== null || child.signalCode) throw Error(`隔离 Electron 提前退出：${child.exitCode ?? child.signalCode}`)
    let port
    try { port = Number((await readFile(join(f.profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0]) } catch (e) { if (e.code === 'ENOENT') return; throw e }
    if (!(port > 0 && port < 65536)) return
    let targets
    try { targets = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(800) }).then(r => r.json()) } catch { return }
    return targets.find(t => {
      if (t.type !== 'page' || !t.url.startsWith('file:')) return false
      const u = new URL(t.webSocketDebuggerUrl)
      return u.hostname === '127.0.0.1' && Number(u.port) === port && resolve(fileURLToPath(t.url)).toLowerCase() === resolve(page).toLowerCase() && !new URL(t.url).hash
    })
  }, 24000)
  const cdp = new Cdp(target.webSocketDebuggerUrl); await cdp.open; await cdp.send('Runtime.enable')
  return cdp
}
function ui(cdp) {
  const call = cdp.call.bind(cdp)
  const text = (sel, val) => until(`界面出现「${val}」`, () => call((s, v) => document.querySelector(s)?.innerText?.includes(v), sel, val))
  const query = sel => until(sel, () => call(s => !!document.querySelector(s), sel))
  const click = (sel, label = '', prefix = false) => until(`可点击 ${sel} ${label}`, () => call((s, l, prefix) => {
    const b = [...document.querySelectorAll(s)].find(e => !e.matches(':disabled') && e.getBoundingClientRect().width && (!l || (prefix ? e.textContent.trim().startsWith(l) : e.textContent.trim() === l)))
    if (!b) return false; b.scrollIntoView({ block: 'nearest' }); b.click(); return true
  }, sel, label, prefix))
  const act = id => click(`${composer} [data-chain-action="${id}"] button`)
  const fill = async (selector, value, at = 0) => {
    await until(`填写 ${selector} 第 ${at + 1} 项`, () => call((sel, v, i) => {
      const el = document.querySelectorAll(sel)[i]; if (!el || el.matches(':disabled')) return false
      el.scrollIntoView({ block: 'nearest' }); el.focus(); const select = el instanceof HTMLSelectElement
      const proto = select ? HTMLSelectElement.prototype : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v)
      el.dispatchEvent(new Event(select ? 'change' : 'input', { bubbles: true })); return true
    }, selector, value, at))
    assert.equal(await call((s, i) => document.querySelectorAll(s)[i]?.value, selector, at), value, `受控字段须保留编辑：${selector}`)
  }
  const fieldSel = (id, el) => `${composer} [data-chain-field="${id}"] ${el}`
  const field = (id, el, value, at = 0) => fill(fieldSel(id, el), value, at)
  const step = n => query(`${composer}[data-chain-step="${n}"]`)
  return { call, query, click, act, fill, field, fieldSel, text, step }
}
// 独立审计尺：不调用产品的 export/parse/review 函数来生成期望值。逐行解析 UI 展示的 JSON 值，
// 组装回相应的实体（argv 顺序、参数边界、命令末尾都必须相同），而非只搜一个关键词。
function assertReviewContents(lines, rules, side, context = 'profile') {
  const values = (prefix, title) => lines.filter(l => l.startsWith(`${title} · ${prefix}`)).map(l => {
    const i = l.indexOf('：', title.length + 3 + prefix.length)
    assert.notEqual(i, -1); return [l.slice(title.length + 3, i), JSON.parse(l.slice(i + 1))]
  })
  const entry = (title, path, expected) => {
    const items = values(path, title).filter(([key]) => key === path || key.startsWith(path + '.'))
    const main = items.filter(([key]) => key === path); assert.equal(main.length, 1, `审查缺少或重复：${title}`)
    const parts = items.filter(([key]) => key !== path).map(([key, val]) => [key.slice(path.length + 1), val])
    assert.deepEqual({ ...main[0][1], ...Object.fromEntries(parts) }, expected, `审查字段不可省略或截断：${title}`)
  }
  const path = (parent, id) => /^[a-zA-Z_$][\w$]*$/.test(id) ? `${parent}.${id}` : `${parent}[${json(id)}]`
  for (const [key, value] of Object.entries(rules)) if (!['sources', 'agents', 'channels', 'rules', 'elsewhere'].includes(key)) {
    assert.ok(lines.includes(`全局 · ${path('rules.json', key)}：${json(value)}`), `缺少全局字段 ${key}`)
  }
  for (const [table, label] of [['sources', '来源'], ['agents', 'Agent'], ['channels', '通道']]) for (const [id, def] of Object.entries(rules[table] || {})) entry(`${label}「${id}」`, path(table, id), def)
  rules.rules.forEach((r, i) => entry(`规则「${r.name}」 → ${r.to}`, `rules[${i}]`, r))
  rules.elsewhere?.forEach((r, i) => entry(`别处任务「${r.name}」 → ${r.to}`, `elsewhere[${i}]`, r))
  if (side) {
    if (side.budget) entry('岛侧预算', 'side.budget', side.budget)
    for (const [id, v] of Object.entries(side.ruleSettings || {})) entry(`规则设置「${id}」`, path('side.ruleSettings', id), v)
    for (const [id, v] of Object.entries(side.verifyConfigs || {})) {
      const title = `验证门「${id}」 · ${v.enabled ? '启用' : '停用'} · 单条 ${v.timeoutMs ?? 120000} ms`
      if (!v.commands.length) assert.ok(lines.includes(`${title}：无验证命令`))
      else v.commands.forEach((cmd, i) => assert.ok(lines.includes(`${title} · ${path('side.verifyConfigs', id)}.commands[${i}]：${json(cmd)}`), `未显示完整验证命令：${id} 第 ${i + 1} 条`))
    }
    const trust = lines.find(l => l.includes('L1（suggest）'))
    if (context === 'chain') assert.equal(trust, undefined, '单链追加并非导入 Profile，不应声称重置信任')
    else {
      assert.ok(trust, '缺少信任重置说明')
      const expected = new Set([...Object.keys(side.trust || {}), ...rules.rules.map(r => r.name), ...(rules.elsewhere || []).map(r => r.name)])
      assert.deepEqual(new Set(JSON.parse(trust.slice(trust.indexOf('：[') + 1))), expected)
    }
  }
}
function assertPortableExport(bundle) {
  assert.deepEqual(Object.keys(bundle).sort(), ['rules', 'side', 'version']); assert.equal(bundle.version, 1)
  assert.ok(Object.keys(bundle.side).every(k => ['verifyConfigs', 'trust', 'budget', 'ruleSettings'].includes(k)))
  const forbidden = /^(?:ownerkey|sourcekeys?|apikey|webhookkey|secrets?|secretstatus|password|credential|endpoint|url|pollms|tail|simulated|tripped|freeze|freezeack|decisions?(?:log)?|runs|facts|history|spend|updatedat|recentcards|unrouted)$/i
  const inspect = v => {
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { assert.ok(!forbidden.test(k.replace(/[_-]/g, '')), `导出意外携带字段 ${k}`); inspect(x) }
  }
  inspect(bundle)
  for (const marker of [ownerCanary, journalCanary, 'AGENT_AUTOLOOP_SECRET_', 'secrets.env', 'decisions.jsonl', 'demo://agent-autoloop']) assert.ok(!json(bundle).includes(marker), '不应包含凭据、连接、运行态或裁决日志')
}
const backupsOf = async f => (await readdir(f.hub)).filter(x => /^rules\..+\.bak$/.test(x)).sort()
const readRulesUI = (u, sel = profileInput) => u.call(s => JSON.parse(document.querySelector(s).value), sel)
const projection = u => u.call(async () => {
  const { superAgent: s } = await window.island.loadState()
  return { verifyConfigs: s.verifyConfigs || {}, trust: s.trust || {}, ruleSettings: s.ruleSettings || {}, budget: s.budget, freeze: s.freeze ?? null, ack: s.freezeAck || [] }
})
const taskIds = u => u.call(async () => { const s = await window.island.superSnapshot(); return [...s.work, ...s.history].map(r => `${r.provider}:${r.rule}:${r.runId}`).sort() })
// Demo provider 的快照即使收到动作也可能不变。V8 只读计数真实 preload 函数调用，不替换 bridge。
// 同时用必然执行的 save/set 作正控；无覆盖、找错脚本均不能算“零试跑”。
async function observeSave(cdp) {
  await cdp.send('Profiler.enable'); await cdp.send('Profiler.startPreciseCoverage', { callCount: true, detailed: false })
  // 首次快照之后才计数（takePreciseCoverage 会清零计数）。
  await cdp.send('Profiler.takePreciseCoverage')
  return async () => {
    const { result } = await cdp.send('Profiler.takePreciseCoverage'); await cdp.send('Profiler.stopPreciseCoverage'); await cdp.send('Profiler.disable')
    const counts = new Map()
    for (const script of result) for (const fn of script.functions) if (fn.functionName === 'superRulesSave' || fn.functionName === 'superVerifySet' || fn.functionName === 'superRuleAction' || fn.functionName === 'superRuleReplay' || fn.functionName === 'superEmitTest') {
      counts.set(fn.functionName, (counts.get(fn.functionName) || 0) + fn.ranges[0].count)
    }
    for (const k of ['superRulesSave', 'superVerifySet']) assert.equal(counts.get(k), 1, `真实 preload 调用计数正控失败：${k}`)
    for (const k of ['superRuleAction', 'superRuleReplay', 'superEmitTest']) assert.equal(counts.get(k) || 0, 0, `保存不应调用 ${k}`)
  }
}
async function assertNoTrial(u, previousTasks) {
  assert.deepEqual(await taskIds(u), previousTasks, '保存规则不应产生轮次')
  assert.equal(await u.call(s => document.querySelector(s)?.textContent.trim(), chainAction('run')), '试跑一轮', '试跑必须仍未武装')
  assert.ok(!(await u.call(s => document.querySelector(s).innerText, composer)).includes('演示回执 · 试跑'), '未点试跑不能先有回执')
}
async function assertUncommitted(f, u, baseline) {
  assert.equal(await readFile(f.rulesPath, 'utf8'), baseline.bytes, '送入审查或 Studio 草稿不能先改 rules.json')
  assert.deepEqual(await backupsOf(f), baseline.backups, '预览或确认草稿不产生备份')
  assert.deepEqual(await projection(u), baseline.side, '显式保存前不落盘任何岛侧设置')
  assert.deepEqual(await u.call(r => window.island.superVerifyGet(r), baseline.rule), baseline.liveVerify, '显式保存前不设置生效的验证命令')
}
async function baselineOf(f, u, rule = mbdName) {
  return { rule, bytes: await readFile(f.rulesPath, 'utf8'), backups: await backupsOf(f), side: await projection(u), liveVerify: await u.call(r => window.island.superVerifyGet(r), rule) }
}
async function oneBackup(f, before) {
  await until('本次 Studio 保存产生备份', async () => (await backupsOf(f)).length > before.backups.length)
  const files = await backupsOf(f), added = files.filter(x => !before.backups.includes(x)); assert.equal(files.length, before.backups.length + 1); assert.equal(added.length, 1)
  assert.equal(await readFile(join(f.hub, added[0]), 'utf8'), before.bytes, '备份必须是导入覆盖前的完整文件')
}
async function openExportedFile(cdp, u, f, expectedText) {
  const file = join(f.exportsDir, exportedName); assert.equal(await realpath(file), join(await realpath(f.exportsDir), exportedName))
  const { root: doc } = await cdp.send('DOM.getDocument'), { nodeId } = await cdp.send('DOM.querySelector', { nodeId: doc.nodeId, selector: `${studio} input[type="file"][aria-label="选择 JSON 文件"]` })
  assert.ok(nodeId, '导入必须经过页面文件输入框'); await cdp.send('DOM.setFileInputFiles', { nodeId, files: [file] })
  await until('导入字节来自刚才导出的文件', () => u.call((sel, raw) => document.querySelector(sel)?.value === raw, profileInput, expectedText))
}

// 逐页读每一行并真实勾选；未读最后一项前不准武装，武装后必须有单独的确认按钮。
async function reviewAndStage(f, u, input, wrapped, before) {
  const buttons = `${studio} button`, selector = `${studio} label:has(input[type="checkbox"])`
  const prepare = '已逐项审查，准备应用', confirm = '确认替换 Studio 草稿'
  const buttonState = text => u.call((s, t) => { const b = [...document.querySelectorAll(s)].find(e => e.textContent.trim() === t); return b ? (b.disabled ? 'disabled' : 'ready') : 'absent' }, buttons, text)
  await u.click(buttons, '预览审查清单'); await u.text(studio, (wrapped ? 'Profile' : '裸 rules.json') + ' · 审查预览')
  const progress = () => u.call(s => { const m = document.querySelector(s).innerText.match(/已核对\s+(\d+)\s*\/\s*(\d+)\s*项\s*·\s*第\s*(\d+)\s*\/\s*(\d+)\s*页/); return m ? m.slice(1).map(Number) : null }, studio)
  const [checked, total, first, pages] = await progress(); assert.equal(checked, 0); assert.equal(first, 1); assert.ok(total > 8); assert.equal(pages, Math.ceil(total / 8))
  const lines = []
  for (let pageIndex = 1; pageIndex <= pages; pageIndex++) {
    if (pageIndex > 1) { await u.click(buttons, '下一页'); await until('审查翻页', async () => (await progress())?.[2] === pageIndex) }
    const rows = await u.call(s => [...document.querySelectorAll(s)].map(label => {
      const span = label.querySelector('span'), cs = getComputedStyle(span); label.scrollIntoView({ block: 'nearest' })
      return { text: span.innerText, checked: label.querySelector('input').checked, full: cs.textOverflow !== 'ellipsis' && cs.whiteSpace !== 'nowrap' && span.scrollHeight <= span.clientHeight + 2 && span.scrollWidth <= span.clientWidth + 2 }
    }), selector)
    assert.equal(rows.length, Math.min(8, total - lines.length))
    for (const [i, item] of rows.entries()) {
      const n = lines.length + 1; assert.ok(item.full && !item.checked, `第 ${n} 行应完整显示，初态未勾选`); assert.ok(item.text.startsWith(`${n}. `), '逐页编号应连续且无重复')
      lines.push(item.text.slice(`${n}. `.length)); assert.equal(await buttonState(prepare), 'disabled'); assert.equal(await buttonState(confirm), 'absent')
      assert.equal(await u.call((s, i) => { const b = document.querySelectorAll(s)[i].querySelector('input'); b.scrollIntoView({ block: 'nearest' }); b.click(); return b.checked }, selector, i), true)
      await until(`独立审查计数 ${n}`, async () => (await progress())?.[0] === n)
    }
  }
  assert.equal(lines.length, total); assertReviewContents(lines, wrapped ? input.rules : input, wrapped ? input.side : undefined)
  await assertUncommitted(f, u, before); await u.click(buttons, prepare); assert.equal(await buttonState(confirm), 'ready'); await assertUncommitted(f, u, before)
  await u.click(buttons, confirm); await until('确认后只把 rules 放入 Studio 草稿', async () => await buttonState(confirm) === 'absent' && await buttonState('保存并生效') === 'ready')
  assert.deepEqual(await readRulesUI(u), wrapped ? input.rules : input); await assertUncommitted(f, u, before)
  console.log(`通过：${wrapped ? 'Profile' : '裸 rules.json'} ${total} 项 / ${pages} 页均完整可见，逐项核对 + 独立确认；尚未生效。`)
}

async function auditProfile(f, cdp, u) {
  assert.equal(f.mode, 'demo'); const btn = `${studio} button`, start = performance.now(), tasks = await taskIds(u)
  const nav = label => u.click(btn, label)
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 840, deviceScaleFactor: 1, mobile: false })
  // 此段从已打开的 Studio 开始直到第 2 次显式保存都不关闭 Studio，不碰试跑/发事件/来源 API 签发/明文显示。
  await nav('规则 / 回路'); await u.click(btn, '从域模板新建'); await u.click(btn, '模型回归', true); await u.step(1)
  await u.act('json'); const preset = await readRulesUI(u, `${composer} [data-chain-json]`)
  assert.equal(preset.rules[0].name, mbdName); assert.equal(preset.rules[0].group, 'matlab'); assert.equal(preset.verify.enabled, false)
  const commands = preset.verify.commands; assert.equal(commands.length, 1); assert.match(commands[0], /R2023b[\\/]bin[\\/]matlab\.exe/); assert.match(commands[0], /-batch/); assert.match(commands[0], /sltest\.testmanager\.run/)
  await u.act('review'); const reviewed = await acknowledgeChainPages(cdp, u)
  assert.ok(reviewed.lines.some(line => line.includes(json(commands[0]))), '分页审查必须展示完整 R2023b 验证命令'); await pointer(cdp).click(chainAction('save')); await u.text(composer, '隔离演示 · 链路已保存')
  await until('模型规则清稿', async () => (await readJson(f.draftPath)).draft === null); await u.act('close')
  await until('岛侧 MBD 预填已落盘', async () => (await projection(u)).verifyConfigs[mbdName]?.commands?.[0] === commands[0])
  const before = await baselineOf(f, u); assert.deepEqual(before.side.trust, baselineTrust); assert.deepEqual(before.side.budget, budget); assert.deepEqual(before.side.ruleSettings, baselineSettings)
  const old = JSON.parse(before.bytes); assert.equal(old.sources.github?.adapter, 'github'); assert.equal(old.rules.find(r => r.name === name)?.parallel, 2)
  // 先只读核对凭据两条链确实是 simulated；不靠 UI 按钮文字猜测是否隔离。
  await nav('事件来源'); const credentials = await u.call(async () => { const a = await window.island.superSourceKeyStatus('github'), w = await window.island.superSecretsStatus('github'); return [a.ok, a.simulated, a.hasAdapter, a.exists, w.ok, w.simulated, w.exists] })
  assert.deepEqual(credentials, [true, true, true, false, true, true, false], '必须是隔离、已登记的 GitHub 适配器，且未签发任何凭据')
  await until('打开内置 GitHub 来源', () => u.call(s => { const e = [...document.querySelectorAll(`${s} .sp-entry`)].find(d => [...d.querySelectorAll('span')].some(x => x.textContent === 'github')); const b = e?.querySelector('button'); if (!b) return false; b.click(); return true }, studio))
  await u.text(`${studio} .sp-entry section`, '演示 / 审计 · 只模拟'); await u.click(btn, '生成随机值'); await u.text(studio, '替换 github 的验签密钥')
  assert.equal(await u.call(async () => (await window.island.superSecretsStatus('github')).exists), false, '第一次点击不得写入')
  await u.click(btn, '确认替换 / 生成'); await u.text(studio, '已模拟保存；未写 secrets.env。')
  assert.deepEqual(await u.call(async () => { const w = await window.island.superSecretsStatus('github'); return [w.ok, w.simulated, w.exists, typeof w.tail === 'string' && w.tail.length === 4] }), [true, true, true, true])
  await assert.rejects(access(join(f.hub, 'secrets.env')), { code: 'ENOENT' })
  // 标签定位在当前展开的卡内，不依靠输入框整体顺序。
  async function labeled(text, value, scope = `${studio} .ai-scroll`) {
    const i = await u.call((s, t) => { const root = document.querySelector(s), match = [...root.querySelectorAll('label')].find(l => l.querySelector(':scope > span')?.textContent === t); return [...root.querySelectorAll('input')].indexOf(match?.querySelector('input')) }, scope, text)
    assert.ok(i >= 0, `找不到输入字段：${text}`); await u.fill(`${scope} input`, value, i)
  }
  await labeled('显示名', 'GitHub 夹具来源'); await nav('规则 / 回路')
  await u.click(btn, '▸ MATLAB 许可证串行', true); await u.click(`${studio} button[aria-pressed]`, mbdName); await u.click(`${studio} button[aria-pressed]`, name); await u.click(btn, '应用到草稿')
  await nav('别处任务'); await u.click(btn, '新增别处任务'); await labeled('名称', externalName); await labeled('来源（回问事件从哪来）', 'github'); await labeled('交给（to）', 'claude')
  await labeled('模型（可选）', model); await labeled('推理强度（可选）', effort)
  await nav('JSON 校对'); await u.query(profileInput)
  const staged = await readRulesUI(u); assert.equal(staged.sources.github.name, 'GitHub 夹具来源'); assert.equal(staged.sources.github.adapter, 'github')
  for (const rn of [mbdName, name]) { const r = staged.rules.find(r => r.name === rn); assert.equal(r.group, 'matlab'); assert.ok(!Object.hasOwn(r, 'parallel')) }
  const external = staged.elsewhere.find(r => r.name === externalName); assert.deepEqual([external.source, external.to, external.model, external.effort], ['github', 'claude', model, effort])
  await assertUncommitted(f, u, before)
  // 真实的 save-text IPC → 本次临时导出目录 → 精确读回。不是从 textarea 手造 bundle。
  // 在输入文件之外放一个明确的隐私负控；不打印凭据，也不向中台投递任何请求。
  assert.ok(await u.call(async marker => (await window.island.loadState()).superAgent?.ownerKey === marker, ownerCanary), '隔离状态应确实带有不可导出的假凭据')
  assert.ok((await readFile(join(f.profile, 'super/decisions.jsonl'), 'utf8')).includes(journalCanary))
  assert.deepEqual(await readdir(f.exportsDir), []); await u.click(btn, '导出表单草稿为 JSON'); await u.text(studio, '已导出 Studio 草稿的 Profile JSON 文件。')
  assert.deepEqual(await readdir(f.exportsDir), [exportedName]); const exported = await readFile(join(f.exportsDir, exportedName), 'utf8'), bundle = JSON.parse(exported)
  assertPortableExport(bundle); assert.deepEqual(bundle.rules, staged); assert.deepEqual(bundle.side, { verifyConfigs: before.side.verifyConfigs, trust: baselineTrust, ruleSettings: baselineSettings, budget }); assert.deepEqual(bundle.side.verifyConfigs[mbdName].commands, commands)
  assert.ok(!json(bundle.rules).includes('sltest.testmanager')); await assertUncommitted(f, u, before)
  // 先保存一份可区分的裸规则：长参数与提示词刻意放尾哨兵，不能省略/摘要，信任仍应保持原值。
  const raw = structuredClone(staged), long = '只作审查文本；'.repeat(64)
  raw.agents[agent].command.push(`${long} LAST_ARG`); raw.rules.find(r => r.name === name).prompt = `${long}\nLAST_PROMPT`; raw.elsewhere.find(t => t.name === externalName).model = 'raw-only-marker'
  await u.fill(profileInput, json(raw, null, 2)); await reviewAndStage(f, u, raw, false, before)
  await u.click(btn, '校验草稿'); await u.text(studio, '校验通过'); await assertUncommitted(f, u, before); await u.click(btn, '保存并生效'); await oneBackup(f, before)
  await until('裸规则真正保存', async () => (await readJson(f.rulesPath)).agents[agent].command.at(-1) === raw.agents[agent].command.at(-1)); assert.deepEqual(await readJson(f.rulesPath), raw)
  const rawSaved = await baselineOf(f, u); assert.deepEqual(rawSaved.side, before.side, '裸 rules 保存也不得重置信任或岛侧配置')
  // 恢复的就是原导出字节。为防止误判，只在 trust 仍为 auto 的基线上审查；实际落盘后才要求 L1。
  await openExportedFile(cdp, u, f, exported); await reviewAndStage(f, u, bundle, true, rawSaved)
  await u.click(btn, '校验草稿'); await u.text(studio, '校验通过'); await assertUncommitted(f, u, rawSaved); await u.click(btn, '保存并生效'); await oneBackup(f, rawSaved)
  const l1 = Object.fromEntries([...Object.keys(bundle.side.trust || {}), ...staged.rules.map(r => r.name), ...staged.elsewhere.map(r => r.name)].map(k => [k, 'suggest']))
  const saved = await until('全部导入规则和别处任务信任落盘为 L1', async () => { const v = await projection(u); return v.trust['早报'] === 'suggest' && v })
  assert.deepEqual(saved, { ...before.side, trust: l1 }); assert.deepEqual(await readJson(f.rulesPath), bundle.rules)
  assert.deepEqual((await u.call(k => window.island.superVerifyGet(k), mbdName)).commands, commands); assert.deepEqual(await taskIds(u), tasks, 'Profile 只配置，不产生轮次')
  await assert.rejects(access(join(f.profile, 'super/source-keys.dpapi')), { code: 'ENOENT' }); await assert.rejects(access(join(f.hub, 'secrets.env')), { code: 'ENOENT' })
  console.log(`通过 (${seconds(start)})：在同一 Studio 模拟 GitHub 验签、MBD/R2023b、分组和别处任务；导出文件 → 裸规则保存 → 同文件导入；备份、L1 与未产生任务均已核对。`)
}
// 五步向导与 Profile 导入不是同一个审查闸。逐页确认（短末页也须单独确认），收集实际行；
// 不能反过来“点到保存可用”为止：那样会漏掉提前放行、丢页和跳页。
async function acknowledgeChainPages(cdp, u, inspect = null) {
  const p = pointer(cdp), lines = [], seen = new Set(), read = () => u.call(s => [...document.querySelectorAll(s)].map(li => li.innerText.trim()), reviewRows)
  const ready = async () => { const b = await p.box(chainAction('save')); assert.ok(b, '审查期间保存按钮不能消失'); return !b.disabled }
  await u.query(reviewRows)
  let count
  for (let page = 1; page <= 64; page++) {
    const rows = await read(), sig = json(rows)
    const progress = await u.call(s => { const m = document.querySelector(`${s} [role="status"]`)?.innerText.match(/已核对\s*(\d+)\s*\/\s*(\d+)\s*项/); return m?.slice(1).map(Number) }, chainReview)
    assert.ok(progress && progress[0] === lines.length && progress[1] > lines.length, `第 ${page} 页的核对计数不符`)
    count ??= progress[1]; assert.equal(progress[1], count)
    assert.ok(rows.length && !seen.has(sig), `空白或重复的审查页 ${page}`); seen.add(sig); lines.push(...rows)
    const save = await p.box(chainAction('save')); assert.ok(save?.disabled, `第 ${page} 页未经确认不能保存`)
    await inspect?.(page, rows)
    const ack = chainAction('ack-page'); await p.seek(ack, `${chainReview} [data-chain-scroll]`); await p.click(ack)
    await until(`第 ${page} 页确认后换页或解锁`, async () => await ready() || json(await read()) !== sig)
    if (await ready()) { assert.equal(lines.length, count, '不能提前解锁或省略短末页'); return { lines, pages: page } }
  }
  throw Error('审查分页未终止')
}

// CDP 的 Input 事件只发往本次新实例。测量函数只读，不 focus、不滚动、不改样式。
// 先取 viewport 与所有裁切祖先的交集，再验证中心/四角命中；DOM 中存在并不等于可点。
function targetBox(selector, label = '') {
  const el = [...document.querySelectorAll(selector)].find(e => !label || e.textContent.trim() === label)
  if (!el) return null
  const r = el.getBoundingClientRect(), box = r => [r.left, r.top, r.right, r.bottom].map(Math.round)
  let left = 0, top = 0, right = innerWidth, bottom = innerHeight
  for (let p = el.parentElement; p; p = p.parentElement) {
    const s = getComputedStyle(p), b = p.getBoundingClientRect(), x = b.left + p.clientLeft, y = b.top + p.clientTop
    if (s.overflowX !== 'visible') { left = Math.max(left, x); right = Math.min(right, x + p.clientWidth) }
    if (s.overflowY !== 'visible') { top = Math.max(top, y); bottom = Math.min(bottom, y + p.clientHeight) }
  }
  const x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2
  const inset = Math.min(5, r.width / 4, r.height / 4)
  const hit = [[x, y], ...[r.left + inset, r.right - inset].flatMap(a => [r.top + inset, r.bottom - inset].map(b => [a, b]))].every(([a,b]) => el.contains(document.elementFromPoint(a,b)))
  return { rect: box(r), clip: box({ left, top, right, bottom }), x, y, hit, disabled: el.matches(':disabled'),
    full: el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && r.width > 0 && r.height > 0 && r.left >= left - 1 && r.right <= right + 1 && r.top >= top - 1 && r.bottom <= bottom + 1 }
}
function pointer(cdp) {
  const box = (sel, label) => cdp.call(targetBox, sel, label || '')
  const click = async (sel, label = '') => {
    const b = await until(`${sel} ${label}`, () => box(sel, label))
    assert.ok(b.full && b.hit && !b.disabled, `按钮或字段不能实际点中：${sel} ${label} ${json(b)}`)
    const { x, y } = b; await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
  }
  const key = async (key, code, virtual, modifiers = 0) => {
    for (const type of ['rawKeyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: virtual, modifiers })
  }
  const scroll = async (s, direction, step = 0.65) => {
    const { top, h, x, y } = await cdp.call(sel => { const el = document.querySelector(sel), r = el.getBoundingClientRect(); return { top: el.scrollTop, h: el.clientHeight, x: r.left + el.clientWidth / 2, y: r.top + el.clientHeight / 2 } }, s)
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: direction * Math.max(1, Math.floor(h * step)) })
    await until(`鼠标滚轮确实滚动 ${s}（起点 ${Math.round(top)}）`, () => cdp.call((s, n) => Math.abs(document.querySelector(s).scrollTop - n) >= 1, s, top), 1800)
  }
  // 仅用于表单、分页及原文开关；保存/取消一律直接 click，不准代为寻找或滚动。
  const seek = async (sel, scrollSel) => {
    for (let i = 0; i < 60; i++) {
      const b = await box(sel); assert.ok(b, `找不到 ${sel}`)
      if (b.full && b.hit) return
      const dir = b.rect[1] < b.clip[1] ? -1 : b.rect[3] > b.clip[3] ? 1 : 0
      assert.ok(dir, `不可见，不能靠滚动修复遮挡：${sel} ${json(b)}`)
      // 高输入框用小步接近，避免跨过后在上下边缘来回跳。
      const h = Math.max(1, b.clip[3] - b.clip[1]), over = dir < 0 ? b.clip[1] - b.rect[1] : b.rect[3] - b.clip[3]
      await scroll(scrollSel, dir, Math.min(0.65, (over + 3) / h))
    }
    throw Error(`实际滚动仍不能到达 ${sel}`)
  }
  const type = async (sel, value) => {
    await click(sel); await key('a', 'KeyA', 65, 2); await cdp.send('Input.insertText', { text: value })
    assert.equal(await cdp.call(s => document.querySelector(s).value, sel), value, `${sel} 没有收到真实输入`)
  }
  return { box, click, key, scroll, seek, type }
}
function narrowDoc() {
  // 可移植的演示路径（~ 在本次实例也是隔离 home）；不要把 OS 用户名/临时路径暴露在界面证据中。
  const cwd = `~/demo-workspace/${'review-folder-'.repeat(6)}CWD_END`, cmd = ['fixture-only-never-run', `--target=${'unbroken-segment-'.repeat(10)}ARG_END`, '参数 带空格', '{prompt}']
  const commands = Array.from({ length: 11 }, (_, i) => `fixture-only-check-${i + 1} "${cwd}" --report=${'encoded-value-'.repeat(6)}END_CHECK_${i + 1}`)
  return { sources: { [source]: { name: '审计来源' } }, agents: { [agent]: { name: '审计 Agent', worker: 'fixture-pc', use: 'command', command: cmd } },
    rules: [{ name, when: { source, types: [type] }, cwd, to: agent, prompt: '核对输出与末项 PROMPT_END' }], verify: { enabled: true, commands } }
}
// 对正文逐屏读取 Range 的所有可见文本片段；DOM 的 innerText 本身不能证明末尾没被裁掉。
// fragment 的键只在当前页内使用；宽度/祖先剪裁/逐屏遮挡都检查，长行允许分成多个视口读完。
function inspectPage(scrollSel, selector) {
  const sc = document.querySelector(scrollSel), elements = [...document.querySelectorAll(selector)]
  const rect = e => e.getBoundingClientRect(), limits = el => {
    let l = 0, r = innerWidth, t = 0, b = innerHeight
    for (let p = el; p; p = p.parentElement) {
      const style = getComputedStyle(p), rect = p.getBoundingClientRect(), x = rect.left + p.clientLeft, y = rect.top + p.clientTop
      if (style.overflowX !== 'visible') { l = Math.max(l, x); r = Math.min(r, x + p.clientWidth) }
      if (style.overflowY !== 'visible') { t = Math.max(t, y); b = Math.min(b, y + p.clientHeight) }
    }
    return { l, r, t, b }
  }
  const layers = [document.documentElement, ...document.querySelectorAll('[data-config-studio], [data-chain-composer], [data-chain-review], [data-chain-scroll]')]
  const bad = layers.find(el => el.scrollWidth > el.clientWidth + 1 || Math.abs(el.scrollLeft) > 1)
  if (bad) throw Error(`整层横向溢出：${bad.tagName} ${bad.getAttributeNames()} 宽=${bad.clientWidth} 内容=${bad.scrollWidth}`)
  const visible = []; let count = 0
  for (const el of elements) {
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) throw Error('审查正文有隐藏的项')
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), range = document.createRange()
    for (let node; (node = walker.nextNode());) {
      if (!node.textContent.trim()) continue
      const { l, r, t, b } = limits(node.parentElement)
      range.selectNodeContents(node)
      for (const frag of range.getClientRects()) {
        if (frag.width < 1 || frag.height < 1) continue
        if (frag.left < l - 1 || frag.right > r + 1) throw Error(`审查文字被横向裁掉：文字 x=${Math.floor(frag.left)}..${Math.ceil(frag.right)}，允许 x=${Math.round(l)}..${Math.round(r)}`)
        if (frag.top >= t - 1 && frag.bottom <= b + 1) {
          const y = (frag.top + frag.bottom) / 2, xs = [frag.left + frag.width * 0.08, frag.left + frag.width * 0.92]
          if (xs.every(x => el.contains(document.elementFromPoint(x, y)))) visible.push(count)
        }
        count++
      }
    }
  }
  const box = rect(document.querySelector('[data-chain-review]'))
  return { count, visible, top: sc.scrollTop, bottom: sc.scrollHeight - sc.clientHeight, width: box.width,
    inFrame: box.width > 0 && box.height > 0 && box.left >= -1 && box.right <= innerWidth + 1 && box.top >= -1 && box.bottom <= innerHeight + 1 }
}
async function footer(p, locked) {
  const [save, cancel] = await Promise.all(['save', 'cancel'].map(id => p.box(chainAction(id))))
  for (const [id, b] of [['保存', save], ['返回编辑', cancel]]) assert.ok(b?.full && b.hit, `${id}未完全可见或不能命中：${json(b)}`)
  assert.equal(save.disabled, locked, '仅所有页确认后可保存'); assert.equal(cancel.disabled, false)
  return { save: save.rect, cancel: cancel.rect }
}
async function readThrough(cdp, p, selector, locked) {
  const scrollSel = `${chainReview} [data-chain-scroll]`, scan = () => cdp.call(inspectPage, scrollSel, selector)
  const seen = new Set(); let m = await scan(), reads = 0
  // 页切换有可能保留前页的滚动位置；必须能用滚轮回到正文起点，不能设置 scrollTop。
  for (; m.top > 1 && reads++ < 100; m = await scan()) await p.scroll(scrollSel, -1)
  assert.ok(m.top <= 1 && m.count > 0 && m.inFrame && m.width >= 380 && m.width <= 480, `实际窄审查/正文无效 ${m.width} DIP, ${m.count} 个文本片段`)
  const n = m.count
  for (;;) {
    await footer(p, locked); assert.equal(m.count, n, '滚动期间不应丢失审查内容'); m.visible.forEach(i => seen.add(i))
    if (seen.size === n) break
    assert.ok(m.top < m.bottom - 1 && reads++ < 180, `滚到末尾仍有 ${n - seen.size}/${n} 个文字片段无法完整核对（${selector}, y=${Math.round(m.top)}/${Math.round(m.bottom)}）`)
    await p.scroll(scrollSel, 1); m = await scan()
  }
  return n
}
async function auditNarrow(f, cdp) {
  const u = ui(cdp), p = pointer(cdp), d = narrowDoc()
  // 主窗按设计铺满工作区。单独设标准岛宽，并限制本次渲染视口；下面量 DOM，绝不把请求宽度当面板宽度。
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 448, height: 560, deviceScaleFactor: 1, mobile: false })
  await u.query('[role="tab"][data-main-tab]'); await p.key('`', 'Backquote', 192, 2)
  const panel = await until('展开的标准宽度岛体', () => u.call(() => { const el = document.querySelector('.main-header')?.closest('[data-solid]'); if (!el || el.getBoundingClientRect().top < -1 || el.classList.contains('island-paused')) return null; return el.getBoundingClientRect().width }))
  assert.ok(panel >= 380 && panel <= 480, `实际岛体 ${panel} DIP 不在 [380,480]`)
  await p.click('[title="贴住 / 取消贴住"]'); await p.click('[role="tab"][data-main-tab="loop"]'); await p.click('#main-tab-panel button', '可视化编排'); await u.query(studio)
  await assertIsolated(f, u); assert.deepEqual(await readJson(f.rulesPath), blank); assert.equal((await u.call(() => window.island.superDraftGet())).draft, null)
  const before = await baselineOf(f, u, name), tasks = await taskIds(u), observed = await observeSave(cdp)
  await p.click(chainStart('first-manual')); await u.step(1); await u.text(composer, '隔离演示')
  assert.equal(await u.call(s => document.querySelector(s)?.value, u.fieldSel('when', 'select')), 'manual', '首次建链须从不会自动触发的手动规则起步')
  const width = await u.call(s => document.querySelector(s).getBoundingClientRect().width, composer)
  console.log(`窄布局实测：岛体 ${panel} DIP，向导 ${width} DIP，视口 ${await u.call(() => [innerWidth,innerHeight].join('×'))} DIP`)
  assert.ok(width >= 380 && width <= 480)
  const field = id => u.fieldSel(id, 'input'), formScroll = `${composer} [data-chain-scroll]`
  const formAct = async id => { const s = chainAction(id); await p.seek(s, formScroll); await p.click(s) }
  await p.type(field('name'), name); await formAct('next'); await u.step(2); await formAct('register-agent')
  const worker = field('agent.worker'); assert.equal(await u.call(s => document.querySelector(s)?.value, worker), '', '空配置不能猜测 worker')
  await formAct('check'); await u.text(`${composer} [role="alert"]`, 'worker'); assert.deepEqual(await readJson(f.rulesPath), blank)
  await p.seek(worker, formScroll); await p.type(worker, d.agents[agent].worker)
  // 使用向导本身的 JSON 编辑器录入长夹具，不预置/修改草稿文件、不注入 React 状态。
  await formAct('json'); const raw = `${composer} [data-chain-json]`; await p.seek(raw, formScroll); await p.type(raw, json(d, null, 2)); assert.deepEqual(await readRulesUI(u, raw), d)
  await formAct('review'); await u.query(chainReview); await footer(p, true)
  const rules = { ...blank, sources: d.sources, agents: d.agents, rules: d.rules }, side = { verifyConfigs: { [name]: d.verify } }
  const sizes = [], already = await acknowledgeChainPages(cdp, u, async (_page, rows) => { sizes.push(rows.length); await readThrough(cdp, p, reviewRows, true) })
  assert.ok(sizes.length > 1 && sizes.at(-1) < sizes[0], '夹具必须覆盖多页和短末页'); assertReviewContents(already.lines, rules, side, 'chain')
  assert.ok(!await u.call(s => document.querySelector(s).contains(document.activeElement), chainAction('save')), '最后一页确认不能把焦点交给保存键')
  await p.key('Enter', 'Enter', 13); await footer(p, false); await assertUncommitted(f, u, before)
  const toggle = `${reviewJson} > summary`, scroll = `${chainReview} [data-chain-scroll]`
  await p.seek(toggle, scroll); await p.click(toggle); await u.query(`${reviewJson}[open] pre`)
  const fullText = await u.call(s => document.querySelector(s).innerText, `${reviewJson} pre`)
  assert.deepEqual(JSON.parse(fullText), { version: 1, rules, side }, '展开的原文要保留每项参数与尾部')
  const fragments = await readThrough(cdp, p, `${reviewJson} pre`, false)
  const boxes = await footer(p, false); await assertUncommitted(f, u, before)
  await p.click(chainAction('cancel')); await until('真实返回编辑', () => u.call(s => !document.querySelector(s), chainReview))
  assert.deepEqual(await readRulesUI(u, raw), d); await assertUncommitted(f, u, before); assert.deepEqual(await taskIds(u), tasks)
  await formAct('review'); const second = await acknowledgeChainPages(cdp, u); assert.deepEqual(second, already, '取消后重进须重新逐页核对同一份配置')
  await footer(p, false)
  // 仅显式取证时保留一张页面内 PNG；不是 OS 抓屏，也不写回项目或用户图片库。
  let screenshot
  if (args[0] === '--narrow-screenshot') {
    const clip = await u.call(s => { const { x, y, width, height } = document.querySelector(s).getBoundingClientRect(); return { x, y, width, height, scale: 1 } }, composer)
    screenshot = Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: false })).data, 'base64')
    assert.ok(screenshot.readUInt32BE(16) >= 380 && screenshot.readUInt32BE(16) <= 480 && screenshot.readUInt32BE(20) > 0, '截图应只覆盖实测窄向导')
  }
  await p.click(chainAction('save')); await u.text(composer, '隔离演示 · 链路已保存')
  await until('成功清稿', async () => (await readJson(f.draftPath)).draft === null)
  await oneBackup(f, before); assert.deepEqual(await readJson(f.rulesPath), rules); assert.deepEqual(await u.call(k => window.island.superVerifyGet(k), name), d.verify)
  await assertNoTrial(u, tasks); await observed()
  if (screenshot) { const path = join(await mkdtemp(join(tmpdir(), 'aiisland-review-evidence-')), 'loop-review-narrow-m2.png'); await writeFile(path, screenshot, { flag: 'wx' }); console.log(`窄向导截图：${path}`) }
  console.log(`通过：空配置首建，${already.lines.length} 条 / ${already.pages} 页，完整 JSON 的 ${fragments} 个排版片段经鼠标滚轮逐屏命中；保存 ${json(boxes.save)}、返回编辑 ${json(boxes.cancel)} 均实点。取消未写规则/验证门，保存仅写一次、未试跑。`)
}
async function assertIsolated(f, u) {
  const actual = await u.call(async () => { const r = await window.island.superRulesRead(); return { ok: r.ok, path: r.path } })
  assert.ok(actual.ok); assert.equal(await realpath(actual.path), await realpath(f.rulesPath))
  const snapshot = await u.call(async () => (await window.island.superSnapshot()).providers.map(p => p.url))
  assert.deepEqual(snapshot, ['demo://agent-autoloop'], '只允许演示 provider')
  await access(f.env.AIISLAND_BRIDGE_FILE)
}
async function audit(f, cdp) {
  const u = ui(cdp), c = composer, raw = `${c} [data-chain-json]`, studioBtn = `${studio} button`
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 840, height: 840, deviceScaleFactor: 1, mobile: false })
  await u.query('[role="tab"][data-main-tab]')
  await u.call(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '`', ctrlKey: true, bubbles: true })); return true })
  await u.click('[title="贴住 / 取消贴住"]'); await u.click('[role="tab"][data-main-tab]', '循环', true)
  await u.click('#main-tab-panel button', '可视化编排'); await u.query(studio)
  // 在任何写动作前独立证明读到的确实是本次夹具的文件。禁止使用被测界面的假 bridge。
  await assertIsolated(f, u)
  const before = await readFile(f.rulesPath, 'utf8'), old = JSON.parse(before)
  f.mode === 'fresh' ? assert.deepEqual(old, blank) : assert.ok(old.rules.length > 0)
  const start = performance.now(); await u.click(chainStart(f.mode === 'fresh' ? 'first-manual' : 'new')); await u.step(1); await u.text(c, '隔离演示')
  await u.field('name', 'input', name); await u.field('when', 'select', 'event'); await u.field('when.source', 'select', '$new')
  await u.field('source.id', 'input', source); await u.field('source.name', 'input', '夹具 HTTP 来源'); await u.field('when.types', 'textarea', type)
  await u.text(c, `匹配：${name}`); await u.act('next'); await u.step(2)
  await u.field('to', 'select', '$new'); await u.field('agent.id', 'input', agent); await u.field('agent.name', 'input', '夹具 Agent')
  await u.field('agent.worker', 'input', 'fixture-pc'); await u.field('agent.use', 'input', 'command')
  for (const [i, value] of argv.entries()) { await u.click(u.fieldSel('agent.command', 'button'), '添加参数'); await u.field('agent.command', 'input', value, i) }
  await u.act('next'); await u.step(3); await u.field('cwd', 'input', f.cwd)
  // 此处 close 会 flush；重新从 Studio 顶栏打开，不从脚本注入草稿或 React state。
  await u.act('close'); await u.click(chainStart('resume')); await u.step(3)
  assert.equal(await u.call(s => document.querySelector(s)?.value, u.fieldSel('cwd', 'input')), f.cwd)
  const disk = (await readJson(f.draftPath)).draft; assert.equal(disk.step, 3); assert.deepEqual(JSON.parse(disk.json).agents[agent].command, argv)
  assert.equal(await readFile(f.rulesPath, 'utf8'), before); console.log(`通过 (${seconds(start)})：来源、Agent 逐参登记、目录，退出重开第 3 步；中台规则未变。`)
  await u.act('next'); await u.step(4); await u.field('prompt', 'textarea', '只检查仓库并汇报。'); await u.act('next'); await u.step(5)
  await u.field('tell', 'select', 'always'); await u.field('parallel', 'input', '2'); await u.click(u.fieldSel('resume', 'button')); await u.click(u.fieldSel('verify.enabled', 'button'))
  await u.click(u.fieldSel('verify.commands', 'button'), '添加验证命令'); await u.field('verify.commands', 'textarea', verify[0])
  await u.act('json'); const original = JSON.parse(await u.call(s => document.querySelector(s).value, raw))
  await u.fill(raw, '{ invalid JSON'); await u.act('json'); await u.query(`${c} [role="alert"]`); await u.query(raw)
  assert.equal(await u.call(s => document.querySelector(s)?.value, raw), '{ invalid JSON')
  await u.act('close'); await u.click(chainStart('resume')); await u.query(raw)
  assert.equal(await u.call(s => document.querySelector(s)?.value, raw), '{ invalid JSON', '坏 JSON 也能重开')
  const restored = structuredClone(original), prompt = '从 JSON 编辑：检查仓库并发送简要报告。'; restored.rules[0].prompt = prompt; restored.rules[0].cwd = './不合法'
  await u.fill(raw, json(restored, null, 2)); await u.act('check'); await u.step(3)
  const marked = await u.call(s => { const d = document.querySelector(s); return d && { focused: d.contains(document.activeElement), outline: getComputedStyle(d).outlineStyle } }, `${c} [data-chain-field="cwd"]`)
  assert.ok(marked?.focused && marked.outline === 'solid', '定位第 3 步，聚焦并高亮 cwd（不是只显示一条错误）')
  assert.equal(await readFile(f.rulesPath, 'utf8'), before); await u.field('cwd', 'input', f.cwd); await u.act('next'); await u.step(4)
  assert.equal(await u.call(s => document.querySelector(s)?.value, u.fieldSel('prompt', 'textarea')), prompt)
  await u.act('next'); await u.step(5); await u.act('check'); await u.text(c, '结构校验通过')
  // 保持标准的宽屏审查；短视口/首次空配置在新的独立进程中跑，绝不覆盖这里的夹具。
  const tasks = await taskIds(u); await u.act('review'); const checked = await acknowledgeChainPages(cdp, u)
  assert.ok(checked.lines.some(l => l.includes(json(argv))) && checked.lines.some(l => l.includes(json(verify[0]))), '必须逐页看到完整 argv 和验证命令')
  assert.equal(await readFile(f.rulesPath, 'utf8'), before); await pointer(cdp).click(chainAction('save'))
  await u.text(c, '隔离演示 · 链路已保存'); await until('成功清稿', async () => (await readJson(f.draftPath)).draft === null)
  await assertNoTrial(u, tasks)
  const output = await readJson(f.rulesPath), latestRule = output.rules.at(-1)
  assert.deepEqual(output.rules.slice(0, -1), old.rules); assert.deepEqual(output.agents[agent].command, argv); assert.equal(output.sources[source].name, '夹具 HTTP 来源')
  assert.deepEqual({ name: latestRule.name, when: latestRule.when, cwd: latestRule.cwd, to: latestRule.to, prompt: latestRule.prompt, tell: latestRule.tell, parallel: latestRule.parallel, resume: latestRule.resume },
    { name, when: { source, types: [type] }, cwd: f.cwd, to: agent, prompt, tell: 'always', parallel: 2, resume: true })
  assert.ok(!json(output).includes(verify[0])); const localVerify = await u.call(key => window.island.superVerifyGet(key), name); assert.equal(localVerify.enabled, true); assert.deepEqual(localVerify.commands, verify)
  const backups = (await readdir(f.hub)).filter(x => /^rules\..+\.bak$/.test(x)); assert.equal(backups.length, 1); assert.equal(await readFile(join(f.hub, backups[0]), 'utf8'), before)
  console.log(`通过 (${seconds(start)})：JSON 双向与坏稿恢复、字段定位修正、宽屏分页审查、原子写入、唯一备份及岛侧验证。`)
  await u.act('run'); await u.text(c, '确认试跑这一轮'); assert.ok(!(await u.call(s => document.querySelector(s).innerText, c)).includes('演示回执 · 试跑'))
  await u.act('run'); await u.text(c, `演示回执 · 试跑「${name}」`); await u.act('emit'); await u.text(c, '确认模拟发送'); await u.act('emit'); await u.text(c, `演示回执 · 事件 ${source} / ${type}`)
  assert.ok(!(await readdir(join(f.profile, 'super'))).some(n => n.includes('source-key'))); assert.ok(!(await readdir(f.hub)).includes('secrets.env'))
  await u.act('close'); console.log(`通过 (${seconds(start)})：显式两步试跑/发送，仅模拟回执、未签发密钥。`)
  if (f.mode === 'demo') await auditProfile(f, cdp, u)
  await u.click(studioBtn, '关闭')
  if (f.mode === 'demo') {
    const beforeUnrouted = await readJson(f.rulesPath)
    await u.click('#main-tab-panel button', '系统问题', true); await u.query('[data-unrouted-event]')
    const [s, t] = (await u.call(() => document.querySelector('[data-unrouted-event] span').textContent)).split(' · ')
    assert.deepEqual([s, t], ['shop', 'stock.low'], '应使用演示 provider 的未路由业务事件，而不是捏造 UI 数据')
    await u.click('[data-unrouted-event] button', '建规则接住它'); await u.step(1); await u.act('json'); await u.query(raw)
    const seeded = JSON.parse(await u.call(s => document.querySelector(s).value, raw)); assert.deepEqual(seeded.rules[0].when, { source: s, types: [t] }); assert.deepEqual(await readJson(f.rulesPath), beforeUnrouted)
    await u.act('discard'); await u.act('discard'); await until('未路由入口草稿清除', async () => (await readJson(f.draftPath)).draft === null)
    console.log('通过：真实系统问题行 → 未路由来源/类型预填；不发送、不改变已保存规则。')
  }
  console.log(`${f.mode} 五步审计完成，自动化交互耗时 ${seconds(start)}；不含真人学习成本。`)
}

function killTree(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode) return
  const result = spawnSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32/taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { encoding: 'utf8', windowsHide: true, timeout: 10000 })
  // 子进程可能在 exitCode 检查和 taskkill 之间已退出（128）。仅确认 PID 已不存在才视为清理完成。
  if (!result.error && result.status === 128) {
    try { process.kill(child.pid, 0) } catch (e) { if (e.code === 'ESRCH') return }
  }
  if (result.error || result.status !== 0) throw Error(`无法清理本次 Electron 进程树（PID ${child.pid}）：${result.error?.message || result.status}`)
}
let interrupted = false
function stop() {
  interrupted = true; process.exitCode = 130
  try { if (active) { killTree(active); active = undefined } } catch (e) { console.error(e.message) }
}
async function run(mode) {
  if (process.platform !== 'win32') throw Error('该审计用于 Windows Electron 桌面应用')
  // 旧构建不能用来测试隔离保障。退出，不自动构建；实际文件与 provider 仍需运行时再次核对。
  await Promise.all([access(electron), access(page)])
  const built = await readFile(main, 'utf8'); assert.ok(built.includes('隔离模式不运行 CLI') && built.includes('演示或审计实例不安装真实 hooks'), '缺少隔离护栏：请先统一构建，不启动旧产物')
  const f = await fixture(mode), start = performance.now(); let cdp, failure
  try {
    if (interrupted) throw Error('用户中止')
    const state = {}, child = spawn(electron, [root, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${f.profile}`, '--disable-background-networking'], { cwd: root, env: f.env, stdio: 'ignore', windowsHide: true })
    active = child; child.once('error', e => { state.error = e })
    console.log(`隔离审计 ${mode}；userData=${f.profile}；hub=${f.hub}；bridge=${f.env.AIISLAND_BRIDGE_FILE}`)
    cdp = await connect(f, child, state); if (mode === 'narrow') await auditNarrow(f, cdp); else await audit(f, cdp)
  } catch (e) { failure = e }
  finally {
    const errors = []; if (failure) errors.push(failure)
    // 先让本次隔离实例自行退出并收好子进程；仍运行才用 taskkill /T 兜底。
    if (cdp && active && active.exitCode === null && !active.signalCode) {
      await cdp.eval('window.island.quitApp(); true').catch(() => {})
      for (let i = 0; i < 30 && active.exitCode === null && !active.signalCode; i++) await delay(100)
    }
    try { cdp?.close() } catch (e) { errors.push(e) }
    try { killTree(active) } catch (e) { errors.push(e) } finally { active = undefined }
    try { await rm(f.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 }) } catch (e) { errors.push(e) }
    if (errors.length === 1) throw errors[0]
    if (errors.length) throw new AggregateError(errors, '审计与清理错误，保留所有原因')
  }
  console.log(`${mode} 包含冷启动与进程树清理总耗时 ${seconds(start)}。`)
}
function profileSelfTest() {
  // 使用可直接核对的 UI 文本，不 mock 产品、也不借产品摘要函数算出“期望”。
  const rules = { sources: { github: { name: 'GitHub', adapter: 'github' } }, agents: { a: { use: 'command', command: ['fixture.exe', 'a b'] } },
    rules: [{ name: '甲', when: { cron: '0 9 * * *' }, to: 'a', prompt: '完整末项' }] }
  const side = { trust: { '甲': 'auto' }, verifyConfigs: { '甲': { enabled: false, commands: ['第 1 条', '第 2 条'] } } }
  const rows = ['来源「github」 · sources.github：{"name":"GitHub","adapter":"github"}', 'Agent「a」 · agents.a：{"use":"command"}', 'Agent「a」 · agents.a.command：["fixture.exe","a b"]',
    '规则「甲」 → a · rules[0]：{"name":"甲","when":{"cron":"0 9 * * *"},"to":"a"}', '规则「甲」 → a · rules[0].prompt："完整末项"']
  const reviewed = [...rows, '验证门「甲」 · 停用 · 单条 120000 ms · side.verifyConfigs["甲"].commands[0]："第 1 条"',
    '验证门「甲」 · 停用 · 单条 120000 ms · side.verifyConfigs["甲"].commands[1]："第 2 条"', '信任全部置为 L1（suggest）：["甲"]']
  assertReviewContents(rows, rules); assertReviewContents(reviewed, rules, side)
  assert.throws(() => assertReviewContents(rows.slice(0, -1), rules), /不可省略/)
  assert.throws(() => assertReviewContents(rows.map(s => s.replace('a b', 'a…')), rules), /不可省略/)
  assert.throws(() => assertReviewContents(reviewed.filter(s => !s.includes('第 2 条')), rules, side), /完整验证命令/)
  const bundle = { version: 1, rules, side }; assertPortableExport(bundle)
  for (const injected of [{ budget: { tripped: {} } }, { sourceKeys: {} }, { freezeAck: [] }]) assert.throws(() => assertPortableExport({ ...bundle, side: { ...side, ...injected } }))
  assert.throws(() => assertPortableExport({ ...bundle, rules: { ...rules, askFirst: [journalCanary] } }), /不应包含/)
  assert.throws(() => assertPortableExport({ ...bundle, rules: { ...rules, sources: { github: { password: 'fixture' } } } }), /意外携带字段/)
}
async function selfTest() {
  profileSelfTest()
  for (const mode of ['fresh', 'demo', 'narrow']) {
    const f = await fixture(mode)
    try {
      for (const key of ['AGENT_AUTOLOOP_HOME', 'AIISLAND_AUDIT_USER_DATA', 'AIISLAND_AUDIT_EXPORT_DIR', 'AIISLAND_BRIDGE_FILE', 'HOME', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR']) assert.ok(f.env[key].startsWith(f.dir + (process.platform === 'win32' ? '\\' : '/')), `${key} 必须隔离`)
      assert.ok(!('ELECTRON_RUN_AS_NODE' in f.env)); assert.equal(f.env.AIISLAND_SKIP_HOOKS, '1'); assert.equal(f.env.AIISLAND_DEMO_SUPER, '1')
      if (mode !== 'demo') assert.deepEqual(await readJson(f.rulesPath), blank); else await assert.rejects(access(f.rulesPath), { code: 'ENOENT' })
      await assert.rejects(access(f.draftPath), { code: 'ENOENT' }); assert.deepEqual(await readdir(f.exportsDir), []); assert.equal(f.env.AIISLAND_AUDIT_EXPORT_DIR, f.exportsDir)
      const settings = await readJson(join(f.profile, 'config.json')); assert.equal(settings.superAgent.ownerKey, mode === 'demo' ? ownerCanary : '')
      assert.equal(settings.settings.largeSize, mode !== 'narrow'); if (mode === 'narrow') assert.ok(settings.islandWidth >= 380 && settings.islandWidth <= 480)
    } finally { await rm(f.dir, { recursive: true, force: true }) }
  }
  console.log('自检通过：宽屏空白、演示和标准窄岛三套夹具独立；无预置草稿。Profile 审计尺能发现漏行、截断参数、缺失验证命令与泄漏的运行态。未启动 Electron。')
}
if (args[0] === '--help') console.log('node scripts/audit-super-chain.mjs [--fresh | --demo | --both | --narrow | --narrow-screenshot | --self-test]；默认 --fresh=宽屏空白 + 独立窄屏；--both=宽屏空白/演示 + 窄屏；--narrow-screenshot=窄屏通过后保留隔离截图到临时目录。仅运行已统一构建的 Windows 产物。')
else if (args[0] === '--self-test') await selfTest()
else {
  const modes = args[0] === '--both' ? ['fresh', 'demo', 'narrow'] : args[0] === '--demo' ? ['demo'] : ['--narrow', '--narrow-screenshot'].includes(args[0]) ? ['narrow'] : ['fresh', 'narrow']
  process.once('SIGINT', stop); process.once('SIGTERM', stop)
  try { for (const mode of modes) { if (interrupted) throw Error('用户中止'); await run(mode) } }
  finally { process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop) }
}
