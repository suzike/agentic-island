// WP-8 事实黑匣子查询（内存环形 2000，仅岛在线期间）：类型 chips + 规则过滤 + 表格翻页。
// 翻页语义：limit 是单次 IPC 上限——「加载更多」把 limit 每次加一页重查；
// 无过滤时初始已取最近 100 条，本地翻页不打 IPC，超过 100 才继续向主进程要。
// 行点击带规则名 → 回调跳 why（近况·轮次里最近一轮）；无规则名的行为只读。

import { useEffect, useMemo, useState } from 'react'
import type { SuperFactPulse } from '../../../shared/protocol'
import { island } from '../bridge'
import { Button, Chip, EmptyState, Input } from '../ui/components'
import { Ico } from '../ui/icons'
import { hairline, ink, text } from '../ui/tokens'

const PAGE = 8

const fmtTime = (ts: number | null): string => {
  if (!ts) return '—'
  const d = new Date(ts)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return `${d.getMonth() + 1}/${d.getDate()} ${hm}`
}

export function SuperFactsLog({ onWhy }: { onWhy?: (rule: string) => boolean }): React.JSX.Element {
  const [raw, setRaw] = useState<SuperFactPulse[]>([])
  const [limit, setLimit] = useState(PAGE)
  const [typeFilter, setTypeFilter] = useState<string | null>(null) // null = 全部
  const [ruleInput, setRuleInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [typeCounts, setTypeCounts] = useState<string[]>([])

  const refresh = async (l: number, types: string | null, rule: string): Promise<void> => {
    setBusy(true)
    try {
      const r = await island.superFacts({
        ...(types ? { types: [types] } : {}),
        ...(rule.trim() ? { rule: rule.trim() } : {}),
        limit: l
      })
      if (r.ok) setRaw(r.items || [])
    } catch { /* 查询失败保留旧数据 */ } finally {
      setBusy(false)
    }
  }

  // 首次：取最近 100 条——既作展示底池，也聚合类型 chips（去重前 8 个）
  useEffect(() => {
    let alive = true
    island.superFacts({ limit: 100 }).then((r) => {
      if (!alive) return
      const list = r.ok ? (r.items || []) : []
      const seen: string[] = []
      for (const f of list) {
        if (f.type && !seen.includes(f.type)) seen.push(f.type)
        if (seen.length >= 8) break
      }
      setRaw(list)
      setTypeCounts(seen)
      setLoaded(true)
    }).catch(() => { if (alive) setLoaded(true) })
    return () => { alive = false }
  }, [])

  const shown = useMemo(
    () => [...raw].sort((a, b) => b.seq - a.seq).slice(0, limit),
    [raw, limit]
  )

  const pickType = (t: string | null): void => {
    setTypeFilter(t)
    setLimit(PAGE)
    void refresh(PAGE, t, ruleInput)
  }

  // 规则过滤：Enter 提交（避免每键一查）
  const applyRule = (): void => {
    setLimit(PAGE)
    void refresh(PAGE, typeFilter, ruleInput)
  }

  const loadMore = (): void => {
    const next = limit + PAGE
    setLimit(next)
    // 无过滤且本地底池还没翻完：不重查；否则按新 limit 向主进程要更多
    if (!typeFilter && !ruleInput.trim() && raw.length > limit) return
    void refresh(next, typeFilter, ruleInput)
  }

  const hasFilter = !!typeFilter || !!ruleInput.trim()
  const localPool = !typeFilter && !ruleInput.trim() && raw.length > limit

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
      {/* 类型 chips：全部 + 最近 100 条里去重的前 8 个类型 */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
        <Chip active={typeFilter === null} onClick={() => pickType(null)} style={{ padding: '2px 9px', fontSize: 9.5 }}>全部</Chip>
        {typeCounts.map((t) => (
          <Chip key={t} active={typeFilter === t} onClick={() => pickType(t)} title={`只看 ${t} 类型的事实`} style={{ padding: '2px 9px', fontSize: 9.5 }}>
            <span style={text.mono(9)}>{t}</span>
          </Chip>
        ))}
      </div>
      {/* 规则过滤 */}
      <Input value={ruleInput} onChange={setRuleInput} onKeyDown={(e) => { if (e.key === 'Enter') applyRule() }} placeholder="按规则名过滤（Enter 应用）" style={{ padding: '0 8px' }} />
      {/* 表头 */}
      <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', borderBottom: `0.5px solid ${hairline(0.06)}`, paddingBottom: 2, ...text.overline(), color: ink(4), fontSize: 8.5 }}>
        <span style={{ width: 34, flex: 'none' }}>seq</span>
        <span style={{ width: 52, flex: 'none' }}>时间</span>
        <span style={{ width: 66, flex: 'none' }}>类型</span>
        <span style={{ flex: 1, minWidth: 0 }}>规则</span>
      </div>
      {/* 行 */}
      {shown.map((f) => {
        const canWhy = !!f.rule && !!onWhy
        return (
          <button
            // 多提供方 seq 各自独立：React key 必须带命名空间，否则两实例同号行会互相顶掉
            key={`${f.provider || 'autoloop'}:${f.seq}`}
            type="button"
            onClick={canWhy ? () => { if (f.rule) onWhy?.(f.rule) } : undefined}
            title={canWhy ? `跳到「${f.rule}」最近一轮的 why` : (f.rule || f.type)}
            className={canWhy ? 'hv' : undefined}
            style={{
              display: 'flex', gap: 8, alignItems: 'baseline', width: '100%', minWidth: 0,
              padding: '3px 2px', borderRadius: 6, border: 0, background: 'transparent', textAlign: 'left',
              fontFamily: 'inherit', cursor: canWhy ? 'pointer' : 'default'
            }}
          >
            <span style={{ ...text.mono(8.5), color: ink(4), width: 34, flex: 'none', fontVariantNumeric: 'tabular-nums' }}>{f.seq}</span>
            <span style={{ ...text.mono(8.5), color: ink(3), width: 52, flex: 'none', fontVariantNumeric: 'tabular-nums' }}>{fmtTime(f.at)}</span>
            <span style={{ ...text.mono(9), color: ink(2), width: 66, flex: 'none', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.type}</span>
            <span style={{ fontSize: 9, color: ink(2), flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.rule || '—'}</span>
            {/* 远程实例的事实带来源标识（本机 autoloop 不额外占用宽度） */}
            {f.provider && f.provider !== 'autoloop' && (
              <span title={`来自循环实例 ${f.provider}`} style={{ ...text.mono(8.5), color: ink(3), flex: 'none', maxWidth: 72, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.provider}</span>
            )}
          </button>
        )
      })}
      {/* 空态与加载更多 */}
      {loaded && shown.length === 0 ? (
        <EmptyState
          icon={Ico.history}
          title={hasFilter ? '没有匹配的事实' : '还没有事实记录'}
          desc="仅记录岛在线期间的事实；历史请用轮次与 why"
          style={{ padding: '14px 10px' }}
        />
      ) : (
        (raw.length > limit || (hasFilter && raw.length >= limit)) && (
          <Button sm variant="ghost" icon={Ico.history} disabled={busy} onClick={loadMore} style={{ alignSelf: 'flex-start' }}>
            {busy ? '加载中…' : `加载更多（已显示 ${shown.length} 条）`}
          </Button>
        )
      )}
      {!localPool && !hasFilter && loaded && raw.length > 0 && raw.length < limit && (
        <div style={{ ...text.faint(), fontSize: 8.5 }}>
          黑匣子只保留岛在线期间的最近事实（内存环形 2000）。
        </div>
      )}
    </div>
  )
}
