import { app, BrowserWindow, clipboard, ClipboardItem as ElectronClipboardItem, desktopCapturer, dialog, globalShortcut, ipcMain, Menu, nativeImage, net, safeStorage, screen, shell, Tray, type IpcMainInvokeEvent } from 'electron'
import { spawn, type ChildProcess } from 'child_process'
import { appendFileSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs'
import { appendFile, copyFile, mkdir, mkdtemp, open, readFile, readdir as readdirP, rename, rm, stat, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { basename, dirname, extname, isAbsolute, join, normalize, relative, resolve, sep } from 'path'
import { pathToFileURL } from 'url'
import ffmpegStatic from 'ffmpeg-static'
import { AgentsStore } from './agents-store'
import { BridgeServer, BRIDGE_DIR } from './bridge-server'
import { CodexTail } from './codex-tail'
import { CHROMIUM_CACHE_DIRS } from './chromium-cache-policy'
import {
  installClaudeCode,
  uninstallClaudeCode,
  installCodex,
  uninstallCodex,
  installCodexNotify,
  uninstallCodexNotify
} from './hook-installer'
import { complete as llmComplete, stream as llmStream, test as llmTest, embed as llmEmbed, listModels as llmListModels } from './llm-proxy'
import { agentCliStream, agentCliCancel, agentCliCheck, type AgentEngine } from './agent-cli'
import { listAgentSlash, expandAgentSlash } from './agent-commands'
import { startFollowup, cancelFollowup, killAllFollowups } from './agent-followup'
import * as kb from './kb'
import { playSound } from './sound'
import { loadState, saveState } from './settings-store'
import { focusByHwnd, focusByPid, focusByTitle, focusAnyByTitle, selectWtTab } from './terminal-jump'
import { SessionChanges } from './session-changes'
import { captureBaseline, diffSinceBaseline } from './git-baseline'
import { fetchIcs, parseIcs } from './calendar-ics'
import { fetchCaldav } from './calendar-caldav'
import { getMediaInfo, mediaKey } from './media'
import { fetchRss, fetchRssFull } from './rss'
import { extractArticle } from './article-extract'
import { articleToMarkdown, type FxArticle } from './x-article'
import { netFetch, readBodyText } from './http-client'
import { setPtySink, setPtyLostSink, setPtySpawnFailHook, ptyEnsure, ptyInput, ptyResize, ptyKill, ptyKillAll, ptySuspend, ptyAliveCount, ptyAliveIds, createPtyDataCoalescer, detectTerminalShells } from './term-pty'
import { createTerminalWorkspaceStore, normalizeTerminalWorkspace, terminalWorkspaceExportState } from './terminal-workspace-store'
import { createPromptLibraryStore } from './prompt-library-store'
import { inspectTerminalProject } from './terminal-project'
import { startClipboardWatch } from './clipboard-watch'
import { readClipboardImageDataUrl, writeClipboardImageDataUrl } from './clipboard-compat'
import { startDndWatch } from './dnd-watch'
import { initUpdater } from './updater'
import { setApprovalPolicy, approvalSessionAllow, setApprovalAuditSink, policyAutoDecision, clearSessionAllows } from './approval-policy'
import { createExternalYieldController, type ExternalYieldController } from './external-yield'
import { createScreenshotPoller } from './screenshot-poller'
import { recognizeTextLocal } from './local-ocr'
import { drainKeyStrokes, drainMouseClicks, startMouseClickLog, stopMouseClickLog } from './mouse-hook'
import { buildRecordingRemuxArgs, createEncoderPicker, crfFor, probeRecordingOutput, recordingExportStrategy, recordingExportVerdict, type VideoEncoder, recordingExportSubtitleSegments, recordingHasEdits, startRecordingFfmpeg, startRecordingFfmpegWithArgs } from './recording-export'
import { sniffRecordingContainer } from '../shared/recording-format'
import { RecordingSessionStore } from './recording-session-store'
import { RecordingProjectStore } from './recording-project-store'
import { transcribeRecordingFile } from './recording-transcription'
import { startLanShare, type LanShareHandle } from './lan-share'
import { startMjpegServer, type MjpegServerHandle } from './mjpeg-server'
import { startObsVirtualCamera, stopObsVirtualCamera } from './obs-virtual-camera'
import { SuperAgentStore, type SuperCardSettled, type SuperProvider } from './super-agent'
import { AutoloopProvider, installedWorkerName, type VerifyRoute } from './autoloop-provider'
import { AutoloopRulesStore } from './autoloop-config'
import { DemoSuperProvider } from './super-demo'
import { expandCwd, SuperVerifyGate } from './super/verify-gate'
import { budgetConfig, freezeProvider, SuperFreezeEngine, withDemoPauses } from './super/freeze'
import { SuperSecretsStore } from './super/secrets'
import { installedHubBase, isLocalAutoloopHome, runAutoloopCli, SuperEmit } from './super/emit'
import { SourceKeyVault, withoutSourceKeys } from './super/source-key-vault'
import { localEventsEndpoint, sourceContract } from '../shared/super-source'
import { planProviders } from '../shared/super-provider-plan'
import { SuperDraftStore } from './super/drafts'
import { UserPresetsStore, type UserPresetWriteResult } from './super/user-presets-store'
import { DecisionLog } from './super/decision-log'
import { recordExternalSettle, SuperDecisionDedupe } from './super/external-decisions'
import { MemoryCadence } from './super/memory-cadence'
import { SuperMcpServer } from './super/mcp-server'
import { FactJournal } from './super/fact-journal'
import { companionActive, RuleHealth } from './super/rule-health'
import { DomainPackRegistry } from './super/domain-packs'
import { applyPromotePlan, applyShadowPlan, AutoPromoter, LEVEL_LABEL, planShadowLevel, promotePlan, SuperTrustLadder as TrustLadder } from './super/trust-ladder'
import { WatchEngine, watchLine } from './super/watch'
import { SourceFormatStore } from './super/source-format-store'
import { installSafeGlobalFetch, installSafeNetFetch, installSafeNetRequest } from './net-header-safety'
import { SuperIngressServer } from './super/ingress-server'
import { buildMatrix, scanHome, type ToolFamily } from './super/capability'
import { assembleWorkspace, cancelPlannerAgent, readPlanResult, runDiagnoseAgent, runPlannerAgent, runRepair, superAiPlanBusy, validatePlannerCliPath, withSuperAiPlanSlot } from './super/ai-orchestrator-agent'
import { AiPlanHistoryStore } from './super/ai-plan-history'
import { PlanStore } from './super/orchestration/plan-store'
import { PlanBindingStore } from './super/orchestration/plan-bindings'
import { buildRunTrace } from './super/run-trace'
import { AgentRuntimeCatalog, type AgentRuntimeProbe } from './super/agent-runtime'
import { proposeFeedback } from './super/feedback'
import { FeedbackProposalStore } from './super/feedback-proposals'
import { compilePlanToAutoloop, formatPlanDiagnostics, planHash } from '../shared/plan-compiler'
import { FeishuCli } from './feishu/cli'
import { FeishuApprovalGateway, type FeishuApprovalSource } from './feishu/gateway'
import { DEFAULT_FEISHU_CONFIG } from './feishu/config'
import { homedir } from 'os'
import type { AgentPermissionMode, AiPlanHistoryResult, AiPlanPhase, AiPlanPreviewResult, AiPlanRequest, AiPlanResult, FeishuApprovalConfig, FeishuApprovalStatus, FeishuApprovalTestResult, SuperRunDiagnoseResult, AutoloopRules, DecisionMessage, FollowupRequest, LlmRequestConfig, LoopApprovalMode, PinnedShotPayload, PlanGetResult, PlanListResult, PlanRecordResult, RecordingAnimeModel, RecordingExportProgress, RecordingExportRequest, RecordingProjectSaveInput, RecordingSessionCreateInput, RecordingSource, ScreenshotSnipRegion, ScreenshotTarget, ScrollHudState, SuperActionResult, SuperAgentSettings, SuperAgentSnapshot, SuperBudget, SuperCapabilityMatrix, SuperDecision, SuperNightQuiet, SuperRuleIslandSettings, SuperSystemWarning, SuperTrustEntry, SuperTrustPlan, SuperVerifyConfig, SuperRulesResult, TerminalJumpHint, TerminalShellProfile, TerminalWorkspaceState, PromptLibrary, TrustLevel, UserVerifyPreset } from '../shared/protocol'
import type { EventFormatMapping } from '../shared/event-format'
import type { OrchestrationPlan } from '../shared/super-orchestration'
import { nightQuietActive, nightReportDays, nightReportText } from '../shared/super-night'
import { loopApprovalSilent } from '../shared/super-loop-approval'
import { isVerificationCommand, type VerificationRules } from '../shared/verification'
import { recordingWindowHandle } from '../shared/recording-source'

// 允许 WebAudio 无需用户手势即可播放（提示音/试听）
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
// 请求头 ByteString 边界：外部/缓存数据里的非 Latin1 字符不能让主进程弹模态卡死。
installSafeGlobalFetch()

// ===== 冷启动计时标记（npm run audit:startup 解析这些行；普通运行只是几行诊断 stdout）=====
// t=相对本模块加载（≈进程启动）；epoch 是同机墙钟，供审计脚本把子进程标记与 spawn 时刻对齐。
const startupT0 = Date.now()
const startupMark = (name: string): void => {
  console.log(`[startup] ${name} t=+${Date.now() - startupT0}ms epoch=${Date.now()}`)
}

// 在任何 store/provider 取路径之前选择隔离 profile。仅 demo 的开发预览也不水合真实配置。
const auditUserData = process.env.AIISLAND_AUDIT_USER_DATA?.trim()
const allowAuditInstance = process.env.AIISLAND_ALLOW_AUDIT_INSTANCE === '1' && !!auditUserData
const isolatedSuper = allowAuditInstance || process.env.AIISLAND_DEMO_SUPER === '1'
if (isolatedSuper) app.setPath('userData', allowAuditInstance ? auditUserData! : join(app.getPath('userData'), 'demo-profile'))
const autoloopHome = isolatedSuper ? join(app.getPath('userData'), 'demo-autoloop') : process.env.AGENT_AUTOLOOP_HOME || join(homedir(), '.agent-autoloop')

// ===== M5：拍板 MCP 服务（--super-mcp 无头模式）=====
// 岛以 --super-mcp 启动 = 无头 MCP 进程：不建窗口/托盘，SuperMcpServer 接管 stdin/stdout
//（每行一条 JSON-RPC，MCP stdio 传输），常驻到 stdin 关闭后退出。判定必须在任何窗口/托盘创建
// 之前（whenReady 分支早退），且与审计实例参数兼容（审计实例带 --super-mcp 同样成立）。
const superMcpMode = process.argv.includes('--super-mcp')
// --mcp-token <值>：可选共享密钥。省略 = 本机信任（stdio 对端即本机用户）；提供 = 除 initialize 外
// 每个请求必须带相同 params._meta.token（见 SuperMcpServer），与常驻 GUI 并存语义不受影响。
const superMcpTokenAt = superMcpMode ? process.argv.indexOf('--mcp-token') : -1
const superMcpToken = superMcpTokenAt > 0 && process.argv[superMcpTokenAt + 1] ? process.argv[superMcpTokenAt + 1] : undefined
if (superMcpMode) {
  // stdout 是 MCP 协议通道：该模式下 console.log 静默、warn/error 转 stderr——任何主进程日志
  // 都不得混进协议帧。stderr 走原样文本（Error 带栈），排障仍可用。
  const toStderr = (...args: unknown[]): void => {
    const text = args.map((a) => (typeof a === 'string' ? a : a instanceof Error ? a.stack || a.message : String(a))).join(' ')
    process.stderr.write(`[island] ${text}\n`)
  }
  console.log = () => {}
  console.warn = toStderr
  console.error = toStderr
}

// 窗口策略：**常驻铺满当前显示器工作区，永不 resize**。
// 曾按面板尺寸开窗、覆盖层/尺寸切换时再 resize——透明无边框窗口每次 resize 都会让整岛肉眼可见地抖一下
// （"部分按钮点击时整岛抖动"的根因），且窗口边界还带来隐形暗框/阴影裁切/flare 余量等一整族问题。
// 铺满后：面板大小纯属渲染层布局（largeSize/islandWidth/fullscreen 都只改 CSS），点击穿透仍由命中检测决定。

let win: BrowserWindow | null = null
/** 变更类 IPC 的统一来源守卫：只接受主窗口主 frame（与 save-state 同源）。
 *  回答/结案/停止/规则动作/规则落盘都会产生真实副作用或改写本机文件，不能让子 frame 或其它 webContents 代发。 */
const ipcOwnerOk = (e: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): boolean =>
  !!win && e.sender === win.webContents && e.senderFrame === win.webContents.mainFrame
let hitTestTimer: NodeJS.Timeout | null = null
let lastInteractiveIgnore: boolean | null = null
let interactiveRegion: { open: boolean; overlay: boolean; rect: { x: number; y: number; width: number; height: number } | null } = {
  open: false,
  overlay: false,
  rect: null
}
let externalYield: ExternalYieldController | null = null
let rendererDialogRelease: (() => void) | null = null
const store = new AgentsStore()
// 会话级改动归属：会话开始时给工作区拍基线，之后只把"基线之后变化的文件"算作本次产出
const sessionChanges = new SessionChanges(captureBaseline, diffSinceBaseline)
// 验证命令规则（内置 + 用户自定义），随 save-state 更新
let verificationRules: VerificationRules = {}
const isVerification = (command: string, cwd: string): boolean =>
  isVerificationCommand(command, verificationRules, basename(cwd || ''))
// 审批策略钩子装配：命中规则/本会话放行即自动放行并记审计；会话结束清理临时放行与基线
store.setPolicyHooks({
  autoDecision: policyAutoDecision,
  isVerification,
  onSessionStart: (agentId, cwd) => sessionChanges.ensure(agentId, cwd),
  onSessionEnd: (agentId) => { sessionChanges.forget(agentId); clearSessionAllows(agentId) }
})

// 统一发送通道：退出收尾期窗口可能已销毁，裸 `win?.` 判空挡不住 "Object has been destroyed"
const safeSend = (channel: string, ...args: unknown[]): void => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
}
const terminalWorkspace = createTerminalWorkspaceStore({
  filePath: () => join(app.getPath('userData'), 'terminal-workspace.json'),
  encrypt: (plain) => safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(plain).toString('base64') : plain,
  decrypt: (cipher) => safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(Buffer.from(cipher, 'base64')) : cipher
})
// 提示词资产层 store（spec prompt-workbench-v1 P1）：独立 prompts.json + DPAPI，不进 config.json
const promptLibrary = createPromptLibraryStore({
  filePath: () => join(app.getPath('userData'), 'prompts.json'),
  encrypt: (plain) => safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(plain).toString('base64') : plain,
  decrypt: (cipher) => safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(Buffer.from(cipher, 'base64')) : cipher
})
// 文档截图、安装验证和审计实例必须能隔离 discovery，避免覆盖真实 bridge.json。
const bridge = new BridgeServer(
  store,
  sessionChanges.summary.bind(sessionChanges),
  isolatedSuper ? join(app.getPath('userData'), 'bridge.json') : process.env.AIISLAND_BRIDGE_FILE || undefined,
  // 审批放行前先把基线拍完：用户可能瞬间批准，基线必须早于 Agent 的任何改动
  (event) => sessionChanges.ready(`${event.backend}:${event.sessionId || event.cwd}`, event.cwd)
)
// Codex 实时接入：跟随其 rollout 会话日志（Windows 上 hooks/notify 都不通，这是唯一可靠通道）
const codexTail = new CodexTail(store, sessionChanges.summary.bind(sessionChanges), undefined, { isVerification })
// Super-Agent：后台自主循环（agent-autoloop）的监控与拍板。懒启动——板块未启用时零轮询零请求。
// fetch 走 Node 全局（中台在本机/局域网，系统代理通常不回环，net.fetch 反而连不上 127.0.0.1）。
// 一律使用已安装的 Node 入口，无 shell 或 PATH 后备；隔离实例不运行真实 CLI。
const autoloopCli = (args: string[]) => isolatedSuper ? Promise.resolve({ code: -1, stdout: '', stderr: '隔离模式不运行 CLI' }) : runAutoloopCli(autoloopHome, args, sourceContract.validSourceId)

const superStore = new SuperAgentStore()
const autoloop = new AutoloopProvider({
  homeDir: autoloopHome,
  fetchImpl: (url, init) => globalThis.fetch(url, init),
  spawnImpl: autoloopCli,
  // 事实流水位持久化：重启后从上次 seq 续读 SSE（惰性路径，模块加载时 app 可能还没 ready）
  cursorFile: () => join(app.getPath('userData'), 'super', 'providers', 'autoloop', 'cursor.json')
})
let sourceConnection = { enabled: false, url: '' }
function configureSuper(s: Partial<SuperAgentSettings>): void {
  const cfg = {
    ...(typeof s.enabled === 'boolean' ? { enabled: s.enabled } : {}), ...(typeof s.url === 'string' ? { url: s.url } : {}),
    ...(typeof s.ownerKey === 'string' ? { ownerKey: s.ownerKey } : {}), ...(typeof s.pollMs === 'number' ? { pollMs: s.pollMs } : {})
  }
  const enabled = cfg.enabled ?? sourceConnection.enabled, url = cfg.url ?? sourceConnection.url
  if (enabled !== sourceConnection.enabled || url !== sourceConnection.url) {
    lastSuperRules = []; currentlyPausedSuper.clear(); invalidateSuperRulesMeta()
  }
  sourceConnection = { enabled, url }
  // 通用入站口随本机中台启用而启动；无映射且未启用时保持零监听（首次打开来源卡会按需启动）。
  if (enabled && !superMcpMode) {
    void getSuperIngress().start().catch((err) => console.error('[super-ingress] start failed:', err))
  }
  if (!isolatedSuper) autoloop.configure(cfg)
  // WP-10：providers 数组是**额外**实例（不替代单值字段驱动的本机 autoloop）；总开关同步门控
  if (!isolatedSuper) assembleSuperProviders(s.providers, enabled)
}

// ---- Agent Runtime Catalog：探测本机 claude/codex CLI（只探测 --version，不加载模型/不登录） ----
const probeAgentRuntime = (id: 'claude' | 'codex'): Promise<AgentRuntimeProbe> => new Promise((resolve) => {
  const child = process.platform === 'win32'
    ? spawn('cmd.exe', ['/d', '/s', '/c', `${id} --version`], { windowsHide: true })
    : spawn(id, ['--version'], { windowsHide: true })
  let out = ''
  let done = false
  const finish = (p: AgentRuntimeProbe): void => { if (done) return; done = true; clearTimeout(timer); resolve(p) }
  const timer = setTimeout(() => { try { child.kill() } catch { /* */ } finish({ installed: false, error: '探测超时（5s）' }) }, 5000)
  timer.unref?.()
  child.stdout?.on('data', (d) => { out += String(d) })
  child.on('error', (e) => {
    const code = (e as NodeJS.ErrnoException).code
    finish({ installed: false, error: code === 'ENOENT' ? '未找到命令' : String(e.message).slice(0, 120) })
  })
  child.on('close', (code) => {
    const text = out.trim().split(/\r?\n/)[0] || ''
    finish(code === 0 ? { installed: true, version: text.slice(0, 80) } : { installed: false, error: `退出码 ${code}` })
  })
})
let agentRuntimeCatalog: AgentRuntimeCatalog | null = null
const getAgentRuntimeCatalog = (): AgentRuntimeCatalog => {
  agentRuntimeCatalog ??= new AgentRuntimeCatalog({ probe: probeAgentRuntime })
  return agentRuntimeCatalog
}

// ---- WP-10 多提供方装配：settings.providers（其他循环运行时）→ 独立 AutoloopProvider 实例 ----
// 诚实能力边界（UI 同口径）：额外实例只有「监控快照 + 拍板（answer/resolve）+ 规则 pause/resume/run」；
// 验证门/冻结/预算的现有判定只认本机 autoloop（makeVerifyGate 的 id!==autoloop.id 等，一律不动）。
// 远程实例不读写本机规则文件（super-rules-* 照既有 mayEditLocalRules/remoteRulesDenied 门控，不受影响）。
// 两条装配护栏：homeDir 指向独立隔离目录（自动发现/目录监听都不会命中本机 ~/.agent-autoloop）；
// spawnImpl 恒拒（本机 CLI 只认 ~/.agent-autoloop，远程实例走 CLI 兜底会对错数据）。
const extraSuper = new Map<string, AutoloopProvider>()
const extraSuperCliDenied = (): Promise<{ code: number; stdout: string; stderr: string }> =>
  Promise.resolve({ code: -1, stdout: '', stderr: '额外提供方为远程 HTTP 直连，不做本机 CLI 兜底' })

function assembleSuperProviders(entries: SuperAgentSettings['providers'], masterEnabled: boolean): void {
  const plan = planProviders(entries)
  for (const sk of plan.skipped) console.warn(`[super] 额外提供方「${sk.id}」跳过：${sk.reason}`)
  // 数组变更：注销计划外的实例（stop → 从 store 摘除 → 清引用）
  for (const [id, inst] of [...extraSuper]) {
    if (!plan.items.some((it) => it.id === id)) {
      inst.stop()
      superStore.unregister(id)
      extraSuper.delete(id)
    }
  }
  for (const item of plan.items) {
    let inst = extraSuper.get(item.id)
    if (!inst) {
      inst = new AutoloopProvider({
        id: item.id,
        label: item.label,
        homeDir: join(app.getPath('userData'), 'super', 'remote-homes', item.id),
        fetchImpl: (url, init) => globalThis.fetch(url, init),
        spawnImpl: extraSuperCliDenied,
        cursorFile: () => join(app.getPath('userData'), 'super', 'providers', item.id, 'cursor.json')
      })
      extraSuper.set(item.id, inst)
      superStore.register(inst)
    }
    inst.configure({ enabled: masterEnabled, url: item.url, ownerKey: item.key, pollMs: item.pollMs })
  }
}
// 未启用时可以起草本机规则；配置显式指向远端时不能读写本机文件。worker-only 配置也不是本机 hub。
function mayEditLocalRules(): boolean {
  if (isolatedSuper) return true
  if (!isLocalAutoloopHome(autoloopHome)) return false
  const url = sourceConnection.url
  if (url && !localEventsEndpoint(url)) return false
  if (!existsSync(join(autoloopHome, 'config.json'))) return url === '' || !!localEventsEndpoint(url)
  const installed = localEventsEndpoint(installedHubBase(autoloopHome))
  return !!installed && (url === '' || installed === localEventsEndpoint(url))
}
const remoteRulesDenied = (): SuperRulesResult => ({ ok: false, path: '', error: '当前目标不是本机中台，不能读写本机规则文件' })

// ---- WP-2 岛侧验证门 / WP-4 冻结与预算（运行时权威在主进程；持久化经渲染层 saveState 落 DPAPI）----
const verifyPath = (p: string): string => normalize(expandCwd(p)).toLowerCase() // Windows
/** WP-18 同仓判定：归一化后同目录、或一方是另一方的子目录（仓库根 vs 子目录同仓）。 */
const sameRepoDir = (a: string, b: string): boolean => {
  const na = verifyPath(a), nb = verifyPath(b)
  return na === nb || na.startsWith(nb + sep) || nb.startsWith(na + sep)
}
function makeVerifyGate(generation: number): SuperVerifyGate {
  return new SuperVerifyGate({
    capture: captureBaseline, diff: diffSinceBaseline,
    isTrustedLocal: (id, rule, cwd) => {
      if (id !== autoloop.id || generation !== autoloop.verifyGeneration) return false
      const route = verifyRoute(autoloop.status().url, rule)
      return !!route && verifyPath(route.cwd) === verifyPath(cwd) && autoloop.hasVerifyRoute(rule, route)
    },
    contextOf: (_id, run, _rule, cwd) => ({ crossRound: autoloop.verifyResume(run), foregroundActive: store.snapshot().agents.some((a) =>
      (a.status === 'running' || a.status === 'needs_approval') && !!a.cwd && verifyPath(a.cwd) === verifyPath(cwd)) }),
    onChange: () => { if (generation === autoloop.verifyGeneration) scheduleSuperPush(false) }
  })
}
let verifyGate = makeVerifyGate(autoloop.verifyGeneration)
const freezeEngine = new SuperFreezeEngine({
  ...freezeProvider(() => superStore.find(autoloop.id), () => isolatedSuper || sourceConnection.enabled),
  onChange: persist => { if (persist) persistFreezeSettings(); scheduleSuperPush(false) }
})
const requireDpapi = (): void => {
  if (process.platform !== 'win32' || !safeStorage.isEncryptionAvailable()) throw new Error('DPAPI 不可用')
}
const sourceVault = new SourceKeyVault(join(app.getPath('userData'), 'super', 'source-keys.dpapi'), {
  encrypt: (s) => { requireDpapi(); return safeStorage.encryptString(s) }, decrypt: (b) => { requireDpapi(); return safeStorage.decryptString(b) }
}, sourceContract)
const superEmit = new SuperEmit({
  contract: sourceContract, simulated: isolatedSuper, settings: () => sourceConnection, installedBase: () => installedHubBase(autoloopHome),
  readRules: () => mayEditLocalRules() ? getRulesStore().read().rules : undefined,
  paused: () => isolatedSuper || (sourceConnection.enabled && lastSuperRules.length > 0 && (sourceConnection.url === '' || !!localEventsEndpoint(sourceConnection.url))) ? currentlyPausedSuper : undefined,
  vault: sourceVault, secrets: new SuperSecretsStore({ homeDir: autoloopHome, validSourceId: sourceContract.validSourceId }),
  mint: (id) => autoloopCli(['key', 'new', 'source', id]), request: (...args) => globalThis.fetch(...args)
})
// 通用事件入站：映射只存岛侧（上游 rules.json 不接受未知字段）；密钥校验复用来源密钥库。
let sourceFormats: SourceFormatStore | null = null
const getSourceFormats = (): SourceFormatStore => sourceFormats ??= new SourceFormatStore(
  join(app.getPath('userData'), 'super', 'source-formats.json'), sourceContract.validSourceId
)
let superIngress: SuperIngressServer | null = null
const ingressPort = (): number => {
  const raw = Number(process.env.AIISLAND_SUPER_INGRESS_PORT)
  return Number.isInteger(raw) && raw >= 0 && raw <= 65535 ? raw : 0
}
const ingressDiscoveryFile = (): string => {
  const custom = process.env.AIISLAND_SUPER_INGRESS_FILE
  if (custom && isAbsolute(custom)) return custom
  return isolatedSuper ? join(app.getPath('userData'), 'super-ingress.json') : join(BRIDGE_DIR, 'super-ingress.json')
}
const getSuperIngress = (): SuperIngressServer => superIngress ??= new SuperIngressServer({
  validSourceId: sourceContract.validSourceId,
  mapping: (source) => getSourceFormats().get(source),
  verify: (source, key) => superEmit.verifyIngress(source, key),
  relay: (source, type, subject, eventId) => superEmit.ingest(source, type, subject, eventId),
  discoveryFile: ingressDiscoveryFile(),
  port: ingressPort()
})
// 草稿存储：userData/super/drafts.json——userData 路径在审计隔离 setPath 之后才确定，懒初始化
let draftStore: SuperDraftStore | null = null
const getDraftStore = (): SuperDraftStore => {
  if (!draftStore) draftStore = new SuperDraftStore(join(app.getPath('userData'), 'super', 'drafts.json'))
  return draftStore
}
// WP-11 预设管理器：userData/super/user-presets.json——同 drafts 懒初始化；首次访问即 load()（幂等），
// 之后 list 读内存缓存，add/rename/remove 内部自持久化。
let userPresetsStore: UserPresetsStore | null = null
const getUserPresets = (): UserPresetsStore => {
  if (!userPresetsStore) {
    userPresetsStore = new UserPresetsStore(join(app.getPath('userData'), 'super', 'user-presets.json'))
    userPresetsStore.load()
  }
  return userPresetsStore
}
// AI 编排会话历史：userData/super/ai-plan-history.json——同款懒初始化；首次访问即 load()（幂等）。
let aiPlanHistoryStore: AiPlanHistoryStore | null = null
const getAiPlanHistory = (): AiPlanHistoryStore => {
  if (!aiPlanHistoryStore) {
    aiPlanHistoryStore = new AiPlanHistoryStore(join(app.getPath('userData'), 'super', 'ai-plan-history.json'))
    aiPlanHistoryStore.load()
  }
  return aiPlanHistoryStore
}
const superMain: { verifyConfigs?: Record<string, SuperVerifyConfig>; budget?: SuperBudget; ruleSettings?: Record<string, SuperRuleIslandSettings>; trustEntries?: Record<string, SuperTrustEntry>; trustLevels?: Record<string, TrustLevel>; autoPromote?: boolean; nightQuiet?: SuperNightQuiet; loopApproval?: LoopApprovalMode } = {}
// ===== M3：裁决日志 / 事实黑匣子 / 健康分 / 领域包（userData 路径懒初始化，同 drafts 模式）=====
let decisionLog: DecisionLog | null = null
const getDecisionLog = (): DecisionLog => decisionLog ?? (decisionLog = new DecisionLog(join(app.getPath('userData'), 'super', 'decisions.jsonl')))
// 循环平台 v2：计划版本库（userData/super/plans/<planId>/...）。懒初始化同其它 super 存储。
let planStoreRef: PlanStore | null = null
const getPlanStore = (): PlanStore => planStoreRef ?? (planStoreRef = new PlanStore(join(app.getPath('userData'), 'super', 'plans')))
// L3：规则 → 当前计划版本绑定（运行/历史条目可追溯"按哪版计划在跑"）
let planBindingsRef: PlanBindingStore | null = null
const getPlanBindings = (): PlanBindingStore => {
  if (!planBindingsRef) {
    planBindingsRef = new PlanBindingStore(join(app.getPath('userData'), 'super', 'plan-bindings.json'))
    void planBindingsRef.load()
  }
  return planBindingsRef
}
// ===== 飞书远程审批（P0）：Agent 审批/Plan 审阅的第二入口；认证由 lark-cli 持有 =====
let feishuGatewayRef: FeishuApprovalGateway | null = null
let feishuReadyPromise: Promise<FeishuApprovalGateway> | null = null
const getFeishuGateway = (): FeishuApprovalGateway => {
  if (!feishuGatewayRef) {
    const base = join(app.getPath('userData'), 'feishu')
    feishuGatewayRef = new FeishuApprovalGateway({
      cli: new FeishuCli(),
      configPath: join(base, 'approval.json'),
      statePath: join(base, 'approval-state.json'),
      auditPath: join(base, 'approval-audit.jsonl'),
      readApprovals: (): FeishuApprovalSource[] => store.snapshot().agents
        .filter((a) => a.status === 'needs_approval' && !!a.requestId)
        .map((a) => ({
          requestId: a.requestId as string,
          agentId: a.id,
          tool: a.tool,
          proj: a.proj,
          cwd: a.cwd,
          command: a.command,
          detail: a.detail,
          isPlan: !!a.isPlan,
          createdAt: a.updatedAt
        })),
      decide: (requestId, decision, reason) => {
        if (!store.hasPending(requestId)) return false
        store.decide(requestId, decision, reason)
        return true
      },
      readRuleAlerts: () => superStore.snapshot().rules.flatMap((r) => {
        const grade = r.provider === 'autoloop' ? getRuleHealth().score(r.name).grade : null
        if (!r.paused && grade !== 'D') return []
        return [{
          provider: r.provider,
          rule: r.name,
          reason: r.paused ? (r.pauseReason || '规则已暂停') : `健康度 ${grade}`,
          paused: r.paused,
          grade
        }]
      }),
      ruleAction: async (provider, rule, action) => {
        const p = superStore.find(provider)
        if (!p?.ruleAction) return { ok: false, error: '该循环不支持规则操作' }
        return p.ruleAction(rule, action, { reason: '飞书远程操作' })
      }
    })
  }
  return feishuGatewayRef
}
/** 懒加载配置/身份并启动轮询；重复调用共享同一个 Promise。 */
const feishuReady = (): Promise<FeishuApprovalGateway> => {
  feishuReadyPromise ??= (async () => {
    const g = getFeishuGateway()
    await g.load()
    if (g.getConfig().enabled) {
      await g.probe()
      g.start()
    }
    return g
  })().catch((err) => {
    feishuReadyPromise = null
    throw err
  })
  return feishuReadyPromise
}
// L4：反馈 Proposal（只生成建议，不自动改规则）
let feedbackStoreRef: FeedbackProposalStore | null = null
const getFeedbackStore = (): FeedbackProposalStore => {
  if (!feedbackStoreRef) {
    feedbackStoreRef = new FeedbackProposalStore(join(app.getPath('userData'), 'super', 'feedback-proposals.json'))
    void feedbackStoreRef.load()
  }
  return feedbackStoreRef
}

/** 统一 Run Trace（IPC 与 MCP 共用）：快照 + 验证证据 + 计划绑定 + 裁决 + 规则级事实。 */
const runTraceFor = async (provider: string, runId: number): Promise<import('../shared/protocol').SuperRunTrace | null> => {
  const pid = String(provider || '')
  const rid = Number(runId)
  if (!pid || !Number.isSafeInteger(rid)) return null
  const snap = superStore.snapshot()
  const work = snap.work.find((w) => w.provider === pid && w.runId === rid) || null
  const history = snap.history.find((h) => h.provider === pid && h.runId === rid) || null
  if (!work && !history) return null
  const rule = work?.rule || history?.rule || ''
  const evidence = verifyGate.evidenceOf(pid, rid) || null
  const binding = pid === autoloop.id ? getPlanBindings().get(rule) : null
  const decisions = await getDecisionLog().recent(rule, 20, pid)
  const facts = getFactJournal().query({ provider: pid, rule, limit: 50 })
  return buildRunTrace({ provider: pid, runId: rid, work, history, evidence, plan: binding, decisions, facts })
}
// §F.6 记忆回写节奏（默认 off；同目录小文件 memory-cadence.json 持久计数）。提醒借 freezeEngine.signal 横幅通道。
let memoryCadence: MemoryCadence | null = null
const getMemoryCadence = (): MemoryCadence => memoryCadence ?? (memoryCadence = new MemoryCadence({
  file: () => join(app.getPath('userData'), 'super', 'memory-cadence.json'),
  signal: (id, text) => freezeEngine.signal(id, text)
}))
// 事实黑匣子：内存环形 + 本地 JSONL 持久化（userData/super/facts）。懒初始化 + 启动读回尾部，
// 岛重启后仍能查到在线期间的事实；纯内存查询上界仍是 2000。
let factJournalRef: FactJournal | null = null
const getFactJournal = (): FactJournal => {
  if (!factJournalRef) {
    factJournalRef = new FactJournal({ dir: join(app.getPath('userData'), 'super', 'facts') })
    void factJournalRef.load()
  }
  return factJournalRef
}
// §F.3 拍板幂等集：岛内 IPC/MCP 拍板与外部通道迁移事件共享判重（同一 cardId 恰入账一行）
const superDedupe = new SuperDecisionDedupe()
let ruleHealth: RuleHealth | null = null
const getRuleHealth = (): RuleHealth => {
  if (!ruleHealth) {
    ruleHealth = new RuleHealth(join(app.getPath('userData'), 'super'))
    void ruleHealth.ensureLoaded()
  }
  return ruleHealth
}
// ===== M3 WP-6：autoPromote（默认关）——同目录小文件 promote-window.json 持久 5 轮窗口，重启不重复升 =====
let autoPromoter: AutoPromoter | null = null
const getAutoPromoter = (): AutoPromoter => {
  if (!autoPromoter) {
    autoPromoter = new AutoPromoter({
      levelOf: (rule) => trustLadder.levelOf(rule),
      file: () => join(app.getPath('userData'), 'super', 'promote-window.json'),
      promote: (rule, _from, to, reason) => {
        // 只改岛侧记录（绝不写 rules.json）：档位 + 持久化 + 裁决日志 action 'trust'；横幅由 AutoPromoter 发
        const entry = trustLadder.setLevel(rule, to, reason)
        superMain.trustLevels = { ...superMain.trustLevels, [rule]: entry.level }
        superMain.trustEntries = { ...superMain.trustEntries, [rule]: entry }
        pushSuperSettings()
        void getDecisionLog().append({ provider: '', rule, cardId: 0, action: 'trust', text: reason }).catch(() => {})
        scheduleSuperPush(false)
      }
    })
    void autoPromoter.load()
  }
  return autoPromoter
}
let packRegistry: DomainPackRegistry | null = null
/** 内置包 dev 走仓库 resources/，打包后走 extraResources 的 resourcesPath/domain-packs。 */
const packsBuiltinDir = (): string => existsSync(join(process.cwd(), 'resources', 'domain-packs'))
  ? join(process.cwd(), 'resources', 'domain-packs')
  : join(process.resourcesPath, 'domain-packs')
const getPackRegistry = (): DomainPackRegistry => packRegistry ?? (packRegistry = new DomainPackRegistry(packsBuiltinDir(), join(app.getPath('userData'), 'domains'), join(app.getPath('userData'), 'super', 'domain-packs.json')))
const sanitizeRuleFile = (rule: string): string => String(rule || '').replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 80)
// ===== M3 WP-6/13：信任阶梯 / 产物心跳 =====
const watchStarts = new Map<string, number>()
const watchLines = new Map<string, string>()
const trustLadder = new TrustLadder({
  rules: () => getRulesStore(),
  levels: () => superMain.trustLevels ?? {},
  inFlight: (rule) => superStore.snapshot().work.filter((w) => w.rule === rule && w.state === 'claimed').map((w) => ({ provider: w.provider, runId: w.runId }))
})
const watchEngine = new WatchEngine({
  stat: async (p) => { try { return { mtimeMs: statSync(p).mtimeMs } } catch { return null } },
  settings: (rule) => superMain.ruleSettings?.[rule],
  runs: () => {
    const meta = superRuleMeta()
    const live = new Set<string>()
    const list = superStore.snapshot().work.filter((w) => w.state === 'claimed').map((w) => {
      const key = `${w.rule}:${w.runId}`
      live.add(key)
      if (!watchStarts.has(key)) watchStarts.set(key, Date.now())
      const cwd = meta.cwd.get(w.rule)
      return { rule: w.rule, runId: w.runId, startedAt: watchStarts.get(key) ?? Date.now(), cwd: cwd ? expandCwd(cwd) : undefined }
    })
    for (const key of [...watchStarts.keys()]) if (!live.has(key)) watchStarts.delete(key)
    return list
  },
  onState: (rule, state) => {
    // WatchState 只带 lastModified（epoch ms）；分钟数在这里由 watchStarts（轮领取时刻）与 mtime 现算
    const now = Date.now()
    const startedAt = watchStarts.get(`${rule}:${state.runId}`) ?? now
    const minutesSince = (ms: number | null): number | null => (ms == null ? null : (now - ms) / 60_000)
    watchLines.set(`${rule}:${state.runId}`, watchLine(state.state, (now - startedAt) / 60_000, minutesSince(state.lastModified)))
    scheduleSuperPush(false)
  }
})
/** 最近一份快照的规则名与暂停集（冻结动作的目标清单来源） */
let lastSuperRules: string[] = []
let currentlyPausedSuper = new Set<string>()
/** 冻结落盘不依赖 renderer 在线或回送；pendingState 的其他改动优先于磁盘旧副本。 */
function persistFreezeSettings(budgetEdited = false): void {
  pendingState = freezeEngine.mergeState(withoutSourceKeys(pendingState ?? loadState()), superMain.budget)
  flushState()
  const budget = freezeEngine.budgetWithTrip(superMain.budget)
  // 自动熔断不能把 renderer 正在导入的阈值或验证配置推回旧版。
  safeSend('super-settings', { ...(budgetEdited ? { budget } : {}), freeze: freezeEngine.describe(), tripped: budget?.tripped ?? null })
}
const pushSuperSettings = (): void => { safeSend('super-settings', { verifyConfigs: superMain.verifyConfigs, ruleSettings: superMain.ruleSettings, trustEntries: superMain.trustEntries }) }
function checkSuperBudget(): void {
  void freezeEngine.check(() => {
    const snap = superStore.snapshot()
    return { rules: snap.rules, spend: snap.spend, work: snap.work, budget: superMain.budget }
  }).catch(e => console.error('[super-freeze]', e))
}
// 不同于编辑权限，执行必须同时证明：实际 HTTP 提供方、安装的本机 hub、用户在本机配置的 worker。
const emptyMeta = () => ({ cwd: new Map<string, string>(), access: new Map<string, string>(), routes: new Map<string, VerifyRoute>(), answererless: [] as string[] })
let superRulesMeta = emptyMeta(), metaStamp = ''
const superRuleMeta = (): ReturnType<typeof emptyMeta> => {
  if (!mayEditLocalRules()) return emptyMeta()
  try {
    const st = statSync(getRulesStore().path(), { bigint: true }), stamp = `${st.ino}:${st.ctimeNs}:${st.mtimeNs}:${st.size}`
    if (metaStamp === stamp) return superRulesMeta
    const meta = emptyMeta(), { rules } = getRulesStore().read(), seen = new Set<string>()
    // WP-15：飞书族通道且空 answerers，并被 defaultChannels 或任一规则引用 = 任何人可批的拍板口
    const usedChannels = new Set([...(rules?.defaultChannels ?? []), ...rules?.rules.flatMap((r) => r.channels ?? []) ?? []])
    for (const [id, def] of Object.entries(rules?.channels ?? {})) {
      if (!/feishu|lark|飞书/i.test(`${id} ${def?.name ?? ''}`)) continue
      if (!(def?.answerers ?? []).length && usedChannels.has(id)) meta.answererless.push(def?.name || id)
    }
    for (const r of rules?.rules ?? []) {
      if (!r?.name) continue
      if (seen.has(r.name)) { meta.routes.delete(r.name); continue } // 重名不是唯一授权
      seen.add(r.name)
      const a = rules?.agents && Object.hasOwn(rules.agents, r.to) ? rules.agents[r.to] : undefined
      if (typeof r.cwd === 'string' && r.cwd) {
        meta.cwd.set(r.name, r.cwd)
        if (typeof a?.worker === 'string' && a.worker) meta.routes.set(r.name, { cwd: r.cwd, agent: r.to, worker: a.worker })
      }
      if (a) meta.access.set(r.name, a.access || 'edit')
    }
    metaStamp = stamp; superRulesMeta = meta
    return meta
  } catch { return emptyMeta() }
}
const invalidateSuperRulesMeta = (): void => { metaStamp = '' }
function verifyRoute(base: string | null, rule: string): VerifyRoute | null {
  if (isolatedSuper || !sourceConnection.enabled || superStore.find(autoloop.id) !== autoloop || !verifyGate.getConfig(rule).enabled) return null
  const endpoint = localEventsEndpoint(base)
  if (!endpoint || endpoint !== localEventsEndpoint(installedHubBase(autoloopHome))) return null
  const route = superRuleMeta().routes.get(rule)
  return route && route.worker === installedWorkerName(autoloopHome) ? route : null
}
autoloop.setVerifyHooks({
  route: verifyRoute,
  state: (frame) => { void verifyGate.observe(frame, autoloop.id, (rule) => superRuleMeta().routes.get(rule)?.cwd ?? null) },
  terminal: (id, rule, kind) => { void verifyGate.finish(autoloop.id, id, rule, kind) },
  reset: () => {
    verifyGate = makeVerifyGate(autoloop.verifyGeneration); verifyGate.setConfigs(superMain.verifyConfigs)
    invalidateSuperRulesMeta()
  }
})
// §F.3/WP-15：外部通道拍板（飞书回答、CLI 链接等岛外 answer/resolve）→ 裁决日志 + 健康分。
// 岛内拍板路径（IPC/MCP）成功后先 mark 幂等集；SSE 事实 / recentCards 迁移观察到的同一张卡
// mark 失败即跳过——岛内与岛外恰好各入账一次，谁先到谁入账。
autoloop.on('card-settled', (s: SuperCardSettled) => {
  if (!superDedupe.mark(autoloop.id, s.cardId)) return
  recordExternalSettle({ log: getDecisionLog(), health: getRuleHealth(), cadence: getMemoryCadence() }, autoloop.id, s)
})

/** 快照装饰：rules 行补知情同意卡元数据、history 行挂验证证据、freeze/warnings 合流 */
const decorateSuperSnapshot = (snap: SuperAgentSnapshot): SuperAgentSnapshot => {
  const meta = superRuleMeta()
  // M3：事实入黑匣子环（provider 私有 seq：键 = provider，FactJournal 内部用 provider:seq 去重）
  for (const f of snap.facts) getFactJournal().push(f.provider || autoloop.id, f)
  // M3：终态轮入健康聚合（类内 ready 守卫，重启不重复计数；只入账本机中台的轮次——
  // 远程实例的规则名与本机可能同名，混入会把两边的健康分算在一起）
  const freshTerminal = getRuleHealth().ingest(snap.history.filter((h) => h.provider === autoloop.id))
  // WP-7 补真：ask 打断与重试次数从本机快照的真实卡片/轮次入账（此前这两列长期为 0，健康分名不副实）
  getRuleHealth().ingestAsks(snap.decisions.filter((d) => d.provider === autoloop.id))
  getRuleHealth().ingestWork(snap.work.filter((w) => w.provider === autoloop.id))
  if (superMain.autoPromote && freshTerminal.length) {
    for (const h of freshTerminal) {
      const ev = verifyGate.evidenceOf(h.provider, h.runId)
      getAutoPromoter().observeRound(h.rule, h.outcome, ev ? ev.state : 'none')
    }
  }
  // WP-18：claimed 轮的规则 cwd 与前台活跃会话同仓 → 规则行与该轮标注并行
  const snapForBusy = store.snapshot()
  const busyRules = new Set<string>()
  for (const w of snap.work) {
    // 前台占用与 watchLine 都只适用于本机中台（远程实例没有本机 cwd/陪伴设置，规则名可能同名）
    if (w.provider !== autoloop.id || w.state !== 'claimed') continue
    const ruleCwd = meta.cwd.get(w.rule)
    if (!ruleCwd) continue
    const busy = snapForBusy.agents.some((a) => (a.status === 'running' || a.status === 'needs_approval') && !!a.cwd && sameRepoDir(a.cwd, ruleCwd))
    if (busy) { busyRules.add(w.rule); w.foregroundBusy = true }
  }
  snap.work = snap.work.map((w) => {
    const local = w.provider === autoloop.id
    const b = local ? getPlanBindings().get(w.rule) : null
    return {
      ...w,
      watchLine: local ? (watchLines.get(`${w.rule}:${w.runId}`) ?? null) : null,
      ...(b ? { plan: { planId: b.planId, revision: b.revision, hash: b.hash } } : {})
    }
  })
  // WP-13：本轮不在 work 键集里的 watchLines 条目立即清掉（轮已终态/被移除），防陈旧文案残留
  const liveWatchKeys = new Set(snap.work.map((w) => `${w.rule}:${w.runId}`))
  for (const key of [...watchLines.keys()]) if (!liveWatchKeys.has(key)) watchLines.delete(key)
  snap.rules = snap.rules.map((r) => {
    // 本机 rules.json / 验证门 / 健康 / 信任 / 陪伴都是本机中台的事实：
    // 远程实例的规则行不能按同名规则套本机设置（否则 cwd/权限/健康会串实例）
    if (r.provider !== autoloop.id) {
      return { ...r, agentAccess: null, cwd: null, liveChanges: null, trust: null, health: null, island: null, busyWithForeground: false }
    }
    // 验证通过率：只统计有 pass/fail 结论的证据（skip 不算失败也不算通过），没证据则不传（不给虚高分）
    const ruleEvidence = snap.history
      .filter((h) => h.provider === autoloop.id && h.rule === r.name)
      .map((h) => verifyGate.evidenceOf(h.provider, h.runId))
      .filter((x): x is NonNullable<typeof x> => !!x && (x.state === 'pass' || x.state === 'fail'))
    const verifyPassRate = ruleEvidence.length
      ? ruleEvidence.filter((e) => e.state === 'pass').length / ruleEvidence.length
      : undefined
    const health = getRuleHealth().score(r.name, verifyPassRate)
    // WP-7 恶化沿：A/B/C→D 边沿发一次横幅（基线持久化在 health.json，重启不重响）
    getRuleHealth().noteGrade(r.name, health)
    const binding = getPlanBindings().get(r.name)
    const feedbackProposed = getFeedbackStore().list(r.name).filter((p) => p.status === 'proposed').length
    return {
      ...r,
      agentAccess: meta.access.get(r.name) || null,
      cwd: meta.cwd.get(r.name) || null,
      liveChanges: verifyGate.liveCountOf(r.name, r.provider),
      trust: superMain.trustEntries?.[r.name]?.level ?? null,
      health,
      island: superMain.ruleSettings?.[r.name] ?? null,
      busyWithForeground: busyRules.has(r.name),
      ...(binding ? { plan: { planId: binding.planId, revision: binding.revision, hash: binding.hash } } : {}),
      ...(feedbackProposed > 0 ? { feedbackProposed } : {})
    }
  })
  snap.history = snap.history.map((h) => {
    const ev = verifyGate.evidenceOf(h.provider, h.runId)
    const b = h.provider === autoloop.id ? getPlanBindings().get(h.rule) : null
    const plan = b ? { plan: { planId: b.planId, revision: b.revision, hash: b.hash } } : {}
    return { ...(ev ? { ...h, evidence: ev } : h), ...plan }
  })
  const fr = freezeEngine.describe()
  if (fr) snap.freeze = fr
  // WP-15/§F.3-6：飞书通道空 answerers = 该通道任何人可批——岛本地事实（本机 rules.json）横幅
  const riskyChannels = superRuleMeta().answererless
  freezeEngine.signal('feishu-answerers', riskyChannels.length ? `飞书通道「${riskyChannels.join('、')}」未配 answerers，任何人可批；拍板前请补名单` : '')
  // §F.6 记忆回写节奏：weekly 档每周一首次快照发提醒（off 静默且零成本返回；per20 在裁决追加路径触发）
  getMemoryCadence().weeklyTick(snap.rules.filter((r) => r.provider === autoloop.id).map((r) => r.name))
  // WP-4 警示 + WP-7 D 级恶化沿 + WP-6 autoPromote 晋升告知 + WP-15 昨夜战报（同一 SuperSystemWarning 形状合流）
  snap.warnings = [
    ...freezeEngine.warningsList().map((w) => ({ id: w.id, tone: w.tone, text: w.text, at: w.at, until: w.until })),
    ...getRuleHealth().warnings(),
    ...getAutoPromoter().warnings(),
    ...nightWarningsList()
  ]
  // WP-13 完成提醒：陪伴中的规则 run 到终态 → 响铃 + 弹岛一次（复用循环卡提醒路径）
  notifySuperCompletions(freshTerminal, !!fr?.frozen)
  return snap
}

/** WP-13 完成提醒：本批新终态轮里有陪伴设置（expectedMinutes/watchFiles）的规则 → 弹岛 + 响铃一次。 */
const notifySuperCompletions = (fresh: SuperAgentSnapshot['history'], frozen: boolean): void => {
  if (!fresh.length || frozen || dndActive) return
  if (!fresh.some((h) => companionActive(superMain.ruleSettings?.[h.rule]))) return
  if (win && !win.isDestroyed()) {
    if (!externalYield?.isLowered()) win.setAlwaysOnTop(true, 'screen-saver')
    win.moveTop()
    win.showInactive() // 显示但不抢键盘焦点
  }
  if (soundPref.on) playSound(soundPref.map.approval)
}
// 演示实例（docs:capture / 对比度审计 / 开发预览）：演示 provider **顶替**真实拉取（同 id，动作也走演示）
const demoSuper = isolatedSuper ? withDemoPauses(new DemoSuperProvider()) : null
superStore.register(demoSuper ?? autoloop) // 演示事件流在 app.ready 后启动，此处只注册。
// 可视化编排的规则存储：**懒初始化**。
// 必须在 `app.setPath('userData', ...)`（审计隔离，见下方单实例锁段）之后才能取 userData，
// 否则 demo 环境的 rules.json 会写进真实目录（2026-11-14 自查发现）。
// 首次调用发生在 app ready 之后的 IPC/初始化路径上，那时路径已定。
let rulesStore: AutoloopRulesStore | null = null
function getRulesStore(): AutoloopRulesStore {
  if (rulesStore) return rulesStore
  const demo = isolatedSuper
  const home = autoloopHome
  if (demo) {
    // 演示环境预置一份 rules.json（与演示快照对应），编排工作台开箱可用；跳过官方 check（机器上没装 CLI）
    try {
      mkdirSync(home, { recursive: true })
      const demoRulesPath = join(home, 'rules.json')
      if (!existsSync(demoRulesPath)) {
        writeFileSync(demoRulesPath, JSON.stringify({
          timezone: 'Asia/Shanghai',
          askFirst: ['删数据', '停服', '花钱', '对外发消息'],
          sources: { local: { name: '本机' }, github: { name: 'GitHub', adapter: 'github' }, shop: { name: '业务系统' } },
          agents: {
            claude: { name: 'Claude Code', worker: 'this-pc', use: 'claude', access: 'edit' },
            codex: { name: 'Codex', worker: 'this-pc', use: 'codex', access: 'edit' },
            hermes: { name: 'Hermes', worker: 'this-pc', use: 'command', command: ['hermes', 'chat', '-Q', '-q', '{prompt}'], access: 'read' }
          },
          channels: { desktop: { name: '桌面通知' }, feishu: { name: '飞书' } },
          rules: [
            { name: '早报', when: { cron: '0 8 * * *' }, to: 'claude', cwd: '~/notes', prompt: '整理昨天的笔记和提交，写今天的早报。' },
            { name: '订单跟进', when: { source: 'shop', types: ['order.*'] }, to: 'hermes', cwd: '~/code/shop', skill: 'handle-order', parallel: 3 },
            { name: '网站巡检', when: { cron: '*/5 * * * *' }, to: 'codex', cwd: '~/code/site', prompt: '检查状态与关键内容，异常时提问。' },
            { name: '处理意见', when: { source: 'github', types: ['issues.opened'] }, to: 'claude', cwd: '~/code/app', skill: 'handle-issue' }
          ],
          elsewhere: [{ name: '周报', source: 'shop', to: 'claude', cron: '0 18 * * 0', where: 'Claude 应用的定时任务' }]
        }, null, 2) + '\n', 'utf8')
      }
    } catch { /* 演示目录不可写时编排入口显示错误即可，不影响板块其它功能 */ }
  }
  rulesStore = new AutoloopRulesStore({
    homeDir: home,
    skipCheck: demo,
    spawnImpl: autoloopCli,
    // P12 弹药库：规则 prompt 的 @prompt:<id> 下发前替换为提示词库正文（R7，永不悬空）
    promptResolver: (id) => {
      const lib = promptLibrary.load()
      if (!lib || 'loadFailed' in lib) return null
      const hit = lib.prompts.find((x) => x.id === id && !x.trashed)
      return hit && !hit.locked ? hit.body : null
    }
  })
  return rulesStore
}

const recordingExportJobs = new Map<string, ChildProcess>()
const recordingPreviewDirs = new Map<string, string>()
const lanShares = new Set<LanShareHandle>()
let mjpegServer: MjpegServerHandle | null = null
let recordingSessions: RecordingSessionStore
let recordingProjects: RecordingProjectStore

function yieldToExternalApp(): void {
  externalYield?.yieldWindow()
}

function openExternalTarget(url: string): Promise<void> {
  yieldToExternalApp()
  return shell.openExternal(url)
}

function openPathTarget(path: string): Promise<string> {
  yieldToExternalApp()
  return shell.openPath(path)
}

async function withNativeDialog<T>(open: () => Promise<T>): Promise<T> {
  const release = externalYield?.suspendTopmost()
  try {
    return await open()
  } finally {
    release?.()
  }
}

function showOwnedOpenDialog(options: Electron.OpenDialogOptions): Promise<Electron.OpenDialogReturnValue> {
  const auditPaths = auditOpenPaths()
  if (auditPaths.length) return Promise.resolve({ canceled: false, filePaths: auditPaths })
  return withNativeDialog(() => win && !win.isDestroyed()
    ? dialog.showOpenDialog(win, options)
    : dialog.showOpenDialog(options))
}

/**
 * 审计实例的最低门槛：显式放行 + 隔离 userData。所有审计专用旁路都先过这里，正常运行时两边都不成立。
 */
const isAuditInstance = (): boolean => allowAuditInstance

/**
 * 审计实例（隔离 userData + 显式放行 + 指定导出目录）里免弹窗直接落盘。
 *
 * 原生保存框没法用 CDP 关掉，否则"导出"这条端到端链路在自动化里永远测不到——而这条链路恰好
 * 被"文件写成功但内容不对"坑过两次。三个环境变量缺一不可，正常运行时一个都不会有。
 */
const auditExportDir = (): string => (isAuditInstance() ? process.env['AIISLAND_AUDIT_EXPORT_DIR']?.trim() || '' : '')

/**
 * 审计实例里用环境变量充当"用户在原生文件框里选了哪些文件"。
 *
 * 原生打开框同样没法用 CDP 关掉，批量美化因此是最后一条只有人工点击才能走通的链路。
 * 与保存框同一道闸（放行标记 + 隔离 userData + 显式给出路径），正常运行时一个都不会有。
 */
const auditOpenPaths = (): string[] => isAuditInstance()
  ? (process.env['AIISLAND_AUDIT_OPEN_PATHS'] || '').split(';').map((item) => item.trim()).filter(Boolean)
  : []

/**
 * 文档截图专用：合成一张"演示画面"缩略图，替代真实的屏幕/窗口像素。
 *
 * README 的截图会进公开仓库，而"录制来源"那一格预览拍的正是**运行这台机器的桌面**。开着这个开关，
 * 主进程不再把真实缩略图交给渲染层，而是现画一张明显是示意用的图（桌面底 + 居中窗口 + 任务栏），
 * 窗口标题也一并换成中性名。只在放行的审计实例里、且显式设置 `AIISLAND_AUDIT_PLACEHOLDER_SOURCES=1`
 * 时生效——正常运行时这个变量不存在，采集行为一个字都不变。
 */
const auditPlaceholderSources = (): boolean =>
  isAuditInstance() && process.env['AIISLAND_AUDIT_PLACEHOLDER_SOURCES'] === '1'

const placeholderSourceThumbnail = (width: number, height: number): Electron.NativeImage => {
  // createFromBitmap 在 Windows 上吃 BGRA 原始像素；这里全部现画，不含任何真实屏幕数据
  const pixels = Buffer.alloc(width * height * 4)
  const rect = (x0: number, y0: number, w: number, h: number, r: number, g: number, b: number): void => {
    for (let y = Math.max(0, y0); y < Math.min(height, y0 + h); y += 1) {
      for (let x = Math.max(0, x0); x < Math.min(width, x0 + w); x += 1) {
        const index = (y * width + x) * 4
        pixels[index] = b
        pixels[index + 1] = g
        pixels[index + 2] = r
        pixels[index + 3] = 255
      }
    }
  }
  for (let y = 0; y < height; y += 1) {
    const shade = 30 + Math.round((y / height) * 14)
    rect(0, y, width, 1, shade + 4, shade + 2, shade)
  }
  rect(Math.round(width * 0.16), Math.round(height * 0.14), Math.round(width * 0.68), Math.round(height * 0.6), 58, 56, 54)
  rect(Math.round(width * 0.16), Math.round(height * 0.14), Math.round(width * 0.68), Math.round(height * 0.07), 76, 73, 70)
  rect(0, height - Math.max(6, Math.round(height * 0.06)), width, Math.max(6, Math.round(height * 0.06)), 22, 22, 24)
  return nativeImage.createFromBitmap(pixels, { width, height })
}

function showOwnedSaveDialog(options: Electron.SaveDialogOptions): Promise<Electron.SaveDialogReturnValue> {
  const auditDir = auditExportDir()
  if (auditDir && options.defaultPath) return Promise.resolve({ canceled: false, filePath: join(auditDir, basename(options.defaultPath)) })
  return withNativeDialog(() => win && !win.isDestroyed()
    ? dialog.showSaveDialog(win, options)
    : dialog.showSaveDialog(options))
}

// 转发脚本的绝对路径（dev 指向源码，打包后指向 resources）
const forwarderPath = (name: string): string => {
  if (app.isPackaged) return join(process.resourcesPath, 'hooks-bin', name)
  return join(app.getAppPath(), 'src', 'hooks-bin', name)
}

// 全局接入：
// - Claude Code：hooks（PreToolUse 活动上报 + PermissionRequest 阻塞审批 + 生命周期），全功能。
// - Codex：双通道——① rollout 日志跟随（CodexTail，实时监控+完成，永远可靠）；
//   ② hooks（实测：桌面端会触发审批/事件，CLI 不触发）→ 有则获得审批能力，没有也不影响 ①。
//   notify 在 Windows 被 OpenAI computer-use 独占，不安装。
function doInstallHooks(): void {
  if (isolatedSuper) throw new Error('演示或审计实例不安装真实 hooks')
  installClaudeCode(forwarderPath('cc-forward.mjs'))
  installCodex(forwarderPath('codex-forward.mjs'))
  if (process.platform !== 'win32') installCodexNotify(forwarderPath('codex-notify.mjs'))
}

// hooks 安装延迟路径：渲染层首屏（did-finish-load）或 3s 兜底，先到先用。
// 取舍：安装要写 ~/.claude/settings.json 与 ~/.codex，杀软实时扫描下可能秒级阻塞——曾把
// 开机冷启动卡到窗口迟迟不出。延迟的代价是"岛刚启动这几秒内开始的 CLI 会话不监控 ≈ 岛没开"
// （转发脚本 fail-open，绝不卡住用户 CLI），换窗口立即可用，值得。
// audit:startup 靠 [startup] hooks-deferred-* 标记断言这条路径真的被调度并执行过。
let hooksDeferredScheduled = false
function scheduleDeferredHooks(wanted: boolean): void {
  if (hooksDeferredScheduled) return
  hooksDeferredScheduled = true
  const fire = (): void => {
    startupMark(wanted ? 'hooks-deferred-fire' : 'hooks-deferred-skip')
    if (!wanted) return
    try {
      doInstallHooks()
    } catch (err) {
      console.error('[hooks] install failed:', err)
    }
  }
  const timer = setTimeout(fire, 3000)
  timer.unref?.()
  win?.webContents.once('did-finish-load', () => {
    clearTimeout(timer)
    fire()
  })
}

// 系统托盘：常驻应用的可见入口（窗口不在任务栏，没有托盘就无法正常退出）
let tray: Tray | null = null
function createTray(): void {
  const iconPath = app.isPackaged
    ? join(process.resourcesPath, 'icon-256.png')
    : join(app.getAppPath(), 'build', 'icon-256.png')
  let img = nativeImage.createFromPath(iconPath)
  if (!img.isEmpty()) img = img.resize({ width: 16, height: 16 })
  tray = new Tray(img)
  tray.setToolTip('Agentic-Island · 灵动岛')
  const reveal = (): void => {
    if (!win || win.isDestroyed()) return
    win.showInactive()
    win.moveTop()
    win.webContents.send('reveal')
  }
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '展开灵动岛', click: reveal },
      { label: '命令面板  Ctrl+Alt+K', click: () => openPalette() },
      { label: '第二大脑  Ctrl+Alt+F', click: () => openBrain() },
      { label: '闪念胶囊  Ctrl+Alt+Space', click: () => openCapsule() },
      { label: '截图问答', click: () => openScreenshot() },
      { label: '分析当前屏幕  Ctrl+Alt+A', click: () => void openScreenAnalyze() },
      { type: 'separator' },
      { label: '重启应用', click: () => { app.relaunch(); app.quit() } },
      { label: '退出 Agentic-Island', click: () => app.quit() }
    ])
  )
  tray.on('double-click', reveal)
}

// 多显示器定位：follow=跟随鼠标所在屏；否则用选定显示器索引
let follow = true
let monitorIndex = 0
// 全屏模式：窗口铺满整个物理显示器（display.bounds，含任务栏区域）；否则只铺工作区
let fullMode = false

/** 岛当前的目标显示器（follow=光标所在屏；否则选定索引，索引失效回退首屏） */
function targetDisplay(): Electron.Display {
  const displays = screen.getAllDisplays()
  return follow
    ? screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    : displays[monitorIndex] || displays[0]
}

// 定位代数：每次 positionWindow 递增，用于作废在途的 60ms 校验重试
let positionEpoch = 0
function positionWindow(w: BrowserWindow, force = false): void {
  const display = targetDisplay()
  const { x, y, width, height } = fullMode ? display.bounds : display.workArea
  // 恒定铺满工作区；边界相同就直接跳过（避免任何多余的 setBounds——透明窗 resize/重设都可能闪/抖）
  const cur = w.getBounds()
  if (!force && cur.x === x && cur.y === y && cur.width === width && cur.height === height) return
  // 关键：resizable:false 的窗口在 Windows 上 setBounds 改宽会被忽略 → 先临时放开再收回
  w.setResizable(true)
  w.setBounds({ x, y, width, height })
  w.setResizable(false)
  // 注意：这里不要 webContents.invalidate()——透明窗口上强制全量重绘会产生肉眼可见的闪屏
  // 混合 DPI 屏间移动时 setBounds 可能落到中间值（DIP 换算竞态）→ 60ms 后校验，不符强制重设一次。
  // epoch：期间若又发生了新的定位（切屏/全屏切换），本次过期重试直接作废，避免把窗口拉回旧位置
  const epoch = ++positionEpoch
  setTimeout(() => {
    if (w.isDestroyed() || epoch !== positionEpoch) return
    const now = w.getBounds()
    if (now.x !== x || now.y !== y || now.width !== width || now.height !== height) {
      w.setResizable(true)
      w.setBounds({ x, y, width, height })
      w.setResizable(false)
    }
  }, 60)
}

// 钉屏截图的窗口集合（声明在 onDisplayChange 之前：显示器变化时要遍历它重定位）
const pinnedShots = new Map<string, BrowserWindow>()
let snipWin: BrowserWindow | null = null
let scrollHudWin: BrowserWindow | null = null
let snipTarget: ScreenshotTarget = 'ask'
let snipMode: 'snip' | 'scroll' = 'snip'
let snipConfig: { displayId: string; scaleFactor: number; width: number; height: number; mode: 'snip' | 'scroll' } | null = null
/** 框选期间岛是否原本可见；取消/异常退出时恢复，确认后由抓帧流程统一还原。 */
let snipIslandWasVisible = false
let snipCompleting = false

/** 显示器热插拔 / 分辨率 / DPI 缩放变化：重定位全部岛系窗口（否则岛会偏、不再居中/铺满） */
function onDisplayChange(): void {
  try {
    const n = screen.getAllDisplays().length
    monitorIndex = Math.min(monitorIndex, Math.max(0, n - 1))
    if (win && !win.isDestroyed()) positionWindow(win, true)
    if (widgetWin && !widgetWin.isDestroyed()) placeWidget(widgetWin)
    // 钉屏截图/桌面临时便签按各自所在的显示器 clamp；不能统一挪到岛所在屏
    for (const target of [...pinnedShots.values(), ...stickyWins.values()]) {
      if (target.isDestroyed()) continue
      const bounds = target.getBounds()
      const area = screen.getDisplayMatching(bounds).workArea
      const width = Math.min(bounds.width, area.width)
      const height = Math.min(bounds.height, area.height)
      const x = Math.min(Math.max(bounds.x, area.x), area.x + Math.max(0, area.width - width))
      const y = Math.min(Math.max(bounds.y, area.y), area.y + Math.max(0, area.height - height))
      if (x !== bounds.x || y !== bounds.y || width !== bounds.width || height !== bounds.height) {
        target.setBounds({ x, y, width, height })
      }
    }
  } catch {
    /* 显示器枚举竞态期忽略 */
  }
}

const loopbackHosts = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])
const rendererHtmlPath = (): string => join(__dirname, '../renderer/index.html')
const appWebPreferences = (): Electron.BrowserWindowConstructorOptions['webPreferences'] => ({
  preload: join(__dirname, '../preload/index.js'),
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  // 窗口从不获得焦点（常驻叠层），必须关闭后台节流，否则定时器/WebAudio 会被挂起（提示音不响）
  backgroundThrottling: false
})

function safeExternalUrl(raw: unknown): string | null {
  const text = String(raw || '').trim()
  if (!text || text.length > 4096 || hasNul(text)) return null
  try {
    const url = new URL(text)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null
  } catch {
    return null
  }
}

function devRendererUrl(hash?: string): string | null {
  if (app.isPackaged || !process.env['ELECTRON_RENDERER_URL']) return null
  try {
    const url = new URL(process.env['ELECTRON_RENDERER_URL'])
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !loopbackHosts.has(url.hostname)) {
      console.warn('[security] ignore untrusted ELECTRON_RENDERER_URL:', process.env['ELECTRON_RENDERER_URL'])
      return null
    }
    if (hash) url.hash = hash.replace(/^#/, '')
    return url.toString()
  } catch {
    console.warn('[security] ignore invalid ELECTRON_RENDERER_URL')
    return null
  }
}

function fileUrlPath(raw: string): string {
  return decodeURIComponent(raw).replace(/^\/([A-Za-z]:)/, '$1').replace(/\//g, '\\').toLowerCase()
}

function isTrustedRendererNavigation(raw: string): boolean {
  try {
    const url = new URL(raw)
    const dev = devRendererUrl()
    if (dev && (url.protocol === 'http:' || url.protocol === 'https:')) return url.origin === new URL(dev).origin
    if (url.protocol === 'file:') return fileUrlPath(url.pathname) === rendererHtmlPath().toLowerCase()
  } catch {
    return false
  }
  return false
}

function loadRenderer(w: BrowserWindow, hash?: string): void {
  const dev = devRendererUrl(hash)
  if (dev) void w.loadURL(dev)
  else void w.loadFile(rendererHtmlPath(), hash ? { hash } : undefined)
}

function hardenWindow(w: BrowserWindow): void {
  w.webContents.setWindowOpenHandler(({ url }) => {
    const external = safeExternalUrl(url)
    if (external) void openExternalTarget(external)
    return { action: 'deny' }
  })
  w.webContents.on('will-navigate', (event, url) => {
    if (isTrustedRendererNavigation(url)) return
    event.preventDefault()
    const external = safeExternalUrl(url)
    if (external) void openExternalTarget(external)
  })
}

// 多显示器跟随：持续跟踪光标所在显示器，变化时把岛移过去（此前只在启动时定位一次，导致"跟随"失效）
let followTimer: NodeJS.Timeout | null = null
function startFollowLoop(): void {
  if (followTimer) clearInterval(followTimer)
  followTimer = setInterval(() => {
    if (!win || !follow) return
    try {
      const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      const winDisplay = screen.getDisplayMatching(win.getBounds())
      if (cursorDisplay.id !== winDisplay.id) positionWindow(win)
    } catch {
      /* 忽略 */
    }
  }, 700)
}

function createWindow(): void {
  const wa = screen.getPrimaryDisplay().workArea
  // 远程会话/显示器刚断开时 workArea 可能是 0 或 NaN；CreateWindowEx 收到非法尺寸会直接 FATAL
  const safeX = Number.isFinite(wa.x) ? Math.round(wa.x) : 0
  const safeY = Number.isFinite(wa.y) ? Math.round(wa.y) : 0
  const safeW = Math.max(640, Math.round(Number(wa.width) || 0))
  const safeH = Math.max(480, Math.round(Number(wa.height) || 0))
  win = new BrowserWindow({
    x: safeX,
    y: safeY,
    width: safeW,
    height: safeH,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    fullscreenable: false,
    webPreferences: appWebPreferences()
  })
  hardenWindow(win)
  // 误收起探针（AIISLAND_COLLAPSE_PROBE=1）：主窗口 blur/focus 逐条落盘（含光标屏幕坐标与前台状态），
  // 与渲染层 window.__collapseProbe 的时间线对齐，取证「终端跑命令期间窗口激活被抢」是否真实发生。
  if (process.env.AIISLAND_COLLAPSE_PROBE === '1') {
    const probeLogPath = process.env.AIISLAND_COLLAPSE_PROBE_LOG || join(tmpdir(), 'island-collapse-probe.log')
    const markProbe = (kind: string): void => {
      try {
        const c = screen.getCursorScreenPoint()
        appendFileSync(probeLogPath, `${Date.now()} ${kind} cursor=${c.x},${c.y} focused=${win?.isFocused()}\n`)
      } catch { /* 探针日志失败不影响主流程 */ }
    }
    win.on('blur', () => markProbe('main-blur'))
    win.on('focus', () => markProbe('main-focus'))
    win.on('hide', () => markProbe('main-hide'))
    win.on('show', () => markProbe('main-show'))
  }
  // 首窗可交互的两个时刻标记（audit:startup 断言用；once：reload/activate 重建窗口不重复打点）
  win.once('show', () => startupMark('window-show'))
  win.webContents.once('did-finish-load', () => startupMark('did-finish-load'))

  win.setAlwaysOnTop(true, 'screen-saver')
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  positionWindow(win)

  // 默认整窗点击穿透，转发鼠标移动以便渲染层做命中检测
  win.setIgnoreMouseEvents(true, { forward: true })
  interactiveRegion = { open: false, overlay: false, rect: null }
  lastInteractiveIgnore = true
  if (hitTestTimer) clearInterval(hitTestTimer)
  // 渲染层 mousemove 是主路径；这里按面板矩形做 80ms 兜底，
  // 避免面板刚出现、列表展开或鼠标没移动时第一下点击穿透到桌面。
  hitTestTimer = setInterval(() => {
    if (!win || win.isDestroyed()) return
    let ignore = true
    if (interactiveRegion.open) {
      if (interactiveRegion.overlay || !interactiveRegion.rect) ignore = false
      else {
        const cursor = screen.getCursorScreenPoint()
        const bounds = win.getBounds()
        // 多屏 DPI 修正（v1.5.2 真机「面板/审批卡点了没反应」根因）：cursor 是虚拟桌面**物理像素**，
        // bounds 是**最近屏的 DIP**——跨 DPI 屏（如 150% 副屏）两者差 scaleFactor 倍，
        // 直接相减会把光标判到矩形外 → 80ms 兜底把穿透翻回 → 面板/审批卡点击被系统吞。
        // 换算：物理 → 屏内物理（−display.bounds 物理）→ ÷scaleFactor → 屏内 DIP → 窗口内 DIP。
        const disp = screen.getDisplayMatching(bounds)
        const scale = disp.scaleFactor || 1
        const cx = (cursor.x - disp.bounds.x) / scale
        const cy = (cursor.y - disp.bounds.y) / scale
        const x = cx - bounds.x
        const y = cy - bounds.y
        const r = interactiveRegion.rect
        ignore = !(x >= r.x - 8 && x <= r.x + r.width + 8 && y >= r.y - 8 && y <= r.y + r.height + 8)
      }
    }
    if (ignore !== lastInteractiveIgnore) {
      lastInteractiveIgnore = ignore
      if (ignore) win.setIgnoreMouseEvents(true, { forward: true })
      else win.setIgnoreMouseEvents(false)
    }
  }, 80)
  hitTestTimer.unref?.()
  externalYield?.dispose()
  externalYield = createExternalYieldController({
    collapse: () => safeSend('external-yield'),
    blur: () => win?.blur(),
    setClickThrough: (ignore) => {
      if (ignore) win?.setIgnoreMouseEvents(true, { forward: true })
      else win?.setIgnoreMouseEvents(false)
    },
    setTopmost: setAgenticWindowsTopmost
  })

  loadRenderer(win, process.env.AIISLAND_COLLAPSE_PROBE === '1' ? 'collapse-probe' : undefined)

  // 无边框窗口开不了 DevTools —— 把渲染进程的报错转发到启动终端，便于排查
  // 无边框窗口开不了 DevTools —— 把渲染进程的报错转发到启动终端，便于排查
  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (level >= 2) console.error(`[renderer] ${message} (${sourceId.split('/').pop()}:${line})`)
  })
  win.webContents.on('render-process-gone', (_e, details) => {
    console.error('[renderer] crashed:', details.reason)
  })
  // reload/导航会丢弃防抖中的挂起状态：导航开始时先强制落盘，保证"状态能存活 reload"（截图脚本依赖此不变量）
  win.webContents.on('did-start-navigation', () => flushState())
}

// 智能截图：拉起 Windows 原生框选截图（ms-screenclip），图进剪贴板后轮询取到。
// 重复触发会替换旧轮询；框选期间持续降低岛层级，避免取消后锁死或中途重新盖住系统截图层。
let screenshotTarget: ScreenshotTarget = 'ask'
let screenshotTopmostRelease: (() => void) | undefined
const finishScreenshotFlow = (): void => {
  const release = screenshotTopmostRelease
  screenshotTopmostRelease = undefined
  release?.()
}
const screenshotPoller = createScreenshotPoller({
  readImage: () => readClipboardImageDataUrl(),
  onCapture: (dataUrl) => {
    const target = screenshotTarget
    screenshotTarget = 'ask'
    finishScreenshotFlow()
    win?.setAlwaysOnTop(true, 'screen-saver')
    win?.setIgnoreMouseEvents(false)
    win?.show()
    win?.focus()
    safeSend('screenshot-captured', { dataUrl, target })
  },
  onTimeout: () => {
    screenshotTarget = 'ask'
    finishScreenshotFlow()
  }
})

/**
 * 应用内框选叠层（替代 Windows 截图工具）。
 *
 * 为什么自己做一个：`ms-screenclip:` 是工坊唯一的入口，**截图工具不可用或被策略禁用时整个工坊进不去**；
 * 而且它的输出要先落到剪贴板再读回来，多一道中转。自己做还顺手解决了多屏：叠层只覆盖**光标所在那块屏**，
 * 与抓帧路径（`prepareScreenCapture` 也是按光标挑屏）语义一致。
 *
 * 流程：叠层拖出矩形 → 主进程藏叠层 → 请渲染层按区域抓原生帧 → 打开工坊。
 * 抓图必须在叠层隐藏之后，否则会把自己那层暗底和选框拍进去。
 */
function openSnipOverlay(target: ScreenshotTarget, mode: 'snip' | 'scroll' = 'snip'): boolean {
  if (!win) return false
  if (snipWin && !snipWin.isDestroyed()) { snipWin.focus(); return true }
  // 框选叠层必须独占屏幕：岛留在上层会挡住选区，也容易被误认为截图内容。
  snipIslandWasVisible = win.isVisible()
  snipCompleting = false
  win.hide()
  const display = targetDisplay()
  const { bounds, scaleFactor } = display
  const overlay = new BrowserWindow({
    x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
    frame: false, transparent: true, resizable: false, movable: false, skipTaskbar: true,
    alwaysOnTop: true, hasShadow: false, fullscreenable: false, enableLargerThanScreen: true,
    webPreferences: appWebPreferences()
  })
  hardenWindow(overlay)
  overlay.setAlwaysOnTop(true, 'screen-saver')
  overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  snipConfig = { displayId: String(display.id), scaleFactor, width: bounds.width, height: bounds.height, mode }
  overlay.webContents.on('did-finish-load', () => {
    // 兜底推送；正常路径由 SnipOverlay 的 snip-ready 握手取配置，避免 React 尚未挂 listener。
    overlay.webContents.send('snip-config', snipConfig)
    overlay.show()
    overlay.focus()
    overlay.moveTop()
  })
  loadRenderer(overlay, 'snip')
  overlay.on('closed', () => {
    snipWin = null
    snipConfig = null
    if (!snipCompleting && snipIslandWasVisible && win && !win.isDestroyed()) {
      win.show()
      win.moveTop()
    }
  })
  snipWin = overlay
  snipWin.focus()
  snipTarget = target
  snipMode = mode
  return true
}

/**
 * 滚动截图的进度小窗：一条可点的小药丸，显示已拼接段数与高度，带"完成/取消"。
 * 为什么不复用框选叠层：叠层必须完全隐藏（否则会被拍进画面），而进度反馈得让用户看得见——
 * 两个需求冲突，只能分开。窗口放在目标屏顶部居中，不挡住选区。
 */
function openScrollHud(): boolean {
  if (!win) return false
  if (scrollHudWin && !scrollHudWin.isDestroyed()) { scrollHudWin.show(); return true }
  const { workArea } = targetDisplay()
  const width = 320
  const height = 44
  const hud = new BrowserWindow({
    x: workArea.x + Math.round((workArea.width - width) / 2), y: workArea.y + 12,
    width, height, frame: false, transparent: true, resizable: false, movable: false, skipTaskbar: true,
    alwaysOnTop: true, hasShadow: false, fullscreenable: false, focusable: false,
    webPreferences: appWebPreferences()
  })
  hardenWindow(hud)
  hud.setAlwaysOnTop(true, 'screen-saver')
  hud.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  loadRenderer(hud, 'scrollhud')
  hud.on('closed', () => { scrollHudWin = null })
  scrollHudWin = hud
  return true
}

function closeScrollHud(): void {
  if (scrollHudWin && !scrollHudWin.isDestroyed()) scrollHudWin.close()
  scrollHudWin = null
}

function updateScrollHud(state: ScrollHudState): void {
  if (!scrollHudWin || scrollHudWin.isDestroyed()) return
  scrollHudWin.webContents.send('scroll-hud-state', state)
}

function closeSnipOverlay(): void {
  if (snipWin && !snipWin.isDestroyed()) snipWin.close()
  snipWin = null
}

/** 框选确认：藏掉叠层（含岛），再请渲染层抓指定区域。 */
async function completeSnip(region: ScreenshotSnipRegion): Promise<void> {
  const target = snipTarget
  snipCompleting = true
  closeSnipOverlay()
  if (!win) return
  win.hide()
  // 藏窗要等一拍：透明叠层的退场动画/合成需要一帧，否则暗底会留在抓到的图上
  await new Promise((r) => setTimeout(r, 180))
  win.setAlwaysOnTop(true, 'screen-saver')
  win.setIgnoreMouseEvents(false)
  safeSend('screen-capture-requested', { target, region: { ...region, mode: snipMode } })
}

async function openScreenshot(target: ScreenshotTarget = 'ask', mode: 'snip' | 'scroll' = 'snip'): Promise<void> {
  if (!win) return
  // 主路径：应用内框选。创建失败（极端情况）才退回 Windows 截图工具，保证功能不丢。
  if (openSnipOverlay(target, mode)) return
  await openScreenshotWindowsTool(target)
}

async function openScreenshotWindowsTool(target: ScreenshotTarget = 'ask'): Promise<void> {
  if (!win) return
  yieldToExternalApp()
  // 先取得新 hold，再释放旧 hold；重试瞬间不会闪回最高层。
  const nextRelease = externalYield?.suspendTopmost()
  screenshotPoller.stop()
  finishScreenshotFlow()
  screenshotTopmostRelease = nextRelease
  screenshotTarget = target

  const baseline = await readClipboardImageDataUrl()
  try {
    const child = spawn('explorer.exe', ['ms-screenclip:'], { detached: true, windowsHide: true })
    child.once('error', () => {
      screenshotPoller.stop()
      screenshotTarget = 'ask'
      finishScreenshotFlow()
    })
    child.unref()
    screenshotPoller.start(baseline)
  } catch {
    screenshotTarget = 'ask'
    finishScreenshotFlow()
  }
}

/**
 * 截图的"取像素"交给渲染层，主进程只负责藏岛与挑源。
 *
 * 为什么不在这里出图（实测结论）：缩略图路径只能"按你请求的尺寸缩放"——逻辑尺寸
 * 1707x1067 乘 scaleFactor 1.5 得 2560.5，取整成 2561 去请求，必须重采样一次，
 * 同一张静态图锐度从 84.9 掉到 64.1（真物理尺寸是 2560x1600）。而**媒体流**给的是真原生帧：
 * 实测 Chromium 抓 2560x1600 的锐度与 DPI-aware .NET 直接抓物理像素**完全一致**（35.2983）。
 * 顺带让截图与录制走同一条采集链路。
 */
async function prepareScreenCapture(): Promise<{
  ok: boolean
  sourceId?: string
  displayId?: string
  display?: { width: number; height: number; scaleFactor: number }
  error?: string
}> {
  try {
    const target = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    win?.hide()
    // 藏窗要等一拍，否则会把自己拍进去
    await new Promise((r) => setTimeout(r, 160))
    // 首屏的 getSources 偶尔拿不到全部 display_id（实测连拍 5 张有 1 张错屏），重试一次；
    // 仍不匹配就明确失败——**绝不退到 sources[0]**，那会静默拍到另一块屏。
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } })
      const match = sources.find((item) => item.display_id && item.display_id === String(target.id))
      if (match) {
        return {
          ok: true,
          sourceId: match.id,
          displayId: String(target.id),
          display: { width: target.bounds.width, height: target.bounds.height, scaleFactor: target.scaleFactor }
        }
      }
      if (attempt === 0) await new Promise((r) => setTimeout(r, 240))
    }
    return { ok: false, error: '没有找到光标所在显示器的采集源，请重试' }
  } catch (error) {
    return { ok: false, error: String(error instanceof Error ? error.message : error) }
  }
}

/** 截图完成（成功或失败都要调）：还原岛的显示状态。 */
function finishScreenCapture(): void {
  win?.show()
}

// 屏幕理解：全局热键截整屏 → 交给渲染层（复用截图问 AI 卡）
async function openScreenAnalyze(): Promise<void> {
  if (!win) return
  // 抓帧在渲染层（媒体流拿原生像素），这里只负责藏岛与转发
  win.hide()
  win.setAlwaysOnTop(true, 'screen-saver')
  win.setIgnoreMouseEvents(false)
  safeSend('screen-capture-requested', { target: 'ask' })
}

// 闪念胶囊：全局热键唤出居中输入框（临时让常驻窗口可聚焦，输完/取消后还原点击穿透）
function openCapsule(): void {
  if (!win) return
  win.setAlwaysOnTop(true, 'screen-saver')
  win.setIgnoreMouseEvents(false) // 让胶囊可输入
  win.show()
  win.focus()
  safeSend('capsule-toggle')
}

// 全局命令面板：热键唤出居中搜索框（展开岛并可聚焦，动作执行后停在对应分区）
function openPalette(): void {
  if (!win) return
  win.setAlwaysOnTop(true, 'screen-saver')
  win.setIgnoreMouseEvents(false)
  win.show()
  win.focus()
  safeSend('palette-toggle')
}

// 第二大脑检索：热键唤出跨分区检索浮层
function openBrain(): void {
  if (!win) return
  win.setAlwaysOnTop(true, 'screen-saver')
  win.setIgnoreMouseEvents(false)
  win.show()
  win.focus()
  safeSend('brain-toggle')
}

// 可拆分桌面挂件：独立小窗常驻桌面角，展示主渲染层每秒推送的速览数据（番茄/待办/Agent/媒体）
let widgetWin: BrowserWindow | null = null
let lastWidgetData: unknown = null

/** 挂件锚定到岛所在显示器的右下角（跟随 positionWindow 同一目标屏） */
function placeWidget(w: BrowserWindow): void {
  const W = 268
  const H = 236
  const { workArea } = targetDisplay()
  w.setBounds({ x: workArea.x + workArea.width - W - 20, y: workArea.y + workArea.height - H - 20, width: W, height: H })
}

function openWidget(): void {
  if (widgetWin && !widgetWin.isDestroyed()) { widgetWin.show(); return }
  widgetWin = new BrowserWindow({
    width: 268, height: 236, frame: false, transparent: true, resizable: false, skipTaskbar: true,
    alwaysOnTop: true, hasShadow: false, fullscreenable: false, maximizable: false, minimizable: false,
    webPreferences: appWebPreferences()
  })
  hardenWindow(widgetWin)
  widgetWin.setAlwaysOnTop(true, 'screen-saver')
  widgetWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  placeWidget(widgetWin)
  loadRenderer(widgetWin, 'widget')
  widgetWin.webContents.on('did-finish-load', () => { if (lastWidgetData) widgetWin?.webContents.send('widget-data', lastWidgetData) })
  widgetWin.on('closed', () => { widgetWin = null })
}
function closeWidget(): void {
  if (widgetWin && !widgetWin.isDestroyed()) widgetWin.close()
  widgetWin = null
}

// 钉屏便利贴：每条被钉的便签一个独立浮贴小窗（按便签 id 去重）
interface StickyNoteData { id: number; emoji: string; title: string; md: string; color: string }
const stickyWins = new Map<number, BrowserWindow>()

function setAgenticWindowsTopmost(topmost: boolean): void {
  const windows = [win, widgetWin, ...stickyWins.values(), ...pinnedShots.values()]
  for (const current of windows) {
    if (!current || current.isDestroyed()) continue
    if (topmost) current.setAlwaysOnTop(true, 'screen-saver')
    else current.setAlwaysOnTop(false)
  }
}

function openSticky(note: StickyNoteData): void {
  const exist = stickyWins.get(note.id)
  if (exist && !exist.isDestroyed()) { exist.show(); exist.focus(); return }
  const w = new BrowserWindow({
    width: 240, height: 200, frame: false, transparent: true, resizable: true, skipTaskbar: true,
    alwaysOnTop: true, hasShadow: false, fullscreenable: false, minWidth: 180, minHeight: 120,
    webPreferences: appWebPreferences()
  })
  hardenWindow(w)
  w.setAlwaysOnTop(true, 'screen-saver')
  w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  const { workArea } = targetDisplay()
  const n = stickyWins.size
  w.setBounds({ x: workArea.x + workArea.width - 268 - (n % 3) * 30, y: workArea.y + 60 + (n % 4) * 30, width: 240, height: 200 })
  loadRenderer(w, 'sticky')
  w.webContents.on('did-finish-load', () => w.webContents.send('sticky-data', note))
  w.on('closed', () => stickyWins.delete(note.id))
  stickyWins.set(note.id, w)
}
/**
 * 钉屏截图：把一张图贴在所有窗口最上层，可拖动、可缩放、可调透明度。
 *
 * 与"钉屏便利贴"同一范式（独立小窗 + 推送数据），但补了便利贴漏掉的两件事：
 * 进入 `setAgenticWindowsTopmost` 托管（否则外部应用抢占时它不会被降层/复原），
 * 以及显示器变化时重定位（否则拔掉外接屏后它会留在不存在的坐标上）。
 */
function openPinnedShot(payload: PinnedShotPayload): void {
  const exist = pinnedShots.get(payload.id)
  if (exist && !exist.isDestroyed()) { exist.show(); exist.focus(); return }
  const { workArea } = targetDisplay()
  const n = pinnedShots.size
  // 按图片比例给初始尺寸：最长边不超过工作区的 60%（贴上去看得清，又不会糊满屏）
  const ratio = payload.width > 0 && payload.height > 0 ? payload.width / payload.height : 16 / 9
  const maxW = Math.round(workArea.width * 0.6)
  const maxH = Math.round(workArea.height * 0.6)
  const width = Math.max(160, Math.min(maxW, Math.round(maxH * ratio)))
  const height = Math.max(120, Math.round(width / ratio))
  const w = new BrowserWindow({
    width, height, frame: false, transparent: true, resizable: true, skipTaskbar: true,
    alwaysOnTop: true, hasShadow: true, fullscreenable: false, minWidth: 120, minHeight: 80,
    webPreferences: appWebPreferences()
  })
  hardenWindow(w)
  w.setAlwaysOnTop(true, 'screen-saver')
  w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  w.setBounds({
    x: workArea.x + Math.round(workArea.width * 0.18) + (n % 4) * 32,
    y: workArea.y + Math.round(workArea.height * 0.16) + (n % 5) * 32,
    width, height
  })
  loadRenderer(w, 'pin')
  w.webContents.on('did-finish-load', () => w.webContents.send('pinned-shot', payload))
  w.on('closed', () => pinnedShots.delete(payload.id))
  pinnedShots.set(payload.id, w)
}

function closeSticky(id: number): void {
  const w = stickyWins.get(id)
  if (w && !w.isDestroyed()) w.close()
  stickyWins.delete(id)
}

// 提示音偏好（主进程权威缓存，随 save-state 更新）：按通知类型分声效
const soundPref = {
  on: true,
  map: { waiting: 'chime', approval: 'ping', danger: 'rising', todo: 'marimba' } as Record<string, string>
}
// save-state 防抖：渲染层流式回答期间会高频触发全量状态上报，直接同步写盘（JSON 序列化 + DPAPI 加密 + 双文件写）
// 会反复卡住主进程、拖慢审批链路。最新状态缓存在内存，700ms trailing 落盘，退出时强制冲刷兜底。
let pendingState: Record<string, unknown> | null = null
let saveTimer: NodeJS.Timeout | null = null
const flushState = (): void => {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null }
  if (pendingState) {
    const s = pendingState; pendingState = null
    const r = saveState(s)
    if (!r.ok) safeSend('store-error', r.error || '本地保存失败')
  }
}
const scheduleSave = (state: Record<string, unknown>): void => {
  pendingState = state
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(flushState, 1500)
  saveTimer.unref?.()
}
// 智能勿扰：渲染层据"会议检测 + 用户开关"算出的最终勿扰态；置真时主进程不自动弹窗、不响铃
let dndActive = false
let clipWatchEnabled = true
let stopClipboardWatch: (() => void) | null = null
function setClipboardWatch(on: boolean): void {
  clipWatchEnabled = on
  if (!on) {
    stopClipboardWatch?.()
    stopClipboardWatch = null
    return
  }
  if (!stopClipboardWatch) {
    stopClipboardWatch = startClipboardWatch((item) => safeSend('clipboard-new', item))
  }
}
// 危险命令判定（与渲染层 logic/risk.ts 的 danger 正则同步）
const DANGER_RE = /(rm\s+-[rf]{1,2}|git\s+push\s+.*(--force|-f)|--force\b|sudo\s|dd\s+if=|mkfs|chmod\s+777|>\s*\/dev\/|\bdel\s+\/[fqs]|format\s+[a-z]:|DROP\s+TABLE|TRUNCATE\s+TABLE|shutdown|reboot)/i

const hasNul = (s: string): boolean => s.includes('\0')
const safeName = (name: string, fallback: string): string =>
  String(name || fallback).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim().slice(0, 120) || fallback
const safeExt = (ext: string): string | null => {
  const e = String(ext || '').replace(/^\./, '').toLowerCase()
  return /^[a-z0-9]{1,8}$/.test(e) ? e : null
}

// 状态变化 → 推送快照给渲染层；出现新的待审批/等待回复时：置顶 + 主进程按类型响铃
// （声音在主进程触发，不依赖渲染层——渲染层触发链曾在无焦点窗口下失效）
let prevPending = new Set<string>()
let prevWaiting = new Set<string>()
// Agent 一轮工具调用会产生多条事件：快照 80ms 合并，避免渲染层被事件洪泛反复整树重渲染
let snapTimer: NodeJS.Timeout | null = null
let snapPending = false
const flushAgentSnap = (): void => {
  if (snapTimer) { clearTimeout(snapTimer); snapTimer = null }
  if (!snapPending) return
  snapPending = false
  safeSend('snapshot', store.snapshot())
}
store.on('change', () => {
  snapPending = true
  if (!snapTimer) { snapTimer = setTimeout(flushAgentSnap, 80); snapTimer.unref?.() }
  const snap = store.snapshot()
  const pend = snap.agents.filter((a) => a.status === 'needs_approval')
  const wait = snap.agents.filter((a) => a.status === 'waiting')
  const newPend = pend.filter((a) => a.requestId && !prevPending.has(a.requestId))
  const newWait = wait.filter((a) => !prevWaiting.has(a.id))
  // WP-18 循环审批静默档（保守默认 normal）：quiet 下带 loopRun 的会话审批/计划卡只入队不打断
  // （不响铃不弹岛；快照照常推给渲染层进决策队列与分区卡片；等待回复照常提醒；绝不自动放行）
  const loudPend = newPend.filter((a) => !loopApprovalSilent(a.loopRun, superMain.loopApproval, a.isPlan ? 'plan' : 'approval'))
  const loudWait = newWait.filter((a) => !loopApprovalSilent(a.loopRun, superMain.loopApproval, 'waiting'))
  if ((loudPend.length > 0 || loudWait.length > 0) && !dndActive) {
    if (win) {
      if (!externalYield?.isLowered()) win.setAlwaysOnTop(true, 'screen-saver')
      win.moveTop()
      win.showInactive() // 显示但不抢键盘焦点
    }
    if (soundPref.on) {
      // 优先级：危险审批 > 一般审批 > 等待回复（同时到达时只响最重要的一声）
      const key = loudPend.some((a) => !a.isPlan && DANGER_RE.test(a.command || ''))
        ? soundPref.map.danger
        : loudPend.length > 0
          ? soundPref.map.approval
          : soundPref.map.waiting
      playSound(key)
    }
  }
  prevPending = new Set(pend.map((a) => a.requestId as string).filter(Boolean))
  prevWaiting = new Set(wait.map((a) => a.id))
})

// Super-Agent 快照推送（事件驱动，渲染层零轮询）。新的待拍板卡片与 Agents 审批同权重提醒：
// 置顶弹岛（不抢键盘焦点）+ 响铃，与 store.on('change') 的 PreToolUse 行为对齐。
let prevSuperCards = new Set<string>()
/** WP-17 通知预算：循环 ask 响铃合并窗（同类 5 分钟至多 1 次） */
let superBellAt = 0
// ===== WP-15 夜间静默（默认关，saveState.superAgent.nightQuiet）：静默窗内 ask 卡照常入队，
// 不响铃不弹岛；出窗瞬间把静默期账本结成一条「昨夜战报」横幅（复用快照 warnings 通道） =====
let nightLedger: { asks: number; byRule: Record<string, number> } | null = null
let nightQuietPrev: boolean | null = null
const nightWarnings = new Map<string, SuperSystemWarning>()
/** 窗沿检测（每次推送 + 60s 兜底各调一次）：出窗瞬间出一条战报横幅。返回是否新出了战报。 */
const nightQuietTick = (): boolean => {
  const q = superMain.nightQuiet
  if (!q || q.enabled !== true) {
    nightLedger = null
    nightQuietPrev = false
    return false
  }
  const now = new Date()
  const cur = nightQuietActive(q, now)
  const prev = nightQuietPrev
  nightQuietPrev = cur
  if (!cur) {
    const report = nightLedger
    nightLedger = null
    if (prev === true && report && report.asks > 0) {
      const { fromDay, toDay } = nightReportDays(q, now)
      const cost = getRuleHealth().costOfDays(Object.keys(report.byRule), fromDay, toDay)
      const at = now.getTime()
      nightWarnings.set(`night-report:${toDay}`, {
        id: `night-report:${toDay}`, tone: 'warn', at, until: at + 4 * 3600_000,
        text: nightReportText({ asks: report.asks, byRule: report.byRule, from: q.from, to: q.to, costUsd: cost })
      })
      return true
    }
    return false
  }
  nightLedger = nightLedger ?? { asks: 0, byRule: {} }
  return false
}
/** 过期战报清理后合流进快照 warnings（decorateSuperSnapshot 调用）。 */
const nightWarningsList = (): SuperSystemWarning[] => {
  const now = Date.now()
  for (const [id, w] of nightWarnings) if (w.until <= now) nightWarnings.delete(id)
  return [...nightWarnings.values()]
}
/** 推送节流：高频 SSE（几十条/秒）不能把整座 App 重渲染几十次——首次立即推，250ms 内合并 */
let superPushTrailing: NodeJS.Timeout | null = null
let superPushPending: 'provider' | 'decoration' | null = null
const pushSuperSnapshot = (providerChange: boolean): void => {
  nightQuietTick() // 窗沿检测先行：战报横幅并入本次装饰快照
  const snap = decorateSuperSnapshot(superStore.snapshot())
  safeSend('super-snapshot', snap)
  if (!providerChange) return // 证据或 live 数字变化只重画，不 refresh、不跑门、不重做冻结/通知动作
  const askIds = snap.decisions.filter((d) => d.kind === 'ask').map((d) => d.id)
  const newAsk = askIds.filter((id) => !prevSuperCards.has(id))
  // 冻结期新 ask 卡不响铃不置顶（WP-4）；静默窗内同样只入队（WP-15，账本记战报）；
  // 重启对账 + 预算熔断/重试风暴检测（异步，结果进下个快照）
  const frozen = !!snap.freeze
  const quietNow = nightQuietActive(superMain.nightQuiet, new Date())
  checkSuperBudget() // 同一串行通道内对账/检查；状态变动只补推装饰，不递归检查
  lastSuperRules = snap.rules.map((r) => r.name)
  currentlyPausedSuper = new Set(snap.rules.filter((r) => r.paused).map((r) => r.name))
  if (newAsk.length > 0 && quietNow) {
    // WP-15：静默期只记账（ask 数 + 规则分布），不响铃不弹岛；出窗时由 nightQuietTick 结账
    nightLedger = nightLedger ?? { asks: 0, byRule: {} }
    for (const id of newAsk) {
      const d = snap.decisions.find((x) => x.id === id)
      if (!d) continue
      nightLedger.asks += 1
      if (d.rule) nightLedger.byRule[d.rule] = (nightLedger.byRule[d.rule] ?? 0) + 1
    }
  } else if (newAsk.length > 0 && !dndActive && !frozen) {
    // WP-17 通知预算：同类响铃至多 5 分钟 1 次（窗口仍弹，响铃交给队列条计数吸收）
    if (Date.now() - superBellAt > 5 * 60_000) {
      superBellAt = Date.now()
      if (win) {
        if (!externalYield?.isLowered()) win.setAlwaysOnTop(true, 'screen-saver')
        win.moveTop()
        win.showInactive() // 显示但不抢键盘焦点
      }
      if (soundPref.on) playSound(soundPref.map.approval)
    }
  }
  prevSuperCards = new Set(askIds)
}
function scheduleSuperPush(providerChange: boolean): void {
  if (superPushTrailing) {
    if (providerChange || !superPushPending) superPushPending = providerChange ? 'provider' : 'decoration'
    return
  }
  superPushTrailing = setTimeout(() => {
    superPushTrailing = null
    const pending = superPushPending; superPushPending = null
    if (pending) scheduleSuperPush(pending === 'provider')
  }, 250)
  superPushTrailing.unref?.()
  pushSuperSnapshot(providerChange)
}
superStore.on('change', () => scheduleSuperPush(true))
// WP-15 窗沿兜底：夜间无事件推送时也要在出窗（如 08:00 后 1 分钟内）结出战报；空闲时只是一次本地时钟判断
setInterval(() => { if (nightQuietTick()) scheduleSuperPush(false) }, 60_000).unref?.()

// 抓取网页正文 + <title>（问答附件与知识库共用）；粗提正文，压缩空白，截断上限
// 外部抓取（网页正文等）响应体上限：慢速流式响应也能在超限后立刻中止，防主进程 OOM
const MAX_FETCH_BYTES = 8 * 1024 * 1024

const stripFrontmatter = (s: string): string => s.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim()

// X/Twitter 单条长文：页面本身需登录且是 JS 渲染，直接抓 HTML 只能拿到壳。
// 走 FxTwitter 的公开状态 API 拿全文与图片（第三方只读镜像，不读取用户登录态）。
async function fetchXPostMarkdown(url: string): Promise<{ ok: boolean; text?: string; title?: string; markdown?: string; error?: string } | null> {
  const status = url.match(/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/[^/]+\/status\/(\d+)/i)
  // X Article 的独立链接（/i/article/<id>）不是 status id；公开镜像没有对应接口。
  // 仍先按 status 试一次：部分文章链接里的 id 同时是可解析的推文 id。
  const article = url.match(/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/i\/article\/(\d+)/i)
  const id = status?.[1] || article?.[1]
  if (!id) return null
  try {
    const res = await netFetch(`https://api.fxtwitter.com/status/${id}`, { timeoutMs: 15_000, headers: { accept: 'application/json', 'user-agent': 'agentic-island' } })
    if (!res.ok) {
      if (article) {
        return {
          ok: false,
          error: '这篇 X 文章需要登录 X 才能读取正文，公开镜像（FxTwitter）不提供该文章 ID 的全文。已取消剪藏，避免只保存一段短摘要；请在浏览器打开后全选复制正文再新建便签。'
        }
      }
      return null // 普通推文交给通用 HTML 抓取兜底（通常也失败，但错误更明确）
    }
    const data = (await res.json()) as {
      tweet?: {
        text?: string
        url?: string
        created_at?: string
        author?: { name?: string; screen_name?: string }
        media?: { photos?: { url?: string; altText?: string }[]; videos?: unknown[] }
        article?: FxArticle
      }
    }
    const t = data.tweet
    if (!t) return null
    const author = t.author?.name || t.author?.screen_name || 'X'
    const articleMd = t.article ? articleToMarkdown(t.article) : ''
    // X Article 的封面在 cover_media.media_info.original_img_url；cover_image 是少数镜像的旧字段
    const cover = t.article?.cover_media?.media_info?.original_img_url || t.article?.cover_image?.original_img_url
    const body = articleMd || stripFrontmatter(String(t.text || ''))
    if (!body) {
      if (article) return { ok: false, error: '这篇 X 文章没有可公开读取的正文（可能需要登录或已删除）。' }
      return null
    }
    const photos = (t.media?.photos || []).map((photo) => photo.url).filter((u): u is string => !!u)
    const coverMd = cover && /^https?:\/\//i.test(cover) && !body.includes(cover) ? `![封面](${cover})` : ''
    const md = [coverMd, body, ...(articleMd ? [] : photos.map((src, i) => `![图片 ${i + 1}](${src})`))].filter(Boolean).join('\n\n')
    const articleTitle = String(t.article?.title || '').trim()
    return {
      ok: true,
      text: md,
      markdown: md,
      title: `${articleTitle || String(t.text || '').split('\n')[0].slice(0, 80) || `${author} 的 X 长文`} · ${author}`
    }
  } catch { return null }
}

async function fetchPageText(url: string, cap = 30000): Promise<{ ok: boolean; text?: string; title?: string; markdown?: string; error?: string }> {
  try {
    if (!/^https?:\/\//i.test(url)) return { ok: false, error: '仅支持 http/https 链接' }
    const xPost = await fetchXPostMarkdown(url)
    if (xPost) return xPost
    const res = await netFetch(url, { timeoutMs: 20000, redirect: 'follow', headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } })
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` }
    const html = await readBodyText(res, MAX_FETCH_BYTES)
    const article = extractArticle(html, url)
    if (article.markdown.length > 50) {
      return { ok: true, text: article.markdown.slice(0, cap), markdown: article.markdown.slice(0, cap), title: article.title }
    }
    // 兜底：极简 HTML 或无 article/main 的页面，退回纯文本
    const text = stripFrontmatter(html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&(nbsp|#160);/g, ' ')
      .replace(/&(amp|lt|gt|quot|#39);/g, (m) => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" })[m] || ' ')
      .replace(/\s{2,}/g, ' '))
      .trim()
      .slice(0, cap)
    return text.length > 50 ? { ok: true, text, title: article.title } : { ok: false, error: '未能提取到正文（可能是动态渲染页面/需登录）' }
  } catch (err) {
    return { ok: false, error: String(err instanceof Error ? err.message : err) }
  }
}

function wireIpc(): void {
  ipcMain.handle('runtime-info', () => ({
    version: app.getVersion(),
    packaged: app.isPackaged,
    security: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  }))
  ipcMain.handle('get-snapshot', () => store.snapshot())

  ipcMain.on('decide', (e, msg: DecisionMessage) => {
    if (!ipcOwnerOk(e)) return
    store.decide(msg.requestId, msg.decision, msg.reason)
  })

  // 渲染层命中检测：指针在岛面板上 → 关闭穿透；在透明空白 → 打开穿透
  ipcMain.on('set-ignore-mouse', (_e, ignore: boolean) => {
    if (ignore) win?.setIgnoreMouseEvents(true, { forward: true })
    else win?.setIgnoreMouseEvents(false)
  })
  ipcMain.on('set-interactive-region', (_e, state: typeof interactiveRegion) => {
    if (!state || typeof state !== 'object') return
    interactiveRegion = {
      open: state.open === true,
      overlay: state.overlay === true,
      rect: state.rect && Number.isFinite(state.rect.x) && Number.isFinite(state.rect.y) && Number.isFinite(state.rect.width) && Number.isFinite(state.rect.height)
        ? { x: state.rect.x, y: state.rect.y, width: Math.max(0, state.rect.width), height: Math.max(0, state.rect.height) }
        : null
    }
  })

  // Chromium 的 <input type="file"> 不经过 Electron dialog API，由渲染层显式标记其生命周期。
  ipcMain.on('set-native-dialog-open', (_e, active: boolean) => {
    if (active) {
      if (!rendererDialogRelease) rendererDialogRelease = externalYield?.suspendTopmost() || null
      return
    }
    rendererDialogRelease?.()
    rendererDialogRelease = null
  })

  ipcMain.on('play-sound', (_e, key: string) => playSound(key))

  // 退出应用（设置页按钮；托盘菜单也可退出）
  ipcMain.on('app-quit', () => app.quit())

  // RSS 资讯：抓取并解析单个订阅源
  ipcMain.handle('rss-fetch', async (_e, url: string) => {
    try {
      if (!/^https?:\/\//i.test(String(url))) return { ok: false, error: '链接需以 http(s):// 开头' }
      return { ok: true, items: await fetchRss(String(url)) }
    } catch (err) {
      return { ok: false, error: String(err instanceof Error ? err.message : err) }
    }
  })
  ipcMain.handle('rss-fetch-full', async (_e, url: string) => {
    try {
      if (!/^https?:\/\//i.test(String(url))) return { ok: false, error: '链接需以 http(s):// 开头' }
      return { ok: true, items: await fetchRssFull(String(url)) }
    } catch (err) {
      return { ok: false, error: String(err instanceof Error ? err.message : err) }
    }
  })

  // GitHub 本周热门仓库（迷你条轮播；electron net 走系统代理）
  ipcMain.handle('github-trending', async () => {
    try {
      const since = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10)
      const res = await net.fetch(`https://api.github.com/search/repositories?q=created:%3E${since}&sort=stars&order=desc&per_page=15`, {
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'agentic-island' }
      })
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` }
      const data = (await res.json()) as { items?: { full_name: string; stargazers_count: number; description?: string }[] }
      const items = (data.items || []).map((r) => `⭐ ${r.stargazers_count >= 1000 ? (r.stargazers_count / 1000).toFixed(1) + 'k' : r.stargazers_count} ${r.full_name}${r.description ? ' — ' + r.description.slice(0, 50) : ''}`)
      return { ok: true, items }
    } catch (err) {
      return { ok: false, error: String(err instanceof Error ? err.message : err) }
    }
  })

  // GitHub 富接入：结构化 trending（日/周/月高星）/ 我的仓库 / README（供 AI 解读）。走 net.fetch 继承代理。
  const ghHeaders = (token?: string): Record<string, string> => ({
    accept: 'application/vnd.github+json', 'user-agent': 'agentic-island',
    ...(token ? { authorization: `Bearer ${token}` } : {})
  })
  interface GhRepo { full_name: string; owner: { login: string; avatar_url?: string }; name: string; description?: string; stargazers_count: number; forks_count?: number; language?: string; html_url: string; created_at?: string; updated_at?: string; topics?: string[] }
  const mapRepo = (r: GhRepo): Record<string, unknown> => ({ fullName: r.full_name, owner: r.owner?.login, avatar: r.owner?.avatar_url, name: r.name, desc: r.description || '', stars: r.stargazers_count, forks: r.forks_count || 0, language: r.language || '', url: r.html_url, createdAt: r.created_at, updatedAt: r.updated_at, topics: r.topics || [] })
  const ghRequests = new Map<string, AbortController>()

  ipcMain.handle('github-cancel', (_e, requestId: string) => {
    const id = String(requestId || '')
    ghRequests.get(id)?.abort()
    ghRequests.delete(id)
    return { ok: true }
  })

  ipcMain.handle('github-trending-repos', async (_e, range: 'daily' | 'weekly' | 'monthly', token?: string, requestId?: string) => {
    const ctrl = new AbortController()
    const id = String(requestId || '')
    if (id) ghRequests.set(id, ctrl)
    try {
      const days = range === 'daily' ? 1 : range === 'weekly' ? 7 : 30
      const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)
      const res = await netFetch(`https://api.github.com/search/repositories?q=created:%3E=${since}&sort=stars&order=desc&per_page=25`, { headers: ghHeaders(token), timeoutMs: 12_000, signal: ctrl.signal })
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` }
      const data = (await res.json()) as { items?: GhRepo[] }
      return { ok: true, repos: (data.items || []).map(mapRepo) }
    } catch (e) {
      return { ok: false, error: ctrl.signal.aborted ? '已取消加载' : (e instanceof Error && e.name === 'AbortError' ? '网络超时（12 秒）' : String(e)) }
    } finally {
      if (id) ghRequests.delete(id)
    }
  })
  ipcMain.handle('github-my-repos', async (_e, token: string) => {
    if (!token) return { ok: false, error: '需要 GitHub Token' }
    try {
      const me = await netFetch('https://api.github.com/user', { headers: ghHeaders(token), timeoutMs: 12_000 })
      if (!me.ok) return { ok: false, error: me.status === 401 ? 'Token 无效' : `HTTP ${me.status}` }
      const user = (await me.json()) as { login: string; avatar_url?: string; public_repos?: number; followers?: number; following?: number }
      const res = await netFetch('https://api.github.com/user/repos?sort=updated&per_page=30&affiliation=owner', { headers: ghHeaders(token), timeoutMs: 12_000 })
      const data = res.ok ? ((await res.json()) as GhRepo[]) : []
      return { ok: true, user: { login: user.login, avatar: user.avatar_url, repos: user.public_repos, followers: user.followers, following: user.following }, repos: data.map(mapRepo) }
    } catch (e) { return { ok: false, error: e instanceof Error && e.name === 'AbortError' ? '网络超时（12 秒）' : String(e) } }
  })
  ipcMain.handle('github-search', async (_e, q: string, token?: string, requestId?: string) => {
    const ctrl = new AbortController()
    const id = String(requestId || '')
    if (id) ghRequests.set(id, ctrl)
    try {
      const res = await netFetch(`https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=20`, { headers: ghHeaders(token), timeoutMs: 12_000, signal: ctrl.signal })
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` }
      const data = (await res.json()) as { items?: GhRepo[] }
      return { ok: true, repos: (data.items || []).map(mapRepo) }
    } catch (e) {
      return { ok: false, error: ctrl.signal.aborted ? '已取消加载' : (e instanceof Error && e.name === 'AbortError' ? '网络超时（12 秒）' : String(e)) }
    } finally {
      if (id) ghRequests.delete(id)
    }
  })
  ipcMain.handle('github-readme', async (_e, owner: string, repo: string, token?: string) => {
    try {
      // owner/repo 直接拼进 API URL，必须白名单校验（只允许 GitHub 用户名/仓库名字符）
      if (!/^[\w.-]{1,100}$/.test(String(owner)) || !/^[\w.-]{1,100}$/.test(String(repo))) return { ok: false, error: 'owner/repo 格式无效' }
      const res = await netFetch(`https://api.github.com/repos/${owner}/${repo}/readme`, { headers: { ...ghHeaders(token), accept: 'application/vnd.github.raw+json' }, timeoutMs: 12_000 })
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` }
      return { ok: true, text: (await res.text()).slice(0, 8000) }
    } catch (e) { return { ok: false, error: e instanceof Error && e.name === 'AbortError' ? '网络超时（12 秒）' : String(e) } }
  })

  // 正在播放的媒体（SMTC）+ 媒体键控制（迷你条音乐模式）
  // 多仓库仪表盘：读单个本地仓库的 git 状态（只读，不改动仓库）
  ipcMain.handle('git-status', async (_e, dir: string) => {
    const run = (args: string[]): Promise<string> =>
      new Promise((resolve) => {
        const p = spawn('git', ['-C', dir, ...args], { windowsHide: true })
        let out = ''
        let done = false
        const finish = (): void => { if (done) return; done = true; clearTimeout(timer); resolve(out.trim()) }
        // 网络盘/索引锁会让 git status 永久挂住：8s 强制结束，避免轮询把进程堆满
        const timer = setTimeout(() => { try { p.kill() } catch { /* */ } finish() }, 8000)
        p.stdout.on('data', (d) => { out += String(d) })
        p.on('close', finish)
        p.on('error', finish)
      })
    try {
      const inside = await run(['rev-parse', '--is-inside-work-tree'])
      if (inside !== 'true') return { ok: false, error: '不是 git 仓库' }
      const branch = await run(['rev-parse', '--abbrev-ref', 'HEAD'])
      const porcelain = await run(['status', '--porcelain'])
      const dirty = porcelain ? porcelain.split('\n').filter(Boolean).length : 0
      const last = await run(['log', '-1', '--format=%h|%s|%cr'])
      const [commit = '', subject = '', when = ''] = last.split('|')
      let ahead = 0, behind = 0
      const counts = await run(['rev-list', '--left-right', '--count', 'HEAD...@{upstream}'])
      if (counts && /\d+\s+\d+/.test(counts)) { const [a, b] = counts.split(/\s+/).map(Number); ahead = a || 0; behind = b || 0 }
      return { ok: true, branch, dirty, commit, subject, when, ahead, behind }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })
  ipcMain.on('open-folder', (_e, dir: string) => {
    const target = String(dir || '')
    if (!target || target.length > 4096 || hasNul(target)) return
    void openPathTarget(target)
  })
  // 终端 Ctrl+点击路径：目录存在→开目录，文件存在→开所在目录；不存在→ok:false（调用方静默）。
  // 审计实例 + 显式 AIISLAND_AUDIT_OPEN_PATH_LOG 时只把调用追加进日志供探针插桩断言，不真的弹资源管理器。
  ipcMain.handle('terminal-open-path', async (_e, raw: string) => {
    const target = normalize(String(raw || '').trim().replace(/^["']|["']$/g, ''))
    if (!target || target.length > 4096 || hasNul(target)) return { ok: false, error: '路径无效' }
    const auditLog = isAuditInstance() ? (process.env['AIISLAND_AUDIT_OPEN_PATH_LOG'] || '').trim() : ''
    try {
      const st = await stat(target)
      const kind = st.isDirectory() ? 'dir' : 'file'
      if (auditLog) appendFileSync(auditLog, `${JSON.stringify({ target, kind })}\n`, 'utf8')
      else {
        const err = await openPathTarget(kind === 'file' ? dirname(target) : target)
        if (err) return { ok: false, error: err }
      }
      return { ok: true, kind }
    } catch (e) {
      if (auditLog) appendFileSync(auditLog, `${JSON.stringify({ target, kind: 'missing' })}\n`, 'utf8')
      return { ok: false, error: String(e instanceof Error ? e.message : e) }
    }
  })
  // R8 目录快速预览（只读列表）：块输出的目录列表行点击 → 渲染层浮层展示该目录内容。
  // 不打开资源管理器、不执行任何内容；单层列表上限 200 条，目录在前、名称自然序。
  ipcMain.handle('terminal-list-dir', async (_e, raw: string) => {
    const target = normalize(String(raw || '').trim().replace(/^["']|["']$/g, ''))
    if (!target || target.length > 4096 || hasNul(target)) return { ok: false, error: '路径无效' }
    try {
      const st = await stat(target)
      if (!st.isDirectory()) return { ok: false, error: '不是目录' }
      const dirents = await readdirP(target, { withFileTypes: true })
      const entries = dirents
        .map((d) => ({ name: d.name, dir: d.isDirectory() }))
        .slice(0, 400)
        .sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, 'zh-CN') : a.dir ? -1 : 1))
        .slice(0, 200)
      return { ok: true, path: target, entries }
    } catch (e) {
      return { ok: false, error: String(e instanceof Error ? e.message : e) }
    }
  })
  ipcMain.handle('pick-directory', async (_e, initialPath?: string) => {
    try {
      const suggested = String(initialPath || '').trim()
      const r = await showOwnedOpenDialog({
        title: '选择 PowerShell 工作目录',
        properties: ['openDirectory', 'createDirectory'],
        ...(suggested && suggested.length <= 4096 && !hasNul(suggested) ? { defaultPath: suggested } : {})
      })
      if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true }
      return { ok: true, path: r.filePaths[0] }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })

  ipcMain.handle('capture-screen-prepare', () => prepareScreenCapture())
  ipcMain.handle('capture-screen-finish', () => { finishScreenCapture(); return { ok: true } })

  // Markdown 本地文件：打开 / 另存为
  // 直写白名单：existingPath 只允许回写本次会话内经对话框打开/保存过的路径，渲染层不可任意指定写入位置
  const mdWritablePaths = new Set<string>()
  /** BOM / GBK 兜底解码：记事本保存的 UTF-8 BOM 与中文 Windows ANSI 文件都能正常打开 */
  const decodeMdBuffer = (buf: Buffer): string => {
    const body = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf ? buf.subarray(3) : buf
    try { return new TextDecoder('utf-8', { fatal: true }).decode(body) } catch {
      try { return new TextDecoder('gbk').decode(body) } catch { return new TextDecoder('utf-8').decode(body) }
    }
  }
  ipcMain.handle('open-md-file', async () => {
    try {
      const readMd = async (p: string): Promise<string> => {
        const s = await stat(p)
        if (s.size > 20_000_000) throw new Error(`文件过大（${(s.size / 1048576).toFixed(1)} MB，上限 20 MB）`)
        return decodeMdBuffer(await readFile(p))
      }
      // 审计实例可用环境变量指定文件（原生打开框无法在自动化里关闭）
      const auditMd = isAuditInstance() ? (process.env['AIISLAND_AUDIT_OPEN_MD'] || '').trim() : ''
      if (auditMd) {
        const content = await readMd(auditMd)
        mdWritablePaths.add(auditMd)
        return { ok: true, path: auditMd, name: basename(auditMd), content }
      }
      const r = await showOwnedOpenDialog({ title: '打开 Markdown 文件', properties: ['openFile'], filters: [{ name: 'Markdown / 文本', extensions: ['md', 'markdown', 'txt', 'mdx'] }] })
      if (r.canceled || !r.filePaths[0]) return { ok: false }
      const path = r.filePaths[0]
      const content = await readMd(path)
      mdWritablePaths.add(path)
      return { ok: true, path, name: basename(path), content }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })
  ipcMain.handle('save-md-file', async (_e, content: string, suggestName: string, existingPath?: string) => {
    try {
      if (typeof content !== 'string' || content.length > 20_000_000 || hasNul(content)) return { ok: false, error: '内容无效或过大' }
      let path = typeof existingPath === 'string' && existingPath.length <= 4096 && !hasNul(existingPath) && mdWritablePaths.has(existingPath) ? existingPath : ''
      if (!path) {
        const r = await showOwnedSaveDialog({ title: '保存 Markdown', defaultPath: (suggestName || '未命名') + '.md', filters: [{ name: 'Markdown', extensions: ['md'] }] })
        if (r.canceled || !r.filePath) return { ok: false }
        path = r.filePath
      }
      // 先写临时文件再原子替换：写一半崩溃不会把用户原稿截断；rename 失败（文件被占用）再退回直写
      const tmp = `${path}.aiisland.tmp`
      try {
        await writeFile(tmp, content, 'utf8')
        await rename(tmp, path)
      } catch {
        await writeFile(path, content, 'utf8')
        await rm(tmp, { force: true }).catch(() => { /* 忽略清理失败 */ })
      }
      mdWritablePaths.add(path)
      return { ok: true, path, name: basename(path) }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })

  // 导出 PDF：离屏窗口渲染 HTML → printToPDF → 另存
  ipcMain.handle('export-pdf', async (_e, html: string, name: string) => {
    let w: BrowserWindow | null = null
    try {
      if (typeof html !== 'string' || html.length > 5_000_000 || hasNul(html)) return { ok: false, error: 'HTML 内容无效或过大' }
      w = new BrowserWindow({
        show: false,
        width: 900,
        height: 1200,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          allowRunningInsecureContent: false
        }
      })
      hardenWindow(w)
      await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
      const pdf = await w.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true })
      const r = await showOwnedSaveDialog({ title: '导出 PDF', defaultPath: safeName(name, '文档') + '.pdf', filters: [{ name: 'PDF', extensions: ['pdf'] }] })
      if (r.canceled || !r.filePath) return { ok: false }
      await writeFile(r.filePath, pdf)
      return { ok: true, path: r.filePath }
    } catch (e) {
      return { ok: false, error: String(e) }
    } finally {
      w?.destroy()
    }
  })
  // 导出任意文本文件（HTML / TXT 等）
  ipcMain.handle('save-text', async (_e, content: string, name: string, ext: string) => {
    try {
      const safe = safeExt(ext)
      if (!safe) return { ok: false, error: '文件扩展名无效' }
      if (typeof content !== 'string' || content.length > 10_000_000 || hasNul(content)) return { ok: false, error: '内容无效或过大' }
      const r = await showOwnedSaveDialog({ title: '导出', defaultPath: `${safeName(name, '文档')}.${safe}`, filters: [{ name: safe.toUpperCase(), extensions: [safe] }] })
      if (r.canceled || !r.filePath) return { ok: false }
      await writeFile(r.filePath, content, 'utf8')
      return { ok: true, path: r.filePath }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })

  ipcMain.handle('media-info', () => getMediaInfo())
  ipcMain.on('media-key', (_e, cmd: string) => mediaKey(String(cmd)))
  // 歌词：从 lrclib.net（免费无鉴权）按曲名+歌手取 LRC；走 net.fetch 继承系统代理
  ipcMain.handle('lyrics-fetch', async (_e, title: string, artist: string) => {
    try {
      const u = `https://lrclib.net/api/get?track_name=${encodeURIComponent(title)}&artist_name=${encodeURIComponent(artist || '')}`
      const res = await net.fetch(u)
      if (!res.ok) return { ok: false }
      const j = (await res.json()) as { syncedLyrics?: string; plainLyrics?: string }
      return { ok: true, lrc: j.syncedLyrics || '', plain: j.plainLyrics || '' }
    } catch {
      return { ok: false }
    }
  })

  // 内嵌真 PTY 终端（ConPTY PowerShell，多标签）。R6：pty-data 经 8ms 合批（前沿直发+尾批合并）——
  // 基准实测 10 万行洪泛会拆成 ~9.6 万个 18 字节小 chunk 逐条发 IPC，合批后消息数降两个数量级
  // （95,811 → 1,872），输出内容与顺序逐字节不变（scripts/test-terminal-r6.ts / bench 场景 A）。
  // 窗口 8ms 而非 16ms 的原因见 term-pty.ts（回显多 chunk 不吃满窗口，输入延迟不回退）。
  const ptyDataCoalescer = createPtyDataCoalescer({ flush: (id, data) => safeSend('pty-data', { id, data }) })
  setPtySink((id, data) => ptyDataCoalescer.feed(id, data))
  // R7 断连韧性：自动重启失败时通知渲染层（状态栏显示「PTY 已断开 · 点击重连」，绝不静默吞输入）
  setPtyLostSink((id) => safeSend('pty-lost', { id }))
  ipcMain.handle('pty-ensure', (_e, id: string, cols: number, rows: number, cwd?: string, profile?: TerminalShellProfile, environment?: Record<string, string>) => {
    const env = environment && typeof environment === 'object' ? Object.fromEntries(Object.entries(environment).filter(([key, value]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && typeof value === 'string').slice(0, 40)) : undefined
    return ptyEnsure(String(id), Number(cols), Number(rows), typeof cwd === 'string' ? cwd : undefined, profile, env)
  })
  ipcMain.on('pty-input', (_e, id: string, data: string) => ptyInput(String(id), String(data)))
  ipcMain.on('pty-resize', (_e, id: string, cols: number, rows: number) => ptyResize(String(id), Number(cols), Number(rows)))
  ipcMain.on('pty-kill', (_e, id: string) => ptyKill(String(id)))
  // R6 空闲挂起：杀 PTY 进程但保留尺寸/profile/cwd/env 元数据（回车重连按原配置自动重启）
  ipcMain.handle('pty-suspend', (_e, id: string) => ptySuspend(String(id)))
  // R6 基准探针：进程内存与 PTY 会话数。只对审计实例开放真实数据（与免弹窗导出同一门槛），
  // 正常运行一律 ok:false——不给渲染层任何越权读取主进程状态的常规通道。
  ipcMain.handle('debug-process-stats', () => {
    if (!isAuditInstance()) return { ok: false, audit: false, rss: 0, heapUsed: 0, ptySessions: 0, ptyAliveIds: [] }
    const memory = process.memoryUsage()
    // ignoreMouse（v1.5.1 Stage 探针用）：当前点击穿透状态——peek/panel 命中区豁免生效时应翻转为 false
    // region：渲染层上报的原始 interactiveRegion（排查「hotzone 上报是否送达主进程」）
    return { ok: true, audit: true, rss: memory.rss, heapUsed: memory.heapUsed, ptySessions: ptyAliveCount(), ptyAliveIds: ptyAliveIds(), ignoreMouse: lastInteractiveIgnore === true, region: interactiveRegion }
  })
  // R7 断连韧性审计开口：开关「PTY spawn 必失败」，供隔离探针验证「PTY 已断开 · 点击重连」链路。
  // setPtySpawnFailHook 内部再查一次 AIISLAND_ALLOW_AUDIT_INSTANCE，正常运行恒不可开。
  ipcMain.handle('debug-pty-fail-spawn', (_e, on: boolean) => {
    if (!isAuditInstance()) return false
    setPtySpawnFailHook(!!on)
    return true
  })
  // R5 默认 Profile 探测：pwsh/WSL 本机可用性（UI 据此隐藏不可用档）
  ipcMain.handle('terminal-env-detect', () => detectTerminalShells())
  ipcMain.handle('terminal-workspace-load', () => terminalWorkspace.load())
  ipcMain.on('terminal-workspace-save', (_e, state: TerminalWorkspaceState) => terminalWorkspace.save(state))
  ipcMain.handle('prompts-load', () => promptLibrary.load())
  ipcMain.on('prompts-save', (_e, lib: PromptLibrary) => promptLibrary.save(lib))
  ipcMain.handle('terminal-workspace-clear-snapshots', () => terminalWorkspace.clearSnapshots())
  ipcMain.handle('terminal-project-inspect', (_e, cwd: string) => inspectTerminalProject(String(cwd || '')))
  ipcMain.handle('terminal-workspace-export', async (_e, state: TerminalWorkspaceState) => {
    try {
      const clean = terminalWorkspaceExportState(state)
      const result = await showOwnedSaveDialog({ title: '导出终端工作区', defaultPath: 'agentic-island-terminal-workspace.json', filters: [{ name: 'JSON', extensions: ['json'] }] })
      if (result.canceled || !result.filePath) return { ok: false, canceled: true }
      await writeFile(result.filePath, JSON.stringify(clean, null, 2), 'utf8')
      return { ok: true, path: result.filePath }
    } catch (error) { return { ok: false, error: String(error) } }
  })
  ipcMain.handle('terminal-workspace-import', async () => {
    try {
      const result = await showOwnedOpenDialog({ title: '导入终端工作区', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] })
      if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true }
      const raw = JSON.parse(await readFile(result.filePaths[0], 'utf8')) as TerminalWorkspaceState
      // 导入只解析预览，不覆盖磁盘：用户确认应用后渲染层再走正常保存
      return { ok: true, state: normalizeTerminalWorkspace(raw) }
    } catch (error) { return { ok: false, error: String(error) } }
  })
  app.on('will-quit', () => {
    flushState(); stopClipboardWatch?.(); ptyKillAll(); killAllFollowups(); globalShortcut.unregisterAll()
    feishuGatewayRef?.stop()
    superIngress?.stop()
    for (const share of lanShares) void share.close()
    lanShares.clear()
    if (mjpegServer) { void mjpegServer.close(); mjpegServer = null }
    void stopObsVirtualCamera({})
  })

  // 智能勿扰：渲染层把最终勿扰态告知主进程（真则不自动弹窗/响铃）
  ipcMain.on('set-dnd', (_e, active: boolean) => { dndActive = !!active })

  // 桌面挂件：开关 + 主渲染层推送速览数据 → 转发给挂件窗口
  ipcMain.on('toggle-widget', (_e, active: boolean) => { if (active) openWidget(); else closeWidget() })
  ipcMain.on('widget-push', (_e, data: unknown) => {
    lastWidgetData = data
    if (widgetWin && !widgetWin.isDestroyed()) widgetWin.webContents.send('widget-data', data)
  })
  ipcMain.on('widget-reveal', () => { safeSend('reveal') })

  // 钉屏便利贴：开关 / 内容更新 / 浮贴自身关闭
  ipcMain.on('toggle-sticky', (_e, note: StickyNoteData) => {
    if (stickyWins.has(note.id)) closeSticky(note.id)
    else openSticky(note)
  })
  ipcMain.on('sticky-push', (_e, note: StickyNoteData) => {
    const w = stickyWins.get(note.id)
    if (w && !w.isDestroyed()) w.webContents.send('sticky-data', note)
  })
  ipcMain.on('close-sticky', (_e, id: number) => closeSticky(id))

  // 闪念胶囊：渲染层关闭后还原（若面板未展开则恢复点击穿透，让键盘焦点归还桌面）
  ipcMain.on('capsule-closed', () => {
    if (!win) return
    win.blur()
    win.setIgnoreMouseEvents(true, { forward: true })
  })

  // 灵感便签：抓取网页正文（去标签的纯文本，供 AI 整理成便签）
  ipcMain.handle('fetch-url-text', async (_e, url: string) => fetchPageText(String(url), 30000))

  // 飞书日历：拉取并解析 ICS 订阅链接（主进程 fetch，避免渲染层跨域限制）
  ipcMain.handle('calendar-fetch', async (_e, url: string) => {
    try {
      if (!/^(https|webcal):\/\//i.test(String(url))) return { ok: false, error: '链接需以 https:// 或 webcal:// 开头' }
      return { ok: true, events: await fetchIcs(String(url)) }
    } catch (err) {
      return { ok: false, error: String(err instanceof Error ? err.message : err) }
    }
  })

  // 飞书日历 CalDAV（官方支持路径：设置→日历→CalDAV 同步 生成账号）
  ipcMain.handle('caldav-fetch', async (_e, cfg: { server: string; username: string; password: string }) => {
    try {
      // 飞书给的地址是裸域名（caldav.feishu.cn）——自动补 https:// 前缀
      const server = /^https?:\/\//i.test(String(cfg?.server || '')) ? cfg.server : `https://${String(cfg?.server || '').trim()}`
      if (!cfg?.username || !cfg?.password) return { ok: false, error: '请填写 CalDAV 用户名与密码' }
      return { ok: true, events: await fetchCaldav({ ...cfg, server }, parseIcs) }
    } catch (err) {
      return { ok: false, error: String(err instanceof Error ? err.message : err) }
    }
  })

  // 跳转到终端/桌面端：
  //  1) 已捕获窗口句柄 → 聚焦(最小化自动还原) + WT 多标签时 UIA 精确切到该会话的标签页
  //  2) 进程链反查 → 同上
  //  3) 终端标题含项目名 → 4) 桌面端应用窗口（Claude/Codex/ChatGPT，任意进程按标题/进程名，最小化还原）
  ipcMain.handle('jump-to-terminal', async (_e, agentId: string, hint?: TerminalJumpHint) => {
    // 会话结束后 Agent 已从快照移除：用验收记录留存的线索兜底（终端窗口通常仍然开着）
    const live = store.snapshot().agents.find((a) => a.id === agentId)
    const agent: { proj: string; backend: 'claude-code' | 'codex'; termHwnd?: string; ppid?: number } | null =
      live ?? (hint
        ? { proj: hint.proj || '', backend: hint.backend || 'claude-code', termHwnd: hint.termHwnd, ppid: hint.ppid }
        : null)
    if (!agent) return false
    yieldToExternalApp()
    const tabHints = [agent.proj, agent.backend === 'codex' ? 'codex' : 'claude'].filter(Boolean)
    if (agent.termHwnd && (await focusByHwnd(agent.termHwnd))) {
      selectWtTab(agent.termHwnd, tabHints).catch(() => {}) // 尽力切标签页，失败不影响窗口聚焦
      return true
    }
    if (agent.ppid && (await focusByPid(agent.ppid))) return true
    if (await focusByTitle(agent.proj || '')) return true
    // 桌面端兜底：不限进程名按标题匹配（终端名单外的 Electron 应用）
    const apps = agent.backend === 'codex' ? ['Codex', 'ChatGPT'] : ['Claude']
    for (const t of apps) {
      if (await focusAnyByTitle(t)) return true
    }
    return false
  })

  // 让原会话继续补验证：claude --resume / codex exec resume，输出经 followup-event 流回卡片
  ipcMain.handle('agent-followup', (_e, req: FollowupRequest) =>
    startFollowup(req, (ev) => safeSend('followup-event', ev)))
  ipcMain.on('agent-followup-cancel', (_e, runId: string) => cancelFollowup(String(runId || '')))

  ipcMain.on('set-autostart', (_e, on: boolean) => {
    if (!isolatedSuper) app.setLoginItemSettings({ openAtLogin: on })
  })

  ipcMain.on('reposition', (_e, opts: { follow: boolean; monitorIndex: number }) => {
    follow = opts.follow
    monitorIndex = opts.monitorIndex
    if (win) positionWindow(win)
  })

  // 尺寸切换只是渲染层布局变化，保留为空实现（兼容旧调用）
  ipcMain.on('set-size-mode', () => { /* no-op */ })
  // 全屏模式：窗口铺满整个物理显示器（display.bounds，screen-saver 层级可盖任务栏）；退出回到工作区
  ipcMain.on('set-full-mode', (_e, full: boolean) => {
    fullMode = !!full
    if (win) positionWindow(win, true)
  })
  // 真实显示器列表（设置页选择用）
  ipcMain.handle('get-displays', () => {
    const primaryId = screen.getPrimaryDisplay().id
    return screen.getAllDisplays().map((d, i) => ({
      id: d.id,
      index: i,
      label: d.label || `显示器 ${i + 1}`,
      primary: d.id === primaryId,
      width: d.size.width,
      height: d.size.height,
      scaleFactor: d.scaleFactor
    }))
  })

  // 界面缩放（字体清晰度/可读性：0.9–1.3）
  ipcMain.on('set-zoom', (_e, z: number) => {
    win?.webContents.setZoomFactor(Math.max(0.85, Math.min(1.35, Number(z) || 1)))
  })

  // 灵动岛整体宽度（标准模式，380–880；迷你条宽度随之同步）
  ipcMain.on('set-island-width', () => { /* 窗口恒定铺满，岛宽只是渲染层布局，无需 resize */ })

  ipcMain.handle('install-hooks', () => {
    try {
      doInstallHooks()
      return { ok: true }
    } catch (e) {
      return { ok: false, error: String(e instanceof Error ? e.message : e) }
    }
  })

  ipcMain.handle('uninstall-hooks', () => {
    if (isolatedSuper) return { ok: false, error: '演示或审计实例不卸载真实 hooks' }
    try {
      uninstallClaudeCode(forwarderPath('cc-forward.mjs'))
      uninstallCodex(forwarderPath('codex-forward.mjs'))
      uninstallCodexNotify()
      return { ok: true }
    } catch (e) {
      return { ok: false, error: String(e instanceof Error ? e.message : e) }
    }
  })

  ipcMain.handle('llm-complete', (_e, cfg: LlmRequestConfig, system: string, user: string | Array<Record<string, unknown>>, deep?: boolean, history?: { role: 'user' | 'assistant'; content: string }[], continueOnLength?: boolean) =>
    llmComplete(cfg, system, user, deep, history || [], continueOnLength === true))

  // 云端流式回答：runId 由渲染层生成（取消要用），事件走 llm-stream-event；HTTP 请求在主进程内可 abort。
  const llmRunCtrls = new Map<string, AbortController>()
  ipcMain.handle('llm-stream', async (_e, cfg: LlmRequestConfig, system: string, user: string | Array<Record<string, unknown>>, deep: boolean, history: { role: 'user' | 'assistant'; content: string }[], runId: string, continueOnLength?: boolean) => {
    const id = String(runId || '').slice(0, 80)
    if (!id) return { ok: false, error: '缺少 runId' }
    if (llmRunCtrls.has(id)) return { ok: false, error: '重复的 runId' }
    const ctrl = new AbortController()
    llmRunCtrls.set(id, ctrl)
    void (async () => {
      try {
        const r = await llmStream(cfg, system, user, !!deep, history || [], (ev) => safeSend('llm-stream-event', { runId: id, ev }), ctrl.signal, continueOnLength === true)
        if (ctrl.signal.aborted) safeSend('llm-stream-event', { runId: id, ev: { kind: 'error', text: '已停止' } })
        else if (!r.ok) safeSend('llm-stream-event', { runId: id, ev: { kind: 'error', text: r.error || '请求失败' } })
        else safeSend('llm-stream-event', { runId: id, ev: { kind: 'done', truncated: r.truncated } })
      } catch (e) {
        safeSend('llm-stream-event', { runId: id, ev: { kind: 'error', text: String((e as Error)?.message || e) } })
      } finally {
        llmRunCtrls.delete(id)
      }
    })()
    return { ok: true }
  })
  ipcMain.on('llm-cancel', (_e, runId: string) => {
    const id = String(runId || '')
    const ctrl = llmRunCtrls.get(id)
    if (ctrl) { ctrl.abort(); llmRunCtrls.delete(id) }
  })

  ipcMain.on('open-external', (_e, url: string) => {
    const external = safeExternalUrl(url)
    if (external) void openExternalTarget(external)
  })
  ipcMain.handle('llm-test', (_e, cfg: LlmRequestConfig) => llmTest(cfg))
  ipcMain.handle('llm-list-models', (_e, cfg: LlmRequestConfig) => llmListModels(cfg))
  // 截图工坊：渲染层主动触发框选截图（复用 ms-screenclip 流程，事件仍走 screenshot-captured）
  // 钉屏截图：渲染层把合成好的图交过来，主进程负责贴到屏幕上
  // 批量美化：一次多选，主进程读成 dataUrl 交给渲染层统一套用当前观感
  // 本地离线 OCR（Windows 自带引擎，不出网、不新增依赖）
  ipcMain.handle('ocr-image-local', (_e, dataUrl: string) => recognizeTextLocal(typeof dataUrl === 'string' ? dataUrl : ''))
  ipcMain.handle('select-images-batch', async () => {
    try {
      const picked = await showOwnedOpenDialog({
        title: '批量美化：选择图片',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
      })
      if (picked.canceled || !picked.filePaths.length) return { ok: false, error: '没有选择图片' }
      const files = picked.filePaths.slice(0, 50)
      const images: Array<{ name: string; dataUrl: string }> = []
      for (const file of files) {
        const info = await stat(file).catch(() => null)
        // 单张超过 160MB 直接跳过（与图片 IPC 的上限一致），不要让一张巨图把内存吃满
        if (!info || info.size > 160_000_000) continue
        const ext = extname(file).toLowerCase()
        const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png'
        const bytes = await readFile(file)
        images.push({ name: basename(file, ext), dataUrl: `data:${mime};base64,${bytes.toString('base64')}` })
      }
      if (!images.length) return { ok: false, error: '所选图片都过大或无法读取' }
      return { ok: true, images }
    } catch (error) {
      return { ok: false, error: String(error instanceof Error ? error.message : error) }
    }
  })
  ipcMain.handle('pin-screenshot', (_e, input: { dataUrl?: string; name?: string; width?: number; height?: number }) => {
    const dataUrl = typeof input?.dataUrl === 'string' ? input.dataUrl : ''
    if (!validImageData(dataUrl)) return { ok: false, error: '图片数据无效或超过 160MB' }
    const id = `pin-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    openPinnedShot({
      id,
      dataUrl,
      name: safeName(String(input?.name || ''), 'screenshot'),
      width: Math.max(0, Math.round(Number(input?.width) || 0)),
      height: Math.max(0, Math.round(Number(input?.height) || 0))
    })
    return { ok: true, id }
  })
  ipcMain.on('close-pinned-shot', (_e, id: string) => {
    const w = pinnedShots.get(String(id || ''))
    if (w && !w.isDestroyed()) w.close()
    pinnedShots.delete(String(id || ''))
  })
  // 免对话框快速保存：直接写进「图片/Agentic-Island」，省掉每次挑目录
  ipcMain.handle('save-image-quick', async (_e, dataUrl: string, name: string, format: string) => {
    try {
      if (!validImageData(dataUrl)) return { ok: false, error: '图片数据无效或超过 160MB' }
      const ext = format === 'jpeg' || format === 'jpg' ? 'jpg' : format === 'webp' ? 'webp' : 'png'
      // 审计实例里落到隔离导出目录：否则跑一次批量/快存就往用户真实的"图片"文件夹里丢文件
      const dir = auditExportDir() || join(app.getPath('pictures'), 'Agentic-Island')
      await mkdir(dir, { recursive: true })
      const target = join(dir, `${safeName(name, 'screenshot')}.${ext}`)
      const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64')
      await writeFile(target, bytes)
      // 写盘成功不等于图片正确：读回真实像素尺寸，界面据此显示并发现"导出被缩小"的回归。
      const decoded = nativeImage.createFromBuffer(bytes)
      if (decoded.isEmpty()) {
        await rm(target, { force: true }).catch(() => {})
        return { ok: false, error: '图片数据无法解码（文件已删除，未留下损坏成品）' }
      }
      const size = decoded.getSize()
      return { ok: true, path: target, width: size.width, height: size.height }
    } catch (error) {
      return { ok: false, error: String(error instanceof Error ? error.message : error) }
    }
  })
  // 截图历史：与「图片/Agentic-Island」分开，避免用户清理导出目录时把回看记录一起删掉。
  // 只归档图片本身，不写数据库；列表按 mtime 倒序，缩略图由主进程缩放，渲染层不读全图。
  const screenshotHistoryDir = join(app.getPath('userData'), 'screenshot-history')
  const safeHistoryPath = (path: string): string => {
    // 只允许 screenshot-history 目录内的图片：resolve + relative 才能真正挡住 `..` 穿越，
    // 字符串前缀检查会把 `...\screenshot-history\..\config.json` 放过去。
    const base = resolve(screenshotHistoryDir)
    const target = resolve(String(path || ''))
    const rel = relative(base, target)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return ''
    if (!/\.(?:png|jpe?g|webp)$/i.test(target)) return ''
    return target
  }
  const pruneScreenshotHistory = async (keep = 120): Promise<void> => {
    try {
      const names = await readdirP(screenshotHistoryDir)
      const files = await Promise.all(names.filter((name) => /\.(?:png|jpe?g|webp)$/i.test(name)).map(async (name) => {
        const path = join(screenshotHistoryDir, name)
        const info = await stat(path).catch(() => null)
        return info ? { path, mtime: info.mtimeMs } : null
      }))
      const stale = files.filter((file): file is { path: string; mtime: number } => !!file).sort((a, b) => b.mtime - a.mtime).slice(keep)
      for (const file of stale) await rm(file.path, { force: true }).catch(() => {})
    } catch { /* 目录不存在或清理失败不影响截图 */ }
  }
  ipcMain.handle('archive-screenshot', async (_e, dataUrl: string, name: string) => {
    try {
      if (!validImageData(dataUrl)) return { ok: false, error: '图片数据无效或超过 160MB' }
      await mkdir(screenshotHistoryDir, { recursive: true })
      const ext = /^data:image\/jpe?g/i.test(dataUrl) ? 'jpg' : /^data:image\/webp/i.test(dataUrl) ? 'webp' : 'png'
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const target = join(screenshotHistoryDir, `${stamp}_${safeName(name, 'screenshot')}.${ext}`)
      await writeFile(target, Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'))
      await pruneScreenshotHistory()
      return { ok: true, path: target }
    } catch (error) {
      return { ok: false, error: String(error instanceof Error ? error.message : error) }
    }
  })
  ipcMain.handle('screenshot-history', async (_e, limit?: number) => {
    try {
      await mkdir(screenshotHistoryDir, { recursive: true })
      const names = (await readdirP(screenshotHistoryDir)).filter((name) => /\.(?:png|jpe?g|webp)$/i.test(name))
      const files = await Promise.all(names.map(async (name) => {
        const path = join(screenshotHistoryDir, name)
        const info = await stat(path).catch(() => null)
        return info ? { path, name, mtime: info.mtimeMs, bytes: info.size } : null
      }))
      const entries = []
      for (const file of files.filter((item): item is { path: string; name: string; mtime: number; bytes: number } => !!item).sort((a, b) => b.mtime - a.mtime).slice(0, Math.max(1, Math.min(200, Number(limit) || 40)))) {
        const image = nativeImage.createFromPath(file.path)
        if (image.isEmpty()) continue
        const size = image.getSize()
        const thumb = image.resize({ width: Math.min(320, Math.max(1, size.width)) }).toDataURL()
        entries.push({ path: file.path, name: file.name, thumb, width: size.width, height: size.height, bytes: file.bytes, mtime: file.mtime })
      }
      return { ok: true, entries, dir: screenshotHistoryDir }
    } catch (error) {
      return { ok: false, error: String(error instanceof Error ? error.message : error) }
    }
  })
  ipcMain.handle('read-screenshot-history', async (_e, path: string) => {
    try {
      const target = safeHistoryPath(String(path || ''))
      if (!target || !existsSync(target)) return { ok: false, error: '历史截图不存在或路径不合法' }
      const info = await stat(target)
      if (info.size > 160_000_000) return { ok: false, error: '历史截图超过 160MB' }
      const ext = extname(target).toLowerCase()
      const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png'
      return { ok: true, dataUrl: `data:${mime};base64,${(await readFile(target)).toString('base64')}`, name: basename(target) }
    } catch (error) {
      return { ok: false, error: String(error instanceof Error ? error.message : error) }
    }
  })
  ipcMain.handle('reveal-screenshot-history', async (_e, path: string) => {
    const target = safeHistoryPath(String(path || ''))
    if (!target || !existsSync(target)) return { ok: false, error: '历史截图不存在或路径不合法' }
    shell.showItemInFolder(target)
    return { ok: true }
  })
  ipcMain.on('snip-complete', (_e, region: ScreenshotSnipRegion) => {
    // 区域坐标来自叠层的 DIP 坐标系；缩放因子以主进程创建叠层时记录的显示器值为准。
    // 不能只信渲染层回传（配置事件曾可能丢失），否则 150% 屏会按 1x/DPR 估错，裁出来的像素偏少、放大后发糊。
    const scaleFactor = snipConfig?.scaleFactor ?? (Number(region?.scaleFactor) || undefined)
    void completeSnip({
      x: Number(region?.x) || 0,
      y: Number(region?.y) || 0,
      width: Math.max(0, Number(region?.width) || 0),
      height: Math.max(0, Number(region?.height) || 0),
      scaleFactor
    })
  })
  ipcMain.on('snip-cancel', () => { closeSnipOverlay() })
  ipcMain.on('snip-ready', () => {
    if (snipWin && !snipWin.isDestroyed() && snipConfig) snipWin.webContents.send('snip-config', snipConfig)
  })
  // 滚动截图：进度上报（渲染层 → 小窗）与用户动作（小窗 → 渲染层）
  ipcMain.on('scroll-hud-open', () => { openScrollHud() })
  ipcMain.on('scroll-hud-update', (_e, state: ScrollHudState) => {
    // 顺带兜底：渲染层异常退出时不留孤儿窗口
    if (state?.state === 'done' || state?.state === 'canceled') {
      updateScrollHud(state)
      setTimeout(() => closeScrollHud(), 900)
      return
    }
    updateScrollHud(state)
  })
  ipcMain.on('scroll-hud-action', (_e, action: 'finish' | 'cancel') => { safeSend('scroll-hud-action', action) })
  ipcMain.on('trigger-scroll-capture', (_e, target: ScreenshotTarget) => { void openScreenshot(target === 'ask' ? 'ask' : 'studio', 'scroll') })
  ipcMain.on('trigger-screenshot', (_e, target: ScreenshotTarget) => openScreenshot(target === 'studio' ? 'studio' : 'ask'))

  ipcMain.handle('recording-sources', async () => {
    try {
      const placeholder = auditPlaceholderSources()
      const displayList = screen.getAllDisplays().sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y)
      const displays = new Map(displayList.map((display) => [String(display.id), display]))
      const sources = await desktopCapturer.getSources({
        types: ['screen', 'window'],
        thumbnailSize: { width: 360, height: 203 },
        fetchWindowIcons: true
      })
      const ownSourceIds = BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed()).map((window) => window.getMediaSourceId())
      const ownWindowHandles = new Set(ownSourceIds.map(recordingWindowHandle).filter((handle): handle is string => Boolean(handle)))
      const items: RecordingSource[] = sources.filter((source) => {
        const handle = recordingWindowHandle(source.id)
        return !ownSourceIds.includes(source.id) && (!handle || !ownWindowHandles.has(handle))
      }).map((source, sourceOrder) => {
        const display = displays.get(source.display_id)
        const kind: RecordingSource['kind'] = source.id.startsWith('screen:') ? 'screen' : 'window'
        const thumbnailImage = placeholder ? placeholderSourceThumbnail(360, 203) : source.thumbnail
        const thumbnail = thumbnailImage.isEmpty() ? '' : thumbnailImage.toDataURL()
        const displayIndex = display ? displayList.findIndex((item) => item.id === display.id) : -1
        const physicalWidth = display ? Math.max(2, Math.round(display.bounds.width * display.scaleFactor)) : 0
        const physicalHeight = display ? Math.max(2, Math.round(display.bounds.height * display.scaleFactor)) : 0
        const nativeSize = display ? { width: physicalWidth - (physicalWidth % 2), height: physicalHeight - (physicalHeight % 2) } : undefined
        return {
          id: source.id,
          // 占位模式下窗口标题也算个人信息（文档标题、聊天对象名都在里面），一并换成中性名
          name: placeholder && kind === 'window' ? `示例窗口 ${sourceOrder + 1}` : source.name,
          kind,
          displayId: source.display_id || undefined,
          thumbnail,
          appIcon: source.appIcon && !source.appIcon.isEmpty() ? source.appIcon.toDataURL() : undefined,
          available: Boolean(thumbnail),
          unavailableReason: thumbnail ? undefined : (kind === 'window' ? '窗口可能已最小化、关闭或禁止捕获' : '显示器画面暂不可用'),
          displayLabel: kind === 'screen' && displayIndex >= 0 ? `${display?.id === screen.getPrimaryDisplay().id ? '主显示器' : `显示器 ${displayIndex + 1}`} · ${nativeSize?.width}×${nativeSize?.height}` : undefined,
          aspectRatio: thumbnailImage.isEmpty() ? undefined : thumbnailImage.getAspectRatio(),
          bounds: kind === 'screen' && display ? { ...display.bounds } : undefined,
          scaleFactor: kind === 'screen' ? display?.scaleFactor : undefined,
          displayIndex: kind === 'screen' && displayIndex >= 0 ? displayIndex : undefined,
          isPrimary: kind === 'screen' ? display?.id === screen.getPrimaryDisplay().id : undefined,
          rotation: kind === 'screen' ? display?.rotation : undefined,
          workArea: kind === 'screen' && display ? { ...display.workArea } : undefined,
          nativeSize: kind === 'screen' ? nativeSize : undefined,
          sourceOrder
        }
      }).sort((a, b) => a.kind === b.kind ? Number(b.available) - Number(a.available) || a.name.localeCompare(b.name, 'zh-CN') : a.kind === 'screen' ? -1 : 1)
      return { ok: true, sources: items }
    } catch (e) {
      return { ok: false, error: String(e instanceof Error ? e.message : e) }
    }
  })
  ipcMain.handle('recording-cursor', () => {
    const point = screen.getCursorScreenPoint()
    const display = screen.getDisplayNearestPoint(point)
    return {
      x: point.x,
      y: point.y,
      displayId: String(display.id),
      bounds: { ...display.bounds },
      scaleFactor: display.scaleFactor,
      // 顺带取走累积的点击与按键：渲染层本来就在 80ms 轮询光标，不额外加 IPC
      clicks: drainMouseClicks(),
      keys: drainKeyStrokes()
    }
  })
  // 点击采集只跟随录制生命周期：开始录制时装钩子，停止时卸载（平时完全不监听）
  ipcMain.handle('recording-click-log', async (_e, active: boolean) => {
    if (active) return { ok: await startMouseClickLog() }
    stopMouseClickLog()
    return { ok: true }
  })
  ipcMain.on('recording-protection', (_e, active: boolean) => {
    for (const window of BrowserWindow.getAllWindows()) window.setContentProtection(Boolean(active))
  })
  ipcMain.handle('recording-anime-model', async (_event, requested: RecordingAnimeModel = 'handdrawn') => {
    try {
      const model = requested === 'portrait' || requested === 'comic' ? requested : 'handdrawn'
      const files: Record<RecordingAnimeModel, string> = {
        handdrawn: 'recording-anime-handdrawn.onnx',
        portrait: 'recording-anime-face-v2.onnx',
        comic: 'recording-anime-comic.onnx'
      }
      const names: Record<RecordingAnimeModel, string> = {
        handdrawn: '日系手绘动画',
        portrait: '柔和动画人像',
        comic: '漫画人物'
      }
      const path = app.isPackaged
        ? join(process.resourcesPath, 'models', files[model])
        : join(app.getAppPath(), 'resources', 'models', files[model])
      const data = await readFile(path)
      return {
        ok: true,
        name: names[model],
        data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
      }
    } catch (error) {
      return { ok: false, error: String(error instanceof Error ? error.message : error) }
    }
  })
  ipcMain.handle('recording-preview', async (_event, input: ArrayBuffer | Uint8Array) => {
    let previewDir = ''
    try {
      const data = input instanceof ArrayBuffer
        ? Buffer.from(input)
        : ArrayBuffer.isView(input)
          ? Buffer.from(input.buffer, input.byteOffset, input.byteLength)
          : null
      if (!data || data.length < 1024) return { ok: false, error: '录制数据为空' }
      if (data.length > 1_600_000_000) return { ok: false, error: '单次预览不能超过 1.6GB' }
      const id = `preview-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      previewDir = await mkdtemp(join(tmpdir(), 'agentic-island-recording-preview-'))
      const filePath = join(previewDir, 'capture.webm')
      await writeFile(filePath, data)
      recordingPreviewDirs.set(id, previewDir)
      return { ok: true, id, url: pathToFileURL(filePath).href }
    } catch (e) {
      if (previewDir) await rm(previewDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }).catch(() => {})
      return { ok: false, error: String(e instanceof Error ? e.message : e) }
    }
  })
  ipcMain.on('recording-preview-release', (_event, id: string) => {
    const previewDir = recordingPreviewDirs.get(String(id || ''))
    if (!previewDir) return
    recordingPreviewDirs.delete(String(id || ''))
    void rm(previewDir, { recursive: true, force: true, maxRetries: 12, retryDelay: 150 }).catch(() => {})
  })
  ipcMain.on('recording-export-cancel', (_e, jobId: string) => {
    recordingExportJobs.get(String(jobId || ''))?.kill()
  })
  /** 只读文件头若干字节用于容器嗅探：整文件可达数百 MB，绝不能全读进内存。 */
async function readFileHead(path: string, bytes = 64): Promise<Buffer> {
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(bytes)
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

/** 编码器选取器按 ffmpeg 路径缓存（同一次运行内只试编码一次）。 */
const encoderPickers = new Map<string, ReturnType<typeof createEncoderPicker>>()
const encoderPickerFor = (ffmpegPath: string): ReturnType<typeof createEncoderPicker> => {
  const existing = encoderPickers.get(ffmpegPath)
  if (existing) return existing
  const created = createEncoderPicker(ffmpegPath)
  encoderPickers.set(ffmpegPath, created)
  return created
}

/**
 * 导出后读一遍成品并与请求对照。自检失败**不影响导出结果**——文件已经写好了，
 * 让人看到"导出成功但帧率对不上"比让人以为失败要好；探测本身出错则只报"未自检"。
 */
const verifyRecordingOutput = async (ffmpegPath: string, outputPath: string, request: RecordingExportRequest) => {
    try {
      const probe = await probeRecordingOutput(ffmpegPath, outputPath)
      const check = recordingExportVerdict(request, probe)
      if (!check.ok) console.warn('[recording-export] 成品自检未通过', check.warnings.join('；'), outputPath)
      return check
    } catch (error) {
      return { ok: true, summary: '未自检', warnings: [`自检未能执行：${String(error instanceof Error ? error.message : error)}`] }
    }
  }
  const exportRecordingPath = async (event: IpcMainInvokeEvent, inputPath: string, rawRequest: RecordingExportRequest) => {
    const jobId = String(rawRequest?.jobId || `recording-${Date.now()}`)
    const sendProgress = (phase: RecordingExportProgress['phase'], progress: number, message?: string): void => {
      event.sender.send('recording-export-progress', { jobId, phase, progress, message } satisfies RecordingExportProgress)
    }
    let outputPath = ''
    let exportTempDir = ''
    try {
      const format = rawRequest.format === 'mp4' || rawRequest.format === 'gif' || rawRequest.format === 'mp3' ? rawRequest.format : 'webm'
      const request: RecordingExportRequest = {
        ...rawRequest,
        jobId,
        format,
        quality: rawRequest.quality || 'balanced',
        durationMs: Math.max(1, Number(rawRequest.durationMs) || 1),
        trimStartMs: Math.max(0, Number(rawRequest.trimStartMs) || 0),
        trimEndMs: Math.max(1, Number(rawRequest.trimEndMs) || Number(rawRequest.durationMs) || 1),
        width: Math.max(1, Number(rawRequest.width) || 1920),
        height: Math.max(1, Number(rawRequest.height) || 1080),
        fps: Math.max(1, Number(rawRequest.fps) || 30),
        outputWidth: Math.max(2, Math.min(7680, Number(rawRequest.outputWidth) || Number(rawRequest.width) || 1920)),
        outputHeight: Math.max(2, Math.min(4320, Number(rawRequest.outputHeight) || Number(rawRequest.height) || 1080)),
        outputFps: Math.max(1, Math.min(120, Number(rawRequest.outputFps) || Number(rawRequest.fps) || 30)),
        subtitleFilePath: undefined
      }
      if (Array.isArray(request.edit?.segments) && request.edit!.segments!.length > 0 && request.edit!.segments!.every((segment) => segment.enabled === false)) {
        return { ok: false, error: '所有片段都被设为不导出，没有可生成的成片' }
      }
      // 导出期光晕：把渲染层给的光斑 PNG 落到临时文件，再把路径交给纯函数式的参数拼装
      if (request.glow?.pngDataUrl) {
        const comma = request.glow.pngDataUrl.indexOf(',')
        if (comma > 0) {
          if (!exportTempDir) exportTempDir = await mkdtemp(join(tmpdir(), 'agentic-island-glow-'))
          const glowFile = join(exportTempDir, 'cursor-glow.png')
          await writeFile(glowFile, Buffer.from(request.glow.pngDataUrl.slice(comma + 1), 'base64'))
          request.glow = { ...request.glow, filePath: glowFile, pngDataUrl: undefined }
        } else {
          request.glow = null
        }
      }
      if (format === 'mp3' && (!request.hasAudio || request.edit?.muteAudio)) {
        return { ok: false, error: request.edit?.muteAudio ? '音频轨已静音，无法导出 MP3（先取消静音或改导视频）' : '该录制没有音轨，无法导出 MP3' }
      }
      const label = format === 'gif' ? 'GIF 动图' : format === 'mp4' ? 'MP4 视频' : format === 'mp3' ? 'MP3 音频' : 'WebM 视频'
      const save = await showOwnedSaveDialog({
        title: '导出录屏',
        defaultPath: `${safeName(request.name, 'recording')}.${format}`,
        filters: [{ name: label, extensions: [format] }]
      })
      if (save.canceled || !save.filePath) return { ok: false, canceled: true }
      outputPath = save.filePath
      sendProgress('preparing', 0.02, '正在准备录制数据')

      if ((format === 'mp4' || format === 'webm') && request.subtitle?.mode === 'embedded' && request.subtitle.segments.length) {
        const timecode = (value: number): string => {
          const total = Math.max(0, Math.round(value))
          const hours = Math.floor(total / 3_600_000)
          const minutes = Math.floor(total % 3_600_000 / 60_000)
          const seconds = Math.floor(total % 60_000 / 1000)
          const millis = total % 1000
          return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`
        }
        const segments = recordingExportSubtitleSegments(request).slice(0, 20_000)
        if (segments.length) {
          if (!exportTempDir) exportTempDir = await mkdtemp(join(tmpdir(), 'agentic-island-export-'))
          const subtitlePath = join(exportTempDir, 'subtitle.srt')
          const body = segments.map((item, index) => `${index + 1}\n${timecode(item.startMs)} --> ${timecode(item.endMs)}\n${item.text.replace(/\r?\n/g, ' ')}\n`).join('\n')
          await writeFile(subtitlePath, body, 'utf8')
          request.subtitleFilePath = subtitlePath
        }
      }

      // 无剪辑时按真实容器选最快路径（嗅探文件头，比扩展名/mimeType 可信）
      const sourceContainer = sniffRecordingContainer(await readFileHead(inputPath))
      const strategy = recordingExportStrategy(request, sourceContainer)
      if (strategy === 'copy') {
        await copyFile(inputPath, outputPath)
        // 直接拷贝也要读回元数据：源文件截断/损坏时不能把“复制成功”当成品合格
        const copyExecutable = app.isPackaged ? String(ffmpegStatic || '').replace('app.asar', 'app.asar.unpacked') : String(ffmpegStatic || '')
        if (copyExecutable) {
          try {
            const copyCheck = await verifyRecordingOutput(copyExecutable, outputPath, request)
            sendProgress('done', 1, copyCheck.ok ? `原始录制已保存 · ${copyCheck.summary}` : `原始录制已保存（${copyCheck.warnings[0]}）`)
            return { ok: true, path: outputPath, check: copyCheck }
          } catch { /* 探测失败不影响原始文件交付 */ }
        }
        sendProgress('done', 1, '原始录制已保存')
        return { ok: true, path: outputPath }
      }
      if (strategy === 'remux' && !request.glow?.filePath) {
        const executable = app.isPackaged ? String(ffmpegStatic || '').replace('app.asar', 'app.asar.unpacked') : String(ffmpegStatic || '')
        if (!executable) return { ok: false, error: '内置 FFmpeg 不可用，请改用原始 WebM 导出' }
        sendProgress('encoding', 0.1, '无剪辑 · 直接封装（画质无损）')
        const remux = startRecordingFfmpegWithArgs(executable, buildRecordingRemuxArgs(inputPath, outputPath, request), (value) => {
          sendProgress('encoding', 0.1 + value * 0.88)
        }, request.durationMs)
        recordingExportJobs.set(jobId, remux.child)
        await remux.done
        const remuxCheck = await verifyRecordingOutput(executable, outputPath, request)
        sendProgress('done', 1, remuxCheck.ok ? `无剪辑 · 已直接封装 · ${remuxCheck.summary}` : `无剪辑 · 已直接封装（${remuxCheck.warnings[0]}）`)
        return { ok: true, path: outputPath, check: remuxCheck }
      }

      const configured = String(ffmpegStatic || '')
      const executable = app.isPackaged ? configured.replace('app.asar', 'app.asar.unpacked') : configured
      if (!executable) return { ok: false, error: '内置 FFmpeg 不可用，请改用原始 WebM 导出' }
      // 需要重编码时才做编码器选择：探测 + 用真实素材试编码计时，只有**明确更快**才用硬件编码。
      // 结果按进程缓存，一次会话只付一次试编码成本；失败一律回落 libx264。
      const encoder: VideoEncoder = format === 'mp4'
        ? await encoderPickerFor(executable)(inputPath, crfFor(request.quality))
        : 'libx264'
      sendProgress('encoding', 0.05, format === 'gif' ? '正在生成 GIF 调色板' : format === 'mp3' ? '正在编码音频' : '正在压缩视频')
      const running = startRecordingFfmpeg(executable, inputPath, outputPath, request, (value) => {
        sendProgress('encoding', 0.05 + value * 0.94)
      }, encoder)
      recordingExportJobs.set(jobId, running.child)
      await running.done
      const check = await verifyRecordingOutput(executable, outputPath, request)
      sendProgress('done', 1, check.ok ? `导出完成 · ${check.summary}` : `导出完成，但自检有疑问（${check.warnings[0]}）`)
      return { ok: true, path: outputPath, check }
    } catch (e) {
      const canceled = String(e instanceof Error ? e.message : e).includes('取消')
      if (outputPath && canceled) await rm(outputPath, { force: true }).catch(() => {})
      sendProgress(canceled ? 'canceled' : 'error', 0, canceled ? '已取消导出' : String(e instanceof Error ? e.message : e))
      return { ok: false, canceled, error: canceled ? undefined : String(e instanceof Error ? e.message : e) }
    } finally {
      recordingExportJobs.delete(jobId)
      if (exportTempDir) await rm(exportTempDir, { recursive: true, force: true }).catch(() => {})
    }
  }
  ipcMain.handle('recording-session-create', async (_event, input: RecordingSessionCreateInput) => {
    try { return { ok: true, session: await recordingSessions.create(input) } }
    catch (error) { return { ok: false, error: String(error instanceof Error ? error.message : error) } }
  })
  ipcMain.handle('recording-session-append', async (_event, id: string, index: number, input: ArrayBuffer | Uint8Array) => {
    try { return { ok: true, session: await recordingSessions.append(String(id || ''), Number(index), input) } }
    catch (error) { return { ok: false, error: String(error instanceof Error ? error.message : error) } }
  })
  ipcMain.handle('recording-session-finalize', async (_event, id: string, durationMs: number) => {
    try {
      const result = await recordingSessions.finalize(String(id || ''), durationMs)
      return { ok: true, session: result.manifest, url: pathToFileURL(result.filePath).href }
    } catch (error) { return { ok: false, error: String(error instanceof Error ? error.message : error) } }
  })
  ipcMain.handle('recording-session-list', async () => {
    try {
      await recordingSessions.whenReady() // 磁盘扫描后台化：就绪前回答，渲染层会把"扫描中"的空表缓存成"没有素材"
      return { ok: true, sessions: recordingSessions.list() }
    }
    catch (error) { return { ok: false, error: String(error instanceof Error ? error.message : error) } }
  })
  ipcMain.handle('recording-session-recover', async (_event, id: string) => {
    try {
      const result = await recordingSessions.recover(String(id || ''))
      return { ok: true, session: result.manifest, url: pathToFileURL(result.filePath).href }
    } catch (error) { return { ok: false, error: String(error instanceof Error ? error.message : error) } }
  })
  ipcMain.handle('recording-session-discard', async (_event, id: string) => {
    try {
      const sessionId = String(id || '')
      await recordingSessions.discard(sessionId)
      await recordingProjects.deleteBySession(sessionId)
      return { ok: true }
    }
    catch (error) { return { ok: false, error: String(error instanceof Error ? error.message : error) } }
  })
  ipcMain.handle('recording-export-session', async (event, id: string, request: RecordingExportRequest) => {
    await recordingSessions.whenReady()
    const session = recordingSessions.getFile(String(id || ''))
    if (!session) return { ok: false, error: '录制会话不存在或已清理' }
    return exportRecordingPath(event, session.filePath, request)
  })
  // 局域网临时分享：只允许媒体成品，随机 token、1 小时自动关闭；不是公网上传。
  ipcMain.handle('share-file', async (_e, filePath: string) => {
    try {
      const target = String(filePath || '')
      if (!/\.(?:mp4|webm|gif|mp3|png|jpe?g|webp)$/i.test(target)) return { ok: false, error: '只支持分享媒体文件' }
      const info = await stat(target).catch(() => null)
      if (!info?.isFile()) return { ok: false, error: '文件不存在或不是普通文件' }
      if (info.size > 2_000_000_000) return { ok: false, error: '超过 2GB 的文件不适合临时分享' }
      const handle = await startLanShare(target, { ttlMs: 60 * 60 * 1000 })
      lanShares.add(handle)
      const timer = setTimeout(() => { lanShares.delete(handle) }, 61 * 60 * 1000)
      timer.unref?.()
      return { ok: true, url: handle.url, expiresAt: handle.expiresAt }
    } catch (error) {
      return { ok: false, error: String(error instanceof Error ? error.message : error) }
    }
  })
  // 虚拟摄像头：本机 MJPEG 推流 + OBS WebSocket 启动 OBS Virtual Camera。
  ipcMain.handle('mjpeg-start', async () => {
    try {
      if (mjpegServer) return { ok: true, url: mjpegServer.url, token: mjpegServer.token, port: mjpegServer.port }
      mjpegServer = await startMjpegServer()
      return { ok: true, url: mjpegServer.url, token: mjpegServer.token, port: mjpegServer.port }
    } catch (error) {
      return { ok: false, error: String(error instanceof Error ? error.message : error) }
    }
  })
  ipcMain.on('mjpeg-frame', (_e, dataUrl: string) => { mjpegServer?.push(String(dataUrl || '')) })
  ipcMain.handle('mjpeg-stop', async () => {
    const server = mjpegServer
    mjpegServer = null
    if (server) await server.close().catch(() => {})
    return { ok: true }
  })
  ipcMain.handle('virtual-camera-start', async (_e, options: { streamUrl: string; width: number; height: number; obsUrl?: string; password?: string }) => {
    return startObsVirtualCamera({
      streamUrl: String(options?.streamUrl || ''),
      width: Number(options?.width) || 1920,
      height: Number(options?.height) || 1080,
      obsUrl: String(options?.obsUrl || ''),
      password: String(options?.password || '')
    })
  })
  ipcMain.handle('virtual-camera-stop', async (_e, options: { obsUrl?: string; password?: string }) => {
    return stopObsVirtualCamera({ obsUrl: String(options?.obsUrl || ''), password: String(options?.password || '') })
  })
  ipcMain.handle('recording-transcribe-session', async (_event, id: string, cfg: LlmRequestConfig, model: string, language: 'auto' | 'zh' | 'en') => {
    await recordingSessions.whenReady()
    const session = recordingSessions.getFile(String(id || ''))
    if (!session) return { ok: false, error: '录制会话不存在或已清理' }
    if (!session.manifest.hasAudio) return { ok: false, error: '该录制没有音轨' }
    const configured = String(ffmpegStatic || '')
    const executable = app.isPackaged ? configured.replace('app.asar', 'app.asar.unpacked') : configured
    if (!executable) return { ok: false, error: '内置 FFmpeg 不可用' }
    return transcribeRecordingFile(executable, session.filePath, cfg, model, language)
  })
  ipcMain.handle('recording-project-save', async (_event, input: RecordingProjectSaveInput) => {
    try {
      await recordingSessions.whenReady()
      if (!recordingSessions.getFile(String(input?.sessionId || ''))) return { ok: false, error: '工程关联的录屏素材不存在或已清理' }
      return { ok: true, project: await recordingProjects.save(input) }
    } catch (error) { return { ok: false, error: String(error instanceof Error ? error.message : error) } }
  })
  ipcMain.handle('recording-project-list', async () => {
    try {
      await recordingProjects.whenReady()
      return { ok: true, projects: recordingProjects.list() }
    }
    catch (error) { return { ok: false, error: String(error instanceof Error ? error.message : error) } }
  })
  ipcMain.handle('recording-project-load', async (_event, id: string) => {
    try {
      await recordingProjects.whenReady()
      const project = recordingProjects.load(String(id || ''))
      if (!project) return { ok: false, error: '录屏工程不存在' }
      if (!recordingSessions.getFile(project.sessionId)) return { ok: false, error: '工程素材已被清理，无法继续编辑' }
      return { ok: true, project }
    } catch (error) { return { ok: false, error: String(error instanceof Error ? error.message : error) } }
  })
  ipcMain.handle('recording-project-duplicate', async (_event, id: string) => {
    try { return { ok: true, project: await recordingProjects.duplicate(String(id || '')) } }
    catch (error) { return { ok: false, error: String(error instanceof Error ? error.message : error) } }
  })
  ipcMain.handle('recording-project-delete', async (_event, id: string) => {
    try { await recordingProjects.delete(String(id || '')); return { ok: true } }
    catch (error) { return { ok: false, error: String(error instanceof Error ? error.message : error) } }
  })
  ipcMain.handle('recording-export', async (event, input: ArrayBuffer | Uint8Array, rawRequest: RecordingExportRequest) => {
    let tempDir = ''
    try {
      const data = input instanceof ArrayBuffer
        ? Buffer.from(input)
        : ArrayBuffer.isView(input)
          ? Buffer.from(input.buffer, input.byteOffset, input.byteLength)
          : null
      if (!data?.length) return { ok: false, error: '录制数据为空' }
      if (data.length > 1_600_000_000) return { ok: false, error: '内存录制导出不能超过 1.6GB，请使用分块录制' }
      tempDir = await mkdtemp(join(tmpdir(), 'agentic-island-recording-'))
      // 临时文件名不代表容器：导出侧按文件头嗅探真实容器，这里的名字只是占位
      const inputPath = join(tempDir, 'capture.bin')
      await writeFile(inputPath, data)
      return await exportRecordingPath(event, inputPath, rawRequest)
    } finally {
      if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {})
    }
  })
  const imageDataLimit = 160_000_000
  const validImageData = (value: string): boolean => /^data:image\/(?:png|jpe?g|webp);base64,/i.test(value) && value.length <= imageDataLimit
  // 图片写剪贴板。返回结果，避免渲染层在失败时仍提示成功。
  ipcMain.handle('copy-image', async (_e, dataUrl: string) => {
    const url = String(dataUrl || '')
    if (!validImageData(url)) return { ok: false, error: '图片数据无效或超过 160MB' }
    try {
      const written = await writeClipboardImageDataUrl(url)
      if (!written) return { ok: false, error: '剪贴板写入失败或读回校验未通过' }
      return { ok: true }
    } catch (e) { return { ok: false, error: String(e instanceof Error ? e.message : e) } }
  })
  // 图片存盘，格式由 data URL 决定。
  ipcMain.handle('save-image', async (_e, dataUrl: string, name: string) => {
    try {
      const url = String(dataUrl || '')
      if (!validImageData(url)) return { ok: false, error: '图片数据无效或超过 160MB' }
      const mime = /^data:image\/(png|jpe?g|webp);/i.exec(url)?.[1]?.toLowerCase() || 'png'
      const ext = mime === 'jpeg' || mime === 'jpg' ? 'jpg' : mime
      const label = ext === 'png' ? 'PNG 图片' : ext === 'jpg' ? 'JPEG 图片' : 'WebP 图片'
      const r = await showOwnedSaveDialog({ title: '保存截图', defaultPath: `${safeName(name, 'screenshot')}.${ext}`, filters: [{ name: label, extensions: [ext] }] })
      if (r.canceled || !r.filePath) return { ok: false, canceled: true }
      const b64 = url.replace(/^data:image\/[\w+.-]+;base64,/, '')
      await writeFile(r.filePath, Buffer.from(b64, 'base64'))
      return { ok: true, path: r.filePath }
    } catch (e) { return { ok: false, error: String(e instanceof Error ? e.message : e) } }
  })
  ipcMain.handle('open-image-file', async () => {
    try {
      const r = await showOwnedOpenDialog({ title: '打开图片', properties: ['openFile'], filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] })
      if (r.canceled || !r.filePaths[0]) return { ok: false }
      const path = r.filePaths[0]
      const ext = path.toLowerCase().split('.').pop() || 'png'
      const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png'
      const raw = await readFile(path)
      if (raw.length > imageDataLimit * 0.75) return { ok: false, error: '图片文件超过 120MB' }
      return { ok: true, dataUrl: `data:${mime};base64,${raw.toString('base64')}`, name: basename(path).replace(/\.[^.]+$/, '') }
    } catch (e) { return { ok: false, error: String(e instanceof Error ? e.message : e) } }
  })
  ipcMain.handle('read-clipboard-image', async () => {
    try {
      const dataUrl = await readClipboardImageDataUrl()
      if (!dataUrl) return { ok: false, error: '剪贴板中没有图片' }
      return { ok: true, dataUrl }
    } catch (e) { return { ok: false, error: String(e instanceof Error ? e.message : e) } }
  })
  // ===== 快捷指令（M1）：PowerShell 执行 / 万能打开 / 剪贴板读写 =====
  ipcMain.handle('shortcut-shell', (_e, cmd: string, cwd?: string) => {
    const command = String(cmd || '')
    const workdir = cwd === undefined ? undefined : String(cwd)
    if (!command.trim()) return Promise.resolve({ ok: false, error: '命令为空' })
    if (command.length > 12000 || hasNul(command)) return Promise.resolve({ ok: false, error: '命令无效或过长' })
    if (workdir && (workdir.length > 1000 || hasNul(workdir))) return Promise.resolve({ ok: false, error: '工作目录无效' })
    return new Promise((resolve) => {
      let done = false
      const settle = (r: { ok: boolean; output?: string; error?: string }): void => { if (!done) { done = true; resolve(r) } }
      try {
        const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '-'], { cwd: workdir || app.getPath('home'), windowsHide: true })
        let out = ''
        let err = ''
        const timer = setTimeout(() => { try { spawn('taskkill', ['/pid', String(p.pid), '/t', '/f'], { windowsHide: true }) } catch { /* */ } settle({ ok: false, output: out.trim(), error: '执行超时（60s），已终止' }) }, 60_000)
        p.stdout.on('data', (d) => { out += String(d) })
        p.stderr.on('data', (d) => { err += String(d) })
        p.on('close', (code) => { clearTimeout(timer); settle({ ok: code === 0, output: out.trim().slice(0, 8000), error: err.trim().slice(0, 2000) || undefined }) })
        p.on('error', (e) => { clearTimeout(timer); settle({ ok: false, error: String(e instanceof Error ? e.message : e) }) })
        // 中文输出必须显式 UTF-8，否则 GBK 乱码（工程约束 #6）
        p.stdin.write('[Console]::OutputEncoding=[System.Text.Encoding]::UTF8\n' + command + '\n', 'utf8')
        p.stdin.end()
      } catch (e) { settle({ ok: false, error: String(e) }) }
    })
  })
  ipcMain.handle('shortcut-open', async (_e, target: string) => {
    const t = String(target).trim().replace(/%home%/gi, app.getPath('home'))
    if (t.length > 4096 || hasNul(t)) return { ok: false, error: '目标无效或过长' }
    if (!t) return { ok: false, error: '目标为空' }
    const external = safeExternalUrl(t)
    if (external) { void openExternalTarget(external); return { ok: true } }
    const r = await openPathTarget(t)
    return r ? { ok: false, error: r } : { ok: true }
  })
  ipcMain.handle('clip-read-text', () => clipboard.readText())
  // 内置子集字体：打包版是 file:// 页面，渲染层 fetch(woff2) 会被拦；导出内嵌字体必须走主进程读
  ipcMain.handle('read-font-file', async (_e, name: string) => {
    const allowed = new Set(['NotoSerifSC-subset.woff2', 'NotoSansSC-subset.woff2'])
    if (!allowed.has(String(name))) return { ok: false, error: '未知字体' }
    try {
      const file = join(__dirname, '../renderer/fonts', String(name))
      const buf = await readFile(file)
      return { ok: true, dataUrl: `data:font/woff2;base64,${buf.toString('base64')}` }
    } catch (error) {
      return { ok: false, error: String(error instanceof Error ? error.message : error) }
    }
  })
  ipcMain.on('clip-write-text', (_e, t: string) => { void clipboard.writeText(String(t)).catch(() => {}) })
  // 富文本剪贴板（公众号 HTML）：渲染层 clipboard.write 在窗口失焦时会被拒，主进程写入永远可用
  ipcMain.handle('clip-write-rich', async (_e, p: { html?: string; text?: string }) => {
    try {
      // Electron 44 的 clipboard 是 W3C 风格：ClipboardItem + 异步 write
      const item = new ElectronClipboardItem({
        'text/plain': String(p?.text || ''),
        'text/html': String(p?.html || '')
      })
      try { await clipboard.write([item]) } catch { return { ok: false, types: [] } }
      // 写入后读回 MIME 列表：只有真的带上 text/html 才算富文本成功（否则公众号粘贴会变纯文本）。
      // 读回失败不等于写入失败——区分开，避免误报。
      try {
        const back = await clipboard.read()
        const types = back.flatMap((x) => x.types || [])
        return { ok: types.includes('text/html'), types }
      } catch { return { ok: true, types: [] } }
    } catch { return { ok: false, types: [] } }
  })

  // 本地 Agent CLI（Claude Code / Codex 无头模式，JSONL 流式）：问答的另一种引擎，继承本机全部配置
  ipcMain.handle('agent-cli-check', (_e, engine: AgentEngine) => agentCliCheck(engine))
  let agentRunSeq = 0
  ipcMain.handle('agent-cli-stream', async (_e, engine: AgentEngine, prompt: string, cwd?: string, cont?: boolean, permission?: AgentPermissionMode, images?: { name?: string; dataUrl: string }[], model?: string) => {
    // IPC 透传值不受类型保护：permission 先过白名单，非法值按默认审批
    const perm: AgentPermissionMode = permission === 'edits' || permission === 'bypass' ? permission : 'default'
    const runId = 'ar' + ++agentRunSeq
    const safeImages = Array.isArray(images) ? images.filter((img) => img && typeof img.dataUrl === 'string' && /^data:image\//i.test(img.dataUrl)).slice(0, 4) : []
    // model 会被拼进 cmd 命令行：只放行常见型号字符，空串=CLI 默认
    const safeModel = typeof model === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/.test(model.trim()) ? model.trim() : ''
    const r = await agentCliStream(engine, String(prompt), cwd, !!cont, (ev) => safeSend('agent-cli-event', { runId, ev }), perm, runId, safeImages, safeModel)
    return r.ok ? { ok: true, runId } : { ok: false, error: r.error }
  })
  ipcMain.on('agent-cli-cancel', (_e, engine: AgentEngine, runId?: string) => agentCliCancel(engine, typeof runId === 'string' ? runId : undefined))
  ipcMain.handle('agent-slash-list', async (_e, engine: AgentEngine, cwd?: string) => {
    if (engine !== 'claude' && engine !== 'codex') return { ok: false, error: '未知引擎' }
    try { return { ok: true, items: await listAgentSlash(engine, String(cwd || '')) } } catch (e) { return { ok: false, error: String((e as Error)?.message || e) } }
  })
  ipcMain.handle('agent-slash-expand', async (_e, engine: AgentEngine, name: string, args: string, cwd?: string) => {
    if (engine !== 'claude' && engine !== 'codex') return { ok: false, error: '未知引擎' }
    try { return await expandAgentSlash(engine, String(name || ''), String(args || ''), String(cwd || '')) } catch (e) { return { ok: false, error: String((e as Error)?.message || e) } }
  })
  // 岛展开时审批就在眼前：飞书只在收起（人可能不在电脑前）时推送
  ipcMain.on('island-revealed', (_e, visible: boolean) => { feishuGatewayRef?.setIslandVisible(visible === true) })
  ipcMain.handle('llm-embed', (_e, cfg: LlmRequestConfig, texts: string[]) => llmEmbed(cfg, texts))

  // ===== 知识库（本地 RAG）===== 所有异步入口 try/catch，避免主进程抛出让渲染层 invoke 挂起（面板一直转圈=“失败”）
  const kbGuard = async <T,>(fn: () => Promise<T>): Promise<T | { ok: false; error: string }> => {
    try { return await fn() } catch (e) { console.error('[kb]', e); return { ok: false, error: String(e instanceof Error ? e.message : e) } }
  }
  ipcMain.handle('kb-list', async () => { try { return await kb.listSources() } catch { return [] } })
  ipcMain.handle('kb-add-folder', (_e, cfg: LlmRequestConfig) => kbGuard(async () => {
    const r = await showOwnedOpenDialog({ title: '选择要接入知识库的文件夹', properties: ['openDirectory'] })
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true }
    return kb.addFolder(cfg, r.filePaths[0], Date.now())
  }))
  ipcMain.handle('kb-add-files', (_e, cfg: LlmRequestConfig) => kbGuard(async () => {
    const r = await showOwnedOpenDialog({
      title: '选择要接入知识库的文件', properties: ['openFile', 'multiSelections'],
      filters: [{ name: '文档/文本/代码', extensions: ['md', 'markdown', 'mdx', 'txt', 'pdf', 'docx', 'json', 'csv', 'py', 'ts', 'js', 'tsx', 'jsx', 'go', 'rs', 'java', 'c', 'cpp', 'h', 'html', 'css', 'sql', 'yaml', 'yml'] }]
    })
    if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true }
    return kb.addFiles(cfg, r.filePaths, Date.now())
  }))
  ipcMain.handle('kb-add-url', (_e, cfg: LlmRequestConfig, url: string) => kbGuard(async () => {
    const page = await fetchPageText(String(url), 60000)
    if (!page.ok || !page.text) return { ok: false, error: page.error || '抓取失败' }
    return kb.addUrl(cfg, String(url), page.title || String(url), page.text, Date.now())
  }))
  ipcMain.handle('kb-add-text', (_e, cfg: LlmRequestConfig, title: string, text: string, sourceKey: string) => kbGuard(() =>
    kb.addText(cfg, String(title), String(text), String(sourceKey), Date.now())
  ))
  ipcMain.handle('kb-remove', (_e, id: string) => kbGuard(() => kb.removeSource(String(id))))
  ipcMain.handle('kb-reindex', (_e, cfg: LlmRequestConfig) => kbGuard(() => kb.reindex(cfg)))
  ipcMain.handle('kb-search', (_e, cfg: LlmRequestConfig, query: string, k?: number) => kbGuard(() => kb.search(cfg, String(query), k || 8)))
  ipcMain.handle('kb-sample-chunks', (_e, max?: number, sourceId?: string) => kbGuard(() => kb.sampleChunks(max || 20, sourceId)))
  ipcMain.handle('kb-get-wiki', async () => { try { return await kb.getWiki() } catch { return {} } })
  ipcMain.handle('kb-save-wiki', (_e, key: string, md: string) => kbGuard(() => kb.saveWiki(String(key), String(md), Date.now())))
  ipcMain.handle('load-state', () => withoutSourceKeys(loadState()))
  // ===== Super-Agent（后台自主循环）=====
  const superProvider = (id: string): SuperProvider | null => superStore.find(String(id || '')) || null
  ipcMain.handle('super-snapshot', async () => {
    // 手动拉取即触发一次刷新（后台仍由 provider 自己的轮询/目录监听驱动）
    void superStore.refreshAll()
    return decorateSuperSnapshot(superStore.snapshot())
  })
  ipcMain.handle('super-answer', (e, provider: string, cardId: number, choice?: number, text?: string): Promise<SuperActionResult> => {
    if (!ipcOwnerOk(e)) return Promise.resolve({ ok: false, error: '仅主窗口可以回答卡片' })
    const p = superProvider(provider)
    if (!p?.answer) return Promise.resolve({ ok: false, error: '该循环不支持回答卡片' })
    const result = p.answer(Number(cardId), typeof choice === 'number' ? choice : undefined, typeof text === 'string' ? text : undefined)
    void result.then((r) => {
      if (!r.ok) return
      // §F.3 幂等：SSE 迁移事件若先到已代为入账（极少见的乱序），这里跳过，不双计
      if (!superDedupe.mark(String(provider || ''), Number(cardId))) return
      const card = superStore.snapshot().decisions.find((d) => d.provider === String(provider || '') && d.id === `${String(provider || '')}:${Number(cardId)}`)
      void getDecisionLog().append({
        provider: String(provider || ''), rule: card?.rule ?? '', lane: card?.lane ?? null, cardId: Number(cardId),
        action: 'answer', choice: typeof choice === 'number' ? choice : undefined,
        choiceText: typeof choice === 'number' ? card?.options?.[choice] : undefined,
        text: typeof text === 'string' && text ? text : undefined,
        latencyMs: card?.createdAt ? Date.now() - card.createdAt : undefined
      }).then(() => { void getMemoryCadence().observeDecision(card?.rule ?? ''); return getRuleHealth().decide(card?.rule ?? '', 'answer') }).catch(() => {})
      // WP-6 autoPromote：干净签收（无自由文本）计一笔；带文本是打回/有保留，由观察器重置连击
      if (superMain.autoPromote) getAutoPromoter().observeAnswer(card?.rule ?? '', typeof text === 'string' && text ? text : undefined)
    })
    return result
  })
  ipcMain.handle('super-resolve', (e, provider: string, cardId: number, reason: string): Promise<SuperActionResult> => {
    if (!ipcOwnerOk(e)) return Promise.resolve({ ok: false, error: '仅主窗口可以结案卡片' })
    const p = superProvider(provider)
    if (!p?.resolve) return Promise.resolve({ ok: false, error: '该循环不支持结案卡片' })
    const result = p.resolve(Number(cardId), String(reason || '无需决定'))
    void result.then((r) => {
      if (!r.ok) return
      // §F.3 幂等：同上，与外部迁移事件共享判重
      if (!superDedupe.mark(String(provider || ''), Number(cardId))) return
      const card = superStore.snapshot().decisions.find((d) => d.provider === String(provider || '') && d.id === `${String(provider || '')}:${Number(cardId)}`)
      void getDecisionLog().append({
        provider: String(provider || ''), rule: card?.rule ?? '', lane: card?.lane ?? null, cardId: Number(cardId),
        action: 'resolve', text: String(reason || '')
      }).then(() => { void getMemoryCadence().observeDecision(card?.rule ?? ''); return getRuleHealth().decide(card?.rule ?? '', 'resolve') }).catch(() => {})
      // WP-6 autoPromote：resolve（无需决定）不是签收，打断连击
      if (superMain.autoPromote) getAutoPromoter().observeResolve(card?.rule ?? '')
    })
    return result
  })
  ipcMain.handle('super-stop-run', (e, provider: string, runId: number): Promise<SuperActionResult> => {
    if (!ipcOwnerOk(e)) return Promise.resolve({ ok: false, error: '仅主窗口可以停止轮次' })
    const p = superProvider(provider)
    if (!p?.stopRun) return Promise.resolve({ ok: false, error: '该循环不支持停止轮次' })
    return p.stopRun(Number(runId))
  })
  ipcMain.handle('super-rule-action', (e, provider: string, rule: string, action: 'pause' | 'resume' | 'run', opts?: { reason?: string }): Promise<SuperActionResult> => {
    if (!ipcOwnerOk(e)) return Promise.resolve({ ok: false, error: '仅主窗口可以操作规则' })
    const p = superProvider(provider)
    if (!p?.ruleAction) return Promise.resolve({ ok: false, error: '该循环不支持规则操作' })
    return p.ruleAction(String(rule || ''), action, opts && typeof opts.reason === 'string' ? { reason: opts.reason } : undefined)
  })
  ipcMain.handle('super-rule-replay', (e, provider: string, rule: string, since: string): Promise<SuperActionResult> => {
    if (!ipcOwnerOk(e)) return Promise.resolve({ ok: false, error: '仅主窗口可以补跑事件' })
    const p = superProvider(provider)
    if (!p?.ruleReplay) return Promise.resolve({ ok: false, error: '该循环不支持补跑' })
    return p.ruleReplay(String(rule || ''), String(since || ''))
  })
  ipcMain.handle('super-history-more', (_e, provider: string) => {
    const p = superProvider(provider)
    if (!p?.historyMore) return Promise.resolve({ ok: false, error: '该循环不支持历史分页' })
    return p.historyMore()
  })
  ipcMain.handle('super-why', (_e, provider: string, runId: number) => {
    const p = superProvider(provider)
    if (!p?.why) return Promise.resolve({ ok: false, error: '该循环不支持查看来龙去脉' })
    return p.why(Number(runId))
  })
  // 可视化编排：rules.json 读取 / 官方 check 校验 / 备份式保存
  ipcMain.handle('super-rules-read', (): SuperRulesResult => mayEditLocalRules() ? getRulesStore().read() : remoteRulesDenied())
  // validate 会跑官方 check（本机 CLI 执行），同样只接受主窗口主 frame
  ipcMain.handle('super-rules-validate', (e, json: string) => !ipcOwnerOk(e) ? { ok: false, path: '', error: '仅主窗口可以校验规则' } : mayEditLocalRules() ? getRulesStore().validate(json) : remoteRulesDenied())
  ipcMain.handle('super-rules-create', (e): SuperRulesResult => !ipcOwnerOk(e) ? { ok: false, path: '', error: '仅主窗口可以创建规则' } : mayEditLocalRules() ? getRulesStore().createTemplate() : remoteRulesDenied())
  wireSuperGuardIpc()
  wireFeishuApprovalIpc()
  ipcMain.handle('super-rules-save', async (e, superJson: string): Promise<SuperRulesResult> => {
    if (!ipcOwnerOk(e)) return { ok: false, path: '', error: '仅主窗口可以保存规则' }
    if (!mayEditLocalRules()) return remoteRulesDenied()
    const r = await getRulesStore().save(superJson)
    if (r.ok) {
      invalidateSuperRulesMeta()
      void superStore.refreshAll()
    }
    return r
  })
  ipcMain.on('save-state', (_e, state: Record<string, unknown>) => {
    if (!win || _e.sender !== win.webContents || _e.senderFrame !== win.webContents.mainFrame) return
    // 同步主进程的提示音偏好（按类型的声效映射）—— 即时生效，不随防抖延迟
    const s = state as { settings?: { sound?: boolean; clipWatch?: boolean }; soundMap?: Record<string, string>; approvalPolicy?: Parameters<typeof setApprovalPolicy>[0]; verificationRules?: VerificationRules; superAgent?: Partial<SuperAgentSettings> }
    if (typeof s.settings?.sound === 'boolean') soundPref.on = s.settings.sound
    if (typeof s.settings?.clipWatch === 'boolean') setClipboardWatch(s.settings.clipWatch)
    if (s.soundMap && typeof s.soundMap === 'object') Object.assign(soundPref.map, s.soundMap)
    // Super-Agent 连接配置（密钥随 config.json 整体 DPAPI 加密落盘）—— enabled 变化即时启停轮询
    if (s.superAgent && typeof s.superAgent === 'object') {
      configureSuper(s.superAgent)
    }
    // WP-2/4：验证门配置、预算与冻结状态随 save-state 同步主进程（主进程是运行时权威）
    if (s.superAgent && typeof s.superAgent === 'object') {
      const sup = s.superAgent
      if (sup.verifyConfigs !== undefined) { superMain.verifyConfigs = sup.verifyConfigs; verifyGate.setConfigs(sup.verifyConfigs) }
      const b = budgetConfig(sup.budget) // 接受 Profile / 编辑器的阈值，忽略 renderer 的 tripped、freeze 与确认水位
      if (b && JSON.stringify(b) !== JSON.stringify(superMain.budget)) { superMain.budget = b; checkSuperBudget() }
      // M3：陪伴设置与信任等级随 save-state 水合主进程缓存（主进程是运行时权威）
      if (sup.ruleSettings && typeof sup.ruleSettings === 'object') superMain.ruleSettings = sup.ruleSettings
      // WP-15 夜间静默开关即时生效（渲染层一旦渲染开关行就始终携带该字段，enabled:false 即关闭）
      if (sup.nightQuiet !== undefined) superMain.nightQuiet = sup.nightQuiet
      // WP-18 循环审批静默档即时生效（同 nightQuiet：渲染层 Segmented 一渲染就始终携带该字段）
      if (sup.loopApproval === 'normal' || sup.loopApproval === 'quiet') superMain.loopApproval = sup.loopApproval
      // §F.6 记忆回写节奏即时生效（同 loopApproval：渲染层 Segmented 一渲染就始终携带该字段）
      if (sup.memoryCadence !== undefined) getMemoryCadence().setMode(sup.memoryCadence)
      // WP-6 autoPromote（默认关）：字段不在 protocol 类型里，随 saveState.superAgent 整体落盘（渲染层信任面板开关）
      if (typeof (sup as Partial<SuperAgentSettings> & { autoPromote?: unknown }).autoPromote === 'boolean') {
        superMain.autoPromote = (sup as Partial<SuperAgentSettings> & { autoPromote?: boolean }).autoPromote
      }
      if (sup.trust && typeof sup.trust === 'object') {
        superMain.trustLevels = sup.trust
        for (const [rule, level] of Object.entries(sup.trust)) {
          if (level !== 'shadow' && level !== 'suggest' && level !== 'bounded' && level !== 'auto') continue
          const prev = superMain.trustEntries?.[rule]
          if (!prev || prev.level !== level) {
            superMain.trustEntries = { ...superMain.trustEntries, [rule]: { provider: prev?.provider ?? '', rule, level, since: prev?.since ?? Date.now(), reason: prev?.reason ?? '从持久化恢复' } }
          }
        }
      }
    }
    scheduleSave(freezeEngine.mergeState(withoutSourceKeys(state), superMain.budget))
    // 审批策略随 save-state 全量同步（主进程为强制执行方）
    if (s.approvalPolicy && typeof s.approvalPolicy === 'object') setApprovalPolicy(s.approvalPolicy)
    // 验收规则随 save-state 同步：命令结果要不要留作证据，主进程说了算
    if (s.verificationRules && typeof s.verificationRules === 'object') {
      verificationRules = {
        extra: Array.isArray(s.verificationRules.extra) ? s.verificationRules.extra.filter((x) => typeof x === 'string') : undefined,
        byProject: s.verificationRules.byProject && typeof s.verificationRules.byProject === 'object' ? s.verificationRules.byProject : undefined
      }
    }
  })
  // 审批卡片「本会话放行」：记住该会话的这条命令（当前请求由渲染层另行 decide 放行）
  ipcMain.on('approval-session-allow', (e, agentId: string, command: string) => { if (ipcOwnerOk(e)) approvalSessionAllow(String(agentId), String(command)) })
}

/** WP-2/4 的 IPC：验证门配置读写、证据查询、冻结与预算（挂接在 wireIpc 内调用） */
function wireSuperGuardIpc(): void {
  ipcMain.handle('super-verify-get', (_e, rule: string) => verifyGate.getConfig(String(rule || '')))
  ipcMain.handle('super-verify-set', (e, rule: string, cfg: SuperVerifyConfig): { ok: boolean; error?: string } => {
    if (!ipcOwnerOk(e)) return { ok: false, error: '仅主窗口可以修改验证门' }
    const name = String(rule || '').trim()
    if (!name) return { ok: false, error: '缺少规则名' }
    const next = { ...superMain.verifyConfigs, [name]: cfg }
    superMain.verifyConfigs = next
    verifyGate.setConfigs(next)
    pushSuperSettings()
    return { ok: true }
  })
  ipcMain.handle('super-evidence', (_e, provider: string, runId: number) => {
    const ev = verifyGate.evidenceOf(String(provider || ''), Number(runId))
    return ev
      ? { ok: true, evidence: { ...ev, rule: undefined } as never }
      : { ok: false, error: '该轮没有验证证据（规则未启用验证门，或岛离线时错过窗口）' }
  })
  ipcMain.handle('super-freeze', () => freezeEngine.describe())
  const guardOwner = ipcOwnerOk
  ipcMain.handle('super-freeze-set', async (e, frozen: boolean, reason?: string) => {
    if (!guardOwner(e) || typeof frozen !== 'boolean') return { ok: false, error: '仅主窗口可以冻结或解冻' }
    return frozen ? freezeEngine.freeze(undefined, 'manual', typeof reason === 'string' ? reason : undefined) : freezeEngine.thaw()
  })
  ipcMain.handle('super-budget-get', () => freezeEngine.budgetWithTrip(superMain.budget) ?? { enabled: false })
  ipcMain.handle('super-budget-set', (e, raw: SuperBudget): { ok: boolean } => {
    const b = budgetConfig(raw)
    if (!guardOwner(e) || !b) return { ok: false }
    superMain.budget = b
    persistFreezeSettings(true); checkSuperBudget()
    return { ok: true }
  })
  // ===== WP-11/12：secrets.env 验签密钥 / 来源密钥 / 事件发射 / 链路草稿 =====
  const sourceIpc = <A extends unknown[], R>(channel: string, action: (...args: A) => R): void => {
    ipcMain.handle(channel, (event, ...args: A) => win && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame
      ? action(...args) : { ok: false, exists: false, error: '仅主窗口可以操作来源' })
  }
  sourceIpc('super-secrets-status', superEmit.webhookStatus.bind(superEmit))
  sourceIpc('super-secrets-set', superEmit.webhookSet.bind(superEmit))
  sourceIpc('super-source-key-status', superEmit.status.bind(superEmit))
  sourceIpc('super-source-key-new', superEmit.keyNew.bind(superEmit))
  sourceIpc('super-source-key-reveal', superEmit.reveal.bind(superEmit))
  sourceIpc('super-emit-preview', superEmit.preview.bind(superEmit))
  sourceIpc('super-emit-test', superEmit.emitTest.bind(superEmit))
  // 通用事件入站：路径映射保存在岛侧；入站口只在密钥校验通过后转发。
  sourceIpc('super-source-format-get', (source: string) => {
    try {
      if (!sourceContract.validSourceId(source)) return { ok: false, error: '来源编号无效' }
      const mapping = getSourceFormats().get(source)
      return mapping ? { ok: true, mapping } : { ok: true }
    } catch { return { ok: false, error: '无法读取入站映射' } }
  })
  sourceIpc('super-source-format-set', (source: string, mapping: EventFormatMapping | null) => {
    try {
      const result = getSourceFormats().set(source, mapping ?? null)
      if (result.ok && mapping !== null) void getSuperIngress().start()
      return result
    } catch { return { ok: false, error: '保存入站映射失败' } }
  })
  sourceIpc('super-source-formats-reconcile', (input: { renames: { from: string; to: string }[]; sources: string[] }) => {
    try { return getSourceFormats().reconcile(input) } catch { return { ok: false, error: '对账入站映射失败' } }
  })
  ipcMain.handle('super-ingress-status', async (e) => ipcOwnerOk(e)
    ? await getSuperIngress().start()
    : { ok: false, running: false, error: '仅主窗口可以查看入站口' })
  ipcMain.handle('super-ingress-log', (e, source?: string) => ipcOwnerOk(e)
    ? getSuperIngress().recent(typeof source === 'string' ? source : undefined)
    : [])
  ipcMain.handle('super-draft-get', () => getDraftStore().get())
  ipcMain.handle('super-draft-set', (e, draft: Record<string, unknown> | null): { ok: boolean; error?: string } =>
    ipcOwnerOk(e) ? getDraftStore().set(draft) : { ok: false, error: '仅主窗口可以保存草稿' })
  // ===== M3：裁决日志 / 记忆 / 健康分 / 黑匣子 / 陪伴 / 领域包 =====
  ipcMain.handle('super-decisions', (_e, rule?: string, limit?: number, provider?: string) =>
    getDecisionLog().page(rule ? String(rule) : undefined, Math.min(Number(limit) || 50, 200), provider ? String(provider) : undefined).then((items) => ({ ok: true as const, items })).catch((e) => ({ ok: false as const, error: String(e instanceof Error ? e.message : e) })))
  ipcMain.handle('super-memory-write', (e, rule: string, md: string): { ok: boolean; path?: string; error?: string } => {
    if (!ipcOwnerOk(e)) return { ok: false, error: '仅主窗口可以写循环记忆' }
    const name = sanitizeRuleFile(rule)
    if (!name) return { ok: false, error: '缺少规则名' }
    if (typeof md !== 'string' || !md.trim()) return { ok: false, error: '记忆内容为空' }
    if (md.length > 65536) return { ok: false, error: '记忆内容过长' }
    try {
      const dir = join(app.getPath('userData'), 'super', 'memory')
      mkdirSync(dir, { recursive: true })
      const file = join(dir, `${name}.md`)
      writeFileSync(file, md, 'utf8')
      // §F.6：记录「提炼发生」——weekly 档以「上次提醒后是否写过记忆」免打扰已提炼过的规则
      void getMemoryCadence().noteMemoryWrite(String(rule || '').trim())
      return { ok: true, path: file }
    } catch (e) { return { ok: false, error: String(e instanceof Error ? e.message : e) } }
  })
  // §F.6 记忆导出/共享的读取面：只读记忆 md（decisions.jsonl 原始日志绝不从这里出去）
  ipcMain.handle('super-memory-read', (_e, rule: string): { ok: boolean; md?: string; error?: string } => {
    const name = sanitizeRuleFile(rule)
    if (!name) return { ok: false, error: '缺少规则名' }
    try {
      return { ok: true, md: readFileSync(join(app.getPath('userData'), 'super', 'memory', `${name}.md`), 'utf8') }
    } catch { return { ok: true, md: '' } // 无记忆文件 = 空记忆，不是错误
    }
  })
  ipcMain.handle('super-memory-list', (): { ok: boolean; items?: { rule: string; md: string }[]; error?: string } => {
    try {
      const dir = join(app.getPath('userData'), 'super', 'memory')
      const items = readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => ({ rule: f.slice(0, -3), md: readFileSync(join(dir, f), 'utf8') }))
      return { ok: true, items }
    } catch { return { ok: true, items: [] } }
  })
  ipcMain.handle('super-health', () => {
    try {
      const rh = getRuleHealth()
      const rules = superStore.snapshot().rules
      const items = rules.map((r) => ({ rule: r.name, health: rh.score(r.name) }))
      // WP-7 周回顾：按规则聚合的周桶（与 items 同序；渲染层「本周回顾」折叠块数据源）
      const weekly = rules.map((r) => ({ rule: r.name, weeks: rh.weeklyOf(r.name) }))
      return { ok: true, items, weekly }
    } catch (e) { return { ok: false, error: String(e instanceof Error ? e.message : e) } }
  })
  ipcMain.handle('super-facts', (_e, q: { types?: string[]; rule?: string; provider?: string; limit?: number }) => ({ ok: true, items: getFactJournal().query(q ?? {}) }))
  ipcMain.handle('super-rule-island-get', (_e, rule: string) => superMain.ruleSettings?.[String(rule || '')] ?? {})
  ipcMain.handle('super-rule-island-set', (_e, rule: string, s: SuperRuleIslandSettings): { ok: boolean } => {
    const name = String(rule || '').trim()
    if (!name) return { ok: false }
    const clean: SuperRuleIslandSettings = {
      ...(Number.isFinite(s?.expectedMinutes) && (s.expectedMinutes as number) > 0 ? { expectedMinutes: Number(s.expectedMinutes) } : {}),
      ...(Array.isArray(s?.watchFiles) && { watchFiles: s.watchFiles.map((f) => String(f).slice(0, 200)).filter(Boolean).slice(0, 12) }),
      ...(Array.isArray(s?.requiredTools) && { requiredTools: s.requiredTools.map((f) => String(f).slice(0, 40)).filter(Boolean).slice(0, 8) })
    }
    superMain.ruleSettings = { ...superMain.ruleSettings, [name]: clean }
    pushSuperSettings()
    return { ok: true }
  })
  ipcMain.handle('super-domain-packs', async () => {
    try {
      const registry = getPackRegistry()
      const packs = await registry.list()
      return { ok: true, packs: registry.enabled(packs) }
    } catch (e) { return { ok: false, error: String(e instanceof Error ? e.message : e) } }
  })
  ipcMain.handle('super-domain-pack-set', async (_e, id: string, enabled: boolean) => {
    if (!String(id || '')) return { ok: false, error: '缺少包 id' }
    await getPackRegistry().setEnabled(String(id), enabled !== false)
    return { ok: true }
  })
  // ===== WP-11 预设管理器：用户验证门预设（guardOwner 语义照邻近 handler；store 永不抛错，失败走 {ok:false,error}）=====
  ipcMain.handle('super-user-presets', (e): { ok: boolean; presets?: UserVerifyPreset[]; error?: string } => {
    if (!guardOwner(e)) return { ok: false, error: '仅主窗口可以读取验证预设' }
    return { ok: true, presets: getUserPresets().list() }
  })
  ipcMain.handle('super-user-preset-add', (e, label: string, commands: string[]): UserPresetWriteResult => {
    if (!guardOwner(e)) return { ok: false, error: '仅主窗口可以保存验证预设' }
    return getUserPresets().add({ label, commands })
  })
  ipcMain.handle('super-user-preset-rename', (e, id: string, label: string): UserPresetWriteResult => {
    if (!guardOwner(e)) return { ok: false, error: '仅主窗口可以改名验证预设' }
    return getUserPresets().rename(id, label)
  })
  ipcMain.handle('super-user-preset-remove', (e, id: string): UserPresetWriteResult => {
    if (!guardOwner(e)) return { ok: false, error: '仅主窗口可以删除验证预设' }
    return getUserPresets().remove(id)
  })
  // ===== AI 编排：本地 Agent CLI 规划基座（planChain 的规划器从裸 LLM 切到本机 Claude Code / Codex）=====
  // 工作区在 userData/super/ai-plan/<ts>/，spec 契约由渲染层生成；plan.json 的 schema 校验在渲染层（readChainJson）。
  const aiPlanRoot = () => join(app.getPath('userData'), 'super', 'ai-plan')
  const aiAgentOk = (agent: unknown): agent is 'claude' | 'codex' => agent === 'claude' || agent === 'codex'
  // 主进程输入预算：renderer 传入的规划材料重新限长（超出直接拒绝，绝不静默截断——
  // 截断后的上下文会让计划"看起来成功"却基于不完整信息）
  const AI_PLAN_LIMITS = { requirement: 20_000, context: 128_000, spec: 64_000, feedback: 32_000 } as const
  const aiPlanFail = (error: string, phase: AiPlanPhase, workspaceDir?: string): AiPlanResult => ({ ok: false, error, phase, workspaceDir })
  // 规划槽位当前占用的工作区（plan/repair 共用）：super-ai-plan-progress 靠它报进度——
  // 渲染层在 await 规划期间拿不到 workspaceDir（随结果才返回），由主进程自己记住在跑哪个
  let aiPlanActiveDir = ''
  ipcMain.handle('super-ai-plan', async (e, req: AiPlanRequest): Promise<AiPlanResult> => {
    if (!guardOwner(e)) return aiPlanFail('仅主窗口可以发起 AI 规划', 'spawn')
    if (!aiAgentOk(req?.agent)) return aiPlanFail('agent 必须是 claude 或 codex', 'spawn')
    if (typeof req?.requirement !== 'string' || !req.requirement.trim()) return aiPlanFail('需求描述为空', 'assemble')
    if (typeof req?.contextJson !== 'string' || !req.contextJson.trim()) return aiPlanFail('上下文为空', 'assemble')
    if (typeof req?.specMd !== 'string' || !req.specMd.trim()) return aiPlanFail('缺少 spec 契约文本', 'assemble')
    if (req.requirement.length > AI_PLAN_LIMITS.requirement) return aiPlanFail(`需求描述超过 ${AI_PLAN_LIMITS.requirement} 字上限`, 'assemble')
    if (req.contextJson.length > AI_PLAN_LIMITS.context) return aiPlanFail(`规划上下文超过 ${AI_PLAN_LIMITS.context} 字节上限`, 'assemble')
    if (req.specMd.length > AI_PLAN_LIMITS.spec) return aiPlanFail(`spec 契约超过 ${AI_PLAN_LIMITS.spec} 字节上限`, 'assemble')
    const planCli = validatePlannerCliPath(req.cliPath)
    if (!planCli.ok) return aiPlanFail(planCli.error, 'spawn')
    if (superAiPlanBusy()) return aiPlanFail('已有规划进行中', 'spawn')
    return withSuperAiPlanSlot(async () => {
      const dir = join(aiPlanRoot(), String(Date.now()))
      aiPlanActiveDir = dir
      try {
        try {
          await assembleWorkspace(dir, { requirement: req.requirement, context: req.contextJson, specMd: req.specMd })
        } catch (err) {
          return aiPlanFail(`工作区装配失败：${err instanceof Error ? err.message : String(err)}`, 'assemble', dir)
        }
        const run = await runPlannerAgent({ workspaceDir: dir, agent: req.agent, cliPath: typeof req.cliPath === 'string' && req.cliPath.trim() ? req.cliPath : undefined, timeoutMs: req.timeoutMs })
        if (!run.ok) return aiPlanFail(run.error ?? 'Agent 运行失败', run.phase ?? 'run', dir)
        const read = await readPlanResult(dir)
        return read.ok ? { ok: true, plan: read.raw, workspaceDir: dir } : aiPlanFail(read.error ?? 'plan.json 读取失败', 'read', dir)
      } finally {
        if (aiPlanActiveDir === dir) aiPlanActiveDir = ''
      }
    })
  })
  ipcMain.handle('super-ai-repair', async (e, workspaceDir: string, feedbackMd: string, agent: 'claude' | 'codex', cliPath?: string, timeoutMs?: number, extraFiles?: Record<string, string>): Promise<AiPlanResult> => {
    if (!guardOwner(e)) return aiPlanFail('仅主窗口可以发起修复回路', 'spawn')
    if (!aiAgentOk(agent)) return aiPlanFail('agent 必须是 claude 或 codex', 'spawn')
    if (typeof feedbackMd !== 'string' || !feedbackMd.trim()) return aiPlanFail('修复意见为空', 'assemble')
    if (feedbackMd.length > AI_PLAN_LIMITS.feedback) return aiPlanFail(`修复意见超过 ${AI_PLAN_LIMITS.feedback} 字上限`, 'assemble')
    const repairCli = validatePlannerCliPath(cliPath)
    if (!repairCli.ok) return aiPlanFail(repairCli.error, 'spawn')
    // 附加文件白名单（可选）：键名限 [a-z0-9.-] 且必须 .md/.json 后缀（无路径分隔符，绝不越出工作区）；逐文件 64KB、最多 8 个
    if (extraFiles !== undefined) {
      if (!extraFiles || typeof extraFiles !== 'object' || Array.isArray(extraFiles)) return aiPlanFail('extraFiles 必须是字符串键值对象', 'assemble')
      const keys = Object.keys(extraFiles)
      if (keys.length > 8) return aiPlanFail('extraFiles 最多 8 个文件', 'assemble')
      for (const k of keys) {
        if (!/^[a-z0-9][a-z0-9.-]*\.(md|json)$/.test(k)) return aiPlanFail(`extraFiles 文件名不合规：${k}（限 [a-z0-9.-]，.md/.json 后缀）`, 'assemble')
        if (typeof extraFiles[k] !== 'string') return aiPlanFail(`extraFiles.${k} 内容必须是字符串`, 'assemble')
        if (extraFiles[k].length > 64 * 1024) return aiPlanFail(`extraFiles.${k} 内容超过 64KB`, 'assemble')
      }
    }
    // 修复只允许指向本岛自己的规划工作区（防把任意目录交给 Agent 写文件）；super-ai-plan 返回的 workspaceDir 都在这里面
    const dir = String(workspaceDir || '')
    const rel = relative(aiPlanRoot(), dir)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return aiPlanFail('workspaceDir 不是本岛的规划工作区', 'assemble')
    if (superAiPlanBusy()) return aiPlanFail('已有规划进行中', 'spawn')
    return withSuperAiPlanSlot(async () => {
      aiPlanActiveDir = dir
      try {
        if (extraFiles) {
          try {
            for (const [name, content] of Object.entries(extraFiles)) writeFileSync(join(dir, name), content, 'utf8')
          } catch (err) {
            return aiPlanFail(`附加文件写入失败：${err instanceof Error ? err.message : String(err)}`, 'assemble', dir)
          }
        }
        const r = await runRepair(dir, feedbackMd, { agent, cliPath: typeof cliPath === 'string' && cliPath.trim() ? cliPath : undefined, timeoutMs })
        return r.ok ? { ok: true, plan: r.raw, workspaceDir: dir } : aiPlanFail(r.error ?? '修复回路失败', r.phase ?? 'run', dir)
      } finally {
        if (aiPlanActiveDir === dir) aiPlanActiveDir = ''
      }
    })
  })
  // ===== 规划进度（轻量）：只列规划工作区里的文件名（渲染层 1s 轮询推进阶段指示），绝不读文件内容
  // （隐私+性能边界）。workspaceDir 可省略=查当前在跑的规划工作区；显式给时经 relative 校验只认本岛工作区。
  ipcMain.handle('super-ai-plan-progress', (e, workspaceDir?: string): { ok: boolean; files?: string[]; error?: string } => {
    if (!guardOwner(e)) return { ok: false, error: '仅主窗口可以读取规划进度' }
    let dir = typeof workspaceDir === 'string' && workspaceDir.trim() ? workspaceDir : aiPlanActiveDir
    if (dir) {
      const rel = relative(aiPlanRoot(), dir)
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) return { ok: false, error: 'workspaceDir 不是本岛的规划工作区' }
    }
    if (!dir) return { ok: false, error: '当前没有进行中的规划' }
    try {
      return { ok: true, files: readdirSync(dir).sort() }
    } catch {
      return { ok: true, files: [] } // 工作区还没建好/刚被清：按空列表处理，不算错误
    }
  })
  // ===== Agent Runtime Catalog：本机 claude/codex 可用性与版本（65s 缓存；force 跳过缓存） =====
  ipcMain.handle('super-agent-runtimes', async (e, force?: boolean): Promise<{ ok: boolean; runtimes?: import('../shared/protocol').SuperAgentRuntime[]; error?: string }> => {
    if (!guardOwner(e)) return { ok: false, error: '仅主窗口可以探测本机 Agent' }
    try { return { ok: true, runtimes: await getAgentRuntimeCatalog().list(force === true) } } catch (err) { return { ok: false, error: String((err as Error)?.message || err) } }
  })
  // ===== 取消规划：杀整棵 Agent 进程树；工作区与已产出文件保留给重试/修复 =====
  ipcMain.handle('super-ai-plan-cancel', (e): { ok: boolean; error?: string } => {
    if (!guardOwner(e)) return { ok: false, error: '仅主窗口可以取消规划' }
    return cancelPlannerAgent() ? { ok: true } : { ok: false, error: '当前没有进行中的规划' }
  })
  // ===== 规划过程预览：文件时间线 + plan.json 只读原文（只读这一个产出；不读其它文件内容）=====
  ipcMain.handle('super-ai-plan-preview', (e, workspaceDir?: string): AiPlanPreviewResult => {
    if (!guardOwner(e)) return { ok: false, error: '仅主窗口可以读取规划预览' }
    let dir = typeof workspaceDir === 'string' && workspaceDir.trim() ? workspaceDir : aiPlanActiveDir
    if (dir) {
      const rel = relative(aiPlanRoot(), dir)
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) return { ok: false, error: 'workspaceDir 不是本岛的规划工作区' }
    }
    if (!dir) return { ok: false, error: '当前没有进行中的规划' }
    try {
      const files = readdirSync(dir)
        .map((name) => {
          try { const st = statSync(join(dir as string, name)); return { name, size: st.size, mtime: st.mtimeMs } } catch { return null }
        })
        .filter((x): x is { name: string; size: number; mtime: number } => !!x)
        .sort((a, b) => a.mtime - b.mtime)
      let planText: string | undefined
      let planJsonValid: boolean | undefined
      try {
        const planPath = join(dir, 'plan.json')
        const st = statSync(planPath)
        if (st.size <= 64 * 1024) {
          planText = readFileSync(planPath, 'utf8')
          try { JSON.parse(planText); planJsonValid = true } catch { planJsonValid = false }
        }
      } catch { /* 还没生成 plan.json */ }
      return { ok: true, workspaceDir: dir, files, ...(planText !== undefined ? { planText, planJsonValid } : {}) }
    } catch {
      return { ok: true, workspaceDir: dir, files: [] }
    }
  })
  // ===== AI 编排会话历史：list / start / update 三操作一个 handler（存储层永不抛错，失败走 {ok:false,error}）=====
  ipcMain.handle('super-ai-plan-history', (e, op: string, payload?: { requirement?: string; agent?: string; id?: string; status?: string; ruleName?: string; rationale?: string; planText?: string }): AiPlanHistoryResult => {
    if (!guardOwner(e)) return { ok: false, error: '仅主窗口可以读写 AI 编排会话历史' }
    if (op === 'list') return { ok: true, sessions: getAiPlanHistory().list() }
    if (op === 'start') return getAiPlanHistory().start({ requirement: payload?.requirement, agent: payload?.agent })
    if (op === 'update') {
      const status = payload?.status === 'saved' || payload?.status === 'discarded' || payload?.status === 'failed' ? payload.status : undefined
      return getAiPlanHistory().update(payload?.id, { status, ruleName: payload?.ruleName, rationale: payload?.rationale, planText: payload?.planText })
    }
    return { ok: false, error: `未知操作：${String(op)}` }
  })
  // ===== Plan Store（循环平台 v2）：候选计划按 revision 持久化 =====
  // 主进程是 revision 权威：渲染层只交候选内容，revision 由 manifest 递增分配，同版异内容永远拒绝覆盖。
  ipcMain.handle('super-plan-record', async (e, plan: OrchestrationPlan): Promise<PlanRecordResult> => {
    if (!guardOwner(e)) return { ok: false, error: '仅主窗口可以记录计划' }
    if (!plan || typeof plan !== 'object' || (plan as { schemaVersion?: unknown }).schemaVersion !== 1) {
      return { ok: false, error: '计划格式不合法（schemaVersion 必须是 1）' }
    }
    let size = 0
    try { size = JSON.stringify(plan).length } catch { return { ok: false, error: '计划无法序列化' } }
    if (size > 256_000) return { ok: false, error: '计划体积超过 256KB 上限' }
    const store = getPlanStore()
    const manifest = await store.manifest(String(plan.id || ''))
    const revision = (manifest?.latestRevision ?? 0) + 1
    const next: OrchestrationPlan = {
      ...plan,
      revision,
      provenance: { ...(plan.provenance || { createdBy: 'ai-composer', createdAt: Date.now() }), createdBy: plan.provenance?.createdBy || 'ai-composer' }
    }
    // 主进程复核：renderer 传来的计划必须真的能编译到当前目标（防伪造/半截计划落库），
    // 编译产物随 revision 一起保存，后续可审计"当时编译成了什么"。
    const compiled = compilePlanToAutoloop(next)
    if (!compiled.ok) return { ok: false, error: `计划编译未通过：${formatPlanDiagnostics(compiled.diagnostics)}` }
    const withArtifact: OrchestrationPlan = {
      ...next,
      compiledArtifacts: compiled.rules
        ? [{ target: 'autoloop-rules', rules: compiled.rules, verify: compiled.verify, hash: compiled.hash }]
        : []
    }
    const hash = planHash(withArtifact)
    const r = await store.save(withArtifact, hash)
    return r.ok ? { ok: true, planId: r.manifest.planId, revision, hash } : { ok: false, error: r.error }
  })
  ipcMain.handle('super-plan-list', async (e): Promise<PlanListResult> => {
    if (!guardOwner(e)) return { ok: false, error: '仅主窗口可以读取计划列表' }
    try { return { ok: true, plans: await getPlanStore().list() } } catch (err) { return { ok: false, error: String((err as Error)?.message || err) } }
  })
  ipcMain.handle('super-plan-get', async (e, planId: string, revision?: number): Promise<PlanGetResult> => {
    if (!guardOwner(e)) return { ok: false, error: '仅主窗口可以读取计划' }
    const r = await getPlanStore().get(String(planId || ''), typeof revision === 'number' ? revision : undefined)
    return r.ok ? { ok: true, plan: r.plan, hash: r.hash } : { ok: false, error: r.error }
  })
  ipcMain.handle('super-plan-bindings', async (e): Promise<{ ok: boolean; bindings?: { rule: string; planId: string; revision: number; hash: string; at: number }[]; error?: string }> => {
    if (!guardOwner(e)) return { ok: false, error: '仅主窗口可以读取计划绑定' }
    await getPlanBindings().load()
    return { ok: true, bindings: getPlanBindings().list() }
  })
  ipcMain.handle('super-plan-mark', async (e, planId: string, revision: number, state: 'candidate' | 'saved' | 'discarded' | 'deployed', meta?: { ruleNames?: string[] }): Promise<{ ok: boolean; error?: string }> => {
    if (!guardOwner(e)) return { ok: false, error: '仅主窗口可以更新计划状态' }
    const r = await getPlanStore().mark(String(planId || ''), Number(revision), state, meta && Array.isArray(meta.ruleNames) ? { ruleNames: meta.ruleNames.map((s) => String(s)) } : undefined)
    return r.ok ? { ok: true } : { ok: false, error: r.error }
  })
  ipcMain.handle('super-plan-bind', async (e, planId: string, revision: number, hash: string, rule: string): Promise<{ ok: boolean; error?: string }> => {
    if (!guardOwner(e)) return { ok: false, error: '仅主窗口可以绑定计划版本' }
    const r = await getPlanBindings().bind(String(rule || ''), String(planId || ''), Number(revision), String(hash || ''))
    return r.ok ? { ok: true } : { ok: false, error: r.error }
  })
  // ===== L3-B 统一 Run Trace：一轮运行的规则/计划/证据/裁决/规则级事实 =====
  ipcMain.handle('super-run-trace', async (e, provider: string, runId: number): Promise<{ ok: boolean; trace?: import('../shared/protocol').SuperRunTrace; error?: string }> => {
    if (!guardOwner(e)) return { ok: false, error: '仅主窗口可以读取运行追踪' }
    const trace = await runTraceFor(String(provider || ''), Number(runId))
    return trace ? { ok: true, trace } : { ok: false, error: '快照里没有这一轮（可能已超出历史窗口，或提供方已断开）' }
  })
  // ===== 运行诊断：本机 Agent 读 Run Trace 输出 diagnosis（只读建议，不自动改规则） =====
  ipcMain.handle('super-run-diagnose', async (e, provider: string, runId: number, agent?: 'claude' | 'codex'): Promise<SuperRunDiagnoseResult> => {
    if (!guardOwner(e)) return { ok: false, error: '仅主窗口可以发起运行诊断' }
    if (superAiPlanBusy()) return { ok: false, error: '已有规划或诊断进行中，完成后再试' }
    const trace = await runTraceFor(String(provider || ''), Number(runId))
    if (!trace) return { ok: false, error: '找不到这一轮（可能已超出历史窗口，或提供方已断开）' }
    const evidence = JSON.stringify(trace, null, 2).slice(0, 64 * 1024)
    const dir = join(app.getPath('userData'), 'super', 'run-diagnose', String(Date.now()))
    return withSuperAiPlanSlot(async () => {
      const first: 'claude' | 'codex' = agent === 'codex' ? 'codex' : 'claude'
      const second: 'claude' | 'codex' = first === 'claude' ? 'codex' : 'claude'
      let last: { ok: boolean; error?: string; phase?: string } | null = null
      for (const a of [first, second] as const) {
        const r = await runDiagnoseAgent(dir, evidence, { agent: a })
        if (r.ok) return { ok: true, text: r.text, workspaceDir: dir }
        last = r
        // 只有"CLI 未安装"才自动换另一个 Agent；其余失败不隐藏
        if (!(r.phase === 'spawn' && String(r.error || '').includes('未找到'))) break
      }
      return { ok: false, error: last?.error || '诊断失败', workspaceDir: dir }
    })
  })
  // ===== 规则级 AI 解读：健康分 + 最近轮次 + 验证证据 + 裁决 → 本机 Agent 诊断 =====
  ipcMain.handle('super-rule-diagnose', async (e, rule: string, agent?: 'claude' | 'codex'): Promise<SuperRunDiagnoseResult> => {
    if (!guardOwner(e)) return { ok: false, error: '仅主窗口可以发起规则解读' }
    const name = String(rule || '').trim()
    if (!name) return { ok: false, error: '规则名为空' }
    if (superAiPlanBusy()) return { ok: false, error: '已有规划或诊断进行中，完成后再试' }
    const snap = superStore.snapshot()
    const history = snap.history.filter((h) => h.provider === autoloop.id && h.rule === name).slice(0, 10)
    const evidence = history.map((h) => verifyGate.evidenceOf(h.provider, h.runId)).filter((x): x is NonNullable<typeof x> => !!x)
    const decisions = await getDecisionLog().recent(name, 20, autoloop.id)
    const payload = {
      scope: 'rule' as const,
      rule: name,
      health: getRuleHealth().score(name),
      recentRuns: history,
      evidence,
      decisions,
      planBinding: getPlanBindings().get(name),
      feedback: getFeedbackStore().list(name).filter((p) => p.status === 'proposed')
    }
    const evidenceMd = JSON.stringify(payload, null, 2).slice(0, 64 * 1024)
    const dir = join(app.getPath('userData'), 'super', 'rule-diagnose', String(Date.now()))
    return withSuperAiPlanSlot(async () => {
      const first: 'claude' | 'codex' = agent === 'codex' ? 'codex' : 'claude'
      const second: 'claude' | 'codex' = first === 'claude' ? 'codex' : 'claude'
      let last: { ok: boolean; error?: string; phase?: string } | null = null
      for (const a of [first, second] as const) {
        const r = await runDiagnoseAgent(dir, evidenceMd, { agent: a })
        if (r.ok) return { ok: true, text: r.text, workspaceDir: dir }
        last = r
        if (!(r.phase === 'spawn' && String(r.error || '').includes('未找到'))) break
      }
      return { ok: false, error: last?.error || '规则解读失败', workspaceDir: dir }
    })
  })
  // ===== L4 反馈 Proposal：只生成可审查建议，绝不自动改规则 =====
  ipcMain.handle('super-feedback-list', async (e, rule?: string): Promise<{ ok: boolean; proposals?: import('../shared/protocol').SuperFeedbackProposal[]; error?: string }> => {
    if (!guardOwner(e)) return { ok: false, error: '仅主窗口可以读取优化建议' }
    try { return { ok: true, proposals: getFeedbackStore().list(rule ? String(rule) : undefined) } } catch (err) { return { ok: false, error: String((err as Error)?.message || err) } }
  })
  ipcMain.handle('super-feedback-scan', async (e, rule: string): Promise<{ ok: boolean; proposals?: import('../shared/protocol').SuperFeedbackProposal[]; error?: string }> => {
    if (!guardOwner(e)) return { ok: false, error: '仅主窗口可以生成优化建议' }
    const name = String(rule || '').trim()
    if (!name) return { ok: false, error: '规则名为空' }
    try {
      const snap = superStore.snapshot()
      const history = snap.history.filter((h) => h.provider === autoloop.id && h.rule === name).slice(0, 10)
      const evidence = history.map((h) => verifyGate.evidenceOf(h.provider, h.runId)).filter((x): x is NonNullable<typeof x> => !!x)
      const drafts = proposeFeedback({ rule: name, health: getRuleHealth().score(name), recentHistory: history, evidence })
      return { ok: true, proposals: await getFeedbackStore().scan(name, drafts) }
    } catch (err) {
      return { ok: false, error: String((err as Error)?.message || err) }
    }
  })
  ipcMain.handle('super-feedback-decide', async (e, id: string, status: 'accepted' | 'rejected'): Promise<{ ok: boolean; error?: string }> => {
    if (!guardOwner(e)) return { ok: false, error: '仅主窗口可以处理优化建议' }
    if (status !== 'accepted' && status !== 'rejected') return { ok: false, error: '状态不合法' }
    return getFeedbackStore().decide(String(id || ''), status)
  })
  // ===== WP-6 信任阶梯：查档 / 设档（降影子两段确认；晋升逐级；普通降级走速率闸）=====
  const TRUST_LEVELS: TrustLevel[] = ['shadow', 'suggest', 'bounded', 'auto']
  const superProvider = (id: string): SuperProvider | null => superStore.find(String(id || '')) || null
  ipcMain.handle('super-trust-get', (_e, rule: string): SuperTrustEntry | null => {
    const name = String(rule || '').trim()
    const hit = trustLadder.entry(name)
    if (hit) return hit
    const saved = superMain.trustLevels?.[name]
    return saved === 'shadow' || saved === 'suggest' || saved === 'bounded' || saved === 'auto'
      ? { provider: '', rule: name, level: saved, since: 0, reason: '从持久化恢复' }
      : null
  })
  ipcMain.handle('super-trust-set', async (e, _provider: string, rule: string, level: TrustLevel, opts?: { confirmed?: boolean; reason?: string }): Promise<{ ok: boolean; plan?: SuperTrustPlan; entry?: SuperTrustEntry; error?: string }> => {
    if (!guardOwner(e)) return { ok: false, error: '仅主窗口可以调整信任档位' }
    if (level !== 'shadow' && level !== 'suggest' && level !== 'bounded' && level !== 'auto') return { ok: false, error: `未知信任档位：${String(level)}` }
    const name = String(rule || '').trim()
    if (!name) return { ok: false, error: '缺少规则名' }
    const reason = typeof opts?.reason === 'string' && opts.reason.trim() ? opts.reason.trim() : '人工在岛内调整'
    const confirmed = opts?.confirmed === true
    const current = trustLadder.levelOf(name)
    if (current === level) return { ok: true, entry: trustLadder.entry(name) ?? undefined } // 同档位幂等返回
    const rankOf = (l: TrustLevel): number => TRUST_LEVELS.indexOf(l)
    const step = rankOf(level) - rankOf(current)
    if (Math.abs(step) !== 1) return { ok: false, error: `信任只能逐级调整（当前 ${LEVEL_LABEL[current]}），请先调到相邻档` }
    const fail = (err: unknown): { ok: false; error: string } => ({ ok: false, error: String(err instanceof Error ? err.message : err) })
    const readRulesOrError = (): { rules?: AutoloopRules; error?: string } => {
      if (!mayEditLocalRules()) return { error: '当前目标不是本机中台，不能改写本机规则文件' }
      const r = getRulesStore().read()
      return r.ok && r.rules ? { rules: r.rules } : { error: r.error || '读不到 rules.json，无法生成信任计划' }
    }
    const persistTrust = (entry: SuperTrustEntry): void => {
      superMain.trustLevels = { ...superMain.trustLevels, [name]: entry.level }
      superMain.trustEntries = { ...superMain.trustEntries, [name]: entry }
      pushSuperSettings()
      void getDecisionLog().append({ provider: '', rule: name, cardId: 0, action: 'trust', text: reason }).catch(() => {})
    }
    if (step === 1) {
      // 晋升：先出计划给人确认；L0→L1 的计划要恢复真实 Agent（shadowAgentId 非空 → rules.json 落盘），L1→L2/L2→L3 只改岛侧记录
      const got = readRulesOrError()
      if (!got.rules) return { ok: false, error: got.error ?? '读不到 rules.json，无法生成晋升计划' }
      let plan: SuperTrustPlan
      try { plan = promotePlan(got.rules, name, current, level, Date.now()) } catch (err) { return fail(err) }
      if (!confirmed) return { ok: true, plan }
      if (plan.shadowAgentId !== '') {
        try {
          const saved = await getRulesStore().save(JSON.stringify(applyPromotePlan(got.rules, name), null, 2) + '\n')
          if (!saved.ok) return { ok: false, error: saved.error || 'rules.json 保存被拒绝（官方 check 未通过）' }
          invalidateSuperRulesMeta(); void superStore.refreshAll()
        } catch (err) { return fail(err) }
      }
      const entry = trustLadder.setLevel(name, level, reason)
      persistTrust(entry)
      return { ok: true, entry, plan }
    }
    if (level === 'shadow') {
      // 降到 L0 影子：两段式——未确认只出计划；确认后改写 rules.json（影子只读）并建议停掉在途轮次
      const got = readRulesOrError()
      if (!got.rules) return { ok: false, error: got.error ?? '读不到 rules.json，无法生成影子计划' }
      let plan: SuperTrustPlan
      try { plan = planShadowLevel(got.rules, name, Date.now()) } catch (err) { return fail(err) }
      if (!confirmed) return { ok: true, plan }
      let nextRules: AutoloopRules
      try { nextRules = applyShadowPlan(structuredClone(got.rules), name, plan) } catch (err) { return fail(err) }
      try {
        const saved = await getRulesStore().save(JSON.stringify(nextRules, null, 2) + '\n')
        if (!saved.ok) return { ok: false, error: saved.error || 'rules.json 保存被拒绝（官方 check 未通过）' }
      } catch (err) { return fail(err) }
      const entry = trustLadder.setLevel(name, 'shadow', reason)
      invalidateSuperRulesMeta(); void superStore.refreshAll()
      for (const run of trustLadder.inFlightAdvice(name).runs) {
        try { void superProvider(run.provider)?.stopRun?.(run.runId)?.catch(() => {}) } catch { /* 提供方不在/已停：不阻断落档 */ }
      }
      persistTrust(entry)
      return { ok: true, entry, plan }
    }
    // 普通降级（auto→bounded / bounded→suggest）：走阶梯，尊重 needConfirm 速率闸
    const res = await trustLadder.downgrade(name, reason, Date.now(), { confirmed }).catch(fail)
    if (!res.ok) return { ok: false, error: res.error }
    persistTrust(res.entry)
    return { ok: true, entry: res.entry, plan: res.plan }
  })
  // ===== WP-14 工具能力矩阵：best-effort 只读扫描 + 人工标注（userData/super/capability-manual.json）=====
  let capabilityManualCache: Record<string, Record<string, boolean>> | null = null
  const capabilityManualPath = (): string => join(app.getPath('userData'), 'super', 'capability-manual.json')
  const capabilityManualMap = (): Record<string, Record<string, boolean>> => {
    if (capabilityManualCache) return capabilityManualCache
    try {
      const parsed = JSON.parse(readFileSync(capabilityManualPath(), 'utf8')) as unknown
      capabilityManualCache = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed as Record<string, Record<string, boolean>>
        : {}
    } catch { capabilityManualCache = {} }
    return capabilityManualCache
  }
  ipcMain.handle('super-capabilities', async (): Promise<{ ok: boolean; matrix?: SuperCapabilityMatrix; error?: string }> => {
    try {
      const home = homedir()
      const claudeScan = await scanHome(home, ['claude'])
      const codexScan = await scanHome(home, ['codex'])
      const scanned: Record<string, Set<ToolFamily>> = { claude: claudeScan, codex: codexScan }
      const rulesAgents: { id: string; label: string }[] = []
      if (mayEditLocalRules()) {
        const r = getRulesStore().read()
        if (r.ok && r.rules) {
          for (const [id, def] of Object.entries(r.rules.agents)) {
            rulesAgents.push({ id, label: def?.name || id })
            const use = String(def?.use ?? '').trim().toLowerCase()
            if (use === 'claude') scanned[id] = claudeScan
            else if (use === 'codex') scanned[id] = codexScan
          }
        }
      }
      return { ok: true, matrix: buildMatrix(scanned, capabilityManualMap(), rulesAgents) }
    } catch (err) { return { ok: false, error: String(err instanceof Error ? err.message : err) } }
  })
  ipcMain.handle('super-capability-annotate', (e, agent: string, tool: string, ok: boolean): { ok: boolean; error?: string } => {
    if (!ipcOwnerOk(e)) return { ok: false, error: '仅主窗口可以标注工具能力' }
    const id = String(agent || '').trim()
    const family = String(tool || '').trim()
    if (!id || !family) return { ok: false, error: '缺少 agent 或工具族名' }
    const next = { ...capabilityManualMap(), [id]: { ...capabilityManualMap()[id], [family]: ok !== false } }
    try {
      mkdirSync(join(app.getPath('userData'), 'super'), { recursive: true })
      writeFileSync(capabilityManualPath(), JSON.stringify(next, null, 2) + '\n', 'utf8')
    } catch (err) { return { ok: false, error: String(err instanceof Error ? err.message : err) } }
    capabilityManualCache = next
    return { ok: true }
  })
}

/** 飞书远程审批 IPC：认证由 lark-cli 持有；配置写入只接受主窗口主 frame。 */
function wireFeishuApprovalIpc(): void {
  const deniedStatus = (): FeishuApprovalStatus => ({
    available: false, version: null, appId: null, userOpenId: null, botReady: false,
    callbackReady: null, callbackDetail: null, callbackHint: null,
    running: false, consumeRunning: false, lastEventAt: null, lastPollAt: null,
    tracked: 0, trackedRules: 0, handled: 0, errors: [], config: { ...DEFAULT_FEISHU_CONFIG }, warning: '仅主窗口可以读取飞书审批状态'
  })
  ipcMain.handle('feishu-approval-status', async (e): Promise<FeishuApprovalStatus> => {
    if (!ipcOwnerOk(e)) return deniedStatus()
    const g = await feishuReady()
    await g.probe()
    return g.getStatus()
  })
  ipcMain.handle('feishu-approval-config-get', async (e): Promise<FeishuApprovalConfig> => {
    if (!ipcOwnerOk(e)) return { ...DEFAULT_FEISHU_CONFIG }
    return (await feishuReady()).getConfig()
  })
  ipcMain.handle('feishu-approval-config-set', async (e, cfg: FeishuApprovalConfig): Promise<{ ok: boolean; config?: FeishuApprovalConfig; error?: string }> => {
    if (!ipcOwnerOk(e)) return { ok: false, error: '仅主窗口可以修改飞书审批配置' }
    try {
      const g = await feishuReady()
      return { ok: true, config: await g.setConfig(cfg) }
    } catch (err) { return { ok: false, error: String(err instanceof Error ? err.message : err) } }
  })
  ipcMain.handle('feishu-approval-test', async (e): Promise<FeishuApprovalTestResult> => {
    if (!ipcOwnerOk(e)) return { ok: false, dryRun: true, error: '仅主窗口可以生成测试卡' }
    try { return await (await feishuReady()).test() } catch (err) { return { ok: false, dryRun: true, error: String(err instanceof Error ? err.message : err) } }
  })
}

// ===== M5：拍板 MCP 服务（--super-mcp）接线 =====
// 复用 GUI 路径的同一套提供方与配置通道（superStore + configureSuper），**不复制第二套轮询逻辑**：
// 水合 loadState().superAgent → configureSuper（enabled/url/ownerKey/pollMs 即时启停既有轮询，
// isolatedSuper/审计护栏语义照旧：隔离实例由 demoSuper 顶替真实拉取，configureSuper 不碰 autoloop）。
// decisions 每次调用拉当前快照（连接启用时先手动刷新一次，与 IPC super-snapshot 同语义）；
// answer/resolve 按完整卡片 id（'provider:编号'）拆出提供方直达能力，缺能力/找不到卡片返回业务错误
//（{ ok:false, error } 由 MCP 层转 -32000 错误帧）。裁决照常进 decision-log 与健康分（与 IPC 拍板一致）。
function splitSuperCard(fullId: string): { provider: SuperProvider | null; cardId: number } {
  const i = fullId.lastIndexOf(':')
  const num = Number(fullId.slice(i + 1))
  return { provider: i > 0 ? superStore.find(fullId.slice(0, i)) ?? null : null, cardId: Number.isInteger(num) ? num : NaN }
}

function logSuperMcpAction(fullId: string, cardId: number, action: 'answer' | 'resolve', fields: { choice?: number; text?: string }): void {
  const card = superStore.snapshot().decisions.find((d) => d.id === fullId)
  const prov = card?.provider ?? fullId.slice(0, Math.max(0, fullId.lastIndexOf(':')))
  // §F.3 幂等：MCP 拍板与岛内 IPC、外部通道迁移事件共享判重（同一 cardId 恰一行）
  if (!superDedupe.mark(prov, cardId)) return
  void getDecisionLog().append({
    provider: prov,
    rule: card?.rule ?? '', lane: card?.lane ?? null, cardId,
    action,
    ...(typeof fields.choice === 'number' ? { choice: fields.choice, choiceText: card?.options?.[fields.choice] } : {}),
    ...(typeof fields.text === 'string' && fields.text ? { text: fields.text } : {}),
    latencyMs: card?.createdAt ? Date.now() - card.createdAt : undefined
  }).then(() => { void getMemoryCadence().observeDecision(card?.rule ?? ''); return getRuleHealth().decide(card?.rule ?? '', action) }).catch(() => {})
}

let quittingMcp = false
async function runSuperMcpHeadless(): Promise<void> {
  soundPref.on = false // 无头进程不响铃不弹岛：提示与通知归常驻 GUI 岛管
  // Windows 实测：Electron 主进程的 process.stdin 是不接 fd 0 的空壳——管道字节永远到不了
  //（data 事件不发、缓冲数据被丢，只剩 EOF）；必须用 fs 直连 fd 0 才读得到 MCP 客户端的请求行。
  const stdinPipe = createReadStream('', { fd: 0 }) // 给了 fd 时 path 被忽略；fd 0 = MCP 客户端的管道
  try {
  const sup = (loadState() as { superAgent?: Partial<SuperAgentSettings> } | null)?.superAgent
  if (sup && typeof sup === 'object') configureSuper(sup) // DPAPI 读取照常；isolatedSuper 时不触碰真实连接
  // §F.6：MCP 拍板也进裁决计数（与 GUI 同一份 memory-cadence.json；off 档照常静默）
  if (sup?.memoryCadence !== undefined) getMemoryCadence().setMode(sup.memoryCadence)
  void getMemoryCadence().load()
  } catch { /* 水合失败按未配置处理：MCP 照常服务（decisions 返回空列表） */ }
  demoSuper?.start() // 隔离实例（审计/演示）在 ready 后才允许访问 demo 目录（与 GUI 路径同时机）
  const mcp = new SuperMcpServer({
    serverInfo: { name: 'agentic-island', version: app.getVersion() },
    decisions: async (limit): Promise<SuperDecision[]> => {
      if (sourceConnection.enabled) await superStore.refreshAll().catch(() => {})
      return superStore.snapshot().decisions.slice(0, Math.max(0, Math.floor(limit)))
    },
    answer: async (fullId, choice, text) => {
      const { provider: p, cardId } = splitSuperCard(fullId)
      if (!p) return { ok: false, error: `找不到卡片对应的循环提供方（未启用或 id 无效）：${fullId}` }
      if (!p.answer) return { ok: false, error: '该循环不支持回答卡片' }
      if (!Number.isInteger(cardId)) return { ok: false, error: `卡片 id 无效：${fullId}` }
      const r = await p.answer(cardId, choice, text)
      if (r.ok) logSuperMcpAction(fullId, cardId, 'answer', choice !== undefined ? { choice } : { text: text ?? '' })
      return r
    },
    resolve: async (fullId, reason) => {
      const { provider: p, cardId } = splitSuperCard(fullId)
      if (!p) return { ok: false, error: `找不到卡片对应的循环提供方（未启用或 id 无效）：${fullId}` }
      if (!p.resolve) return { ok: false, error: '该循环不支持结案卡片' }
      if (!Number.isInteger(cardId)) return { ok: false, error: `卡片 id 无效：${fullId}` }
      const r = await p.resolve(cardId, reason)
      if (r.ok) logSuperMcpAction(fullId, cardId, 'resolve', { text: reason })
      return r
    },
    // 只读审阅面：任何 Agent 可查询计划、运行追踪与优化建议，但改不了它们
    plans: async (limit) => (await getPlanStore().list()).slice(0, Math.max(0, Math.floor(limit))),
    plan: async (planId, revision) => {
      const r = await getPlanStore().get(planId, revision)
      return r.ok ? { plan: r.plan, hash: r.hash } : null
    },
    trace: async (provider, runId) => runTraceFor(provider, runId),
    feedback: async (rule) => getFeedbackStore().list(rule)
  }, superMcpToken ? { token: superMcpToken } : undefined)
  // stdout 侧已知边界（Electron 上游，应用层无解）：Windows 上 Electron 以子进程方式启动时，
  // electron_main_delegate.cc 会在任何应用代码之前往 stdout 写一对 \r\n（electron/electron#28072，
  // v41 仍复现）。那 2 个字节不属于本岛；本岛自身保证除它之外 stdout 只有协议帧——
  // console.* 已重定向，官方 MCP SDK（TS/Python）对解析失败的行按错误跳过后继续，不影响握手。
  mcp.attach(stdinPipe, process.stdout)
  // Agent 客户端关闭 stdin（或管道出错）→ 进程随之退出，不留僵尸进程
  const quit = (): void => { if (!quittingMcp) { quittingMcp = true; app.quit() } }
  stdinPipe.once('end', quit)
  stdinPipe.once('close', quit)
  stdinPipe.once('error', quit)
}

// 单实例锁：隔离运行审计可显式放行多实例，但生产环境始终保持单实例。
// 隔离 profile 已在构造任何 store/provider 前设置。
// MCP 模式必须跳过锁：它是随 Agent 客户端按需拉起的无头 stdio 进程，要与常驻 GUI 岛共存——
// 抢锁会让后到的一方直接退出（GUI 在跑则 MCP 进程秒退拿不到工具；MCP 先占锁则把 GUI 挤下线），两头都坏。

// Chromium 的 GPU/代码缓存跨 Electron 升级后偶发损坏，会在创建透明窗口前直接 FATAL。
// 只清理可重建的 Chromium 缓存，保留 config、录屏、附件、终端现场和知识库。
function prepareChromiumCacheForVersion(userData: string, version: string): void {
  const marker = join(userData, '.chromium-cache-version')
  try {
    if (readFileSync(marker, 'utf8').trim() === version) return
  } catch { /* 首次或标记丢失：执行一次清理 */ }
  // 只清纯缓存。`Local State`（safeStorage/OSCrypt 的 DPAPI 密钥）与 `Preferences`
  // 必须保留，否则此前加密的 config.json 会永久解不开。
  for (const name of CHROMIUM_CACHE_DIRS) {
    try { rmSync(join(userData, name), { recursive: true, force: true }) } catch { /* 单个失败不影响启动 */ }
  }
  try { writeFileSync(marker, version) } catch { /* 下次再试 */ }
}
prepareChromiumCacheForVersion(app.getPath('userData'), app.getVersion())

if (!superMcpMode && !allowAuditInstance && !app.requestSingleInstanceLock()) {
  app.quit()
} else if (!superMcpMode && !allowAuditInstance) {
  app.on('second-instance', () => {
    if (win) { if (!externalYield?.isLowered()) win.setAlwaysOnTop(true, 'screen-saver'); win.moveTop(); win.showInactive() }
  })
}

app.whenReady().then(async () => {
  installSafeGlobalFetch()
  void installSafeNetFetch()
  void installSafeNetRequest()
  if (superMcpMode) {
    // 无头 MCP 模式早退：不建窗口/托盘/热键，也不起 bridge/codexTail/更新器/录屏库/剪贴板——
    // 协议进程副作用最小化（MCP 模式不需要 bridge，跳过可少一份端口/token/自愈写盘）；
    // 所需的持久化读取（DPAPI → configureSuper）在 runSuperMcpHeadless 内照常。
    await runSuperMcpHeadless()
    return
  }
  startupMark('main-ready')
  // ===== 冷启动顺序（重排后）：交互先可用，重活全部后台化 =====
  // 旧顺序 bridge.start → 录屏两存储磁盘扫描 → hooks 安装全部 await 完才 createWindow，
  // 开机自启时要等十几秒岛才能操作。新顺序里唯一的同步前提是 loadState（DPAPI 读，毫秒级，
  // 且 follow/monitorIndex 要在首次 positionWindow 之前生效，否则固定显示器偏好首帧就错位）。
  let hooksWanted = false
  try {
    wireIpc() // 同步注册 IPC 通道：渲染层一旦加载就能调用，不必等任何后台初始化

    // 应用持久化的开机自启与显示器偏好（同步、快、行为前提）
    try {
      const st = loadState() as
        | { settings?: { autostart?: boolean; multiMonitor?: boolean; autoConnect?: boolean; sound?: boolean; largeSize?: boolean; clipWatch?: boolean }; activeMonitor?: number; selectedSound?: string; approvalPolicy?: Parameters<typeof setApprovalPolicy>[0] }
        | null
      if (!isolatedSuper) {
        // 首次启动还没有 config.json：渲染层默认开启，主进程也要按默认值注册登录项
        app.setLoginItemSettings({ openAtLogin: st?.settings?.autostart !== false })
      }
      if (st?.settings) {
        if (typeof st.settings.multiMonitor === 'boolean') follow = st.settings.multiMonitor
        if (typeof st.settings.sound === 'boolean') soundPref.on = st.settings.sound
        if (typeof st.settings.clipWatch === 'boolean') clipWatchEnabled = st.settings.clipWatch
      }
      // 审批策略启动即生效（渲染层首帧前主进程就要能自动放行）
      if (st?.approvalPolicy && typeof st.approvalPolicy === 'object') setApprovalPolicy(st.approvalPolicy)
      // Super-Agent 板块：启动即按持久化配置懒启动（enabled 才开始轮询）
      const sup = (st as { superAgent?: Partial<SuperAgentSettings> } | null)?.superAgent
      if (sup && typeof sup === 'object') {
        configureSuper(sup)
      }
      // WP-2/4：验证门配置、预算与冻结状态启动装载（冻结清单重启后与 /v1/state pauses 对账）
      if (sup && typeof sup === 'object') {
        if (sup.verifyConfigs && typeof sup.verifyConfigs === 'object') {
          verifyGate.setConfigs(sup.verifyConfigs)
          superMain.verifyConfigs = sup.verifyConfigs
        }
        superMain.budget = budgetConfig(sup.budget)
        freezeEngine.load(sup, superStore.find(autoloop.id)?.status().url ?? '') // 只从本机存档装载一次
        if (sup.freeze || superMain.budget?.enabled) checkSuperBudget()
        // WP-15 夜间静默：启动即生效（渲染层未改动前主进程是权威）
        if (sup.nightQuiet && typeof sup.nightQuiet === 'object') superMain.nightQuiet = sup.nightQuiet
        // WP-18 循环审批静默档：启动即生效（新出现的新待审批卡在首帧前就要按档位判定）
        if (sup.loopApproval === 'normal' || sup.loopApproval === 'quiet') superMain.loopApproval = sup.loopApproval
        // §F.6 记忆回写节奏：启动即生效（渲染层未改动前主进程是权威；计数控随 load() 异步就绪）
        if (sup.memoryCadence !== undefined) getMemoryCadence().setMode(sup.memoryCadence)
      }
      if (typeof st?.activeMonitor === 'number') monitorIndex = Math.max(0, st.activeMonitor - 1)
      const stm = (st as { soundMap?: Record<string, string> } | null)?.soundMap
      if (stm && typeof stm === 'object') Object.assign(soundPref.map, stm)

      // 全局自动接入：默认开启（未显式关闭即安装）。AIISLAND_SKIP_HOOKS=1 可跳过（开发用）。
      // 安装动作本身延迟到窗口首屏之后（见 scheduleDeferredHooks），这里只决定装不装。
      hooksWanted = !isolatedSuper && st?.settings?.autoConnect !== false && !process.env['AIISLAND_SKIP_HOOKS']
    } catch {
      /* 忽略 */
    }

    createWindow()
    createTray()
    startFollowLoop()
    // 显示器热插拔 / 分辨率 / DPI 变化 → 全部岛系窗口重定位
    screen.on('display-added', onDisplayChange)
    screen.on('display-removed', onDisplayChange)
    screen.on('display-metrics-changed', onDisplayChange)
    // 全局热键：命令面板 Ctrl+Alt+K · 闪念胶囊 Ctrl+Alt+Space · 截图并美化 Ctrl+Alt+S（注册失败不影响其它功能）
    try { globalShortcut.register('CommandOrControl+Alt+K', openPalette) } catch { /* 热键被占用 */ }
    try { globalShortcut.register('CommandOrControl+Alt+P', () => { win?.show(); win?.focus(); safeSend('prompt-panel-toggle') }) } catch { /* 热键被占用 */ }
    try { globalShortcut.register('CommandOrControl+Alt+F', openBrain) } catch { /* 热键被占用 */ }
    try { globalShortcut.register('CommandOrControl+Alt+Space', openCapsule) } catch { /* 热键被占用 */ }
    try { globalShortcut.register('CommandOrControl+Alt+S', () => void openScreenshot('studio')) } catch { /* 热键被占用 */ }
    try { globalShortcut.register('CommandOrControl+Alt+A', () => void openScreenAnalyze()) } catch { /* 热键被占用 */ }
    try { globalShortcut.register('CommandOrControl+Alt+R', () => { if (win) { win.show(); win.moveTop(); safeSend('open-recorder') } }) } catch { /* 热键被占用 */ }
    // 剪贴板助手：clipWatch 关闭时主进程也停止读取系统剪贴板
    setClipboardWatch(clipWatchEnabled)
    // 会议检测：麦克风/摄像头占用变化推给渲染层（渲染层结合"自动勿扰"开关决定是否静默）
    startDndWatch((active) => safeSend('dnd-state', active))

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  } catch (err) {
    // 窗口/托盘装配失败要留痕，但绝不能变成无窗僵尸进程——后续后台初始化照常执行
    console.error('[startup] window bootstrap failed:', err)
  }

  // ===== 重活后台化（不阻塞窗口可用；均不 await）=====
  // 本地桥不等待：hooks 在桥起来前到达的事件本就丢（转发脚本 fail-open，语义 ≈ 岛没开，不变）；
  // 桥起失败（端口被占等）也不能中断——岛仍可用，仅 hook 转发不可达。
  void bridge.start()
    .then(() => startupMark('bridge-ready'))
    .catch((err) => console.error('[bridge] start failed:', err))
  // 通用事件入站口：本机回环监听，不轮询、不出网；未启用且没有任何映射时保持零监听。
  if (sourceConnection.enabled || getSourceFormats().hasAny()) {
    void getSuperIngress().start()
      .then((status) => { if (!status.ok) console.error('[super-ingress] start failed:', status.error) })
      .catch((err) => console.error('[super-ingress] start failed:', err))
  }
  watchEngine.start() // WP-13 产物心跳巡检：claimed 轮每 30s 看一次 watchFiles（无陪伴设置时空转，零 IO）
  void getMemoryCadence().load() // §F.6：计数控就绪前裁决不计数（ready 门，重启不丢段）
  if (!isolatedSuper) codexTail.start() // 隔离实例不跟随真实会话日志。
  demoSuper?.start() // profile 与发现文件已经隔离，此时才允许演示快照访问 demo 目录。
  void feishuReady().catch((err) => console.error('[feishu] approval gateway init failed:', err))
  initUpdater((s) => safeSend('update-state', s)) // 自动更新：设置页可检查/安装
  // 审批策略审计：内存推送 + JSONL 落盘（重启后仍可回查昨天哪些命令被自动/人工放行）
  const approvalAuditFile = (): string => join(app.getPath('userData'), 'approval-audit.jsonl')
  setApprovalAuditSink((entry) => {
    safeSend('approval-audit', entry)
    try { void appendFile(approvalAuditFile(), JSON.stringify(entry) + String.fromCharCode(10), 'utf8').catch(() => {}) } catch { /* 审计落盘失败不阻断审批 */ }
  })
  ipcMain.on('approval-audit-note', (ev, entry) => {
    if (!ipcOwnerOk(ev) || !entry || typeof entry !== 'object') return
    const e = entry as { ts?: unknown; command?: unknown; rule?: unknown; scope?: unknown }
    const safe = { ts: Number(e.ts) || Date.now(), command: String(e.command || '').slice(0, 2000), rule: String(e.rule || '').slice(0, 200), scope: 'auto' as const }
    safeSend('approval-audit', safe)
    try { void appendFile(approvalAuditFile(), JSON.stringify(safe) + String.fromCharCode(10), 'utf8').catch(() => {}) } catch { /* 忽略 */ }
  })
  ipcMain.handle('approval-audit-history', async () => {
    try {
      const raw = await readFile(approvalAuditFile(), 'utf8').catch(() => '')
      const lines = raw.split(String.fromCharCode(10)).filter(Boolean)
      const rows = lines.slice(-200).map((line) => { try { return JSON.parse(line) as unknown } catch { return null } }).filter(Boolean)
      return { ok: true, entries: rows.slice(-100).reverse() }
    } catch (e) { return { ok: false, error: String(e) } }
  })
  kb.initKb(app.getPath('userData')) // 知识库索引存放于 userData/kb-index.json
  // 录屏两存储：磁盘扫描后台化。写操作由 store 内就绪门排队（未就绪新建会话可能被扫描误判
  // interrupted）；IPC 读路径先 await whenReady()，避免渲染层把"扫描中"的空表缓存成"没有素材"。
  recordingSessions = new RecordingSessionStore(join(app.getPath('userData'), 'recordings'))
  void recordingSessions.initialize().catch((err) => console.error('[recording] session store init failed:', err))
  recordingProjects = new RecordingProjectStore(join(app.getPath('userData'), 'recording-projects'))
  void recordingProjects.initialize().catch((err) => console.error('[recording] project store init failed:', err))
  startupMark('background-kicked')

  // hooks 安装延迟：等渲染层首屏或 3s 兜底（先到先用）再动 ~/.claude、~/.codex
  scheduleDeferredHooks(hooksWanted)

  // 提示词回收站 30 天惰性清理（spec R2）：store 一直有 gcTrashed 但从未接线——挂在启动后台段一次调用。
  // 自带 load→filter→save（坏文件回默认不抛错、DPAPI 透明解密），审计/演示实例同样安全（userData 已隔离）；unref 不拖退出。
  const promptGcTimer = setTimeout(() => {
    try { promptLibrary.gcTrashed() } catch (err) { console.error('[prompts] gcTrashed failed:', err) }
  }, 6000)
  promptGcTimer.unref?.()
})

app.on('window-all-closed', () => {
  for (const process of recordingExportJobs.values()) process.kill()
  recordingExportJobs.clear()
  for (const previewDir of recordingPreviewDirs.values()) void rm(previewDir, { recursive: true, force: true, maxRetries: 12, retryDelay: 150 }).catch(() => {})
  recordingPreviewDirs.clear()
  screenshotPoller.stop()
  finishScreenshotFlow()
  externalYield?.dispose()
  bridge.stop()
  if (process.platform !== 'darwin') app.quit()
})
