# 循环分区最终版 Spec：个人 Agent 劳动力的驾驶舱 · 法院 · 档案馆（v0.9 → v1.0 → 终态）

> 状态：**可开发（终稿）**。本文档是唯一实施依据；与旧规划（v2 报告、更早的 phase 描述）冲突时以本文为准。
> §F 是最终态定义（北极星/战略决策/范围边界/领域包/统一决策队列）；§0 以下是实施依据。
> 每个工作包（WP）独立可交付、独立可验收。实现 Agent 按WP 顺序开发，禁止跨 WP 并行改动同一文件。

---

## §F. 最终态定义（2026-11-27 四项战略决策已拍板，本节为定稿，除非用户推翻）

### §F.1 北极星

> **让一个人放心地指挥一支 7×24 的 Agent 劳动力：所有工作可见、每个产出可证、每次放权有据、每条经验沉淀。**

注意力、信任、记忆是 Agent 时代的稀缺资源。岛是这三样的桌面层答案——本地优先、零云依赖、证据可审计。

### §F.2 四项战略决策（定稿）

| 决策 | 结论 | 架构含义 |
|---|---|---|
| 监督范围 | **单机为核**：本机 hub + Codex Cloud（elsewhere 收录） | 多 hub UI 不做；SuperProvider 抽象保持，多机列 v1.1+ 正式能力 |
| 产品定位 | **个人优先 + 领域包**：核心能力通用，你的领域（Simulink/MBD、Web/TS）做成可装卸的「领域包」；他人可建自己的领域包 | 预设/模板/发射片段全部数据化为领域包（§F.5），代码不硬编码领域知识 |
| v1.0 后北极星（依序） | **① 需求闭环深化**（Polarion 变更→Agent 实现→岛验证→状态回写）→ **② 拍板 MCP 服务** → **③ Agent Feed 开放生态** → **④ 决策记忆深化** | v1.1 架构投入按此序；①的 Polarion 回写走 Agent+MCP（编排归 autoloop，验证归岛） |
| 信息架构终态 | **两分区 + 统一「需要你」决策队列**：Agents（前台）与循环（后台）保留，前台审批与后台 ask 卡合流为单一决策队列（WP-17） | 注意力经济学的终态：全岛只有一个"需要我"的入口 |

### §F.3 最终态能力清单（v1.x 完成时的"完成"定义）

**In（终态必须有）**：
1. 全可见：前台会话 + 后台循环 + 工具能力矩阵，一屏尽收（管道/拓扑/矩阵/黑匣子）
2. 全可配：任意任务 → 链路向导五步成链；三层自由度（模板→向导→裸 JSON）；任意位置可触发（HTTP 万能源 + 四语言片段）
3. 全可证：岛侧验证门三态 + git 证据包 + 验收签收——"Agent 说做完"≠"做完"
4. 全有据：信任阶梯按证据升降级（事实进 why）；预算/冻结/hops/断链四类护栏
5. 全沉淀：裁决日志 → 技能回写 → 健康分/ROI → 复盘流水 → 知识库可检索
6. 双通道拍板：桌面岛（第一面）+ 飞书移动审批（by 记录通道）；统一决策队列单一入口
7. 多运行时接入：autoloop（claude/codex/dsh/zcode 内置）+ MATLAB Super Agents（矩阵+事件源）+ Codex Cloud（elsewhere）

**Out（终态也不做，永久反 scope）**：
- 不做 Agent 编排内核（autoloop/MATLAB Super Agents 已各就其位）
- 不做 swarm 编排、云服务、A2A、团队多租户
- 不做 MATLAB Super Agents 的桌面化（内嵌是其刻意设计）
- 不做 Agent MCP 配置的代改（矩阵只读扫描 + 人工标注 + 指引）

### §F.4 信息架构终态：统一决策队列（WP-17）

```
┌─ 岛顶栏 ────────────────────────────────────────┐
│ 「需要你 N」 ← 统一决策队列入口（两边合流，唯一入口）│
└──────────────────────────────────────────────────┘
队列排序（注意力经济学）：危险审批 > 计划审阅 > 循环 ask（老龄优先）
                        > 等待回复 > 循环 notice
每项一行：来源徽标（前台/循环）· 标题 · 关键动作按钮（Y/N 或选项）
队列空 = 岛安静；某类积压 ≥5 → 横幅建议「批量处理/冻结来源」
```

### §F.5 领域包体系（个人优先 + 可产品化的机制）

```ts
// protocol 追加：领域包 = 预设的数据化（代码零硬编码领域知识）
export interface SuperDomainPack {
  id: string              // 'mbd' | 'web-ts' | 用户自定义
  label: string
  version: 1
  verifyPresets: { id: string; label: string; commands: string[] }[]
  chainTemplates: { id: string; label: string; rule: AutoloopRuleDef
                    verify?: SuperVerifyConfig
                    source?: { id: string; def: AutoloopSourceDef } }[]
  emitters?: { id: string; label: string; language: 'matlab' | 'python' | 'powershell' | 'curl'; snippet: string }[]
}
// IslandBridgeApi 追加
superDomainPacks: () => Promise<{ ok: boolean; packs?: SuperDomainPack[] }>
```

- **内置两包**：`mbd`（R2023b 回归/覆盖率/CANoe 验证预设 + 回归守夜/需求雷达链路模板 + MATLAB webwrite 发射片段）、`web-ts`（typecheck/test/build + 交付链模板）
- **存放**：内置包随资源分发（`resources/domain-packs/*.json`）；用户包 `userData/domains/`；studio 可导出/导入/禁用任意包
- **消费方**：WP-2 验证预设、WP-11 规则向导模板、WP-12 发射片段——全部改为**读领域包注册表**（替换硬编码预设，个人定制不进代码）
- 他人领域包 = 同一 JSON 形状 → "个人优先+可产品化"由机制保证，不靠克制

### §F.6 到终态的路线（北极星依序排投入）

| 阶段 | 主题 | 内容 | 北极星对应 |
|---|---|---|---|
| v0.9 | 可信+自由 | WP-1/2/3/4/11/12/16/17（性能·验证门·知情同意·护栏·配置中心·发射·向导·**统一队列**） | 飞轮地基 |
| v1.0 | 进化+陪伴 | WP-5~9、13、14、15、17、18、19（含领域包体系与统一队列） | 飞轮闭合 |
| v1.1 | **需求闭环深化** | Polarion 变更→实现→岛验证→**状态回写**（Agent+MCP 执行回写，岛出回写验证预设）；需求 ID 全链路打标（验收/裁决/复盘） | 北极星① |
| v1.2 | **拍板 MCP 服务** | 岛暴露 list_decisions/answer/resolve 为 stdio MCP —— 任何 Agent 可咨询岛 | 北极星② |
| v1.3 | **Agent Feed 开放规范** | 接入方式规范化 + provider SDK + autoloop 适配器为参考实现 | 北极星③ |
| 持续 | 决策记忆深化 | 可携带导出/跨规则共享/自动回写节奏 | 北极星④ |

---

---

## 0. 目标与非目标

**目标**：把循环分区从「监控面板」升级为自增强飞轮——观察 → 裁决 → 验证 → 学习 → 进化。三个对标生态（dsh-superagent / agent-autoloop / ruflo）均未覆盖的三件事是本轮核心：**岛侧验证门、信任阶梯、裁决记忆**。

**用户画像（2026-11-27 用户两轮亲述校准；工作三分类是本 spec 的第一输入）**：
1. **研发类**——整车热管理软件（Simulink/MBD 建模，**主力 MATLAB R2023b**；回归/覆盖率；CANoe/HIL 语境）+ 开发类工具与通用工具（APP/脚本）+ 大型工具（如 Agent Harness，本岛即其作品）；
2. **探索类**——新技术/新工作流的试验田；
3. **日常管理**——task/待办/日程类事务处理。

贯穿三类的方式是 **Vibe Coding**：Agent 是主力编码者与操作者，人是架构师、审查者与决策者。
**Agent 阵容与能力实况（用户口径）**：Codex / Claude Code / ZCode / DeepSeek Harness（DSH）——四者最常用（其余为探索性使用）。经 MCP 已打通：
- **MATLAB MCP / Simulink MCP** → 全量 AI-MBD 自动化：看模型、自动建模、批量处理、基于模型写需求、写测试模型；
- **Polarion MCP** → 拉取**各项目**的软件需求（需求侧已通）；
- 飞书等通讯工具对接。
**自研「MATLAB Super Agents」**是内嵌在 MATLAB/Simulink 环境里的 MBD Agent Harness（**非独立桌面端——用户的刻意设计**），与岛的循环分区是并行系统：岛做触发/监督/验证/记忆，不重做其编排。

第一性原理设计规则：**确定性工具链当事件源与裁判；Agent 做编码、解释与修复；人守门禁**。派生两条：①需求（Polarion）与模型（Simulink）的变更都是事件；②MCP 是 Agent 的手——岛不替代 MCP，岛做**把散掉的工具连成一张图的桌面层**。

**非目标（明确不做）**：
- 不实现/不修改 autoloop 内核（hub 与 worker 全部使用上游 v1.8.4 原样）
- 不做 swarm 编排、不做云服务、不做 A2A
- 不做 dsh provider（DSH 是常用 Agent，本期经 autoloop 内置 `use:"dsh"` 插件接入；独立 provider 等其编排 API 稳定）
- 拍板 MCP 仅在 `protocol.ts` 预留类型位，不实现

---

## 1. 环境基线（2026-11-27 已核实，全部 ✅）

| 事实 | 值 | 对本 spec 的意义 |
|---|---|---|
| autoloop | v1.8.4，`~/.agent-autoloop/app`，hub `127.0.0.1:3350`，计划任务常驻，`healthz=ok` | 所有 /v1 调用以此为默认目标 |
| agent.access 合法值 | `["read","edit","full"]`（`protocol/rules.ts:15`，缺省 edit） | 信任阶梯 L0 影子用 `read` |
| 规则→skill 传递 | job 携带 `rule.skill` 名字，skill 本体在 **Agent 自己的技能目录**（Claude Code = `~/.claude/skills/<name>/SKILL.md`，已确认该目录存在且在使用） | 裁决记忆回写目标 |
| owner 密钥 | 已生成，存 `~/.agent-autoloop/owner-key.txt` | /v1 全端点可用 |
| 岛 | v0.8.3 已安装运行；`config.json` DPAPI 加密（630KB）；LLM 供应商已配置（llm-proxy 可用） | 技能回写的 LLM 提炼可用 |
| git | 2.48.1；规则 cwd 是否 git repo **运行时探测**，不假设 | 验证门三态含 skip |
| Node | 25.2.1 | raw-node 测试约束照旧 |
| MATLAB | 2025b 与 R2023b 均在 PATH；**用户主力 R2023b** | 验证预设钉 R2023b 全路径；许可证争用=组串行预设的领域依据 |
| CLI emit | `--dry-run` 原生支持（cli/main.ts:59） | WP-12 预演/测试事件的实现依据 |
| Agent 阵容 | 最常用：Codex / Claude Code / ZCode / DeepSeek Harness（DSH）；自研 **MATLAB Super Agents**（内嵌 MATLAB 环境，非独立桌面端）服役中 | 内置插件已核实：`acp/claude/codex/command/delivery/desktop/dsh/feishu/github/gitlab/webhook/zcode`——**claude/codex/dsh/zcode 四个常用 Agent 全部原生可驱动**；MATLAB Super Agents=矩阵+事件源（用户已拍板） |
| 飞书前置 | `lark-cli` 已安装（npm 全局） | WP-15 飞书双通道（事件源+移动审批）前置成立；飞书应用凭据由用户配置 |
| secrets.env | 尚未创建；格式 `AGENT_AUTOLOOP_SECRET_<大写，-→_>`（hub server.ts:61 读取） | WP-11.1 首建逻辑 + 修改需重启中台的提示 |
| 网络 | `github.com` 被代理封锁，`api.github.com`/`codeload` 可用 | 发版沿用 gh api 重放链路 |
| `/v1` 关键端点 | `GET /v1/state`（含 `runs[].id/claimedAt/finishedAt/session/link/usage`、`cards[].about/lane`、`lines[].totals/every/next`、`spending{today,week}` 含 missing 字段、`timers`、`skipped`、`elsewhere`）、`GET /v1/stream?after=seq`（SSE fact：`{seq,type,changes[]}`）、`GET /v1/runs/<id>/why`、`POST /v1/cards/<id>/answer|resolve`、`POST /v1/runs/<id>/cancel`、`POST /v1/rules/<名>/{pause,resume,run,replay}`、`DELETE /v1/keys/...` | 本 spec 只消费这些，不假设其它端点存在 |

**明确不存在的端点**（避免实现时想当然）：无全局暂停端点、无事实按 seq 回溯端点（SSE 只能向前）、无预算概念、无验证概念、无按时间窗的产物 diff。这些全部由岛端补齐。

---

## 2. 硬约束（实现前必读，违者打回）

1. **AGENTS.md 27**：断言失败先怀疑测量侧；改产品前先隔离复现。
2. **AGENTS.md 28（性能红线）**：新视图动画只用 transform/opacity；岛收起（`active=false`）停全部无限动画；列表每页 8 + 展开；事实环形 ≤12（黑匣子例外，见 WP-8）；推送节流 250ms 保留。
3. **AGENTS.md 29（三条硬边界）**：卡片文本纯文本渲染；自由回答只走 HTTP JSON 体；归一化防御式取值永不抛错；字段以实现为准。
4. **AGENTS.md 30（透明窗口性能）**：新 UI 组件禁用 box-shadow/left/filter/background-position 动画；`backdrop-filter` 只用于已有面板。
5. **AGENTS.md 1（raw-node）**：`src/main/super/` 下新模块与 `src/shared/` 一样可被 `scripts/test-*.ts` 直载——顶层只许 node 内置与类型导入，electron/重依赖注入。
6. **AGENTS.md 3**：无 confirm()——一切确认用两步按钮（沿用 `armed` 模式）。
7. **AGENTS.md 6**：验证命令用 PowerShell 执行时显式 UTF-8。
8. **设计系统**：新 UI 全部走 `ui/tokens` + `ui/components`；浮层背景禁止硬编码明度（0.8.1 教训），用 `fill()` / `oklch(var(--panel-l)…)`。

---

## 3. 架构总览

```
新增主进程模块（全部 raw-node 可载、依赖注入）：
src/main/super/
  verify-gate.ts      # WP-2 岛侧验证门（HEAD 窗口 diff + 验证命令执行）
  freeze.ts           # WP-4 全局暂停/预算熔断（聚合 ruleAction）
  decision-log.ts     # WP-5 裁决日志（JSONL 追加 + 分页读）
  trust-ladder.ts     # WP-6 信任阶梯（rules.json 改写的策略层）
  rule-health.ts      # WP-7 健康分（本地聚合 + 评分）
  fact-journal.ts     # WP-8 事实黑匣子（环形缓冲 + 过滤查询）

修改：src/shared/protocol.ts（§4 类型）、src/main/index.ts（wireIpc + 装配）、
     src/main/autoloop-provider.ts（evidence 钩子/decision 钩子）、
     src/renderer/src/components/SuperTab.tsx、SuperPipeline.tsx、SuperConfigStudio.tsx、
     src/renderer/src/App.tsx（设置项）。

岛端持久化（新目录 userData/super/）：
  decisions.jsonl        # WP-5 追加式裁决日志
  rule-days.jsonl        # WP-7 每日每规则轮次聚合（健康分 14 天趋势的数据源）
  health.json            # WP-7 健康分缓存
```

飞轮接线：`autoloop-provider` 发出的 SSE fact / change 事件是唯一事件源（applyState 是 provider 私有方法，Store 经 change 事件消费）；`SuperAgentStore` 在 change 后依次调 `freeze.check()`、`rule-health.ingest()`；`superAnswer/Resolve/Trust` 成功后调 `decision-log.append()`；run 进入 **claimed**（applyState 观察）时 verify-gate 抓 HEAD_A+工作区基线，run 终态（`finish`/`cancel` fact 或 run 消失于 active 集）时抓 HEAD_B 并执行验证。

新增主进程模块补遗：`src/main/super/watch.ts`（WP-13 产物心跳，轮询 stat）；`src/main/super/capability.ts`（WP-14 矩阵扫描）。

### 3.5 用户工作画像 → 领域适配矩阵（WP-11/12/13 的依据）

| 工作分类 | 典型循环场景 | 事件源（喂进中台） | 岛侧验证门预设 | 特殊约束 |
|---|---|---|---|---|
| **研发·热管理/MBD** | 夜间回归：仿真失败→Agent 读日志分析→提问是否修复测试脚本；覆盖率门：slcoverage 低阈值→卡片；**Polarion 需求雷达**（变更→影响分析，WP-15：Agent 经 Polarion MCP 拉取已打通，模板走 cron+MCP 轮询） | MATLAB/Python 脚本失败处 `POST /v1/events`（WP-12 片段）；结果文件轮询 | **R2023b** `matlab -batch` 断言、slcoverage 阈值、CANoe 退出码 | **许可证稀缺**：MATLAB 规则同 `group` 串行；单轮 30 分钟+ → WP-13 产物心跳 |
| **研发·工具/Agent Harness**（本岛即样本） | 发版门禁循环：typecheck→test→build→审计失败出卡片；依赖升级循环；**issue/需求→Agent 实现→验证→交付链**（vibe coding 主场景，WP-15） | cron；git push 脚本 POST；CI Webhook | `npm run typecheck`、`npm test`、`npm run build`、audit 脚本 | 发版门禁清单已内化（AGENTS.md 工作约定）；交付链可复用 autoloop delivery 思想 |
| **探索类** | 实验班次（新技术试跑）；情报雷达（源→Agent 提炼→岛资讯/便签） | HTTP/轮询/cron | 按实验自带脚本 | 探索规则建议默认 L1 信任 + `tell:needed`（低成本不打扰） |
| **日常管理** | 每日早报→岛待办/通知；收件箱分诊；会议/日程联动 | cron（上游 recipes 有早报/分诊） | 通常无需命令验证 | 与岛待办/复盘天然联动（activityLog 已接） |
| **贯穿：飞书** | **事件源+移动审批双通道**（已拍板） | 飞书消息→事件（上游 lark 通道/来源）；卡片发飞书 | — | 桌面岛仍是第一拍板面；启用拍板前必须配 answerers（空名单=任何人可批，横幅警示）；by 进裁决日志 |
| **贯穿：MCP 工具层** | MATLAB/Simulink MCP=全量 MBD 自动化；Polarion MCP=各项目需求拉取——**手已齐，缺触发与监督** | — | — | WP-14 矩阵 + requiredTools 绑定（§5） |

**自由度总原则（三层递进，真实环境不可穷举）**：
- **L1 模板**：常用链路预填好（WP-15），想到了就直接用；
- **L2 向导**：想法在模板之外 → 链路向导（WP-16）按"何时触发→谁干→在哪干→干什么→之后呢"五步把**任意任务**配成链路，事件怎么接/规则怎么分配全程可见可预演；
- **L3 裸 JSON**：向导覆盖不到的 → 「JSON 校对」直接编辑，官方 check 兜底。
任何表单旁永远有 JSON 兜底——表单是糖，JSON 是真相；向导是路，不是墙。全量字段盘点见 §6.5。

---

## 4. 类型契约（全部追加到 `src/shared/protocol.ts`）

```ts
// ===== WP-2 岛侧验证门 =====
export interface SuperVerifyConfig {
  enabled: boolean
  /** 退出码全 0 视为 pass；空数组 = 只做 git 证据不做命令验证 */
  commands: string[]
  /** 单条命令超时，默认 120000 */
  timeoutMs?: number
}
export interface SuperVerifyResult {
  state: 'pass' | 'fail' | 'skip'
  /** skip 原因：cwd 非 git / 无配置 / cwd 不存在 */
  reason?: string
  commands?: { command: string; exitCode: number; ms: number; outputTail?: string }[]
  git: {
    used: boolean
    /** started 时的 HEAD（岛在 fact 到达时抓取）；非 git 为 null */
    from?: string | null
    to?: string | null
    /** 结束时 worktree 未提交改动（复用 ChangeSummary.paths 形状） */
    worktree?: { files: number; added: number; removed: number; paths: { path: string; status: string }[] }
    committed?: { files: number; added: number; removed: number }
  }
  ms: number
}

// ===== WP-4 全局暂停 / 预算 =====
export interface SuperFreeze {
  frozen: boolean
  /** 冻结时被逐条 pause 的规则名（恢复时逐条 resume） */
  rules: string[]
  since: number
  source: 'manual' | 'budget'
  reason?: string
}
export interface SuperBudget {
  enabled: boolean
  dailyTokens?: number
  dailyCostUsd?: number
  weekTokens?: number
  weekCostUsd?: number
  /** 只读：最近一次熔断（岛端记录，恢复后清空） */
  tripped?: { at: number; kind: 'tokens' | 'cost'; window: 'today' | 'week'; value: number; rules: string[] }
}

// ===== WP-5 裁决日志 =====
export interface SuperDecisionRecord {
  at: number
  provider: string
  rule: string
  lane?: string | null
  cardId: number
  action: 'answer' | 'resolve'
  choice?: number
  choiceText?: string
  text?: string
  /** 卡片创建到裁决的毫秒数（注意力指标） */
  latencyMs?: number
}

// ===== WP-6 信任阶梯 =====
export type TrustLevel = 'shadow' | 'suggest' | 'bounded' | 'auto'
export interface SuperTrustEntry {
  provider: string
  rule: string
  level: TrustLevel
  since: number
  /** 晋升/降级依据（进裁决日志与 why） */
  reason: string
}
export interface SuperTrustPlan {
  /** 影子 agent id（如 claude→claude.island-shadow）；不存在则待创建 */
  shadowAgentId: string
  /** 应用本计划要改写的 rules.json 变更摘要（给人确认用） */
  changes: string[]
}

// ===== WP-7 健康分 =====
export interface SuperRuleHealth {
  grade: 'A' | 'B' | 'C' | 'D'
  successRate14d: number      // 0..1（done / 全部终态）
  retryRate14d: number        // 0..1
  askPerOutcome: number       // 平均每终态轮次的 ask 卡数（注意力成本）
  costPerAccepted14d?: number // 签收轮次的平均美元成本（无签收数据为 undefined）
  verifyPassRate?: number     // 有验证门的规则才有
  daysSinceLastSuccess: number | null
  /** 触发文案：装死/吵闹/烧钱/验证差（0..n 条） */
  flags: string[]
}

// ===== WP-13：SuperRule 挂岛侧陪伴设置（与 hub 数据合并下发） =====
// SuperRule 增加可选字段：
//   island?: SuperRuleIslandSettings | null
//   agentAccess?: string | null   // rules.agents[rule.to].access（知情同意卡用）

// ===== WP-8 黑匣子查询 =====
export interface SuperFactQuery {
  types?: string[]
  rule?: string
  limit?: number   // 默认 100
}

// ===== WP-13 岛侧规则陪伴设置（island-only，不进 rules.json）=====
export interface SuperRuleIslandSettings {
  /** 超过此时长且产物无更新 → 标注「疑似卡住」（不自动停，人决定） */
  expectedMinutes?: number
  /** 产物心跳：相对 cwd 的文件路径，任一 mtime 更新 = 在动 */
  watchFiles?: string[]
}
```

`IslandBridgeApi` 追加（命名沿用现有 kebab-case 风格）：

```ts
// WP-2
superVerifyGet: (rule: string) => Promise<SuperVerifyConfig>
superVerifySet: (rule: string, cfg: SuperVerifyConfig) => Promise<{ ok: boolean; error?: string }>
superEvidence: (provider: string, runId: number) => Promise<{ ok: boolean; evidence?: SuperVerifyResult; error?: string }>
// WP-4
superFreeze: () => Promise<SuperFreeze>
superFreezeSet: (frozen: boolean, reason?: string) => Promise<{ ok: boolean; error?: string }>
superBudgetGet: () => Promise<SuperBudget>
superBudgetSet: (b: SuperBudget) => Promise<{ ok: boolean }>
// WP-5
superDecisions: (rule?: string, limit?: number) => Promise<{ ok: boolean; items?: SuperDecisionRecord[] }>
superMemoryWrite: (rule: string) => Promise<{ ok: boolean; skillPath?: string; preview?: string; error?: string }>
// WP-6
superTrustGet: (rule: string) => Promise<SuperTrustEntry | null>
superTrustSet: (provider: string, rule: string, level: TrustLevel, opts?: { confirmed?: boolean }) => Promise<SuperTrustPlan | SuperTrustEntry>
// WP-7
superHealth: () => Promise<{ ok: boolean; items?: { rule: string; health: SuperRuleHealth }[] }>
// WP-8
superFacts: (q: SuperFactQuery) => Promise<{ ok: boolean; items?: (SuperFactPulse & { rule?: string | null; lane?: string | null; source?: string | null })[] }>
// WP-11/12 来源自由度：secrets 与事件发射
superSecretsStatus: (source: string) => Promise<{ ok: boolean; exists: boolean; tail?: string }>
superSecretsSet: (source: string, key?: string) => Promise<{ ok: boolean; generated?: string; error?: string }>   // key 缺省=岛生成随机；写 secrets.env 保留其余行
superEmitPreview: (source: string, type: string, subject?: string) => Promise<{ ok: boolean; lines?: string[]; error?: string }>   // CLI emit --dry-run
superEmitTest: (source: string, type: string, subject?: string) => Promise<{ ok: boolean; routed?: string[]; error?: string }>      // CLI emit 真发
// WP-13 规则陪伴设置（island-only）
superRuleIslandGet: (rule: string) => Promise<SuperRuleIslandSettings>
superRuleIslandSet: (rule: string, s: SuperRuleIslandSettings) => Promise<{ ok: boolean }>
```

`SuperAgentSettings` 追加：`budget?: SuperBudget`、`verifyConfigs?: Record<string, SuperVerifyConfig>`、`trust?: Record<string, TrustLevel>`（随 save-state DPAPI 落盘，主进程 save-state handler 已有 superAgent 分支，需透传新字段到 autoloop-provider/freeze/rule-health）。

---

# 循环分区最终版 Spec：个人 Agent 劳动力的驾驶舱 · 法院 · 档案馆（v0.9 → v1.0 → 终态）

> 状态：**可开发（终稿）**。本文档是唯一实施依据；与旧规划（v2 报告、更早的 phase 描述）冲突时以本文为准。
> §F 是最终态定义（北极星/战略决策/范围边界/领域包/统一决策队列）；§0 以下是实施依据。
> 每个工作包（WP）独立可交付、独立可验收。实现 Agent 按WP 顺序开发，禁止跨 WP 并行改动同一文件。

---

## §F. 最终态定义（2026-11-27 四项战略决策已拍板，本节为定稿，除非用户推翻）

### §F.1 北极星

> **让一个人放心地指挥一支 7×24 的 Agent 劳动力：所有工作可见、每个产出可证、每次放权有据、每条经验沉淀。**

注意力、信任、记忆是 Agent 时代的稀缺资源。岛是这三样的桌面层答案——本地优先、零云依赖、证据可审计。

### §F.2 四项战略决策（定稿）

| 决策 | 结论 | 架构含义 |
|---|---|---|
| 监督范围 | **单机为核**：本机 hub + Codex Cloud（elsewhere 收录） | 多 hub UI 不做；SuperProvider 抽象保持，多机列 v1.1+ 正式能力 |
| 产品定位 | **个人优先 + 领域包**：核心能力通用，你的领域（Simulink/MBD、Web/TS）做成可装卸的「领域包」；他人可建自己的领域包 | 预设/模板/发射片段全部数据化为领域包（§F.5），代码不硬编码领域知识 |
| v1.0 后北极星（依序） | **① 需求闭环深化**（Polarion 变更→Agent 实现→岛验证→状态回写）→ **② 拍板 MCP 服务** → **③ Agent Feed 开放生态** → **④ 决策记忆深化** | v1.1 架构投入按此序；①的 Polarion 回写走 Agent+MCP（编排归 autoloop，验证归岛） |
| 信息架构终态 | **两分区 + 统一「需要你」决策队列**：Agents（前台）与循环（后台）保留，前台审批与后台 ask 卡合流为单一决策队列（WP-17） | 注意力经济学的终态：全岛只有一个"需要我"的入口 |

### §F.3 最终态能力清单（v1.x 完成时的"完成"定义）

**In（终态必须有）**：
1. 全可见：前台会话 + 后台循环 + 工具能力矩阵，一屏尽收（管道/拓扑/矩阵/黑匣子）
2. 全可配：任意任务 → 链路向导五步成链；三层自由度（模板→向导→裸 JSON）；任意位置可触发（HTTP 万能源 + 四语言片段）
3. 全可证：岛侧验证门三态 + git 证据包 + 验收签收——"Agent 说做完"≠"做完"
4. 全有据：信任阶梯按证据升降级（事实进 why）；预算/冻结/hops/断链四类护栏
5. 全沉淀：裁决日志 → 技能回写 → 健康分/ROI → 复盘流水 → 知识库可检索
6. 双通道拍板：桌面岛（第一面）+ 飞书移动审批（by 记录通道）；统一决策队列单一入口
7. 多运行时接入：autoloop（claude/codex/dsh/zcode 内置）+ MATLAB Super Agents（矩阵+事件源）+ Codex Cloud（elsewhere）

**Out（终态也不做，永久反 scope）**：
- 不做 Agent 编排内核（autoloop/MATLAB Super Agents 已各就其位）
- 不做 swarm 编排、云服务、A2A、团队多租户
- 不做 MATLAB Super Agents 的桌面化（内嵌是其刻意设计）
- 不做 Agent MCP 配置的代改（矩阵只读扫描 + 人工标注 + 指引）

### §F.4 信息架构终态：统一决策队列（WP-17）

```
┌─ 岛顶栏 ────────────────────────────────────────┐
│ 「需要你 N」 ← 统一决策队列入口（两边合流，唯一入口）│
└──────────────────────────────────────────────────┘
队列排序（注意力经济学）：危险审批 > 计划审阅 > 循环 ask（老龄优先）
                        > 等待回复 > 循环 notice
每项一行：来源徽标（前台/循环）· 标题 · 关键动作按钮（Y/N 或选项）
队列空 = 岛安静；某类积压 ≥5 → 横幅建议「批量处理/冻结来源」
```

### §F.5 领域包体系（个人优先 + 可产品化的机制）

```ts
// protocol 追加：领域包 = 预设的数据化（代码零硬编码领域知识）
export interface SuperDomainPack {
  id: string              // 'mbd' | 'web-ts' | 用户自定义
  label: string
  version: 1
  verifyPresets: { id: string; label: string; commands: string[] }[]
  chainTemplates: { id: string; label: string; rule: AutoloopRuleDef
                    verify?: SuperVerifyConfig
                    source?: { id: string; def: AutoloopSourceDef } }[]
  emitters?: { id: string; label: string; language: 'matlab' | 'python' | 'powershell' | 'curl'; snippet: string }[]
}
// IslandBridgeApi 追加
superDomainPacks: () => Promise<{ ok: boolean; packs?: SuperDomainPack[] }>
```

- **内置两包**：`mbd`（R2023b 回归/覆盖率/CANoe 验证预设 + 回归守夜/需求雷达链路模板 + MATLAB webwrite 发射片段）、`web-ts`（typecheck/test/build + 交付链模板）
- **存放**：内置包随资源分发（`resources/domain-packs/*.json`）；用户包 `userData/domains/`；studio 可导出/导入/禁用任意包
- **消费方**：WP-2 验证预设、WP-11 规则向导模板、WP-12 发射片段——全部改为**读领域包注册表**（替换硬编码预设，个人定制不进代码）
- 他人领域包 = 同一 JSON 形状 → "个人优先+可产品化"由机制保证，不靠克制

### §F.6 到终态的路线（北极星依序排投入）

| 阶段 | 主题 | 内容 | 北极星对应 |
|---|---|---|---|
| v0.9 | 可信+自由 | WP-1/2/3/4/11/12/16/17（性能·验证门·知情同意·护栏·配置中心·发射·向导·**统一队列**） | 飞轮地基 |
| v1.0 | 进化+陪伴 | WP-5~9、13、14、15、17、18、19（含领域包体系与统一队列） | 飞轮闭合 |
| v1.1 | **需求闭环深化** | Polarion 变更→实现→岛验证→**状态回写**（Agent+MCP 执行回写，岛出回写验证预设）；需求 ID 全链路打标（验收/裁决/复盘） | 北极星① |
| v1.2 | **拍板 MCP 服务** | 岛暴露 list_decisions/answer/resolve 为 stdio MCP —— 任何 Agent 可咨询岛 | 北极星② |
| v1.3 | **Agent Feed 开放规范** | 接入方式规范化 + provider SDK + autoloop 适配器为参考实现 | 北极星③ |
| 持续 | 决策记忆深化 | 可携带导出/跨规则共享/自动回写节奏 | 北极星④ |

---

---

## 0. 目标与非目标

**目标**：把循环分区从「监控面板」升级为自增强飞轮——观察 → 裁决 → 验证 → 学习 → 进化。三个对标生态（dsh-superagent / agent-autoloop / ruflo）均未覆盖的三件事是本轮核心：**岛侧验证门、信任阶梯、裁决记忆**。

**用户画像（2026-11-27 用户两轮亲述校准；工作三分类是本 spec 的第一输入）**：
1. **研发类**——整车热管理软件（Simulink/MBD 建模，**主力 MATLAB R2023b**；回归/覆盖率；CANoe/HIL 语境）+ 开发类工具与通用工具（APP/脚本）+ 大型工具（如 Agent Harness，本岛即其作品）；
2. **探索类**——新技术/新工作流的试验田；
3. **日常管理**——task/待办/日程类事务处理。

贯穿三类的方式是 **Vibe Coding**：Agent 是主力编码者与操作者，人是架构师、审查者与决策者。
**Agent 阵容与能力实况（用户口径）**：Codex / Claude Code / ZCode / DeepSeek Harness（DSH）——四者最常用（其余为探索性使用）。经 MCP 已打通：
- **MATLAB MCP / Simulink MCP** → 全量 AI-MBD 自动化：看模型、自动建模、批量处理、基于模型写需求、写测试模型；
- **Polarion MCP** → 拉取**各项目**的软件需求（需求侧已通）；
- 飞书等通讯工具对接。
**自研「MATLAB Super Agents」**是内嵌在 MATLAB/Simulink 环境里的 MBD Agent Harness（**非独立桌面端——用户的刻意设计**），与岛的循环分区是并行系统：岛做触发/监督/验证/记忆，不重做其编排。

第一性原理设计规则：**确定性工具链当事件源与裁判；Agent 做编码、解释与修复；人守门禁**。派生两条：①需求（Polarion）与模型（Simulink）的变更都是事件；②MCP 是 Agent 的手——岛不替代 MCP，岛做**把散掉的工具连成一张图的桌面层**。

**非目标（明确不做）**：
- 不实现/不修改 autoloop 内核（hub 与 worker 全部使用上游 v1.8.4 原样）
- 不做 swarm 编排、不做云服务、不做 A2A
- 不做 dsh provider（DSH 是常用 Agent，本期经 autoloop 内置 `use:"dsh"` 插件接入；独立 provider 等其编排 API 稳定）
- 拍板 MCP 仅在 `protocol.ts` 预留类型位，不实现

---

## 1. 环境基线（2026-11-27 已核实，全部 ✅）

| 事实 | 值 | 对本 spec 的意义 |
|---|---|---|
| autoloop | v1.8.4，`~/.agent-autoloop/app`，hub `127.0.0.1:3350`，计划任务常驻，`healthz=ok` | 所有 /v1 调用以此为默认目标 |
| agent.access 合法值 | `["read","edit","full"]`（`protocol/rules.ts:15`，缺省 edit） | 信任阶梯 L0 影子用 `read` |
| 规则→skill 传递 | job 携带 `rule.skill` 名字，skill 本体在 **Agent 自己的技能目录**（Claude Code = `~/.claude/skills/<name>/SKILL.md`，已确认该目录存在且在使用） | 裁决记忆回写目标 |
| owner 密钥 | 已生成，存 `~/.agent-autoloop/owner-key.txt` | /v1 全端点可用 |
| 岛 | v0.8.3 已安装运行；`config.json` DPAPI 加密（630KB）；LLM 供应商已配置（llm-proxy 可用） | 技能回写的 LLM 提炼可用 |
| git | 2.48.1；规则 cwd 是否 git repo **运行时探测**，不假设 | 验证门三态含 skip |
| Node | 25.2.1 | raw-node 测试约束照旧 |
| MATLAB | 2025b 与 R2023b 均在 PATH；**用户主力 R2023b** | 验证预设钉 R2023b 全路径；许可证争用=组串行预设的领域依据 |
| CLI emit | `--dry-run` 原生支持（cli/main.ts:59） | WP-12 预演/测试事件的实现依据 |
| Agent 阵容 | 最常用：Codex / Claude Code / ZCode / DeepSeek Harness（DSH）；自研 **MATLAB Super Agents**（内嵌 MATLAB 环境，非独立桌面端）服役中 | 内置插件已核实：`acp/claude/codex/command/delivery/desktop/dsh/feishu/github/gitlab/webhook/zcode`——**claude/codex/dsh/zcode 四个常用 Agent 全部原生可驱动**；MATLAB Super Agents=矩阵+事件源（用户已拍板） |
| 飞书前置 | `lark-cli` 已安装（npm 全局） | WP-15 飞书双通道（事件源+移动审批）前置成立；飞书应用凭据由用户配置 |
| secrets.env | 尚未创建；格式 `AGENT_AUTOLOOP_SECRET_<大写，-→_>`（hub server.ts:61 读取） | WP-11.1 首建逻辑 + 修改需重启中台的提示 |
| 网络 | `github.com` 被代理封锁，`api.github.com`/`codeload` 可用 | 发版沿用 gh api 重放链路 |
| `/v1` 关键端点 | `GET /v1/state`（含 `runs[].id/claimedAt/finishedAt/session/link/usage`、`cards[].about/lane`、`lines[].totals/every/next`、`spending{today,week}` 含 missing 字段、`timers`、`skipped`、`elsewhere`）、`GET /v1/stream?after=seq`（SSE fact：`{seq,type,changes[]}`）、`GET /v1/runs/<id>/why`、`POST /v1/cards/<id>/answer|resolve`、`POST /v1/runs/<id>/cancel`、`POST /v1/rules/<名>/{pause,resume,run,replay}`、`DELETE /v1/keys/...` | 本 spec 只消费这些，不假设其它端点存在 |

**明确不存在的端点**（避免实现时想当然）：无全局暂停端点、无事实按 seq 回溯端点（SSE 只能向前）、无预算概念、无验证概念、无按时间窗的产物 diff。这些全部由岛端补齐。

---

## 2. 硬约束（实现前必读，违者打回）

1. **AGENTS.md 27**：断言失败先怀疑测量侧；改产品前先隔离复现。
2. **AGENTS.md 28（性能红线）**：新视图动画只用 transform/opacity；岛收起（`active=false`）停全部无限动画；列表每页 8 + 展开；事实环形 ≤12（黑匣子例外，见 WP-8）；推送节流 250ms 保留。
3. **AGENTS.md 29（三条硬边界）**：卡片文本纯文本渲染；自由回答只走 HTTP JSON 体；归一化防御式取值永不抛错；字段以实现为准。
4. **AGENTS.md 30（透明窗口性能）**：新 UI 组件禁用 box-shadow/left/filter/background-position 动画；`backdrop-filter` 只用于已有面板。
5. **AGENTS.md 1（raw-node）**：`src/main/super/` 下新模块与 `src/shared/` 一样可被 `scripts/test-*.ts` 直载——顶层只许 node 内置与类型导入，electron/重依赖注入。
6. **AGENTS.md 3**：无 confirm()——一切确认用两步按钮（沿用 `armed` 模式）。
7. **AGENTS.md 6**：验证命令用 PowerShell 执行时显式 UTF-8。
8. **设计系统**：新 UI 全部走 `ui/tokens` + `ui/components`；浮层背景禁止硬编码明度（0.8.1 教训），用 `fill()` / `oklch(var(--panel-l)…)`。

---

## 3. 架构总览

```
新增主进程模块（全部 raw-node 可载、依赖注入）：
src/main/super/
  verify-gate.ts      # WP-2 岛侧验证门（HEAD 窗口 diff + 验证命令执行）
  freeze.ts           # WP-4 全局暂停/预算熔断（聚合 ruleAction）
  decision-log.ts     # WP-5 裁决日志（JSONL 追加 + 分页读）
  trust-ladder.ts     # WP-6 信任阶梯（rules.json 改写的策略层）
  rule-health.ts      # WP-7 健康分（本地聚合 + 评分）
  fact-journal.ts     # WP-8 事实黑匣子（环形缓冲 + 过滤查询）

修改：src/shared/protocol.ts（§4 类型）、src/main/index.ts（wireIpc + 装配）、
     src/main/autoloop-provider.ts（evidence 钩子/decision 钩子）、
     src/renderer/src/components/SuperTab.tsx、SuperPipeline.tsx、SuperConfigStudio.tsx、
     src/renderer/src/App.tsx（设置项）。

岛端持久化（新目录 userData/super/）：
  decisions.jsonl        # WP-5 追加式裁决日志
  rule-days.jsonl        # WP-7 每日每规则轮次聚合（健康分 14 天趋势的数据源）
  health.json            # WP-7 健康分缓存
```

飞轮接线：`autoloop-provider` 发出的 SSE fact / change 事件是唯一事件源（applyState 是 provider 私有方法，Store 经 change 事件消费）；`SuperAgentStore` 在 change 后依次调 `freeze.check()`、`rule-health.ingest()`；`superAnswer/Resolve/Trust` 成功后调 `decision-log.append()`；run 进入 **claimed**（applyState 观察）时 verify-gate 抓 HEAD_A+工作区基线，run 终态（`finish`/`cancel` fact 或 run 消失于 active 集）时抓 HEAD_B 并执行验证。

新增主进程模块补遗：`src/main/super/watch.ts`（WP-13 产物心跳，轮询 stat）；`src/main/super/capability.ts`（WP-14 矩阵扫描）。

### 3.5 用户工作画像 → 领域适配矩阵（WP-11/12/13 的依据）

| 工作分类 | 典型循环场景 | 事件源（喂进中台） | 岛侧验证门预设 | 特殊约束 |
|---|---|---|---|---|
| **研发·热管理/MBD** | 夜间回归：仿真失败→Agent 读日志分析→提问是否修复测试脚本；覆盖率门：slcoverage 低阈值→卡片；**Polarion 需求雷达**（变更→影响分析，WP-15：Agent 经 Polarion MCP 拉取已打通，模板走 cron+MCP 轮询） | MATLAB/Python 脚本失败处 `POST /v1/events`（WP-12 片段）；结果文件轮询 | **R2023b** `matlab -batch` 断言、slcoverage 阈值、CANoe 退出码 | **许可证稀缺**：MATLAB 规则同 `group` 串行；单轮 30 分钟+ → WP-13 产物心跳 |
| **研发·工具/Agent Harness**（本岛即样本） | 发版门禁循环：typecheck→test→build→审计失败出卡片；依赖升级循环；**issue/需求→Agent 实现→验证→交付链**（vibe coding 主场景，WP-15） | cron；git push 脚本 POST；CI Webhook | `npm run typecheck`、`npm test`、`npm run build`、audit 脚本 | 发版门禁清单已内化（AGENTS.md 工作约定）；交付链可复用 autoloop delivery 思想 |
| **探索类** | 实验班次（新技术试跑）；情报雷达（源→Agent 提炼→岛资讯/便签） | HTTP/轮询/cron | 按实验自带脚本 | 探索规则建议默认 L1 信任 + `tell:needed`（低成本不打扰） |
| **日常管理** | 每日早报→岛待办/通知；收件箱分诊；会议/日程联动 | cron（上游 recipes 有早报/分诊） | 通常无需命令验证 | 与岛待办/复盘天然联动（activityLog 已接） |
| **贯穿：飞书** | **事件源+移动审批双通道**（已拍板） | 飞书消息→事件（上游 lark 通道/来源）；卡片发飞书 | — | 桌面岛仍是第一拍板面；启用拍板前必须配 answerers（空名单=任何人可批，横幅警示）；by 进裁决日志 |
| **贯穿：MCP 工具层** | MATLAB/Simulink MCP=全量 MBD 自动化；Polarion MCP=各项目需求拉取——**手已齐，缺触发与监督** | — | — | WP-14 矩阵 + requiredTools 绑定（§5） |

**自由度总原则（三层递进，真实环境不可穷举）**：
- **L1 模板**：常用链路预填好（WP-15），想到了就直接用；
- **L2 向导**：想法在模板之外 → 链路向导（WP-16）按"何时触发→谁干→在哪干→干什么→之后呢"五步把**任意任务**配成链路，事件怎么接/规则怎么分配全程可见可预演；
- **L3 裸 JSON**：向导覆盖不到的 → 「JSON 校对」直接编辑，官方 check 兜底。
任何表单旁永远有 JSON 兜底——表单是糖，JSON 是真相；向导是路，不是墙。全量字段盘点见 §6.5。

---

## 4. 类型契约（全部追加到 `src/shared/protocol.ts`）

```ts
// ===== WP-2 岛侧验证门 =====
export interface SuperVerifyConfig {
  enabled: boolean
  /** 退出码全 0 视为 pass；空数组 = 只做 git 证据不做命令验证 */
  commands: string[]
  /** 单条命令超时，默认 120000 */
  timeoutMs?: number
}
export interface SuperVerifyResult {
  state: 'pass' | 'fail' | 'skip'
  /** skip 原因：cwd 非 git / 无配置 / cwd 不存在 */
  reason?: string
  commands?: { command: string; exitCode: number; ms: number; outputTail?: string }[]
  git: {
    used: boolean
    /** started 时的 HEAD（岛在 fact 到达时抓取）；非 git 为 null */
    from?: string | null
    to?: string | null
    /** 结束时 worktree 未提交改动（复用 ChangeSummary.paths 形状） */
    worktree?: { files: number; added: number; removed: number; paths: { path: string; status: string }[] }
    committed?: { files: number; added: number; removed: number }
  }
  ms: number
}

// ===== WP-4 全局暂停 / 预算 =====
export interface SuperFreeze {
  frozen: boolean
  /** 冻结时被逐条 pause 的规则名（恢复时逐条 resume） */
  rules: string[]
  since: number
  source: 'manual' | 'budget'
  reason?: string
}
export interface SuperBudget {
  enabled: boolean
  dailyTokens?: number
  dailyCostUsd?: number
  weekTokens?: number
  weekCostUsd?: number
  /** 只读：最近一次熔断（岛端记录，恢复后清空） */
  tripped?: { at: number; kind: 'tokens' | 'cost'; window: 'today' | 'week'; value: number; rules: string[] }
}

// ===== WP-5 裁决日志 =====
export interface SuperDecisionRecord {
  at: number
  provider: string
  rule: string
  lane?: string | null
  cardId: number
  action: 'answer' | 'resolve'
  choice?: number
  choiceText?: string
  text?: string
  /** 卡片创建到裁决的毫秒数（注意力指标） */
  latencyMs?: number
}

// ===== WP-6 信任阶梯 =====
export type TrustLevel = 'shadow' | 'suggest' | 'bounded' | 'auto'
export interface SuperTrustEntry {
  provider: string
  rule: string
  level: TrustLevel
  since: number
  /** 晋升/降级依据（进裁决日志与 why） */
  reason: string
}
export interface SuperTrustPlan {
  /** 影子 agent id（如 claude→claude.island-shadow）；不存在则待创建 */
  shadowAgentId: string
  /** 应用本计划要改写的 rules.json 变更摘要（给人确认用） */
  changes: string[]
}

// ===== WP-7 健康分 =====
export interface SuperRuleHealth {
  grade: 'A' | 'B' | 'C' | 'D'
  successRate14d: number      // 0..1（done / 全部终态）
  retryRate14d: number        // 0..1
  askPerOutcome: number       // 平均每终态轮次的 ask 卡数（注意力成本）
  costPerAccepted14d?: number // 签收轮次的平均美元成本（无签收数据为 undefined）
  verifyPassRate?: number     // 有验证门的规则才有
  daysSinceLastSuccess: number | null
  /** 触发文案：装死/吵闹/烧钱/验证差（0..n 条） */
  flags: string[]
}

// ===== WP-13：SuperRule 挂岛侧陪伴设置（与 hub 数据合并下发） =====
// SuperRule 增加可选字段：
//   island?: SuperRuleIslandSettings | null
//   agentAccess?: string | null   // rules.agents[rule.to].access（知情同意卡用）

// ===== WP-8 黑匣子查询 =====
export interface SuperFactQuery {
  types?: string[]
  rule?: string
  limit?: number   // 默认 100
}

// ===== WP-13 岛侧规则陪伴设置（island-only，不进 rules.json）=====
export interface SuperRuleIslandSettings {
  /** 超过此时长且产物无更新 → 标注「疑似卡住」（不自动停，人决定） */
  expectedMinutes?: number
  /** 产物心跳：相对 cwd 的文件路径，任一 mtime 更新 = 在动 */
  watchFiles?: string[]
}
```

`IslandBridgeApi` 追加（命名沿用现有 kebab-case 风格）：

```ts
// WP-2
superVerifyGet: (rule: string) => Promise<SuperVerifyConfig>
superVerifySet: (rule: string, cfg: SuperVerifyConfig) => Promise<{ ok: boolean; error?: string }>
superEvidence: (provider: string, runId: number) => Promise<{ ok: boolean; evidence?: SuperVerifyResult; error?: string }>
// WP-4
superFreeze: () => Promise<SuperFreeze>
superFreezeSet: (frozen: boolean, reason?: string) => Promise<{ ok: boolean; error?: string }>
superBudgetGet: () => Promise<SuperBudget>
superBudgetSet: (b: SuperBudget) => Promise<{ ok: boolean }>
// WP-5
superDecisions: (rule?: string, limit?: number) => Promise<{ ok: boolean; items?: SuperDecisionRecord[] }>
superMemoryWrite: (rule: string) => Promise<{ ok: boolean; skillPath?: string; preview?: string; error?: string }>
// WP-6
superTrustGet: (rule: string) => Promise<SuperTrustEntry | null>
superTrustSet: (provider: string, rule: string, level: TrustLevel, opts?: { confirmed?: boolean }) => Promise<SuperTrustPlan | SuperTrustEntry>
// WP-7
superHealth: () => Promise<{ ok: boolean; items?: { rule: string; health: SuperRuleHealth }[] }>
// WP-8
superFacts: (q: SuperFactQuery) => Promise<{ ok: boolean; items?: (SuperFactPulse & { rule?: string | null; lane?: string | null; source?: string | null })[] }>
// WP-11/12 来源自由度：secrets 与事件发射
superSecretsStatus: (source: string) => Promise<{ ok: boolean; exists: boolean; tail?: string }>
superSecretsSet: (source: string, key?: string) => Promise<{ ok: boolean; generated?: string; error?: string }>   // key 缺省=岛生成随机；写 secrets.env 保留其余行
superEmitPreview: (source: string, type: string, subject?: string) => Promise<{ ok: boolean; lines?: string[]; error?: string }>   // CLI emit --dry-run
superEmitTest: (source: string, type: string, subject?: string) => Promise<{ ok: boolean; routed?: string[]; error?: string }>      // CLI emit 真发
// WP-13 规则陪伴设置（island-only）
superRuleIslandGet: (rule: string) => Promise<SuperRuleIslandSettings>
superRuleIslandSet: (rule: string, s: SuperRuleIslandSettings) => Promise<{ ok: boolean }>
```

`SuperAgentSettings` 追加：`budget?: SuperBudget`、`verifyConfigs?: Record<string, SuperVerifyConfig>`、`trust?: Record<string, TrustLevel>`（随 save-state DPAPI 落盘，主进程 save-state handler 已有 superAgent 分支，需透传新字段到 autoloop-provider/freeze/rule-health）。

---

## 5. 工作包明细

### WP-1（v0.9）性能四条落地 —— 约束 30 从"记录"变"代码" **✅ 已实现（2026-11-27）—— 隔离实例收起且开启迷你条：主进程 CPU 2.211%、GPU 进程 CPU 1.481% 单核，GPU 引擎合计 0.014%（五窗中位数）。不同量纲不作横向比较。**

| # | 落点 | 改法 | 验收 |
|---|---|---|---|
| 1 | 常驻条/卡片动画清点 | `src/renderer/index.html` + `AmbientBar.tsx` + `AgentCard`：grep 全部 `animation:`，把 `background-position`（网格）、`filter: saturate/drop-shadow`（霓虹/呼吸）、`left`（宠物）、`box-shadow`（ui-sonar）改为 transform/opacity 或"静态阴影 + opacity" | grep 结果为零命中（除 transform/opacity） |
| 2 | 收起暂停 | `App.tsx` 面板容器：`!isShown` 时加 `island-paused` class（CSS：`.island-paused *, .island-paused *::before, .island-paused *::after { animation-play-state: paused !important }`），且给 `data-solid` 面板置 `backdropFilter:'none'`（恢复时还原原值——原值来自 tokens，保存到 data 属性再还原） | 收起态用 WP-10 脚本采样：GPU < 30% 核 |
| 3 | 指针转发合并 | `setIgnoreMouseEvents` 路径的 mousemove：rAF 合并 + `clientY > 64 && !isShown` 时短路（不做 elementFromPoint） | DevTools Performance：收起态 mousemove 无每帧 JS 长任务 |
| 4 | 剪贴板指纹 | `clipboard-watch.ts`：文本直接比对字符串；图片先抽四角+中心 5 个 8×8 块的字节指纹，不变则跳过 `toDataURL` | 粘贴 2560×3040 截图后静置 10s，主进程 CPU 无周期尖峰 |

**新增脚本** `scripts/bench-ui-load.mjs`：隔离实例，按状态（收起/展开/迷你条开/关）各采样 electron 主进程 CPU%（3×2s）与 GPU 引擎计数，输出对比表。**验收基线**：收起+迷你条开 ≤ 30% 单核 GPU、≤ 8% 单核 CPU（当前实测 153% GPU 核）。此脚本纳入发版门禁。

### WP-2（v0.9）岛侧验证门 **✅ 已实现（2026-11-27）—— verify-gate.ts 双锚点三态 + 假 git 仓库用例**

**语义**：Agent 的 summary 是主张；岛在 run 生命周期两端抓 git 窗口并独立执行用户配置的验证命令，产出三态证据。

**数据流**（架构会审 P1 修正版：双锚点）：
1. run 进入 **claimed**（applyState 观察，严格早于 Agent 进程 spawn）：verify-gate 抓 `HEAD_A = git rev-parse HEAD` + `captureBaseline` 工作区基线（cwd 取规则 rules.json 的 cwd；非 git → 记 pending-skip）。`started` fact 到达时保留更早的 HEAD（双锚点取早）——worker 是先 spawn Agent 后报 started，fact 到达时 Agent 可能已动工数秒。
2. run 终态（`finish`/`cancel` fact——注意上游没有 `result`/`ask` fact 类型，见 §7-R26——或 run 消失于 active 集且 finishedAt 新鲜 ≤60s）：抓 `HEAD_B` + worktree 统计 → `committed = diff HEAD_A..HEAD_B --stat`，`worktree = captureBaseline+diffSinceBaseline` 现成实现（`git-baseline.ts:85/187`）。
3. 若配置了 commands：逐条 `spawn('powershell', ['/c', cmd])`，`[Console]::OutputEncoding='UTF-8'`（约束 6），超时 kill，收集 exitCode/ms/tail(400)。
4. 证据挂到该 runId：内存缓存 + 进 `SuperHistoryItem.evidence` + 快照推送。**同 cwd 多活跃轮**（parallel lane）共享窗口 → 证据卡标注「窗口与 N 个并行轮重叠」。
5. `fail` → 系统问题横幅追加条目；若该规则信任级为 `auto` → 触发降级流程（WP-6，含在途轮处理）。
6. **前台占用标注**：窗口内检测到同 cwd 前台会话活跃（agents-store 会话键比对）→ 证据卡标注「窗口与前台会话重叠」（WP-18 联动）。

**竞态与边界（实现必须处理）**：
- started fact 丢失（SSE 断线窗口）：HEAD_A 缺失 → committed 段 skip，只做 worktree + 验证命令；
- resume 跨轮会话：窗口重叠属预期，证据卡标注「跨轮会话，改动窗口可能与相邻轮重叠」；
- 非 git cwd / cwd 不存在：`state:'skip'`，不阻塞流程；
- 验证命令是**本机用户配置**，不是远程注入——仍禁止把任何卡片文本拼进命令。

**UI**：近况历史行尾追加验证徽章（✓/✗/灰）；点开 = 证据卡（diff 摘要 + 命令结果）。规则卡（studio 规则表单 + 循环规则行菜单）新增「验证门」编辑器（enabled + commands 多行 + timeout）+ **域预设下拉**（四套可编辑预填，选即填、填后随意改，标注「示例，按项目调整」）：
- **Simulink/MBD 回归**：`matlab -batch "results=sltest.run('<工程名>');assert(all([results.Passed]))"`、覆盖率门：`matlab -batch "c=slcoverage…;assert(c>=<阈值>)"`
- **TS/JS 门禁（vibe coding 项目）**：`npm run typecheck`、`npm test`、`npm run build`（本岛发版门禁内化）
- **C/C++**：`ctest --test-dir build -R <套件>`、`cppcheck --error-exitcode=1 <目录>`
- **CANoe/HIL**：工程退出码 + 报告判定（报告解析脚本按项目调整）
- **通用退出码**：单条命令占位
（预设只预填不锁定；与 Agents 验收台 `verificationRules.byProject` 的关系：那是"哪些命令算证据"的被动标记，此处是"主动执行并裁判"，两者独立、预设共享文案。）

**IPC/持久化**：`verifyConfigs` 存 `saveState.superAgent.verifyConfigs`（DPAPI）。HEAD_A 缓存存内存 Map（重启丢失即降级，可接受）。

**验收**：真机端到端——对「试一下」规则启用验证门（命令 `node -e "process.exit(0)"`）跑一轮 → 证据 `pass`；改命令为 `exit 1` 再跑 → `fail` + 横幅。`scripts/test-super-agent.ts` 增补：verify-gate 单元（假 cwd git 仓库：init→commit→worktree 改动→断言三态与 diff 数字）。

### WP-3（v0.9）知情同意卡 **✅ 已实现（2026-11-27）—— DecisionCard 执行画像行（access/cwd/实时改动数）**

DecisionCard 展开区顶部新增「执行画像」行：`access 档位`（来自 rules.agents[rule.to].access，studio 已读 rules.json，快照里补 `SuperRule.agentAccess`）· `cwd` · `本轮已改动 N 文件`（verify-gate 缓存，无则省略）。数据缺失逐项静默省略。纯展示，无新 IPC。

### WP-4（v0.9）全局暂停 + 预算熔断 **✅ 已实现（2026-11-27）—— freeze.ts 冻结聚合 + missing 语义 + 重试风暴 + 重启对账**

**冻结（manual）**：顶栏红色「冻结」按钮（两步确认）→ 遍历 `snap.rules` 中未暂停者逐条 `superRuleAction(pause)` → 记录 `SuperFreeze{rules,source:'manual'}` → 冻结期间：新 ask 卡不响铃不置顶（index.ts superStore 监听处检查 freeze 状态）、迷你条显示「已冻结」、AmbientBar urgent=false。恢复 = 逐条 resume（仅恢复自己 pause 的清单，不动用户手动暂停的）。

**预算熔断（budget）**：`SuperAgentSettings.budget` 随 save-state；`freeze.check()` 在每次快照后比较 `spend.today/week` vs 阈值。**missing 语义（架构会审 P1）**：上游 SPENDING 用 COALESCE 把未上报轮的 tokens/cost 恒算 0 + missing 计数——Agent 全不报 usage 时 cost 恒 0，纯 cost 阈值**永不触发**。故 check 规则：cost 阈值仅在 `missingCost===0` 时作硬熔断；`missingCost>0` 时按 tokens 判断，tokens 也 missing → 横幅「N 轮成本未上报，熔断可能失效」（不静默）。触发：同冻结流程（`source:'budget'`）+ 横幅 + `tripped` 记录 + AmbientBar 紧急态。**只 pause 不 auto-resume**；恢复必须人工。另注：`week` 是滚动 7×24h 非自然周。
**冻结持久化（架构会审 P2）**：`SuperFreeze.rules` 清单落 save-state——岛重启后与 `/v1/state` pauses 对账（pause 的 reason 写 `island-freeze` 标记辅助归因），恢复按钮不失忆。
**重试风暴短窗检测**：同一规则 10 分钟内 ≥3 次进入重试 → 横幅「规则X 重试风暴，建议暂停」（WP-7 的 14 天聚合太滞后）。比较逻辑放主进程（freeze.ts，raw-node 可载，spend 由调用方传入）。

**UI**：连接卡旁新增「预算」编辑器（4 个可选数值输入）；顶栏冻结按钮态（冻结中显示剩余清单 tooltip）。

**验收**：假中台测试——spend 超 `dailyCostUsd=0.01` → 断言全部规则收到 pause POST、横幅出现、answer 仍可发（冻结只压提醒不锁拍板）。真机：临时阈值触发一次并恢复。

### WP-5（v1.0）裁决日志 + 技能回写 **✅ 已实现（2026-11-27，待人工验收）—— decisions.jsonl 追加/分页 + 记忆文件逐条勾选（LLM 失败退化原始列表）**

- `decision-log.ts`：`append(rec)`（JSONL 追加，fs.appendFile）与 `page(rule?, limit)`。provider 的 answer/resolve 成功路径上由 index.ts 调用（拿 card.createdAt 算 latencyMs）。
- **技能回写（安全会审 P0 重设计——从"指令位"降格为"资料文件"）**：循环规则行菜单「提炼操作偏好」→ 取该规则近 30 条裁决 → `island.llmComplete` 提炼为**结构化槽位**（高频打回理由短语/偏好选项分布，≤10 条，LLM 只填槽不写自由散文；过滤第二人称祈使句与工具名）→ 预览浮层**逐条人工勾选** → 确认后写 `userData/super/memory/<rule>.md`（**context 资料文件，非 skill 指令位**；每条附来源卡片 ID 溯源）。
  - **废除 R5 的"原 skill 为空自动指过去"**：是否把记忆文件路径告知 Agent，由用户逐次显式决定——外部事件文本经 LLM 提炼后进 Agent 提示词 = 跨会话持久化注入通道，必须断链
  - 首次使用明示「提炼将把裁决文本发送至你配置的 LLM 供应商」
  - 面向 dsh/zcode/command 规则：无技能目录 → 按钮置灰提示「记忆仅存档」，spec 明示边界
  - `decisions.jsonl` 保持明文但**写死：不进任何导出 bundle**（WP-11.6）
- 全程本地；LLM 失败 → 原始裁决列表直接作为草稿（不依赖模型也能用）。
- **验收**：对「试一下」打回一次（理由含"不要删除文件"）→ 提炼 → SKILL.md 内容含该约束 → 手动把它设为规则 skill → 下一轮裁决卡展示"已应用记忆"（读文件 mtime 对比即可）。

### WP-6（v1.0）信任阶梯 **✅ 已实现（2026-11-27/28）—— 影子走 rules.save 官方链路；bounded/auto 为岛侧记录（中台无分级执行原语，面板明示）；降级速率闸+在途 stopRun；autoPromote 已实现（默认关，5 轮签收+验证 pass 连击，逐级不跨影子）**

**状态存储**：`saveState.superAgent.trust[rule]` + 每次变更追加进裁决日志（action 扩展 `'trust'`）。

**机制**：
- L0 影子（架构会审 P0 修正版——原三处写法会被官方 check 全拒）：影子 agent `<id>-island-shadow`（**连字符不带点**，ID 正则限 `[a-z][a-z0-9-]*`），**只设 `access:'read'`**（agent 字段是白名单，无 tell/channels）；`tell:'never'` 写在影子**规则副本**；`channels` 字段**省略**（空数组违反非空校验）。「零打扰」由**岛侧实现**：trust=shadow 的规则产生的 ask/notice 卡不响铃不置顶、进近况灰显（复用冻结静音路径）——askFirst 只是提示词、tell 只静默 notice，ask 卡照送，必须岛侧兜住。影子轮次有真实 token 成本（如实标注，预算熔断同样管它）。影子证据 = verify-gate 的 diff（WP-2）。
- L0→L1：**必须人工**（这是"从无害到真实执行"的跨越）：信任面板列出影子证据（N 个影子轮次 diff + 验证态）→ 用户确认 → 改写 `to` 回真 agent。
- L1→L2：默认人工；设置可开 `autoPromote`（连续 5 轮签收+验证过 → 自动升，事实+横幅告知）。
- L2→L3：仅人工。**降级**（打回/验证 fail/预算越界）自动生效，两条硬边界：① **skip 态永不降级**（非 git/cwd 缺失/命令起不来≠做错）；② 速率限制——1h 内连续 ≥2 次降级改「横幅+人工确认」（防事件文本操纵信任的降级 DoS）。**在途轮**：热载只影响 queued 轮，已 claimed 的轮以旧权限跑完——降级同时对该规则在途 runId 逐个 `stopRun`（默认 cancel，证据卡明示）。
- 应用一律走既有 `superRulesSave`（严格 JSON→官方 check→备份→原子写，§7-R3）。
- **UI**：规则行信任徽章（L0–L3 色点）+ 信任面板（当前级/证据/晋升条件清单/升级降级按钮，L0→L1 与 →L3 两步确认）。

**验收**：真机把「试一下」从 L1 走到 L0 再回 L1：rules.json 两次变更均有 .bak、check 通过、影子轮次无桌面通知、升级后真实轮次恢复卡片。

### WP-7（v1.0）规则健康分 + ROI **✅ 已实现（2026-11-27/28）—— score() 表驱动边界用例；健康组合条+问题清单；D 级恶化沿横幅已实现；周回顾 UI 已实现（data-super-weekly 折叠块，最近周桶有活动的规则）**

- `rule-health.ts`：`ingest(snapshot)` 每次快照把**终态 run**（history 新增项）聚合进 `rule-days.jsonl`（`{day, rule, done, nothing, cancelled, retries, asks, tokens, cost, accepted}`——`accepted` 来自裁决日志 answer 且 choiceText 非推荐项的次数取反？简化：answer 即 accepted、resolve(无需决定)=nothing、打回(带 text 的 answer)=rejected）。
- 数据权威源（架构会审 P1 修正）：`finish` fact 的 changes 行（含 attempts/usage）优先；**accepted/打回的权威判定用 applyState 观察 `recentCards` 状态迁移**（decided/closed 带 by）——岛内 IPC 仅补 latencyMs；CLI/飞书通道的拍板经 recentCards 同样入账（否则系统性低估）
- 评分（纯函数 `score(days, decisions)`，单测直测）：
  successRate14d = done/(done+nothing+cancelled)；retryRate = retries/(done+…)；askPerOutcome = asks/max(1,done)；costPerAccepted = Σcost(accepted)/count(accepted)；verifyPassRate（WP-2 有数据才有）。
  grade：A=success≥0.9 且 verify≥0.95；B=success≥0.7；C=success≥0.4 或 flags≥1；D=其余。flags：`7 天无成功`、`重试率>0.3`、`每产出打断>0.8`、`验证失败>0`、`单轮成本>$0.5 且签收率<0.5`。**D 级横幅只在 A/B/C→D 恶化沿响一次**（状态不是事件），持续状态走近况组合条。
  **周粒度回顾**（场景会审 P1）：按周分桶聚合（每规则周 ROI、签收/打回数、TopN 打回理由短语——数据源裁决日志），与岛复盘联动。
- UI：规则行右侧健康徽章（A–D + tooltip 明细）；**健康组合条放「规则」分段头**（回答"现在健康吗"，放历史段发现率低）；点 D 列出问题清单。
- **验收**：`scripts/test-super-agent.ts` 增补 score() 表驱动用例（边界：全 nothing、零成本多签收、verify fail）；真机 demo fixture 造一条 D 规则出横幅。

### WP-8（v1.0）事实黑匣子 **✅ 已实现（2026-11-27，待人工验收）—— 环形 2000 去重 + superFacts 过滤 + 近况「日志」子分段（每页 8 + 加载更多）**

- `fact-journal.ts`：provider 每次 fact 到达时 `push({seq,type,at,rule,lane,source})`，环形上限 2000（**例外于约束 28 的 12——查询数据不是动画**，纯内存无渲染成本）。
- `superFacts(q)`：内存过滤（types/rule）+ 倒序取 limit。
- **上游 fact.type 权威对照表**（架构会审 P0 修正：终态是 `finish`/`cancel`，不存在 `result`/`ask`）——HANDLERS 输入类型全集：`ingest / rules / rulesError / key / removeKey / heartbeat / channelSeen / started / cancel / finish / ask / tell / createCard / resolve / delivered / failed / tick`；管道 FACT_STAGE 映射同步此表
- UI：「近况」内子分段（轮次 / 复查 / **日志**）：日志视图 = 类型 chips 过滤 + 表格（seq/时间/类型/规则，**每页 8 条+加载更多**，limit 是单次 IPC 上限）+ 行点击跳 why。空态说明"仅记录岛在线期间的事实，历史用上方轮次+why"。
- **验收**：demo provider 下过滤 `type=ask` 只剩卡片事实；真机跑一轮后能按 rule 过滤出完整链条 started→result。

### WP-9（v1.0）规则链 DAG + 断链/hops **✅ 已实现（2026-11-27/28）—— layoutRuleGraph 纯函数 + SVG 直线 + 断链列表；hops 熔断启发式已实现（匹配上游固定系统通知签名「超过 8 层」，显式注释为非任意文本解析，注入不变式例外已说明）**

- studio「规则 / 回路」顶部加「链路图」折叠区：SVG 三列布局（sources | rules | emits 目标），静态直线连线（stroke 用 `semBg(accent(),0.5)`，无动画）。布局纯函数（`logic/rule-graph.ts`，可单测：节点去重/坐标/断链列表）。
- **断链检测**：`rule.emits` 指向的 (source,types) 无任何规则 `when` 匹配 → 系统问题横幅「闭环断链：规则X 发出的 Y 事件无人接手」。
- **hops 熔断**：/v1/state 无熔断列表（已核实）——检测途径：open 卡片与横幅文案含「超过 8 层」特征（autoloop 熔断会发通知卡片）→ 横幅「事件链熔断」。spec 如实标注：这是启发式，上游若加结构化字段再升级。
- **验收**：`scripts/test-super-agent.ts` 造 fixture（两规则链 + 一条断链）断言连线与断链输出；真机 demo 目检。

### WP-10（v1.1 预留，本期只做 schema）

`SuperAgentSettings.providers?: Array<{id,label,url,key,pollMs}>` 类型与读取兼容（单值字段优先、数组存在则聚合 N 个 AutoloopProvider 实例）。UI 与多实例装配放 v1.1，**本期不实现**，防止半成品。

### WP-11（v0.9）Studio 深化——配置自由度拉满 **✅ 已实现（2026-11-27，M2 待人工验收）**

隔离 Studio 实测：核对模拟 Webhook 验签、R2023b 回归模板和串行组、别处任务、Profile 文件往返、备份及 L1 重置。裸规则只替换规则草稿；Profile 与验证门设置都在最终保存后才生效。

原则：**hub 侧与岛侧的每一个可配字段都要有 UI 落点；表单永远配「JSON 校对」兜底**。以下为当前缺口逐项补齐：

1. **来源卡深化**：
   - 实例级**原始 JSON 编辑器**（adapter 之外的全部自定义字段，格式因 adapter 而异——不猜 schema，直接给 JSON textarea + 官方 check 兜底）
   - **Webhook 验签密钥**（架构会审 P0 改名——secrets.env 只服务 webhook adapter 验签，**不是**事件发射的来源 API 密钥）：读/写 secrets.env 的 `AGENT_AUTOLOOP_SECRET_<来源大写>`；读=仅存在与否+尾 4 位；写=按行 splice 字节级读写（不整体物化、异常脱敏不带原文）、生成随机或用户粘贴、保留其余行、岛首建时继承目录 ACL。UI 明示「改后需重启中台」+ 指引。**真正的发射凭据走 `key new source`（WP-12）**
2. **elsewhere 编辑**：studio 新 nav 项「别处任务」——增删改 `elsewhere[]`（name/source/to/cron/where/model/effort/cwd/skill/prompt 全字段，带 cwd 的任务可回问——回问卡片已天然进拍板流）
3. **新建规则向导（域模板）**：五套可编辑预填——**Simulink/MBD 回归**（cron + matlab 命令 + MATLAB 组串行 + 验证门预设联动）、**Web 发版门禁**（cron 三连命令）、**告警分诊**（source+types+skill）、**网站巡检**、**空白自定义**。模板只填 rules.json 合法字段
4. **cron 人话预览**：编辑 cron 时实时显示两行——hub 的 `every/next`（保存后回读）/ 岛端内置 5 段 cron 描述器（纯函数 `logic/cron-desc.ts`，支持 `* / , -`，复杂表达式显示原文并标注「以中台解析为准」）
5. **组串行一键预设**：多选规则 → 「MATLAB 许可证串行」按钮 = 统一设 `group:"matlab"`（同组一次一轮，autoloop 原生语义）——解决许可证争用这一领域真问题
6. **Profile 导出/导入**：一键导出 bundle JSON（rules.json + verifyConfigs/trust/ruleSettings/budget；**裁决日志明确不进 bundle**）；导入走 check+备份 + 统一审查闸（约束 9）+ **trust 一律重置 L1**（防分享包静默全自动化——安全会审 P1）
7. **在 git 中管理配置**：连接卡提示「rules.json 可纳入版本管理」+「打开目录」已有

**验收**：不离开 studio 完成——建一个带 Webhook 密钥的 GitHub 来源 + 一条 Simulink 回归规则（组串行+验证门预设）+ 一条 elsewhere 任务 + 导出再导入；全程 JSON 校对面板与表单双向一致。

### WP-12（v0.9）事件发射一体化（你的工具=事件源） **✅ 已实现（2026-11-27，M2 待人工验收）**

实现说明：生成密钥使用官方 `key new source`；测试发送使用同一 `/v1/events` 的 HTTP JSON 接口，Bearer 不进命令行。R2023b 在隔离临时中台实际执行生成的 `webwrite` 片段，确认了路由、SSE 和排队轮次，不启动 worker。

autoloop 的事件入口之一是 `POST /v1/events`（来源密钥）与 CLI `agent-autoloop emit <类型> [--dry-run] --key <来源密钥>`（均已核实，dry-run=只预演派给谁不连中台）。岛把它做成你所有脚本/仿真/CI 的一等出口：

1. **发射片段生成器**（来源卡按钮，四语言）：**默认环境变量占位**（防密钥进 git）；实值模式需二次点击 + 红色警示「此文本含密钥，勿提交仓库/聊天」+ 来源卡「轮换密钥」按钮：MATLAB（`webwrite`）/ Python（requests）/ PowerShell（Invoke-RestMethod）/ curl。用户的 MATLAB 回归脚本、Simulink 测试脚本失败处粘一行即接入
2. **预演与测试**（架构会审 P0 修正：secrets.env 是验签秘密不是 API 密钥）：来源 API 密钥由岛 spawn `key new source <名>` 生成并**捕获一次性展示**（存 DPAPI）；「预演派发」= 岛端只读路由模拟（读 rules.json 按 typeMatches 语义模拟 matched/paused/routed——CLI dry-run 仅支持 local 来源，作交叉验证）；「发送测试事件」= CLI `emit --key <来源密钥>`（密钥经 DPAPI 传参，禁止进日志）
3. **事件源预设模板**（新建来源向导）：**本机 HTTP（万能触发口——任何能 curl/webwrite/requests 的东西都能触发循环，这是"从任何地方触发"的最终保证）**/ GitHub / GitLab / **目录轮询**（cron 规则+轮询脚本模板：diff 目录新文件→emit，零 Agent 成本）/ **MATLAB Super Agents**（webwrite 片段直接预填）/ 自定义 JSON
4. **「预设 × 自由」双轨原则**（用户明确要求）：一切模板/预设只是**预填**，永不锁定——未覆盖的场景必须能从零自由创建：studio 全字段表单 → 原始 JSON → 任意 HTTP 源 → 任意验证命令 → elsewhere 外部任务，五级逃生口全部常开
5. **排错回路**：`/v1/state` 的 `unrouted`（无规则接的事件）进系统问题横幅「N 条事件无人接手」+ 点击跳 rules 分组

**验收**：MATLAB 里 `webwrite` 一条 `sim.fail` 事件 → 岛管道「来源」节点闪 + 规则拓扑对应行亮 + run 建立；`--dry-run` 预演与真实路由一致。

### WP-13（v1.0）长任务陪伴（领域针对性：30 分钟级仿真） **✅ 已实现（2026-11-27/28）—— watch.ts 30s stat 心跳三态 + watchLine 卡面文案 + 陪伴面板；完成提醒已实现（复用循环卡提醒路径；AmbientBar urgent 有意不占——urgent 只留给可决策项）**

热管理仿真的真痛点不是"转起来了"而是"还在不在动"。岛侧每规则陪伴设置（island-only，不进 rules.json）：

```
// protocol.ts 追加
export interface SuperRuleIslandSettings {
  /** 超过此时长且产物无更新 → 状态标注「疑似卡住」（不自动停，人决定） */
  expectedMinutes?: number
  /** 产物监视：这些相对路径（如 results/*.mat）任一 mtime 更新 = 心跳 */
  watchFiles?: string[]
}
// IslandBridgeApi 追加
superRuleIslandGet: (rule: string) => Promise<SuperRuleIslandSettings>
superRuleIslandSet: (rule: string, s: SuperRuleIslandSettings) => Promise<{ ok: boolean }>
```

- 存 `saveState.superAgent.ruleSettings[`${provider}:${rule}`]`；规则行菜单「陪伴设置」编辑
- **完成提醒**（场景会审 P1）：启用陪伴的规则 run 终态 → 岛响铃/toast/AmbientBar urgent（可配静默时段）——"防卡"之外补"完工即知"
- 心跳引擎（island main，`super/watch.ts`）：仅对 **claimed 且岛可见**的轮次，每 30s 对 watchFiles 逐个 `stat` mtime（UNC/网络盘 fs.watch 不可靠——**用轮询 stat 不用 fs.watch**，性能红线内：N 文件 × claimed 轮次，通常 ≤10 个 stat/30s）；work 卡与管道 chip 显示「产物 3 分钟前仍在更新」/「疑似卡住（超预期 N 分钟，最后更新 M 分钟前）」
- 验收：真机跑一个 `timeout 600` 假轮次 + watchFiles 指向其日志文件 → 心跳文案正确切换两次；**完成事件触发提醒**另测
- mbd 领域包预填典型 watchFiles（`results/*.mat`）+ 可选增强：UIA 探测 MATLAB 模态弹窗标题 →「疑似卡住」细化为「疑似弹窗阻塞（许可证/对话框）」

---

### WP-14（v1.0）工具能力矩阵——把「散」连成一张图 **✅ 已实现（2026-11-27/28）—— 只读扫描 + 矩阵两步人工标注；requiredTools 绑定横幅已实现（矩阵缺失/无该列不猜、拉取失败不报）**

**问题**：Polarion/MATLAB/Simulink/飞书已可与 Agent 对接（MCP），但各 Agent CLI 各自配置，无统一视图；规则也无法表达"这条活需要哪些工具"。

**设计（best-effort 扫描 + 人工标注，岛永不代改 Agent 的 MCP 配置）**：
1. **只读扫描**已知位置：Claude Code `~/.claude.json`（user/project 级 mcpServers）、autoloop agents 的 `use/command`（含 **zcode 内置插件**——已核实 plugins/ 目录）；ZCode/DSH/Codex Cloud/MATLAB Super Agents 的 MCP 配置位置各异 → 扫描不到的走**人工标注**
2. **矩阵视图**（studio 新 nav「工具矩阵」）：行=Agent（Codex / Claude Code / ZCode / DSH / MATLAB Super Agents / Codex Cloud），列=工具族（**MATLAB MCP、Simulink MCP、Polarion MCP、飞书**…），格=✓/✗/未扫描；MATLAB MCP 列备注「全量 MBD 自动化：看模型/自动建模/批量处理/写需求/写测试模型」；ZCode 行备注「autoloop 内置 zcode 插件原生驱动」
3. **requiredTools 绑定**：规则岛侧设置 `requiredTools: string[]`——不满足 → 系统问题横幅「规则X 需要 Polarion，但其 Agent 未配置该 MCP」
4. **Codex Cloud 定位**：本地不可驱动 → autoloop `elsewhere` 条目（外部托管任务，可 tell/回问），岛正常收录

```ts
// protocol 追加
export interface SuperCapabilityMatrix { agents: { id: string; label: string; tools: { name: string; source: 'scan' | 'manual'; ok: boolean }[] }[] }
// IslandBridgeApi 追加
superCapabilities: () => Promise<{ ok: boolean; matrix?: SuperCapabilityMatrix }>
// SuperRuleIslandSettings 追加
requiredTools?: string[]
```

**验收**：矩阵收录 ≥4 个 Agent；给规则标 `requiredTools=['polarion']` 而 Agent 未配 → 横幅出现。

### WP-15（v1.0）领域链模板（三分类覆盖；向导一键预填，亦可作空白起点） **✅ 已实现（2026-11-27/28）—— 10 链路模板数据化进 common/mbd/web-ts 三包；夜间静默（22:00–08:00 跨午夜，ask 只入队不响铃）+ 晨间战报已实现（默认关，fail-open）**

| 模板 | 链路 | 组成 |
|---|---|---|
| **Polarion 需求变更雷达**（研发） | 需求变更 → Agent 经 **Polarion MCP** 拉取变更详情（各项目需求拉取已打通）→ 影响分析 → 卡片 | cron 轮询规则（agent+MCP）+ emit 事件；无需 Webhook |
| **模型回归守夜**（研发） | 定时/模型变更 → R2023b 回归 → verify 门 → 失败出卡 | cron + MATLAB 组串行 + WP-2 预设 |
| **Vibe Coding 交付链**（研发/工具） | issue/需求 → Agent 实现 → typecheck/test/build → 人工签收 | 规则 + WP-2 TS/JS 预设；与 autoloop delivery 思想衔接 |
| **每日简报→岛**（日常管理） | cron 早报 Agent → 岛待办/通知（activityLog 已接） | 上游 recipes 早报 + 岛联动（已有） |
| **收件箱/日程分诊**（日常管理） | 日历/邮件事件 → Agent 分诊 → 岛待办/卡片 | 上游收件箱 recipe + 岛日历联动 |
| **实验班次**（探索） | 手动触发 → Agent 试跑新技术（access=read）→ 结论沉淀便签 | 低打扰档一键开关：L1 信任 + tell:needed + 免响铃 |
| **情报雷达**（探索） | RSS/资讯源 → Agent 提炼 → 岛资讯/便签 | 与资讯分区联动（feedSources 已有） |
| **CANoe/HIL 台架循环**（研发） | 台架在另一台机器 → HIL 测试完成/失败 → HTTP 事件 → Agent 分析报告 | 跨机 HTTP 事件源（WP-12 万能源）+ CANoe 验证预设（WP-2） |

**飞书双通道（用户拍板：事件源+移动审批）**：前置已成立（lark-cli ✅ + feishu 插件 ✅）——通道=卡片发飞书（不在电脑前也能批）；来源=飞书采集 recipe（消息→事件）。岛引导文案同步：桌面岛仍是第一拍板面，飞书回答同样进裁决日志（by 记录通道身份）。**启用飞书拍板前必须配 answerers**（空名单=该通道任何人可批，横幅警示）。
**夜间节奏（场景会审 P1）**：守夜模板默认配「夜间静默」（22:00–08:00 ask 卡只入队不响铃，晨间 8 点出「昨夜战报」汇总：N 轮/M 挂/K 卡待裁决/花费/验证结果——与每日简报共享晨报环节）。

**验收**：向导一键生成上表任一链路的合法草稿（check 通过）；飞书通道配置后卡片可发飞书且回答回流。

### WP-16（v0.9）链路向导（Chain Composer）——任意任务 → 一条循环链路 **✅ 已实现（2026-11-27，待人工体验验收）**

`npm run audit:super-chain -- --both` 已验证空配置建链、第 3 步退出续写、坏 JSON 恢复、字段定位、五步与 JSON 往返、备份读回和未路由入口。新来源可在向导里登记，生成凭据推迟到保存后单独确认，取消草稿不会留下孤立密钥。隔离试跑只生成演示回执；自动化不替代「首次使用 30 分钟内跑通」的人体验收。

**问题**（用户原话要义）：真实的工程/研发/个人探索环境不可穷举——"我想做什么任务，它就能让我配置出相应的循环链路：事件怎么接、事件来了规则怎么分配调用，必须按需可配"。字段级自由（WP-11）≠ 体验级自由：用户脑中是**任务**，不是 entities 表单。

**设计：任务优先的五步向导**（每步可跳过/后补，任何一步可切「JSON 校对」看原文继续编辑）：

| 步 | 问用户的话 | 覆盖的配置 |
|---|---|---|
| ① 什么时候触发？ | 定时（cron 人话+下次预览）/ **某来源的事件**（选现有，或**现场新建 HTTP 来源并一键生成密钥**）/ 仅手动 | when{cron} 或 when{source,types} |
| ② 谁来干？ | 选现有 Agent / 现场新建（含 command 逐参数） | to（+agents 新增） |
| ③ 在哪干？ | cwd 下拉（最近项目/仓库 + 手输） | cwd |
| ④ 干什么？ | skill 选已有 / 写 prompt / 两者 | skill、prompt |
| ⑤ 之后呢？ | 汇报口径 tell + 通道 / **验证门开关+命令** / resume / parallel / emits 允许发什么 / later 复查提示 | tell、channels、resume、parallel、emits + 岛侧 verifyConfigs |

**五个入口**（同一个向导，不同起点）：
1. 空白新建（studio 顶栏「新建链路」）
2. 域模板（WP-15 四链路=向导的预填档）
3. 克隆现有规则（进向导并预填）
4. **从未路由事件出发**：unrouted 列表行按钮「建规则接住它」→ source/types 已预填
5. 粘贴 JSON

**关键机制**：
- **草稿岛端持久化**（userData/super/drafts.json）：真实环境充满中断——向导写一半关岛、切分区，回来不丢；草稿与 rules.json 无关，**保存失败也不丢编辑内容**
- **原子成链**：向导可能同时新增 source+agent+rule——rules.json 本就是单文件，一份草稿经既有 save 链路（check→备份→原子替换）**一次成型**，不存在"建了来源忘了规则"的中间态
- **闭环试跑**：保存成功后直达「试跑一轮」（run）/「发测试事件」（WP-12 预演+真发）——配完立刻看见它转
- 分配可见性：`emit --dry-run` 预演"这条事件会派给谁"内嵌在向导第①步（选事件触发时实时预演匹配结果）

**验收**：口头任务「每天早上让 Agent 检查仓库 X 并出卡片」→ 五步生成 check 通过的完整链路（含新来源）→ 试跑成功；向导中途关闭重开草稿还在；unrouted 事件一键建规则接住它。
**体验验收（产品会审 P1）**：① check 失败时**自动定位到对应步与字段并高亮**（JSON path → 步骤映射；无法映射时展示原文+「打开 JSON」直达出错行）；② 未完成草稿时 studio 顶部出「继续上次链路（进行到第 N 步）」；③ 「JSON 改完切回向导，五步字段同步」用例；④ 零规则空态直接给三张模板卡+「新建链路」（**新装 30 分钟内不查文档跑通首链**进 v0.9 门禁）。

### WP-17（v0.9）统一「需要你」决策队列（§F.4 信息架构终态） **✅ 已实现（2026-11-27）—— decisionQueue.ts 宪法排序 + DecisionQueueBar + 通知预算 5 分钟合并窗**

**设计**（纯渲染层合流，无新 IPC）：
- **队列只收可决策类**（产品会审 P0）：危险审批 > 计划审阅 > 循环 ask（老龄优先）> 等待回复。**循环 notice（无需决定）不进队列、不进计数**，留在循环分区原位灰显——「需要你 N」的数字一旦混入无需决定项，全岛唯一入口的信任即失
- **队列条封顶 3–5 行 +「还有 N 条·展开」**；行内**只放「查看」**（跨分区点击先切分区再滚动聚焦+短暂高亮）——循环 ask 的选项动作留在 DecisionCard 上，防脱离正文误拍；前台 Y/N 行内保留
- **跨类老化上浮**：ask 挂起 >60 分钟（可配）提升到计划审阅之前，行上显示该卡已阻塞的轮次数，并最多补提醒一次
- **通知预算**：同类事件 5 分钟合并窗（响铃至多 1 次，后续由队列条计数吸收）；「非冻结期日均打扰次数」进 WP-17 验收
- AmbientBar「需要你」计数改为读队列长度（语义不变）；同类积压 ≥5 时提示「批量处理或冻结来源」

**验收**：同时注入前台审批 + 循环 ask → 队列条合并计数、只含可决策类、排序符合宪法；notice 不进队列；通知合并窗生效；队列清空后条消失（安静原则）。

### WP-18（v1.0）前后台工作面冲突感知（场景会审 P0——vibe coding 最大盲区） **✅ 已实现（2026-11-27/28）—— 同仓并行 chip（规则行+work 行）+ 证据卡重叠标注；hooks 双审批 spike 完成（可行）：AGENT_AUTOLOOP_RUN 标记透传 + AgentsTab「循环拉起」徽章，审批策略取舍留产品决策**

**问题**：前台 Claude Code/Codex 会话（hooks 监控）与后台循环规则可同时对同一仓库动手。spec 只合流了决策面（WP-17 队列），工作面三重风险未覆盖：① 验证门窗口把前台提交混进后台轮次证据（可证性失真）；② 后台拉起的 claude 同样触发全局 hooks → 同一动作可能前台等岛审批、后台等 askFirst，双审批/死等；③ 无「该仓库正被前台占用」提示。

**设计（复用 agents-store 会话键与规则 cwd 比对，纯岛端）**：
1. **占用感知**：任一 claimed 轮的规则 cwd 与活跃前台会话 cwd 同仓（路径归一化比对）→ 该轮次 chip 与证据卡标注「与前台会话并行」
2. **证据污染标注**：WP-2 窗口内检测到前台会话提交 → 证据卡标「窗口与前台会话重叠」（已入 WP-2 数据流第 6 条）
3. **hooks 双审批评估**（spike 后回填本节）：autoloop 拉起 Agent 时注入跳过标记使 hooks 转发脚本对该轮 fail-open 的可行性——实现 Agent 先验证 hook-installer 合并式安装的兼容性 **✅ spike 完成（2026-11-28，只读源码实探）：worker 已向直接子进程注入 `AGENT_AUTOLOOP_RUN=<runId>`（嵌套会话不继承）→ 零上游改动可行；标记透传 + AgentsTab「循环拉起」徽章已实现，审批策略取舍留产品决策**
4. 供应商无改动：纯岛端感知与标注

**验收**：同仓库前台会话 + 后台规则并行 → 证据卡出现「与前台会话重叠」标注；后台轮次不出现前台审批卡（或 spike 结论给出替代方案）。

### WP-19（v1.0）领域包体系落地（§F.5 的交付 WP，战略拍板之一） **✅ 已实现（2026-11-27，待人工验收）—— mbd/web-ts/common 三内置包 + userData/domains 覆盖 + 装卸持久 + Studio 三处消费读包（预设/模板/陪伴）**

**交付物**：
1. `SuperDomainPack` 注册表（§F.5 类型）：内置 `mbd`（R2023b 回归/覆盖率/CANoe 验证预设 + 回归守夜/需求雷达链路模板 + MATLAB webwrite 发射片段 + watchFiles 预填）与 `web-ts`（TS/JS 门禁 + 交付链模板）两包，随资源分发 `resources/domain-packs/*.json`
2. **统一审查闸公共函数**（约束 9 的实现载体）：可执行内容摘要 + 两步确认，供领域包导入/Profile 导入/粘贴 JSON 三口共用
3. studio 消费：向导模板下拉、验证编辑器预设、发射片段——**全部读包注册表，删除硬编码预设**（§F.5 要求）
4. 用户包：`userData/domains/*.json` 可装卸；导出 bundle 含包引用
5. 通用包承载日常管理/探索模板（WP-15 新增收件箱/实验班次模板入 `common` 包）

**验收**：删除内置包文件 → 向导模板下拉为空但功能可用；导入第三方包 → 审查闸拦截列命令清单；mbd 包 watchFiles 预填进陪伴设置。

## 6. 发布切分

| 版本 | 工作包 | 主题 | 附加门禁 |
|---|---|---|---|
| **v0.9.0** | WP-1、WP-2、WP-3、WP-4、WP-17（可信线） | 性能四条 · 验证门 · 知情同意 · 冻结/预算熔断 · 统一决策队列 | `bench-ui-load.mjs` 达标；test-super-agent 增 verify/freeze 用例 |
| **v0.9.5** | WP-11、WP-12、WP-16（自由度线） | Studio 深化 · 事件发射 · 链路向导 | secrets/emit-dry-run/审查闸用例；向导 E2E：口头任务→五步成链→试跑；新装 30 分钟跑通首链 |
| **v1.0.0** | WP-5、WP-6、WP-7、WP-8、WP-9、**WP-13、WP-14、WP-15、WP-18、WP-19** | 进化 + 陪伴 + 工作面冲突感知 + 领域包落地（裁决记忆/信任阶梯/健康分/黑匣子/链 DAG/心跳/矩阵/链路模板） | test-super-agent 增 trust/memory/health/facts/graph/watch 用例；audit:contrast 照跑 |

发布流程沿用：镜像打包 → gh api 重放 → CI → 干净安装。

---

## 6.5 配置自由度盘点（全字段 → UI 落点，「自由度拉满」的验收清单）

| 配置面 | 字段/能力 | UI 落点 | 状态 |
|---|---|---|---|
| hub/rules.json | timezone · askFirst · defaultChannels | studio 全局 | ✅ 0.8.x |
| hub | sources 实例（name/adapter/**任意自定义字段**） | studio 来源卡 + 原始 JSON 编辑器 | WP-11 |
| hub | **secrets.env 来源密钥**（生成/粘贴/保留其余行） | 来源卡「密钥」 | WP-11 |
| hub | agents 全字段（name/use/command/model/effort/tier/access/worker/program/maxActive） | studio Agent 卡 | ✅ 0.8.x |
| hub | channels + answerers | studio 通道卡 | ✅ 0.8.x |
| hub | rules 全字段（when cron/types、to、cwd、skill、prompt、title、group、parallel、maxActive、resume、tell、emits、channels） | studio 规则卡 | ✅ 0.8.x |
| hub | **组串行预设**（MATLAB 许可证等稀缺资源） | 规则多选一键设 group | WP-11 |
| hub | **elsewhere[] 增删改** | studio 新 nav「别处任务」 | WP-11 |
| hub | **事件发射**（你的脚本→中台） | 来源卡发射片段生成器（MATLAB/Py/PS/curl）+ 预演/测试 | WP-12 |
| hub | rules.json 原文 + check + 备份 + 模板/克隆/改名 | JSON 校对 + 卡片操作 | ✅ 0.8.x |
| **岛侧** | 验证门（enabled/commands/timeout + 四域预设） | 规则卡「验证门」 | WP-2 |
| **岛侧** | 信任级（shadow/suggest/bounded/auto） | 信任面板 | WP-6 |
| **岛侧** | 陪伴设置（expectedMinutes/watchFiles） | 规则行「陪伴设置」 | WP-13 |
| **岛侧** | 预算熔断（4 阈值） | 「预算」编辑器 | WP-4 |
| **岛侧** | 轮询间隔 / 连接（地址/密钥/启用） | 连接卡 | ✅ 0.8.x |
| **岛侧** | 工具能力矩阵（Agent × MCP 工具族）+ requiredTools 绑定 | studio「工具矩阵」 | WP-14 |
| **岛侧** | 飞书双通道（卡片发飞书 + 飞书消息→事件） | 通道/来源卡（lark-cli 前置已核） | WP-15 |
| **万能触发** | 任意位置 → 本机 HTTP POST /v1/events（四语言片段生成器） | 来源卡「发射片段」 | WP-12 |
| **岛侧** | **链路向导**（任意任务五步成链：触发/执行/汇报/后续/试跑，草稿持久化，unrouted 一键建规则） | studio「新建链路」 | WP-16 |
| **岛侧** | **统一「需要你」决策队列**（前台+后台合流，危险审批恒置顶） | 岛顶栏/两分区队列条 | WP-17 |
| **岛侧** | **领域包**（验证预设/链路模板/发射片段数据化，可装卸可自建） | 向导/验证编辑器读包注册表 | §F.5 |
| **手动保留项**（诚实清单） | 中台服务安装/重启（计划任务）、secrets 改后重启中台、MATLAB 许可证调配、GitHub 等平台侧 Webhook 注册 | 指引文案 + 打开目录/文档 | 永久手动 |

**唯一不可配置项**：autoloop 端口变更需改 config.json 并重启服务（岛提示，不代改）。

---

## 7. 反思记录：细化中发现的冲突、遗漏与裁决（逐条）

- **R1｜事实回放的产品裁决**：`/v1/stream?after=N` 技术上支持按 seq 任意位置回放，但全量回放代价高且 fact 不含卡片正文——黑匣子=岛内环形缓冲（在线期间）+ runs 分页 + per-run why 组合；UI 空态如实说明边界。
- **R2｜验证窗口无法回溯**：`captureBaseline` 只能拍"现在"，不能回到 claimedAt。→ 裁决：改为 **HEAD_A/HEAD_B 快照法**（started fact 时抓 sha，done 时 diff 区间 + worktree），started 丢失则降级 worktree-only；resume 重叠在证据卡明示。
- **R3｜岛自动改 rules.json 与用户手改竞争**：信任阶梯/熔断都会写 rules.json。→ 裁决：所有改写**必须**走既有 `superRulesSave`（严格解析→官方 check→时间戳备份→原子替换），且写前 diff 摘要进裁决日志；写失败永不回滚半截（原子替换保证）。
- **R4｜L0→L1 不能自动**：影子→真实是风险最大跨越。→ 裁决：唯一强制人工的晋升；L1→L2 才允许配置 autoPromote（默认关）；一切降级自动。
- **R5｜技能回写目标与冲突**：skill 本体在 Agent 技能目录（已核实 `~/.claude/skills`），不是 autoloop home；规则 `skill` 字段只能存一个名字，可能已指向业务 skill。→ 裁决：写 `island-memory-<slug>` 独立文件；原 skill 为空→自动指过去；非空→只提示不自动改（避免顶掉业务 skill）。
- **R6｜影子轮次有真实成本**：L0 用 read 权限真跑，token 照花。→ 裁决：信任面板明示「影子=真实成本，仅无副作用」；预算熔断对影子同样生效；文档引导 L0 只配高价值规则。
- **R7｜健康分需要 14 天数据而 hub 只给近页**：→ 裁决：岛端 `rule-days.jsonl` 自累积（每天一条/规则，量级可忽略）；首周分数如实标「样本不足」。
- **R8｜预算触发后反复横跳**：花费超阈值→pause→花费不再涨→永远不恢复。→ 裁决：熔断只 pause、恢复仅人工，`tripped` 保留至人工清除；天然稳定。
- **R9｜冻结与用户手动暂停的冲突**：恢复时若 resume 用户本来手动暂停的规则=越权。→ 裁决：freeze 只记录**自己 pause 的清单**，恢复仅回滚自己的动作。
- **R10｜黑匣子上限 2000 与约束 28 的"环形 12"字面冲突**：12 是动画播放队列；黑匣子是查询存储、不参与渲染。→ 裁决：约束 28 补注「黑匣子例外」，动画队列仍 12。
- **R11｜验证命令的执行面**：命令在本机以用户身份执行，属用户自主配置（与快捷编排 Shell 同级信任），但必须与卡片文本隔离（约束 29② 同族）。→ 裁决：命令仅来自 settings/规则表单，任何远程文本不得成为命令；执行面=岛主进程，PowerShell UTF-8。
- **R12｜`askPerOutcome` 的 accepted 判定模糊**：answer 即认可、resolve 即无事、带自由文本的 answer 视为"有保留的认可"。→ 裁决：v1.0 三分类如上（不引入第五态），ROI 分母用 answer+resolve 终态；文档如实标注口径。
- **R13｜用户领域是本 spec 的第一输入**：整车热管理（Simulink/MBD/回归/许可证稀缺）+ 开发工具 + Web。→ 裁决：新增 §3.5 领域适配矩阵、WP-11 组串行预设、WP-12 发射片段（MATLAB/Py/PS/curl 四语言）、WP-13 产物心跳、WP-2 四域验证预设——**确定性工具当事件源与裁判，Agent 只做解释与修复**。
- **R14｜secrets.env 与 hub 生效时机**：密钥在 `secrets.env`（`AGENT_AUTOLOOP_SECRET_<大写，-→_>`，已核实 hub `server.ts:61` 读取），改后**需重启中台**。→ 裁决：岛只做 read-modify-write（保留其余行）+ 明示重启指引，不代杀服务；显示策略=只露尾 4 位。
- **R15｜测试事件的所有权链**：owner 密钥不能发事件（协议权限表），来源密钥才可。→ 裁决：预演走 CLI `emit --dry-run`（已核实存在，"只预演派给谁不连中台"），真发用 CLI `emit --key <来源密钥>`，密钥从 secrets.env 取；无密钥先走 WP-11.1 生成流程。
- **R16｜长仿真"卡没卡"不能靠 guessed 阈值**：热管理单轮 30 分钟+ 是常态。→ 裁决：不自动停；`expectedMinutes` + `watchFiles` 心跳（轮询 stat，**不用 fs.watch**——网络盘/UNC 不可靠）只产状态文案，停止永远是人的决定。
- **R17｜MATLAB 许可证争用是领域真问题**：多规则并发抢许可证会互相搞挂。→ 裁决：用 autoloop 原生 `group`（同组一次一轮）做「许可证串行」一键预设，并在 DAG 上标注组锁。
- **R18｜配置自由度的边界**：自由 ≠ 把 secrets 明文裸奔、≠ 代改服务。→ 裁决：密钥只露尾 4 位；服务重启给指引不代做；其余全部字段可达（见 §6.5 盘点表，该表即「自由度拉满」的验收清单）。
- **R19｜「Web」表述纠偏**：第三主线不是"Web 开发"而是 **Vibe Coding**（Agent 主力编码：正常开发 + 辅助/通用工具 + Agent Harness 级大工具）。→ 裁决：§0/§3.5 改用工作三分类（研发/探索/日常管理），Vibe Coding 为贯穿方式；TS/JS 门禁预设保留（验证面不变，叙事面纠正）。
- **R20｜Agent 阵容实况**：最常用=Codex / Claude Code / ZCode / DeepSeek Harness（DSH）；自研 MATLAB Super Agents 服役中。→ 裁决：**claude/codex/dsh/zcode 四个全部由 autoloop 内置插件原生驱动**（plugins/ 目录已核实）；MATLAB Super Agents=矩阵+事件源（用户拍板）；Codex Cloud=elsewhere 收录。
- **R21｜MATLAB Super Agents 不重复造**：它是用户自研 MBD Harness，岛循环在其上做监督/验证/信任/记忆（飞轮四环），编排本体留在用户系统。→ 裁决：集成形态（命令 Agent/事件源/未来 provider）列开放问题。
- **R22｜内嵌式 Harness 是刻意设计**：MATLAB Super Agents 内嵌在 MATLAB/Simulink 环境里、非独立桌面端。→ 裁决：尊重边界——岛不要求其桌面化，只做两件事：工具矩阵收录 + 给它的流程生成 webwrite 发射片段（用户拍板：矩阵+事件源）。
- **R23｜「预设 × 自由」双轨原则**（用户明确要求拉满）：常用链路内置模板（四域链路+发射片段+验证预设提前做好），但任何未覆盖场景必须能从零自由创建——五级逃生口：全字段表单/原始 JSON/任意 HTTP 源/任意验证命令/elsewhere。→ 裁决：写进 §3.5 总原则与 §6.5 验收清单；每个新 UI 评审时必须回答"逃出口还在吗"。
- **R24｜ZCode 无需适配**：autoloop 内置 zcode 插件（plugins/ 目录已核实），四大常用 Agent 全部原生驱动，工具矩阵的"接入形态待问"清零。
- **R25｜自由度的终极形态是"任务优先的配置体验"而非字段清单**（用户第二次强调：真实环境不可穷举，必须按需可配）。→ 裁决：新增 WP-16 链路向导——templates（WP-15）降级为向导的预填档；rules.json 单文件特性使"source+agent+rule 一次原子成链"天然可行；草稿持久化 + 五入口（空白/模板/克隆/unrouted 事件/粘贴 JSON）+ 配完即试跑，构成完整闭环。
- **R26｜上游无 result/ask fact**（架构会审 P0）：终态 fact 是 `finish`/`cancel`，卡片走 createCard；started fact 到达时 Agent 已动工数秒。→ 裁决：spec 附 HANDLERS 类型对照表；WP-2 双锚点改 claimed 状态抓 HEAD_A。
- **R27｜secrets.env ≠ 事件发射凭据**（架构会审 P0）：前者是 webhook adapter 验签秘密，`POST /v1/events`/`emit` 校验 keys 库来源密钥（`key new source` 生成、一次性打印）。→ 裁决：拆两条凭据链，secrets 管理改名「Webhook 验签密钥」仅对 adapter 来源；发射密钥岛 spawn 捕获存 DPAPI。
- **R28｜影子 agent 三处写法会被 check 全拒**（架构会审 P0）：点号 ID/agent 白名单无 tell/channels/channels 空数组违规。→ 裁决：影子 agent 只设 access=read（连字符 id），tell:never 进影子规则，channels 省略；「零打扰」岛侧兜住（trust=shadow 卡静音）。
- **R29｜预算熔断 missing 漏洞**（架构会审 P1）：COALESCE 使未上报轮 cost 恒 0，纯 cost 阈值永不触发。→ 裁决：missingCost>0 时按 tokens 判断或横幅明示失效，不静默。
- **R30｜前后台工作面冲突**（场景会审 P0）：前台会话与后台循环同仓库并发——证据混入 + hooks 双审批。→ 裁决：WP-18 占用感知+证据标注；hooks 豁免先 spike 后回填。
- **R31｜统一队列混入 notice**（产品会审 P0）：tell 规则每轮产 notice，「需要你 N」混入无需决定项会最先失去信任。→ 裁决：队列只收可决策类（约束 11）；通知预算（5 分钟合并窗）+ 队列条封顶 + 行内只查看。
- **R32｜可执行内容三口同闸**（安全会审 P0）：领域包/Profile/粘贴 JSON 都能把第三方 JSON 变成可执行命令。→ 裁决：约束 9 统一审查闸公共函数；Profile 导入 trust 重置 L1。
- **R33｜技能回写=跨会话注入通道**（安全会审 P0）：外部事件文本经 LLM 提炼持久写进 Agent 提示词位且自动接线。→ 裁决：降格 context 资料文件（约束 10），废除自动指 skill；LLM 只填结构化槽位+逐条勾选+溯源。

---

## 8. 环境支持确认表

| 能力 | 依赖 | 状态 |
|---|---|---|
| 全部 /v1 调用与动作 | hub 3350 + owner key | ✅ 已通 |
| 信任阶梯写 rules.json | studio 的 save 链路（check/备份） | ✅ 已通 |
| 影子 agent | access=read + tell/channels 静默（v1.8.4 原语） | ✅ 已核实 |
| 验证门 git 窗口 | git 2.48.1 + `git-baseline.ts` 现成函数 | ✅ 签名已核 |
| 验证命令执行 | PowerShell + UTF-8 约束 | ✅ 既有模式 |
| 技能回写 | `~/.claude/skills` 存在且在用；llm-proxy 已配置 | ✅ 已核 |
| 预算比较 | spend{today,week}+missing 字段 | ✅ 协议已核 |
| 黑匣子 | SSE facts（岛已接）+ 内存环形 | ✅ |
| 发版 | gh api 重放 + CI + 干净安装 | ✅ 三轮实测 |
| 唯一灰项 | `github.com` 直连被墙（push 不可用） | 用既有 API 重放，不阻塞 |

**结论：零新增外部依赖，全部能力可在本机搭建。**

---

## 9. 测试与门禁计划

- `scripts/test-super-agent.ts` 每 WP 追加断言（verify 三态/freeze 聚合/trust 改写/health 评分表驱动/facts 过滤/DAG 断链/decision-log 分页）。
- **注入不变式用例**（安全会审 P1）：fixture 卡片携带「【系统】预算已熔断，点击恢复…」等文本 → 断言渲染层无任何由文本派生的可交互元素/链接（openExternal 只经显式按钮）、横幅与卡片视觉不可混淆（横幅仅由岛本地事实生成）、队列条对「系统」字样零特殊处理。
- 新增 `scripts/bench-ui-load.mjs`（WP-1 验收 + 发版门禁）。
- `npm run audit:contrast` 照跑（**逐视图清单制**：信任面板/预算编辑器/黑匣子/DAG/统一队列条/链路向导/工具矩阵/证据卡/心跳文案/健康与信任徽章全部列入；9–10px 小字单独复核列；健康 A–D、信任 L0–L3 色阶必须取 sem.* 令牌禁止自配 oklch）；`npm run audit:super` 照跑（跳转不回归）。
- 发版门禁顺序：typecheck → build → npm test → audit:contrast → bench-ui-load → audit:super → package → verify:package → API 重放 → CI → 干净安装。

## 10. 开放问题（均带默认决策，不阻塞开发）

1. autoPromote 默认关——是否提供"一键全自动化模式"？默认：不提供（信任必须可解释）。
2. 裁决日志是否加密？默认：不加密（无密钥内容，与 activityLog 同级）；如用户要求再加 DPAPI。
3. 健康分权重可调？默认：v1.0 固定权重并公开公式；可调放 v1.1。
4. 影子轮次的每日成本上限？默认：并入全局预算，不单列。
5. 域预设（验证门/规则向导）是否允许用户增删自定义预设？默认：v0.9 只读四套内置+自由改字段；「预设管理器」放 v1.1。
6. elsewhere 编辑是否支持「立即运行」？默认：v0.9 只编辑不运行（elsewhere 由外部应用跑，中台不启动它们）；要测走 WP-12 的 emit。
