// M4（v1.1 Polarion 需求闭环）第二批离线验证：雷达产出的「消费断点」修复。
// 覆盖：
// 1. parseChangedLines：ask 卡/summary 里的「LPTM-<id>｜<标题>｜<摘要>」清单行解析——
//    全角/半角竖线、空标题、无摘要段、列表装饰容错、非清单行忽略、去重保序、20 行上限、
//    超长输入截断、CRLF、畸形输入不抛错。旧格式 `polarion.changed <ID> <标题>` 行不再被误当清单。
// 2. readbackScript 生成器：脚本含关键约定（POLARION_READBACK_CMD / npx claude -p / {project}{id}
//    占位符 / 单行 JSON / 退出码 0=1=2 语义），合法项目 ID 原样内嵌、非法输入落空串不注入；
//    全文无密钥字样。并真实执行生成的脚本（凭据通道用本地桩，零网络）验证退出码约定：
//    正常读回=0、解析失败=1、字段不符=2、缺参数=1。
// 3. mbd.json 模板接线：雷达 prompt 要求 ask 卡收口（每行清单格式）且保留 emits 进阶说明；
//    delivery prompt 带枚举自指导步骤；desc 指向 readbackScript 生成器。不连真实 Polarion MCP。
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { strict as assert } from 'node:assert'
import { parseChangedLines } from '../src/shared/polarion-ids.ts'
import { readbackScript, READBACK_SCRIPT_NAME } from '../src/main/super/polarion-readback.ts'

let failed = 0
const ok = (cond: boolean, label: string): void => {
  if (cond) console.log(`  ✓ ${label}`)
  else { console.error(`  ❌ ${label}`); failed++ }
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

async function main(): Promise<void> {
  // ===== 1. parseChangedLines =====
  console.log('[1] parseChangedLines（清单行解析：竖线/空标题/装饰/上限/兜底）')
  {
    // 全角竖线（模板约定格式）
    const full = parseChangedLines('今日变更如下：\nLPTM-965｜adasar 状态更新｜status 变为 in work\nLPTM-978｜新增制动接口｜targetVersion 2.1.0')
    ok(full.length === 2 && full[0].id === 'LPTM-965' && full[0].title === 'adasar 状态更新' && full[0].summary === 'status 变为 in work', '全角竖线三段解析')
    ok(full[1].id === 'LPTM-978' && full[1].title === '新增制动接口', '多行保序')
    // 半角竖线与混用
    const half = parseChangedLines('LPTM-5|t1|s1\nLPTM-6｜t2|s2')
    ok(half.length === 2 && half[0].title === 't1' && half[1].title === 't2' && half[1].summary === 's2', '半角竖线与全角混用都认')
    // 摘要里再出现竖线：属于摘要文本，不再切分
    const inner = parseChangedLines('LPTM-5｜t｜a|b｜c')
    ok(inner.length === 1 && inner[0].summary === 'a|b｜c', '摘要内竖线不切分')
    // 空标题 / 缺摘要段
    const empty = parseChangedLines('LPTM-9｜｜状态改了\nLPTM-10｜只有标题')
    ok(empty.length === 2 && empty[0].id === 'LPTM-9' && empty[0].title === '' && empty[0].summary === '状态改了', '空标题是合法上报')
    ok(empty[1].title === '只有标题' && empty[1].summary === '', '缺摘要段按空摘要处理')
    // 列表装饰容错（Agent 常见输出形态）
    const deco = parseChangedLines('- LPTM-12｜t｜s\n* LPTM-13｜t｜s\n• LPTM-14｜t｜s\n1. LPTM-15｜t｜s\n2、LPTM-16｜t｜s\n12) LPTM-17｜t｜s')
    ok(deco.length === 6 && deco[0].id === 'LPTM-12' && deco[5].id === 'LPTM-17', '列表装饰（- * • 1. 2、12)）剥掉再认')
    // 非清单行忽略：纯提及、旧格式 polarion.changed 行、ID 藏在行中间
    ok(parseChangedLines('需求 LPTM-965 已实现。\npolarion.changed LPTM-978 标题\n见到 LPTM-5｜t｜s 的情况').length === 0, '非清单行整行忽略（含旧 polarion.changed 格式）')
    ok(parseChangedLines('LPTM-abc｜t\nLPTM-｜t｜s\nLPTM-99 x｜t｜s').length === 0, '无数字 ID / ID 后缺分隔符的行忽略')
    // CRLF 与首尾空白
    const crlf = parseChangedLines('  LPTM-3｜t｜s\r\n\r\nLPTM-4｜t2｜s2\r\n')
    ok(crlf.length === 2 && crlf[0].id === 'LPTM-3' && crlf[1].id === 'LPTM-4', 'CRLF 与行首尾空白容忍')
    // 去重保序 + 20 行上限
    const dup = parseChangedLines('LPTM-7｜a｜x\nLPTM-7｜b｜y\nLPTM-8｜c｜z')
    ok(dup.length === 2 && dup[0].title === 'a' && dup[1].id === 'LPTM-8', '同 ID 只留第一行（去重保序）')
    const many = Array.from({ length: 25 }, (_, i) => `LPTM-${100 + i}｜t${i}｜s${i}`).join('\n')
    const capped = parseChangedLines(many)
    ok(capped.length === 20 && capped[0].id === 'LPTM-100' && capped[19].id === 'LPTM-119', '清单行上限 20 且保序')
    // 超长输入截断 + 巨文本毫秒级
    const far = `${'x'.repeat(199_000)}\nLPTM-42｜t｜s\n${'y'.repeat(199_000)}\nLPTM-43｜t｜s`
    const t0 = Date.now()
    const farOut = parseChangedLines(far)
    ok(JSON.stringify(farOut) === '[{"id":"LPTM-42","title":"t","summary":"s"}]' && Date.now() - t0 < 2000, `200k 截断后的行才参与（${Date.now() - t0}ms）`)
    // 畸形输入兜底（不抛错）
    const evil = parseChangedLines as unknown as (t: unknown) => { id: string }[]
    ok(JSON.stringify(evil(null)) === '[]' && JSON.stringify(evil(42)) === '[]' && JSON.stringify(evil('')) === '[]', '非字符串/空输入返回 [] 不抛错')
    ok(parseChangedLines('没有清单').length === 0, '无清单行返回空')
  }

  // ===== 2. readbackScript 生成器 =====
  console.log('[2] readbackScript（脚本模板生成：关键约定/无凭据/真实执行验证退出码）')
  {
    const script = readbackScript('SPE23_LP1_TM_001')
    ok(script.includes(`node ${READBACK_SCRIPT_NAME} <需求ID>`) && script.includes('LPTM-965'), '用法与示例写入脚本头')
    ok(script.includes('POLARION_READBACK_CMD') && script.includes('{project}') && script.includes('{id}'), '自接通道环境变量与 {project}/{id} 占位符')
    ok(script.includes('npx claude -p'), '默认通道走 npx claude -p（借会话里的 MCP，不内嵌凭据）')
    ok(script.includes('"SPE23_LP1_TM_001"'), '合法项目 ID 原样内嵌')
    ok(script.includes('noSoftwareCoverage') && script.includes('targetVersion') && script.includes('status'), '输出字段四件套齐')
    ok(script.includes('JSON.stringify(rec)') && !script.includes('JSON.stringify(rec, '), '单行 JSON 输出')
    ok(script.includes('0 = 字段符合预期') && script.includes('process.exit(1)') && script.includes('process.exit(good ? 0 : 2)'), '退出码 0/1/2 约定成文且落地')
    ok(/password|passwd|api[_-]?key|apikey|secret|authorization|bearer\s|\btoken\b/i.test(script) === false, '全文无密钥字样')
    // 非法项目 ID：落空串，绝不把元字符带进脚本
    const evilScript = readbackScript("X'; process.exit(9); '")
    ok(evilScript.includes('const project = ""') && !evilScript.includes('process.exit(9)'), '非法项目 ID 落空串（无注入）')
    ok(readbackScript('').includes('const project = ""'), '空项目 ID 落空串')

    // —— 真实执行生成的脚本：凭据通道用本地桩（零网络），验证调用+解析+退出码约定 ——
    const tmp = mkdtempSync(join(tmpdir(), 'island-m4b-'))
    const scriptPath = join(tmp, READBACK_SCRIPT_NAME)
    const stubPath = join(tmp, 'stub-readback.mjs')
    writeFileSync(scriptPath, script)
    writeFileSync(stubPath, [
      "const mode = process.env.STUB_MODE || 'ok'",
      "const id = process.argv[3] || 'LPTM-965' // 命令模板是 <stub> {project} {id}：project 在 argv[2]、ID 在 argv[3]",
      "const rec = { id, status: 'reviewed', noSoftwareCoverage: false, targetVersion: '2.1.0' }",
      "if (mode === 'fenced') { console.log('读好了：'); console.log('```json'); console.log(JSON.stringify(rec)); console.log('```') }",
      "else if (mode === 'garbage') console.log('读了，但没给你 json')",
      "else if (mode === 'empty') { /* 什么都不输出 */ }",
      "else if (mode === 'wrongid') console.log(JSON.stringify({ ...rec, id: 'LPTM-111' }))",
      "else if (mode === 'missing') console.log(JSON.stringify({ id, status: '', targetVersion: '' }))",
      'else console.log(JSON.stringify(rec))'
    ].join('\n'))
    const run = (args: string[], mode?: string): { code: number | null; stdout: string } => {
      const r = spawnSync(process.execPath, [scriptPath, ...args], {
        encoding: 'utf8',
        env: { ...process.env, POLARION_READBACK_CMD: `node "${stubPath}" {project} {id}`, ...(mode ? { STUB_MODE: mode } : {}) }
      })
      return { code: r.status, stdout: (r.stdout || '').trim() }
    }
    try {
      ok(run([]).code === 1, '缺参数 → 退出码 1')
      const good = run(['LPTM-965'])
      ok(good.code === 0 && good.stdout === '{"id":"LPTM-965","status":"reviewed","noSoftwareCoverage":false,"targetVersion":"2.1.0"}', '正常读回 → 退出码 0 + 单行 JSON（占位符替换生效）')
      ok(run(['LPTM-965'], 'fenced').code === 0, '代码围栏与闲话容忍 → 退出码 0')
      ok(run(['LPTM-965'], 'garbage').code === 1, '输出无 JSON → 退出码 1')
      ok(run(['LPTM-965'], 'empty').code === 1, '通道空输出 → 退出码 1')
      ok(run(['LPTM-965'], 'wrongid').code === 2, '回读 ID 不一致 → 退出码 2')
      ok(run(['LPTM-965'], 'missing').code === 2, '必填字段为空 → 退出码 2')
    } finally {
      try { rmSync(tmp, { recursive: true, force: true }) } catch { /* 临时目录删不掉不碍事 */ }
    }
  }

  // ===== 3. mbd.json 模板接线（只读断言；不连真实 Polarion MCP） =====
  console.log('[3] mbd.json 模板接线（雷达 ask 卡收口 / 枚举自指导 / desc 指向生成器）')
  {
    const pack = JSON.parse(readFileSync(join(ROOT, 'resources', 'domain-packs', 'mbd.json'), 'utf8')) as {
      chainTemplates: { id: string; desc: string; rule: { prompt: string } }[]
    }
    const radar = pack.chainTemplates.find((t) => t.id === 'mbd-polarion-radar')
    ok(!!radar, '雷达模板存在')
    if (radar) {
      ok(radar.rule.prompt.includes('ask 卡') && radar.rule.prompt.includes('回问/汇报通道'), '雷达 prompt：轮次以 ask 卡收口（走被允许的回问/汇报通道）')
      ok(radar.rule.prompt.includes('LPTM-<id>｜<标题>｜<变更摘要>'), '雷达 prompt：清单行格式与岛侧解析器一致')
      ok(radar.rule.prompt.includes('不要加序号或项目符号'), '雷达 prompt：禁装饰（与解析容错互补）')
      ok(radar.rule.prompt.includes('polarion.changed'), '雷达 prompt：emits 发 polarion.changed 保留为可选进阶')
      ok(radar.rule.prompt.includes('不要修改任何工作项'), '雷达 prompt：只读边界保留')
    }
    const delivery = pack.chainTemplates.find((t) => t.id === 'mbd-polarion-delivery')
    ok(!!delivery, '交付模板存在')
    if (delivery) {
      ok(delivery.rule.prompt.includes('polarion_list_custom_field_definitions') && delivery.rule.prompt.includes('合法枚举'), '交付 prompt：targetVersion 先读合法枚举再写（自指导，岛不缓存）')
      ok(delivery.desc.includes('readbackScript') && delivery.desc.includes('polarion-readback.mjs'), '交付 desc 指向读回脚本模板生成器')
      ok(delivery.desc.length <= 200, `desc 未超 normalize 截断线 200（实际 ${delivery.desc.length}）`)
    }
  }

  if (failed > 0) {
    console.error(`\n❌ test-super-polarion2：${failed} 项断言失败`)
    process.exit(1)
  }
  console.log('\n✓ test-super-polarion2 全部通过')
}

main().catch((e) => {
  console.error('❌ test-super-polarion2 异常：', e)
  process.exit(1)
})
