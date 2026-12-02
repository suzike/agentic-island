// Agent Runtime Catalog：探测并发、65s 缓存、force、单点失败降级、能力声明。
import assert from 'node:assert/strict'
import { AgentRuntimeCatalog } from '../src/main/super/agent-runtime.ts'

let failed = 0
const ok = (cond: boolean, label: string): void => {
  if (cond) console.log(`  ✓ ${label}`)
  else { console.error(`  ❌ ${label}`); failed++ }
}

const run = async (): Promise<void> => {
  let clock = 1_000
  let calls = 0
  const catalog = new AgentRuntimeCatalog({
    now: () => clock,
    probe: async (id) => {
      calls++
      if (id === 'claude') return { installed: true, version: 'Claude 2.1.0' }
      if (id === 'codex') return { installed: false, error: '未找到命令' }
      return { installed: false }
    }
  })
  const a = await catalog.list()
  ok(a.length === 2 && calls === 2, '并发探测两个运行时')
  ok(a[0].installed && a[0].version === 'Claude 2.1.0', '已安装版本透传')
  ok(!a[1].installed && a[1].error === '未找到命令', '未安装原因透传')
  ok(a.every((r) => r.capabilities.plan && r.capabilities.diagnose), '能力声明（规划/诊断）')
  const b = await catalog.list()
  ok(calls === 2 && b === a, '65s 内命中缓存（不再 spawn）')
  clock += 70_000
  await catalog.list()
  ok(calls === 4, '过期后重新探测')
  const c = await catalog.list(true)
  ok(calls === 6 && c.length === 2, 'force 跳过缓存')

  // 单点失败：抛错按未安装，不影响另一个
  const flaky = new AgentRuntimeCatalog({
    probe: async (id) => { if (id === 'claude') throw new Error('spawn EACCES'); return { installed: true, version: 'Codex 0.9' } }
  })
  const d = await flaky.list()
  ok(!d[0].installed && (d[0].error || '').includes('EACCES'), '探针抛错 → 未安装 + 原因')
  ok(d[1].installed && d[1].version === 'Codex 0.9', '另一个运行时不受影响')

  if (failed) {
    console.error(`\n${failed} 项断言失败`)
    process.exitCode = 1
  } else {
    console.log('\n✓ Agent Runtime Catalog 全部通过')
  }
}
run().catch((e) => { console.error(e); process.exitCode = 1 })
