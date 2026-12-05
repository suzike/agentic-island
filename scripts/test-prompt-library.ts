// 运行：node --experimental-strip-types scripts/test-prompt-library.ts
// P1 验收：normalize 白名单/钳制/防环、版本截断（20+星标）、坏文件恢复、回收站 30 天惰性清理
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPromptLibraryStore, normalizePromptLibrary, normalizePrompt } from '../src/main/prompt-library-store.ts'

let n = 0
const ok = (cond: boolean, msg: string): void => { n++; console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) process.exitCode = 1 }

// ---- normalizePromptLibrary：防环 + 悬空 groupId 置 null ----
{
  const lib = normalizePromptLibrary({
    groups: [
      { id: 'a', name: 'A', parentId: null },
      { id: 'b', name: 'B', parentId: 'a' },
      { id: 'x', name: 'X', parentId: 'ghost' }, // 悬空父
      { id: 'y', name: 'Y', parentId: 'y' } // 自环
    ],
    prompts: [
      { title: 'T1', body: 'B1', groupId: 'a' },
      { title: 'T2', body: 'B2', groupId: 'ghost' }, // 悬空组引用
      { body: 'B3' } // 无标题有正文 → 保留（title 兜底"未命名"）
    ]
  })
  ok(lib.groups.length === 2, '防环：悬空/自环分组被过滤（2/4）')
  ok(lib.prompts.length === 3, '空标题有正文保留且 title 兜底')
  ok(lib.prompts[0].groupId === 'a', '有效组引用保留')
  const analysis = normalizePromptLibrary({ prompts: [{ title: '自定义分析', body: 'B', kind: 'analysis' }] })
  ok(analysis.prompts[0].kind === 'analysis', 'kind=analysis 持久化往返不被改成 snippet')
  ok(lib.prompts[1].groupId === null, '悬空组引用置 null')
  ok(lib.prompts[2].title === '未命名', 'title 兜底未命名')
}

// ---- normalizePrompt：版本截断（星标永久+最近 20）----
{
  const versions = Array.from({ length: 30 }, (_, i) => ({ id: `v${i}`, body: `b${i}`, at: i }))
  const versionsWithStar = [{ id: 'star-old', body: 's', at: 0, starred: true }, ...versions]
  const p = normalizePrompt({ title: 'T', body: 'B', versions: versionsWithStar }, 0)
  ok(p.versions!.length === 21, `版本截断：星标 1 + 最近 20 = 21（实际 ${p.versions!.length}）`)
  ok(p.versions!.some((v) => v.id === 'star-old'), '星标版本永久保留')
  ok(p.versions!.every((v) => typeof v.body === 'string'), '版本 body 白名单')
}

// ---- store 生命周期：临时目录 ----
const dir = mkdtempSync(join(tmpdir(), 'island-prompts-'))
const file = join(dir, 'prompts.json')
const store = createPromptLibraryStore({ filePath: () => file })
{
  const lib0 = store.load() as { version: number; prompts: unknown[] }
  ok(lib0.version === 1 && lib0.prompts.length === 0, '无文件 → 空库')
  store.save({
    version: 1, updatedAt: Date.now(),
    groups: [{ id: 'g1', name: '研发', parentId: null, order: 0 }],
    prompts: [
      { id: 'p1', title: '审查', body: '审查代码', groupId: 'g1', tags: ['code'], useCount: 3, versions: [{ id: 'v1', body: '旧', at: 1 }] },
      { id: 'p2', title: 'T2', body: 'B2', trashed: true, trashedAt: Date.now() - 31 * 86400000 }
    ]
  })
  const lib2 = store.load()
  ok(lib2.prompts.length === 2, '保存→加载往返（2 条）')
  ok(lib2.prompts[0].tags[0] === 'code' && lib2.prompts[0].useCount === 3, '字段往返一致')
  ok(lib2.prompts[0].versions!.length === 1, '版本往返一致')
}

// ---- 坏文件恢复：坏 JSON → .bad.json 备份 + 明确 loadFailed（绝不自动播种） ----
{
  writeFileSync(file, '{broken json!!')
  const lib = store.load() as { loadFailed?: boolean }
  ok(lib.loadFailed === true, '坏 JSON → 返回 loadFailed 而不是伪装空库')
  ok(existsSync(file.replace(/\.json$/, '.bad.json')), '坏文件备份 .bad.json 留证')
}
// ---- 回收站 30 天惰性清理 ----
{
  const lib = { version: 1 as const, groups: [], prompts: [], updatedAt: Date.now() }
  store.save({ ...lib, prompts: [
    { id: 'live', title: '活条目', body: 'L', versions: [{ id: 'v0', body: '初版', at: 0 }] },
    { id: 'fresh', title: '新删', body: 'B', trashed: true, trashedAt: Date.now() - 5 * 86400000 },
    { id: 'stale', title: '旧删', body: 'B', trashed: true, trashedAt: Date.now() - 31 * 86400000 }
  ] })
  const cleaned = store.gcTrashed()
  const ids = cleaned.prompts.map((p) => p.id)
  ok(ids.includes('live') && ids.includes('fresh') && !ids.includes('stale'), 'gcTrashed：31 天前回收站清除、5 天前与活条目保留')
  const again = store.gcTrashed()
  ok(again.prompts.length === cleaned.prompts.length && again.prompts.every((p) => ids.includes(p.id)), 'gcTrashed 幂等：二次调用结果一致（启动惰性接线安全）')
  ok(cleaned.prompts.find((p) => p.id === 'live')?.versions?.length === 1, 'gcTrashed 不动活条目的版本')
}

// ---- P12：resolvePromptRefs（规则 prompt 的 @prompt:<id> 替换与降级）----
{
  const { resolvePromptRefs } = await import('../src/main/autoloop-config.ts')
  const rules = {
    sources: {}, agents: {},
    rules: [
      { name: 'r1', when: { cron: '0 9 * * 1-5' }, to: 'claude', prompt: '@prompt:p1' },
      { name: 'r2', when: { cron: '0 10 * * *' }, to: 'codex', prompt: '@prompt:ghost' },
      { name: 'r3', when: { cron: '0 11 * * *' }, to: 'claude', prompt: '普通文本不替换' }
    ]
  }
  const r = resolvePromptRefs(rules as never, (id) => (id === 'p1' ? '库正文' : null))
  const rulesArr = (r.rules as { rules: { name: string; prompt: string }[] }).rules
  ok(rulesArr[0].prompt === '库正文', 'P12 替换 @prompt:p1 → 库正文')
  ok(rulesArr[1].prompt === '@prompt:ghost' && r.unresolved.includes('ghost'), 'P12 缺失条目保留占位并计入 unresolved（永不悬空）')
  ok(rulesArr[2].prompt === '普通文本不替换', 'P12 非引用文本不动')
}
// ---- P13 补种：老库（无方法条目）升级补入方法目录；已有任一方法条目（含回收站）则不动 ----
{
  const { ensureMethodSeeds, methodSeedsFromCatalog } = await import('../src/renderer/src/logic/methodologies.ts')
  const oldLib = normalizePromptLibrary({ groups: [{ id: 'g1', name: '研发', parentId: null }], prompts: [{ id: 's1', title: '旧种子', body: 'B', source: { kind: 'seed' } }] })
  const ensured = ensureMethodSeeds(oldLib)
  assert.ok(ensured, '无方法条目的老库需要补种')
  assert.equal(ensured!.prompts.filter((p) => p.kind === 'method').length, methodSeedsFromCatalog().length, '补入整套方法目录')
  assert.ok(ensured!.groups.some((g) => g.id === 'seed-g-methods'), '补种时带上方法分组（防悬空 groupId）')
  assert.equal(ensureMethodSeeds(ensured!), null, '已有方法条目 → 不再补种（幂等）')
  const trashedOnly = normalizePromptLibrary({ prompts: methodSeedsFromCatalog().map((p) => ({ ...p, trashed: true, trashedAt: Date.now() })) })
  assert.equal(ensureMethodSeeds(trashedOnly), null, '方法条目全在回收站（用户明确不要）→ 不再补种')
  const rated = normalizePrompt({ title: 'T', body: 'B', lastUsedAt: 1000, ratedAt: 2000 }, 0)
  assert.equal(rated.ratedAt, 2000, 'ratedAt 效果标记水位往返一致')
}

rmSync(dir, { recursive: true, force: true })
console.log(`\n${n} 项断言，${process.exitCode ? '存在失败' : '全部通过'} — test-prompt-library`)
process.exit(process.exitCode || 0)
