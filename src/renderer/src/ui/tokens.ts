// 设计令牌 v2 —— 全面转译 Apple（macOS/iOS）设计语言，仍消费 OKLCH 主题变量（--th/--th2/--ths/--cs/--css/--pl）。
//
// 核心转译规则：
//  1. 层级靠【填充明度阶梯】而非描边（Apple systemGroupedBackground 体系）——卡片无 1px 边框，
//     分隔一律用发型线（hairline）；描边只出现在浮层与需要强调的交互件上。
//  2. 文字墨色对齐 iOS label 四级（label / secondaryLabel / tertiaryLabel / quaternaryLabel）。
//  3. 圆角对齐 Apple 连续圆角观感：按钮 10、卡片/分组 13、浮层 18、面板 28、胶囊 999。
//  4. 排版对齐 SF：标题负字距（-0.01 ~ -0.024em）、小节标签 footnote 大写宽字距、数字 tabular-nums。
//  5. 按压反馈对齐 iOS：以透明度下沉为主（0.55），缩放极轻（0.98）；macOS hover 只改填充亮度。
import type React from 'react'

/* ---------------- 基础尺度 ---------------- */

/** 圆角（Apple 连续圆角观感阶梯） */
export const R = {
  /** 小件：徽标、小图标砖 */
  sm: 7,
  /** 按钮、输入框 */
  md: 10,
  /** 卡片、分组列表容器（iOS inset grouped） */
  lg: 13,
  /** 分区容器 */
  xl: 16,
  /** 浮层 */
  overlay: 18,
  /** 面板本体 */
  panel: 28,
  /** 胶囊 */
  pill: 999,
} as const

/** 间距 */
export const SP = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 28,
} as const

/** 字号阶梯（SF Text 阶梯） */
export const FS = {
  /** caption2：键提示、最弱辅助 */
  tiny: 10.5,
  /** caption1/footnote：元信息、辅助说明 */
  small: 11.5,
  /** subhead/正文小 */
  body: 13,
  /** callout/小标题 */
  subtitle: 14,
  /** title3/节标题 */
  title: 15.5,
  /** title2/大标题 */
  big: 20,
  /** title1/特大数字 */
  hero: 26,
} as const

/* ---------------- 颜色（消费 OKLCH 主题变量） ---------------- */

/** 强调色（主色相，浅色主题会自动压低明度以保持文字/控件对比） */
export const accent = (lightness = 0.82, alpha = 1): string =>
  `oklch(calc(${lightness} + var(--accent1-l-shift, var(--accent-l-shift, 0))) var(--accent-c, calc(0.16 * var(--cs, 1))) var(--th) / ${alpha})`

/** 强调色文字：与 accent() 同签名，但浅色主题下把明度钳到"作为文字可读"的上限。
    原因：accent() 的明度参数是按深色主题设计的（深色下 accent-l-shift ≈ 0），浅色下同一 shift 为负，
    默认 0.82 落到 0.54、传 0.85 落到 0.57，叠在浅色面板上只有 2.4–2.9:1，小字号文字明显吃力。
    深色主题下 --accent-text-max-l = 1，行为与 accent() 完全一致。
    始终为深底的局部表面（终端预览、放映遮罩、拖拽遮罩）需局部把该变量重置为 1。 */
export const accentText = (lightness = 0.82, alpha = 1): string =>
  `oklch(min(calc(${lightness} + var(--accent1-l-shift, var(--accent-l-shift, 0))), var(--accent-text-max-l, 1)) var(--accent-c, calc(0.16 * var(--cs, 1))) var(--th) / ${alpha})`

/** 强调色渐变副色 */
export const accent2 = (lightness = 0.82, alpha = 1): string =>
  `oklch(calc(${lightness} + var(--accent2-l-shift, var(--accent-l-shift, 0))) var(--accent2-c, calc(0.15 * var(--cs, 1))) var(--th2) / ${alpha})`

/** 文字墨色：对齐 iOS label 四级（1=label → 4=quaternaryLabel），轻微染主题色 */
export const ink = (level: 1 | 2 | 3 | 4 = 1): string => {
  const fallback = [0, 1, 0.6, 0.32, 0.18][level]
  const alpha = level === 1 ? '1' : `var(--ink-${level}-a, ${fallback})`
  return `oklch(var(--ink-l, 0.96) 0.008 var(--th) / ${alpha})`
}

/** 语义色（跨主题固定色相）明度经 --sem-text-max-l 钳制。
    这组明度（l≈0.7–0.8）是按深色面板选的：浅色主题下拿它当文字，实测只有 1.1–1.2:1
    （"今日 +3 XP"、"88"、"展开" 这类全都糊在浅底上），比任何可读底线都低。
    钳到 0.40 后与 accentText() 同档（实测 ≈4.5:1）。深色主题该变量为 1，
    取值与历史完全一致，零回归；浅色主题里描边/浅底填充也一起受益。
    始终为深底的局部表面（终端预览、放映遮罩、拖拽遮罩）需局部把该变量重置为 1。 */
const semColor = (lightness: number, chroma: number, hue: number): string =>
  `oklch(min(${lightness}, var(--sem-text-max-l, 1)) ${chroma} ${hue})`

export const sem = {
  /** 琥珀：警示/待处理 */
  warn: semColor(0.8, 0.13, 75),
  /** 红：危险/删除 */
  danger: semColor(0.7, 0.18, 25),
  /** 紫：专注 */
  focus: semColor(0.78, 0.12, 275),
  /** 绿：安静/完成 */
  calm: semColor(0.78, 0.11, 150),
  /** 蓝：运行中 */
  run: semColor(0.78, 0.13, 220),
} as const

/** 语义色的浅底填充 */
export const semBg = (color: string, alpha = 0.13): string =>
  `color-mix(in oklch, ${color} ${Math.round(alpha * 100)}%, transparent)`

/* ---------------- 填充阶梯（Apple 层级核心：fill 代替 border） ---------------- */

/** iOS systemFill 四级填充（染一丝主题色），1 最弱 → 4 最强 */
export const fill = (level: 1 | 2 | 3 | 4 = 2): string => {
  const alpha = [0, 0.05, 0.075, 0.11, 0.16][level]
  return `oklch(var(--fill-l, 0.96) 0.008 var(--th) / calc(${alpha} * var(--fill-k, 1)))`
}

/** 发型线分隔（Apple separator）：层级分界一律用它，不用 1px 实边框 */
export const hairline = (alpha = 0.09): string => `oklch(var(--line-l, 0.96) 0.006 var(--th) / ${alpha})`

/** 跨明暗主题的色相染色表面。浅色主题生成浅色彩纸，深色主题生成暗色玻璃。 */
export const tintSurface = (hue = 'var(--th)', alpha = 0.45, strong = false): string =>
  `oklch(var(--tint-${strong ? 'low' : 'hi'}-l, ${strong ? '0.2' : '0.3'}) 0.045 ${hue} / ${alpha})`

/** 任意色相上的可读强调色，避免浅色主题继续使用过亮文字。 */
export const hueAccent = (hue = 'var(--th)', chroma = 0.12, alpha = 1): string =>
  `oklch(var(--hue-accent-l, 0.84) ${chroma} ${hue} / ${alpha})`

/** 终端、截图遮罩等始终为深底的局部表面使用，不随全局浅色主题反转。 */
export const solidInk = (alpha = 1): string => `oklch(var(--solid-ink-l, 0.96) 0.008 var(--th) / ${alpha})`

/** 发型线分隔行样式（iOS 分组列表行分隔，左侧缩进对齐文字） */
export const separatorRow = (indent = 0): React.CSSProperties => ({
  height: 0.5,
  background: hairline(0.08),
  marginLeft: indent,
  border: 'none',
  flex: 'none',
})

/* ---------------- 层级表面（Elevation，填充制） ---------------- */

/** 柔和投影（Apple 式弥散阴影，无硬边） */
const softShadow = '0 10px 28px -12px rgb(0 0 0 / calc(0.4 * var(--shadow-k, 1)))'

export const surface = {
  /** 面板本体（vibrancy 毛玻璃） */
  panel: (): React.CSSProperties => ({
    background: 'oklch(var(--panel-l, 0.15) var(--surface-c, calc(0.02 * var(--css, 1))) var(--ths) / var(--glass-a, 0.97))',
    backdropFilter: 'blur(var(--glass-blur, 30px)) saturate(180%)',
  }),
  /** 分区容器：最弱填充，圈定一组内容 */
  section: (): React.CSSProperties => ({
    background: fill(1),
    borderRadius: R.xl,
  }),
  /** 卡片：填充制（无 1px 边框），hover 靠填充变亮（ai-card） */
  card: (highlight = false): React.CSSProperties => ({
    background: highlight
      ? 'linear-gradient(180deg, oklch(0.3 0.06 75 / 0.2), oklch(0.25 0.045 75 / 0.11))'
      : fill(2),
    border: highlight ? '0.5px solid oklch(0.8 0.13 75 / 0.4)' : `0.5px solid ${hairline(0.035)}`,
    borderRadius: R.lg,
    boxShadow: highlight
      ? '0 8px 24px -10px oklch(0.6 0.12 75 / 0.3)'
      : 'inset 0 0.5px 0 oklch(var(--fill-l, 0.96) 0 var(--th) / 0.035)',
  }),
  /** 内嵌井：输入框、代码块（比面板深，下凹感） */
  inset: (): React.CSSProperties => ({
    background: 'oklch(var(--inset-l, 0.1) calc(0.012 * var(--css, 1)) var(--ths) / calc(0.48 * var(--fill-k, 1)))',
    border: `0.5px solid ${hairline(0.06)}`,
    borderRadius: R.md,
  }),
  /** 浮层（弹层/下拉）：最实的玻璃 + 发型线描边 + 弥散深影 */
  overlay: (): React.CSSProperties => ({
    background: 'oklch(var(--overlay-l, 0.2) calc(0.025 * var(--css, 1)) var(--ths) / var(--glass-a, 0.97))',
    backdropFilter: 'blur(calc(var(--glass-blur, 30px) + 6px)) saturate(180%)',
    border: `0.5px solid ${hairline(0.12)}`,
    borderRadius: R.overlay,
    boxShadow: '0 28px 60px -18px rgb(0 0 0 / calc(0.6 * var(--shadow-k, 1))), 0 2px 8px rgb(0 0 0 / calc(0.25 * var(--shadow-k, 1)))',
  }),
  /** iOS 分组列表（inset grouped）：容器填充 + 行内 hairline 分隔 */
  group: (): React.CSSProperties => ({
    background: fill(2),
    borderRadius: R.lg,
    overflow: 'hidden',
  }),
} as const

/** 弥散软阴影（卡片浮起等场景） */
export const shadowSoft = softShadow

/* ---------------- 文字角色（SF 排版：字距拉开层级） ---------------- */

export const text = {
  /** 大标题（title2，负字距） */
  bigTitle: (): React.CSSProperties => ({ fontSize: FS.big, fontWeight: 700, color: ink(1), letterSpacing: '-0.022em' }),
  /** 节标题（title3，负字距） */
  title: (): React.CSSProperties => ({ fontSize: FS.title, fontWeight: 700, color: ink(1), letterSpacing: '-0.014em' }),
  /** 小标题/强调行（headline） */
  subtitle: (): React.CSSProperties => ({ fontSize: FS.subtitle, fontWeight: 600, color: ink(1), letterSpacing: '-0.008em' }),
  /** 正文 */
  body: (): React.CSSProperties => ({ fontSize: FS.body, fontWeight: 400, color: ink(1), letterSpacing: '-0.004em' }),
  /** 次要说明（secondaryLabel） */
  dim: (): React.CSSProperties => ({ fontSize: FS.small, fontWeight: 400, color: ink(2), letterSpacing: '-0.002em' }),
  /** 幽灵提示（tertiaryLabel） */
  faint: (): React.CSSProperties => ({ fontSize: FS.tiny, fontWeight: 400, color: ink(3) }),
  /** 小组标签（iOS 分组头：footnote 大写宽字距，quaternary） */
  overline: (): React.CSSProperties => ({
    fontSize: FS.tiny,
    fontWeight: 600,
    color: ink(3),
    textTransform: 'uppercase',
    letterSpacing: '0.055em',
  }),
  /** 数字（等宽数字） */
  num: (size: number = FS.big): React.CSSProperties => ({ fontSize: size, fontWeight: 700, color: ink(1), fontVariantNumeric: 'tabular-nums', letterSpacing: '-0.014em' }),
  /** 等宽代码 */
  mono: (size: number = FS.small): React.CSSProperties => ({
    fontSize: size,
    fontFamily: "'Cascadia Code', Consolas, ui-monospace, monospace",
    color: ink(2),
  }),
} as const

/* ---------------- 常用渐变 ---------------- */

export const gradient = {
  /** 主按钮/选中态：主题双色纵向渐变（上亮下实，Apple 式微妙） */
  primary: (): string =>
    `linear-gradient(180deg, ${accent(0.84)}, ${accent(0.72)})`,
  /** 品牌 logo 渐变（135° 主→副色相） */
  brand: (): string =>
    `linear-gradient(var(--gradient-angle, 135deg), ${accent(0.84)}, ${accent2(0.64)})`,
  /** 主按钮上的深色文字 */
  onPrimary: (): string => 'oklch(var(--on-primary-l, 0.16) 0.02 var(--th))',
} as const

/* ---------------- 动效令牌（CSS transition 用；framer-motion 预设在 motion.ts） ---------------- */

export const MOTION = {
  fast: '.16s',
  base: '.24s',
  slow: '.4s',
  ease: 'cubic-bezier(.22,.61,.36,1)',
  spring: 'cubic-bezier(.34,1.3,.64,1)',
} as const

/** 通用过渡 shorthand */
export const transition = (props = 'all', dur: string = MOTION.fast, ease: string = MOTION.ease): string =>
  `${props} ${dur} ${ease}`

/* ---------------- 提示词颜色标记 ---------------- */

/** 提示词库的颜色标记。key 是主进程 prompt-library-store 的白名单
    （amber/blue/green/purple/pink/gray——改名会丢数据），css 是展示用色值。
    语义色已被 semColor 钳制明度，浅色主题下同样可读。 */
export const promptMarkColors: { key: string; css: string }[] = [
  { key: 'amber', css: 'oklch(0.78 0.16 75)' },
  { key: 'blue', css: 'oklch(0.72 0.13 230)' },
  { key: 'green', css: 'oklch(0.75 0.14 155)' },
  { key: 'purple', css: 'oklch(0.72 0.14 300)' },
  { key: 'pink', css: 'oklch(0.74 0.14 350)' },
  { key: 'gray', css: 'oklch(0.65 0.02 90)' },
]

/* ---------------- 提示词工作台视觉令牌（v2.1 追加：只加不改，全部消费既有主题变量） ---------------- */

/** 按颜色 key 取提示词标记色（无标记/未知 key 返回 null）。key 白名单见 promptMarkColors（主进程 store 同源）。 */
export const promptMark = (key: string | undefined): string | null =>
  (key && promptMarkColors.find((c) => c.key === key)?.css) || null

/** 标记色加深（列表卡色条/色点的选中态）：同色相压暗 ~22%，只用于非文字元素。 */
export const promptMarkDeep = (css: string): string =>
  `color-mix(in oklch, ${css} 78%, black)`

/** 详情/编辑器头部 color-tinted hero 带底色：标记色 13% 平铺；无标记回退主题强调色 8%。
    文字一律走 ink/accentText 令牌，两主题下对带内文字对比均有富余（带体只占背景 8-14% 染色）。 */
export const promptHero = (mark: string | null): string =>
  mark ? semBg(mark, 0.13) : semBg(accent(), 0.08)

/** 比面板深一档的分栏底色（详情/阅读栏的"内容井"）：消费 --panel-low-l，
    深色主题比面板沉 0.025、浅色主题沉 0.055（自动随主题翻转），供 PromptsTab 三栏层次与窄档详情层用。 */
export const paneRecessed = (alpha = 1): string =>
  `oklch(var(--panel-low-l, 0.12) var(--surface-c, calc(0.02 * var(--css, 1))) var(--ths) / ${alpha})`

/* ---------------- 字体栈（SF 优先，Windows 落 Segoe UI） ---------------- */

export const FONT_STACK = "-apple-system, 'SF Pro SC', 'SF Pro Text', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI', 'Microsoft YaHei', system-ui, sans-serif"
