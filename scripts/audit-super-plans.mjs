// 循环分区 · 计划库与计划图 Inspector 隔离审计（零模型/零真实中台）。
// 覆盖：计划入库 → 部署标记 → 规则绑定 → 计划库展示 → 展开计划图 → 点节点看执行器/参数/证据/边条件
// → Provider 能力行显式标注“无节点检查点 / 无多 Agent 交接”。
// 用法：npm run build && node scripts/audit-super-plans.mjs [截图输出目录]
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = process.cwd()
const profile = mkdtempSync(join(tmpdir(), 'aiisland-super-plans-'))
const outDir = process.argv[2] ? resolve(process.argv[2]) : join(profile, 'shots')
mkdirSync(outDir, { recursive: true })
const port = 9394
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

const plan = {
  schemaVersion: 1,
  id: 'nightly-report',
  revision: 1,
  title: '夜间报告流水线',
  intent: {
    goal: '每天汇总仓库变更并生成报告',
    constraints: ['只读仓库', '不自动外发'],
    exclusions: [],
    successCriteria: ['报告文件存在且非空']
  },
  graph: {
    nodes: [
      { id: 'trigger', label: '定时触发', kind: 'trigger', params: { when: { every: '1h' } }, evidence: [] },
      {
        id: 'agent', label: '生成报告', kind: 'agent',
        executor: { runtimeId: 'autoloop', agentId: 'reader' },
        params: {
          rule: {
            name: '夜间报告', when: { every: '1h' }, to: 'reader', cwd: '~/reports',
            prompt: '汇总最近一小时的仓库变更，写入 report.md'
          }
        },
        evidence: ['stdout', 'rule-result']
      },
      {
        id: 'eval', label: '验收产物', kind: 'evaluator',
        params: { verify: { enabled: true, commands: ['test -s report.md'], artifacts: ['report.md'] } },
        evidence: ['command', 'artifact']
      },
      { id: 'out', label: '完成', kind: 'output', params: {}, evidence: [] }
    ],
    edges: [
      { id: 'e1', from: 'trigger', to: 'agent' },
      { id: 'e2', from: 'agent', to: 'eval' },
      { id: 'e3', from: 'eval', to: 'out' }
    ],
    entry: ['trigger'],
    exit: ['out']
  },
  policy: { trust: 'suggest', approval: 'dangerous', failureMode: 'stop' },
  evaluation: { checks: [{ id: 'c1', kind: 'artifact', target: 'report.md' }], humanAcceptance: 'optional' },
  provenance: { createdBy: 'user', createdAt: Date.now() },
  compiledArtifacts: []
}

const ensureIslandOpen = async (evaluate) => {
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { key: String.fromCharCode(96), ctrlKey: true, bubbles: true })); true")
  await sleep(500)
  await evaluate(`[...document.querySelectorAll('[title="贴住 / 取消贴住"]')][0]?.click(); true`)
  await sleep(400)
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

  await evaluate(`(async () => { await window.island.saveState(${JSON.stringify({
    theme: 'control-center',
    islandWidth: 880,
    settings: { largeSize: true, autoConnect: false },
    superAgent: {
      enabled: true, url: '', ownerKey: '', pollMs: 15,
      providers: [{ id: 'office', label: '办公室中台', url: 'http://127.0.0.1:1', key: '', pollMs: 60 }]
    }
  })}); return true })()`)
  await cdp.send('Page.reload', { ignoreCache: true })
  await sleep(1600)
  await ensureIslandOpen(evaluate)

  // 1. 真实 IPC 入库：记录候选 → 标记部署 → 绑定规则
  const seeded = await evaluate(`(async () => {
    const rec = await window.island.superPlanRecord(${JSON.stringify(plan)})
    if (!rec.ok) return { stage: 'record', rec }
    const mark = await window.island.superPlanMark(rec.planId, rec.revision, 'deployed', { ruleNames: ['夜间报告'] })
    if (!mark.ok) return { stage: 'mark', mark }
    const bind = await window.island.superPlanBind(rec.planId, rec.revision, rec.hash, '夜间报告')
    if (!bind.ok) return { stage: 'bind', bind }
    return { stage: 'ok', rec }
  })()`)
  check(seeded?.stage === 'ok', '计划入库 + 部署标记 + 规则绑定（真实 IPC）', JSON.stringify(seeded).slice(0, 160))

  // 2. 重新加载让计划库重新读取，再进循环 → 规则分段
  await cdp.send('Page.reload', { ignoreCache: true })
  await sleep(1600)
  await ensureIslandOpen(evaluate)
  const tabOk = await evaluate(`(() => { const t=[...document.querySelectorAll('[role="tab"][data-main-tab]')].find(x=>x.textContent.trim().startsWith('循环')); t?.click(); return Boolean(t) })()`)
  check(tabOk, '进入循环分区')
  await sleep(700)
  const segOk = await evaluate(`(() => {
    const b=[...document.querySelectorAll('#main-tab-panel button')].find(x=>(x.textContent||'').trim()==='规则')
    b?.click(); return Boolean(b)
  })()`)
  check(segOk, '切到「规则」分段')
  await sleep(800)
  const cfgOpened = await evaluate(`(() => {
    const b=[...document.querySelectorAll('#main-tab-panel button')].find(x=>(x.getAttribute('title')||'').includes('只配置中台连接'))
    b?.click(); return Boolean(b)
  })()`)
  check(cfgOpened, '展开连接配置（Provider 能力区）')
  await sleep(600)

  const panelText = async () => evaluate(`(document.querySelector('#main-tab-panel')?.innerText || '')`)
  const t1 = await panelText()
  check(/计划库/.test(t1) && /夜间报告流水线/.test(t1), '计划库显示计划标题')
  check(/已部署/.test(t1) && /r1/.test(t1), '计划版本状态：已部署 r1')
  check(/绑定规则：夜间报告（r1）/.test(t1), '规则绑定可见', (t1.match(/绑定规则：[^\n]*/) || [''])[0])
  check(/无节点检查点/.test(t1) && /无多 Agent 交接/.test(t1), 'Provider 能力行如实标注检查点/交接边界')
  // 收起连接配置，让计划库回到首屏再截图
  await evaluate(`(() => {
    const b=[...document.querySelectorAll('#main-tab-panel button')].find(x=>(x.textContent||'').trim()==='收起')
    b?.click(); return Boolean(b)
  })()`)
  await sleep(500)
  await evaluate(`(() => { const el=[...document.querySelectorAll('#main-tab-panel span')].find(x=>(x.textContent||'').trim()==='计划库'); el?.scrollIntoView({ block: 'center' }); return Boolean(el) })()`)
  await sleep(300)
  await shot('01-plan-library.png')

  // 3. 展开计划图 + 点执行节点 → Inspector
  const opened = await evaluate(`(() => {
    const b=[...document.querySelectorAll('#main-tab-panel button')].find(x=>(x.textContent||'').trim()==='看计划图')
    b?.click(); return Boolean(b)
  })()`)
  check(opened, '展开计划图')
  await sleep(600)
  check(await evaluate(`Boolean(document.querySelector('#main-tab-panel svg'))`), '计划图 SVG 已渲染')
  const clicked = await evaluate(`(() => {
    const g=[...document.querySelectorAll('#main-tab-panel svg g')].find((x) => (x.querySelector('title')?.textContent || '').startsWith('生成报告 · 执行'))
    g?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    return Boolean(g)
  })()`)
  check(clicked, '点击「生成报告」执行节点')
  await sleep(500)
  const t2 = await panelText()
  check(/执行器：/.test(t2) && /autoloop \/ reader/.test(t2), 'Inspector 显示执行器 autoloop / reader')
  check(/证据：/.test(t2) && /stdout/.test(t2), 'Inspector 显示证据要求')
  check(/"prompt": "汇总最近一小时的仓库变更，写入 report.md"/.test(t2), 'Inspector 显示结构化参数')
  check(/←/.test(t2) && /→/.test(t2) && /总是/.test(t2), 'Inspector 显示进出边条件')
  // 滚到 Inspector（只滚内部滚动容器，避免把固定定位的面板滚出视口）
  await evaluate(`(() => {
    const pre=[...document.querySelectorAll('#main-tab-panel pre')].find((x)=>/执行器|prompt/.test(x.textContent||''))
    if (!pre) return null
    let p=pre.parentElement
    while (p && p !== document.body) {
      const st=getComputedStyle(p)
      if (/(auto|scroll)/.test(st.overflowY) && p.scrollHeight > p.clientHeight) {
        p.scrollTop += pre.getBoundingClientRect().top - p.getBoundingClientRect().top - 140
        return p.scrollTop
      }
      p=p.parentElement
    }
    return null
  })()`)
  await sleep(300)
  await shot('02-plan-inspector.png')

  // 4. 不支持的节点类型必须被明确标注（用同一计划图渲染一个 handoff 节点不现实；
  //    这里验证编译器诊断作为执行器边界的真相源）
  const support = await evaluate(`(async () => {
    const bad = ${JSON.stringify({ ...plan, id: 'bad-handoff', revision: 1, title: '交接计划' })}
    bad.graph = JSON.parse(JSON.stringify(bad.graph))
    bad.graph.nodes.push({ id: 'handoff', label: '交接给复核代理', kind: 'handoff', params: {}, evidence: [] })
    bad.graph.edges.push({ id: 'e4', from: 'agent', to: 'handoff' }, { id: 'e5', from: 'handoff', to: 'eval' })
    const r = await window.island.superPlanRecord(bad)
    return r
  })()`)
  check(support?.ok === false && /handoff|暂不支持/.test(String(support?.error || '')), 'handoff 计划被编译闸明确拒绝', String(support?.error || '').slice(0, 120))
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
  console.log('\n✓ 计划库与计划图 Inspector 审计全部通过')
}
