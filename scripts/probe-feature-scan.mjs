// 发版前新功能抽查探针（一次性）：在隔离 Electron 实例里逐项 UI 实测既有审计未覆盖的最新功能。
// 隔离护栏与 audit-contrast-ui.mjs 完全一致（临时 profile/home/bridge + AIISLAND_SKIP_HOOKS +
// AIISLAND_ALLOW_AUDIT_INSTANCE + AIISLAND_AUDIT_USER_DATA + AIISLAND_DEMO_SUPER）。
// 用法：node scripts/probe-feature-scan.mjs [--theme=aurora|control-center|sand|graphite|midnight|violet|rose]
// 主题参数（默认 aurora）：AI 编排面板的对比度目检依赖两主题各跑一张截图（aurora 深色 / control-center 深灰）。
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const theme = process.argv.find((a) => a.startsWith('--theme='))?.split('=')[1] || 'aurora'
const sandbox = await mkdtemp(join(tmpdir(), 'aiisland-feature-probe-'))
const profile = join(sandbox, 'profile'), home = join(sandbox, 'home')
const autoloopHome = join(profile, 'demo-autoloop')
const bridgeFile = join(profile, 'bridge.json')
const exportsDir = join(sandbox, 'exports')
const shotsDir = join(tmpdir(), `aiisland-probe-shots-${Date.now()}`)
await Promise.all([profile, home, exportsDir, shotsDir].map((dir) => mkdir(dir, { recursive: true })))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const record = (name, ok, detail = '') => { results.push({ name, ok, detail }); process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}\n`) }

class Cdp {
  constructor(url) { this.seq = 0; this.pending = new Map(); this.ws = new WebSocket(url) }
  async open() {
    await new Promise((res, rej) => { this.ws.addEventListener('open', res, { once: true }); this.ws.addEventListener('error', rej, { once: true }) })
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
    return new Promise((res, rej) => { this.pending.set(id, { resolve: res, reject: rej }); this.ws.send(JSON.stringify({ id, method, params })) })
  }
  close() { this.ws.close() }
}

async function waitForTarget() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0])
      if (!Number.isInteger(port) || port < 1) throw new Error('CDP not ready')
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())
      const target = targets.find((i) => i.type === 'page' && i.title === 'Agentic-Island' && i.url.startsWith('file:'))
      if (target) return target
    } catch { /* renderer starting */ }
    await sleep(250)
  }
  throw new Error('等待 Electron renderer 超时')
}

// PATH 清洗：去掉 npm/nodejs 段（npm 全局垫片 claude/codex 在 Roaming\npm；原生安装位在重定向的临时 home 下）。
// 目的：让 ⑦ 段「开始规划」确定性走到「未找到 Agent」错误路径（cmd 毫秒级失败、零真实 Agent 调用）。
const sanitizedPath = String(process.env.PATH || process.env.Path || '')
  .split(';')
  .filter((seg) => seg && !/npm|nodejs/i.test(seg))
  .join(';')
const childEnv = {
  ...process.env,
  PATH: sanitizedPath, Path: sanitizedPath,
  HOME: home, USERPROFILE: home, CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
  AGENT_AUTOLOOP_HOME: autoloopHome, ELECTRON_RENDERER_URL: '',
  AIISLAND_SKIP_HOOKS: '1',
  AIISLAND_ALLOW_AUDIT_INSTANCE: '1',
  AIISLAND_AUDIT_USER_DATA: profile,
  AIISLAND_AUDIT_EXPORT_DIR: exportsDir,
  AIISLAND_DEMO_SUPER: '1',
  AIISLAND_BRIDGE_FILE: bridgeFile
}
const child = spawn(electron, [root, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`], {
  cwd: root,
  env: childEnv,
  stdio: ['ignore', 'ignore', 'pipe'],
  windowsHide: true
})
let hostErrors = ''
child.stderr?.on('data', (chunk) => { hostErrors += String(chunk) })

const TABS = 13
let cdp
try {
  const target = await waitForTarget()
  cdp = new Cdp(target.webSocketDebuggerUrl)
  await cdp.open()
  await cdp.send('Runtime.enable')
  await cdp.send('Page.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 960, height: 940, deviceScaleFactor: 1, mobile: false })
  const evaluate = async (expression) => {
    const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result.result?.value
  }
  const frames = () => evaluate('new Promise(d => requestAnimationFrame(() => requestAnimationFrame(() => d(true))))')
  async function until(label, condition, attempts = 60) {
    for (let i = 0; i < attempts; i++) { if (await evaluate(`Boolean(${condition})`)) return; await sleep(100) }
    const diag = await evaluate(`(() => ({ q: document.querySelector('input[placeholder^="搜索标题"]')?.value,
      ai: (() => { const p = document.querySelector('[data-ai-composer]')
        return p ? { state: p.getAttribute('data-ai-state'), agent: p.getAttribute('data-plan-agent'), status: (p.textContent || '').slice(0, 200) } : null })(),
      errs: (window.__probeErrors || []).slice(0, 4),
      rows: [...document.querySelectorAll('#main-tab-panel [data-prompt-row]')].map(r => r.querySelector('span')?.textContent.trim()).slice(0, 10),
      head: (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 260) }))()`).catch(() => null)
    throw new Error(`${label}：未达到预期 UI 状态 — 现场=${JSON.stringify(diag)}`)
  }
  const tabCount = () => evaluate(`document.querySelectorAll('[role="tab"][data-main-tab]').length`)
  const panelGeometry = () => evaluate(`(() => { const c = document.querySelector('#main-tab-panel'); if (!c) return null
    const v = c.closest('.ai-scroll') || c; const b = v.getBoundingClientRect()
    return { top: Math.round(b.top), left: Math.round(b.left), width: Math.round(b.width), height: Math.round(b.height), vw: innerWidth, vh: innerHeight } })()`)
  const onScreen = (b) => b && b.height > 80 && b.top >= 0 && b.left >= 0 && b.left + b.width <= b.vw + 1 && b.top + b.height <= b.vh + 1
  async function waitForRenderer() {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (await evaluate(`Boolean(window.island) && Boolean(document.querySelector('#main-tab-panel')) && document.querySelectorAll('[role="tab"][data-main-tab]').length === ${TABS}`).catch(() => false)) return true
      await sleep(300)
    }
    return false
  }
  async function openPanel() {
    for (let attempt = 0; attempt < 12; attempt += 1) {
      if (await tabCount() === TABS && onScreen(await panelGeometry())) return true
      await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'\\u0060',ctrlKey:true,bubbles:true}));true`)
      await sleep(900)
    }
    return false
  }
  const findText = (scope, selector, value) => `[...(${scope})?.querySelectorAll(${JSON.stringify(selector)}) || []].find(n => n.textContent.trim() === ${JSON.stringify(value)})`
  const findPrefix = (scope, selector, prefix) => `[...(${scope})?.querySelectorAll(${JSON.stringify(selector)}) || []].find(n => n.textContent.trim().startsWith(${JSON.stringify(prefix)}))`
  async function reveal(label, locator, block = 'center') {
    await until(label, locator)
    // 先把全部滚动容器回顶再居中目标：实测嵌套滚动下 scrollIntoView 单独用会把外层留在
    // 深处（工具条/列表行 rect y=-500 级别的假不可见）。回顶+重定位是确定性的。
    await evaluate(`document.querySelectorAll('#main-tab-panel .ai-scroll').forEach(s => { s.scrollTop = 0 }); true`)
    await evaluate(`(${locator}).scrollIntoView({behavior:'instant', block:${JSON.stringify(block)}, inline:'nearest'}); true`)
    await frames()
  }
  async function click(label, locator) {
    await reveal(label, locator)
    const done = await evaluate(`(() => { const el = (${locator}); if (!el || el.matches(':disabled')) return false
      const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width/2, r.y + r.height/2)
      if (!hit || !el.contains(hit)) return { false: true, hit: hit ? hit.tagName + '.' + (hit.className || '').toString().slice(0, 30) : 'none', rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] }
      el.click(); return true })()`)
    assert.ok(done === true, `${label}：控件被遮挡、禁用或不在屏幕上 — ${JSON.stringify(done)}`)
  }
  // 内层滚动容器（版本历史 maxHeight:240）会把行尾小按钮裁到只剩半截——hit-test 中心点会落在外层
  // 容器上（AGENTS.md 30 的场景）。已由 reveal 断言"滚入视口且非禁用"，这里跳过遮挡判定直接点击。
  async function clickLoose(label, locator) {
    await reveal(label, locator)
    const done = await evaluate(`(() => { const el = (${locator}); if (!el || el.matches(':disabled')) return false
      const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return false; el.click(); return true })()`)
    assert.ok(done, `${label}：控件禁用或不可见`)
  }
  async function fill(label, locator, value) {
    await reveal(label, locator)
    await evaluate(`(() => { const el = (${locator}); if (!(el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) || el.disabled) throw Error('不是可编辑的表单')
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, ${JSON.stringify(value)})
      el.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
    await frames()
    await until(label, `(${locator})?.value === ${JSON.stringify(value)}`)
  }
  async function closePopMenu() {
    await evaluate(`document.querySelector('div[style*="z-index: 60"]')?.click(); true`)
    await frames()
  }
  async function shot(name) {
    await frames()
    const s = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
    await writeFile(join(shotsDir, `${name}.png`), Buffer.from(s.data, 'base64'))
  }
  async function switchTab(tab) {
    const clicked = await evaluate(`(() => { const n = document.querySelector('[role="tab"][data-main-tab=${JSON.stringify(tab)}]'); n?.click(); return Boolean(n) })()`)
    assert.ok(clicked, `找不到分区 tab「${tab}」`)
    await sleep(360)
    if (!onScreen(await panelGeometry())) assert.ok(await openPanel(), `切到 ${tab} 后面板不可见`)
    await until(`${tab} 选中`, `document.querySelector('[data-main-tab="${tab}"]')?.getAttribute('aria-selected') === 'true'`)
  }

  // ── 首次就绪 + 种子（提示词库经应用自身 IPC 落盘，形状与 shared/protocol.ts 的 Prompt 一致）──
  assert.ok(await waitForRenderer(), `渲染层未就绪\n宿主 stderr:\n${hostErrors.slice(-1500)}`)
  const isolated = await evaluate(`(async () => { const r = await window.island.superRulesRead(), s = await window.island.superSnapshot()
    return { rules: r.ok ? r.path : '', demo: s.providers.some(p => p.url === 'demo://agent-autoloop') } })()`)
  assert.ok(isolated.demo && resolve(isolated.rules) === join(autoloopHome, 'rules.json'), '不是临时 demo-autoloop 实例，拒绝继续')
  const now = Date.now()
  await evaluate(`window.island.saveState(${JSON.stringify({ settings: { largeSize: true }, islandWidth: 880, theme })}); true`)
  await evaluate(`window.island.promptsSave(${JSON.stringify({
    version: 1,
    groups: [{ id: 'g1', name: '工作流', parentId: null, order: 0 }],
    prompts: [
      { id: 'p1', title: '发布检查清单', body: '旧占位', groupId: 'g1', order: 0, kind: 'snippet', tags: ['质量'], useCount: 0, createdAt: now, updatedAt: now,
        versions: [{ id: 'v-seed', body: '旧版正文内容', at: now - 60_000, origin: 'manual' }] },
      { id: 'p2', title: '已删除草稿', body: '草稿正文', groupId: null, order: 1, kind: 'snippet', tags: [], trashed: true, trashedAt: now, useCount: 0, createdAt: now, updatedAt: now }
    ],
    updatedAt: now
  })}); true`)
  await cdp.send('Page.reload', { ignoreCache: true })
  await sleep(1_300)
  assert.ok(await waitForRenderer(), '重载后渲染层未就绪')
  await evaluate(`window.__probeErrors=[];window.addEventListener('error',(e)=>window.__probeErrors.push(String(e.message)));window.addEventListener('unhandledrejection',(e)=>window.__probeErrors.push(String(e.reason)));true`)
  assert.ok(await openPanel(), '主面板未展开')

  // ── ① 提示词工作台 ──
  await switchTab('prompts')
  // 新建 + 编辑 + 锚点条
  await click('新建', findText('document.body', 'button', '新建'))
  await until('编辑器打开', `document.querySelector('textarea[placeholder^="粘贴或编写提示词"]')`)
  await fill('标题', `document.querySelector('input[placeholder="标题"]')`, '探针条目')
  await fill('正文', `document.querySelector('textarea[placeholder^="粘贴或编写提示词"]')`, '# 风险控制\n先降级再观察\n# 回滚路径\n回退到上一版本')
  await until('锚点条渲染', `[...document.querySelectorAll('#main-tab-panel .noscrollbar button')].filter(b => ['风险控制', '回滚路径'].includes(b.textContent.trim())).length === 2`)
  await shot('prompts-anchor-bar')
  await click('点按锚点「回滚路径」', findText('document.body', 'button', '回滚路径'))
  record('①a 新建/编辑 + LangGPT 锚点条渲染与点按', true, '两个 # 分区胶囊出现且可点按')
  await click('保存', findText('document.body', 'button', '保存'))
  await until('新条目入库', findText('document.body', 'span', '探针条目'))
  record('①b 新建保存后列表出现条目', true)
  // 分组树
  await until('分组树就绪', findText('document.body', 'span', '工作流'))
  const treeOk = await evaluate(`Boolean(document.querySelector('#main-tab-panel button[title="新建根分组"]'))`)
  record('①c 分组树渲染（分组名 + 新建根分组入口）', treeOk)
  // 搜索（断言只看列表行 data-prompt-row——详情栏可能仍显示上次选中的条目，全 body 断言会误报；
  // 库里会被自动补种「回答方法」等预设条目，默认每页 8 行，目标行可能被分页——选中动作都在搜索过滤态下做）
  const rowWith = (text) => `[...document.querySelectorAll('#main-tab-panel [data-prompt-row]')].find(r => r.textContent.includes(${JSON.stringify(text)}))`
  await fill('搜索框', `document.querySelector('input[placeholder="搜索标题 / 标签 / 正文…"]')`, '发布检查')
  await until('搜索命中', rowWith('发布检查清单'))
  const hiddenDuringSearch = await evaluate(`!${rowWith('探针条目')}`)
  // 选中种子条目 → 编辑器 AI 置灰（无 LLM 配置）；选中后再清空搜索
  await clickLoose('选中 发布检查清单', rowWith('发布检查清单'))
  await fill('恢复搜索', `document.querySelector('input[placeholder="搜索标题 / 标签 / 正文…"]')`, '')
  await until('搜索清空后列表恢复', `document.querySelectorAll('#main-tab-panel [data-prompt-row]').length >= 1`)
  await fill('清空搜索2', `document.querySelector('input[placeholder="搜索标题 / 标签 / 正文…"]')`, 'zzz无匹配词')
  await until('搜索空态', findText('document.body', 'div', '没有匹配的提示词'))
  const emptyNoRows = await evaluate(`document.querySelectorAll('#main-tab-panel [data-prompt-row]').length === 0`)
  await fill('清空搜索3', `document.querySelector('input[placeholder="搜索标题 / 标签 / 正文…"]')`, '')
  await until('搜索清空后列表恢复2', `document.querySelectorAll('#main-tab-panel [data-prompt-row]').length >= 1`)
  record('①d 搜索过滤与空态', hiddenDuringSearch === true && emptyNoRows === true, `列表只留匹配=${hiddenDuringSearch} 空态无行=${emptyNoRows}`)
  await until('详情打开', `document.querySelector('#main-tab-panel button[title="更多操作"]')`)
  await click('进入编辑', `document.querySelector('#main-tab-panel button[title="编辑"]')`)
  await until('AI 起草钮出现', `document.querySelector('#main-tab-panel button[title="先在设置里配置模型与 API Key 后可用"]')`)
  const aiGate = await evaluate(`(() => { const b = document.querySelector('#main-tab-panel button[title="先在设置里配置模型与 API Key 后可用"]')
    return { disabled: b?.disabled === true, dimmed: getComputedStyle(b).opacity !== '1' } })()`)
  record('①e 无 LLM 配置时编辑器 AI 入口置灰', aiGate.disabled && aiGate.dimmed, JSON.stringify(aiGate))
  await click('取消编辑', `document.querySelector('#main-tab-panel button[title="取消编辑"]')`)
  // 更多操作菜单：AI 润色项存在
  await clickLoose('更多操作', `document.querySelector('#main-tab-panel button[title="更多操作"]')`)
  await until('菜单打开', findPrefix('document.body', 'button', 'AI 润色 ·'))
  const polishItem = await evaluate(`(() => { const b = ${findPrefix('document.body', 'button', 'AI 润色 ·')}; return { label: b.textContent.trim(), disabled: b.disabled } })()`)
  record('①f AI 润色菜单项存在（不点击、不真调 LLM）', true, polishItem.label)
  await closePopMenu()
  // 版本恢复
  await clickLoose('更多操作(版本)', `document.querySelector('#main-tab-panel button[title="更多操作"]')`)
  await clickLoose('历史版本…', findPrefix('document.body', 'button', '历史版本…'))
  await until('版本面板', findText('document.body', 'span', '版本历史 · 1'))
  await clickLoose('恢复', findText('document.body', 'button', '恢复'))
  await clickLoose('确认恢复', findText('document.body', 'button', '确认恢复'))
  // 确认恢复后应用会主动收起版本面板（setVerOpen(false)）；先看列表行预览正文已回滚，再重开面板核对回滚版本
  await until('正文已回滚（列表行预览）', `(${rowWith('发布检查清单')})?.textContent.includes('旧版正文内容')`)
  await clickLoose('更多操作(版本复核)', `document.querySelector('#main-tab-panel button[title="更多操作"]')`)
  await clickLoose('历史版本…(复核)', findPrefix('document.body', 'button', '历史版本…'))
  await until('版本历史 · 2', findText('document.body', 'span', '版本历史 · 2'))
  const rollbackOk = await evaluate(`(() => { const badge = ${findText('document.body', 'span', '版本历史 · 2')}
    const panel = badge?.closest('.ai-scroll')
    return Boolean(panel) && panel.textContent.includes('回滚') })()`)
  record('①g 版本恢复（v1 → 正文回滚 + 生成回滚版本）', rollbackOk)
  await shot('prompts-version-rollback')
  // CSV 导出（审计实例经 AIISLAND_AUDIT_EXPORT_DIR 免弹窗落盘到临时目录）
  // 版本面板会把内层/外层滚动容器滚到深处——先全部回顶，工具条才回可视区
  await evaluate(`document.querySelectorAll('#main-tab-panel .ai-scroll').forEach(s => { s.scrollTop = 0 }); true`)
  await frames()
  await clickLoose('导入/导出菜单', `document.querySelector('#main-tab-panel button[title="导入 / 导出 / AI 体检"]')`)
  await clickLoose('导出 CSV（prompts.chat）', findText('document.body', 'button', '导出 CSV（prompts.chat）'))
  const csvPath = join(exportsDir, 'prompt-library.csv')
  let csv = ''
  for (let i = 0; i < 50 && !csv; i += 1) { await sleep(100); csv = await readFile(csvPath, 'utf8').catch(() => '') }
  const csvOk = csv.includes('title,body,tags,summary') && csv.includes('发布检查清单') && csv.includes('探针条目') && !csv.includes('已删除草稿')
  record('①h CSV 导出（prompts.chat 格式，回收站条目不导出）', csvOk, csv ? `${csvPath.split(/[\\\\/]/).pop()} ${csv.length}B` : '文件未落盘')
  // 回收站：进入 → 还原 → 退出
  await clickLoose('回收站入口', `document.querySelector('#main-tab-panel button[title="回收站"]')`)
  await until('回收站视图', findText('document.body', 'span', '已删除草稿'))
  const trashBadge = await evaluate(`Boolean(${findText('document.body', 'span', '已删除草稿')})`)
  await clickLoose('选中已删除条目', rowWith('已删除草稿'))
  await until('还原钮出现', findText('document.body', 'button', '还原'))
  await clickLoose('还原', findText('document.body', 'button', '还原'))
  // 还原后条目立即离开回收站列表（列表变空态）；标题栏「回收站」仍在，直到手动退出
  await until('还原后回收站列表变空', findText('document.body', 'div', '回收站是空的'))
  await clickLoose('退出回收站', `document.querySelector('#main-tab-panel button[title="退出回收站"]')`)
  // 还原后回到主列表：还原不改变 updatedAt，默认页可能放不下——用搜索验证（searchPrompts 跳过回收站条目）
  await fill('搜还原条目', `document.querySelector('input[placeholder="搜索标题 / 标签 / 正文…"]')`, '已删除草稿')
  await until('还原后回到主列表', rowWith('已删除草稿'))
  await fill('清空搜索4', `document.querySelector('input[placeholder="搜索标题 / 标签 / 正文…"]')`, '')
  record('①i 回收站进入/还原/退出', trashBadge)
  // 批量多选
  await clickLoose('多选入口', `document.querySelector('#main-tab-panel button[title*="多选（批量移动"]')`)
  await until('复选框出现', `document.querySelector('#main-tab-panel button[aria-label="选中"]')`)
  await clickLoose('勾选第一行', `document.querySelector('#main-tab-panel button[aria-label="选中"]')`)
  const batchOk = await evaluate(`(() => { const btns = [...document.querySelectorAll('#main-tab-panel button')]
    const bar = btns.find(b => b.textContent.trim() === '退出多选')
    const csvBtn = btns.find(b => b.textContent.trim() === '导出 CSV')
    return Boolean(bar) && Boolean(csvBtn) && !csvBtn.disabled })()`)
  await shot('prompts-multi-select')
  await clickLoose('退出多选', findText('document.body', 'button', '退出多选'))
  record('①j 批量多选（复选框 + 底部批量条可用）', batchOk)

  // ── ②③ 循环审批静默档 / 夜间静默 ──
  await switchTab('loop')
  const nightSwitch = `document.querySelector('#main-tab-panel [role="switch"][aria-label="夜间静默"]')`
  await until('循环待拍板段就绪（夜间静默行）', nightSwitch)
  const nightBefore = await evaluate(`(${nightSwitch})?.getAttribute('aria-checked')`)
  await click('开夜间静默', nightSwitch)
  await until('夜间静默已开', `(${nightSwitch})?.getAttribute('aria-checked') === 'true'`)
  await click('关夜间静默（还原）', nightSwitch)
  await until('夜间静默已还原', `(${nightSwitch})?.getAttribute('aria-checked') === 'false'`)
  record('② 夜间静默行存在且可切换并还原', nightBefore === 'false', `初始 ${nightBefore} → true → false`)
  const approveSpan = `[...document.querySelectorAll('#main-tab-panel span')].find(s => s.textContent.trim().startsWith('循环会话审批'))`
  await until('循环审批行', approveSpan)
  const approveRow = `(${approveSpan})?.parentElement?.parentElement`
  await click('切到静默档', findText(approveRow, 'button', '静默'))
  await until('静默档生效徽标', `(${approveRow})?.textContent.includes('静默中 · 只进队列')`)
  await shot('loop-approval-quiet')
  await click('切回常规（还原）', findText(approveRow, 'button', '常规'))
  await until('静默徽标消失', `!(${approveRow})?.textContent.includes('静默中 · 只进队列')`)
  record('③ 循环审批静默档行存在且可切换并还原', true)

  // ── ⑤ 其他循环运行时：卡存在 + 添加表单校验（不保存）──
  await click('连接配置', `document.querySelector('#main-tab-panel button[title="只配置中台连接（地址与本人密钥）"]')`)
  await until('运行时卡出现', findText('document.body', 'span', '其他循环运行时'))
  await click('添加表单', findText('document.body', 'button', '添加'))
  await until('表单展开', `document.querySelector('input[placeholder^="名称（如 办公室主机"]')`)
  await fill('名称=autoloop', `document.querySelector('input[placeholder^="名称（如 办公室主机"]')`, 'autoloop')
  // 冲突提示行是「id：<span>autoloop</span>（autoloop 是本机中台的保留 id）」混合文本；
  // Input 组件会包一层 div，parentElement 不是表单容器——从「其他循环运行时」标题向上爬到含输入框的卡片根
  const providersScope = `(() => { const s = [...document.querySelectorAll('#main-tab-panel span')].find(x => x.textContent.trim() === '其他循环运行时')
    let n = s; while (n && !(n.querySelector && n.querySelector('input[placeholder^="名称（如"]'))) n = n.parentElement; return n })()`
  await until('保留 id 冲突提示', `(${providersScope})?.textContent.includes('autoloop 是本机中台的保留 id')`)
  const addDisabledOnConflict = await evaluate(`(() => { const b = ${findText('document.body', 'button', '接入')}; return b?.disabled === true })()`)
  await fill('名称=探针RT', `document.querySelector('input[placeholder^="名称（如 办公室主机"]')`, '探针RT')
  await until('id 提示出现且无冲突', `!(${providersScope})?.textContent.includes('保留 id')`)
  await fill('中台地址', `document.querySelector('input[placeholder^="中台地址（必填"]')`, 'http://192.168.1.20:37890')
  const addEnabledValid = await evaluate(`(() => { const b = ${findText('document.body', 'button', '接入')}; return b?.disabled === false })()`)
  await shot('providers-add-form')
  record('⑤ 其他循环运行时卡 + 添加表单校验（保留 id 冲突禁用、合法输入可用、未保存）',
    addDisabledOnConflict && addEnabledValid, `冲突禁用=${addDisabledOnConflict} 合法可用=${addEnabledValid}`)
  await click('收起连接配置', `[...document.querySelectorAll('#main-tab-panel button')].filter(b => b.textContent.trim() === '收起')
    .find(b => { let n = b.parentElement; for (let i = 0; i < 8 && n; i += 1, n = n.parentElement) { if ((n.textContent || '').includes('打开可视化编排')) return true } return false })`)

  // ── ④ 记忆面板（demo 规则）+ 导出按钮存在（不点击）──
  await click('规则分段', findText('document.body', 'button', '规则'))
  await until('规则行就绪', `document.querySelector('#main-tab-panel button[title="陪伴设置 / 操作偏好提炼"]')`)
  await click('规则行菜单', `document.querySelector('#main-tab-panel button[title="陪伴设置 / 操作偏好提炼"]')`)
  await clickLoose('提炼操作偏好…', findText('document.body', 'button', '提炼操作偏好…'))
  await until('记忆面板挂载', `document.querySelector('[data-super-memory]')`)
  const memOk = await evaluate(`(() => { const p = document.querySelector('[data-super-memory]')
    const title = p.querySelector('span')?.textContent || ''
    const exp1 = Boolean(p.querySelector('button[title^="把本规则记忆条目导出为 JSON 文件"]'))
    const exp2 = Boolean(p.querySelector('button[title^="把全部规则的记忆条目合并导出"]'))
    return { title, exp1, exp2 } })()`)
  await shot('super-memory-panel')
  record('④ 记忆面板打开（demo 规则）且导出按钮存在（未点击落盘）', memOk.title.includes('提炼操作偏好 ·') && memOk.exp1 && memOk.exp2, JSON.stringify(memOk))
  await click('关闭记忆面板', findText(`document.querySelector('[data-super-memory]')`, 'button', '关闭'))
  await until('记忆面板已收起', `!document.querySelector('[data-super-memory]')`)

  // ── ⑥ 验证编辑器「我的预设」下拉与管理区 ──
  await click('连接配置(编排)', `document.querySelector('#main-tab-panel button[title="只配置中台连接（地址与本人密钥）"]')`)
  await click('打开可视化编排', findText('document.body', 'button', '打开可视化编排'))
  await until('编排工作台挂载', `document.querySelector('[data-config-studio]')`)
  await click('规则/回路 nav', findText(`document.querySelector('[data-config-studio] nav')`, 'button', '规则 / 回路'))
  await until('规则列表出现', `document.querySelector('[data-config-studio] .sp-entry')`)
  await click('展开首条规则', `document.querySelector('[data-config-studio] .sp-entry button')`)
  await until('验证编辑器出现', `document.querySelector('[data-config-studio] .sp-entry select optgroup[label="我的预设"]')`)
  const verifyOk = await evaluate(`(() => { const entry = document.querySelector('[data-config-studio] .sp-entry')
    const sel = entry.querySelector('select')
    const emptyOption = [...sel.querySelectorAll('optgroup[label="我的预设"] option')].map(o => o.textContent).join('|')
    const manageBtn = [...entry.querySelectorAll('button')].find(b => /我的预设管理（\\d+）/.test(b.textContent.trim()))
    return { hasSelect: Boolean(sel), emptyOption, manage: manageBtn ? manageBtn.textContent.trim() : '' } })()`)
  await click('我的预设管理', `[...document.querySelector('[data-config-studio] .sp-entry').querySelectorAll('button')].find(b => /我的预设管理（\\d+）/.test(b.textContent.trim()))`)
  await until('管理区展开', `(() => { const e = document.querySelector('[data-config-studio] .sp-entry')
    return e.textContent.includes('收起我的预设管理') })()`)
  const manageArea = await evaluate(`(() => { const e = document.querySelector('[data-config-studio] .sp-entry')
    return e.textContent.includes('还没有我的预设：在上方下拉选') ? '空态提示' : '有预设列表' })()`)
  await shot('verify-preset-editor')
  record('⑥ 验证编辑器「我的预设」下拉与管理区存在', verifyOk.hasSelect && !!verifyOk.manage && !!manageArea,
    `管理钮=${verifyOk.manage} 管理区=${manageArea} 空态项=${verifyOk.emptyOption}`)
  await click('关闭编排', `[...document.querySelector('[data-config-studio]').querySelectorAll('button')].find(b => ['关闭', '放弃改动'].includes(b.textContent.trim()))`)
  await until('编排已关闭', `!document.querySelector('[data-config-studio]')`)

  // ── ⑦ AI 编排（本地 Agent 规划基座）：Studio 顶栏入口 → Agent 选择态 → 错误指引卡 → 修订态入口 → 零规则空态主推 ──
  // 实例 PATH 已清洗（启动 env 去掉 npm/nodejs 段 + 家目录重定向），claude/codex 确定性缺失：
  // 「开始规划」会真走 super-ai-plan → cmd 拉起失败（毫秒级、零消耗），正好实测「未找到 Agent」指引卡。
  // 先用同样的清洗后 PATH 复核 claude 确实解析不到——若仍命中会真调规划 Agent，直接拒绝继续。
  const claudeGone = spawnSync('cmd.exe', ['/d', '/s', '/c', 'where claude'], { env: childEnv, windowsHide: true }).status !== 0
  assert.ok(claudeGone, 'PATH 清洗后 where claude 仍命中——指引卡测试会真调规划 Agent，拒绝继续')
  // ⑥ 关闭 Studio 后连接面板仍处展开态，再点「连接配置」会把它收起——这里直接走循环头部的「可视化编排」钮。
  await click('可视化编排入口(AI 编排)', `document.querySelector('#main-tab-panel button[title^="可视化编辑事件来源"]')`)
  await until('编排工作台挂载(AI 编排)', `document.querySelector('[data-config-studio]')`)
  await click('规则/回路 nav(AI 编排)', findText(`document.querySelector('[data-config-studio] nav')`, 'button', '规则 / 回路'))
  await until('顶栏「AI 编排」钮可用', `document.querySelector('[data-config-studio] [data-ai-composer-start] button')?.disabled === false`)
  await click('顶栏「AI 编排」钮', `document.querySelector('[data-config-studio] [data-ai-composer-start] button')`)
  await until('AI 编排面板挂载（输入态）', `document.querySelector('[data-ai-composer]')?.getAttribute('data-ai-state') === 'input'`)
  const composer = `document.querySelector('[data-ai-composer]')`
  const inputOk = await evaluate(`(() => { const p = ${composer}
    const nl = p.querySelector('textarea')
    const chips = [...p.querySelectorAll('button')].filter(b => /^示例 [12]$/.test(b.textContent.trim()))
    const agentChips = [...p.querySelectorAll('[data-agent-chips] button')].map(b => b.textContent.trim())
    const plan = [...p.querySelectorAll('button')].find(b => b.textContent.trim() === '开始规划')
    const llmGate = [...p.querySelectorAll('span')].some(s => s.textContent.includes('先在设置里配置 LLM'))
    return { nl: Boolean(nl), chips: chips.length, agentChips, agent: p.getAttribute('data-plan-agent'),
      planDisabledWhenEmpty: plan?.disabled === true, llmGate } })()`)
  await shot(`ai-composer-input-${theme}`)
  record('⑦a 输入态：NL 框 + 示例 chips + Agent 选择 chips（默认 Claude Code）+ 空文本置灰 + 无 LLM 闸',
    inputOk.nl && inputOk.chips === 2 && inputOk.agentChips.join('/') === 'Claude Code/Codex'
      && inputOk.agent === 'claude' && inputOk.planDisabledWhenEmpty && !inputOk.llmGate, JSON.stringify(inputOk))
  await fill('NL 输入需求', `document.querySelector('[data-ai-composer] textarea')`, '每晚十点把这个仓库当天的提交整理成三句话摘要发给我')
  const planReady = await evaluate(`(() => { const p = ${composer}
    const plan = [...p.querySelectorAll('button')].find(b => b.textContent.trim() === '开始规划')
    return { filled: (p.querySelector('textarea')?.value || '').length > 10, planEnabled: plan?.disabled === false } })()`)
  record('⑦b 填入需求后「开始规划」解禁（文本闸即可，规划不再依赖 LLM 配置）',
    planReady.filled && planReady.planEnabled, JSON.stringify(planReady))
  // Agent 选择态：Codex ↔ Claude Code 双向切换（组件态，根属性 data-plan-agent 跟随）
  await click('选择 Codex chip', findText(`document.querySelector('[data-ai-composer] [data-agent-chips]')`, 'button', 'Codex'))
  await until('规划 Agent 已切到 codex', `${composer}?.getAttribute('data-plan-agent') === 'codex'`)
  await click('切回 Claude Code chip', findText(`document.querySelector('[data-ai-composer] [data-agent-chips]')`, 'button', 'Claude Code'))
  await until('规划 Agent 已切回 claude', `${composer}?.getAttribute('data-plan-agent') === 'claude'`)
  record('⑦c Agent 选择 chips 可切换（claude ↔ codex）', true)
  // 错误指引卡：claude 缺失 → 开始规划毫秒级失败 → 指引卡（安装提示 + 一键切换按钮）
  await click('开始规划', findText(composer, 'button', '开始规划'))
  await until('进入规划态', `${composer}?.getAttribute('data-ai-state') === 'planning'`)
  await until('失败回到输入态并出现指引卡', `${composer}?.getAttribute('data-ai-state') === 'input' && Boolean(document.querySelector('[data-ai-plan-guidance]'))`, 120)
  const guidance = await evaluate(`(() => { const g = document.querySelector('[data-ai-plan-guidance]')
    const btn = [...g.querySelectorAll('button')].find(b => b.textContent.includes('切换到'))
    return { title: [...g.querySelectorAll('strong')].some(s => s.textContent.includes('未找到 claude')),
      hint: g.textContent.includes('npm i -g'), btn: btn?.textContent.trim() || '' } })()`)
  await shot(`ai-composer-guidance-${theme}`)
  record('⑦d claude 缺失 → 指引卡：安装提示 + 「切换到 Codex 并重试」',
    guidance.title && guidance.hint && guidance.btn.includes('切换到 Codex'), JSON.stringify(guidance))
  // 切换按钮：Agent 翻转为 codex 并自动重试 → codex 同样缺失 → 指引卡跟随（命令名与切换目标对调）
  await click('切换到 Codex 并重试', findText(`document.querySelector('[data-ai-plan-guidance]')`, 'button', '切换到 Codex 并重试'))
  await until('已切到 codex 且指引卡仍在', `${composer}?.getAttribute('data-plan-agent') === 'codex' && Boolean(document.querySelector('[data-ai-plan-guidance]'))`, 120)
  const guidance2 = await evaluate(`(() => { const g = document.querySelector('[data-ai-plan-guidance]')
    return { title: [...g.querySelectorAll('strong')].some(s => s.textContent.includes('未找到 codex')),
      btn: ([...g.querySelectorAll('button')].find(b => b.textContent.includes('切换到')))?.textContent.trim() || '' } })()`)
  record('⑦e 切换按钮生效：Agent 翻转为 codex + 重试后指引卡跟随（未找到 codex / 切回 Claude Code）',
    guidance2.title && guidance2.btn.includes('切换到 Claude Code'), JSON.stringify(guidance2))
  await click('关闭 AI 面板', findText(composer, 'button', '关闭'))
  await until('AI 面板已收起', `!document.querySelector('[data-ai-composer]')`)
  // 修订态入口（demo 规则还在）：下拉含 demo 规则 + 已存 JSON 上下文 + 「生成修订」空问题置灰
  await click('顶栏「AI 编排」钮(修订)', `document.querySelector('[data-config-studio] [data-ai-composer-start] button')`)
  await until('AI 编排面板挂载（修订前置）', `${composer}?.getAttribute('data-ai-state') === 'input'`)
  await click('切到修订已有规则', findText(composer, 'button', '修订已有规则'))
  await until('修订态表单出现', `(() => { const p = ${composer}
    return [...p.querySelectorAll('span')].some(s => s.textContent.trim() === '要修订的规则')
      && Boolean(p.querySelector('select'))
      && [...p.querySelectorAll('button')].some(b => b.textContent.trim() === '生成修订') })()`)
  const reviseOk = await evaluate(`(() => { const p = ${composer}
    const rules = [...p.querySelectorAll('select option')].map(o => o.textContent)
    const gen = [...p.querySelectorAll('button')].find(b => b.textContent.trim() === '生成修订')
    const ctx = [...p.querySelectorAll('summary')].some(s => s.textContent.includes('当前已存规则 JSON'))
    return { rules, genDisabled: gen?.disabled === true, ctx } })()`)
  await shot(`ai-composer-revise-${theme}`)
  record('⑦f 修订态入口可达：规则下拉含 demo 规则 + 已存 JSON 上下文 + 「生成修订」空问题置灰',
    reviseOk.rules.length >= 1 && reviseOk.genDisabled && reviseOk.ctx,
    `规则=${reviseOk.rules.join('/')} genDisabled=${reviseOk.genDisabled} ctx=${reviseOk.ctx}`)
  await click('关闭 AI 面板(修订)', findText(composer, 'button', '关闭'))
  await until('AI 面板已收起(修订)', `!document.querySelector('[data-ai-composer]')`)
  // 零规则空态（入口矩阵）：rules.json 清空 + 重载 → firstChain 主推卡出现（primary「说出需求，AI 帮你编排」）
  const rulesPath = isolated.rules
  const rulesDoc = JSON.parse(await readFile(rulesPath, 'utf8'))
  await writeFile(rulesPath, JSON.stringify({ ...rulesDoc, rules: [] }, null, 2), 'utf8')
  await click('重载编排(清空规则)', `[...document.querySelector('[data-config-studio]').querySelectorAll('button')].find(b => b.textContent.trim() === '重载')`)
  await until('firstChain 主推卡出现', `Boolean(document.querySelector('[data-config-studio] [data-ai-composer-first] button'))`)
  const firstOk = await evaluate(`(() => { const b = document.querySelector('[data-config-studio] [data-ai-composer-first] button')
    return { label: b?.textContent.trim(), enabled: b?.disabled === false } })()`)
  await shot(`ai-composer-first-chain-${theme}`)
  record('⑦g 零规则空态主推：primary「说出需求，AI 帮你编排」可点',
    firstOk.enabled && firstOk.label === '说出需求，AI 帮你编排', JSON.stringify(firstOk))
  await click('firstChain 主推钮', `document.querySelector('[data-config-studio] [data-ai-composer-first] button')`)
  await until('主推钮打开 AI 面板', `${composer}?.getAttribute('data-ai-state') === 'input'`)
  await click('关闭 AI 面板(主推)', findText(composer, 'button', '关闭'))
  await until('AI 面板已收起(主推)', `!document.querySelector('[data-ai-composer]')`)
  await click('关闭编排(AI)', `[...document.querySelector('[data-config-studio]').querySelectorAll('button')].find(b => ['关闭', '放弃改动'].includes(b.textContent.trim()))`)
  await until('编排已关闭(AI)', `!document.querySelector('[data-config-studio]')`)

  // ── 渲染层零异常 ──
  const errs = await evaluate(`window.__probeErrors || []`)
  record('渲染层运行期零 error/unhandledrejection', errs.length === 0, errs.slice(0, 3).join(' | '))

  const failed = results.filter((r) => !r.ok)
  process.stdout.write(`\n探针完成：${results.length - failed.length}/${results.length} 项通过；截图目录 ${shotsDir}\n`)
  if (failed.length) {
    process.stdout.write('失败项：\n')
    for (const f of failed) process.stdout.write(`  FAIL ${f.name} — ${f.detail}\n`)
  }
  process.exitCode = failed.length ? 1 : 0
} catch (error) {
  process.stdout.write(`探针异常中断：${error?.message || error}\n宿主 stderr:\n${hostErrors.slice(-2000)}\n`)
  process.exitCode = 1
} finally {
  try {
    await Promise.race([
      cdp?.send('Runtime.evaluate', { expression: 'window.island.quitApp(); true', returnByValue: true }),
      sleep(800)
    ])
  } catch { /* renderer gone */ }
  cdp?.close()
  if (child.exitCode === null) {
    spawnSync('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  }
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try { await rm(sandbox, { recursive: true, force: true }); break } catch (error) { if (attempt === 7) throw error; await sleep(150) }
  }
}
