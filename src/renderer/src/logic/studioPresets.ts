import type { AutoloopRuleDef, AutoloopRules, AutoloopSourceDef, SuperVerifyConfig } from '../../../shared/protocol'

// 模板是可编辑的起点，不会直接写文件、生成密钥或运行命令。
export const MATLAB_R2023B = `& 'C:\\Program Files\\MATLAB\\R2023b\\bin\\matlab.exe' -batch`
export const MBD_REGRESSION = `${MATLAB_R2023B} "sltest.testmanager.load(fullfile(pwd,'tests','Regression.mldatx')); r=sltest.testmanager.run; assert(~isempty(r) && all([r.NumFailed]==0) && sum([r.NumPassed])>0)"`

interface RuleTemplate {
  id: string; label: string; desc: string; rule: AutoloopRuleDef; verify?: SuperVerifyConfig
}
export const RULE_TEMPLATES: readonly RuleTemplate[] = [
  { id: 'mbd', label: '模型回归', desc: '每晚 22:00 · MATLAB 许可证串行 · R2023b 验证预设', rule: { name: '模型回归', when: { cron: '0 22 * * *' }, to: 'claude', cwd: '~/sim/project', group: 'matlab', prompt: '按项目说明加载测试并运行回归。整理失败日志，修改前先提问。' }, verify: { enabled: false, commands: [MBD_REGRESSION] } },
  { id: 'web', label: 'Web 发版门禁', desc: '每 4 小时 · 类型检查、测试与构建', rule: { name: 'Web 发版门禁', when: { cron: '0 */4 * * *' }, to: 'claude', cwd: '~/code/app', prompt: '检查项目交付门禁并报告失败原因，不自动发布。' }, verify: { enabled: false, commands: ['npm run typecheck', 'npm test', 'npm run build'] } },
  { id: 'alerts', label: '告警分诊', desc: '事件来源 · alert.* · 交给分诊 Skill', rule: { name: '告警分诊', when: { source: 'local', types: ['alert.*'] }, to: 'claude', cwd: '~/code/app', skill: 'triage' } },
  { id: 'site', label: '网站巡检', desc: '每 30 分钟 · 发现异常时提问', rule: { name: '网站巡检', when: { cron: '*/30 * * * *' }, to: 'codex', cwd: '~/code/site', prompt: '检查项目配置的网站。记录异常，修复前先提问。' } },
  { id: 'blank', label: '空白自定义', desc: '自行填写触发条件、目录与任务', rule: { name: '新链路', when: { cron: '0 9 * * *' }, to: 'claude', cwd: '~/' } }
]

export function nextRuleName(base: AutoloopRules, label: string): string {
  const taken = new Set([...base.rules, ...(base.elsewhere || [])].map((r) => r.name))
  if (!taken.has(label)) return label
  let n = 2
  while (taken.has(`${label} (${n})`)) n++
  return `${label} (${n})`
}

export function fromTemplate(t: RuleTemplate, base: AutoloopRules): { rule: AutoloopRuleDef; verify?: SuperVerifyConfig } {
  const rule = structuredClone(t.rule)
  rule.name = nextRuleName(base, rule.name)
  if (!Object.hasOwn(base.agents, rule.to)) rule.to = Object.keys(base.agents)[0] || rule.to
  if (rule.when.source && !Object.hasOwn(base.sources, rule.when.source)) rule.when.source = Object.keys(base.sources)[0] || rule.when.source
  return { rule, verify: t.verify && structuredClone(t.verify) }
}

// 上游检查同组 parallel 必须完全相同。串行组去掉 parallel（单通道），避免已有 parallel=3 的条目悄悄并行。
export function matlabSerial(rules: AutoloopRuleDef[], selected: ReadonlySet<string>): AutoloopRuleDef[] {
  return rules.map((r) => {
    if (!selected.has(r.name) && (r.group ?? r.name) !== 'matlab') return r
    const { parallel: _parallel, ...rest } = r
    return { ...rest, group: 'matlab' }
  })
}

export const SOURCE_TEMPLATES = [
  { id: 'http', label: '本机 HTTP', desc: '本机脚本 / CI 用来源密钥投递事件；支持任意 JSON 按路径映射成 type/subject。' },
  { id: 'github', label: 'GitHub', adapter: 'github', desc: '使用 GitHub Webhook 适配器；保存后配置验签密钥。' },
  { id: 'gitlab', label: 'GitLab', adapter: 'gitlab', desc: '使用 GitLab Webhook 适配器；保存后配置验签密钥。' },
  { id: 'folder', label: '目录轮询', desc: '定时运行确定性脚本，让新文件成为 folder.created 事件。' },
  { id: 'matlab', label: 'MATLAB Super Agents', desc: '在 MATLAB 回归脚本的失败分支使用 webwrite 片段。' },
  { id: 'custom', label: '自定义 JSON', desc: '添加空白来源，按需填写适配器及自定义字段。' }
] as const
export type SourcePreset = (typeof SOURCE_TEMPLATES)[number]
export function sourceFromTemplate(preset: SourcePreset, sources: AutoloopRules['sources']): [string, AutoloopSourceDef] {
  let id: string = preset.id
  for (let i = 2; Object.hasOwn(sources, id); i++) id = `${preset.id}-${i}`
  return [id, 'adapter' in preset ? { name: preset.label, adapter: preset.adapter } : { name: preset.label }]
}

// 脚本由用户在本机显式保存、运行。首次只建基线；稳定的 id 让中断重跑由中台去重。
export const FOLDER_POLLER = `param([Parameter(Mandatory)] [string]$Folder, [Parameter(Mandatory)] [string]$StateFile)
$ErrorActionPreference = 'Stop'
if (!$env:AUTOLOOP_KEY -or !$env:AUTOLOOP_URL) { throw '请先设置 AUTOLOOP_KEY 与 AUTOLOOP_URL' }
$endpoint = [uri]$env:AUTOLOOP_URL
if (-not $endpoint.IsLoopback -or $endpoint.Scheme -notin @('http','https') -or $endpoint.UserInfo -or $endpoint.PathAndQuery -ne '/' -or $endpoint.Fragment) { throw '请配置本机中台根地址' }
$root = (Resolve-Path -LiteralPath $Folder).Path
$cursor = [IO.Path]::GetFullPath($StateFile)
if ($cursor.StartsWith(($root.TrimEnd('\\')+'\\'), [StringComparison]::OrdinalIgnoreCase)) { throw '状态文件不能放在监视目录内' }
$sent = 0
$files = @(Get-ChildItem -LiteralPath $root -File | ForEach-Object { $_.FullName + '|' + $_.CreationTimeUtc.Ticks })
if (Test-Path -LiteralPath $cursor) {
  $seen = Get-Content -Raw -Encoding UTF8 -LiteralPath $cursor | ConvertFrom-Json
  foreach ($file in $files) { if ($seen -cnotcontains $file) {
    $hash = [Security.Cryptography.SHA256]::Create()
    try { $id = [BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($file))).Replace('-','') } finally { $hash.Dispose() }
    $body = @{ id=$id; type='folder.created'; subject=$id } | ConvertTo-Json -Compress
    Invoke-RestMethod ([uri]::new($endpoint,'/v1/events')) -Method Post -MaximumRedirection 0 -TimeoutSec 10 -Headers @{ Authorization=('Bearer '+$env:AUTOLOOP_KEY) } -ContentType 'application/json' -Body $body | Out-Null
    $sent++
  } }
}
[IO.File]::WriteAllText($cursor, (ConvertTo-Json -InputObject $files -Compress))
if ($sent) { Write-Output "DONE: $sent new files" } else { Write-Output 'NOTHING: no new files' }`

/** 只预填待审查的 command Agent；用户须先自行保存脚本，并调整目录和 worker。 */
export function folderChainJson(base: AutoloopRules, source: string): string {
  let id = 'folder-poller'
  for (let i = 2; Object.hasOwn(base.agents, id); i++) id = `folder-poller-${i}`
  return JSON.stringify({ sources: {}, agents: { [id]: { name: '文件夹轮询（无模型）', use: 'command', worker: Object.values(base.agents)[0]?.worker || 'this-pc', access: 'read',
    command: ['powershell.exe', '-NoProfile', '-NonInteractive', '-File', '.\\folder-poller.ps1', '-Folder', '.\\incoming', '-StateFile', '.\\folder-cursor.json'] } },
    rules: [{ name: nextRuleName(base, `轮询 ${source}`), when: { cron: '*/5 * * * *' }, to: id, cwd: '~/polling', tell: 'never' }] }, null, 2)
}
