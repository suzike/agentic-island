// 斜杠命令输入解析（渲染层/主进程共用，纯逻辑、无运行时依赖）。
// Claude Code / Codex 的 `-p` 无头模式不会执行内置斜杠命令，岛需要在发送前把
// `/name args` 展开成真正的提示词（自定义命令读正文；技能提示模型调用 Skill 工具）。

export interface ParsedSlashInput {
  name: string
  args: string
}

/** 只认「整条输入以 / 开头」的形式；正文里出现的 / 不当作命令。 */
export function parseSlashInput(text: string): ParsedSlashInput | null {
  const m = /^\s*\/([A-Za-z0-9][A-Za-z0-9:_-]{0,80})(?:\s+([\s\S]*))?$/.exec(String(text || ''))
  if (!m) return null
  return { name: m[1], args: (m[2] || '').trim() }
}

/** 输入框里正在敲的 `/` 关键字（用于过滤候选）；命令已带空格参数时返回 null。
 *  允许中文：云端模式用 `/周报` 筛提问模板。 */
export function slashFilterQuery(text: string): string | null {
  const m = /^\s*\/([^\s/]*)$/.exec(String(text || ''))
  return m ? m[1] : null
}
