/**
 * modelRoute.ts — 可配置的已保存模型路由（来源 + 模型）
 *
 * 用于“独立摘要模型”等辅助用途：把设置页选择的来源 / 模型解析为与主对话完全相同的
 * provider/config/llmConfig 形状，并给出该模型实际生效的上下文窗口（供请求拟合使用）。
 * 不依赖主对话当前的来源或临时切换状态，适合在压缩等后台请求中使用。
 */

import { normalizeLlmType, resolveLlmSource } from '@/shared/llmSources'
import { resolveLimitFor } from '@/lib/contextUsage'
import { DEFAULT_MAX_TOKENS } from '@/shared/outputTokens'

export interface ModelRoute {
  provider: string
  /** 自定义来源 id（仅 provider=custom 时使用） */
  customSourceId?: number
  model: string
}

export interface ModelRouteOption {
  key: string
  label: string
  route: ModelRoute
}

export interface ResolvedModelRoute {
  provider: string
  config: any
  llmConfig: any
  contextLimit: number
  model: string
}

const PROVIDER_LABELS: Record<string, string> = {
  ollama: 'Ollama',
  lmstudio: 'LM Studio',
  gpustack: 'GPUStack',
  deepseek: 'DeepSeek',
  glm: 'GLM',
  kimi: 'Kimi',
  mimo: 'MiMo',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google',
  azure: 'Azure',
  custom: 'Custom',
}

export function modelRouteKey(route: ModelRoute | null | undefined): string {
  if (!route || !route.provider || !route.model) return ''
  const provider = normalizeLlmType(route.provider)
  return JSON.stringify({
    provider,
    ...(route.customSourceId !== undefined ? { customSourceId: route.customSourceId } : {}),
    model: route.model,
  })
}

export function parseModelRouteKey(key: string): ModelRoute | null {
  if (!key) return null
  try {
    const o = JSON.parse(key)
    if (!o || typeof o.provider !== 'string' || typeof o.model !== 'string' || !o.model.trim()) return null
    return {
      provider: normalizeLlmType(o.provider),
      ...(typeof o.customSourceId === 'number' ? { customSourceId: o.customSourceId } : {}),
      model: o.model,
    }
  } catch {
    return null
  }
}

/** 列出当前配置中可选的来源 + 模型（已去重；自定义来源按 id 区分） */
export function listModelRoutes(llm: any): ModelRouteOption[] {
  const out: ModelRouteOption[] = []
  const seen = new Set<string>()
  const push = (provider: string, model: string, opts: { customSourceId?: number; sourceLabel?: string } = {}) => {
    const m = String(model || '').trim()
    if (!m) return
    const route: ModelRoute = {
      provider: normalizeLlmType(provider),
      ...(opts.customSourceId !== undefined ? { customSourceId: opts.customSourceId } : {}),
      model: m,
    }
    const key = modelRouteKey(route)
    if (!key || seen.has(key)) return
    seen.add(key)
    const sourceLabel = opts.sourceLabel || PROVIDER_LABELS[route.provider] || route.provider
    out.push({ key, label: `${sourceLabel} · ${m}`, route })
  }

  for (const key of ['ollama', 'lmstudio', 'gpustack', 'deepseek', 'glm', 'kimi', 'mimo', 'openai', 'anthropic', 'google', 'azure']) {
    try {
      const { type, config } = resolveLlmSource(llm, key)
      const c: any = config || {}
      const models: string[] = []
      const current = type === 'azure' ? (c.deployment || c.model) : c.model
      if (current) models.push(String(current))
      if (Array.isArray(c.available_models)) {
        for (const m of c.available_models) if (m) models.push(String(m))
      }
      for (const m of models) push(type, m, { sourceLabel: PROVIDER_LABELS[type] || type })
    } catch { /* 该来源配置缺失时跳过 */ }
  }

  const custom = llm?.custom
  const sources = Array.isArray(custom?.sources) ? custom.sources : []
  for (const s of sources) {
    if (!s) continue
    const models: string[] = []
    if (s.model) models.push(String(s.model))
    if (Array.isArray(s.available_models)) {
      for (const m of s.available_models) if (m) models.push(String(m))
    }
    for (const m of models) push('custom', m, {
      customSourceId: Number(s.id),
      sourceLabel: String(s.name || 'Custom'),
    })
  }
  return out
}

/** 解析来源 + 模型 → 可直接传入 AIUtils 的 provider/config/llmConfig；无效返回 null */
export function resolveConfiguredModelRoute(llm: any, route: ModelRoute | null | undefined): ResolvedModelRoute | null {
  if (!route || !route.provider || !route.model) return null
  const provider = normalizeLlmType(route.provider)
  let customSourceIndex: number | undefined
  if (provider === 'custom') {
    const sources = Array.isArray(llm?.custom?.sources) ? llm.custom.sources : []
    const byId = route.customSourceId !== undefined
      ? sources.findIndex((s: any) => String(s?.id) === String(route.customSourceId))
      : -1
    const active = Number(llm?.custom?.activeIndex)
    const resolvedIndex = byId >= 0 ? byId : (Number.isFinite(active) && active >= 0 && active < sources.length ? active : -1)
    if (resolvedIndex < 0) return null
    customSourceIndex = resolvedIndex
  }
  try {
    const { config } = resolveLlmSource(llm, provider, customSourceIndex)
    const cfg: any = { ...(config || {}), model: route.model }
    // Azure 的模型对应部署名；两种字段都写，兼容旧调用。
    if (provider === 'azure') cfg.deployment = route.model
    const llmConfig: any = {
      ...(llm || {}),
      type: provider,
      stream: true,
      temperature: Number(llm?.temperature) >= 0 ? llm.temperature : 0.7,
      max_tokens: DEFAULT_MAX_TOKENS,
      // 摘要只需要结构化压缩文本，不进入思考循环，避免辅助请求再消耗一段隐藏推理。
      think: 'none',
    }
    let contextLimit = 0
    try {
      contextLimit = Number(resolveLimitFor(llm, {
        provider,
        model: route.model,
        ...(customSourceIndex !== undefined ? { customSourceIndex } : {}),
      }).limit) || 0
    } catch { /* 上下文解析失败时由窗口未知回退 */ }
    return { provider, config: cfg, llmConfig, contextLimit, model: route.model }
  } catch {
    return null
  }
}

/** 设置页 compactRoute → AgentOptions.compactLlm（未配置 / 解析失败返回 undefined） */
export function resolveCompactLlmOption(llm: any): {
  provider: string
  config: any
  llmConfig: any
  contextLimit: number
} | undefined {
  const route = llm?.compactRoute
  if (!route || !route.provider || !route.model) return undefined
  const resolved = resolveConfiguredModelRoute(llm, route)
  if (!resolved) return undefined
  return {
    provider: resolved.provider,
    config: resolved.config,
    llmConfig: resolved.llmConfig,
    contextLimit: resolved.contextLimit,
  }
}
