# 提示词资产层 · 工作台 Spec（v1 终稿 · 融合版）

> 状态：**可开发（终稿，2026-11-28 用户批准）**。本文档是唯一实施依据。
> 定位：全岛统一的提示词资产层（Prompt Asset Layer）。工作台（Prompts 分区，问答之后）是资产层的总面（总览·打磨·军械库）。
> §F 是最终态定义；§0 以下是实施依据。WP 按序连续开发。

## §F.1 北极星与系统级定位

> **提示词是 Agent 时代的弹药：每一条好提示词都能被零摩擦收集、被打磨成形、被一步取用、被数据进化。**

第一性原理：岛是个人 Agent 劳动力的驾驶舱，人与 Agent 靠"指令"通信——提示词是意图的载体、经验的固化、能力的封装。审视全岛，提示词已有五种形态却互不相通，本次建设为全岛建立统一的提示词资产层：

| 形态 | 现存位置 | 资产类型 |
|---|---|---|
| 对话提示词 | 问答方法论目录（`methodologies.ts` 硬编码） | `kind:'method'` |
| 自动化提示词 | 循环规则 prompt（rules.json / domain-packs 模板） | `kind:'automation'` |
| 知识提示词 | 问答知识沉淀（kbAddText） | 引用（refs） |
| 库存提示词 | （本次新建）用户收藏 | `kind:'snippet'` |
| 技能提示词 | `~/.claude/skills/*/SKILL.md`（外部） | `source.kind:'skill'`（语义位，只读） |

**三层飞轮**：
```
进化层：数据回流（使用/效果）→ 权重进化 → AI 体检 → 方法目录数据化
工作流层：收集 / 取用 / 打磨 / 消费（五大时刻）
资产层：统一数据模型 · 版本谱系 · 变量模板 · prompt-pack 装卸
```

kind='method' 条目 id 必须与 methodologies.ts 的 AnswerMethodId 稳定一致——问答方法选择器读库时按 id 摄取，改标题不破坏（R11）。
## §F.2 五大使用时刻

| 时刻 | 真实场景 | 痛点 | 设计 |
|---|---|---|---|
| T1 收集 | 微信群/TG/GitHub 看到好提示词（格式乱带引用符）；问答里调出好提示词 | 摩擦大→懒得存→库死 | 剪贴板收录流：候选启发式（>200 字符+结构特征）+指纹冷却 24h+气泡 15s 自消；问答消息一键转条目；手动粘贴框预填剪贴板 |
| T2 取用 | IDE 给 Claude Code 下任务想用审查提示词；写周报用模板 | 从想到到用上的步数 | 岛内三分栏搜索（2 步）；palette 条目命令（Alt+K 零新 UI）；Alt+P 全局面板；迷你条置顶卡 |
| T3 打磨 | 存下的排版乱/效果平平；想试 A/B 版本 | 缺闭环工具 | 编辑器（锚点/变量/token）；排版两档+before/after；AI 协作（起草/润色→diff→接受）；用后轻量效果标记 |
| T4 消费 | 喂给正跑的 Agent 会话；循环规则要提示词 | 复制后还要找地方贴 | 直发问答（sendPreset）；直发终端（复制+聚焦 HWND）；循环规则引用（发射时替换） |
| T5 复盘 | 月底看统计与体检报告 | 缺数据回流 | 热度+效果分→权重排序自动进化；AI 体检（重复/陈旧/结构健康度）；使用事件进复盘流水 |
## §F.3 对标矩阵（2026-11-28 调研结论）

| 维度 | 来源 | 采纳位置 |
|---|---|---|
| 变量模板 {{var}} + AI 提取变量 | AI Gist / Prompt-Tools | P7 变量工作台 |
| AI 润色（预设+自定义指令） | AI Gist | P8 AI 协作优化 |
| 历史追踪（复制即记录） | AI Gist | P3 复制即记录 |
| 版本快照 + 行级 diff + 回滚 | promptMinder | P10 版本管理 |
| LangGPT 分区范式 | LangGPT 论文 | 排版范式 + AI 重组目标格式 |
| act/prompt JSON 语料格式 | prompts.chat | 导入导出兼容（P15） |
| 双触发（热键+关键词）/免切换上下文 | Raycast | 取用路径设计 |
| 右键保存/快捷键保存 | Quick Prompt | T1 收集入口 |
| 每个操作是指令 | Raycast 哲学 | palette 条目命令 |
| 环境标签/trace 关联 | Langfuse | 不做（个人场景无此需求） |
## §F.4 发展的眼光：四个行业演进判断 → 设计决策

| 演进判断 | 转译为设计 |
|---|---|
| ① 上下文工程正在取代提示词工程 | 条目=小上下文工程单元：预留 `refs`（关联条目/知识 id）；LangGPT 分区为 AI 重组目标范式 |
| ② Agent 越强，人的指令越短越高层 | `layer:'strategy'|'tactic'` 分层 Chip；**AI 起草**为一等公民 |
| ③ 模型异构化（Codex/CC/ZCode/DSH） | 预留 `models` 字段；远期模型适配建议 |
| ④ 提示词技能化 | 远期"提升为技能文件"列观察项；留 `source.kind:'skill'` 语义位 |
| 多模态 | attachments 字段位预留，不实现 |
## §F.5 自进化机制

1. **数据回流**：复制/填槽/直发计使用 → 下次打开详情轻量问效果（good+1/bad-1）→ 权重=热度+效果分 → 默认排序自动进化
2. **AI 体检**（手动）：分批发目录索引 → 重复/相似合并、90 天未用且低效陈旧、结构健康度、标签规范 → 报告逐项采纳（建议不等于自动执行）
3. **沉淀闭环**：问答好回答一键转条目；循环好 prompt 建议收录；体检建议归档
4. **方法目录数据化**（旗帜动作）：methodologies.ts 收编映射为 kind='method' seed；问答方法选择器读库——用户新增方法条目自动进选择器，不再改代码
5. **prompt-pack 生态**：种子/导入导出/分享统一为提示词包 JSON（与 domain-packs 同哲学：预设数据化、可装卸、他人可建）

## §F.6 最终态能力清单 In/Out

**In**：无限层级分组树（编号仅显示层+拖拽）· CRUD/置顶/收藏/颜色/锁定/回收站 30 天/批量 · 结构化编辑器（锚点+变量高亮提取+token 估算+安全 Markdown 预览）· 一键排版两档+净化（密钥检测）· 变量工作台（填槽/校验/组合/选区注入）· AI 起草/协作/语义搜索/起名标签/体检 · 版本管理（快照/diff/回滚/谱系）· 直发问答/终端（复制+聚焦 HWND）· 循环规则引用（降级不悬空）· 问答 @提示词引用 · 方法目录数据化 · 统计效果分进复盘流水 · palette 条目命令+Alt+P 全局面板+迷你条置顶卡 · prompt-pack 导入导出（JSON/Markdown/prompts.chat CSV）· 种子包约 24 条

**Out**：云同步/团队协作/向量嵌入/市场/A-B 平台/Jinja 全语法/keyword 自动展开/模拟 Ctrl+V（待技术成熟）/技能双向桥（观察项）

### 关键设计决策（定案）

1. **试跑复用问答板块**（sendPreset 带入）——全岛一个对话面，不内嵌对话
2. **排版两档并存**：本地清洁（默认，零 LLM 零网络可离线测试）+ AI 结构化（可选），AI 档必经 diff 确认
3. **搜索两级**：本地关键词（M1，分词 AND×字段加权：标题>标签>正文）+ AI 语义（M2 手动触发，目录索引方案不引嵌入模型）
4. **独立 store**（userData/prompts.json）不进 config.json——带版本快照到 MB 级，不拖累全岛 700ms 全量保存链路
5. 编号仅显示层（R1）；版本快照库内自管（20+星标永久）
6. **直发终端安全版**：clipWriteText + focusByHwnd 聚焦；stdin 直写仅限空闲会话（进阶，缺省关）
7. **palette 条目命令**：条目自动注册进命令面板——Raycast 哲学「每个操作是指令」，零新 UI 的全局取用
8. **净化三条**：外部文本白名单渲染；密钥样式串粘贴警示；AI 改写必经 diff 确认
9. **性能红线**：列表每页 8+展开；fadeScaleIn/staggerItem 入场；无无限动画；AI 请求手动/防抖
10. 种子包以 logic 常量内置（promptSeed.ts），首次注入后完全归用户管

---

## §1 环境基线（2026-11-28 两轮探索已核实）

| 事实 | 意义 |
|---|---|
| Tab 注册：App.tsx L67-81 type Tab+TABS；L779-846 saveState；L357-434 水合；L3019 内容分支；L2750 palette 命令 `...TABS.map` 自动注册 | P2/P3 落点 |
| LLM：island.llmComplete(cfg, system, user, deep, history)；noteAi.ts 三件套（JSON 协议+尽力解析+兜底）；aiSearchNotes/parseSearchIds 先例 | P6-P9 复用 |
| 独立 store 样板：terminal-workspace-store（normalize 白名单+钳制）；recording-project-store（8MB+原子写）；settings-store DPAPI `enc:`+坏文件备份 | P1 照做 |
| globalShortcut：Alt+K/F/Space/S/A/R 注册模式 →safeSend | P15 Alt+P 照加 |
| external-yield yieldWindow()（收起+blur+1400ms 恢复）；通知 showInactive 不抢焦点 | P15 退让现成 |
| clipboard-watch 1500ms→clipboard-new（text/image+指纹去重）→App.tsx L1295 订阅；clipWriteText 现成 | P5 收录流挂现有订阅 |
| 无键盘合成；focusByHwnd 仅终端 HWND | 直发终端=复制+聚焦 |
| Markdown.tsx 零依赖白名单渲染（safeUrl+openExternal） | 预览安全复用 |
| sendPreset('ask', text) 跳问答先例（L1078） | P11 直发问答 |
| 测试：logic/ 纯函数+node --experimental-strip-types scripts/test-*.ts | 三个新测试照做 |
| 设计系统：ui/tokens + ui/components + ui/motion | 全 UI 走此 |

## §2 硬约束

1. AGENTS.md 28/30：列表每页 8+展开；动画只用 transform/opacity；禁 blur/box-shadow/background-position 动画；本板块无无限动画
2. AGENTS.md 3：无 confirm()——删除/回滚一律两步 armed 按钮
3. AGENTS.md 1：logic/ 顶层零运行时 import（raw-node 直载）
4. AGENTS.md 5：中文 JSON 输出按 token 预算分块；目录索引 >300 条分批
5. 外部提示词文本是不可信输入——只经 Markdown.tsx 白名单渲染；外链仅显式 openExternal
6. 存储安全：DPAPI+原子写+坏文件备份+8MB 上限+版本截断+保存防抖 700ms
7. UI 全走 ui/tokens+components；两主题 OKLCH；新视图入对比度审计清单

---

## §3 架构

数据模型见 protocol.ts「提示词资产层」区块（Prompt/PromptGroup/PromptPack/PromptLibrary 已落）。核心语义：
- kind 资产类型（snippet/method/automation）；layer 分层；编号显示层（R1）；parentId 平铺存树
- versions 上限 20+星标永久；vars 由 AI 提取或手动定义
- method 条目 id 与 methodologies.ts 的 AnswerMethodId 一致（R11）；序列化 >8MB 先截版本再截正文（R12）
- IPC 两条：promptsLoad/promptsSave（pack 导入渲染层解析后走 promptsSave；种子注入走 logic 常量，零额外 IPC）

| 文件 | 内容 |
|---|---|
| `src/shared/protocol.ts` | 类型（已落） |
| `src/main/prompt-library-store.ts` | normalize 白名单+钳制+原子写+DPAPI+坏文件备份+版本截断+8MB+回收站清理 |
| `src/preload/index.ts` | promptsLoad/promptsSave 桥接 |
| `src/main/index.ts` | store 实例化+IPC 注册（照 terminal-workspace 模式） |
| `logic/promptWorkbench.ts` | 树/编号/变量/搜索评分/diff/权重 |
| `logic/promptTidy.ts` | 排版保守档+密钥检测+pack/CSV 解析 |
| `logic/promptAi.ts` | draft/tidy/polish/search/meta/audit 六协议 |
| `components/PromptsTab.tsx` | 三分栏大组件 |
| `logic/promptSeed.ts` | 种子包数据（logic 常量，零 IPC） |
| `scripts/test-prompt-library.ts` / `test-prompt-workbench.ts` / `test-prompt-tidy.ts` | 三个测试脚本 |

---

## §4 前端设计规范

- 布局：三分栏 216px 树/300px 列表/弹性详情；窄屏 <640 树收顶部下拉；顶栏 SectionHeader+计数+新建+体检入口
- 树：胶囊编号徽章（mono+fill(2)）、hairline 层级引导线、chevron transform 旋转、拖拽 drop 高亮
- 卡片：颜色侧条 4px（便签色板）、标题 text.subtitle、摘要两行 ink(2)、kind/layer/tag Chips、元信息行（变量数·热度·效果色点·相对时间 ink(4)）、置顶 amber 星
- 编辑器：text.mono、顶部工具条（排版/AI 菜单/变量）、右锚点条（# 分区点击滚动）、底状态栏（字数/token≈chars/3/保存态）
- 填槽卡：变量 Input（必填标记/默认值 ghost）+实时预览（Markdown 渲染终稿）+组合 Chips
- diff：行级单列 semBg 绿增红删+正负号；排版对比 before/after 左右卡+「采用」
- 空态：EmptyState 三步引导；动效 fadeScaleIn+staggerItem+pressableGentle；无无限动画；两主题入对比度审计

---

## §5 工作包

### M1（P1-P5）
| WP | 内容 | 验收 |
|---|---|---|
| P1 | 数据地基：类型+store（normalize/原子写/DPAPI/8MB/版本截断）+IPC | normalize/截断/坏文件恢复/回收站清理 |
| P2 | 骨架+分组树：Tab 注册（prompts/BookMarked）+三分栏+树 CRUD/编号/折叠/拖拽+空态 | 拖拽后编号重算 |
| P3 | CRUD+列表：两步删/置顶/收藏/锁定/回收站/批量/复制即记录；每页 8 | 复制后 useCount 变化 |
| P4 | 结构化编辑器 | 变量提取多处引用一致 |
| P5 | 搜索+排版保守档+种子+收录流+palette 条目命令 | tidy test 全过；种子仅首次；气泡防打扰 |

### M2（P6-P9）
| WP | 内容 | 验收 |
|---|---|---|
| P6 | AI 起草+排版 AI 档→before/after→采用才落盘 | 畸形 JSON 兜底 |
| P7 | 变量工作台（填槽/校验/组合/选区注入） | 缺必填不能发送 |
| P8 | AI 协作优化（润色→diff→接受存版本） | 放弃零落盘 |
| P9 | AI 语义搜索+AI 起名标签 | 300 条以上分批；无命中浮现 AI 入口 |

### M3（P10-P15）
| WP | 内容 | 验收 |
|---|---|---|
| P10 | 版本管理（快照/diff/回滚/谱系） | test 覆盖截断与回滚 |
| P11 | 直发问答/终端+效果标记条 | 填槽后文本完整到达 |
| P12 | 循环规则引用（替换在主进程，删除降级快照） | 替换/降级 test |
| P13 | 问答 @提示词+方法目录数据化 | method id 稳定 |
| P14 | 统计进化+AI 体检 | 权重 test |
| P15 | 导入导出+全局面板+迷你条置顶卡 | CSV 幂等；面板实走 |

---

## §7 R 规则（语义边界）

- **R1** 编号仅显示层（顺序生成，拖拽重算），不进身份
- **R2** 删组=递归进回收站；锁定防删改；回收站启动惰性清理 30 天
- **R3** 复制/填槽发送/直发都计使用（useCount+1+lastUsedAt）；效果标记在下一次打开详情时轻量询问
- **R4** AI 一切改写/起草必经 diff 确认；接受自动存版本（origin 标记谱系）
- R5 快照内容未变不存；保留 20+星标；回滚=存新版本非指针回拨
- R6 种子 pack 仅首次注入（库空+无 seedAt 标记）
- R7 循环引用发射时替换；条目删除→引用降级为快照文本，永不悬空；替换在主进程，绝不拼 CLI
- R8 搜索无命中→AI 入口浮现；语义搜索手动触发
- R9 密钥样式串（sk-/ghp_/AKIA/xoxb…）粘贴即警示；外部文本只经白名单渲染
- R10 收录气泡：设置开关+指纹冷却 24h+15s 自消
- R11 method 条目改标题不破坏问答选择器（id 稳定）；AI 失败静默降级本地能力并提示
- R12 8MB 超限先截版本再截正文；保存防抖 700ms

---

## §0 实现状态（2026-11-28 更新）

- **M1 全部完成（P1-P5）**：数据地基/三分栏/分组树/CRUD/编辑器/搜索/排版保守档/种子 18 条/剪贴板收录流/palette 条目命令。门禁：typecheck+build+npm test 全绿（test-prompt-library 15 项、test-prompt-workbench 15 项、test-prompt-tidy 21 项）
- **M2 主体完成（P6/P8/P9）**：promptAi 六协议（起草/结构化/润色/搜索/元数据/体检 parse 全套）+ before/after 对比确认面板 + 润色四预设 + AI 语义搜索（空态浮现「问 AI」）+ AI 起名标签。test-prompt-ai 14 项全绿
- **M2 待补（P7 增强）**：变量组合保存、{{selection}} 选区注入、必填校验红标（填槽卡基础已就绪）
- **M3 主体完成（2026-11-28 第二批）**：P10 版本视图（历史/diff/两步恢复，回滚=存新版本 R5）✓、P11 直发问答（sendPreset 已接）+终端（复制+跳终端区）✓、P13 方法目录数据化（methodSeedsFromCatalog 映射 ANSWER_METHODS，id=AnswerMethodId）✓、P14 AI 体检 UI（报告逐项查看）✓、P15 导入导出（pack JSON/prompts.chat CSV + 全库导出 saveText）+ Alt+P 全局面板 ✓
- **P7 增强完成（2026-11-28 第三批）**：必填校验（红标+按钮禁用+未填清单）、组合保存/应用/删除、变量行「贴板」快速注入（Raycast 动态参数哲学）。全量 78 离线测试+build 绿
- **第四批完成（2026-11-28）**：P12 循环规则引用（resolvePromptRefs 纯函数+store 注入 promptResolver+save 写盘前替换；条目缺失保留占位计入 unresolved 永不悬空 R7；PromptsTab「复制引用」按钮）+ 测试 3 项 ✓、迷你条置顶卡（AMBIENT_TEXT_MODES 加 prompts 池+BAR_MODES 设置项+MODE_ICONS+barPools 接线）✓、手动 vars 编辑面板（默认值/说明/必填 Chip）✓。全量 81 离线测试+build 绿
- **唯一待下一轮**：问答选择器读库（AnswerMethodId 联合类型→动态化类型手术，牵 App.tsx/IslandChat 多处签名，建议单独一轮+与并行会话协调）
- 新增文件：src/main/prompt-library-store.ts、src/renderer/src/logic/{promptWorkbench,promptTidy,promptAi,promptSeed}.ts、src/renderer/src/components/PromptsTab.tsx、scripts/test-prompt-{library,workbench,tidy,ai}.ts
- 接线点：protocol.ts 资产层类型+2 IPC、preload、main/index.ts（store 实例化+IPC）、App.tsx（Tab 注册/水合种子/保存防抖/收录气泡/palette 命令）、ui/icons.ts（prompts/folderPlus/lock/layers）

## §8 验证

1. 三个新测试脚本（library/workbench/tidy）+ npm test 全量不回归
2. typecheck + build
3. audit:contrast 新视图入清单（M1 完成时）；docs:capture 截图
4. spec 逐 WP 标注实现状态
5. 人工五时刻走查：粘贴乱文→排版→入库→palette 取用→填槽→直发问答→标记效果→体检见热度

---

## 附：研发向种子包内容（promptSeed.ts，约 24 条）

- **Vibe Coding 组**（~16 条）：代码审查、重构建议、TDD 红绿循环、commit message、需求拆解、bug 定位、性能分析、API 设计、测试生成、文档生成、依赖升级说明、安全审查、日志分析、迁移方案、code owner 问答、周报生成——每条带场景标签与 1-2 个变量示例
- **LangGPT 结构化模板组**（3 条）：通用角色模板、MBD 工程师角色模板、代码评审官角色模板（示范 Role/Skills/Rules/Workflow/Init 五分区+变量用法）
- **方法收编组**（占位说明）：methodologies.ts 的 15+ 回答方法在 P13 收编时自动映射为 kind='method' 条目（id 与 AnswerMethodId 一致），不进种子包 JSON
