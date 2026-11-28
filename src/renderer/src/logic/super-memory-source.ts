// 循环记忆 → 第二大脑检索的桥（§F.3-5 沉淀链最后一环：知识库可检索）。
// super 规则的操作偏好记忆文件（userData/super/memory/<规则名>.md）在此成为可检索来源：
// 标签「循环记忆」、标题「循环记忆 · <规则名>」，命中后跳转循环分区对应规则。
// raw-node 测试约束 + 渲染层纯净约束：本文件顶层零 import、不认识 node 内建——
// 文件系统经 SuperMemoryIo 注入（同 fetchCaldav(cfg, parseIcs) 先例）；调用方传
// `import('node:fs/promises')` 的 {readdir, readFile, stat} 即可（见 scripts/test-super-memory-source.ts）。
// 现网列表走既有 super-memory-list IPC（index.ts，主进程直读磁盘）；本模块的列表逻辑供
// 主进程复用与离线测试（坏文件跳过语义比 IPC 现实现更细：单文件失败只跳过自身）。

/** 与 node:fs readdir(withFileTypes) 结构兼容的最小 Dirent 视图 */
export interface SuperMemoryDirent {
  name: string
  isFile: () => boolean
}

/** 文件系统最小端口：传 `import('node:fs/promises')` 的同名函数即可 */
export interface SuperMemoryIo {
  readdir: (dir: string, opts: { withFileTypes: true }) => Promise<SuperMemoryDirent[]>
  readFile: (file: string, encoding: 'utf8') => Promise<string>
  stat: (file: string) => Promise<{ mtimeMs: number }>
}

/** 一条循环记忆：rule=规则名（文件名去 .md）；md=记忆全文；updatedAt=mtime 毫秒（IPC 列表路径不带回，可缺省） */
export interface SuperMemoryItem {
  rule: string
  md: string
  updatedAt?: number
}

/** 第二大脑里的来源标签与标题格式（brain.ts 与记忆面板提示共用一份，避免两处漂移） */
export const SUPER_MEMORY_SOURCE_LABEL = '循环记忆'
export const superMemoryDocTitle = (rule: string): string => `${SUPER_MEMORY_SOURCE_LABEL} · ${rule}`

/**
 * 列出目录下的记忆文件（每文件 {rule, md, updatedAt=mtime}）。
 * 目录不存在=空表；单个坏文件（读失败/不是普通文件/无规则名）只跳过自身，绝不让整表失败。
 * 按 updatedAt 降序（最近提炼的记忆排前），同刻按规则名稳定排序。
 */
export async function listSuperMemory(dir: string, io: SuperMemoryIo): Promise<SuperMemoryItem[]> {
  let entries: SuperMemoryDirent[]
  try {
    entries = await io.readdir(dir, { withFileTypes: true })
  } catch {
    return [] // 目录不存在（还没写过任何记忆）= 空表，不是错误
  }
  const items: SuperMemoryItem[] = []
  for (const ent of entries) {
    if (!ent.name.endsWith('.md') || ent.name.length <= 3) continue // '.md' 本身没有规则名
    const rule = ent.name.slice(0, -3)
    try {
      if (!ent.isFile()) continue
      const file = `${dir}/${ent.name}` // node fs 在 Windows 也接受正斜杠，免去 path 依赖
      const [md, st] = await Promise.all([io.readFile(file, 'utf8'), io.stat(file)])
      items.push({ rule, md, updatedAt: st.mtimeMs })
    } catch { /* 坏文件跳过，不影响其余记忆 */ }
  }
  return items.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.rule.localeCompare(b.rule))
}

/** 查询分词：拉丁词（≥2 字符）+ CJK 2-gram——与 brain.ts 的 terms 同一策略，保持检索行为一致 */
function terms(q: string): string[] {
  const s = String(q || '').toLowerCase().trim()
  const out = new Set<string>()
  for (const w of s.match(/[a-z0-9]+/g) || []) if (w.length >= 2) out.add(w)
  const cjk = s.match(/[一-龥]+/g) || []
  for (const seg of cjk) {
    if (seg.length === 1) out.add(seg)
    for (let i = 0; i < seg.length - 1; i++) out.add(seg.slice(i, i + 2))
  }
  return [...out]
}

/**
 * 关键词检索记忆：命中（规则名或正文含任一分词）才返回，按命中词数降序；同分按 updatedAt 降序。
 * 空查询/无命中=空表（搜索语义：不回退最近条目，避免把未命中的记忆冒充结果）。
 */
export function searchSuperMemory(items: readonly SuperMemoryItem[], query: string, limit = 20): SuperMemoryItem[] {
  const ts = terms(query)
  if (!ts.length) return []
  return items
    .map((it) => {
      const low = `${it.rule}\n${it.md}`.toLowerCase()
      let score = 0
      for (const t of ts) if (low.includes(t)) score++
      return { it, score }
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || (b.it.updatedAt ?? 0) - (a.it.updatedAt ?? 0) || a.it.rule.localeCompare(b.it.rule))
    .slice(0, limit)
    .map((x) => x.it)
}
