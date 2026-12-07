import { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import type { AgentCliEvent, AgentPermissionMode, AgentSlashItem, ApprovalAuditEntry, ApprovalPolicy, CalendarEvent, DisplayInfo, GitHubRepo, IslandSnapshot, KbSourceView, LlmRequestConfig, LlmStreamEvent, RuntimeInfo, SuperAgentSettings, SuperAgentSnapshot, UpdateState, PromptLibrary, Prompt } from '../../shared/protocol'
import type { VerificationRules } from '../../shared/verification'
import { loopApprovalSilent } from '../../shared/super-loop-approval'
import { parseSlashInput } from '../../shared/agent-slash'
import type { AcceptanceGate, AcceptanceRecord, ActivityEntry, AgentLive, AgentVM, AnswerAnalysisAction, AnswerMethodId, AskBranchMeta, AskSession, AutomationRule, Block, ChatMessage, ChatProps, ClipItem, Composer, FeedItem, FeedSource, NewsWatch, QuickPrompt, QuoteRef, StickyNote, TodoItem, WorkArtifact, WorkbenchProject, WorkflowRun } from './types'
import type { BarConfig } from './types'
import { emptyComposer, DEFAULT_BAR_CONFIG } from './types'
import { DEFAULT_QUICK_PROMPTS } from './logic/prompts'
import { readAttachment, attachmentsToPrompt, downscaleDataUrl } from './logic/files'
import { tagOf } from './logic/clip'
import { CLUSTER_SYSTEM, clusterPrompt, parseClusters } from './logic/clipCluster'
import { noteSystemPrompt, parseAiNote, noteSearchPrompt, parseSearchIds, normalizeNote, noteTextLength } from './logic/noteAi'
import { BUILTIN_POOLS, barRefreshPrompt, parseBarRefresh } from './logic/barContent'
import { ambientTextWindow, buildAmbientTextDeck, clampBarRotation, type AmbientTextItem, type AmbientTarget } from './logic/ambientBar'
import { deriveAmbientCard, shouldRemind, type AmbientSnoozeLite } from './logic/ambientEngine'
import { PRESET_FEEDS, DEFAULT_FEED_INTERESTS, DEFAULT_X_LONG_FEED, linkId, dailyPrompt, parseDaily, processPrompt, parseProcess, titleBlocked, X_LONG_REVIEW_SYSTEM, xLongReviewPrompt } from './logic/rssAi'
import { capsuleSystemPrompt, parseCapsule, type CapsuleResult } from './logic/capsuleAi'
import { Capsule } from './components/Capsule'
import { ScreenshotAsk } from './components/ScreenshotAsk'
import { ScreenshotStudio } from './components/ScreenshotStudio'
import { CommandPalette, type Command } from './components/CommandPalette'
import { BrainSearch } from './components/BrainSearch'
import { KnowledgePanel } from './components/KnowledgePanel'
import { KB_SYSTEM, kbGroundPrompt, citeSources } from './logic/kbAsk'
import { MarkdownStudio } from './components/MarkdownStudio'
import { riskOf } from './logic/risk'
import { playSound, DEFAULT_SOUND_MAP, type SoundMap } from './logic/sounds'
import { PROVIDERS, loadProviderSettings, migrateEmbeddingSettings, migrateProviderSettings, patchProviderDraft, providerConfigEquals, providerIsKeyless, providerModelChoices, saveProviderSettings, switchProviderSettings } from './logic/providers'
import { automationDue, automationDayKey, disappearedAgents, meetingTriggerDue, normalizeAutomationRules, withFiredKey } from './logic/automation'
import { blocksToText, branchMergePrompt, buildAgentContextPrompt, buildQuotedPrompt, compactChatMessages, conversationBusy, conversationTitle, conversationToMarkdown, exportThreadMarkdown, finalAnswerBlocks, forkConversation, historyFromThread, looseBlocks, newAskBranchMeta, parseBlocks, systemFor, upsertAnswerAnalysis } from './logic/chat'
import { ANALYSIS_OUTPUT_RULE, DEEP_ANALYSIS_ACTIONS, analysisMethodById, analysisMethodsFromLibrary, answerMethodById, answerMethodInstruction, answerMethodsFromLibrary, ensureMethodSeeds, methodSeedsFromCatalog } from './logic/methodologies'
import { applyThemeAny, makeCustomTheme, normalizeThemeTokens, THEMES, type ThemeDef } from './logic/themes'
import { ThemeDesigner, type Tokens } from './components/ThemeDesigner'
import { CalcSheet } from './components/CalcSheet'
import { LearnCenter, type RadarItem } from './components/LearnCenter'
import { schedule, NEW_CARD, type SrsCard, type Grade } from './logic/srs'
import { dayKey, buildFacts, hasContent, reviewPrompt, REVIEW_SYSTEM, morningPrompt, MORNING_SYSTEM, type MorningInput } from './logic/review'
import { DEFAULT_POMO, POMO_IDLE, nextPhase, startWork, phaseLabel, phaseMinutes, remainSecs, fmtMMSS, type PomoState, type PomoConfig } from './logic/pomodoro'
import { todoSystemPrompt, parseAiTodos } from './logic/todoAi'
import { normalizeTodo } from './logic/todo'
import { AgentsTab } from './components/AgentsTab'
import { AcceptTab } from './components/AcceptTab'
import { archiveFromAgent, compactAcceptance, declaredVerifications, mergeFollowup, shouldArchive } from './logic/acceptance'
import { AskTab } from './components/AskTab'
import { TodoTab } from './components/TodoTab'
import { NotesTab } from './components/NotesTab'
import { PromptsTab } from './components/PromptsTab'
import { applySeedIfEmpty } from './logic/promptSeed'
import { isPromptCandidate, tidyPromptText, detectSecrets } from './logic/promptTidy'
import { NewsTab } from './components/NewsTab'
import { ReviewTab } from './components/ReviewTab'
import { ReposTab } from './components/ReposTab'
import { TerminalTab, enqueueTerminalCommands, openTerminalRunView, terminalAmbientSnapshot, terminalLastContextSnapshot, terminalSendLogSnapshot } from './components/TerminalTab'
import { terminalGitPulseDue } from './logic/terminal'
import { SuperTab } from './components/SuperTab'
import { DecisionQueueBar } from './components/DecisionQueueBar'
import { buildDecisionQueue, queueBacklogHint, type DecisionQueueItem } from './logic/decisionQueue'
import { SuperConfigStudio, type StudioNav } from './components/SuperConfigStudio'
import type { ChainSeed } from './logic/chainComposer'
import { AmbientBar, type BarMedia } from './components/AmbientBar'
import { SettingsTab, type LlmState, type SettingsFlags } from './components/SettingsTab'
import { ShortcutsTab } from './components/ShortcutsTab'
import { PRESET_SHORTCUTS, normalizeShortcuts, type ShortcutDef } from './logic/shortcuts'
import { migrateProjects, newProject } from './logic/workbench'
import { synthesisPrompt } from './logic/newsIntel'
import { island } from './bridge'
import { shouldAutoCollapse } from './logic/collapse-guard'
import { captureScreenNative, cropDataUrlToRegion } from './logic/screenshot'
import { startScrollCapture } from './logic/scroll-capture-session'
import { motion } from 'framer-motion'
import { AlertTriangle, ArrowUpRight, BellOff, Camera, Check, ChevronDown, Download, Expand, Maximize2, Minimize2, Moon, Pin, Shrink, Timer, Video, Waves, X } from 'lucide-react'
import { accentText, accent, fill, gradient, hairline, ink, sem, semBg } from './ui/tokens'
import { Ico } from './ui/icons'

type Tab = 'agents' | 'accept' | 'ask' | 'prompts' | 'shortcuts' | 'todos' | 'notes' | 'news' | 'review' | 'repos' | 'term' | 'loop' | 'settings'
const TABS: { key: Tab; label: string; icon: (typeof Ico)[keyof typeof Ico] }[] = [
  { key: 'agents', label: 'Agents', icon: Ico.agent },
  { key: 'loop', label: '循环', icon: Ico.loop },
  { key: 'accept', label: '验收', icon: Ico.accept },
  { key: 'ask', label: '问答', icon: Ico.ask },
  { key: 'prompts', label: '提示词', icon: Ico.prompts },
  { key: 'shortcuts', label: '快捷', icon: Ico.shortcuts },
  { key: 'todos', label: '待办', icon: Ico.todos },
  { key: 'notes', label: '灵感便签', icon: Ico.notes },
  { key: 'news', label: '资讯', icon: Ico.news },
  { key: 'review', label: '复盘', icon: Ico.review },
  { key: 'repos', label: '仓库', icon: Ico.repos },
  { key: 'term', label: '终端', icon: Ico.term },
  { key: 'settings', label: '设置', icon: Ico.settings }
]
const DEFAULT_LLM_SETTINGS = migrateProviderSettings({ provider: 'deepseek' })
const llmModelLabel = (state: Pick<LlmState, 'provider' | 'model'>): string => {
  const provider = PROVIDERS.find((item) => item.key === state.provider)
  return `${provider?.label || state.provider} · ${state.model || '未设置'}`
}
const AMBIENT_SUGGESTION_LABELS: Record<string, string> = {
  quotes: '名言', exp: '经验', agent: 'Agent', thermal: '热管理', github: 'GitHub', custom: '自定义', brief: '工作简报'
}

// 误收起探针开关（主进程在 AIISLAND_COLLAPSE_PROBE=1 时给主窗口 URL 加 #collapse-probe）：
// scripts/probe-collapse.mjs 据此取证「鼠标没离开岛却被收起」的触发链并做回归断言。正常运行时恒 false。
const collapseProbeOn = typeof window !== 'undefined' && window.location.hash.includes('collapse-probe')
const probePush = (kind: string, extra: Record<string, unknown> = {}): void => {
  if (!collapseProbeOn) return
  const store = window as unknown as { __collapseProbe?: Array<Record<string, unknown>> }
  const buf = (store.__collapseProbe ||= [])
  buf.push({ t: Date.now(), kind, ...extra })
  if (buf.length > 400) buf.splice(0, buf.length - 400)
}

// R10 收录气泡指纹冷却：同一段候选文本 24h 内只打扰一次；localStorage 持久化，重启不清零（旧实现只挡相邻两次）
const PROMPT_CLIP_COOLDOWN_MS = 24 * 3_600_000
const promptClipCooldown = (fp: string): boolean => {
  try {
    const fired = JSON.parse(window.localStorage.getItem('agentic-island:promptClipFired') || '{}') as Record<string, number>
    const now = Date.now()
    for (const [k, t] of Object.entries(fired)) if (now - t > PROMPT_CLIP_COOLDOWN_MS) delete fired[k]
    if (typeof fired[fp] === 'number' && now - fired[fp] < PROMPT_CLIP_COOLDOWN_MS) return false
    fired[fp] = now
    window.localStorage.setItem('agentic-island:promptClipFired', JSON.stringify(fired))
    return true
  } catch { return true }
}

const ambientSuggestionPrompt = (item: AmbientTextItem): string => {
  if (item.mode === 'brief') return `请根据这条实时工作状态，帮我判断优先级并给出下一步行动：\n${item.text}`
  if (item.mode === 'github') return `请介绍并评估这条 GitHub 热门内容，说明它是否值得我进一步关注：\n${item.text}`
  return `请结合软件开发和我的实际工作场景，展开这条灵感，并给出 3 条可执行建议：\n${item.text}`
}

const newAskBranch = newAskBranchMeta

// 桌面挂件「AI 速览」系统提示：只回一句极短中文提点
const WIDGET_BRIEF_SYSTEM =
  '你是桌面挂件里的贴身助理。根据用户当下的时间、待办、日程与 Agent 状态，用一句不超过 22 个汉字的中文，' +
  '给出此刻最值得做的一件事或一句恰当提点（可略带鼓励）。只输出这一句话，不要引号、不要解释、不要标点堆砌。'

const RECORDING_STUDIO_CONTEXT = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mNkYGD4z8DAwMDEAAUADikBA7xgG3sAAAAASUVORK5CYII='

/** 水合聊天历史：坏数据不能让整个岛白屏（blocks/tags/quotes 缺字段都会在渲染期崩） */
const sanitizeChatMessages = (raw: unknown): ChatMessage[] => {
  if (!Array.isArray(raw)) return []
  return raw.filter((m): m is ChatMessage => !!m && typeof m === 'object' && ((m as ChatMessage).role === 'user' || (m as ChatMessage).role === 'agent'))
    .map((m) => ({
      ...m,
      text: typeof m.text === 'string' ? m.text : '',
      blocks: Array.isArray(m.blocks) ? m.blocks : undefined,
      quotes: Array.isArray(m.quotes) ? m.quotes : undefined,
      attachments: Array.isArray(m.attachments) ? m.attachments : undefined,
      followups: Array.isArray(m.followups) ? m.followups : undefined,
      ts: typeof m.ts === 'number' ? m.ts : undefined
    }))
}
const sanitizeQuickPrompts = (raw: unknown): QuickPrompt[] => {
  if (!Array.isArray(raw)) return []
  return raw.filter((q): q is QuickPrompt => !!q && typeof q === 'object' && typeof (q as QuickPrompt).text === 'string')
    .map((q, i) => ({ ...q, id: Number.isFinite(q.id) ? q.id : i + 1, icon: typeof q.icon === 'string' ? q.icon : '✨', label: typeof q.label === 'string' && q.label ? q.label : q.text.slice(0, 12) }))
}

export function App(): React.JSX.Element {
  // 真实快照（唯一 Agent 数据源）
  const [snap, setSnap] = useState<IslandSnapshot>({ agents: [] })
  const [runtimeInfo, setRuntimeInfo] = useState<RuntimeInfo | null>(null)
  // 循环分区（Super-Agent）：后台自主循环的归一化快照 + 连接配置（主进程事件推送，零轮询）
  const [superSnap, setSuperSnap] = useState<SuperAgentSnapshot | null>(null)
  const [superCfg, setSuperCfg] = useState<SuperAgentSettings>({ enabled: false, url: '', ownerKey: '', pollMs: 15 })
  const [updateState, setUpdateState] = useState<UpdateState | null>(null)
  const [approvalPolicy, setApprovalPolicy] = useState<ApprovalPolicy>({ enabled: false, rules: [] })
  // 验收规则：内置判定之外的补充片段（全局 + 按项目），随 save-state 同步到主进程
  const [verificationRules, setVerificationRules] = useState<VerificationRules>({})
  // 验收门禁：退出码全 0 / 最少验证条数 / 受保护路径
  const [acceptanceGate, setAcceptanceGate] = useState<AcceptanceGate>({ requireExitZero: false, minChecks: 0, forbiddenPaths: [] })
  const [approvalAudit, setApprovalAudit] = useState<ApprovalAuditEntry[]>([])
  const [bridgeConnected, setBridgeConnected] = useState(false)

  const [tab, setTab] = useState<Tab>('agents')
  // 分区切换在 pointerdown 就生效：不依赖 click（透明置顶窗/拖拽/动画偶尔会吞掉首次 click）
  const tabNowRef = useRef<Tab>('agents'); tabNowRef.current = tab
  useEffect(() => {
    const onDown = (ev: PointerEvent): void => {
      const el = (ev.target as HTMLElement | null)?.closest?.('[data-main-tab]') as HTMLElement | null
      const key = el?.getAttribute('data-main-tab') as Tab | null
      if (key && key !== tabNowRef.current) { tabNowRef.current = key; setTab(key); island.setIgnoreMouse(false) }
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [])
  // 设置页体积大：首次进入后保持挂载，切回不再重新构建整页表单
  const [settingsMounted, setSettingsMounted] = useState(false)
  useEffect(() => { if (tab === 'settings') setSettingsMounted(true) }, [tab])
  // 资讯列表较长：首次进入后保持挂载，切回不再重建时间线
  const [newsMounted, setNewsMounted] = useState(false)
  useEffect(() => { if (tab === 'news') setNewsMounted(true) }, [tab])
  const [theme, setTheme] = useState('aurora')
  const [askMode, setAskMode] = useState<'fast' | 'deep'>('fast')
  const [revealed, setRevealed] = useState(false)
  useEffect(() => { probePush('revealed', { value: revealed }) }, [revealed])
  const [pinned, setPinned] = useState(false)
  const [armed, setArmed] = useState<Record<string, boolean>>({})
  const [autoAllowSafe, setAutoAllowSafe] = useState(false)
  const [threads, setThreads] = useState<Record<string, ChatMessage[]>>({})
  const [composers, setComposers] = useState<Record<string, Composer>>({})
  // 引用追问：各对话待发送的引用片段（发送后清空并落到用户消息上）
  const [quotes, setQuotes] = useState<Record<string, QuoteRef[]>>({})
  // 快捷指令：用户可增删改，持久化；默认出厂 6 条
  const [quickPrompts, setQuickPrompts] = useState<QuickPrompt[]>(DEFAULT_QUICK_PROMPTS)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [focusUntil, setFocusUntil] = useState(0)
  // 专注中的任务：结束时把 25 分钟记进 spent（「累计专注投入」此前永远是 0，因为没有写入方）
  const [focusTodoId, setFocusTodoId] = useState<number | null>(null)
  // 番茄钟：状态机 + 每日完成计数（喂复盘/洞察）；配置暂用默认
  const [pomo, setPomo] = useState<PomoState>(POMO_IDLE)
  const [pomoCfg] = useState<PomoConfig>(DEFAULT_POMO)
  const [pomoDone, setPomoDone] = useState<Record<string, number>>({})
  const [now, setNow] = useState(() => Date.now())
  const [toast, setToast] = useState<string | null>(null)
  const [jumpToast, setJumpToast] = useState<string | null>(null)
  const [dropActive, setDropActive] = useState(false)
  const dropTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // 面板实际矩形（keepOpen 热区按它算，而非硬编码 260px）+ 最近一次面板内点击时间（点击后 1.2s 防误收起——
  // 点按钮导致内容收缩、光标瞬间落到面板外时，岛不再"回缩又弹回"地抖）
  const panelRef = useRef<HTMLDivElement>(null)
  // 面板高度：轮廓用 clip-path 描述，底部圆角需要真实高度（各分区内容长短不一，切分区就会变）。
  // ResizeObserver 比在每个可能改变内容的地方埋依赖更可靠。
  const [panelHeight, setPanelHeight] = useState(0)
  useEffect(() => {
    const node = panelRef.current
    if (!node) return
    const sync = (): void => setPanelHeight(Math.round(node.getBoundingClientRect().height))
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  const lastClickRef = useRef(0)
  // 指针最后已知位置（每次原生 mousemove 更新，rAF 合并之前）：收起判定用它回答"用户是否还在岛上"
  const lastMouseRef = useRef<{ x: number; y: number } | null>(null)
  const keyboardFocusRef = useRef(false)
  const releasePanelKeyboardFocus = useCallback((): void => {
    keyboardFocusRef.current = false
    const active = document.activeElement
    if (active instanceof HTMLElement && panelRef.current?.contains(active)) active.blur()
  }, [])
  // 待办
  const [todos, setTodos] = useState<TodoItem[]>([])
  const [dueCount, setDueCount] = useState(0)
  const todosRef = useRef(todos)
  todosRef.current = todos
  // 灵感便签（AI 知识卡片，持久化）
  const [notes, setNotes] = useState<StickyNote[]>([])
  const [promptLib, setPromptLib] = useState<PromptLibrary | null>(null)
  const [promptLoadError, setPromptLoadError] = useState<string | null>(null)
  const [promptClip, setPromptClip] = useState<string | null>(null) // 剪贴板收录候选（T1 收集时刻）
  const [promptClipWarn, setPromptClipWarn] = useState<string | null>(null)
  const [focusPromptId, setFocusPromptId] = useState<string | null>(null) // 收录入库后的视图联动（PromptsTab 清过滤选中该条）
  // 收录候选 → 提示词库（T1：一键排版后入库；疑似密钥只警示不阻断，R9/R10）
  const ingestPromptClip = (): void => {
    if (!promptClip) return
    const body = tidyPromptText(promptClip)
    const secrets = detectSecrets(body)
    const titleHit = body.split('\n').find((l) => /^#{1,3}\s+/.test(l))
    const item: Prompt = {
      id: `p-${Date.now()}`, title: titleHit ? titleHit.replace(/^#{1,3}\s+/, '').slice(0, 40) : `剪贴板收录 ${new Date().toLocaleTimeString()}`,
      body, groupId: null, order: 0, kind: 'snippet', tags: [], useCount: 0,
      createdAt: Date.now(), updatedAt: Date.now(), source: { kind: 'clipboard' }
    }
    setPromptLib((l) => ({ ...(l || { version: 1, groups: [], prompts: [], updatedAt: 0 }), prompts: [item, ...(l?.prompts || [])], updatedAt: Date.now() }))
    setPromptClip(null)
    setFocusPromptId(item.id)
    showToast('已收录到提示词库（全部提示词）——已切到「全部」视图并选中')
    if (secrets.length) setPromptClipWarn(`已收录，但正文含 ${secrets.length} 处疑似密钥（${secrets[0].kind}），建议检查`)
    else setPromptClipWarn(null)
  }
  // R10：气泡 15s 自消
  useEffect(() => {
    if (!promptClip) return
    const t = setTimeout(() => setPromptClip(null), 15000)
    return () => clearTimeout(t)
  }, [promptClip])
  // 提示词库水合（独立 store，一次）与防抖保存（spec P1）
  // 水合：首装走 R6 种子（含方法目录）；老库（P5 时代建库、无方法条目）补种一次，问答选择器读库才有数据
  useEffect(() => { void island.promptsLoad().then((lib) => {
    if (!lib) return
    if ('loadFailed' in lib) {
      // 文件损坏/解密失败：保持空状态并提示备份路径，绝不自动播种覆盖原文件
      setPromptLoadError(`提示词库读取失败${lib.error ? `：${lib.error}` : ''}${lib.backupPath ? `（已备份到 ${lib.backupPath}）` : ''}`)
      return
    }
    const seeded = applySeedIfEmpty(lib, methodSeedsFromCatalog()) || ensureMethodSeeds(lib)
    setPromptLib(seeded || lib)
    if (seeded) island.promptsSave(seeded)
  }) }, [])
  // 问答方法选择器数据源 = 提示词库 kind='method' 条目（§F.5.4）；库为空/无方法条目时 answerMethodsFromLibrary 回退出厂目录
  const answerMethodDefs = useMemo(() => answerMethodsFromLibrary(promptLib), [promptLib])
  // 分析中心数据源 = 出厂目录 + 提示词库 kind='analysis' 自定义方法
  const analysisMethodDefs = useMemo(() => analysisMethodsFromLibrary(promptLib), [promptLib])
  const analysisRunsRef = useRef(new Map<string, { engine: 'llm' | 'claude' | 'codex'; runId: string }>())
  const cancelAnalysis = useCallback((analysisId: string): void => {
    const run = analysisRunsRef.current.get(analysisId)
    if (!run) return
    if (run.engine === 'llm') island.llmCancel(run.runId)
    else island.agentCliCancel(run.engine, run.runId)
    analysisRunsRef.current.delete(analysisId)
  }, [])
  useEffect(() => {
    if (!promptLib) return
    const t = setTimeout(() => island.promptsSave(promptLib), 700)
    return () => clearTimeout(t)
  }, [promptLib])
  const notesRef = useRef(notes)
  notesRef.current = notes
  // 常驻迷你条自定义配置（持久化）
  const [barCfg, setBarCfg] = useState<BarConfig>(DEFAULT_BAR_CONFIG)
  // 迷你条升级（M2/M3）：P3「换一件」排除项 / 待办定位请求 / 手动收纳（右键「收纳 30 分钟」）/ 指针活跃时间
  const [ambientTodoExclude, setAmbientTodoExclude] = useState<number | null>(null)
  const [ambientTodoFocus, setAmbientTodoFocus] = useState<{ id: number; n: number } | null>(null)
  const [ambientStowUntil, setAmbientStowUntil] = useState(0)
  // Stage 第三棒：场景模式（spec §3.5）——写码全开；会议/专注静默日程待办警示类；勿扰全静默
  const [ambientScene, setAmbientScene] = useState<'code' | 'meeting' | 'focus' | 'dnd'>('code')
  // 智能提醒（spec §3.10）：总闸挂 settings.ambientRemindMaster（持久化，重启不重置——验收 18 条）；各类上次提醒时刻会话内记忆
  const [ambientLastReminders, setAmbientLastReminders] = useState<Record<string, number>>({})
  // Stage 第二棒：P0「稍后提醒」的生效表（kind→remindAt）+ HUD 速报事件（终端 running→idle 沿生成）
  const [ambientSnoozes, setAmbientSnoozes] = useState<Array<{ kind: string; remindAt: number }>>([])
  const [ambientHud, setAmbientHud] = useState<{ text: string; ok: boolean; at: number; target?: AmbientTarget } | null>(null)
  // Stage（v1.5.2 修复）：迷你条 peek/panel 打开时上报 interactiveRegion.open=true——主进程 80ms 兜底
  // 按 open 决定穿透，收起态默认 open=false 会把穿透翻回、吞掉面板上的点击（真机「按钮点不到」根因）
  const [ambientHotzone, setAmbientHotzone] = useState(false)
  const [ambientHotzoneRect, setAmbientHotzoneRect] = useState<{ x: number; y: number; width: number; height: number } | null>(null)
  // 完成庆祝（spec §3.3 三档）：番茄自然完成=big 彩点扩散；审批通过=mid（裁决回调处触发）
  const [ambientCelebrate, setAmbientCelebrate] = useState<{ tier: 'big' | 'mid' | 'small'; at: number } | null>(null)
  const termAmbientPrevRef = useRef<{ running: number } | null>(null)
  // 连续工作时长追踪（休息提醒用，spec §3.10）：空闲 ≥5 分钟=离席（清零），回来重开计——30s tick 复用既有节拍
  const workStartRef = useRef(Date.now())
  useEffect(() => {
    const timer = setInterval(() => {
      const idleMin = (Date.now() - ambientActiveRef.current) / 60000
      if (idleMin >= 5) workStartRef.current = 0
      else if (workStartRef.current === 0) workStartRef.current = Date.now()
    }, 30_000)
    return () => clearInterval(timer)
  }, [])
  const ambientActiveRef = useRef(Date.now())
  // RSS 资讯（源/条目/隐藏列表持久化；AI 增强开关）
  const [feedSources, setFeedSources] = useState<FeedSource[]>([DEFAULT_X_LONG_FEED, ...PRESET_FEEDS])
  const [feedItems, setFeedItems] = useState<FeedItem[]>([])
  const [feedHidden, setFeedHidden] = useState<string[]>([])
  const [feedAiEnrich, setFeedAiEnrich] = useState(true)
  const [feedRefreshing, setFeedRefreshing] = useState(false)
  const [feedLastRefresh, setFeedLastRefresh] = useState(0)
  // 单个订阅源的最近失败原因：常驻在源管理面板里，自动刷新不再每轮弹 toast 打扰
  const [feedSourceErrors, setFeedSourceErrors] = useState<Record<string, string>>({})
  // 关注方向画像（注入评分提示词）+ 最低分阈值（低于即不进精选）
  const [feedInterests, setFeedInterests] = useState(DEFAULT_FEED_INTERESTS)
  const [feedMinScore, setFeedMinScore] = useState(60)
  const feedInterestsRef = useRef(feedInterests); feedInterestsRef.current = feedInterests
  const feedMinRef = useRef(feedMinScore); feedMinRef.current = feedMinScore
  // 逐条流水线状态（当前处理条目/进度）+ 按天的 AI 日报缓存
  const [feedProc, setFeedProc] = useState<{ active: boolean; current: string; done: number; total: number }>({ active: false, current: '', done: 0, total: 0 })
  const [xLongBusy, setXLongBusy] = useState(false)
  // 上一次 X 长文评分结果（常驻在分区里，避免失败被一条转瞬即逝的 toast 吞掉）
  const [xLongNote, setXLongNote] = useState('')
  const [feedDailies, setFeedDailies] = useState<Record<string, string>>({})
  const [newsWatches, setNewsWatches] = useState<NewsWatch[]>([])
  const feedSourcesRef = useRef(feedSources); feedSourcesRef.current = feedSources
  const feedItemsRef = useRef(feedItems); feedItemsRef.current = feedItems
  const feedHiddenRef = useRef(feedHidden); feedHiddenRef.current = feedHidden
  const feedAiRef = useRef(feedAiEnrich); feedAiRef.current = feedAiEnrich
  const feedBusyRef = useRef(false)
  // 正在播放的媒体（迷你条音乐模式启用时轮询 SMTC）
  const [media, setMedia] = useState<BarMedia | null>(null)
  // 闪念胶囊（全局热键 Ctrl+Alt+Space 唤出）
  const [capsuleOpen, setCapsuleOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [brainOpen, setBrainOpen] = useState(false)
  // 循环记忆（super 规则操作偏好记忆文件）：第二大脑打开时拉取，作为一种检索来源
  const [smem, setSmem] = useState<{ rule: string; md: string }[]>([])
  // 第二大脑向量连接与问答模型完全独立，避免切换聊天供应商后破坏 RAG。
  const [embedConfig, setEmbedConfig] = useState<LlmRequestConfig>({ baseUrl: '', apiKey: '', model: '' })
  const embedModel = embedConfig.model
  const setEmbedModel = useCallback((model: string): void => setEmbedConfig((value) => ({ ...value, model })), [])
  // 知识库（本地 RAG）：管理浮层 + 问答"知识库模式"开关 + 已接入源（供问答计数/检索）
  const [kbOpen, setKbOpen] = useState(false)
  const [kbMode, setKbMode] = useState(false)
  const [kbSources, setKbSources] = useState<KbSourceView[]>([])
  const kbModeRef = useRef(false); kbModeRef.current = kbMode
  const embedConfigRef = useRef(embedConfig); embedConfigRef.current = embedConfig
  const refreshKb = useCallback((): void => { void island.kbList().then(setKbSources) }, [])
  // 问答引擎：llm=云端模型；claude/codex=本机 CLI 无头模式（继承本地全部技能/工具/MCP 配置）
  const [askEngine, setAskEngine] = useState<'llm' | 'claude' | 'codex'>('llm')
  const [agentCwd, setAgentCwd] = useState('')
  const askEngineRef = useRef<'llm' | 'claude' | 'codex'>('llm'); askEngineRef.current = askEngine
  const agentCwdRef = useRef(''); agentCwdRef.current = agentCwd
  // 本地 Agent 权限档位：default=走岛内/飞书审批；edits=自动接受编辑；bypass=完全允许
  const [agentPermission, setAgentPermission] = useState<AgentPermissionMode>('default')
  const agentPermissionRef = useRef<AgentPermissionMode>('default'); agentPermissionRef.current = agentPermission
  /** 本机 Agent 型号（空=CLI 配置默认） */
  const [agentModel, setAgentModel] = useState('')
  const agentModelRef = useRef(''); agentModelRef.current = agentModel
  /** 跟随工作台当前项目：切换项目时自动把本机 Agent 的工作目录带过去 */
  const [agentFollowProject, setAgentFollowProject] = useState(false)
  // 本地 Agent 可用的斜杠命令/技能（跟随引擎与工作目录）
  const [agentSlash, setAgentSlash] = useState<AgentSlashItem[]>([])
  useEffect(() => {
    if (askEngine === 'llm') { setAgentSlash([]); return }
    let alive = true
    const timer = setTimeout(() => {
      void island.agentSlashList(askEngine, agentCwd).then((r) => {
        if (alive && r.ok) setAgentSlash(r.items || [])
      }).catch(() => { /* 扫描失败不影响问答 */ })
    }, 150)
    return () => { alive = false; clearTimeout(timer) }
  }, [askEngine, agentCwd])
  // Markdown 工作台：id=null 为草稿(保存时新建便签)，否则回写该便签
  const [studio, setStudio] = useState<{ id: number | null; title: string; md: string } | null>(null)
  // 便签全屏浮层（阅读/闪卡/放映/海报）打开时，窗口必须保持可点击
  const [notesOverlay, setNotesOverlay] = useState(false)
  const [shortcutsOverlay, setShortcutsOverlay] = useState(false)
  // 主题设计器 + 用户自定义主题
  const [customThemes, setCustomThemes] = useState<ThemeDef[]>([])
  const [themeDesignerOpen, setThemeDesignerOpen] = useState(false)
  // 二次编辑自定义主题：非空 = 设计器处于"编辑该 key"模式（保存原地更新而非新建）
  const [themeEditKey, setThemeEditKey] = useState<string | null>(null)
  const [calcOpen, setCalcOpen] = useState(false)
  const [calcSheet, setCalcSheet] = useState('# 工程计算 · 变量可跨行引用\nr = 0.05\narea = PI * r**2\ncToK(90)\navg(23, 25, 27)')
  // 多仓库仪表盘：钉的本地仓库 + GitHub Token（本机加密存储）
  const [repos, setRepos] = useState<{ path: string }[]>([])
  const [githubToken, setGithubToken] = useState('')
  const [repoBookmarks, setRepoBookmarks] = useState<GitHubRepo[]>([])
  // R8 终端联动：git 脉冲（cwd 的仓库卡片重查）/ 仓库定位高亮 / 迷你条终端池快照
  const [repoGitPulse, setRepoGitPulse] = useState<{ path: string; n: number } | null>(null)
  const [repoFocus, setRepoFocus] = useState<{ path: string; n: number } | null>(null)
  const gitPulseLastRef = useRef(new Map<string, number>())
  const [termAmbient, setTermAmbient] = useState(() => terminalAmbientSnapshot())
  // ⚡ 快捷指令：首装播种预置；有存档则整体覆盖（删除即真删，「恢复预置」可找回）
  const [shortcuts, setShortcuts] = useState<ShortcutDef[]>(PRESET_SHORTCUTS)
  const [shortcutRunId, setShortcutRunId] = useState<string | null>(null)
  // 自动任务同一 tick 可能命中多条：排队执行，不能只保留最后一条
  const shortcutQueueRef = useRef<string[]>([])
  const shortcutJumpRef = useRef<'ask' | 'term' | null>(null)
  const shortcutRunIdRef = useRef<string | null>(null); shortcutRunIdRef.current = shortcutRunId
  const noteSeq = useRef(0)
  useEffect(() => {
    if (shortcutRunId || !shortcutQueueRef.current.length) return
    const next = shortcutQueueRef.current.shift()
    if (next) { shortcutRunIdRef.current = next; setShortcutRunId(next) }
  }, [shortcutRunId])
  const [automations, setAutomations] = useState<AutomationRule[]>([])
  // 学习中心：SRS 复习状态 + 技术雷达
  const [learnOpen, setLearnOpen] = useState(false)
  const [srsState, setSrsState] = useState<Record<number, SrsCard>>({})
  const [radar, setRadar] = useState<RadarItem[]>([])
  // 剪贴板 AI 聚类：id → 组名（仅内存）
  const [clipGroups, setClipGroups] = useState<Record<number, string>>({})
  const [clipClustering, setClipClustering] = useState(false)
  // 智能截图问 AI（全局热键 Ctrl+Alt+S 框选后弹出）
  const [shotImg, setShotImg] = useState<string | null>(null)
  // 截图工坊：截图目标由主进程随结果回传，不依赖取消后可能残留的渲染层 ref。
  const [shotStudio, setShotStudio] = useState<string | null>(null)
  const [shotStudioMode, setShotStudioMode] = useState<'image' | 'record'>('image')
  // 循环分区：可视化编排工作台（读写 rules.json）；nav 指定打开时落在哪个分组
  const [superStudioOpen, setSuperStudioOpen] = useState(false)
  const [superStudioNav, setSuperStudioNav] = useState<StudioNav>('rules')
  // 全岛入口（命令面板「AI 编排：说出需求…」）：打开 Studio 时直达 AI 编排面板；关闭即复位
  const [superStudioAi, setSuperStudioAi] = useState(false)
  // R4 终端「转 AI 编排」：把失败现场文本预填进 AI 编排面板需求框（打开即预填，用户可改写）
  const [superStudioReq, setSuperStudioReq] = useState<string | undefined>(undefined)
  // 诊断 → 修订：从运行追踪/规则建议一键进入该规则的修订态（问题描述预填诊断建议）
  const [superStudioRevise, setSuperStudioRevise] = useState<string | undefined>(undefined)
  const [superStudioProblem, setSuperStudioProblem] = useState<string | undefined>(undefined)
  const [studioSeed, setStudioSeed] = useState<ChainSeed>()
  /** WP-17：从队列条跳转到循环分区时聚焦的 ask 卡（短暂高亮） */
  const [focusCardId, setFocusCardId] = useState<string | null>(null)
  // 迷你条动态内容池：AI 每 10 分钟刷新 + GitHub 热门（内存态，重启重新拉）
  const [aiPools, setAiPools] = useState<Record<string, string[]>>({})
  const [ghItems, setGhItems] = useState<string[]>([])
  const [askSuggestionCursor, setAskSuggestionCursor] = useState(() => Math.floor(Math.random() * 997))
  // 问答历史会话（归档）
  const [askSessions, setAskSessions] = useState<AskSession[]>([])
  const [activeAskBranch, setActiveAskBranch] = useState<AskBranchMeta>(() => newAskBranch())
  // 项目工作台：资讯、待办和快捷执行共享项目、运行记录与成果物
  const [workbenchProjects, setWorkbenchProjects] = useState<WorkbenchProject[]>([])
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null)
  const [workflowRuns, setWorkflowRuns] = useState<WorkflowRun[]>([])
  const [workArtifacts, setWorkArtifacts] = useState<WorkArtifact[]>([])

  // 设置
  const [settings, setSettings] = useState<SettingsFlags>({
    autostart: true, multiMonitor: false, sound: true, silentBg: false, autoConnect: true, largeSize: false,
    claudeCli: true, claudeApp: true, codexCli: true, codexApp: true, clipWatch: true, ambientBar: false, ambientRemindMaster: true, meetingDnd: false,
    ruleMorning: false, ruleEvening: false, rulePomoCapsule: false, ruleMeetingNote: false, desktopWidget: false
  })
  // 智能勿扰：主进程会议检测态
  const [meetingActive, setMeetingActive] = useState(false)
  // 飞书日历：CalDAV（官方支持，主通道）或 ICS 订阅（备选）+ 解析所得会议 + 剪贴板历史（仅内存）
  const [icsUrl, setIcsUrl] = useState('')
  const [caldav, setCaldav] = useState({ server: '', username: '', password: '' })
  const [calMsg, setCalMsg] = useState('')
  const [meetings, setMeetings] = useState<CalendarEvent[]>([])
  const [clips, setClips] = useState<ClipItem[]>([])
  // 复盘：Agent 活动流水（易逝快照 → 当天可复盘）+ 已生成的复盘/周报（键 d:/w: 前缀）
  const [activityLog, setActivityLog] = useState<ActivityEntry[]>([])
  const [reviews, setReviews] = useState<Record<string, string>>({})
  // 验收台：会话结束时留档的计划/改动/回复/轨迹（人工处置状态随记录持久化）
  const [acceptance, setAcceptance] = useState<AcceptanceRecord[]>([])
  // Tab 栏横滑：隐藏滚动条，用边缘渐隐暗示两侧还有可滑内容
  const [tabFade, setTabFade] = useState<{ l: boolean; r: boolean }>({ l: false, r: false })
  // 灵动岛整体宽度（标准模式面板宽，380–880）
  const [islandWidth, setIslandWidth] = useState(468)
  // 全屏模式：窗口 + 面板铺满当前显示器
  const [fullscreen, setFullscreen] = useState(false)
  // 界面字体与缩放（清晰度：透明窗口无亚像素渲染，缩放+换字体可显著改善）
  const [fontChoice, setFontChoice] = useState('default')
  const [uiZoom, setUiZoom] = useState(1)
  // 底部倒角：面板与迷你条共用一档（迷你条自动钳到 ≤18）；0=直角
  const [cornerR, setCornerR] = useState(6)
  // 按通知类型的声效映射（等待回复/一般审批/危险审批/待办会议）
  const [soundMap, setSoundMap] = useState<SoundMap>(DEFAULT_SOUND_MAP)
  const [soundPickerOpen, setSoundPickerOpen] = useState(false)
  const [monitorPreviewOpen, setMonitorPreviewOpen] = useState(false)
  const [activeMonitor, setActiveMonitor] = useState(1)
  // 真实显示器列表（设置页选择用；展开预览时刷新）
  const [displays, setDisplays] = useState<DisplayInfo[]>([])
  useEffect(() => { island.getDisplays().then(setDisplays).catch(() => { /* 忽略 */ }) }, [])
  const [llm, setLlm] = useState<LlmState>({
    open: false, ...DEFAULT_LLM_SETTINGS, testStatus: 'idle', testMsg: ''
  })

  const llmRef = useRef(llm)
  llmRef.current = llm
  const threadsRef = useRef(threads)
  threadsRef.current = threads
  const quotesRef = useRef(quotes)
  quotesRef.current = quotes
  const activeAskBranchRef = useRef(activeAskBranch)
  activeAskBranchRef.current = activeAskBranch
  // 自动化规则用：始终读到最新的 reviews / 复盘素材，避免闭包陈旧
  const reviewsRef = useRef(reviews)
  reviewsRef.current = reviews
  const factsRef = useRef({ todos, activityLog })
  factsRef.current = { todos, activityLog }
  const waitStartRef = useRef<Record<string, number>>({})
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const jumpTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const lastIgnore = useRef<boolean>(true)
  // 渲染层最近一次真正发出的穿透指令：主进程会直接改穿透，去抖缓存必须能被展开/覆盖层重同步
  const lastSentIgnoreRef = useRef<{ v: boolean; at: number }>({ v: true, at: -1e9 })
  const tabBarRef = useRef<HTMLDivElement>(null)

  // 托盘"展开灵动岛"
  useEffect(() => island.onReveal(() => setRevealed(true)), [])

  const hydrated = useRef(false)
  useEffect(() => {
    island.getRuntimeInfo().then(setRuntimeInfo).catch(() => setRuntimeInfo(null))
    const offUpdate = island.onUpdateState(setUpdateState)
    const offAudit = island.onApprovalAudit((entry) => setApprovalAudit((list) => [entry, ...list].slice(0, 100)))
    island.getSnapshot().then((next) => { setSnap(next); setBridgeConnected(true) }).catch(() => setBridgeConnected(false))
    const off = island.onSnapshot((next) => { setSnap(next); setBridgeConnected(true) })
    // 循环分区：首帧拉取 + 订阅推送（主进程懒启动，未启用时拿到的是空快照+探测结果）
    island.superSnapshot().then(setSuperSnap).catch(() => {})
    const offSuper = island.onSuperSnapshot(setSuperSnap)
    // WP-2/4：主进程改验证门配置/预算/冻结时同步渲染层 superCfg（saveState 持久化）
    const offSuperSettings = island.onSuperSettings((patch) => {
      setSuperCfg((v) => {
        const next = { ...v }
        if (patch.verifyConfigs !== undefined) next.verifyConfigs = patch.verifyConfigs
        if (patch.ruleSettings !== undefined) next.ruleSettings = patch.ruleSettings
        if (patch.trustEntries !== undefined) next.trust = Object.fromEntries(Object.entries(patch.trustEntries).map(([rule, entry]) => [rule, entry.level]))
        if (patch.budget !== undefined) next.budget = patch.budget
        if (patch.freeze !== undefined) next.freeze = (patch.freeze ?? undefined) as SuperAgentSettings['freeze']
        if (patch.tripped !== undefined && next.budget) next.budget = { ...next.budget, tripped: patch.tripped ?? undefined }
        return next
      })
    })
    // 载入持久化配置
    island.loadState().then((s) => {
      // 只水合一次：React StrictMode(dev) 会双调用本 effect，之前的"前插合并"会导致每次重启待办翻倍
      if (hydrated.current) return
      hydrated.current = true
      if (s) {
        const hydratedLlm = s.llm ? migrateProviderSettings(s.llm) : DEFAULT_LLM_SETTINGS
        if (s.settings) setSettings((v) => ({ ...v, ...(s.settings as Partial<SettingsFlags>) }))
        if (s.soundMap && typeof s.soundMap === 'object') setSoundMap((v) => ({ ...v, ...(s.soundMap as Partial<SoundMap>) }))
        if (typeof s.activeMonitor === 'number') setActiveMonitor(s.activeMonitor)
        // 覆盖（不是合并）：启动水合时持久化数据是唯一真源
        if (Array.isArray(s.todos)) {
          // 与便签同样：逐条归一化 + 保证 id 唯一（脏数据会让整个待办页渲染崩溃）
          const now0 = Date.now()
          const list = s.todos.map((raw) => normalizeTodo(raw, 0, now0)).filter((t): t is TodoItem => !!t)
          const seen = new Set<number>()
          let next = list.reduce((m, t) => Math.max(m, t.id), 0) + 1
          for (const t of list) {
            if (seen.has(t.id)) t.id = next++
            seen.add(t.id)
          }
          setTodos(list)
        }
        if (typeof s.theme === 'string') setTheme(s.theme)
        if (Array.isArray(s.customThemes)) setCustomThemes(s.customThemes as ThemeDef[])
        if (typeof s.calcSheet === 'string') setCalcSheet(s.calcSheet)
        if (Array.isArray(s.repos)) setRepos(s.repos as { path: string }[])
        if (typeof s.githubToken === 'string') setGithubToken(s.githubToken)
        if (Array.isArray(s.repoBookmarks)) setRepoBookmarks(s.repoBookmarks as GitHubRepo[])
        if (Array.isArray(s.shortcuts)) setShortcuts(normalizeShortcuts(s.shortcuts))
        if (s.approvalPolicy && typeof s.approvalPolicy === 'object') setApprovalPolicy(s.approvalPolicy as ApprovalPolicy)
        if (s.superAgent && typeof s.superAgent === 'object') setSuperCfg((v) => ({ ...v, ...(s.superAgent as Partial<SuperAgentSettings>) }))
        if (s.verificationRules && typeof s.verificationRules === 'object') setVerificationRules(s.verificationRules as VerificationRules)
        if (s.acceptanceGate && typeof s.acceptanceGate === 'object') setAcceptanceGate(s.acceptanceGate as AcceptanceGate)
        if (Array.isArray(s.automations)) setAutomations(normalizeAutomationRules(s.automations))
        if (s.askEngine === 'llm' || s.askEngine === 'claude' || s.askEngine === 'codex') setAskEngine(s.askEngine)
        if (typeof s.agentCwd === 'string') setAgentCwd(s.agentCwd)
        if (s.agentPermission === 'default' || s.agentPermission === 'edits' || s.agentPermission === 'bypass') setAgentPermission(s.agentPermission)
        if (s.agentFollowProject === true) setAgentFollowProject(true)
        if (typeof s.agentModel === 'string') setAgentModel(s.agentModel)
        if (s.srsState && typeof s.srsState === 'object') setSrsState(s.srsState as Record<number, SrsCard>)
        if (Array.isArray(s.radar)) setRadar(s.radar as RadarItem[])
        setEmbedConfig(migrateEmbeddingSettings(s.embeddingConfig, s.embedModel, hydratedLlm))
        if (Array.isArray(s.askThread)) {
          const askThread = sanitizeChatMessages(s.askThread)
          setThreads((th) => ({ ...th, ask: askThread }))
          // 旧版只有 askThread、没有活动分支元数据：首次升级时从首问生成稳定根分支标题。
          if (!s.activeAskBranch) setActiveAskBranch({ ...newAskBranch(conversationTitle(askThread)), createdAt: askThread[0]?.ts || Date.now() })
        }
        if (Array.isArray(s.askSessions)) setAskSessions((s.askSessions as AskSession[]).filter((x) => x && typeof x.id === 'string').map((x) => ({ ...x, title: typeof x.title === 'string' ? x.title : '会话', msgs: sanitizeChatMessages(x.msgs) })))
        if (s.activeAskBranch && typeof s.activeAskBranch === 'object') setActiveAskBranch((v) => ({ ...v, ...(s.activeAskBranch as Partial<AskBranchMeta>) }))
        const migratedProjects = migrateProjects(s)
        setWorkbenchProjects(migratedProjects)
        if (typeof s.activeProjectId === 'string' && migratedProjects.some((p) => p.id === s.activeProjectId)) setActiveProjectId(s.activeProjectId)
        if (Array.isArray(s.workflowRuns)) setWorkflowRuns((s.workflowRuns as WorkflowRun[]).slice(0, 100))
        if (Array.isArray(s.workArtifacts)) setWorkArtifacts((s.workArtifacts as WorkArtifact[]).slice(0, 100))
        if (Array.isArray(s.quickPrompts) && s.quickPrompts.length) { const qp = sanitizeQuickPrompts(s.quickPrompts); if (qp.length) setQuickPrompts(qp) }
        if (typeof s.icsUrl === 'string') setIcsUrl(s.icsUrl)
        if (s.caldav && typeof s.caldav === 'object') setCaldav((v) => ({ ...v, ...(s.caldav as typeof v) }))
        if (Array.isArray(s.notes)) {
          // 旧数据/手改配置可能缺字段：逐条归一化，并保证 id 唯一（曾因一条脏数据整页便签渲染崩溃）
          const now0 = Date.now()
          const list = s.notes.map((raw) => normalizeNote(raw, 0, now0)).filter((n): n is StickyNote => !!n)
          const seen = new Set<number>()
          let next = list.reduce((m, n) => Math.max(m, n.id), 0) + 1
          for (const n of list) {
            if (!Number.isFinite(n.id) || seen.has(n.id)) n.id = next++
            seen.add(n.id)
          }
          setNotes(list)
        }
        if (s.barCfg && typeof s.barCfg === 'object') setBarCfg((v) => ({ ...v, ...(s.barCfg as Partial<BarConfig>) }))
        // 资讯：持久化的源与预设合并（保留用户启停/自定义源，补上新增预设）
        if (Array.isArray(s.feedSources)) {
          const saved = s.feedSources as FeedSource[]
          const merged = [...saved, ...PRESET_FEEDS.filter((pf) => !saved.some((x) => x.id === pf.id))]
          // 首次升级时补上默认 X 长文源（宝玉 @dotey，FxTwitter 全文 RSS）；用户清空后会保留空条目，不再强行加回
          if (!merged.some((x) => x.id === 'x-long')) merged.unshift(DEFAULT_X_LONG_FEED)
          setFeedSources(merged)
        }
        if (Array.isArray(s.feedItems)) setFeedItems(s.feedItems as FeedItem[])
        if (Array.isArray(s.feedHidden)) setFeedHidden(s.feedHidden as string[])
        if (typeof s.feedAiEnrich === 'boolean') setFeedAiEnrich(s.feedAiEnrich)
        if (Array.isArray(s.clipFavs)) setClips(s.clipFavs as ClipItem[])
        if (Array.isArray(s.activityLog)) setActivityLog(s.activityLog as ActivityEntry[])
        if (Array.isArray(s.acceptance)) setAcceptance((s.acceptance as AcceptanceRecord[]).slice(0, 60))
        if (s.reviews && typeof s.reviews === 'object') setReviews(s.reviews as Record<string, string>)
        if (s.pomoDone && typeof s.pomoDone === 'object') setPomoDone(s.pomoDone as Record<string, number>)
        if (s.pomo && typeof s.pomo === 'object' && (s.pomo as PomoState).endsAt > Date.now()) setPomo(s.pomo as PomoState)
        if (typeof s.feedInterests === 'string' && s.feedInterests.trim()) setFeedInterests(s.feedInterests)
        if (typeof s.feedMinScore === 'number') setFeedMinScore(Math.max(0, Math.min(90, s.feedMinScore)))
        if (s.feedDailies && typeof s.feedDailies === 'object') setFeedDailies(s.feedDailies as Record<string, string>)
        if (Array.isArray(s.newsWatches)) setNewsWatches((s.newsWatches as NewsWatch[]).slice(0, 50))
        if (typeof s.islandWidth === 'number') setIslandWidth(Math.max(380, Math.min(880, s.islandWidth)))
        if (typeof s.fullscreen === 'boolean') setFullscreen(s.fullscreen)
        if (typeof s.fontChoice === 'string') setFontChoice(s.fontChoice)
        if (typeof s.uiZoom === 'number') setUiZoom(Math.max(0.9, Math.min(1.3, s.uiZoom)))
        if (typeof s.cornerR === 'number') setCornerR(Math.max(0, Math.min(28, s.cornerR)))
        if (s.llm) setLlm((v) => ({ ...v, ...hydratedLlm, open: false, testStatus: 'idle', testMsg: '' }))
      }
      // 权威同步一次多屏偏好：主进程默认 follow=true，与渲染层默认 multiMonitor=false 不一致，
      // 以水合后的持久化值为准纠正岛所在屏（修复"设置显示固定主屏、实际岛却跟鼠标跳屏"）
      island.reposition({
        follow: (s?.settings as Partial<SettingsFlags> | undefined)?.multiMonitor ?? false,
        monitorIndex: (typeof s?.activeMonitor === 'number' ? s.activeMonitor : 1) - 1
      })
    })
    return () => { off(); offUpdate(); offAudit(); offSuper(); offSuperSettings() }
  }, [])

  const agents: AgentVM[] = useMemo(() => snap.agents.map((a) => ({ ...a })), [snap])
  const activeProject = useMemo(() => workbenchProjects.find((p) => p.id === activeProjectId), [workbenchProjects, activeProjectId])
  useEffect(() => {
    if (agentFollowProject && activeProject?.repoPath) setAgentCwd(activeProject.repoPath)
  }, [agentFollowProject, activeProject?.id, activeProject?.repoPath])
  // 验收规则可配置的项目名：工作台项目 + 留档记录里出现过的仓库
  const knownProjects = useMemo(
    () => [...new Set([...workbenchProjects.map((p) => p.name), ...acceptance.map((r) => r.proj)])].filter(Boolean).sort(),
    [workbenchProjects, acceptance]
  )

  const createWorkbenchProject = useCallback((name: string, repoPath = ''): void => {
    const existing = workbenchProjects.find((p) => p.name.trim().toLowerCase() === name.trim().toLowerCase() || (!!repoPath.trim() && p.repoPath?.toLowerCase() === repoPath.trim().toLowerCase()))
    if (existing) {
      setActiveProjectId(existing.id)
      return
    }
    const project = newProject(name, repoPath, workbenchProjects.length)
    setWorkbenchProjects((list) => [...list, project])
    setActiveProjectId(project.id)
  }, [workbenchProjects])

  const selectWorkbenchProject = useCallback((id: string | null): void => {
    setActiveProjectId(id)
  }, [])

  const recordWorkflowRun = useCallback((run: WorkflowRun): void => {
    setWorkflowRuns((list) => [run, ...list.filter((x) => x.id !== run.id)].slice(0, 100))
    if (run.summary) {
      const artifact: WorkArtifact = {
        id: `artifact-${run.id}`,
        projectId: run.projectId,
        source: 'workflow',
        sourceId: run.id,
        kind: 'run-log',
        title: `${run.shortcutName} · ${run.status === 'succeeded' ? '执行完成' : '执行异常'}`,
        content: run.summary || '',
        createdAt: run.finishedAt || Date.now()
      }
      setWorkArtifacts((list) => [artifact, ...list].slice(0, 100))
    }
  }, [])

  const pending = useMemo(() => agents.filter((a) => a.status === 'needs_approval'), [agents])
  // WP-18 循环审批静默档：quiet 下带 loopRun 的会话审批/计划卡照常进决策队列与分区卡片（仍需你拍板），
  // 但不驱动注意态——不响铃不弹岛不 urgent（与主进程 store.on 的静默分支同一判定函数）
  const pendingLoud = useMemo(
    () => (superCfg.loopApproval === 'quiet' ? pending.filter((a) => !loopApprovalSilent(a.loopRun, 'quiet', 'approval')) : pending),
    [pending, superCfg.loopApproval]
  )
  const hasPending = pendingLoud.length > 0
  // 等待你回复（Agent 反问/需补充信息）—— 也算"需要处理"，同样弹出+响铃
  const waiting = useMemo(() => agents.filter((a) => a.status === 'waiting'), [agents])
  const hasWaiting = waiting.length > 0
  const attentionCount = pending.length + waiting.length

  // 复盘骨架数据：Agent 快照易逝（done 3min 自动隐藏），在此把出现过的会话增量落进活动流水。
  // 按会话 id 去重、仅在展示/事实字段变化时更新，避免快照心跳造成无谓重渲染。
  useEffect(() => {
    if (!snap.agents.length) return
    setActivityLog((prev) => {
      const map = new Map(prev.map((e) => [e.id, e]))
      let changed = false
      for (const a of snap.agents) {
        if (!a.proj) continue
        const cur = map.get(a.id)
        const s = a.summary
        const next: ActivityEntry = {
          id: a.id,
          ts: cur?.ts || a.startedAt || Date.now(),
          updatedAt: Date.now(),
          tool: a.tool || cur?.tool || 'Agent',
          proj: a.proj,
          detail: a.detail || cur?.detail || '',
          files: s?.files ?? cur?.files,
          added: s?.added ?? cur?.added,
          removed: s?.removed ?? cur?.removed,
          commit: s?.commit ?? cur?.commit
        }
        if (!cur || cur.detail !== next.detail || cur.tool !== next.tool || cur.files !== next.files || cur.added !== next.added || cur.removed !== next.removed || cur.commit !== next.commit) {
          map.set(a.id, next)
          changed = true
        }
      }
      if (!changed) return prev
      return [...map.values()].sort((x, y) => y.ts - x.ts).slice(0, 300)
    })
  }, [snap])

  // 复盘联动：循环分区（Super-Agent）已完成的轮次也进活动流水——后台循环干了什么、花了多少，
  // 复盘时和前台会话一样能看到。key=loop:<runId> 去重，仅摘要/用量变化时更新。
  useEffect(() => {
    if (!hydrated.current || !superSnap?.history.length) return
    setActivityLog((prev) => {
      const map = new Map(prev.map((e) => [e.id, e]))
      let changed = false
      for (const h of superSnap.history) {
        if (h.outcome === 'cancelled') continue // 取消的轮次复盘价值低，不占流水
        // provider 参与 key：不同中台的同号轮次是两条独立历史
        const id = `loop:${h.provider}:${h.runId}`
        const cur = map.get(id)
        const detail = `${h.summary || (h.outcome === 'nothing' ? '没事可做' : '已完成')}${h.tokens !== null || h.costUsd !== null ? `（${h.tokens !== null ? `${h.tokens} tokens` : '未报用量'}${h.costUsd !== null ? ` · $${h.costUsd.toFixed(2)}` : ''}）` : ''}`
        if (cur?.detail === detail) continue
        map.set(id, {
          id,
          ts: h.finishedAt || cur?.ts || Date.now(),
          updatedAt: Date.now(),
          tool: `循环 · ${h.agent || 'Agent'}`,
          proj: h.rule,
          detail
        })
        changed = true
      }
      if (!changed) return prev
      return [...map.values()].sort((x, y) => y.ts - x.ts).slice(0, 300)
    })
  }, [superSnap])

  // 验收留档：会话从快照消失（SessionEnd / Codex 空闲回收 / done 清扫）时，
  // 用最后看到的现场落账——计划、最后回复、git 文件清单、活动轨迹都随即销毁，事后再也补不回来。
  const seenAgents = useRef<Map<string, AgentVM>>(new Map())
  useEffect(() => {
    const prev = seenAgents.current
    const next = new Map(snap.agents.map((a) => [a.id, a]))
    const ended = [...prev.values()].filter((a) => !next.has(a.id))
    seenAgents.current = next
    const fresh = ended.filter(shouldArchive)
    if (fresh.length === 0) return
    setAcceptance((list) => {
      const existing = new Map(list.map((r) => [r.id, r]))
      // 同一会话续跑（补验证）后再次结束：并进原记录，保留原始计划与改动
      const next = fresh.map((a) => {
        const prevRecord = existing.get(a.id)
        return prevRecord ? mergeFollowup(prevRecord, a) : archiveFromAgent(a)
      })
      const ids = new Set(fresh.map((a) => a.id))
      return [...next, ...list.filter((r) => !ids.has(r.id))].slice(0, 60)
    })
  }, [snap])

  // Tab 栏溢出探测：据当前滚动位置决定左右渐隐（隐藏滚动条后靠此暗示可横滑）
  const measureTabs = useCallback((): void => {
    const el = tabBarRef.current
    if (!el) return
    const l = el.scrollLeft > 2
    const r = el.scrollLeft + el.clientWidth < el.scrollWidth - 2
    setTabFade((p) => (p.l === l && p.r === r ? p : { l, r }))
  }, [])
  useEffect(() => {
    measureTabs()
    const on = (): void => measureTabs()
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [measureTabs, islandWidth, tab, settings.largeSize, fullscreen, revealed])

  const focusActive = focusUntil > 0 && now < focusUntil
  const focusRemaining = focusActive ? Math.max(0, Math.ceil((focusUntil - now) / 1000)) : 0
  const focusMMSS = `${String(Math.floor(focusRemaining / 60)).padStart(2, '0')}:${String(focusRemaining % 60).padStart(2, '0')}`
  // 番茄钟专注阶段同样静默通知（与专注模式一致）
  const pomoWorking = pomo.phase === 'work' && now < pomo.endsAt
  const pomoMMSS = fmtMMSS(remainSecs(pomo, now))
  // 智能勿扰：会议检测 + 用户开关 → 最终勿扰态（静默弹窗与提示音，同专注）
  const dndActive = settings.meetingDnd && meetingActive
  // 统一静默：会议勿扰 / 场景勿扰 / 专注模式 / 番茄工作期都不该被到期待办和会议提醒弹岛+响铃
  const quietNow = dndActive || ambientScene === 'dnd' || focusActive || pomoWorking

  const hasDueTodo = dueCount > 0
  // 循环分区派生：待拍板的 ask 卡片数（角标/迷你条）。Tab 常显：未装中台时分区内部显示安装引导
  // （v0.8.0 曾做"检测到才显示"，发布日用户反馈主打功能不可见——功能入口不能藏）
  const superAskCount = useMemo(() => (superSnap?.decisions.filter((d) => d.kind === 'ask').length) || 0, [superSnap])
  // WP-17 统一「需要你」决策队列：前台审批/计划/等待与循环 ask 合流（notice 永不进入）
  const decisionQueue = useMemo<DecisionQueueItem[]>(() => buildDecisionQueue({
    pending: pending.map((a) => ({ requestId: a.requestId, id: a.id, command: a.command, isPlan: a.isPlan, proj: a.proj })),
    waiting: waiting.map((w) => ({ id: w.id, command: w.command, proj: w.proj })),
    asks: (superSnap?.decisions || []).filter((d) => d.kind === 'ask').map((d) => ({
      id: d.id, provider: d.provider, cardId: d.cardId, title: d.title, rule: d.rule, lane: d.lane, createdAt: d.createdAt
    })),
    now
  }), [pending, waiting, superSnap, now])
  const queueHint = useMemo(() => queueBacklogHint(decisionQueue), [decisionQueue])
  const needsYouCount = decisionQueue.length
  // 全屏滚动容器补偿（回归：scripts/probe-fullscreen-terminal.mjs）：全屏 maxHeight 曾是固定
  // calc(100vh - 130px)，而队列条可见时顶栏实际多出它的高度（2 条 ask 实测 77px，3 条/展开更多），
  // 滚动容器底部越出屏幕（2560×1440 实测越出 85px，队列越长裁越多）。这里包一层 wrapper 实测
  // 队列条真实高度（ref 回调同步量首帧 + ResizeObserver 跟随展开/收起），偏移 = 149 + ceil(条高)：
  // 149 = 静态顶栏 116 + 条下间隙 6 + 容器 padding 出头 18 + 底部留白 ≥8（ceil 保证不留 <8px）；
  // 队列空时偏移 140（静态顶栏 116 + 18 + 8，旧 130 实测越出 2px）。
  const queueBarRef = useRef<HTMLDivElement | null>(null)
  const [queueBarPx, setQueueBarPx] = useState(0)
  const measureQueueBar = useCallback((el: HTMLDivElement | null) => {
    queueBarRef.current = el
    setQueueBarPx(el && decisionQueue.length ? Math.ceil(el.getBoundingClientRect().height) : 0)
  }, [decisionQueue.length])
  useEffect(() => {
    const el = queueBarRef.current
    if (!el || !decisionQueue.length) return
    const ro = new ResizeObserver(() => setQueueBarPx(Math.ceil(el.getBoundingClientRect().height)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [decisionQueue.length])
  // WP-18：quiet 的前台审批/计划卡在队列里各占一条（每条 pending 恰好产出一项），
  // 迷你条「需要你」的 urgent 计数要把这部分扣掉，否则静默档下仍会 urgent
  const needsYouLoud = needsYouCount - (pending.length - pendingLoud.length)
  // ===== 迷你条情境优先级引擎（M1，spec docs/ambient-bar-upgrade-spec.md §4）=====
  // P0 必知（审批/等待/循环待拍板/15min 日程/到期待办/警示）> P1 活动脉搏 > P2 专注 > P3 下一步待办 > P4 轮播兜底。
  // 数据源全部复用既有（审批/needsYouLoud 事件驱动、termAmbient 5s 轮询、superSnap 推送）；纯函数每次渲染重算，
  // 情境（勿扰/守夜/空闲收纳）随既有 5s 节拍刷新——零新增轮询。番茄/专注倒计时的走字在 AmbientBar 内 ref 直改。
  const ambientTodos = useMemo(() => todos.filter((t) => !t.done && !t.archived), [todos])
  const todosDoneToday = useMemo(() => {
    const d = new Date()
    const t0 = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
    return todos.filter((t) => t.done && !t.archived && (t.doneAt || 0) >= t0).length
  }, [todos])
  useEffect(() => {
    // 「换一件」的排除项被完成/删除后自动复位
    if (ambientTodoExclude != null && !ambientTodos.some((t) => t.id === ambientTodoExclude)) setAmbientTodoExclude(null)
  }, [ambientTodos, ambientTodoExclude])
  const ambientHour = new Date().getHours()
  const ambientStatus = deriveAmbientCard({
    now: Date.now(),
    // WP-18：迷你条 urgent 用 loud 口径（quiet 的循环审批卡不算「等待审批」，仍计入 needsYou 统一队列）
    pending: pendingLoud.length,
    pendingProject: pendingLoud[0]?.proj,
    waiting: waiting.length,
    waitingProject: waiting[0]?.proj,
    loopPending: needsYouLoud,
    frozen: !!superSnap?.freeze?.frozen,
    meetings,
    todos: ambientTodos,
    todoExcludeId: ambientTodoExclude,
    agents,
    // R8-10 终端池状态：有终端会话时迷你条可显示「终端执行中/断连」
    terminals: termAmbient.sessions > 0 ? termAmbient : undefined,
    superWork: superSnap?.work,
    superWarnings: superSnap?.warnings,
    snoozes: ambientSnoozes,
    restSuggest: { activeMs: workStartRef.current > 0 ? Date.now() - workStartRef.current : 0, masterOn: settings.ambientRemindMaster, lastAt: ambientLastReminders.rest },
    pomo: pomo.phase !== 'idle' ? pomo : null,
    focusRemainMs: focusActive ? focusUntil - Date.now() : null,
    situation: {
      dnd: dndActive || ambientScene === 'dnd',
      // 守夜时段固定 23:00–07:00（设置入口见 spec §9-6，本版未加配置面）
      night: ambientHour >= 23 || ambientHour < 7,
      scene: ambientScene === 'code' ? undefined : ambientScene,
      // 空闲 30 分钟收纳（Bartender 范式）：指针活跃由既有 mousemove 链路维护，随 5s 终端 tick 刷新
      idleMinutes: (Date.now() - ambientActiveRef.current) / 60000,
      forceStow: ambientStowUntil > Date.now()
    }
  })
  // R8-10 迷你条终端池快照轮询（仅迷你条启用时；5s 节拍足够，不给迷你条加常驻订阅）
  useEffect(() => {
    if (!settings.ambientBar) return
    const timer = setInterval(() => {
      if (isShownRef.current) return
      const next = terminalAmbientSnapshot()
      // 数值没变时保持同一引用，避免每 5s 打破 memo 引起整树重渲染
      setTermAmbient((prev) => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
    }, 5000)
    return () => clearInterval(timer)
  }, [settings.ambientBar])
  // Stage HUD 速报（spec §3.2 双档制）：termAmbient 5s 快照的 running→idle 下沿生成「命令完成」事件
  useEffect(() => {
    const prev = termAmbientPrevRef.current
    termAmbientPrevRef.current = { running: termAmbient.running }
    if (!settings.ambientBar || prev == null) return
    if (prev.running > 0 && termAmbient.running === 0) {
      const last = terminalSendLogSnapshot(1)[0]
      setAmbientHud({ text: last ? `命令完成 · ${last.command.slice(0, 40)}` : '终端命令完成', ok: true, at: Date.now() })
    }
  }, [termAmbient])
  // 完成庆祝（spec §3.3）：番茄**自然完成**（endsAt 已过才结束，非手动停止）→ 大档彩点扩散
  const pomoWasLiveRef = useRef(false)
  useEffect(() => {
    const live = pomo.phase !== 'idle' && (pomo.endsAt || 0) > Date.now()
    const was = pomoWasLiveRef.current
    pomoWasLiveRef.current = live
    if (was && !live && settings.ambientBar && pomo.phase === 'idle') {
      setAmbientCelebrate({ tier: 'big', at: Date.now() })
    }
  }, [pomo])
  // R8 已收录仓库路径的实时引用（脉冲匹配用；避免回调读到过期 repos）
  const reposListRef = useRef(repos)
  reposListRef.current = repos
  const matchRepoByCwd = useCallback((cwd: string): { path: string } | undefined => {
    const key = cwd.trim().replace(/[\\/]+$/, '').toLowerCase()
    if (!key) return undefined
    const under = (a: string, b: string): boolean => a === b || a.startsWith(b + '\\') || a.startsWith(b + '/')
    return reposListRef.current.find((r) => {
      const p = r.path.trim().replace(/[\\/]+$/, '').toLowerCase()
      // 路径边界：E:\work\app 不能匹配 E:\work\apps
      return !!p && (under(key, p) || under(p, key))
    })
  }, [])
  // R8-1 终端命令完成 → 仓库分区该 cwd 的 git 重查（同 cwd 8s 节流，命令连发不刷爆）
  const handleTerminalGitPulse = useCallback((cwd: string): void => {
    const now = Date.now()
    const key = cwd.trim().replace(/[\\/]+$/, '').toLowerCase()
    if (!key) return
    if (!terminalGitPulseDue(gitPulseLastRef.current.get(key), now, 8000)) return
    gitPulseLastRef.current.set(key, now)
    const hit = matchRepoByCwd(cwd)
    const pulsePath = (hit?.path || cwd).trim()
    setRepoGitPulse({ path: pulsePath, n: now })
    // Stage gitStale（spec §3.10）：命令完成后该仓库有未提交改动超 1 小时 → HUD 轻提示（每天 ≤1 次，总闸管辖）
    void island.gitStatus(pulsePath).then((s) => {
      if (!settings.ambientBar || !s?.ok || !s.dirty || s.dirty <= 0) return
      const staleMs = s.when ? Date.now() - Date.parse(s.when) : 0
      if (!(staleMs > 3_600_000)) return
      if (!shouldRemind('gitStale', ambientLastReminders.gitStale, Date.now(), settings.ambientRemindMaster)) return
      setAmbientLastReminders((m) => ({ ...m, gitStale: Date.now() }))
      setAmbientHud({ text: `${s.dirty} 个文件的改动还没提交 · 点击查看`, ok: false, at: Date.now(), target: 'repos' })
    }).catch(() => {})
  }, [matchRepoByCwd, settings.ambientBar, settings.ambientRemindMaster, ambientLastReminders])
  // 暂时收起：正在开会等场景，允许把"有待处理"的岛收回去；出现**新的**请求（签名变化）会重新弹出
  const [snoozeSig, setSnoozeSig] = useState('')
  // 手动收起后的到期待办静默窗：收起瞬间若 todos 状态还在更新（刚点完成），
  // attentionSig 会在下一帧变化，签名比对失效导致岛立即弹回。审批/等待不受影响，仍然立即弹出。
  const [todoSnoozeUntil, setTodoSnoozeUntil] = useState(0)
  const attentionSig = [
    ...pendingLoud.map((p) => p.requestId || p.id),
    ...waiting.map((w) => w.id),
    ...todos.filter((t) => !t.done && !t.archived && t.due && t.due <= now).map((t) => String(t.id))
  ].join('|')
  const snoozed = snoozeSig !== '' && snoozeSig === attentionSig
  const dueHeld = hasDueTodo && Date.now() < todoSnoozeUntil
  const forceAttention = (hasPending || hasWaiting || (hasDueTodo && !dueHeld)) && !focusActive && !pomoWorking && !dndActive && !snoozed

  const isShown = revealed || forceAttention || pinned
  const isShownRef = useRef(false); isShownRef.current = isShown
  useEffect(() => {
    if (!isShown) releasePanelKeyboardFocus()
  }, [isShown, releasePanelKeyboardFocus])
  // 飞书推送条件：开关开 + 用户没有主动展开/钉住岛（自动因审批展开不算"人在看"）。
  // 网关侧还有 10s 宽限：人在电脑前通常会在岛内直接批完，不会收到飞书打扰。
  const userOpenedIsland = revealed || pinned
  useEffect(() => { island.setIslandRevealed(userOpenedIsland) }, [userOpenedIsland])
  const attentionSigRef = useRef(''); attentionSigRef.current = attentionSig
  const todoSnoozeUntilRef = useRef(0); todoSnoozeUntilRef.current = todoSnoozeUntil
  // 关闭主题设计器时恢复已保存主题（设计器会实时改 :root，仅关闭浮层不会回滚）
  const resetThemePreview = useCallback((): void => {
    setThemeEditKey(null)
    applyThemeAny(theme, customThemes)
  }, [theme, customThemes])
  const snoozeNow = useCallback((): void => {
    probePush('collapse', { source: 'snooze' })
    if (hideTimer.current) { clearTimeout(hideTimer.current); hideTimer.current = undefined }
    releasePanelKeyboardFocus()
    setSnoozeSig(attentionSigRef.current)
    // 3 分钟内不再因"到期待办"把岛弹回（审批/等待仍会立即弹出）
    setTodoSnoozeUntil(Date.now() + 3 * 60_000)
    setPinned(false)
    setRevealed(false)
    revealedRef.current = false
    forcedRef.current = false
    pendingRef.current = false
    keyboardFocusRef.current = false
    suppressHoverRef.current = true
  }, [releasePanelKeyboardFocus])

  // 打开文件夹、网页、会议或外部终端前主动让位：完整面板收起，当前提醒静默到下一条新事件。
  // 主进程同时会临时取消 screen-saver 级置顶；这里同步 lastIgnore，避免下次唤出时缓存与真实窗口状态失步。
  useEffect(() => island.onExternalYield(() => {
    probePush('collapse', { source: 'external-yield' })
    const recordingWorkspaceOpen = !!document.querySelector('[data-recording-studio], [data-recording-compact]')
    releasePanelKeyboardFocus()
    setSnoozeSig(attentionSigRef.current)
    // 3 分钟内不再因"到期待办"把岛弹回（审批/等待仍会立即弹出）
    setTodoSnoozeUntil(Date.now() + 3 * 60_000)
    setPinned(false)
    setRevealed(false)
    setCapsuleOpen(false)
    setPaletteOpen(false)
    setBrainOpen(false)
    setKbOpen(false)
    setStudio(null)
    if (themeDesignerOpen) resetThemePreview()
    setThemeDesignerOpen(false)
    setCalcOpen(false)
    setLearnOpen(false)
    setShotImg(null)
    // 录制会话必须跨外部文件/网页/会议操作持续存在；让位只降低窗口层级，不能卸载录制器。
    if (!recordingWorkspaceOpen) setShotStudio(null)
    setDropActive(false)
    if (!recordingWorkspaceOpen) lastIgnore.current = true
  }), [releasePanelKeyboardFocus, themeDesignerOpen, resetThemePreview])

  // 供 mousemove 处理器读取的最新值（处理器只注册一次）
  const forcedRef = useRef(false); forcedRef.current = forceAttention || pinned
  const pinnedRef = useRef(false); pinnedRef.current = pinned
  const pendingRef = useRef(false); pendingRef.current = forceAttention
  const revealedRef = useRef(false); revealedRef.current = revealed
  // 全屏覆盖层（截图问AI / 闪念胶囊 / 命令面板）打开时，窗口必须保持可点击，
  // 否则 onMove 会把它翻回点击穿透 → 覆盖层收不到点击 = 界面"卡死"。
  const anyOverlay = capsuleOpen || paletteOpen || brainOpen || kbOpen || !!studio || themeDesignerOpen || calcOpen || learnOpen || !!shotImg || !!shotStudio || superStudioOpen || notesOverlay || shortcutsOverlay
  const overlayRef = useRef(false); overlayRef.current = anyOverlay
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  /** 用户主动收起后，指针还停在折叠条上时不要被 hover 立刻弹回；离开岛后解除。 */
  const suppressHoverRef = useRef(false)

  useEffect(() => {
    if (revealed || pinned || forceAttention) suppressHoverRef.current = false
  }, [revealed, pinned, forceAttention])

  // 把面板真实矩形交给主进程做兜底命中测试。渲染层 mousemove 仍是主路径，
  // 但面板刚出现/内容展开/鼠标未移动时，主进程也能在 80ms 内关闭点击穿透。
  useEffect(() => {
    let raf = 0
    const send = (): void => {
      // Stage（v1.5.2 修复）：迷你条面板打开时 rect 用「条身+peek/panel 联合矩形」——
      // 岛面板矩形在收起态无意义，主进程 80ms 兜底按「光标是否在 rect 内」决定穿透
      const hotRect = ambientHotzone && ambientHotzoneRect ? ambientHotzoneRect : panelRef.current?.getBoundingClientRect()
      island.setInteractiveRegion({
        open: isShown || anyOverlay || ambientHotzone,
        overlay: anyOverlay || ambientHotzone,
        rect: hotRect ? { x: hotRect.x, y: hotRect.y, width: hotRect.width, height: hotRect.height } : null
      })
    }
    const scheduleSend = (): void => {
      if (raf) cancelAnimationFrame(raf)
      raf = requestAnimationFrame(send)
    }
    send()
    const observer = new ResizeObserver(scheduleSend)
    if (panelRef.current) observer.observe(panelRef.current)
    window.addEventListener('resize', scheduleSend)
    return () => {
      if (raf) cancelAnimationFrame(raf)
      observer.disconnect()
      window.removeEventListener('resize', scheduleSend)
    }
  }, [isShown, anyOverlay, ambientHotzone, ambientHotzoneRect, tab, settings.largeSize, fullscreen])

  const holdPanelForTerminal = useCallback((): void => {
    if (!revealedRef.current) return
    keyboardFocusRef.current = true
    if (hideTimer.current) { clearTimeout(hideTimer.current); hideTimer.current = undefined }
  }, [])

  // 记录每个待审批请求的起始时间；同时清理已裁决的键（否则长会话下无限累积）
  useEffect(() => {
    const ws = waitStartRef.current
    const live = new Set<string>()
    pending.forEach((a) => {
      if (!a.requestId) return
      live.add(a.requestId)
      if (!ws[a.requestId]) ws[a.requestId] = Date.now()
    })
    for (const id of Object.keys(ws)) if (!live.has(id)) delete ws[id]
  }, [pending])
  const waitSecs = useMemo(() => {
    const out: Record<string, number> = {}
    pending.forEach((a) => {
      if (a.requestId && waitStartRef.current[a.requestId]) {
        out[a.requestId] = Math.floor((now - waitStartRef.current[a.requestId]) / 1000)
      }
    })
    return out
  }, [pending, now])

  // 展开的瞬间补一次 now：收起期间不逐秒重渲染，倒计时在打开后仍然准确
  useEffect(() => { if (isShown) setNow(Date.now()) }, [isShown])

  // 逐秒计时：仅在专注或有待处理时触发重渲染（避免 PRD §18 的 max-height 卡顿坑）
  useEffect(() => {
    const t = setInterval(() => {
      // 只在面板可见时才刷新秒表：收起时没有必要每秒重渲染整棵树
      if ((focusActive || hasPending) && isShown) setNow(Date.now())
      if (focusUntil > 0 && Date.now() >= focusUntil) {
        setFocusUntil(0)
        if (focusTodoId != null) {
          setTodos((l) => l.map((t) => (t.id === focusTodoId ? { ...t, spent: (t.spent || 0) + 25 } : t)))
          setFocusTodoId(null)
        }
        showToast(pendingLoud.length ? `专注结束 · 期间累积 ${pendingLoud.length} 个待处理请求` : '专注结束 · 期间无待处理请求')
      }
    }, 1000)
    return () => clearInterval(t)
  }, [focusActive, hasPending, focusUntil, focusTodoId, pendingLoud.length, isShown])

  // 番茄钟节拍：逐秒刷新 + 阶段自然结束时切换（专注完成计一次 → 喂复盘/洞察）
  useEffect(() => {
    if (pomo.phase === 'idle') return
    const t = setInterval(() => {
      const n = Date.now()
      if (isShown) setNow(n)
      if (n >= pomo.endsAt) {
        if (pomo.phase === 'work') {
          const k = dayKey(n)
          setPomoDone((d) => ({ ...d, [k]: (d[k] || 0) + 1 }))
          if (settings.sound) playSound('done')
          showToast('🍅 专注完成一轮 · 休息一下')
          // 规则③：番茄结束 → 弹闪念胶囊趁热记进展
          if (settings.rulePomoCapsule) { setRevealed(true); setCapsuleOpen(true) }
          // 事件触发：番茄钟专注结束 → 跑该触发器的自动化规则
          fireByTriggerRef.current('pomo-end', '专注结束')
        } else {
          if (settings.sound) playSound('blip')
          showToast('☕ 休息结束 · 开始下一轮专注')
        }
        setPomo((s) => nextPhase(s, pomoCfg, Date.now()))
      }
    }, 1000)
    return () => clearInterval(t)
  }, [pomo.phase, pomo.endsAt, pomoCfg, settings.sound, settings.rulePomoCapsule, isShown])

  // 配置持久化：任一相关设置变化后写回本机（加密存储）
  useEffect(() => {
    if (!hydrated.current) return
    // 渲染层也做一次去抖：流式回答每 80ms 变一次 threads，不能每块都克隆整份状态发给主进程
    const timer = setTimeout(() => island.saveState({
      settings,
      approvalPolicy,
      verificationRules,
      acceptanceGate,
      automations,
      soundMap,
      activeMonitor,
      // 循环分区连接配置（含本人密钥，随 config.json 整体 DPAPI 加密）
      superAgent: superCfg,
      todos,
      theme,
      customThemes,
      calcSheet,
      repos,
      githubToken,
      repoBookmarks,
      shortcuts,
      askEngine,
      agentCwd,
      agentPermission,
      agentFollowProject,
      agentModel,
      srsState,
      radar,
      embedModel,
      embeddingConfig: embedConfig,
      // 问答历史持久化（截尾 60 条、剔除 typing 占位与本地 Agent 进行中的 live 消息，含就地追问子线程）+ 归档会话
      askThread: compactChatMessages(threads['ask'] || []),
      askSessions: askSessions.slice(0, 40).map((session) => ({ ...session, msgs: compactChatMessages(session.msgs) })),
      activeAskBranch,
      workbenchProjects,
      activeProjectId,
      workflowRuns: workflowRuns.slice(0, 100),
      workArtifacts: workArtifacts.slice(0, 100),
      quickPrompts,
      icsUrl,
      caldav,
      barCfg,
      islandWidth,
      fullscreen,
      fontChoice,
      uiZoom,
      cornerR,
      feedSources,
      feedItems: (() => {
        const pinned = feedItems.filter((i) => i.fav || i.signalStatus || (i.projectIds?.length || 0) > 0)
        const pinnedIds = new Set(pinned.map((i) => i.id))
        // 与 refreshFeeds 的内存上限一致（800）：只存 200 会让重启后 201–800 条历史与 AI 总结静默消失
        return [...pinned, ...feedItems.filter((i) => !pinnedIds.has(i.id)).slice(0, 800)]
      })(),
      feedHidden: feedHidden.slice(0, 500),
      feedAiEnrich,
      feedInterests,
      feedMinScore,
      feedDailies,
      newsWatches: newsWatches.slice(0, 50),
      clipFavs: clips.filter((c) => c.fav).slice(0, 40),
      // 复盘：活动流水（近 14 天封顶 300 条）+ 已生成的复盘/周报
      activityLog: activityLog.filter((a) => a.ts >= Date.now() - 14 * 86400_000).slice(0, 300),
      // 验收台：最近 60 条会话留档（含人工处置状态）
      // 只压持久化副本：最近 10 条保留全文，旧的截短计划/回复/输出，避免 config.json 无限膨胀
      acceptance: compactAcceptance(acceptance, 10, 60),
      reviews,
      // 番茄钟：进行中的计时（跨重启续上）+ 每日完成计数
      pomo: pomo.phase === 'idle' ? undefined : pomo,
      pomoDone,
      notes,
      llm: {
        provider: llm.provider, model: llm.model, baseUrl: llm.baseUrl, apiKey: llm.apiKey,
        saved: llm.saved, modelLists: llm.modelLists, profiles: llm.profiles,
        providerCatalogVersion: llm.providerCatalogVersion
      }
    }), 400)
    return () => clearTimeout(timer)
  }, [settings, approvalPolicy, verificationRules, acceptanceGate, automations, soundMap, activeMonitor, superCfg, todos, theme, threads, askSessions, activeAskBranch, workbenchProjects, activeProjectId, workflowRuns, workArtifacts, quickPrompts, icsUrl, caldav, barCfg, islandWidth, fullscreen, fontChoice, uiZoom, cornerR, feedSources, feedItems, feedHidden, feedAiEnrich, feedInterests, feedMinScore, feedDailies, newsWatches, clips, activityLog, acceptance, reviews, pomo, pomoDone, customThemes, calcSheet, repos, githubToken, repoBookmarks, shortcuts, askEngine, agentCwd, agentPermission, agentFollowProject, agentModel, srsState, radar, embedConfig, notes, llm.provider, llm.model, llm.baseUrl, llm.apiKey, llm.saved, llm.modelLists, llm.profiles, llm.providerCatalogVersion])

  // 审批审计历史：从主进程 JSONL 读回最近 100 条，重启后不再是一条空流水
  useEffect(() => { void island.approvalAuditHistory().then((r) => { if (r.ok && Array.isArray(r.entries)) setApprovalAudit((prev) => { const seen = new Set(prev.map((e) => `${e.ts}|${e.command}|${e.rule}`)); return [...prev, ...r.entries!.filter((e) => !seen.has(`${e.ts}|${e.command}|${e.rule}`))].sort((a, b) => b.ts - a.ts).slice(0, 100) }) }).catch(() => {}) }, [])

  // 主进程落盘失败（磁盘满/权限/DPAPI）：在岛内显性提示，不能让用户以为已保存
  useEffect(() => island.onStoreError((message) => {
    setToast(`⚠ 本地保存失败：${message}`)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(null), 8000)
  }), [])

  // 字体与缩放应用（--font 变量 + 主进程 zoomFactor）
  useEffect(() => {
    const FONTS: Record<string, string> = {
      default: "'Segoe UI','PingFang SC','Microsoft YaHei UI','Microsoft YaHei',system-ui,sans-serif",
      yahei: "'Microsoft YaHei UI','Microsoft YaHei',system-ui,sans-serif",
      harmony: "'HarmonyOS Sans SC','MiSans','Microsoft YaHei UI',system-ui,sans-serif",
      noto: "'Source Han Sans SC','Noto Sans SC','Microsoft YaHei UI',system-ui,sans-serif"
    }
    document.documentElement.style.setProperty('--font', FONTS[fontChoice] || FONTS.default)
  }, [fontChoice])
  useEffect(() => {
    if (!hydrated.current) return
    island.setZoom(uiZoom)
  }, [uiZoom])

  // 宽度变化 → 通知主进程调窗口（防抖，拖滑杆不狂发 IPC）
  useEffect(() => {
    if (!hydrated.current) return
    const t = setTimeout(() => island.setIslandWidth(islandWidth), 150)
    return () => clearTimeout(t)
  }, [islandWidth])

  // 应用主题（切换即全局换装）
  useEffect(() => applyThemeAny(theme, customThemes), [theme, customThemes])

  // ===== 待办到时提醒：15s 轮询，到点 → 弹岛 + 响铃 + 切到待办 =====
  // 手动收起后的静默窗内不弹岛、不响铃、也不标记 notified：3 分钟后仍会正常提醒，
  // 避免"刚点完成/刚收起，轮询又把岛弹回来"的体感（审批/等待不受影响）。
  useEffect(() => {
    const check = (): void => {
      const nowMs = Date.now()
      const due = todos.filter((t) => !t.done && !t.archived && t.due && t.due <= nowMs)
      setDueCount(due.length)
      const fresh = due.filter((t) => !t.notified)
      if (fresh.length > 0 && Date.now() >= todoSnoozeUntilRef.current) {
        setTodos((list) =>
          list.map((t) => {
            if (!fresh.some((f) => f.id === t.id)) return t
            // 重复待办：提醒后自动顺延到下一周期（保持未完成）
            if (t.repeat === 'daily' || t.repeat === 'weekly') {
              const period = t.repeat === 'daily' ? 86400000 : 604800000
              let next = t.due || nowMs
              while (next <= nowMs) next += period
              return { ...t, due: next, notified: false }
            }
            return { ...t, notified: true }
          })
        )
        if (!quietNow) {
          if (settings.sound) island.playSound(soundMap.todo)
          if (!overlayRef.current) { setRevealed(true); setTab('todos') }
        }
        setToast(`⏰ 待办到时：${fresh[0].text}${fresh.length > 1 ? ` 等 ${fresh.length} 项` : ''}`)
        clearTimeout(toastTimer.current)
        toastTimer.current = setTimeout(() => setToast(null), 6000)
      }
    }
    check()
    const t = setInterval(check, 15000)
    return () => clearInterval(t)
  }, [todos, settings.sound, soundMap.todo, quietNow])

  // ===== 飞书日历：CalDAV（主通道）或 ICS 订阅（备选），配置后立即 + 每 10 分钟刷新 =====
  const caldavReady = !!(caldav.server && caldav.username && caldav.password)
  useEffect(() => {
    if (!caldavReady && !icsUrl.trim()) { setMeetings([]); setCalMsg(''); return }
    let dead = false
    const load = (): void => {
      const req = caldavReady ? island.fetchCaldav(caldav) : island.fetchCalendar(icsUrl.trim())
      req.then((r) => {
        if (dead) return
        if (r.ok) { setMeetings(r.events || []); setCalMsg(`已同步 · ${(r.events || []).length} 个日程（未来 7 天，${caldavReady ? 'CalDAV' : 'ICS'}）`) }
        else setCalMsg(`同步失败：${r.error || '未知错误'}`)
      })
    }
    load()
    const t = setInterval(load, 600000)
    return () => { dead = true; clearInterval(t) }
  }, [icsUrl, caldav, caldavReady])

  // ===== 会议提醒：开始前 5 分钟弹岛 + 响铃 + 一键入会 =====
  const remindedRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    const check = (): void => {
      const nowMs = Date.now()
      for (const m of meetings) {
        if (m.allDay || remindedRef.current.has(m.id)) continue
        const lead = m.start - nowMs
        if (lead > 0 && lead <= 300000) {
          remindedRef.current.add(m.id)
          if (!quietNow) {
            if (settings.sound) island.playSound(soundMap.todo)
            if (!overlayRef.current) { setRevealed(true); setTab('todos') }
          }
          setToast(`📅 ${Math.max(1, Math.round(lead / 60000))} 分钟后开会：${m.title}`)
          clearTimeout(toastTimer.current)
          toastTimer.current = setTimeout(() => setToast(null), 8000)
        }
      }
    }
    check()
    const t = setInterval(check, 20000)
    return () => clearInterval(t)
  }, [meetings, settings.sound, soundMap.todo, quietNow])

  // ===== 闪念胶囊：全局热键唤出/收起 =====
  useEffect(() => island.onCapsuleToggle(() => setCapsuleOpen((v) => !v)), [])
  const closeCapsule = useCallback((): void => { setCapsuleOpen(false); island.capsuleClosed() }, [])

  // ===== 全局命令面板：热键唤出（展开岛 + 开面板）+ 岛内 Ctrl+K =====
  useEffect(() => island.onPaletteToggle(() => { setRevealed(true); setPaletteOpen(true) }), [])
  useEffect(() => island.onPromptPanelToggle(() => { if (overlayRef.current) return; setRevealed(true); setTab('prompts') }), [])
  useEffect(() => island.onBrainToggle(() => { setRevealed(true); setBrainOpen(true) }), [])
  // 每次打开第二大脑都重读记忆文件（规则提炼会随时写入），失败静默降级为无此来源
  useEffect(() => {
    if (!brainOpen) return
    island.superMemoryList().then((r) => setSmem(r.ok && r.items ? r.items : [])).catch(() => setSmem([]))
  }, [brainOpen])
  // 会议检测态：主进程推送
  useEffect(() => island.onDnd(setMeetingActive), [])

  // 全屏模式：主进程把窗口从工作区切到整个物理显示器（display.bounds，盖住任务栏）；
  // 面板/覆盖层 100vw/100vh 随之真正铺满。非全屏时窗口恒定铺满工作区。
  useEffect(() => {
    island.setFullMode(fullscreen)
    if (fullscreen) setRevealed(true)
  }, [fullscreen])

  // 启动时载入知识库已接入的源（供问答"知识库模式"计数与检索）
  useEffect(() => { refreshKb() }, [refreshKb])

  // ===== 桌面挂件：开关 + 每秒推送速览数据（时钟/番茄/待办/日程/Agent/媒体 + AI 速览）=====
  useEffect(() => { island.toggleWidget(settings.desktopWidget) }, [settings.desktopWidget])
  const [widgetBrief, setWidgetBrief] = useState('')
  const widgetSrcRef = useRef({ pomo, todos, agents, pending, media, theme, customThemes, meetings, brief: widgetBrief })
  widgetSrcRef.current = { pomo, todos, agents, pending, media, theme, customThemes, meetings, brief: widgetBrief }
  useEffect(() => {
    if (!settings.desktopWidget) return
    const push = (): void => {
      const s = widgetSrcRef.current
      const nowMs = Date.now()
      const open = s.todos.filter((t) => !t.done && !t.archived)
      const nextM = s.meetings.filter((m) => m.start > nowMs).sort((a, b) => a.start - b.start)[0]
      // 下一个要做的：置顶优先 → 优先级(1紧急最靠前) → 最近截止
      const focus = [...open].sort((a, b) => Number(b.pinned || 0) - Number(a.pinned || 0) || (a.priority || 3) - (b.priority || 3) || (a.due || Infinity) - (b.due || Infinity))[0]
      const widgetTheme = normalizeThemeTokens([...s.customThemes, ...THEMES].find((t) => t.key === s.theme) || THEMES[0])
      island.widgetPush({
        clock: new Date(nowMs).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }),
        date: new Date(nowMs).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric', weekday: 'short' }),
        pomoPhase: s.pomo.phase,
        pomoMMSS: fmtMMSS(remainSecs(s.pomo, nowMs)),
        dueTodos: open.filter((t) => t.due && t.due <= nowMs).length,
        openTodos: open.length,
        focusTodo: focus?.text || '',
        nextMeetingTitle: nextM?.title || '',
        nextMeetingMMSS: nextM ? fmtMMSS(Math.max(0, Math.floor((nextM.start - nowMs) / 1000))) : '',
        nextMeetingLink: nextM?.link || '',
        agents: s.agents.filter((a) => a.status !== 'done').length,
        agentsWaiting: s.agents.filter((a) => a.status === 'waiting' || a.status === 'needs_approval').length,
        pending: s.pending.length,
        mediaTitle: s.media ? `${s.media.title}${s.media.artist ? ' · ' + s.media.artist : ''}` : '',
        mediaPlaying: !!s.media?.playing,
        brief: s.brief,
        theme: widgetTheme
      })
    }
    push()
    const t = setInterval(push, 1000)
    return () => clearInterval(t)
  }, [settings.desktopWidget])
  // 挂件「AI 速览」：模型就绪时定期生成一句极短的当下提点（启用即生成，之后每 10 分钟刷新）
  // 注：此处内联判定 llm 是否就绪，因为 llmReady 常量在本效果之后才声明（避免 TDZ）
  useEffect(() => {
    const keyless = !!PROVIDERS.find((item) => item.key === llm.provider)?.keyless
    if (!settings.desktopWidget || !llm.model || (!llm.apiKey && !keyless)) { setWidgetBrief(''); return }
    const gen = (): void => {
      const s = widgetSrcRef.current
      const nowMs = Date.now()
      const open = s.todos.filter((t) => !t.done && !t.archived)
      const due = open.filter((t) => t.due && t.due <= nowMs)
      const nextM = s.meetings.filter((m) => m.start > nowMs).sort((a, b) => a.start - b.start)[0]
      const ctx =
        `现在 ${new Date(nowMs).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}；未完成待办 ${open.length} 项（其中 ${due.length} 已到期）；` +
        (nextM ? `下个日程「${nextM.title}」约 ${Math.max(1, Math.round((nextM.start - nowMs) / 60000))} 分钟后；` : '暂无日程；') +
        `活跃 Agent ${s.agents.filter((a) => a.status !== 'done').length} 个。` +
        (open[0] ? `最该做的可能是「${open[0].text}」。` : '')
      island.llmComplete({ baseUrl: llm.baseUrl, apiKey: llm.apiKey, model: llm.model }, WIDGET_BRIEF_SYSTEM, ctx, false).then((r) => {
        if (r.ok && r.text) setWidgetBrief(r.text.trim().replace(/^["「'"]+|["」'"]+$/g, '').slice(0, 44))
      })
    }
    gen()
    const t = setInterval(gen, 10 * 60 * 1000)
    return () => clearInterval(t)
  }, [settings.desktopWidget, llm.apiKey, llm.model, llm.provider, llm.baseUrl])
  // 最终勿扰态变化 → 告知主进程（真则不自动弹窗/响铃）+ 进入时提示一次
  useEffect(() => {
    // 专注模式、迷你条勿扰场景、番茄工作期都算“静默”，不能只同步会议 dndActive
    island.setDnd(quietNow)
    if (dndActive) { setToast('🔕 检测到会议 · 已进入勿扰（不弹窗/不响铃）'); clearTimeout(toastTimer.current); toastTimer.current = setTimeout(() => setToast(null), 4000) }
  }, [quietNow, dndActive])

  // 规则④：会议结束（检测态 true→false）→ 提示把要点记成便签
  const wasMeetingRef = useRef(false)
  useEffect(() => {
    if (wasMeetingRef.current && !meetingActive && settings.ruleMeetingNote) {
      setToast('🗒 会议结束 · 要把要点记成便签吗？到「灵感便签」新建一条')
      clearTimeout(toastTimer.current); toastTimer.current = setTimeout(() => setToast(null), 5000)
    }
    wasMeetingRef.current = meetingActive
  }, [meetingActive, settings.ruleMeetingNote])
  useEffect(() => {
    const on = (e: KeyboardEvent): void => {
      // 岛内 Ctrl+K 快捷唤出；避开输入框/终端（xterm 用 textarea，Ctrl+K 是其控制键）——全局 Ctrl+Alt+K 不受此限
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault(); setRevealed(true); setPaletteOpen(true)
      }
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [])
  // 提交：AI 判断意图 → 路由到 待办/便签/问答
  const capsuleSubmit = useCallback(async (text: string): Promise<{ result: CapsuleResult; feedback: string } | { error: string }> => {
    const L = llmRef.current
    if (!L.model || (!L.apiKey && !providerIsKeyless(L.provider))) return { error: '请先在 设置 › 问答助手模型 配置模型（本地端点无需 Key）' }
    const now2 = new Date()
    const nowText = `${now2.getFullYear()}-${now2.getMonth() + 1}-${now2.getDate()} ${String(now2.getHours()).padStart(2, '0')}:${String(now2.getMinutes()).padStart(2, '0')} 周${'日一二三四五六'[now2.getDay()]}`
    const res = await island.llmComplete({ baseUrl: L.baseUrl, apiKey: L.apiKey, model: L.model }, capsuleSystemPrompt(nowText), text, false)
    const parsed = res.ok ? parseCapsule(res.text) : null
    // AI 不可用/解析失败 → 兜底当待办
    const r: CapsuleResult = parsed || { kind: 'todo', text }
    if (r.kind === 'todo') {
      const dueTs = r.due ? new Date(r.due.replace(' ', 'T')).getTime() : undefined
      todoAdd(r.text, Number.isFinite(dueTs) ? dueTs : undefined, r.priority ?? 3, 'none')
      return { result: r, feedback: `已加入待办${r.due ? ` · ${r.due}` : ''}` }
    }
    if (r.kind === 'note') {
      const n3 = Date.now()
      setNotes((l) => [{ id: n3, emoji: r.emoji || '💡', title: r.text.slice(0, 40), md: text, color: 'amber', tags: r.tags || [], createdAt: n3, updatedAt: n3 }, ...l])
      return { result: r, feedback: `已存为灵感便签` }
    }
    // ask：切到问答并发送；正在生成时不能假装成功（pushAndReply 会拒收，文字会静默丢失）
    if (conversationBusy(threadsRef.current.ask || [])) {
      return { error: '当前回答尚未完成，胶囊内容未发送；请稍后再试或先记成便签' }
    }
    setTab('ask')
    setRevealed(true)
    sendPreset('ask', r.text, askMode === 'deep')
    return { result: r, feedback: `已到问答，AI 正在回答…` }
  }, [askMode])

  // ===== 智能截图问 AI：框选完成 → 弹出截图问答卡 =====
  useEffect(() => island.onScreenshot(({ dataUrl, target }) => {
    setRevealed(true)
    if (target === 'studio') { setShotStudioMode('image'); setShotStudio(dataUrl) }
    else setShotImg(dataUrl)
  }), [])
  useEffect(() => island.onOpenRecorder(() => {
    setRevealed(true)
    setShotStudioMode('record')
    setShotStudio(RECORDING_STUDIO_CONTEXT)
  }), [])
  /**
   * 抓一张整屏原生截图（主进程藏岛+挑源，渲染层用媒体流取像素）。
   * 失败返回 null：截图是辅助动作，失败不该把岛的状态搞乱。
   */
  const captureScreenNow = useCallback(async (): Promise<string | null> => {
    const prepared = await island.prepareScreenCapture().catch(() => ({ ok: false, sourceId: undefined as string | undefined, error: '截图准备失败' }))
    try {
      if (!prepared.ok || !prepared.sourceId) return null
      const dataUrl = await captureScreenNative(prepared.sourceId)
      void island.archiveScreenshot(dataUrl, 'screen').catch(() => {})
      return dataUrl
    } catch {
      return null
    } finally {
      void island.finishScreenCapture().catch(() => {})
    }
  }, [])

  /**
   * 滚动截图会话：框选区域 → 起抓帧循环 → 小窗显示进度 → 用户停手（或点完成）→ 拼成一张长图进工坊。
   * 循环跑在渲染层（媒体流在渲染层），主进程只管窗口与进度转发。
   */
  const scrollSessionRef = useRef<{ stop: (reason?: 'finish' | 'cancel') => void; finished: Promise<{ dataUrl: string; width: number; height: number; segments: number; skipped: number } | null> } | null>(null)
  const runScrollCapture = useCallback(async (sourceId: string, region: { x: number; y: number; width: number; height: number }, scaleFactor: number): Promise<void> => {
    island.openScrollHud()
    island.updateScrollHud({ state: 'capturing', segments: 0, height: 0 })
    try {
      const session = await startScrollCapture(sourceId, {
        region, scaleFactor,
        onProgress: ({ segments, height }) => island.updateScrollHud({ state: 'capturing', segments, height })
      })
      scrollSessionRef.current = session
      const result = await session.finished
      scrollSessionRef.current = null
      island.finishScreenCapture().catch(() => {})
      if (!result) {
        island.updateScrollHud({ state: 'canceled', segments: 0, height: 0, message: '没有抓到内容' })
        return
      }
      island.updateScrollHud({ state: 'done', segments: result.segments, height: result.height, message: `已拼成 ${result.width}×${result.height}` })
      void island.archiveScreenshot(result.dataUrl, 'scroll').catch(() => {})
      setRevealed(true)
      setShotStudioMode('image')
      setShotStudio(result.dataUrl)
    } catch {
      scrollSessionRef.current = null
      island.updateScrollHud({ state: 'canceled', segments: 0, height: 0, message: '滚动截图启动失败' })
    }
  }, [])
  useEffect(() => island.onScrollHudAction((action) => {
    if (action === 'cancel') { scrollSessionRef.current?.stop('cancel'); return }
    // "完成"＝停止取样，已拼到的部分照常交付
    scrollSessionRef.current?.stop('finish')
  }), [])

  // 全局热键：主进程只转发请求，抓帧在渲染层（媒体流给原生尺寸，见 logic/screenshot 的说明）
  useEffect(() => island.onScreenCaptureRequested(({ target, region }) => {
    const isScroll = region?.mode === 'scroll'
    void (async () => {
      // 两种情况都先"藏岛 + 挑源"：单张靠它抓一帧；滚动靠它拿采集源 id（随后自己起抓帧循环）
      const prepared = await island.prepareScreenCapture().catch(() => ({ ok: false, sourceId: undefined as string | undefined, error: '截图准备失败' }))
      try {
        if (!prepared.ok || !prepared.sourceId) return
        if (isScroll && region) { await runScrollCapture(prepared.sourceId, region, region.scaleFactor ?? window.devicePixelRatio ?? 1); return }
        const dataUrl = await captureScreenNative(prepared.sourceId).catch(() => null)
        if (!dataUrl) return
        // 带区域（应用内框选）时按区域裁剪再交给工坊：区域是 DIP、抓到的帧是物理像素，必须按 scaleFactor 换算
        const framed = region ? await cropDataUrlToRegion(dataUrl, region, region.scaleFactor ?? window.devicePixelRatio ?? 1).catch(() => null) ?? dataUrl : dataUrl
        // 每一次抓取先进历史；用户没保存也不会丢（历史目录单独保留最近 120 张）。
        void island.archiveScreenshot(framed, isScroll ? 'scroll' : 'snip').catch(() => {})
        setRevealed(true)
        if (target === 'studio') { setShotStudioMode('image'); setShotStudio(framed) }
        else setShotImg(framed)
      } finally {
        void island.finishScreenCapture().catch(() => {})
      }
    })()
  }), [runScrollCapture])

  const shotAsk = useCallback((prompt: string, dataUrl: string): void => {
    setShotImg(null)
    island.capsuleClosed() // 还原点击穿透 + blur（复用同一还原逻辑）
    setTab('ask')
    setRevealed(true)
    // 降采样后作为图片附件走多模态问答
    void downscaleDataUrl(dataUrl, 1280, 0.85).then((small) => {
      pushAndReply('ask', prompt, [{ type: 'screenshot', name: '截图', thumb: small, dataUrl: small }], askMode === 'deep')
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askMode])

  // ===== 正在播放的媒体：迷你条音乐模式启用时每 4s 轮询 SMTC =====
  const musicOn = settings.ambientBar && !isShown && barCfg.modes.includes('music')
  useEffect(() => {
    if (!musicOn) { setMedia(null); return }
    let dead = false
    let lastJson = ''
    const load = (): void => { island.mediaInfo().then((m) => {
      if (dead) return
      // SMTC 轮询返回新对象：内容没变就不 setState，避免每 4s 打破 memo 造成全树重渲染
      const j = JSON.stringify(m)
      if (j !== lastJson) { lastJson = j; setMedia(m) }
    }) }
    load()
    const t = setInterval(load, 4000)
    return () => { dead = true; clearInterval(t) }
  }, [musicOn])

  // ===== 迷你条：GitHub 本周热门（30 分钟刷新） =====
  const ghOn = settings.ambientBar && !isShown && barCfg.modes.includes('github')
  useEffect(() => {
    if (!ghOn) return
    let dead = false
    const load = (): void => { island.githubTrending().then((r) => { if (!dead && r.ok) setGhItems(r.items || []) }) }
    load()
    const t = setInterval(load, 1800000)
    return () => { dead = true; clearInterval(t) }
  }, [ghOn])

  // ===== 迷你条：AI 内容池刷新 =====
  // 教训：一次生成全部主题会撞输出 token 上限 → JSON 截断解析失败 → 池子永远空（用户"从没见过自定义主题"的根因）。
  // 现在：每次调用只生成 2 个主题（deep 模式），逐块落池；Key 就绪即触发（不再等 10 分钟）。
  const barGenBusyRef = useRef(false)
  const refreshBarPools = useCallback(async (): Promise<string> => {
    const L = llmRef.current
    if (!L.model || (!L.apiKey && !providerIsKeyless(L.provider))) return '✗ 请先配置问答模型的端点与模型'
    if (barGenBusyRef.current) return '正在生成中…'
    barGenBusyRef.current = true
    try {
      const TOPIC_DESC: Record<string, string> = {
        quotes: '编程/工程/人生的名人名言与隽语',
        exp: '软件开发实战经验法则（一句话）',
        agent: 'AI Agent / 与 AI 结对编程的方法论要点',
        thermal: '汽车热管理应用层软件开发（Simulink/Stateflow/AUTOSAR/标定）的知识点与技巧'
      }
      const cfg = barCfgRef.current
      const topics = [
        ...['quotes', 'exp', 'agent', 'thermal'].filter((k) => cfg.modes.includes(k)).map((k) => ({ key: k, desc: TOPIC_DESC[k] })),
        ...(cfg.customTopics || []).map((t) => ({ key: 'ct' + t.id, desc: t.hint || t.name }))
      ]
      if (!topics.length) return '✗ 没有启用任何文字主题'
      let okCount = 0
      // 每次 2 个主题，避免输出截断
      for (let i = 0; i < topics.length; i += 2) {
        const chunk = topics.slice(i, i + 2)
        const res = await island.llmComplete({ baseUrl: L.baseUrl, apiKey: L.apiKey, model: L.model }, '你是精炼的内容策展人，只输出 JSON。', barRefreshPrompt(chunk), true)
        if (!res.ok) continue
        const parsed = parseBarRefresh(res.text, chunk.map((t) => t.key))
        if (parsed) { setAiPools((p) => ({ ...p, ...parsed })); okCount += Object.keys(parsed).length }
      }
      return okCount > 0 ? `✓ 已生成 ${okCount} 个主题的新内容` : '✗ 生成失败，请重试'
    } finally {
      barGenBusyRef.current = false
    }
  }, [])
  const barCfgRef = useRef(barCfg); barCfgRef.current = barCfg
  // 本地端点（Ollama / LM Studio）无需 Key：选了模型即视为就绪
  const llmReady = !!llm.model && (providerIsKeyless(llm.provider) || !!llm.apiKey)
  const aiTopicsKey = ['quotes', 'exp', 'agent', 'thermal'].filter((k) => barCfg.modes.includes(k)).join(',') + '|' + (barCfg.customTopics || []).map((t) => t.id).join(',')
  useEffect(() => {
    if (!settings.ambientBar || isShown || barCfg.aiRefresh === false || !llmReady) return
    void refreshBarPools()
    const t = setInterval(() => { void refreshBarPools() }, 600000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.ambientBar, isShown, barCfg.aiRefresh, aiTopicsKey, llmReady])

  // 内容池合并：AI 刷新批次优先轮到，内置库保底；自定义主题聚合进 custom
  const barPools = useMemo(() => {
    const merge = (k: string): string[] => [...(aiPools[k] || []), ...(BUILTIN_POOLS[k] || [])]
    const customAgg = [
      ...(barCfg.customTopics || []).flatMap((t) => aiPools['ct' + t.id] || []),
      ...barCfg.customQuotes
    ]
    const promptPool = (promptLib?.prompts || []).filter((x) => x.pinned && !x.trashed).slice(0, 5)
      .map((x) => `🔖 ${x.title || '未命名'} — ${(x.summary || x.body).slice(0, 40)}`)
    return { quotes: merge('quotes'), exp: merge('exp'), agent: merge('agent'), thermal: merge('thermal'), github: ghItems, custom: customAgg, prompts: promptPool }
  }, [aiPools, ghItems, barCfg.customTopics, barCfg.customQuotes, promptLib])

  const ambientBrief = useMemo(() => [
    ...(meetings.filter((meeting) => meeting.start > Date.now()).slice(0, 1).map((meeting) => `⏰ ${new Date(meeting.start).getHours()}:${String(new Date(meeting.start).getMinutes()).padStart(2, '0')} ${meeting.title}（${Math.max(1, Math.round((meeting.start - Date.now()) / 60000))} 分钟后）`)),
    ...(todos.filter((todo) => !todo.done && todo.due && todo.due <= Date.now()).length ? [`⏳ ${todos.filter((todo) => !todo.done && todo.due && todo.due <= Date.now()).length} 项待办已到时`] : []),
    ...(agents.filter((agent) => agent.status !== 'done').length ? [`🤖 ${agents.filter((agent) => agent.status !== 'done').length} 个 Agent 会话活动中`] : []),
    ...(todos.filter((todo) => !todo.done).length ? [`📝 今日还剩 ${todos.filter((todo) => !todo.done).length} 项待办`] : [])
  ], [meetings, todos, agents])
  const ambientSuggestionDeck = useMemo(
    () => buildAmbientTextDeck(barCfg.modes, barPools, ambientBrief),
    [barCfg.modes, barPools, ambientBrief]
  )
  const ambientSuggestions = useMemo(
    () => ambientTextWindow(ambientSuggestionDeck, askSuggestionCursor, 2),
    [ambientSuggestionDeck, askSuggestionCursor]
  )
  useEffect(() => {
    if (tab !== 'ask' || (threads['ask']?.length || 0) > 0) return
    const timer = setInterval(() => setAskSuggestionCursor((cursor) => cursor + 1), clampBarRotation(barCfg.rotationSeconds) * 1000)
    return () => clearInterval(timer)
  }, [tab, threads['ask']?.length, barCfg.rotationSeconds])

  // ===== 剪贴板助手：主进程推送（文本/图片）→ 记录历史（收藏项持久化，其余仅内存）=====
  const clipSeq = useRef(0)
  useEffect(() => {
    if (!settings.clipWatch) return
    return island.onClipboard((item) => {
      if (item.kind === 'text' && item.text && isPromptCandidate(item.text) && promptClipCooldown(item.text.slice(0, 120))) {
        setPromptClip(item.text)
      }
      setClips((l) => {
        // 去重：文本按内容、图片按 dataUrl
        const dup = l.find((c) => (item.kind === 'text' ? c.text === item.text : c.dataUrl === item.dataUrl))
        const rest = l.filter((c) => c !== dup)
        const next: ClipItem = dup
          ? { ...dup, ts: Date.now() }
          : item.kind === 'image'
            ? { id: Date.now() * 100 + (clipSeq.current++ % 100), kind: 'image', dataUrl: item.dataUrl, tag: '图片', ts: Date.now() }
            : { id: Date.now() * 100 + (clipSeq.current++ % 100), kind: 'text', text: item.text, tag: tagOf(item.text || ''), ts: Date.now() }
        // 收藏项永远保留，非收藏项最多 30 条
        const favs = rest.filter((c) => c.fav)
        const others = rest.filter((c) => !c.fav)
        return [next, ...favs.filter((f) => f.id !== next.id), ...others].slice(0, 60)
      })
      if (item.kind === 'text' && (item.text || '').length > 40 && /(\berror\b|exception|traceback|panic|FAILED|错误|异常|失败)/i.test(item.text || '')) {
        setToast('📋 检测到疑似报错 · 到问答区剪贴板面板可一键分析')
        clearTimeout(toastTimer.current)
        toastTimer.current = setTimeout(() => setToast(null), 5000)
      }
    })
  }, [settings.clipWatch])

  // 统一的悬浮/穿透处理器（只注册一次，用 ref 读最新状态）：
  // 顶部热区或实体内容或强制展开 → 捕获鼠标并显示；离开后带 400ms 滞后再隐藏，杜绝闪烁。
  useEffect(() => {
    // 穿透状态直发（v1.5.2 真机「面板/审批卡点了没反应」根修）：**不再用 lastIgnore 守卫**——
    // 主进程会在热键/外部让位/80ms 兜底等处**直接** setIgnoreMouseEvents，渲染层缓存的信念会与
    // 真实窗口失步；失步后该关不关、该开不开，守卫把自愈调用吞掉 = 偶发整窗点击失效。
    // onMove 已有 rAF 合并限频（每帧至多一条），直发 IPC 成本可控且 SetWindowLongPtr 幂等。
    const setIgnore = (ig: boolean): void => {
      lastIgnore.current = ig
      island.setIgnoreMouse(ig)
    }
    // 收起态鼠标每帧都会走这里：穿透状态不变时不再发 IPC。
    // true（穿透）去抖 1.5s；false（可点击）每 400ms 至少重发一次，避免主进程直改导致“点不动”。
    const pushIgnore = (ig: boolean): void => {
      const now = performance.now()
      const last = lastSentIgnoreRef.current
      const ttl = ig ? 1500 : 400
      if (ig === last.v && now - last.at < ttl) return
      lastSentIgnoreRef.current = { v: ig, at: now }
      setIgnore(ig)
    }
    const compactProbe = { v: false, at: -1e9 }
    const isCompactRecording = (): boolean => {
      const now = performance.now()
      if (now - compactProbe.at > 500) {
        compactProbe.v = !!document.querySelector('[data-recording-compact]')
        compactProbe.at = now
      }
      return compactProbe.v
    }
    const clearHideTimer = (): void => {
      if (hideTimer.current) { clearTimeout(hideTimer.current); hideTimer.current = undefined }
    }
    // 只有正在输入才阻止自动收起。鼠标点按钮也会让按钮获得焦点，
    // 但按钮焦点不应把面板永久锁住（"鼠标移开不收回"的根因）。
    const panelHasActiveInput = (): boolean => {
      const active = document.activeElement as HTMLElement | null
      if (!active || !panelRef.current?.contains(active)) return false
      return active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable
    }
    type HideSource = 'move' | 'leave' | 'focusout'
    const scheduleHide = (delay: number, source: HideSource): void => {
      if (hideTimer.current) return
      probePush('hide-scheduled', { source, delay })
      hideTimer.current = setTimeout(() => {
        hideTimer.current = undefined
        // 面板内点击后 1.2s 内不自动收起：详情展开、列表重排会让指针"看起来"离开了旧矩形，
        // 但这是用户刚点的内容，不能把面板当成失焦收回。
        if (panelHasActiveInput() || keyboardFocusRef.current || forcedRef.current || pendingRef.current || overlayRef.current) {
          probePush('hide-keep-guard', { source })
          return
        }
        const sinceClick = Date.now() - lastClickRef.current
        if (sinceClick < 1200) { scheduleHide(1200 - sinceClick + 30, source); return }
        // 程序性失焦 ≠ 用户离开（误收起根修）：终端输出洪泛重渲染会卸载焦点元素、终端 spawn 的
        // 子进程链会瞬间抢走窗口激活——两者都产生 focusout，但此刻指针还停在岛内，用户根本没走。
        // 裁决交给 shouldAutoCollapse：只有焦点真的离开窗口（Alt-Tab/点其它应用）才许 focusout 收起；
        // 焦点还在且指针仍在面板保持区（keepOpen 同款矩形外扩 48px）→ 绝不收起。move/leave 源不变。
        const focusGone = !document.hasFocus()
        const pr = revealedRef.current ? panelRef.current?.getBoundingClientRect() : undefined
        const cursor = lastMouseRef.current
        const panelRect = pr ? { left: pr.left, right: pr.right, bottom: pr.bottom } : null
        const collapse = shouldAutoCollapse({ source, focusGone, cursor, panelRect, innerWidth: window.innerWidth })
        probePush('hide-decision', {
          source, focusGone, collapse, panelBottom: panelRect?.bottom ?? null,
          cursor, hasFocus: document.hasFocus(), active: document.activeElement?.tagName || null
        })
        if (!collapse) return // 用户没离开：程序性 focusout，保持展开（指针移出时 move/leave 源会照常收起）
        setRevealed(false)
        probePush('collapse', { source })
      }, delay)
    }
    const handleMove = (e: MouseEvent): void => {
      const compactRecording = isCompactRecording()
      if (compactRecording) {
        const overRecordingControl = !!document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-recording-control]')
        pushIgnore(!overRecordingControl)
        return
      }
      // 面板已展开时，任何移动都必须在 100ms 内把穿透关掉：
      // 主进程会在关胶囊/外部让位时直接 setIgnoreMouseEvents(true)，缓存去抖会让用户先看到箭头、点几下才变手型。
      if ((revealedRef.current || forcedRef.current || pendingRef.current || overlayRef.current) && !isCompactRecording()) {
        const now = performance.now()
        if (lastSentIgnoreRef.current.v !== false || now - lastSentIgnoreRef.current.at > 100) {
          lastSentIgnoreRef.current = { v: false, at: now }
          setIgnore(false)
        }
      }
      // 收起态：岛只存在于顶部区域，指针远离顶部时无需 elementFromPoint。
      // 主窗口铺满工作区且转发鼠标事件，这里是"鼠标一动就卡"的最热路径。
      if (!revealedRef.current && !forcedRef.current && !pendingRef.current && !overlayRef.current && e.clientY > 64) {
        // 迷你条 peek/expanded 面板最高约 320px；更下方的移动不可能命中岛，直接穿透
        if (e.clientY > 420) { pushIgnore(true); return }
        // Stage 修正（v1.5.1 真机反馈「peek 面板按钮点不到」）：迷你条 peek/expanded 面板与右键菜单
        // 都在 y>64 区域——指针落在这些面板上时**不得**穿透（穿透会让系统吞掉 click，面板显示正常
        // 但点了没反应）。elementFromPoint 在 forward 转发的 mousemove 里照常工作，按元素树豁免。
        const overAmbientZone = !!document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-ambient-bar], [data-ambient-peek], [data-ambient-panel], [data-solid]')
        if (!overAmbientZone) {
          pushIgnore(true)
          return
        }
      }
      const cx = window.innerWidth / 2
      // 触发区：只有贴着屏幕最顶边、且靠近中央时才唤出（避免提前弹出）
      const atTopEdge = e.clientY <= 6 && Math.abs(e.clientX - cx) <= 120
      const el = document.elementFromPoint(e.clientX, e.clientY)
      const overSolid = !!el?.closest('[data-solid]')
      const overAmbient = !!el?.closest('[data-ambient-bar]')
      const edgeReveal = atTopEdge && !overAmbient
      // 主动收起后，指针若离开岛（或明确贴顶唤出）才解除 hover 抑制。
      if (suppressHoverRef.current && (!overSolid || edgeReveal)) suppressHoverRef.current = false
      const hoverSuppressed = suppressHoverRef.current && !edgeReveal && !forcedRef.current
      // 键盘焦点只能维持已经展开的面板，不能把用户刚收起的面板重新唤出。
      const forced = forcedRef.current || pendingRef.current || (revealedRef.current && keyboardFocusRef.current)
      // 已经打开时的"保持区"：按面板实际矩形外扩 48px 判定（面板可高达 1020px，硬编码 260 会在下半区点按钮时误收起）；
      // 面板内点击后 1.2s 内一律保持（内容收缩把光标"甩出"面板的瞬间不触发回缩）
      const recentClick = Date.now() - lastClickRef.current < 1200
      const pr = revealedRef.current ? panelRef.current?.getBoundingClientRect() : undefined
      const keepOpen = revealedRef.current && (recentClick || (pr
        ? e.clientY <= pr.bottom + 48 && e.clientX >= pr.left - 48 && e.clientX <= pr.right + 48
        : e.clientY <= 260 && Math.abs(e.clientX - cx) <= window.innerWidth / 2 - 10))
      // overlayRef：覆盖层打开时始终可点击（但不强制展开主面板，交由覆盖层自己的层级承接）
      // overAmbientZone：迷你条 peek/expanded 面板区域（v1.5.1）——面板在 y>64，也要保持可点击
      const overAmbientZone = !!el?.closest('[data-ambient-bar], [data-ambient-peek], [data-ambient-panel]')
      const interactive = edgeReveal || overSolid || overAmbientZone || forced || keepOpen || overlayRef.current

      pushIgnore(!interactive)

      if ((edgeReveal || (overSolid && !overAmbient) || forced) && !hoverSuppressed) {
        clearHideTimer()
        if (!revealedRef.current) setRevealed(true)
      } else if (interactive) {
        // keepOpen 区内：维持显示，取消隐藏计时
        clearHideTimer()
      } else if (!hideTimer.current) {
        scheduleHide(260, 'move')
      }
    }
    // 鼠标移出窗口：若非强制态，恢复穿透并延时隐藏（兜底，避免状态卡住）；点击后 1.2s 内同样豁免
    const onLeave = (): void => {
      probePush('mouseleave', { hasFocus: document.hasFocus() })
      if (isCompactRecording()) { pushIgnore(true); return }
      if (panelHasActiveInput() || keyboardFocusRef.current || forcedRef.current || pendingRef.current || overlayRef.current) return
      const sinceClick = Date.now() - lastClickRef.current
      if (sinceClick < 1200) { scheduleHide(1200 - sinceClick + 30, 'leave'); return }
      pushIgnore(true)
      scheduleHide(400, 'leave')
    }
    const onFocusIn = (event: FocusEvent): void => {
      probePush('focusin', { tag: (event.target as HTMLElement)?.tagName || null })
      if (!revealedRef.current || !panelRef.current?.contains(event.target as Node)) return
      const el = event.target as HTMLElement
      const typing = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable
      keyboardFocusRef.current = typing || (typeof el.matches === 'function' && el.matches(':focus-visible'))
      clearHideTimer()
      pushIgnore(false)
    }
    const onFocusOut = (event: FocusEvent): void => {
      probePush('focusout', { tag: (event.target as HTMLElement)?.tagName || null, hasFocus: document.hasFocus() })
      setTimeout(() => {
        if (panelHasActiveInput()) return
        keyboardFocusRef.current = false
        if (!forcedRef.current && !pendingRef.current && !overlayRef.current) scheduleHide(400, 'focusout')
      }, 0)
    }
    const onWindowBlur = (): void => probePush('window-blur', { hasFocus: document.hasFocus() })
    const onWindowFocus = (): void => probePush('window-focus', { hasFocus: document.hasFocus() })
    // 高频 mousemove 合并到下一帧：全屏透明窗口转发的事件密度远高于屏幕刷新率，
    // 逐条做命中测试会把渲染主线程占满（鼠标移动时最明显）。只保留最新一条即可。
    let moveRaf = 0
    let pendingMove: MouseEvent | null = null
    const onMove = (e: MouseEvent): void => {
      lastMouseRef.current = { x: e.clientX, y: e.clientY }
      // 迷你条收纳态的空闲计时：只写 ref（rAF 合并链路上零额外开销），由既有 5s 终端 tick 消费
      ambientActiveRef.current = Date.now()
      pendingMove = e
      if (moveRaf) return
      moveRaf = requestAnimationFrame(() => {
        moveRaf = 0
        const ev = pendingMove
        pendingMove = null
        if (ev) handleMove(ev)
      })
    }
    window.addEventListener('mousemove', onMove)
    document.addEventListener('mouseleave', onLeave)
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('focusout', onFocusOut)
    window.addEventListener('blur', onWindowBlur)
    window.addEventListener('focus', onWindowFocus)
    return () => {
      clearHideTimer()
      if (moveRaf) cancelAnimationFrame(moveRaf)
      window.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseleave', onLeave)
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('focusout', onFocusOut)
      window.removeEventListener('blur', onWindowBlur)
      window.removeEventListener('focus', onWindowFocus)
    }
  }, [])

  // 主面板展开（贴住/待审批/已显示）或任一覆盖层打开时 → "无条件"取消穿透（窗口可交互），无需先晃鼠标。
  // 无条件是关键：主进程在热键唤出（openCapsule/openScreenAnalyze…）与关闭（capsule-closed）时会**直接** setIgnoreMouseEvents，
  // 渲染层缓存的 lastIgnore 信念会与真实窗口失步；若仍按 lastIgnore 守卫，就会漏修 →
  // 出现"覆盖层/面板可见却点击穿透到桌面"的卡死。这里覆盖四种情形：覆盖层开、覆盖层关但面板仍开、面板展开、迷你条面板打开。
  useEffect(() => {
    if (isShown || anyOverlay || ambientHotzone) {
      lastIgnore.current = false
      lastSentIgnoreRef.current = { v: false, at: performance.now() }
      island.setIgnoreMouse(false)
    }
  }, [isShown, anyOverlay, ambientHotzone])

  // 新的待审批/等待到达时的提示音由主进程直接播放（见 main/index.ts），渲染层不再触发，避免链路失效/双响

  // 「本会话自动允许只读/测试类命令」：勾选后，安全命令到达即自动放行（此前只是个摆设）
  const autoAllowedRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (!autoAllowSafe) return
    pending.forEach((a) => {
      if (a.requestId && !a.isPlan && riskOf(a.command).level === 'safe' && !autoAllowedRef.current.has(a.requestId)) {
        autoAllowedRef.current.add(a.requestId)
        island.decide({ requestId: a.requestId, decision: 'allow' })
        // 自动放行必须留痕：写入与人工/策略放行同一份审计流水
        island.approvalAuditNote({ ts: Date.now(), command: a.command || '', rule: '本会话自动允许安全命令', scope: 'auto' })
      }
    })
  }, [pending, autoAllowSafe])

  // 快捷键 Y/N/Esc/Ctrl+\
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // 按住键产生的重复 keydown 不能连续触发 arm→allow（危险命令会被秒放行）
      if (e.repeat) return
      // IME 合成中的 Esc 是取消候选，不应触发关闭/裁决快捷键
      if (e.isComposing) return
      const t = e.target as HTMLElement | null
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')
      // Esc 优先关覆盖层，即使焦点在输入框里（计算器/知识库搜索等），保证弹层随时可退出
      if (e.key === 'Escape') {
        if (anyOverlay) {
          // 录制中工坊的关闭按钮是禁用的，Esc 也不能绕过（会静默结束录制/遗留采集轨道）
          const recActive = !!document.querySelector('[data-recording-studio][data-recording-active="true"]')
          if (themeDesignerOpen) resetThemePreview()
          setCapsuleOpen(false); setPaletteOpen(false); setBrainOpen(false); setKbOpen(false); setStudio(null); setThemeDesignerOpen(false); setCalcOpen(false); setLearnOpen(false); setShotImg(null); setSuperStudioOpen(false); setSuperStudioAi(false)
          if (!recActive) { setShotStudio(null); island.capsuleClosed() }
          else setToast('录制进行中，请先结束录制再关闭工作台')
        }
        else if (!typing && !pinned && !ambientHotzone) snoozeNow()
        return
      }
      if (typing || overlayRef.current) return
      // Y/N 只在岛展开、无修饰键时裁决：折叠/被 snooze 或被其它窗口挡住时不应误拍
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey
      // 快捷键只裁决当前分区可见的审批：其它分区按 Y/N 不应放行后台隐藏的卡片
      const shortcutTarget = tab === 'accept'
        ? pending.find((a) => a.isPlan)
        : tab === 'agents' ? pending.find((a) => !a.isPlan) : undefined
      if (isShown && plain && (e.key === 'y' || e.key === 'Y') && shortcutTarget) { e.preventDefault(); decide(shortcutTarget, 'allow') }
      else if (isShown && plain && (e.key === 'n' || e.key === 'N') && shortcutTarget) { e.preventDefault(); decide(shortcutTarget, 'deny') }
      else if ((e.key === '\\' || e.key === '`') && (e.ctrlKey || e.metaKey)) { e.preventDefault(); setRevealed((v) => !v) }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  // 云模型是否可用：本地免密钥端点（Ollama / LM Studio）只要有模型即可，其余供应商仍需 Key。
  // 主对话之外的 AI 功能（分析回答、复盘、待办拆解、资讯综合…）必须共用这一判定，
  // 否则切到本地模型后会出现"聊天正常、其它 AI 功能集体不可用"。
  const llmUsable = (cfg: { apiKey?: string; model?: string }, provider?: string): boolean =>
    !!cfg.model && (providerIsKeyless(provider || llmRef.current.provider) || !!cfg.apiKey)

  // 声音设置走 ref：若进 showToast 依赖，切提示音会重建 processPipeline/refreshFeeds，
  // 进而重置 RSS 4s 首刷与 30min 轮询，甚至顺带触发一轮 AI 评分。
  const toastSoundRef = useRef({ on: settings.sound, todo: soundMap.todo })
  toastSoundRef.current = { on: settings.sound, todo: soundMap.todo }
  const showToast = useCallback((text: string): void => {
    setToast(text)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(null), 4200)
    if (toastSoundRef.current.on) playSound(toastSoundRef.current.todo)
  }, [])

  // ===== 审批裁决 =====
  // 审批卡片「本会话放行」：记住该会话的这条命令（主进程策略），并放行当前请求
  const sessionAllow = useCallback((a: AgentVM): void => {
    if (!a.requestId || !a.command) return
    // 危险命令必须走人工二次确认，绝不能从「本会话放行」旁路；计划正文也不能当命令缓存
    if (a.isPlan || riskOf(a.command).level === 'danger') { showToast('危险命令/计划不支持本会话放行，请逐次确认'); return }
    island.approvalSessionAllow(a.id, a.command)
    island.decide({ requestId: a.requestId, decision: 'allow' })
    if (settings.ambientBar) setAmbientCelebrate({ tier: 'mid', at: Date.now() })
  }, [settings.ambientBar, showToast])
  const decide = useCallback((a: AgentVM, d: 'allow' | 'deny', reason?: string): void => {
    if (!a.requestId) return
    const risk = riskOf(a.command)
    // 计划审阅不做危险两步确认（command 是计划全文而非命令）
    if (!a.isPlan && risk.level === 'danger' && d === 'allow' && !armed[a.requestId]) {
      setArmed((m) => ({ ...m, [a.requestId!]: true }))
      return
    }
    setArmed((m) => { const n = { ...m }; delete n[a.requestId!]; return n })
    island.decide({ requestId: a.requestId, decision: d, ...(d === 'deny' && reason?.trim() ? { reason: reason.trim().slice(0, 1000) } : {}) })
    // 完成庆祝中档（spec §3.3）：审批通过=勾分段（迷你条启用时）
    if (settings.ambientBar && d === 'allow') setAmbientCelebrate({ tier: 'mid', at: Date.now() })
  }, [armed, settings.ambientBar])

  // ===== 聊天 =====
  const getComposer = useCallback((key: string): Composer => composers[key] || emptyComposer(), [composers])
  const patchComposer = useCallback((key: string, patch: Partial<Composer>): void => {
    setComposers((c) => ({ ...c, [key]: { ...(c[key] || emptyComposer()), ...patch } }))
  }, [])
  // 问答草稿恢复：只在本机 localStorage 存主输入框文本，发送后自动清空（不碰附件/引用）。
  const draftRestored = useRef(false)
  useEffect(() => {
    if (draftRestored.current) return
    draftRestored.current = true
    try {
      const saved = localStorage.getItem('aiisland.ask.draft')
      if (saved && !(composers['ask']?.text || '')) patchComposer('ask', { text: saved })
    } catch { /* 隐私模式/存储不可用时忽略 */ }
  }, [patchComposer]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        const text = composers['ask']?.text || ''
        if (text) localStorage.setItem('aiisland.ask.draft', text)
        else localStorage.removeItem('aiisland.ask.draft')
      } catch { /* 存储不可用时忽略 */ }
    }, 1000)
    return () => clearTimeout(timer)
  }, [composers['ask']?.text])
  const onAttach = useCallback((key: string, type: 'screenshot' | 'file', payload?: { name?: string; thumb?: string; content?: string; dataUrl?: string }): void => {
    setComposers((c) => {
      const cur = c[key] || emptyComposer()
      const name = payload?.name || (type === 'screenshot' ? '截图' : '文件')
      // content/dataUrl = 附件的真实内容（文本注入提问 / 图片发视觉模型）
      return { ...c, [key]: { ...cur, attachments: [...cur.attachments, { type, name, thumb: payload?.thumb, content: payload?.content, dataUrl: payload?.dataUrl }] } }
    })
  }, [])
  const onRemoveAtt = useCallback((key: string, idx: number): void => {
    setComposers((c) => {
      const cur = c[key] || emptyComposer()
      return { ...c, [key]: { ...cur, attachments: cur.attachments.filter((_, i) => i !== idx) } }
    })
  }, [])
  // ===== 本地 Agent 流式管线：runId → sink 分发；每次运行以 result/error 收尾 =====
  const agentSinks = useRef(new Map<string, (ev: AgentCliEvent) => void>())
  useEffect(() => island.onAgentCliEvent(({ runId, ev }) => agentSinks.current.get(runId)?.(ev)), [])
  // ===== 云端流式管线：runId → sink；done/error 收尾 =====
  const llmSinks = useRef(new Map<string, (ev: LlmStreamEvent) => void>())
  const llmRunSeq = useRef(0)
  useEffect(() => island.onLlmStreamEvent(({ runId, ev }) => llmSinks.current.get(runId)?.(ev)), [])
  /** `/name args` → 真正发给 CLI 的提示词（claude -p 不执行斜杠命令，必须由岛展开）。 */
  const expandSlashText = useCallback(async (eng: 'claude' | 'codex', raw: string, fallback: string): Promise<string> => {
    const slash = parseSlashInput(raw)
    if (!slash) return fallback
    try {
      const r = await island.agentSlashExpand(eng, slash.name, slash.args, agentCwdRef.current)
      if (r.ok && r.prompt) return r.prompt
      showToast(`斜杠命令未展开：${r.error || '/' + slash.name}`)
    } catch (error) {
      showToast(`斜杠命令展开失败：${String(error)}`)
    }
    return fallback
  }, [showToast])
  /**
   * 启动一次本地 Agent 流式问答：patch 把"活"消息写进目标位置（主线程/追问子线程），done 以最终 blocks 收尾。
   * 事件节流 80ms 刷一次 UI（token 级事件频率高，逐条 setState 会拖垮渲染）。
   */
  const runAgentStream = useCallback(async (eng: 'claude' | 'codex', prompt: string, cont: boolean, images: { name?: string; dataUrl: string }[], patch: (m: ChatMessage) => void, done: (blocks: Block[], usage?: ChatMessage['usage']) => void, permissionOverride?: AgentPermissionMode, onStart?: (runId: string) => void): Promise<void> => {
    let r: Awaited<ReturnType<typeof island.agentCliStream>>
    try {
      r = await island.agentCliStream(eng, prompt, agentCwdRef.current, cont, permissionOverride || agentPermissionRef.current, images, agentModelRef.current)
    } catch (error) {
      done([{ t: 'note', text: `本地 ${eng === 'claude' ? 'Claude Code' : 'Codex'} 启动失败：${String(error)}` }])
      return
    }
    if (!r.ok || !r.runId) { done([{ t: 'note', text: `本地 ${eng === 'claude' ? 'Claude Code' : 'Codex'} 启动失败：${r.error || '未知错误'}` }]); return }
    const runId = r.runId
    onStart?.(runId)
    const live: AgentLive = { engine: eng, runId, think: '', steps: [], text: '' }
    let flushTimer: ReturnType<typeof setTimeout> | undefined
    const flush = (): void => { flushTimer = undefined; patch({ role: 'agent', live: { ...live, steps: live.steps.map((s) => ({ ...s })) } }) }
    const schedule = (): void => { if (!flushTimer) flushTimer = setTimeout(flush, 80) }
    flush() // 立即挂出活气泡（替换 typing 占位）
    agentSinks.current.set(runId, (ev) => {
      if (ev.kind === 'status') live.status = ev.text
      else if (ev.kind === 'think') live.think += ev.text || ''
      else if (ev.kind === 'text') live.text += ev.text || ''
      else if (ev.kind === 'tool') live.steps.push({ label: ev.name || '工具', detail: ev.detail, done: false })
      else if (ev.kind === 'tool-done') { const s = live.steps.find((x) => !x.done); if (s) s.done = true }
      else {
        // result / error：收尾——思考折叠为 think 块，步骤转完成态时间线，正文走 Markdown
        agentSinks.current.delete(runId)
        if (flushTimer) { clearTimeout(flushTimer); flushTimer = undefined }
        const blocks: Block[] = []
        if (live.think.trim()) blocks.push({ t: 'think', text: live.think.trim() })
        if (live.steps.length) blocks.push({ t: 'steps', steps: live.steps.map((s) => ({ label: s.label, detail: s.detail })) })
        if (ev.kind === 'result') blocks.push(...looseBlocks(ev.text))
        else {
          // 停止/异常也保留已经生成的正文：用户不该因为点停止就丢掉半篇回答
          if (live.text.trim()) blocks.push(...looseBlocks(live.text))
          blocks.push({ t: 'note', text: `本地 Agent：${ev.text || '执行失败'}` })
        }
        if (ev.truncated) blocks.push({ t: 'note', text: '⚠ 本地 Agent 达到模型输出上限，回答可能不完整；可继续追问补齐。' })
        done(blocks, ev.kind === 'result' ? ev.usage : undefined)
        return
      }
      schedule()
    })
  }, [])

  const patchAskBranchMessages = useCallback((branchId: number, patch: (messages: ChatMessage[]) => ChatMessage[]): void => {
    if (activeAskBranchRef.current.id === branchId) {
      setThreads((all) => ({ ...all, ask: patch(all.ask || []) }))
      return
    }
    setAskSessions((sessions) => sessions.map((session) => session.id === branchId
      ? { ...session, msgs: patch(session.msgs), updatedAt: Date.now() }
      : session))
  }, [])

  const patchAskBranchMeta = useCallback((branchId: number, patch: (branch: AskBranchMeta) => AskBranchMeta): void => {
    if (activeAskBranchRef.current.id === branchId) {
      setActiveAskBranch((branch) => {
        const next = patch(branch)
        activeAskBranchRef.current = next
        return next
      })
      return
    }
    setAskSessions((sessions) => sessions.map((session) => {
      if (session.id !== branchId) return session
      const { msgs, ...meta } = session
      return { ...patch(meta), msgs }
    }))
  }, [])

  /** 云端流式回答：思考/正文增量进活气泡；结束收尾为 blocks；可随时停止（runId 精确取消）。 */
  const runCloudStream = useCallback(async (
    cfg: LlmRequestConfig,
    system: string,
    user: string | Array<Record<string, unknown>>,
    deep: boolean,
    history: { role: 'user' | 'assistant'; content: string }[],
    patch: (m: ChatMessage) => void,
    done: (blocks: Block[]) => void,
    onStart?: (runId: string) => void
  ): Promise<void> => {
    const runId = `ls${++llmRunSeq.current}`
    onStart?.(runId)
    const live: AgentLive = { engine: 'llm', runId, think: '', steps: [], text: '', status: cfg.model }
    let flushTimer: ReturnType<typeof setTimeout> | undefined
    const flush = (): void => { flushTimer = undefined; patch({ role: 'agent', live: { ...live, steps: [] } }) }
    const schedule = (): void => { if (!flushTimer) flushTimer = setTimeout(flush, 80) }
    flush()
    await new Promise<void>((resolve) => {
      let settled = false
      const finish = (ev: LlmStreamEvent): void => {
        if (settled) return
        settled = true
        llmSinks.current.delete(runId)
        clearTimeout(guard)
        if (flushTimer) { clearTimeout(flushTimer); flushTimer = undefined }
        const blocks: Block[] = []
        if (live.think.trim()) blocks.push({ t: 'think', text: live.think.trim() })
        if (live.text.trim()) blocks.push(...finalAnswerBlocks(live.text))
        if (ev.kind === 'error') blocks.push({ t: 'note', text: ev.text === '已停止' ? '已停止生成' : `请求失败：${ev.text || '未知错误'}` })
        else if (!live.text.trim() && !live.think.trim()) blocks.push({ t: 'note', text: '模型没有返回内容' })
        if (ev.truncated) blocks.push({ t: 'note', text: '⚠ 回答达到模型输出上限，已自动续写；如仍有缺失可继续追问补齐。' })
        done(blocks)
        resolve()
      }
      const guard = setTimeout(() => finish({ kind: 'error', text: '流式连接超时' }), 10 * 60_000)
      llmSinks.current.set(runId, (ev) => {
        if (ev.kind === 'reasoning') { live.think += ev.text || ''; schedule(); return }
        if (ev.kind === 'delta') { live.text += ev.text || ''; schedule(); return }
        finish(ev)
      })
      void island.llmStream(cfg, system, user, deep, history, runId, true).then((r) => {
        if (!r.ok) finish({ kind: 'error', text: r.error || '启动失败' })
      }).catch((e) => finish({ kind: 'error', text: String(e) }))
    })
  }, [])

  // 拉取 AI 回复（带多轮上下文）：history 为"本轮提问之前"的对话历史
  const fetchReply = useCallback((key: string, text: string, atts: Composer['attachments'], deep: boolean, history: { role: 'user' | 'assistant'; content: string }[], branchId?: number, answerMethodId?: AnswerMethodId): void => {
    const L = llmRef.current
    const cfg = { baseUrl: L.baseUrl, apiKey: L.apiKey, model: L.model }
    const requestModelLabel = llmModelLabel(L)
    const answerMethod = key === 'ask' ? answerMethodById(answerMethodId, answerMethodDefs) : undefined
    const methodInstruction = answerMethodInstruction(answerMethod?.id, answerMethodDefs)
    const finish = (reply: ChatMessage): void => {
      const patch = (messages: ChatMessage[]): ChatMessage[] => [...messages.filter((message) => !message.typing && !message.live), { ...reply, ts: Date.now() }]
      if (key === 'ask' && branchId !== undefined) patchAskBranchMessages(branchId, patch)
      else setThreads((all) => ({ ...all, [key]: patch(all[key] || []) }))
    }

    // 本地 Agent 引擎不依赖云端 Key；仅云端模式做配置校验
    const useLocalAgent = key === 'ask' && askEngineRef.current !== 'llm'
    if (!useLocalAgent && (!cfg.model || (!cfg.apiKey && !providerIsKeyless(llmRef.current.provider)))) {
      finish({ role: 'agent', blocks: [{ t: 'note', text: '请先在 Settings › 问答助手模型 里配置端点与模型（本地端点无需 API Key）。' }] })
      return
    }
    // 附件真实注入：文本文件内容拼进提问；图片作为多模态 parts（需模型支持视觉，否则 API 会报错并如实显示）
    const fileText = attachmentsToPrompt(atts)
    const images = atts.filter((a) => a.dataUrl)
    const fullText = (text || (atts.length ? '请分析附带的内容。' : '（用户未输入文字）')) + fileText
    // 本地 Agent 引擎（仅问答区）：流式——思考/工具/技能/MCP 步骤实时进气泡，与终端里工作方式一致
    if (useLocalAgent) {
      const eng = askEngineRef.current as 'claude' | 'codex'
      const instruction = activeAskBranchRef.current.instruction?.trim() || ''
      const patch = (message: ChatMessage): void => finish(message)
      const baseText = text || (atts.length ? '请分析附带的内容。' : '（用户未输入文字）')
      // /命令 由岛展开成提示词（claude -p 不执行斜杠命令；技能会提示模型调用 Skill 工具）
      void (async () => {
        const expanded = await expandSlashText(eng, text, baseText)
        const prompt = buildAgentContextPrompt(history, expanded + fileText, [instruction, methodInstruction].filter(Boolean).join('\n\n'))
        const imageFiles = images.map((a) => ({ name: a.name, dataUrl: a.dataUrl as string }))
        void runAgentStream(eng, prompt, false, imageFiles, patch, (blocks, usage) => patch({ role: 'agent', blocks, usage }))
      })()
      return
    }
    const userPayload: string | Array<Record<string, unknown>> = images.length
      ? [{ type: 'text', text: fullText }, ...images.map((a) => ({ type: 'image_url', image_url: { url: a.dataUrl! } }))]
      : fullText
    const instruction = key === 'ask' ? activeAskBranchRef.current.instruction?.trim() : ''
    // 关键词触发：用户明确要图表/卡片/表格时，直接在 system 里强制至少一个视觉块
    const wantsViz = /可视化|图表|图形|图示|信息图|卡片|看板|仪表盘|表格|对比图|流程图|思维导图/.test(fullText)
    const system = systemFor(key, deep, wantsViz)
      + (instruction ? `\n\n本会话额外指令（持续生效）：\n${instruction}` : '')
      + (methodInstruction ? `\n\n${methodInstruction}` : '')
    const patchLive = (message: ChatMessage): void => finish(message)
    void runCloudStream(cfg, system, userPayload, deep, history, patchLive, (blocks) => finish({ role: 'agent', blocks, modelLabel: requestModelLabel }))
  }, [answerMethodDefs, expandSlashText, patchAskBranchMessages, runAgentStream, runCloudStream])

  // 知识库检索式作答（RAG）：向量检索 top-k → 只依据命中片段作答 → 末尾附出处。settle 收敛到调用方的气泡。
  const runKbReply = useCallback(async (query: string, deep: boolean, history: { role: 'user' | 'assistant'; content: string }[], instruction: string, settle: (blocks: ChatMessage['blocks']) => void): Promise<void> => {
    const L = llmRef.current
    const cfg = { baseUrl: L.baseUrl, apiKey: L.apiKey, model: L.model }
    if (!cfg.model || (!cfg.apiKey && !providerIsKeyless(L.provider))) { settle([{ t: 'note', text: '请先在 设置 › 问答助手模型 里配置端点与模型（本地端点无需 API Key）。' }]); return }
    const em = embedConfigRef.current
    // 本地 Ollama/LM Studio 的 embedding 端点无 Key；只要求 URL + 模型，401 由端点如实报错
    if (!em.baseUrl.trim() || !em.model.trim()) { settle([{ t: 'note', text: '知识库检索需要独立的向量连接：请打开知识库面板，填写 Base URL 与 Embedding 模型（本地端点无需 Key）。' }]); return }
    const sr = await island.kbSearch(em, query, 8)
    if (!sr.ok || !sr.hits?.length) { settle([{ t: 'note', text: '📚 ' + (sr.error || '知识库里没有检索到相关内容，可在知识库面板添加更多资料。') }]); return }
    const kbViz = /可视化|图表|图形|图示|信息图|卡片|看板|仪表盘|表格|对比图|流程图|思维导图/.test(query)
    const system = KB_SYSTEM
      + (kbViz ? '\n\n用户要求可视化：可在正文中用 ```island:viz 围栏插入一个富块 JSON（如 {"t":"cards","cards":[{"title":"...","text":"..."}]}、{"t":"chart","kind":"bar","data":[{"label":"...","value":1}]}、{"t":"table","head":["..."],"rows":[["..."]]}）；普通解释仍用 Markdown，一条回答 1–2 个富块即可。' : '')
      + (instruction.trim() ? `\n\n本会话额外指令（持续生效）：\n${instruction.trim()}` : '')
    const res = await island.llmComplete(cfg, system, kbGroundPrompt(query, sr.hits), deep, history, true)
    if (!res.ok) { settle([{ t: 'note', text: '请求失败：' + (res.error || '未知错误') }]); return }
    let blocks = parseBlocks(res.text, { allowFence: true }) || looseBlocks(res.text)
    if (res.reasoning) blocks = [{ t: 'think' as const, text: res.reasoning }, ...blocks]
    if (res.truncated) blocks.push({ t: 'note', text: '⚠ 回答达到模型输出上限，已自动续写；如仍有缺失可继续追问补齐。' })
    blocks = [...(blocks || []), { t: 'note' as const, text: '📚 依据知识库：' + citeSources(sr.hits) }]
    settle(blocks)
  }, [])

  // 核心发送：显式 text/atts/quotes；自动携带该线程的多轮上下文（AI 记得上文，可追问）
  // 引用片段：气泡里作为卡片单独展示；发给模型的文本把引用+疑问组装进上下文
  const pushAndReply = useCallback((key: string, text: string, atts: Composer['attachments'], deep = false, qs: QuoteRef[] = [], answerMethodId?: AnswerMethodId): void => {
    if (!text && atts.length === 0 && qs.length === 0) return
    const currentMessages = threadsRef.current[key] || []
    if (key === 'ask' && conversationBusy(currentMessages)) { showToast('当前回答尚未完成，请等待完成或停止本机 Agent 后再发送'); return }
    const branchId = key === 'ask' ? activeAskBranchRef.current.id : undefined
    if (key === 'ask') setActiveAskBranch((branch) => ({ ...branch, title: branch.title === '新会话' ? (text.trim().replace(/\s+/g, ' ').slice(0, 28) || '附件会话') : branch.title, updatedAt: Date.now() }))
    const memory = key === 'ask' ? activeAskBranchRef.current.memory || '' : ''
    const history = historyFromThread(currentMessages, 12, memory)
    const llmText = qs.length ? buildQuotedPrompt(qs, text) : text
    const answerMethod = key === 'ask' ? answerMethodById(answerMethodId, answerMethodDefs) : undefined
    setThreads((th) => ({ ...th, [key]: [...(th[key] || []), { role: 'user', text, attachments: atts, quotes: qs.length ? qs : undefined, answerMethodId: answerMethod?.id, answerMethodLabel: answerMethod?.label, ts: Date.now() }, { role: 'agent', typing: true }] }))
    setComposers((c) => ({ ...c, [key]: emptyComposer() }))
    if (qs.length) setQuotes((q) => ({ ...q, [key]: [] }))
    // 问答区开启"知识库模式"→ 走 RAG 接地作答（本地 Agent 引擎自带工具与上下文，跳过 KB）；其余照常
    if (key === 'ask' && kbModeRef.current && askEngineRef.current === 'llm') {
      const requestModelLabel = llmModelLabel(llmRef.current)
      const settle = (blocks: ChatMessage['blocks']): void => patchAskBranchMessages(branchId!, (messages) => [...messages.filter((message) => !message.typing && !message.live), { role: 'agent', blocks, modelLabel: requestModelLabel, ts: Date.now() }])
      const methodInstruction = answerMethodInstruction(answerMethod?.id, answerMethodDefs)
      const instruction = [activeAskBranchRef.current.instruction || '', methodInstruction].filter(Boolean).join('\n\n')
      void runKbReply(llmText, deep, history, instruction, settle).catch((error) => settle([{ t: 'note', text: '知识库问答失败：' + String(error) }]))
    } else {
      fetchReply(key, llmText, atts, deep, history, branchId, answerMethod?.id)
    }
  }, [answerMethodDefs, fetchReply, patchAskBranchMessages, runKbReply, showToast])

  // 引用追问：添加/移除待发送引用片段
  const addQuote = useCallback((key: string, q: { text: string; note?: string }): void => {
    setQuotes((all) => ({ ...all, [key]: [...(all[key] || []), { id: Date.now() * 100 + ((all[key]?.length || 0) % 100), text: q.text, note: q.note }] }))
  }, [])
  const removeQuote = useCallback((key: string, id: number): void => {
    setQuotes((all) => ({ ...all, [key]: (all[key] || []).filter((x) => x.id !== id) }))
  }, [])

  /** 把当前项目 / git 变更 / 未完成待办作为引用放进问答输入区（跨模块上下文）。 */
  const quoteWorkContext = useCallback(async (kind: 'project' | 'git' | 'todos' | 'news'): Promise<string | null> => {
    let text = ''
    if (kind === 'project') {
      if (!activeProject) return '先在顶部选择一个工作台项目'
      text = `【当前项目】${activeProject.name}${activeProject.repoPath ? `\n仓库路径：${activeProject.repoPath}` : ''}`
    } else if (kind === 'git') {
      const cwd = activeProject?.repoPath || agentCwdRef.current
      if (!cwd) return '先选择项目或填写本机 Agent 工作目录'
      const r = await island.shortcutShell('git status --short --branch', cwd)
      if (!r.ok) return r.error || '读取 git 状态失败'
      text = `【Git 变更 · ${activeProject?.name || cwd}】\n${(r.output || '').trim().slice(0, 4000) || '工作区干净'}`
    } else if (kind === 'news') {
      const items = feedItems.slice(0, 8)
      text = `【资讯清单】\n${items.map((it) => `- ${it.title}${it.sourceName ? `（${it.sourceName}）` : ''}`).join('\n') || '暂无资讯'}`
    } else {
      const open = todos.filter((t) => !t.done && !t.archived && t.status !== 'done').slice(0, 12)
      text = `【未完成待办】\n${open.map((t) => `- ${t.text}${t.due ? `（截止 ${new Date(t.due).toLocaleString('zh-CN')}）` : ''}`).join('\n') || '暂无未完成待办'}`
    }
    if (!text) return '没有可用内容'
    addQuote('ask', { text })
    return null
  }, [activeProject, todos, feedItems, addQuote])

  /** 把终端最近的输出尾窗作为引用放进问答输入区（TerminalTab 卸载后仍可用模块级快照）。 */
  const quoteTerminalContext = useCallback((): string | null => {
    const snapshot = terminalLastContextSnapshot()
    if (!snapshot) return '还没有终端输出：先在终端分区跑一条命令'
    addQuote('ask', { text: `【终端现场${snapshot.cwd ? ` · ${snapshot.cwd}` : ''}】\n${snapshot.tail}` })
    return null
  }, [addQuote])

  /** 气泡分析沉淀为便签（不经过知识库，直接进灵感便签）。 */
  const saveAnalysisNote = useCallback((text: string): void => {
    if (!text.trim()) return
    const now2 = Date.now()
    setNotes((list) => [{
      id: now2, emoji: '🔬', title: `回答分析 · ${new Date(now2).toLocaleString('zh-CN')}`,
      md: text, color: 'emerald', tags: ['回答分析'], createdAt: now2, updatedAt: now2
    }, ...list])
    showToast('分析已存为便签')
  }, [showToast])

  // ===== 轮次级操作：重新回答 / 编辑重发 / 删除这一轮（都不新增常驻 UI） =====
  const regenerateAsk = useCallback((msgIndex: number, deep: boolean): void => {
    const list = threadsRef.current['ask'] || []
    if (msgIndex !== list.length - 1) { showToast('重新回答只支持最后一条回答'); return }
    if (conversationBusy(list)) { showToast('当前回答尚未完成，请先停止或等待完成'); return }
    let qIndex = -1
    for (let i = msgIndex - 1; i >= 0; i -= 1) { if (list[i]?.role === 'user') { qIndex = i; break } }
    if (qIndex < 0) return
    const q = list[qIndex]
    const history = historyFromThread(list.slice(0, qIndex), 12, activeAskBranchRef.current.memory || '')
    const branchId = activeAskBranchRef.current.id
    const prompt = buildQuotedPrompt(q.quotes || [], q.text || '')
    patchAskBranchMessages(branchId, (msgs) => msgs.map((m, i) => i === msgIndex ? { ...m, typing: true, blocks: undefined, live: undefined, ts: Date.now() } : m))
    fetchReply('ask', prompt, q.attachments || [], deep, history, branchId, q.answerMethodId)
  }, [fetchReply, patchAskBranchMessages, showToast])

  const editResendAsk = useCallback((msgIndex: number, text: string, deep: boolean): void => {
    const list = threadsRef.current['ask'] || []
    const msg = list[msgIndex]
    if (!msg || msg.role !== 'user') return
    if (conversationBusy(list)) { showToast('当前回答尚未完成，请先停止或等待完成'); return }
    if (!text.trim() && !(msg.attachments?.length)) return
    const before = list.slice(0, msgIndex)
    const history = historyFromThread(before, 12, activeAskBranchRef.current.memory || '')
    const branchId = activeAskBranchRef.current.id
    const prompt = buildQuotedPrompt(msg.quotes || [], text)
    patchAskBranchMessages(branchId, () => [...before, { ...msg, text, ts: Date.now() }, { role: 'agent', typing: true }])
    fetchReply('ask', prompt, msg.attachments || [], deep, history, branchId, msg.answerMethodId)
  }, [fetchReply, patchAskBranchMessages, showToast])

  const deleteAskTurn = useCallback((msgIndex: number): void => {
    const list = threadsRef.current['ask'] || []
    if (conversationBusy(list)) { showToast('当前回答尚未完成，先停止或等待完成'); return }
    const drop = new Set<number>([msgIndex])
    if (list[msgIndex]?.role === 'user' && list[msgIndex + 1]?.role === 'agent') drop.add(msgIndex + 1)
    if (list[msgIndex]?.role === 'agent' && list[msgIndex - 1]?.role === 'user') drop.add(msgIndex - 1)
    patchAskBranchMessages(activeAskBranchRef.current.id, (msgs) => msgs.filter((_, i) => !drop.has(i)))
  }, [patchAskBranchMessages, showToast])

  const continueAsk = useCallback((msgIndex: number, deep: boolean): void => {
    const list = threadsRef.current['ask'] || []
    const answer = list[msgIndex]
    if (!answer || answer.role !== 'agent') return
    // 只有最后一条回答能续写：否则续写结果会落到会话末尾，与中间插入的后续问答顺序错乱
    if (msgIndex !== list.length - 1) { showToast('继续生成只支持最后一条回答'); return }
    if (conversationBusy(list)) { showToast('当前回答尚未完成，请稍候'); return }
    const history = historyFromThread(list.slice(0, msgIndex + 1), 16, activeAskBranchRef.current.memory || '')
    const branchId = activeAskBranchRef.current.id
    patchAskBranchMessages(branchId, (msgs) => [...msgs, { role: 'agent', typing: true, ts: Date.now() }])
    fetchReply('ask', '请从上一轮回答的截断处继续输出剩余内容，不要重复已经输出的部分，不要重新开头。', [], deep, history, branchId)
  }, [fetchReply, patchAskBranchMessages, showToast])

  // ===== 问答分支树：稳定分支 id + 父子关系 + 分支级长期记忆/指令 =====
  const archiveCurrentAsk = useCallback((): AskSession | null => {
    const msgs = threadsRef.current['ask'] || []
    if (!msgs.some((message) => !message.typing && !message.live)) return null
    return {
      ...activeAskBranch,
      title: activeAskBranch.title === '新会话' ? conversationTitle(msgs) : activeAskBranch.title,
      // 内存归档保留全文；只有 save-state 落盘时才压缩，切回分支不能丢早期消息
      msgs,
      updatedAt: Date.now()
    }
  }, [activeAskBranch])
  const askNew = useCallback((): void => {
    const arch = archiveCurrentAsk()
    if (arch) setAskSessions((list) => [arch, ...list.filter((item) => item.id !== arch.id)].slice(0, 40))
    const next = newAskBranch()
    activeAskBranchRef.current = next
    setActiveAskBranch(next)
    setThreads((th) => ({ ...th, ask: [] }))
  }, [archiveCurrentAsk])
  const askSwitch = useCallback((id: number): void => {
    if (id === activeAskBranch.id) return
    const target = askSessions.find((session) => session.id === id)
    if (!target) return
    const arch = archiveCurrentAsk()
    setAskSessions((list) => {
      const rest = list.filter((session) => session.id !== id && session.id !== arch?.id)
      return arch ? [arch, ...rest].slice(0, 40) : rest
    })
    const { msgs, ...meta } = target
    activeAskBranchRef.current = meta
    setActiveAskBranch(meta)
    setThreads((th) => ({ ...th, ask: msgs }))
  }, [activeAskBranch.id, archiveCurrentAsk, askSessions])
  const askDelete = useCallback((id: number): void => {
    const deleted = askSessions.find((session) => session.id === id)
    if (!deleted) return
    setAskSessions((list) => list
      .filter((session) => session.id !== id)
      .map((session) => session.parentId === id ? { ...session, parentId: deleted.parentId, updatedAt: Date.now() } : session))
    setActiveAskBranch((branch) => {
      if (branch.parentId !== id) return branch
      const next = { ...branch, parentId: deleted.parentId, updatedAt: Date.now() }
      activeAskBranchRef.current = next
      return next
    })
  }, [askSessions])

  const askFork = useCallback((msgIndex: number): void => {
    const msgs = threadsRef.current.ask || []
    const forked = forkConversation(msgs, msgIndex)
    if (!forked.length) return
    const original = archiveCurrentAsk()
    if (original) setAskSessions((list) => [original, ...list.filter((item) => item.id !== original.id)].slice(0, 40))
    const title = `${conversationTitle(forked)} · 分支`
    const next = { ...newAskBranch(title, activeAskBranch.id, msgIndex), memory: activeAskBranch.memory || '', instruction: activeAskBranch.instruction || '' }
    activeAskBranchRef.current = next
    setActiveAskBranch(next)
    setThreads((all) => ({ ...all, ask: forked }))
    showToast('已从当前节点 Fork，新分支继承此前上下文')
  }, [activeAskBranch.id, archiveCurrentAsk, showToast])

  const renameAskBranch = useCallback((title: string): void => {
    const next = title.trim().replace(/\s+/g, ' ').slice(0, 40)
    if (next) setActiveAskBranch((branch) => ({ ...branch, title: next, updatedAt: Date.now() }))
  }, [])

  // 导出当前分支为 Markdown 文件（另存为对话框）；归档会话以附录列出
  const exportAskThread = useCallback((): void => {
    const msgs = threads['ask'] || []
    const title = (activeAskBranch.title || conversationTitle(msgs) || '问答会话').replace(/[\\/:*?"<>|]/g, '_').slice(0, 40)
    const md = exportThreadMarkdown(title, msgs, askSessions.map((s) => ({ title: s.title, count: s.msgs?.length || 0 })))
    island.saveMdFile(md, title)
  }, [threads, activeAskBranch, askSessions])

  const sendMessage = useCallback((key: string, deep = false): void => {
    const cur = getComposer(key)
    pushAndReply(key, (cur.text || '').trim(), cur.attachments, deep, quotesRef.current[key] || [], key === 'ask' ? cur.answerMethodId : undefined)
  }, [getComposer, pushAndReply])
  const sendPreset = useCallback((key: string, text: string, deep = false): void => {
    pushAndReply(key, text, [], deep)
  }, [pushAndReply])

  // 剪贴板 AI 聚类：文本片段按主题聚成集（组名 → id）
  const clusterClips = useCallback((): void => {
    const items = clips.filter((c) => c.kind === 'text' && c.text).slice(0, 40).map((c) => ({ id: c.id, text: c.text! }))
    if (items.length < 2) { setToast('剪贴板文本太少，无法聚类'); clearTimeout(toastTimer.current); toastTimer.current = setTimeout(() => setToast(null), 3000); return }
    setClipClustering(true)
    const L = llmRef.current
    island.llmComplete({ baseUrl: L.baseUrl, apiKey: L.apiKey, model: L.model }, CLUSTER_SYSTEM, clusterPrompt(items), false).then((res) => {
      setClipClustering(false)
      const groups = res.ok ? parseClusters(res.text) : null
      if (!groups) { setToast('聚类失败，请检查模型配置'); clearTimeout(toastTimer.current); toastTimer.current = setTimeout(() => setToast(null), 3000); return }
      const map: Record<number, string> = {}
      for (const g of groups) for (const id of g.ids) map[id] = g.name
      setClipGroups(map)
    })
  }, [clips])

  // 自动化：生成一份复盘/简报到 reviews[storeKey]（已存在则跳过；未配模型则静默）
  const genReview = useCallback(async (storeKey: string, system: string, user: string, deep: boolean): Promise<boolean> => {
    if (reviewsRef.current[storeKey]) return true
    const L = llmRef.current
    if (!llmUsable(L, L.provider)) return false
    try {
      const res = await island.llmComplete({ baseUrl: L.baseUrl, apiKey: L.apiKey, model: L.model }, system, user, deep)
      if (!res.ok || !res.text) return false
      setReviews((r) => ({ ...r, [storeKey]: res.text!.trim() }))
      return true
    } catch { return false }
  }, [])

  // 就地追问：问答与回答都嵌套在第 msgIndex 条回答气泡内（子线程），上下文含主对话到该条为止 + 该气泡已有子线程
  const followUpReply = useCallback((key: string, msgIndex: number, text: string, deep = false): void => {
    const t = text.trim()
    if (!t) return
    // 主回答/另一条追问仍在生成：再发会把 live 占位按完成顺序重排，出现问答交错
    if (conversationBusy(threadsRef.current[key] || [])) return
    const branchId = key === 'ask' ? activeAskBranchRef.current.id : undefined
    const patchFollow = (fn: (fu: ChatMessage[]) => ChatMessage[]): void =>
      branchId === undefined
        ? setThreads((th) => {
            const list = th[key] || []
            if (!list[msgIndex]) return th
            return { ...th, [key]: list.map((m, i) => (i === msgIndex ? { ...m, followups: fn(m.followups || []) } : m)) }
          })
        : patchAskBranchMessages(branchId, (list) => list[msgIndex]
          ? list.map((m, i) => (i === msgIndex ? { ...m, followups: fn(m.followups || []) } : m))
          : list)

    // 1) 追问 + typing 占位挂进子线程
    patchFollow((fu) => [...fu, { role: 'user', text: t, ts: Date.now() }, { role: 'agent', typing: true }])

    const L = llmRef.current
    const cfg = { baseUrl: L.baseUrl, apiKey: L.apiKey, model: L.model }
    const requestModelLabel = llmModelLabel(L)
    const settle = (blocks: ChatMessage['blocks']): void =>
      patchFollow((fu) => [...fu.filter((m) => !m.typing && !m.live), { role: 'agent', blocks, modelLabel: cfg.apiKey && cfg.model ? requestModelLabel : undefined, ts: Date.now() }])

    // 2) 上下文：主线程到该条为止 + 该气泡已有子线程（此刻 ref 尚未含新追问，正合适）
    const base = threadsRef.current[key] || []
    const history = [
      ...historyFromThread(base.slice(0, msgIndex + 1), 12, key === 'ask' ? activeAskBranchRef.current.memory || '' : ''),
      ...historyFromThread(base[msgIndex]?.followups || [])
    ]

    // 本地 Agent 引擎的追问显式注入岛内上下文，不使用 CLI 全局“最近会话”。
    if (key === 'ask' && askEngineRef.current !== 'llm') {
      const eng = askEngineRef.current as 'claude' | 'codex'
      const instruction = activeAskBranchRef.current.instruction?.trim() || ''
      const patchLive = (m: ChatMessage): void => patchFollow((fu) => [...fu.filter((x) => !x.typing && !x.live), { ...m, ts: Date.now() }])
      void (async () => {
        const expanded = await expandSlashText(eng, t, t)
        const prompt = buildAgentContextPrompt(history, expanded, instruction)
        void runAgentStream(eng, prompt, false, [], patchLive, (blocks, usage) => patchLive({ role: 'agent', blocks, usage }))
      })()
      return
    }
    if (!llmUsable(cfg)) {
      settle([{ t: 'note', text: '请先在 Settings › 问答助手模型 里配置端点、型号与 API Key。' }])
      return
    }
    // 知识库模式下的追问同样走 RAG 接地
    if (key === 'ask' && kbModeRef.current) {
      const instruction = activeAskBranchRef.current.instruction || ''
      void runKbReply(t, deep, history, instruction, settle).catch((error) => settle([{ t: 'note', text: '知识库追问失败：' + String(error) }]))
      return
    }
    const instruction = key === 'ask' ? activeAskBranchRef.current.instruction?.trim() : ''
    const followWantsViz = /可视化|图表|图形|图示|信息图|卡片|看板|仪表盘|表格|对比图|流程图|思维导图/.test(t)
    const system = systemFor(key, deep, followWantsViz) + (instruction ? `\n\n本会话额外指令（持续生效）：\n${instruction}` : '')
    const patchFollowLive = (m: ChatMessage): void => patchFollow((fu) => [...fu.filter((x) => !x.typing && !x.live), { ...m, ts: Date.now() }])
    void runCloudStream(cfg, system, t, deep, history, patchFollowLive, (blocks) => settle(blocks))
  }, [expandSlashText, patchAskBranchMessages, runKbReply, runAgentStream, runCloudStream])

  const setAskContextMode = useCallback((msgIndex: number, mode: NonNullable<ChatMessage['contextMode']>): void => {
    setThreads((all) => ({
      ...all,
      ask: (all.ask || []).map((message, index) => index === msgIndex ? { ...message, contextMode: mode } : message)
    }))
  }, [])

  const compressAskContext = useCallback((): void => {
    const msgs = (threadsRef.current.ask || []).filter((message) => !message.typing && !message.live)
    if (msgs.length < 4) { showToast('当前会话还不需要压缩上下文'); return }
    const L = llmRef.current
    if (!llmUsable(L, L.provider)) { showToast('请先配置可用的问答模型（本地端点无需 Key，选好模型即可）'); return }
    const branchId = activeAskBranchRef.current.id
    showToast('正在压缩为长期会话记忆…')
    const system = '你是会话记忆压缩器。输出简体中文 Markdown，只保留后续对话必须记住的事实、偏好、约束、已确认结论、分歧和未解决问题；不要复述过程，不要添加新信息。'
    void island.llmComplete({ baseUrl: L.baseUrl, apiKey: L.apiKey, model: L.model }, system, conversationToMarkdown(msgs).slice(0, 40000), false).then((res) => {
      if (!res.ok || !res.text?.trim()) { showToast(res.error || '会话记忆压缩失败'); return }
      patchAskBranchMeta(branchId, (branch) => ({ ...branch, memory: res.text!.trim(), updatedAt: Date.now() }))
      showToast(activeAskBranchRef.current.id === branchId ? '长期会话记忆已更新，后续轮次会持续携带' : '记忆压缩已完成，结果保存在发起操作的会话分支')
    }).catch((error) => showToast('会话记忆压缩失败：' + String(error)))
  }, [patchAskBranchMeta, showToast])

  const mergeAskBranch = useCallback((id: number): void => {
    const source = askSessions.find((session) => session.id === id)
    if (!source) return
    const L = llmRef.current
    if (!llmUsable(L, L.provider)) { showToast('请先配置可用的问答模型（本地端点无需 Key，选好模型即可）'); return }
    const targetBranchId = activeAskBranchRef.current.id
    showToast(`正在合并分支「${source.title}」…`)
    const system = '你是会话分支合并器。只输出可直接放进长期会话记忆的简体中文 Markdown，不要寒暄，不要编造。'
    void island.llmComplete({ baseUrl: L.baseUrl, apiKey: L.apiKey, model: L.model }, system, branchMergePrompt(source.title, source.msgs), false).then((res) => {
      if (!res.ok || !res.text?.trim()) { showToast(res.error || '分支合并失败'); return }
      patchAskBranchMeta(targetBranchId, (branch) => ({
        ...branch,
        memory: [branch.memory?.trim(), `## 合并自「${source.title}」\n${res.text!.trim()}`].filter(Boolean).join('\n\n'),
        updatedAt: Date.now()
      }))
      showToast(activeAskBranchRef.current.id === targetBranchId ? '分支结论已合并进当前会话记忆' : '分支合并已完成，结果保存在发起操作的目标分支')
    }).catch((error) => showToast('分支合并失败：' + String(error)))
  }, [askSessions, patchAskBranchMeta, showToast])

  const saveAskKnowledge = useCallback(async (scope: 'message' | 'conversation' | 'selection', msgIndex?: number, selectedText?: string): Promise<{ ok: boolean; message: string }> => {
    const embed = embedConfigRef.current
    if (!embed.baseUrl.trim() || !embed.model.trim()) return { ok: false, message: '请先在知识库面板配置 Base URL 与 Embedding 模型（本地端点无需 Key）' }
    const msgs = threadsRef.current.ask || []
    let title = activeAskBranchRef.current.title || '问答会话'
    let content = ''
    let sourceKey = `${activeAskBranchRef.current.id}:conversation`
    if (scope === 'selection') {
      content = selectedText?.trim() || ''
      title += ' · 摘录'
      sourceKey = `${activeAskBranchRef.current.id}:selection:${Date.now()}`
    } else if (scope === 'message' && msgIndex != null && msgs[msgIndex]) {
      content = conversationToMarkdown([msgs[msgIndex]])
      title += msgs[msgIndex].role === 'agent' ? ' · 回答' : ' · 提问'
      sourceKey = `${activeAskBranchRef.current.id}:message:${msgIndex}`
    } else {
      content = [activeAskBranchRef.current.instruction ? `# 会话指令\n${activeAskBranchRef.current.instruction}` : '', activeAskBranchRef.current.memory ? `# 长期记忆\n${activeAskBranchRef.current.memory}` : '', conversationToMarkdown(msgs)].filter(Boolean).join('\n\n')
    }
    if (!content.trim()) return { ok: false, message: '没有可保存的会话内容' }
    try {
      const result = await island.kbAddText(embed, title, content, sourceKey)
      if (!result.ok) return { ok: false, message: result.error || '写入知识库失败' }
      refreshKb()
      return { ok: true, message: `已写入本地知识库 · ${result.added || 0} 个向量块` }
    } catch (error) {
      return { ok: false, message: '写入知识库失败：' + String(error) }
    }
  }, [refreshKb])

  const advanceAsk = useCallback(async (msgIndex: number, action: string, deep: boolean): Promise<void> => {
    const msgs = threadsRef.current.ask || []
    if (!msgs[msgIndex] || msgs[msgIndex].role !== 'agent') return
    const branchId = activeAskBranchRef.current.id
    const analysisMethod = analysisMethodById(action, analysisMethodDefs)
    const analysisDeep = deep || DEEP_ANALYSIS_ACTIONS.has(action)
    // 消息身份：流式/删除/重答会让下标漂移，回填前必须确认还是同一条回答
    const targetTs = msgs[msgIndex]?.ts
    const question = [...msgs.slice(0, msgIndex)].reverse().find((message) => message.role === 'user' && message.text?.trim())?.text?.trim() || ''
    const branchInstruction = activeAskBranchRef.current.instruction?.trim() || ''
    const targetAnswer = conversationToMarkdown([msgs[msgIndex]]).slice(0, 18000)
    const context = [
      question ? `【用户问题】\n${question}` : '',
      branchInstruction ? `【会话规则】\n${branchInstruction}` : '',
      `【目标回答】\n${targetAnswer}`
    ].filter(Boolean).join('\n\n')
    // 统一输出契约只用于分析类方法；suggest 要求纯 JSON，不追加。
    const prompt = `${analysisMethod.prompt}\n\n${action === 'suggest' ? '' : `${ANALYSIS_OUTPUT_RULE}\n\n`}${context}`
    const createdAt = Date.now()
    const analysisId = `${action}:${createdAt}`
    const attachAnalysis = (blocks: Block[], streaming = false): void => {
      patchAskBranchMessages(branchId, (messages) => {
        const target = messages[msgIndex]
        if (!target || target.role !== 'agent' || (targetTs != null && target.ts !== targetTs)) return messages
        return upsertAnswerAnalysis(messages, msgIndex, {
          id: analysisId, action, label: analysisMethod.label, blocks, createdAt, streaming
        })
      })
    }
    // 流式中的活消息 → 分析卡 blocks（思考折叠 + 正文；保持同一张卡逐步长出来）
    const liveBlocks = (message: ChatMessage): Block[] => {
      const live = message.live
      if (!live) return []
      const blocks: Block[] = []
      if (live.think.trim()) blocks.push({ t: 'think', text: live.think })
      if (live.text.trim()) blocks.push({ t: 'p', text: live.text })
      return blocks
    }
    // 失败也留下痕迹：面板点击后立即关闭且原实现只有 4.2s toast，用户会以为"什么都没发生"
    const fail = (message: string): void => {
      attachAnalysis([{ t: 'note', text: `⚠ ${analysisMethod.label}失败：${message}` }])
      showToast(`${analysisMethod.label}失败：${message}`)
    }
    // 本机 Agent 引擎（Claude Code / Codex）不依赖云端 Key：分析同样交给它执行
    if (askEngineRef.current !== 'llm') {
      const eng = askEngineRef.current as 'claude' | 'codex'
      const label = eng === 'claude' ? 'Claude Code' : 'Codex'
      showToast(`正在用本机 ${label} 执行${analysisMethod.label}…`)
      if (action === 'suggest') {
        await runAgentStream(eng, prompt, false, [], () => {}, (blocks) => {
          const text = blocks.filter((b) => b.t === 'p' || b.t === 'code' || b.t === 'ul').map((b) => b.text || (b.items || []).join('\n')).join('\n').trim()
          if (!text) { fail(`本机 ${label} 未返回内容`); return }
          // 本机 Agent 收尾常把 JSON 数组塞进一个 p 块：先按 JSON 解，失败再按行降级
          let list: string[] = []
          try {
            const s = text.indexOf('['), e = text.lastIndexOf(']')
            const parsed = JSON.parse(s >= 0 && e > s ? text.slice(s, e + 1) : text)
            if (Array.isArray(parsed)) list = parsed.map(String).map((item) => item.trim()).filter(Boolean).slice(0, 4)
          } catch { list = text.split(/\r?\n/).map((line) => line.replace(/^[-*\d.)\s]+/, '').trim()).filter(Boolean).slice(0, 4) }
          patchAskBranchMessages(branchId, (messages) => {
            const target = messages[msgIndex]
            if (!target || target.role !== 'agent' || (targetTs != null && target.ts !== targetTs)) return messages
            return messages.map((message, index) => index === msgIndex ? { ...message, suggestions: list } : message)
          })
        }, 'default')
        return
      }
      attachAnalysis([], true)
      await runAgentStream(eng, prompt, false, [], (message) => attachAnalysis(liveBlocks(message), true), (blocks) => {
        attachAnalysis(blocks, false)
        analysisRunsRef.current.delete(analysisId)
      }, 'default', (runId) => analysisRunsRef.current.set(analysisId, { engine: eng, runId }))
      return
    }
    if (action === 'suggest') {
      const L = llmRef.current
      if (!llmUsable(L, L.provider)) { showToast('请先配置可用的问答模型（本地端点无需 Key，选好模型即可）'); return }
      const history = historyFromThread(msgs.slice(0, msgIndex + 1), 16, activeAskBranchRef.current.memory || '')
      const res = await island.llmComplete({ baseUrl: L.baseUrl, apiKey: L.apiKey, model: L.model }, '只输出一个 JSON 字符串数组，不要解释。', prompt, false, history)
      if (!res.ok || !res.text) { showToast(res.error || '下一问生成失败'); return }
      let suggestions: string[] = []
      try {
        const start = res.text.indexOf('['), end = res.text.lastIndexOf(']')
        const parsed = JSON.parse(start >= 0 && end > start ? res.text.slice(start, end + 1) : res.text)
        if (Array.isArray(parsed)) suggestions = parsed.map(String).map((item) => item.trim()).filter(Boolean).slice(0, 4)
      } catch { suggestions = res.text.split(/\r?\n/).map((line) => line.replace(/^[-*\d.)\s]+/, '').trim()).filter(Boolean).slice(0, 4) }
      patchAskBranchMessages(branchId, (messages) => {
        const target = messages[msgIndex]
        if (!target || target.role !== 'agent' || (targetTs != null && target.ts !== targetTs)) return messages
        return messages.map((message, index) => index === msgIndex ? { ...message, suggestions } : message)
      })
      return
    }
    const history = historyFromThread(msgs.slice(0, msgIndex + 1), 16, activeAskBranchRef.current.memory || '')
    if (action === 'ground') {
      try {
        await new Promise<void>((resolve, reject) => {
          void runKbReply(prompt, analysisDeep, history, branchInstruction, (blocks) => { attachAnalysis(blocks || []); resolve() }).catch(reject)
        })
      } catch (error) { fail(String(error)) }
      return
    }
    const L = llmRef.current
    if (!llmUsable(L, L.provider)) { showToast('请先配置可用的问答模型（本地端点无需 Key，选好模型即可）'); return }
    const system = '你是回答分析助手。只处理用户指定的目标回答，输出简体中文 Markdown；不要假装这是一次新的用户提问。' + (branchInstruction.trim() ? `\n\n本会话规则：\n${branchInstruction.trim()}` : '')
    const cfg = { baseUrl: L.baseUrl, apiKey: L.apiKey, model: L.model }
    attachAnalysis([], true)
    await runCloudStream(cfg, system, prompt, analysisDeep, history, (message) => attachAnalysis(liveBlocks(message), true), (blocks) => {
      attachAnalysis(blocks, false)
      analysisRunsRef.current.delete(analysisId)
    }, (runId) => analysisRunsRef.current.set(analysisId, { engine: 'llm', runId }))
  }, [analysisMethodDefs, patchAskBranchMessages, runAgentStream, runCloudStream, runKbReply, showToast])

  const councilModels = useMemo(() => {
    const currentConfig = { provider: llm.provider, model: llm.model, baseUrl: llm.baseUrl, apiKey: llm.apiKey }
    const current = llm.apiKey && llm.model ? [{ id: 'current', label: llmModelLabel(llm) }] : []
    const saved = llm.saved
      .filter((config) => config.apiKey && config.model && !providerConfigEquals(config, currentConfig))
      .map((config) => ({ id: `saved:${config.id}`, label: config.name }))
    return [...current, ...saved].slice(0, 8)
  }, [llm.apiKey, llm.baseUrl, llm.model, llm.provider, llm.saved])

  const runAskCouncil = useCallback(async (mode: 'parallel' | 'consensus' | 'debate', modelIds: string[], deep: boolean): Promise<void> => {
    const branchId = activeAskBranchRef.current.id
    const stableMessages = (threadsRef.current.ask || []).map((message, index) => ({ message, index })).filter(({ message }) => !message.typing && !message.live)
    const msgs = stableMessages.map(({ message }) => message)
    const lastUserEntry = [...stableMessages].reverse().find(({ message }) => message.role === 'user' && message.text?.trim())
    const lastUser = lastUserEntry?.message
    if (!lastUser?.text) { showToast('先提出一个问题，再启动多模型讨论'); return }
    const L = llmRef.current
    const allConfigs = [
      { id: 'current', label: llmModelLabel(L), provider: L.provider, baseUrl: L.baseUrl, apiKey: L.apiKey, model: L.model },
      ...L.saved.map((config) => ({ id: `saved:${config.id}`, label: config.name, provider: config.provider, baseUrl: config.baseUrl, apiKey: config.apiKey, model: config.model }))
    ]
    const configs = modelIds
      .map((id) => allConfigs.find((config) => config.id === id))
      .filter((config): config is NonNullable<typeof config> => !!config?.apiKey && !!config.model)
      .filter((config, index, values) => values.findIndex((candidate) => providerConfigEquals(candidate, config)) === index)
    if (configs.length < 2) { showToast('多模型讨论至少需要两个已配置模型'); return }
    const lastUserStableIndex = stableMessages.indexOf(lastUserEntry!)
    const targetAgentEntry = stableMessages.find(({ message }, index) => index > lastUserStableIndex && message.role === 'agent')
    if (!targetAgentEntry) { showToast('当前问题还没有可附着的回答'); return }
    const targetAgentTs = targetAgentEntry.message.ts
    const history = historyFromThread(msgs.slice(0, lastUserStableIndex), 16, activeAskBranchRef.current.memory || '')
    const instruction = activeAskBranchRef.current.instruction?.trim()
    const system = systemFor('ask', deep) + (instruction ? `\n\n本会话额外指令：\n${instruction}` : '')
    try {
      const variants = await Promise.all(configs.map(async (config) => {
        const result = await island.llmComplete(config, system, lastUser.text!, deep, history)
        let blocks = result.ok ? (parseBlocks(result.text) || looseBlocks(result.text)) : [{ t: 'note' as const, text: result.error || `${config.label} 请求失败` }]
        if (result.reasoning) blocks = [{ t: 'think' as const, text: result.reasoning }, ...blocks]
        return { id: config.id, label: config.label, blocks }
      }))
      let summaryBlocks: Block[] | undefined
      if (mode !== 'parallel') {
        const body = variants.map((variant, index) => `【候选 ${index + 1} · ${variant.label}】\n${conversationToMarkdown([{ role: 'agent', blocks: variant.blocks }])}`).join('\n\n')
        const moderator = mode === 'consensus'
          ? '比较这些候选回答，提炼共识，保留必要分歧，给出一份更可靠且可执行的最终回答。'
          : '主持一轮模型辩论：指出候选答案的核心分歧、各自最强论据、共同盲区，并给出你的裁决。'
        // 当前设置可能在讨论期间被清空或未被选中；主持请求使用本轮已校验的第一个配置。
        const moderatorConfig = configs[0]
        const result = await island.llmComplete(moderatorConfig, system, `${moderator}\n\n原问题：${lastUser.text}\n\n${body.slice(0, 45000)}`, deep, history)
        summaryBlocks = result.ok ? (parseBlocks(result.text) || looseBlocks(result.text)) : [{ t: 'note', text: result.error || '主持模型请求失败' }]
      }
      const createdAt = Date.now()
      patchAskBranchMessages(branchId, (messages) => {
        const target = messages[targetAgentEntry.index]
        if (!target || target.role !== 'agent' || (targetAgentTs != null && target.ts !== targetAgentTs)) return messages
        const withVariants = messages.map((message, index) => index === targetAgentEntry.index ? { ...message, variants } : message)
        return summaryBlocks
          ? upsertAnswerAnalysis(withVariants, targetAgentEntry.index, { id: `council:${createdAt}`, action: 'council', label: mode === 'consensus' ? '多模型汇总' : '分歧比较', blocks: summaryBlocks, createdAt })
          : withVariants
      })
      showToast(activeAskBranchRef.current.id === branchId
        ? (mode === 'parallel' ? '候选回答已附加到原回答' : '多模型结论已附加到原回答')
        : '多模型讨论已完成，结果保存在发起讨论的会话分支')
    } catch (error) {
      showToast(`多模型讨论失败：${String(error)}`)
    }
  }, [patchAskBranchMessages, showToast])

  const adoptAskVariant = useCallback((msgIndex: number, variantId: string): void => {
    setThreads((all) => ({
      ...all,
      ask: (all.ask || []).map((message, index) => {
        if (index !== msgIndex) return message
        const variant = message.variants?.find((item) => item.id === variantId)
        return variant ? { ...message, blocks: variant.blocks } : message
      })
    }))
    showToast('已采用该模型回答，后续对话将以它作为主上下文')
  }, [showToast])

  const convFor = useCallback((key: string, placeholder: string, quick?: string[], deep = false): ChatProps => ({
    messages: threads[key] || [],
    composer: getComposer(key),
    placeholder,
    quickReplies: quick,
    // 问答区消息历史更高：标准 420px，大尺寸 620px 固定，仅真全屏才绑 100vh（覆盖层铺满窗口时 100vh 会突变，不能用）。
    // 全屏扣除量收紧到 305px（头部工具条 ~44 + 输入区峰值 ~130 + 头/尾余量）——让气泡区吃满高度、输入框下移贴底，消除底部空白。
    maxH: key === 'ask' ? (fullscreen ? 'calc(100vh - 305px)' : settings.largeSize ? 620 : 420) : undefined,
    onQuick: (t) => key === 'ask'
      ? pushAndReply(key, t, [], deep, [], getComposer(key).answerMethodId)
      : sendPreset(key, t, deep),
    onText: (v) => patchComposer(key, { text: v }),
    onSend: () => sendMessage(key, deep),
    answerMethodId: key === 'ask' ? getComposer(key).answerMethodId : undefined,
    onAnswerMethodChange: key === 'ask' ? (answerMethodId) => patchComposer(key, { answerMethodId }) : undefined,
    answerMethods: key === 'ask' ? answerMethodDefs : undefined,
    analysisMethods: key === 'ask' ? analysisMethodDefs : undefined,
    onCancelAnalysis: key === 'ask' ? cancelAnalysis : undefined,
    onSaveAnalysisNote: key === 'ask' ? saveAnalysisNote : undefined,
    onAttach: (type, payload) => onAttach(key, type, payload),
    onRemoveAtt: (i) => onRemoveAtt(key, i),
    // 引用追问仅问答区开启（框选 AI 回复 → 备注 → 贴入输入区）
    enableQuote: key === 'ask',
    // 就地追问仅问答区开启：问答嵌套在该条回答气泡内，上下文仍含整段主对话
    onFollowUp: key === 'ask' ? (mi: number, text: string): void => followUpReply(key, mi, text, deep) : undefined,
    quotes: quotes[key] || [],
    onAddQuote: (q) => addQuote(key, q),
    onRemoveQuote: (id) => removeQuote(key, id),
    // 本地 Agent 生效时列出 `/` 命令与技能；云端模型没有斜杠命令
    slashItems: key === 'ask' && askEngine !== 'llm' ? agentSlash : undefined,
    slashPrompts: key === 'ask' && askEngine === 'llm' ? quickPrompts : undefined,
    branch: key === 'ask' ? {
      activeId: activeAskBranch.id,
      title: activeAskBranch.title,
      parentId: activeAskBranch.parentId,
      branches: [
        { id: activeAskBranch.id, title: activeAskBranch.title, parentId: activeAskBranch.parentId, forkAt: activeAskBranch.forkAt, active: true },
        ...askSessions.map((session) => ({ id: session.id, title: session.title, parentId: session.parentId, forkAt: session.forkAt }))
      ]
    } : undefined,
    onFork: key === 'ask' ? askFork : undefined,
    onSwitchBranch: key === 'ask' ? askSwitch : undefined,
    onRenameBranch: key === 'ask' ? renameAskBranch : undefined,
    onMergeBranch: key === 'ask' ? mergeAskBranch : undefined,
    onExportThread: key === 'ask' ? exportAskThread : undefined,
    memory: key === 'ask' ? activeAskBranch.memory || '' : undefined,
    instruction: key === 'ask' ? activeAskBranch.instruction || '' : undefined,
    onSetMemory: key === 'ask' ? (memory) => setActiveAskBranch((branch) => ({ ...branch, memory, updatedAt: Date.now() })) : undefined,
    onSetInstruction: key === 'ask' ? (instruction) => setActiveAskBranch((branch) => ({ ...branch, instruction, updatedAt: Date.now() })) : undefined,
    onCompressContext: key === 'ask' ? compressAskContext : undefined,
    onSetContextMode: key === 'ask' ? setAskContextMode : undefined,
    onSaveKnowledge: key === 'ask' ? saveAskKnowledge : undefined,
    councilModels: key === 'ask' ? councilModels : undefined,
    onCouncil: key === 'ask' ? (mode, ids) => runAskCouncil(mode, ids, deep) : undefined,
    onAdoptVariant: key === 'ask' ? adoptAskVariant : undefined,
    onAdvance: key === 'ask' ? (index, action) => advanceAsk(index, action, deep) : undefined,
    // 气泡「更多」→「存为提示词」：复用问答沉淀 saveAskReplyPrompt（tidyPromptText + 密钥警示 + source:'ask'）。
    // 它的 const 声明在本 useCallback 之后（不能进 deps——求值即 TDZ）；但其自身仅依赖稳定 showToast，
    // 闭包捕获无过期风险；convFor 只在下方 JSX 渲染期调用，届时声明已初始化。
    onSaveAsPrompt: key === 'ask' ? saveAskReplyPrompt : undefined,
    onRegenerate: key === 'ask' ? (index) => regenerateAsk(index, deep) : undefined,
    onEditResend: key === 'ask' ? (index, value) => editResendAsk(index, value, deep) : undefined,
    onDeleteTurn: key === 'ask' ? deleteAskTurn : undefined,
    onContinue: key === 'ask' ? (index) => continueAsk(index, deep) : undefined,
    onUseSuggestion: key === 'ask' ? (value) => patchComposer(key, { text: value }) : undefined,
    busy: key === 'ask' ? conversationBusy(threads[key] || []) : undefined
  }), [threads, quotes, getComposer, pushAndReply, sendPreset, followUpReply, patchComposer, sendMessage, onAttach, onRemoveAtt, addQuote, removeQuote, settings.largeSize, fullscreen, activeAskBranch, askSessions, askFork, askSwitch, renameAskBranch, mergeAskBranch, exportAskThread, compressAskContext, setAskContextMode, saveAskKnowledge, councilModels, runAskCouncil, adoptAskVariant, advanceAsk, answerMethodDefs, analysisMethodDefs, agentSlash, askEngine, regenerateAsk, editResendAsk, deleteAskTurn, continueAsk, saveAnalysisNote, cancelAnalysis, quickPrompts])

  // ===== LLM 设置 =====
  const setLlmField = (f: 'model' | 'baseUrl' | 'apiKey', v: string): void => setLlm((s) => ({
    ...s,
    ...patchProviderDraft(s, { [f]: v }),
    testStatus: 'idle',
    testMsg: ''
  }))
  const setProvider = (k: string): void => {
    setLlm((s) => ({ ...s, ...switchProviderSettings(s, k), testStatus: 'idle', testMsg: '' }))
  }
  // ===== 型号列表：新增（并设为当前）/ 删除 / 点选 =====
  const addModel = (name: string): void =>
    setLlm((s) => {
      const list = s.modelLists[s.provider] || []
      const next = { ...s, modelLists: list.includes(name) ? s.modelLists : { ...s.modelLists, [s.provider]: [...list, name] } }
      return { ...next, ...patchProviderDraft(next, { model: name }), testStatus: 'idle', testMsg: '' }
    })
  const removeModel = (name: string): void =>
    setLlm((s) => {
      const list = (s.modelLists[s.provider] || []).filter((m) => m !== name)
      const next = { ...s, modelLists: { ...s.modelLists, [s.provider]: list } }
      return s.model === name
        ? { ...next, ...patchProviderDraft(next, { model: list[0] || '' }), testStatus: 'idle', testMsg: '' }
        : next
    })
  const pickModel = (name: string): void => setLlm((s) => ({ ...s, ...patchProviderDraft(s, { model: name }), testStatus: 'idle', testMsg: '' }))
  const syncLlmModels = (): void => {
    const { provider, baseUrl, apiKey, model } = llm
    setLlm((s) => ({ ...s, testStatus: 'testing', testMsg: '正在读取可用模型…' }))
    island.llmListModels({ baseUrl, apiKey, model }).then((r) => {
      setLlm((s) => {
        // 用户可能在请求期间切换了供应商，旧请求不得污染新面板。
        if (s.provider !== provider || s.baseUrl !== baseUrl || s.apiKey !== apiKey) return s
        if (!r.ok || !r.models?.length) {
          return { ...s, testStatus: 'fail', testMsg: r.error || '未读取到可用模型' }
        }
        const list = [...new Set([...r.models, ...(s.modelLists[provider] || [])])]
        const next = { ...s, modelLists: { ...s.modelLists, [provider]: list } }
        const selected = list.includes(s.model) ? s.model : list[0] || ''
        return {
          ...next,
          ...patchProviderDraft(next, { model: selected }),
          testStatus: 'ok',
          testMsg: `已同步 ${r.models.length} 个可用模型`
        }
      })
    }).catch((e: unknown) => {
      setLlm((s) => s.provider === provider && s.baseUrl === baseUrl && s.apiKey === apiKey
        ? { ...s, testStatus: 'fail', testMsg: String(e) }
        : s)
    })
  }
  const testLlm = (): void => {
    const { provider, baseUrl, apiKey, model } = llm
    setLlm((s) => ({ ...s, testStatus: 'testing', testMsg: '正在连接…' }))
    island.llmTest({ baseUrl, apiKey, model }).then((r) => {
      setLlm((s) => s.provider === provider && s.baseUrl === baseUrl && s.apiKey === apiKey && s.model === model
        ? { ...s, testStatus: r.ok ? 'ok' : 'fail', testMsg: r.msg }
        : s)
    }).catch((e: unknown) => {
      setLlm((s) => s.provider === provider && s.baseUrl === baseUrl && s.apiKey === apiKey && s.model === model
        ? { ...s, testStatus: 'fail', testMsg: String(e) }
        : s)
    })
  }
  const saveLlm = (): void => setLlm((s) => ({ ...s, ...saveProviderSettings(s), testStatus: 'idle', testMsg: '' }))
  const loadLlm = (id: number): void => setLlm((s) => ({ ...s, ...loadProviderSettings(s, id), testStatus: 'idle', testMsg: '' }))
  const deleteLlm = (id: number): void => setLlm((s) => ({ ...s, saved: s.saved.filter((x) => x.id !== id) }))

  // ===== 灵感便签：AI 生成 / AI 语义搜索 / 手动增删改 =====
  const noteAdd = useCallback((): StickyNote => {
    const now2 = Date.now()
    const n: StickyNote = { id: now2, emoji: '📝', title: '新便签', md: '在这里写下你的灵感…\n\n- 支持 **Markdown**\n- 代码块 / 链接 / 图片外链', color: 'emerald', tags: [], createdAt: now2, updatedAt: now2 }
    setNotes((l) => [n, ...l])
    return n
  }, [])
  const noteUpdate = useCallback((n: StickyNote): void => {
    setNotes((l) => l.map((x) => (x.id === n.id ? n : x)))
  }, [])
  // patch 基于 setState updater 内的最新便签计算（含函数式 patch），异步回写不会覆盖期间的并发修改
  const notePatch = useCallback((id: number, patch: Partial<StickyNote> | ((cur: StickyNote) => Partial<StickyNote>)): void => {
    setNotes((l) => l.map((x) => {
      if (x.id !== id) return x
      const q = typeof patch === 'function' ? patch(x) : patch
      const keys = Object.keys(q)
      // 空补丁/等值补丁不 bump updatedAt：否则点开再保存、任务锚点失效都会把便签顶到“最近更新”最前
      if (!keys.length) return x
      const changed = keys.some((k) => {
        const before = (x as unknown as Record<string, unknown>)[k]
        const after = (q as unknown as Record<string, unknown>)[k]
        return Array.isArray(before) || Array.isArray(after) ? JSON.stringify(before) !== JSON.stringify(after) : before !== after
      })
      return changed ? { ...x, ...q, updatedAt: Date.now() } : x
    }))
  }, [])
  // 钉屏浮贴跟随便签状态同步：主进程对不存在的窗口是 no-op，因此推全部便签；
  // 回收站里的便签要关闭浮贴，避免桌面一直显示已删除内容。
  useEffect(() => {
    for (const n of notes) {
      if (n.trashed) island.closeSticky(n.id)
      else island.stickyPush({ id: n.id, emoji: n.emoji, title: n.title, md: n.md, color: n.color })
    }
  }, [notes])
  const noteAddFull = useCallback((n: StickyNote): void => setNotes((l) => [n, ...l]), [])
  const pinNoteDesktop = useCallback((n: StickyNote): void => {
    island.toggleSticky({ id: n.id, emoji: n.emoji, title: n.title, md: n.md, color: n.color })
  }, [])
  const openStudioNote = useCallback((n: StickyNote): void => { setRevealed(true); setStudio({ id: n.id, title: n.title, md: n.md }) }, [])
  const noteDelete = useCallback((id: number): void => setNotes((l) => l.map((x) => (x.id === id && !x.locked ? { ...x, trashed: true, trashedAt: Date.now() } : x))), []) // 软删到回收站；锁定便签不参与
  const noteTogglePin = useCallback((id: number): void => setNotes((l) => l.map((x) => (x.id === id ? { ...x, pinned: !x.pinned } : x))), [])
  const noteStar = useCallback((id: number): void => setNotes((l) => l.map((x) => (x.id === id ? { ...x, starred: !x.starred } : x))), [])
  const noteRestore = useCallback((id: number): void => setNotes((l) => l.map((x) => (x.id === id ? { ...x, trashed: false, trashedAt: undefined } : x))), [])
  const notePurge = useCallback((id: number): void => setNotes((l) => l.filter((x) => x.id !== id || x.locked || !x.trashed)), []) // 只允许物理删除回收站里的便签：普通便签即使被误传 id 也不会丢
  const noteBatchColor = useCallback((ids: number[], color: string): void => setNotes((l) => l.map((x) => (ids.includes(x.id) && !x.locked ? { ...x, color, updatedAt: Date.now() } : x))), [])
  const noteBatchTrash = useCallback((ids: number[]): void => setNotes((l) => l.map((x) => (ids.includes(x.id) && !x.locked ? { ...x, trashed: true, trashedAt: Date.now() } : x))), [])
  // AI 生成：文本直接整理；URL 先抓正文再整理
  const aiCreateNote = useCallback(async (input: string): Promise<string> => {
    let content = input
    let source: string | undefined
    if (/^https?:\/\/\S+$/i.test(input)) {
      const r = await island.fetchUrlText(input)
      if (!r.ok || !r.text) return `抓取网页失败：${r.error || '未知错误'}`
      source = input
      const markdownText = String(r.markdown || '').trim()
      const plainText = String(r.text || '').trim()
      // 有些站点 article 容器只抓到摘要，但纯文本兜底更完整：取更长的那份，宁全文不摘要
      const md = (markdownText.length >= plainText.length ? markdownText : plainText)
        .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim()
      // 剪藏永远不要走 AI 摘要：摘要会把完整原文变成“总结 + 链接”。提取不到正文就如实报错。
      if (md.length < 80) return `抓取失败：${r.error || '网页正文为空（可能是动态渲染或需要登录）'}`
      const now = Date.now()
      const title = (r.title || md.split('\n').find((line) => line.trim()) || '网页剪藏').replace(/^#+\s*/, '').slice(0, 80)
      setNotes((l) => [{ id: now, emoji: '🔗', title, md, color: 'sky', tags: ['剪藏'], createdAt: now, updatedAt: now, source }, ...l])
      return `✓ 已剪藏「${title}」（${noteTextLength(md)} 字，含 ${(md.match(/!\[[^\]]*\]\([^)]+\)/g) || []).length} 张图）`
    }
    const L = llmRef.current
    if (!llmUsable(L, L.provider)) return '请先在 设置 › 问答助手模型 里配置模型（本地端点无需 Key）'
    // continueOnLength：长文排版输出超过模型上限时自动续写，避免只写回前 1/4
    const res = await island.llmComplete({ baseUrl: L.baseUrl, apiKey: L.apiKey, model: L.model }, noteSystemPrompt(), content.slice(0, 24000), true, undefined, true)
    if (!res.ok) return `AI 请求失败：${res.error || '未知错误'}`
    const parsed = parseAiNote(res.text)
    if (!parsed) return 'AI 返回的格式无法解析，请重试一次'
    const now2 = Date.now()
    setNotes((l) => [{ id: now2, ...parsed, source, createdAt: now2, updatedAt: now2 }, ...l] )
    return `✓ 已生成「${parsed.title}」`
  }, [])
  // AI 语义搜索：返回匹配 id；AI 不可用返回 null（界面回退关键词过滤）
  const aiSearchNotes = useCallback(async (q: string): Promise<number[] | null> => {
    const L = llmRef.current
    const list = notesRef.current.filter((n) => !n.trashed)
    if (!llmUsable(L, L.provider) || list.length === 0) return null
    const res = await island.llmComplete({ baseUrl: L.baseUrl, apiKey: L.apiKey, model: L.model }, '你是精准的检索助手，只输出 JSON 数组，不输出任何其它文字。', noteSearchPrompt(list, q), false)
    if (!res.ok) return null
    return parseSearchIds(res.text)
  }, [])

  // ===== RSS 资讯：逐条流水线（照参考站的做法）=====
  // 每条依次：抓正文全文 → 单条 LLM（严格评分 + 分类 + 点评 + 基于全文的 300-500 字详细总结）→ 落地。
  // 达到阈值的进「精选」，低分的只留在「全部」。今天的优先处理；单轮最多 20 条控费。
  const procBusyRef = useRef(false)
  const processPipeline = useCallback(async (): Promise<void> => {
    const L = llmRef.current
    if (procBusyRef.current || !feedAiRef.current || !llmUsable(L, L.provider)) return
    procBusyRef.current = true
    try {
      const d0 = new Date(); const today = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate()).getTime()
      // 队列：未处理的，今天的排前（新→旧），其后按时间新→旧
      const queue = feedItemsRef.current
        .filter((i) => !i.processed && !i.procError)
        .sort((a, b) => Number(b.pubDate >= today) - Number(a.pubDate >= today) || b.pubDate - a.pubDate)
        .slice(0, 20)
      setFeedProc({ active: true, current: '', done: 0, total: queue.length })
      let failed = 0
      for (let i = 0; i < queue.length; i++) {
        // 中途关掉 AI 流水线/切到不可用模型：立即停止，别继续产生抓取与模型调用费用
        if (!feedAiRef.current || !llmUsable(llmRef.current, llmRef.current.provider)) {
          if (i > 0) showToast(`AI 流水线已停止，剩余 ${queue.length - i} 条未处理`)
          break
        }
        const item = queue[i]
        setFeedProc({ active: true, current: item.title.slice(0, 40), done: i, total: queue.length })
        // ① 抓正文（失败回退 RSS 摘要，如实降级）
        let fullText = item.desc || ''
        try {
          const r = await island.fetchUrlText(item.link)
          if (r.ok && r.text && r.text.length > (item.desc?.length || 0)) fullText = r.text
        } catch { /* 保底用摘要 */ }
        // ② 单条评审（严格把关 + 达标才写详细总结）
        const res = await island.llmComplete(
          { baseUrl: L.baseUrl, apiKey: L.apiKey, model: L.model },
          '你是严格的科技主编，只输出 JSON。',
          processPrompt(item, fullText || '（未能获取正文，仅凭标题判断，从严打分）', feedInterestsRef.current, feedMinRef.current),
          true
        )
        const parsed = res.ok ? parseProcess(res.text) : null
        const currentItem = feedItemsRef.current.find((x) => x.id === item.id)
        const pinnedIntelligence = !!currentItem && (currentItem.fav === true || !!currentItem.signalStatus || (currentItem.projectIds?.length || 0) > 0)
        // ③ 逐条落地。低于门槛只影响“精选”视图，不能物理删除/拉黑（用户降低门槛后要能找回）
        if (parsed) {
          setFeedItems((list) => list.map((it) => (it.id === item.id ? { ...it, processed: true, procError: undefined, score: parsed.score, tag: parsed.tag, brief: parsed.brief, summary: parsed.summary || undefined } : it)))
        } else {
          // 失败不能标记 processed：保留原条目并记录原因，用户可手动重试；绝不静默丢文章
          failed++
          const why = res.ok ? 'AI 返回格式无法解析' : (res.error || 'AI 请求失败')
          setFeedItems((list) => list.map((it) => (it.id === item.id ? { ...it, procError: why } : it)))
        }
        await new Promise((r) => setTimeout(r, 250))
      }
      if (failed) showToast(`资讯评分失败 ${failed} 条（已保留，可在条目上重试）`)
    } finally {
      procBusyRef.current = false
      setFeedProc((s) => ({ ...s, active: false, current: '' }))
    }
  }, [showToast])

  // X 长文专用流水线：第三方 RSS 桥（FxTwitter/xgo/RSSHub）→ 全文 → 用户给定评分规则 → 只收 S/A
  const xLongBusyRef = useRef(false)
  const processXLong = useCallback(async (): Promise<void> => {
    const src = feedSourcesRef.current.find((s) => s.id === 'x-long' && s.enabled && s.url.trim())
    const L = llmRef.current
    if (!src || xLongBusyRef.current || !feedAiRef.current || !llmUsable(L, L.provider)) return
    xLongBusyRef.current = true
    setXLongBusy(true)
    setXLongNote('')
    try {
      const res = await island.rssFetchFull(src.url.trim())
      if (!res.ok) {
        const why = String(res.error || 'X 长文源抓取失败').slice(0, 200)
        setFeedSourceErrors((e) => ({ ...e, 'x-long': why }))
        setXLongNote(`抓取失败：${why}`)
        showToast(`X 长文源抓取失败：${why.slice(0, 80)}`)
        return
      }
      const known = new Set(feedItemsRef.current.map((i) => i.id))
      const hidden = new Set(feedHiddenRef.current)
      const unseen = (res.items || []).filter((it) => !known.has(linkId(it.link)) && !hidden.has(linkId(it.link)))
      if (!unseen.length) {
        const note = '已是最新：源里没有未评过的条目（换源或稍后等新推文）'
        setXLongNote(note)
        showToast(`X 长文：${note}`)
        return
      }
      // 不同 RSS 桥给的 description 长度差别很大：FxTwitter 多数带全文，xgo/RSSHub 常常只有摘要。
      // 先用所有长预览（最多 8 篇）——不能只看“最新的 30 条”，否则前面全是短推时，
      // 更早的长文永远轮不到，用户会看到每轮都是 0 篇。
      const longOnes: { title: string; link: string; pubDate: number; text: string }[] = []
      const screened: string[] = []
      let examined = 0
      for (const it of unseen) {
        const text = String(it.desc || '').trim()
        if (text.length < 600) continue
        examined += 1
        longOnes.push({ title: it.title, link: it.link, pubDate: it.pubDate, text })
        if (longOnes.length >= 8) break
      }
      // 长预览不够时再逐条抓全文；抓完仍不足 600 字的短推记入 hidden，
      // 下一次从更早的条目继续，避免同一批短推每轮重复抓、把后面的长文永久饿死。
      if (longOnes.length < 8) {
        let fetchedShort = 0
        for (const it of unseen) {
          if (String(it.desc || '').trim().length >= 600) continue
          if (fetchedShort >= 20) break
          fetchedShort += 1
          examined += 1
          let text = String(it.desc || '').trim()
          try {
            const full = await island.fetchUrlText(it.link)
            if (full.ok && full.text && full.text.length > text.length) text = full.text
          } catch { /* 抓不到全文就按短内容跳过，不影响其它条目 */ }
          if (text.length >= 600) longOnes.push({ title: it.title, link: it.link, pubDate: it.pubDate, text })
          else screened.push(linkId(it.link))
          if (longOnes.length >= 8) break
        }
      }
      if (screened.length) setFeedHidden((h) => [...screened, ...h].slice(0, 500))
      if (!longOnes.length) {
        const note = `检查了 ${examined} 条新内容，没有达到 600 字门槛的长文`
        setXLongNote(note)
        showToast(`X 长文：${note}`)
        return
      }
      let added = 0
      let rejected = 0
      let failed = 0
      let lastError = ''
      const grades = { S: 0, A: 0, B: 0, C: 0 }
      for (const it of longOnes) {
        if (!feedAiRef.current || !llmUsable(llmRef.current, llmRef.current.provider)) break
        let r = await island.llmComplete({ baseUrl: L.baseUrl, apiKey: L.apiKey, model: L.model }, X_LONG_REVIEW_SYSTEM, xLongReviewPrompt({ title: it.title, sourceName: 'X' }, it.text, feedInterestsRef.current), true)
        let parsed = r.ok ? parseProcess(r.text) : null
        // 结构化评审最怕“思考把输出预算吃满/JSON 被截断”：失败时用非思考模式+更短正文重试一次，
        // 比直接把这篇当低分丢掉更可靠。两次都失败才计入失败并保留下轮重试机会。
        if (!parsed) {
          r = await island.llmComplete({ baseUrl: L.baseUrl, apiKey: L.apiKey, model: L.model }, X_LONG_REVIEW_SYSTEM, xLongReviewPrompt({ title: it.title, sourceName: 'X' }, it.text.slice(0, 12000), feedInterestsRef.current), false)
          parsed = r.ok ? parseProcess(r.text) : null
        }
        if (!parsed) {
          failed += 1
          lastError = r.ok ? '模型返回格式无法解析' : (r.error || 'AI 请求失败')
          continue // 失败不拉黑，下次可重试
        }
        const grade = parsed.score >= 85 ? 'S' : parsed.score >= 70 ? 'A' : parsed.score >= 50 ? 'B' : 'C'
        grades[grade] += 1
        const id = linkId(it.link)
        if (parsed.score < 70) {
          rejected += 1
          setFeedHidden((h) => [id, ...h].slice(0, 500))
          continue
        }
        const item: FeedItem = {
          id, sourceId: 'x-long', sourceName: 'X 长文', title: it.title.slice(0, 120), link: it.link,
          pubDate: it.pubDate, desc: it.text.slice(0, 2000), processed: true,
          score: parsed.score, tag: 'X 长文', brief: `${grade} 级 · ${parsed.brief}`.slice(0, 100), summary: parsed.summary || undefined
        }
        setFeedItems((list) => [item, ...list])
        added += 1
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
      const counted = `S ${grades.S} / A ${grades.A} / B ${grades.B} / C ${grades.C}`
      const scored = grades.S + grades.A + grades.B + grades.C
      const note = `检查 ${examined} 条新内容，评分 ${scored} 篇：${counted}${failed ? `；${failed} 篇评分失败（${lastError}）` : ''}`
      setXLongNote(note)
      showToast(added ? `X 长文：新增 ${added} 篇 S/A（${counted}）${failed ? `，${failed} 篇失败` : ''}` : `X 长文：本轮 0 篇 S/A（${counted}）${failed ? `，${failed} 篇失败` : ''}`)
    } catch (e) {
      const why = String(e instanceof Error ? e.message : e).slice(0, 200)
      setFeedSourceErrors((errs) => ({ ...errs, 'x-long': why }))
      setXLongNote(`评分中断：${why}`)
    } finally {
      xLongBusyRef.current = false
      setXLongBusy(false)
    }
  }, [showToast])

  const setXLongSource = useCallback((url: string): void => {
    const clean = url.trim()
    setFeedSources((list) => {
      const rest = list.filter((s) => s.id !== 'x-long')
      // 清空时保留一条禁用条目：既让用户明确关掉，也避免下次启动又被默认源加回来
      return [{ id: 'x-long', name: 'X 长文', url: clean, enabled: !!clean }, ...rest]
    })
    setFeedSourceErrors((errs) => { const next = { ...errs }; delete next['x-long']; return next })
    setXLongNote('')
  }, [])

  const refreshFeeds = useCallback(async (manual = false): Promise<void> => {
    if (feedBusyRef.current) return
    feedBusyRef.current = true
    setFeedRefreshing(true)
    try {
      // X 长文走独立评分流水线，不能混进通用 RSS 的 300 字摘要评分
      const enabled = feedSourcesRef.current.filter((s) => s.enabled && s.id !== 'x-long')
      // 每个源单独兜错：一个源 rejects 不能让整轮刷新中断，失败源要显式告诉用户
      const results = await Promise.all(enabled.map((s) => island.rssFetch(s.url)
        .then((r) => ({ s, r }))
        .catch((err) => ({ s, r: { ok: false as const, error: err instanceof Error ? err.message : String(err) } }))))
      const known = new Set(feedItemsRef.current.map((i) => i.id))
      const hidden = new Set(feedHiddenRef.current)
      const d0 = new Date(); const todayStart = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate()).getTime()
      const fresh: FeedItem[] = []
      const blocked: string[] = []
      for (const { s, r } of results) {
        if (!r.ok) continue
        for (const it of r.items || []) {
          const id = linkId(it.link)
          if (known.has(id) || hidden.has(id)) continue
          // 只收当天发表的（历史文章不进库；往日内容靠已入库的积累回顾）
          if (it.pubDate < todayStart) continue
          // 规则预筛：融资/商业/人事/营销类标题直接拒收（进 hidden 防明天重试）
          if (titleBlocked(it.title)) { blocked.push(id); continue }
          known.add(id)
          fresh.push({ id, sourceId: s.id, sourceName: s.name, title: it.title, link: it.link, pubDate: it.pubDate, desc: it.desc })
        }
      }
      if (blocked.length) setFeedHidden((h) => [...blocked, ...h].slice(0, 500))
      if (fresh.length) {
        setFeedItems((list) => {
          const merged = [...fresh, ...list].sort((a, b) => b.pubDate - a.pubDate)
          // 收藏/项目情报/信号不能被容量裁剪挤掉（旧实现按 pubDate 直接 slice，会把旧收藏永久丢失）
          const pinned = merged.filter((i) => i.fav || i.signalStatus || (i.projectIds?.length || 0) > 0)
          const rest = merged.filter((i) => !(i.fav || i.signalStatus || (i.projectIds?.length || 0) > 0))
          return [...pinned, ...rest.slice(0, Math.max(0, 800 - pinned.length))].sort((a, b) => b.pubDate - a.pubDate)
        })
      }
      const failures = results.filter((x) => !x.r.ok)
      const errors: Record<string, string> = {}
      for (const x of failures) errors[x.s.id] = String(x.r.error || '抓取失败').slice(0, 200)
      setFeedSourceErrors(errors)
      // 自动轮询失败只在源管理里标记，避免每 30 分钟弹一次 toast；手动刷新才提示
      if (failures.length && manual) {
        const names = failures.slice(0, 3).map((x) => x.s.name).join('、')
        showToast(`资讯源抓取失败 ${failures.length} 个：${names}${failures.length > 3 ? ' 等' : ''}`)
      }
      // 全部源失败时保留旧的"刷新于"时间，不给出成功假象
      if (!enabled.length || failures.length < enabled.length) setFeedLastRefresh(Date.now())
    } finally {
      feedBusyRef.current = false
      setFeedRefreshing(false)
    }
    // 刷新后启动逐条流水线（今天的优先）；配置了 X 长文源时并行跑专用评分
    setTimeout(() => { void processPipeline() }, 400)
    if (feedSourcesRef.current.some((s) => s.id === 'x-long' && s.enabled && s.url.trim())) {
      setTimeout(() => { void processXLong() }, 1200)
    }
  }, [processPipeline, processXLong])

  // 启动后首刷 + 每 30 分钟自动刷新
  useEffect(() => {
    const t0 = setTimeout(() => { void refreshFeeds() }, 4000)
    const t = setInterval(() => { void refreshFeeds() }, 1800000)
    return () => { clearTimeout(t0); clearInterval(t) }
  }, [refreshFeeds])

  // AI 日报：今天的精选（过阈值）→ Markdown，按天缓存持久化
  const feedDaily = useCallback(async (): Promise<string> => {
    const L = llmRef.current
    if (!llmUsable(L, L.provider)) return '✗ 请先在 设置 › 问答助手模型 配置模型'
    const d0 = new Date(); const today = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate()).getTime()
    const pool = feedItemsRef.current.filter((i) => i.pubDate >= today && (i.score ?? 0) >= feedMinRef.current)
    const picked = (pool.length >= 3 ? pool : feedItemsRef.current.filter((i) => i.pubDate >= Date.now() - 24 * 3600000))
      .sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).slice(0, 25)
    if (picked.length === 0) return '✗ 今天还没有资讯（先点刷新，等流水线处理完）'
    const res = await island.llmComplete({ baseUrl: L.baseUrl, apiKey: L.apiKey, model: L.model }, '你是犀利的科技日报主编，只输出 JSON。', dailyPrompt(picked), true)
    if (!res.ok) return `✗ AI 请求失败：${res.error || '未知错误'}`
    const report = parseDaily(res.text)
    if (!report) return '✗ AI 返回格式无法解析，请重试'
    const json = JSON.stringify(report)
    const key = `${d0.getFullYear()}-${String(d0.getMonth() + 1).padStart(2, '0')}-${String(d0.getDate()).padStart(2, '0')}`
    setFeedDailies((m) => { const next = { ...m, [key]: json }; const keys = Object.keys(next).sort(); while (keys.length > 14) delete next[keys.shift()!]; return next })
    return json
  }, [])

  const patchNewsItem = useCallback((id: string, patch: Partial<FeedItem>): void => {
    setFeedItems((items) => items.map((item) => item.id === id ? { ...item, ...patch } : item))
  }, [])

  const synthesizeNews = useCallback(async (items: FeedItem[]): Promise<string> => {
    const L = llmRef.current
    if (!llmUsable(L, L.provider)) return '✗ 请先配置模型'
    if (items.length < 2) return '✗ 至少选择 2 条资讯'
    const result = await island.llmComplete(
      { baseUrl: L.baseUrl, apiKey: L.apiKey, model: L.model },
      '你是技术情报分析师。严格依据输入材料输出结构清晰、可追溯的中文 Markdown，不得补写材料中不存在的事实。',
      synthesisPrompt(items.slice(0, 8), activeProject?.name),
      true
    )
    return result.ok && result.text ? result.text.trim() : `✗ ${result.error || '综合失败'}`
  }, [activeProject])

  const saveNewsArtifact = useCallback((title: string, content: string, sourceId: string, kind: 'brief' | 'signal' = 'brief'): void => {
    if (!content.trim()) return
    const artifact: WorkArtifact = { id: `artifact-news-${Date.now()}`, projectId: activeProjectId || undefined, source: 'news', sourceId, kind, title: title.trim().slice(0, 80) || '项目情报简报', content: content.trim(), createdAt: Date.now() }
    setWorkArtifacts((items) => [artifact, ...items].slice(0, 100))
    showToast(activeProject ? `已保存到项目「${activeProject.name}」` : '已保存为未归属情报')
  }, [activeProject, activeProjectId])

  const newsItemToTodo = useCallback((item: FeedItem): void => {
    const now = Date.now()
    const priority: 1 | 2 | 3 = item.impact === 'high' ? 1 : item.impact === 'medium' ? 2 : 3
    setTodos((list) => [...list, { id: now * 100 + (todoSeq.current++ % 100), text: `跟进：${item.title}`.slice(0, 200), note: `${item.brief || item.summary || ''}\n\n来源：${item.link}`.trim(), projectId: activeProject?.id, project: activeProject?.name, priority, done: false, status: 'todo', createdAt: now }])
    patchNewsItem(item.id, { signalStatus: 'actioned', projectIds: activeProjectId ? [...new Set([...(item.projectIds || []), activeProjectId])] : item.projectIds })
    showToast('资讯已转为待办')
  }, [activeProject, activeProjectId, patchNewsItem])

  // ===== 待办：AI 拆解子任务 =====
  const aiBreakdown = useCallback(async (id: number): Promise<string> => {
    const L = llmRef.current
    if (!llmUsable(L, L.provider)) return '请先在 设置 › 问答助手模型 配置模型'
    const target = todosRef.current.find((t) => t.id === id)
    if (!target) return '任务不存在'
    const res = await island.llmComplete(
      { baseUrl: L.baseUrl, apiKey: L.apiKey, model: L.model },
      '你是任务规划助手。把用户的任务拆解成 3-6 个具体可执行的子步骤，每步 ≤ 20 字、动词开头。只输出 JSON 字符串数组。',
      `任务：${target.text}${target.note ? `\n补充：${target.note}` : ''}`,
      false
    )
    if (!res.ok) return `AI 请求失败：${res.error || '未知错误'}`
    try {
      const m = String(res.text || '').match(/\[[\s\S]*\]/)
      const arr = m ? (JSON.parse(m[0]) as unknown[]) : []
      const subs = arr.filter((x): x is string => typeof x === 'string').map((x) => x.trim().slice(0, 40)).filter(Boolean).slice(0, 6)
      if (!subs.length) return 'AI 未返回有效步骤'
      setTodos((l) => l.map((t) => (t.id === id ? { ...t, subs: [...(t.subs || []), ...subs.map((text) => ({ id: Date.now() * 1000 + (subSeq.current++ % 1000), text, done: false }))] } : t)))
      return `✓ 已拆解为 ${subs.length} 个子步骤`
    } catch {
      return 'AI 返回无法解析'
    }
  }, [])

  // ===== 常驻迷你条：AI 个性语录（基于你的问答/便签/待办提炼经验与格言） =====
  const aiGenBarQuotes = useCallback(async (): Promise<string> => {
    const L = llmRef.current
    if (!llmUsable(L, L.provider)) return '请先在 设置 › 问答助手模型 里配置模型（本地端点无需 Key）'
    const askText = (threadsRef.current['ask'] || []).filter((m) => m.role === 'user' && m.text).map((m) => m.text).slice(-20).join('\n')
    const noteText = notesRef.current.map((n) => `${n.title}：${n.tags.join(',')}`).slice(0, 30).join('\n')
    const ctx = `最近的提问：\n${askText || '（无）'}\n\n积累的便签：\n${noteText || '（无）'}`
    const res = await island.llmComplete(
      { baseUrl: L.baseUrl, apiKey: L.apiKey, model: L.model },
      '你是一位睿智的工程导师。根据用户近期的关注点，提炼/创作 10 条一句话语录（可以是相关领域的经验法则、名人名言、方法论箴言），每条 ≤ 36 字，实用且有味道。只输出 JSON 字符串数组。',
      ctx.slice(0, 8000),
      false
    )
    if (!res.ok) return `AI 请求失败：${res.error || '未知错误'}`
    try {
      const m = String(res.text || '').match(/\[[\s\S]*\]/)
      const arr = m ? (JSON.parse(m[0]) as unknown[]) : []
      const quotes = arr.map((x) => String(x).slice(0, 60)).filter(Boolean).slice(0, 12)
      if (!quotes.length) return 'AI 未返回有效语录，请重试'
      setBarCfg((c) => ({ ...c, customQuotes: quotes, modes: c.modes.includes('custom') ? c.modes : [...c.modes, 'custom'] }))
      return `✓ 已生成 ${quotes.length} 条个性语录（模式已启用）`
    } catch {
      return 'AI 返回无法解析，请重试'
    }
  }, [])

  // ===== 快捷指令：增删改 + 恢复默认（持久化） =====
  const promptSave = (q: { id?: number; icon: string; label: string; text: string }): void =>
    setQuickPrompts((l) =>
      q.id
        ? l.map((x) => (x.id === q.id ? { ...x, icon: q.icon, label: q.label, text: q.text } : x))
        : [...l, { id: Date.now(), icon: q.icon, label: q.label, text: q.text }]
    )
  const promptDelete = (id: number): void => setQuickPrompts((l) => l.filter((x) => x.id !== id))
  const promptsReset = (): void => setQuickPrompts(DEFAULT_QUICK_PROMPTS)

  // ===== 其它交互 =====
  const toggleSetting = (k: keyof SettingsFlags): void => {
    if (k === 'sound' && settings.sound) setSoundPickerOpen(false)
    const next = !settings[k]
    setSettings((s) => ({ ...s, [k]: next }))
    // 副作用接系统
    if (k === 'autostart') island.setAutostart(next)
    if (k === 'multiMonitor') island.reposition({ follow: next, monitorIndex: activeMonitor - 1 })
    if (k === 'autoConnect') { if (next) island.installHooks(); else island.uninstallHooks() }
    if (k === 'largeSize') island.setSizeMode(next)
  }

  // ===== 待办操作 =====
  const todoSeq = useRef(0)
  const subSeq = useRef(0)
  const todoAdd = (text: string, due?: number, priority: 1 | 2 | 3 = 3, repeat: TodoItem['repeat'] = 'none'): void =>
    // id 加自增偏移：AI 批量添加在同一毫秒内不会撞 id
    setTodos((l) => [...l, { id: Date.now() * 100 + (todoSeq.current++ % 100), text, due, done: false, notified: false, priority, repeat, projectId: activeProject?.id, project: activeProject?.name, createdAt: Date.now() }])
  // 看板列内快速添加：直接落到指定状态
  const todoQuickAdd = (text: string, status: 'todo' | 'doing' | 'done'): void => {
    const now = Date.now()
    setTodos((l) => [...l, { id: now * 100 + (todoSeq.current++ % 100), text, done: status === 'done', status, priority: 3, projectId: activeProject?.id, project: activeProject?.name, createdAt: now, doneAt: status === 'done' ? now : undefined }])
  }

  // AI 智能添加：口语 → LLM 解析为结构化待办（可一次多条），返回反馈文案
  const aiAddTodo = useCallback(async (input: string): Promise<string> => {
    const L = llmRef.current
    if (!llmUsable(L, L.provider)) return '请先在 设置 › 问答助手模型 配置模型'
    const res = await island.llmComplete({ baseUrl: L.baseUrl, apiKey: L.apiKey, model: L.model }, todoSystemPrompt(), input, false)
    if (!res.ok) return '解析失败：' + (res.error || '未知错误')
    const items = parseAiTodos(res.text)
    if (items.length === 0) {
      todoAdd(input)
      return '✓ AI 未解析出结构化信息，已按原文添加为普通待办'
    }
    items.forEach((it) => todoAdd(it.text, it.due, it.priority ?? 3, it.repeat ?? 'none'))
    const withTime = items.filter((i) => i.due).length
    return `✓ 已添加 ${items.length} 条待办${withTime ? `（${withTime} 条带定时提醒）` : ''}`
  }, [activeProject])
  const todoToggle = (id: number): void =>
    setTodos((l) => l.map((t) => {
      if (t.id !== id) return t
      const done = !t.done
      // 同步 status：否则在列表里完成一条"进行中"任务后，看板仍把它留在进行中列
      return { ...t, done, doneAt: done ? Date.now() : undefined, status: done ? 'done' : 'todo' }
    }))
  const todoPin = (id: number): void => setTodos((l) => l.map((t) => (t.id === id ? { ...t, pinned: !t.pinned } : t)))
  // 看板：设状态并同步 done（已完成→done=true 记时间）
  const todoSetStatus = (id: number, status: 'todo' | 'doing' | 'done'): void =>
    setTodos((l) => l.map((t) => (t.id === id ? { ...t, status, done: status === 'done', doneAt: status === 'done' ? (t.doneAt || Date.now()) : undefined } : t)))
  // 顺延到明天：有定时则保留原时刻，无定时按明早 9 点
  const todoTomorrow = (id: number): void =>
    setTodos((l) =>
      l.map((t) => {
        if (t.id !== id) return t
        const next = new Date(Date.now() + 86400000)
        // 非法时间戳（旧数据/手改）不能参与 setHours，否则 due 变 NaN、任务永久失联
        if (t.due && Number.isFinite(t.due)) {
          const base = new Date(t.due)
          next.setHours(base.getHours(), base.getMinutes(), 0, 0)
        } else {
          next.setHours(9, 0, 0, 0)
        }
        return { ...t, due: next.getTime(), notified: false }
      })
    )
  const todoEdit = (id: number, text: string, due?: number): void =>
    setTodos((l) => l.map((t) => (t.id === id ? { ...t, text, due, notified: due && due > Date.now() ? false : t.notified } : t)))
  const todoDelete = (id: number): void => setTodos((l) => l.filter((t) => t.id !== id))
  // 通用补丁更新（新增待办功能统一走这条：标签/预估/归档/投入时长等）
  const todoPatch = (id: number, patch: Partial<TodoItem>): void => setTodos((l) => l.map((t) => {
    if (t.id !== id) return t
    const next = { ...t, ...patch }
    // 改过提醒时间就要重新允许响铃，否则 AI 排期/手改 due 后永远不提醒
    if ('due' in patch) next.notified = false
    return next
  }))
  // 批量新增（AI 规划/拆解一次进多条）
  const todoBulkAdd = (items: Array<Pick<TodoItem, 'text'> & Partial<TodoItem>>): void =>
    setTodos((l) => [...items.map((it) => {
      // project 名称与 id 必须指向同一个项目：验收计划/AI 规划可能带着“另一个项目”的名字进来
      const named = it.project ? workbenchProjects.find((p) => p.name === it.project) : undefined
      const projectId = named?.id || it.projectId || (it.project ? undefined : activeProject?.id)
      const project = it.project || (projectId === activeProject?.id ? activeProject?.name : named?.name)
      return { ...it, id: Date.now() * 1000 + (todoSeq.current++ % 1000), text: it.text, done: it.done === true, status: it.status || (it.done ? 'done' : 'todo'), doneAt: it.done ? (it.doneAt || Date.now()) : undefined, projectId, project, createdAt: Date.now() }
    }), ...l])
  const todoSnooze = (id: number, minutes: number): void =>
    setTodos((l) => l.map((t) => (t.id === id ? { ...t, due: Date.now() + minutes * 60000, notified: false } : t)))
  const todoCyclePriority = (id: number): void =>
    setTodos((l) => l.map((t) => (t.id === id ? { ...t, priority: (((t.priority || 3) % 3) + 1) as 1 | 2 | 3 } : t)))
  const todoClearDone = (): void => setTodos((l) => l.filter((t) => !t.done))
  const todoSetNote = (id: number, note: string): void => setTodos((l) => l.map((t) => (t.id === id ? { ...t, note } : t)))
  const todoAddSub = (id: number, text: string): void =>
    setTodos((l) => l.map((t) => (t.id === id ? { ...t, subs: [...(t.subs || []), { id: Date.now() * 1000 + (subSeq.current++ % 1000), text, done: false }] } : t)))
  const todoToggleSub = (id: number, subId: number): void =>
    setTodos((l) => l.map((t) => (t.id === id ? { ...t, subs: (t.subs || []).map((s) => (s.id === subId ? { ...s, done: !s.done } : s)) } : t)))
  const todoDeleteSub = (id: number, subId: number): void =>
    setTodos((l) => l.map((t) => (t.id === id ? { ...t, subs: (t.subs || []).filter((s) => s.id !== subId) } : t)))
  // 对某个待办开始 25 分钟专注（联动现有专注模式）
  const todoFocus = (t: TodoItem): void => {
    setFocusUntil(Date.now() + 25 * 60 * 1000)
    setFocusTodoId(t.id)
    showToast(`🌙 已开始专注 25 分钟：${t.text.slice(0, 24)}`)
  }
  // 完成待办时来一声轻快提示音
  const todoToggleWithSound = (id: number): void => {
    const target = todos.find((t) => t.id === id)
    if (target && !target.done && settings.sound) playSound('blip')
    todoToggle(id)
  }
  const changeMonitor = (n: number): void => {
    setActiveMonitor(n)
    island.reposition({ follow: settings.multiMonitor, monitorIndex: n - 1 })
  }
  // 选择音效后不关闭选择器，方便逐个试听；顺便播放所选
  // 为某一类通知选声效（选中即试听）
  const setSoundFor = (type: keyof SoundMap, k: string): void => { setSoundMap((m) => ({ ...m, [type]: k })); playSound(k) }
  const previewSound = (e: React.MouseEvent, k: string): void => { e.stopPropagation(); playSound(k) }
  const jump = (a: AgentVM): void => {
    island.jumpToTerminal(a.id, { termHwnd: a.termHwnd, ppid: a.ppid, proj: a.proj, backend: a.backend }).then((ok) => {
      setJumpToast(ok ? `已聚焦到 ${a.tool} 的终端窗口 · ${a.proj}` : `未找到 ${a.proj} 的终端窗口`)
      clearTimeout(jumpTimer.current)
      jumpTimer.current = setTimeout(() => setJumpToast(null), 2400)
    })
  }
  // 验收记录里的会话已从快照移除：用留档的窗口句柄/进程号兜底跳转
  const jumpRecord = (r: AcceptanceRecord): void => {
    island.jumpToTerminal(r.id, { termHwnd: r.termHwnd, ppid: r.ppid, proj: r.proj, backend: r.backend }).then((ok) => {
      setJumpToast(ok ? `已聚焦到 ${r.tool} 的终端窗口 · ${r.proj}` : `未找到 ${r.proj} 的终端窗口`)
      clearTimeout(jumpTimer.current)
      jumpTimer.current = setTimeout(() => setJumpToast(null), 2400)
    })
  }
  const copyCommit = (id: string, commit: string): void => {
    island.clipWriteText(commit)
    setCopiedId(id)
    clearTimeout(copyTimer.current)
    copyTimer.current = setTimeout(() => setCopiedId(null), 1800)
  }
  const toggleFocus = (): void => {
    const ending = focusUntil > 0 && Date.now() < focusUntil
    setFocusUntil(ending ? 0 : Date.now() + 25 * 60 * 1000)
    // 手动专注/提前退出不属于某个待办：清掉任务归属，避免 25 分钟记到上一个任务头上
    setFocusTodoId(null)
  }
  // 休息番茄（spec §3.10 完全态联动）：休息提醒点击 → 直接开 5 分钟休息番茄（复用专注系统，P2 专注环接管）
  const startRestBreak = useCallback((): void => { setFocusUntil(Date.now() + 5 * 60 * 1000); setFocusTodoId(null) }, [])

  // 拖拽投喂到问答
  const onDrop = (e: React.DragEvent): void => {
    e.preventDefault()
    // 只接文件：看板/便签内部拖拽没有文件，不能被当成"投喂问答"
    if (!e.dataTransfer?.files?.length) { setDropActive(false); return }
    // 真实读取拖入的文件（文本→内容注入提问；图片→dataURL 发视觉模型）
    Array.from(e.dataTransfer.files).forEach((f) => {
      readAttachment(f).then((att) => onAttach('ask', att.type, att))
    })
    setDropActive(false); setRevealed(true); setTab('ask')
  }

  // 晨间简报素材（复盘页 + 晨间自动化规则共用）
  const morningInput: MorningInput = useMemo(() => ({
    dateLabel: new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }),
    meetings: meetings
      .filter((m) => dayKey(m.start) === dayKey(Date.now()))
      .sort((a, b) => a.start - b.start)
      .map((m) => ({ title: m.title, time: m.allDay ? '全天' : new Date(m.start).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }), link: m.link })),
    todos: todos.filter((t) => !t.done && !t.archived).sort((a, b) => (a.priority || 3) - (b.priority || 3)).slice(0, 8).map((t) => t.text),
    picks: feedItems.filter((i) => i.score !== undefined && i.score >= feedMinScore).sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, 4).map((i) => ({ title: i.title, brief: i.brief })),
    yesterday: reviews[`d:${dayKey(Date.now() - 86400_000)}`]
  }), [meetings, todos, feedItems, feedMinScore, reviews])

  // 规则①：每天首次唤醒 → 自动生成晨间简报
  const morningFiredRef = useRef('')
  const morningFailRef = useRef<{ day: string; at: number }>({ day: '', at: 0 })
  useEffect(() => {
    if (!revealed || !settings.ruleMorning) return
    const k = dayKey(Date.now())
    if (morningFiredRef.current === k) return
    // 失败后 10 分钟内不因待办/资讯变化反复重试（避免模型持续失败时形成请求风暴）
    if (morningFailRef.current.day === k && Date.now() - morningFailRef.current.at < 10 * 60_000) return
    morningFiredRef.current = k
    void genReview(`m:${k}`, MORNING_SYSTEM, morningPrompt(morningInput), false).then((ok) => {
      if (!ok) {
        // 失败后进入退避：10 分钟后或重新展开岛时再试，不在素材每次变化时重发
        if (morningFiredRef.current === k) { morningFiredRef.current = k; morningFailRef.current = { day: k, at: Date.now() } }
        return
      }
      // Stage 联动（spec §3.8 晨间简报）：作战地图生成后迷你条 HUD 速报一条，点击直达复盘页
      if (settings.ambientBar) setAmbientHud({ text: '今日作战地图已生成 · 点击查看', ok: true, at: Date.now(), target: 'review' })
    })
  }, [revealed, settings.ruleMorning, morningInput, genReview])

  // 规则②：每天 20:00 后 → 自动生成今日复盘草稿（有素材才生成）
  const eveningFiredRef = useRef('')
  useEffect(() => {
    if (!settings.ruleEvening) return
    const check = (): void => {
      const k = dayKey(Date.now())
      if (new Date().getHours() >= 20 && eveningFiredRef.current !== k) {
        eveningFiredRef.current = k
        const facts = buildFacts(k, factsRef.current.todos, factsRef.current.activityLog)
        if (hasContent(facts)) genReview(`d:${k}`, REVIEW_SYSTEM, reviewPrompt(facts), true)
      }
    }
    check()
    const t = setInterval(check, 60000)
    return () => clearInterval(t)
  }, [settings.ruleEvening, genReview])

  const clock = new Date(now).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  const askEmpty = !(threads['ask'] && threads['ask'].length)
  const askModelLabel = `${(PROVIDERS.find((p) => p.key === llm.provider) || {}).label} · ${llm.model || '未设置'}`

  // 命令面板的命令集：跳分区 + 快捷动作 + 切主题（run 里直接调 App 的动作）
  const goTab = (k: Tab): void => { setRevealed(true); setTab(k) }
  // 跨分区投递终端命令：目标会话挂起时明确提示，不能静默排队到未来某个时刻执行
  const queueTerminalCommands = (commands: string[]): void => {
    if (!commands.length) return
    if (enqueueTerminalCommands(commands) < 0) { showToast('终端当前会话已挂起，请先在终端按回车重连'); return }
    goTab('term')
  }
  // R8-2 终端标题栏「在仓库分区定位」：已收录才切分区+滚动高亮；未收录轻提示
  const handleLocateInRepos = useCallback((cwd: string): void => {
    const hit = matchRepoByCwd(cwd)
    if (!hit) { showToast('当前目录未收录到仓库分区——先在仓库分区「本地」添加该路径'); return }
    setRepoFocus({ path: hit.path, n: Date.now() })
    goTab('repos')
  }, [matchRepoByCwd, showToast])

  // ===== 定时自动化：每日 HH:mm 触发（快捷工作流切到快捷页执行以支持确认闸；待办/便签静默直写） =====
  const fireAutomation = (rule: AutomationRule, missed: boolean, eventLabel?: string): void => {
    const tag = eventLabel ? `（${eventLabel}）` : missed ? '（补跑）' : ''
    const act = rule.action
    if (act.kind === 'shortcut') {
      const def = shortcuts.find((s2) => s2.id === act.shortcutId)
      if (!def) { showToast(`定时任务「${rule.name}」找不到工作流，已跳过`); return }
      goTab('shortcuts')
      if (!shortcutRunIdRef.current) { shortcutRunIdRef.current = def.id; setShortcutRunId(def.id) }
      else shortcutQueueRef.current.push(def.id)
      showToast(`⏰ 定时任务${tag}：运行「${def.name}」`)
    } else if (act.kind === 'todo') {
      const text = typeof act.text === 'string' ? act.text : ''
      if (!text.trim()) { showToast(`定时任务「${rule.name}」内容为空，已跳过`); return }
      todoQuickAdd(text.slice(0, 500), 'todo')
      showToast(`⏰ 定时任务${tag}：已写入待办`)
    } else {
      const text = typeof act.text === 'string' ? act.text : ''
      if (!text.trim()) { showToast(`定时任务「${rule.name}」内容为空，已跳过`); return }
      const lines = text.split('\n')
      const title = (lines[0] || '定时便签').slice(0, 30)
      const now3 = Date.now() * 100 + (noteSeq.current++ % 100)
      noteAddFull({ id: now3, emoji: '⏰', title, md: lines.slice(1).join('\n').trim() || text, color: 'sky', tags: ['定时'], createdAt: now3, updatedAt: now3 })
      showToast(`⏰ 定时任务${tag}：已存为便签「${title}」`)
    }
  }
  const fireAutomationRef = useRef(fireAutomation)
  fireAutomationRef.current = fireAutomation
  const automationsRef = useRef(automations)
  automationsRef.current = automations

  // 按触发器类型触发（事件驱动路径）：只跑启用且触发器匹配的规则
  const fireByTrigger = useCallback((kind: 'agent-end' | 'pomo-end', eventLabel: string): void => {
    for (const rule of automationsRef.current) {
      if (!rule.enabled || rule.trigger.kind !== kind) continue
      fireAutomationRef.current(rule, false, eventLabel)
    }
  }, [])

  const fireByTriggerRef = useRef(fireByTrigger)
  fireByTriggerRef.current = fireByTrigger

  // 每日定时 + 会议事件：同一个 30s 节拍推进（会议窗口最小 1 分钟，30s 粒度必然命中）
  useEffect(() => {
    const tick = (): void => {
      const now = new Date()
      const nowMs = now.getTime()
      for (const rule of automationsRef.current) {
        // 会议触发：命中即记去重键（持久化，重启不重复），再执行动作
        const hit = meetingTriggerDue(rule.trigger, meetingsRef.current, nowMs, rule.firedKeys)
        if (hit) {
          setAutomations((list) => list.map((r) => (r.id === rule.id ? { ...r, firedKeys: withFiredKey(r.firedKeys, hit.key) } : r)))
          fireAutomationRef.current(rule, false, `${hit.label} · ${hit.title}`)
          continue
        }
        const due = automationDue(rule, now)
        if (!due.fire) continue
        setAutomations((list) => list.map((r) => (r.id === rule.id ? { ...r, lastRunDay: automationDayKey(now) } : r)))
        fireAutomationRef.current(rule, due.missed)
      }
    }
    tick() // 启动即检查：宽限期内的错过任务补跑 + 会前窗口补触发
    const t = setInterval(tick, 30_000)
    return () => clearInterval(t)
  }, [])
  const meetingsRef = useRef(meetings)
  meetingsRef.current = meetings

  // 事件触发之一：Agent 会话结束（快照中消失）。用 ref 记录上一轮会话 id，天然一次事件只触发一次
  const knownAgentIdsRef = useRef<string[]>([])
  useEffect(() => {
    const ids = agents.map((a) => a.id)
    const gone = disappearedAgents(knownAgentIdsRef.current, ids)
    knownAgentIdsRef.current = ids
    if (gone.length) fireByTrigger('agent-end', gone.length > 1 ? `${gone.length} 个会话结束` : '会话结束')
  }, [agents, fireByTrigger])

  // 事件触发之二：番茄钟专注结束（在下方番茄钟节拍里调用，见 firePomoEndRef）
  // 问答回答 → 提示词库条目（spec T1「问答消息一键转条目」）：复用收录排版（tidyPromptText）+ 密钥警示（R9），
  // source 走 protocol 预留的 'ask' 位（ref 记分支 id 便于回溯出处）。入口在命令面板「把最近 AI 回答存为提示词」。
  const saveAskReplyPrompt = useCallback((text: string): void => {
    const body = tidyPromptText(text)
    if (!body.trim()) return
    const secrets = detectSecrets(body)
    const titleHit = body.split('\n').find((l) => /^#{1,3}\s+/.test(l))
    const item: Prompt = {
      id: `p-${Date.now()}`, title: titleHit ? titleHit.replace(/^#{1,3}\s+/, '').slice(0, 40) : `问答收录 ${new Date().toLocaleTimeString().slice(0, 5)}`,
      body, groupId: null, order: 0, kind: 'snippet', tags: [], useCount: 0,
      createdAt: Date.now(), updatedAt: Date.now(),
      source: { kind: 'ask', ref: activeAskBranchRef.current?.id !== undefined ? String(activeAskBranchRef.current.id) : undefined }
    }
    setPromptLib((l) => ({ ...(l || { version: 1, groups: [], prompts: [], updatedAt: 0 }), prompts: [item, ...(l?.prompts || [])], updatedAt: Date.now() }))
    setFocusPromptId(item.id)
    showToast(secrets.length ? `已存为提示词，但正文含 ${secrets.length} 处疑似密钥（${secrets[0].kind}），建议检查` : '已存为提示词（提示词分区可查看）')
  }, [showToast])
  const paletteCommands: Command[] = [
    ...TABS.map((t): Command => ({ id: 'tab:' + t.key, title: '前往 · ' + t.label, hint: '切换到' + t.label + '分区', icon: '📂', group: '分区', keywords: t.key, run: () => goTab(t.key) })),
    ...(promptLib?.prompts || []).filter((x) => !x.trashed).slice(0, 60).map((item): Command => ({ id: `prompt:${item.id}`, title: `提示词 · ${item.title || "未命名"}`, hint: "复制正文到剪贴板", icon: "🔖", group: "提示词", keywords: `prompt ${item.tags.join(" ")}`, run: () => { void island.clipWriteText(item.body); setPromptLib((l) => l ? { ...l, prompts: l.prompts.map((x) => x.id === item.id ? { ...x, useCount: x.useCount + 1, lastUsedAt: Date.now() } : x) } : l) } })),
    // R8-5 终端历史命令进全局命令面板：岛侧发送历史（R4 存储快照，最近 24 条）→ 重发到当前终端会话
    // （终端不可达时入队待执行；执行仍过终端危险命令闸，与终端内运行同闸）
    ...terminalSendLogSnapshot(24).map((entry, index): Command => ({ id: `termcmd:${index}:${entry.ts}`, title: `终端 · ${entry.command.length > 60 ? entry.command.slice(0, 60) + '…' : entry.command}`, hint: '重发到当前终端会话执行', icon: '⌨️', group: '终端', keywords: `terminal cmd mingling zhongduan ${entry.command}`, run: () => queueTerminalCommands([entry.command]) })),
    { id: 'act:ask', title: '新提问', hint: '打开问答分区', icon: '💬', group: '动作', keywords: 'ask wenda tiwen', run: () => goTab('ask') },
    { id: 'act:note', title: '新建灵感便签', hint: '新建一张便签并前往', icon: '💡', group: '动作', keywords: 'note bianqian xinjian', run: () => { noteAdd(); goTab('notes') } },
    { id: 'act:studio', title: 'Markdown 工作台', hint: '全屏编辑/阅读 Markdown 文档', icon: '✍️', group: '动作', keywords: 'markdown studio wendang bianji', run: () => { setRevealed(true); setStudio({ id: null, title: '未命名文档', md: '' }) } },
    { id: 'act:openmd', title: '打开本地 Markdown', hint: '从磁盘打开 .md 文件到工作台', icon: '📂', group: '动作', keywords: 'open markdown file bendi wenjian', run: () => { island.openMdFile().then((r) => { if (r.ok && typeof r.content === 'string') { setRevealed(true); setStudio({ id: null, title: (r.name || '').replace(/\.(md|markdown|txt|mdx)$/i, ''), md: r.content }) } }) } },
    { id: 'act:calc', title: '工程计算', hint: '逐行计算 · 变量贯穿 · 单位/温度助手', icon: '🧮', group: '动作', keywords: 'calc jisuan gongcheng', run: () => { setRevealed(true); setCalcOpen(true) } },
    { id: 'act:learn', title: '学习中心', hint: '间隔重复复习便签 + 技术雷达', icon: '🎓', group: '动作', keywords: 'learn srs radar fuxi leida', run: () => { setRevealed(true); setLearnOpen(true) } },
    { id: 'act:capsule', title: '闪念胶囊', hint: '唤出快速记录输入框', icon: '⚡', group: '动作', keywords: 'capsule shannian jilu', run: () => { setRevealed(true); setCapsuleOpen(true) } },
    { id: 'act:brain', title: '第二大脑检索', hint: '跨便签/问答/复盘/资讯/剪贴板/循环记忆搜索', icon: '🧠', group: '动作', keywords: 'brain dinao search sousuo', run: () => { setRevealed(true); setBrainOpen(true) } },
    { id: 'act:screen', title: '分析当前屏幕', hint: '截整屏交给视觉模型（Ctrl+Alt+A）', icon: '🖥️', group: '动作', keywords: 'screen fenxi pingmu understand', run: () => { void captureScreenNow().then((url) => { if (url) void downscaleDataUrl(url, 1600).then((s) => { setRevealed(true); setShotImg(s) }) }) } },
    { id: 'act:review', title: '今日复盘 / 周报', hint: '前往复盘分区', icon: '📝', group: '动作', keywords: 'review fupan zhoubao', run: () => goTab('review') },
    { id: 'act:daily', title: '今日 AI 日报', hint: '前往资讯分区', icon: '🗞️', group: '动作', keywords: 'daily ribao zixun', run: () => goTab('news') },
    { id: 'act:focus', title: (focusActive ? '退出' : '进入') + '专注模式', hint: '静默 25 分钟', icon: '🌙', group: '动作', keywords: 'focus zhuanzhu', run: () => toggleFocus() },
    { id: 'act:pomo', title: (pomo.phase === 'idle' ? '开始' : '停止') + '番茄钟', hint: '专注 25 / 小憩 5,自动循环', icon: '🍅', group: '动作', keywords: 'pomodoro fanqiezhong', run: () => setPomo((s) => (s.phase === 'idle' ? startWork(pomoCfg, Date.now()) : POMO_IDLE)) },
    { id: 'act:bar', title: (settings.ambientBar ? '关闭' : '开启') + '常驻迷你条', hint: '底部迷你状态条', icon: '〰', group: '动作', keywords: 'bar miniao', run: () => toggleSetting('ambientBar') },
    { id: 'act:super-studio', title: '可视化编排后台循环', hint: '事件来源 / 规则回路 / Agent / 通道', icon: '⌘', group: '动作', keywords: 'loop autoloop rules 编排 规则 回路 agent', run: () => { setTab('loop'); setRevealed(true); setSuperStudioNav('rules'); setSuperStudioOpen(true) } },
    { id: 'act:super-ai', title: 'AI 编排：说出需求…', hint: '自然语言 → 候选链路 → 向导审查保存（直达 AI 编排面板）', icon: '🪄', group: '动作', keywords: 'ai compose bianpai 编排 需求 循环 natural language', run: () => { setTab('loop'); setRevealed(true); setSuperStudioNav('rules'); setSuperStudioAi(true); setSuperStudioOpen(true) } },
    { id: 'act:size', title: (settings.largeSize ? '切回标准尺寸' : '切到大尺寸工作台'), hint: '面板大小', icon: '⤢', group: '动作', keywords: 'size chicun', run: () => toggleSetting('largeSize') },
    { id: 'act:full', title: (fullscreen ? '退出全屏' : '全屏模式'), hint: '铺满当前显示器', icon: '⛶', group: '动作', keywords: 'fullscreen quanping', run: () => setFullscreen((v) => !v) },
    { id: 'act:shot', title: '截图工坊', hint: '无损截图 + 高级边框美化', icon: '📸', group: '动作', keywords: 'screenshot jietu gongfang', run: () => island.triggerScreenshot('studio') },
    { id: 'act:record', title: '录屏工坊', hint: '鼠标跟随运镜 · 高清录制 · AI 后期', icon: '🎥', group: '动作', keywords: 'record screen video luping', run: () => { setRevealed(true); setShotStudioMode('record'); setShotStudio(RECORDING_STUDIO_CONTEXT) } },
    { id: 'act:kb', title: '知识库管理', hint: '接入文件夹/文件/网页 · 本地 RAG', icon: '📚', group: '动作', keywords: 'knowledge zhishiku rag', run: () => { setRevealed(true); setKbOpen(true) } },
    { id: 'act:ask2prompt', title: '把最近 AI 回答存为提示词', hint: '问答沉淀 · 一键排版后进提示词库', icon: '🔖', group: '动作', keywords: 'ask prompt tishici shoulu chendian save', run: () => {
      const last = [...(threads['ask'] || [])].reverse().find((m) => m.role === 'agent' && !m.live && !m.typing)
      const text = last?.text?.trim() || (last ? blocksToText(last.blocks || []).trim() : '')
      if (!text) { showToast('当前问答还没有可沉淀的回答'); return }
      saveAskReplyPrompt(text)
    } },
    // ⚡ 每条快捷指令都可从命令面板直接运行（切到分区后自动执行）
    ...shortcuts.map((s): Command => ({ id: 'sc:' + s.id, title: '⚡ ' + s.name, hint: s.desc || `${s.steps.length} 步快捷指令`, icon: s.icon, group: '快捷指令', keywords: 'shortcut kuaijie zhiling ' + s.name, run: () => { goTab('shortcuts'); setShortcutRunId(s.id) } })),
    { id: 'act:themedesign', title: '主题设计器', hint: '拖动令牌自定义主题', icon: '🎨', group: '动作', keywords: 'theme designer zhuti sheji', run: () => { setRevealed(true); setThemeDesignerOpen(true) } },
    ...customThemes.map((t): Command => ({ id: 'theme:' + t.key, title: '主题 · ' + t.label, hint: t.desc, icon: '🎨', group: '主题', keywords: `theme zhuti custom ${t.key} ${(t.tags || []).join(' ')}`, run: () => setTheme(t.key) })),
    ...THEMES.map((t): Command => ({ id: 'theme:' + t.key, title: '主题 · ' + t.label, hint: t.desc, icon: '🎨', group: '主题', keywords: 'theme zhuti ' + t.key, run: () => setTheme(t.key) }))
  ]

  return (
    <>
      {settings.ambientBar && !isShown && (
        <AmbientBar
          cfg={barCfg}
          media={media}
          pools={barPools}
          width={barCfg.width || 340}
          bottomR={Math.min(cornerR, 18)}
          status={ambientStatus}
          brief={ambientBrief}
          pomo={pomo.phase !== 'idle' ? pomo : null}
          pomoTotalMs={pomo.phase !== 'idle' ? phaseMinutes(pomo.phase, pomoCfg) * 60000 : 0}
          onCapture={() => { setRevealed(true); setCapsuleOpen(true) }}
          panel={{
            termRecent: terminalSendLogSnapshot(24).slice(0, 4).map((e) => ({ command: e.command, ok: true, at: e.ts })),
            termRunning: termAmbient.running > 0,
            // CalendarEvent 的字段是 start，不是 at——之前强转 at 导致取不到值，7 天日程全塞进“今日”且时间都显示为此刻
            meetings: meetings.filter((m) => dayKey(m.start) === dayKey(Date.now())).slice(0, 5).map((m) => ({ title: m.title, at: m.start })),
            todosToday: ambientTodos.slice(0, 6).map((t) => ({ id: t.id, title: t.text, done: false })),
            todosDone: todosDoneToday,
            loop: superSnap ? { rules: Array.isArray(superSnap.rules) ? superSnap.rules.length : 0, todayRuns: Number((superSnap as unknown as { totals?: { todayRuns?: number } }).totals?.todayRuns ?? 0), pending: Number(needsYouLoud ?? 0) } : undefined
          }}
          onToggleTodo={(id) => todoToggleWithSound(id)}
          hud={ambientHud}
          onSnooze={(kind) => setAmbientSnoozes((list) => [...list.filter((s) => s.kind !== kind), { kind, remindAt: Date.now() + 15 * 60_000 }])}
          scene={ambientScene}
          celebrate={ambientCelebrate}
          onRestBreak={() => { startRestBreak(); setAmbientLastReminders((m) => ({ ...m, rest: Date.now() })) }}
          onRerunCommand={(command) => queueTerminalCommands([command])}
          onHotzoneChange={(open, rect) => { setAmbientHotzone(open); setAmbientHotzoneRect(rect || null) }}
          onPomoToggle={() => setPomo(POMO_IDLE)}
          onNextTodoSwap={() => { if (ambientStatus.todoId != null) setAmbientTodoExclude(ambientStatus.todoId) }}
          onBarCommand={(cmd, value) => {
            if (cmd === 'focus25') {
              // 菜单在番茄运行时显示「停止番茄钟」：必须真的停番茄，而不是去切换专注模式
              if (pomo.phase !== 'idle') setPomo(POMO_IDLE)
              else toggleFocus()
            }
            else if (cmd === 'stow30') setAmbientStowUntil(Date.now() + 30 * 60 * 1000)
            else if (cmd === 'settings') { setTab('settings'); setRevealed(true) }
            else if (cmd === 'appearance' && value) setBarCfg((c) => ({ ...c, appearance: value as BarConfig['appearance'] }))
            else if (cmd === 'scene' && value) setAmbientScene(value as 'code' | 'meeting' | 'focus' | 'dnd')
            else if (cmd === 'density' && value) setBarCfg((c) => ({ ...c, density: value as BarConfig['density'] }))
          }}
          onMediaKey={(cmd) => island.mediaKey(cmd)}
          onOpen={() => setRevealed(true)}
          onOpenTarget={(target, detail) => {
            setTab(target); setRevealed(true)
            // P3 待办槽：直达待办分区并定位该项（AmbientBar 内「换一件」只切排除项，不走这里）
            if (detail?.todoId != null) setAmbientTodoFocus({ id: detail.todoId, n: Date.now() })
          }}
          fetchLyrics={(title, artist) => island.lyricsFetch(title, artist)}
        />
      )}
      <div style={islandWrap}>
        {/* 静默态：贴住屏幕上边缘的极简指示条（也是悬浮唤出目标）；开启常驻迷你条时由迷你条替代 */}
        <div
          data-solid
          style={{
            position: 'absolute', top: 0, left: '50%', transform: 'translateX(-50%)',
            width: isShown ? 240 : 132, height: 5, borderRadius: '0 0 6px 6px',
            background: focusActive ? 'oklch(0.6 0.08 260 / .7)' : hasPending || hasWaiting || hasDueTodo ? 'oklch(0.8 0.13 75 / .85)' : 'oklch(0.6 calc(0.12 * var(--cs, 1)) var(--th) / .5)',
            opacity: isShown || settings.ambientBar ? 0 : 1, transition: 'all .3s ease', pointerEvents: 'none'
          }}
        />
        {/* 顶部两角的凹弧已并入面板自身的轮廓（见下方 clipPath）：做成两个独立元素时，
            它们拿不到面板的氛围渐变与背面模糊，凹角处会出现一块平色 → 割裂感。 */}

        {/* 岛面板：从屏幕上边缘「内弧」滑出，顶部与屏幕齐平、底部圆弧，营造灵动一体感 */}
        <div
          data-solid
          ref={panelRef}
          className={isShown ? undefined : 'island-paused'}
          onMouseDownCapture={() => {
            lastClickRef.current = Date.now()
            // 点击必须取消之前排好的收起计时器，否则展开资讯/打开详情后会在 260ms 内被旧计时器收回。
            if (hideTimer.current) { clearTimeout(hideTimer.current); hideTimer.current = undefined }
          }}
          onDragOver={(e) => {
            // 内部拖拽（看板卡片等）不弹"投喂问答"遮罩
            if (!Array.from(e.dataTransfer.types).includes('Files')) return
            e.preventDefault()
            if (!dropActive) setDropActive(true)
            // dragleave 在经过子元素/快速拖离时经常不触发（提示层卡死的根因）——改用 dragover 心跳：450ms 无心跳自动收起
            if (dropTimer.current) clearTimeout(dropTimer.current)
            dropTimer.current = setTimeout(() => { dropTimer.current = undefined; setDropActive(false) }, 450)
          }}
          onDragLeave={(e) => { if (e.currentTarget === e.target) setDropActive(false) }}
          onDrop={onDrop}
          style={{
            position: 'relative',
            // 轮廓一体化：盒子两侧各留 FLARE_R 作「贴顶外扩凹角」，内容用等量内衬，
            // 因此视觉布局与"面板原宽"完全一致。曾经用两个独立的凹弧 div 拼在面板外侧，
            // 它们拿不到面板的氛围渐变与背面模糊，只能填一块平色 → 凹角处必然有色差/割裂感；
            // 做成单一元素后轮廓、背景、backdrop-filter 都只有一份，接缝在结构上不存在。
            width: fullscreen ? '100vw' : (settings.largeSize ? 880 : islandWidth) + FLARE_R * 2,
            // 窗口铺满屏幕，viewport 媒体查询永远命中不了窄岛；窄面板规则改按面板容器宽度生效
            containerType: 'inline-size',
            padding: fullscreen ? undefined : `0 ${FLARE_R}px`,
            height: fullscreen ? '100vh' : undefined,
            transformOrigin: 'top center',
            transform: isShown ? 'translateY(0)' : 'translateY(-101%)',
            opacity: isShown ? 1 : 0,
            pointerEvents: isShown ? 'auto' : 'none',
            overflow: 'hidden',
            borderRadius: fullscreen ? 0 : undefined,
            clipPath: !fullscreen && panelHeight > 0 ? `path("${panelOutline(settings.largeSize ? 880 : islandWidth, panelHeight, cornerR)}")` : undefined,
            // 材质三层：顶部极光氛围光（主色相）+ 右上副色相补光 + 玻璃底。
            // 精修：氛围光压低一档，让内容与底色重新拉开，不再整屏泛蓝。
            background: `radial-gradient(125% 60% at 50% 0%, ${accent(0.62, 0.08)} 0%, transparent 64%), radial-gradient(90% 42% at 88% 0%, oklch(calc(0.62 + var(--accent2-l-shift, 0)) var(--accent2-c) var(--th2) / 0.065) 0%, transparent 62%), oklch(var(--panel-l) var(--surface-c) var(--ths) / var(--glass-a))`,
            // 收起态不保留背面模糊：面板虽然被 translate 出屏，backdrop-filter 仍可能让合成器持续取背景，
            // 而收起占全天大多数时间（实测展开态 GPU 负载主要来自这块 30px 模糊）。
            backdropFilter: isShown ? 'blur(var(--glass-blur)) saturate(180%)' : 'none',
            // Apple 式发型线边缘（0.5px 高明度线），不再用彩色 1px 描边
            borderLeft: `0.5px solid ${hairline(0.14)}`, borderRight: `0.5px solid ${hairline(0.14)}`,
            borderBottom: `0.5px solid ${hairline(0.18)}`, borderTop: 'none',
            // 顶部与屏幕齐平：向下弥散深影 + 淡淡主题色环境光，让岛"浮"在桌面上；全屏时无投影
            boxShadow: fullscreen ? 'none' : isShown ? '0 24px 50px -18px rgb(0 0 0 / calc(.55 * var(--shadow-k))), 0 10px 80px -24px oklch(calc(0.6 + var(--accent1-l-shift, 0)) var(--accent-c) var(--th) / 0.22)' : 'none',
            // 平缓缓出、无回弹，避免"蹦一下"
            transition: 'transform .5s cubic-bezier(.22,.61,.36,1), opacity .4s ease',
            boxSizing: 'border-box'
          }}
        >
          {/* 玻璃颗粒噪点层（胶片质感，极淡） */}
          <div className="ui-noise" style={{ position: 'absolute', inset: 0, zIndex: 0, pointerEvents: 'none', opacity: 0.045, mixBlendMode: 'overlay', borderRadius: 'inherit' }} />
          {/* 底部边缘渐变高光（收边精致感） */}
          {!fullscreen && (
            <div style={{ position: 'absolute', left: '8%', right: '8%', bottom: 0, height: 1, zIndex: 1, pointerEvents: 'none', background: 'linear-gradient(90deg, transparent, oklch(0.75 var(--accent-c) var(--th) / 0.32), transparent)' }} />
          )}
          {dropActive && (
            <div style={{ position: 'absolute', inset: 6, zIndex: 20, borderRadius: 16, border: `2px dashed ${accent(.78, .7)}`, background: 'oklch(var(--overlay-l) var(--surface-c) var(--ths) / .86)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 8, pointerEvents: 'none' }}>
              <Download size={26} strokeWidth={1.5} style={{ color: accentText() }} />
              <div style={{ color: ink(1), fontSize: 13, fontWeight: 600 }}>松手投喂到问答助手</div>
              <div style={{ color: ink(3), fontSize: 11 }}>图片 / 文件都可以</div>
            </div>
          )}

          {/* header */}
          <div style={{ padding: '16px 18px 6px' }}>
            <div className="main-header" style={{ display: 'flex', alignItems: 'center', gap: 9, marginBottom: 13 }}>
              <div style={{ width: 24, height: 24, borderRadius: 8, background: gradient.brand(), display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: `0 3px 10px -2px ${accent(0.7, 0.5)}, inset 0 1px 0 rgba(255,255,255,0.35)` }}>
                {/* 岛标：胶囊岛 + 脉搏点（SVG 渐变不解析 var()，用 stopColor 内联） */}
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
                  <rect x="2.5" y="8.5" width="19" height="8" rx="4" fill="oklch(0.2 0.02 var(--th))" fillOpacity="0.85" />
                  <circle cx="8.5" cy="12.5" r="1.6" fill="oklch(0.92 0.05 var(--th))" />
                  <path d="M12 12.5h2l1.2-2.2 1.6 4 1.2-1.8h1.5" stroke="oklch(0.92 0.05 var(--th))" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </div>
              <span className="brand-word" style={{ fontSize: 14, fontWeight: 700, letterSpacing: 0.15, background: gradient.brand(), WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent' }}>Agentic-Island</span>
              <div
                className="hv brand-version"
                title="查看运行状态"
                onClick={() => setTab('settings')}
                style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '3px 8px', borderRadius: 999, cursor: 'pointer', background: fill(1), border: `0.5px solid ${hairline(0.055)}`, color: ink(3), fontSize: 10, fontFamily: 'ui-monospace,monospace' }}
              >
                <span style={{ width: 5, height: 5, borderRadius: 999, background: bridgeConnected ? 'oklch(0.78 0.14 150)' : 'oklch(0.75 0.13 75)', boxShadow: bridgeConnected ? '0 0 6px oklch(0.72 0.14 150 / .45)' : undefined }} />
                v{runtimeInfo?.version || '…'}
              </div>
              <span className="header-spacer" style={{ flex: 1 }} />
              <span className="header-clock" style={{ color: ink(2), fontSize: 11.5, fontVariantNumeric: 'tabular-nums', letterSpacing: '.01em' }}>{clock}</span>
              <HeaderBtn title="截图工坊（无损截图 + 高级边框美化）" onClick={() => island.triggerScreenshot('studio')}>
                <Camera size={13} strokeWidth={1.75} />
              </HeaderBtn>
              <HeaderBtn title="录屏工坊（智能运镜 + 高清录制 + AI 后期）" onClick={() => { setShotStudioMode('record'); setShotStudio(RECORDING_STUDIO_CONTEXT) }}>
                <Video size={13} strokeWidth={1.75} />
              </HeaderBtn>
              <HeaderBtn title={settings.largeSize ? '切回标准尺寸' : '切到大尺寸工作台'} active={settings.largeSize} onClick={() => toggleSetting('largeSize')}>
                {settings.largeSize ? <Minimize2 size={13} strokeWidth={1.75} /> : <Maximize2 size={13} strokeWidth={1.75} />}
              </HeaderBtn>
              <HeaderBtn title={fullscreen ? '退出全屏' : '全屏（铺满当前显示器）'} active={fullscreen} onClick={() => setFullscreen((v) => !v)}>
                {fullscreen ? <Shrink size={13} strokeWidth={1.75} /> : <Expand size={13} strokeWidth={1.75} />}
              </HeaderBtn>
              {dndActive && (
                <div title="智能勿扰中（检测到会议）· 不弹窗/不响铃" style={{ height: 26, padding: '0 9px', borderRadius: 8, display: 'flex', alignItems: 'center', gap: 4, background: 'oklch(0.45 0.09 30 / .45)', color: 'oklch(0.85 0.11 40)' }}>
                  <BellOff size={13} strokeWidth={1.75} />
                </div>
              )}
              {/* 番茄钟：空闲点击开始专注；进行中显示阶段+倒计时，点击停止（今日已完成 N 个） */}
              <div
                title={pomo.phase === 'idle' ? '开始一个番茄钟（专注 25 分钟）' : `${phaseLabel(pomo.phase)}中 · 点击停止 · 今日已完成 ${pomoDone[dayKey(now)] || 0} 个`}
                onClick={() => setPomo((s) => (s.phase === 'idle' ? startWork(pomoCfg, Date.now()) : POMO_IDLE))}
                style={{ height: 26, padding: '0 9px', borderRadius: 8, display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer', transition: 'all .18s', background: pomo.phase === 'work' ? 'oklch(0.5 0.13 25 / .5)' : pomo.phase !== 'idle' ? 'oklch(0.45 0.09 150 / .45)' : 'rgba(255,255,255,.05)', color: pomo.phase === 'work' ? 'oklch(0.85 0.12 30)' : pomo.phase !== 'idle' ? 'oklch(0.82 0.11 150)' : ink(3) }}
              >
                <Timer size={13} strokeWidth={1.75} />{pomo.phase !== 'idle' && <span style={{ fontSize: 10.5, fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>{pomoMMSS}</span>}
              </div>
              <div title="专注模式（静默 25 分钟）" onClick={toggleFocus} style={{ height: 26, padding: '0 9px', borderRadius: 8, display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer', transition: 'all .18s', background: focusActive ? 'oklch(0.4 0.08 260 / .5)' : 'rgba(255,255,255,.05)', color: focusActive ? 'oklch(0.82 0.1 260)' : ink(3) }}>
                <Moon size={13} strokeWidth={1.75} />{focusActive && <span style={{ fontSize: 10.5, fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>{focusMMSS}</span>}
              </div>
              <HeaderBtn title="贴住 / 取消贴住" active={pinned} onClick={() => { setPinned((v) => !v); setRevealed(true) }}>
                <Pin size={13} strokeWidth={1.75} style={{ transform: pinned ? 'rotate(0deg)' : 'rotate(38deg)', transition: 'transform .2s ease' }} />
              </HeaderBtn>
              {/* 一键开关常驻迷你条（避免遮挡工作界面时快速关掉） */}
              <HeaderBtn title={settings.ambientBar ? '关闭常驻迷你条' : '开启常驻迷你条'} active={settings.ambientBar} onClick={() => toggleSetting('ambientBar')}>
                <Waves size={13} strokeWidth={1.75} />
              </HeaderBtn>
              {/* 收起：即使有待处理也能收回（开会等场景）；有新请求会重新弹出。快捷键 Esc */}
              <HeaderBtn title="收起（Esc）· 有新请求会重新弹出" onClick={snoozeNow}>
                <ChevronDown size={14} strokeWidth={2} />
              </HeaderBtn>
            </div>
            {/* Tab 栏：窄屏不换行不变形；隐藏滚动条，滚轮/拖拽横滑，边缘渐隐暗示更多 */}
            <div
              ref={tabBarRef}
              className="noscrollbar main-tabs"
              role="tablist"
              aria-label="主功能"
              onScroll={measureTabs}
              onWheel={(e) => { const el = tabBarRef.current; if (el && el.scrollWidth > el.clientWidth) el.scrollLeft += e.deltaY }}
              style={{
                display: 'flex', gap: 4, marginBottom: 13, flexWrap: 'nowrap', overflowX: 'auto', paddingBottom: 2,
                WebkitMaskImage: tabFade.l && tabFade.r
                  ? 'linear-gradient(to right, transparent, #000 22px, #000 calc(100% - 22px), transparent)'
                  : tabFade.r
                    ? 'linear-gradient(to right, #000 calc(100% - 22px), transparent)'
                    : tabFade.l
                      ? 'linear-gradient(to right, transparent, #000 22px)'
                      : undefined
              }}
            >
              {TABS.map(({ key, label, icon: TabIcon }) => {
                const active = tab === key
                return (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    aria-controls="main-tab-panel"
                    data-main-tab={key}
                    className={active ? undefined : 'ui-tab'}
                    onMouseDown={() => island.setIgnoreMouse(false)}
                    onClick={() => setTab(key)}
                    style={tabStyle(active)}
                  >
                    {active && (
                      <motion.span
                        layoutId="tab-active-pill"
                        transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                        style={{
                          position: 'absolute', inset: 0, borderRadius: 999,
                          background: gradient.primary(),
                          boxShadow: `0 2px 10px -5px ${accent(0.7, 0.42)}, inset 0 0.5px 0 rgba(255,255,255,0.24)`
                        }}
                      />
                    )}
                    <span style={{ position: 'relative', zIndex: 1, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <TabIcon size={12} strokeWidth={1.9} style={{ flex: 'none' }} />
                      {label}
                      {key === 'agents' && (hasPending || hasWaiting) && <span className="ui-sonar" style={{ marginLeft: 2, display: 'inline-block', width: 6, height: 6, borderRadius: 999, background: 'oklch(0.8 0.13 75)', verticalAlign: 'middle' }} />}
                      {key === 'accept' && pending.some((a) => a.isPlan) && <span className="ui-sonar" style={{ marginLeft: 2, display: 'inline-block', width: 6, height: 6, borderRadius: 999, background: 'oklch(0.8 0.13 75)', verticalAlign: 'middle' }} />}
                      {key === 'todos' && hasDueTodo && <span className="ui-sonar" style={{ marginLeft: 2, display: 'inline-block', width: 6, height: 6, borderRadius: 999, background: 'oklch(0.8 0.13 75)', verticalAlign: 'middle' }} />}
                      {key === 'todos' && !hasDueTodo && todos.filter((t) => !t.done && !t.archived).length > 0 && (
                        <span style={{ marginLeft: 2, fontSize: 9.5, opacity: 0.75 }}>{todos.filter((t) => !t.done && !t.archived).length}</span>
                      )}
                      {key === 'loop' && superAskCount > 0 && <span className="ui-sonar" style={{ marginLeft: 2, display: 'inline-block', width: 6, height: 6, borderRadius: 999, background: 'oklch(0.8 0.13 75)', verticalAlign: 'middle' }} />}
                      {key === 'loop' && superAskCount === 0 && (superSnap?.decisions.length || 0) > 0 && (
                        <span style={{ marginLeft: 2, fontSize: 9.5, opacity: 0.75 }}>{superSnap?.decisions.length}</span>
                      )}
                    </span>
                  </button>
                )
              })}
            </div>
            {/* 签名分割线：Tab 栏下一道主题渐变光线（岛的"记忆点"） */}
            <div style={{ height: 1, margin: '-5px 6px 10px', background: 'linear-gradient(90deg, transparent 2%, oklch(0.72 var(--accent-c) var(--th) / 0.24) 30%, oklch(0.72 var(--accent2-c) var(--th2) / 0.2) 68%, transparent 98%)', pointerEvents: 'none' }} />
            {/* WP-17 统一「需要你」决策队列条（前台+循环合流的唯一入口；队列空则不渲染）。
                wrapper 仅供全屏偏移实测条高（子 margin 可穿透，视觉布局与直挂完全一致） */}
            <div ref={measureQueueBar}>
              <DecisionQueueBar
                items={decisionQueue}
                hint={queueHint}
                onOpen={(item) => {
                  if (item.source === 'loop') {
                    setTab('loop'); setRevealed(true)
                    // 队列项的 id 就是决策对象 id（provider:cardId），深链必须保留来源
                    if (item.cardId) setFocusCardId(item.id)
                  } else {
                    setTab(item.kind === 'plan' ? 'accept' : 'agents')
                    setRevealed(true)
                    setFocusCardId(null)
                  }
                }}
                onDecide={(requestId, decision) => {
                  const target = pending.find((a) => a.requestId === requestId)
                  // 统一走 decide：危险命令仍需两步确认，不能从队列条一键放行
                  if (target) decide(target, decision)
                }}
              />
            </div>
          </div>
          <div className="ai-scroll" style={{ padding: '0 10px 18px 18px', margin: '0 4px 0 0', maxHeight: fullscreen ? `calc(100vh - ${decisionQueue.length ? 149 + queueBarPx : 140}px)` : settings.largeSize ? `min(844px, calc(100vh - ${decisionQueue.length ? 225 : 175}px))` : 500, overflowY: 'auto' }}>
            <div id="main-tab-panel" role="tabpanel" data-main-tab-content>
            {tab === 'agents' && (
              <AgentsTab
                agents={agents} armed={armed} autoAllowSafe={autoAllowSafe} onToggleAutoAllow={() => setAutoAllowSafe((v) => !v)}
                onDecide={decide} onSessionAllow={sessionAllow}
                onJump={jump} onCopyCommit={copyCommit} copiedId={copiedId} waitSecs={waitSecs}
              />
            )}
            {tab === 'accept' && (
              <AcceptTab
                plans={pending.filter((a) => a.isPlan)}
                records={acceptance}
                gate={acceptanceGate}
                onDecide={decide}
                onJump={jump}
                onJumpRecord={jumpRecord}
                onMark={(id, status, violations) => setAcceptance((list) => list.map((r) => r.id === id ? {
                  ...r,
                  status,
                  markedAt: status === 'pending' ? undefined : Date.now(),
                  // 带未满足项仍然验收：留痕，后续复盘/凭证能看到
                  gateOverride: status === 'accepted' && violations?.length ? { at: Date.now(), violations } : undefined
                } : r))}
                onRemove={(id) => setAcceptance((list) => list.filter((r) => r.id !== id))}
                onRemoveMany={(ids) => setAcceptance((list) => list.filter((r) => !ids.includes(r.id)))}
                onPlanToTodos={(record, texts) => {
                  const existing = new Set(todos.map((t) => t.text.trim()))
                  const unique = [...new Set(texts.map((text) => text.trim()).filter(Boolean))].filter((text) => !existing.has(text))
                  if (unique.length === 0) return 0
                  // 计划声明的验证方式直接作为待办的验收标准，避免"做完了"没有判据
                  const bar = declaredVerifications(record.plan?.text || '').join('；').slice(0, 300)
                  todoBulkAdd(unique.map((text) => ({
                    text: text.slice(0, 200),
                    note: `来自验收计划 · ${record.proj}`,
                    project: record.proj,
                    acceptance: bar || undefined,
                    tags: ['验收']
                  })))
                  return unique.length
                }}
                onSaveCertificate={(record, markdown) => {
                  const now = Date.now()
                  noteAddFull({
                    id: now, emoji: '✅', title: `验收凭证 · ${record.proj}`.slice(0, 40),
                    md: markdown, color: 'emerald', tags: ['验收', record.proj],
                    createdAt: now, updatedAt: now
                  })
                }}
                waitSecs={waitSecs}
              />
            )}
            {tab === 'ask' && (
              <AskTab
                modelLabel={askModelLabel} onOpenLlmSettings={() => { setTab('settings'); setLlm((s) => ({ ...s, open: true })) }}
                models={providerModelChoices(llm)}
                onSwitchModel={(id) => (id.startsWith('m:') ? pickModel(id.slice(2)) : loadLlm(Number(id.slice(2))))}
                empty={askEmpty}
                mode={askMode} onSetMode={setAskMode}
                kbMode={kbMode} onToggleKb={() => setKbMode((v) => !v)} onManageKb={() => setKbOpen(true)} kbCount={kbSources.reduce((a, s) => a + s.docCount, 0)}
                engine={askEngine} onSetEngine={setAskEngine} agentCwd={agentCwd} onSetAgentCwd={setAgentCwd}
                agentPermission={agentPermission} onSetAgentPermission={setAgentPermission}
                agentModel={agentModel} onSetAgentModel={setAgentModel}
                followProject={agentFollowProject} onSetFollowProject={setAgentFollowProject}
                projectName={activeProject?.name} projectCwd={activeProject?.repoPath}
                onQuoteWorkContext={quoteWorkContext} onQuoteTerminal={quoteTerminalContext}
                suggestions={ambientSuggestions.map((item) => ({
                  id: item.id,
                  label: item.text,
                  source: AMBIENT_SUGGESTION_LABELS[item.mode] || '灵感',
                  go: () => sendPreset('ask', ambientSuggestionPrompt(item), askMode === 'deep')
                }))}
                conv={convFor('ask', askMode === 'deep' ? '深度思考模式 · 提问后展示思维链…' : '有问题随时问，支持追问（AI 记得上文）…', undefined, askMode === 'deep')}
                sessions={askSessions.map((s) => ({ id: s.id, title: s.title, busy: conversationBusy(s.msgs) }))}
                onNew={askNew} onSwitch={askSwitch} onDeleteSession={askDelete}
                prompts={quickPrompts}
                onSavePrompt={promptSave} onDeletePrompt={promptDelete} onResetPrompts={promptsReset}
                clips={clips}
                onRemoveClip={(id) => setClips((l) => l.filter((c) => c.id !== id))}
                onClearClips={() => setClips((l) => l.filter((c) => c.fav))}
                onToggleClipFav={(id) => setClips((l) => l.map((c) => (c.id === id ? { ...c, fav: !c.fav } : c)))}
                onSendClip={(text) => sendPreset('ask', text, askMode === 'deep')}
                onAskClipImage={(dataUrl) => setShotImg(dataUrl)}
                onClusterClips={clusterClips}
                clipGroups={clipGroups}
                clipClustering={clipClustering}
              />
            )}
            {tab === 'todos' && (
              <TodoTab
                projects={workbenchProjects} activeProjectId={activeProjectId}
                onSelectProject={selectWorkbenchProject} onCreateProject={createWorkbenchProject}
                todos={todos} onAdd={todoAdd} onAiAdd={aiAddTodo} onToggle={todoToggleWithSound} onEdit={todoEdit} onDelete={todoDelete}
                onSnooze={todoSnooze} onCyclePriority={todoCyclePriority} onClearDone={todoClearDone}
                onSetNote={todoSetNote} onAddSub={todoAddSub} onToggleSub={todoToggleSub} onDeleteSub={todoDeleteSub} onFocus={todoFocus}
                onPin={todoPin} onTomorrow={todoTomorrow} onSetStatus={todoSetStatus} onQuickAdd={todoQuickAdd}
                onAiBreakdown={aiBreakdown}
                onPatch={todoPatch} onBulkAdd={todoBulkAdd}
                onAI={(system, user) => island.llmComplete({ baseUrl: llm.baseUrl, apiKey: llm.apiKey, model: llm.model }, system, user, false)}
                llmReady={llmReady}
                focusReq={ambientTodoFocus} onFocusReqDone={() => setAmbientTodoFocus(null)}
                meetings={meetings} onJoinMeeting={(link) => island.openExternal(link)}
              />
            )}
            {tab === 'notes' && (
              <NotesTab
                notes={notes}
                onAdd={noteAdd} onUpdate={noteUpdate} onPatch={notePatch} onDelete={noteDelete} onTogglePin={noteTogglePin}
                onAiCreate={aiCreateNote} onAiSearch={aiSearchNotes}
                onAddNote={noteAddFull} onPinDesktop={pinNoteDesktop} onOpenStudio={openStudioNote}
                onStar={noteStar} onRestore={noteRestore} onPurge={notePurge} onBatchColor={noteBatchColor} onBatchTrash={noteBatchTrash}
                onAI={(system, user) => island.llmComplete({ baseUrl: llm.baseUrl, apiKey: llm.apiKey, model: llm.model }, system, user, false, undefined, true)}
                onOverlayChange={setNotesOverlay}
                onQuickTodo={(text) => todoQuickAdd(text, 'todo')}
                llmReady={llmReady}
              />
            )}
            {newsMounted && (
              <div style={{ display: tab === 'news' ? 'contents' : 'none' }}>
              <NewsTab
                projects={workbenchProjects} activeProjectId={activeProjectId}
                onSelectProject={selectWorkbenchProject} onCreateProject={createWorkbenchProject}
                watches={newsWatches} onChangeWatches={setNewsWatches}
                artifacts={workArtifacts}
                sources={feedSources}
                items={feedItems}
                refreshing={feedRefreshing}
                lastRefresh={feedLastRefresh}
                aiEnrich={feedAiEnrich}
                onToggleAiEnrich={() => setFeedAiEnrich((v) => !v)}
                minScore={feedMinScore}
                onSetMinScore={setFeedMinScore}
                interests={feedInterests}
                onSetInterests={setFeedInterests}
                proc={feedProc}
                onProcessNow={() => void processPipeline()}
                sourceErrors={feedSourceErrors}
                xSourceUrl={feedSources.find((s) => s.id === 'x-long')?.url || ''}
                onSetXSource={setXLongSource}
                onRefreshX={() => void processXLong()}
                xBusy={xLongBusy}
                xNote={xLongNote}
                llmReady={llmReady}
                onOpenLlmSettings={() => { setTab('settings'); setLlm((s) => ({ ...s, open: true })) }}
                dailies={feedDailies}
                onRefresh={() => void refreshFeeds(true)}
                onToggleSource={(id) => {
                  const src = feedSources.find((s) => s.id === id)
                  setFeedSources((l) => l.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s)))
                  // 停用源 → 清掉它已入库的条目（收藏例外）；优先按 sourceId，旧数据回退名字
                  if (src?.enabled) setFeedItems((l) => l.filter((i) => {
                    const pinned = i.fav || !!i.signalStatus || (i.projectIds?.length || 0) > 0
                    if (pinned) return true
                    return i.sourceId ? i.sourceId !== src.id : i.sourceName !== src.name
                  }))
                }}
                onAddSource={(name, url) => setFeedSources((l) => {
                  const u = url.trim()
                  if (!u || l.some((s) => s.url.trim() === u)) return l
                  const base = name.trim() || '自定义源'
                  let unique = base
                  let n = 2
                  while (l.some((s) => s.name === unique)) unique = `${base} ${n++}`
                  return [...l, { id: 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name: unique, url: u, enabled: true }]
                })}
                onRemoveSource={(id) => setFeedSources((l) => l.filter((s) => s.id !== id))}
                onHide={(id) => { setFeedItems((l) => l.filter((i) => i.id !== id)); setFeedHidden((h) => [id, ...h].slice(0, 500)) }}
                onMarkRead={(id) => setFeedItems((l) => l.map((i) => (i.id === id ? { ...i, read: true } : i)))}
                onToggleFav={(id) => setFeedItems((l) => l.map((i) => (i.id === id ? { ...i, fav: !i.fav } : i)))}
                onDaily={feedDaily}
                onSaveDailyToNotes={(md) => {
                  const d = new Date()
                  const now3 = Date.now()
                  setNotes((l) => [{ id: now3, emoji: '🗞️', title: `AI 日报 ${d.getMonth() + 1}/${d.getDate()}`, md, color: 'sky', tags: ['日报', '资讯'], createdAt: now3, updatedAt: now3 }, ...l])
                }}
                onSaveItemToNotes={(it) => {
                  const now3 = Date.now()
                  const md = `${it.summary || it.brief || ''}\n\n> 来源：${it.sourceName} · [打开原文](${it.link})`
                  setNotes((l) => [{ id: now3, emoji: '📰', title: it.title.slice(0, 40), md, color: 'sky', tags: ['资讯', it.tag || '其它'], source: it.link, createdAt: now3, updatedAt: now3 }, ...l])
                }}
                onPatchItem={patchNewsItem}
                onItemToTodo={newsItemToTodo}
                onSynthesize={synthesizeNews}
                onSaveArtifact={saveNewsArtifact}
              />
              </div>
            )}
            {tab === 'review' && (
              <ReviewTab
                todos={todos}
                activities={activityLog}
                pomoDone={pomoDone}
                morning={morningInput}
                reviews={reviews}
                acceptance={acceptance}
                onSaveReview={(k, md) => setReviews((r) => ({ ...r, [k]: md }))}
                onGenerate={(system, user) => island.llmComplete({ baseUrl: llm.baseUrl, apiKey: llm.apiKey, model: llm.model }, system, user, true)}
                onSaveToNotes={(md) => {
                  const d = new Date()
                  const now3 = Date.now()
                  setNotes((l) => [{ id: now3, emoji: '📝', title: `复盘 ${d.getMonth() + 1}/${d.getDate()}`, md, color: 'violet', tags: ['复盘'], createdAt: now3, updatedAt: now3 }, ...l])
                }}
                llmReady={llmReady}
                onOpenLlmSettings={() => { setTab('settings'); setLlm((s) => ({ ...s, open: true })) }}
              />
            )}
            {tab === 'repos' && (
              <ReposTab
                repos={repos}
                onAdd={(path) => setRepos((l) => (l.some((r) => r.path === path) ? l : [...l, { path }]))}
                onRemove={(path) => setRepos((l) => l.filter((r) => r.path !== path))}
                githubToken={githubToken}
                onSetToken={setGithubToken}
                onAI={(system, user) => island.llmComplete({ baseUrl: llm.baseUrl, apiKey: llm.apiKey, model: llm.model }, system, user, false)}
                interests={feedInterests}
                llmReady={llmReady}
                bookmarks={repoBookmarks}
                onToggleBookmark={(r) => setRepoBookmarks((l) => (l.some((b) => b.fullName === r.fullName) ? l.filter((b) => b.fullName !== r.fullName) : [r, ...l]))}
                gitPulse={repoGitPulse}
                focusPath={repoFocus}
              />
            )}
            {tab === 'prompts' && (
              <PromptsTab
                active={isShown}
                library={promptLib}
                onChange={setPromptLib}
                onSendAsk={(text) => sendPreset('ask', text, askMode === 'deep')}
                onOpenTerminal={(text) => { void island.clipWriteText(text); goTab('term') }}
                cfg={{ baseUrl: llm.baseUrl, apiKey: llm.apiKey, model: llm.model }}
                llmReady={llmReady}
                loadError={promptLoadError}
                focusPromptId={focusPromptId}
                onFocusPromptDone={() => setFocusPromptId(null)}
              />
            )}
            {promptClip && isShown && (
              <div style={{ position: 'fixed', bottom: 84, right: 22, zIndex: 60, display: 'flex', alignItems: 'center', gap: 8, background: 'oklch(0.22 0.02 90 / 0.92)', borderRadius: 13, padding: '8px 12px', border: '0.5px solid oklch(1 0 0 / 0.12)', maxWidth: 380 }}>
                <span style={{ display: 'flex', color: 'oklch(0.82 0.13 160)' }}><span style={{ display: 'none' }} /></span>
                <span style={{ fontSize: 12.5, color: 'oklch(0.95 0 0)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {promptClipWarn ? promptClipWarn : '发现候选提示词：' + promptClip.slice(0, 26) + '…'}
                </span>
                <button onClick={ingestPromptClip} style={{ background: 'oklch(0.72 0.13 160)', border: 'none', borderRadius: 10, padding: '3px 10px', fontSize: 12, color: 'oklch(0.18 0.02 160)', cursor: 'pointer' }}>收录</button>
                <button onClick={() => setPromptClip(null)} style={{ background: 'none', border: 'none', color: 'oklch(0.8 0 0)', cursor: 'pointer', fontSize: 14, lineHeight: 1 }}>×</button>
              </div>
            )}
            {tab === 'shortcuts' && (
              <ShortcutsTab
                projects={workbenchProjects} activeProjectId={activeProjectId}
                onSelectProject={selectWorkbenchProject} onCreateProject={createWorkbenchProject}
                workflowRuns={workflowRuns} onRunComplete={recordWorkflowRun}
                shortcuts={shortcuts}
                onChange={setShortcuts}
                onAI={(system, user) => island.llmComplete({ baseUrl: llm.baseUrl, apiKey: llm.apiKey, model: llm.model }, system, user, false)}
                llmReady={llmReady}
                islandAction={(action, args) => {
                  if (action === 'todo') { todoQuickAdd(args.slice(0, 500), 'todo'); return '✓ 已加入待办' }
                  if (action === 'note') {
                    const lines = args.split('\n')
                    const title = (lines[0] || '快捷便签').slice(0, 30)
                    const md = lines.slice(1).join('\n').trim() || args
                    const now3 = Date.now()
                    noteAddFull({ id: now3, emoji: '⚡', title, md, color: 'sky', tags: ['快捷'], createdAt: now3, updatedAt: now3 })
                    return `✓ 已存为便签「${title}」`
                  }
                  sendPreset('ask', args, false)
                  // 运行浮层还开着：立刻切走会卸载快捷分区，await 与后续步骤全部丢失。
                  // 记下目标分区，等工作流真正结束后再跳。
                  shortcutJumpRef.current = 'ask'
                  return '✓ 已发送到问答（结束后跳转）'
                }}
                repos={repos}
                autoRunId={shortcutRunId}
                onAutoRunDone={() => setShortcutRunId(null)}
                automations={automations} onSetAutomations={setAutomations}
                onRunInTerminal={(commands) => {
                  if (!commands.length) return
                  if (enqueueTerminalCommands(commands) < 0) { showToast('终端当前会话已挂起，命令未投递；请先在终端按回车重连'); return }
                  shortcutJumpRef.current = 'term'
                }}
                onRunDone={() => {
                  const jump = shortcutJumpRef.current
                  shortcutJumpRef.current = null
                  if (jump) goTab(jump)
                }}
                onOverlayChange={setShortcutsOverlay}
              />
            )}
            {tab === 'term' && <TerminalTab
              tall={settings.largeSize || fullscreen} full={fullscreen} agents={agents} llm={{ model: llm.model, baseUrl: llm.baseUrl, apiKey: llm.apiKey }} onKeyboardActivity={holdPanelForTerminal} soundOn={settings.sound}
              onAskPrefill={(text) => { goTab('ask'); patchComposer('ask', { text }) }}
              onNoteAdd={({ title, md }) => { const t = Date.now(); setNotes((l) => [{ id: t, emoji: '🖥️', title: title.slice(0, 40), md, color: 'amber', tags: ['终端'], createdAt: t, updatedAt: t }, ...l] ) }}
              onLogActivity={({ command, exitCode, durationMs, cwd, detail }) => setActivityLog((prev) => [{
                id: `term:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`,
                ts: Date.now(),
                updatedAt: Date.now(),
                tool: '终端',
                proj: cwd?.split(/[\\/]/).filter(Boolean).at(-1) || cwd || '终端',
                // R8-3：detail 直传（会话关闭/导出的命令清单），否则按单命令摘要拼装
                detail: detail || `${command}${exitCode !== undefined ? ` → exit ${exitCode}` : ''}${durationMs !== undefined ? ` · ${durationMs < 1000 ? `${durationMs}ms` : `${(durationMs / 1000).toFixed(1)}s`}` : ''}`
              }, ...prev].slice(0, 300))}
              prompts={promptLib}
              shortcuts={shortcuts}
              onSavePrompt={({ title, body, tags }) => setPromptLib((lib) => {
                const now = Date.now()
                const base = lib || { version: 1 as const, groups: [], prompts: [], updatedAt: now }
                return { ...base, updatedAt: now, prompts: [{ id: `p-${now}-term`, title, body, groupId: null, order: -now, kind: 'command' as const, tags: tags || [], useCount: 0, source: { kind: 'manual' as const, ref: 'terminal' }, createdAt: now, updatedAt: now }, ...base.prompts] }
              })}
              onTodoAdd={(text) => todoBulkAdd(text.split(/\r?\n/).map((line) => line.replace(/^\s*[-*+]\s*/, '').trim()).filter(Boolean).slice(0, 20).map((item) => ({ text: item.slice(0, 200) })))}
              onChainReq={(text) => { setRevealed(true); setTab('loop'); setSuperStudioNav('rules'); setSuperStudioAi(true); setSuperStudioReq(text); setSuperStudioOpen(true) }}
              onShotImage={(dataUrl) => { setRevealed(true); setShotStudioMode('image'); setShotStudio(dataUrl) }}
              repoPaths={repos.map((r) => r.path)}
              onGitPulse={handleTerminalGitPulse}
              onLocateInRepos={handleLocateInRepos}
            />}
            {tab === 'loop' && (
              <SuperTab
                snap={superSnap}
                cfg={superCfg}
                onCfgChange={setSuperCfg}
                onOpenStudio={(nav, seed) => {
                  setStudioSeed(seed)
                  setSuperStudioRevise(undefined)
                  setSuperStudioProblem(undefined)
                  setSuperStudioNav(nav || 'rules')
                  setSuperStudioOpen(true)
                }}
                onAiRevise={(rule, problem) => {
                  setStudioSeed(undefined)
                  setSuperStudioReq(undefined)
                  setSuperStudioRevise(rule)
                  setSuperStudioProblem(problem)
                  setSuperStudioAi(true)
                  setSuperStudioNav('rules')
                  setSuperStudioOpen(true)
                }}
                focusCardId={focusCardId}
                onFocusCardDone={() => setFocusCardId(null)}
                // 岛收起时停掉流水线动画：透明置顶窗口里持续重绘会拖慢整机指针（实测踩过）
                active={isShown}
                keyboardBlocked={anyOverlay}
              />
            )}
            {settingsMounted && (
              <div style={{ display: tab === 'settings' ? 'contents' : 'none' }}>
              <SettingsTab
                runtimeInfo={runtimeInfo} bridgeConnected={bridgeConnected}
                updateState={updateState} onCheckUpdates={() => island.checkForUpdates()} onInstallUpdate={() => island.installUpdate()}
                cornerR={cornerR} onSetCornerR={setCornerR}
                approvalPolicy={approvalPolicy} onSetApprovalPolicy={setApprovalPolicy} approvalAudit={approvalAudit}
                verificationRules={verificationRules} onSetVerificationRules={setVerificationRules} knownProjects={knownProjects}
                acceptanceGate={acceptanceGate} onSetAcceptanceGate={setAcceptanceGate}
                activeAgents={agents.filter((a) => a.status !== 'done').length} totalAgents={agents.length}
                settings={settings} onToggle={toggleSetting}
                soundMap={soundMap} soundPickerOpen={soundPickerOpen} onToggleSoundPicker={() => settings.sound && setSoundPickerOpen((v) => !v)} onSetSound={setSoundFor} onPreviewSound={previewSound}
                activeMonitor={activeMonitor} displays={displays} monitorPreviewOpen={monitorPreviewOpen} onToggleMonitorPreview={() => { setMonitorPreviewOpen((v) => !v); island.getDisplays().then(setDisplays).catch(() => { /* 忽略 */ }) }} onSetMonitor={changeMonitor}
                llm={llm} onToggleLlm={() => setLlm((s) => ({ ...s, open: !s.open }))} onSetProvider={setProvider} onSetLlmField={setLlmField} onSyncLlmModels={syncLlmModels} onTestLlm={testLlm} onSaveLlm={saveLlm} onLoadLlm={loadLlm} onDeleteLlm={deleteLlm}
                onAddModel={addModel} onRemoveModel={removeModel} onPickModel={pickModel}
                icsUrl={icsUrl} onSetIcsUrl={setIcsUrl} calMsg={calMsg}
                caldav={caldav} onSetCaldav={setCaldav}
                barCfg={barCfg} onSetBarCfg={setBarCfg} onAiBarQuotes={aiGenBarQuotes} onRefreshBarContent={refreshBarPools}
                islandWidth={islandWidth} onSetIslandWidth={setIslandWidth}
                fontChoice={fontChoice} onSetFontChoice={setFontChoice}
                uiZoom={uiZoom} onSetUiZoom={setUiZoom}
                onQuitApp={() => island.quitApp()}
                onInstallHooks={() => island.installHooks()} onUninstallHooks={() => island.uninstallHooks()}
                theme={theme} onSetTheme={setTheme}
                customThemes={customThemes} onOpenThemeDesigner={() => { setThemeEditKey(null); setThemeDesignerOpen(true) }}
                onDeleteCustomTheme={(key) => { setCustomThemes((l) => l.filter((x) => x.key !== key)); if (theme === key) setTheme('aurora') }}
                onEditTheme={(key) => { setThemeEditKey(key); setThemeDesignerOpen(true) }}
              />
              </div>
            )}
            </div>
          </div>
        </div>
      </div>

      {/* toasts */}
      {toast && (() => {
        const text = String(toast)
        const bad = /失败|错误|异常|无效|不支持|拒绝|无法|不可|不能|未通过|不存在|已中止/.test(text)
        const warn = /⚠|请先|尚未|没有|还没有|先配置|注意|请确认/.test(text)
        const color = bad ? sem.danger : warn ? sem.warn : accent()
        const ToneIcon = bad || warn ? AlertTriangle : Check
        return (
          <div data-solid style={toastStyle}>
            <div style={{ width: 20, height: 20, borderRadius: 999, background: bad || warn ? semBg(color, 0.22) : gradient.primary(), display: 'flex', alignItems: 'center', justifyContent: 'center', color: bad || warn ? color : gradient.onPrimary(), boxShadow: `0 0 10px ${semBg(color, 0.35)}` }}>
              <ToneIcon size={12} strokeWidth={3} />
            </div>
            <span style={{ color: ink(1), fontSize: 12.5, fontWeight: 500 }}>{text}</span>
            <X size={13} strokeWidth={2} style={{ color: ink(3), cursor: 'pointer' }} onClick={() => setToast(null)} />
          </div>
        )
      })()}
      {jumpToast && (
        <div style={{ position: 'fixed', top: 'calc(100vh - 78px)', left: '50%', transform: 'translateX(-50%)', display: 'flex', alignItems: 'center', gap: 6, padding: '10px 18px', borderRadius: 999, background: 'oklch(var(--overlay-l) calc(0.02 * var(--css, 1)) var(--ths) / var(--glass-a))', backdropFilter: 'blur(var(--glass-blur))', border: `0.5px solid ${accent(.7, .24)}`, color: ink(1), fontSize: 12, boxShadow: '0 14px 34px rgb(0 0 0 / calc(.5 * var(--shadow-k)))' }}>
          <ArrowUpRight size={13} strokeWidth={2} style={{ color: accentText() }} />{jumpToast}
        </div>
      )}
      {capsuleOpen && <Capsule onSubmit={capsuleSubmit} onClose={closeCapsule} />}
      {shotImg && <ScreenshotAsk dataUrl={shotImg} onAsk={shotAsk} onClose={() => { setShotImg(null); island.capsuleClosed() }} />}
      {shotStudio && (
        <ScreenshotStudio
          dataUrl={shotStudio}
          initialMode={shotStudioMode}
          onClose={() => { setShotStudio(null); island.capsuleClosed() }}
          llmReady={llmReady}
          llmConfig={{ baseUrl: llm.baseUrl, apiKey: llm.apiKey, model: llm.model }}
          onAskImage={(du: string) => { setShotStudio(null); setShotImg(du) }}
          onAIVision={(system: string, dataUrl2: string, prompt: string) => island.llmComplete({ baseUrl: llm.baseUrl, apiKey: llm.apiKey, model: llm.model }, system, [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: dataUrl2 } }], false)}
          onRetake={() => { setShotStudioMode('image'); island.triggerScreenshot('studio') }}
          onCreateTodo={(text: string) => {
            const items = text.split(/\r?\n/).map((line) => line.replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+|[-*]\s*\[[ xX]\]\s*)/, '').trim()).filter(Boolean).slice(0, 30)
            todoBulkAdd((items.length ? items : [text.trim()]).map((item) => ({ text: item.slice(0, 200) })))
            setToast(`已从截图结果创建 ${Math.max(1, items.length)} 项待办`)
          }}
          onCreateNote={(title: string, text: string) => {
            const now = Date.now()
            setNotes((list) => [{ id: now, emoji: '📸', title: title.slice(0, 40), md: text, color: 'sky', tags: ['截图识别'], createdAt: now, updatedAt: now }, ...list])
            setToast('截图识别结果已存入灵感便签')
          }}
        />
      )}
      {superStudioOpen && (
        <SuperConfigStudio
          initialNav={superStudioNav}
          initialAiOpen={superStudioAi}
          initialRequirement={superStudioReq}
          initialReviseRule={superStudioRevise}
          initialProblem={superStudioProblem}
          initialChain={studioSeed}
          demo={!!superSnap?.providers.some(p => p.url === 'demo://agent-autoloop')}
          llmReady={llmReady}
          liveSchedules={superSnap?.rules || []}
          recentCwds={[...new Set([...repos.map(r => r.path), ...workbenchProjects.map(p => p.repoPath || '')].filter(Boolean))]}
          profileSide={{ verifyConfigs: superCfg.verifyConfigs, budget: superCfg.budget, trust: superCfg.trust, ruleSettings: superCfg.ruleSettings }}
          onProfileSave={side => setSuperCfg(v => {
            // 手动编辑验证门/删除/改名规则不能把已有 L2/L3 信任全部重置为 L1；只给新规则默认建议档
            const trust = { ...(v.trust || {}) }
            for (const name of Object.keys(side.trust || {})) if (!(name in trust)) trust[name] = 'suggest'
            return {
              ...v,
              verifyConfigs: side.verifyConfigs ?? v.verifyConfigs ?? {},
              ruleSettings: side.ruleSettings ?? v.ruleSettings ?? {},
              trust,
              budget: { ...(side.budget ?? { enabled: false }), tripped: v.budget?.tripped }
            }
          })}
          onClose={() => { setStudioSeed(undefined); setSuperStudioAi(false); setSuperStudioReq(undefined); setSuperStudioRevise(undefined); setSuperStudioProblem(undefined); setSuperStudioOpen(false) }}
          onSaved={() => { island.superSnapshot().then(setSuperSnap).catch(() => {}) }}
          onOpenTerminalRun={(title, text) => { setRevealed(true); goTab('term'); openTerminalRunView(title, text) }}
        />
      )}
      <CommandPalette open={paletteOpen} commands={paletteCommands} onClose={() => setPaletteOpen(false)} />
      <BrainSearch
        open={brainOpen}
        sources={{ notes: notes.filter((n) => !n.trashed), ask: threads['ask'] || [], reviews, feed: feedItems, clips, memory: smem }}
        onClose={() => setBrainOpen(false)}
        onGenerate={(system, user) => island.llmComplete({ baseUrl: llm.baseUrl, apiKey: llm.apiKey, model: llm.model }, system, user, false)}
        onJump={(t) => { setRevealed(true); setTab(t) }}
        llmReady={llmReady}
        embedModel={embedModel}
        onSetEmbedModel={setEmbedModel}
        onEmbed={(texts) => island.llmEmbed(embedConfig, texts).then((r) => (r.ok && r.vectors ? r.vectors : null))}
      />
      <KnowledgePanel
        open={kbOpen}
        onClose={() => setKbOpen(false)}
        embedCfg={embedConfig}
        onSetEmbedConfig={(patch) => setEmbedConfig((value) => ({ ...value, ...patch }))}
        onChanged={refreshKb}
        onAI={(system, user) => island.llmComplete({ baseUrl: llm.baseUrl, apiKey: llm.apiKey, model: llm.model }, system, user, false)}
        llmReady={llmReady}
      />
      {studio && (
        <MarkdownStudio
          open
          initial={{ title: studio.title, md: studio.md }}
          onClose={() => setStudio(null)}
          llmReady={llmReady}
          onAI={(system, user) => island.llmComplete({ baseUrl: llm.baseUrl, apiKey: llm.apiKey, model: llm.model }, system, user, false, undefined, true)}
          onDetachNote={() => setStudio((s) => (s ? { ...s, id: null } : s))}
          onSave={(title, md) => {
            if (studio.id != null) {
              const id = studio.id
              setNotes((l) => l.map((x) => (x.id === id ? { ...x, title, md, updatedAt: Date.now() } : x)))
              setStudio((s) => (s ? { ...s, title, md } : s))
            } else {
              const now = Date.now()
              setNotes((l) => [{ id: now, emoji: '📄', title: title || '未命名文档', md, color: 'sky', tags: [], createdAt: now, updatedAt: now }, ...l])
              setStudio((s) => (s ? { ...s, id: now, title, md } : s))
            }
          }}
        />
      )}
      <ThemeDesigner
        open={themeDesignerOpen}
        seed={(() => {
          const d = normalizeThemeTokens([...customThemes, ...THEMES].find((x) => x.key === (themeEditKey || theme)) || THEMES[0])
          return {
            th: +d.th, th2: +d.th2, ths: +d.ths, cs: +d.cs, css: +d.css, pl: +d.pl,
            mode: d.mode, bg: +d.bg, ga: +d.ga, fi: +d.fi, bl: +d.bl, sh: +d.sh,
            c1: +d.c1, c2: +d.c2, sc: +d.sc, l1: +d.l1, l2: +d.l2, tx: +d.tx, gr: +d.gr
          } as Tokens
        })()}
        seedName={themeEditKey ? customThemes.find((x) => x.key === themeEditKey)?.label : undefined}
        seedDescription={themeEditKey ? customThemes.find((x) => x.key === themeEditKey)?.desc : undefined}
        seedTags={themeEditKey ? customThemes.find((x) => x.key === themeEditKey)?.tags : undefined}
        editKey={themeEditKey || undefined}
        onSave={(name, tk, metadata, editKey) => {
          const tokens = {
            th: String(Math.round(tk.th)), th2: String(Math.round(tk.th2)), ths: String(Math.round(tk.ths)),
            cs: String(Number(tk.cs.toFixed(2))), css: String(Number(tk.css.toFixed(2))), pl: String(Number(tk.pl.toFixed(2))),
            mode: tk.mode, bg: String(Number(tk.bg.toFixed(2))), ga: String(Number(tk.ga.toFixed(2))),
            fi: String(Number(tk.fi.toFixed(2))), bl: String(Math.round(tk.bl)), sh: String(Number(tk.sh.toFixed(2))),
            c1: String(Number(tk.c1.toFixed(3))), c2: String(Number(tk.c2.toFixed(3))), sc: String(Number(tk.sc.toFixed(3))),
            l1: String(Number(tk.l1.toFixed(2))), l2: String(Number(tk.l2.toFixed(2))), tx: String(Number(tk.tx.toFixed(2))), gr: String(Math.round(tk.gr))
          }
          if (editKey) {
            // 二次编辑：原地更新（key 不变，历史引用/当前选中都不受影响）
            setCustomThemes((l) => l.map((x) => (x.key === editKey ? makeCustomTheme(editKey, name, tokens, metadata) : x)))
            setTheme(editKey)
          } else {
            const key = 'custom-' + Date.now()
            setCustomThemes((l) => [...l, makeCustomTheme(key, name, tokens, metadata)])
            setTheme(key)
          }
          setThemeEditKey(null)
          setThemeDesignerOpen(false)
        }}
        onClose={() => { setThemeEditKey(null); setThemeDesignerOpen(false); applyThemeAny(theme, customThemes) }}
        onAI={(system, user) => island.llmComplete({ baseUrl: llm.baseUrl, apiKey: llm.apiKey, model: llm.model }, system, user, false)}
        llmReady={llmReady}
      />
      <CalcSheet open={calcOpen} value={calcSheet} onChange={setCalcSheet} onClose={() => setCalcOpen(false)} />
      <LearnCenter
        open={learnOpen}
        onClose={() => setLearnOpen(false)}
        notes={notes.filter((n) => !n.trashed)}
        srsState={srsState}
        onGrade={(id, g: Grade) => setSrsState((s) => ({ ...s, [id]: schedule(s[id] || NEW_CARD, g, Date.now()) }))}
        radar={radar}
        onAddRadar={(name, ring) => setRadar((l) => [...l, { id: Date.now(), name, ring }])}
        onCycleRadar={(id) => setRadar((l) => l.map((it) => { if (it.id !== id) return it; const order = ['adopt', 'trial', 'assess', 'hold'] as const; return { ...it, ring: order[(order.indexOf(it.ring) + 1) % 4] } }))}
        onRemoveRadar={(id) => setRadar((l) => l.filter((it) => it.id !== id))}
      />
    </>
  )
}

const islandWrap: React.CSSProperties = {
  position: 'fixed', top: 0, left: '50%', transform: 'translateX(-50%)',
  display: 'flex', flexDirection: 'column', alignItems: 'center',
  fontFamily: 'var(--font)'
}
/** 面板顶部外扩凹角的半径（盒宽 = 内容宽 + 2R） */
const FLARE_R = 21
/** 面板底部倒角默认档（可在设置页换档：直角 0 / 浅倒角 6 / 小圆角 14 / 圆角 28） */
const PANEL_BOTTOM_R = 6
/**
 * 岛面板的一体化轮廓：贴顶两侧外扩凹角 + 底部倒角（半径可设）。
 * 凹弧圆心落在 (R, 0)，与主体侧边在 y=R 处相切——接合点是数学相切，天然平滑无台阶。
 * 盒宽需为 bodyW + 2R（内容侧用等量内衬抵消），因此这里用绝对坐标直接描述整条外轮廓。
 */
const panelOutline = (bodyW: number, height: number, bottomR = PANEL_BOTTOM_R): string => {
  const right = bodyW + FLARE_R * 2
  const bottom = Math.min(bottomR, Math.max(0, height - FLARE_R))
  return [
    'M 0 0',
    `H ${right}`,
    `A ${FLARE_R} ${FLARE_R} 0 0 0 ${right - FLARE_R} ${FLARE_R}`, // 右上凹弧（凹向主体）
    `V ${height - bottom}`,
    `A ${bottom} ${bottom} 0 0 1 ${right - FLARE_R - bottom} ${height}`, // 右下倒角
    `H ${FLARE_R + bottom}`,
    `A ${bottom} ${bottom} 0 0 1 ${FLARE_R} ${height - bottom}`, // 左下倒角
    `V ${FLARE_R}`,
    `A ${FLARE_R} ${FLARE_R} 0 0 0 0 0`, // 左上凹弧
    'Z'
  ].join(' ')
}
const toastStyle: React.CSSProperties = {
  position: 'fixed', top: 118, left: '50%', transform: 'translateX(-50%)', display: 'flex', alignItems: 'center', gap: 10,
  padding: '11px 16px', borderRadius: 999, background: 'oklch(var(--panel-l) calc(0.02 * var(--css, 1)) var(--ths) / var(--glass-a))', backdropFilter: 'blur(var(--glass-blur)) saturate(160%)',
  border: `0.5px solid ${accent(.7, .24)}`, boxShadow: '0 18px 40px rgb(0 0 0 / calc(.5 * var(--shadow-k)))', animation: 'ai-toast .34s cubic-bezier(.34,1.3,.64,1)'
}
function tabStyle(active: boolean): React.CSSProperties {
  return {
    position: 'relative',
    appearance: 'none', border: 0, background: 'transparent',
    padding: '6.5px 12px', borderRadius: 999, fontSize: 12.5, fontWeight: 650, letterSpacing: '-.004em', fontFamily: 'var(--font)', cursor: 'pointer',
    transition: 'color .18s ease',
    flex: 'none', whiteSpace: 'nowrap', // 窄屏下不许换行/压缩变形
    color: active ? gradient.onPrimary() : ink(2)
  }
}

/** 头部右侧图标按钮：统一 28px 方钮 + 克制的物理按压反馈 */
function HeaderBtn(props: { title: string; active?: boolean; onClick?: () => void; children: React.ReactNode }): React.JSX.Element {
  const { title, active, onClick, children } = props
  return (
    <motion.div
      whileHover={{ scale: 1.05 }}
      whileTap={{ scale: 0.94 }}
      transition={{ type: 'spring', stiffness: 480, damping: 28 }}
      title={title}
      onClick={onClick}
      style={{
        width: 28, height: 28, borderRadius: 9, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
        background: active ? semBg(accent(), .16) : fill(1),
        border: active ? `0.5px solid ${accent(0.7, 0.24)}` : `0.5px solid ${hairline(0.04)}`,
        color: active ? accentText(0.85) : ink(2),
        transition: 'background .18s ease, color .18s ease, border-color .18s ease'
      }}
    >
      {children}
    </motion.div>
  )
}
