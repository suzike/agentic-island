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
export type FxArticle = {
  title?: string
  cover_image?: { original_img_url?: string }
  content?: { blocks?: FxArticleBlock[]; entityMap?: Record<string, FxArticleEntity> | FxArticleEntity[] }
}

export function articleToMarkdown(article: FxArticle): string {
  const blocks = article.content?.blocks
  if (!Array.isArray(blocks) || !blocks.length) return ''
  const entityMap = article.content?.entityMap
  const entity = (key: number | undefined): FxArticleEntity | undefined =>
    key === undefined ? undefined : Array.isArray(entityMap) ? entityMap[key] : entityMap?.[String(key)]
  const inline = (block: FxArticleBlock): string => {
    let text = String(block.text || '')
    // 从后往前插入标记，避免前面的插入改变后面 range 的 offset
    const ranges = [
      ...(block.entityRanges || []).map((r) => ({ ...r, kind: 'entity' as const })),
      ...(block.inlineStyleRanges || []).map((r) => ({ ...r, kind: 'style' as const, style: r.style }))
    ].sort((a, b) => (b.offset || 0) - (a.offset || 0))
    for (const r of ranges) {
      const start = Math.max(0, Math.min(text.length, r.offset || 0))
      const end = Math.max(start, Math.min(text.length, start + (r.length || 0)))
      if (start === end) continue
      const segment = text.slice(start, end)
      let wrapped = segment
      if (r.kind === 'style') {
        const style = String(r.style || '').toUpperCase()
        if (style === 'BOLD') wrapped = `**${segment}**`
        else if (style === 'ITALIC') wrapped = `*${segment}*`
        else if (style === 'CODE') wrapped = `\`${segment}\``
      } else {
        const e = entity(r.key)
        const type = String(e?.type || '').toUpperCase()
        if (type === 'LINK') {
          const url = String(e?.data?.url || '')
          if (/^https?:\/\//i.test(url)) wrapped = `[${segment}](${url})`
        }
      }
      text = text.slice(0, start) + wrapped + text.slice(end)
    }
    return text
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
      // 图片/媒体通常没有 text，正文在 entityRanges 指向的 entityMap 里
      for (const r of block.entityRanges || []) {
        const e = entity(r.key)
        const type2 = String(e?.type || '').toUpperCase()
        const src = String(e?.data?.src || e?.data?.url || e?.data?.original_img_url || '')
        if ((type2 === 'IMAGE' || type2 === 'MEDIA') && /^https?:\/\//i.test(src)) out.push(`![](${src})`)
        else if (text) out.push(text)
      }
    } else if (text) out.push(text)
  }
  return out.join('\n\n').replace(/\n{3,}/g, '\n\n').trim()
}
