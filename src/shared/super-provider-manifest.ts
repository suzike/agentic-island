// Provider SDK v2 · 最小 manifest：把"这个实例是什么、支持什么、如何连"变成可声明数据。
// 兼容旧 SuperProvider：manifest 是可选方法；UI/聚合仍可用 status()。能力字段与 status.capabilities 同源。
import type { SuperProviderCapabilities, SuperProviderStatus } from './protocol'

export interface SuperProviderManifest {
  sdkVersion: '2.0'
  id: string
  label: string
  /** 执行运行时（autoloop / demo / 未来 dsh 等） */
  runtime: string
  /** local=本机中台；remote=额外实例；demo=隔离演示 */
  locality: 'local' | 'remote' | 'demo'
  transport: 'http' | 'cli' | 'none'
  capabilities: SuperProviderCapabilities
  /** 事实流水位是否持久化（重启续读 SSE） */
  supportsCursor: boolean
  /** 动作是否带 X-Island-Action-Ticket 与 2s 本地幂等护栏 */
  supportsActionTicket: boolean
}

const EMPTY_CAPS: SuperProviderCapabilities = {
  answer: false, ruleAction: false, historyPage: false, why: false, verify: false, freeze: false, budget: false,
  checkpoint: false, handoff: false
}

/** 从现有 Provider 实例生成 manifest（缺省能力按 false，不猜）。 */
export function manifestOf(input: {
  id: string
  label: string
  status(): SuperProviderStatus
}, opts?: { runtime?: string; supportsCursor?: boolean; supportsActionTicket?: boolean }): SuperProviderManifest {
  const st = input.status()
  const demo = typeof st.url === 'string' && st.url.startsWith('demo://')
  return {
    sdkVersion: '2.0',
    id: input.id,
    label: input.label,
    runtime: opts?.runtime || (demo ? 'demo' : 'autoloop'),
    locality: demo ? 'demo' : input.id === 'autoloop' ? 'local' : 'remote',
    transport: st.mode === 'http' ? 'http' : st.mode === 'cli' ? 'cli' : 'none',
    capabilities: st.capabilities ? { ...EMPTY_CAPS, ...st.capabilities } : { ...EMPTY_CAPS },
    supportsCursor: opts?.supportsCursor === true,
    supportsActionTicket: opts?.supportsActionTicket === true
  }
}
