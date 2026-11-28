# Agent Feed 开放规范（M6 · v1.3 · 北极星③）

> 目标：任何后台自主循环系统只要实现本规范定义的**提供方契约**，就能作为第二个「循环运行时」上岛——监控、拍板、验证门、健康分、领域包全部复用，渲染层零改动。
> 参考实现：`src/main/autoloop-provider.ts`（agent-autoloop v1.8.4 适配器）与 `src/main/super-demo.ts`（隔离演示）。本规范由这两份实现的公共面反推，随实现演进。

## 1. 提供方契约（Provider SDK）

提供方 = 实现 `SuperProvider`（**接口本体在 `src/main/super-agent.ts`**；`src/shared/protocol.ts` 持有快照/卡片/动作等共享类型面）并注册进 `SuperAgentStore` 的对象。必选与可选能力：

| 成员 | 必选性 | 语义 |
|---|---|---|
| `id` | 必选 | 运行时唯一 id（如 `autoloop`）；演示顶替用同 id |
| `snapshot()` | 必选 | 返回完整 `SuperAgentSnapshot`（纯读，不联网也可缓存+刷新） |
| `refreshAll()` | 必选 | 手动刷新触发点 |
| `onChange(cb)` | 必选 | 状态变更推送（store 层做 250ms 合并节流，provider 原始频率自定） |
| `answer / resolve / stopRun / ruleAction / ruleReplay / historyMore / why` | 可选 | 能力缺失时 UI 自动置灰并说明；**不支持就返回 `{ok:false, error}`，不要静默成功** |
| `keyNew / emitTest / secrets*` | 可选 | 事件发射能力（WP-12）；无则来源卡只读 |

## 2. 归一化硬规则（违反即打回）

1. **防御式取值**：上游协议承诺「新增字段不算破坏」——未知字段忽略、缺省置空、**永不抛错**；畸形用量显示「无数据」而不是 0，未上报轮数如实单列。
2. **字段名以实现为准**：不照抄对方的文字文档；权威源是上游代码（autoloop 的先例：runs 键 `id`、时间戳驼峰、tokens 在 `usage.input+output`、lines 用 `every/next`）。
3. **不可信文本**：卡片/事件文本是外部输入——渲染层只按纯文本渲染，不进 Markdown/不执行；链接只经显式点击走 `openExternal`（主进程仅放行 http/https）。
4. **自由回答只走 HTTP JSON 体**回传给运行时，**绝不拼进 CLI 命令行**（注入面）。
5. **终态 fact 类型**：终态是 `finish`/`cancel` 语义（不存在 `result`/`ask`）；run 消失于 active 集也算终态。

## 3. 生命周期与装配

- `superStore.register(provider)`；多提供方并存时快照按 provider 聚合，`decisions/work/rules/history` 各自带 `provider` 字段。
- 懒启动：板块未启用时 provider **零轮询零请求**（autoloop 先例）。
- 隔离演示：审计/截图实例用演示 provider **同 id 顶替**真实拉取——第二运行时也必须能被顶替（测试性硬要求）。
- 凭据：provider 自管（DPAPI 库/env），**绝不进快照、日志、Profile 或 MCP 响应**。

## 4. 推送与规模

- 在线增量（SSE/WebSocket）优先，变更秒级可见；轮询退为兜底并按 12× 间隔退避。
- 列表规模红线：卡片/轮次/规则每页 8+展开；事实环形队列（动画 12、查询黑匣子 2000）；推送节流 250ms 由 store 统一处理。
- 动画红线：只允许 transform/opacity；岛收起停全部无限动画。

## 5. 第二运行时上岛清单

1. 实现 `SuperProvider`（归一化到 `SuperAgentSnapshot`）。
2. `superStore.register()` + 设置分区加连接卡（地址/密钥形态自定，走 DPAPI）。
3. 能力缺失项如实置灰；通过 `npm run audit:super` 跳转回归 + 注入不变式用例。
4. 拍板/验证门/健康分/领域包自动可用——不为本运行时新开 UI 分区。

## 6. 版本化

本规范随 `SuperProvider`/`SuperAgentSnapshot` 演进；破坏性变更须更新本文件并保持演示顶替路径可用。M5 的拍板 MCP（`list_decisions/answer/resolve`）是本规范在「岛作为被集成方」方向的镜像接口。
