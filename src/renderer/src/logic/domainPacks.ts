// WP-19 领域包消费：模板 / 验证预设 / 陪伴预设全部来自主进程注册表
// （内置 resources/domain-packs + userData/domains 覆盖；装卸状态也在主进程）。
// 渲染层零硬编码领域知识：惰性拉取一次并模块级缓存，失败/缺包返回空数组——
// 模板与预设留空但功能不阻塞（AGENTS.md 约束 29：外部数据永不抛错）。
import { useEffect, useState } from 'react'
import type { AutoloopRuleDef, AutoloopSourceDef, SuperDomainPack, SuperVerifyConfig } from '../../../shared/protocol'
import { island } from '../bridge'

let cache: SuperDomainPack[] | null = null
let inflight: Promise<SuperDomainPack[]> | null = null

const fetchPacks = (): Promise<SuperDomainPack[]> => {
  if (cache) return Promise.resolve(cache)
  if (!inflight) {
    inflight = island.superDomainPacks()
      .then((r) => {
        const packs = r?.ok && Array.isArray(r.packs) ? r.packs : []
        cache = packs
        return packs
      })
      .catch(() => [] as SuperDomainPack[])
      .finally(() => { inflight = null })
  }
  return inflight
}

export interface DomainPacksState {
  packs: SuperDomainPack[]
  /** 首次拉取已落定（含失败）；空态文案只在 ready 后出现，避免加载中闪烁 */
  ready: boolean
  /** 装卸开关切换后调用：清缓存重拉（主进程 setEnabled 已失效自己的缓存） */
  reload: () => void
}

/** 惰性调 island.superDomainPacks；多组件共享同一份缓存，只发一次 IPC。 */
export function useDomainPacks(): DomainPacksState {
  const [packs, setPacks] = useState<SuperDomainPack[]>(() => cache ?? [])
  const [ready, setReady] = useState(cache !== null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (cache) return
    let active = true
    fetchPacks().then((p) => { if (active) { setPacks(p); setReady(true) } })
    return () => { active = false }
  }, [tick])
  const reload = (): void => {
    cache = null
    setTick((t) => t + 1)
  }
  return { packs, ready, reload }
}

/** 拍平各包 chainTemplates，附带来源包信息（卡片角注「来自哪个包」） */
export interface PackTemplate {
  packId: string
  packLabel: string
  id: string
  label: string
  desc?: string
  rule: AutoloopRuleDef
  verify?: SuperVerifyConfig
  source?: { id: string; def: AutoloopSourceDef }
}

export function packTemplates(packs: SuperDomainPack[]): PackTemplate[] {
  const out: PackTemplate[] = []
  for (const pack of packs) {
    for (const t of pack.chainTemplates || []) {
      out.push({
        packId: pack.id, packLabel: pack.label, id: t.id, label: t.label, rule: t.rule,
        ...(t.desc ? { desc: t.desc } : {}),
        ...(t.verify ? { verify: t.verify } : {}),
        ...(t.source ? { source: t.source } : {})
      })
    }
  }
  return out
}

/** 拍平各包 verifyPresets（验证门下拉用） */
export interface PackPreset { packId: string; packLabel: string; id: string; label: string; commands: string[] }

export function packPresets(packs: SuperDomainPack[]): PackPreset[] {
  const out: PackPreset[] = []
  for (const pack of packs) {
    for (const p of pack.verifyPresets || []) {
      out.push({ packId: pack.id, packLabel: pack.label, id: p.id, label: p.label, commands: p.commands })
    }
  }
  return out
}

/** 拍平各包 companions（规则卡「陪伴预设」用） */
export interface PackCompanion {
  packId: string
  packLabel: string
  id: string
  label: string
  expectedMinutes?: number
  watchFiles?: string[]
}

export function packCompanions(packs: SuperDomainPack[]): PackCompanion[] {
  const out: PackCompanion[] = []
  for (const pack of packs) {
    for (const c of pack.companions || []) {
      out.push({
        packId: pack.id, packLabel: pack.label, id: c.id, label: c.label,
        ...(c.expectedMinutes ? { expectedMinutes: c.expectedMinutes } : {}),
        ...(c.watchFiles?.length ? { watchFiles: c.watchFiles } : {})
      })
    }
  }
  return out
}
