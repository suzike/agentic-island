// 候选计划 · 验收配置编辑：保存前直接调整命令/产物/JSON/读回检查。
// 应用会重算 Plan IR 并记录新 revision；真正执行仍由验证门在运行结束时进行。
import { useEffect, useState } from 'react'
import type { SuperVerifyConfig } from '../../../shared/protocol'
import { Button, Switch } from '../ui/components'
import { fill, FS, ink, R, sem, surface, text } from '../ui/tokens'

const parseReadback = (text: string): { command: string; expect: string }[] => {
  const out: { command: string; expect: string }[] = []
  for (const line of text.split('\n')) {
    const idx = line.indexOf('|||')
    if (idx < 0) continue
    const command = line.slice(0, idx).trim()
    const expect = line.slice(idx + 3).trim()
    if (command && expect) out.push({ command, expect })
  }
  return out
}

export function SuperCandidateVerify({ verify, onApply }: { verify?: SuperVerifyConfig; onApply: (cfg: SuperVerifyConfig) => void | Promise<void> }): React.JSX.Element {
  const v = verify || { enabled: false, commands: [] }
  const [enabled, setEnabled] = useState(v.enabled === true)
  const [commands, setCommands] = useState((v.commands || []).join('\n'))
  const [artifacts, setArtifacts] = useState((v.artifacts || []).join('\n'))
  const [jsonArtifacts, setJsonArtifacts] = useState((v.jsonArtifacts || []).join('\n'))
  const [readback, setReadback] = useState((v.readback || []).map((r) => `${r.command} ||| ${r.expect}`).join('\n'))
  useEffect(() => {
    setEnabled(v.enabled === true)
    setCommands((v.commands || []).join('\n'))
    setArtifacts((v.artifacts || []).join('\n'))
    setJsonArtifacts((v.jsonArtifacts || []).join('\n'))
    setReadback((v.readback || []).map((r) => `${r.command} ||| ${r.expect}`).join('\n'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [verify])

  const apply = (): void => {
    const lines = (s: string): string[] => s.split('\n').map((x) => x.trim()).filter(Boolean)
    // 以原配置为底：timeoutMs / requirementIdPattern 等未在此编辑的字段必须保留
    const next: SuperVerifyConfig = { ...v, enabled, commands: lines(commands) }
    const a = lines(artifacts), j = lines(jsonArtifacts), r = parseReadback(readback)
    if (a.length) next.artifacts = a; else delete next.artifacts
    if (j.length) next.jsonArtifacts = j; else delete next.jsonArtifacts
    if (r.length) next.readback = r; else delete next.readback
    void onApply(next)
  }

  const area = { ...surface.inset(), ...text.mono(FS.small), color: ink(1), boxSizing: 'border-box' as const, width: '100%', padding: '5px 8px', resize: 'vertical' as const }
  return (
    <div style={{ ...surface.section(), borderRadius: R.md, padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 5 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ ...text.overline(), color: ink(3) }}>验收配置</span>
        <Switch on={enabled} onChange={setEnabled} label="启用验证门" />
        <span style={{ flex: 1 }} />
        <Button sm variant="tinted" onClick={apply}>应用验收配置</Button>
      </div>
      <span style={{ ...text.faint(), fontSize: 8.5 }}>应用会重算 Plan IR 并记录新 revision；保存时以最新版本写入。不会执行任何命令。</span>
      <span style={{ ...text.overline(), color: ink(4) }}>命令（每行一条）</span>
      <textarea aria-label="候选验证命令" rows={2} spellCheck={false} value={commands} onChange={(e) => setCommands(e.target.value)} placeholder="npm run typecheck" style={{ ...area, minHeight: 40 }} />
      <span style={{ ...text.overline(), color: ink(4) }}>产物（相对 cwd，每行一个，存在且非空）</span>
      <textarea aria-label="候选产物检查" rows={2} spellCheck={false} value={artifacts} onChange={(e) => setArtifacts(e.target.value)} placeholder="results/report.html" style={{ ...area, minHeight: 36 }} />
      <span style={{ ...text.overline(), color: ink(4) }}>JSON 产物（每行一个，必须可解析）</span>
      <textarea aria-label="候选 JSON 产物" rows={2} spellCheck={false} value={jsonArtifacts} onChange={(e) => setJsonArtifacts(e.target.value)} placeholder="results/report.json" style={{ ...area, minHeight: 36 }} />
      <span style={{ ...text.overline(), color: ink(4) }}>外部读回（每行：命令 ||| 期望包含）</span>
      <textarea aria-label="候选外部读回" rows={2} spellCheck={false} value={readback} onChange={(e) => setReadback(e.target.value)} placeholder="Get-Content status.txt ||| 已完成" style={{ ...area, minHeight: 36 }} />
      {!enabled && <span style={{ ...text.faint(), fontSize: 8.5, color: sem.warn }}>验证门未启用：保存后这一轮仍只有 Agent 自述，没有独立证据。</span>}
      <span style={{ ...text.faint(), fontSize: 8 }}>命令与读回只来自这里的用户配置，不会被卡片/事件文本改写。</span>
    </div>
  )
}
