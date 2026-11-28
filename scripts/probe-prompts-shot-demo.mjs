// 一次性探针（视觉精修自验）：隔离实例注入带颜色标记的演示提示词库后打开「提示词」分区并截图。
// 与 probe-prompts-shot.mjs 的差别：先经 window.island.promptsSave 写入演示库再 reload（App 水合时
// applySeedIfEmpty 看到 seedAt 不会再注入），这样列表色条/色点与 hero 带才可见；并支持 editor 模式。
// 用法：npm run build 后 node scripts/probe-prompts-shot-demo.mjs [输出路径] [视口宽度] [menu|editor|list]
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const out = process.argv[2] || join(root, 'screenshots', 'probe-prompts-demo.png')
const viewWidth = Number(process.argv[3]) || 1440
const mode = process.argv[4] || '' // 'menu'=⋯浮层 | 'editor'=编辑态 | 'list'=只截列表 | ''=选中首行详情
const themeKey = process.argv[5] || '' // 可选：主题 key（如 control-center，验浅色观感）
const electron = process.env.ELECTRON_BIN || join(root, 'node_modules', 'electron', 'dist', 'electron.exe')

// 演示库：6 色全用上 + 变量 + 分区标题 + 置顶 + 使用/评分，覆盖列表卡、分组色点、hero 带的全部身份面
const demoLibrary = {
  version: 1,
  seedAt: 1, // 防 App 水合时 applySeedIfEmpty 再注入种子
  updatedAt: Date.now(),
  groups: [
    { id: 'g-vibe', name: 'Vibe Coding', parentId: null, order: 0 },
    { id: 'g-lang', name: 'LangGPT 模板', parentId: null, order: 1 },
    { id: 'g-qc', name: '质量工具箱', parentId: 'g-vibe', order: 0 }
  ],
  prompts: [
    {
      id: 'd-review', title: '代码审查', groupId: 'g-vibe', order: 0, kind: 'snippet', color: 'amber',
      tags: ['代码审查', '质量'], summary: '按严重度分级输出问题清单，给出文件:行号与修复建议', useCount: 12,
      createdAt: Date.now() - 86400e3 * 9, updatedAt: Date.now() - 3600e3 * 2,
      rating: { good: 9, bad: 1 }, lastUsedAt: Date.now() - 3600e3 * 2,
      vars: [{ name: 'language', defaultValue: 'TypeScript' }, { name: 'code', required: true, desc: '待审查的代码变更' }],
      body: [
        '请审查以下 {{language}} 代码变更，按严重度分级输出问题清单：',
        '',
        '**审查维度**：正确性、边界条件、并发安全、错误处理、性能、可读性。',
        '',
        '```',
        '{{code}}',
        '```',
        '',
        '**输出格式**：每条问题给出 `文件:行号`、严重度（高/中/低）、问题描述、修复建议。',
        '若变更整体健康，明确说"可以合入"并给一句理由。'
      ].join('\n')
    },
    {
      id: 'd-langgpt', title: 'LangGPT 角色模板', groupId: 'g-lang', order: 1, kind: 'snippet', color: 'blue',
      tags: ['LangGPT', '结构化'], useCount: 4,
      createdAt: Date.now() - 86400e3 * 5, updatedAt: Date.now() - 86400e3,
      vars: [{ name: 'expert', defaultValue: '前端架构' }, { name: 'constraints', desc: '一行一条约束' }],
      body: [
        '# Role: {{expert}} 专家',
        '',
        '## Profile',
        '- language: 中文',
        '- description: 只交付可验证的答案，先给结论再给依据',
        '',
        '# Constraints',
        '- {{constraints}}',
        '- 不确定时先澄清再作答，绝不编造引用',
        '',
        '# Initialization',
        '作为 {{expert}} 专家，用中文按上述约束回答用户问题。'
      ].join('\n')
    },
    {
      id: 'd-split', title: '需求拆解', groupId: 'g-vibe', order: 2, kind: 'method', color: 'green',
      tags: ['规划', '需求'], summary: '拆成可独立交付的任务清单，先依赖图后实施顺序', useCount: 5,
      createdAt: Date.now() - 86400e3 * 3, updatedAt: Date.now() - 3600e3 * 30,
      vars: [{ name: 'requirement', required: true }],
      body: '把以下需求拆解为可独立交付的任务清单：\n\n{{requirement}}\n\n**输出**：每个任务给 [标题 / 验收标准 / 依赖 / 规模]，先给依赖图再给实施顺序。'
    },
    {
      id: 'd-bug', title: 'Bug 定位', groupId: 'g-qc', order: 3, kind: 'snippet', color: 'purple',
      tags: ['调试'], summary: '根据现象与日志定位根因，给出最小复现与修复建议', useCount: 0,
      createdAt: Date.now() - 86400e3 * 2, updatedAt: Date.now() - 3600e3 * 50,
      vars: [{ name: 'symptom' }, { name: 'log' }, { name: 'code' }],
      body: '根据以下信息定位 bug 根因：\n\n**现象**：{{symptom}}\n**报错/日志**：\n```\n{{log}}\n```'
    },
    {
      id: 'd-commit', title: 'Commit message', groupId: 'g-qc', order: 4, kind: 'snippet',
      tags: ['提交', '规范'], summary: 'Conventional Commits 格式，正文讲 why 而非 what', useCount: 7,
      createdAt: Date.now() - 86400e3 * 12, updatedAt: Date.now() - 3600e3 * 8,
      vars: [{ name: 'diff' }],
      body: '根据以下 git diff 生成 commit message：\n\n```diff\n{{diff}}\n```\n\n**要求**：Conventional Commits 格式（type(scope): 描述），正文说明 why 而非 what。'
    },
    {
      id: 'd-refactor', title: '重构建议', groupId: 'g-vibe', order: 5, kind: 'snippet', color: 'pink', pinned: true,
      tags: ['重构', '质量'], summary: '保持行为不变的小步重构，每步可独立提交', useCount: 3,
      createdAt: Date.now() - 86400e3 * 20, updatedAt: Date.now() - 3600e3 * 100,
      vars: [{ name: 'language' }, { name: 'code' }],
      body: '对下面的 {{language}} 代码给出重构方案：\n\n1. 保持行为不变；\n2. 每一步都是独立可提交的小步；\n3. 先列方案再给代码。'
    },
    {
      id: 'd-tdd', title: 'TDD 红绿循环', groupId: 'g-qc', order: 6, kind: 'method',
      tags: ['测试', '流程'], summary: '先写失败测试再最小实现，每轮红-绿-重构', useCount: 3,
      createdAt: Date.now() - 86400e3 * 7, updatedAt: Date.now() - 3600e3 * 20,
      vars: [{ name: 'requirement' }, { name: 'language' }],
      body: '按 TDD 流程为以下需求写测试与实现：\n\n**需求**：{{requirement}}\n**语言/框架**：{{language}}'
    },
    {
      id: 'd-doc', title: 'API 文档生成', groupId: 'g-lang', order: 7, kind: 'snippet', color: 'gray',
      tags: ['文档'], summary: '从接口签名生成使用文档与示例代码', useCount: 0,
      createdAt: Date.now() - 86400e3, updatedAt: Date.now() - 3600e3 * 4,
      body: '为以下接口生成使用文档：端点、参数表、错误码与一段可运行的调用示例。'
    }
  ]
}

const profile = await mkdtemp(join(tmpdir(), 'island-promptshot-'))
await mkdir(join(profile, 'demo-autoloop'), { recursive: true })
// theme 是持久化状态的顶层字段（App 水合 s.theme），largeSize 才在 settings 里
const settings = viewWidth >= 640 ? { largeSize: true } : {}
if (themeKey || Object.keys(settings).length) await writeFile(join(profile, 'config.json'), JSON.stringify({ ...(themeKey ? { theme: themeKey } : {}), settings }))
const child = spawn(electron, [root, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`], {
  cwd: root,
  env: { ...process.env, AIISLAND_ALLOW_AUDIT_INSTANCE: '1', AIISLAND_AUDIT_USER_DATA: profile, AIISLAND_SKIP_HOOKS: '1', AIISLAND_DEMO_SUPER: '1' },
  stdio: ['ignore', 'pipe', 'pipe']
})
child.stderr.on('data', () => {})
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
let port = null
for (let i = 0; i < 80 && !port; i++) {
  await sleep(250)
  try { port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]) } catch {}
}
assert.ok(port, 'DevTools 端口未就绪')
const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json())
const page = targets.find(t => t.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }) })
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
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text)
  return r.result?.value
}
await send('Runtime.enable'); await send('Page.enable')
await send('Emulation.setDeviceMetricsOverride', { width: viewWidth, height: 1000, deviceScaleFactor: 1, mobile: false })
const waitReady = async () => {
  for (let i = 0; i < 60; i++) {
    if (await evaluate(`Boolean(window.island) && document.querySelectorAll('[role="tab"][data-main-tab]').length >= 12`).catch(() => false)) return
    await sleep(300)
  }
  throw new Error('App 未就绪')
}
await waitReady()
// 注入演示库（主进程 normalize+落盘），reload 让 App 水合读回
await evaluate(`window.island.promptsSave(${JSON.stringify(demoLibrary)}); true`)
await sleep(400)
await evaluate(`location.reload(); true`)
await sleep(1500)
await waitReady()
// 展开岛面板（收起态整块移出视口，截图只会是黑底）
const panelVisible = `(() => { const b = document.querySelector('#main-tab-panel')?.closest('.ai-scroll') || document.querySelector('#main-tab-panel'); const r = b?.getBoundingClientRect(); return !!r && r.top >= 0 && r.height > 80 })()`
for (let i = 0; i < 20; i++) {
  if (await evaluate(panelVisible).catch(() => false)) break
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '\\u0060', ctrlKey: true, bubbles: true })); true`)
  await sleep(700)
}
assert.ok(await evaluate(panelVisible).catch(() => false), '面板未展开')
await evaluate(`document.querySelector('[role="tab"][data-main-tab="prompts"]')?.click(); true`)
await sleep(900)
const rowCount = `document.querySelectorAll('[data-main-tab-content] [data-prompt-row]').length`
assert.ok(await evaluate(rowCount), '演示提示词未渲染')
if (mode !== 'list') {
  // 选中一行（editor 模式选 LangGPT 那条——详情带 # 分区锚点条）
  const pick = mode === 'editor'
    ? `(() => { const rows = [...document.querySelectorAll('[data-main-tab-content] [data-prompt-row]')]; rows.find(r => r.textContent.includes('LangGPT'))?.click(); return rows.length })()`
    : `(() => { const rows = document.querySelectorAll('[data-main-tab-content] [data-prompt-row]'); rows[0]?.click(); return rows.length })()`
  await evaluate(pick)
  await sleep(600)
}
if (mode === 'editor') {
  await evaluate(`(() => { const btn = [...document.querySelectorAll('[data-main-tab-content] button')].find(b => b.title === '编辑'); btn?.click(); return Boolean(btn) })()`)
  await sleep(600)
}
if (mode === 'menu') {
  await evaluate(`(() => { const btn = [...document.querySelectorAll('[data-main-tab-content] button')].find(b => b.title === '返回列表'); btn?.click(); return true })()`)
  await sleep(400)
  await evaluate(`(() => { const btn = [...document.querySelectorAll('[data-main-tab-content] button')].find(b => b.title === '导入 / 导出 / AI 体检'); btn?.click(); return true })()`)
  await sleep(400)
}
for (let i = 0; i < 20; i++) { await evaluate(`new Promise(d => requestAnimationFrame(() => requestAnimationFrame(d)))`); await sleep(80) }
const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false })
await mkdir(out.slice(0, out.lastIndexOf('/')) || '.', { recursive: true })
await writeFile(out, Buffer.from(shot.data, 'base64'))
console.log('saved', out)
child.kill()
process.exit(0)
