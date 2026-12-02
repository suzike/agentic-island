// 通用事件格式化 · 隔离 UI 审计：任意 JSON → type/subject 填入发射面板。
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = process.cwd()
// 审计跑 out/ 产物：源码比构建新时必须停下，避免把旧构建的失败误判成产品问题。
const bundle = join(root, 'out', 'main', 'index.js')
const sources = ['src/main/super/ingress-server.ts', 'src/main/super/source-format-store.ts', 'src/main/super/emit.ts', 'src/main/net-header-safety.ts', 'src/renderer/src/components/SuperSourceEmit.tsx', 'src/renderer/src/components/SuperConfigStudio.tsx', 'src/renderer/src/components/SuperSourceKeys.tsx', 'src/renderer/src/logic/super-format-draft.ts']
if (!existsSync(bundle)) { console.error('缺少 out/ 构建产物；先运行 npm run build'); process.exit(1) }
const newest = Math.max(...sources.map((file) => statSync(join(root, file)).mtimeMs))
if (statSync(bundle).mtimeMs < newest) { console.error('out/ 比源码旧；先运行 npm run build 再审计'); process.exit(1) }
const profile = mkdtempSync(join(tmpdir(), 'aiisland-event-format-'))
const outDir = process.argv[2] ? resolve(process.argv[2]) : join(profile, 'shots')
mkdirSync(outDir, { recursive: true })
const port = 9418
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
    HOME: profile,
    USERPROFILE: profile
  },
  stdio: 'ignore',
  windowsHide: false
})

class Cdp {
  constructor(url) { this.seq = 0; this.pending = new Map(); this.ws = new WebSocket(url) }
  async open() {
    await new Promise((res, rej) => { this.ws.addEventListener('open', res, { once: true }); this.ws.addEventListener('error', rej, { once: true }) })
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data)); const w = this.pending.get(m.id); if (!w) return
      this.pending.delete(m.id); m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result)
    })
  }
  send(method, params = {}) { const id = ++this.seq; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })) }) }
  close() { this.ws.close() }
}

async function waitTarget() {
  for (let i = 0; i < 100; i += 1) {
    try {
      const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())
      const t = list.find((x) => x.type === 'page' && x.title === 'Agentic-Island')
      if (t) return t
    } catch { /* 未就绪 */ }
    await sleep(250)
  }
  throw new Error('找不到渲染页面')
}

let cdp
const results = []
const check = (ok, label, detail = '') => { results.push({ ok, label }); console.log(`${ok ? '✓' : '❌'} ${label}${detail ? ` — ${detail}` : ''}`) }

try {
  const target = await waitTarget()
  cdp = new Cdp(target.webSocketDebuggerUrl); await cdp.open()
  await cdp.send('Runtime.enable'); await cdp.send('Page.enable')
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
  const setValue = async (selectorExpr, value) => evaluate(`(() => {
    const el=${selectorExpr}; if(!el) return false
    const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto,'value').set.call(el, ${JSON.stringify(value)})
    el.dispatchEvent(new Event('input',{bubbles:true})); return true
  })()`)
  const shot = async (name) => {
    const s = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false })
    const { writeFile } = await import('node:fs/promises')
    const file = join(outDir, name); await writeFile(file, Buffer.from(s.data, 'base64')); console.log('saved', file)
  }

  await evaluate(`(async () => { await window.island.saveState(${JSON.stringify({ theme: 'control-center', islandWidth: 880, settings: { largeSize: true, autoConnect: false }, superAgent: { enabled: true, url: '', ownerKey: '', pollMs: 15 } })}); return true })()`)
  await cdp.send('Page.reload', { ignoreCache: true }); await sleep(1600)
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { key: String.fromCharCode(96), ctrlKey: true, bubbles: true })); true")
  await sleep(500)
  await evaluate(`[...document.querySelectorAll('[title="贴住 / 取消贴住"]')][0]?.click(); true`)
  await sleep(400)
  await evaluate(`(() => { const t=[...document.querySelectorAll('[role="tab"][data-main-tab]')].find(x=>x.textContent.trim().startsWith('循环')); t?.click(); return Boolean(t) })()`)
  await sleep(700)
  const sourceNode = await evaluate(`(() => { const b=[...document.querySelectorAll('button[title]')].find(x=>(x.getAttribute('title')||'').startsWith('来源 · ')); b?.click(); return Boolean(b) })()`)
  check(sourceNode, '从流水线进入事件来源')
  await waitFor(`Boolean(document.querySelector('[data-config-studio]'))`, '编排工作台')
  await sleep(600)
  const openShop = await evaluate(`(() => {
    const card=[...document.querySelectorAll('[data-config-studio] .sp-entry')].find(x=>(x.textContent||'').includes('业务系统'))
    const b=card?.querySelector('button')
    b?.click(); return Boolean(b)
  })()`)
  check(openShop, '展开业务系统来源卡')
  await waitFor(`[...document.querySelectorAll('[data-config-studio] button')].some(x=>(x.textContent||'').trim()==='从原始事件格式化')`, '事件格式化入口')
  check(await evaluate(`(() => { const b=[...document.querySelectorAll('[data-config-studio] button')].find(x=>(x.textContent||'').trim()==='从原始事件格式化'); b?.click(); return Boolean(b) })()`), '展开事件格式化面板')
  await waitFor(`Boolean(document.querySelector('textarea[aria-label="原始事件 JSON"]'))`, '原始 JSON 输入')
  const raw = JSON.stringify({ event: { type: 'order.paid', id: '#1287', event_id: 'evt-1001' } })
  check(await setValue(`document.querySelector('textarea[aria-label="原始事件 JSON"]')`, raw), '粘贴任意来源 JSON')
  check(await setValue(`[...document.querySelectorAll('[data-config-studio] input')].find(x=>(x.getAttribute('placeholder')||'').startsWith('type 路径'))`, 'event.type'), '填 type 路径')
  check(await setValue(`[...document.querySelectorAll('[data-config-studio] input')].find(x=>(x.getAttribute('placeholder')||'').startsWith('subject 路径'))`, 'event.id'), '填 subject 路径')
  check(await setValue(`[...document.querySelectorAll('[data-config-studio] input')].find(x=>(x.getAttribute('placeholder')||'').startsWith('事件 id 路径'))`, 'event.event_id'), '填事件 id 路径')
  const formatted = await evaluate(`(() => { const b=[...document.querySelectorAll('[data-config-studio] button')].find(x=>(x.textContent||'').trim()==='格式化填入'); b?.click(); return Boolean(b) })()`)
  check(formatted, '点击格式化填入')
  await sleep(300)
  const values = await evaluate(`(() => {
    const inputs=[...document.querySelectorAll('[data-config-studio] input')]
    return {
      type: inputs.find(x=>(x.getAttribute('placeholder')||'').startsWith('事件类型'))?.value,
      subject: inputs.find(x=>(x.getAttribute('placeholder')||'').startsWith('对象编号'))?.value,
      text: document.querySelector('[data-config-studio]')?.innerText || ''
    }
  })()`)
  check(values?.type === 'order.paid' && values?.subject === '#1287', '格式化结果填入 type/subject', `${values?.type} / ${values?.subject}`)
  check(/已填入：type=order\.paid/.test(values?.text || ''), '面板给出已填入回执')
  check(await evaluate(`(() => { const b=[...document.querySelectorAll('[data-config-studio] button')].find(x=>(x.textContent||'').trim()==='格式化并预演'); b?.click(); return Boolean(b) })()`), '点击格式化并预演')
  await waitFor(`/离线预演：shop · order\\.paid/.test(document.querySelector('[data-config-studio]')?.innerText||'')`, '预演结果')
  check(true, '粘贴 JSON 后直接预演当前规则')
  check(/订单跟进/.test(await evaluate(`document.querySelector('[data-config-studio]')?.innerText||''`)), '预演命中订单跟进规则')
  check(await setValue(`[...document.querySelectorAll('[data-config-studio] input')].find(x=>(x.getAttribute('placeholder')||'').startsWith('type 路径'))`, 'no.such.path'), '故意改成不存在的样例路径')
  check(await evaluate(`(() => { const b=[...document.querySelectorAll('[data-config-studio] button')].find(x=>(x.textContent||'').trim()==='保存为入站映射'); b?.click(); return Boolean(b) })()`), '点击保存错误映射')
  await waitFor(`/样例校验未通过/.test(document.querySelector('[data-config-studio]')?.innerText||'')`, '保存前样例校验拦截')
  check(true, '错误映射在保存前被样例校验拦下')
  check(/入站映射有未保存改动/.test(await evaluate(`document.querySelector('[data-config-studio]')?.innerText||''`)), '映射表单未保存改动进入工作台警示')
  check(await setValue(`[...document.querySelectorAll('[data-config-studio] input')].find(x=>(x.getAttribute('placeholder')||'').startsWith('type 路径'))`, 'event.type'), '恢复正确路径')
  check(await evaluate(`(() => { const b=[...document.querySelectorAll('[data-config-studio] button')].find(x=>(x.textContent||'').trim()==='保存为入站映射'); b?.click(); return Boolean(b) })()`), '保存入站映射')
  await waitFor(`/入站映射已保存/.test(document.querySelector('[data-config-studio]')?.innerText||'')`, '映射保存回执')
  await waitFor(`/入站映射已配置/.test(document.querySelector('[data-config-studio]')?.innerText||'')`, '来源卡显示入站映射已配置')
  const savedMapping = await evaluate(`(async () => (await window.island.superSourceFormatGet('shop')).mapping)()`)
  check(savedMapping?.idPath === 'event.event_id' && savedMapping?.typePath === 'event.type' && savedMapping?.subjectPath === 'event.id', '映射含 type/subject/事件 id 三条路径')
  // 切走再回来会让来源卡重新挂载；折叠态摘要必须自己读库，不能依赖展开后才挂载的格式化面板。
  const nav = (label) => `(() => { const b=[...document.querySelectorAll('[data-config-studio] button')].find(x=>(x.textContent||'').trim()==='${label}'); b?.click(); return Boolean(b) })()`
  check(await evaluate(nav('全局')), '切到全局分区')
  check(await evaluate(nav('事件来源')), '切回事件来源')
  await waitFor(`[...document.querySelectorAll('[data-config-studio] .sp-entry')].some(x=>(x.textContent||'').includes('业务系统') && (x.textContent||'').includes('入站映射已配置'))`, '折叠态来源卡自行显示映射状态')
  check(true, '重挂载后折叠态仍显示入站映射已配置')
  check(await evaluate(`(() => { const card=[...document.querySelectorAll('[data-config-studio] .sp-entry')].find(x=>(x.textContent||'').includes('业务系统')); card?.querySelector('button')?.click(); return Boolean(card) })()`), '重新展开业务系统来源卡')
  check(await evaluate(`(() => { const b=[...document.querySelectorAll('[data-config-studio] button')].find(x=>(x.textContent||'').trim()==='从原始事件格式化'); b?.click(); return Boolean(b) })()`), '重新展开事件格式化面板')
  await waitFor(`Boolean(document.querySelector('textarea[aria-label="原始事件 JSON"]'))`, '格式化面板重新挂载')
  check(await setValue(`document.querySelector('textarea[aria-label="原始事件 JSON"]')`, raw), '重新填入示例 JSON')
  const pathInput = `[...document.querySelectorAll('[data-config-studio] input')].find(x=>(x.getAttribute('placeholder')||'').startsWith('type 路径'))`
  check(await setValue(pathInput, 'event.kind'), '编辑未保存的映射路径')
  await sleep(150)
  check(await evaluate(`(() => { const card=[...document.querySelectorAll('[data-config-studio] .sp-entry')].find(x=>(x.textContent||'').includes('业务系统')); card?.querySelector('button')?.click(); return Boolean(card) })()`), '折叠来源卡')
  await sleep(200)
  check(await evaluate(`(() => { const card=[...document.querySelectorAll('[data-config-studio] .sp-entry')].find(x=>(x.textContent||'').includes('业务系统')); card?.querySelector('button')?.click(); return Boolean(card) })()`), '重新展开来源卡')
  await sleep(200)
  check(await evaluate(`(() => { const b=[...document.querySelectorAll('[data-config-studio] button')].find(x=>(x.textContent||'').trim()==='从原始事件格式化'); b?.click(); return Boolean(b) })()`), '重新展开格式化面板（保留草稿）')
  await waitFor(`Boolean(document.querySelector('textarea[aria-label="原始事件 JSON"]'))`, '格式化面板恢复')
  check(await evaluate(`(${pathInput})?.value`) === 'event.kind', '折叠/重开后未保存的映射编辑仍在')
  check(/入站映射有未保存改动/.test(await evaluate(`document.querySelector('[data-config-studio]')?.innerText||''`)), '未保存映射仍触发工作台警示')
  check(await setValue(pathInput, 'event.type'), '恢复映射路径')
  await waitFor(`!/入站映射有未保存改动/.test(document.querySelector('[data-config-studio]')?.innerText||'')`, '恢复后未保存警示消失')
  check(await setValue(`document.querySelector('textarea[aria-label="原始事件 JSON"]')`, raw), '重新填入示例 JSON（截图）')
  const ingress = await evaluate(`(async () => {
    const rules = await window.island.superRulesRead()
    const source = Object.keys(rules.rules?.sources || {}).find((id) => id === 'shop') || Object.keys(rules.rules?.sources || {})[0]
    const status = await window.island.superIngressStatus()
    const made = await window.island.superSourceKeyNew(source, true)
    const reveal = await window.island.superSourceKeyReveal(source, true)
    return { source, status, made, key: reveal.key }
  })()`)
  check(!!ingress?.source && ingress.status?.running && !!ingress.status?.base, '入站口已启动并给出本机地址', `${ingress?.status?.base} / ${ingress?.source}`)
  check(ingress?.made?.ok === true && typeof ingress?.key === 'string' && ingress.key.length > 20, '来源密钥可用于入站鉴权')
  check(await evaluate(`(() => { const b=[...document.querySelectorAll('[data-config-studio] button')].find(x=>(x.textContent||'').trim()==='刷新状态'); b?.click(); return Boolean(b) })()`), '生成密钥后刷新来源状态')
  await waitFor(`/API 密钥 ✓ · 入站口 ✓/.test(document.querySelector('[data-config-studio]')?.innerText||'')`, '就绪检查全绿')
  const forged = await fetch(`${ingress.status.base}/ingest/${ingress.source}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong-key' }, body: raw
  })
  check(forged.status === 401, '错误密钥被拒绝', `HTTP ${forged.status}`)
  const posted = await fetch(`${ingress.status.base}/ingest/${ingress.source}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ingress.key}` }, body: raw
  })
  const ack = await posted.json()
  check(posted.ok && ack.ok === true && ack.simulated === true && ack.mode === 'mapped' && ack.type === 'order.paid' && ack.subject === '#1287', '原始 JSON 经映射后进入模拟转发', `HTTP ${posted.status} · ${ack.type} / ${ack.subject}`)
  check(await evaluate(`(() => { const b=[...document.querySelectorAll('[data-config-studio] button')].find(x=>(x.textContent||'').trim()==='刷新'); b?.click(); return Boolean(b) })()`), '刷新入站记录')
  await waitFor(`/映射 · order\\.paid \\(#1287\\) · 模拟发送/.test(document.querySelector('[data-config-studio]')?.innerText||'')`, '入站成功记录出现在面板')
  check(true, '入站记录显示映射与转发结果')
  await shot('01-event-format.png')
  // 已保存映射为非默认值，把表单重置成“全默认”后折叠/重开：草稿不能被已保存映射覆盖。
  const subjectInput = `[...document.querySelectorAll('[data-config-studio] input')].find(x=>(x.getAttribute('placeholder')||'').startsWith('subject 路径'))`
  const idInput = `[...document.querySelectorAll('[data-config-studio] input')].find(x=>(x.getAttribute('placeholder')||'').startsWith('事件 id 路径'))`
  check(await setValue(subjectInput, 'event.event_id'), '保存一个非默认 subject 路径')
  check(await evaluate(`(() => { const b=[...document.querySelectorAll('[data-config-studio] button')].find(x=>(x.textContent||'').trim()==='保存为入站映射'); b?.click(); return Boolean(b) })()`), '保存非默认映射')
  await waitFor(`/入站映射已保存/.test(document.querySelector('[data-config-studio]')?.innerText||'')`, '非默认映射保存回执')
  check(await setValue(subjectInput, 'event.id'), '把 subject 重置为默认值')
  check(await setValue(idInput, ''), '把事件 id 重置为空')
  await sleep(150)
  check(/入站映射有未保存改动/.test(await evaluate(`document.querySelector('[data-config-studio]')?.innerText||''`)), '全默认草稿仍被识别为未保存')
  check(await evaluate(`(() => { const card=[...document.querySelectorAll('[data-config-studio] .sp-entry')].find(x=>(x.textContent||'').includes('业务系统')); card?.querySelector('button')?.click(); return Boolean(card) })()`), '折叠来源卡（全默认草稿）')
  await sleep(200)
  check(await evaluate(`(() => { const card=[...document.querySelectorAll('[data-config-studio] .sp-entry')].find(x=>(x.textContent||'').includes('业务系统')); card?.querySelector('button')?.click(); return Boolean(card) })()`), '重新展开来源卡（全默认草稿）')
  await sleep(200)
  check(await evaluate(`(() => { const b=[...document.querySelectorAll('[data-config-studio] button')].find(x=>(x.textContent||'').trim()==='从原始事件格式化'); b?.click(); return Boolean(b) })()`), '重新展开格式化面板（全默认草稿）')
  await waitFor(`Boolean(document.querySelector('textarea[aria-label="原始事件 JSON"]'))`, '全默认草稿面板恢复')
  check(await evaluate(`(${subjectInput})?.value`) === 'event.id', '全默认草稿没有被已保存映射覆盖')
  check(await setValue(`document.querySelector('textarea[aria-label="原始事件 JSON"]')`, raw), '补回样例 JSON（全默认草稿）')
  const idField = `[...document.querySelectorAll('[data-config-studio] input')].find(x=>(x.getAttribute('placeholder')||'')==='如 github / shop')`
  check(await setValue(idField, 'shop2'), '草稿未保存时尝试改名')
  await sleep(150)
  await evaluate(`(() => { const input=${idField}; input?.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); return true })()`)
  await sleep(200)
  check(/先保存或清除未保存的入站映射编辑/.test(await evaluate(`document.querySelector('[data-config-studio]')?.innerText||''`)), '有未保存映射编辑时阻止改名')
  check(await evaluate(`(async () => { const r = await window.island.superRulesRead(); return Object.keys(r.rules?.sources || {}).includes('shop') })()`), '阻止后规则来源未被改名')
  check(await setValue(idField, 'shop'), '恢复编号输入')
  check(await evaluate(`(() => { const b=[...document.querySelectorAll('[data-config-studio] button')].find(x=>(x.textContent||'').trim()==='保存为入站映射'); b?.click(); return Boolean(b) })()`), '保存重置后的默认映射')
  await waitFor(`/入站映射已保存/.test(document.querySelector('[data-config-studio]')?.innerText||'')`, '默认映射保存回执')
  check(await setValue(`[...document.querySelectorAll('[data-config-studio] input')].find(x=>(x.getAttribute('placeholder')||'')==='如 github / shop')`, 'shop2'), '填写新来源编号')
  await sleep(150)
  await evaluate(`(() => { const input=[...document.querySelectorAll('[data-config-studio] input')].find(x=>(x.getAttribute('placeholder')||'')==='如 github / shop'); input?.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); return true })()`)
  await sleep(300)
  const deferred = await evaluate(`(async () => {
    const old = await window.island.superSourceFormatGet('shop')
    const next = await window.island.superSourceFormatGet('shop2')
    return { old: old.mapping, next: next.mapping }
  })()`)
  check(deferred?.old?.typePath === 'event.type' && !deferred?.next, '规则保存前不迁移映射（放弃改动不会留下半套配置）')
  check(await evaluate(`(() => { const card=[...document.querySelectorAll('[data-config-studio] .sp-entry')].find(x=>(x.textContent||'').includes('业务系统')); card?.querySelector('button')?.click(); return Boolean(card) })()`), '保存前展开新编号来源卡')
  await sleep(200)
  check(await evaluate(`(() => { const b=[...document.querySelectorAll('[data-config-studio] button')].find(x=>(x.textContent||'').trim()==='保存并生效'); if(!b||b.disabled) return false; b.click(); return true })()`), '保存改过来源编号的规则')
  await waitFor(`(async () => { const r = await window.island.superSourceFormatGet('shop2'); return r.mapping?.typePath === 'event.type' })()`, '保存后映射迁移')
  await waitFor(`[...document.querySelectorAll('[data-config-studio] button')].some(x=>(x.textContent||'').trim()==='生成密钥' && !x.disabled)`, '保存后密钥按钮自动可用')
  const committed = await evaluate(`(async () => {
    const next = await window.island.superSourceFormatGet('shop2')
    const old = await window.island.superSourceFormatGet('shop')
    const rules = await window.island.superRulesRead()
    return { next: next.mapping?.typePath, old: old.mapping, saved: Object.keys(rules.rules?.sources || {}) }
  })()`)
  check(committed?.next === 'event.type' && !committed?.old, '保存成功后迁移映射并清理旧编号', `${committed?.next || '无'} / 旧=${committed?.old ? '仍存在' : '已清'}`)
  check(committed?.saved?.includes('shop2') && !committed?.saved?.includes('shop'), '规则文件与新编号一致', (committed?.saved || []).join(','))
  await shot('02-event-format-renamed.png')
} finally {
  try { await Promise.race([cdp?.send('Runtime.evaluate', { expression: 'window.island.quitApp(); true' }), sleep(1000)]) } catch { /* 退出竞态 */ }
  cdp?.close(); await sleep(700)
  if (child.exitCode === null) {
    const { spawnSync } = await import('node:child_process')
    spawnSync('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  }
}

const failed = results.filter((r) => !r.ok).length
if (failed) { console.error(`\n${failed} 项审计断言失败`); process.exitCode = 1 }
else console.log('\n✓ 通用事件格式化 UI 审计全部通过')
