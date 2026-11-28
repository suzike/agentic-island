// node --experimental-strip-types scripts/test-super-memory-cadence.ts
// §F.6 决策记忆深化（北极星④）：
//  - 回写节奏：per20 计数/持久/提醒文案；weekly 周一窗口与「已提炼过不再打扰」；off 全关
//  - 可携带导出：单规则与合并 JSON 形状 + 硬边界（decisions.jsonl 原始裁决绝不进导出）
//  - 跨规则共享：追加一节且保留目标原内容
// 不启动 Electron；提醒通道用内存捕获；文件走临时目录。零运行时 import 的模块直载。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryCadence } from '../src/main/super/memory-cadence.ts'
import { appendSharedMemory, buildMemoryExport, buildMemoryExportAll, memoryDayStamp, memoryLine, parseMemoryEntries } from '../src/shared/super-memory.ts'

const dirs: string[] = []
let dir = ''
let signals: { id: string; text: string }[] = []

/** 计数小文件互相串局的分段之间换新目录（同段内共用一份目录=持久化链条） */
const fresh = (): void => {
  dir = mkdtempSync(join(tmpdir(), 'island-memcad-'))
  dirs.push(dir)
}

const make = (now: () => number, mode: 'off' | 'per20' | 'weekly' = 'off'): MemoryCadence => {
  signals = []
  const c = new MemoryCadence({
    file: () => join(dir, 'memory-cadence.json'),
    now,
    signal: (id, text) => signals.push({ id, text })
  })
  c.setMode(mode)
  return c
}

const pump = async (c: MemoryCadence, rule: string, n: number): Promise<void> => {
  for (let i = 0; i < n; i++) await c.observeDecision(rule)
}

// 2024-01-01 是周一；用本地日期组件构造，getDay() 与时区无关地恒为 1
const monday = new Date(2024, 0, 1, 9, 30, 0).getTime()
const tuesday = monday + 86_400_000
const nextMonday = monday + 7 * 86_400_000

try {
  /* ---- 1. per20：计数、持久、提醒文案、20 的整数倍才响 ---- */
  fresh()
  {
    const c = make(() => monday, 'per20')
    await c.load()
    await pump(c, '评审', 19)
    assert.equal(signals.length, 0, 'per20：不满 20 条不提醒')
    await c.observeDecision('评审')
    assert.equal(signals.length, 1, 'per20：第 20 条响一次')
    assert.equal(signals[0].id, 'memory-per20:评审')
    assert.ok(signals[0].text.includes('规则「评审」'), '文案含规则名')
    assert.ok(signals[0].text.includes('已积累 20 条裁决'), '文案含计数')
    assert.ok(signals[0].text.includes('提炼操作偏好'), '文案含打开路径提示（提炼操作偏好）')
    await c.observeDecision('评审')
    assert.equal(signals.length, 1, 'per20：第 21 条不重复响')
    await c.observeDecision('') // 空规则不计数
    assert.equal(c.countsOf('评审'), 21, '计数只进有名字的规则')
    // 持久：新实例从同一小文件继续（重启不丢段），到 40 再响一次
    const c2 = make(() => monday, 'per20')
    await c2.load()
    assert.equal(c2.countsOf('评审'), 21, '计数持久化（重启续数）')
    await pump(c2, '评审', 18) // 21+18=39，未到 40
    assert.equal(signals.length, 0, '40 未到不响')
    await c2.observeDecision('评审')
    assert.equal(signals.length, 1, 'per20：40 再响一次')
    assert.ok(signals[0].text.includes('已积累 40 条裁决'), '文案计数跟着总量走')
    // 记忆写入不动 per20 总量（只重置 weekly 的未提炼差值）
    await c2.noteMemoryWrite('评审')
    assert.equal(c2.countsOf('评审'), 40, '写入记忆不清零裁决计数')
  }

  /* ---- 2. off（默认）：全关，零提醒 ---- */
  fresh()
  {
    const c = make(() => monday)
    await c.load()
    assert.equal(c.modeOf, 'off')
    await pump(c, 'r1', 25)
    c.weeklyTick(['r1'])
    assert.equal(signals.length, 0, 'off：per20 与 weekly 都静默')
  }

  /* ---- 3. weekly：周一窗口、同日一次、已提炼免打扰 ---- */
  fresh()
  {
    const c = make(() => tuesday, 'weekly')
    await c.load()
    await pump(c, 'r1', 5)
    c.weeklyTick(['r1'])
    assert.equal(signals.length, 0, 'weekly：非周一不提醒')
  }
  fresh() // 周一链条用干净计数（同段内三份实例共用一份目录 = 同一条持久化链）
  {
    const cMon = make(() => monday, 'weekly')
    await cMon.load()
    await pump(cMon, 'r1', 5) // r1 未提炼 5 条
    await pump(cMon, 'r2', 10)
    await cMon.noteMemoryWrite('r2') // r2 提炼过：差值归零
    await pump(cMon, 'r2', 2) // r2 差值 2
    await pump(cMon, 'r3', 3) // r3 差值 3 <5
    cMon.weeklyTick(['r1', 'r2', 'r3'])
    assert.equal(signals.length, 1, 'weekly：只提醒 ≥5 条未提炼的规则')
    assert.equal(signals[0].id, 'memory-weekly:r1')
    assert.ok(signals[0].text.includes('规则「r1」') && signals[0].text.includes('5 条未提炼裁决'), '文案含规则名与未提炼计数')
    cMon.weeklyTick(['r1', 'r2', 'r3'])
    assert.equal(signals.length, 1, 'weekly：同一周一只提醒一次')
    await cMon.flushed() // weeklyTick 的落盘是 fire-and-forget；读侧实例要等它落定再 load
    // 下一周：r1 仍未提炼 → 再次提醒（make 已重置 signals，这里按段内相对数断言）；r2/r3 保持安静
    const cNext = make(() => nextMonday, 'weekly')
    await cNext.load()
    cNext.weeklyTick(['r1', 'r2', 'r3'])
    assert.equal(signals.length, 1, 'weekly：下一周对仍未提炼的规则再提醒')
    assert.equal(signals[0].id, 'memory-weekly:r1')
    // 提炼后（写入记忆）差值重置：过了提醒日也不再打扰
    await cNext.noteMemoryWrite('r1')
    const cAfter = make(() => nextMonday + 7 * 86_400_000, 'weekly')
    await cAfter.load()
    await pump(cAfter, 'r1', 2)
    cAfter.weeklyTick(['r1'])
    assert.equal(signals.length, 0, 'weekly：已提炼过的规则差值 <5 不再打扰')
  }

  /* ---- 4. 可携带导出：JSON 形状 + 硬边界（无 decisions.jsonl 内容） ---- */
  {
    const md = [memoryLine('偏好先跑类型检查再动手改', '12'), memoryLine('偏好先给方案再执行'), '', '# 随手记'].join('\n')
    const entries = parseMemoryEntries(md)
    assert.deepEqual(entries, [
      { text: '偏好先跑类型检查再动手改', source: '12' },
      { text: '偏好先给方案再执行', source: '' }
    ], 'parse：只收条目行，标题/空行跳过，来源卡可空')

    const data = buildMemoryExport('评审', md, monday)
    assert.deepEqual(Object.keys(data).sort(), ['entries', 'exportedAt', 'rule', 'sourceRule', 'version'], '单规则导出键形状')
    assert.equal(data.version, 1)
    assert.equal(data.rule, '评审')
    assert.equal(data.sourceRule, '评审')
    assert.equal(new Date(data.exportedAt).getTime(), monday, 'exportedAt 是导出时刻 ISO')
    assert.equal(data.entries.length, 2)

    // 硬边界：原始裁决日志里才有的字段与内容绝不出现
    const rawDecision = { at: monday, provider: 'autoloop', rule: '评审', cardId: 99, action: 'answer' as const, choiceText: 'rm -rf 神秘目录XYZ', latencyMs: 4321 }
    const json = JSON.stringify(buildMemoryExport('评审', md, monday), null, 2)
    assert.ok(!json.includes(rawDecision.choiceText), '导出不含 decisions.jsonl 的裁决原文')
    assert.ok(!json.includes('choiceText') && !json.includes('latencyMs') && !json.includes('cardId'), '导出不含裁决记录字段形状')

    const all = buildMemoryExportAll({ '评审': md, '空规则': '' }, monday)
    assert.deepEqual(Object.keys(all).sort(), ['exportedAt', 'rules', 'version'], '合并导出键形状')
    assert.deepEqual(Object.keys(all.rules), ['评审'], '合并导出只收非空记忆')
    assert.equal(all.version, 1)
    assert.equal(all.rules['评审'].entries.length, 2)
    assert.equal(memoryDayStamp(monday), '2024-01-01', '日期戳为本地 YYYY-MM-DD')
  }

  /* ---- 5. 跨规则共享：保留目标原内容，追加来源一节 ---- */
  {
    const target = ['# 规则A 记忆', '', memoryLine('原有条目', '1'), ''].join('\n')
    const incoming = memoryLine('偏好先跑类型检查', '12')
    const merged = appendSharedMemory(target, '评审', incoming, '2026-03-02')
    assert.ok(merged.includes(target.trim()), '共享保留目标文件原内容')
    assert.ok(merged.includes('## ← 来自规则评审（2026-03-02）'), '追加节标题带来源规则与日期')
    assert.ok(merged.includes(incoming), '追加节带来源记忆条目')
    assert.ok(merged.endsWith('\n'), '文件以换行收尾')
    const reparsed = parseMemoryEntries(merged)
    assert.deepEqual(reparsed, [
      { text: '原有条目', source: '1' },
      { text: '偏好先跑类型检查', source: '12' }
    ], '共享后的文件重新解析：两节条目齐全，标题不算条目')
    // 空目标：直接以标题开头，不残留空节
    const freshFile = appendSharedMemory('', '规则B', memoryLine('条目'), '2026-03-02')
    assert.ok(freshFile.startsWith('## ← 来自规则规则B（2026-03-02）'), '空目标直接以共享节开头')
  }

  console.log('super-memory-cadence: all assertions passed')
} finally {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
}
