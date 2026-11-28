// MATLAB 不需要许可证即可核对参数；其余三个片段在可用的本机解释器里验证。永不连真实中台。
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sourceSnippet, type SourceLanguage } from '../src/shared/super-source.ts'

const dir = mkdtempSync(join(tmpdir(), 'island-snippet-'))
const fake = randomBytes(32).toString('base64url'), seen: { auth: boolean; body: Record<string, unknown> }[] = []
const env = { ...process.env, AUTOLOOP_KEY: fake, NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1', HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', BASH_ENV: '' }
const run = (exe: string, argv: string[]) => new Promise<boolean>((done, fail) => execFile(exe, argv, { env, cwd: dir, shell: false, windowsHide: true, timeout: 20_000 }, (e) => {
  if (e?.code === 'ENOENT') return done(false)
  if (e) return fail(new Error(`${exe} 的片段未通过（不输出源码或凭据）`))
  done(true)
}))
const server = createServer(async (req, res) => {
  let raw = ''; for await (const c of req) raw += c
  seen.push({ auth: req.url === '/v1/events' && req.method === 'POST' && req.headers.authorization === `Bearer ${fake}`, body: JSON.parse(raw) })
  res.setHeader('Content-Type', 'application/json'); res.end('{}')
})
try {
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const type = 'sim.fail', subject = 'pump/bench:1#17@lab'
  const available: string[] = []
  for (const lang of ['matlab', 'python', 'powershell', 'curl'] as SourceLanguage[]) {
    const code = sourceSnippet(lang, base + '/', type, subject)
    assert.ok(code.includes(`${base}/v1/events`) && code.includes('AUTOLOOP_KEY') && !code.includes(fake))
    assert.ok(sourceSnippet(lang, base, type, subject, fake).includes(fake))
    assert.ok(!sourceSnippet(lang, base, type).includes('你的主题'))
    assert.throws(() => sourceSnippet(lang, 'demo://local', type, subject)); assert.throws(() => sourceSnippet(lang, base, 'sim fail', subject))
    assert.throws(() => sourceSnippet(lang, base, type, "pump's label")); assert.throws(() => sourceSnippet(lang, base, type, subject, 'unknown format'))
    if (lang === 'matlab') {
      assert.ok(code.includes("getenv('AUTOLOOP_KEY')") && code.includes("struct('id', char(java.util.UUID.randomUUID()), 'type', 'sim.fail', 'subject', 'pump/bench:1#17@lab')") && code.includes("'MediaType', 'application/json'") && !code.includes('sprintf('))
      continue
    }
    if (lang === 'python') {
      // 在没有 requests 的 Node CI 上无需联网装包；Python 执行片段并以记录器断言传给 requests 的契约。
      const path = join(dir, 'example.py'); writeFileSync(path, code)
      const verify = `import sys, types, os, uuid, runpy\ncount = []\ndef post(url, **kw):\n assert url == sys.argv[2] and kw['headers']['Authorization'] == 'Bearer ' + os.environ['AUTOLOOP_KEY']\n body = kw['json']; assert body['type'] == 'sim.fail' and body['subject'] == 'pump/bench:1#17@lab' and uuid.UUID(body['id']).version == 4 and kw['allow_redirects'] is False\n count.append(1); return types.SimpleNamespace(status_code=200)\nsys.modules['requests'] = types.SimpleNamespace(post=post)\nrunpy.run_path(sys.argv[1]); assert count == [1]`
      if (await run('python', ['-I', '-c', verify, path, `${base}/v1/events`])) available.push('Python（requests 记录器）')
      continue
    }
    if (lang === 'curl') {
      if (!await run('openssl', ['version']) || !await run('curl', ['--version'])) continue
      if (!await run('bash', ['--noprofile', '--norc', '-c', code])) continue
    } else {
      const file = join(dir, 'example.ps1'); writeFileSync(file, '\ufeff' + code)
      if (!await run(process.platform === 'win32' ? 'powershell' : 'pwsh', ['-NoProfile', '-NonInteractive', '-File', file])) continue
    }
    const received = seen.at(-1)
    assert.ok(received?.auth && received.body.type === type && received.body.subject === subject && typeof received.body.id === 'string' && received.body.id.length >= 32)
    available.push(`${lang}（回环假 HTTP）`)
  }
  assert.equal(new Set(seen.map((x) => x.body.id)).size, seen.length)
  console.log(`PASS 四语言环境变量、id、地址与输入契约；MATLAB 结构检查；本机执行：${available.join('、') || '无可用解释器'}`)
} finally { server.closeAllConnections(); if (server.listening) await new Promise<void>((r) => server.close(() => r())); rmSync(dir, { recursive: true, force: true }) }
