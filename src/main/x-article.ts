// X Article（长文章）→ Markdown。FxTwitter 的 tweet.article.content 是 Draft.js 结构：
// blocks[] 带 type/text/entityRanges，图片/链接放在 entityMap。tweet.text 往往只有 t.co 链接，
// 所以剪藏 X 文章必须先展开这里，否则只会存下一段短推。
// 纯函数、无运行时依赖，可被 raw-node 测试直接加载。

export type FxArticleBlock = {
  type?: string
  text?: string
  depth?: number
  entityRanges?: { key?: number; offset?: number; length?: number }[]
  inlineStyleRanges?: { style?: string; offset?: number; length?: number }[]
}
export type FxArticleEntity = { type?: string; data?: Record<string, unknown> }
/** FxTwitter 的 entityMap 有两种形态：对象键值，或 [{key,value}] 数组（真实 X Article 常见后者）。 */
type FxEntityEntry = { key?: string | number; value?: FxArticleEntity }
export type FxArticleMedia = {
  media_id?: string
  media_info?: { original_img_url?: string }
}
export type FxArticle = {
  title?: string
  cover_image?: { original_img_url?: string }
  cover_media?: FxArticleMedia
  media_entities?: FxArticleMedia[] | Record<string, FxArticleMedia>
  content?: { blocks?: FxArticleBlock[]; entityMap?: Record<string, FxArticleEntity> | FxEntityEntry[] }
}

export function articleToMarkdown(article: FxArticle): string {
  const blocks = article.content?.blocks
  if (!Array.isArray(blocks) || !blocks.length) return ''
  const entityMap = article.content?.entityMap
  const entity = (key: number | undefined): FxArticleEntity | undefined => {
    if (key === undefined) return undefined
    if (!Array.isArray(entityMap)) return entityMap?.[String(key)]
    // 数组形态不是按下标，而是 [{key:"4",value:{...}}]；按下标取会拿到错实体（图片全丢）
    const hit = entityMap.find((entry) => String(entry?.key) === String(key))
    return hit?.value
  }
  const mediaUrl = (mediaId: string): string => {
    const list = Array.isArray(article.media_entities)
      ? article.media_entities
      : Object.values(article.media_entities || {}) as FxArticleMedia[]
    const media = list.find((item) => String(item?.media_id || '') === mediaId)
    const url = String(media?.media_info?.original_img_url || '')
    return /^https?:\/\//i.test(url) ? url : ''
  }
  const inline = (block: FxArticleBlock): string => {
    const raw = String(block.text || '')
    if (!block.entityRanges?.length && !block.inlineStyleRanges?.length) return raw
    // X 的 offset/length 按 Unicode code point 计数，而 JS 字符串按 UTF-16 code unit。
    // 含 emoji 的段落直接用 slice(offset) 会把粗体起点错到空格/半个 emoji 上，必须按 code point 分组。
    const chars = Array.from(raw)
    const styles = chars.map(() => new Set<string>())
    const links = new Array<string>(chars.length).fill('')
    const clamp = (n: number): number => Math.max(0, Math.min(chars.length, Math.floor(n)))
    for (const r of block.inlineStyleRanges || []) {
      const style = String(r.style || '').toUpperCase()
      if (!style) continue
      const start = clamp(r.offset || 0)
      const end = clamp(start + (r.length || 0))
      for (let i = start; i < end; i++) styles[i].add(style)
    }
    for (const r of block.entityRanges || []) {
      const e = entity(r.key)
      if (String(e?.type || '').toUpperCase() !== 'LINK') continue // TWEMOJI 等保留原字符
      const url = String(e?.data?.url || '')
      if (!/^https?:\/\//i.test(url)) continue
      const start = clamp(r.offset || 0)
      const end = clamp(start + (r.length || 0))
      for (let i = start; i < end; i++) links[i] = url
    }
    let out = ''
    let i = 0
    while (i < chars.length) {
      const key = `${[...styles[i]].sort().join('|')}|${links[i]}`
      let j = i + 1
      while (j < chars.length && `${[...styles[j]].sort().join('|')}|${links[j]}` === key) j += 1
      let segment = chars.slice(i, j).join('')
      const set = styles[i]
      if (set.has('CODE')) segment = `\`${segment}\``
      if (set.has('ITALIC')) segment = `*${segment}*`
      if (set.has('BOLD')) segment = `**${segment}**`
      if (links[i]) segment = `[${segment}](${links[i]})`
      out += segment
      i = j
    }
    return out
  }
  const out: string[] = []
  for (const block of blocks) {
    const type = String(block.type || 'unstyled').toLowerCase()
    const text = inline(block).trim()
    const depth = Math.max(0, Math.min(4, Number(block.depth) || 0))
    const indent = '  '.repeat(depth)
    if (type === 'header-one') out.push(`# ${text}`)
    else if (type === 'header-two') out.push(`## ${text}`)
    else if (type === 'header-three') out.push(`### ${text}`)
    else if (type === 'header-four') out.push(`#### ${text}`)
    else if (type === 'header-five') out.push(`##### ${text}`)
    else if (type === 'header-six') out.push(`###### ${text}`)
    else if (type === 'blockquote') out.push(`> ${text}`)
    else if (type === 'code-block') out.push(`\`\`\`\n${block.text || ''}\n\`\`\``)
    else if (type === 'unordered-list-item') out.push(`${indent}- ${text}`)
    else if (type === 'ordered-list-item') out.push(`${indent}1. ${text}`)
    else if (type === 'divider') out.push('---')
    else if (type === 'atomic') {
      // 图片/媒体通常没有 text，正文在 entityRanges 指向的 entityMap 里。
      // 真实 X Article 的 MEDIA 实体只给 mediaItems[].mediaId，图片 URL 在 article.media_entities。
      for (const r of block.entityRanges || []) {
        const e = entity(r.key)
        const data = e?.data || {}
        const type2 = String(e?.type || '').toUpperCase()
        const mediaItems = Array.isArray(data.mediaItems) ? (data.mediaItems as { mediaId?: string }[]) : []
        const mediaUrls = mediaItems.map((item) => mediaUrl(String(item?.mediaId || ''))).filter(Boolean)
        const direct = String(data.src || data.url || data.original_img_url || '')
        if (type2 === 'MEDIA' && mediaUrls.length) out.push(...mediaUrls.map((src) => `![](${src})`))
        else if ((type2 === 'IMAGE' || type2 === 'MEDIA') && /^https?:\/\//i.test(direct)) out.push(`![](${direct})`)
        else if (type2 === 'MARKDOWN' && typeof data.markdown === 'string' && data.markdown.trim()) out.push(data.markdown.trim())
        else if (text) out.push(text)
      }
    } else if (text) out.push(text)
  }
  return out.join('\n\n').replace(/\n{3,}/g, '\n\n').trim()
}
