// 网页正文 → Markdown（零依赖，可被 raw-node 直载）。
// 目标不是“完美正文识别”，而是剪藏时不丢图、不把导航/脚本糊进正文：
// 优先 <article>/<main>，保留标题层级、段落、列表、引用、代码块与图片绝对 URL。

const decode = (s: string): string =>
  s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => {
      const n = parseInt(h, 16)
      return Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''
    })
    .replace(/&#(\d+);/g, (_, d) => {
      const n = Number(d)
      return Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''
    })
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")

const attr = (tag: string, name: string): string => {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))
  return m ? decode(m[1] ?? m[2] ?? m[3] ?? '').trim() : ''
}

const absolute = (src: string, base: string): string => {
  const clean = src.trim().replace(/^['"]|['"]$/g, '')
  if (!clean || /^data:/i.test(clean)) return ''
  if (/^https?:\/\//i.test(clean)) return clean
  if (clean.startsWith('//')) return `https:${clean}`
  try { return new URL(clean, base).href } catch { return '' }
}

/** 从 srcset 里挑最宽的一张（没有 width 描述就取最后一张，通常是高分辨率） */
const bestFromSrcset = (srcset: string): string => {
  const parts = srcset.split(',').map((part) => part.trim()).filter(Boolean)
  if (!parts.length) return ''
  let best = parts[parts.length - 1]
  let bestW = -1
  for (const part of parts) {
    const m = part.match(/^(\S+)\s+(\d+)w$/i)
    const w = m ? Number(m[2]) : 0
    if (w >= bestW) { bestW = w; best = m ? m[1] : part.split(/\s+/)[0] }
  }
  return best
}

const imageSrc = (tag: string): string => {
  const src = attr(tag, 'data-src') || attr(tag, 'data-original') || attr(tag, 'data-lazy-src') || attr(tag, 'data-actualsrc') || attr(tag, 'src')
  if (src) return src
  return bestFromSrcset(attr(tag, 'srcset') || attr(tag, 'data-srcset'))
}

const isTinyImage = (tag: string): boolean => {
  const w = Number(attr(tag, 'width'))
  const h = Number(attr(tag, 'height'))
  return (Number.isFinite(w) && w > 0 && w <= 2) || (Number.isFinite(h) && h > 0 && h <= 2)
}

/** 行内 HTML → Markdown：先处理 a/img/code，再去掉剩余标签 */
function inline(html: string, base: string): string {
  let s = html
  s = s.replace(/<img\b[^>]*>/gi, (tag) => {
    if (isTinyImage(tag)) return ''
    const src = absolute(imageSrc(tag), base)
    if (!src) return ''
    const alt = attr(tag, 'alt').replace(/[\[\]]/g, '')
    return `![${alt}](${src})`
  })
  s = s.replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, (tag, body: string) => {
    const href = absolute(attr(tag, 'href'), base)
    const text = String(body).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    if (!href || !text || /^javascript:/i.test(href)) return text
    return `[${text}](${href})`
  })
  s = s.replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, '**$1**')
  s = s.replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, '*$1*')
  s = s.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, '`$1`')
  s = s.replace(/<br\s*\/?>/gi, '\n')
  s = s.replace(/<[^>]+>/g, ' ')
  return decode(s).replace(/[ \t]{2,}/g, ' ').trim()
}

const block = (html: string, base: string): string => {
  const codes: string[] = []
  let s = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, '')
    .replace(/<(?:nav|header|footer|aside)\b[\s\S]*?<\/(?:nav|header|footer|aside)>/gi, '')
  // 代码块先抽成占位符，避免被后面的标签清理吃掉；最后按原位置还原
  s = s.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, body: string) => {
    const code = decode(String(body).replace(/<[^>]+>/g, '').replace(/^\n+|\n+$/g, ''))
    const token = `\n\n\u0000CODE${codes.length}\u0000\n\n`
    codes.push(code)
    return token
  })
  // 按原顺序把块级标签换成换行/前缀，再交给 inline 处理行内元素与图片
  s = s
    .replace(/<h([1-6])\b[^>]*>/gi, (_m, level: string) => `\n\n${'#'.repeat(Number(level))} `)
    .replace(/<\/h[1-6]>/gi, '\n\n')
    .replace(/<blockquote\b[^>]*>/gi, '\n> ')
    .replace(/<\/blockquote>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/li>/gi, '\n')
    .replace(/<figcaption\b[^>]*>/gi, '\n*')
    .replace(/<\/figcaption>/gi, '*\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|section|article|main|tr|table|ul|ol|figure)>/gi, '\n\n')
    .replace(/<(?:p|div|section|article|main|figure)\b[^>]*>/gi, '')
  s = inline(s, base)
  for (let i = 0; i < codes.length; i += 1) {
    s = s.replace(`\u0000CODE${i}\u0000`, `\n\n\`\`\`\n${codes[i]}\n\`\`\`\n\n`)
  }
  return s.replace(/\n{3,}/g, '\n\n').replace(/[ \t]+\n/g, '\n').trim()
}

export interface ArticleExtract {
  title: string
  markdown: string
}

export function extractArticle(html: string, url: string): ArticleExtract {
  const rawTitle = decode(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '')
    .replace(/\s+/g, ' ').trim()
  const ogTitle = decode(html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']*)["']/i)?.[1] || '')
  const title = (ogTitle || rawTitle).slice(0, 120)
  // 正文容器优先级：article → main → body
  const article = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1]
  const main = article || html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1]
  const body = main || html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1] || html
  const markdown = block(body, url)
  return { title, markdown: markdown.slice(0, 60_000) }
}
