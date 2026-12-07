// 第三轮视觉/回归探针：便签阅读模式的批注渲染 + 工作台阅读纸张 + 卡片填满度
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const outDir = join(root, 'out', 'audit-studio-regression')
await mkdir(outDir, { recursive: true })
const now = Date.now()

const article = [
  '# 深度随笔：为什么必须重新动脑',
  '',
  '如果你之前从没动过笔，那就从今天开始写。',
  '',
  '先叠个甲，我说的绝非上学那会儿老师逼你凑字数的命题作文。我聊的是==g:一样极其强悍的底层武器==：它能让你学得更快、想得更深。',
  '',
  '```island:anno',
  JSON.stringify({ id: 'p1', k: 'ai', q: '一样极其强悍的底层武器', t: '**底层武器**：这是全文的立论句，后面所有论证都围绕它展开。', by: 'ai', at: now }, null, 2),
  '```',
  '',
  '## 一、互联网没死，但它正在慢慢弄死我们',
  '',
  '社交媒体和 AI，毫不夸张地讲，正在对人类文明构成直接威胁。==b:这句话听着像疯话==，但数据支持它。',
  '',
  '真正的价值创造者，会主动为自己的人生选定一条向上的轨道。',
  '',
  '```island:anno',
  JSON.stringify({ id: 'p2', k: 'summary', q: '选定一条向上的轨道', t: '- 先立轨道，再谈效率\n- 兴趣要能推动自己往前走\n- 每周留出固定的深度时间', by: 'ai', at: now }, null, 2),
  '```',
  '',
  '## 二、为什么是随笔',
  '',
  '快餐内容给你一分钟一层刺激，随笔要求你在一个想法上停留二十分钟。注意力的停留时长，决定了思考的深度。',
  '',
  '写作不是表达欲的宣泄，而是一次把模糊直觉逼成清晰判断的过程。你会在第三稿才发现自己真正想说的是什么。',
  '',
  '## 三、三条可执行的练习',
  '',
  '- 短内容：每天写 20 分钟不间断',
  '- 长随笔：每篇只讲清一个观点',
  '- 发布前：朗读一遍再改'
].join('\n')

const seed = {
  settings: { largeSize: true, autoConnect: false, clipWatch: false, sound: false },
  islandWidth: 760,
  fullscreen: false,
  theme: 'aurora',
  notes: [{ id: 2001, emoji: '📄', title: '深度随笔（探针3）', md: article, color: 'sky', tags: [], createdAt: now, updatedAt: now }]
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

const profile = await mkdtemp(join(tmpdir(), 'aiisland-probe3-'))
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
  const until = async (x, m, n = 100) => { for (let i = 0; i < n; i++) { if (await ev(x).catch(() => false)) return; await sleep(120) } throw new Error(m) }
  const shot = async (name) => { await cdp.send('Page.bringToFront', {}); await sleep(250); const img = await cdp.send('Page.captureScreenshot', { format: 'png' }); await writeFile(join(outDir, name), Buffer.from(img.data, 'base64')) }

  await until('!!window.island', 'not ready')
  await until(`(async () => (await window.island.loadState())?.notes?.length === 1)()`, 'state')
  await cdp.send('Page.reload', { ignoreCache: true })
  await until(`!!document.querySelector('[data-main-tab="notes"]')`, 'tabs')
  if (await ev(`!!document.querySelector('.island-paused')`)) await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'`',ctrlKey:true,bubbles:true}));true")
  await until(`!document.querySelector('.island-paused')`, 'paused')
  await ev(`document.querySelector('[data-main-tab="notes"]').click(); true`)
  await until(`!!document.querySelector('.notes-shell .ai-card')`, 'notes')
  await sleep(500)

  // ① 便签阅读模式：批注卡必须渲染（不是 JSON 代码块）
  const eye = await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>(x.title||'').includes('阅读模式')); if(!b) return false; const pk=Object.keys(b).find((k)=>k.startsWith('__reactProps$')); if(pk&&typeof b[pk].onClick==='function'){b[pk].onClick(new MouseEvent('click',{bubbles:true}));return true} b.click(); return true })()`)
  console.log('EYE', eye)
  await until(`!!document.querySelector('[data-solid]') && document.body.textContent.includes('深度随笔（探针3）')`, 'read overlay', 60)
  await sleep(900)
  const read = await ev(`(() => {
    const overlay=[...document.querySelectorAll('div')].find((d)=>d.style.position==='fixed'&&d.style.zIndex==='230')
    if(!overlay) return {err:'no overlay'}
    const t=overlay.textContent||''
    return { rawJson: t.includes('"k": "ai"') || t.includes('"k":"ai"') || t.includes('island:anno'), hasAiTag: t.includes('AI 生成'), hasSummary: t.includes('小结'), len: t.length }
  })()`)
  console.log('READ', JSON.stringify(read))
  await shot('notes-read-mode.png')
  await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>x.title==='关闭'); if(b) b.click(); return true })()`)
  await sleep(600)

  // ②c 金句海报：本地提 10 句 → 多张可挑 → 保存全部
  await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>(x.title||'').startsWith('金句海报（')); if(!b) return false; const pk=Object.keys(b).find((k)=>k.startsWith('__reactProps$')); if(pk) b[pk].onClick(new MouseEvent('click',{bubbles:true})); else b.click(); return true })()`)
  await until(`!!document.querySelector('img[alt="金句海报"]')`, '海报工坊未打开', 100)
  await sleep(700)
  const multi1 = await ev(`(() => { const img=document.querySelector('img[alt="金句海报"]'); const chips=[...document.querySelectorAll('button')].filter((b)=>/^[0-9]{2} · /.test((b.textContent||'').trim())); return { chips: chips.length, w: img.naturalWidth, h: img.naturalHeight, first: chips[0]?(chips[0].textContent||'').slice(0,20):'' } })()`)
  console.log('POSTERS', JSON.stringify(multi1))
  const switched = await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>/^02 · /.test((x.textContent||'').trim())); if(!b) return false; b.click(); return true })()`)
  await sleep(500)
  const multi2 = await ev(`(() => { const img=document.querySelector('img[alt="金句海报"]'); return { srcTail: (img.src||'').slice(-40), w: img.naturalWidth } })()`)
  console.log('POSTER_SWITCH', JSON.stringify(multi2))
  await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>(x.textContent||'').trim()==='杂志'); if(b) b.click(); return !!b })()`)
  await sleep(500)
  await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>(x.textContent||'').trim()==='保存全部'); if(b) b.click(); return !!b })()`)
  await until(`[...document.querySelectorAll('span,div')].some((x)=>(x.textContent||'').includes('已保存')&&(x.textContent||'').includes('张海报'))`, '保存全部未完成', 300)
  const savedMsg = await ev(`[...document.querySelectorAll('span,div')].map((x)=>x.textContent||'').find((t)=>t.includes('张海报')&&t.length<40)||''`)
  console.log('POSTER_SAVE_ALL', JSON.stringify(savedMsg))
  await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>(x.textContent||'').trim()==='关闭'); if(b) b.click(); return true })()`)
  await sleep(500)

  // ②d 自由海报：粘贴两段文字 → 自动分页
  await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>(x.title||'').includes('粘贴或手写文字')); if(!b) return false; const pk=Object.keys(b).find((k)=>k.startsWith('__reactProps$')); if(pk) b[pk].onClick(new MouseEvent('click',{bubbles:true})); else b.click(); return true })()`)
  await until(`!!document.querySelector('textarea[placeholder*="粘贴或手写文字"]')`, '自由海报未打开', 60)
  await ev(`(() => {
    const ta=document.querySelector('textarea[placeholder*="粘贴或手写文字"]')
    const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set
    setter.call(ta,'软件工程里面有两句名言：' + String.fromCharCode(10) + '1. "Premature optimization is the root of all evil." -- Donald Knuth' + String.fromCharCode(10) + '“过早优化是万恶之源”' + String.fromCharCode(10) + '2. "Make it work, make it right, make it fast." -- Kent Beck' + String.fromCharCode(10) + '“先跑起来，然后让它跑对，再跑快”' + String.fromCharCode(10) + 'AI 时代也适用的。')
    ta.dispatchEvent(new Event('input',{bubbles:true}))
    return true
  })()`)
  await sleep(300)
  await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>(x.textContent||'').includes('仅分页')); if(b) b.click(); return !!b })()`)
  await sleep(700)
  const free = await ev(`(() => { const chips=[...document.querySelectorAll('button')].filter((b)=>/^[0-9]{2} · /.test((b.textContent||'').trim())); const img=document.querySelector('img[alt="金句海报"]'); return { chips: chips.length, hasImg: !!img } })()`)
  console.log('FREE_POSTER', JSON.stringify(free))
  await shot('poster-studio.png')

  // ② 工作台：阅读模式 + 雾蓝纸张
  await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>(x.title||'').includes('在 Markdown 工作台里打开')); const pk=b&&Object.keys(b).find((k)=>k.startsWith('__reactProps$')); if(pk) b[pk].onClick(new MouseEvent('click',{bubbles:true})); return !!pk })()`)
  await until(`[...document.querySelectorAll('textarea')].some((t) => t.value.includes('深度随笔'))`, 'studio')
  await sleep(800)
  // ①b 列表项内划线：选区落在某一项里也要能写回（不只段落）
  const listSel = await ev(`(() => {
    const li=[...document.querySelectorAll('li')].find((x)=>(x.textContent||'').includes('短内容'))
    if(!li) return false
    const r=document.createRange(); r.selectNodeContents(li)
    const s=getSelection(); s.removeAllRanges(); s.addRange(r)
    // 直接在挂了 onContextMenu 的预览节点上调用处理函数（透明置顶窗里合成 contextmenu 传递不稳定）
    const holders=[...document.querySelectorAll('div')].filter((d)=>{const pk=Object.keys(d).find((k)=>k.startsWith('__reactProps$')); return pk&&d[pk]&&typeof d[pk].onContextMenu==='function'})
    const el=holders.find((d)=>d.textContent.includes('真正的价值创造者'))||holders[0]
    if(!el) return { err:'no handler' }
    const pk=Object.keys(el).find((k)=>k.startsWith('__reactProps$'))
    el[pk].onContextMenu({ preventDefault(){}, clientX:400, clientY:300 })
    return { hasCtx:true, holders:holders.length, tag: li.tagName }
  })()`)
  await sleep(500)
  const listDbg = await ev(`(() => ({ sel: (window.getSelection()?.toString()||'').slice(0,20), menu: [...document.querySelectorAll('div')].some((d)=>d.style.position==='fixed'&&d.style.width==='288px'), colorBtns: document.querySelectorAll('button[title="重点"]').length }))()`)
  console.log('LIST_DBG', JSON.stringify(listDbg))
  const listClicked = await ev(`(() => { const b=[...document.querySelectorAll('button[title="重点"]')].at(-1); if(!b) return false; b.click(); return true })()`)
  await sleep(500)
  const listMarked = await ev(`[...document.querySelectorAll('textarea')].some((t)=>t.value.includes('- ==短内容') || t.value.includes('==短内容：一分钟一层刺激=='))`)
  console.log('LIST_MARK', JSON.stringify({ listSel, listClicked, listMarked }))

  await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>(x.textContent||'').trim()==='阅读'); const pk=b&&Object.keys(b).find((k)=>k.startsWith('__reactProps$')); if(pk) b[pk].onClick(new MouseEvent('click',{bubbles:true})); return !!pk })()`)
  await sleep(700)
  const swatch = await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>x.title==='雾蓝'); if(!b) return false; const pk=Object.keys(b).find((k)=>k.startsWith('__reactProps$')); if(pk&&typeof b[pk].onClick==='function'){b[pk].onClick(new MouseEvent('click',{bubbles:true}))} else b.click(); return true })()`)
  await sleep(600)
  const paper = await ev(`(() => { const els=[...document.querySelectorAll('div.ai-scroll')].filter((d)=>d.textContent.includes('底层武器')&&!d.querySelector('textarea')); const rows=els.map((el)=>{const cs=getComputedStyle(el);const r=el.getBoundingClientRect();return {bg:cs.backgroundColor,color:cs.color,w:Math.round(r.width),h:Math.round(r.height),inline:el.style.background}}); const label=[...document.querySelectorAll('span')].map((x)=>x.textContent||'').find((t)=>['跟随','暖纸','象牙','雾蓝','松笺','奶油','夜读','石板'].includes(t)) || ''; return { rows, label, swatch: ${swatch} } })()`)
  console.log('PAPER', JSON.stringify(paper))
  await shot('workbench-read-mist.png')
  // 字号滑块：正文必须真的跟着变（旧实现只有标题变）
  const fontBefore = await ev(`(() => { const pv=[...document.querySelectorAll('div.ai-scroll')].filter((d)=>d.getBoundingClientRect().width>600).sort((a,b)=>b.getBoundingClientRect().width-a.getBoundingClientRect().width)[0]; const p=pv&&[...pv.querySelectorAll('p')].find((x)=>x.textContent.includes('底层武器')); return p?getComputedStyle(p).fontSize:'none' })()`)
  const setSize = await ev(`(() => { const s=document.querySelector('input[type=range]'); if(!s) return false; const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; setter.call(s,'21'); s.dispatchEvent(new Event('input',{bubbles:true})); s.dispatchEvent(new Event('change',{bubbles:true})); return true })()`)
  await sleep(700)
  const fontAfter = await ev(`(() => { const pv=[...document.querySelectorAll('div.ai-scroll')].filter((d)=>d.getBoundingClientRect().width>600).sort((a,b)=>b.getBoundingClientRect().width-a.getBoundingClientRect().width)[0]; const p=pv&&[...pv.querySelectorAll('p')].find((x)=>x.textContent.includes('底层武器')); return p?getComputedStyle(p).fontSize:'none' })()`)
  console.log('FONT_SIZE', JSON.stringify({ setSize, fontBefore, fontAfter }))

  // ②b 精读笔记：汇总划线/批注 → 插入文末
  const notesBtn = await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>(x.title||'').includes('精读笔记')); if(!b) return false; const pk=Object.keys(b).find((k)=>k.startsWith('__reactProps$')); if(pk&&typeof b[pk].onClick==='function'){b[pk].onClick(new MouseEvent('click',{bubbles:true}));return true} b.click(); return true })()`)
  await until(`[...document.querySelectorAll('textarea')].some((t)=>t.value.includes('精读笔记 ·'))`, '精读笔记弹窗未打开', 60)
  const notesOut = await ev(`(() => { const ta=[...document.querySelectorAll('textarea')].find((t)=>t.value.includes('精读笔记 ·')); const v=ta?ta.value:''; return { click: ${notesBtn}, len: v.length, marks: v.split(String.fromCharCode(10) + '- ').length - 1, hasQuote: v.includes('底层武器'), hasSummary: v.includes('小结') } })()`)
  console.log('NOTES', JSON.stringify(notesOut))
  await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>(x.textContent||'').trim()==='插入文末'); if(!b) return false; b.click(); return true })()`)
  await sleep(600)
  const inserted = await ev(`(() => { const body=document.body.textContent||''; const modal=[...document.querySelectorAll('textarea')].some((t)=>t.value.includes('精读笔记 ·')); return { modalClosed: !modal, previewHasNotes: body.includes('精读笔记 · 深度随笔（探针3）'), len: body.length } })()`)
  console.log('NOTES_INSERT', JSON.stringify(inserted))

  // ③ 卡片工坊：实测分页后的填满度
  await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>(x.title||'').includes('生成知识卡片')); const pk=b&&Object.keys(b).find((k)=>k.startsWith('__reactProps$')); if(pk) b[pk].onClick(new MouseEvent('click',{bubbles:true})); return !!pk })()`)
  await until(`!!document.querySelector('[data-card-studio]')`, 'card studio', 60)
  await sleep(2000)
  const cards = await ev(`(() => {
    const st=document.querySelector('[data-card-studio]')
    const boxes=[...st.querySelectorAll('[data-card-content]')].filter((el)=>{const r=el.getBoundingClientRect();return r.width>80&&r.width<400})
    const fills=boxes.map((box)=>{const inner=box.firstElementChild;if(!inner)return 1;const br=box.getBoundingClientRect();const ir=inner.getBoundingClientRect();return Math.round((ir.bottom-br.top)/br.height*100)/100})
    return { pages: (st.textContent.match(/(\\d+) 张 · /)||[])[1], fills }
  })()`)
  console.log('CARDS', JSON.stringify(cards))
  await shot('card-studio-full.png')

  // ④ 杂志白回归：装饰线（column）此前被门禁当成正文，导致所有内容页「正文与页脚碰撞」被跳过
  await ev(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>(x.textContent||'').trim()==='杂志白'); if(!b) return false; const pk=Object.keys(b).find((k)=>k.startsWith('__reactProps$')); if(pk&&typeof b[pk].onClick==='function'){b[pk].onClick(new MouseEvent('click',{bubbles:true}))} else b.click(); return true })()`)
  await sleep(2600)
  const ed = await ev(`(() => { const st=document.querySelector('[data-card-studio]'); const txt=st.textContent||''; const badges=[...st.querySelectorAll('div')].map((d)=>d.textContent||'').filter((t)=>t==='1 问题'||t==='2 问题'||t.includes('问题')); return { theme: txt.includes('杂志白'), problemBadges: badges.slice(0,3), pages: (txt.match(/(\d+) 张 · 全文完整分页/)||[])[1] } })()`)
  console.log('EDITORIAL', JSON.stringify(ed))
  await shot('card-editorial.png')
  const clicked = await ev(`(() => { const st=document.querySelector('[data-card-studio]'); const b=[...st.querySelectorAll('button')].find((x)=>/PNG/.test(x.textContent||'')); if(!b) return false; const pk=Object.keys(b).find((k)=>k.startsWith('__reactProps$')); if(pk&&typeof b[pk].onClick==='function'){b[pk].onClick(new MouseEvent('click',{bubbles:true}))} else b.click(); return true })()`)
  console.log('EDITORIAL_CLICK', clicked)
  await until(`(document.querySelector('[data-card-studio]')?.textContent||'').includes('已导出')`, '杂志白导出未完成', 400)
  const exp = await ev(`(() => { const m=(document.querySelector('[data-card-studio]').textContent||'').match(/已导出[^。]*/); return m?m[0]:'' })()`)
  console.log('EDITORIAL_EXPORT', JSON.stringify({ clicked, status: exp }))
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
