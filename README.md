<div align="center">

<img src="docs/logo.svg" alt="Agentic-Island" width="128"/>

# Agentic-Island

**常驻 Windows 屏幕顶部的 AI Agent 监控、审批与个人工程工作台**

在 Claude Code、Codex、本地终端、项目任务、知识资料和资讯之间，
建立一条可观察、可审批、可执行、可复盘的桌面工作链路。

[![Release v1.15.0](https://img.shields.io/badge/release-v1.15.0-e89a2e)](https://github.com/suzike/agentic-island/releases/tag/v1.15.0)
![Windows](https://img.shields.io/badge/Windows-10%20%2F%2011-241d3d?logo=windows&logoColor=f5b45c)
![Electron](https://img.shields.io/badge/Electron-44-241d3d?logo=electron&logoColor=f5b45c)
![React](https://img.shields.io/badge/React-19-241d3d?logo=react&logoColor=f5b45c)
![TypeScript](https://img.shields.io/badge/TypeScript-5.7-241d3d?logo=typescript&logoColor=f5b45c)
[![License](https://img.shields.io/badge/license-MIT-e8862e)](LICENSE)

<img src="screenshots/ask-v1150.png" alt="Agentic-Island v1.15.0 · 问答：按内容自适应渲染指标、卡片、表格与图表，并支持一键导出" width="880"/>

</div>

---

## 产品定位

Agentic-Island 不是一个聊天窗口的桌面外壳。它解决 AI Agent 真正进入日常工程工作后产生的四类问题：

| 问题 | 解法 |
|---|---|
| **过程不可见** | Agent 在哪个项目、执行什么工具、是否等待回复，在屏幕顶部持续可观察 |
| **高风险操作失控** | 文件修改、Shell、MCP 与危险命令，在关键节点由人裁决 |
| **工作上下文割裂** | 资讯、任务、仓库、终端、便签与 Agent 会话围绕同一项目流转 |
| **成果没有沉淀** | 执行记录、情报简报、每日复盘与知识资料成为下一轮工作的上下文 |

窗口常驻屏幕顶部，空闲时收起；需要审批、提醒或用户主动唤出时展开。打开网页、文件、文件夹、会议或原生文件对话框前，应用会主动收起并暂时取消最高层级，避免覆盖外部目标窗口。

## v1.15.0 · 精读批注 / 公众号排版 / 杂志精排 / 知识卡片

把「收藏一篇文章」走完到「发布出去」：在 Markdown 工作台里精读、批注、精排，然后一键复制到公众号或排成小红书竖版知识卡。

- **精读批注（内嵌原文）**：预览区右键即精读——选中文字可划线（五色）、写笔记、备注、就这段提问、AI 批注、提金句；未选中则整篇总结要点、提炼金句、术语表、行动清单、起草读后感。批注以可读可手改的围栏内嵌进原文，复制到任何工具都原样带走。
- **一键复制到微信公众号**：三档排版（原文素排 / 美化主题 / 精排）× 六套主题，预览渲染的就是要复制的同一段 HTML；按公众号官方规范生成（全内联样式、压缩输出、外链转脚注），附兼容性自检与复制读回校验。
- **AI 杂志级精排**：AI 只产出排版指令（栏目/导语/章节/引文/强调/数据卡/划重点），原文一字不改；引文与强调必须逐字摘自原文，锚点不在原文的指令直接丢弃并如实列出。
- **一键知识卡片**：AI 把文章编成封面 + 要点页 + 结尾页的竖版组图，1080×1440 画布导出 2160×2880 高清 PNG；四套版式语言（静纸/实证/墨黑/杂志白）、逐页可编辑、机器门禁（越界/碰撞/塌陷逐页检测）、内置思源宋黑子集字体（任何机器都有真粗体衬线标题），导出后一键打开文件夹。无模型可用「示例」脚本预览。
- **验证**：115 个离线测试（新增文档模型 / 精排指令 / 卡片脚本三套，130+ 断言）、typecheck、build 通过；隔离 Electron 审计全链路通过（右键精读 → 划线写入 → 批注内嵌 → 公众号复制读回校验 → 卡片 2160×2880 落盘逐张验证分辨率）；公众号 HTML 四种组合全部通过静态兼容性自检。

<p align="center">
  <img src="screenshots/studio-reading-v1150.png" alt="精读右键菜单：五色划线 · 写笔记 · 备注 · 提问 · AI 批注 · 金句与整篇精读动作" width="31%"/>
  <img src="screenshots/studio-wechat-v1150.png" alt="公众号导出面板：同源预览、三档排版、六套主题与兼容性自检" width="31%"/>
  <img src="screenshots/studio-cards-v1150.png" alt="知识卡片工坊：四套版式语言、逐页编辑与 2160×2880 高清导出" width="31%"/>
</p>

## v1.14.8 · X 长文评分 / 图片剪藏 / 便签底栏

实机反馈「X 长文评分总是失效」「X 文章剪藏丢图」「图片便签整列狂闪」「操作条藏得太深」的修复版。

- **X 长文评分**：全文模式从 RSS 前 30 条放宽到 100 条；先扫描所有长预览（最多 8 篇），长预览不足再抓全文，抓完仍不足 600 字的短推记入已筛列表，下一次从更早条目继续——不会再被连续短推饿死。失败不再静默跳过，分区常驻显示检查数、评分篇数、S/A/B/C 分布与失败原因；兼容 `85/100`、`85 分`、只给 grade 等模型输出，思考预算被占满时自动降级重试。隔离实例真实评分复验：一次检查 8 条、评分 8 篇（A 4 / B 1 / C 3），新增 3 篇 A 级。
- **X 文章完整剪藏**：修复真实 X Article 的 `entityMap` 数组形态、`media_entities` 图片映射与 `cover_media` 封面字段，并按 Unicode code point 处理行内样式偏移；实测 `x.com/heyshiwen/status/2128479514158322135` 得到 13.6k 字正文 + 5 张图（1 封面 + 4 正文图），不再丢图。`/i/article/<id>` 公开镜像无全文时明确报错，不拿短摘要冒充全文。
- **便签底栏回归**：操作条回到卡片底部，不再藏在右上角「更多」入口；底栏高度常驻、悬停只改透明度，既不盖正文，也不会撑高卡片触发瀑布流重排。
- **验证**：112 个离线测试、typecheck、build 通过；`audit:notes` 验证悬停显示操作条时卡片高度不变、图片便签阅读 900ms 内列表 DOM 变更 0 次；隔离实例真实验证 X 评分与 X Article 剪藏落库。


媒体能力的逐项对标（含仍明确没做的场景/来源模型、云分享、动态遮罩）见 [docs/MEDIA_TOOL_BENCHMARK.md](docs/MEDIA_TOOL_BENCHMARK.md)。

### 拍板 MCP

把岛上的「待拍板卡片」（循环分区 ask/notice）经 Model Context Protocol（stdio）交给外部 AI Agent 代为处理：Agent 在自己的会话里列卡、读全文、回答或结案，等同本人在岛拍板，裁决照常进裁决日志与健康分。开发版随岛进程以无头模式启动（与常驻 GUI 并存，不抢单实例锁）：

```
Agentic-Island.exe --super-mcp [--mcp-token <共享密钥>]
```

在 Claude Code / Codex 的 mcpServers 里这样接（`command` 指向安装后的 exe，路径按实际安装位置调整）：

```json
{
  "mcpServers": {
    "agentic-island": {
      "command": "C:\\Program Files\\Agentic-Island\\Agentic-Island.exe",
      "args": ["--super-mcp", "--mcp-token", "换成你自己的共享密钥"]
    }
  }
}
```

安全两模式：默认「本机信任」（stdio 对端即本机用户，零配置）；带 `--mcp-token` 即为「共享密钥」模式，除 initialize 外每个请求必须带相同 `params._meta.token`，否则 -32001 拒绝（恒时比较，错误不回显期望值）。工具四个：`list_decisions`（摘要，正文截 300 字）、`get_decision`（不截断全文+link/规则/事项上下文，拍板前必须先读它）、`answer` / `resolve`（必须二次 `confirm:true` 才真执行）。隔离审计：`npm run audit:super-mcp`。

## 界面一览

截图来自 `npm run docs:capture` 与隔离审计（`audit:event-format`），均启动当前 Electron 构建、写入隔离演示数据后自动采集，不包含个人配置、真实问答、密钥或本地文件内容。图中主题为浅色预设「冰川控制中心」（冷蓝浅色玻璃）；终端、录屏工坊等自带独立暗色工作区的界面仍按各自设计呈现。

<table>
<tr>
<td width="50%" align="center"><img src="screenshots/ask-v1150.png" alt="问答工作台"/><br/><b>问答</b><br/><sub>分析流式/停止 · 上一版对比 · 终端现场 · 本机 Agent 权限/技能 · 会话分支</sub></td>
<td width="50%" align="center"><img src="screenshots/shortcuts-v1150.png" alt="快捷工程工作流"/><br/><b>快捷</b><br/><sub>项目上下文 · 12 条工程工作流</sub></td>
</tr>
<tr>
<td width="50%" align="center"><img src="screenshots/todos-v1150.png" alt="智能待办工作台"/><br/><b>待办</b><br/><sub>计划 · 看板 · 任务属性 · AI 执行辅助</sub></td>
<td width="50%" align="center"><img src="screenshots/notes-v1150.png" alt="灵感便签知识工作台"/><br/><b>灵感便签</b><br/><sub>Markdown · 双链 · 模板 · 知识工具</sub></td>
</tr>
<tr>
<td width="50%" align="center"><img src="screenshots/news-v1150.png" alt="资讯情报工作台"/><br/><b>资讯</b><br/><sub>观察清单 · 信号处置 · 情报雷达</sub></td>
<td width="50%" align="center"><img src="screenshots/review-v1150.png" alt="每日复盘与工作洞察"/><br/><b>复盘</b><br/><sub>活动流水 · 日报周报 · 效率洞察</sub></td>
</tr>
<tr>
<td width="50%" align="center"><img src="screenshots/loop-v1150.png" alt="循环：后台自主 Agent 循环的监控与拍板"/><br/><b>循环</b><br/><sub>计划库与计划图 · AI 编排 · 验收证据 · SSE 实时</sub></td>
<td width="50%" align="center"><img src="screenshots/recording-v1150.png" alt="专业录屏工坊"/><br/><b>录屏</b><br/><sub>原生清晰度 · 原始采集 · 导出期运镜/光晕/角标 · 自动剪空白</sub></td>
</tr>
<tr>
<td colspan="2" align="center"><img src="screenshots/settings-v1150.png" alt="设置与主题系统" width="70%"/><br/><b>设置</b><br/><sub>供应商隔离 · 连接诊断 · 多显示器 · 主题</sub></td>
</tr>
</table>

<div align="center"><img src="screenshots/terminal-v1150.png" alt="PowerShell ConPTY 可恢复开发工作区" width="880"/><br/><b>终端</b><br/><sub>现场恢复 · 历史分组清理 · 项目任务 · AI 诊断 · 隐私快照</sub></div>

## 功能全景

### 13 个主分区

| 分区 | 当前能力 |
|---|---|
| **Agents** | Claude Code/Codex 会话聚合；运行、等待、审批、完成状态；风险分级；允许/拒绝；拒绝理由回传；git 变更小结；跳回原终端；会话时间线；审批策略自动放行与本会话放行；模型与上下文占用显示 |
| **循环** | 后台自主 Agent 循环（[agent-autoloop](https://github.com/KKKKhazix/agent-autoloop)，任意 CLI Agent 可被调度）的监控、拍板、编排与验收：**流水线可视化**（七阶段系统管道 + 每规则一行拓扑，动画由真实 SSE 事实驱动，多事件并行可看分流）；**可视化编排工作台**（事件来源/规则回路/Agent/通道/全局表单化，官方 check 校验、自动备份、热载生效，**路由体检 + 事件试投**列出断链/重叠/自触发且不发送真实事件；**通用事件接入**把任意 JSON 按路径映射成 type/subject/id，经本机入站口与来源密钥触发规则）；**计划控制平面**（Plan IR、版本库、部署/回滚、规则→计划版本绑定、计划库与可点节点 Inspector）；**AI 编排**（本机 Claude/Codex 规划，plan.json/工作区时间线可见、可停止、可多轮修订，支持 1–5 条规则 Bundle 与候选验收编辑）；**统一 Run Trace 与验收包**（命令/产物/JSON/读回/git/人工裁决，失败可生成反馈建议并一键带回修订）；待拍板卡片（选项/推荐/自由回答、30 分钟琥珀升级、**投递失败告警**）；SSE 增量流实时（断线退避重连、水位持久化、缺口提示、按 seq 续读）；进行中轮次（Agent 名/重试等待/停止中/会话深链）；规则暂停/恢复/立即运行/**补跑跳过事件**（两步确认）；被跳过事件列表与别处定时任务；用量（未上报轮数如实单列）；复查倒计时；why 时间线；新卡与命令审批同权重置顶提醒；完成轮次进复盘流水；分页与推送节流适配规模；本机中台自动发现、多实例隔离、未装一键复制安装命令、无密钥只读降级；Provider 能力（含检查点/交接）如实声明 |
| **验收** | 计划审阅仍在此进行（Markdown 方案、批准/带理由打回、等待时长、终端定位）；会话结束自动留档最后回复、变更文件与计划原文，按「计划 → 实际改动 → 未验证项」对照；改动按会话基线归属（不含你之前的未提交改动，会话期间提交掉的文件也计入并标「已提交」），计划外判定按**路径级**（精确文件/目录/同名文件，不再用全文子串），验证命令判定走共享规则——覆盖前端/后端工具链、MATLAB/Simulink 回归（`matlab -batch`、`runtests`、`sltest`、`slcoverage`）、C/C++ 构建与测试（cmake/make/ctest/gcc/clang-tidy/cppcheck）与 CANoe，并支持全局/按项目补充规则；验证记录带真实退出码/耗时，失败命令直接进未验证项；**项目级门禁**（验证必须全部退出 0、最少验证条数、受保护路径不得改动）未满足时「标记已验收」要二次确认，确认后留痕；未验证项可一键整理成追问，复制或按会话 id 续跑（`claude --resume` / `codex exec resume`）让它补齐，续跑证据并回原记录且只看每条命令的最新结果；计划项可一键转待办（带验收标准），整条验收可导出 Markdown 凭证存便签，凭证会抽出计划/路径/回复里的需求编号（`SWR-123`、`SourceID:` 等）做需求追溯；记录支持项目筛选、全文搜索与二次确认批量删除 |
| **问答** | OpenAI 兼容云模型（含 Ollama / LM Studio 本地端点预设）、Anthropic Messages API 与本机 Claude Code/Codex；供应商/账号原子切换与回答模型标记；15 种单轮回答方法与本地智能推荐；23 种附着气泡的深度分析；会话分支树与任意节点 Fork；长期记忆、持续指令和上下文钉选/排除；多模型并行、共识与辩论；每条回答气泡内的连续追问支线；引用追问；对话写入知识库；会话导出 Markdown；动态灵感推荐；**回答按内容自适应可视化**（卡片/指标/表格/对照/时间线/图表/语义提示，图表可切换、折线读数、表头排序、长文展开）与**一键导出杂志级卡片**（5 种画布 × 3 版式 × 4 配色，长内容自动分页，2× 高清 PNG） |
| **提示词** | 分组树与搜索；拼音改组名（选词不误保存）；变量填槽、版本对比、批量移组与回收站；复制或直发问答、终端 |
| **快捷** | 12 条内置工程工作流；自定义工作流；AI 生成流程；定时自动化（每日定时 / Agent 会话结束 / 番茄钟结束 / 会议前后触发，跑工作流、写待办或存便签，错过自动补跑）；输入、剪贴板、AI、Shell、打开、Agent、岛动作、确认步骤；变量插值；仓库上下文；危险命令强制确认；外部变量（AI 输出/剪贴板）插值强制确认；执行日志与项目归档 |
| **待办** | 时间线、看板、今日计划、完成视图；优先级、状态、标签、项目、依赖、验收标准、精力、预估/投入工时、重复、子任务、备注、置顶、归档；批量处理；Markdown 导入导出；日历会议 |
| **灵感便签** | Markdown 卡片；富文本快捷工具；模板、闪念、日记、放映；标签、颜色、星标、稍后读、锁定、回收站、批量管理；Wiki 双链、反向链接、关系图；快照；桌面便签；AI 生成与语义检索 |
| **资讯** | RSS/Atom 聚合；正文抓取；AI 评分、分类、摘要；精选、信号、雷达、全部、日报、主题、收藏；关键词观察清单；影响/时间判断；多源 AI 综合；关联文章；转待办；项目情报资产 |
| **复盘** | 今日工作地图；待办、Agent 活动、git 改动与验收处置汇总（已验收/待核对、补验证次数、未验证项）；AI 日报/周报；工作节律、项目与专注洞察；番茄统计；成果保存到便签；成长记录 |
| **仓库** | 本地 Git 仓库状态；分支、提交和改动概览；GitHub 热门、我的仓库、搜索、README 摘要与收藏；可选 Token |
| **终端** | 基于 `@lydell/node-pty` 的真实 Windows ConPTY；多会话与重启恢复；PowerShell 5.1/7、CMD、WSL；项目工作区、启动任务、任务扫描和 Git 上下文；持久历史（按会话分组批量清理）、退出码与耗时；输出搜索/折叠；路径拖入/点击；危险命令确认；加密环境配置；AI 诊断、交接与下一步；隐私快照；工作区导入导出 |
| **设置** | 运行状态；hooks 接入；7 套内置 OKLCH 主题与自定义主题设计器；宽度、底部倒角四档、字体、缩放、大小和全屏（铺满物理显示器）；通知音；多显示器（真实显示器列表 + 热插拔/DPI 自适应）；开机启动；CalDAV/ICS；**飞书远程审批（Agent/Plan 卡片、规则远控、白名单、dry-run 测试、启停）**；按供应商隔离的模型/密钥配置与在线模型同步；自动化规则；勿扰；桌面挂件与迷你条；审批策略规则与审计流水；验收规则与门禁（补充验证命令、退出码/条数要求、受保护路径，全局与按项目）；自动更新检查与安装 |

### 全局工具

| 工具 | 能力 |
|---|---|
| **命令面板** | 跨分区、动作和主题检索；<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>K</kbd> 全局唤出 |
| **闪念胶囊** | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd> 快速记录，AI 判断进入待办、便签或问答 |
| **第二大脑** | 跨便签、问答、复盘、资讯和剪贴板统一检索；支持关键词与向量语义排序 |
| **本地知识库** | 独立 Embedding 地址/模型/密钥；接入文件夹、文件、网页和问答会话；支持常见源码/文本、PDF、DOCX；回答、完整分支或框选片段可直接沉淀；分块、向量索引、引用问答、Wiki 概览与重建索引 |
| **Markdown 工作台** | 本地打开/保存；编辑、分栏、阅读模式；查找替换；目录；快照；Zen；PDF/HTML/文本导出；AI 写作工具 |
| **截图工坊** | **应用内框选**（含滚动长截图 · 钉屏到桌面）、**自动截图历史**（最近 120 张，可载入/定位）、**取色器 + 放大镜**、**零摩擦保存**、无损保存、12 种画框（玻璃/macOS/浏览器/Windows/终端/极简/渐变描边/霓虹/暗夜/网格纸/拍立得/原图）、背景模式（渐变/纯色/原图虚化/透明）、画幅（原始/1:1/4:3/16:9/3:4/4:5/9:16）、圆角/阴影/内边距（0 = 无边框）、标题与副标题、倒影、11 种标注、**文字卡片**、**标尺/参考线**、**批量美化**、**1x 原像素合成与 2x/3x 放大导出**、**本地离线 OCR**、OCR/视觉分析、发送问答、**局域网分享链接** |
| **专业录屏工坊** | 显示器/窗口/区域录制；**默认跟随屏幕原生画幅**；画布合成或**原始画面采集**（跳过合成、实测 30fps 原生画质）；**实际 FPS/丢帧/编码器实时统计**；**12 个“我的场景”预设**；**最多 4 路多画面同时合成**；鼠标聚焦运镜（录制时实时，或**留到导出期按光标轨迹重建**，运镜点可人工编辑，支持**点击强调**）；**导出期光标光晕与按键角标**；**按轨迹自动剪除发呆/等加载空白**；音频混合 + **人声高通/压缩/总线限幅**；**OBS 虚拟摄像头**；**目标跟踪马赛克/模糊**；分块落盘与恢复；三轨时间线；真实转写、**双语字幕**与 AI 粗剪；工程库；MP4/WebM/GIF/MP3、多档压缩、分辨率/帧率和可开关字幕轨；**导出后读回自检、LAN 分享与自定义上传流水线** |
| **屏幕分析** | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>A</kbd> 捕获当前屏幕并交给视觉模型分析 |
| **录屏工坊** | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>R</kbd> 直接打开录屏工作台 |
| **工程计算** | 多行表达式、变量跨行引用、数学函数、统计与温度换算 |
| **学习中心** | 便签间隔重复复习、技术雷达和学习状态管理 |
| **专注与自动化** | 番茄钟、专注静默、会议勿扰、晨间简报、晚间复盘、会后记录规则 |
| **迷你条与桌面挂件** | 时钟、Agent、待办、会议、AI 提点、GitHub 热门、媒体控制、歌词和自定义内容轮播 |

### 待办 AI 工具集

待办原有的手动新增、编辑、提醒、重复、子任务和完成流程全部保留；AI 作为增强层提供：自然语言建任务、批量规划、日程编排、聚焦建议、站会摘要、周计划、逾期诊断、风险检查、任务澄清、相似任务合并、SMART 改写、自动标签、工时估算、四象限分析与子任务拆解。

## 架构与数据流

### 总体架构

<div align="center"><img src="docs/architecture.svg" alt="Agentic-Island 总体架构图" width="1100"/></div>

Electron 主进程掌握系统权限、网络、终端、文件对话框和持久化；preload 只暴露 [IslandBridgeApi](src/shared/protocol.ts) 定义的类型化能力；React 渲染进程不直接访问 Node API。详细模块说明见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

### 问答会话增强管线

<div align="center"><img src="docs/conversation-pipeline.svg" alt="问答会话分支、上下文、多模型协作与知识沉淀管线" width="1100"/></div>

活动分支、归档分支、长期记忆和持续指令分别持久化。每次主会话请求统一经过上下文组装器，再进入云模型、本机 Agent 或多模型讨论；可选的单轮回答方法在此处注入，发送后立即恢复默认。本机 Claude/Codex 显式接收当前岛内分支上下文，不依赖 CLI 的全局最近会话。回答下的继续追问保存在该气泡的 `followups` 支线中；23 种方法生成的分析、候选回答与多模型汇总附着到目标回答，不会自动进入主会话历史。所有异步结果按稳定分支 ID 回写，持久化前清除临时生成状态。回答、完整分支和框选片段可通过主进程写入本地向量知识库。

### 录屏合成与交付

<div align="center"><img src="docs/recording-pipeline.svg" alt="录屏来源、合成、分片落盘、剪辑与导出管线" width="1100"/></div>

录屏预览与真实录制共享同一个 Canvas 合成循环。来源实际帧尺寸、自定义区域、比例适配、动态运镜和定位框最终收敛为同一组源裁剪参数；Canvas 输出进入 MediaRecorder，分片顺序写入磁盘会话，再由内置 FFmpeg 完成剪辑、字幕和多格式导出。

### 渲染层设计系统

渲染层全部视觉收敛在 `src/renderer/src/ui/`（Apple 设计语言 × OKLCH 主题变量）：

| 模块 | 职责 |
|---|---|
| `tokens.ts` | 填充制层级（`fill` 阶梯、`hairline` 发型线）、Apple 圆角阶梯、iOS label 四级墨色、SF 排版；颜色全部消费 OKLCH 主题变量，6 套主题与自定义主题自动跟随 |
| `components.tsx` | Button / Card / Chip / Input / Segmented（滑动 thumb）/ Switch（白钮）/ Group（inset grouped）等共享组件 |
| `motion.ts` | framer-motion 动效预设：入场、浮层弹出、列表 stagger、iOS 透明度按压 |
| `icons.ts` | lucide-react 语义图标表 |

### Agent 通信通道

<div align="center"><img src="docs/agent-channel.svg" alt="Claude Code 与 Codex 接入和审批闭环" width="1100"/></div>

- Claude Code 通过生命周期 hooks 进入本地桥：`PreToolUse` 只上报活动，`PermissionRequest` 才在真正需要授权时阻塞到用户裁决。
- 转发器读取 `~/.agentic-island/bridge.json` 中的随机端口与 token；岛未运行时 fail-open。
- Codex 以 rollout 日志跟随为稳定监控主路；桌面端 hooks 可提供审批，CLI 日志跟随不伪造审批能力。
- 拒绝理由会返回 Agent，形成可继续调整方案的 steer 闭环。

### 项目工作闭环

<div align="center"><img src="docs/workbench-loop.svg" alt="资讯、待办、快捷执行与复盘的项目闭环" width="1100"/></div>

项目工作台不替代各模块原有功能。未选择项目时，资讯、待办和快捷仍可独立使用；选择项目后，它们通过稳定 `projectId` 共享目标、仓库路径、执行记录和成果引用。

### 外部应用让位

<div align="center"><img src="docs/external-yield.svg" alt="灵动岛打开外部窗口时的让位流程" width="1100"/></div>

所有网页、文件、文件夹、会议、本地 Markdown、PowerShell 目录选择和原生文件对话框入口统一经过让位控制器：收起面板、开启点击穿透、释放焦点和最高层级，再打开外部目标。普通目标只恢复顶部入口，文件对话框则在关闭后恢复置顶。

## 安装与启动

### 安装包

前往 [GitHub Releases](https://github.com/suzike/agentic-island/releases/latest) 下载：

```text
Agentic-Island-Setup-1.15.0.exe
```

当前安装包未做商业代码签名，Windows SmartScreen 可能显示未知发布者。请仅从本仓库 Releases 下载并核对发布页中的 SHA-256。

### 从源码运行

环境：Windows 10/11 x64、Node.js 22 或更高版本、npm。

```powershell
git clone https://github.com/suzike/agentic-island.git
cd agentic-island
npm install
npm run dev
```

开发时不希望自动安装全局 Agent hooks：

```powershell
$env:AIISLAND_SKIP_HOOKS='1'
npm run dev
```

### AI 配置

在「设置」中可配置 OpenAI 兼容 `/chat/completions` 端点，也可选择 `Claude` 直连 Anthropic 原生 `/v1/messages`。当前内置 OpenAI GPT-5.6 Sol/Terra/Luna 与 Claude Sonnet 5、Opus 4.8、Fable 5、Haiku 4.5；DeepSeek V4、Kimi Code 和 Kimi 开放平台保持各自协议参数。Kimi For Coding 会员密钥请选择 `Kimi Code`（`https://api.kimi.com/coding/v1`，固定 `kimi-for-coding`、`kimi-for-coding-highspeed`、`k3`）；Moonshot AI 开放平台密钥请选择 `Kimi 开放平台`（`https://api.moonshot.cn/v1`）。每个供应商和账号的模型、Base URL、API Key 独立保存，支持发现模型的供应商可通过 `/models` 获取账号实际目录；误填完整 Chat Completions/Messages 地址会自动归一。知识库另有独立 Embedding 连接，不随问答模型切换。所有 API Key 经 Electron `safeStorage` 使用 Windows DPAPI 加密。

本地 Agent 问答和快捷工作流需要系统中可直接调用 `claude` 或 `codex` CLI，并继承它们本身的登录状态、技能、MCP 和项目说明文件。

Codex 首次接入或在 hook 定义变化后，会要求通过 `/hooks` 信任新增 hook；这是 Codex 自身的安全机制。信任后，命令审批只在 Codex 真正弹出授权时由岛接管。

### 日历

支持 CalDAV 和 ICS。飞书用户可在飞书桌面端日历设置中生成 CalDAV 账号，并在「设置 → 日历」中填写服务器、用户名和专用密码。

## 快捷键

| 快捷键 | 动作 |
|---|---|
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>K</kbd> | 全局命令面板 |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>F</kbd> | 第二大脑检索 |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Space</kbd> | 闪念胶囊 |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>S</kbd> | 区域截图并进入美化工坊 |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>A</kbd> | 分析当前屏幕 |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>R</kbd> | 打开录屏工坊 |
| <kbd>Ctrl</kbd>+<kbd>K</kbd> | 岛内命令面板（输入框和终端除外） |
| <kbd>Ctrl</kbd>+<kbd>\\</kbd> 或 <kbd>Ctrl</kbd>+<kbd>\`</kbd> | 展开/收起灵动岛 |
| <kbd>Esc</kbd> | 关闭浮层或收起面板 |

## 本地数据与安全

| 数据 | 位置与保护 |
|---|---|
| 应用设置、任务、便签、模型配置 | Electron `userData/config.json`，可用时整体 DPAPI 加密，原子写入 |
| 自定义主题兜底 | `userData/themes.json`，不含凭据 |
| Agent 桥发现文件 | `~/.agentic-island/bridge.json`，随机端口与 token |
| 桥与 hook 诊断 | `~/.agentic-island/events.log` |
| 知识库索引 | Electron `userData` 下的本地索引目录，不上传 |
| 剪贴板 | 普通历史默认仅内存；收藏项可按设置持久化 |

安全基线：

- Bridge 仅监听 `127.0.0.1`，请求需要随机 token。
- hooks 转发器 fail-open，应用异常不会锁住 Agent CLI。
- `contextIsolation` 开启，渲染层不直接获得 Node 能力。
- 外网请求使用 Electron `net.fetch`，继承系统代理。
- 快捷工作流对危险 Shell/Git 命令强制二次确认，不能被「信任工作流」绕过。
- 不在仓库、日志或文档中写入 API Key、CalDAV 密码和 GitHub Token。

## 开发与验证

```powershell
npm run typecheck       # 主进程/preload/shared + renderer/shared 两套 TS 检查
npm test                # 全部离线、可重复测试脚本
npm run build           # electron-vite 三端生产构建
npm run audit:ask       # 隔离 Electron 验证问答方法与气泡分析交互
npm run audit:prompt-rename # 宽栏多选与窄栏管理：拼音合成、选词/取消、保存与读回
npm run audit:contrast  # 两主题：13 个主分区与 Studio、向导、预算及证据卡等逐视图测量
npm run audit:super-chain -- --both  # 空配置建链、断点续写、Profile 文件导入导出与未路由入口
npm run audit:super-plans            # 计划真实 IPC 入库→部署→绑定→计划库→计划图节点 Inspector
npm run audit:super-routing          # 编排工作台路由体检与事件试投（命中/无人接手）
npm run audit:event-format           # 任意 JSON → 路径映射 → 本机入站口真实 HTTP（401/映射/迁移）
npm run audit:feishu-approval        # 隔离 Electron：真实 lark-cli 身份 + dry-run 测试卡 + 配置启停
npm run audit:super-mcp              # MCP 8 工具与常驻 GUI 并存
npm run audit:super-matlab           # 可选：R2023b webwrite → 临时中台 → SSE → 真实排队轮次（不启动 worker）
npm run bench:ui        # 分别测主进程 CPU、GPU 进程 CPU、整树 CPU 和 GPU 引擎忙时
npm run audit:recording # 隔离实例真录一段，验证容器/元数据与应用内播放
npm run audit:screenshot # 隔离实例跑通截图工坊批量美化（含成品像素比对）
npm run bench:recording # 录屏导出基准：直通封装 / 软件编码 / 各硬件编码器
npm run audit:terminal  # 隔离 Electron 验证真实 ConPTY 交互与恢复
npm run audit:acceptance # 隔离实例跑通验收台「补验证 → 岛内续跑」全链路
npm run audit:installed # 安装版真实审批：岛上点“允许” → hook 收到 behavior=allow
npm run package         # 构建 NSIS 安装包到 dist/
npm run verify:package  # 隔离验证 unpacked、静默安装启动与卸载
npm run docs:capture    # 用隔离演示数据重新采集 README 真实截图
npm run demo:plan       # 向运行中的应用注入计划审阅演示
npm run probe           # hooks 接入诊断与事件跟踪
```

`npm test` 当前顺序执行 112 个离线脚本，自动排除 `test-real-claude.ts`。循环编排的专项覆盖包括验证门、冻结恢复、来源密钥、四语言发射片段、预设、向导中断续写及 Profile 审查；循环 v2 另覆盖 Plan IR/编译/版本库、多规则 Bundle、Run Trace/验收包、反馈建议、Provider manifest、路由体检与端到端集成；通用事件接入覆盖任意 JSON 路径映射、本机入站鉴权/事件 id 去重/失败日志/规则保存后对账；请求头安全边界覆盖非 Latin1 降级与 Headers 幂等包装；本机 Agent 覆盖斜杠命令/技能发现与展开、权限档位到 Claude/Codex 参数的映射；飞书远程审批覆盖卡片构造、白名单、nonce、去重、本地裁决、回调预检、收起才推与本机处理改卡。覆盖 Agent 生命周期、审批协议、验收台与会话基线、Codex 跟随与回收、语音输入误判、外部让位、日历、待办、快捷、终端工作区/项目扫描、Markdown、便签、资讯、复盘、供应商模型配置迁移、回答与分析方法目录、DeepSeek/Kimi/Anthropic 请求协议、录屏合成/会话/工程/FFmpeg 导出、局域网分享、MJPEG 推流、OBS 认证、目标跟踪、截图高清与滚动拼接、主题、向量、知识链接、RSS、知识库、附件外置、定时自动化、番茄钟、SRS、工程计算、验证命令判定、工作台迁移，以及循环分区的归一化/SSE 流/假中台端到端。`npm run audit:ask` 与 `npm run audit:terminal` 分别启动隔离 Electron 验证问答交互和真实 ConPTY 交互。

`.github/workflows/release.yml` 提供可重复的 Windows Release 门禁：在 GitHub Windows runner 上重新安装依赖、执行类型检查和全部离线测试、生成 NSIS 安装包与 SHA-256，并上传到指定草稿 Release 后发布。

### 目录结构

```text
src/main/                 Electron 主进程、桥、Agent、系统集成与本地数据
src/preload/              contextBridge 实现
src/renderer/src/         React 工作台、组件和纯逻辑
src/renderer/src/ui/      设计系统（令牌 / 共享组件 / 动效预设 / 语义图标）
src/shared/protocol.ts    主进程/preload/renderer 的唯一协议契约
src/hooks-bin/            Claude Code / Codex 转发脚本
scripts/                  诊断、演示、测试、文档截图
docs/                     架构说明与静态图
screenshots/              当前版本真实界面截图
```

## 已知边界

- 平台当前只支持 Windows；终端依赖 ConPTY。
- Codex rollout 日志跟随只提供监控，不能代替真实 permission hook。
- 安装包暂未使用商业证书签名。
- AI、embedding、GitHub 私有数据和 CalDAV 能力需要用户自行配置对应服务。
- 不同模型对结构化 JSON、视觉、长上下文和 embedding 的支持不同，应用会做解析容错，但不能消除上游模型限制。
- 桌面媒体标题、歌词和控制能力受播放软件对 Windows SMTC 的支持程度影响。

## License

[MIT](LICENSE)
