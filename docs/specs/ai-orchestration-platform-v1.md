# AI 编排平台 Spec：从自然语言到可验证、可恢复的循环计划（v1.0）

> **状态：规划终稿，可进入实现拆分**
> **日期：2026-12-01**
> **适用产品：Agentic-Island「循环」分区**
> **前置规格：** [循环分区最终版 Spec](./loop-flywheel-v1.md)
> **本文件性质：** AI 编排控制平面的专项规格。它不覆盖循环分区已有的性能、统一决策队列、领域包、验证门、冻结、信任阶梯和 Agent Feed 总体约束；若两份文档对既有能力发生冲突，以循环总 spec 的战略决策和硬约束为准，本文件只补充 AI 编排平台的目标模型与新增能力。

---

## 0. 文档摘要

### 0.1 一句话定义

> 把用户的一句自然语言诉求，转化为**可审阅的版本化计划**，编译到一个或多个真实执行器，持续呈现执行事实，使用独立证据验收结果，并把反馈沉淀为下一次可审查的优化建议。

### 0.2 北极星

> **每周为每位已接入用户交付更多“独立验证且最终采纳的唯一委托结果”，同时减少人工监督时间，而不增加越权、误绿、重复副作用和桌面打扰。**

一次委托无论经历多少 Agent、重试或重规划，只计为一个结果。没有产出的用户也必须进入分母，避免只统计活跃用户。

### 0.3 产品定位

AI 编排不是新的聊天窗口，也不是把现有规则表单改成更复杂的节点画布。循环分区应成为一个**本地优先、执行器无关、证据驱动的 AI 编排控制平面**：

```text
用户意图
   ↓
受控上下文
   ↓
版本化计划
   ↓
权限 / 预算 / 信任策略
   ↓
编译与部署
   ↓
真实执行器运行
   ↓
事实 / 回执 / 产物
   ↓
独立验证与人工签收
   ↓
反馈建议与记忆沉淀
```

### 0.4 关键架构决策

1. **不做第二个 Agent 执行内核。** 真实执行继续由 agent-autoloop、Claude Code、Codex、MATLAB Super Agents、外部系统或未来接入的异构运行时负责。
2. **`rules.json` 是执行器编译目标，不是编排真相源。** 岛侧真相源是 `Plan`、`Revision`、`Policy`、`Run`、`Evidence` 和 `Evaluation`。
3. **AI 只提出 Plan/Proposal，不直接保存、部署、运行或放权。** 所有副作用都经过确定性校验、差异审阅和明确授权。
4. **AI 编排和诊断必须走本地 Agent 基座。** 首批使用本机 Claude Code / Codex CLI；不退回裸 LLM 直接生成生产配置。裸模型可作为未来辅助评估器，但不能成为本规格的规划执行入口。
5. **确定性工具链是事件源与裁判，Agent 负责解释、拆解、修复，人负责高风险门禁。**
6. **不支持的能力必须显式降级。** 分支、循环、检查点、冻结、预算强制、独立验证等能力若目标执行器不支持，必须展示 `unsupported` 或 `degraded`，不得静默扁平化。
7. **“收到”“执行”“验证”“签收”必须是四种不同语义。** HTTP 成功、SSE 到达、Agent 最终回答都不能单独证明任务完成。
8. **默认单 Agent。** 多 Agent 只有在存在明确可拆分边界、产物契约、责任归属和可量化收益时才启用。

### 0.5 当前实现基线（必须诚实区分）

当前版本已经具备可靠的循环控制面基础：

- SuperProvider 聚合、状态归一化、SSE/轮询兜底、待拍板和统一决策队列；
- 规则配置工作台、模板、领域包、事件发射、验证门、冻结、预算、信任、健康、事实和记忆；
- 本地 Claude/Codex Agent 规划、澄清、诊断、修订、真实试跑和会话历史；
- MCP 无头控制、外部决策入账和多 Provider schema。

但当前 AI 编排仍主要是：

```text
自然语言 → 单条 ChainDoc / autoloop rule → 人工审阅 → rules.json → 试跑
```

当前明确**尚未达到本规格目标**的部分：

- 多阶段、可版本化的 Plan IR；
- 多规则计划的图语义、分支、子流程、类型化产物和有界循环；
- Plan/Run/Evidence/Evaluation 的统一关联；
- 节点级检查点、恢复、幂等副作用和完整回放；
- capability-driven 的 Provider/Agent/Tool manifest；
- 计划级模拟、dry-run、部署差异和回滚；
- 固定评测集、反馈 Proposal 和计划质量回归；
- 真正的异构运行时恢复闭环。

### 0.6 当前已识别的 P0 正确性风险

这些不是可选的“以后优化”，而是进入 Plan 平台前必须收敛的基础问题：

1. 自定义 Provider 的归一化结果仍可能硬编码为 `autoloop`，造成卡片、轮次、规则和历史误路由；
2. 多 Provider 的 spend、fact、why、复盘和深链部分仍可能使用非命名空间 ID；
3. 变更 IPC 尚未全部采用统一的窗口、frame、目标状态和 revision 安全闸；
4. HTTP/SSE/action 缺少统一 timeout、AbortSignal、cursor/gap 和幂等票据语义；
5. `@prompt` 等引用展开后的内容必须重新经过官方校验；
6. Agent CLI 路径和读取范围不能只依赖提示词约束，不能把“规划工作区写入受限”夸大成完整 OS 沙箱；
7. `asks/retries` 等健康统计必须从真实事实/轮次/卡片可靠入账，不能用缺失数据计算出虚假的高分。

---

# 1. Problem Statement

## 1.1 用户面对的问题

用户已经拥有多个能够执行工作的 Agent 和工具，但这些能力分散在：

- Claude Code、Codex、ZCode、DeepSeek Harness 等本地 Agent；
- agent-autoloop 等后台循环运行时；
- MATLAB/Simulink、CANoe、Polarion、Git、CI 等确定性工具链；
- 飞书、Webhook、CLI、桌面会话等事件和通知通道。

用户真正缺的不是再买一个 Agent，而是一个能把这些能力安全组织起来的控制面：

- 只说目标后，如何得到一份可理解的执行计划？
- 计划中的每个 Agent、工具和目录权限是否清楚？
- 多个步骤能否并行，失败后影响哪些步骤？
- 用户批准的是哪一版计划、哪个对象、哪些权限？
- 断线或重启后，哪些动作已经发生，哪些可以安全重试？
- Agent 说“完成”时，系统凭什么判断完成？
- 过去的执行和裁决如何帮助下一次规划，而不是变成不可追溯的隐式提示词？

## 1.2 当前方案的根本瓶颈

继续在单规则表单上增加字段，只能提高规则表达能力，不能解决以下问题：

- 规则配置与用户目标混在一起；
- AI 规划、执行器配置和运行事实没有统一版本；
- 规则图看起来像执行图，但无法证明节点实际运行过；
- 试跑可以发现“能不能启动”，但不能系统证明“结果是否正确”；
- 失败只能重试整条规则，无法按节点恢复或解释副作用；
- Provider 能力依赖 `id` 特判，而不是 capability contract；
- 运行日志、why、验证证据、裁决和反馈无法形成同一条因果链；
- 多 Agent 容易退化为对话数量增加，而不是交付质量提升。

## 1.3 失败代价

如果不先建立计划、版本、证据和恢复语义，复杂化会带来更高风险：

- 过期批准被用于新计划；
- 远程 Provider 的动作误发到本机；
- 外部写入因回执丢失而重复创建；
- 缺少报告却显示“验证通过”；
- 模型自评被误当作业务验收；
- 规则文件被并发保存覆盖；
- 读取工作区之外的敏感资料进入 Agent 上下文；
- 复杂图被执行器静默降级为一条规则，用户并不知情。

---

# 2. Solution

## 2.1 用户视角的完整闭环

用户不再从“选择来源、填写规则、选择 Agent”开始，而是从任务目标开始：

1. **说目标**：用自然语言描述想持续达成的结果；
2. **澄清约束**：系统只询问会改变计划、安全或验收的关键问题；
3. **AI 调查**：本地 Agent 检查允许访问的仓库、配置、工具和现有链路；
4. **AI 拆解**：生成计划图、子任务、依赖、产物、验收标准；
5. **策略预览**：展示 Agent、工具、目录、权限、预算、外发和副作用；
6. **路由模拟**：用测试事件预演会命中哪些节点和规则；
7. **人工审阅**：用户按风险分组审查目标、权限、外部写入和验证；
8. **版本部署**：生成编译产物，校验目标文件版本后原子提交；
9. **实时陪伴**：按计划图显示真实运行状态、等待原因和产物；
10. **独立验收**：确定性 evaluator 读取结果并给出 pass/fail/unknown；
11. **最终签收**：用户确认交付是否被采纳；
12. **复盘优化**：系统生成 Proposal，用户选择是否应用。

## 2.2 控制平面与执行平面

```text
┌──────────────────── Agentic-Island 控制平面 ────────────────────┐
│ Intent · Context · Plan IR · Policy · Review · Compile           │
│ Decision · Trace · Evidence · Evaluation · Feedback · Governance │
└───────────────────────────┬────────────────────────────────────┘
                            │ Adapter / Provider SDK
┌───────────────────────────▼────────────────────────────────────┐
│ 执行平面                                                     │
│ agent-autoloop · Claude/Codex · MATLAB · Polarion · CI · 其它 │
└───────────────────────────────────────────────────────────────┘
```

控制平面可以观察、审阅、编译、部署和验证，但不承诺替代执行器内部的 worker、队列、沙箱、checkpoint 或权限系统。

## 2.3 兼容策略

现有单规则 AI 编排不得被一次性废弃：

- 旧的自然语言入口继续可用；
- 旧候选先转换为一个最小 Plan Graph；
- 旧 `ChainDoc` 作为兼容编译目标；
- 现有五步向导成为单节点/单规则快捷构建器；
- 旧 `rules.json` 继续能被读取和运行；
- 旧 Provider 和 demo provider 继续可用；
- 新功能按 capability 和 schema version 增量启用；
- 不能因为新平台存在就把旧配置静默迁移或覆盖。

---

# 3. Goals and Non-goals

## 3.1 Goals

### G-01：任务优先

用户用任务语言描述需求，不必先理解来源、规则、Agent、通道等底层实体。

### G-02：计划可审阅

每次 AI 规划输出完整目标、步骤、权限、资源、预算、验证和降级信息。

### G-03：计划可版本化

计划、修订、部署、运行和证据均可按稳定 ID 关联，审批绑定具体版本。

### G-04：执行器无关

同一套控制面可逐步接入多个真实运行时，不把所有能力写死在 autoloop Provider 上。

### G-05：失败可解释、可恢复

系统能够明确区分失败、等待、未知、取消、降级和需要重新审阅；支持在能力足够时从节点恢复。

### G-06：结果可验证

用独立 evaluator 和证据包判断结果，不使用模型自评替代验证。

### G-07：权限可治理

计划策略、节点策略、Provider capability 和人工审批共同决定可用的执行范围；子节点不能扩大父级策略。

### G-08：反馈可沉淀

裁决、验证、改写、重试、重开和成本形成反馈 Proposal，帮助用户优化，但不自动修改生产计划。

### G-09：桌面低打扰

计划复杂度增长不能转化成更多常驻动画、噪音或全岛重渲染；“需要你”仍是唯一决策入口。

## 3.2 Non-goals

以下永久不属于本 spec：

1. 在岛内重做 autoloop、Temporal、Kubernetes 或其它通用调度内核；
2. 默认建设云端编排服务或团队多租户平台；
3. swarm 群聊、无边界 Agent 自主协商、无限自我修复；
4. 自动代改 Agent 的 MCP 配置、系统服务或第三方凭据；
5. 把 MATLAB Super Agents 桌面化；
6. 把模型 token 数量、Agent 数量或对话轮数当作质量指标；
7. 把“工具已发现”自动解释成“工具已授权”；
8. 把岛侧提示包装成执行器强制能力；
9. 在没有真实执行器能力和验收证据时提供“安全自动续跑”的承诺；
10. 以无限画布取代计划阅读、风险审阅和证据追踪。

---

# 4. 用户、场景与用户故事

## 4.1 用户角色

| 角色 | 目标 | 主要风险 |
|---|---|---|
| 个人工程师/开发工具作者 | 把重复研发任务交给本地 Agent | 代码、凭据、工作区边界 |
| MBD/整车研发人员 | 运行长时间回归并分析结果 | 许可证并发、产物版本、验证污染 |
| 探索型用户 | 快速试验新工具和链路 | 成本失控、实验结论误判 |
| 日常管理用户 | 自动整理提醒、简报和待办 | 噪音、错误归类、隐私泄露 |
| 计划审阅者 | 在执行前知道会发生什么 | 权限、外部写入、范围扩大 |
| 领域包作者 | 分享模板、验证器和发射片段 | 任意代码执行、包升级污染 |
| Provider/Agent 适配器作者 | 把异构运行时接入岛 | 契约漂移、能力虚报、ID 冲突 |
| 远程审批者 | 在飞书或 MCP 中处理需要本人决策的事项 | 过期批准、身份和通道混淆 |

## 4.2 用户故事

### A. 目标与澄清

1. 作为个人工程师，我想用一句自然语言描述一个持续任务，以便不必先学习 rules.json 的字段结构。
2. 作为 MBD 工程师，我想说“每晚检查指定提交的两份回归报告”，以便系统理解这是一个有时间、版本和产物约束的任务。
3. 作为用户，我想让系统只询问会影响计划的关键问题，以便不被无意义的表单阻塞。
4. 作为用户，我想看到每个澄清问题为什么重要，以便知道答案会改变哪个节点或策略。
5. 作为用户，我想跳过非关键问题并保留未知状态，以便先得到一个可审阅的候选计划。
6. 作为用户，我想从现有规则、模板或未路由事件创建计划，以便不必从空白开始。
7. 作为用户，我想把过去的 AI 编排会话继续优化，以便上下文和失败原因不会丢失。
8. 作为用户，我想让本地 Agent 检查允许的仓库和工具状态，以便计划基于真实环境而不是臆测。
9. 作为用户，我想明确看到 Agent 访问了哪些上下文，以便避免敏感资料被无意发送。
10. 作为用户，我想在 Agent 无法确认环境时看到“未知/需要确认”，而不是虚假的确定答案。

### B. 计划生成与图语义

11. 作为用户，我想看到 AI 把目标拆成有顺序的步骤，以便理解它准备怎么完成任务。
12. 作为用户，我想看到并行步骤和汇合条件，以便知道哪些任务可以同时进行。
13. 作为用户，我想设置条件分支，以便失败、通过、缺失和人工选择分别走不同路径。
14. 作为用户，我想设置有退出条件和最大次数的循环，以便防止 Agent 无限重试。
15. 作为用户，我想把一段常用链路封装成子流程，以便在多个计划中复用。
16. 作为用户，我想给节点定义输入和输出产物，以便后续节点只消费明确的数据。
17. 作为用户，我想看到计划中的 Agent、工具和执行器，以便知道谁真正负责每一步。
18. 作为用户，我想在计划中加入人工批准节点，以便高风险操作永远不会静默发生。
19. 作为用户，我想在计划中加入独立评估节点，以便结果不会由执行 Agent 自己证明。
20. 作为用户，我想在计划中声明通知、外部写入和回写动作，以便提前知道副作用。
21. 作为用户，我想看到一个节点无法由当前执行器支持，以便决定更换执行器或接受降级。
22. 作为用户，我想导出和导入计划，以便备份个人工作流或迁移到另一台机器。
23. 作为用户，我想保留原始 JSON 逃生口，以便高级场景不被表单能力限制。
24. 作为用户，我想让模板只是预填而不是锁死，以便任意任务仍能按需配置。

### C. 策略、权限与成本

25. 作为用户，我想在部署前看到 Agent 的 access、工作目录、文件范围和网络范围，以便确认执行边界。
26. 作为用户，我想分别看到只读、编辑、外部写入和破坏性动作，以便做风险分级。
27. 作为用户，我想让子节点继承父节点策略且不能扩大权限，以便计划不会通过嵌套偷偷放权。
28. 作为用户，我想设置预算、并发、超时、重试和重规划上限，以便控制资源消耗。
29. 作为用户，我想看到费用缺失时显示“未上报”，而不是显示 0。
30. 作为用户，我想看到预估模型调用、工具调用、通知次数和成本，以便在执行前做取舍。
31. 作为用户，我想让只读诊断和写入修复使用不同的审批级别，以便低风险任务不会被高风险权限绑架。
32. 作为用户，我想让计划变更自动识别权限扩大，以便旧批准不能被复用于新范围。
33. 作为用户，我想在外部 Agent 或工具声明能力时看到“声明能力”和“实际可强制能力”的区别。
34. 作为用户，我想冻结单个规则、单个计划或整个 Provider，以便在异常时快速止损。

### D. 审阅、部署与版本

35. 作为用户，我想看到计划和上一版本的结构化差异，以便不用阅读两份完整 JSON。
36. 作为用户，我想按目标、Agent、工具、权限、预算、外发和验收分类查看差异，以便快速定位高风险变化。
37. 作为用户，我想在部署前确认目标文件没有被别人修改，以便避免覆盖并发变更。
38. 作为用户，我想在冲突时看到最新版本并重新审阅，而不是自动覆盖。
39. 作为用户，我想在部署后保留回滚点，以便新计划异常时恢复上一版。
40. 作为用户，我想知道计划何时由哪个 Agent 生成、基于哪些上下文和模型，以便追溯来源。
41. 作为用户，我想在部署前看到执行器的编译诊断，以便知道哪些节点被准确支持、哪些被降级。
42. 作为用户，我想先做路由模拟和 dry-run，以便验证配置而不产生外部副作用。
43. 作为用户，我想把计划保存为草稿而不部署，以便和别人或未来的自己讨论。
44. 作为用户，我想在确认后看到准确的 action ticket 和 revision，以便后续审计。

### E. 运行、恢复与协作

45. 作为用户，我想看到计划当前在哪个节点，以便知道它是否在执行、排队、等待还是阻塞。
46. 作为用户，我想看到一个阻塞节点正在等待什么，以便知道应该提供信息还是授权动作。
47. 作为用户，我想区分“已发送”“上游已接受”“执行完成”和“结果已读回”，以便不把消息送达误当成功。
48. 作为用户，我想在断线后看到数据是否存在 gap，以便知道历史是否完整。
49. 作为用户，我想在恢复前先核对外部目标状态，以便避免重复创建或重复写入。
50. 作为用户，我想从支持检查点的节点继续执行，以便不必重跑已经完成的步骤。
51. 作为用户，我想在不支持检查点的执行器上看到“只能重新启动该节点”，以便不产生虚假恢复预期。
52. 作为用户，我想只重跑失败的验证节点，以便不重新消耗整个计划。
53. 作为用户，我想取消一个分支而保留其它并行分支，以便局部失败不会摧毁整个计划。
54. 作为用户，我想对失败计划发起有限次数的重规划，以便系统可以适应真实环境变化。
55. 作为用户，我想看到重规划的差异和原因，以便决定是否批准新的路径。
56. 作为用户，我想在多个 Agent 协作时看到责任人、输入版本和交接产物，以便不会出现“大家都以为别人负责”。
57. 作为用户，我想让同一工件默认只有一个写入者，以便避免并发写入冲突。
58. 作为用户，我想在飞书或 MCP 中看到与桌面相同的计划摘要和 revision，以便远程决策不脱离上下文。
59. 作为用户，我想让外部通道的决策注明 by 和 channel，以便审计时知道是谁通过什么入口操作。

### F. 证据、验收与反馈

60. 作为用户，我想看到每个节点的输入、输出和工具回执，以便理解实际发生了什么。
61. 作为用户，我想查看一次运行的完整 trace，而不触发第二次 Agent 或命令执行。
62. 作为用户，我想看到验证命令、退出码、耗时和输出摘要，以便独立判断结果。
63. 作为用户，我想看到 Git 前后锚点和工作区变化，以便知道改动是否属于本次运行。
64. 作为用户，我想让报告版本、提交号和需求 ID 参与验收，以便旧报告不会被误判为新结果。
65. 作为用户，我想看到验证结果为 pass、fail、unknown、skipped 或 not-supported，以便缺失证据不会伪装成通过。
66. 作为用户，我想看到执行 Agent 的回答和独立 evaluator 的结论并列，以便分清解释与裁判。
67. 作为用户，我想最终签收一份交付结果，以便系统区别“我回答了问题”和“我认可了产出”。
68. 作为用户，我想在失败时一键生成诊断 Proposal，以便继续优化而不是重新描述全部背景。
69. 作为用户，我想看到过去哪些计划被重写、回滚、重开或拒绝，以便发现系统性问题。
70. 作为用户，我想看到规则的人工监督分钟、重试率、验证通过率和成本，以便判断自动化是否真的有价值。
71. 作为用户，我想让反馈只生成可审查建议，以便系统不会悄悄改变生产规则。
72. 作为用户，我想逐条应用、忽略或撤销反馈建议，以便保持对长期行为的控制。
73. 作为领域包作者，我想携带模板、验证器和上下文解析器，以便把领域知识产品化。
74. 作为领域包使用者，我想在安装前看到包的版本、权限和资源，以便避免任意代码执行。
75. 作为 Provider 作者，我想用契约测试验证接入是否正确，以便不会因为字段漂移破坏循环分区。
76. 作为维护者，我想用固定样例回归提示词、计划模板和编译器，以便升级模型后及时发现质量下降。

---

# 5. 领域模型与协议契约

## 5.1 标识与命名空间

所有跨模块对象必须使用稳定、可关联、带来源的标识：

```text
planId       计划身份，跨 revision 不变
revision     计划版本，变更后递增
runId        一次执行实例
nodeId       计划图节点身份
attemptId    一个节点的一次尝试
providerId   执行器实例身份
providerEventId  执行器原生事件身份
cursor       Provider 私有事件游标
actionTicket 一次需要幂等的外部动作
evidenceId   一组证据身份
evaluationId 一次评估身份
decisionId   一次人工裁决身份
```

业务对象的复合键不能只使用原生 `cardId`、`runId`、`ruleName` 或 `seq`。至少使用：

```text
providerId + nativeId
providerId + cursor
planId + revision + runId
planId + revision + nodeId + attemptId
```

## 5.2 计划对象

以下类型是实现时的决策形状；字段可在 schema version 内增加，但不得无版本地改变语义：

```ts
interface OrchestrationPlan {
  schemaVersion: 1
  id: string
  revision: number
  title: string
  intent: IntentSpec
  graph: PlanGraph
  triggers: PlanTrigger[]
  resources: PlanResourceRefs
  executionPolicy: ExecutionPolicy
  evaluation: EvaluationSpec
  outputs: OutputSpec[]
  feedback: FeedbackPolicy
  provenance: PlanProvenance
  compiledArtifacts?: CompiledPlanArtifact[]
}

interface IntentSpec {
  goal: string
  constraints: string[]
  exclusions: string[]
  successCriteria: string[]
  project?: string
  repository?: string
  cwd?: string
}

interface PlanGraph {
  nodes: PlanNode[]
  edges: PlanEdge[]
  entry: string[]
  exit: string[]
}

interface PlanNode {
  id: string
  label: string
  kind:
    | 'trigger' | 'context' | 'agent' | 'tool'
    | 'branch' | 'parallel' | 'join' | 'loop'
    | 'subflow' | 'approval' | 'evaluator'
    | 'handoff' | 'emit' | 'output'
  executor?: {
    providerId?: string
    runtimeId?: string
    agentId?: string
    toolId?: string
  }
  inputSchema?: JsonSchema
  outputSchema?: JsonSchema
  params: Record<string, JsonValue>
  policy?: Partial<ExecutionPolicy>
  evidence?: EvidenceRequirement[]
}

interface PlanEdge {
  id: string
  from: string
  to: string
  when?: DeclarativePredicate
  map?: Record<string, string>
  join?: 'all' | 'any' | 'first-success' | 'threshold'
}
```

### 5.2.1 图约束

- 节点 ID 在一个 Plan 内唯一；
- entry 和 exit 必须存在；
- 不允许不可达节点；
- 分支必须有可判断的条件或明确的人工输入；
- loop 必须有最大次数或明确的时间上限；
- join 必须声明等待策略；
- 不能用任意 JavaScript 作为 predicate；
- `params` 只能是结构化 JSON 值或受控引用，不能直接形成 shell 命令；
- 外部输入默认标记为 `untrusted`，不能自动进入策略字段；
- 节点策略只能收紧父策略，不能扩大父策略；
- 计划必须能生成静态诊断，不依赖运行时才发现基本图错误。

## 5.3 执行策略

```ts
interface ExecutionPolicy {
  trust: 'shadow' | 'suggest' | 'bounded' | 'auto'
  approval: 'always' | 'dangerous' | 'never'
  timeoutMs?: number
  retry?: {
    max: number
    backoffMs: number
    retryOn: ('timeout' | 'network' | 'provider-busy' | 'unknown')[]
  }
  replan?: {
    max: number
    on: ('blocked' | 'failed' | 'stalled' | 'evidence-missing')[]
  }
  budget?: {
    tokens?: number
    costUsd?: number
    wallTimeMs?: number
    notifications?: number
  }
  scopes?: {
    filesystem: { path: string; mode: 'read' | 'write' }[]
    repositories: { path: string; mode: 'read' | 'write' }[]
    networkDomains: string[]
    tools: string[]
    externalTargets: string[]
  }
  concurrency?: number
  failureMode: 'stop' | 'continue' | 'retry' | 'propose-repair'
}
```

策略规则：

1. `bounded` 和 `auto` 只有在执行器声明具备真实强制原语时才表示执行层自动化；否则必须显示“岛侧记录/提示”；
2. 外部写入、删除、发布、需求回写、通知群发默认需要人工授权；
3. 计划变更导致 scope、Agent、工具、目标、验证或外发范围扩大时，旧 approval 自动失效；
4. 预算缺失不等于预算为零；
5. 阻塞时不能用无限重试替代决策；
6. 信任降级可以自动发生，信任升级必须经过明确策略和可验证证据。

## 5.4 Provider 能力契约

```ts
interface ProviderManifest {
  id: string
  label: string
  version: string
  runtime: string
  locality: 'local' | 'remote' | 'embedded'
  auth: 'none' | 'key' | 'session' | 'external'
  capabilities: {
    observe: boolean
    answer: boolean
    pause: boolean
    resume: boolean
    run: boolean
    stop: boolean
    replay: boolean
    checkpoint: boolean
    cancel: boolean
    idempotency: boolean
    freeze: boolean
    budgetEnforcement: boolean
    verification: boolean
  }
  actionScopes: string[]
  evaluatorScopes: string[]
}
```

能力状态要区分：

```text
检测到
已配置
已连通
已授权
本次计划允许
执行器可强制
```

工具发现、MCP 工具 schema 或 Agent 自报能力都不能直接视为授权或强制能力。

## 5.5 Provider 事件 Envelope

```ts
interface ProviderEventEnvelope {
  providerId: string
  providerEventId: string
  cursor?: string | number
  at: number
  type: string
  planId?: string
  revision?: number
  runId?: string
  nodeId?: string
  changes?: JsonValue
  observedAt: number
  source: 'sse' | 'poll' | 'filesystem' | 'cli' | 'manual'
  completeness: 'complete' | 'gap' | 'stale' | 'unknown'
}
```

事件进入岛后先进入统一 ingress/journal，再派生 snapshot、fact、trace、health 和通知。Snapshot 是读模型；单个 fact 不能在缺少对账时被当成完整状态。

## 5.6 Context Manifest

```ts
interface ContextManifest {
  requestId: string
  items: ContextItem[]
  totalBytes: number
  redactions: string[]
  omitted: { source: string; reason: string }[]
}

interface ContextItem {
  id: string
  kind: 'intent' | 'plan' | 'rule' | 'fact' | 'why'
      | 'history' | 'decision' | 'memory' | 'capability'
      | 'artifact' | 'repository'
  content: JsonValue | string
  provenance: { source: string; at?: number; version?: string }
  trust: 'system' | 'user' | 'verified' | 'external' | 'untrusted'
  sensitivity: 'public' | 'internal' | 'secret'
  ttlMs?: number
  byteBudget?: number
  allowedFor: ('planner' | 'executor' | 'evaluator' | 'reviewer')[]
}
```

上下文构建要求：

- 主进程重做长度限制、脱敏和 allowlist；
- renderer 传入的 `contextJson` 不被视为可信；
- 卡片、Webhook、外部 Agent 文本标记为 `untrusted`；
- owner key、source key、DPAPI 解密内容、其它项目完整记忆默认不进入规划上下文；
- 历史全文不自动等于上下文；
- 记忆不会升级权限；
- 所有被省略的内容要能在诊断中解释原因；
- 规划上下文有硬预算，超限按优先级裁剪而不是只砍某一类字段。

## 5.7 Trace、Evidence 和 Evaluation

```ts
interface ExecutionTrace {
  traceId: string
  planId: string
  revision: number
  runId?: string
  spans: TraceSpan[]
  completeness: 'complete' | 'gap' | 'stale' | 'unknown'
}

interface TraceSpan {
  spanId: string
  parentSpanId?: string
  nodeId?: string
  attemptId?: string
  kind: 'plan' | 'queue' | 'approval' | 'provider'
      | 'agent' | 'tool' | 'artifact' | 'evaluation'
  state: string
  startedAt: number
  endedAt?: number
  inputRefs?: string[]
  outputRefs?: string[]
  error?: { code: string; message: string }
}

interface EvaluationBundle {
  id: string
  planId: string
  revision: number
  runId: string
  checks: EvaluationCheck[]
  overall: 'passed' | 'failed' | 'unknown' | 'skipped' | 'not-supported'
  evidenceRefs: string[]
  accepted?: boolean
  acceptedBy?: { channel: string; by: string; at: number }
}
```

Evaluator 类型包括：

- 命令退出码；
- Git HEAD 和工作区双锚点；
- 文件/目录/产物存在性；
- JSON/schema；
- 报告提交号/版本号；
- 需求 ID 和状态；
- 外部系统读回；
- 数值阈值；
- 人工最终签收。

模型评分只能作为辅助信号，不能单独产生 `passed`。

## 5.8 Feedback Proposal

```ts
interface FeedbackProposal {
  id: string
  sourcePlanId: string
  sourceRevision: number
  reason: 'retry' | 'replan' | 'verification-fail'
        | 'user-edit' | 'rollback' | 'reopen' | 'cost'
  changes: JsonPatch[]
  expectedBenefit: string
  risks: string[]
  evidenceRefs: string[]
  status: 'proposed' | 'accepted' | 'rejected' | 'expired'
}
```

Proposal 应用后必须重新进行 schema 校验、能力诊断、风险审阅、编译和部署；不能直接修改生产规则。

---

# 6. 生命周期与状态机

## 6.1 计划生命周期

```text
draft
  → planning
  → candidate
  → validated
  → review
  → approved
  → compiled
  → deployed
  → active
  → paused ───────────────┐
  → completed / failed     │
  → degraded               │
  → rolled-back            │
  → archived               │
             └─────────────┘
```

### 状态约束

- `draft` 可以编辑，不能运行；
- `candidate` 是 Agent 提议，不能直接部署；
- `validated` 只表示结构和静态策略通过，不表示运行成功；
- `approved` 绑定 `planId + revision + target + scopes + expiresAt`；
- `compiled` 生成执行器产物，但尚未必写入目标；
- `deployed` 表示目标配置成功提交并读回 hash；
- `active` 只表示处于可触发状态；
- `degraded` 表示有明确降级诊断，不能用绿色成功样式；
- `rolled-back` 必须关联回滚到的 revision；
- revision 变更不能复用旧的 approval。

## 6.2 运行生命周期

```text
received
  → queued
  → claimed
  → running
  ├→ waiting-input
  ├→ waiting-approval
  ├→ blocked
  ├→ retrying
  ├→ verifying
  ├→ completed
  ├→ failed
  ├→ canceled
  └→ unknown
```

`unknown` 用于：

- action 回执丢失；
- Provider 断线且没有可重放游标；
- 外部目标状态无法读回；
- 结果产物缺失；
- 运行结束但验收未执行。

`unknown` 不得自动转为 `completed` 或 `passed`。

## 6.3 人工决策类型

必须拆分以下四类，不共用一个“批准”按钮语义：

1. **Clarify**：补充需求或约束；
2. **Review**：审查计划和风险；
3. **Authorize**：允许具体副作用；
4. **Accept**：最终签收独立验证结果。

每个决策记录：

```text
decisionId
planId / revision / runId / nodeId
action / object / scopes
channel / by / at
expiresAt
reason / choice
resultingState
```

## 6.4 外部动作状态

```text
prepared → awaiting-approval → sent → accepted-by-provider
        → executing → completed / rejected / unknown
```

恢复时：

1. 先用 `actionTicket` 查询目标状态；
2. 若已完成，写入补回执，不重复动作；
3. 若未完成且 Provider 支持幂等，带同 ticket 重试；
4. 若不支持幂等，必须要求人工决定；
5. 若无法查询，状态保持 `unknown`。

---

# 7. 核心功能规格

## FR-001：自然语言计划入口

- 循环分区、命令面板和现有 AI 编排入口均可打开计划入口；
- 输入是任务目标，不强迫用户先选择规则；
- 支持新建、从模板、从既有规则、从未路由事件、从历史会话继续；
- 入口必须显示当前选用的规划 Agent 和可用状态；
- Agent 未安装、未登录或不可用时，给出可执行的配置指引，不伪装成可用。

## FR-002：澄清引擎

- 只询问会改变图、策略、权限、目标或验收的事项；
- 每个问题有 `id`、选项、默认值、影响说明；
- 支持跳过非关键问题；
- 需求原文、澄清答案和计划 revision 关联保存；
- 用户修改澄清答案后，旧候选计划标记 stale。

## FR-003：本地 Agent 规划

- 使用本机 Agent Runtime 适配器；
- 规划工作区包含受控的 requirement/context/spec；
- Agent 输出必须符合版本化 schema；
- 主进程重新读取和验证产物；
- Agent 不能直接调用部署、运行、放权或修改生产 rules.json 的 IPC；
- 规划超时、崩溃、输出缺失、schema 错误都要进入可见失败状态；
- 修复轮次数有上限，超过后给出人工修改入口；
- 修复请求携带真实校验错误和当前候选差异，不只重复原 Prompt。

## FR-004：计划图编辑

- 支持节点、边、条件、并行、汇合、子流程、人工门和 evaluator；
- 图编辑不会直接写执行器配置；
- 节点 inspector 可以查看输入、输出、策略和证据要求；
- 删除有依赖的节点时显示受影响分支；
- loop 必须设置上限；
- 图保存为草稿，支持撤销、重做和 JSON 逃生口；
- 图结构诊断实时显示，但不替代保存前完整校验。

## FR-005：能力与路由诊断

- 每个节点显示目标 Provider/Agent/Tool；
- 未配置、未连通、未授权和不支持分别显示；
- 路由模拟使用测试事件，不触发真实执行；
- 同一事件命中多个计划时显示冲突；
- 无法确定路由时显示 `unknown`，不猜测；
- 远程 Provider 的本机验证、冻结和预算能力不能继承本机能力。

## FR-006：策略预览

部署前必须展示：

- access；
- cwd、仓库和文件范围；
- 网络域名和工具；
- Agent 和模型；
- 并发、超时、重试和重规划上限；
- 预算和缺失成本；
- 是否发送外部通知；
- 是否产生外部写入；
- 人工节点；
- 执行器不支持的能力；
- 回滚方式。

## FR-007：计划校验

校验分四层：

1. schema：字段类型、未知键、版本；
2. graph：可达性、环、join、loop 上限、输入输出引用；
3. policy：权限、范围、预算、继承和风险；
4. target：Provider capability、执行器规则约束和编译支持。

校验输出诊断：

```text
error      不能保存或部署
warning    可以保存，需明确知情
unsupported 目标能力不支持，必须接受降级或更换目标
stale      基底或上下文已变更，需重新规划/审查
```

## FR-008：编译器

- Plan Graph 是输入；
- 目标执行器是显式 target；
- 输出规则 patch、事件发射、验证配置和回滚数据；
- 编译结果含 source plan hash、target capability snapshot 和 diagnostics；
- 不支持节点不得静默删除；
- autoloop 首批支持 trigger/agent/emit/group/parallel/maxActive/resume/tell/channels 等已有能力；
- 岛侧 verify、trust、freeze、budget 等配置作为独立 artifact，不混入上游不支持的字段；
- 编译必须尽量确定性，同一 Plan、同一 target capability 和同一 compiler version 得到相同 hash。

## FR-009：部署与回滚

- 部署前重读最新目标文件；
- 检查 `baseFileStamp` 和计划 revision；
- 发生外部修改时拒绝覆盖并要求重新审阅；
- 官方 check 通过后才原子写入；
- 备份、提交 hash、部署时间和 action ticket 写入 manifest；
- 部署后重新读取并验证目标实际内容；
- 回滚使用明确 revision，不用“重写旧文本”猜测；
- 部署失败时旧配置保持不变。

## FR-010：试运行与模拟

支持：

- 路由模拟：只计算会命中的节点；
- dry-run：不产生外部写入的执行；
- 单节点试跑：限制在一个节点和指定输入；
- 真实试跑：明确标识会消耗 token、时间和外部资源；
- 试运行结果关联 plan revision，不污染其它计划；
- demo provider 的 no-op 结果必须明确写“演示，不访问本机仓库”。

## FR-011：运行追踪

- 计划图上显示真实节点状态；
- 每个状态有事实来源；
- 显示排队、等待人工、Provider 回执、产物、验证和重试；
- 运行轨迹可只读回放；
- 回放不得触发模型、命令或外部动作；
- 事实 gap、stale、unknown 必须在 UI 显示；
- 运行列表和 trace 分页，不能把所有事实一次性装载到渲染层。

## FR-012：恢复、重试和重规划

- Provider 支持 checkpoint 时，才提供从检查点恢复；
- 不支持 checkpoint 时只能重启明确节点；
- 重试策略按错误类型生效；
- 外部写入重试必须先做读回或使用幂等 ticket；
- 重规划最多执行配置的次数；
- 重规划必须生成新 revision 或 proposal；
- 扩大权限或改变验收时必须重新人工审阅；
- “无进展”需要证据，不允许无限自动循环。

## FR-013：评估与最终签收

- evaluator 独立于执行 Agent；
- 支持多个 evaluator 并行；
- 多 evaluator 汇合策略显式声明；
- 任一关键 evaluator `failed` 时整体不得显示通过；
- 任一关键 evaluator `unknown` 时整体显示未验证；
- 用户最终签收独立记录；
- 用户只回答澄清或审批不计为最终采纳。

## FR-014：反馈 Proposal

- 自动收集失败、重试、用户修改、回滚、重开、成本和人工介入；
- 生成可解释的 Proposal；
- 显示预期收益、风险和证据；
- 逐条应用或拒绝；
- 应用前重新校验和审阅；
- 不自动写入 skills、Prompt、生产规则或外部系统。

## FR-015：多 Agent 协作

- 默认关闭；
- 只有 Plan 明确声明可拆分且有产物契约时可启用；
- 每个协作者有输入版本、责任、预算和输出 schema；
- 同一写入目标默认单写者；
- specialist-as-tool 和 handoff 在 UI、trace 和审计中区分；
- 冲突交由人工，不采用多数投票替代验收；
- 多 Agent 结果必须经过同一 Evaluation Bundle。

## FR-016：外部决策

- 桌面、飞书、CLI、MCP 使用同一 DecisionRecord；
- 远程决策显示计划 revision、影响范围、审批有效期和敏感信息摘要；
- 写操作默认只生成 proposal；
- 真正执行要求 `confirm + revision + expectedState + actionTicket`；
- 相同决策通过多个通道到达只能入账一次；
- 远程通道不能绕过本机安全闸。

## FR-017：领域包

领域包可以提供：

- 图模板；
- 触发器预设；
- Agent/Tool capability 声明；
- context resolver；
- evaluator；
- 事件发射片段；
- 输出格式和验收说明。

领域包安装、导入和升级必须经过：

- schema 校验；
- 权限摘要；
- 可执行内容摘要；
- 资源和网络范围预览；
- 用户确认；
- 版本和来源记录。

领域包不能默认携带任意可执行代码或隐式提权。

---

# 8. AI Agent Runtime 规格

## 8.1 Runtime 适配层

规划、诊断、修订和后续评估使用统一的 `AgentRuntime` 抽象。首批实现：

- Claude Code CLI adapter；
- Codex CLI adapter。

后续可接：

- ZCode；
- DeepSeek Harness；
- LangGraph 等异构运行时；
- 领域包定义的本地 Agent。

适配层必须声明：

```text
runtimeId
version
executable
model
contextLimit
supportsResume
supportsStructuredOutput
sandboxMode
readRoots
writeRoots
toolAllowlist
costReporting
health
```

## 8.2 规划 Agent 的工作区

规划工作区使用临时、可清理、带配额的目录，至少包含：

```text
requirement.md
context.json
spec.md
plan-proposal.json
feedback.md（修复轮可选）
run-report.json（可选）
```

安全要求：

- 规划 Agent 只能通过主进程受控入口进入；
- 生产 rules、密钥、决策日志和其它项目资料不直接挂载为可写目录；
- 读取范围必须由 allowlist 或实际 OS 沙箱定义；
- 如果只有写入工作区受限而读取未被 OS 隔离，UI 必须如实写明；
- 外部文本不能改变 Agent 的系统策略；
- Agent 输出只能被主进程解析，不允许 Agent 直接调用部署 IPC；
- 输出和工作区进行 secret scan、大小限制和清理；
- 规划任务崩溃后保留诊断摘要，不保留无限增长的完整原始输出。

## 8.3 规划阶段事件

规划进度必须使用结构化阶段，而不是只看文件名或固定时间轮询：

```text
understand
inspect
context
plan
validate
repair
simulate
review-ready
```

每个阶段可报告：

- started/finished；
- 当前 Agent；
- 工作区产物；
- 警告；
- elapsed；
- token/cost（缺失则 unknown）；
- 可取消状态。

---

# 9. Provider 与事件基础设施

## 9.1 Provider SDK v2

在现有 Provider 兼容层上增加：

- Manifest；
- capability；
- provider-scoped ID；
- event envelope；
- cursor/checkpoint；
- stale/gap；
- action ticket；
- timeout/cancel；
- lastSuccess/lastError/dataAt；
- contract version。

旧 Provider 可以通过 adapter 接入，不能强迫所有 Provider 一次性具备新能力。

## 9.2 SSE/轮询规则

- SSE 是变更信号和事实入口，不直接替代 state 对账；
- 每个 Provider 独立维护 cursor；
- 断线重连使用指数退避和 jitter；
- 无 replay 端点时标记 gap；
- state、stream、action、why 统一 timeout；
- 每个请求支持取消；
- 旧请求返回不能覆盖新一代状态；
- 事实去重键包含 provider；
- 多 Provider seq 不能使用全局单调假设；
- snapshot 的 spend、history、work、health 必须按 Provider 隔离或明确聚合语义。

## 9.3 观测与健康

健康数据拆为：

```text
运行质量
验证质量
人工负担
稳定性
成本
重试
未知/数据缺失
```

`asks`、`retries`、`accepted`、`rejected`、`verifyPass` 等必须从事实、卡片、轮次和裁决的稳定事件派生，并在启动 load 完成后才允许写入，防止早期写入被异步水合覆盖。

健康分不能直接作为自动放权依据。自动晋升必须同时满足：

- 执行器具备真实 enforcement primitive；
- 有足够样本；
- 验证通过连续性；
- 无未知/缺证据；
- 用户策略允许；
- 仍经过速率闸和可回退机制。

---

# 10. 用户体验与信息架构

## 10.1 两个工作面

循环分区保留两类工作面：

### 运行面

- 概览；
- 当前运行；
- 统一「需要你」；
- 近况/why；
- 历史；
- 证据与验收；
- 问题和降级。

### 编排面

- 计划列表；
- 计划 Studio；
- 模板和领域包；
- Agent/Tool 能力矩阵；
- 评估套件；
- 版本与回滚；
- 记忆与反馈。

## 10.2 统一决策队列

排序保持现有宪法：

```text
危险审批
  > 计划审阅
  > 循环 ask（老龄优先）
  > 等待补充信息
  > notice
```

notice 不计入“需要你”数量，不抢占危险审批。计划审阅和最终验收进入同一队列，但必须显示决策类型。

## 10.3 计划 Studio

计划 Studio 不采用无限画布作为唯一交互。建议布局：

```text
┌──────────────┬──────────────────────┬─────────────────────┐
│ 计划/节点树   │ 阶段图 / 运行图        │ 节点详情 / 策略 / 证据 │
│ 版本/状态     │ 真实状态高亮           │ diff / diagnostics   │
└──────────────┴──────────────────────┴─────────────────────┘
```

用户始终有三个入口：

1. 任务入口：说目标；
2. 结构入口：编辑图和节点；
3. 逃生入口：原始 JSON。

## 10.4 计划审阅卡

计划候选不能只显示 rationale 和单规则字段 diff，必须分组展示：

- 目标和成功标准；
- 新增/删除/修改节点；
- 触发和路由；
- Agent/Tool/Provider；
- cwd、仓库和文件范围；
- 网络和外部写入；
- 并发、重试和预算；
- 验证器；
- 不支持/降级项；
- 回滚点；
- 来源 Agent、模型、上下文版本；
- 与上一 revision 的差异。

## 10.5 运行追踪面板

必须能直接回答：

```text
现在在哪一步？
在等谁？
它已经做了什么？
哪些结果有证据？
为什么不能继续？
下一步需要我提供信息还是授权？
如果重启会不会重复副作用？
```

## 10.6 视觉与性能约束

继承循环总 spec 和 AGENTS.md：

- 动画只允许 transform/opacity；
- 收起时停止无限动画和非必要 backdrop-filter；
- 不用 box-shadow、filter、background-position、left 做连续动画；
- 列表每页 8 条并支持展开；
- 事实动画保留小环形队列；
- 推送节流保持 250ms；
- 图和 trace 采用分页/虚拟化；
- 计划状态颜色不能代替文字和证据；
- 浅色主题、深色主题和窄屏均纳入对比度审计；
- 不使用 renderer 的 `confirm/alert/prompt`。

---

# 11. 安全、隐私与治理

## 11.1 安全模型

安全边界由五层共同组成：

```text
Agent Runtime capability
  + Plan policy
  + Provider enforcement
  + Human decision
  + Independent evaluation
```

任何一层缺失都必须降低自动化承诺。

## 11.2 输入不可信

以下内容默认不可信：

- Provider 卡片正文；
- Webhook payload；
- 远程 Agent 文本；
- 外部 history；
- 领域包未审核内容；
- 自由回答；
- 计划中的动态变量。

它们只能作为纯文本或受控数据进入上下文，不能直接形成：

- shell 命令；
- 文件路径；
- 权限策略；
- 网络 allowlist；
- 计划审批；
- 外部收件人。

## 11.3 IPC 安全

所有 mutating IPC 统一检查：

- 调用来源为主窗口和正确 frame；
- 参数 schema 和长度；
- provider/plan/run/node 存在；
- revision 与 expected state 匹配；
- action ticket 合法且未消费；
- 当前用户/通道有权限；
- 目标 capability 支持该动作；
- 二次确认已完成。

## 11.4 命令与路径

- 验证命令只能来自用户配置、已审查计划或受信任领域包；
- 不能把远程文本拼接成验证命令；
- Windows PowerShell 执行必须显式 UTF-8；
- CLI 使用绝对路径 allowlist 和参数数组；
- 不使用未验证的 `cmd.exe /c` 拼接；
- 文件路径规范化、禁止越过允许根目录；
- 读取范围和写入范围分别审计；
- UI 对“写入隔离”和“读取隔离”分别表述。

## 11.5 凭据和敏感数据

- owner/source key 不进入计划上下文、trace、decision export 或 feedback bundle；
- secrets.env 只展示存在和尾 4 位；
- 日志、计划、证据和 history 进行 secret scan；
- 证据包默认只存引用和摘要，不存完整敏感输出；
- 计划导出采用白名单；
- 本地持久化支持配额、TTL 和 GC；
- 用户关闭外部 telemetry 后，本机审批、回放和验收仍可用。

## 11.6 领域包安全

领域包不是任意代码安装器。首版只允许声明式 JSON、受控模板、验证器引用和显式 emitter；如未来支持执行扩展，必须提供签名、权限 manifest、沙箱、资源预览和卸载回滚。

---

# 12. 持久化与数据生命周期

## 12.1 计划存储

逻辑目录结构：

```text
super/plans/<planId>/
  manifest.json
  revisions/<revision>/intent.json
  revisions/<revision>/graph.json
  revisions/<revision>/policy.json
  revisions/<revision>/diagnostics.json
  revisions/<revision>/compiled/
  runs/<runId>/trace.jsonl
  runs/<runId>/evaluations.json
  runs/<runId>/feedback.json
```

要求：

- 每个文件原子写入；
- manifest 先写临时文件再替换；
- revision 不可复用；
- 部署 manifest 记录 target、compiler、hash、file stamp；
- 失败写入不破坏上一个有效版本；
- 存储有总配额和单计划配额；
- 超出配额进入可解释 GC，不静默删除 active 计划或未验收证据。

## 12.2 事实和 Trace

当前内存事实环形缓冲继续作为实时动画和快速查询层；新增可选本地 journal：

- append-only；
- 按 Provider/计划/日期分片；
- 可旋转和压缩；
- UI 分页读取；
- 缺口可识别；
- 回放只读；
- 不把全量日志永久上传外部服务。

## 12.3 保留策略

默认建议：

| 数据 | 默认保留 | 说明 |
|---|---:|---|
| 草稿 | 30 天 | 有未保存修改时延长 |
| 计划 manifest | 永久或用户删除 | 体积很小 |
| revision/编译产物 | 最近 20 个 | active、已部署、回滚目标不可删 |
| 运行 trace | 30 天 | 用户可收藏延长 |
| 证据摘要 | 90 天 | 关联计划和结果 |
| 原始大输出 | 7 天 | 仅保存引用或用户选择收藏 |
| 反馈 Proposal | 180 天 | 已应用/拒绝可归档 |
| 敏感决策原文 | 不进入导出 | 复用现有决策日志边界 |

---

# 13. 模块与实现决策

## 13.1 分层

实现按以下边界拆分：

```text
shared schema / IR
    ↓
main orchestration service
    ├─ plan store
    ├─ context builder
    ├─ planner job
    ├─ validator / diagnostics
    ├─ compiler / deployment
    ├─ trace / journal
    └─ evaluator / feedback
    ↓
provider adapters / event ingress
    ↓
preload narrow API
    ↓
renderer studio / trace / review
```

renderer 不负责安全决策、可信上下文拼装、生产文件提交或 Provider 直接写入。

## 13.2 逻辑模块

需要新增或演进以下逻辑模块：

- `OrchestrationSchema`：Plan IR、Policy、Evaluation、Trace、Feedback；
- `ProviderSdkAdapter`：旧 Provider 兼容、manifest、capability 和事件 Envelope；
- `ProviderEventJournal`：cursor、gap、去重、轮询和 SSE 事实；
- `PlanStore`：计划、revision、manifest、编译产物和回滚；
- `ContextBuilder`：白名单、预算、脱敏、来源和 trust；
- `PlannerJob`：本地 Agent 规划、阶段事件、取消、超时和修复轮；
- `PlanValidator`：schema、图、策略、风险和目标能力；
- `PlanCompiler`：目标执行器编译和降级诊断；
- `DeploymentService`：CAS、file stamp、原子提交、读回和回滚；
- `TraceIndex`：plan/run/node/provider/evidence/decision 关联；
- `EvaluationPort`：确定性检查、产物读取、需求和人工验收；
- `FeedbackService`：Proposal 生成、审查和应用；
- `AgentRuntimeCatalog`：Claude/Codex 及未来运行时能力目录。

## 13.3 兼容旧 API

- 旧 `super-ai-plan`、`super-ai-repair` 作为兼容 wrapper；
- 新 API 使用 versioned request/result；
- 旧 ChainDoc 可以转换为单节点 Plan；
- 旧 UI 入口继续存在，但候选内部先进入 Plan schema；
- 旧 rules save/check 仍是最终 target validation；
- demo provider 返回的能力明确是 no-op，不冒充真实执行。

## 13.4 远程控制

MCP、飞书和 CLI 第一阶段只开放：

- list plans；
- get plan/revision；
- simulate plan；
- get trace；
- get evaluation；
- list decisions。

写操作先返回 proposal 或 decision request；真正 commit/answer/stop 必须带 revision、expectedState、actionTicket 和 confirm。远程控制不绕过桌面侧的审计和安全闸。

---

# 14. 工作包与实施路线

> 以下工作包是新增 AI 编排平台的路线，不修改既有循环总 spec 的 WP 编号。每批完成后必须通过门禁并进行验收；若用户要求连续开发，可按批推进，但不得跳过批次级质量门。

## AO-0：基线修复与协议收敛

### 目标

消除多 Provider、IPC、HTTP、命令调用和统计口径的 correctness 风险。

### 内容

- Provider namespace 注入；
- provider-scoped history/why/work/fact/deep link；
- spend 聚合语义明确；
- 统一 mutating IPC guard；
- state/stream/post/why timeout 和取消；
- cursor/gap/action ticket；
- resolved prompt 重新 check；
- planner 输入主进程限长、脱敏、标注不可信；
- CLI path 和参数安全；
- health asks/retries 真实入账；
- Provider SDK 文档、实现和契约测试统一。

### 出场条件

- 相同 native ID 的多个 Provider 不串卡、不串 action、不串 why；
- 过期 revision、错误 Provider、错误 frame 和重复 action 全部拒绝；
- 无 timeout 的网络请求清零；
- 未上报用量不显示为 0；
- 多 Provider fixture 和真实隔离中台测试通过。

## AO-1：最小 Plan IR 与兼容编译器

### 目标

让当前单规则 AI 编排进入新的计划生命周期，但不破坏旧流。

### 内容

- Plan/Revision/Policy/Evaluation/Artifact 最小 schema；
- 旧 ChainDoc → 单节点 Plan；
- Plan Store 和 manifest；
- 基础 schema/graph/policy 校验；
- autoloop 单规则 compiler；
- revision、hash、file stamp、rollback manifest；
- candidate/review/approved/deployed 状态；
- 计划历史从摘要扩展到可定位 revision。

### 出场条件

- 旧的自然语言单规则路径仍能完成保存和试跑；
- 计划不经过人工 review 不能部署；
- 目标文件变化时不会覆盖；
- 部署后能够读回并匹配编译 hash；
- 失败写入不影响上一有效版本。

## AO-2：任务优先 Plan Studio

### 目标

从“填一条规则”升级为“描述目标并审阅计划”。

### 内容

- 目标输入和澄清；
- 计划图和节点树；
- 节点 inspector；
- 策略/权限/预算预览；
- 计划 diff；
- 路由模拟；
- dry-run；
- 诊断和降级；
- JSON 逃生口；
- 草稿保存和恢复；
- 计划审阅进入统一决策队列。

### 出场条件

- 新用户不打开文档也能从目标进入候选计划；
- 计划审阅可以明确回答“会做什么、不会做什么、如何验证”；
- 任何不支持节点均显示且不能静默丢失；
- 窄屏、浅色、深色和收起态满足设计系统和性能门禁。

## AO-3：运行 Trace、Evidence 和恢复

### 目标

把“计划已部署”连接到“真实执行”和“结果证据”。

### 内容

- Plan → Run → Node → Attempt → Evidence → Evaluation 关联；
- provider event ingress/journal；
- 运行图真实状态；
- waiting/blocked/unknown/gap；
- 节点级 retry；
- 支持时 checkpoint resume；
- 外部动作读回和幂等；
- 失败节点重跑；
- 运行只读回放；
- 验收和最终签收。

### 出场条件

- 重启、断线、回执丢失样例中不存在重复外部写入；
- 历史回放产生 0 次模型调用和 0 次命令执行；
- 缺报告、旧版本报告、Provider gap 均显示未验证而不是通过；
- 用户可以从 trace 追到证据和决策。

## AO-4：反馈、评测和异构运行时

### 目标

形成可回归的质量飞轮，证明平台不依赖单一 autoloop。

### 内容

- 固定计划/提示词/工具回归集；
- Feedback Proposal；
- health/ROI 重新定义；
- plan/revision/evaluation 对照；
- MCP/飞书只读计划与 trace；
- LangGraph 最小 interrupt/checkpoint adapter；
- Agent Runtime Catalog；
- Provider SDK v2；
- Domain Pack v2。

### 出场条件

- 计划或模型升级可做前后对照；
- 反馈不会自动修改生产规则；
- 第二异构运行时至少完成一条真实“等待—回答—恢复—验收”闭环；
- 不支持的能力仍诚实显示。

## AO-5：生态与高级协作

### 目标

在核心可信后开放领域包、Agent 和 Provider 扩展。

### 内容

- Provider/Agent/Domain Pack manifest；
- 签名和权限预览；
- 多 Agent specialist/handoff；
- 外部 telemetry 可选导出；
- 移动审批；
- 计划模板市场不作为默认内置服务，先支持本地导入导出和契约测试。

### 出场条件

- 扩展安装不产生任意代码执行；
- 多 Agent 同题对照不降低交付率；
- 外部 telemetry 关闭后本机核心能力不受影响；
- 生态版本升级有差异、回滚和兼容诊断。

---

# 15. 依赖关系

```text
AO-0 Provider 正确性 / 安全闸 / timeout
  ↓
AO-1 Plan IR / Revision / 兼容 Compiler
  ↓
AO-2 Context / Planner / Plan Studio / Review
  ↓
AO-3 Event / Trace / Evidence / Recovery
  ↓
AO-4 Evaluation / Feedback / 异构 Runtime
  ↓
AO-5 Provider SDK / Domain Pack / 多 Agent / 生态
```

不可打乱的关键依赖：

- 没有 Provider namespace，不能做可信多运行时；
- 没有 Plan revision，不能做可靠审批和回滚；
- 没有统一 trace ID，不能做证据和恢复；
- 没有 evaluator，不能做自动优化；
- 没有 capability contract，不能做编译降级；
- 没有 action ticket，不能安全开放远控重试；
- 没有上下文 provenance，不能扩大 Agent 规划范围。

---

# 16. Testing Decisions

## 16.1 总体测试原则

1. 测试外部行为和安全边界，不绑定不必要的内部实现细节；
2. 纯逻辑优先在最高可测试 seam 验证；
3. 主进程文件遵守 raw-node 直跑约束，依赖通过注入替代顶层 Electron import；
4. 网络测试使用 fake provider 和隔离中台，不依赖用户真实配置；
5. 演示 provider、no-op 和真实 Provider 必须分别断言；
6. 任何“成功”断言都必须包含成功语义的来源和证据；
7. 断线、乱序、重复回执、过期 revision 和缺失字段是一级测试场景；
8. 审计脚本自身必须避免假阴性，产品修复前先隔离复现测量问题；
9. 视觉测试不能用截图替代功能测试，性能测试不能用静态动画替代真实状态变化；
10. 失败、未知、跳过、不支持不能被测试 helper 统一成 false/0。

## 16.2 纯逻辑测试

必须覆盖：

- Plan schema 版本和未知字段；
- 图可达性、环、join、loop 上限；
- predicate 安全解析；
- 策略继承和权限收紧；
- capability 诊断；
- Plan → autoloop compiler；
- unsupported/degraded 诊断；
- deterministic hash；
- diff 分类；
- ContextManifest 预算、脱敏和 provenance；
- Evaluation 汇合；
- unknown 传播；
- action ticket 幂等；
- recovery decision；
- feedback patch 生成；
- Plan lifecycle 状态机。

## 16.3 Provider 契约测试

每个 Provider fixture 必须验证：

- manifest 与 capability；
- Provider namespace；
- native ID 冲突隔离；
- snapshot 与 event envelope；
- cursor、gap、stale；
- SSE/轮询切换；
- action route；
- timeout 和取消；
- missing usage；
- history/why/decision 路由；
- 不支持动作的诚实错误。

## 16.4 安全测试

必须覆盖：

- renderer 伪造计划 revision；
- 错误窗口/frame 调用变更 IPC；
- 过期 action ticket；
- 重放同一 action；
- 自由文本注入命令、路径、网络域名和权限；
- 恶意 Provider 字段；
- 领域包危险内容；
- 计划上下文 secret scan；
- CLI path shell 元字符；
- `@prompt` 展开后校验；
- 越过 allowed root 的路径；
- 外部通道重复回答；
- demo/no-op 被误判为真实结果。

## 16.5 运行时集成测试

### Fake Provider

测试多 Provider、乱序、断线、gap、重复事件和外部 action，无需真实服务。

### 隔离 Autoloop

在临时目录启动最小中台，验证：

- 真实 `/v1/state` 归一化；
- SSE 追赶和断线；
- answer/resolve/run/stop/pause/resume；
- 规则部署和回滚；
- 计划版本与运行关联；
- 缺报告、旧报告、外部回执丢失；
- 真实试跑资源消耗告知。

### 异构 Runtime

首个 LangGraph 或其它 Runtime adapter 只测试最小闭环：

```text
创建等待项 → 岛发现 → 用户回答 → 原线程恢复 → 产出 → 独立验收
```

不支持的其它能力必须验证为明确 disabled/unsupported，而不是通过 mock 假装支持。

## 16.6 UI 与审计测试

必须覆盖：

- 新建计划；
- 从模板创建；
- 从历史继续；
- 澄清跳过；
- 计划图编辑；
- 节点详情；
- diff 和风险审阅；
- 路由模拟；
- dry-run；
- 部署确认；
- 失败后诊断；
- 重新规划；
- 运行 trace；
- 证据和最终签收；
- feedback proposal；
- 统一决策队列排序；
- 窄屏和两主题；
- 收起态动画停止；
- 外部输入纯文本渲染；
- 无 `confirm/alert/prompt` 依赖。

## 16.7 性能测试

门禁指标：

- 收起状态没有持续无限动画；
- 计划和 trace 大列表分页/虚拟化；
- SSE 高频事实不造成全 App 每事实重渲染；
- 250ms 推送合并保留；
- 计划 Studio 打开、切图和展开节点无明显卡顿；
- history/trace 回放不启动模型或命令；
- 记录主进程 CPU、GPU 进程 CPU 和 WDDM engine 忙时，明确量纲；
- 目标阈值由现有 `bench:ui` 基线和隔离实例测量确定，不用旧报告混淆量纲。

## 16.8 固定评测集

建立脱敏、可重复的计划样例：

1. 夜间回归守夜；
2. Web/TS 交付链；
3. MBD 长任务陪伴；
4. Polarion 需求雷达；
5. 每日简报；
6. 缺报告；
7. 旧报告；
8. 工具未授权；
9. Provider 断线；
10. 外部写入回执丢失；
11. 计划权限扩大；
12. 多 Agent 冲突。

每个样例包含：

- 输入目标；
- 允许上下文；
- 预期图属性；
- 不得出现的权限；
- 预期 evaluator 状态；
- 可接受的计划变体；
- 成本和人工介入记录。

---

# 17. 验收指标与质量门

## 17.1 P0 可信边界门

- 跨 Provider 误路由：0；
- 过期 revision 放行：0；
- 重复外部写入：0；
- secret 进入 planner context：0；
- 不支持能力静默丢失：0；
- 缺失成本被显示为 0：0；
- 关键 unknown 被显示为 passed：0；
- 网络请求无超时：0。

## 17.2 P1 计划闭环门

- 目标到候选计划成功率 ≥ 90%（固定评测集）；
- 计划 schema/图/策略静态校验通过率 100%；
- 计划部署后 target hash 读回一致率 100%；
- 目标文件并发修改不被覆盖；
- 用户能在 30 分钟内完成首个真实只读计划；
- 10 位目标用户至少 7 位能够独立验收首个真实结果；
- 所有降级项在审阅前可见。

## 17.3 P2 恢复和飞轮门

- 重启/断线/双通道回答/回执丢失演练中的重复外写：0；
- 历史回放触发模型或命令：0；
- 同类任务人工监督分钟下降 ≥ 30%；
- 7 天重开率不升；
- 评估结果和证据关联完整率 100%；
- 反馈 Proposal 误修改生产规则：0。

## 17.4 P3 多运行时门

至少 30 组同题对照：

- 单 Agent 与负责人+专家的合格交付率不下降；
- 人工时间再下降 ≥ 20%；
- 每个有效结果成本不超过预设预算；
- 多 Agent 冲突均有明确责任和证据；
- 第二异构运行时完成最小等待—恢复—验收闭环。

## 17.5 护栏指标

持续观测：

- 关键异常漏报；
- 误绿率；
- 越权率；
- 重复副作用；
- 7 日重开率；
- unknown 占比；
- 用量上报覆盖率；
- 人工审批分钟；
- 通知噪音；
- 收起态 CPU/GPU；
- 计划生成失败率；
- 规划平均耗时；
- 计划回滚率。

---

# 18. 首个端到端示范链路：夜间回归守夜

## 18.1 用户目标

> 每晚检查指定提交的两份回归报告；只有发现同一提交的新失败时才提醒我；不要自动修改代码；我确认后再决定交付诊断还是授权修复。

## 18.2 目标计划图

```text
定时触发
   ↓
读取报告 A ─────────┐
                    ├─ 校验提交号、时间窗和报告完整性
读取报告 B ─────────┘
   ↓
按提交号汇合
   ├─ 缺报告/版本不一致 → unknown + 请求用户决定
   ├─ 无新增失败       → 记录结果 + 可选晨报
   └─ 有新增失败       → 生成诊断摘要 + 请求用户决定
                                  ├─ 只交付诊断
                                  └─ 新建“修复”计划并重新审阅权限
```

## 18.3 必须证明的能力

- 并行和汇合；
- 产物版本校验；
- unknown 不误绿；
- 通知和决策分离；
- 只读诊断与写入修复分离；
- 新计划 revision；
- 外部写入幂等；
- 独立验收；
- 断线恢复；
- 最终签收。

## 18.4 不允许的捷径

- 只收到一份报告却显示全绿；
- 用昨天报告替代今天报告；
- Agent 说“没有问题”就跳过验证；
- 用户回答“继续”就视为授权修改代码；
- 通过后直接自动扩大目录或网络权限；
- 断线后无读回地重复创建事项；
- 用动画节点亮起替代真实运行事实。

---

# 19. 竞品机制与借鉴边界

本 spec 只借鉴公开项目的可靠机制，不复制其部署形态：

| 项目 | 借鉴 | 不照搬 |
|---|---|---|
| agent-autoloop | state/SSE/ask/why/replay | 不把 SSE 当 checkpoint |
| LangGraph | StateGraph/interrupt/checkpoint | 不在 Electron 内重做执行内核 |
| Argo Workflows | DAG/并行/汇合/fail-fast | 不引入 Kubernetes |
| OpenHands | action/observation/rejection | 风险评分不等于授权 |
| Magentic | planner/executor/ledger/replan limit | 不允许无限自纠 |
| Temporal | Query/Signal/Update、幂等消息 | 不引入 Server/Worker 体系 |
| Rivet | 远程观察和只读回放 | 回放不重新执行 |
| OpenTelemetry | trace/span/event/link | 遥测不代替验收 |
| promptfoo | 固定样例和断言回归 | 模型自评分不代替确定性检查 |
| MCP | tool schema/discovery/call | 发现不等于授权 |
| OpenAI Agents SDK | specialist-as-tool/handoff 责任语义 | Agent 数量不等于质量 |

---

# 20. Out of Scope

以下内容明确不进入本版本和终态默认范围：

1. 云端托管的全局编排服务；
2. 团队多租户、组织权限、计费平台；
3. 自动安装未知第三方可执行插件；
4. 任意 shell/JavaScript/HTTP 节点的无限自由执行；
5. 无边界 swarm、多 Agent 群聊和多数投票验收；
6. 让岛替代 MATLAB Super Agents、Polarion MCP 或其它领域系统的内部编排；
7. 把远程 Provider 的岛侧验证/冻结/预算提示伪装成上游强制能力；
8. 移动端完整计划编辑器；移动端只做受控审阅和决策；
9. 自动修改 Agent 的 MCP 配置、系统 PATH、服务和凭据；
10. 把所有原始 prompt、命令和工具输出上传到外部观测服务；
11. 以复杂动画展示虚假的运行进展；
12. 为了“平台化”而提前支持未验证的多机、多 hub 和跨组织协作。

---

# 21. 开放问题与默认决策

| 问题 | 默认决策 | 何时重新评估 |
|---|---|---|
| Plan 是否取代 rules.json | 是，Plan 为真相源，rules.json 为编译产物 | AO-1 兼容编译器完成后 |
| 是否引入新的通用调度器 | 否 | 现有执行器无法满足真实案例且有量化证据时 |
| 是否默认多 Agent | 否，单 Agent 优先 | AO-4 对照达到质量门后 |
| 是否默认自动重规划 | 否，有限次数且需要策略/人工闸 | 运行 trace 和 evaluator 完整后 |
| 是否保存完整原始 Prompt | 默认不保存，保存摘要和引用 | 用户显式收藏并通过隐私提示时 |
| 是否接入外部 telemetry | 可选、关闭时本机能力不受影响 | 团队诊断需求出现时 |
| 是否支持移动端编辑 | 否，只支持审阅和决策 | 桌面端计划闭环稳定后 |
| 是否做模板市场 | 否，先做本地领域包导入导出 | 领域包契约和签名稳定后 |
| 是否允许任意自定义 evaluator | 首版只允许声明式/受控引用 | 沙箱执行扩展完成后 |
| 是否以健康分自动升级信任 | 默认不允许；必须有执行器强制原语 | Provider capability 和审计充分后 |
| 是否把 `unknown` 作为失败 | 不直接等价失败，但阻止自动通过和自动放权 | 具体领域 evaluator 定义后细化 |
| 是否支持多 hub | 架构预留，产品 UI 不做 | 个人单机闭环成熟且有真实需求后 |

---

# 22. Definition of Done

一批功能只有同时满足以下条件，才可标记为完成：

1. 设计系统和本 spec 的状态、错误、权限、未知语义已实现；
2. 计划 schema、revision、target、hash 和 evidence 可追溯；
3. 真实执行器和 demo/no-op 行为边界清晰；
4. 失败、断线、重复回执、过期批准、并发写入已有测试；
5. 关键副作用有 action ticket 或明确禁止自动重试；
6. 计划部署后有读回验证和回滚点；
7. 评估结果不依赖模型自评；
8. 新增 UI 通过两主题、窄屏、对比度和收起态性能审计；
9. raw-node 相关模块可按项目约定离线测试；
10. `typecheck`、`build`、相关离线测试、相关审计和隔离 E2E 通过；
11. 文档、截图、CHANGELOG 和 README 的范围描述与事实一致；
12. 用户能看到“做了什么、没做什么、为什么、证据在哪里”；
13. 任何未实现能力都显示为 disabled/unsupported/degraded，而不是隐藏；
14. 不进行 git commit、tag、push、发布或真实安装，除非用户另行明确指示。

---

# 23. Further Notes

## 23.1 与现有循环总 spec 的关系

现有循环总 spec 已经定义了：

- 单机为核；
- 个人优先和领域包；
- 统一「需要你」队列；
- 岛侧验证门、冻结、预算、信任和事实黑匣子；
- agent-autoloop、MATLAB Super Agents、Codex Cloud 等接入边界；
- 不做 Agent 编排内核、云服务、swarm 和 A2A。

本 spec 不推翻这些决策，而是回答：

> 在已有循环控制面之上，如何把 AI 编排从“单规则候选生成”提升为“版本化计划、可恢复运行和证据验收平台”。

## 23.2 第一性原理检查清单

每增加一个功能，必须回答：

1. 它服务的是目标、计划、执行、证据还是反馈？
2. 它是否引入了新的副作用？
3. 谁拥有该副作用的执行权？
4. 失败后能否知道动作是否发生？
5. 它需要什么证据才能显示成功？
6. 执行器不支持时如何诚实降级？
7. 它是否增加了用户必须理解的复杂度？
8. 能否通过现有 seam 测试，而不是再造不可测的巨型流程？
9. 是否会让收起态更耗资源？
10. 是否只是为了让演示看起来更“智能”，而没有增加可验收结果？

## 23.3 最重要的产品判断

AI 编排的竞争力不在于：

- 节点数量更多；
- Agent 数量更多；
- Prompt 更长；
- 图更复杂；
- 动画更炫；
- 模型自评更高。

竞争力在于：

```text
用户敢不敢把任务交出去
系统能不能说清楚发生了什么
失败时能不能安全恢复
结果能不能被独立证明
经验能不能在用户控制下沉淀
```

## 23.4 参考资料

- [循环分区最终版 Spec](./loop-flywheel-v1.md)
- [Agent Feed 规范](../agent-feed-spec.md)
- [LangGraph Graph API](https://docs.langchain.com/oss/python/langgraph/graph-api)
- [LangGraph Interrupts](https://docs.langchain.com/oss/python/langgraph/interrupts)
- [Argo DAG](https://argo-workflows.readthedocs.io/en/latest/walk-through/dag/)
- [Microsoft Agent Framework / Magentic](https://learn.microsoft.com/en-us/agent-framework/workflows/orchestrations/magentic)
- [OpenTelemetry Traces](https://opentelemetry.io/docs/concepts/signals/traces/)
- [MCP Tools Specification](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2025-11-25/server/tools.mdx)
- [OpenAI Agents SDK Multi-agent](https://openai.github.io/openai-agents-python/multi_agent/)
- [agent-autoloop](https://github.com/KKKKhazix/agent-autoloop)
- [OpenHands](https://github.com/All-Hands-AI/OpenHands)
- [Rivet](https://github.com/Ironclad/rivet)
- [Temporal](https://github.com/temporalio/temporal)
- [promptfoo](https://promptfoo.dev/docs/configuration/test-cases/)

---

## 变更记录

| 日期 | 版本 | 变更 |
|---|---|---|
| 2026-12-01 | v1.0-draft | 基于循环板块现状、第一性原理和开源项目对标，建立 AI 编排控制平面专项规格；明确 Plan IR、Provider SDK、编译器、运行 trace、证据评估、恢复、反馈和生态路线。 |
