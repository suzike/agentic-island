// M6 Provider SDK 契约门禁（docs/agent-feed-spec.md §1 提供方契约 / §6 版本化的落地）。
// 四组判定（每条断言标注判定方式：源码扫描 / 运行时 / 文档门禁）：
//   ① 契约成员声明——spec §1 表格逐成员钉住声明位置。位置说明（如实）：spec 写「SuperProvider
//      （src/shared/protocol.ts）」，实现上接口本体在 src/main/super-agent.ts（spec 由两份参考实现的
//      公共面反推）；protocol.ts 持有的是三端共享面（SuperAgentSnapshot 快照类型 + super* 桥 API）。
//      本测试两处都断言：缺接口成员或缺共享面任一，门禁即报错。
//   ② 最小手写假 provider（实现全部必选 + answer/stopRun 两个可选）走一遍契约行为——运行时：
//      register 订阅（onChange）→ emit('change') 传播 → store.snapshot() 聚合（推快照）→ refreshAll
//      触发点 → 能力面（实现存在 / 缺失合法 / 不支持就返回 {ok:false,error}）。
//      250ms 合并节流：不在 super-agent.ts（store 是纯聚合、无定时器），在 src/main/index.ts 的
//      scheduleSuperPush；index.ts 顶层 import electron 不可 raw-node 直跑（且属本轮禁区），按 fallback
//      用源码扫描钉住存在性，局限如实声明。
//   ③ demo 顶替路径（spec §3「同 id 顶替」/ §6「保持演示顶替路径可用」）——源码扫描 super-demo.ts
//      实现全部必选成员；局限（如实）：super-demo.ts 顶层有无扩展名相对 import（'./autoloop-provider'），
//      raw node 不可直跑（工程约束 1），运行时实例化验证归 test-super-agent.ts 的假中台端到端。
//   ④ 文档门禁——docs/agent-feed-spec.md 存在且含「归一化硬规则」「第二运行时上岛清单」两节。
// 运行：node --experimental-strip-types scripts/test-super-provider-contract.ts

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EventEmitter } from 'node:events'
import { SuperAgentStore } from '../src/main/super-agent.ts'
import type { SuperProvider, SuperProviderData, SuperProviderStatus, SuperActionResult } from '../src/main/super-agent.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SUPER_AGENT = 'src/main/super-agent.ts'
const PROTOCOL = 'src/shared/protocol.ts'
const EMIT = 'src/main/super/emit.ts'
const DEMO = 'src/main/super-demo.ts'
const MAIN_INDEX = 'src/main/index.ts'
const SPEC = 'docs/agent-feed-spec.md'

const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')

let failed = 0
const ok = (cond: boolean, label: string): void => {
  if (cond) console.log(`  ✓ ${label}`)
  else { console.error(`  ❌ ${label}`); failed++ }
}
const scan = (rel: string, needle: string): boolean => read(rel).includes(needle)
const scanOk = (rel: string, needle: string, label: string): void => ok(scan(rel, needle), `${label}〔源码扫描 · ${rel}〕`)

async function section(label: string, body: () => void | Promise<void>): Promise<void> {
  const before = failed
  console.log(`\n—— ${label} ——`)
  await body()
  if (failed === before) console.log(`通过：${label}`)
}

// ================================================================
// ① 契约成员声明（spec §1 表格 → 源码逐成员钉住）
// ================================================================

await section('① 契约成员声明（spec §1：必选 id/snapshot/refreshAll/onChange）', () => {
  scanOk(SUPER_AGENT, 'export interface SuperProvider extends EventEmitter', 'SuperProvider 接口本体存在（EventEmitter 承载 change 推送）')
  // spec 名 → 实现名映射：snapshot()=store 聚合读；refreshAll()=逐 provider.refresh()；onChange(cb)=EventEmitter 'change' 订阅
  scanOk(SUPER_AGENT, 'readonly id: string', '必选 id：提供方唯一标识')
  scanOk(SUPER_AGENT, 'snapshot(): SuperAgentSnapshot', '必选 snapshot()：store 聚合快照（provider 侧对应 collect()）')
  scanOk(SUPER_AGENT, 'async refreshAll()', '必选 refreshAll()：手动刷新触发点')
  scanOk(SUPER_AGENT, "provider.on('change'", "必选 onChange：store.register 里订阅 provider 的 'change'（EventEmitter 即推送通道）")
  // 三端共享面（protocol.ts）：快照类型与渲染层推送桥——spec 所指「protocol.ts 的契约」即这一半
  scanOk(PROTOCOL, 'export interface SuperAgentSnapshot', '必选 snapshot()：归一化快照类型（三端共享契约）')
  scanOk(PROTOCOL, 'superSnapshot: () => Promise<SuperAgentSnapshot>', '必选 snapshot()：渲染层拉取桥 API')
  scanOk(PROTOCOL, 'onSuperSnapshot: (cb: (snap: SuperAgentSnapshot) => void) => () => void', '必选 onChange：渲染层推送桥 API（退订函数返回）')
})

const OPTIONAL: { name: string; checks: [string, string][] }[] = [
  { name: 'answer', checks: [[SUPER_AGENT, 'answer?(cardId'], [PROTOCOL, 'superAnswer']] },
  { name: 'resolve', checks: [[SUPER_AGENT, 'resolve?(cardId'], [PROTOCOL, 'superResolve']] },
  { name: 'stopRun', checks: [[SUPER_AGENT, 'stopRun?(runId'], [PROTOCOL, 'superStopRun']] },
  { name: 'ruleAction', checks: [[SUPER_AGENT, 'ruleAction?(rule'], [PROTOCOL, 'superRuleAction']] },
  { name: 'ruleReplay', checks: [[SUPER_AGENT, 'ruleReplay?(rule'], [PROTOCOL, 'superRuleReplay']] },
  { name: 'historyMore', checks: [[SUPER_AGENT, 'historyMore?('], [PROTOCOL, 'superHistoryMore']] },
  { name: 'why', checks: [[SUPER_AGENT, 'why?(runId'], [PROTOCOL, 'superWhy']] },
  { name: 'keyNew', checks: [[EMIT, 'async keyNew('], [PROTOCOL, 'superSourceKeyNew']] },
  { name: 'emitTest', checks: [[EMIT, 'async emitTest('], [PROTOCOL, 'superEmitTest']] },
  { name: 'secrets', checks: [[EMIT, 'secrets: Pick<SuperSecretsStore'], [PROTOCOL, 'superSecretsStatus'], [PROTOCOL, 'superSecretsSet']] }
]

await section('① 契约成员声明（spec §1：可选能力 answer…secrets，缺失合法但声明必须钉住）', () => {
  for (const m of OPTIONAL) {
    for (const [rel, needle] of m.checks) scanOk(rel, needle, `可选 ${m.name}：声明/桥 API 存在（${needle}）`)
  }
})

// ================================================================
// ② 最小手写假 provider 走契约行为（运行时）
// ================================================================

const NOW = 1_800_000_000_000

class MinimalFakeProvider extends EventEmitter implements SuperProvider {
  readonly id = 'fake-min'
  readonly label = '最小假提供方（契约测试）'
  collected = 0
  refreshed = 0
  status(): SuperProviderStatus {
    return { id: this.id, label: this.label, connected: true, live: false, hubDetected: false, mode: 'off', url: null, detail: '契约测试假提供方', keyConfigured: false, updatedAt: NOW }
  }
  collect(): SuperProviderData {
    this.collected += 1
    return {
      decisions: [{ id: 'fake-min:56', provider: this.id, cardId: 56, kind: 'ask', title: '契约测试 ask 卡', text: '选择一个选项。', options: ['A', 'B'], recommend: 0, rule: '契约规则', lane: 't1', about: null, link: null, createdAt: NOW - 60_000 }],
      work: [], rules: [], history: [], timers: [], spend: null, components: [],
      pipeline: { sources: 1, rules: 1, pausedRules: 0, queued: 0, retrying: 0, running: 1, unknown: 0, doneToday: 2, nothingToday: 0, attention: 1, timers: 0 },
      skipped: [], elsewhere: [],
      unrouted: [{ id: 1, source: 'shop', type: 'stock.low', subject: 'sku-1', summary: '无规则接手', at: NOW }],
      // 故意乱序（seq 2 在前）：store 聚合后必须按 seq 升序（渲染层播放稳定性）
      facts: [{ seq: 2, type: 'result', at: NOW }, { seq: 1, type: 'ingest', at: NOW - 1000 }]
    }
  }
  start(): void { /* 懒启动由宿主负责；本测试不依赖 */ }
  stop(): void { /* 幂等空操作 */ }
  async refresh(): Promise<void> { this.refreshed += 1; this.emit('change') }
  async answer(_cardId: number, _choice?: number, _text?: string): Promise<SuperActionResult> { return { ok: true, message: '假回答' } }
  async stopRun(_runId: number): Promise<SuperActionResult> { return { ok: false, error: '假提供方不支持停止' } }
}

/** 只读提供方：可选能力全部缺失（契约允许；UI 置灰）——顺带验证多提供方聚合（spec §3） */
class ReadOnlyFakeProvider extends EventEmitter implements SuperProvider {
  readonly id = 'fake-ro'
  readonly label = '只读假提供方（契约测试）'
  refreshed = 0
  status(): SuperProviderStatus {
    return { id: this.id, label: this.label, connected: true, live: false, hubDetected: false, mode: 'off', url: null, detail: '只读', keyConfigured: false, updatedAt: NOW }
  }
  collect(): SuperProviderData {
    return { ...SuperAgentStore.emptyData(), decisions: [{ id: 'fake-ro:1', provider: this.id, cardId: 1, kind: 'notice', title: '只读通知', text: '普通通知。', options: ['已处理'], recommend: null, rule: null, lane: null, about: null, link: null, createdAt: NOW }], pipeline: { sources: 1, rules: 0, pausedRules: 0, queued: 0, retrying: 0, running: 0, unknown: 0, doneToday: 0, nothingToday: 0, attention: 1, timers: 0 } }
  }
  start(): void {}
  stop(): void {}
  async refresh(): Promise<void> { this.refreshed += 1; this.emit('change') }
}

await section('② 最小假 provider 走契约（register / onChange 订阅 / 推快照 / refreshAll / 能力面）', async () => {
  const store = new SuperAgentStore()
  const min = new MinimalFakeProvider()
  const ro = new ReadOnlyFakeProvider()

  store.register(min)
  store.register(ro)
  ok(store.list().length === 2 && store.find('fake-min') === min, '[运行时] register → list()/find() 可见（注册即入契约）')

  // onChange 订阅链：provider emit('change') → store 原样再 emit（宿主 index.ts 在此之后做 250ms 合并推送）
  let storeChanges = 0
  store.on('change', () => { storeChanges += 1 })
  min.emit('change')
  ro.emit('change')
  ok(storeChanges === 2, "[运行时] onChange 订阅链：两个 provider 的 'change' 都传播到 store（订阅→推送语义）")

  // 推快照：store.snapshot() 聚合 collect() 的归一化数据
  const snap = store.snapshot()
  ok(snap.providers.length === 2 && snap.providers.some((p) => p.id === 'fake-min' && p.connected), '[运行时] snapshot.providers 聚合各 provider.status()')
  ok(snap.decisions.length === 2 && snap.decisions.every((d) => d.provider.startsWith('fake-')), '[运行时] snapshot.decisions 按 provider 聚合（多提供方并存）')
  ok(snap.pipeline.attention === 2 && snap.pipeline.running === 1, '[运行时] snapshot.pipeline 计数相加（attention 1+1=2）')
  ok(JSON.stringify(snap.facts.map((f) => f.seq)) === '[1,2]', '[运行时] facts 按 seq 升序重排（乱序输入 → 稳定输出）')
  ok(snap.unrouted.length === 1 && snap.unrouted[0].source === 'shop', '[运行时] unrouted 透传（WP-12 排错回路数据不断链）')
  ok(snap.updatedAt > 0, '[运行时] snapshot 带 updatedAt（主进程权威时间戳）')

  // refreshAll：手动刷新触发点，逐 provider.refresh()
  await store.refreshAll()
  ok(min.refreshed === 1 && ro.refreshed === 1, '[运行时] refreshAll() → 每个 provider.refresh() 恰好一次')

  // 能力面：实现的两个可选存在；缺失的保持 undefined（契约允许只读提供方，UI 置灰）
  ok(typeof min.answer === 'function' && typeof min.stopRun === 'function', '[运行时] 实现的两个可选能力（answer/stopRun）暴露为函数')
  ok((min as unknown as SuperProvider).resolve === undefined && (min as unknown as SuperProvider).why === undefined, '[运行时] 未实现的可选能力为 undefined（缺失合法，不抛错）')
  const answered = await min.answer(56, 0)
  const stopped = await min.stopRun(213)
  ok(answered.ok === true, '[运行时] answer 走通（返回 {ok:true}）')
  ok(stopped.ok === false && typeof stopped.error === 'string' && stopped.error.length > 0, '[运行时] 不支持的动作返回 {ok:false, error}（spec：不要静默成功）')
})

await section('② store 层 250ms 合并节流（spec §1「store 层做 250ms 合并节流」）', () => {
  // 事实（已核实）：节流不在 super-agent.ts（store 纯聚合、零定时器），而在 index.ts 的 scheduleSuperPush——
  // 首次立即推 + 250ms 尾窗合并（superPushPending 记账，providerChange 优先）。
  // 局限（如实）：index.ts 顶层 import electron，raw node 不可直跑（本约束也不允许改动它），
  // 故按 fallback 以源码扫描钉住节流存在；节流的**行为**等价验证由运行中岛的 audit:super 系列覆盖。
  scanOk(MAIN_INDEX, 'let superPushTrailing', '节流尾窗定时器存在（scheduleSuperPush 的 trailing 变量）')
  scanOk(MAIN_INDEX, '}, 250)', '250ms 合并窗口存在（尾窗定时器时长）')
  scanOk(MAIN_INDEX, 'let superPushPending', '合并记账变量存在（窗口内的后续变更只记 pending 不再推）')
  scanOk(MAIN_INDEX, "superStore.on('change', () => scheduleSuperPush(true))", "store 'change' → scheduleSuperPush 接线存在（provider 变更走节流推送）")
  scanOk(MAIN_INDEX, "safeSend('super-snapshot'", "推送出口存在（'super-snapshot' 事件给渲染层）")
  console.log('  ⓘ 判定方式：源码扫描（index.ts 不可 raw-node 直跑，行为级验证在运行中岛的 audit:super / audit:screenshot）')
})

// ================================================================
// ③ demo 顶替路径（spec §3 同 id 顶替 / §6 保持顶替可用）
// ================================================================

await section('③ demo provider 实现全部必选成员（顶替路径可用性）', () => {
  scanOk(DEMO, 'export class DemoSuperProvider extends EventEmitter implements SuperProvider', 'DemoSuperProvider 实现契约接口（extends EventEmitter 承载 change）')
  scanOk(DEMO, "readonly id = 'autoloop'", "同 id 顶替：演示 provider 用真实 id 'autoloop'（spec §3 测试性硬要求）")
  scanOk(DEMO, 'status(): SuperProviderStatus', '必选 status() 实现')
  scanOk(DEMO, 'collect(): SuperProviderData', '必选 collect() 实现（顶替时给渲染层合法形状）')
  scanOk(DEMO, 'start(): void', '必选 start() 实现')
  scanOk(DEMO, 'stop(): void', '必选 stop() 实现')
  scanOk(DEMO, 'async refresh(): Promise<void>', '必选 refresh() 实现')
  scanOk(DEMO, "emit('change')", "必选 onChange 机制实现（'change' 推送）")
  scanOk(DEMO, 'normalizeAutoloopState(', '演示 fixture 走真实归一化路径（演示路径=归一化回归，spec 参考实现同源）')
  for (const m of ['answer', 'resolve', 'stopRun', 'ruleAction', 'ruleReplay', 'historyMore', 'why']) {
    scanOk(DEMO, `async ${m}(`, `演示 provider 实现可选能力 ${m}（顶替时 UI 不置灰）`)
  }
  console.log('  ⓘ 判定方式：源码扫描。局限（如实）：super-demo.ts 顶层有无扩展名相对 import（\'./autoloop-provider\'），')
  console.log('    raw node 不可直跑（工程约束 1）；运行时端到端由 test-super-agent.ts 的假中台覆盖 AutoloopProvider 同一接口。')
})

// ================================================================
// ④ 文档门禁（spec 文档本身）
// ================================================================

await section('④ 文档门禁（docs/agent-feed-spec.md）', () => {
  let spec = ''
  try { spec = read(SPEC) } catch { spec = '' }
  ok(spec.length > 0, '[文档门禁] docs/agent-feed-spec.md 存在且非空')
  ok(spec.includes('归一化硬规则'), '[文档门禁] 含「归一化硬规则」节')
  ok(spec.includes('第二运行时上岛清单'), '[文档门禁] 含「第二运行时上岛清单」节')
  ok(spec.includes('onChange(cb)') && spec.includes('refreshAll()') && spec.includes('snapshot()'), '[文档门禁] §1 表格仍列出必选成员 snapshot()/refreshAll()/onChange(cb)（文档↔本测试联动锚点）')
  ok(spec.includes('250ms'), '[文档门禁] §1 写明 store 层 250ms 合并节流（与 ② 的源码扫描互相印证）')
})

// ---------- 汇总 ----------

if (failed > 0) {
  console.error(`\n❌ test-super-provider-contract：${failed} 项断言失败`)
  process.exit(1)
}
console.log('\n✓ test-super-provider-contract 全部通过（契约成员声明 / 假 provider 契约行为 / demo 顶替 / 文档门禁）')
