// WP-10 多提供方装配的纯逻辑：settings.providers（额外循环运行时）→ 装配计划。
// 诚实能力边界（主进程装配与 UI 都以此为口径）：额外提供方只有「监控快照 + 拍板（answer/resolve）
// + 规则 pause/resume/run」；验证门/冻结/预算只作用于本机 autoloop（现有判定不动）；
// 远程实例不读写本机规则文件（照既有 remoteRulesDenied 语义），也不走本机 CLI 兜底。
// raw-node 可加载（scripts/test-super-multi-provider.ts 直跑）：无任何运行时 import。

import type { SuperAgentSettings } from './protocol'

/** 单个额外提供方的配置项（与 protocol 的 providers 数组元素同形） */
export type SuperProviderEntry = NonNullable<SuperAgentSettings['providers']>[number]

/** 额外提供方上限（本机 autoloop 不占名额；防失控轮询与请求面） */
export const MAX_EXTRA_PROVIDERS = 8

/** 被跳过的项：id/原因供 console.warn 与测试断言 */
export interface SkippedProvider {
  id: string
  reason: string
}

export interface ProviderPlan {
  /** 装配清单（已去重/过滤/裁上限；顺序 = settings 顺序） */
  items: SuperProviderEntry[]
  skipped: SkippedProvider[]
}

/** id 自动 slug：小写、只留字母数字与 -_，其余折叠成 -，截 40 字符。空入参 → 空串（调用方判空） */
export function slugifyProviderId(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
}

const clampPoll = (v: unknown): number => {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : 0
  return Math.max(5, Math.min(120, n || 15))
}

/** 计划装配：去重（同 id 保留首个）、与本机 autoloop 的 id 冲突检测、空 url 过滤、上限裁剪。永不抛错。 */
export function planProviders(entries: SuperAgentSettings['providers'] | undefined | null): ProviderPlan {
  const items: SuperProviderEntry[] = []
  const skipped: SkippedProvider[] = []
  if (!Array.isArray(entries)) return { items, skipped }
  const seen = new Set<string>()
  for (let i = 0; i < entries.length; i++) {
    const raw = entries[i]
    const e = (raw && typeof raw === 'object' ? raw : null) as Partial<SuperProviderEntry> | null
    const rawId = typeof e?.id === 'string' ? e.id : ''
    // id 缺省时从 label/url 推导（UI 里是"自动 slug"，这里兜住手改配置文件的人）
    const id = slugifyProviderId(rawId || (typeof e?.label === 'string' ? e.label : '') || (typeof e?.url === 'string' ? e.url : ''))
    if (!id) { skipped.push({ id: rawId || `#${i}`, reason: 'id 无效（slug 化后为空）' }); continue }
    if (id === 'autoloop') { skipped.push({ id, reason: '与本机中台 id 冲突（autoloop 为保留 id）' }); continue }
    if (seen.has(id)) { skipped.push({ id, reason: 'id 重复（保留首个）' }); continue }
    const url = typeof e?.url === 'string' ? e.url.trim() : ''
    if (!url) { skipped.push({ id, reason: 'url 为空' }); continue }
    if (items.length >= MAX_EXTRA_PROVIDERS) { skipped.push({ id, reason: `超出上限 ${MAX_EXTRA_PROVIDERS} 个` }); continue }
    seen.add(id)
    items.push({
      id,
      label: (typeof e?.label === 'string' && e.label.trim()) || id,
      url,
      key: typeof e?.key === 'string' ? e.key : '',
      pollMs: clampPoll(e?.pollMs)
    })
  }
  return { items, skipped }
}
