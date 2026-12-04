// 循环分区（Super-Agent）：后台自主循环（agent-autoloop）的监控 + 拍板台。
// 与 Agents 分区的关系：Agents 管"人守着终端"的前台会话（hooks 阻塞审批），
// 这里管"替你在后台跑"的循环——ask 卡片与 PreToolUse 审批同构，交互复用同一套语言。
// 安全边界：卡片/事件文本来自外部系统（不可信输入）——只按纯文本渲染、绝不进 Markdown/执行；
// 链接只做显式点击打开（openExternal 仅 http/https）；停止/立即运行是两步确认（Electron 无 confirm）。

import { useEffect, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import { Check, Clock, Copy, ExternalLink, History, Hourglass, Link2, MoreHorizontal, Pause, Play, Plus, RefreshCw, Settings2, ShieldCheck, Snowflake, Square, Trash2, Zap } from 'lucide-react'
import type { SuperAgentSettings, SuperAgentSnapshot, SuperBudget, SuperCapabilityMatrix, SuperDecision, SuperHistoryItem, SuperProviderCapabilities, SuperRule, SuperRuleHealth, SuperRuleWeek, SuperSpendWindow, SuperFreeze, SuperTimer, SuperVerifyResult, SuperWhyLine, SuperWork } from '../../../shared/protocol'
import { island } from '../bridge'
import { MAX_EXTRA_PROVIDERS, slugifyProviderId } from '../../../shared/super-provider-plan'
import { nightQuietActive } from '../../../shared/super-night'
import { extractRequirementIds, parseChangedLines, requirementTagLine } from '../../../shared/polarion-ids'
import { Button, Chip, EmptyState, IconButton, Input, Segmented, Switch } from '../ui/components'
import { Ico } from '../ui/icons'
import { fadeScaleIn } from '../ui/motion'
import { accentText, accent, fill, FS, hairline, ink, R, sem, semBg, SP, surface, text } from '../ui/tokens'
import { SuperPipeline } from './SuperPipeline'
import { HealthBadge, SuperTrustPanel, TrustBadge } from './SuperTrustPanel'
import { SuperCompanionPanel, SuperMemoryPanel } from './SuperRulePanels'
import { SuperFactsLog } from './SuperFactsLog'
import { SuperRunTraceToggle } from './SuperRunTrace'
import { SuperFeedbackPanel } from './SuperFeedbackPanel'
import { SuperPlansOverview } from './SuperPlansOverview'
import { SuperRulePlanPanel } from './SuperRulePlanPanel'
import { requiredToolGapText, requiredToolGaps } from '../logic/decisionQueue'
import type { StudioNav } from './SuperConfigStudio'
import type { ChainSeed } from '../logic/chainComposer'

/** saveState.superAgent 的岛侧扩展（WP-6 autoPromote 不进 protocol 类型，随整体 saveState 落盘） */
type SuperSettingsExt = SuperAgentSettings & { autoPromote?: boolean }

type SuperSeg = 'decide' | 'work' | 'rules' | 'recent'
/** 规则行内可展开的岛侧面板（WP-5/6/13） */
type RulePanelKind = 'companion' | 'memory' | 'trust' | 'feedback' | 'plan'
/** 近况区子分段（WP-8 黑匣子走「日志」） */
type RecentSub = 'rounds' | 'timers' | 'log'

interface SuperTabProps {
  snap: SuperAgentSnapshot | null
  cfg: SuperAgentSettings
  onCfgChange: (cfg: SuperAgentSettings) => void
  /** 打开可视化编排工作台（读写 rules.json）；可指定落在哪个分组 */
  onOpenStudio: (nav?: StudioNav, seed?: ChainSeed) => void
  /** 诊断 → 修订：带着诊断建议进入该规则的 AI 修订态 */
  onAiRevise?: (rule: string, problem: string) => void
  /** WP-17：队列条「查看」跳转进来时聚焦的 ask 卡（短暂高亮） */
  focusCardId?: string | null
  onFocusCardDone?: () => void
  /** 岛面板当前是否可见：不可见时停掉流水线的全部无限动画（透明置顶窗口持续重绘会拖慢指针） */
  active: boolean
  /** 有全屏覆盖层（编排工作台/弹层）时禁用 1-9 拍板快捷键，避免误拍隐藏的卡 */
  keyboardBlocked?: boolean
}

const fmtAge = (createdAt: number, now: number): string => {
  if (!createdAt) return ''
  const s = Math.max(0, Math.floor((now - createdAt) / 1000))
  if (s < 60) return '刚来'
  const m = Math.floor(s / 60)
  if (m < 60) return `等了 ${m} 分钟`
  const h = Math.floor(m / 60)
  if (h < 24) return `等了 ${h} 小时 ${m % 60} 分`
  return `等了 ${Math.floor(h / 24)} 天`
}

const fmtTime = (ts: number | null): string => {
  if (!ts) return ''
  const d = new Date(ts)
  const today = new Date()
  const sameDay = d.toDateString() === today.toDateString()
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return sameDay ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`
}

const fmtTokens = (n: number | null): string =>
  n === null ? '—' : n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)

/** 复查倒计时：<1h "N 分钟后"；<24h "H 小时后"；更远给绝对时间 */
const fmtDue = (at: number, now: number): string => {
  const s = Math.floor((at - now) / 1000)
  if (s <= 0) return '即将到期'
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))} 分钟后`
  if (s < 86400) return `${Math.floor(s / 3600)} 小时后`
  return fmtTime(at)
}

const WORK_STATE_LABEL: Record<SuperWork['state'], string> = { queued: '排队', claimed: '执行中', unknown: '不确定' }
const OUTCOME_LABEL: Record<SuperHistoryItem['outcome'], string> = { done: '完成', nothing: '没事做', cancelled: '已取消' }
const OUTCOME_TONE: Record<SuperHistoryItem['outcome'], string> = { done: 'ok', nothing: 'mid', cancelled: 'bad' }

export function SuperTab({ snap, cfg, onCfgChange, onOpenStudio, onAiRevise, focusCardId, onFocusCardDone, active, keyboardBlocked }: SuperTabProps): React.JSX.Element {
  const [seg, setSeg] = useState<SuperSeg>('decide')
  const [busy, setBusy] = useState<Record<string, boolean>>({})
  const [armed, setArmed] = useState<Record<string, boolean>>({})
  const [freeText, setFreeText] = useState<Record<string, string>>({})
  const [toast, setToast] = useState<{ ok: boolean; text: string; at: number } | null>(null)
  const [whyOpen, setWhyOpen] = useState<Record<string, boolean>>({})
  const [whyCache, setWhyCache] = useState<Record<string, SuperWhyLine[] | undefined>>({})
  const [cfgOpen, setCfgOpen] = useState(false)
  // M3 规则行内面板（陪伴设置 / 操作偏好提炼 / 信任档位）：每规则同时最多开一个
  const [panel, setPanel] = useState<Record<string, RulePanelKind | undefined>>({})
  // WP-4 冻结：两步确认（Electron 无 confirm）——先 arm 再执行
  const [freezeArmed, setFreezeArmed] = useState(false)
  const [now, setNow] = useState(Date.now())
  // 规模适配：规则/轮次/卡片多了默认折叠（保留"最需要你"的在前），按段独立展开
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  // 历史分页：本地追加的更早轮次（快照推送不带这些页；按 id 去重）
  const [extraHistory, setExtraHistory] = useState<SuperHistoryItem[]>([])
  const [historyMoreBusy, setHistoryMoreBusy] = useState(false)
  // 每个中台的历史游标独立：一个到底不能让另一个提前失去翻页入口
  const [historyDoneBy, setHistoryDoneBy] = useState<Record<string, boolean>>({})
  const PAGE = 8
  // WP-14 requiredTools 横幅：工具能力矩阵惰性拉一次并缓存（分区挂载时；拉取失败=横幅不出现，如实不猜）
  const [capMatrix, setCapMatrix] = useState<SuperCapabilityMatrix | null>(null)
  useEffect(() => {
    let alive = true
    island.superCapabilities().then((r) => {
      if (alive && r?.ok && r.matrix) setCapMatrix(r.matrix)
    }).catch(() => { /* 矩阵取不到就不做 requiredTools 判断 */ })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30000)
    return () => clearInterval(t)
  }, [])
  // WP-17：队列条「查看」跳转进来 → 切到待拍板段、滚动聚焦目标卡并短暂高亮
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({})
  useEffect(() => {
    if (!focusCardId) return
    setSeg('decide')
    const t = setTimeout(() => {
      const el = cardRefs.current[focusCardId]
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      setTimeout(() => onFocusCardDone?.(), 1800)
    }, 120)
    return () => clearTimeout(t)
  }, [focusCardId, onFocusCardDone])
  // 数字键 1-9 快捷拍板第一张 ask 卡的对应选项（对标 Agents 的 Y/N）。
  // 输入框聚焦时不抢键；岛收起时不响应；busy/只读时不触发。
  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent): void => {
      if (keyboardBlocked) return
      const el = e.target as HTMLElement | null
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return
      if (e.key < '1' || e.key > '9' || e.metaKey || e.ctrlKey || e.altKey) return
      const snapCur = snapRef.current
      if (!snapCur?.providers.some((p) => p.keyConfigured)) return
      const first = snapCur.decisions.find((d) => d.kind === 'ask' && d.options.length > 0)
      if (!first || busyRef.current[first.id]) return
      const idx = Number(e.key) - 1
      if (idx >= first.options.length) return
      e.preventDefault()
      void runActionRef.current(first.id, () => island.superAnswer(first.provider, first.cardId, idx))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, keyboardBlocked])
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 4000)
    return () => clearTimeout(t)
  }, [toast])

  const provider = snap?.providers[0] || null
  // 多提供方：任一中台可拍板即视为可动作；任一在线流即"实时"
  const anyCanAct = !!snap?.providers.some((p) => p.keyConfigured)
  const anyLive = !!snap?.providers.some((p) => p.live)
  const anyConnected = !!snap?.providers.some((p) => p.connected)
  const askCount = snap?.decisions.filter((d) => d.kind === 'ask').length || 0

  const runAction = async (key: string, fn: () => Promise<{ ok: boolean; error?: string }>): Promise<void> => {
    setBusy((b) => ({ ...b, [key]: true }))
    try {
      const r = await fn()
      setToast(r.ok ? { ok: true, text: '已执行', at: Date.now() } : { ok: false, text: r.error || '执行失败', at: Date.now() })
    } catch (e) {
      setToast({ ok: false, text: String((e as Error)?.message || e).slice(0, 160), at: Date.now() })
    } finally {
      setBusy((b) => ({ ...b, [key]: false }))
      setArmed((a) => { const n = { ...a }; delete n[key]; return n })
    }
  }

  const toggleWhy = (h: SuperHistoryItem): void => {
    const open = !whyOpen[h.id]
    setWhyOpen((w) => ({ ...w, [h.id]: open }))
    // 按历史行自己的提供方查 why：多实例时不能用第一个（本机）实例兜底，否则会查到错误中台
    const target = snap?.providers.find((p) => p.id === h.provider)
    if (open && whyCache[h.id] === undefined && target) {
      setWhyCache((c) => ({ ...c, [h.id]: null as unknown as SuperWhyLine[] })) // 占位：加载中
      island.superWhy(target.id, h.runId).then((r) => {
        setWhyCache((c) => ({ ...c, [h.id]: r.ok ? (r.lines || []) : [] }))
      }).catch(() => setWhyCache((c) => ({ ...c, [h.id]: [] })))
    }
  }

  // 快捷键用的稳定引用（避免 effect 依赖整包状态反复重挂）
  const snapRef = useRef(snap)
  snapRef.current = snap
  const busyRef = useRef(busy)
  busyRef.current = busy
  const runActionRef = useRef(runAction)
  runActionRef.current = runAction

  const notSetUp = !provider?.connected && !cfg.enabled

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: SP.md - 2 }}>
      {/* 顶部：连接状态（多提供方时每个一枚）+ 视图切换 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {(snap?.providers.length ? snap.providers : [null]).map((p) => (
          <ConnectionChip key={p?.id || 'none'} provider={p} enabled={cfg.enabled} onConfigure={() => setCfgOpen((v) => !v)} />
        ))}
        <span style={{ flex: 1 }} />
        <Button sm icon={Settings2} variant="primary" onClick={() => onOpenStudio()} title="可视化编辑事件来源 / 规则回路 / Agent / 通道（写 rules.json，官方 check 校验）">可视化编排</Button>
        <Button sm icon={RefreshCw} disabled={busy.refresh} onClick={() => { setBusy((b) => ({ ...b, refresh: true })); island.superSnapshot().catch(() => {}).finally(() => setBusy((b) => ({ ...b, refresh: false }))) }}>刷新</Button>
        <FreezeButton
          frozen={!!snap?.freeze}
          freezeInfo={snap?.freeze || null}
          armed={freezeArmed}
          busy={!!busy.freeze}
          onToggleArm={() => setFreezeArmed((v) => !v)}
          onFreeze={() => { setFreezeArmed(false); runAction('freeze', () => island.superFreezeSet(true)) }}
          onThaw={() => { setFreezeArmed(false); runAction('freeze', () => island.superFreezeSet(false)) }}
        />
      </div>

      {/* 系统问题：规则文件写错 / 接单程序或通道离线 / 卡片投递失败（没问题时不占空间） */}
      <ProblemsBar problems={problemsOf(snap, capMatrix)} onUnrouted={seed => onOpenStudio('rules', seed)} />

      {/* 流水线可视化：真实实体的流动画面（常驻，不随分段切换） */}
      <SuperPipeline
        pipeline={snap?.pipeline || { sources: 0, rules: 0, pausedRules: 0, queued: 0, retrying: 0, running: 0, unknown: 0, doneToday: 0, nothingToday: 0, attention: 0, timers: 0 }}
        work={snap?.work || []}
        decisions={snap?.decisions || []}
        timers={snap?.timers || []}
        rules={snap?.rules || []}
        facts={snap?.facts || []}
        live={anyLive}
        demo={snap?.providers.some((p) => p.url === "demo://agent-autoloop")}
        animate={active}
        onJump={(stageKey) => {
          // 来源/规则属于「配置面」：打开编排对应分组（规则分段里没有来源信息，跳到那里是错的）
          if (stageKey === 'source') { onOpenStudio('sources'); return }
          if (stageKey === 'rule') { onOpenStudio('rules'); return }
          if (stageKey === 'report' || stageKey === 'timer') { setSeg('recent'); return }
          if (stageKey === 'queue' || stageKey === 'run') { setSeg('work'); return }
          setSeg('decide')
        }}
      />

      {toast && (
        <div style={{ padding: '7px 11px', borderRadius: R.md, background: toast.ok ? semBg(accent(), 0.14) : semBg(sem.danger, 0.14), color: toast.ok ? accentText(0.9) : sem.danger, fontSize: FS.small, lineHeight: 1.45, wordBreak: 'break-all' }}>
          {toast.text}
        </div>
      )}

      {/* 连接配置（未连上或点"配置"时展开；密钥随 save-state 落 DPAPI 加密的 config.json） */}
      {(cfgOpen || notSetUp) && (
        <>
          <ConfigCard cfg={cfg} onChange={onCfgChange} detected={provider?.hubDetected} discoveredUrl={!cfg.url.trim() ? provider?.url : null} caps={provider?.capabilities} onDone={() => setCfgOpen(false)} onOpenStudio={() => onOpenStudio()} />
          {/* WP-10 其他循环运行时：额外提供方（本机 autoloop 之外）的管理卡 */}
          <ProvidersCard providers={cfg.providers} statuses={snap?.providers || []} onChange={(list) => onCfgChange({ ...cfg, providers: list })} />
        </>
      )}

      {notSetUp && !provider?.hubDetected ? (
        <EmptyState
          icon={Zap}
          title="还没有接入后台循环"
          desc="循环分区监控的是「后台自己接活、拿不准才发卡片找你」的 Agent 中台（Agent Autoloop，本机常驻、不开端口）。装好后配一次本人密钥即可接入——任何命令行 Agent（Claude Code、Codex、DeepSeek Harness、任意 command）都能被它调度，在这里统一看到。"
          action={(
            <Button
              sm icon={Copy}
              onClick={() => {
                island.clipWriteText('irm https://raw.githubusercontent.com/KKKKhazix/agent-autoloop/main/install.ps1 | iex')
                setToast({ ok: true, text: '安装命令已复制：在 PowerShell 中粘贴执行（Node 24+）', at: Date.now() })
              }}
            >复制安装命令</Button>
          )}
        />
      ) : (
        <>
          {/* 视图切换（计数已在流水线节点上，这里只导航——避免重复信息与多余重绘） */}
          <Segmented<SuperSeg>
            options={[
              { key: 'decide', label: '待拍板' },
              { key: 'work', label: '进行中' },
              { key: 'rules', label: '规则' },
              { key: 'recent', label: '近况' }
            ]}
            value={seg}
            onChange={setSeg}
            style={{ alignSelf: 'flex-start' }}
          />

          {/* WP-15 夜间静默（默认关）：守夜场景 ask 卡只入队，不响铃不弹岛，次日早晨出战报 */}
          {seg === 'decide' && <NightQuietRow cfg={cfg} onCfgChange={onCfgChange} now={now} />}
          {/* WP-18 循环审批静默档（默认常规）：循环拉起的会话审批/计划卡只静默不打断，仍需人拍板 */}
          {seg === 'decide' && <LoopApprovalRow cfg={cfg} onCfgChange={onCfgChange} />}
          {/* §F.6 记忆回写节奏（默认关）：只提醒可提炼操作偏好，绝不自动跑 LLM */}
          {seg === 'decide' && <MemoryCadenceRow cfg={cfg} onCfgChange={onCfgChange} />}
          {seg === 'decide' && (snap?.decisions.length ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: SP.sm }}>
              {(expanded.decide ? snap.decisions : snap.decisions.slice(0, PAGE)).map((d) => (
                <DecisionCard key={d.id} d={d} now={now} busy={!!busy[d.id]} freeText={freeText[d.id] || ''} onFreeText={(v) => setFreeText((f) => ({ ...f, [d.id]: v }))}
                  onAnswer={(choice, textValue) => runAction(d.id, () => island.superAnswer(d.provider, d.cardId, choice, textValue))}
                  onResolve={() => runAction(d.id, () => island.superResolve(d.provider, d.cardId, '已在岛上处理'))}
                  rules={snap.rules}
                  innerRef={(el) => { cardRefs.current[d.id] = el }}
                  canAct={anyCanAct}
                  showHotkeys={d.id === (snap.decisions.find((x) => x.kind === 'ask' && x.options.length > 0)?.id)} />
              ))}
              <MoreRow total={snap.decisions.length} shown={PAGE} open={!!expanded.decide} label="张卡片" onToggle={() => setExpanded((e) => ({ ...e, decide: !e.decide }))} />
            </div>
          ) : (
            <EmptyState icon={Check} title="没有等你拍板的事" desc={provider?.connected ? '后台循环安静运行中——需要你决定时会推卡片到这里。' : (provider?.detail || '未连接')} />
          ))}

          {seg === 'work' && (snap?.work.length ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: SP.sm - 2 }}>
              {(expanded.work ? snap.work : snap.work.slice(0, PAGE)).map((w) => (
                <WorkRow key={w.id} w={w} armed={!!armed[w.id]} busy={!!busy[w.id]} canAct={anyCanAct}
                  onToggleArm={() => setArmed((a) => ({ ...a, [w.id]: !a[w.id] }))}
                  onStop={() => runAction(w.id, () => island.superStopRun(w.provider, w.runId))} />
              ))}
              <MoreRow total={snap.work.length} shown={PAGE} open={!!expanded.work} label="轮在跑" onToggle={() => setExpanded((e) => ({ ...e, work: !e.work }))} />
            </div>
          ) : (
            <EmptyState icon={Hourglass} title="没有进行中的轮次" desc="事件到达或定时到点后，规则会领活开跑。" />
          ))}

          {seg === 'rules' && (snap?.rules.length ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: SP.sm - 2 }}>
              {/* WP-7 健康组合条：规则分段头部一行汇总 + 点击展开问题清单 */}
              <HealthSummary rules={snap.rules} />
              {(expanded.rules ? snap.rules : snap.rules.slice(0, PAGE)).map((r) => {
                const key = `${r.provider}:${r.name}`
                return (
                  <RuleRow key={key} r={r} armed={!!armed[key]} busy={!!busy[key]} canAct={anyCanAct}
                    onToggleArm={() => setArmed((a) => ({ ...a, [key]: !a[key] }))}
                    onAction={(action) => runAction(key, () => island.superRuleAction(r.provider, r.name, action))}
                    replayArmed={!!armed[`replay:${key}`]}
                    onToggleReplayArm={() => setArmed((a) => ({ ...a, [`replay:${key}`]: !a[`replay:${key}`] }))}
                    onReplay={() => runAction(`replay:${key}`, () => {
                      // since = 那次暂停的起点（ISO 带时区；中台要求）
                      const since = r.pausedSince ? new Date(r.pausedSince).toISOString() : ''
                      return island.superRuleReplay(r.provider, r.name, since)
                    })}
                    autoPromote={(cfg as SuperSettingsExt).autoPromote === true}
                    onAutoPromoteChange={(v) => onCfgChange({ ...cfg, autoPromote: v } as SuperAgentSettings)}
                    openPanel={panel[key] || null}
                    onOpenPanel={(p) => setPanel((s) => ({ ...s, [key]: s[key] === p ? undefined : p }))}
                    onAiRevise={onAiRevise}
                    onClosePanel={() => setPanel((s) => ({ ...s, [key]: undefined }))}
                    rules={snap.rules.map((x) => x.name)} />
                )
              })}
              <MoreRow total={snap.rules.length} shown={PAGE} open={!!expanded.rules} label="条规则" onToggle={() => setExpanded((e) => ({ ...e, rules: !e.rules }))} />
              {/* elsewhere：托管在别处的定时任务（中台不启动它们，只列出；有 cwd 的也能回问） */}
              {(snap.elsewhere?.length || 0) > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5, paddingTop: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ ...text.overline(), color: ink(3) }}>别处定时任务</span>
                    <span style={{ flex: 1, height: 0.5, background: hairline(0.07) }} />
                  </div>
                  {snap.elsewhere!.map((e) => (
                    <div key={e.name} title={`${e.where || ''}`} style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '3px 2px', opacity: 0.8 }}>
                      <Ico.clock size={10} strokeWidth={2} style={{ color: ink(4), flex: 'none' }} />
                      <span style={{ fontSize: 9.5, fontWeight: 600, color: ink(2) }}>{e.name}</span>
                      <span style={{ ...text.mono(8.5), color: ink(4) }}>{e.every || e.cron}</span>
                      <span style={{ marginLeft: 'auto', ...text.faint(), fontSize: 8.5 }}>{e.next ? `下次 ${fmtTime(e.next)}` : ''}</span>
                    </div>
                  ))}
                </div>
              )}
              {/* L3：计划库总览（规则 → 当前计划版本绑定；审阅入口在 AI 编排计划库） */}
              <SuperPlansOverview />
              {/* WP-7 本周回顾：岛侧 rule-days 周桶，每规则一行（折叠小块，8+展开） */}
              <WeeklyReview />
            </div>
          ) : (
            <EmptyState icon={Zap} title="当前未显示规则" desc="可视化编排读取本机规则文件；若还没有规则，可从仅手动的链路开始。" action={<Button sm variant="tinted" onClick={() => onOpenStudio('rules')}>打开规则编排</Button>} />
          ))}

          {seg === 'recent' && (
            <RecentSection
            snap={snap}
            now={now}
            whyOpen={whyOpen}
            whyCache={whyCache}
            onToggleWhy={toggleWhy}
            extraHistory={extraHistory}
            historyMoreBusy={historyMoreBusy}
            historyMoreDone={!!snap?.providers.length && snap.providers.every((provider) => historyDoneBy[provider.id])}
            onAiRevise={onAiRevise}
            onHistoryMore={() => {
              // 选第一个还有更早历史的中台；某个中台返回 nextBefore=null 只标记它自己到底
              const p = snap?.providers.find((provider) => !historyDoneBy[provider.id])
              if (!p) return
              setHistoryMoreBusy(true)
              island.superHistoryMore(p.id).then((r) => {
                if (r.ok && r.items) {
                  setExtraHistory((prev) => {
                    const seen = new Set(prev.map((x) => x.id))
                    return [...prev, ...r.items!.filter((x) => !seen.has(x.id))]
                  })
                  if (r.nextBefore === null) setHistoryDoneBy((prev) => ({ ...prev, [p.id]: true }))
                } else if (!r.ok) {
                  setToast({ ok: false, text: r.error || '加载历史失败', at: Date.now() })
                }
              }).catch(() => setToast({ ok: false, text: '加载历史失败', at: Date.now() }))
                .finally(() => setHistoryMoreBusy(false))
            }}
          />
          )}
        </>
      )}
    </div>
  )
}

/* ---------------- 会话深链：http(s) 直接开；claude:// 等自定义协议只复制（不让卡片数据触发协议处理器） ---------------- */

function LinkChip({ link, session, label = '会话' }: { link: string | null; session?: string | null; label?: string }): React.JSX.Element | null {
  const [copied, setCopied] = useState(false)
  if (!link) return null
  if (/^https?:\/\//i.test(link)) {
    return <Button sm variant="ghost" icon={ExternalLink} title={session ? `会话 ${session}` : link} onClick={() => island.openExternal(link)}>{label}</Button>
  }
  const scheme = `${link.split(':')[0]}://`
  return (
    <button
      type="button"
      title={`${link}\n（自定义协议不自动打开，点击复制后自行运行）`}
      onClick={() => {
        island.clipWriteText(link)
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
      }}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 8px', borderRadius: R.sm,
        border: 0, fontFamily: 'inherit', cursor: 'pointer', flex: 'none',
        background: fill(1), color: copied ? accentText(0.9) : ink(3), fontSize: 9.5, fontWeight: 600
      }}
    >
      <Copy size={9} strokeWidth={2} />{copied ? '已复制' : scheme}
    </button>
  )
}

/* ---------------- 连接状态胶囊 ---------------- */

/** 系统问题聚合（对标 dsh 面板"面板先答系统健康吗"）：只有真实问题才占空间 */
interface SystemProblem { tone: 'danger' | 'warn'; title: string; detail: string; unrouted?: SuperAgentSnapshot['unrouted'] }

/**
 * WP-9 遗留：事件链熔断启发式。上游 autoloop 在事件链超过 8 层时只发一张 notice 通知卡片，
 * /v1/state 没有结构化熔断字段（已核实）——岛侧只能对**上游固定系统通知签名**做匹配：
 * kind='notice' 且卡片段落含「超过 8 层」。这是对固定签名的匹配，不是对任意卡片文本的通用解析；
 * 上游给出结构化字段后应删除本启发式。函数放在 problemsOf 之外，是因为注入不变式门禁
 * （scripts/test-super-injection.ts 不变式 3）钉住"problemsOf 不消费 decisions[].text"——
 * 此处是唯一的有注释背书的例外（测试文件内有对应例外说明），扫描范围（problemsOf..ProblemsBar）不含本函数。
 */
function hopsFuseProblems(snap: SuperAgentSnapshot): SystemProblem[] {
  const fused = snap.decisions.filter((c) => c.kind === 'notice' && c.text.includes('超过 8 层'))
  if (fused.length === 0) return []
  return [{ tone: 'warn', title: '事件链熔断：上游超过 8 层，最新事件未派发', detail: fused.map((c) => `「${c.title || '系统通知'}」`).join(' ') }]
}

function problemsOf(snap: SuperAgentSnapshot | null, capMatrix?: SuperCapabilityMatrix | null): SystemProblem[] {
  if (!snap) return []
  const out: SystemProblem[] = []
  for (const p of snap.providers) {
    if (p.hubDetected && !p.connected && p.detail) out.push({ tone: 'warn', title: `${p.label} 未连接`, detail: p.detail })
  }
  for (const c of snap.components) {
    if (c.online === false) out.push({ tone: 'warn', title: `${c.kind === 'agent' ? '接单程序' : c.kind === 'channel' ? '通道' : '来源'}「${c.name}」离线`, detail: c.detail || '心跳已超过 2 分钟' })
  }
  const failed = snap.decisions.filter((d) => d.deliveryFailed)
  if (failed.length > 0) {
    out.push({
      tone: 'danger',
      title: `${failed.length} 张卡片投递失败${failed.some((d) => d.deliveryFailed?.givenUp) ? '（含已放弃）' : ''}`,
      detail: failed.map((d) => `「${d.title}」${d.deliveryFailed?.error || ''}`).join('\n')
    })
  }
  if (snap.unrouted?.length) out.push({ tone: 'warn', title: `最近 ${snap.unrouted.length} 条事件无人接手`, detail: '按来源和类型建立规则。历史事件不会因此重发。', unrouted: snap.unrouted })
  // WP-4：冻结（budget 熔断 = 危险横幅；manual 给 warn 让用户随时想起去解冻）
  if (snap.freeze?.frozen) {
    out.push(snap.freeze.source === 'budget'
      ? { tone: 'danger', title: '预算熔断', detail: `${snap.freeze.reason || '预算达到阈值'}；本岛已确认暂停 ${snap.freeze.rules.length} 条。恢复需人工操作。` }
      : { tone: 'warn', title: '循环已手动冻结', detail: `暂停了 ${snap.freeze.rules.length} 条规则${snap.freeze.reason ? `：${snap.freeze.reason}` : ''}` })
  }
  // WP-4 系统警示（预算 missing 失效 / 重试风暴 / WP-7 D 级恶化沿 / WP-6 autoPromote 晋升告知）
  for (const w of snap.warnings || []) {
    out.push({ tone: w.tone, title: w.text, detail: '' })
  }
  // WP-2：验证未过的轮次进横幅（最多 3 条，够指路即可）
  const verifyFailed = (snap.history || []).filter((h) => h.evidence?.state === 'fail').slice(0, 3)
  for (const h of verifyFailed) {
    const bad = h.evidence?.commands?.find((c) => c.exitCode !== 0)
    out.push({ tone: 'danger', title: `验证未过 · ${h.rule}`, detail: bad ? `${bad.command} 退出码 ${bad.exitCode}${bad.outputTail ? `：${bad.outputTail.slice(0, 160)}` : ''}` : (h.evidence?.reason || '') })
  }
  // WP-14：规则 requiredTools 列了工具族而执行 Agent 矩阵列 ok=false（矩阵缺失/无该行/无该列都不猜）
  for (const gap of requiredToolGaps({ rules: snap.rules, matrix: capMatrix })) {
    out.push({ tone: 'warn', title: requiredToolGapText(gap), detail: `执行 Agent「${gap.agentLabel}」在工具矩阵中该列为未配置；实况可在可视化编排 → 工具矩阵扫描或人工标注` })
  }
  // WP-9 遗留：hops 熔断启发式（对上游固定系统通知签名的匹配，见 hopsFuseProblems 注释）
  out.push(...hopsFuseProblems(snap))
  return out
}

function ProblemsBar({ problems, onUnrouted }: { problems: SystemProblem[]; onUnrouted: (seed: ChainSeed) => void }): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  const [limit, setLimit] = useState(8)
  if (problems.length === 0) return null
  const danger = problems.some((p) => p.tone === 'danger')
  return (
    <div style={{
      borderRadius: R.md, border: `0.5px solid ${semBg(danger ? sem.danger : sem.warn, 0.3)}`,
      background: semBg(danger ? sem.danger : sem.warn, 0.1), overflow: 'hidden'
    }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        style={{
          width: '100%', display: 'flex', alignItems: 'center', gap: 7, padding: '6px 10px',
          border: 0, background: 'transparent', fontFamily: 'inherit', cursor: 'pointer', textAlign: 'left'
        }}
      >
        <Ico.approval size={11} strokeWidth={2.2} style={{ color: danger ? sem.danger : sem.warn, flex: 'none' }} />
        <span style={{ fontSize: 10, fontWeight: 700, color: ink(1) }}>系统问题 · {problems.length}</span>
        <span style={{ flex: 1, minWidth: 0, fontSize: 9.5, color: ink(3), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {problems[0].title}
        </span>
        {open ? <Ico.collapse size={11} strokeWidth={2} /> : <Ico.expand size={11} strokeWidth={2} />}
      </button>
      {open && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '0 10px 8px' }}>
          {problems.map((p, i) => (
            <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
              <span style={{ width: 4, height: 4, borderRadius: 999, marginTop: 5, flex: 'none', background: p.tone === 'danger' ? sem.danger : sem.warn }} />
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 9.5, color: ink(1), fontWeight: 650 }}>{p.title}</div>
                {p.detail && <div style={{ fontSize: 9, color: ink(3), lineHeight: 1.45, wordBreak: 'break-word' }}>{p.detail}</div>}
                {p.unrouted?.slice(0, limit).map(event => (
                  <div key={`${event.provider || 'autoloop'}:${event.id}`} data-unrouted-event style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                    <span style={{ ...text.mono(), color: ink(2) }}>{event.source} · {event.type}</span>
                    {event.provider && event.provider !== 'autoloop'
                      ? <span style={{ ...text.faint(), fontSize: 8.5 }}>来自 {event.provider}；本机不能替它建规则</span>
                      : <Button sm onClick={() => onUnrouted({ source: event.source, type: event.type })}>建规则接住它</Button>}
                  </div>
                ))}
                {!!p.unrouted && p.unrouted.length > limit && <Button sm variant="ghost" onClick={() => setLimit(limit + 8)}>再看 8 条事件</Button>}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** 规模适配：列表超过一页时的"还有 N 条 / 收起"行（超过一页才渲染） */
/** 规模适配：列表超过一页时的"还有 N 条 / 收起"行（超过一页才渲染） */
function MoreRow({ total, shown, open, label, onToggle }: { total: number; shown: number; open: boolean; label: string; onToggle: () => void }): React.JSX.Element | null {
  if (total <= shown) return null
  return (
    <button
      type="button"
      onClick={onToggle}
      style={{
        border: 0, background: 'transparent', color: ink(3), fontSize: 9.5, fontWeight: 600,
        textAlign: 'left', cursor: 'pointer', padding: '4px 2px', fontFamily: 'inherit'
      }}
    >
      {open ? `收起（已显示全部 ${total} ${label}）` : `还有 ${total - shown} ${label} · 展开全部`}
    </button>
  )
}

function ConnectionChip({ provider, enabled, onConfigure }: { provider: SuperAgentSnapshot['providers'][number] | null; enabled: boolean; onConfigure: () => void }): React.JSX.Element {
    const connected = provider?.connected
    const stale = connected && provider?.stale === true
    const gap = connected && provider?.gap === true
    const tone = connected ? (stale || gap ? sem.warn : accent()) : provider?.hubDetected || enabled ? sem.warn : ink(4)
    const label = connected
      ? (stale ? '循环在线 · 数据延迟' : gap ? '循环在线 · 事实流缺口' : '循环在线')
      : provider?.hubDetected || enabled ? '循环未连上' : '未接入'
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '3px 10px', borderRadius: R.pill, background: connected ? semBg(accent(), 0.14) : fill(2), flex: 'none' }}>
        <span style={{ width: 6, height: 6, borderRadius: 999, background: tone, boxShadow: connected ? `0 0 5px ${tone}` : undefined }} />
        <span style={{ fontSize: 10.5, fontWeight: 700, color: connected ? accentText(0.9) : ink(2) }}>{label}</span>
        {connected && provider?.live && (
          <span title="SSE 增量流在线：卡片与轮次变更秒级到达" style={{ fontSize: 9, fontWeight: 700, padding: '1px 6px', borderRadius: R.sm, background: semBg(accent(), 0.18), color: accentText(0.9) }}>实时</span>
        )}
      </div>
      {provider?.detail && <span title={provider.detail} style={{ ...text.faint(), fontSize: 9.5, maxWidth: 190, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{provider.detail}</span>}
      {provider?.updatedAt && !connected && <span style={{ ...text.faint(), fontSize: 9.5 }}>数据截至 {fmtTime(provider.updatedAt)}</span>}
      <Button sm variant="ghost" onClick={onConfigure} title="只配置中台连接（地址与本人密钥）">连接</Button>
    </div>
  )
}

/* ---------------- 连接配置卡 ---------------- */

function ConfigCard({ cfg, onChange, detected, discoveredUrl, caps, onDone, onOpenStudio }: { cfg: SuperAgentSettings; onChange: (c: SuperAgentSettings) => void; detected?: boolean; discoveredUrl?: string | null; caps?: SuperProviderCapabilities; onDone: () => void; onOpenStudio: () => void }): React.JSX.Element {
  return (
    <div style={{ ...surface.card(), padding: SP.md, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ ...text.subtitle(), fontSize: FS.body }}>连接中台</span>
        {detected && <span style={{ fontSize: 9.5, padding: '2px 7px', borderRadius: R.sm, background: semBg(accent(), 0.14), color: accentText(0.9), fontWeight: 600 }}>已检测到本机中台</span>}
        <span style={{ flex: 1 }} />
        <Switch on={cfg.enabled} onChange={(on) => onChange({ ...cfg, enabled: on })} label={cfg.enabled ? '监控中' : '已停用'} />
      </div>
      <div style={{ ...text.faint(), fontSize: 10, lineHeight: 1.5 }}>
        地址留空 = 自动发现本机中台（~/.agent-autoloop/config.json）。本人密钥在本机执行 <code style={text.mono(9.5)}>agent-autoloop key new owner island</code> 生成后粘贴到下面（<code style={text.mono(9.5)}>key list</code> 可查已有密钥）；中台在别的机器上时填它的局域网地址。配好后建议关掉 autoloop 自己的桌面通知通道，由岛统一提醒，避免双响。
      </div>
      {discoveredUrl && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 9.5, color: accentText(0.85) }}>
          <span style={{ width: 4, height: 4, borderRadius: 999, background: accent(), flex: 'none' }} />
          自动发现：<span style={text.mono(9.5)}>{discoveredUrl}</span>
        </div>
      )}
      {caps && (
        <div style={{ ...text.faint(), fontSize: 9, lineHeight: 1.55 }}>
          执行器能力：{caps.answer ? '拍板' : '只读'}
          {caps.ruleAction ? ' · 规则动作' : ''}
          {caps.why ? ' · why' : ''}
          {caps.verify ? ' · 本机验证' : ''}
          {caps.freeze ? ' · 冻结' : ''}
          {caps.budget ? ' · 预算' : ''}
          <span style={{ color: caps.checkpoint ? ink(3) : sem.warn }}>{caps.checkpoint ? ' · 节点检查点' : ' · 无节点检查点'}</span>
          <span style={{ color: caps.handoff ? ink(3) : sem.warn }}>{caps.handoff ? ' · 多 Agent 交接' : ' · 无多 Agent 交接'}</span>
          <span style={{ color: ink(4) }}>（由执行器声明；不支持的能力不会出现在可保存计划里）</span>
        </div>
      )}
      <Input value={cfg.url} onChange={(v) => onChange({ ...cfg, url: v })} placeholder="中台地址（留空自动发现，如 http://127.0.0.1:37890）" icon={Link2} />
      <Input value={cfg.ownerKey} onChange={(v) => onChange({ ...cfg, ownerKey: v })} placeholder="本人密钥（owner key，留空则只读、无法拍板）" type="password" />
      {/* 轮询间隔：SSE 流在线时自动退为兜底节奏，这里调的是兜底频率 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ ...text.overline(), color: ink(3), flex: 'none' }}>轮询间隔</span>
        <div style={{ display: 'inline-flex', padding: 2, gap: 2, borderRadius: R.md, ...surface.inset() }}>
          {[5, 15, 30, 60].map((sec) => {
            const on = (cfg.pollMs || 15) === sec
            return (
              <button
                key={sec}
                type="button"
                onClick={() => onChange({ ...cfg, pollMs: sec })}
                style={{
                  border: 0, borderRadius: R.sm - 1, padding: '3px 10px', fontFamily: 'inherit', cursor: 'pointer',
                  background: on ? fill(4) : 'transparent', color: on ? ink(1) : ink(3),
                  fontSize: 10, fontWeight: on ? 700 : 500, fontVariantNumeric: 'tabular-nums'
                }}
              >{sec}s</button>
            )
          })}
        </div>
        <span style={{ ...text.faint(), fontSize: 9 }}>实时流在线时自动降频为兜底</span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Button sm icon={Settings2} variant="tinted" onClick={onOpenStudio}>打开可视化编排</Button>
        <span style={{ ...text.faint(), fontSize: 9, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>规则 / Agent / 事件来源 / 通道</span>
        <span style={{ flex: 1 }} />
        <Button sm variant="primary" onClick={onDone}>收起</Button>
      </div>
      <BudgetEditor budget={cfg.budget} onChange={(b) => onChange({ ...cfg, budget: b })} tripped={cfg.budget?.tripped} />
    </div>
  )
}

/* ---------------- WP-10 其他循环运行时（额外提供方）：监控 + 拍板 + 规则暂停/恢复 ---------------- */

function ProvidersCard({ providers, statuses, onChange }: { providers: SuperAgentSettings['providers']; statuses: SuperAgentSnapshot['providers']; onChange: (list: NonNullable<SuperAgentSettings['providers']>) => void }): React.JSX.Element {
  const list = providers || []
  const [adding, setAdding] = useState(false)
  // 删除两步确认（Electron 无 confirm）：先 arm 再执行
  const [armed, setArmed] = useState<Record<string, boolean>>({})
  const [draft, setDraft] = useState({ label: '', url: '', key: '', pollMs: 15 })
  const draftId = slugifyProviderId(draft.label || draft.url)
  const draftConflict = !draftId || draftId === 'autoloop' || list.some((p) => p.id === draftId)
  const canAdd = !!draft.url.trim() && !!draftId && !draftConflict && list.length < MAX_EXTRA_PROVIDERS

  const addProvider = (): void => {
    if (!canAdd) return
    onChange([...list, { id: draftId, label: draft.label.trim() || draftId, url: draft.url.trim(), key: draft.key, pollMs: draft.pollMs }])
    setDraft({ label: '', url: '', key: '', pollMs: 15 })
    setAdding(false)
  }

  const removeProvider = (id: string): void => {
    onChange(list.filter((p) => p.id !== id))
    setArmed((a) => { const n = { ...a }; delete n[id]; return n })
  }

  return (
    <div style={{ ...surface.card(), padding: SP.md, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ ...text.subtitle(), fontSize: FS.body }}>其他循环运行时</span>
        <span style={{ ...text.faint(), fontSize: 9.5 }}>{list.length}/{MAX_EXTRA_PROVIDERS}</span>
        <span style={{ flex: 1 }} />
        {list.length < MAX_EXTRA_PROVIDERS && <Button sm icon={Plus} variant="ghost" onClick={() => setAdding((v) => !v)}>{adding ? '收起' : '添加'}</Button>}
      </div>
      <div style={{ ...text.faint(), fontSize: 10, lineHeight: 1.5 }}>
        跑在别的机器上的循环中台（agent-autoloop）可以并排接入：卡片、轮次与规则会一起展示，拍板与规则暂停/恢复直达对应实例。
        能力边界：<span style={{ color: ink(2) }}>验证门、冻结与预算熔断仅作用于本机中台</span>；远程实例不读写本机规则文件，也不做本机 CLI 兜底。
      </div>
      {list.map((p) => {
        const st = statuses.find((s) => s.id === p.id)
        const connected = !!st?.connected
        return (
          <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: R.md, background: fill(1) }}>
            <span title={st?.detail || (connected ? '已连上' : '未连上')} style={{ width: 6, height: 6, borderRadius: 999, flex: 'none', background: connected ? accent() : sem.warn, boxShadow: connected ? `0 0 5px ${accent()}` : undefined }} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: 1 }}>
              <span style={{ fontSize: 11, fontWeight: 600, color: ink(1), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.label}</span>
              <span style={{ ...text.mono(9.5), color: ink(3), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.url} · {p.pollMs}s{p.key ? '' : ' · 未配密钥（只读）'}</span>
              {st?.capabilities && (
                <span style={{ ...text.faint(), fontSize: 8.5 }}>
                  能力：{st.capabilities.answer ? '拍板' : '只读'}
                  {st.capabilities.ruleAction ? ' · 规则动作' : ''}
                  {st.capabilities.why ? ' · why' : ''}
                  {st.capabilities.verify ? ' · 本机验证' : ''}
                  {st.capabilities.freeze ? ' · 冻结' : ''}
                  {st.capabilities.budget ? ' · 预算' : ''}
                  {st.capabilities.checkpoint ? ' · 节点检查点' : ' · 无节点检查点'}
                  {st.capabilities.handoff ? ' · 多 Agent 交接' : ' · 无多 Agent 交接'}
                </span>
              )}
            </div>
            <span style={{ fontSize: 9.5, fontWeight: 700, padding: '2px 8px', borderRadius: R.sm, flex: 'none', background: connected ? semBg(accent(), 0.14) : fill(2), color: connected ? accentText(0.9) : ink(3) }}>{connected ? '在线' : '未连上'}</span>
            {armed[p.id] ? (
              <>
                <Button sm variant="danger" onClick={() => removeProvider(p.id)}>确认删除</Button>
                <Button sm variant="ghost" onClick={() => setArmed((a) => ({ ...a, [p.id]: false }))}>取消</Button>
              </>
            ) : (
              <Button sm icon={Trash2} variant="ghost" title="移除这个运行时（不影响本机中台）" onClick={() => setArmed((a) => ({ ...a, [p.id]: true }))}>删除</Button>
            )}
          </div>
        )
      })}
      {adding && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '9px 10px', borderRadius: R.md, background: fill(1) }}>
          <Input value={draft.label} onChange={(v) => setDraft((d) => ({ ...d, label: v }))} placeholder="名称（如 办公室主机；id 自动生成）" />
          {draftId && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 9.5, color: draftConflict ? sem.danger : accentText(0.85) }}>
              <span style={{ width: 4, height: 4, borderRadius: 999, background: draftConflict ? sem.danger : accent(), flex: 'none' }} />
              id：<span style={text.mono(9.5)}>{draftId}</span>
              {draftId === 'autoloop' && '（autoloop 是本机中台的保留 id）'}
              {draftId !== 'autoloop' && list.some((p) => p.id === draftId) && '（已存在同名 id）'}
            </div>
          )}
          <Input value={draft.url} onChange={(v) => setDraft((d) => ({ ...d, url: v }))} placeholder="中台地址（必填，如 http://192.168.1.20:37890）" icon={Link2} />
          <Input value={draft.key} onChange={(v) => setDraft((d) => ({ ...d, key: v }))} placeholder="本人密钥（owner key，留空则只读、无法拍板）" type="password" />
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ ...text.overline(), color: ink(3), flex: 'none' }}>轮询间隔</span>
            <div style={{ display: 'inline-flex', padding: 2, gap: 2, borderRadius: R.md, ...surface.inset() }}>
              {[5, 15, 30, 60].map((sec) => {
                const on = draft.pollMs === sec
                return (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => setDraft((d) => ({ ...d, pollMs: sec }))}
                    style={{
                      border: 0, borderRadius: R.sm - 1, padding: '3px 10px', fontFamily: 'inherit', cursor: 'pointer',
                      background: on ? fill(4) : 'transparent', color: on ? ink(1) : ink(3),
                      fontSize: 10, fontWeight: on ? 700 : 500, fontVariantNumeric: 'tabular-nums'
                    }}
                  >{sec}s</button>
                )
              })}
            </div>
            <span style={{ flex: 1 }} />
            <Button sm variant="primary" disabled={!canAdd} onClick={addProvider}>接入</Button>
          </div>
        </div>
      )}
    </div>
  )
}

/* ---------------- WP-4 预算熔断编辑器（cost 阈值仅在 missingCost===0 时硬熔断；missing 语义见横幅） ---------------- */

function BudgetEditor({ budget, onChange, tripped }: { budget?: SuperBudget; onChange: (b: SuperBudget) => void; tripped?: SuperBudget['tripped'] }): React.JSX.Element {
  const b: SuperBudget = budget || { enabled: false }
  const num = (v: number | undefined, ph: string, onNum: (n: number | undefined) => void): React.JSX.Element => (
    <Input
      value={v != null ? String(v) : ''}
      onChange={(raw) => {
        const t = raw.trim()
        onNum(t && Number.isFinite(Number(t)) && Number(t) > 0 ? Number(t) : undefined)
      }}
      placeholder={ph}
    />
  )
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '9px 10px', borderRadius: R.md, background: fill(1) }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ ...text.subtitle(), fontSize: FS.small }}>预算熔断</span>
        <span style={{ flex: 1 }} />
        <Switch on={b.enabled} onChange={(on) => onChange({ ...b, enabled: on })} label={b.enabled ? '已启用' : '未启用'} />
      </div>
      <div style={{ ...text.faint(), fontSize: 9, lineHeight: 1.5 }}>
        达到阈值自动冻结全部规则（只暂停不恢复，解冻需人工）。费用阈值仅在全部轮次都上报费用时硬熔断；
        有未上报轮时按 tokens 阈值判断，若 tokens 也未上报会横幅明示「熔断可能失效」。「近 7 天」是滚动 7×24h。
      </div>
      {tripped && (
        <div style={{ fontSize: 9.5, fontWeight: 650, color: sem.danger, padding: '4px 8px', borderRadius: R.sm, background: semBg(sem.danger, 0.12) }}>
          最近熔断：{tripped.window === 'week' ? '近 7 天' : '今天'}{tripped.kind === 'cost' ? `费用 $${tripped.value.toFixed(2)}` : `tokens ${tripped.value}`}（{fmtTime(tripped.at)}）
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <BudgetField label="今天费用上限 $">
          {num(b.dailyCostUsd, '如 0.50', (n) => onChange({ ...b, dailyCostUsd: n }))}
        </BudgetField>
        <BudgetField label="今天 tokens 上限">
          {num(b.dailyTokens, '如 500000', (n) => onChange({ ...b, dailyTokens: n }))}
        </BudgetField>
        <BudgetField label="近 7 天费用上限 $">
          {num(b.weekCostUsd, '如 3.00', (n) => onChange({ ...b, weekCostUsd: n }))}
        </BudgetField>
        <BudgetField label="近 7 天 tokens 上限">
          {num(b.weekTokens, '如 3000000', (n) => onChange({ ...b, weekTokens: n }))}
        </BudgetField>
      </div>
    </div>
  )
}

function BudgetField({ label, children }: { label: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
      <span style={{ ...text.overline(), color: ink(3) }}>{label}</span>
      {children}
    </label>
  )
}

/* ---------------- 待拍板卡片 ---------------- */

function DecisionCard({ d, now, busy, freeText, onFreeText, onAnswer, onResolve, canAct, showHotkeys, rules, innerRef }: {
  d: SuperDecision
  now: number
  busy: boolean
  freeText: string
  onFreeText: (v: string) => void
  onAnswer: (choice?: number, text?: string) => void
  onResolve: () => void
  canAct: boolean
  /** 第一张 ask 卡：显示数字键快捷提示（对标 Agents 的 Y/N 提示） */
  showHotkeys?: boolean
  /** WP-3 知情同意卡：规则元数据（执行画像行） */
  rules?: SuperRule[]
  /** WP-17：队列条跳转聚焦用 ref */
  innerRef?: (el: HTMLDivElement | null) => void
}): React.JSX.Element {
  const isAsk = d.kind === 'ask' && d.options.length > 0
  const age = fmtAge(d.createdAt, now)
  // 老龄升级：挂起超过 30 分钟的 ask 卡片提升边框与标题警示（该占的注意力要占到）
  const stale = isAsk && d.createdAt > 0 && now - d.createdAt > 30 * 60 * 1000
  return (
    <motion.div
      ref={(el) => { innerRef?.(el as HTMLDivElement | null) }}
      variants={fadeScaleIn}
      initial={false}
      animate="animate"
      style={{
        display: 'flex', flexDirection: 'column', gap: 8,
        padding: `${SP.md}px ${SP.md + 1}px`,
        ...surface.card(),
        ...(isAsk || d.kind === 'ask'
          ? {
              background: `linear-gradient(90deg, ${semBg(sem.warn, 0.62)} 0 3px, ${fill(2)} 3px)`,
              border: `0.5px solid ${semBg(sem.warn, stale ? 0.45 : 0.26)}`,
              ...(stale ? { boxShadow: `0 10px 28px -16px ${semBg(sem.warn, 0.35)}` } : {})
            }
          : {})
      }}
    >
      {/* 头部：标题 + 来源规则 + 年龄。老龄警示靠边框与年龄胶囊底色传达，
          文字一律 ink 系——琥珀字在浅色主题（control-center）下对比度会崩（对比度审计实测 1.08:1）。 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
        <span style={{ ...text.subtitle(), fontSize: FS.body, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.title}</span>
        {d.rule && <span style={{ ...text.mono(9.5), background: fill(1), padding: '1px 7px', borderRadius: R.sm, maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 'none' }}>{d.rule}</span>}
        {age && (
          <span style={{
            display: 'inline-flex', alignItems: 'center', gap: 3, flex: 'none',
            padding: '1.5px 7px', borderRadius: R.sm,
            background: stale ? semBg(sem.warn, 0.22) : fill(1),
            color: ink(stale ? 1 : 3),
            fontSize: 9.5, fontWeight: stale ? 700 : 500, fontVariantNumeric: 'tabular-nums'
          }}>
            <Clock size={10} strokeWidth={2} />{age}
          </span>
        )}
      </div>
      {/* WP-3 执行画像：权限档位 · cwd · 本轮实时改动数（数据缺失逐项静默省略；纯展示无 IPC） */}
      <ConsentRow d={d} rules={rules} />
      {/* 正文：不可信输入，按纯文本渲染 */}
      {d.text && (
        <div style={{ color: ink(1), fontSize: FS.small, lineHeight: 1.55, whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 150, overflowY: 'auto' }}>{d.text}</div>
      )}
      {/* M4 雷达闭环：正文里的「LPTM-<id>｜<标题>｜<摘要>」清单行 → 结构化需求标（纯文本 Chip） */}
      {d.text && <SummaryRequirementChips summary={d.text} />}
      {d.about && <div style={{ ...text.faint(), fontSize: 9.5, lineHeight: 1.5 }}>接着做：{d.about}</div>}
      {/* 投递失败：卡片可能根本没送到你的通道（不是"岛上没有"，是"哪都没收到"） */}
      {d.deliveryFailed && (
        <div style={{
          display: 'flex', alignItems: 'center', gap: 6, padding: '5px 8px', borderRadius: R.md,
          background: semBg(sem.danger, 0.12), border: `0.5px solid ${semBg(sem.danger, 0.3)}`
        }}>
          <span style={{ fontSize: 9.5, fontWeight: 700, color: sem.danger, flex: 'none' }}>
            {d.deliveryFailed.givenUp ? '通道已放弃投递' : `投递失败 ${d.deliveryFailed.tries} 次`}
          </span>
          <span style={{ fontSize: 9, color: ink(2), minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={d.deliveryFailed.error}>{d.deliveryFailed.error}</span>
        </div>
      )}
      {/* 选项按钮：推荐项高亮；notice 只有"已处理" */}
      {isAsk ? (
        <>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7 }}>
            {d.options.map((opt, i) => (
              <Button key={i} sm variant={d.recommend === i ? 'primary' : 'ghost'} disabled={busy || !canAct} onClick={() => onAnswer(i)} title={opt}>
                {opt}{d.recommend === i ? ' ✓' : ''}
              </Button>
            ))}
            {d.link && <LinkChip link={d.link} label="打开" />}
          </div>
          {/* 自由回答：文本经 HTTP JSON 体回传，不拼命令行 */}
          <div style={{ display: 'flex', gap: 7 }}>
            <Input value={freeText} onChange={onFreeText} placeholder="或写一句自由回答…" onKeyDown={(e) => { if (e.key === 'Enter' && freeText.trim()) onAnswer(undefined, freeText.trim()) }} style={{ flex: 1 }} />
            <Button sm variant="ghost" icon={Ico.send} disabled={busy || !canAct || !freeText.trim()} onClick={() => onAnswer(undefined, freeText.trim())}>发送</Button>
          </div>
        </>
      ) : (
        <div style={{ display: 'flex', gap: 7, alignItems: 'center' }}>
          <Button sm variant="ghost" icon={Check} disabled={busy || !canAct} onClick={onResolve}>已处理</Button>
          {d.link && <LinkChip link={d.link} label="打开" />}
          <span style={{ marginLeft: 'auto', ...text.faint(), fontSize: 9.5 }}>通知 · 无需决定</span>
        </div>
      )}
      {!canAct && <div style={{ ...text.faint(), fontSize: 9.5 }}>未配置本人密钥，只读模式——在上方「配置」里填写后即可拍板。</div>}
      {canAct && showHotkeys && d.options.length > 0 && (
        <div style={{ ...text.faint(), fontSize: 9.5 }}>
          快捷键：<b style={{ color: ink(2) }}>1-{Math.min(9, d.options.length)}</b> 选择选项
        </div>
      )}
    </motion.div>
  )
}

/* ---------------- 进行中的轮次 ---------------- */

function WorkRow({ w, armed, busy, canAct, onToggleArm, onStop }: {
  w: SuperWork
  armed: boolean
  busy: boolean
  canAct: boolean
  onToggleArm: () => void
  onStop: () => void
}): React.JSX.Element {
  const claimed = w.state === 'claimed'
  return (
    <div style={{ ...surface.card(), padding: '9px 11px', display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
        <span style={{ width: 6, height: 6, borderRadius: 999, flex: 'none', background: claimed ? accent() : w.state === 'unknown' ? sem.warn : ink(4), boxShadow: claimed ? `0 0 5px ${accent()}` : undefined, animation: claimed ? 'ai-dotpulse 2.4s ease-in-out infinite' : undefined }} />
        <span style={{ fontSize: FS.small, fontWeight: 650, color: ink(1), minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{w.rule}{w.lane ? ` · ${w.lane}` : ''}</span>
        {w.agent && <span style={{ ...text.mono(9.5), background: semBg(sem.focus, 0.12), color: sem.focus, padding: '1px 7px', borderRadius: R.sm, flex: 'none' }}>{w.agent}</span>}
        {/* L3：这一轮按哪版计划在跑（保存时绑定；无数值时隐藏） */}
        {w.plan && (
          <span title={`计划 ${w.plan.planId} · rev ${w.plan.revision} · #${w.plan.hash}`} style={{ ...text.mono(9), color: ink(3), flex: 'none' }}>
            计划 r{w.plan.revision}
          </span>
        )}
        {/* WP-18：这一轮与活跃前台会话同仓并行（知情标注） */}
        {w.foregroundBusy && (
          <span title="这一轮与活跃前台会话同仓并行（岛端感知标注）" style={{ fontSize: 9, fontWeight: 700, padding: '1px 7px', borderRadius: R.sm, background: semBg(sem.warn, 0.16), color: sem.warn, flex: 'none' }}>与前台并行</span>
        )}
        <LinkChip link={w.link} session={w.session} />
        <span style={{ marginLeft: 'auto', fontSize: 10, fontWeight: 650, color: claimed ? accentText(0.9) : w.state === 'unknown' ? sem.warn : ink(3), flex: 'none' }}>
          {WORK_STATE_LABEL[w.state]}{w.stopping ? ' · 停止中' : ''}{w.attempts > 0 ? ` · 重试 ${w.attempts}` : ''}{w.manual ? ' · 手动' : ''}
        </span>
        {canAct && (
          <Button sm variant={armed ? 'danger' : 'ghost'} disabled={busy} onClick={armed ? onStop : onToggleArm} title={armed ? '再点一次确认停止' : '停止这一轮'}>
            {armed ? '确认停止' : <><Square size={10} strokeWidth={2.5} />停止</>}
          </Button>
        )}
      </div>
      {(w.error || w.summary || w.notBefore) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <span style={{ color: w.error ? sem.danger : ink(3), fontSize: 10, lineHeight: 1.45, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }} title={w.error || w.summary || ''}>
            {w.error || w.summary || ''}
          </span>
          {/* 等重试：告诉用户"为什么不动"以及什么时候会再试 */}
          {w.attempts > 0 && w.notBefore && (
            <span style={{ ...text.mono(9), color: sem.warn, flex: 'none' }} title="下次重试的最早时刻">
              重试等待 {fmtTime(w.notBefore)}
            </span>
          )}
        </div>
      )}
      {/* M4：summary 里的需求标（雷达清单行优先结构化，纯 ID 兜底）——纯文本 Chip，不建链接 */}
      {w.summary && <SummaryRequirementChips summary={w.summary} />}
      {/* WP-13 产物心跳行：岛侧 watch 引擎的实时文案（无陪伴设置时为空） */}
      {w.watchLine && (
        <div title={w.watchLine} style={{ fontSize: 9.5, color: ink(3), lineHeight: 1.45, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {w.watchLine}
        </div>
      )}
    </div>
  )
}

/* ---------------- 规则行 ---------------- */

/** 规则行尾小菜单项（陪伴设置 / 提炼操作偏好） */
function RuleMenuItem({ label, onClick }: { label: string; onClick: () => void }): React.JSX.Element {
  return (
    <button
      type="button"
      className="hv"
      onClick={onClick}
      style={{
        border: 0, background: 'transparent', textAlign: 'left', fontFamily: 'inherit', cursor: 'pointer',
        padding: '6px 10px', borderRadius: R.sm, fontSize: FS.small, fontWeight: 600, color: ink(1), whiteSpace: 'nowrap'
      }}
    >
      {label}
    </button>
  )
}

function RuleRow({ r, armed, busy, canAct, onToggleArm, onAction, onReplay, replayArmed, onToggleReplayArm, autoPromote, onAutoPromoteChange, openPanel, onOpenPanel, onClosePanel, rules, onAiRevise }: {
  r: SuperRule
  armed: boolean
  busy: boolean
  canAct: boolean
  /** §F.6 跨规则共享的候选目标（当前快照的全部规则名） */
  rules: string[]
  onToggleArm: () => void
  onAction: (action: 'pause' | 'resume' | 'run') => void
  /** 补跑暂停期间跳过的事件（普通规则；暂停中的规则要恢复后才能补跑） */
  onReplay: () => void
  replayArmed: boolean
  onToggleReplayArm: () => void
  /** WP-6 autoPromote（默认关）：开关在信任面板，随 saveState.superAgent.autoPromote 落盘 */
  autoPromote: boolean
  onAutoPromoteChange: (v: boolean) => void
  /** 行内展开面板（WP-5 记忆 / WP-6 信任 / WP-13 陪伴） */
  openPanel: RulePanelKind | null
  onOpenPanel: (p: RulePanelKind) => void
  onClosePanel: () => void
  /** 诊断 → 修订：带着诊断建议进入 AI 修订 */
  onAiRevise?: (rule: string, problem: string) => void
}): React.JSX.Element {
  const [menuOpen, setMenuOpen] = useState(false)
  return (
    <div style={{ ...surface.card(), padding: '9px 11px', display: 'flex', flexDirection: 'column', gap: 6, ...(r.paused ? { opacity: 0.85 } : {}) }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
        <span style={{ fontSize: FS.small, fontWeight: 650, color: ink(1), minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.name}</span>
        {r.agent && <span style={{ ...text.mono(9.5), background: semBg(sem.focus, 0.12), color: sem.focus, padding: '1px 7px', borderRadius: R.sm, flex: 'none' }}>{r.agent}</span>}
        {(r.every || r.sourceType) && (
          <span title={r.next ? `下次 ${fmtTime(r.next)}` : undefined} style={{ ...text.mono(9), color: ink(3), flex: 'none' }}>
            {r.every || `@${r.sourceType}`}{r.next ? ` · ${fmtDue(r.next, Date.now())}` : ''}
          </span>
        )}
        {r.paused && <span style={{ fontSize: 9.5, fontWeight: 700, padding: '1px 7px', borderRadius: R.sm, background: semBg(sem.warn, 0.16), color: sem.warn, flex: 'none' }}>已暂停{r.skippedCount > 0 ? ` · 跳过 ${r.skippedCount}` : ''}</span>}
        {/* WP-18：该规则有领取中的轮次与活跃前台会话同仓并行（知情标注，不是错误） */}
        {r.busyWithForeground && (
          <span title="这一规则的领取中轮次与活跃前台会话同仓并行（岛端感知标注）" style={{ fontSize: 9, fontWeight: 700, padding: '1px 7px', borderRadius: R.sm, background: semBg(sem.warn, 0.16), color: sem.warn, flex: 'none' }}>与前台并行</span>
        )}
        {/* 今日战况：完成 / 没事做 / 重试（真实 tally，缺失时不显示） */}
        {r.today && (r.today.done > 0 || r.today.nothing > 0 || r.today.retrying > 0 || r.today.running > 0 || r.today.queued > 0) && (
          <span title={`今日：完成 ${r.today.done} · 没事做 ${r.today.nothing} · 运行 ${r.today.running} · 排队 ${r.today.queued} · 重试 ${r.today.retrying}`} style={{ ...text.mono(9), color: ink(4), flex: 'none' }}>
            今日 {r.today.done}{r.today.retrying > 0 ? ` · 重试 ${r.today.retrying}` : ''}
          </span>
        )}
        <span style={{ flex: 1 }} />
        {/* L3/L4：当前绑定的计划版本 + 待审查优化建议（点开面板） */}
        {r.plan && (
          <button
            type="button"
            onClick={() => onOpenPanel('plan')}
            title={`当前按计划 ${r.plan.planId} rev ${r.plan.revision} · #${r.plan.hash}（点开快览）`}
            style={{
              ...text.mono(8.5), color: ink(3), flex: 'none', padding: '0 6px', borderRadius: R.sm,
              background: fill(1), border: 0, fontFamily: 'inherit', cursor: 'pointer'
            }}
          >计划 r{r.plan.revision}</button>
        )}
        {(r.feedbackProposed || 0) > 0 && (
          <button
            type="button"
            onClick={() => onOpenPanel('feedback')}
            title={`${r.feedbackProposed} 条待审查优化建议（只生成建议，不自动改规则）`}
            style={{
              border: 0, fontFamily: 'inherit', cursor: 'pointer', flex: 'none', fontSize: 8.5, fontWeight: 700,
              padding: '0 6px', borderRadius: R.sm, background: semBg(sem.warn, 0.14), color: sem.warn
            }}
          >建议 {r.feedbackProposed}</button>
        )}
        {/* M3 右侧徽章：信任档位（点击开面板）+ 健康分（title 明细） */}
        <TrustBadge level={r.trust} onOpen={() => onOpenPanel('trust')} />
        <HealthBadge health={r.health} />
        {/* 规则级面板入口：行尾图标按钮 + 浮层菜单 */}
        <div style={{ position: 'relative', flex: 'none' }}>
          <IconButton icon={MoreHorizontal} size={22} active={menuOpen || !!openPanel} title="陪伴设置 / 操作偏好提炼" onClick={() => setMenuOpen((v) => !v)} />
          {menuOpen && (
            <div style={{ position: 'absolute', top: 26, right: 0, zIndex: 40, minWidth: 148, ...surface.overlay(), padding: 4, display: 'flex', flexDirection: 'column' }}>
              <RuleMenuItem label="陪伴设置…" onClick={() => { setMenuOpen(false); onOpenPanel('companion') }} />
              <RuleMenuItem label="提炼操作偏好…" onClick={() => { setMenuOpen(false); onOpenPanel('memory') }} />
              <RuleMenuItem label="优化建议…" onClick={() => { setMenuOpen(false); onOpenPanel('feedback') }} />
            </div>
          )}
        </div>
        {canAct && (
          <div style={{ display: 'flex', gap: 6, flex: 'none' }}>
            {r.paused
              ? <Button sm variant="ghost" icon={Play} disabled={busy} onClick={() => onAction('resume')}>恢复</Button>
              : <Button sm variant="ghost" icon={Pause} disabled={busy} onClick={() => onAction('pause')}>暂停</Button>}
            {/* 补跑：暂停期间被跳过的事件原样交回规则（协议明确"恢复时打印的就是这条命令"）。
                暂停中的规则上游不允许补跑（409），所以只在恢复后出现。 */}
            {!r.paused && r.skippedCount > 0 && (
              <Button
                sm
                variant={replayArmed ? 'warn' : 'ghost'}
                icon={History}
                disabled={busy}
                title={replayArmed ? '再点一次确认补跑' : `补跑暂停期间跳过的 ${r.skippedCount} 条事件`}
                onClick={replayArmed ? onReplay : onToggleReplayArm}
              >
                {replayArmed ? '确认补跑' : `补跑 ${r.skippedCount}`}
              </Button>
            )}
            {/* 立即运行会触发真实 Agent 执行（花钱/外发），两步确认 */}
            <Button sm variant={armed ? 'warn' : 'ghost'} disabled={busy} onClick={armed ? () => onAction('run') : onToggleArm} title={armed ? '再点一次确认运行' : '立即跑一轮（会真实执行）'}>
              {armed ? '确认运行' : '运行'}
            </Button>
          </div>
        )}
      </div>
      {r.paused && r.pauseReason && <div style={{ ...text.faint(), fontSize: 9.5 }}>暂停原因：{r.pauseReason}{r.pausedSince ? `（${fmtTime(r.pausedSince)} 起）` : ''}</div>}
      {/* 行内面板（同时最多一个）：信任档位 / 陪伴设置 / 操作偏好提炼 */}
      {openPanel === 'trust' && (
        <SuperTrustPanel
          rule={r.name}
          provider={r.provider}
          trust={r.trust ?? null}
          autoPromote={autoPromote}
          onAutoPromoteChange={onAutoPromoteChange}
          onClose={onClosePanel}
        />
      )}
      {openPanel === 'companion' && <SuperCompanionPanel rule={r.name} onClose={onClosePanel} />}
      {openPanel === 'memory' && <SuperMemoryPanel rule={r.name} agent={r.agent} rules={rules} provider={r.provider} onClose={onClosePanel} />}
      {openPanel === 'feedback' && <SuperFeedbackPanel rule={r.name} onRevise={onAiRevise} onClose={onClosePanel} />}
      {openPanel === 'plan' && r.plan && <SuperRulePlanPanel rule={r.name} plan={r.plan} onClose={onClosePanel} />}
    </div>
  )
}

/* ---------------- WP-7 健康组合条（规则分段头部）：一行汇总 + 点击展开问题清单 ---------------- */

const HEALTH_SUMMARY: { grade: SuperRuleHealth['grade']; color: string }[] = [
  { grade: 'A', color: sem.calm },
  { grade: 'B', color: sem.run },
  { grade: 'C', color: sem.warn },
  { grade: 'D', color: sem.danger }
]

function HealthSummary({ rules }: { rules: SuperRule[] }): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  const counts: Record<SuperRuleHealth['grade'], number> = { A: 0, B: 0, C: 0, D: 0 }
  let scored = 0
  for (const r of rules) {
    if (!r.health) continue
    scored++
    counts[r.health.grade]++
  }
  if (scored === 0) return null
  const problems = rules.filter((r) => r.health && r.health.flags.length > 0)
  return (
    <div style={{ borderRadius: R.md, background: fill(1), padding: '5px 10px', display: 'flex', flexDirection: 'column', gap: 3 }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="近 14 天本地聚合健康分（A 优 → D 差）；点击展开带 flags 的问题清单"
        style={{ display: 'flex', alignItems: 'center', gap: 7, border: 0, background: 'transparent', padding: 0, fontFamily: 'inherit', cursor: 'pointer', textAlign: 'left' }}
      >
        <Ico.trend size={11} strokeWidth={2} style={{ color: ink(3), flex: 'none' }} />
        <span style={{ fontSize: 10, fontWeight: 700, color: ink(1), flex: 'none' }}>健康：</span>
        <span style={{ display: 'inline-flex', gap: 8, minWidth: 0 }}>
          {HEALTH_SUMMARY.filter((g) => counts[g.grade] > 0).map((g) => (
            <span key={g.grade} style={{ fontSize: 10, fontWeight: 800, color: g.color, fontVariantNumeric: 'tabular-nums' }}>{g.grade}×{counts[g.grade]}</span>
          ))}
        </span>
        {problems.length > 0 && (
          <span style={{ fontSize: 9, fontWeight: 650, color: sem.warn, flex: 'none' }}>{problems.length} 条有提示</span>
        )}
        <span style={{ flex: 1 }} />
        {open ? <Ico.expand size={11} strokeWidth={2} style={{ color: ink(3) }} /> : <Ico.collapse size={11} strokeWidth={2} style={{ color: ink(3) }} />}
      </button>
      {open && (problems.length ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingTop: 2 }}>
          {problems.map((r) => (
            <div key={`${r.provider}:${r.name}`} style={{ display: 'flex', gap: 6, alignItems: 'baseline', fontSize: 9.5, minWidth: 0 }}>
              <span style={{ fontWeight: 700, color: r.health ? HEALTH_SUMMARY.find((g) => g.grade === r.health!.grade)?.color || ink(2) : ink(2), flex: 'none' }}>{r.health!.grade}</span>
              <span style={{ color: ink(1), fontWeight: 600, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.name}</span>
              <span style={{ color: ink(3), minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.health!.flags.join(' · ')}</span>
            </div>
          ))}
        </div>
      ) : (
        <div style={{ fontSize: 9.5, color: ink(3) }}>没有触发 flags 的规则。</div>
      ))}
    </div>
  )
}

/* ---------------- 近况：用量 + 复查 + 历史 ---------------- */

function RecentSection({ snap, now, whyOpen, whyCache, onToggleWhy, extraHistory, historyMoreBusy, historyMoreDone, onHistoryMore, onAiRevise }: {
  snap: SuperAgentSnapshot | null
  now: number
  whyOpen: Record<string, boolean>
  whyCache: Record<string, SuperWhyLine[] | undefined>
  onToggleWhy: (h: SuperHistoryItem) => void
  extraHistory: SuperHistoryItem[]
  historyMoreBusy: boolean
  historyMoreDone: boolean
  onHistoryMore: () => void
  onAiRevise?: (rule: string, problem: string) => void
}): React.JSX.Element {
  const spend = snap?.spend || null
  const timers: SuperTimer[] = snap?.timers || []
  // M3 子分段：轮次 / 复查 / 日志（WP-8 黑匣子走日志）
  const [sub, setSub] = useState<RecentSub>('rounds')
  // 首页 + 本地加载的更早页：按 id 去重后统一按结束时间倒序
  const merged = new Map<string, SuperHistoryItem>()
  for (const h of [...(snap?.history || []), ...extraHistory]) merged.set(h.id, h)
  const history = [...merged.values()].sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))
  const components = snap?.components || []
  const KIND_ICON = { agent: Ico.agent, channel: Ico.bell, source: Ico.rss } as const
  // 日志行点击跳 why：该规则最近一轮（沿用轮次里的 why 打开逻辑）；没有对得上的轮次就不动
  const jumpWhy = (rule: string): boolean => {
    const latest = history.find((h) => h.rule === rule)
    if (!latest) return false
    setSub('rounds')
    onToggleWhy(latest)
    return true
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: SP.md - 2 }}>
      {/* 用量：未上报的轮数如实单列（不当 0） */}
      {spend && (
        <div style={{ ...surface.card(), padding: SP.md, display: 'flex', gap: 14 }}>
          <SpendBlock title="今天" w={spend.today} />
          <div style={{ width: 0.5, background: hairline(0.08) }} />
          <SpendBlock title="近 7 天" w={spend.week} />
        </div>
      )}
      {/* 部件在线：Agent 接单程序 / 通道 / 事件源（图标区分种类，title 看异常详情） */}
      {components.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
          {components.map((c, i) => {
            const KindIcon = KIND_ICON[c.kind]
            // online===null（事件源无心跳概念）：中性点；false（掉线）：琥珀提示，不升级成危险红
            const dotColor = c.online === true ? accent() : c.online === false ? sem.warn : ink(4)
            return (
              <span key={`${c.kind}-${c.name}-${i}`} title={c.detail || `${c.kind} · ${c.name}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: R.pill, background: fill(1), fontSize: 9.5, color: c.online === false ? ink(4) : ink(2) }}>
                {KindIcon && <KindIcon size={9} strokeWidth={2} style={{ opacity: 0.6, flex: 'none' }} />}
                <span style={{ width: 4, height: 4, borderRadius: 999, background: dotColor, flex: 'none' }} />
                {c.name}
              </span>
            )
          })}
        </div>
      )}
      {/* 暂停期间被跳过的事件：只显示数量的话，用户无法判断该不该补跑 */}
      {(snap?.skipped?.length || 0) > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Ico.approval size={11} strokeWidth={2} style={{ color: sem.warn, flex: 'none' }} />
            <span style={{ ...text.overline(), color: sem.warn }}>暂停期间跳过 · {snap!.skipped.length}</span>
            <span style={{ flex: 1, height: 0.5, background: hairline(0.07) }} />
            <span style={{ ...text.faint(), fontSize: 8.5 }}>恢复后在「规则」里补跑</span>
          </div>
          {snap!.skipped.slice(0, 5).map((s) => (
            <div key={`${s.provider || 'autoloop'}:${s.id}`} title={`${s.provider && s.provider !== 'autoloop' ? `${s.provider} · ` : ''}${s.type}${s.subject ? ` · ${s.subject}` : ''}\n${s.summary || ''}`} style={{ display: 'flex', alignItems: 'baseline', gap: 7, padding: '1px 2px', minWidth: 0 }}>
              <span style={{ ...text.mono(8.5), color: ink(4), flex: 'none' }}>{s.at ? fmtTime(s.at) : '—'}</span>
              <span style={{ ...text.mono(8.5), color: sem.focus, flex: 'none' }}>{s.type}</span>
              <span style={{ fontSize: 9, color: ink(2), minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                {s.subject || s.summary || s.source}
              </span>
              <span style={{ ...text.faint(), fontSize: 8.5, flex: 'none', maxWidth: '28%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.rules.join(', ')}</span>
            </div>
          ))}
        </div>
      )}

      {/* 子分段：轮次 / 复查 / 日志 */}
      <Segmented<RecentSub>
        options={[
          { key: 'rounds', label: '轮次' },
          { key: 'timers', label: '复查' },
          { key: 'log', label: '日志' }
        ]}
        value={sub}
        onChange={setSub}
        style={{ alignSelf: 'flex-start' }}
      />

      {sub === 'timers' && (timers.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Clock size={12} strokeWidth={2} style={{ color: accentText(), flex: 'none' }} />
            <span style={{ ...text.overline(), color: ink(3) }}>约定的复查</span>
            <span style={{ flex: 1, height: 0.5, background: hairline(0.07) }} />
          </div>
          {timers.slice(0, 6).map((t) => (
            <div key={`${t.rule}-${t.key}`} style={{ display: 'flex', gap: 8, alignItems: 'baseline', padding: '0 2px' }}>
              <span title={fmtTime(t.at)} style={{ ...text.mono(9.5), color: accentText(0.85), flex: 'none', fontVariantNumeric: 'tabular-nums' }}>{fmtDue(t.at, now)}</span>
              <span style={{ fontSize: 10, color: ink(2), minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.rule}{t.lane ? ` · ${t.lane}` : ''}</span>
              <span style={{ fontSize: 9.5, color: ink(4), minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.about}</span>
            </div>
          ))}
        </div>
      ) : (
        <EmptyState icon={Clock} title="没有约定的复查" desc="later 约定的到期提醒会出现在这里。" />
      ))}

      {sub === 'log' && <SuperFactsLog onWhy={jumpWhy} />}

      {/* 历史轮次 + why 时间线 */}
      {sub === 'rounds' && (history.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <History size={12} strokeWidth={2} style={{ color: accentText(), flex: 'none' }} />
            <span style={{ ...text.overline(), color: ink(3) }}>最近的轮次</span>
            <span style={{ flex: 1, height: 0.5, background: hairline(0.07) }} />
          </div>
          {history.map((h) => (
            <div key={h.id} style={{ ...surface.inset(), borderRadius: R.md, padding: '7px 10px', display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0, cursor: 'pointer' }} onClick={() => onToggleWhy(h)}>
                <OutcomeChip outcome={h.outcome} />
                <span style={{ fontSize: 10, fontWeight: 600, color: ink(1), minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{h.rule}</span>
                {h.agent && <span style={{ ...text.mono(9), color: ink(3), flex: 'none' }}>{h.agent}</span>}
                {h.plan && (
                  <span title={`计划 ${h.plan.planId} · rev ${h.plan.revision} · #${h.plan.hash}`} style={{ ...text.mono(9), color: ink(3), flex: 'none' }}>
                    计划 r{h.plan.revision}
                  </span>
                )}
                <LinkChip link={h.link} session={h.session} />
                <span style={{ marginLeft: 'auto', ...text.mono(9), color: ink(4), flex: 'none' }}>{fmtTime(h.finishedAt)}</span>
                {(h.tokens !== null || h.costUsd !== null) && (
                  <span style={{ ...text.mono(9), color: ink(3), flex: 'none' }}>{fmtTokens(h.tokens)}{h.costUsd !== null ? ` · $${h.costUsd.toFixed(2)}` : ''}</span>
                )}
              </div>
              {/* WP-2 验证徽章 + 证据卡（点击展开：diff 摘要 + 命令结果 + 重叠标注） */}
              {h.evidence && <EvidenceBadge evidence={h.evidence} />}
              {/* L3-B：统一运行追踪（规则/计划版本/证据/裁决/规则级事实） */}
              <SuperRunTraceToggle provider={h.provider} runId={h.runId} onRevise={onAiRevise} />
              {/* M4：验证门证据里的需求 ID——灰字单行，只读标注（岛不写 Polarion，读回核验对账用） */}
              {!!h.evidence?.requirementIds?.length && (
                <div style={{ fontSize: 9, color: ink(3), lineHeight: 1.45, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {requirementTagLine(h.evidence.requirementIds)}
                </div>
              )}
              {h.summary && <div style={{ fontSize: 9.5, color: ink(3), lineHeight: 1.45, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={h.summary}>{h.summary}</div>}
              {/* M4：summary 里的需求标（雷达清单行优先结构化，纯 ID 兜底）——纯文本 Chip，不建链接（外部系统 ID 不可当 URL） */}
              {h.summary && <SummaryRequirementChips summary={h.summary} />}
              {whyOpen[h.id] && (
                <WhyTimeline lines={whyCache[h.id]} />
              )}
            </div>
          ))}
          {/* 中台一次给 60 轮；这里可继续往前翻（按 nextBefore） */}
          {!historyMoreDone && (
            <Button sm variant="ghost" icon={History} disabled={historyMoreBusy} onClick={onHistoryMore} style={{ alignSelf: 'flex-start', marginTop: 2 }}>
              {historyMoreBusy ? '加载中…' : '加载更早的轮次'}
            </Button>
          )}
        </div>
      ) : (
        <EmptyState icon={History} title="还没有完成的轮次" desc="跑完的轮次会带着结果与用量出现在这里。" />
      ))}
    </div>
  )
}

function SpendBlock({ title, w }: { title: string; w: SuperSpendWindow }): React.JSX.Element {
  return (
    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
      <span style={{ ...text.overline(), color: ink(3) }}>{title} · {w.rounds} 轮</span>
      <span style={{ fontSize: 11.5, fontWeight: 700, color: ink(1), fontVariantNumeric: 'tabular-nums' }}>
        {fmtTokens(w.tokens)} tokens{w.costUsd !== null ? ` · $${w.costUsd.toFixed(2)}` : ''}
      </span>
      {/* 缓存命中的部分单价更低，单独给出（协议字段 cached） */}
      {w.cached !== null && w.cached > 0 && (
        <span style={{ fontSize: 9, color: ink(4) }}>其中缓存 {fmtTokens(w.cached)}</span>
      )}
      {/* 未上报的轮数如实标注——0 轮未上报时省略（安静原则） */}
      {(w.missingTokens > 0 || w.missingCost > 0) && (
        <span style={{ fontSize: 9, color: sem.warn }}>{w.missingTokens > 0 ? `${w.missingTokens} 轮未报 tokens` : ''}{w.missingTokens > 0 && w.missingCost > 0 ? ' · ' : ''}{w.missingCost > 0 ? `${w.missingCost} 轮未报费用` : ''}</span>
      )}
    </div>
  )
}

function OutcomeChip({ outcome }: { outcome: SuperHistoryItem['outcome'] }): React.JSX.Element {
  const tone = OUTCOME_TONE[outcome]
  const bg = tone === 'ok' ? semBg(accent(), 0.16) : tone === 'bad' ? semBg(sem.danger, 0.14) : fill(3)
  const fg = tone === 'ok' ? accentText(0.88, 0.95) : tone === 'bad' ? sem.danger : ink(2)
  return (
    <span style={{ flex: 'none', fontSize: 9, fontWeight: 700, padding: '1px 7px', borderRadius: R.sm, background: bg, color: fg }}>{OUTCOME_LABEL[outcome]}</span>
  )
}

/** M4 Polarion 需求闭环：summary/证据里出现的需求 ID 小标（纯文本，绝不渲染成链接或执行） */
function RequirementChips({ ids }: { ids: string[] }): React.JSX.Element | null {
  if (!ids.length) return null
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
      {ids.map((id) => (
        <Chip key={id} style={{ fontSize: 8.5, padding: '1px 8px', fontWeight: 600 }}>{id}</Chip>
      ))}
    </div>
  )
}

/** 标题裁剪（Chip 内 nowrap，超长会撑爆行——截断展示，全量放 title 悬浮） */
const clipTitle = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s)

/**
 * M4 雷达闭环的岛侧消费语义：ask 卡正文/轮次 summary 里的
 * 「LPTM-<id>｜<标题>｜<摘要>」清单行 → 结构化需求标（ID + 标题，悬浮给全行）；
 * 没有清单行的普通 summary 回退为纯 ID Chip。纯文本边界不破：Chip 只承载字符串。
 */
function SummaryRequirementChips({ summary }: { summary: string }): React.JSX.Element | null {
  const lines = parseChangedLines(summary)
  if (lines.length > 0) {
    return (
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        {lines.slice(0, 6).map((l, i) => (
          <Chip
            key={`${l.id}-${i}`}
            title={`${l.id}｜${l.title}${l.summary ? `｜${l.summary}` : ''}`}
            style={{ fontSize: 8.5, padding: '1px 8px', fontWeight: 600, maxWidth: '100%' }}
          >
            {l.title ? `${l.id} · ${clipTitle(l.title, 18)}` : l.id}
          </Chip>
        ))}
      </div>
    )
  }
  return <RequirementChips ids={extractRequirementIds(summary).slice(0, 3)} />
}

function WhyTimeline({ lines }: { lines: SuperWhyLine[] | undefined | null }): React.JSX.Element {
  if (lines === undefined) return <div style={{ ...text.faint(), fontSize: 9.5, padding: '2px 0' }}>加载中…</div>
  if (lines === null || lines.length === 0) return <div style={{ ...text.faint(), fontSize: 9.5, padding: '2px 0' }}>（这一轮没有可展示的来龙去脉）</div>
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 0, paddingTop: 4, borderTop: `0.5px solid ${hairline(0.08)}` }}>
      {lines.map((l, i) => (
        <div key={i} style={{ display: 'flex', gap: 7, alignItems: 'flex-start' }}>
          <span style={{ flex: 'none', ...text.mono(8.5), color: ink(4), fontVariantNumeric: 'tabular-nums' }}>{l.at ? fmtTime(l.at) : '—'}</span>
          <span style={{ fontSize: 9.5, color: i === lines.length - 1 ? ink(1) : ink(3), lineHeight: 1.45, paddingBottom: 4, wordBreak: 'break-word' }}>{l.text}</span>
        </div>
      ))}
    </div>
  )
}

/* ---------------- WP-4 冻结按钮（两步确认；冻结中显示剩余清单） ---------------- */

function FreezeButton({ frozen, freezeInfo, armed, busy, onToggleArm, onFreeze, onThaw }: {
  frozen: boolean
  freezeInfo: SuperFreezeInfo | null
  armed: boolean
  busy: boolean
  onToggleArm: () => void
  onFreeze: () => void
  onThaw: () => void
}): React.JSX.Element {
  if (frozen) {
    const list = freezeInfo?.rules?.length ? freezeInfo.rules : []
    const src = freezeInfo?.source === 'budget' ? '预算熔断' : '手动'
    return (
      <Button
        sm
        variant="danger"
        icon={Snowflake}
        disabled={busy}
        onClick={onThaw}
        title={`已冻结（${src}）：本岛已确认暂停 ${list.length} 条${list.length ? `：${list.join('、')}` : ''}\n只恢复仍带本次冻结标记的规则；未恢复项可重试。`}
      >解冻</Button>
    )
  }
  return (
    <Button
      sm
      variant={armed ? 'danger' : 'ghost'}
      icon={Snowflake}
      disabled={busy}
      onClick={armed ? onFreeze : onToggleArm}
      title={armed ? '再点一次确认冻结：全部规则逐条暂停，循环安静运行（卡片照进不响铃）' : '全局暂停后台循环（全部规则逐条 pause；恢复只回滚冻结自己的动作）'}
    >
      {armed ? '确认冻结' : '冻结'}
    </Button>
  )
}

type SuperFreezeInfo = SuperFreeze

/* ---------------- WP-3 知情同意卡：执行画像行（纯展示，数据缺失逐项静默省略） ---------------- */

const ACCESS_LABEL: Record<string, string> = { read: '只读', edit: '可改目录', full: '完整权限' }

function ConsentRow({ d, rules }: { d: SuperDecision; rules?: SuperRule[] }): React.JSX.Element | null {
  const rm = (rules || []).find((x) => x.name === d.rule)
  const access = rm?.agentAccess || null
  const cwd = rm?.cwd || null
  const live = rm?.liveChanges
  if (!access && !cwd && typeof live !== 'number') return null
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center' }}>
      {access && (
        <span style={{ fontSize: 9, fontWeight: 650, padding: '1px 7px', borderRadius: R.sm, background: fill(2), color: ink(2) }}>
          执行方权限 · {ACCESS_LABEL[access] || access}
        </span>
      )}
      {cwd && (
        <span title={cwd} style={{ fontSize: 9, fontWeight: 600, padding: '1px 7px', borderRadius: R.sm, background: fill(2), color: ink(2), maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          目录 · {cwd}
        </span>
      )}
      {typeof live === 'number' && live > 0 && (
        <span style={{ fontSize: 9, fontWeight: 650, padding: '1px 7px', borderRadius: R.sm, background: semBg(sem.focus, 0.14), color: sem.focus }}>
          本轮已改动 {live} 文件
        </span>
      )}
    </div>
  )
}

/* ---------------- WP-2 验证徽章 + 证据卡 ---------------- */

function EvidenceBadge({ evidence }: { evidence: SuperVerifyResult }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const g = evidence.git || { used: false }
  const state = evidence.state
  const badgeTone = state === 'pass' ? accentText(0.9) : state === 'fail' ? sem.danger : ink(3)
  const badgeBg = state === 'pass' ? semBg(accent(), 0.16) : state === 'fail' ? semBg(sem.danger, 0.14) : fill(3)
  const label = state === 'pass' ? '验证通过' : state === 'fail' ? '验证未过' : '验证跳过'
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="岛侧验证门证据：git 窗口 + 独立执行的验证命令（Agent 说做完 ≠ 做完）"
        style={{ display: 'inline-flex', alignItems: 'center', gap: 5, alignSelf: 'flex-start', border: 0, padding: '1px 8px', borderRadius: R.sm, background: badgeBg, color: badgeTone, fontSize: 9, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}
      >
        <ShieldCheck size={10} strokeWidth={2.2} />
        {label}
        <span style={{ fontSize: 8.5, fontWeight: 600, color: ink(3) }}>{open ? '收起' : '详情'}</span>
      </button>
      {open && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '7px 9px', borderRadius: R.md, background: fill(1), border: `0.5px solid ${hairline(0.07)}` }}>
          {/* git 窗口摘要 */}
          {g.used ? (
            <div style={{ fontSize: 9, color: ink(2), lineHeight: 1.5 }}>
              <b>git 窗口</b>
              {g.committed ? ` · 提交 ${g.committed.files} 文件（+${g.committed.added}/-${g.committed.removed}）` : ''}
              {g.worktree ? ` · 未提交 ${g.worktree.files} 文件（+${g.worktree.added}/-${g.worktree.removed}）` : ''}
              {g.from && g.to ? ` · ${g.from.slice(0, 7)}…${g.to.slice(0, 7)}` : g.from ? ` · ${g.from.slice(0, 7)}…（HEAD_A 缺失，committed 段跳过）` : ''}
            </div>
          ) : (
            <div style={{ fontSize: 9, color: ink(3) }}>{evidence.reason || '无 git 窗口'}</div>
          )}
          {/* 产物检查结果 */}
          {(evidence.artifacts || []).map((a, i) => (
            <div key={`a${i}`} style={{ display: 'flex', gap: 6, alignItems: 'baseline', fontSize: 9 }}>
              <span style={{ fontWeight: 700, color: a.exists ? accentText(0.85) : sem.danger, flex: 'none' }}>{a.exists ? '✓' : '✗'}</span>
              <span style={{ ...text.mono(8.5), color: ink(2), minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={a.path}>{a.path}</span>
              <span style={{ ...text.mono(8.5), color: ink(4), flex: 'none' }}>{a.exists ? `${a.size}B` : '缺失/为空'}</span>
            </div>
          ))}
          {/* JSON 产物校验结果 */}
          {(evidence.jsonArtifacts || []).map((j, i) => (
            <div key={`j${i}`} style={{ display: 'flex', gap: 6, alignItems: 'baseline', fontSize: 9 }}>
              <span style={{ fontWeight: 700, color: j.valid ? accentText(0.85) : sem.danger, flex: 'none' }}>{j.valid ? '✓' : '✗'}</span>
              <span style={{ ...text.mono(8.5), color: ink(2), minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={j.path}>{j.path}</span>
              <span style={{ ...text.faint(), fontSize: 8.5, flex: 'none' }}>{j.valid ? 'JSON 可解析' : (j.error || '解析失败')}</span>
            </div>
          ))}
          {/* 外部读回结果 */}
          {(evidence.readback || []).map((r, i) => (
            <div key={`rb${i}`} style={{ display: 'flex', gap: 6, alignItems: 'baseline', fontSize: 9 }}>
              <span style={{ fontWeight: 700, color: r.found ? accentText(0.85) : sem.danger, flex: 'none' }}>{r.found ? '✓' : '✗'}</span>
              <span style={{ ...text.mono(8.5), color: ink(2), minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={`${r.command}\n期望包含：${r.expect}`}>{r.command}</span>
              <span style={{ ...text.faint(), fontSize: 8.5, flex: 'none' }}>期望「{r.expect}」</span>
              <span style={{ ...text.mono(8.5), color: ink(4), flex: 'none' }}>exit {r.exitCode}</span>
            </div>
          ))}
          {/* 命令结果 */}
          {(evidence.commands || []).map((c, i) => (
            <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'baseline', fontSize: 9 }}>
              <span style={{ fontWeight: 700, color: c.exitCode === 0 ? accentText(0.85) : sem.danger, flex: 'none' }}>{c.exitCode === 0 ? '✓' : '✗'}</span>
              <span style={{ ...text.mono(8.5), color: ink(2), minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={c.command}>{c.command}</span>
              <span style={{ ...text.mono(8.5), color: ink(4), flex: 'none' }}>{(c.ms / 1000).toFixed(1)}s</span>
              {c.outputTail && <span style={{ fontSize: 8.5, color: ink(3), minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 160 }} title={c.outputTail}>{c.outputTail}</span>}
            </div>
          ))}
          {/* notes */}
          {(evidence.notes || []).map((n, i) => (
            <div key={i} style={{ fontSize: 8.5, color: sem.warn }}>{n}</div>
          ))}
          <div style={{ fontSize: 8.5, color: ink(4) }}>耗时 {(evidence.ms / 1000).toFixed(1)}s · 命令只来自你的规则配置</div>
        </div>
      )}
    </div>
  )
}

/* ---------------- WP-15 夜间静默（守夜场景）：待拍板段头部一行开关 + 时段说明 ---------------- */

function NightQuietRow({ cfg, onCfgChange, now }: { cfg: SuperAgentSettings; onCfgChange: (c: SuperAgentSettings) => void; now: number }): React.JSX.Element {
  const q = cfg.nightQuiet
  const enabled = q?.enabled === true
  const from = q?.from || '22:00'
  const to = q?.to || '08:00'
  const silentNow = nightQuietActive({ enabled: true, from, to }, new Date(now))
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '7px 10px', borderRadius: R.md, background: fill(1), border: `0.5px solid ${hairline(0.07)}` }}>
      <Ico.night size={13} strokeWidth={1.9} style={{ color: enabled ? accentText(0.85) : ink(4), flex: 'none' }} />
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: FS.small, fontWeight: 700, color: ink(1) }}>
          夜间静默 {from}–{to}
          {enabled && silentNow && (
            <span style={{ fontSize: 9, fontWeight: 700, padding: '1px 7px', borderRadius: R.sm, background: semBg(sem.focus, 0.16), color: sem.focus }}>静默中 · 只进队列</span>
          )}
        </span>
        <span style={{ fontSize: 9.5, color: ink(3) }}>静默期的 ask 卡照常入队：不响铃、不弹岛，次日早晨出昨夜战报</span>
      </div>
      <Switch on={enabled} onChange={(v) => onCfgChange({ ...cfg, nightQuiet: { enabled: v, from, to } })} label="夜间静默" />
    </div>
  )
}

/* ---------------- WP-18 循环审批静默档（保守默认常规）：循环拉起会话的审批卡只静默、绝不自动放行 ---------------- */

function LoopApprovalRow({ cfg, onCfgChange }: { cfg: SuperAgentSettings; onCfgChange: (c: SuperAgentSettings) => void }): React.JSX.Element {
  const mode: 'normal' | 'quiet' = cfg.loopApproval === 'quiet' ? 'quiet' : 'normal'
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '7px 10px', borderRadius: R.md, background: fill(1), border: `0.5px solid ${hairline(0.07)}` }}>
      <Ico.bell size={13} strokeWidth={1.9} style={{ color: mode === 'quiet' ? accentText(0.85) : ink(4), flex: 'none' }} />
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: FS.small, fontWeight: 700, color: ink(1) }}>
          循环会话审批
          {mode === 'quiet' && (
            <span style={{ fontSize: 9, fontWeight: 700, padding: '1px 7px', borderRadius: R.sm, background: semBg(sem.focus, 0.16), color: sem.focus }}>静默中 · 只进队列</span>
          )}
        </span>
        <span style={{ fontSize: 9.5, color: ink(3) }}>循环拉起的会话：静默=不打断但仍需你拍板（不响铃、不弹岛，审批照常进队列）</span>
      </div>
      <Segmented<'normal' | 'quiet'>
        options={[{ key: 'normal', label: '常规' }, { key: 'quiet', label: '静默' }]}
        value={mode}
        onChange={(v) => onCfgChange({ ...cfg, loopApproval: v })}
      />
    </div>
  )
}

/* ---------------- §F.6 记忆回写节奏（保守默认关）：裁决攒够只提醒「可提炼操作偏好」，绝不自动跑 LLM ---------------- */

function MemoryCadenceRow({ cfg, onCfgChange }: { cfg: SuperAgentSettings; onCfgChange: (c: SuperAgentSettings) => void }): React.JSX.Element {
  const mode: 'off' | 'per20' | 'weekly' = cfg.memoryCadence === 'per20' || cfg.memoryCadence === 'weekly' ? cfg.memoryCadence : 'off'
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '7px 10px', borderRadius: R.md, background: fill(1), border: `0.5px solid ${hairline(0.07)}` }}>
      <Ico.brain size={13} strokeWidth={1.9} style={{ color: mode !== 'off' ? accentText(0.85) : ink(4), flex: 'none' }} />
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: FS.small, fontWeight: 700, color: ink(1) }}>
          记忆回写节奏
          {mode !== 'off' && (
            <span style={{ fontSize: 9, fontWeight: 700, padding: '1px 7px', borderRadius: R.sm, background: semBg(sem.focus, 0.16), color: sem.focus }}>提醒已开</span>
          )}
        </span>
        <span style={{ fontSize: 9.5, color: ink(3) }}>裁决攒够时提醒你去「提炼操作偏好」：只发横幅，绝不自动跑模型</span>
      </div>
      <Segmented<'off' | 'per20' | 'weekly'>
        options={[{ key: 'off', label: '关闭' }, { key: 'per20', label: '每 20 条' }, { key: 'weekly', label: '每周一' }]}
        value={mode}
        onChange={(v) => onCfgChange({ ...cfg, memoryCadence: v })}
      />
    </div>
  )
}

/* ---------------- WP-7 本周回顾：岛侧 rule-days 周桶（每规则一行「done X · 签收 Y · 花费 $Z」；8+展开，无动画重排） ---------------- */

function WeeklyReview(): React.JSX.Element | null {
  const [weekly, setWeekly] = useState<{ rule: string; weeks: SuperRuleWeek[] }[] | null>(null)
  const [open, setOpen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  useEffect(() => {
    let alive = true
    island.superHealth().then((r) => {
      if (alive && r?.ok && r.weekly) setWeekly(r.weekly)
    }).catch(() => { /* 取不到就不显示（安静原则） */ })
    return () => { alive = false }
  }, [])
  // 只看最近的周桶：有该周活动（终态/裁决/花费任一非零）的规则各占一行；整周无数据整块隐藏
  const perRule = (weekly || []).flatMap(({ rule, weeks }) => weeks.length ? [{ rule, cur: weeks[weeks.length - 1] }] : [])
  const latestWeek = perRule.reduce<string>((m, x) => (x.cur.week > m ? x.cur.week : m), '')
  const rows = perRule.filter((x) => x.cur.week === latestWeek && (x.cur.done + x.cur.nothing + x.cur.cancelled + x.cur.accepted + x.cur.rejected + x.cur.cost > 0))
  if (!latestWeek || !rows.length) return null
  const weekLabel = ((): string => {
    const [, m, d] = latestWeek.split('-')
    return m && d ? `${Number(m)}/${Number(d)} 起` : latestWeek
  })()
  return (
    <div data-super-weekly style={{ display: 'flex', flexDirection: 'column', gap: 4, paddingTop: 6 }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        style={{ display: 'flex', alignItems: 'center', gap: 6, border: 0, background: 'transparent', cursor: 'pointer', padding: '2px 0', fontFamily: 'inherit', width: '100%' }}
      >
        <Ico.trend size={11} strokeWidth={2} style={{ color: accentText(), flex: 'none' }} />
        <span style={{ ...text.overline(), color: ink(3) }}>本周回顾</span>
        <span style={{ ...text.faint(), fontSize: 8.5 }}>{weekLabel}</span>
        <span style={{ flex: 1, height: 0.5, background: hairline(0.07) }} />
        <Ico.expand size={10} strokeWidth={2} style={{ color: ink(4), transform: open ? 'rotate(180deg)' : undefined, flex: 'none' }} />
      </button>
      {open && rows.map(({ rule, cur }) => (
        <div key={rule} style={{ display: 'flex', alignItems: 'baseline', gap: 7, padding: '1px 2px', minWidth: 0 }}>
          <span style={{ fontSize: 10, fontWeight: 600, color: ink(2), minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{rule}</span>
          <span style={{ marginLeft: 'auto', fontSize: 9.5, color: ink(3), fontVariantNumeric: 'tabular-nums', flex: 'none' }}>
            done {cur.done} · 签收 {cur.accepted} · 花费 ${cur.cost.toFixed(2)}
          </span>
        </div>
      ))}
      {open && <MoreRow total={rows.length} shown={8} open={expanded} label="条规则" onToggle={() => setExpanded((v) => !v)} />}
    </div>
  )
}
