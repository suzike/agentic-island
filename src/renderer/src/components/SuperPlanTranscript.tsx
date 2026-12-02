// AI 编排多轮对话时间线：本次会话的用户诉求与候选说明（history.md 的可视版本）。
// 组件只读展示：对话内容已随 extraFiles 进入规划工作区，不是装饰性假数据。
import type { OrchestratorTurn } from '../logic/aiOrchestrator'
import { fill, FS, hairline, ink, R, sem, semBg, SP, surface, text } from '../ui/tokens'

export function SuperPlanTranscript({ turns }: { turns: OrchestratorTurn[] }): React.JSX.Element | null {
  if (!turns.length) return null
  return (
    <details data-ai-transcript="" style={{ ...surface.section(), borderRadius: R.md, padding: '7px 10px' }}>
      <summary style={{ ...text.overline(), cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, listStyle: 'none' }}>
        本次编排对话
        <span style={{ ...text.faint(), fontWeight: 500 }}>{turns.length} 轮</span>
      </summary>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: SP.sm }}>
        {turns.map((t, i) => (
          <div key={i} style={{ display: 'flex', gap: 7, alignItems: 'flex-start', borderTop: i ? `0.5px solid ${hairline(0.06)}` : undefined, paddingTop: i ? 5 : 0 }}>
            <span style={{
              flex: 'none', fontSize: 8.5, fontWeight: 750, padding: '1px 6px', borderRadius: R.sm,
              background: t.role === 'user' ? semBg(sem.focus, 0.12) : fill(2),
              color: t.role === 'user' ? sem.focus : ink(3)
            }}>{t.role === 'user' ? '你' : '规划'}</span>
            <span style={{ ...text.body(), fontSize: FS.small, color: ink(2), lineHeight: 1.55, minWidth: 0, overflowWrap: 'anywhere' }}>{t.text}</span>
          </div>
        ))}
      </div>
    </details>
  )
}
