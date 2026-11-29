import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'fs'
import type { TerminalAppearanceSettings, TerminalProjectPrefEntry, TerminalShellProfile, TerminalWorkspaceSettings, TerminalWorkspaceState } from '../shared/protocol'

const DEFAULT_SETTINGS: TerminalWorkspaceSettings = {
  restoreMode: 'prompt',
  captureOutput: false,
  redactOutput: true,
  retentionDays: 7,
  maxSnapshotChars: 30_000,
  defaultProfile: 'powershell',
  defaultCwd: undefined,
  idleSuspendMin: 30,
  appearance: {
    preset: 'island',
    followIslandTheme: false,
    bgOpacity: 1,
    minContrast: false,
    brightBold: true,
    cursorBlink: true,
    cursorStyle: 'bar',
    fontFamily: "'Cascadia Code','JetBrains Mono',Consolas,'Courier New',monospace",
    fontSize: 12, // R9 调优：12.5 → 12（与岛整体排版一致）
    scrollback: 8000,
    selCopy: true,
    wrap: true,
    blocks: true
  }
}

export function defaultTerminalWorkspace(now = Date.now()): TerminalWorkspaceState {
  return { version: 2, sessions: [], history: [], favorites: [], startupTasks: [], groups: [], envProfiles: [], settings: { ...DEFAULT_SETTINGS, appearance: { ...DEFAULT_SETTINGS.appearance } }, projectPrefs: [], updatedAt: now }
}

export function redactTerminalText(value: string): string {
  return value
    .replace(/(authorization\s*[:=]\s*(?:bearer\s+)?)[^\s"']+/gi, '$1[REDACTED]')
    .replace(/((?:api[_-]?key|token|secret|password|passwd|pwd)\s*[:=]\s*)[^\s;"']+/gi, '$1[REDACTED]')
    .replace(/\b(?:sk|pk|ghp|github_pat|xox[baprs])-[-A-Za-z0-9_]{12,}\b/g, '[REDACTED]')
    .replace(/([?&](?:token|key|secret|password)=)[^&#\s]+/gi, '$1[REDACTED]')
}

function finite(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback
}

/** 外观档位吸附（与渲染层 logic/terminal.ts 的档位表保持一致；主进程不得 import 渲染层源码） */
const APPEARANCE_PRESET_IDS = ['island', 'onedark', 'dracula', 'solarized'] as const
const APPEARANCE_BG_OPACITIES = [1, 0.95, 0.9, 0.85]
const APPEARANCE_SCROLLBACKS = [8000, 16000, 32000, 50000]
const CURSOR_STYLES = ['block', 'bar', 'underline'] as const
const SHELL_PROFILES = ['powershell', 'pwsh', 'cmd', 'wsl'] as const
const DEFAULT_FONT_FAMILY = "'Cascadia Code','JetBrains Mono',Consolas,'Courier New',monospace"

function snapTo(value: number, allowed: number[]): number {
  let best = allowed[0]
  for (const item of allowed) if (Math.abs(item - value) < Math.abs(best - value)) best = item
  return best
}

/** R7 危险命令拦截表清洗：去空白去重、单条 ≤120 字、上限 40 条（与渲染层 logic/terminal.ts 同规则；主进程不得 import 渲染层源码） */
function normalizeDangerPatterns(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const clean = item.trim().slice(0, 120)
    if (!clean || seen.has(clean.toLowerCase())) continue
    seen.add(clean.toLowerCase())
    out.push(clean)
    if (out.length >= 40) break
  }
  return out
}

/** R8 命令别名清洗：alias 单 token ≤40 字、command ≤4000 字、上限 30 条按 alias 去重（坏条目丢弃，不抛错） */
const HL_COLOR_KEYS = ['accent', 'warn', 'danger', 'calm', 'focus'] as const

function normalizeAliases(raw: unknown): Array<{ alias: string; command: string }> {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: Array<{ alias: string; command: string }> = []
  for (const item of raw) {
    const alias = typeof (item as { alias?: unknown })?.alias === 'string' ? (item as { alias: string }).alias.trim() : ''
    const command = typeof (item as { command?: unknown })?.command === 'string' ? (item as { command: string }).command.trim() : ''
    if (!alias || !command || /\s/.test(alias) || alias.length > 40 || command.length > 4000) continue
    const key = alias.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ alias, command })
    if (out.length >= 30) break
  }
  return out
}

/** R8 高亮词表清洗：词 ≤40 字、上限 20、颜色限定语义键（与渲染层 logic/terminal.ts 同规则） */
function normalizeHighlightWords(raw: unknown): Array<{ word: string; color?: string }> {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: Array<{ word: string; color?: string }> = []
  for (const item of raw) {
    const word = typeof (item as { word?: unknown })?.word === 'string' ? (item as { word: string }).word.trim() : ''
    if (!word || word.length > 40) continue
    const key = word.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const colorRaw = (item as { color?: unknown }).color
    const color = typeof colorRaw === 'string' && (HL_COLOR_KEYS as readonly string[]).includes(colorRaw) ? colorRaw : undefined
    out.push({ word, ...(color ? { color } : {}) })
    if (out.length >= 20) break
  }
  return out
}

/** R8 目录收藏清洗：字符串去空白截 1024，上限 20 */
function normalizeCwdFavorites(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const clean = item.trim().slice(0, 1024)
    if (!clean) continue
    out.push(clean)
    if (out.length >= 20) break
  }
  return out
}

function normalizeAppearance(raw: unknown): TerminalAppearanceSettings {
  const r = (raw || {}) as Partial<TerminalAppearanceSettings>
  const bool = (value: unknown, fallback: boolean): boolean => (typeof value === 'boolean' ? value : fallback)
  return {
    preset: APPEARANCE_PRESET_IDS.includes(r.preset as typeof APPEARANCE_PRESET_IDS[number]) ? r.preset as TerminalAppearanceSettings['preset'] : 'island',
    followIslandTheme: bool(r.followIslandTheme, false),
    bgOpacity: typeof r.bgOpacity === 'number' && Number.isFinite(r.bgOpacity) ? snapTo(Math.max(0, Math.min(1, r.bgOpacity)), APPEARANCE_BG_OPACITIES) : 1,
    minContrast: bool(r.minContrast, false),
    brightBold: bool(r.brightBold, true),
    cursorBlink: bool(r.cursorBlink, true),
    cursorStyle: CURSOR_STYLES.includes(r.cursorStyle as typeof CURSOR_STYLES[number]) ? r.cursorStyle as TerminalAppearanceSettings['cursorStyle'] : 'bar',
    fontFamily: typeof r.fontFamily === 'string' && r.fontFamily.trim() ? r.fontFamily.trim().slice(0, 160) : DEFAULT_FONT_FAMILY,
    fontSize: typeof r.fontSize === 'number' && Number.isFinite(r.fontSize) ? Math.max(10, Math.min(20, Math.round(r.fontSize * 2) / 2)) : 12, // R9 调优：默认 12.5 → 12
    scrollback: typeof r.scrollback === 'number' && Number.isFinite(r.scrollback) ? snapTo(r.scrollback, APPEARANCE_SCROLLBACKS) : 8000,
    selCopy: bool(r.selCopy, true),
    wrap: bool(r.wrap, true),
    blocks: bool(r.blocks, true)
  }
}

function normalizeProjectPrefs(raw: unknown, now: number): TerminalProjectPrefEntry[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((item): item is TerminalProjectPrefEntry => !!item && typeof item === 'object' && typeof (item as TerminalProjectPrefEntry).key === 'string' && !!(item as TerminalProjectPrefEntry).key && typeof (item as TerminalProjectPrefEntry).ts === 'number')
    .slice(0, 50)
    .map((entry) => ({
      key: entry.key.slice(0, 1024),
      pref: {
        ...(APPEARANCE_PRESET_IDS.includes(entry.pref?.preset as typeof APPEARANCE_PRESET_IDS[number]) ? { preset: entry.pref.preset } : {}),
        ...(typeof entry.pref?.fontSize === 'number' && Number.isFinite(entry.pref.fontSize) ? { fontSize: Math.max(10, Math.min(20, Math.round(entry.pref.fontSize * 2) / 2)) } : {})
      },
      ts: finite(entry.ts, now, 0, Number.MAX_SAFE_INTEGER)
    }))
    .filter((entry) => Object.keys(entry.pref).length > 0)
    .slice(0, 50)
}

export function normalizeTerminalWorkspace(input: unknown, now = Date.now()): TerminalWorkspaceState {
  const base = defaultTerminalWorkspace(now)
  if (!input || typeof input !== 'object') return base
  const raw = input as Partial<TerminalWorkspaceState>
  const settingsRaw = raw.settings || base.settings
  const settings: TerminalWorkspaceSettings = {
    restoreMode: settingsRaw.restoreMode === 'auto' || settingsRaw.restoreMode === 'fresh' ? settingsRaw.restoreMode : 'prompt',
    captureOutput: settingsRaw.captureOutput === true,
    redactOutput: settingsRaw.redactOutput !== false,
    retentionDays: finite(settingsRaw.retentionDays, 7, 1, 90),
    maxSnapshotChars: finite(settingsRaw.maxSnapshotChars, 30_000, 2_000, 200_000),
    defaultProfile: SHELL_PROFILES.includes(settingsRaw.defaultProfile as typeof SHELL_PROFILES[number]) ? settingsRaw.defaultProfile as TerminalShellProfile : 'powershell',
    defaultCwd: typeof settingsRaw.defaultCwd === 'string' && settingsRaw.defaultCwd.trim() ? settingsRaw.defaultCwd.trim().slice(0, 1024) : undefined,
    idleSuspendMin: finite(settingsRaw.idleSuspendMin, 30, 0, 120),
    dangerPatterns: normalizeDangerPatterns(settingsRaw.dangerPatterns),
    aliases: normalizeAliases(settingsRaw.aliases),
    highlightWords: normalizeHighlightWords(settingsRaw.highlightWords),
    cwdFavorites: normalizeCwdFavorites(settingsRaw.cwdFavorites),
    appearance: normalizeAppearance(settingsRaw.appearance)
  }
  const cutoff = now - settings.retentionDays * 86_400_000
  const sessions = Array.isArray(raw.sessions) ? raw.sessions.filter((item) => item && typeof item.id === 'string' && typeof item.name === 'string').slice(0, 24).map((item) => {
    const profile: TerminalShellProfile = item.profile === 'pwsh' || item.profile === 'cmd' || item.profile === 'wsl' ? item.profile : 'powershell'
    const outputSavedAt = finite(item.outputSavedAt, 0, 0, Number.MAX_SAFE_INTEGER)
    const keepOutput = settings.captureOutput && outputSavedAt >= cutoff && typeof item.outputSnapshot === 'string'
    const snapshot = keepOutput ? item.outputSnapshot!.slice(-settings.maxSnapshotChars) : undefined
    return {
      id: item.id,
      name: item.name.slice(0, 80),
      cwd: typeof item.cwd === 'string' ? item.cwd.slice(0, 1024) : undefined,
      profile,
      projectId: typeof item.projectId === 'string' ? item.projectId.slice(0, 160) : undefined,
      pinned: item.pinned === true,
      createdAt: finite(item.createdAt, now, 0, Number.MAX_SAFE_INTEGER),
      lastActiveAt: finite(item.lastActiveAt, now, 0, Number.MAX_SAFE_INTEGER),
      commandCount: finite(item.commandCount, 0, 0, 1_000_000),
      lastCommand: typeof item.lastCommand === 'string' ? item.lastCommand.slice(0, 4000) : undefined,
      lastExitCode: typeof item.lastExitCode === 'number' ? finite(item.lastExitCode, 0, -65535, 65535) : undefined,
      lastDurationMs: typeof item.lastDurationMs === 'number' ? finite(item.lastDurationMs, 0, 0, 604_800_000) : undefined,
      outputSnapshot: snapshot,
      outputSavedAt: snapshot ? outputSavedAt : undefined,
      handoff: typeof item.handoff === 'string' ? item.handoff.slice(0, 12_000) : undefined,
      envProfileId: typeof item.envProfileId === 'string' ? item.envProfileId.slice(0, 160) : undefined
    }
  }) : []
  const sessionIds = new Set(sessions.map((item) => item.id))
  return {
    version: 2,
    sessions,
    activeSessionId: typeof raw.activeSessionId === 'string' && sessionIds.has(raw.activeSessionId) ? raw.activeSessionId : sessions[0]?.id,
    history: Array.isArray(raw.history) ? raw.history.filter((item) => item && typeof item.command === 'string').slice(0, 500).map((item, index) => ({
      id: finite(item.id, now * 100 + index, 0, Number.MAX_SAFE_INTEGER),
      sessionId: typeof item.sessionId === 'string' ? item.sessionId : '',
      sessionName: typeof item.sessionName === 'string' ? item.sessionName.slice(0, 80) : 'PowerShell',
      command: item.command.slice(0, 4000),
      cwd: typeof item.cwd === 'string' ? item.cwd.slice(0, 1024) : undefined,
      ts: finite(item.ts, now, 0, Number.MAX_SAFE_INTEGER),
      exitCode: typeof item.exitCode === 'number' ? finite(item.exitCode, 0, -65535, 65535) : undefined,
      durationMs: typeof item.durationMs === 'number' ? finite(item.durationMs, 0, 0, 604_800_000) : undefined
    })) : [],
    favorites: Array.isArray(raw.favorites) ? raw.favorites.filter((item): item is string => typeof item === 'string').slice(0, 100) : [],
    startupTasks: Array.isArray(raw.startupTasks) ? raw.startupTasks.filter((item) => item && typeof item.command === 'string').slice(0, 80).map((item, index) => ({
      id: typeof item.id === 'string' ? item.id : `startup-${now}-${index}`,
      label: typeof item.label === 'string' ? item.label.slice(0, 100) : item.command.slice(0, 60),
      command: item.command.slice(0, 4000),
      cwd: typeof item.cwd === 'string' ? item.cwd.slice(0, 1024) : undefined,
      enabled: item.enabled !== false,
      createdAt: finite(item.createdAt, now, 0, Number.MAX_SAFE_INTEGER)
    })) : [],
    groups: Array.isArray(raw.groups) ? raw.groups.filter((item) => item && typeof item.cwd === 'string').slice(0, 80).map((item, index) => ({
      id: typeof item.id === 'string' ? item.id : `group-${now}-${index}`,
      name: typeof item.name === 'string' ? item.name.slice(0, 100) : item.cwd,
      cwd: item.cwd.slice(0, 1024),
      pinned: item.pinned === true,
      lastOpenedAt: finite(item.lastOpenedAt, now, 0, Number.MAX_SAFE_INTEGER)
    })) : [],
    envProfiles: Array.isArray(raw.envProfiles) ? raw.envProfiles.filter((item) => item && typeof item.name === 'string').slice(0, 30).map((item, index) => ({
      id: typeof item.id === 'string' ? item.id : `env-${now}-${index}`,
      name: item.name.slice(0, 80),
      variables: Array.isArray(item.variables) ? item.variables.filter((variable) => variable && typeof variable.key === 'string' && typeof variable.value === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(variable.key)).slice(0, 40).map((variable) => ({ key: variable.key, value: variable.value.slice(0, 8000) })) : [],
      createdAt: finite(item.createdAt, now, 0, Number.MAX_SAFE_INTEGER)
    })) : [],
    settings,
    projectPrefs: normalizeProjectPrefs(raw.projectPrefs, now),
    updatedAt: finite(raw.updatedAt, now, 0, Number.MAX_SAFE_INTEGER)
  }
}

export function terminalWorkspaceExportState(input: TerminalWorkspaceState): TerminalWorkspaceState {
  return normalizeTerminalWorkspace({
    ...input,
    sessions: input.sessions.map((session) => ({ ...session, outputSnapshot: undefined, outputSavedAt: undefined })),
    envProfiles: input.envProfiles.map((profile) => ({ ...profile, variables: profile.variables.map((variable) => ({ key: variable.key, value: '' })) }))
  })
}

interface TerminalWorkspaceStoreOptions {
  filePath: () => string
  encrypt?: (plain: string) => string
  decrypt?: (cipher: string) => string
}

export function createTerminalWorkspaceStore(options: TerminalWorkspaceStoreOptions): {
  load: () => TerminalWorkspaceState
  save: (state: TerminalWorkspaceState) => TerminalWorkspaceState
  clearSnapshots: () => TerminalWorkspaceState
} {
  const atomicWrite = (data: string): void => {
    const path = options.filePath()
    const temp = path + '.tmp'
    writeFileSync(temp, data, { mode: 0o600 })
    try { renameSync(temp, path) } catch { writeFileSync(path, data, { mode: 0o600 }) }
  }
  const load = (): TerminalWorkspaceState => {
    const path = options.filePath()
    if (!existsSync(path)) return defaultTerminalWorkspace()
    try {
      const text = readFileSync(path, 'utf8')
      const json = text.startsWith('enc:') && options.decrypt ? options.decrypt(text.slice(4)) : text
      return normalizeTerminalWorkspace(JSON.parse(json))
    } catch {
      try { copyFileSync(path, path.replace(/\.json$/, '.bad.json')) } catch { /* preserve best effort evidence */ }
      return defaultTerminalWorkspace()
    }
  }
  const save = (input: TerminalWorkspaceState): TerminalWorkspaceState => {
    const state = normalizeTerminalWorkspace({ ...input, updatedAt: Date.now() })
    if (state.settings.captureOutput && state.settings.redactOutput) {
      state.sessions = state.sessions.map((session) => session.outputSnapshot ? { ...session, outputSnapshot: redactTerminalText(session.outputSnapshot) } : session)
    }
    const plain = JSON.stringify(state)
    atomicWrite(options.encrypt ? `enc:${options.encrypt(plain)}` : plain)
    return state
  }
  const clearSnapshots = (): TerminalWorkspaceState => {
    const current = load()
    return save({ ...current, sessions: current.sessions.map((session) => ({ ...session, outputSnapshot: undefined, outputSavedAt: undefined })) })
  }
  return { load, save, clearSnapshots }
}
