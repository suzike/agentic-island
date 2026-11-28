// WP-16：纯逻辑 + 临时 userData / 假桥。永不连 hub、生成真实密钥或执行 Agent/验证命令。
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { AutoloopRulesStore } from '../src/main/autoloop-config.ts'
import { reviewGateSummary } from '../src/renderer/src/logic/reviewGate.ts'
import { typeMatches, eventInputError } from '../src/shared/super-source.ts'
import type { AutoloopRules } from '../src/shared/protocol.ts'
import { SuperDraftStore } from '../src/main/super/drafts.ts'
import { actionTicket, buildChain, chainActivationHint, chainReviewJson, confirmedChainAction, createChainDraft, draftChannel, eventExample, locateChainIssue, manualWhen, nextCronPreview, prettyChain, readChainJson, saveReviewedChain } from '../src/renderer/src/logic/chainComposer.ts'

const base: AutoloopRules = { sources: {}, agents: {}, rules: [], channels: { desktop: { name: '桌面' } } }
const doc = readChainJson(JSON.stringify({
  sources: { lab: { name: '本机报告' } },
  agents: { helper: { name: '检查程序', worker: 'this-pc', use: 'command', command: ['example tool.exe', '--label', 'two words', '{prompt}'] } },
  rules: [{ name: '检查报告', when: { source: 'lab', types: ['report.*'] }, cwd: '~/reports', to: 'helper', channels: ['desktop'] }],
  verify: { enabled: true, commands: ['island-only-check'] }
}))
const built = buildChain(base, doc)
assert.deepEqual(built.rules.agents.helper.command, ['example tool.exe', '--label', 'two words', '{prompt}'])
assert.equal(built.rules.rules[0].when.source, 'lab')
assert.equal(built.rules.sources.lab.name, '本机报告')
assert.equal(JSON.stringify(built.rules).includes('island-only-check'), false)
assert.deepEqual(base.rules, [])
assert.deepEqual(base.sources, {})
assert.deepEqual(readChainJson(createChainDraft(base).json).rules[0].when, manualWhen())
assert.match(chainActivationHint(manualWhen(), false), /仅手动.*另行确认/)
assert.match(chainActivationHint({ cron: '0 9 * * *' }, false), /定时 0 9.*自动派发/)
assert.match(chainActivationHint(doc.rules[0].when, false), /lab.*report\.\*.*不会重发历史事件/)
assert.match(chainActivationHint(doc.rules[0].when, true), /隔离演示.*不派发真实任务/)
assert.throws(() => buildChain(base, { ...doc, agents: { helper: { ...doc.agents.helper, worker: '' } } }), /worker/)
console.log('通过：空白与单链增量；整条链一次构造，argv 不拆词，验证命令不进中台。')

// AI 编排第二批：buildChain 可选 replaceRule（原位替换语义）
const replaceBase: AutoloopRules = {
  sources: { repo: { name: '仓库' } },
  agents: { w1: { name: '一号', use: 'claude', worker: 'this-pc' }, w2: { name: '二号', use: 'claude', worker: 'this-pc' } },
  rules: [
    { name: '早检', to: 'w1', cwd: '~/p1', when: { cron: '0 8 * * *' }, prompt: '旧任务' },
    { name: '晚检', to: 'w2', cwd: '~/p2', when: { cron: '0 22 * * *' }, prompt: '晚间任务' }
  ]
}
const revised = readChainJson(JSON.stringify({
  sources: {}, agents: {},
  rules: [{ name: '早检', to: 'w1', cwd: '~/p1-new', when: { cron: '0 9 * * *' }, prompt: '修订任务' }],
  verify: { enabled: true, commands: ['fixture-only-verify'] }
}))
const swapped = buildChain(replaceBase, revised, false, { replaceRule: '早检' })
assert.equal(swapped.rules.rules.length, 2, '替换不追加')
assert.equal(swapped.rules.rules[0].name, '早检')
assert.equal(swapped.rules.rules[0].cwd, '~/p1-new')
assert.equal(swapped.rules.rules[0].when.cron, '0 9 * * *')
assert.equal(swapped.rules.rules[1].name, '晚检')
assert.equal(swapped.rules.rules[1].cwd, '~/p2', '其余规则原样不动')
assert.equal(swapped.rules.sources.repo.name, '仓库', '已有来源不受影响')
assert.deepEqual(swapped.verify, revised.verify)
assert.equal(swapped.alreadySaved, false, '替换后内容已变，必须写盘')
assert.equal(replaceBase.rules[0].cwd, '~/p1', '调用方的原配置不被改动')
// 引用已有 Agent：定义相同才放行，被改动过即拒绝（与新增链同一道闸）
assert.throws(() => buildChain(replaceBase, readChainJson(JSON.stringify({
  sources: {}, agents: { w1: { name: '一号', use: 'claude', worker: 'other-pc' } },
  rules: [{ name: '早检', to: 'w1', cwd: '~/p3', when: { cron: '0 9 * * *' }, prompt: 'x' }]
})), false, { replaceRule: '早检' }), /不再相同/)
// 引用已有来源在替换流同样合法（不重复登记）
const withSource = buildChain(replaceBase, readChainJson(JSON.stringify({
  sources: {}, agents: {},
  rules: [{ name: '早检', to: 'w1', cwd: '~/p5', when: { source: 'repo', types: ['push.*'] }, prompt: 'x' }]
})), false, { replaceRule: '早检' })
assert.equal(withSource.rules.rules[0].when.source, 'repo')
assert.equal(withSource.rules.rules.length, 2)
assert.throws(() => buildChain(replaceBase, revised, false, { replaceRule: '不存在' }), /不存在/, '目标不存在时报错，不静默变新增')
assert.throws(() => buildChain(replaceBase, revised), /同名/, '不带选项时同名仍拒绝')
assert.throws(() => buildChain(replaceBase, readChainJson(JSON.stringify({
  sources: {}, agents: {},
  rules: [{ name: '晚检', to: 'w1', cwd: '~/p4', when: { cron: '0 9 * * *' }, prompt: 'x' }]
})), false, { replaceRule: '早检' }), /同名/, '新名字撞别的规则仍拒绝')
console.log('通过：replaceRule 原位替换（不追加、其余不动、目标缺失报错、无选项仍拒同名、新名撞车仍拒）。')

const root = mkdtempSync(join(tmpdir(), 'island-composer-'))
try {
  const path = join(root, 'super', 'drafts.json')
  const store = new SuperDraftStore(path)
  const draft = { ...createChainDraft(base), step: 4, mode: 'json', json: '{"rules": [' }
  assert.equal(store.get().draft, null)
  assert.equal(store.set(draft).ok, true)
  assert.deepEqual(new SuperDraftStore(path).get().draft, draft, '不完整 JSON 也能关岛续写')
  const prev = readFileSync(path, 'utf8')
  const pw = 'fixture-only-private'
  for (const unsafe of [{ ...draft, password: pw }, { ...draft, json: `{"password":"${pw}"` }, { ...draft, json: JSON.stringify({ agents: { me: { command: ['tool', '--api-key', pw] } } }) }]) {
    assert.equal(store.set(unsafe).ok, false)
    assert.equal(readFileSync(path, 'utf8'), prev, '有凭据的片段不落盘，保留上次可恢复版本')
  }

  // 交错 IPC：首次水合前无写入；首写在途时跳过旧的排队编辑，快速关闭重开读到最终步。
  let unblock!: () => void
  const gate = new Promise<void>(resolve => { unblock = resolve })
  const writes: number[] = []
  const api = draftChannel({ superDraftGet: async () => store.get(), superDraftSet: async value => {
    writes.push(Number(value?.step)); if (writes.length === 1) await gate; return store.set(value)
  } })
  await assert.rejects(api.write(null), /未读取/)
  assert.equal((await api.read()).draft?.step, 4)
  const first = api.write({ ...createChainDraft(base), step: 1 }); await Promise.resolve()
  const second = api.write({ ...createChainDraft(base), step: 2 })
  const last = api.write({ ...createChainDraft(base), step: 5 })
  const reopened = api.read(); unblock(); await Promise.all([first, second, last]); assert.equal((await reopened).draft?.step, 5)
  assert.deepEqual(writes, [1, 5])

  // 不依赖本机安装的官方 CLI：磁盘是真 userData 夹具，check/提交/验证/action 边界是假桥。
  const intent = { ...createChainDraft(base), json: prettyChain(doc) }
  const signed = chainReviewJson(doc, base)
  let latest = structuredClone(base), saves = 0, verifications = 0, rejectCheck = true
  const bridge = {
    superRulesRead: async () => ({ ok: true, rules: latest, path }),
    superRulesSave: async (json: string) => {
      saves++; if (rejectCheck) return { ok: false, path, error: '规则「检查报告」的 cwd 要是绝对目录' }
      latest = JSON.parse(json); return { ok: true, path, rules: latest }
    },
    superVerifySet: async (_: string, v: unknown) => { assert.deepEqual(v, doc.verify); return { ok: ++verifications > 1 } }
  }
  const checkpoint = async (v: typeof intent) => { assert.equal(store.set({ ...v }).ok, true) }
  const notify = () => {}
  await assert.rejects(saveReviewedChain(bridge, intent, signed + 'stale', checkpoint, notify), /审查/)
  assert.equal(saves, 0)
  await assert.rejects(saveReviewedChain(bridge, intent, signed, checkpoint, notify), /cwd/)
  assert.equal(store.get().draft?.json, intent.json); assert.equal(verifications, 0); assert.deepEqual(latest, base)
  rejectCheck = false
  latest = { ...base, sources: { other: { name: '打开编辑器后另一条来源被加入' } } }
  await assert.rejects(saveReviewedChain(bridge, intent, signed, checkpoint, notify), /验证门尚未完成/)
  const resumed = (await draftChannel({ superDraftGet: async () => store.get(), superDraftSet: async d => store.set(d) }).read()).draft!
  assert.equal(resumed.phase, 'pending'); assert.equal(saves, 2); assert.equal(verifications, 1)
  const finished = await saveReviewedChain(bridge, resumed, signed, checkpoint, notify)
  assert.equal(finished.alreadySaved, true); assert.equal(saves, 2); assert.equal(verifications, 2)
  assert.equal(latest.rules.length, 1); assert.ok(latest.sources.other); assert.ok(!JSON.stringify(latest).includes('island-only-check'))
  assert.equal(locateChainIssue('规则「检查报告」的 when 的 types 要是事件类型的列表', doc).field, 'when.types')
  assert.equal(locateChainIssue('Agent helper 的 worker 只能用小写字母', doc).field, 'agent.worker')
  assert.equal(locateChainIssue('规则「旧规则」的 cwd 要是绝对目录', doc).step, undefined)
  assert.equal(locateChainIssue('规则「检查报告」的 emits 的 source 不是已登记的来源', doc).step, 5)
  assert.equal(eventExample('report.*'), 'report.test')
  assert.equal(nextCronPreview('0 9 * * *', Date.parse('2026-02-13T23:30Z'), 'Asia/Shanghai'), Date.parse('2026-02-14T01:00Z'))
  assert.equal(nextCronPreview('*/15 * * * *', Date.parse('2026-02-13T23:30Z'), 'UTC'), Date.parse('2026-02-13T23:45Z'))
  assert.equal(nextCronPreview('99 99 * * *', 0, 'UTC'), null)
  console.log('通过：凭据与半成品、IPC 顺序、重开、签名失效、官方 check 定位、验证门单独重试与预演。')

  // 模板/克隆/未路由/空白/粘贴；字段的编辑只改变自己，未知的上游字段保留给 check。
  const old = { name: '晨检', to: 'worker', cwd: '~/project', when: { cron: '0 9 * * *' }, prompt: '检查仓库，向我汇报。', group: 'tools' }
  const existing: AutoloopRules = { ...base, rules: [old], agents: { worker: { name: '检查', use: 'claude', worker: 'this-pc' } } }
  assert.equal(readChainJson(createChainDraft(existing, { rule: old }).json).rules[0].name, '晨检 副本')
  assert.equal(old.name, '晨检'); assert.equal(readChainJson(JSON.stringify({ rule: old })).rules[0].group, 'tools')
  const unrouted = readChainJson(createChainDraft(existing, { source: 'inbox', type: 'received' }).json)
  assert.deepEqual(unrouted.rules[0].when, { source: 'inbox', types: ['received'] }); assert.deepEqual(unrouted.sources, { inbox: { name: 'inbox' } })
  assert.equal(createChainDraft(base, { json: '' }).mode, 'json'); assert.equal(createChainDraft(base, {}).mode, 'form')
  assert.throws(() => readChainJson(JSON.stringify({ ...doc, rules: [old, old] })), /一条/)
  assert.throws(() => readChainJson(JSON.stringify({ ...doc, verifyConfigs: {} })), /不导入/)
  assert.throws(() => readChainJson(JSON.stringify({ cwd: '~/test', commands: ['verify'] })), /不属于中台/)
  const detail = readChainJson(JSON.stringify({ ...doc, rules: [{ ...doc.rules[0], title: 'test-{id}', maxActive: 2, futureFlag: true }] }))
  assert.deepEqual(readChainJson(prettyChain(detail)), detail)
  const manual = { ...old, name: '手动', when: manualWhen(), cwd: '\\\\server\\share\\project' }
  const daily = { ...old, name: '每天', tell: 'always' }
  const withManual = buildChain(existing, readChainJson(JSON.stringify(manual))).rules
  const withDaily = buildChain(withManual, readChainJson(JSON.stringify(daily))).rules
  assert.equal(manual.when.source, 'schedule'); assert.ok(!Object.hasOwn(withDaily.sources, 'schedule'))
  const prefix = manual.when.types![0].slice(0, -2)
  assert.equal(prefix.length, 64); assert.equal(eventInputError(prefix), undefined); assert.ok(eventInputError(prefix + '.'))
  for (const event of ['schedule.tick', 'run.manual', prefix]) assert.equal(typeMatches(manual.when.types, event), false)
  const more = structuredClone(doc); more.verify!.commands = Array.from({ length: 26 }, (_, i) => `fixture-only-verify-${i}`)
  const review = reviewGateSummary(chainReviewJson(more, base), 'chain')
  assert.ok(!review.lines.some(l => l.includes('应用为 Profile')), '建链审查不能暗示会重置信任')
  assert.ok(reviewGateSummary(chainReviewJson(more, base)).lines.some(l => l.includes('L1')), '导入 Profile 时仍要披露信任重置')
  assert.ok(review.ok, review.error); assert.ok(review.hasCommands); assert.ok(review.lines.some(l => l.includes('fixture-only-verify-25')))
  assert.ok(review.lines.some(l => l.includes('["example tool.exe","--label","two words","{prompt}"]')))
  const corrupt = join(root, 'bad.json'); writeFileSync(corrupt, '{bad')
  const unreadable = draftChannel({ superDraftGet: async () => new SuperDraftStore(corrupt).get(), superDraftSet: async () => { throw Error('不应尝试写盘') } })
  await assert.rejects(unreadable.read(), /读取失败/); await assert.rejects(unreadable.write(intent), /未读取/); assert.equal(readFileSync(corrupt, 'utf8'), '{bad')
  let release!: () => void; const writing = new Promise<void>(r => { release = r })
  const tx = api.transaction(async write => { await write(intent); await writing; await write(null) })
  const afterTx = api.read(); release(); await tx; assert.equal((await afterTx).draft, null, '保存过程中卸载重挂必须等提交完毕再读，不复活旧草稿')
  console.log('通过：五入口、原始 JSON 往返、保留字段、完整公共审查、只手动、跨挂载提交屏障、损坏文件不覆盖。')

  const calls: unknown[][] = []
  const actions = { superRuleAction: async (...args: unknown[]) => { calls.push(args); return { ok: true } },
    superEmitTest: async (...args: unknown[]) => { calls.push(args); return { ok: true, lines: ['仅夹具'] } },
    superSourceKeyNew: async (...args: unknown[]) => { calls.push(args); return { ok: true, exists: true } } }
  const send = { kind: 'emit' as const, rule: '检查报告', source: 'lab', type: 'report.test', provider: 'autoloop', demo: false }
  await assert.rejects(confirmedChainAction(actions, send, ''), /再次确认/)
  await assert.rejects(confirmedChainAction(actions, { ...send, type: 'different' }, actionTicket(send)), /再次确认/)
  for (const kind of ['run', 'emit'] as const) {
    const t = { ...send, kind, demo: true }; assert.match((await confirmedChainAction(actions, t, actionTicket(t))).message, /演示回执/)
  }
  const noKey = { ...send, kind: 'key' as const, demo: true }
  await assert.rejects(confirmedChainAction(actions, noKey, actionTicket(noKey)), /不生成/)
  assert.deepEqual(calls, [])
  await confirmedChainAction(actions, send, actionTicket(send)); const run = { ...send, kind: 'run' as const }
  await confirmedChainAction(actions, run, actionTicket(run)); assert.deepEqual(calls, [['lab', 'report.test', undefined, true], ['autoloop', '检查报告', 'run']])
  console.log('通过：改变目标必须重新确认；演示回执不调用动作桥；真发分支仅在假桥上验证。')

  // 可选只读官方 v1.8.4 纯解析器：不 import host/runtime、CLI、插件，不读取用户 rules 或密钥。
  // 生产保存器使用真实临时目录，注入的 check 只调用 parseRules。干净 CI 没有研究副本时仍跑所有必测断言。
  const upstream = process.env.AIISLAND_COMPOSER_RULES_MODULE || fileURLToPath(new URL('../.research/autoloop-live/app/protocol/rules.ts', import.meta.url))
  if (existsSync(upstream)) {
    const { parseRules } = await import(pathToFileURL(upstream).href)
    const rulesPath = join(root, 'rules.json'); writeFileSync(rulesPath, JSON.stringify(withDaily))
    let checks = 0
    const fixture = new AutoloopRulesStore({ homeDir: root, spawnImpl: async ([command, tmp]) => {
      assert.equal(command, 'check'); assert.ok(tmp.startsWith(join(root, '.island-check-'))); checks++
      try { parseRules(readFileSync(tmp, 'utf8'), Date.parse('2026-11-27T00:00Z'), 'UTC'); return { code: 0, stdout: '', stderr: '' } }
      catch (e) { return { code: 1, stdout: '', stderr: (e as Error).message } }
    } })
    const before = readFileSync(rulesPath, 'utf8'), json = prettyChain(buildChain(withDaily, doc).rules)
    const invalid = JSON.parse(json); invalid.rules.at(-1).prompt = 99
    const bad = await fixture.save(JSON.stringify(invalid)); assert.equal(bad.ok, false); assert.equal(readFileSync(rulesPath, 'utf8'), before)
    assert.equal(locateChainIssue(bad.error!, doc).field, 'prompt')
    const good = await fixture.save(json); assert.ok(good.ok, good.error); assert.equal(readFileSync(good.backupPath!, 'utf8'), before)
    assert.equal(fixture.read().rules!.rules.length, 4); assert.equal(checks, 2)
    console.log('通过：官方 parseRules 接受 cron / 仅手动 / 事件与现场 Agent；真实临时文件 check 拒写与成功备份替换。')
  } else console.log('跳过可选上游解析器交叉验算（无研究副本）；必测夹具已通过。')
} finally { rmSync(root, { recursive: true, force: true }) }
