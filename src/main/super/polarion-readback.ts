// M4（v1.1 Polarion 需求闭环）读回脚本模板生成器：把「交付后的读回核验」变成一键可得的可执行模板。
// raw-node 纯逻辑（scripts/test-super-polarion2.ts 直接加载本文件）：不得有任何 import。
// 边界：只生成文本——不写盘、不接 IPC、不进 Studio（消费入口后续批次接）。
// 凭据红线：生成的脚本不内嵌任何凭据——默认经 `npx claude -p` 借用户会话里已配好的 Polarion MCP
// 读回，或用 POLARION_READBACK_CMD 环境变量接用户自己的读回通道（命令模板含 {project}/{id} 占位符）；
// 脚本只做「调用 + 解析 + 退出码约定」，退出码 0 = 字段符合预期（岛验证门消费的就是这个约定）。

/** 生成脚本的建议文件名（与 mbd-polarion-delivery 的示例验证命令一致） */
export const READBACK_SCRIPT_NAME = 'polarion-readback.mjs'

/** 项目 ID 只放行 Polarion 常见形态（SPE23_LP1_TM_001 这类）：非法输入落空串，脚本运行时自报未配置 */
const PROJECT_SAFE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,59}$/

/**
 * 生成可直接保存为 polarion-readback.mjs 的 Node 脚本文本。
 * 用法 `node polarion-readback.mjs <需求ID>`；输出单行 JSON {id,status,noSoftwareCoverage,targetVersion}。
 */
export const readbackScript = (projectId: string): string => {
  const project = typeof projectId === 'string' && PROJECT_SAFE.test(projectId) ? projectId : ''
  return `#!/usr/bin/env node
// Polarion 需求读回核验脚本（由灵动岛 readbackScript 生成，项目：${project || '（未配置）'}）
// 用法：node ${READBACK_SCRIPT_NAME} <需求ID>      例：node ${READBACK_SCRIPT_NAME} LPTM-965
// 输出：单行 JSON，字段固定 {"id":"…","status":"…","noSoftwareCoverage":…,"targetVersion":"…"}
// 退出码：0 = 字段符合预期（id 与参数一致、status/targetVersion 均非空）
//         1 = 调用或读回失败（参数缺失 / 通道无输出 / 输出里解析不出 JSON）
//         2 = 读回了但字段不符合预期（id 不一致或必填字段为空）
// 凭据约定：本脚本不内嵌任何凭据。
//   默认经 \`npx claude -p\` 读回（在已配 Polarion MCP 的项目目录下执行）；
//   或设环境变量 POLARION_READBACK_CMD=<命令模板>（含 {project} 与 {id} 占位符）接入自己的读回通道，
//   例：POLARION_READBACK_CMD="node my-readback.mjs {project} {id}"
import { spawnSync } from 'node:child_process'

const project = ${JSON.stringify(project)}
const id = (process.argv[2] || '').trim()
if (!project) { console.error('读回脚本未配置项目 ID，请用岛侧生成器重新生成'); process.exit(1) }
if (!/^LPTM-\\d+$/.test(id)) { console.error('用法：node ${READBACK_SCRIPT_NAME} <需求ID>（如 LPTM-965）'); process.exit(1) }

// 读回指令刻意不含英文双引号/美元符/百分号/反引号——跨平台 shell 引号才稳，也不用转义
const instruction = [
  '用 Polarion MCP 读取项目 ' + project + ' 的工作项 ' + id + '（只读，不要写任何字段）。',
  '然后只输出一行 JSON、不要输出任何其他文字，字段固定为：',
  'id=需求ID，status=工作项当前状态，noSoftwareCoverage=同名自定义布尔字段，targetVersion=同名自定义字段；',
  '读不到的自定义字段置 null。'
].join('')

function runReadback() {
  const envCmd = (process.env.POLARION_READBACK_CMD || '').trim()
  if (envCmd) {
    // 用户自接通道：命令模板里的占位符替换后原样交给 shell（环境变量本来就是用户自己配的）
    return spawnSync(envCmd.split('{project}').join(project).split('{id}').join(id), {
      shell: true, encoding: 'utf8', timeout: 240000, stdio: ['ignore', 'pipe', 'pipe']
    })
  }
  const quoted = process.platform === 'win32' ? '"' + instruction + '"' : "'" + instruction + "'"
  return spawnSync('npx claude -p ' + quoted, {
    shell: true, encoding: 'utf8', timeout: 240000, stdio: ['ignore', 'pipe', 'pipe']
  })
}

const r = runReadback()
const out = (r.stdout || '') + (r.stderr || '')
if (r.error || (r.status !== 0 && !r.stdout)) {
  console.error('读回通道执行失败：' + (r.error ? String(r.error.message || r.error) : '退出码 ' + r.status) + (out ? '\\n' + out.slice(-400) : ''))
  process.exit(1)
}

// 从通道输出里抠一行 JSON：容忍代码围栏与前后缀闲话（Agent 输出不完全听话是常态）
function extractJson(text) {
  for (const line of String(text).split(/\\r?\\n/)) {
    const t = line.trim().replace(/^\`\`\`(?:json)?/i, '').replace(/\`\`\`$/, '').trim()
    if (!t.startsWith('{')) continue
    try { const v = JSON.parse(t); if (v && typeof v === 'object' && !Array.isArray(v)) return v } catch { }
  }
  const m = String(text).match(/\\{[\\s\\S]*?\\}/)
  if (m) { try { const v = JSON.parse(m[0]); if (v && typeof v === 'object' && !Array.isArray(v)) return v } catch { } }
  return null
}

const raw = extractJson(r.stdout || '')
if (!raw) {
  console.error('读回失败：通道输出里没有可解析的 JSON' + (out ? '\\n' + out.slice(-400) : ''))
  process.exit(1)
}

// 归一化 + 单行输出 + 退出码约定（岛验证门按退出码与这行 JSON 对账）
const asText = (v) => (v == null ? '' : String(v)).trim()
const rec = {
  id: asText(raw.id),
  status: asText(raw.status),
  noSoftwareCoverage: typeof raw.noSoftwareCoverage === 'boolean' ? raw.noSoftwareCoverage : null,
  targetVersion: asText(raw.targetVersion)
}
console.log(JSON.stringify(rec))
const good = rec.id.toUpperCase() === id.toUpperCase() && rec.status !== '' && rec.targetVersion !== ''
process.exit(good ? 0 : 2)
`
}
