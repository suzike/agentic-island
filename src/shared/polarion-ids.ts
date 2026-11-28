// M4（v1.1 Polarion 需求闭环）共享纯逻辑：从自由文本里提取 Polarion 需求 ID。
// 两用约束：raw-node 测试（scripts/test-super-*.ts）与渲染层都会直接加载本文件——
// 所以这里不得有任何 import（连 node: 内置也不行），出问题只能返回兜底值，绝不抛错。
// 安全边界：文本来自 Agent/中台（不可信输入），pattern 来自规则配置（半可信）——
// 默认形态走 indexOf 前缀定位 + 手扫数字段的零回溯线性扫描；自定义 pattern 先静态筛掉
// 嵌套/相邻量词这类指数回溯形态（筛不过或编译失败一律回退默认），且输入预算收紧；
// 全程长度封顶、去重保序，任何畸形输入返回 []，绝不挂死主进程。

/** 默认需求 ID 形态：SPE23_LP1_TM_001 项目 systemrequirement 的前缀 + 数字 */
export const DEFAULT_REQUIREMENT_ID_PATTERN = 'LPTM-\\d+'

/** 单次提取的输入上限（超长截断；默认形态全程线性，预算只防"巨文本"不防回溯） */
const MAX_TEXT = 200_000
/** 自定义形态的输入预算更紧（正则路径无法静态证明线性，少给总比挂死好） */
const MAX_CUSTOM_TEXT = 20_000
/** 自定义 pattern 长度上限（超长直接回退默认） */
const MAX_PATTERN = 200
/** 输出去重封顶（展示行与读回对账都用不到更多） */
export const MAX_REQUIREMENT_IDS = 20

/**
 * 从文本提取需求 ID：去重保序、上限 20、超长输入截断。
 * pattern 非字符串/空白/超长/编译失败/疑似回溯形态时回退默认 'LPTM-\d+'，不抛错。
 */
export const extractRequirementIds = (text: string, pattern: string = DEFAULT_REQUIREMENT_ID_PATTERN): string[] => {
  if (typeof text !== 'string' || !text) return []
  const src = typeof pattern === 'string' ? pattern.trim() : ''
  if (!src || src.length > MAX_PATTERN || src === DEFAULT_REQUIREMENT_ID_PATTERN || SUSPICIOUS_QUANTIFIERS.test(src)) {
    return scanDefault(cap(text, MAX_TEXT))
  }
  const re = compile(src) ?? compile(DEFAULT_REQUIREMENT_ID_PATTERN)
  if (!re) return []
  return collect(re, cap(text, src === re.source ? MAX_CUSTOM_TEXT : MAX_TEXT))
}

/** 需求变更清单行（雷达 ask 卡正文逐行）的结构化结果 */
export interface PolarionChangedLine { id: string; title: string; summary: string }

/** 清单行的两种分隔符：全角竖线（模板约定）与半角竖线（Agent 手滑兜底） */
const FULLWIDTH_BAR = '｜'

const firstBarIndex = (s: string): number => {
  const a = s.indexOf(FULLWIDTH_BAR), b = s.indexOf('|')
  if (a < 0) return b
  if (b < 0) return a
  return a < b ? a : b
}

/**
 * 解析单行清单；null = 不是清单行（调用方整行忽略，绝不抛错）。
 * 格式 `LPTM-<id>｜<标题>｜<摘要>`：ID 后必须紧跟分隔符（`LPTM-99 x｜…` 这类不算清单行）；
 * 标题/摘要段允许为空（空标题是合法上报）；第二个分隔符可省略（摘要按 '' 处理）；
 * 摘要里再出现竖线就属于摘要文本，不再切分。
 */
const parseChangedLine = (raw: string): PolarionChangedLine | null => {
  let line = raw.trim()
  // 容一层列表装饰（Agent 常见输出形态）：`-` / `*` / `•` / `12.` / `2、` 这类前缀剥掉再认（尾随空格可省）
  const bullet = /^(?:[-*•]\s?|\d{1,3}[.、)]\s?)/.exec(line)
  if (bullet) line = line.slice(bullet[0].length)
  if (!line.startsWith('LPTM-')) return null
  const n = line.length
  let end = 5
  while (end < n && line[end] >= '0' && line[end] <= '9') end++
  if (end === 5) return null // 'LPTM-' 后没有数字：不是需求 ID
  const id = line.slice(0, end)
  const rest = line.slice(end)
  if (rest[0] !== FULLWIDTH_BAR && rest[0] !== '|') return null // ID 后没紧跟分隔符：不是清单行
  const after = rest.slice(1)
  const sep2 = firstBarIndex(after)
  if (sep2 < 0) return { id, title: after.trim(), summary: '' }
  return { id, title: after.slice(0, sep2).trim(), summary: after.slice(sep2 + 1).trim() }
}

/**
 * 从 ask 卡/轮次 summary 文本里解析「LPTM-<id>｜<标题>｜<摘要>」清单行（雷达闭环的岛侧消费语义）。
 * 非清单行整行忽略；去重保序（同 ID 只留第一行）；上限与 ID 提取一致（20）；畸形输入返回 []。
 */
export const parseChangedLines = (text: string): PolarionChangedLine[] => {
  if (typeof text !== 'string' || !text) return []
  const out: PolarionChangedLine[] = [], seen = new Set<string>()
  for (const line of cap(text, MAX_TEXT).split('\n')) {
    const rec = parseChangedLine(line)
    if (rec && !seen.has(rec.id)) { seen.add(rec.id); out.push(rec); if (out.length >= MAX_REQUIREMENT_IDS) break }
  }
  return out
}

/** 「需求 LPTM-965, LPTM-978」单行；0 条或畸形输入返回 ''（调用方拿到即可直接渲染）。 */
export const requirementTagLine = (ids: readonly string[]): string => {
  if (!Array.isArray(ids)) return ''
  const clean = ids.filter((s) => typeof s === 'string' && s.trim() !== '')
  return clean.length ? `需求 ${clean.join(', ')}` : ''
}

const cap = (text: string, limit: number): string => (text.length > limit ? text.slice(0, limit) : text)

/** 默认形态：语义与 /LPTM-\d+/g 完全一致（'LPTM-12ab' 取 'LPTM-12'，大小写敏感），但全程无回溯。 */
const scanDefault = (hay: string): string[] => {
  const out: string[] = [], seen = new Set<string>()
  const n = hay.length
  let i = 0
  while (i < n && out.length < MAX_REQUIREMENT_IDS) {
    const at = hay.indexOf('LPTM-', i)
    if (at < 0) break
    let end = at + 5
    while (end < n && hay[end] >= '0' && hay[end] <= '9') end++
    if (end > at + 5) {
      const id = hay.slice(at, end)
      if (!seen.has(id)) { seen.add(id); out.push(id) }
      i = end
    } else i = at + 5 // 'LPTM-' 后没数字：挪过这五个字符（它们内部藏不下下一个前缀）
  }
  return out
}

const compile = (src: string): RegExp | null => {
  try { return new RegExp(src, 'g') } catch { return null }
}

/**
 * 自定义形态静态筛查：组内有量词、组外又跟量词（(a+)+ 类），或量词后紧跟 "." 再跟量词
 * （.*.* 类）——都是指数/高阶多项式回溯的典型形态。筛查是启发式不是安全证明，所以
 * 自定义路径的输入预算也收紧；宁可回退默认，绝不拿主进程试。
 */
const SUSPICIOUS_QUANTIFIERS = /[(][^()]{0,80}[*+?{][^()]{0,80}[)][^()]{0,80}[*+{]|[*+}][^*+?{]{0,2}\.[^*+?{]{0,2}[*+?]/

const collect = (re: RegExp, hay: string): string[] => {
  const out: string[] = [], seen = new Set<string>()
  let guard = hay.length + 16 // 零宽匹配自增 lastIndex 之外的最后一道闸
  re.lastIndex = 0
  let m = re.exec(hay)
  while (m !== null && guard > 0) {
    if (m[0].length > 0) {
      const id = m[0]
      if (!seen.has(id)) { seen.add(id); out.push(id); if (out.length >= MAX_REQUIREMENT_IDS) break }
    } else re.lastIndex++ // 零宽匹配：强制前进，绝不死循环
    guard--
    m = re.exec(hay)
  }
  return out
}
