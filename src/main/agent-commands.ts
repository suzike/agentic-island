// 本地 Agent 斜杠命令/技能发现与展开（claude -p / codex exec 无头模式不会自己执行 `/命令`）。
// 只读扫描 ~/.claude、<cwd>/.claude（Codex 对应 ~/.codex、<cwd>/.codex）；不写任何配置。
// 纯 Node（无 electron import），可直接被 scripts/test-*.ts 用 raw node 加载。

import { readdir, readFile, open } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { homedir } from 'node:os'
import type { AgentSlashItem } from '../shared/protocol'

export type AgentEngineName = 'claude' | 'codex'

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,80}$/
const MAX_ITEMS = 400
const CACHE_MS = 30_000

interface ScanRoots {
  /** { dir, source, kind } */
  roots: { dir: string; source: 'user' | 'project'; kind: 'command' | 'skill' }[]
}

function rootsFor(engine: AgentEngineName, cwd: string, home: string): ScanRoots {
  const roots: ScanRoots['roots'] = []
  const project = (cwd || '').trim()
  const pref = engine === 'codex' ? '.codex' : '.claude'
  if (project) {
    roots.push({ dir: join(project, pref, 'commands'), source: 'project', kind: 'command' })
    roots.push({ dir: join(project, pref, 'prompts'), source: 'project', kind: 'command' })
    roots.push({ dir: join(project, pref, 'skills'), source: 'project', kind: 'skill' })
  }
  const userBase = join(home, pref)
  roots.push({ dir: join(userBase, 'commands'), source: 'user', kind: 'command' })
  if (engine === 'codex') roots.push({ dir: join(userBase, 'prompts'), source: 'user', kind: 'command' })
  roots.push({ dir: join(userBase, 'skills'), source: 'user', kind: 'skill' })
  // Codex 机器上通常没有 .codex/skills：允许回退到 Claude 的技能目录（文件可被任意 Agent 读取）
  if (engine === 'codex') roots.push({ dir: join(home, '.claude', 'skills'), source: 'user', kind: 'skill' })
  return { roots }
}

async function readHead(path: string, bytes = 2048): Promise<string> {
  try {
    const fh = await open(path, 'r')
    try {
      const buf = Buffer.alloc(bytes)
      const { bytesRead } = await fh.read(buf, 0, bytes, 0)
      return buf.subarray(0, bytesRead).toString('utf8')
    } finally { await fh.close() }
  } catch { return '' }
}

function descriptionOf(text: string, fallback: string): string {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  const source = fm ? fm[1] : text
  const m = /^description:\s*(.+)$/m.exec(source)
  if (m) return m[1].replace(/^["']|["']$/g, '').trim().slice(0, 180)
  const line = source.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#') && l !== '---')
  return String(line || fallback).slice(0, 180)
}

/** 递归收集 .md 命令（最多两层子目录；命名空间用 `:` 连接）。 */
async function collectCommands(dir: string, source: 'user' | 'project'): Promise<AgentSlashItem[]> {
  const out: AgentSlashItem[] = []
  const walk = async (current: string, depth: number): Promise<void> => {
    let entries
    try { entries = await readdir(current, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      if (out.length >= MAX_ITEMS) return
      const full = join(current, e.name)
      if (e.isDirectory()) { if (depth < 2) await walk(full, depth + 1); continue }
      if (!e.isFile() || !/\.md$/i.test(e.name)) continue
      const name = relative(dir, full).replace(/\.md$/i, '').split(sep).join(':')
      if (!NAME_RE.test(name)) continue
      const text = await readHead(full)
      out.push({ id: `command:${name}`, name, kind: 'command', description: descriptionOf(text, '自定义命令'), source, path: full })
    }
  }
  await walk(dir, 1)
  return out
}

/** 收集一级技能目录里的 SKILL.md。 */
async function collectSkills(dir: string, source: 'user' | 'project'): Promise<AgentSlashItem[]> {
  const out: AgentSlashItem[] = []
  let entries
  try { entries = await readdir(dir, { withFileTypes: true }) } catch { return out }
  for (const e of entries) {
    if (out.length >= MAX_ITEMS) break
    if (!e.isDirectory()) continue
    const name = e.name
    if (!NAME_RE.test(name)) continue
    const file = join(dir, name, 'SKILL.md')
    const text = await readHead(file)
    if (!text) continue
    out.push({ id: `skill:${name}`, name, kind: 'skill', description: descriptionOf(text, '技能'), source, path: file })
  }
  return out
}

const cache = new Map<string, { at: number; items: AgentSlashItem[] }>()

export async function listAgentSlash(engine: AgentEngineName, cwd: string, opts: { home?: string } = {}): Promise<AgentSlashItem[]> {
  const home = opts.home || homedir()
  const key = `${engine}\u0000${cwd || ''}\u0000${home}`
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.items
  const { roots } = rootsFor(engine, cwd, home)
  const merged: AgentSlashItem[] = []
  const seen = new Set<string>()
  for (const root of roots) {
    const items = root.kind === 'command' ? await collectCommands(root.dir, root.source) : await collectSkills(root.dir, root.source)
    for (const item of items) {
      // 项目优先：同一 kind:name 先到先得（roots 顺序已把 project 放前面）
      const k = `${item.kind}:${item.name}`
      if (seen.has(k)) continue
      seen.add(k)
      merged.push(item)
      if (merged.length >= MAX_ITEMS) break
    }
    if (merged.length >= MAX_ITEMS) break
  }
  merged.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'command' ? -1 : 1))
  cache.set(key, { at: Date.now(), items: merged })
  return merged
}

function stripFrontmatter(text: string): string {
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
}

function applyArgs(body: string, args: string): string {
  const positional = args.trim() ? args.trim().split(/\s+/) : []
  let out = body.replace(/\$ARGUMENTS/g, args).replace(/\$([1-9])/g, (_, d: string) => positional[Number(d) - 1] || '')
  if (!/\$ARGUMENTS|\$[1-9]/.test(body) && args.trim()) out = `${out.trimEnd()}\n\n${args.trim()}\n`
  return out
}

export async function expandAgentSlash(
  engine: AgentEngineName,
  name: string,
  args: string,
  cwd: string,
  opts: { home?: string } = {}
): Promise<{ ok: boolean; prompt?: string; error?: string }> {
  if (!NAME_RE.test(name)) return { ok: false, error: '命令名不合法' }
  const items = await listAgentSlash(engine, cwd, opts)
  const item = items.find((i) => i.name === name) || items.find((i) => i.name.toLowerCase() === name.toLowerCase())
  if (!item) return { ok: false, error: `未找到命令或技能：/${name}` }
  if (item.kind === 'skill') {
    return {
      ok: true,
      prompt: `请使用「${item.name}」技能完成下面的任务。\n\n任务：\n${args.trim() || '（无额外参数，按技能说明执行）'}\n\n（技能定义文件：${item.path}。如果 Skill 工具中没有该名称，请直接读取这个文件并按其中步骤执行。）`
    }
  }
  let text = ''
  try { text = await readFile(item.path, 'utf8') } catch (e) {
    return { ok: false, error: `读取命令失败：${(e as Error)?.message || String(e)}` }
  }
  const body = applyArgs(stripFrontmatter(text).trim(), args).trim()
  if (!body) return { ok: false, error: `命令内容为空：/${item.name}` }
  return { ok: true, prompt: body }
}
