// 一次性探针：隔离实例把「AI 编排」面板各状态截图到指定目录（诊断视觉用，不进 package.json）。
// 用法：先 npm run build，然后
//   node scripts/probe-ai-composer-shot.mjs [输出目录] [--full]
// 默认只截零模型调用的状态：输入态（含「最近 AI 编排」折叠区，经真实 IPC 种两条会话）+ 澄清态
// （本地启发式闸门，零模型）。--full 追加真实链路：跳过澄清 → 本机 claude 无头规划（真实消耗
// token，需本机已装并登录 claude）→ 候选态 → 在向导中打开 → 逐页核对保存 → 结论卡（演示模式
// ruleAction 不派发真实轮次，出「已保存（没有自动试跑）」卡）→ 修订态入口。全程沙箱 userData，
// 规则文件写 demo-autoloop 沙箱，规划工作区在沙箱 userData/super/ai-plan/ 下。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const full = process.argv.includes('--full')
const outDirArg = process.argv.find((a, i) => i >= 2 && !a.startsWith('--'))
const outDir = outDirArg ? resolve(outDirArg) : join(tmpdir(), 'ai-composer-shots')
const electron = process.env.ELECTRON_BIN || join(root, 'node_modules', 'electron', 'dist', 'electron.exe')

const profile = await mkdtemp(join(tmpdir(), 'island-aicomposer-'))
await mkdir(join(profile, 'demo-autoloop'), { recursive: true })
await mkdir(outDir, { recursive: true })
await writeFile(join(profile, 'config.json'), JSON.stringify({ settings: { largeSize: true } }))
const child = spawn(electron, [root, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`], {
  cwd: root,
  env: {
    ...process.env,
    AIISLAND_ALLOW_AUDIT_INSTANCE: '1',
    AIISLAND_AUDIT_USER_DATA: profile,
    AIISLAND_SKIP_HOOKS: '1',
    AIISLAND_DEMO_SUPER: '1',
    HOME: profile, USERPROFILE: profile,
    // 规划基座是本机 claude CLI：凭据目录指向真实 .claude（只读登录态），其余全部留在沙箱
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
  },
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true
})
let hostErr = ''
child.stderr.on('data', (d) => { hostErr += String(d) })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let port = null
for (let i = 0; i < 80 && !port; i++) {
  await sleep(250)
  try { port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]) } catch {}
}
assert.ok(port, 'DevTools 端口未就绪')
const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())
const page = targets.find((t) => t.type === 'page')
assert.ok(page, '找不到渲染页面')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolveOpen, reject) => { ws.addEventListener('open', resolveOpen, { once: true }); ws.addEventListener('error', reject, { once: true }) })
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

const shot = async (name) => {
  for (let i = 0; i < 6; i++) { await evaluate('new Promise(d => requestAnimationFrame(() => requestAnimationFrame(d)))'); await sleep(60) }
  const s = await send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false })
  const file = join(outDir, name)
  await writeFile(file, Buffer.from(s.data, 'base64'))
  console.log('saved', file)
}
const sleepMs = (ms) => evaluate(`new Promise(d => setTimeout(d, ${ms}))`)
const click = async (locator, label) => {
  for (let i = 0; i < 40; i++) {
    const ok = await evaluate(`(() => { const el = (${locator}); if (!el || el.disabled || el.matches(':disabled')) return false;
      el.scrollIntoView({ behavior: 'instant', block: 'center' });
      const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width/2, r.y + r.height/2);
      if (!hit || !el.contains(hit)) return false; el.click(); return true })()`).catch(() => false)
    if (ok) return
    await sleep(250)
  }
  throw new Error(`点击失败：${label}`)
}
const fill = async (locator, value, label) => {
  await evaluate(`(() => { const el = (${locator}); if (!(el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement)) throw Error('不是可编辑表单：${label}');
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
  await sleepMs(150)
}

try {
  // 等渲染层就绪 + 展开面板（展开热键监听在 document 上）
  for (let i = 0; i < 60; i++) {
    if (await evaluate(`Boolean(window.island) && document.querySelectorAll('[role="tab"][data-main-tab]').length >= 12`).catch(() => false)) break
    await sleep(300)
  }
  const panelVisible = `(() => { const b = document.querySelector('#main-tab-panel')?.closest('.ai-scroll') || document.querySelector('#main-tab-panel'); const r = b?.getBoundingClientRect(); return !!r && r.top >= 0 && r.height > 80 })()`
  for (let i = 0; i < 20; i++) {
    if (await evaluate(panelVisible).catch(() => false)) break
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '\\u0060', ctrlKey: true, bubbles: true })); true`)
    await sleep(700)
  }
  assert.ok(await evaluate(panelVisible).catch(() => false), '面板未展开')

  // 会话历史种子（走真实 IPC + 真实存储，落沙箱 userData/super/ai-plan-history.json）
  const seeded = await evaluate(`(async () => {
    const a = await window.island.superAiPlanHistory('start', { requirement: '每晚 22 点检查 Vibe-Island 仓库当天的提交，整理成三句话摘要发给我', agent: 'claude' })
    if (a.ok && a.session) await window.island.superAiPlanHistory('update', { id: a.session.id, status: 'saved', ruleName: '早报', rationale: '定时触发 + 只读检查，不改动仓库' })
    const b = await window.island.superAiPlanHistory('start', { requirement: '收到仿真失败事件时自动分诊：读日志定位原因，结论整理成卡片', agent: 'codex' })
    return { a: a.ok, b: b.ok, n: (await window.island.superAiPlanHistory('list')).sessions?.length ?? -1 }
  })()`)
  assert.ok(seeded?.a && seeded?.b && seeded.n >= 2, `会话历史种子失败：${JSON.stringify(seeded)}`)

  await evaluate(`document.querySelector('[role="tab"][data-main-tab="loop"]')?.click(); true`)
  await sleep(800)
  await click(`[...document.querySelectorAll('#main-tab-panel button')].find(b => (b.textContent || '').includes('可视化编排'))`, '可视化编排')
  await evaluate(`Boolean(document.querySelector('[data-config-studio]'))`)
  await click(`document.querySelector('[data-ai-composer-start] button')`, 'AI 编排入口')
  for (let i = 0; i < 40; i++) {
    if (await evaluate(`document.querySelector('[data-ai-composer]')?.getAttribute('data-ai-state') === 'input'`).catch(() => false)) break
    await sleep(250)
  }
  assert.equal(await evaluate(`document.querySelector('[data-ai-composer]')?.getAttribute('data-ai-state')`), 'input', 'AI 编排面板未进入输入态')

  // 展开最近会话折叠区，填入正式需求（触发/目录/执行内容三维度齐全，直接规划不进澄清）
  await click(`document.querySelector('[data-ai-recent] summary')`, '最近 AI 编排折叠区')
  const req = '每晚 22 点检查 E:\\Agentic_Engineering\\Claude_Desktop\\Vibe-Island 仓库当天的提交，整理成三句话摘要写入 daily-digest.md，不要修改任何代码。'
  await fill(`document.querySelector('[data-ai-composer] textarea')`, req, '需求输入框')
  await shot('ai-composer-input.png')

  // 澄清态（本地启发式，零模型）：文案避开 触发/目录/执行内容 三类线索词
  await fill(`document.querySelector('[data-ai-composer] textarea')`, '关心一下代码库的健康状况', '需求输入框（澄清版）')
  await click(`[...document.querySelectorAll('[data-ai-composer] button')].find(b => (b.textContent || '').includes('开始规划'))`, '开始规划')
  let clarify = false
  for (let i = 0; i < 30; i++) {
    const st = await evaluate(`document.querySelector('[data-ai-composer]')?.getAttribute('data-ai-state')`).catch(() => null)
    if (st === 'clarify') { clarify = true; break }
    if (st === 'planning') break // 澄清闸未命中：如实记录，不硬失败
    await sleep(300)
  }
  if (clarify) {
    await shot('ai-composer-clarify.png')
    console.log('澄清闸命中（预期）：三维度缺一即出题。')
  } else {
    console.log('澄清闸未命中（启发式与文案不匹配，跳过澄清截图）。')
  }

  if (!full) {
    console.log('未指定 --full：到此为止（输入态/澄清态已截图）。')
  } else {

  // ===== --full 真实链路：本机 claude 无头规划 → 候选 → 向导审查保存 → 结论卡 → 修订态入口 =====
  if (clarify) {
    await click(`[...document.querySelectorAll('[data-ai-composer] button')].find(b => (b.textContent || '').includes('跳过澄清'))`, '跳过澄清，直接规划')
  } else {
    await fill(`document.querySelector('[data-ai-composer] textarea')`, req, '需求输入框')
    await click(`[...document.querySelectorAll('[data-ai-composer] button')].find(b => (b.textContent || '').includes('开始规划'))`, '开始规划')
  }
  console.log('已提交规划（本机 claude 无头分析中，最长等 10 分钟）…')
  let state = null
  for (let i = 0; i < 200; i++) {
    state = await evaluate(`document.querySelector('[data-ai-composer]')?.getAttribute('data-ai-state')`).catch(() => null)
    if (state === 'candidate') break
    if (state === 'input') {
      const err = await evaluate(`document.querySelector('[data-ai-composer] [role="alert"]')?.textContent || ''`)
      throw new Error(`规划失败回到输入态：${String(err).slice(0, 400)}`)
    }
    await sleep(3000)
  }
  assert.equal(state, 'candidate', '等待候选态超时（10 分钟）')
  await shot('ai-composer-candidate.png')

  await click(`[...document.querySelectorAll('[data-ai-composer] button')].find(b => (b.textContent || '').includes('在向导中打开'))`, '在向导中打开')
  for (let i = 0; i < 40; i++) {
    if (await evaluate(`Boolean(document.querySelector('[data-chain-composer]'))`).catch(() => false)) break
    await sleep(250)
  }
  assert.ok(await evaluate(`Boolean(document.querySelector('[data-chain-composer]'))`), '链路向导未打开')
  await click(`document.querySelector('[data-chain-action="review"] button')`, '进入保存前审查')
  for (let i = 0; i < 40; i++) {
    if (await evaluate(`Boolean(document.querySelector('[data-chain-review]'))`).catch(() => false)) break
    await sleep(250)
  }
  // 逐页核对到底（「已核对本页，下一页」/「已核对最后一页」），保存键解禁后点保存
  for (let i = 0; i < 12; i++) {
    const saveReady = await evaluate(`(() => { const b = document.querySelector('[data-chain-action="save"] button'); return !!b && !b.disabled })()`)
    if (saveReady) break
    await click(`document.querySelector('[data-chain-action="ack-page"] button')`, `审查第 ${i + 1} 页核对`)
    await sleepMs(300)
  }
  assert.ok(await evaluate(`(() => { const b = document.querySelector('[data-chain-action="save"] button'); return !!b && !b.disabled })()`), '逐页核对后保存键仍禁用')
  await click(`document.querySelector('[data-chain-action="save"] button')`, '确认保存链路')
  console.log('已保存（演示模式：规则写沙箱 demo-autoloop，不派发真实轮次）…')
  for (let i = 0; i < 60; i++) {
    state = await evaluate(`document.querySelector('[data-ai-composer]')?.getAttribute('data-ai-state')`).catch(() => null)
    if (state === 'done') break
    await sleep(500)
  }
  assert.equal(state, 'done', '保存后面板未接到结论卡（bindNotify 链路断？）')
  // 真实用户路径：向导保存后仍停在自己的回执层，盖着 AI 面板——先「关闭向导」再截结论卡
  await click(`[...document.querySelectorAll('button')].find(b => (b.textContent || '').includes('关闭向导'))`, '关闭向导')
  for (let i = 0; i < 40; i++) {
    if (!(await evaluate(`Boolean(document.querySelector('[data-chain-composer]'))`).catch(() => true))) break
    await sleep(250)
  }
  await shot('ai-composer-done.png')

  // 修订态入口：结论卡 →「描述问题继续优化」
  await click(`[...document.querySelectorAll('[data-ai-composer] button')].find(b => (b.textContent || '').includes('描述问题继续优化'))`, '描述问题继续优化')
  for (let i = 0; i < 40; i++) {
    if (await evaluate(`document.querySelector('[data-ai-composer]')?.getAttribute('data-ai-state') === 'input'`).catch(() => false)) break
    await sleep(250)
  }
  assert.equal(await evaluate(`document.querySelector('[data-ai-composer]')?.getAttribute('data-ai-state')`), 'input', '未回到修订输入态')
  await shot('ai-composer-revise.png')
  console.log('全链截图完成。')
  }
} finally {
  child.kill()
  try { await Promise.race([sleep(1200), (async () => { const { spawnSync } = await import('node:child_process'); spawnSync('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }) })()]) } catch { /* */ }
  for (let i = 0; i < 8; i++) { try { await rm(profile, { recursive: true, force: true }); break } catch { await sleep(200) } }
}
