// 提示词工作台（Prompts 分区）：全岛提示词资产层的总面。
// spec: docs/specs/prompt-workbench-v1.md —— 响应式两档布局（ResizeObserver 实测容器宽）：
//   窄面板（<640px，标准岛 ~480px）：单列主从 —— 顶部分组 Chips 横滚 → 全宽 inset-grouped 列表 →
//   选中后详情/编辑器作为第二层（返回条 + 占满），480px 下无横向裁切；
//   宽面板（≥640px，大尺寸工作台）：三栏（分组树 180 / 列表 240 / 详情 flex·minWidth 0）。
// 工具条溢出动作（导入/导出/MD/CSV/AI 体检）收进「⋯更多」浮层菜单；性能红线照 AGENTS.md 28/30（动画只用 transform/opacity）。
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { motion } from 'framer-motion'
import { Check, ChevronLeft, MoreHorizontal } from 'lucide-react'
import type { Prompt, PromptGroup, PromptLibrary } from '../../../shared/protocol'
import { R, SP, FS, fill, hairline, ink, text, accent, accentText, gradient, sem, semBg, surface, separatorRow, promptMarkColors, promptMark, promptMarkDeep, promptHero, paneRecessed } from '../ui/tokens'
import { Button, IconButton, Chip, Badge, Input, EmptyState } from '../ui/components'
import { tabContent, fadeScaleIn, staggerContainer, staggerItem, overlayPop } from '../ui/motion'
import { Ico } from '../ui/icons'
import type { LucideIcon } from '../ui/icons'
import { buildGroupTree, extractVars, fillTemplate, langgptSections, tokenEstimate, relTime, searchPrompts, sortPromptsDefault, lineDiff } from '../logic/promptWorkbench'
import { tidyPromptText, parsePromptPack, parsePromptsCsv, buildPromptsCsv, planPromptsCsvImport } from '../logic/promptTidy'
import { ANALYSIS_METHOD_GROUPS, type AnalysisMethodGroup } from '../logic/methodologies'
import { PROMPT_TIDY_SYSTEM, parseAiTidy, PROMPT_POLISH_SYSTEM, polishInstruction, parseAiPolish, POLISH_PRESETS, PROMPT_AUDIT_SYSTEM, PROMPT_DRAFT_SYSTEM, parseAiDraft, PROMPT_SEARCH_SYSTEM, searchIndexLines, parseAiSearch, PROMPT_META_SYSTEM, parseAiMeta, parseAiAudit, type AiAuditIssue, type AiTidyResult, type AiPolishResult, type AiDraftResult } from '../logic/promptAi'

// 列表分页：默认只露前 3 条（提示词一多整列会很长），按批展开、可随时收起
const PAGE_INITIAL = 3
const PAGE_STEP = 12

// 编辑草稿跨分区切换保留（组件卸载/重挂不丢未保存内容）；模块级而非 useRef
const promptDraftStash = new Map<string, Prompt>()
import { Markdown } from './Markdown'
import { island } from '../bridge'

export interface PromptsTabProps {
  active: boolean
  library: PromptLibrary | null
  onChange: (next: PromptLibrary) => void
  onSendAsk: (text: string) => void
  onOpenTerminal: (text: string) => void
  cfg: { baseUrl: string; apiKey: string; model: string }
  /** LLM 就绪水位（P1-4）：AI 起草未配置时置灰提示；缺省回退按 apiKey 判 */
  llmReady?: boolean
  /** 提示词库读取失败（文件损坏/解密失败）：显示恢复提示，绝不自动播种覆盖 */
  loadError?: string | null
  /** 收录/入库后的视图联动：非空时清过滤切「全部」并选中该条目（用户停在空分组时也看得见收录结果） */
  focusPromptId?: string | null
  /** 定位请求处理完 → 父层清空，避免每次重新进入分区都强制回跳 */
  onFocusPromptDone?: () => void
}

// 版本 origin → 显示标签（P1-7 取值约定：tidy=本地排版；ai-tidy=AI 结构化；ai-polish=AI 润色；manual=编辑；rollback=回滚）
const originLabel = (o: string | undefined): string =>
  o === 'tidy' ? '排版' : o === 'ai-tidy' ? 'AI 结构化' : o === 'ai-polish' ? 'AI 润色' : o === 'manual' ? '编辑' : o === 'rollback' ? '回滚' : o || '手动'

// 小文字钮（行内次要动作）：全走令牌（fill/hairline/R/ink/FS），不再手写魔数色
const miniBtn: CSSProperties = {
  background: fill(2), border: `0.5px solid ${hairline(0.06)}`, borderRadius: R.sm,
  padding: '2px 9px', color: ink(2), fontSize: FS.tiny, fontWeight: 600, fontFamily: 'inherit',
  cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0,
}

// 正文摘要（列表卡两行）：轻量纯文本化——剥围栏/标记符号只做展示截断，不参与任何解析
const bodyExcerpt = (body: string): string =>
  body.replace(/```[\s\S]*?(?:```|$)/g, ' ⟨代码⟩ ')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/[*`_>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

// 分组身份色：该组（直属、非回收站）第一条带色标记提示词的颜色——分组树/Chips 的前色点
const groupDotColor = (gid: string | null, pool: Prompt[]): string | null => {
  for (const x of pool) {
    if (x.trashed || x.groupId !== gid) continue
    const m = promptMark(x.color)
    if (m) return m
  }
  return null
}

// hero 带 meta 小胶囊（身份带第二行）：fill(3) 中性底 + 二级墨色，观感对齐 Chip
const heroPill: CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 4, maxWidth: 128, flexShrink: 0,
  background: fill(3), borderRadius: R.pill, padding: '2px 8px',
  overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis',
  color: ink(2), fontSize: FS.tiny, fontWeight: 600, letterSpacing: '-0.002em',
}

// 列表卡 meta 行的标签小胶囊
const tagPill: CSSProperties = {
  flexShrink: 0, maxWidth: 92, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
  background: fill(2), borderRadius: R.pill, padding: '1px 7px',
  color: ink(2), fontSize: FS.tiny - 0.5, fontWeight: 600,
}

/* ---------------- 实时预览（{{变量}} 高亮）：textarea 做不了富文本，高亮统一在预览态做 ----------------
 * 源文本先经 fillTemplate 填槽（填槽场景），剩余未填 {{name}} 原样保留并包成行内代码——
 * Markdown 白名单渲染里行内代码自带 accentText 色 + 底色 chip（全岛统一样式），即"高亮 + 淡显"。
 * 不注入任何 HTML，块级结构（标题/列表/代码围栏）完整保留。 */
function VarPreview(props: { body: string; values?: Record<string, string>; maxHeight?: number }): React.JSX.Element {
  const src = useMemo(() => {
    const filled = props.values ? fillTemplate(props.body, props.values) : props.body
    return filled.replace(/(\{\{\s*[A-Za-z_\u4e00-\u9fa5][A-Za-z0-9_\u4e00-\u9fa5]*\s*\}\})/g, '`$1`')
  }, [props.body, props.values])
  return (
    <div className="ai-scroll" style={{ overflowY: 'auto', maxHeight: props.maxHeight ?? 150, padding: '2px 2px' }}>
      <Markdown text={src} />
    </div>
  )
}

/* ---------------- 浮层菜单（⋯更多）：照全岛浮层模式（surface.overlay + overlayPop） ---------------- */

type MenuItem =
  | { kind: 'sep' }
  | { kind: 'item'; icon?: LucideIcon; label: string; hint?: string; active?: boolean; danger?: boolean; disabled?: boolean; onClick(): void }

function PopMenu(props: { open: boolean; onClose(): void; items: MenuItem[]; minWidth?: number; up?: boolean }): React.JSX.Element | null {
  if (!props.open) return null
  return (
    <>
      <div onClick={props.onClose} style={{ position: 'fixed', inset: 0, zIndex: 60 }} />
      <motion.div
        variants={overlayPop} initial="initial" animate="animate"
        style={{
          position: 'absolute',
          // 面板 overflow:hidden 会裁掉下缘下方的内容：底部批量条上的菜单必须 up 向上弹，
          // 否则分组列表只剩一条缝（真机实测选不了分组）
          ...(props.up ? { bottom: 'calc(100% + 6px)' } : { top: 'calc(100% + 6px)' }),
          right: 0, zIndex: 61,
          minWidth: props.minWidth || 200, maxWidth: 320, maxHeight: 340, overflowY: 'auto',
          ...surface.overlay(), padding: 5, display: 'flex', flexDirection: 'column', gap: 1,
        }}
      >
        {props.items.map((it, i) => {
          if (it.kind === 'sep') return <div key={i} style={{ height: 0.5, background: hairline(0.1), margin: '4px 6px', flex: 'none' }} />
          const Icon = it.icon
          return (
            <button key={i} disabled={it.disabled} title={it.hint} className="hv"
              onClick={() => { props.onClose(); it.onClick() }}
              style={{
                display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', borderRadius: R.sm + 1,
                border: 'none', fontFamily: 'inherit', textAlign: 'left', minWidth: 0, whiteSpace: 'nowrap',
                background: it.active ? semBg(accent(), 0.16) : 'transparent',
                color: it.disabled ? ink(4) : it.danger ? sem.danger : it.active ? accentText() : ink(1),
                fontSize: FS.small, fontWeight: 500, cursor: it.disabled ? 'default' : 'pointer',
              }}>
              {Icon && <Icon size={13} strokeWidth={1.75} style={{ flex: 'none', opacity: 0.85 }} />}
              <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{it.label}</span>
            </button>
          )
        })}
      </motion.div>
    </>
  )
}

export function PromptsTab(p: PromptsTabProps): React.JSX.Element {
  const lib = p.library || { version: 1, groups: [], prompts: [], updatedAt: 0 }
  const groups = lib.groups
  const prompts = lib.prompts
  const nodes = useMemo(() => buildGroupTree(groups), [groups])
  const [selId, setSelId] = useState<string | null>(null)
  const [bodyOpen, setBodyOpen] = useState(false) // 详情正文默认折叠（长文全展开观感压迫），按条目记忆展开态
  const [groupId, setGroupId] = useState<string | null>(null) // 列表当前组过滤
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<Prompt | null>(null)
  const [armedDelete, setArmedDelete] = useState<string | null>(null)
  const [showTrash, setShowTrash] = useState(false)
  const sel = prompts.find((x) => x.id === selId) || null
  // 切换选中条目 → 正文回落折叠态（长文默认不全展开）
  useEffect(() => { setBodyOpen(false) }, [sel?.id])
  const LONG_BODY = !!sel && sel.body.length > 500
  const selVars = useMemo(() => (sel ? extractVars(sel.body) : []), [sel?.body])
  const draftVars = useMemo(() => (draft ? extractVars(draft.body) : []), [draft?.body])
  const update = (mutate: (l: PromptLibrary) => PromptLibrary): void => p.onChange(mutate({ ...lib, updatedAt: Date.now() }))
  // P1-4：AI 起草的配置门控（其余 AI 动作沿用"失败静默"，起草是入口动作，未配置时显式置灰）
  const llmOk = p.llmReady !== undefined ? p.llmReady : Boolean((p.cfg.apiKey || '').trim())

  // —— 响应式两档（ResizeObserver 实测容器宽，跟着 islandWidth / largeSize / 全屏自动切）——
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [narrow, setNarrow] = useState(true) // 首帧按窄档；只关心是否跨过 640px，不记录滚动条造成的像素摆动
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const ro = new ResizeObserver((es) => {
      const w = es[es.length - 1]?.contentRect.width
      if (typeof w === 'number' && w > 0) setNarrow(w < 640)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // —— 填槽与使用记录状态（R3：复制/填槽/直发都计使用）——
  const [fillOpen, setFillOpen] = useState(false)
  const [fillValues, setFillValues] = useState<Record<string, string>>({})
  const [lastValues, setLastValues] = useState<Record<string, Record<string, string>>>({})
  // 切提示词时清空填槽：A 的值绝不能带进 B 的模板
  useEffect(() => { setFillOpen(false); setFillValues(lastValues[selId || ''] || {}) }, [selId])

  // —— 浮层菜单与窄档分组管理 ——
  const [listMenuOpen, setListMenuOpen] = useState(false)
  const [detMenuOpen, setDetMenuOpen] = useState(false)
  const [grpManage, setGrpManage] = useState(false)
  useEffect(() => { if (!sel) setDetMenuOpen(false) }, [sel])

  // —— 编辑器 LangGPT 锚点条：解析当前草稿的 # 分区，点按滚动定位到该行 ——
  const taRef = useRef<HTMLTextAreaElement | null>(null)
  // 正文焦点态：textarea 聚焦时给 inset 内容井一个 accent 半透明描边（border-color 过渡，非关键帧）
  const [bodyFocus, setBodyFocus] = useState(false)
  const draftSections = useMemo(() => (draft ? langgptSections(draft.body) : []), [draft?.body])
  const jumpToSection = (line: number): void => {
    const ta = taRef.current
    if (!ta || !draft) return
    const before = draft.body.split('\n').slice(0, line).reduce((n, l) => n + l.length + 1, 0)
    let lh = 20
    try { lh = Number.parseFloat(window.getComputedStyle(ta).lineHeight) || 20 } catch { /* 行高估算兜底 */ }
    ta.focus()
    ta.setSelectionRange(before, before) // 光标落到该行首
    try { ta.scrollTo({ top: Math.max(0, line * lh), behavior: 'smooth' }) }
    catch { ta.scrollTop = Math.max(0, line * lh) }
  }

  // —— 批量多选（列表多选模式：行首复选框 + 底部批量条；退出恢复单选流）——
  const [multi, setMulti] = useState(false)
  const [multiSel, setMultiSel] = useState<Set<string>>(new Set())
  const [armedBatchTrash, setArmedBatchTrash] = useState(false)
  const [batchGroupOpen, setBatchGroupOpen] = useState(false)
  const enterMulti = (): void => { setMulti(true); setMultiSel(new Set()); setArmedBatchTrash(false); setBatchGroupOpen(false) }
  const exitMulti = (): void => { setMulti(false); setMultiSel(new Set()); setArmedBatchTrash(false); setBatchGroupOpen(false) }
  const toggleCheck = (id: string): void => {
    setArmedBatchTrash(false) // 选择集变了，两步武装作废重来
    setMultiSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  }

  const recordUse = (item: Prompt, values?: Record<string, string>): void => {
    update((l) => ({ ...l, prompts: l.prompts.map((x) => (x.id === item.id ? { ...x, useCount: x.useCount + 1, lastUsedAt: Date.now() } : x)) }))
    if (values) setLastValues((m) => ({ ...m, [item.id]: values }))
  }
  const copyPrompt = (item: Prompt, values?: Record<string, string>): void => {
    const finalText = values ? fillTemplate(item.body, values) : item.body
    void island.clipWriteText(finalText)
    recordUse(item, values)
  }
  // R3/T5 效果标记：详情页对"上一次使用"轻量询问（ratedAt 水位，忽略也置位避免反复打扰）
  const markEffect = (item: Prompt, good: boolean): void => {
    update((l) => ({ ...l, prompts: l.prompts.map((x) => (x.id === item.id ? { ...x, rating: { good: (x.rating?.good || 0) + (good ? 1 : 0), bad: (x.rating?.bad || 0) + (good ? 0 : 1) }, ratedAt: Date.now() } : x)) }))
  }
  const dismissEffect = (item: Prompt): void => {
    update((l) => ({ ...l, prompts: l.prompts.map((x) => (x.id === item.id ? { ...x, ratedAt: Date.now() } : x)) }))
  }
  const restorePrompt = (item: Prompt): void => {
    update((l) => ({ ...l, prompts: l.prompts.map((x) => (x.id === item.id ? { ...x, trashed: false, trashedAt: undefined } : x)) }))
  }
  const toggleVersionStar = (item: Prompt, vid: string): void => {
    update((l) => ({ ...l, prompts: l.prompts.map((x) => (x.id === item.id ? { ...x, versions: (x.versions || []).map((w) => (w.id === vid ? { ...w, starred: !w.starred } : w)) } : x)) }))
  }
  const setColor = (item: Prompt, color: string | undefined): void => {
    update((l) => ({ ...l, prompts: l.prompts.map((x) => (x.id === item.id ? { ...x, color } : x)) }))
  }
  const saveDraft = (): void => {
    if (!draft) return
    const prev = prompts.find((x) => x.id === draft.id)
    if (prev && prev.locked) {
      setImportNote('该提示词已锁定，未保存；先解锁再编辑')
      setEditing(false); setDraft(null); return
    }
    update((l) => ({
      ...l,
      prompts: l.prompts.map((x) => {
        if (x.id !== draft.id) return x
        const versions = x.body && x.body !== draft.body && !x.versions?.some((v) => v.body === draft.body)
          ? [...(x.versions || []), { id: `v-${Date.now()}`, body: x.body, at: Date.now(), origin: 'manual' }]
          : x.versions || []
        return { ...x, title: draft.title || '未命名', body: draft.body, updatedAt: Date.now(), versions }
      })
    }))
    setEditing(false); setDraft(null)
    if (draft) promptDraftStash.delete(draft.id)
  }
  const tidyAndSave = (item: Prompt): void => {
    if (item.locked) { setImportNote('该提示词已锁定，先解锁再排版'); return }
    const tidied = tidyPromptText(item.body)
    if (tidied === item.body) return
    update((l) => ({
      ...l,
      prompts: l.prompts.map((x) => (x.id === item.id ? {
        ...x, body: tidied, updatedAt: Date.now(),
        // origin='tidy' 是本地排版语义；'ai-tidy' 只属于 AI 结构化重组（P1-7 误标修正）
        versions: [...(x.versions || []), { id: `v-${Date.now()}`, body: x.body, at: Date.now(), origin: 'tidy' }]
      } : x))
    }))
  }
  const deletePrompt = (id: string): void => {
    const item = prompts.find((x) => x.id === id)
    if (item?.locked) return
    update((l) => ({ ...l, prompts: l.prompts.map((x) => (x.id === id ? { ...x, trashed: true, trashedAt: Date.now() } : x)) }))
    if (selId === id) { setSelId(null); setEditing(false); setDraft(null) }
  }
  // 批量多选动作：移动到分组（null=未分组）/ 回收站（锁定条跳过）/ 导出 CSV（只导选中）
  const batchMove = (gid: string | null): void => {
    update((l) => ({ ...l, prompts: l.prompts.map((x) => (multiSel.has(x.id) ? { ...x, groupId: gid } : x)) }))
    setMultiSel(new Set()); setBatchGroupOpen(false); setArmedBatchTrash(false)
  }
  const batchTrash = (): void => {
    update((l) => ({ ...l, prompts: l.prompts.map((x) => (multiSel.has(x.id) && !x.locked ? { ...x, trashed: true, trashedAt: Date.now() } : x)) }))
    if (selId && multiSel.has(selId)) { setSelId(null); setEditing(false); setDraft(null) }
    setMultiSel(new Set()); setArmedBatchTrash(false)
  }
  const batchExportCsv = (): void => {
    const picked = prompts.filter((x) => multiSel.has(x.id))
    if (!picked.length) return
    void island.saveText(buildPromptsCsv(picked), 'prompt-selection', 'csv')
  }
  const hasVars = (item: Prompt): boolean => extractVars(item.body).length > 0
  const varMeta = (item: Prompt, name: string) => item.vars?.find((v) => v.name === name)
  const quickValues = (item: Prompt): Record<string, string> => {
    const out: Record<string, string> = {}
    for (const name of extractVars(item.body)) out[name] = varMeta(item, name)?.defaultValue || `【${name}】`
    return out
  }

  // —— P7 变量工作台增强：组合保存/应用 ——
  const missingRequired = (item: Prompt, values: Record<string, string>): string[] =>
    (item.vars || []).filter((v) => v.required && !(values[v.name] || '').trim()).map((v) => v.name)
  const saveCombo = (item: Prompt): void => {
    const label = `组合 ${new Date().toLocaleTimeString().slice(0, 5)}`
    update((l) => ({ ...l, prompts: l.prompts.map((x) => (x.id === item.id ? { ...x, combos: [...(x.combos || []).slice(-7), { id: `c-${Date.now()}`, label, values: { ...fillValues } }] } : x)) }))
  }
  const removeCombo = (item: Prompt, comboId: string): void => {
    update((l) => ({ ...l, prompts: l.prompts.map((x) => (x.id === item.id ? { ...x, combos: (x.combos || []).filter((c) => c.id !== comboId) } : x)) }))
  }

  // —— P15 导入导出 ——
  const importFileRef = useRef<HTMLInputElement | null>(null)
  // P0-3 导入结果行内反馈（渲染层无 prompt()，一律行内提示）
  const [importNote, setImportNote] = useState<string | null>(null)
  useEffect(() => {
    if (!importNote) return
    const t = setTimeout(() => setImportNote(null), 6000)
    return () => clearTimeout(t)
  }, [importNote])
  const importFromFile = async (f: File): Promise<void> => {
    const text = await f.text()
    // 本应用自己的整库备份：保留 id/分组/标签/kind/版本等结构，按 id 或 title+body 幂等合并
    let own: { version?: number; groups?: unknown; prompts?: unknown } | null = null
    try { own = JSON.parse(text) as { version?: number; groups?: unknown; prompts?: unknown } } catch { own = null }
    // PromptPack（外部提示词包）也有 {version, groups, prompts}，必须靠 id/label 与整库备份区分；
    // 否则 pack 会走整库分支，分组不按名称合并、parentId 也不拉平。
    const isPackShape = !!own && (typeof (own as { id?: unknown }).id === 'string' || typeof (own as { label?: unknown }).label === 'string')
    if (own && !isPackShape && own.version === 1 && Array.isArray(own.groups) && Array.isArray(own.prompts)) {
      const existingIds = new Set(prompts.map((x) => x.id))
      const keys = new Set(prompts.map((x) => `${x.title}\u0000${x.body}`))
      const groupIds = new Set(groups.map((g) => g.id))
      const addGroups = (own.groups as PromptGroup[]).filter((g) => g && typeof g.id === 'string' && typeof g.name === 'string' && !groupIds.has(g.id))
        .map((g) => ({ ...g, parentId: typeof g.parentId === 'string' ? g.parentId : null, order: Number(g.order) || 0 }))
      const addPrompts = (own.prompts as Prompt[]).filter((x) => x && typeof x.id === 'string' && typeof x.body === 'string' && !existingIds.has(x.id) && !keys.has(`${String(x.title ?? '')}\u0000${x.body}`))
        .map((x) => ({
          ...x,
          title: typeof x.title === 'string' ? x.title : '未命名提示词',
          groupId: typeof x.groupId === 'string' ? x.groupId : null,
          order: Number(x.order) || 0,
          kind: (['snippet', 'method', 'analysis', 'automation', 'command'] as const).includes(x.kind) ? x.kind : 'snippet' as const,
          tags: Array.isArray(x.tags) ? x.tags : [],
          useCount: Number(x.useCount) || 0,
          createdAt: Number(x.createdAt) || Date.now(),
          updatedAt: Number(x.updatedAt) || Date.now()
        }))
      if (addGroups.length || addPrompts.length) update((l) => ({ ...l, groups: [...l.groups, ...addGroups], prompts: [...addPrompts, ...l.prompts], updatedAt: Date.now() }))
      setImportNote(`导入完成：新增 ${addPrompts.length} 条 · 跳过重复 ${(own.prompts as unknown[]).length - addPrompts.length}`)
      return
    }
    const pack = f.name.endsWith('.csv') ? null : parsePromptPack(text)
    if (pack) {
      // 幂等：同名分组复用，title+body 已存在的跳过；提示词的临时 groupId 重映射到最终分组
      const byName = new Map(groups.map((g) => [g.name, g.id]))
      const idMap = new Map<string, string>()
      const addGroups: PromptGroup[] = []
      for (const g of pack.groups) {
        const existing = byName.get(g.name)
        if (existing) idMap.set(g.id, existing)
        else { addGroups.push(g); idMap.set(g.id, g.id); byName.set(g.name, g.id) }
      }
      const keys = new Set(prompts.map((x) => `${x.title}\u0000${x.body}`))
      const addPrompts = pack.prompts
        .filter((x) => !keys.has(`${x.title}\u0000${x.body}`))
        .map((x) => ({ ...x, groupId: x.groupId ? idMap.get(x.groupId) ?? null : null }))
      if (addGroups.length || addPrompts.length) update((l) => ({ ...l, groups: [...l.groups, ...addGroups], prompts: [...addPrompts, ...l.prompts], updatedAt: Date.now() }))
      setImportNote(`已导入 pack：新增 ${addPrompts.length} 条 · 跳过重复 ${pack.prompts.length - addPrompts.length}`)
      return
    }
    const rows = parsePromptsCsv(text)
    if (rows.length) {
      // P0-3 幂等导入：按 title+body 归一化键判重——库里已有（含回收站）与本批重复都跳过
      const plan = planPromptsCsvImport(rows, prompts)
      if (plan.items.length) update((l) => ({ ...l, prompts: [...plan.items, ...l.prompts], updatedAt: Date.now() }))
      setImportNote(`导入完成：新增 ${plan.added} · 跳过重复 ${plan.skipped}`)
    } else setImportNote('未解析到可导入的行')
  }
  const exportLibrary = (): void => {
    void island.saveText(JSON.stringify({ version: 1, groups, prompts: prompts.filter((x) => !x.trashed) }, null, 2), 'prompt-library', 'json')
      .then((r) => setImportNote(r.ok ? '✓ 已导出整库 JSON' : r.error ? `导出失败：${r.error}` : '已取消导出'))
      .catch((err) => setImportNote(`导出失败：${err instanceof Error ? err.message : String(err)}`))
  }
  // P0-2 prompts.chat 收录格式 CSV 导出（与 parsePromptsCsv 导入对称，再导入自动跳过重复）
  const exportCsv = (): void => {
    void island.saveText(buildPromptsCsv(prompts.filter((x) => !x.trashed)), 'prompt-library', 'csv')
      .then((r) => setImportNote(r.ok ? '✓ 已导出 CSV' : r.error ? `导出失败：${r.error}` : '已取消导出'))
      .catch((err) => setImportNote(`导出失败：${err instanceof Error ? err.message : String(err)}`))
  }
  // §F.6 导出三格式：pack JSON / Markdown 文档 / prompts.chat CSV（导入）
  const exportMarkdown = (): void => {
    const buckets = new Map<string | null, Prompt[]>()
    for (const x of prompts.filter((x) => !x.trashed)) {
      const arr = buckets.get(x.groupId) || []
      arr.push(x)
      buckets.set(x.groupId, arr)
    }
    const out: string[] = [`# 提示词库导出 · ${new Date().toLocaleString()}`, '']
    for (const n of nodes) {
      const list = (buckets.get(n.group.id) || []).sort((a, b) => a.order - b.order)
      if (!list.length) continue
      out.push(`## ${n.code} ${n.group.name}`, '')
      for (const x of list) out.push(`### ${x.title || '未命名'}`, '', x.body.trim(), '', `> ${x.tags.map((t) => '#' + t).join(' ')}${x.summary ? ` · ${x.summary}` : ''}`, '')
    }
    const loose = (buckets.get(null) || []).sort((a, b) => a.order - b.order)
    if (loose.length) {
      out.push('## 未分组', '')
      for (const x of loose) out.push(`### ${x.title || '未命名'}`, '', x.body.trim(), '')
    }
    void island.saveText(out.join('\n'), 'prompt-library', 'md')
  }

  // —— M2：AI 协作（起草/结构化/润色）与语义搜索（R4：一切 AI 改写必经对比确认）——
  const [verOpen, setVerOpen] = useState(false)
  // P1-7 版本可达性：store 只保留最近 20+星标，列表再截 20 会让老星标不可达——加「星标」过滤 chip 展示全部星标
  const [verFilter, setVerFilter] = useState<'recent' | 'star'>('recent')
  const [verDiff, setVerDiff] = useState<string | null>(null)
  const [armedRollback, setArmedRollback] = useState<string | null>(null)
  const [varsOpen, setVarsOpen] = useState(false)
  const [colorOpen, setColorOpen] = useState(false)
  const [analysisOpen, setAnalysisOpen] = useState(false)
  const [analysisDraft, setAnalysisDraft] = useState<{ group: AnalysisMethodGroup; framework: string; outcome: string; keywords: string }>({ group: 'execution', framework: '自定义方法', outcome: '按方法正文输出', keywords: '' })
  const [varsDraft, setVarsDraft] = useState<Record<string, { defaultValue?: string; required?: boolean; desc?: string }>>({})
  const [aiBusy, setAiBusy] = useState<string | null>(null)
  const [aiTidy, setAiTidy] = useState<{ before: string; after: AiTidyResult; targetId: string } | null>(null)
  const [aiPolish, setAiPolish] = useState<{ before: string; after: AiPolishResult; targetId: string } | null>(null)
  const [aiDraft, setAiDraft] = useState<{ before: string; after: AiDraftResult; targetId: string } | null>(null)
  const [aiSearchHits, setAiSearchHits] = useState<string[] | null>(null)
  // 对比面板只展示当前选中条目的结果：切到 B 时不能把 A 的 before/after 挂到 B 下
  const aiCompare = aiTidy && aiTidy.targetId === sel?.id ? aiTidy : aiPolish && aiPolish.targetId === sel?.id ? aiPolish : null
  // 编辑中的草稿按提示词 id 暂存：切换条目/新建后再回来不会丢未保存内容
  const aiSearchSeq = useRef(0)
  const stashEditing = (): void => { if (editing && draft) promptDraftStash.set(draft.id, draft) }
  const llm = (system: string, user: string): Promise<{ ok?: boolean; text?: string; error?: string; truncated?: boolean } | null> => island.llmComplete(p.cfg, system, user, true)

  const runAiTidy = async (item: Prompt): Promise<void> => {
    setAiBusy('tidy')
    try {
      const res = await llm(PROMPT_TIDY_SYSTEM, item.body)
      if (!res?.text) { setImportNote(res?.error ? `AI 结构化失败：${res.error}` : 'AI 结构化失败，请检查模型配置'); return }
      if (res.truncated) { setImportNote('AI 输出达到长度上限（已截断），未应用；请缩短提示词或分段处理'); return }
      const parsed = parseAiTidy(res.text)
      if (parsed) setAiTidy({ before: item.body, after: parsed, targetId: item.id })
      else setImportNote('AI 返回格式无法解析，未应用（可重试）')
    } finally { setAiBusy(null) }
  }
  const runAiPolish = async (item: Prompt, presetId: string, custom?: string): Promise<void> => {
    setAiBusy('polish')
    try {
      const res = await llm(PROMPT_POLISH_SYSTEM, polishInstruction(presetId, custom) + '\n\n' + item.body)
      if (!res?.text) { setImportNote(res?.error ? `AI 润色失败：${res.error}` : 'AI 润色失败，请检查模型配置'); return }
      if (res.truncated) { setImportNote('AI 输出达到长度上限（已截断），未应用；请缩短提示词或分段处理'); return }
      const parsed = parseAiPolish(res.text)
      if (parsed) setAiPolish({ before: item.body, after: parsed, targetId: item.id })
      else setImportNote('AI 返回格式无法解析，未应用（可重试）')
    } finally { setAiBusy(null) }
  }
  // P1-4 AI 起草（P6 协议，已 import）：编辑器正文 = 意图描述；产出必经 before/after 确认（R4，与润色同族）
  const runAiDraft = async (): Promise<void> => {
    if (!draft || !draft.body.trim() || aiBusy) return
    setAiBusy('draft')
    try {
      const id = draft.id
      const res = await llm(PROMPT_DRAFT_SYSTEM, `意图描述：\n${draft.body.slice(0, 2000)}`)
      if (!res?.text) { setImportNote(res?.error ? `AI 起草失败：${res.error}` : 'AI 起草失败，请检查模型配置'); return }
      if (res.truncated) { setImportNote('AI 输出达到长度上限（已截断），未应用'); return }
      const parsed = parseAiDraft(res.text)
      if (parsed) setAiDraft({ before: draft.body, after: parsed, targetId: id })
      else setImportNote('AI 返回格式无法解析，未应用（可重试）')
    } finally { setAiBusy(null) }
  }
  const acceptAi = (): void => {
    // 起草作用于编辑器草稿（不进版本历史；未保存前随时可改）
    if (aiDraft) {
      // 结果只在发起时的草稿上可采纳，避免切到另一条后把 A 的内容写进 B
      if (!draft || draft.id !== aiDraft.targetId) { setAiDraft(null); return }
      setDraft((d) => (d ? { ...d, title: aiDraft.after.title || d.title, body: aiDraft.after.body, summary: aiDraft.after.summary || d.summary, tags: aiDraft.after.tags.length ? aiDraft.after.tags : d.tags } : d))
      setAiDraft(null)
      return
    }
    const apply = (targetId: string, body: string, origin: string, extra?: Partial<Prompt>): void => {
      if (prompts.find((x) => x.id === targetId)?.locked) { setImportNote('该提示词已锁定，先解锁再采纳 AI 结果'); return }
      update((l) => ({ ...l, prompts: l.prompts.map((x) => (x.id === targetId ? { ...x, body, updatedAt: Date.now(), versions: [...(x.versions || []), { id: `v-${Date.now()}`, body: x.body, at: Date.now(), origin }], ...extra } : x)) }))
    }
    if (aiTidy && aiTidy.targetId === sel?.id) { apply(aiTidy.targetId, aiTidy.after.body, 'ai-tidy', { title: aiTidy.after.title, summary: aiTidy.after.summary, tags: aiTidy.after.tags, vars: aiTidy.after.vars }); setAiTidy(null) }
    if (aiPolish && aiPolish.targetId === sel?.id) { apply(aiPolish.targetId, aiPolish.after.body, 'ai-polish'); setAiPolish(null) }
  }
  // §2 硬约束4：目录索引 >300 条分批发（每批一次请求，结果合并），不再静默截断
  const AI_INDEX_CHUNK = 300
  const chunkIndex = (pool: Prompt[]): string[] => {
    const chunks: string[] = []
    for (let i = 0; i < pool.length; i += AI_INDEX_CHUNK) {
      chunks.push(searchIndexLines(pool.slice(i, i + AI_INDEX_CHUNK).map((x) => ({ id: x.id, title: x.title, summary: x.summary, tags: x.tags }))))
    }
    return chunks
  }
  const runAiSearch = async (): Promise<void> => {
    if (aiBusy) return
    const pool = prompts.filter((x) => !x.trashed)
    const q = query.trim()
    if (!pool.length) return
    if (!q) { setImportNote('先输入搜索需求，再让 AI 语义搜索'); return }
    const seq = ++aiSearchSeq.current
    setAiBusy('search')
    const ids: string[] = []
    let failed = 0
    try {
      for (const index of chunkIndex(pool)) {
        const res = await llm(PROMPT_SEARCH_SYSTEM, `需求：${q}

目录：
${index}`)
        if (seq !== aiSearchSeq.current) return // 查询已变化：旧结果不得盖到新关键词上
        const parsed = res?.text ? parseAiSearch(res.text) : null
        if (parsed) ids.push(...parsed.ids)
        else failed++
      }
      if (seq !== aiSearchSeq.current) return
      if (ids.length) {
        setAiSearchHits([...new Set(ids)])
        if (failed) setImportNote(`AI 搜索有 ${failed} 个分块失败，结果可能不完整`)
      } else {
        setImportNote(failed ? 'AI 语义搜索失败，请检查模型配置或稍后重试' : 'AI 语义搜索无匹配结果')
      }
    } finally { setAiBusy((cur) => (cur === 'search' ? null : cur)) }
  }
  const runAiMeta = async (item: Prompt): Promise<void> => {
    setAiBusy('meta')
    try {
      const res = await llm(PROMPT_META_SYSTEM, item.body.slice(0, 4000))
      const parsed = res?.text ? parseAiMeta(res.text) : null
      if (parsed) update((l) => ({ ...l, prompts: l.prompts.map((x) => (x.id === item.id ? { ...x, title: parsed.title || x.title, summary: parsed.summary || x.summary, tags: parsed.tags.length ? parsed.tags : x.tags, updatedAt: Date.now() } : x)) }))
    } finally { setAiBusy(null) }
  }

  // —— P14 AI 体检（报告逐项查看，建议不自动执行；P1-6 起支持逐项人工采纳）——
  const [audit, setAudit] = useState<AiAuditIssue[] | null>(null)
  const runAudit = async (): Promise<void> => {
    const pool = prompts.filter((x) => !x.trashed)
    if (!pool.length || aiBusy) return
    setAiBusy('audit')
    const issues: AiAuditIssue[] = []
    try {
      for (const index of chunkIndex(pool)) {
        const res = await llm(PROMPT_AUDIT_SYSTEM, '目录：\n' + index)
        const parsed = res?.text ? parseAiAudit(res.text) : null
        if (parsed) issues.push(...parsed)
      }
      if (issues.length) setAudit(issues)
    } finally { setAiBusy(null) }
  }
  // P1-6 逐项采纳：按建议类型映射到对应 AI 动作（结构化/润色走 before/after 确认；标签走既有直接应用）。
  // duplicate 是"疑似重复可合并"，无对应 AI 动作——只保留「查看」人工比对，不做「全部采纳」。
  const adoptAuditIssue = (issue: AiAuditIssue): void => {
    if (aiBusy) return
    const first = prompts.find((x) => x.id === issue.ids[0] && !x.trashed)
    if (!first) return
    if (issue.kind === 'structure') void runAiTidy(first)
    else if (issue.kind === 'stale') void runAiPolish(first, 'specific')
    else void runAiMeta(first)
  }

  const promptCount = prompts.filter((x) => !x.trashed).length
  const listPrompts = useMemo(() => {
    if (aiSearchHits) {
      const rank = new Map(aiSearchHits.map((id, i) => [id, i]))
      return prompts.filter((x) => !x.trashed && rank.has(x.id)).sort((a, b) => (rank.get(a.id) ?? 99) - (rank.get(b.id) ?? 99))
    }
    if (query.trim()) return searchPrompts(prompts, query).map((h) => h.prompt)
    let pool = prompts.filter((x) => !x.trashed)
    if (showTrash) pool = prompts.filter((x) => [showTrash && x.trashed].every(Boolean))
    if (groupId) pool = pool.filter((x) => x.groupId === groupId)
    return sortPromptsDefault(pool)
  }, [prompts, query, groupId, showTrash, aiSearchHits])
  // 列表默认只露前 3 条：提示词一多，整列会很长；需要时再逐批展开（也可随时收起）
  const [page, setPage] = useState(PAGE_INITIAL)
  // 从别处（AI 搜索/收录/问答方法选择器）选中一条时，如果它排在收起区，自动展开到能看见它。
  // 只在“选中项变化”时展开一次——否则用户点「收起」会被立刻重新展开。
  const revealedSelRef = useRef<string | null>(null)
  useEffect(() => { setPage(PAGE_INITIAL); revealedSelRef.current = null }, [query, groupId, showTrash])
  useEffect(() => {
    if (!selId) { revealedSelRef.current = null; return }
    if (revealedSelRef.current === selId) return
    revealedSelRef.current = selId
    const idx = listPrompts.findIndex((x) => x.id === selId)
    if (idx >= page) setPage(idx + 1)
  }, [selId, listPrompts, page])
  // 用户改了搜索词/分组/回收站视图就退出 AI 语义结果，否则筛选永远被这组 id 接管
  useEffect(() => { aiSearchSeq.current++; setAiSearchHits(null) }, [query, groupId, showTrash])
  // 切分组/搜索/回收站过滤后，选中项不在当前列表 → 清除选中（右侧不再挂过滤掉的旧提示词；编辑中的草稿不受影响）
  useEffect(() => {
    if (editing || !selId) return
    if (!listPrompts.some((x) => x.id === selId)) { setSelId(null); setEditing(false); setDraft(null) }
  }, [listPrompts, selId, editing])

  // 收录/入库后的视图联动：清过滤切「全部」并选中新条目——否则用户停在空分组时看不见收录结果，误以为点击没反应
  useEffect(() => {
    if (!p.focusPromptId) return
    stashEditing()
    setQuery(''); setShowTrash(false); setGroupId(null)
    setSelId(p.focusPromptId); setEditing(false); setDraft(null)
    p.onFocusPromptDone?.()
  }, [p.focusPromptId])

  const newPrompt = (g?: string | null): void => {
    stashEditing()
    const item: Prompt = {
      id: `p-${Date.now()}`, title: '', body: '', groupId: g ?? groupId, order: prompts.length,
      kind: 'snippet', tags: [], useCount: 0, createdAt: Date.now(), updatedAt: Date.now()
    }
    update((l) => ({ ...l, prompts: [item, ...l.prompts] }))
    setSelId(item.id); setEditing(true); setDraft(item)
  }
  const newGroup = (parent: string | null): void => {
    const g: PromptGroup = { id: `g-${Date.now()}`, name: '新分组', parentId: parent, order: groups.filter((x) => x.parentId === parent).length }
    update((l) => ({ ...l, groups: [...l.groups, g] }))
  }
  // 窄档第二层的返回：清选中 + 退出编辑（与原「取消」同语义）
  const goBackToList = (): void => {
    setSelId(null); setEditing(false); setDraft(null); setAiDraft(null)
    setFillOpen(false); setVarsOpen(false); setColorOpen(false); setVerOpen(false); setVerDiff(null)
  }

  // 两档共用工具条、列表和详情，通过 narrow 决定布局。
  const detailOpen = narrow && ((editing && !!draft) || !!sel)

  // 工具条溢出动作（严禁竖排单字——全收进「⋯更多」浮层）
  const listMenu: MenuItem[] = [
    { kind: 'item', icon: Ico.attach, label: '导入（JSON / CSV）', onClick: () => importFileRef.current?.click() },
    { kind: 'sep' },
    { kind: 'item', icon: Ico.copy, label: '导出 JSON（整库备份）', onClick: exportLibrary },
    { kind: 'item', icon: Ico.kb, label: '导出 Markdown（按分组）', onClick: exportMarkdown },
    { kind: 'item', icon: Ico.layers, label: '导出 CSV（prompts.chat）', hint: 'title/body/tags/summary；再导入自动跳过重复', onClick: exportCsv },
    { kind: 'sep' },
    { kind: 'item', icon: Ico.ai, label: aiBusy === 'audit' ? 'AI 体检中…' : 'AI 体检（目录诊断）', disabled: !!aiBusy, onClick: () => void runAudit() },
  ]
  const polishMenu: MenuItem[] = sel ? POLISH_PRESETS.map((preset) => ({
    kind: 'item' as const, icon: Ico.ai, label: `AI 润色 · ${preset.label}`, hint: preset.instruction, disabled: !!aiBusy,
    onClick: () => { if (!aiBusy) void runAiPolish(sel, preset.id) },
  })) : []
  const detMenu: MenuItem[] = sel ? [
    { kind: 'item', icon: Ico.send, label: '去问答试跑', onClick: () => p.onSendAsk(fillTemplate(sel.body, lastValues[sel.id] || {})) },
    { kind: 'item', icon: Ico.term, label: '复制并前往终端', onClick: () => p.onOpenTerminal(fillTemplate(sel.body, lastValues[sel.id] || {})) },
    { kind: 'item', icon: Ico.link, label: '复制循环规则引用', hint: '@prompt:<id>，规则下发时自动替换为正文', onClick: () => { void island.clipWriteText(`@prompt:${sel.id}`); recordUse(sel) } },
    sel.kind === 'analysis'
      ? { kind: 'item' as const, icon: Ico.brain, label: '分析方法设置…', hint: '分组 / 框架 / 结果形态 / 推荐关键词', active: analysisOpen, onClick: () => { if (analysisOpen) setAnalysisOpen(false); else openAnalysisSettings(sel) } }
      : { kind: 'item' as const, icon: Ico.brain, label: '标为分析方法', hint: '加入气泡分析中心，并可设置分组与框架', onClick: () => { update((l) => ({ ...l, prompts: l.prompts.map((x) => x.id === sel.id ? { ...x, kind: 'analysis' } : x) })); openAnalysisSettings({ ...sel, kind: 'analysis' }) } },
    ...(sel.kind === 'analysis' ? [{ kind: 'item' as const, icon: Ico.close, label: '取消分析方法', hint: '从问答气泡分析中心移除', onClick: () => { update((l) => ({ ...l, prompts: l.prompts.map((x) => x.id === sel.id ? { ...x, kind: 'snippet' } : x) })); setAnalysisOpen(false) } }] : []),
    { kind: 'sep' },
    { kind: 'item', icon: Ico.magic, label: '一键排版（本地）', onClick: () => tidyAndSave(sel) },
    { kind: 'item', icon: Ico.ai, label: aiBusy === 'tidy' ? 'AI 结构化中…' : 'AI 结构化（对比确认）', disabled: !!aiBusy, onClick: () => { if (!aiBusy) void runAiTidy(sel) } },
    ...polishMenu,
    { kind: 'item', icon: Ico.tag, label: aiBusy === 'meta' ? 'AI 起名中…' : 'AI 起名 / 摘要 / 标签', disabled: !!aiBusy, onClick: () => { if (!aiBusy) void runAiMeta(sel) } },
    { kind: 'sep' },
    { kind: 'item', icon: Ico.tag, label: '变量定义…', active: varsOpen, onClick: () => { setVarsOpen(!varsOpen); setVarsDraft({}) } },
    { kind: 'item', icon: Ico.palette, label: '颜色标记…', active: colorOpen, onClick: () => setColorOpen(!colorOpen) },
    { kind: 'item', icon: Ico.history, label: `历史版本…${sel.versions?.length ? `（${sel.versions.length}）` : ''}`, active: verOpen, onClick: () => setVerOpen(!verOpen) },
    { kind: 'sep' },
    { kind: 'item', icon: Ico.pin, label: sel.pinned ? '取消置顶' : '置顶', active: !!sel.pinned, onClick: () => update((l) => ({ ...l, prompts: l.prompts.map((x) => (x.id === sel.id ? { ...x, pinned: !x.pinned } : x)) })) },
    { kind: 'item', icon: Ico.star, label: sel.starred ? '取消收藏' : '收藏', active: !!sel.starred, onClick: () => update((l) => ({ ...l, prompts: l.prompts.map((x) => (x.id === sel.id ? { ...x, starred: !x.starred } : x)) })) },
    { kind: 'item', icon: Ico.lock, label: sel.locked ? '解锁' : '锁定', active: !!sel.locked, onClick: () => update((l) => ({ ...l, prompts: l.prompts.map((x) => (x.id === sel.id ? { ...x, locked: !x.locked } : x)) })) },
  ] : []

  // 自定义分析方法的元数据（分组/框架/结果）用可视化表单写标签，不再要求用户手写 analysis-group:risk
  const openAnalysisSettings = (item: Prompt): void => {
    const tags = item.tags || []
    const groupTag = tags.find((tag) => tag.startsWith('analysis-group:'))
    const groupId = groupTag ? groupTag.slice('analysis-group:'.length) : ''
    setAnalysisDraft({
      group: (ANALYSIS_METHOD_GROUPS.some((group) => group.id === groupId) ? groupId : 'execution') as AnalysisMethodGroup,
      framework: tags.find((tag) => tag.startsWith('framework:'))?.slice('framework:'.length) || '自定义方法',
      outcome: tags.find((tag) => tag.startsWith('outcome:'))?.slice('outcome:'.length) || '按方法正文输出',
      keywords: tags.filter((tag) => !tag.startsWith('analysis-group:') && !tag.startsWith('framework:') && !tag.startsWith('outcome:')).join(', ')
    })
    setAnalysisOpen(true)
  }
  const saveAnalysisSettings = (item: Prompt): void => {
    const tags = [
      `analysis-group:${analysisDraft.group}`,
      `framework:${analysisDraft.framework.trim() || '自定义方法'}`,
      `outcome:${analysisDraft.outcome.trim() || '按方法正文输出'}`,
      ...analysisDraft.keywords.split(/[,，、\s]+/).map((word) => word.trim()).filter(Boolean)
    ]
    update((l) => ({ ...l, prompts: l.prompts.map((x) => (x.id === item.id ? { ...x, tags, updatedAt: Date.now() } : x)) }))
    setAnalysisOpen(false)
  }

  const groupTreeEl = (
    <GroupTree
      nodes={nodes}
      groups={groups}
      selGroupId={groupId}
      wide={!narrow}
      onRename={(id, name) => update((l) => ({ ...l, groups: l.groups.map((g) => g.id === id ? { ...g, name } : g) }))}
      dotColor={(gid) => groupDotColor(gid, prompts)}
      onSelect={(id) => { setGroupId(id); setShowTrash(false) }}
      onAddChild={(parent) => newGroup(parent)}
      onDelete={(id) => update((l) => {
        const affected = new Set<string>([id])
        let changed = true
        while (changed) { changed = false; for (const g of l.groups) if (g.parentId && affected.has(g.parentId) && !affected.has(g.id)) { affected.add(g.id); changed = true } }
        return {
          ...l,
          groups: l.groups.filter((g) => !affected.has(g.id)),
          // 锁定条目不能被删分组的连带操作静默回收：移到未分组，仍可从「全部」找回
          prompts: l.prompts.map((x) => (affected.has(x.groupId || '') ? (x.locked ? { ...x, groupId: null } : { ...x, trashed: true, trashedAt: Date.now() }) : x))
        }
      })}
      onToggle={(id) => update((l) => ({ ...l, groups: l.groups.map((g) => (g.id === id ? { ...g, collapsed: !g.collapsed } : g)) }))}
      onDropOn={(movedId, targetId) => { if (!movedId || movedId === targetId) return; update((l) => ({ ...l, groups: l.groups.map((g) => (g.id === movedId ? { ...g, parentId: targetId } : g)) })) }}
    />
  )

  // 提示词列表（inset-grouped 容器 + hairline 分隔行；空态 / 分页展开）
  const listEl = (
    <div className="ai-scroll" style={{
      flex: 1, minWidth: 0, minHeight: 0, overflowY: 'auto',
      display: 'flex', flexDirection: 'column', gap: SP.md, alignItems: 'stretch',
      padding: narrow ? `0 ${SP.md}px ${SP.md}px` : `0 ${SP.xs}px ${SP.md}px ${SP.md}px`,
    }}>
      {aiSearchHits && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 2px' }}>
          <span style={{ ...text.faint(), fontSize: FS.tiny }}>AI 语义结果 · {listPrompts.length} 条</span>
          <Chip onClick={() => setAiSearchHits(null)}>清除 AI 结果</Chip>
        </div>
      )}
      {listPrompts.length > 0 ? (
        <motion.div variants={staggerContainer} initial="hidden" animate="shown" style={{ flex: 'none', display: 'flex', flexDirection: 'column', ...surface.group() }}>
          {listPrompts.slice(0, page).map((item, i) => (
            <Fragment key={item.id}>
              {i > 0 && <div style={{ ...separatorRow(SP.md + 10) }} />}
              <PromptRow
                p={item} active={item.id === selId}
                selectMode={multi} checked={multiSel.has(item.id)} onToggleCheck={() => toggleCheck(item.id)}
                onClick={() => {
                  if (multi) { toggleCheck(item.id); return } // 多选模式：整行即切换勾选
                  stashEditing()
                  const saved = promptDraftStash.get(item.id)
                  setSelId(item.id); setAiDraft(null)
                  if (saved) { setDraft(saved); setEditing(true) } else { setEditing(false); setDraft(null) }
                }}
              />
            </Fragment>
          ))}
        </motion.div>
      ) : (
        <EmptyState
          icon={Ico.prompts}
          title={query ? '没有匹配的提示词' : showTrash ? '回收站是空的' : '还没有提示词'}
          desc={query ? '试试别的关键词，或交给 AI 语义搜索' : '点「新建」粘贴你的第一段提示词'}
          action={query && !aiSearchHits ? (
            <Button sm onClick={() => void runAiSearch()}>{aiBusy === 'search' ? 'AI 搜索中…' : '问 AI：语义搜索'}</Button>
          ) : undefined}
        />
      )}
      {listPrompts.length > PAGE_INITIAL && (
        <div style={{ display: 'flex', gap: 6, justifyContent: 'center', alignItems: 'center', flex: 'none' }}>
          {listPrompts.length > page && (
            <Button variant="ghost" sm onClick={() => setPage((v) => v + PAGE_STEP)}>展开更多（{listPrompts.length - page}）</Button>
          )}
          {page > PAGE_INITIAL && (
            <Button variant="ghost" sm onClick={() => setPage(PAGE_INITIAL)}>收起</Button>
          )}
        </div>
      )}
    </div>
  )

  // 详情（含编辑器）：窄档=第二层（圆角"内容井"），宽档=第三栏（比列表再深一档的 recessed 底 + 发型线分界）
  const detailEl = (
    <div key={sel?.id ?? (editing ? 'editing' : 'empty')} style={{
      flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column',
      padding: narrow ? `${SP.xs}px ${SP.md}px ${SP.md}px` : `0 0 ${SP.md}px ${SP.md}px`,
      background: paneRecessed(),
      borderRadius: narrow ? R.lg : 0,
      // 正文焦点态描边（inset 井）：聚焦时 accent 半透明，失焦回透明（窄）/发型线（宽）；只过渡 border-color
      border: narrow ? `0.5px solid ${bodyFocus ? accent(0.82, 0.4) : 'transparent'}` : 'none',
      borderLeft: narrow ? 'none' : `0.5px solid ${bodyFocus ? accent(0.82, 0.4) : hairline(0.08)}`,
      transition: 'border-color 0.2s ease',
    }}>
      {(editing && draft) || sel ? (
        <>
          {/* 头部带：中性 tinted（fill(2)）+ 左缘 3px 该提示词颜色条——色彩身份一眼可辨但不再
              大面积铺色（2026-11-29 用户反馈：色块过多、列表卡/详情各一副颜色，极不统一）。
              与列表卡左缘色条同源，全模块色彩只留这一种身份表达。 */}
          <div style={{
            flex: 'none', marginBottom: SP.sm, padding: `${SP.sm + 2}px ${SP.sm + 4}px`,
            borderRadius: R.lg, background: fill(2),
            borderLeft: `3px solid ${promptMark((editing && draft ? draft : sel)?.color) || accent(0.7, 0.4)}`,
            borderTop: `0.5px solid ${hairline(0.06)}`, borderRight: `0.5px solid ${hairline(0.06)}`, borderBottom: `0.5px solid ${hairline(0.06)}`,
            display: 'flex', alignItems: 'flex-start', gap: 8,
          }}>
            {narrow && <IconButton icon={ChevronLeft} title="返回列表" onClick={goBackToList} size={26} style={{ flex: 'none', marginTop: 3 }} />}
            {editing && draft ? (
              <>
                <input
                  value={draft.title}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value.slice(0, 80) })}
                  placeholder="标题"
                  style={{ flex: 1, minWidth: 40, ...text.title(), background: 'transparent', border: 'none', outline: 'none', fontFamily: 'inherit', padding: '2px 0' }}
                />
                {draftVars.length > 0 && <Badge color="purple" style={{ flex: 'none', marginTop: 5 }}>{'{{}}'} {draftVars.length}</Badge>}
                <Button sm onClick={saveDraft}>保存</Button>
                <IconButton icon={Ico.close} title="取消编辑" onClick={() => { if (draft) promptDraftStash.delete(draft.id); setEditing(false); setDraft(null); setAiDraft(null) }} size={24} style={{ flex: 'none', marginTop: 3 }} />
              </>
            ) : sel ? (
              <>
                <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    {sel.pinned && <Ico.pin size={12} style={{ color: sem.warn, flex: 'none' }} />}
                    {sel.locked && <Ico.lock size={12} style={{ color: ink(3), flex: 'none' }} />}
                    <span style={{ ...text.title(), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sel.title || '未命名'}</span>
                    {sel.trashed && <Badge color="amber">回收站</Badge>}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, flexWrap: 'wrap' }}>
                    {sel.kind !== 'snippet' && <span style={heroPill}>{sel.kind === 'method' ? '方法' : sel.kind === 'analysis' ? '分析' : sel.kind === 'command' ? '命令' : '自动化'}</span>}
                    {sel.tags.slice(0, 3).map((t) => <span key={t} style={heroPill}>#{t}</span>)}
                    {selVars.length > 0 && <Badge color="purple">{'{{}}'} {selVars.length}</Badge>}
                    <span style={{ ...text.dim(), fontSize: FS.tiny, fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
                      {sel.useCount > 0 ? `使用 ${sel.useCount} 次` : '未用过'} · {relTime(sel.updatedAt)}
                    </span>
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end', rowGap: 4, flex: 'none', maxWidth: 152 }}>
                  {sel.trashed && <Button sm onClick={() => restorePrompt(sel)}>还原</Button>}
                  <IconButton icon={Ico.copy} title="复制正文" onClick={() => copyPrompt(sel)} size={24} style={{ flex: 'none' }} />
                  {hasVars(sel) && <IconButton icon={Ico.tag} title="填槽使用" active={fillOpen} onClick={() => setFillOpen(!fillOpen)} size={24} style={{ flex: 'none' }} />}
                  <IconButton icon={Ico.edit} title="编辑" onClick={() => { setDraft(sel); setEditing(true) }} size={24} style={{ flex: 'none' }} />
                  {armedDelete === sel.id ? (
                    <Button variant="danger" sm onClick={() => { deletePrompt(sel.id); setArmedDelete(null) }}>确认删除</Button>
                  ) : (
                    <IconButton icon={Ico.del} title="删除（进回收站）" onClick={() => setArmedDelete(sel.id)} size={24} style={{ flex: 'none' }} />
                  )}
                  <span style={{ position: 'relative', display: 'inline-flex', flex: 'none' }}>
                    <IconButton icon={MoreHorizontal} title="更多操作" active={detMenuOpen} onClick={() => setDetMenuOpen((v) => !v)} size={24} />
                    <PopMenu open={detMenuOpen} onClose={() => setDetMenuOpen(false)} items={detMenu} minWidth={216} />
                  </span>
                </div>
              </>
            ) : null}
          </div>

          {editing && draft ? (
            <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
              {/* LangGPT 锚点条：解析草稿 # 分区，点按滚动定位（随正文实时更新；无分区给淡提示）。
                  胶囊直接用岛内 Chip 组件观感（fill(1) 底 + pressable 透明度下沉）。 */}
              {draftSections.length === 0 ? (
                <div style={{ flex: 'none', padding: `0 2px ${SP.xs}px`, ...text.faint() }}>用 # 标题分节可在导航</div>
              ) : (
                <div className="noscrollbar" style={{ flex: 'none', display: 'flex', gap: 6, overflowX: 'auto', padding: `0 2px ${SP.xs}px`, scrollbarWidth: 'none' }}>
                  {draftSections.map((s) => (
                    <Chip key={s.line} onClick={() => jumpToSection(s.line)} title={`${s.title} · 第 ${s.line + 1} 行`}
                      style={{ flex: 'none', maxWidth: 150, overflow: 'hidden', padding: '3px 10px' }}>
                      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{s.title}</span>
                    </Chip>
                  ))}
                </div>
              )}
              <textarea
                ref={taRef}
                value={draft.body}
                onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                placeholder={'粘贴或编写提示词…支持 {{变量}} 占位与 # 分区标题；也可只写一句意图，交给 AI 起草'}
                spellCheck={false}
                onFocus={() => setBodyFocus(true)}
                onBlur={() => setBodyFocus(false)}
                style={{ flex: 1, resize: 'none', background: 'transparent', border: 'none', outline: 'none', color: ink(1), padding: `${SP.sm}px 2px`, ...text.mono(12.5), lineHeight: 1.6 }}
              />
              {/* 实时预览条：{{变量}} 高亮只在预览态做（textarea 无法富文本），随正文即时更新 */}
              {draft.body.trim() && (
                <div style={{ flex: 'none', margin: `${SP.xs}px 0 0`, background: fill(1), borderRadius: R.md, padding: `${SP.xs + 1}px ${SP.sm}px ${SP.sm - 2}px`, borderTop: `0.5px solid ${hairline(0.08)}` }}>
                  <span style={{ ...text.overline() }}>实时预览 · {'{{变量}}'} 高亮</span>
                  <VarPreview body={draft.body} maxHeight={130} />
                </div>
              )}
              {aiDraft && draft?.id === aiDraft.targetId && (
                <div style={{ borderTop: hairline(0.08), background: fill(1), borderRadius: R.md, padding: SP.sm + 2, marginTop: SP.xs, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ ...text.overline(), flex: 1 }}>AI 起草（before / after）· 采用后回填编辑器</span>
                    <Button sm onClick={acceptAi}>采用</Button>
                    <Button variant="ghost" sm onClick={() => setAiDraft(null)}>放弃</Button>
                  </div>
                  <div style={{ display: 'flex', flexDirection: narrow ? 'column' : 'row', gap: 8, minHeight: 100, maxHeight: 220 }}>
                    <div className="ai-scroll" style={{ flex: 1, overflow: 'auto', background: fill(2), borderRadius: R.sm, padding: 8, ...text.mono(11), color: ink(2), whiteSpace: 'pre-wrap' }}>{aiDraft.before}</div>
                    <div className="ai-scroll" style={{ flex: 1, overflow: 'auto', background: fill(2), borderRadius: R.sm, padding: 8, ...text.mono(11), color: ink(1), whiteSpace: 'pre-wrap' }}>{aiDraft.after.body}</div>
                  </div>
                </div>
              )}
              <div style={{ display: 'flex', gap: 8, padding: `${SP.sm}px 2px 0`, borderTop: hairline(0.08), marginTop: SP.xs, ...text.faint(), alignItems: 'center', flexWrap: 'wrap' }}>
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>{draft.body.length} 字 · ≈{tokenEstimate(draft.body)} tokens · {draftVars.length} 个变量</span>
                <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                  <button
                    onClick={() => { if (llmOk && draft.body.trim() && !aiBusy) void runAiDraft() }}
                    disabled={!llmOk || !draft.body.trim() || aiBusy !== null}
                    title={!llmOk ? '先在设置里配置模型与 API Key 后可用' : '把正文当意图描述，AI 起草完整提示词（结果需对比确认）'}
                    style={{ ...miniBtn, opacity: !llmOk || !draft.body.trim() || aiBusy !== null ? 0.45 : 1, cursor: !llmOk || !draft.body.trim() || aiBusy !== null ? 'default' : 'pointer' }}
                  >{aiBusy === 'draft' ? '起草中…' : 'AI 起草'}</button>
                  <button onClick={() => setDraft({ ...draft, body: tidyPromptText(draft.body) })} style={miniBtn}>一键排版</button>
                  <button onClick={() => setDraft({ ...draft, body: fillTemplate(draft.body, quickValues(draft)) })} style={miniBtn}>示例填槽</button>
                </span>
              </div>
            </div>
          ) : sel ? (
            <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
              {sel.lastUsedAt && (!sel.ratedAt || sel.ratedAt < sel.lastUsedAt) && (
                <div style={{ flex: 'none', padding: `6px 10px`, marginBottom: SP.xs, background: fill(1), borderRadius: R.sm, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', ...text.faint() }}>
                  <span>上次使用（{relTime(sel.lastUsedAt)}）效果如何？</span>
                  <button style={miniBtn} onClick={() => markEffect(sel, true)}>有帮助</button>
                  <button style={miniBtn} onClick={() => markEffect(sel, false)}>没帮助</button>
                  <button style={{ ...miniBtn, opacity: 0.7 }} onClick={() => dismissEffect(sel)}>忽略</button>
                </div>
              )}
              {colorOpen && (
                <div style={{ flex: 'none', padding: `${SP.sm}px 10px`, marginBottom: SP.xs, background: fill(1), borderRadius: R.sm, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ ...text.overline(), flex: 1 }}>颜色标记</span>
                  {promptMarkColors.map((c) => (
                    <button key={c.key} title={c.key} onClick={() => { setColor(sel, c.key); setColorOpen(false) }}
                      style={{ width: 18, height: 18, borderRadius: R.pill, background: c.css, border: sel.color === c.key ? `1.5px solid ${ink(1)}` : `0.5px solid ${hairline(0.14)}`, cursor: 'pointer', flexShrink: 0 }} />
                  ))}
                  <button style={miniBtn} onClick={() => { setColor(sel, undefined); setColorOpen(false) }}>无色</button>
                </div>
              )}
              {analysisOpen && sel.kind === 'analysis' && (
                <div style={{ flex: 'none', padding: SP.sm + 2, marginBottom: SP.xs, background: fill(1), borderRadius: R.md, display: 'flex', flexDirection: 'column', gap: 7 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ ...text.overline(), flex: 1 }}>分析方法设置</span>
                    <IconButton icon={Ico.close} size={20} onClick={() => setAnalysisOpen(false)} title="收起" />
                  </div>
                  <span style={{ ...text.faint(), fontSize: 10.5, lineHeight: 1.5 }}>这些设置决定它出现在分析面板的哪一组、按什么关键词推荐，以及结果形态说明。</span>
                  <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                    {ANALYSIS_METHOD_GROUPS.map((group) => (
                      <Chip key={group.id} active={analysisDraft.group === group.id} title={group.description} onClick={() => setAnalysisDraft((draft) => ({ ...draft, group: group.id }))}>{group.label}</Chip>
                    ))}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span style={{ ...text.faint(), width: 54, flexShrink: 0 }}>框架</span>
                    <Input value={analysisDraft.framework} onChange={(value) => setAnalysisDraft((draft) => ({ ...draft, framework: value.slice(0, 40) }))} placeholder="如：5 Whys" style={{ flex: 1, minWidth: 140 }} />
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span style={{ ...text.faint(), width: 54, flexShrink: 0 }}>结果</span>
                    <Input value={analysisDraft.outcome} onChange={(value) => setAnalysisDraft((draft) => ({ ...draft, outcome: value.slice(0, 60) }))} placeholder="如：根因链与验证动作" style={{ flex: 1, minWidth: 140 }} />
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span style={{ ...text.faint(), width: 54, flexShrink: 0 }}>关键词</span>
                    <Input value={analysisDraft.keywords} onChange={(value) => setAnalysisDraft((draft) => ({ ...draft, keywords: value.slice(0, 160) }))} placeholder="逗号分隔；命中越多越容易被推荐" style={{ flex: 1, minWidth: 140 }} />
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                    <Button variant="ghost" sm onClick={() => setAnalysisOpen(false)}>取消</Button>
                    <Button sm onClick={() => saveAnalysisSettings(sel)}>保存设置</Button>
                  </div>
                </div>
              )}
              {fillOpen && hasVars(sel) && (
                <div style={{ flex: 'none', ...surface.inset(), padding: SP.sm + 2, marginBottom: SP.xs, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {(() => { const missing = missingRequired(sel, fillValues); const unfilled = selVars.filter((n) => !(fillValues[n] || '').trim()); return (<>
                  {selVars.map((name) => {
                    const meta = varMeta(sel, name)
                    const isMissing = missing.includes(name)
                    return (
                    <div key={name} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ ...text.mono(11), width: 90, flexShrink: 0, overflow: 'hidden', textOverflow: 'ellipsis', color: isMissing ? sem.danger : ink(2), textDecoration: isMissing ? 'underline dotted' : 'none' }} title={meta?.desc || ''}>{'{{'}{name}{'}}'}{meta?.required ? ' *' : ''}</span>
                      <Input value={fillValues[name] || ''} onChange={(v) => setFillValues({ ...fillValues, [name]: v })} placeholder={meta?.defaultValue || '填入该变量…'} style={{ flex: 1, minWidth: 40 }} />
                      {/* {{selection}} 选区注入语义（spec §F.6 P7）：发送时注入「当前选区文本」——
                          最小实现 = 先复制选区再从剪贴板填入（island.clipReadText 既有通道），不做全局选区监听 */}
                      <button
                        title={name === 'selection' ? '选区注入：先复制选区文本，点此从剪贴板填入（不监听全局选区）' : '从剪贴板填入'}
                        onClick={() => { void island.clipReadText().then((t) => { if (t) setFillValues((m) => ({ ...m, [name]: t.slice(0, 500) })) }) }}
                        style={miniBtn}
                      >{name === 'selection' ? '从剪贴板' : '贴板'}</button>
                    </div>
                    )
                  })}
                  {(sel.combos || []).length > 0 && (
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                      {(sel.combos || []).map((c) => (
                        <span key={c.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                          <Chip onClick={() => setFillValues((m) => ({ ...m, ...c.values }))} title="应用此组合">{c.label}</Chip>
                          <button onClick={() => removeCombo(sel, c.id)} title="删除组合" style={{ background: 'none', border: 'none', color: ink(4), cursor: 'pointer', fontSize: 11, lineHeight: 1 }}>×</button>
                        </span>
                      ))}
                    </div>
                  )}
                  {missing.length > 0 && <span style={{ ...text.faint(), fontSize: 10.5, color: sem.danger }}>必填未填：{missing.map((m) => `{{${m}}}`).join('、')}</span>}
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    <Button sm disabled={missing.length > 0} onClick={() => copyPrompt(sel, fillValues)}>复制填槽结果</Button>
                    <Button variant="ghost" sm disabled={missing.length > 0} onClick={() => p.onSendAsk(fillTemplate(sel.body, fillValues))}>带槽去问答</Button>
                    <button style={miniBtn} onClick={() => saveCombo(sel)}>存为组合</button>
                  </div>
                  {/* 实时预览：随输入即时更新；未填 {{name}} 原样保留并淡显（accent 底色 chip） */}
                  <div style={{ borderTop: `0.5px solid ${hairline(0.08)}`, paddingTop: 5, display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span style={{ ...text.overline() }}>
                      {unfilled.length > 0 ? `实时预览 · 未填 ${unfilled.length} 项原样保留` : '实时预览 · 已填满'}
                    </span>
                    <VarPreview body={sel.body} values={fillValues} maxHeight={190} />
                  </div>
                  </>) })()}
                </div>
              )}
              {varsOpen && (
                <div style={{ flex: 'none', padding: SP.sm + 2, marginBottom: SP.xs, background: fill(1), borderRadius: R.md, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ ...text.overline(), flex: 1 }}>变量定义 · {selVars.length}</span>
                    <IconButton icon={Ico.close} size={20} onClick={() => setVarsOpen(false)} title="收起" />
                  </div>
                  {selVars.length === 0 && <span style={{ ...text.faint(), lineHeight: 1.6 }}>正文里还没有 {'{{变量}}'}——在正文中用 {'{{名称}}'} 占位后回到这里定义默认值。</span>}
                  {selVars.map((name) => {
                    const meta = varsDraft[name] || sel.vars?.find((v) => v.name === name) || {}
                    return (
                      <div key={name} style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                        <span style={{ ...text.mono(11), color: ink(2), width: 84, flexShrink: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{'{{'}{name}{'}}'}</span>
                        <input placeholder="默认值" value={meta.defaultValue || ''} onChange={(e) => setVarsDraft((m) => ({ ...m, [name]: { ...meta, defaultValue: e.target.value.slice(0, 200) } }))} style={{ flex: 1, minWidth: 0, fontSize: FS.small, background: fill(2), border: `0.5px solid ${hairline(0.06)}`, borderRadius: R.sm, padding: '4px 8px', color: ink(1), outline: 'none', fontFamily: 'inherit' }} />
                        <input placeholder="说明" value={meta.desc || ''} onChange={(e) => setVarsDraft((m) => ({ ...m, [name]: { ...meta, desc: e.target.value.slice(0, 120) } }))} style={{ flex: 1, minWidth: 0, fontSize: FS.small, background: fill(2), border: `0.5px solid ${hairline(0.06)}`, borderRadius: R.sm, padding: '4px 8px', color: ink(1), outline: 'none', fontFamily: 'inherit' }} />
                        <Chip active={!!meta.required} onClick={() => setVarsDraft((m) => ({ ...m, [name]: { ...meta, required: !meta.required } }))}>必填</Chip>
                      </div>
                    )
                  })}
                  {selVars.length > 0 && (
                    <Button sm onClick={() => {
                      update((l) => ({ ...l, prompts: l.prompts.map((x) => (x.id === sel.id ? { ...x, vars: selVars.map((name) => ({ ...(sel.vars?.find((v) => v.name === name) || {}), ...(varsDraft[name] || {}), name })), updatedAt: Date.now() } : x)) }))
                      setVarsOpen(false)
                    }}>保存变量定义</Button>
                  )}
                </div>
              )}
              {verOpen && sel.versions && sel.versions.length > 0 && (
                <div className="ai-scroll" style={{ flex: 'none', padding: SP.sm + 2, marginBottom: SP.xs, background: fill(1), borderRadius: R.md, maxHeight: 240, overflowY: 'auto' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4, flexWrap: 'wrap' }}>
                    <span style={{ ...text.overline(), flex: 1, minWidth: 40 }}>版本历史 · {sel.versions.length}</span>
                    <Chip active={verFilter === 'recent'} onClick={() => setVerFilter('recent')} title="最近 20 个版本">最近 20</Chip>
                    <Chip active={verFilter === 'star'} onClick={() => setVerFilter('star')} title="全部星标版本（跨截断永久保留）">星标 {sel.versions.filter((v) => v.starred).length}</Chip>
                    <IconButton icon={Ico.close} size={20} onClick={() => { setVerOpen(false); setVerDiff(null) }} title="收起" />
                  </div>
                  {verFilter === 'star' && !sel.versions.some((v) => v.starred) && (
                    <span style={{ ...text.faint(), fontSize: 10.5 }}>还没有星标版本——点版本行的「☆ 星标」可跨截断永久保留。</span>
                  )}
                  {(verFilter === 'star'
                    ? sel.versions.filter((v) => v.starred).slice().sort((a, b) => b.at - a.at)
                    : [...sel.versions].reverse().slice(0, 20)
                  ).map((v) => (
                    <div key={v.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0', borderBottom: `0.5px solid ${hairline(0.06)}`, flexWrap: 'wrap' }}>
                      <span style={{ ...text.mono(10.5), color: ink(3), fontVariantNumeric: 'tabular-nums' }}>{new Date(v.at).toLocaleString()}</span>
                      <span style={{ ...text.faint(), fontSize: 10.5, width: 64 }}>{originLabel(v.origin)}</span>
                      <span style={{ marginLeft: 'auto', display: 'flex', gap: 5 }}>
                        <button style={{ ...miniBtn, color: v.starred ? sem.warn : undefined }} title={v.starred ? '取消星标（星标版本跨截断永久保留）' : '星标该版本（跨截断永久保留）'} onClick={() => toggleVersionStar(sel, v.id)}>{v.starred ? '★ 星标' : '☆ 星标'}</button>
                        <button style={miniBtn} onClick={() => setVerDiff(verDiff === v.id ? null : v.id)}>{verDiff === v.id ? '收起对比' : '对比'}</button>
                        {armedRollback === v.id ? (
                          <Button variant="danger" sm onClick={() => {
                            update((l) => ({ ...l, prompts: l.prompts.map((x) => (x.id === sel.id ? { ...x, body: v.body, updatedAt: Date.now(), versions: [...(x.versions || []), { id: `v-${Date.now()}`, body: x.body, at: Date.now(), origin: 'rollback' }] } : x)) }))
                            setArmedRollback(null); setVerOpen(false); setVerDiff(null)
                          }}>确认恢复</Button>
                        ) : (
                          <button style={miniBtn} onClick={() => { if (!sel.locked) setArmedRollback(v.id) }}>恢复</button>
                        )}
                      </span>
                    </div>
                  ))}
                  {verDiff && sel.versions.filter((v) => v.id === verDiff).map((v) => (
                    <div key={'d' + v.id} className="ai-scroll" style={{ marginTop: 4, background: fill(2), borderRadius: R.sm, padding: 8, maxHeight: 140, overflow: 'auto', ...text.mono(11) }}>
                      {lineDiff(v.body, sel.body).map((r, ri) => (
                        <div key={ri} style={{ color: r.type === 'add' ? sem.run : r.type === 'del' ? sem.danger : ink(3), whiteSpace: 'pre-wrap' }}>
                          {r.type === 'add' ? '+ ' : r.type === 'del' ? '- ' : '  '}{r.text}
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
              {aiCompare && (
                <div style={{ flex: 'none', padding: SP.sm + 2, marginBottom: SP.xs, background: fill(1), borderRadius: R.md, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ ...text.overline(), flex: 1, minWidth: 40 }}>{aiTidy && aiCompare === aiTidy ? 'AI 结构化重组（before / after）' : 'AI 润色对比'}</span>
                    {aiPolish && aiCompare === aiPolish && <span style={{ ...text.faint(), fontSize: 10.5 }}>{aiPolish.after.changes.join(' · ')}</span>}
                    <Button sm onClick={acceptAi}>采用</Button>
                    <Button variant="ghost" sm onClick={() => { setAiTidy(null); setAiPolish(null); setAiDraft(null) }}>放弃</Button>
                  </div>
                  <div style={{ display: 'flex', flexDirection: narrow ? 'column' : 'row', gap: 8, minHeight: 120, maxHeight: 220 }}>
                    <div className="ai-scroll" style={{ flex: 1, overflow: 'auto', background: fill(2), borderRadius: R.sm, padding: 8, ...text.mono(11), color: ink(2), whiteSpace: 'pre-wrap' }}>{aiCompare.before}</div>
                    <div className="ai-scroll" style={{ flex: 1, overflow: 'auto', background: fill(2), borderRadius: R.sm, padding: 8, ...text.mono(11), color: ink(1), whiteSpace: 'pre-wrap' }}>{aiCompare.after.body}</div>
                  </div>
                </div>
              )}
              <div className="ai-scroll" style={{ flex: 1, overflowY: 'auto', minHeight: 0, padding: `2px 2px ${SP.xs}px`, userSelect: 'text', WebkitUserSelect: 'text' }}>
                {/* 阅读排版（问答区同级 prose 品质）：15px/1.8 行距、分级标题，白名单渲染无注入面。
                    默认折叠：>500 字的长文只预览头部（防整段铺满详情栏），点「展开全文」再看完整正文；编辑/填槽/复制不受影响 */}
                {LONG_BODY && !bodyOpen ? (
                  <div style={{ position: 'relative' }}>
                    <div style={{ maxHeight: 240, overflow: 'hidden' }}>
                      <Markdown text={sel.body.slice(0, Math.min(sel.body.length, 1200))} reader />
                    </div>
                    <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 48, background: 'linear-gradient(to bottom, transparent, rgba(0,0,0,0.18))', pointerEvents: 'none' }} />
                    <div style={{ display: 'flex', justifyContent: 'center', padding: `${SP.xs}px 0 0` }}>
                      <Button sm variant="tinted" onClick={() => setBodyOpen(true)}>展开全文（{sel.body.length} 字）</Button>
                    </div>
                  </div>
                ) : LONG_BODY && bodyOpen ? (
                  /* 展开态给明确的收起动作（2026-11-29 用户反馈：展开后没有折叠回去的按钮） */
                  <div>
                    <Markdown text={sel.body} reader />
                    <div style={{ display: 'flex', justifyContent: 'center', padding: `${SP.xs}px 0 0` }}>
                      <Button sm variant="ghost" onClick={() => setBodyOpen(false)}>收起正文</Button>
                    </div>
                  </div>
                ) : (
                  <Markdown text={sel.body} reader />
                )}
              </div>
              <div style={{ flex: 'none', padding: `${SP.xs}px 2px 0`, borderTop: hairline(0.08), ...text.faint(), display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>{sel.body.length} 字 · ≈{tokenEstimate(sel.body)} tokens</span>
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>使用 {sel.useCount} 次 · {relTime(sel.lastUsedAt) || '未用过'}</span>
                <span style={{ marginLeft: 'auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sel.tags.map((t) => `#${t}`).join(' ')}</span>
              </div>
            </div>
          ) : null}
        </>
      ) : (
        <EmptyState icon={Ico.prompts} title="提示词工作台" desc="选一条提示词查看详情；粘贴进来一键排版，变量填槽后复制或直发问答" style={{ margin: 'auto', maxWidth: 420 }} />
      )}
    </div>
  )

  return (
    <motion.div ref={rootRef} variants={tabContent} initial="hidden" animate="shown" style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <input ref={importFileRef} type="file" accept=".json,.csv" style={{ display: 'none' }} onChange={(e) => { const f = e.target.files?.[0]; if (f) void importFromFile(f); e.target.value = '' }} />

      {/* 工具条：图标钮 + 必要文字钮，单行右对齐；溢出动作在「⋯更多」 */}
      <div style={{ flex: 'none', padding: `${SP.sm}px ${SP.md}px 0`, display: 'flex', flexDirection: 'column', gap: SP.sm }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 28 }}>
          <span style={{ ...text.overline(), flexShrink: 0 }}>{showTrash ? '回收站' : '提示词'}{showTrash ? '' : ` · ${promptCount}`}</span>
          <span style={{ flex: 1 }} />
          <IconButton icon={Ico.done} title={multi ? '退出多选' : '多选（批量移动 / 回收站 / 导出 CSV）'} active={multi} onClick={() => (multi ? exitMulti() : enterMulti())} size={24} />
          <IconButton icon={Ico.del} title={showTrash ? '退出回收站' : '回收站'} active={showTrash} onClick={() => { setShowTrash((v) => !v); exitMulti() }} size={24} />
          <span style={{ position: 'relative', display: 'inline-flex' }}>
            <IconButton icon={MoreHorizontal} title="导入 / 导出 / AI 体检" active={listMenuOpen} onClick={() => setListMenuOpen((v) => !v)} size={24} />
            <PopMenu open={listMenuOpen} onClose={() => setListMenuOpen(false)} items={listMenu} minWidth={224} />
          </span>
          <Button variant="primary" sm icon={Ico.add} onClick={() => newPrompt()}>新建</Button>
        </div>
        <Input value={query} onChange={setQuery} placeholder="搜索标题 / 标签 / 正文…" icon={Ico.search} />
        {p.loadError && (
          <div style={{ marginTop: -SP.xs, padding: '7px 9px', borderRadius: R.sm, background: semBg(sem.warn, 0.12), color: sem.warn, fontSize: 10.5, lineHeight: 1.5 }}>
            {p.loadError}。原文件未被覆盖：修复或从 `.bad.json` 备份导入即可恢复；在恢复前新增的条目会保存到当前文件。
          </div>
        )}
        {importNote && (
          <div style={{ marginTop: -SP.xs, ...text.faint(), fontSize: 10.5, color: sem.calm }}>{importNote}</div>
        )}
      </div>

      {/* 窄档：分组 Chips 横滚（含「全部」）+ 分组管理展开面板；宽档由三栏里的树承担 */}
      {narrow && (
        <div className="noscrollbar" style={{ flex: 'none', display: 'flex', alignItems: 'center', gap: 6, overflowX: 'auto', padding: `${SP.xs}px ${SP.md}px 0`, scrollbarWidth: 'none' }}>
          <Chip active={groupId === null && !showTrash} onClick={() => { setGroupId(null); setShowTrash(false) }}>全部</Chip>
          {nodes.map((n) => {
            const dot = groupDotColor(n.group.id, prompts)
            return (
              <Chip key={n.group.id} active={groupId === n.group.id} onClick={() => { setGroupId(n.group.id); setShowTrash(false) }}>
                {dot && <span style={{ width: 6, height: 6, borderRadius: R.pill, background: dot, flex: 'none' }} />}
                {n.code} {n.group.name}
              </Chip>
            )
          })}
          <Chip icon={Ico.folderPlus} active={grpManage} title="分组管理（新建 / 重命名 / 拖拽归组）" onClick={() => setGrpManage((v) => !v)}>分组</Chip>
        </div>
      )}
      {narrow && grpManage && (
        <div className="ai-scroll" style={{ flex: 'none', margin: `${SP.xs}px ${SP.md}px 0`, maxHeight: 210, overflowY: 'auto', ...surface.inset(), padding: SP.xs }}>
          {groupTreeEl}
        </div>
      )}

      {/* AI 体检报告（两档都挂在工具条正下方，逐项人工采纳） */}
      {audit && (
        <div className="ai-scroll" style={{ flex: 'none', margin: `${SP.sm}px ${SP.md}px 0`, ...surface.inset(), padding: SP.sm + 2, display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 170, overflowY: 'auto' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ ...text.overline(), flex: 1 }}>AI 体检报告 · {audit.length} 项建议</span>
            <IconButton icon={Ico.close} size={20} onClick={() => setAudit(null)} title="关闭" />
          </div>
          {audit.map((issue, i) => {
            const first = prompts.find((x) => x.id === issue.ids[0])
            const kindLabel = issue.kind === 'duplicate' ? '疑似重复' : issue.kind === 'stale' ? '陈旧' : issue.kind === 'structure' ? '缺结构' : '标签'
            return (
              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: FS.small, minWidth: 0 }}>
                <Badge color={issue.kind === 'duplicate' ? 'amber' : issue.kind === 'stale' ? 'gray' : 'blue'}>{kindLabel}</Badge>
                <span style={{ ...text.dim(), flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{issue.note}</span>
                {first && issue.kind !== 'duplicate' && (
                  <button style={{ ...miniBtn, opacity: aiBusy ? 0.45 : 1 }} disabled={!!aiBusy}
                    title={issue.kind === 'structure' ? '采纳：对第一条做 AI 结构化重组（对比确认后生效）' : issue.kind === 'stale' ? '采纳：AI 润色·更具体（对比确认后生效）' : '采纳：AI 起名/摘要/标签（直接应用）'}
                    onClick={() => adoptAuditIssue(issue)}>采纳</button>
                )}
                {first && <button style={miniBtn} onClick={() => { setSelId(first.id); setShowTrash(false) }}>查看</button>}
              </div>
            )
          })}
        </div>
      )}

      {/* 主区：窄档单列主从（列表 ↔ 详情/编辑器第二层）；宽档三栏 */}
      {narrow ? (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', paddingTop: SP.sm }}>
          {detailOpen ? (
            <motion.div key={editing && draft ? 'prompts-editor' : `prompts-detail-${sel?.id || ''}`} variants={fadeScaleIn} initial="initial" animate="animate" style={{ flex: 1, minHeight: 0, display: 'flex' }}>
              {detailEl}
            </motion.div>
          ) : (
            <motion.div key="prompts-list" variants={fadeScaleIn} initial="initial" animate="animate" style={{ flex: 1, minHeight: 0, display: 'flex' }}>
              {listEl}
            </motion.div>
          )}
        </div>
      ) : (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', paddingTop: SP.sm }}>
          <div style={{ width: 180, flexShrink: 0, display: 'flex', flexDirection: 'column', minHeight: 0, borderRight: `0.5px solid ${hairline(0.08)}` }}>
            {groupTreeEl}
          </div>
          {/* 列表栏：fill(1) 洗色 + 分组容器（fill(2)）叠出层次；与详情栏的分界由详情栏的 recessed 底 + borderLeft 承担 */}
          <div style={{ width: 240, flexShrink: 0, display: 'flex', flexDirection: 'column', minHeight: 0, background: fill(1) }}>
            {listEl}
          </div>
          {detailEl}
        </div>
      )}

      {/* 批量条（多选模式常驻底部）：移动到分组 / 回收站（两步 armed）/ 导出 CSV（只导选中）；无新动画（性能红线照旧） */}
      {multi && (
        <div style={{ flex: 'none', margin: `${SP.sm}px ${SP.md}px 0`, padding: `${SP.xs + 1}px ${SP.sm}px`, ...surface.inset(), display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span style={{ ...text.dim(), fontSize: FS.tiny, fontWeight: 700, fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>已选 {multiSel.size}</span>
          <button style={miniBtn} onClick={() => { setMultiSel(new Set(listPrompts.map((x) => x.id))); setArmedBatchTrash(false) }}>全选</button>
          <button style={miniBtn} onClick={() => { setMultiSel(new Set()); setArmedBatchTrash(false) }}>清空</button>
          <span style={{ flex: 1 }} />
          <span style={{ position: 'relative', display: 'inline-flex' }}>
            <button
              style={{ ...miniBtn, opacity: multiSel.size ? 1 : 0.45, cursor: multiSel.size ? 'pointer' : 'default' }}
              disabled={!multiSel.size} onClick={() => setBatchGroupOpen((v) => !v)}>
              移动到分组
            </button>
            <PopMenu
              open={batchGroupOpen} onClose={() => setBatchGroupOpen(false)} minWidth={188} up
              items={[
                { kind: 'item', icon: Ico.inbox, label: '未分组', onClick: () => batchMove(null) },
                ...(nodes.length ? [{ kind: 'sep' } as const] : []),
                ...nodes.map((n) => ({ kind: 'item' as const, icon: Ico.folderPlus, label: `${n.code} ${n.group.name}`, onClick: () => batchMove(n.group.id) })),
              ]}
            />
          </span>
          {armedBatchTrash ? (
            <Button variant="danger" sm onClick={batchTrash}>确认回收（{multiSel.size}）</Button>
          ) : (
            <button
              style={{ ...miniBtn, color: multiSel.size ? sem.danger : undefined, opacity: multiSel.size ? 1 : 0.45, cursor: multiSel.size ? 'pointer' : 'default' }}
              disabled={!multiSel.size} title="移入回收站（再点一次确认）"
              onClick={() => setArmedBatchTrash(true)}>
              回收站
            </button>
          )}
          <button
            style={{ ...miniBtn, opacity: multiSel.size ? 1 : 0.45, cursor: multiSel.size ? 'pointer' : 'default' }}
            disabled={!multiSel.size} title="导出选中为 prompts.chat CSV（再导入自动跳过重复）"
            onClick={batchExportCsv}>
            导出 CSV
          </button>
          <button style={miniBtn} onClick={exitMulti}>退出多选</button>
        </div>
      )}
    </motion.div>
  )
}

// ===== 分组树 =====

function isAncestorOf(nodes: { group: PromptGroup }[], ancId: string, selfId: string): boolean {
  const byId = new Map(nodes.map((n) => [n.group.id, n.group.parentId]))
  let cur = byId.get(selfId) || null
  while (cur) {
    if (cur === ancId) return true
    cur = byId.get(cur) || null
  }
  return false
}

// GroupTree 和 PromptRow 须定义在模块作用域；否则每次父级刷新都会替换 DOM，打断拖拽和 IME 合成。
function GroupTree(props: {
  nodes: { group: PromptGroup; depth: number; code: string }[]
  groups: PromptGroup[]
  selGroupId: string | null
  /** 宽档三栏树视图：按 depth 画层级引导线（窄档分组管理面板不画，保持 chips 面板轻量） */
  wide?: boolean
  onRename(id: string, name: string): void
  /** 分组身份色点（该组第一条带色标记提示词的颜色；无则 null） */
  dotColor(gid: string | null): string | null
  onSelect(id: string | null): void
  onAddChild(parent: string | null): void
  onDelete(id: string): void
  onToggle(id: string): void
  onDropOn(movedId: string | null, targetId: string | null): void
}): React.JSX.Element {
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [dragId, setDragId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const collapsed = new Set(props.groups.filter((g) => g.collapsed).map((g) => g.id))
  const hidden = new Set<string>()
  for (const n of props.nodes) {
    if (hidden.has(n.group.id)) continue
    if (collapsed.has(n.group.id)) {
      for (const m of props.nodes) if (m.group.id !== n.group.id && isAncestorOf(props.nodes, n.group.id, m.group.id)) hidden.add(m.group.id)
    }
  }
  const visibleNodes = props.nodes.filter((n) => !hidden.has(n.group.id))
  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <div style={{ ...text.overline(), padding: `${SP.sm}px ${SP.md}px`, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span>分组</span>
        <button title="新建根分组" onClick={() => props.onAddChild(null)} style={{ background: 'none', border: 'none', color: ink(3), cursor: 'pointer', display: 'flex' }}><Ico.folderPlus size={14} /></button>
      </div>
      <div className="ai-scroll" style={{ overflowY: 'auto', flex: 1, padding: `0 ${SP.xs}px ${SP.sm}px` }}>
        {visibleNodes.map((n) => {
          const hasChildren = props.nodes.some((m) => m.group.parentId === n.group.id)
          const collapsedFlag = collapsed.has(n.group.id)
          return (
            <GroupRow
              key={n.group.id}
              node={n}
              hasChildren={hasChildren}
              collapsedFlag={collapsedFlag}
              wide={props.wide}
              renaming={renamingId === n.group.id}
              active={props.selGroupId === n.group.id}
              dropTarget={dropTarget === n.group.id}
              dot={props.dotColor(n.group.id)}
              onRenameDone={(value) => {
                const name = value?.trim().slice(0, 80)
                if (name && name !== n.group.name) props.onRename(n.group.id, name)
                setRenamingId(null)
              }}
              onStartRename={() => setRenamingId(n.group.id)}
              onSelect={() => props.onSelect(n.group.id)}
              onToggle={() => props.onToggle(n.group.id)}
              onAddChild={() => props.onAddChild(n.group.id)}
              onDelete={() => props.onDelete(n.group.id)}
              onDragStart={() => { setDragId(n.group.id) }}
              onDragOverRow={() => setDropTarget(dragId && dragId !== n.group.id ? n.group.id : null)}
              onDrop={() => { if (dragId && dragId !== n.group.id && !isAncestorOf(props.nodes, dragId, n.group.id)) props.onDropOn(dragId, n.group.id); setDragId(null); setDropTarget(null) }}
            />
          )
        })}
        <div onClick={() => props.onSelect(null)} className="hv" style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: R.sm, fontSize: 12, marginTop: 2, cursor: 'pointer', background: props.selGroupId === null ? semBg(accent(), 0.16) : 'transparent', color: props.selGroupId === null ? accentText() : ink(3) }}>
          <Ico.prompts size={12} /> 全部提示词
        </div>
      </div>
    </div>
  )
}

// ===== 提示词行（两档共用：iOS inset-grouped 行；左缘 3px 色条=颜色身份，标题/两行摘要/meta 三层） =====

function PromptRow(props: { p: Prompt; active: boolean; onClick(): void; selectMode?: boolean; checked?: boolean; onToggleCheck?(): void }): React.JSX.Element {
  const nvars = extractVars(props.p.body).length
  const mark = promptMark(props.p.color)
  // 左缘色条：选中态同色相压暗（promptMarkDeep），与选中底色叠层绘制（一张渐变背景即可，无额外节点）
  const barColor = mark ? (props.active ? promptMarkDeep(mark) : mark) : null
  const sub = props.p.summary?.trim() || bodyExcerpt(props.p.body) || (props.p.tags.length ? props.p.tags.slice(0, 3).map((t) => `#${t}`).join(' ') : '空提示词')
  return (
    <motion.div variants={staggerItem} className="hv" data-prompt-row onClick={props.onClick}
      style={{
        position: 'relative', display: 'flex', flexDirection: 'column', gap: 3,
        padding: `${SP.sm + 1}px ${SP.md}px ${SP.sm + 1}px ${SP.md + 2}px`, cursor: 'pointer',
        background: [
          barColor ? `linear-gradient(90deg, ${barColor} 0, ${barColor} 3px, transparent 3px)` : null,
          props.active ? semBg(accent(), 0.16) : 'transparent',
        ].filter(Boolean).join(', ') || undefined,
      }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
        {props.selectMode && (
          <button
            onClick={(e) => { e.stopPropagation(); props.onToggleCheck?.() }}
            title={props.checked ? '取消选择' : '选中'}
            aria-label={props.checked ? '取消选择' : '选中'}
            style={{
              flex: 'none', width: 18, height: 18, padding: 0, cursor: 'pointer',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              borderRadius: R.pill, border: props.checked ? 'none' : `1px solid ${hairline(0.22)}`,
              background: props.checked ? accent() : 'transparent', color: props.checked ? gradient.onPrimary() : 'transparent',
            }}>
            {props.checked && <Check size={12} strokeWidth={3} />}
          </button>
        )}
        {props.p.pinned && <Ico.pin size={11} style={{ color: sem.warn, flex: 'none' }} />}
        <span style={{ ...text.body(), fontWeight: 650, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: props.active ? accentText() : ink(1) }}>{props.p.title || '未命名'}</span>
        <span style={{ ...text.faint(), fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>{relTime(props.p.updatedAt)}</span>
      </div>
      <span style={{
        ...text.dim(), lineHeight: 1.45, display: '-webkit-box', WebkitBoxOrient: 'vertical',
        WebkitLineClamp: 2, overflow: 'hidden', textOverflow: 'ellipsis', wordBreak: 'break-all',
      }}>{sub}</span>
      <div style={{ display: 'flex', alignItems: 'center', gap: 5, minHeight: 15, overflow: 'hidden' }}>
        {props.p.kind !== 'snippet' && (
          <span style={{ ...tagPill, flexShrink: 0 }}>{props.p.kind === 'method' ? '方法' : props.p.kind === 'analysis' ? '分析' : props.p.kind === 'command' ? '命令' : '自动化'}</span>
        )}
        {props.p.tags.slice(0, 2).map((t) => <span key={t} style={tagPill}>#{t}</span>)}
        <span style={{ flex: 1 }} />
        {props.p.useCount > 0 && <span style={{ ...text.faint(), fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>{props.p.useCount} 次</span>}
        {nvars > 0 && <Badge color="purple">{'{{}}'}{nvars}</Badge>}
        {props.p.rating && (props.p.rating.good > 0 || props.p.rating.bad > 0) && (
          <span style={{ fontSize: 10, fontWeight: 700, color: props.p.rating.good >= props.p.rating.bad ? sem.run : sem.danger, flexShrink: 0 }}>
            {props.p.rating.good >= props.p.rating.bad ? '✓' : '✗'} {Math.abs(props.p.rating.good - props.p.rating.bad)}
          </span>
        )}
      </div>
    </motion.div>
  )
}

// 名称草稿由原生输入框保管到提交；拼音预编辑和候选选择不能触发重命名。
function GroupNameInput(props: { name: string; onDone(value?: string): void }): React.JSX.Element {
  const composing = useRef(false)
  const finished = useRef(false)
  const finish = (value?: string): void => {
    if (finished.current) return // Enter/Esc 卸载输入框引发的 blur 不再二次提交
    finished.current = true
    props.onDone(value)
  }
  return (
    <input autoFocus aria-label="分组名称" defaultValue={props.name}
      onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}
      onCompositionStart={() => { composing.current = true }}
      onCompositionEnd={(e) => {
        composing.current = false
        if (document.activeElement !== e.currentTarget) finish(e.currentTarget.value)
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== 'Escape') return
        e.stopPropagation()
        if (composing.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
        e.preventDefault()
        finish(e.key === 'Enter' ? e.currentTarget.value : undefined)
      }}
      onBlur={(e) => { if (!composing.current) finish(e.currentTarget.value) }}
      style={{ flex: 1, minWidth: 0, fontSize: 12.5, background: fill(1), border: 'none', borderRadius: R.sm, padding: '2px 6px', color: ink(1), outline: 'none' }} />
  )
}

// ===== 分组树行 =====

function GroupRow(props: {
  node: { group: PromptGroup; depth: number; code: string }
  hasChildren: boolean
  collapsedFlag: boolean
  /** 宽档树视图开关：depth>0 时按祖先层画 1px hairline 竖向引导线（连接父子；窄档不画） */
  wide?: boolean
  renaming: boolean
  active: boolean
  dropTarget: boolean
  dot: string | null
  onRenameDone(value?: string): void
  onStartRename(): void
  onSelect(): void
  onToggle(): void
  onAddChild(): void
  onDelete(): void
  onDragStart(): void
  onDragOverRow(): void
  onDrop(): void
}): React.JSX.Element {
  const g = props.node.group
  return (
    <div
      draggable={!props.renaming}
      onDragStart={props.onDragStart}
      onDragOver={(e) => { e.preventDefault(); props.onDragOverRow() }}
      onDrop={(e) => { e.preventDefault(); props.onDrop() }}
      onClick={props.onSelect}
      onDoubleClick={props.onStartRename}
      className="hv"
      style={{
        position: 'relative', display: 'flex', alignItems: 'center', gap: 6, paddingLeft: 8 + props.node.depth * 14, paddingRight: 6,
        paddingTop: 3, paddingBottom: 3, borderRadius: R.sm, cursor: 'pointer', fontSize: 12.5, minHeight: 26,
        background: props.active ? semBg(accent(), 0.16) : props.dropTarget ? fill(1) : 'transparent',
        color: props.active ? accentText() : ink(2),
      }}
    >
      {/* 层级引导线（宽档树）：每个祖先层一条 1px hairline 竖线段，落在该层 chevron 列的中线上；
          行与行无纵向间隙，全高段自然连成连续导轨。绝对定位 span + pointerEvents:none，无动画。 */}
      {props.wide && props.node.depth > 0 && Array.from({ length: props.node.depth }, (_, i) => (
        <span key={i} aria-hidden style={{ position: 'absolute', left: 8 + i * 14 + 5.5, top: 0, bottom: 0, width: 1, background: hairline(0.16), pointerEvents: 'none' }} />
      ))}
      {props.hasChildren ? (
        <button onClick={(e) => { e.stopPropagation(); props.onToggle() }} style={{ background: 'none', border: 'none', cursor: 'pointer', color: ink(3), display: 'flex', padding: 0 }}>
          <motion.span animate={{ rotate: props.collapsedFlag ? -90 : 0 }} style={{ display: 'flex' }}><Ico.expand size={12} /></motion.span>
        </button>
      ) : <span style={{ width: 12 }} />}
      <span style={{ ...text.mono(10.5), color: ink(3), background: fill(2), borderRadius: R.pill, padding: '1px 6px', minWidth: 16, textAlign: 'center' }}>{props.node.code}</span>
      {props.dot && <span title="组内带色标记" style={{ width: 6, height: 6, borderRadius: R.pill, background: props.dot, flex: 'none' }} />}
      {props.renaming ? (
        <GroupNameInput name={g.name} onDone={props.onRenameDone} />
      ) : (
        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{g.name}</span>
      )}
      <span style={{ display: 'flex', gap: 2, opacity: 0.7 }}>
        <button title="新建子分组" onClick={(e) => { e.stopPropagation(); props.onAddChild() }} style={{ background: 'none', border: 'none', color: ink(3), cursor: 'pointer', display: 'flex', padding: 1 }}><Ico.folderPlus size={12} /></button>
        <button title="删除分组（内容进回收站）" onClick={(e) => { e.stopPropagation(); props.onDelete() }} style={{ background: 'none', border: 'none', color: ink(3), cursor: 'pointer', display: 'flex', padding: 1 }}><Ico.del size={12} /></button>
      </span>
    </div>
  )
}
