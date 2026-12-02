// 规则级岛侧面板（规则行内展开）：
//  - SuperCompanionPanel：WP-13 陪伴设置（预期时长 / 产物心跳 / 所需工具族；island-only，不进 rules.json）
//  - SuperMemoryPanel：WP-5 操作偏好提炼（裁决日志 → LLM → 勾选 → 写入记忆文件）
// 交互约定：Electron 渲染层没有 prompt()/confirm()——所有落盘动作都是两步 armed 确认；
// 关闭即丢弃本地编辑（关闭不落盘）。LLM 调用走 island.llmComplete（问答供应商配置，懒读持久化状态）。

import { useEffect, useState } from 'react'
import { Brain, Download, FolderDown, History, Share2 } from 'lucide-react'
import type { LlmRequestConfig, SuperDecisionRecord, SuperRuleIslandSettings } from '../../../shared/protocol'
import { appendSharedMemory, buildMemoryExport, buildMemoryExportAll, memoryDayStamp } from '../../../shared/super-memory'
import { island } from '../bridge'
import { providerIsKeyless, type ProviderSettingsSnapshot } from '../logic/providers'
import { Button, Input } from '../ui/components'
import { accent, accentText, fill, FS, hairline, ink, R, sem, semBg, surface, text } from '../ui/tokens'

const fmtTime = (ts: number | null): string => {
  if (!ts) return '—'
  const d = new Date(ts)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return `${d.getMonth() + 1}/${d.getDate()} ${hm}`
}

const trunc = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s)

const ACTION_LABEL: Record<SuperDecisionRecord['action'], string> = { answer: '拍板', resolve: '已处理', trust: '信任变更' }

/** §F.3 外部通道拍板的行内标注（原始裁决勾选清单用）：标出"不是在岛上拍的"与通道身份 */
const decisionLine = (d: SuperDecisionRecord): string =>
  `${fmtTime(d.at)} ${ACTION_LABEL[d.action]}：${trunc(d.choiceText || d.text || '（无文字）', 80)}${d.channel === 'external' ? `（外部${d.by ? `·${trunc(d.by, 24)}` : ''}）` : ''}`

/** 多行文本区（每行一条；样式对齐 SuperVerifyEditor） */
function LinesInput({ value, onChange, placeholder, label }: {
  value: string
  onChange: (v: string) => void
  placeholder: string
  label: string
}): React.JSX.Element {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
      <span style={{ ...text.overline(), color: ink(3) }}>{label}</span>
      <textarea
        aria-label={label}
        rows={3}
        spellCheck={false}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        style={{ ...surface.inset(), ...text.mono(FS.small), color: ink(1), boxSizing: 'border-box', width: '100%', minHeight: 54, padding: '6px 9px', resize: 'vertical' }}
      />
    </label>
  )
}

const linesOf = (v: string): string[] => v.split('\n').map((x) => x.trim()).filter(Boolean)

/* ---------------- WP-13 陪伴设置 ---------------- */

export function SuperCompanionPanel({ rule, onClose }: { rule: string; onClose: () => void }): React.JSX.Element {
  const [expected, setExpected] = useState('')
  const [watchFiles, setWatchFiles] = useState('')
  const [requiredTools, setRequiredTools] = useState('')
  const [effective, setEffective] = useState<SuperRuleIslandSettings | null>(null)
  const [armed, setArmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)

  // 回读已生效值（island-only 设置；主进程权威）
  useEffect(() => {
    let alive = true
    island.superRuleIslandGet(rule).then((s) => {
      if (!alive) return
      setExpected(s.expectedMinutes != null ? String(s.expectedMinutes) : '')
      setWatchFiles((s.watchFiles || []).join('\n'))
      setRequiredTools((s.requiredTools || []).join('\n'))
      setEffective(s)
      setLoaded(true)
    }).catch(() => { if (alive) setLoaded(true) })
    return () => { alive = false }
  }, [rule])

  const effectiveLine = (s: SuperRuleIslandSettings | null): string => {
    if (!s) return ''
    const parts: string[] = []
    if (s.expectedMinutes != null) parts.push(`预期 ${s.expectedMinutes} 分钟`)
    if (s.watchFiles?.length) parts.push(`监听 ${s.watchFiles.length} 个产物`)
    if (s.requiredTools?.length) parts.push(`工具 ${s.requiredTools.length} 项`)
    return parts.length ? parts.join(' · ') : '（未设置）'
  }

  const save = async (): Promise<void> => {
    if (!armed) { setArmed(true); return }
    setBusy(true)
    setError('')
    try {
      const n = expected.trim() ? Number(expected.trim()) : undefined
      if (n != null && (!Number.isFinite(n) || n <= 0)) { setError('预期时长需为正数分钟'); return }
      const s: SuperRuleIslandSettings = {
        ...(n != null ? { expectedMinutes: n } : {}),
        ...(linesOf(watchFiles).length ? { watchFiles: linesOf(watchFiles) } : {}),
        ...(linesOf(requiredTools).length ? { requiredTools: linesOf(requiredTools) } : {})
      }
      const r = await island.superRuleIslandSet(rule, s)
      if (!r.ok) { setError(r.error || '保存失败'); return }
      // 回读显示已生效值（以主进程权威为准）
      const back = await island.superRuleIslandGet(rule)
      setEffective(back)
      setExpected(back.expectedMinutes != null ? String(back.expectedMinutes) : '')
      setWatchFiles((back.watchFiles || []).join('\n'))
      setRequiredTools((back.requiredTools || []).join('\n'))
      setArmed(false)
    } catch (e) {
      setError(String((e as Error)?.message || e).slice(0, 160))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div data-super-companion={rule} style={{ display: 'flex', flexDirection: 'column', gap: 7, padding: '9px 11px', borderRadius: R.md, background: fill(1), border: `0.5px solid ${hairline(0.07)}` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
        <span style={{ ...text.subtitle(), fontSize: FS.small }}>陪伴设置 · {rule}</span>
        <span style={{ flex: 1 }} />
        <Button sm variant="ghost" onClick={onClose}>关闭</Button>
      </div>
      <div style={{ ...text.faint(), fontSize: 9, lineHeight: 1.5 }}>
        陪伴是岛侧的心跳观察，只对领取中的轮次生效：产物 3 分钟未动且超过预期时长才提示「疑似卡住」，不自动停——停不停由你决定。
      </div>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
        <span style={{ ...text.overline(), color: ink(3) }}>预期时长（分钟）</span>
        <Input value={expected} onChange={setExpected} placeholder="如 30；留空不设" />
      </label>
      <LinesInput label="产物心跳（相对 cwd 的文件路径，每行一个）" value={watchFiles} onChange={setWatchFiles}
        placeholder={'如 results/*.mat\n任一更新 = 这一轮还在动'} />
      <LinesInput label="所需工具族（每行一个；缺工具会进系统问题横幅）" value={requiredTools} onChange={setRequiredTools}
        placeholder={'如 matlab\npython'} />
      {loaded && (
        <div style={{ fontSize: 9, color: ink(3) }}>
          已生效：{effectiveLine(effective)}
        </div>
      )}
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <Button sm variant={armed ? 'warn' : 'tinted'} disabled={busy} onClick={() => void save()} title={armed ? '再点一次确认保存' : '保存陪伴设置（岛侧记录，不改 rules.json）'}>
          {armed ? '确认保存' : '保存陪伴设置'}
        </Button>
        {armed && <Button sm variant="ghost" disabled={busy} onClick={() => setArmed(false)}>取消</Button>}
      </div>
      {error && <div style={{ fontSize: 9.5, color: sem.danger, wordBreak: 'break-all' }}>{error}</div>}
    </div>
  )
}

/* ---------------- WP-5 操作偏好提炼 ---------------- */

/** 偏好槽位候选：text=偏好描述；source=来源卡片 ID（写进 md 可溯源） */
interface MemCand { text: string; source: string }

const EXTRACT_SYSTEM = '你是严谨的操作偏好提炼器，只输出 JSON，不输出任何其它文字。'

const extractUser = (rule: string, items: SuperDecisionRecord[]): string => [
  `下面是后台规则「${rule}」最近的裁决记录（JSON 数组）。`,
  '请提炼出能代表这位使用者操作偏好的偏好槽位，要求：',
  '1) 只输出 JSON 数组，每项形如 {"text":"偏好描述","source":"来源卡片ID"}；',
  '2) 最多 10 条；text 用第三人称陈述句（如「偏好先跑类型检查再动手改」），不得出现第二人称祈使句；',
  '3) 不得出现任何工具名或具体命令；source 填该条记录的卡片 ID（cardId）；',
  '4) 没有可提炼的偏好就输出 []。',
  '',
  JSON.stringify(items.map((d) => ({ cardId: d.cardId, time: fmtTime(d.at), action: d.action, choiceText: d.choiceText || '', text: (d.text || '').slice(0, 160), ...(d.channel === 'external' ? { channel: 'external', by: d.by || '' } : {}) })))
].join('\n')

/** 从模型输出里抠出 [{text,source}]；不合法返回 null（调用方退化为原始裁决勾选） */
const parseCands = (raw: string): MemCand[] | null => {
  const start = raw.indexOf('[')
  const end = raw.lastIndexOf(']')
  if (start < 0 || end <= start) return null
  try {
    const arr = JSON.parse(raw.slice(start, end + 1)) as unknown
    if (!Array.isArray(arr)) return null
    const out: MemCand[] = []
    for (const it of arr.slice(0, 10)) {
      if (!it || typeof it !== 'object') continue
      const o = it as Record<string, unknown>
      const t = typeof o.text === 'string' ? o.text.trim() : ''
      if (!t) continue
      out.push({
        text: t.slice(0, 200),
        source: typeof o.source === 'string' || typeof o.source === 'number' ? String(o.source) : ''
      })
    }
    return out
  } catch {
    return null
  }
}

export function SuperMemoryPanel({ rule, agent, rules = [], provider, onClose }: { rule: string; agent: string | null; rules?: string[]; provider?: string; onClose: () => void }): React.JSX.Element {
  const [decisions, setDecisions] = useState<SuperDecisionRecord[] | null>(null)
  const [pullBusy, setPullBusy] = useState(false)
  const [extractBusy, setExtractBusy] = useState(false)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  // 问答供应商配置：懒读持久化状态（App 不另传 props；llmReady=false 时直接退化原始裁决勾选）
  const [llmCfg, setLlmCfg] = useState<LlmRequestConfig | null>(null)
  const [llmReady, setLlmReady] = useState(false)
  // 提炼结果候选（null = 未提炼，勾选清单退化为原始裁决）
  const [cands, setCands] = useState<MemCand[] | null>(null)
  const [checked, setChecked] = useState<Record<number, boolean>>({})
  const [writeArmed, setWriteArmed] = useState(false)
  const [writeBusy, setWriteBusy] = useState(false)
  const [writtenPath, setWrittenPath] = useState('')
  // §F.6 可携带导出 + 跨规则共享（只动记忆文件；decisions.jsonl 原始裁决绝不进导出）
  const [exportBusy, setExportBusy] = useState(false)
  const [exportAllBusy, setExportAllBusy] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [shareTarget, setShareTarget] = useState('')
  const [shareArmed, setShareArmed] = useState(false)
  const [shareBusy, setShareBusy] = useState(false)
  const shareTargets = rules.filter((r) => r !== rule)

  useEffect(() => {
    let alive = true
    island.loadState().then((s) => {
      if (!alive) return
      const raw = (s && typeof s.llm === 'object' && s.llm ? s.llm : {}) as Partial<ProviderSettingsSnapshot>
      const cfg: LlmRequestConfig = { baseUrl: String(raw.baseUrl || ''), apiKey: String(raw.apiKey || ''), model: String(raw.model || '') }
      setLlmCfg(cfg)
      setLlmReady(!!cfg.model && (providerIsKeyless(String(raw.provider || '')) || !!cfg.apiKey))
    }).catch(() => {})
    return () => { alive = false }
  }, [])

  // dsh/zcode/command 规则：记忆不挂技能，只存档
  const archival = /(^|[^a-z0-9])(dsh|zcode|command)([^a-z0-9]|$)/i.test(agent || '')

  const pull = async (): Promise<void> => {
    setPullBusy(true)
    setError('')
    try {
      const r = await island.superDecisions(rule, 30, provider)
      if (!r.ok) { setError(r.error || '拉取裁决记录失败'); setDecisions([]); return }
      setDecisions(r.items || [])
    } catch (e) {
      setError(String((e as Error)?.message || e).slice(0, 160))
    } finally {
      setPullBusy(false)
    }
  }

  const extract = async (): Promise<void> => {
    if (!decisions?.length) return
    // llmReady=false：直接退化原始裁决勾选，不打扰模型
    if (!llmReady || !llmCfg) {
      setCands(decisions.map((d) => ({
        text: decisionLine(d),
        source: String(d.cardId)
      })))
      setChecked({})
      return
    }
    setExtractBusy(true)
    setError('')
    try {
      const res = await island.llmComplete(llmCfg, EXTRACT_SYSTEM, extractUser(rule, decisions), false)
      if (!res.ok || !res.text) throw new Error(res.error || '模型未返回内容')
      const parsed = parseCands(res.text)
      if (!parsed || parsed.length === 0) throw new Error('未能从模型输出解析出偏好槽位')
      setCands(parsed)
      setChecked({})
    } catch (e) {
      // 解析失败：退化为原始裁决列表直接勾选
      setError(`LLM 提炼失败（${trunc(String((e as Error)?.message || e), 80)}），已退化为原始裁决勾选`)
      setCands(decisions.map((d) => ({
        text: decisionLine(d),
        source: String(d.cardId)
      })))
      setChecked({})
    } finally {
      setExtractBusy(false)
    }
  }

  const checkedCount = cands ? Object.values(checked).filter(Boolean).length : 0

  // §F.6 导出当前规则记忆：只含记忆条目（text+来源卡），从记忆文件拼装——decisions.jsonl 原始裁决绝不进导出
  const exportOne = async (): Promise<void> => {
    setExportBusy(true); setError(''); setInfo('')
    try {
      const r = await island.superMemoryRead(rule)
      if (!r.ok) { setError(r.error || '读取记忆文件失败'); return }
      const data = buildMemoryExport(rule, r.md || '', Date.now())
      if (!data.entries.length) { setError('本规则还没有记忆条目：先提炼并写入记忆文件'); return }
      const save = await island.saveText(JSON.stringify(data, null, 2), `island-memory-${rule}-${memoryDayStamp(Date.now())}`, 'json')
      if (!save.ok) { if (save.error) setError(save.error); return }
      setInfo(`已导出本规则记忆：${save.path || '（主进程未返回路径）'}`)
    } catch (e) {
      setError(String((e as Error)?.message || e).slice(0, 160))
    } finally {
      setExportBusy(false)
    }
  }

  // §F.6 导出全部规则记忆：合并文件 {rules:{...}}；只收非空记忆
  const exportAll = async (): Promise<void> => {
    setExportAllBusy(true); setError(''); setInfo('')
    try {
      const r = await island.superMemoryList()
      if (!r.ok || !r.items) { setError(r.error || '读取记忆列表失败'); return }
      const memories: Record<string, string> = {}
      for (const it of r.items) memories[it.rule] = it.md
      const data = buildMemoryExportAll(memories, Date.now())
      const count = Object.keys(data.rules).length
      if (!count) { setError('还没有任何规则写过记忆文件'); return }
      const save = await island.saveText(JSON.stringify(data, null, 2), `island-memory-all-${memoryDayStamp(Date.now())}`, 'json')
      if (!save.ok) { if (save.error) setError(save.error); return }
      setInfo(`已合并导出 ${count} 条规则的记忆：${save.path || '（主进程未返回路径）'}`)
    } catch (e) {
      setError(String((e as Error)?.message || e).slice(0, 160))
    } finally {
      setExportAllBusy(false)
    }
  }

  // §F.6 跨规则共享：目标已有记忆则保留原文，追加「← 来自规则X（日期）」一节（两步 armed 确认）
  const share = async (): Promise<void> => {
    if (!shareArmed) { setShareArmed(true); return }
    setShareBusy(true); setError(''); setInfo('')
    try {
      const src = await island.superMemoryRead(rule)
      if (!src.ok) { setError(src.error || '读取本规则记忆失败'); return }
      if (!(src.md || '').trim()) { setError('本规则还没有记忆内容'); setShareArmed(false); return }
      const dst = await island.superMemoryRead(shareTarget)
      if (!dst.ok) { setError(dst.error || '读取目标规则记忆失败'); return }
      const merged = appendSharedMemory(dst.md || '', rule, src.md || '', memoryDayStamp(Date.now()))
      const w = await island.superMemoryWrite(shareTarget, merged)
      if (!w.ok) { setError(w.error || '写入目标规则失败'); return }
      setInfo(`已共享到「${shareTarget}」：${w.path || '（主进程未返回路径）'}`)
      setShareOpen(false); setShareArmed(false); setShareTarget('')
    } catch (e) {
      setError(String((e as Error)?.message || e).slice(0, 160))
    } finally {
      setShareBusy(false)
    }
  }

  const write = async (): Promise<void> => {
    if (!cands) return
    if (!writeArmed) { setWriteArmed(true); return }
    setWriteBusy(true)
    setError('')
    try {
      const md = cands
        .map((c, i) => ({ c, on: !!checked[i] }))
        .filter((x) => x.on)
        .map((x) => `- ${x.c.text}${x.c.source ? `（来源卡 #${x.c.source}）` : ''}`)
        .join('\n')
      if (!md.trim()) { setError('没有勾选任何条目'); setWriteArmed(false); return }
      const r = await island.superMemoryWrite(rule, md)
      if (!r.ok) { setError(r.error || '写入失败'); return }
      setWrittenPath(r.path || '（主进程未返回路径）')
      setWriteArmed(false)
    } catch (e) {
      setError(String((e as Error)?.message || e).slice(0, 160))
    } finally {
      setWriteBusy(false)
    }
  }

  return (
    <div data-super-memory={rule} style={{ display: 'flex', flexDirection: 'column', gap: 7, padding: '9px 11px', borderRadius: R.md, background: fill(1), border: `0.5px solid ${hairline(0.07)}` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
        <span style={{ ...text.subtitle(), fontSize: FS.small }}>提炼操作偏好 · {rule}</span>
        <span style={{ flex: 1 }} />
        <Button sm variant="ghost" onClick={onClose}>关闭</Button>
      </div>
      {/* 声明：出网与边界（必须先于一切动作可见） */}
      <div style={{ fontSize: 9, lineHeight: 1.5, color: ink(3), background: fill(2), borderRadius: R.sm, padding: '4px 8px' }}>
        提炼会把该规则的裁决记录发送到你配置的 LLM 供应商；记忆是资料文件，不是自动注入 Agent 的指令。
        记忆可被全岛检索：第二大脑（Ctrl+Alt+F）能搜到「循环记忆 · {rule}」。
      </div>
      {archival && (
        <div style={{ fontSize: 9, color: sem.warn, background: semBg(sem.warn, 0.1), borderRadius: R.sm, padding: '4px 8px' }}>
          dsh/zcode/command 规则：记忆仅存档，不会自动挂到技能。
        </div>
      )}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Button sm variant="tinted" icon={History} disabled={pullBusy} onClick={() => void pull()}>
          {pullBusy ? '拉取中…' : '拉取近 30 条裁决'}
        </Button>
        <Button
          sm
          variant="ghost"
          icon={Brain}
          disabled={!decisions?.length || extractBusy}
          title={llmReady ? '用问答模型把裁决提炼为偏好槽位（≤10 条）' : '未配置问答模型：将直接按原始裁决勾选'}
          onClick={() => void extract()}
        >
          {extractBusy ? '提炼中…' : '用 LLM 提炼为偏好槽位'}
        </Button>
        {!llmReady && <span style={{ ...text.faint(), fontSize: 9, alignSelf: 'center' }}>问答模型未配置，将按原始裁决勾选</span>}
      </div>
      {/* 原始裁决列表（时间/动作/choiceText/text 截断 80 字） */}
      {decisions !== null && decisions.length === 0 && (
        <div style={{ ...text.faint(), fontSize: 9.5 }}>这一规则还没有裁决记录。</div>
      )}
      {decisions !== null && decisions.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 150, overflowY: 'auto' }}>
          {decisions.map((d, i) => (
            <div key={`${d.cardId}-${i}`} style={{ display: 'flex', gap: 6, alignItems: 'baseline', fontSize: 9, minWidth: 0 }}>
              <span style={{ ...text.mono(8.5), color: ink(4), flex: 'none', fontVariantNumeric: 'tabular-nums' }}>{fmtTime(d.at)}</span>
              <span style={{ fontSize: 8.5, fontWeight: 700, color: d.action === 'trust' ? sem.run : d.action === 'answer' ? accentText(0.85) : ink(3), flex: 'none' }}>{ACTION_LABEL[d.action]}</span>
              {/* §F.3：外部通道拍板（飞书/CLI 链接等岛外裁决）标注通道与身份 */}
              {d.channel === 'external' && (
                <span title={d.by ? `外部通道拍板 · ${d.by}` : '外部通道拍板（岛外裁决，非本岛操作）'} style={{ fontSize: 8, fontWeight: 600, color: ink(3), border: `0.5px solid ${hairline(0.07)}`, borderRadius: 4, padding: '0 3px', flex: 'none', whiteSpace: 'nowrap' }}>
                  {d.by ? `外部·${trunc(d.by, 16)}` : '外部'}
                </span>
              )}
              <span title={d.choiceText || d.text || ''} style={{ color: ink(2), minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {trunc(d.choiceText || d.text || '（无文字）', 80)}
              </span>
            </div>
          ))}
        </div>
      )}
      {/* 偏好槽位勾选清单（默认全不选；LLM 成功=提炼槽位，失败/未配置=原始裁决） */}
      {cands && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <div style={{ ...text.overline(), color: ink(3) }}>偏好槽位（勾选后写入）</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 170, overflowY: 'auto' }}>
            {cands.map((c, i) => (
              <label key={i} data-memory-line style={{ display: 'flex', alignItems: 'flex-start', gap: 7, fontSize: 9.5, color: ink(2), cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={!!checked[i]}
                  onChange={(e) => setChecked((s) => ({ ...s, [i]: e.target.checked }))}
                  style={{ accentColor: accent(), flex: 'none', marginTop: 2 }}
                />
                <span style={{ minWidth: 0, wordBreak: 'break-word', lineHeight: 1.45 }}>{c.text}</span>
                {c.source && <span style={{ ...text.mono(8.5), color: ink(4), flex: 'none' }}>#{c.source}</span>}
              </label>
            ))}
          </div>
        </div>
      )}
      {writtenPath && (
        <div style={{ fontSize: 9.5, color: accentText(0.85), background: semBg(accent(), 0.12), borderRadius: R.sm, padding: '4px 8px', wordBreak: 'break-all' }}>
          已写入：{writtenPath}
        </div>
      )}
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <Button
          sm
          variant={writeArmed ? 'warn' : 'ghost'}
          disabled={!cands || checkedCount === 0 || writeBusy}
          title={writeArmed ? '再点一次确认写入记忆文件' : cands ? `把勾选的 ${checkedCount} 条写入记忆文件` : '先拉取并勾选条目'}
          onClick={() => void write()}
        >
          {writeArmed ? '确认写入' : `写入记忆文件${cands && checkedCount > 0 ? `（${checkedCount} 条）` : ''}`}
        </Button>
        {writeArmed && <Button sm variant="ghost" disabled={writeBusy} onClick={() => setWriteArmed(false)}>取消</Button>}
      </div>
      {/* §F.6 可携带导出 + 跨规则共享：导出只含记忆条目（decisions.jsonl 原始裁决绝不进导出） */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <Button sm variant="ghost" icon={Download} disabled={exportBusy} title="把本规则记忆条目导出为 JSON 文件（只含提炼结果，不含裁决原文）" onClick={() => void exportOne()}>
          {exportBusy ? '导出中…' : '导出记忆…'}
        </Button>
        <Button sm variant="ghost" icon={FolderDown} disabled={exportAllBusy} title="把全部规则的记忆条目合并导出为一个 JSON 文件" onClick={() => void exportAll()}>
          {exportAllBusy ? '导出中…' : '全部导出'}
        </Button>
        <Button sm variant="ghost" icon={Share2} disabled={shareBusy} title="把本规则记忆追加到另一条规则的记忆文件（保留对方原内容）" onClick={() => { setShareOpen((v) => !v); setShareArmed(false) }}>
          共享到其他规则…
        </Button>
      </div>
      {shareOpen && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', background: fill(2), borderRadius: R.sm, padding: '5px 8px' }}>
          <span style={{ fontSize: 9.5, color: ink(3), flex: 'none' }}>共享到</span>
          <select
            value={shareTarget}
            onChange={(e) => { setShareTarget(e.target.value); setShareArmed(false) }}
            style={{ ...surface.inset(), color: ink(1), fontSize: 10, padding: '3px 6px', outline: 'none', fontFamily: 'inherit', maxWidth: 150, borderRadius: R.sm }}
          >
            <option value="">选择目标规则…</option>
            {shareTargets.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          <Button
            sm
            variant={shareArmed ? 'warn' : 'ghost'}
            disabled={!shareTarget || shareBusy}
            title={shareArmed ? '再点一次确认共享' : shareTarget ? `把「${rule}」的记忆追加到「${shareTarget}」` : '先选目标规则'}
            onClick={() => void share()}
          >
            {shareArmed ? '确认共享' : '共享'}
          </Button>
          {shareArmed && <Button sm variant="ghost" disabled={shareBusy} onClick={() => setShareArmed(false)}>取消</Button>}
          <span style={{ fontSize: 9, color: ink(4) }}>目标已有记忆会保留，追加「← 来自规则{rule}」一节</span>
        </div>
      )}
      {info && (
        <div style={{ fontSize: 9.5, color: accentText(0.85), background: semBg(accent(), 0.12), borderRadius: R.sm, padding: '4px 8px', wordBreak: 'break-all' }}>
          {info}
        </div>
      )}
      {error && <div style={{ fontSize: 9.5, color: sem.danger, wordBreak: 'break-all' }}>{error}</div>}
    </div>
  )
}
