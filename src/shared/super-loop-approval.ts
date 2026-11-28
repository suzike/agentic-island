// WP-18 循环拉起会话的审批静默档（纯函数，raw-node 可单测；主进程响铃路径与渲染层迷你条共用）。
// 安全第一：只做静默，不做自动放行——循环会话的审批决定权仍完全在人，只是不打断。
// 静默语义：quiet 档下带 loopRun 的前台会话产生的审批/计划卡照常进决策队列与分区卡片，
// 但不响铃、不置顶弹岛、不进迷你条 urgent 计数。
// 无运行时 import（AGENTS.md 约束 1：被 scripts/test-*.ts 直接加载的文件顶层不得引 electron/无扩展名模块）。
import type { LoopApprovalMode } from './protocol'

/** 一张待决卡是否按静默处理（不响铃不弹岛不 urgent）。任何疑虑一律不静默——宁可多打扰，不可漏提醒。 */
export function loopApprovalSilent(
  /** 会话的循环轮次标记（AgentState.loopRun；即关联键——缺失 = 前台会话或旧版 hook，如实不静默） */
  loopRun: string | null | undefined,
  /** 岛侧设置档位（SuperAgentSettings.loopApproval；缺省/非法值按 normal 处理） */
  mode: LoopApprovalMode | null | undefined,
  /** 卡片类型：approval=普通审批、plan=计划审阅、waiting=等待回复（不在静默范围，照常提醒） */
  kind: 'approval' | 'plan' | 'waiting'
): boolean {
  if (mode !== 'quiet') return false
  // 纯空白视同无标记（关联键缺失）：宁可多打扰，不静默
  if (typeof loopRun !== 'string' || !loopRun.trim()) return false
  return kind === 'approval' || kind === 'plan'
}
