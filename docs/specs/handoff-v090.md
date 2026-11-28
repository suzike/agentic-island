# 开发交班文档：循环分区全周期（v0.9 → v1.0 → 终态）（新开发 session 从这里开始）

> **你的任务**：按 `docs/specs/loop-flywheel-v1.md`（终稿，§F.6 路线）**逐里程碑开发至终态**——不是只做一个版本。每个里程碑完成后：门禁全绿 → 向用户汇报验收证据 → **等用户验收通过再进下一个**（git/发版由用户触发）。
> 实施细节的唯一依据是同一份 spec——先通读 §F（最终态/四战略决策）与 §2（硬约束 11 条），再读当前里程碑的 WP 章节。本档只做里程碑索引与交接状态，与 spec 冲突时以 spec 为准。

## 当前交接（2026-11-28 终稿）

**开发模式**：连续开发（2026-11-28 用户指示）——按批推进、整批门禁、修完进下一批。**该目标已达成：spec（loop-flywheel-v1.md）定义的全部最终态功能开发完毕**，逐字对照 §F.3 七项全部闭环。不发布、不打包，git 仍等用户指令。

**已实现（全部经整批门禁）**：
- M1 可信线 / M2 自由度线（含首建入口与窄屏审查补强）/ M3 进化+陪伴+领域包（含收尾：autoPromote、D 级恶化沿横幅、完成提醒、requiredTools 横幅、夜间静默+晨报、周回顾）/ **M4 需求闭环**（选择器读库同源的需求 ID 打标、雷达与回写模板、读回验证生成器；消费断点已修）/ **M5 拍板 MCP**（`--super-mcp` 无头服务、get_decision 全文、token 鉴权、与常驻岛并存审计）/ **M6 Agent Feed 规范**（`docs/agent-feed-spec.md` + provider 契约测试 52 断言）/ **WP-10 多提供方装配**（providers 数组、管理 UI、诚实能力边界）/ **持续线**（记忆导出、跨规则共享、per-20/每周节奏提醒）/ **预设管理器**（用户验证预设 CRUD，与领域包预设并存）。
- 提示词工作台（2026-11-28 起移交本线）：选择器读库、收尾七项（gcTrashed/CSV 幂等与导出/AI 起草/问答转条目/体检逐项采纳/版本可达性）、**视觉重设计+精修**（窄面板单列主从、宽三栏、色彩身份 hero 带、prose 详情；截图 `screenshots/prompts-v21-*.png`，探针 `scripts/probe-prompts-shot*.mjs` 可复用）。
- **§F.3 终审补缺**：外部通道（飞书/CLI）拍板经 SSE fact 主路 + recentCards 兜底入账裁决日志与健康分（by/通道标注、三方去重恰一行；48 断言）；循环记忆接入第二大脑（关键词+语义双召回，命中直达循环分区）。

**最终门禁基线（2026-11-28 终局轮）**：typecheck 0 错；**83 个离线测试脚本全绿**；三端 build；`audit:contrast` 13 页签两主题硬失败 0（稳定性根修后 6 连跑统计）；`audit:super`；`audit:startup`（spawn→show 889ms，阈值 8s）；`audit:super-mcp`（与常驻 GUI 并存）；`bench:ui` PASS（B 态主进程 0.737%/GPU 0.741%/引擎 0.013%）。审计与测试自身的两个抖动已根修（对比度量测两往返竞态→版面指纹夹逼重采；时钟敏感断言→同步解析点），连跑统计在案。

**留白（全部有决策记录，非遗漏）**：审批激进档（等用户风险取舍）；健康分权重可调（spec 默认固定公式）；提示词工作台 P2 外观微项（树引导线/批量已完成/实时预览已做/选区注入语义待定）；真机验收按 `docs/acceptance-manual-v09x.md` 执行（Polarion 真实回写、信任走梯、MCP 接真实客户端、30 分钟首链）。

**仓库状态**：包版本 **0.9.0**；未提交、未打包、未发布——全部等你指令。git push 走 `gh api` 重放（直连被本机代理封锁，见 `.research/push-api.mjs`）。

- M3 全量门禁：typecheck、build、离线测试（66 个，含注入不变式用例）、`audit:contrast` 两主题逐视图（含 M3 新视图）硬失败 0、`audit:super` 跳转——以本轮门禁输出为准。
- M3 十个工作包（WP-5/6/7/8/9/13/14/15/18/19）已在 spec 标注实现与未做项：仅剩 hops 熔断启发式、hooks 双审批 spike 未做（其余含夜间静默/晨报、周回顾 UI 已于 2026-11-28 补全，68 个离线测试）。M4 Polarion 接入细节已由 polarion MCP 只读实探（见记忆 polarion-m4-access），待确认需求 type id/回写字段后开工。
- M3 关键语义边界：bounded/auto 只是岛侧记录与提示（中台无分级执行原语）；记忆文件是资料不是技能指令位；领域包是预设数据化，岛不代改 Agent 的 MCP 配置。
- M2 收尾补强（2026-11-27 晚）：首建入口（本机 rules.json 确认为空 → 「新建第一条链路 · 仅手动」）、第 2 步 worker 不再预填占位、保存前审查每页 5 项+常驻底栏、完整 JSON 折叠展开；窄屏 448×560 真实鼠标/键盘实测（未核对完不能保存、末页补按 Enter 不写盘、保存仅写规则+验证门各一次、零试跑调用）；`audit:contrast` 修了两条测量缺陷（闭合 details 不采样、GitHub 拉取先定住再量）。

- `npm run typecheck`、`npm run build` 和 `npm test` 通过（60 个离线脚本）。`audit:ask` 核对了新旧回复、选区引用、复制及长代码横滚；`audit:contrast` 两主题各 30 个视图，硬失败 0（新增审查面板展开完整 JSON 的实量视图；审计同时补了两条测量守卫：闭合 details 内容不采样，GitHub 拉取先出结果或点「取消等待」定住再量，避免把瞬态布局量成 1:1 假失败）。
- `npm run audit:super-chain -- --both` 在空配置与演示配置下跑通五步、草稿续写、错误定位和保存，并新增独立窄屏场景（岛体 442 DIP、向导 448×560）：真实鼠标/键盘录入 11 条长验证命令，审查 17 项分 4 页逐屏滚轮核对、展开 163 段 JSON 排版片段；未核对完不能保存，末页确认后补按 Enter 不写盘，「返回编辑」保留草稿；再核对后保存仅写规则与验证门各一次，试跑/补跑/发事件调用为零。同一 Studio 核对裸规则 34 项、Profile 39 项、文件往返、备份、L1 重置和未启动任务。自动化耗时不等于真人首次使用耗时；「新用户不查文档，30 分钟跑通首链」留给人工体验验收。
- 首建与审查体验（2026-11-27 追加）：Studio 读回本机 rules.json 确认为空时显示「新建第一条链路 · 仅手动」（`data-chain-start="first-manual"`）；第 2 步现场登记 Agent 不再预填 `this-pc` 占位，提示到接单电脑 `config.json` 找 `worker.name`；第 5 步说明全部可选。窄屏（≤580px）编排分区折到表单上方。保存前审查每页 5 项、底栏常驻「返回编辑 / 确认保存」，完整 JSON 折叠可展开；建链审查不再出现「应用为 Profile 时重置信任」的误导文案（该披露只保留给 Profile 导入）。
- `npm run audit:super-matlab` 用 **R2023b** 向随机回环端口的临时中台发 `sim.fail`：上游预演、岛端预演、实际路由一致，SSE 到达，真实轮次进入 `queued`。未连接常驻 3350，未运行真实 worker 或仿真。
- 性能口径已校准：`npm run bench:ui` 收起且开条，主进程 **0.739%**、GPU 进程 **1.478%**（均为单核 CPU），WDDM 引擎忙时合计 **0.016%**。旧报告中的 153% 与 6% 不同量纲，不可直接比较。
- 真实界面：[浅色窄屏问答](../../screenshots/ask-rich-m2-control-center.png) · [深色宽屏问答](../../screenshots/ask-rich-m2-aurora.png) · [链路向导](../../screenshots/loop-composer-v090.png) · [验证证据卡](../../screenshots/loop-evidence-v090.png)。

## M1 开工时的环境基线（历史记录）

- 仓库：`E:\Agentic_Engineering\Claude_Desktop\Vibe-Island`（main 分支；**git push 到 github.com 被本机代理封锁**——push 用 `gh api` Git Data 重放，参考 `.research/push-api.mjs`；或等用户指示）
- 版本：v0.8.3 已发布并本机安装运行；**本次开发目标是 v0.9.0**（package.json 版本到开发后期再 bump，由用户决定何时发版）
- 中台：agent-autoloop v1.8.4 已装常驻（hub `127.0.0.1:3350`，healthz ok；owner 密钥在 `~/.agent-autoloop/owner-key.txt`；autoloop 源码在 `~/.agent-autoloop/app`——**查上游真实行为直接读它的源码**，key 生成 `agent-autoloop key new source <名>`）
- MATLAB：主力 **R2023b**（`C:\Program Files\MATLAB\R2023b\bin\matlab.exe`；PATH 首位可能是 2025b——验证预设必须钉全路径）
- 门禁基线：typecheck / build / 53 离线测试 / audit:contrast（12 分区+编排浮层，硬失败 0）/ audit:super 全绿

## 里程碑总表（按序执行，每个之间有用户验收闸）

| 序 | 版本 | 主题 | 工作包 | spec 章节 | 附加门禁 |
|---|---|---|---|---|---|
| M1 | v0.9.0 | 可信线 | WP-1、2、3、4、17 | §5 各 WP 节 | bench-ui-load GPU<30%；队列语义用例 |
| M2 | v0.9.5 | 自由度线 | WP-11、12、16 | §5 各 WP 节 | secrets/emit-dry-run/审查闸用例；向导 E2E；新装 30 分钟跑通首链 |
| M3 | v1.0.0 | 进化+陪伴+领域包 | WP-5、6、7、8、9、13、14、15、18、19 | §5 各 WP 节 + §F.5 | trust/health/facts/graph/watch 用例；注入不变式用例；逐视图对比度 |
| M4 | v1.1 | 需求闭环深化 | Polarion 变更→Agent 实现（MCP）→岛验证→**状态回写**（Agent+MCP 执行）；需求 ID 全链路打标 | §F.6 北极星①；实现前**先向用户要 Polarion 接入细节**（MCP server 名/凭据形态/回写目标字段） | 需求 ID 从卡片/提交/验收全程可溯 |
| M5 | v1.2 | 拍板 MCP 服务 | 岛暴露 list_decisions/answer/resolve 为 stdio MCP（协议位已在 §F 预留） | §F.6 北极星② | 任意 Agent 可经 MCP 查询并回答卡片 |
| M6 | v1.3 | Agent Feed 开放规范 | 接入方式规范化 + provider SDK + autoloop 适配器为参考实现 | §F.6 北极星③ | 第二运行时靠规范上岛 |

**里程碑间的闸**：每完成一个 → 门禁全绿 → 汇报验收证据 → 用户说"通过" → 更新版本号/CHANGELOG → 进下一个。**禁止跳过用户验收连发**。

## M1 v0.9.0 细节（首个里程碑，其余里程碑细节见 spec 对应章节，M4 起需先问再动）

| WP | spec 章节 | 内容一句话 | 关键文件 |
|---|---|---|---|
| WP-1 | §5 WP-1 | 性能四条：动画全改 transform/opacity、收起加 `island-paused`+backdrop 置 none、指针 rAF 合并+收起短路、剪贴板指纹去重 | `src/renderer/index.html`、`AmbientBar.tsx`、`App.tsx`、`src/main/clipboard-watch.ts` |
| WP-2 | §5 WP-2 | 岛侧验证门：claimed 抓 HEAD_A+工作区基线，finish/cancel 抓 HEAD_B+验证命令三态（pass/fail/skip） | 新建 `src/main/super/verify-gate.ts`、`src/shared/protocol.ts`、`SuperTab.tsx` |
| WP-3 | §5 WP-3 | 知情同意卡：DecisionCard 展开显示执行方 access/cwd/本轮改动数 | `SuperTab.tsx` |
| WP-4 | §5 WP-4 | 全局暂停（逐规则 pause+冻结清单持久化+恢复）+ 预算熔断（missing 语义！cost 阈值仅在 missingCost=0 时硬熔断） | 新建 `src/main/super/freeze.ts`、设置 UI |
| WP-17 | §5 WP-17 | 统一「需要你」决策队列：只收可决策类（危险审批>计划审阅>循环 ask 老龄优先>等待），notice 不进；封顶 3–5 行行内只查看；通知预算 5 分钟合并窗 | `App.tsx`、`SuperTab.tsx`、`AmbientBar.tsx` |

## 必读的坑位（都是会审抓到的，实现时必须遵守）

1. **fact 类型**：上游终态 fact 是 **`finish`/`cancel`**——不存在 `result`/`ask`（spec §7-R26）。WP-2 终态触发用 finish/cancel 或「run 消失于 active 集」。
2. **验证门双锚点**：HEAD_A 在 run 进入 **claimed**（applyState 观察）时抓——started fact 到达时 Agent 已动工数秒，来不及（§7-R30 前半）。同 cwd 并行轮在证据卡标注窗口重叠。
3. **预算 missing 语义**：上游 COALESCE 把未上报轮 cost 恒算 0——纯 cost 阈值永不触发；missingCost>0 时按 tokens 判断或横幅明示失效（§7-R29）。
4. **队列语义**：notice/状态类**不进**统一队列不进计数；危险审批恒置顶；跨类老化 ask>60min 上浮（§7-R31）。
5. **动画红线**：只用 transform/opacity；岛收起停全部动画；每页 8+展开；推送节流 250ms 保留（AGENTS.md 28/30）。
6. **raw-node**：新主进程模块顶层只许 node 内置+类型导入，依赖注入（AGENTS.md 1）。
7. **无 confirm()**：一切确认用两步 armed 按钮。
8. **验证命令**：PowerShell 显式 UTF-8；命令只来自用户配置，绝不拼接卡片/事件文本。

## 测试与门禁（全绿才算完成）

1. `npm run typecheck`（双 tsconfig）
2. `node --experimental-strip-types scripts/test-super-agent.ts` + **新增用例**：verify 三态（假 git 仓库 init→commit→worktree）、freeze 聚合、missing-cost 熔断、队列只收可决策类（fixture notice 卡断言不进队列）
3. 新建 `scripts/bench-ui-load.mjs`：隔离实例按状态采样 CPU/GPU（**验收：收起+迷你条开 GPU < 30% 单核**，当前基线 153%）
4. `npm test`（53+ 全部通过）
5. `npm run build`
6. `npm run audit:contrast`（新增 UI 全部入清单）+ `npm run audit:super`
7. `npm run docs:capture`（截图含验证徽章/冻结按钮/队列条）

## 每个里程碑完成后

1. spec 里对应 WP 章节标注「✅ 已实现（日期）」
2. CHANGELOG/README/截图（docs:capture）同步该里程碑
3. 向用户汇报：各 WP 验收证据 + 门禁结果；**git commit/tag/发版/装新版均等用户明确指令**（发版全流程见记忆 release-checklist 与 .research/push-api.mjs 的 API 重放链路）
4. 用户验收后按总表进下一个里程碑

## 明确不做（本批 scope 外）

WP-11/12/16（v0.9.5 自由度线）、WP-5~9/13/14/15/18/19（v1.0）、领域包（WP-19）、dsh provider、swarm/云/A2A——见 spec §0 非目标与 §F.6 路线。
