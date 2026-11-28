// node --experimental-strip-types scripts/test-super-memory-source.ts
// §F.3-5 沉淀链最后一环「知识库可检索」：循环记忆文件（userData/super/memory/*.md）接入第二大脑的纯逻辑。
//  - 列表：目录不存在=空表、updatedAt=mtime 降序、非 .md 与无名文件忽略
//  - 坏文件跳过：读失败/是目录的单个坏文件不影响其余记忆
//  - 检索：关键词→规则名（CJK 2-gram），命中才返回、按命中数排序；空查询=空表
//  - 标题格式：「循环记忆 · <规则名>」（与 brain.ts 语料、记忆面板提示共用一份常量）
// 不启动 Electron；文件走临时目录。目标模块顶层零 import（fs 经 SuperMemoryIo 注入），直载。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listSuperMemory, searchSuperMemory, type SuperMemoryIo, SUPER_MEMORY_SOURCE_LABEL, superMemoryDocTitle } from '../src/renderer/src/logic/super-memory-source.ts'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

const io: SuperMemoryIo = {
  readdir: (dir, opts) => readdir(dir, opts),
  readFile: (file) => readFile(file, 'utf8'),
  stat: (file) => stat(file)
}

const dirs: string[] = []
const fresh = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'island-smem-'))
  dirs.push(dir)
  return dir
}

try {
  /* ---- 1. 列表：正常目录、updatedAt=mtime 降序、非 .md 忽略 ---- */
  {
    const dir = fresh()
    writeFileSync(join(dir, '评审.md'), '- 合并前先跑 lint\n- 大改动先拆 PR', 'utf8')
    await sleep(60) // mtime 粒度：错开写入时间，保证降序断言确定
    writeFileSync(join(dir, '部署.md'), '- 发版前先在预发环境验证', 'utf8')
    writeFileSync(join(dir, 'notes.txt'), '不是记忆文件', 'utf8')
    mkdirSync(join(dir, '子目录'))
    const items = await listSuperMemory(dir, io)
    assert.deepEqual(items.map((i) => i.rule), ['部署', '评审'], '按 updatedAt 降序（最近提炼在前）')
    assert.equal(items[0].md, '- 发版前先在预发环境验证')
    assert.equal(typeof items[0].updatedAt, 'number', 'updatedAt=mtime 毫秒')
    assert.ok((items[0].updatedAt ?? 0) > 0)
    assert.ok((items[1].updatedAt ?? 0) < (items[0].updatedAt ?? 0))
  }

  /* ---- 2. 坏文件跳过：目录冒充 .md / 无规则名的 .md，不影响其余 ---- */
  {
    const dir = fresh()
    writeFileSync(join(dir, '评审.md'), '- 合并前先跑 lint', 'utf8')
    mkdirSync(join(dir, '坏.md')) // 目录以 .md 结尾：readFile 会失败，必须只跳过自身
    writeFileSync(join(dir, '.md'), '没有规则名', 'utf8')
    const items = await listSuperMemory(dir, io)
    assert.deepEqual(items.map((i) => i.rule), ['评审'], '坏文件只跳过自身，好记忆保留')
  }

  /* ---- 3. 检索：关键词→规则名；规则名也能搜；空查询/无命中=空表 ---- */
  {
    const dir = fresh()
    writeFileSync(join(dir, '评审.md'), '- 合并前先跑 lint 与类型检查', 'utf8')
    writeFileSync(join(dir, '部署.md'), '- 发版前先在预发环境验证；lint 通过再合并', 'utf8')
    const items = await listSuperMemory(dir, io)
    // 正文关键词：两条都含 lint（部署还含预发）→ 都命中；两个泛命中的先后顺序不是被测特性
    // （评分 tie-break 跨 Node 版本不稳定，CI Node22 实测会翻转），按集合断言。
    const hit = searchSuperMemory(items, 'lint')
    assert.deepEqual([...hit.map((i) => i.rule)].sort(), ['部署', '评审'].sort())
    assert.ok(hit.some((i) => i.rule === '部署' && i.md.includes('预发')))
    // CJK 2-gram：搜「预发」命中部署
    assert.deepEqual(searchSuperMemory(items, '预发').map((i) => i.rule), ['部署'])
    // 规则名可搜：搜「评审」命中评审.md（正文没有该词，靠规则名命中）
    assert.deepEqual(searchSuperMemory(items, '评审').map((i) => i.rule), ['评审'])
    // 无命中 / 空查询
    assert.deepEqual(searchSuperMemory(items, '不存在的关键词'), [])
    assert.deepEqual(searchSuperMemory(items, ''), [])
    assert.deepEqual(searchSuperMemory(items, '   '), [])
  }

  /* ---- 4. 空目录 / 目录不存在 = 空表（不是错误） ---- */
  {
    const empty = fresh()
    assert.deepEqual(await listSuperMemory(empty, io), [])
    assert.deepEqual(await listSuperMemory(join(empty, '根本不存在'), io), [])
  }

  /* ---- 5. 标题格式：与 brain.ts 语料、记忆面板提示共用一份常量 ---- */
  assert.equal(SUPER_MEMORY_SOURCE_LABEL, '循环记忆')
  assert.equal(superMemoryDocTitle('评审'), '循环记忆 · 评审')
  assert.equal(superMemoryDocTitle('review-bot'), '循环记忆 · review-bot')

  console.log('test-super-memory-source: 全部断言通过（列表/坏文件跳过/检索命中/空目录/标题格式）')
} finally {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
}
