// Markdown → 富文本 HTML（用于"复制富文本"，粘进飞书/Word 保留排版）。轻量，覆盖便签常用语法。

export function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function escAttr(s: string): string {
  return escHtml(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

/** URL 协议白名单：仅 http/https；图片额外放行 data:image。image=true 时不合格返回 null。 */
export function safeUrl(url: string, image = false): string | null {
  const u = url.trim()
  if (/^https?:\/\//i.test(u)) return u
  if (image && /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(u)) return u.replace(/\s/g, '')
  return null
}

/** 行内：**粗体** / `代码` / [文字](链接) / 裸链接 / [[双链]] */
function inline(text: string): string {
  let t = escHtml(text)
  t = t.replace(/\[\[([^\]]+)\]\]/g, '<b>$1</b>')
  t = t.replace(/`([^`]+)`/g, '<code style="background:#f2f2f2;padding:1px 4px;border-radius:3px;font-family:Consolas,monospace">$1</code>')
  t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_m, label: string, url: string) => {
    const safe = safeUrl(url.replace(/&amp;/g, '&'))
    return safe ? `<a href="${escAttr(safe)}">${label}</a>` : label
  })
  t = t.replace(/(^|[^"(])(https?:\/\/[^\s<]+)/g, (_m, prefix: string, url: string) => {
    const raw = url.replace(/&amp;/g, '&')
    const safe = safeUrl(raw)
    return safe ? `${prefix}<a href="${escAttr(safe)}">${escHtml(raw)}</a>` : `${prefix}${escHtml(raw)}`
  })
  return t
}

/** 从图片语法括号内取 URL：支持 "title"、<url> 与成对括号，导出/预览共用 */
export function parseImageTarget(raw: string): string | null {
  let s = raw.trim()
  const titled = /^(.*?)\s+("[^"]*"|'[^']*'|\([^)]*\))\s*$/.exec(s)
  if (titled) s = titled[1].trim()
  if (s.startsWith('<') && s.endsWith('>')) s = s.slice(1, -1).trim()
  return s || null
}

/** 图片行：支持可选 title 与 URL 内括号；失败返回 null（按普通文本渲染，绝不卡循环） */
function parseImageLine(line: string): { alt: string; src: string } | null {
  const m = /^!\[([^\]]*)\]\((.*)\)\s*$/.exec(line)
  if (!m) return null
  const src = parseImageTarget(m[2])
  return src ? { alt: m[1], src } : null
}

/** Markdown → HTML 字符串 */
export function mdToHtml(md: string): string {
  const lines = (md || '').replace(/\r\n/g, '\n').split('\n')
  const out: string[] = []
  let i = 0
  // 迭代上限兜底：任何分支忘记推进 i 都不能把渲染进程转死（曾因图片行不匹配 OOM）
  let guard = 0
  while (i < lines.length && guard++ <= lines.length * 3) {
    const line = lines[i]
    if (/^```/.test(line)) {
      const buf: string[] = []
      i++
      while (i < lines.length && !/^```/.test(lines[i])) { buf.push(lines[i]); i++ }
      i++
      out.push(`<pre style="background:#f5f5f5;padding:8px 10px;border-radius:6px;font-family:Consolas,monospace;font-size:13px;overflow:auto"><code>${escHtml(buf.join('\n'))}</code></pre>`)
      continue
    }
    const img = parseImageLine(line)
    if (img) {
      const src = safeUrl(img.src, true)
      if (src) out.push(`<img src="${escAttr(src)}" alt="${escAttr(img.alt)}" style="max-width:100%"/>`)
      // 相对路径/非法协议不静默丢行：按普通文本保留原文
      else out.push(`<p style="margin:4px 0;line-height:1.6">${inline(line)}</p>`)
      i++
      continue
    }
    const bq = line.match(/^>\s?(.*)/)
    if (bq) {
      const buf: string[] = []
      while (i < lines.length && /^>\s?/.test(lines[i])) { buf.push(lines[i].replace(/^>\s?/, '')); i++ }
      out.push(`<blockquote style="border-left:3px solid #ccc;margin:6px 0;padding-left:10px;color:#666">${buf.map(inline).join('<br/>')}</blockquote>`)
      continue
    }
    const h = line.match(/^(#{1,4})\s+(.*)/)
    if (h) { const lv = h[1].length + 1; out.push(`<h${lv}>${inline(h[2])}</h${lv}>`); i++; continue }
    // 表格：表头 + 分隔行（| --- | :---: |）；导出 PDF/富文本时保留表格结构
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1]) && /^\s*\|?\s*:?-{2,}[^\n]*\|/.test(lines[i + 1])) {
      const splitRow = (row: string): string[] => {
        const trimmed = row.trim().replace(/^\|/, '').replace(/\|$/, '')
        // 转义竖线 \| 不是列分隔符（保留原文，显示时再还原）
        return trimmed.split(/(?<!\\)\|/).map((cell) => cell.trim())
      }
      const alignOf = (cell: string): 'left' | 'center' | 'right' => {
        const t = cell.replace(/\s/g, '')
        if (/^:-+:$/.test(t)) return 'center'
        if (/-+:$/.test(t)) return 'right'
        return 'left'
      }
      const header = splitRow(line)
      const aligns = splitRow(lines[i + 1]).map(alignOf)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() && !/^\s*```/.test(lines[i])) {
        rows.push(splitRow(lines[i])); i++
      }
      // 列数按全表最大列数取：数据行多出的单元格不再被丢掉
      const cols = Math.max(header.length, ...rows.map((r) => r.length), aligns.length)
      const cellStyle = (c: number): string => `border:1px solid #ddd;padding:5px 8px;text-align:${aligns[c] || 'left'}`
      const th = Array.from({ length: cols }, (_, c) => `<th style="${cellStyle(c)};background:#f7f7f7">${inline((header[c] || '').replace(/\\\|/g, '|'))}</th>`).join('')
      const trs = rows.map((row) => `<tr>${Array.from({ length: cols }, (_, c) => `<td style="${cellStyle(c)}">${inline((row[c] || '').replace(/\\\|/g, '|'))}</td>`).join('')}</tr>`).join('')
      out.push(`<table style="border-collapse:collapse;margin:6px 0;font-size:13px"><thead><tr>${th}</tr></thead><tbody>${trs}</tbody></table>`)
      continue
    }
    const li = line.match(/^\s*(?:[-*]|\d+[.)])\s+(.*)/)
    if (li) {
      const ordered = /^\s*\d+[.)]\s+/.test(line)
      const items: string[] = []
      while (i < lines.length) {
        const m = lines[i].match(/^\s*(?:[-*]|\d+[.)])\s+(.*)/)
        if (!m || /^\s*\d+[.)]\s+/.test(lines[i]) !== ordered) break
        items.push(`<li>${inline(m[1])}</li>`)
        i++
      }
      const tag = ordered ? 'ol' : 'ul'
      out.push(`<${tag} style="margin:4px 0;padding-left:22px">${items.join('')}</${tag}>`)
      continue
    }
    if (!line.trim()) { i++; continue }
    // 先推进当前行再判断续行：以 ![ 开头但不构成合法图片的行曾让 i 原地不动（死循环 + OOM）
    const buf: string[] = [line.trim()]
    i++
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|```|>\s?|!\[|\s*(?:[-*]|\d+[.)])\s)/.test(lines[i])) { buf.push(lines[i].trim()); i++ }
    out.push(`<p style="margin:4px 0;line-height:1.6">${inline(buf.join(' '))}</p>`)
  }
  return out.join('\n')
}
