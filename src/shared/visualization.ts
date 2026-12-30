/**
 * visualization.ts — 日志存储型 HTML 可视化的共享协议。
 *
 * 与 Codex Visualize 的区别：Codex 把 HTML 落成 CODEX_HOME 下的独立文件，
 * AgentMessage 只保留路径标记。AI-KM 直接把 HTML 分段写成会话日志里的
 * `visualization/write` 事件；聊天消息只投影元数据，渲染时再从同一份日志读取。
 *
 * 事件流是 append-only 的：
 * - 同一个 (sessionId, id) 的 revision 递增表示整份替换；
 * - 同一 revision 内多次写入表示分块追加（chunk concat）；
 * - done=false 时前端显示生成进度，done=true 后才进入 iframe 渲染。
 */

export const VISUALIZATION_MAX_BYTES = 1024 * 1024
export const VISUALIZATION_MAX_TITLE_CHARS = 200
export const VISUALIZATION_MAX_ID_CHARS = 80
export const VISUALIZATION_MAX_CHUNK_BYTES = 64 * 1024
export const VISUALIZATION_MESSAGE_TYPE = 'aikm-visualization'

export type VisualizationMode = 'default' | 'wide'

/** 事件日志折叠后得到的可视化元数据（不含 HTML 本体）。 */
export interface VisualizationMeta {
  id: string
  sessionId: string
  title: string
  mode: VisualizationMode
  revision: number
  done: boolean
  bytes: number
  /** 首次出现序号：决定聊天内多张卡片的稳定顺序。 */
  startedSeq: number
  /** 最近一次写入序号：用作前端缓存键/content revision。 */
  updatedSeq: number
  /** 最近一次写入时间。 */
  updatedAt?: number
  turn?: number
  step?: number
}

/** 从日志中读出的完整可视化（含可渲染 HTML）。 */
export interface VisualizationRecord extends VisualizationMeta {
  html: string
}

/** `visualization/write` 事件的载荷。 */
export interface VisualizationWritePayload {
  id: string
  title?: string
  mode?: VisualizationMode
  revision: number
  chunk: string
  done: boolean
  bytes: number
  turn?: number
  step?: number
  /** 旧版工作区 HTML 迁移进日志时的来源路径（新写入的工具事件不填）。 */
  source?: string
}

export interface FoldedVisualization extends VisualizationMeta {
  html?: string
}

const ID_RE = /^[A-Za-z0-9_-]{1,80}$/
const textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null

export function utf8ByteLength(text: unknown): number {
  const value = String(text ?? '')
  if (!value) return 0
  if (textEncoder) return textEncoder.encode(value).length
  // 仅在没有 TextEncoder 的极端环境兜底（浏览器/Node 正式环境都有）
  let bytes = 0
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x7f) bytes += 1
    else if (code <= 0x7ff) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff) { bytes += 4; i += 1 }
    else bytes += 3
  }
  return bytes
}

export function normalizeVisualizationId(raw: unknown): string {
  const id = String(raw ?? '').trim()
  return ID_RE.test(id) ? id : ''
}

export function normalizeVisualizationTitle(raw: unknown, fallback = '可视化'): string {
  const title = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : ''
  if (!title) return fallback
  return Array.from(title).slice(0, VISUALIZATION_MAX_TITLE_CHARS).join('')
}

export function normalizeVisualizationMode(raw: unknown, fallback: VisualizationMode = 'default'): VisualizationMode {
  return raw === 'wide' ? 'wide' : raw === 'default' ? 'default' : fallback
}

export function isVisualizationEvent(event: unknown): event is {
  seq?: number
  ts?: number
  sessionId?: string
  type: 'visualization/write'
  id?: string
  title?: string
  mode?: string
  revision?: number
  chunk?: string
  done?: boolean
  bytes?: number
  turn?: number
  step?: number
} {
  return !!event && typeof event === 'object' && (event as any).type === 'visualization/write'
}

/**
 * 从事件流折叠出可视化。元数据投影用 includeHtml=false，避免每轮聊天
 * 保存都重复拼接 HTML；真正需要渲染时才 includeHtml=true。
 */
export function foldVisualizations(
  events: readonly any[],
  opts: { includeHtml?: boolean; sessionId?: string } = {},
): FoldedVisualization[] {
  interface Bucket {
    key: string
    meta: FoldedVisualization
    chunks: string[]
    revision: number
    order: number
  }
  const buckets = new Map<string, Bucket>()
  let order = 0
  for (const event of events || []) {
    if (!isVisualizationEvent(event)) continue
    const sessionId = String(event.sessionId || '')
    if (opts.sessionId !== undefined && sessionId !== String(opts.sessionId || '')) continue
    const id = normalizeVisualizationId(event.id)
    if (!id) continue
    const revision = Math.max(1, Math.floor(Number(event.revision) || 1))
    const chunk = typeof event.chunk === 'string' ? event.chunk : ''
    const seq = Number(event.seq) || 0
    const ts = Number(event.ts) || 0
    const key = `${sessionId}\u0000${id}`
    const prev = buckets.get(key)
    const eventTitle = typeof event.title === 'string' && event.title.trim() ? event.title : ''
    const eventMode = event.mode === 'wide' || event.mode === 'default' ? event.mode : ''
    if (!prev) {
      const meta: FoldedVisualization = {
        id,
        sessionId,
        title: normalizeVisualizationTitle(eventTitle),
        mode: normalizeVisualizationMode(eventMode),
        revision,
        done: event.done !== false,
        bytes: 0,
        startedSeq: seq,
        updatedSeq: seq,
        ...(ts ? { updatedAt: ts } : {}),
        ...(Number.isFinite(Number(event.turn)) && Number(event.turn) > 0 ? { turn: Math.floor(Number(event.turn)) } : {}),
        ...(Number.isFinite(Number(event.step)) && Number(event.step) > 0 ? { step: Math.floor(Number(event.step)) } : {}),
      }
      const bucket: Bucket = { key, meta, chunks: [], revision, order: order++ }
      buckets.set(key, bucket)
      if (chunk) {
        meta.bytes = utf8ByteLength(chunk)
        if (opts.includeHtml) bucket.chunks.push(chunk)
      }
      continue
    }
    if (revision < prev.revision) continue
    if (revision > prev.revision) {
      prev.revision = revision
      prev.chunks = []
      prev.meta.revision = revision
      prev.meta.title = eventTitle ? normalizeVisualizationTitle(eventTitle) : prev.meta.title
      prev.meta.mode = eventMode ? normalizeVisualizationMode(eventMode) : prev.meta.mode
      prev.meta.bytes = 0
      prev.meta.done = event.done !== false
      prev.meta.updatedSeq = seq
      if (ts) prev.meta.updatedAt = ts
      if (Number.isFinite(Number(event.turn)) && Number(event.turn) > 0) prev.meta.turn = Math.floor(Number(event.turn))
      if (Number.isFinite(Number(event.step)) && Number(event.step) > 0) prev.meta.step = Math.floor(Number(event.step))
    } else {
      if (eventTitle) prev.meta.title = normalizeVisualizationTitle(eventTitle)
      if (eventMode) prev.meta.mode = normalizeVisualizationMode(eventMode)
      prev.meta.done = event.done !== false
      prev.meta.updatedSeq = seq
      if (ts) prev.meta.updatedAt = ts
      if (Number.isFinite(Number(event.turn)) && Number(event.turn) > 0) prev.meta.turn = Math.floor(Number(event.turn))
      if (Number.isFinite(Number(event.step)) && Number(event.step) > 0) prev.meta.step = Math.floor(Number(event.step))
    }
    if (chunk) {
      prev.meta.bytes += utf8ByteLength(chunk)
      if (opts.includeHtml) prev.chunks.push(chunk)
    }
  }
  return Array.from(buckets.values())
    .sort((a, b) => (a.meta.startedSeq || a.order) - (b.meta.startedSeq || b.order))
    .map((bucket) => {
      const meta: FoldedVisualization = { ...bucket.meta }
      if (opts.includeHtml) meta.html = bucket.chunks.join('')
      return meta
    })
}

/** 读取日志时拿到完整可渲染记录（找不到返回 null）。 */
export function foldVisualizationRecord(
  events: readonly any[],
  id: string,
  sessionId?: string,
): VisualizationRecord | null {
  const hit = foldVisualizations(events, { includeHtml: true, ...(sessionId !== undefined ? { sessionId } : {}) })
    .find((item) => item.id === id)
  if (!hit || !hit.html) return null
  const { html, ...meta } = hit
  return { ...meta, html }
}

/** 聊天消息只需要元数据；HTML 永远从事件日志读取。 */
export function visualizationMetaOf(item: FoldedVisualization): VisualizationMeta {
  const { html: _html, ...meta } = item as any
  return meta
}

function findArtifactMessageIndex(messages: any[], meta: VisualizationMeta): number {
  const candidates: Array<{ index: number; message: any }> = []
  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i]
    if (message?.role === 'assistant') candidates.push({ index: i, message })
  }
  if (!candidates.length) return -1
  const sessionId = String(meta.sessionId || '')
  const bySession = sessionId
    ? candidates.filter(({ message }) => String(message.agentViewId || '') === sessionId)
    : []
  if (bySession.length) {
    if (meta.turn) {
      const byTurn = bySession.filter(({ message }) => Number(message.agentTurn) === meta.turn)
      // 有明确 turn 时不能退回到“最后一条”：删掉该轮回答后，旧图表不能挂到后面的回答上。
      return byTurn.length ? byTurn[byTurn.length - 1].index : -1
    }
    return bySession[bySession.length - 1].index
  }
  if (meta.turn) {
    // 其它会话 id 的消息不能按 turn 猜归属；只兼容没有 agentViewId 的旧消息。
    const byTurn = candidates.filter(({ message }) =>
      !String(message.agentViewId || '') && Number(message.agentTurn) === meta.turn)
    return byTurn.length ? byTurn[byTurn.length - 1].index : -1
  }
  // 旧聊天可能没有 agentViewId / agentTurn；只有唯一一条且没有显式
  // 指向别的会话时才安全归属。
  if (candidates.length === 1 && !String(candidates[0].message.agentViewId || '')) return candidates[0].index
  // 旧数据无法判断归属时宁可补一条“可视化消息”，也不把图表挂到错误回答上。
  return -1
}

function sameVisualizationMeta(a: any, b: VisualizationMeta): boolean {
  return String(a?.id || '') === b.id
    && String(a?.sessionId || '') === b.sessionId
    && String(a?.title || '') === b.title
    && String(a?.mode || '') === b.mode
    && Number(a?.revision || 0) === b.revision
    && Boolean(a?.done) === b.done
    && Number(a?.bytes || 0) === b.bytes
    && Number(a?.updatedSeq || 0) === b.updatedSeq
    && Number(a?.turn || 0) === Number(b.turn || 0)
    && Number(a?.step || 0) === Number(b.step || 0)
}

/**
 * 把日志中的可视化元数据合并进聊天投影。纯函数，主进程 projectChat /
 * projectChatWindow 与自测共用。
 *
 * 注意：只写元数据；HTML 不进聊天消息，避免每次 chat/message 重写都复制正文。
 */
export function attachVisualizationsToChat(chat: any, events: readonly any[]): any {
  if (!chat) return chat
  const folded = foldVisualizations(events)
  if (!folded.length) return chat
  const messages = Array.isArray(chat.messages) ? [...chat.messages] : []
  let changed = false
  for (const item of folded) {
    const meta = visualizationMetaOf(item)
    if (!meta.done && !meta.bytes) continue // 空占位事件（历史/损坏）不显示
    const index = findArtifactMessageIndex(messages, meta)
    // 找不到归属消息时宁可不显示：用户可能刚删掉了那条回答，
    // 不能因为日志事件还在就伪造一条消息把图表“复活”。
    if (index < 0) continue
    const previous = messages[index]
    const list = Array.isArray(previous?.visualizations) ? [...previous.visualizations] : []
    const pos = list.findIndex((v: any) => String(v?.id || '') === meta.id && String(v?.sessionId || '') === meta.sessionId)
    if (pos >= 0 && sameVisualizationMeta(list[pos], meta)) continue
    if (pos >= 0) list[pos] = meta
    else list.push(meta)
    list.sort((a: any, b: any) => Number(a?.startedSeq || 0) - Number(b?.startedSeq || 0))
    messages[index] = { ...previous, visualizations: list }
    changed = true
  }
  return changed ? { ...chat, messages } : chat
}

/**
 * UI / 聊天存档中不保留 visualize 的整段 HTML 入参（模型在工具参数里必须传，
 * 但执行后只需要看元数据）。原始入参仍完整保留在 agent 日志的 tool/call 事件里。
 */
export function visualizationArgsForUi(args: unknown): unknown {
  if (typeof args === 'string') {
    // 流式参数不能只截成固定前缀：否则前端「已生成 N 字」会卡在截断长度。
    // 这里保留精确计数（HTML 字段已解码），同时丢弃整段 HTML。
    const title = extractPartialJsonStringField(args, 'title')
    const mode = extractPartialJsonStringField(args, 'mode')
    const html = extractPartialJsonStringField(args, 'html')
    return {
      __streaming: true,
      ...(title ? { title: title.slice(0, 200) } : {}),
      ...(mode === 'wide' || mode === 'default' ? { mode } : {}),
      htmlChars: html.length,
      htmlBytes: utf8ByteLength(html),
      argsChars: args.length,
    }
  }
  if (!args || typeof args !== 'object') return args
  const record = args as Record<string, unknown>
  if (!('html' in record)) return args
  const { html, ...rest } = record
  const text = typeof html === 'string' ? html : ''
  return {
    ...rest,
    ...(text ? { htmlOmitted: true, htmlChars: text.length, htmlBytes: utf8ByteLength(text) } : {}),
  }
}

function unescapePartialJsonString(s: string): string {
  let out = ''
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i]
    if (ch !== '\\') { out += ch; continue }
    const next = s[i + 1]
    if (next === 'n') { out += '\n'; i += 1 }
    else if (next === 't') { out += '\t'; i += 1 }
    else if (next === 'r') { out += '\r'; i += 1 }
    else if (next === '"' || next === '\\' || next === '/') { out += next; i += 1 }
    else if (next === 'u') {
      const hex = s.slice(i + 2, i + 6)
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        out += String.fromCharCode(parseInt(hex, 16))
        i += 5
      } else out += ch
    } else out += ch
  }
  return out
}

/** 从已解析对象或仍在流式拼接的 JSON 原文中取字符串字段。 */
function extractPartialJsonStringField(raw: string, key: string): string {
  if (!raw) return ''
  try {
    const obj = JSON.parse(raw)
    if (obj && typeof obj[key] === 'string') return obj[key]
  } catch { /* 未闭合，走部分提取 */ }
  const m = raw.match(new RegExp(`"${key}"\\s*:\\s*"([\\s\\S]*)$`))
  if (!m) return ''
  const rest = m[1]
  let end = -1
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] !== '"') continue
    let bs = 0
    for (let j = i - 1; j >= 0 && rest[j] === '\\'; j -= 1) bs += 1
    if (bs % 2 === 0) { end = i; break }
  }
  return unescapePartialJsonString(end === -1 ? rest : rest.slice(0, end))
}

/** 聊天正文中用来指定图表位置的占位标记。只负责定位，不负责存储。 */
const VISUALIZE_MARKER_RE = /\[\[visualize:([A-Za-z0-9_-]{1,80})\]\]/g

export function visualizationMarker(id: string): string {
  const safe = normalizeVisualizationId(id)
  return safe ? `[[visualize:${safe}]]` : ''
}

/**
 * 找出 HTML 片段里需要联网加载的资源（script src / link href / CSS url 等）。
 * 聊天里的可视化 iframe 继承宿主 CSP，外部脚本会被拦截；这类页面改成明确的
 * 错误提示，比只看到 "Chart is not defined" 更容易定位。
 */
export function findExternalVisualizationAssets(fragment: string): string[] {
  const value = String(fragment || '')
  const found: string[] = []
  const seen = new Set<string>()
  const check = (raw: string) => {
    const url = String(raw || '').trim()
    if (!url || /^(?:data:|blob:|#)/i.test(url)) return
    // 只关心真正会发起资源加载的 http(s) / 协议相对 / 相对路径；普通 <a href> 不在扫描范围。
    if (seen.has(url) || found.length >= 4) return
    seen.add(url)
    found.push(url)
  }
  const patterns = [
    /<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi,
    /<link\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi,
    /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi,
    /<(?:source|video|audio|iframe)\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi,
    /url\(\s*["']?([^)"']+)["']?\s*\)/gi,
    /@import\s+(?:url\()?\s*["']?([^)"';\s]+)/gi,
  ]
  for (const pattern of patterns) {
    let m: RegExpExecArray | null
    while ((m = pattern.exec(value))) check(m[1])
  }
  return found
}

export type VisualizationContentSegment =
  | { kind: 'markdown'; content: string }
  | { kind: 'visualization'; visualization: VisualizationMeta }

/** markdown 围栏代码块区间：其中的 marker 只是代码，不能当位置标记执行。 */
function fencedCodeRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  let offset = 0
  let open: { char: string; length: number; start: number } | null = null
  for (const line of text.split('\n')) {
    const start = offset
    const end = offset + line.length
    if (!open) {
      const m = line.match(/^[ \t]{0,3}(`{3,}|~{3,})(.*)$/)
      if (m) open = { char: m[1][0], length: m[1].length, start }
    } else {
      const m = line.match(/^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/)
      if (m && m[1][0] === open.char && m[1].length >= open.length) {
        ranges.push([open.start, end])
        open = null
      }
    }
    offset = end + 1
  }
  if (open) ranges.push([open.start, text.length])
  return ranges
}

function insideRanges(pos: number, ranges: Array<[number, number]>): boolean {
  for (const [from, to] of ranges) {
    if (pos >= from && pos < to) return true
  }
  return false
}

/** 只移除代码围栏之外的位置标记（用于流式中间正文渲染）。 */
export function stripVisualizationMarkers(text: string): string {
  const value = String(text ?? '')
  if (!value.includes('[[visualize:')) return value
  const ranges = fencedCodeRanges(value)
  let out = ''
  let last = 0
  const re = new RegExp(VISUALIZE_MARKER_RE.source, 'g')
  let m: RegExpExecArray | null
  while ((m = re.exec(value))) {
    if (insideRanges(m.index, ranges)) continue
    out += value.slice(last, m.index)
    last = re.lastIndex
  }
  return out + value.slice(last)
}

/**
 * 聊天正文 → 有序的 markdown / 可视化块。
 *
 * - 模型在最终回复里输出 `[[visualize:<id>]]` 时，卡片出现在标记所在位置；
 * - 没有标记的卡片默认放在正文开头（通常是工具完成后才开始写最终回答）；
 * - 代码围栏中的标记保持文本；重复/未知 id 的标记被隐藏，不暴露给用户。
 */
export function buildVisualizationContentSegments(
  text: string,
  visualizations?: readonly VisualizationMeta[] | null,
): VisualizationContentSegment[] {
  const value = String(text ?? '')
  const metas = (visualizations || []).slice().sort((a, b) => Number(a?.startedSeq || 0) - Number(b?.startedSeq || 0))
  if (!metas.length && !value.includes('[[visualize:')) {
    return value ? [{ kind: 'markdown', content: value }] : []
  }
  const ranges = fencedCodeRanges(value)
  const markerMatches: Array<{ index: number; end: number; id: string }> = []
  const re = new RegExp(VISUALIZE_MARKER_RE.source, 'g')
  let m: RegExpExecArray | null
  while ((m = re.exec(value))) {
    if (insideRanges(m.index, ranges)) continue
    markerMatches.push({ index: m.index, end: re.lastIndex, id: m[1] })
  }
  const byId = new Map<string, VisualizationMeta>()
  for (const meta of metas) if (meta?.id && !byId.has(meta.id)) byId.set(meta.id, meta)
  const referenced = new Set<string>()
  for (const marker of markerMatches) if (byId.has(marker.id)) referenced.add(marker.id)

  const segments: VisualizationContentSegment[] = []
  for (const meta of metas) {
    if (!meta?.id || referenced.has(meta.id)) continue
    segments.push({ kind: 'visualization', visualization: meta })
  }
  const pushMarkdown = (content: string) => {
    if (content.trim()) segments.push({ kind: 'markdown', content })
  }
  let cursor = 0
  const placed = new Set<string>()
  for (const marker of markerMatches) {
    if (marker.index > cursor) pushMarkdown(value.slice(cursor, marker.index))
    const meta = byId.get(marker.id)
    if (meta && !placed.has(meta.id)) {
      segments.push({ kind: 'visualization', visualization: meta })
      placed.add(meta.id)
    }
    cursor = marker.end
  }
  if (cursor < value.length) pushMarkdown(value.slice(cursor))
  return segments
}

/** 工具/提示词共用的一句话协议说明（中文，与现有内置工具提示风格一致）。 */
export const VISUALIZE_HINT =
  '   - visualize：把自包含 HTML 图表 / 仪表盘 / 交互式说明直接写入当前会话日志，并在聊天中内联渲染；不要写工作区文件或输出文件路径。需要图表、仪表盘或交互页面时使用；小图一次提交；超过约 6000 字符时分块：首次调用传 title、mode、html 且 done=false，之后用返回的 id 和 append=true 追加，最后 done=true。完成后工具结果会给出 marker（形如 [[visualize:<id>]]）：请在最终回复中把该 marker 单独放一行，放在希望图表出现的位置（不要放进代码块）；不写则图表默认显示在该轮回答开头。可视化本身已经是给用户看的完整内容：完成后不要再用文字逐条复述或总结其中已展示的内容；最终回复只需保留 marker，确有图中未包含的新信息时才用简短文字补充。HTML 必须完全自包含：CSS / JS / 数据 / 字体 / 图片全部内联，禁止任何外链、CDN、fetch / XHR / WebSocket；图表优先用内联 SVG / Canvas 绘制，不要依赖 Chart.js 等外部库。避免 100vh / position:fixed；用 --aikm-bg、--aikm-surface、--aikm-fg、--aikm-muted、--aikm-border、--aikm-accent、--aikm-radius 适配主题；单页上限 1 MiB。'
