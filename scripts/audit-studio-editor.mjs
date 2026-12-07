// 编辑器状态探针：打开外部 .md 后不覆盖原便签 + 焦点离开编辑区后的撤销/重做
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const outDir = join(root, 'out', 'audit-studio-editor')
await mkdir(outDir, { recursive: true })
const NL = String.fromCharCode(10)
const now = Date.now()

const profile = await mkdtemp(join(tmpdir(), 'aiisland-editor-'))
const mdFile = join(profile, '外部文章.md')
const fileBody = ['# 外部文章', '', '这是外部 .md 的唯一内容标记：EXTERNAL-MD-MARK。', '', '第二段。'].join(NL)
await writeFile(mdFile, fileBody)

const noteBody = ['# 便签原文', '', '这是便签 A 的唯一内容标记：NOTE-A-MARK。'].join(NL)
const seed = {
  settings: { largeSize: true, autoConnect: false, clipWatch: false, sound: false },
  islandWidth: 760,
  fullscreen: false,
  theme: 'aurora',
  notes: [{ id: 5001, emoji: '📄', title: '便签 A', md: noteBody, color: 'sky', tags: [], createdAt: now, updatedAt: now }]
}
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
  env: {
    ...process.env, AIISLAND_SKIP_HOOKS: '1', AIISLAND_ALLOW_AUDIT_INSTANCE: '1',
    AIISLAND_AUDIT_USER_DATA: profile, AIISLAND_BRIDGE_FILE: join(profile, 'bridge.json'),
    AIISLAND_AUDIT_OPEN_MD: mdFile
  },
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
  const clickTitle = (t) => ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>(x.title||'').includes(${JSON.stringify(t)})); if(!b) return false; const pk=Object.keys(b).find((k)=>k.startsWith('__reactProps$')); if(pk&&typeof b[pk].onClick==='function'){b[pk].onClick(new MouseEvent('click',{bubbles:true}))} else b.click(); return true })()`)
  const editorVal = () => ev(`(() => { const ta=[...document.querySelectorAll('textarea')].find((t)=>t.value.includes('MARK')||t.value.includes('EXTERNAL')); return ta?ta.value:'' })()`)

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
  await until(`[...document.querySelectorAll('textarea')].some((t) => t.value.includes('NOTE-A-MARK'))`, 'studio', 80)
  await sleep(500)

  // ⓪ 亮色编辑模式：顶栏共享控件必须仍可读（此前 ink 令牌是深色主题的近白色）
  await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>x.title==='亮色编辑'); if(!b) return false; const pk=Object.keys(b).find((k)=>k.startsWith('__reactProps$')); if(pk) b[pk].onClick(new MouseEvent('click',{bubbles:true})); else b.click(); return true })()`)
  await sleep(600)
  const lightUi = await ev(`(() => {
    const toRgba=(c)=>{try{const cv=document.createElement('canvas');cv.width=cv.height=1;const x=cv.getContext('2d');x.clearRect(0,0,1,1);x.fillStyle='#000';x.fillStyle=c;x.fillRect(0,0,1,1);const d=x.getImageData(0,0,1,1).data;return {r:d[0],g:d[1],b:d[2],a:d[3]/255}}catch{return {r:0,g:0,b:0,a:1}}}
    const lum=(c)=>{const f=(v)=>{v/=255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4)};return 0.2126*f(c.r)+0.7152*f(c.g)+0.0722*f(c.b)}
    const ratio=(a,b)=>{const l1=lum(a),l2=lum(b);return Math.round(((Math.max(l1,l2)+0.05)/(Math.min(l1,l2)+0.05))*100)/100}
    const btn=[...document.querySelectorAll('button')].find((x)=>(x.title||'').includes('关闭（自动保存到便签）'))
    if(!btn) return { err:'no close btn' }
    const paper={r:250,g:249,b:246,a:1}
    return { color:getComputedStyle(btn).color, contrast: ratio(toRgba(getComputedStyle(btn).color), paper) }
  })()`)
  console.log('LIGHT_UI', JSON.stringify(lightUi))
  await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>x.title==='暗色编辑'); if(!b) return false; const pk=Object.keys(b).find((k)=>k.startsWith('__reactProps$')); if(pk) b[pk].onClick(new MouseEvent('click',{bubbles:true})); else b.click(); return true })()`)
  await sleep(400)

  // ① 打开外部 .md → 内容替换 + 与便签脱钩
  await clickTitle('打开本地 .md')
  await until(`[...document.querySelectorAll('textarea')].some((t) => t.value.includes('EXTERNAL-MD-MARK'))`, '外部文件未打开', 80)
  await sleep(500)
  const stateAfterOpen = await ev(`(async () => { const s=await window.island.loadState(); return { notes: s.notes.length, md: s.notes[0]?.md || '' } })()`)
  console.log('OPEN_FILE', JSON.stringify({ noteCount: stateAfterOpen.notes, noteStillOriginal: stateAfterOpen.md.includes('NOTE-A-MARK'), fileShown: (await editorVal()).includes('EXTERNAL-MD-MARK') }))

  // 保存 → 只写文件，不新建/覆盖便签
  await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>(x.textContent||'').trim()==='保存'); if(b) b.click(); return !!b })()`)
  await sleep(900)
  const afterSave = await ev(`(async () => { const s=await window.island.loadState(); return { notes: s.notes.length, md: s.notes[0]?.md || '' } })()`)
  const disk = await readFile(mdFile, 'utf8')
  console.log('SAVE_FILE', JSON.stringify({ noteCount: afterSave.notes, noteStillOriginal: afterSave.md.includes('NOTE-A-MARK'), diskHasExternal: disk.includes('EXTERNAL-MD-MARK') }))

  // ② 撤销/重做：焦点离开编辑区后 Ctrl+Z / Ctrl+Y
  await ev(`(() => { const ta=[...document.querySelectorAll('textarea')].find((t)=>t.value.includes('EXTERNAL-MD-MARK')); if(!ta) return false; ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); return true })()`)
  await sleep(200)
  await cdp.send('Input.insertText', { text: ' REDO-TARGET' })
  await sleep(700)
  const edited = await editorVal()
  // 焦点移到预览（触发全局快捷键分支）
  await ev(`(() => { const pv=[...document.querySelectorAll('div.ai-scroll')].find((d)=>d.getBoundingClientRect().width>400); pv?.dispatchEvent(new MouseEvent('mousedown',{bubbles:true})); return !!pv })()`)
  await sleep(200)
  await ev("window.dispatchEvent(new KeyboardEvent('keydown',{key:'z',ctrlKey:true,bubbles:true}));true")
  await sleep(400)
  const undone = await editorVal()
  await ev("window.dispatchEvent(new KeyboardEvent('keydown',{key:'y',ctrlKey:true,bubbles:true}));true")
  await sleep(400)
  const redone = await editorVal()
  console.log('UNDO_REDO', JSON.stringify({ edited: edited.includes('REDO-TARGET'), undone: !undone.includes('REDO-TARGET'), redone: redone.includes('REDO-TARGET'), redoneKeepsFile: redone.includes('EXTERNAL-MD-MARK') }))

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
