// ⚡ 快捷指令：指令网格（点击即跑）+ 多步编辑器 + 运行浮层（日志流/确认闸/运行时输入/仓库选择/Agent 流式）。
// 三种造指令：步骤编辑器 · AI 大白话生成 · （建议入口留在 App 的活动分析里）。执行引擎在 logic/shortcuts.ts。
// 视觉层已重做至设计系统（ui/tokens + ui/components + lucide 语义图标）；功能逻辑零改动。

import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { motion } from 'framer-motion'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import type { RunLog, ShortcutDef, ShortcutStep, StepKind } from '../logic/shortcuts'
import { PRESET_SHORTCUTS, LEGACY_PRESET_IDS, runShortcut, needsRepo, GEN_SYSTEM, parseGenerated } from '../logic/shortcuts'
import { automationTriggerLabel } from '../logic/automation'
import { island } from '../bridge'
import { Markdown } from './Markdown'
import type { AutomationRule, WorkbenchProject, WorkflowRun } from '../types'
import { ProjectContextBar } from './ProjectContextBar'
import { Ico, type LucideIcon } from '../ui/icons'
import { Button, Chip, EmptyState, IconButton, Input, Switch } from '../ui/components'
import { fadeScaleIn, overlayPop, staggerContainer, staggerItem } from '../ui/motion'
import { accent, accent2, accentText, fill, FS, gradient, hairline, hueAccent, ink, R, sem, semBg, solidInk, SP, surface, text, tintSurface } from '../ui/tokens'

interface Props {
  projects: WorkbenchProject[]
  activeProjectId: string | null
  onSelectProject: (id: string | null) => void
  onCreateProject: (name: string, repoPath?: string) => void
  workflowRuns: WorkflowRun[]
  onRunComplete: (run: WorkflowRun) => void
  shortcuts: ShortcutDef[]
  onChange: (list: ShortcutDef[]) => void
  onAI: (system: string, user: string) => Promise<{ ok: boolean; text?: string; error?: string }>
  llmReady: boolean
  islandAction: (action: 'todo' | 'note' | 'ask', args: string) => string
  /** 「仓库」分区里钉的本地仓库（目标仓库下拉用） */
  repos: { path: string }[]
  autoRunId: string | null
  onAutoRunDone: () => void
  /** 手动运行真正结束后通知父层（用于延迟执行「发问答/切终端」等跳转） */
  onRunDone?: () => void
  /** 定时自动化：每日 HH:mm 触发的规则列表（编辑器在本页） */
  automations: AutomationRule[]
  onSetAutomations: (list: AutomationRule[]) => void
  /** R4 终端直发：把工作流的脚本步骤按顺序投递到终端分区当前会话（岛侧切分区+PTY 注入） */
  onRunInTerminal?: (commands: string[]) => void
  /** 运行/编辑浮层打开时上报，保持窗口可点击并让 Esc 优先关浮层（与便签同机制） */
  onOverlayChange?: (open: boolean) => void
}

interface AgentLive { text: string; tools: { label: string; detail?: string }[] }
interface RunState {
  name: string
  icon: string
  logs: RunLog[]
  active: boolean
  /** 总步数（仅用于进度条表现） */
  steps: number
  confirm?: { msg: string; resolve: (b: boolean) => void }
  input?: { label: string; resolve: (s: string | null) => void }
  repoPick?: { resolve: (s: string | null) => void }
  agentLive?: AgentLive | null
}

const GROUPS = ['开发验收', 'Git交付', 'Agent协作', 'MATLAB/Simulink', '需求文档', '自定义']
const GROUP_META: Record<string, { icon: string; hue: number }> = {
  开发验收: { icon: '✓', hue: 150 },
  Git交付: { icon: '⑂', hue: 75 },
  Agent协作: { icon: '◆', hue: 260 },
  'MATLAB/Simulink': { icon: '▦', hue: 30 },
  需求文档: { icon: '≡', hue: 205 },
  自定义: { icon: '⚡', hue: 320 }
}
/** 步骤类型：纯文本标签（原生 <option> 用）+ lucide 语义图标（卡片/步骤头用） */
const KIND_META: Record<StepKind, { label: string; icon: LucideIcon }> = {
  shell: { label: '脚本', icon: Ico.cli },
  open: { label: '打开', icon: Ico.link },
  clipboard: { label: '剪贴板', icon: Ico.copy },
  ai: { label: 'AI', icon: Ico.ai },
  agent: { label: '本地 Agent', icon: Ico.agent },
  island: { label: '岛内动作', icon: Ico.shortcuts },
  input: { label: '询问输入', icon: Ico.keyboard },
  confirm: { label: '确认', icon: Ico.approval }
}
const baseName = (p: string): string => p.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() || p
/** 终端直发的脚本步骤：解析 %repo%/%date%/%time%；残留 %prev%/%input%/%clip% 时标记不可直发。
 *  不能把带占位符的原始命令直接投进终端（曾把 `git -C "%repo%"` 原样发过去），也不能只发部分步骤。 */
const shellCommandsOf = (def: ShortcutDef, repo = ''): { cmds: string[]; unresolved: boolean } => {
  const now = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}`
  let unresolved = false
  const cmds: string[] = []
  for (const s of def.steps) {
    if (s.kind !== 'shell') continue
    let cmd = s.cmd.trim()
    if (!cmd) continue
    // 终端直发没有 per-step cwd / 仓库选择能力：这些命令不能假装能直发
    if (s.cwd?.trim()) { unresolved = true; continue }
    if (/%repo%/.test(cmd) && !repo) { unresolved = true; continue }
    cmd = cmd.replace(/%repo%/g, () => repo).replace(/%date%/g, () => date).replace(/%time%/g, () => time)
    if (/%[a-zA-Z]+%/.test(cmd)) { unresolved = true; continue }
    cmds.push(cmd.replace(/\r?\n/g, '; '))
  }
  return { cmds, unresolved }
}
const defaultStep = (kind: StepKind): ShortcutStep => {
  if (kind === 'shell') return { kind, cmd: '' }
  if (kind === 'open') return { kind, target: 'https://' }
  if (kind === 'clipboard') return { kind, op: 'write', text: '%prev%' }
  if (kind === 'ai') return { kind, system: '', prompt: '%prev%' }
  if (kind === 'agent') return { kind, engine: 'claude', prompt: '', useRepo: true }
  if (kind === 'island') return { kind, action: 'note', args: '%prev%' }
  if (kind === 'confirm') return { kind, message: '确认继续？' }
  return { kind: 'input', label: '' }
}

const inp: React.CSSProperties = { boxSizing: 'border-box', ...surface.inset(), borderRadius: R.sm, color: ink(1), fontSize: FS.small, padding: '6px 9px', outline: 'none', fontFamily: 'var(--font)' }

export function ShortcutsTab(p: Props): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState('')
  const [run, setRun] = useState<RunState | null>(null)
  const runScrollRef = useRef<HTMLDivElement | null>(null)
  // 日志/Agent 实时输出追加时若本来就在底部，跟随滚动；用户上翻查看历史时不抢滚动
  useEffect(() => {
    const el = runScrollRef.current
    if (!el) return
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) el.scrollTop = el.scrollHeight
  }, [run?.logs.length, run?.agentLive?.text])
  // 需要用户操作的卡片（确认/输入/选仓库）必须滚到可见处，否则运行看起来卡死
  useEffect(() => {
    const el = runScrollRef.current
    if (!el) return
    if (run?.confirm || run?.input || run?.repoPick) el.scrollTop = el.scrollHeight
  }, [run?.confirm, run?.input, run?.repoPick])
  const [edit, setEdit] = useState<ShortcutDef | null>(null)
  const [inputDraft, setInputDraft] = useState('')
  // AI 造指令
  const [genOpen, setGenOpen] = useState(false)
  const [genText, setGenText] = useState('')
  const [genBusy, setGenBusy] = useState(false)
  const [genErr, setGenErr] = useState('')
  // 删除指令二次确认 / 终端直发确认
  const [delArmId, setDelArmId] = useState<string | null>(null)
  const [termPending, setTermPending] = useState<{ name: string; cmds: string[] } | null>(null)
  // 编辑器放弃修改二次确认（AI 生成的指令被误点关闭时不能静默丢）
  const [discardArm, setDiscardArm] = useState(false)
  const editBaseline = useRef('')
  useEffect(() => {
    if (edit) editBaseline.current = JSON.stringify(edit)
    setDiscardArm(false)
    // 只在切换到另一条指令时重置基线；同一条编辑中的变化保持 dirty 判断
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edit?.id])
  useEffect(() => {
    if (!discardArm) return
    const t = setTimeout(() => setDiscardArm(false), 3000)
    return () => clearTimeout(t)
  }, [discardArm])
  useEffect(() => {
    if (!delArmId) return
    const t = setTimeout(() => setDelArmId(null), 2600)
    return () => clearTimeout(t)
  }, [delArmId])
  // 浮层打开状态上报 App：保证收起面板时浮层仍可点击，Esc 也不会误收起岛
  const overlayOpen = !!run || !!edit
  const overlayCb = useRef(p.onOverlayChange); overlayCb.current = p.onOverlayChange
  useEffect(() => {
    overlayCb.current?.(overlayOpen)
    return () => { overlayCb.current?.(false) }
  }, [overlayOpen])
  useEffect(() => {
    if (!overlayOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.isComposing || e.keyCode === 229) return // IME 取消候选不是关闭意图
      if (e.key !== 'Escape') return
      e.stopPropagation()
      if (run?.active) return // 运行中禁止 Esc 关闭：后台继续跑却看不见更危险
      if (run) setRun(null)
      else if (edit) {
        if (JSON.stringify(edit) !== editBaseline.current && !discardArm) { setDiscardArm(true); return }
        setDiscardArm(false)
        setEdit(null)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [overlayOpen, run, edit, discardArm])
  // 本地 Agent 流式事件分发（runId → sink）；当前运行的 agent 供「停止」按钮取消
  const agentSinks = useRef(new Map<string, (ev: { kind: string; text?: string; name?: string; detail?: string }) => void>())
  const agentRunRef = useRef<{ engine: 'claude' | 'codex'; runId: string } | null>(null)
  useEffect(() => island.onAgentCliEvent(({ runId, ev }) => agentSinks.current.get(runId)?.(ev)), [])
  const presetMigrated = useRef(false)
  useEffect(() => {
    if (presetMigrated.current) return
    presetMigrated.current = true
    const hasV2 = p.shortcuts.some((s) => s.id.startsWith('wf-'))
    const hasLegacy = p.shortcuts.some((s) => LEGACY_PRESET_IDS.has(s.id))
    if (!hasV2 && hasLegacy) {
      const keep = p.shortcuts.filter((s) => !LEGACY_PRESET_IDS.has(s.id))
      p.onChange([...keep, ...PRESET_SHORTCUTS])
    }
  }, [p])

  const filtered = useMemo(() => {
    let list = p.shortcuts
    if (group) list = list.filter((s) => s.group === group)
    const q = query.trim().toLowerCase()
    if (q) list = list.filter((s) => (s.name + (s.desc || '') + s.group + JSON.stringify(s.steps)).toLowerCase().includes(q))
    return [...list].sort((a, b) => b.runCount - a.runCount || a.name.localeCompare(b.name))
  }, [p.shortcuts, group, query])

  const runAgent = (engine: 'claude' | 'codex', prompt: string, cwd: string | undefined, onEvent?: (ev: { kind: string; text?: string; name?: string; detail?: string }) => void): Promise<{ ok: boolean; text?: string; error?: string }> =>
    new Promise((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = (r: { ok: boolean; text?: string; error?: string }): void => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        resolve(r)
      }
      void island.agentCliStream(engine, prompt, cwd).then((r) => {
        if (!r.ok || !r.runId) { finish({ ok: false, error: r.error }); return }
        const runId = r.runId
        agentRunRef.current = { engine, runId }
        const doneAgent = (res: { ok: boolean; text?: string; error?: string }): void => {
          if (agentRunRef.current?.runId === runId) agentRunRef.current = null
          finish(res)
        }
        // Agent 进程崩溃/永远不 returned 终止事件时，不能让运行浮层永久卡在"运行中"
        timer = setTimeout(() => {
          agentSinks.current.delete(runId)
          try { island.agentCliCancel(engine, runId) } catch { /* 主进程可能已退出 */ }
          onEvent?.({ kind: 'status', text: 'Agent 超时未返回' })
          doneAgent({ ok: false, error: 'Agent 执行超时（15 分钟未收到结束事件）' })
        }, 15 * 60_000)
        let text = ''
        agentSinks.current.set(runId, (ev) => {
          if (ev.kind === 'text') { text += ev.text || ''; onEvent?.(ev) }
          else if (ev.kind === 'tool' || ev.kind === 'status') onEvent?.(ev)
          else if (ev.kind === 'result' || ev.kind === 'error') {
            agentSinks.current.delete(runId)
            doneAgent(ev.kind === 'result' ? { ok: true, text: (text || ev.text || '').trim() } : { ok: false, error: ev.text })
          }
        })
      }).catch((err) => finish({ ok: false, error: err instanceof Error ? err.message : String(err) }))
    })

  const runIt = async (def: ShortcutDef): Promise<void> => {
    if (run?.active) return
    const startedAt = Date.now()
    const project = p.projects.find((x) => x.id === p.activeProjectId)
    const runtimeDef = project?.repoPath && needsRepo(def) && !def.repoPath ? { ...def, repoPath: project.repoPath } : def
    const logs: RunLog[] = []
    setRun({ name: def.name, icon: def.icon, logs: [], active: true, steps: def.steps.length })
    setInputDraft('')
    const ok = await runShortcut(runtimeDef, {
      ai: p.onAI,
      shell: (cmd, cwd) => island.shortcutShell(cmd, cwd),
      open: (t) => island.shortcutOpen(t),
      agent: runAgent,
      clipRead: () => island.clipReadText(),
      clipWrite: (t) => island.clipWriteText(t),
      islandAction: p.islandAction,
      askInput: (label) => new Promise((res) => setRun((r) => r && { ...r, input: { label, resolve: res } })),
      askRepo: () => new Promise((res) => setRun((r) => r && { ...r, repoPick: { resolve: res } })),
      askConfirm: (msg) => new Promise((res) => setRun((r) => r && { ...r, confirm: { msg, resolve: res } })),
      onLog: (l) => { logs.push(l); setRun((r) => r && { ...r, logs: [...logs] }) },
      // Agent 可能连续输出几十分钟：只保留尾部文本与最近工具，避免每个 delta 都把整段 Markdown 重渲染
      onAgentLive: (live) => setRun((r) => r && { ...r, agentLive: live ? { text: live.text.slice(-6000), tools: live.tools.slice(-20) } : null })
    })
    setRun((r) => r && { ...r, active: false, confirm: undefined, input: undefined, repoPick: undefined, agentLive: null })
    p.onChange(p.shortcuts.map((s) => (s.id === def.id ? { ...s, runCount: s.runCount + 1, lastRun: Date.now() } : s)))
    p.onRunComplete({
      id: `run-${startedAt}`,
      shortcutId: def.id,
      shortcutName: def.name,
      projectId: project?.id,
      repoPath: runtimeDef.repoPath,
      // 仓库选择取消时没有任何日志：同样算"已取消"而不是"失败"
      status: ok ? 'succeeded' : logs.length === 0 || logs.some((l) => l.error === '已取消') ? 'cancelled' : 'failed',
      startedAt,
      finishedAt: Date.now(),
      stepCount: def.steps.length,
      completedSteps: logs.filter((l) => l.ok).length,
      summary: logs.slice(-1)[0]?.output?.slice(0, 240) || logs.slice(-1)[0]?.error
    })
    p.onRunDone?.()
  }

  const autoHandledRef = useRef<string | null>(null)
  useEffect(() => {
    if (!p.autoRunId) { autoHandledRef.current = null; return }
    if (autoHandledRef.current === p.autoRunId) return
    // 手动运行还没结束：保持 autoRunId 不消费，等 run.active 变 false 后本 effect 再跑
    if (run?.active) return
    autoHandledRef.current = p.autoRunId
    const def = p.shortcuts.find((s) => s.id === p.autoRunId)
    if (!def) { p.onAutoRunDone(); return }
    // 跑完再通知父层消费下一个队列项；提前清空会让下一条被覆盖/丢弃
    void runIt(def).finally(() => p.onAutoRunDone())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.autoRunId, run?.active])

  const restorePresets = (): void => {
    const missing = PRESET_SHORTCUTS.filter((pre) => !p.shortcuts.some((s) => s.id === pre.id))
    if (missing.length) p.onChange([...p.shortcuts, ...missing])
  }
  const newId = (): string => 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
  const duplicate = (s: ShortcutDef): void => p.onChange([...p.shortcuts, { ...s, id: newId(), name: s.name + ' 副本', builtin: false, runCount: 0, lastRun: undefined }])
  const newShortcut = (): void => setEdit({ id: newId(), icon: '⚡', name: '', group: '自定义', desc: '', steps: [defaultStep('ai')], runCount: 0 })
  const editInvalid = !!edit && edit.steps.some((s) =>
    s.kind === 'shell' ? !s.cmd.trim()
      : s.kind === 'open' ? !s.target.trim()
        : s.kind === 'ai' ? !(s.system.trim() || s.prompt.trim())
          : s.kind === 'agent' ? !s.prompt.trim()
            : s.kind === 'island' ? !s.args.trim()
              : s.kind === 'input' ? !s.label.trim()
                : s.kind === 'confirm' ? !s.message.trim()
                  : false
  )
  const editDirty = !!edit && JSON.stringify(edit) !== editBaseline.current
  const tryCloseEdit = (): void => {
    if (!edit) return
    if (editDirty && !discardArm) { setDiscardArm(true); return }
    setDiscardArm(false); setEdit(null)
  }
  const saveEdit = (): void => {
    if (!edit || !edit.name.trim() || !edit.steps.length || editInvalid) return
    const cleaned: ShortcutDef = {
      ...edit,
      icon: Array.from(edit.icon.trim()).slice(0, 2).join('') || '⚡',
      name: edit.name.trim().slice(0, 24),
      desc: (edit.desc || '').trim().slice(0, 60)
    }
    const exists = p.shortcuts.some((s) => s.id === cleaned.id)
    p.onChange(exists ? p.shortcuts.map((s) => (s.id === cleaned.id ? cleaned : s)) : [...p.shortcuts, cleaned])
    setEdit(null)
  }
  const patchStep = (i: number, patch: Record<string, unknown>): void =>
    setEdit((e) => e && { ...e, steps: e.steps.map((s, si) => (si === i ? ({ ...s, ...patch } as ShortcutStep) : s)) })
  const moveStep = (i: number, dir: -1 | 1): void =>
    setEdit((e) => {
      if (!e) return e
      const j = i + dir
      if (j < 0 || j >= e.steps.length) return e
      const steps = [...e.steps]
      ;[steps[i], steps[j]] = [steps[j], steps[i]]
      return { ...e, steps }
    })

  const generate = async (): Promise<void> => {
    const t = genText.trim(); if (!t || genBusy) return
    if (!p.llmReady) { setGenErr('请先在设置里配置问答模型'); return }
    setGenBusy(true); setGenErr('')
    try {
      const r = await p.onAI(GEN_SYSTEM, t)
      if (!r.ok || !r.text) { setGenErr(r.error || '生成失败'); return }
      const def = parseGenerated(r.text)
      if (!def) { setGenErr('AI 返回的格式没解析出来，换个说法再试'); return }
      setGenOpen(false); setGenText(''); setEdit(def) // 进编辑器让用户过目/微调再保存
    } catch (err) {
      setGenErr(`生成失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setGenBusy(false)
    }
  }

  const runPct = run ? (run.steps > 0 ? Math.min(100, Math.round((run.logs.length / run.steps) * 100)) : 0) : 0
  const runFailed = run ? run.logs.some((l) => l.error) : false
  const activeRepoPath = p.projects.find((x) => x.id === p.activeProjectId)?.repoPath || ''

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: SP.md - 2 }}>
      <ProjectContextBar
        projects={p.projects}
        activeProjectId={p.activeProjectId}
        onSelect={p.onSelectProject}
        onCreate={p.onCreateProject}
        label="执行上下文"
        detail="当前项目仓库会自动传给需要仓库的工作流"
      />
      <AutomationsEditor automations={p.automations} onChange={p.onSetAutomations} shortcuts={p.shortcuts} />
      {/* 工程工作流概览 */}
      <div style={{ display: 'grid', gridTemplateColumns: '1.35fr repeat(3, 1fr)', gap: 0.5, overflow: 'hidden', borderRadius: R.lg, background: hairline(0.07) }}>
        <div style={{ padding: '10px 12px', background: fill(2), display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Ico.shortcuts size={13} strokeWidth={2} style={{ color: accentText(), flex: 'none' }} />
            <span style={{ ...text.subtitle(), fontSize: FS.body }}>工程工作流</span>
          </div>
          <div style={{ marginTop: 3, ...text.faint() }}>质量 · 交付 · 模型 · 需求</div>
        </div>
        {[
          { n: p.shortcuts.filter((s) => s.builtin).length, l: '核心流程' },
          { n: p.repos.length, l: '已接仓库' },
          { n: p.shortcuts.reduce((sum, s) => sum + s.runCount, 0), l: '累计执行' }
        ].map((x) => (
          <div key={x.l} style={{ padding: '9px 10px', background: fill(2), display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
            <span style={{ ...text.num(FS.title), lineHeight: 1 }}>{x.n}</span>
            <span style={{ marginTop: 3, ...text.faint() }}>{x.l}</span>
          </div>
        ))}
      </div>

      {p.workflowRuns.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, overflowX: 'auto', paddingBottom: 1 }} className="ai-scroll">
          <span style={{ flex: 'none', display: 'inline-flex', alignItems: 'center', gap: 4, ...text.overline() }}>
            <Ico.history size={10} strokeWidth={2} />最近执行
          </span>
          {p.workflowRuns.filter((x) => !p.activeProjectId || x.projectId === p.activeProjectId).slice(0, 4).map((x) => {
            const st = x.status === 'succeeded' ? { c: sem.calm, I: Ico.done } : x.status === 'failed' ? { c: sem.danger, I: Ico.close } : { c: sem.warn, I: Ico.pause }
            return (
              <span key={x.id} title={x.summary || x.shortcutName} style={{ flex: 'none', display: 'inline-flex', alignItems: 'center', gap: 4, maxWidth: 170, padding: '3px 9px', borderRadius: R.pill, background: semBg(st.c, 0.12), color: st.c, fontSize: 10, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                <st.I size={10} strokeWidth={2.5} style={{ flex: 'none' }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{x.shortcutName} · {x.completedSteps}/{x.stepCount}</span>
              </span>
            )
          })}
        </div>
      )}

      {/* 顶栏：搜索 + AI 造 + 新建 */}
      <div style={{ display: 'flex', gap: 6 }}>
        <Input value={query} onChange={setQuery} placeholder="搜索指令…" icon={Ico.search} style={{ flex: 1 }} />
        <Button
          icon={Ico.ai}
          onClick={() => setGenOpen((v) => !v)}
          title="用大白话描述，AI 帮你搭一条指令"
          variant={genOpen ? 'primary' : 'ghost'}
          // 用与主按钮同一套配对 token：浅色主题下"中亮渐变 + 近白文字"实测只有 2.79:1（对比度审计硬失败），
          // 而 gradient.primary() 是亮渐变配**深色**文字（onPrimary），这套是审计通过的
          style={genOpen ? undefined : { background: gradient.primary(), color: gradient.onPrimary(), border: `0.5px solid ${accent(0.7, 0.3)}` }}
        >AI 造</Button>
        <Button icon={Ico.add} onClick={newShortcut}>新建</Button>
      </div>

      {/* AI 造指令 */}
      {genOpen && (
        <motion.div variants={fadeScaleIn} initial={false} animate="animate" style={{ display: 'flex', flexDirection: 'column', gap: 7, padding: SP.md, ...surface.card(), border: `0.5px solid ${accent(0.7, 0.3)}` }}>
          <textarea value={genText} onChange={(e) => setGenText(e.target.value)} placeholder={'大白话描述你想一键完成的重复操作，比如：\n· 把剪贴板里的报错发给 Codex 在我的项目里修\n· 选中的英文段落翻译成中文再存成便签\n· 生成今天的 git 提交并直接提交'} rows={3} className="ai-scroll" style={{ ...inp, width: '100%', resize: 'none', lineHeight: 1.55, maxHeight: 110 }} />
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Button sm variant="primary" icon={genBusy ? undefined : Ico.ai} disabled={!genText.trim() || genBusy} onClick={() => void generate()}>{genBusy ? '生成中…' : '生成指令'}</Button>
            {genErr && <span style={{ color: sem.warn, fontSize: FS.tiny }}>{genErr}</span>}
            <span style={{ flex: 1 }} />
            <span style={text.faint()}>生成后进编辑器，可微调再保存</span>
          </div>
        </motion.div>
      )}

      {/* 分组 + 恢复预置 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
        <Chip active={group === ''} onClick={() => setGroup('')}>全部 {p.shortcuts.length}</Chip>
        {GROUPS.map((gr) => {
          const n = p.shortcuts.filter((s) => s.group === gr).length
          return n > 0 ? <Chip key={gr} active={group === gr} onClick={() => setGroup(group === gr ? '' : gr)}>{gr} {n}</Chip> : null
        })}
        <span style={{ flex: 1 }} />
        {PRESET_SHORTCUTS.some((pre) => !p.shortcuts.some((s) => s.id === pre.id)) && (
          <Chip icon={Ico.refresh} onClick={restorePresets} title="把删掉的预置指令补回来">恢复预置</Chip>
        )}
      </div>

      {/* 终端直发确认：脚本会直接进真实终端执行，必须先展示命令再发送 */}
      {termPending && (
        <div style={{ padding: 9, ...surface.card(), border: `0.5px solid ${semBg(sem.warn, 0.45)}`, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: sem.warn, fontSize: FS.small, fontWeight: 700 }}>
            <Ico.term size={12} strokeWidth={2} />终端直发 ·《{termPending.name}》
          </div>
          <div style={{ ...text.faint(), fontSize: FS.tiny, lineHeight: 1.5 }}>
            将把 {termPending.cmds.length} 条脚本按顺序发送到终端分区当前会话；AI / Agent 步骤不参与。请确认命令无误：
          </div>
          <pre className="ai-scroll" style={{ margin: 0, maxHeight: 110, overflowY: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word', padding: '7px 9px', ...surface.inset(), borderRadius: R.sm, ...text.mono(9.5), color: ink(1) }}>{termPending.cmds.join('\n---\n')}</pre>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button sm variant="warn" icon={Ico.play} onClick={() => { p.onRunInTerminal?.(termPending.cmds); setTermPending(null) }}>发送到终端</Button>
            <Button sm variant="ghost" onClick={() => setTermPending(null)}>取消</Button>
          </div>
        </div>
      )}

      {filtered.length === 0 && (
        <EmptyState icon={Ico.shortcuts} title="没有匹配的指令" />
      )}

      {/* 指令网格 */}
      <motion.div variants={staggerContainer} initial={false} animate="animate" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: SP.sm }}>
        {filtered.map((s) => {
          const meta = GROUP_META[s.group] || GROUP_META['自定义']
          const term = p.onRunInTerminal ? shellCommandsOf(s, s.repoPath || activeRepoPath) : null
          return (
          <motion.div key={s.id} variants={staggerItem} className="ai-card shortcut-card" tabIndex={0} role="button" aria-label={`运行指令：${s.name}`} onClick={() => void runIt(s)} onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void runIt(s) } }} style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: 6, padding: '11px 12px', ...surface.card(), background: `linear-gradient(90deg, oklch(0.72 0.1 ${meta.hue} / .55) 0, oklch(0.72 0.1 ${meta.hue} / .55) 2.5px, ${fill(2)} 2.5px)`, cursor: 'pointer' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ width: 24, height: 24, borderRadius: R.sm, display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 'none', fontSize: 13, background: tintSurface(String(meta.hue), .72, true), color: hueAccent(String(meta.hue), .12) }}>{s.icon}</span>
              <span style={{ flex: 1, minWidth: 0, ...text.subtitle(), fontSize: FS.body, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</span>
              {s.steps.some((x) => x.kind === 'agent') && <span title="调用本地 Agent" style={{ display: 'inline-flex', color: sem.focus }}><Ico.agent size={11} strokeWidth={2} /></span>}
              {needsRepo(s) && <span title="需要选目标仓库" style={{ display: 'inline-flex', color: ink(3) }}><Ico.repos size={11} strokeWidth={2} /></span>}
            </div>
            {s.desc && <div style={{ ...text.faint(), fontSize: 10.5, lineHeight: 1.5, overflow: 'hidden', textOverflow: 'ellipsis', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' } as React.CSSProperties}>{s.desc}</div>}
            <div style={{ ...text.faint(), minHeight: 13 }}>{s.steps.length} 步{s.runCount > 0 ? ` · ${s.runCount} 次` : ''}</div>
            <div className="row-acts shortcut-acts" style={{ alignItems: 'center', gap: 6 }} onClick={(e) => e.stopPropagation()}>
              {p.onRunInTerminal && term && term.cmds.length > 0 && !term.unresolved && (
                <IconButton icon={Ico.term} title="在终端执行：脚本步骤按顺序发送到终端分区当前会话（AI/Agent 步骤不参与；发送前需确认）" onClick={() => setTermPending({ name: s.name, cmds: term.cmds })} size={22} color={sem.calm} />
              )}
              <IconButton icon={Ico.play} title="运行" onClick={() => void runIt(s)} size={22} color={sem.calm} />
              <IconButton icon={Ico.edit} title="编辑" onClick={() => setEdit({ ...s, steps: s.steps.map((x) => ({ ...x })) })} size={22} />
              <IconButton icon={Ico.copy} title="复制一份" onClick={() => duplicate(s)} size={22} />
              <IconButton
                icon={Ico.del}
                title={delArmId === s.id ? '再点一次彻底删除（不可恢复）' : '删除指令（需二次确认）'}
                onClick={() => {
                  if (delArmId === s.id) { setDelArmId(null); p.onChange(p.shortcuts.filter((x) => x.id !== s.id)) }
                  else setDelArmId(s.id)
                }}
                size={22}
                color={delArmId === s.id ? sem.warn : sem.danger}
              />
            </div>
          </motion.div>
          )
        })}
      </motion.div>

      {/* 运行浮层 */}
      {run && createPortal(
        <div data-solid onMouseDown={() => { if (!run.active) setRun(null) }} style={{ position: 'fixed', inset: 0, zIndex: 226, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'oklch(var(--overlay-mask-l) 0.02 var(--ths) / .55)', backdropFilter: 'blur(4px)', animation: 'ai-fadein .15s ease' }}>
          <motion.div variants={overlayPop} initial="initial" animate="animate" onMouseDown={(e) => e.stopPropagation()} style={{ width: 'min(580px, 90vw)', maxHeight: '80vh', display: 'flex', flexDirection: 'column', overflow: 'hidden', ...surface.overlay(), borderRadius: R.xl }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '12px 15px', borderBottom: `0.5px solid ${hairline(0.08)}` }}>
              <span style={{ fontSize: 15 }}>{run.icon}</span>
              <span style={{ flex: 1, ...text.subtitle() }}>{run.name}</span>
              {run.active
                ? <span style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '3px 9px', borderRadius: R.pill, background: semBg(sem.run, 0.14), color: sem.run, fontSize: 10, fontWeight: 700 }}>
                    <span style={{ width: 6, height: 6, borderRadius: 999, background: sem.run, boxShadow: `0 0 7px ${sem.run}`, animation: 'ai-dotpulse 1.2s ease-in-out infinite' }} />运行中 · {run.logs.length}/{run.steps}
                  </span>
                : <IconButton icon={Ico.close} onClick={() => setRun(null)} size={24} />}
              {run.active && run.agentLive && agentRunRef.current && (
                <Button sm variant="warn" onClick={() => {
                  const a = agentRunRef.current
                  if (!a) return
                  try { island.agentCliCancel(a.engine, a.runId) } catch { /* 主进程可能已退出 */ }
                  agentRunRef.current = null
                }}>停止 Agent</Button>
              )}
            </div>
            {/* 运行进度条 */}
            <div style={{ height: 3, background: fill(3), flex: 'none' }}>
              <motion.div animate={{ width: `${runPct}%` }} transition={{ duration: 0.3, ease: 'easeOut' }} style={{ height: '100%', borderRadius: R.pill, background: run.active ? sem.run : runFailed ? sem.danger : sem.calm, boxShadow: `0 0 8px ${run.active ? sem.run : runFailed ? sem.danger : sem.calm}` }} />
            </div>
            <div ref={runScrollRef} className="ai-scroll" style={{ flex: 1, overflowY: 'auto', padding: '12px 15px', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {run.logs.map((l, i) => (
                <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                    <span style={{ display: 'inline-flex', flex: 'none', color: l.ok ? sem.calm : sem.danger }}>
                      {l.ok ? <Ico.done size={12} strokeWidth={2.25} /> : <Ico.close size={12} strokeWidth={2.25} />}
                    </span>
                    <span style={{ color: ink(1), fontSize: FS.small, fontWeight: 600 }}>{l.label}</span>
                    {l.error && <span style={{ color: sem.danger, fontSize: FS.tiny }}>{l.error}</span>}
                  </div>
                  {l.output && (
                    <div className="ai-scroll" style={{ marginLeft: 19, padding: '7px 10px', ...surface.inset(), borderRadius: R.sm, fontSize: FS.small, lineHeight: 1.55, maxHeight: 260, overflowY: 'auto' }}>
                      {l.kind === 'ai' || l.kind === 'agent' ? <Markdown text={l.output} noRemoteImages /> : <pre style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', ...text.mono(FS.tiny), color: ink(1) }}>{l.output}</pre>}
                    </div>
                  )}
                </div>
              ))}
              {/* Agent 流式实时区 */}
              {run.agentLive && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5, padding: '9px 11px', borderRadius: R.md, background: semBg(sem.focus, 0.12), border: `0.5px solid ${semBg(sem.focus, 0.35)}` }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: sem.focus, fontSize: FS.tiny, fontWeight: 700 }}>
                    <Ico.agent size={12} strokeWidth={2} />Agent 执行中
                    <span style={{ width: 6, height: 6, borderRadius: 999, background: sem.focus, boxShadow: `0 0 7px ${sem.focus}`, animation: 'ai-dotpulse 1.2s ease-in-out infinite' }} />
                  </div>
                  {run.agentLive.tools.slice(-6).map((t, ti) => (
                    <div key={ti} style={{ display: 'flex', alignItems: 'baseline', gap: 6, fontSize: 10 }}>
                      <span style={{ flex: 'none', color: ink(1), fontWeight: 600 }}>{t.label}</span>
                      {t.detail && <span style={{ flex: 1, minWidth: 0, ...text.mono(9.5), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.detail}</span>}
                    </div>
                  ))}
                  {run.agentLive.text && <div style={{ marginTop: 2, maxHeight: 160, overflow: 'hidden', fontSize: FS.tiny, lineHeight: 1.5, color: ink(2), display: 'flex', flexDirection: 'column-reverse' }}><div><Markdown text={run.agentLive.text} noRemoteImages /></div></div>}
                </div>
              )}
              {run.active && !run.confirm && !run.input && !run.repoPick && run.logs.length === 0 && !run.agentLive && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, ...text.faint(), fontSize: FS.small }}>
                  <span style={{ width: 6, height: 6, borderRadius: 999, background: sem.run, animation: 'ai-dotpulse 1.2s ease-in-out infinite' }} />准备中…
                </div>
              )}

              {/* 仓库选择 */}
              {run.repoPick && (
                <div style={{ padding: 11, borderRadius: R.md, ...surface.card(), border: `0.5px solid ${accent(0.65, 0.35)}`, display: 'flex', flexDirection: 'column', gap: 7 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: accentText(0.9, 0.95), fontSize: FS.small, fontWeight: 700 }}>
                    <Ico.repos size={12} strokeWidth={2} />选择目标仓库
                  </div>
                  {p.repos.length === 0
                    ? <div style={{ color: sem.warn, fontSize: FS.tiny, lineHeight: 1.6 }}>「仓库」分区里还没钉本地仓库。先去 <b>仓库 › 本地</b> 添加一个，或在指令编辑里填目标仓库路径。</div>
                    : p.repos.map((r) => (
                      <div key={r.path} className="hv" onClick={() => { const rp = run.repoPick; setRun((x) => x && { ...x, repoPick: undefined }); rp?.resolve(r.path) }} style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '7px 10px', borderRadius: R.sm, cursor: 'pointer', background: fill(2) }}>
                        <Ico.repos size={12} strokeWidth={1.75} style={{ color: accentText(0.85, 0.8), flex: 'none' }} />
                        <span style={{ flex: 1, minWidth: 0, color: ink(1), fontSize: FS.small, fontWeight: 600 }}>{baseName(r.path)}</span>
                        <span style={{ ...text.mono(9), opacity: 0.6, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 200 }}>{r.path}</span>
                      </div>
                    ))}
                  <div className="hv" onClick={() => { const rp = run.repoPick; setRun((x) => x && { ...x, repoPick: undefined }); rp?.resolve(null) }} style={{ alignSelf: 'flex-start', ...text.faint(), cursor: 'pointer' }}>取消运行</div>
                </div>
              )}
              {/* 确认闸 */}
              {run.confirm && (
                <div style={{ padding: 11, borderRadius: R.md, background: semBg(sem.warn, 0.14), border: `0.5px solid ${semBg(sem.warn, 0.4)}`, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: sem.warn, fontSize: FS.small, fontWeight: 700 }}>
                    <Ico.approval size={13} strokeWidth={2} />请确认
                  </div>
                  <pre className="ai-scroll" style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', ...text.mono(FS.tiny), color: ink(1), maxHeight: 160, overflowY: 'auto', padding: '7px 9px', ...surface.inset(), borderRadius: R.sm }}>{run.confirm.msg}</pre>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <Button variant="warn" icon={Ico.done} onClick={() => { const c = run.confirm; setRun((r) => r && { ...r, confirm: undefined }); c?.resolve(true) }} style={{ flex: 1 }}>执行</Button>
                    <Button variant="ghost" onClick={() => { const c = run.confirm; setRun((r) => r && { ...r, confirm: undefined }); c?.resolve(false) }} style={{ flex: 1 }}>取消</Button>
                  </div>
                </div>
              )}
              {/* 运行时输入 */}
              {run.input && (
                <div style={{ padding: 11, borderRadius: R.md, ...surface.card(), border: `0.5px solid ${accent(0.65, 0.35)}`, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: accentText(0.9, 0.95), fontSize: FS.small, fontWeight: 700 }}>
                    <Ico.keyboard size={12} strokeWidth={2} />{run.input.label}
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <Input autoFocus value={inputDraft} onChange={setInputDraft} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && inputDraft.trim()) { const ip = run.input; setRun((r) => r && { ...r, input: undefined }); setInputDraft(''); ip?.resolve(inputDraft.trim()) } }} style={{ flex: 1 }} />
                    <Button sm variant="primary" onClick={() => { if (!inputDraft.trim()) return; const ip = run.input; setRun((r) => r && { ...r, input: undefined }); setInputDraft(''); ip?.resolve(inputDraft.trim()) }}>继续</Button>
                    <Button sm variant="ghost" onClick={() => { const ip = run.input; setRun((r) => r && { ...r, input: undefined }); setInputDraft(''); ip?.resolve(null) }}>取消</Button>
                  </div>
                </div>
              )}
              {!run.active && run.logs.length > 0 && (
                <div style={{ display: 'flex', gap: 8, marginTop: 2 }}>
                  {run.logs[run.logs.length - 1]?.output && <Button sm variant="ghost" icon={Ico.copy} onClick={() => { void navigator.clipboard?.writeText(run.logs[run.logs.length - 1].output || '').catch(() => {}) }}>复制结果</Button>}
                  <Button sm variant="ghost" onClick={() => setRun(null)}>关闭</Button>
                </div>
              )}
            </div>
          </motion.div>
        </div>,
        document.body
      )}

      {/* 编辑器浮层 */}
      {edit && createPortal(
        <div data-solid style={{ position: 'fixed', inset: 0, zIndex: 225, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'oklch(var(--overlay-mask-l) 0.02 var(--ths) / .55)', backdropFilter: 'blur(4px)', animation: 'ai-fadein .15s ease' }}>
          <motion.div variants={overlayPop} initial="initial" animate="animate" onMouseDown={(e) => e.stopPropagation()} style={{ width: 'min(600px, 92vw)', maxHeight: '86vh', display: 'flex', flexDirection: 'column', overflow: 'hidden', ...surface.overlay(), borderRadius: R.xl }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 15px', borderBottom: `0.5px solid ${hairline(0.08)}` }}>
              <Ico.shortcuts size={15} strokeWidth={2} style={{ color: accentText(), flex: 'none' }} />
              <span style={{ flex: 1, ...text.subtitle() }}>{p.shortcuts.some((s) => s.id === edit.id) ? '编辑指令' : '新建指令'}</span>
              <IconButton icon={Ico.close} onClick={tryCloseEdit} size={24} />
            </div>
            <div className="ai-scroll" style={{ flex: 1, overflowY: 'auto', padding: '12px 15px', display: 'flex', flexDirection: 'column', gap: 9 }}>
              <div style={{ display: 'flex', gap: 6 }}>
                <input value={edit.icon} onChange={(e) => setEdit((x) => x && { ...x, icon: e.target.value })} title="图标（emoji）" style={{ ...inp, width: 44, textAlign: 'center' }} />
                <input value={edit.name} onChange={(e) => setEdit((x) => x && { ...x, name: e.target.value })} placeholder="指令名称" style={{ ...inp, flex: 1, fontWeight: 700 }} />
                <select value={edit.group} onChange={(e) => setEdit((x) => x && { ...x, group: e.target.value })} style={{ ...inp, width: 84 }}>
                  {GROUPS.map((gr) => <option key={gr} value={gr}>{gr}</option>)}
                </select>
              </div>
              <input value={edit.desc || ''} onChange={(e) => setEdit((x) => x && { ...x, desc: e.target.value })} placeholder="一句话说明（可空）" style={inp} />
              {/* 目标仓库（指令用了 %repo% 或有 useRepo 的 agent 步骤时才显示） */}
              {needsRepo(edit) && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', borderRadius: R.sm, background: fill(1) }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: ink(2), fontSize: FS.tiny, flex: 'none' }}>
                    <Ico.repos size={11} strokeWidth={2} />目标仓库
                  </span>
                  <select value={edit.repoPath || ''} onChange={(e) => setEdit((x) => x && { ...x, repoPath: e.target.value })} style={{ ...inp, flex: 1 }}>
                    <option value="">每次运行时选</option>
                    {p.repos.map((r) => <option key={r.path} value={r.path}>{baseName(r.path)}</option>)}
                  </select>
                </div>
              )}
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, color: ink(2), fontSize: FS.tiny, cursor: 'pointer' }}>
                <input type="checkbox" checked={!!edit.trusted} onChange={(e) => setEdit((x) => x && { ...x, trusted: e.target.checked })} style={{ accentColor: accent(0.75) }} />
                <Ico.approval size={11} strokeWidth={2} style={{ color: sem.warn, flex: 'none' }} />
                信任此指令：脚本步骤免确认（rm/del/shutdown/git push 等危险命令仍强制确认）
              </label>
              <div style={{ ...text.faint(), fontSize: 9.5, lineHeight: 1.6, padding: '6px 9px', ...surface.inset(), borderRadius: R.sm }}>
                变量：<code>%clip%</code> 剪贴板 · <code>%prev%</code> 上一步输出 · <code>%input%</code> 询问的输入 · <code>%repo%</code> 选定仓库 · <code>%date%</code>/<code>%time%</code>
              </div>
              {edit.steps.map((s, i) => {
                const KindIco = KIND_META[s.kind].icon
                return (
                <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 10, ...surface.inset(), borderRadius: R.md }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: accentText(0.85, 0.85), fontSize: 10, fontWeight: 800 }}>
                      <KindIco size={11} strokeWidth={2} />步骤 {i + 1}
                    </span>
                    <select value={s.kind} onChange={(e) => setEdit((x) => x && { ...x, steps: x.steps.map((st, si) => (si === i ? defaultStep(e.target.value as StepKind) : st)) })} style={{ ...inp, width: 118, padding: '4px 6px' }}>
                      {(Object.keys(KIND_META) as StepKind[]).map((k) => <option key={k} value={k}>{KIND_META[k].label}</option>)}
                    </select>
                    <span style={{ flex: 1 }} />
                    <IconButton icon={ChevronUp} onClick={() => moveStep(i, -1)} size={20} title="上移" />
                    <IconButton icon={ChevronDown} onClick={() => moveStep(i, 1)} size={20} title="下移" />
                    <IconButton icon={Ico.close} onClick={() => setEdit((x) => x && { ...x, steps: x.steps.filter((_, si) => si !== i) })} size={20} color={sem.danger} title="删除步骤" />
                  </div>
                  {s.kind === 'shell' && (<>
                    <textarea value={s.cmd} onChange={(e) => patchStep(i, { cmd: e.target.value })} placeholder="PowerShell 脚本（支持变量）" rows={3} className="ai-scroll" style={{ ...inp, width: '100%', resize: 'none', ...text.mono(FS.tiny), color: ink(1), lineHeight: 1.5 }} />
                    <input value={s.cwd || ''} onChange={(e) => patchStep(i, { cwd: e.target.value })} placeholder="工作目录（可空；可用 %repo%）" style={{ ...inp, fontSize: 10 }} />
                  </>)}
                  {s.kind === 'open' && <input value={s.target} onChange={(e) => patchStep(i, { target: e.target.value })} placeholder="https://… 或 路径（支持 %home% %repo%）" style={inp} />}
                  {s.kind === 'clipboard' && (
                    <div style={{ display: 'flex', gap: 6 }}>
                      <select value={s.op} onChange={(e) => patchStep(i, { op: e.target.value })} style={{ ...inp, width: 90 }}><option value="read">读取</option><option value="write">写入</option></select>
                      {s.op === 'write' && <input value={s.text || ''} onChange={(e) => patchStep(i, { text: e.target.value })} placeholder="写入内容（默认 %prev%）" style={{ ...inp, flex: 1 }} />}
                    </div>
                  )}
                  {s.kind === 'ai' && (<>
                    <input value={s.system} onChange={(e) => patchStep(i, { system: e.target.value })} placeholder="给 AI 的指示，如：翻译成英文，只输出译文" style={inp} />
                    <input value={s.prompt} onChange={(e) => patchStep(i, { prompt: e.target.value })} placeholder="输入内容模板（默认 %prev%）" style={inp} />
                  </>)}
                  {s.kind === 'agent' && (<>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <select value={s.engine} onChange={(e) => patchStep(i, { engine: e.target.value })} style={{ ...inp, width: 130 }}><option value="claude">Claude Code</option><option value="codex">Codex</option></select>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 5, color: ink(2), fontSize: 10, cursor: 'pointer' }}>
                        <input type="checkbox" checked={s.useRepo !== false} onChange={(e) => patchStep(i, { useRepo: e.target.checked })} style={{ accentColor: accent(0.75) }} />在选定仓库(%repo%)里执行
                      </label>
                    </div>
                    <textarea value={s.prompt} onChange={(e) => patchStep(i, { prompt: e.target.value })} placeholder="派给本地 Agent 的任务（支持 %prev% %input% %clip%）" rows={3} className="ai-scroll" style={{ ...inp, width: '100%', resize: 'none', lineHeight: 1.5 }} />
                  </>)}
                  {s.kind === 'island' && (
                    <div style={{ display: 'flex', gap: 6 }}>
                      <select value={s.action} onChange={(e) => patchStep(i, { action: e.target.value })} style={{ ...inp, width: 100 }}><option value="todo">建待办</option><option value="note">存便签</option><option value="ask">发问答</option></select>
                      <input value={s.args} onChange={(e) => patchStep(i, { args: e.target.value })} placeholder="内容模板（便签首行=标题）" style={{ ...inp, flex: 1 }} />
                    </div>
                  )}
                  {s.kind === 'input' && <input value={s.label} onChange={(e) => patchStep(i, { label: e.target.value })} placeholder="问用户什么？" style={inp} />}
                  {s.kind === 'confirm' && <input value={s.message} onChange={(e) => patchStep(i, { message: e.target.value })} placeholder="确认提示（支持 %prev% 展示内容）" style={inp} />}
                </div>
                )
              })}
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                {(Object.keys(KIND_META) as StepKind[]).map((k) => {
                  const AddIco = KIND_META[k].icon
                  return (
                    <Chip key={k} icon={AddIco} onClick={() => setEdit((x) => x && { ...x, steps: [...x.steps, defaultStep(k)] })}>{KIND_META[k].label}</Chip>
                  )
                })}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '11px 15px', borderTop: `0.5px solid ${hairline(0.08)}` }}>
              <Button variant="ghost" icon={Ico.play} onClick={() => { if (edit.name.trim() && edit.steps.length && !editInvalid) void runIt(edit) }} title="不保存，直接试跑一遍">测试运行</Button>
              {editInvalid && <span style={{ color: sem.warn, fontSize: FS.tiny }}>有步骤缺少必填内容</span>}
              {discardArm && <span style={{ color: sem.warn, fontSize: FS.tiny }}>有未保存修改，再点一次「放弃修改」</span>}
              <span style={{ flex: 1 }} />
              <Button variant="ghost" onClick={tryCloseEdit}>{discardArm ? '放弃修改' : '取消'}</Button>
              <Button variant="primary" onClick={saveEdit} disabled={!edit.name.trim() || !edit.steps.length || editInvalid}>保存指令</Button>
            </div>
          </motion.div>
        </div>,
        document.body
      )}
    </div>
  )
}

/** 定时自动化编辑器：每日 HH:mm 触发一条动作；触发窗口与补跑判定在 logic/automation.ts */
function AutomationsEditor({ automations, onChange, shortcuts }: { automations: AutomationRule[]; onChange: (list: AutomationRule[]) => void; shortcuts: ShortcutDef[] }): React.JSX.Element {
  const [open, setOpen] = useState(automations.some((r) => r.enabled))
  const patch = (id: string, next: Partial<AutomationRule>): void => onChange(automations.map((r) => (r.id === id ? { ...r, ...next } : r)))
  const add = (): void => {
    const id = 'auto-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5)
    // 没有任何指令时"运行工作流"是空引用，默认改成写待办，至少触发时有可见结果
    const action: AutomationRule['action'] = shortcuts.length ? { kind: 'shortcut', shortcutId: shortcuts[0].id } : { kind: 'todo', text: '自动化任务' }
    onChange([...automations, { id, name: '自动化任务 ' + (automations.length + 1), enabled: true, trigger: { kind: 'daily', time: '09:30' }, action }])
    setOpen(true)
  }
  const selectStyle = { background: fill(1), border: `0.5px solid ${hairline(0.15)}`, borderRadius: R.sm, color: ink(1), fontSize: FS.small, padding: '5px 7px', outline: 'none', minWidth: 0 } as React.CSSProperties
  return (
    <div style={{ ...surface.section(), padding: '9px 11px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
        <Ico.shortcuts size={13} strokeWidth={2} style={{ color: accentText(), flex: 'none' }} />
        <span style={{ ...text.subtitle(), fontSize: FS.small }}>定时自动化</span>
        <span style={text.faint()}>每日定时到点执行（启动补跑错过的任务），或由「Agent 会话结束 / 番茄钟专注结束 / 会议开始前 / 会议结束后」事件触发</span>
        <span style={{ flex: 1 }} />
        <Button sm variant="ghost" onClick={add}>新建</Button>
        <IconButton icon={open ? ChevronUp : ChevronDown} title={open ? '收起' : '展开'} onClick={() => setOpen((v) => !v)} />
      </div>
      {open && (
        <div style={{ display: 'flex', flexDirection: 'column', marginTop: 8 }}>
          {automations.length === 0 && <span style={{ ...text.faint(), fontSize: FS.tiny }}>还没有自动化任务——例如每天 9:30 自动跑「项目全量体检」、Agent 会话结束自动建一条复盘待办，或会议结束自动把纪要草稿存成便签。</span>}
          {automations.map((rule) => {
            const target = rule.action.kind === 'shortcut' ? rule.action.shortcutId : ''
            return (
              <div key={rule.id} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 0', borderTop: `0.5px solid ${hairline(0.07)}`, flexWrap: 'wrap' }}>
                <Switch on={rule.enabled} onChange={(on) => patch(rule.id, { enabled: on })} />
                <select value={rule.trigger.kind} onChange={(e) => {
                  const kind = e.target.value as AutomationRule['trigger']['kind']
                  const next: AutomationRule['trigger'] =
                    kind === 'daily' ? { kind: 'daily', time: '09:30' }
                      : kind === 'meeting-start' ? { kind: 'meeting-start', leadMin: 5 }
                        : { kind } as AutomationRule['trigger']
                  patch(rule.id, { trigger: next } as Partial<AutomationRule>)
                }} style={selectStyle} title="触发时机">
                  <option value="daily">每日定时</option>
                  <option value="agent-end">Agent 会话结束</option>
                  <option value="pomo-end">番茄钟专注结束</option>
                  <option value="meeting-start">会议开始前</option>
                  <option value="meeting-end">会议结束后</option>
                </select>
                {rule.trigger.kind === 'daily' && (
                  <input type="time" value={rule.trigger.time} onChange={(e) => patch(rule.id, { trigger: { kind: 'daily', time: e.target.value || '09:30' } })} style={selectStyle} title="每日触发时间" />
                )}
                {rule.trigger.kind === 'meeting-start' && (
                  <input type="number" min={1} max={120} value={rule.trigger.leadMin} onChange={(e) => patch(rule.id, { trigger: { kind: 'meeting-start', leadMin: Math.min(120, Math.max(1, Number(e.target.value) || 5)) } })} style={{ ...selectStyle, width: 62 }} title="提前分钟数（1-120）" />
                )}
                <span style={{ ...text.faint(), fontSize: 9, flex: 'none' }} title="当前触发时机">{automationTriggerLabel(rule.trigger)}</span>
                <input value={rule.name} onChange={(e) => patch(rule.id, { name: e.target.value })} placeholder="任务名" style={{ ...selectStyle, width: 110 }} />
                <select value={rule.action.kind} onChange={(e) => {
                  const kind = e.target.value as AutomationRule['action']['kind']
                  const next = kind === 'shortcut' ? { kind, shortcutId: shortcuts[0]?.id || '' } : { kind, text: '' }
                  patch(rule.id, { action: next } as Partial<AutomationRule>)
                }} style={selectStyle}>
                  <option value="shortcut" disabled={shortcuts.length === 0}>运行工作流</option>
                  <option value="todo">写待办</option>
                  <option value="note">存便签</option>
                </select>
                {rule.action.kind === 'shortcut' ? (
                  <select value={target} onChange={(e) => patch(rule.id, { action: { kind: 'shortcut', shortcutId: e.target.value } })} style={{ ...selectStyle, flex: 1, minWidth: 140 }}>
                    {target && !shortcuts.some((s2) => s2.id === target) && <option value={target}>（工作流已删除，请重选）</option>}
                    {shortcuts.map((s2) => <option key={s2.id} value={s2.id}>{s2.icon} {s2.name}</option>)}
                  </select>
                ) : (
                  <input value={rule.action.text} onChange={(e) => patch(rule.id, { action: rule.action.kind === 'todo' ? { kind: 'todo', text: e.target.value } : { kind: 'note', text: e.target.value } })} placeholder={rule.action.kind === 'todo' ? '待办内容（首行可写项目 @名）' : '便签内容（首行=标题）'} style={{ ...selectStyle, flex: 1, minWidth: 160 }} />
                )}
                <IconButton icon={X} size={27} title="删除此定时任务" onClick={() => onChange(automations.filter((r) => r.id !== rule.id))} />
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
