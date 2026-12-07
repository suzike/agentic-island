// 真 PTY 终端（xterm.js + ConPTY PowerShell）：与本地 Windows 终端同源——
// vim/top 等 TUI、Claude Code/Codex 等交互式 CLI、颜色/光标/快捷键全部原生支持。
// 多标签：＋新增 / ✕关闭（杀进程）/ 双击改名；xterm 实例与 DOM 常驻模块级，切分区不丢。
// 视觉层：设计系统重做（ui/tokens + 共享组件 + lucide 图标），功能逻辑零改动。
//
// 模块结构（R9 补记）：
//   1. 模块级常驻层（组件卸载不销毁）：sessions（xterm 实例/DOM/fit）、persisted（标签列表）、
//      blocksStore（块装饰物）、搜索/冻结/挂起/断连等会话级状态镜像，以及 App↔终端的观察者桥
//      （commandObserver / cwdObserver / gitPulseObserver / pasteGuardRequest …）与跨分区注入队列。
//   2. 纯逻辑层：可测的数据变换全部在 logic/terminal.ts（块状态/搜索匹配/别名/导出/键位表…），
//      本文件只做「装配」——把纯函数接到 xterm 事件、PTY 数据流与 React 状态上。
//   3. 组件层：TerminalTab 负责 状态栏/工具面板/搜索条/块 UI/守卫横幅 的编排与渲染；
//      AgentCard 是 Coding Agent 会话卡；TerminalKeymapOverlay 是 R9 快捷键速查浮层（纯渲染）。
//   4. 布局铁律：内容区一像素不减，浮动 UI（角标/动作条/浮层）全部绝对定位悬浮；
//      动画只用 transform/opacity（AGENTS.md 约束 28/30）。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import { Terminal } from '@xterm/xterm'
import type { IDecoration, IMarker } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import {
  ArrowDownToLine, Bot, Brain, Camera, Check, CheckCircle2, ChevronDown, ChevronRight, ChevronUp, Clock,
  Clipboard, CornerDownRight, Crosshair, Eraser, File, Folder, FolderOpen, Gauge, History, Keyboard, ListChecks, Package,
  Pin, Play, Plus, Radio, RefreshCw, RotateCcw, Search, Settings2, ShieldAlert, Sparkles,
  Square, Star, Terminal as TerminalIcon, Ticket, Trash2, Wand2, X
} from 'lucide-react'
import type { AgentVM } from '../types'
import type { PromptLibrary, TerminalHighlightWord } from '../../../shared/protocol'
import type { LlmRequestConfig, TerminalAppearanceSettings, TerminalEnvironmentProfile, TerminalProjectInspection, TerminalProjectPrefEntry, TerminalSavedSession, TerminalShellProfile, TerminalStartupTask, TerminalThemePresetId, TerminalWorkspaceGroup, TerminalWorkspaceSettings, TerminalWorkspaceState } from '../../../shared/protocol'
import type { ShortcutDef } from '../logic/shortcuts'
import { island } from '../bridge'
import { addTerminalSend, buildTerminalDiagnosisPrompt, buildTerminalHandoffPrompt, buildTerminalSearchMatcher, buildTerminalSessionCommandList, buildTerminalSessionExport, buildTerminalSettingsDoc, buildTerminalTheme, collectTerminalOpenTodos, consumeTerminalInput, dropTerminalHistory, dropTerminalPaths, expandTerminalAlias, extractPowerShellCwd, extractTerminalExitCode, filterTerminalSends, findTerminalErrorLines, findTerminalHighlightLines, groupTerminalHistory, isDangerousTerminalCommand, lookupProjectPref, matchTerminalDangerPattern, mergeRepoWorkspaceGroups, normalizeTerminalAliases, normalizeTerminalCommandKey, normalizeTerminalDangerPatterns, normalizeTerminalHighlightWords, pairTerminalSolved, parseTerminalDirListingLine, parseTerminalSettingsDoc, pushTerminalSearchHistory, setLocationCommand, shouldCollapseTerminalBlock, suggestTerminalCommands, summarizeTerminalOutput, terminalBlockHits, terminalBlockMarkdown, terminalBlockNavTarget, terminalBlockPill, terminalBlockStatus, terminalBlockSummary, terminalIdleSuspendDue, terminalThemeById, terminalOutputTail, terminalProjectId, terminalQuoteSpan, toggleTerminalCwdFavorite, updateProjectPref, validateTerminalEnvKey, validateTerminalEnvValue, TERMINAL_BLOCK_COLLAPSE_LINES, TERMINAL_BLOCK_TRACK_LIMIT, TERMINAL_COMMANDS, TERMINAL_ERROR_WORDS, TERMINAL_HIGHLIGHT_COLOR_KEYS, TERMINAL_IDLE_SUSPEND_OPTIONS, TERMINAL_KEYMAP, TERMINAL_SEARCH_DECORATION_LIMIT, TERMINAL_THEME_PRESETS, TERMINAL_TODO_WORDS, updateTerminalCwd, type TerminalCommandGroup, type TerminalExportBlock, type TerminalHistoryEntry, type TerminalHighlightColorKey, type TerminalKeymapEntry, type TerminalSearchMatcher, type TerminalSendEntry, type TerminalSolvedPair, type TerminalThemeColors, type TerminalThemeBuilt } from '../logic/terminal'
import { extractVars, fillTemplate } from '../logic/promptWorkbench'
import { Badge, Button, Chip, EmptyState, IconButton, Input, Segmented, Slider, Switch } from '../ui/components'
import { fadeScaleIn, overlayPop } from '../ui/motion'
import { accentText, accent, fill, FS, gradient, hairline, ink, R, sem, semBg, SP, surface, text, transition } from '../ui/tokens'
import { TerminalRecoveryCenter } from './TerminalRecoveryCenter'

type TermTab = TerminalSavedSession

interface Session {
  term: Terminal
  fit: FitAddon
  el: HTMLDivElement
}

// 模块级：xterm 实例/DOM/标签列表 常驻，组件卸载（切分区）不销毁
const sessions = new Map<string, Session>()
const persisted = { tabs: [] as TermTab[], active: '' }
const inputBuffers = new Map<string, string>()
const historyStore: TerminalHistoryEntry[] = []
// 历史 id 不能只用 Date.now()+数组长度：达到 500 条上限后长度恒定，
// 同毫秒的多行粘贴会生成相同 id，删一条会误删整组。
let historySeq = 0
let commandObserver: ((id: string, command: string) => void) | null = null
let cwdObserver: ((id: string, cwd: string) => void) | null = null
// R8-1 git 脉冲观察者：命令完成 → 该 cwd 的仓库分区重查（App 节流）
let gitPulseObserver: ((cwd: string) => void) | null = null
let resultObserver: ((id: string, exitCode: number) => void) | null = null
// R7 直接键入的危险命令警示（输入已进 PTY 无法撤回 → 明示 + 一键中断，而非假装拦截）
let typedDangerObserver: ((id: string, command: string, pattern: string) => void) | null = null
// R7 多行粘贴守卫：paste() 在模块级 getSession 内，确认弹窗在组件层——经此桥接
let pasteGuardRequest: ((request: { text: string; lines: number; firstLine: string }) => void) | null = null
const outputTails = new Map<string, string>()
// OSC 633;D 退出码可能被 PTY 分片拆开：保留未完成的尾部，下一 chunk 拼上再解析
const exitCarry = new Map<string, string>()
const observedCwds = new Map<string, string>()
const restoredSnapshots = new Map<string, { text: string; at?: number }>()
const pendingStartupCommands = new Map<string, string[]>()
const runningCommands = new Map<string, Array<{ historyId: number; startedAt: number }>>()
const DEFAULT_APPEARANCE: TerminalAppearanceSettings = {
  preset: 'island', followIslandTheme: false, bgOpacity: 1, minContrast: false, brightBold: true,
  cursorBlink: true, cursorStyle: 'bar', fontFamily: "'Cascadia Code','JetBrains Mono',Consolas,'Courier New',monospace",
  fontSize: 12, // R9 调优：12.5 → 12（与岛整体排版一致）
  scrollback: 8000, selCopy: true, wrap: true, blocks: true
}
const DEFAULT_WORKSPACE_SETTINGS: TerminalWorkspaceSettings = { restoreMode: 'prompt', captureOutput: false, redactOutput: true, retentionDays: 7, maxSnapshotChars: 30_000, defaultProfile: 'powershell', defaultCwd: undefined, idleSuspendMin: 30, dangerPatterns: [], aliases: [], highlightWords: [], cwdFavorites: [], appearance: { ...DEFAULT_APPEARANCE } }
let workspaceCache: TerminalWorkspaceState = { version: 2, sessions: [], history: [], favorites: [], startupTasks: [], groups: [], envProfiles: [], settings: { ...DEFAULT_WORKSPACE_SETTINGS, appearance: { ...DEFAULT_APPEARANCE } }, projectPrefs: [], updatedAt: Date.now() }
let workspaceLoaded = false
let workspaceHandled = false
let workspaceLoadPromise: Promise<TerminalWorkspaceState> | null = null
// R7 危险命令拦截表镜像：设置 effect 同步（recordCommand 等 [] 依赖回调读镜像，不进依赖数组）
const dangerPatternsMirror: { patterns: string[] } = { patterns: [] }
// R8-11 命令别名镜像（runCommand 展开后过危险命令闸）与 R8-12 高亮词镜像（块完成扫描读）
const aliasesMirror: { aliases: Array<{ alias: string; command: string }> } = { aliases: [] }
const highlightWordsMirror: { words: TerminalHighlightWord[] } = { words: [] }
// R8-7 AI 诊断过的失败命令（等待同命令 exit 0 配对）+ 每会话已配对队列（跨渲染常驻）
let diagPendingPairs: TerminalSolvedPair[] = []
const solvedQueue = new Map<string, TerminalSolvedPair>()
const solvedListeners = new Set<() => void>()
function notifySolvedChange(): void { for (const cb of solvedListeners) cb() }
// R8-13 目录预览请求桥：getSession 内的行点击经此交组件层（与 pasteGuardRequest 同范式）
let dirPreviewRequest: ((request: { sessionId: string; path: string }) => void) | null = null
let workspaceSaveTimer: ReturnType<typeof setTimeout> | undefined
let workspaceUnloadSubscribed = false
let subscribed = false

// R1 增强（会话级状态，不落盘、不占布局）：字号缩放跨标签共享一份；选区即复制开关默认开。
// R5：这两个开关改由持久化外观设置驱动（模块态只是镜像），字号缩放结果防抖写回设置。
const terminalFont = { size: DEFAULT_APPEARANCE.fontSize }
const terminalSelCopy = { enabled: DEFAULT_APPEARANCE.selCopy }
const fontHintListeners = new Set<(px: number) => void>()
let fontZoomTimer: ReturnType<typeof setTimeout> | undefined
// R5：Ctrl+滚轮缩放停止后经此把最终字号写回持久化设置（含每项目偏好）
let fontSizeCommit: ((px: number) => void) | null = null
// 字号缩放绕过挂载 effect 的 fit 路径，经此把新 cols/rows 同步给状态栏（挂载时注册，卸载清空）
let dimsObserver: ((cols: number, rows: number) => void) | null = null
// 搜索防抖计时器放模块级：组件体 let 每次渲染重绑，clearTimeout 会清不到旧计时器（关搜索后仍补画高亮）
let searchScanTimer: ReturnType<typeof setTimeout> | undefined
// R9 搜索历史（会话内记忆，不上盘）：模块级数组保数据，组件层 state 只做渲染镜像
const searchHistoryLog: string[] = []

// ===== R5 外观与设置：持久化设置是唯一事实源，模块态只是镜像；任何变更即时生效 =====
const appearanceState: TerminalAppearanceSettings = { ...DEFAULT_APPEARANCE }
const liveTheme: { colors: TerminalThemeColors | null } = { colors: null }
// 岛主题色相/明暗变化（App 换主题）→ 跟随主题开启时终端实时重配色
const themeChangeListeners = new Set<() => void>()
let themeAttrObserver: MutationObserver | null = null
function subscribeIslandThemeChange(cb: () => void): () => void {
  themeChangeListeners.add(cb)
  if (!themeAttrObserver && typeof MutationObserver !== 'undefined') {
    themeAttrObserver = new MutationObserver(() => { for (const fn of themeChangeListeners) fn() })
    themeAttrObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-theme', 'data-theme-mode'] })
  }
  return () => { themeChangeListeners.delete(cb) }
}
function islandThemeHue(): { hue?: number; mode: 'dark' | 'light' } {
  try {
    const hue = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--th'))
    return { hue: Number.isFinite(hue) ? hue : undefined, mode: document.documentElement.dataset.themeMode === 'light' ? 'light' : 'dark' }
  } catch { return { mode: 'dark' } }
}

/** 计算并下发外观到所有会话（预设 → 跟随岛主题 → 背景淡色 → 最小对比度）；纯计算在 logic/terminal.ts */
function applyAppearanceToSessions(): TerminalThemeBuilt | null {
  const { hue, mode } = islandThemeHue()
  const built = buildTerminalTheme({
    preset: appearanceState.preset, followIslandTheme: appearanceState.followIslandTheme,
    islandHue: hue, islandMode: mode, bgOpacity: appearanceState.bgOpacity, minContrast: appearanceState.minContrast
  })
  liveTheme.colors = built.colors
  for (const [id, s] of sessions) {
    try {
      s.term.options.theme = { ...built.colors }
      s.term.options.cursorBlink = appearanceState.cursorBlink
      s.term.options.cursorStyle = appearanceState.cursorStyle
      s.term.options.drawBoldTextInBrightColors = appearanceState.brightBold
      s.term.options.fontFamily = appearanceState.fontFamily
      s.term.options.fontSize = terminalFont.size
      s.term.options.scrollback = appearanceState.scrollback
      if (s.el.isConnected) {
        s.fit.fit()
        if (id === persisted.active) dimsObserver?.(s.term.cols, s.term.rows)
      }
    } catch { /* 会话销毁中 */ }
  }
  return built
}

// R5 分块开关持久化：模块级应用（dispose/paint decorations），组件经监听器同步 UI 态
const blocksChangeListeners = new Set<(enabled: boolean) => void>()
function applyBlocksEnabled(enabled: boolean): void {
  if (terminalBlocks.enabled === enabled) return
  terminalBlocks.enabled = enabled
  if (!enabled) {
    for (const [, list] of blocksStore) for (const b of list) {
      if (b.deco) { try { b.deco.dispose() } catch { /* */ } b.deco = null }
      for (const d of b.flagDecos) { try { d.dispose() } catch { /* */ } }
      b.flagDecos = []
    }
    navAnchor.clear()
  } else {
    for (const [id, list] of blocksStore) {
      const s = sessions.get(id)
      if (s) for (const b of list) { paintBlock(s, b); paintRowFlags(s, b) }
    }
  }
  for (const cb of blocksChangeListeners) cb(enabled)
}

// R5 IME 组合视觉：xterm 5 的 helper textarea 透明，浏览器组合串用户看不见——
// 组合事件期间由岛侧浮层在光标处高亮显示组合文本（compositionend 即隐藏，不占布局）。
const imeState = { sessionId: '', text: '', active: false }
const imeListeners = new Set<() => void>()
function notifyIme(): void { for (const fn of imeListeners) fn() }

// R1 搜索强化：全量命中 + decoration 高亮（普通命中暗琥珀 / 当前命中亮琥珀），Enter/Shift+Enter 循环导航。
// 装饰挂在 marker 上跟随行移动，随会话存活；上限保护长缓冲的 DOM 规模（计数仍显示真实命中数）。
interface SearchMatch { row: number; col: number; len: number }
const SEARCH_MAX_DECOS = TERMINAL_SEARCH_DECORATION_LIMIT
const SEARCH_SCAN_CAP = 2000
const searchStore: { id: string; query: string; bufferLen: number; matches: SearchMatch[]; index: number; decos: IDecoration[]; active: IDecoration | null; blockHits: Set<number> } =
  { id: '', query: '', bufferLen: -1, matches: [], index: -1, decos: [], active: null, blockHits: new Set() }
// R3 宽输出折行：每会话记忆 DECAWM 状态（默认开）；切换向 xterm 写 \x1b[?7h/?7l，fit 不动
const wrapModes = new Map<string, boolean>()

// ===== R4 效率与全岛联动（会话级/全局模块态，不占布局）=====
// 广播：开=键盘输入回显到所有会话 PTY（主会话照常），全局开关跨标签记忆
const broadcastOn = { enabled: false }
// 冻结输出：冻结会话的 PTY 数据进 pending 暂存（不写 xterm），解冻一次性 write（PTY 侧照常收发）
const freezeSet = new Set<string>()
const frozenWrites = new Map<string, string>()
// 岛侧发送历史（快捷命令面板数据源）：所有提交过的命令（含面板/预设/注入），去重置顶，上限 100
const sendLog: TerminalSendEntry[] = []
// 跨分区注入队列：绑定投递时的目标会话，避免挂起/切会话后在别的会话里突然执行
const terminalInjections: Array<{ command: string; sessionId: string | null }> = []
let drainInjectionObserver: ((sessionId: string | null) => void) | null = null
/** 供其他分区（快捷/命令面板）投递命令：返回队列长度；终端不可达时命令排队，可达即执行。 */
export function enqueueTerminalCommands(commands: string[]): number {
  const target = persisted.active || null
  // 目标会话已挂起：不再静默排队（会在未来某个时刻突然执行），明确让调用方提示用户重连
  if (target && suspendedSessions.has(target)) return -1
  for (const command of commands) { const clean = command.trim(); if (clean) terminalInjections.push({ command: clean, sessionId: target }) }
  // 终端已挂载时立即尝试排空；未挂载则由 mount 后的 effect 排空
  if (drainInjectionObserver) setTimeout(() => drainInjectionObserver?.(target), 0)
  return terminalInjections.length
}

// ===== R8-6 AI 编排试跑输出 → 终端只读视图：模块级暂存 + 订阅（App 切分区后 TerminalTab 渲染浮层）=====
export interface TerminalRunViewData { title: string; text: string; ts: number }
const reviewLogMirror: Array<{ at: number; command: string; detail: string }> = []
const runViewStore: { data: TerminalRunViewData | null } = { data: null }
const runViewListeners = new Set<() => void>()
export function openTerminalRunView(title: string, text: string): void {
  runViewStore.data = { title: String(title || '').slice(0, 160), text: String(text || '').slice(0, 12_000), ts: Date.now() }
  for (const cb of runViewListeners) cb()
}

// ===== R8-5 全局命令面板数据源：岛侧发送历史快照（最近 30 条，App 组装 paletteCommands 时读取）=====
export function terminalSendLogSnapshot(max = 30): TerminalSendEntry[] {
  return sendLog.slice(0, Math.max(0, max)).map((entry) => ({ ...entry }))
}

// ===== R8-10 迷你条终端池快照（只读；App 低频轮询，不给迷你条加常驻订阅）=====
export function terminalAmbientSnapshot(): { sessions: number; running: number; suspended: number; lost: number } {
  return { sessions: sessions.size, running: runningCommands.size, suspended: suspendedSessions.size, lost: lostSessions.size }
}

// 终端现场快照（问答工具面板「引用终端现场」）：模块级保留最近活动终端与输出尾窗，
// 切到问答分区、TerminalTab 卸载后仍可取到；没有输出/从未开终端时返回 null。
let lastTerminalActiveId = ''
export function terminalLastContextSnapshot(): { cwd: string; tail: string } | null {
  const id = lastTerminalActiveId
  if (!id) return null
  const raw = outputTails.get(id) || ''
  const tail = raw.split('\n').filter((line) => line.trim()).slice(-30).join('\n')
  if (!tail) return null
  const meta = (workspaceCache.sessions || []).find((session) => session.id === id)
  return { cwd: observedCwds.get(id) || meta?.cwd || '', tail }
}

// ===== Stage2 迷你条 HUD：命令完成轻事件（spec §3.2/§3.9）=====
// 事件驱动（resultObserver 的完成沿，termAmbient running→idle 同源），零新增轮询。
// 终端分区未挂载时监听器自然收不到事件——HUD 优雅降级，不补轮询。
export interface TermDoneEvent { id: string; command: string; exitCode: number; durationMs: number; tail: string; cwd?: string }
let termDoneObserver: ((e: TermDoneEvent) => void) | null = null
export function setTermDoneListener(cb: ((e: TermDoneEvent) => void) | null): void { termDoneObserver = cb }

/** 最近命令行（终端面板用，spec §5.3）：只读历史尾窗，含运行中标记 */
export interface TermRecentCommand { id: number; command: string; exitCode?: number; durationMs?: number; running: boolean }
export function terminalRecentCommandsSnapshot(max = 3): TermRecentCommand[] {
  const runningIds = new Set<number>()
  for (const list of runningCommands.values()) for (const r of list) runningIds.add(r.historyId)
  return historyStore.slice(0, Math.max(0, max)).map((h) => ({
    id: h.id, command: h.command, running: runningIds.has(h.id),
    ...(h.exitCode !== undefined ? { exitCode: h.exitCode } : {}),
    ...(h.durationMs !== undefined ? { durationMs: h.durationMs } : {})
  }))
}

// ===== R6 空闲挂起：会话空闲 N 分钟自动挂起 PTY 释放资源（设置面板可关，默认 30 分）=====
// 挂起 = 杀 PTY 进程但保留尺寸/profile/cwd/env 元数据（ptySuspend），回车按原配置自动重启（ptyInput
// 的自动重启语义复用，"输入任意内容自动重启"不受影响）。命令运行中（runningCommands 有记录）绝不挂起——
// 长时间无输出的构建/安装不算空闲；Shell 集成 exit 语义（OSC 633 退出码 + 退出提示）不经过此路径。
const suspendedSessions = new Set<string>()
const lastPtyActivity = new Map<string, number>()
const suspendListeners = new Set<() => void>()
// ===== R7 稳定性边界（会话级模块态）=====
// 断连韧性：pty-lost（自动重启失败）→ 标记；收到该会话任何 PTY 数据或手动重连成功即摘除
const lostSessions = new Set<string>()
const lostListeners = new Set<() => void>()
function notifyLostChange(): void { for (const cb of lostListeners) cb() }
// 输出响铃（BEL）：xterm onBell → 状态栏闪烁 + 岛响铃（声音全局 1.5s 节流，防连环 BEL 轰炸）
const bellListeners = new Set<(id: string) => void>()
let lastBellSoundAt = 0
// PTY resize 防抖：快速拖拽期间 fit 每帧触发 onResize，PTY resize 120ms 尾部合并（UI 即时、ConPTY 收敛）
const ptyResizeTimers = new Map<string, ReturnType<typeof setTimeout>>()

// R7 泄漏审计句柄（只读尺寸，无副作用）：隔离探针反复创建/关闭会话 20 轮后逐容器比对，证明零泄漏
function termAuditSnapshot(): Record<string, number | boolean> {
  let blocks = 0
  for (const list of blocksStore.values()) blocks += list.length
  return {
    sessions: sessions.size,
    inputBuffers: inputBuffers.size,
    outputTails: outputTails.size,
    observedCwds: observedCwds.size,
    restoredSnapshots: restoredSnapshots.size,
    pendingStartupCommands: pendingStartupCommands.size,
    runningCommands: runningCommands.size,
    blocks,
    navAnchor: navAnchor.size,
    wrapModes: wrapModes.size,
    freezeSet: freezeSet.size,
    frozenWrites: frozenWrites.size,
    suspended: suspendedSessions.size,
    lastActivity: lastPtyActivity.size,
    resizeTimers: ptyResizeTimers.size,
    ime: imeState.active
  }
}
;(window as unknown as { __termAudit?: () => Record<string, number | boolean> }).__termAudit = termAuditSnapshot
// R8 探针/插桩句柄：迷你条终端池快照 + 试跑只读视图（审计探针只读使用）
;(window as unknown as { __termAmbient?: typeof terminalAmbientSnapshot }).__termAmbient = terminalAmbientSnapshot
;(window as unknown as { __termRunView?: typeof openTerminalRunView }).__termRunView = openTerminalRunView
;(window as unknown as { __termReviewLog?: typeof reviewLogMirror }).__termReviewLog = reviewLogMirror
// R8 探针只读：别名/高亮词镜像（诊断用）
;(window as unknown as { __termR8?: { aliases: { aliases: unknown[] }; words: { words: unknown[] } } }).__termR8 = { aliases: aliasesMirror, words: highlightWordsMirror }
// 挂起档位模块镜像（持久化设置在 TerminalWorkspaceSettings.idleSuspendMin；组件同步到此，定时器只读镜像）
const idleSuspendState = { min: DEFAULT_WORKSPACE_SETTINGS.idleSuspendMin }
let idleSuspendTimer: ReturnType<typeof setInterval> | undefined
function touchPtyActivity(id: string): void { lastPtyActivity.set(id, Date.now()) }
function notifySuspendChange(): void { for (const cb of suspendListeners) cb() }
async function suspendSession(id: string, thresholdMin: number): Promise<void> {
  const s = sessions.get(id)
  if (!s || suspendedSessions.has(id)) return
  const alive = await island.ptySuspend(id).catch(() => false)
  if (!alive) return // PTY 已自行退出（[[会话已退出]]提示已写过）：无事可挂
  // await 期间用户可能已关闭标签：关闭是终态，不能再写已 dispose 的 xterm / 残留挂起标记
  if (sessions.get(id) !== s) return
  suspendedSessions.add(id)
  try { s.term.write(`\r\n\x1b[90m── 会话已挂起 · 空闲 ${thresholdMin} 分钟 · 回车重连 ──\x1b[0m\r\n`) } catch { /* xterm 已销毁 */ }
  notifySuspendChange()
}
function ensureIdleSuspendTimer(): void {
  if (idleSuspendTimer) return
  idleSuspendTimer = setInterval(() => {
    const thresholdMin = idleSuspendState.min
    if (!(thresholdMin > 0)) return
    const now = Date.now()
    for (const tab of persisted.tabs) {
      const id = tab.id
      if (suspendedSessions.has(id)) continue
      if (!sessions.has(id)) continue // xterm 会话不存在（已关闭）：无可挂
      if (runningCommands.has(id)) continue // 命令运行中：绝不挂起
      if (terminalIdleSuspendDue(lastPtyActivity.get(id) || 0, now, thresholdMin)) void suspendSession(id, thresholdMin)
    }
  }, 15_000)
}

// ===== R2 块状输出（岛化）=====
// 每条命令一个「块」：marker 钉在命令提示行（块首），一块只挂 1 个 xterm decoration——
// 上缘 1px 分隔线 + 左缘 2px 状态色条 + 右上 exit pill 都画在同一元素上（随 buffer 滚动移动、
// 锚行出视口由 xterm 自动 display:none）。铁律：内容区一像素不减，全部绝对定位悬浮；
// 折叠用 React 覆盖层盖住输出行（buffer 内容原样保留，点击展开），动画只用 opacity/transform。
const terminalBlocks = { enabled: true }
// R9：块跟踪/搜索 decoration 上限与折叠阈值收敛为 logic/terminal.ts 常量（组件与测试共享同一事实源）
const BLOCK_MAX = TERMINAL_BLOCK_TRACK_LIMIT            // 每会话块跟踪上限 = decoration 上限（1 块 1 decoration）
const BLOCK_BAR_MAX_LINES = 400  // 左条高度上限（超长块只画前 400 行，防巨型元素）
const BLOCK_COLLAPSE_LINES = TERMINAL_BLOCK_COLLAPSE_LINES // 超过 40 行的块可折叠（R9：50 → 40）
const BLOCK_TEXT_CAP = 6000      // 块文本动作（问答/便签/诊断）截断
const navAnchor = new Map<string, number>()
// R9 块动作键盘可达：块 pill（Tab 聚焦）→ 组件层显示该块动作条；null=收起（Esc/失焦到条外）
let blockFocusObserver: ((request: { sessionId: string; historyId: number; top: number } | null) => void) | null = null

interface TermBlock {
  sessionId: string
  historyId: number
  command: string
  cwd?: string
  ts: number
  marker: IMarker
  deco: IDecoration | null
  exitCode?: number
  durationMs?: number
  lineCount: number | null
  firstLine: string
  collapsed: boolean
  // R3：块完成时扫出的错误行（row 相对输出首行）；每行一个行左缘旗标 decoration
  errorRows: { row: number; text: string }[] | null
  // R4：TODO/FIXME/待办 行（同 R3 机制、紫色旗标）；动作条「转待办」把行文本送进待办分区
  todoRows: { row: number; text: string }[] | null
  // R8-12 用户自定义高亮词行（同 R3 旗标机制、颜色按词条语义键）
  hlRows: { row: number; text: string; color?: string }[] | null
  flagDecos: IDecoration[]
}
const blocksStore = new Map<string, TermBlock[]>()
const blockScrollCbs = new Set<() => void>()

const blockColor = (exitCode?: number): string => {
  const status = terminalBlockStatus(exitCode)
  return status === 'ok' ? sem.calm : status === 'fail' ? sem.danger : sem.run
}

function captureFirstLine(s: Session, b: TermBlock): void {
  try {
    const line = s.term.buffer.active.getLine(b.marker.line + 1)
    b.firstLine = (line?.translateToString(true) || '').trim().slice(0, 60)
  } catch { b.firstLine = '' }
}

/** R3 鼠标事件 → 缓冲区行列（视口内行 + viewportY；列按单元宽换算）。点在屏幕外返回 null。 */
function bufferPosFromEvent(s: Session, ev: MouseEvent): { row: number; col: number } | null {
  const screen = s.el.querySelector<HTMLElement>('.xterm-screen')
  if (!screen) return null
  const rect = screen.getBoundingClientRect()
  const cellW = rect.width / Math.max(1, s.term.cols)
  const cellH = rect.height / Math.max(1, s.term.rows)
  const col = Math.floor((ev.clientX - rect.left) / cellW)
  const visual = Math.floor((ev.clientY - rect.top) / cellH)
  if (col < 0 || visual < 0) return null
  return { row: s.term.buffer.active.viewportY + visual, col }
}

/** 块元素样式：1 decoration 承载 上缘分隔线 + 左缘状态条 + 右上 exit pill（onRender 幂等）。
 * R6 渲染幂等：滚动/每渲染帧都会重跑 onRender（基准场景 F：500 块下滚动 FPS 22 vs 无块 239）——
 * 全部视觉输入（exit/行数/搜索命中）编进签名，签名不变整段跳过；样式结果与逐帧重画完全一致。 */
function styleBlockElement(el: HTMLElement, b: TermBlock): void {
  const sig = `${b.historyId}|${b.exitCode}|${b.lineCount}|${searchStore.blockHits.has(b.historyId) ? 1 : 0}`
  if (el.dataset.blockSig === sig) return
  el.dataset.blockSig = sig
  const color = blockColor(b.exitCode)
  el.style.background = 'transparent'
  el.style.boxSizing = 'border-box'
  el.style.borderTop = `1px solid ${semBg(color, 0.55)}`
  el.style.borderLeft = `2px solid ${color}`
  el.style.pointerEvents = 'none'
  el.dataset.blockEdge = String(b.historyId)
  let pill = el.querySelector<HTMLElement>('[data-block-pill]')
  if (!pill) {
    pill = document.createElement('div')
    pill.dataset.blockPill = 'true'
    pill.style.cssText = `position:absolute;top:0;right:0;transform:translateY(-55%);pointer-events:auto;display:flex;align-items:center;height:15px;padding:0 7px;border-radius:999px;background:rgba(9,12,16,.92);border:0.5px solid ${hairline(0.18)};font-family:${MONO};font-size:9px;font-weight:700;white-space:nowrap;z-index:6`
    el.appendChild(pill)
  }
  pill.textContent = terminalBlockPill(b.exitCode, b.lineCount, BLOCK_COLLAPSE_LINES)
  // R3：pill 悬停 = 完整命令原文 + 开始时间（长命令被 pill 省略时的补偿，title 不占布局）
  pill.title = `${fmtClock(b.ts)} · ${b.command}`
  pill.style.color = color
  // R3 搜索命中定位：命中所在块的 pill 琥珀描边 + 光圈，命中分布一眼可见
  const hit = searchStore.blockHits.has(b.historyId)
  pill.style.borderColor = hit ? semBg(sem.warn, 0.9) : semBg(color, 0.5)
  pill.style.boxShadow = hit ? `0 0 0 2px ${semBg(sem.warn, 0.28)}` : 'none'
  if (hit) pill.dataset.blockHit = 'true'; else delete pill.dataset.blockHit
  // 运行中：整 pill opacity 脉冲（纯 opacity 关键帧）；完成即停
  pill.style.animation = b.exitCode === undefined ? 'ai-dotpulse 1.6s ease-in-out infinite' : 'none'
  const collapsible = shouldCollapseTerminalBlock(b.lineCount, BLOCK_COLLAPSE_LINES)
  pill.style.cursor = collapsible ? 'pointer' : 'default'
  pill.onclick = collapsible
    ? (e) => { e.stopPropagation(); toggleBlockCollapse(b.sessionId, b.historyId) }
    : null
  // R9 无障碍 + 键盘可达：pill 可 Tab 聚焦（aria-label 描述状态而非外观）；聚焦 → 动作条浮出，
  // Enter/Space 切换折叠，Esc 收起动作条。onRender 幂等路径里重复赋值是幂等的，无副作用。
  pill.tabIndex = 0
  pill.setAttribute('role', collapsible ? 'button' : 'status')
  pill.setAttribute('aria-label', `命令块 ${pill.textContent || ''}：${b.command.slice(0, 80)}`)
  if (collapsible) pill.setAttribute('aria-expanded', b.collapsed ? 'false' : 'true')
  pill.onfocus = () => {
    const frame = el.closest('[data-terminal-frame]')
    const frameRect = frame?.getBoundingClientRect()
    if (!frameRect) return
    const pillRect = pill.getBoundingClientRect()
    blockFocusObserver?.({ sessionId: b.sessionId, historyId: b.historyId, top: Math.max(2, Math.min(pillRect.top - frameRect.top, frameRect.height - 34)) })
  }
  pill.onblur = (ev) => {
    const related = ev.relatedTarget as HTMLElement | null
    if (!related?.closest('[data-block-actions]')) blockFocusObserver?.(null) // 焦点移出动作条才收起
  }
  pill.onkeydown = (ev) => {
    if (ev.key === 'Escape') { ev.stopPropagation(); pill.blur(); blockFocusObserver?.(null) }
    if (collapsible && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); toggleBlockCollapse(b.sessionId, b.historyId) }
  }
}

/** （重）画块 decoration：换状态/固化高度时 dispose 旧的再注册新的 */
function paintBlock(s: Session, b: TermBlock): void {
  if (b.deco) { try { b.deco.dispose() } catch { /* */ } b.deco = null }
  if (!terminalBlocks.enabled || b.marker.isDisposed || b.marker.line < 0) return
  const lines = Math.max(1, Math.min(b.lineCount ?? 1, BLOCK_BAR_MAX_LINES))
  try {
    const deco = s.term.registerDecoration({ marker: b.marker, x: 0, width: Math.max(1, s.term.cols), height: lines, layer: 'top' })
    if (!deco) return
    deco.onRender((el) => styleBlockElement(el, b))
    b.deco = deco
  } catch { b.deco = null }
}

/** R3/R4/R8 行旗标：错误行（琥珀）/ TODO 行（紫色）/ 用户高亮词行（按词条语义键）→ 行左缘旗标 decoration；hover title 显示行内容，点击定位该行 */
function paintRowFlags(s: Session, b: TermBlock): void {
  for (const d of b.flagDecos) { try { d.dispose() } catch { /* */ } }
  b.flagDecos = []
  if (!terminalBlocks.enabled || b.marker.isDisposed || b.marker.line < 0) return
  const hlColor = (fr?: { color?: string }): string => fr?.color === 'warn' ? sem.warn : fr?.color === 'danger' ? sem.danger : fr?.color === 'calm' ? sem.calm : fr?.color === 'focus' ? sem.focus : accent()
  const groups: Array<{ rows: Array<{ row: number; text: string; color?: string }> | null; attr: string; color: string | ((fr: { color?: string }) => string) }> = [
    { rows: b.errorRows, attr: 'error-flag', color: sem.warn },
    { rows: b.todoRows, attr: 'todo-flag', color: sem.focus },
    { rows: b.hlRows, attr: 'hl-flag', color: hlColor }
  ]
  let cursorAbs: number
  try { cursorAbs = s.term.buffer.active.baseY + s.term.buffer.active.cursorY } catch { return }
  for (const group of groups) {
    if (!group.rows?.length) continue
    for (const fr of group.rows.slice(0, 12)) {
      const offset = b.marker.line + 1 + fr.row - cursorAbs
      let marker: IMarker | undefined
      try { marker = s.term.registerMarker(offset) } catch { continue }
      if (!marker || marker.line < 0) continue
      try {
        const deco = s.term.registerDecoration({ marker, x: 0, width: 1, layer: 'top' })
        if (!deco) continue
        deco.onRender((el) => {
          // R6 渲染幂等：旗标内容（fr 行号+文本）在该 decoration 生命周期内不变，只装配一次
          if (el.dataset.flagReady === '1') return
          el.dataset.flagReady = '1'
          el.style.pointerEvents = 'auto' // 只加指针事件；xterm 定位的内联 left/top 不能整体重写
          let flag = el.querySelector<HTMLElement>(`[data-${group.attr}]`)
          if (!flag) {
            flag = document.createElement('div')
            flag.dataset[group.attr === 'error-flag' ? 'errorFlag' : group.attr === 'todo-flag' ? 'todoFlag' : 'hlFlag'] = 'true'
            flag.style.cssText = `position:absolute;left:0;top:0;width:3px;height:100%;min-height:11px;border-radius:2px;background:${typeof group.color === 'function' ? group.color(fr) : group.color};opacity:.85;cursor:pointer;z-index:5`
            flag.onclick = () => { if (marker && !marker.isDisposed && marker.line >= 0) { try { s.term.scrollToLine(marker.line) } catch { /* */ } } }
            el.appendChild(flag) // 旗标必须显式挂进 decoration 元素（xterm 只负责定位容器本身）
          }
          flag.title = fr.text
        })
        b.flagDecos.push(deco)
      } catch { /* */ }
    }
  }
}

function beginTerminalBlock(sessionId: string, historyId: number, command: string, cwd?: string): void {
  if (!terminalBlocks.enabled) return
  const s = sessions.get(sessionId)
  if (!s) return
  let marker: IMarker | undefined
  try {
    // 块首 = 命令「逻辑行」的第一视觉行：Enter 时光标停在被折行命令的末视觉行，
    // isWrapped 标在「续行」上，自光标行向上并掉所有续行（与 linkProvider 的逻辑行拼合同款走法）
    const buf = s.term.buffer.active
    let line = buf.baseY + buf.cursorY
    while (line > 0 && buf.getLine(line)?.isWrapped) line -= 1
    marker = s.term.registerMarker(line - (buf.baseY + buf.cursorY))
  } catch { return }
  if (!marker || marker.line < 0) return
  const blocks = blocksStore.get(sessionId) || []
  // 新提示行出现 = 上一块几何已知，顺手固化上一块（左条拉满高度）
  const prev = blocks.at(-1)
  if (prev && prev.lineCount === null && !prev.marker.isDisposed && prev.marker.line >= 0) {
    prev.lineCount = Math.max(1, marker.line - prev.marker.line)
    captureFirstLine(s, prev)
    paintBlock(s, prev)
  }
  const block: TermBlock = { sessionId, historyId, command, cwd, ts: Date.now(), marker, deco: null, lineCount: null, firstLine: '', collapsed: false, errorRows: null, todoRows: null, hlRows: null, flagDecos: [] }
  blocks.push(block)
  while (blocks.length > BLOCK_MAX) {
    const dropped = blocks.shift()
    if (dropped) {
      if (dropped.deco) { try { dropped.deco.dispose() } catch { /* */ } }
      try { dropped.marker.dispose() } catch { /* */ }
    }
  }
  blocksStore.set(sessionId, blocks)
  paintBlock(s, block)
}

function endTerminalBlock(sessionId: string, exitCode: number, durationMs: number, historyId?: number): void {
  const blocks = blocksStore.get(sessionId)
  const s = sessions.get(sessionId)
  if (!blocks?.length || !s) return
  const b = [...blocks].reverse().find((x) => x.exitCode === undefined && (historyId == null || x.historyId === historyId))
  if (!b) return
  b.exitCode = exitCode
  b.durationMs = durationMs
  paintBlock(s, b) // 先换状态色
  // 延迟固化几何：等新提示行打印完（OSC 633;D 先于提示行到达，光标此刻滞后）
  setTimeout(() => {
    if (b.lineCount !== null) return
    if (b.marker.isDisposed || b.marker.line < 0) return
    try {
      const buf = s.term.buffer.active
      const cursorAbs = buf.baseY + buf.cursorY
      // lineCount 语义与 beginTerminalBlock 对齐（= 下一块首行 - 本块首行）：此前 -1 会让
      // readBlockText 的开区间漏读最后一行输出——「复制上轮输出」读到的最近完成块永远是空正文。
      b.lineCount = Math.max(1, Math.min(cursorAbs - b.marker.line, 8000))
      captureFirstLine(s, b)
    } catch { b.lineCount = 1 }
    // R3/R4 行旗标扫描：直接扫输出区（marker+1 .. 光标行+2）——不复用 readBlockText：
    // 此刻 lineCount = cursorAbs - marker.line - 1 与 readBlockText 的开区间语义差一行，
    // 单行输出块（cmd /c echo ERROR:x）会整行漏读。提示行文本不含错误词，多扫 2 行无害。
    try {
      const buf2 = s.term.buffer.active
      const start2 = b.marker.line
      const scanEnd = Math.min(buf2.length, buf2.baseY + buf2.cursorY + 2, start2 + 1 + 800)
      const lines: string[] = []
      for (let row = start2 + 1; row < scanEnd; row++) lines.push(buf2.getLine(row)?.translateToString(true) || '')
      const joined = lines.join('\n')
      b.errorRows = findTerminalErrorLines(joined, TERMINAL_ERROR_WORDS).slice(0, 12)
      b.todoRows = findTerminalErrorLines(joined, TERMINAL_TODO_WORDS).slice(0, 12)
      b.hlRows = findTerminalHighlightLines(joined, highlightWordsMirror.words).slice(0, 12) // R8-12 自定义高亮词
    } catch { b.errorRows = []; b.todoRows = []; b.hlRows = [] }
    paintBlock(s, b)
    paintRowFlags(s, b)
  }, 180)
}

/** 块文本读取：从 buffer 逐行拼（点击动作时才读，O(块行数)，不做逐行 DOM）；capChars 供会话导出放宽截断 */
function readBlockText(sessionId: string, historyId: number, capChars = BLOCK_TEXT_CAP): { command: string; cwd?: string; exitCode?: number; durationMs?: number; text: string } | null {
  const s = sessions.get(sessionId)
  const b = blocksStore.get(sessionId)?.find((x) => x.historyId === historyId)
  if (!s || !b || b.marker.line < 0) return null
  const buf = s.term.buffer.active
  const start = b.marker.line
  const end = b.lineCount !== null ? Math.min(buf.length, start + b.lineCount) : Math.min(buf.length, start + 2000)
  const parts: string[] = []
  let size = 0
  for (let row = start + 1; row < end; row++) {
    const line = buf.getLine(row)?.translateToString(true) || ''
    parts.push(line)
    size += line.length + 1
    if (size > capChars || parts.length > 800) { parts.push('…（长输出已截断）'); break }
  }
  return { command: b.command, cwd: b.cwd, exitCode: b.exitCode, durationMs: b.durationMs, text: parts.join('\n').replace(/\s+$/, '') }
}

function jumpTerminalBlock(sessionId: string, dir: 1 | -1): void {
  const s = sessions.get(sessionId)
  const blocks = blocksStore.get(sessionId)
  if (!s || !blocks?.length) return
  const starts = blocks.map((b) => b.marker.line).filter((l) => l >= 0)
  if (!starts.length) return
  const buf = s.term.buffer.active
  const current = navAnchor.get(sessionId) ?? buf.baseY + buf.cursorY
  const target = terminalBlockNavTarget(starts, current, dir)
  if (target === null) return
  navAnchor.set(sessionId, target)
  try { s.term.scrollToLine(target) } catch { /* */ }
}

/** 折叠/展开：buffer 不动，React 覆盖层盖住输出行 + 重画 decoration（pill 状态同步） */
function toggleBlockCollapse(sessionId: string, historyId: number): void {
  const s = sessions.get(sessionId)
  const b = blocksStore.get(sessionId)?.find((x) => x.historyId === historyId)
  if (!s || !b) return
  b.collapsed = !b.collapsed
  paintBlock(s, b)
  for (const cb of blockScrollCbs) cb()
}

const newTerminalTab = (index = 1, cwd?: string, profile: TerminalShellProfile = 'powershell', envProfileId?: string): TermTab => {
  const now = Date.now()
  return { id: `t${now}-${Math.random().toString(36).slice(2, 7)}`, name: `${profile === 'powershell' ? 'PowerShell' : profile === 'pwsh' ? 'PowerShell 7' : profile.toUpperCase()} ${index}`, cwd, profile, envProfileId, createdAt: now, lastActiveAt: now, commandCount: 0, projectId: terminalProjectId(cwd) }
}

function loadWorkspaceOnce(): Promise<TerminalWorkspaceState> {
  if (!workspaceLoadPromise) workspaceLoadPromise = island.loadTerminalWorkspace().then((state) => { workspaceCache = state; workspaceLoaded = true; return state })
  return workspaceLoadPromise
}

function scheduleWorkspaceSave(): void {
  if (!workspaceLoaded) return
  clearTimeout(workspaceSaveTimer)
  workspaceSaveTimer = setTimeout(() => island.saveTerminalWorkspace({ ...workspaceCache, updatedAt: Date.now() }), 700)
}

function subscribeWorkspaceUnloadOnce(): void {
  if (workspaceUnloadSubscribed) return
  workspaceUnloadSubscribed = true
  window.addEventListener('beforeunload', () => {
    if (!workspaceLoaded) return
    clearTimeout(workspaceSaveTimer)
    island.saveTerminalWorkspace({ ...workspaceCache, updatedAt: Date.now() })
  })
}

function getSession(id: string): Session {
  let s = sessions.get(id)
  if (s) return s
  const term = new Terminal({
    fontFamily: appearanceState.fontFamily,
    fontSize: terminalFont.size,
    allowProposedApi: true, // R1 搜索高亮用 registerDecoration（xterm proposed API）
    lineHeight: 1.3,
    letterSpacing: 0.2,
    cursorBlink: appearanceState.cursorBlink,
    cursorStyle: appearanceState.cursorStyle,
    drawBoldTextInBrightColors: appearanceState.brightBold,
    allowTransparency: true,
    scrollback: appearanceState.scrollback,
    // R5 配色：跟随持久化外观（岛默认 = 精调 One Dark 风配色，背景透明由框体渐变供底）
    theme: liveTheme.colors ? { ...liveTheme.colors } : { ...terminalThemeById('island').colors },
    // R3 OSC 8 超链接：xterm 6 内建解析（\x1b]8;;URL…），只需提供安全的激活器——不设 handler 时
    // xterm 会走 confirm() 兜底（Electron 渲染层没有 confirm，点击会静默失效）。只放行 http/https
    // 与本地路径，其余协议（javascript: / file: 等）直接丢弃。
    linkHandler: {
      activate: (_event, text) => {
        if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^https?:\/\//i.test(text)) return
        openTerminalLink(text)
      },
      hover: (_event, text) => { el.dataset.osc8Hover = text.slice(0, 120) },
      leave: () => { delete el.dataset.osc8Hover }
    }
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  const el = document.createElement('div')
  el.style.cssText = 'width:100%;height:100%'
  term.open(el)
  // R5 IME 组合视觉：组合事件期间由岛侧浮层显示组合文本（xterm 的组合串本身不可见）
  const helper = el.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')
  if (helper && !helper.dataset.imeWired) {
    helper.dataset.imeWired = '1'
    helper.addEventListener('compositionstart', (e) => { imeState.sessionId = id; imeState.text = e.data || ''; imeState.active = true; notifyIme() })
    helper.addEventListener('compositionupdate', (e) => { if (imeState.active) { imeState.text = e.data || imeState.text; notifyIme() } })
    helper.addEventListener('compositionend', (e) => {
      if (imeState.sessionId === id) {
        if (e.data) imeState.text = '' // 组合完成：文本已上屏，浮层立即隐藏
        imeState.active = false
        notifyIme()
      }
    })
    helper.addEventListener('blur', () => { if (imeState.active && imeState.sessionId === id) { imeState.active = false; imeState.text = ''; notifyIme() } })
  }
  // R5 折行默认（新会话）：持久化设置为关时，会话一开就写 DECAWM off（状态栏开关仍可按会话切换）
  if (!appearanceState.wrap) {
    wrapModes.set(id, false)
    try { term.write('\x1b[?7l') } catch { /* */ }
  }
  const restored = restoredSnapshots.get(id)
  if (restored?.text) {
    term.writeln(`\x1b[90m── 历史输出快照 · ${restored.at ? new Date(restored.at).toLocaleString('zh-CN') : '上次会话'} · 以下内容不会重新执行 ──\x1b[0m`)
    term.write(restored.text.replace(/\n/g, '\r\n'))
    term.writeln('\r\n\x1b[90m── 新会话从这里开始 ──\x1b[0m')
    restoredSnapshots.delete(id)
  }
  term.onData((data) => {
    const next = consumeTerminalInput(inputBuffers.get(id) || '', data)
    inputBuffers.set(id, next.buffer)
    const submittedList = next.all || (next.submitted ? [next.submitted] : [])
    // 交互式 TUI（vim/claude 等）使用 alternate buffer：里面的回车是程序输入，
    // 不是 shell 命令。若记进 runningCommands，退出码会对错位、队列永远卡在“运行中”。
    const inTui = term.buffer.active.type === 'alternate'
    if (!inTui) {
      for (const submitted of submittedList) {
        commandObserver?.(id, submitted)
        // R7 直接键入路径（Enter 已把命令送进 PTY，无法撤回）：命中内置识别或自定义拦截表 → 明示警示横幅 + 一键中断
        const typedPattern = matchTerminalDangerPattern(submitted, dangerPatternsMirror.patterns)
        if (typedPattern || isDangerousTerminalCommand(submitted)) typedDangerObserver?.(id, submitted, typedPattern || '内置危险命令识别')
      }
    }
    touchPtyActivity(id) // R6：用户输入也是活动
    if (suspendedSessions.delete(id)) {
      notifySuspendChange() // R6：任意输入（含回车）即重连，摘掉挂起角标
      // 等 ptyInput 的自动重启就绪后再执行排队的注入
      setTimeout(() => drainInjectionObserver?.(id), 150)
    }
    island.ptyInput(id, data)
    // R4 广播：开关开时同一输入回显到所有其他会话 PTY（本会话照常；角标逐会话提示）
    if (broadcastOn.enabled) {
      for (const tab of persisted.tabs) if (tab.id !== id) island.ptyInput(tab.id, data)
    }
  })
  // R7 快速 resize 压测：拖拽期间 fit 每帧触发 onResize——PTY resize 做 120ms 尾部防抖，
  // 拖 50 次只向 ConPTY 发 1~2 条 resize（UI 即时 fit 不变，最终尺寸收敛一致；主进程另有同尺寸 no-op）
  term.onResize((size) => {
    const pending = ptyResizeTimers.get(id)
    if (pending) clearTimeout(pending)
    ptyResizeTimers.set(id, setTimeout(() => {
      ptyResizeTimers.delete(id)
      island.ptyResize(id, size.cols, size.rows)
    }, 120))
  })
  // R7 输出响铃：shell 输出 BEL（\a，如 `printf '\a'`）→ 状态栏闪烁 + 岛响铃（组件侧订阅）
  try { term.onBell(() => { for (const fn of bellListeners) fn(id) }) } catch { /* */ }
  // R1 Ctrl+点击打开：URL（仅 http/https，主进程 safeExternalUrl 再拦一道）/ Windows 盘符路径 / UNC /
  // 相对路径（带扩展名，相对 cwd 解析）。目录存在开目录、文件开所在目录、匹配失败静默（terminal-open-path）。
  const openTerminalLink = (raw: string): void => {
    let target = raw.replace(/[.,;:)\]}>+"'']+$/g, '')
    if (!/^https?:\/\//i.test(target)) target = target.replace(/:(\d+)(?::\d+)?$/, '') // 行:列 后缀（URL 端口不受影响）
    if (!target) return
    if (/^https?:\/\//i.test(target)) { void island.openExternal(target); return }
    const cwd = observedCwds.get(id)
    const resolved = /^[A-Za-z]:[\\/]/.test(target) || target.startsWith('\\\\') || !cwd ? target : `${cwd}\\${target.replace(/^[.\\/]+/, '')}`
    void island.terminalOpenPath(resolved)
  }
  term.registerLinkProvider({
    provideLinks: (lineNumber, callback) => {
      const buffer = term.buffer.active
      // 长路径会被窄面板折行：拼出整条逻辑行再匹配，命中段再映射回悬停行可见的片段
      // （只读悬停行片段会漏掉所有跨行路径——R0 的旧行为）。
      let first = lineNumber - 1
      while (first > 0 && buffer.getLine(first)?.isWrapped) first -= 1
      let logical = ''
      const rowStarts: number[] = []
      const rowLens: number[] = []
      for (let row = first; ; row++) {
        const line = buffer.getLine(row)
        if (!line) break
        if (row > first && !line.isWrapped) break // 后续行只有 isWrapped 才属于本逻辑行
        rowStarts.push(logical.length)
        const text = line.translateToString(true)
        logical += text
        rowLens.push(text.length)
        if (logical.length > 4000) break
      }
      const rowStart = rowStarts[lineNumber - 1 - first] ?? 0
      const rowEnd = rowStart + (rowLens[lineNumber - 1 - first] ?? 0)
      const links: Parameters<typeof callback>[0] = []
      const pattern = /(https?:\/\/[^\s"'<>]+|[A-Za-z]:[\\/][^\s"'<>|]+|\\\\[^\s"'<>|]+|(?:\.{1,2}[\\/])[^\s"'<>|]+?\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|py|ps1|cs|cpp|c|h|java|rs|go|toml|yaml|yml))(?:\:(\d+)(?:\:(\d+))?)?/gi
      for (const match of logical.matchAll(pattern)) {
        const text = match[0]
        const matchStart = match.index || 0
        const from = Math.max(matchStart, rowStart)
        const to = Math.min(matchStart + text.length, rowEnd)
        if (to <= from) continue // 命中段不落在悬停行
        links.push({
          range: { start: { x: from - rowStart + 1, y: lineNumber }, end: { x: to - rowStart + 1, y: lineNumber } },
          text,
          activate: (event) => {
            if (!(event.ctrlKey || event.metaKey)) return // 只认 Ctrl/⌘+点击，普通点击不触发
            openTerminalLink(text)
          }
        })
      }
      callback(links.length ? links : undefined)
    }
  })

  // 复制粘贴：Ctrl+V / Ctrl+Shift+V 粘贴；有选区时 Ctrl+C 复制（无选区则透传 SIGINT）；Ctrl+Shift+C 复制；右键粘贴
  // 粘贴读剪贴板走主进程（island.clipReadText），不依赖渲染层 clipboard-read 权限。
  // R7 多行粘贴注入守卫：含换行的文本先经确认弹窗（列出将执行的行数：全部粘贴/仅首行/取消）——
  // 拖拽落盘路径走的是纯路径文本（单行），不经此守卫。
  const paste = (): void => {
    void island.clipReadText().then((t) => {
      if (!t) return
      const lines = t.split(/\r\n|\r|\n/)
      if (lines.length > 1) {
        pasteGuardRequest?.({ text: t, lines: lines.length, firstLine: lines[0] })
        return
      }
      term.paste(t)
    }).catch(() => {})
  }
  const copy = (): boolean => { const s = term.getSelection(); if (s) { void navigator.clipboard.writeText(s).catch(() => {}); return true } return false }
  // 双写真因（CDP 插桩实证，scripts/probe-terminal-paste-debug.mjs）：本应用接管的按键若只 return false 而不
  // preventDefault，Chromium 照样执行「默认动作」派发原生 paste 事件，而 xterm 对原生 paste 有内建处理器
  // （handlePasteEvent→paste）——一次 Ctrl+V 就走「自定义 paste() + 原生事件」两条通道各写一次 PTY（实测
  // ourPaste=1 + nativePaste=1，同一内容上屏两遍）。凡被接管的按键必须 e.preventDefault() 掐灭默认动作、
  // 只留一条写入通道；Ctrl+C 无选区不拦（透传 SIGINT）。
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true
    const ctrl = e.ctrlKey || e.metaKey
    const k = e.key.toLowerCase()
    if (ctrl && e.shiftKey && k === 'c') { e.preventDefault(); copy(); return false }
    if (ctrl && e.shiftKey && k === 'v') { e.preventDefault(); paste(); return false }
    if (ctrl && !e.shiftKey && k === 'c') { if (!copy()) return true; e.preventDefault(); return false } // 有选区→复制并拦截；无选区→透传（中断）
    if (ctrl && !e.shiftKey && k === 'v') { e.preventDefault(); paste(); return false }
    // R2 块导航：Alt+↑/↓ 在块边界间跳转（滚动定位到块首；拦下避免逃逸成 PSReadLine 序列）
    if (terminalBlocks.enabled && e.altKey && !ctrl && !e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault()
      jumpTerminalBlock(id, e.key === 'ArrowUp' ? -1 : 1)
      return false
    }
    // R3 Ctrl+L 不拦：透传 shell（PSReadLine ClearScreen=清视口滚动到提示符），与「清空回滚」
    // （工具条橡皮擦 / Ctrl+Shift+L = term.clear() 清全部缓冲）语义分离，二者入口并存。
    return true
  })
  // R2 块 UI 节拍：视口滚动时通知覆盖层/动作条重算（rAF 合并在组件侧做）
  try { term.onScroll(() => { for (const cb of blockScrollCbs) cb() }) } catch { /* */ }
  // R1 选区即复制：松开鼠标时若存在选区自动写系统剪贴板（状态栏开关，默认开；关→右键恢复旧语义）。
  // 只认左键松开：右键/中键松开若也写剪贴板，用户刚在外部复制的内容会被终端里的旧选区覆盖掉（插桩实测）。
  el.addEventListener('mouseup', (ev) => {
    if (ev.button !== 0 || !terminalSelCopy.enabled) return
    const s = term.getSelection()
    if (s) void navigator.clipboard.writeText(s).catch(() => {})
  })
  // R1 右键粘贴：开关开→直接读剪贴板粘贴到 PTY（选区已在松开时自动复制）；开关关→有选区复制、无选区粘贴
  el.addEventListener('contextmenu', (ev) => {
    ev.preventDefault()
    if (terminalSelCopy.enabled) { paste(); return }
    const s = term.getSelection()
    if (s) { void navigator.clipboard.writeText(s).catch(() => {}) } else paste()
  })
  // R1 Ctrl+滚轮字号缩放（10–20px，步进 1；12 起步向上取 13/向下取 11）：选项即时生效、fit 防抖合并，
  // onResize 会自动通知 PTY；角标提示经 fontHintListeners 推给状态层（绝对定位，不占内容区一像素）。
  el.addEventListener('wheel', (ev) => {
    // R9 滚轮回弹：已在回滚顶/底仍朝界外滚 → 会话容器播一次 iOS 式回弹（纯 transform 关键帧，260ms 自愈；
    // remove+reflow+add 保证连续触发也能重启动画）。配合 CSS overscroll-behavior: contain 防滚动链逃出终端。
    if (!(ev.ctrlKey || ev.metaKey)) {
      try {
        const buf = term.buffer.active
        const atTop = buf.viewportY <= 0 && ev.deltaY < 0
        const atBottom = buf.viewportY + term.rows >= buf.length && ev.deltaY > 0
        if (atTop || atBottom) {
          el.classList.remove('terminal-rebound-top', 'terminal-rebound-bottom')
          void el.offsetWidth
          el.classList.add(atTop ? 'terminal-rebound-top' : 'terminal-rebound-bottom')
        }
      } catch { /* 缓冲区销毁中 */ }
      return
    }
    ev.preventDefault()
    const step = (cur: number, dir: 1 | -1): number => (Number.isInteger(cur) ? cur + dir : dir === 1 ? Math.ceil(cur) : Math.floor(cur))
    terminalFont.size = Math.min(20, Math.max(10, step(terminalFont.size, ev.deltaY < 0 ? 1 : -1)))
    for (const notify of fontHintListeners) notify(terminalFont.size)
    clearTimeout(fontZoomTimer)
    fontZoomTimer = setTimeout(() => {
      try {
        term.options.fontSize = terminalFont.size
        fit.fit()
        dimsObserver?.(term.cols, term.rows)
        fontSizeCommit?.(terminalFont.size) // R5：缩放结果写回持久化设置（含每项目字号偏好）
      } catch { /* */ }
    }, 120)
  }, { passive: false, capture: true })
  s = { term, fit, el }
  sessions.set(id, s)
  // R3 探针/调试句柄：终端实例挂在会话元素上（只读使用；折行开关的 DECAWM 行为靠它验证）
  ;(el as unknown as { __xterm?: Terminal }).__xterm = term
  // R6 探针/调试句柄：空闲挂起档位镜像 + 会话级内部状态（只读引用）挂同一元素，供隔离审计逐帧观测
  ;(el as unknown as { __termIdle?: { min: number } }).__termIdle = idleSuspendState
  ;(el as unknown as { __termState?: { running: Map<string, unknown>; last: Map<string, number>; suspended: Set<string> } }).__termState = { running: runningCommands, last: lastPtyActivity, suspended: suspendedSessions }
  // R3 智能选中扩展：双击引号内 → 选中整段引号内容（不含引号）并随「选区即复制」入剪贴板。
  // 路径与普通词不需要这里处理：xterm 默认 wordSeparator（空格 ()[]{}',"`）不含 / \ : . -，
  // 原生双击已能整段选中长路径；本处理器只在命中引号对时接管。
  el.addEventListener('dblclick', (ev) => {
    const s2 = sessions.get(id)
    if (!s2) return
    const pos = bufferPosFromEvent(s2, ev)
    if (!pos) return
    const buf = s2.term.buffer.active
    const line = buf.getLine(pos.row)?.translateToString(true) || ''
    const span = terminalQuoteSpan(line, pos.col)
    if (!span) return
    try {
      s2.term.select(span.start, pos.row, span.end - span.start)
      const selected = s2.term.getSelection()
      if (selected && terminalSelCopy.enabled) void navigator.clipboard.writeText(selected).catch(() => {})
    } catch { /* */ }
  })
  // R3 Alt+单击跳块：点中块任意输出行 → 定位块首（键盘 Alt+↑/↓ 的鼠标补充）
  el.addEventListener('click', (ev) => {
    if (!ev.altKey || !terminalBlocks.enabled) return
    const s2 = sessions.get(id)
    const pos = s2 ? bufferPosFromEvent(s2, ev) : null
    const blocks = blocksStore.get(id)
    if (!s2 || !pos || !blocks?.length) return
    const buf = s2.term.buffer.active
    for (let i = blocks.length - 1; i >= 0; i--) {
      const b = blocks[i]
      if (b.marker.isDisposed || b.marker.line < 0) continue
      const next = blocks[i + 1]
      const end = next && !next.marker.isDisposed && next.marker.line >= 0 ? next.marker.line : buf.baseY + buf.cursorY + 1
      if (pos.row >= b.marker.line && pos.row < end) {
        navAnchor.set(id, b.marker.line)
        try { s2.term.scrollToLine(b.marker.line) } catch { /* */ }
        return
      }
    }
  })
  // R8-13 目录列表行点击 → 快速预览浮层（只读）：PowerShell Get-ChildItem 表输出的目录行（Mode 以 d 开头）。
  // 普通单击且无选区才触发；非目录行静默（单击仍是 xterm 光标定位，互不干扰）。
  el.addEventListener('click', (ev) => {
    if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.button !== 0) return
    const s2 = sessions.get(id)
    if (!s2 || s2.term.getSelection()) return
    const pos = bufferPosFromEvent(s2, ev)
    if (!pos) return
    const line = s2.term.buffer.active.getLine(pos.row)?.translateToString(true) || ''
    const hit = parseTerminalDirListingLine(line)
    if (!hit) return
    const cwd = observedCwds.get(id)
    const target = /^[A-Za-z]:[\\/]/.test(hit.name) || hit.name.startsWith('\\\\') ? hit.name : cwd ? `${cwd.replace(/[\\/]+$/, '')}\\${hit.name}` : hit.name
    dirPreviewRequest?.({ sessionId: id, path: target })
  })
  return s
}

// R1 搜索引擎：全量扫描缓冲区（光标以上）→ 命中集 → decoration 高亮；当前命中用亮色顶层装饰标记。
const clearSearchDecorations = (): void => {
  for (const deco of searchStore.decos) { try { deco.dispose() } catch { /* */ } }
  searchStore.decos = []
  if (searchStore.active) { try { searchStore.active.dispose() } catch { /* */ } searchStore.active = null }
}

const scanSearchMatches = (s: Session, matcher: TerminalSearchMatcher): SearchMatch[] => {
  const buffer = s.term.buffer.active
  const matches: SearchMatch[] = []
  // 普通缓冲光标以下没有已输出内容；交替缓冲（vim 等）整屏都可能命中，只是光标以下的命中画不了装饰
  const lastRow = buffer.type === 'alternate' ? buffer.length - 1 : Math.min(buffer.length - 1, buffer.baseY + buffer.cursorY)
  for (let row = 0; row <= lastRow; row++) {
    const line = buffer.getLine(row)?.translateToString(true) || ''
    if (!line) continue
    for (const hit of matcher.matchAll(line)) {
      matches.push({ row, col: hit.index, len: hit.length })
      if (matches.length >= SEARCH_SCAN_CAP) return matches
    }
  }
  return matches
}

/** R3 块内搜索定位：命中行 → 所属块，pill 琥珀高亮。只重画命中集合发生变化的块（防逐键全量重注册）。 */
const applySearchBlockHits = (sessionId: string): void => {
  const s = sessions.get(sessionId)
  const blocks = blocksStore.get(sessionId)
  if (!s || !blocks?.length) { searchStore.blockHits = new Set(); return }
  const prev = searchStore.blockHits
  const starts = blocks.map((b) => ({ historyId: b.historyId, line: b.marker.line })).filter((x) => x.line >= 0)
  searchStore.blockHits = new Set(terminalBlockHits(starts, searchStore.matches.map((m) => m.row)))
  const changed = new Set([...prev].filter((id) => !searchStore.blockHits.has(id)))
  for (const id of searchStore.blockHits) changed.add(id)
  for (const b of blocks) if (changed.has(b.historyId)) paintBlock(s, b)
}

/** 关闭/清空搜索时撤销 pill 命中高亮：只重画此前命中的块。 */
const clearSearchBlockHits = (sessionId: string): void => {
  const s = sessions.get(sessionId)
  const blocks = blocksStore.get(sessionId)
  if (!s || !blocks?.length || !searchStore.blockHits.size) return
  for (const b of blocks) if (searchStore.blockHits.has(b.historyId)) paintBlock(s, b)
  searchStore.blockHits = new Set()
}

const registerSearchDeco = (s: Session, m: SearchMatch, active: boolean): IDecoration | undefined => {
  const buffer = s.term.buffer.active
  const offset = m.row - (buffer.baseY + buffer.cursorY)
  if (offset > 0) return undefined
  let marker
  try { marker = s.term.registerMarker(offset) } catch { return undefined }
  if (!marker) return undefined
  try {
    return s.term.registerDecoration({
      marker,
      x: m.col,
      width: Math.max(1, Math.min(m.len, s.term.cols - m.col)),
      backgroundColor: active ? '#e5c07b' : '#51421c',
      ...(active ? { foregroundColor: '#26200c' } : {}),
      layer: active ? 'top' : 'bottom'
    }) || undefined
  } catch { return undefined }
}

const paintSearchDecorations = (s: Session): void => {
  clearSearchDecorations()
  for (const m of searchStore.matches) {
    if (searchStore.decos.length >= SEARCH_MAX_DECOS) break
    const deco = registerSearchDeco(s, m, false)
    if (deco) searchStore.decos.push(deco)
  }
}

const paintActiveSearchDecoration = (s: Session, m: SearchMatch): void => {
  if (searchStore.active) { try { searchStore.active.dispose() } catch { /* */ } searchStore.active = null }
  searchStore.active = registerSearchDeco(s, m, true) || null
}

const resetSearchStore = (): void => {
  clearSearchDecorations()
  searchStore.id = ''
  searchStore.query = ''
  searchStore.bufferLen = -1
  searchStore.matches = []
  searchStore.index = -1
  searchStore.blockHits = new Set()
}

// R6 输出尾窗节流：洪泛时 ConPTY 把输出拆成海量 18 字节小 chunk（基准场景 A 实测 10 万行 ≈ 9.6 万个），
// 逐 chunk 对最长 30k 的尾窗做 3 次 stripTerminalAnsi 正则 + cwd matchAll 是渲染侧最大可省成本。
// 按 ≥32ms/会话 合并处理：cwd/快照/摘要的数据内容不变，只是生效延迟 ≤32ms；exit 码提取仍逐 chunk
// （块收敛时序依赖它，且只是小正则不开销）。
const tailPending = new Map<string, string>()
let tailFlushTimer: ReturnType<typeof setTimeout> | null = null
const TAIL_FLUSH_MS = 32
function flushTerminalTails(): void {
  tailFlushTimer = null
  for (const [id, chunk] of tailPending) {
    tailPending.delete(id)
    // R7 泄漏审计修复：closeTab 后 PTY 的退出提示（onExit 写入流）才到达——会话已不在 sessions
    // （suspend 仍保留），此时不得为已关会话复活 outputTails 尾窗（20 轮创建/关闭实测 5→25 泄漏源）
    if (!sessions.has(id)) continue
    const tail = terminalOutputTail(outputTails.get(id) || '', chunk, workspaceCache.settings.maxSnapshotChars)
    outputTails.set(id, tail)
    const cwd = extractPowerShellCwd(tail)
    if (cwd && observedCwds.get(id) !== cwd) {
      observedCwds.set(id, cwd)
      cwdObserver?.(id, cwd)
    }
    if (workspaceCache.settings.captureOutput) {
      workspaceCache = { ...workspaceCache, sessions: workspaceCache.sessions.map((session) => session.id === id ? { ...session, outputSnapshot: tail, outputSavedAt: Date.now() } : session) }
      scheduleWorkspaceSave()
    }
  }
}

function subscribeOnce(): void {
  if (subscribed) return
  subscribed = true
  ensureIdleSuspendTimer() // R6 空闲挂起：定时器随 PTY 数据订阅启动（模块级常驻，切分区不停）
  island.onPtyData((id, data) => {
    // R6：任何 PTY 输出都算活动（挂起计时基线）。R7 泄漏修复：已关会话的退出提示迟到时不复活
    // lastPtyActivity（20 轮创建/关闭实测 1→21 的泄漏源；suspend 的会话仍在 sessions，照常追踪）
    if (sessions.has(id)) touchPtyActivity(id)
    // R7 断连韧性：断开会话收到任何数据（自动重启成功）→ 摘除断连标记
    if (lostSessions.delete(id)) notifyLostChange()
    // R4 冻结输出：冻结会话的数据只进暂存（渲染暂停），解冻一次性 write；PTY 收发/历史/块跟踪照常
    if (freezeSet.has(id)) {
      const prev = frozenWrites.get(id) || ''
      const next = prev + data
      // 冻结期间也必须限长：长输出/后台循环会把渲染进程内存打爆
      frozenWrites.set(id, next.length > 200_000 ? `…（冻结期间输出过长，已丢弃前段）\r\n${next.slice(-200_000)}` : next)
    }
    else sessions.get(id)?.term.write(data)
    // R6 尾窗节流：合并 ≥32ms 再算（flushTerminalTails），exit 码仍逐 chunk
    tailPending.set(id, (tailPending.get(id) || '') + data)
    if (!tailFlushTimer) tailFlushTimer = setTimeout(flushTerminalTails, TAIL_FLUSH_MS)
    // 退出码序列可能跨 chunk：用 carry 拼接后再解析，已完成的序列不留在 carry 里避免重复消费
    const exitBuf = (exitCarry.get(id) || '') + data
    const exitCode = extractTerminalExitCode(exitBuf)
    if (exitCode !== null) resultObserver?.(id, exitCode)
    const exitStart = exitBuf.lastIndexOf('\x1b]633;D;')
    if (exitStart >= 0) {
      const tail = exitBuf.slice(exitStart)
      if (!tail.includes('\x07') && !tail.includes('\x1b\\')) exitCarry.set(id, tail.slice(0, 120))
      else exitCarry.delete(id)
    } else exitCarry.delete(id)
  })
  island.onPtyLost((id) => { if (!lostSessions.has(id)) { lostSessions.add(id); notifyLostChange() } })
}

// 状态 → 语义色/文案
const STATUS: Record<string, { label: string; color: string }> = {
  running: { label: '运行中', color: sem.run }, needs_approval: { label: '待审批', color: sem.warn },
  waiting: { label: '等待回复', color: sem.warn }, done: { label: '已结束', color: sem.calm }
}
const fmtElapsed = (start: number, now: number): string => {
  const s = Math.max(0, Math.floor((now - start) / 1000))
  if (s < 60) return `${s} 秒`
  if (s < 3600) return `${Math.floor(s / 60)} 分`
  return `${Math.floor(s / 3600)} 时 ${Math.floor((s % 3600) / 60)} 分`
}
const fmtTok = (n?: number): string => (n === undefined ? '—' : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))
// R3 块开始时间（HH:MM:SS，24 小时制）：hover 动作条时间片 + pill title
const fmtClock = (ts: number): string => new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
const MONO = "'Cascadia Code', Consolas, ui-monospace, monospace"

/** 后端徽标：Claude（品牌渐变菱形 SVG）/ Codex（六边形 SVG），与 AgentsTab 同款 */
const BackendGlyph = ({ isCodex }: { isCodex: boolean }): React.JSX.Element => (
  <div
    style={{
      width: 22, height: 22, flex: 'none', borderRadius: 7, display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: isCodex
        ? 'linear-gradient(135deg, oklch(0.45 0.03 250), oklch(0.3 0.03 250))'
        : gradient.brand(),
      color: isCodex ? 'oklch(0.9 0.02 250)' : gradient.onPrimary(),
      boxShadow: isCodex ? 'inset 0 1px 0 rgba(255,255,255,.08)' : `0 2px 8px ${accent(0.7, 0.35)}, inset 0 1px 0 rgba(255,255,255,.3)`
    }}
  >
    <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor">
      {isCodex
        ? <path d="M12 2.5 21 7.5v9l-9 5-9-5v-9l9-5z" />
        : <path d="M12 2 22 12 12 22 2 12z" />}
    </svg>
  </div>
)

// Coding Agent 会话卡：模型 / 状态 / 运行时长 / token 用量 / 上下文 / 活动轨迹 / 变更小结
function AgentCard({ a, now }: { a: AgentVM; now: number }): React.JSX.Element {
  const st = STATUS[a.status] || STATUS.running
  const isCodex = a.backend === 'codex'
  const ctxPct = a.contextTokens ? Math.min(100, (a.contextTokens / 200000) * 100) : 0
  return (
    <motion.div
      variants={fadeScaleIn}
      initial={false}
      animate="animate"
      className="ai-card"
      style={{ ...surface.card(), padding: `${SP.md}px ${SP.md + 1}px`, display: 'flex', flexDirection: 'column', gap: SP.sm }}
    >
      {/* 头 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <BackendGlyph isCodex={isCodex} />
        <span style={{ ...text.subtitle(), fontSize: FS.body }}>{a.tool}</span>
        {a.model && <span style={{ padding: '2px 7px', borderRadius: R.pill, background: semBg(sem.focus, 0.14), color: sem.focus, fontSize: 9.5, fontWeight: 700, fontFamily: MONO }}>{a.model}</span>}
        <span style={{ flex: 1 }} />
        <span style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '3px 9px', borderRadius: R.pill, background: semBg(st.color, 0.16), border: `0.5px solid ${semBg(st.color, 0.35)}` }}>
          <span style={{ width: 5, height: 5, borderRadius: 999, background: st.color, boxShadow: `0 0 6px ${st.color}`, animation: a.status === 'done' ? undefined : 'ai-dotpulse 1.6s ease-in-out infinite' }} />
          <span style={{ color: st.color, fontSize: 10, fontWeight: 700 }}>{st.label}</span>
        </span>
      </div>
      {/* 指标 */}
      <div style={{ display: 'flex', gap: 6 }}>
        {[
          { icon: Folder, l: '项目', v: a.proj },
          { icon: Clock, l: '运行', v: a.startedAt ? fmtElapsed(a.startedAt, now) : '—' },
          { icon: Ticket, l: 'Token', v: fmtTok(a.tokens) },
          { icon: Brain, l: '上下文', v: fmtTok(a.contextTokens) }
        ].map((m, i) => (
          <div key={i} style={{ flex: 1, minWidth: 0, padding: '6px 8px', borderRadius: R.sm, background: fill(1), display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 3, ...text.faint(), fontSize: 9 }}><m.icon size={9} strokeWidth={2} style={{ flex: 'none' }} />{m.l}</span>
            <span style={{ ...text.num(FS.small), fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.v}</span>
          </div>
        ))}
      </div>
      {/* 上下文占用条 */}
      {a.contextTokens ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <div style={{ flex: 1, height: 5, borderRadius: R.pill, background: fill(2), overflow: 'hidden' }}>
            <div style={{ width: `${ctxPct}%`, height: '100%', borderRadius: R.pill, background: ctxPct > 80 ? sem.warn : gradient.primary(), transition: transition('width', '.3s') }} />
          </div>
          <span style={{ ...text.faint(), fontSize: 9, fontVariantNumeric: 'tabular-nums' }}>{Math.round(ctxPct)}%</span>
        </div>
      ) : null}
      {/* 当前动作 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 5, color: ink(2), fontSize: FS.small, overflow: 'hidden' }}>
        <ChevronRight size={11} strokeWidth={2} style={{ color: accentText(), flex: 'none' }} />
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.detail || '待命中…'}</span>
      </div>
      {/* 活动轨迹 */}
      {a.history && a.history.length > 1 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, borderLeft: `2px solid ${accent(0.7, 0.25)}`, paddingLeft: 8 }}>
          {a.history.slice(-3).reverse().map((h, i) => (
            <div key={i} style={{ display: 'flex', gap: 6, fontSize: 9 }}>
              <span style={{ flex: 'none', ...text.mono(8.5), fontVariantNumeric: 'tabular-nums' }}>{new Date(h.ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}</span>
              <span style={{ color: i === 0 ? ink(1) : ink(3), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{h.text}</span>
            </div>
          ))}
        </div>
      )}
      {/* git 小结 */}
      {a.summary && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 10 }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 4, ...text.mono(10) }}><Package size={10} strokeWidth={2} style={{ flex: 'none' }} />{a.summary.files} 文件</span>
          <span style={{ color: sem.calm, fontFamily: MONO }}>+{a.summary.added}</span>
          <span style={{ color: sem.danger, fontFamily: MONO }}>−{a.summary.removed}</span>
          {a.summary.commit && <span style={{ ...text.mono(9.5), opacity: 0.7, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.summary.commit}</span>}
        </div>
      )}
    </motion.div>
  )
}

/** R9 快捷键速查浮层（纯渲染）：数据全部来自 logic/terminal.ts 的 TERMINAL_KEYMAP（按功能分组）。
 *  打开入口：`?`（焦点不在终端/输入框时）或标题栏键盘按钮；Esc / 点暗底 / 关闭按钮退出。 */
function TerminalKeymapOverlay({ onClose }: { onClose: () => void }): React.JSX.Element {
  const groups = useMemo(() => {
    const order: TerminalKeymapEntry['group'][] = ['视图与缩放', '搜索', '块导航', '剪贴板', '面板与库直发']
    return order.map((group) => ({ group, entries: TERMINAL_KEYMAP.filter((entry) => entry.group === group) })).filter((section) => section.entries.length > 0)
  }, [])
  return (
    <div
      data-terminal-keymap
      role="dialog"
      aria-label="终端快捷键速查"
      onClick={onClose}
      style={{ position: 'absolute', inset: 0, zIndex: 44, display: 'grid', placeItems: 'center', background: 'rgba(4,6,9,.55)', pointerEvents: 'auto' }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ ...surface.overlay(), width: 'min(560px, 94%)', maxHeight: '84%', display: 'flex', flexDirection: 'column', padding: SP.md, gap: SP.sm }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
          <Keyboard size={14} color={accentText()} style={{ flex: 'none' }} />
          <span style={text.subtitle()}>快捷键速查</span>
          <span style={text.faint()}>键位表数据与实际处理逻辑同源（logic/terminal.ts）</span>
          <span style={{ flex: 1 }} />
          <Button sm icon={X} onClick={onClose}>关闭（Esc）</Button>
        </div>
        <div className="ai-scroll" style={{ display: 'flex', flexDirection: 'column', gap: SP.sm, overflowY: 'auto', minHeight: 0, paddingRight: 2 }}>
          {groups.map(({ group, entries }) => (
            <div key={group} data-keymap-group={group} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <div style={{ ...text.overline(), padding: '1px 2px' }}>{group}</div>
              {entries.map((entry) => (
                <div key={`${entry.keys}-${entry.action}`} style={{ display: 'flex', alignItems: 'baseline', gap: 8, padding: '4px 6px', borderRadius: R.sm, background: fill(1) }}>
                  <span style={{ ...text.mono(10), color: accentText(), fontWeight: 700, flex: 'none', minWidth: 118, whiteSpace: 'nowrap' }}>{entry.keys}</span>
                  <span style={{ ...text.dim(), color: ink(1), fontSize: FS.tiny, lineHeight: 1.5 }}>{entry.action}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

export function TerminalTab({ tall, full, agents, llm, onKeyboardActivity, onAskPrefill, onNoteAdd, onLogActivity, prompts, shortcuts, onSavePrompt, onTodoAdd, onChainReq, onShotImage, soundOn, repoPaths, onGitPulse, onLocateInRepos, createSessionRequest }: {
  tall: boolean
  full?: boolean
  agents: AgentVM[]
  llm: LlmRequestConfig
  /** R7 输出响铃（BEL）是否发声（App 的全局提示音开关；闪烁角标不受此控） */
  soundOn?: boolean
  onKeyboardActivity?: () => void
  /** 转问答：块文本带「来自终端 <cwd> <时间>」前缀进问答输入框（App 侧切分区+回填 composer） */
  onAskPrefill?: (text: string) => void
  /** 存便签：块文本 → 灵感便签新条目 */
  onNoteAdd?: (input: { title: string; md: string }) => void
  /** 复盘留档：块摘要写入复盘活动流水（detail 为整段命令清单时直接落 detail） */
  onLogActivity?: (input: { command: string; exitCode?: number; durationMs?: number; cwd?: string; detail?: string }) => void
  /** 提示词资产层（App 的 promptLib 实时态）：快捷面板只消费 kind='command' 的条目 */
  prompts?: PromptLibrary | null
  /** 快捷分区工作流（终端侧「从快捷发送」列表） */
  shortcuts?: ShortcutDef[]
  /** 存为提示词：块命令 + 标签 → 提示词资产层（kind='command'，PromptsTab 可见可编辑） */
  onSavePrompt?: (input: { title: string; body: string; tags?: string[] }) => void
  /** 转待办：TODO 行文本 → 待办分区 */
  onTodoAdd?: (text: string) => void
  /** 转 AI 编排：失败块现场作为需求 → 循环分区 AI 编排面板 */
  onChainReq?: (text: string) => void
  /** 截取输出：可视区/选区文本渲染成图 → 截图工坊 */
  onShotImage?: (dataUrl: string) => void
  /** R8-15 已收录仓库路径（→ 工作区分组单向同步：缺失才补，单向） */
  repoPaths?: string[]
  /** R8-1 命令完成 → 该 cwd 的仓库分区 git 重查（App 节流后下发） */
  onGitPulse?: (cwd: string) => void
  /** R8-2 在仓库分区定位当前 cwd（App 切分区 + 滚动高亮该卡片） */
  onLocateInRepos?: (cwd: string) => void
  /** Stage2 迷你条终端面板「新会话」钮：编号变化即开新会话（App 递增编号下发） */
  createSessionRequest?: number
}): React.JSX.Element {
  const [tabs, setTabs] = useState<TermTab[]>(persisted.tabs)
  const [active, setActive] = useState(persisted.active)
  useEffect(() => { if (active) lastTerminalActiveId = active }, [active])
  const [workspaceReady, setWorkspaceReady] = useState(workspaceHandled)
  const [recovery, setRecovery] = useState<TerminalWorkspaceState | null>(null)
  const [selectedRecoverySessions, setSelectedRecoverySessions] = useState<string[]>([])
  const [selectedStartupTasks, setSelectedStartupTasks] = useState<string[]>([])
  const [renaming, setRenaming] = useState<string | null>(null)
  const [ptyOk, setPtyOk] = useState(true)
  const [now, setNow] = useState(Date.now())
  const [workspacePanel, setWorkspacePanel] = useState<'tools' | 'agents' | null>(null)
  const [dims, setDims] = useState({ cols: 0, rows: 0 })
  const [commandGroup, setCommandGroup] = useState<TerminalCommandGroup>('项目')
  const [commandDraft, setCommandDraft] = useState('')
  const [cwdDraft, setCwdDraft] = useState('')
  const [toolView, setToolView] = useState<'commands' | 'prompts' | 'shortcuts' | 'history' | 'favorites' | 'workspaces' | 'tasks' | 'output' | 'ai' | 'settings'>('commands')
  const [history, setHistory] = useState<TerminalHistoryEntry[]>(historyStore)
  const [favorites, setFavorites] = useState<string[]>(workspaceCache.favorites)
  const [startupTasks, setStartupTasks] = useState<TerminalStartupTask[]>(workspaceCache.startupTasks)
  const [workspaceGroups, setWorkspaceGroups] = useState<TerminalWorkspaceGroup[]>(workspaceCache.groups)
  const [envProfiles, setEnvProfiles] = useState<TerminalEnvironmentProfile[]>(workspaceCache.envProfiles)
  const [workspaceSettings, setWorkspaceSettings] = useState<TerminalWorkspaceSettings>(workspaceCache.settings)
  const [projectPrefs, setProjectPrefs] = useState<TerminalProjectPrefEntry[]>(workspaceCache.projectPrefs)
  // R5 外观与设置：Shell 可用性探测 / 默认目录草稿与校验 / 设置导入提示 / 对比度实测 / IME 组合浮层
  const [shellsAvail, setShellsAvail] = useState({ powershell: true, pwsh: true, cmd: true, wsl: false })
  const [defaultCwdDraft, setDefaultCwdDraft] = useState(workspaceSettings.defaultCwd || '')
  const [defaultCwdCheck, setDefaultCwdCheck] = useState<'' | 'ok' | 'missing' | 'checking'>('')
  const [settingsNotice, setSettingsNotice] = useState('')
  const [contrastInfo, setContrastInfo] = useState<{ contrast: number; adjusted: boolean } | null>(null)
  const [imeUi, setImeUi] = useState<{ on: boolean; text: string; x: number; y: number }>({ on: false, text: '', x: 0, y: 0 })
  const [appearanceTick, setAppearanceTick] = useState(0)
  const [historyQuery, setHistoryQuery] = useState('')
  const [historyManage, setHistoryManage] = useState(false)
  const [historySelected, setHistorySelected] = useState<number[]>([])
  const [historyConfirm, setHistoryConfirm] = useState<{ ids: number[]; label: string } | null>(null)
  const [inspection, setInspection] = useState<TerminalProjectInspection | null>(null)
  const [inspectionBusy, setInspectionBusy] = useState(false)
  const [aiBusy, setAiBusy] = useState(false)
  const [aiResult, setAiResult] = useState('')
  const [aiMode, setAiMode] = useState<'diagnose' | 'handoff' | 'next'>('diagnose')
  const [shellProfile, setShellProfile] = useState<TerminalShellProfile>('powershell')
  const [selectedEnvProfile, setSelectedEnvProfile] = useState('')
  const [envName, setEnvName] = useState('')
  const [envKey, setEnvKey] = useState('')
  const [envValue, setEnvValue] = useState('')
  // R7 ENV 值边界：NUL/超长拒绝，换行/接近截断上限提示（与键名校验同一行内提示样式）
  const envValueCheck = validateTerminalEnvValue(envValue)
  const [pendingCommand, setPendingCommand] = useState<{ command: string; reason: string; sessionId: string; context?: string[] } | null>(null)
  // R7 多行粘贴守卫 / 直接键入危险命令警示 / 断连韧性 / 输出响铃
  const [pendingPaste, setPendingPaste] = useState<{ sessionId: string; text: string; lines: number; firstLine: string } | null>(null)
  const [wsImport, setWsImport] = useState<TerminalWorkspaceState | null>(null)
  const [typedDanger, setTypedDanger] = useState<{ sessionId: string; command: string; pattern: string } | null>(null)
  const [lostActive, setLostActive] = useState(lostSessions.has(active))
  const [bellOn, setBellOn] = useState(false)
  const bellTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [dangerDraft, setDangerDraft] = useState('')
  // R8：别名/高亮词草稿、关闭 TODO 提示、错误→成功配对横幅、目录预览浮层、试跑只读视图
  const [aliasDraft, setAliasDraft] = useState({ alias: '', command: '' })
  const [highlightDraft, setHighlightDraft] = useState<{ word: string; color: TerminalHighlightColorKey }>({ word: '', color: 'accent' })
  const [closeTodo, setCloseTodo] = useState<{ name: string; todos: string[] } | null>(null)
  const [solvedActive, setSolvedActive] = useState<TerminalSolvedPair | null>(null)
  const [dirPreview, setDirPreview] = useState<{ path: string; loading: boolean; entries: Array<{ name: string; dir: boolean }> | null; error?: string } | null>(null)
  const [runView, setRunView] = useState<TerminalRunViewData | null>(runViewStore.data)
  const [dragActive, setDragActive] = useState(false)
  const [gitInfo, setGitInfo] = useState<{ ok: boolean; branch?: string; dirty?: number; ahead?: number; behind?: number } | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchStatus, setSearchStatus] = useState('')
  const [searchRegex, setSearchRegex] = useState(false) // R3 正则搜索（坏正则降级原文）
  const [fontHint, setFontHint] = useState<{ px: number; on: boolean }>({ px: Math.round(terminalFont.size), on: false })
  const [selCopyOn, setSelCopyOn] = useState(terminalSelCopy.enabled)
  // R2 块 UI：开关（模块态镜像）+ 视口内折叠覆盖层 + hover 块动作条定位（全部绝对定位悬浮）
  const [blocksOn, setBlocksOn] = useState(terminalBlocks.enabled)
  const [blockUi, setBlockUi] = useState<{ hover: { historyId: number; top: number } | null; overlays: { historyId: number; top: number; height: number; summary: string }[]; count: { total: number; visible: number } }>({ hover: null, overlays: [], count: { total: 0, visible: 0 } })
  const [wrapOn, setWrapOn] = useState(true) // R3 折行开关（激活会话的 DECAWM 状态）
  // R4：广播 / 冻结 / 拖拽提示 / 选区问 AI / 快捷命令面板 / 提示词库直发填槽 / 会话选中的提示词
  const [broadcast, setBroadcast] = useState(broadcastOn.enabled)
  const [frozen, setFrozen] = useState(false)
  const [dropHint, setDropHint] = useState('')
  const [selHas, setSelHas] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [paletteQuery, setPaletteQuery] = useState('')
  const [promptFilter, setPromptFilter] = useState('')
  const [promptFill, setPromptFill] = useState<{ id: string; values: Record<string, string> } | null>(null)
  // R9 打磨与可达：快捷键速查浮层 / 搜索历史（会话内记忆）/ 块动作键盘焦点 / 首次使用引导
  const [keymapOpen, setKeymapOpen] = useState(false)
  const [searchHistory, setSearchHistory] = useState<string[]>([])
  const [searchHistOpen, setSearchHistOpen] = useState(false)
  const [kbBlock, setKbBlock] = useState<{ historyId: number; top: number } | null>(null)
  const [onboardDone, setOnboardDone] = useState(false)
  const hostRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLDivElement>(null)
  const prefCwdRef = useRef<string | undefined>(undefined) // R5：每项目偏好/字号写回的 cwd 取当前会话
  const mouseYRef = useRef<number | null>(null)
  const blockRafRef = useRef(0)
  const blockUiRef = useRef(blockUi)
  blockUiRef.current = blockUi
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  useEffect(() => { persisted.tabs = tabs; persisted.active = active }, [tabs, active])
  const liveAgents = agents.filter((a) => a.status !== 'done')
  const activeTab = tabs.find((t) => t.id === active) || tabs[0]
  const linkedAgents = activeTab?.cwd ? liveAgents.filter((agent) => activeTab.cwd!.toLowerCase().includes(agent.proj.toLowerCase()) || agent.proj.toLowerCase().includes((activeTab.cwd!.split(/[\\/]/).filter(Boolean).at(-1) || '').toLowerCase())) : []
  const groupCommands = useMemo(() => TERMINAL_COMMANDS.filter((x) => x.group === commandGroup), [commandGroup])
  const filteredHistory = useMemo(() => {
    const query = historyQuery.trim().toLowerCase()
    return query ? history.filter((entry) => `${entry.command} ${entry.cwd || ''} ${entry.sessionName}`.toLowerCase().includes(query)) : history
  }, [history, historyQuery])
  const historyGroups = useMemo(() => groupTerminalHistory(filteredHistory), [filteredHistory])
  const outputSummary = useMemo(() => summarizeTerminalOutput(outputTails.get(active) || activeTab?.outputSnapshot || ''), [active, activeTab?.outputSnapshot, history.length])
  // R4 提示词库直发：只取命令类条目（终端「存为提示词」的产出 + 预置导入），按更新时间新→旧
  const commandPrompts = useMemo(() => (prompts?.prompts || []).filter((p) => p.kind === 'command' && !p.trashed).sort((a, b) => b.updatedAt - a.updatedAt), [prompts])
  const filteredCommandPrompts = useMemo(() => {
    const q = promptFilter.trim().toLowerCase()
    return q ? commandPrompts.filter((p) => `${p.title} ${p.body} ${p.tags.join(' ')}`.toLowerCase().includes(q)) : commandPrompts
  }, [commandPrompts, promptFilter])
  // R4 快捷命令面板：最近发送（岛侧记录，上限 100）+ 收藏命令，共用关键词过滤
  const paletteEntries = useMemo(() => filterTerminalSends(sendLog, paletteQuery), [paletteQuery, paletteOpen])
  // R8-8 本地统计命令建议：cwd 命中权重高 + 草稿前缀过滤，纯本地历史频次（无 LLM）
  const commandSuggestions = useMemo(() => suggestTerminalCommands(history, activeTab?.cwd, commandDraft, 3), [history, activeTab?.cwd, commandDraft])
  // R5 外观设置与 ENV 键名校验（渲染期纯函数求值）
  const appearance = workspaceSettings.appearance
  const envCheck = validateTerminalEnvKey(envKey)

  useEffect(() => {
    if (!activeTab?.cwd) { setGitInfo(null); return }
    let canceled = false
    const timer = setTimeout(() => { void island.gitStatus(activeTab.cwd!).then((result) => { if (!canceled) setGitInfo(result) }) }, 250)
    return () => { canceled = true; clearTimeout(timer) }
  }, [activeTab?.cwd, activeTab?.lastCommand])

  useEffect(() => {
    if (!activeTab) return
    setShellProfile(activeTab.profile)
    setSelectedEnvProfile(activeTab.envProfileId || '')
  }, [activeTab?.id])

  useEffect(() => {
    setCwdDraft(activeTab?.cwd || '')
  }, [activeTab?.id, activeTab?.cwd])

  const activateSavedSessions = useCallback((saved: TermTab[], activeId?: string): void => {
    // R5：空白起步的新会话使用持久化的默认 Profile 与默认启动目录
    const next = saved.length ? saved.map((session) => ({ ...session, lastActiveAt: Date.now() })) : [newTerminalTab(1, workspaceCache.settings.defaultCwd || undefined, workspaceCache.settings.defaultProfile)]
    for (const session of next) {
      if (session.outputSnapshot) restoredSnapshots.set(session.id, { text: session.outputSnapshot, at: session.outputSavedAt })
      outputTails.set(session.id, session.outputSnapshot || '')
      if (session.cwd) observedCwds.set(session.id, session.cwd)
    }
    setTabs(next)
    setActive(next.some((session) => session.id === activeId) ? activeId! : next[0].id)
    setShellProfile(next.find((session) => session.id === activeId)?.profile || next[0].profile)
    workspaceHandled = true
    setWorkspaceReady(true)
  }, [])

  useEffect(() => {
    subscribeWorkspaceUnloadOnce()
    if (workspaceHandled) {
      if (!tabs.length) activateSavedSessions(workspaceCache.sessions, workspaceCache.activeSessionId)
      return
    }
    let canceled = false
    void loadWorkspaceOnce().then((state) => {
      if (canceled) return
      historyStore.splice(0, historyStore.length, ...state.history)
      setHistory([...historyStore])
      setFavorites(state.favorites)
      setStartupTasks(state.startupTasks)
      setWorkspaceGroups(state.groups)
      setEnvProfiles(state.envProfiles)
      setWorkspaceSettings(state.settings)
      setProjectPrefs(state.projectPrefs || [])
      setShellProfile(state.settings.defaultProfile)
      setDefaultCwdDraft(state.settings.defaultCwd || '')
      if (state.sessions.length && state.settings.restoreMode === 'prompt') {
        setRecovery(state)
        setSelectedRecoverySessions(state.sessions.map((session) => session.id))
        setSelectedStartupTasks([])
      } else if (state.sessions.length && state.settings.restoreMode === 'auto') {
        activateSavedSessions(state.sessions, state.activeSessionId)
      } else {
        activateSavedSessions([], undefined)
      }
    })
    return () => { canceled = true }
  }, [activateSavedSessions, tabs.length])

  useEffect(() => {
    if (!workspaceReady) return
    const mergedSessions = tabs.map((tab) => {
      const cached = workspaceCache.sessions.find((session) => session.id === tab.id)
      return cached?.outputSnapshot && !tab.outputSnapshot ? { ...tab, outputSnapshot: cached.outputSnapshot, outputSavedAt: cached.outputSavedAt } : tab
    })
    workspaceCache = { version: 2, sessions: mergedSessions, activeSessionId: active, history, favorites, startupTasks, groups: workspaceGroups, envProfiles, settings: workspaceSettings, projectPrefs, updatedAt: Date.now() }
    scheduleWorkspaceSave()
  }, [tabs, active, history, favorites, startupTasks, workspaceGroups, envProfiles, workspaceSettings, projectPrefs, workspaceReady])

  const recordCommand = useCallback((sessionId: string, command: string): void => {
    const clean = command.trim()
    if (!clean) return
    // R4 岛侧发送历史（快捷命令面板数据源，去重置顶，上限 100）：纯函数返回新数组，写回模块 store
    sendLog.splice(0, sendLog.length, ...addTerminalSend(sendLog, clean))
    const current = tabsRef.current.find((tab) => tab.id === sessionId)
    const sessionName = current?.name || sessionId
    const cwd = current?.cwd
    setTabs((list) => list.map((tab) => {
      if (tab.id !== sessionId) return tab
      return { ...tab, commandCount: (tab.commandCount || 0) + 1, lastCommand: clean, lastActiveAt: Date.now() }
    }))
    const entry: TerminalHistoryEntry = { id: Date.now() * 1000 + (historySeq++ % 1000), sessionId, sessionName, command: clean, cwd, ts: Date.now() }
    const q = runningCommands.get(sessionId) || []
    q.push({ historyId: entry.id, startedAt: entry.ts })
    runningCommands.set(sessionId, q)
    historyStore.unshift(entry)
    if (historyStore.length > 500) historyStore.length = 500
    setHistory([...historyStore])
    beginTerminalBlock(sessionId, entry.id, clean, cwd) // R2：命令提交即开块（marker 钉在提示行）
  }, [])

  /** 删除历史项：同步模块级 historyStore 与状态，工作区保存 effect 会把结果落盘。 */
  const removeHistory = useCallback((ids: number[]): void => {
    const next = dropTerminalHistory(historyStore, ids)
    if (next === historyStore) { setHistoryConfirm(null); return }
    historyStore.splice(0, historyStore.length, ...next)
    setHistory([...historyStore])
    setHistorySelected((current) => current.filter((id) => !ids.includes(id)))
    setHistoryConfirm(null)
  }, [])

  const toggleHistoryGroup = useCallback((ids: number[]): void => {
    setHistorySelected((current) => ids.every((id) => current.includes(id))
      ? current.filter((id) => !ids.includes(id))
      : [...new Set([...current, ...ids])])
  }, [])

  const exitHistoryManage = useCallback((): void => {
    setHistoryManage(false)
    setHistorySelected([])
    setHistoryConfirm(null)
  }, [])

  useEffect(() => {
    commandObserver = recordCommand
    // R7 直接键入的危险命令：输入已进 PTY 无法撤回 → 明示警示 + 一键中断（而非假装拦截）
    typedDangerObserver = (id, command, pattern) => {
      setTypedDanger({ sessionId: id, command, pattern })
      if (soundOn) island.playSound('rising')
    }
    cwdObserver = (id, cwd) => {
      setTabs((list) => updateTerminalCwd(list, id, cwd).map((tab) => tab.id === id ? { ...tab, projectId: terminalProjectId(cwd), lastActiveAt: Date.now() } : tab))
      setWorkspaceGroups((groups) => {
        const projectId = terminalProjectId(cwd)!
        const current = groups.find((group) => terminalProjectId(group.cwd) === projectId)
        if (current) return groups.map((group) => group.id === current.id ? { ...group, lastOpenedAt: Date.now() } : group)
        return [{ id: `group-${Date.now()}`, name: cwd.split(/[\\/]/).filter(Boolean).at(-1) || cwd, cwd, lastOpenedAt: Date.now() }, ...groups].slice(0, 80)
      })
    }
    resultObserver = (id, exitCode) => {
      // 一次注入多条命令时退出码按 FIFO 到达：队首匹配对应历史与命令块
      const queue = runningCommands.get(id)
      const running = queue?.[0]
      if (!running) return
      queue!.shift()
      if (queue!.length) runningCommands.set(id, queue!)
      else runningCommands.delete(id)
      const durationMs = Math.max(0, Date.now() - running.startedAt)
      let doneCommand = ''
      for (let index = 0; index < historyStore.length; index++) {
        if (historyStore[index].id === running.historyId) {
          doneCommand = historyStore[index].command
          historyStore[index] = { ...historyStore[index], exitCode, durationMs }
        }
      }
      setHistory([...historyStore])
      setTabs((list) => list.map((tab) => tab.id === id ? { ...tab, lastExitCode: exitCode, lastDurationMs: durationMs, lastActiveAt: Date.now() } : tab))
      endTerminalBlock(id, exitCode, durationMs, running.historyId) // R2：按 historyId 收敛对应块
      // Stage2 迷你条 HUD：命令完成轻事件（监听器在 App 侧常驻；分区未挂载时为 null 自然降级）
      if (termDoneObserver) {
        termDoneObserver({ id, command: doneCommand || '命令', exitCode, durationMs, tail: (outputTails.get(id) || '').slice(-600), cwd: observedCwds.get(id) })
      }
      // R8-1 git 脉冲：命令完成 → 该 cwd 的仓库分区 git 重查（App 侧节流；无 cwd 时跳过）
      const pulseCwd = observedCwds.get(id) || tabsRef.current.find((tab) => tab.id === id)?.cwd
      if (pulseCwd) gitPulseObserver?.(pulseCwd)
      // R8-7 错误→成功配对：AI 诊断过的失败命令后续 exit 0 → 「存入第二大脑」候选
      if (doneCommand && diagPendingPairs.length) {
        const problemText = (outputTails.get(id) || '').split('\n').filter((line) => line.trim()).slice(-6).join('\n')
        const pairResult = pairTerminalSolved(diagPendingPairs, id, doneCommand, exitCode, problemText)
        diagPendingPairs = pairResult.pairs
        if (pairResult.solved) { solvedQueue.set(id, pairResult.solved); notifySolvedChange() }
      }
    }
    gitPulseObserver = onGitPulse ?? null
    return () => {
      if (commandObserver === recordCommand) commandObserver = null
      typedDangerObserver = null
      cwdObserver = null
      resultObserver = null
      gitPulseObserver = null
    }
  }, [recordCommand, soundOn, onGitPulse])

  const executeCommand = useCallback((command: string, sessionId = active): void => {
    const clean = command.trim()
    if (!clean) return
    // 确认框可能跨越了标签切换：必须执行到当初发起请求的会话，不能跟着当前 active 跑
    if (!tabsRef.current.some((tab) => tab.id === sessionId)) return
    recordCommand(sessionId, clean)
    inputBuffers.set(sessionId, '')
    island.ptyInput(sessionId, clean + '\r')
    getSession(sessionId).term.focus()
    setWorkspacePanel(null)
  }, [active, recordCommand])

  // R7 危险命令确认闸：内置识别 + 用户自定义拦截表（glob 通配）同权重——命中一律进确认弹窗，
  // 不直接执行。面板运行/启动任务/跨分区注入共用这一个闸。
  // R8-4 审批卡带最近输出上下文：命中时附当前会话输出尾 3 行，裁决时不必切屏回看现场。
  const gateDangerCommand = useCallback((command: string, sessionId = active): boolean => {
    const context = (outputTails.get(sessionId) || '').split('\n').map((line) => line.trim()).filter(Boolean).slice(-3)
    const custom = matchTerminalDangerPattern(command, dangerPatternsMirror.patterns)
    if (custom) { setPendingCommand({ command, reason: `命中自定义危险命令模式：${custom}`, sessionId, context }); return true }
    if (isDangerousTerminalCommand(command)) { setPendingCommand({ command, reason: '内置危险命令识别：可能删除、覆盖或发布内容', sessionId, context }); return true }
    return false
  }, [active])

  const runCommand = useCallback((command: string): void => {
    const clean = command.trim()
    if (!clean) return
    // R8-11 别名展开：整条或首 token 命中别名 → 用完整命令执行（危险命令闸按展开后判定）
    const expanded = expandTerminalAlias(clean, aliasesMirror.aliases).trim()
    if (!expanded) return
    if (gateDangerCommand(expanded)) return
    executeCommand(expanded)
  }, [executeCommand, gateDangerCommand])

  // 排空跨分区注入：只执行绑定到该会话（或未绑定）的命令；挂起/未就绪时保留到重连
  const drainInjections = useCallback((targetId: string | null): void => {
    const sid = targetId || active
    if (!sid || suspendedSessions.has(sid) || !sessions.has(sid)) return
    const matched = terminalInjections.filter((item) => !item.sessionId || item.sessionId === sid)
    if (!matched.length) return
    for (const item of matched) {
      const index = terminalInjections.indexOf(item)
      if (index >= 0) terminalInjections.splice(index, 1)
    }
    const commands = matched.map((item) => item.command)
    for (let i = 0; i < commands.length; i++) {
      if (gateDangerCommand(commands[i], sid)) {
        // 需要人工确认：后续命令放回队列，确认后再由下一次排空执行
        for (const rest of commands.slice(i + 1)) terminalInjections.push({ command: rest, sessionId: sid })
        break
      }
      recordCommand(sid, commands[i])
      island.ptyInput(sid, `${commands[i]}\r`)
    }
  }, [active, gateDangerCommand, recordCommand])
  useEffect(() => {
    drainInjectionObserver = drainInjections
    // 挂载时排空此前排队的命令（可能来自快捷分区/命令面板）
    drainInjections(persisted.active || null)
    return () => { if (drainInjectionObserver === drainInjections) drainInjectionObserver = null }
  }, [drainInjections])

  const changeDirectory = (): void => {
    const path = cwdDraft.trim()
    if (!path) return
    // 不做乐观更新：Set-Location 失败时 shell 仍在旧目录，cwd 只能以 shell 真实提示符为准
    runCommand(setLocationCommand(path))
  }

  const chooseDirectory = async (): Promise<void> => {
    const result = await island.pickDirectory(cwdDraft.trim() || activeTab?.cwd)
    if (!result.ok || !result.path) {
      getSession(active).term.focus()
      return
    }
    const selectedPath = result.path
    setCwdDraft(selectedPath)
    runCommand(setLocationCommand(selectedPath))
  }

  const toggleFavorite = (command: string): void => {
    const clean = command.trim()
    if (!clean) return
    setFavorites((list) => {
      const next = list.includes(clean) ? list.filter((x) => x !== clean) : [clean, ...list].slice(0, 30)
      return next
    })
  }

  // R1 搜索导航：Enter/Shift+Enter 或 上/下按钮 → 命中集循环移动（末尾回绕），当前命中亮色高亮 + 滚动到位
  const findInTerminal = (direction: 1 | -1): void => {
    const query = searchQuery.trim()
    const s = active ? sessions.get(active) : null
    if (!query || !s) { setSearchStatus(query ? '' : ''); return }
    // R9 搜索历史：导航即视为一次提交（去重置顶，上限 8；会话内记忆，不上盘）
    const nextHistory = pushTerminalSearchHistory(searchHistoryLog, query)
    searchHistoryLog.splice(0, searchHistoryLog.length, ...nextHistory)
    setSearchHistory(nextHistory)
    const buffer = s.term.buffer.active
    if (searchStore.id !== active || searchStore.query !== query || searchStore.bufferLen !== buffer.length) {
      searchStore.id = active
      searchStore.query = query
      searchStore.bufferLen = buffer.length
      searchStore.matches = scanSearchMatches(s, buildTerminalSearchMatcher(query, searchRegex))
      searchStore.index = -1
      paintSearchDecorations(s)
      applySearchBlockHits(active)
    }
    const total = searchStore.matches.length
    if (!total) { setSearchStatus('未找到'); return }
    searchStore.index = ((searchStore.index + direction) % total + total) % total
    const m = searchStore.matches[searchStore.index]
    s.term.scrollToLine(m.row)
    paintActiveSearchDecoration(s, m)
    setSearchStatus(`${searchStore.index + 1}/${total}`)
  }

  /** 输入即高亮（防抖 160ms）：与导航共用同一命中集，避免导航时重复全量扫描；查询词/正则开关显式传参，防闭包读到旧 state */
  const scheduleSearchScan = (fresh: string, regexMode = searchRegex): void => {
    clearTimeout(searchScanTimer)
    searchScanTimer = setTimeout(() => {
      const query = fresh.trim()
      const s = active ? sessions.get(active) : null
      if (!s) return
      if (!query) { clearSearchBlockHits(active); resetSearchStore(); setSearchStatus(''); return }
      const buffer = s.term.buffer.active
      const matcher = buildTerminalSearchMatcher(query, regexMode)
      searchStore.id = active
      searchStore.query = query
      searchStore.bufferLen = buffer.length
      searchStore.matches = scanSearchMatches(s, matcher)
      searchStore.index = -1
      paintSearchDecorations(s)
      applySearchBlockHits(active)
      const hits = searchStore.matches.length
      // R3 状态附带命中块数；坏正则降级时在状态里提示
      setSearchStatus(matcher.ok
        ? (hits ? `${hits} 处命中 · ${searchStore.blockHits.size} 块` : '未找到')
        : (hits ? `${hits} 处命中 · ${matcher.hint}` : `未找到 · ${matcher.hint}`))
    }, 160)
  }

  const closeSearch = (): void => {
    setSearchOpen(false)
    clearSearchBlockHits(active)
    resetSearchStore()
    clearTimeout(searchScanTimer)
    setSearchStatus('')
    try { sessions.get(active)?.term.clearSelection() } catch { /* */ }
  }

  // ===== R2 块 UI 同步：rAF 合并（约束 30：mousemove 必须 rAF 合并）=====
  // 由 鼠标移动/视口滚动(blockScrollCbs)/400ms 节拍 三个源触发；只在结果变化时 setState。
  const syncBlockUi = useCallback((): void => {
    if (blockRafRef.current) return
    blockRafRef.current = requestAnimationFrame(() => {
      blockRafRef.current = 0
      const s = active ? sessions.get(active) : null
      const frame = frameRef.current
      const screen = frame?.querySelector('.xterm-screen')
      // R4 选区问 AI：选区有无随同一 rAF 节拍同步（setState 同值时 React 跳过重渲染）
      if (s) { const hasSel = !!s.term.getSelection(); setSelHas((cur) => (cur === hasSel ? cur : hasSel)) }
      if (!s || !frame || !screen || !terminalBlocks.enabled) {
        if (blockUiRef.current.hover || blockUiRef.current.overlays.length || blockUiRef.current.count.total) setBlockUi({ hover: null, overlays: [], count: { total: 0, visible: 0 } })
        return
      }
      const rect = screen.getBoundingClientRect()
      const frameRect = frame.getBoundingClientRect()
      const cellH = rect.height / Math.max(1, s.term.rows)
      const buf = s.term.buffer.active
      const vp = buf.viewportY
      const rows = s.term.rows
      const yToFrame = (line: number): number => rect.top - frameRect.top + (line - vp) * cellH
      const blocks = (blocksStore.get(active) || []).filter((b) => !b.marker.isDisposed && b.marker.line >= 0)
      const endOf = (b: TermBlock, i: number): number => {
        if (b.lineCount !== null) return b.marker.line + b.lineCount
        const next = blocks[i + 1]
        return next ? next.marker.line : Math.min(buf.length, buf.baseY + buf.cursorY + 1)
      }
      // 折叠覆盖层：只渲染视口内可见的 collapsed 块（块首行留出来给 pill/摘要）
      const overlays: { historyId: number; top: number; height: number; summary: string }[] = []
      // R3 块计数：视口内可见块数 / 本会话跟踪总块数（轻量文本，状态栏行内显示）
      let visible = 0
      blocks.forEach((b, i) => {
        const end = endOf(b, i)
        if (end > vp && b.marker.line <= vp + rows - 1) visible++
        if (!b.collapsed) return
        const start = b.marker.line
        if (end - start < 2) return
        const from = Math.max(start + 1, vp)
        const to = Math.min(end - 1, vp + rows - 1)
        if (to < from) return
        overlays.push({ historyId: b.historyId, top: yToFrame(from), height: (to - from + 1) * cellH, summary: terminalBlockSummary(b) })
      })
      const count = { total: blocks.length, visible }
      // hover 块：鼠标所在 buffer 行 → 所属块；动作条贴块首（出视口时钳在框内）
      let hover: { historyId: number; top: number } | null = null
      const my = mouseYRef.current
      if (my !== null && my >= rect.top && my <= rect.bottom) {
        const row = vp + Math.floor((my - rect.top) / cellH)
        const idx = blocks.findIndex((b, i) => row >= b.marker.line && row < endOf(b, i))
        if (idx >= 0) hover = { historyId: blocks[idx].historyId, top: Math.max(2, Math.min(yToFrame(blocks[idx].marker.line), frameRect.height - 34)) }
      }
      const prev = blockUiRef.current
      if (JSON.stringify({ h: hover, o: overlays, c: count }) !== JSON.stringify({ h: prev.hover, o: prev.overlays, c: prev.count })) setBlockUi({ hover, overlays, count })
    })
  }, [active])

  // R5 外观设置统一入口：写持久化设置（保存 effect 自动落盘），同步 effect 负责即时生效
  const patchAppearance = useCallback((patch: Partial<TerminalAppearanceSettings>): void => {
    setWorkspaceSettings((value) => ({ ...value, appearance: { ...value.appearance, ...patch } }))
  }, [])
  // R5 配色预设切换：持久化 + 记入每项目偏好（cwd 为键）
  const changePreset = useCallback((preset: TerminalThemePresetId): void => {
    patchAppearance({ preset })
    setProjectPrefs((list) => updateProjectPref(list, prefCwdRef.current, { preset }))
  }, [patchAppearance])

  // R2 分块开关 → R5 持久化：真正改的是持久化设置，模块级 applyBlocksEnabled 负责装饰物增删
  const toggleBlocks = useCallback((): void => {
    patchAppearance({ blocks: !terminalBlocks.enabled })
  }, [patchAppearance])

  // ===== R5 外观与设置：持久化设置 → 模块镜像 → 所有会话即时生效 =====
  // settings 变化（面板操作/导入/项目偏好）与岛主题色相变化（appearanceTick）都会走到这里
  // R7 拦截表镜像单独同步：危险命令闸在 [] 依赖回调里读镜像，appearance 之外的设置变化也要落镜像
  // R8-11/R8-12 别名与高亮词镜像同一拍同步（runCommand 与块扫描读镜像）
  useEffect(() => {
    dangerPatternsMirror.patterns = normalizeTerminalDangerPatterns(workspaceSettings.dangerPatterns)
    aliasesMirror.aliases = normalizeTerminalAliases(workspaceSettings.aliases)
    highlightWordsMirror.words = normalizeTerminalHighlightWords(workspaceSettings.highlightWords)
  }, [workspaceSettings.dangerPatterns, workspaceSettings.aliases, workspaceSettings.highlightWords])

  useEffect(() => {
    const appearance = workspaceSettings.appearance
    Object.assign(appearanceState, appearance)
    idleSuspendState.min = workspaceSettings.idleSuspendMin // R6：挂起档位镜像同步（定时器读镜像）
    terminalFont.size = appearance.fontSize
    terminalSelCopy.enabled = appearance.selCopy
    setSelCopyOn(appearance.selCopy)
    if (terminalBlocks.enabled !== appearance.blocks) {
      applyBlocksEnabled(appearance.blocks)
      syncBlockUi() // 分块关闭后立即清空折叠覆盖层/hover 条（不等 400ms 节拍）
    }
    setBlocksOn(terminalBlocks.enabled)
    const built = applyAppearanceToSessions()
    setContrastInfo(built ? { contrast: Math.round(built.contrast * 100) / 100, adjusted: built.fgAdjusted } : null)
  }, [workspaceSettings.appearance, appearanceTick, syncBlockUi])

  // Ctrl+滚轮缩放停止 → 写回持久化字号 + 每项目字号偏好（cwd 为键，LRU）
  prefCwdRef.current = activeTab?.cwd
  useEffect(() => {
    fontSizeCommit = (px: number) => {
      patchAppearance({ fontSize: px })
      setProjectPrefs((list) => updateProjectPref(list, prefCwdRef.current, { fontSize: px }))
    }
    return () => { fontSizeCommit = null }
  }, [patchAppearance])

  // R5 每项目偏好：工作区载入/偏好变化后，当前项目上次用的配色/字号立即覆盖生效（不回写全局默认）
  const appliedPrefRef = useRef('')
  useEffect(() => {
    if (!workspaceReady) return
    const cwd = activeTab?.cwd
    const pref = lookupProjectPref(projectPrefs, cwd)
    const key = `${terminalProjectId(cwd) || ''}:${pref ? JSON.stringify(pref) : ''}`
    if (!pref || appliedPrefRef.current === key) return
    appliedPrefRef.current = key
    if (pref.preset) appearanceState.preset = pref.preset
    if (pref.fontSize) { appearanceState.fontSize = pref.fontSize; terminalFont.size = pref.fontSize }
    applyAppearanceToSessions()
  }, [workspaceReady, projectPrefs, activeTab?.cwd])

  // 本机 Shell 探测（默认 Profile 选择器隐藏不可用档）+ 岛主题色相变化订阅（跟随主题实时重配色）
  useEffect(() => {
    let live = true
    void island.terminalEnvDetect().then((result) => { if (live && result) setShellsAvail(result) }).catch(() => { /* 探测失败按全可用降级 */ })
    const off = subscribeIslandThemeChange(() => setAppearanceTick((tick) => tick + 1))
    return () => { live = false; off() }
  }, [])

  // R5 IME 组合浮层：位置随光标/视口变化（复用块 UI 的滚动回调与节拍；rAF 合并）
  const syncImeUi = useCallback((): void => {
    requestAnimationFrame(() => {
      const s = active ? sessions.get(active) : null
      const frame = frameRef.current
      const on = !!(s && frame && imeState.active && imeState.sessionId === active && imeState.text)
      if (!on) {
        setImeUi((cur) => (cur.on ? { on: false, text: '', x: 0, y: 0 } : cur))
        return
      }
      const screen = frame!.querySelector('.xterm-screen')
      if (!screen) return
      const rect = screen.getBoundingClientRect()
      const frameRect = frame!.getBoundingClientRect()
      const cellW = rect.width / Math.max(1, s.term.cols)
      const cellH = rect.height / Math.max(1, s.term.rows)
      const buf = s.term.buffer.active
      const x = Math.min(rect.left - frameRect.left + buf.cursorX * cellW, frameRect.width - 180)
      const y = rect.top - frameRect.top + (buf.baseY + buf.cursorY - buf.viewportY) * cellH - 24
      setImeUi((cur) => (cur.on && cur.text === imeState.text && Math.abs(cur.x - x) < 1 && Math.abs(cur.y - y) < 1 ? cur : { on: true, text: imeState.text, x: Math.max(4, x), y: Math.max(0, y) }))
    })
  }, [active])

  useEffect(() => {
    imeListeners.add(syncImeUi)
    return () => { imeListeners.delete(syncImeUi) }
  }, [syncImeUi])

  // 设置导入提示自动淡出
  useEffect(() => {
    if (!settingsNotice) return
    const timer = setTimeout(() => setSettingsNotice(''), 3200)
    return () => clearTimeout(timer)
  }, [settingsNotice])

  // 字号角标：监听缩放事件，2 秒后淡出（opacity 过渡；绝对定位不占内容区）
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const show = (px: number): void => {
      setFontHint({ px, on: true })
      clearTimeout(timer)
      timer = setTimeout(() => setFontHint((cur) => ({ ...cur, on: false })), 2000)
    }
    fontHintListeners.add(show)
    return () => { fontHintListeners.delete(show); clearTimeout(timer) }
  }, [])

  // ===== R4 冻结输出：暂停该会话的渲染更新（PTY 数据进暂存），解冻一次性显示 =====
  // 长输出时冻结可防卡：xterm 解析/渲染整段跳过，PTY 侧收发、历史、块跟踪照常（onPtyData 不经此拦截）。
  const toggleFreeze = useCallback((): void => {
    const s = sessions.get(active)
    if (!s) return
    if (freezeSet.has(active)) {
      freezeSet.delete(active)
      const pending = frozenWrites.get(active)
      if (pending) { s.term.write(pending); frozenWrites.delete(active) }
      setFrozen(false)
    } else {
      freezeSet.add(active)
      frozenWrites.set(active, '')
      setFrozen(true)
    }
  }, [active])
  // 切会话同步冻结开关显示（冻结态按会话记忆）
  useEffect(() => { setFrozen(freezeSet.has(active)) }, [active])

  // R6 空闲挂起角标：订阅挂起变化 + 切会话同步（只在挂起时出现，不占常驻空间）
  const [suspendedActive, setSuspendedActive] = useState(suspendedSessions.has(active))
  useEffect(() => {
    const sync = (): void => setSuspendedActive(suspendedSessions.has(active))
    sync()
    suspendListeners.add(sync)
    return () => { suspendListeners.delete(sync) }
  }, [active])

  // ===== R7 稳定性边界 =====
  // 多行粘贴守卫：paste()（模块级 getSession 内）经桥接把含换行的剪贴板文本交组件层确认
  useEffect(() => {
    pasteGuardRequest = (request) => setPendingPaste({ sessionId: active, ...request })
    return () => { pasteGuardRequest = null }
  }, [active])
  // 断连韧性：当前会话的断连标记（任何输入自动重启成功即由 onPtyData 摘除）
  useEffect(() => {
    const sync = (): void => setLostActive(lostSessions.has(active))
    sync()
    lostListeners.add(sync)
    return () => { lostListeners.delete(sync) }
  }, [active])
  // 断连重连：按原 profile/目录/ENV 重新拉起 PTY（成功即摘除标记；失败保持指引 + 红点）
  const reconnectLostActive = useCallback((): void => {
    const s = sessions.get(active)
    const tab = tabsRef.current.find((item) => item.id === active)
    const environmentProfile = workspaceCache.envProfiles.find((profile) => profile.id === tab?.envProfileId)
    const environment = environmentProfile ? Object.fromEntries(environmentProfile.variables.map((variable) => [variable.key, variable.value])) : undefined
    void island.ptyEnsure(active, s?.term.cols || 100, s?.term.rows || 28, tab?.cwd, tab?.profile, environment).then((ok) => {
      setPtyOk(ok)
      if (ok && lostSessions.delete(active)) notifyLostChange()
    }).catch(() => {})
  }, [active])
  // 输出响铃（BEL）：状态栏角标闪烁 2.2s + 岛响铃（全局 1.5s 节流；声音受 App 提示音开关控制）
  useEffect(() => {
    const onBell = (): void => {
      setBellOn(true)
      clearTimeout(bellTimerRef.current ?? undefined)
      bellTimerRef.current = setTimeout(() => setBellOn(false), 2200)
      if (soundOn && Date.now() - lastBellSoundAt > 1500) {
        lastBellSoundAt = Date.now()
        island.playSound('ping')
      }
    }
    bellListeners.add(onBell)
    return () => { bellListeners.delete(onBell); clearTimeout(bellTimerRef.current ?? undefined) }
  }, [soundOn])
  // 直接键入的危险命令警示：12s 自动消隐（输入已进 PTY，横幅只负责明示 + 一键中断）
  useEffect(() => {
    if (!typedDanger) return
    const timer = setTimeout(() => setTypedDanger(null), 12_000)
    return () => clearTimeout(timer)
  }, [typedDanger])
  // IME 组合中切会话：xterm helper 被 host.innerHTML='' 摘出 DOM 时 Chromium 不派发 blur/compositionend——
  // 组合浮层若不复位，切走再切回会看到早已作废的幽灵组合串。组合文本从未提交（不会丢字），复位即清。
  useEffect(() => {
    if (imeState.active && imeState.sessionId !== active) {
      imeState.active = false
      imeState.text = ''
      notifyIme()
    }
  }, [active])

  // ===== R8-7 错误→成功配对横幅：随激活会话切换（每个会话最多挂一条候选，确认后写入便签）=====
  const saveSolvedPair = useCallback((): void => {
    const pair = solvedQueue.get(active)
    if (!pair || !onNoteAdd) return
    const stamp = new Date().toLocaleString('zh-CN')
    onNoteAdd({
      title: `[已解决] ${pair.command.slice(0, 40)}`,
      md: [
        `**来自终端 · ${stamp}**`,
        '',
        `**问题**：命令 \`${pair.command}\` 此前失败，AI 诊断记录如下：`,
        '',
        '```',
        pair.problem || '（未采集到失败现场）',
        '```',
        pair.solution ? `\n**AI 诊断结论**：\n\n${pair.solution}\n` : '',
        `\n**验证**：同一命令随后已成功执行（exit 0）· 会话 ${pair.sessionId}`
      ].filter(Boolean).join('\n')
    })
    solvedQueue.delete(active)
    notifySolvedChange()
  }, [active, onNoteAdd])
  const dismissSolvedPair = useCallback((): void => { solvedQueue.delete(active); notifySolvedChange() }, [active])
  useEffect(() => {
    const sync = (): void => setSolvedActive(solvedQueue.get(active) || null)
    sync()
    solvedListeners.add(sync)
    return () => { solvedListeners.delete(sync) }
  }, [active])

  // ===== R8-13 目录预览请求桥：getSession 内的行点击经此交组件层（只读列表，目录行可进入）=====
  const openDirPreview = useCallback((path: string): void => {
    setDirPreview({ path, loading: true, entries: null })
    void island.terminalListDir(path).then((res) => {
      setDirPreview((cur) => cur && cur.path === path ? { path, loading: false, entries: res.entries || [], ...(res.ok ? {} : { error: res.error || '读取失败' }) } : cur)
    }).catch((err) => {
      setDirPreview((cur) => cur && cur.path === path ? { path, loading: false, entries: null, error: String(err) } : cur)
    })
  }, [])
  useEffect(() => {
    dirPreviewRequest = (request) => openDirPreview(request.path)
    return () => { dirPreviewRequest = null }
  }, [openDirPreview])

  // ===== R8-6 试跑只读视图：AI 编排结论卡「在终端查看」经 openTerminalRunView 推送（App 切分区后浮层呈现）=====
  useEffect(() => {
    const sync = (): void => { if (runViewStore.data) setRunView(runViewStore.data) }
    runViewListeners.add(sync)
    return () => { runViewListeners.delete(sync) }
  }, [])

  // ===== R8-15 已收录仓库 → 工作区分组单向同步：每个仓库路径本次运行只合入一次，绝不改用户已有分组 =====
  const repoMergedRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    const fresh = (repoPaths || []).filter((path) => typeof path === 'string' && path.trim() && !repoMergedRef.current.has(path.trim()))
    if (!fresh.length) return
    for (const path of fresh) repoMergedRef.current.add(path.trim())
    setWorkspaceGroups((groups) => mergeRepoWorkspaceGroups(groups, fresh).groups)
  }, [repoPaths])

  // R4 广播开关：全局态跨标签记忆；打开时全部会话标签挂角标
  const toggleBroadcast = useCallback((): void => {
    broadcastOn.enabled = !broadcastOn.enabled
    setBroadcast(broadcastOn.enabled)
  }, [])

  // R4 快捷命令面板：Enter 重发第一条命中；Esc 关闭（面板内 input 的 onKeyDown 处理）
  const paletteRows = paletteEntries.slice(0, 8)
  const paletteFavRows = useMemo(() => {
    const q = paletteQuery.trim().toLowerCase()
    return favorites.filter((command) => !q || command.toLowerCase().includes(q)).slice(0, 4)
  }, [favorites, paletteQuery])
  const paletteSend = (command: string): void => {
    setPaletteOpen(false)
    setPaletteQuery('')
    runCommand(command)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // R9 快捷键速查：`?`（Shift+/）打开浮层——焦点在终端 helper（.xterm）或任何输入框时不接管，
      // 终端里输入 `Get-Help -?`、输入框里的问号都不受影响。
      if (e.key === '?' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const target = e.target as HTMLElement | null
        if (!target?.closest('input, textarea, .xterm')) { e.preventDefault(); setKeymapOpen(true) }
        return
      }
      if (!(e.ctrlKey || e.metaKey) || !e.shiftKey) return
      if (e.key.toLowerCase() === 'f') { e.preventDefault(); setSearchOpen(true) }
      if (e.key.toLowerCase() === 't') { e.preventDefault(); addTab() }
      // R3 清屏/清回滚分离：Ctrl+L 透传 shell（PSReadLine 清屏到提示符）；Ctrl+Shift+L = 清空回滚（term.clear）
      if (e.key.toLowerCase() === 'l') { e.preventDefault(); try { sessions.get(active)?.term.clear() } catch { /* */ } }
      // R4：Ctrl+Shift+P 提示词库直发（打开工具面板并落在提示词库视图）；Ctrl+Shift+K 快捷命令面板；Ctrl+Shift+G 冻结输出
      if (e.key.toLowerCase() === 'p') { e.preventDefault(); setPaletteOpen(false); setWorkspacePanel('tools'); setToolView('prompts') }
      if (e.key.toLowerCase() === 'k') { e.preventDefault(); setPaletteOpen((open) => !open); setPaletteQuery('') }
      if (e.key.toLowerCase() === 'g') { e.preventDefault(); toggleFreeze() }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })
  // R9 速查浮层：Esc 关闭（捕获阶段拦截，先于搜索条/命令面板的 Esc 逻辑，避免一次 Esc 关两层）
  useEffect(() => {
    if (!keymapOpen) return
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setKeymapOpen(false) } }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [keymapOpen])
  // R9 块动作键盘可达：pill（Tab）聚焦 → 动作条浮出（与 hover 同一渲染通路）；切换会话即收起
  useEffect(() => {
    blockFocusObserver = (request) => setKbBlock(request)
    return () => { blockFocusObserver = null }
  }, [])
  useEffect(() => { setKbBlock(null) }, [active])
  // R3 折行开关：切标签时同步该会话的 DECAWM 状态到状态栏
  useEffect(() => { setWrapOn(wrapModes.get(active) ?? true) }, [active])

  // R3 宽输出折行开关：关=向 xterm 写 DECAWM 关（\x1b[?7l，超出列宽的字符钳在行内不再折行）；fit 不动。
  // 说明：PTY 输出由 ConPTY 在报告列宽处自行折行，本开关管的是 xterm 自身的自动折行模式（DECAWM）。
  const toggleWrap = useCallback((): void => {
    const s = sessions.get(active)
    if (!s) return
    const next = !(wrapModes.get(active) ?? true)
    wrapModes.set(active, next)
    setWrapOn(next)
    try { s.term.write(next ? '\x1b[?7h' : '\x1b[?7l') } catch { /* */ }
  }, [active])
  // 有活跃会话时逐秒刷新运行时长
  useEffect(() => {
    if (!liveAgents.length) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [liveAgents.length])

  // 挂载/切换标签：把该会话的 xterm DOM 挂进宿主容器，fit 并通知 PTY 尺寸
  useEffect(() => {
    if (!workspaceReady || !active) return
    subscribeOnce()
    const host = hostRef.current
    if (!host) return
    const s = getSession(active)
    if (s.term.options.fontSize !== terminalFont.size) s.term.options.fontSize = terminalFont.size // 切标签同步共享字号
    host.innerHTML = ''
    host.appendChild(s.el)
    let fitFrame = 0
    let ensured = false
    const doFit = (): void => {
      fitFrame = 0
      try {
        s.fit.fit()
        const cols = s.term.cols
        const rows = s.term.rows
        setDims((current) => current.cols === cols && current.rows === rows ? current : { cols, rows })
        if (!ensured) {
          ensured = true
          // R6：挂起会话切回来**不得**静默重启（ptyEnsure 会在主进程重新 spawn shell）——
          // 保持挂起态与「已挂起 · 回车重连」角标一致，回车（任意输入）才按原 profile/cwd/ENV 重连
          if (suspendedSessions.has(active)) return
          const tab = tabsRef.current.find((item) => item.id === active)
          const environmentProfile = workspaceCache.envProfiles.find((profile) => profile.id === tab?.envProfileId)
          const environment = environmentProfile ? Object.fromEntries(environmentProfile.variables.map((variable) => [variable.key, variable.value])) : undefined
          void island.ptyEnsure(active, cols, rows, tab?.cwd, tab?.profile, environment).then((ok) => {
            setPtyOk(ok)
            if (!ok) return
            const queued = pendingStartupCommands.get(active)
            if (queued?.length) {
              pendingStartupCommands.delete(active)
              for (const command of queued) {
                if (gateDangerCommand(command)) continue // R7：恢复/启动任务也过危险命令闸（命中进确认弹窗）
                recordCommand(active, command)
                island.ptyInput(active, `${command}\r`)
              }
            }
            // R4 跨分区注入：PTY 就绪后执行绑定到该会话的命令（危险命令闸同样生效）
            drainInjections(active)
          })
        }
      } catch { /* */ }
    }
    const scheduleFit = (): void => {
      if (!fitFrame) fitFrame = requestAnimationFrame(doFit)
    }
    // 等布局稳定再 fit；ResizeObserver 的连续通知合并到同一绘制帧。
    scheduleFit()
    const ro = new ResizeObserver(scheduleFit)
    ro.observe(host)
    // R7 DPI/缩放变更：窗口跨屏（scaleFactor 变化）时 CSS 尺寸可能不变而单胞测量已变——
    // 显式监听 resolution 变更补一次 refit，保证 xterm 尺寸与 PTY 报告列宽一致（会话不重开）
    const mqResolution = window.matchMedia('(resolution)')
    const onResolutionChange = (): void => scheduleFit()
    try { mqResolution.addEventListener('change', onResolutionChange) } catch { /* 旧实现兜底 */ }
    dimsObserver = (cols, rows) => setDims((current) => current.cols === cols && current.rows === rows ? current : { cols, rows })
    // R2 块 UI：鼠标跟踪（监听挂在 frame 而非 host——动作条是 frame 的子元素，指针移到条上时
    // host 会收到 mouseleave 误清 hover；frame 视角下条上移动仍持续更新 mouseY，动作条稳住不闪）
    // + 滚动/400ms 节拍同步（rAF 合并；卸载即全停，收起面板不残留循环）
    const blockFrame = frameRef.current
    const syncFloatUi = (): void => { syncBlockUi(); syncImeUi() } // R5：IME 浮层与块 UI 共用同一 rAF/节拍
    const onHostMove = (ev: MouseEvent): void => { mouseYRef.current = ev.clientY; syncFloatUi() }
    const onHostLeave = (): void => { mouseYRef.current = null; syncFloatUi() }
    if (blockFrame) {
      blockFrame.addEventListener('mousemove', onHostMove)
      blockFrame.addEventListener('mouseleave', onHostLeave)
    } else {
      host.addEventListener('mousemove', onHostMove)
      host.addEventListener('mouseleave', onHostLeave)
    }
    blockScrollCbs.add(syncFloatUi)
    const blockBeat = setInterval(syncFloatUi, 400)
    onKeyboardActivity?.()
    s.term.focus()
    return () => {
      if (fitFrame) cancelAnimationFrame(fitFrame)
      ro.disconnect()
      try { mqResolution.removeEventListener('change', onResolutionChange) } catch { /* */ }
      dimsObserver = null
      if (blockFrame) {
        blockFrame.removeEventListener('mousemove', onHostMove)
        blockFrame.removeEventListener('mouseleave', onHostLeave)
      } else {
        host.removeEventListener('mousemove', onHostMove)
        host.removeEventListener('mouseleave', onHostLeave)
      }
      blockScrollCbs.delete(syncFloatUi)
      clearInterval(blockBeat)
      if (blockRafRef.current) { cancelAnimationFrame(blockRafRef.current); blockRafRef.current = 0 }
    }
  // 尺寸/搜索状态由 ResizeObserver 与独立布局处理；放进这里会重挂 xterm 并抢走搜索框焦点
  }, [active, workspaceReady, recordCommand, gateDangerCommand, drainInjections, onKeyboardActivity, syncBlockUi, syncImeUi])

  const addTab = (): void => {
    onKeyboardActivity?.()
    // R5：新会话默认值——当前项目的 cwd 优先，其次持久化的默认启动目录；Profile 用当前选择（初始来自默认 Profile）
    const tab = newTerminalTab(tabs.length + 1, activeTab?.cwd || workspaceSettings.defaultCwd || undefined, shellProfile || workspaceSettings.defaultProfile, selectedEnvProfile || undefined)
    setTabs((list) => [...list, tab])
    setActive(tab.id)
  }
  // Stage2 迷你条终端面板「新会话」：App 下发递增编号 → 这里开新会话（面板动作不新增 IPC）
  const createSessionRef = useRef(createSessionRequest)
  useEffect(() => {
    if (createSessionRequest && createSessionRequest !== createSessionRef.current) {
      createSessionRef.current = createSessionRequest
      addTab()
    }
  }, [createSessionRequest]) // eslint-disable-line react-hooks/exhaustive-deps
  const closeTab = (id: string): void => {
    island.ptyKill(id)
    // R8-9 / R8-3：关闭时读块与历史（必须在 blocksStore 清理前）——
    // TODO 旗标未处理 → 提示「转待办」；命令清单 → 复盘活动流水 detail
    const closingTab = tabs.find((t) => t.id === id)
    const openTodos = collectTerminalOpenTodos(blocksStore.get(id))
    if (openTodos.length && onTodoAdd) setCloseTodo({ name: closingTab?.name || id, todos: openTodos })
    const sessionCommands = buildTerminalSessionCommandList(historyStore, id)
    if (onLogActivity && closingTab && sessionCommands) { onLogActivity({ command: `关闭会话「${closingTab.name}」`, cwd: closingTab.cwd, detail: sessionCommands }); reviewLogMirror.unshift({ at: Date.now(), command: `关闭会话「${closingTab.name}」`, detail: sessionCommands }); if (reviewLogMirror.length > 20) reviewLogMirror.length = 20 }
    if (solvedQueue.delete(id)) notifySolvedChange() // R8-7 配对队列随会话回收
    const s = sessions.get(id)
    if (s) { s.term.dispose(); sessions.delete(id) }
    const resizeTimer = ptyResizeTimers.get(id) // R7：防抖计时器随会话回收（泄漏审计项）
    if (resizeTimer) { clearTimeout(resizeTimer); ptyResizeTimers.delete(id) }
    inputBuffers.delete(id)
    outputTails.delete(id)
    exitCarry.delete(id)
    observedCwds.delete(id)
    // 会话级执行状态一并清理（会话 id 不复用，不清则长跑会话缓慢泄漏）
    runningCommands.delete(id)
    pendingStartupCommands.delete(id)
    blocksStore.delete(id) // R2：块的 marker/decoration 随会话销毁
    navAnchor.delete(id)
    wrapModes.delete(id) // R3：折行模式随会话回收
    freezeSet.delete(id) // R4：冻结态与暂存随会话回收
    frozenWrites.delete(id)
    suspendedSessions.delete(id) // R6：挂起标记与活动时间戳随会话回收
    lastPtyActivity.delete(id)
    restoredSnapshots.delete(id) // 未打开过的恢复快照也是明文，关闭即释放
    diagPendingPairs = diagPendingPairs.filter((p) => p.sessionId !== id)
    if (lostSessions.delete(id)) notifyLostChange() // R7：断连标记随会话回收
    const remaining = tabs.filter((t) => t.id !== id)
    const next = remaining.length ? remaining : [newTerminalTab(1, undefined, shellProfile)]
    setTabs(next)
    if (active === id) setActive(next[0].id)
  }

  const restoreWorkspace = (): void => {
    if (!recovery) return
    const selected = recovery.sessions.filter((session) => selectedRecoverySessions.includes(session.id))
    const tasks = recovery.startupTasks.filter((task) => task.enabled && selectedStartupTasks.includes(task.id))
    if (selected.length && tasks.length) {
      for (const task of tasks) {
        const target = selected.find((session) => task.cwd && terminalProjectId(session.cwd) === terminalProjectId(task.cwd)) || selected[0]
        pendingStartupCommands.set(target.id, [...(pendingStartupCommands.get(target.id) || []), task.command])
      }
    }
    activateSavedSessions(selected, recovery.activeSessionId)
    setRecovery(null)
  }

  const startFreshWorkspace = (): void => {
    activateSavedSessions([], undefined)
    setRecovery(null)
  }

  const inspectProject = async (): Promise<void> => {
    const cwd = activeTab?.cwd
    if (!cwd) return
    setInspectionBusy(true)
    try {
      const result = await island.inspectTerminalProject(cwd)
      // cwd 在扫描期间变了就丢弃旧结果，避免把 A 项目的任务显示在 B 项目里
      if (tabsRef.current.find((tab) => tab.id === active)?.cwd === cwd) setInspection(result)
    } finally { setInspectionBusy(false) }
  }
  // 切换目录/标签后旧的"项目任务"立即失效
  useEffect(() => { setInspection(null) }, [activeTab?.cwd, active])

  const addStartupTask = (command: string, label?: string): void => {
    const clean = command.trim()
    if (!clean) return
    setStartupTasks((tasks) => tasks.some((task) => task.command === clean && terminalProjectId(task.cwd) === terminalProjectId(activeTab?.cwd)) ? tasks : [{ id: `startup-${Date.now()}`, label: label || clean.slice(0, 60), command: clean, cwd: activeTab?.cwd, enabled: true, createdAt: Date.now() }, ...tasks].slice(0, 80))
  }

  const openWorkspace = (cwd: string, name?: string): void => {
    const tab = newTerminalTab(tabs.length + 1, cwd, shellProfile, selectedEnvProfile || undefined)
    if (name) tab.name = name
    setTabs((list) => [...list, tab])
    setActive(tab.id)
    setWorkspacePanel(null)
  }

  const runAi = async (mode: 'diagnose' | 'handoff' | 'next', block?: { command: string; output: string; cwd?: string; exitCode?: number }): Promise<void> => {
    if (!activeTab) return
    setAiMode(mode)
    setAiBusy(true)
    setAiResult('')
    const output = outputTails.get(active) || activeTab.outputSnapshot || ''
    const sessionHistory = history.filter((entry) => entry.sessionId === active)
    // R8-7 登记待解命令：诊断对象是失败命令（块退出码或会话最近退出码非零）时记入待解表，
    // 后续同命令 exit 0 自动配对出「存入第二大脑」候选（AI 文本可随后补进解法）。
    const diagCommand = (block?.command || activeTab.lastCommand || '').trim()
    const diagExit = block?.exitCode !== undefined ? block.exitCode : activeTab.lastExitCode
    if (mode === 'diagnose' && diagCommand && typeof diagExit === 'number' && diagExit !== 0) {
      const problem = (block?.output || output).split('\n').filter((line) => line.trim()).slice(-6).join('\n').slice(0, 2000)
      const key = normalizeTerminalCommandKey(diagCommand)
      const existing = diagPendingPairs.findIndex((item) => item.sessionId === active && normalizeTerminalCommandKey(item.command) === key)
      if (existing >= 0) diagPendingPairs[existing] = { ...diagPendingPairs[existing], problem: problem || diagPendingPairs[existing].problem }
      else diagPendingPairs = [{ sessionId: active, command: diagCommand, problem, failedAt: Date.now() }, ...diagPendingPairs].slice(0, 40)
    }
    const prompt = mode === 'handoff'
      ? buildTerminalHandoffPrompt({ cwd: activeTab.cwd, history: sessionHistory, output })
      : mode === 'next'
        ? `${buildTerminalHandoffPrompt({ cwd: activeTab.cwd, history: sessionHistory, output })}\n\n基于事实给出接下来最值得执行的 3 个步骤；如包含命令，用独立代码块给出，但不要声称已执行。`
        : block
          ? buildTerminalDiagnosisPrompt({ cwd: block.cwd || activeTab.cwd, command: block.command, output: block.output, project: inspection?.kind.join(' / ') })
          : buildTerminalDiagnosisPrompt({ cwd: activeTab.cwd, command: activeTab.lastCommand, output, project: inspection?.kind.join(' / ') })
    try {
      const result = await island.llmComplete(llm, '你是本地开发终端的谨慎工程助手。只依据提供的现场信息回答，任何命令都需要用户确认后执行。', prompt, true)
      // R8-7 诊断成功：把 AI 结论补进待解条目的解法（配对存第二大脑时一起写入）
      if (mode === 'diagnose' && result.ok && result.text && diagCommand) {
        const key = normalizeTerminalCommandKey(diagCommand)
        diagPendingPairs = diagPendingPairs.map((item) => item.sessionId === active && normalizeTerminalCommandKey(item.command) === key ? { ...item, solution: result.text!.slice(0, 3000) } : item)
      }
      setAiResult(result.ok ? result.text || 'AI 未返回正文' : `分析失败：${result.error || '未知错误'}`)
    } catch (error) {
      setAiResult(`分析失败：${String(error)}`)
    } finally { setAiBusy(false) }
  }

  const clearSnapshots = async (): Promise<void> => {
    const next = await island.clearTerminalSnapshots()
    workspaceCache = next
    outputTails.clear()
    // 尚未打开过的标签里仍存着明文快照：不清掉会在切过去时"复活"
    restoredSnapshots.clear()
    setTabs((list) => list.map((tab) => ({ ...tab, outputSnapshot: undefined, outputSavedAt: undefined })))
  }

  const addEnvironmentVariable = (): void => {
    const key = envKey.trim()
    // R5：键名校验统一走 logic 纯函数（与 UI 提示同一事实源）；R7：值边界（NUL/超长拒绝，换行提示放行）
    if (!validateTerminalEnvKey(key).ok || !envValue || !envValueCheck.ok) return
    let profileId = selectedEnvProfile
    if (!profileId) {
      profileId = `env-${Date.now()}`
      const profile: TerminalEnvironmentProfile = { id: profileId, name: envName.trim() || `环境 ${envProfiles.length + 1}`, variables: [{ key, value: envValue }], createdAt: Date.now() }
      setEnvProfiles((profiles) => [profile, ...profiles])
      setSelectedEnvProfile(profileId)
    } else {
      setEnvProfiles((profiles) => profiles.map((profile) => profile.id === profileId ? { ...profile, name: envName.trim() || profile.name, variables: [...profile.variables.filter((variable) => variable.key !== key), { key, value: envValue }] } : profile))
    }
    setEnvKey('')
    setEnvValue('')
  }

  // ===== R7 用户自定义危险命令拦截表：添加/删除（持久化 workspaceSettings.dangerPatterns）=====
  const addDangerPattern = (): void => {
    const draft = dangerDraft.trim()
    if (!draft) return
    setWorkspaceSettings((value) => ({ ...value, dangerPatterns: normalizeTerminalDangerPatterns([...(value.dangerPatterns || []), draft]) }))
    setDangerDraft('')
  }

  // ===== R5 默认启动目录：存在性校验（目录才有效）+ 通过后写持久化设置 =====
  const checkDefaultCwd = async (): Promise<void> => {
    const path = defaultCwdDraft.trim()
    if (!path) { setDefaultCwdCheck(''); setWorkspaceSettings((value) => ({ ...value, defaultCwd: undefined })); return }
    setDefaultCwdCheck('checking')
    try {
      const result = await island.terminalOpenPath(path)
      const ok = !!result.ok && result.kind === 'dir'
      setDefaultCwdCheck(ok ? 'ok' : 'missing')
      if (ok) setWorkspaceSettings((value) => ({ ...value, defaultCwd: path }))
    } catch { setDefaultCwdCheck('missing') }
  }

  // ===== R5 设置导出 / 导入（JSON；本模块无密钥，导出含外观/会话默认/项目偏好全量）=====
  const exportSettings = (): void => {
    const doc = buildTerminalSettingsDoc({ settings: workspaceSettings, projectPrefs })
    const stamp = new Date().toISOString().slice(0, 10)
    void island.saveText(doc, `terminal-settings-${stamp}`, 'json')
    setSettingsNotice('终端设置已导出为 JSON（含外观、会话默认与项目偏好）')
  }
  const importSettings = async (): Promise<void> => {
    try {
      const raw = await island.clipReadText()
      const parsed = parseTerminalSettingsDoc(raw || '')
      if (!parsed.ok) { setSettingsNotice(`导入失败：${parsed.error}`); return }
      const { appearance, defaultProfile: profile, defaultCwd, dangerPatterns, aliases, highlightWords, cwdFavorites } = parsed.value.settings
      setWorkspaceSettings((value) => ({ ...value, appearance, defaultProfile: profile, defaultCwd, dangerPatterns: normalizeTerminalDangerPatterns(dangerPatterns), aliases: normalizeTerminalAliases(aliases), highlightWords: normalizeTerminalHighlightWords(highlightWords), cwdFavorites: cwdFavorites || [] }))
      setProjectPrefs(parsed.value.projectPrefs)
      setShellProfile(profile)
      setDefaultCwdDraft(defaultCwd || '')
      setDefaultCwdCheck('')
      setSettingsNotice(`已导入终端设置（${parsed.value.projectPrefs.length} 项项目偏好 · ${dangerPatterns?.length || 0} 条危险命令模式 · ${aliases?.length || 0} 条别名 · ${highlightWords?.length || 0} 个高亮词，即时生效）`)
    } catch (error) { setSettingsNotice(`导入失败：${String(error)}`) }
  }

  const exportWorkspace = async (): Promise<void> => {
    await island.exportTerminalWorkspace(workspaceCache)
  }

  const importWorkspace = async (): Promise<void> => {
    const result = await island.importTerminalWorkspace()
    if (!result.ok || !result.state) {
      if (!result.ok && !('canceled' in result && result.canceled)) setSettingsNotice(`导入失败：${result.error || '无法解析该文件'}`)
      return
    }
    // 先预览，用户确认后再应用：导入文件不能立刻覆盖当前工作区
    setWsImport(result.state)
  }
  const applyWorkspaceImport = (): void => {
    const state = wsImport
    if (!state) return
    setWsImport(null)
    // 导入会整体替换标签：先结束旧 PTY/xterm，否则旧会话泄漏到应用退出；
    // 同 id 的新会话也不能复用旧进程的 cwd/快照。
    for (const tab of tabs) {
      island.ptyKill(tab.id)
      const old = sessions.get(tab.id)
      if (old) { old.term.dispose(); sessions.delete(tab.id) }
      inputBuffers.delete(tab.id); outputTails.delete(tab.id); exitCarry.delete(tab.id); runningCommands.delete(tab.id)
      pendingStartupCommands.delete(tab.id); blocksStore.delete(tab.id); navAnchor.delete(tab.id)
      wrapModes.delete(tab.id); freezeSet.delete(tab.id); frozenWrites.delete(tab.id)
      suspendedSessions.delete(tab.id); lastPtyActivity.delete(tab.id); restoredSnapshots.delete(tab.id)
      observedCwds.delete(tab.id)
    }
    workspaceCache = state
    historyStore.splice(0, historyStore.length, ...state.history)
    setHistory([...historyStore])
    setFavorites(state.favorites)
    setStartupTasks(state.startupTasks)
    setWorkspaceGroups(state.groups)
    setEnvProfiles(state.envProfiles)
    setWorkspaceSettings(state.settings)
    setProjectPrefs(state.projectPrefs || [])
    setShellProfile(state.settings.defaultProfile)
    setDefaultCwdDraft(state.settings.defaultCwd || '')
    setRecovery(state.sessions.length ? state : null)
    setSelectedRecoverySessions(state.sessions.map((session) => session.id))
    if (!state.sessions.length) activateSavedSessions([], undefined)
  }

  const dropPaths = (event: React.DragEvent): void => {
    event.preventDefault()
    setDragActive(false)
    const files = Array.from(event.dataTransfer.files)
    if (!files.length) return
    // 合成 File（审计/自动化测试）拿不到真实路径：回退文件名——粘贴仍然安全（带引号、绝不执行）
    const paths = files.map((file) => { try { return island.pathForFile(file) || file.name } catch { return file.name } }).filter(Boolean)
    const dropped = dropTerminalPaths(paths)
    if (!dropped.text) return
    getSession(active).term.paste(dropped.text)
    getSession(active).term.focus()
    // 脚本类（.ps1/.cmd/…）只粘贴路径不执行（安全默认），提示可回车执行；普通路径 2.5s 轻提示
    setDropHint(dropped.scriptCount > 0 ? `${dropped.scriptCount} 个脚本路径已粘贴（未执行）· 回车执行` : `${dropped.count} 个路径已粘贴`)
  }

  // R4 拖拽提示自动淡出
  useEffect(() => {
    if (!dropHint) return
    const timer = setTimeout(() => setDropHint(''), 2500)
    return () => clearTimeout(timer)
  }, [dropHint])

  const terminalHeight = full
    ? `calc(100vh - ${searchOpen ? 273 : 235}px)`
    : tall
      ? searchOpen ? 650 : 690
      : searchOpen ? 345 : 385

  // R2 hover 块动作条 + R9 键盘可达（块 pill Tab 聚焦，kbBlock 补位；hover 优先）：数据源（buffer 文本只在点击动作时读取）
  const actionBar = blocksOn ? (blockUi.hover || kbBlock) : null
  const hoveredBlock = actionBar ? (blocksStore.get(active) || []).find((b) => b.historyId === actionBar.historyId) || null : null
  const readHoveredBlock = (): ReturnType<typeof readBlockText> => (hoveredBlock ? readBlockText(active, hoveredBlock.historyId) : null)
  const blockToAsk = (): void => {
    const info = readHoveredBlock()
    if (!info || !onAskPrefill) return
    onAskPrefill(`来自终端 ${info.cwd || 'PowerShell'} ${new Date().toLocaleString('zh-CN')}\n命令：${info.command}\n\n\`\`\`\n${info.text}\n\`\`\``)
  }
  const blockToNote = (): void => {
    const info = readHoveredBlock()
    if (!info || !onNoteAdd) return
    const stamp = new Date().toLocaleString('zh-CN')
    onNoteAdd({ title: info.command, md: `**来自终端 ${info.cwd || 'PowerShell'} · ${stamp}**\n\n\`\`\`powershell\n${info.command}\n${info.text}\n\`\`\`` })
  }
  const blockToReview = (): void => {
    if (!hoveredBlock || !onLogActivity) return
    onLogActivity({ command: hoveredBlock.command, exitCode: hoveredBlock.exitCode, durationMs: hoveredBlock.durationMs, cwd: hoveredBlock.cwd })
  }
  const blockToAi = (): void => {
    const info = readHoveredBlock()
    if (!info) return
    setWorkspacePanel('tools')
    setToolView('ai')
    void runAi('diagnose', { command: info.command, output: info.text, cwd: info.cwd, exitCode: hoveredBlock?.exitCode }) // R8-7：带退出码登记待解命令
  }
  // R3 动作条扩展：复制块为 Markdown 围栏 / 只复制上一条完成命令的输出 / 导出块 .txt / 停止运行中块
  const blockCopyMd = (): void => {
    const info = readHoveredBlock()
    if (!info) return
    void island.clipWriteText(terminalBlockMarkdown({ command: info.command, text: info.text }))
  }
  const copyLastBlockOutput = (): void => {
    const blocks = blocksStore.get(active) || []
    const last = [...blocks].reverse().find((b) => b.exitCode !== undefined)
    if (!last) return
    const info = readBlockText(active, last.historyId)
    if (info) void island.clipWriteText(info.text)
  }
  const blockExportTxt = (): void => {
    if (!hoveredBlock) return
    const info = readHoveredBlock()
    if (!info) return
    const slug = info.command.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'block'
    const stamp = fmtClock(hoveredBlock.ts).replace(/:/g, '')
    void island.saveText(`${info.command}\n${'─'.repeat(Math.min(48, Math.max(16, info.command.length)))}\n${info.text}\n`, `terminal-${slug}-${stamp}`, 'txt')
  }
  const stopHoveredBlock = (): void => {
    if (!hoveredBlock || hoveredBlock.exitCode !== undefined) return
    island.ptyInput(hoveredBlock.sessionId, '\x03') // 等价 Ctrl+C 透传：中断该命令，不杀会话
  }
  // ===== R4 块动作扩展：存为提示词 / 转 AI 编排 / 转待办 =====
  // 存提示词：命令 + 输出（md 围栏）入提示词资产层（kind='command'，PromptsTab 可见可编辑，可被快捷面板直发）
  const blockSavePrompt = (): void => {
    const info = readHoveredBlock()
    if (!info || !onSavePrompt) return
    onSavePrompt({ title: info.command.slice(0, 60), body: info.command, tags: ['终端'] })
  }
  // 转 AI 编排：失败现场（命令 + cwd + 输出）作为需求灌入循环分区 AI 编排面板（App 侧复用「AI 编排：说出需求…」入口）
  const blockChainReq = (): void => {
    const info = readHoveredBlock()
    if (!info || !onChainReq) return
    onChainReq([
      '把下面的终端失败现场编排成一条可复用的循环规则：先定位失败原因，再给出验证与修复路径。',
      `命令：${info.command}`,
      `工作目录：${info.cwd || activeTab?.cwd || '未知'}`,
      `退出码：${info.exitCode ?? '未知'}`,
      '输出：',
      info.text.slice(-4000)
    ].join('\n'))
  }
  // 转待办：块内 TODO/FIXME/待办 行 → 待办分区（每行一条）
  const blockTodoAdd = (): void => {
    if (!hoveredBlock?.todoRows?.length || !onTodoAdd) return
    onTodoAdd(hoveredBlock.todoRows.map((row) => row.text).join('\n'))
  }
  // ===== R4 会话导出：全部回滚按块结构化分段（.txt / .md，走 saveText 免弹窗通道）=====
  const exportSession = (format: 'txt' | 'md'): void => {
    const blocks = blocksStore.get(active) || []
    const items: TerminalExportBlock[] = []
    for (const b of blocks) {
      if (b.exitCode === undefined) continue // 运行中块输出未定型，不进导出
      const info = readBlockText(active, b.historyId, 20_000)
      items.push({ command: b.command, exitCode: b.exitCode, durationMs: b.durationMs, ts: b.ts, text: info?.text || '' })
    }
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '').slice(0, 12)
    void island.saveText(buildTerminalSessionExport({ name: activeTab?.name || active, cwd: activeTab?.cwd, format, blocks: items }), `terminal-session-${stamp}`, format)
    // R8-3 导出也进复盘：命令清单（命令+exit+耗时）落活动流水 detail
    const sessionCommands = buildTerminalSessionCommandList(historyStore, active)
    if (onLogActivity && sessionCommands) { onLogActivity({ command: `导出会话记录（.${format} · ${items.length} 块）`, cwd: activeTab?.cwd, detail: sessionCommands }); reviewLogMirror.unshift({ at: Date.now(), command: `导出会话记录（.${format} · ${items.length} 块）`, detail: sessionCommands }); if (reviewLogMirror.length > 20) reviewLogMirror.length = 20 }
  }
  // ===== R4 截取输出：可视区/选区文本渲染成图 → 截图工坊（onShotImage 复用 shotStudio 通道）=====
  const captureOutputImage = (): void => {
    const s = sessions.get(active)
    if (!s || !onShotImage) return
    const sel = s.term.getSelection()
    let lines: string[]
    if (sel) {
      lines = sel.replace(/\r/g, '').split('\n')
    } else {
      const buf = s.term.buffer.active
      lines = []
      for (let row = buf.viewportY; row < Math.min(buf.length, buf.viewportY + s.term.rows); row++) lines.push(buf.getLine(row)?.translateToString(true) || '')
    }
    while (lines.length && !lines[0].trim()) lines.shift()
    while (lines.length && !lines.at(-1)?.trim()) lines.pop()
    if (!lines.length) return
    const fontSize = 13
    const lineHeight = 20
    const pad = 14
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.font = `${fontSize}px Consolas, monospace`
    const width = Math.min(1800, Math.ceil(Math.max(...lines.map((line) => ctx.measureText(line).width))) + pad * 2)
    canvas.width = width
    canvas.height = lines.length * lineHeight + pad * 2
    ctx.fillStyle = '#10141a'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.font = `${fontSize}px Consolas, monospace`
    ctx.textBaseline = 'top'
    lines.forEach((line, i) => {
      ctx.fillStyle = '#c6d0e0'
      ctx.fillText(line, pad, pad + i * lineHeight)
    })
    try { onShotImage(canvas.toDataURL('image/png')) } catch { /* 画布异常静默（辅助动作） */ }
  }
  // ===== R4 选区问 AI：选区 + 最近 N 行输出（outputTails 尾部）进问答，上下文前缀标「来自终端」=====
  const selectionAsk = (): void => {
    const s = sessions.get(active)
    const sel = s?.term.getSelection()
    if (!sel || !onAskPrefill) return
    const tail = (outputTails.get(active) || '').split('\n').filter((line) => line.trim()).slice(-30).join('\n')
    onAskPrefill([
      `来自终端 ${activeTab?.cwd || 'PowerShell'} ${new Date().toLocaleString('zh-CN')}`,
      '选中内容：',
      sel,
      '',
      tail ? `最近输出（末 30 行）：\n${tail}` : ''
    ].filter(Boolean).join('\n'))
  }
  const blockActBtn = (act: string, label: string, onClick: () => void, color?: string): React.JSX.Element => (
    <button
      key={act}
      type="button"
      data-block-act={act}
      className="hv"
      onClick={onClick}
      style={{ appearance: 'none', border: 'none', background: 'transparent', padding: '3px 8px', borderRadius: R.sm, fontSize: 10, fontWeight: 650, fontFamily: 'inherit', color: color || ink(1), cursor: 'pointer', whiteSpace: 'nowrap' }}
    >{label}</button>
  )

  if (recovery) {
    return <TerminalRecoveryCenter
      state={recovery}
      selectedSessions={selectedRecoverySessions}
      selectedTasks={selectedStartupTasks}
      onToggleSession={(id) => setSelectedRecoverySessions((ids) => ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id])}
      onToggleTask={(id) => setSelectedStartupTasks((ids) => ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id])}
      onAutoRestore={(on) => {
        const settings = { ...recovery.settings, restoreMode: on ? 'auto' as const : 'prompt' as const }
        const next = { ...recovery, settings }
        setRecovery(next)
        setWorkspaceSettings(settings)
        workspaceCache = next
        scheduleWorkspaceSave()
      }}
      onRestore={restoreWorkspace}
      onFresh={startFreshWorkspace}
    />
  }

  if (!workspaceReady || !activeTab) {
    return <div style={{ ...surface.panel(), minHeight: 360, borderRadius: R.panel, display: 'grid', placeItems: 'center', color: ink(2) }}><span style={{ display: 'flex', alignItems: 'center', gap: 8 }}><RefreshCw size={15} className="spin" />正在读取终端开发现场…</span></div>
  }

  return (
    <div data-terminal-workspace style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: SP.sm }}>
      {/* 默认只保留会话切换和两个低频工具入口，让 PTY 成为首屏主体。 */}
      <div style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 6, minHeight: 28 }}>
        <div className="noscrollbar" role="tablist" aria-label="PowerShell 会话" style={{ minWidth: 0, flex: 1, display: 'flex', alignItems: 'center', gap: 5, overflowX: 'auto' }}>
          {tabs.map((t) => {
            const sel = t.id === active
            return (
              <button
                 key={t.id}
                 data-terminal-session-id={t.id}
                type="button"
                role="tab"
                aria-selected={sel}
                onClick={() => { onKeyboardActivity?.(); setActive(t.id) }}
                onDoubleClick={() => setRenaming(t.id)}
                className="hv"
                style={{ appearance: 'none', border: sel ? `0.5px solid ${accent(0.7, 0.35)}` : '0.5px solid transparent', flex: 'none', display: 'flex', alignItems: 'center', gap: 5, height: 28, padding: '0 9px', borderRadius: R.sm, cursor: 'pointer', transition: transition('background, border-color'), background: sel ? semBg(accent(), 0.16) : fill(1), color: sel ? ink(1) : ink(2), fontFamily: 'inherit' }}
              >
                <TerminalIcon size={11} strokeWidth={2} style={{ color: sel ? accent() : ink(3), flex: 'none' }} />
                {renaming === t.id ? (
                  <input autoFocus defaultValue={t.name} onClick={(e) => e.stopPropagation()} onBlur={(e) => { const v = e.target.value.trim(); setTabs((l) => l.map((x) => x.id === t.id ? { ...x, name: v || x.name } : x)); setRenaming(null) }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setRenaming(null) }} style={{ width: 78, background: 'rgba(0,0,0,.35)', border: `0.5px solid ${accent(0.7, 0.35)}`, borderRadius: 5, outline: 'none', color: ink(1), fontSize: 10.5, padding: '1px 5px', fontFamily: 'inherit' }} />
                ) : <span title={t.cwd ? `${t.cwd}\n双击重命名` : '双击重命名'} style={{ fontSize: 11, fontWeight: 650, whiteSpace: 'nowrap' }}>{t.name}</span>}
                {!!t.commandCount && <span title="本会话执行命令数" style={{ ...text.faint(), fontSize: 9.5, fontVariantNumeric: 'tabular-nums' }}>{t.commandCount}</span>}
                {broadcast && <span data-broadcast-badge title="广播输入开启：主会话输入会回显到本会话" style={{ width: 12, height: 12, flex: 'none', display: 'grid', placeItems: 'center' }}><Radio size={9} strokeWidth={2.5} color={sem.warn} /></span>}
                <X size={10} strokeWidth={2} className="hv" onClick={(e) => { e.stopPropagation(); closeTab(t.id) }} style={{ color: ink(3), cursor: 'pointer', flex: 'none' }} aria-label="关闭标签（结束该会话及其 console 内子进程）" />
              </button>
            )
          })}
          <IconButton icon={Plus} onClick={addTab} title="新建终端标签（Ctrl+Shift+T）" size={27} style={{ flex: 'none' }} />
        </div>
        <IconButton icon={TerminalIcon} title="命令工具、历史与收藏" size={27} active={workspacePanel === 'tools'} onClick={() => setWorkspacePanel((value) => value === 'tools' ? null : 'tools')} />
        {liveAgents.length > 0 && <Button sm variant={workspacePanel === 'agents' ? 'tinted' : 'ghost'} icon={Bot} onClick={() => setWorkspacePanel((value) => value === 'agents' ? null : 'agents')} title="查看正在运行的 Agent">{liveAgents.length}</Button>}

        {workspacePanel && (
          <motion.div
            data-solid
            variants={overlayPop}
            initial="initial"
            animate="animate"
            style={{ position: 'absolute', top: 34, left: 0, right: 0, zIndex: 40, maxHeight: tall ? 480 : 360, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: SP.sm, padding: SP.md, borderRadius: R.lg, ...surface.overlay(), border: `0.5px solid ${hairline(0.12)}`, boxShadow: '0 18px 45px rgba(0,0,0,.5)' }}
            className="ai-scroll"
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              {workspacePanel === 'tools' ? <TerminalIcon size={13} color={accentText()} /> : <Bot size={13} color={sem.run} />}
              <span style={text.subtitle()}>{workspacePanel === 'tools' ? 'PowerShell 工具' : '活跃 Agent 会话'}</span>
              {workspacePanel === 'tools' && <span style={{ ...text.faint(), fontSize: 9 }}>{tabs.length} 会话 · {history.length} 命令 · {favorites.length} 收藏</span>}
              {workspacePanel === 'agents' && <Badge color={sem.run}>{liveAgents.length}</Badge>}
              <span style={{ flex: 1 }} />
              <IconButton icon={X} title="关闭面板" size={25} onClick={() => setWorkspacePanel(null)} />
            </div>

            {pendingCommand && <div data-terminal-danger-gate style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: 8, borderRadius: R.md, background: semBg(sem.danger, 0.14), color: sem.danger }}>
              <ShieldAlert size={14} style={{ flex: 'none', marginTop: 2 }} />
              <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ fontSize: 10.5, fontWeight: 700 }}>{pendingCommand.reason}</div>
                <div title={pendingCommand.command} style={{ ...text.mono(9), color: ink(2), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{pendingCommand.command}</div>
                {/* R8-4 最近输出尾 3 行：审批时不用切屏回看现场 */}
                {!!pendingCommand.context?.length && <div data-approval-context style={{ display: 'flex', flexDirection: 'column', gap: 1, padding: '4px 7px', borderRadius: R.sm, background: 'rgba(0,0,0,.3)' }}>
                  <span style={{ ...text.faint(), fontSize: 8.5, fontWeight: 700 }}>最近输出（末 {pendingCommand.context.length} 行）</span>
                  {pendingCommand.context.map((line, i) => <div key={i} title={line} style={{ ...text.mono(9), color: ink(2), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{line.slice(0, 160)}</div>)}
                </div>}
              </div>
              <Button sm onClick={() => setPendingCommand(null)}>取消</Button>
              <Button sm variant="danger" onClick={() => { const entry = pendingCommand; setPendingCommand(null); entry && executeCommand(entry.command, entry.sessionId) }}>确认运行</Button>
            </div>}

            {workspacePanel === 'tools' ? <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <Input value={cwdDraft} onChange={setCwdDraft} onKeyDown={(e) => { if (e.key === 'Enter') changeDirectory() }} placeholder={activeTab?.cwd || '输入项目路径，例如 E:\\work\\repo'} ariaLabel="切换工作目录：输入路径后回车" icon={Folder} style={{ flex: 1, minWidth: 0 }} />
                <Button sm icon={CornerDownRight} onClick={changeDirectory} disabled={!cwdDraft.trim()} title="切换 PowerShell 当前目录">切换</Button>
                <IconButton icon={FolderOpen} onClick={() => { void chooseDirectory() }} title="选择并切换 PowerShell 工作目录" size={28} />
              </div>
              <div className="noscrollbar" style={{ overflowX: 'auto' }}>
                <Segmented options={[
                  { key: 'commands' as const, label: '命令', icon: TerminalIcon },
                  { key: 'prompts' as const, label: `提示词库 ${commandPrompts.length}`, icon: Wand2 },
                  { key: 'shortcuts' as const, label: '从快捷发送', icon: Play },
                  { key: 'history' as const, label: `历史 ${history.length}`, icon: History },
                  { key: 'favorites' as const, label: `收藏 ${favorites.length}`, icon: Star },
                  { key: 'workspaces' as const, label: '工作区', icon: FolderOpen },
                  { key: 'tasks' as const, label: '项目任务', icon: ListChecks },
                  { key: 'output' as const, label: '输出摘要', icon: Clipboard },
                  { key: 'ai' as const, label: 'AI', icon: Sparkles },
                  { key: 'settings' as const, label: '设置', icon: Settings2 }
                ]} value={toolView} onChange={setToolView} />
              </div>

              {toolView === 'commands' && <>
                <Segmented options={(['项目', 'Git', 'Node', '系统'] as TerminalCommandGroup[]).map((group) => ({ key: group, label: group }))} value={commandGroup} onChange={setCommandGroup} />
                <div className="noscrollbar" style={{ display: 'flex', gap: 6, overflowX: 'auto' }}>{groupCommands.map((preset) => <Chip key={preset.id} icon={Play} onClick={() => runCommand(preset.command)} title={`${preset.description}\n${preset.command}`} style={{ flex: 'none' }}>{preset.label}</Chip>)}</div>
                <div style={text.faint()}>提示词资产层的命令类条目在「提示词库」视图直发；快捷命令面板 Ctrl+Shift+K；库直发 Ctrl+Shift+P</div>
              </>}

              {/* R4 提示词库直发：命令类条目点选即发送到当前会话 PTY；含 {{var}} 的走轻量填槽 */}
              {toolView === 'prompts' && <>
                <Input value={promptFilter} onChange={setPromptFilter} icon={Search} placeholder="按标题、命令或标签过滤命令提示词" ariaLabel="过滤提示词库" style={{ flex: 1, minWidth: 0 }} />
                <div className="ai-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 3, maxHeight: 220, overflowY: 'auto' }}>
                  {filteredCommandPrompts.length === 0 && <span style={text.faint()}>还没有命令类提示词——在块动作条点「存提示词」，或在提示词分区新建（kind=命令）</span>}
                  {filteredCommandPrompts.map((p) => {
                    const vars = extractVars(p.body)
                    const filling = promptFill?.id === p.id
                    return (
                      <div key={p.id} data-terminal-prompt-item={p.id} style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '5px 7px', borderRadius: R.sm, background: filling ? semBg(accent(), 0.1) : fill(1) }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 7, minHeight: 26 }}>
                          <span data-terminal-prompt-row title={p.body} onClick={() => setPromptFill(filling ? null : (vars.length ? { id: p.id, values: Object.fromEntries(vars.map((name) => [name, p.vars?.find((v) => v.name === name)?.defaultValue || ''])) } : null))} style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                            <span style={{ fontSize: 10.5, fontWeight: 650, color: ink(1), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.title || '未命名'}</span>
                            {vars.length > 0 && <Badge color="purple">{'{{}}'}{vars.length}</Badge>}
                            <span style={{ ...text.mono(9), color: ink(3), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.body.split('\n')[0]}</span>
                          </span>
                          {vars.length > 0
                            ? <Button sm variant={filling ? 'tinted' : 'ghost'} icon={Wand2} onClick={() => setPromptFill(filling ? null : { id: p.id, values: Object.fromEntries(vars.map((name) => [name, p.vars?.find((v) => v.name === name)?.defaultValue || ''])) })}>填槽</Button>
                            : <Button sm icon={Play} onClick={() => runCommand(p.body)}>发送</Button>}
                        </div>
                        {/* 变量填槽（轻量）：逐变量一行输入 + 默认值占位；发送 = fillTemplate 后写入 PTY */}
                        {filling && vars.length > 0 && (
                          <div data-prompt-fill style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: 6, borderRadius: R.sm, background: fill(2) }}>
                            {vars.map((name) => (
                              <div key={name} data-prompt-var style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                <span style={{ ...text.mono(10), width: 96, flex: 'none', color: ink(2), overflow: 'hidden', textOverflow: 'ellipsis' }}>{'{{'}{name}{'}}'}</span>
                                <Input value={promptFill.values[name] || ''} onChange={(value) => setPromptFill((cur) => cur && { ...cur, values: { ...cur.values, [name]: value } })} placeholder={p.vars?.find((v) => v.name === name)?.defaultValue || '填入该变量…'} style={{ flex: 1, minWidth: 0 }} />
                              </div>
                            ))}
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <Button sm variant="primary" icon={Play} onClick={() => { const values = promptFill?.values || {}; runCommand(fillTemplate(p.body, values)); setPromptFill(null) }}>填槽发送</Button>
                              <Button sm variant="ghost" onClick={() => setPromptFill(null)}>取消</Button>
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              </>}

              {/* R4 快捷分区工作流终端直发（终端侧）：列出含脚本步骤的工作流，点选把脚本步骤顺序发送到当前会话 */}
              {toolView === 'shortcuts' && <>
                <div style={text.faint()}>快捷分区的工作流可在卡片上点「在终端执行」直达这里；也可在本列表点选，把脚本步骤按顺序发送到当前会话执行</div>
                <div className="ai-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 3, maxHeight: 200, overflowY: 'auto' }}>
                  {(shortcuts || []).filter((def) => def.steps.some((step) => step.kind === 'shell')).slice(0, 30).map((def) => {
                    const cmds = def.steps.filter((step) => step.kind === 'shell').map((step) => (step.kind === 'shell' ? step.cmd.trim() : '')).filter(Boolean).map((cmd) => cmd.replace(/\r?\n/g, '; '))
                    const joined = cmds.join(' ; ')
                    return (
                      <div key={def.id} data-terminal-shortcut-row title={joined} style={{ display: 'flex', alignItems: 'center', gap: 7, minHeight: 30, padding: '4px 7px', borderRadius: R.sm, background: fill(1) }}>
                        <span style={{ flex: 'none', fontSize: 12 }}>{def.icon}</span>
                        <span style={{ flex: 'none', fontSize: 10.5, fontWeight: 650, color: ink(1), whiteSpace: 'nowrap' }}>{def.name}</span>
                        <span style={{ flex: 1, minWidth: 0, ...text.mono(9), color: ink(3), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{joined}</span>
                        <Button sm icon={Play} onClick={() => runCommand(joined)}>发送</Button>
                      </div>
                    )
                  })}
                  {!(shortcuts || []).some((def) => def.steps.some((step) => step.kind === 'shell')) && <span style={text.faint()}>还没有含脚本步骤的工作流</span>}
                </div>
              </>}

              {toolView === 'history' && <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Input value={historyQuery} onChange={setHistoryQuery} onKeyDown={(e) => { if (e.key === 'Enter' && filteredHistory[0]) { runCommand(filteredHistory[0].command); setHistoryQuery('') } }} icon={Search} placeholder="按命令、目录或会话检索历史（Enter 重发第一条）" ariaLabel="检索命令历史" style={{ flex: 1, minWidth: 0 }} />
                  <Button sm variant={historyManage ? 'tinted' : 'ghost'} icon={ListChecks} onClick={() => (historyManage ? exitHistoryManage() : setHistoryManage(true))} disabled={!history.length && !historyManage} title={historyManage ? '退出批量管理' : '按会话分组批量删除历史'}>{historyManage ? '完成' : '管理'}</Button>
                </div>
                {historyConfirm && <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 8, borderRadius: R.md, background: semBg(sem.danger, 0.14), color: sem.danger }}>
                  <Trash2 size={14} style={{ flex: 'none' }} />
                  <span style={{ flex: 1, minWidth: 0, fontSize: FS.small, fontWeight: 700 }}>{historyConfirm.label}</span>
                  <Button sm onClick={() => setHistoryConfirm(null)}>取消</Button>
                  <Button sm variant="danger" onClick={() => removeHistory(historyConfirm.ids)}>确认删除</Button>
                </div>}
                <div className="ai-scroll" data-history-manage={historyManage ? 'true' : undefined} style={{ display: 'flex', flexDirection: 'column', gap: 3, maxHeight: historyManage ? 240 : 180, overflowY: 'auto' }}>
                  {filteredHistory.length === 0 && <span style={text.faint()}>没有匹配的命令记录</span>}
                  {historyManage ? historyGroups.map((group) => {
                    const groupIds = group.entries.map((entry) => entry.id)
                    const groupAllSelected = groupIds.every((id) => historySelected.includes(id))
                    return <div key={group.key} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '1px 4px' }}>
                        <span title={`会话：${group.sessionName}`} style={{ flex: 1, minWidth: 0, ...text.dim(), color: ink(2), fontSize: 9.5, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{group.sessionName} · {group.entries.length} 条</span>
                        <span className="hv" onClick={() => toggleHistoryGroup(groupIds)} style={{ ...text.faint(), fontSize: 9, color: accentText(), cursor: 'pointer' }}>{groupAllSelected ? '取消本组' : '全选本组'}</span>
                        <span className="hv" onClick={() => setHistoryConfirm({ ids: groupIds, label: `删除「${group.sessionName}」的 ${group.entries.length} 条历史？` })} style={{ ...text.faint(), fontSize: 9, color: sem.danger, cursor: 'pointer' }}>删除本组</span>
                      </div>
                      {group.entries.map((entry) => {
                        const selected = historySelected.includes(entry.id)
                        return <div key={entry.id} data-history-row="true" onClick={() => setHistorySelected((current) => current.includes(entry.id) ? current.filter((id) => id !== entry.id) : [...current, entry.id])} style={{ display: 'flex', alignItems: 'center', gap: 7, minHeight: 30, padding: '3px 7px', borderRadius: R.sm, background: selected ? semBg(accent(), 0.14) : fill(1), cursor: 'pointer' }}>
                          <span style={{ width: 16, height: 16, flex: 'none', display: 'grid', placeItems: 'center', borderRadius: 5, background: selected ? accent() : fill(3), color: 'oklch(.18 0 0)' }}>{selected && <Check size={9} strokeWidth={3.5} />}</span>
                          <span title={`${entry.cwd || entry.sessionName}\n${entry.command}`} style={{ flex: 1, minWidth: 0, ...text.mono(10), color: ink(1), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.command}</span>
                          {entry.durationMs !== undefined && <span style={{ ...text.faint(), fontSize: 9 }}>{entry.durationMs < 1000 ? `${entry.durationMs}ms` : `${(entry.durationMs / 1000).toFixed(1)}s`}</span>}
                        </div>
                      })}
                    </div>
                  }) : filteredHistory.slice(0, 80).map((entry) => <div key={entry.id} style={{ display: 'flex', alignItems: 'center', gap: 7, minHeight: 30, padding: '3px 7px', borderRadius: R.sm, background: fill(1) }}>
                    <span style={{ width: 6, height: 6, borderRadius: 999, background: entry.exitCode === undefined ? ink(3) : entry.exitCode === 0 ? sem.calm : sem.danger, flex: 'none' }} />
                    <span onClick={() => runCommand(entry.command)} title={`${entry.cwd || entry.sessionName}\n${entry.command}`} style={{ flex: 1, minWidth: 0, ...text.mono(10), color: ink(1), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', cursor: 'pointer' }}>{entry.command}</span>
                    {entry.durationMs !== undefined && <span style={{ ...text.faint(), fontSize: 9 }}>{entry.durationMs < 1000 ? `${entry.durationMs}ms` : `${(entry.durationMs / 1000).toFixed(1)}s`}</span>}
                    <IconButton icon={Star} size={23} active={favorites.includes(entry.command)} color={sem.warn} onClick={() => toggleFavorite(entry.command)} title="收藏命令" />
                  </div>)}
                </div>
                {historyManage && <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ ...text.faint(), fontSize: 9 }}>已选 {historySelected.length} / {filteredHistory.length}</span>
                  <span style={{ flex: 1 }} />
                  <Button sm onClick={() => setHistorySelected(filteredHistory.map((entry) => entry.id))} disabled={!filteredHistory.length || filteredHistory.every((entry) => historySelected.includes(entry.id))}>全选筛选</Button>
                  <Button sm onClick={() => setHistorySelected([])} disabled={!historySelected.length}>取消选择</Button>
                  <Button sm variant="danger" icon={Trash2} onClick={() => setHistoryConfirm({ ids: historySelected, label: `删除选中的 ${historySelected.length} 条历史？` })} disabled={!historySelected.length}>删除</Button>
                </div>}
              </>}

              {toolView === 'favorites' && <div className="ai-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 180, overflowY: 'auto' }}>
                {favorites.length === 0 && <span style={text.faint()}>从命令历史或输入框收藏常用命令</span>}
                {favorites.map((command) => <div key={command} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 7px', borderRadius: R.sm, background: fill(1) }}><span style={{ flex: 1, minWidth: 0, ...text.mono(10), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{command}</span><Button sm icon={Play} onClick={() => runCommand(command)}>运行</Button><IconButton icon={ListChecks} size={24} onClick={() => addStartupTask(command)} title="设为启动任务" /><IconButton icon={Star} size={24} color={sem.warn} onClick={() => toggleFavorite(command)} title="取消收藏" /></div>)}
              </div>}

              {toolView === 'workspaces' && <>
                {/* R8-14 工作区目录收藏：收藏 cwd 列表，新会话快速选（点「打开」即以该目录新开会话） */}
                <div data-cwd-favorites style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                    <Star size={12} color={sem.warn} style={{ flex: 'none' }} />
                    <span style={{ ...text.dim(), fontSize: 10, fontWeight: 700 }}>收藏目录</span>
                    <span style={text.faint()}>新会话快速选 · 已收录仓库经单向同步出现在下方分组里</span>
                    <span style={{ flex: 1 }} />
                    <Button sm icon={Star} disabled={!activeTab?.cwd} onClick={() => setWorkspaceSettings((value) => ({ ...value, cwdFavorites: toggleTerminalCwdFavorite(value.cwdFavorites || [], activeTab?.cwd) }))} title={activeTab?.cwd ? `收藏当前目录：${activeTab.cwd}` : '当前会话没有目录'}>收藏当前目录</Button>
                  </div>
                  {(workspaceSettings.cwdFavorites || []).length === 0 && <span style={text.faint()}>还没有收藏目录——收藏常用项目根目录，开新会话免输路径</span>}
                  {(workspaceSettings.cwdFavorites || []).map((favPath) => <div key={favPath} data-terminal-cwd-fav-row style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '5px 7px', borderRadius: R.sm, background: fill(1) }}>
                    <Star size={12} color={sem.warn} style={{ flex: 'none' }} />
                    <div style={{ flex: 1, minWidth: 0 }}><div style={{ ...text.dim(), color: ink(1) }}>{favPath.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).at(-1) || favPath}</div><div title={favPath} style={{ ...text.mono(9), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{favPath}</div></div>
                    <Button sm icon={RotateCcw} onClick={() => openWorkspace(favPath)}>打开</Button>
                    <IconButton icon={X} color={sem.danger} size={24} onClick={() => setWorkspaceSettings((value) => ({ ...value, cwdFavorites: toggleTerminalCwdFavorite(value.cwdFavorites || [], favPath) }))} title="取消收藏" />
                  </div>)}
                </div>
                <div className="ai-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 200, overflowY: 'auto' }}>
                {workspaceGroups.length === 0 && <span style={text.faint()}>切换过的项目目录会自动形成工作区</span>}
                {[...workspaceGroups].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.lastOpenedAt - a.lastOpenedAt).map((group) => <div key={group.id} style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '5px 7px', borderRadius: R.sm, background: fill(1) }}>
                  <Folder size={12} color={group.pinned ? sem.warn : accent()} />
                  <div style={{ flex: 1, minWidth: 0 }}><div style={{ ...text.dim(), color: ink(1) }}>{group.name}</div><div title={group.cwd} style={{ ...text.mono(9), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{group.cwd}</div></div>
                  <IconButton icon={Pin} active={group.pinned} color={sem.warn} size={24} onClick={() => setWorkspaceGroups((groups) => groups.map((item) => item.id === group.id ? { ...item, pinned: !item.pinned } : item))} title="固定工作区" />
                  <Button sm icon={RotateCcw} onClick={() => openWorkspace(group.cwd, group.name)}>打开</Button>
                </div>)}
                </div>
              </>}

              {toolView === 'tasks' && <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}><Button sm icon={RefreshCw} onClick={() => { void inspectProject() }} disabled={!activeTab?.cwd || inspectionBusy}>{inspectionBusy ? '扫描中' : '扫描项目任务'}</Button><span style={text.faint()}>{inspection?.ok ? `${inspection.kind.join(' / ')} · ${inspection.tasks.length} 个任务` : inspection?.error || '读取 package、VS Code、Make、Python、Rust 与 .NET 入口'}</span></div>
                {inspection?.ok && <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>{inspection.checks.map((check) => <Chip key={check.label} color={check.status === 'ok' ? sem.calm : check.status === 'warn' ? sem.warn : accent()} title={check.detail}>{check.label}</Chip>)}</div>}
                <div className="ai-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 145, overflowY: 'auto' }}>
                  {inspection?.tasks.map((task) => <div key={task.id} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 7px', borderRadius: R.sm, background: fill(1) }}><span style={{ flex: 1, minWidth: 0 }}><b style={{ fontSize: 10.5 }}>{task.label}</b><span style={{ marginLeft: 7, ...text.mono(9) }}>{task.command}</span></span><IconButton icon={Plus} size={24} onClick={() => addStartupTask(task.command, task.label)} title="加入启动任务" /><Button sm icon={Play} onClick={() => runCommand(task.command)}>运行</Button></div>)}
                  {startupTasks.map((task) => <div key={task.id} style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '4px 7px', borderRadius: R.sm, background: semBg(accent(), 0.08) }}><Switch on={task.enabled} onChange={(on) => setStartupTasks((tasks) => tasks.map((item) => item.id === task.id ? { ...item, enabled: on } : item))} label="启用该启动任务" /><span title={task.command} style={{ flex: 1, minWidth: 0, ...text.dim(), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>启动：{task.label}</span><IconButton icon={Trash2} color={sem.danger} size={23} onClick={() => setStartupTasks((tasks) => tasks.filter((item) => item.id !== task.id))} title="删除启动任务" /></div>)}
                </div>
              </>}

              {toolView === 'output' && <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}><Badge color={sem.calm}>{outputSummary.originalLines} → {outputSummary.visibleLines} 行</Badge><span style={text.faint()}>连续重复行与多余空行已折叠；原始终端内容不变</span><span style={{ flex: 1 }} /><Button sm icon={ArrowDownToLine} onClick={() => exportSession('md')} title="本会话全部完成块按 命令/输出 结构化导出为 Markdown">导出会话 .md</Button><Button sm icon={ArrowDownToLine} onClick={() => exportSession('txt')} title="本会话全部完成块结构化导出为纯文本">.txt</Button><Button sm icon={Clipboard} onClick={() => island.clipWriteText(outputSummary.text)} disabled={!outputSummary.text}>复制摘要</Button></div>
                <pre className="ai-scroll" style={{ margin: 0, minHeight: 100, maxHeight: 190, overflow: 'auto', padding: 9, borderRadius: R.md, background: fill(1), color: ink(1), fontFamily: MONO, fontSize: 9.5, lineHeight: 1.55, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{outputSummary.text || '当前会话还没有可摘要的输出'}</pre>
              </>}

              {toolView === 'ai' && <>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}><Button sm variant={aiMode === 'diagnose' ? 'tinted' : 'ghost'} icon={Gauge} onClick={() => { void runAi('diagnose') }} disabled={aiBusy}>诊断当前现场</Button><Button sm variant={aiMode === 'handoff' ? 'tinted' : 'ghost'} icon={Clipboard} onClick={() => { void runAi('handoff') }} disabled={aiBusy}>生成交接摘要</Button><Button sm variant={aiMode === 'next' ? 'tinted' : 'ghost'} icon={Wand2} onClick={() => { void runAi('next') }} disabled={aiBusy}>规划下一步</Button></div>
                <div className="ai-scroll" style={{ minHeight: 95, maxHeight: 180, overflowY: 'auto', padding: 9, borderRadius: R.md, background: fill(1), ...text.dim(), color: aiResult ? ink(1) : ink(3), whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>{aiBusy ? '正在基于当前目录、最近命令和输出分析…' : aiResult || 'AI 只读取当前会话上下文，不会自动执行建议命令。'}</div>
                {aiResult && <div style={{ display: 'flex', gap: 6 }}><Button sm icon={Clipboard} onClick={() => island.clipWriteText(aiResult)}>复制结果</Button>{aiMode === 'handoff' && <Button sm icon={CheckCircle2} onClick={() => setTabs((list) => list.map((tab) => tab.id === active ? { ...tab, handoff: aiResult } : tab))}>保存到会话</Button>}</div>}
              </>}

              {toolView === 'settings' && <>
                {/* ===== R5 外观（即时生效并全部持久化）===== */}
                <div data-appearance-section style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '8px 10px', borderRadius: R.md, background: fill(1) }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                    <span style={{ ...text.dim(), fontSize: 10, fontWeight: 700 }}>外观</span>
                    <span style={text.faint()}>即时生效 · 全部持久化</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ width: 96, flex: 'none', ...text.dim() }}>配色预设</span>
                    <div className="noscrollbar" style={{ display: 'flex', gap: 5, overflowX: 'auto' }}>
                      {TERMINAL_THEME_PRESETS.map((preset) => (
                        <span key={preset.id} data-terminal-preset={preset.id}>
                          <Chip active={appearance.preset === preset.id && !appearance.followIslandTheme} onClick={() => changePreset(preset.id)} title={preset.desc}>{preset.label}</Chip>
                        </span>
                      ))}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span data-terminal-follow-theme style={{ display: 'inline-flex' }}><Switch on={appearance.followIslandTheme} onChange={(followIslandTheme) => patchAppearance({ followIslandTheme })} label="跟随岛主题配色" /></span><span style={{ ...text.dim(), color: ink(1) }}>跟随岛主题</span><span style={text.faint()}>背景/前景/光标从 --th 色相派生；换主题实时跟随（ANSI 16 色保持所选预设）</span></div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ width: 96, flex: 'none', ...text.dim() }}>背景淡色</span>
                    <div data-terminal-bgopacity role="group" aria-label="背景不透明度档位"><Segmented options={[{ key: '1', label: '100%' }, { key: '0.95', label: '95%' }, { key: '0.9', label: '90%' }, { key: '0.85', label: '85%' }]} value={String(appearance.bgOpacity)} onChange={(value) => patchAppearance({ bgOpacity: Number(value) })} /></div>
                    <span style={text.faint()}>只调背景不透明度，内容不受影响</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span data-terminal-mincontrast style={{ display: 'inline-flex' }}><Switch on={appearance.minContrast} onChange={(minContrast) => patchAppearance({ minContrast })} label="强制最小对比度 4.5:1" /></span><span style={{ ...text.dim(), color: ink(1) }}>最小对比度 4.5:1</span><span data-terminal-contrast-info style={text.faint()}>{contrastInfo ? (contrastInfo.adjusted ? `前景已自动调整 · 实测 ${contrastInfo.contrast}:1` : `实测 ${contrastInfo.contrast}:1 · 无需调整`) : '开启时前景自动向满足 4.5:1 方向调整'}</span></div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span data-terminal-brightbold style={{ display: 'inline-flex' }}><Switch on={appearance.brightBold} onChange={(brightBold) => patchAppearance({ brightBold })} label="亮色加粗" /></span><span style={{ ...text.dim(), color: ink(1) }}>亮色加粗</span><span style={text.faint()}>粗体用 ANSI 亮色渲染</span></div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ width: 96, flex: 'none', ...text.dim() }}>光标</span>
                    <div data-terminal-cursorstyle role="group" aria-label="光标样式"><Segmented options={[{ key: 'block', label: '块' }, { key: 'bar', label: '竖线' }, { key: 'underline', label: '下划线' }]} value={appearance.cursorStyle} onChange={(cursorStyle) => patchAppearance({ cursorStyle })} /></div>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><span data-terminal-cursorblink style={{ display: 'inline-flex' }}><Switch on={appearance.cursorBlink} onChange={(cursorBlink) => patchAppearance({ cursorBlink })} label="光标闪烁" /></span><span style={{ ...text.dim(), color: ink(1) }}>闪烁</span></span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span style={{ width: 96, flex: 'none', ...text.dim() }}>字体族</span><span data-terminal-fontfamily style={{ display: 'flex', flex: 1, minWidth: 160 }}><Input value={appearance.fontFamily} onChange={(fontFamily) => patchAppearance({ fontFamily })} placeholder="Cascadia Code / Consolas…" style={{ flex: 1, minWidth: 0 }} /></span></div>
                  <div style={{ display: 'grid', gridTemplateColumns: '96px 1fr auto auto', alignItems: 'center', gap: 8 }}>
                    <span style={text.dim()}>字号默认</span>
                    <Slider min={10} max={20} step={0.5} value={appearance.fontSize} onChange={(fontSize) => patchAppearance({ fontSize })} label="默认字号" />
                    <span data-terminal-fontsize-label style={{ ...text.num(10), width: 40, textAlign: 'right' }}>{appearance.fontSize}px</span>
                    <span style={{ display: 'flex', gap: 2 }}>
                      <IconButton icon={ChevronDown} size={24} title="字号 −0.5" onClick={() => patchAppearance({ fontSize: Math.max(10, appearance.fontSize - 0.5) })} />
                      <IconButton icon={ChevronUp} size={24} title="字号 +0.5" onClick={() => patchAppearance({ fontSize: Math.min(20, appearance.fontSize + 0.5) })} />
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ width: 96, flex: 'none', ...text.dim() }}>回滚行数</span>
                    <div data-terminal-scrollback role="group" aria-label="回滚缓冲行数档位"><Segmented options={[{ key: '8000', label: '8k' }, { key: '16000', label: '16k' }, { key: '32000', label: '32k' }, { key: '50000', label: '50k' }]} value={String(appearance.scrollback)} onChange={(value) => patchAppearance({ scrollback: Number(value) })} /></div>
                    <span style={text.faint()}>新会话生效；现有会话即时应用</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ width: 96, flex: 'none', ...text.dim() }}>交互开关</span>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}><span data-terminal-selcopy-setting style={{ display: 'inline-flex' }}><Switch on={appearance.selCopy} onChange={(selCopy) => patchAppearance({ selCopy })} label="选区松开即自动复制" /></span><span style={{ ...text.dim(), color: ink(1) }}>选区复制</span></span>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}><span data-terminal-wrap-default style={{ display: 'inline-flex' }}><Switch on={appearance.wrap} onChange={(wrap) => patchAppearance({ wrap })} label="宽输出默认折行" /></span><span style={{ ...text.dim(), color: ink(1) }}>折行默认</span></span>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}><span data-terminal-blocks-setting style={{ display: 'inline-flex' }}><Switch on={appearance.blocks} onChange={(blocks) => patchAppearance({ blocks })} label="命令分块" /></span><span style={{ ...text.dim(), color: ink(1) }}>命令分块</span></span>
                    <span style={text.faint()}>折行默认对新会话生效；状态栏开关按会话切换</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ width: 96, flex: 'none', ...text.dim() }}>空闲挂起</span>
                    <div data-terminal-idlesuspend role="group" aria-label="空闲挂起档位"><Segmented options={TERMINAL_IDLE_SUSPEND_OPTIONS.map((option) => ({ key: String(option.value), label: option.label }))} value={String(workspaceSettings.idleSuspendMin)} onChange={(value) => setWorkspaceSettings((current) => ({ ...current, idleSuspendMin: Number(value) }))} /></div>
                    <span style={text.faint()}>会话空闲超时自动挂起 PTY 释放资源（回车重连）；命令运行中绝不挂起</span>
                  </div>
                  {/* ===== R7 危险命令自定义拦截表：命中（内置识别或下表任一模式）→ 必须经确认弹窗才执行 ===== */}
                  <div data-danger-patterns-section style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 10px', borderRadius: R.md, background: semBg(sem.warn, 0.06), border: `0.5px solid ${semBg(sem.warn, 0.18)}` }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                      <ShieldAlert size={12} color={sem.warn} style={{ flex: 'none' }} />
                      <span style={{ ...text.dim(), fontSize: 10, fontWeight: 700 }}>危险命令拦截表</span>
                      <span style={text.faint()}>命中（含内置识别）必须确认；支持 * / ? 通配，点击下方模式删除</span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                      <span style={{ width: 96, flex: 'none', ...text.dim() }}>添加模式</span>
                      <span data-danger-pattern-input style={{ display: 'flex', flex: 1, minWidth: 160 }}><Input value={dangerDraft} onChange={setDangerDraft} placeholder="如 format * · rm -rf · git push --force" style={{ flex: 1, minWidth: 0 }} onKeyDown={(e) => { if (e.key === 'Enter') addDangerPattern() }} /></span>
                      <Button sm icon={Plus} onClick={addDangerPattern} disabled={!dangerDraft.trim()}>添加</Button>
                    </div>
                    {(workspaceSettings.dangerPatterns || []).length > 0 && <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                      {(workspaceSettings.dangerPatterns || []).map((pattern) => (
                        <Chip key={pattern} onClick={() => setWorkspaceSettings((value) => ({ ...value, dangerPatterns: (value.dangerPatterns || []).filter((item) => item !== pattern) }))} title="点击移除此模式">{pattern}</Chip>
                      ))}
                    </div>}
                  </div>
                  {/* ===== R8-11 命令别名：alias → 完整命令；面板/快捷发送前展开（危险命令闸按展开后判定）===== */}
                  <div data-alias-section style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 10px', borderRadius: R.md, background: semBg(sem.calm, 0.06), border: `0.5px solid ${semBg(sem.calm, 0.18)}` }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                      <CornerDownRight size={12} color={sem.calm} style={{ flex: 'none' }} />
                      <span style={{ ...text.dim(), fontSize: 10, fontWeight: 700 }}>命令别名</span>
                      <span style={text.faint()}>alias → 完整命令；工具面板运行 / 快捷面板重发前自动展开，点击别名删除</span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                      <span style={{ width: 96, flex: 'none', ...text.dim() }}>别名</span>
                      <span data-alias-input style={{ display: 'inline-flex', width: 130 }}><Input value={aliasDraft.alias} onChange={(alias) => setAliasDraft((cur) => ({ ...cur, alias }))} placeholder="如 gs（单 token）" style={{ flex: 1, minWidth: 0 }} /></span>
                      <span style={{ flex: 'none', ...text.dim() }}>→</span>
                      <span data-alias-command-input style={{ display: 'flex', flex: 1, minWidth: 160 }}><Input value={aliasDraft.command} onChange={(command) => setAliasDraft((cur) => ({ ...cur, command }))} placeholder="完整命令，如 git status --short --branch" style={{ flex: 1, minWidth: 0 }} onKeyDown={(e) => { if (e.key === 'Enter' && aliasDraft.alias.trim() && aliasDraft.command.trim()) setWorkspaceSettings((value) => ({ ...value, aliases: normalizeTerminalAliases([...(value.aliases || []), { alias: aliasDraft.alias.trim(), command: aliasDraft.command.trim() }]) })) }} /></span>
                      <Button sm icon={Plus} disabled={!aliasDraft.alias.trim() || !aliasDraft.command.trim()} onClick={() => setWorkspaceSettings((value) => ({ ...value, aliases: normalizeTerminalAliases([...(value.aliases || []), { alias: aliasDraft.alias.trim(), command: aliasDraft.command.trim() }]) }))}>添加</Button>
                    </div>
                    {(workspaceSettings.aliases || []).length > 0 && <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                      {(workspaceSettings.aliases || []).map((entry) => (
                        <Chip key={entry.alias} onClick={() => setWorkspaceSettings((value) => ({ ...value, aliases: (value.aliases || []).filter((item) => item.alias !== entry.alias) }))} title={`${entry.alias} → ${entry.command}\n点击移除`}>{entry.alias} <span style={{ opacity: 0.7 }}>→ {entry.command.length > 34 ? `${entry.command.slice(0, 34)}…` : entry.command}</span></Chip>
                      ))}
                    </div>}
                  </div>
                  {/* ===== R8-12 用户自定义高亮词表：词 → 输出行旗标（复用 R3 错误旗标机制，颜色可选）===== */}
                  <div data-highlight-words-section style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 10px', borderRadius: R.md, background: semBg(accent(), 0.06), border: `0.5px solid ${semBg(accent(), 0.18)}` }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                      <Search size={12} color={accentText()} style={{ flex: 'none' }} />
                      <span style={{ ...text.dim(), fontSize: 10, fontWeight: 700 }}>自定义高亮词</span>
                      <span style={text.faint()}>块输出命中词的行加左缘旗标（与错误旗标同机制），点击词删除</span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                      <span style={{ width: 96, flex: 'none', ...text.dim() }}>添加词</span>
                      <span data-highlight-word-input style={{ display: 'inline-flex', width: 150 }}><Input value={highlightDraft.word} onChange={(word) => setHighlightDraft((cur) => ({ ...cur, word }))} placeholder="如 WARN / Deprecated" style={{ flex: 1, minWidth: 0 }} onKeyDown={(e) => { if (e.key === 'Enter' && highlightDraft.word.trim()) { setWorkspaceSettings((value) => ({ ...value, highlightWords: normalizeTerminalHighlightWords([...(value.highlightWords || []), { word: highlightDraft.word.trim(), ...(highlightDraft.color !== 'accent' ? { color: highlightDraft.color } : {}) }]) })) } } } /></span>
                      <span style={{ display: 'flex', gap: 3 }}>
                        {TERMINAL_HIGHLIGHT_COLOR_KEYS.map((key) => (
                          <span key={key} data-highlight-color={key}>
                            <Chip active={highlightDraft.color === key} onClick={() => setHighlightDraft((cur) => ({ ...cur, color: key }))} title={`旗标颜色：${key}`}>{key}</Chip>
                          </span>
                        ))}
                      </span>
                      <Button sm icon={Plus} disabled={!highlightDraft.word.trim()} onClick={() => setWorkspaceSettings((value) => ({ ...value, highlightWords: normalizeTerminalHighlightWords([...(value.highlightWords || []), { word: highlightDraft.word.trim(), ...(highlightDraft.color !== 'accent' ? { color: highlightDraft.color } : {}) }]) }))}>添加</Button>
                    </div>
                    {(workspaceSettings.highlightWords || []).length > 0 && <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                      {(workspaceSettings.highlightWords || []).map((entry) => (
                        <Chip key={entry.word} onClick={() => setWorkspaceSettings((value) => ({ ...value, highlightWords: (value.highlightWords || []).filter((item) => item.word !== entry.word) }))} title={`${entry.word}（${entry.color || 'accent'}）\n点击移除`}>{entry.word}<span style={{ opacity: 0.7 }}> · {entry.color || 'accent'}</span></Chip>
                      ))}
                    </div>}
                  </div>
                  <div style={text.faint()}>快捷键：冻结输出 Ctrl+Shift+G · 搜索 Ctrl+Shift+F · 字号缩放 Ctrl+滚轮 · 跳块 Alt+↑/↓ · 命令面板 Ctrl+Shift+K</div>
                </div>
                {/* ===== R5 会话默认（默认 Profile / 默认启动目录 / 新会话 ENV）===== */}
                <div data-session-default-section style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '8px 10px', borderRadius: R.md, background: fill(1) }}>
                  <div style={{ ...text.dim(), fontSize: 10, fontWeight: 700 }}>会话默认 · 新建会话时使用</div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ width: 96, flex: 'none', ...text.dim() }}>默认 Profile</span>
                    <div data-terminal-defaultprofile role="group" aria-label="默认 Shell 档位">
                      <Segmented
                        options={[
                          { key: 'powershell' as const, label: 'PowerShell' },
                          { key: 'pwsh' as const, label: 'PS 7' },
                          { key: 'cmd' as const, label: 'CMD' },
                          ...(shellsAvail.wsl ? [{ key: 'wsl' as const, label: 'WSL' }] : [])
                        ]}
                        value={workspaceSettings.defaultProfile}
                        onChange={(defaultProfile) => { setShellProfile(defaultProfile); setWorkspaceSettings((value) => ({ ...value, defaultProfile })) }}
                      />
                    </div>
                    {!shellsAvail.wsl && <span style={text.faint()}>本机未检出 WSL</span>}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ width: 96, flex: 'none', ...text.dim() }}>默认目录</span>
                    <span data-terminal-defaultcwd style={{ display: 'flex', flex: 1, minWidth: 160 }}><Input value={defaultCwdDraft} onChange={setDefaultCwdDraft} placeholder="新会话默认 cwd，如 E:\work\repo" style={{ flex: 1, minWidth: 0 }} onKeyDown={(e) => { if (e.key === 'Enter') { void checkDefaultCwd() } }} /></span>
                    <span data-terminal-defaultcwd-check><Button sm icon={FolderOpen} onClick={() => { void checkDefaultCwd() }} disabled={!defaultCwdDraft.trim()}>校验</Button></span>
                    {defaultCwdCheck !== '' && <span data-terminal-defaultcwd-status><Badge color={defaultCwdCheck === 'ok' ? sem.calm : defaultCwdCheck === 'checking' ? sem.run : sem.danger}>{defaultCwdCheck === 'ok' ? '目录存在' : defaultCwdCheck === 'checking' ? '校验中…' : '目录不存在'}</Badge></span>}
                    {!defaultCwdDraft.trim() && <span style={text.faint()}>留空 = 系统主目录</span>}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                    <span style={{ width: 96, flex: 'none', ...text.dim() }}>新会话 ENV</span>
                    <Input value={envName} onChange={setEnvName} placeholder="配置名称" ariaLabel="环境配置名称" style={{ width: 120 }} />
                    <span data-env-key-input style={{ display: 'inline-flex', width: 150 }}><Input value={envKey} onChange={setEnvKey} placeholder="变量名（如 API_KEY）" ariaLabel="环境变量名" style={{ flex: 1, minWidth: 0 }} /></span>
                    <Input type="password" value={envValue} onChange={setEnvValue} placeholder="变量值（任意内容）" ariaLabel="环境变量值（加密存储）" style={{ flex: 1, minWidth: 120 }} />
                    <Button sm icon={Plus} onClick={addEnvironmentVariable} disabled={!envCheck.ok || !envValue || !envValueCheck.ok}>添加</Button>
                  </div>
                  {!!envKey.trim() && <div data-terminal-envhint style={{ fontSize: 9.5, fontWeight: 600, color: envCheck.ok ? sem.calm : sem.danger }}>{envCheck.error || envCheck.hint || '变量名可用'}</div>}
                  {!!envValue && (envValueCheck.error || envValueCheck.hint) && <div data-terminal-envvalue-hint style={{ fontSize: 9.5, fontWeight: 600, color: envValueCheck.ok ? sem.warn : sem.danger }}>{envValueCheck.error || envValueCheck.hint}</div>}
                  {envProfiles.length > 0 && <div className="noscrollbar" style={{ display: 'flex', gap: 5, overflowX: 'auto' }}><Chip active={!selectedEnvProfile} onClick={() => setSelectedEnvProfile('')}>不注入</Chip>{envProfiles.map((profile) => <Chip key={profile.id} active={selectedEnvProfile === profile.id} onClick={() => { setSelectedEnvProfile(profile.id); setEnvName(profile.name) }} title={`${profile.variables.map((item) => item.key).join(', ')}\n由应用安全存储；系统支持时使用 Windows DPAPI`}>{profile.name} · {profile.variables.length}</Chip>)}</div>}
                  {selectedEnvProfile && <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>{envProfiles.find((profile) => profile.id === selectedEnvProfile)?.variables.map((variable) => <Chip key={variable.key} onClick={() => setEnvProfiles((profiles) => profiles.map((profile) => profile.id === selectedEnvProfile ? { ...profile, variables: profile.variables.filter((item) => item.key !== variable.key) } : profile))} title="点击移除此变量">{variable.key}=••••</Chip>)}<IconButton icon={Trash2} color={sem.danger} size={24} onClick={() => { setEnvProfiles((profiles) => profiles.filter((profile) => profile.id !== selectedEnvProfile)); setSelectedEnvProfile('') }} title="删除当前环境配置" /></div>}
                  <div style={text.faint()}>新会话预览：{workspaceSettings.defaultProfile} · {activeTab?.cwd || workspaceSettings.defaultCwd || '主目录'}{selectedEnvProfile ? ` · ENV ${envProfiles.find((profile) => profile.id === selectedEnvProfile)?.name || ''}` : ''}</div>
                </div>
                {/* ===== R5 设置导出 / 导入 ===== */}
                <div data-settings-transfer style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span data-settings-export><Button sm icon={ArrowDownToLine} onClick={exportSettings} title="导出外观、会话默认与项目偏好为 JSON（本模块无密钥，偏好全量导出）">导出设置</Button></span>
                  <span data-settings-import><Button sm icon={FolderOpen} onClick={() => { void importSettings() }} title="从剪贴板读取设置 JSON：先复制导出的文件内容，再点导入（形状校验失败会拒绝）">导入设置</Button></span>
                  {settingsNotice && <span data-settings-notice><Badge color={settingsNotice.startsWith('导入失败') ? sem.danger : sem.calm}>{settingsNotice}</Badge></span>}
                </div>
                {/* ===== 恢复与隐私（原有设置保持不变）===== */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span style={{ width: 100, ...text.dim() }}>启动恢复</span><div role="group" aria-label="启动恢复模式"><Segmented options={[{ key: 'prompt' as const, label: '询问' }, { key: 'auto' as const, label: '自动' }, { key: 'fresh' as const, label: '空白' }]} value={workspaceSettings.restoreMode} onChange={(restoreMode) => setWorkspaceSettings((value) => ({ ...value, restoreMode }))} /></div></div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><Switch on={workspaceSettings.captureOutput} onChange={(captureOutput) => setWorkspaceSettings((value) => ({ ...value, captureOutput }))} label="保存输出快照" /><span style={{ ...text.dim(), color: ink(1) }}>保存输出快照</span><span style={text.faint()}>默认关闭；开启后随终端现场加密保存</span></div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><Switch disabled={!workspaceSettings.captureOutput} on={workspaceSettings.redactOutput} onChange={(redactOutput) => setWorkspaceSettings((value) => ({ ...value, redactOutput }))} label="自动脱敏快照中的密钥" /><span style={{ ...text.dim(), color: ink(1) }}>自动脱敏</span><span style={text.faint()}>过滤常见 token、API Key、密码与 URL 密钥参数</span></div>
                <div style={{ display: 'grid', gridTemplateColumns: '100px 1fr 55px', alignItems: 'center', gap: 8 }}><span style={text.dim()}>快照保留</span><Slider min={1} max={30} value={workspaceSettings.retentionDays} onChange={(retentionDays) => setWorkspaceSettings((value) => ({ ...value, retentionDays }))} label="快照保留天数" /><span style={{ ...text.num(10), textAlign: 'right' }}>{workspaceSettings.retentionDays} 天</span></div>
                <div style={{ display: 'grid', gridTemplateColumns: '100px 1fr 55px', alignItems: 'center', gap: 8 }}><span style={text.dim()}>单会话上限</span><Slider min={5000} max={100000} step={5000} value={workspaceSettings.maxSnapshotChars} onChange={(maxSnapshotChars) => setWorkspaceSettings((value) => ({ ...value, maxSnapshotChars }))} label="单会话快照字符上限" /><span style={{ ...text.num(10), textAlign: 'right' }}>{Math.round(workspaceSettings.maxSnapshotChars / 1000)}k 字</span></div>
                <div style={{ display: 'flex', gap: 6 }}><Button sm icon={ArrowDownToLine} onClick={() => { void exportWorkspace() }} title="导出标签、目录、历史与任务；自动排除输出内容和环境变量值">导出工作区</Button><Button sm icon={FolderOpen} onClick={() => { void importWorkspace() }}>导入工作区</Button><span style={{ flex: 1 }} /><Button sm variant="danger" icon={Trash2} onClick={() => { void clearSnapshots() }}>清除全部输出快照</Button></div>
                {wsImport && (
                  <div style={{ padding: '7px 9px', borderRadius: R.sm, background: semBg(sem.warn, 0.12), border: `0.5px solid ${semBg(sem.warn, 0.4)}`, display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <span style={{ color: sem.warn, fontSize: 10, fontWeight: 700 }}>导入预览：{wsImport.sessions.length} 个会话 · {wsImport.history.length} 条历史 · {wsImport.startupTasks.length} 个启动任务</span>
                    <span style={{ ...text.faint(), fontSize: 9.5 }}>应用后才会覆盖当前工作区；点取消保留现有现场。</span>
                    <div style={{ display: 'flex', gap: 6 }}><Button sm variant="warn" onClick={applyWorkspaceImport}>应用导入</Button><Button sm variant="ghost" onClick={() => setWsImport(null)}>取消</Button></div>
                  </div>
                )}
              </>}

              {toolView !== 'settings' && toolView !== 'ai' && <>
                {/* R8-8 基于历史的本地建议条：cwd 命中权重高 + 草稿前缀过滤，Tab/点击采纳（纯统计，无 LLM） */}
                {commandSuggestions.length > 0 && <div data-terminal-suggest style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                  <span style={text.faint()}>建议（Tab 采纳）</span>
                  {commandSuggestions.map((s) => (
                    <span key={s.command} data-terminal-suggest-item onClick={() => setCommandDraft(s.command)} title={`${s.command}\n${s.count} 次使用${s.sameCwd ? ' · 本目录' : ''} · 点击或 Tab 采纳`}>
                      <Chip icon={RotateCcw}>{s.command.length > 42 ? `${s.command.slice(0, 42)}…` : s.command}{s.sameCwd ? ` · ×${s.count}` : ''}</Chip>
                    </span>
                  ))}
                </div>}
                <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 1, flex: 'none', color: sem.calm, fontFamily: MONO, fontSize: 11, fontWeight: 700 }}>PS<ChevronRight size={12} strokeWidth={2.5} /></span>
                <Input value={commandDraft} onChange={setCommandDraft} onKeyDown={(e) => { if (e.key === 'Tab' && commandSuggestions.length) { e.preventDefault(); setCommandDraft(commandSuggestions[0].command) } if (e.key === 'Enter') { runCommand(commandDraft); setCommandDraft('') } }} placeholder="输入 PowerShell 命令，Enter 执行" ariaLabel="输入要执行的 PowerShell 命令" style={{ flex: 1, minWidth: 0 }} />
                <IconButton icon={Star} onClick={() => toggleFavorite(commandDraft)} disabled={!commandDraft.trim()} title="收藏当前命令" size={28} active={favorites.includes(commandDraft.trim())} color={favorites.includes(commandDraft.trim()) ? sem.warn : undefined} />
                <Button sm variant="primary" icon={Play} onClick={() => { runCommand(commandDraft); setCommandDraft('') }} disabled={!commandDraft.trim()}>运行</Button>
                </div>
              </>}
            </> : (
              <div className="ai-scroll" style={{ display: 'grid', gridTemplateColumns: liveAgents.length > 1 ? 'repeat(2, minmax(0, 1fr))' : '1fr', gap: 7, maxHeight: tall ? 260 : 185, overflowY: 'auto' }}>
                {liveAgents.map((agent) => <AgentCard key={agent.id} a={agent} now={now} />)}
              </div>
            )}
          </motion.div>
        )}
      </div>

      {!ptyOk && <div style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '7px 10px', borderRadius: R.sm, background: semBg(sem.danger, 0.14), color: sem.danger, fontSize: FS.small, fontWeight: 600 }}><ShieldAlert size={13} strokeWidth={2} />终端后端启动失败（ConPTY 原生模块未加载）。请在项目目录重装依赖（npm install）后重启应用。</div>}

      {/* xterm 宿主：默认占据绝大多数可用高度。 */}
      <div ref={frameRef} data-terminal-frame onDragEnter={(event) => { event.preventDefault(); setDragActive(true) }} onDragOver={(event) => event.preventDefault()} onDragLeave={(event) => { if (event.currentTarget === event.target) setDragActive(false) }} onDrop={dropPaths} style={{ position: 'relative', borderRadius: R.lg, overflow: 'hidden', border: `0.5px solid ${hairline(0.12)}`, background: 'radial-gradient(120% 100% at 50% 0%, oklch(0.22 0.03 var(--th) / .5), rgba(0,0,0,.6) 60%)', boxShadow: 'inset 0 1px 0 rgba(255,255,255,.05), 0 8px 24px rgba(0,0,0,.24)', ...({ '--ink-l': '.96', '--line-l': '.96', '--fill-l': '.96', '--accent1-l-shift': '0', '--accent2-l-shift': '0', '--on-primary-l': '.16' } as React.CSSProperties) }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minHeight: 34, padding: '4px 8px 4px 10px', borderBottom: `0.5px solid ${hairline(0.07)}`, background: fill(1) }}>
          <span style={{ display: 'flex', gap: 5 }}>{['#ff5f57', '#febc2e', '#28c840'].map((color) => <span key={color} style={{ width: 9, height: 9, borderRadius: 999, background: color }} />)}</span>
          <TerminalIcon size={11} strokeWidth={2} style={{ marginLeft: 4, color: sem.calm, flex: 'none' }} />
          <span style={{ color: ink(2), fontSize: 10, fontFamily: MONO, fontWeight: 650, whiteSpace: 'nowrap' }}>{activeTab?.name}</span>
          <span title={activeTab?.cwd || '当前目录由 PowerShell 会话维护'} style={{ minWidth: 0, maxWidth: tall ? 420 : 190, ...text.mono(9), color: ink(3), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{activeTab?.cwd || 'PowerShell'}</span>
          {gitInfo?.ok && <span title={`Git 分支${gitInfo.dirty ? ` · ${gitInfo.dirty} 项未提交` : ''}`} style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '2px 7px', borderRadius: R.pill, background: gitInfo.dirty ? semBg(sem.warn, 0.13) : semBg(sem.calm, 0.12), color: gitInfo.dirty ? sem.warn : sem.calm, fontFamily: MONO, fontSize: 9.5 }}><span>{gitInfo.branch}</span>{!!gitInfo.dirty && <b>±{gitInfo.dirty}</b>}{!!gitInfo.ahead && <span>↑{gitInfo.ahead}</span>}{!!gitInfo.behind && <span>↓{gitInfo.behind}</span>}</span>}
          {/* R8-2 在仓库分区定位当前 cwd：App 切分区 + 滚动到该仓库卡片并高亮（低频，移至最右低频组） */}
          <span style={{ flex: 1 }} />
          {/* R9 标题栏按钮按使用频率重排（高频左/低频右），分组间 hairline 分隔：
              高频=中断/搜索/滚到底；中频=截取/清空回滚；低频=广播/定位仓库/快捷键速查 */}
          <IconButton icon={Square} color={sem.danger} onClick={() => island.ptyInput(active, '\x03')} title="中断当前命令（Ctrl+C）" aria-label="中断当前命令" size={25} />
          <IconButton icon={Search} active={searchOpen} onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))} title="搜索终端输出（Ctrl+Shift+F）" aria-label="搜索终端输出" size={25} />
          <IconButton icon={ArrowDownToLine} onClick={() => getSession(active).term.scrollToBottom()} title="滚动到底部" aria-label="滚动到底部" size={25} />
          <span aria-hidden style={{ width: 1, height: 14, flex: 'none', background: hairline(0.14) }} />
          <IconButton icon={Camera} onClick={captureOutputImage} title="截取输出为图片（送截图工坊）" aria-label="截取输出为图片" size={25} />
          <IconButton icon={Eraser} onClick={() => getSession(active).term.clear()} title="清空回滚（Ctrl+Shift+L）" aria-label="清空回滚" size={25} />
          <span aria-hidden style={{ width: 1, height: 14, flex: 'none', background: hairline(0.14) }} />
          <IconButton icon={Radio} active={broadcast} color={sem.warn} onClick={toggleBroadcast} title="广播输入：键盘输入回显到全部会话（再点关闭）" aria-label="广播输入开关" size={25} />
          {activeTab?.cwd && <IconButton icon={Crosshair} size={25} title="在仓库分区定位当前目录" aria-label="在仓库分区定位当前目录" onClick={() => onLocateInRepos?.(activeTab.cwd!)} />}
          <IconButton icon={Keyboard} active={keymapOpen} onClick={() => setKeymapOpen((open) => !open)} title="快捷键速查（?）" aria-label="打开快捷键速查" size={25} />
        </div>
        {searchOpen && (
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 6, padding: '6px 10px', borderBottom: `0.5px solid ${hairline(0.06)}`, background: 'rgba(0,0,0,.22)' }}>
            <Search size={12} strokeWidth={2} style={{ color: accentText(), flex: 'none' }} />
            <input
              autoFocus
              value={searchQuery}
              onChange={(e) => { setSearchQuery(e.target.value); setSearchStatus(''); scheduleSearchScan(e.target.value) }}
              onKeyDown={(e) => { if (e.key === 'Enter') { findInTerminal(e.shiftKey ? -1 : 1); setSearchHistOpen(false) } if (e.key === 'Escape') { if (searchHistOpen) { setSearchHistOpen(false); return } closeSearch() } }}
              onFocus={() => { if (searchHistory.length) setSearchHistOpen(true) }}
              onBlur={(e) => { if (!(e.relatedTarget as HTMLElement | null)?.closest('[data-search-history]')) setSearchHistOpen(false) }}
              aria-label="搜索当前终端缓冲区"
              placeholder="搜索当前终端缓冲区（Enter 下一个 · Shift+Enter 上一个）"
              style={{ flex: 1, minWidth: 0, height: 28, borderRadius: R.sm, border: `0.5px solid ${hairline(0.1)}`, background: 'rgba(0,0,0,.3)', color: ink(1), outline: 'none', padding: '0 9px', fontSize: 11, fontFamily: MONO }}
            />
            {/* R9 搜索历史：输入框聚焦时下拉展示最近 8 条（会话内记忆），点击回填并立即扫描 */}
            {searchOpen && searchHistOpen && searchHistory.length > 0 && (
              <div data-search-history style={{ position: 'absolute', top: '100%', left: 10, right: 10, zIndex: 35, display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', padding: '6px 8px', borderRadius: R.md, background: 'rgba(10,13,18,.97)', border: `0.5px solid ${hairline(0.16)}`, boxShadow: '0 12px 32px rgba(0,0,0,.5)' }}>
                <span style={{ ...text.faint(), fontSize: 9, flex: 'none' }}>最近搜索</span>
                {searchHistory.map((item) => (
                  <span key={item} data-search-history-item onMouseDown={(e) => e.preventDefault()} onClick={() => { setSearchQuery(item); setSearchStatus(''); scheduleSearchScan(item); setSearchHistOpen(false) }}>
                    <Chip title={`搜索「${item}」`}>{item.length > 40 ? `${item.slice(0, 40)}…` : item}</Chip>
                  </span>
                ))}
              </div>
            )}
            {/* R3 正则开关：.* 切换；坏正则自动降级为原文搜索并在状态里提示 */}
            <button
              type="button"
              data-terminal-search-regex
              title="正则搜索（无效正则自动降级为原文）"
              aria-label="切换正则搜索模式"
              aria-pressed={searchRegex}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => { const next = !searchRegex; setSearchRegex(next); scheduleSearchScan(searchQuery, next) }}
              style={{ appearance: 'none', border: 'none', cursor: 'pointer', height: 24, minWidth: 32, padding: '0 6px', borderRadius: R.sm, fontFamily: MONO, fontSize: 10, fontWeight: 800, color: searchRegex ? accentText() : ink(3), background: searchRegex ? semBg(accent(), 0.2) : 'transparent' }}
            >.*</button>
            <span data-terminal-search-status aria-label="搜索命中计数" style={{ minWidth: 45, ...text.faint(), fontSize: 9 }}>{searchStatus}</span>
            <IconButton icon={ChevronUp} size={24} onClick={() => findInTerminal(-1)} title="上一个（Shift+Enter）" />
            <IconButton icon={ChevronDown} size={24} onClick={() => findInTerminal(1)} title="下一个（Enter）" />
            <IconButton icon={X} size={24} onClick={closeSearch} title="关闭搜索（Esc）" />
          </div>
        )}
        <div ref={hostRef} data-terminal-host data-terminal-session-id={active} style={{ height: terminalHeight, minHeight: 250, padding: '8px 4px 8px 10px', boxSizing: 'border-box', overflow: 'hidden' }} />
        {/* R9 首次使用引导：全新工作区（唯一会话且从未执行命令/无快照/无历史）时给三个入口一句话介绍；
            执行第一条命令或点关闭即消失，绝不遮蔽成熟的现场。 */}
        {tabs.length === 1 && !activeTab.commandCount && !activeTab.lastCommand && !activeTab.outputSnapshot && history.length === 0 && !onboardDone && (
          <div data-terminal-onboard style={{ position: 'absolute', top: 56, left: 12, right: 12, zIndex: 28, display: 'flex', justifyContent: 'center', pointerEvents: 'none' }}>
            <div style={{ pointerEvents: 'auto', position: 'relative', width: 'min(460px, 96%)' }}>
              <IconButton icon={X} size={22} ariaLabel="关闭首次使用引导" title="不再显示" onClick={() => setOnboardDone(true)} style={{ position: 'absolute', top: 6, right: 6, zIndex: 1 }} />
              <EmptyState
                icon={TerminalIcon}
                title="终端就绪"
                desc="这是真实 PowerShell 会话，直接输入即可执行。三个常用入口："
                action={<div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
                  <Button sm icon={Plus} onClick={() => { addTab(); setOnboardDone(true) }}>新建会话</Button>
                  <Button sm icon={Wand2} onClick={() => { setWorkspacePanel('tools'); setToolView('prompts'); setOnboardDone(true) }} title="打开提示词库直发（Ctrl+Shift+P）">库直发（Ctrl+Shift+P）</Button>
                  <Button sm icon={Keyboard} onClick={() => setKeymapOpen(true)}>快捷键速查（?）</Button>
                </div>}
                style={{ ...surface.overlay(), textAlign: 'left' }}
              />
            </div>
          </div>
        )}
        {/* R9 快捷键速查浮层：? 或标题栏键盘按钮打开，Esc/点暗底关闭（纯渲染组件，数据来自 TERMINAL_KEYMAP） */}
        {keymapOpen && <TerminalKeymapOverlay onClose={() => setKeymapOpen(false)} />}
        {/* R4 快捷命令面板：最近发送（岛侧记录，上限 100）+ 收藏命令；过滤后 Enter 重发第一条（绝对定位悬浮） */}
        {paletteOpen && (
          <div data-terminal-palette style={{ position: 'absolute', top: 40, left: 8, right: 8, zIndex: 32, display: 'flex', flexDirection: 'column', gap: 5, padding: 8, borderRadius: R.md, background: 'rgba(10,13,18,.97)', border: `0.5px solid ${hairline(0.16)}`, boxShadow: '0 12px 32px rgba(0,0,0,.5)' }}>
            <input
              autoFocus
              value={paletteQuery}
              onChange={(e) => setPaletteQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); const first = paletteRows[0]?.command || paletteFavRows[0]; if (first) paletteSend(first) }
                if (e.key === 'Escape') { e.preventDefault(); setPaletteOpen(false); setPaletteQuery('') }
              }}
              placeholder="最近命令与收藏 · 过滤后 Enter 重发第一条 · Esc 关闭"
              style={{ height: 28, borderRadius: R.sm, border: `0.5px solid ${hairline(0.12)}`, background: 'rgba(0,0,0,.3)', color: ink(1), outline: 'none', padding: '0 9px', fontSize: 11, fontFamily: MONO }}
            />
            <div className="noscrollbar" style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 170, overflowY: 'auto' }}>
              {paletteRows.length === 0 && paletteFavRows.length === 0 && <span style={text.faint()}>还没有匹配项——发送过的命令（上限 100）与收藏命令会出现在这里</span>}
              {paletteRows.map((entry) => (
                <div key={`r-${entry.command}`} data-palette-row onClick={() => paletteSend(entry.command)} className="hv" style={{ display: 'flex', alignItems: 'center', gap: 7, minHeight: 26, padding: '3px 7px', borderRadius: R.sm, background: fill(1), cursor: 'pointer' }}>
                  <Clock size={10} strokeWidth={2} style={{ color: accentText(), flex: 'none' }} />
                  <span style={{ flex: 1, minWidth: 0, ...text.mono(10), color: ink(1), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.command}</span>
                  <span style={{ ...text.faint(), fontSize: 9, fontVariantNumeric: 'tabular-nums', flex: 'none' }}>{fmtClock(entry.ts)}</span>
                </div>
              ))}
              {paletteFavRows.map((command) => (
                <div key={`f-${command}`} data-palette-row data-palette-fav onClick={() => paletteSend(command)} className="hv" style={{ display: 'flex', alignItems: 'center', gap: 7, minHeight: 26, padding: '3px 7px', borderRadius: R.sm, background: fill(1), cursor: 'pointer' }}>
                  <Star size={10} strokeWidth={2} color={sem.warn} style={{ flex: 'none' }} />
                  <span style={{ flex: 1, minWidth: 0, ...text.mono(10), color: ink(1), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{command}</span>
                </div>
              ))}
            </div>
          </div>
        )}
        {/* R7 多行粘贴注入守卫：含换行的剪贴板文本必须确认才写入 PTY（列出将执行的行数；广播开启时一并提示） */}
        {pendingPaste && (
          <div data-terminal-paste-guard style={{ position: 'absolute', top: 40, left: 8, right: 8, zIndex: 33, display: 'flex', flexDirection: 'column', gap: 7, padding: 10, borderRadius: R.md, background: 'rgba(10,13,18,.97)', border: `0.5px solid ${semBg(sem.warn, 0.4)}`, boxShadow: '0 12px 32px rgba(0,0,0,.5)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, color: sem.warn, fontSize: 10.5, fontWeight: 700 }}>
              <ShieldAlert size={13} style={{ flex: 'none' }} />
              剪贴板内容含 {pendingPaste.lines} 行文本：粘贴后会逐行进入 Shell，可能被当作多条命令依次执行——请选择处理方式
            </div>
            <div title={pendingPaste.text} style={{ maxHeight: 62, overflow: 'hidden', padding: '5px 8px', borderRadius: R.sm, background: 'rgba(0,0,0,.3)', color: ink(2), fontFamily: MONO, fontSize: 9.5, lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{pendingPaste.text.slice(0, 600)}{pendingPaste.text.length > 600 ? '…' : ''}</div>
            {broadcastOn.enabled && <div style={{ color: sem.warn, fontSize: 9.5, fontWeight: 650 }}>广播输入开启：确认后将写入全部 {tabs.length} 个会话</div>}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Button sm variant="danger" onClick={() => { const entry = pendingPaste; setPendingPaste(null); sessions.get(entry.sessionId)?.term.paste(entry.text) }}>全部粘贴（{pendingPaste.lines} 行）</Button>
              <Button sm onClick={() => { const entry = pendingPaste; setPendingPaste(null); if (entry.firstLine.trim()) sessions.get(entry.sessionId)?.term.paste(entry.firstLine) }}>仅粘贴首行</Button>
              <span style={{ flex: 1 }} />
              <Button sm onClick={() => setPendingPaste(null)}>取消</Button>
            </div>
          </div>
        )}
        {/* R7 直接键入的危险命令警示：输入已进 PTY 无法撤回 → 明示命中原因 + 一键中断（12s 自动消隐） */}
        {typedDanger && (
          <div data-terminal-typed-danger style={{ position: 'absolute', top: 40, left: 8, right: 8, zIndex: 33, display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', borderRadius: R.md, background: 'rgba(10,13,18,.97)', border: `0.5px solid ${semBg(sem.danger, 0.45)}`, boxShadow: '0 12px 32px rgba(0,0,0,.5)', color: sem.danger }}>
            <ShieldAlert size={13} style={{ flex: 'none' }} />
            <span style={{ fontSize: 10.5, fontWeight: 700, flex: 'none' }}>危险命令已进入终端输入（{typedDanger.pattern}）· 输入无法撤回，如非预期请立即中断</span>
            <span title={typedDanger.command} style={{ flex: 1, minWidth: 0, fontFamily: MONO, fontSize: 9.5, color: ink(2), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{typedDanger.command}</span>
            <Button sm variant="danger" onClick={() => { island.ptyInput(typedDanger.sessionId, '\x03'); setTypedDanger(null) }}>立即中断</Button>
            <Button sm onClick={() => setTypedDanger(null)}>知道了</Button>
          </div>
        )}
        {/* R8-7 错误→成功配对：AI 诊断过的失败命令后续 exit 0 → 提示存入第二大脑（问题+解法成对，用户确认后写入便签） */}
        {solvedActive && (
          <div data-terminal-solved-banner style={{ position: 'absolute', top: 40, left: 8, right: 8, zIndex: 33, display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', borderRadius: R.md, background: 'rgba(10,13,18,.97)', border: `0.5px solid ${semBg(sem.calm, 0.45)}`, boxShadow: '0 12px 32px rgba(0,0,0,.5)', color: sem.calm }}>
            <Brain size={13} style={{ flex: 'none' }} />
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontSize: 10.5, fontWeight: 700 }}>命令已从失败转为成功——存入第二大脑？</span>
              <span title={solvedActive.command} style={{ ...text.mono(9), color: ink(2), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{solvedActive.command}</span>
            </div>
            <Button sm variant="primary" onClick={saveSolvedPair}>存入第二大脑</Button>
            <Button sm onClick={dismissSolvedPair}>忽略</Button>
          </div>
        )}
        {/* R8-9 会话关闭 TODO 提示：自查 TODO 旗标未处理 → 一键转待办 */}
        {closeTodo && (
          <div data-terminal-close-todo style={{ position: 'absolute', top: 40, left: 8, right: 8, zIndex: 33, display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', borderRadius: R.md, background: 'rgba(10,13,18,.97)', border: `0.5px solid ${semBg(sem.focus, 0.45)}`, boxShadow: '0 12px 32px rgba(0,0,0,.5)', color: sem.focus }}>
            <ListChecks size={13} style={{ flex: 'none' }} />
            <span style={{ fontSize: 10.5, fontWeight: 700, flex: 'none' }}>会话「{closeTodo.name}」已关闭 · {closeTodo.todos.length} 条 TODO 未处理</span>
            <span title={closeTodo.todos.join('\n')} style={{ flex: 1, minWidth: 0, ...text.mono(9), color: ink(2), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{closeTodo.todos[0]}</span>
            <Button sm variant="primary" onClick={() => { onTodoAdd?.(closeTodo.todos.join('\n')); setCloseTodo(null) }}>转待办</Button>
            <Button sm onClick={() => setCloseTodo(null)}>忽略</Button>
          </div>
        )}
        {/* R8-6 AI 编排试跑输出只读视图：结论卡「在终端查看」推送的输出摘要（不进 PTY、不执行） */}
        {runView && (
          <div data-terminal-run-view style={{ position: 'absolute', top: 40, left: 8, right: 8, zIndex: 34, display: 'flex', flexDirection: 'column', gap: 6, padding: 10, borderRadius: R.md, background: 'rgba(10,13,18,.97)', border: `0.5px solid ${semBg(accent(), 0.4)}`, boxShadow: '0 12px 32px rgba(0,0,0,.5)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <TerminalIcon size={12} color={accentText()} style={{ flex: 'none' }} />
              <span title={runView.title} style={{ flex: 1, minWidth: 0, fontSize: 10.5, fontWeight: 700, color: ink(1), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{runView.title}</span>
              <Badge color={sem.run}>只读</Badge>
              <IconButton icon={X} size={24} onClick={() => setRunView(null)} title="关闭只读视图" />
            </div>
            <pre className="ai-scroll" style={{ margin: 0, maxHeight: 170, overflowY: 'auto', padding: 8, borderRadius: R.sm, background: 'rgba(0,0,0,.3)', color: ink(1), fontFamily: MONO, fontSize: 9.5, lineHeight: 1.55, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{runView.text || '（无输出摘要）'}</pre>
          </div>
        )}
        {/* R8-13 目录快速预览浮层：块输出的目录列表行点击 → 只读内容列表（子目录可进入，绝不打开/执行） */}
        {dirPreview && (
          <div data-terminal-dir-preview style={{ position: 'absolute', top: 40, right: 8, width: 'min(340px, 82%)', zIndex: 34, display: 'flex', flexDirection: 'column', gap: 5, padding: 8, borderRadius: R.md, background: 'rgba(10,13,18,.97)', border: `0.5px solid ${hairline(0.16)}`, boxShadow: '0 12px 32px rgba(0,0,0,.5)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <Folder size={12} color={accentText()} style={{ flex: 'none' }} />
              <span title={dirPreview.path} style={{ flex: 1, minWidth: 0, ...text.mono(9.5), color: ink(1), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{dirPreview.path}</span>
              <IconButton icon={X} size={24} onClick={() => setDirPreview(null)} title="关闭预览" />
            </div>
            <div className="ai-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 1, maxHeight: 160, overflowY: 'auto' }}>
              {dirPreview.loading && <span style={text.faint()}>读取中…</span>}
              {!dirPreview.loading && dirPreview.error && <span style={{ ...text.faint(), color: sem.danger }}>{dirPreview.error}</span>}
              {!dirPreview.loading && !dirPreview.error && (dirPreview.entries || []).length === 0 && <span style={text.faint()}>空目录</span>}
              {(dirPreview.entries || []).map((entry) => entry.dir ? (
                <div key={`d-${entry.name}`} data-dir-preview-dir className="hv" title={`进入目录：${entry.name}`} onClick={() => { const base = dirPreview.path; const next = /[\\/]$/.test(base) ? `${base}${entry.name}` : `${base}\\${entry.name}`; openDirPreview(next) }} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '3px 6px', borderRadius: R.sm, background: fill(1), cursor: 'pointer' }}>
                  <Folder size={11} color={accentText()} style={{ flex: 'none' }} />
                  <span style={{ flex: 1, minWidth: 0, fontSize: 10, color: ink(1), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.name}</span>
                  <ChevronRight size={10} style={{ color: ink(3), flex: 'none' }} />
                </div>
              ) : (
                <div key={`f-${entry.name}`} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '3px 6px', borderRadius: R.sm }}>
                  <File size={11} style={{ color: ink(3), flex: 'none' }} />
                  <span style={{ flex: 1, minWidth: 0, fontSize: 10, color: ink(2), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.name}</span>
                </div>
              ))}
            </div>
            <span style={text.faint()}>只读预览 · 目录行点击可进入 · 不会打开资源管理器或执行任何内容</span>
          </div>
        )}
        {/* R1 字号角标：绝对定位悬浮，不占内容区一像素；2 秒后 opacity 过渡淡出（R9：补 aria 说明用途） */}
        <div data-terminal-font-hint role="status" aria-label={`当前终端字号 ${fontHint.px} 像素`} style={{ position: 'absolute', right: 14, bottom: 42, zIndex: 30, padding: '3px 10px', borderRadius: R.pill, background: 'rgba(0,0,0,.6)', border: `0.5px solid ${hairline(0.14)}`, color: accentText(), fontFamily: MONO, fontSize: 10.5, fontWeight: 700, pointerEvents: 'none', opacity: fontHint.on ? 1 : 0, transition: transition('opacity', '.4s') }}>{fontHint.px}px</div>
        {/* R4 选区问 AI：有选区时浮出（选区+最近 30 行输出一起进问答，上下文标「来自终端」） */}
        {selHas && (
          <button
            type="button"
            data-terminal-sel-ask
            className="hv"
            onClick={selectionAsk}
            style={{ position: 'absolute', left: 12, bottom: 46, zIndex: 30, display: 'flex', alignItems: 'center', gap: 5, padding: '4px 10px', borderRadius: R.pill, border: `0.5px solid ${semBg(accent(), 0.5)}`, background: 'rgba(10,13,18,.96)', color: accentText(), fontSize: 10.5, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}
          ><Sparkles size={11} strokeWidth={2} />问 AI</button>
        )}
        {/* R4 拖拽路径提示：绝对定位悬浮，2.5s 自动淡出；脚本路径提示「回车执行」 */}
        {dropHint && (
          <div data-terminal-drop-hint style={{ position: 'absolute', bottom: 42, left: '50%', transform: 'translateX(-50%)', zIndex: 30, padding: '4px 12px', borderRadius: R.pill, background: 'rgba(0,0,0,.72)', border: `0.5px solid ${hairline(0.14)}`, color: sem.calm, fontSize: 10.5, fontWeight: 700, pointerEvents: 'none', whiteSpace: 'nowrap' }}>{dropHint}</div>
        )}
        {/* R5 IME 组合视觉：中文输入法组合中的文本在光标处高亮浮层显示（xterm 的组合串本身不可见） */}
        {imeUi.on && (
          <div data-terminal-ime style={{ position: 'absolute', left: imeUi.x, top: imeUi.y, zIndex: 31, maxWidth: '60%', padding: '2px 8px', borderRadius: R.sm, background: 'rgba(10,13,18,.94)', border: `0.5px solid ${semBg(accent(), 0.55)}`, boxShadow: '0 4px 14px rgba(0,0,0,.45)', color: accentText(), fontFamily: MONO, fontSize: 11.5, fontWeight: 700, pointerEvents: 'none', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            <span style={{ borderBottom: `2px solid ${accentText()}`, paddingBottom: 1 }}>{imeUi.text}</span>
          </div>
        )}
        {/* R2 块层：折叠覆盖层 + hover 动作条（全部绝对定位悬浮，容器不吃指针事件，内容区一像素不减） */}
        {blocksOn && (
          <div data-block-layer style={{ position: 'absolute', inset: 0, zIndex: 24, pointerEvents: 'none' }}>
            {blockUi.overlays.map((o) => (
              <div
                key={o.historyId}
                data-block-overlay
                onClick={() => toggleBlockCollapse(active, o.historyId)}
                style={{ position: 'absolute', left: 0, right: 0, top: o.top, height: o.height, display: 'flex', alignItems: 'flex-start', gap: 8, padding: '4px 12px', background: 'rgba(8,10,14,.95)', borderTop: `0.5px solid ${hairline(0.1)}`, borderBottom: `0.5px solid ${hairline(0.08)}`, cursor: 'pointer', pointerEvents: 'auto', overflow: 'hidden', boxSizing: 'border-box' }}
              >
                <span style={{ ...text.mono(10), color: ink(2), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{o.summary}</span>
                <span style={{ marginLeft: 'auto', flex: 'none', color: accentText(), fontSize: 9.5, fontWeight: 700 }}>点击展开 ▴</span>
              </div>
            ))}
            {actionBar && (
              <div data-block-actions onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setKbBlock(null) } }} aria-label="块动作条" style={{ position: 'absolute', top: actionBar.top, right: 8, zIndex: 26, display: 'flex', alignItems: 'center', gap: 1, padding: '2px 3px', borderRadius: R.sm, background: 'rgba(10,13,18,.96)', border: `0.5px solid ${hairline(0.16)}`, boxShadow: '0 8px 22px rgba(0,0,0,.5)', pointerEvents: 'auto', flexWrap: 'wrap', justifyContent: 'flex-end', rowGap: 1, maxWidth: 'calc(100% - 24px)' }}>
                {hoveredBlock && <span data-block-time title={`${fmtClock(hoveredBlock.ts)} · ${hoveredBlock.command}`} style={{ padding: '3px 7px', fontFamily: MONO, fontSize: 9.5, fontWeight: 650, color: ink(3), fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{fmtClock(hoveredBlock.ts)}</span>}
                {blockActBtn('ask', '转问答', blockToAsk)}
                {blockActBtn('note', '存便签', blockToNote)}
                {blockActBtn('md', '复制 MD', blockCopyMd)}
                {blockActBtn('last', '复制上轮', copyLastBlockOutput, sem.calm)}
                {blockActBtn('export', '导出', blockExportTxt)}
                {blockActBtn('prompt', '存提示词', blockSavePrompt, accentText())}
                {hoveredBlock?.todoRows?.length ? blockActBtn('todo', `转待办 ${hoveredBlock.todoRows.length}`, blockTodoAdd, sem.warn) : null}
                {hoveredBlock?.exitCode !== undefined && hoveredBlock.exitCode !== 0 && blockActBtn('ai', 'AI 诊断', blockToAi, sem.danger)}
                {hoveredBlock?.exitCode !== undefined && hoveredBlock.exitCode !== 0 && blockActBtn('chain', '转编排', blockChainReq, sem.focus)}
                {hoveredBlock?.exitCode === undefined && blockActBtn('stop', '停止', stopHoveredBlock, sem.danger)}
                {blockActBtn('review', '复盘留档', blockToReview, sem.focus)}
                {blockActBtn('rerun', '重跑', () => { if (hoveredBlock) runCommand(hoveredBlock.command) }, sem.calm)}
                {hoveredBlock && shouldCollapseTerminalBlock(hoveredBlock.lineCount, BLOCK_COLLAPSE_LINES) && blockActBtn('toggle', hoveredBlock.collapsed ? '展开' : '折叠', () => toggleBlockCollapse(active, hoveredBlock.historyId))}
              </div>
            )}
          </div>
        )}
        {dragActive && <div style={{ position: 'absolute', inset: 0, zIndex: 25, display: 'grid', placeItems: 'center', background: 'rgba(0,0,0,.72)', color: accentText(), pointerEvents: 'none', ...({ '--accent-text-max-l': 1, '--sem-text-max-l': 1 } as React.CSSProperties) }}><div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderRadius: R.md, background: semBg(accent(), 0.18), fontWeight: 700 }}><FolderOpen size={17} />松开后把本地路径安全粘贴到终端</div></div>}
        {/* 底部状态栏（R5 五段分组：会话信息 | 编码 | 命令统计 | 交互开关 | 渲染信息，hairline 分隔；nowrap + padding 不变 → 高度恒定） */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '5px 11px', borderTop: `0.5px solid ${hairline(0.06)}`, background: `linear-gradient(180deg, ${semBg(sem.run, 0.06)}, rgba(0,0,0,.3))`, fontFamily: MONO, fontSize: 10, color: ink(3), whiteSpace: 'nowrap' }}>
          {/* 段 1 · 会话信息 */}
          <span data-terminal-bar-group="sessions" role="group" aria-label="会话状态：连接、会话数与命令数" style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 4, color: ptyOk ? sem.run : sem.danger }}><span style={{ width: 5, height: 5, borderRadius: 999, background: ptyOk ? sem.run : sem.danger, boxShadow: ptyOk ? `0 0 5px ${sem.run}` : undefined }} />{ptyOk ? 'ConPTY 已连接' : 'PTY 未就绪'}</span>
            {/* R7 断连韧性：当前会话 PTY 异常断开（自动重启失败）→ 明确状态 + 点击重连（不占常驻空间）；R9 键盘可达 */}
            {lostActive && <span data-terminal-lost role="button" tabIndex={0} title="该会话的 PTY 已断开（自动重启失败，可能 Shell 缺失或模块异常）。按原 profile/目录/ENV 重连；也可从设置面板检查默认 Shell" aria-label="PTY 已断开，重连会话" onMouseDown={(e) => e.preventDefault()} onClick={reconnectLostActive} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); reconnectLostActive() } }} style={{ color: sem.danger, fontWeight: 700, cursor: 'pointer' }}>PTY 已断开 · 点击重连</span>}
            <span>{tabs.length} 会话 · {history.length} 命令</span>
            {activeTab.envProfileId && <span title="该会话启动时已注入加密环境配置">ENV · {envProfiles.find((profile) => profile.id === activeTab.envProfileId)?.name || '已配置'}</span>}
            {linkedAgents.length > 0 && <span style={{ color: sem.focus }}>关联 Agent {linkedAgents.length}</span>}
          </span>
          <span data-terminal-bar-sep aria-hidden style={{ width: 1, height: 11, flex: 'none', background: hairline(0.16) }} />
          {/* 段 2 · 编码 */}
          <span data-terminal-bar-group="encoding" role="group" aria-label="终端文本编码">UTF-8</span>
          <span data-terminal-bar-sep aria-hidden style={{ width: 1, height: 11, flex: 'none', background: hairline(0.16) }} />
          {/* 段 3 · 命令统计 */}
          <span data-terminal-bar-group="commands" role="group" aria-label="命令统计：最近退出码、耗时与块计数" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {activeTab.lastExitCode !== undefined && <span style={{ color: activeTab.lastExitCode === 0 ? sem.calm : sem.danger }}>exit {activeTab.lastExitCode}</span>}
            {activeTab.lastDurationMs !== undefined && <span style={{ fontVariantNumeric: 'tabular-nums' }}>{activeTab.lastDurationMs < 1000 ? `${activeTab.lastDurationMs}ms` : `${(activeTab.lastDurationMs / 1000).toFixed(1)}s`}</span>}
            {blocksOn && <span data-terminal-blockcount title="块计数：视口内可见块数 / 本会话跟踪总块数（上限 500）" style={{ fontVariantNumeric: 'tabular-nums' }}>{blockUi.count.visible}/{blockUi.count.total} 块</span>}
          </span>
          <span data-terminal-bar-sep aria-hidden style={{ width: 1, height: 11, flex: 'none', background: hairline(0.16) }} />
          {/* 段 4 · 交互开关 */}
          <span data-terminal-bar-group="toggles" role="group" aria-label="终端交互开关：选区复制、分块、折行、冻结" style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
            {/* R1 选区即复制开关（R5 起持久化）：行内文本，状态栏高度不变；R9 补 role/tabIndex/Enter 键可达 */}
            <span
              data-terminal-selcopy
              role="button"
              tabIndex={0}
              aria-pressed={selCopyOn}
              title="选区松开即复制 · 右键粘贴（点击开关，全局持久）"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => { const next = !selCopyOn; terminalSelCopy.enabled = next; setSelCopyOn(next); patchAppearance({ selCopy: next }) }}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); const next = !selCopyOn; terminalSelCopy.enabled = next; setSelCopyOn(next); patchAppearance({ selCopy: next }) } }}
              style={{ cursor: 'pointer', fontWeight: selCopyOn ? 700 : 400, color: selCopyOn ? sem.calm : ink(3) }}
            >选区复制 {selCopyOn ? '开' : '关'}</span>
            {/* R2 分块开关（R5 起持久化，关=回到纯输出流）：行内文本，状态栏高度不变 */}
            <span
              data-terminal-blocks
              role="button"
              tabIndex={0}
              aria-pressed={blocksOn}
              title="命令分块：块边界 · 状态角标 · 块动作（Alt+↑/↓ 跳块；点击开关）"
              onMouseDown={(e) => e.preventDefault()}
              onClick={toggleBlocks}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleBlocks() } }}
              style={{ cursor: 'pointer', fontWeight: blocksOn ? 700 : 400, color: blocksOn ? sem.focus : ink(3) }}
            >分块 {blocksOn ? '开' : '关'}</span>
            {/* R3 宽输出折行开关（默认开；关=DECAWM 关，超出列宽不再折行。会话内生效，默认值在设置面板持久化） */}
            <span
              data-terminal-wrap
              role="button"
              tabIndex={0}
              aria-pressed={wrapOn}
              title="宽输出折行：开=长行自动折行（默认）；关=超出列宽钳在行内不折（DECAWM off）。会话内生效，fit 不受影响"
              onMouseDown={(e) => e.preventDefault()}
              onClick={toggleWrap}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleWrap() } }}
              style={{ cursor: 'pointer', fontWeight: wrapOn ? 700 : 400, color: wrapOn ? sem.calm : ink(3) }}
            >折行 {wrapOn ? '开' : '关'}</span>
            {/* R4 冻结输出开关（会话内生效）：暂停渲染更新（PTY 数据照常接收），解冻一次性显示；Ctrl+Shift+G */}
            <span
              data-terminal-freeze
              role="button"
              tabIndex={0}
              aria-pressed={frozen}
              title="冻结输出：暂停渲染更新（PTY 数据仍接收，解冻一次性显示）；长输出防卡。会话内生效，Ctrl+Shift+G"
              onMouseDown={(e) => e.preventDefault()}
              onClick={toggleFreeze}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleFreeze() } }}
              style={{ cursor: 'pointer', fontWeight: frozen ? 700 : 400, color: frozen ? sem.focus : ink(3) }}
            >冻结 {frozen ? '开' : '关'}</span>
            {/* R6 空闲挂起角标：只在挂起时出现（状态栏高度不变）；回车任意输入即按原配置重连 */}
            {suspendedActive && <span data-terminal-suspend title="会话空闲超时已自动挂起 PTY（档位见设置面板）；按回车按原 profile/目录/ENV 重连" style={{ fontWeight: 700, color: sem.warn }}>已挂起 · 回车重连</span>}
            {/* R7 输出响铃（BEL）：只在响铃后 2.2s 内出现（opacity 关键帧动画，状态栏高度不变） */}
            {bellOn && <span data-terminal-bell title="会话输出了响铃字符（BEL）——Shell 或远端任务请求注意" style={{ display: 'flex', alignItems: 'center', gap: 4, fontWeight: 700, color: sem.warn }}><span style={{ width: 5, height: 5, borderRadius: 999, background: sem.warn, animation: 'ai-dotpulse 1.6s ease-in-out infinite' }} />响铃</span>}
          </span>
          <span data-terminal-bar-sep aria-hidden style={{ width: 1, height: 11, flex: 'none', background: hairline(0.16) }} />
          {/* 段 5 · 渲染信息 */}
          <span data-terminal-bar-group="render" role="group" aria-label="渲染信息：列行数、回滚行数与字号" style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, fontVariantNumeric: 'tabular-nums' }}>
            <span>{dims.cols}×{dims.rows}</span>
            <span title="回滚行数（设置面板可调 8k/16k/32k/50k）">{Math.round(appearance.scrollback / 1000)}k 回滚</span>
            <span>{Math.round(fontHint.px)}px</span>
          </span>
        </div>
      </div>
    </div>
  )
}
