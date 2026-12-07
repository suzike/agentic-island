// 灵感便签：AI 把文章/网页/段落整理成排版优美的知识卡片（自动配色+标签），
// 支持手动新建/编辑（Markdown）、按标签/日期筛选、AI 语义搜索。瀑布流双栏布局。

import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { motion } from 'framer-motion'
import {
  BarChart3, Bookmark, Bold, Braces, Calendar, CalendarDays, CalendarRange, Check, ChevronLeft,
  ChevronRight, ClipboardType, Code, Combine, Copy, CornerDownRight, Dices, Download, Expand, Eye,
  FileCode, FileText, Heading2, HeartPulse, History, Image, Inbox, Languages, Layers, LayoutGrid,
  LayoutTemplate, Library, Lightbulb, Link, Link2, List, ListChecks, Lock, LockOpen, Merge,
  MessageSquare, MonitorPlay, Network, NotebookPen, Pause, Pencil, PictureInPicture2, Pin, Play,
  Plus, Quote, Save, Search, Settings2, Shuffle, Sparkles, Sprout, SquareCode, Star, StickyNote as StickyNoteIco,
  Tag, Tags, Target, Trash2, TrendingUp, Type, Undo2, Wand2, Wrench, X
} from 'lucide-react'
import type { LucideIcon } from '../ui/icons'
import { Button, Chip, EmptyState, IconButton, Input, Segmented } from '../ui/components'
import { fadeScaleIn, overlayPop } from '../ui/motion'
import { accentText, accent, fill, FS, hairline, hueAccent, ink, R, sem, semBg, solidInk, SP, surface, text, tintSurface } from '../ui/tokens'
import type { StickyNote } from '../types'
import { NOTE_COLORS, colorOf, noteTextLength } from '../logic/noteAi'
import { imageToCompactDataUrl, selectLocalFiles } from '../logic/files'
import { buildGraph } from '../logic/noteLinks'
import { escHtml } from '../logic/mdHtml'
import { parseDoc } from '../logic/docModel'
import { buildWechat, wxTheme } from '../logic/wechatHtml'
import { NOTE_POWER_ACTIONS, runNotePowerAction, type NotePowerGroup } from '../logic/notePower'
import { island } from '../bridge'
import { Markdown, Collapsible } from './Markdown'

/** 便签模板：一键起草结构化便签 */
const TEMPLATES = [
  { label: '会议纪要', emoji: '📝', color: 'sky', title: '会议纪要 · ', tags: ['会议'], md: '## 主题\n\n## 参会\n\n## 结论\n- \n\n## 行动项\n- [ ] \n' },
  { label: '技术决策', emoji: '⚖️', color: 'violet', title: '决策 · ', tags: ['决策', 'ADR'], md: '## 背景\n\n## 决策\n\n## 理由\n\n## 影响 / 取舍\n' },
  { label: 'Bug 记录', emoji: '🐛', color: 'amber', title: 'Bug · ', tags: ['bug'], md: '## 现象\n\n## 复现步骤\n1. \n\n## 根因\n\n## 修复\n' },
  { label: '日报', emoji: '☀️', color: 'emerald', title: '日报 · ', tags: ['日报'], md: '## 昨天\n- \n\n## 今天\n- \n\n## 阻塞\n- \n' }
]

interface NotesTabProps {
  notes: StickyNote[]
  onAdd: () => void
  onUpdate: (n: StickyNote) => void
  /** 按 id 打补丁式更新（patch 可为函数，基于当前最新便签计算，避免异步回写覆盖并发修改） */
  onPatch: (id: number, patch: Partial<StickyNote> | ((cur: StickyNote) => Partial<StickyNote>)) => void
  onDelete: (id: number) => void
  onTogglePin: (id: number) => void
  /** AI 生成：输入文本或 URL，返回反馈文案 */
  onAiCreate: (input: string) => Promise<string>
  /** AI 语义搜索：返回匹配 id 列表（null=AI 不可用，调用方回退关键词） */
  onAiSearch: (query: string) => Promise<number[] | null>
  /** 从模板新建（整条便签直接入库） */
  onAddNote: (n: StickyNote) => void
  /** 钉屏：把便签钉成桌面浮贴 */
  onPinDesktop: (n: StickyNote) => void
  /** 在全屏 Markdown 工作台里编辑 */
  onOpenStudio: (n: StickyNote) => void
  /** 收藏星标 */
  onStar: (id: number) => void
  /** 回收站：恢复 / 彻底删除 */
  onRestore: (id: number) => void
  onPurge: (id: number) => void
  /** 批量：改色 / 移入回收站 */
  onBatchColor: (ids: number[], color: string) => void
  onBatchTrash: (ids: number[]) => void
  /** 通用 AI（单便签增强 / 周回顾 / 问便签 / 合并） */
  onAI: (system: string, user: string) => Promise<{ ok: boolean; text?: string; error?: string }>
  /** 全屏浮层（阅读/闪卡/放映/海报）打开状态：用于保持窗口可点击，避免岛收起后浮层"看得见点不到" */
  onOverlayChange?: (open: boolean) => void
  /** 提取行动项 → 一键进待办 */
  onQuickTodo: (text: string) => void
}

/** fixed 浮层必须 portal 到 body：面板外层有 transform，fixed 会被捕获成相对面板定位（预览又小又裁头） */
const toBody = (node: React.ReactNode): React.ReactPortal => createPortal(node, document.body)

/** 单便签 AI 增强动作 */
const NOTE_AI: { key: string; Icon: LucideIcon; label: string; hint: string }[] = [
  { key: 'summary', Icon: FileText, label: '摘要', hint: '生成 2-3 句摘要插到顶部' },
  { key: 'tags', Icon: Tag, label: '自动标签', hint: 'AI 补全标签' },
  { key: 'polish', Icon: Sparkles, label: '润色', hint: '全文改写更通顺清晰' },
  { key: 'continue', Icon: CornerDownRight, label: '续写', hint: '顺着结尾续写一段' },
  { key: 'translate', Icon: Languages, label: '翻译', hint: '追加中英互译小节' },
  { key: 'todos', Icon: ListChecks, label: '提行动项', hint: '提取行动项直接进待办' },
  { key: 'title', Icon: Type, label: '起标题', hint: 'AI 重起标题+emoji' },
  { key: 'quotes', Icon: Quote, label: '提金句', hint: '提炼金句成引用块' },
  { key: 'similar', Icon: Link2, label: '找相似', hint: '从其它便签找相关并建双链' },
  { key: 'dig', Icon: Sprout, label: '深挖3问', hint: '生成三个追问引导你想下去' },
  { key: 'poster', Icon: Image, label: '金句海报', hint: '提金句渲染成分享卡片' }
]

/** 全库级 AI 工具箱（超越单便签的 AI 能力） */
const NOTE_TOOLS: { key: string; Icon: LucideIcon; label: string; hint: string }[] = [
  { key: 'prompt', Icon: Lightbulb, label: '灵感引导', hint: '基于你近期的便签主题，出一个思考引导问题' },
  { key: 'batchtag', Icon: Tags, label: '批量标签', hint: '给所有无标签便签自动打标签' },
  { key: 'collide', Icon: Combine, label: '灵感碰撞', hint: '随机抽两条便签，碰撞出新点子存为新便签' },
  { key: 'insight', Icon: TrendingUp, label: '创作洞察', hint: '分析全部便签：主题分布/思考倾向/盲区' },
  { key: 'weekplan', Icon: CalendarRange, label: '想法转周计划', hint: '从近期便签提取可执行项直接进待办' },
  { key: 'health', Icon: HeartPulse, label: '健康度体检', hint: '找出过短/重复/过时便签，给清理建议' },
  { key: 'linkall', Icon: Network, label: '批量建双链', hint: 'AI 扫描全库找隐含关联，自动补 [[双链]]' }
]

/** 逐行遍历并标记是否在代码围栏内：代码示例里的 `- [ ]` 不是任务，不能抽取/删除 */
const outsideFence = (md: string, visit: (line: string, index: number, inFence: boolean) => void): void => {
  let fence: string | null = null
  md.split('\n').forEach((line, index) => {
    const marker = line.match(/^\s*(`{3,}|~{3,})/)
    if (marker) {
      if (!fence) fence = marker[1][0]
      else if (marker[1][0] === fence) fence = null
      visit(line, index, true)
      return
    }
    visit(line, index, !!fence)
  })
}
/** 从 Markdown 提取任务行（卡上直接勾选用） */
const extractTasks = (md: string): { line: number; done: boolean; text: string }[] => {
  const out: { line: number; done: boolean; text: string }[] = []
  outsideFence(md, (line, index, inFence) => {
    if (inFence) return
    const m = line.match(/^\s*- \[( |x|X)\]\s*(.+)/)
    if (m) out.push({ line: index, done: m[1].toLowerCase() === 'x', text: m[2].slice(0, 40) })
  })
  return out
}
/** 卡片正文里去掉任务行（仅围栏外）：任务由下方可勾选清单单独承载 */
const withoutTaskLines = (md: string): string => {
  const keep: string[] = []
  outsideFence(md, (line, index, inFence) => {
    if (!inFence && /^\s*- \[[ xX]\]\s*/.test(line)) return
    keep.push(line)
  })
  return keep.join('\n')
}
/** 提取正文里第一张图（画廊形态用） */
const firstImage = (md: string): string | null => md.match(/!\[[^\]]*\]\(([^)]+)\)/)?.[1] || null
/** AI 输入正文：内嵌图片（base64 dataURL）换成占位，几十万字符的 dataURL 会撑爆请求与输出预算 */
const aiText = (md: string): string => md.replace(/!\[([^\]]*)\]\(data:[^)]*\)/gi, '![$1]（内嵌图片已省略）')
const dayKey = (ts: number): string => { const d = new Date(ts); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}` }

const fmtDate = (ts: number): string => {
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()}`
}
const dayLabel = (ts: number): string => {
  const d = new Date(ts)
  const today = new Date()
  const t0 = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  if (ts >= t0) return '今天'
  if (ts >= t0 - 86400000) return '昨天'
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`
}

/** 卡片配色：中性纸面 + 3px 色相边。保留便签颜色的识别性，但不再让整张卡变成彩色块。 */
const cardStyle = (h: number, pinned?: boolean): React.CSSProperties => ({
  ...surface.card(),
  position: 'relative',
  breakInside: 'avoid',
  marginBottom: SP.sm + 1,
  padding: `${SP.md - 1}px ${SP.md}px`,
  background: `linear-gradient(90deg, oklch(0.72 0.12 ${h} / ${pinned ? 0.9 : 0.62}) 0, oklch(0.72 0.12 ${h} / ${pinned ? 0.9 : 0.62}) 3px, ${fill(pinned ? 3 : 2)} 3px)`,
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  transition: 'background .18s ease, box-shadow .18s ease'
})

/** 标签小胶囊：中性底，颜色只留在卡片边缘与图标上。 */
const chip = (_h: number): React.CSSProperties => ({
  padding: '2.5px 8px',
  borderRadius: R.pill,
  background: fill(2),
  border: `0.5px solid ${hairline(0.05)}`,
  color: ink(3),
  fontSize: FS.tiny,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap'
})

/** 行内操作小图标（row-acts 悬停浮现）：用 button 而非 span，键盘可聚焦/可回车触发 */
const Act = ({ icon: Icon, title, onClick, color, busy }: { icon: LucideIcon; title: string; onClick: (e: React.MouseEvent) => void; color?: string; busy?: boolean }): React.JSX.Element => (
  <button
    type="button"
    className="hv"
    title={title}
    aria-label={title}
    disabled={busy}
    onClick={(e) => { e.stopPropagation(); onClick(e) }}
    style={{ cursor: busy ? 'default' : 'pointer', color: busy ? ink(4) : color || ink(2), display: 'inline-flex', alignItems: 'center', padding: 1, background: 'transparent', border: 'none', fontFamily: 'inherit', lineHeight: 0 }}
  >
    <Icon size={12.5} strokeWidth={1.9} />
  </button>
)

const inputBase: React.CSSProperties = {
  boxSizing: 'border-box',
  ...surface.inset(),
  color: ink(1),
  fontSize: FS.small,
  padding: '7px 10px',
  outline: 'none',
  fontFamily: 'inherit'
}

/** AI 区块面板：主题色浅底 + 发型线描边（工具箱/问便签/生成） */
const aiPanel: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: SP.sm - 1,
  padding: SP.md - 2,
  borderRadius: R.lg,
  background: semBg(accent(), 0.08),
  border: `0.5px solid ${hairline(0.1)}`
}

/** 便签阅读浮层的纸张：6 种底色，glass = 跟随便签色的玻璃拟态（默认） */
const READ_OVERLAY_PAPERS: Array<{ id: string; label: string; bg: string | null; light: boolean }> = [
  { id: 'glass', label: '玻璃', bg: null, light: false },
  { id: 'paper', label: '暖纸', bg: '#f7f2ea', light: true },
  { id: 'ivory', label: '象牙', bg: '#fbfaf6', light: true },
  { id: 'mist', label: '雾蓝', bg: '#edf3f6', light: true },
  { id: 'sage', label: '松笺', bg: '#eef2ea', light: true },
  { id: 'cream', label: '奶油', bg: '#fbf4e6', light: true }
]

/** 金句海报的视觉语言：6 套风格（不只跟随便签色），横版/竖版两种画幅 */
type PosterStyleId = 'dusk' | 'paper' | 'ink' | 'cream' | 'sea' | 'signal' | 'editorial' | 'letter'
const POSTER_STYLES: Array<{ id: PosterStyleId; label: string; hint: string }> = [
  { id: 'dusk', label: '暮色', hint: '便签色渐变 + 白色大字' },
  { id: 'paper', label: '宣纸', hint: '暖纸 + 衬线 + 朱砂印章' },
  { id: 'ink', label: '墨黑', hint: '黑底 + 金线细框' },
  { id: 'cream', label: '奶油', hint: '奶油纸 + 赭石竖线' },
  { id: 'sea', label: '海盐', hint: '雾青底 + 青绿圆光' },
  { id: 'signal', label: '信号', hint: '档案白 + 电蓝刻度' },
  { id: 'editorial', label: '杂志', hint: '编辑排版 + 大标题 + 松绿点睛' },
  { id: 'letter', label: '信笺', hint: '米色信纸 + 横线 + 棕墨' }
]

export function NotesTab(p: NotesTabProps): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [aiIds, setAiIds] = useState<number[] | null>(null) // AI 搜索结果（null=未启用）
  const [aiBusy, setAiBusy] = useState(false)
  const [tagFilter, setTagFilter] = useState('')
  const [genOpen, setGenOpen] = useState(false)
  const [genInput, setGenInput] = useState('')
  const [genBusy, setGenBusy] = useState(false)
  const [genMsg, setGenMsg] = useState('')
  const [editId, setEditId] = useState<number | null>(null)
  const [draft, setDraft] = useState<StickyNote | null>(null)
  // 标签输入用原始文本：逐键归一化会让空格无法输入（"会议 纪要" 会并成一个标签）
  const [tagText, setTagText] = useState('')
  const [escArmed, setEscArmed] = useState(false)
  // 彻底删除两段式确认：第一次点击进入待确认，2.5s 内再点才真的删（不可恢复）
  const [purgeArmId, setPurgeArmId] = useState<number | null>(null)
  useEffect(() => {
    if (purgeArmId == null) return
    const timer = setTimeout(() => setPurgeArmId(null), 2500)
    return () => clearTimeout(timer)
  }, [purgeArmId])
  // 回收站批量永久删除同样两段式确认
  const [batchPurgeArm, setBatchPurgeArm] = useState(false)
  useEffect(() => {
    if (!batchPurgeArm) return
    const timer = setTimeout(() => setBatchPurgeArm(false), 2500)
    return () => clearTimeout(timer)
  }, [batchPurgeArm])
  // 卸载（切分区）时把未保存草稿写回；取消/放弃时置 true 跳过
  const discardRef = useRef(false)
  const draftRef = useRef(draft); draftRef.current = draft
  const editIdRef = useRef(editId); editIdRef.current = editId
  const tagTextRef = useRef(tagText); tagTextRef.current = tagText
  const pRef = useRef(p); pRef.current = p
  useEffect(() => {
    return () => {
      const current = draftRef.current
      if (!current || discardRef.current || editIdRef.current !== current.id) return
      const tags = [...new Set(tagTextRef.current.split(/[\s,，、]+/).filter(Boolean))].slice(0, 4)
      pRef.current.onPatch(current.id, { title: current.title.trim() || '未命名便签', emoji: current.emoji, md: current.md, tags, color: current.color })
    }
  }, [])
  useEffect(() => {
    if (!escArmed) return
    const timer = setTimeout(() => setEscArmed(false), 2200)
    return () => clearTimeout(timer)
  }, [escArmed])
  const [preview, setPreview] = useState(false)
  const [tplOpen, setTplOpen] = useState(false)
  const [graphOpen, setGraphOpen] = useState(false)
  const [focusId, setFocusId] = useState<number | null>(null)
  const [clipMsg, setClipMsg] = useState('')
  // +10：视图 / 排序 / 收藏筛选 / 颜色筛选 / 批量选择 / 回收站
  const [layout, setLayout] = useState<'grid' | 'list' | 'timeline' | 'gallery'>('grid')
  const [sortBy, setSortBy] = useState<'created' | 'updated' | 'title'>('created')
  const [starOnly, setStarOnly] = useState(false)
  const [colorFilter, setColorFilter] = useState('')
  const [selectMode, setSelectMode] = useState(false)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [showTrash, setShowTrash] = useState(false)
  // 分页渲染：几百条便签一次性挂载时每次筛选/输入都重渲染整页，先显示 120 条，按需展开
  const [visibleCount, setVisibleCount] = useState(120)
  const keepExpandedRef = useRef(false)
  // AI 增强：单便签 AI 菜单 / 忙碌标记；周回顾 / 问便签 / 合并
  const [aiMenuId, setAiMenuId] = useState<number | null>(null)
  const [noteAiBusy, setNoteAiBusy] = useState('')
  const [weekBusy, setWeekBusy] = useState(false)
  const [askOpen, setAskOpen] = useState(false)
  const [askQ, setAskQ] = useState('')
  const [askA, setAskA] = useState('')
  const [askBusy, setAskBusy] = useState(false)
  const [mergeBusy, setMergeBusy] = useState(false)
  // 功能补全：阅读浮层 / 近7天 / 无标签筛选
  const [readNote, setReadNote] = useState<StickyNote | null>(null)
  // 阅读模式：选中文字 → 浮动 AI 工具条（批注/总结/金句）；结果面板可插回便签
  const [readSel, setReadSel] = useState<{ text: string; x: number; y: number } | null>(null)
  const [readAiBusy, setReadAiBusy] = useState('')
  const [readAiOut, setReadAiOut] = useState<{ title: string; md: string; noteId: number } | null>(null)
  const readBodyRef = useRef<HTMLDivElement | null>(null)
  const [readPaper, setReadPaper] = useState<string>(() => { try { return localStorage.getItem('island.noteReadPaper') || 'glass' } catch { return 'glass' } })
  useEffect(() => { try { localStorage.setItem('island.noteReadPaper', readPaper) } catch { /* 忽略 */ } }, [readPaper])
  const notePaper = READ_OVERLAY_PAPERS.find((x) => x.id === readPaper) || READ_OVERLAY_PAPERS[0]
  /** 浅色纸必须把整棵浮层的墨色令牌切到深色（含选区工具条与 AI 结果面板），否则白底白字 */
  const notePaperVars = (notePaper.light
    ? {
        '--ink-l': '0.22', '--ink-2-a': '0.68', '--ink-3-a': '0.5', '--ink-4-a': '0.34',
        '--fill-l': '0.12', '--line-l': '0.12', '--accent-text-max-l': '0.55'
      }
    : {}) as React.CSSProperties
  /** 打开/关闭阅读浮层：必须清空选区与 AI 结果，否则 A 便签的批注会串到 B */
  const openRead = (n: StickyNote): void => { setReadSel(null); setReadAiOut(null); setReadAiBusy(''); setReadNote(n) }
  const closeRead = (): void => { setReadNote(null); setReadSel(null); setReadAiOut(null); setReadAiBusy('') }
  const [recentOnly, setRecentOnly] = useState(false)
  const [noTagOnly, setNoTagOnly] = useState(false)
  // 多形态：灵感追加 / 速记收集箱 / 闪卡复习 / 放映 / 统计 / 稍后读 / AI 工具箱 / 金句海报
  const [appendId, setAppendId] = useState<number | null>(null)
  const [appendText, setAppendText] = useState('')
  const [appendBusy, setAppendBusy] = useState(false)
  const [inbox, setInbox] = useState('')
  const [flashOpen, setFlashOpen] = useState(false)
  const [flashIdx, setFlashIdx] = useState(0)
  const [flashBack, setFlashBack] = useState(false)
  const [showOpen, setShowOpen] = useState(false)
  const [showIdx, setShowIdx] = useState(0)
  const [showAuto, setShowAuto] = useState(true)
  // 手动翻页后重置自动播放计时（否则刚点完下一张，1 秒后又被自动翻走）
  const [showTick, setShowTick] = useState(0)
  const [statsOpen, setStatsOpen] = useState(false)
  const [laterOnly, setLaterOnly] = useState(false)
  const [toolsOpen, setToolsOpen] = useState(false)
  const [powerOpen, setPowerOpen] = useState(false)
  const [powerGroup, setPowerGroup] = useState<NotePowerGroup>('整理')
  const [powerOut, setPowerOut] = useState<{ title: string; content: string } | null>(null)
  const [powerBusy, setPowerBusy] = useState('')
  const [toolBusy, setToolBusy] = useState('')
  const [toolOut, setToolOut] = useState('')
  const [topicQ, setTopicQ] = useState('')
  const [poster, setPoster] = useState<{ title: string; emoji: string; items: string[] } | null>(null)
  const [posterIdx, setPosterIdx] = useState(0)
  const [posterDraft, setPosterDraft] = useState('')
  const [posterStyle, setPosterStyle] = useState<PosterStyleId>('dusk')
  const [posterTall, setPosterTall] = useState(false)
  /** 海报用内置子集字体：canvas 不会等 @font-face，必须显式 load 后重绘一次 */
  const [posterFonts, setPosterFonts] = useState(false)
  const [posterFontWarn, setPosterFontWarn] = useState(false)
  useEffect(() => {
    let alive = true
    void Promise.all([
      document.fonts.load('600 54px "NotoSerifSC"'),
      document.fonts.load('700 54px "NotoSansSC"'),
      document.fonts.load('400 25px "NotoSerifSC"')
    ]).then(() => {
      if (!alive) return
      const ok = document.fonts.check('600 54px "NotoSerifSC"') || document.fonts.check('700 54px "NotoSansSC"')
      setPosterFonts(true)
      setPosterFontWarn(!ok)
    }).catch(() => { if (alive) { setPosterFonts(true); setPosterFontWarn(true) } })
    return () => { alive = false }
  }, [])
  const taRef = useRef<HTMLTextAreaElement>(null)

  // 放映：自动翻页
  useEffect(() => {
    if (!showOpen || !showAuto) return
    const t = setInterval(() => setShowIdx((i) => i + 1), 8000)
    return () => clearInterval(t)
  }, [showOpen, showAuto, showTick])

  // ===== 灵感追加：直接追加 / AI 增强追加 =====
  const stamp = (): string => { const d = new Date(); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
  const appendRaw = (n: StickyNote): void => {
    if (n.locked) { flash('便签已锁定，先解锁再追加'); return }
    const t = appendText.trim(); if (!t) return
    p.onPatch(n.id, (cur) => ({ md: `${cur.md.trimEnd()}\n\n---\n💡 **${stamp()} 追加**：${t}` }))
    setAppendText(''); setAppendId(null); flash('✓ 已追加')
  }
  const appendAi = async (n: StickyNote): Promise<void> => {
    if (n.locked) { flash('便签已锁定，先解锁再使用 AI 改写'); return }
    const t = appendText.trim(); if (!t || appendBusy) return
    setAppendBusy(true)
    try {
      const r = await p.onAI(
        '用户在给一条已有便签追加新灵感碎片。把碎片扩写成 2-4 句成型的想法（承接便签主题、补充具体化），只输出扩写结果。',
        `便签《${n.title}》：\n${aiText(n.md).slice(0, 1500)}\n\n新碎片：${t}`
      )
      if (r.ok && r.text) {
        const text = r.text.trim()
        p.onPatch(n.id, (cur) => ({ md: `${cur.md.trimEnd()}\n\n---\n💡 **${stamp()} 追加**（✨增强）：\n\n${text}` }))
        setAppendText(''); setAppendId(null); flash('✓ AI 已增强并追加')
      } else flash(r.error || '增强失败')
    } catch (err) {
      flash(`增强失败：${err instanceof Error ? err.message : String(err)}`)
    } finally { setAppendBusy(false) }
  }
  // 速记收集箱：回车即存碎片便签
  const quickCapture = (): void => {
    const t = inbox.trim(); if (!t) return
    const now = Date.now()
    const n: StickyNote = { id: now, emoji: '💡', title: Array.from(t).slice(0, 14).join(''), md: t, color: 'amber', tags: ['碎片'], createdAt: now, updatedAt: now }
    p.onAddNote(n)
    setInbox(''); flash('✓ 已入收集箱')
    revealNote(n)
  }
  // 今日日记：已有则打开编辑，没有则从模板创建
  const openDiary = (): void => {
    const d = new Date()
    const title = `日记 ${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const exist = p.notes.find((n) => !n.trashed && n.title === title)
    if (exist) { revealNote(exist); startEdit(exist); return }
    const now = Date.now()
    const n: StickyNote = { id: now, emoji: '📔', title, md: '## 今天\n\n## 想法\n\n## 感恩\n- \n', color: 'emerald', tags: ['日记'], createdAt: now, updatedAt: now }
    flushDraft()
    discardRef.current = false
    setEscArmed(false)
    p.onAddNote(n); setEditId(n.id); setDraft({ ...n }); setTagText(n.tags.join(' ')); setPreview(false)
    revealNote(n)
  }
  // 卡上任务直接勾选：改写 md 里第 line 行的 [ ]/[x]（支持大写 X，基于最新正文避免覆盖并发修改）
  const toggleTask = (n: StickyNote, line: number): void => {
    if (n.locked) { flash('便签已锁定，先解锁再勾选任务'); return }
    const targetLine = n.md.split('\n')[line] || ''
    p.onPatch(n.id, (cur) => {
      const lines = cur.md.split('\n')
      // AI 可能在渲染后插入了摘要/译文导致行号偏移：优先按原行内容定位，避免勾错任务
      const idx = lines[line] === targetLine ? line : targetLine ? lines.indexOf(targetLine) : -1
      if (idx < 0 || idx >= lines.length) return {}
      lines[idx] = /- \[ \]/.test(lines[idx])
        ? lines[idx].replace('- [ ]', '- [x]')
        : lines[idx].replace(/- \[[xX]\]/, '- [ ]')
      return { md: lines.join('\n') }
    })
  }
  // 合集成文：当前标签下全部便签装订成一篇文档进工作台
  const bindCollection = (): void => {
    const list = p.notes.filter((n) => !n.trashed && n.tags.includes(tagFilter))
    if (!list.length) return
    const md = list.map((n) => `# ${n.emoji} ${n.title}\n\n${n.md}`).join('\n\n---\n\n')
    const now = Date.now()
    // id=null：这是新文档，工作台保存时走新增分支（曾用 Date.now() 伪造 id，结果永远落不进便签库）
    p.onOpenStudio({ id: null as unknown as number, emoji: '📚', title: `合集 · ${tagFilter}`, md, color: 'violet', tags: [tagFilter], createdAt: now, updatedAt: now })
  }
  /** 本地金句候选：按长度/标点/信号词打分，取前 N 句（无模型也能出 10 张） */
  const localQuotes = (md: string, max = 10): string[] => {
    const body = aiText(md)
    const sents = body.split(/(?<=[。！？!?；;])/).map((x) => x.trim()).filter((x) => {
      const len = [...x].length
      return len >= 8 && len <= 46
    })
    const score = (x: string): number => {
      let v = 0
      if (/[0-9]/.test(x)) v += 2
      if (/[，、：]/.test(x)) v += 1
      if (/(真正|本质|关键|必须|永远|其实|不要|才是|唯一|代价|自由|选择|野心|瓶颈)/.test(x)) v += 3
      if ([...x].length > 32) v -= 1
      return v
    }
    const uniq = Array.from(new Set(sents))
    uniq.sort((a, b) => score(b) - score(a))
    const out = uniq.slice(0, max)
    if (!out.length) {
      const whole = [...body.trim()].slice(0, 46).join('')
      if (whole) out.push(whole)
    }
    return out
  }

  /** 自由海报：把一段文字按段落/句子拆成多张（每张 ≤160 字；列表行 5 行一组） */
  const splitPosterText = (text: string): string[] => {
    const normalized = text.split(String.fromCharCode(13)).join('')
    const blocks = normalized.split(new RegExp(String.fromCharCode(10) + '{2,}')).map((b) => b.trim()).filter(Boolean)
    const out: string[] = []
    for (const block of blocks) {
      const lines = block.split(String.fromCharCode(10)).map((l) => l.trim()).filter(Boolean)
      const isList = lines.length >= 2 && lines.every((l) => /^[-•*]\s+|^\d+[.)、]\s+/.test(l))
      if (isList) {
        for (let i = 0; i < lines.length; i += 5) out.push(lines.slice(i, i + 5).join(String.fromCharCode(10)))
        continue
      }
      const sents = block.split(/(?<=[。！？!?；;])/).map((x) => x.trim()).filter(Boolean)
      let cur = ''
      for (const sen of sents.length ? sents : [block]) {
        if (cur && [...(cur + sen)].length > 150) { out.push(cur.trim()); cur = '' }
        if ([...sen].length > 150) {
          let rest = sen
          while ([...rest].length > 150) { out.push([...rest].slice(0, 150).join('')); rest = [...rest].slice(150).join('') }
          cur = rest
        } else cur += sen
      }
      if (cur.trim()) out.push(cur.trim())
    }
    return out.slice(0, 20)
  }

  // 金句海报：AI 提 10 句 → 每句一张，可挑
  const makePoster = async (n: StickyNote): Promise<void> => {
    const local = localQuotes(n.md, 10)
    try {
      const r = await p.onAI('从下面的内容里提炼最多 10 句最有力量的金句，每句一行，只输出金句，不带序号、不带引号，每句不超过 40 字。', aiText(n.md).slice(0, 12000))
      const rawLines = r.ok && r.text
        ? r.text.split(String.fromCharCode(10)).map((l) => l.replace(/^[\s>\-•*\d.、)]+/, '').replace(/^["“]|["”]$/g, '').trim()).filter((l) => [...l].length >= 6 && [...l].length <= 60)
        : []
      const uniq = Array.from(new Set(rawLines)).slice(0, 10)
      const items = uniq.length >= 2 ? uniq : local
      if (!items.length) { flash('这条便签还没有可以作海报的正文'); return }
      if (uniq.length < 2) flash(`已本地提炼 ${items.length} 句金句（模型未返回足够内容）`)
      setPoster({ title: n.title, emoji: n.emoji, items })
      setPosterIdx(0)
      setPosterDraft(items.join(String.fromCharCode(10)))
    } catch {
      if (local.length) {
        setPoster({ title: n.title, emoji: n.emoji, items: local })
        setPosterIdx(0)
        setPosterDraft(local.join(String.fromCharCode(10)))
        flash(`AI 不可用：已本地提炼 ${local.length} 句金句`)
      } else flash('提取金句失败')
    }
  }

  /** 独立海报：粘贴/手写文字 → 自动分页 */
  const openPosterStudio = (): void => {
    setPoster({ title: '自由海报', emoji: '✍️', items: [] })
    setPosterIdx(0)
    setPosterDraft('')
  }

  const applyPosterDraft = (): void => {
    if (!poster) return
    const items = splitPosterText(posterDraft)
    if (!items.length) { flash('先粘贴或写一点文字'); return }
    setPoster({ ...poster, items })
    setPosterIdx(0)
    flash(`✓ 已分页 ${items.length} 张`)
  }

  /** 保存全部海报：逐张渲染并落到图片目录（不走原生保存框，避免每张弹一次） */
  const saveAllPosters = async (): Promise<void> => {
    if (!poster?.items.length) { flash('还没有生成海报'); return }
    const stamp = Date.now().toString(36)
    let ok = 0
    for (let i = 0; i < poster.items.length; i++) {
      try {
        const url = renderPoster(poster.items[i], poster.title, poster.emoji, i + 1, poster.items.length)
        const r = await island.saveImageQuick(url, `金句_${(poster.title || '自由海报').slice(0, 10)}_${stamp}_${String(i + 1).padStart(2, '0')}`, 'png')
        if (r.ok) ok++
      } catch { /* 单张失败不中断 */ }
    }
    flash(ok ? `✓ 已保存 ${ok}/${poster.items.length} 张海报` : '保存失败')
  }

  /** 金句海报渲染：6 套视觉语言 × 横/竖两画幅（不是只跟随便签色） */
  /** 金句海报渲染：6 套视觉语言 × 横/竖画幅；支持单句、段落与列表三种布局 */
  const renderPoster = (text: string, title: string, emoji: string, pageNo = 1, total = 1): string => {
    if (!text.trim()) return ''
    const W = 1080
    const H = posterTall ? 1440 : 720
    const c = document.createElement('canvas'); c.width = W; c.height = H
    const ctx = c.getContext('2d')!
    const h = 210
    const okl = (l: number, ch: number): string => `oklch(${l} ${ch} ${h})`
    const sid = posterStyle
    const serif = sid === 'paper' || sid === 'cream' || sid === 'ink' || sid === 'editorial' || sid === 'letter'
    const font = (weight: number, size: number): string => `${weight} ${size}px ${serif ? '"NotoSerifSC","SimSun",serif' : '"NotoSansSC","Microsoft YaHei",sans-serif'}`
    let ink = '#f4f1e8'
    let sub = 'rgba(244,241,232,.55)'
    let accent = okl(0.8, 0.13)
    let align: CanvasTextAlign = 'left'
    const pad = posterTall ? 108 : 96

    if (sid === 'dusk') {
      const g = ctx.createLinearGradient(0, 0, W, H)
      g.addColorStop(0, okl(0.32, 0.09)); g.addColorStop(1, okl(0.16, 0.05))
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H)
      const orb = ctx.createRadialGradient(W * 0.85, H * 0.15, 0, W * 0.85, H * 0.15, 420)
      orb.addColorStop(0, 'rgba(255,255,255,.14)'); orb.addColorStop(1, 'rgba(255,255,255,0)')
      ctx.fillStyle = orb; ctx.fillRect(0, 0, W, H)
    } else if (sid === 'ink') {
      ctx.fillStyle = '#101010'; ctx.fillRect(0, 0, W, H)
      ctx.strokeStyle = 'rgba(240,180,41,.5)'; ctx.lineWidth = 2
      ctx.strokeRect(26, 26, W - 52, H - 52)
      accent = '#f0b429'
    } else if (sid === 'paper') {
      ctx.fillStyle = '#f7f2ea'; ctx.fillRect(0, 0, W, H)
      ink = '#2f2a24'; sub = '#7a6f60'; accent = '#b5322a'; align = 'center'
      ctx.fillStyle = 'rgba(47,42,36,.18)'
      ctx.fillRect(pad - 26, 62, W - (pad - 26) * 2, 1)
      ctx.fillRect(pad - 26, H - 62, W - (pad - 26) * 2, 1)
      let seed = 20261206
      const rnd = (): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
      for (let i = 0; i < 900; i++) {
        ctx.fillStyle = `rgba(120,100,70,${0.02 + rnd() * 0.03})`
        ctx.fillRect(rnd() * W, rnd() * H, 2, 2)
      }
      ctx.fillStyle = '#b5322a'; ctx.fillRect(W - pad - 60, H - pad - 72, 64, 64)
      ctx.fillStyle = '#fff'; ctx.font = font(700, 34); ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
      ctx.fillText('摘', W - pad - 28, H - pad - 40)
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'
    } else if (sid === 'cream') {
      ctx.fillStyle = '#fbf4e6'; ctx.fillRect(0, 0, W, H)
      ink = '#2e2718'; sub = '#7d6f52'; accent = '#b07a2a'
      ctx.fillStyle = '#b07a2a'; ctx.fillRect(pad - 34, 90, 6, H - 180)
    } else if (sid === 'sea') {
      ctx.fillStyle = '#eef4f5'; ctx.fillRect(0, 0, W, H)
      ink = '#1f2a2a'; sub = '#5f7373'; accent = '#2e7d7a'
      const glow = ctx.createRadialGradient(W * 0.82, H * 0.2, 20, W * 0.82, H * 0.2, posterTall ? 460 : 360)
      glow.addColorStop(0, 'rgba(46,125,122,.18)'); glow.addColorStop(1, 'rgba(46,125,122,0)')
      ctx.fillStyle = glow; ctx.fillRect(0, 0, W, H)
    } else if (sid === 'signal') {
      ctx.fillStyle = '#f5f6f2'; ctx.fillRect(0, 0, W, H)
      ink = '#1e2731'; sub = '#6b7784'; accent = '#2f5ea7'
      ctx.fillStyle = accent
      for (let i = 0; i < 3; i++) ctx.fillRect(W - pad - i * 14, 64 + (i % 2) * 6, 2, 22)
      ctx.fillStyle = 'rgba(30,39,49,.12)'
      for (let i = 0; i < 7; i++) ctx.fillRect(pad, H - 96 - i * 9, 26, 1)
    } else if (sid === 'editorial') {
      ctx.fillStyle = '#faf9f6'; ctx.fillRect(0, 0, W, H)
      ink = '#1a1a1a'; sub = '#737373'; accent = '#0e7d5e'
      ctx.fillStyle = 'rgba(26,26,26,.16)'
      ctx.fillRect(pad, pad + 34, W - pad * 2, 1)
      ctx.fillRect(pad, H - pad - 34, W - pad * 2, 1)
      ctx.fillStyle = 'rgba(14,125,94,.5)'
      ctx.fillRect(pad, H - pad - 70, 46, 3)
    } else {
      ctx.fillStyle = '#f4efe4'; ctx.fillRect(0, 0, W, H)
      ink = '#2b2620'; sub = '#7a6a52'; accent = '#8a5a2b'
      ctx.fillStyle = 'rgba(43,38,32,.07)'
      for (let y = pad + 90; y < H - pad - 40; y += 44) ctx.fillRect(pad, y, W - pad * 2, 1)
      ctx.fillStyle = 'rgba(43,38,32,.2)'
      ctx.fillRect(W - pad - 90, pad, 1, 54)
    }

    // 视觉层：巨型首字水印 + 竖排刊名（杂志脊标）
    const ghostChar = [...text.trim()][0] || '摘'
    ctx.save()
    ctx.globalAlpha = sid === 'ink' ? 0.1 : 0.055
    ctx.fillStyle = accent
    ctx.font = font(900, 380)
    ctx.textAlign = 'right'
    ctx.fillText(ghostChar, W - pad + 20, H - 30)
    ctx.restore()
    ctx.save()
    ctx.translate(30, H / 2)
    ctx.rotate(Math.PI / 2)
    ctx.fillStyle = sub
    ctx.globalAlpha = 0.65
    ctx.font = font(500, 16)
    const spineCtx = ctx as unknown as { letterSpacing: string }
    try { spineCtx.letterSpacing = '4px' } catch { /* 老内核忽略 */ }
    ctx.textAlign = 'center'
    ctx.fillText('AGENTIC ISLAND · NOTES', 0, 0)
    ctx.restore()

    const rawLines = text.split(String.fromCharCode(10)).map((l) => l.trim()).filter(Boolean)
    const isList = rawLines.length >= 2 && rawLines.every((l) => /^[-•*] |^[0-9]+[.)、] /.test(l))
    const items = rawLines.map((l) => l.replace(/^[-•*] /, '').replace(/^[0-9]+[.)、] /, '').trim()).filter(Boolean)
    const maxW = W - pad * 2
    const wrap = (value: string, f: string, width: number): string[] => {
      ctx.font = f
      const out: string[] = []
      let cur = ''
      for (const ch of [...value]) {
        const next = cur + ch
        if (ctx.measureText(next).width > width && cur) { out.push(cur); cur = ch } else cur = next
      }
      if (cur) out.push(cur)
      return out
    }
    const spaced = (value: string, size: number, color: string, x: number, y: number): void => {
      ctx.save()
      ctx.fillStyle = color
      ctx.font = font(700, size)
      const anyCtx = ctx as unknown as { letterSpacing: string }
      try { anyCtx.letterSpacing = '5px' } catch { /* 老内核忽略 */ }
      ctx.textAlign = 'left'
      ctx.fillText(value, x, y)
      try { anyCtx.letterSpacing = '0px' } catch { /* 老内核忽略 */ }
      ctx.restore()
    }
    const topY = (): number => {
      ctx.fillStyle = accent
      ctx.fillRect(pad - 18, pad + 4, 9, 9)
      spaced('摘录 · NOTES', 20, accent, pad, pad + 14)
      ctx.fillStyle = sid === 'dusk' || sid === 'ink' ? 'rgba(255,255,255,.22)' : 'rgba(0,0,0,.14)'
      ctx.fillRect(pad, pad + 30, maxW, 1)
      return pad + 74
    }
    const pageTag = (): void => {
      ctx.save()
      ctx.textAlign = 'right'
      ctx.fillStyle = sub
      ctx.font = font(500, 20)
      ctx.fillText(String(pageNo).padStart(2, '0') + ' / ' + String(total).padStart(2, '0'), W - pad, H - pad + 2)
      ctx.restore()
    }

    if (isList && items.length) {
      const top = topY()
      const fsz = items.length <= 3 ? 48 : items.length <= 5 ? 42 : 36
      ctx.textAlign = 'left'
      let y = top + 26
      for (let i = 0; i < items.length; i++) {
        ctx.fillStyle = accent
        ctx.font = font(800, fsz * 0.7)
        ctx.fillText(String(i + 1).padStart(2, '0'), pad, y)
        ctx.fillStyle = ink
        const lines = wrap(items[i], font(serif ? 600 : 700, fsz), maxW - 74)
        ctx.font = font(serif ? 600 : 700, fsz)
        for (const line of lines) { ctx.fillText(line, pad + 74, y); y += fsz * 1.58 }
        y += fsz * 0.5
      }
    } else {
      const para = rawLines.join(' ')
      const len = [...para].length
      const sentenceMatch = para.match(/^[^。！？!?]+[。！？!?]?/)
      const head = (sentenceMatch ? sentenceMatch[0] : para).trim()
      if (len <= 54) {
        const top = topY()
        const qSize = len <= 24 ? (posterTall ? 92 : 84) : (posterTall ? 74 : 66)
        const qFont = font(serif ? 600 : 700, qSize)
        const lines = wrap(para, qFont, maxW)
        ctx.font = qFont
        ctx.textAlign = align
        const x = align === 'center' ? W / 2 : pad
        let y = Math.max(top + 50, (H - lines.length * qSize * 1.42) / 2 + qSize * 0.35)
        ctx.fillStyle = ink
        for (const line of lines) { ctx.fillText(line, x, y); y += qSize * 1.42 }
        ctx.fillStyle = accent
        ctx.font = font(700, posterTall ? 120 : 96)
        ctx.globalAlpha = 0.9
        ctx.fillText('“', align === 'center' ? W / 2 : pad - 6, top + 46)
        ctx.globalAlpha = 1
      } else {
        const top = topY()
        const headLen = [...head].length
        const hSize = headLen <= 16 ? (posterTall ? 68 : 60) : headLen <= 28 ? (posterTall ? 58 : 52) : (posterTall ? 48 : 44)
        const hLines = wrap(head, font(700, hSize), maxW)
        let y = top + 26
        ctx.textAlign = 'left'
        ctx.fillStyle = ink
        ctx.font = font(700, hSize)
        for (const line of hLines.slice(0, 3)) { ctx.fillText(line, pad, y); y += hSize * 1.36 }
        y += 22
        ctx.fillStyle = accent
        ctx.fillRect(pad, y, 64, 5)
        y += 34
        const rest = para.slice(head.length).trim()
        if (rest) {
          const bSize = posterTall ? 33 : 29
          const bFont = font(400, bSize)
          ctx.fillStyle = sub
          ctx.font = bFont
          const bLines = wrap(rest, bFont, maxW)
          for (const line of bLines.slice(0, posterTall ? 12 : 7)) { ctx.fillText(line, pad, y); y += bSize * 1.72 }
        }
      }
    }
    pageTag()

    // 出处与品牌
    ctx.textAlign = align
    const ax = align === 'center' ? W / 2 : pad
    ctx.fillStyle = sub
    ctx.font = font(400, 25)
    const attrRaw = `—— ${emoji} ${title}`
    const attrMax = sid === 'paper' ? 22 : 30
    const attrChars = [...attrRaw]
    ctx.fillText(attrChars.length > attrMax ? attrChars.slice(0, attrMax).join('') + '…' : attrRaw, ax, H - (posterTall ? 190 : 108))
    ctx.fillStyle = accent
    ctx.font = font(600, 21)
    ctx.fillText('AGENTIC ISLAND · 金句海报', ax, H - (posterTall ? 140 : 62))
    if (posterTall) {
      ctx.fillStyle = sub
      ctx.font = font(400, 19)
      ctx.fillText('自由排版 · 复制文字即可生成', ax, H - 100)
    }
    return c.toDataURL('image/png')
  }


  /** 海报 dataURL 只在海报/风格/画幅/字体就绪变化时重算：渲染体里直接 toDataURL 会让每次重渲染都跑 PNG 编码 */
  const posterText = poster?.items[posterIdx] || ''
  const posterUrl = useMemo(() => (poster && posterText ? renderPoster(posterText, poster.title, poster.emoji, posterIdx + 1, poster.items.length) : ''), [poster, posterIdx, posterStyle, posterTall, posterFonts])

  // ===== AI 工具箱（全库级）=====
  const runTool = async (key: string): Promise<void> => {
    if (toolBusy) return
    const live = p.notes.filter((n) => !n.trashed)
    setToolBusy(key); setToolOut('')
    try {
      if (key === 'prompt') {
        const topics = live.slice(0, 20).map((n) => n.title).join('、')
        const r = await p.onAI('你是灵感教练。基于用户最近记录的主题，出一个能激发深入思考的引导问题（一句话），再给一句为什么值得想。格式：**问题**\n为什么值得想。', `近期主题：${topics || '（还没有便签）'}`)
        if (r.ok && r.text) setToolOut(r.text.trim())
      } else if (key === 'batchtag') {
        const untagged = live.filter((n) => n.tags.length === 0 && !n.locked).slice(0, 10)
        if (!untagged.length) { flash('没有无标签的便签'); return }
        const body = untagged.map((n) => `${n.id}｜${n.title}｜${aiText(n.md).slice(0, 150)}`).join('\n')
        const r = await p.onAI('为每条便签生成 1-3 个中文标签（≤4字）。只输出 JSON 数组：[{"id":数字,"tags":["a","b"]}]', body)
        if (r.ok && r.text) {
          try {
            const arr = JSON.parse(r.text.replace(/^```(json)?\s*|\s*```$/g, '')) as { id: number; tags: unknown }[]
            let cnt = 0
            arr.forEach((x) => {
              if (!untagged.some((u) => u.id === x.id) || !Array.isArray(x.tags)) return
              // 只接受字符串标签：对象/数字曾直接写进 notes.tags，渲染时 React 白屏
              const clean = (x.tags as unknown[]).filter((t): t is string => typeof t === 'string').map((t) => t.trim()).filter(Boolean).slice(0, 3)
              if (!clean.length) return
              p.onPatch(x.id, (cur) => ({ tags: [...new Set([...cur.tags, ...clean])].slice(0, 4) }))
              cnt++
            })
            flash(`✓ 已为 ${cnt} 条便签打标签`)
          } catch { flash('AI 返回格式无法解析，未写入任何便签'); setToolOut(r.text.trim()) }
        }
      } else if (key === 'collide') {
        if (live.length < 2) { flash('便签太少，攒一攒再碰'); return }
        const a = live[Math.floor(Math.random() * live.length)]
        let b = live[Math.floor(Math.random() * live.length)]
        if (b.id === a.id) b = live[(live.indexOf(a) + 1) % live.length]
        const r = await p.onAI('把两条不相干的便签碰撞出一个新点子：先一句说出它们的隐秘联系，再给出 1 个可执行的新想法（2-4 句）。Markdown。', `A《${a.title}》：${a.md.slice(0, 500)}\n\nB《${b.title}》：${b.md.slice(0, 500)}`)
        if (r.ok && r.text) {
          const now = Date.now()
          p.onAddNote({ id: now, emoji: '🔮', title: `碰撞：${a.title.slice(0, 6)} × ${b.title.slice(0, 6)}`, md: r.text.trim() + `\n\n> 源自 [[${a.title}]] × [[${b.title}]]`, color: 'violet', tags: ['碰撞'], createdAt: now, updatedAt: now })
          flash('✓ 新点子已存为便签')
          showNewest()
        }
      } else if (key === 'insight') {
        const body = live.slice(0, 40).map((n) => `${n.title}｜${n.tags.join(',')}｜${noteTextLength(n.md)}字`).join('\n')
        const r = await p.onAI('你是知识管理顾问。基于便签清单（标题|标签|字数）输出「创作洞察」：## 你在想什么（主题分布）## 思考习惯（长短/频率特征）## 盲区与建议（2-3 条）。Markdown，具体不空泛。', body || '（空）')
        if (r.ok && r.text) setToolOut(r.text.trim())
      } else if (key === 'weekplan') {
        const recent = live.filter((n) => n.createdAt > Date.now() - 7 * 86400_000).slice(0, 15)
        if (!recent.length) { flash('近 7 天没有便签'); return }
        const r = await p.onAI('从便签里提取本周可执行的行动项（≤6 条），每行一条，不要序号符号，只输出行动项。', recent.map((n) => `《${n.title}》${aiText(n.md).slice(0, 300)}`).join('\n\n'))
        if (r.ok && r.text) {
          const items = r.text.trim().split('\n').map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)、])\s*/, '').trim()).filter(Boolean).slice(0, 6)
          items.forEach((t) => p.onQuickTodo(t))
          flash(`✓ ${items.length} 条已进待办`)
        }
      } else if (key === 'health') {
        const body = live.slice(0, 40).map((n) => `${n.id}｜${n.title}｜${noteTextLength(n.md)}字｜${Math.round((Date.now() - n.updatedAt) / 86400_000)}天未更新`).join('\n')
        const r = await p.onAI('你是便签库管家。基于清单（id|标题|字数|多久没更新）给出体检报告：## 建议清理（太短/疑似重复/太久）## 建议深化（有潜力但太薄）## 一句总评。提到便签用《标题》。Markdown。', body || '（空）')
        if (r.ok && r.text) setToolOut(r.text.trim())
      } else if (key === 'linkall') {
        const pool = live.filter((n) => !n.locked).slice(0, 25)
        const r = await p.onAI('从标题清单里找出 2-4 对主题相关的便签。只输出 JSON：[{"a":"标题1","b":"标题2"}]，标题必须一字不差照抄。没有就输出 []', pool.map((n) => n.title).join('\n'))
        if (r.ok && r.text) {
          try {
            const pairs = JSON.parse(r.text.replace(/^```(json)?\s*|\s*```$/g, '')) as { a: unknown; b: unknown }[]
            let cnt = 0
            const seen = new Set<string>()
            pairs.slice(0, 6).forEach(({ a, b }) => {
              const at = typeof a === 'string' ? a.trim() : ''
              const bt = typeof b === 'string' ? b.trim() : ''
              if (!at || !bt || at === bt) return
              const pairKey = `${at}|${bt}`
              if (seen.has(pairKey)) return
              seen.add(pairKey)
              const na = pool.find((n) => n.title.trim() === at); const nb = pool.find((n) => n.title.trim() === bt)
              if (na && nb && !na.md.includes(`[[${nb.title}]]`)) {
                p.onPatch(na.id, (cur) => (cur.md.includes(`[[${nb.title}]]`) ? {} : { md: `${cur.md.trimEnd()}\n\n> 🔗 相关：[[${nb.title}]]` }))
                cnt++
              }
            })
            flash(cnt ? `✓ 已补 ${cnt} 条双链（看关系图）` : '没找到值得建链的关联')
          } catch { flash('AI 返回格式无法解析，未写入任何便签'); setToolOut(r.text.trim()) }
        }
      } else if (key === 'topic') {
        const q = topicQ.trim(); if (!q) { flash('先输入要追踪的主题'); return }
        const hits = live.filter((n) => (n.title + n.md + n.tags.join('')).toLowerCase().includes(q.toLowerCase())).slice(0, 12)
        if (!hits.length) { flash('没有该主题的便签'); return }
        const body = hits.map((n) => `[${new Date(n.createdAt).toLocaleDateString('zh-CN')}]《${n.title}》${aiText(n.md).slice(0, 300)}`).join('\n\n')
        const r = await p.onAI('梳理用户对某主题的想法演进：按时间线总结观点如何变化/深化，最后给「下一步值得想的问题」。Markdown，含日期。', `主题：${q}\n\n${body}`)
        if (r.ok && r.text) setToolOut(r.text.trim())
      }
    } catch (err) {
      flash(`工具箱执行失败：${err instanceof Error ? err.message : String(err)}`)
    } finally { setToolBusy('') }
  }

  const runPowerTool = async (id: string): Promise<void> => {
    if (powerBusy) return
    setPowerBusy(id)
    try {
      const result = runNotePowerAction(id, p.notes)
      if (result.kind === 'updates' && result.updates) {
        result.updates.forEach(p.onUpdate)
        flash(result.updates.length ? `✓ ${result.title} · ${result.updates.length} 条` : `✓ ${result.title} · 没有需要改动的便签`)
      } else if (result.kind === 'document' && result.content) {
        const now2 = Date.now()
        p.onAddNote({ id: now2, emoji: '📚', title: result.title, md: result.content, color: 'sky', tags: ['索引'], createdAt: now2, updatedAt: now2 })
        flash(`✓ 已生成《${result.title}》`)
        showNewest()
      } else if (result.kind === 'export' && result.content && result.ext) {
        const saved = await island.saveText(result.content, result.title, result.ext)
        if (saved.ok) flash(`✓ 已导出 ${result.ext.toUpperCase()}`)
        else flash(saved.error ? `导出失败：${saved.error}` : '已取消导出')
      } else if (result.content) {
        setPowerOut({ title: result.title, content: result.content })
      }
    } catch (err) {
      flash(`整理失败：${err instanceof Error ? err.message : String(err)}`)
    } finally { setPowerBusy('') }
  }

  // 全屏浮层：上报给 App 保持窗口可点击；Esc 统一关闭（capture 阶段拦住，避免触发岛收起）
  const overlayOpen = !!(readNote || flashOpen || showOpen || poster)
  const overlayChangeRef = useRef(p.onOverlayChange); overlayChangeRef.current = p.onOverlayChange
  useEffect(() => {
    overlayChangeRef.current?.(overlayOpen)
    return () => { overlayChangeRef.current?.(false) }
  }, [overlayOpen])
  useEffect(() => {
    if (!overlayOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      if (readNote) closeRead()
      else if (flashOpen) setFlashOpen(false)
      else if (showOpen) setShowOpen(false)
      else if (poster) setPoster(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [overlayOpen, readNote, flashOpen, showOpen, poster])

  const clipMsgSeq = useRef(0)
  const flash = (m: string): void => {
    const seq = ++clipMsgSeq.current
    setClipMsg(m)
    setTimeout(() => { if (seq === clipMsgSeq.current) setClipMsg('') }, 2600)
  }

  // ===== 单便签 AI 增强：按动作组 prompt → 结果落回便签 =====
  // 用固定标记替换旧段/旧行，避免重复点击叠出多个摘要、译文、深挖、相关、金句
  const upsertLine = (md: string, marker: string, line: string): string => {
    const lines = md.split('\n')
    const idx = lines.findIndex((l) => l.startsWith(marker))
    if (idx === -1) return `${line}\n\n${md}`
    lines[idx] = line
    return lines.join('\n')
  }
  const upsertSection = (md: string, marker: string, content: string): string => {
    const lines = md.split('\n')
    const idx = lines.findIndex((l) => l.startsWith(marker))
    if (idx === -1) return `${md.trimEnd()}\n\n${content}`
    let end = idx + 1
    while (end < lines.length && !/^#{1,2}\s/.test(lines[end])) end++
    return [...lines.slice(0, idx), ...content.split('\n'), ...lines.slice(end)].join('\n')
  }

  const runNoteAi = async (n: StickyNote, key: string): Promise<void> => {
    if (noteAiBusy) return
    if (n.locked) { flash('便签已锁定，先解锁再使用 AI 改写'); return }
    setNoteAiBusy(`${n.id}:${key}`)
    setAiMenuId(null)
    const done = (): void => setNoteAiBusy('')
    // 剥掉“以下是…”前缀行与首尾围栏：模型爱加说明，别污染正文
    const strip = (t: string): string => {
      let out = t.trim()
      out = out.replace(/^(?:好的|以下是|这是|整理后)[^\n]{0,40}[：:]\s*\n+/i, '')
      out = out.replace(/^```(?:markdown|md|json|text)?\s*\n?/i, '').replace(/\n?```\s*$/i, '')
      return out.trim()
    }
    // 改写类动作的防丢保护：输出明显短于输入时拒绝回写（曾把 6000 字润成 600 字）
    const tooShort = (input: string, output: string): boolean => input.length > 600 && output.length < input.length * 0.55
    try {
      if (key === 'summary') {
        const r = await p.onAI('为下面的便签写 2-3 句中文摘要，只输出摘要文字。', aiText(n.md).slice(0, 8000))
        if (r.ok && r.text) {
          const line = `> 📄 **摘要**：${strip(r.text).replace(/\n+/g, ' ').slice(0, 300)}`
          p.onPatch(n.id, (cur) => ({ md: upsertLine(cur.md, '> 📄 **摘要**', line) }))
          flash('✓ 已插入摘要')
        } else flash(r.error || '生成失败')
      } else if (key === 'tags') {
        const r = await p.onAI('为下面的便签生成 2-4 个中文标签（每个 ≤4 字），逗号分隔，只输出标签。', `${n.title}\n${aiText(n.md).slice(0, 4000)}`)
        if (r.ok && r.text) {
          const fresh = strip(r.text).split(/[,，、\s]+/).filter(Boolean)
          if (n.tags.length >= 4) flash('已有 4 个标签，未添加（先删一个再试）')
          else {
            const merged = [...new Set([...n.tags, ...fresh])].slice(0, 4)
            p.onPatch(n.id, (cur) => ({ tags: [...new Set([...cur.tags, ...fresh])].slice(0, 4) }))
            flash('✓ 标签：' + merged.join(' / '))
          }
        } else flash(r.error || '生成失败')
      } else if (key === 'polish') {
        // 内嵌图片在 aiText 里会被替换成占位，整篇回写会把图片一起删掉——直接拒绝，避免静默丢图
        if (/!\[[^\]]*\]\(data:/i.test(n.md)) { flash('便签含内嵌图片，整篇润色会丢图；请先移除图片或改用 Markdown 工作台'); return }
        const source = aiText(n.md)
        if (source.length > 12000) { flash('原文超过 12000 字，整篇润色可能截断；请分段处理或改用 Markdown 工作台'); return }
        const r = await p.onAI('把下面的便签正文改写得更通顺、清晰、有条理，保持原意与 Markdown 结构；必须完整输出全部内容，不得摘要或省略段落。只输出结果。', source.slice(0, 12000))
        if (r.ok && r.text) {
          const out = strip(r.text)
          if (!out) flash('AI 没有返回润色结果，已保留原文')
          else if (tooShort(source, out)) flash('AI 输出明显短于原文，已保留原文（可重试或分段润色）')
          else { p.onPatch(n.id, { md: out }); flash('✓ 已润色') }
        } else flash(r.error || '润色失败')
      } else if (key === 'continue') {
        const r = await p.onAI('顺着下面的便签内容自然地继续写一小段（3-6 句），风格一致，只输出续写部分。', aiText(n.md).slice(-6000))
        if (r.ok && r.text) {
          const text = strip(r.text)
          if (!text) flash('AI 没有返回续写内容，已保留原文')
          else {
            p.onPatch(n.id, (cur) => ({ md: `${cur.md.trimEnd()}\n\n${text}` }))
            flash('✓ 已续写')
          }
        } else flash(r.error || '续写失败')
      } else if (key === 'translate') {
        const r = await p.onAI('翻译下面的内容：中文→英文，英文→中文，保留 Markdown 结构，完整输出全部译文。只输出译文。', aiText(n.md).slice(0, 12000))
        if (r.ok && r.text) {
          const text = strip(r.text)
          if (!text) flash('AI 没有返回译文，已保留原文')
          else {
            p.onPatch(n.id, (cur) => ({ md: upsertSection(cur.md, '## 🌐 译文', `## 🌐 译文\n\n${text}`) }))
            flash(aiText(n.md).length > 12000 ? '✓ 已追加译文（原文超 12000 字，仅翻译前 12000 字）' : '✓ 已追加译文')
          }
        } else flash(r.error || '翻译失败')
      } else if (key === 'todos') {
        const r = await p.onAI('从下面的便签里提取可执行的行动项（没有就只输出"无"）。每行一条，不要序号/符号，只输出行动项。', aiText(n.md).slice(0, 8000))
        if (r.ok && r.text) {
          // 只剥“列表符号 + 空格”，不能剥裸数字（"10 分钟冥想" 曾被改成 "分钟冥想"）
          const items = [...new Set(strip(r.text).split('\n')
            .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)、])\s*/, '').trim())
            .filter((l) => l && !/^(无|没有|暂无|none)/i.test(l)))]
            .slice(0, 8)
          if (!items.length) flash('没有提取到行动项')
          else { items.forEach((t) => p.onQuickTodo(t)); flash(`✓ ${items.length} 条已加入待办`) }
        } else flash(r.error || '提取失败')
      } else if (key === 'title') {
        const r = await p.onAI('为下面的便签起一个简洁有力的标题（≤16 字）和一个贴切的 emoji。输出格式：emoji|标题，只输出这一行。', aiText(n.md).slice(0, 4000))
        if (r.ok && r.text) {
          const [head, ...rest] = strip(r.text).split('|')
          const tail = rest.join('|').trim()
          const isEmoji = (s: string): boolean => /^\p{Extended_Pictographic}/u.test(s.trim())
          const emoji = isEmoji(head) ? Array.from(head.trim()).slice(0, 2).join('') : isEmoji(tail) ? Array.from(tail).slice(0, 2).join('') : n.emoji
          const title = isEmoji(head) ? tail : isEmoji(tail) ? head.trim() : (tail || head.trim())
          if (!title) flash('AI 未返回有效标题')
          else { p.onPatch(n.id, { emoji, title: title.slice(0, 40) }); flash('✓ 已更新标题') }
        } else flash(r.error || '生成失败')
      } else if (key === 'quotes') {
        const r = await p.onAI('从下面的内容里提炼 1-3 句最有价值的金句（原句或轻度改写），每句一行，只输出金句。', aiText(n.md).slice(0, 8000))
        if (r.ok && r.text) {
          const qs = strip(r.text).split('\n').filter(Boolean).slice(0, 3).map((l) => `> ❝ ${l.replace(/^[->\s❝"]+/, '')}`).join('\n')
          if (!qs) flash('AI 没有返回金句，已保留原文')
          else {
            p.onPatch(n.id, (cur) => ({ md: upsertSection(cur.md, '## ❝ 金句', `## ❝ 金句\n\n${qs}`) }))
            flash('✓ 已提炼金句')
          }
        } else flash(r.error || '提炼失败')
      } else if (key === 'dig') {
        const r = await p.onAI('针对下面的想法，提出 3 个能推动它往下走的追问（具体、尖锐、可回答），输出 Markdown 有序列表，只输出列表。', aiText(n.md).slice(0, 6000))
        if (r.ok && r.text) {
          const text = strip(r.text)
          if (!text) flash('AI 没有返回追问，已保留原文')
          else {
            p.onPatch(n.id, (cur) => ({ md: upsertSection(cur.md, '## 🌱 深挖', `## 🌱 深挖\n\n${text}`) }))
            flash('✓ 已生成深挖三问')
          }
        } else flash(r.error || '生成失败')
      } else if (key === 'poster') {
        await makePoster(n)
      } else if (key === 'similar') {
        const others = p.notes.filter((x) => !x.trashed && x.id !== n.id).slice(0, 80)
        if (!others.length) { flash('没有其它便签可关联'); done(); return }
        const list = others.map((x) => `- ${x.title}`).join('\n')
        const r = await p.onAI('从候选便签标题里挑出与目标便签最相关的 1-3 个，只输出标题本身，每行一个，一字不差地照抄候选里的标题。没有相关的就输出"无"。', `目标便签：${n.title}\n${aiText(n.md).slice(0, 2000)}\n\n候选：\n${list}`)
        if (r.ok && r.text) {
          const titles = strip(r.text).split('\n').map((l) => l.replace(/^[-*\s]+/, '').trim()).filter((t) => t && t !== '无' && others.some((x) => x.title.trim() === t)).slice(0, 3)
          if (!titles.length) flash('没找到相关便签')
          else {
            p.onPatch(n.id, (cur) => ({ md: upsertSection(cur.md, '## 🔗 相关', `## 🔗 相关\n${titles.map((t) => `- [[${t}]]`).join('\n')}`) }))
            flash(`✓ 已关联 ${titles.length} 条（候选为最近 ${others.length} 条）`)
          }
        } else flash(r.error || '查找失败')
      }
    } catch (err) {
      flash(`AI 处理失败：${err instanceof Error ? err.message : String(err)}`)
    } finally { done() }
  }

  // ===== 全局 AI：周回顾 / 问便签 / 合并选中 =====
  const weekReview = async (): Promise<void> => {
    if (weekBusy) return
    const recent = p.notes.filter((n) => !n.trashed && n.createdAt > Date.now() - 7 * 86400_000)
    if (recent.length < 2) { flash('近 7 天便签太少，攒一攒再来'); return }
    setWeekBusy(true)
    const body = recent.slice(0, 25).map((n) => `【${n.title}】${aiText(n.md).slice(0, 400)}`).join('\n\n')
    try {
      const r = await p.onAI('下面是用户近一周的灵感便签。写一篇「本周灵感回顾」：## 本周主线（2-3 句）、## 值得深挖的想法（要点）、## 下周行动建议（要点）。简体中文 Markdown，只输出正文。', body.slice(0, 12000))
      if (r.ok && r.text) {
        const now = Date.now(); const d = new Date()
        const title = `本周灵感回顾 ${d.getMonth() + 1}/${d.getDate()}`
        const existing = p.notes.find((n) => !n.trashed && n.title === title)
        if (existing) {
          if (existing.locked) { flash('今天的周回顾已锁定，未覆盖（解锁后可重新生成）'); return }
          const next = { ...existing, md: r.text.trim(), updatedAt: now }
          p.onPatch(existing.id, { md: next.md, updatedAt: now })
          revealNote(next)
          flash('✓ 今天的周回顾已更新')
        } else {
          const made: StickyNote = { id: now, emoji: '🗂', title, md: r.text.trim(), color: 'violet', tags: ['周回顾'], createdAt: now, updatedAt: now, pinned: true }
          p.onAddNote(made)
          revealNote(made)
          flash('✓ 周回顾已生成并置顶')
        }
      } else flash(r.error || '生成失败')
    } catch (err) {
      flash(`生成失败：${err instanceof Error ? err.message : String(err)}`)
    } finally { setWeekBusy(false) }
  }
  const askNotes = async (): Promise<void> => {
    const q = askQ.trim(); if (!q || askBusy) return
    setAskBusy(true)
    setAskA('思考中…')
    try {
      const pool = p.notes.filter((n) => !n.trashed)
      const kw = q.toLowerCase()
      const ranked = [...pool].sort((a, b) => Number((b.title + b.md).toLowerCase().includes(kw)) - Number((a.title + a.md).toLowerCase().includes(kw))).slice(0, 12)
      const body = ranked.map((n, i) => `【${i + 1} · ${n.title}】${aiText(n.md).slice(0, 500)}`).join('\n\n')
      const r = await p.onAI('你是用户的便签问答助手。只依据下面的便签内容回答问题，引用时提及便签标题；没有相关内容就直说。简洁，Markdown。', `问题：${q}\n\n便签：\n${body.slice(0, 10000)}`)
      setAskA(r.ok && r.text ? r.text.trim() : (r.error || '回答失败'))
    } catch (err) {
      setAskA(`回答失败：${err instanceof Error ? err.message : String(err)}`)
    } finally { setAskBusy(false) }
  }
  const mergeSelected = async (): Promise<void> => {
    const list = p.notes.filter((n) => selected.has(n.id) && !n.trashed)
    if (list.length < 2 || mergeBusy) { flash('先多选 2 条以上再合并'); return }
    const body = list.map((n) => `【${n.title}】\n${aiText(n.md)}`).join('\n\n---\n\n')
    // 输入超预算时明确拒绝：曾把前 10000 字合完就把全部源便签移入回收站
    if (body.length > 10000) { flash(`待合并内容共 ${body.length} 字，超过 10000 字上限；请减少选择或分批合并（未改动任何便签）`); return }
    setMergeBusy(true)
    try {
      const r = await p.onAI('把下面几条主题相近的便签合并成一条：去重、归纳、保留全部有效信息，结构清晰的 Markdown。第一行输出合并后的标题（# 开头），之后是正文。', body)
      if (r.ok && r.text) {
        const out = r.text.trim()
        const hasHeading = /^#\s+/.test(out)
        const first = hasHeading ? out.split('\n')[0].replace(/^#+\s*/, '').trim() : ''
        const md = hasHeading ? out.split('\n').slice(1).join('\n').trim() : out
        if (noteTextLength(md) < list.reduce((sum, n) => sum + noteTextLength(n.md), 0) * 0.35) {
          flash('AI 合并结果明显短于原文，已保留原便签（未做任何修改）')
          return
        }
        const now = Date.now()
        const merged: StickyNote = { id: now, emoji: '🧬', title: (first || '合并便签').slice(0, 30), md, color: list[0].color, tags: [...new Set(list.flatMap((n) => n.tags))].slice(0, 4), createdAt: now, updatedAt: now }
        p.onAddNote(merged)
        // 源便签不再自动进回收站：合并稿是否可用要由用户确认后再删
        setSelectMode(false); setSelected(new Set())
        revealNote(merged)
        flash(`✓ ${list.length} 条已合并为「${(first || '合并便签').slice(0, 14)}」，原便签已保留`)
      } else flash(r.error || '合并失败')
    } catch (err) {
      flash(`合并失败：${err instanceof Error ? err.message : String(err)}`)
    } finally { setMergeBusy(false) }
  }

  // ===== 功能补全：副本 / 复制 MD / 单条导出 / 锁定 =====
  const duplicate = (n: StickyNote): void => {
    const now = Date.now()
    // 副本必须可编辑：直接 {...n} 会把 locked/trashed/置顶一起复制，复制出来的是"锁死+置顶"的怪便签
    p.onAddNote({ ...n, id: now, title: n.title + ' 副本', pinned: false, locked: false, trashed: false, trashedAt: undefined, createdAt: now, updatedAt: now })
    flash('✓ 已创建副本')
  }
  const copyMd = (n: StickyNote): void => {
    const text = `# ${n.emoji} ${n.title}

${n.md}`
    void island.clipWriteRich(`<pre>${escHtml(text)}</pre>`, text)
      .then((r) => flash(r.ok ? '✓ 已复制 Markdown 源码' : '复制失败：剪贴板没有写入'))
      .catch(() => flash('复制失败'))
  }
  const exportOne = async (n: StickyNote): Promise<void> => {
    try {
      const r = await island.saveMdFile(`# ${n.emoji} ${n.title}\n\n${n.md}\n\n${n.tags.map((t) => '#' + t).join(' ')}`, n.title || '便签')
      if (r.ok) flash('✓ 已导出 ' + (r.name || ''))
      else flash(r.error ? `导出失败：${r.error}` : '已取消导出')
    } catch (err) {
      flash(`导出失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }
  const toggleLock = (n: StickyNote): void => { p.onPatch(n.id, (cur) => ({ locked: !cur.locked })); flash(n.locked ? '已解锁' : '已锁定（防误编辑/误删）') }

  const toggleSel = (id: number): void => setSelected((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  // 导出选中/全部为单个 .md 文件
  const exportMd = async (ids?: number[]): Promise<void> => {
    const list = (ids && ids.length ? p.notes.filter((n) => ids.includes(n.id)) : p.notes.filter((n) => !n.trashed))
    if (!list.length) return
    const md = list.map((n) => `# ${n.emoji} ${n.title}\n\n${n.md}\n\n${n.tags.map((t) => '#' + t).join(' ')}`).join('\n\n---\n\n')
    try {
      const r = await island.saveMdFile(md, `灵感便签导出_${list.length}条`)
      if (r.ok) { flash(`✓ 已导出 ${list.length} 条`); setSelectMode(false); setSelected(new Set()) }
      else if (r.error) flash(`导出失败：${r.error}`)
    } catch (err) {
      flash(`导出失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }
  // 随机漫步：翻出一条旧便签
  const randomWalk = (): void => {
    const pool = p.notes.filter((n) => !n.trashed)
    if (!pool.length) return
    const n = pool[Math.floor(Math.random() * pool.length)]
    setQuery(''); setAiIds(null); setTagFilter(''); setColorFilter(''); setStarOnly(false); setShowTrash(false)
    setRecentOnly(false); setNoTagOnly(false); setLaterOnly(false)
    // 画廊只显示有图片的便签：随机到的便签没图就切回瀑布流，否则滚动目标不存在
    if (layout === 'gallery' && !firstImage(n.md)) setLayout('grid')
    keepExpandedRef.current = true
    setVisibleCount(99999) // 目标可能在第 120 条之后，先展开全部再滚动
    setTimeout(() => { keepExpandedRef.current = false }, 900)
    setFocusId(n.id); setTimeout(() => setFocusId(null), 2600)
    setTimeout(() => document.getElementById('note-' + n.id)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 80)
  }

  // ④ 双链跳转：按标题定位便签并高亮滚动
  const jumpToTitle = (title: string): void => {
    const target = p.notes.find((n) => !n.trashed && n.title.trim().toLowerCase() === title.trim().toLowerCase())
    if (!target) { flash(`没有名为「${title}」的便签`); return }
    // 清掉全部筛选，否则目标可能在当前视图里被过滤掉，滚动"跳了个寂寞"
    setQuery(''); setAiIds(null); setTagFilter(''); setColorFilter(''); setStarOnly(false); setShowTrash(false)
    setRecentOnly(false); setNoTagOnly(false); setLaterOnly(false)
    if (layout === 'gallery' && !firstImage(target.md)) setLayout('grid')
    setGraphOpen(false)
    keepExpandedRef.current = true
    setVisibleCount(99999) // 目标可能在第 120 条之后，先展开全部再滚动
    setTimeout(() => { keepExpandedRef.current = false }, 900)
    setFocusId(target.id); setTimeout(() => setFocusId(null), 2200)
    setTimeout(() => document.getElementById('note-' + target.id)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 70)
  }

  // 清掉所有会藏住新便签的筛选，并回到"最新创建"排序
  const showNewest = (): void => {
    setQuery(''); setAiIds(null); setTagFilter(''); setColorFilter(''); setStarOnly(false)
    setRecentOnly(false); setNoTagOnly(false); setLaterOnly(false); setShowTrash(false)
    setSortBy('created')
    setVisibleCount(99999)
    setTimeout(() => { keepExpandedRef.current = false }, 900)
  }
  // 模板/日记/收集箱等新建后立即定位：否则被当前筛选/排序藏住时看起来像点击没反应
  const revealNote = (n: StickyNote): void => {
    showNewest()
    if (layout === 'gallery' && !firstImage(n.md)) setLayout('grid')
    keepExpandedRef.current = true
    setFocusId(n.id)
    setTimeout(() => setFocusId(null), 2600)
    setTimeout(() => document.getElementById('note-' + n.id)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 120)
    setTimeout(() => { keepExpandedRef.current = false }, 900)
  }

  // ⑤ 从模板新建并立即进入编辑
  const useTemplate = (tpl: (typeof TEMPLATES)[number]): void => {
    const now = Date.now()
    const n: StickyNote = { id: now, emoji: tpl.emoji, title: tpl.title, md: tpl.md, color: tpl.color, tags: [...tpl.tags], createdAt: now, updatedAt: now }
    flushDraft()
    discardRef.current = false
    setEscArmed(false)
    p.onAddNote(n)
    setEditId(n.id); setDraft({ ...n }); setTagText(n.tags.join(' ')); setPreview(false); setTplOpen(false)
    revealNote(n)
  }

  // ⑭ 复制富文本（粘进飞书/Word 保留排版）
  const copyRich = (n: StickyNote): void => {
    // 走公众号素排投影：划线/批注围栏不会以源码出现在复制的富文本里
    const out = buildWechat(parseDoc(n.md), {
      theme: wxTheme('plain'), title: n.title,
      annotations: ['note', 'remark', 'ask', 'insight', 'summary', 'quotes', 'glossary', 'todo', 'ai'],
      marks: true
    })
    const html = out.html
    const text = out.plain
    // 主进程写入：窗口失焦时渲染层 clipboard.write 会被拒（旧实现还把失败吞成成功）
    void island.clipWriteRich(html, text)
      .then((r) => flash(r.ok ? '✓ 已复制富文本' : '复制失败：剪贴板没有写入 HTML'))
      .catch(() => flash('复制失败'))
  }

  // ③ 一键剪藏：读剪贴板里的网址，直接抓正文成便签
  const clipUrl = async (): Promise<void> => {
    try {
      const t = (await navigator.clipboard.readText()).trim()
      if (!/^https?:\/\/\S+$/i.test(t)) { flash('剪贴板里没有网址'); return }
      flash('✨ 正在剪藏网页…')
      const msg = await p.onAiCreate(t)
      flash(msg)
      if (msg.startsWith('✓')) showNewest()
    } catch { flash('无法读取剪贴板') }
  }

  // 阅读模式 AI：选中文字或整篇 → 批注 / 总结 / 金句；结果可插回便签或存为新便签
  const readAi = async (kind: 'annotate' | 'summary' | 'quotes'): Promise<void> => {
    const note = readNote
    if (!note || readAiBusy) return
    const selected = (readSel?.text || window.getSelection()?.toString() || '').trim()
    const target = (selected || note.md).slice(0, 12000)
    if (!target.trim()) { flash('先选中一段文字，或整篇阅读'); return }
    const label = kind === 'annotate' ? 'AI 批注' : kind === 'summary' ? 'AI 总结' : '提炼金句'
    setReadAiBusy(kind)
    try {
      const system = kind === 'annotate'
        ? '你是严谨的阅读批注助手。为下面文字写 Markdown 批注：先用 1 句说清它在讲什么，再用 2-4 条指出关键概念、关键论据、可能的疑问或反例；不超过 350 字。只输出批注正文。'
        : kind === 'summary'
          ? '你是精炼的阅读助手。提炼下面内容的核心：3-5 条要点 + 一句结论，用 Markdown，不超过 300 字。只输出结果。'
          : '从下面内容里提炼 1-3 句最有价值的原句（可轻度精简），每句一行，用 Markdown 引用块（> 开头）。只输出引用块。'
      const r = await p.onAI(system, target)
      if (!r.ok || !r.text) { flash(r.error || `${label}失败`); return }
      setReadAiOut({ title: label, md: r.text.trim(), noteId: note.id })
      setReadSel(null)
    } catch (err) {
      flash(`${label}失败：${err instanceof Error ? err.message : String(err)}`)
    } finally { setReadAiBusy('') }
  }
  const insertReadAi = (): void => {
    if (!readNote || !readAiOut || readAiOut.noteId !== readNote.id) return
    if (readNote.locked) { flash('便签已锁定，先解锁再编辑'); return }
    const block = `\n\n## ${readAiOut.title}\n\n${readAiOut.md}`
    p.onPatch(readNote.id, (cur) => ({ md: `${cur.md.trimEnd()}${block}` }))
    setReadNote((prev) => (prev ? { ...prev, md: `${prev.md.trimEnd()}${block}` } : prev))
    setReadAiOut(null)
    flash('✓ 已插入便签文末')
  }
  const saveReadAi = (): void => {
    if (!readNote || !readAiOut || readAiOut.noteId !== readNote.id) return
    const now = Date.now()
    p.onAddNote({
      id: now, emoji: '🖍', title: `${readNote.title} · ${readAiOut.title}`.slice(0, 40), md: readAiOut.md,
      color: readNote.color, tags: ['阅读批注'], createdAt: now, updatedAt: now
    })
    setReadAiOut(null)
    flash('✓ 已存为新便签')
  }

  const graph = useMemo(() => buildGraph(p.notes.filter((n) => !n.trashed)), [p.notes])

  // 富文本工具栏：对选区包裹/插入 Markdown（用户无需手写语法）
  const wrapSel = (before: string, after = '', placeholder = '文字'): void => {
    const ta = taRef.current
    if (!ta || !draft) return
    const s = ta.selectionStart ?? draft.md.length
    const e = ta.selectionEnd ?? draft.md.length
    const sel = draft.md.slice(s, e) || placeholder
    const md = draft.md.slice(0, s) + before + sel + after + draft.md.slice(e)
    setDraft({ ...draft, md })
    requestAnimationFrame(() => { ta.focus(); ta.setSelectionRange(s + before.length, s + before.length + sel.length) })
  }
  const insertLine = (text: string): void => {
    const ta = taRef.current
    if (!draft) return
    const s = ta?.selectionStart ?? draft.md.length
    const pre = draft.md.slice(0, s)
    const md = pre + (pre && !pre.endsWith('\n') ? '\n' : '') + text + '\n' + draft.md.slice(s)
    setDraft({ ...draft, md })
  }
  // 🖼 插图：本地图片压缩为 dataURL（≈720px JPEG）嵌入便签
  const pickImage = (): void => {
    void selectLocalFiles('image/*').then((files) => {
      const f = files[0]
      if (!f) return
      imageToCompactDataUrl(f).then((url) => {
        if (url) insertLine(`![${f.name}](${url})`)
      })
    })
  }

  // 全部标签（按出现频次）
  const allTags = useMemo(() => {
    const cnt = new Map<string, number>()
    p.notes.filter((n) => !n.trashed).forEach((n) => n.tags.forEach((t) => cnt.set(t, (cnt.get(t) || 0) + 1)))
    return [...cnt.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t).slice(0, 12)
  }, [p.notes])
  const usedColors = useMemo(() => [...new Set(p.notes.filter((n) => !n.trashed).map((n) => n.color))], [p.notes])
  const trashCount = useMemo(() => p.notes.filter((n) => n.trashed).length, [p.notes])
  const stats = useMemo(() => {
    const live = p.notes.filter((n) => !n.trashed)
    return { total: live.length, star: live.filter((n) => n.starred).length, words: live.reduce((s, n) => s + noteTextLength(n.md), 0) }
  }, [p.notes])

  // 过滤：回收站 / AI 结果 / 关键词 / 标签 / 颜色 / 收藏，再排序
  const filtered = useMemo(() => {
    let list = p.notes.filter((n) => (showTrash ? n.trashed : !n.trashed))
    if (showTrash) {
      // 回收站也要能搜索（此前 query 被整个跳过）
      const q = query.trim().toLowerCase()
      if (q) list = list.filter((n) => (n.title + n.md + n.tags.join(' ')).toLowerCase().includes(q))
    } else {
      if (aiIds) list = aiIds.map((id) => list.find((n) => n.id === id)).filter(Boolean) as StickyNote[]
      else if (query.trim()) {
        const q = query.trim().toLowerCase()
        list = list.filter((n) => (n.title + n.md + n.tags.join(' ')).toLowerCase().includes(q))
      }
      if (tagFilter) list = list.filter((n) => n.tags.includes(tagFilter))
      if (colorFilter) list = list.filter((n) => n.color === colorFilter)
      if (starOnly) list = list.filter((n) => n.starred)
      if (recentOnly) list = list.filter((n) => n.createdAt > Date.now() - 7 * 86400_000)
      if (noTagOnly) list = list.filter((n) => n.tags.length === 0)
      if (laterOnly) list = list.filter((n) => n.later)
      if (layout === 'gallery') list = list.filter((n) => firstImage(n.md))
    }
    if (!aiIds) {
      const cmp = sortBy === 'title' ? (a: StickyNote, b: StickyNote) => a.title.localeCompare(b.title)
        : sortBy === 'updated' ? (a: StickyNote, b: StickyNote) => b.updatedAt - a.updatedAt
          : (a: StickyNote, b: StickyNote) => b.createdAt - a.createdAt
      list = [...list].sort((a, b) => Number(b.pinned || 0) - Number(a.pinned || 0) || cmp(a, b))
    }
    return list
  }, [p.notes, query, aiIds, tagFilter, colorFilter, starOnly, showTrash, sortBy, recentOnly, noTagOnly, laterOnly, layout])

  // 回收站只按 query 过滤：进入时清掉普通视图的筛选，避免"回收站里点了筛选没反应、
  // 返回便签后却突然生效"的隐形状态。
  useEffect(() => {
    if (!showTrash) return
    setTagFilter(''); setColorFilter(''); setStarOnly(false); setRecentOnly(false); setNoTagOnly(false); setLaterOnly(false); setAiIds(null)
  }, [showTrash])
  // 筛选/视图变化时回到第一页；随机漫步/双链跳转要展开全部，不能被这里打回 120
  useEffect(() => {
    setVisibleCount(keepExpandedRef.current ? 99999 : 120)
    keepExpandedRef.current = false
  }, [query, aiIds, tagFilter, colorFilter, starOnly, showTrash, recentOnly, noTagOnly, laterOnly, layout, sortBy])

  // 放映键盘：←/→ 翻页，空格暂停（Esc 由上面的统一关闭处理）
  useEffect(() => {
    if (!showOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault(); e.stopPropagation()
        const pool = filtered.length ? filtered : p.notes.filter((n) => !n.trashed)
        if (!pool.length) return
        setShowIdx((i) => (i + (e.key === 'ArrowRight' ? 1 : -1) + pool.length) % pool.length)
        setShowTick((t) => t + 1)
      } else if (e.key === ' ') {
        e.preventDefault(); e.stopPropagation()
        setShowAuto((v) => !v)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [showOpen, filtered, p.notes])

  const aiSearchSeq = useRef(0)
  // 查询变化/卸载立即作废在途 AI 搜索，否则旧结果会盖到新关键词上
  useEffect(() => () => { aiSearchSeq.current++ }, [])
  const aiSearch = (): void => {
    const q = query.trim()
    if (!q || aiBusy) return
    const seq = ++aiSearchSeq.current
    setAiBusy(true)
    p.onAiSearch(q)
      .then((ids) => {
        if (seq !== aiSearchSeq.current) return
        setAiIds(ids) // null = AI 不可用 → 保持关键词过滤
        if (ids === null) flash('AI 搜索不可用（未配置模型或请求失败），已回退关键词匹配')
      })
      .catch(() => {
        if (seq !== aiSearchSeq.current) return
        setAiIds(null)
        flash('AI 搜索失败，已回退关键词匹配')
      })
      .finally(() => { if (seq === aiSearchSeq.current) setAiBusy(false) })
  }

  const doGenerate = async (): Promise<void> => {
    if (!genInput.trim() || genBusy) return
    setGenBusy(true)
    setGenMsg('✨ AI 正在阅读并整理…')
    try {
      const msg = await p.onAiCreate(genInput.trim())
      setGenMsg(msg)
      if (msg.startsWith('✓')) { setGenInput(''); showNewest() }
    } catch (err) {
      setGenMsg(`生成失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setGenBusy(false)
    }
  }

  // 把当前草稿写回（切换编辑对象/模板/日记前都必须先 flush，否则旧输入静默丢失）
  const flushDraft = (): void => {
    if (!draft || editId == null) return
    const tags = [...new Set(tagText.split(/[\s,，、]+/).filter(Boolean))].slice(0, 4)
    p.onPatch(draft.id, { title: draft.title.trim() || '未命名便签', emoji: draft.emoji, md: draft.md, tags, color: draft.color })
  }
  const startEdit = (n: StickyNote): void => {
    if (n.locked) { flash('便签已锁定，先解锁再编辑'); return }
    // 切换编辑对象前先把上一条的草稿写回（曾直接覆盖，草稿静默丢失）
    if (draft && editId != null) {
      if (editId === n.id) return
      flushDraft()
    }
    discardRef.current = false
    setEscArmed(false)
    setTagText(n.tags.join(' '))
    setEditId(n.id); setDraft({ ...n }); setPreview(false)
  }
  const saveEdit = (): void => {
    if (draft) {
      const tags = [...new Set(tagText.split(/[\s,，、]+/).filter(Boolean))].slice(0, 4)
      // 按字段合并，别用整对象覆盖 AI 工具箱刚写入的字段（标签/双链等）；空标题回退，避免卡片空白与双链失效
      p.onPatch(draft.id, { title: draft.title.trim() || '未命名便签', emoji: draft.emoji, md: draft.md, tags, color: draft.color })
    }
    discardRef.current = true
    setEditId(null); setDraft(null); setPreview(false); setTagText('')
  }
  const cancelEdit = (): void => {
    discardRef.current = true
    setEditId(null); setDraft(null); setPreview(false); setTagText(''); setEscArmed(false)
  }

  return (
    <div className="notes-shell" style={{ display: 'flex', flexDirection: 'column', gap: SP.md - 2, containerType: 'inline-size' }}>
      {/* 顶栏：搜索 + AI 搜 + 生成/新建 */}
      <div style={{ display: 'flex', gap: 6 }}>
        <div style={{ flex: 1, position: 'relative' }}>
          <Input
            value={query}
            onChange={(v) => { setQuery(v); setAiIds(null); aiSearchSeq.current++ }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) aiSearch() }}
            icon={Search}
            placeholder="搜索便签…（Enter = AI 语义搜索）"
          />
          {query && (
            <span className="hv" onClick={() => { setQuery(''); setAiIds(null); aiSearchSeq.current++ }} style={{ position: 'absolute', right: 9, top: '50%', transform: 'translateY(-50%)', cursor: 'pointer', color: ink(3), display: 'flex' }}>
              <X size={11} strokeWidth={2} />
            </span>
          )}
        </div>
        <Button sm variant={aiIds ? 'tinted' : undefined} icon={Sparkles} onClick={aiSearch} title="AI 语义搜索（不只是关键词匹配）">
          {aiBusy ? '…' : 'AI 搜'}
        </Button>
        <Button sm variant="primary" icon={Wand2} onClick={() => setGenOpen((v) => !v)} title="AI 生成便签（丢文章/链接/段落进来）">生成</Button>
        <IconButton icon={Plus} onClick={() => { p.onAdd(); showNewest() }} title="手动新建空白便签" size={30} />
      </div>

      {/* 速记收集箱：一行闪念，回车即存（碎片形态） */}
      <div style={{ display: 'flex', gap: 6 }}>
        <Input
          value={inbox}
          onChange={setInbox}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) quickCapture() }}
          icon={Inbox}
          placeholder="闪念收集箱：一句话灵感，回车即存（不打断心流）"
          style={{ flex: 1, background: semBg(sem.warn, 0.09), border: 'none' }}
        />
        {inbox.trim() && <Button sm variant="warn" onClick={quickCapture}>存</Button>}
      </div>

      {/* 次级工具条：剪藏 / 模板 / 关系图 / 周回顾 / 问便签 / 日记 / 闪卡 / 放映 / 统计 / 工具箱 */}
      <div className="noscrollbar notes-tool-rail" style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'nowrap', overflowX: 'auto', paddingBottom: 2 }}>
        {([
          [Link, '剪藏网址', '把剪贴板里的网址抓成便签', () => void clipUrl(), false],
          [LayoutTemplate, '模板', '从模板新建结构化便签', () => setTplOpen((v) => !v), tplOpen],
          [Network, '关系图', '便签双链关系图', () => setGraphOpen((v) => !v), graphOpen],
          [CalendarRange, weekBusy ? '生成中…' : '周回顾', 'AI 把近 7 天便签合成一篇回顾', () => void weekReview(), weekBusy],
          [MessageSquare, '问便签', '跨全部便签问答（AI 只依据你的便签回答）', () => setAskOpen((v) => !v), askOpen],
          [NotebookPen, '今日日记', '每天一条日记（已有则直接打开）', openDiary, false],
          [Layers, '闪卡', '闪卡形态复习便签（翻面记忆）', () => {
            if (!p.notes.some((n) => !n.trashed)) { flash('还没有便签可复习'); return }
            setFlashIdx(0); setFlashBack(false); setFlashOpen(true)
          }, false],
          [MonitorPlay, '放映', '全屏轮播浏览便签', () => {
            if (!p.notes.some((n) => !n.trashed)) { flash('还没有便签可放映'); return }
            setShowIdx(0); setShowOpen(true)
          }, false],
          [BarChart3, '统计', '创作热力图 / 标签分布', () => setStatsOpen((v) => !v), statsOpen],
          [Image, '自由海报', '粘贴或手写文字，自动分页成杂志级金句海报', openPosterStudio, !!poster],
          [Wand2, 'AI 工具箱', '全库级 AI：洞察/碰撞/体检/批量整理…', () => setToolsOpen((v) => !v), toolsOpen],
          [Settings2, `管理工具 ${NOTE_POWER_ACTIONS.length}`, '批量规范、质量审计、索引、洞察和结构化导出', () => setPowerOpen((v) => !v), powerOpen]
        ] as [LucideIcon, string, string, () => void, boolean][]).map(([Icon, label, title, fn, active]) => (
          <Chip key={label} icon={Icon} active={active} onClick={fn} title={title}>{label}</Chip>
        ))}
        {tagFilter && <Chip icon={Library} active color={sem.focus} onClick={bindCollection} title={`把「${tagFilter}」下全部便签装订成一篇文档进工作台`}>合集成文</Chip>}
      </div>

      {/* 操作反馈固定行：放在横滑工具条外，默认窄宽也能看到“已复制/已锁定/AI 失败” */}
      {clipMsg && (
        <div role="status" aria-live="polite" style={{ display: 'flex', alignItems: 'center', gap: 5, minHeight: 16, color: clipMsg.startsWith('✓') || clipMsg.startsWith('✨') ? accentText(0.86) : ink(2), fontSize: FS.small }}>
          {clipMsg}
        </div>
      )}
      {/* AI 进度：所有 AI 动作都在这行显示"正在处理"，避免点完毫无反馈、过一会突然出结果 */}
      {(() => {
        const label = aiBusy ? 'AI 语义搜索' : noteAiBusy ? 'AI 便签增强' : toolBusy ? 'AI 工具箱' : weekBusy ? '本周回顾' : appendBusy ? 'AI 增强追加' : mergeBusy ? 'AI 合并' : genBusy ? 'AI 整理便签' : askBusy ? '便签问答' : ''
        if (!label) return null
        return (
          <div role="status" aria-live="polite" style={{ display: 'flex', alignItems: 'center', gap: 5, minHeight: 16, color: accentText(0.86), fontSize: FS.small }}>
            <Sparkles size={11} strokeWidth={2} style={{ flex: 'none' }} />
            {label}进行中…（结果会自动写回/显示，请稍候）
          </div>
        )
      })()}

      {/* AI 工具箱：全库级智能 */}
      {toolsOpen && (
        <motion.div variants={fadeScaleIn} initial={false} animate="animate" style={aiPanel}>
          <div className="notes-tool-grid" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 5 }}>
            {NOTE_TOOLS.map((t) => (
              <div key={t.key} className="hv" title={t.hint} onClick={() => void runTool(t.key)} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, padding: '9px 4px', borderRadius: R.md, cursor: 'pointer', background: toolBusy === t.key ? semBg(accent(), 0.16) : fill(2), border: toolBusy === t.key ? `0.5px solid ${accent(0.7, 0.3)}` : 'none' }}>
                <t.Icon size={15} strokeWidth={1.75} style={{ color: accentText(0.82, toolBusy === t.key ? 1 : 0.7) }} />
                <span style={{ color: ink(1), fontSize: FS.tiny - 1, fontWeight: 600 }}>{toolBusy === t.key ? '…' : t.label}</span>
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <Input value={topicQ} onChange={setTopicQ} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void runTool('topic') }} icon={Target} placeholder="主题追踪：输入主题，AI 梳理你对它的想法演进…" style={{ flex: 1 }} />
            <Button sm variant="primary" onClick={() => void runTool('topic')}>{toolBusy === 'topic' ? '…' : '追踪'}</Button>
          </div>
          {toolOut && (
            <div className="ai-scroll" style={{ maxHeight: 220, overflowY: 'auto', padding: '9px 11px', ...surface.inset(), fontSize: FS.small, lineHeight: 1.6 }}>
              <Markdown text={toolOut} />
              <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                <Button sm icon={Pin} onClick={() => { const now = Date.now(); p.onAddNote({ id: now, emoji: '🧠', title: toolOut.split('\n')[0].replace(/^#+\s*|\*+/g, '').slice(0, 16) || 'AI 洞察', md: toolOut, color: 'violet', tags: ['洞察'], createdAt: now, updatedAt: now }); flash('✓ 已存为便签') }}>存为便签</Button>
                <Button sm icon={X} onClick={() => setToolOut('')}>清除</Button>
              </div>
            </div>
          )}
        </motion.div>
      )}

      {/* 非 AI 高级工具：所有动作均可本地完成 */}
      {powerOpen && (
        <motion.div variants={fadeScaleIn} initial={false} animate="animate" style={{ display: 'flex', flexDirection: 'column', gap: SP.sm - 1, padding: SP.md - 2, ...surface.section() }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
            <Wrench size={12} strokeWidth={2} style={{ color: accentText(), flex: 'none' }} />
            <span style={{ ...text.overline(), marginRight: 4 }}>便签库管理</span>
            {(['整理', '质检', '索引', '洞察', '导出'] as NotePowerGroup[]).map((group) => (
              <Chip key={group} active={powerGroup === group} onClick={() => setPowerGroup(group)}>{group} · {NOTE_POWER_ACTIONS.filter((x) => x.group === group).length}</Chip>
            ))}
            <span style={{ flex: 1 }} />
            <span style={text.faint()}>本地处理 · {NOTE_POWER_ACTIONS.length} 项</span>
          </div>
          <div className="notes-power-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(6, minmax(0, 1fr))', gap: 5 }}>
            {NOTE_POWER_ACTIONS.filter((x) => x.group === powerGroup).map((action) => (
              <button key={action.id} type="button" className="hv" onClick={() => void runPowerTool(action.id)} title={action.hint} style={{ height: 30, minWidth: 0, padding: '0 6px', borderRadius: R.sm, border: powerBusy === action.id ? `0.5px solid ${accent(0.7, 0.3)}` : 'none', background: powerBusy === action.id ? semBg(accent(), 0.16) : fill(2), color: ink(1), cursor: 'pointer', fontFamily: 'inherit', fontSize: FS.tiny - 1, fontWeight: 650, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{powerBusy === action.id ? '处理中…' : action.label}</button>
            ))}
          </div>
          {powerOut && (
            <div className="ai-scroll" style={{ maxHeight: 220, overflowY: 'auto', padding: '9px 11px', ...surface.inset(), fontSize: FS.small, lineHeight: 1.6 }}>
              <Markdown text={powerOut.content} />
              <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                <Button sm icon={Pin} onClick={() => { const now2 = Date.now(); p.onAddNote({ id: now2, emoji: '📋', title: powerOut.title, md: powerOut.content, color: 'violet', tags: ['审计'], createdAt: now2, updatedAt: now2 }); flash('✓ 报告已存为便签') }}>存为便签</Button>
                <Button sm icon={X} onClick={() => setPowerOut(null)}>关闭报告</Button>
              </div>
            </div>
          )}
        </motion.div>
      )}

      {/* 📊 统计仪表盘：12 周创作热力图 + 标签分布 */}
      {statsOpen && (() => {
        const live = p.notes.filter((n) => !n.trashed)
        const byDay = new Map<string, number>()
        live.forEach((n) => byDay.set(dayKey(n.createdAt), (byDay.get(dayKey(n.createdAt)) || 0) + 1))
        const weeks = 12
        const today = new Date(); today.setHours(0, 0, 0, 0)
        const start = new Date(today.getTime() - (weeks * 7 - 1) * 86400_000)
        start.setDate(start.getDate() - start.getDay()) // 对齐周日
        const cells: { k: string; n: number }[] = []
        for (let i = 0; i < weeks * 7; i++) { const d = new Date(start.getTime() + i * 86400_000); if (d > today) break; cells.push({ k: dayKey(d.getTime()), n: byDay.get(dayKey(d.getTime())) || 0 }) }
        const tagCnt = new Map<string, number>()
        live.forEach((n) => n.tags.forEach((t) => tagCnt.set(t, (tagCnt.get(t) || 0) + 1)))
        const topTags = [...tagCnt.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6)
        const maxTag = topTags[0]?.[1] || 1
        return (
          <motion.div variants={fadeScaleIn} initial={false} animate="animate" style={{ display: 'flex', flexDirection: 'column', gap: SP.sm + 1, padding: SP.md - 1, ...surface.section() }}>
            <div style={{ display: 'flex', gap: 14, ...text.dim(), fontSize: FS.tiny - 0.5 }}>
              <span>共 <b style={{ color: accentText(0.85) }}>{live.length}</b> 条</span>
              <span>收藏 <b style={{ color: sem.warn }}>{live.filter((n) => n.starred).length}</b></span>
              <span>本周新增 <b style={{ color: sem.calm }}>{live.filter((n) => n.createdAt > Date.now() - 7 * 86400_000).length}</b></span>
              <span>累计 <b style={{ color: ink(1) }}>{Math.round(live.reduce((s, n) => s + noteTextLength(n.md), 0) / 1000)}k</b> 字</span>
            </div>
            <div style={{ display: 'grid', gridTemplateRows: 'repeat(7, 9px)', gridAutoFlow: 'column', gap: 2.5 }}>
              {cells.map((c, i) => (
                <span key={i} title={`${c.k} · ${c.n} 条`} style={{ width: 9, height: 9, borderRadius: 2.5, background: c.n === 0 ? fill(2) : `oklch(${0.45 + Math.min(3, c.n) * 0.12} calc(0.13 * var(--cs, 1)) var(--th) / ${0.5 + Math.min(3, c.n) * 0.16})` }} />
              ))}
            </div>
            {topTags.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                {topTags.map(([t, n]) => (
                  <div key={t} style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                    <span style={{ width: 56, flex: 'none', color: ink(2), fontSize: FS.tiny - 1, textAlign: 'right', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}># {t}</span>
                    <div style={{ flex: 1, height: 7, borderRadius: R.pill, background: fill(1), overflow: 'hidden' }}>
                      <div style={{ width: `${(n / maxTag) * 100}%`, height: '100%', borderRadius: R.pill, background: 'linear-gradient(90deg, oklch(0.7 calc(0.13 * var(--cs, 1)) var(--th)), oklch(0.6 calc(0.12 * var(--cs, 1)) var(--th2)))' }} />
                    </div>
                    <span style={{ width: 22, flex: 'none', ...text.num(9), color: ink(3) }}>{n}</span>
                  </div>
                ))}
              </div>
            )}
          </motion.div>
        )
      })()}

      {/* 问便签：跨全部便签问答 */}
      {askOpen && (
        <motion.div variants={fadeScaleIn} initial={false} animate="animate" style={aiPanel}>
          <div style={{ display: 'flex', gap: 6 }}>
            <Input value={askQ} onChange={setAskQ} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void askNotes() }} icon={MessageSquare} placeholder="问你的便签库：我之前关于 X 记了什么？" style={{ flex: 1 }} />
            <Button sm variant="primary" onClick={() => void askNotes()}>问</Button>
          </div>
          {askA && <div className="ai-scroll" style={{ maxHeight: 180, overflowY: 'auto', padding: '9px 11px', ...surface.inset(), fontSize: FS.small, lineHeight: 1.6 }}><Markdown text={askA} /></div>}
        </motion.div>
      )}

      {/* 模板选择 */}
      {tplOpen && (
        <motion.div variants={fadeScaleIn} initial={false} animate="animate" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', padding: SP.sm + 1, ...surface.inset(), borderRadius: R.lg }}>
          {TEMPLATES.map((t) => (
            <div key={t.label} className="hv" onClick={() => useTemplate(t)} style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '6px 11px', borderRadius: R.md, cursor: 'pointer', background: tintSurface(String(colorOf(t.color)), .52), color: ink(1), fontSize: FS.small, fontWeight: 600 }}>
              <span>{t.emoji}</span>{t.label}
            </div>
          ))}
        </motion.div>
      )}

      {/* 双链关系图 */}
      {graphOpen && (
        <motion.div variants={fadeScaleIn} initial={false} animate="animate" style={{ padding: SP.md - 2, ...surface.section() }}>
          {graph.nodes.length ? (
            <svg viewBox="0 0 300 200" style={{ width: '100%', height: 190 }}>
              {(() => {
                const cx = 150, cy = 100, rad = 78
                const pos = new Map(graph.nodes.map((n, i) => {
                  const a = (i / graph.nodes.length) * Math.PI * 2 - Math.PI / 2
                  return [n.id, { x: cx + rad * Math.cos(a), y: cy + rad * Math.sin(a) }]
                }))
                return (
                  <>
                    {graph.edges.map((e, i) => {
                      const a = pos.get(e.from), b = pos.get(e.to)
                      if (!a || !b) return null
                      return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} style={{ stroke: 'oklch(0.6 calc(0.1 * var(--cs, 1)) var(--th) / .35)', strokeWidth: 1 }} />
                    })}
                    {graph.nodes.map((n) => {
                      const pt = pos.get(n.id)!
                      const h = colorOf(n.color)
                      const r = 5 + Math.min(6, n.deg * 1.5)
                      return (
                        <g key={n.id} className="hv" onClick={() => jumpToTitle(n.title)} style={{ cursor: 'pointer' }}>
                          <circle cx={pt.x} cy={pt.y} r={r} style={{ fill: `oklch(0.7 0.13 ${h})` }} />
                          <text x={pt.x} y={pt.y - r - 3} textAnchor="middle" style={{ fill: ink(2), fontSize: 7.5 }}>{n.title.slice(0, 8)}</text>
                        </g>
                      )
                    })}
                  </>
                )
              })()}
            </svg>
          ) : (
            <div style={{ ...text.faint(), padding: '14px 4px', textAlign: 'center', lineHeight: 1.6 }}>还没有双链。在便签正文里用 <code style={{ background: fill(3), padding: '1px 5px', borderRadius: 4 }}>[[另一条便签的标题]]</code> 建立关联，这里会长出关系图。</div>
          )}
        </motion.div>
      )}

      {/* AI 生成面板 */}
      {genOpen && (
        <motion.div variants={fadeScaleIn} initial={false} animate="animate" style={aiPanel}>
          <textarea
            value={genInput}
            onChange={(e) => setGenInput(e.target.value)}
            placeholder={'粘贴任意内容，AI 整理成排版优美的知识便签：\n· 一段文字 / 整篇文章\n· 网页链接（自动抓取正文）\n· 本地 md/txt 直接拖进问答后复制过来\n（Word/PDF 暂不支持解析，可复制其中文字）'}
            rows={4}
            className="ai-scroll"
            style={{ ...inputBase, width: '100%', resize: 'none', lineHeight: 1.55, maxHeight: 120 }}
          />
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Button sm variant="primary" icon={Wand2} onClick={doGenerate} disabled={!genInput.trim() || genBusy}>
              {genBusy ? '整理中…' : '整理成便签'}
            </Button>
            {genMsg && <span style={{ flex: 1, color: genMsg.startsWith('✓') ? accent(0.82, 0.9) : ink(2), fontSize: FS.tiny }}>{genMsg}</span>}
          </div>
        </motion.div>
      )}

      {/* 标签筛选（回收站只保留搜索） */}
      {!showTrash && allTags.length > 0 && (
        <div className="ai-scroll" style={{ display: 'flex', gap: 5, overflowX: 'auto', paddingBottom: 2 }}>
          {allTags.map((t) => (
            <Chip key={t} active={tagFilter === t} onClick={() => setTagFilter(tagFilter === t ? '' : t)} style={{ flex: 'none' }}># {t}</Chip>
          ))}
        </div>
      )}
      {!showTrash && aiIds && <div style={{ color: accentText(0.8, 0.9), fontSize: FS.tiny - 0.5 }}><Sparkles size={10} strokeWidth={2} style={{ display: 'inline', verticalAlign: '-1px', marginRight: 3 }} />AI 找到 {filtered.length} 条相关便签（<span className="hv" style={{ cursor: 'pointer', textDecoration: 'underline' }} onClick={() => setAiIds(null)}>返回全部</span>）</div>}

      {/* 控制条：视图 / 排序 / 收藏 / 颜色 / 随机 / 导出 / 多选 / 回收站 */}
      <div className="noscrollbar notes-control-rail" style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'nowrap', overflowX: 'auto', paddingBottom: 2 }}>
        <Segmented
          options={[
            { key: 'grid', label: '瀑布', icon: LayoutGrid },
            { key: 'list', label: '列表', icon: List },
            { key: 'timeline', label: '时间线', icon: History },
            { key: 'gallery', label: '画廊', icon: Image }
          ]}
          value={layout}
          onChange={(k) => setLayout(k)}
        />
        <select value={sortBy} onChange={(e) => setSortBy(e.target.value as typeof sortBy)} style={{ ...surface.inset(), color: ink(1), fontSize: FS.tiny, padding: '4px 7px', outline: 'none', fontFamily: 'inherit' }}>
          <option value="created">最新创建</option><option value="updated">最近更新</option><option value="title">标题</option>
        </select>
        {!showTrash && (
          <>
            <Chip icon={Star} active={starOnly} onClick={() => setStarOnly((v) => !v)} title="只看收藏">星标 {stats.star || ''}</Chip>
            <Chip icon={Bookmark} active={laterOnly} onClick={() => setLaterOnly((v) => !v)} title="稍后读队列（卡片上点书签图标加入）">稍后读 {p.notes.filter((n) => !n.trashed && n.later).length || ''}</Chip>
            <Chip icon={CalendarDays} active={recentOnly} onClick={() => setRecentOnly((v) => !v)} title="只看近 7 天新增">近7天</Chip>
            <Chip icon={Tag} active={noTagOnly} onClick={() => setNoTagOnly((v) => !v)} title="只看还没打标签的（方便补标签）">无标签</Chip>
            <Chip icon={Dices} onClick={randomWalk} title="随机翻一条旧便签">漫步</Chip>
          </>
        )}
        <Chip icon={ListChecks} active={selectMode} onClick={() => { setSelectMode((v) => !v); setSelected(new Set()) }} title="批量选择">多选</Chip>
        <Chip icon={Download} onClick={() => void exportMd()} title="导出全部为 .md">导出</Chip>
        {trashCount > 0 && <Chip icon={Trash2} active={showTrash} color={sem.danger} onClick={() => setShowTrash((v) => !v)} title="回收站">{trashCount}</Chip>}
      </div>

      {/* 颜色筛选 + 当前库统计：统计不再挤在可横滑的控制条末尾。 */}
      {!showTrash && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {usedColors.map((c) => (
            <span key={c} className="hv" onClick={() => setColorFilter(colorFilter === c ? '' : c)} title={NOTE_COLORS.find((x) => x.key === c)?.label} style={{ width: 16, height: 16, borderRadius: R.pill, cursor: 'pointer', background: `oklch(0.6 0.13 ${colorOf(c)})`, border: colorFilter === c ? '2px solid #fff' : '2px solid transparent', boxShadow: colorFilter === c ? `0 0 0 1px ${ink(3)}` : 'none', boxSizing: 'border-box' }} />
          ))}
          {colorFilter && <span className="hv" onClick={() => setColorFilter('')} style={{ color: ink(3), fontSize: FS.tiny - 0.5, cursor: 'pointer' }}>清除</span>}
          <span style={{ marginLeft: 'auto', ...text.faint(), fontSize: FS.tiny, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{stats.total} 条 · {stats.words > 1000 ? (stats.words / 1000).toFixed(1) + 'k' : stats.words} 字</span>
        </div>
      )}

      {/* 批量操作条 */}
      {selectMode && selected.size > 0 && (
        <motion.div variants={fadeScaleIn} initial={false} animate="animate" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 11px', borderRadius: R.lg, background: semBg(accent(), 0.1), border: `0.5px solid ${accent(0.7, 0.3)}`, flexWrap: 'wrap' }}>
          <span style={{ color: ink(1), fontSize: FS.small, fontWeight: 700 }}>已选 {selected.size}</span>
          <span style={{ flex: 1 }} />
          {!showTrash && (
            <>
              <span style={text.faint()}>改色</span>
              {NOTE_COLORS.map((c) => <span key={c.key} className="hv" onClick={() => { p.onBatchColor([...selected], c.key); setSelectMode(false); setSelected(new Set()) }} style={{ width: 15, height: 15, borderRadius: R.pill, cursor: 'pointer', background: `oklch(0.6 0.13 ${c.h})` }} />)}
            </>
          )}
          <Button sm icon={Download} onClick={() => void exportMd([...selected])}>导出</Button>
          {!showTrash && selected.size >= 2 && <Button sm icon={Merge} onClick={() => void mergeSelected()} title="AI 把选中的几条相似便签合并成一条（原便签保留，不会自动删除）">{mergeBusy ? '合并中…' : 'AI 合并'}</Button>}
          <Button
            sm
            variant="danger"
            icon={Trash2}
            onClick={() => {
              if (!showTrash) { p.onBatchTrash([...selected]); setSelectMode(false); setSelected(new Set()); return }
              if (!batchPurgeArm) { setBatchPurgeArm(true); flash(`再点一次将永久删除选中的 ${selected.size} 条（不可恢复）`); return }
              for (const id of selected) p.onPurge(id)
              setBatchPurgeArm(false); setSelectMode(false); setSelected(new Set()); flash('✓ 已永久删除')
            }}
          >
            {showTrash ? (batchPurgeArm ? '确认永久删除' : '永久删除') : '删除'}
          </Button>
        </motion.div>
      )}
      {showTrash && <div style={{ ...text.dim(), fontSize: FS.tiny }}><Trash2 size={10} strokeWidth={2} style={{ display: 'inline', verticalAlign: '-1px', marginRight: 3, color: ink(3) }} />回收站 · {trashCount} 条（<span className="hv" style={{ cursor: 'pointer', textDecoration: 'underline' }} onClick={() => setShowTrash(false)}>返回便签</span>）</div>}

      {/* 空态：区分"库里真没有" / "回收站空" / "筛选太窄"，并给一键清筛选 */}
      {filtered.length === 0 && (() => {
        const liveCount = p.notes.filter((n) => !n.trashed).length
        const hasFilter = !!(query.trim() || tagFilter || colorFilter || starOnly || recentOnly || noTagOnly || laterOnly || aiIds)
        const searchingTrash = showTrash && !!query.trim()
        const title = showTrash ? (searchingTrash ? '回收站没有匹配的便签' : '回收站是空的') : liveCount === 0 ? '还没有便签' : '没有匹配的便签'
        const desc = showTrash
          ? searchingTrash ? '换个关键词，或清除搜索查看全部回收站便签。' : '删除的便签会先来这里，可随时恢复。'
          : liveCount === 0
            ? '点「生成」丢一篇文章/链接给 AI，每天积累一点碎片化知识'
            : aiIds ? 'AI 没找到相关的便签，换个说法再搜一次。' : hasFilter ? '当前筛选条件太窄，清空后看看全部便签。' : '换个视图或排序试试。'
        const clear = (): void => {
          setQuery(''); setAiIds(null); setTagFilter(''); setColorFilter(''); setStarOnly(false)
          setRecentOnly(false); setNoTagOnly(false); setLaterOnly(false)
        }
        return (
          <EmptyState
            icon={showTrash ? Trash2 : liveCount === 0 ? StickyNoteIco : Search}
            title={title}
            desc={desc}
            action={searchingTrash
              ? <Button sm onClick={() => { setQuery(''); setAiIds(null) }}>清除搜索</Button>
              : !showTrash && liveCount > 0 && hasFilter ? <Button sm onClick={clear}>清空筛选</Button> : undefined}
          />
        )
      })()}

      {/* 瀑布流双栏 / 列表·时间线单栏 / 画廊双栏 */}
      <div className="notes-grid" style={{ columnCount: layout === 'list' || layout === 'timeline' ? 1 : 2, columnGap: 9 }}>
        {filtered.slice(0, visibleCount).map((n, idx) => {
          const h = colorOf(n.color)
          const editing = editId === n.id && draft
          // 时间线形态：日期变化处插分组头
          const dayHead = layout === 'timeline' && !showTrash && (idx === 0 || dayKey(filtered[idx - 1].createdAt) !== dayKey(n.createdAt))
            ? <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 2px 4px' }}><span style={{ ...text.overline(), color: accentText(0.8, 0.9) }}>{dayLabel(n.createdAt)}</span><span style={{ flex: 1, height: 0.5, background: hairline(0.08) }} /></div>
            : null
          if (editing) {
            return (
              <motion.div key={n.id} variants={fadeScaleIn} initial={false} animate="animate" style={{ ...cardStyle(h), boxShadow: `0 0 0 1.5px oklch(0.75 0.13 ${h} / .7)` }}>
                <div style={{ display: 'flex', gap: 5 }}>
                  <input value={draft.emoji} onChange={(e) => setDraft((d) => d && { ...d, emoji: e.target.value })} style={{ ...inputBase, width: 38, textAlign: 'center', padding: '5px 2px' }} />
                  <input value={draft.title} onChange={(e) => setDraft((d) => d && { ...d, title: e.target.value })} placeholder="标题" style={{ ...inputBase, flex: 1, fontWeight: 700 }} />
                </div>
                {/* 富文本工具栏：点按钮即可排版，无需手写 Markdown */}
                <div style={{ display: 'flex', gap: 3, flexWrap: 'wrap' }}>
                  {([
                    [Bold, '加粗', (): void => wrapSel('**', '**')],
                    [Heading2, '小标题', (): void => insertLine('## 小标题')],
                    [List, '要点列表', (): void => insertLine('- 要点')],
                    [Quote, '引用', (): void => insertLine('> 引用一句话')],
                    [Code, '代码', (): void => wrapSel('`', '`', 'code')],
                    [SquareCode, '代码块', (): void => insertLine('```\n代码\n```')],
                    [Link2, '链接', (): void => wrapSel('[', '](https://)', '链接文字')],
                    [Braces, '双链到另一条便签', (): void => wrapSel('[[', ']]', '便签标题')],
                    [Image, '插入图片', pickImage],
                    [Calendar, '插入今天日期', (): void => { const d = new Date(); insertLine(`**${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}**`) }]
                  ] as [LucideIcon, string, () => void][]).map(([Icon, title, fn]) => (
                    <IconButton key={title} icon={Icon} title={title} onClick={fn} size={24} color={ink(1)} />
                  ))}
                  <span style={{ flex: 1 }} />
                  <div className="hv" title="预览排版效果" onClick={() => setPreview((v) => !v)} style={{ height: 22, padding: '0 9px', borderRadius: R.sm, display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer', background: preview ? `oklch(0.45 0.1 ${h} / .5)` : fill(3), color: ink(1), fontSize: FS.tiny - 0.5, fontWeight: 700 }}>
                    {preview ? <Pencil size={10} strokeWidth={2} /> : <Eye size={10} strokeWidth={2} />}{preview ? '编辑' : '预览'}
                  </div>
                </div>
                {preview ? (
                  <div className="ai-scroll" style={{ maxHeight: 220, overflowY: 'auto', padding: '8px 9px', ...surface.inset() }}>
                    <Markdown text={draft.md} />
                  </div>
                ) : (
                  <textarea ref={taRef} value={draft.md} onChange={(e) => setDraft((d) => d && { ...d, md: e.target.value })} onKeyDown={(e) => { if (e.nativeEvent.isComposing || e.keyCode === 229) return; if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); saveEdit() } else if (e.key === 'Escape') { e.stopPropagation(); if (!escArmed) { setEscArmed(true); flash('再按一次 Esc 放弃修改（或点保存）'); return } cancelEdit() } }} placeholder="正文…（Ctrl+Enter 保存 · Esc 两次取消）" rows={8} className="ai-scroll" style={{ ...inputBase, width: '100%', resize: 'none', lineHeight: 1.55, fontFamily: "ui-monospace,'Cascadia Code',monospace", fontSize: FS.tiny, maxHeight: 220 }} />
                )}
                <input value={tagText} onChange={(e) => setTagText(e.target.value)} onBlur={() => setDraft((d) => d && { ...d, tags: [...new Set(tagText.split(/[\s,，、]+/).filter(Boolean))].slice(0, 4) })} placeholder="标签（空格分隔，最多 4 个）" style={{ ...inputBase, fontSize: FS.tiny }} />
                {/* 配色盘 */}
                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                  {NOTE_COLORS.map((c) => (
                    <div key={c.key} title={c.label} className="hv" onClick={() => setDraft((d) => d && { ...d, color: c.key })} style={{ width: 17, height: 17, borderRadius: R.pill, cursor: 'pointer', background: `oklch(0.6 0.13 ${c.h})`, border: draft.color === c.key ? '2px solid #fff' : '2px solid transparent', boxShadow: draft.color === c.key ? `0 0 0 1px ${ink(3)}` : 'none', boxSizing: 'border-box' }} />
                  ))}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <Button sm variant="primary" icon={Check} onClick={saveEdit} style={{ flex: 1 }}>保存</Button>
                  <Button sm onClick={cancelEdit}>取消</Button>
                </div>
              </motion.div>
            )
          }
          const sel = selected.has(n.id)
          const tasks = extractTasks(n.md)
          const cover = layout === 'gallery' ? firstImage(n.md) : null
          return (
            <motion.div key={n.id} variants={fadeScaleIn} initial={false} animate="animate" style={{ breakInside: 'avoid' }}>
            {dayHead}
            <div id={'note-' + n.id} className="ai-card" tabIndex={0} role="group" aria-label={`便签：${n.title}`} onClick={selectMode ? () => toggleSel(n.id) : () => openRead(n)} onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (selectMode) toggleSel(n.id); else openRead(n) } }} style={{ ...cardStyle(h, n.pinned), cursor: 'pointer', ...(sel ? { boxShadow: `0 0 0 1.5px oklch(0.85 0.14 ${h}), 0 0 0 4px oklch(0.82 0.14 ${h} / .3)` } : focusId === n.id ? { boxShadow: `0 0 0 1.5px oklch(0.82 0.14 ${h} / .9), 0 0 0 4px oklch(0.8 0.14 ${h} / .28)` } : {}) }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 7 }}>
                {selectMode && <span style={{ flex: 'none', width: 15, height: 15, borderRadius: 5, border: `1.5px solid oklch(0.7 0.1 ${h} / .6)`, background: sel ? `oklch(0.7 0.13 ${h})` : 'transparent', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', marginTop: 2 }}>{sel && <Check size={9} strokeWidth={3.5} />}</span>}
                <span style={{ fontSize: 15, lineHeight: 1.2 }}>{n.emoji}</span>
                <span style={{ flex: 1, color: ink(1), fontSize: FS.body - 0.5, fontWeight: 700, lineHeight: 1.35 }}>{n.pinned && <Pin size={10} strokeWidth={2.25} style={{ display: 'inline', verticalAlign: '-1px', marginRight: 3, color: hueAccent(String(h)) }} />}{n.title}</span>
                {!showTrash && <span className="hv" title={n.starred ? '取消收藏' : '收藏'} onClick={(e) => { e.stopPropagation(); p.onStar(n.id) }} style={{ flex: 'none', cursor: 'pointer', color: n.starred ? sem.warn : ink(4), display: 'inline-flex', marginTop: 1 }}><Star size={12.5} strokeWidth={2} fill={n.starred ? sem.warn : 'none'} /></span>}
              </div>
              {(layout === 'grid' || layout === 'timeline') && (
                <div style={{ fontSize: FS.small }}>
                  <Collapsible collapsedHeight={110}>
                    <Markdown text={!showTrash && tasks.length > 0 ? withoutTaskLines(n.md) : n.md} onWikiLink={jumpToTitle} />
                  </Collapsible>
                </div>
              )}
              {layout === 'list' && <div style={{ color: ink(2), fontSize: FS.tiny, lineHeight: 1.5, overflow: 'hidden', textOverflow: 'ellipsis', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' } as React.CSSProperties}>{n.md.replace(/[#*`>[\]!-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)}</div>}
              {layout === 'gallery' && cover && (
                <img src={cover} alt="" onClick={(e) => { e.stopPropagation(); openRead(n) }} style={{ width: '100%', maxHeight: 180, objectFit: 'cover', borderRadius: R.sm, cursor: 'zoom-in', border: `0.5px solid ${hairline(0.1)}` }} />
              )}
              {/* 卡上任务直接勾选（便签即轻待办） */}
              {!showTrash && layout !== 'gallery' && tasks.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3, padding: '6px 8px', borderRadius: R.sm, background: fill(2) }} onClick={(e) => e.stopPropagation()}>
                  {tasks.slice(0, 4).map((t) => (
                    <div key={t.line} className="hv" onClick={() => toggleTask(n, t.line)} style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                      <span style={{ flex: 'none', width: 12, height: 12, borderRadius: 4, border: `1.5px solid oklch(0.7 0.1 ${h} / .6)`, background: t.done ? `oklch(0.7 0.13 ${h})` : 'transparent', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{t.done && <Check size={8} strokeWidth={3.5} />}</span>
                      <span style={{ flex: 1, minWidth: 0, color: t.done ? ink(4) : ink(1), fontSize: FS.tiny - 0.5, textDecoration: t.done ? 'line-through' : 'none', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.text}</span>
                    </div>
                  ))}
                  <span style={{ color: ink(4), fontSize: 8.5 }}><Check size={8} strokeWidth={2.5} style={{ display: 'inline', verticalAlign: '-0.5px', marginRight: 2 }} />{tasks.filter((t) => t.done).length}/{tasks.length}{tasks.length > 4 ? ` · 展开看全部` : ''}</span>
                </div>
              )}
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                {n.tags.map((t) => (
                  <span key={t} onClick={(e) => { e.stopPropagation(); setTagFilter(tagFilter === t ? '' : t) }} style={chip(h)}># {t}</span>
                ))}
                <span style={{ marginLeft: 'auto', color: ink(4), fontSize: 10 }}>{noteTextLength(n.md)} 字 · {dayLabel(sortBy === 'updated' ? n.updatedAt : n.createdAt)}</span>
              </div>
              {/* 操作条固定在卡片底部：默认透明但保留高度，悬停只改透明度，不撑高卡片、不触发瀑布流重排 */}
              <div className="row-acts" style={{ gap: 8, justifyContent: 'safe flex-end', alignItems: 'center', flexWrap: 'nowrap', overflowX: 'auto', overflowY: 'hidden' }} onClick={(e) => e.stopPropagation()}>
                {showTrash ? (
                  <>
                    <Act icon={Undo2} title="恢复" onClick={() => p.onRestore(n.id)} color={sem.calm} />
                    <Act
                      icon={Trash2}
                      title={purgeArmId === n.id ? '再点一次彻底删除（不可恢复）' : '彻底删除（需二次确认）'}
                      onClick={() => {
                        if (n.locked) { flash('便签已锁定，先解锁再删除'); return }
                        if (purgeArmId === n.id) { p.onPurge(n.id); setPurgeArmId(null) }
                        else { setPurgeArmId(n.id); flash('再点一次垃圾桶才会彻底删除') }
                      }}
                      color={purgeArmId === n.id ? semBg(sem.danger, 1) : semBg(sem.danger, 0.85)}
                    />
                  </>
                ) : (
                  <>
                    {(() => { const bl = graph.edges.filter((e) => e.to === n.id).length; return bl > 0 ? <span title={`被 ${bl} 条便签引用（[[双链]]）`} style={{ marginRight: 'auto', fontSize: 9, color: `oklch(0.75 0.09 ${h} / .8)` }}>← {bl} 引用</span> : null })()}
                    <Act icon={Sparkles} title="AI 增强（摘要/标签/润色/翻译/行动项…）" onClick={() => setAiMenuId(aiMenuId === n.id ? null : n.id)} color={`oklch(0.85 0.12 ${h})`} busy={noteAiBusy.startsWith(n.id + ':')} />
                    <Act icon={Plus} title="灵感追加（可 AI 增强）" onClick={() => { setAppendId(appendId === n.id ? null : n.id); setAppendText('') }} color={appendId === n.id ? `oklch(0.88 0.13 ${h})` : undefined} />
                    <Act icon={Bookmark} title={n.later ? '移出稍后读' : '加入稍后读队列'} onClick={() => p.onUpdate({ ...n, later: !n.later })} color={n.later ? sem.run : ink(4)} />
                    <Act icon={Eye} title="阅读模式（大屏浮层）" onClick={() => openRead(n)} />
                    <Act icon={Image} title="金句海报（6 种风格）" onClick={() => void makePoster(n)} color={`oklch(0.84 0.12 ${h})`} />
                    <Act icon={Pin} title={n.pinned ? '取消置顶' : '置顶'} onClick={() => p.onTogglePin(n.id)} />
                    <Act icon={Pencil} title={n.locked ? '已锁定：点击解锁' : '编辑'} onClick={() => { if (n.locked) { flash('便签已锁定，先用锁定图标解锁'); return } startEdit(n) }} color={n.locked ? ink(4) : undefined} />
                    <Act icon={Expand} title={n.locked ? '已锁定：先解锁再打开工作台' : '在 Markdown 工作台里打开'} onClick={() => { if (n.locked) { flash('便签已锁定，先用锁定图标解锁'); return } p.onOpenStudio(n) }} />
                    <Act icon={PictureInPicture2} title="钉到桌面（浮贴）" onClick={() => p.onPinDesktop(n)} />
                    <Act icon={ClipboardType} title="复制富文本" onClick={() => copyRich(n)} color={accentText(0.8, 0.85)} />
                    <Act icon={FileCode} title="复制 Markdown 源码" onClick={() => copyMd(n)} />
                    <Act icon={Download} title="导出为 .md 文件" onClick={() => void exportOne(n)} />
                    <Act icon={Copy} title="创建副本" onClick={() => duplicate(n)} />
                    <Act icon={n.locked ? Lock : LockOpen} title={n.locked ? '解锁' : '锁定（防误编辑/误删）'} onClick={() => toggleLock(n)} color={n.locked ? sem.warn : ink(3)} />
                    <Act icon={Trash2} title={n.locked ? '已锁定，先解锁' : '移入回收站'} onClick={() => { if (n.locked) { flash('便签已锁定，先解锁再删'); return } p.onDelete(n.id) }} color={n.locked ? ink(4) : semBg(sem.danger, 0.8)} />
                  </>
                )}
              </div>
              {/* AI 增强菜单 */}
              {aiMenuId === n.id && !showTrash && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 4, padding: 7, borderRadius: R.md, background: fill(3) }} onClick={(e) => e.stopPropagation()}>
                  {NOTE_AI.map((a) => (
                    <div key={a.key} className="hv" title={a.hint} onClick={() => void runNoteAi(n, a.key)} style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '4px 6px', borderRadius: R.sm, cursor: 'pointer', background: fill(1), color: ink(1), fontSize: FS.tiny - 1, fontWeight: 600 }}>
                      <a.Icon size={11} strokeWidth={1.9} style={{ flex: 'none', color: hueAccent(String(h), .1, .85) }} />{a.label}
                    </div>
                  ))}
                </div>
              )}
              {/* 灵感追加：直接追加 or AI 增强追加 */}
              {appendId === n.id && !showTrash && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5, padding: 7, borderRadius: R.md, background: fill(3) }} onClick={(e) => e.stopPropagation()}>
                  <textarea
                    autoFocus
                    value={appendText}
                    onChange={(e) => setAppendText(e.target.value)}
                    onKeyDown={(e) => { if (e.nativeEvent.isComposing || e.keyCode === 229) return; if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); appendRaw(n) } else if (e.key === 'Escape') { e.stopPropagation(); setAppendId(null) } }}
                    placeholder="补一条新灵感…（Ctrl+Enter 直接追加 · Esc 取消）"
                    rows={2}
                    className="ai-scroll"
                    style={{ ...inputBase, width: '100%', resize: 'none', fontSize: FS.tiny, lineHeight: 1.5, maxHeight: 90 }}
                  />
                  <div style={{ display: 'flex', gap: 5 }}>
                    <Button sm icon={Plus} onClick={() => appendRaw(n)} style={{ flex: 1 }}>直接追加</Button>
                    <Button sm variant="primary" icon={Sparkles} onClick={() => void appendAi(n)} style={{ flex: 1 }}>{appendBusy ? '增强中…' : 'AI 增强追加'}</Button>
                  </div>
                </div>
              )}
            </div>
            </motion.div>
          )
        })}
      </div>

      {filtered.length > visibleCount && (
        <Button sm onClick={() => setVisibleCount((v) => v + 120)} style={{ alignSelf: 'center' }}>
          显示更多（还有 {filtered.length - visibleCount} 条）
        </Button>
      )}

      {/* 阅读模式浮层：大屏舒适排版（data-solid 保证命中检测放行点击） */}
      {readNote && toBody(
        <motion.div data-solid onMouseDown={closeRead} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.15 }} style={{ position: 'fixed', inset: 0, zIndex: 230, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'oklch(var(--overlay-mask-l) 0.02 var(--ths) / .6)', backdropFilter: 'blur(5px)', ...notePaperVars }}>
          {(() => {
            const rp = notePaper
            const rBg = rp.bg || `linear-gradient(165deg, ${tintSurface(String(colorOf(readNote.color)), .82)}, oklch(var(--overlay-l) var(--surface-c) var(--ths) / .98))`
            const rTitle = rp.light ? '#141414' : ink(1)
            const rSub = rp.light ? 'rgba(0,0,0,.48)' : ink(3)
            return (
          <motion.div onMouseDown={(e) => e.stopPropagation()} variants={overlayPop} initial="initial" animate="animate" style={{ width: 'min(680px, 88vw)', maxHeight: '82vh', display: 'flex', flexDirection: 'column', borderRadius: R.overlay, overflow: 'hidden', ...surface.overlay(), background: rBg, border: `0.5px solid ${hairline(rp.light ? .16 : .14)}` }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '13px 18px', borderBottom: `0.5px solid ${rp.light ? 'rgba(0,0,0,.1)' : hairline(0.09)}` }}>
              <span style={{ fontSize: 19 }}>{readNote.emoji}</span>
              <span style={{ flex: 1, ...text.title(), fontWeight: 800, color: rTitle, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{readNote.title}</span>
              <span style={{ color: rSub, fontSize: FS.tiny - 1, flex: 'none' }}>{noteTextLength(readNote.md)} 字 · {dayLabel(readNote.createdAt)}</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, flex: 'none' }}>
                {READ_OVERLAY_PAPERS.map((pp) => (
                  <button key={pp.id} type="button" title={pp.label} aria-label={`阅读纸张 ${pp.label}`} onClick={() => setReadPaper(pp.id)}
                    style={{ width: 15, height: 15, padding: 0, borderRadius: 999, cursor: 'pointer', border: readPaper === pp.id ? `2px solid ${accentText(0.9)}` : `1px solid ${rp.light ? 'rgba(0,0,0,.22)' : hairline(0.26)}`, background: pp.bg || `linear-gradient(135deg, oklch(0.62 0.12 ${colorOf(readNote.color)}), #1a1d24)` }} />
                ))}
              </div>
              <Act icon={Pencil} title="编辑" onClick={() => { if (readNote.locked) { flash('便签已锁定，先解锁再编辑'); return } closeRead(); startEdit(readNote) }} color={rTitle} />
              <Act icon={X} title="关闭" onClick={closeRead} color={rSub} />
            </div>
            <div
              ref={readBodyRef}
              className="ai-scroll"
              onMouseUp={(e) => {
                const sel = window.getSelection()
                const text = sel?.toString().trim() || ''
                if (text.length >= 2 && sel?.anchorNode && e.currentTarget.contains(sel.anchorNode)) setReadSel({ text, x: e.clientX, y: e.clientY })
                else setReadSel(null)
              }}
              onContextMenu={(e) => {
                // Electron 无原生右键菜单：保留当前选区，弹出阅读/批注工具条
                e.preventDefault()
                const text = window.getSelection()?.toString().trim() || ''
                setReadSel({ text, x: e.clientX, y: e.clientY })
              }}
              style={{ flex: 1, overflowY: 'auto', padding: '18px 26px 26px', fontSize: FS.subtitle, lineHeight: 1.75, userSelect: 'text', WebkitUserSelect: 'text', cursor: 'text' }}
            >
              <Markdown text={readNote.md} reader light={rp.light} onWikiLink={(t) => { closeRead(); jumpToTitle(t) }} />
              {readNote.tags.length > 0 && (
                <div style={{ display: 'flex', gap: 6, marginTop: 16 }}>
                  {readNote.tags.map((t) => <span key={t} style={chip(colorOf(readNote.color))}># {t}</span>)}
                </div>
              )}
            </div>
            {readAiOut && readAiOut.noteId === readNote.id && (
              <div style={{ flex: 'none', maxHeight: '42%', overflowY: 'auto', padding: '12px 18px 14px', borderTop: `0.5px solid ${hairline(0.14)}`, background: fill(1) }} className="ai-scroll">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                  <span style={{ ...text.overline(), flex: 1 }}>{readAiOut.title}</span>
                  <Button sm variant="primary" onClick={insertReadAi}>插入文末</Button>
                  <Button sm variant="ghost" onClick={saveReadAi}>存为新便签</Button>
                  <Button sm variant="ghost" onClick={() => { void navigator.clipboard?.writeText(readAiOut.md).catch(() => {}) }}>复制</Button>
                  <Act icon={X} title="关闭结果" onClick={() => setReadAiOut(null)} color={ink(3)} />
                </div>
                <Markdown text={readAiOut.md} reader light={notePaper.light} />
              </div>
            )}
          </motion.div>
            )
          })()}
          {readSel && (
            <div
              data-solid
              onMouseDown={(e) => e.stopPropagation()}
              style={{
                position: 'fixed', zIndex: 240,
                left: Math.max(8, Math.min(readSel.x, window.innerWidth - 360)),
                top: Math.max(8, Math.min(readSel.y + 12, window.innerHeight - 56)),
                display: 'flex', alignItems: 'center', gap: 4, padding: 5,
                borderRadius: R.md,
                // 浅色纸下工具条可能浮在深色遮罩上：必须用不透明的浅色底，否则深墨按钮贴在深底上看不见
                background: notePaper.light ? '#fbfaf6' : fill(4),
                border: `0.5px solid ${notePaper.light ? 'rgba(0,0,0,.12)' : hairline(0.18)}`,
                boxShadow: notePaper.light ? '0 10px 28px rgba(0,0,0,.2)' : '0 10px 28px rgba(0,0,0,.42)'
              }}
            >
              {readSel.text && <Button sm variant="ghost" onClick={() => { void navigator.clipboard?.writeText(readSel.text).then(() => flash('✓ 已复制选区')).catch(() => flash('复制失败')); setReadSel(null) }}>复制</Button>}
              <Button sm variant="ghost" onClick={() => { window.getSelection()?.selectAllChildren(readBodyRef.current!); setReadSel({ ...readSel, text: readNote.md }) }}>全选</Button>
              {readSel.text && <Button sm variant="ghost" onClick={() => void readAi('annotate')}>{readAiBusy === 'annotate' ? '批注中…' : 'AI 批注'}</Button>}
              <Button sm variant="ghost" onClick={() => void readAi('summary')}>{readAiBusy === 'summary' ? '总结中…' : 'AI 总结'}</Button>
              <Button sm variant="ghost" onClick={() => void readAi('quotes')}>{readAiBusy === 'quotes' ? '提炼中…' : '提炼金句'}</Button>
              <Act icon={X} title="关闭" onClick={() => setReadSel(null)} color={ink(3)} />
            </div>
          )}
        </motion.div>
      )}

      {/* 闪卡复习：正面标题、点击翻面看正文（把便签当记忆卡） */}
      {flashOpen && toBody((() => {
        const pool = p.notes.filter((n) => !n.trashed)
        if (!pool.length) return null
        const n = pool[flashIdx % pool.length]; const h = colorOf(n.color)
        return (
          <motion.div data-solid onMouseDown={() => setFlashOpen(false)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.15 }} style={{ position: 'fixed', inset: 0, zIndex: 230, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 14, background: 'oklch(var(--overlay-mask-l) 0.02 var(--ths) / .7)', backdropFilter: 'blur(6px)' }}>
            <motion.div onMouseDown={(e) => e.stopPropagation()} onClick={() => setFlashBack((v) => !v)} variants={overlayPop} initial="initial" animate="animate" style={{ width: 'min(520px, 86vw)', minHeight: 300, maxHeight: '62vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', justifyContent: flashBack ? 'flex-start' : 'center', gap: 12, padding: '30px 28px', borderRadius: R.overlay, cursor: 'pointer', ...surface.overlay(), background: `linear-gradient(165deg, ${tintSurface(String(h), .88, true)}, oklch(var(--overlay-l) var(--surface-c) var(--ths) / .98))`, border: `0.5px solid ${hairline(.16)}` }} className="ai-scroll">
              {!flashBack ? (
                <div style={{ textAlign: 'center' }}>
                  <div style={{ fontSize: 34 }}>{n.emoji}</div>
                  <div style={{ color: ink(1), fontSize: 20, fontWeight: 800, marginTop: 12 }}>{n.title}</div>
                  <div style={{ ...text.faint(), marginTop: 18 }}>点击卡片翻面 →</div>
                </div>
              ) : (
                <div style={{ fontSize: FS.subtitle - 0.5, lineHeight: 1.7 }}><Markdown text={n.md} reader /></div>
              )}
            </motion.div>
            <div onMouseDown={(e) => e.stopPropagation()} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <IconButton icon={ChevronLeft} size={30} color={ink(1)} onClick={() => { setFlashIdx((i) => (i - 1 + pool.length) % pool.length); setFlashBack(false) }} />
              <span style={{ ...text.num(FS.small), color: ink(2) }}>{(flashIdx % pool.length) + 1} / {pool.length}</span>
              <IconButton icon={ChevronRight} size={30} color={ink(1)} onClick={() => { setFlashIdx((i) => (i + 1) % pool.length); setFlashBack(false) }} />
              <IconButton icon={Shuffle} size={30} color={ink(1)} title="随机" onClick={() => { setFlashIdx(Math.floor(Math.random() * pool.length)); setFlashBack(false) }} />
              <Button sm onClick={() => setFlashOpen(false)} icon={X}>退出</Button>
            </div>
          </motion.div>
        )
      })())}

      {/* 放映：全屏轮播浏览便签（8s 自动翻页） */}
      {showOpen && toBody((() => {
        const pool = filtered.length ? filtered : p.notes.filter((n) => !n.trashed)
        if (!pool.length) return null
        const n = pool[showIdx % pool.length]; const h = colorOf(n.color)
        return (
          <motion.div data-solid initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.2 }} style={{ position: 'fixed', inset: 0, zIndex: 240, display: 'flex', flexDirection: 'column', backgroundColor: 'oklch(0.06 0.02 var(--ths))', background: `radial-gradient(120% 90% at 50% 0%, oklch(0.28 0.06 ${h} / .85), oklch(0.06 0.02 var(--ths)) 70%)`, ...({ '--ink-l': '.96', '--line-l': '.96', '--fill-l': '.96', '--inset-l': '.1', '--accent-text-max-l': '1', '--sem-text-max-l': '1' } as React.CSSProperties) }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 20px' }}>
              <span style={{ ...text.num(FS.small), color: solidInk(.72) }}>{(showIdx % pool.length) + 1} / {pool.length}</span>
              <Button sm icon={showAuto ? Pause : Play} onClick={() => setShowAuto((v) => !v)} style={showAuto ? { color: sem.calm } : undefined}>{showAuto ? '暂停' : '自动'}</Button>
              <span style={{ flex: 1 }} />
              <Button sm icon={X} onClick={() => setShowOpen(false)}>退出放映</Button>
            </div>
            <div className="ai-scroll" style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-start', padding: '10px 8vw 40px' }}>
              <motion.div key={showIdx} variants={fadeScaleIn} initial="initial" animate="animate" style={{ maxWidth: 760, width: '100%', margin: 'auto 0' }}>
                <div style={{ fontSize: 42, textAlign: 'center' }}>{n.emoji}</div>
                <div style={{ color: solidInk(), fontSize: 30, fontWeight: 900, textAlign: 'center', margin: '10px 0 26px', lineHeight: 1.3 }}>{n.title}</div>
                <div style={{ fontSize: 16, lineHeight: 1.85 }}><Markdown text={n.md} reader onWikiLink={(t) => { setShowOpen(false); jumpToTitle(t) }} /></div>
              </motion.div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 22, padding: '10px 0 20px' }}>
              <IconButton icon={ChevronLeft} size={34} color={solidInk()} onClick={() => { setShowIdx((i) => (i - 1 + pool.length) % pool.length); setShowTick((t) => t + 1) }} />
              <IconButton icon={ChevronRight} size={34} color={solidInk()} onClick={() => { setShowIdx((i) => (i + 1) % pool.length); setShowTick((t) => t + 1) }} />
            </div>
          </motion.div>
        )
      })())}

      {/* 金句海报工坊：左侧粘贴/编辑 + 分页列表，右侧预览 + 风格 + 保存全部 */}
      {poster && toBody(
        <motion.div data-solid onMouseDown={() => setPoster(null)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.15 }} style={{ position: 'fixed', inset: 0, zIndex: 232, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'oklch(var(--overlay-mask-l) 0.02 var(--ths) / .7)', backdropFilter: 'blur(6px)' }}>
          <motion.div onMouseDown={(e) => e.stopPropagation()} variants={overlayPop} initial="initial" animate="animate" style={{ width: 'min(1080px, 95vw)', maxHeight: '88vh', display: 'flex', gap: 14, padding: 14, borderRadius: R.overlay, ...surface.overlay() }}>
            <div style={{ width: 300, flex: 'none', display: 'flex', flexDirection: 'column', gap: 8, minHeight: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Image size={14} strokeWidth={2} style={{ color: accentText() }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ ...text.subtitle(), fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{poster.title}</div>
                  <div style={{ ...text.faint(), fontSize: 9.5 }}>{poster.items.length} 张 · 每张一句话</div>
                </div>
                <Act icon={X} title="关闭" onClick={() => setPoster(null)} color={ink(3)} />
              </div>
              <textarea value={posterDraft} onChange={(e) => setPosterDraft(e.target.value)} placeholder="粘贴或手写文字… 空行分段，自动拆成多张" className="ai-scroll" style={{ flex: 1, minHeight: 150, resize: 'none', ...surface.inset(), padding: '9px 10px', color: ink(1), fontSize: 12, lineHeight: 1.7, border: 'none', outline: 'none', fontFamily: 'inherit' }} />
              <Button sm variant="primary" icon={Wand2} onClick={applyPosterDraft}>生成 / 更新分页</Button>
              <div className="ai-scroll" style={{ maxHeight: 210, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
                {poster.items.map((it, i) => (
                  <button key={i} type="button" onClick={() => setPosterIdx(i)} style={{ textAlign: 'left', padding: '6px 8px', borderRadius: R.sm, border: posterIdx === i ? `0.5px solid ${accent(0.7, 0.4)}` : 'none', background: posterIdx === i ? semBg(accent(), 0.18) : fill(2), color: ink(1), fontSize: 10.5, cursor: 'pointer', fontFamily: 'inherit', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{String(i + 1).padStart(2, '0')} · {it.split(String.fromCharCode(10)).join(' / ').slice(0, 18)}</button>
                ))}
              </div>
            </div>
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
              {posterUrl
                ? <img src={posterUrl} alt="金句海报" style={{ maxWidth: 'min(560px, 58vw)', maxHeight: '54vh', borderRadius: R.lg, boxShadow: '0 16px 50px rgba(0,0,0,.5)' }} />
                : <div style={{ flex: 1, display: 'grid', placeItems: 'center', color: ink(3), fontSize: 11 }}>在左侧粘贴文字，点「生成 / 更新分页」</div>}
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', justifyContent: 'center', maxWidth: 'min(720px, 90vw)' }}>
                <span style={{ ...text.overline(), fontSize: 9, marginRight: 3 }}>风格</span>
                {POSTER_STYLES.map((ps) => (
                  <Chip key={ps.id} active={posterStyle === ps.id} title={ps.hint} onClick={() => setPosterStyle(ps.id)} style={{ fontSize: 10 }}>{ps.label}</Chip>
                ))}
                <span style={{ width: 1, height: 16, background: hairline(0.18), margin: '0 5px' }} />
                <Chip active={!posterTall} onClick={() => setPosterTall(false)} style={{ fontSize: 10 }}>横版 3:2</Chip>
                <Chip active={posterTall} onClick={() => setPosterTall(true)} style={{ fontSize: 10 }}>竖版 3:4</Chip>
              </div>
              {posterFontWarn && <div style={{ fontSize: 9.5, color: sem.warn }}>⚠ 内置字体未加载，导出将使用系统字体</div>}
              <div style={{ display: 'flex', gap: 10 }}>
                <Button icon={Copy} disabled={!posterUrl} onClick={() => { void island.copyImage(posterUrl).then((r) => flash(r.ok ? '✓ 当前海报已复制' : `复制失败：${r.error || '未知错误'}`)).catch(() => flash('复制失败')) }}>复制当前</Button>
                <Button variant="primary" icon={Save} disabled={!posterUrl} onClick={() => { void island.saveImageQuick(posterUrl, `金句_${(poster.title || '自由海报').slice(0, 10)}_${posterIdx + 1}`, 'png').then((r) => flash(r.ok ? '✓ 当前海报已保存' : `保存失败：${r.error || '未知错误'}`)).catch(() => flash('保存失败')) }}>保存当前</Button>
                <Button icon={Download} disabled={!poster.items.length} onClick={() => void saveAllPosters()}>保存全部</Button>
                <Button onClick={() => setPoster(null)}>关闭</Button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </div>
  )
}
