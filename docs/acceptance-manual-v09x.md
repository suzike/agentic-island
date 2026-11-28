# 真机验收清单（v0.9.x 开发树 · 人工执行）

> 自动化门禁（typecheck / 83 个离线测试 / audit:contrast / audit:super / audit:startup / audit:super-mcp / bench:ui）已全绿。
> 本清单是**自动化替代不了**的部分：真机、真实凭据、真实体验。逐项执行并勾选；任何一项不符，回开发修。

## A. 需求闭环（M4，需 Polarion 生产凭据）

1. [ ] Studio → mbd 模板「Polarion 需求变更雷达」→ 保存（官方 check 通过、.bak 生成）
2. [ ] 手动试跑一轮（两步确认）：Agent 经 MCP 拉取 SPE23_LP1_TM_001 变更，回问卡以 `LPTM-<id>｜<标题>｜<摘要>` 行收口；岛卡片出现结构化 Chip
3. [ ] 用「需求→实现→回写」模板建链（触发事件改为手动试跑验证），核对：Agent 写 targetVersion 前先读合法枚举；读回输出 `polarion.done`
4. [ ] 岛侧读回验证命令（按 readbackScript 模板自建）退出码 0；证据卡 requirementIds 打标正确
5. [ ] 全程确认：岛自身没有任何直接写 Polarion 的调用（审计 reading 只读）

## B. 信任阶梯真机走梯（WP-6）

1. [ ] 对一条真实规则：L1 → 降到影子（L0）：确认 rules.json 改写有 .bak、影子 agent access=read、tell=never、channels 删除
2. [ ] 影子轮次运行：岛侧无响铃无置顶（近况灰显）；中台侧影子轮有真实 token 消耗（预算面板可见）
3. [ ] 影子证据（verify-gate diff）在信任面板可见 → 人工确认升回 L1：to 恢复真 agent、备份再生成
4. [ ] 连续制造 2 次验证 fail：第二次触发「1 小时 2 次自动降级需人工确认」横幅；skip 场景（非 git 目录）确认**不**降级

## C. 拍板 MCP（M5，接入真实 Agent 客户端）

1. [ ] 按 README 示例把 `--super-mcp` 配进 Claude Code（或 Codex）的 mcpServers
2. [ ] Agent 会话内 list_decisions → get_decision（全文）→ answer（第一次无 confirm 被拒 → 带 confirm 成功）；岛 GUI 与 MCP 并存，GUI 卡片随中台回流消失
3. [ ] decisions.jsonl 恰好新增一行且裁决上下文齐全；健康分/复盘流水入账
4. [ ] （可选）`--mcp-token` 模式：错 token 被拒且不回显

## D. 长任务陪伴（WP-13）

1. [ ] 给一条真实规则配 watchFiles（如某仓库的日志文件）+ expectedMinutes=1
2. [ ] 真实轮次运行中：work 卡心跳文案「产物 N 分钟前仍在更新」→ 人为停写 3 分钟后变「疑似卡住」
3. [ ] 轮次终态触发完成提醒（响铃/弹岛一次）；冻结状态下确认静默

## E. 首链体验（产品会审 P1）

1. [ ] 全新机器视角：清空 rules.json 备份后从「新建第一条链路 · 仅手动」走通首链（目标 ≤30 分钟、不查文档）
2. [ ] 中途杀掉岛重开：草稿从原步骤续写
3. [ ] 保存前审查逐页核对 → 保存 → 确认没有自动试跑

## F. 启动与伴随体验

1. [ ] 重启电脑 → 岛自启：窗口可在约 1.5s 内交互（audit:startup 数字佐证），后台加载不打断操作
2. [ ] 夜间静默（如启用）：22:00 后 ask 卡只入队不响铃；次日 8 点战报横幅
3. [ ] 飞书通道（如启用）：空 answerers 警示横幅出现；补名单后横幅消失

## G. 已知留白（验收时知晓即可，不算缺陷）

- 循环拉起会话的激进审批档未做（默认常规，可选静默——只静默不放行）
- WP-10 多提供方 UI、预设管理器、健康分权重可调：spec 推迟项，等优先级拍板
- PromptsTab（提示词工作台）为并行会话功能线，以该会话验收为准
