// 飞书远程审批 · 配置归一化/校验（纯逻辑）。
// 认证永远由本机 lark-cli 持有：这里只存收件人、白名单与轮询参数，不存 token/secret。

import type { FeishuApprovalConfig } from '../../shared/protocol'

export const FEISHU_POLL_MIN = 2
export const FEISHU_POLL_MAX = 60
export const FEISHU_MAX_ANSWERERS = 20

export const DEFAULT_FEISHU_CONFIG: FeishuApprovalConfig = {
  enabled: false,
  identity: 'bot',
  recipientKind: 'user',
  recipientId: '',
  answerers: [],
  pollSec: 4,
  includeCommand: true,
  enableRuleCards: false
}

const isOpenId = (s: string): boolean => /^ou_[A-Za-z0-9_-]{4,80}$/.test(s)
const isChatId = (s: string): boolean => /^oc_[A-Za-z0-9_-]{4,80}$/.test(s)
export const isFeishuUserId = isOpenId
export const isFeishuChatId = isChatId

export function normalizeFeishuConfig(raw: unknown): FeishuApprovalConfig {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const answerers = Array.isArray(o.answerers)
    ? [...new Set(o.answerers.map((x) => String(x || '').trim()).filter(isOpenId))].slice(0, FEISHU_MAX_ANSWERERS)
    : []
  const poll = Number(o.pollSec)
  const identity = o.identity === 'user' ? 'user' : 'bot'
  const recipientKind = o.recipientKind === 'chat' ? 'chat' : 'user'
  return {
    enabled: o.enabled === true,
    identity,
    recipientKind,
    recipientId: String(o.recipientId || '').trim(),
    answerers,
    pollSec: Number.isFinite(poll) ? Math.min(FEISHU_POLL_MAX, Math.max(FEISHU_POLL_MIN, Math.round(poll))) : DEFAULT_FEISHU_CONFIG.pollSec,
    includeCommand: o.includeCommand !== false,
    enableRuleCards: o.enableRuleCards === true,
    ...(typeof o.updatedAt === 'number' && Number.isFinite(o.updatedAt) ? { updatedAt: o.updatedAt } : {})
  }
}

/** 配置缺口的硬错误（会阻止发送/消费）。 */
export function feishuConfigErrors(cfg: FeishuApprovalConfig): string[] {
  const out: string[] = []
  if (!cfg.enabled) return out
  if (cfg.identity !== 'bot') out.push('飞书卡片动作需要 bot 身份（card.action.trigger 仅 bot 订阅）')
  if (cfg.recipientKind === 'user' ? !isOpenId(cfg.recipientId) : !isChatId(cfg.recipientId)) {
    out.push(cfg.recipientKind === 'user' ? '收件人 open_id 不合法（应以 ou_ 开头）' : '群 chat_id 不合法（应以 oc_ 开头）')
  }
  if (!cfg.answerers.length) out.push('可操作人白名单为空：为防止任何人可批，不会发送可操作卡片')
  return out
}

/** 可直接展示的提示（含未启用），不阻止保存。 */
export function feishuConfigWarning(cfg: FeishuApprovalConfig): string | null {
  if (!cfg.enabled) return '飞书审批通道未启用'
  const errors = feishuConfigErrors(cfg)
  if (errors.length) return errors[0]
  if (cfg.recipientKind === 'chat') return '收件人是群聊：卡片正文会暴露给群成员；建议关闭“展示完整命令”并收紧白名单'
  return null
}

/** 发送命令用的收件人参数（固定 flag，不拼接 shell）。 */
export function feishuRecipientArgs(cfg: FeishuApprovalConfig): string[] {
  return cfg.recipientKind === 'chat' ? ['--chat-id', cfg.recipientId] : ['--user-id', cfg.recipientId]
}

export function feishuOperatorAllowed(openId: string, cfg: FeishuApprovalConfig): boolean {
  return isOpenId(openId) && cfg.answerers.includes(openId)
}
