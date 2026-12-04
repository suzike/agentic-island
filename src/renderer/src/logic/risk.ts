// 命令风险分级 —— 逐字移植自原型 Agentic-Island.dc.html:780-787。
// 危险：破坏性操作，Allow 需两步确认；安全：只读/测试类，可自动允许；其余为一般。

export type RiskLevel = 'danger' | 'safe' | 'normal'

export interface Risk {
  level: RiskLevel
  reason?: string
}

export function riskOf(cmd?: string): Risk {
  if (!cmd) return { level: 'normal' }
  const danger =
    /(?:^|[\n;&|])\s*(?:rm|ri|del|erase|rd|rmdir)\s+(?:-\S+\s+)*\S+|remove-item\b|git\s+push\s+.*(--force|-f)|--force\b|sudo\s|dd\s+if=|mkfs|:\(\)\s*\{|chmod\s+777|>\s*\/(?:dev|etc)\/(?!null\b|zero\b)|\bdel\s+\/[fqs]|format\s+[a-z]:|DROP\s+TABLE|TRUNCATE\s+TABLE|shutdown|reboot|\bfind\b[^\n]*\s-delete\b|\bgit\s+(?:rm\b|reset\s+--hard|checkout\s+--\s+\.|restore\s+\.)/i
  // 安全档必须是「单条、无 shell 控制符」的只读/测试命令：
  // 前缀匹配会让 `ls && curl … | sh`、`echo x > C:\important` 被当成 safe 自动放行。
  const safe =
    /^\s*(?:ls|ll|cat|pwd|echo|npm\s+(?:test|run\s+test|run\s+lint)|pnpm\s+test|yarn\s+test|pytest|jest|git\s+(?:status|diff|log|show)|grep|rg|find|which|node\s+-v)(?:\s|$)/i
  if (danger.test(cmd)) return { level: 'danger', reason: '检测到破坏性操作' }
  const single = cmd.replace(/\s+2>\s*\/dev\/null\b/g, '')
  if (safe.test(single) && !/[\n\r;&|`<>]|\$\(/.test(single)) return { level: 'safe', reason: '只读 / 测试类命令' }
  return { level: 'normal' }
}
