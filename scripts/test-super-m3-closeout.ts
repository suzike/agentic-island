// M3 收尾四项（spec WP-6/7/13/14 未做项）：
//   WP-7  D 级恶化沿横幅（RuleHealth 基线缓存 + warnings）
//   WP-6  autoPromote（AutoPromoter 5 轮签收+验证 pass 窗口，持久化，默认关）
//   WP-13 完成提醒的判定契约（ingest 返回新终态轮 + companionActive 谓词）
//   WP-14 requiredTools 绑定横幅（requiredToolGaps 纯函数）
// 临时目录夹具，零网络、零 electron。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { companionActive, RuleHealth } from '../src/main/super/rule-health.ts'
import { AutoPromoter, AUTO_PROMOTE_ROUNDS, type RoundVerify } from '../src/main/super/trust-ladder.ts'
import { requiredToolGapText, requiredToolGaps } from '../src/renderer/src/logic/decisionQueue.ts'
import type { SuperHistoryItem, SuperRuleHealth } from '../src/shared/protocol.ts'

const root = mkdtempSync(join(tmpdir(), 'island-m3-closeout-'))
const tickClock = (): { now: () => number; advance: (ms: number) => void } => {
  let t = 1_700_000_000_000
  return { now: () => t, advance: (ms: number) => { t += ms } }
}
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 30))
/** 落盘是异步队列：轮询直到文件内容满足断言条件（避免与 flush 竞态） */
const waitFile = async (file: string, ok: (data: any) => boolean, tries = 400): Promise<void> => {
  let last = '（读不到）'
  for (let i = 0; i < tries; i++) {
    try {
      const text = readFileSync(file, 'utf8')
      last = text
      if (ok(JSON.parse(text))) return
    } catch { /* 半截/缺失：继续等 */ }
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`等待落盘超时：${file}\n最后内容：${last.slice(0, 600)}`)
}
const healthOf = (grade: SuperRuleHealth['grade'], flags: string[] = []): SuperRuleHealth =>
  ({ grade, successRate14d: 0.5, retryRate14d: 0, askPerOutcome: 0, daysSinceLastSuccess: 1, flags })
const histItem = (runId: number, rule = '回归', outcome: SuperHistoryItem['outcome'] = 'done'): SuperHistoryItem =>
  ({ id: `autoloop:${runId}`, provider: 'autoloop', runId, rule, agent: 'claude', outcome, finishedAt: 1, summary: null, tokens: null, costUsd: null, link: null, session: null })

try {
  // ===== WP-7：D 级恶化沿横幅（内存 + health.json 基线；恢复后重置，重启不重响）=====
  {
    const clock = tickClock()
    const dir = join(root, 'health-a')
    const h = new RuleHealth(dir, clock.now)
    await h.load()
    assert.equal(h.warnings().length, 0, '初始无横幅')
    h.noteGrade('r1', healthOf('C'))
    assert.equal(h.warnings().length, 0, '首次观测 D/C 不算恶化沿（无基线）')
    h.noteGrade('r1', healthOf('D', ['7 天无成功', '验证未全过']))
    let ws = h.warnings()
    assert.equal(ws.length, 1, 'C→D 恶化沿响一次')
    assert.equal(ws[0].tone, 'danger')
    assert.ok(ws[0].text.includes('r1'), '横幅带规则名')
    assert.ok(ws[0].text.includes('7 天无成功'), '横幅带 flags 明细')
    h.noteGrade('r1', healthOf('D'))
    assert.equal(h.warnings().length, 1, '持续 D 不重复响（同 id 不新增）')
    clock.advance(11 * 60_000)
    assert.equal(h.warnings().length, 0, 'TTL 过期后自然消失')
    h.noteGrade('r1', healthOf('B'))
    clock.advance(1)
    h.noteGrade('r1', healthOf('D'))
    assert.equal(h.warnings().length, 1, '恢复 B 后再次跌落 D → 新恶化沿再响')
    assert.ok(h.warnings()[0].until > clock.now(), '横幅带过期时间')
    // 基线持久化：重启后仍是 D → 不重响
    await waitFile(join(dir, 'health.json'), (d) => d?.grades?.r1 === 'D')
    const h2 = new RuleHealth(dir, clock.now)
    await h2.load()
    h2.noteGrade('r1', healthOf('D'))
    assert.equal(h2.warnings().length, 0, '重启后读取 health.json 基线，持续 D 不重响')
    const raw = JSON.parse(readFileSync(join(dir, 'health.json'), 'utf8')) as { grades?: Record<string, string> }
    assert.equal(raw.grades?.r1, 'D', '基线写入 health.json')
  }

  // ===== WP-13：ingest 返回新终态轮（完成提醒挂现有观察）+ companionActive 谓词 =====
  {
    const dir = join(root, 'health-b')
    const h = new RuleHealth(dir)
    await h.load()
    const fresh1 = h.ingest([histItem(1), histItem(2, '雷达', 'nothing')])
    assert.deepEqual(fresh1.map((x) => x.runId), [1, 2], 'ingest 返回本次新入账的终态轮')
    assert.equal(h.ingest([histItem(1), histItem(2)]).length, 0, '重复 runId 不再返回（响一次的依据）')
    const fresh3 = h.ingest([histItem(3), histItem(4, '雷达', 'cancelled')])
    assert.equal(fresh3.length, 2, '新增终态轮继续返回')
    await waitFile(join(dir, 'health.json'), (d) => Array.isArray(d?.seen) && d.seen.length >= 4)
    const h2 = new RuleHealth(dir)
    await h2.load()
    assert.equal(h2.ingest([histItem(1), histItem(3)]).length, 0, 'seen 持久化：重启不重复返回')
    assert.equal(companionActive(undefined), false)
    assert.equal(companionActive(null), false)
    assert.equal(companionActive({}), false, '空设置不算陪伴中')
    assert.equal(companionActive({ expectedMinutes: 0 }), false)
    assert.equal(companionActive({ expectedMinutes: 30 }), true, 'expectedMinutes>0 即陪伴中')
    assert.equal(companionActive({ watchFiles: [] }), false)
    assert.equal(companionActive({ watchFiles: ['results/*.mat'] }), true, 'watchFiles 非空即陪伴中')
  }

  // ===== WP-6：autoPromote（5 轮签收+验证 pass → 自动升一级，默认关；不跨影子；持久化防重复升）=====
  {
    const dir = join(root, 'promote')
    const levels = new Map<string, 'shadow' | 'suggest' | 'bounded' | 'auto'>([
      ['r1', 'suggest'], ['r2', 'shadow'], ['r3', 'auto'], ['r4', 'suggest'], ['r5', 'suggest'], ['r6', 'suggest'], ['r7', 'suggest'], ['r8', 'suggest']
    ])
    const promotions: { rule: string; from: string; to: string }[] = []
    const clock = tickClock()
    const file = join(dir, 'promote-window.json')
    const mk = (): AutoPromoter => new AutoPromoter({
      levelOf: (rule) => levels.get(rule) ?? 'suggest',
      promote: (rule, from, to) => { promotions.push({ rule, from, to }); levels.set(rule, to) },
      file: () => file,
      now: clock.now
    })
    const qual = (p: AutoPromoter, rule: string, n = 1): void => {
      for (let i = 0; i < n; i++) { p.observeAnswer(rule); p.observeRound(rule, 'done', 'pass' as RoundVerify) }
    }
    const p = mk()
    await p.load()
    assert.equal(AUTO_PROMOTE_ROUNDS, 5)
    qual(p, 'r1', 4)
    assert.deepEqual(promotions, [], '4 轮不达标')
    assert.equal(p.streakOf('r1'), 4)
    qual(p, 'r1')
    assert.equal(promotions.length, 1, '第 5 轮触发自动晋升')
    assert.deepEqual(promotions[0], { rule: 'r1', from: 'suggest', to: 'bounded' }, 'suggest→bounded（逐级）')
    assert.equal(p.streakOf('r1'), 0, '晋升后连击归零')
    assert.ok(p.warnings().length === 1 && p.warnings()[0].text.includes('L2 有界'), '晋升横幅带目标档位 L2')
    qual(p, 'r1', 5)
    assert.deepEqual(promotions[1], { rule: 'r1', from: 'bounded', to: 'auto' }, '再 5 轮 bounded→auto')
    qual(p, 'r1', 6)
    assert.equal(promotions.length, 2, 'auto 档无可升，静默重置不再晋升')
    // 横幅：晋升告知（同规则的横幅按 id 覆盖，只显示最新一次）+ TTL 过期
    assert.equal(p.warnings().length, 1, '同规则晋升横幅按 id 覆盖，不堆积')
    assert.ok(p.warnings()[0].text.includes('L3 自动'), '横幅反映最新目标档位')
    assert.ok(p.warnings()[0].text.includes('r1'), '横幅带规则名')
    clock.advance(11 * 60_000)
    assert.equal(p.warnings().length, 0, '横幅 TTL 过期消失')
    // 边界：影子不跨；resolve/打回/fail/skip/无签收轮打断；证据未到（none）等待
    qual(p, 'r2', 5)
    assert.ok(!promotions.some((x) => x.rule === 'r2'), '影子档不参与自动晋升')
    qual(p, 'r3', 5)
    assert.ok(!promotions.some((x) => x.rule === 'r3'), 'auto 档不参与')
    p.observeAnswer('r4', '先别删这个文件')
    qual(p, 'r4', 5)
    assert.ok(promotions.some((x) => x.rule === 'r4' && x.to === 'bounded'), '带自由文本的 answer 归零后，新一批 5 轮干净签收照常晋升')
    // 直接验证"文本签收不计入"：文本 answer 归零后只有 4 笔干净签收，第 5 轮无签收可配对 → 连击断
    p.observeAnswer('r4', '这个方向不对')
    p.observeAnswer('r4'); p.observeAnswer('r4'); p.observeAnswer('r4'); p.observeAnswer('r4')
    for (let i = 0; i < 5; i++) p.observeRound('r4', 'done', 'pass')
    assert.equal(p.streakOf('r4'), 0, '带自由文本的 answer（打回/有保留）不算签收，缺口轮打断连击')
    assert.equal(promotions.filter((x) => x.rule === 'r4').length, 1, '缺口批未凑满 5 轮，r4 不再晋升')
    p.observeAnswer('r5')
    p.observeResolve('r5')
    assert.equal(p.streakOf('r5'), 0, 'resolve（无需决定）打断连击')
    p.observeAnswer('r5'); p.observeAnswer('r5'); p.observeAnswer('r5'); p.observeAnswer('r5')
    for (let i = 0; i < 5; i++) p.observeRound('r5', 'done', 'pass')
    assert.ok(!promotions.some((x) => x.rule === 'r5'), 'resolve 清掉待配对签收后，缺口轮打断连击，未凑满 5')
    qual(p, 'r6', 2)
    p.observeRound('r6', 'done', 'fail')
    assert.equal(p.streakOf('r6'), 0, '验证 fail 打断')
    qual(p, 'r6', 4)
    assert.equal(p.streakOf('r6'), 4, 'fail 后重连 4 轮')
    qual(p, 'r6')
    assert.ok(promotions.some((x) => x.rule === 'r6' && x.from === 'suggest' && x.to === 'bounded'), '重连满 5 轮照样晋升')
    p.observeAnswer('r7')
    p.observeRound('r7', 'done', 'none')
    assert.equal(p.streakOf('r7'), 0, '证据未到不计数也不重置（等待）')
    p.observeRound('r7', 'done', 'pass')
    assert.equal(p.streakOf('r7'), 1, '证据落到 pass 后消耗签收进连击')
    p.observeRound('r7', 'cancelled', 'none')
    assert.equal(p.streakOf('r7'), 0, '取消轮打断连击')
    p.observeAnswer('r8')
    p.observeRound('r8', 'done', 'pass')
    p.observeRound('r8', 'done', 'pass')
    assert.equal(p.streakOf('r8'), 0, '第二轮没有待配对签收 → 连击归零')
    p.observeRound('r8', 'done', 'skip')
    assert.equal(p.streakOf('r8'), 0, '验证 skip 打断')
    // 持久化：连击跨重启继续；满窗陈旧值归零（崩溃前未落盘的防御）
    qual(p, 'p1', 3)
    assert.equal(p.streakOf('p1'), 3)
    await waitFile(file, (d) => (d?.streaks?.p1 ?? 0) === 3)
    const p2 = mk()
    await p2.load()
    assert.equal(p2.streakOf('p1'), 3, '连击持久化：重启后续接')
    qual(p2, 'p1', 2)
    assert.ok(promotions.some((x) => x.rule === 'p1' && x.to === 'bounded'), '重启后补满 5 轮晋升一次（不重复升）')
    await waitFile(file, (d) => d?.promoted?.p1?.to === 'bounded') // p2 的晋升落盘完成，后续写不再被覆盖
    const promotedBefore = JSON.parse(readFileSync(file, 'utf8')) as { promoted?: Record<string, { to: string }> }
    assert.equal(promotedBefore.promoted?.r1?.to, 'auto', '晋升记录持久化')
    writeFileSync(file, JSON.stringify({ answers: {}, streaks: { stale: 5 }, promoted: promotedBefore.promoted }), 'utf8')
    const p3 = mk()
    await p3.load()
    assert.equal(p3.streakOf('stale'), 0, '陈旧满窗（崩溃前未落盘）重启归零，绝不重复晋升')
  }

  // ===== WP-14：requiredTools 绑定横幅（矩阵 ok=false 才报；缺失一律不猜）=====
  {
    const matrix = {
      agents: [
        { id: 'claude', label: 'Claude Code', tools: [{ name: 'Polarion', source: 'scan' as const, ok: false }, { name: 'MATLAB', source: 'scan' as const, ok: true }] },
        { id: 'codex', label: 'Codex', tools: [{ name: 'Polarion', source: 'manual' as const, ok: true }, { name: 'Polarion2', source: 'manual' as const, ok: false }] }
      ]
    }
    const rules = (agent: string | null, tools?: string[]) =>
      [{ name: '需求雷达', agent, island: tools ? { requiredTools: tools } : null }]
    const gaps = (m: unknown, agent: string | null, tools?: string[]) =>
      requiredToolGaps({ rules: rules(agent, tools) as never, matrix: m as never })
    assert.deepEqual(gaps(matrix, 'claude', ['Polarion']), [{ rule: '需求雷达', tool: 'Polarion', agentId: 'claude', agentLabel: 'Claude Code' }], 'scan ok=false → 横幅')
    assert.equal(gaps(matrix, 'claude', ['MATLAB']).length, 0, 'ok=true（已配置）不报')
    assert.equal(gaps(matrix, 'codex', ['Polarion']).length, 0, 'manual ok=true 同样算已配置')
    assert.equal(gaps(matrix, 'codex', ['Polarion2']).length, 1, '人工标注 false 也照报')
    assert.equal(gaps(matrix, 'claude').length, 0, '未设 requiredTools 不报')
    assert.equal(gaps(matrix, 'dsh', ['Polarion']).length, 0, '矩阵没有该 Agent 行 → 不猜')
    assert.equal(gaps(matrix, 'claude', ['CANoe']).length, 0, '矩阵没有该工具列 → 不猜')
    assert.equal(gaps(null, 'claude', ['Polarion']).length, 0, '矩阵拉取失败 → 不报（如实不猜）')
    assert.equal(gaps(undefined, 'claude', ['Polarion']).length, 0)
    assert.equal(gaps({}, null, ['Polarion']).length, 0, '规则无执行 Agent 不报')
    assert.equal(requiredToolGapText({ rule: '需求雷达', tool: 'Polarion', agentId: 'claude', agentLabel: 'Claude Code' }),
      '规则「需求雷达」需要 Polarion，但其 Agent 未配置该 MCP', '横幅文案与 spec 验收一致')
    // 显示名匹配（快照 rules[].agent 可能是 display name）
    assert.equal(gaps(matrix, 'Claude Code', ['Polarion']).length, 1, '按 label 匹配矩阵行')
    assert.equal(gaps(matrix, '  CLAUDE  ', ['polarion']).length, 1, '大小写与空白不敏感')
  }

  console.log('通过：M3 收尾（D 级恶化沿 / autoPromote 窗口 / 完成提醒判定契约 / requiredTools 横幅）。')
} finally { rmSync(root, { recursive: true, force: true }) }
