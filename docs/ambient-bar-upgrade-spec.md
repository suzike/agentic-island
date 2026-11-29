> **[已废弃——内容已全部吸收进 docs/ambient-bar-master-spec.md（唯一权威规格），本文保留作研究输入存档]**

# 常驻迷你条升级设计蓝本（Ambient Bar Upgrade Spec）

> 版本：v1.0（2026-11-29）
> 范围：迷你条（岛收起后的常驻小条）的情境优先级引擎 + 速记捕获 + 专注搭档，三维（功能/性能/视觉交互）全量提升。
> 性质：**设计蓝本文档，不含产品代码改动**。所有现状引用以本仓库 `src/` 为准。

---

## 0. 一页摘要（优先级栈）

迷你条每一时刻只显示**一件事**，按栈顶优先：

| 级 | 名称 | 触发条件 | 显示 | 视觉 | 点击 | 退出 |
|---|---|---|---|---|---|---|
| **P0** | 必知事件 | 审批待裁决 / 等待回复 / 循环待拍板 / **15 分钟内日程** / 系统警示 | 「2 项审批待裁决 · demo-repo」+ 行动点 | 琥珀色 + 一次性 ping（opacity） | 直达对应分区；peek 展开内联裁决 | 全部裁决完 / 日程开始 / 警示过期 |
| **P1** | 活动脉搏 | Agent 运行中 / 终端命令执行中 / 循环轮次进行中 | 「Claude · demo-repo · 已跑 3m」 | 蓝色静态 + 进度微动（可选） | 直达 agents / term / loop | 会话结束 → 落到下一级 |
| **P2** | 专注搭档 | 番茄钟 work/break 进行中 | mm:ss + transform 生长环 | 紫/绿静态环（scaleX/rotate） | 暂停/跳过；peek 显示轮次 | 阶段结束 → 插播一次完成事件 → 落栈 |
| **P3** | 下一步待办 | 存在未完成待办（due 或优先级挑一件） | 「下一步：给 spec 补验收节 · 14:00」 | 主题色中性 | 直达待办分区并定位该项 | 完成/过期/被更高级顶替 |
| **P4** | 轮播兜底 | 以上皆空 | 现有 8 模式牌组（名言/速览/GitHub…） | 主题色静态 | 单击切槽 / 双击开岛 | 任何更高级入栈即插播顶替 |

**两条铁律**：
1. **插播即顶替**：任何 P0/P1 事件入栈，以宽度 morph 动画（≤500ms 一次性 transition）顶替当前内容，事件退出后**回落到原先所在级**，不重置轮播游标。
2. **专注让位必知**：番茄钟运行时出现 P0 审批，审批必须可见——专注环收缩为条尾 12px 小圆点，不整条占用（修复现状 `deriveAmbientStatus` 中 focus 压过 approval 的排序）。

---

## 1. 背景与目标

### 1.1 现状问题（用户原话转译）

迷你条是岛收起后**全天大多数时间的存在形态**，但当前体验「没什么感觉」：

1. **平均轮播没有优先级**：`buildAmbientSlots` 把启用的槽位平铺拼接，每个槽平权轮转；名言和「2 项审批待裁决」在用户眼里权重相同。
2. **没情境判断**：正在专注/开会/深夜时，条的行为与工作高峰完全一样；勿扰只改 label 不改行为。
3. **点击无行动**：只有状态舱有 `target`（点击跳分区），文字轮播槽是纯文本——看到 GitHub 趋势点不开，看到日程点不进。
4. **显示内容少**：一槽一文本，没有「图标+主文本+副文本+行动点」的信息架构。
5. **无捕获入口**：想记一句话必须先展开岛 → 找便签 → 新建，链路太长。

### 1.2 用户已拍板的三合一方向

**情境优先级引擎**（必知事件插播 > 活动脉搏 > 专注搭档 > 下一步待办 > 轮播兜底）+ **速记捕获** + **专注搭档**。

### 1.3 目标

- 功能：条从「轮播展示器」升级为「情境状态机 + 行动入口 + 捕获快捷」。
- 性能：不新增任何常驻轮询；idle 态零持续重绘（GPU 目标 <5% 单核）；动画全部 transform/opacity。
- 视觉交互：Apple 三态几何（compact / peek / peak 插播），完整交互矩阵（hover/单击/双击/右键/拖拽），OKLCH 语义色对齐设计系统。

---

## 2. 现状盘点（只读调研结论）

### 2.1 代码结构

| 文件 | 职责 |
|---|---|
| `src/renderer/src/logic/ambientBar.ts`（207 行） | 纯逻辑：`deriveAmbientStatus`（多信号压成单状态）、`buildAmbientTextDeck`（交错牌组）、`ambientTextWindow`（游标取窗）、`buildAmbientSlots`（槽位拼接）。**raw-node 可直测** |
| `src/renderer/src/components/AmbientBar.tsx`（344 行） | 渲染：44px 高、贴顶凹角几何（clipPath path）、状态舱 + 内容舞台 + 导航 + 进度轨；音乐/时钟/歌词各有本地 1Hz interval |
| `src/renderer/index.html`（142–300+ 行） | ambient 系列 keyframes 与外观类（glass/solid/minimal × motion × kind） |
| `src/renderer/src/App.tsx`（~719–740 行） | 组装：`deriveAmbientStatus` 输入接线 + `termAmbient` 5s 轮询（仅条启用时）+ `ambientBrief` 派生 |

### 2.2 可复用数据源清单（全部已存在，零新增轮询）

| 数据源 | 出处 | 形态 | 供哪一级用 |
|---|---|---|---|
| 审批/计划待裁决 | `pendingLoud`（WP-18 loud 口径） | 数组，事件驱动 | P0 |
| 等待回复（Stop 钩子） | `waiting` | 数组，事件驱动 | P0 |
| 统一决策队列 | `needsYouLoud`（WP-17：危险审批+计划+循环 ask+等待回复合流） | 计数 | P0 |
| 循环快照 | `superSnap: SuperAgentSnapshot`（protocol.ts:1066），`onSuperSnapshot` 推送 **250ms 合并节流**，SSE 增量 | decisions / work / facts / freeze / warnings / spend / timers | P0（warnings、decisions）、P1（work 轮次耗时） |
| Agent 状态机 | `agents`（bridge-server 推送，事件驱动） | status/proj/backend | P0（waiting）、P1（running + 开始时间可算耗时） |
| 终端池 | `termAmbient = terminalAmbientSnapshot()`，**已有 5s 轮询**（仅条启用时，App.tsx:735-739） | sessions/running/suspended/lost | P1 |
| 日程 | `meetings: CalendarEvent[]`（CalDAV/ICS，已有轮询同步，含 start/end/**link**） | 未来 7 天事件 | P0（15 分钟内日程） |
| 待办 | `todos`（含 done/due/优先级） | 本地状态 | P3 |
| 番茄钟 | `pomo: PomoState { phase, endsAt, round }` + `pomoCfg`（`logic/pomodoro.ts`，纯逻辑已测） | **endsAt 时间戳 → 可本地渲染倒计时** | P2 |
| 专注会话 | `focusActive / focusMMSS` | 布尔 + 计时 | P2 |
| 勿扰 | `dndActive` | 布尔 | 情境修饰 |
| 媒体 | `media: BarMedia`（SMTC）+ 歌词 `fetchLyrics` | 标题/艺人/播放态 | P4 槽 |
| 文字池 | `barPools`（quotes/exp/agent/thermal/github/custom/brief/prompts，AI 可再生） | Record<string, string[]> | P4 |
| 今日速览 | `ambientBrief`（App.tsx:1425，日程+待办+活动 Agent 合成） | string[] | P4 |
| 剪贴板/便签/问答 | 现有 IPC | — | M2 捕获落点（便签 inbox） |

### 2.3 现状排序问题（M1 必修）

`deriveAmbientStatus` 当前优先序：**focus > dnd > approval > waiting > dueTodos > loopPending > running > terminal > idle**。两处与拍板栈冲突：

1. **focus 压过 approval**：番茄钟运行时来了审批，条仍显示「专注中」——必知事件被专注掩盖。新栈要求 P0 > P1 > P2，专注只在无 P0/P1 时占据主舱（或收缩为小环共存）。
2. **dueTodos（P0 语义）排在 loopPending 之前但同为 urgent 平铺**：新栈里「待办到时」归入 P0（时间敏感）而「下一步待办」是 P3（推荐语义）——**同一个数据源按时间距离分两级**：已到期/10 分钟内到期 → P0；仅未来有 due → P3。

### 2.4 性能欠账清单（M3 清理）

现有 CSS 大体守线（网格位移用 transform、脉冲只动 opacity，注释里已有意识），但仍有三处**常驻 infinite 动画在 idle 态照跑**：

1. `ambient-surface-drift` 9s infinite（表面流光，全条宽渐变层）；
2. `ambient-grid-travel` 14s linear infinite（深度网格）；
3. `ambient-telemetry` + eq 条（遥测柱，每根独立动画）。

约束 30 已证实：透明置顶窗口的持续重绘会把整机鼠标拖卡（GPU 153% 核实测）。收起态的 `island-paused` 只在**面板**收起时暂停，而迷你条本身在收起态是可见的——这三组动画**从不暂停**。升级要求见 §6.5。

---

## 3. 竞品机制对标

> 每条 = 「值得抄的机制 + 为什么」。分组呈现，Top10 见 §3.5。

### 3.1 macOS menu bar 生态

**iStat Menus / Stats**（系统监控）
- 抄：**条上只露一个极小数值，详情全部下沉到点开的下拉面板**（菜单栏一行 "48°C · 12%"，点开是完整仪表盘）。
- 为什么：常驻物的信息密度必须压到「一眼扫完」，密度欲望用「按需展开」满足而不是摊在常驻层——这正是迷你条「显示内容少」的正确解法：不是塞更多，是默认更少 + hover 展开。
- 抄：**多指标并排时用发丝线分组、数值等宽字体对齐**。
- 为什么：44px 高的单行里塞 主文本+副文本+耗时，等宽数字与 0.5px 分组线是唯一不乱的办法（与岛 `hairline()` 体系同源）。

**One Thing**（Sindre Sorhus）
- 抄：**菜单栏常驻一行纯文本任务**，且支持从待办应用经 Shortcuts/URL scheme **自动同步**「Today 第一条/最近到期 Reminder」。
- 为什么：这就是 P3「下一步待办」的成熟范式——条上永远只有**一件**事（挑法：due 最近 or 用户置顶），多了就退回计数；「从外部数据自动挑一件、用户可一键换」是已被验证的产品决策。
- 抄：**拖文本到菜单栏即设置内容**。
- 为什么：捕获的最短路径不是按钮而是「丢过来」——迷你条的拖拽落点（见 §5.4 拖拽）有先例可循。

**Bartender / Hidden Bar**
- 抄：**「现在重要的才常驻」+ 自动收纳计时**（Hidden Bar 空闲 N 秒自动把次要图标收进折叠区）。
- 为什么：P4 轮播槽默认应该「半隐藏」——条上主舱给状态机输出，轮播内容**降级为 hover peek 里的第二行**（或紧凑宽度下隐藏），空闲 N 秒后连 peek 提示点都淡出，只留状态+捕获钮。低价值信息物理收纳，比「降低透明度」更彻底。
- 抄：**两段式箭头折叠隐喻**（点一下露出隐藏区，再点收回）。
- 为什么：给「槽位收纳」一个可学习的开合手势，用户不必进设置。

**Dropover**
- 抄：**临时架（shelf）而非常驻容器**——内容聚齐、用完即散。
- 为什么：速记捕获的浮层应该学这个生命周期：唤起→输入→落盘→**层消失**，绝不在条上常驻输入框。另外「拖拽中途摇一下唤起」证明：**手势唤起临时层的成本可以低于找按钮**，对应我们的 `Ctrl+Alt+N` 全局速记键。
- 抄：modifier 键作为「怕误触」的第二档触发。
- 为什么：拖文件入条=速记附件这类破坏性低的动作可以直挂，但「拖出即发送」类必须加确认档——交互分级有现成答案。

**MenubarX**
- 抄：**每个菜单栏格都是一个活入口**：钉住的网页自动刷新、点击即达。
- 为什么：反衬我们轮播槽的「死文本」——P4 的 github/thermal/brief 槽都应带 target（点 GitHub 趋势 → 资讯分区对应条目）。条上的每个像素要么是状态、要么是门，不做装饰性文本。

### 3.2 Windows 桌面常驻小件

**TrafficMonitor**（42.9k star）
- 抄：**显示项完全可配置**（自定义显示文本、顺序、皮肤、任务栏嵌入/桌面悬浮双形态）。
- 为什么：迷你条的槽位顺序/显示项应该进设置（已有 `barCfg.modes` 基础），但要对齐 TrafficMonitor 的教训——**默认值必须是策展过的**（引擎推荐序），可配置是逃生舱不是主路径。
- 抄：**嵌入态与悬浮态是两套布局**而非同一布局缩放。
- 为什么：compact（<520px，现状已有 `ambient-compact`）与 roomy 不能只是截断文本，要重排（状态舱收缩、行动点收进 peek）。

**火绒安全（弹窗拦截提示条）**
- 抄：**通知条必带行动点**：「已拦截弹窗」+「查看详情 / 不再拦截此类」，右下角短驻留后自动消失。
- 为什么：P0 必知事件的范式——事件 + 直接动作 + 「此类不再打扰」三件套。我们的 P0 审批插播也应有「稍后提醒我」（15 分钟后重新插播）这类元动作，而不是只让人「去看」。
- 抄：**自动与手动两档拦截**（自动处理常规、截图拦截处理顽固）。
- 为什么：对应引擎的「规则自动 + 用户裁决兜底」：P1 活动脉搏全自动展示，P0 才打断人。

**Rainmeter**
- 抄：**模块化 = 用户自定信息密度**（.ini 混排，想要多少要多少）。
- 为什么：条支持「密度档位」：紧凑（只状态+捕获）/ 标准（状态+一条轮播）/ 完整（现状全部槽位）——比逐个开关槽位更接近「信息密度」这个用户真实心智。
- 抄：**现代皮肤潮流是负空间 + 单色调 + 克制**（社区公认演进方向）。
- 为什么：与我们 2026-07 重设计的填充制层级一致；迷你条视觉精修应继续做减法（现状 surface-flow/grid/telemetry 三层装饰叠加，正是要做减法的地方）。

### 3.3 AI 伴侣与灵动岛模拟器（插播动画重点）

**Apple 灵动岛 / Live Activities（HIG，权威范式）**
- 抄：**三态几何**：compact（单活动胶囊）/ minimal（多活动时压缩为圆点）/ expanded（长按展开大卡片，**仅用户手势触发**）。
- 为什么：迷你条直接映射为 主态（44px 单行）/ peek（hover 展开的第二行）/ 面板（双击开岛）。多事件并存时 P0 之外的退化为计数圆点（minimal 态），不堆叠插播。
- 抄：**打断原则**：只有「真正重要、时效性强」的更新才打断；更新频率克制（系统节流）；倒计时用系统本地渲染（`Text(timerInterval:)`）不推流。
- 为什么：给我们三条硬规则——①P1 状态变化**不**插播（只有 P0 插播）；②倒计时（番茄/日程倒数）用 CSS/本地 tick 渲染，不走数据推送；③插播合并：1 分钟窗口内多起 P0 合并为一次插播（"2 项审批"而非两次动画）。

**DynamicLake / NotchNook / DynamicNotch**
- 抄：**事件插播 = 临时膨胀动画**：事件来时胶囊宽度 morph 变宽显示事件卡，数秒后收回原宽——全程只动宽度与内容透明度。
- 为什么：这正是用户点名要的「灵动岛式展开/收起」；宽度 morph 是一次性 transition（非循环动画），44px 高、≤500ms、每分钟 ≤2 次，reflow 成本可接受（见 §6.5 预算）。
- 抄：**hover 展开 Nook**（悬停即展开工具/组件区，移开收回）。
- 为什么：peek 态的交互范式——鼠标路过不打扰、停留才展开；与约束 30 的指针短路逻辑兼容（只在条命中区内响应 hover）。
- 抄：**文件托盘**（拖文件到 notch 暂存，稍后取用）。
- 为什么：速记捕获不止文字——拖文件入条 = 存为便签附件，复用 NotesTab 已有附件能力；这是 Dropover shelf 与 NotchNook tray 的合流，捕获维度的差异点。

**AI 桌面宠物（OpenPets / DesktopPet.app / edge-snap 类）**
- 抄：**边缘吸附 + 事件反应**（宠物平时闲逛，事件时做反应动作）。
- 为什么：岛已有宠物槽（`ambient-pet`）——让它接入引擎：P0 时宠物做「拉警报」反应（只有 transform 位移动画），P2 专注时宠物睡觉。**状态有性格**是「没什么感觉」的解药之一，且成本仅 sprite transform。
- 抄：**可拖拽定位 + 记忆位置**。
- 为什么：条本体不建议自由拖拽（贴顶凹角几何是身份标识），但 peek 面板位置应贴条出生，不飞屏。

**飞书/钉钉悬浮小窗 + fooView/考试宝悬浮球**
- 抄：**会议小窗常驻极小化**（Alt+Z 呼出/收起，只留最小控制）。
- 为什么：DnD/会议情境下迷你条应退到「极小档」——只留 32px 高的时间+下一议程，不闪不催；情境改变常驻物形态而非只改文案。
- 抄：**长按/拖拽唤起工具**（拖悬浮球=截图，长按=搜索）。
- 为什么：条尾「+」捕获钮可以用「按住 300ms = 直接进便签、单击 = 输入框」做两档，零新增 UI。

### 3.4 番茄钟类

**Forest**
- 抄：**专注进度做「生长」隐喻**（树随时间长大）；中断有视觉后果（树枯死）。
- 为什么：P2 专注环不用等进度条——用 scaleX 生长条或 rotate 环（全部 transform），完成时一次性「成熟」动画；放弃/跳过有明确视觉结果。成长感是 Forest 验证过的情感钩子，直接回答「没什么感觉」。
- 抄：**成果可积累可见**（森林集合=长期奖励）。
- 为什么：今天完成的番茄数可以在 P3/空闲态顺带显示（"今日 4 个番茄"），把单次专注接进复盘系统（岛已有：每完成一个 work 记一次，汇入洞察）。

**Focus To-Do（迷你倒计时呈现）**
- 抄：**极小窗倒计时只显示 mm:ss + 阶段色**，无其他元素。
- 为什么：P2 主舱内容收敛为「环 + mm:ss + 阶段词」三元素；倒计时数字用 `font-variant-numeric: tabular-nums` 防跳动。

### 3.5 竞品机制 Top10（可直接进排期的清单)

| # | 机制 | 来源 | 落点 |
|---|---|---|---|
| 1 | 事件插播=宽度 morph 临时膨胀，退出后回落 | DynamicLake / 灵动岛 | §5.2 peak 态 |
| 2 | 三态几何：compact / peek（hover）/ expanded（手势） | Apple HIG | §5.1 |
| 3 | 条上只露最小值、详情下沉展开面板 | iStat Menus | §5.6 信息架构 |
| 4 | 「下一步待办」自动挑一件 + 可一键换 | One Thing | P3 |
| 5 | 通知必带行动点 + 「稍后提醒」元动作 | 火绒 | P0 行动点 |
| 6 | 倒计时本地渲染、更新节流、插播合并 | Apple HIG | §6.5 性能预算 |
| 7 | 专注「生长」隐喻 + 中断视觉后果 | Forest | P2 |
| 8 | 低价值内容自动收纳（空闲计时收起轮播） | Bartender/Hidden Bar | §5.6 |
| 9 | 拖文件入条=附件捕获、拖文本=速记 | One Thing / NotchNook | §5.4 |
| 10 | 每格都是活入口（点击直达，无死文本） | MenubarX | §5.3 交互矩阵 |

---

## 4. 情境优先级引擎（核心设计）

### 4.1 引擎形态与位置

新增纯逻辑模块 `src/renderer/src/logic/ambientEngine.ts`（raw-node 可直测，**无运行时 import**，依赖注入 now()）：

```
输入 AmbientEngineInput = 现有 deriveAmbientStatus 的全部输入
  + meetings: CalendarEvent[]
  + todos: TodoItem[]
  + superWork: SuperWork[]（循环轮次，含开始时间）
  + superWarnings / decisions 计数（已在 needsYouLoud，细化取顶项）
  + situation: { dnd, night(23:00-07:00 可配置), presenting(外部让位信号), idleMinutes }
输出 AmbientCard = { level: 0-4, kind, icon, title, sub, meta(elapsed/remain/count), target, actions[], insertedAt, motion: 'none'|'ping'|'peak' }
```

**派生规则**（全部纯函数）：
- `nextDecision(input)`：P0 里挑最老/最紧急的一条做「主事件」，其余折叠为 `+N`。
- `runningPulse(input)`：P1 里挑最早开始的运行体，`meta = fmtElapsed(now - startedAt)`（分钟粒度）。
- `nextTodo(todos, now)`：P3 挑法 = 已到期 > 今日 due 最近 > 用户置顶 > 优先级最高；**每轮只推荐一件**（One Thing 范式），点击 peek 的「换一件」按同序取下一条。
- `upcomingMeeting(meetings, now)`：start-now ∈ (0, 15min] → P0（「14:00 产品评审 · 6 分钟后」+ link 行动点）；start-now ∈ (15min, 60min] → P4 brief 槽加权。

### 4.2 情境修饰（situation overrides）

| 情境 | 行为 |
|---|---|
| 勿扰（会议 DnD） | P0 保留但**静态化**（无 ping、无响铃、无插播动画，右上角小圆点计数）；P1/P4 全部静默，只显示「勿扰 · 14:00 评审」 |
| 深夜（23:00–07:00，可配置） | 降级为「守夜模式」：琥珀 urgent 色改用低饱和、禁一切插播动画与响铃，P0 改静态文本；P4 轮播间隔翻倍 |
| 全屏/演示（复用外部让位 external-yield 信号） | 同勿扰：静态化 + 不抢注意力；退出恢复 |
| 空闲超 30 分钟 | 轮播收纳（Bartender 范式）：主舱显示最近 P1 摘要或「工作台就绪 · 14:32」，peek 提示淡出，条进入最低功耗态 |

### 4.3 插播协议（与现有一卡通体系的接口）

- P0 新事件（审批到达 / 日程进入 15min 窗 / 警示产生）→ `motion: 'peak'`：宽度 morph 展开事件卡（图标+标题+行动点），驻留 8s（可点击保持），未交互自动收回到**原先显示**（栈回落，不重置轮播游标）；同时响一声（复用 `sounds.ts`，DnD/深夜除外）。
- 1 分钟合并窗：多起 P0 到达合并为一次插播，主事件取最老，计数 `+N`。
- P0 持续存在（未被处理）→ 每 10 分钟**静态**重提醒一次（改文本顺序/计数），不重复插播动画。
- 事件退出（裁决完成）→ 若栈顶变化，做一次 200ms 内容交叉淡变（opacity only），无宽度动画。

---

## 5. 设计蓝本

### 5.1 三态几何（对齐灵动岛 compact / minimal / expanded）

| 态 | 几何 | 触发 | 内容 |
|---|---|---|---|
| **主态 compact** | 44px 高（现状不变），宽 = 内容自适应（min 240） | 默认 | 状态舱（P0–P4 输出）+ 主文本 + 副文本 + 捕获「+」钮；P2 时番茄环收缩在状态舱位 |
| **peek** | 向下弹出第二行面板（高 +36px），只动 transform: translateY + opacity | hover ≥400ms 或右键 | 主事件完整信息 + 行动点（裁决/换一件/开始专注）+ 槽位收纳区 |
| **peak（插播）** | 宽度 morph 至事件卡宽度（max 520），同高 | 仅 P0 新事件 | 事件卡：图标 + 标题 + 行动点组 |
| **面板 expanded** | 现有岛面板（900×800） | 双击条 / 单击状态舱 | 不新增，复用现状 |

多事件并存（minimal 映射）：P0 多于一条时，主态显示最老一条 + 计数徽标 `+N`；徽标是静态文本不是第二个胶囊。

### 5.2 事件插播动画规格

- 曲线：`cubic-bezier(0.32, 0.72, 0, 1)`（Apple spring 感），展开 420ms / 收回 320ms。
- 只允许 `width`（或 `max-width`）+ 内容 `opacity` 交叉过渡；**禁止** box-shadow / filter / background-position 参与插播（约束 28/30）。
- 插播期间暂停当前槽的轮播计时（现 `cycleStarted` 机制已支持 interacting 冻结，复用）。
- 驻留期进度提示：条底部 2px 进度线（scaleX transform，复用现有 `ambient-progress` 轨道），8s 走完自动收回。
- 用户任意点击插播卡 = 执行其 `actions[0]` 并收回；Esc / 点击条外 = 仅收回。

### 5.3 优先级栈完整定义（每级五要素）

**P0 必知事件**（插播级）
- 触发：`pendingLoud > 0`（前台审批/计划）；`waiting > 0`（等待回复）；`needsYouLoud > 0`（循环待拍板）；`meetings` 15 分钟窗；`todos` 已到期或 10 分钟内到期；`superSnap.warnings` 未过期。
- 显示：`[图标] 标题（事件名）· 副文本（项目名/相对时间）· 行动点`。例：`🔔 审批 Bash 命令 · demo-repo · [批准] [拒绝]`。
- 视觉：琥珀 `oklch(.82 .14 75)`（与现 `ambient-kind-approval` 一致），入场一次性 ping（opacity），静态 thereafter。
- 点击：单击状态舱 → 开岛直达 target（agents/loop/todos/日历）；peek 内联 `[批准][拒绝][稍后]`（审批类接现有审批管线，拍板类接 SuperTab 动作，日程类 `[入会]` 走 `openExternal` 白名单）。
- 退出：全部裁决/事件开始/警示过期 → 自动落栈；「稍后提醒」= 15 分钟后重新插播一次。

**P1 活动脉搏**（常驻级，静默更新）
- 触发：`agents` 有 running 会话 / `termAmbient.running > 0` / `superSnap.work` 有进行中轮次。
- 显示：`[Bot] Claude · demo-repo · 已跑 3m`（耗时分钟粒度，每分钟走字）；多运行体显示最早 + `+N`。
- 视觉：蓝 `oklch(.78 .13 220)`，静态；可选「脉动点」（2s 周期 opacity 呼吸，仅此一级允许一个循环动画）。
- 点击：直达 agents / term / loop；peek 显示全部运行体列表（最多 3 条 + 计数）。
- 退出：会话完成 → 触发一次 200ms 交叉淡变到下一级；Stop 事件的「等待回复」升级为 P0。

**P2 专注搭档**
- 触发：`pomo.phase ∈ {work, break, longbreak}` 或 `focusActive`。
- 显示：`[环] 12:34 专注 · 第 2 轮`；环 = SVG 描边 rotate/dash（transform 实现）或底部 scaleX 生长条。
- 视觉：work=紫 `oklch(.78 .12 275)`、break=绿 `oklch(.78 .09 150)`（沿用现状 kind 色）；生长条随剩余比例 scaleX 增长（Forest 隐喻）。
- 点击：单击 = 暂停/继续；peek = `[跳过] [放弃]` + 今日完成轮数；放弃有一次性「枯萎」提示文本（不做枯萎动画，控制成本）。
- 退出：阶段结束 → 本地 tick 触发一次完成插播（属 P0 级动画但静音、绿色），进入 break 或回落 P3。
- 共存规则：P0/P1 在场时专注**不占主舱**，收缩为状态舱尾部 12px 静态小环 + hover peek 看时间。

**P3 下一步待办**
- 触发：存在未完成待办且无更高一级。
- 显示：`[ListTodo] 下一步：写 §5 验收节 · 14:00`。
- 视觉：主题色中性（`--ambient-accent`），完全静态。
- 点击：直达待办分区并滚动定位该项；peek `[完成] [换一件] [开始专注 25m]`（与 P2 联动，待办启动番茄）。
- 退出：完成/到期升级 P0/更高一级顶替。

**P4 轮播兜底**
- 触发：以上皆空。
- 显示：现有 8 模式牌组 + clock/music/flow/eq/neon/pet 视觉槽，槽序尊重 `barCfg.modes`；brief 槽在 60min 内有日程时加权前置。
- 视觉：现状外观体系保留，但按 §6.5 收紧循环动画。
- 点击：单击导航箭头切槽（现状）；**每个文字槽挂 target**（github→资讯、prompts→提示词、exp→灵感便签…）；双击条任意处开岛。
- 退出：任何更高级入栈 → 200ms 淡变顶替，游标保留。

### 5.4 速记捕获

- 入口：条尾常驻「+」IconButton（16px，fill(2) 底，与音乐控制钮同规格）。P0 插播期间隐藏（宽度让给事件卡），其余各级常驻。
- 单击：条下方弹出**轻量单行输入浮层**（复用 `Capsule.tsx` 的提交逻辑与样式语言，但独立实例、不装 AI 面板）——placeholder「记一条…」，Enter 落便签 inbox（NotesTab 收集箱，复用 `noteAi.ts` 解析可选开启），Esc 收起。浮层生命周期 = Dropover shelf 范式：用完即散，绝不常驻。
- 全局快捷键：`Ctrl+Alt+N`（走现有快捷编排安全闸，`test-shortcuts.ts` 已有体系），任意焦点下唤起同一浮层。
- 两档按压：「+」按住 300ms = 跳过输入直接开便签分区（长按/拖拽唤起工具范式）。
- 拖拽：拖**文本**入条任意处 = 直接落便签（One Thing 范式，免输入）；拖**文件**入条 = 存为便签附件（NotchNook tray 范式，NotesTab 已有附件能力）。拖拽悬停时条做一次 8% scaleX 呼吸表示可落（一次性 transition）。
- 落盘反馈：浮层收起 + 条上一次性 ✓ 图标淡入淡出（600ms，opacity only）。

### 5.5 交互全量矩阵

| 手势 | 主态 | peek 态 | peak 插播 |
|---|---|---|---|
| hover ≥400ms | 展开 peek | 保持 | 覆盖（peak 优先） |
| 移出 | — | 400ms 后收回 | — |
| 单击状态舱 | 直达 target 分区 | — | 执行 actions[0] |
| 单击主文本 | 切换轮播槽（仅 P4）；其余级直达 target | — | 收回 |
| 单击「+」 | 速记浮层 | — | — |
| 双击任意处 | 开岛 | 开岛 | 开岛并保留插播信息 |
| 右键 | 情境菜单（见下） | 同 | 收回+菜单 |
| 拖文本/文件入条 | 速记落盘 | 同 | 忽略（插播优先） |
| 滚轮（条上） | 切换轮播槽 / P0 多事件轮换主事件 | 同 | 忽略 |
| `Ctrl+Alt+N` | 全局速记 | — | — |
| Esc | — | 收回 peek | 收回插播 |

**右键情境菜单**（Electron Menu 或渲染层浮层，与 CommandPalette 风格一致）：专注 25 分钟 / 暂停轮播 30 分钟（收纳态）/ 切换密度档（紧凑/标准/完整）/ 打开设置-迷你条 / 速记一条 / 显示模式（glass/solid/minimal）。

**拖拽移动条本体**：不做。贴顶凹角几何是岛的身份标识，位置随岛窗口（`targetDisplay()` 锚定 + `onDisplayChange` 重定位已有）。

### 5.6 视觉精修

**单行信息架构**（左→右）：
```
[状态舱: 图标+主文本+副文本+计数] ····· [内容舞台: 主内容] ···· [导航: ‹ 01/05 ›] [+]
```
- 主文本 `ink(1)` 13px；副文本 `ink(3)` 11px；数字 `tabular-nums`；分组用 `hairline(0.08)` 0.5px 发丝线（iStat 范式）。
- 副文本承载全部「上下文」（项目名/相对时间/计数），主文本永远是一个动词短语或名词短语，不写整句。
- 行动点：peek/peak 内的 tinted Button（`ui/components.tsx` Button tinted 变体，10px 圆角），主态不放按钮（保持 44px 单行克制）。

**色彩语义**（全部走 OKLCH 主题变量，禁止手写魔法值——琥珀/红/紫跨主题固定为语义色，遵 AGENTS.md 视觉体系）：

| 语义 | 色 | 用在 |
|---|---|---|
| 必知/警示 | 琥珀 `oklch(.82 .14 75)` | P0 图标、计数徽标、插播边线 |
| 运行/活动 | 蓝 `oklch(.78 .13 220)` | P1 |
| 专注 | 紫 `oklch(.78 .12 275)` | P2 work |
| 休息 | 绿 `oklch(.78 .09 150)` | P2 break / P4 quiet |
| 中性 | `accent()` 主题色 | P3、P4 |
| 危险 | 红（语义色，跨主题固定） | 危险审批子类、终端断连 |

**深浅主题**：全部经 `tokens.ts` 消费主题变量，不新增硬编码；守夜模式 = 面板明度 `--pl` 降档 + 语义色降饱和（`--cs` 倍率 0.6），对比度仍须过 `audit:contrast` 门禁（非小字号区 ≥3.0 硬线）。

**密度档位**（Rainmeter 启发）：
- 紧凑：状态舱图标+计数 + 「+」，无文字（宽 ≥200 即可）；
- 标准（默认）：状态舱 + 主文本（引擎输出）+「+」；
- 完整：现状全槽位 + 导航 + 进度轨。

### 5.7 显示内容与轮播升级要点（回答「显示内容少」）

- 主舱默认让给引擎输出（P0–P3 有内容时），轮播降为 P4 兜底与 peek 第二行——**这是「少而准」而非「多而平」**。
- P4 槽升级为「带副文本的双段卡」：`[Github] trend 标题 / ⭐ 2.1k · 语言`（数据源已够：rssAi/newsIntel 已有结构化条目）。
- brief 槽升级为「时间轴微缩」：`14:00 评审 → 16:30 同步 → 3 项到期`（一行内用发丝线分隔 3 个锚点）。

---

## 6. 性能预算（硬约束）

### 6.1 数据刷新——零新增轮询

| 数据 | 刷新方式 | 备注 |
|---|---|---|
| 审批/等待/Agent | bridge 推送（事件驱动，现状） | 不动 |
| 循环 | `super-snapshot` 250ms 合并推送（现状） | 不动 |
| 终端池 | 现有 5s `termAmbient` 轮询（仅条启用） | 唯一允许的轮询，复用 |
| 日程 | 现有日历同步周期 | 15min 窗判定在渲染层 useMemo(now 对齐分钟) |
| 待办/番茄 | 本地状态，事件驱动 | 番茄倒计时本地 tick |
| 耗时/倒计时 | **本地渲染，不走数据通道**（HIG 范式）：P1 耗时挂在现有 5s 终端 tick 上对齐更新；P2 倒计时仅当 P2 在场时 1Hz `ref` 直改 textContent（不 setState、不重渲染整条） | 新增常驻 interval = 0 |

### 6.2 动画红线（约束 28/30 全文适用）

1. 只 transform / opacity；插播唯一豁免：一次性 width/max-width transition（≤500ms、≤2 次/分钟、44px 高的小区域 reflow）。
2. **禁** box-shadow / filter / background-position 动画；hover 阴影用静态阴影 + 透明度过渡。
3. **循环动画门控**（M3 清欠账）：`data-idle` 属性 = 栈级 ∈ {P3, P4} 且非 urgent 且无 P1 → `ambient-surface-drift / grid-travel / telemetry / eq` 全部 `animation-play-state: paused`（或内容卸载）；仅 P0 ping（一次性）、P1 呼吸点（唯一循环）、P2 生长条（随比例静态定位，非动画）可动。
4. 收起态指针短路、rAF 合并（约束 30-③）现状保留，peek 展开的命中判定只在条 hover 区内，不给全窗加监听。

### 6.3 DOM 规模

- 主态 ≤ 40 节点（现状约 35，新增「+」钮 +1、引擎徽标 +2 内）；peek ≤ 80；peak 复用同层（不新挂子树）。轮播槽不活跃时条件渲染卸载（现状 `key={mode}-${slot}` 已换挂，保持）。

### 6.4 收起态功耗

- idle 门控生效时，条内**零**运行中的 CSS animation（验收：连点 60s 采样无 GPU 斜坡）；宠物闲逛/flow/eq 属 P4 内容，在 idle 收纳态一并暂停，用户 hover 才恢复。
- 深夜/勿扰档：即使 P0 在场也只允许静态展示 + 计数（无 ping 无动画无响铃）。

### 6.5 验收指标

- 指标复测方法沿约束 30：隔离实例按状态采样 electron 进程 CPU/GPU。
- 目标：idle 态 GPU 增量 <5% 单核（现状常驻动画是最大嫌疑）；P1 常驻态 <8%；插播瞬间允许短峰。
- `typecheck + build` 全绿；新增 `scripts/test-ambient-engine.ts`（引擎纯函数：栈排序/情境修饰/插播合并/待办挑法/日程窗，含「focus 让位 approval」「15min 日程窗边界」「1 分钟合并」三条关键用例）；`npm test` 全套不回归。

---

## 7. 全场景清单

| 场景 | 主态显示 | 行为要点 |
|---|---|---|
| **写代码时**（终端+Agent 活跃） | P1：`Claude · vibe-island · 已跑 3m`；有审批瞬间插播 P0 | 不打断、静默更新耗时；peek 可看运行体列表 |
| **开会时**（DnD） | `勿扰 · 14:00 评审`（极小档，仅时间+下一议程） | 全静态无动画；P0 攒计数不响铃；会后恢复插播未处理项 |
| **专注时**（番茄 work） | P2：`[环] 18:42 专注 · 第 2 轮`；P0 到来时环缩为 12px 小圆点仍可见 | 单击暂停；结束绿色完成插播（静音）； peek 显示今日轮数 |
| **空闲时**（无 P0–P2） | P3 下一步待办 → P4 轮播；30 分钟无交互进入收纳态 | 收纳态隐藏导航与进度轨，hover 唤醒；轮播间隔可翻倍 |
| **多显示器** | 条始终锚岛所在屏（`targetDisplay()`），宽度 ≤ 该屏 workArea | 岛迁移/热插拔已有 `onDisplayChange` 重定位，peek 面板跟随条；无需新逻辑 |
| **深夜**（23:00–07:00 可配置） | 守夜模式：低饱和静态，只显示 P0 文本或时钟 | 禁插播动画/响铃/呼吸点；轮播停（信息密度最低档） |
| **循环风暴**（多 ask 齐发） | P0 主事件=最老一条 + `+4` 徽标；滚轮可轮换主事件 | 1 分钟合并窗：只插播一次；peek 列表可逐条拍板 |
| **全屏演示**（external-yield） | 同勿扰静态化 | 退出全屏恢复；不打断投屏 |
| **Agent 全部完成** | 200ms 淡变 → P3/P4；Stop 小结事件升级为 P0「等待回复」一次性插播 | 插播含「查看小结」行动点直达复盘 |
| **终端断连** | P0 边缘案（现 kind=quiet）：`终端断连 · 可重连`，蓝色静态，直达终端恢复中心 | 不响铃（非必知级），但计数入状态舱 |

---

## 8. 实施里程碑

### M1 —— 情境引擎（逻辑与接线，先对）

1. 新建 `logic/ambientEngine.ts` 纯逻辑（栈排序、情境修饰、插播合并、待办挑法、日程窗、耗时格式化）；`deriveAmbientStatus` 保留为引擎输入适配层或并入。
2. App.tsx 接线：meetings/todos/superWork/focus/situation 进引擎；替换 `ambientStatus` 消费点。
3. 排序修正：focus 让位 approval/waiting（§2.3）；到期待办升 P0、未来待办落 P3。
4. 状态舱文本/计数由引擎输出驱动；主舱内容仍用现槽位（引擎选中的槽前置）。
5. **验收**：`scripts/test-ambient-engine.ts` 全绿（含三关键用例）+ typecheck + build + `npm test` 不回归；行为对照 §7 场景表逐条人工过一遍（demo:plan / AIISLAND_DEMO_SUPER 可造场景）。

### M2 —— 捕获与专注搭档

1. 「+」钮 + Capsule 复用单行浮层 + `Ctrl+Alt+N` 全局键 + 文本/文件拖拽落盘（便签 inbox；文件走 NotesTab 附件 IPC）。
2. P2 专注态：番茄环（SVG transform）/生长条、本地 1Hz textContent 倒计时、暂停/跳过/放弃交互、阶段完成插播、与 P3「开始专注」联动。
3. peek 态第一版：hover 展开第二行（行动点内联：裁决按钮接现有审批管线、拍板接 SuperTab 动作、「换一件」「稍后提醒」）。
4. **验收**：速记全链路（键盘/拖文本/拖文件）落盘可查；番茄倒计时在 DevTools Performance 下零 React 重渲染；hover 展开/收回动画仅 transform+opacity。

### M3 —— 视觉、动画与性能收尾

1. peak 插播动画（宽度 morph + 内容交叉淡变 + 进度线 + 声音 + 合并窗 + 稍后提醒重插播）。
2. P4 槽双段卡（主文本+副文本）与每槽 target 接线；brief 时间轴微缩。
3. 密度档位 + 右键情境菜单 + 滚轮轮换 + 收纳态（空闲 30 分钟）。
4. 性能欠账清理：循环动画 `data-idle` 门控（§6.2-3 三处 infinite）；hover 阴影静态化改造。
5. 视觉终修：发丝线分组、tabular-nums、语义色表落地、守夜/勿扰降档、深浅主题走查（audit:contrast 两主题 12 分区不回归，新增条上区域纳入审计）。
6. **验收**：约束 30 复测法采样——idle GPU 增量 <5%、P1 <8%；`npm run docs:capture` 更新 README 截图（迷你条新形态）；CHANGELOG 同步（发版约定）。

### 里程碑依赖与切分原则

- M1 纯逻辑+接线，**不动 DOM 结构**——先让「显示什么」变对；可独立发一版。
- M2 两个新能力（捕获/专注）互不依赖，可再拆两个 PR；peek 是 M2/M3 桥梁（先有行动点容器，M3 只加动画）。
- M3 全部是表现层与性能收尾，风险集中在动画红线——每项改动跑一次约束 30 采样法，不许「最后统一验」。

---

## 9. 风险与开放问题

1. **width morph 与 900px 窗口**：插播展开到 520 时窗口是否够宽——岛窗口宽度由主进程管理，插播上限应 `min(520, window.innerWidth - 40)`，超宽降级为内容换入（无宽度动画）。
2. **审批内联行动点的安全确认**：peek 里「批准」对危险命令必须二次确认（复用审批卡现有确认交互），不能因为入口变小就弱化闸门。
3. **宠物槽与引擎共位**：pet 爱好者可能不希望引擎顶掉宠物——密度档「完整」下宠物保留独立槽位（现状行为），引擎只占状态舱。
4. **`needsYouLoud` 口径**：WP-17 统一队列与 WP-18 loud 口径已有扣减逻辑，引擎不得绕开它直接读 `needsYouCount`。
5. **日程数据缺失**（未配 CalDAV/ICS）：15min 日程窗自动缺席，不显示引导文案打扰（设置页引导已存在）。
6. **守夜模式时段**的设置入口：放「设置-迷你条」而非独立分区，避免设置面膨胀。

---

## 附：本文档引用的现状文件

- `src/renderer/src/logic/ambientBar.ts` · `src/renderer/src/components/AmbientBar.tsx` · `src/renderer/src/logic/pomodoro.ts` · `src/renderer/src/logic/barContent.ts`
- `src/renderer/src/App.tsx`（719–740 状态接线、1425 ambientBrief、3005 AmbientBar 挂载）
- `src/shared/protocol.ts`（589 CalendarEvent、1066 SuperAgentSnapshot）
- `src/renderer/src/components/Capsule.tsx`（捕获浮层复用）、`src/renderer/src/components/NotesTab.tsx`（落盘目标）
- `src/renderer/index.html`（142–300 ambient CSS/keyframes）

## 附：竞品研究来源

- [Apple HIG · Live Activities](https://developer.apple.com/cn/design/human-interface-guidelines/live-activities) 及 [优设三态解读](https://www.uisdc.com/dynamic-island-live-activities)
- [DynamicLake](https://www.dynamiclake.com) · [NotchNook](https://lo.cafe/notchnook) · [MacWorld NotchNook 评测](https://www.macworld.com/article/2406934/notfhnook-macbook-dynamic-island-widgets-files-tray.html) · [Reddit 岛应用横评](https://www.reddit.com/r/macapps/comments/1eq6v7t/ive_tried_most_of_the_dynamic_island_apps_for)
- [One Thing](https://sindresorhus.com/one-thing) · [One Thing Shortcuts 库](https://matthewcassinelli.com/mac-shortcuts-one-thing-menu-bar)
- [iStat Menus 评测](https://mpr.crossjam.net/2010/04/istat_menus_3) · [HN 菜单栏密度讨论](https://news.ycombinator.com/item?id=47621875)
- [Bartender 指南](https://theappfactor.com/simplify-mac-menu-bar-bartender) · [Hidden Bar](https://apps.apple.com/in/app/1452453066?see-all=reviews&platform=mac)
- [Dropover](https://dropoverapp.com) · [Daring Fireball 摇晃手势评价](https://daringfireball.net/linked/2026/05/15/dropover)
- [MenubarX](https://menubarx.app)
- [TrafficMonitor](https://github.com/zhongyang219/trafficmonitor) · [Wiki 显示设计](https://github.com/zhongyang219/TrafficMonitor/wiki)
- [Rainmeter](https://www.rainmeter.net) · [皮肤趋势：负空间与低密度](https://windowsforum.com/news/7-best-rainmeter-skins-to-transform-your-windows-desktop-in-2025.371978)
- [火绒弹窗拦截指南](https://bbs.huorong.cn/thread-163864-1-1.html)
- [Forest](https://forestapp.cc) · [Forest 式计时器拆解](https://vp0.com/blogs/forest-app-tree-growing-focus-timer-swiftui)
- [fooView 拖拽截图演示](https://www.bilibili.com/video/BV1AV4y1B7Yv) · [钉钉快捷入口开放平台](https://open.dingtalk.com/document/org/quick-configuration-entry)
- [OpenPets](https://openpets.dev) · [DesktopPet.app](https://desktoppet.app)
