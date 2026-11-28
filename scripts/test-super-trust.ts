// node --experimental-strip-types scripts/test-super-trust.ts
// WP-6 信任阶梯：影子/晋升纯计划、降级两条硬边界、needConfirm 速率闸、落盘失败回滚。
// 假 store/save 桥 + 假时钟，不读真实 home、不跑 agent-autoloop。
import assert from 'node:assert/strict'
import {
  applyPromotePlan, applyShadowPlan, DEFAULT_TRUST_LEVEL, planShadowLevel, promotePlan,
  SHADOW_SUFFIX, SuperTrustLadder, TRUST_BOUNDARY_NOTE,
} from '../src/main/super/trust-ladder.ts'
import type { AutoloopRules, TrustLevel } from '../src/shared/protocol.ts'

const T0 = Date.parse('2026-11-27T10:00:00Z')
// 形状参照 resources/domain-packs/mbd.json 的链模板（自造最小 rules）
const base = (): AutoloopRules => ({
  timezone: 'Asia/Shanghai',
  sources: { local: { name: '本机' } },
  agents: { claude: { name: 'Claude Code', use: 'claude', worker: 'this-pc', access: 'edit' } },
  channels: { desktop: { name: '桌面通知' } },
  rules: [
    { name: '模型回归', when: { cron: '0 22 * * *' }, to: 'claude', cwd: '~/sim/project', prompt: '回归', tell: 'always', channels: ['desktop'] },
    { name: '需求雷达', when: { cron: '30 8 * * 1-5' }, to: 'claude', cwd: '~/sim/project', prompt: '影响分析' },
  ],
  elsewhere: [],
})

/** 假 rules store：磁盘是一段 JSON 字符串，save 记录调用并可被注入失败 */
function rig(opts: { failSave?: string } = {}) {
  let disk = JSON.stringify(base(), null, 2) + '\n'
  const saves: string[] = []
  const store = {
    read: () => ({ ok: true, path: 'fixture/rules.json', rules: JSON.parse(disk) as AutoloopRules }),
    save: async (json: string) => {
      saves.push(json)
      if (opts.failSave) return { ok: false, path: 'fixture/rules.json', error: opts.failSave }
      disk = json
      return { ok: true, path: 'fixture/rules.json', backupPath: 'fixture/rules.bak', rules: JSON.parse(json) as AutoloopRules }
    },
  }
  const levels: Record<string, TrustLevel> = {}
  let now = T0
  const ladder = new SuperTrustLadder({
    rules: () => store,
    levels: () => levels,
    inFlight: (rule) => (rule === '模型回归' ? [{ provider: 'autoloop', runId: 7 }] : []),
    now: () => now,
  })
  return { ladder, levels, saves, diskText: () => disk, time: (ms: number) => { now = ms } }
}

// 影子计划：摘要人话 + 纯函数不碰原对象 + 改写不产生非法字段
{
  const rules = base()
  const plan = planShadowLevel(rules, '需求雷达', T0)
  assert.equal(plan.shadowAgentId, `claude${SHADOW_SUFFIX}`)
  const text = plan.changes.join('\n')
  assert.match(text, /access 强制为 read/)
  assert.match(text, /tell.*never/)
  assert.match(text, /channels/)
  assert.match(text, /不新增事件来源/)
  assert.match(text, /官方 check/)
  assert.equal(rules.rules[1].to, 'claude', '纯函数不改原对象')
  assert.equal(rules.agents['claude-island-shadow'], undefined)
  const next = applyShadowPlan(rules, '需求雷达', plan)
  const shadow = next.agents['claude-island-shadow']!
  assert.equal(shadow.access, 'read')
  assert.equal(shadow.use, 'claude')
  assert.equal(shadow.name, 'Claude Code')
  assert.equal(shadow.worker, 'this-pc')
  const rule = next.rules[1]!
  assert.equal(rule.to, 'claude-island-shadow')
  assert.equal(rule.tell, 'never')
  assert.ok(!('channels' in rule), 'channels 字段被删除而不是置空')
  assert.deepEqual(next.sources, rules.sources, '不新增来源')
  assert.deepEqual(next.rules[0], rules.rules[0], '其它规则不动')
  assert.equal(next.agents.claude!.access, 'edit')
  assert.deepEqual(JSON.parse(JSON.stringify(next)), next, '改写结果可严格 JSON 往返')
  assert.throws(() => planShadowLevel(rules, '不存在的规则', T0), /不存在/)
  assert.throws(() => planShadowLevel(applyShadowPlan(rules, '需求雷达', plan), '需求雷达', T0), /已经是影子/)
  console.log('通过：影子计划摘要、纯函数改写只加 read 影子、不新增来源、非法字段不出现。')
}

// 晋升计划：L0→L1 恢复 rules.json；L1→L2/L2→L3 只是岛侧记录；非法跳转抛错
{
  const rules = base()
  const shadowed = applyShadowPlan(rules, '需求雷达', planShadowLevel(rules, '需求雷达', T0))
  const p01 = promotePlan(shadowed, '需求雷达', 'shadow', 'suggest', T0)
  assert.equal(p01.shadowAgentId, 'claude-island-shadow')
  const t01 = p01.changes.join('\n')
  assert.match(t01, /claude-island-shadow → claude/)
  assert.match(t01, /删.*tell/)
  assert.match(t01, /删.*channels/)
  assert.match(t01, /中台无分级执行原语/)
  const restored = applyPromotePlan(shadowed, '需求雷达')
  assert.equal(restored.rules[1]!.to, 'claude')
  assert.ok(!('tell' in restored.rules[1]!))
  assert.ok(!('channels' in restored.rules[1]!))
  assert.ok(restored.agents['claude-island-shadow'], '影子定义保留便于再次降级复用')
  for (const [cur, nxt] of [['suggest', 'bounded'], ['bounded', 'auto']] as const) {
    const p = promotePlan(shadowed, '需求雷达', cur, nxt, T0)
    assert.equal(p.shadowAgentId, '')
    assert.match(p.changes.join('\n'), /岛侧记录/)
    assert.match(p.changes.join('\n'), /v1\.0 中台无分级执行原语/)
  }
  assert.throws(() => promotePlan(shadowed, '需求雷达', 'suggest', 'auto', T0), /跳级/)
  assert.throws(() => promotePlan(shadowed, '需求雷达', 'bounded', 'suggest', T0), /不是晋升/)
  assert.throws(() => promotePlan(shadowed, '需求雷达', 'auto', 'auto', T0), /不是晋升/)
  assert.throws(() => promotePlan(shadowed, 'ghost', 'suggest', 'bounded', T0), /不存在/)
  assert.throws(() => promotePlan(base(), '需求雷达', 'shadow', 'suggest', T0), /不在影子状态/)
  console.log('通过：L0→L1 恢复默认、L1→L3 只改记录并写明 v1.0 中台边界、跳级/降档拒绝。')
}

// 档位读取：内存 entry > saveState levels > 缺省 L1；provider 推断不出恒存 ''
{
  const f = rig()
  assert.equal(DEFAULT_TRUST_LEVEL, 'suggest')
  assert.equal(f.ladder.levelOf('需求雷达'), 'suggest', '无记录缺省 L1')
  f.levels['模型回归'] = 'bounded'
  assert.equal(f.ladder.levelOf('模型回归'), 'bounded')
  assert.equal(f.ladder.entry('需求雷达'), null)
  const e = f.ladder.setLevel('需求雷达', 'auto', '稳定一周', T0)
  assert.equal(e.provider, '')
  assert.equal(f.ladder.entry('需求雷达')!.since, T0)
  assert.deepEqual(f.ladder.levelsMap(), { 需求雷达: 'auto' })
  assert.equal(f.ladder.all().length, 1)
  console.log('通过：levels 兜底与缺省 L1、entry 记账。')
}

// 降级到影子：改写 rules.json、返回影子计划与在途 stopRun 建议
{
  const f = rig()
  const skip = await f.ladder.downgrade('模型回归', '轮次被 skip：无事可做', T0)
  assert.ok(!skip.ok)
  assert.match(skip.error!, /skip/)
  assert.equal(f.ladder.entry('模型回归'), null, 'skip 类原因永不降级')
  assert.equal(f.saves.length, 0)
  const r = await f.ladder.downgrade('模型回归', '连烧 5 轮无产出', T0)
  assert.ok(r.ok)
  assert.equal(r.entry!.level, 'shadow')
  assert.equal(r.entry!.provider, '')
  assert.equal(r.plan!.shadowAgentId, 'claude-island-shadow')
  assert.deepEqual(r.stopAdvice!.runs, [{ provider: 'autoloop', runId: 7 }])
  assert.match(r.stopAdvice!.text, /在途/)
  assert.equal(f.saves.length, 1)
  const disk = JSON.parse(f.diskText()) as AutoloopRules
  assert.equal(disk.rules[0]!.to, 'claude-island-shadow')
  assert.equal(disk.agents['claude-island-shadow']!.access, 'read')
  const again = await f.ladder.downgrade('模型回归', '还是不对', T0 + 60_000)
  assert.ok(!again.ok)
  assert.match(again.error!, /已是影子/)
  assert.equal(f.saves.length, 1, '已是影子不再落盘')
  console.log('通过：影子降级落盘 + 在途 stopRun 建议 + skip 硬边界。')
}

// 落盘失败：内存回滚、磁盘不动、错误原样上抛
{
  const f = rig({ failSave: '官方 check 未通过：agents.claude-island-shadow 缺 use' })
  f.ladder.setLevel('模型回归', 'suggest', '初始', T0)
  const before = f.diskText()
  await assert.rejects(f.ladder.downgrade('模型回归', '吵闹', T0), /官方 check 未通过/)
  assert.equal(f.ladder.entry('模型回归')!.level, 'suggest', '失败回滚内存')
  assert.equal(f.diskText(), before, '失败不动磁盘')
  assert.equal(f.saves.length, 1)
  console.log('通过：check 拒绝时回滚内存并抛错。')
}

// 速率闸：1 小时内两次自动降级后 needConfirm；confirmed 放行；窗口过期自动解除
{
  const f = rig()
  f.ladder.setLevel('需求雷达', 'auto', '人工信任', T0)
  const d1 = await f.ladder.downgrade('需求雷达', '超时', T0)
  assert.ok(d1.ok)
  assert.equal(d1.entry!.level, 'bounded')
  assert.equal(f.saves.length, 0, 'auto→bounded 只改记录')
  const d2 = await f.ladder.downgrade('需求雷达', '再超时', T0 + 10 * 60_000)
  assert.ok(d2.ok)
  assert.equal(d2.entry!.level, 'suggest')
  assert.equal(f.saves.length, 0)
  const gate = await f.ladder.downgrade('需求雷达', '第三次', T0 + 20 * 60_000)
  assert.ok(!gate.ok)
  assert.equal(gate.needConfirm, true)
  assert.match(gate.error!, /人工确认/)
  assert.equal(f.saves.length, 0, '闸内不落盘')
  const d3 = await f.ladder.downgrade('需求雷达', '第三次（横幅确认）', T0 + 20 * 60_000, { confirmed: true })
  assert.ok(d3.ok)
  assert.equal(d3.entry!.level, 'shadow')
  assert.ok(d3.stopAdvice)
  assert.equal(f.saves.length, 1)
}
{
  const f = rig()
  f.ladder.setLevel('需求雷达', 'auto', '人工信任', T0)
  assert.ok((await f.ladder.downgrade('需求雷达', 'a', T0)).ok)
  assert.ok((await f.ladder.downgrade('需求雷达', 'b', T0 + 10 * 60_000)).ok)
  const later = await f.ladder.downgrade('需求雷达', '一小时后', T0 + 90 * 60_000)
  assert.ok(later.ok, '窗口过期后无需确认')
  assert.equal(later.entry!.level, 'shadow')
  console.log('通过：needConfirm 速率闸、confirmed 强制、1 小时窗口过期解除。')
}

// 类上的晋升：L0→L1 恢复落盘；记录晋升不落盘；非法跳转拒绝
{
  const f = rig()
  assert.ok((await f.ladder.downgrade('需求雷达', '吵闹', T0)).ok)
  assert.equal(f.saves.length, 1)
  const p = await f.ladder.promote('需求雷达', 'suggest', '人工确认恢复', T0 + 60_000)
  assert.ok(p.ok)
  assert.equal(p.entry!.level, 'suggest')
  const disk = JSON.parse(f.diskText()) as AutoloopRules
  assert.equal(disk.rules[1]!.to, 'claude')
  assert.ok(!('tell' in disk.rules[1]!))
  assert.ok(!('channels' in disk.rules[1]!))
  assert.equal(f.saves.length, 2)
  await assert.rejects(f.ladder.promote('需求雷达', 'auto', '想跳级', T0), /跳级/)
  const p2 = await f.ladder.promote('需求雷达', 'bounded', '稳定一周', T0 + 120_000)
  assert.ok(p2.ok)
  assert.equal(p2.entry!.level, 'bounded')
  assert.equal(f.saves.length, 2, '记录晋升不落盘')
  await assert.rejects(f.ladder.promote('需求雷达', 'suggest', '想降档', T0), /不是晋升/)
  console.log('通过：类晋升恢复 rules.json、记录晋升零落盘、非法跳转拒绝。')
}

console.log('test-super-trust 全部通过。')
