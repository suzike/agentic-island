// 全屏 Markdown 工作台：编辑 / 分屏 / 阅读；本地文件打开·保存；查找替换；行号；同步滚动；
// 自动配对括号·Tab 缩进·智能回车续列表；块插入菜单；速查卡；阅读排版调节；专注模式；复制 HTML/MD。
// 视觉层：ui/tokens 设计系统重做（图标 lucide、表面层级 surface、语义色 sem、浮层 overlayPop）；编辑器逻辑与保存流程未动。

import { useMemo, useRef, useState, useEffect, useLayoutEffect, useDeferredValue } from 'react'
import { motion } from 'framer-motion'
import { createPortal } from 'react-dom'
import {
  AlignHorizontalSpaceAround, Baby, Bold, BookOpen, BookMarked, Brackets, Briefcase, Camera, CheckSquare, ClipboardCheck, Code,
  Copy, CornerDownRight, ExternalLink, FileDown, FileText, FolderOpen, Globe, GraduationCap, Heading1, Heading2, Heading3,
  HelpCircle, Highlighter, History, Images, Italic, Keyboard, Languages, Layers, Link, List, ListChecks, ListOrdered, ListTodo, ListTree, Maximize,
  MessageCircleQuestion, MessageSquare, Minimize, Minus, Moon, Newspaper, NotebookPen, PenLine, Plus, Quote, Save, Scissors, Search, Smile, Sparkles, SpellCheck,
  StickyNote, Strikethrough, Sun, Table, Tag, Tags, Target, Trash2, Type, Undo2, Redo2, Wand2, Workflow, X,
  type LucideIcon,
} from 'lucide-react'
import { AnnoCtx, Markdown } from './Markdown'
import { escHtml } from '../logic/mdHtml'
import { applyMarkdownPowerAction, MARKDOWN_POWER_ACTIONS, type MarkdownPowerGroup } from '../logic/markdownPower'
import {
  ANNO_KIND_LABEL, annoFence, appendDoc, applyPatch, blockRange, blockText, findAnchorBlock, findAnchorBlockLoose, insertAfter, locateInline, MARK_LABEL, newAnnoId, parseAnno,
  parseDoc, removeAnno, replaceAnno, wrapMark, markAt, unwrapMark, squash, inlineSrcText,
  type Anno, type AnnoKind, type MarkColor,
} from '../logic/docModel.ts'
import { buildWechat, docPlain, wxTheme, WX_MARK_BG, WX_THEMES, type LayoutPlan, type WxOutput, type WxTheme } from '../logic/wechatHtml.ts'
import { autoViz, buildEditorialPrompt, parsePlan, type PlanResult } from '../logic/editorial.ts'
import { imageToCompactDataUrl } from '../logic/files'
import { CardStudio } from './CardStudio'
import { island } from '../bridge'
import { Button, Chip, IconButton, Input, Segmented, Slider } from '../ui/components'
import { fadeScaleIn, overlayPop } from '../ui/motion'
import { accentText, accent, fill, FS, gradient, hairline, ink, R, sem, semBg, SP, surface, text, transition } from '../ui/tokens'

/** 阅读纸张：用户在阅读模式下自由选择的底色（不止黑/白两档）。
 *  light = 正文用深色墨（浅色纸）；null = 跟随当前编辑器明暗。 */
const READ_PAPERS: Array<{ id: string; label: string; bg: string | null; ink: string | null; light: boolean | null }> = [
  { id: 'auto', label: '跟随', bg: null, ink: null, light: null },
  { id: 'paper', label: '暖纸', bg: '#f7f2ea', ink: '#2f2a24', light: true },
  { id: 'ivory', label: '象牙', bg: '#fbfaf6', ink: '#1d1d1f', light: true },
  { id: 'mist', label: '雾蓝', bg: '#edf3f6', ink: '#1f2a33', light: true },
  { id: 'sage', label: '松笺', bg: '#eef2ea', ink: '#243026', light: true },
  { id: 'cream', label: '奶油', bg: '#fbf4e6', ink: '#2e2718', light: true },
  { id: 'night', label: '夜读', bg: '#15171c', ink: '#e6e3dc', light: false },
  { id: 'slate', label: '石板', bg: '#22262b', ink: '#e2e4e6', light: false }
]

/** 精读笔记汇总：划线/批注按类型整理成独立 Markdown（原文不动，发布时可选带或不带） */
function buildReadingNotes(title: string, annos: Anno[], marks: Array<{ color: string; text: string }>): string {
  const lines: string[] = []
  lines.push(`# 精读笔记 · ${title || '未命名文档'}`, '')
  lines.push(`> 划线 ${marks.length} 处 · 批注 ${annos.length} 条 · 原文完整保留在工作台`)
  if (marks.length) {
    lines.push('', '## 划线摘录')
    for (const m of marks) lines.push(`- **${MARK_LABEL[m.color as MarkColor] || '重点'}**：${m.text}`)
  }
  for (const a of annos) {
    lines.push('', `## ${ANNO_KIND_LABEL[a.k] || '笔记'}${a.by === 'ai' ? ' · AI' : ''}`)
    if (a.q) lines.push(`> ${a.q}`, '')
    if (a.t) lines.push(a.t)
    if (a.a) lines.push('', `**回答**：${a.a}`)
    if (a.items?.length) for (const it of a.items) lines.push(`- ${it}`)
    if (a.terms?.length) for (const t of a.terms) lines.push(`- **${t.term}**：${t.def}`)
  }
  return lines.join('\n')
}

/** 从文档块收集划线：与预览的 Inline 用同一套定界符规则（`==x==` / `==g:x==`，允许空格、不允许内部 `=`），
 *  代码围栏与行内代码里的 `==` 不算；跨软换行先拼成空格再扫（与预览段落一致）。 */
function collectMarks(blocks: ReturnType<typeof parseDoc>): Array<{ color: string; text: string }> {
  const out: Array<{ color: string; text: string }> = []
  const scan = (text: string): void => {
    const clean = text.replace(/`[^`\n]*`/g, '').replace(/\n/g, ' ')
    for (const m of clean.matchAll(/==([a-z]):([^=\n]+)==|==([^=\n]+)==/g)) out.push({ color: m[1] || 'y', text: (m[3] || m[2]).trim() })
  }
  for (const b of blocks) {
    if (b.k === 'p' || b.k === 'h') scan(b.text)
    else if (b.k === 'list') for (const it of b.items) scan(it.text)
    else if (b.k === 'quote') for (const line of b.lines) scan(line)
    else if (b.k === 'table') {
      for (const c of b.head) scan(c)
      for (const row of b.rows) for (const c of row) scan(c)
    }
  }
  return out
}

/** 公众号强调色预设：6 套主题 × 9 色，解决「每个主题只有一种色调」 */
const WX_ACCENTS: Array<{ id: string; label: string; light: string; dark: string }> = [
  { id: 'auto', label: '随主题', light: '', dark: '' },
  { id: 'vermilion', label: '朱砂', light: '#b5322a', dark: '#ef6a5a' },
  { id: 'indigo', label: '靛蓝', light: '#2f5ea7', dark: '#7fa8e8' },
  { id: 'pine', label: '松绿', light: '#0e7d5e', dark: '#5fc7a5' },
  { id: 'amber', label: '琥珀', light: '#b06a12', dark: '#f0b429' },
  { id: 'plum', label: '紫檀', light: '#7a4b8f', dark: '#c39ada' },
  { id: 'berry', label: '莓红', light: '#b03a5b', dark: '#ef8fae' },
  { id: 'slate', label: '岩灰', light: '#4a5568', dark: '#a9b6c9' },
  { id: 'olive', label: '橄榄', light: '#6b7a3a', dark: '#b9c98a' }
]

/** 主题 + 强调色 → 实际公众号主题（soft 用强调色的低透明度，避免强调色与底色打架） */
function wxAccentTheme(id: string, accentId: string): WxTheme {
  const base = wxTheme(id)
  const a = WX_ACCENTS.find((x) => x.id === accentId)
  const accent = a ? (base.mode === 'dark' ? a.dark : a.light) : ''
  if (!accent) return base
  return { ...base, accent, soft: accent + (base.mode === 'dark' ? '33' : '14') }
}

interface Props {
  open: boolean
  initial: { title: string; md: string }
  onClose: () => void
  onSave: (title: string, md: string) => void
  /** 打开本地文件后与便签脱钩：父层把 studio.id 置空，保存不再写回原便签 */
  onDetachNote?: () => void
  /** AI 增强：对选区/全文执行 AI 操作 */
  onAI: (system: string, user: string) => Promise<{ ok: boolean; text?: string; error?: string; truncated?: boolean }>
  llmReady: boolean
}

type Mode = 'edit' | 'split' | 'read'

// 20+ 处 AI 增强：对选区（无选区则全文）执行；mode 决定结果如何落回文档；raw=top 模式原样插入（不套引用块）
type AiMode = 'replace' | 'append' | 'top' | 'title'
interface AiAction { label: string; icon: LucideIcon; mode: AiMode; sys: string; wrap: (t: string) => string; raw?: boolean }
const AI_ACTIONS: AiAction[] = [
  { label: '润色改写', icon: Sparkles, mode: 'replace', sys: '你是中文写作润色助手。把用户给的内容改写得更通顺、专业、有条理，保持原意与 Markdown 结构。只输出结果。', wrap: (t) => t },
  { label: '精简', icon: Scissors, mode: 'replace', sys: '把内容压缩到最精炼，去冗余保信息，保持 Markdown。只输出结果。', wrap: (t) => t },
  { label: '扩写', icon: Plus, mode: 'replace', sys: '把内容展开充实：补充细节、例子、解释，保持风格与 Markdown。只输出结果。', wrap: (t) => t },
  { label: '续写', icon: CornerDownRight, mode: 'append', sys: '你是写作助手。顺着下面的内容自然地继续往下写一段，风格一致。只输出续写部分。', wrap: (t) => t },
  { label: '翻译', icon: Languages, mode: 'replace', sys: '翻译下面的内容：中文→英文，英文→中文，保留术语与 Markdown 结构。只输出译文。', wrap: (t) => t },
  { label: '修语法错字', icon: SpellCheck, mode: 'replace', sys: '修正下面内容的语法、错别字、标点，不改变原意与结构。只输出修正后的内容。', wrap: (t) => t },
  { label: '提炼要点', icon: ListChecks, mode: 'replace', sys: '把下面的内容提炼成简洁的 Markdown 要点列表（- 开头），抓重点。只输出列表。', wrap: (t) => t },
  { label: '转表格', icon: Table, mode: 'replace', sys: '把下面的内容整理成一个合适的 Markdown 表格（含表头与分隔行）。只输出表格。', wrap: (t) => t },
  { label: '改正式语气', icon: Briefcase, mode: 'replace', sys: '把下面的内容改写成正式、书面的语气，保持 Markdown。只输出结果。', wrap: (t) => t },
  { label: '摘要(插到顶部)', icon: FileText, mode: 'top', sys: '为下面的全文写一段 3-5 句的中文摘要。只输出摘要文字，不要标题。', wrap: (t) => t },
  { label: '生成大纲', icon: ListTree, mode: 'top', raw: true, sys: '为下面的内容生成一个 Markdown 标题大纲（## 开头的若干小标题）。只输出大纲。', wrap: (t) => t },
  { label: '起个标题', icon: Tag, mode: 'title', sys: '为下面的内容起一个简洁有力的标题（≤20 字），只输出标题本身。', wrap: (t) => t },
  // ===== 第二批：语气 / 结构化 / 审阅类 =====
  { label: '学术语气', icon: GraduationCap, mode: 'replace', sys: '把下面的内容改写成严谨的学术语气：客观、精确、有逻辑连接词，保持 Markdown。只输出结果。', wrap: (t) => t },
  { label: '口语化', icon: MessageSquare, mode: 'replace', sys: '把下面的内容改写成轻松口语化的表达，像和朋友聊天，但信息不丢失，保持 Markdown。只输出结果。', wrap: (t) => t },
  { label: '讲给小白听', icon: Baby, mode: 'replace', sys: '用费曼技巧把下面的内容重写：假设读者零基础，用类比和最简单的语言解释清楚，保持 Markdown。只输出结果。', wrap: (t) => t },
  { label: '提炼金句', icon: Quote, mode: 'top', raw: true, sys: '从下面的内容里提炼 1-3 句最有价值的金句，每句一行，用 Markdown 引用块格式（> 开头）。只输出引用块。', wrap: (t) => t },
  { label: '编辑评审', icon: ClipboardCheck, mode: 'append', sys: '你是严格的资深编辑。审阅下面的内容，给出 3-5 条具体、可执行的修改意见（指出位置与改法）。输出一个「## ✍️ 修改意见」小节 + 有序列表。', wrap: (t) => t },
  { label: '备选标题×5', icon: Tags, mode: 'top', raw: true, sys: '为下面的内容拟 5 个风格各异的备选标题（信息型/悬念型/数字型/对比型/金句型），输出「## 🏷 备选标题」+ 无序列表。只输出这个小节。', wrap: (t) => t },
  { label: '提行动项', icon: CheckSquare, mode: 'append', sys: '从下面的内容里提取可执行的行动项，输出一个「## ✅ 行动项」小节 + Markdown 任务清单（- [ ] 开头）。没有就输出"- [ ] （无明确行动项）"。只输出小节。', wrap: (t) => t },
  { label: '生成 FAQ', icon: HelpCircle, mode: 'append', sys: '根据下面的内容生成 3-5 个读者最可能问的问题及简答，输出「## ❓ FAQ」小节，问题用 **加粗**。只输出小节。', wrap: (t) => t },
  { label: '术语表', icon: BookOpen, mode: 'append', sys: '提取下面内容中的专业术语/概念，输出「## 📖 术语表」小节 + Markdown 表格（术语 | 解释），解释一句话。只输出小节。', wrap: (t) => t },
  { label: '智能排版', icon: Wand2, mode: 'replace', sys: '把下面的原始文本整理成规范的 Markdown：合理的标题层级、列表、强调、段落切分。必须完整保留原文的全部内容、事实、数字与代码，只调整排版结构，不得摘要、删减或省略任何段落；输出长度应与原文相当。只输出结果。', wrap: (t) => t },
  { label: '标点规范', icon: Type, mode: 'replace', sys: '按中文排版规范修正下面的内容：全角标点统一、中英文之间加空格、数字与单位规范，不改内容，完整输出全部原文。只输出结果。', wrap: (t) => t },
  { label: '双语对照', icon: Globe, mode: 'replace', sys: '把下面的内容改为逐段中英对照：每段原文后紧跟英文翻译（斜体）。保持 Markdown 结构。只输出结果。', wrap: (t) => t }
]

const PAIRS: Record<string, string> = { '(': ')', '[': ']', '{': '}', '`': '`', '"': '"', '“': '”', '（': '）' }
/** 光标位置是否在代码围栏内：闭合必须同字符、长度不短于开启围栏，且行内不能有信息串 */
const inFenceAt = (text: string, pos: number): boolean => {
  let fence: { ch: string; len: number } | null = null
  for (const line of text.slice(0, Math.max(0, pos)).split('\n')) {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (!m) continue
    const marker = m[1]
    if (!fence) fence = { ch: marker[0], len: marker.length }
    else if (marker[0] === fence.ch && marker.length >= fence.len && !m[2].trim()) fence = null
  }
  return !!fence
}

const BLOCKS: [LucideIcon, string, string][] = [
  [Heading1, '一级标题', '# '], [Heading2, '二级标题', '## '], [Heading3, '三级标题', '### '],
  [List, '无序列表', '- '], [ListOrdered, '有序列表', '1. '], [CheckSquare, '任务', '- [ ] '],
  [Quote, '引用', '> '], [Code, '代码块', '```\n\n```'], [Table, '表格', '| 列1 | 列2 |\n| --- | --- |\n| a | b |'], [Minus, '分割线', '\n---\n']
]

const CHEATS: [string, string][] = [
  ['# 标题', 'H1~H6'], ['**粗** *斜* ~~删~~', '强调'], ['`代码`', '行内代码'], ['- 项 / 1. 项', '列表'],
  ['- [ ] 待办', '任务清单'], ['> 引用', '引用块'], ['```\\n代码\\n```', '代码块'], ['| a | b |\\n|---|---|', '表格'],
  ['[文字](url)', '链接'], ['![alt](url)', '图片'], ['[[便签标题]]', '双链'], ['---', '分割线']
]

const TOOLBAR: [LucideIcon, string, (w: (b: string, a?: string, ph?: string) => void, l: (t: string) => void) => void][] = [
  [Bold, '加粗', (w) => w('**', '**', '粗体')],
  [Italic, '斜体', (w) => w('*', '*', '斜体')],
  [Strikethrough, '删除线', (w) => w('~~', '~~', '删除')],
  [Code, '行内代码', (w) => w('`', '`', 'code')],
  [Link, '链接', (w) => w('[', '](https://)', '链接文字')],
  [Brackets, '双链', (w) => w('[[', ']]', '便签标题')]
]

// 表格美化：把文档里所有 Markdown 表格的列宽对齐（CJK 按 2 宽计）
const vw = (s: string): number => [...s].reduce((a, c) => a + (/[ᄀ-￿]/.test(c) ? 2 : 1), 0)
function formatTables(src: string): string {
  const lines = src.split('\n')
  const out: string[] = []
  let i = 0
  let inFence = false
  const splitRow = (l: string): string[] => l.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim())
  const alignOf = (cell: string): 'l' | 'c' | 'r' | 'd' => {
    const m = /^(:?)-+(:?)$/.exec(cell.replace(/\s/g, ''))
    if (!m) return 'd'
    return m[1] && m[2] ? 'c' : m[2] ? 'r' : m[1] ? 'l' : 'd'
  }
  const escPipe = (cell: string): string => cell.replace(/(?<!\\)\|/g, '\\|')
  while (i < lines.length) {
    // 代码围栏内的表格不是表格：原样保留（否则会把示例代码改写坏）
    if (/^\s*(?:```|~~~)/.test(lines[i])) { inFence = !inFence; out.push(lines[i++]); continue }
    if (inFence) { out.push(lines[i++]); continue }
    if (/^\s*\|.*\|\s*$/.test(lines[i]) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      const block: string[] = []
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { block.push(lines[i]); i++ }
      const rows = block.map(splitRow)
      const aligns = (rows[1] || []).map(alignOf)
      const cols = Math.max(...rows.map((r) => r.length))
      const widths = Array.from({ length: cols }, (_, c) => Math.max(3, ...rows.map((r, ri) => (ri === 1 ? 3 : vw((r[c] || '').replace(/\\\|/g, '|'))))))
      out.push(...rows.map((r, ri) => '| ' + Array.from({ length: cols }, (_, c) => {
        const w = Math.max(3, widths[c])
        if (ri === 1) {
          const a = aligns[c] || 'd'
          if (a === 'c') return ':' + '-'.repeat(Math.max(1, w - 2)) + ':'
          if (a === 'r') return '-'.repeat(Math.max(2, w - 1)) + ':'
          if (a === 'l') return ':' + '-'.repeat(Math.max(2, w - 1))
          return '-'.repeat(w)
        }
        // 单元格里的字面竖线要重新转义，否则写回后会被拆成多列
        const cell = escPipe(r[c] || '')
        const pad = Math.max(0, w - vw((r[c] || '').replace(/\\\|/g, '|')))
        return cell + ' '.repeat(pad)
      }).join(' | ') + ' |'))
    } else { out.push(lines[i]); i++ }
  }
  return out.join('\n')
}

const KEYS: [string, string][] = [
  ['Ctrl+S', '保存'], ['Ctrl+Z / Ctrl+Y', '撤销 / 重做'], ['Ctrl+F', '查找替换'],
  ['Ctrl+1 / 2 / 3', '当前行设为 H1/H2/H3'], ['Alt+↑ / Alt+↓', '当前行上移 / 下移'],
  ['Tab', '缩进两格'], ['Enter', '智能续列表/任务'], ['( [ { ` "', '自动配对括号引号'],
  ['粘贴图片', '直接嵌入文档'], ['选中文字后粘贴网址', '自动变成链接']
]

// 导出样式主题（PDF/HTML 共用）
const EXPORT_THEMES: Record<string, { label: string; css: string }> = {
  clean: { label: '简洁', css: "body{font-family:'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;max-width:760px;margin:40px auto;padding:0 24px;line-height:1.75;color:#222}h1,h2,h3{line-height:1.3}code{background:#f2f2f2;padding:1px 5px;border-radius:3px}pre{background:#f5f5f5;padding:10px;border-radius:6px;overflow:auto}blockquote{border-left:3px solid #ccc;margin:0;padding-left:12px;color:#666}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ddd;padding:6px 10px}img{max-width:100%}" },
  github: { label: 'GitHub', css: "body{font-family:-apple-system,'Segoe UI','PingFang SC',sans-serif;max-width:860px;margin:36px auto;padding:0 28px;line-height:1.6;color:#1f2328}h1,h2{border-bottom:1px solid #d1d9e0;padding-bottom:.3em;margin-top:1.4em}h1{font-size:2em}code{background:#f0f1f2;padding:.2em .4em;border-radius:6px;font-size:.9em}pre{background:#f6f8fa;padding:14px;border-radius:8px;overflow:auto}pre code{background:none;padding:0}blockquote{border-left:4px solid #d1d9e0;margin:0;padding:0 1em;color:#59636e}table{border-collapse:collapse}th,td{border:1px solid #d1d9e0;padding:6px 13px}tr:nth-child(2n){background:#f6f8fa}img{max-width:100%}" },
  mag: { label: '杂志', css: "body{font-family:Georgia,'Songti SC','SimSun',serif;max-width:680px;margin:52px auto;padding:0 26px;line-height:1.95;color:#2b2b2b;font-size:17px}h1{font-size:2.2em;letter-spacing:.02em;border-bottom:3px double #999;padding-bottom:.35em}h2{margin-top:1.8em}code{font-family:Consolas,monospace;background:#f4f1ea;padding:1px 5px;border-radius:3px;font-size:.85em}pre{background:#f7f5f0;padding:14px;border-radius:4px;overflow:auto;border-left:3px solid #c9b992}blockquote{border:none;margin:1.4em 0;padding:0 1.6em;color:#6b5f4a;font-style:italic;font-size:1.05em}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #d8d2c4;padding:8px 12px}th{border-bottom:2px solid #a89f8d}img{max-width:100%}" }
}

export function MarkdownStudio({ open, initial, onClose, onSave, onAI, llmReady, onDetachNote }: Props): React.JSX.Element | null {
  const [title, setTitle] = useState(initial.title)
  const [md, setMd] = useState(initial.md)
  const [mode, setMode] = useState<Mode>('split')
  const [tocOpen, setTocOpen] = useState(false)
  const [msg, setMsg] = useState('')
  const [dirty, setDirty] = useState(false)
  const [filePath, setFilePath] = useState<string | undefined>()
  const [findOpen, setFindOpen] = useState(false)
  const [findText, setFindText] = useState('')
  const [replaceText, setReplaceText] = useState('')
  const [blockMenu, setBlockMenu] = useState(false)
  const [cheat, setCheat] = useState(false)
  const [zen, setZen] = useState(false)
  const [rFont, setRFont] = useState(15)
  const [rWidth, setRWidth] = useState(760)
  const [aiMenu, setAiMenu] = useState(false)
  const [aiBusy, setAiBusy] = useState<string | null>(null)
  const [light, setLight] = useState(false) // 编辑器明暗
  /** 阅读纸张（暖纸/雾蓝/松笺/夜读…）：只影响预览，不改变编辑器与导出结果 */
  const [rPaper, setRPaper] = useState<string>(() => { try { return localStorage.getItem('island.readPaper') || 'auto' } catch { return 'auto' } })
  const [notesOpen, setNotesOpen] = useState(false)
  useEffect(() => { try { localStorage.setItem('island.readPaper', rPaper) } catch { /* 忽略 */ } }, [rPaper])
  const readPaper = READ_PAPERS.find((p) => p.id === rPaper) || READ_PAPERS[0]
  /** 阅读模式的有效明暗：选了浅色纸就必须用深色墨（否则白底白字「看不清楚」） */
  const readLight = mode === 'read' ? (readPaper.light ?? light) : light
  const readBg = mode === 'read' ? (readPaper.bg ?? (light ? '#ffffff' : 'transparent')) : null
  const readInk = readPaper.ink || (light ? '#0f0f14' : ink(1))
  /** 固定纸张时把墨色/填充令牌切到与纸面对应的明暗：否则浅色主题选「夜读」会出现黑底黑字 */
  const readPaperVars = (() => {
    const wantLight = mode === 'read' ? (readPaper.light ?? light) : light
    if (wantLight) return { '--ink-l': '0.2', '--ink-2-a': '0.78', '--ink-3-a': '0.66', '--ink-4-a': '0.52', '--fill-l': '0.16', '--line-l': '0.16', '--inset-l': '0.88', '--accent-text-max-l': '0.52', '--sem-text-max-l': '0.4', '--panel-low-l': '0.94' } as React.CSSProperties
    if (mode === 'read' && readPaper.bg) return { '--ink-l': '0.95', '--ink-2-a': '0.8', '--ink-3-a': '0.62', '--ink-4-a': '0.42', '--fill-l': '0.95', '--line-l': '0.95', '--inset-l': '0.1', '--accent-text-max-l': '1' } as React.CSSProperties
    return {}
  })()
  /** 精读盘点：用 deferred 文本 + 单次 parseDoc，避免每个按键都全量解析两次 */
  const deferredMd = useDeferredValue(md)
  const deferredDoc = useMemo(() => parseDoc(deferredMd), [deferredMd])
  const readMarks = useMemo(() => collectMarks(deferredDoc), [deferredDoc])
  const readAnnos = useMemo(() => deferredDoc.flatMap((b) => (b.k === 'anno' ? [b.anno] : [])), [deferredDoc])
  const readingNotes = useMemo(() => (notesOpen ? buildReadingNotes(title, readAnnos, readMarks) : ''), [notesOpen, title, readAnnos, readMarks])
  const [autoSave, setAutoSave] = useState(false)
  const [exportMenu, setExportMenu] = useState(false)
  const [tableGrid, setTableGrid] = useState(false)
  const [emojiPick, setEmojiPick] = useState(false)
  const [customAi, setCustomAi] = useState('')
  const [askOpen, setAskOpen] = useState(false)
  const [askQ, setAskQ] = useState('')
  const [askA, setAskA] = useState('')
  const [powerOpen, setPowerOpen] = useState(false)
  const [powerGroup, setPowerGroup] = useState<MarkdownPowerGroup>('结构')
  // 第二批功能补全：正则查找 / 打字机 / 行列 / 快照 / 快捷键 / 导出主题
  const [useRegex, setUseRegex] = useState(false)
  const [typewriter, setTypewriter] = useState(false)
  const [curPos, setCurPos] = useState({ ln: 1, col: 1 })
  const [snapMenu, setSnapMenu] = useState(false)
  const [keysOpen, setKeysOpen] = useState(false)
  const [exportTheme, setExportTheme] = useState<'clean' | 'github' | 'mag'>('clean')
  const snaps = useRef<{ t: number; title: string; md: string }[]>([])
  // ===== 精读 / 精排 / 发布 =====
  /** 右键菜单（预览区）：选中文本或整篇 */
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; sel: string; off?: number } | null>(null)
  /** 右键时所选文字所在 DOM 块的文本：重复短语靠它消歧（预览偏移会被批注卡/图片/Katex 拉偏） */
  const selHintRef = useRef('')
  /** 用户手写批注的行内编辑器（记下要批注的原句；editId 存在时为「编辑已有批注」模式） */
  const [annoDraft, setAnnoDraft] = useState<{ q: string; k: AnnoKind; text: string; editId?: string; off?: number } | null>(null)
  /** AI 精读结果（可插回原文） */
  const [readOut, setReadOut] = useState<{ title: string; md: string; anchor: string; kind: AnnoKind; blockIdx?: number } | null>(null)
  /** 精排指令（AI 产出并逐字校验后） */
  const [plan, setPlan] = useState<LayoutPlan | null>(null)
  /** plan 生成时的正文快照：正文一变，旧指令必须重新校验（否则会把旧文章里的引文/划重点发出去） */
  const planSourceRef = useRef('')
  const [planRejected, setPlanRejected] = useState<string[]>([])
  const [planBusy, setPlanBusy] = useState(false)
  const [wxOpen, setWxOpen] = useState(false)
  const [wxThemeId, setWxThemeId] = useState('ink')
  const [wxAccent, setWxAccent] = useState('auto')
  const [wxMagazine, setWxMagazine] = useState(false)
  const [wxWithAnno, setWxWithAnno] = useState(true)
  /** 可视化增强：从原文自动提取数字/要点/关键判断，在适当位置插入视觉组件（不编造内容） */
  const [wxAutoViz, setWxAutoViz] = useState(true)
  const [wxOut, setWxOut] = useState<WxOutput | null>(null)
  const [cardOpen, setCardOpen] = useState(false)
  const cardBlockingRef = useRef(false)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const gutRef = useRef<HTMLDivElement>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  // 撤销/重做历史（按时间合并连续输入）
  const undoStack = useRef<string[]>([])
  const redoStack = useRef<string[]>([])
  const lastPush = useRef(0)
  /** 文档版本：AI 请求期间发生任何编辑/换文件，旧结果不得落地 */
  const docVersionRef = useRef(0)

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (open) { setTitle(initial.title); setMd(initial.md); setMode('split'); setDirty(false); setFilePath(undefined); setFindOpen(false); setZen(false); undoStack.current = []; redoStack.current = [] } }, [open])

  const change = (v: string): void => {
    docVersionRef.current++
    const t = Date.now()
    if (t - lastPush.current > 400 || !undoStack.current.length) { undoStack.current.push(md); if (undoStack.current.length > 200) undoStack.current.shift(); lastPush.current = t }
    redoStack.current = []
    setMd(v); setDirty(true)
  }
  const undo = (): void => { if (!undoStack.current.length) return; docVersionRef.current++; redoStack.current.push(md); setMd(undoStack.current.pop()!); setDirty(true) }
  const redo = (): void => { if (!redoStack.current.length) return; docVersionRef.current++; undoStack.current.push(md); setMd(redoStack.current.pop()!); setDirty(true) }
  // 全局快捷键的 effect 只在挂载时注册：必须通过 ref 调用「最新一次渲染」的 undo/redo，
  // 否则焦点离开编辑区后 Ctrl+Y 会用挂载时的 md 覆盖整篇文档
  const undoRef = useRef(undo); undoRef.current = undo
  const redoRef = useRef(redo); redoRef.current = redo
  // 自动保存（到便签，防抖 1.5s）
  // onSave 由父组件内联传入（每次父级渲染都是新引用），直接进依赖会让 1.5s 计时器被反复重置、永远不触发
  const saveRef = useRef(onSave)
  saveRef.current = onSave
  // 任何关闭路径（Esc 让位、外部打开链接、父组件卸载）都要落稿：不能只在 X 按钮里保存。
  // 用 dirtyRef 作为「已落稿」闸门：新建文档第一次保存会分配 id，若关闭时再落一次就会生成重复便签。
  const titleRef = useRef(title); titleRef.current = title
  const mdRef = useRef(md); mdRef.current = md
  const filePathRef = useRef(filePath); filePathRef.current = filePath
  const dirtyRef = useRef(dirty); dirtyRef.current = dirty
  const persist = async (): Promise<boolean> => {
    if (!dirtyRef.current) return true
    const snapshotMd = mdRef.current
    const snapshotTitle = titleRef.current
    const fp = filePathRef.current
    if (fp) {
      // 文件型文档：保存失败绝不能清脏标记（占用/只读/超 20MB 时旧实现会静默丢稿）
      try {
        const r = await island.saveMdFile(snapshotMd, snapshotTitle.trim() || '未命名文档', fp)
        if (!r.ok) { flash(`自动保存失败：${r.error || '文件不可写'}`); return false }
      } catch (err) {
        flash(`自动保存失败：${err instanceof Error ? err.message : String(err)}`)
        return false
      }
    } else {
      saveRef.current(snapshotTitle.trim() || '未命名文档', snapshotMd)
    }
    // await 期间用户继续输入：新内容还没落盘，不能清脏/不能关闭
    if (mdRef.current !== snapshotMd || titleRef.current !== snapshotTitle) return false
    dirtyRef.current = false
    setDirty(false)
    return true
  }
  useEffect(() => {
    if (!autoSave || !dirty) return
    const t = setTimeout(() => { void persist() }, 1500)
    return () => clearTimeout(t)
  }, [autoSave, dirty, md, title])
  useEffect(() => () => { void persist() }, [])
  // Esc 分层：工作台内的右键菜单/批注编辑器/AI 结果/公众号/卡片浮层先关，Esc 不再直接掀掉整个工作台
  useEffect(() => {
    const onUndo = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement | null
      const inField = !!target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable)
      if (inField || !(e.ctrlKey || e.metaKey) || e.altKey) return
      const k = e.key.toLowerCase()
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); undoRef.current() } else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redoRef.current() }
    }
    window.addEventListener('keydown', onUndo, true)
    return () => window.removeEventListener('keydown', onUndo, true)
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return
      if (annoDraft) { setAnnoDraft(null); e.preventDefault(); e.stopPropagation(); return }
      if (ctxMenu) { setCtxMenu(null); e.preventDefault(); e.stopPropagation(); return }
      if (readOut) { setReadOut(null); e.preventDefault(); e.stopPropagation(); return }
      if (cardOpen) {
        e.preventDefault(); e.stopPropagation()
        if (cardBlockingRef.current) { flash('导出/生成进行中，完成后会自动关闭或可再按 Esc'); return }
        setCardOpen(false); return
      }
      if (notesOpen) { setNotesOpen(false); e.preventDefault(); e.stopPropagation(); return }
      if (wxOpen) { setWxOpen(false); e.preventDefault(); e.stopPropagation(); return }
      // 工具栏浮层：逐个关闭，不让 Esc 直接掀掉整个工作台
      const closers: Array<[boolean, () => void]> = [
        [aiMenu, () => setAiMenu(false)], [exportMenu, () => setExportMenu(false)],
        [blockMenu, () => setBlockMenu(false)], [tableGrid, () => setTableGrid(false)],
        [emojiPick, () => setEmojiPick(false)], [cheat, () => setCheat(false)],
        [keysOpen, () => setKeysOpen(false)], [snapMenu, () => setSnapMenu(false)],
        [powerOpen, () => setPowerOpen(false)], [askOpen, () => setAskOpen(false)],
        [findOpen, () => setFindOpen(false)]
      ]
      for (const [open, close] of closers) if (open) { close(); e.preventDefault(); e.stopPropagation(); return }
      // 没有内层浮层：Esc 关闭工作台前先等文件保存（保存失败就不关，避免静默丢稿）
      e.preventDefault(); e.stopPropagation()
      void persist().then((ok) => { if (ok) onClose() })
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [annoDraft, ctxMenu, readOut, cardOpen, notesOpen, wxOpen, aiMenu, exportMenu, blockMenu, tableGrid, emojiPick, cheat, keysOpen, snapMenu, powerOpen, askOpen, findOpen, onClose])

  const wrapSel = (before: string, after = '', ph = '文字'): void => {
    const ta = taRef.current; if (!ta) return
    const s = ta.selectionStart, e = ta.selectionEnd
    const sel = md.slice(s, e) || ph
    change(md.slice(0, s) + before + sel + after + md.slice(e))
    requestAnimationFrame(() => { ta.focus(); ta.setSelectionRange(s + before.length, s + before.length + sel.length) }
    )
  }
  // 光标 行:列（底栏显示）+ 打字机模式（光标行滚动居中）；读 ta.value 而非 md，避免 setState 异步导致的旧值
  const trackCursor = (): void => {
    const ta = taRef.current; if (!ta) return
    const pre = ta.value.slice(0, ta.selectionStart)
    const lines = pre.split('\n')
    setCurPos((p) => (p.ln === lines.length && p.col === lines[lines.length - 1].length + 1 ? p : { ln: lines.length, col: lines[lines.length - 1].length + 1 }))
    if (typewriter) { ta.scrollTop = Math.max(0, lines.length * 22 - ta.clientHeight / 2); syncScroll() }
  }
  const insertBlock = (t: string): void => {
    const ta = taRef.current; const s = ta?.selectionStart ?? md.length
    const pre = md.slice(0, s)
    const post = md.slice(s)
    // 块必须独占整行：否则闭合围栏会和后面的文字粘在同一行，后续整篇被吞进代码块
    const nl = md.includes('\r\n') ? '\r\n' : '\n'
    const block = t.replace(/\r?\n/g, nl)
    const preSep = pre ? (pre.endsWith(nl + nl) ? '' : pre.endsWith(nl) ? nl : nl + nl) : ''
    const postSep = post && !post.startsWith(nl) ? nl : ''
    const ins = preSep + block + postSep
    change(pre + ins + post)
    requestAnimationFrame(() => { ta?.focus(); const p = s + ins.length; ta?.setSelectionRange(p, p) })
    setBlockMenu(false)
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    // 输入法合成中（中文候选词确认的 Enter/方向键）不能当成编辑器快捷键
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    const ta = e.currentTarget
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); return }
    if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) { e.preventDefault(); redo(); return }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void save(); return }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); if (findOpen) { setFindOpen(false); requestAnimationFrame(() => setFindOpen(true)) } else setFindOpen(true); return }
    const s = ta.selectionStart, en = ta.selectionEnd
    // Ctrl+1/2/3：当前行设为对应级别标题（重复按同级则原样保留 # 数）
    if ((e.ctrlKey || e.metaKey) && ['1', '2', '3'].includes(e.key) && !inFenceAt(md, s) && !/^ {0,3}(`{3,}|~{3,})/.test(md.slice(md.lastIndexOf('\n', s - 1) + 1))) {
      e.preventDefault()
      const ls = md.lastIndexOf('\n', s - 1) + 1
      const le = md.indexOf('\n', s)
      const end = le === -1 ? md.length : le
      const line = md.slice(ls, end)
        .replace(/^#{1,6}\s*/, '')
        .replace(/^(\s*)(?:[-*+]|\d+[.)])\s+/, '$1')
        .replace(/^(\s*)>\s?/, '$1')
      const head = '#'.repeat(Number(e.key)) + ' '
      change(md.slice(0, ls) + head + line + md.slice(end))
      requestAnimationFrame(() => ta.setSelectionRange(ls + head.length + line.length, ls + head.length + line.length))
      return
    }
    // Alt+↑/↓：当前行与相邻行交换（移动行）
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault()
      const lines = md.split('\n')
      const ln = md.slice(0, s).split('\n').length - 1
      const col = s - (md.lastIndexOf('\n', s - 1) + 1)
      const target = e.key === 'ArrowUp' ? ln - 1 : ln + 1
      if (target < 0 || target >= lines.length) return
      ;[lines[ln], lines[target]] = [lines[target], lines[ln]]
      change(lines.join('\n'))
      const before = lines.slice(0, target).reduce((a, l) => a + l.length + 1, 0)
      const npos = before + Math.min(col, lines[target].length)
      requestAnimationFrame(() => ta.setSelectionRange(npos, npos))
      return
    }
    if (e.key === 'Tab') {
      e.preventDefault()
      if (s === en) { change(md.slice(0, s) + '  ' + md.slice(en)); requestAnimationFrame(() => ta.setSelectionRange(s + 2, s + 2)); return }
      // 有选区：按行缩进，保留选区（旧实现会把整段选区替换成两个空格）
      const lineStart = md.lastIndexOf('\n', s - 1) + 1
      const slice = md.slice(lineStart, en)
      // 选区以换行结尾时 split 会多出一个空段，不能给它也加缩进（否则多缩一行且选区错位）
      const indented = slice.split('\n').map((l, idx, arr) => (idx === arr.length - 1 && l === '' ? '' : '  ' + l)).join('\n')
      change(md.slice(0, lineStart) + indented + md.slice(en))
      const grow = indented.length - slice.length
      requestAnimationFrame(() => ta.setSelectionRange(s + 2, en + grow))
      return
    }
    // 自动配对后继续输入闭合符：只跳过已有闭合，不再插一对（否则 "a" 会变成 "a"""）
    if (s === en && md[s] === e.key && (e.key === '"' || e.key === "'" || e.key === '`' || e.key === ')' || e.key === ']' || e.key === '}')) {
      e.preventDefault(); ta.setSelectionRange(s + 1, s + 1); return
    }
    // 自动配对
    if (PAIRS[e.key] && s === en) { e.preventDefault(); const close = PAIRS[e.key]; change(md.slice(0, s) + e.key + close + md.slice(s)); requestAnimationFrame(() => ta.setSelectionRange(s + 1, s + 1)); return }
    // 回车续列表/任务
    if (e.key === 'Enter' && s === en && !inFenceAt(md, s)) {
      const lineStart = md.lastIndexOf('\n', s - 1) + 1
      const line = md.slice(lineStart, s)
      const m = line.match(/^(\s*)([-*+] \[[ xX]\] |[-*+] |\d+[.)] )/)
      if (m) {
        const marker = m[2].replace(/\[[xX]\]/, '[ ]')
        const content = line.slice(m[0].length)
        if (!content.trim()) { e.preventDefault(); change(md.slice(0, lineStart) + md.slice(s)); requestAnimationFrame(() => ta.setSelectionRange(lineStart, lineStart)); return }
        e.preventDefault()
        const num = /^(\d+)([.)])/.exec(m[2])
        const nextMarker = num ? `${m[1]}${Number(num[1]) + 1}${num[2]} ` : `${m[1]}${marker}`
        const ins = '\n' + nextMarker
        change(md.slice(0, s) + ins + md.slice(s)); requestAnimationFrame(() => ta.setSelectionRange(s + ins.length, s + ins.length))
      }
    }
  }

  const toc = useMemo(() => {
    const items: { level: number; text: string; idx: number; line: number }[] = []
    let idx = 0
    // 从文档模型取标题：代码围栏里的 `# 注释` 不会被当成标题，序号与预览的 data-mdh 一致
    for (const b of deferredDoc) if (b.k === 'h') items.push({ level: b.level, text: blockText(b), idx: idx++, line: b.line })
    return items
  }, [deferredDoc])
  const stats = useMemo(() => {
    const source = deferredMd
    const cjk = (source.match(/[一-龥]/g) || []).length
    const en = (source.match(/[a-zA-Z0-9]+/g) || []).length
    const taskTotal = (source.match(/^\s*- \[[ x]\]/gim) || []).length
    const taskDone = (source.match(/^\s*- \[x\]/gim) || []).length
    return { chars: source.length, words: cjk + en, min: Math.max(1, Math.ceil((cjk + en) / 300)), lines: source.split('\n').length, taskTotal, taskDone }
  }, [deferredMd])
  // 查找计数：普通模式按子串；正则模式按 RegExp（非法正则返回 -1 → 界面提示）
  const findCount = useMemo(() => {
    if (!findText) return 0
    if (!useRegex) return md.split(findText).length - 1
    try { return (md.match(new RegExp(findText, 'g')) || []).length } catch { return -1 }
  }, [md, findText, useRegex])

  if (!open) return null

  const flash = (t: string): void => { setMsg(t); setTimeout(() => setMsg(''), 2200) }

  // AI 增强：对选区（无选区=全文）执行，结果按 mode 落回
  const runAI = async (a: AiAction): Promise<void> => {
    if (!llmReady) { flash('请先在设置里配置问答模型'); return }
    const ta = taRef.current
    const s = ta?.selectionStart ?? 0, e = ta?.selectionEnd ?? 0
    const hasSel = e > s
    // 整篇覆盖型动作不能把 island:anno/plan/viz 图层喂给模型：按解析后的真实块判断（兼容 ```anno / island-anno / 四反引号等写法）
    if (!hasSel && a.mode !== 'append' && a.mode !== 'top' && a.mode !== 'title') {
      const layers = parseDoc(md).filter((b) => b.k === 'anno' || b.k === 'viz' || b.k === 'plan')
      if (layers.length) { flash('正文含批注/精排图层，整篇改写会丢失它们；请先选中要改写的段落'); return }
    }
    const target = (hasSel ? md.slice(s, e) : md).trim()
    if (!target) { flash('没有内容可处理'); return }
    const version = docVersionRef.current
    setAiBusy(a.label)
    let r: { ok: boolean; text?: string; error?: string; truncated?: boolean }
    try {
      r = await onAI(a.sys, a.wrap(target))
    } catch (err) {
      setAiBusy(null); setAiMenu(false)
      flash(`AI 请求失败：${err instanceof Error ? err.message : String(err)}`)
      return
    }
    setAiBusy(null); setAiMenu(false)
    if (!r.ok || !r.text) { flash(r.error || 'AI 处理失败'); return }
    if (docVersionRef.current !== version) { flash('正文在 AI 处理期间发生了变化，结果未应用（请重试）'); return }
    // 替换型动作输出被截断时不能落地：会把后半篇正文静默删掉
    if (r.truncated) { flash('AI 输出达到长度上限（已截断），未应用；请缩小选区或分段处理'); return }
    // 只剥成对且语言为 markdown/md/空的围栏；```js 等语言围栏原样保留（旧实现会把结尾围栏剥掉，留下未闭合代码块）
    const fence = /^```(?:markdown|md)?[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/i.exec(r.text.trim())
    const out = (fence ? fence[1] : r.text).trim()
    if (!out) { flash('AI 返回为空，未修改正文'); return }
    setDirty(true)
    if (a.mode === 'title') { setTitle(out.split('\n')[0].replace(/^#+\s*/, '').slice(0, 40)); flash('✓ 已生成标题'); return }
    if (a.mode === 'top') { change((a.raw ? out : `> ${out.replace(/\n/g, '\n> ')}`) + '\n\n' + md); flash('✓ 已插到顶部'); return }
    if (a.mode === 'append') { const at = hasSel ? e : md.length; const pre = md.slice(0, at); change(pre + (pre.endsWith('\n\n') ? '' : '\n\n') + out + md.slice(at)); flash('✓ 已续写'); return }
    if (hasSel) { change(md.slice(0, s) + out + md.slice(e)); requestAnimationFrame(() => taRef.current?.setSelectionRange(s, s + out.length)) } else change(out)
    flash('✓ ' + a.label)
  }
  const save = async (): Promise<void> => {
    const t = title.trim() || '未命名文档'
    const snapshotMd = md
    const snapshotTitle = title
    if (filePath) {
      // 打开的外部文件只写文件：不再把内容塞回便签（否则会静默生成一条新便签）
      try {
        const r = await island.saveMdFile(snapshotMd, t, filePath)
        if (r.ok) {
          if (mdRef.current === snapshotMd && titleRef.current === snapshotTitle) {
            dirtyRef.current = false
            setDirty(false)
            flash('✓ 已保存到文件')
          } else flash('已保存先前版本；保存期间的新改动尚未写盘，请再保存一次')
        } else flash(`保存文件失败：${r.error || '文件不可写（可能被占用/只读）'}`)
      } catch (err) { flash(`保存文件失败：${err instanceof Error ? err.message : String(err)}`) }
      return
    }
    dirtyRef.current = false
    setDirty(false)
    onSave(t, snapshotMd)
    flash('✓ 已保存到便签')
  }
  const openFile = async (): Promise<void> => {
    // 打开文件会整体替换正文：先把未保存修改落回便签，保存失败就不继续（否则静默丢稿）
    if (dirty) {
      const saved = await persist()
      if (!saved) { flash('当前文档保存失败，已取消打开新文件'); return }
    }
    try {
      const r = await island.openMdFile()
      if (r.ok && typeof r.content === 'string') {
        setMd(r.content); setFilePath(r.path); setTitle((r.name || '').replace(/\.(md|markdown|txt|mdx)$/i, '')); setDirty(false)
        // 文档级状态全部重置：撤销栈、精排方案、AI 结果、批注草稿、菜单、选区（否则旧文档内容会串进新文档）
        undoStack.current = []; redoStack.current = []; lastPush.current = 0
        snaps.current = []
        docVersionRef.current++
        setPlan(null); setPlanRejected([]); planSourceRef.current = ''
        setReadOut(null); setAnnoDraft(null); setCtxMenu(null); setWxOpen(false); setCardOpen(false)
        // 打开外部文件后与便签脱钩：保存只写文件，不能再把原便签整篇覆盖
        onDetachNote?.()
        flash('✓ 已打开 ' + r.name)
      } else flash(r.error ? `打开失败：${r.error}` : '已取消打开')
    } catch (err) { flash(`打开失败：${err instanceof Error ? err.message : String(err)}`) }
  }
  const copyRich = async (): Promise<void> => {
    // 走公众号素排生成器：划线是真高亮、批注是真卡片（旧的 mdToHtml 会把 == 与围栏原样吐出来）
    try {
      const out = buildWechat(parseDoc(md), { theme: wxTheme('plain'), title: title || undefined, annotations: ['note', 'remark', 'ask', 'insight', 'summary', 'quotes', 'glossary', 'todo', 'ai'], marks: true })
      // 透明置顶窗失焦时渲染层 clipboard.write 会被拒；富文本必须走主进程并读回校验
      const r = await island.clipWriteRich(out.html, out.plain)
      if (!r.ok) { flash('复制失败：剪贴板没有写入 HTML'); return }
      const back = (await island.clipReadText()).replace(/\s+/g, '')
      const expect = out.plain.replace(/\s+/g, '')
      if (!back || Math.abs(back.length - expect.length) > Math.max(4, expect.length * 0.02)) { flash('复制失败：剪贴板读回校验未通过'); return }
      flash('✓ 已复制富文本（含批注与划线）')
    } catch (err) {
      flash(`复制失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }
  const replaceAll = (): void => {
    if (!findText) return
    if (useRegex) {
      // 用函数返回替换文本：否则替换串里的 $& / $1 会被当成正则分组引用
      try { change(md.replace(new RegExp(findText, 'g'), () => replaceText)); flash(`已按正则替换 ${findCount} 处`) } catch { flash('正则表达式无效') }
    } else { change(md.split(findText).join(replaceText)); flash(`已替换 ${findCount} 处`) }
  }
  // 版本快照：会话内最多保留 10 版，可一键回滚
  const takeSnap = (): void => { snaps.current = [{ t: Date.now(), title, md }, ...snaps.current].slice(0, 10); flash('✓ 已存快照（本次打开期间可回滚）') }
  const restoreSnap = (s: { t: number; title: string; md: string }): void => { docVersionRef.current++; change(s.md); setTitle(s.title); setSnapMenu(false); flash('✓ 已回滚到快照') }

  /* ============ 精读（划线 / 批注 / AI 精读） ============ */

  /** 当前选区在预览文本中的字符偏移：重复短语靠它区分「第几处」 */
  const previewOffset = (): number => {
    const sel = window.getSelection()
    if (!sel?.anchorNode || !previewRef.current) return -1
    try {
      const r = document.createRange()
      r.selectNodeContents(previewRef.current)
      r.setEnd(sel.anchorNode, sel.anchorOffset)
      return r.toString().length
    } catch { return -1 }
  }

  /** 选区所在正文块（优先用预览偏移消歧；跨块选区返回 null） */
  const selBlock = (sel: string, off?: number): { idx: number; text: string; sub?: string } | null => {
    const doc = parseDoc(md)
    type TextBlock = Extract<import('../logic/docModel.ts').DocBlock, { k: 'p' }>
    const ok = (b: { k: string }): b is TextBlock => b.k === 'p' || b.k === 'h'
    // ⓪ DOM 块提示优先：批注卡/图片/公式会让预览字符偏移失真，用「所选文字所在块的文本」直接锁定
    const nh = squash(selHintRef.current || '').slice(0, 80)
    if (nh) {
      const hits: Array<{ i: number; at: number }> = []
      let acc0 = 0
      for (let i = 0; i < doc.length; i++) {
        const b = doc[i]
        const t = b.k === 'anno' || b.k === 'viz' || b.k === 'plan' || b.k === 'hr' ? '' : blockText(b)
        if (t && ok(b) && squash(t).includes(nh) && locateInline(b.text, sel)) hits.push({ i, at: acc0 })
        acc0 += t.length
      }
      if (hits.length) {
        const base = typeof off === 'number' && off >= 0 ? off : 0
        const best = hits.reduce((a, b) => (Math.abs(b.at - base) < Math.abs(a.at - base) ? b : a))
        return { idx: best.i, text: doc[best.i].k === 'p' || doc[best.i].k === 'h' ? (doc[best.i] as { text: string }).text : sel }
      }
    }
    // ① 按预览偏移找块：渲染文本与源文的差异只影响几字，足以区分重复短语
    if (typeof off === 'number' && off >= 0) {
      let acc = 0
      for (let i = 0; i < doc.length; i++) {
        const b = doc[i]
        const t = b.k === 'anno' || b.k === 'viz' || b.k === 'plan' || b.k === 'hr' ? '' : blockText(b)
        const len = t.length
        if (len && off >= acc && off <= acc + len + 2) {
          if (ok(b) && locateInline(b.text, sel)) return { idx: i, text: b.text }
          // 偏移落在相邻块边界：再试前后各一块
          for (const j of [i + 1, i - 1]) {
            const bj = doc[j]
            if (bj && ok(bj) && locateInline(bj.text, sel)) return { idx: j, text: bj.text }
          }
        }
        acc += len
      }
    }
    // ①b 列表项 / 引用行：选区完整落在某一项/某一行里时，划线写回该项文本
    for (let i = 0; i < doc.length; i++) {
      const b = doc[i]
      if (b.k === 'list') {
        for (const it of b.items) if (locateInline(it.text, sel)) return { idx: i, text: it.text, sub: it.text }
      }
      if (b.k === 'quote') {
        for (const line of b.lines) if (locateInline(line, sel)) return { idx: i, text: line, sub: line }
      }
    }
    // ② 回退：全文首个命中
    const i = findAnchorBlock(doc, sel)
    if (i < 0) return null
    const b = doc[i]
    return ok(b) ? { idx: i, text: b.text as string } : null
  }

  /** 在锚点块之后写入批注围栏；找不到锚点返回 false（原文可能已变化） */
  const writeAnno = (anchor: string, anno: Omit<Anno, 'id' | 'by' | 'at'>, off?: number): boolean => {
    const doc = parseDoc(md)
    const hit = selBlock(anchor, off)
    const i = hit ? hit.idx : findAnchorBlock(doc, anchor)
    if (i < 0) { setCtxMenu(null); return false }
    const patch = insertAfter(md, doc[i], annoFence({ ...anno, id: newAnnoId(), by: 'me', at: Date.now() } as Anno))
    change(applyPatch(md, patch))
    return true
  }

  /** 把新行内内容写回块：保留标题的 # 前缀与引用的 > 前缀，避免划线把标题降级成正文 */
  const writeInline = (idx: number, next: string, sub?: string): boolean => {
    const doc = parseDoc(md)
    const b = doc[idx]
    if (!b) return false
    const range = blockRange(md, b)
    const raw = md.slice(range.start, range.end)
    if (b.k === 'h') {
      const m = /^(#{1,6}\s+)/.exec(raw)
      if (!m) return false
      change(md.slice(0, range.start) + m[1] + next + md.slice(range.end))
      return true
    }
    if (b.k === 'list' || b.k === 'quote') {
      // 只替换命中的那一项/那一行文本（块的其余内容原样保留）
      if (!sub) return false
      const at = raw.indexOf(sub)
      if (at < 0) return false
      change(md.slice(0, range.start + at) + next + md.slice(range.start + at + sub.length))
      return true
    }
    if (b.k === 'p') {
      change(md.slice(0, range.start) + next + md.slice(range.end))
      return true
    }
    return false
  }

  /** 给选区加划线；wrapMark 加不上时如实提示 */
  const applyMark = (sel: string, color: MarkColor, off?: number): void => {
    const hit = selBlock(sel, off)
    if (!hit) { flash('跨段选区暂不支持划线，可以只选一段里的文字'); return }
    // 已划线则改为换色（同一句重复点颜色不该报「加不了」）
    const existing = markAt(hit.text, sel)
    if (existing) {
      const cleared = unwrapMark(hit.text, sel)
      const next2 = cleared ? wrapMark(cleared, sel, color) : null
      if (next2 && writeInline(hit.idx, next2, hit.sub)) { flash(`✓ 已改为${MARK_LABEL[color]}`); setCtxMenu(null); return }
    }
    const next = wrapMark(hit.text, sel, color)
    if (!next) { flash('这里加不了划线（碰到 **粗体** / `代码` 的边界），可以试试少选一点'); return }
    if (!writeInline(hit.idx, next, hit.sub)) { flash('这段暂不支持划线（列表/表格/代码里请用笔记）'); return }
    flash(`✓ 已划${MARK_LABEL[color]}`)
    setCtxMenu(null)
  }

  /** 取消划线：选中的文字已在某条划线上时，一键去掉（再点同色会提示「加不了」，必须给退路） */
  const clearMark = (sel: string, off?: number): void => {
    const hit = selBlock(sel, off)
    if (!hit) { flash('跨段选区暂不支持'); return }
    const next = unwrapMark(hit.text, sel)
    if (!next) { flash('选区上没有划线'); return }
    if (!writeInline(hit.idx, next, hit.sub)) { flash('这段暂不支持划线'); return }
    flash('✓ 已取消划线')
    setCtxMenu(null)
  }
  /** 选区是否已划线（菜单据此显示「取消划线」） */
  const selMarked = (sel: string): boolean => {
    if (!sel) return false
    const hit = selBlock(sel)
    return !!hit && !!markAt(hit.text, sel)
  }

  /** 写笔记 / 备注：先弹行内编辑器 */
  const openAnnoDraft = (sel: string, k: 'note' | 'remark', off?: number): void => {
    setCtxMenu(null)
    setAnnoDraft({ q: sel, k, text: '', off })
  }
  /** 编辑已有批注：编辑器改为替换模式（保留原类型/回答字段，只改正文与原句） */
  const editAnno = (id: string): void => {
    const found = parseDoc(md).find((b) => b.k === 'anno' && b.anno.id === id)
    if (!found || found.k !== 'anno') { flash('找不到这条批注（原文可能已变化）'); return }
    setCtxMenu(null)
    setAnnoDraft({ q: found.anno.q || '', k: found.anno.k, text: found.anno.t || found.anno.a || '', editId: id })
  }
  const deleteAnno = (id: string): void => {
    const r = removeAnno(md, id)
    if (!r) { flash('找不到这条批注（原文可能已变化）'); return }
    change(applyPatch(md, r))
    flash('✓ 已删除批注')
  }
  const saveAnnoDraft = (): void => {
    if (!annoDraft) return
    const t = annoDraft.text.trim()
    if (!t) { setAnnoDraft(null); return }
    if (annoDraft.editId) {
      const found = parseDoc(md).find((b) => b.k === 'anno' && b.anno.id === annoDraft.editId)
      if (!found || found.k !== 'anno') { flash('找不到原批注（原文可能已变化）'); return }
      const updated: Anno = { ...found.anno, k: annoDraft.k, q: annoDraft.q || undefined, t, by: 'me', at: Date.now() }
      const r = replaceAnno(md, annoDraft.editId, updated)
      if (!r) { flash('找不到原批注（原文可能已变化）'); return }
      change(applyPatch(md, r))
      setAnnoDraft(null)
      flash('✓ 已更新批注')
      return
    }
    if (!writeAnno(annoDraft.q || title, { k: annoDraft.k, q: annoDraft.q || undefined, t }, annoDraft.off)) { flash('找不到批注位置（原文可能已变化）'); return }
    setAnnoDraft(null)
    flash('✓ 已插入批注')
  }

  /** 预览里的批注卡：与导出同构（左色条 + 类型标签 + 原句 + 正文），悬停可编辑/删除 */
  const renderAnnoCard = (raw: string): React.ReactNode => {
    const a = parseAnno(raw)
    if (!a) return null
    // 亮色编辑模式下批注卡在浅底上：墨色改用固定深色（否则白底白字）
    const aInk = (l: 1 | 2 | 3): string => (readLight ? ['#111111', '#4a4a4a', '#6b6b6b'][l - 1] : ink(l))
    const tone = a.k === 'todo' ? sem.warn : a.k === 'ask' ? sem.run : a.k === 'insight' ? sem.focus : a.k === 'quotes' ? sem.warn : a.k === 'glossary' ? sem.calm : accent()
    const body = a.k === 'ask' ? (a.a || a.t) : (a.t || a.a)
    return (
      <div className="anno-card" style={{ position: 'relative', margin: '10px 0 14px', borderLeft: `3px solid ${tone}`, background: fill(1), borderRadius: `0 ${R.md}px ${R.md}px 0`, padding: '10px 13px 11px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 5 }}>
          <span style={{ fontSize: 10, fontWeight: 800, letterSpacing: '0.08em', color: readLight ? aInk(2) : tone }}>{ANNO_KIND_LABEL[a.k]}{a.by === 'ai' ? ' · AI' : ''}</span>
          <span style={{ flex: 1 }} />
          <span className="anno-card-acts" style={{ display: 'flex', gap: 2 }}>
            <button type="button" className="hv" title="编辑这条批注" onClick={(e) => { e.stopPropagation(); editAnno(a.id) }} style={{ width: 22, height: 22, padding: 0, border: 'none', borderRadius: R.sm, background: 'transparent', color: ink(3), cursor: 'pointer', display: 'grid', placeItems: 'center' }}><PenLine size={12} strokeWidth={1.9} /></button>
            <button type="button" className="hv" title="删除这条批注" onClick={(e) => { e.stopPropagation(); deleteAnno(a.id) }} style={{ width: 22, height: 22, padding: 0, border: 'none', borderRadius: R.sm, background: 'transparent', color: sem.danger, cursor: 'pointer', display: 'grid', placeItems: 'center' }}><Trash2 size={12} strokeWidth={1.9} /></button>
          </span>
        </div>
        {a.q ? <div style={{ fontSize: 11.5, lineHeight: 1.65, color: aInk(2), margin: '0 0 6px', paddingLeft: 8, borderLeft: `2px solid ${hairline(0.14)}` }}>「{a.q}」</div> : null}
        {body ? <div style={{ fontSize: 12.5, lineHeight: 1.75, color: aInk(1) }}><Markdown text={body} light={readLight} noRemoteImages /></div> : null}
        {a.items?.length ? <ul style={{ margin: body ? '6px 0 0' : 0, paddingLeft: 18, fontSize: 12.5, lineHeight: 1.75, color: aInk(1) }}>{a.items.map((it, i) => <li key={i}>{it}</li>)}</ul> : null}
        {a.terms?.length ? <div style={{ marginTop: body ? 6 : 0, fontSize: 12.5, lineHeight: 1.75, color: aInk(1) }}>{a.terms.map((g, i) => <div key={i}><b style={{ color: accentText(0.9) }}>{g.term}</b>：{g.def}</div>)}</div> : null}
      </div>
    )
  }

  /** AI 精读：结果先进结果面板，用户决定插回位置（不自动改文章） */
  const runReadAI = async (kind: 'ai' | 'ask' | 'quotes' | 'summary' | 'glossary' | 'todo' | 'insight', sel: string, off?: number): Promise<void> => {
    if (!llmReady) { flash('请先在设置里配置问答模型'); return }
    const target = (sel || md).slice(0, 12000)
    if (!target.trim()) { flash('没有内容可处理'); return }
    setCtxMenu(null)
    setAiBusy('精读')
    try {
      const sys: Record<string, string> = {
        ai: '你是严谨的阅读批注助手。对下面的内容写 2-4 条批注：每条以 **不超过 12 字的小标题**：1-2 句批语 的形式，指出关键概念、论据、疑问或反例，总共不超过 400 字。只输出批注。',
        ask: '你是阅读助手。读者对文中选中内容有疑问，基于该内容简洁回答（不超过 200 字，Markdown）。只输出回答。',
        quotes: '从下面的内容里提炼 1-3 句最有价值的原句（必须逐字摘自原文，可跨标点截取连续片段，一个字都不能改），每句一行，用 Markdown 引用块（> 开头）。只输出引用块。',
        summary: '提炼核心：3-5 条要点（必须逐字摘自原文，可跨标点截取）+ 一句自己的结论。Markdown 列表，不超过 300 字。只输出结果。',
        glossary: '提取专业术语/概念，输出 Markdown 表格（术语 | 一句话解释），3-6 行，术语必须原文出现。只输出表格。',
        todo: '提取可执行的行动项，输出 Markdown 任务清单（- [ ] 开头），2-5 条具体动作短语（≤20 字），可化用原文但不能编造原文没有的行动。只输出清单。',
        insight: '作为读者为这篇文章起草读后感（第一人称，120-200 字，克制而有温度：这篇文字让你想到了什么、你会怎么做）。只输出读后感正文。'
      }
      // 必须在 await 之前算好块位置：右键菜单点击后选区常已折叠，previewOffset 会退化成 -1
      // selBlock 只返回段落/标题；列表/引用/表格里的选区也要记录块号，否则“插入到该段后”会退化成文末
      const at = sel
        ? (selBlock(sel, off) ?? (() => {
            const doc = parseDoc(md)
            const i = findAnchorBlockLoose(doc, sel)
            return i >= 0 ? { idx: i, text: sel } : null
          })())
        : null
      const version = docVersionRef.current
      const r = await onAI(sys[kind], target)
      if (!r.ok || !r.text) { flash(r.error || 'AI 处理失败'); return }
      if (docVersionRef.current !== version) { flash('正文在 AI 处理期间发生了变化，结果未应用（请重试）'); return }
      if (!sel && md.length > 12000) flash('长文仅分析了前 12000 字；可选中后半段单独处理')
      setReadOut({ title: ANNO_KIND_LABEL[kind] + (r.truncated ? ' · 截断' : ''), md: r.text.trim(), anchor: sel, kind, blockIdx: at?.idx })
      if (r.truncated) flash('输出达到模型上限，结果可能不完整；建议缩小选区或分段重试')
    } catch (err) {
      flash(`精读失败：${err instanceof Error ? err.message : String(err)}`)
    } finally { setAiBusy(null) }
  }

  /** AI 结果插回：有锚点插锚点块后，否则文末 */
  const insertReadOut = (atEnd: boolean): void => {
    if (!readOut) return
    const anno: Omit<Anno, 'id' | 'by' | 'at'> = { k: readOut.kind, q: readOut.anchor || undefined, t: readOut.md }
    const doc = parseDoc(md)
    // AI 请求期间用户可能编辑了正文：旧块序号即使仍存在，也可能已是别的段落。
    // 必须复核「该块现在仍包含锚点原文」，否则回退到全文找锚点，再不行才文末。
    const na = squash(readOut.anchor || '')
    let byIdx = typeof readOut.blockIdx === 'number' && readOut.blockIdx >= 0 && readOut.blockIdx < doc.length ? readOut.blockIdx : -1
    if (byIdx >= 0 && (!na || !squash(blockText(doc[byIdx])).includes(na))) byIdx = -1
    if (byIdx < 0 && na) byIdx = findAnchorBlockLoose(doc, readOut.anchor)
    const anchorOk = byIdx >= 0
    if (!atEnd && readOut.anchor && !anchorOk) flash('原文已变化，找不到锚点：已改为插入文末')
    if (!atEnd && anchorOk) {
      change(applyPatch(md, insertAfter(md, doc[byIdx], annoFence({ ...anno, id: newAnnoId(), by: 'ai', at: Date.now() } as Anno))))
    } else {
      change(applyPatch(md, appendDoc(md, annoFence({ ...anno, id: newAnnoId(), by: 'ai', at: Date.now() } as Anno))))
    }
    setReadOut(null)
    flash('✓ 已插入文章')
    // 插入后把新批注滚到视野里（否则用户看不到插到哪了）
    requestAnimationFrame(() => {
      const cards = Array.from(previewRef.current?.querySelectorAll('.anno-card') || [])
      if (!cards.length) return
      // 文末插入取最后一张；锚点插入取锚点附近（按原句匹配）的那张
      const q = readOut.anchor.slice(0, 20)
      const target = atEnd || !q ? cards[cards.length - 1] : (cards.find((c) => c.textContent?.includes(q)) || cards[cards.length - 1])
      target.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
  }

  /* ============ 精排（AI 指令层） ============ */

  const runPlan = async (): Promise<void> => {
    if (!llmReady) { flash('精排需要先在设置里配置问答模型'); return }
    if (planBusy) return
    setPlanBusy(true)
    try {
      const docForPlan = parseDoc(md)
      const { system, user } = buildEditorialPrompt(docForPlan)
      const r = await onAI(system, user)
      if (!r.ok || !r.text) { flash(r.error || '精排失败'); return }
      const result: PlanResult = parsePlan(r.text, docForPlan)
      planSourceRef.current = md
      setPlan(result.plan)
      setPlanRejected(result.rejected)
      if (!result.error) setWxMagazine(true)
      const cutoff = md.length > 9000 ? '；长文仅分析前 9000 字，后半篇请分段处理' : ''
      const cutNote = r.truncated ? '；输出达上限，方案可能不完整' : ''
      if (result.error) flash(`精排未产出指令：${result.error}${cutoff}${cutNote}`)
      else flash(`${result.rejected.length ? `✓ 已生成精排方案（${result.rejected.length} 条被拒）` : '✓ 已生成精排方案'}${cutoff}${cutNote}`)
      setWxOpen(true)
    } catch (err) {
      flash(`精排失败：${err instanceof Error ? err.message : String(err)}`)
    } finally { setPlanBusy(false) }
  }

  /* ============ 公众号（三档导出） ============ */

  const wxAnnotations = (on: boolean): AnnoKind[] | false => (on ? ['note', 'remark', 'ask', 'insight', 'summary', 'quotes', 'glossary', 'todo', 'ai'] : false)

  /** 正文改动后重新校验精排指令：引文/强调/划重点必须仍在原文里，找不到就丢弃并计数 */
  const validatePlan = (source: LayoutPlan | null, doc: ReturnType<typeof parseDoc>): { plan: LayoutPlan | null; stale: number } => {
    if (!source) return { plan: null, stale: 0 }
    if (planSourceRef.current === md) return { plan: source, stale: 0 }
    let stale = 0
    const keep = <T,>(arr: T[] | undefined, check: (v: T) => boolean): T[] | undefined => {
      if (!arr?.length) return undefined
      const kept = arr.filter(check)
      stale += arr.length - kept.length
      return kept.length ? kept : undefined
    }
    // 引文/强调：重新定位块下标（只在原文里找第一个命中），不能沿用旧下标——
    // 否则在锚点段之前增删段落后，指令会挂到「现在处于该下标的另一个块」上
    const relocate = <T extends { blockIndex: number }>(arr: T[] | undefined, anchor: (v: T) => string): T[] | undefined => {
      if (!arr?.length) return undefined
      const kept = arr.flatMap((v) => {
        const i = findAnchorBlock(doc, anchor(v))
        return i >= 0 ? [{ ...v, blockIndex: i }] : []
      })
      stale += arr.length - kept.length
      return kept.length ? kept : undefined
    }
    const pulls = relocate(source.pulls, (p) => p.text)
    const emph = relocate(source.emph, (e) => e.anchor)
    const takeaways = keep(source.takeaways, (t) => findAnchorBlock(doc, t) >= 0)
    // 章节/可视化没有逐字锚点：用生成时记录的块指纹复核。块只是被移动（在上方增删段落）时
    // 按指纹在全文中重新定位；内容本身变了才丢弃。
    const relocateFp = <T extends { blockIndex: number; fp?: string }>(arr: T[] | undefined): T[] | undefined => {
      if (!arr?.length) return undefined
      const kept = arr.flatMap((v) => {
        if (!v.fp) return sectionsAt(doc, v.blockIndex) ? [v] : []
        if (v.blockIndex >= 0 && v.blockIndex < doc.length && squash(blockText(doc[v.blockIndex])).includes(v.fp)) return [v]
        const ni = doc.findIndex((b) => b.k !== 'anno' && b.k !== 'plan' && squash(blockText(b)).includes(v.fp!))
        return ni >= 0 ? [{ ...v, blockIndex: ni }] : []
      })
      stale += arr.length - kept.length
      return kept.length ? kept : undefined
    }
    const sections = relocateFp(source.sections)
    const viz = relocateFp(source.viz)
    const plan2: LayoutPlan = { ...source, pulls, emph, takeaways, sections, viz }
    const empty = !plan2.kicker && !plan2.deck && !sections && !pulls && !emph && !viz && !takeaways && !plan2.editorNote
    return { plan: empty ? null : plan2, stale }
  }
  const sectionsAt = (doc: ReturnType<typeof parseDoc>, i: number): boolean => {
    const b = doc[i]
    return !!b && b.k !== 'anno' && b.k !== 'plan'
  }

  const buildWx = (): WxOutput => {
    const doc = parseDoc(md)
    const checked = validatePlan(plan, doc)
    const base = checked.plan
    // AI 指令里的可视化优先；其余位置用原文自动提取的组件补足（只取原文数字/要点/判断句）
    const used = new Set((base?.viz || []).map((v) => v.blockIndex))
    const auto = wxAutoViz ? autoViz(doc).filter((v) => !used.has(v.blockIndex)) : []
    const viz = [...(base?.viz || []), ...auto]
    const merged: LayoutPlan | null = base || viz.length ? { ...(base || {}), viz } : null
    const out = buildWechat(doc, {
      theme: wxAccentTheme(wxThemeId, wxAccent),
      title: title || undefined,
      magazine: wxMagazine,
      plan: merged,
      annotations: wxAnnotations(wxWithAnno),
      // 「带上批注与划线」关掉时，正文里的划线也一并去掉（此前只关了批注卡）
      marks: wxWithAnno,
      meta: { minutes: stats.min }
    })
    if (checked.stale) out.notes.unshift(`${checked.stale} 条精排指令因正文已修改而失效，已丢弃（建议重新精排）`)
    return out
  }

  const openWx = (): void => { setWxOut(buildWx()); setWxOpen(true) }

  /** 面板开着时实时构建（档位/主题/批注开关即时生效）；iframe 渲染的就是要复制的同一段 HTML */
  const wxLive = wxOpen ? buildWx() : null
  const wxPrevBg = (): string => (wxTheme(wxThemeId).mode === 'dark' ? 'oklch(0.16 0.005 90)' : fill(1))
  const wxPreviewDoc = (): string => {
    const bg = wxTheme(wxThemeId).mode === 'dark' ? '#151515' : '#ffffff'
    return `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:22px 20px;background:${bg};font-family:-apple-system,'PingFang SC','Microsoft YaHei UI','Microsoft YaHei',sans-serif}</style></head><body>${wxLive?.html || ''}</body></html>`
  }

  /** 一键复制：写 text/html + text/plain，再经主进程读回 text/plain 校验（渲染层读剪贴板
      需要 clipboard-read 权限、主进程没配权限处理器，所以读回必须走 island.clipReadText）。 */
  const copyWx = async (): Promise<void> => {
    ;(window as unknown as Record<string, unknown>).__wxCopyTried = Date.now()
    const out = wxLive || buildWx()
    const expect = out.plain.replace(/\s+/g, '')
    if (!expect) { flash('这篇没有可复制的内容（先写点正文）'); return }
    try {
      // 主进程写入：渲染层 clipboard.write 要求窗口有焦点（透明置顶窗失焦即被拒），主进程永远可用。
      // 并且要核对剪贴板真的带上了 text/html——只写进纯文本时公众号粘贴会丢排版。
      let wrote = false
      const viaMain = await island.clipWriteRich(out.html, out.plain).catch(() => null)
      wrote = !!viaMain?.ok
      if (!wrote) {
        try {
          await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([out.html], { type: 'text/html' }), 'text/plain': new Blob([out.plain], { type: 'text/plain' }) })])
          wrote = true
        } catch { wrote = false }
      }
      if (!wrote) { ;(window as unknown as Record<string, unknown>).__wxCopy = { viaMain, wrote, stage: 'write' }; flash('复制失败：剪贴板写入被系统拒绝，请重试一次'); return }
      const plain = (await island.clipReadText()).replace(/\s+/g, '')
      // 与将要复制的纯文本比对（短文档也不误报失败）：长度接近且首尾都有内容即视为写入成功
      const ok = plain.length > 0 && Math.abs(plain.length - expect.length) <= Math.max(4, expect.length * 0.02)
      ;(window as unknown as Record<string, unknown>).__wxCopy = { viaMain, wrote, stage: 'readback', plain: plain.length, expect: expect.length, ok }
      if (!ok) { flash('复制失败：剪贴板读回校验没有通过，请重试一次'); return }
      setWxOut(out)
      flash(out.lint.ok ? '✓ 已复制，去公众号后台 Ctrl+V 粘贴' : `⚠ 已复制，但自检发现 ${out.lint.errors.length} 个兼容性问题`)
    } catch (err) {
      flash(`复制失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // 完整 HTML（导出 PDF/HTML 用；样式按所选主题：简洁 / GitHub / 杂志）
  const fullHtml = (): string => {
    const safeTitle = escHtml(title)
    // 走文档模型投影：划线/批注/任务/公式/围栏不会以源码形式出现在 PDF/HTML 里
    const out = buildWechat(parseDoc(md), {
      theme: wxTheme('plain'),
      title: title || undefined,
      annotations: ['note', 'remark', 'ask', 'insight', 'summary', 'quotes', 'glossary', 'todo', 'ai'],
      marks: true,
      plan: plan && planSourceRef.current === md ? plan : null
    })
    return `<!doctype html><html><head><meta charset="utf-8"><title>${safeTitle}</title><style>${EXPORT_THEMES[exportTheme].css}</style></head><body>${out.html}</body></html>`
  }
  /** TXT 导出：按文档模型逐块取纯文本（不再用宽泛正则二次删改，避免破坏代码与表格） */
  const docText = (): string => parseDoc(md).map((b) => {
    if (b.k === 'h' || b.k === 'p') return inlineSrcText(b.text)
    if (b.k === 'list') return b.items.map((it) => `${it.task ? (it.done ? '[x]' : '[ ]') + ' ' : '• '}${inlineSrcText(it.text)}`).join('\n')
    if (b.k === 'quote') return b.lines.map((l) => inlineSrcText(l)).join('\n')
    if (b.k === 'code') return b.code
    if (b.k === 'table') return [b.head, ...b.rows].map((r) => r.map(inlineSrcText).join(' | ')).join('\n')
    if (b.k === 'img') return `[图片：${b.alt || '未命名'}]`
    if (b.k === 'math') return b.tex
    if (b.k === 'anno') return [b.anno.q, b.anno.t, b.anno.a, ...(b.anno.items || []), ...(b.anno.terms || []).map((x) => `${x.term}：${x.def}`)].filter(Boolean).join('\n')
    return ''
  }).filter((x) => x.trim()).join('\n\n')
  const exportAs = async (kind: 'pdf' | 'html' | 'txt' | 'md'): Promise<void> => {
    setExportMenu(false)
    const done = (r: { ok: boolean; error?: string }, okMsg: string): void => {
      flash(r.ok ? okMsg : (r.error ? `导出失败：${r.error}` : '已取消导出'))
    }
    try {
      if (kind === 'pdf') { const r = await island.exportPdf(fullHtml(), title || '文档'); done(r, '✓ 已导出 PDF') }
      else if (kind === 'html') { const r = await island.saveText(fullHtml(), title || '文档', 'html'); done(r, '✓ 已导出 HTML') }
      else if (kind === 'txt') { const r = await island.saveText(docText(), title || '文档', 'txt'); done(r, '✓ 已导出 TXT') }
      else { const r = await island.saveMdFile(md, title || '文档'); done(r, '✓ 已导出 MD') }
    } catch (err) {
      flash(`导出失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }
  // 图片粘贴/拖入 → 内嵌 dataURL
  const insertImage = (file: File): void => {
    // 4K 截图/手机照片不能原样塞 base64：压缩到长边约 1600 并转 JPEG（同时剥掉 EXIF/GPS）
    const version = docVersionRef.current
    const alt = file.name.replace(/[[\]]/g, '')
    void imageToCompactDataUrl(file, 1600).then((url) => {
      if (!url) { flash('图片处理失败（格式不支持或过大）'); return }
      // 压缩是异步的：期间用户继续输入/打开新文件时不能拿旧 md 覆盖
      if (docVersionRef.current !== version) { flash('图片处理期间正文已变化，未插入；请重新粘贴'); return }
      insertBlock(`![${alt}](${url})`)
    })
  }
  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>): void => {
    const img = Array.from(e.clipboardData.items).find((it) => it.type.startsWith('image/'))
    if (img) { const f = img.getAsFile(); if (f) { e.preventDefault(); insertImage(f) }; return }
    // 选中文字时粘贴纯网址 → 自动变成 [选中文字](url)
    const txt = e.clipboardData.getData('text').trim()
    if (/^https?:\/\/\S+$/.test(txt)) {
      const ta = e.currentTarget
      const s = ta.selectionStart, en = ta.selectionEnd
      if (en > s) {
        e.preventDefault()
        const sel = md.slice(s, en)
        change(md.slice(0, s) + `[${sel}](${txt})` + md.slice(en))
        requestAnimationFrame(() => ta.setSelectionRange(s, s + sel.length + txt.length + 4))
      }
    }
  }
  const onDrop = (e: React.DragEvent<HTMLTextAreaElement>): void => {
    const f = Array.from(e.dataTransfer.files).find((x) => x.type.startsWith('image/'))
    if (f) { e.preventDefault(); insertImage(f) }
  }
  // AI 自定义指令
  const runCustom = async (): Promise<void> => {
    const ins = customAi.trim(); if (!ins) return
    await runAI({ label: '自定义', icon: Wand2, mode: 'replace', sys: `你是 Markdown 写作助手。按用户指令处理下面的内容，只输出结果。指令：${ins}`, wrap: (t) => t })
    setCustomAi('')
  }
  // AI 生成 Mermaid 图
  const runMermaid = async (): Promise<void> => {
    if (!llmReady) { flash('请先配置模型'); return }
    setAiBusy('Mermaid'); setAiMenu(false)
    try {
      const version = docVersionRef.current
      const ta = taRef.current; const sel = ta && ta.selectionEnd > ta.selectionStart ? md.slice(ta.selectionStart, ta.selectionEnd) : md
      // 上限放宽到 6000 字：2000 字会把稍长的文档/章节切半，生成的图与内容对不上
      const r = await onAI('根据内容生成一段 Mermaid 图表代码（flowchart/sequence 等），只输出 mermaid 代码本身，不要 ``` 包裹。', sel.slice(0, 6000))
      if (docVersionRef.current !== version) { flash('正文在生成期间发生变化，Mermaid 未插入'); return }
      if (r.ok && r.text && r.truncated) { flash('Mermaid 输出达到模型上限，代码可能不完整，未插入；请缩小选区'); return }
      if (r.ok && r.text) { insertBlock('```mermaid\n' + r.text.trim().replace(/^```(mermaid)?\n?|```$/g, '').trim() + '\n```'); flash(sel.length > 6000 ? '✓ 已插入 Mermaid（仅依据前 6000 字）' : '✓ 已插入 Mermaid') } else flash(r.error || '生成失败')
    } catch (err) {
      flash(`生成失败：${err instanceof Error ? err.message : String(err)}`)
    } finally { setAiBusy(null) }
  }
  // AI 问文档
  const runAsk = async (): Promise<void> => {
    const q = askQ.trim(); if (!q) return
    if (!llmReady) { setAskA('请先在设置里配置问答模型'); return }
    setAskA('思考中…')
    try {
      // 8k 只能覆盖短文档；长文问答会看不到后半篇，按模型上下文放宽到 24k
      const r = await onAI('你是文档问答助手。只依据下面的文档内容回答用户的问题，简洁准确，用 Markdown。', `文档：\n${md.slice(0, 24000)}\n\n问题：${q}`)
      if (r.ok && r.text) {
        const longNote = md.length > 24000 ? '\n\n> 注：文档较长，以上回答仅依据前 24000 字。' : ''
        const cutNote = r.truncated ? '\n\n> 注：回答达到模型输出上限，可能不完整。' : ''
        setAskA(r.text.trim() + longNote + cutNote)
      } else setAskA(r.error || '回答失败')
    } catch (err) {
      setAskA(`回答失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const runMarkdownPower = (id: string): void => {
    const action = MARKDOWN_POWER_ACTIONS.find((x) => x.id === id)
    if (!action) return
    const ta = taRef.current
    const start = ta?.selectionStart ?? 0
    const end = ta?.selectionEnd ?? 0
    const hasSelection = end > start
    const target = hasSelection ? md.slice(start, end) : md
    const output = applyMarkdownPowerAction(id, target, title)
    if (action.mode === 'append') {
      change(md.trimEnd() + `\n\n${output}\n`)
    } else if (hasSelection) {
      change(md.slice(0, start) + output + md.slice(end))
      requestAnimationFrame(() => { ta?.focus(); ta?.setSelectionRange(start, start + output.length) })
    } else change(output)
    flash(`✓ ${action.label}`)
  }
  const jumpToc = (idx: number): void => {
    previewRef.current?.querySelector(`[data-mdh="${idx}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    // 编辑模式下没有预览节点：把光标移到标题行并滚动 textarea（此前点了完全没反应）
    if (mode !== 'read' && taRef.current) {
      const item = toc.find((t) => t.idx === idx)
      if (!item) return
      const ta = taRef.current
      const pos = md.split('\n').slice(0, item.line).reduce((sum, l) => sum + l.length + 1, 0)
      ta.focus(); ta.setSelectionRange(pos, pos)
      ta.scrollTop = Math.max(0, item.line * 22 - 66)
      if (gutRef.current) gutRef.current.scrollTop = ta.scrollTop
    }
  }
  const syncScroll = (): void => {
    const ta = taRef.current; if (!ta) return
    if (gutRef.current) gutRef.current.scrollTop = ta.scrollTop
    if (mode === 'split' && previewRef.current) {
      const p = previewRef.current
      const ratio = ta.scrollHeight - ta.clientHeight > 0 ? ta.scrollTop / (ta.scrollHeight - ta.clientHeight) : 0
      p.scrollTop = ratio * (p.scrollHeight - p.clientHeight)
    }
  }

  // 明暗主题作用于整个工作台（暗色走设计令牌，亮色保留编辑器专属配色）
  const ui = light
    ? { card: '#faf9f6', fg: '#1a1a1a', sub: 'rgba(0,0,0,.55)', bd: 'rgba(0,0,0,.1)', btn: 'rgba(0,0,0,.05)', btnA: 'rgba(0,0,0,.13)', prev: '#ffffff', panel: 'rgba(0,0,0,.03)' }
    : { card: 'oklch(var(--panel-l) calc(0.02 * var(--css, 1)) var(--ths) / var(--glass-a))', fg: ink(1), sub: ink(3), bd: hairline(0.07), btn: fill(2), btnA: semBg(accent(), 0.16), prev: fill(1), panel: fill(1) }
  /** 浮层表面：亮色编辑模式下必须换成不透明浅底（沿用深色玻璃会出现深底深字/浅底浅字） */
  const overlaySurface = (): React.CSSProperties => (light
    ? { background: '#ffffff', border: '0.5px solid rgba(0,0,0,.12)', borderRadius: R.overlay, boxShadow: '0 18px 44px rgba(0,0,0,.16), 0 2px 8px rgba(0,0,0,.08)' }
    : surface.overlay())
  // 工具栏图标按钮（lucide 图标，明暗自适应；填充制无描边，激活态 0.5px 语义描边）
  const tbtn = (Icon: LucideIcon, tip: string, on: () => void, active?: boolean): React.JSX.Element => (
    <button key={tip} type="button" className="hv" onClick={on} title={tip} style={{ width: 28, height: 28, padding: 0, borderRadius: R.sm, display: 'grid', placeItems: 'center', cursor: 'pointer', border: active ? `0.5px solid ${accent(0.7, 0.35)}` : 'none', background: active ? ui.btnA : ui.btn, color: active ? (light ? '#111' : accent()) : ui.fg, opacity: active ? 1 : 0.85, transition: transition('background, border-color, color'), fontFamily: 'inherit', flex: 'none' }}>
      <Icon size={13} strokeWidth={1.9} />
    </button>
  )
  // 工具栏弹层统一表面（fixed 浮层，允许 overlayPop 小位移弹出；圆角走 surface.overlay 的 R.overlay）
  const pop = (extra?: React.CSSProperties): React.CSSProperties => ({ position: 'absolute', top: 32, zIndex: 8, ...overlaySurface(), ...extra })
  /** 菜单定位：优先向下展开；下方空间不够就贴底向上展开；高度上限跟随可用空间（内部滚动），永不越界 */
  const menuPos = ((): { top?: number; bottom?: number; maxHeight: number } => {
    if (!ctxMenu) return { top: 8, maxHeight: 480 }
    const gap = 8
    const vh = window.innerHeight
    const spaceBelow = vh - ctxMenu.y - gap * 2
    const spaceAbove = ctxMenu.y - gap * 2
    // 240 是「菜单大概能不能放下」的经验阈值；放不下就选空间更大的一侧，并让高度不超过该侧空间
    if (spaceBelow >= 240 || spaceBelow >= spaceAbove) return { top: ctxMenu.y + gap, maxHeight: Math.max(180, spaceBelow) }
    return { bottom: vh - ctxMenu.y + gap, maxHeight: Math.max(180, spaceAbove) }
  })()

  const editor = (
    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: SP.sm, minHeight: 0 }}>
      {!zen && (
        <div style={{ display: 'flex', gap: 3, flexWrap: 'wrap', flex: 'none', position: 'relative' }}>
          {tbtn(Undo2, '撤销 (Ctrl+Z)', undo)}
          {tbtn(Redo2, '重做 (Ctrl+Y)', redo)}
          {TOOLBAR.map(([Icon, t, fn]) => tbtn(Icon, t, () => fn(wrapSel, insertBlock)))}
          {tbtn(Table, '表格生成器', () => setTableGrid((v) => !v), tableGrid)}
          {tbtn(Smile, 'Emoji', () => setEmojiPick((v) => !v), emojiPick)}
          {tbtn(Plus, '插入块', () => setBlockMenu((v) => !v), blockMenu)}
          {tbtn(Search, '查找替换 (Ctrl+F)', () => setFindOpen((v) => !v), findOpen)}
          {tbtn(AlignHorizontalSpaceAround, '表格美化（对齐所有 Markdown 表格列宽）', () => { change(formatTables(md)); flash('✓ 表格已对齐') })}
          {tbtn(Target, typewriter ? '打字机模式:开（光标行居中）' : '打字机模式:关', () => setTypewriter((v) => !v), typewriter)}
          {tbtn(Camera, '存版本快照（可回滚）', () => { takeSnap(); setSnapMenu(false) })}
          {snaps.current.length > 0 && (
            <button type="button" className="hv" onClick={() => setSnapMenu((v) => !v)} title="版本快照列表（点击回滚）" style={{ height: 28, padding: '0 9px', borderRadius: R.sm, display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer', border: snapMenu ? `0.5px solid ${accent(0.7, 0.35)}` : 'none', background: snapMenu ? ui.btnA : ui.btn, color: snapMenu ? (light ? '#111' : accent()) : ui.fg, fontFamily: 'inherit', flex: 'none' }}>
              <History size={13} strokeWidth={1.9} />
              <span style={{ fontSize: 10.5, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{snaps.current.length}</span>
            </button>
          )}
          {tbtn(Keyboard, '快捷键速查', () => setKeysOpen((v) => !v), keysOpen)}
          {tbtn(HelpCircle, 'Markdown 速查', () => setCheat((v) => !v), cheat)}
          <button type="button" className="hv" onClick={() => setPowerOpen((v) => !v)} title="高级文档工具" style={{ height: 28, padding: '0 9px', borderRadius: R.sm, display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer', border: powerOpen ? `0.5px solid ${accent(0.7, 0.35)}` : 'none', background: powerOpen ? ui.btnA : ui.btn, color: powerOpen ? (light ? '#111' : accent()) : ui.fg, fontFamily: 'inherit', flex: 'none' }}>
            <Wand2 size={13} strokeWidth={1.9} />
            <span style={{ fontSize: 10.5, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{MARKDOWN_POWER_ACTIONS.length}</span>
          </button>
          <button type="button" className="hv" onClick={() => setAiMenu((v) => !v)} title="AI 增强（对选区/全文）" style={{ height: 28, padding: '0 12px', borderRadius: R.sm, display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer', border: aiMenu ? `0.5px solid ${accent(0.7, 0.35)}` : 'none', background: aiMenu ? semBg(accent(), 0.32) : gradient.primary(), color: aiMenu ? accent(0.9) : gradient.onPrimary(), fontSize: FS.small, fontWeight: 700, boxShadow: aiMenu ? 'none' : `0 3px 10px -3px ${accent(0.7, 0.4)}, inset 0 1px 0 rgba(255,255,255,.25)`, fontFamily: 'inherit', flex: 'none' }}>
            <Sparkles size={12} strokeWidth={2} />{aiBusy ? `${aiBusy}…` : 'AI'}
          </button>
          {powerOpen && (
            <motion.div variants={overlayPop} initial="initial" animate="animate" className="ai-scroll" style={pop({ left: 0, width: 'min(430px, calc(100vw - 90px))', maxHeight: 410, overflowY: 'auto', padding: SP.md })}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginBottom: SP.sm }}>
                <Wand2 size={12} strokeWidth={2} style={{ color: accentText(), flex: 'none' }} />
                <span style={{ ...text.overline(), marginRight: 4 }}>文档工具</span>
                {(['结构', '整理', '审计', '块'] as MarkdownPowerGroup[]).map((group) => (
                  <Chip key={group} active={powerGroup === group} onClick={() => setPowerGroup(group)} style={{ padding: '2px 8px', fontSize: 10 }}>{group}</Chip>
                ))}
                <span style={{ flex: 1 }} />
                <span style={{ ...text.faint(), fontSize: 9 }}>{MARKDOWN_POWER_ACTIONS.length} 项</span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 5 }}>
                {MARKDOWN_POWER_ACTIONS.filter((x) => x.group === powerGroup).map((action) => (
                  <button key={action.id} type="button" className="hv" onClick={() => runMarkdownPower(action.id)} title={action.hint} style={{ height: 32, minWidth: 0, padding: '0 8px', borderRadius: R.sm, border: 'none', background: fill(2), color: ink(1), cursor: 'pointer', fontFamily: 'inherit', fontSize: 10.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{action.label}</button>
                ))}
              </div>
            </motion.div>
          )}
          {aiMenu && (
            <motion.div variants={overlayPop} initial="initial" animate="animate" className="ai-scroll" style={pop({ right: 0, zIndex: 6, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, width: 300, maxHeight: 380, overflowY: 'auto', padding: SP.md })}>
              <div style={{ gridColumn: '1 / -1', ...text.faint(), fontSize: 9.5, marginBottom: 2 }}>选中文字则处理选区，否则处理全文</div>
              {AI_ACTIONS.map((a) => (
                <div key={a.label} className="hv" onClick={() => void runAI(a)} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '7px 9px', borderRadius: R.sm, cursor: 'pointer', background: fill(2), border: 'none', color: ink(1), fontSize: 11, fontWeight: 600 }}>
                  <a.icon size={12} strokeWidth={1.9} style={{ color: accentText(0.85), flex: 'none' }} />{a.label}
                </div>
              ))}
              <div className="hv" onClick={() => void runMermaid()} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 8px', borderRadius: R.sm, cursor: 'pointer', background: fill(2), border: 'none', color: ink(1), fontSize: 10.5, fontWeight: 600 }}>
                <Workflow size={12} strokeWidth={1.9} style={{ color: accentText(0.85), flex: 'none' }} />生成图表
              </div>
              <div className="hv" onClick={() => { setAskOpen(true); setAiMenu(false) }} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 8px', borderRadius: R.sm, cursor: 'pointer', background: fill(2), border: 'none', color: ink(1), fontSize: 10.5, fontWeight: 600 }}>
                <MessageSquare size={12} strokeWidth={1.9} style={{ color: accentText(0.85), flex: 'none' }} />问文档
              </div>
              <div style={{ gridColumn: '1 / -1', display: 'flex', gap: 5, marginTop: 4 }}>
                <Input value={customAi} onChange={setCustomAi} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) void runCustom() }} placeholder="自定义指令，如：改成产品文案…" icon={Wand2} style={{ flex: 1 }} />
                <Button sm variant="primary" onClick={() => void runCustom()}>执行</Button>
              </div>
            </motion.div>
          )}
          {tableGrid && (
            <motion.div variants={overlayPop} initial="initial" animate="animate" style={pop({ left: 40, zIndex: 6, padding: SP.md })}>
              <div style={{ ...text.faint(), fontSize: 9.5, marginBottom: 6 }}>选择表格大小</div>
              {Array.from({ length: 5 }, (_, r) => (
                <div key={r} style={{ display: 'flex', gap: 3, marginBottom: 3 }}>
                  {Array.from({ length: 6 }, (_, c) => (
                    <div key={c} className="hv" onClick={() => { const cols = c + 1, rows = r + 1; const header = `| ${Array.from({ length: cols }, (_, i) => '列' + (i + 1)).join(' | ')} |`; const sep = `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`; const body = Array.from({ length: rows }, () => `| ${Array.from({ length: cols }, () => ' ').join(' | ')} |`).join('\n'); insertBlock(`${header}\n${sep}\n${body}`); setTableGrid(false) }} style={{ width: 15, height: 15, borderRadius: 4, background: semBg(accent(), 0.3), cursor: 'pointer', border: `0.5px solid ${accent(0.7, 0.3)}` }} />
                  ))}
                </div>
              ))}
            </motion.div>
          )}
          {emojiPick && (
            <motion.div variants={overlayPop} initial="initial" animate="animate" style={pop({ left: 70, zIndex: 6, width: 220, padding: SP.md, display: 'flex', flexWrap: 'wrap', gap: 3 })}>
              {'😀 😎 🤔 🚀 ✨ 🔥 💡 ✅ ⚠️ ❌ 📌 📎 🎯 📊 🧩 🛠️ 🐛 ⚡ 🌟 💪 👍 🎉 📝 🔑 🧠 ⏱️ 📅 🔗 💬 ⭐'.split(' ').map((em) => (
                <span key={em} className="hv" onClick={() => { wrapSel(em, '', ''); setEmojiPick(false) }} style={{ cursor: 'pointer', fontSize: 16, padding: 2 }}>{em}</span>
              ))}
            </motion.div>
          )}
          {blockMenu && (
            <motion.div variants={overlayPop} initial="initial" animate="animate" style={pop({ left: 0, zIndex: 5, display: 'flex', flexWrap: 'wrap', gap: 4, width: 220, padding: SP.sm + 1 })}>
              {BLOCKS.map(([Icon, t, ins]) => <div key={t} className="hv" onClick={() => insertBlock(ins)} title={t} style={{ width: 30, height: 28, borderRadius: R.sm, display: 'grid', placeItems: 'center', cursor: 'pointer', background: fill(2), border: 'none', color: ink(1) }}><Icon size={13} strokeWidth={1.9} /></div>)}
            </motion.div>
          )}
          {cheat && (
            <motion.div variants={overlayPop} initial="initial" animate="animate" style={pop({ left: 0, zIndex: 5, width: 260, padding: `${SP.sm}px ${SP.md}px`, display: 'flex', flexDirection: 'column' })}>
              {CHEATS.map(([syn, desc], i) => <div key={desc} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 10.5, padding: '5px 2px', borderTop: i > 0 ? `0.5px solid ${hairline(0.07)}` : 'none' }}><code style={{ ...text.mono(10.5), color: accentText(0.85) }}>{syn}</code><span style={{ color: ink(3) }}>{desc}</span></div>)}
            </motion.div>
          )}
          {keysOpen && (
            <motion.div variants={overlayPop} initial="initial" animate="animate" style={pop({ left: 60, zIndex: 5, width: 280, padding: `${SP.sm}px ${SP.md}px`, display: 'flex', flexDirection: 'column' })}>
              <div style={{ ...text.overline(), display: 'flex', alignItems: 'center', gap: 5, marginBottom: 2, padding: '2px 2px 5px' }}><Keyboard size={11} strokeWidth={2} style={{ color: accentText() }} />快捷键</div>
              {KEYS.map(([k, desc]) => <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 10.5, padding: '5px 2px', borderTop: `0.5px solid ${hairline(0.07)}` }}><code style={{ ...text.mono(10.5), color: accentText(0.85) }}>{k}</code><span style={{ color: ink(3) }}>{desc}</span></div>)}
            </motion.div>
          )}
          {snapMenu && snaps.current.length > 0 && (
            <motion.div variants={overlayPop} initial="initial" animate="animate" style={pop({ left: 120, zIndex: 6, width: 250, padding: `${SP.sm}px ${SP.sm + 1}px`, display: 'flex', flexDirection: 'column' })}>
              <div style={{ ...text.overline(), display: 'flex', alignItems: 'center', gap: 5, marginBottom: 2, padding: '2px 2px 5px' }}><History size={11} strokeWidth={2} style={{ color: accentText() }} />版本快照（点击回滚，本次会话内有效）</div>
              {snaps.current.map((sn) => (
                <div key={sn.t} className="hv" onClick={() => restoreSnap(sn)} style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '5.5px 8px', borderRadius: R.sm, cursor: 'pointer', borderTop: `0.5px solid ${hairline(0.07)}` }}>
                  <span style={{ ...text.mono(10), color: ink(1), fontWeight: 700 }}>{new Date(sn.t).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}</span>
                  <span style={{ flex: 1, color: ink(2), fontSize: 10, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sn.title}</span>
                  <span style={{ color: ink(4), fontSize: 10 }}>{sn.md.length} 字</span>
                </div>
              ))}
            </motion.div>
          )}
        </div>
      )}
      {findOpen && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flex: 'none' }}>
          <Input value={findText} onChange={setFindText} placeholder="查找" icon={Search} autoFocus style={{ flex: 1 }} />
          <Input value={replaceText} onChange={setReplaceText} placeholder="替换为" style={{ flex: 1 }} />
          <Chip active={useRegex} onClick={() => setUseRegex((v) => !v)} title="正则表达式模式" style={{ flex: 'none', fontFamily: 'ui-monospace,monospace' }}>.*</Chip>
          <span style={{ color: findCount === -1 ? sem.danger : ink(3), fontSize: FS.tiny, flex: 'none', fontVariantNumeric: 'tabular-nums' }}>{findCount === -1 ? '正则无效' : `${findCount} 处`}</span>
          <Button sm variant="primary" onClick={replaceAll} style={{ flex: 'none' }}>全部替换</Button>
          <button type="button" className="hv" onClick={() => setFindOpen(false)} style={{ flex: 'none', width: 22, height: 22, padding: 0, border: 'none', background: 'transparent', display: 'grid', placeItems: 'center', cursor: 'pointer', color: ink(3) }}><X size={13} strokeWidth={2} /></button>
        </div>
      )}
      <div style={{ flex: 1, minHeight: 0, display: 'flex', background: light ? 'rgba(250,250,248,.96)' : 'rgba(0,0,0,.24)', border: `0.5px solid ${light ? 'rgba(0,0,0,.08)' : hairline(0.07)}`, borderRadius: R.md, overflow: 'hidden', boxShadow: light ? 'none' : 'inset 0 1px 3px rgba(0,0,0,.25)' }}>
        <div ref={gutRef} style={{ flex: 'none', width: 38, overflow: 'hidden', padding: '13px 0', textAlign: 'right', color: light ? 'rgba(0,0,0,.28)' : ink(4), fontSize: 12, lineHeight: '22px', fontFamily: 'ui-monospace,monospace', userSelect: 'none', borderRight: `0.5px solid ${light ? 'rgba(0,0,0,.06)' : hairline(0.05)}` }}>
          {Array.from({ length: stats.lines }, (_, i) => <div key={i} style={{ padding: '0 7px' }}>{i + 1}</div>)}
        </div>
        <textarea
          ref={taRef}
          value={md}
          onChange={(e) => change(e.target.value)}
          readOnly={!!aiBusy}
          onKeyDown={onKeyDown}
          onKeyUp={trackCursor}
          onClick={trackCursor}
          onScroll={syncScroll}
          onPaste={onPaste}
          onDrop={onDrop}
          placeholder="在此撰写 Markdown…（Ctrl+S 保存 · Ctrl+Z/Y 撤销重做 · Ctrl+F 查找 · 可粘贴/拖入图片）"
          className="ai-scroll"
          spellCheck={false}
          style={{ flex: 1, minHeight: 0, resize: 'none', background: 'transparent', border: 'none', outline: 'none', color: light ? '#222' : ink(1), fontSize: 13.5, lineHeight: '22px', fontFamily: "ui-monospace,'Cascadia Code',Consolas,monospace", padding: '13px 15px 13px 10px' }}
        />
      </div>
    </div>
  )

  const preview = (
    <div ref={previewRef} className="ai-scroll" onMouseDown={() => setCtxMenu(null)} onContextMenu={(e) => {
                      e.preventDefault()
                      const selection = window.getSelection()
                      const sel = (selection?.toString() || '').trim()
                      const anchor = selection?.anchorNode
                      const el = (anchor && anchor.nodeType === 3 ? anchor.parentElement : anchor as HTMLElement | null)
                      const blockEl = el?.closest?.('p,h1,h2,h3,h4,h5,h6,li,blockquote,td,pre') || null
                      selHintRef.current = blockEl?.textContent?.slice(0, 120) || ''
                      setCtxMenu({ x: e.clientX, y: e.clientY, sel, off: previewOffset() })
                    }} style={{ flex: 1, minWidth: 0, minHeight: 0, overflowY: 'auto', background: mode === 'read' ? (readBg || 'transparent') : ui.prev, color: mode === 'read' ? readInk : undefined, borderRadius: R.md, border: mode === 'read' ? 'none' : `0.5px solid ${ui.bd}`, ...readPaperVars }}>
      <div style={{ maxWidth: mode === 'read' ? rWidth : '100%', margin: '0 auto', padding: mode === 'read' ? '8px 34px 70px' : '16px 20px', fontSize: mode === 'read' ? rFont : undefined }}>
        {mode === 'read' && <div style={{ fontSize: rFont * 2, fontWeight: 900, color: readInk, margin: '10px 0 22px', lineHeight: 1.25 }}>{title}</div>}
        <AnnoCtx.Provider value={renderAnnoCard}>
          <Markdown text={md} reader light={readLight} sizeBase={mode === 'read' ? rFont : undefined} />
        </AnnoCtx.Provider>
      </div>
    </div>
  )

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 220, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: zen ? 0 : '3vh 3vw', background: 'oklch(var(--overlay-mask-l) 0.02 var(--ths) / .6)', backdropFilter: 'blur(6px)', animation: 'ai-fadein .15s ease' }}>
      <motion.div variants={fadeScaleIn} initial="initial" animate="animate" style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', borderRadius: zen ? 0 : R.xl, overflow: 'hidden', ...(light ? { background: ui.card, '--ink-l': '0.18', '--ink-2-a': '0.78', '--ink-3-a': '0.66', '--ink-4-a': '0.52', '--fill-l': '0.16', '--line-l': '0.16', '--inset-l': '0.88', '--accent-text-max-l': '0.52', '--sem-text-max-l': '0.4', '--panel-low-l': '0.94' } as React.CSSProperties : surface.panel()), border: zen ? 'none' : `0.5px solid ${ui.bd}`, boxShadow: zen ? 'none' : '0 30px 60px -20px rgba(0,0,0,.5)' }}>
        {/* 顶栏 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '10px 14px', borderBottom: `0.5px solid ${ui.bd}`, flex: 'none', flexWrap: 'wrap' }}>
          <div style={{ width: 26, height: 26, borderRadius: R.sm, background: gradient.brand(), color: gradient.onPrimary(), display: 'grid', placeItems: 'center', flex: 'none', boxShadow: `0 2px 8px ${accent(0.7, 0.35)}, inset 0 1px 0 rgba(255,255,255,.3)` }}>
            <PenLine size={13} strokeWidth={2} />
          </div>
          <input value={title} onChange={(e) => { docVersionRef.current++; setTitle(e.target.value); setDirty(true) }} readOnly={!!aiBusy} placeholder="文档标题" style={{ flex: 1, minWidth: 120, background: 'transparent', border: 'none', outline: 'none', color: ui.fg, fontSize: FS.subtitle, fontWeight: 700, fontFamily: 'inherit' }} />
          {dirty && <span title="未保存" style={{ width: 7, height: 7, borderRadius: 999, background: sem.warn, boxShadow: `0 0 7px ${sem.warn}`, flex: 'none' }} />}
          {filePath && <span title={filePath} style={{ color: ui.sub, fontSize: 10, flex: 'none', maxWidth: 130, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}><FileText size={11} strokeWidth={1.9} />{filePath.split(/[\\/]/).pop()}</span>}
          <Segmented<Mode>
            value={mode}
            onChange={setMode}
            options={[
              { key: 'edit', label: '编辑', icon: PenLine },
              { key: 'split', label: '分屏', icon: AlignHorizontalSpaceAround },
              { key: 'read', label: '阅读', icon: BookOpen },
            ]}
            style={{ flex: 'none' }}
          />
          {tbtn(List, '大纲', () => setTocOpen((v) => !v), tocOpen)}
          {tbtn(light ? Moon : Sun, light ? '暗色编辑' : '亮色编辑', () => setLight((v) => !v))}
          {tbtn(Save, autoSave ? '自动保存:开' : '自动保存:关', () => setAutoSave((v) => !v), autoSave)}
          {tbtn(zen ? Minimize : Maximize, zen ? '退出专注' : '专注写作', () => setZen((v) => !v), zen)}
          {msg && <span style={{ color: accentText(0.85), fontSize: FS.tiny, fontWeight: 600, flex: 'none' }}>{msg}</span>}
          {tbtn(Layers, planBusy ? '精排中…' : plan ? '重新精排（AI 杂志级排版指令）' : 'AI 精排（杂志级排版指令）', () => void runPlan(), planBusy)}
          {tbtn(BookMarked, `精读笔记（${readMarks.length} 划线 · ${readAnnos.length} 批注）`, () => setNotesOpen(true))}
          {tbtn(Newspaper, '复制到微信公众号', () => openWx())}
          {tbtn(Images, '生成知识卡片（小红书竖版）', () => setCardOpen(true))}
          {tbtn(FolderOpen, '打开本地 .md', () => void openFile())}
          {tbtn(Copy, '复制富文本（含批注与划线）', () => void copyRich())}
          <div style={{ position: 'relative', flex: 'none' }}>
            {tbtn(FileDown, '导出 PDF/HTML/TXT/MD', () => setExportMenu((v) => !v), exportMenu)}
            {exportMenu && (
              <motion.div variants={overlayPop} initial="initial" animate="animate" style={pop({ right: 0, zIndex: 7, width: 176, padding: SP.sm + 1, display: 'flex', flexDirection: 'column', gap: 2 })}>
                <div style={{ ...text.overline(), fontSize: 9.5, padding: '2px 5px' }}>样式主题（PDF/HTML）</div>
                <div style={{ display: 'flex', gap: 3, padding: '0 3px 4px' }}>
                  {(Object.entries(EXPORT_THEMES) as [typeof exportTheme, { label: string }][]).map(([k, t]) => (
                    <div key={k} className="hv" onClick={() => setExportTheme(k)} style={{ flex: 1, textAlign: 'center', padding: '4px 0', borderRadius: R.sm, cursor: 'pointer', background: exportTheme === k ? semBg(accent(), 0.22) : fill(2), border: `0.5px solid ${exportTheme === k ? accent(0.7, 0.3) : 'transparent'}`, color: exportTheme === k ? accent(0.88) : ink(2), fontSize: 10, fontWeight: 600 }}>{t.label}</div>
                  ))}
                </div>
                {([['pdf', 'PDF', FileText], ['html', 'HTML', Globe], ['txt', 'TXT', FileText], ['md', 'Markdown', FileDown]] as const).map(([k, l, Icon], i) => (
                  <div key={k} className="hv" onClick={() => void exportAs(k)} style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '5px 9px', borderRadius: R.sm, cursor: 'pointer', borderTop: i > 0 ? `0.5px solid ${hairline(0.07)}` : 'none', color: ink(1), fontSize: 11 }}><Icon size={12} strokeWidth={1.9} style={{ color: accentText(0.85) }} />{l}</div>
                ))}
              </motion.div>
            )}
          </div>
          <Button sm variant="primary" icon={Save} onClick={() => void save()} title="保存（Ctrl+S）" style={{ flex: 'none' }}>保存</Button>
          <IconButton icon={X} onClick={() => { void persist().then((ok) => { if (ok) onClose() }) }} title="关闭（自动保存到便签）" size={27} style={{ flex: 'none' }} />
        </div>
        {/* 阅读排版调节条：字号 / 页宽 / 纸张（纸张是本次新增的阅读色自由度） */}
        {mode === 'read' && !zen && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '7px 16px', borderBottom: `0.5px solid ${ui.bd}`, flex: 'none', flexWrap: 'wrap' }}>
            <span style={{ color: ui.sub, fontSize: FS.tiny }}>字号</span>
            <Slider min={13} max={22} value={rFont} onChange={setRFont} style={{ width: 90 }} />
            <span style={{ color: ui.sub, fontSize: FS.tiny }}>页宽</span>
            <Slider min={560} max={1000} step={20} value={rWidth} onChange={setRWidth} style={{ width: 110 }} />
            <span style={{ color: ui.sub, fontSize: FS.tiny, marginLeft: 2 }}>纸张</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {READ_PAPERS.map((pp) => {
                const active = rPaper === pp.id
                return (
                  <button key={pp.id} type="button" title={pp.label} aria-label={`阅读纸张 ${pp.label}`} onClick={() => setRPaper(pp.id)}
                    style={{
                      width: 17, height: 17, padding: 0, borderRadius: 999, cursor: 'pointer',
                      border: active ? `2px solid ${accentText(0.9)}` : `1px solid ${hairline(0.25)}`,
                      background: pp.bg || `linear-gradient(135deg, #fff 50%, #22262b 50%)`,
                      display: 'grid', placeItems: 'center'
                    }} />
                )
              })}
            </div>
            <span style={{ color: ui.sub, fontSize: 9.5 }}>{readPaper.label}</span>
          </div>
        )}
        {/* 主体 */}
        <div style={{ flex: 1, minHeight: 0, display: 'flex', gap: 12, padding: zen ? '14px 8vw' : 14 }}>
          {tocOpen && !zen && (
            <div className="ai-scroll" style={{ width: 190, flex: 'none', overflowY: 'auto', borderRight: `0.5px solid ${ui.bd}`, paddingRight: 10, display: 'flex', flexDirection: 'column', gap: 2 }}>
              <div style={{ ...text.overline(), display: 'flex', alignItems: 'center', gap: 5, marginBottom: 4 }}><List size={11} strokeWidth={2} style={{ color: accentText() }} />大纲</div>
              {toc.length ? toc.map((t) => <div key={t.idx} className="hv" onClick={() => jumpToc(t.idx)} style={{ cursor: 'pointer', fontSize: 11, padding: '3px 6px', borderRadius: R.sm, color: ui.fg, opacity: t.level <= 2 ? 0.9 : 0.7, paddingLeft: 6 + (t.level - 1) * 11, fontWeight: t.level <= 2 ? 600 : 400 }}>{t.text.slice(0, 22)}</div>) : <div style={{ color: ui.sub, fontSize: 10 }}>用 # 写标题生成大纲</div>}
            </div>
          )}
          {mode === 'edit' && editor}
          {mode === 'split' && <>{editor}{preview}</>}
          {mode === 'read' && preview}
          {/* 问文档面板 */}
          {askOpen && !zen && (
            <div style={{ width: 260, flex: 'none', display: 'flex', flexDirection: 'column', gap: 8, borderLeft: `0.5px solid ${ui.bd}`, paddingLeft: 12, minHeight: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <MessageSquare size={13} strokeWidth={2} style={{ color: accentText(), flex: 'none' }} />
                <span style={{ ...text.subtitle(), fontSize: FS.small, fontWeight: 800 }}>问文档</span>
                <span style={{ flex: 1 }} />
                <button type="button" className="hv" onClick={() => setAskOpen(false)} style={{ width: 20, height: 20, padding: 0, border: 'none', background: 'transparent', display: 'grid', placeItems: 'center', cursor: 'pointer', color: ink(3) }}><X size={12} strokeWidth={2} /></button>
              </div>
              <div style={{ display: 'flex', gap: 5 }}>
                <Input value={askQ} onChange={setAskQ} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) void runAsk() }} placeholder="就本文提问…" style={{ flex: 1 }} />
                <Button sm variant="primary" onClick={() => void runAsk()}>问</Button>
              </div>
              <div className="ai-scroll" style={{ flex: 1, minHeight: 0, overflowY: 'auto', ...(askA ? { ...surface.inset(), padding: 10 } : { padding: 0 }), fontSize: FS.small, lineHeight: 1.6 }}>
                {askA ? <Markdown text={askA} light={light} noRemoteImages /> : <div style={{ color: ui.sub, fontSize: FS.tiny, lineHeight: 1.7 }}>只依据当前文档内容回答，不改动正文。适合快速回顾、答疑。</div>}
              </div>
            </div>
          )}
        </div>
        {/* 底栏 */}
        {!zen && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '7px 16px', borderTop: `0.5px solid ${ui.bd}`, color: ui.sub, fontSize: FS.tiny, flex: 'none', fontVariantNumeric: 'tabular-nums' }}>
            <span>{stats.words} 词</span><span>{stats.chars} 字符</span><span>{stats.lines} 行</span><span>约 {stats.min} 分钟读完</span><span>{toc.length} 个标题</span>
            <span>行 {curPos.ln} : 列 {curPos.col}</span>
            {stats.taskTotal > 0 && (
              <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <CheckSquare size={11} strokeWidth={2} style={{ color: sem.calm }} />
                {stats.taskDone}/{stats.taskTotal}
                <span style={{ width: 52, height: 4, borderRadius: 999, background: fill(3), overflow: 'hidden', display: 'inline-block' }}>
                  <span style={{ display: 'block', width: `${Math.round((stats.taskDone / stats.taskTotal) * 100)}%`, height: '100%', background: sem.calm, borderRadius: 999 }} />
                </span>
              </span>
            )}
            {typewriter && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: sem.focus, fontWeight: 600 }}><Target size={11} strokeWidth={2} />打字机</span>}
          </div>
        )}
      {/* 精读右键菜单：选中→段落级动作；未选中→整篇动作 */}
      {ctxMenu && createPortal((
        <div data-solid style={{ position: 'fixed', zIndex: 260, left: Math.max(8, Math.min(ctxMenu.x, window.innerWidth - 304)), top: menuPos.top, bottom: menuPos.bottom, width: 288, maxHeight: menuPos.maxHeight, overflowY: 'auto', overscrollBehavior: 'contain', ...overlaySurface(), padding: 8 }} className="ai-scroll" onMouseDown={(e) => e.stopPropagation()}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '2px 6px 7px', borderBottom: `0.5px solid ${hairline(0.08)}` }}>
            <span style={{ ...text.overline(), flex: 1 }}>{ctxMenu.sel ? `选区 · ${ctxMenu.sel.length} 字` : '整篇精读'}</span>
            <button type="button" className="hv" onClick={() => setCtxMenu(null)} style={{ width: 20, height: 20, padding: 0, border: 'none', background: 'transparent', color: ink(3), cursor: 'pointer', display: 'grid', placeItems: 'center' }}><X size={12} strokeWidth={2} /></button>
          </div>
          {ctxMenu.sel && (
            <>
              <div style={{ display: 'flex', gap: 6, padding: '8px 6px 6px', alignItems: 'center' }}>
                <Highlighter size={12} strokeWidth={2} style={{ color: accentText(), flex: 'none' }} />
                <span style={{ ...text.faint(), fontSize: 9.5, flex: 1 }}>划线</span>
                {(['y', 'g', 'b', 'r', 'p'] as MarkColor[]).map((c) => (
                  <button key={c} type="button" title={MARK_LABEL[c]} onClick={() => applyMark(ctxMenu.sel, c, ctxMenu.off)} style={{ width: 17, height: 17, borderRadius: 999, border: 'none', cursor: 'pointer', background: WX_MARK_BG[c], boxShadow: `inset 0 0 0 0.5px ${hairline(0.2)}` }} />
                ))}
                {selMarked(ctxMenu.sel) && (
                  <button type="button" title="取消这条划线" onClick={() => clearMark(ctxMenu.sel, ctxMenu.off)} style={{ height: 20, padding: '0 7px', marginLeft: 2, borderRadius: R.sm, border: `0.5px solid ${hairline(0.16)}`, background: 'transparent', color: ink(2), fontSize: 9.5, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>取消</button>
                )}
              </div>
              {([['note', NotebookPen, '写笔记'], ['remark', StickyNote, '备注']] as const).map(([k, Icon, label]) => (
                <div key={k} className="hv" onClick={() => openAnnoDraft(ctxMenu.sel, k, ctxMenu.off)} style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '6.5px 8px', borderRadius: R.sm, cursor: 'pointer', background: fill(2), color: ink(1), fontSize: 11.5, fontWeight: 600, margin: '2px 0' }}>
                  <Icon size={12} strokeWidth={1.9} style={{ color: accentText(0.85), flex: 'none' }} />{label}
                </div>
              ))}
              {([['ask', MessageCircleQuestion, '就这段提问'], ['ai', Sparkles, 'AI 批注这段'], ['quotes', Quote, '金句']] as const).map(([k, Icon, label]) => (
                <div key={k} className="hv" onClick={() => void runReadAI(k, ctxMenu.sel, ctxMenu.off)} style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '6.5px 8px', borderRadius: R.sm, cursor: 'pointer', background: fill(2), color: ink(1), fontSize: 11.5, fontWeight: 600, margin: '2px 0' }}>
                  <Icon size={12} strokeWidth={1.9} style={{ color: accentText(0.85), flex: 'none' }} />{label}
                </div>
              ))}
              <div className="hv" onClick={() => { island.clipWriteText(ctxMenu.sel); flash('✓ 已复制'); setCtxMenu(null) }} style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '6.5px 8px', borderRadius: R.sm, cursor: 'pointer', background: fill(2), color: ink(1), fontSize: 11.5, fontWeight: 600, margin: '2px 0' }}>
                <Copy size={12} strokeWidth={1.9} style={{ color: accentText(0.85), flex: 'none' }} />复制选区
              </div>
            </>
          )}
          <div style={{ ...text.overline(), fontSize: 9, padding: '7px 6px 3px', color: ink(3) }}>整篇</div>
          {([['summary', ListChecks, '总结要点'], ['quotes', Quote, '提炼金句'], ['glossary', BookMarked, '术语表'], ['todo', ListTodo, '行动清单'], ['insight', PenLine, '起草读后感'], ['ai', Sparkles, 'AI 精读批注']] as const).map(([k, Icon, label]) => (
            <div key={k} className="hv" onClick={() => void runReadAI(k, '')} style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '6.5px 8px', borderRadius: R.sm, cursor: 'pointer', background: fill(2), color: ink(1), fontSize: 11.5, fontWeight: 600, margin: '2px 0' }}>
              <Icon size={12} strokeWidth={1.9} style={{ color: accentText(0.85), flex: 'none' }} />{label}
            </div>
          ))}
        </div>
      ), document.body)}

      {/* 手写批注编辑器 */}
      {annoDraft && (
        <div data-solid style={{ position: 'fixed', zIndex: 262, left: '50%', top: '18%', transform: 'translateX(-50%)', width: 420, ...overlaySurface(), padding: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 7 }}>
            {annoDraft.k === 'note' ? <NotebookPen size={13} strokeWidth={2} style={{ color: accentText() }} /> : <StickyNote size={13} strokeWidth={2} style={{ color: accentText() }} />}
            <span style={{ ...text.subtitle(), fontSize: 12.5, flex: 1 }}>{annoDraft.editId ? `编辑 · ${ANNO_KIND_LABEL[annoDraft.k]}` : annoDraft.k === 'note' ? '写笔记' : '添加备注'}</span>
            <button type="button" className="hv" onClick={() => setAnnoDraft(null)} style={{ width: 20, height: 20, padding: 0, border: 'none', background: 'transparent', color: ink(3), cursor: 'pointer', display: 'grid', placeItems: 'center' }}><X size={12} strokeWidth={2} /></button>
          </div>
          {annoDraft.q && <div style={{ fontSize: 10.5, color: ink(3), lineHeight: 1.5, margin: '0 0 7px', ...surface.inset(), padding: '6px 9px' }}>「{annoDraft.q.slice(0, 80)}{annoDraft.q.length > 80 ? '…' : ''}」</div>}
          <textarea value={annoDraft.text} onChange={(e) => setAnnoDraft({ ...annoDraft, text: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveAnnoDraft() } }} autoFocus placeholder={annoDraft.k === 'note' ? '你的笔记…（Ctrl+Enter 保存）' : '备注内容…（Ctrl+Enter 保存）'} className="ai-scroll" style={{ width: '100%', minHeight: 84, resize: 'vertical', ...surface.inset(), border: 'none', outline: 'none', color: ink(1), fontSize: 12.5, lineHeight: 1.6, padding: '8px 10px', fontFamily: 'inherit' }} />
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 8 }}>
            <Button sm onClick={() => setAnnoDraft(null)}>取消</Button>
            <Button sm variant="primary" onClick={saveAnnoDraft}>{annoDraft.editId ? '保存修改' : '插入批注'}</Button>
          </div>
        </div>
      )}

      {/* AI 精读结果：插回锚点后 / 文末 / 复制 */}
      {readOut && (
        <div data-solid style={{ position: 'fixed', zIndex: 261, right: 18, bottom: 52, width: 400, maxHeight: '56vh', display: 'flex', flexDirection: 'column', ...overlaySurface(), padding: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
            <Sparkles size={13} strokeWidth={2} style={{ color: accentText() }} />
            <span style={{ ...text.subtitle(), fontSize: 12.5, flex: 1 }}>{readOut.title}</span>
            <button type="button" className="hv" onClick={() => setReadOut(null)} style={{ width: 20, height: 20, padding: 0, border: 'none', background: 'transparent', color: ink(3), cursor: 'pointer', display: 'grid', placeItems: 'center' }}><X size={12} strokeWidth={2} /></button>
          </div>
          <div className="ai-scroll" data-readout style={{ flex: 1, minHeight: 0, overflowY: 'auto', background: 'oklch(var(--panel-low-l, 0.1) calc(0.008 * var(--css, 1)) var(--ths) / 0.96)', border: `0.5px solid ${hairline(0.14)}`, borderRadius: R.md, padding: '10px 12px', marginBottom: 9, color: ink(1), fontSize: 13.5, lineHeight: 1.78 }}>
            <Markdown text={readOut.md} light={false} noRemoteImages />
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {readOut.anchor && <Button sm variant="primary" icon={CornerDownRight} onClick={() => insertReadOut(false)}>插入到该段后</Button>}
            <Button sm onClick={() => insertReadOut(true)}>插入文末</Button>
            <Button sm icon={Copy} onClick={() => { island.clipWriteText(readOut.md); flash('✓ 已复制') }}>复制</Button>
          </div>
        </div>
      )}

      {cardOpen && <CardStudio open title={title} md={md} onAI={onAI} llmReady={llmReady} onBlockingChange={(b) => { cardBlockingRef.current = b }} onClose={() => setCardOpen(false)} />}
      {/* 公众号面板：三档（素排 / 美化 / 精排）+ 主题 + 预览 + 复制 */}
      {wxOpen && (
        <div data-solid style={{ position: 'fixed', inset: 0, zIndex: 265, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'oklch(var(--overlay-mask-l) 0.02 var(--ths) / .6)', backdropFilter: 'blur(6px)' }}>
          <motion.div variants={overlayPop} initial="initial" animate="animate" style={{ position: 'relative', width: 'min(980px, 94vw)', height: 'min(760px, 90vh)', display: 'flex', flexDirection: 'column', ...overlaySurface(), overflow: 'hidden' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '11px 14px', borderBottom: `0.5px solid ${hairline(0.1)}`, flex: 'none' }}>
              <Newspaper size={14} strokeWidth={2} style={{ color: accentText() }} />
              <span style={{ ...text.subtitle(), fontSize: 13 }}>复制到微信公众号</span>
              <span style={{ flex: 1 }} />
              <button type="button" className="hv" onClick={() => setWxOpen(false)} style={{ width: 24, height: 24, padding: 0, border: 'none', background: 'transparent', color: ink(3), cursor: 'pointer', display: 'grid', placeItems: 'center' }}><X size={13} strokeWidth={2} /></button>
            </div>
            {msg && <div style={{ position: 'absolute', left: '50%', bottom: 14, transform: 'translateX(-50%)', zIndex: 3, padding: '7px 12px', borderRadius: R.md, background: fill(3), color: ink(1), fontSize: 11.5, boxShadow: '0 8px 24px rgba(0,0,0,.35)', pointerEvents: 'none', maxWidth: '82%', textAlign: 'center' }}>{msg}</div>}
            <div className="wx-body" style={{ flex: 1, minHeight: 0, display: 'flex' }}>
              {/* 预览：渲染的就是要复制的同一段 HTML */}
              <div style={{ flex: 1, minWidth: 0, background: wxPrevBg(), display: 'flex', justifyContent: 'center' }}>
                <div style={{ position: 'relative', width: 420, height: '100%' }}>
                  {/* iframe 首帧未绘制时露出占位文案，避免打开面板看到一片空白 */}
                  <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', color: ink(3), fontSize: 11, letterSpacing: 1 }}>正在生成公众号预览…</div>
                  <iframe title="公众号预览" srcDoc={wxPreviewDoc()} sandbox="" style={{ position: 'relative', width: 420, height: '100%', border: 'none', background: 'transparent' }} />
                </div>
              </div>
              <div className="ai-scroll wx-side" style={{ width: 264, flex: 'none', overflowY: 'auto', borderLeft: `0.5px solid ${hairline(0.1)}`, padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div>
                  <div style={{ ...text.overline(), fontSize: 9, marginBottom: 5 }}>排版档位</div>
                  <Segmented value={wxMagazine ? 'mag' : 'plain'} onChange={(v) => setWxMagazine(v === 'mag')} options={[{ key: 'plain', label: '美化' }, { key: 'mag', label: '精排' }]} style={{ width: '100%' }} />
                  <div style={{ ...text.faint(), fontSize: 9, lineHeight: 1.5, marginTop: 4 }}>
                    {wxMagazine ? '杂志结构：刊头 / 章节编号 / 引文 / 划重点（需要右侧的精排方案）' : '保留原文结构，套用主题样式的美化排版'}
                  </div>
                </div>
                <div>
                  <div style={{ ...text.overline(), fontSize: 9, marginBottom: 5 }}>主题</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {WX_THEMES.map((t) => (
                      <Chip key={t.id} active={wxThemeId === t.id} onClick={() => setWxThemeId(t.id)} title={t.hint} style={{ fontSize: 10 }}>{t.label}</Chip>
                    ))}
                    <span style={{ width: 1, height: 14, background: hairline(0.18), margin: '0 4px' }} />
                    {WX_ACCENTS.map((a) => {
                      const active = wxAccent === a.id
                      const swatch = a.id === 'auto' ? wxTheme(wxThemeId).accent : (wxTheme(wxThemeId).mode === 'dark' ? a.dark : a.light)
                      return (
                        <button key={a.id} type="button" title={`强调色 ${a.label}`} aria-label={`强调色 ${a.label}`} onClick={() => setWxAccent(a.id)}
                          style={{
                            width: 16, height: 16, padding: 0, borderRadius: 999, cursor: 'pointer',
                            border: active ? `2px solid ${accentText(0.9)}` : `1px solid ${hairline(0.25)}`,
                            background: a.id === 'auto' ? `linear-gradient(135deg, ${wxTheme(wxThemeId).accent} 50%, #888 50%)` : swatch
                          }} />
                      )
                    })}
                  </div>
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 11, color: ink(1), cursor: 'pointer' }}>
                  <input type="checkbox" checked={wxWithAnno} onChange={(e) => setWxWithAnno(e.target.checked)} style={{ accentColor: accent() }} />
                  带上批注与划线
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 11, color: ink(1), cursor: 'pointer' }} title="从原文自动提取数字、要点与核心判断，在适当位置插入视觉组件（内容全部来自原文）">
                  <input type="checkbox" checked={wxAutoViz} onChange={(e) => setWxAutoViz(e.target.checked)} style={{ accentColor: accent() }} />
                  可视化增强（原文自动提取）
                </label>
                {(planRejected.length > 0) && (
                  <div style={{ fontSize: 9.5, color: sem.warn, lineHeight: 1.5, ...surface.inset(), padding: '7px 9px' }}>
                    精排时 {planRejected.length} 条指令被拒（锚点不在原文，已丢弃）：
                    <div style={{ marginTop: 3, color: ink(3) }}>{planRejected.slice(0, 3).join('；')}</div>
                  </div>
                )}
                <div className="ai-scroll" style={{ flex: 1, minHeight: 0, fontSize: 10, lineHeight: 1.6, color: ink(2), overflowY: 'auto' }}>
                  {wxLive?.notes.map((n, i) => <div key={i} style={{ margin: '0 0 4px', color: ink(2) }}>· {n}</div>)}
                  {wxLive?.lint.errors.map((e, i) => <div key={'e' + i} style={{ margin: '0 0 4px', color: sem.danger }}>✗ {e}</div>)}
                  {wxLive && wxLive.lint.ok && !wxLive.notes.length ? <div style={{ color: sem.calm }}>✓ 兼容性自检通过，无外链图片与公式</div> : null}
                </div>
                <span style={{ flex: 1 }} />
                <Button variant="primary" icon={Copy} onClick={() => void copyWx()}>一键复制</Button>
                {wxOut && <div style={{ fontSize: 10, lineHeight: 1.5, color: wxOut.lint.ok ? sem.calm : sem.warn }}>{wxOut.lint.ok ? '✓ 已复制并读回校验通过' : `⚠ 已复制，但自检发现 ${wxOut.lint.errors.length} 个兼容性问题`}</div>}
                <Button icon={ExternalLink} onClick={() => island.shortcutOpen('https://mp.weixin.qq.com/')}>打开公众号后台</Button>
                <div style={{ ...text.faint(), fontSize: 9, lineHeight: 1.5 }}>粘贴后请检查图片：外链图片公众号不认，需在编辑器里重新插入。</div>
              </div>
            </div>
          </motion.div>
        </div>
      )}

      </motion.div>

      {notesOpen && (
        <div onMouseDown={() => setNotesOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 245, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,.38)' }}>
          <motion.div variants={overlayPop} initial="initial" animate="animate" onMouseDown={(e) => e.stopPropagation()} style={{ width: 'min(700px, 92vw)', maxHeight: '82vh', display: 'flex', flexDirection: 'column', borderRadius: R.xl, overflow: 'hidden', ...overlaySurface(), border: `0.5px solid ${hairline(0.12)}` }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '11px 14px', borderBottom: `0.5px solid ${hairline(0.09)}`, flex: 'none' }}>
              <BookMarked size={14} style={{ color: accentText() }} />
              <div style={{ flex: 1 }}>
                <div style={{ ...text.subtitle(), fontSize: 12.5 }}>精读笔记</div>
                <div style={{ ...text.faint(), fontSize: 9.5 }}>{readMarks.length} 处划线 · {readAnnos.length} 条批注 · 按类型整理，可直接发布</div>
              </div>
              <IconButton icon={X} size={26} onClick={() => setNotesOpen(false)} title="关闭" />
            </div>
            <textarea readOnly value={readingNotes} className="ai-scroll" style={{ flex: 1, minHeight: 240, margin: 0, padding: '14px 16px', background: 'transparent', border: 'none', outline: 'none', resize: 'none', color: ink(1), fontSize: 12, lineHeight: 1.7, fontFamily: 'inherit' }} />
            <div style={{ display: 'flex', gap: 8, padding: '10px 14px', borderTop: `0.5px solid ${hairline(0.09)}`, flex: 'none' }}>
              <span style={{ flex: 1 }} />
              <Button icon={Copy} onClick={() => { island.clipWriteText(readingNotes); flash('✓ 精读笔记已复制') }}>复制笔记</Button>
              <Button variant="primary" icon={Plus} onClick={() => { change(applyPatch(md, appendDoc(md, readingNotes))); setNotesOpen(false); flash('✓ 已插入文末') }}>插入文末</Button>
            </div>
          </motion.div>
        </div>
      )}
    </div>
  )
}
