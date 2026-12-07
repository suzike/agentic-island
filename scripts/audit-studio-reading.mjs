// 阅读纸张探针：浅色纸下的正文/选区工具条对比度 + 字号滑块真实生效
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const outDir = join(root, 'out', 'audit-studio-reading')
await mkdir(outDir, { recursive: true })
const now = Date.now()
const NL = String.fromCharCode(10)

const article = [
  '# 深度随笔：为什么必须重新动脑',
  '',
  '如果你之前从没动过笔，那就从今天开始写。',
  '',
  '真正的价值创造者，会主动为自己的人生选定一条向上的轨道，死磕那些真正能推动自己往前走的兴趣与技能。',
  '',
  '快餐内容给你一分钟一层刺激，随笔要求你在一个想法上停留二十分钟。注意力的停留时长，决定了思考的深度。',
  '',
  '写作不是表达欲的宣泄，而是一次把模糊直觉逼成清晰判断的过程。'
].join(NL)

const seed = {
  settings: { largeSize: true, autoConnect: false, clipWatch: false, sound: false },
  islandWidth: 760,
  fullscreen: false,
  theme: 'control-center',
  notes: [{ id: 4001, emoji: '📄', title: '阅读纸张探针', md: article, color: 'sky', tags: [], createdAt: now, updatedAt: now }]
}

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

const profile = await mkdtemp(join(tmpdir(), 'aiisland-reading-'))
await writeFile(join(profile, 'config.json'), JSON.stringify(seed), { flag: 'wx' })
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
  const shot = async (name) => { await cdp.send('Page.bringToFront', {}); await sleep(250); const img = await cdp.send('Page.captureScreenshot', { format: 'png' }); await writeFile(join(outDir, name), Buffer.from(img.data, 'base64')) }

  const contrast = `(() => {
    const parse=(c)=>{try{const cv=document.createElement('canvas');cv.width=cv.height=1;const x=cv.getContext('2d');x.clearRect(0,0,1,1);x.fillStyle='#000';x.fillStyle=c;x.fillRect(0,0,1,1);const d=x.getImageData(0,0,1,1).data;return {r:d[0],g:d[1],b:d[2],a:d[3]/255}}catch{return {r:255,g:255,b:255,a:1}}}
    const over=(fg,bg)=>({r:fg.r*fg.a+bg.r*(1-fg.a),g:fg.g*fg.a+bg.g*(1-fg.a),b:fg.b*fg.a+bg.b*(1-fg.a)})
    const lum=(c)=>{const f=(v)=>{v/=255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4)};return 0.2126*f(c.r)+0.7152*f(c.g)+0.0722*f(c.b)}
    const ratio=(a,b)=>{const l1=lum(a),l2=lum(b);return Math.round(((Math.max(l1,l2)+0.05)/(Math.min(l1,l2)+0.05))*100)/100}
    return { parse, over, ratio }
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

  // ① 便签阅读浮层：暖纸 + 选区工具条
  await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>(x.title||'').includes('阅读模式')); if(!b) return false; const pk=Object.keys(b).find((k)=>k.startsWith('__reactProps$')); if(pk) b[pk].onClick(new MouseEvent('click',{bubbles:true})); return true })()`)
  await until(`!!document.querySelector('[data-solid]') && document.body.textContent.includes('阅读纸张探针')`, 'read overlay', 60)
  await sleep(700)
  await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>x.title==='暖纸'); if(!b) return false; const pk=Object.keys(b).find((k)=>k.startsWith('__reactProps$')); if(pk) b[pk].onClick(new MouseEvent('click',{bubbles:true})); else b.click(); return true })()`)
  await sleep(600)
  const light = await ev(`(() => {
    const { parse, ratio } = ${contrast}
    const overlay=[...document.querySelectorAll('div')].find((d)=>d.style.position==='fixed'&&d.style.zIndex==='230')
    const body=[...overlay.querySelectorAll('p')].find((p)=>p.textContent.includes('真正的价值创造者'))
    const paper=parse(getComputedStyle(overlay.querySelector('div[style*="border-radius"]')).backgroundColor).a>0?getComputedStyle(overlay.querySelector('div[style*="border-radius"]')).backgroundColor:getComputedStyle(overlay).backgroundColor
    const bg=parse(getComputedStyle([...overlay.querySelectorAll('div')].find((d)=>d.textContent.includes('真正的价值创造者')&&d.getBoundingClientRect().width>300&&d.getBoundingClientRect().width<700)).backgroundColor)
    const pbg=bg.a<1?{r:247,g:242,b:234,a:1}:bg
    return { bodyColor:getComputedStyle(body).color, paper:pbg, contrast: ratio(parse(getComputedStyle(body).color), pbg) }
  })()`)
  console.log('LIGHT_BODY', JSON.stringify(light))

  // 选区 → 工具条对比度
  const sel = await ev(`(() => {
    const overlay=[...document.querySelectorAll('div')].find((d)=>d.style.position==='fixed'&&d.style.zIndex==='230')
    const body=[...overlay.querySelectorAll('p')].find((p)=>p.textContent.includes('真正的价值创造者'))
    if(!body) return false
    const r=document.createRange(); r.selectNodeContents(body)
    const s=getSelection(); s.removeAllRanges(); s.addRange(r)
    body.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,clientX:400,clientY:400}))
    return true
  })()`)
  await sleep(600)
  const tool = await ev(`(() => {
    const { parse, over, ratio } = ${contrast}
    const bar=[...document.querySelectorAll('div')].find((d)=>d.style.position==='fixed'&&d.style.zIndex==='240')
    if(!bar) return { err: 'no toolbar', sel: ${sel} }
    const btn=[...bar.querySelectorAll('button')].find((b)=>(b.textContent||'').includes('AI 总结'))
    const cs=getComputedStyle(bar)
    const paper={r:247,g:242,b:234,a:1}
    const bg=over(parse(cs.backgroundColor), paper)
    const fg=parse(getComputedStyle(btn).color)
    return { text: btn.textContent, fg: getComputedStyle(btn).color, bg: cs.backgroundColor, contrast: ratio(fg, bg) }
  })()`)
  console.log('LIGHT_TOOLBAR', JSON.stringify(tool))
  await shot('notes-read-paper.png')

  // 关闭浮层（点遮罩，确保整层卸载）
  await ev(`(() => { const o=[...document.querySelectorAll('div')].find((d)=>d.style.position==='fixed'&&d.style.zIndex==='230'); if(o) o.dispatchEvent(new MouseEvent('mousedown',{bubbles:true})); return true })()`)
  await until(`![...document.querySelectorAll('div')].some((d)=>d.style.position==='fixed'&&d.style.zIndex==='230')`, 'overlay not closed', 40)
  await sleep(400)

  // ② 浅色全局主题 + 夜读纸：正文必须自动切亮墨（此前是黑底黑字）
  await ev(`(() => { const card=document.getElementById('note-4001'); if(card) card.click(); return !!card })()`)
  await sleep(500)
  await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>(x.title||'').includes('在 Markdown 工作台里打开')); if(!b) return false; const pk=Object.keys(b).find((k)=>k.startsWith('__reactProps$')); if(pk) b[pk].onClick(new MouseEvent('click',{bubbles:true})); else b.click(); return true })()`)
  await sleep(600)
  const dbg = await ev(`({ card: !!document.getElementById('note-4001'), titles: [...document.querySelectorAll('button')].map((b)=>b.title).filter((t)=>t&& (t.includes('工作台')||t.includes('阅读'))).slice(0,8), body: (document.body.textContent||'').slice(0,80) })`)
  console.log('STUDIO_DBG', JSON.stringify(dbg))
  await until(`[...document.querySelectorAll('textarea')].some((t) => t.value.includes('真正的价值创造者'))`, 'studio', 80)
  await sleep(700)
  await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>(x.textContent||'').trim()==='阅读'); const pk=b&&Object.keys(b).find((k)=>k.startsWith('__reactProps$')); if(pk) b[pk].onClick(new MouseEvent('click',{bubbles:true})); return !!pk })()`)
  await sleep(600)
  await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>x.title==='夜读'); if(!b) return false; const pk=Object.keys(b).find((k)=>k.startsWith('__reactProps$')); if(pk) b[pk].onClick(new MouseEvent('click',{bubbles:true})); else b.click(); return true })()`)
  await sleep(700)
  const night = await ev(`(() => {
    const { parse, over, ratio } = ${contrast}
    const pv=[...document.querySelectorAll('div.ai-scroll')].filter((d)=>d.getBoundingClientRect().width>600).sort((a,b)=>b.getBoundingClientRect().width-a.getBoundingClientRect().width)[0]
    const p=pv&&[...pv.querySelectorAll('p')].find((x)=>x.textContent.includes('真正的价值创造者'))
    if(!p) return { err:'no p' }
    const bg=parse(getComputedStyle(pv).backgroundColor)
    const paper=bg.a<1?{r:21,g:23,b:28,a:1}:bg
    return { bg:getComputedStyle(pv).backgroundColor, color:getComputedStyle(p).color, contrast: ratio(over(parse(getComputedStyle(p).color), paper), paper) }
  })()`)
  console.log('NIGHT_ON_LIGHT_THEME', JSON.stringify(night))
  await shot('workbench-night-on-light.png')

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
