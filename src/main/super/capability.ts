// WP-14 工具能力矩阵：best-effort 只读扫描（~/.claude.json + ~/.codex/config.toml）+ 人工标注。
// 岛永不代改 Agent 的 MCP 配置；文件缺失/损坏一律按空集处理，绝不抛错。
// raw-node 测试约束：顶层只 import node 内置 + protocol 类型；readFile 可注入。
import { readFile as fsReadFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SuperCapabilityMatrix } from '../../shared/protocol'

/** 固定工具族列（矩阵的列序以这里为准） */
export const TOOL_FAMILIES = ['MATLAB', 'Simulink', 'Polarion', '飞书', 'CANoe', 'Browser', 'ZCode'] as const
export type ToolFamily = (typeof TOOL_FAMILIES)[number]

/** MCP 服务器键名 → 工具族的正则（一个名字可命中多族，如 matlab-simulink） */
const MATCHERS: Record<ToolFamily, RegExp> = {
  MATLAB: /matlab/i,
  Simulink: /simulink/i,
  Polarion: /polarion/i,
  飞书: /feishu|lark/i,
  CANoe: /canoe/i,
  Browser: /browser/i,
  ZCode: /zcode/i,
}

/** 一个 MCP 服务器键名命中哪些标准工具族（顺序同 TOOL_FAMILIES）。 */
export function familiesOf(name: string): ToolFamily[] {
  return TOOL_FAMILIES.filter((f) => MATCHERS[f].test(name))
}

/**
 * 列的说明文案（协议里 tools 项没有 note 槽位，随常量导出供渲染层展示）。
 * MATLAB 列：「全量 MBD 自动化：看模型/自动建模/批量处理/写需求/写测试模型」。
 */
export const TOOL_FAMILY_NOTES: Record<string, string> = {
  MATLAB: '全量 MBD 自动化：看模型/自动建模/批量处理/写需求/写测试模型',
}

/** ~/.claude.json：user 级 mcpServers 键 + projects.{path}.mcpServers 键，出现即算配置过。 */
const parseClaudeJson = (text: string): Set<ToolFamily> => {
  const out = new Set<ToolFamily>()
  try {
    const data = JSON.parse(text) as { mcpServers?: Record<string, unknown>; projects?: Record<string, { mcpServers?: Record<string, unknown> }> }
    const collect = (servers: Record<string, unknown> | undefined): void => {
      for (const name of Object.keys(servers ?? {})) for (const f of familiesOf(name)) out.add(f)
    }
    collect(data.mcpServers)
    for (const proj of Object.values(data.projects ?? {})) collect(proj?.mcpServers)
  } catch { /* 坏文件按空集，下次扫描再试 */ }
  return out
}

/** ~/.codex/config.toml 简易解析：[mcp_servers.<name>] 段名出现即算（不求完整 TOML）。 */
const parseCodexToml = (text: string): Set<ToolFamily> => {
  const out = new Set<ToolFamily>()
  for (const m of text.matchAll(/^[ \t]*\[mcp_servers\.[ "']*([^\] "']+?)[ "']*\][ \t]*(?:#.*)?$/gm)) {
    for (const f of familiesOf(m[1])) out.add(f)
  }
  return out
}

type ReadText = (path: string) => Promise<string>

/**
 * 只读扫描本机 home。agents 是 rules.json 的 agent use 列表：
 * 只扫阵列里真的在用的插件（claude → ~/.claude.json；codex → ~/.codex/config.toml；
 * zcode 是 autoloop 内置插件原生驱动，直接算有 ZCode 族）。缺文件/读不了 → 空集不抛错。
 */
export async function scanHome(home: string, agents: string[], read: ReadText = (p) => fsReadFile(p, 'utf8')): Promise<Set<ToolFamily>> {
  const uses = new Set((Array.isArray(agents) ? agents : []).map((a) => String(a ?? '').trim().toLowerCase()).filter(Boolean))
  const wanted = (use: string): boolean => [...uses].some((u) => u === use || u.startsWith(`${use}-`))
  const out = new Set<ToolFamily>()
  const scan = async (use: string, path: string, parse: (text: string) => Set<ToolFamily>): Promise<void> => {
    if (!wanted(use)) return
    try { for (const f of parse(await read(path))) out.add(f) } catch { /* 缺文件/坏文件 → 空集 */ }
  }
  await scan('claude', join(home, '.claude.json'), parseClaudeJson)
  await scan('codex', join(home, '.codex', 'config.toml'), parseCodexToml)
  if (wanted('zcode')) out.add('ZCode')
  return out
}

/** 已知 Agent 阵容（固定行）；rules.json 的 agents 追加在后，同 id 去重。 */
const KNOWN_AGENTS: { id: string; label: string; note?: string }[] = [
  { id: 'codex', label: 'Codex' },
  { id: 'claude', label: 'Claude Code' },
  { id: 'zcode', label: 'ZCode', note: 'autoloop 内置 zcode 插件原生驱动' },
  { id: 'dsh', label: 'DSH' },
]

/**
 * 组装矩阵：行=已知阵容 + rules agents（去重），列=固定工具族。
 * 取值优先级：人工标注（manual，可为 false）> 扫描命中 > 未配置（scan false）。
 */
export function buildMatrix(
  scanned: Record<string, Set<ToolFamily>>,
  manual: Record<string, Record<string, boolean>>,
  rulesAgents: { id: string; label?: string }[],
): SuperCapabilityMatrix {
  const roster: { id: string; label: string; note?: string }[] = [
    ...KNOWN_AGENTS,
    ...rulesAgents.map((r) => ({ id: r.id, label: r.label || r.id })),
  ]
  const rows: SuperCapabilityMatrix['agents'] = []
  const seen = new Set<string>()
  for (const a of roster) {
    if (!a?.id || seen.has(a.id)) continue
    seen.add(a.id)
    const raw = scanned[a.id]
    const scan = raw instanceof Set ? raw : Array.isArray(raw) ? new Set(raw as ToolFamily[]) : new Set<ToolFamily>()
    const marks = manual[a.id] ?? {}
    rows.push({
      id: a.id,
      label: a.label || a.id,
      ...(a.note ? { note: a.note } : {}),
      tools: TOOL_FAMILIES.map((name) => {
        const mark = marks[name]
        return typeof mark === 'boolean'
          ? { name, source: 'manual' as const, ok: mark }
          : { name, source: 'scan' as const, ok: scan.has(name) }
      }),
    })
  }
  return { agents: rows }
}
