// 真实 Q&A 后端代理：把请求转发到用户在设置里配置的 OpenAI 兼容端点（Chat Completions）。
// 密钥仅存于本机（safeStorage 加密），此处直接使用。替代原型里的本地假回复。

import type { LlmRequestConfig, LlmStreamEvent } from '../shared/protocol'
import { netFetch } from './http-client'
import { buildAnthropicRequestBody, buildChatRequestBody, isAnthropicRequest, isBudgetExhausted, isLengthFinish, joinContinuation, normalizeLlmBaseUrl, normalizeLlmConfig, outputBudgetOf, retryBudget, sanitizeLlmErrorDetail, withOutputBudget } from './llm-request'

const chatUrl = (baseUrl: string): string => normalizeLlmBaseUrl(baseUrl) + '/chat/completions'
/** 本地端点（Ollama / LM Studio）无密钥：不带 Authorization，避免发送空的 Bearer 头 */
const bearer = (apiKey: string): Record<string, string> => (apiKey ? { authorization: `Bearer ${apiKey}` } : {})
const anthropicHeaders = (apiKey: string): Record<string, string> => ({
  'content-type': 'application/json',
  'x-api-key': apiKey,
  'anthropic-version': '2023-06-01'
})

function requestError(status: number, body: string, model = '', baseUrl = '', apiKey = ''): string {
  if (status === 401 || status === 403) {
    if (/api\.kimi\.com/i.test(baseUrl)) {
      return 'Kimi Code 认证或套餐权限失败：请确认使用会员 API Key；K3 需 Moderato 及以上，HighSpeed 需 Allegretto 及以上'
    }
    if (/api\.(?:moonshot\.cn|moonshot\.ai)/i.test(baseUrl)) {
      return 'Kimi 开放平台认证失败：开放平台密钥与 Kimi Code 会员密钥不通用，请检查密钥和 Base URL'
    }
    if (/api\.anthropic\.com/i.test(baseUrl)) return 'Claude 认证失败：请检查 Anthropic Console API Key 与账号权限'
    return '认证失败：当前 API Key 无效，或不属于所选供应商'
  }
  if (status === 404 && /model|not found|不存在/i.test(body)) {
    if (/api\.kimi\.com/i.test(baseUrl)) return `模型不可用：${model || '当前型号'}，请选择 Kimi Code 官方模型后重试`
    return `模型不可用：${model || '当前型号'}，请同步可用模型后重试`
  }
  if (status === 429) return '请求受限：账号余额、并发或速率限制不足'
  return `HTTP ${status} ${sanitizeLlmErrorDetail(body, apiKey).slice(0, 160)}`
}

export async function complete(
  cfg: LlmRequestConfig,
  system: string,
  // string=纯文本；数组=多模态 parts（带图提问，需模型支持视觉，否则端点会报错并如实透传）
  user: string | Array<Record<string, unknown>>,
  deep = false,
  history: { role: 'user' | 'assistant'; content: string }[] = [],
  /** 命中输出上限时自动续写（问答主路径开启；结构化 JSON 调用方保持关闭） */
  continueOnLength = false,
  signal?: AbortSignal
): Promise<{ ok: boolean; text?: string; reasoning?: string; error?: string; truncated?: boolean }> {
  cfg = normalizeLlmConfig(cfg)
  if (!cfg.baseUrl || !/^https?:\/\//.test(cfg.baseUrl)) return { ok: false, error: 'Base URL 无效' }
  // 不再硬性要求 Key：本地免密钥端点（Ollama / LM Studio）由渲染层按供应商判定；
  // 云端缺 Key 时上游会返回 401，requestError 已给出可读提示。
  if (!cfg.model) return { ok: false, error: '未选择型号' }
  try {
    const anthropic = isAnthropicRequest(cfg)
    const body = anthropic
      ? buildAnthropicRequestBody(cfg, system, user, deep, history)
      : buildChatRequestBody(cfg, system, user, deep, history)
    const send = async (requestBody: Record<string, unknown>): Promise<{ ok: boolean; text?: string; reasoning?: string; finishReason?: string; error?: string }> => {
      const res = await netFetch(anthropic ? cfg.baseUrl + '/messages' : chatUrl(cfg.baseUrl), {
        method: 'POST',
        timeoutMs: deep ? 120000 : 60000,
        headers: anthropic ? anthropicHeaders(cfg.apiKey) : { 'content-type': 'application/json', ...bearer(cfg.apiKey) },
        body: JSON.stringify(requestBody),
        signal
      })
      if (!res.ok) {
        const body = await res.text().catch(() => '')
        // 本轮带图但端点拒绝 image_url（模型不支持视觉）——给出可操作提示，而非生肉 400
        const hasImage = Array.isArray(user) && user.some((p) => p && (p as { type?: string }).type === 'image_url')
        if (hasImage && (res.status === 400 || /image_url|vision|multimodal|deserialize/i.test(body))) {
          return { ok: false, error: `当前模型「${cfg.model}」不支持图片输入。请到「设置 › 问答助手模型」切换或新增当前账号可用的视觉多模态模型后再试。` }
        }
        return { ok: false, error: requestError(res.status, body, cfg.model, cfg.baseUrl, cfg.apiKey) }
      }
      if (anthropic) {
        const data = await res.json() as { content?: Array<{ type?: string; text?: string; thinking?: string }>; stop_reason?: string }
        const text = (data.content || []).filter((item) => item.type === 'text' && item.text).map((item) => item.text).join('\n\n')
        const reasoning = (data.content || []).filter((item) => item.type === 'thinking' && item.thinking).map((item) => item.thinking).join('\n\n')
        return {
          ok: Boolean(text.trim()),
          text,
          reasoning: reasoning || undefined,
          finishReason: data.stop_reason === 'max_tokens' ? 'length' : data.stop_reason,
          error: '响应为空'
        }
      }
      const data = (await res.json()) as { choices?: { message?: { content?: string; reasoning_content?: string; reasoning?: string }; finish_reason?: string }[] }
      const choice = data.choices?.[0]
      const msg = choice?.message
      const text = msg?.content
      // 推理型模型（如 deepseek-reasoner / deepseek-flash）会单独返回思维链
      const reasoning = msg?.reasoning_content || msg?.reasoning
      const value = typeof text === 'string' ? text : ''
      return {
        ok: Boolean(value.trim()),
        text: value,
        reasoning: typeof reasoning === 'string' && reasoning ? reasoning : undefined,
        finishReason: choice?.finish_reason,
        error: '响应为空'
      }
    }
    let outcome = await send(body)
    // 推理把输出预算吃满（正文空串 + finish_reason=length）时自动放宽预算重试一次：
    // 推理型模型的思考长度不可预知，靠固定预算必然偶发"模型未返回内容"。
    if (!outcome.ok && isBudgetExhausted(outcome)) {
      outcome = await send(withOutputBudget(body, retryBudget(outputBudgetOf(body))))
    }
    if (!outcome.ok) {
      if (outcome.finishReason === 'length') {
        return { ok: false, error: '模型只输出了思考过程、未给出正文（输出预算被推理占满）。已自动放宽预算重试仍失败，建议降低推理强度或改用非推理型号' }
      }
      return { ok: false, error: outcome.error }
    }
    // 命中输出上限：默认原样返回（由调用方决定是否提示）；问答主路径开启自动续写，
    // 从截断处接着写 1–2 轮，避免用户看到"说到一半突然结束"的回答。
    if (outcome.ok && continueOnLength && typeof user === 'string' && isLengthFinish(outcome.finishReason)) {
      let text = outcome.text || ''
      let reasoning = outcome.reasoning || ''
      let finish = outcome.finishReason
      for (let round = 0; round < 2 && isLengthFinish(finish); round += 1) {
        const instruction = '请从截断处继续输出剩余内容：不要重复已经输出的部分，不要重新开头，直接接着写。'
        const contHistory = [...history, { role: 'user' as const, content: user }, { role: 'assistant' as const, content: text }]
        const contBody = anthropic
          ? buildAnthropicRequestBody(cfg, system, instruction, deep, contHistory)
          : buildChatRequestBody(cfg, system, instruction, deep, contHistory)
        const next = await send(contBody)
        if (!next.ok) break
        text = joinContinuation(text, next.text || '')
        reasoning = joinContinuation(reasoning, next.reasoning || '')
        finish = next.finishReason
      }
      return { ok: true, text, reasoning: reasoning || undefined, truncated: isLengthFinish(finish) }
    }
    return { ok: true, text: outcome.text, reasoning: outcome.reasoning, truncated: isLengthFinish(outcome.finishReason) }
  } catch (e) {
    if (signal?.aborted) return { ok: false, error: '已停止' }
    return { ok: false, error: sanitizeLlmErrorDetail(String(e), cfg.apiKey) }
  }
}

/** 读取 SSE 流：OpenAI Chat Completions 与 Anthropic Messages 两种事件格式归一化。 */
interface StreamOutcome {
  ok: boolean
  text: string
  reasoning: string
  finishReason?: string
  error?: string
  aborted?: boolean
  anyDelta?: boolean
  httpError?: boolean
}

async function streamOnce(
  cfg: LlmRequestConfig,
  system: string,
  user: string | Array<Record<string, unknown>>,
  deep: boolean,
  history: { role: 'user' | 'assistant'; content: string }[],
  onEvent: (ev: LlmStreamEvent) => void,
  signal?: AbortSignal
): Promise<StreamOutcome> {
  const anthropic = isAnthropicRequest(cfg)
  const body = anthropic
    ? buildAnthropicRequestBody(cfg, system, user, deep, history)
    : buildChatRequestBody(cfg, system, user, deep, history)
  body.stream = true
  let res: Response
  try {
    res = await netFetch(anthropic ? cfg.baseUrl + '/messages' : chatUrl(cfg.baseUrl), {
      method: 'POST',
      timeoutMs: deep ? 180000 : 90000,
      headers: anthropic ? anthropicHeaders(cfg.apiKey) : { 'content-type': 'application/json', ...bearer(cfg.apiKey) },
      body: JSON.stringify(body),
      signal
    })
  } catch (e) {
    return { ok: false, text: '', reasoning: '', error: signal?.aborted ? '已停止' : sanitizeLlmErrorDetail(String(e), cfg.apiKey), aborted: signal?.aborted }
  }
  if (!res.ok) {
    const raw = await res.text().catch(() => '')
    return { ok: false, text: '', reasoning: '', error: requestError(res.status, raw, cfg.model, cfg.baseUrl, cfg.apiKey), httpError: true }
  }
  const reader = res.body?.getReader?.()
  if (!reader) return { ok: false, text: '', reasoning: '', error: '端点没有返回可读的流式响应' }
  // 有些运行时 abort fetch 不会立刻让 reader.read() 结束：显式 cancel，保证停止按钮即时生效
  const onAbort = (): void => { void reader.cancel().catch(() => {}) }
  if (signal) {
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  }
  const decoder = new TextDecoder()
  let buf = ''
  let text = ''
  let reasoning = ''
  let finish = ''
  let anyDelta = false
  let eventName = ''
  const feed = (line: string): void => {
    if (!line) return
    if (line.startsWith('event:')) { eventName = line.slice(6).trim(); return }
    if (!line.startsWith('data:')) return
    const data = line.slice(5).trim()
    if (!data || data === '[DONE]') return
    let j: Record<string, unknown>
    try { j = JSON.parse(data) as Record<string, unknown> } catch { return }
    if (anthropic) {
      const type = String(j.type || eventName)
      if (type === 'content_block_delta') {
        const delta = (j.delta || {}) as Record<string, unknown>
        if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text) {
          text += delta.text; anyDelta = true; onEvent({ kind: 'delta', text: delta.text })
        } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking) {
          reasoning += delta.thinking; anyDelta = true; onEvent({ kind: 'reasoning', text: delta.thinking })
        }
      } else if (type === 'message_delta') {
        const delta = (j.delta || {}) as Record<string, unknown>
        if (typeof delta.stop_reason === 'string') finish = delta.stop_reason === 'max_tokens' ? 'length' : delta.stop_reason
      }
      return
    }
    const choice = ((j.choices as Array<Record<string, unknown>> | undefined) || [])[0]
    const delta = (choice?.delta || {}) as Record<string, unknown>
    if (typeof delta.content === 'string' && delta.content) { text += delta.content; anyDelta = true; onEvent({ kind: 'delta', text: delta.content }) }
    const think = delta.reasoning_content ?? delta.reasoning
    if (typeof think === 'string' && think) { reasoning += think; anyDelta = true; onEvent({ kind: 'reasoning', text: think }) }
    if (typeof choice?.finish_reason === 'string') finish = choice.finish_reason
  }
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      let idx = buf.indexOf('\n')
      while (idx >= 0) {
        feed(buf.slice(0, idx).replace(/\r$/, ''))
        buf = buf.slice(idx + 1)
        idx = buf.indexOf('\n')
      }
    }
    feed(buf.replace(/\r$/, ''))
  } catch (e) {
    if (signal?.aborted) return { ok: false, text, reasoning, error: '已停止', aborted: true, anyDelta }
    return { ok: false, text, reasoning, error: sanitizeLlmErrorDetail(String(e), cfg.apiKey), anyDelta }
  }
  if (signal) signal.removeEventListener('abort', onAbort)
  if (signal?.aborted) return { ok: false, text, reasoning, error: '已停止', aborted: true, anyDelta }
  // 非流式端点：没有 data 事件但整段是 JSON —— 按普通响应解析
  if (!anyDelta && !text && !reasoning && buf.trim().startsWith('{')) {
    try {
      const j = JSON.parse(buf.trim()) as Record<string, unknown>
      if (anthropic) {
        const content = (j.content as Array<Record<string, unknown>> | undefined) || []
        text = content.filter((c) => c.type === 'text' && typeof c.text === 'string').map((c) => String(c.text)).join('\n\n')
        reasoning = content.filter((c) => c.type === 'thinking' && typeof c.thinking === 'string').map((c) => String(c.thinking)).join('\n\n')
        if (typeof j.stop_reason === 'string') finish = j.stop_reason === 'max_tokens' ? 'length' : j.stop_reason
      } else {
        const choice = ((j.choices as Array<Record<string, unknown>> | undefined) || [])[0]
        const msg = (choice?.message || {}) as Record<string, unknown>
        if (typeof msg.content === 'string') text = msg.content
        const think = msg.reasoning_content ?? msg.reasoning
        if (typeof think === 'string') reasoning = think
        if (typeof choice?.finish_reason === 'string') finish = choice.finish_reason
      }
      if (text || reasoning) {
        if (reasoning) onEvent({ kind: 'reasoning', text: reasoning })
        if (text) onEvent({ kind: 'delta', text: text })
        anyDelta = true
      }
    } catch { /* 保持原错误 */ }
  }
  if (!text.trim() && !reasoning.trim()) {
    return { ok: false, text, reasoning, error: isLengthFinish(finish) ? '模型只输出了思考过程、未给出正文（输出预算被推理占满）' : '端点没有返回可用内容', anyDelta }
  }
  return { ok: true, text, reasoning, finishReason: finish, anyDelta }
}

/** 云端流式回答：首轮流式；命中上限时自动续写 1–2 轮；端点不支持流式时退回非流式。 */
export async function stream(
  cfg: LlmRequestConfig,
  system: string,
  user: string | Array<Record<string, unknown>>,
  deep: boolean,
  history: { role: 'user' | 'assistant'; content: string }[],
  onEvent: (ev: LlmStreamEvent) => void,
  signal?: AbortSignal,
  continueOnLength = false
): Promise<{ ok: boolean; text?: string; reasoning?: string; error?: string; truncated?: boolean; aborted?: boolean }> {
  cfg = normalizeLlmConfig(cfg)
  if (!cfg.baseUrl || !/^https?:\/\//.test(cfg.baseUrl)) return { ok: false, error: 'Base URL 无效' }
  if (!cfg.model) return { ok: false, error: '未选择型号' }
  const out = await streamOnce(cfg, system, user, deep, history, onEvent, signal)
  // 端点不支持 SSE / 直接回了 JSON：退回非流式，保证功能可用
  if (!out.ok && !out.aborted && !out.anyDelta && !out.httpError) {
    const fallback = await complete(cfg, system, user, deep, history, continueOnLength, signal)
    if (fallback.ok) {
      if (fallback.reasoning) onEvent({ kind: 'reasoning', text: fallback.reasoning })
      if (fallback.text) onEvent({ kind: 'delta', text: fallback.text })
      return { ok: true, text: fallback.text, reasoning: fallback.reasoning, truncated: fallback.truncated }
    }
    return { ok: false, error: fallback.error || out.error }
  }
  if (!out.ok) return { ok: false, text: out.text, reasoning: out.reasoning, error: out.error, aborted: out.aborted }
  let text = out.text
  let reasoning = out.reasoning
  let finish = out.finishReason
  if (continueOnLength && typeof user === 'string' && isLengthFinish(finish)) {
    for (let round = 0; round < 2 && isLengthFinish(finish); round += 1) {
      if (signal?.aborted) return { ok: false, text, reasoning, error: '已停止', aborted: true }
      const instruction = '请从截断处继续输出剩余内容：不要重复已经输出的部分，不要重新开头，直接接着写。'
      const contHistory = [...history, { role: 'user' as const, content: user }, { role: 'assistant' as const, content: text }]
      const next = await streamOnce(cfg, system, instruction, deep, contHistory, onEvent, signal)
      if (!next.ok) break
      text = joinContinuation(text, next.text)
      reasoning = joinContinuation(reasoning, next.reasoning)
      finish = next.finishReason
    }
  }
  return { ok: true, text, reasoning: reasoning || undefined, truncated: isLengthFinish(finish) }
}

/** 读取当前端点与账号实际可用的模型目录（OpenAI 兼容 GET /models）。 */
export async function listModels(cfg: LlmRequestConfig): Promise<{ ok: boolean; models?: string[]; error?: string }> {
  cfg = normalizeLlmConfig(cfg)
  if (!cfg.baseUrl || !/^https?:\/\//.test(cfg.baseUrl)) return { ok: false, error: 'Base URL 无效' }
  // 不再硬性要求 Key：本地免密钥端点（Ollama / LM Studio）由渲染层按供应商判定；
  // 云端缺 Key 时上游会返回 401，requestError 已给出可读提示。
  try {
    const anthropic = isAnthropicRequest(cfg)
    const res = await netFetch(cfg.baseUrl + '/models', {
      method: 'GET',
      timeoutMs: 30000,
      headers: anthropic ? anthropicHeaders(cfg.apiKey) : bearer(cfg.apiKey)
    })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      return { ok: false, error: requestError(res.status, body, '', cfg.baseUrl, cfg.apiKey) }
    }
    const data = await res.json() as { data?: Array<{ id?: unknown }> }
    const models = [...new Set((data.data || []).map((item) => typeof item.id === 'string' ? item.id.trim() : '').filter(Boolean))]
    return models.length ? { ok: true, models } : { ok: false, error: '端点未返回可用模型' }
  } catch (e) {
    return { ok: false, error: sanitizeLlmErrorDetail(String(e), cfg.apiKey) }
  }
}

/** 文本向量化：OpenAI 兼容 /embeddings（第二大脑本地 RAG 用）。cfg.model = 向量模型名。 */
export async function embed(cfg: LlmRequestConfig, texts: string[]): Promise<{ ok: boolean; vectors?: number[][]; error?: string }> {
  cfg = normalizeLlmConfig(cfg)
  if (!cfg.baseUrl || !/^https?:\/\//.test(cfg.baseUrl)) return { ok: false, error: 'Base URL 无效' }
  // 不再硬性要求 Key：本地免密钥端点（Ollama / LM Studio）由渲染层按供应商判定；
  // 云端缺 Key 时上游会返回 401，requestError 已给出可读提示。
  if (!cfg.model) return { ok: false, error: '未设置向量模型' }
  if (isAnthropicRequest(cfg)) return { ok: false, error: 'Anthropic 官方 API 不提供 Embeddings，请为知识库配置支持 /embeddings 的供应商' }
  try {
    const url = cfg.baseUrl.replace(/\/+$/, '') + '/embeddings'
    const res = await netFetch(url, {
      method: 'POST',
      timeoutMs: 60000,
      headers: { 'content-type': 'application/json', ...bearer(cfg.apiKey) },
      body: JSON.stringify({ model: cfg.model, input: texts })
    })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      return { ok: false, error: requestError(res.status, body, cfg.model, cfg.baseUrl, cfg.apiKey) }
    }
    const data = (await res.json()) as { data?: { embedding?: number[]; index?: number }[] }
    // 按 index 归位（部分端点乱序返回），再取 embedding
    const rows = (data.data || []).slice().sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    const vectors = rows.map((d) => d.embedding || [])
    if (!vectors.length || vectors.some((v) => !v.length)) return { ok: false, error: '端点未返回有效向量（检查该模型是否为 embedding 模型、端点是否支持 /embeddings）' }
    return { ok: true, vectors }
  } catch (e) {
    return { ok: false, error: sanitizeLlmErrorDetail(String(e), cfg.apiKey) }
  }
}

/** 连通性测试：发一条极短请求验证端点/密钥/型号可用 */
export async function test(cfg: LlmRequestConfig): Promise<{ ok: boolean; msg: string }> {
  const t0 = Date.now()
  const r = await complete(cfg, '你是连通性测试助手，只回复"ok"。', 'ping')
  if (r.ok) return { ok: true, msg: `连接成功 · ${cfg.model} 响应正常（约 ${Date.now() - t0}ms）` }
  return { ok: false, msg: r.error || '连接失败' }
}
