/**
 * outputTokens.ts — 每次请求的输出 token 上限（max_tokens）：按上下文拟合 + 夹取 + 400 降级
 *
 * 为什么需要它：
 *  - `max_tokens` 是「本次最多生成多少 token」的**硬上限**。太小 → 频繁撞截断
 *    （智能体里表现为工具参数 JSON 半截、整步工具调用作废并触发续跑）；
 *    太大 → 严格的服务端直接 400（例如 gpt-4o 最多 16384、claude-3-haiku 只有 4096）。
 *  - AI-KM 已移除「设置 → 模型 → 最大令牌数」的手填项，统一使用内置上限，并按每个
 *    请求的剩余上下文拟合；同时按来源/模型把上限**夹取**到已知输出上限内；
 *    万一仍被服务端拒绝（400 且报文指向 max_tokens），优先采用报文声明的上限，否则降一档重试。
 *
 * 拟合（对齐 DSH 的 fitOutputCap）：每次请求按「模型上下文窗口 − 估算输入」计算本次真正
 * 能输出多少；剩余空间先留出四分之一（最多 32,768 tokens）作为估算误差余量，且不低于
 * 1,024 tokens（除非用户配置本身更低）。这样不会把配置的大值原样发给上下文已经较满的请求，
 * 等服务端 400 后再一路减半到 4,096。
 *
 * 口径（宁可不夹，也不要误伤）：
 *  - 只收录**确定会拒绝超额值**的云端官模（OpenAI / Azure 的 4o/4/3.5 小上限家族、
 *    Anthropic 的 claude-3 家族）；未知模型一律不夹取；
 *  - 本地 Ollama / LM Studio / GPUStack / 自定义网关的可输出量取决于加载的上下文，
 *    写死只会误伤，因此不夹取；
 *  - DeepSeek 官方（1M 上下文、输出上限很高，DSH 默认按 256k 发）不夹取。
 */

import { normalizeLlmType } from './llmSources'
import { estimateTokens, estimateToolSchemaTokens, IMAGE_TOKEN_ESTIMATE } from './contextBudget'

/**
 * 内部统一输出上限（不再暴露为模型设置项）。
 * 对齐 DSH 的 DeepSeek 适配器默认：256,000 只是**上限**，每次请求再由
 * fitOutputCap 按模型上下文窗口自动拟合（剩余空间不足时调低，不调高）。
 */
export const DEFAULT_MAX_TOKENS = 256_000

/**
 * 设置页允许填写的最大值（不是硬性技术上限，只是防止手滑填出天文数字）。
 * OpenAI 官方 GPT-5 / o 系列、DeepSeek 新模型都在这个量级以内。
 */
export const MAX_TOKENS_SETTING_MAX = 262_144

/** 降级重试的下限：低于这个值就没有降级的必要了（再小必然截断） */
export const MIN_MAX_TOKENS = 4_096

/** 降级重试最多尝试次数（4096 为下限，通常 1~2 次就够） */
export const MAX_TOKENS_RETRY_LIMIT = 3

/** 输出上限拟合：最多为估算误差预留的 token 数（对齐 DSH 的 MARGIN_TOKENS） */
export const OUTPUT_CAP_MARGIN_TOKENS = 32_768

/** 输出上限拟合：余量占「窗口 − 输入」的比例（对齐 DSH 的 MARGIN_ROOM_SHARE） */
export const OUTPUT_CAP_MARGIN_SHARE = 4

/** 输出上限拟合的下限（对齐 DSH 的 MIN_REQUEST_TOKENS；用户配置更低时尊重配置） */
export const OUTPUT_CAP_MIN_TOKENS = 1_024

function jsonTextForTokens(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  try { return JSON.stringify(value) ?? '' } catch { return '' }
}

/**
 * 估算一次聊天请求的输入 token（用于按上下文窗口拟合输出上限）。
 *
 * 与 contextBudget 的估算口径保持一致：文本按 CJK/ASCII 分档、工具调用参数按 JSON、
 * 图片按张数折算（不把 base64 当文本）、工具 schema 按真实序列化体估算。
 * 兼容 AI-KM 内部消息（`toolCalls` / `images` 数组）与 OpenAI 请求消息（`tool_calls` /
 * content parts）；用于预算展示时仍以 contextBudget 的 BudgetMessage 口径为准。
 */
export function estimateRequestInputTokens(
  messages: readonly any[] | null | undefined,
  tools?: readonly any[] | null | undefined,
): number {
  let total = 0
  for (const m of messages || []) {
    if (!m || typeof m !== 'object') continue
    const content = (m as any).content
    if (typeof content === 'string') {
      total += estimateTokens(content)
    } else if (Array.isArray(content)) {
      for (const part of content) {
        if (!part) continue
        if (typeof part === 'string') { total += estimateTokens(part); continue }
        if (typeof (part as any).text === 'string') { total += estimateTokens((part as any).text); continue }
        const p: any = part
        if (p.type === 'image' || p.type === 'image_url' || p.type === 'input_image'
          || p.image_url || p.source?.type === 'base64' || p.inline_data || p.inlineData) {
          total += IMAGE_TOKEN_ESTIMATE
          continue
        }
        total += estimateTokens(jsonTextForTokens(part))
      }
    } else if (content && typeof content === 'object') {
      total += estimateTokens(jsonTextForTokens(content))
    }
    // 推理回放字段（仅支持 OpenAI 兼容 reasoning_content 的路由才会带它）也占输入预算
    const reasoningContent = (m as any).reasoning_content
    if (typeof reasoningContent === 'string' && reasoningContent) {
      total += estimateTokens(reasoningContent)
    }
    const calls = (m as any).toolCalls ?? (m as any).tool_calls
    if (calls && (Array.isArray(calls) ? calls.length > 0 : true)) {
      total += estimateTokens(jsonTextForTokens(calls))
    }
    const images = (m as any).images
    if (Array.isArray(images)) total += images.length * IMAGE_TOKEN_ESTIMATE
    else if (typeof images === 'number' && images > 0) total += images * IMAGE_TOKEN_ESTIMATE
    total += 4 // 角色 / 结构开销，与 DSH 的逐消息 ROLE_OVERHEAD 同量级
  }
  total += estimateToolSchemaTokens(tools as any)
  return total
}

/**
 * 按模型上下文窗口拟合本次请求的输出上限（对齐 DSH 的 fitOutputCap / fittedRequestCap）。
 *
 * room = contextWindow − inputTokens
 * margin = min(32768, room / 4)
 * cap = min(配置上限, floor(room − margin))，且不低于 min(1024, 配置上限)
 *
 * 上下文未知（<=0）或配置无效时返回配置原值 / undefined，表示不做拟合。
 */
export function fitOutputCap(
  maxTokens: unknown,
  contextWindow: unknown,
  inputTokens: unknown,
): number | undefined {
  const configured = Math.floor(Number(maxTokens))
  if (!Number.isFinite(configured) || configured <= 0) return undefined
  const window = Math.floor(Number(contextWindow))
  if (!Number.isFinite(window) || window <= 0) return configured
  const input = Math.max(0, Number(inputTokens) || 0)
  const room = window - input
  const margin = Math.min(OUTPUT_CAP_MARGIN_TOKENS, room / OUTPUT_CAP_MARGIN_SHARE)
  const fitted = Math.min(configured, Math.floor(room - margin))
  return Math.max(Math.min(OUTPUT_CAP_MIN_TOKENS, configured), fitted)
}

/**
 * 从服务端 400 报文里解析它明确声明的「最大输出上限」。
 *
 * 常见形态：
 *  - vLLM / OpenAI 兼容："max_tokens is too large: 32000. This model supports at most
 *    4096 completion tokens, as 90860 prompt tokens are in the context window ..."
 *  - Anthropic："max_tokens: 32768 > 4096, which is the maximum allowed number of output tokens"
 *  - 网关："max_tokens must be less than or equal to 8192"
 *
 * 解析不到返回 null；调用方继续走保守的减半降级。只解析数字本身，不信任报文里的其它文本。
 */
export function parseServerMaxTokensLimit(text: string): number | null {
  const s = String(text || '')
  if (!s) return null
  const patterns: RegExp[] = [
    /max_tokens\s*[:=]?\s*\d+\s*>\s*([\d,_]+)/i,
    /(?:supports?|allows?|maximum|up to|at most|no more than)\s*(?:at most|up to|of)?\s*([\d,_]+)\s*(?:completion\s+|output\s+)?tokens?/i,
    /(?:at most|up to|maximum(?: of)?|no more than|not exceed|less than or equal to|<=)\s*([\d,_]+)\s*(?:completion\s+|output\s+)?tokens?/i,
    /(?:max_tokens|max_output_tokens|max_completion_tokens)[^.\n]{0,80}?(?:at most|<=?|maximum(?: of)?|less than or equal to|max)\s*[:=]?\s*([\d,_]+)/i,
    /最多(?:支持|允许)?\s*([\d,_]+)\s*(?:个)?(?:输出|完成)?\s*(?:token|令牌)/i,
    /(?:输出|完成)\s*(?:token|令牌)\s*(?:上限|最多)\s*(?:为|是)?\s*([\d,_]+)/i,
  ]
  for (const re of patterns) {
    const m = s.match(re)
    if (!m) continue
    const n = Math.floor(Number(String(m[1]).replace(/[,_]/g, '')))
    if (Number.isFinite(n) && n > 0) return n
  }
  return null
}

/**
 * 已知的「模型输出上限」小表（只收小上限、会 400 的家族）。
 * 匹配规则：模型名**忽略大小写前缀匹配**，因此 `gpt-4o-mini` 会命中 `gpt-4o`。
 * 顺序敏感：更具体的写在前面（先 4o 再 4，先 3.5-16k 再 3.5）。
 */
const OUTPUT_LIMIT_RULES: Record<string, Array<[string, number]>> = {
  // OpenAI / Azure（Azure 的 deployment 名通常与模型同名，同一套规则适用）
  openai: [
    ['gpt-4o', 16_384],
    ['chatgpt-4o', 16_384],
    ['gpt-4.1', 32_768],
    ['gpt-4-32k', 32_768],
    ['gpt-4-turbo', 4_096],
    ['gpt-4', 8_192],
    ['gpt-3.5-turbo-16k', 16_384],
    ['gpt-3.5-turbo', 4_096],
  ],
  // Anthropic 官方模型（max_tokens 超限会直接 400）
  anthropic: [
    ['claude-3-5-haiku', 8_192],
    ['claude-3.5-haiku', 8_192],
    ['claude-3-haiku', 4_096],
    ['claude-3-5-sonnet', 8_192],
    ['claude-3.5-sonnet', 8_192],
    ['claude-3-sonnet', 4_096],
    ['claude-3-opus', 4_096],
  ],
}

/**
 * 某个来源/模型的已知输出上限；未知返回 `undefined`（= 不夹取）。
 * `provider` 用应用统一来源标识（`openai` / `azure` / `anthropic` …）。
 */
export function knownMaxOutputTokens(provider: string, model?: string): number | undefined {
  const type = normalizeLlmType(provider)
  const rules = OUTPUT_LIMIT_RULES[type]
  const name = String(model || '').trim().toLowerCase()
  if (!rules || !name) return undefined
  for (const [prefix, limit] of rules) {
    if (name.startsWith(prefix)) return limit
  }
  return undefined
}

/** 归一用户填写的上限：非有限数 / ≤0 → 默认值；超过设置上限 → 设置上限 */
export function normalizeRequestedMaxTokens(value: unknown, fallback = DEFAULT_MAX_TOKENS): number {
  const n = Math.floor(Number(value))
  if (!Number.isFinite(n) || n <= 0) return fallback
  return Math.min(n, MAX_TOKENS_SETTING_MAX)
}

/** 把用户值夹到该模型的已知上限内（未知模型原样返回） */
export function clampMaxTokens(requested: unknown, provider: string, model?: string): number {
  const value = normalizeRequestedMaxTokens(requested)
  const limit = knownMaxOutputTokens(provider, model)
  return limit && value > limit ? limit : value
}

// ---------------------------------------------------------------------------
// 请求体里的输出上限字段（各协议字段名不同）
// ---------------------------------------------------------------------------

export interface MaxTokensField {
  get(): number | undefined
  set(value: number): void
}

/**
 * 找出请求体里的「输出上限」字段：OpenAI chat（max_tokens / max_completion_tokens）、
 * OpenAI Responses（max_output_tokens）、Anthropic（max_tokens / max_tokens_to_sample）、
 * Google（generationConfig.maxOutputTokens）、Ollama（options.num_predict）。
 * 找不到返回 null（= 这个请求不受本模块管）。
 */
export function bodyMaxTokensField(body: any): MaxTokensField | null {
  if (!body || typeof body !== 'object') return null
  const pick = (holder: any, key: string): MaxTokensField | null => {
    if (!holder || typeof holder !== 'object' || !(key in holder)) return null
    return {
      get: () => {
        const v = holder[key]
        return typeof v === 'number' && Number.isFinite(v) ? v : undefined
      },
      set: (value: number) => { holder[key] = value },
    }
  }
  const direct = pick(body, 'max_tokens')
    || pick(body, 'max_tokens_to_sample')
    || pick(body, 'max_completion_tokens')
    || pick(body, 'max_output_tokens')
    || pick(body?.generationConfig, 'maxOutputTokens')
    || pick(body?.options, 'num_predict')
  return direct
}

/**
 * 请求前夹取：把 body 里的输出上限夹到该模型已知上限内。
 * 返回 `{ from, to }`（发生过夹取）或 null（无需 / 无法夹取）。
 */
export function clampBodyMaxTokens(body: any, provider: string, model?: string): { from: number; to: number } | null {
  const field = bodyMaxTokensField(body)
  if (!field) return null
  const current = field.get()
  if (typeof current !== 'number' || !(current > 0)) return null
  const limit = knownMaxOutputTokens(provider, model)
  if (!limit || current <= limit) return null
  field.set(limit)
  return { from: current, to: limit }
}

/**
 * 服务端因 max_tokens 过大拒绝后，把 body 里的上限降一档（减半，下限 MIN_MAX_TOKENS）。
 * 返回新值；已到下限 / 没有该字段 → null（不再重试）。
 */
export function downgradeBodyMaxTokens(body: any): number | null {
  const field = bodyMaxTokensField(body)
  if (!field) return null
  const current = field.get()
  if (typeof current !== 'number' || !(current > MIN_MAX_TOKENS)) return null
  const next = Math.max(MIN_MAX_TOKENS, Math.floor(current / 2))
  if (next >= current) return null
  field.set(next)
  return next
}

/**
 * 判断错误报文是否是「max_tokens 太大」这一类（只在 400 响应上调用）。
 * 覆盖 OpenAI（"max_tokens is too large: 32768. This model supports at most 16384"）、
 * Anthropic（"max_tokens: 32768 > 4096, which is the maximum allowed number of output tokens"）、
 * Azure 同款措辞，以及各家兼容网关的 "invalid max_output_tokens" 之类。
 */
export function isMaxTokensTooLargeError(text: string): boolean {
  const s = String(text || '')
  if (!s) return false
  const mentionsField = /max[_ -]?(tokens|completion[_ ]?tokens|output[_ ]?tokens)|max_tokens_to_sample|maxoutputtokens|num_predict|最大令牌/i.test(s)
  if (!mentionsField) return false
  return /too (large|long|high|big)|exceed|greater than|more than|at most|not support|out of range|invalid|must be (less|smaller|<=?)|上限|超出|过大/i.test(s)
}

/**
 * 从端点 / 请求头推断来源标识（只用于查上面的小表）：
 * Anthropic 看 `anthropic-version` 头；OpenAI / Azure 看域名；其余返回空串（= 不夹取）。
 */
export function inferLimitProvider(endpoint: string, headers?: any): string {
  const url = String(endpoint || '')
  const headerText = (() => {
    try { return JSON.stringify(headers || {}) } catch { return '' }
  })()
  if (/api\.anthropic\.com|anthropic-version/i.test(`${url} ${headerText}`)) return 'anthropic'
  if (/api\.openai\.com|openai\.azure\.com|cognitiveservices\.azure\.com|azurefd\.net|azure\.cn/i.test(url)) return 'openai'
  return ''
}

/**
 * 从请求体 / 端点推断模型名（用于查上限表）：
 * 优先 `body.model`；Azure 取 URL 里的 `/deployments/<name>`；Google 取 `/models/<name>`。都没有则空串。
 */
export function inferLimitModel(endpoint: string, body: any): string {
  const direct = typeof body?.model === 'string' ? body.model.trim() : ''
  if (direct) return direct
  const url = String(endpoint || '')
  const deployment = url.match(/\/deployments\/([^/?#]+)/i)
  if (deployment) return decodeURIComponent(deployment[1])
  const model = url.match(/\/models\/([^:?#/]+)/i)
  if (model) return decodeURIComponent(model[1])
  return ''
}
