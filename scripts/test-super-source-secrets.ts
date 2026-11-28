// 仅在临时 home 测试；不打印文件内容或凭据。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { SuperSecretsStore } from '../src/main/super/secrets.ts'
import { validSourceId } from '../src/shared/super-source.ts'

const home = mkdtempSync(join(tmpdir(), 'island-source-env-'))
try {
  const store = new SuperSecretsStore({ homeDir: home, validSourceId })
  const file = join(home, 'secrets.env')
  const name = 'AGENT_AUTOLOOP_SECRET_BUILD_CI'
  const prefix = Buffer.concat([Buffer.from('\ufeff# '), Buffer.from([0xff]), Buffer.from(`\r\nOTHER="line one\n${name}=not-a-setting\nline three"\r\nexport ${name} = `)])
  const suffix = Buffer.from('   # keep this comment\r\nEMPTY=\nLAST=no-newline')
  writeFileSync(file, Buffer.concat([prefix, Buffer.from('old-tail'), suffix]))
  assert.equal(store.status('build-ci').tail, 'tail')
  const pasted = 'test # secret with spaces '
  const changed = store.set('build-ci', pasted)
  assert.equal(changed.ok, true)
  assert.equal(changed.tail, 'ces ')
  const bytes = readFileSync(file)
  assert.ok(bytes.subarray(0, prefix.length).equals(prefix) && bytes.subarray(-suffix.length).equals(suffix), '只替换目标值字节')
  assert.ok(parseEnv(bytes.toString('utf8'))[name] === pasted, '上游 loadEnvFile 能取回粘贴的原值')
  for (const value of ['ends-in-newline\n', '\rstarts-in-CR', '', 'a\0bcd']) assert.equal(store.set('build-ci', value).ok, false)
  for (const source of ['', 'Build', 'my_source', 'schedule', 'local\n', ' leading']) assert.equal(store.set(source).ok, false)
  assert.ok(readFileSync(file).equals(bytes))
  assert.equal(store.set('other-ci').ok, true)
  assert.ok(readFileSync(file).subarray(0, bytes.length).equals(bytes))
  assert.ok(!readFileSync(file).toString().endsWith('\n'), '追加不改变原有的无末尾换行风格')
  writeFileSync(file, `${name}=first-key\r\n${name}=other-key\r\n`)
  const duplicate = readFileSync(file)
  assert.equal(store.set('build-ci').ok, false)
  assert.ok(readFileSync(file).equals(duplicate))
  rmSync(file)
  assert.equal(store.status('build-ci').exists, false)
  const generated = store.set('build-ci')
  assert.ok(generated.ok && generated.tail?.length === 4)
  assert.ok(!JSON.stringify(generated).includes(parseEnv(readFileSync(file, 'utf8'))[name]))
  console.log('PASS 验签密钥：临时 home、字节保留、dotenv 回读、拒绝无效输入及重复键、生成仅返回尾号')
} finally { rmSync(home, { recursive: true, force: true }) }
