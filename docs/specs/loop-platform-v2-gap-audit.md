# 循环平台 v2 规格 · 实现对照与缺口清单

> 对照时间：2026-12-02  
> 对照对象：`docs/specs/loop-platform-v2.md`、`docs/specs/ai-orchestration-platform-v1.md`  
> 状态口径：**完全态** = 有实现、有 UI/IPC 接线、有测试；**部分** = 有底座但缺关键能力；**未实现** = 尚无落地。

## 一、完全态

| 能力 | 证据 |
|---|---|
| Provider 命名空间隔离 | `normalizeAutoloopState(raw, now, providerId)`；卡片/轮次/历史/规则/计时器/事实带 provider；多实例同 native id 不串号（test-super-multi-provider） |
| 多 Provider 用量合并 | `mergeSpendWindow`：轮数/缺失相加，null 不折 0（test-super-multi-provider） |
| 本机装饰隔离 | verify/trust/health/watch/cwd 仅本机规则（index.ts decorate） |
| 变更 IPC 安全闸 | answer/resolve/stop/ruleAction/replay/rules-save/create/validate 统一 `ipcOwnerOk` |
| HTTP 超时 | state/post/why/historyMore 15s AbortSignal |
| `@prompt` 展开后校验 | save 用 resolved rules 走官方 check（test-super-agent） |
| 规划 CLI 路径安全 | 空白/元字符/相对路径拒绝（test-super-ai-orchestrator-agent） |
| 规划输入预算 | requirement/context/spec/feedback 主进程限长 |
| 健康分真实 asks/retries | 按卡去重、attempts 增量、跨重启水位、decide ready 排队 |
| 健康分验证通过率 | `score(rule, verifyPassRate)` 接入证据 |
| 裁决日志轮转 | 2MB 轮转、3 归档、跨归档查询、provider 过滤 |
| 事实黑匣子跨重启 | JSONL 持久化、轮转、坏行跳过、读回不重复写盘 |
| Provider 连接 stale | 3 个轮询周期 → UI「数据延迟」 |
| 事件/规则配置 | 现有 Studio、领域包、emit、补跑、组串行 |
| 统一「需要你」队列 | 现有宪法排序、notice 不进 |
| 冻结/预算/信任/验证门 | 既有实现 |
| 长任务陪伴 | watch 心跳、夜间静默、晨报 |
| Plan IR / 编译器 | ChainDoc↔Plan、图校验、unsupported 诊断、确定性 hash |
| Plan Store | revision/manifest、读回核对、同版异内容拒绝、20 版裁剪、candidate/saved/discarded |
| Plan 绑定运行证据 | plan-bindings、运行/历史 plan 引用、规则行 `计划 rN`、计划库总览 |
| AI 候选计划闸 | 摄取时先过编译闸，失败进修复回路 |
| AI 规划过程可见 | 规划工作台：任务书/上下文/文件时间线/plan.json 预览/实时骨架/阶段/耗时/修复原因/停止 |
| AI 候选审阅 | 执行预演、Plan IR 详情、diff、计划库版本历史、对话时间线 |
| 统一 Run Trace | 计划/证据/裁决/规则级事实、completeness/notes、历史行追踪面板 |
| 反馈 Proposal | 启发式、去重、拒绝 7 天记忆、采纳/忽略、持久化、规则行徽标 |
| MCP 只读审阅 | list_plans/get_plan/get_trace/list_feedback（未知对象业务错） |
| Provider capability | answer/ruleAction/historyPage/why/verify/freeze/budget 声明 + UI；`checkpoint`/`handoff` 显式声明（当前执行器为 false，连接配置卡与额外实例卡都显示“无节点检查点/无多 Agent 交接”，不冒充支持） |
| 多轮 AI 修订 | 会话脉络、history.md、修复回路、自然语言继续优化 |
| 计划风险审阅 | `SuperPlanRisk`：权限/目录/外发/资源/验收风险分级 + 人话原因；`SuperPlanSimulation` 执行预演 |
| 全链路 AI 诊断 | 运行级 `super-run-diagnose`（Trace→本机 Agent→diagnosis.md）与规则级 `super-rule-diagnose`（健康/轮次/证据/裁决）；UI 只读展示 |
| 计划快览 | 规则行「计划 rN」点开 `SuperRulePlanPanel`：节点流/策略/验收/编译状态 |
| 循环分区计划库总览 | `SuperPlansOverview`：规则 → 计划版本绑定 |
| 多规则 Plan Bundle | AI 一次拆 1-5 条独立规则；逐条校验 + 幻觉键检查 + Plan 编译闸；`buildBundle` 只引用已有资源、拒绝覆盖；整批官方 check 原子写盘；逐条验证门；不自动只试跑第一条；Plan 库可恢复为 Bundle 候选（test-super-plan-bundle 24 断言） |
| 诊断 → 修订闭环 | 运行追踪/规则建议的 AI 诊断可一键“据此生成修订”，带着诊断进入规则修订态 |
| 产物级验收 | `SuperVerifyConfig.artifacts`：相对 cwd 路径、存在且非空才通过；越出 cwd 直接失败；证据卡展示每条产物大小；非 git/越界/空文件均有明确失败原因（test-super-agent WP-2 真实仓库断言） |
| JSON/schema 验收 | `SuperVerifyConfig.jsonArtifacts`：必须存在且可 JSON.parse；越界/坏 JSON 失败并进 notes；证据卡逐条显示（schema evaluator 最小实现） |
| Plan 部署/回滚 | `deployed` 状态 + `deployedAt`/`ruleNames` 审计；计划库两步确认回滚（只替换仍绑定该计划的规则，任一缺失/脱离绑定即拒绝；官方 check 后原子写盘）；部署/回滚在 UI 标注 |
| Provider cursor/gap/action ticket | 事实水位持久化（`cursor.json`，重启续读 SSE；上游重置自动收回水位）；`gap` 状态（流曾在线、当前离线且水位落后）在连接条显示；动作 2s 本地幂等 + `X-Island-Action-Ticket` 头 |
| Provider SDK v2 manifest | `SuperProviderManifest`：sdkVersion/runtime/locality/transport/capabilities/cursor/action-ticket 声明；本机/远程/demo 契约测试（test-super-provider-manifest） |
| Domain Pack v2 任务种子 | `planSeeds`（自然语言任务预填）归一化 + 内置 common/mbd/web-ts 种子 + AI 编排输入态 chips（只预填不锁定） |
| 固定计划评测集 | `scripts/test-plan-regression.ts`：7 个真实场景（回归守夜/Web 交付/MBD/需求雷达/简报/完全权限/Bundle）解析→编译→风险分级回归 |
| Agent Runtime Catalog | 本机 Claude/Codex 安装状态/版本探测（65s 缓存、force、单点失败降级）；AI 输入态 chip 显示“未装”和版本（test-super-agent-runtime） |
| 外部读回验收 | `SuperVerifyConfig.readback`（命令 + 期望包含）：回写后读回目标状态；证据卡逐条显示命中/未命中（test-super-agent 真实 PowerShell） |
| EvaluationBundle | `SuperEvaluationBundle`：命令/产物/JSON/读回/git 汇总为统一验收结论，挂进 Run Trace 并显示“验收 通过/未过/跳过/未知” |
| Bundle 计划编辑 | 多规则候选支持上移/下移/移除；每次编辑重算 Plan IR 并记录新 revision；保存以最新版本绑定 |
| Plan 图视图 | `layoutPlanGraph` 纯逻辑（按入口深度分列、并行并排、汇合、环保护）+ SVG 计划图；候选审阅与规则计划快览均可展开查看；test-plan-graph 覆盖线性/并行/环/空图 |
| 计划图节点 Inspector | 点节点查看执行器、结构化参数、证据要求、节点级策略、进出边条件；`unsupported` 节点在 Inspector 内明确标注“编译会被拒绝，不会静默扁平化” |
| 候选验收编辑 | 保存前可直接改命令/产物/JSON/读回检查；应用后重算 Plan IR 并记录新 revision；验证门配置随保存链路生效 |
| 计划摘要分享 | 候选支持“复制摘要”（计划版本/规则/验收），可粘贴到飞书/工单/PR；不自动外发 |
| 新循环端到端 | `test-super-loop-e2e.ts`：Bundle→编译→PlanStore 部署→规则绑定→RunTrace→EvaluationBundle→Feedback Proposal 全链离线集成 |
| 计划面真实隔离审计 | `npm run audit:super-plans`：真实 IPC 入库/部署/绑定 → 计划库展示版本与绑定 → 展开计划图 → 点节点核对执行器/参数/证据/边条件 → handoff 计划被编译闸拒绝 → 连接卡能力边界文案（截图落盘） |
| 配置面路由诊断 | `src/shared/rule-routing.ts` 纯逻辑：引用完整性、同事件多规则、回发未定义来源/断链、自触发与回发环、闲置来源/Agent；工作台内“路由体检”+“事件试投”，明确标注按 `*` 通配静态推断、不发送真实事件（test-rule-routing 18 断言 + audit:super-routing） |

## 二、部分实现（有意保留的能力边界）

| 能力 | 现状 | 边界/原因 |
|---|---|---|
| Plan 生命周期 | candidate/saved/discarded/deployed + deployedAt/ruleNames | 无独立 approved 状态：保存与部署本身就是人工闸，不额外造一个“批准”标签 |
| 计划级策略编辑 | 风险审阅 + 执行预演 + 策略只读展示 | 执行器只有“规则”粒度，计划级 trust/approval/concurrency 没有落地语义；不提供假编辑 |
| Plan Studio 图编辑 | 只读计划图 + 节点 Inspector + Bundle 线性编辑 | 分支/并行/子流程节点会被执行器拒绝；图结构编辑需先有执行器原语 |
| Domain Pack v2 | `planSeeds` 任务种子 + 内置包 | 缺 evaluator/context resolver 模板；当前验收由计划自身声明 |
| 移动/远程计划审阅 | MCP 只读 + 计划摘要复制 | 飞书上游未暴露计划卡通道，不能伪造消息回执 |

## 三、未实现（依赖执行器/上游契约，岛侧已显式声明不支持）

- 节点级 checkpoint/resume：autoloop 无检查点原语；Provider capability `checkpoint=false`，计划中的 checkpoint 语义不会被假装执行。
- Plan Studio 分支/并行/子流程的**执行**：编译器对 `branch/parallel/join/subflow/loop/handoff` 等节点显式 `unsupported` 诊断并拒绝保存；图视图与节点 Inspector 仍可审阅。
- 多 Agent specialist/handoff：autoloop 无责任交接原语；Provider capability `handoff=false`，UI 能力行明确标注。
- 飞书计划审阅与最终签收：依赖上游通道；当前提供计划摘要复制与 MCP 只读审阅，不冒充已送达。

## 四、真实用户原则

- 默认路径必须"一句话 → 候选 → 风险摘要 → 保存"，高级字段全部折叠；
- 风险摘要用人话说明"会写什么目录、会不会发通知、有没有独立验收、失败会怎样"；
- 计划/版本/hash 只做追溯，不作为用户日常操作负担；
- 所有 AI 诊断只给建议，不自动改生产配置；
- 任何"未知/缺证据/不支持"必须显式展示，不用绿色成功样式。

## 五、下一批

当前岛侧（控制平面）已无“有实现但未接线”的缺口；以下四项都要等执行器/上游提供原语，否则只能做假 UI，已通过 capability 与编译诊断显式拒绝：

1. 执行器提供节点级 checkpoint/resume 原语后，接入 Plan 节点检查点与断点续跑。
2. 执行器提供分支/并行/子流程语义后，开放 Plan Studio 图结构编辑。
3. 执行器提供 handoff/责任交接原语后，开放多 Agent specialist 编排。
4. 飞书上游提供计划卡与回执通道后，接入远程计划审阅与最终签收。

在此之前，岛侧重点转为全功能真实环境回归：规划→候选→部署→运行→证据→反馈全链路、MCP、领域包与性能红线。
