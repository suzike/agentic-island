import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { AiPlanRequest, ApprovalAuditEntry, FeishuApprovalConfig, FeishuApprovalStatus, PinnedShotPayload, ScreenshotSnipRegion, ScrollHudState, DecisionMessage, FollowupEvent, FollowupRequest, IslandSnapshot, IslandBridgeApi, LlmRequestConfig, RecordingExportProgress, RecordingExportRequest, RecordingProjectSaveInput, RecordingSessionCreateInput, ScreenshotCapture, ScreenshotTarget, SuperAgentSnapshot, SuperBudget, SuperFreeze, SuperRuleIslandSettings, SuperTrustEntry, SuperVerifyConfig, TerminalJumpHint, TerminalShellProfile, TerminalWorkspaceState, PromptLibrary, UpdateState } from '../shared/protocol'

const api: IslandBridgeApi = {
  getRuntimeInfo: () => ipcRenderer.invoke('runtime-info'),
  approvalSessionAllow: (agentId: string, command: string): void => ipcRenderer.send('approval-session-allow', agentId, command),
  onApprovalAudit: (cb: (entry: ApprovalAuditEntry) => void): (() => void) => {
    const handler = (_e: unknown, entry: ApprovalAuditEntry): void => cb(entry)
    ipcRenderer.on('approval-audit', handler)
    return () => ipcRenderer.removeListener('approval-audit', handler)
  },
  checkForUpdates: (): void => ipcRenderer.send('update-check'),
  installUpdate: (): void => ipcRenderer.send('update-install'),
  onUpdateState: (cb: (s: UpdateState) => void): (() => void) => {
    const handler = (_e: unknown, s: UpdateState): void => cb(s)
    ipcRenderer.on('update-state', handler)
    return () => ipcRenderer.removeListener('update-state', handler)
  },
  approvalAuditHistory: (): Promise<{ ok: boolean; entries?: ApprovalAuditEntry[]; error?: string }> => ipcRenderer.invoke('approval-audit-history'),
  approvalAuditNote: (entry: ApprovalAuditEntry): void => ipcRenderer.send('approval-audit-note', entry),
  onStoreError: (cb: (message: string) => void): (() => void) => {
    const h = (_e: Electron.IpcRendererEvent, message: string): void => cb(message)
    ipcRenderer.on('store-error', h)
    return () => ipcRenderer.removeListener('store-error', h)
  },
  onSnapshot: (cb: (snap: IslandSnapshot) => void): (() => void) => {
    const handler = (_e: unknown, snap: IslandSnapshot): void => cb(snap)
    ipcRenderer.on('snapshot', handler)
    return () => ipcRenderer.removeListener('snapshot', handler)
  },
  getSnapshot: (): Promise<IslandSnapshot> => ipcRenderer.invoke('get-snapshot'),
  decide: (msg: DecisionMessage): void => ipcRenderer.send('decide', msg),
  jumpToTerminal: (agentId: string, hint?: TerminalJumpHint): Promise<boolean> => ipcRenderer.invoke('jump-to-terminal', agentId, hint),
  startFollowup: (req: FollowupRequest): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('agent-followup', req),
  cancelFollowup: (runId: string): void => ipcRenderer.send('agent-followup-cancel', runId),
  onFollowupEvent: (cb: (ev: FollowupEvent) => void): (() => void) => {
    const handler = (_e: unknown, ev: FollowupEvent): void => cb(ev)
    ipcRenderer.on('followup-event', handler)
    return () => ipcRenderer.removeListener('followup-event', handler)
  },
  onExternalYield: (cb: () => void): (() => void) => {
    const handler = (): void => cb()
    ipcRenderer.on('external-yield', handler)
    return () => ipcRenderer.removeListener('external-yield', handler)
  },
  setNativeDialogOpen: (active: boolean): void => ipcRenderer.send('set-native-dialog-open', active),
  setIgnoreMouse: (ignore: boolean): void => ipcRenderer.send('set-ignore-mouse', ignore),
  setInteractiveRegion: (state: { open: boolean; overlay: boolean; rect: { x: number; y: number; width: number; height: number } | null }): void => ipcRenderer.send('set-interactive-region', state),
  playSound: (key: string): void => ipcRenderer.send('play-sound', key),
  setAutostart: (on: boolean): void => ipcRenderer.send('set-autostart', on),
  reposition: (opts: { follow: boolean; monitorIndex: number }): void => ipcRenderer.send('reposition', opts),
  setSizeMode: (large: boolean): void => ipcRenderer.send('set-size-mode', large),
  setFullMode: (full: boolean): void => ipcRenderer.send('set-full-mode', full),
  getDisplays: () => ipcRenderer.invoke('get-displays'),
  setIslandWidth: (w: number): void => ipcRenderer.send('set-island-width', w),
  setZoom: (z: number): void => ipcRenderer.send('set-zoom', z),
  githubTrending: () => ipcRenderer.invoke('github-trending'),
  githubTrendingRepos: (range: string, token?: string, requestId?: string) => ipcRenderer.invoke('github-trending-repos', range, token, requestId),
  githubMyRepos: (token: string) => ipcRenderer.invoke('github-my-repos', token),
  githubSearch: (q: string, token?: string, requestId?: string) => ipcRenderer.invoke('github-search', q, token, requestId),
  githubCancel: (requestId: string) => ipcRenderer.invoke('github-cancel', requestId),
  githubReadme: (owner: string, repo: string, token?: string) => ipcRenderer.invoke('github-readme', owner, repo, token),
  rssFetch: (url: string) => ipcRenderer.invoke('rss-fetch', url),
  rssFetchFull: (url: string) => ipcRenderer.invoke('rss-fetch-full', url),
  onCapsuleToggle: (cb: () => void): (() => void) => {
    const handler = (): void => cb()
    ipcRenderer.on('capsule-toggle', handler)
    return () => ipcRenderer.removeListener('capsule-toggle', handler)
  },
  capsuleClosed: (): void => ipcRenderer.send('capsule-closed'),
  onPaletteToggle: (cb: () => void): (() => void) => {
    const handler = (): void => cb()
    ipcRenderer.on('palette-toggle', handler)
    return () => ipcRenderer.removeListener('palette-toggle', handler)
  },
  onBrainToggle: (cb: () => void): (() => void) => {
    const handler = (): void => cb()
    ipcRenderer.on('brain-toggle', handler)
    return () => ipcRenderer.removeListener('brain-toggle', handler)
  },
  onDnd: (cb: (active: boolean) => void): (() => void) => {
    const handler = (_e: unknown, active: boolean): void => cb(active)
    ipcRenderer.on('dnd-state', handler)
    return () => ipcRenderer.removeListener('dnd-state', handler)
  },
  setDnd: (active: boolean): void => ipcRenderer.send('set-dnd', active),
  toggleWidget: (active: boolean): void => ipcRenderer.send('toggle-widget', active),
  widgetPush: (data: Record<string, unknown>): void => ipcRenderer.send('widget-push', data),
  widgetReveal: (): void => ipcRenderer.send('widget-reveal'),
  onWidgetData: (cb: (data: Record<string, unknown>) => void): (() => void) => {
    const handler = (_e: unknown, data: Record<string, unknown>): void => cb(data)
    ipcRenderer.on('widget-data', handler)
    return () => ipcRenderer.removeListener('widget-data', handler)
  },
  toggleSticky: (note: Record<string, unknown>): void => ipcRenderer.send('toggle-sticky', note),
  stickyPush: (note: Record<string, unknown>): void => ipcRenderer.send('sticky-push', note),
  closeSticky: (id: number): void => ipcRenderer.send('close-sticky', id),
  onStickyData: (cb: (note: Record<string, unknown>) => void): (() => void) => {
    const handler = (_e: unknown, note: Record<string, unknown>): void => cb(note)
    ipcRenderer.on('sticky-data', handler)
    return () => ipcRenderer.removeListener('sticky-data', handler)
  },
  onScreenCaptureRequested: (cb: (capture: { target: ScreenshotTarget; region?: ScreenshotSnipRegion }) => void): (() => void) => {
    const handler = (_e: unknown, capture: { target: ScreenshotTarget; region?: ScreenshotSnipRegion }): void => cb(capture)
    ipcRenderer.on('screen-capture-requested', handler)
    return () => ipcRenderer.removeListener('screen-capture-requested', handler)
  },
  onOpenRecorder: (cb: () => void): (() => void) => {
    const handler = (): void => cb()
    ipcRenderer.on('open-recorder', handler)
    return () => ipcRenderer.removeListener('open-recorder', handler)
  },
  onScreenshot: (cb: (capture: ScreenshotCapture) => void): (() => void) => {
    const handler = (_e: unknown, capture: ScreenshotCapture): void => cb(capture)
    ipcRenderer.on('screenshot-captured', handler)
    return () => ipcRenderer.removeListener('screenshot-captured', handler)
  },
  installHooks: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('install-hooks'),
  uninstallHooks: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('uninstall-hooks'),
  llmComplete: (cfg: LlmRequestConfig, system: string, user: string | Array<Record<string, unknown>>, deep?: boolean, history?: { role: 'user' | 'assistant'; content: string }[], continueOnLength?: boolean) =>
    ipcRenderer.invoke('llm-complete', cfg, system, user, deep, history, continueOnLength === true),
  llmStream: (cfg: LlmRequestConfig, system: string, user: string | Array<Record<string, unknown>>, deep: boolean, history: { role: 'user' | 'assistant'; content: string }[], runId: string, continueOnLength?: boolean) =>
    ipcRenderer.invoke('llm-stream', cfg, system, user, deep, history, runId, continueOnLength === true),
  llmCancel: (runId: string): void => ipcRenderer.send('llm-cancel', runId),
  onLlmStreamEvent: (cb: (p: { runId: string; ev: import('../shared/protocol').LlmStreamEvent }) => void): (() => void) => {
    const handler = (_e: unknown, p: { runId: string; ev: import('../shared/protocol').LlmStreamEvent }): void => cb(p)
    ipcRenderer.on('llm-stream-event', handler)
    return () => ipcRenderer.removeListener('llm-stream-event', handler)
  },
  // AI 编排：本地 Agent CLI 规划基座（工作区装配/无头运行/读回/修复回路全在主进程，渲染层只透传）
  superAiPlan: (req: AiPlanRequest): Promise<import('../shared/protocol').AiPlanResult> => ipcRenderer.invoke('super-ai-plan', req),
  // extraFiles 为可选第 6 参（附加文件白名单装配在主进程侧；protocol 契约未扩，多出的可选参数不影响接口兼容）
  superAiRepair: (workspaceDir: string, feedbackMd: string, agent: 'claude' | 'codex', cliPath?: string, timeoutMs?: number, extraFiles?: Record<string, string>): Promise<import('../shared/protocol').AiPlanResult> =>
    ipcRenderer.invoke('super-ai-repair', workspaceDir, feedbackMd, agent, cliPath, timeoutMs, extraFiles),
  superAiPlanHistory: (op: 'list' | 'start' | 'update', payload?: { requirement?: string; agent?: 'claude' | 'codex'; id?: string; status?: import('../shared/protocol').AiPlanSessionStatus; ruleName?: string; rationale?: string; planText?: string }): Promise<import('../shared/protocol').AiPlanHistoryResult> =>
    ipcRenderer.invoke('super-ai-plan-history', op, payload),
  // 规划进度只报文件名列表（渲染层 1s 轮询推进阶段指示），绝不读文件内容（隐私+性能边界）
  superAiPlanProgress: (workspaceDir?: string): Promise<{ ok: boolean; files?: string[]; error?: string }> =>
    ipcRenderer.invoke('super-ai-plan-progress', workspaceDir),
  superAiPlanPreview: (workspaceDir?: string): Promise<import('../shared/protocol').AiPlanPreviewResult> =>
    ipcRenderer.invoke('super-ai-plan-preview', workspaceDir),
  superAiPlanCancel: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('super-ai-plan-cancel'),
  superAgentRuntimes: (force?: boolean): Promise<{ ok: boolean; runtimes?: import('../shared/protocol').SuperAgentRuntime[]; error?: string }> =>
    ipcRenderer.invoke('super-agent-runtimes', force === true),
  // Plan Store：候选计划按 revision 持久化（主进程分配 revision 并读回核对）
  superPlanRecord: (plan: import('../shared/super-orchestration').OrchestrationPlan): Promise<import('../shared/protocol').PlanRecordResult> =>
    ipcRenderer.invoke('super-plan-record', plan),
  superPlanList: (): Promise<import('../shared/protocol').PlanListResult> => ipcRenderer.invoke('super-plan-list'),
  superPlanGet: (planId: string, revision?: number): Promise<import('../shared/protocol').PlanGetResult> =>
    ipcRenderer.invoke('super-plan-get', planId, revision),
  superPlanMark: (planId: string, revision: number, state: import('../shared/super-orchestration').PlanRevisionState, meta?: { ruleNames?: string[] }): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('super-plan-mark', planId, revision, state, meta),
  superPlanBind: (planId: string, revision: number, hash: string, rule: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('super-plan-bind', planId, revision, hash, rule),
  superPlanBindings: (): Promise<{ ok: boolean; bindings?: { rule: string; planId: string; revision: number; hash: string; at: number }[]; error?: string }> =>
    ipcRenderer.invoke('super-plan-bindings'),
  superRunTrace: (provider: string, runId: number): Promise<{ ok: boolean; trace?: import('../shared/protocol').SuperRunTrace; error?: string }> =>
    ipcRenderer.invoke('super-run-trace', provider, runId),
  superRunDiagnose: (provider: string, runId: number, agent?: 'claude' | 'codex'): Promise<import('../shared/protocol').SuperRunDiagnoseResult> =>
    ipcRenderer.invoke('super-run-diagnose', provider, runId, agent),
  superRuleDiagnose: (rule: string, agent?: 'claude' | 'codex'): Promise<import('../shared/protocol').SuperRunDiagnoseResult> =>
    ipcRenderer.invoke('super-rule-diagnose', rule, agent),
  superFeedbackList: (rule?: string): Promise<{ ok: boolean; proposals?: import('../shared/protocol').SuperFeedbackProposal[]; error?: string }> =>
    ipcRenderer.invoke('super-feedback-list', rule),
  superFeedbackScan: (rule: string): Promise<{ ok: boolean; proposals?: import('../shared/protocol').SuperFeedbackProposal[]; error?: string }> =>
    ipcRenderer.invoke('super-feedback-scan', rule),
  superFeedbackDecide: (id: string, status: 'accepted' | 'rejected'): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('super-feedback-decide', id, status),
  openExternal: (url: string): void => ipcRenderer.send('open-external', url),
  llmTest: (cfg: LlmRequestConfig) => ipcRenderer.invoke('llm-test', cfg),
  llmListModels: (cfg: LlmRequestConfig) => ipcRenderer.invoke('llm-list-models', cfg),
  llmEmbed: (cfg: LlmRequestConfig, texts: string[]) => ipcRenderer.invoke('llm-embed', cfg, texts),
  kbList: () => ipcRenderer.invoke('kb-list'),
  kbAddFolder: (cfg: LlmRequestConfig) => ipcRenderer.invoke('kb-add-folder', cfg),
  kbAddFiles: (cfg: LlmRequestConfig) => ipcRenderer.invoke('kb-add-files', cfg),
  kbAddUrl: (cfg: LlmRequestConfig, url: string) => ipcRenderer.invoke('kb-add-url', cfg, url),
  kbAddText: (cfg: LlmRequestConfig, title: string, text: string, sourceKey: string) => ipcRenderer.invoke('kb-add-text', cfg, title, text, sourceKey),
  kbRemove: (id: string) => ipcRenderer.invoke('kb-remove', id),
  kbReindex: (cfg: LlmRequestConfig) => ipcRenderer.invoke('kb-reindex', cfg),
  kbSearch: (cfg: LlmRequestConfig, query: string, k?: number) => ipcRenderer.invoke('kb-search', cfg, query, k),
  kbSampleChunks: (max?: number, sourceId?: string) => ipcRenderer.invoke('kb-sample-chunks', max, sourceId),
  kbGetWiki: () => ipcRenderer.invoke('kb-get-wiki'),
  kbSaveWiki: (key: string, md: string) => ipcRenderer.invoke('kb-save-wiki', key, md),
  agentCliCheck: (engine: 'claude' | 'codex') => ipcRenderer.invoke('agent-cli-check', engine),
  agentCliStream: (engine: 'claude' | 'codex', prompt: string, cwd?: string, cont?: boolean, permission?: import('../shared/protocol').AgentPermissionMode, images?: { name?: string; dataUrl: string }[], model?: string) => ipcRenderer.invoke('agent-cli-stream', engine, prompt, cwd, cont, permission, images, model),
  agentCliCancel: (engine: 'claude' | 'codex', runId?: string): void => ipcRenderer.send('agent-cli-cancel', engine, runId),
  agentSlashList: (engine: 'claude' | 'codex', cwd?: string) => ipcRenderer.invoke('agent-slash-list', engine, cwd),
  agentSlashExpand: (engine: 'claude' | 'codex', name: string, args: string, cwd?: string) => ipcRenderer.invoke('agent-slash-expand', engine, name, args, cwd),
  setIslandRevealed: (visible: boolean): void => ipcRenderer.send('island-revealed', visible),
  onAgentCliEvent: (cb: (p: { runId: string; ev: import('../shared/protocol').AgentCliEvent }) => void): (() => void) => {
    const handler = (_e: unknown, p: { runId: string; ev: import('../shared/protocol').AgentCliEvent }): void => cb(p)
    ipcRenderer.on('agent-cli-event', handler)
    return () => ipcRenderer.removeListener('agent-cli-event', handler)
  },
  shortcutShell: (cmd: string, cwd?: string) => ipcRenderer.invoke('shortcut-shell', cmd, cwd),
  shortcutOpen: (target: string) => ipcRenderer.invoke('shortcut-open', target),
  terminalOpenPath: (target: string) => ipcRenderer.invoke('terminal-open-path', target),
  terminalListDir: (target: string) => ipcRenderer.invoke('terminal-list-dir', target),
  clipReadText: () => ipcRenderer.invoke('clip-read-text'),
  clipWriteRich: (html: string, text: string): Promise<{ ok: boolean; types: string[] }> => ipcRenderer.invoke('clip-write-rich', { html, text }),
  readFontFile: (name: string) => ipcRenderer.invoke('read-font-file', name),
  clipWriteText: (t: string): void => ipcRenderer.send('clip-write-text', t),
  ocrImageLocal: (dataUrl: string) => ipcRenderer.invoke('ocr-image-local', dataUrl),
  selectImagesForBatch: () => ipcRenderer.invoke('select-images-batch'),
  pinScreenshot: (input: { dataUrl: string; name?: string; width?: number; height?: number }) => ipcRenderer.invoke('pin-screenshot', input),
  closePinnedShot: (id: string) => ipcRenderer.send('close-pinned-shot', id),
  saveImageQuick: (dataUrl: string, name: string, format: string) => ipcRenderer.invoke('save-image-quick', dataUrl, name, format),
  archiveScreenshot: (dataUrl: string, name: string) => ipcRenderer.invoke('archive-screenshot', dataUrl, name),
  screenshotHistory: (limit?: number) => ipcRenderer.invoke('screenshot-history', limit),
  readScreenshotHistory: (path: string) => ipcRenderer.invoke('read-screenshot-history', path),
  revealScreenshotHistory: (path: string) => ipcRenderer.invoke('reveal-screenshot-history', path),
  onPinnedShot: (cb: (payload: PinnedShotPayload) => void): (() => void) => {
    const handler = (_e: unknown, payload: PinnedShotPayload): void => cb(payload)
    ipcRenderer.on('pinned-shot', handler)
    return () => ipcRenderer.removeListener('pinned-shot', handler)
  },
  completeSnip: (region: ScreenshotSnipRegion) => ipcRenderer.send('snip-complete', region),
  cancelSnip: () => ipcRenderer.send('snip-cancel'),
  snipReady: () => ipcRenderer.send('snip-ready'),
  onSnipConfig: (cb: (config: { displayId: string; scaleFactor: number; width: number; height: number; mode?: 'snip' | 'scroll' }) => void): (() => void) => {
    const handler = (_e: unknown, config: { displayId: string; scaleFactor: number; width: number; height: number; mode?: 'snip' | 'scroll' }): void => cb(config)
    ipcRenderer.on('snip-config', handler)
    return () => ipcRenderer.removeListener('snip-config', handler)
  },
  openScrollHud: () => ipcRenderer.send('scroll-hud-open'),
  scrollHudAction: (action: 'finish' | 'cancel') => ipcRenderer.send('scroll-hud-action', action),
  updateScrollHud: (state: ScrollHudState) => ipcRenderer.send('scroll-hud-update', state),
  onScrollHudState: (cb: (state: ScrollHudState) => void): (() => void) => {
    const handler = (_e: unknown, state: ScrollHudState): void => cb(state)
    ipcRenderer.on('scroll-hud-state', handler)
    return () => ipcRenderer.removeListener('scroll-hud-state', handler)
  },
  onScrollHudAction: (cb: (action: 'finish' | 'cancel') => void): (() => void) => {
    const handler = (_e: unknown, action: 'finish' | 'cancel'): void => cb(action)
    ipcRenderer.on('scroll-hud-action', handler)
    return () => ipcRenderer.removeListener('scroll-hud-action', handler)
  },
  triggerScreenshot: (target: ScreenshotTarget = 'ask'): void => ipcRenderer.send('trigger-screenshot', target),
  triggerScrollCapture: (target: ScreenshotTarget = 'studio'): void => ipcRenderer.send('trigger-scroll-capture', target),
  recordingSources: () => ipcRenderer.invoke('recording-sources'),
  recordingCursor: () => ipcRenderer.invoke('recording-cursor'),
  setRecordingClickLog: (active: boolean) => ipcRenderer.invoke('recording-click-log', active),
  setRecordingProtection: (active: boolean): void => ipcRenderer.send('recording-protection', active),
  recordingAnimeModel: (model) => ipcRenderer.invoke('recording-anime-model', model),
  prepareRecordingPreview: (data: ArrayBuffer) => ipcRenderer.invoke('recording-preview', data),
  releaseRecordingPreview: (id: string): void => ipcRenderer.send('recording-preview-release', id),
  createRecordingSession: (input: RecordingSessionCreateInput) => ipcRenderer.invoke('recording-session-create', input),
  appendRecordingChunk: (id: string, index: number, data: ArrayBuffer) => ipcRenderer.invoke('recording-session-append', id, index, data),
  finalizeRecordingSession: (id: string, durationMs: number) => ipcRenderer.invoke('recording-session-finalize', id, durationMs),
  listRecordingSessions: () => ipcRenderer.invoke('recording-session-list'),
  recoverRecordingSession: (id: string) => ipcRenderer.invoke('recording-session-recover', id),
  discardRecordingSession: (id: string) => ipcRenderer.invoke('recording-session-discard', id),
  exportRecording: (data: ArrayBuffer, request: RecordingExportRequest) => ipcRenderer.invoke('recording-export', data, request),
  exportRecordingSession: (id: string, request: RecordingExportRequest) => ipcRenderer.invoke('recording-export-session', id, request),
  transcribeRecordingSession: (id, cfg, model, language) => ipcRenderer.invoke('recording-transcribe-session', id, cfg, model, language),
  saveRecordingProject: (input: RecordingProjectSaveInput) => ipcRenderer.invoke('recording-project-save', input),
  listRecordingProjects: () => ipcRenderer.invoke('recording-project-list'),
  loadRecordingProject: (id: string) => ipcRenderer.invoke('recording-project-load', id),
  duplicateRecordingProject: (id: string) => ipcRenderer.invoke('recording-project-duplicate', id),
  deleteRecordingProject: (id: string) => ipcRenderer.invoke('recording-project-delete', id),
  cancelRecordingExport: (jobId: string): void => ipcRenderer.send('recording-export-cancel', jobId),
  onRecordingExportProgress: (cb: (progress: RecordingExportProgress) => void): (() => void) => {
    const handler = (_e: unknown, progress: RecordingExportProgress): void => cb(progress)
    ipcRenderer.on('recording-export-progress', handler)
    return () => ipcRenderer.removeListener('recording-export-progress', handler)
  },
  shareFile: (path: string) => ipcRenderer.invoke('share-file', path),
  startMjpeg: () => ipcRenderer.invoke('mjpeg-start'),
  pushMjpegFrame: (dataUrl: string): void => ipcRenderer.send('mjpeg-frame', dataUrl),
  stopMjpeg: () => ipcRenderer.invoke('mjpeg-stop'),
  startVirtualCamera: (options) => ipcRenderer.invoke('virtual-camera-start', options),
  stopVirtualCamera: (options) => ipcRenderer.invoke('virtual-camera-stop', options),
  copyImage: (dataUrl: string) => ipcRenderer.invoke('copy-image', dataUrl),
  saveImage: (dataUrl: string, name: string) => ipcRenderer.invoke('save-image', dataUrl, name),
  openImageFile: () => ipcRenderer.invoke('open-image-file'),
  readClipboardImage: () => ipcRenderer.invoke('read-clipboard-image'),
  fetchCalendar: (url: string) => ipcRenderer.invoke('calendar-fetch', url),
  fetchUrlText: (url: string) => ipcRenderer.invoke('fetch-url-text', url),
  fetchCaldav: (cfg: { server: string; username: string; password: string }) => ipcRenderer.invoke('caldav-fetch', cfg),
  prepareScreenCapture: () => ipcRenderer.invoke('capture-screen-prepare'),
  finishScreenCapture: () => ipcRenderer.invoke('capture-screen-finish'),
  openMdFile: () => ipcRenderer.invoke('open-md-file'),
  saveMdFile: (content: string, suggestName: string, existingPath?: string) => ipcRenderer.invoke('save-md-file', content, suggestName, existingPath),
  exportPdf: (html: string, name: string) => ipcRenderer.invoke('export-pdf', html, name),
  saveText: (content: string, name: string, ext: string) => ipcRenderer.invoke('save-text', content, name, ext),
  gitStatus: (dir: string) => ipcRenderer.invoke('git-status', dir),
  openFolder: (dir: string): void => ipcRenderer.send('open-folder', dir),
  pickDirectory: (initialPath?: string) => ipcRenderer.invoke('pick-directory', initialPath),
  mediaInfo: () => ipcRenderer.invoke('media-info'),
  lyricsFetch: (title: string, artist: string) => ipcRenderer.invoke('lyrics-fetch', title, artist),
  mediaKey: (cmd: string): void => ipcRenderer.send('media-key', cmd),
  ptyEnsure: (id: string, cols: number, rows: number, cwd?: string, profile?: TerminalShellProfile, env?: Record<string, string>) => ipcRenderer.invoke('pty-ensure', id, cols, rows, cwd, profile, env),
  ptyInput: (id: string, data: string): void => ipcRenderer.send('pty-input', id, data),
  ptyResize: (id: string, cols: number, rows: number): void => ipcRenderer.send('pty-resize', id, cols, rows),
  ptyKill: (id: string): void => ipcRenderer.send('pty-kill', id),
  ptySuspend: (id: string): Promise<boolean> => ipcRenderer.invoke('pty-suspend', id),
  debugProcessStats: () => ipcRenderer.invoke('debug-process-stats'),
  debugPtyFailSpawn: (on: boolean): Promise<boolean> => ipcRenderer.invoke('debug-pty-fail-spawn', on),
  terminalEnvDetect: (): Promise<{ powershell: boolean; pwsh: boolean; cmd: boolean; wsl: boolean }> => ipcRenderer.invoke('terminal-env-detect'),
  onPtyData: (cb: (id: string, data: string) => void): (() => void) => {
    const handler = (_e: unknown, p: { id: string; data: string }): void => cb(p.id, p.data)
    ipcRenderer.on('pty-data', handler)
    return () => ipcRenderer.removeListener('pty-data', handler)
  },
  onPtyLost: (cb: (id: string) => void): (() => void) => {
    const handler = (_e: unknown, p: { id: string }): void => cb(p.id)
    ipcRenderer.on('pty-lost', handler)
    return () => ipcRenderer.removeListener('pty-lost', handler)
  },
  loadTerminalWorkspace: (): Promise<TerminalWorkspaceState> => ipcRenderer.invoke('terminal-workspace-load'),
  saveTerminalWorkspace: (state: TerminalWorkspaceState): void => ipcRenderer.send('terminal-workspace-save', state),
  clearTerminalSnapshots: (): Promise<TerminalWorkspaceState> => ipcRenderer.invoke('terminal-workspace-clear-snapshots'),
  promptsLoad: (): Promise<PromptLibrary | null> => ipcRenderer.invoke('prompts-load'),
  promptsSave: (library: PromptLibrary): void => ipcRenderer.send('prompts-save', library),
  onPromptPanelToggle: (handler: () => void): () => void => {
    ipcRenderer.on('prompt-panel-toggle', handler)
    return () => ipcRenderer.removeListener('prompt-panel-toggle', handler)
  },
  inspectTerminalProject: (cwd: string) => ipcRenderer.invoke('terminal-project-inspect', cwd),
  exportTerminalWorkspace: (state: TerminalWorkspaceState) => ipcRenderer.invoke('terminal-workspace-export', state),
  importTerminalWorkspace: () => ipcRenderer.invoke('terminal-workspace-import'),
  pathForFile: (file: unknown): string => webUtils.getPathForFile(file as Parameters<typeof webUtils.getPathForFile>[0]),
  onClipboard: (cb: (item: { kind: 'text' | 'image'; text?: string; dataUrl?: string }) => void): (() => void) => {
    const handler = (_e: unknown, item: { kind: 'text' | 'image'; text?: string; dataUrl?: string }): void => cb(item)
    ipcRenderer.on('clipboard-new', handler)
    return () => ipcRenderer.removeListener('clipboard-new', handler)
  },
  onReveal: (cb: () => void): (() => void) => {
    const handler = (): void => cb()
    ipcRenderer.on('reveal', handler)
    return () => ipcRenderer.removeListener('reveal', handler)
  },
  quitApp: (): void => ipcRenderer.send('app-quit'),
  superSnapshot: (): Promise<SuperAgentSnapshot> => ipcRenderer.invoke('super-snapshot'),
  onSuperSnapshot: (cb: (snap: SuperAgentSnapshot) => void): (() => void) => {
    const handler = (_e: unknown, snap: SuperAgentSnapshot): void => cb(snap)
    ipcRenderer.on('super-snapshot', handler)
    return () => ipcRenderer.removeListener('super-snapshot', handler)
  },
  superAnswer: (provider: string, cardId: number, choice?: number, text?: string) => ipcRenderer.invoke('super-answer', provider, cardId, choice, text),
  superResolve: (provider: string, cardId: number, reason: string) => ipcRenderer.invoke('super-resolve', provider, cardId, reason),
  superStopRun: (provider: string, runId: number) => ipcRenderer.invoke('super-stop-run', provider, runId),
  superRuleAction: (provider: string, rule: string, action: 'pause' | 'resume' | 'run', opts?: { reason?: string }) => ipcRenderer.invoke('super-rule-action', provider, rule, action, opts),
  superRuleReplay: (provider: string, rule: string, since: string) => ipcRenderer.invoke('super-rule-replay', provider, rule, since),
  superHistoryMore: (provider: string) => ipcRenderer.invoke('super-history-more', provider),
  superWhy: (provider: string, runId: number) => ipcRenderer.invoke('super-why', provider, runId),
  superRulesRead: () => ipcRenderer.invoke('super-rules-read'),
  superRulesValidate: (json: string) => ipcRenderer.invoke('super-rules-validate', json),
  superRulesSave: (json: string) => ipcRenderer.invoke('super-rules-save', json),
  superRulesCreate: () => ipcRenderer.invoke('super-rules-create'),
  // WP-2/4：验证门 / 冻结 / 预算
  superVerifyGet: (rule: string) => ipcRenderer.invoke('super-verify-get', rule),
  superVerifySet: (rule: string, cfg: unknown) => ipcRenderer.invoke('super-verify-set', rule, cfg),
  superEvidence: (provider: string, runId: number) => ipcRenderer.invoke('super-evidence', provider, runId),
  superFreeze: () => ipcRenderer.invoke('super-freeze'),
  superFreezeSet: (frozen: boolean, reason?: string) => ipcRenderer.invoke('super-freeze-set', frozen, reason),
  superBudgetGet: () => ipcRenderer.invoke('super-budget-get'),
  superBudgetSet: (b: unknown) => ipcRenderer.invoke('super-budget-set', b),
  superSecretsStatus: (source: string) => ipcRenderer.invoke('super-secrets-status', source),
  superSecretsSet: (source, key, confirmed) => ipcRenderer.invoke('super-secrets-set', source, key, confirmed),
  superSourceKeyStatus: (source) => ipcRenderer.invoke('super-source-key-status', source),
  superSourceKeyNew: (source, confirmed) => ipcRenderer.invoke('super-source-key-new', source, confirmed),
  superSourceKeyReveal: (source, confirmed) => ipcRenderer.invoke('super-source-key-reveal', source, confirmed),
  superEmitPreview: (source, type, subject, draft) => ipcRenderer.invoke('super-emit-preview', source, type, subject, draft),
  superEmitTest: (source, type, subject, confirmed) => ipcRenderer.invoke('super-emit-test', source, type, subject, confirmed),
  superSourceFormatGet: (source) => ipcRenderer.invoke('super-source-format-get', source),
  superSourceFormatSet: (source, mapping) => ipcRenderer.invoke('super-source-format-set', source, mapping),
  superSourceFormatsReconcile: (input) => ipcRenderer.invoke('super-source-formats-reconcile', input),
  superIngressStatus: () => ipcRenderer.invoke('super-ingress-status'),
  superIngressLog: (source) => ipcRenderer.invoke('super-ingress-log', source),
  superDraftGet: () => ipcRenderer.invoke('super-draft-get'),
  superDraftSet: (draft: Record<string, unknown> | null) => ipcRenderer.invoke('super-draft-set', draft),
  // M3：裁决日志 / 记忆 / 信任 / 健康 / 黑匣子 / 陪伴 / 能力矩阵 / 领域包
  superDecisions: (rule?: string, limit?: number, provider?: string) => ipcRenderer.invoke('super-decisions', rule, limit, provider),
  superMemoryWrite: (rule: string, md: string) => ipcRenderer.invoke('super-memory-write', rule, md),
  superMemoryRead: (rule: string) => ipcRenderer.invoke('super-memory-read', rule),
  superMemoryList: () => ipcRenderer.invoke('super-memory-list'),
  superTrustGet: (rule: string) => ipcRenderer.invoke('super-trust-get', rule),
  superTrustSet: (provider: string, rule: string, level: string, opts?: { confirmed?: boolean; reason?: string }) => ipcRenderer.invoke('super-trust-set', provider, rule, level, opts),
  superHealth: () => ipcRenderer.invoke('super-health'),
  superFacts: (q: { types?: string[]; rule?: string; limit?: number }) => ipcRenderer.invoke('super-facts', q),
  superRuleIslandGet: (rule: string) => ipcRenderer.invoke('super-rule-island-get', rule),
  superRuleIslandSet: (rule: string, s: unknown) => ipcRenderer.invoke('super-rule-island-set', rule, s),
  superCapabilities: () => ipcRenderer.invoke('super-capabilities'),
  superCapabilityAnnotate: (agent: string, tool: string, ok: boolean) => ipcRenderer.invoke('super-capability-annotate', agent, tool, ok),
  superDomainPacks: () => ipcRenderer.invoke('super-domain-packs'),
  superDomainPackSet: (id: string, enabled: boolean) => ipcRenderer.invoke('super-domain-pack-set', id, enabled),
  // WP-11 预设管理器：用户验证门预设
  superUserPresets: () => ipcRenderer.invoke('super-user-presets'),
  superUserPresetAdd: (label: string, commands: string[]) => ipcRenderer.invoke('super-user-preset-add', label, commands),
  superUserPresetRename: (id: string, label: string) => ipcRenderer.invoke('super-user-preset-rename', id, label),
  superUserPresetRemove: (id: string) => ipcRenderer.invoke('super-user-preset-remove', id),
  feishuApprovalStatus: (): Promise<FeishuApprovalStatus> => ipcRenderer.invoke('feishu-approval-status'),
  feishuApprovalConfigGet: (): Promise<FeishuApprovalConfig> => ipcRenderer.invoke('feishu-approval-config-get'),
  feishuApprovalConfigSet: (cfg: FeishuApprovalConfig): Promise<{ ok: boolean; config?: FeishuApprovalConfig; error?: string }> => ipcRenderer.invoke('feishu-approval-config-set', cfg),
  feishuApprovalTest: (): Promise<{ ok: boolean; dryRun: boolean; detail?: string; error?: string }> => ipcRenderer.invoke('feishu-approval-test'),
  onSuperSettings: (cb: (s: { verifyConfigs?: Record<string, SuperVerifyConfig>; ruleSettings?: Record<string, SuperRuleIslandSettings>; trustEntries?: Record<string, SuperTrustEntry>; budget?: SuperBudget; freeze?: SuperFreeze | null; tripped?: SuperBudget['tripped'] }) => void) => {
    const handler = (_e: unknown, s: { verifyConfigs?: Record<string, SuperVerifyConfig>; ruleSettings?: Record<string, SuperRuleIslandSettings>; trustEntries?: Record<string, SuperTrustEntry>; budget?: SuperBudget; freeze?: SuperFreeze | null; tripped?: SuperBudget['tripped'] }): void => cb(s)
    ipcRenderer.on('super-settings', handler)
    return () => ipcRenderer.removeListener('super-settings', handler)
  },
  loadState: (): Promise<Record<string, unknown> | null> => ipcRenderer.invoke('load-state'),
  saveState: (state: Record<string, unknown>): void => ipcRenderer.send('save-state', state)
}

contextBridge.exposeInMainWorld('island', api)
