/**
 * chatSearch.ts — 当前会话的全文搜索（纯逻辑，不依赖 Vue / DOM）
 *
 * 搜索范围是用户在消息里能直接读到的文字：
 *  - 每条消息的正文（会剥掉 `<think>` 思考段，避免把折叠的思考当正文命中）；
 *  - 助手执行过程中直接展示的 `content` 步骤正文；
 *  - 用户消息里可见的附件文件名。
 *
 * 工具参数 / 工具输出 / 思考块默认折叠，不在这里搜索：结果必须能对应到消息中可见的内容，
 * 点击结果也只需要定位到消息，不必替用户展开一堆过程步骤。
 */

export interface ChatSearchMessageLike {
  role?: string
  content?: unknown
  timestamp?: number | string
  reasoning?: unknown
  isExecuting?: boolean
  executionUnits?: unknown
  fileAttachments?: unknown
}

export interface ChatSearchDocument {
  /** 在当前 messages 数组中的绝对下标（含折叠的历史消息 / 窗口外的消息） */
  messageIndex: number
  role: string
  timestamp?: number
  /** 归一化后的可搜索正文（已合并空白） */
  text: string
}

export interface ChatSearchHit {
  key: string
  messageIndex: number
  role: string
  timestamp?: number
  /** 命中位置附近的一小段正文（已合并空白） */
  snippet: string
  /** 这条消息里出现了几次关键词 */
  matchCount: number
}

export interface ChatSearchHighlightPart {
  text: string
  match: boolean
}

/** 合并空白 / 去除零宽字符：换行与多空格归一，中文文本不会因此改变。 */
export function normalizeChatSearchText(value: unknown): string {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * 与 home.vue 的 splitThinkText 同语义：支持 `<think>…</think>`、流式未闭合开标签，
 * 以及兼容只带 `</think>` 收尾的畸形模型输出（收尾前算思考，之后算正文）。
 */
export function splitChatThinkText(raw: string): { content: string; reasoning: string } {
  const text = String(raw || '')
  const openIdx = text.search(/<think>/i)
  if (openIdx === -1) {
    const closeIdx = text.search(/<\/think>/i)
    if (closeIdx === -1) return { content: text, reasoning: '' }
    return {
      content: text.slice(closeIdx + 8).replace(/<\/think>/gi, ''),
      reasoning: text.slice(0, closeIdx),
    }
  }
  const re = /<\/?think>/gi
  let content = ''
  let reasoning = ''
  let depth = 0
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    const seg = text.slice(last, m.index)
    if (depth > 0) reasoning += seg
    else content += seg
    if (m[0].startsWith('</')) depth = Math.max(0, depth - 1)
    else depth++
    last = m.index + m[0].length
  }
  const tail = text.slice(last)
  if (depth > 0) reasoning += tail
  else content += tail
  return { content, reasoning }
}

/** 消息正文的可见部分（和 home.vue 的 renderedContent 保持同一套 think 拆分规则） */
function visibleMessageContent(message: ChatSearchMessageLike): string {
  const raw = typeof message.content === 'string' ? message.content : String(message.content ?? '')
  const hasReasoning = typeof message.reasoning === 'string' && message.reasoning.length > 0
  const visible = !hasReasoning && /<\/?think>/i.test(raw) ? splitChatThinkText(raw).content : raw
  return visible.replace(/\[\[visualize:[A-Za-z0-9_-]{1,80}\]\]/g, ' ')
}

/** 执行单元里直接显示为正文的 content 步骤 */
function contentUnitText(unit: any): string {
  if (!unit || typeof unit !== 'object' || unit.stepType !== 'content') return ''
  const r = unit.result ?? unit.resultPreview ?? unit.streamContent
  if (typeof r === 'string') return r.replace(/\[\[visualize:[A-Za-z0-9_-]{1,80}\]\]/g, ' ')
  if (r && typeof r === 'object') {
    if (typeof r.content === 'string') return r.content.replace(/\[\[visualize:[A-Za-z0-9_-]{1,80}\]\]/g, ' ')
    if (typeof r.text === 'string') return r.text.replace(/\[\[visualize:[A-Za-z0-9_-]{1,80}\]\]/g, ' ')
  }
  return ''
}

/** 一条消息用于搜索的正文（消息正文 + 可见的 content 步骤 + 附件文件名） */
export function extractChatSearchText(message: ChatSearchMessageLike | null | undefined): string {
  if (!message || typeof message !== 'object') return ''
  const parts: string[] = []
  const content = visibleMessageContent(message)
  if (normalizeChatSearchText(content)) parts.push(content)

  const units = Array.isArray(message.executionUnits) ? message.executionUnits : []
  for (const unit of units) {
    const text = contentUnitText(unit)
    if (normalizeChatSearchText(text)) parts.push(text)
  }

  if (message.role === 'user' && Array.isArray(message.fileAttachments)) {
    for (const file of message.fileAttachments) {
      const name = typeof (file as any)?.name === 'string' ? (file as any).name : ''
      if (normalizeChatSearchText(name)) parts.push(name)
    }
  }
  return parts.join('\n')
}

/** 为整份会话建立可搜索文档（保持原始消息下标，折叠 / 窗口偏移都不影响定位） */
export function buildChatSearchDocuments(messages: readonly ChatSearchMessageLike[] | null | undefined): ChatSearchDocument[] {
  const list = Array.isArray(messages) ? messages : []
  const docs: ChatSearchDocument[] = []
  for (let i = 0; i < list.length; i++) {
    const message = list[i]
    if (!message || typeof message !== 'object') continue
    const text = normalizeChatSearchText(extractChatSearchText(message))
    if (!text) continue
    const timestamp = Number(message.timestamp)
    docs.push({
      messageIndex: i,
      role: typeof message.role === 'string' && message.role ? message.role : 'assistant',
      ...(Number.isFinite(timestamp) && timestamp > 0 ? { timestamp } : {}),
      text,
    })
  }
  return docs
}

/**
 * 搜索文档，每条消息产出一条结果（附命中次数）。
 * 匹配大小写不敏感，且把换行 / 连续空白视为一个空格，避免聊天正文换行后搜不到。
 */
export function searchChatDocuments(
  documents: readonly ChatSearchDocument[] | null | undefined,
  query: unknown,
): ChatSearchHit[] {
  const needle = normalizeChatSearchText(query).toLowerCase()
  if (!needle) return []
  const list = Array.isArray(documents) ? documents : []
  const hits: ChatSearchHit[] = []
  for (const doc of list) {
    const haystack = String(doc?.text || '')
    const hayLower = haystack.toLowerCase()
    const first = hayLower.indexOf(needle)
    if (first < 0) continue
    let matchCount = 0
    let pos = first
    while (pos >= 0) {
      matchCount++
      pos = hayLower.indexOf(needle, pos + needle.length)
    }
    // 命中位置前后留出上下文；文本已归一化，因此 snippet 可直接用 query 高亮。
    const before = 48
    const after = 84
    const start = Math.max(0, first - before)
    const end = Math.min(haystack.length, first + needle.length + after)
    const snippet = `${start > 0 ? '…' : ''}${haystack.slice(start, end)}${end < haystack.length ? '…' : ''}`
    hits.push({
      key: `${doc.messageIndex}:${doc.timestamp ?? ''}`,
      messageIndex: doc.messageIndex,
      role: doc.role,
      ...(doc.timestamp ? { timestamp: doc.timestamp } : {}),
      snippet,
      matchCount,
    })
  }
  return hits
}

/** 便捷入口：直接把 messages 变成结果（自测 / 一次性查询用；组件里应复用 documents） */
export function searchChatMessages(
  messages: readonly ChatSearchMessageLike[] | null | undefined,
  query: unknown,
): ChatSearchHit[] {
  return searchChatDocuments(buildChatSearchDocuments(messages), query)
}

/** 把已归一化的文本片段按关键词切分，供结果列表安全地渲染 `<mark>`（不拼 HTML）。 */
export function splitChatSearchHighlight(text: unknown, query: unknown): ChatSearchHighlightPart[] {
  const value = normalizeChatSearchText(text)
  const needle = normalizeChatSearchText(query).toLowerCase()
  if (!value) return []
  if (!needle) return [{ text: value, match: false }]
  const hayLower = value.toLowerCase()
  const parts: ChatSearchHighlightPart[] = []
  let pos = 0
  let idx = hayLower.indexOf(needle)
  while (idx >= 0) {
    if (idx > pos) parts.push({ text: value.slice(pos, idx), match: false })
    parts.push({ text: value.slice(idx, idx + needle.length), match: true })
    pos = idx + needle.length
    idx = hayLower.indexOf(needle, pos)
  }
  if (pos < value.length) parts.push({ text: value.slice(pos), match: false })
  return parts
}
