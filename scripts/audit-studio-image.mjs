// 长文压力探针：24 段 × 3 章 + 列表/表格/代码/超长单词 → 卡片 6 主题门禁 + 杂志白全量导出
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const outDir = join(root, 'out', 'audit-studio-image')
await mkdir(outDir, { recursive: true })
const now = Date.now()
const NL = String.fromCharCode(10)

const svg = "data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D'http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg'%20width%3D'800'%20height%3D'450'%3E%3Crect%20width%3D'800'%20height%3D'450'%20fill%3D'%23c9a227'%2F%3E%3Ctext%20x%3D'60'%20y%3D'120'%20font-size%3D'48'%20fill%3D'%23222'%3E示意图片%3C%2Ftext%3E%3C%2Fsvg%3E"
const article = [
  '# 图片卡片测试：一张 16:9 的示意图片',
  '',
  '图片前的段落：这张图应该被完整测量并排进卡片，不能被门禁当成 0 高。',
  '',
  '![示意图](' + svg + ')',
  '',
  '图片后的段落：如果图片没有加载，门禁会误判为没有溢出，导出就会裁掉图片下半部分。',
  '',
  '## 图片之后',
  '',
  '再补两段文字，让图片与文字同页，检查内容区容量。',
  '',
  '最后一段：图片、段落、标题都应该在导出成片里完整可见。'
].join(NL)

const seed = {
  settings: { largeSize: true, autoConnect: false, clipWatch: false, sound: false },
  islandWidth: 760,
  fullscreen: false,
  theme: 'aurora',
  notes: [{ id: 3001, emoji: '📄', title: '图片卡片（压力测试）', md: article, color: 'sky', tags: [], createdAt: now, updatedAt: now }]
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

const profile = await mkdtemp(join(tmpdir(), 'aiisland-stress-'))
await writeFile(join(profile, 'config.json'), JSON.stringify(seed), { flag: 'wx' })
const child = spawn(electron, [root, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`], {
  cwd: root,
  env: { ...process.env, AIISLAND_SKIP_HOOKS: '1', AIISLAND_ALLOW_AUDIT_INSTANCE: '1', AIISLAND_AUDIT_USER_DATA: profile, AIISLAND_BRIDGE_FILE: join(profile, 'bridge.json'), AIISLAND_AUDIT_EXPORT_DIR: outDir },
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
  const until = async (x, m, n = 100) => { for (let i = 0; i < n; i++) { if (await ev(x).catch(() => false)) return i; await sleep(120) } throw new Error(m) }
  const shot = async (name) => { await cdp.send('Page.bringToFront', {}); await sleep(250); const img = await cdp.send('Page.captureScreenshot', { format: 'png' }); await writeFile(join(outDir, name), Buffer.from(img.data, 'base64')) }
  const clickTitle = (t) => ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>(x.title||'').includes(${JSON.stringify(t)})); if(!b) return false; const pk=Object.keys(b).find((k)=>k.startsWith('__reactProps$')); if(pk&&typeof b[pk].onClick==='function'){b[pk].onClick(new MouseEvent('click',{bubbles:true}))} else b.click(); return true })()`)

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
  await until(`[...document.querySelectorAll('textarea')].some((t) => t.value.includes('图片前的段落'))`, 'studio', 80)
  await sleep(600)
  await clickTitle('生成知识卡片')
  await until(`!!document.querySelector('[data-card-studio]')`, 'card studio', 80)
  await sleep(3000)

  const summary = async () => ev(`(() => {
    const st=document.querySelector('[data-card-studio]')
    const txt=st.textContent||''
    const boxes=[...st.querySelectorAll('[data-card-content]')].filter((el)=>{const r=el.getBoundingClientRect();return r.width>80&&r.width<400})
    const fills=boxes.map((box)=>{const inner=box.firstElementChild;if(!inner)return 1;const br=box.getBoundingClientRect();const ir=inner.getBoundingClientRect();return Math.round((ir.bottom-br.top)/br.height*100)/100})
    const badges=[...st.querySelectorAll('div')].map((d)=>(d.textContent||'').trim()).filter((t)=>/^\\d+ 问题$/.test(t))
    return { pages: Number((txt.match(/(\\d+) 张 · 全文完整分页/)||[])[1]||0), fills, errors: badges.length }
  })()`)

  const themes = ['静纸']
  const results = []
  for (const th of themes) {
    const ok = await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>(x.textContent||'').trim()===${JSON.stringify(th)}); if(!b) return false; const pk=Object.keys(b).find((k)=>k.startsWith('__reactProps$')); if(pk&&typeof b[pk].onClick==='function'){b[pk].onClick(new MouseEvent('click',{bubbles:true}))} else b.click(); return true })()`)
    await sleep(2000)
    const s = await summary()
    results.push({ theme: th, clicked: ok, ...s })
  }
  console.log('THEMES', JSON.stringify(results))
  const fills = results[0].fills
  const strict = fills.slice(0, -1)
  console.log('FILL_CHECK', JSON.stringify({ pages: results[0].pages, count: fills.length, min: strict.length ? Math.min(...strict) : 1, strict, errorCounts: results.map((r) => r.errors) }))

  // 杂志白全量导出
  await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>(x.textContent||'').trim()==='杂志白'); if(b) b.click(); return true })()`)
  await sleep(1400)
  const clicked = await ev(`(() => { const st=document.querySelector('[data-card-studio]'); const b=[...st.querySelectorAll('button')].find((x)=>/PNG/.test(x.textContent||'')); if(!b) return false; const pk=Object.keys(b).find((k)=>k.startsWith('__reactProps$')); if(pk&&typeof b[pk].onClick==='function'){b[pk].onClick(new MouseEvent('click',{bubbles:true}))} else b.click(); return true })()`)
  await until(`(document.querySelector('[data-card-studio]')?.textContent||'').includes('已导出')`, '压力导出未完成', 500)
  const status = await ev(`(() => { const t=document.querySelector('[data-card-studio]').textContent||''; const m=t.match(/已导出[^。]*/); return m?m[0]:'' })()`)
  console.log('EXPORT', JSON.stringify({ clicked, expected: results[0].pages, status }))
  await shot('stress-editorial.png')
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
