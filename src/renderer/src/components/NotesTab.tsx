// 灵感便签：AI 把文章/网页/段落整理成排版优美的知识卡片（自动配色+标签），
// 支持手动新建/编辑（Markdown）、按标签/日期筛选、AI 语义搜索。瀑布流双栏布局。

import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { motion } from 'framer-motion'
import {
  BarChart3, Bookmark, Bold, Braces, Calendar, CalendarDays, CalendarRange, Check, ChevronLeft,
  ChevronRight, ClipboardType, Code, Combine, Copy, CornerDownRight, Dices, Download, Expand, Eye,
  FileCode, FileText, Heading2, HeartPulse, History, Image, Inbox, Languages, Layers, LayoutGrid,
  LayoutTemplate, Library, Lightbulb, Link, Link2, List, ListChecks, Lock, LockOpen, Merge,
  MessageSquare, MonitorPlay, Network, NotebookPen, Pause, Pencil, PictureInPicture2, Pin, Play,
  Plus, Quote, Save, Search, Settings2, Shuffle, SlidersHorizontal, Sparkles, Sprout, SquareCode, Star, StickyNote as StickyNoteIco,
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
import { escHtml, parseImageTarget, safeUrl } from '../logic/mdHtml'
import { blockText, parseDoc, softJoin } from '../logic/docModel'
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
  onAdd: () => StickyNote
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
  onAI: (system: string, user: string) => Promise<{ ok: boolean; text?: string; error?: string; truncated?: boolean }>
  /** 全屏浮层（阅读/闪卡/放映/海报）打开状态：用于保持窗口可点击，避免岛收起后浮层"看得见点不到" */
  onOverlayChange?: (open: boolean) => void
  /** 模型是否就绪：未配置时不要给「AI 美化排版」主按钮，避免点了才报 Base URL 无效 */
  llmReady?: boolean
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
/** 草稿缓存键：编辑中的长文每隔 0.8s 落 localStorage，应用崩溃/直接退出也能恢复 */
const noteDraftKey = (id: number): string => `aiisland.noteDraft.${id}`
const clearNoteDraft = (id: number): void => { try { localStorage.removeItem(noteDraftKey(id)) } catch { /* 隐私模式忽略 */ } }
/** 搜索文本：剥掉图片/链接 payload（dataURL 的 base64 字符集会让任意单字母/数字都命中） */
const searchTextCache = new Map<string, string>()
const noteSearchText = (n: StickyNote): string => {
  const key = `${n.title}\u0000${n.tags.join('\u0000')}\u0000${n.md}`
  const hit = searchTextCache.get(key)
  if (hit !== undefined) return hit
  return cacheSet(searchTextCache, key, `${n.title} ${n.tags.join(' ')} ${n.md.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\[[^\]]*\]\([^)]*\)/g, ' ')}`.toLowerCase())
}
/** 从 Markdown 提取任务行（卡上直接勾选用） */
const taskCache = new Map<string, { line: number; done: boolean; text: string }[]>()
const extractTasks = (md: string): { line: number; done: boolean; text: string }[] => {
  const hit = taskCache.get(md)
  if (hit) return hit
  const out: { line: number; done: boolean; text: string }[] = []
  outsideFence(md, (line, index, inFence) => {
    if (inFence) return
    const m = line.match(/^\s*- \[( |x|X)\]\s*(.+)/)
    if (m) out.push({ line: index, done: m[1].toLowerCase() === 'x', text: m[2].slice(0, 40) })
  })
  return cacheSet(taskCache, md, out)
}
/** 卡片正文里去掉任务行（仅围栏外）：任务由下方可勾选清单单独承载 */
const bodyCache = new Map<string, string>()
const withoutTaskLines = (md: string, max = 4): string => {
  const key = `${max}|${md}`
  const hit = bodyCache.get(key)
  if (hit !== undefined) return hit
  const keep: string[] = []
  let removed = 0
  outsideFence(md, (line, index, inFence) => {
    // 只摘掉卡上任务面板已展示的前 N 条；其余任务继续留在正文里，保证卡片是完整原文
    if (!inFence && removed < max && /^\s*- \[[ xX]\]\s*/.test(line)) { removed++; return }
    keep.push(line)
  })
  return cacheSet(bodyCache, key, keep.join('\n'))
}
/** 提取正文里第一张图（画廊形态用）：跳过代码围栏，支持链接包裹/title/括号 URL */
const firstImage = (md: string): string | null => {
  let found: string | null = null
  outsideFence(md, (line, _i, inFence) => {
    if (found || inFence) return
    const t = line.trim()
    const wrapped = /^\[!\[[^\]]*\]\((.*)\)\]\(.*\)\s*$/.exec(t)
    if (wrapped) { found = parseImageTarget(wrapped[1]); return }
    const m = /!\[[^\]]*\]\((.*)\)\s*$/.exec(t)
    if (m) found = parseImageTarget(m[1])
  })
  return found
}
/** 列表/画廊的派生结果缓存：同一篇长文在筛选、滚动、勾选任务时不该被反复 parseDoc */
const firstImageCache = new Map<string, string | null>()
const excerptCache = new Map<string, string>()
const cacheSet = <V,>(map: Map<string, V>, key: string, value: V): V => {
  if (map.size > 400) map.clear()
  map.set(key, value)
  return value
}
const firstImageCached = (md: string): string | null =>
  firstImageCache.has(md) ? (firstImageCache.get(md) as string | null) : cacheSet(firstImageCache, md, firstImage(md))
/** 列表视图的一行摘要：走文档模型取纯文本，不再用第二套正则把源码/表格/任务标记露出来 */
const noteExcerpt = (md: string, max = 120): string => {
  const key = `${max}|${md}`
  const hit = excerptCache.get(key)
  if (hit !== undefined) return hit
  const text = parseDoc(md).map((b) => (b.k === 'img' ? `[图片：${b.alt || '未命名'}]` : blockText(b))).join(' ')
  return cacheSet(excerptCache, key, [...text.replace(/\s+/g, ' ').trim()].slice(0, max).join(''))
}
/** 懒渲染占位：廉价剥标记，不做 parseDoc；只用于“还没进入视口”的卡片 */
const cheapNoteExcerpt = (md: string, max = 180): string => {
  // 只处理有限前缀，避免对整篇（可能含 base64 图片）跑 7 个全局正则
  const source = md.length > max * 6 ? md.slice(0, max * 6) : md
  const text = source
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/[*_~`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return [...text].slice(0, max).join('')
}
/** 双链图/统计按 notes 数组身份缓存：切走再切回便签不需要重新扫全库 */
const graphCache = new WeakMap<StickyNote[], ReturnType<typeof buildGraph>>()
const buildGraphCached = (all: StickyNote[]): ReturnType<typeof buildGraph> => {
  const hit = graphCache.get(all)
  if (hit) return hit
  const g = buildGraph(all.filter((n) => !n.trashed))
  graphCache.set(all, g)
  return g
}
const statsCache = new WeakMap<StickyNote[], { total: number; star: number; words: number }>()
const notesStats = (all: StickyNote[]): { total: number; star: number; words: number } => {
  const hit = statsCache.get(all)
  if (hit) return hit
  const live = all.filter((n) => !n.trashed)
  const s = { total: live.length, star: live.filter((n) => n.starred).length, words: live.reduce((sum, n) => sum + noteTextLength(n.md), 0) }
  statsCache.set(all, s)
  return s
}

/** 画廊封面与阅读视图共用 URL 白名单：只挡 file:/svg 等不安全协议，正文图片正常显示 */
const noteCoverSrc = (md: string): string | null => {
  const src = firstImageCached(md)
  return src ? safeUrl(src, true) : null
}
/** 卡片里的富文本正文：memo 后父层筛选/勾选重渲染不再重复解析 Markdown */
const NoteRichBody = memo(function NoteRichBody({ md, onWikiLink }: { md: string; onWikiLink: (title: string) => void }): React.JSX.Element {
  // 长文卡片收起时只解析前 4k 字：视觉上仍是同一段富文本，展开后才挂载完整 Markdown
  let preview = ''
  if (md.length > 1200) {
    const cut = md.slice(0, 900)
    const nl = cut.lastIndexOf(String.fromCharCode(10))
    let body = nl > 500 ? cut.slice(0, nl) : cut
    const fences = (body.match(/^```/gm) || []).length
    if (fences % 2) body += String.fromCharCode(10) + '```'
    preview = body
  }
  return (
    <Collapsible collapsedHeight={110} preview={preview ? <Markdown text={preview} onWikiLink={onWikiLink} /> : undefined}>
      <Markdown text={md} onWikiLink={onWikiLink} />
    </Collapsible>
  )
})
/**
 * 懒渲染卡片正文：首屏几十张卡只对“接近视口”的卡片解析 Markdown，
 * 其余先显示轻量纯文本摘要。此前 100 张卡一次性建 100 棵 Markdown 树，
 * 切到便签页会有 300ms+ 的长任务（实测量级）。
 */
function LazyNoteBody({ md, onWikiLink, eager }: { md: string; onWikiLink: (title: string) => void; eager?: boolean }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(!!eager)
  useEffect(() => {
    if (near) return
    const el = ref.current
    if (!el || typeof IntersectionObserver === 'undefined') { setNear(true); return }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setNear(true); io.disconnect() }
    }, { rootMargin: '420px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [near])
  return (
    <div ref={ref} style={{ minHeight: 24 }}>
      {near
        ? <NoteRichBody md={md} onWikiLink={onWikiLink} />
        : <div style={{ fontSize: 12.5, lineHeight: 1.65, color: ink(2), overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 5, WebkitBoxOrient: 'vertical' } as React.CSSProperties}>{cheapNoteExcerpt(md, 180)}</div>}
    </div>
  )
}
/** 滚动到接近底部时自动续页；「显示更多」按钮仍保留（键盘/无 IntersectionObserver 场景） */
function MoreNotesSentinel({ remaining, onMore, onJump }: { remaining: number; onMore: () => void; onJump?: () => void }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const cb = useRef(onMore)
  cb.current = onMore
  useEffect(() => {
    const el = ref.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    let io: IntersectionObserver | null = null
    // 首帧不要自动扩页：先让 8 张卡完成绘制，用户仍在底部时再续
    const timer = setTimeout(() => {
      io = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) cb.current()
      }, { rootMargin: '320px 0px' })
      io.observe(el)
    }, 1200)
    return () => { clearTimeout(timer); io?.disconnect() }
  }, [remaining])
  return (
    <div ref={ref} style={{ alignSelf: 'center' }}>
      <Button sm onClick={onJump || onMore}>显示更多（还有 {remaining} 条）</Button>
    </div>
  )
}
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
  whiteSpace: 'nowrap',
  maxWidth: '100%',
  overflow: 'hidden',
  textOverflow: 'ellipsis'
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
    style={{ cursor: busy ? 'default' : 'pointer', color: busy ? ink(4) : color || ink(2), display: 'inline-flex', alignItems: 'center', padding: 3, margin: -2, background: 'transparent', border: 'none', fontFamily: 'inherit', lineHeight: 0 }}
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
  { id: 'dusk', label: '暮色', hint: '青蓝渐变 + 白色大字' },
  { id: 'paper', label: '宣纸', hint: '暖纸 + 衬线 + 朱砂印章' },
  { id: 'ink', label: '墨黑', hint: '黑底 + 金线细框' },
  { id: 'cream', label: '奶油', hint: '奶油纸 + 赭石竖线' },
  { id: 'sea', label: '海盐', hint: '雾青底 + 青绿圆光' },
  { id: 'signal', label: '信号', hint: '档案白 + 电蓝刻度' },
  { id: 'editorial', label: '杂志', hint: '编辑排版 + 大标题 + 松绿点睛' },
  { id: 'letter', label: '信笺', hint: '米色信纸 + 横线 + 棕墨' }
]

/** 海报强调色：同版式换色，朋友圈不撞色 */
const POSTER_ACCENTS: Array<{ id: string; label: string; light: string; dark: string }> = [
  { id: 'auto', label: '随版式', light: '', dark: '' },
  { id: 'vermilion', label: '朱砂', light: '#b5322a', dark: '#ef6a5a' },
  { id: 'pine', label: '松绿', light: '#0e7d5e', dark: '#5fc7a5' },
  { id: 'indigo', label: '靛蓝', light: '#2f5ea7', dark: '#7fa8e8' },
  { id: 'amber', label: '琥珀', light: '#b07a2a', dark: '#f0b429' },
  { id: 'plum', label: '紫檀', light: '#7a4b8f', dark: '#c39ada' },
  { id: 'berry', label: '莓红', light: '#b03a5b', dark: '#ef8fae' },
  { id: 'slate', label: '岩灰', light: '#4a5568', dark: '#a9b6c9' },
  { id: 'olive', label: '橄榄', light: '#6b7a3a', dark: '#b9c98a' }
]

/** AI 海报排版方案：标题 / 版式 / 强调色 / 分页文本 */
interface PosterPlan { title?: string; style?: string; accent?: string; pages: string[]; truncated?: boolean }
const parsePosterPlan = (raw: string): PosterPlan | null => {
  let t = raw.trim().replace(/^\uFEFF/, '')
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(t)
  if (fence) t = fence[1].trim()
  const first = t.indexOf('{')
  const last = t.lastIndexOf('}')
  if (first >= 0 && last > first) t = t.slice(first, last + 1)
  try {
    const o = JSON.parse(t) as { title?: unknown; style?: unknown; accent?: unknown; pages?: unknown }
    const pagesRaw = Array.isArray(o.pages) ? o.pages : []
    const pages = pagesRaw.map((p) => {
      if (typeof p === 'string') return p.trim()
      if (p && typeof p === 'object' && typeof (p as { text?: unknown }).text === 'string') return (p as { text: string }).text.trim()
      return ''
    }).filter(Boolean).slice(0, 30)
    if (!pages.length) return null
    return {
      title: typeof o.title === 'string' ? [...o.title.trim()].slice(0, 32).join('') : undefined,
      style: typeof o.style === 'string' ? o.style.trim() : undefined,
      accent: typeof o.accent === 'string' ? o.accent.trim() : undefined,
      pages,
      truncated: pagesRaw.length > 30
    }
  } catch {
    return null
  }
}

/** 版式封面点：风格选择器用真实底色预览 */
const POSTER_STYLE_DOT: Record<PosterStyleId, string> = {
  dusk: '#1d4a52', paper: '#f7f2ea', ink: '#141414', cream: '#fbf4e6',
  sea: '#eef4f5', signal: '#f5f6f2', editorial: '#faf9f6', letter: '#f4efe4'
}

/** 中文避头尾：这些标点不允许出现在行首（行尾悬挂处理） */
const POSTER_NO_LINE_START = /^[，。、；：？！）】》」』”’…—～·%‰,.!?;:)\]}]$/
/** 这些开符号不允许留在行尾（带到下一行） */
const POSTER_NO_LINE_END = /[（【《「『“‘([{〈]$/
/** 标点行合并：整行只有标点时并回上一行，避免「。」独占一行 */
const POSTER_PUNCT_ONLY = /^[，。、；：？！）】》」』”’…—～·%‰,.!?;:)\]}]$/

/**
 * 中文友好的断行：按真实字宽测量 + 避头尾 + 标点悬挂。
 * 海报分页与最终渲染必须共用这一套，否则「估算放得下、画出来溢出」会再次出现。
 */
function posterWrapLines(ctx: CanvasRenderingContext2D, value: string, fontSpec: string, width: number): string[] {
  ctx.font = fontSpec
  const chars = [...value]
  if (!chars.length) return ['']
  const out: string[] = []
  let cur = ''
  let curW = 0
  for (const ch of chars) {
    const w = ctx.measureText(ch).width
    if (cur && curW + w > width) {
      if (POSTER_NO_LINE_START.test(ch)) {
        // 悬挂标点：贴在行尾，最多溢出一个字宽（仍落在页边距内）
        cur += ch; curW += w
        continue
      }
      if (POSTER_NO_LINE_END.test(cur)) {
        const last = cur.slice(-1)
        out.push(cur.slice(0, -1))
        cur = last + ch
        curW = ctx.measureText(last).width + w
        continue
      }
      out.push(cur)
      cur = ch
      curW = w
      continue
    }
    cur += ch
    curW += w
  }
  if (cur) out.push(cur)
  for (let i = out.length - 1; i > 0; i--) {
    if (POSTER_PUNCT_ONLY.test(out[i])) { out[i - 1] += out[i]; out.splice(i, 1) }
  }
  return out.length ? out : [' ']
}

/** 海报成品只画给人看：剥掉 Markdown 标记（引用/标题/围栏/强调/行内代码/高亮/链接） */
function posterStripMd(line: string): string {
  return line
    .replace(/^\s*>\s?/, '')
    .replace(/(^|\s)>\s+/g, '$1')
    .replace(/^\s*#{1,6}\s+/, '')
    .replace(/^\s*(?:`{3,}|~{3,}).*$/, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/==(?:[a-z]:)?([^=]+)==/g, '$1')
    .replace(/\*\*|__|~~|`/g, '')
    .trim()
}

export function NotesTab(p: NotesTabProps): React.JSX.Element {
  const [query, setQuery] = useState('')
  // 输入即时回显；过滤/排序按低优先级跟上，几百条便签时不再卡输入法
  const deferredQuery = useDeferredValue(query)
  const [aiIds, setAiIds] = useState<number[] | null>(null) // AI 搜索结果（null=未启用）
  const [aiBusy, setAiBusy] = useState(false)
  const [tagFilter, setTagFilter] = useState('')
  const [genOpen, setGenOpen] = useState(false)
  const [genInput, setGenInput] = useState('')
  const [genBusy, setGenBusy] = useState(false)
  const [genMsg, setGenMsg] = useState('')
  const [editId, setEditId] = useState<number | null>(null)
  const [draft, setDraft] = useState<StickyNote | null>(null)
  /** 进入编辑时的快照：保存只提交用户真正改过的字段，避免覆盖编辑期间 AI 写入的 md/tags */
  const editBaseRef = useRef<{ md: string; title: string; emoji: string; color: string; tagText: string } | null>(null)
  const draftPatchRef = useRef<() => Partial<StickyNote> | null>(() => null)
  // 标签输入用原始文本：逐键归一化会让空格无法输入（"会议 纪要" 会并成一个标签）
  const [tagText, setTagText] = useState('')
  // 编辑草稿自动落盘：应用被直接关闭/崩溃时，下次打开同一便签可以恢复
  useEffect(() => {
    if (editId == null || !draft) return
    const t = setTimeout(() => {
      try {
        // 不把内嵌 base64 图片明文缓存进 localStorage：只留文字草稿，并限制体积。
        // partialMd 表示正文已不是完整原文——恢复时只能恢复标题/标签等字段，绝不能把占位符写回便签。
        let mdText = draft.md.replace(/!\[([^\]]*)\]\(data:[^)]*\)/gi, '![$1]（草稿未缓存内嵌图片）')
        let partialMd = mdText !== draft.md
        const mdChars = [...mdText]
        if (mdChars.length > 200000) { mdText = mdChars.slice(0, 200000).join(''); partialMd = true }
        const stash = { ...draft, md: mdText }
        localStorage.setItem(noteDraftKey(editId), JSON.stringify({ draft: stash, tagText, savedAt: Date.now(), partialMd }))
      } catch { /* 配额满/隐私模式 */ }
    }, 800)
    return () => clearTimeout(t)
  }, [editId, draft, tagText])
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
    if (batchPurgeArm) {
      const timer = setTimeout(() => setBatchPurgeArm(false), 2500)
      return () => clearTimeout(timer)
    }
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
      // 复用字段 diff：卸载时也不能用旧快照覆盖编辑期间 AI 写入的 md/tags
      const patch = draftPatchRef.current()
      if (patch && Object.keys(patch).length) pRef.current.onPatch(current.id, patch)
      clearNoteDraft(current.id)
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
  // 分页渲染：先挂一屏（8 条），滚动到底自动续页；几百条一次性挂载会拖慢切页
  const NOTE_PAGE = 8
  const [visibleCount, setVisibleCount] = useState(NOTE_PAGE)
  const keepExpandedRef = useRef(false)
  const jumpAimRef = useRef<number | null>(null)
  const sortedLiveNotes = (): StickyNote[] => {
    const list = p.notes.filter((n) => !n.trashed)
    return [...list].sort((a, b) => Number(b.pinned || 0) - Number(a.pinned || 0) || (sortBy === 'title' ? a.title.localeCompare(b.title) : sortBy === 'updated' ? b.updatedAt - a.updatedAt : b.createdAt - a.createdAt))
  }
  // 选择集一变就解除“永久删除”武装：否则 2.5s 内改选另一批会被直接删掉、没有独立确认
  useEffect(() => { setPurgeArmId(null); setBatchPurgeArm(false) }, [selected])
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
  const readAiSeqRef = useRef(0)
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
  const openRead = (n: StickyNote): void => { readAiSeqRef.current++; setAiMenuId(null); setAppendId(null); setReadSel(null); setReadAiOut(null); setReadAiBusy(''); setReadNote(n) }
  const closeRead = (): void => { readAiSeqRef.current++; setReadNote(null); setReadSel(null); setReadAiOut(null); setReadAiBusy('') }
  /** 进出回收站必须清空多选：否则普通便签会带着选中态进入回收站批量条，被“永久删除”误删 */
  const toggleTrash = (): void => { cancelAiSearch(); setShowTrash((v) => !v); setSelectMode(false); setSelected(new Set()) }
  const [recentOnly, setRecentOnly] = useState(false)
  const [noTagOnly, setNoTagOnly] = useState(false)
  // 多形态：灵感追加 / 速记收集箱 / 闪卡复习 / 放映 / 统计 / 稍后读 / AI 工具箱 / 金句海报
  const [appendId, setAppendId] = useState<number | null>(null)
  const [appendText, setAppendText] = useState('')
  const [appendBusy, setAppendBusy] = useState(false)
  const [inbox, setInbox] = useState('')
  const [inboxOpen, setInboxOpen] = useState(false)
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
  const [quickMenuOpen, setQuickMenuOpen] = useState(false)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [powerOpen, setPowerOpen] = useState(false)
  const [powerGroup, setPowerGroup] = useState<NotePowerGroup>('整理')
  const [powerOut, setPowerOut] = useState<{ title: string; content: string } | null>(null)
  const [powerBusy, setPowerBusy] = useState('')
  const [toolBusy, setToolBusy] = useState('')
  const [toolOut, setToolOut] = useState('')
  const [topicQ, setTopicQ] = useState('')
  const [poster, setPoster] = useState<{ title: string; emoji: string; items: string[] } | null>(null)
  const [posterIdx, setPosterIdx] = useState(0)
  const [posterAccent, setPosterAccent] = useState('auto')
  const [posterDraft, setPosterDraft] = useState('')
  /** 手动模式生成分页时的全文：切画幅/重排时用它，不依赖当前页草稿 */
  const [posterSourceText, setPosterSourceText] = useState('')
  /** 左侧编辑器当前编辑的是全文（source）还是某一页（page）：两种语义不能混，否则切页会把整段原文写进第 1 页 */
  const [posterEditMode, setPosterEditMode] = useState<'source' | 'page'>('source')
  /** ai=每句一页（批量重排会破坏页结构）；manual=自由文字可重新分页 */
  const [posterSource, setPosterSource] = useState<'ai' | 'manual'>('manual')
  /** 标题是否仍由文案自动派生：用户手改后不再覆盖，换一段文字再生成才更新 */
  const [posterTitleAuto, setPosterTitleAuto] = useState(true)
  const [posterStyle, setPosterStyle] = useState<PosterStyleId>('dusk')
  const [posterTall, setPosterTall] = useState(false)
  /** 海报用内置子集字体：canvas 不会等 @font-face，必须显式 load 后重绘一次 */
  const [posterFonts, setPosterFonts] = useState(false)
  const [posterFontWarn, setPosterFontWarn] = useState(false)
  // 字体晚于首次分页加载完成时，用真实字体重排一次（避免分页边界按回退字体算）
  useEffect(() => {
    if (!posterFonts || !poster || posterSource !== 'manual' || !posterSourceText.trim()) return
    // 全文编辑中/已被手改时不要自动重排：否则会把 AI 排版或逐页修改冲掉
    if (posterEditMode !== 'page') return
    const prev = splitPosterText(posterSourceText, posterTall)
    const pristine = poster.items.length === prev.length && poster.items.every((x, i) => x === prev[i])
    if (!pristine) return
    const items = splitPosterText(posterSourceText, posterTall)
    if (!items.length) return
    if (items.length === poster.items.length && items.every((x, i) => x === poster.items[i])) return
    setPoster((p) => (p ? { ...p, items } : p))
    setPosterIdx(0)
    setPosterDraft(items[0] || '')
    flash('字体已就绪，已按真实字体重新分页')
  }, [posterFonts])
  const posterBusyRef = useRef(false)
  /** 每次打开/关闭海报工坊递增：AI 提炼返回时如果会话已变，结果不能覆盖用户正在编辑的手动海报 */
  const posterSessionRef = useRef(0)
  const [posterBusyId, setPosterBusyId] = useState<number | null>(null)
  const [posterSaving, setPosterSaving] = useState(false)
  const [posterAiBusy, setPosterAiBusy] = useState(false)
  /** 关闭海报工坊的两段式确认：有内容时第一次只提示，防止误触遮罩/Esc 丢掉整场编辑 */
  const [posterCloseArm, setPosterCloseArm] = useState(false)
  const [posterRepaginateArm, setPosterRepaginateArm] = useState(false)
  const posterListRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    // 30 页时切到第 20 页，左侧列表要跟到当前页
    const el = posterListRef.current?.children[posterIdx] as HTMLElement | undefined
    el?.scrollIntoView({ block: 'nearest' })
  }, [posterIdx])
  const closePoster = (): void => {
    if (!poster) return
    if (posterSaving) { flash('正在保存海报，完成后再关闭'); return }
    const dirty = poster.items.some((x) => x.trim()) || !!posterDraft.trim()
    if (dirty && !posterCloseArm) {
      setPosterCloseArm(true)
      flash('再点一次关闭：当前海报未保存，关闭后会丢失')
      setTimeout(() => setPosterCloseArm(false), 2800)
      return
    }
    setPosterCloseArm(false)
    posterSessionRef.current++
    setPosterAiBusy(false)
    setPoster(null)
  }
  const posterOpen = !!poster
  useEffect(() => {
    // 字体只为海报成品加载：4.4MB 中文字体不应在每次进入便签页时都预取
    if (!posterOpen) return
    let alive = true
    void Promise.all([
      document.fonts.load('600 54px "NotoSerifSC"'),
      document.fonts.load('700 54px "NotoSansSC"'),
      document.fonts.load('400 25px "NotoSerifSC"')
    ]).then(() => {
      if (!alive) return
      const serifOk = document.fonts.check('600 54px "NotoSerifSC"')
      const sansOk = document.fonts.check('700 54px "NotoSansSC"')
      setPosterFonts(true)
      // 两款字体分别检查：只要衬线缺失，paper/ink/editorial 等风格就会静默回退宋体
      setPosterFontWarn(!serifOk || !sansOk)
    }).catch(() => { if (alive) { setPosterFonts(true); setPosterFontWarn(true) } })
    return () => { alive = false }
  }, [posterOpen])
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
    p.onAddNote(n); setEditId(n.id); setDraft({ ...n }); editBaseRef.current = { md: n.md, title: n.title, emoji: n.emoji, color: n.color, tagText: n.tags.join(' ') }; setTagText(n.tags.join(' ')); setPreview(false)
    revealNote(n)
  }
  // 卡上任务直接勾选：改写 md 里第 line 行的 [ ]/[x]（支持大写 X，基于最新正文避免覆盖并发修改）
  const toggleTask = (n: StickyNote, line: number): void => {
    if (n.locked) { flash('便签已锁定，先解锁再勾选任务'); return }
    const targetLine = n.md.split('\n')[line] || ''
    if (!targetLine) return
    p.onPatch(n.id, (cur) => {
      const lines = cur.md.split('\n')
      // AI 可能插入摘要/译文导致行号偏移：优先原行号，再按原行内容找「离原位置最近」的重复项
      let idx = lines[line] === targetLine ? line : -1
      if (idx < 0) {
        const hits: number[] = []
        lines.forEach((l, i) => { if (l === targetLine) hits.push(i) })
        if (hits.length) idx = hits.reduce((best, i) => (Math.abs(i - line) < Math.abs(best - line) ? i : best), hits[0])
      }
      if (idx < 0) return {}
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
    const sents = body.split(/(?<=[。！？!?；;])|(?<=\.)(?=\s)/).map((x) => x.trim()).filter((x) => {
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

  /** 自由海报分页：与 renderPoster 共用同一套字宽/避头尾/容量模型。
   *  规则：先按真实字体测量；一页放得下就绝不拆；放不下才按行/句分页，
   *  且每页都保证「最坏情况 20px 行高」也不越过正文下边界。 */
  const splitPosterText = (text: string, tall = posterTall): string[] => {
    const flat = text.split(String.fromCharCode(13)).join('').trim()
    if (!flat) return []
    const W = 1080
    const pad = tall ? 108 : 96
    const maxW = W - pad * 2
    // 与 renderPoster 的 availTop/availBottom 同源：页眉 74 + 26，页脚预留 270/165
    const availH = (tall ? 1440 : 720) - (tall ? 270 : 165) - (pad + 100)
    const family = '"NotoSerifSC","SimSun",serif'
    const cv = document.createElement('canvas')
    const ctx = cv.getContext('2d')
    if (!ctx) return [flat]
    const srcLines = flat.split(String.fromCharCode(10)).map(posterStripMd).filter(Boolean)
    if (!srcLines.length) return []
    const isList = srcLines.length >= 2 && srcLines.every((l) => /^[-•*] |^[0-9]+[.)、] /.test(l))

    if (isList) {
      const rowsOf = (items: string[], size: number): number =>
        items.reduce((sum, it) => sum + posterWrapLines(ctx, it, `400 ${size}px ${family}`, maxW - 74).length, 0)
      const fits = (items: string[]): boolean => {
        const n = items.length
        let size = n <= 3 ? 48 : n <= 5 ? 42 : 36
        while (size >= 20) {
          if (rowsOf(items, size) * size * 1.58 + (n - 1) * size * 0.5 <= availH - 30) return true
          size -= 2
        }
        return false
      }
      const pages: string[][] = []
      let page: string[] = []
      for (const line of srcLines) {
        const content = line.replace(/^[-•*] /, '').replace(/^[0-9]+[.)、] /, '').trim()
        if (page.length && !fits([...page, content])) { pages.push(page); page = [line] } else page.push(line)
      }
      if (page.length) pages.push(page)
      // 末页只剩 1 项时从前一页借一项，避免“第二页只有一条”的孤儿页
      if (pages.length > 1 && pages[pages.length - 1].length === 1 && pages[pages.length - 2].length >= 3) {
        pages[pages.length - 1].unshift(pages[pages.length - 2].pop() as string)
      }
      return pages.map((ps) => ps.join(String.fromCharCode(10))).slice(0, 30)
    }

    const preserveLines = srcLines.length >= 2 && srcLines.every((l) => [...l].length <= 90)
    const units: { text: string; breakBefore: boolean }[] = []
    if (preserveLines) {
      srcLines.forEach((l, i) => units.push({ text: l, breakBefore: i > 0 }))
    } else {
      for (const para of flat.split(/\n\s*\n/)) {
        const clean = para.split(String.fromCharCode(10)).map(posterStripMd).filter(Boolean).join(' ')
        if (!clean) continue
        const sents = clean.split(/(?<=[。！？!?；;])|(?<=[.])(?= )/).map((x) => x.trim()).filter(Boolean)
        ;(sents.length ? sents : [clean]).forEach((t, i) => units.push({ text: t, breakBefore: i === 0 && units.length > 0 }))
      }
    }
    if (!units.length) return [flat]
    // 容量按「20px / 行高 1.8」的最坏情况算：渲染时字号只会更小，绝不会压页脚
    const capRows = Math.max(4, Math.floor((availH - 34) / (20 * 1.8)))
    // 段落阅读的字数预算：一页塞 400+ 字会变成“墙”，字再大也不像海报
    const charBudget = preserveLines ? Infinity : tall ? 260 : 170
    const rowsAt = (value: string): number => posterWrapLines(ctx, value, `400 20px ${family}`, maxW - 10).length
    const perRow = Math.max(8, Math.floor((maxW - 10) / 20))
    const expand = (u: { text: string; breakBefore: boolean }): Array<{ text: string; breakBefore: boolean }> => {
      if (rowsAt(u.text) <= capRows - 1 && [...u.text].length <= charBudget) return [u]
      const chunk = Math.max(24, Math.min(charBudget === Infinity ? 100000 : charBudget, Math.floor((capRows - 1) * perRow * 0.9)))
      const chars = [...u.text]
      const out: Array<{ text: string; breakBefore: boolean }> = []
      for (let i = 0; i < chars.length; i += chunk) out.push({ text: (i > 0 ? '…' : '') + chars.slice(i, i + chunk).join(''), breakBefore: i === 0 ? u.breakBefore : false })
      return out
    }
    const flatUnits = units.flatMap(expand)
    const pages: string[] = []
    let page = ''
    let rows = 0
    for (const u of flatUnits) {
      const uRows = Math.max(1, rowsAt(u.text))
      const extra = page ? (preserveLines ? 1 : u.breakBefore ? 2 : 0) : 0
      const pageChars = [...page].length
      if (page && (rows + uRows + extra > capRows || pageChars + [...u.text].length > charBudget)) {
        pages.push(page)
        page = u.text
        rows = uRows
      } else {
        page = page + (page ? (preserveLines ? String.fromCharCode(10) : u.breakBefore ? String.fromCharCode(10, 10) : ' ') : '') + u.text
        rows += uRows + extra
      }
    }
    if (page) pages.push(page)
    return pages.slice(0, 30)
  }

  // 金句海报：AI 提 10 句 → 每句一张，可挑
  const makePoster = async (n: StickyNote): Promise<void> => {
    if (posterBusyRef.current) { flash('上一张金句海报还在提炼，请稍候'); return }
    posterBusyRef.current = true
    const token = ++posterSessionRef.current
    setPosterBusyId(n.id)
    setPosterSourceText('')
    setPosterCloseArm(false)
    // 先打开工坊骨架：AI 提炼可能要几秒，不能让用户点完像“没反应”
    setPosterSource('ai')
    setPosterTitleAuto(false)
    setPoster({ title: [...n.title].slice(0, 32).join(''), emoji: n.emoji, items: [] })
    setPosterEditMode('page')
    setPosterIdx(0)
    setPosterDraft('')
    const local = localQuotes(n.md, 10)
    try {
      const r = await p.onAI('从下面的内容里提炼最多 10 句最有力量的金句，每句一行，只输出金句，不带序号、不带引号，每句不超过 40 字。', aiText(n.md).slice(0, 12000))
      const rawLines = r.ok && r.text
        ? r.text.split(String.fromCharCode(10)).map((l) => l.replace(/^\s*(?:[0-9]+[.)、]|[-*•>])\s+/, '').replace(/^["“]|["”]$/g, '').replace(/[*`#]/g, '').trim()).filter((l) => [...l].length >= 6 && [...l].length <= 60)
        : []
      const uniq = Array.from(new Set(rawLines)).slice(0, 10)
      // 模型只给 1 句时不要整批丢掉：并上本地候选（去重），保留模型挑中的那句
      const merged = uniq.length
        ? [...uniq, ...local.filter((q) => !uniq.some((u) => u === q))].slice(0, 10)
        : local
      const items = uniq.length >= 2 ? uniq : merged
      if (!items.length) {
        if (token === posterSessionRef.current) setPoster(null)
        flash('这条便签还没有可以作海报的正文'); return
      }
      if (token !== posterSessionRef.current) return
      if (!r.ok || !r.text) flash(`模型调用失败：${r.error || '未知错误'}；已用本地候选 ${items.length} 句`)
      else if (uniq.length < 2) flash(`已本地提炼 ${items.length} 句金句（模型未返回足够内容）`)
      setPoster({ title: [...n.title].slice(0, 32).join(''), emoji: n.emoji, items })
      setPosterSource('ai')
      setPosterTitleAuto(false)
      setPosterEditMode('page')
      setPosterIdx(0)
      setPosterDraft(items[0] || '')
    } catch {
      if (local.length && token === posterSessionRef.current) {
        setPoster({ title: [...n.title].slice(0, 32).join(''), emoji: n.emoji, items: local })
        setPosterSource('ai')
        setPosterTitleAuto(false)
        setPosterEditMode('page')
        setPosterIdx(0)
        setPosterDraft(local[0] || '')
        flash(`AI 不可用：已本地提炼 ${local.length} 句金句`)
      } else flash('提取金句失败')
    } finally { posterBusyRef.current = false; setPosterBusyId(null) }
  }

  /** 从粘贴文字提炼一个短标题（≤18 字，截断时带省略号；与成品共用同一套 Markdown 剥离） */
  const derivePosterTitle = (text: string): string => {
    const first = text.split(String.fromCharCode(10)).map(posterStripMd).filter(Boolean)[0] || text
    const clean = posterStripMd(first)
      .replace(/^[-*•]\s+/, '')
      .replace(/^\d{1,2}[.)、]\s+/, '')
      .replace(/^["“「『]+|["”」』]+$/g, '')
      .trim()
    const chars = [...clean]
    if (!chars.length) return '摘录'
    if (chars.length <= 18) return chars.join('')
    // 18 字内最后一个句读处收口，比硬切更像标题；没有句读才补省略号
    const head = chars.slice(0, 18)
    for (let i = head.length - 1; i >= 6; i--) {
      if (/[，。；：、,.!?！？;:]/.test(head[i])) return head.slice(0, i).join('')
    }
    return head.join('') + '…'
  }

  /** 独立海报：粘贴/手写文字 → 自动分页 */
  const openPosterStudio = (): void => {
    posterSessionRef.current++
    setPosterAiBusy(false)
    setPoster({ title: '文字海报', emoji: '✍️', items: [] })
    setPosterSource('manual')
    setPosterTitleAuto(true)
    setPosterSourceText('')
    setPosterEditMode('source')
    setPosterCloseArm(false)
    setPosterIdx(0)
    setPosterDraft('')
  }

  /** 切到全文编辑：未被手改时回到最初粘贴的原文；逐页改过则把当前页内容合并成全文 */
  const editPosterSource = (): void => {
    if (!poster) return
    // 先把当前页草稿写回，再切全文；否则页内刚改的文字会被 sourceText 覆盖
    const items = commitPosterDraft() ?? poster.items
    const prev = splitPosterText(posterSourceText, posterTall)
    const pristine = items.length === prev.length && items.every((x, i) => x === prev[i])
    const joined = items.filter(Boolean).join(String.fromCharCode(10, 10))
    const src = (pristine ? posterSourceText.trim() : '') || joined
    if (!src.trim()) { flash('还没有可编辑的全文'); return }
    setPosterSourceText(src)
    setPosterDraft(src)
    setPosterEditMode('source')
    if (posterSource === 'ai') setPosterSource('manual')
    flash(pristine ? '已切到全文编辑；改完点「AI 美化排版」或「仅分页」' : '已切到全文编辑（已合并逐页修改）；重新分页会按合并后的全文重排')
  }

  const applyPosterDraft = (): void => {
    if (!poster) return
    if (posterSource === 'ai') { flash('AI 金句海报是每句一页，请用「更新当前页/新增页」调整'); return }
    const items = splitPosterText(posterDraft, posterTall)
    if (!items.length) { flash('先粘贴或写一点文字'); return }
    setPosterSourceText(posterDraft)
    setPosterEditMode('source')
    setPoster({ ...poster, title: posterTitleAuto ? derivePosterTitle(items[0] || posterDraft) : poster.title, items })
    setPosterIdx(0)
    flash(items.length >= 30 ? '已生成 30 张（达上限，后续内容未分页，请缩短文字）' : `✓ 已分页 ${items.length} 张`)
  }

  /** AI 重排：复制来的文字排版差时，由模型重组分页/标题/版式/强调色，再交给本地真实测量兜底 */
  const applyPosterDraftAI = async (): Promise<void> => {
    if (!poster || posterAiBusy) return
    if (p.llmReady === false) { flash('还没有可用的模型：请先在设置里配置 Base URL / 模型（也可以直接用「仅分页」）'); return }
    if (posterSource === 'ai') { flash('AI 金句海报是每句一页，请用「更新当前页/新增页」调整'); return }
    const src = posterDraft.trim()
    if (!src) { flash('先粘贴或写一点文字'); return }
    const token = posterSessionRef.current
    setPosterAiBusy(true)
    try {
      const system = [
        '你是顶级杂志与社交海报的视觉总监。用户会把一段从别处复制的文字交给你；原文排版可能很乱。',
        '请把它重新组织成适合 1080×720（横）/1080×1440（竖）海报的分页方案，只输出 JSON，不要解释：',
        '{"title":"≤18字、与内容强相关的标题","style":"paper|dusk|ink|cream|sea|signal|editorial|letter","accent":"auto|vermilion|pine|indigo|amber|plum|berry|slate|olive","pages":[{"text":"这一页的文字"}]}',
        '规则：',
        '- 必须保留原意、事实和关键句；可以调整语序、分段、合并重复、提炼短句，但绝不能编造原文没有的事实。',
        '- 每页只承担一个视觉重点；金句独立成页；长文按语义分页，每页 1-3 段、20-220 字；列表保留 3-8 项，每项一行。',
        '- 页面文字用纯文本，不要 Markdown 标记、不要外层引号；段与段之间用空行。',
        '- 根据气质选版式与强调色：文学/情感→paper 或 cream；科技/数据→ink 或 signal；清新→sea；访谈/杂志→editorial；书信→letter；活力→dusk。',
        '- 3-10 页；不要少于 1 页；不要输出 cover/end 之类的字段。'
      ].join(String.fromCharCode(10))
      // 模型输入上限 12000 字：只把前段交给 AI 重组，后段按原文分页追加——绝不静默丢原文
      const allChars = [...src]
      const head = allChars.slice(0, 12000).join('')
      const tail = allChars.slice(12000).join('')
      const r = await p.onAI(system, `标题参考：${poster.title}\n\n原文：\n${head}`)
      const plan = r.ok && r.text ? parsePosterPlan(r.text) : null
      // 等待期间用户已关闭/重开海报：旧结果不能把弹窗重新顶出来
      if (token !== posterSessionRef.current) return
      if (plan) {
        const styleId = (POSTER_STYLES.some((s) => s.id === plan.style) ? plan.style : posterStyle) as PosterStyleId
        const accentId = POSTER_ACCENTS.some((a) => a.id === plan.accent) ? (plan.accent as string) : posterAccent
        const items: string[] = []
        for (const page of plan.pages) items.push(...splitPosterText(page, posterTall))
        if (tail.trim()) items.push(...splitPosterText(tail, posterTall))
        const capped = items.length > 30
        const finalItems = items.slice(0, 30)
        setPosterSourceText(src)
        setPoster({
          title: plan.title || (posterTitleAuto ? derivePosterTitle(finalItems[0] || src) : poster.title),
          emoji: poster.emoji,
          items: finalItems
        })
        setPosterStyle(styleId)
        setPosterAccent(accentId)
        // AI 给了真正的系列标题：当作出处显示；没有则保留自动标题（成品里不冒充出处）
        if (plan.title) setPosterTitleAuto(false)
        setPosterEditMode('page')
        setPosterIdx(0)
        setPosterDraft(finalItems[0] || '')
        const styleLabel = POSTER_STYLES.find((s) => s.id === styleId)?.label || '版式'
        flash(`✨ AI 已重排 ${finalItems.length} 张 · ${styleLabel}${tail.trim() ? '（超过 12000 字的后段按原文分页保留）' : ''}${plan.truncated || capped ? '（页面超过 30 张的部分已截断，可分段再生成）' : ''}${r.truncated ? '（输出被截断，已本地补齐分页）' : ''}`)
        return
      }
      flash(`${r.error || 'AI 未返回可用排版'}；已用本地分页`)
      applyPosterDraft()
    } catch (err) {
      flash(`AI 排版失败：${err instanceof Error ? err.message : String(err)}；已用本地分页`)
      applyPosterDraft()
    } finally { if (token === posterSessionRef.current) setPosterAiBusy(false) }
  }

  /** 用保存的原文按当前画幅重新分页（逐页手改会重置，显式触发才执行） */
  const repaginateFromSource = (tall = posterTall, source = posterSourceText): void => {
    const src = source.trim()
    if (!poster || !src) return
    const items = splitPosterText(src, tall)
    if (!items.length) return
    setPosterSourceText(src)
    setPoster({ ...poster, title: posterTitleAuto ? derivePosterTitle(items[0] || src) : poster.title, items })
    setPosterEditMode('page')
    setPosterIdx(0)
    setPosterDraft(items[0] || '')
    flash(items.length >= 30 ? `已按${tall ? '竖版' : '横版'}重排 30 张（达上限，后续内容未生成，请分段处理）` : `✓ 已按${tall ? '竖版' : '横版'}重排 ${items.length} 张`)
  }

  /** 统一提交草稿：页模式写回当前页（空串=清页）；全文模式把草稿存回 posterSourceText */
  const commitPosterDraft = (): string[] | null => {
    if (!poster) return null
    const text = posterDraft.trim()
    if (posterEditMode === 'source') {
      if (text) setPosterSourceText(posterDraft)
      return poster.items
    }
    const items = poster.items.length
      ? poster.items.map((x, i) => (i === posterIdx ? text : x))
      : (text ? [text] : [])
    if (JSON.stringify(items) !== JSON.stringify(poster.items)) setPoster({ ...poster, items })
    return items
  }

  /** 切画幅：未被手改时自动重排；改过则保留改动并提示 */
  const switchPosterTall = (next: boolean): void => {
    if (next === posterTall) return
    setPosterTall(next)
    if (posterSource !== 'manual' || !poster) return
    // 全文模式：草稿里的最新全文优先；页模式：先提交当前页，再判断是否被手改
    const src = posterEditMode === 'source' && posterDraft.trim() ? posterDraft : posterSourceText
    const items = commitPosterDraft() ?? poster.items
    if (!src.trim()) return
    const prev = splitPosterText(src, posterTall)
    const pristine = items.length === prev.length && items.every((x, i) => x === prev[i])
    if (!pristine) { flash('画幅已切换；未生成的改动/逐页手改已保留，点「按原文重排」可恢复自动分页'); return }
    repaginateFromSource(next, src)
  }

  const selectPosterPage = (i: number): void => {
    if (!poster) return
    // 任何切页前先提交草稿：页模式写回当前页（空串=清页），全文模式把改动存回 posterSourceText
    const items = commitPosterDraft() ?? poster.items
    const idx = Math.max(0, Math.min(Math.max(0, items.length - 1), i))
    setPosterEditMode('page')
    setPosterIdx(idx)
    setPosterDraft(items[idx] || '')
  }
  const updateCurrentPoster = (): void => {
    if (!poster) return
    const text = posterDraft.trim()
    if (!text) {
      if (!poster.items.length) { flash('当前页还是空的'); return }
      // 允许显式清空当前页（保存全部会跳过空白页）
      setPoster({ ...poster, items: poster.items.map((x, i) => (i === posterIdx ? '' : x)) })
      setPosterEditMode('page')
      flash('已清空当前页；保存时会跳过空白页')
      return
    }
    setPosterEditMode('page')
    if (!poster.items.length) {
      setPosterSourceText(text)
      setPoster({ ...poster, title: posterTitleAuto ? derivePosterTitle(text) : poster.title, items: [text] })
      setPosterIdx(0)
      flash('✓ 已生成第 1 页')
      return
    }
    // 单页塞不下就拆成多页，绝不把溢出内容硬压进一张图
    const parts = splitPosterText(text, posterTall)
    if (parts.length > 1) {
      const items = [...poster.items.slice(0, posterIdx), ...parts, ...poster.items.slice(posterIdx + 1)]
      if (items.length > 30) { flash('拆页后超过 30 页上限，请缩短这一页'); return }
      setPoster({ ...poster, items })
      setPosterIdx(posterIdx + parts.length - 1)
      setPosterDraft(parts[parts.length - 1] || '')
      flash(`内容超过一页，已拆成 ${parts.length} 页`)
      return
    }
    const items = poster.items.map((x, i) => (i === posterIdx ? text : x))
    setPoster({ ...poster, items })
    flash('✓ 已更新当前页')
  }
  const addPosterPage = (): void => {
    if (!poster) return
    if (poster.items.length >= 30) { flash('最多 30 页；先删掉不需要的页'); return }
    const cur = posterDraft.trim()
    // 先提交当前页改动，再新增空白页（不能把当前页文字复制到新页）
    const base = posterEditMode === 'page' && cur && poster.items[posterIdx] !== undefined && cur !== poster.items[posterIdx]
      ? poster.items.map((x, j) => (j === posterIdx ? cur : x))
      : poster.items
    const items = [...base, '']
    setPoster({ ...poster, title: !base.length && posterTitleAuto && cur ? derivePosterTitle(cur) : poster.title, items })
    setPosterEditMode('page')
    setPosterIdx(items.length - 1)
    setPosterDraft('')
    if (cur) flash('已新增空白页；当前页改动已提交')
  }
  const removePosterPage = (): void => {
    if (!poster || poster.items.length <= 1) return
    const items = poster.items.filter((_, i) => i !== posterIdx)
    const idx = Math.min(posterIdx, items.length - 1)
    setPoster({ ...poster, items })
    setPosterEditMode('page')
    setPosterIdx(idx)
    setPosterDraft(items[idx] || '')
  }

  /** 保存文件名：标题可能含 / : ? 等 Windows 非法字符，统一清掉 */
  const posterFileBase = (): string => [...(poster?.title || '自由海报').replace(/[\\/:*?"<>|]/g, '').trim()].slice(0, 10).join('') || '海报'
  /** 保存全部海报：逐张渲染并落到图片目录（不走原生保存框，避免每张弹一次） */
  const saveAllPosters = async (): Promise<void> => {
    if (!poster) { flash('还没有生成海报'); return }
    if (posterSaving) return
    if (posterEditMode === 'source' && posterDraft.trim() && posterDraft.trim() !== posterSourceText.trim()) {
      flash('全文还有未生成分页的改动，请先点「AI 美化排版」或「仅分页」再保存')
      return
    }
    // 先提交当前页草稿：不点“更新当前页”直接保存全部，也必须导出 textarea 里的新文字
    const items = commitPosterDraft() ?? poster.items
    const clean = (x: string): string => x.replace(/[\u200B-\u200D\u2060\uFEFF]/g, '').trim()
    if (!items.some((x) => clean(x))) { flash('没有可保存的内容（当前页为空）'); return }
    setPosterSaving(true)
    const stamp = Date.now().toString(36)
    let ok = 0
    let skipped = 0
    const failed: number[] = []
    try {
      for (let i = 0; i < items.length; i++) {
        if (!clean(items[i])) { skipped++; continue }
        flash(`正在保存 ${i + 1}/${items.length}…`)
        try {
          const url = renderPoster(items[i], poster.title, poster.emoji, i + 1, items.length)
          const r = await island.saveImageQuick(url, `金句_${posterFileBase()}_${stamp}_${String(i + 1).padStart(2, '0')}`, 'png')
          // 写盘成功不等于图片有效：读回尺寸为 0 也按失败处理（与卡片导出同一口径）
          if (r.ok && (typeof r.width !== 'number' || typeof r.height !== 'number' || r.width <= 0 || r.height <= 0)) failed.push(i + 1)
          else if (r.ok) ok++
          else failed.push(i + 1)
        } catch { failed.push(i + 1) }
        await new Promise<void>((res) => setTimeout(res, 0))
      }
      const skipNote = skipped ? `，跳过 ${skipped} 个空白页` : ''
      flash(ok ? `✓ 已保存 ${ok}/${items.length - skipped} 张海报${failed.length ? `（第 ${failed.join('、')} 张失败）` : ''}${skipNote}` : `保存失败${failed.length ? `（第 ${failed.join('、')} 张）` : ''}${skipNote}`)
    } finally { setPosterSaving(false) }
  }

  /** 金句海报渲染：6 套视觉语言 × 横/竖两画幅（不是只跟随便签色） */
  /** 金句海报渲染：6 套视觉语言 × 横/竖画幅；支持单句、段落与列表三种布局 */
  const renderPoster = (text: string, title: string, emoji: string, pageNo = 1, total = 1): string => {
    // 零宽字符/纯空白不能生成“看起来空白”的海报
    text = text.replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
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
      sub = 'rgba(244,241,232,.72)'
      const orb = ctx.createRadialGradient(W * 0.85, H * 0.15, 0, W * 0.85, H * 0.15, 420)
      orb.addColorStop(0, 'rgba(255,255,255,.14)'); orb.addColorStop(1, 'rgba(255,255,255,0)')
      ctx.fillStyle = orb; ctx.fillRect(0, 0, W, H)
      const orb2 = ctx.createRadialGradient(W * 0.08, H * 0.92, 0, W * 0.08, H * 0.92, posterTall ? 460 : 340)
      orb2.addColorStop(0, 'rgba(255,255,255,.07)'); orb2.addColorStop(1, 'rgba(255,255,255,0)')
      ctx.fillStyle = orb2; ctx.fillRect(0, 0, W, H)
    } else if (sid === 'ink') {
      ctx.fillStyle = '#101010'; ctx.fillRect(0, 0, W, H)
      ctx.strokeStyle = 'rgba(240,180,41,.5)'; ctx.lineWidth = 2
      ctx.strokeRect(26, 26, W - 52, H - 52)
      accent = '#f0b429'
    } else if (sid === 'paper') {
      ctx.fillStyle = '#f7f2ea'; ctx.fillRect(0, 0, W, H)
      ink = '#2f2a24'; sub = '#6b5f50'; accent = '#b5322a'; align = 'center'
      // 宣纸：淡淡墨晕 + 双层内框 + 纸纤维，不再只靠一条顶线
      const wash = ctx.createRadialGradient(W * 0.5, H * 0.42, 20, W * 0.5, H * 0.42, posterTall ? 520 : 400)
      wash.addColorStop(0, 'rgba(47,42,36,.055)'); wash.addColorStop(0.65, 'rgba(47,42,36,.018)'); wash.addColorStop(1, 'rgba(47,42,36,0)')
      ctx.fillStyle = wash; ctx.fillRect(0, 0, W, H)
      ctx.strokeStyle = 'rgba(47,42,36,.2)'; ctx.lineWidth = 1
      ctx.strokeRect(34, 34, W - 68, H - 68)
      ctx.strokeStyle = 'rgba(47,42,36,.08)'
      ctx.strokeRect(44, 44, W - 88, H - 88)
      ctx.fillStyle = 'rgba(181,50,42,.24)'
      ctx.fillRect(58, 120, 2, H - 240)
      let seed = 20261206
      const rnd = (): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
      for (let i = 0; i < 900; i++) {
        ctx.fillStyle = `rgba(120,100,70,${0.02 + rnd() * 0.03})`
        ctx.fillRect(rnd() * W, rnd() * H, 2, 2)
      }
      // 小竖章：摘 / 录，放在页眉上方，不压首行
      const sealX = W - pad - 44
      const sealY = pad - 40
      ctx.fillStyle = accent; ctx.fillRect(sealX, sealY, 44, 64)
      ctx.fillStyle = '#fff'; ctx.font = font(700, 22); ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
      ctx.fillText('摘', sealX + 22, sealY + 20)
      ctx.fillText('录', sealX + 22, sealY + 44)
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'
    } else if (sid === 'cream') {
      ctx.fillStyle = '#fbf4e6'; ctx.fillRect(0, 0, W, H)
      ink = '#2e2718'; sub = '#7d6f52'; accent = '#b07a2a'
      ctx.fillStyle = '#b07a2a'; ctx.fillRect(pad - 34, 90, 6, H - 180)
      ctx.fillStyle = 'rgba(176,122,42,.28)'; ctx.fillRect(pad - 20, 90, 1, H - 180)
    } else if (sid === 'sea') {
      ctx.fillStyle = '#eef4f5'; ctx.fillRect(0, 0, W, H)
      ink = '#1f2a2a'; sub = '#5f7373'; accent = '#2e7d7a'
      const glow = ctx.createRadialGradient(W * 0.82, H * 0.2, 20, W * 0.82, H * 0.2, posterTall ? 460 : 360)
      glow.addColorStop(0, 'rgba(46,125,122,.18)'); glow.addColorStop(1, 'rgba(46,125,122,0)')
      ctx.fillStyle = glow; ctx.fillRect(0, 0, W, H)
      // 右下同心弧：海盐风格的水纹层次
      ctx.save(); ctx.strokeStyle = 'rgba(46,125,122,.13)'; ctx.lineWidth = 1.5
      for (let i = 0; i < 3; i++) { ctx.beginPath(); ctx.arc(W * 0.92, H * 0.94, 130 + i * 58, Math.PI, Math.PI * 1.5); ctx.stroke() }
      ctx.restore()
    } else if (sid === 'signal') {
      ctx.fillStyle = '#f5f6f2'; ctx.fillRect(0, 0, W, H)
      ink = '#1e2731'; sub = '#5f6a76'; accent = '#2f5ea7'
      ctx.fillStyle = accent
      for (let i = 0; i < 3; i++) ctx.fillRect(W - pad - i * 14, 64 + (i % 2) * 6, 2, 22)
      ctx.fillStyle = 'rgba(30,39,49,.12)'
      for (let i = 0; i < 7; i++) ctx.fillRect(pad, H - 96 - i * 9, 26, 1)
      ctx.fillStyle = 'rgba(47,94,167,.16)'
      for (let r = 0; r < 3; r++) for (let c = 0; c < 6; c++) {
        ctx.beginPath(); ctx.arc(W - pad - c * 11, H - 88 - r * 11, 1.6, 0, Math.PI * 2); ctx.fill()
      }
    } else if (sid === 'editorial') {
      ctx.fillStyle = '#faf9f6'; ctx.fillRect(0, 0, W, H)
      ink = '#1a1a1a'; sub = '#6f6f6f'; accent = '#0e7d5e'
      const attrY = H - (posterTall ? 210 : 108)
      ctx.fillStyle = 'rgba(26,26,26,.16)'
      // 底框线与出处行留足 16px 以上字墨间距；顶线由公共 topY 绘制，避免“双线”
      ctx.fillRect(pad, attrY - 42, W - pad * 2, 1)
      ctx.fillStyle = 'rgba(14,125,94,.5)'
      ctx.fillRect(pad, attrY - 76, 46, 3)
      ctx.fillStyle = '#0e7d5e'
      ctx.fillRect(W - pad - 10, pad + 26, 10, 10)
    } else {
      ctx.fillStyle = '#f4efe4'; ctx.fillRect(0, 0, W, H)
      ink = '#2b2620'; sub = '#6f5f48'; accent = '#8a5a2b'
      // 信笺横线不在这里铺：正文分页后行高不同，固定 44px 的线会穿过文字。
      // 真正的横线在下面的每个正文分支里按该行 baseline 画（见 letterRule）。
      ctx.fillStyle = 'rgba(43,38,32,.2)'
      ctx.fillRect(W - pad - 90, pad, 1, 54)
    }

    // 强调色覆盖：版式底色不变，只换强调色（深色版式用亮变体）
    const accentPreset = POSTER_ACCENTS.find((a) => a.id === posterAccent)
    if (accentPreset && accentPreset.id !== 'auto') accent = sid === 'ink' || sid === 'dusk' ? accentPreset.dark : accentPreset.light
    // 视觉层：竖排刊名（杂志脊标）；固定落在装订沟里，绝不压内框线
    ctx.save()
    ctx.translate(15, H / 2)
    ctx.rotate(Math.PI / 2)
    ctx.fillStyle = sub
    ctx.globalAlpha = 0.8
    ctx.font = font(500, 13)
    const spineCtx = ctx as unknown as { letterSpacing: string }
    try { spineCtx.letterSpacing = '4px' } catch { /* 老内核忽略 */ }
    ctx.textAlign = 'center'
    ctx.fillText('AGENTIC ISLAND · NOTES', 0, 0)
    ctx.restore()

    // 手动海报是成品图：剥掉 Markdown 标记（与分页器共用 posterStripMd）
    const rawLines = text.split(String.fromCharCode(10)).map(posterStripMd).filter(Boolean)
    // 空行分段：长文按段落排版，段间留白（不能把多段拼成一整块）；中文硬折行不插空格
    const paras = text.split(/\n\s*\n/).map((p) => softJoin(p.split(String.fromCharCode(10)).map(posterStripMd).filter(Boolean))).filter(Boolean)
    const isList = rawLines.length >= 2 && rawLines.every((l) => /^[-•*] |^[0-9]+[.)、] /.test(l))
    // 编号列表跨页时保留原编号（否则第 2 页会从 01 重新开始）
    const listNums = rawLines.map((l) => {
      const m = /^([0-9]{1,3})[.)、]\s+/.exec(l)
      return m ? Number(m[1]) : null
    })
    const keepNums = listNums.every((n) => n !== null)
    const items = rawLines.map((l) => l.replace(/^[-•*] /, '').replace(/^[0-9]+[.)、] /, '').trim()).filter(Boolean)
    // 逐行文本（诗句/多条引语）：保留换行，不拼成一段
    const preserveLines = !isList && rawLines.length >= 2 && rawLines.every((l) => [...l].length <= 90)
    const maxW = W - pad * 2
    const wrap = (value: string, f: string, width: number): string[] => posterWrapLines(ctx, value, f, width)
    /** 信笺横线：画在该行 baseline 下方一点点，跟着实际行高走，不再固定 44px 穿字 */
    const letterRule = (y: number, size: number): void => {
      if (sid !== 'letter') return
      ctx.save()
      ctx.fillStyle = 'rgba(43,38,32,.075)'
      ctx.fillRect(pad, y + size * 0.34, maxW, 1)
      ctx.restore()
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
      ctx.fillText(String(pageNo).padStart(2, '0') + ' / ' + String(total).padStart(2, '0'), W - pad, H - (posterTall ? 160 : 62))
      ctx.restore()
    }

    const availTop = pad + 74 + 26
    const availBottom = H - (posterTall ? 270 : 165)
    const availH = Math.max(200, availBottom - availTop)
    // 正文最后一条 baseline：页脚装饰用它定位，而不是靠“下一行”
    let contentBottom = availTop
    if (isList && items.length) {
      const top = topY()
      let fsz = items.length <= 3 ? 48 : items.length <= 5 ? 42 : 36
      const layout = (size: number): { rows: string[][]; total: number } => {
        const rows = items.map((it) => wrap(it, font(serif ? 600 : 700, size), maxW - 74))
        const total = rows.reduce((sum, r) => sum + r.length, 0) * size * 1.58 + (items.length - 1) * size * 0.5
        return { rows, total }
      }
      let laid = layout(fsz)
      while (laid.total > availH && fsz > 20) { fsz -= 2; laid = layout(fsz) }
      const rowsCount = Math.max(1, laid.rows.reduce((sum, r) => sum + r.length, 0))
      // 到 20px 仍略超时压行距（不低于 1.22 倍），保证最后一条 baseline 不越过下边界
      const gap = Math.min(fsz * 0.5, ((availH - 26) * 0.18) / Math.max(1, items.length - 1))
      const lineH = Math.max(fsz * 1.22, Math.min(fsz * 1.58, (availH - 26 - (items.length - 1) * gap) / rowsCount))
      const blockH = rowsCount * lineH + (items.length - 1) * gap
      let blockX = pad
      if (sid === 'paper') {
        // 竖版列表整块水平居中：先量最宽一行，再把这组（编号列 + 正文）放到页面中轴
        let widest = 0
        ctx.font = font(serif ? 600 : 700, fsz)
        for (const rows of laid.rows) for (const line of rows) widest = Math.max(widest, ctx.measureText(line).width)
        blockX = Math.max(pad, Math.round((W - (74 + widest)) / 2))
      }
      const inkH = Math.max(fsz, (rowsCount - 1) * lineH + fsz * 1.05 + (items.length - 1) * gap)
      let y = top + Math.max(14, (availH - inkH) / 2) + fsz * 0.8
      ctx.textAlign = 'left'
      ctx.save()
      ctx.globalAlpha = 0.28
      ctx.fillStyle = accent
      ctx.fillRect(blockX + 56, y - fsz * 0.7, 1.5, Math.max(20, blockH))
      ctx.restore()
      for (let i = 0; i < items.length; i++) {
        ctx.fillStyle = accent
        ctx.font = font(800, fsz * 0.7)
        ctx.fillText(String(keepNums ? listNums[i] : i + 1).padStart(2, '0'), blockX, y)
        ctx.fillStyle = ink
        const lines = laid.rows[i] || []
        ctx.font = font(serif ? 600 : 700, fsz)
        for (const line of lines) {
          letterRule(y, fsz)
          ctx.fillText(line, blockX + 74, y)
          contentBottom = y
          y += lineH
        }
        y += gap
      }
    } else {
      const para = softJoin(rawLines)
      const len = [...para].length
      if (len <= (posterTall ? 220 : 150) && !preserveLines) {
        // 金句：字体按长度自适应；引号、正文、收束标签作为一组垂直居中
        const top = topY()
        const maxQ = posterTall ? 132 : 112
        let qSize = len <= 24 ? (posterTall ? 104 : 96) : len <= 60 ? (posterTall ? 82 : 72) : len <= 120 ? (posterTall ? 62 : 54) : (posterTall ? 48 : 42)
        const wrapAt = (size: number): string[] => wrap(para, font(serif ? 600 : 700, size), maxW)
        let lines = wrapAt(qSize)
        // 短句：在可用高度内挑断行最均衡的字号，避免「8 字 + 4 字」这种大拖小
        if (len <= 40) {
          let best = qSize
          let bestLines = lines
          let bestScore = -1
          for (let size = qSize; size <= maxQ; size += 4) {
            const ls = wrapAt(size)
            if (ls.length > 3) continue
            const lens = ls.map((l) => [...l].length)
            // 行首是「的/了/是/在…」这类黏着字时读感很别扭：同等均衡度下优先避开
            const sticky = /^[的了着地得是在和与而但就也都又还把被]/.test(ls[1] || '') ? 0.55 : 1
            const score = (Math.min(...lens) / Math.max(...lens)) * sticky
            const h = size * 1.6 + (ls.length - 1) * size * 1.45 + size * 0.3 + 58
            if (h > availH) continue
            if (score > bestScore + 0.02) { bestScore = score; best = size; bestLines = ls }
          }
          qSize = best
          lines = bestLines
        }
        // 引号墨迹 + 正文 + 收束标签作为一组：按“看得见的墨迹”而不是行盒来居中
        const visualH = (s: number, ls: string[]): number => s * 1.6 + (ls.length - 1) * s * 1.45 + s * 0.3 + 58
        while (visualH(qSize, lines) > availH && qSize > 22) {
          qSize -= 2
          lines = wrapAt(qSize)
        }
        // 末行明显短于最长行（<35%）时也降档重排：不只处理 1-2 个字的孤字
        const tooShortTail = (ls: string[]): boolean => {
          if (ls.length < 2) return false
          const lens = ls.map((l) => [...l].length)
          return lens[lens.length - 1] < Math.max(...lens) * 0.35
        }
        while (tooShortTail(lines) && qSize > 22) {
          qSize -= 4
          lines = wrapAt(qSize)
        }
        const startY = top + Math.max(0, (availH - visualH(qSize, lines)) / 2)
        const firstBaseline = startY + qSize * 1.6
        // 引号以首行 baseline 为锚：baseline 高出 0.95 个字号，墨迹底与正文至少留 0.1 字高
        ctx.save()
        ctx.globalAlpha = 0.92
        ctx.fillStyle = accent
        ctx.font = font(800, Math.round(qSize * 0.85))
        ctx.textAlign = align
        ctx.fillText('“', align === 'center' ? W / 2 : pad - 4, firstBaseline - qSize * 0.95)
        ctx.restore()
        ctx.font = font(serif ? 600 : 700, qSize)
        ctx.textAlign = align
        const x = align === 'center' ? W / 2 : pad
        let y = firstBaseline
        ctx.fillStyle = ink
        for (const line of lines) {
          letterRule(y, qSize)
          ctx.fillText(line, x, y)
          contentBottom = y
          y += qSize * 1.45
        }
        // 收束装饰贴着末行 baseline，不再挂在“下一行 + 1.4 行”后面
        const lastBaseline = contentBottom
        if (lastBaseline + 70 <= availBottom + 8) {
          const cx = align === 'center' ? W / 2 : pad
          ctx.fillStyle = accent
          ctx.fillRect(align === 'center' ? cx - 32 : pad, lastBaseline + 30, 64, 4)
          ctx.fillStyle = sub
          ctx.font = font(600, 18)
          ctx.textAlign = align
          ctx.fillText('Q U O T E  ·  摘 录', cx, lastBaseline + 58)
        }
      } else if (preserveLines) {
        // 逐行排版：每条一行（超宽再折）；只给短诗/短句居中，长文统一左对齐，左右边界不跳
        const top = topY()
        const paperCenter = sid === 'paper' && rawLines.length <= 4
        const boxW = paperCenter ? maxW - 80 : maxW - 10
        let fsz = posterTall ? 48 : 40
        const layoutLines = (size: number): string[][] => rawLines.map((l) => wrap(l, font(400, size), boxW))
        let rows = layoutLines(fsz)
        const total = (): number => rows.reduce((sum, r) => sum + r.length, 0) * fsz * 1.7 + (rawLines.length - 1) * 12
        while (total() > availH && fsz > 18) { fsz -= 2; rows = layoutLines(fsz) }
        const rowsCount = Math.max(1, rows.reduce((sum, r) => sum + r.length, 0))
        const gap = 12
        const lineH = Math.min(fsz * 1.7, Math.max(fsz * 1.26, (availH - 34 - (rawLines.length - 1) * gap) / rowsCount))
        const inkH = Math.max(fsz, (rowsCount - 1) * lineH + fsz * 1.05 + (rawLines.length - 1) * gap)
        let y = top + Math.max(14, (availH - inkH) / 2) + fsz * 0.8
        const lineStart = y
        ctx.textAlign = paperCenter ? 'center' : 'left'
        ctx.fillStyle = ink
        ctx.font = font(400, fsz)
        for (let i = 0; i < rows.length; i++) {
          for (const line of rows[i]) {
            letterRule(y, fsz)
            ctx.fillText(line, paperCenter ? W / 2 : pad + 10, y)
            contentBottom = y
            y += lineH
          }
          y += gap
        }
        if (!paperCenter) {
          ctx.fillStyle = accent
          ctx.fillRect(pad - 16, lineStart - fsz, 3, Math.max(24, contentBottom - lineStart + fsz))
        }
      } else if (paras.length > 1) {
        // 多段落长文：逐段排版 + 段间距；长文统一左对齐（宣纸也不逐段居中）
        const top = topY()
        const boxW = maxW - 10
        let pSize = posterTall ? 38 : 34
        const layoutParas = (size: number): { rows: string[][]; total: number } => {
          const rows = paras.map((p) => wrap(p, font(400, size), boxW))
          const total = rows.reduce((sum, r) => sum + r.length * size * 1.75, 0) + (paras.length - 1) * size * 0.9
          return { rows, total }
        }
        let laid = layoutParas(pSize)
        while (laid.total > availH && pSize > 18) { pSize -= 2; laid = layoutParas(pSize) }
        const rowsCount = Math.max(1, laid.rows.reduce((sum, r) => sum + r.length, 0))
        const gap = pSize * 0.9
        const lineH = Math.min(pSize * 1.75, Math.max(pSize * 1.3, (availH - 34 - (paras.length - 1) * gap) / rowsCount))
        const inkH = Math.max(pSize, (rowsCount - 1) * lineH + pSize * 1.05 + (paras.length - 1) * gap)
        let y = top + Math.max(14, (availH - inkH) / 2) + pSize * 0.8
        const paraStart = y
        ctx.textAlign = 'left'
        ctx.fillStyle = ink
        ctx.font = font(400, pSize)
        for (const rows of laid.rows) {
          for (const line of rows) {
            letterRule(y, pSize)
            ctx.fillText(line, pad + 10, y)
            contentBottom = y
            y += lineH
          }
          y += gap
        }
        ctx.fillStyle = accent
        ctx.fillRect(pad - 16, paraStart - pSize, 3, Math.max(24, contentBottom - paraStart + pSize))
      } else if (!posterTall) {
        // 横版长文：不硬套「大标题 + 正文」（720 高放不下），整段排成克制的正文页
        const top = topY()
        let pSize = len <= 260 ? 34 : 30
        let pFont = font(400, pSize)
        let pLines = wrap(para, pFont, maxW)
        while (pLines.length * pSize * 1.68 > availH && pSize > 18) {
          pSize -= 2
          pFont = font(400, pSize)
          pLines = wrap(para, pFont, maxW)
        }
        const lineH = Math.min(pSize * 1.68, Math.max(pSize * 1.26, (availH - 34) / Math.max(1, pLines.length)))
        const inkH = Math.max(pSize, (pLines.length - 1) * lineH + pSize * 1.05)
        let y = top + Math.max(14, (availH - inkH) / 2) + pSize * 0.8
        ctx.textAlign = 'left'
        ctx.fillStyle = ink
        ctx.font = pFont
        for (const line of pLines) {
          letterRule(y, pSize)
          ctx.fillText(line, pad, y)
          contentBottom = y
          y += lineH
        }
      } else {
        const top = topY()
        // 只有「首句完整且够短」才提升为大标题；无标点长段不再硬切 48 字当标题
        const sentenceMatch = para.match(/^[^。！？!?]+[。！？!?]/)
        const sentence = (sentenceMatch ? sentenceMatch[0] : '').trim()
        const canHead = !!sentence && [...sentence].length <= 32
        const headText = canHead ? sentence : ''
        const rest = canHead ? para.slice(sentence.length).trim() : para
        let hSize = 62
        let hLines: string[] = []
        if (headText) {
          hLines = wrap(headText, font(700, hSize), maxW)
          while (hLines.length > 3 && hSize > 38) { hSize -= 2; hLines = wrap(headText, font(700, hSize), maxW) }
        }
        let bSize = posterTall ? 40 : 33
        let bFont = font(400, bSize)
        let bLines = wrap(rest, bFont, maxW)
        const totalAt = (): number => (headText ? hLines.length * hSize * 1.34 + 28 + 5 + 50 : 0) + bLines.length * bSize * 1.76
        while (totalAt() > availH && bSize > 16) {
          bSize -= 2
          bFont = font(400, bSize)
          bLines = wrap(rest, bFont, maxW)
        }
        while (totalAt() > availH && hSize > 26) {
          hSize -= 2
          hLines = wrap(headText, font(700, hSize), maxW)
        }
        let y = top + Math.max(16, (availH - totalAt()) / 2)
        ctx.textAlign = 'left'
        if (headText) {
          ctx.fillStyle = ink
          ctx.font = font(700, hSize)
          for (const line of hLines) { ctx.fillText(line, pad, y); y += hSize * 1.34 }
          y += 28
          ctx.fillStyle = accent
          ctx.fillRect(pad, y, 64, 5)
          y += 50
        }
        if (bLines.length) {
          ctx.fillStyle = ink
          ctx.font = bFont
          for (const line of bLines) {
            letterRule(y, bSize)
            ctx.fillText(line, pad, y)
            contentBottom = y
            y += bSize * 1.76
          }
        }
      }
    }
    // 页脚上方的发型线：与出处行字墨保持 16px 以上；editorial/letter 自己已有框线
    const attrY = H - (posterTall ? 210 : 108)
    if (sid !== 'editorial' && sid !== 'letter') {
      ctx.fillStyle = sid === 'dusk' || sid === 'ink' ? 'rgba(255,255,255,.14)' : 'rgba(0,0,0,.12)'
      ctx.fillRect(pad, attrY - 40, maxW, 1)
    }
    pageTag()

    // 出处与品牌：只有用户/AI 真正给了标题才画“——”；自动标题是首句摘要，不能冒充出处
    const paperStyle = sid === 'paper'
    ctx.textAlign = paperStyle ? 'center' : 'left'
    const ax = paperStyle ? W / 2 : pad
    const bodyNorm = rawLines.join('').replace(/[^\p{L}\p{N}]/gu, '')
    const titleNorm = title.replace(/[^\p{L}\p{N}]/gu, '')
    const titleDup = titleNorm.length >= 4 && bodyNorm.includes(titleNorm)
    const attrRaw = !posterTitleAuto && !titleDup && title && title !== '文字海报' ? `—— ${emoji} ${title}` : ''
    if (attrRaw) {
      ctx.fillStyle = sub
      let aSize = 25
      ctx.font = font(400, aSize)
      while (ctx.measureText(attrRaw).width > maxW && aSize > 19) { aSize -= 1; ctx.font = font(400, aSize) }
      ctx.fillText(attrRaw, ax, attrY)
    }
    ctx.fillStyle = accent
    ctx.font = font(600, 21)
    ctx.fillText('AGENTIC ISLAND · 金句海报', ax, H - (posterTall ? 160 : 62))
    return c.toDataURL('image/png')
  }


  /** 当前页导出用：先提交草稿，再按最新 items 渲染（保存/复制不能拿旧 preview） */
  const currentPosterExport = (): string => {
    if (!poster) return ''
    if (posterEditMode === 'source' && posterDraft.trim() && posterDraft.trim() !== posterSourceText.trim()) {
      flash('全文还有未生成分页的改动，请先点「AI 美化排版」或「仅分页」')
      return ''
    }
    const items = commitPosterDraft() ?? poster.items
    const text = items[posterIdx] || ''
    return text.replace(/[\u200B-\u200D\u2060\uFEFF]/g, '').trim()
      ? renderPoster(text, poster.title, poster.emoji, posterIdx + 1, items.length)
      : ''
  }


  /** 海报 dataURL 只在海报/风格/画幅/字体就绪变化时重算：渲染体里直接 toDataURL 会让每次重渲染都跑 PNG 编码 */
  const posterText = poster?.items[posterIdx] || ''
  // 标题输入是低频视觉变化：延迟一帧用低优先级值重绘，避免每敲一个字就重编码 1080×1440 PNG
  const posterTitleView = useDeferredValue(poster?.title || '')
  const posterUrl = useMemo(() => (poster && posterText ? renderPoster(posterText, posterTitleView, poster.emoji, posterIdx + 1, poster.items.length) : ''), [posterText, posterTitleView, poster?.emoji, posterIdx, poster?.items.length, posterStyle, posterTall, posterFonts, posterAccent, posterTitleAuto])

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
              const id = Number(x.id)
              if (!Number.isFinite(id) || !untagged.some((u) => u.id === id) || !Array.isArray(x.tags)) return
              // 只接受字符串标签：对象/数字曾直接写进 notes.tags，渲染时 React 白屏
              const clean = (x.tags as unknown[]).filter((t): t is string => typeof t === 'string').map((t) => t.trim()).filter(Boolean).slice(0, 3)
              if (!clean.length) return
              p.onPatch(id, (cur) => ({ tags: [...new Set([...cur.tags, ...clean])].slice(0, 4) }))
              cnt++
            })
            flash(cnt ? `✓ 已为 ${cnt} 条便签打标签` : 'AI 没有匹配到当前便签（id 可能失效），未写入')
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
    if (!readNote) return
    // 阅读浮层持有快照：卡片上的 AI 改写/插入完成后要跟随最新便签，否则显示旧内容
    const live = p.notes.find((n) => n.id === readNote.id)
    if (!live) { setReadNote(null); return }
    if (live.md !== readNote.md || live.title !== readNote.title || live.tags !== readNote.tags) setReadNote(live)
  }, [p.notes, readNote])
  useEffect(() => {
    if (aiMenuId == null && appendId == null) return
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') { setAiMenuId(null); setAppendId(null) } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [aiMenuId, appendId])
  useEffect(() => {
    if (!readSel) return
    // 选区工具条坐标是选区瞬间的快照：滚动/缩放后必须收起，否则会浮在无关段落上且仍用旧选区跑 AI
    const clear = (): void => setReadSel(null)
    window.addEventListener('scroll', clear, true)
    window.addEventListener('resize', clear)
    return () => { window.removeEventListener('scroll', clear, true); window.removeEventListener('resize', clear) }
  }, [readSel])
  useEffect(() => {
    if (!overlayOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return
      e.stopPropagation()
      if (readNote) {
        // 分层关闭：先收 AI 结果面板，再清选区，最后才退出阅读
        if (readAiOut) setReadAiOut(null)
        else if (readSel) setReadSel(null)
        else closeRead()
      }
      else if (flashOpen) setFlashOpen(false)
      else if (showOpen) setShowOpen(false)
      else if (poster) closePoster()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [overlayOpen, readNote, readAiOut, readSel, flashOpen, showOpen, poster, posterCloseArm, posterDraft, posterSaving])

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
    const fenceFlags: boolean[] = []
    outsideFence(md, (_l, _i, inFence) => { fenceFlags.push(inFence) })
    // 代码块里出现同样的标记行时不能改写（否则会把用户代码里的示例当成 AI 区块）
    const idx = lines.findIndex((l, i) => !fenceFlags[i] && l.startsWith(marker))
    if (idx === -1) return `${line}\n\n${md}`
    lines[idx] = line
    return lines.join('\n')
  }
  const upsertSection = (md: string, marker: string, content: string): string => {
    const lines = md.split('\n')
    const fenceFlags: boolean[] = []
    outsideFence(md, (_l, _i, inFence) => { fenceFlags.push(inFence) })
    const idx = lines.findIndex((l, i) => !fenceFlags[i] && l.startsWith(marker))
    if (idx === -1) return `${md.trimEnd()}\n\n${content}`
    let end = idx + 1
    while (end < lines.length && !(fenceFlags[end] !== true && /^#{1,2}\s/.test(lines[end]))) end++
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
          const latest = pRef.current.notes.find((x) => x.id === n.id)
          if (!out) flash('AI 没有返回润色结果，已保留原文')
          else if (tooShort(source, out)) flash('AI 输出明显短于原文，已保留原文（可重试或分段润色）')
          else if (!latest || latest.md !== n.md) flash('正文在润色期间已修改，本次结果未应用；请重试')
          else {
            p.onPatch(n.id, (cur) => cur.md === n.md ? { md: out } : {})
            flash('✓ 已润色')
          }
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
          const latest = pRef.current.notes.find((x) => x.id === n.id)
          if (!title) flash('AI 未返回有效标题')
          else if (!latest || latest.md !== n.md) flash('正文在生成标题期间已修改，本次结果未应用；请重试')
          else {
            p.onPatch(n.id, (cur) => cur.md === n.md ? { emoji, title: [...title].slice(0, 40).join('') } : {})
            flash('✓ 已更新标题')
          }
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
    // undefined = 全部未删除；空数组 = 当前视图没有匹配项（不能退化成导出全库）
    const list = ids === undefined ? p.notes.filter((n) => !n.trashed) : p.notes.filter((n) => ids.includes(n.id))
    if (!list.length) { flash('当前视图没有可导出的便签'); return }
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
    cancelAiSearch()
    setQuery(''); setAiIds(null); setTagFilter(''); setColorFilter(''); setStarOnly(false); setShowTrash(false)
    setRecentOnly(false); setNoTagOnly(false); setLaterOnly(false)
    // 画廊只显示有图片的便签：随机到的便签没图就切回瀑布流，否则滚动目标不存在
    if (layout === 'gallery' && !noteCoverSrc(n.md)) setLayout('grid')
    keepExpandedRef.current = true
    const aim = sortedLiveNotes().findIndex((x) => x.id === n.id) + NOTE_PAGE
    jumpAimRef.current = Math.max(NOTE_PAGE, aim)
    setVisibleCount(jumpAimRef.current)
    setTimeout(() => { keepExpandedRef.current = false }, 900)
    setFocusId(n.id); setTimeout(() => setFocusId(null), 2600)
    setTimeout(() => document.getElementById('note-' + n.id)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 80)
  }

  // ④ 双链跳转：按标题定位便签并高亮滚动
  const jumpToTitle = (title: string): void => {
    cancelAiSearch()
    const target = p.notes.find((n) => !n.trashed && n.title.trim().toLowerCase() === title.trim().toLowerCase())
    if (!target) { flash(`没有名为「${title}」的便签`); return }
    // 清掉全部筛选，否则目标可能在当前视图里被过滤掉，滚动"跳了个寂寞"
    setQuery(''); setAiIds(null); setTagFilter(''); setColorFilter(''); setStarOnly(false); setShowTrash(false)
    setRecentOnly(false); setNoTagOnly(false); setLaterOnly(false)
    if (layout === 'gallery' && !noteCoverSrc(target.md)) setLayout('grid')
    setGraphOpen(false)
    keepExpandedRef.current = true
    const aim = sortedLiveNotes().findIndex((x) => x.id === target.id) + NOTE_PAGE
    jumpAimRef.current = Math.max(NOTE_PAGE, aim)
    setVisibleCount(jumpAimRef.current)
    setTimeout(() => { keepExpandedRef.current = false }, 900)
    setFocusId(target.id); setTimeout(() => setFocusId(null), 2200)
    setTimeout(() => document.getElementById('note-' + target.id)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 70)
  }
  // 稳定引用：卡片 Markdown 是 memo 组件，内联回调每次新建会让整页卡片重解析
  const jumpToTitleRef = useRef(jumpToTitle)
  jumpToTitleRef.current = jumpToTitle
  const jumpToTitleStable = useCallback((t: string) => jumpToTitleRef.current(t), [])

  // 清掉所有会藏住新便签的筛选，并回到"最新创建"排序
  const showNewest = (): void => {
    cancelAiSearch()
    setQuery(''); setAiIds(null); setTagFilter(''); setColorFilter(''); setStarOnly(false)
    setRecentOnly(false); setNoTagOnly(false); setLaterOnly(false); setShowTrash(false)
    setSortBy('created')
    // 不要为了“看得见新便签”把全库挂载：新便签排在最前，120 条足够；否则一次生成后整库重解析全文
    setVisibleCount(NOTE_PAGE)
    setTimeout(() => { keepExpandedRef.current = false }, 900)
  }
  // 模板/日记/收集箱等新建后立即定位：否则被当前筛选/排序藏住时看起来像点击没反应
  const revealNote = (n: StickyNote): void => {
    showNewest()
    // 日记/模板目标可能在首屏 8 条之外：展开到目标索引，避免“点了没反应”
    const idx = sortedLiveNotes().findIndex((x) => x.id === n.id)
    const aim = Math.max(NOTE_PAGE, idx >= 0 ? idx + NOTE_PAGE : NOTE_PAGE)
    jumpAimRef.current = aim
    setVisibleCount(aim)
    if (layout === 'gallery' && !noteCoverSrc(n.md)) setLayout('grid')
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
    setEditId(n.id); setDraft({ ...n }); editBaseRef.current = { md: n.md, title: n.title, emoji: n.emoji, color: n.color, tagText: n.tags.join(' ') }; setTagText(n.tags.join(' ')); setPreview(false); setTplOpen(false)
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
      const t = (await island.clipReadText()).trim()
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
    const seq = ++readAiSeqRef.current
    setReadAiBusy(kind)
    try {
      const system = kind === 'annotate'
        ? '你是严谨的阅读批注助手。为下面文字写 Markdown 批注：先用 1 句说清它在讲什么，再用 2-4 条指出关键概念、关键论据、可能的疑问或反例；不超过 350 字。只输出批注正文。'
        : kind === 'summary'
          ? '你是精炼的阅读助手。提炼下面内容的核心：3-5 条要点 + 一句结论，用 Markdown，不超过 300 字。只输出结果。'
          : '从下面内容里提炼 1-3 句最有价值的原句（可轻度精简），每句一行，用 Markdown 引用块（> 开头）。只输出引用块。'
      const r = await p.onAI(system, target)
      // 关掉阅读/再次发起后，旧请求不能覆盖新结果
      if (seq !== readAiSeqRef.current) return
      if (!r.ok || !r.text) { flash(r.error || `${label}失败`); return }
      setReadAiOut({ title: label, md: r.text.trim(), noteId: note.id })
      setReadSel(null)
    } catch (err) {
      if (seq === readAiSeqRef.current) flash(`${label}失败：${err instanceof Error ? err.message : String(err)}`)
    } finally { if (seq === readAiSeqRef.current) setReadAiBusy('') }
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

  const graph = useMemo(() => buildGraphCached(p.notes), [p.notes])

  // 富文本工具栏：对选区包裹/插入 Markdown（用户无需手写语法）
  const wrapSel = (before: string, after = '', placeholder = '文字'): void => {
    const d = draftRef.current
    if (!d) return
    const ta = taRef.current
    // 预览态没有 textarea：先回到编辑，再追加到正文末尾（不能点了没反应）
    if (!ta) { setPreview(false); setDraft({ ...d, md: `${d.md}${before}${placeholder}${after}` }); return }
    const s = ta.selectionStart ?? d.md.length
    const e = ta.selectionEnd ?? d.md.length
    const sel = d.md.slice(s, e) || placeholder
    const md = d.md.slice(0, s) + before + sel + after + d.md.slice(e)
    setDraft({ ...d, md })
    requestAnimationFrame(() => { ta.focus(); ta.setSelectionRange(s + before.length, s + before.length + sel.length) })
  }
  const insertLine = (text: string): void => {
    const d = draftRef.current
    if (!d) return
    const ta = taRef.current
    if (!ta) setPreview(false)
    const s = ta?.selectionStart ?? d.md.length
    const pre = d.md.slice(0, s)
    const md = pre + (pre && !pre.endsWith('\n') ? '\n' : '') + text + '\n' + d.md.slice(s)
    setDraft({ ...d, md })
  }
  // 🖼 插图：本地图片压缩为 dataURL（最多 720px JPEG）嵌入便签
  const pickImage = (): void => {
    const owner = editIdRef.current
    void selectLocalFiles('image/*').then((files) => {
      const f = files[0]
      if (!f) return
      imageToCompactDataUrl(f).then((url) => {
        if (!url) return
        // 压缩是异步的：期间切到别的便签就不能把图片插进新便签
        if (editIdRef.current !== owner || !draftRef.current) { flash('已切换便签，图片未插入'); return }
        insertLine(`![${f.name.replace(/[[\]]/g, '')}](${url})`)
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
  const stats = useMemo(() => notesStats(p.notes), [p.notes])

  // 过滤：回收站 / AI 结果 / 关键词 / 标签 / 颜色 / 收藏，再排序
  const filtered = useMemo(() => {
    let list = p.notes.filter((n) => (showTrash ? n.trashed : !n.trashed))
    if (showTrash) {
      // 回收站也要能搜索（此前 query 被整个跳过）
      const q = deferredQuery.trim().toLowerCase()
      if (q) list = list.filter((n) => noteSearchText(n).includes(q))
    } else {
      if (aiIds) list = aiIds.map((id) => list.find((n) => n.id === id)).filter(Boolean) as StickyNote[]
      else if (query.trim()) {
        const q = deferredQuery.trim().toLowerCase()
        list = list.filter((n) => noteSearchText(n).includes(q))
      }
      if (tagFilter) list = list.filter((n) => n.tags.includes(tagFilter))
      if (colorFilter) list = list.filter((n) => n.color === colorFilter)
      if (starOnly) list = list.filter((n) => n.starred)
      if (recentOnly) list = list.filter((n) => n.createdAt > Date.now() - 7 * 86400_000)
      if (noTagOnly) list = list.filter((n) => n.tags.length === 0)
      if (laterOnly) list = list.filter((n) => n.later)
      if (layout === 'gallery') list = list.filter((n) => noteCoverSrc(n.md))
    }
    if (!aiIds) {
      const cmp = sortBy === 'title' ? (a: StickyNote, b: StickyNote) => a.title.localeCompare(b.title)
        : sortBy === 'updated' ? (a: StickyNote, b: StickyNote) => b.updatedAt - a.updatedAt
          : (a: StickyNote, b: StickyNote) => b.createdAt - a.createdAt
      list = [...list].sort((a, b) => Number(b.pinned || 0) - Number(a.pinned || 0) || cmp(a, b))
    }
    return list
  }, [p.notes, deferredQuery, aiIds, tagFilter, colorFilter, starOnly, showTrash, sortBy, recentOnly, noTagOnly, laterOnly, layout])

  // 回收站只按 query 过滤：进入时清掉普通视图的筛选，避免"回收站里点了筛选没反应、
  // 返回便签后却突然生效"的隐形状态。
  useEffect(() => {
    if (!showTrash) return
    setTagFilter(''); setColorFilter(''); setStarOnly(false); setRecentOnly(false); setNoTagOnly(false); setLaterOnly(false); setAiIds(null)
  }, [showTrash])
  // 筛选/视图变化时回到第一页；随机漫步/双链跳转要展开全部，不能被这里打回 120
  useEffect(() => {
    setVisibleCount(keepExpandedRef.current ? Math.min(99999, jumpAimRef.current ?? 99999) : NOTE_PAGE)
    if (keepExpandedRef.current) jumpAimRef.current = null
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
  /** 改关键词/清空时作废在途请求，同时解除 busy（只作废不清 busy 会让 AI 搜索永久卡在“…”） */
  const cancelAiSearch = (): void => { aiSearchSeq.current++; setAiBusy(false) }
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
  const draftPatch = (): Partial<StickyNote> | null => {
    if (!draft) return null
    const base = editBaseRef.current
    const tags = [...new Set(tagText.split(/[\s,，、]+/).filter(Boolean))].slice(0, 4)
    const patch: Partial<StickyNote> = {}
    if (!base || draft.md !== base.md) patch.md = draft.md
    if (!base || draft.title !== base.title) patch.title = draft.title.trim() || '未命名便签'
    if (!base || draft.emoji !== base.emoji) patch.emoji = draft.emoji
    if (!base || draft.color !== base.color) patch.color = draft.color
    if (!base || tagText !== base.tagText) patch.tags = tags
    return patch
  }
  draftPatchRef.current = draftPatch
  const flushDraft = (): void => {
    if (!draft || editId == null) return
    const patch = draftPatch()
    if (patch && Object.keys(patch).length) p.onPatch(draft.id, patch)
    clearNoteDraft(draft.id)
  }
  const startEdit = (n: StickyNote): void => {
    setAiMenuId(null); setAppendId(null)
    if (n.locked) { flash('便签已锁定，先解锁再编辑'); return }
    // 编辑目标不在当前分页窗口时先展开到它，否则编辑卡被卸载，看起来点了没反应
    const editIdx = sortedLiveNotes().findIndex((x) => x.id === n.id)
    if (editIdx >= visibleCount) setVisibleCount(editIdx + NOTE_PAGE)
    // 切换编辑对象前先把上一条的草稿写回（曾直接覆盖，草稿静默丢失）
    if (draft && editId != null) {
      if (editId === n.id) return
      flushDraft()
    }
    discardRef.current = false
    setEscArmed(false)
    editBaseRef.current = { md: n.md, title: n.title, emoji: n.emoji, color: n.color, tagText: n.tags.join(' ') }
    let restored = false
    try {
      const raw = localStorage.getItem(noteDraftKey(n.id))
      if (raw) {
        const saved = JSON.parse(raw) as { draft?: StickyNote; tagText?: string; savedAt?: number; partialMd?: boolean }
        if (saved.draft && typeof saved.savedAt === 'number' && saved.savedAt > n.updatedAt) {
          const partial = !!saved.partialMd
          // 正文缓存不完整（含内嵌图/超长）时只恢复元数据，正文保持原稿——否则占位符会被写回
          const restoredDraft: StickyNote = partial
            ? { ...n, title: saved.draft.title, emoji: saved.draft.emoji, color: saved.draft.color, tags: saved.draft.tags }
            : saved.draft
          const changed = partial
            ? restoredDraft.title !== n.title || restoredDraft.emoji !== n.emoji || restoredDraft.color !== n.color || (saved.tagText ?? '') !== n.tags.join(' ')
            : restoredDraft.md !== n.md || restoredDraft.title !== n.title || restoredDraft.emoji !== n.emoji || restoredDraft.color !== n.color || (saved.tagText ?? '') !== n.tags.join(' ')
          if (changed) {
            setDraft(restoredDraft)
            setTagText(saved.tagText ?? restoredDraft.tags.join(' '))
            restored = true
            flash(partial ? '已恢复标题/标签草稿；正文含图片或超长未缓存，仍保留原稿' : '已恢复上次未保存的草稿；点「取消」可放弃')
          }
        }
      }
    } catch { /* 坏缓存忽略 */ }
    if (!restored) { setTagText(n.tags.join(' ')); setDraft({ ...n }) }
    setEditId(n.id); setPreview(false)
  }
  const saveEdit = (): void => {
    if (draft) {
      const patch = draftPatch()
      // 按字段 diff 合并：编辑期间 AI 写进来的 md/tags 不会被草稿快照整段回滚
      if (patch && Object.keys(patch).length) p.onPatch(draft.id, patch)
      clearNoteDraft(draft.id)
    }
    discardRef.current = true
    editBaseRef.current = null
    setEditId(null); setDraft(null); setPreview(false); setTagText('')
  }
  const cancelEdit = (): void => {
    if (editId != null) clearNoteDraft(editId)
    discardRef.current = true
    editBaseRef.current = null
    setEditId(null); setDraft(null); setPreview(false); setTagText(''); setEscArmed(false)
  }

  return (
    <div className="notes-shell" style={{ display: 'flex', flexDirection: 'column', gap: SP.md - 2, containerType: 'inline-size' }}>
      {/* 顶栏：搜索 + AI 搜 + 生成/新建 */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', rowGap: 5 }}>
        <div style={{ flex: 1, position: 'relative', minWidth: 150 }}>
          <Input
            value={query}
            onChange={(v) => { setQuery(v); setAiIds(null); cancelAiSearch() }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) aiSearch() }}
            icon={Search}
            placeholder="搜索便签…（Enter = AI 语义搜索）"
          />
          {query && (
            <button type="button" className="hv" aria-label="清空搜索" title="清空搜索" onClick={() => { setQuery(''); setAiIds(null); cancelAiSearch() }} style={{ position: 'absolute', right: 9, top: '50%', transform: 'translateY(-50%)', cursor: 'pointer', color: ink(3), display: 'flex', padding: 3, border: 'none', background: 'transparent' }}>
              <X size={11} strokeWidth={2} />
            </button>
          )}
        </div>
        <Button sm variant={aiIds ? 'tinted' : undefined} icon={Sparkles} onClick={aiSearch} title="AI 语义搜索（不只是关键词匹配）">
          {aiBusy ? '…' : 'AI 搜'}
        </Button>
        <Button sm variant="primary" icon={Wand2} onClick={() => setGenOpen((v) => !v)} title="AI 生成便签（丢文章/链接/段落进来）">生成</Button>
        <IconButton icon={Inbox} onClick={() => setInboxOpen((v) => !v)} title="闪念收集箱" size={30} color={inboxOpen ? accentText(0.9) : undefined} />
        <Button sm icon={Image} onClick={openPosterStudio} title="文字海报：粘贴或手写文字，自动分页成杂志级海报">海报</Button>
        <Button sm icon={Wrench} variant={quickMenuOpen ? 'tinted' : undefined} onClick={() => setQuickMenuOpen((v) => !v)} title="工具与海报">工具</Button>
        <IconButton icon={Plus} onClick={() => { if (layout === 'gallery') setLayout('grid'); const n = p.onAdd(); showNewest(); revealNote(n); startEdit(n) }} title="手动新建空白便签" size={30} />
      </div>

      {/* 速记收集箱：默认收起，点顶栏 Inbox 图标展开 */}
      {inboxOpen && (
      <div style={{ display: 'flex', gap: 6 }}>
        <Input
          value={inbox}
          onChange={setInbox}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) quickCapture() }}
          icon={Inbox}
          autoFocus
          placeholder="闪念收集箱：一句话灵感，回车即存（不打断心流）"
          style={{ flex: 1, background: semBg(sem.warn, 0.09), border: 'none' }}
        />
        {inbox.trim() && <Button sm variant="warn" onClick={quickCapture}>存</Button>}
      </div>
      )}

      {/* 工具面板：默认收起，避免十几行 Chip 把便签内容顶到屏幕外 */}
      {quickMenuOpen && (
        <motion.div variants={fadeScaleIn} initial={false} animate="animate" style={{ ...aiPanel, padding: '9px 10px' }}>
        <div className="noscrollbar notes-tool-rail" style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', overflowX: 'visible', rowGap: 5 }}>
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
        </motion.div>
      )}

      {/* 操作反馈固定行：放在横滑工具条外，默认窄宽也能看到“已复制/已锁定/AI 失败” */}
      {clipMsg && (
        <div role="status" aria-live="polite" style={{ position: 'sticky', top: 4, zIndex: 40, display: 'flex', alignItems: 'center', gap: 5, minHeight: 16, padding: '4px 8px', borderRadius: R.sm, background: fill(2), color: clipMsg.startsWith('✓') || clipMsg.startsWith('✨') ? accentText(0.86) : ink(2), fontSize: FS.small, boxShadow: '0 4px 14px -8px rgba(0,0,0,.45)' }}>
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
              <span>共 <b style={{ color: accentText(0.85) }}>{stats.total}</b> 条</span>
              <span>收藏 <b style={{ color: sem.warn }}>{stats.star}</b></span>
              <span>本周新增 <b style={{ color: sem.calm }}>{live.filter((n) => n.createdAt > Date.now() - 7 * 86400_000).length}</b></span>
              <span>累计 <b style={{ color: ink(1) }}>{Math.round(stats.words / 1000)}k</b> 字</span>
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
            {genMsg && <span style={{ flex: 1, color: genMsg.startsWith('✓') ? accentText(0.86) : ink(2), fontSize: FS.tiny }}>{genMsg}</span>}
          </div>
        </motion.div>
      )}

      {/* 筛选面板：状态筛选 / 标签 / 颜色收在一起，默认不占行 */}
      {!showTrash && filtersOpen && (
        <motion.div variants={fadeScaleIn} initial={false} animate="animate" style={{ display: 'flex', flexDirection: 'column', gap: 7, padding: 9, borderRadius: R.md, ...surface.inset() }}>
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', rowGap: 4 }}>
            <Chip icon={Star} active={starOnly} onClick={() => setStarOnly((v) => !v)} title="只看收藏">星标 {stats.star || ''}</Chip>
            <Chip icon={Bookmark} active={laterOnly} onClick={() => setLaterOnly((v) => !v)} title="稍后读队列（卡片上点书签图标加入）">稍后读 {p.notes.filter((n) => !n.trashed && n.later).length || ''}</Chip>
            <Chip icon={CalendarDays} active={recentOnly} onClick={() => setRecentOnly((v) => !v)} title="只看近 7 天新增">近7天</Chip>
            <Chip icon={Tag} active={noTagOnly} onClick={() => setNoTagOnly((v) => !v)} title="只看还没打标签的（方便补标签）">无标签</Chip>
            <Chip icon={Dices} onClick={randomWalk} title="随机翻一条旧便签">漫步</Chip>
            {allTags.map((t) => <Chip key={t} active={tagFilter === t} onClick={() => setTagFilter(tagFilter === t ? '' : t)} style={{ flex: 'none' }}># {t}</Chip>)}
          </div>
          {usedColors.length > 0 && (
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              <span style={{ ...text.overline(), fontSize: 9 }}>颜色</span>
              {usedColors.map((c) => (
                <button key={c} type="button" onClick={() => setColorFilter(colorFilter === c ? '' : c)} title={NOTE_COLORS.find((x) => x.key === c)?.label} aria-label={`颜色筛选 ${NOTE_COLORS.find((x) => x.key === c)?.label || c}`} style={{ width: 16, height: 16, padding: 0, borderRadius: R.pill, cursor: 'pointer', background: `oklch(0.6 0.13 ${colorOf(c)})`, border: colorFilter === c ? '2px solid #fff' : '2px solid transparent', boxShadow: colorFilter === c ? `0 0 0 1px ${ink(3)}` : 'none', boxSizing: 'border-box' }} />
              ))}
              {colorFilter && <button type="button" className="hv" onClick={() => setColorFilter('')} style={{ border: 'none', background: 'transparent', color: ink(3), fontSize: FS.tiny - 0.5, cursor: 'pointer', fontFamily: 'inherit' }}>清除颜色</button>}
            </div>
          )}
        </motion.div>
      )}
      {!showTrash && aiIds && <div style={{ color: accentText(0.8, 0.9), fontSize: FS.tiny - 0.5 }}><Sparkles size={10} strokeWidth={2} style={{ display: 'inline', verticalAlign: '-1px', marginRight: 3 }} />AI 找到 {filtered.length} 条相关便签（<span className="hv" style={{ cursor: 'pointer', textDecoration: 'underline' }} onClick={() => setAiIds(null)}>返回全部</span>）</div>}

      {/* 控制条：视图 / 排序 / 收藏 / 颜色 / 随机 / 导出 / 多选 / 回收站 */}
      <div className="noscrollbar notes-control-rail" style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', overflowX: 'visible', rowGap: 4, paddingBottom: 2 }}>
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
        {!showTrash && <Chip icon={SlidersHorizontal} active={filtersOpen || !!tagFilter || !!colorFilter} onClick={() => setFiltersOpen((v) => !v)} title="标签 / 颜色筛选">筛选</Chip>}
        {(tagFilter || colorFilter) && <Chip icon={X} active onClick={() => { setTagFilter(''); setColorFilter('') }} title="清除筛选">{tagFilter ? `# ${tagFilter}` : '颜色'}</Chip>}
        <Chip icon={ListChecks} active={selectMode} onClick={() => { setSelectMode((v) => !v); setSelected(new Set()) }} title="批量选择">多选</Chip>
        <Chip icon={Download} onClick={() => void exportMd(filtered.map((n) => n.id))} title={showTrash ? '导出回收站当前视图为 .md' : '导出当前视图为 .md'}>导出</Chip>
        {trashCount > 0 && <Chip icon={Trash2} active={showTrash} color={sem.danger} onClick={toggleTrash} title="回收站">{trashCount}</Chip>}
        <span style={{ marginLeft: 'auto', ...text.faint(), fontSize: FS.tiny, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{filtered.length !== stats.total ? `${filtered.length} / ${stats.total}` : stats.total} 条 · {stats.words > 1000 ? (stats.words / 1000).toFixed(1) + 'k' : stats.words} 字</span>
      </div>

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
              const ids = [...selected].filter((id) => {
                const n = p.notes.find((x) => x.id === id)
                return !!n && !n.locked && (showTrash ? n.trashed : !n.trashed)
              })
              const skipped = selected.size - ids.length
              if (!ids.length) { flash('选中的便签已锁定或不在当前视图，未处理'); return }
              if (!showTrash) {
                p.onBatchTrash(ids); setSelectMode(false); setSelected(new Set())
                flash(`✓ 已移入回收站${skipped ? `（${skipped} 条锁定/不在视图，未处理）` : ''}`)
                return
              }
              if (!batchPurgeArm) { setBatchPurgeArm(true); flash(`再点一次将永久删除选中的 ${ids.length} 条（不可恢复）`); return }
              for (const id of ids) p.onPurge(id)
              setBatchPurgeArm(false); setSelectMode(false); setSelected(new Set())
              flash(`✓ 已永久删除 ${ids.length} 条${skipped ? `（${skipped} 条未处理）` : ''}`)
            }}
          >
            {showTrash ? (batchPurgeArm ? '确认永久删除' : '永久删除') : '删除'}
          </Button>
        </motion.div>
      )}
      {showTrash && <div style={{ ...text.dim(), fontSize: FS.tiny }}><Trash2 size={10} strokeWidth={2} style={{ display: 'inline', verticalAlign: '-1px', marginRight: 3, color: ink(3) }} />回收站 · {trashCount} 条（<span className="hv" style={{ cursor: 'pointer', textDecoration: 'underline' }} onClick={toggleTrash}>返回便签</span>）</div>}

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
              : !showTrash && liveCount > 0 && hasFilter ? <Button sm onClick={clear}>清空筛选</Button>
                : !showTrash && liveCount > 0 && layout === 'gallery' ? <Button sm onClick={() => setLayout('grid')}>切回瀑布流</Button>
                  : undefined}
          />
        )
      })()}

      {/* 瀑布流双栏 / 列表·时间线单栏 / 画廊双栏 */}
      <div className="notes-grid" style={{ columnCount: layout === 'list' || layout === 'timeline' ? 1 : 2, columnGap: 9 }}>
        {filtered.slice(0, visibleCount).map((n, idx) => {
          const h = colorOf(n.color)
          const editing = editId === n.id && draft?.id === editId
          // 时间线形态：日期变化处插分组头
          const dayOf = (x: StickyNote): number => (sortBy === 'updated' ? x.updatedAt : x.createdAt)
          const dayHead = layout === 'timeline' && !showTrash && (idx === 0 || dayKey(dayOf(filtered[idx - 1])) !== dayKey(dayOf(n)))
            ? <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 2px 4px' }}><span style={{ ...text.overline(), color: accentText(0.8, 0.9) }}>{dayLabel(dayOf(n))}</span><span style={{ flex: 1, height: 0.5, background: hairline(0.08) }} /></div>
            : null
          if (editing) {
            return (
              <motion.div key={n.id} id={'note-' + n.id} variants={fadeScaleIn} initial={false} animate="animate" style={{ ...cardStyle(h), boxShadow: `0 0 0 1.5px oklch(var(--ink-l, 0.96) 0.05 ${h} / .7)` }}>
                {dayHead}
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
                  <textarea ref={taRef} value={draft.md} onChange={(e) => setDraft((d) => d && { ...d, md: e.target.value })} onKeyDown={(e) => { if (e.nativeEvent.isComposing || e.keyCode === 229) return; if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); saveEdit() } else if (e.key === 'Escape') { e.stopPropagation(); if (!escArmed) { setEscArmed(true); flash('再按一次 Esc 放弃修改（或点保存）'); return } cancelEdit() } }} placeholder="正文…（Ctrl+Enter 保存 · Esc 两次取消）" rows={8} className="ai-scroll" style={{ ...inputBase, width: '100%', resize: 'none', lineHeight: 1.6, fontFamily: "ui-monospace,'Cascadia Code',monospace", fontSize: FS.small, maxHeight: 220 }} />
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
          const cover = layout === 'gallery' ? noteCoverSrc(n.md) : null
          return (
            <motion.div key={n.id} variants={fadeScaleIn} initial={false} animate="animate" style={{ breakInside: 'avoid' }}>
            {dayHead}
            <div id={'note-' + n.id} className="ai-card" tabIndex={0} role="group" aria-label={`便签：${n.title}`} onClick={selectMode ? () => toggleSel(n.id) : () => openRead(n)} onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (selectMode) toggleSel(n.id); else openRead(n) } }} style={{ ...cardStyle(h, n.pinned), cursor: 'pointer', ...(sel ? { boxShadow: `0 0 0 1.5px oklch(var(--ink-l, 0.96) 0.05 ${h} / .8), 0 0 0 4px oklch(var(--ink-l, 0.96) 0.05 ${h} / .18)` } : focusId === n.id ? { boxShadow: `0 0 0 1.5px oklch(var(--ink-l, 0.96) 0.05 ${h} / .8), 0 0 0 4px oklch(var(--ink-l, 0.96) 0.05 ${h} / .2)` } : {}) }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 7 }}>
                {selectMode && <span style={{ flex: 'none', width: 15, height: 15, borderRadius: 5, border: `1.5px solid oklch(0.7 0.1 ${h} / .6)`, background: sel ? `oklch(0.7 0.13 ${h})` : 'transparent', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', marginTop: 2 }}>{sel && <Check size={9} strokeWidth={3.5} />}</span>}
                <span style={{ fontSize: 15, lineHeight: 1.2 }}>{n.emoji}</span>
                <span style={{ flex: 1, minWidth: 0, color: ink(1), fontSize: FS.body - 0.5, fontWeight: 700, lineHeight: 1.35, overflowWrap: 'anywhere' }}>{n.pinned && <Pin size={10} strokeWidth={2.25} style={{ display: 'inline', verticalAlign: '-1px', marginRight: 3, color: hueAccent(String(h)) }} />}{n.title}</span>
                {!showTrash && <button type="button" className="hv" title={n.starred ? '取消收藏' : '收藏'} aria-label={n.starred ? '取消收藏' : '收藏'} onClick={(e) => { e.stopPropagation(); p.onStar(n.id) }} style={{ flex: 'none', cursor: 'pointer', color: n.starred ? sem.warn : ink(3), display: 'inline-flex', marginTop: 1, padding: 2, border: 'none', background: 'transparent' }}><Star size={12.5} strokeWidth={2} fill={n.starred ? sem.warn : 'none'} /></button>}
              </div>
              {(layout === 'grid' || layout === 'timeline') && (
                <div style={{ fontSize: FS.small }}>
                  <LazyNoteBody md={!showTrash && tasks.length > 0 ? withoutTaskLines(n.md, 4) : n.md} onWikiLink={jumpToTitleStable} eager={idx < 8} />
                </div>
              )}
              {layout === 'list' && <div style={{ color: ink(2), fontSize: FS.tiny, lineHeight: 1.5, overflow: 'hidden', textOverflow: 'ellipsis', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' } as React.CSSProperties}>{cheapNoteExcerpt(n.md, 120)}</div>}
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
                  {tasks.length > 4
                    ? <button type="button" className="hv" onClick={(e) => { e.stopPropagation(); openRead(n) }} style={{ alignSelf: 'flex-start', padding: 0, border: 'none', background: 'transparent', color: accentText(0.8), fontSize: 9.5, fontFamily: 'inherit', cursor: 'pointer', textDecoration: 'underline' }}>展开看全部 {tasks.length} 项</button>
                    : <span style={{ color: ink(3), fontSize: 9 }}><Check size={8} strokeWidth={2.5} style={{ display: 'inline', verticalAlign: '-0.5px', marginRight: 2 }} />{tasks.filter((t) => t.done).length}/{tasks.length}</span>}
                </div>
              )}
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                {n.tags.map((t) => (
                  <span key={t} onClick={(e) => { e.stopPropagation(); setTagFilter(tagFilter === t ? '' : t) }} style={chip(h)}># {t}</span>
                ))}
                <span style={{ marginLeft: 'auto', color: ink(3), fontSize: 10 }}>{noteTextLength(n.md)} 字 · {dayLabel(sortBy === 'updated' ? n.updatedAt : n.createdAt)}</span>
              </div>
              {/* 操作条固定在卡片底部：默认透明但保留高度，悬停只改透明度，不撑高卡片、不触发瀑布流重排 */}
              <div className="row-acts" style={{ gap: 8, justifyContent: 'safe flex-end', alignItems: 'center', flexWrap: 'wrap', rowGap: 2, overflow: 'visible' }} onClick={(e) => e.stopPropagation()}>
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
                    {(() => { const bl = graph.edges.filter((e) => e.to === n.id).length; return bl > 0 ? <span title={`被 ${bl} 条便签引用（[[双链]]）`} style={{ marginRight: 'auto', fontSize: 9, color: ink(3) }}>← {bl} 引用</span> : null })()}
                    <Act icon={Sparkles} title="AI 增强（摘要/标签/润色/翻译/行动项…）" onClick={() => { setAppendId(null); setAiMenuId(aiMenuId === n.id ? null : n.id) }} color={accentText(0.85)} busy={noteAiBusy.startsWith(n.id + ':')} />
                    <Act icon={Plus} title="灵感追加（可 AI 增强）" onClick={() => { setAiMenuId(null); setAppendId(appendId === n.id ? null : n.id); setAppendText('') }} color={appendId === n.id ? accentText(0.9) : undefined} />
                    <Act icon={Bookmark} title={n.later ? '移出稍后读' : '加入稍后读队列'} onClick={() => p.onUpdate({ ...n, later: !n.later })} color={n.later ? sem.run : ink(4)} />
                    <Act icon={Eye} title="阅读模式（大屏浮层）" onClick={() => openRead(n)} />
                    <Act icon={Image} title={posterBusyId === n.id ? '正在提炼金句…' : '金句海报（8 种风格）'} onClick={() => void makePoster(n)} color={accentText(0.85)} busy={posterBusyId === n.id} />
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
                  {NOTE_AI.map((a) => {
                    const busy = noteAiBusy === `${n.id}:${a.key}`
                    return (
                    <div key={a.key} className="hv" title={a.hint} onClick={() => { if (!busy) void runNoteAi(n, a.key) }} style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '4px 6px', borderRadius: R.sm, cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.55 : 1, background: fill(1), color: ink(1), fontSize: FS.tiny - 1, fontWeight: 600 }}>
                      <a.Icon size={11} strokeWidth={1.9} style={{ flex: 'none', color: hueAccent(String(h), .1, .85) }} />{busy ? '处理中…' : a.label}
                    </div>
                    )
                  })}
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
        <MoreNotesSentinel remaining={filtered.length - visibleCount} onMore={() => setVisibleCount((v) => Math.min(v + 24, filtered.length))} onJump={() => setVisibleCount((v) => Math.min(v + 120, filtered.length))} />
      )}

      {/* 阅读模式浮层：大屏舒适排版（data-solid 保证命中检测放行点击） */}
      {readNote && toBody(
        <motion.div data-solid role="dialog" aria-modal="true" aria-label="便签阅读" onMouseDown={closeRead} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.15 }} style={{ position: 'fixed', inset: 0, zIndex: 230, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'oklch(var(--overlay-mask-l) 0.02 var(--ths) / .6)', backdropFilter: 'blur(5px)', ...notePaperVars }}>
          {(() => {
            const rp = notePaper
            const rBg = rp.bg || `linear-gradient(165deg, ${tintSurface(String(colorOf(readNote.color)), .82)}, oklch(var(--overlay-l) var(--surface-c) var(--ths) / .98))`
            const rTitle = rp.light ? '#141414' : ink(1)
            const rSub = rp.light ? 'rgba(0,0,0,.48)' : ink(3)
            return (
          <motion.div onMouseDown={(e) => e.stopPropagation()} variants={overlayPop} initial="initial" animate="animate" style={{ position: 'relative', boxSizing: 'border-box', width: 'min(680px, 88vw)', maxHeight: '82vh', display: 'flex', flexDirection: 'column', borderRadius: R.overlay, overflow: 'hidden', ...surface.overlay(), background: rBg, border: `0.5px solid ${hairline(rp.light ? .16 : .14)}` }}>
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
                  {readNote.tags.map((t) => <span key={t} onClick={() => { closeRead(); setQuery(''); setAiIds(null); setShowTrash(false); setTagFilter(t) }} title={`筛出标签 #${t}`} style={chip(colorOf(readNote.color))}># {t}</span>)}
                </div>
              )}
            </div>
            {readAiOut && readAiOut.noteId === readNote.id && (
              <div style={{ flex: 'none', maxHeight: '42%', overflowY: 'auto', padding: '12px 18px 14px', borderTop: `0.5px solid ${hairline(0.14)}`, background: fill(1) }} className="ai-scroll">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                  <span style={{ ...text.overline(), flex: 1 }}>{readAiOut.title}</span>
                  <Button sm variant="primary" onClick={insertReadAi}>插入文末</Button>
                  <Button sm variant="ghost" onClick={saveReadAi}>存为新便签</Button>
                  <Button sm variant="ghost" onClick={() => { island.clipWriteText(readAiOut.md); flash('✓ 已复制') }}>复制</Button>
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
              {readSel.text && <Button sm variant="ghost" onClick={() => { island.clipWriteText(readSel.text); flash('✓ 已复制选区'); setReadSel(null) }}>复制</Button>}
              <Button sm variant="ghost" onClick={() => { window.getSelection()?.selectAllChildren(readBodyRef.current!); setReadSel({ ...readSel, text: readNote.md }) }}>全选</Button>
              {readSel.text && <Button sm variant="ghost" onClick={() => void readAi('annotate')}>{readAiBusy === 'annotate' ? '批注中…' : 'AI 批注'}</Button>}
              <Button sm variant="ghost" onClick={() => void readAi('summary')}>{readAiBusy === 'summary' ? '总结中…' : 'AI 总结'}</Button>
              <Button sm variant="ghost" onClick={() => void readAi('quotes')}>{readAiBusy === 'quotes' ? '提炼中…' : '提炼金句'}</Button>
              <Act icon={X} title="关闭" onClick={() => setReadSel(null)} color={ink(3)} />
            </div>
          )}
          {/* 阅读浮层内的 toast：flash 在遮罩后面看不见 */}
          {clipMsg && <div style={{ position: 'absolute', left: '50%', bottom: 16, transform: 'translateX(-50%)', zIndex: 5, padding: '7px 12px', borderRadius: R.md, background: notePaper.light ? '#fffdf8' : fill(4), color: notePaper.light ? '#222' : ink(1), fontSize: 11.5, lineHeight: 1.5, boxShadow: '0 8px 24px rgba(0,0,0,.35)', pointerEvents: 'none', maxWidth: '86%', textAlign: 'center' }}>{clipMsg}</div>}
        </motion.div>
      )}

      {/* 闪卡复习：正面标题、点击翻面看正文（把便签当记忆卡） */}
      {flashOpen && toBody((() => {
        const pool = p.notes.filter((n) => !n.trashed)
        if (!pool.length) return null
        const n = pool[flashIdx % pool.length]; const h = colorOf(n.color)
        return (
          <motion.div data-solid role="dialog" aria-modal="true" aria-label="闪卡复习" onMouseDown={() => setFlashOpen(false)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.15 }} style={{ position: 'fixed', inset: 0, zIndex: 230, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 14, background: 'oklch(var(--overlay-mask-l) 0.02 var(--ths) / .7)', backdropFilter: 'blur(6px)' }}>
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
          <motion.div data-solid role="dialog" aria-modal="true" aria-label="便签放映" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.2 }} style={{ position: 'fixed', inset: 0, zIndex: 240, display: 'flex', flexDirection: 'column', backgroundColor: 'oklch(0.06 0.02 var(--ths))', background: `radial-gradient(120% 90% at 50% 0%, oklch(0.28 0.06 ${h} / .85), oklch(0.06 0.02 var(--ths)) 70%)`, ...({ '--ink-l': '.96', '--line-l': '.96', '--fill-l': '.96', '--inset-l': '.1', '--accent-text-max-l': '1', '--sem-text-max-l': '1' } as React.CSSProperties) }}>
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
        <motion.div data-solid initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.15 }} style={{ position: 'fixed', inset: 0, zIndex: 232, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'oklch(var(--overlay-mask-l) 0.02 var(--ths) / .7)' }}>
          <motion.div role="dialog" aria-modal="true" aria-label="金句海报工坊" className="poster-studio-sheet" onMouseDown={(e) => e.stopPropagation()} variants={overlayPop} initial="initial" animate="animate" style={{ position: 'relative', width: 'min(1280px, 96vw)', height: 'min(860px, 92vh)', maxHeight: '92vh', boxSizing: 'border-box', borderRadius: R.overlay, overflow: 'hidden', ...surface.overlay() }}>
            <div className="poster-studio-left">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Image size={14} strokeWidth={2} style={{ color: accentText() }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <input value={poster.title} onChange={(e) => { setPosterTitleAuto(false); setPoster({ ...poster, title: [...e.target.value].slice(0, 32).join('') }) }} placeholder="海报标题（默认取文案首行）" style={{ width: '100%', background: 'transparent', border: 'none', outline: 'none', color: ink(1), fontSize: 12.5, fontWeight: 700, fontFamily: 'inherit' }} />
                  <div style={{ ...text.faint(), fontSize: 9.5 }}>{poster.items.length} 张 · 可逐页编辑</div>
                </div>
                <Act icon={X} title={posterCloseArm ? '再点一次关闭（未保存）' : '关闭'} onClick={closePoster} color={ink(3)} />
              </div>
              <textarea autoFocus disabled={posterAiBusy} value={posterDraft} onChange={(e) => setPosterDraft(e.target.value)} placeholder={posterEditMode === 'source' ? '粘贴或手写文字… 空行分段，自动拆成多张' : '当前页文案…（改完点「更新当前页」）'} className="ai-scroll" style={{ height: 170, flex: 'none', minHeight: 0, resize: 'none', ...surface.inset(), padding: '9px 10px', color: ink(1), fontSize: 12, lineHeight: 1.7, border: 'none', outline: 'none', fontFamily: 'inherit', opacity: posterAiBusy ? 0.55 : 1 }} />
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                {posterSource === 'manual' && posterEditMode === 'source' && <Button sm variant={p.llmReady === false ? undefined : 'primary'} icon={Sparkles} onClick={() => void applyPosterDraftAI()} disabled={posterAiBusy || p.llmReady === false} title={p.llmReady === false ? '先在设置里配置模型；未配置时可用「仅分页」' : '调用模型重组文案并挑选版式/配色'}>{posterAiBusy ? 'AI 排版中…' : 'AI 美化排版'}</Button>}
                {posterSource === 'manual' && posterEditMode === 'source' && <Button sm variant={p.llmReady === false ? 'primary' : undefined} icon={Wand2} onClick={applyPosterDraft} disabled={posterAiBusy} title="不调模型，只按当前文字本地分页">{p.llmReady === false ? '仅分页（无需模型）' : '仅分页'}</Button>}
                {posterEditMode === 'page' && <Button sm icon={Pencil} onClick={editPosterSource} title="回到全文编辑；可重新分页或转为手动">{posterSource === 'ai' ? '转为手动编辑' : '编辑全文'}</Button>}
                {posterSource === 'manual' && posterEditMode === 'page' && !!posterSourceText.trim() && <Button sm onClick={() => { if (!posterRepaginateArm) { setPosterRepaginateArm(true); flash('再点一次按原文重排：逐页手改会重置'); setTimeout(() => setPosterRepaginateArm(false), 2500); return } setPosterRepaginateArm(false); repaginateFromSource() }} title="用最初粘贴的全文按当前画幅重新分页（逐页手改会重置）">{posterRepaginateArm ? '确认重排' : '按原文重排'}</Button>}
                {posterEditMode === 'page' && <Button sm onClick={updateCurrentPoster} title="只更新选中的这一页，不重新分页">更新当前页</Button>}
                {posterEditMode === 'page' && <Button sm onClick={addPosterPage} title="新增一张空白页">新增页</Button>}
                {posterEditMode === 'page' && <Button sm onClick={removePosterPage} disabled={poster.items.length <= 1} title="删除当前页">删除页</Button>}
              </div>
              <div ref={posterListRef} className="ai-scroll" style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4, paddingRight: 2 }}>
                {poster.items.map((it, i) => (
                  <button key={i} type="button" disabled={posterAiBusy} onClick={() => selectPosterPage(i)} style={{ textAlign: 'left', padding: '6px 8px', borderRadius: R.sm, border: posterIdx === i ? `0.5px solid ${accent(0.7, 0.4)}` : 'none', background: posterIdx === i ? semBg(accent(), 0.18) : fill(2), color: ink(1), fontSize: 10.5, cursor: posterAiBusy ? 'default' : 'pointer', opacity: posterAiBusy ? 0.6 : 1, fontFamily: 'inherit', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{String(i + 1).padStart(2, '0')} · {it.split(String.fromCharCode(10)).join(' / ').slice(0, 18)}</button>
                ))}
              </div>
            </div>
            <div className="poster-studio-stage">
              <div style={{ position: 'relative', width: '100%', minWidth: 0, flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 38px', boxSizing: 'border-box', overflow: 'hidden' }}>
                {poster.items.length > 1 && posterIdx > 0 && (
                  <button type="button" title="上一张" onClick={() => selectPosterPage(posterIdx - 1)} style={{ position: 'absolute', left: 0, zIndex: 2, width: 34, height: 34, borderRadius: 999, border: 'none', cursor: 'pointer', background: 'rgba(0,0,0,.42)', color: '#fff', fontSize: 20, lineHeight: '32px', display: 'grid', placeItems: 'center' }}>‹</button>
                )}
                {posterUrl
                  ? <img src={posterUrl} alt="金句海报" style={{ maxWidth: '100%', maxHeight: '100%', borderRadius: R.lg, boxShadow: '0 16px 50px rgba(0,0,0,.5)' }} />
                  : <div style={{ display: 'grid', placeItems: 'center', color: ink(3), fontSize: 11, height: '100%', textAlign: 'center', padding: 20 }}>{posterBusyId != null ? 'AI 正在提炼金句，完成后自动填充…' : '在左侧粘贴文字，点「AI 美化排版」或「仅分页」'}</div>}
                {poster.items.length > 1 && posterIdx < poster.items.length - 1 && (
                  <button type="button" title="下一张" onClick={() => selectPosterPage(posterIdx + 1)} style={{ position: 'absolute', right: 0, zIndex: 2, width: 34, height: 34, borderRadius: 999, border: 'none', cursor: 'pointer', background: 'rgba(0,0,0,.42)', color: '#fff', fontSize: 20, lineHeight: '32px', display: 'grid', placeItems: 'center' }}>›</button>
                )}
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '0 6px', flex: 'none', color: ink(3), fontSize: 10, fontVariantNumeric: 'tabular-nums' }}>
                <span>第 {posterIdx + 1} / {Math.max(1, poster.items.length)} 页</span>
                <span>{posterTall ? '1080 × 1440' : '1080 × 720'} · PNG</span>
              </div>
            </div>
            <div className="poster-studio-side">
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', justifyContent: 'flex-start', rowGap: 5 }}>
                <span style={{ ...text.overline(), fontSize: 9, marginRight: 3 }}>风格</span>
                {POSTER_STYLES.map((ps) => (
                  <Chip key={ps.id} active={posterStyle === ps.id} title={ps.hint} onClick={() => setPosterStyle(ps.id)} style={{ fontSize: 10 }}>
                    <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 999, background: POSTER_STYLE_DOT[ps.id], marginRight: 5, verticalAlign: '-0.5px', border: `1px solid ${hairline(0.28)}` }} />{ps.label}
                  </Chip>
                ))}
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexWrap: 'nowrap' }}>
                  <span style={{ width: 1, height: 16, background: hairline(0.18), margin: '0 5px' }} />
                  <Chip active={!posterTall} onClick={() => switchPosterTall(false)} style={{ fontSize: 10 }}>横版 3:2</Chip>
                  <Chip active={posterTall} onClick={() => switchPosterTall(true)} style={{ fontSize: 10 }}>竖版 3:4</Chip>
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-start' }}>
                <span style={{ ...text.overline(), fontSize: 9, marginRight: 2 }}>强调色</span>
                {POSTER_ACCENTS.map((a) => {
                  const active = posterAccent === a.id
                  const swatch = a.id === 'auto' ? 'linear-gradient(135deg, #b5322a 50%, #0e7d5e 50%)' : (posterStyle === 'ink' || posterStyle === 'dusk' ? a.dark : a.light)
                  return (
                    <button key={a.id} type="button" title={`强调色 ${a.label}`} aria-label={`强调色 ${a.label}`} onClick={() => setPosterAccent(a.id)}
                      style={{ width: 17, height: 17, padding: 0, borderRadius: 999, cursor: 'pointer', border: active ? `2px solid ${ink(1)}` : `1px solid ${hairline(0.24)}`, background: swatch }} />
                  )
                })}
              </div>
              <div className="poster-check" style={{ display: 'grid', gap: 5, padding: '9px 10px', borderRadius: R.md, ...surface.inset() }}>
                <div style={{ ...text.overline(), fontSize: 9 }}>发布检查</div>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 10, color: ink(2) }}><span style={{ color: ink(3) }}>分页</span><span>{poster.items.length} 张 · {poster.items.reduce((n, it) => n + [...it].length, 0)} 字</span></div>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 10, color: ink(2) }}><span style={{ color: ink(3) }}>版式</span><span>{POSTER_STYLES.find((s) => s.id === posterStyle)?.label || '—'} · {posterTall ? '3:4' : '3:2'}</span></div>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 10, color: ink(2) }}><span style={{ color: ink(3) }}>输出</span><span>PNG · 1080 宽</span></div>
              </div>
              {posterFontWarn && <div style={{ fontSize: 9.5, color: sem.warn }}>⚠ 内置字体未加载，导出将使用系统字体</div>}
              <div className="poster-actions">
                <Button icon={Copy} disabled={!poster.items.length} onClick={() => { const url = currentPosterExport(); if (!url) { flash('当前页为空，先写点文字'); return } void island.copyImage(url).then((r) => flash(r.ok ? '✓ 当前海报已复制' : `复制失败：${r.error || '未知错误'}`)).catch(() => flash('复制失败')) }}>复制当前</Button>
                <Button variant="primary" icon={Save} disabled={!poster.items.length} onClick={() => { const url = currentPosterExport(); if (!url) { flash('当前页为空，先写点文字'); return } void island.saveImageQuick(url, `金句_${posterFileBase()}_${Date.now().toString(36)}_${posterIdx + 1}`, 'png').then((r) => flash(r.ok && (r.width ?? 0) > 0 ? '✓ 当前海报已保存' : `保存失败：${r.error || '图片读回无效'}`)).catch(() => flash('保存失败')) }}>保存当前</Button>
                <Button icon={Download} disabled={!poster.items.length || posterSaving} onClick={() => void saveAllPosters()}>{posterSaving ? '保存中…' : '保存全部'}</Button>
                <Button onClick={closePoster}>关闭</Button>
              </div>
              <div style={{ marginTop: 'auto', ...text.faint(), fontSize: 9.5, lineHeight: 1.6 }}>
                PNG · sRGB · 1080 宽<br />长文自动分页，逐张保存即可发
              </div>
            </div>
            {/* 弹窗内的 toast：flash 渲染在便签页文档流里，会被 fixed 遮罩完全挡住 */}
            {clipMsg && <div style={{ position: 'absolute', left: '50%', bottom: 74, transform: 'translateX(-50%)', zIndex: 4, padding: '7px 12px', borderRadius: R.md, background: fill(3), color: ink(1), fontSize: 11.5, lineHeight: 1.5, boxShadow: '0 8px 24px rgba(0,0,0,.35)', pointerEvents: 'none', maxWidth: '82%', textAlign: 'center' }}>{clipMsg}</div>}
          </motion.div>
        </motion.div>
      )}
    </div>
  )
}
