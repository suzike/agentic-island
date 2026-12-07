import { Component, StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { Widget } from './Widget'
import { Sticky } from './Sticky'
import { PinnedShot } from './PinnedShot'
import { SnipOverlay } from './SnipOverlay'
import { ScrollHud } from './ScrollHud'

// 同一渲染入口按 hash 分流：#widget → 桌面挂件；#sticky → 钉屏便利贴；#pin → 钉屏截图；#snip → 框选叠层；#scrollhud → 滚动截图进度；否则主灵动岛
const hash = window.location.hash
const root = hash === '#widget' ? <Widget /> : hash === '#sticky' ? <Sticky /> : hash === '#pin' ? <PinnedShot /> : hash === '#snip' ? <SnipOverlay /> : hash === '#scrollhud' ? <ScrollHud /> : <App />

class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }
  static getDerivedStateFromError(error: Error): { error: Error } { return { error } }
  componentDidCatch(error: Error): void { console.error('[island] render crashed', error) }
  render(): ReactNode {
    if (!this.state.error) return this.props.children
    return (
      <div style={{ position: 'fixed', inset: 0, display: 'grid', placeItems: 'center', background: 'oklch(0.17 0.02 250)', color: '#f2f4f8', fontFamily: 'system-ui, "Microsoft YaHei", sans-serif', padding: 24, textAlign: 'center' }}>
        <div style={{ maxWidth: 460, display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'center' }}>
          <div style={{ fontSize: 15, fontWeight: 700 }}>界面遇到一条坏数据，已阻止整岛白屏</div>
          <div style={{ fontSize: 12, lineHeight: 1.6, opacity: 0.7, wordBreak: 'break-word' }}>{this.state.error.message || '未知渲染错误'}</div>
          <button type="button" onClick={() => location.reload()} style={{ marginTop: 4, padding: '8px 18px', borderRadius: 999, border: 'none', background: '#e8b64c', color: '#221a08', fontWeight: 700, cursor: 'pointer' }}>重新加载</button>
        </div>
      </div>
    )
  }
}

createRoot(document.getElementById('root')!).render(<StrictMode><ErrorBoundary>{root}</ErrorBoundary></StrictMode>)
