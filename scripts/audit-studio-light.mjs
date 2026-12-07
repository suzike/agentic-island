// 亮色编辑模式浮层对比度系统排查：AI 菜单 / 插入块 / 表格 / Emoji / 导出 / 速查 / 右键菜单
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const outDir = join(root, 'out', 'audit-studio-light')
await mkdir(outDir, { recursive: true })
const NL = String.fromCharCode(10)
const now = Date.now()

const article = [
  '# 亮色浮层排查',
  '',
  '这是一段用于右键菜单测试的正文，包含足够多的文字让菜单出现在视口内。',
  '',
  '第二段：真正的价值创造者，会主动为自己的人生选定一条向上的轨道。',
  '',
  '## 小标题',
  '',
  '- 列表项一',
  '- 列表项二'
].join(NL)

const seed = {
  settings: { largeSize: true, autoConnect: false, clipWatch: false, sound: false },
  islandWidth: 760,
  fullscreen: false,
  theme: 'control-center',
  notes: [{ id: 6001, emoji: '📄', title: '亮色浮层排查', md: article, color: 'sky', tags: [], createdAt: now, updatedAt: now }]
}
const profile = await mkdtemp(join(tmpdir(), 'aiisland-light-'))
await writeFile(join(profile, 'config.json'), JSON.stringify(seed), { flag: 'wx' })

class Cdp {
  constructor(url) { this.seq = 0; this.pending = new Map(); this.ws = new WebSocket(url) }
  async open() {
    await new Promise((res, rej) => { this.ws.addEventListener('open', res, { once: true }); this.ws.addEventListener('error', rej, { once: true }) })
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data))
      const w = this.pending.get(m.id)
      if (!w) return
      this.pending.delete(m.id)
      if (m.error) w.reject(new Error(m.error.message)); else w.resolve(m.result)
    })
  }
  send(method, params = {}) { const id = ++this.seq; return new Promise((res, rej) => { this.pending.set(id, { resolve: res, reject: rej }); this.ws.send(JSON.stringify({ id, method, params })) }) }
  close() { this.ws.close() }
}

const child = spawn(electron, [root, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`], {
  cwd: root,
  env: { ...process.env, AIISLAND_SKIP_HOOKS: '1', AIISLAND_ALLOW_AUDIT_INSTANCE: '1', AIISLAND_AUDIT_USER_DATA: profile, AIISLAND_BRIDGE_FILE: join(profile, 'bridge.json') },
  stdio: 'ignore', windowsHide: true
})

let cdp
try {
  let target
  for (let i = 0; i < 120 && !target; i++) {
    try {
      const port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0])
      const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())
      target = list.find((t) => t.type === 'page' && t.url === pathToFileURL(join(root, 'out', 'renderer', 'index.html')).href)
    } catch { /* wait */ }
    if (!target) await sleep(250)
  }
  if (!target) throw new Error('no target')
  cdp = new Cdp(target.webSocketDebuggerUrl)
  await cdp.open()
  await cdp.send('Runtime.enable')
  await cdp.send('Page.enable')
  const ev = async (expression) => {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
    return r.result?.value
  }
  const until = async (x, m, n = 100) => { for (let i = 0; i < n; i++) { if (await ev(x).catch(() => false)) return; await sleep(120) } throw new Error(m) }
  const shot = async (name) => { await cdp.send('Page.bringToFront', {}); await sleep(200); const img = await cdp.send('Page.captureScreenshot', { format: 'png' }); await writeFile(join(outDir, name), Buffer.from(img.data, 'base64')) }
  const clickTitle = (t) => ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>(x.title||'').includes(${JSON.stringify(t)})); if(!b) return false; const pk=Object.keys(b).find((k)=>k.startsWith('__reactProps$')); if(pk&&typeof b[pk].onClick==='function'){b[pk].onClick(new MouseEvent('click',{bubbles:true}))} else b.click(); return true })()`)

  const contrast = `(() => {
    const toRgba=(c)=>{try{const cv=document.createElement('canvas');cv.width=cv.height=1;const x=cv.getContext('2d');x.clearRect(0,0,1,1);x.fillStyle='#000';x.fillStyle=c;x.fillRect(0,0,1,1);const d=x.getImageData(0,0,1,1).data;return {r:d[0],g:d[1],b:d[2],a:d[3]/255}}catch{return {r:255,g:255,b:255,a:1}}}
    const over=(fg,bg)=>({r:fg.r*fg.a+bg.r*(1-fg.a),g:fg.g*fg.a+bg.g*(1-fg.a),b:fg.b*fg.a+bg.b*(1-fg.a),a:1})
    const lum=(c)=>{const f=(v)=>{v/=255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4)};return 0.2126*f(c.r)+0.7152*f(c.g)+0.0722*f(c.b)}
    const ratio=(a,b)=>{const l1=lum(a),l2=lum(b);return Math.round(((Math.max(l1,l2)+0.05)/(Math.min(l1,l2)+0.05))*100)/100}
    return { toRgba, over, ratio }
  })()`

  await until('!!window.island', 'not ready')
  await until(`(async () => (await window.island.loadState())?.notes?.length === 1)()`, 'state')
  await cdp.send('Page.reload', { ignoreCache: true })
  await until(`!!document.querySelector('[data-main-tab="notes"]')`, 'tabs')
  if (await ev(`!!document.querySelector('.island-paused')`)) await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'`',ctrlKey:true,bubbles:true}));true")
  await until(`!document.querySelector('.island-paused')`, 'paused')
  await ev(`document.querySelector('[data-main-tab="notes"]').click(); true`)
  await until(`!!document.querySelector('.notes-shell .ai-card')`, 'notes')
  await sleep(400)
  await clickTitle('在 Markdown 工作台里打开')
  await until(`[...document.querySelectorAll('textarea')].some((t) => t.value.includes('亮色浮层排查'))`, 'studio', 80)
  await sleep(600)
  await clickTitle('亮色编辑')
  await sleep(600)

  const sample = async (trigger) => {
    const clicked = await clickTitle(trigger)
    await sleep(400)
    const r = await ev(`(() => {
      const { toRgba, over, ratio } = ${contrast}
      const pops=[...document.querySelectorAll('div')].filter((d)=>d.style.position==='absolute'&&Number(d.style.zIndex||0)>=4&&d.getBoundingClientRect().width>120&&getComputedStyle(d).backgroundColor!=='rgba(0, 0, 0, 0)')
      const el=pops.at(-1)
      if(!el) return { missing:true, candidates:[...document.querySelectorAll('div')].filter((d)=>getComputedStyle(d).position==='absolute').map((d)=>({z:d.style.zIndex,w:Math.round(d.getBoundingClientRect().width),t:(d.textContent||'').slice(0,14)})).slice(-8) }
      const cs=getComputedStyle(el)
      const bg=toRgba(cs.backgroundColor)
      const fg=toRgba(cs.color)
      const text=(el.textContent||'').slice(0,20)
      return { bg:cs.backgroundColor, fg:cs.color, contrast: ratio(over(fg,bg), bg), text }
    })()`)
    // 关闭：Esc 分层先关菜单
    await ev("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));true")
    await sleep(250)
    return { trigger, clicked, ...r }
  }

  const results = []
  for (const t of ['AI 增强（对选区/全文）', '插入块', '表格生成器', 'Emoji', '导出 PDF/HTML/TXT/MD', '快捷键速查', 'Markdown 速查']) {
    results.push(await sample(t))
  }
  console.log('POPOVERS', JSON.stringify(results))
  await shot('light-popovers.png')

  // 右键菜单（段落选区）
  const ctxOpen = await ev(`(() => {
    const p=[...document.querySelectorAll('p')].find((x)=>x.textContent.includes('真正的价值创造者'))
    if(!p) return { err:'no p' }
    const r=document.createRange(); r.selectNodeContents(p)
    const s=getSelection(); s.removeAllRanges(); s.addRange(r)
    const holders=[...document.querySelectorAll('div')].filter((d)=>{const pk=Object.keys(d).find((k)=>k.startsWith('__reactProps$')); return pk&&d[pk]&&typeof d[pk].onContextMenu==='function'})
    const el=holders.find((d)=>d.textContent.includes('真正的价值创造者'))||holders[0]
    if(!el) return { err:'no handler' }
    const pk=Object.keys(el).find((k)=>k.startsWith('__reactProps$'))
    el[pk].onContextMenu({ preventDefault(){}, clientX:420, clientY:320 })
    return { opened: true }
  })()`)
  await sleep(500)
  const ctxSample = await ev(`(() => {
    const { toRgba, over, ratio } = ${contrast}
    const menu=[...document.querySelectorAll('div')].find((d)=>d.style.position==='fixed'&&d.style.zIndex==='260')
    if(!menu) return { err:'no menu' }
    const cs=getComputedStyle(menu)
    const bg=toRgba(cs.backgroundColor)
    const fg=toRgba(cs.color)
    return { bg:cs.backgroundColor, fg:cs.color, contrast: ratio(over(fg,bg), bg) }
  })()`)
  const ctx = { ...ctxOpen, ...ctxSample }
  console.log('CTX_MENU', JSON.stringify(ctx))
  await shot('light-ctx-menu.png')

  // 卡片工坊在亮色编辑模式下：侧栏标签/输入必须恢复深底浅字
  await ev("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));true")
  await sleep(300)
  await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>(x.title||'').includes('生成知识卡片')); if(!b) return false; const pk=Object.keys(b).find((k)=>k.startsWith('__reactProps$')); if(pk) b[pk].onClick(new MouseEvent('click',{bubbles:true})); else b.click(); return true })()`)
  await until(`!!document.querySelector('[data-card-studio]')`, '卡片工坊未打开', 60)
  await sleep(800)
  const cardUi = await ev(`(() => {
    const { toRgba, over, ratio } = ${contrast}
    const st=document.querySelector('[data-card-studio]')
    const label=[...st.querySelectorAll('div')].find((d)=>(d.textContent||'').trim()==='卡片模式')
    const input=st.querySelector('input')
    const panelBg=toRgba(getComputedStyle(st).backgroundColor)
    return { label: label?getComputedStyle(label).color:'none', contrast: label?ratio(toRgba(getComputedStyle(label).color), panelBg):0, input: input?getComputedStyle(input).color:'none', bg: getComputedStyle(st).backgroundColor }
  })()`)
  console.log('CARD_STUDIO_LIGHT', JSON.stringify(cardUi))
  await shot('light-card-studio.png')

  const errs = await ev('window.__auditErrors || []')
  console.log('ERRORS', JSON.stringify(errs))
} catch (e) {
  console.error('PROBE FAIL', e.message)
} finally {
  cdp?.close()
  const { execSync } = await import('node:child_process')
  try { execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: 'ignore' }) } catch { /* ignore */ }
  process.exit(0)
}
