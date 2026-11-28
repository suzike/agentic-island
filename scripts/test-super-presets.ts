// M2：模板必须是可编辑的增量；仅在临时目录测试轮询脚本，不访问真实中台或用户目录。
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { FOLDER_POLLER, RULE_TEMPLATES, SOURCE_TEMPLATES, folderChainJson, fromTemplate, matlabSerial, sourceFromTemplate } from '../src/renderer/src/logic/studioPresets.ts'
import { describeCron } from '../src/renderer/src/logic/cronDesc.ts'
import { buildChain, readChainJson } from '../src/renderer/src/logic/chainComposer.ts'
import type { AutoloopRules } from '../src/shared/protocol.ts'

const base: AutoloopRules = { sources: { local: { name: '本机' } }, agents: { claude: { name: 'Claude', use: 'claude', worker: 'this-pc' }, codex: { name: 'Codex', use: 'codex', worker: 'this-pc' } }, rules: [] }
const examples = RULE_TEMPLATES.map(t => {
  const { rule, verify } = fromTemplate(t, base)
  if (t.id === 'blank') rule.prompt = '在测试项目里生成报告。'
  if (t.id === 'mbd') { assert.equal(rule.group, 'matlab'); assert.match(verify!.commands[0], /Program Files\\MATLAB\\R2023b\\bin\\matlab.exe/); assert.equal(verify!.enabled, false) }
  return rule
})
assert.equal(examples.length, 5)
const sample = { ...base, rules: examples }
assert.notEqual(fromTemplate(RULE_TEMPLATES[0], sample).rule.name, examples[0].name)
const lookup = RULE_TEMPLATES.find(t => t.id === 'alerts')!; fromTemplate(lookup, base).rule.when.types!.push('new.type')
assert.deepEqual(lookup.rule.when.types, ['alert.*'])
const [a,b,c] = matlabSerial([{ ...examples[0], parallel: 3 }, { ...examples[1], parallel: 4 }, examples[2]], new Set([examples[1].name]))
assert.deepEqual([a.group, a.parallel, b.group, b.parallel], ['matlab', undefined, 'matlab', undefined]); assert.equal(c, examples[2])
for (const p of SOURCE_TEMPLATES) { const [id, def] = sourceFromTemplate(p, { [p.id]: { name: '已有' } }); assert.equal(id, `${p.id}-2`); assert.equal(def.name, p.label); assert.equal(def.adapter, 'adapter' in p ? p.adapter : undefined) }
const folder = buildChain(base, readChainJson(folderChainJson(base, 'folder')))
assert.equal(folder.rule.when.cron, '*/5 * * * *'); assert.equal(folder.rules.agents[folder.rule.to].use, 'command'); assert.equal(folder.rules.agents[folder.rule.to].command?.[4], '.\\folder-poller.ps1')
for (const [expr, desc] of [['* * * * *', '每分钟'], ['*/15 * * * *', '每 15 分钟'], ['0 8 * * *', '每天 08:00'], ['30 9 * * 1-5', '工作日 09:30'], ['5,35 * * * *','每小时 05、35 分'], ['0 12,18 * * *', '每天 12:00、18:00'], ['0 9 * * 7', '每周日 09:00']]) assert.deepEqual(describeCron(expr), { desc, fallback: false })
for (const expr of ['60 8 * * *', '0 24 * * *', '*/0 * * * *', '0 9 32 * *', '0 9 * * 8', '0 9 L * *','0 9 2 * 3']) assert.deepEqual(describeCron(expr), { desc: expr, fallback: true })
console.log('通过：五种规则模板、六种来源模板、串行组和五段 cron 预览。')

if (process.env.AIISLAND_COMPOSER_RULES_MODULE) {
  const { parseRules } = await import(pathToFileURL(process.env.AIISLAND_COMPOSER_RULES_MODULE).href)
  parseRules(JSON.stringify(sample), Date.now(), 'UTC'); parseRules(JSON.stringify(folder.rules), Date.now(), 'UTC')
  console.log('通过：上游官方纯解析器接受五种完成填写的模板与无模型轮询配置。')
}
if (process.platform === 'win32') {
  const dir = await mkdtemp(join(tmpdir(), 'island-folder-template-')), incoming = join(dir, 'incoming'), cursor = join(dir, 'cursor.json'), ps = join(dir, 'poll.ps1')
  const events: { id: string; type: string; subject: string }[] = []
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/events' || req.headers.authorization !== 'Bearer local-fixture') { res.writeHead(400).end(); return }
    const chunks = []; for await (const b of req) chunks.push(Buffer.from(b)); events.push(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"routed":[]}')
  })
  try {
    server.listen(0,'127.0.0.1'); await once(server,'listening'); const addr = server.address(); assert.ok(addr && typeof addr !== 'string')
    await mkdir(incoming); await writeFile(ps, '\ufeff' + FOLDER_POLLER, 'utf8'); await writeFile(join(incoming,'之前的文件.txt'), '')
    const run = async () => (await promisify(execFile)('powershell.exe', ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',ps,'-Folder',incoming,'-StateFile',cursor], { windowsHide:true, timeout:20000, env:{ ...process.env, AUTOLOOP_URL:`http://127.0.0.1:${addr.port}`, AUTOLOOP_KEY:'local-fixture' } })).stdout
    assert.match(await run(), /NOTHING/); await writeFile(join(incoming,'报告 1.txt'), 'sample')
    assert.match(await run(), /DONE: 1/); assert.match(await run(), /NOTHING/); assert.equal(events.length, 1)
    assert.match(events[0].id, /^[A-F0-9]{64}$/); assert.equal(events[0].subject, events[0].id); assert.equal(events[0].type, 'folder.created')
    console.log('通过：PowerShell 首次建基线、真实新文件发一次、下次不重发（仅临时回环服务）。')
  } finally { server.closeAllConnections(); if (server.listening) await new Promise<void>(resolve => server.close(() => resolve())); await rm(dir,{ recursive:true, force:true }) }
}
