// X Article（FxTwitter tweet.article）→ Markdown：标题层级、列表、引用、代码、链接、图片。
import { articleToMarkdown } from '../src/main/x-article.ts'

let passed = 0
const ok = (cond: unknown, msg: string): void => {
  if (cond) { passed++ } else { console.error(`❌ ${msg}`); process.exit(1) }
}

const md = articleToMarkdown({
  title: '测试文章',
  cover_image: { original_img_url: 'https://img.test/cover.jpg' },
  content: {
    blocks: [
      { type: 'header-one', text: '一级标题' },
      { type: 'unstyled', text: '普通段落，带一个链接。', entityRanges: [{ key: 0, offset: 8, length: 2 }] },
      { type: 'header-two', text: '二级标题' },
      { type: 'unordered-list-item', text: '第一项' },
      { type: 'unordered-list-item', text: '嵌套项', depth: 1 },
      { type: 'ordered-list-item', text: '有序项' },
      { type: 'blockquote', text: '引用内容' },
      { type: 'code-block', text: 'const x = 1\nconsole.log(x)' },
      { type: 'unstyled', text: '加粗与斜体', inlineStyleRanges: [{ style: 'BOLD', offset: 0, length: 2 }, { style: 'ITALIC', offset: 3, length: 2 }] },
      { type: 'atomic', text: ' ', entityRanges: [{ key: 1 }] }
    ],
    entityMap: {
      '0': { type: 'LINK', data: { url: 'https://example.com/a' } },
      '1': { type: 'IMAGE', data: { src: 'https://img.test/body.png' } }
    }
  }
})

ok(md.includes('# 一级标题'), '保留一级标题')
ok(md.includes('## 二级标题'), '保留二级标题')
ok(md.includes('[链接](https://example.com/a)'), '链接实体转 Markdown')
ok(md.includes('- 第一项'), '无序列表')
ok(md.includes('  - 嵌套项'), '保留列表缩进')
ok(md.includes('1. 有序项'), '有序列表')
ok(md.includes('> 引用内容'), '引用块')
ok(md.includes('```\nconst x = 1\nconsole.log(x)\n```'), '代码块')
ok(md.includes('**加粗**') && md.includes('*斜体*'), '行内样式')
ok(md.includes('![](https://img.test/body.png)'), 'atomic 图片实体')
ok(articleToMarkdown({ content: {} }) === '', '空 article 返回空串')

// 真实 X Article：entityMap 是 [{key,value}] 数组，MEDIA 实体只给 mediaItems[].mediaId，
// 图片 URL 在 article.media_entities。按数组下标取会拿错实体，图片全丢。
const realShape = articleToMarkdown({
  media_entities: [{ media_id: '42', media_info: { original_img_url: 'https://pbs.twimg.com/media/real.jpg' } }],
  content: {
    blocks: [
      { type: 'unstyled', text: '正文' },
      { type: 'atomic', text: ' ', entityRanges: [{ key: 4, offset: 0, length: 1 }] }
    ],
    entityMap: [
      { key: '12', value: { type: 'TWEMOJI', data: { url: 'https://abs.twimg.com/emoji/v2/svg/1f4a1.svg' } } },
      { key: '4', value: { type: 'MEDIA', data: { mediaItems: [{ mediaId: '42' }] } } }
    ]
  }
})
ok(realShape.includes('![](https://pbs.twimg.com/media/real.jpg)'), '数组 entityMap + media_entities 解析图片')

// MARKDOWN 实体（实操模板）必须作为代码/文本保留，而不是丢掉
const withMarkdownEntity = articleToMarkdown({
  content: {
    blocks: [{ type: 'atomic', text: ' ', entityRanges: [{ key: 1 }] }],
    entityMap: [{ key: '1', value: { type: 'MARKDOWN', data: { markdown: '```text\n模板内容\n```' } } }]
  }
})
ok(withMarkdownEntity.includes('模板内容'), 'MARKDOWN 实体保留')

// 真实长文里 t.co 短链不应替代正文；这里只验证解析器不会把 20k 正文截断
const long = articleToMarkdown({ content: { blocks: Array.from({ length: 500 }, (_, i) => ({ type: 'unstyled', text: `第 ${i} 段正文` })) } })
ok(long.length > 4000 && long.includes('第 499 段正文'), '长文章完整保留')

console.log(`x-article tests passed: ${passed}`)
