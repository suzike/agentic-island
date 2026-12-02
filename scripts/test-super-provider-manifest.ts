// Provider SDK v2 manifest：版本/本机性或远程/传输/能力声明/游标与动作票据支持。
import assert from 'node:assert/strict'
import { manifestOf } from '../src/shared/super-provider-manifest.ts'
import { AutoloopProvider } from '../src/main/autoloop-provider.ts'

const status = (over: Record<string, unknown> = {}) => ({
  id: 'x', label: 'X', connected: false, live: false, hubDetected: false, mode: 'off' as const,
  url: null, detail: null, keyConfigured: false, updatedAt: null, ...over
})
const caps = { answer: false, ruleAction: false, historyPage: false, why: false, verify: false, freeze: false, budget: false, checkpoint: false, handoff: false }

let failed = 0
const ok = (cond: boolean, label: string): void => {
  if (cond) console.log(`  ✓ ${label}`)
  else { console.error(`  ❌ ${label}`); failed++ }
}

// 1) 纯函数：transport/locality/demo/能力缺省
const httpManifest = manifestOf({ id: 'office', label: 'Office', status: () => status({ mode: 'http', url: 'http://x', capabilities: { ...caps, answer: true } }) as never }, { supportsCursor: true, supportsActionTicket: true })
ok(httpManifest.sdkVersion === '2.0' && httpManifest.transport === 'http', 'manifest：SDK 2.0 + transport=http')
ok(httpManifest.locality === 'remote' && httpManifest.capabilities.answer === true && httpManifest.capabilities.verify === false, '远程实例能力如实声明')
ok(httpManifest.capabilities.checkpoint === false && httpManifest.capabilities.handoff === false, '未声明的检查点/交接能力不会被猜成支持')
ok(httpManifest.supportsCursor && httpManifest.supportsActionTicket, '游标/动作票据支持可声明')
const demoManifest = manifestOf({ id: 'autoloop', label: 'Demo', status: () => status({ mode: 'http', url: 'demo://agent-autoloop' }) as never })
ok(demoManifest.locality === 'demo' && demoManifest.runtime === 'demo', 'demo:// 识别为演示实例')
const cliManifest = manifestOf({ id: 'autoloop', label: 'Local', status: () => status({ mode: 'cli' }) as never })
ok(cliManifest.locality === 'local' && cliManifest.transport === 'cli', '本机 CLI 只读实例')

// 2) 真实 Provider：本机/远程差距 + cursor/ticket 声明
const fakeFetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ seq: 1, cards: [], runs: [], lines: [] }) })
const local = new AutoloopProvider({ homeDir: 'C:/tmp/nohome-manifest-local', fetchImpl: fakeFetch as never, spawnImpl: async () => ({ code: -1, stdout: '', stderr: '' }), cursorFile: 'C:/tmp/cursor.json' })
local.configure({ enabled: true, url: 'http://local', ownerKey: 'k', pollMs: 60 })
await local.pollOnce()
const lm = local.manifest()
ok(lm.locality === 'local' && lm.transport === 'http' && lm.capabilities.verify === true && lm.capabilities.freeze === true, '本机 manifest：验证/冻结/预算可用')
ok(lm.supportsCursor === true && lm.supportsActionTicket === true, '本机 manifest：cursor 与动作票据开启')
local.stop()

const remote = new AutoloopProvider({ id: 'office', label: 'Office', homeDir: 'C:/tmp/nohome-manifest-remote', fetchImpl: fakeFetch as never, spawnImpl: async () => ({ code: -1, stdout: '', stderr: '' }) })
remote.configure({ enabled: true, url: 'http://office', ownerKey: 'k', pollMs: 60 })
await remote.pollOnce()
const rm = remote.manifest()
ok(rm.locality === 'remote' && rm.capabilities.verify === false && rm.capabilities.budget === false, '远程 manifest：不继承本机验证/预算')
ok(rm.supportsCursor === false, '未配置 cursorFile 时如实声明不支持')
remote.stop()

if (failed) {
  console.error(`\n${failed} 项断言失败`)
  process.exitCode = 1
} else {
  console.log('\n✓ Provider manifest 全部通过')
}
