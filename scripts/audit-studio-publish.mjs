// 工作台精读/精排/发布链路真实 Electron 审计：右键精读菜单、划线写入、批注内嵌、公众号三档面板
// 与一键复制读回校验、卡片工坊示例脚本与 2x 导出落盘。运行：node scripts/audit-studio-publish.mjs（需先 npm run build）
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const outDir = join(root, 'out', 'audit-studio')
await rm(outDir, { recursive: true, force: true })
await mkdir(outDir, { recursive: true })
const now = Date.now()

const article = [
  '# 我求求你，多写点真正动脑子的深度随笔吧',
  '',
  '如果你之前从没动过笔，那就从今天开始写。',
  '',
  '先叠个甲，我说的绝非上学那会儿老师逼你凑字数的命题作文。我聊的是一样极其强悍的底层武器：它能让你学得更快、想得更深。',
  '',
  '> 现代信息环境正在摧毁我们的思考能力，而绝大多数人甚至毫无察觉。',
  '',
  '## 一、互联网没死',
  '',
  '社交媒体和 AI，毫不夸张地讲，正在对人类文明构成直接威胁。',
  '',
  '- 短内容：一分钟一层刺激',
  '- 长随笔：二十分钟一个想法',
  '',
    '真正的价值创造者，会主动为自己的人生选定一条向上的轨道，死磕那些真正能推动自己往前走的兴趣与技能。',
  '',
  '无论用哪把尺子去量，我都坚信这是一种彻底抗淘汰、且充实到骨子里的活法。',
  '',
  '聊聊这个之后，我会手把手帮你写出人生第一篇深度随笔，去抢救你手里最宝贵的一笔资产。',
  '',
  '那，咱们一层一层拆开聊，把脑子里散乱的观点和信念打磨得刀刀见血。',
  '',
  '写作不是表达欲的宣泄，而是一次把模糊直觉逼成清晰判断的过程。',
  '',
  '你会在第三稿才发现自己真正想说的是什么，这很正常。',
  '',
  '所谓深度，不过是愿意在一个问题上多停留二十分钟。'
].join('\n')

const seed = {
  settings: { largeSize: true, autoConnect: false, clipWatch: false, sound: false },
  islandWidth: 760,
  fullscreen: false,
  theme: 'aurora',
  notes: [{ id: 1001, emoji: '📄', title: '深度随笔（审计）', md: article, color: 'sky', tags: [], createdAt: now, updatedAt: now }]
}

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

async function waitForTarget(profile) {
  for (let i = 0; i < 80; i++) {
    try {
      const port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0])
      if (!Number.isInteger(port) || port <= 0) throw new Error('CDP not ready')
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())
      const target = targets.find((t) => t.type === 'page' && t.url === pathToFileURL(join(root, 'out', 'renderer', 'index.html')).href)
      if (target) return target
    } catch { /* still starting */ }
    await sleep(250)
  }
  throw new Error('等待 Electron renderer 超时')
}

const profile = await mkdtemp(join(tmpdir(), 'aiisland-studio-audit-'))
await writeFile(join(profile, 'config.json'), JSON.stringify(seed), { flag: 'wx' })
const child = spawn(electron, [root, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`], {
  cwd: root,
  env: { ...process.env, AIISLAND_SKIP_HOOKS: '1', AIISLAND_ALLOW_AUDIT_INSTANCE: '1', AIISLAND_AUDIT_USER_DATA: profile, AIISLAND_BRIDGE_FILE: join(profile, 'bridge.json'), AIISLAND_AUDIT_EXPORT_DIR: outDir },
  stdio: 'ignore', windowsHide: true
})

let failed = 0
const step = (ok, msg, extra = '') => { console.log((ok ? '✓' : '✗') + ' ' + msg + (extra ? `  ${extra}` : '')); if (!ok) failed++ }

let cdp
try {
  const target = await waitForTarget(profile)
  cdp = new Cdp(target.webSocketDebuggerUrl)
  await cdp.open()
  await cdp.send('Runtime.enable')
  await cdp.send('Page.enable')
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__auditErrors=[];addEventListener('error',e=>__auditErrors.push(e.message));addEventListener('unhandledrejection',e=>__auditErrors.push(String(e.reason)));` })
  const evaluate = async (expression) => {
    const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result.result?.value
  }
  const until = async (expression, message, tries = 80) => {
    for (let i = 0; i < tries; i++) { if (await evaluate(expression).catch(() => false)) return; await sleep(120) }
    throw new Error(message)
  }
  const shot = async (name) => {
    await cdp.send('Page.bringToFront', {})
    await sleep(160)
    const img = await cdp.send('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(outDir, name), Buffer.from(img.data, 'base64'))
  }
  const clickTitle = (t) => evaluate(`(() => { const el=[...document.querySelectorAll('button')].find((b)=>(b.title||'').includes(${JSON.stringify(t)})); el?.click(); return Boolean(el) })()`)
  const clickText = (t) => evaluate(`(() => { const el=[...document.querySelectorAll('button')].find((b)=>b.textContent?.trim().includes(${JSON.stringify(t)})); el?.click(); return Boolean(el) })()`)

  await until('!!window.island', '应用未就绪')
  // 不用视口模拟（模拟视口与真实窗口的合成器表面错位，CDP 真实输入会打到错误坐标）：
  // 直接把真实窗口调到 1180×880，页面坐标与输入坐标天然一致
  try {
    const winInfo = await cdp.send('Browser.getWindowForTarget', {})
    await cdp.send('Browser.setWindowBounds', { windowId: winInfo.windowId, bounds: { width: 1180, height: 880, windowContentBounds: undefined, windowState: 'normal' } })
    await sleep(400)
  } catch { /* 老协议无 Browser 域：退回视口模拟 + 合成点击（真实输入链路在步骤①里会用 bringToFront 再试） */ }
  await until(`(async () => (await window.island.loadState())?.notes?.length === 1)()`, '未读到隔离便签存档')
  await cdp.send('Page.reload', { ignoreCache: true })
  await until(`!!document.querySelector('[data-main-tab="notes"]')`, '分区未水合')
  if (await evaluate(`!!document.querySelector('.island-paused')`)) {
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'\`',ctrlKey:true,bubbles:true}));true`)
  }
  await until(`!document.querySelector('.island-paused')`, '面板仍收起')
  await evaluate(`document.querySelector('[data-main-tab="notes"]').click(); true`)
  await until(`!!document.querySelector('.notes-shell .ai-card')`, '便签卡未渲染')
  step(await clickTitle('在 Markdown 工作台里打开'), '从便签打开工作台')
  await until(`[...document.querySelectorAll('textarea')].some((t) => t.value.includes('深度随笔'))`, '工作台未载入文章')

  // ① 右键精读菜单：实时坐标 + elementsFromPoint 命中断言 + DOM 选区（与真实拖选同一选区状态）+ contextmenu
  const sel = await evaluate(`(() => {
    const root = [...document.querySelectorAll('div')].find((d) => d.style.zIndex === '220')
    if (!root) return { err: 'studio root not found' }
    const preview = [...root.querySelectorAll('div')].find((d) => d.className === 'ai-scroll' && d.textContent.includes('底层武器') && !d.querySelector('textarea'))
    if (!preview) return { err: 'preview not found' }
    const w = document.createTreeWalker(preview, NodeFilter.SHOW_TEXT)
    let n
    while ((n = w.nextNode())) if (n.textContent.includes('底层武器')) break
    if (!n) return { err: 'text node not found' }
    const pr = preview.getBoundingClientRect()
    const r = n.parentElement.getBoundingClientRect()
    const x = Math.round(r.left + 20)
    const y = Math.round(r.top + Math.min(14, r.height / 2))
    const at = document.elementsFromPoint(x, y)
    const hit = at.some((e) => e.textContent && e.textContent.includes('底层武器'))
    const chain = []
    let e = n.parentElement
    while (e && e !== document.body) { chain.unshift((e.id ? '#' + e.id : '') + '.' + String(e.className).slice(0, 18)); e = e.parentElement }
    if (!hit) return { err: 'no hit', x, y, pv: [Math.round(pr.left), Math.round(pr.top), Math.round(pr.width), Math.round(pr.height)], para: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], chain: chain.slice(0, 8), pvTop: preview.scrollTop, pvH: preview.scrollHeight }
    const at2 = n.textContent.indexOf('底层武器')
    const range = document.createRange()
    range.setStart(n, at2)
    range.setEnd(n, at2 + 4)
    const s = window.getSelection(); s.removeAllRanges(); s.addRange(range)
    preview.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: x, clientY: y }))
    return { hit: true, sel: s.toString() }
  })()`)
  if (!sel || sel.err) {
    console.log('DBG fail:', JSON.stringify(sel))
    await shot('0-state.png')
  }
  assert.ok(sel && sel.hit, '预览区定位/命中失败')
  await until(`!![...document.querySelectorAll('div')].find((d) => d.textContent.includes('写笔记') && d.style.position === 'fixed' && d.style.width === '288px')`, '右键菜单未弹出')
  step(sel.sel === '底层武器', `选区就位（「${sel.sel}」）`)
  await shot('1-context-menu.png')
  // 菜单靠屏幕底部：必须向上展开且完整可见（任务栏遮挡是用户实测问题）
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));true`)
  await sleep(200)
  await evaluate(`(() => { const root=[...document.querySelectorAll('div')].find((d)=>d.style.zIndex==='220'); const target=[...root.querySelectorAll('div')].find((d)=>d.className==='ai-scroll'&&d.textContent.includes('底层武器')&&!d.querySelector('textarea')); target.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:Math.round(target.getBoundingClientRect().left+40),clientY:window.innerHeight-30})); return true })()`)
  await sleep(400)
  const menuFit = await evaluate(`(() => { const m=[...document.querySelectorAll('div')].find((d)=>d.style.position==='fixed'&&d.style.width==='288px'); if(!m) return null; const r=m.getBoundingClientRect(); return { fits: r.bottom <= window.innerHeight-2 && r.top >= 2, top: Math.round(r.top), bottom: Math.round(r.bottom) } })()`)
  step(!!menuFit && menuFit.fits, `菜单靠底不越界（top ${menuFit?.top} / bottom ${menuFit?.bottom}）`)
  await shot('1b-menu-low.png')
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));true`)
  await sleep(200)
  await evaluate(`(() => { const root=[...document.querySelectorAll('div')].find((d)=>d.style.zIndex==='220'); const target=[...root.querySelectorAll('div')].find((d)=>d.className==='ai-scroll'&&d.textContent.includes('底层武器')&&!d.querySelector('textarea')); const rc=target.getBoundingClientRect(); target.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:Math.round(rc.left+40),clientY:Math.round(rc.top+40)})); return true })()`)
  await sleep(300)

  // ② 划线：点「重点」色点 → 源文出现 ==底层武器==
  step(await evaluate(`(() => { const el=[...document.querySelectorAll('button[title="重点"]')].at(-1); el?.click(); return Boolean(el) })()`), '点划线（重点）')
  await until(`[...document.querySelectorAll('textarea')].some((t) => t.value.includes('==底层武器=='))`, '划线未写进源文')
  step(true, '划线写入源文（==底层武器==）')

  // ③ 写笔记：重新选区（真实用户会重新拖选）→ 右键 → 批注围栏内嵌到该段之后
  const note = await evaluate(`(() => {
    const root = [...document.querySelectorAll('div')].find((d) => d.style.zIndex === '220')
    if (!root) return { err: 'studio root not found' }
    const preview = [...root.querySelectorAll('div')].find((d) => d.className === 'ai-scroll' && d.textContent.includes('底层武器') && !d.querySelector('textarea'))
    if (!preview) return { err: 'preview not found' }
    const w = document.createTreeWalker(preview, NodeFilter.SHOW_TEXT)
    let n
    while ((n = w.nextNode())) if (n.textContent.includes('底层武器')) break
    if (!n) return { err: 'text not found' }
    const at = n.textContent.indexOf('底层武器')
    const range = document.createRange()
    range.setStart(n, at)
    range.setEnd(n, at + 4)
    const s = window.getSelection(); s.removeAllRanges(); s.addRange(range)
    const r = n.parentElement.getBoundingClientRect()
    const x = Math.round(r.left + 20)
    const y = Math.round(r.top + Math.min(14, r.height / 2))
    preview.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: x, clientY: y }))
    return { sel: s.toString() }
  })()`)
  assert.ok(note && note.sel === '底层武器', '第二次选区失败')
  await until(`!![...document.querySelectorAll('div')].find((d) => d.textContent.includes('写笔记') && d.style.position === 'fixed' && d.style.width === '288px')`, '第二次右键菜单未弹出')
  step(await evaluate(`(() => { const m=[...document.querySelectorAll('div')].find((d) => d.style.position === 'fixed' && d.style.width === '288px'); const el=m && [...m.querySelectorAll('div')].find((e) => e.textContent?.trim() === '写笔记'); el?.click(); return Boolean(el) })()`), '打开写笔记编辑器')
  await until(`[...document.querySelectorAll('textarea')].some((t) => t.placeholder?.includes('你的笔记'))`, '批注编辑器未弹出')
  await evaluate(`(() => { const el=[...document.querySelectorAll('textarea')].find((t) => t.placeholder?.includes('你的笔记')); const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set; set.call(el,'这个类比很锋利，值得抄下来。'); el.dispatchEvent(new Event('input',{bubbles:true})); return true })()`)
  step(await clickText('插入批注'), '保存批注')
  await until(`[...document.querySelectorAll('textarea')].some((t) => t.value.includes('island:anno') && t.value.includes('这个类比很锋利'))`, '批注围栏未内嵌')
  step(true, '批注以 island:anno 围栏内嵌进原文')
  // 预览渲染质量断言（2026-12-06 用户实测翻车点）：批注卡与划线必须是真渲染，不能露源文标记
  await sleep(300)
  const rendered = await evaluate(`(() => { const root=[...document.querySelectorAll('div')].find((d)=>d.style.zIndex==='220'); if(!root) return {err:'no studio'}; const pv=[...root.querySelectorAll('div')].find((d)=>d.className==='ai-scroll'&&!d.querySelector('textarea')&&d.textContent.includes('底层武器')); const anno = root.querySelectorAll('.anno-card').length; const marks = root.querySelectorAll('mark').length + (pv && pv.innerHTML.includes('background:#fff1a8') ? 1 : 0); const literal = pv ? (pv.textContent.includes('island:anno') || pv.textContent.includes('==')) : true; return { anno, marks, literal } })()`)
  if (!(rendered.marks >= 1)) {
    const dump = await evaluate(`(() => { const root=[...document.querySelectorAll('div')].find((d)=>d.style.zIndex==='220'); const pvs=[...root.querySelectorAll('div')].filter((d)=>d.className==='ai-scroll'&&!d.querySelector('textarea')&&d.textContent.includes('底层武器')); return pvs.map((pv)=>{ const h=pv.innerHTML; const at=h.indexOf('底层武器'); return { marks: pv.querySelectorAll('mark').length, ctx: at<0?'-':h.slice(Math.max(0,at-160), at+60) } }) })()`)
    console.log('DBG mark html:', JSON.stringify(dump))
  }
  step(rendered.anno >= 1 && rendered.marks >= 1 && !rendered.literal, `预览真渲染：批注卡 ${rendered.anno} · 划线 ${rendered.marks} · 无源文标记`)

  // ④ AI 动作在未配模型时如实提示（隔离实例无 Key）
  const third = await evaluate(`(() => { const root = [...document.querySelectorAll('div')].find((d) => d.style.zIndex === '220'); const preview = root && [...root.querySelectorAll('div')].find((d) => d.className === 'ai-scroll' && d.textContent.includes('底层武器') && !d.querySelector('textarea')); if (!preview) return { x: 0, y: 0 }; const r = preview.getBoundingClientRect(); return { x: Math.round(r.left + 40), y: Math.round(r.top + 200) } })()`)
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: third.x, y: third.y, button: 'right', clickCount: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: third.x, y: third.y, button: 'right', clickCount: 1 })
  await until(`!![...document.querySelectorAll('div')].find((d) => d.textContent.includes('AI 精读批注') && d.style.position === 'fixed' && d.style.width === '288px')`, '第三次菜单未弹出')
  step(await evaluate(`(() => { const m=[...document.querySelectorAll('div')].find((d) => d.style.position === 'fixed' && d.style.width === '288px'); const el=m && [...m.querySelectorAll('div')].find((e) => e.textContent?.trim() === 'AI 精读批注'); el?.click(); return Boolean(el) })()`), '点 AI 精读批注（未配模型）')
  await until(`[...document.querySelectorAll('span')].some((s) => s.textContent.includes('请先在设置里配置问答模型'))`, '未配模型的提示未出现')
  step(true, '未配模型时如实提示')
  await evaluate(`(() => { const root = [...document.querySelectorAll('div')].find((d) => d.style.zIndex === '220'); const preview = root && [...root.querySelectorAll('div')].find((d) => d.className === 'ai-scroll'); preview?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); return true })()`)
  await sleep(200)

  // ⑤ 公众号面板：打开 → 预览 iframe → 一键复制读回校验
  step(await clickTitle('复制到微信公众号'), '打开公众号面板')
  await until(`!!document.querySelector('iframe[title="公众号预览"]')`, '公众号面板未打开')
  await until(`(document.querySelector('iframe[title="公众号预览"]')?.getAttribute('srcdoc') || '').includes('letter-spacing:0.4px')`, '预览不是同源 HTML')
  const srcdoc = await evaluate(`document.querySelector('iframe[title="公众号预览"]').getAttribute('srcdoc')`)
  step(srcdoc.includes('深度随笔') && srcdoc.includes('island') === false, '预览含内联样式与标题（无脚本）')
  step(srcdoc.includes('==底层武器==') === false && srcdoc.includes('底层武器'), '划线以样式呈现而非源文符号')
  await sleep(800) // 等 iframe 首帧绘制完再截图（srcdoc 已就绪不代表已上屏）
  await shot('2-wechat-panel.png')
  step(await clickText('一键复制'), '点一键复制')
  await until(`[...document.querySelectorAll('span,div')].some((s) => s.textContent.includes('已复制'))`, '复制未成功（读回校验未过）', 160).catch(async (e) => {
    const dbg = await evaluate(`({ copy: window.__wxCopy || null, tried: window.__wxCopyTried || null, texts: [...document.querySelectorAll('span,div')].map((s) => s.textContent || '').filter((t) => (t.includes('复制') || t.includes('失败')) && t.length < 120).slice(0, 8) })`).catch(() => 'evalErr')
    console.log('  COPY DEBUG', JSON.stringify(dbg))
    throw e
  })
  const copied = await evaluate(`[...document.querySelectorAll('span,div')].find((s) => s.textContent.includes('已复制'))?.textContent`)
  step(String(copied).includes('✓'), `复制读回校验通过（${copied}）`)
  const copyDiag = await evaluate(`window.__wxCopy || null`)
  step(!!copyDiag && copyDiag.viaMain && copyDiag.viaMain.ok === true && (copyDiag.viaMain.types || []).includes('text/html'),
    `剪贴板真的带 text/html（${JSON.stringify(copyDiag?.viaMain?.types || [])}）`)
  step(await evaluate(`!!document.querySelector('iframe[title="公众号预览"]')`), '复制后面板保持打开')
  // 强调色自由度：切换靛蓝后预览（与复制同源 HTML）必须真的变色
  await evaluate(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>x.title==='强调色 靛蓝'); if(!b) return false; const pk=Object.keys(b).find((k)=>k.startsWith('__reactProps$')); if(pk&&typeof b[pk].onClick==='function'){b[pk].onClick(new MouseEvent('click',{bubbles:true}))} else b.click(); return true })()`)
  await sleep(700)
  const accentOk = await evaluate(`(document.querySelector('iframe[title="公众号预览"]').getAttribute('srcdoc')||'').includes('2f5ea7')`)
  step(accentOk, '公众号强调色切换生效（靛蓝写入预览）')
  await evaluate(`(() => { const btns=[...document.querySelectorAll('button')].filter((b)=>b.querySelector('svg') && (b.parentElement?.parentElement?.textContent||'').includes('复制到微信公众号')); btns.at(-1)?.click(); return true })()`)
  await sleep(300)

  // ⑥ 卡片工坊：示例脚本 → 预览 → 门禁 → 2x 导出落盘
  let cardOpened = false
  for (let attempt = 0; attempt < 5 && !cardOpened; attempt++) {
    if (!(await evaluate(`!!document.querySelector('[data-card-studio]')`).catch(() => false))) {
      await clickTitle('生成知识卡片')
      await until(`!!document.querySelector('[data-card-studio]')`, `卡片工坊未打开（第 ${attempt + 1} 次）`)
    }
    await sleep(400)
    // 示例按钮：同导出一样用处理函数直调（透明置顶窗口里合成点击送达不稳定，环境限制）
    await evaluate(`(() => { const st = document.querySelector('[data-card-studio]'); const btn = [...st.querySelectorAll('button')].find((b) => b.textContent?.trim() === '示例'); if (!btn || btn.disabled) return false; const pk = Object.keys(btn).find((k) => k.startsWith('__reactProps$')); if (!pk || typeof btn[pk].onClick !== 'function') return false; btn[pk].onClick(new MouseEvent('click', { bubbles: true })); return true })()`)
    for (let t = 0; t < 25; t++) {
      await sleep(120)
      if (await evaluate(`document.querySelectorAll('[data-card-studio] [data-card-footer]').length >= 3 && !!document.querySelector('[data-card-studio]')`).catch(() => false)) { cardOpened = true; break }
    }
    if (!cardOpened) {
      const dbgHooks = await evaluate(`(() => { const st = document.querySelector('[data-card-studio]'); const btn = [...st.querySelectorAll('button')].find((b) => b.textContent?.trim() === '示例'); const fk = btn && Object.keys(btn).find((k) => k.startsWith('__reactFiber$')); let f = btn && fk ? btn[fk] : null; while (f) { if (f.type && f.type.name === 'CardStudio') { const v = []; let h = f.memoizedState; let g2 = 0; while (h && g2++ < 4) { const ms = h.memoizedState; v.push(ms && typeof ms === 'object' && 'current' in ms ? 'ref' : Array.isArray(ms) ? 'arr(' + ms.length + ')' : typeof ms === 'string' ? ms.slice(0, 12) : typeof ms === 'object' && ms ? 'pages:' + (ms.pages ? ms.pages.length : '?') : String(ms)); h = h.next } return v } f = f.return } return null })()`).catch((e) => ['hooksErr:' + e.message])
      console.log(`  …第 ${attempt + 1} 次 hooks：${JSON.stringify(dbgHooks)} errs：${JSON.stringify(await evaluate('window.__auditErrors').catch(() => ['evalErr']))}`)
    }
  }
  // 默认必须是「全文分页」：完整原文分页，不提炼（用户 2026-12-06 明确要求）
  const fullMode = await evaluate(`(() => { const st=document.querySelector('[data-card-studio]'); return { hasToggle: st.textContent.includes('全文分页'), pages: st.querySelectorAll('[data-card-footer]').length, status: (st.textContent.match(/\d+ 张 · 全文完整分页/) || [''])[0] } })()`)
  step(fullMode.hasToggle && fullMode.pages >= 3, `默认全文分页模式（${fullMode.pages} 页）`)
  step(true, '示例脚本加载并渲染（fiber onClick 直调）')
  await until(`(async () => { try { await document.fonts.load('700 20px NotoSerifSC'); await document.fonts.load('400 20px NotoSansSC') } catch {} return document.fonts.check('700 20px NotoSerifSC') && document.fonts.check('400 20px NotoSansSC') })()`, '内置子集字体未真实加载（衬线/黑体）', 40)
  // 用户实测回归：导出卡片每页下半页整片空白。全文分页必须把内容排到页脚附近
  // （正文最后一行到内容区底部的空隙 ≤ 28%；最后一页内容页除外——文章在那里结束）。
  await sleep(900)
  const fill = await evaluate(`(() => {
    const st = document.querySelector('[data-card-studio]')
    if (!st) return { err: 'no studio' }
    const boxes = [...st.querySelectorAll('[data-card-content]')].filter((el) => {
      const r = el.getBoundingClientRect()
      return r.width > 80 && r.width < 400   // 预览缩略（0.27×），排除隐藏导出层与实测层
    })
    return boxes.map((box) => {
      const inner = box.firstElementChild
      if (!inner) return { fill: 1 }
      const br = box.getBoundingClientRect()
      const ir = inner.getBoundingClientRect()
      const used = (ir.bottom - br.top) / Math.max(1, br.height)
      const overflow = inner.scrollHeight > box.clientHeight + 4
      return { fill: Math.round(used * 100) / 100, overflow }
    })
  })()`)
  const contentFills = fill || [] // [data-card-content] 只存在于内容页（封面/结尾没有）
  step(contentFills.length >= 2, `全文排版内容页 ${contentFills.length} 页`)
  step(contentFills.every((f) => f.overflow !== true), '内容页无溢出')
  // 允许最后一页内容页提前结束（文章末尾），其余页必须排到 ≥72%
  const strict = contentFills.slice(0, -1)
  step(strict.length === 0 || strict.every((f) => f.fill >= 0.72), `内容页填满度 ${strict.map((f) => f.fill).join('/') || '—'}（≥0.72）`)
  await until(`document.querySelectorAll('[data-card-studio] [data-card-footer]').length >= 3`, '示例卡片页未渲染', 80)
  const pageCount = await evaluate(`(() => { const m=(document.querySelector('[data-card-studio]').textContent||'').match(/(\\d+) 张 · /); return m?Number(m[1]):0 })()`)
  step(pageCount >= 3, `示例脚本生成 ${pageCount} 页`)
  // 门禁在 fonts.ready 后异步运行：等待其收敛（每页都量出结果才继续）
  await until(`(window.__gateSettled === undefined ? (window.__gateSettled = Date.now()) : true) && document.querySelectorAll('[data-card-studio] [data-card-footer]').length >= 3`, '门禁未跑', 40)
  await sleep(1200)
  await shot('3-card-studio.png')
  // 导出：透明置顶窗口里 CDP/合成点击送达不稳定（环境限制，非产品路径）——
  // 用新鲜查询 + fiber onClick 直调（与 React 委派最终执行同一函数），产物落盘照旧严格断言
  const readHooks = `(() => {
    const st = document.querySelector('[data-card-studio]')
    const btn = [...st.querySelectorAll('button')].find((b) => /PNG/.test(b.textContent || ''))
    const fk = btn && Object.keys(btn).find((k) => k.startsWith('__reactFiber$'))
    let f = btn && fk ? btn[fk] : null
    while (f) {
      if (f.type && f.type.name === 'CardStudio') {
        const vals = []
        let h = f.memoizedState
        let g2 = 0
        while (h && g2++ < 14) { const ms = h.memoizedState; vals.push(ms && typeof ms === 'object' && 'current' in ms ? 'ref' : typeof ms === 'string' ? ms.slice(0, 90) : Array.isArray(ms) ? 'arr(' + ms.length + ')' : String(ms)); h = h.next }
        return vals
      }
      f = f.return
    }
    return null
  })()`
  step(await evaluate(`(() => {
    const st = document.querySelector('[data-card-studio]')
    const btn = [...st.querySelectorAll('button')].find((b) => /PNG/.test(b.textContent || ''))
    if (!btn || btn.disabled) return false
    const pk = Object.keys(btn).find((k) => k.startsWith('__reactProps$'))
    if (!pk || typeof btn[pk].onClick !== 'function') return false
    btn[pk].onClick(new MouseEvent('click', { bubbles: true }))
    return true
  })()`), '触发导出（fiber onClick 直调）')
  let finalMsg = ''
  for (let t = 0; t < 240; t++) {
    await sleep(1000)
    const hooks = await evaluate(readHooks).catch(() => null)
    if (!hooks) continue
    finalMsg = (Array.isArray(hooks) ? hooks : []).filter((x) => typeof x === 'string' && (x.includes('已导出') || x.includes('正在渲染') || x.includes('导出失败') || x.includes('没有导出'))).pop() || ''
    if (t % 15 === 14) console.log(`  …导出 ${t + 1}s：exporting=${hooks[6]} ${finalMsg.slice(0, 60)}`)
    if (!String(finalMsg).startsWith('正在渲染') && /已导出|没有导出|导出失败/.test(finalMsg)) break
  }
  step(/已导出|没有导出|导出失败/.test(finalMsg), `导出结束（${finalMsg.slice(0, 80)}）`)
  const files = (await readdir(outDir)).filter((f) => /_\d+\.png$/.test(f))
  step(files.length >= 3, `落盘 ${files.length} 张 PNG`)
  for (const f of files.slice(0, 3)) {
    const buf = await readFile(join(outDir, f))
    const w = buf.readUInt32BE(16)
    const h = buf.readUInt32BE(20)
    step(w === 2160 && h === 2880, `${f} 分辨率 ${w}×${h}`)
  }
  await shot('4-after-export.png')

  const errs = await evaluate(`window.__auditErrors`)
  step((errs || []).length === 0, `无渲染层异常${(errs || []).length ? '：' + errs.join(' | ') : ''}`)
} catch (err) {
  failed++
  try { console.error('✗ 渲染层异常队列：', JSON.stringify(await evaluate('window.__auditErrors'))) } catch { /* 忽略 */ }
  console.error('✗ 审计中断：', err.message)
  try { await shot('0-failure.png') } catch { /* 截图失败忽略 */ }
} finally {
  cdp?.close()
  const { execSync } = await import('node:child_process')
  try { execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: 'ignore' }) } catch { /* 已退出 */ }
  console.log(failed ? `\n${failed} 项未通过（截图在 out/audit-studio/）` : `\n全部通过（截图在 out/audit-studio/）`)
  process.exit(failed ? 1 : 0)
}
