# 循环平台全域升级 Spec：个人 Agent 劳动力的控制平面（v2.0）

> **状态：规划终稿，可进入实现拆分**
> **日期：2026-12-01**
> **适用范围：Agentic-Island「循环」分区全域升级**
> **前置规格：** [循环分区最终版 Spec](./loop-flywheel-v1.md)
> **专项子规格：** [AI 编排平台 Spec](./ai-orchestration-platform-v1.md)
> **本文定位：** 本文是下一阶段“整个循环板块”的统一产品与架构规格。AI 编排只是其中一个核心能力域，不是全部范围。本文覆盖运行监控、Provider、事件与规则、AI 编排、决策队列、策略护栏、验证验收、长任务陪伴、历史黑匣子、记忆健康、远程协作、领域包、设计性能和扩展生态。

---

## 0. 执行摘要

### 0.1 一句话定义

> 把分散在本机 Agent、后台循环、确定性工具链、远程协作通道和个人工作习惯中的工作，统一为**可观察、可配置、可审阅、可放权、可验证、可恢复、可沉淀**的个人 Agent 劳动力系统。

### 0.2 北极星

> **让一个人放心地指挥一支 7×24 的 Agent 劳动力：所有工作可见，每次放权有据，每个产出可证，每个失败可恢复，每条经验在用户控制下沉淀。**

衡量北极星的业务指标是：

> 每位已接入用户每周获得的、**独立验证且最终采纳的唯一委托结果数**。

一次委托经历多个 Agent、重试和重规划仍只计一次；零产出用户也计入分母。

### 0.3 产品定位

循环分区不是：

- 单纯的后台 Agent 监控面板；
- 只展示 Token 和状态的菜单栏工具；
- 把规则字段换成节点图的工作流编辑器；
- 另一个 Agent 执行内核；
- 只会生成 JSON 的聊天窗口。

循环分区是：

> **本地优先、执行器无关、证据驱动的个人 Agent 劳动力控制平面。**

它把四类能力放到同一条闭环：

```text
观察真实世界
    ↓
理解用户目标
    ↓
配置事件与任务
    ↓
生成 / 审阅计划
    ↓
授权与护栏
    ↓
调度到真实执行器
    ↓
陪伴运行与处理阻塞
    ↓
独立验证结果
    ↓
记忆、健康与反馈
    ↓
下一次更少打扰、更高可信
```

### 0.4 全域能力地图

| 能力域 | 解决的问题 | 目标能力 |
|---|---|---|
| 运行观测 | 现在发生了什么 | 多 Provider 状态、事件、运行、健康、连接质量 |
| 事件与规则 | 什么事情会启动什么工作 | 任意事件源、规则路由、并行、汇合、重试、回发 |
| AI 编排 | 目标如何变成可执行链路 | Plan IR、Agent 规划、图、策略、编译、仿真 |
| 决策队列 | 什么时候必须由人决定 | 统一需要你、计划审阅、权限批准、最终签收 |
| 策略与护栏 | Agent 能做什么、不能做什么 | 信任、审批、冻结、预算、速率、并发、幂等 |
| 验证与证据 | 凭什么说做对了 | 独立验证、Git 双锚点、产物、需求、回读、签收 |
| 长任务陪伴 | 长时间工作是否仍然可理解 | 心跳、产物、预计耗时、阻塞、恢复、晨报 |
| 黑匣子与历史 | 过去发生了什么 | why、事实、trace、回放、跨重启查询 |
| 记忆与健康 | 系统如何越用越好 | 裁决记忆、健康分、ROI、反馈 Proposal、回归集 |
| 远程协作 | 离开桌面如何拍板 | 飞书、MCP、CLI 的统一决策和幂等 |
| 领域包与生态 | 真实环境不可穷举 | MBD/Web/TS/Polarion/自定义包和 Provider SDK |
| 体验与性能 | 常驻应用是否值得使用 | 低打扰、分层信息、两主题、窄屏、低资源 |

### 0.5 已有基础与真实边界

截至 2026-12-01，当前仓库已经具备可用的循环控制面基础：

- `SuperProvider` 抽象、本机和额外 Provider 装配；
- agent-autoloop HTTP/SSE/轮询、状态归一化、规则动作、history/why；
- SuperPipeline 七阶段管道、规则拓扑、问题横幅和统一“需要你”队列；
- 规则 Studio、领域包、事件发射、预设、夜间静默、长任务陪伴；
- 岛侧验证门、冻结、预算、信任、健康、事实黑匣子、裁决日志和记忆；
- 本地 Claude/Codex Agent 规划、澄清、修订、诊断、试跑和会话历史；
- MCP 拍板服务、外部通道裁决入账和 Provider schema 预留。

这些能力已经构成“监控、拍板、规则治理和验证控制面”，但不能误称为完整通用执行中台。以下边界必须写进产品和文档：

1. **第二 Provider 的生产正确性尚未完全闭环。** 归一化、why、复盘、深链、用量、事实和本机装饰仍存在 provider 命名空间隔离缺口；尤其不能让远程实例的对象伪装为 `autoloop`。
2. **信任 L2/L3 当前主要是岛侧记录和提示。** 上游没有对应的分级执行原语时，岛不能声称已经强制实现 bounded/auto。
3. **AI 编排当前主要是单规则候选生成。** 本地 Agent 规划链、人工审阅和真实试跑已存在，但还不是多阶段 Plan/Run/Evidence 平台。
4. **真实 AI 生产闭环依赖本机 CLI、真实中台和 worker。** 离线测试和标准审计主要使用 fake/demo；真实端到端探针依赖本机环境，不是稳定 CI 门禁。
5. **Demo Provider 的动作是 no-op。** demo 结果必须明确标识为演示，不访问本机仓库，也不能成为生产能力证据。
6. **健康模型已有 asks/retries 字段，但真实事件聚合仍需补齐。** 健康分不能直接作为自动放权依据。
7. **事实和 history 目前存在内存环形/短历史边界。** 不能宣称跨重启完整审计，需通过本 spec 的持久化历史和 trace 逐步补齐。

---

# 1. Problem Statement

## 1.1 用户的真实工作环境

用户已经拥有一组强大的执行能力：

- Claude Code、Codex、ZCode、DeepSeek Harness 等本地 Agent；
- agent-autoloop 等后台循环运行时；
- MATLAB/Simulink、CANoe、Git、CI、测试脚本等确定性工具链；
- Polarion、飞书、Webhook、CLI、Codex Cloud 等外部系统；
- 本地终端、代码仓库、需求、报告、待办和日程。

但这些能力彼此分散。每个工具都能“做一点”，没有一个桌面层能持续回答：

- 当前有哪些任务正在运行？
- 哪些任务需要用户做决定？
- 哪些结果有证据，哪些只是 Agent 的陈述？
- 哪些操作会改代码、发消息、回写需求或消耗预算？
- 多个 Agent 是否正在同时改同一仓库？
- 断线和重启后，哪些动作已经发生？
- 用户上周拒绝的方案，为什么这周又被提出？

## 1.2 当前循环板块的根本问题

当前循环板块已经解决了“看见并拍板”的第一阶段，但下一阶段不能只继续增加卡片、状态胶囊和规则字段。主要瓶颈有六个：

### A. 观测层没有完全成为可信事实层

- Provider 私有 ID、seq 和状态没有完全命名空间化；
- SSE/轮询事实、快照和历史的完整性语义不统一；
- 多 Provider 的 spend、health、why、work 和验证装饰可能串实例；
- 在线内存事实不能替代长期可查询的运行历史。

### B. 规则层能表达链路，但不能表达完整计划

- 现有规则可以表示触发、Agent、回发、并行和组串行；
- 但无法可靠表达条件分支、子流程、人工 Gate、评估节点、类型化产物、责任交接和恢复策略；
- 静态规则拓扑不能冒充真实执行轨迹。

### C. AI 编排仍偏向“生成一条规则”

- 本地 Agent 已经参与规划，这是正确的基座；
- 但计划、策略、编译产物、运行、证据和反馈没有统一生命周期；
- 当前试跑更接近“能否启动一轮”，还不是可恢复的多阶段运行平台。

### D. 岛侧治理能力与执行器能力没有完全分层

- 信任、冻结、预算、验证和陪伴由岛侧装饰主流程；
- 远程 Provider 与本机 Provider 能力边界不够由 capability 驱动；
- 用户容易误解岛侧提示就是上游强制权限。

### E. 结果闭环缺少统一验收语义

- Agent 的最终回答、Provider 已接受、命令退出码、产物读回和用户签收需要分开；
- `unknown`、缺报告、旧报告、数据 gap 不能自动变成绿色；
- health 的 accepted 不应把用户回答 ask 等同于最终采纳。

### F. 个人飞轮尚未真正闭合

- 裁决、验证、重试、回滚、重开和用户改写还没有统一形成可审查反馈；
- 记忆不能成为隐式提权或跨项目污染通道；
- 计划和模型升级缺少固定评测集。

## 1.3 失败代价

如果继续在边界未收敛前堆叠功能，会出现：

- 远程动作打到本机；
- 旧批准放行新计划；
- 回执丢失后重复创建外部事项；
- 两份报告只收到一份却显示全绿；
- Agent 自己说完成就被算作验收；
- 前台会话和后台循环同时写同一仓库，Git 证据失真；
- demo/no-op 被误当生产能力；
- 复杂计划被静默编译成简单规则；
- 健康分和 ROI 因缺失数据虚高；
- 常驻 UI 因持续重绘影响用户主要工作。

---

# 2. 第一性原理与战略决策

## 2.1 八条不可违背的原则

### P-01：确定性系统负责事实，Agent 负责解释，人负责高风险门禁

测试退出码、Git、文件、报告版本、需求状态和外部读回是事实来源。Agent 可以做分析和修复建议，但不能自评为裁判。

### P-02：控制平面不替代执行平面

循环板块负责目标、计划、路由、策略、审批、证据和反馈；执行器负责 worker、队列、会话、工具和实际动作。岛不在本地重做第二套调度器。

### P-03：计划是上层真相，规则是编译产物

用户目标和 Plan IR 不能被限制在某个执行器的字段里。`rules.json`、事件片段和验证配置都属于编译后的 target artifact。

### P-04：任何自动化都必须可解释、可停止、可验收

自动化不是“少一个按钮”，而是有明确的权限、上限、停止方式、证据和责任归属。

### P-05：未知必须诚实保留

数据缺失、Provider gap、产物缺失、回执未知、工具未授权、验证未执行都保持 `unknown` 或 `not-supported`，阻止自动通过和自动放权。

### P-06：过去的同意不是本次同意

批准绑定计划 revision、目标、范围、动作和有效期。记忆和历史只提供上下文，不升级权限。

### P-07：默认单 Agent、单写者、有限重规划

协作只有在能证明交付质量和人工时间改善时才扩大。一个工件默认只有一个写入者，重规划必须有上限。

### P-08：体验收益不能以桌面性能为代价

循环板块必须常驻但低打扰。动画、事实推送、图、trace 和历史都不能导致透明置顶窗口持续重绘或主工作卡顿。

## 2.2 四项产品战略

| 决策 | 结论 | 影响 |
|---|---|---|
| 监督范围 | 单机为核，外部系统和 Codex Cloud 作为受控 elsewhere/provider | 不做云端多租户控制台 |
| 产品形态 | 个人优先 + 领域包 + 可接入 Provider | 不把用户领域写死在代码中 |
| 价值排序 | 可信事实 → 决策 → 验证 → 反馈 → 生态 | 不先做 Agent 数量和复杂画布 |
| 信息架构 | Agents 与循环双工作面，统一「需要你」队列 | 全岛只有一个决策入口 |

## 2.3 产品竞争位置

不与 n8n、Temporal、CrewAI 竞争“节点数量”和“通用调度规模”，而占据：

> **Windows 本地 Agent 生态中的计划审阅、权限治理、运行陪伴和结果验收层。**

差异化来自：

- 本地 Agent 真实检查环境；
- 前台会话与后台循环统一；
- 桌面和移动通道统一拍板；
- 岛侧验证门和 Git 证据；
- Provider 无关的控制面；
- 个人记忆和领域包；
- 低打扰、常驻、可回放。

---

# 3. Goals and Non-goals

## 3.1 Goals

| 编号 | 目标 | 可观察结果 |
|---|---|---|
| G-01 | 全部工作可见 | 用户能看到前台 Agent、后台循环、工具和阻塞 |
| G-02 | 任务优先配置 | 用户先说目标，再决定是否进入规则/图细节 |
| G-03 | 多运行时接入 | Provider 按能力契约接入，ID、动作、事实不串线 |
| G-04 | AI 编排升级 | 自然语言形成版本化 Plan，并可编译到真实执行器 |
| G-05 | 决策统一 | 危险审批、计划审阅、ask 和签收进入一个队列 |
| G-06 | 放权可治理 | 信任、冻结、预算、速率、并发、幂等边界可见可审计 |
| G-07 | 长任务可陪伴 | 30 分钟级任务仍能显示状态、产物、预计时间和阻塞原因 |
| G-08 | 结果可证明 | 每个结论有 evaluator、evidence 或诚实的 unknown |
| G-09 | 失败可恢复 | 断线、回执丢失、重启和失败不会静默重复副作用 |
| G-10 | 经验可沉淀 | 决策、验证、重开和改写产生可审查反馈建议 |
| G-11 | 领域可扩展 | MBD、Web/TS、Polarion、日常管理和用户自定义包复用机制 |
| G-12 | 常驻低资源 | 收起态暂停动画，实时数据不会拖慢用户主要工作 |

## 3.2 Non-goals

以下内容不进入本版本或终态默认范围：

1. 在岛内重做 autoloop、Temporal、Kubernetes 等执行内核；
2. 云端托管、团队多租户、组织权限和计费平台；
3. 无限 swarm、Agent 群聊、无限自我修复或多数投票验收；
4. 自动代改 Agent MCP 配置、系统服务、PATH 和凭据；
5. MATLAB Super Agents 桌面化；
6. 自动安装未知第三方可执行插件；
7. 把 Provider 自报能力当作执行器强制能力；
8. 把岛侧 L2/L3 标签伪装为上游权限控制；
9. 移动端完整计划编辑器，移动端首期只做审阅和决策；
10. 以动画、模型自评或退出码单独证明业务结果正确；
11. 以健康分自动升级高风险信任等级；
12. 为了平台化提前建设多 hub、多机协作和跨组织 A2A。

---

# 4. 用户、角色与用户故事

## 4.1 用户角色

| 角色 | 典型目标 | 主要风险 |
|---|---|---|
| 个人工程师 | 把重复研发任务交给本地 Agent | 代码和凭据边界 |
| MBD/整车研发人员 | 夜间回归、覆盖率、CANoe/HIL | 许可证、产物版本、证据污染 |
| Web/TS 开发者 | issue→实现→测试→交付 | 并发改仓库、误发布 |
| 探索型用户 | 试验新工具和工作流 | 成本和结论误判 |
| 日常管理用户 | 简报、待办、日程和消息分诊 | 噪音和隐私 |
| 计划审阅者 | 在执行前理解风险 | 过期批准和 scope 扩大 |
| 领域包作者 | 分享模板、验证器和发射器 | 任意代码和提权 |
| Provider/Agent 适配器作者 | 把运行时接入循环 | 契约漂移和 ID 冲突 |
| 远程审批者 | 离开桌面处理决策 | 身份、通道和回执 |

## 4.2 用户故事

### 目标、理解与配置

1. 作为工程师，我想用一句话描述一个持续任务，以便不用先学习规则字段。
2. 作为 MBD 工程师，我想描述“每晚检查指定提交的两份回归报告”，以便计划自动包含时间、提交号和报告完整性约束。
3. 作为用户，我想只回答会改变计划、安全或验收的问题，以便不被无意义表单阻塞。
4. 作为用户，我想知道每个澄清问题会影响哪个节点或策略，以便做出有根据的选择。
5. 作为用户，我想从模板、既有规则、未路由事件和历史计划开始，以便快速复用。
6. 作为用户，我想在不理解底层实体时完成第一条链路，以便任务优先而不是配置优先。
7. 作为高级用户，我想使用完整字段和原始 JSON，以便不被向导限制。
8. 作为用户，我想导出、导入、克隆和回滚自己的计划，以便形成个人工作资产。
9. 作为用户，我想看到计划使用了哪些上下文，以便敏感资料不会被无意发送。
10. 作为用户，我想在环境无法确认时看到未知，而不是得到臆测答案。

### 运行观测与状态

11. 作为用户，我想一屏看到前台 Agent、后台循环、工具连接和待决事项，以便知道工作是否正常。
12. 作为用户，我想按 Provider 查看状态和连接质量，以便远程实例不会伪装成本机。
13. 作为用户，我想看到数据更新时间、stale 和 gap，以便知道当前状态是否完整。
14. 作为用户，我想按计划、规则、运行和节点过滤近况，以便快速定位问题。
15. 作为用户，我想看到 why 因果链，以便知道任务为什么被触发或阻塞。
16. 作为用户，我想在运行页面看到排队、领取、执行、等待、验证和结束的真实阶段。
17. 作为用户，我想查看历史而不重新执行任何 Agent 或命令。
18. 作为用户，我想在重启后恢复关键计划和决策，不依赖内存环形缓冲。
19. 作为用户，我想明确区分 demo/no-op 和真实运行。
20. 作为用户，我想看到用量缺失而不是一个虚假的 0。

### 事件、规则和路由

21. 作为用户，我想让任意 HTTP、Webhook、CLI、cron、文件产物、Git 或外部系统成为事件源。
22. 作为用户，我想查看原始事件、来源、签名状态和到达时间。
23. 作为用户，我想配置事件到规则/计划的路由和优先级。
24. 作为用户，我想发现重复触发、冲突路由、断链和孤儿规则。
25. 作为用户，我想配置并行、组串行、最大并发、重试和回发。
26. 作为用户，我想让规则暂停、恢复、立即运行和补跑都有明确影响范围。
27. 作为用户，我想预演一个事件，而不启动真实 Agent。
28. 作为用户，我想看到事件暂停期间会丢失、保留还是可补跑。
29. 作为用户，我想让来源密钥、owner 密钥和 Webhook 验签语义分开。
30. 作为用户，我想查看规则文件变更、备份和恢复历史。

### AI 编排

31. 作为用户，我想让本地 Agent 检查真实工作区和工具状态后生成计划。
32. 作为用户，我想看到目标被拆解成阶段、节点、产物、依赖和验收。
33. 作为用户，我想配置分支、并行、汇合、子流程、循环上限和人工 Gate。
34. 作为用户，我想看到 Agent、Tool、Provider、cwd、权限、预算和外发范围。
35. 作为用户，我想做路由模拟、dry-run 和单节点试跑。
36. 作为用户，我想让 AI 只提出 Plan/Proposal，不能绕过人工审阅直接部署。
37. 作为用户，我想看到计划与上一 revision 的结构化 diff。
38. 作为用户，我想在计划不能被目标执行器支持时看到降级诊断。
39. 作为用户，我想让失败后只重规划有限次数，并看到变更原因。
40. 作为用户，我想用同一入口描述“诊断”和“修复”，但两者使用不同权限。
41. 作为用户，我想继续优化上一次计划，而不是重新输入所有上下文。
42. 作为用户，我想知道 AI 编排真实 E2E 是否经过真实 Provider，而不是 demo。

### 决策、权限和护栏

43. 作为用户，我想让危险审批、计划审阅、ask、补充信息和最终签收进入统一“需要你”。
44. 作为用户，我想看到决策类型，而不是所有卡片都写“批准”。
45. 作为用户，我想让审批绑定 plan revision、目标、动作、范围和有效期。
46. 作为用户，我想看到 Agent access、仓库范围、网络范围和工具范围。
47. 作为用户，我想设置 daily/weekly token、cost、wall time、通知和并发上限。
48. 作为用户，我想冻结单条规则、计划或 Provider，并能看到冻结清单。
49. 作为用户，我想知道 L2/L3 是真正执行层能力还是岛侧提示。
50. 作为用户，我想在重试风暴、hops、预算或验证失败时快速停止。
51. 作为用户，我想让子节点不能通过嵌套扩大父节点权限。
52. 作为用户，我想看到外部写入前后的目标状态和幂等 ticket。

### 长任务和体验

53. 作为用户，我想为 30 分钟级仿真设置预计耗时和产物文件，以便等待不再像卡死。
54. 作为用户，我想看到最近一次产物更新时间、进度解释和下一次心跳。
55. 作为用户，我想让夜间 ask 进入队列但不响铃，早晨看到摘要。
56. 作为用户，我想让 notice 合并而不污染决策计数。
57. 作为用户，我想在前台会话与后台循环同仓库工作时看到冲突提示。
58. 作为用户，我想知道验证窗口是否被前台会话污染。
59. 作为用户，我想让收起态停止动画和高成本模糊。
60. 作为用户，我想在窄屏、浅色主题和深色主题下都能完成关键审阅。
61. 作为用户，我想让卡片正文按纯文本显示，外链必须显式点击。
62. 作为用户，我想在失败时看到可行动的下一步，而不是一条泛化错误。

### 验证、记忆和持续改进

63. 作为用户，我想用命令、Git、产物、需求 ID、schema 和外部读回共同验收。
64. 作为用户，我想看到 pass、fail、unknown、skip 和 not-supported 的区别。
65. 作为用户，我想看到 Agent 结论和独立验证并列。
66. 作为用户，我想最终签收结果，而不是让回答 ask 被算成采纳。
67. 作为用户，我想查看裁决、验证、重试、回滚和重开的历史。
68. 作为用户，我想让记忆带来源、适用项目、版本和失效条件。
69. 作为用户，我想撤回一条错误记忆，不影响历史事实。
70. 作为用户，我想看到规则健康、人工监督分钟、重试率、验证率和成本。
71. 作为用户，我想让反馈生成建议而不是自动改生产规则。
72. 作为用户，我想逐条应用、忽略、过期或撤销反馈建议。
73. 作为用户，我想用固定样例比较模型、Prompt、工具和计划编译器的升级效果。
74. 作为用户，我想在第二个运行时接入后复用同一计划、策略和验收语义。
75. 作为 Provider 作者，我想通过契约测试验证 namespace、cursor、action 和 capability。
76. 作为领域包作者，我想声明模板、验证器和 emitter，而不是写入岛核心代码。

---

# 5. 目标架构

## 5.1 四平面模型

循环平台由四个逻辑平面组成：

```text
┌────────────────────── 交互平面 ──────────────────────┐
│ 总览 · 需要你 · 计划 Studio · 运行 Trace · 验收 · 复盘 │
└─────────────────────────┬──────────────────────────┘
                          │ 窄 IPC / 只读投影
┌────────────────────── 控制平面 ──────────────────────┐
│ Intent · Plan · Policy · Review · Compile · Deploy    │
│ Decision · Trust · Freeze · Budget · Feedback         │
└─────────────────────────┬──────────────────────────┘
                          │ Provider SDK / Event Envelope
┌────────────────────── 执行平面 ──────────────────────┐
│ agent-autoloop · Claude/Codex · MATLAB · CI · MCP     │
│ Polarion · Feishu · elsewhere · 异构 Runtime          │
└─────────────────────────┬──────────────────────────┘
                          │ facts / artifacts / readback
┌────────────────────── 证据平面 ──────────────────────┐
│ Event Journal · Trace · Git · Evaluator · Acceptance  │
└──────────────────────────────────────────────────────┘
```

### 平面职责

- **交互平面**：展示、编辑、审阅、决策；不直接相信 renderer 输入；
- **控制平面**：构建可信上下文、验证计划、编译、提交、治理、关联；
- **执行平面**：执行真正的 Agent、工具、规则、队列和外部动作；
- **证据平面**：保存事实、回执、产物引用、验证和签收，支持回放。

## 5.2 主进程模块边界

建议新增或拆分：

```text
src/main/super/
  provider-sdk.ts
  provider-namespace.ts
  event-journal.ts
  runtime-policy.ts
  runtime-decorator.ts
  health-runtime.ts
  notification-runtime.ts
  orchestration/
    plan-store.ts
    context-builder.ts
    planner-job.ts
    schema-validator.ts
    diagnostics.ts
    compiler.ts
    deployment.ts
    trace-index.ts
    evaluator.ts
    recovery.ts
    feedback.ts
```

共享协议：

```text
src/shared/super-orchestration.ts
src/shared/super-provider-plan.ts
src/shared/protocol.ts（兼容追加，不破坏旧类型）
```

渲染层：

```text
src/renderer/src/logic/plan-graph.ts
src/renderer/src/logic/plan-review.ts
src/renderer/src/logic/plan-simulation.ts
src/renderer/src/logic/decision-queue.ts（扩展既有队列）
src/renderer/src/components/SuperPlanStudio.tsx
src/renderer/src/components/SuperPlanReview.tsx
src/renderer/src/components/SuperTracePanel.tsx
src/renderer/src/components/SuperEvaluationPanel.tsx
```

### 分层原则

1. renderer 只能编辑草稿、请求只读投影和发起明确的决策；
2. main 负责可信上下文、schema、策略、文件 stamp、部署、Provider 动作和持久化；
3. provider adapter 负责协议、命名空间、cursor、能力和事实入口；
4. evaluator 不由执行 Agent 自己实现；
5. demo/no-op 永远通过 capability 显式声明，不靠 UI 猜测；
6. 新主进程模块遵循 raw-node 测试约束，Electron 和重依赖通过注入。

## 5.3 数据流

```text
事件 / 定时 / 用户目标 / 外部输入
              ↓
      Ingress + Normalizer
              ↓
       Snapshot / Fact / Journal
              ↓
      Route / Rule / Plan Match
              ↓
      Context Builder + Planner
              ↓
  Plan Validator + Policy + Capability
              ↓
         Review / Decision Queue
              ↓
      Compiler + CAS Deployment
              ↓
          Provider Runtime
              ↓
 Run Trace + Artifact + Readback + Evaluation
              ↓
   Acceptance + Decision Log + Feedback Proposal
```

同一事件可以派生多个读模型，但所有读模型必须能追溯到：

```text
providerId + providerEventId + cursor + observedAt
```

## 5.4 控制平面不承诺的能力

如果 Provider 不支持下列能力，岛只能观察和提示：

- 真正暂停执行；
- 取消已运行的进程；
- 节点级 checkpoint；
- 外部写入幂等；
- budget hard enforcement；
- trust level enforcement；
- 独立 verification；
- 结果 readback。

UI 必须用“岛侧记录”“执行器不支持”“需人工核验”等文案，不能使用“已阻止”“已恢复”“已自动保证”等强承诺。

---

# 6. 全域功能规格

以下功能需求使用 `LOOP-*` 编号，AI 编排专项的详细字段和生命周期见 `ai-orchestration-platform-v1.md`。

## 6.1 运行观测与状态读模型

### LOOP-OBS-001 Provider 隔离

- 所有卡片、轮次、规则、历史、计时器、work、why、fact、深链和复盘对象携带 `providerId`；
- 原生 ID 只能在 Provider 命名空间内使用；
- 相同 native ID 在不同 Provider 下不得冲突；
- Provider 装饰数据按 `(providerId, rule)` 查询，不能按规则名全局套用；
- 本机 verify/trust/freeze/health/watch 不能自动装饰远程 Provider。

### LOOP-OBS-002 快照和事实

- snapshot 是当前读模型；
- fact 是变化事实，不等于完整状态；
- facts 进入统一 journal 后才派生动画、通知和健康；
- 多 Provider seq 独立排序；
- UI fact key 使用 `providerId + providerEventId/cursor`；
- 事实缺口、过期和数据不完整必须可见。

### LOOP-OBS-003 连接健康

每个 Provider 显示：

```text
configured
connected
live
stale
gap
degraded
lastSuccess
lastError
dataAt
```

连接异常不可导致 UI 假装空闲；必须区分“没有工作”和“无法观察”。

### LOOP-OBS-004 用量口径

- spend 可以按 Provider 分栏或明确定义合计；
- `missing` 不得显示为 0；
- token、cost、wall time、人工时间分别统计；
- 岛侧估算必须标记为 estimate；
- 预算熔断只使用有可靠口径的数据。

### LOOP-OBS-005 事实回放

- 事实和运行 trace 支持按时间、Provider、计划、规则、运行过滤；
- 回放为只读；
- 回放不得触发模型、命令、事件发射或外部动作；
- gap 位置显示断档；
- 回放可跳转到决策、证据、验证和产物引用。

## 6.2 事件、来源和规则系统

### LOOP-EVT-001 任意来源

支持声明式接入：

- cron/定时；
- HTTP/Webhook；
- CLI emit；
- Git/CI；
- 文件/产物轮询；
- 飞书等消息通道；
- MATLAB/Python/PowerShell/curl 发射片段；
- elsewhere 任务回执。

来源清单必须显示：配置、连通、签名、最后事件、失败、密钥状态和权限。

### LOOP-EVT-002 输入不可信

事件 payload、卡片正文、自由回答和外部 history 默认是纯文本/结构化数据，不能直接成为：

- shell 命令；
- cwd；
- 文件路径；
- Agent 权限；
- 网络域名；
- 收件人；
- 审批结果。

### LOOP-EVT-003 路由诊断

系统识别并解释：

- 无路由事件；
- 多规则冲突；
- 来源和规则不匹配；
- 规则断链；
- 递归/循环超过 hops 上限；
- pause 期间跳过和可补跑事件；
- 事件签名失败；
- 来源 Provider 不可用。

### LOOP-EVT-004 规则生命周期

规则支持：

```text
created → validated → deployed → active
                           ↓
                     paused / degraded
                           ↓
                  resumed / rolled-back / archived
```

所有保存使用：

- 重新读取最新文件；
- schema 和官方 check；
- backup；
- 临时文件 + 原子替换；
- file stamp/CAS；
- 成功后读回核对。

### LOOP-EVT-005 规则动作

pause/resume/run/replay/stop 必须显示：

- Provider；
- 规则或运行目标；
- 影响范围；
- 是否真实执行；
- 是否需要二次确认；
- 预计副作用；
- action ticket；
- 结果是 sent、accepted、completed 还是 unknown。

## 6.3 AI 编排控制平面

AI 编排是本 spec 的一个核心域，完整 schema 见专项子规格。全域要求如下：

### LOOP-ORC-001 目标优先

入口支持：

- 自然语言新建；
- 从模板新建；
- 从既有规则转换；
- 从未路由事件新建；
- 从失败运行生成诊断；
- 从反馈 Proposal 生成修订；
- 从历史会话继续。

### LOOP-ORC-002 Plan IR

Plan IR 至少支持：

```text
trigger
context
agent
tool
branch
parallel
join
loop
subflow
approval
evaluator
handoff
emit
output
```

每个节点声明输入、输出、executor、policy、evidence 和副作用类型。

### LOOP-ORC-003 本地 Agent 基座

- Claude/Codex 本地 Agent 为第一规划入口；
- Planner 只产出 Plan/Proposal；
- 主进程做 schema、scope、path、command、capability 和 secret 复核；
- renderer 不能直接把 JSON 写进生产 rules；
- 修复轮和重规划有上限；
- Agent 无法验证的事实显示 unknown。

### LOOP-ORC-004 模拟和编译

支持：

- 路由模拟；
- policy/capability simulation；
- dry-run；
- 单节点试跑；
- 真实试跑；
- 多规则编译；
- 目标不支持时的 degraded diagnostics；
- Plan → target artifact → readback。

### LOOP-ORC-005 计划审阅

审阅按风险分组：

- 目标和成功标准；
- 新增/删除节点；
- Agent/Tool/Provider；
- cwd、仓库和文件范围；
- 网络和外部写入；
- 预算、并发、重试和重规划；
- 验收器；
- 降级；
- 回滚；
- 上下文来源和敏感性。

### LOOP-ORC-006 计划生命周期

```text
draft → planning → candidate → validated → review
      → approved → compiled → deployed → active
      → paused / degraded / failed / rolled-back / archived
```

approval 绑定 `planId + revision + target + scopes + expiresAt`。

## 6.4 统一决策队列

### LOOP-DEC-001 唯一入口

全岛只有一个“需要你”入口，来源可以是：

- 前台 Agent 危险审批；
- 循环 ask；
- 计划审阅；
- 外部写入授权；
- 验证异常决策；
- 最终签收；
- 需要补充的信息。

### LOOP-DEC-002 排序宪法

```text
危险审批
  > 计划审阅
  > 循环 ask（老龄优先）
  > 外部写入授权
  > 等待回复
  > 最终签收
  > notice
```

notice 不进入可决策计数，不抢占危险事项。

### LOOP-DEC-003 决策类型

至少区分：

```text
clarify
review
authorize
accept
resolve
answer
stop
```

按钮、文案、审计和通道都必须使用准确语义。

### LOOP-DEC-004 决策安全

- 决策绑定对象、版本、动作、范围和期限；
- 用户可以查看证据和风险再决定；
- 远程通道决策记录 `by/channel`；
- 多通道同一决策幂等；
- 旧决策不能用于新 revision；
- 决策日志不默认进入导出 bundle。

### LOOP-DEC-005 注意力预算

- 夜间静默只延迟通知，不改变执行事实和决策队列；
- 同类 notice 使用时间窗合并；
- 危险审批不被普通 notice 淹没；
- 队列积压超过阈值显示批量处理/冻结建议；
- 统一队列的数量只统计真正需要人决定的事项。

## 6.5 信任、冻结、预算与运行策略

### LOOP-POL-001 信任阶梯

保留现有 L0-L3 概念，但产品文案明确：

```text
L0 shadow      真实读取/分析，岛侧零打扰观察
L1 suggest     建议动作，等待人工
L2 bounded     有边界自动化；仅执行器真支持时才具备强制语义
L3 auto        自动执行；必须有执行器强制原语和可回退机制
```

没有 enforcement primitive 时，L2/L3 只能显示为岛侧策略标签。

### LOOP-POL-002 冻结

冻结支持：

- 单规则；
- 单计划；
- Provider；
- 全局循环。

冻结必须保留由谁、何时、原因、被暂停对象和恢复条件。恢复只能恢复本次由该冻结动作暂停的对象，不能覆盖用户后来手动暂停的对象。

### LOOP-POL-003 预算

预算维度：

- token；
- cost；
- wall time；
- 并发；
- 通知；
- 重规划次数；
- 外部写入次数。

缺失用量必须显示 unknown/missing。预算达到阈值时：

```text
warning → queue → freeze/propose-stop → manual-resume
```

### LOOP-POL-004 重试风暴和 hops

- 同一规则短窗重试超过阈值时告警；
- 上游固定的 hops 超限事实可触发熔断；
- 不对任意远程文本做宽泛“超过 N 层”解析；
- 熔断后恢复需要人工或明确策略；
- 重试不能绕过预算、审批和验证。

### LOOP-POL-005 前后台占用

当同一 cwd 存在前台 Agent 会话和后台运行时：

- UI 显示同仓并行；
- 验证证据标注可能污染；
- hooks/审批策略显示是否可能双等待；
- 不自动假设其中一个可以安全覆盖另一个；
- 用户可选择暂停、继续只读或改用隔离工作区。

## 6.6 验证、证据与最终验收

### LOOP-EVAL-001 验证门

岛侧验证门至少支持：

- 命令退出码；
- Git HEAD_A/HEAD_B；
- worktree/commit diff；
- 文件和产物；
- JSON/schema；
- 报告版本和提交号；
- 需求 ID；
- 外部系统读回；
- 人工签收。

### LOOP-EVAL-002 结果状态

统一使用：

```text
passed
failed
unknown
skipped
not-supported
```

- `passed` 必须有对应证据；
- `failed` 必须展示失败原因；
- `unknown` 阻止自动通过；
- `skipped` 说明为什么跳过；
- `not-supported` 不能冒充 skipped 或 passed。

### LOOP-EVAL-003 双锚点

对于可能修改仓库的运行：

1. run 进入 claimed 时抓 HEAD_A 和工作区基线；
2. 运行结束抓 HEAD_B 和工作区状态；
3. 验证命令只来自用户配置、已审阅计划或受信领域包；
4. 前台并行会话污染证据时明确标注；
5. 非 Git cwd 显示 skip，而不是伪造 Git 证据。

### LOOP-EVAL-004 Agent 结论与独立验收

UI 并列展示：

```text
Agent 解释 / 建议
确定性 evaluator 结果
用户最终签收
```

三者不可互相替代。

### LOOP-EVAL-005 证据包

证据包包含：

- planId/revision/runId/nodeId；
- 触发事实和 Provider cursor；
- Agent/Tool 回执引用；
- 产物路径和 hash；
- Git 双锚点和 diff；
- evaluator 输入、输出摘要、耗时、退出码；
- decisionId/channel/by；
- 完整性状态和 gap；
- 用户签收。

默认保存引用和摘要，不把密钥和完整敏感输出放进导出。

## 6.7 长任务陪伴

### LOOP-WATCH-001 任务声明

长任务可声明：

- expectedMinutes；
- watchFiles；
- heartbeatSeconds；
- expectedArtifacts；
- stuckAfterMinutes；
- completionSignal。

### LOOP-WATCH-002 心跳

优先轮询 `stat` 和 Provider 状态，不依赖不可靠的 UNC fs.watch。心跳状态：

```text
working
progressing
stale
blocked
completed
unknown
```

### LOOP-WATCH-003 陪伴 UI

显示：

- 预计总时长和已耗时；
- 最近产物更新时间；
- 最近心跳；
- 当前阶段；
- 预计下一事件；
- 是否等待人；
- 是否有前台占用；
- 停止或冻结入口。

### LOOP-WATCH-004 夜间和晨报

- 夜间静默只改变提醒方式；
- ask 保留在决策队列；
- 早晨生成失败、阻塞、完成、缺证据摘要；
- 晨报中明确区分“完成”“验证通过”“等待签收”和“未知”。

## 6.8 黑匣子、历史和 Trace

### LOOP-HIST-001 统一时间线

统一关联：

```text
intent → plan revision → trigger → route
→ run → node attempt → provider event
→ artifact → evaluation → decision → acceptance
```

### LOOP-HIST-002 持久化

- 事实 journal 可选本地 append + rotation；
- trace 按计划和运行分片；
- history 支持 cursor 分页；
- decisions JSONL 需要轮转/索引，不能无限全量读取；
- 关键 metadata 跨重启可恢复；
- 原始大输出采用短期 TTL 和引用。

### LOOP-HIST-003 回放

- 回放不重新请求模型；
- 回放不重跑命令；
- 回放不触发通知和发射；
- gap 和缺失完整性可见；
- 用户可以从任意事实跳到计划、证据和决策。

## 6.9 记忆、健康和反馈

### LOOP-LEARN-001 裁决记忆

记忆记录：

- 来源决策；
- 适用项目/Provider/规则；
- 提炼时间；
- 版本；
- 失效条件；
- 是否用户确认；
- 原始事实引用。

记忆只作为上下文建议，不作为权限或事实替代。

### LOOP-LEARN-002 健康分

健康维度：

```text
success / nothing / cancelled
ask rate
retry rate
verify pass rate
unknown rate
cost per accepted result
human supervision minutes
reopen rate
notification noise
```

健康按 `providerId + rule/plan` 分桶，时间口径明确。缺数据显示缺失，不补零。

### LOOP-LEARN-003 Feedback Proposal

反馈来源：

- 用户修改计划；
- 用户拒绝/批准；
- 验证失败；
- 重试和重规划；
- 回滚；
- 七日重开；
- 人工监督时间；
- 成本和通知噪音。

反馈只生成：

```text
Proposal → 审阅 → 应用 / 拒绝 / 忽略 / 过期
```

禁止自动写生产规则、技能指令、MCP 配置或权限。

### LOOP-LEARN-004 固定评测集

至少维护：

- 夜间回归守夜；
- Web/TS 交付链；
- MBD 长任务；
- Polarion 需求雷达；
- 日报/待办分诊；
- 缺报告；
- 旧报告；
- Provider 断线；
- 工具未授权；
- 回执丢失；
- 权限扩大；
- 多 Agent 冲突。

计划模板、Agent、Prompt、编译器和 Provider 变更都可以在固定集上回归。

## 6.10 远程协作与外部通道

### LOOP-REMOTE-001 统一决策记录

桌面、飞书、CLI、MCP 使用同一 `DecisionRecord`：

```text
decisionId
planId/revision/runId/nodeId
channel
by
createdAt/expiresAt
choice
scope
expectedState
actionTicket
result
```

### LOOP-REMOTE-002 MCP

首期开放只读：

- list decisions；
- get plan/revision；
- simulate plan；
- get trace；
- get evaluation；
- get provider capability；
- get health summary。

写操作先生成 proposal/decision request；执行需要 confirm、revision、expectedState 和 actionTicket。

### LOOP-REMOTE-003 飞书

飞书承担：

- 决策通知；
- 受控选项/文本回答；
- 审批回执；
- 事件源。

飞书不是完整计划编辑器。敏感上下文只展示摘要和跳转指引；桌面仍是第一审阅面。

### LOOP-REMOTE-004 幂等

同一 decision/action 从多个通道到达时：

- 先到者入账；
- 后到者显示已处理；
- 不重复触发外部动作；
- channel/by 保留；
- 无法确认动作结果时保持 unknown。

## 6.11 领域包与生态

### LOOP-ECO-001 领域包

领域包可以声明：

- 计划模板；
- 规则模板；
- 触发器和事件发射片段；
- Agent/Tool capability；
- context resolver；
- evaluator；
- 长任务陪伴预设；
- 结果和晨报格式。

内置优先支持：

- common；
- mbd；
- web-ts；
- Polarion 需求；
- 日常管理。

### LOOP-ECO-002 安装安全

领域包安装/导入前展示：

- 来源和版本；
- schema；
- 资源；
- 文件和网络范围；
- 可执行内容；
- evaluator/emit 权限；
- 升级差异；
- 回滚方式。

首版优先声明式 JSON 和受控引用，不允许任意代码安装。

### LOOP-ECO-003 Provider SDK

Provider SDK v2 需要支持：

- manifest；
- capability；
- namespaced ID；
- event envelope；
- cursor/gap/stale；
- action ticket；
- timeout/cancel；
- contract test；
- 旧接口 adapter。

## 6.12 设计、交互与性能

### LOOP-UX-001 两个工作面

循环分区内部保留：

**运行面**：概览、当前运行、需要你、近况、历史、证据、问题。
**编排面**：计划、Studio、模板/领域包、能力矩阵、评估套件、版本回滚、记忆反馈。

### LOOP-UX-002 计划 Studio

推荐三栏：

```text
计划/节点树  │  阶段图或运行图  │  节点详情/策略/证据/diff
```

不是无限画布优先，而是审阅优先。用户始终拥有：

1. 任务入口：说目标；
2. 结构入口：图和节点；
3. 逃生入口：原始 JSON。

### LOOP-UX-003 状态视觉

显示状态必须区分：

```text
未部署 / 已部署 / 触发 / 排队 / 执行 / 等待人
验证中 / 通过 / 失败 / 未知 / 跳过 / 不支持 / 降级 / 回滚
```

颜色不能替代文字、证据和来源。

### LOOP-UX-004 常驻性能

继承 AGENTS.md 和现有循环 spec：

- 动画只使用 transform/opacity；
- 收起态停止无限动画并关闭非必要 backdrop-filter；
- 禁止 background-position、box-shadow、filter、left 连续动画；
- 列表每页 8 条 + 展开；
- 实时事实动画保留小环形窗口；
- 推送合并节流 250ms；
- 图、trace、history 分页或虚拟化；
- 收起态指针事件短路；
- 主题和窄屏进入对比度/审计清单。

### LOOP-UX-005 文案诚实

必须直接写出：

- “这是演示数据，不访问本机仓库”；
- “岛侧记录，不改变上游执行权限”；
- “执行状态未知，正在等待读回”；
- “自动试跑会真实消耗资源”；
- “该 Provider 只支持监控和拍板”；
- “历史回放不会重新执行”。

---

# 7. 统一领域模型

## 7.1 核心实体

```text
Provider
  ├─ ProviderManifest
  ├─ ProviderCapability
  └─ ProviderEventEnvelope

Intent
  └─ Plan
       ├─ Revision
       │    ├─ Policy
       │    ├─ Graph / Node / Edge
       │    ├─ CompiledArtifact
       │    └─ Diagnostics
       └─ Run
            ├─ Attempt
            ├─ Trace
            ├─ Artifact
            ├─ Evaluation
            ├─ Decision
            └─ FeedbackProposal
```

## 7.2 标识规则

```text
planId
revision
runId
nodeId
attemptId
providerId
providerEventId
cursor
actionTicket
evidenceId
evaluationId
decisionId
```

禁止以单独的 `cardId`、`runId`、`ruleName` 或 `seq` 作为跨 Provider/计划的全局 key。

## 7.3 计划最小形状

```ts
interface OrchestrationPlan {
  schemaVersion: 1
  id: string
  revision: number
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

interface PlanGraph {
  nodes: PlanNode[]
  edges: PlanEdge[]
  entry: string[]
  exit: string[]
}
```

完整字段、节点类型、上下文、Trace 和 Evaluation 形状以 `ai-orchestration-platform-v1.md` 为子规格；本总 spec 只约束跨域语义。

## 7.4 Provider Event Envelope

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

## 7.5 Evaluation Bundle

```ts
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

---

# 8. 统一生命周期

## 8.1 Provider 生命周期

```text
disabled
  → configured
  → connecting
  → connected
  → live
  ├→ stale
  ├→ gap
  ├→ degraded
  └→ disconnected
```

## 8.2 事件生命周期

```text
received → authenticated → normalized → routed
        → queued / skipped / rejected / unrouted
```

## 8.3 计划生命周期

```text
draft → planning → candidate → validated → review
      → approved → compiled → deployed → active
      → paused / degraded / failed / rolled-back / archived
```

## 8.4 运行生命周期

```text
received → queued → claimed → running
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

## 8.5 外部动作生命周期

```text
prepared → awaiting-approval → sent → accepted-by-provider
        → executing → completed / rejected / unknown
```

未知状态的恢复顺序：

1. 读回目标状态；
2. 已完成则补回执；
3. 未完成且有幂等能力才重试；
4. 无幂等能力要求人工决定；
5. 无法读回保持 unknown。

## 8.6 决策生命周期

```text
created → presented → deferred
       → answered / resolved / rejected / expired
       → applied / failed / unknown
```

Clarify、Review、Authorize、Accept 必须使用不同决策类型。

---

# 9. 持久化和数据生命周期

## 9.1 逻辑目录

```text
userData/super/
  plans/<planId>/
    manifest.json
    revisions/<revision>/
      intent.json
      graph.json
      policy.json
      diagnostics.json
      compiled/
    runs/<runId>/
      trace.jsonl
      evaluations.json
      feedback.json
  providers/<providerId>/
    cursor.json
    journal/
  history/
    index.json
  decisions.jsonl
  health/
  memory/
  drafts.json
```

## 9.2 写入要求

- 原子写；
- schema version；
- file stamp/CAS；
- 失败不破坏最后有效版本；
- secret scan；
- 单文件和总目录配额；
- rotation/GC；
- active、未验收、回滚目标不可静默删除；
- 导出白名单；
- 决策原文不进入默认导出。

## 9.3 默认保留

| 数据 | 默认保留 | 备注 |
|---|---:|---|
| 草稿 | 30 天 | 有未保存修改时延长 |
| Plan manifest | 长期 | 体积小，可用户删除 |
| Revision/编译产物 | 最近 20 个 | active/回滚目标保护 |
| Run trace | 30 天 | 用户收藏可延长 |
| 证据摘要 | 90 天 | 大输出只保存引用 |
| Provider journal | 30 天 | 有 gap 标记 |
| Feedback Proposal | 180 天 | 可归档 |
| 原始大输出 | 7 天 | 默认不进入导出 |

---

# 10. 安全、隐私与治理

## 10.1 五层安全边界

```text
Runtime capability
  + Plan policy
  + Provider enforcement
  + Human decision
  + Independent evaluation
```

缺少某一层时，自动化承诺必须相应降低。

## 10.2 IPC

所有变更 IPC 统一检查：

- 主窗口和正确 frame；
- 参数 schema、长度和枚举；
- Provider/plan/run/node 存在；
- revision、expectedState 和 file stamp；
- action ticket 未消费；
- 当前通道和用户权限；
- Provider capability；
- 二次确认；
- 日志记录 channel/by。

## 10.3 命令与路径

- 验证命令只来自用户配置、已审阅计划或受信领域包；
- 远程文本不能形成命令；
- PowerShell 显式 UTF-8；
- CLI 绝对路径 allowlist + 参数数组；
- 不使用未经验证的 `cmd.exe /c` 拼接；
- 路径规范化并限制 allowed roots；
- 读取和写入范围分别展示和审计；
- 外部 URL 只允许显式 http/https 打开。

## 10.4 计划注入和上下文

- renderer 传入的 contextJson 一律按不可信输入重新处理；
- Provider 文本、Webhook、自由回答和领域包内容标记为 untrusted；
- owner/source key 不进 Planner、Trace、Decision export；
- 记忆不能升级权限；
- Planner 的工具、工作区和写入范围由主进程控制；
- “写入工作区受限”不能被描述为完整读取沙箱；
- 若 OS 层未隔离读取范围，UI 必须如实说明。

## 10.5 领域包和扩展

首版扩展以声明式 manifest 为主。未来如允许执行扩展，必须有：

- 签名；
- 权限清单；
- 沙箱；
- 网络和文件范围；
- 安装前预览；
- 版本升级差异；
- 卸载/回滚。

## 10.6 隐私

- 默认本地优先；
- 外部 telemetry 可选；
- 完整 Prompt、命令和工具输出不默认上传；
- 证据包默认保存引用和摘要；
- 计划、history、facts、memory 具有独立敏感级别；
- 删除和导出有明确范围预览；
- 密钥只显示存在和尾 4 位。

---

# 11. 用户体验规格

## 11.1 顶层信息架构

```text
Agents（前台会话）
循环（后台工作与编排）

全岛唯一：需要你 N
```

循环内部：

```text
运行面：概览 / 需要你 / 当前运行 / 近况 / 历史 / 证据 / 问题
编排面：计划 / Studio / 模板与领域包 / 能力 / 评估 / 回滚 / 记忆反馈
```

## 11.2 总览首屏

首屏只回答：

- 当前是否健康；
- 有多少真正需要人决定；
- 哪些运行卡住；
- 哪些 Provider 无法观察；
- 最近是否有验证失败或未知；
- 从哪里进入计划和证据。

禁止用 7 个漂亮数字制造“系统很忙”的错觉。计数必须有来源和时间口径。

## 11.3 计划 Studio

三栏结构：

```text
左：计划/版本/节点树
中：配置图或运行图
右：节点详情/策略/证据/diff/诊断
```

用户可以：

- 说目标；
- 查看 AI 计划；
- 编辑结构；
- 模拟；
- 审阅；
- 部署；
- 追踪；
- 验收；
- 生成 Proposal。

## 11.4 运行和证据面板

一项运行的首屏回答：

```text
现在在哪一步？
它在等什么？
已发生什么？
哪些产物已读回？
验证是否执行？
是否需要我授权？
失败后能否恢复？
```

## 11.5 统一决策卡

卡片结构：

```text
来源 / Provider / 决策类型
目标 / 计划 revision / 运行 / 节点
为什么现在需要你
会产生什么副作用
执行方 / access / cwd / 工具
已有证据和缺失证据
选项与推荐
有效期
确认 / 返回 / 查看详情
```

## 11.6 设计系统和可访问性

- 全部新 UI 使用 `ui/tokens.ts` 和 `ui/components.tsx`；
- 主题颜色消费 OKLCH 变量，不硬编码魔法值；
- 语义状态有文字和图标，不只依赖颜色；
- 浅色/深色两主题和窄屏进入 contrast audit；
- 不使用 renderer 的 `confirm/alert/prompt`；
- 输入、禁用、错误、未知和降级态都有清晰文案；
- 计划图节点可以通过键盘和列表访问，不强制依赖拖拽。

## 11.7 性能红线

继承 AGENTS.md：

- 动画只用 transform/opacity；
- 收起时停止全部无限动画；
- 禁止持续 background-position、box-shadow、filter、left 动画；
- 250ms 推送节流；
- 事实动画窗口小于等于 12；
- 列表每页 8 + 展开；
- trace/graph/history 分页或虚拟化；
- 收起态跳过 elementFromPoint 和非必要重绘；
- 真实性能用隔离实例按主进程 CPU、GPU 进程 CPU、WDDM engine 分量测量。

---

# 12. 关键端到端场景

## 12.1 夜间回归守夜（首个示范链路）

用户目标：

> 每晚检查指定提交的两份回归报告；只有同一提交出现新失败时提醒；不要自动改代码；我决定是交付诊断还是授权修复。

计划：

```text
定时触发
   ↓
读取报告 A ─────────┐
                    ├─ 校验提交号/时间窗/完整性
读取报告 B ─────────┘
   ↓
按提交号汇合
   ├─ 缺报告/版本不一致 → unknown + 请求决定
   ├─ 无新增失败       → 记录 + 可选晨报
   └─ 有新增失败       → 诊断摘要 + 请求决定
                                  ├─ 只交付诊断
                                  └─ 新建修复计划并重新审阅
```

验收重点：并行、汇合、版本、unknown、只读诊断与写入修复分离、断线恢复、外部写入幂等。

## 12.2 Vibe Coding 交付链

```text
issue/需求事件
   ↓
Plan：分析 → 实现 → typecheck → test → build
   ↓
独立验证和 Git diff
   ↓
人工签收
   ↓
交付/通知
```

不能把 Agent 的最终回答代替 `typecheck/test/build`。

## 12.3 MBD 长任务

```text
模型变更/定时
   ↓
R2023b 组串行回归
   ↓
产物心跳和许可证状态
   ↓
slcoverage/CANoe/退出码验证
   ↓
失败分析 / ask / 修复 proposal
```

MATLAB Super Agents 内部编排由其自身负责；岛负责触发、监督、验证、记忆和拍板。

## 12.4 Polarion 需求雷达

```text
定时/变更事件
   ↓
Agent 经 Polarion MCP 拉取需求
   ↓
影响分析和计划 proposal
   ↓
实现 / 验证
   ↓
回写由 Agent+MCP 执行
   ↓
岛读取回写结果并验收
```

岛不直接代改 Polarion MCP 配置，也不把回写动作伪装为岛自身完成。

## 12.5 外部回执丢失

```text
发送外部创建动作
   ↓
HTTP accepted，但无结果回执
   ↓
状态 unknown
   ↓
按 actionTicket 读回
   ├─ 已创建 → 补记录，不重复创建
   ├─ 未创建且支持幂等 → 同 ticket 重试
   └─ 无法确认 → 请求人工决定
```

## 12.6 前后台同仓库并行

- 前台 Claude/Codex 正在编辑；
- 后台循环准备运行 Agent；
- 岛显示同仓并行；
- 验证卡标记证据可能污染；
- 用户可以暂停后台、切换只读或隔离 workspace；
- 不自动假定最后写入者就是正确结果。

---

# 13. 分阶段路线图

> 本路线图是全域升级路线，AI 编排只是其中的 AO 工作流。每一阶段完成后应有整批门禁和用户验收，不进行隐式跨阶段堆叠。

## L0：事实与边界修复（P0）

### 目标

让现有循环控制面在多 Provider、权限、统计和连接异常下先正确。

### 工作项

1. 修复 normalize 的 provider namespace；
2. 修复 why、复盘、deep link、fact、spend、work、health 的 Provider 隔离；
3. 远程规则不能继承本机 verify/trust/freeze/watch；
4. 所有 mutating IPC 统一 guard；
5. state/stream/post/why timeout、AbortSignal、错误类型；
6. Provider cursor/gap/stale；
7. action ticket 和重试前 readback；
8. resolved prompt 后重新 check；
9. CLI path、参数、路径和读取边界；
10. health asks/retries 真实聚合；
11. 文档契约与实现命名统一；
12. demo/no-op 和真实 Provider 的能力边界统一标注。

### 质量门

- 跨 Provider 误路由为 0；
- 过期 action/revision 放行为 0；
- 重复外部写入为 0；
- 无 timeout 网络请求为 0；
- 缺失用量显示为 0 的情况为 0；
- demo 误称真实执行为 0。

## L1：可靠运行时与决策操作系统

### 目标

把当前状态、决策、冻结、预算、验证和通知抽成可测试的运行时治理层。

### 工作项

1. `SuperRuntimeDecorator`；
2. `SuperPolicyRuntime`；
3. `SuperNotificationRuntime`；
4. Provider-aware health；
5. 持久化 decision/health/history 索引和轮转；
6. 统一“收到/接受/执行/完成/验证/签收”状态；
7. 断线和 gap 读模型；
8. 长任务心跳和工作面冲突；
9. 统一决策队列扩展到计划和验收；
10. 运行只读回放。

### 质量门

- 状态来源可追溯；
- 决策队列不混入 notice；
- 回放 0 次模型/命令/外部动作；
- 重启后关键决策和 active plan 可恢复；
- 收起态性能不回退。

## L2：Plan IR 与 AI 编排闭环

### 目标

把“自然语言生成单条规则”升级为“版本化计划编译平台”。

### 工作项

1. Plan/Revision/Policy/Evaluation/Artifact schema；
2. 旧 ChainDoc 兼容编译器；
3. Plan Store；
4. Context Builder；
5. Agent Runtime Catalog；
6. planner job 和结构化阶段事件；
7. schema/graph/policy/capability validator；
8. Plan Studio；
9. diff、模拟、dry-run、单节点试跑；
10. compiler、CAS、部署和回滚；
11. plan/revision/run/evidence 关联。

### 质量门

- 旧单规则入口不回归；
- 计划不经审阅不能部署；
- target 文件并发修改不被覆盖；
- 不支持能力不能静默丢失；
- 目标计划能在 30 分钟内由新用户完成首条只读链路。

## L3：证据、恢复和验收平台

### 目标

让用户可以可靠地交付任务，而不只是启动任务。

### 工作项

1. Event Journal 和 Trace Index；
2. 节点级 attempt；
3. checkpoint/resume capability；
4. action idempotency；
5. 节点重跑和分支取消；
6. EvaluationPort；
7. Git/产物/需求/外部读回；
8. 验收卡和最终签收；
9. unknown/gap/stale 传播；
10. 运行回放和证据包。

### 质量门

- 重启/断线/回执丢失样例重复外写为 0；
- 缺报告和旧报告不会误绿；
- 每个通过结果有证据引用；
- 最终签收和 ask 回答分离；
- 运行可从 trace 追到计划和决策。

## L4：个人飞轮与评估学习

### 目标

让循环系统通过用户控制的反馈变得更好，而不是自行修改生产行为。

### 工作项

1. health 真实聚合和分层指标；
2. 裁决/验证/改写/重开反馈；
3. Feedback Proposal；
4. 记忆来源、TTL、适用范围和撤回；
5. 固定评测集；
6. Prompt/Agent/compiler/provider 版本回归；
7. 计划前后成本和人工时间对照；
8. 周回顾和优化建议。

### 质量门

- 反馈不会直接修改生产规则；
- 计划和模型升级可进行前后对照；
- asks/retries/unknown 不再长期虚为 0；
- 用户能逐条应用或拒绝建议；
- 同类任务人工监督时间下降至少 30% 的试点证据。

## L5：异构 Provider 与领域生态

### 目标

证明控制面不是 autoloop 专属，并让用户可以按领域扩展。

### 工作项

1. Provider SDK v2；
2. LangGraph 最小 interrupt/checkpoint adapter；
3. Agent Runtime SDK；
4. Domain Pack v2；
5. MBD/Web/TS/Polarion 包；
6. 飞书移动审批；
7. MCP 只读计划/trace/evaluation；
8. 包签名、权限和契约测试；
9. 外部 OpenTelemetry/Langfuse 可选导出。

### 质量门

- 第二异构运行时完成等待—回答—恢复—验收闭环；
- 远程能力不继承本机能力；
- 领域包安装不产生任意执行；
- 外部 telemetry 关闭不影响本机核心功能。

## L6：受证据约束的协作自动化

### 目标

在前述边界可靠后，谨慎开放多 Agent 和更高自动化。

### 工作项

1. specialist-as-tool；
2. handoff；
3. 单写者和产物契约；
4. 责任交接；
5. 有界自动重规划；
6. Provider 真正 enforcement primitive；
7. 信任阶梯真实执行器适配。

### 质量门

至少 30 组同题对照：

- 多 Agent 合格交付率不下降；
- 人工时间再下降至少 20%；
- 有效结果成本不超过预算；
- 冲突和责任可追溯；
- 没有显著收益时保持单 Agent 默认。

---

# 14. 依赖关系

```text
L0 Provider 正确性 / IPC / 网络边界
  ↓
L1 Runtime Policy / Decision / History
  ↓
L2 Plan IR / Context / Compiler / Studio
  ↓
L3 Trace / Evidence / Recovery / Evaluation
  ↓
L4 Health / Memory / Feedback / Eval Set
  ↓
L5 Provider SDK / Domain Pack / Remote
  ↓
L6 Multi-Agent / Trust Enforcement / Advanced Automation
```

不能跳过的依赖：

- 没有 Provider namespace，不能做多运行时；
- 没有 revision，不能做可信审批和回滚；
- 没有 event envelope，不能做完整 trace；
- 没有 evaluator，不能做自动优化；
- 没有 capability contract，不能做编译降级；
- 没有 action ticket，不能安全重试远程动作；
- 没有真实 enforcement，不能承诺 L2/L3 自动执行。

---

# 15. 测试和质量策略

## 15.1 总体原则

1. 测试外部行为、安全边界和用户可见语义，不锁死实现细节；
2. 纯逻辑优先使用 raw-node seam；
3. fake Provider 验证协议异常，隔离中台验证真实 HTTP/SSE，Electron audit 验证 UI 连接；
4. demo/no-op、fake、真实 Provider 必须分开断言；
5. 所有成功断言都必须包含来源和证据；
6. 乱序、重复、断线、gap、旧 revision、过期 ticket 和缺字段作为一级场景；
7. 审计脚本先证明测量有效，再归因产品；
8. unknown、missing、skip、unsupported 不能由 helper 统一转换成 0/false。

## 15.2 L0 Provider 契约测试

新增/扩展：

- Provider namespace；
- native ID 冲突；
- action route；
- why/history/deep link；
- spend 分栏/合计；
- facts provider-scoped key；
- remote decoration 隔离；
- cursor/gap/stale；
- timeout/cancel；
- action ticket；
- missing usage。

## 15.3 纯逻辑测试

覆盖：

- Plan schema/version/unknown key；
- 图可达性、环、join、loop；
- policy inheritance；
- capability diagnostics；
- deterministic compiler；
- diff 分类；
- ContextManifest 预算和脱敏；
- decision queue 宪法排序；
- trust/freeze/budget/retry storm；
- heartbeat/stale；
- health asks/retries；
- Evaluation unknown 传播；
- recovery/idempotency；
- feedback proposal；
- history/trace 分页和回放。

## 15.4 安全测试

覆盖：

- 伪造 renderer revision；
- 错误 frame 调用变更 IPC；
- 重放 action ticket；
- 过期批准；
- 自由文本注入命令/路径/域名；
- Provider 恶意字段；
- 领域包危险内容；
- secret 进入 planner context；
- CLI path shell 元字符；
- resolved prompt 校验；
- allowed root 越界；
- 外部通道重复回答；
- demo/no-op 误称真实；
- 前后台同仓库证据污染。

## 15.5 真实隔离 E2E

### 隔离 Autoloop

验证：

- state 归一化；
- SSE online/reconnect/gap；
- answer/resolve/run/stop/pause/resume/replay；
- 规则原子部署和回滚；
- Plan/Run/Evidence 关联；
- 真实试跑资源告知；
- 回执丢失和读回；
- 两 Provider 同 native ID。

### 异构 Runtime

首个异构闭环只验证：

```text
创建等待项 → 岛发现 → 用户回答 → 原线程恢复 → 产出 → 独立验收
```

其它不支持能力必须显示 disabled/unsupported。

## 15.6 UI、视觉和性能

覆盖：

- 运行总览；
- 统一决策队列；
- 计划创建、编辑、diff、审阅、部署；
- 路由模拟和 dry-run；
- 运行 Trace；
- 证据和验收；
- 失败/未知/降级；
- 历史回放；
- 反馈 Proposal；
- 多 Provider；
- 窄屏；
- aurora/control-center 两主题；
- 收起态动画暂停；
- 长列表分页；
- 外部文本纯文本；
- 无原生 confirm/alert/prompt。

性能门禁：

- 收起态无持续无限动画；
- 高频事实不导致每事实全 App 重渲染；
- 250ms push 合并保留；
- 图/trace 大数据不卡顿；
- 回放 0 次外部动作；
- CPU/GPU/WDDM 量纲分开报告。

## 15.7 固定评测集

每个样例包含：

- 目标；
- allowlisted context；
- 预期图属性；
- 禁止权限；
- 预期 evaluator；
- 可接受计划变体；
- 成本；
- 人工介入。

模型、Prompt、Provider、Compiler、Domain Pack 和策略升级都必须可以运行固定集回归。

---

# 16. 指标、质量门和 Definition of Done

## 16.1 北极星指标

每位已接入用户每周：

```text
独立验证 + 最终采纳 + 不重复计数的委托结果数
```

## 16.2 信任护栏

- 关键异常漏报；
- 误绿率；
- 越权率；
- 重复外部副作用；
- 过期批准放行；
- 7 日重开率；
- unknown 占比；
- 用量缺失覆盖率；
- 人工监督分钟；
- 通知噪音；
- Provider 观察断档；
- plan rollback 率。

## 16.3 产品指标

- 从目标到候选计划成功率；
- 首条只读链路完成时间；
- 计划审阅完成率；
- 真实结果验收率；
- 自动化结果采纳率；
- 失败后恢复成功率；
- 反馈 Proposal 应用率；
- 模板复用率；
- 领域包使用率；
- 多 Provider 使用率；
- 远程决策完成率。

## 16.4 Definition of Done

一批能力只有满足以下条件才算完成：

1. 用户可见状态、未知、失败和降级语义已实现；
2. Plan/Run/Evidence/Decision/Provider ID 可追溯；
3. 真实执行和 demo/no-op 边界清晰；
4. 过期批准、重复回执、断线和并发写入有测试；
5. 副作用有幂等票据或明确禁止自动重试；
6. 部署后有读回 hash 和回滚点；
7. 通过结果有独立证据；
8. 反馈不直接修改生产配置；
9. 新 UI 通过两主题、窄屏、对比度和收起态性能审计；
10. raw-node、typecheck、build、相关测试和隔离 E2E 通过；
11. 文档、README、CHANGELOG 和截图与真实能力一致；
12. 所有未实现能力显示 disabled/unsupported/degraded；
13. 不进行 git commit、tag、push、发布或真实安装，除非用户明确要求。

---

# 17. 竞品机制对标

本 spec 只迁移机制，不复制系统部署形态：

| 项目/机制 | 借鉴 | 不照搬 |
|---|---|---|
| agent-autoloop | state、SSE、ask、why、replay、任意 CLI 接入 | 不把 SSE 当 checkpoint，不把上游当岛侧治理 |
| LangGraph | 状态图、interrupt、checkpoint、条件边 | 不在 Electron 内重做执行内核 |
| Argo Workflows | DAG、并行、汇合、失败策略 | 不引入 Kubernetes |
| OpenHands | action/observation/rejection | 风险评分不等于授权 |
| Magentic | planner/executor、进展账本、有限重规划 | 不允许无限自纠 |
| Temporal | Query/Signal/Update、幂等副作用 | 不引入 Server/Worker |
| Rivet | 远程观察和只读回放 | 回放不重新运行 |
| OpenTelemetry | trace/span/event/link | 遥测不代替验收 |
| promptfoo | 固定样例和断言回归 | 模型自评不代替确定性检查 |
| MCP | 工具 schema、发现和调用 | 发现不等于授权 |
| OpenAI Agents SDK | specialist-as-tool/handoff 责任语义 | Agent 数量不等于质量 |
| CodexBar | 低打扰额度和状态展示 | 不默认读取浏览器 Cookie 或常驻高频轮询 |

---

# 18. 开放问题与默认决策

| 问题 | 默认决策 | 重新评估条件 |
|---|---|---|
| Plan 是否成为真相源 | 是，rules.json 是 target artifact | L2 兼容编译器完成后复核 |
| Provider 是否允许自报 capability | 允许声明，但 UI 标注“声明”并需验证 | 契约测试和执行回执成熟后 |
| L2/L3 是否自动执行 | 默认不承诺，先做岛侧策略标签 | Provider 有真实 enforcement primitive 后 |
| 是否默认多 Agent | 否，单 Agent 优先 | L6 同题对照达标后 |
| 是否自动重规划 | 有界、按策略，默认需审阅 | L3 trace/evaluation 完整后 |
| 是否保存完整 Prompt | 默认摘要+引用 | 用户显式收藏并过隐私提示 |
| 是否接外部 telemetry | 可选，默认关闭 | 团队诊断需求出现后 |
| 是否支持移动编辑 | 否，只做审阅和决策 | 桌面闭环稳定后 |
| 是否做模板市场 | 否，先本地领域包导入导出 | 包签名和兼容稳定后 |
| 是否允许任意 evaluator | 首版受控引用/声明式 | 沙箱执行扩展完成后 |
| unknown 是否等于失败 | 不等同，但阻止自动通过 | 领域 evaluator 可细化用户决策 |
| 是否支持多 hub | 架构预留，UI 不做 | 单机北极星稳定且有真实需求 |

---

# 19. 参考文件、代码和外部资料

## 19.1 仓库内

- `docs/specs/loop-flywheel-v1.md`：循环总飞轮、领域包、统一决策队列和已完成边界；
- `docs/specs/ai-orchestration-platform-v1.md`：AI 编排 Plan IR、编译器、Trace、Evaluation 和恢复专项；
- `docs/agent-feed-spec.md`：Provider 接入规范（需在 L0 与实际接口统一）；
- `src/main/super-agent.ts`：Provider 聚合；
- `src/main/autoloop-provider.ts`：Autoloop HTTP/SSE/归一化和动作；
- `src/main/super/verify-gate.ts`：岛侧验证；
- `src/main/super/freeze.ts`：冻结和预算；
- `src/main/super/trust-ladder.ts`：信任策略；
- `src/main/super/rule-health.ts`：健康和 ROI；
- `src/main/super/fact-journal.ts`：事实黑匣子；
- `src/main/super/ai-orchestrator-agent.ts`：本地 Agent 规划运行器；
- `src/renderer/src/components/SuperTab.tsx`：循环运行面；
- `src/renderer/src/components/SuperPipeline.tsx`：管道和拓扑；
- `src/renderer/src/components/SuperConfigStudio.tsx`：规则 Studio；
- `src/renderer/src/components/SuperAiComposer.tsx`：当前 AI 规划入口。

## 19.2 外部机制

- [agent-autoloop](https://github.com/KKKKhazix/agent-autoloop)
- [LangGraph Graph API](https://docs.langchain.com/oss/python/langgraph/graph-api)
- [LangGraph Interrupts](https://docs.langchain.com/oss/python/langgraph/interrupts)
- [Argo DAG](https://argo-workflows.readthedocs.io/en/latest/walk-through/dag/)
- [Microsoft Agent Framework / Magentic](https://learn.microsoft.com/en-us/agent-framework/workflows/orchestrations/magentic)
- [OpenHands](https://github.com/All-Hands-AI/OpenHands)
- [Temporal](https://github.com/temporalio/temporal)
- [Rivet](https://github.com/Ironclad/rivet)
- [OpenTelemetry Traces](https://opentelemetry.io/docs/concepts/signals/traces/)
- [MCP Tools](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2025-11-25/server/tools.mdx)
- [OpenAI Agents SDK Multi-agent](https://openai.github.io/openai-agents-python/multi_agent/)
- [promptfoo Test Cases](https://promptfoo.dev/docs/configuration/test-cases/)

---

# 20. 变更记录

| 日期 | 版本 | 变更 |
|---|---|---|
| 2026-12-01 | v2.0-draft | 从 AI 编排专项扩展为循环平台全域升级规格，覆盖运行观测、事件规则、AI 编排、决策、策略护栏、验证证据、长任务、历史、记忆健康、远程协作、领域包、体验性能和 Provider 生态。 |
