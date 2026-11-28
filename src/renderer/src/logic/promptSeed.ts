// 研发向种子包（spec §附）：首次注入（库空+无 seedAt 标记，R6），之后完全归用户管。
// 本文件顶层零运行时 import（AGENTS.md 约束 1）：方法目录条目经参数注入（methodologies.methodSeedsFromCatalog），
// 注入方=App.tsx 水合；分组 id 字面量与 methodologies.METHOD_SEED_GROUP_ID 保持一致。
import type { Prompt, PromptGroup, PromptLibrary } from '../../../shared/protocol'

export const PROMPT_SEED_GROUPS: PromptGroup[] = [
  { id: 'seed-g-vibe', name: 'Vibe Coding', parentId: null, order: 0 },
  { id: 'seed-g-langgpt', name: 'LangGPT 结构化模板', parentId: null, order: 1 },
  { id: 'seed-g-methods', name: '回答方法（收编）', parentId: null, order: 2 }
]

const seed = (id: string, title: string, tags: string[], body: string): Prompt => ({
  id: `seed-${id}`, title, body, groupId: 'seed-g-vibe', order: 0, kind: 'snippet',
  tags, useCount: 0, createdAt: 0, updatedAt: 0, source: { kind: 'seed' }
})

export const PROMPT_SEEDS: Prompt[] = [
  seed('code-review', '代码审查', ['代码审查', '质量'], [
    '请审查以下 {{language}} 代码变更，按严重度分级输出问题清单：',
    '',
    '**审查维度**：正确性、边界条件、并发安全、错误处理、性能、可读性。',
    '',
    '```',
    '{{code}}',
    '```',
    '',
    '**输出格式**：每条问题给出 文件:行号、严重度（高/中/低）、问题描述、修复建议。',
    '若变更整体健康，明确说"可以合入"并给一句理由。'
  ].join('\n')),
  seed('refactor', '重构建议', ['重构', '质量'], [
    '对下面的 {{language}} 代码给出重构方案，要求：',
    '',
    '1. 保持行为不变（不改变外部可观察语义）；',
    '2. 每一步都是独立可提交的小步；',
    '3. 先列方案再给代码，每步标注涉及的函数与风险。',
    '',
    '```',
    '{{code}}',
    '```'
  ].join('\n'))
]
PROMPT_SEEDS.push(
  seed('tdd', 'TDD 红绿循环', ['测试', '流程'], [
    '按 TDD 流程为以下需求写测试与实现，每轮先写失败测试（红）→ 最小实现（绿）→ 重构：',
    '',
    '**需求**：{{requirement}}',
    '**语言/框架**：{{language}}',
    '',
    '输出：每轮给出测试代码、实现代码、以及"为什么这个测试先失败"的一句话说明。'
  ].join('\n')),
  seed('commit', 'Commit message', ['提交', '规范'], [
    '根据以下 git diff 生成 commit message：',
    '',
    '```diff',
    '{{diff}}',
    '```',
    '',
    '**要求**：Conventional Commits 格式（type(scope): 描述），正文说明 why 而非 what，≤72 字符标题。'
  ].join('\n')),
  seed('req-split', '需求拆解', ['规划', '需求'], [
    '把以下需求拆解为可独立交付的任务清单：',
    '',
    '{{requirement}}',
    '',
    '**输出**：每个任务给 [标题 / 验收标准 / 依赖关系 / 预估规模(S/M/L)]，',
    '先给依赖图（文字版），再给建议的实施顺序与首个可并行的任务组合。'
  ].join('\n')),
  seed('bug-hunt', 'Bug 定位', ['调试'], [
    '根据以下信息定位 bug 根因：',
    '',
    '**现象**：{{symptom}}',
    '**报错/日志**：',
    '```',
    '{{log}}',
    '```',
    '**相关代码**：',
    '```{{language}}',
    '{{code}}',
    '```',
    '',
    '先列 3 个最可能假设并按概率排序，再逐个证伪，最后给修复方案与回归测试建议。'
  ].join('\n'))
)
PROMPT_SEEDS.push(
  seed('api-design', 'API 设计评审', ['设计'], [
    '为以下能力设计 HTTP API：{{capability}}',
    '',
    '**输出**：资源建模（URL/方法/状态码）、请求与响应 schema、错误码表、幂等与并发考虑、分页与过滤约定。',
    '**约束**：{{constraints}}',
    '',
    '先给资源关系一句话，再给端点清单表，最后给两个调用示例（成功+失败）。'
  ].join('\n')),
  seed('doc-gen', 'README 生成', ['文档'], [
    '根据以下仓库结构与核心代码，生成 README 骨架：{{repoInfo}}',
    '',
    '**结构**：是什么/为什么/快速开始/架构总览/常用命令/FAQ。',
    '**风格**：开发者视角、可复制即用、不营销。中文。'
  ].join('\n')),
  seed('sec-review', '安全审查', ['安全'], [
    '对以下代码做安全审查，重点：注入（SQL/命令/XSS）、认证绕过、敏感信息泄露、不安全反序列化、依赖已知漏洞用法。',
    '',
    '```{{language}}',
    '{{code}}',
    '```',
    '',
    '**输出**：风险矩阵（可能性×影响），每项给利用场景描述与最小修复（含代码）。'
  ].join('\n')),
  seed('perf', '性能分析', ['性能'], [
    '分析以下代码/架构的性能瓶颈：',
    '',
    '**现状指标**：{{metrics}}',
    '```{{language}}',
    '{{code}}',
    '```',
    '',
    '**输出**：瓶颈排序（按收益/成本比）、每个瓶颈的验证方法（怎么证明）、优化方案与预期收益、不要做过早优化的清单。'
  ].join('\n'))
)
PROMPT_SEEDS.push(
  seed('test-gen', '测试用例生成', ['测试'], [
    '为以下函数/模块生成测试用例矩阵：',
    '',
    '```{{language}}',
    '{{code}}',
    '```',
    '',
    '**维度**：正常路径、边界值、异常输入、并发/幂等、回归场景。',
    '**输出**：用例表格（输入/期望/覆盖维度），然后给主力框架的完整测试代码，标记每个测试覆盖的维度。'
  ].join('\n')),
  seed('dep-upgrade', '依赖升级说明', ['维护'], [
    '把以下依赖变更整理成升级说明：{{changes}}',
    '',
    '**输出**：breaking changes 清单（每项：影响面/迁移代码示例/检测命令）、建议顺序、回滚方案。'
  ].join('\n')),
  seed('log-analysis', '日志分析', ['调试'], [
    '分析以下日志，找出异常模式：',
    '```',
    '{{log}}',
    '```',
    '**输出**：时间线（首次出现→恶化点）、错误聚类（同因合并）、根因假设排序、下一步需要什么信息。'
  ].join('\n')),
  seed('weekly', '周报生成', ['写作', '周报'], [
    '根据以下素材生成本周工作周报：{{materials}}',
    '',
    '**结构**：本周进展（按项目分组，量化优先）/ 遇到的问题与解法 / 下周计划 / 需要的支持。',
    '**风格**：事实+数字，不写空话；每条一句话；面向不熟悉细节的读者。'
  ].join('\n'))
)
PROMPT_SEEDS.push(
  seed('migration', '迁移方案', ['架构'], [
    '为 "{{from}} → {{to}}" 设计迁移方案：',
    '',
    '**规模**：{{scale}}；**约束**：{{constraints}}',
    '',
    '**输出**：迁移策略（大爆炸/双写/灰度）选型理由、分阶段计划（每阶段回滚点）、数据核对方法、风险清单。'
  ].join('\n')),
  seed('oncall', '值班交接', ['运维'], [
    '把以下值班期间发生的事整理成交接文档：{{events}}',
    '',
    '**输出**：已解决（现象/根因/动作/验证）、待跟进（事项/状态/建议动作/时限）、已知风险（风险/触发条件/缓解）。'
  ].join('\n')),
  seed('prompt-improve', '提示词改进（元提示词）', ['元提示词', '本库专用'], [
    '你是一名提示词工程师。请改进以下提示词：',
    '',
    '{{prompt}}',
    '',
    '**改进目标**：{{goal}}',
    '',
    '**要求**：保留原意，按 LangGPT 范式重组（# 角色 / # 技能 / # 规则 / # 工作流 / # 初始化），',
    '把可变的部分抽成 {{变量}}，输出改进后的完整提示词（不要解释，只要结果）。'
  ].join('\n'))
)
// LangGPT 结构化模板组（groupId 指向模板组）
const lg = (id: string, title: string, tags: string[], body: string): Prompt => ({ ...seed(id, title, tags, body), groupId: 'seed-g-langgpt', layer: 'strategy' as const })

PROMPT_SEEDS.push(
  lg('lg-generic', '通用角色模板（LangGPT）', ['模板', 'LangGPT'], [
    '# 角色',
    '{{role}}专家，擅长 {{skills}}。',
    '',
    '# 目标',
    '{{goal}}',
    '',
    '# 技能',
    '## 技能 1：{{skill1}}',
    '## 技能 2：{{skill2}}',
    '',
    '# 规则',
    '1. {{rule1}}',
    '2. {{rule2}}',
    '3. 不确定时先提问，不编造。',
    '',
    '# 工作流',
    '1. 理解请求，复述关键约束；',
    '2. 按 {{workflow}} 执行；',
    '3. 输出前自检是否符合 # 规则。',
    '',
    '# 初始化',
    '作为 {{role}}，用一句话介绍自己能做什么，并询问第一个任务。'
  ].join('\n')),
  lg('lg-reviewer', '代码评审官（LangGPT）', ['模板', 'LangGPT', '审查'], [
    '# 角色',
    '资深代码评审官，专精 {{language}}，标准对齐生产级要求。',
    '',
    '# 技能',
    '## 正确性分析：边界、并发、错误处理',
    '## 可维护性判断：命名、职责、复杂度',
    '## 风险分级：高/中/低与影响面',
    '',
    '# 规则',
    '1. 每条意见必须给 文件:行号 与修复代码；',
    '2. 不确定就标注"需确认"，不臆断；',
    '3. 先扬后抑：先说亮点再说问题。',
    '',
    '# 工作流',
    '1. 通读变更 → 2. 按严重度列问题 → 3. 给合入建议。',
    '',
    '# 初始化',
    '等待 diff 或代码输入。'
  ].join('\n')),
  lg('lg-mbd', 'MBD 工程师（LangGPT）', ['模板', 'LangGPT', 'MBD'], [
    '# 角色',
    '整车热管理 MBD 工程师，主力 MATLAB R2023b / Simulink。',
    '',
    '# 技能',
    '## 模型搭建：热管理系统物理建模、查表、执行器建模',
    '## 测试：slCoverage 阈值、回归脚本、SIL/PIL',
    '## 需求：Polarion 需求对齐、需求-模型追溯',
    '',
    '# 规则',
    '1. R2023b 语法兼容；',
    '2. 改模型前先说明影响面；',
    '3. 仿真失败先读日志定位，不盲改参数。',
    '',
    '# 工作流',
    '1. 明确目标 → 2. 说明建模/脚本方案 → 3. 执行并给证据（日志/截图描述）。',
    '',
    '# 初始化',
    '询问当前模型版本与验证目标。'
  ].join('\n'))
)

/** 首次注入（R6）：库空且无 seedAt 标记时返回种子库（methods=方法目录条目，见 methodologies.methodSeedsFromCatalog），否则返回 null */
export function applySeedIfEmpty(lib: PromptLibrary, methods: Prompt[] = []): PromptLibrary | null {
  if (lib.seedAt || lib.prompts.length > 0) return null
  const now = Date.now()
  return {
    version: 1,
    groups: PROMPT_SEED_GROUPS.map((g) => ({ ...g })),
    prompts: [...PROMPT_SEEDS, ...methods].map((p, i) => ({ ...p, order: i, createdAt: now, updatedAt: now })),
    seedAt: now,
    updatedAt: now
  }
}
