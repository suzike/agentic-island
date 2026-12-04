// 可视化编排工作台（Super-Agent 的"完全态设置"）：把 rules.json 的四层自定义
// ——事件来源 / 规则（回路）/ Agent / 通知通道——做成表单，草稿用官方 `agent-autoloop check`
// 校验通过才允许保存；保存时自动备份原文件、tmp+rename 原子替换，中台几秒内热载生效。
//
// 三条边界（对应 AGENTS.md 约束 28 的同族要求）：
// 1. 编辑器是**合并式**的：改已知字段时保留对象上用户手写的其它键（只在显式删除时才删键）。
// 2. rules.json 是严格 JSON（上游 JSON.parse）——这里不自作主张写注释，JSON 视图可复制可校对。
// 3. 远程中台（地址不是本机）没有本地文件可编辑——入口由上层禁用并说明。

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Copy, FolderGit2, Plus, RefreshCw, Save, Trash2, X } from 'lucide-react'
import type { AutoloopAgentDef, AutoloopChannelDef, AutoloopRuleDef, AutoloopRules, AutoloopSourceDef, SuperRuleIslandSettings, SuperVerifyConfig } from '../../../shared/protocol'
import { island } from '../bridge'
import { validSourceId } from '../../../shared/super-source'
import { clearAllFormatDrafts, clearFormatDraft } from '../logic/super-format-draft'
import { Button, EmptyState, Input, Switch } from '../ui/components'
import { Ico } from '../ui/icons'
import { SuperVerifyEditor } from './SuperVerifyEditor'
import { describeCron } from '../logic/cronDesc'
import { SuperSourceKeys } from './SuperSourceKeys'
import { SuperSourceEmit } from './SuperSourceEmit'
import { SuperSourceRaw } from './SuperSourceRaw'
import { SuperElsewhere } from './SuperElsewhere'
import { SuperRuleTemplates } from './SuperRuleTemplates'
import { SuperChainComposer } from './SuperChainComposer'
import { SuperAiComposer, type AiBundleResult, type AiReplaceResult, type AiRollbackResult } from './SuperAiComposer'
import { SuperChainGraph } from './SuperChainGraph'
import { SuperRoutingDiagnostics } from './SuperRoutingDiagnostics'
import { SuperToolMatrix } from './SuperToolMatrix'
import { buildBundle, buildChain, messageOf, prettyChain, type ChainBundleDoc, type ChainDoc, type ChainSeed } from '../logic/chainComposer'
import type { PackTemplateInfo } from '../logic/aiOrchestrator'
import { SuperProfilePanel } from './SuperProfilePanel'
import type { ProfileSide } from '../logic/reviewGate'
import { packCompanions, packTemplates as flattenPackTemplates, useDomainPacks, type PackCompanion } from '../logic/domainPacks'
import { FOLDER_POLLER, SOURCE_TEMPLATES, folderChainJson, matlabSerial, sourceFromTemplate } from '../logic/studioPresets'
import { accentText, accent, fill, FS, gradient, hairline, ink, R, sem, semBg, surface, text } from '../ui/tokens'

export type StudioNav = 'general' | 'sources' | 'agents' | 'channels' | 'rules' | 'elsewhere' | 'matrix' | 'json'

interface SuperConfigStudioProps {
  onClose: () => void
  /** 保存成功后通知外层刷新快照（中台几秒内热载） */
  onSaved?: () => void
  /** 打开时落在哪个分组（流水线节点跳转会用到） */
  initialNav?: StudioNav
  /** 打开时直达 AI 编排面板（全岛入口：命令面板「AI 编排：说出需求…」） */
  initialAiOpen?: boolean
  /** 打开时预填的需求文本（终端「转 AI 编排」把失败现场灌进来） */
  initialRequirement?: string
  /** 诊断 → 修订：直接进入该规则修订态（问题描述预填诊断建议） */
  initialReviseRule?: string
  initialProblem?: string
  initialChain?: ChainSeed
  profileSide: ProfileSide
  onProfileSave: (side: ProfileSide) => void
  recentCwds: string[]
  demo: boolean
  /** 问答模型是否就绪（AI 编排面板的入口闸；App 传入） */
  llmReady: boolean
  liveSchedules: { name: string; every: string | null; next: number | null }[]
  /** R8-6 结论卡「在终端查看」：App 切到终端分区并以只读视图呈现该轮次输出摘要 */
  onOpenTerminalRun?: (title: string, text: string) => void
}

const NAV: { key: StudioNav; label: string; icon: typeof Ico.plan; desc: string }[] = [
  { key: 'general', label: '全局', icon: Ico.settings, desc: '时区、先问哪些事、默认通道' },
  { key: 'sources', label: '事件来源', icon: Ico.rss, desc: '世界怎么变成事件' },
  { key: 'agents', label: 'Agent', icon: Ico.agent, desc: '谁来干活（任意 CLI）' },
  { key: 'channels', label: '通道', icon: Ico.bell, desc: '卡片送到哪' },
  { key: 'rules', label: '规则 / 回路', icon: Ico.plan, desc: '什么事件 → 交给谁 → 哪个目录' },
  { key: 'elsewhere', label: '别处任务', icon: Ico.clock, desc: '托管在别处的定时任务（Codex Cloud 等），增删改' },
  { key: 'matrix', label: '工具矩阵', icon: Ico.grid, desc: 'Agent × 工具族：只读扫描 + 人工标注' },
  { key: 'json', label: 'JSON 校对', icon: Ico.history, desc: '完整原文与复制' }
]

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T

/** 小控件：字段行 */
function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
      <span style={{ ...text.overline(), color: ink(3) }}>{label}{hint ? <span style={{ color: ink(4), fontWeight: 400 }}> · {hint}</span> : null}</span>
      {children}
    </label>
  )
}

/** 样式化的原生 select（项目无通用 Select；原生下拉在 Electron 里行为最稳） */
function Sel({ value, onChange, children, style }: { value: string; onChange: (v: string) => void; children: React.ReactNode; style?: React.CSSProperties }): React.JSX.Element {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      style={{
        ...surface.inset(), color: ink(1), fontSize: FS.small, fontFamily: 'inherit',
        padding: '0 8px', height: 30, outline: 'none', border: 0, minWidth: 0, ...style
      }}
    >
      {children}
    </select>
  )
}

function Area({ value, onChange, placeholder, rows = 3 }: { value: string; onChange: (v: string) => void; placeholder?: string; rows?: number }): React.JSX.Element {
  return (
    <textarea
      value={value}
      rows={rows}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      style={{
        ...surface.inset(), width: '100%', boxSizing: 'border-box', resize: 'vertical',
        color: ink(1), fontSize: FS.small, lineHeight: 1.5, fontFamily: 'inherit',
        padding: '7px 9px', outline: 'none', border: 0, minHeight: 54
      }}
    />
  )
}

/** 标签输入（askFirst 这类字符串列表） */
function TagInput({ values, onChange, placeholder }: { values: string[]; onChange: (v: string[]) => void; placeholder?: string }): React.JSX.Element {
  const [text, setText] = useState('')
  const add = (): void => {
    const t = text.trim()
    if (!t) return
    if (!values.includes(t)) onChange([...values, t])
    setText('')
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
        {values.map((v) => (
          <span key={v} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 4px 2px 9px', borderRadius: R.pill, background: semBg(sem.warn, 0.14), color: ink(1), fontSize: 10 }}>
            {v}
            <button type="button" onClick={() => onChange(values.filter((x) => x !== v))} style={{ border: 0, background: 'transparent', color: ink(3), cursor: 'pointer', display: 'grid', placeItems: 'center', padding: 2 }}>
              <X size={9} strokeWidth={2.5} />
            </button>
          </span>
        ))}
      </div>
      <Input value={text} onChange={setText} placeholder={placeholder || '输入后回车添加'} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add() } }} />
    </div>
  )
}

export function SuperConfigStudio({ onClose, onSaved, initialNav, initialAiOpen, initialRequirement, initialReviseRule, initialProblem, initialChain, profileSide, onProfileSave, recentCwds, demo, llmReady, liveSchedules, onOpenTerminalRun }: SuperConfigStudioProps): React.JSX.Element {
  const [nav, setNav] = useState<StudioNav>(initialNav || 'rules')
  const [draft, setDraft] = useState<AutoloopRules | null>(null)
  const [path, setPath] = useState('')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState<'load' | 'check' | 'save' | null>(null)
  const [check, setCheck] = useState<{ ok: boolean; error?: string } | null>(null)
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null)
  const [reloadArmed, setReloadArmed] = useState(false)
  const [closeArmed, setCloseArmed] = useState(false)
  const [chain, setChain] = useState<{ seed?: ChainSeed } | null>(() => initialChain ? { seed: initialChain } : null)
  const [resumeStep, setResumeStep] = useState<number | null>(null)
  const [pendingSide, setPendingSide] = useState<ProfileSide | null>(null)
  const [sourcePreset, setSourcePreset] = useState('http')
  const [savedNames, setSavedNames] = useState<string[]>([])
  // 入站映射只在规则保存成功后对账；编辑期的改名先记在这里，放弃改动时自然作废。
  const sourceRenames = useRef<Map<string, string>>(new Map())
  const savedSourceIds = useRef<string[]>([])
  const [formatsNonce, setFormatsNonce] = useState(0)
  const [rulesSavedNonce, setRulesSavedNonce] = useState(0)
  const [formatDirtyIds, setFormatDirtyIds] = useState<Set<string>>(new Set())
  const reportFormatDirty = useCallback((id: string, dirty: boolean): void => {
    setFormatDirtyIds((prev) => {
      if (dirty === prev.has(id)) return prev
      const next = new Set(prev)
      if (dirty) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])
  // AI 编排面板（自然语言 → 候选链路）：与链路向导互斥；向导保存命中 AI 候选时经 aiNotify 回传面板
  const [aiOpen, setAiOpen] = useState(initialAiOpen === true)
  const aiPendingRule = useRef<string | null>(null)
  const aiNotify = useRef<((rules: AutoloopRules, ruleName: string) => void) | null>(null)
  const { packs } = useDomainPacks()
  const packInfos = useMemo<PackTemplateInfo[]>(
    () => flattenPackTemplates(packs).map(t => ({ id: t.id, label: t.label, ...(t.desc ? { desc: t.desc } : {}) })),
    [packs]
  )
  // Domain Pack v2：自然语言任务种子 → AI 编排输入态 chips（只预填，用户可改写）
  const planSeeds = useMemo(
    () => packs.flatMap(p => (p.planSeeds || []).map(s => ({ label: s.label, requirement: s.requirement }))).slice(0, 6),
    [packs]
  )
  useEffect(() => {
    if (chain) return
    let active = true
    island.superDraftGet().then(({ draft }) => {
      const step = draft?.step
      if (active) setResumeStep(typeof step === 'number' && step >= 1 && step <= 5 ? step : null)
    }).catch(() => { if (active) setResumeStep(null) })
    return () => { active = false }
  }, [chain])

  const openChain = (seed?: ChainSeed): void => {
    if (busy) return
    if (aiOpen) { setToast({ ok: false, text: 'AI 编排面板打开中——先关闭它，再用链路向导。' }); return }
    if (dirty) { setToast({ ok: false, text: '请先保存当前表单，或用「重载」放弃改动，再打开链路向导。' }); return }
    setChain({ seed })
  }

  /** AI 面板交候选给向导前的闸：表单脏/忙时给理由（面板会显示，toast 被浮层盖住看不见） */
  const aiChainGate = (): string | null => {
    if (busy) return '正在读写 rules.json，请稍候再试。'
    if (dirty) return '编排表单有未保存改动——先「保存并生效」或「重载」，再把候选交给向导。'
    return null
  }

  /** AI 流保存成功（面板回调）：刷新草稿与外层快照。不动 pendingSide（修订流的验证门迁移已入队）。 */
  const handleAiSaved = (rules: AutoloopRules): void => {
    setDraft(clone(rules)); setSavedNames(rules.rules.map(r => r.name)); setDirty(false); setCheck({ ok: true })
    onSaved?.()
  }

  /**
   * 修订态保存（AI 面板）：读最新盘上规则 → buildChain replaceRule 原位替换 → 官方 check 保存。
   * 替换目标的旧验证配置照 stageVerify 模式由这里处理：跟随新名迁移进 pendingSide；
   * AI 给了 verify 则即时写岛侧验证门（与 saveReviewedChain 同口径）。规则已保存但验证门失败时带 warn 返回。
   */
  /** 规则已落盘后对账入站映射：改名迁移 + 删除清理。失败不回滚规则，但必须显式告知。 */
  const syncSourceFormats = async (saved: AutoloopRules): Promise<{ ok: boolean; error?: string; renamed: boolean; moved: boolean; jsonChanged: boolean }> => {
    // 规则已落盘：让展开中的来源卡重读密钥/保存状态，不必手动点“刷新状态”。
    setRulesSavedNonce(n => n + 1)
    const renames = [...sourceRenames.current].map(([from, to]) => ({ from, to }))
    const nextIds = Object.keys(saved.sources || {})
    const previous = new Set(savedSourceIds.current)
    const added = nextIds.filter((id) => !previous.has(id))
    const removed = [...previous].filter((id) => !nextIds.includes(id))
    // 没有卡片改名、却同时少了旧编号又多了新编号：多半是 JSON 页签直接改名，映射不会自动迁移。
    const jsonChanged = renames.length === 0 && added.length > 0 && removed.length > 0
    savedSourceIds.current = nextIds
    try {
      const r = await island.superSourceFormatsReconcile({ renames, sources: nextIds })
      if (!r.ok) return { ok: false, error: r.error || '未知原因', renamed: false, moved: false, jsonChanged }
      sourceRenames.current.clear()
      setFormatsNonce(n => n + 1)
      return { ok: true, renamed: (r.renamed?.length ?? 0) > 0, moved: (r.moved?.length ?? 0) > 0, jsonChanged }
    } catch { return { ok: false, error: '无法连接主进程', renamed: false, moved: false, jsonChanged } }
  }
  const saveAiReplace = async (doc: ChainDoc, replaceRule: string): Promise<AiReplaceResult> => {
    const gate = aiChainGate()
    if (gate) return { ok: false, error: gate }
    let result: ReturnType<typeof buildChain>
    try {
      const fresh = await island.superRulesRead()
      if (!fresh.ok || !fresh.rules) return { ok: false, error: fresh.error || '未读到最新 rules.json，未写入' }
      result = buildChain(fresh.rules, doc, false, { replaceRule })
    } catch (e) { return { ok: false, error: messageOf(e) } }
    const saved = await island.superRulesSave(prettyChain(result.rules))
    if (!saved.ok) return { ok: false, error: saved.error || '保存被官方 check 拒绝——原文件未改动' }
    const rules = saved.rules || result.rules
    const newName = result.rule.name
    let warn = ''
    if (result.verify) {
      try {
        const v = await island.superVerifySet(newName, result.verify)
        if (!v.ok) warn = `规则已保存，但验证门未写入：${v.error || '未知原因'}`
      } catch (e) { warn = `规则已保存，但验证门未写入：${messageOf(e)}` }
    } else if (newName !== replaceRule && side.verifyConfigs?.[replaceRule]) {
      // 只改名：旧验证配置跟随新名字即时迁移，行为不断档
      try { await island.superVerifySet(newName, side.verifyConfigs[replaceRule]) } catch { warn = '规则已保存，但旧验证配置未能跟随新名字' }
    }
    if (side.verifyConfigs && Object.hasOwn(side.verifyConfigs, replaceRule)) {
      const { [replaceRule]: cfg, ...rest } = side.verifyConfigs
      setPendingSide({ ...side, verifyConfigs: { ...rest, [newName]: result.verify ?? cfg } })
      setDirty(true)
    }
    const formats = await syncSourceFormats(rules)
    if (!formats.ok) warn = `规则已保存，但入站映射未同步：${formats.error || '未知原因'}`
    else if (formats.renamed) warn = warn ? `${warn}；来源编号已变，旧 API 密钥不会自动迁移` : '规则已保存；来源编号已变，旧 API 密钥不会自动迁移'
    else if (formats.jsonChanged) warn = warn ? `${warn}；JSON 页签改名不会迁移入站映射/密钥` : '规则已保存；JSON 页签改名不会迁移入站映射/密钥'
    return { ok: true, rules, ruleName: newName, ...(warn ? { warn } : {}) }
  }

  // ===== 多规则 Bundle：读最新 → buildBundle（只引用已有资源）→ 整批官方 check → 原子写盘 → 逐条验证门 =====
  const saveAiBundle = async (bundle: ChainBundleDoc): Promise<AiBundleResult> => {
    const gate = aiChainGate()
    if (gate) return { ok: false, error: gate }
    let freshRules: AutoloopRules
    let built: ReturnType<typeof buildBundle>
    try {
      const fresh = await island.superRulesRead()
      if (!fresh.ok || !fresh.rules) return { ok: false, error: fresh.error || '未读到最新 rules.json，未写入' }
      freshRules = fresh.rules
      built = buildBundle(freshRules, bundle)
    } catch (e) {
      return { ok: false, error: messageOf(e) }
    }
    const next: AutoloopRules = { ...freshRules, rules: [...freshRules.rules, ...built.rules] }
    const saved = await island.superRulesSave(prettyChain(next))
    if (!saved.ok) return { ok: false, error: saved.error || '保存被官方 check 拒绝——原文件未改动' }
    const rules = saved.rules || next
    const warns: string[] = []
    if (built.verify) {
      for (const r of built.rules) {
        try {
          const v = await island.superVerifySet(r.name, built.verify)
          if (!v.ok) warns.push(`${r.name}：${v.error || '验证门未写入'}`)
        } catch (e) { warns.push(`${r.name}：${messageOf(e)}`) }
      }
    }
    const formats = await syncSourceFormats(rules)
    if (!formats.ok) warns.push(`入站映射未同步：${formats.error || '未知原因'}`)
    else if (formats.renamed) warns.push('来源编号已变，旧 API 密钥不会自动迁移')
    else if (formats.jsonChanged) warns.push('JSON 页签改名不会迁移入站映射/密钥')
    setDraft(clone(rules))
    setSavedNames(rules.rules.map(r => r.name))
    setDirty(false)
    setPendingSide(null)
    setCheck({ ok: true })
    onSaved?.()
    return {
      ok: true,
      rules,
      ruleNames: built.rules.map(r => r.name),
      ...(warns.length ? { warn: `规则已保存；验证门部分失败：${warns.join('；')}` } : {})
    }
  }

  // ===== 计划回滚：只替换"仍绑定到该计划"的规则；任一缺失/脱离绑定即拒绝，绝不覆盖手工改动 =====
  const rollbackAiPlan = async (planId: string, revision: number): Promise<AiRollbackResult> => {
    const gate = aiChainGate()
    if (gate) return { ok: false, error: gate }
    const p = await island.superPlanGet(planId, revision)
    if (!p.ok || !p.plan) return { ok: false, error: p.error || '计划读取失败' }
    const artifact = p.plan.compiledArtifacts?.find(a => a.target === 'autoloop-rules')
    if (!artifact?.rules?.length) return { ok: false, error: '该版本没有编译产物，不能回滚' }
    const names = artifact.rules.map(r => r.name)
    const fresh = await island.superRulesRead()
    if (!fresh.ok || !fresh.rules) return { ok: false, error: fresh.error || '未读到最新 rules.json，未回滚' }
    const missing = names.filter(n => !fresh.rules!.rules.some(r => r.name === n))
    if (missing.length) return { ok: false, error: `规则已不存在：${missing.join('、')}（回滚会变成新增，已拒绝）` }
    const bindings = await island.superPlanBindings()
    if (!bindings.ok) return { ok: false, error: bindings.error || '读取计划绑定失败' }
    for (const n of names) {
      const b = (bindings.bindings || []).find(x => x.rule === n)
      if (!b || b.planId !== planId) return { ok: false, error: `规则「${n}」当前未绑定到该计划，拒绝覆盖手工改动` }
    }
    const byName = new Map(artifact.rules.map(r => [r.name, r]))
    const nextRules = fresh.rules.rules.map(r => byName.get(r.name) ? { ...byName.get(r.name)! } : r)
    const next: AutoloopRules = { ...fresh.rules, rules: nextRules }
    const saved = await island.superRulesSave(prettyChain(next))
    if (!saved.ok) return { ok: false, error: saved.error || '保存被官方 check 拒绝——原文件未改动' }
    const rules = saved.rules || next
    const warns: string[] = []
    if (artifact.verify) {
      for (const n of names) {
        try {
          const r = await island.superVerifySet(n, artifact.verify)
          if (!r.ok) warns.push(`${n}：${r.error || '写入失败'}`)
        } catch (e) { warns.push(`${n}：${String((e as Error)?.message || e)}`) }
      }
    }
    const formats = await syncSourceFormats(rules)
    if (!formats.ok) warns.push(`入站映射未同步：${formats.error || '未知原因'}`)
    else if (formats.renamed) warns.push('来源编号已变，旧 API 密钥不会自动迁移')
    else if (formats.jsonChanged) warns.push('JSON 页签改名不会迁移入站映射/密钥')
    await island.superPlanMark(planId, revision, 'deployed', { ruleNames: names })
    for (const n of names) {
      try { await island.superPlanBind(planId, revision, p.hash || '', n) } catch { /* 绑定失败不影响规则已回滚 */ }
    }
    setDraft(clone(rules))
    setSavedNames(rules.rules.map(r => r.name))
    setDirty(false)
    setPendingSide(null)
    setCheck({ ok: true })
    onSaved?.()
    return { ok: true, ...(warns.length ? { warn: `规则已回滚；验证门部分失败：${warns.join('；')}` } : {}) }
  }

  const load = useCallback(async (): Promise<void> => {
    sourceRenames.current.clear()
    clearAllFormatDrafts()
    setFormatDirtyIds(new Set())
    setBusy('load'); setLoadError(null); setCheck(null)
    try {
      const r = await island.superRulesRead()
      setPath(r.path)
      if (r.ok && r.rules) {
        setDraft(clone(r.rules)); setDirty(false); setPendingSide(null)
        setSavedNames(r.rules.rules.map(r => r.name))
        savedSourceIds.current = Object.keys(r.rules.sources || {})
      } else {
        setDraft(null); setLoadError(r.error || '读取失败')
      }
    } catch (e) {
      setDraft(null); setLoadError(String((e as Error)?.message || e).slice(0, 240))
    } finally { setBusy(null) }
  }, [])
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 5000)
    return () => clearTimeout(t)
  }, [toast])

  /** 合并式更新：保留用户手写的未知键 */
  const patch = useCallback((fn: (d: AutoloopRules) => AutoloopRules): void => {
    setDraft((d) => {
      if (!d) return d
      setDirty(true); setCheck(null)
      return fn(clone(d))
    })
  }, [])

  const side = pendingSide ?? profileSide
  const stageVerify = (rule: string, cfg: SuperVerifyConfig): void => {
    setPendingSide({ ...side, verifyConfigs: { ...side.verifyConfigs, [rule]: cfg } })
    setDirty(true); setCheck(null)
  }
  const json = useMemo(() => (draft ? JSON.stringify(draft, null, 2) : ''), [draft])
  // 保存期间用户可能继续编辑：用版本快照判断，别拿点击时的结果覆盖新草稿
  const jsonRef = useRef(json); jsonRef.current = json

  /**
   * 安全重命名条目编号（sources/agents/channels）：改名同时**同步所有引用**，
   * 否则一条规则会突然指向不存在的来源/Agent。冲突时不动并提示。
   */
  const renameKey = useCallback((kind: 'sources' | 'agents' | 'channels', from: string, to: string): void => {
    const next = to.trim()
    if (!draft || !next || next === from) return
    if (kind === 'sources' && formatDirtyIds.has(from)) {
      setToast({ ok: false, text: '先保存或清除未保存的入站映射编辑，再改来源编号' })
      return
    }
    if (kind === 'sources' && (!validSourceId(next) || ['constructor', 'prototype'].includes(next))) {
      setToast({ ok: false, text: '来源编号须是小写字母开头的字母/数字/短横线，且不能是 schedule、constructor 或 prototype' })
      return
    }
    const table = (kind === 'sources' ? draft.sources : kind === 'agents' ? draft.agents : (draft.channels || {})) as Record<string, unknown>
    if (Object.hasOwn(table, next)) {
      setToast({ ok: false, text: `编号「${next}」已被占用` })
      return
    }
    patch((d) => {
      const out: AutoloopRules = { ...d }
      const moved: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(table)) moved[k === from ? next : k] = v
      if (kind === 'sources') out.sources = moved as AutoloopRules['sources']
      else if (kind === 'agents') out.agents = moved as AutoloopRules['agents']
      else out.channels = moved as NonNullable<AutoloopRules['channels']>
      // 引用同步
      if (kind === 'sources') {
        out.rules = d.rules.map((r) => ({
          ...r,
          when: r.when?.source === from ? { ...r.when, source: next } : r.when,
          emits: r.emits?.source === from ? { ...r.emits, source: next } : r.emits
        }))
        if (d.elsewhere) out.elsewhere = d.elsewhere.map((e) => (e.source === from ? { ...e, source: next } : e))
      } else if (kind === 'agents') {
        out.rules = d.rules.map((r) => (r.to === from ? { ...r, to: next } : r))
        if (d.elsewhere) out.elsewhere = d.elsewhere.map((e) => (e.to === from ? { ...e, to: next } : e))
      } else {
        if (d.defaultChannels) out.defaultChannels = d.defaultChannels.map((c) => (c === from ? next : c))
        out.rules = d.rules.map((r) => (r.channels ? { ...r, channels: r.channels.map((c) => (c === from ? next : c)) } : r))
      }
      return out
    })
    if (kind === 'sources') {
      // 折叠成"最初编号 → 当前编号"；保存成功后主进程再按它对账入站映射。
      const map = sourceRenames.current
      let origin: string | undefined
      for (const [key, value] of map) if (value === from) { origin = key; break }
      if (origin) {
        if (origin === next) map.delete(origin)
        else map.set(origin, next)
      } else map.set(from, next)
    }
    if (kind === 'sources') clearFormatDraft(from)
    setToast({ ok: true, text: `已改名 ${from} → ${next}，并同步了引用；保存后生效` })
  }, [draft, patch, formatDirtyIds])

  const doCheck = async (): Promise<void> => {
    if (!draft) return
    setBusy('check')
    try {
      const r = await island.superRulesValidate(json)
      setCheck(r)
    } catch { setCheck({ ok: false, error: '未收到校验结果；草稿仍保留。' }) }
    finally { setBusy(null) }
  }
  const doSave = async (): Promise<void> => {
    if (!draft) return
    const startJson = json
    setBusy('save')
    try {
      const r = await island.superRulesSave(json)
      if (r.ok) {
        const saved = r.rules || draft
        const changedDuring = jsonRef.current !== startJson
        setSavedNames(saved.rules.map(rule => rule.name))
        // 保存期间的新编辑保留在草稿里，不能拿旧结果覆盖并标成干净
        if (!changedDuring) { setDraft(clone(saved)); setDirty(false) }
        if (pendingSide) onProfileSave(pendingSide)
        setPendingSide(null); setCheck({ ok: true })
        const formats = await syncSourceFormats(saved)
        if (changedDuring) {
          setToast({ ok: true, text: '已保存点击时的版本；保存期间的新编辑已保留，请再次保存' })
        } else {
          setToast(formats.ok
            ? { ok: true, text: `已保存${r.backupPath ? `（原文件备份：${r.backupPath.split(/[\\/]/).pop()}）` : ''} · 中台几秒内自动生效${formats.moved ? ' · 入站映射已迁移' : ''}${formats.renamed ? ' · 来源编号已变，旧 API 密钥不会自动迁移，请为新编号重新生成' : ''}${formats.jsonChanged ? ' · 来源编号集合经 JSON 编辑变化：JSON 改名不会迁移映射/密钥，请改用来源卡或重新保存映射' : ''}` }
            : { ok: false, text: `规则已保存，但入站映射未同步：${formats.error || '未知原因'}` })
        }
        onSaved?.()
      } else {
        setCheck({ ok: false, error: r.error })
        setToast({ ok: false, text: '保存被拒绝——先修正校验问题（原文件未改动）' })
      }
    } catch (e) {
      setToast({ ok: false, text: String((e as Error)?.message || e).slice(0, 240) })
    } finally { setBusy(null) }
  }
  const agentIds = draft ? Object.keys(draft.agents || {}) : []
  const sourceIds = draft ? Object.keys(draft.sources || {}) : []
  const channelIds = draft ? Object.keys(draft.channels || {}) : []
  // 首建以实际读取的本地文件为准：离线快照、缺文件以及删空但未保存的表单都不是首建。
  const firstChain = !!draft && !dirty && !savedNames.length && !draft.rules.length

  // AI 编排面板：常驻挂载（向导打开时被盖在下面），保存命中 AI 候选时面板要还活着才能接手试跑/结论卡。
  // key 稳定持有：两个 return 分支里 aiPanel 的兄弟位置不同（链路分支在前、主分支在后），
  // 无 key 时关闭向导（chain→null 切分支）会把它当成不同位置的节点卸载重建——结论卡/会话状态全部丢失。
  const aiPanel = aiOpen && draft ? (
    <div key="ai-composer-holder" data-ai-composer-holder="" style={{ position: 'fixed', inset: 0, zIndex: 60, display: 'flex', flexDirection: 'column', overflow: 'hidden', background: 'oklch(var(--panel-l) var(--surface-c) var(--ths))', color: ink(1) }}>
      <SuperAiComposer
        base={draft}
        packTemplates={packInfos}
        planSeeds={planSeeds}
        llmReady={llmReady}
        demo={demo}
        initialRequirement={initialRequirement}
        initialReviseRule={initialReviseRule}
        initialProblem={initialProblem}
        onClose={() => { setAiOpen(false); aiPendingRule.current = null; aiNotify.current = null }}
        onSaved={handleAiSaved}
        openChain={(seed, aiRuleName) => { aiPendingRule.current = aiRuleName || null; setChain({ seed }) }}
        chainGate={aiChainGate}
        saveReplace={saveAiReplace}
        saveBundle={saveAiBundle}
        rollbackPlan={rollbackAiPlan}
        bindNotify={cb => { aiNotify.current = cb }}
        onOpenTerminalRun={onOpenTerminalRun}
      />
    </div>
  ) : null

  if (chain && draft) return (
    <>
      {aiPanel}
      <div data-config-studio style={{ position: 'fixed', inset: 0, zIndex: 60, display: 'flex', flexDirection: 'column', overflow: 'auto', background: 'oklch(var(--panel-l) var(--surface-c) var(--ths))', color: ink(1) }}>
        <SuperChainComposer base={draft} seed={chain.seed} recentCwds={recentCwds} demo={demo}
          skills={[...new Set(draft.rules.map(r => r.skill).filter((s): s is string => !!s))]}
          onSaved={saved => {
            setDraft(clone(saved)); setSavedNames(saved.rules.map(r => r.name)); setDirty(false); setPendingSide(null); setCheck({ ok: true }); onSaved?.()
            // 向导也会新增来源/规则：同样刷新密钥状态并清理已删除来源的映射。
            void syncSourceFormats(saved).then((formats) => {
              if (!formats.ok) setToast({ ok: false, text: `规则已保存，但入站映射未同步：${formats.error || '未知原因'}` })
              else if (formats.jsonChanged) setToast({ ok: false, text: '规则已保存；JSON 页签改名不会迁移入站映射/密钥' })
            })
            // 「来自 AI 流」的判定：交给向导的候选规则名出现在保存结果里 → 通知面板接手（自动试跑/结论卡）
            const aiName = aiPendingRule.current
            if (aiName && saved.rules.some(r => r.name === aiName)) {
              aiPendingRule.current = null
              aiNotify.current?.(saved, aiName)
            }
          }}
          onClose={() => { setChain(null); setNav('rules') }} />
      </div>
    </>
  )

  return (
    <>
      <div
        data-config-studio
        style={{
          position: 'fixed', inset: 0, zIndex: 60, display: 'flex', flexDirection: 'column',
          background: 'oklch(var(--panel-l, 0.15) var(--surface-c, 0.02) var(--ths) / 1)', backdropFilter: 'none', color: ink(1),
          ['--sp-entry-hover' as string]: fill(3)
        } as React.CSSProperties}
      >
      {/* 顶栏 */}
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, padding: '10px 14px', borderBottom: `0.5px solid ${hairline(0.1)}`, flex: 'none' }}>
        <span style={{ width: 22, height: 22, borderRadius: 7, background: gradient.primary(), display: 'grid', placeItems: 'center', flex: 'none', color: gradient.onPrimary() }}>
          <Ico.magic size={12} strokeWidth={2} />
        </span>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
          <span style={{ ...text.subtitle(), fontSize: FS.body }}>可视化编排 · Agent Autoloop</span>
          <span title={path} style={{ ...text.faint(), fontSize: 9, maxWidth: 520, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            事件来源 · 规则回路 · Agent · 通道 —— 保存走官方 check 校验，几秒热载
          </span>
        </div>
        <span style={{ flex: 1 }} />
        {draft && <>
          <span data-ai-composer-start=""><Button sm icon={Ico.ai} variant="tinted" disabled={busy !== null} onClick={() => { aiPendingRule.current = null; setAiOpen(true) }}>AI 编排</Button></span>
          {resumeStep && <span data-chain-start="resume"><Button sm variant="tinted" disabled={busy !== null || aiOpen} onClick={() => openChain()}>继续上次链路（第 {resumeStep} 步）</Button></span>}
          <span data-chain-start={firstChain ? 'first-manual' : 'new'}><Button sm icon={Plus} variant="primary" disabled={busy !== null || aiOpen} onClick={() => openChain({})}>{firstChain ? '新建第一条链路 · 仅手动' : '新建链路'}</Button></span>
        </>}
        {path && (
          <Button sm variant="ghost" icon={FolderGit2} title={`rules.json 可纳入版本管理。打开所在目录：${path}`} onClick={() => {
            // 不用正则切目录（反斜杠转义在多层模板里易错）：按两种分隔符取最后一段之前
            const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf(String.fromCharCode(92)))
            island.openFolder(i > 0 ? path.slice(0, i) : path)
          }}>目录</Button>
        )}
        {/* Electron 渲染层没有 confirm——重载在脏状态时走两步确认 */}
        <Button
          sm
          icon={RefreshCw}
          variant={reloadArmed ? 'warn' : 'ghost'}
          disabled={busy !== null}
          onClick={() => {
            if ((dirty || formatDirtyIds.size > 0) && !reloadArmed) { setReloadArmed(true); setTimeout(() => setReloadArmed(false), 3200); return }
            setReloadArmed(false)
            void load()
          }}
        >{reloadArmed ? '确认丢弃改动' : '重载'}</Button>
        <Button
          sm
          variant={closeArmed ? 'warn' : 'ghost'}
          icon={X}
          onClick={() => {
            // 有未保存改动时先确认（Electron 渲染层没有 confirm）
            if ((dirty || formatDirtyIds.size > 0) && !closeArmed) { setCloseArmed(true); setTimeout(() => setCloseArmed(false), 3200); return }
            setCloseArmed(false)
            clearAllFormatDrafts()
            onClose()
          }}
        >{closeArmed ? '放弃改动' : '关闭'}</Button>
      </div>
      <div style={{ height: 1, flex: 'none', background: `linear-gradient(90deg, transparent 2%, ${semBg(accent(), 0.35)} 30%, ${semBg(accent(), 0.22)} 68%, transparent 98%)` }} />

      <div className="sp-workspace" style={{ display: 'flex', flex: 1, minHeight: 0, minWidth: 0 }}>
        <style>{`
          .sp-entry { transition: background-color .16s ease, border-color .16s ease }
          .sp-entry:hover { background-color: var(--sp-entry-hover) }
          .sp-sidebar { width: 138px; padding: 10px 8px; flex-direction: column }
          @media (max-width: 580px) {
            .sp-workspace { flex-direction: column }
            .sp-sidebar { width: auto; padding: 5px 8px; flex-direction: row; flex-wrap: wrap }
            .sp-sidebar > span { display: none }
          }
        `}</style>
        {/* 窄屏把分区放在表单上方，不让 138px 侧栏挤掉字段。 */}
        <nav aria-label="编排分区" className="sp-sidebar" style={{ flex: 'none', borderRight: `0.5px solid ${hairline(0.08)}`, display: 'flex', gap: 3, background: fill(2) }}>
          {NAV.map((n) => {
            const Icon = n.icon
            const active = nav === n.key
            return (
              <button
                key={n.key}
                type="button"
                onClick={() => setNav(n.key)}
                title={n.desc}
                style={{
                  position: 'relative', display: 'flex', alignItems: 'center', gap: 6, padding: '6px 8px 6px 10px',
                  border: 0, borderRadius: R.md,
                  background: active ? semBg(accent(), 0.16) : 'transparent',
                  color: active ? accentText(0.9) : ink(2), fontSize: 10.5, fontWeight: active ? 700 : 500,
                  fontFamily: 'inherit', cursor: 'pointer', textAlign: 'left'
                }}
              >
                {active && <span style={{ position: 'absolute', left: 2, top: 7, bottom: 7, width: 2, borderRadius: 999, background: accent() }} />}
                <Icon size={11} strokeWidth={2} style={{ flex: 'none' }} />
                {n.label}
              </button>
            )
          })}
          <span style={{ flex: 1 }} />
          <span style={{ ...text.faint(), fontSize: 8.5, lineHeight: 1.5, padding: '0 4px' }}>
            rules.json 是严格 JSON — 不支持注释
          </span>
        </nav>

        {/* 内容区 */}
        <div className="ai-scroll" style={{ flex: 1, minWidth: 0, overflowY: 'auto', padding: '12px 16px 80px' }}>
          {loadError && (
            <EmptyState
              icon={FolderGit2}
              title="读不到 rules.json"
              desc={loadError}
              action={(
                <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
                  <Button sm icon={RefreshCw} onClick={() => void load()}>重试</Button>
                  <Button
                    sm
                    variant="primary"
                    icon={Plus}
                    onClick={() => {
                      void (async () => {
                        const r = await island.superRulesCreate()
                        if (r.ok) {
                          setToast({ ok: true, text: '已创建最小规则模板，可继续编辑并保存' })
                          await load()
                        } else {
                          setToast({ ok: false, text: r.error || '创建失败' })
                        }
                      })()
                    }}
                  >创建模板</Button>
                </div>
              )}
            />
          )}
          {!loadError && !draft && busy === 'load' && <div style={{ ...text.faint(), fontSize: 11 }}>载入中…</div>}
          {draft && nav === 'general' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 560 }}>
              <Field label="时区" hint="定时与「今天」的口径">
                <Input value={draft.timezone || ''} onChange={(v) => patch((d) => ({ ...d, timezone: v || undefined }))} placeholder="Asia/Shanghai（留空跟随系统）" />
              </Field>
              <Field label="先问哪些事" hint="askFirst：遇到这类事 Agent 必须先问你">
                <TagInput values={draft.askFirst || []} onChange={(v) => patch((d) => ({ ...d, askFirst: v }))} placeholder="如：删数据 / 花钱 / 对外发消息" />
              </Field>
              <Field label="默认通道" hint="没写 channels 的卡片发到哪；留空=所有通道">
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {channelIds.length === 0 && <span style={{ ...text.faint(), fontSize: 10 }}>还没有通道</span>}
                  {channelIds.map((id) => {
                    const on = (draft.defaultChannels || []).includes(id)
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => patch((d) => {
                          const cur = new Set(d.defaultChannels || [])
                          if (cur.has(id)) cur.delete(id); else cur.add(id)
                          return { ...d, defaultChannels: [...cur] }
                        })}
                        style={{
                          padding: '3px 10px', borderRadius: R.pill, border: `0.5px solid ${on ? semBg(accent(), 0.4) : hairline(0.1)}`,
                          background: on ? semBg(accent(), 0.16) : fill(1), color: on ? accentText(0.9) : ink(2),
                          fontSize: 10, fontWeight: 600, fontFamily: 'inherit', cursor: 'pointer'
                        }}
                      >{draft.channels?.[id]?.name || id}</button>
                    )
                  })}
                </div>
              </Field>
              <PackSwitches />
            </div>
          )}

          {draft && nav === 'sources' && <>
            <Field label="来源预设" hint="只预填草稿；保存前不生成凭据、不发送事件">
              <Sel value={sourcePreset} onChange={setSourcePreset}>{SOURCE_TEMPLATES.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}</Sel>
            </Field>
            <p style={text.dim()}>{SOURCE_TEMPLATES.find(s => s.id === sourcePreset)?.desc}</p>
            {sourcePreset === 'folder' && <details style={text.dim()}><summary>查看轮询脚本（首次运行只建立基线）</summary>
              <pre style={{ ...surface.inset(), ...text.mono(), padding: 8, overflowX: 'auto' }}>{FOLDER_POLLER}</pre>
              <Button sm onClick={() => island.clipWriteText(FOLDER_POLLER)}>复制轮询脚本</Button>
              <Button sm onClick={() => openChain({ json: folderChainJson(draft, 'folder') })}>预填每 5 分钟的轮询链路</Button>
              <div>先把脚本另存为 folder-poller.ps1，配置来源密钥环境变量。可自行安排定时任务，或打开向导核对脚本目录和命令参数；这里不会运行脚本。</div></details>}
            <SectionList
              title="事件来源"
              desc="世界怎么变成事件：cron 由规则自带；Webhook / HTTP / 轮询脚本登记在这里。"
              items={Object.entries(draft.sources || {})}
              onAdd={() => patch((d) => {
                const preset = SOURCE_TEMPLATES.find(s => s.id === sourcePreset) || SOURCE_TEMPLATES[0]
                const [id, def] = sourceFromTemplate(preset, d.sources)
                return { ...d, sources: { ...d.sources, [id]: def } }
              })}
              render={(id, def) => (
                <SourceCard id={id} def={def} draft={draft} formatsNonce={formatsNonce} rulesSavedNonce={rulesSavedNonce} onFormatDirty={reportFormatDirty} onPatch={(next) => patch((d) => ({ ...d, sources: { ...d.sources, [id]: next } }))} onRemove={() => patch((d) => { const s = { ...d.sources }; delete s[id]; return { ...d, sources: s } })} onRename={(to) => renameKey('sources', id, to)} />
              )}
              onAddLabel="新增来源"
            />
          </>}

          {draft && nav === 'agents' && (
            <SectionList
              title="Agent 定义"
              desc="谁来干活：内置 claude / codex / acp / command / dsh；任意能收提示词、打印最后一条回复的命令行工具都能接。"
              items={Object.entries(draft.agents || {})}
              onAdd={() => patch((d) => {
                let i = 1
                while (d.agents[`agent${i}`]) i++
                return { ...d, agents: { ...d.agents, [`agent${i}`]: { name: `Agent ${i}`, use: 'claude', worker: Object.values(d.agents)[0]?.worker || 'this-pc' } } }
              })}
              render={(id, def) => (
                <AgentCard id={id} def={def} onPatch={(next) => patch((d) => ({ ...d, agents: { ...d.agents, [id]: next } }))} onRemove={() => patch((d) => { const a = { ...d.agents }; delete a[id]; return { ...d, agents: a } })} onRename={(to) => renameKey('agents', id, to)} />
              )}
              onAddLabel="新增 Agent"
            />
          )}

          {draft && nav === 'channels' && (
            <SectionList
              title="通知通道"
              desc="卡片送到哪：桌面通知 / 飞书 / 钉钉 / 企微 / Slack / Discord（通道程序需在规则里登记后自行连入）。"
              items={Object.entries(draft.channels || {})}
              onAdd={() => patch((d) => {
                let i = 1
                while ((d.channels || {})[`channel${i}`]) i++
                return { ...d, channels: { ...(d.channels || {}), [`channel${i}`]: { name: `通道 ${i}` } } }
              })}
              render={(id, def) => (
                <ChannelCard id={id} def={def} onPatch={(next) => patch((d) => ({ ...d, channels: { ...(d.channels || {}), [id]: next } }))} onRemove={() => patch((d) => { const c = { ...(d.channels || {}) }; delete c[id]; return { ...d, channels: c } })} onRename={(to) => renameKey('channels', id, to)} />
              )}
              onAddLabel="新增通道"
            />
          )}

          {draft && nav === 'rules' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <SuperChainGraph draft={draft} />
              {draft.rules.length > 0 && (
                <SuperRoutingDiagnostics rules={draft.rules} sources={draft.sources || {}} agents={draft.agents || {}} />
              )}
              {firstChain && (
                <div style={{ ...surface.section(), padding: 10 }}>
                  <strong style={text.subtitle()}>先建一条链路</strong>
                  <p style={{ ...text.body(), margin: '4px 0 8px' }}>说出需求，AI 帮你编排：本机 Agent 直接把自然语言编译成候选链路，经向导审查后保存。也可以手动新建（仅手动不需要密钥，也不会在保存时试跑）。</p>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                    <span data-ai-composer-first="">
                      <Button
                        icon={Ico.ai}
                        variant="primary"
                        disabled={busy !== null || aiOpen}
                        onClick={() => { aiPendingRule.current = null; setAiOpen(true) }}
                      >说出需求，AI 帮你编排</Button>
                    </span>
                    <Button sm icon={Plus} disabled={busy !== null || aiOpen} onClick={() => openChain({})}>手动新建 · 仅手动</Button>
                  </div>
                  <span style={text.dim()}>已有明确的定时或事件目标？下面的模板只预填草稿，保存后才生效。</span>
                </div>
              )}
              <SuperRuleTemplates base={draft} onPick={openChain} />
              <MatlabGroupPreset rules={draft.rules} onApply={names => patch(d => ({ ...d, rules: matlabSerial(d.rules, names) }))} />
            </div>
          )}

          {draft && nav === 'rules' && (
            <SectionList
              title="规则 / 回路"
              desc="一条规则就是一次回路：什么事件（或定时）→ 交给哪个 Agent → 在哪个目录 → 用什么 skill/提示词 → 怎么并行与续会话。"
              items={draft.rules.map((r, i) => [String(i), r] as [string, AutoloopRuleDef])}
              onAdd={() => openChain({})}
              render={(iStr, r) => {
                const i = Number(iStr)
                return (
                  <RuleCard
                    key={i}
                    rule={r}
                    agentIds={agentIds}
                    sourceIds={sourceIds}
                    channelIds={channelIds}
                    verify={side.verifyConfigs?.[r.name]}
                    onVerify={cfg => stageVerify(r.name, cfg)}
                    saved={savedNames.includes(r.name)}
                    schedule={savedNames.includes(r.name) ? liveSchedules.find(s => s.name === r.name) : undefined}
                    onChange={next => {
                      if (next.name !== r.name) {
                        const migrate = <T,>(obj: Record<string, T> | undefined): Record<string, T> | undefined => {
                          if (!obj || !Object.hasOwn(obj, r.name)) return obj
                          const { [r.name]: value, ...rest } = obj
                          return { ...rest, [next.name]: value }
                        }
                        const verifyConfigs = migrate(side.verifyConfigs)
                        const ruleSettings = migrate(side.ruleSettings)
                        const trust = migrate(side.trust)
                        if (verifyConfigs !== side.verifyConfigs || ruleSettings !== side.ruleSettings || trust !== side.trust) {
                          setPendingSide({ ...side, ...(verifyConfigs ? { verifyConfigs } : {}), ...(ruleSettings ? { ruleSettings } : {}), ...(trust ? { trust } : {}) })
                        }
                      }
                      patch(d => ({ ...d, rules: d.rules.map((x, j) => j === i ? next : x) }))
                    }}
                    onRemove={() => {
                      const { [r.name]: _old, ...rest } = side.verifyConfigs || {}
                      if (_old) setPendingSide({ ...side, verifyConfigs: rest })
                      patch(d => ({ ...d, rules: d.rules.filter((_, j) => j !== i) }))
                    }}
                    onClone={() => openChain({ rule: { ...r, group: r.group === r.name ? undefined : r.group }, verify: side.verifyConfigs?.[r.name] })}
                  />
                )
              }}
              onAddLabel="新增规则"
            />
          )}

          {draft && nav === 'elsewhere' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 9, maxWidth: 720 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                <span style={{ ...text.subtitle(), fontSize: FS.body }}>别处任务</span>
                <span style={{ ...text.faint(), fontSize: 9.5, flex: 1, minWidth: 0 }}>托管在别处（Codex Cloud、外部应用定时等）的任务——中台不启动它们，只列出与回问；写了 cwd 的任务可以回问，回问卡片照常进拍板流。</span>
              </div>
              <SuperElsewhere items={draft.elsewhere || []} onPatchAll={(items) => patch((d) => ({ ...d, elsewhere: items }))} />
            </div>
          )}

          {draft && nav === 'matrix' && <SuperToolMatrix />}

          {draft && nav === 'json' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <Button sm onClick={() => openChain({ json: '' })} style={{ alignSelf: 'start' }}>从粘贴 JSON 建一条链路</Button>
              <SuperProfilePanel rules={draft} side={side} onApply={(rules, imported) => {
                setDraft(clone(rules)); setPendingSide(imported ?? pendingSide); setDirty(true); setCheck(null)
                setToast({ ok: true, text: '审查内容已放入草稿。点击「保存并生效」后才会校验、备份并写入。' })
              }} />
            </div>
          )}
        </div>
      </div>

      {/* 底部保存栏 */}
      <div style={{ flex: 'none', display: 'flex', alignItems: 'center', gap: 9, padding: '8px 14px', borderTop: `0.5px solid ${hairline(0.1)}`, background: fill(2) }}>
        {check && (
          <span style={{
            display: 'inline-flex', alignItems: 'center', gap: 5, padding: '3px 9px', borderRadius: R.sm,
            background: check.ok ? semBg(accent(), 0.16) : semBg(sem.danger, 0.16),
            color: check.ok ? accentText(0.9) : 'oklch(0.85 0.1 25)', fontSize: 10, fontWeight: 650, maxWidth: '62%'
          }} title={check.error}>
            {check.ok ? <Check size={10} strokeWidth={3} /> : <X size={10} strokeWidth={3} />}
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{check.ok ? '校验通过' : (check.error || '校验未通过').split('\n')[0]}</span>
          </span>
        )}
        {toast && <span style={{ fontSize: 9.5, color: toast.ok ? accentText(0.85) : sem.danger, maxWidth: '38%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={toast.text}>{toast.text}</span>}
        <span style={{ flex: 1 }} />
        {formatDirtyIds.size > 0 && <span style={{ fontSize: 9, color: sem.warn, whiteSpace: 'nowrap' }}>入站映射有未保存改动</span>}
        <Button sm icon={Check} disabled={!dirty || busy !== null} onClick={() => void doCheck()}>{busy === 'check' ? '校验中…' : '校验草稿'}</Button>
        <Button sm variant={dirty ? 'primary' : 'ghost'} icon={Save} disabled={!dirty || busy !== null} onClick={() => void doSave()}>{busy === 'save' ? '保存中…' : '保存并生效'}</Button>
      </div>
      </div>
      {aiPanel}
    </>
  )
}

/* ---------------- 区块列表外壳 ---------------- */

function SectionList<T>({ title, desc, items, render, onAdd, onAddLabel }: {
  title: string
  desc: string
  items: [string, T][]
  render: (id: string, def: T) => React.ReactNode
  onAdd: () => void
  onAddLabel: string
}): React.JSX.Element {
  const [limit, setLimit] = useState(8)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 9, maxWidth: 720 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
        <span style={{ ...text.subtitle(), fontSize: FS.body }}>{title}</span>
        <span style={{ ...text.faint(), fontSize: 9.5, flex: 1, minWidth: 0 }}>{desc}</span>
        <Button sm icon={Plus} onClick={() => { setLimit(Math.max(limit, items.length + 1)); onAdd() }}>{onAddLabel}</Button>
      </div>
      {items.length === 0 && <div style={{ ...text.faint(), fontSize: 10, padding: '10px 2px' }}>还没有条目——点右上「{onAddLabel}」开始。</div>}
      {items.slice(0, limit).map(([id, def]) => <Fragment key={id}>{render(id, def)}</Fragment>)}
      {items.length > limit && <Button sm variant="ghost" onClick={() => setLimit(limit + 8)}>再看 8 项（余 {items.length - limit}）</Button>}
    </div>
  )
}

/* ---------------- 卡片通用外壳（可折叠 + 删除二次确认） ---------------- */

function EntryShell({ badge, title, summary, open, onToggle, onRemove, removeHint, onClone, children }: {
  badge: React.ReactNode
  title: React.ReactNode
  summary: string
  open: boolean
  onToggle: () => void
  onRemove: () => void
  /** 删除二次确认时显示在按钮 tooltip 里的后果说明 */
  removeHint?: string
  /** 可选的"复制一份"（规则常用：复制一条改改） */
  onClone?: () => void
  children: React.ReactNode
}): React.JSX.Element {
  const [armed, setArmed] = useState(false)
  useEffect(() => { if (!armed) return; const t = setTimeout(() => setArmed(false), 3200); return () => clearTimeout(t) }, [armed])
  return (
    <div className="sp-entry" style={{ ...surface.card(), padding: '9px 11px', display: 'flex', flexDirection: 'column', gap: 7 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
        <button type="button" onClick={onToggle} style={{ border: 0, background: 'transparent', color: ink(2), display: 'grid', placeItems: 'center', cursor: 'pointer', padding: 2, flex: 'none' }}>
          {open ? <ChevronDown size={12} strokeWidth={2.2} /> : <ChevronRight size={12} strokeWidth={2.2} />}
        </button>
        {badge}
        <span style={{ fontSize: FS.small, fontWeight: 650, color: ink(1), minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</span>
        <span style={{ ...text.faint(), fontSize: 9, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{summary}</span>
        {onClone && (
          <button
            type="button"
            onClick={onClone}
            title="复制一份（同名自动加后缀）"
            style={{
              border: 0, borderRadius: R.sm, padding: '3px 6px', display: 'inline-flex', alignItems: 'center', gap: 3,
              background: 'transparent', color: ink(3), fontSize: 9, fontWeight: 600,
              fontFamily: 'inherit', cursor: 'pointer', flex: 'none'
            }}
          >
            <Copy size={9} strokeWidth={2} />
          </button>
        )}
        <button
          type="button"
          onClick={armed ? onRemove : () => setArmed(true)}
          title={armed ? (removeHint || '再点一次确认删除') : '删除'}
          style={{
            border: 0, borderRadius: R.sm, padding: '3px 7px', display: 'inline-flex', alignItems: 'center', gap: 4,
            background: armed ? semBg(sem.danger, 0.2) : 'transparent', color: armed ? sem.danger : ink(3),
            fontSize: 9, fontWeight: 650, fontFamily: 'inherit', cursor: 'pointer', flex: 'none'
          }}
        >
          <Trash2 size={10} strokeWidth={2} />{armed ? '确认删除' : ''}
        </button>
      </div>
      {open && <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 2 }}>{children}</div>}
    </div>
  )
}

const badgeOf = (label: string, tone: 'accent' | 'warn' | 'mid' = 'mid'): React.ReactNode => (
  <span style={{
    flex: 'none', fontSize: 8.5, fontWeight: 700, padding: '1px 6px', borderRadius: R.sm,
    background: tone === 'accent' ? semBg(accent(), 0.18) : tone === 'warn' ? semBg(sem.warn, 0.16) : fill(2),
    color: tone === 'accent' ? accentText(0.9) : tone === 'warn' ? sem.warn : ink(3)
  }}>{label}</span>
)

/* ---------------- 来源 ---------------- */

function SourceCard({ id, def, onPatch, onRemove, onRename, draft, formatsNonce, rulesSavedNonce, onFormatDirty }: { id: string; def: AutoloopSourceDef; onPatch: (v: AutoloopSourceDef) => void; onRemove: () => void; onRename: (to: string) => void; draft: AutoloopRules; formatsNonce: number; rulesSavedNonce: number; onFormatDirty: (id: string, dirty: boolean) => void }): React.JSX.Element {
  const reportFormatDirty = useCallback((dirty: boolean) => onFormatDirty(id, dirty), [id, onFormatDirty])
  const [open, setOpen] = useState(false)
  const [idDraft, setIdDraft] = useState(id)
  const [hasFormat, setHasFormat] = useState(false)
  useEffect(() => setIdDraft(id), [id])
  // 映射状态由卡片自己读：子组件只在展开时挂载，不能靠它给折叠态供数。
  useEffect(() => {
    let active = true
    void island.superSourceFormatGet(id).then((r) => { if (active) setHasFormat(r.ok && !!r.mapping) }).catch(() => { /* 读取失败按未配置展示 */ })
    return () => { active = false }
  }, [id, formatsNonce])
  const summary = `${hasFormat ? '入站映射已配置 · ' : ''}${def.adapter ? `Webhook 适配器 · ${def.adapter}` : 'HTTP / 轮询 / 定时由规则提供'}`
  return (
    <EntryShell badge={badgeOf(id, 'accent')} title={def.name || id} summary={summary} open={open} onToggle={() => setOpen((v) => !v)} onRemove={() => { reportFormatDirty(false); clearFormatDraft(id); onRemove() }} removeHint="再点一次确认删除（入站映射在保存后清除；API / 验签密钥不会自动吊销，重建同编号会恢复旧凭据）">
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <Field label="编号" hint="回车改名并同步引用">
          <Input
            value={idDraft}
            onChange={setIdDraft}
            onKeyDown={(e) => { if (e.key === 'Enter') onRename(idDraft) }}
            placeholder="如 github / shop"
          />
        </Field>
        <Field label="显示名"><Input value={def.name || ''} onChange={(v) => onPatch({ ...def, name: v })} /></Field>
      </div>
      <Field label="Webhook 适配器" hint="plugins/<adapter>/source.ts；可选">
        <Input value={def.adapter || ''} onChange={(v) => onPatch({ ...def, adapter: v || undefined })} placeholder="github / gitlab …（留空则只用 HTTP 与轮询）" />
      </Field>
      <div style={{ ...text.faint(), fontSize: 9 }}>改名会同步更新规则里的 when.source 与 emits.source；失焦不提交，回车生效。改名/删除不会迁移或吊销已生成的 API 密钥与验签密钥；删除来源的入站映射在规则保存后清除。</div>
      {idDraft.trim() !== id && <div style={{ fontSize: 9, color: sem.warn }}>改编号前需先保存或清除未保存的入站映射编辑（避免改名后丢失草稿）。</div>}
      <SuperSourceKeys id={id} hasAdapter={!!def.adapter} refreshNonce={rulesSavedNonce} />
      <SuperSourceEmit id={id} draft={draft} formatsNonce={formatsNonce} rulesSavedNonce={rulesSavedNonce} onFormatChange={setHasFormat} onFormatDirtyChange={reportFormatDirty} />
      <SuperSourceRaw def={def} onPatch={onPatch} />
    </EntryShell>
  )
}

/* ---------------- Agent ---------------- */

const AGENT_USES = [
  { key: 'claude', label: 'Claude Code' },
  { key: 'codex', label: 'Codex' },
  { key: 'acp', label: 'ACP' },
  { key: 'command', label: '任意命令' },
  { key: 'dsh', label: 'DeepSeek Harness' }
]
const ACCESSES = [{ key: 'read', label: '只读' }, { key: 'edit', label: '可改目录' }, { key: 'full', label: '完整权限' }]

function AgentCard({ id, def, onPatch, onRemove, onRename }: { id: string; def: AutoloopAgentDef; onPatch: (v: AutoloopAgentDef) => void; onRemove: () => void; onRename: (to: string) => void }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [idDraft, setIdDraft] = useState(id)
  useEffect(() => setIdDraft(id), [id])
  const use = def.use || 'claude'
  return (
    <EntryShell badge={badgeOf(id, 'accent')} title={def.name || id} summary={`${AGENT_USES.find((u) => u.key === use)?.label || use}${def.model ? ` · ${def.model}` : ''}${def.access ? ` · ${def.access}` : ''}`} open={open} onToggle={() => setOpen((v) => !v)} onRemove={onRemove}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
        <Field label="编号" hint="回车改名并同步引用">
          <Input value={idDraft} onChange={setIdDraft} onKeyDown={(e) => { if (e.key === 'Enter') onRename(idDraft) }} placeholder="如 claude / codex" />
        </Field>
        <Field label="显示名"><Input value={def.name || ''} onChange={(v) => onPatch({ ...def, name: v })} /></Field>
        <Field label="接法" hint="use">
          <Sel value={use} onChange={(v) => onPatch({ ...def, use: v })}>{AGENT_USES.map((u) => <option key={u.key} value={u.key}>{u.label}</option>)}</Sel>
        </Field>
      </div>
      {use === 'command' && (
        <Field label="命令" hint="{prompt} 作为独立参数传入；一行一个参数">
          <Area
            rows={3}
            value={(def.command || []).join('\n')}
            onChange={(v) => onPatch({ ...def, command: v.split('\n').map((x) => x.trim()).filter(Boolean) })}
            placeholder={'node\nC:/work/agent.mjs\n{prompt}'}
          />
        </Field>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
        <Field label="模型" hint="可选"><Input value={def.model || ''} onChange={(v) => onPatch({ ...def, model: v || undefined })} placeholder="跟随 CLI 配置" /></Field>
        <Field label="推理强度" hint="可选"><Input value={def.effort || ''} onChange={(v) => onPatch({ ...def, effort: v || undefined })} placeholder="low / high …" /></Field>
        <Field label="权限" hint="access">
          <Sel value={def.access || 'edit'} onChange={(v) => onPatch({ ...def, access: v })}>{ACCESSES.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}</Sel>
        </Field>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <Field label="接单程序" hint="worker，填写已安装的接单程序编号"><Input value={def.worker || ''} onChange={(v) => onPatch({ ...def, worker: v || undefined })} placeholder="跟随本机" /></Field>
        <Field label="并发上限" hint="maxActive，跨规则；可选">
          <Input value={def.maxActive != null ? String(def.maxActive) : ''} onChange={(v) => {
            const n = Number(v)
            onPatch({ ...def, maxActive: v.trim() && Number.isFinite(n) && n > 0 ? n : undefined })
          }} placeholder="不限" />
        </Field>
      </div>
      <Field label="启动程序" hint="program：设好环境变量再 exec 的脚本路径；可选">
        <Input value={def.program || ''} onChange={(v) => onPatch({ ...def, program: v || undefined })} placeholder="如 ~/bin/claude-with-proxy.sh" />
      </Field>
    </EntryShell>
  )
}

/* ---------------- 通道 ---------------- */

function ChannelCard({ id, def, onPatch, onRemove, onRename }: { id: string; def: AutoloopChannelDef; onPatch: (v: AutoloopChannelDef) => void; onRemove: () => void; onRename: (to: string) => void }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [idDraft, setIdDraft] = useState(id)
  useEffect(() => setIdDraft(id), [id])
  return (
    <EntryShell badge={badgeOf(id, 'accent')} title={def.name || id} summary={(def.answerers || []).length ? `允许 ${(def.answerers || []).length} 人拍板` : '默认允许名单'} open={open} onToggle={() => setOpen((v) => !v)} onRemove={onRemove}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <Field label="编号" hint="回车改名并同步引用">
          <Input value={idDraft} onChange={setIdDraft} onKeyDown={(e) => { if (e.key === 'Enter') onRename(idDraft) }} placeholder="如 desktop / feishu" />
        </Field>
        <Field label="显示名"><Input value={def.name || ''} onChange={(v) => onPatch({ ...def, name: v })} /></Field>
      </div>
      <Field label="允许拍板的人" hint="answerers：留空 = 该通道默认">
        <TagInput values={def.answerers || []} onChange={(v) => onPatch({ ...def, answerers: v })} placeholder="如飞书 open_id，回车添加" />
      </Field>
    </EntryShell>
  )
}

/* ---------------- 规则（回路） ---------------- */

const TELLS = [{ key: 'needed', label: '有事才说' }, { key: 'always', label: '每轮都说' }, { key: 'never', label: '只发提问' }]

function RuleCard({ rule, agentIds, sourceIds, channelIds, onChange, onRemove, onClone, verify, onVerify, saved, schedule }: {
  schedule?: { every: string | null; next: number | null }
  rule: AutoloopRuleDef
  agentIds: string[]
  sourceIds: string[]
  channelIds: string[]
  onChange: (v: AutoloopRuleDef) => void
  onRemove: () => void
  onClone: () => void
  /** WP-2 岛侧验证门（island-only 配置，不进 rules.json） */
  verify?: SuperVerifyConfig
  onVerify: (cfg: SuperVerifyConfig) => void
  /** 规则名已存在于已保存的 rules.json（岛侧陪伴设置按名字挂靠，草稿里的新规则不显示） */
  saved?: boolean
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const isCron = !!rule.when?.cron
  const summary = isCron
    ? `定时 ${rule.when.cron} → ${rule.to}${rule.cwd ? ` · ${rule.cwd}` : ''}`
    : `事件 ${rule.when?.source || '?'}${rule.when?.types?.length ? `(${rule.when.types.join(',')})` : ''} → ${rule.to}${rule.parallel ? ` · 并行 ${rule.parallel}` : ''}`
  return (
    <EntryShell badge={badgeOf(isCron ? '定时' : '事件', isCron ? 'mid' : 'accent')} title={rule.name} summary={summary} open={open} onToggle={() => setOpen((v) => !v)} onRemove={onRemove} onClone={onClone}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <Field label="规则名" hint="也会是卡片上的「来源」"><Input value={rule.name} onChange={(v) => onChange({ ...rule, name: v })} /></Field>
        <Field label="交给" hint="to = agents 里的编号">
          <Sel value={rule.to} onChange={(v) => onChange({ ...rule, to: v })}>
            {agentIds.length === 0 && <option value={rule.to}>{rule.to}（未定义）</option>}
            {agentIds.map((a) => <option key={a} value={a}>{a}</option>)}
          </Sel>
        </Field>
      </div>
      {/* when：定时 / 事件 */}
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <span style={{ ...text.overline(), color: ink(3), flex: 'none' }}>触发</span>
        <div style={{ display: 'inline-flex', padding: 2, gap: 2, borderRadius: R.md, ...surface.inset() }}>
          {[{ k: 'cron', label: '定时' }, { k: 'event', label: '事件' }].map((m) => {
            const on = (m.k === 'cron') === isCron
            return (
              <button
                key={m.k}
                type="button"
                onClick={() => onChange({ ...rule, when: m.k === 'cron' ? { cron: rule.when?.cron || '0 9 * * *' } : { source: rule.when?.source || sourceIds[0] || 'local', types: rule.when?.types || [] } })}
                style={{
                  border: 0, borderRadius: R.sm - 1, padding: '3px 10px', fontFamily: 'inherit', cursor: 'pointer',
                  background: on ? fill(4) : 'transparent', color: on ? ink(1) : ink(3), fontSize: 10, fontWeight: on ? 700 : 500
                }}
              >{m.label}</button>
            )
          })}
        </div>
        {isCron ? (
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
            <Input value={rule.when?.cron || ''} onChange={(v) => onChange({ ...rule, when: { cron: v } })} placeholder="0 9 * * *（5 段 cron，分钟粒度）" />
            <span style={text.dim()}>草稿预览：{describeCron(rule.when?.cron || '').desc}{describeCron(rule.when?.cron || '').fallback && '（以中台解析为准）'}</span>
            <span style={text.dim()}>中台当前：{schedule?.every || '尚未回报'}{schedule?.next ? ` · 下次 ${new Date(schedule.next).toLocaleString('zh-CN')}` : ''}</span>
          </div>
        ) : (
          <div style={{ display: 'flex', gap: 6, flex: 1, minWidth: 0 }}>
            <Sel value={rule.when?.source || ''} onChange={(v) => onChange({ ...rule, when: { ...rule.when, source: v } })} style={{ flex: '0 0 40%' }}>
              {sourceIds.length === 0 && <option value="">未登记来源</option>}
              {sourceIds.map((s) => <option key={s} value={s}>{s}</option>)}
            </Sel>
            <div style={{ flex: 1, minWidth: 0 }}>
              <Input value={(rule.when?.types || []).join(',')} onChange={(v) => onChange({ ...rule, when: { ...rule.when, types: v.split(',').map((x) => x.trim()).filter(Boolean) } })} placeholder="types：issues.opened, order.*（逗号分隔）" />
            </div>
          </div>
        )}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <Field label="工作目录" hint="cwd；接单电脑上解释，支持 ~"><Input value={rule.cwd || ''} onChange={(v) => onChange({ ...rule, cwd: v || undefined })} placeholder="~/code/app" /></Field>
        <Field label="Skill" hint="可选：放进 Agent skills 目录的文件夹名"><Input value={rule.skill || ''} onChange={(v) => onChange({ ...rule, skill: v || undefined })} placeholder="handle-issue" /></Field>
      </div>
      <Field label="提示词" hint="prompt：给这一轮的指令（skill 与它二选一或并用）">
        <Area rows={3} value={rule.prompt || ''} onChange={(v) => onChange({ ...rule, prompt: v || undefined })} placeholder="按其中「…」一节处理。" />
      </Field>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
        <Field label="并行" hint="parallel：按对象分事项，留空串行">
          <Input value={rule.parallel != null ? String(rule.parallel) : ''} onChange={(v) => {
            const n = Number(v)
            onChange({ ...rule, parallel: v.trim() && Number.isFinite(n) && n > 0 ? n : undefined })
          }} placeholder="1" />
        </Field>
        <Field label="续会话" hint="resume：同一事项接着上轮">
          <Sel value={rule.resume ? 'yes' : 'no'} onChange={(v) => onChange({ ...rule, resume: v === 'yes' })}>
            <option value="no">每次新会话</option>
            <option value="yes">接着上一轮</option>
          </Sel>
        </Field>
        <Field label="回执口径" hint="tell">
          <Sel value={rule.tell || 'needed'} onChange={(v) => onChange({ ...rule, tell: v })}>
            {TELLS.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
          </Sel>
        </Field>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <Field label="同组串行" hint="group；默认=规则名"><Input value={rule.group || ''} onChange={(v) => onChange({ ...rule, group: v || undefined })} placeholder={rule.name} /></Field>
        <Field label="同时领取上限" hint="maxActive；可选">
          <Input value={rule.maxActive != null ? String(rule.maxActive) : ''} onChange={(v) => {
            const n = Number(v)
            onChange({ ...rule, maxActive: v.trim() && Number.isFinite(n) && n > 0 ? n : undefined })
          }} placeholder="不限" />
        </Field>
      </div>
      <Field label="卡片通道" hint="channels：只发到这些；留空=默认通道">
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {channelIds.length === 0 && <span style={{ ...text.faint(), fontSize: 9.5 }}>还没有通道</span>}
          {channelIds.map((c) => {
            const on = (rule.channels || []).includes(c)
            return (
              <button
                key={c}
                type="button"
                onClick={() => {
                  const cur = new Set(rule.channels || [])
                  if (cur.has(c)) cur.delete(c); else cur.add(c)
                  onChange({ ...rule, channels: [...cur].length ? [...cur] : undefined })
                }}
                style={{
                  padding: '2px 9px', borderRadius: R.pill, border: `0.5px solid ${on ? semBg(accent(), 0.4) : hairline(0.1)}`,
                  background: on ? semBg(accent(), 0.16) : fill(1), color: on ? accentText(0.9) : ink(3),
                  fontSize: 9.5, fontWeight: 600, fontFamily: 'inherit', cursor: 'pointer'
                }}
              >{c}</button>
            )
          })}
        </div>
      </Field>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
        <Field label="会话标题" hint="title；{id} {subject} 占位"><Input value={rule.title || ''} onChange={(v) => onChange({ ...rule, title: v || undefined })} placeholder="alert-{id}" /></Field>
        <Field label="允许发事件" hint="emits.source；可选"><Sel value={rule.emits?.source || ''} onChange={(v) => onChange({ ...rule, emits: v ? { source: v, types: rule.emits?.types || [] } : undefined })}>
          <option value="">不允许</option>
          {sourceIds.map((s) => <option key={s} value={s}>{s}</option>)}
        </Sel></Field>
        <Field label="可发类型" hint="emits.types；逗号分隔"><Input value={(rule.emits?.types || []).join(',')} onChange={(v) => onChange({ ...rule, emits: rule.emits ? { ...rule.emits, types: v.split(',').map((x) => x.trim()).filter(Boolean) } : undefined })} placeholder="pr.*, alert.*" /></Field>
      </div>
      <SuperVerifyEditor verify={verify} onVerify={onVerify} />
      {saved && <CompanionRow ruleName={rule.name} />}
    </EntryShell>
  )
}

/* ---------------- 陪伴预设（WP-19 领域包 companions → 岛侧陪伴设置） ---------------- */

/** 只在规则名已保存（rules.json 里有同名规则）时挂载；选择后合并写岛侧陪伴设置，不进 rules.json。 */
function CompanionRow({ ruleName }: { ruleName: string }): React.JSX.Element | null {
  const { packs, ready } = useDomainPacks()
  const companions = useMemo(() => packCompanions(packs), [packs])
  const [current, setCurrent] = useState<SuperRuleIslandSettings>({})
  const [applied, setApplied] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    island.superRuleIslandGet(ruleName).then((s) => { if (active) setCurrent(s || {}) }).catch(() => { if (active) setCurrent({}) })
    return () => { active = false }
  }, [ruleName])
  useEffect(() => {
    if (!applied) return
    const t = setTimeout(() => setApplied(null), 4000)
    return () => clearTimeout(t)
  }, [applied])
  if (!ready || !companions.length) return null
  const apply = (c: PackCompanion): void => {
    const next: SuperRuleIslandSettings = {
      ...current,
      ...(c.expectedMinutes ? { expectedMinutes: c.expectedMinutes } : {}),
      ...(c.watchFiles?.length ? { watchFiles: c.watchFiles } : {})
    }
    void (async () => {
      const r = await island.superRuleIslandSet(ruleName, next)
      if (r.ok) {
        setCurrent(next)
        setApplied(c.label)
      } else setApplied(null)
    })()
  }
  const cur = current.expectedMinutes ? `${current.expectedMinutes} 分钟` : ''
  const files = current.watchFiles?.length ? ` · ${current.watchFiles.join('、')}` : ''
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '8px 10px', borderRadius: R.md, background: fill(1) }}>
      <span style={{ ...text.overline(), color: ink(3), flex: 'none' }}>陪伴预设</span>
      <select value="" onChange={(e) => {
        const c = companions.find((x) => `${x.packId}:${x.id}` === e.target.value)
        if (c) apply(c)
      }} style={{ ...surface.inset(), color: ink(1), fontSize: FS.small, fontFamily: 'inherit', padding: '0 8px', height: 30, outline: 'none', border: 0, minWidth: 0, flex: '1 1 200px' }}>
        <option value="">选择领域包陪伴预设（岛侧提醒，不进 rules.json）</option>
        {companions.map((c) => <option key={`${c.packId}:${c.id}`} value={`${c.packId}:${c.id}`}>{c.label}</option>)}
      </select>
      {applied && <span style={{ color: accentText(0.85), fontSize: FS.tiny, fontWeight: 650, flex: 'none' }}>已写入「{applied}」</span>}
      {(current.expectedMinutes || current.watchFiles?.length) &&
        <span style={{ ...text.faint(), color: ink(3) }}>当前陪伴：{cur}{files}</span>}
    </div>
  )
}

/* ---------------- 领域包装卸（WP-19：模板/验证预设/陪伴预设的来源开关） ---------------- */

/** 主进程 list() 只返回启用的包；这里记住见过的包，禁用后行保留（可再打开），模板/预设立即为空。 */
function PackSwitches(): React.JSX.Element {
  const { packs, ready, reload } = useDomainPacks()
  const [seen, setSeen] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!packs.length) return
    setSeen((prev) => {
      const next = { ...prev }
      for (const p of packs) next[p.id] = p.label
      return next
    })
  }, [packs])
  const enabledIds = new Set(packs.map((p) => p.id))
  const ids = [...new Set([...packs.map((p) => p.id), ...Object.keys(seen)])]
  const toggle = (id: string, current: boolean): void => {
    void (async () => {
      try {
        const r = await island.superDomainPackSet(id, !current)
        if (r.ok) reload()
      } catch { /* 开关失败保持原状，下次重试 */ }
    })()
  }
  return (
    <div data-super-packs="" style={{ display: 'flex', flexDirection: 'column', gap: 7, padding: 10, borderRadius: R.lg, background: fill(1) }}>
      <span style={{ ...text.overline(), color: ink(3) }}>领域包</span>
      <span style={{ ...text.faint(), color: ink(3) }}>模板、验证预设与陪伴预设的来源（内置 resources/domain-packs + userData/domains 覆盖）。禁用后相关模板与预设立即为空。</span>
      {!ready && <span style={{ ...text.faint(), color: ink(3) }}>载入中…</span>}
      {ready && !ids.length && <span style={{ ...text.faint(), color: ink(3) }}>没有可用的领域包——模板与预设留空，功能不受影响。</span>}
      {ids.map((id) => {
        const on = enabledIds.has(id)
        const pack = packs.find((p) => p.id === id)
        const summary = on && pack
          ? `${pack.chainTemplates.length} 模板 · ${pack.verifyPresets.length} 预设${pack.companions?.length ? ` · ${pack.companions.length} 陪伴` : ''}`
          : '已禁用（模板与预设不再出现）'
        return (
          <div key={id} style={{ display: 'flex', alignItems: 'center', gap: 8, opacity: on ? 1 : 0.55 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 1, flex: 1, minWidth: 0 }}>
              <span style={{ fontSize: FS.small, fontWeight: 650, color: ink(1), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{seen[id] || id}</span>
              <span style={{ ...text.faint(), color: ink(3) }}>{summary}</span>
            </div>
            <Switch on={on} onChange={() => toggle(id, on)} label={`${on ? '禁用' : '启用'}领域包 ${seen[id] || id}`} />
          </div>
        )
      })}
    </div>
  )
}



function MatlabGroupPreset({ rules, onApply }: { rules: AutoloopRuleDef[]; onApply: (names: Set<string>) => void }): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [limit, setLimit] = useState(8)
  const toggle = (name: string): void => setSelected((prev) => { const n = new Set(prev); if (n.has(name)) n.delete(name); else n.add(name); return n })
  const affected = rules.filter(r => selected.has(r.name) || ((r.group ?? r.name) === 'matlab' && r.parallel !== undefined))
  if (!rules.length) return null
  return <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
    <button type="button" onClick={() => setOpen((v) => !v)} style={{ alignSelf: 'flex-start', border: 0, borderRadius: R.sm, padding: '4px 10px', background: fill(3), color: ink(2), fontSize: 9.5, fontWeight: 650, cursor: 'pointer', fontFamily: 'inherit' }}>▸ MATLAB 许可证串行（统一 group=matlab）</button>
    {open && <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
      <span style={text.dim()}>选中的规则将共用一份许可证。已有 matlab 组成员也会取消 parallel 并发限制，统一为一次只跑一轮。</span>
      {rules.slice(0, limit).map((r) => <button key={r.name} type="button" aria-pressed={selected.has(r.name)} onClick={() => toggle(r.name)} style={{ border: 0, borderRadius: R.pill, padding: '2px 8px', background: selected.has(r.name) ? semBg(accent(), 0.16) : fill(2), color: selected.has(r.name) ? accentText(0.9) : ink(3), fontSize: 9, cursor: 'pointer', fontFamily: 'inherit' }}>{r.name}</button>)}
      {limit < rules.length && <Button sm variant="ghost" onClick={() => setLimit(limit + 8)}>再看 8 条</Button>}
      {selected.size > 0 && <span style={text.dim()}>将写入草稿：{affected.map(r => r.name).join('、')}</span>}
      <Button sm disabled={!selected.size} onClick={() => { onApply(selected); setOpen(false); setSelected(new Set()) }}>应用到草稿</Button>
    </div>}
  </div>
}
