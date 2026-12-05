// 统一「需要你」决策队列条（WP-17）：前台审批/计划/等待与循环 ask 合流的唯一入口。
// 队列只收可决策类；行内动作分两种：前台审批保留 Y/N（脱离正文也不误拍），
// 循环 ask 只给「查看」（跨分区先切分区再聚焦高亮——选项动作留在 DecisionCard 上防误拍）。
// 队列空 = 条消失（安静原则）；单类积压 ≥5 提示批量处理/冻结来源。
// 样式走 ui/tokens；无 box-shadow/left/filter/background-position 动画（约束 30）。

import { useState } from 'react'
import { BellRing, ChevronDown, ChevronUp } from 'lucide-react'
import type { DecisionQueueItem } from '../logic/decisionQueue'
import { accentText, accent, fill, FS, hairline, ink, R, sem, semBg, surface, text } from '../ui/tokens'

export interface DecisionQueueBarProps {
  items: DecisionQueueItem[]
  hint: string | null
  /** 点击行/查看：跨分区跳转（先切分区再聚焦高亮） */
  onOpen: (item: DecisionQueueItem) => void
  /** 前台审批行内 Y/N */
  onDecide: (requestId: string | null, decision: 'allow' | 'deny') => void
}

const KIND_TAG: Record<DecisionQueueItem['kind'], { label: string; tone: 'danger' | 'warn' | 'accent' | 'mid' }> = {
  danger: { label: '危险审批', tone: 'danger' },
  plan: { label: '计划审阅', tone: 'accent' },
  ask: { label: '循环提问', tone: 'warn' },
  waiting: { label: '等待回复', tone: 'mid' }
}

const SOURCE_TAG: Record<DecisionQueueItem['source'], string> = { front: '前台', loop: '循环' }

const CAP = 3

export function DecisionQueueBar({ items, hint, onOpen, onDecide }: DecisionQueueBarProps): React.JSX.Element | null {
  const [expanded, setExpanded] = useState(false)
  if (!items.length) return null // 队列空 = 岛安静
  const shown = expanded ? items : items.slice(0, CAP)
  const danger = items.some((i) => i.kind === 'danger' && i.danger !== false)
  return (
    <div
      data-solid
      style={{
        margin: '2px 10px 6px 18px',
        padding: '6px 10px',
        borderRadius: R.md,
        background: danger ? semBg(sem.danger, 0.1) : fill(2),
        border: `0.5px solid ${danger ? semBg(sem.danger, 0.32) : hairline(0.08)}`
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: items.length ? 5 : 0 }}>
        <BellRing size={12} strokeWidth={2.2} style={{ color: danger ? sem.danger : accentText(0.9), flex: 'none' }} />
        <span style={{ fontSize: FS.small, fontWeight: 700, color: danger ? sem.danger : ink(1) }}>
          需要你 {items.length}
        </span>
        {hint && <span style={{ fontSize: 9.5, color: sem.warn, fontWeight: 600, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{hint}</span>}
        <span style={{ flex: 1 }} />
        {items.length > CAP && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            style={{ border: 0, background: 'transparent', color: ink(3), fontSize: 9.5, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', display: 'inline-flex', alignItems: 'center', gap: 2, padding: '1px 4px' }}
          >
            {expanded ? <ChevronUp size={10} strokeWidth={2.2} /> : <ChevronDown size={10} strokeWidth={2.2} />}
            {expanded ? '收起' : `还有 ${items.length - CAP} 条·展开`}
          </button>
        )}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
        {shown.map((item) => (
          <QueueRow key={item.id} item={item} onOpen={onOpen} onDecide={onDecide} />
        ))}
      </div>
    </div>
  )
}

function QueueRow({ item, onOpen, onDecide }: { item: DecisionQueueItem; onOpen: (i: DecisionQueueItem) => void; onDecide: DecisionQueueBarProps['onDecide'] }): React.JSX.Element {
  const tag = item.kind === 'danger' && item.danger === false
    ? { label: '命令审批', tone: 'warn' as const }
    : KIND_TAG[item.kind]
  const toneColor = tag.tone === 'danger' ? sem.danger : tag.tone === 'warn' ? sem.warn : tag.tone === 'accent' ? accentText(0.9) : ink(3)
  const toneBg = tag.tone === 'danger' ? semBg(sem.danger, 0.14) : tag.tone === 'warn' ? semBg(sem.warn, 0.16) : tag.tone === 'accent' ? semBg(accent(), 0.14) : fill(3)
  const isFront = item.source === 'front'
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, padding: '2px 0' }}>
      <span style={{ display: 'inline-flex', gap: 4, flex: 'none', alignItems: 'center' }}>
        <span style={{ fontSize: 8.5, fontWeight: 700, padding: '1px 5px', borderRadius: R.sm, background: toneBg, color: toneColor }}>{tag.label}</span>
        <span style={{ fontSize: 8.5, fontWeight: 600, padding: '1px 5px', borderRadius: R.sm, background: fill(3), color: ink(3) }}>{SOURCE_TAG[item.source]}</span>
      </span>
      <span
        role="button"
        tabIndex={0}
        onClick={() => onOpen(item)}
        onKeyDown={(e) => { if (e.key === 'Enter') onOpen(item) }}
        title={item.title}
        style={{ fontSize: 9.5, color: ink(2), minWidth: 0, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', cursor: 'pointer' }}
      >
        {item.rule ? `${item.rule} · ` : ''}{item.title}
        {item.lane ? ` · ${item.lane}` : ''}
      </span>
      {isFront && item.kind === 'danger' && item.requestId && (
        <span style={{ display: 'inline-flex', gap: 4, flex: 'none' }}>
          <button type="button" onClick={() => onDecide(item.requestId!, 'allow')} style={{...rowBtnStyle, color: accentText(0.9)}}>允许</button>
          <button type="button" onClick={() => onDecide(item.requestId!, 'deny')} style={{...rowBtnStyle, color: sem.danger}}>拒绝</button>
          </span>
      )}
      {!isFront && (
        <button type="button" onClick={() => onOpen(item)} style={rowBtnStyle}>查看</button>
      )}
      {isFront && item.kind === 'waiting' && (
        <button type="button" onClick={() => onOpen(item)} style={rowBtnStyle}>查看</button>
      )}
    </div>
  )
}

const rowBtnStyle: React.CSSProperties = {
  border: 0, borderRadius: R.sm, padding: '2px 8px', fontFamily: 'inherit', cursor: 'pointer',
  background: fill(3), color: ink(2), fontSize: 9, fontWeight: 650
}
