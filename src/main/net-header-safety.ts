// HTTP header values must be ByteStrings (Latin-1). Electron's net.fetch converts
// plain-object headers directly in native WebIDL, so patching Headers.prototype is not
// enough. Guard at the request boundary: drop non-Latin1 values for non-sensitive headers
// (e.g. Link metadata) and fail explicitly for credentials/signatures/validator headers.
// This prevents an uncaught TypeError in the main process from blocking the whole app.

const CONTROL = /[\x00-\x1f\x7f-\x9f]/
const NON_LATIN1 = /[^\x00-\xff]/

/** 敏感头出现非法值必须显式失败，绝不能悄悄改成 ? 后继续发送。 */
const SENSITIVE = /^(authorization|cookie|proxy-authorization|proxy-authenticate|set-cookie|signature|.*-signature|x-api-key|etag|if-.*|content-md5|digest|range|location)$/i

export interface HeaderGuardResult {
  headers?: HeadersInit
  /** 被丢弃的非敏感头名（只用于日志/诊断） */
  dropped: string[]
  /** 敏感头/控制字符的明确错误；有值时请求不应发出 */
  error?: string
}

export class HeaderValueError extends Error {}

const stringify = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

/** 纯函数：供单测和 fetch 包装共用；不修改传入对象。 */
export function guardHeaders(headers: HeadersInit | undefined): HeaderGuardResult {
  if (!headers) return { dropped: [] }
  const entries: [string, unknown][] = []
  if (Array.isArray(headers)) {
    for (const pair of headers) if (Array.isArray(pair) && pair.length >= 2) entries.push([String(pair[0]), pair[1]])
  } else if (typeof (headers as Headers).append === 'function' && typeof (headers as Headers).entries === 'function') {
    for (const [k, v] of (headers as Headers).entries()) entries.push([k, v])
  } else {
    for (const [k, v] of Object.entries(headers as Record<string, unknown>)) entries.push([k, v])
  }
  const out: Record<string, string | number> = {}
  const dropped: string[] = []
  for (const [name, value] of entries) {
    const text = stringify(value)
    // 非字符串原样交给原方法，避免 Symbol/自定义 toString 语义变化。
    if (text === undefined) { out[name] = value as string | number; continue }
    if (CONTROL.test(text)) return { dropped, error: `请求头 ${name} 含控制字符，已阻止发送` }
    if (!NON_LATIN1.test(text)) { out[name] = text; continue }
    if (SENSITIVE.test(name)) return { dropped, error: `请求头 ${name} 含非 Latin1 字符，已阻止发送` }
    dropped.push(name)
  }
  return { headers: out as unknown as HeadersInit, dropped }
}

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>
const lastWarn = new Map<string, number>()
const shouldWarn = (key: string): boolean => {
  const now = Date.now()
  if (now - (lastWarn.get(key) || 0) < 10_000) return false
  lastWarn.set(key, now)
  return true
}

function wrapFetch(original: FetchLike, label: string): FetchLike {
  return function (input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const guarded = guardHeaders(init?.headers)
    if (guarded.dropped.length) {
      let url = label
      try { const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url); url = u.origin + u.pathname } catch { /* keep label */ }
      if (shouldWarn(`${guarded.dropped.join(',')}|${url}`)) console.warn('[net] dropped non-Latin1 header name=%s url=%s', guarded.dropped.join(','), url)
    }
    if (guarded.error) return Promise.reject(new HeaderValueError(guarded.error))
    return original(input, init && guarded.headers ? { ...init, headers: guarded.headers } : init)
  }
}

/** 主进程 global fetch（autoloop / SuperEmit 走它）。幂等，模块加载时即可安装。 */
export function installSafeGlobalFetch(): void {
  const g = globalThis as unknown as { fetch?: FetchLike; __islandSafeFetch?: boolean }
  if (g.__islandSafeFetch || typeof g.fetch !== 'function') return
  try { g.fetch = wrapFetch(g.fetch, 'global-fetch'); g.__islandSafeFetch = true } catch { /* 不可写时保持原样 */ }
}

/** electron net.request（自动更新器走它；ClientRequest 的 ByteString 转换在这里）。 */
export async function installSafeNetRequest(): Promise<void> {
  const g = globalThis as unknown as { __islandSafeNetRequest?: boolean }
  if (g.__islandSafeNetRequest) return
  try {
    const { net } = await import('electron')
    const original = net.request.bind(net)
    net.request = ((options: Record<string, unknown>) => {
      const headers = (options as { headers?: HeadersInit }).headers
      const guarded = guardHeaders(headers)
      if (guarded.error) throw new HeaderValueError(guarded.error)
      return original(guarded.headers ? { ...options, headers: guarded.headers } : options)
    }) as typeof net.request
    g.__islandSafeNetRequest = true
  } catch { /* 包装失败不影响启动；调用方仍可能抛原始异常 */ }
}

/** electron net.fetch（RSS / LLM / GitHub / 日历走它）。 */
export async function installSafeNetFetch(): Promise<void> {
  const g = globalThis as unknown as { __islandSafeNetFetch?: boolean }
  if (g.__islandSafeNetFetch) return
  try {
    const { net } = await import('electron')
    net.fetch = wrapFetch(net.fetch.bind(net) as FetchLike, 'net-fetch') as typeof net.fetch
    g.__islandSafeNetFetch = true
  } catch { /* 包装失败不影响启动；调用方仍可能抛原始异常 */ }
}
