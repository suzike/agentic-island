// 飞书远程审批 · 卡片构造（纯逻辑，可被 raw-node 测试直载）。
// 只负责把「岛内待审批」变成 Card 2.0 JSON 与动作值；发送、身份、白名单、去重在 gateway 里做。
// 安全：卡片正文全部来自岛内事实；用户/Agent 文本只作为 markdown 文本，不拼命令、不进 URL。

export const FEISHU_CARD_SCHEMA = '2.0' as const

export interface FeishuApprovalCardInput {
  requestId: string
  nonce: string
  tool: string
  proj: string
  cwd?: string
  command?: string
  detail?: string
  isPlan: boolean
  /** 是否展示完整命令/计划（群聊建议关） */
  includeCommand: boolean
  createdAt?: number
  /** 卡片动作通道是否可用（回调未订阅时 false：不渲染按钮，避免"点了没反应"） */
  actionsReady?: boolean
  /** 已处理状态：allow/deny=飞书裁决；local=已在桌面端处理 */
  resolved?: 'allow' | 'deny' | 'local'
}

export interface FeishuAgentAction {
  v: 1
  kind: 'agent-approval'
  action: 'allow' | 'deny'
  requestId: string
  nonce: string
}

export interface FeishuRuleAction {
  v: 1
  kind: 'rule-action'
  action: 'pause' | 'resume' | 'run'
  provider: string
  rule: string
  nonce: string
}

export type FeishuCardActionValue = FeishuAgentAction | FeishuRuleAction

const MAX_COMMAND = 1800
const truncate = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const safeCode = (s: string): string => s.replace(/```/g, '``\u200b`')
/** 非代码块文本：转义 HTML/at 标签，外部文本不能在卡片里注入组件或 @all。 */
const safeMd = (s: string): string => s
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  // 不可信路径/命令里可能带 markdown 链接；转义方括号与圆括号，避免审批卡渲染钓鱼外链
  .replace(/\[/g, '\\[')
  .replace(/\]/g, '\\]')
  .replace(/\(/g, '\\(')
  .replace(/\)/g, '\\)')

/** 解析 card.action.trigger 的 action_value（可能是 JSON 字符串或对象）；不合法返回 null。 */
export function parseFeishuActionValue(raw: unknown): FeishuCardActionValue | null {
  let value: unknown = raw
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw) } catch { return null }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const o = value as Record<string, unknown>
  if (o.v !== 1) return null
  if (typeof o.nonce !== 'string' || !/^[a-z0-9]{8,40}$/.test(o.nonce)) return null
  if (o.kind === 'agent-approval') {
    if (o.action !== 'allow' && o.action !== 'deny') return null
    if (typeof o.requestId !== 'string' || !/^req-[A-Za-z0-9_-]{3,80}$/.test(o.requestId)) return null
    return { v: 1, kind: 'agent-approval', action: o.action, requestId: o.requestId, nonce: o.nonce }
  }
  if (o.kind === 'rule-action') {
    if (o.action !== 'pause' && o.action !== 'resume' && o.action !== 'run') return null
    if (typeof o.provider !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,40}$/.test(o.provider)) return null
    if (typeof o.rule !== 'string' || !o.rule.trim() || o.rule.length > 80 || /[\u0000-\u001f]/.test(o.rule)) return null
    return { v: 1, kind: 'rule-action', action: o.action, provider: o.provider, rule: o.rule, nonce: o.nonce }
  }
  return null
}

const callbackButton = (label: string, type: string, value: FeishuCardActionValue): Record<string, unknown> => ({
  tag: 'button',
  text: { tag: 'plain_text', content: label },
  type,
  behaviors: [{ type: 'callback', value }]
})

/** 单条 Agent 审批 / Plan 审阅卡：允许/拒绝两个动作，动作值带 requestId + 一次性 nonce。 */
export function buildFeishuAgentApprovalCard(input: FeishuApprovalCardInput): Record<string, unknown> {
  const resolved = input.resolved
  const title = resolved
    ? (resolved === 'deny' ? '请求已拒绝' : resolved === 'allow' ? '请求已允许' : '请求已处理')
    : input.isPlan ? '计划等待你的批准' : 'Agent 需要你的批准'
  const subtitle = `${input.tool}${input.proj ? ` · ${input.proj}` : ''} · 请求 ${input.requestId}`
  const body: string[] = []
  body.push(`**项目**　${safeMd(input.proj || '—')}`)
  if (input.cwd) body.push(`**目录**　${safeMd(truncate(input.cwd, 240))}`)
  if (input.includeCommand && input.detail) body.push(`**请求**　${safeMd(truncate(input.detail, 300))}`)
  if (input.includeCommand && input.command) {
    body.push(input.isPlan ? '**计划内容（摘要）**' : '**命令**')
    body.push('```\n' + safeCode(truncate(input.command, MAX_COMMAND)) + '\n```')
  } else if (!input.includeCommand) {
    body.push('**请求**　（按配置不展示命令/请求正文；请在桌面端查看详情后再批准）')
  }
  body.push(`<font color='grey'>请求号 ${input.requestId} · 操作需在飞书白名单内；同一请求只会生效一次。</font>`)
  const allow = callbackButton(input.isPlan ? '批准计划' : '允许', 'primary_filled', {
    v: 1, kind: 'agent-approval', action: 'allow', requestId: input.requestId, nonce: input.nonce
  })
  const deny = callbackButton(input.isPlan ? '打回修改' : '拒绝', 'danger', {
    v: 1, kind: 'agent-approval', action: 'deny', requestId: input.requestId, nonce: input.nonce
  })
  const actionsReady = input.actionsReady !== false
  const footer = resolved
    ? [{ tag: 'markdown', content: `<font color='grey'>${resolved === 'deny' ? '⛔ 已在飞书拒绝；本机 Agent 已收到拒绝理由。' : resolved === 'allow' ? '✅ 已在飞书允许；本机 Agent 将继续。' : '✅ 已在桌面端处理；这张卡不需要再操作。'}</font>`, margin: '8px 0 0 0' }]
    : actionsReady
      ? [
          { tag: 'markdown', content: '<font color=\'grey\'>允许后将直接回传给本机 Agent；拒绝理由默认“飞书拒绝（未附理由）”。</font>', margin: '8px 0 0 0' },
          allow,
          deny
        ]
      : [{ tag: 'markdown', content: '<font color=\'red\'>⚠️ 飞书卡片回调尚未订阅，按钮不可用。请在岛内处理；在飞书开放平台订阅 card.action.trigger 后，这里才会出现按钮。</font>', margin: '8px 0 0 0' }]
  return {
    schema: FEISHU_CARD_SCHEMA,
    config: {
      width_mode: 'default',
      enable_forward: false,
      summary: { content: `${title} · ${input.proj || input.tool}` }
    },
    header: {
      title: { tag: 'plain_text', content: title },
      subtitle: { tag: 'plain_text', content: subtitle },
      template: resolved === 'deny' ? 'red' : resolved === 'allow' ? 'green' : resolved === 'local' ? 'grey' : input.isPlan ? 'blue' : 'orange'
    },
    body: {
      direction: 'vertical',
      padding: '12px 12px 18px 12px',
      elements: [
        { tag: 'markdown', content: body.join('\n') },
        ...footer
      ]
    }
  }
}

/** 规则异常/暂停卡：远程恢复、暂停或立即运行；动作值带 provider/rule + 一次性 nonce。 */
export function buildFeishuRuleCard(input: {
  provider: string
  rule: string
  reason: string
  paused: boolean
  grade: 'A' | 'B' | 'C' | 'D' | null
  nonce: string
  /** 回调未订阅时不渲染按钮（避免点了没反应） */
  actionsReady?: boolean
}): Record<string, unknown> {
  const title = input.paused ? '规则已暂停，等你处理' : '规则健康度下降'
  const body: string[] = [
    `**规则**　${safeMd(input.rule)}`,
    `**运行时**　${safeMd(input.provider)}`,
    `**原因**　${safeMd(truncate(input.reason || '—', 300))}`,
    `**健康**　${input.grade ?? '未评分'}`
  ]
  body.push(`<font color='grey'>操作需在飞书白名单内；暂停/恢复/运行都直达当前运行时，同一张卡只生效一次。</font>`)
  const pause = callbackButton('暂停规则', 'default', { v: 1, kind: 'rule-action', action: 'pause', provider: input.provider, rule: input.rule, nonce: input.nonce })
  const resume = callbackButton('恢复规则', 'primary_filled', { v: 1, kind: 'rule-action', action: 'resume', provider: input.provider, rule: input.rule, nonce: input.nonce })
  const run = callbackButton('立即运行', input.paused ? 'default' : 'primary_filled', { v: 1, kind: 'rule-action', action: 'run', provider: input.provider, rule: input.rule, nonce: input.nonce })
  return {
    schema: FEISHU_CARD_SCHEMA,
    config: { width_mode: 'default', enable_forward: false, summary: { content: `${title} · ${input.rule}` } },
    header: {
      title: { tag: 'plain_text', content: title },
      subtitle: { tag: 'plain_text', content: `${input.provider} · ${input.rule}` },
      template: input.paused ? 'orange' : 'red'
    },
    body: {
      direction: 'vertical',
      padding: '12px 12px 18px 12px',
      elements: [
        { tag: 'markdown', content: body.join('\n') },
        ...(input.actionsReady === false
          ? [{ tag: 'markdown', content: '<font color=\'red\'>⚠️ 飞书卡片回调尚未订阅，按钮不可用；请在岛内循环分区处理。</font>' }]
          : input.paused ? [resume, run] : [pause, run])
      ]
    }
  }
}

/** 通道测试卡：无动作按钮，dry-run 用；不携带任何审批内容。 */
export function buildFeishuTestCard(): Record<string, unknown> {
  return {
    schema: FEISHU_CARD_SCHEMA,
    config: { width_mode: 'compact', enable_forward: false, summary: { content: 'Agentic-Island 飞书审批通道测试' } },
    header: {
      title: { tag: 'plain_text', content: 'Agentic-Island · 飞书审批通道' },
      subtitle: { tag: 'plain_text', content: '测试卡（dry-run 不发送真实消息）' },
      template: 'green'
    },
    body: {
      direction: 'vertical',
      padding: '12px',
      elements: [
        { tag: 'markdown', content: '**通道可用**\n本机 lark-cli 能构造交互卡片；真实发送前请先在设置里核对收件人与可操作人白名单。' },
        { tag: 'markdown', content: '<font color=\'grey\'>这张卡没有动作按钮；测试不会触发任何审批或 Agent 动作。</font>' }
      ]
    }
  }
}
