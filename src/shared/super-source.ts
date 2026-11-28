// 来源事件的线契约（上游 protocol/validate.ts、kernel/rules.ts、kernel/decide.ts）。
// 纯函数；可在向导里预演尚未保存的 draft，不查文件、不发请求、也不需要密钥。
import type { SuperEmitRoute, SuperRouteRule } from './protocol'

export const validSourceId = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-z][a-z0-9-]*$/.test(v) && v !== 'schedule'
export const validSourceKey = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v)
export const eventInputError = (type: unknown, subject?: unknown): string | undefined => {
  if (typeof type !== 'string' || !/^[a-z][a-z0-9_.-]{0,63}$/.test(type)) return '事件类型须以小写字母开头，只可包含小写字母、数字、点、下划线和短横线，最多 64 字符'
  if (subject !== undefined && (typeof subject !== 'string' || !/^[A-Za-z0-9#._:/@-]{0,100}$/.test(subject))) return '主题是对象编号，只可包含英文字母、数字、# . _ : / @ -，最多 100 字符'
}

/** 先检查原始 authority，避免 URL 自动去空白、折叠路径或将缩写 IP 解作回环。 */
export function localEventsEndpoint(base: unknown): string | null {
  if (typeof base !== 'string') return null
  const m = /^(https?):\/\/(127\.0\.0\.1|localhost|\[::1\])(?::([1-9][0-9]{0,4}))?\/?$/.exec(base)
  if (!m || (m[3] && Number(m[3]) > 65535)) return null
  return new URL('/v1/events', base.replace('://localhost', '://127.0.0.1')).href
}

export const typeMatch = (pattern: string, type: string): boolean =>
  pattern === '*' || pattern === type || (pattern.endsWith('.*') && type.startsWith(pattern.slice(0, -1)))
export const typeMatches = (patterns: unknown, type: string): boolean =>
  Array.isArray(patterns) && patterns.some((p) => typeof p === 'string' && typeMatch(p, type))
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

export function simulateRoute(draft: unknown, source: string, type: string, pausedNames?: ReadonlySet<string>): SuperEmitRoute {
  if (!validSourceId(source)) throw new Error('来源编号无效')
  const error = eventInputError(type)
  if (error) throw new Error(error)
  if (!obj(draft) || !obj(draft.sources) || !Array.isArray(draft.rules)) throw new Error('预演需要包含 sources 和 rules 的草稿')
  const unknownSource = !Object.hasOwn(draft.sources, source)
  const matched: SuperRouteRule[] = [], paused: SuperRouteRule[] = [], routed: SuperRouteRule[] = []
  const lines = [`离线预演：${source} · ${type}`]
  if (unknownSource) lines.push('来源未登记；保存来源前不能发送。')
  for (const r of draft.rules) {
    if (!obj(r) || !obj(r.when) || r.when.source !== source || !typeMatches(r.when.types, type)) continue
    if (typeof r.name !== 'string' || typeof r.to !== 'string') throw new Error('匹配到的规则缺少名称或目标 Agent')
    const row = { rule: r.name, to: r.to, ...(typeof r.cwd === 'string' ? { cwd: r.cwd } : {}) }
    matched.push(row)
    const skipped = pausedNames?.has(r.name)
    if (skipped) paused.push(row)
    else routed.push(row)
    lines.push(`${skipped ? '暂停 · 不派发' : '匹配'}：${r.name} → ${r.to}`)
  }
  if (!matched.length) lines.push('没有规则接这条事件。')
  if (matched.length) lines.push(pausedNames ? '暂停状态取自最近快照；实际派发以中台接收时为准。' : '暂无暂停快照，以上按未暂停估算。')
  return { unknownSource, matched, paused, routed, lines }
}

export type SourceLanguage = 'matlab' | 'python' | 'powershell' | 'curl'
const single = (s: string): string => `'${s.replaceAll("'", "''")}'` // MATLAB / PowerShell
const sh = (s: string): string => `'${s.replaceAll("'", "'\\''")}'`

/** 导出的片段与真发共用相同输入契约；不将未校验的文本当作代码。 */
export function sourceSnippet(lang: SourceLanguage, base: string, type: string, subject = '', key?: string): string {
  const url = localEventsEndpoint(base)
  if (!url) throw new Error('片段需要合法的本机中台地址')
  const problem = eventInputError(type, subject)
  if (problem) throw new Error(problem)
  if (key !== undefined && !validSourceKey(key)) throw new Error('来源密钥格式不符')
  const subjectArg = subject ? `, 'subject', ${single(subject)}` : ''
  switch (lang) {
    case 'matlab': return [
      `k = ${key ? single(key) : "getenv('AUTOLOOP_KEY')"};`,
      "assert(~isempty(k), '请先设置 AUTOLOOP_KEY');",
      `body = struct('id', char(java.util.UUID.randomUUID()), 'type', ${single(type)}${subjectArg});`,
      "opt = weboptions('MediaType', 'application/json', 'HeaderFields', {'Authorization', ['Bearer ' k]}, 'Timeout', 6);",
      `webwrite(${single(url)}, body, opt);`
    ].join('\n')
    case 'python': return [
      'import os, uuid, requests',
      `key = ${key ? JSON.stringify(key) : 'os.environ["AUTOLOOP_KEY"]'}`,
      `body = {"id": str(uuid.uuid4()), "type": ${JSON.stringify(type)}${subject ? `, "subject": ${JSON.stringify(subject)}` : ''}}`,
      `r = requests.post(${JSON.stringify(url)}, json=body,`,
      '                  headers={"Authorization": "Bearer " + key}, timeout=6, allow_redirects=False)',
      'if r.status_code != 200: raise RuntimeError(f"事件未确认：HTTP {r.status_code}")'
    ].join('\n')
    case 'powershell': return [
      `$k = ${key ? single(key) : '$env:AUTOLOOP_KEY'}`,
      "if (-not $k) { throw '请先设置 AUTOLOOP_KEY' }",
      `$body = @{ id = [guid]::NewGuid().ToString(); type = ${single(type)}${subject ? `; subject = ${single(subject)}` : ''} } | ConvertTo-Json -Compress`,
      `$null = Invoke-RestMethod -Uri ${single(url)} -Method Post -Headers @{ Authorization = ('Bearer ' + $k) } -ContentType 'application/json' -Body $body -MaximumRedirection 0 -TimeoutSec 6`
    ].join('\n')
    case 'curl': {
      // Bash 内建 printf 通过 stdin 交给 curl，命令行/进程参数没有 Bearer；事件 id 在每次运行时生成。
      const fields = JSON.stringify({ type, ...(subject ? { subject } : {}) }).slice(1)
      return [
        '# Bash / Git Bash，curl 7.55+，openssl',
        '( set +x; set -eu',
        key ? `  k=${sh(key)}` : '  k=${AUTOLOOP_KEY:?请先设置 AUTOLOOP_KEY}',
        "  [[ $k =~ ^[A-Za-z0-9_-]{43}$ ]] || { printf '%s\\n' '来源密钥格式不符' >&2; exit 1; }",
        '  event_id=$(openssl rand -hex 16)',
        `  printf 'Authorization: Bearer %s\\n' "$k" | curl -q --fail --silent --show-error --max-time 6 --output /dev/null \\`,
        `    -H @- -H 'Content-Type: application/json' --data-binary ${sh('{"id":"')}"$event_id"${sh('",' + fields)} ${sh(url)}`,
        ')'
      ].join('\n')
    }
  }
}

/** 在 Electron 组装处和 raw-node 测试注入同一个纯契约；引擎自身不对其它模块做运行时导入。 */
export const sourceContract = { validSourceId, validSourceKey, eventInputError, localEventsEndpoint, simulateRoute } as const
export type SourceContract = typeof sourceContract
