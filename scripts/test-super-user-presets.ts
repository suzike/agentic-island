// 预设管理器数据层（src/main/super/user-presets-store.ts）离线测试：临时目录夹具，不触碰真实 userData。
// 覆盖：增删改查全路径、第 101 条限额、label/commands 校验、坏 JSON 容错、tmp+rename 落盘、
// 重复 label、updatedAt 倒序（含并列时 id 兜底）、磁盘异常回滚。
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { USER_PRESET_LIMITS, UserPresetsStore, type UserVerifyPreset } from '../src/main/super/user-presets-store.ts'

const fixture = mkdtempSync(join(tmpdir(), 'island-user-presets-'))
try {
  let tick = 1_700_000_000_000
  const now = (): number => (tick += 1000)

  // —— 增删改查全路径 + updatedAt 倒序 ——
  const store = new UserPresetsStore(join(fixture, 'super', 'user-presets.json'), { now })
  store.load()
  assert.deepEqual(store.list(), [], '新库 load 后应为空表')
  const a = store.add({ label: '先跑构建', commands: ['npm run build'] })
  assert.ok(a.ok && a.preset, '第一条预设应添加成功')
  assert.match(a.preset.id, /^up-\d+-[0-9a-f]{4}$/, 'id 形如 up-<毫秒时间戳>-<4 位随机>')
  assert.equal(a.preset.createdAt, a.preset.updatedAt, '新建时 createdAt 与 updatedAt 相同')
  const b = store.add({ label: '再跑测试', commands: ['npm test', 'npm run typecheck'] })
  assert.ok(b.ok && b.preset, '第二条预设应添加成功')
  assert.deepEqual(store.list().map((p) => p.label), ['再跑测试', '先跑构建'], '列表按 updatedAt 倒序（新改动的在前）')
  const renamed = store.rename(a.preset.id, '  构建检查  ')
  assert.ok(renamed.ok && renamed.preset, '改名应成功并返回该预设')
  assert.equal(renamed.preset.label, '构建检查', '改名去首尾空白')
  assert.equal(renamed.preset.createdAt, a.preset.createdAt, '改名保留 createdAt')
  assert.ok(renamed.preset.updatedAt > a.preset.updatedAt, '改名刷新 updatedAt')
  assert.equal(store.list()[0].id, a.preset.id, '改名后该预设因 updatedAt 更新前移到列表首位')
  const gone = store.remove(b.preset.id)
  assert.ok(gone.ok && gone.presets, '删除应成功并返回删除后的全表')
  assert.deepEqual(gone.presets.map((p) => p.id), [a.preset.id], '全表只剩未删除的那条')
  assert.equal(store.remove(b.preset.id).ok, false, '重复删除同一 id 应失败')
  assert.equal(store.rename(b.preset.id, '不存在的改名').ok, false, '改名不存在的 id 应失败')
  console.log('通过：增删改查全路径，updatedAt 倒序，改名保留 createdAt 并前移排序。')

  // —— 限额：第 101 条拒绝 ——
  tick = 2_000_000_000_000
  const full = new UserPresetsStore(join(fixture, 'limit.json'), { now })
  full.load()
  for (let i = 0; i < USER_PRESET_LIMITS.presetsMax; i++) {
    assert.ok(full.add({ label: `预设 ${i}`, commands: ['echo ok'] }).ok, `第 ${i + 1} 条应添加成功`)
  }
  const overflow = full.add({ label: '第 101 条', commands: ['echo no'] })
  assert.equal(overflow.ok, false, '第 101 条预设应被拒绝')
  assert.match(overflow.error ?? '', /上限/, '拒绝理由应说明已达上限')
  assert.equal(full.list().length, USER_PRESET_LIMITS.presetsMax, '拒绝后库存仍为 100 条')
  assert.ok(full.rename(full.list()[0].id, '满员改名').ok, '满员时改名不受限额影响')
  console.log('通过：第 101 条预设被拒绝并给出上限理由，满员时改名不受影响。')

  // —— label / commands 校验 ——
  const v = new UserPresetsStore(join(fixture, 'validate.json'), { now })
  v.load()
  for (const bad of ['', '   ', 'x'.repeat(81)]) {
    assert.equal(v.add({ label: bad, commands: ['echo ok'] }).ok, false, `非法 label（长度 ${bad.trim().length}）应被拒绝`)
  }
  assert.ok(v.add({ label: 'y'.repeat(80), commands: ['echo ok'] }).ok, 'label 恰 80 字应通过')
  const padTrim = v.add({ label: '  保留中间空格  ', commands: ['echo ok'] })
  assert.ok(padTrim.ok && padTrim.preset?.label === '保留中间空格', 'label 去首尾空白但保留中间空格')
  const long = 'n'.repeat(501)
  for (const bad of [[], ['   '], [long], Array.from({ length: 13 }, (_, i) => `echo ${i}`)]) {
    assert.equal(v.add({ label: '合法名', commands: bad }).ok, false, '空 / 全空白 / 单条超 500 字 / 超 12 条的 commands 应被拒绝')
  }
  assert.ok(v.add({ label: '合法名', commands: ['c'.repeat(500)] }).ok, '单条命令恰 500 字应通过')
  assert.ok(v.add({ label: '合法名', commands: Array.from({ length: 12 }, () => 'echo 恰12条') }).ok, '恰 12 条命令应通过')
  const mixed = v.add({ label: '过滤测试', commands: [123, '  echo 真命令  ', '', null, undefined] as unknown[] })
  assert.ok(mixed.ok && mixed.preset, '含非字符串条目的 commands 不应整组拒绝')
  assert.deepEqual(mixed.preset.commands, ['echo 真命令'], '非字符串与空条目被过滤、其余逐条 trim')
  console.log('通过：label 去空白后 1~80 字，commands 滤空后 1~12 条每条 1~500 字，非字符串条目被过滤。')

  // —— 坏 JSON / 非对象 / 坏条目容错 ——
  const brokenPath = join(fixture, 'broken.json')
  const broken = new UserPresetsStore(brokenPath, { now })
  writeFileSync(brokenPath, '这不是 JSON {', 'utf8')
  broken.load()
  assert.deepEqual(broken.list(), [], '坏 JSON 载入为空表且不抛错')
  writeFileSync(brokenPath, '[1,2,3]', 'utf8')
  broken.load()
  assert.deepEqual(broken.list(), [], '顶层非对象（数组）载入为空表')
  writeFileSync(brokenPath, JSON.stringify({ version: 1, presets: 'nope' }), 'utf8')
  broken.load()
  assert.deepEqual(broken.list(), [], 'presets 非数组载入为空表')
  writeFileSync(brokenPath, JSON.stringify({
    version: 1,
    presets: [
      '裸字符串条目',
      { id: '', label: '缺 id', commands: ['echo x'] },
      { id: 'up-bad', label: 42, commands: ['echo x'] },
      { id: 'up-bad', label: '合法名但命令不是数组', commands: 'echo x' },
      { id: 'up-keep-01', label: '幸存条目', commands: ['echo ok'], updatedAt: 5, createdAt: 4 },
    ],
  }), 'utf8')
  broken.load()
  assert.deepEqual(broken.list().map((p) => p.label), ['幸存条目'], '坏条目逐条跳过、合法条目保留')
  console.log('通过：坏 JSON、非对象顶层、presets 非数组、坏条目全部容错，永不抛错。')

  // —— tmp+rename 原子落盘 + 跨实例持久 + createdAt 保留 ——
  tick = 3_000_000_000_000
  const diskPath = join(fixture, 'nested', 'user-presets.json')
  const disk = new UserPresetsStore(diskPath, { now })
  disk.load()
  const p = disk.add({ label: '落盘检查', commands: ['npm run build'] })
  assert.ok(p.ok && p.preset, '落盘前新增应成功')
  const raw = JSON.parse(readFileSync(diskPath, 'utf8')) as { version: number; presets: UserVerifyPreset[] }
  assert.equal(raw.version, 1, '落盘文件 version 为 1')
  assert.equal(raw.presets.length, 1, '落盘文件内恰一条预设')
  assert.deepEqual([raw.presets[0].createdAt, raw.presets[0].updatedAt], [p.preset.createdAt, p.preset.updatedAt], 'createdAt 与 updatedAt 原样持久化')
  assert.deepEqual(readdirSync(join(fixture, 'nested')).filter((n) => n.endsWith('.tmp')), [], '落盘后目录内无 .tmp 残留')
  const again = new UserPresetsStore(diskPath, { now })
  again.load()
  assert.deepEqual(again.list().map((x) => x.label), ['落盘检查'], '重开实例能读到已持久化的预设')
  const rr = again.rename(again.list()[0].id, '改名后再核对')
  assert.ok(rr.ok, '重开实例改名成功')
  const raw2 = JSON.parse(readFileSync(diskPath, 'utf8')) as { presets: UserVerifyPreset[] }
  assert.equal(raw2.presets[0].label, '改名后再核对', '磁盘上的 label 已更新')
  assert.equal(raw2.presets[0].createdAt, p.preset.createdAt, '改名后 createdAt 依然保留在磁盘')
  console.log('通过：tmp+rename 原子落盘、无临时文件残留、跨实例读到数据且 createdAt 保留。')

  // —— 重复 label 允许（id 区分）——
  const dup = new UserPresetsStore(join(fixture, 'dup.json'), { now })
  dup.load()
  const d1 = dup.add({ label: '同名预设', commands: ['echo 1'] })
  const d2 = dup.add({ label: '同名预设', commands: ['echo 2'] })
  assert.ok(d1.ok && d2.ok, '重复 label 两次添加都成功')
  assert.notEqual(d1.preset?.id, d2.preset?.id, '重复 label 以不同 id 区分')
  assert.equal(dup.list().length, 2, '重复 label 共存于全表')
  console.log('通过：重复 label 允许，由 id 区分。')

  // —— updatedAt 并列时按 id 兜底，排序稳定 ——
  const tie = new UserPresetsStore(join(fixture, 'tie.json'), { now: () => 4_000_000_000_000 })
  tie.load()
  tie.add({ label: '并列乙', commands: ['echo 2'] })
  tie.add({ label: '并列甲', commands: ['echo 1'] })
  const tieList = tie.list()
  assert.equal(tieList.length, 2, '并列时间戳的两条都在表内')
  assert.equal(tieList[0].updatedAt, tieList[1].updatedAt, '两条 updatedAt 相同')
  assert.ok(tieList[0].id < tieList[1].id, '时间戳并列时按 id 升序兜底，排序稳定')
  console.log('通过：updatedAt 并列时以 id 兜底，排序稳定可复现。')

  // —— 磁盘异常：{ok:false} + 内存回滚，绝不抛错 ——
  const blocker = join(fixture, 'occupied')
  mkdirSync(blocker)
  const stuck = new UserPresetsStore(blocker, { now })
  stuck.load()
  assert.deepEqual(stuck.list(), [], '目标路径是目录时 load 不抛错、得空表')
  const failAdd = stuck.add({ label: '落盘必败', commands: ['echo x'] })
  assert.equal(failAdd.ok, false, '写盘失败应返回 {ok:false} 而不抛错')
  assert.ok((failAdd.error ?? '').length > 0, '写盘失败带中文错误说明')
  assert.deepEqual(stuck.list(), [], '写盘失败后内存回滚，不残留半程状态')
  assert.equal(stuck.rename('up-none', 'x').ok, false, '空表上改名也走失败路径不抛错')
  console.log('通过：磁盘异常转为 {ok:false} 并回滚内存，绝不抛错。')

  console.log('通过：用户验证门预设存储全路径离线测试（增删改查/限额/校验/容错/原子落盘/排序）。')
} finally {
  rmSync(fixture, { recursive: true, force: true })
}
