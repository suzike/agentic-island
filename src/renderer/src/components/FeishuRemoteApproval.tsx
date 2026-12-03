// 设置 · 飞书远程审批：把 Agent 工具审批 / Plan 审阅推到飞书，卡片动作回到岛内同一裁决。
// 安全：认证由本机 lark-cli 持有；配置不含 token；可操作人白名单为空时绝不发送可操作卡片。
import { useEffect, useState } from 'react'
import type { FeishuApprovalConfig, FeishuApprovalStatus } from '../../../shared/protocol'
import { island } from '../bridge'
import { Button, Input, Segmented, Switch } from '../ui/components'
import { accentText, fill, FS, ink, R, sem, semBg, surface, text } from '../ui/tokens'

const emptyStatus = (): FeishuApprovalStatus => ({
  available: false, version: null, appId: null, userOpenId: null, botReady: false,
  callbackReady: null, callbackDetail: null, callbackHint: null,
  running: false, consumeRunning: false, lastEventAt: null, lastPollAt: null,
  tracked: 0, trackedRules: 0, handled: 0, errors: [], config: { enabled: false, identity: 'bot', recipientKind: 'user', recipientId: '', answerers: [], pollSec: 4, includeCommand: true, enableRuleCards: false }, warning: null
})

const fmtTime = (ts: number | null): string => ts ? new Date(ts).toLocaleTimeString() : '—'

export function FeishuRemoteApproval(): React.JSX.Element {
  const [status, setStatus] = useState<FeishuApprovalStatus>(emptyStatus)
  const [draft, setDraft] = useState<FeishuApprovalConfig | null>(null)
  const [answerers, setAnswerers] = useState('')
  const [busy, setBusy] = useState<'load' | 'save' | 'test' | null>('load')
  const [hint, setHint] = useState('')
  const [testDetail, setTestDetail] = useState('')

  const applyStatus = (s: FeishuApprovalStatus): void => {
    setStatus(s)
    setDraft((cur) => cur ?? s.config)
    setAnswerers((cur) => cur || s.config.answerers.join(', '))
  }

  const refresh = async (): Promise<void> => {
    try { applyStatus(await island.feishuApprovalStatus()) } catch (e) { setHint(`读取状态失败：${String((e as Error)?.message || e)}`) }
  }

  useEffect(() => {
    let alive = true
    Promise.all([island.feishuApprovalConfigGet(), island.feishuApprovalStatus()])
      .then(([cfg, st]) => {
        if (!alive) return
        setDraft(cfg); setAnswerers(cfg.answerers.join(', ')); applyStatus({ ...st, config: cfg })
      })
      .catch((e) => { if (alive) setHint(`读取飞书审批配置失败：${String((e as Error)?.message || e)}`) })
      .finally(() => { if (alive) setBusy(null) })
    const timer = setInterval(() => { void refresh() }, 15_000)
    return () => { alive = false; clearInterval(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const save = async (): Promise<void> => {
    if (!draft) return
    setBusy('save'); setHint(''); setTestDetail('')
    try {
      const cfg: FeishuApprovalConfig = {
        ...draft,
        answerers: answerers.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean)
      }
      const r = await island.feishuApprovalConfigSet(cfg)
      if (!r.ok || !r.config) { setHint(r.error || '保存失败'); return }
      setDraft(r.config); setAnswerers(r.config.answerers.join(', '))
      setHint(r.config.enabled ? '已保存；通道启动状态见下方' : '已保存（未启用）')
      await refresh()
    } catch (e) { setHint(String((e as Error)?.message || e)) } finally { setBusy(null) }
  }

  const test = async (): Promise<void> => {
    setBusy('test'); setHint(''); setTestDetail('')
    try {
      const r = await island.feishuApprovalTest()
      if (!r.ok) { setHint(r.error || '测试卡失败'); return }
      setHint('dry-run 通过：命令与卡片 JSON 可构造，未发送真实消息')
      setTestDetail((r.detail || '').slice(0, 800))
    } catch (e) { setHint(String((e as Error)?.message || e)) } finally { setBusy(null) }
  }

  const useCurrentAccount = (): void => {
    if (!status.userOpenId || !draft) return
    setDraft({ ...draft, recipientKind: 'user', recipientId: status.userOpenId })
    setAnswerers(status.userOpenId)
  }

  const d = draft
  return (
    <div style={{ ...surface.section(), padding: 12, display: 'flex', flexDirection: 'column', gap: 9 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ ...text.subtitle(), fontSize: FS.body }}>飞书远程审批</span>
        <span style={{ fontSize: 8.5, fontWeight: 700, padding: '1px 6px', borderRadius: R.sm, background: semBg(status.available ? accentText(0.9) : sem.warn, 0.14), color: status.available ? accentText(0.9) : sem.warn }}>
          {busy === 'load' ? '检测中…' : status.available ? `lark-cli ${status.version || ''}` : 'lark-cli 未安装'}
        </span>
        <span style={{ flex: 1 }} />
        <Button sm variant="ghost" disabled={busy !== null} onClick={() => { setBusy('load'); void refresh().finally(() => setBusy(null)) }}>刷新状态</Button>
      </div>
      <span style={{ ...text.faint(), fontSize: 9, lineHeight: 1.55 }}>
        Agent 工具审批与 Plan 审阅会推成飞书卡片；卡片动作经操作人白名单校验后回到岛内同一裁决。认证由本机 <span style={text.mono(8.5)}>lark-cli</span> 持有，这里不保存任何 token。飞书开发者后台需启用 <span style={text.mono(8.5)}>card.action.trigger</span> 事件与 <span style={text.mono(8.5)}>im:message:readonly</span> 权限；同一个 bot 应用只能有一个卡片动作消费者，不要和 agent-autoloop 的飞书通道复用同一个 bot。
        <br />
        推送时机：岛内审批始终可用；你主动展开或钉住岛时不推飞书，收起且审批超过 10 秒仍未处理才推。桌面端处理完会自动把飞书卡片改成“已处理”。
      </span>

      {busy === 'load' && !d ? <span style={text.faint()}>读取配置…</span> : d && (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Switch on={d.enabled} onChange={(on) => setDraft({ ...d, enabled: on })} label={d.enabled ? '已启用' : '未启用'} />
            <span style={{ ...text.faint(), fontSize: 9 }}>启用后轮询挂起审批；配置错误或白名单为空时不会发送</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ ...text.overline(), color: ink(3), width: 64 }}>发送身份</span>
            <Segmented<'bot' | 'user'>
              options={[{ key: 'bot', label: 'Bot（推荐）' }, { key: 'user', label: '用户' }]}
              value={d.identity}
              onChange={(identity) => setDraft({ ...d, identity })}
            />
            <span style={{ ...text.faint(), fontSize: 8.5 }}>卡片动作只支持 bot 身份订阅；用户身份会报错</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ ...text.overline(), color: ink(3), width: 64 }}>收件人</span>
            <Segmented<'user' | 'chat'>
              options={[{ key: 'user', label: '私聊' }, { key: 'chat', label: '群聊' }]}
              value={d.recipientKind}
              onChange={(recipientKind) => setDraft({ ...d, recipientKind })}
            />
            <div style={{ flex: 1, minWidth: 200 }}>
              <Input value={d.recipientId} onChange={(recipientId) => setDraft({ ...d, recipientId })} placeholder={d.recipientKind === 'user' ? '用户 open_id（ou_…）' : '群 chat_id（oc_…）'} />
            </div>
            {status.userOpenId && <Button sm variant="ghost" disabled={busy !== null} onClick={useCurrentAccount}>用当前账号</Button>}
          </div>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ ...text.overline(), color: ink(3), width: 64, paddingTop: 4 }}>可操作人</span>
            <div style={{ flex: 1, minWidth: 240 }}>
              <Input value={answerers} onChange={setAnswerers} placeholder="允许点卡片的 open_id，逗号分隔（ou_…）" />
              <span style={{ ...text.faint(), fontSize: 8.5 }}>空 = 不发送可操作卡片（防止任何人可批）；建议只填本人</span>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ ...text.overline(), color: ink(3), width: 64 }}>轮询间隔</span>
            <Segmented<'2' | '4' | '10' | '30'>
              options={['2', '4', '10', '30'].map((s) => ({ key: s as '2' | '4' | '10' | '30', label: `${s}s` }))}
              value={String(d.pollSec) as '2' | '4' | '10' | '30'}
              onChange={(pollSec) => setDraft({ ...d, pollSec: Number(pollSec) })}
            />
            <span style={{ ...text.overline(), color: ink(3), flex: 'none' }}>展示命令</span>
            <Switch on={d.includeCommand} onChange={(includeCommand) => setDraft({ ...d, includeCommand })} label="卡片展示完整命令/计划" />
            <span style={{ ...text.faint(), fontSize: 8.5 }}>群聊建议关闭</span>
            <span style={{ ...text.overline(), color: ink(3), flex: 'none' }}>规则操作卡</span>
            <Switch on={d.enableRuleCards === true} onChange={(enableRuleCards) => setDraft({ ...d, enableRuleCards })} label="规则暂停/健康 D 推操作卡" />
            <span style={{ ...text.faint(), fontSize: 8.5 }}>暂停/健康 D 时推送</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Button sm variant="primary" disabled={busy !== null} onClick={() => void save()}>{busy === 'save' ? '保存中…' : '保存配置'}</Button>
            <Button sm variant="tinted" disabled={busy !== null} onClick={() => void test()}>{busy === 'test' ? '生成中…' : '测试卡（dry-run）'}</Button>
            {hint && <span style={{ fontSize: 9, color: hint.includes('失败') || hint.includes('错误') ? sem.warn : accentText(0.9), lineHeight: 1.5 }}>{hint}</span>}
          </div>
          {testDetail && <pre style={{ margin: 0, maxHeight: 120, overflow: 'auto', ...text.mono(8), color: ink(3), background: fill(1), borderRadius: R.sm, padding: '6px 8px', whiteSpace: 'pre-wrap' }}>{testDetail}</pre>}

          {status.callbackReady === false && (() => {
            const url = (status.callbackHint || '').match(/https?:\/\/\S+/)?.[0]?.replace(/[),.;]+$/, '') || ''
            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '7px 9px', borderRadius: R.md, background: semBg(sem.warn, 0.12), border: `0.5px solid ${semBg(sem.warn, 0.35)}` }}>
                <span style={{ fontSize: 9, fontWeight: 700, color: sem.warn }}>飞书卡片回调未订阅：按钮点了没反应</span>
                <span style={{ fontSize: 8.5, color: ink(2), lineHeight: 1.5 }}>
                  这张卡目前只能看、不能点；审批请在岛内完成。去开放平台给当前应用订阅 <b>card.action.trigger（卡片回传交互）</b> 后，按钮才会生效。
                  {status.appId && <span style={{ color: ink(3) }}> 当前 appId：{status.appId}；若控制台提示“应用不存在”，请确认浏览器登录的是同一个飞书账号与租户。</span>}
                </span>
                {status.callbackDetail && <span style={{ fontSize: 8, color: ink(3), lineHeight: 1.45 }}>{status.callbackDetail}</span>}
                {url && <span className="hv" onClick={() => void island.openExternal(url)} style={{ alignSelf: 'flex-start', color: accentText(), fontSize: 9, fontWeight: 650, cursor: 'pointer' }}>打开订阅入口 →</span>}
              </div>
            )
          })()}

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', borderTop: `0.5px solid ${semBg(ink(4), 0.12)}`, paddingTop: 7 }}>
            <span style={{ ...text.overline(), color: ink(3) }}>通道状态</span>
            <span style={{ fontSize: 9, color: status.running ? sem.calm : ink(3) }}>{status.running ? '轮询中' : '未运行'}</span>
            <span style={{ ...text.faint(), fontSize: 8.5 }}>事件流 {status.consumeRunning ? '在线' : '离线'} · 跟踪 {status.tracked} · 规则卡 {status.trackedRules} · 已处理 {status.handled}</span>
            <span style={{ ...text.faint(), fontSize: 8.5 }}>最近事件 {fmtTime(status.lastEventAt)}</span>
            {status.available && !status.botReady && <span style={{ fontSize: 8.5, color: sem.warn }}>bot 身份未就绪</span>}
            {status.warning && <span style={{ fontSize: 8.5, color: sem.warn }}>{status.warning}</span>}
          </div>
          {status.errors.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              {status.errors.map((e, i) => <span key={i} style={{ fontSize: 8.5, color: sem.warn, lineHeight: 1.45 }}>{e}</span>)}
            </div>
          )}
        </>
      )}
    </div>
  )
}
