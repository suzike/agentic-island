// RSS 抓取与解析（零依赖）：支持 RSS 2.0 与 Atom。用 electron net.fetch（走系统代理）。
// 解析尽力而为：title/link/时间/摘要；单源上限 30 条，异常源如实报错不拖垮其它源。
// electron/readBodyText 延迟导入：parseRss 保持纯函数，可被 raw-node 测试直接加载（项目约定）。

export interface RssItem {
  title: string
  link: string
  pubDate: number
  desc: string
}

const cp = (n: number): string => Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''
const decode = (s: string): string =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => cp(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => cp(Number(d)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')

const stripTags = (s: string): string => decode(s).replace(/<[^>]+>/g, ' ').replace(/\s{2,}/g, ' ').trim()

const tagText = (block: string, tag: string): string => {
  const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i'))
  return m ? m[1].trim() : ''
}

export function parseRss(xml: string, descLimit = 300, maxItems = 30): RssItem[] {
  const out: RssItem[] = []
  // RSS 2.0 <item> 或 Atom <entry>
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || []
  for (const b of blocks.slice(0, Math.max(0, Math.floor(maxItems)))) {
    const title = stripTags(tagText(b, 'title'))
    // 链接：RSS <link>text</link>；Atom <link href="..."/>（优先 rel=alternate）
    let link = decode(tagText(b, 'link'))
    if (!link || link.startsWith('<')) {
      const href = b.match(/<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["']/i) || b.match(/<link[^>]*href=["']([^"']+)["']/i)
      link = href ? decode(href[1]) : ''
    }
    const dateRaw = tagText(b, 'pubDate') || tagText(b, 'published') || tagText(b, 'updated') || tagText(b, 'dc:date')
    const ts = dateRaw ? Date.parse(dateRaw.trim()) : NaN
    // FxTwitter/xgo 等桥把长文全文放在 content:encoded；X 长文评分需要正文而不是 300 字摘要
    const desc = stripTags(tagText(b, 'content:encoded') || tagText(b, 'description') || tagText(b, 'summary') || tagText(b, 'content')).slice(0, descLimit)
    if (title && link) out.push({ title, link: link.trim(), pubDate: Number.isFinite(ts) ? ts : Date.now(), desc })
  }
  return out
}

export async function fetchRssFull(url: string): Promise<RssItem[]> {
  const { net } = await import('electron')
  const { readBodyText } = await import('./http-client')
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 20000)
  try {
    const res = await net.fetch(url, {
      signal: ctrl.signal,
      headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) agentic-island-rss', accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' }
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const xml = await readBodyText(res, 16 * 1024 * 1024)
    // 全文模式给 X 长文等多条目源更大窗口：只取前 30 条会让账号更早的长文永远进不了评分队列
    const items = parseRss(xml, 20_000, 100)
    if (!items.length && !/<(rss|feed|rdf)[\s>]/i.test(xml)) throw new Error('返回内容不是 RSS/Atom 订阅源')
    return items
  } finally {
    clearTimeout(timer)
  }
}

export async function fetchRss(url: string): Promise<RssItem[]> {
  const { net } = await import('electron')
  const { readBodyText } = await import('./http-client')
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 20000)
  try {
    const res = await net.fetch(url, {
      signal: ctrl.signal,
      headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) agentic-island-rss', accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' }
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const xml = await readBodyText(res, 8 * 1024 * 1024)
    const items = parseRss(xml)
    if (!items.length && !/<(rss|feed|rdf)[\s>]/i.test(xml)) throw new Error('返回内容不是 RSS/Atom 订阅源')
    return items
  } finally {
    clearTimeout(timer)
  }
}
