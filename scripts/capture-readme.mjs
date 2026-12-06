import { spawn, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const outputDir = process.env.AIISLAND_CAPTURE_DIR || join(root, 'screenshots')
const captureOnly = process.env.AIISLAND_CAPTURE_ONLY || ''
const profile = await mkdtemp(join(tmpdir(), 'agentic-island-docs-'))
// 截图文件名带版本后缀（README 引用同一批名字）：从 package.json 派生，发版时不会再漏改
const version = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version
const versionTag = 'v' + version.split('.').join('')

const now = Date.now()
const day = 86_400_000
const demoState = {
  // 截图统一用浅色预设「冰川控制中心」（冷蓝浅色玻璃）采集：
  // README 是项目门面，浅色更接近日常桌面/文档阅读环境；深色主题仍在应用内可选。
  // 自定义主题一并放进演示数据，让“设置 › 主题”那张截图能看到自定义项。
  theme: 'control-center',
  customThemes: [{ key: 'custom-1783443856012', label: '林南橘', desc: '自定义主题', dot: 'oklch(0.78 0.14 75)', th: '75', th2: '265', ths: '262', cs: '1.06', css: '1.5', pl: '0.68' }],
  islandWidth: 760,
  settings: {
    autostart: false, multiMonitor: false, sound: false, silentBg: true,
    autoConnect: false, largeSize: true, claudeCli: true, claudeApp: true,
    codexCli: true, codexApp: true, clipWatch: false, ambientBar: false,
    meetingDnd: true, ruleMorning: true, ruleEvening: true, rulePomoCapsule: true,
    ruleMeetingNote: true, desktopWidget: false
  },
  workbenchProjects: [{
    id: 'docs-project', name: 'Agentic-Island v0.6.10', repoPath: 'C:\\Work\\Agentic-Island',
    objective: '完成桌面 Agent 工作台的产品化发布', status: 'active', colorHue: 155,
    createdAt: now - 12 * day, updatedAt: now
  }],
  activeProjectId: 'docs-project',
  todos: [
    { id: 1, text: '完成终端现场恢复与输入稳定性发布回归', done: false, status: 'doing', priority: 1, projectId: 'docs-project', project: 'Agentic-Island v0.6.10', tags: ['发布', '终端'], energy: 'deep', acceptance: '连续输入无抖动，主动收起不回弹，重启可恢复开发现场', estimate: 90, spent: 74, due: now + 3_600_000, createdAt: now - day },
    { id: 2, text: '复核模型与问答既有能力', done: false, status: 'todo', priority: 2, projectId: 'docs-project', project: 'Agentic-Island v0.6.10', tags: ['模型', '回归'], energy: 'normal', acceptance: '分支、气泡追问、模型切换和独立 RAG 保持通过', estimate: 45, createdAt: now - day },
    { id: 3, text: '更新架构图、截图与功能矩阵', done: true, status: 'done', priority: 2, projectId: 'docs-project', project: 'Agentic-Island v0.6.10', tags: ['文档'], estimate: 60, spent: 52, doneAt: now - 2_000_000, createdAt: now - 2 * day },
    { id: 4, text: '验证 NSIS 安装包与 SHA-256', done: false, status: 'todo', priority: 2, projectId: 'docs-project', project: 'Agentic-Island v0.6.10', tags: ['发布'], energy: 'light', estimate: 25, createdAt: now }
  ],
  notes: [
    { id: 11, emoji: '🧭', title: '产品原则', md: '## 不打断，但始终可控\n\n- Agent 状态必须实时可见\n- 外部操作时主动让出桌面焦点\n- 数据默认留在本机', color: 'sky', tags: ['产品', '原则'], pinned: true, createdAt: now - 4 * day, updatedAt: now },
    { id: 12, emoji: '🧠', title: '知识工作闭环', md: '资讯信号 → 待办行动 → 快捷执行 → 复盘沉淀。\n\n[[产品原则]]', color: 'violet', tags: ['工作流', '知识库'], starred: true, createdAt: now - 3 * day, updatedAt: now },
    { id: 13, emoji: '⚙️', title: '发布检查清单', md: '- [x] typecheck\n- [x] unit tests\n- [ ] NSIS installer\n- [ ] GitHub Release', color: 'mint', tags: ['发布'], later: true, createdAt: now - day, updatedAt: now }
  ],
  activeAskBranch: {
    id: 602, title: 'v0.6.10 发布决策', parentId: 601, forkAt: 1,
    memory: '当前目标是完成 v0.6.10 发布；必须保留气泡内追问和既有模块能力，并以真实测试和安装包为准。',
    instruction: '结论优先，风险按严重度排序；所有建议必须给出可执行验证方式。',
    createdAt: now - 180_000, updatedAt: now
  },
  askSessions: [{
    id: 601, title: '问答增强方案基线', createdAt: now - day, updatedAt: now - 200_000,
    memory: '围绕会话本身增强，不引入转待办、转便签、编辑重发或导出等偏离能力。',
    msgs: [
      { role: 'user', text: '问答模块应该围绕哪些核心能力增强？', ts: now - 260_000 },
      { role: 'agent', blocks: [{ t: 'p', text: '优先补齐分支探索、长期记忆、上下文控制、多模型协作和知识沉淀。' }], ts: now - 250_000 }
    ]
  }],
  askThread: [
    { role: 'user', text: '请基于当前代码和发布门禁，判断 v0.6.10 是否可以发布。', contextMode: 'pinned', ts: now - 120_000 },
    {
      role: 'agent',
      blocks: [{ t: 'think', text: '先核对会话分支、上下文注入、多模型讨论和知识库写入，再检查供应商协议、配置迁移与发布门禁。' }, { t: 'h', text: '发布判断' }, { t: 'p', text: '功能面已形成完整会话闭环，当前进入发布验证阶段。必须以类型检查、111 项离线测试、三端构建、真实 Electron 可视检查和 NSIS 安装验证全部通过作为放行条件。' }, { t: 'stats', stats: [{ label: '离线测试', value: '111', unit: '项', tone: 'success' }, { label: '构建耗时', value: '9.2', unit: 's', tone: 'info' }, { label: '对比度硬失败', value: '0', tone: 'success' }] }, { t: 'cards', title: '放行条件', cards: [{ title: '类型检查与构建', text: 'typecheck + 三端生产构建全部通过', icon: 'check', tone: 'success' }, { title: '离线回归', text: '111 个测试脚本顺序执行', icon: 'list', tone: 'info' }, { title: '真实安装', text: 'NSIS 安装、启动、卸载验证', icon: 'shield', tone: 'warn' }] }, { t: 'ul', items: ['分支 Fork、切换、合并和重要上下文持久化', '气泡内追问、分析附着和异步分支隔离', 'DeepSeek/Kimi/Claude 请求协议与配置迁移', '安装包、自动更新清单和 SHA-256 一致'] }],
      variants: [
        { id: 'deepseek-demo', label: 'DeepSeek · deepseek-v4-pro', blocks: [{ t: 'p', text: '建议按发布门禁逐项签收，任何一项失败都不创建标签。' }] },
        { id: 'kimi-demo', label: 'Kimi · kimi-k2.6', blocks: [{ t: 'p', text: '重点复核旧配置迁移与分支持久化，避免升级后丢失上下文。' }] }
      ],
      analyses: [{ id: 'critique-demo', action: 'critique', label: '检查漏洞', createdAt: now - 70_000, blocks: [{ t: 'p', text: '当前判断仍缺少真实账号的 Kimi Code 连通验证，因此只能放行本地构建，不能据此确认线上认证链路。' }] }],
      followups: [
        { role: 'user', text: '那本地阶段还缺哪一项？', ts: now - 60_000 },
        { role: 'agent', blocks: [{ t: 'p', text: '还需检查安装后首次启动、旧配置迁移和卸载清理。' }], ts: now - 50_000 }
      ],
      suggestions: ['检查本轮变更是否完整覆盖测试', '生成 v0.6.10 发布风险矩阵'],
      modelLabel: 'DeepSeek · deepseek-v4-pro',
      ts: now - 110_000
    }
  ],
  llm: {
    provider: 'deepseek', model: 'deepseek-v4-pro', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'not-a-real-key',
    saved: [
      { id: 701, provider: 'deepseek', model: 'deepseek-v4-pro', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'not-a-real-key', name: 'DeepSeek · deepseek-v4-pro' },
      { id: 702, provider: 'kimi-code', model: 'k3', baseUrl: 'https://api.kimi.com/coding/v1', apiKey: 'not-a-real-key', name: 'Kimi Code · k3' },
      { id: 703, provider: 'claude', model: 'claude-sonnet-5', baseUrl: 'https://api.anthropic.com/v1', apiKey: 'not-a-real-key', name: 'Claude · claude-sonnet-5' }
    ],
    modelLists: { deepseek: ['deepseek-v4-pro', 'deepseek-v4-flash'], 'kimi-code': ['kimi-for-coding', 'kimi-for-coding-highspeed', 'k3'], kimi: ['kimi-k2.6', 'kimi-k2.5'], qwen: ['qwen-plus'], openai: ['gpt-5.6', 'gpt-5.6-terra', 'gpt-5.6-luna'], claude: ['claude-sonnet-5', 'claude-opus-4-8', 'claude-fable-5', 'claude-haiku-4-5'], custom: [] },
    profiles: {
      deepseek: { model: 'deepseek-v4-pro', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'not-a-real-key' },
      'kimi-code': { model: 'k3', baseUrl: 'https://api.kimi.com/coding/v1', apiKey: 'not-a-real-key' },
      kimi: { model: 'kimi-k2.6', baseUrl: 'https://api.moonshot.cn/v1', apiKey: 'not-a-real-key' },
      openai: { model: 'gpt-5.6', baseUrl: 'https://api.openai.com/v1', apiKey: 'not-a-real-key' },
      claude: { model: 'claude-sonnet-5', baseUrl: 'https://api.anthropic.com/v1', apiKey: 'not-a-real-key' }
    },
    providerCatalogVersion: 6
  },
  embeddingConfig: { model: 'text-embedding-3-small', baseUrl: 'https://api.openai.com/v1', apiKey: 'not-a-real-key' },
  feedSources: [
    { id: 'openai', name: 'OpenAI', url: 'https://openai.com/news/rss.xml', enabled: true },
    { id: 'hn', name: 'Hacker News', url: 'https://hnrss.org/frontpage', enabled: true },
    { id: 'github', name: 'GitHub Blog', url: 'https://github.blog/feed/', enabled: true }
  ],
  feedItems: [
    { id: 'n1', title: 'Agent 工具调用进入可观测与可审计阶段', link: 'https://example.com/agent-observability', sourceName: 'OpenAI', pubDate: now - 2_000_000, brief: '从单次回答扩展到长任务执行后，权限、过程与结果追踪成为桌面 Agent 产品的基础能力。', summary: '文章讨论 Agent 在长任务、工具调用和人工审批中的可观测性设计，并给出权限边界与恢复策略。', score: 92, tag: '行业', processed: true, read: false, signalStatus: 'tracking', impact: 'high', horizon: 'now', projectIds: ['docs-project'] },
    { id: 'n2', title: '本地优先 RAG 正在成为个人知识工具的默认架构', link: 'https://example.com/local-rag', sourceName: 'Hacker News', pubDate: now - 5_000_000, brief: '本地索引、可追溯引用与端侧隐私让个人知识库从搜索工具升级为工作上下文。', summary: '对比云端知识库和本地向量索引在隐私、延迟、成本及可维护性上的差异。', score: 86, tag: '开发', processed: true, read: true, signalStatus: 'tracking', impact: 'medium', horizon: 'soon', projectIds: ['docs-project'] },
    { id: 'n3', title: 'Electron 桌面应用的多进程安全边界实践', link: 'https://example.com/electron-security', sourceName: 'GitHub Blog', pubDate: now - day, brief: 'contextIsolation、最小 preload API 与本地回环鉴权是桌面工具的关键安全基线。', summary: '从主进程、预加载和渲染进程三个边界说明 IPC 契约、权限收口和敏感数据存储。', score: 81, tag: '技巧', processed: true, read: false, impact: 'high', horizon: 'soon' },
    { id: 'n4', title: '开发工作台开始融合任务、终端与复盘数据', link: 'https://example.com/workbench', sourceName: 'Hacker News', pubDate: now - 2 * day, brief: '项目上下文让信息消费、任务执行和知识沉淀形成连续的数据链路。', score: 76, tag: '产品', processed: true, read: true }
  ],
  newsWatches: [{ id: 'watch-agent', name: 'Agent 工程化', keywords: ['Agent', '工具调用', '可观测'], excludes: ['营销'], projectId: 'docs-project', minScore: 75, enabled: true, createdAt: now - 5 * day }],
  workArtifacts: [{ id: 'artifact-1', projectId: 'docs-project', source: 'news', sourceId: 'n1,n2', kind: 'brief', title: 'Agent 工程化周度情报简报', content: '权限可控、运行可观测、本地知识增强是本周的三个高频信号。', createdAt: now - 800_000 }],
  workflowRuns: [
    { id: 'run-1', shortcutId: 'dev-check', shortcutName: '项目全量体检', projectId: 'docs-project', repoPath: 'C:\\Work\\Agentic-Island', status: 'succeeded', startedAt: now - 4_000_000, finishedAt: now - 3_700_000, stepCount: 4, completedSteps: 4, summary: '类型检查、测试和构建通过' },
    { id: 'run-2', shortcutId: 'release', shortcutName: 'Release 候选验证', projectId: 'docs-project', repoPath: 'C:\\Work\\Agentic-Island', status: 'running', startedAt: now - 200_000, stepCount: 5, completedSteps: 3 }
  ],
  activityLog: [
    { id: 'claude:demo-1', ts: now - 3_600_000, updatedAt: now - 3_200_000, tool: 'Claude Code CLI', proj: 'Agentic-Island', detail: '完成资讯工作台联动调整', files: 4, added: 186, removed: 42 },
    { id: 'codex:demo-2', ts: now - 1_800_000, updatedAt: now - 1_200_000, tool: 'Codex', proj: 'Agentic-Island', detail: '执行测试与构建验证', files: 3, added: 74, removed: 11 }
  ],
  reviews: { [`d:${new Date(now).toISOString().slice(0, 10)}`]: '## 今日进展\n\n完成资讯、待办和快捷执行的项目上下文联动，并通过核心回归。\n\n## 明日重点\n\n完成安装包和 Release 发布。' },
  pomoDone: { [new Date(now).toISOString().slice(0, 10)]: 4 },
  repos: [],
  reviewsEnabled: true
}

class Cdp {
  constructor(url) {
    this.seq = 0
    this.pending = new Map()
    this.ws = new WebSocket(url)
  }

  async open() {
    await new Promise((resolveOpen, reject) => {
      this.ws.addEventListener('open', resolveOpen, { once: true })
      this.ws.addEventListener('error', reject, { once: true })
    })
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data))
      if (!msg.id) return
      const waiter = this.pending.get(msg.id)
      if (!waiter) return
      this.pending.delete(msg.id)
      if (msg.error) waiter.reject(new Error(msg.error.message))
      else waiter.resolve(msg.result)
    })
  }

  async send(method, params = {}) {
    const id = ++this.seq
    return new Promise((resolveSend, reject) => {
      this.pending.set(id, { resolve: resolveSend, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  /** 页面重载会瞬时销毁执行上下文（Runtime.evaluate 报 "Execution context was destroyed"）；
      这类瞬时错误重试两次——真实逻辑错误（如语法错）不在此列，会以不同消息直接抛出。 */
  async eval(expression) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try { return await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }) }
      catch (err) {
        if (String(err?.message || '').includes('Execution context was destroyed') && attempt < 2) { await sleep(400); continue }
        throw err
      }
    }
  }

  close() { this.ws.close() }
}

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms))

async function waitForTarget() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0])
      if (!Number.isInteger(port) || port <= 0 || port > 65535) throw Error('等待隔离调试端口')
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) }).then((r) => r.json())
      const target = targets.find((item) => item.type === 'page' && item.url.startsWith('file:') && resolve(fileURLToPath(item.url)) === join(root, 'out', 'renderer', 'index.html') && !new URL(item.url).hash)
      if (target) return target
    } catch { /* app is still starting */ }
    await sleep(250)
  }
  throw new Error('Timed out waiting for the Electron renderer target')
}

// 在启动前写入全新临时 profile：不与运行中 App 的 trailing save 争抢最后写入者。
await writeFile(join(profile, 'config.json'), JSON.stringify(demoState), { flag: 'wx' })
const child = spawn(electron, [root, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', `--user-data-dir=${profile}`], {
  cwd: root,
  env: {
    ...process.env,
    AIISLAND_SKIP_HOOKS: '1',
    AIISLAND_ALLOW_AUDIT_INSTANCE: '1',
    AIISLAND_AUDIT_USER_DATA: profile,
    // README 截图会进公开仓库，而"录制来源"那一格预览拍的正是运行这台机器的桌面：
    // 让主进程交一张现画的示意画面，别把真实屏幕（和窗口标题）带进文档
    AIISLAND_AUDIT_PLACEHOLDER_SOURCES: '1',
    // 循环分区（Super-Agent）用演示数据点亮——截图机器上不必真的装 agent-autoloop
    AIISLAND_DEMO_SUPER: '1',
    AIISLAND_BRIDGE_FILE: join(profile, 'bridge.json')
  },
  stdio: 'ignore',
  windowsHide: false
})

let cdp
try {
  await mkdir(outputDir, { recursive: true })
  const target = await waitForTarget()
  cdp = new Cdp(target.webSocketDebuggerUrl)
  await cdp.open()
  await cdp.send('Runtime.enable')
  await cdp.send('Page.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false })

  const evaluate = async (expression, awaitPromise = true) => {
    // 经 cdp.eval 走瞬时上下文销毁重试；exceptionDetails 是页面里的真实异常，原样抛出。
    const result = await cdp.eval(expression)
    if (!awaitPromise) { /* eval 固定 awaitPromise:true——此参数仅为兼容旧调用形状 */ }
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text)
    return result.result?.value
  }

  const ready = await evaluate(`(async () => {
    for (let i = 0; i < 60; i++) {
      if (window.island && document.querySelector('[data-main-tab="ask"]') && document.querySelector('.brand-version')?.textContent.trim() === ${JSON.stringify('v' + version)} && getComputedStyle(document.documentElement).getPropertyValue('--accent-text-max-l').trim() === '0.40') {
        const s = await window.island.loadState(), r = await window.island.superRulesRead();
        return s?.theme === ${JSON.stringify(demoState.theme)} && s?.islandWidth === ${demoState.islandWidth} && r.path === ${JSON.stringify(join(profile, 'demo-autoloop', 'rules.json'))};
      }
      await new Promise(r => setTimeout(r, 100));
    }
    return false;
  })()`)
  if (!ready) throw new Error('未确认隔离演示 profile 和目标主题，拒绝采集截图')
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown', { key: '`', ctrlKey: true, bubbles: true })); true")
  await sleep(700)
  await evaluate(`[...document.querySelectorAll('[title="贴住 / 取消贴住"]')][0]?.click(); true`)
  await sleep(300)

  const capture = async (tab, filename) => {
    const switched = await evaluate(`(() => {
      const tab = [...document.querySelectorAll('[role="tab"][data-main-tab]')].find((el) => el.textContent?.trim().startsWith(${JSON.stringify(tab)}))
      if (!tab) return false
      tab.click()
      const scroller = [...document.querySelectorAll('.ai-scroll')].find((el) => el.closest('[data-solid]'))
      if (scroller) scroller.scrollTop = 0
      return true
    })()`)
    if (!switched) throw new Error(`No main tab found for ${tab}`)
    // 问答首图要展示回答开头（指标/卡片组），把消息列表滚回顶部
    if (tab === '问答') {
      await evaluate(`(() => {
        const message = document.querySelector('[data-message-index="1"]')
        if (!message) return false
        let node = message.parentElement
        while (node) {
          const style = getComputedStyle(node)
          if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && node.scrollHeight > node.clientHeight) {
            node.scrollTop = 0
            return true
          }
          node = node.parentElement
        }
        message.scrollIntoView({ block: 'start', behavior: 'instant' })
        return true
      })()`)
    }
    await sleep(tab === '终端' ? 1_000 : 450)
    const active = await evaluate(`(() => {
      const tab = document.querySelector('[role="tab"][aria-selected="true"]')
      return Boolean(tab?.textContent?.trim().startsWith(${JSON.stringify(tab)}))
    })()`)
    if (!active) throw new Error(`Main tab did not switch to ${tab}`)
    if (tab === '提示词') {
      // 只操作隔离演示分组，不拍系统输入法候选窗（候选词可能含机器上的私人词库）。
      const opened = await evaluate(`(() => {
        const row = document.querySelector('#main-tab-panel [draggable="true"]')
        row?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
        return Boolean(row)
      })()`)
      if (!opened) throw new Error('未找到演示分组，无法截取重命名界面')
      await sleep(150)
      if (!await evaluate(`(() => { const input = document.querySelector('#main-tab-panel input[aria-label="分组名称"]:focus'); input?.select(); return Boolean(input) })()`)) throw new Error('截图前分组编辑框未获焦')
      await cdp.send('Input.insertText', { text: '工程模板' })
    }
    if (tab === '终端') {
      const terminalCwd = 'C:\\Windows\\System32'
      const toolsOpened = await evaluate(`(() => { const button=[...document.querySelectorAll('[title]')].find((item)=>item.title?.includes('命令工具、历史与收藏')); button?.click(); return Boolean(button) })()`)
      if (!toolsOpened) throw new Error('Terminal tools drawer was not available for documentation capture')
      let terminalReady = false
      for (let attempt = 0; attempt < 20; attempt += 1) {
        terminalReady = await evaluate(`Boolean(document.querySelector('[data-terminal-workspace] input'))`)
        if (terminalReady) break
        await sleep(250)
      }
      if (!terminalReady) {
        const diagnostic = await evaluate(`({ recovery:Boolean(document.querySelector('[data-terminal-recovery]')), workspace:Boolean(document.querySelector('[data-terminal-workspace]')), text:document.body.innerText.slice(-800) })`)
        throw new Error(`Terminal workspace did not become ready for documentation capture: ${JSON.stringify(diagnostic)}`)
      }
      const cwdChanged = await evaluate(`(() => { const inputs=[...document.querySelectorAll('input')]; const input=inputs.find((item)=>item.placeholder?.includes('项目路径')) || inputs.find((item)=>item.value?.match(/^[A-Za-z]:/)); if (!input) return { value:'', inputs:inputs.map((item)=>({value:item.value,placeholder:item.placeholder})) }; const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; setter.call(input,${JSON.stringify(terminalCwd)}); input.dispatchEvent(new Event('input',{bubbles:true})); return { value:input.value, inputs:[] } })()`)
      if (cwdChanged?.value !== terminalCwd) throw new Error(`Terminal cwd input was not available for documentation capture: ${JSON.stringify(cwdChanged?.inputs || [])}`)
      await sleep(100)
      const cwdSwitched = await evaluate(`(() => { const button=document.querySelector('button[title="切换 PowerShell 当前目录"]'); button?.click(); return Boolean(button) })()`)
      if (!cwdSwitched) throw new Error('Terminal cwd switch button was not available for documentation capture')
      await sleep(300)
      await evaluate(`(() => { const id = document.querySelector('[data-terminal-host]')?.dataset.terminalSessionId; if (!id) return false; window.island.ptyInput(id, "Clear-Host; Write-Host 'Agentic-Island · ConPTY ready' -ForegroundColor Cyan; Get-Location; Get-Command git,node,npm | Select-Object Name,Version,Source\\r"); return true })()`)
      await sleep(700)
      await evaluate(`(() => { const button=[...document.querySelectorAll('[title]')].find((item)=>item.title?.includes('命令工具、历史与收藏')); button?.click(); return Boolean(button) })()`)
      await sleep(300)
    }
    if (tab === '设置') {
      await evaluate(`(() => {
        const title = [...document.querySelectorAll('*')].find((el) => el.children.length === 0 && el.textContent?.trim() === '问答助手模型')
        const section = title?.closest('section')
        section?.firstElementChild?.click()
        return Boolean(section)
      })()`)
      await sleep(300)
      await evaluate(`(() => {
        const title = [...document.querySelectorAll('*')].find((el) => el.children.length === 0 && el.textContent?.trim() === '问答助手模型')
        title?.closest('section')?.scrollIntoView({ block: 'start' })
        return true
      })()`)
      await sleep(250)
    }
    const rect = await evaluate(`(() => {
      const candidates = [...document.querySelectorAll('[data-solid]')].map((el) => ({ el, r: el.getBoundingClientRect() }))
      const hit = candidates.filter((x) => x.r.width > 500 && x.r.height > 200).sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height)[0]
      if (!hit) return null
      return { x: hit.r.x, y: hit.r.y, width: hit.r.width, height: Math.min(hit.r.height, 970) }
    })()`)
    if (!rect) throw new Error(`No panel rect found for ${tab}`)
    const shot = await cdp.send('Page.captureScreenshot', {
      format: 'png', fromSurface: true, captureBeyondViewport: false,
      clip: { ...rect, scale: 1 }
    })
    await writeFile(join(outputDir, filename), Buffer.from(shot.data, 'base64'))
    process.stdout.write(`captured ${filename}\n`)
    if (tab === '循环') {
      const clickText = async (scope, text) => {
        for (let n = 0; n < 40; n++) {
          if (await evaluate(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(scope + ' button')})].find(x => x.textContent.trim().startsWith(${JSON.stringify(text)}) && !x.disabled); if (!b) return false; b.click(); return true })()`)) return
          await sleep(100)
        }
        throw Error(`找不到演示控件：${text}`)
      }
      const saveView = async (name, selector, witness, clip) => {
        for (let n = 0; n < 40; n++) {
          if (await evaluate(`document.querySelector(${JSON.stringify(selector)})?.innerText.includes(${JSON.stringify(witness)})`)) {
            await sleep(180)
            const image = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false, clip: { ...clip, scale: 1 } })
            await writeFile(join(outputDir, `${name}-${versionTag}.png`), Buffer.from(image.data, 'base64'))
            process.stdout.write(`captured ${name}-${versionTag}.png\n`); return
          }
          await sleep(100)
        }
        throw Error(`演示界面缺少「${witness}」`)
      }
      const saveRectView = async (name, rectExpr, witness) => {
        for (let n = 0; n < 40; n++) {
          const box = await evaluate(rectExpr)
          if (box && await evaluate(`document.body.innerText.includes(${JSON.stringify(witness)})`)) {
            await sleep(180)
            const clip = { x: Math.max(0, box.x - 6), y: Math.max(0, box.y - 6), width: box.width + 12, height: box.height + 12, scale: 1 }
            const image = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false, clip })
            await writeFile(join(outputDir, `${name}-${versionTag}.png`), Buffer.from(image.data, 'base64'))
            process.stdout.write(`captured ${name}-${versionTag}.png\n`); return
          }
          await sleep(100)
        }
        throw Error(`演示界面缺少「${witness}」`)
      }
      await clickText('#main-tab-panel', '近况')
      await clickText('#main-tab-panel', '验证通过详情')
      await evaluate(`document.querySelector('button[title^="岛侧验证门证据"]')?.scrollIntoView({ block: 'center', behavior: 'instant' }); true`)
      await saveView('loop-evidence', '#main-tab-panel', '未运行命令', rect)
      // M3 信任面板：规则行信任徽章 → 面板矩形截图（路径与 audit:contrast 同源）。
      await clickText('#main-tab-panel', '规则')
      await evaluate(`document.querySelector('#main-tab-panel button[title^="信任档位："]')?.scrollIntoView({ block: 'center', behavior: 'instant' }); true`)
      await evaluate(`document.querySelector('#main-tab-panel button[title^="信任档位："]')?.click(); true`)
      await saveRectView('loop-trust', `(() => { const b = document.querySelector('[data-super-trust]'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } })()`, '中台无分级执行原语')
      await evaluate(`[...document.querySelectorAll('[data-super-trust] button')].find(x => x.textContent.trim() === '关闭')?.click(); true`)
      await clickText('#main-tab-panel', '可视化编排')
      await clickText('[data-config-studio]', '从域模板新建')
      await clickText('[data-config-studio]', '模型回归守夜每晚 22:00 · MATLAB 许可证串行 · R2023b 验证预设')
      await clickText('[data-chain-composer] nav', '5 · 后续')
      // 从中间裁去宽屏留白，但保留整个可视高度：底栏上的审查按钮是这张图的一部分。
      const height = await evaluate('window.innerHeight')
      await saveView('loop-composer', '[data-chain-composer]', '验证命令', { x: 324, y: 0, width: 792, height, scale: 1 })
      await clickText('[data-chain-composer]', '关闭向导')
      // M3 工具矩阵：studio nav → 等扫描回填 → 容器矩形截图（点击方式与 audit:contrast 同源）。
      await clickText('[data-config-studio]', '工具矩阵')
      await saveRectView('loop-matrix', `(() => { const s = [...document.querySelectorAll('[data-config-studio] span')].find(x => x.textContent.trim() === '工具矩阵'); const m = s?.parentElement?.parentElement; if (!m) return null; const r = m.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } })()`, '从不代改')
      await clickText('[data-config-studio]', '关闭')
    }
  }

  // captureOnly：只重截一个分区（迭代调样式用）。键 = 分区中文名的小写英文别名。
  const ONLY = { terminal: ['终端', 'terminal'], loop: ['循环', 'loop'], ask: ['问答', 'ask'], prompts: ['提示词', 'prompts'], settings: ['设置', 'settings'] }
  if (captureOnly && ONLY[captureOnly]) {
    const [label, file] = ONLY[captureOnly]
    await capture(label, `${file}-${versionTag}.png`)
  } else {
    await capture('问答', `ask-${versionTag}.png`)
  }
  if (!captureOnly) {
    await capture('提示词', `prompts-${versionTag}.png`)
    await capture('快捷', `shortcuts-${versionTag}.png`)
    await capture('待办', `todos-${versionTag}.png`)
    await capture('灵感便签', `notes-${versionTag}.png`)
    await capture('资讯', `news-${versionTag}.png`)
    await capture('复盘', `review-${versionTag}.png`)
    await capture('循环', `loop-${versionTag}.png`)
    await capture('设置', `settings-${versionTag}.png`)
    await capture('终端', `terminal-${versionTag}.png`)

    await evaluate(`(() => {
      const button = [...document.querySelectorAll('[title]')].find((item) => item.title?.includes('录屏工坊'))
      button?.click()
      return Boolean(button)
    })()`)
    await sleep(1_800)
    const recordingRect = await evaluate(`(() => {
      const panel = document.querySelector('[data-recording-studio] > div')
      if (!panel) return null
      const r = panel.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    })()`)
    if (!recordingRect) throw new Error('No recording studio found')
    const recordingShot = await cdp.send('Page.captureScreenshot', {
      format: 'png', fromSurface: true, captureBeyondViewport: false,
      clip: { ...recordingRect, scale: 1 }
    })
    await writeFile(join(outputDir, `recording-${versionTag}.png`), Buffer.from(recordingShot.data, 'base64'))
    process.stdout.write(`captured recording-${versionTag}.png\n`)
  }
} finally {
  try {
    await Promise.race([
      cdp?.send('Runtime.evaluate', { expression: 'window.island.quitApp(); true', returnByValue: true }),
      sleep(1_000)
    ])
  } catch { /* renderer may already be gone */ }
  cdp?.close()
  if (child.exitCode === null) {
    await Promise.race([
      new Promise((resolveExit) => child.once('exit', resolveExit)),
      sleep(3_000)
    ])
  }
  if (child.exitCode === null) {
    spawnSync('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    await sleep(500)
  }
  let cleanupError
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      await rm(profile, { recursive: true, force: true, maxRetries: 2, retryDelay: 200 })
      cleanupError = undefined
      break
    } catch (error) {
      cleanupError = error
      await sleep(350)
    }
  }
  if (cleanupError) throw cleanupError
}
