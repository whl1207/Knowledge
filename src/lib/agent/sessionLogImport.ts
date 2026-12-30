/**
 * sessionLogImport.ts — 把 agent 会话事件投影成聊天消息（含工具步骤）
 *
 * 外部渠道（微信）导入首页时，只取 `user/message` / `assistant/message` 会丢掉
 * 工具调用、思考、轮次——导入出来的聊天只剩两句话。这里按 **turn** 聚合：
 * - 一个 turn 的工具调用 → `executionUnits`（与首页实时投影同形状）
 * - 工具结果、失败状态、参数都保留
 * - 正文取该 turn 的 assistant 文本，思考取 `assistant/reasoning`
 *
 * 纯函数，便于自测；不依赖 Vue / store。
 */

import { attachVisualizationsToChat, foldVisualizations, type VisualizationMeta } from '@/shared/visualization'

export interface ImportedToolUnit {
  id: string
  description: string
  args: unknown
  result?: unknown
  resultPreview?: string
  error?: string
  status: 'success' | 'error'
  startTime?: number
  endTime?: number
  stepType?: string
}

export interface ImportedChatMessage {
  role: 'user' | 'assistant'
  content: string
  timestamp: number
  reasoning?: string
  executionUnits?: ImportedToolUnit[]
  agentTurn?: number
  agentStep?: number
  /** 本轮耗时（折叠“已执行 N 步 · xs”需要；没有它首页不会折叠历史步骤） */
  executionTime?: number
  executionType?: 'skill'
  /** 重建会话时写入：产生这条消息的智能体会话 id，用于关联该会话的可视化元数据 */
  agentViewId?: string
  /** 从日志里恢复的可视化元数据（HTML 仍在日志中，由卡片按需读取） */
  visualizations?: VisualizationMeta[]
  streaming?: boolean
  isExecuting?: boolean
}

interface TurnBucket {
  turn?: number
  step?: number
  startedAt: number
  tools: ImportedToolUnit[]
  pending: Map<string, { id: string; name: string; args: unknown; startTime?: number; step?: number }>
  textParts: string[]
  reasoningParts: string[]
  lastTs: number
}

const clean = (text: unknown): string => (typeof text === 'string' ? text : '').trim()

/** 渠道提示拼在用户正文后：`你好\n\n[渠道：微信] ...` → `你好` */
export function stripChannelHint(text: string): string {
  return text.split(/\n{1,2}\[渠道：/)[0].trim()
}

const isNoise = (text: string): boolean =>
  /^Time sampled while preparing/i.test(text) ||
  /^Browser time zone for this request/i.test(text) ||
  /^\[渠道：/.test(text)

function pushAssistant(out: ImportedChatMessage[], bucket: TurnBucket, turnEndTs?: number): void {
  // 没有结果的工具调用：保留为失败步骤，避免“看到调用了但结果消失”
  for (const pending of bucket.pending.values()) {
    bucket.tools.push({
      id: pending.id,
      description: pending.name,
      args: pending.args,
      status: 'error',
      error: '工具调用没有返回结果',
      ...(pending.startTime !== undefined ? { startTime: pending.startTime } : {}),
    })
  }
  bucket.pending.clear()
  const content = bucket.textParts.join('\n\n').trim()
  const reasoning = bucket.reasoningParts.join('').trim()
  if (!content && !reasoning && bucket.tools.length === 0) return
  const elapsed = turnEndTs !== undefined ? Math.max(0, turnEndTs - bucket.startedAt) : 0
  out.push({
    role: 'assistant',
    content,
    timestamp: turnEndTs || bucket.lastTs || Date.now(),
    executionType: 'skill',
    ...(elapsed > 0 ? { executionTime: elapsed } : {}),
    ...(reasoning ? { reasoning } : {}),
    ...(bucket.tools.length ? { executionUnits: bucket.tools } : {}),
    ...(bucket.turn !== undefined ? { agentTurn: bucket.turn } : {}),
    ...(bucket.step !== undefined ? { agentStep: bucket.step } : {}),
  })
}

/**
 * 投影一个会话的全部事件。
 *
 * 顺序：用户消息按事件顺序；每个 turn 聚合成一条 assistant 消息，工具步骤挂在它上面。
 */
export function projectSessionEvents(events: readonly any[]): ImportedChatMessage[] {
  const out: ImportedChatMessage[] = []
  let bucket: TurnBucket | null = null
  let lastUserTs = 0

  const finishTurn = (ts?: number) => {
    if (!bucket) return
    pushAssistant(out, bucket, ts)
    bucket = null
  }

  for (const event of events || []) {
    if (!event || typeof event.type !== 'string') continue
    const ts = typeof event.ts === 'number' ? event.ts : Date.now()
    switch (event.type) {
      case 'user/message': {
        const content = stripChannelHint(clean(event.content))
        if (!content || isNoise(content)) break
        /*
         * 真实日志的顺序是 `turn/start → step/start → user/message → …`：
         * 用户消息在 turn 内，**不能**在这里收尾，否则当前 bucket 被清空，
         * 后面的 assistant/message / tool 事件全部丢掉（表现：导入只剩用户文字）。
         */
        out.push({ role: 'user', content, timestamp: ts })
        lastUserTs = ts
        break
      }
      case 'turn/start': {
        finishTurn(ts)
        bucket = {
          turn: typeof event.turn === 'number' ? event.turn : undefined,
          startedAt: ts,
          tools: [],
          pending: new Map(),
          textParts: [],
          reasoningParts: [],
          lastTs: ts,
        }
        break
      }
      case 'step/start': {
        if (bucket && typeof event.step === 'number') bucket.step = event.step
        if (bucket) bucket.lastTs = ts
        break
      }
      case 'tool/call': {
        if (!bucket) break
        const id = String(event.callId || `tool-${bucket.tools.length + bucket.pending.size}`)
        bucket.pending.set(id, {
          id,
          name: String(event.name || 'tool'),
          args: event.args,
          ...(typeof event.ts === 'number' ? { startTime: event.ts } : {}),
          ...(typeof event.step === 'number' ? { step: event.step } : {}),
        })
        bucket.lastTs = ts
        break
      }
      case 'tool/result': {
        if (!bucket) break
        const id = String(event.callId || '')
        const pending = bucket.pending.get(id)
        if (pending) bucket.pending.delete(id)
        bucket.tools.push({
          id: id || pending?.id || `tool-${bucket.tools.length}`,
          description: pending?.name || String(event.name || 'tool'),
          args: pending?.args,
          ...(event.ok === false
            ? { status: 'error' as const, error: clean(event.error) || '工具执行失败' }
            : { status: 'success' as const, result: event.value }),
          ...(pending?.startTime !== undefined ? { startTime: pending.startTime } : {}),
          endTime: ts,
        })
        bucket.lastTs = ts
        break
      }
      case 'assistant/message': {
        if (!bucket) break
        const text = clean(event.content)
        if (text) bucket.textParts.push(text)
        // agent 循环把思考放在 assistant/message.reasoning 里（不是单独的事件）；
        // 只读 assistant/reasoning 会让导入 / 重建后的消息丢掉思考内容。
        const thought = clean((event as any).reasoning)
        if (thought) bucket.reasoningParts.push(thought)
        if (typeof event.step === 'number') bucket.step = event.step
        bucket.lastTs = ts
        break
      }
      case 'assistant/reasoning': {
        if (!bucket) break
        const text = clean(event.content)
        if (text) bucket.reasoningParts.push(text)
        bucket.lastTs = ts
        break
      }
      case 'turn/end': {
        finishTurn(ts)
        break
      }
      default:
        break
    }
  }
  finishTurn(lastUserTs || undefined)
  return out
}

// ---------------------------------------------------------------------------
// 基于聊天日志重建会话
// ---------------------------------------------------------------------------

/** agent 会话事件；聊天投影事件（meta / patch / msg）不属于这里。 */
const REBUILD_AGENT_EVENT_TYPES = new Set([
  'session/start',
  'turn/start',
  'turn/end',
  'step/start',
  'user/message',
  'assistant/message',
  'assistant/reasoning',
  'tool/call',
  'tool/result',
])

/**
 * 不应出现在聊天界面里的「用户消息」：时间读数、宿主注入上下文、目标自动轮、
 * 计划评审的内部提示。seed 由调用方单独处理（它们代表历史对话）。
 */
const HIDDEN_REBUILD_USER_SOURCES = new Set([
  'time-context',
  'inject',
  'goal',
  'plan-review',
  'seed',
])

function rebuildTs(value: unknown, fallback = Date.now()): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

/** 一个会话的 seedHistory：上次会话结束时的聊天记录快照，按原顺序还原。 */
function projectSeedMessages(events: readonly any[]): ImportedChatMessage[] {
  const out: ImportedChatMessage[] = []
  for (const event of events) {
    if (!event || event.source !== 'seed') continue
    const timestamp = rebuildTs(event.ts)
    if (event.type === 'user/message') {
      const content = stripChannelHint(clean(event.content))
      if (!content || isNoise(content)) continue
      out.push({ role: 'user', content, timestamp })
      continue
    }
    if (event.type === 'assistant/message') {
      const content = clean(event.content)
      const reasoning = clean((event as any).reasoning)
      if (!content && !reasoning) continue
      out.push({
        role: 'assistant',
        content,
        timestamp,
        executionType: 'skill',
        streaming: false,
        isExecuting: false,
        ...(reasoning ? { reasoning } : {}),
      })
    }
  }
  return out
}

/** 一个会话自己新产生的轮次（seed 之后）：按 turn 聚合工具步骤 / 思考 / 正文。 */
function projectOwnTurnMessages(sessionId: string, events: readonly any[]): ImportedChatMessage[] {
  const ownEvents: any[] = []
  for (const event of events) {
    if (!event || typeof event.type !== 'string') continue
    if (event.source === 'seed') continue
    switch (event.type) {
      case 'user/message': {
        if (event.synthetic) break
        const source = String(event.source || '')
        if (HIDDEN_REBUILD_USER_SOURCES.has(source)) break
        const content = stripChannelHint(clean(event.content))
        if (!content || isNoise(content) || content.startsWith('<injected_context>')) break
        ownEvents.push({ ...event, content })
        break
      }
      case 'assistant/message':
      case 'assistant/reasoning':
      case 'tool/call':
      case 'tool/result':
      case 'turn/start':
      case 'turn/end':
      case 'step/start':
        ownEvents.push(event)
        break
      default:
        break
    }
  }
  const messages = projectSessionEvents(ownEvents as any[])
  for (const message of messages) {
    if (message.role !== 'assistant') continue
    message.agentViewId = sessionId
    message.streaming = false
    message.isExecuting = false
    message.executionType = 'skill'
  }
  return messages
}

/**
 * 把日志里的可视化元数据挂回重建后的助手消息。
 * 先走与实时投影相同的「会话 + turn」匹配（因此能保留原轮次的工具步骤版本）；
 * 找不到时再按正文 marker、同会话、时间先后兜底，尽量不丢图。
 */
function attachRebuiltVisualizations(
  messages: ImportedChatMessage[],
  events: readonly any[],
): ImportedChatMessage[] {
  const vizEvents = (events || []).filter((event: any) => event && event.type === 'visualization/write')
  if (!vizEvents.length || !messages.length) return messages
  let out = messages
  try {
    const attached = attachVisualizationsToChat({ messages: out.map((message) => ({ ...message })) }, vizEvents)
    if (Array.isArray(attached?.messages)) out = attached.messages as ImportedChatMessage[]
  } catch {
    // 继续走下面的 marker 兜底
  }
  const placed = new Set<string>()
  for (const message of out) {
    for (const viz of (message.visualizations || [])) {
      placed.add(`${String(viz?.sessionId || '')}\u0000${String(viz?.id || '')}`)
    }
  }
  let metas: VisualizationMeta[] = []
  try { metas = foldVisualizations(vizEvents, { includeHtml: false }) } catch { metas = [] }
  for (const meta of metas) {
    const key = `${String(meta.sessionId || '')}\u0000${String(meta.id || '')}`
    if (placed.has(key)) continue
    let index = out.findIndex((message) =>
      message.role === 'assistant' && String(message.content || '').includes(`[[visualize:${meta.id}]]`))
    if (index < 0 && meta.sessionId) {
      for (let i = out.length - 1; i >= 0; i -= 1) {
        const message = out[i]
        if (message.role === 'assistant' && String(message.agentViewId || '') === meta.sessionId) {
          index = i
          break
        }
      }
    }
    if (index < 0) {
      const at = Number(meta.updatedAt) || 0
      for (let i = out.length - 1; i >= 0; i -= 1) {
        if (out[i].role === 'assistant' && (!at || Number(out[i].timestamp || 0) <= at)) {
          index = i
          break
        }
      }
    }
    if (index < 0) {
      for (let i = out.length - 1; i >= 0; i -= 1) {
        if (out[i].role === 'assistant') { index = i; break }
      }
    }
    if (index < 0) continue
    const existing = Array.isArray((out[index] as any).visualizations)
      ? [...(out[index] as any).visualizations]
      : []
    if (existing.some((viz: any) =>
      String(viz?.id || '') === meta.id && String(viz?.sessionId || '') === meta.sessionId)) {
      placed.add(key)
      continue
    }
    existing.push(meta)
    existing.sort((a: any, b: any) => Number(a?.startedSeq || 0) - Number(b?.startedSeq || 0))
    out[index] = { ...out[index], visualizations: existing } as ImportedChatMessage
    placed.add(key)
  }
  return out
}

/**
 * 根据一份聊天日志（chats/<id>/session.jsonl 的全部事件）重建聊天消息。
 *
 * 日志会随聊天持续追加，每次 reset / 换模型 / 删除消息后重新开会话时，新会话的
 * `source='seed'` 事件里带的是当时的聊天快照。为了尽量恢复「界面删掉但日志里还在」
 * 的内容，且不把重复的 seed 快照当新消息：
 *  - 以最早一个有内容的会话为基线，保留它的 seed 历史 + 自己产生的轮次；
 *  - 之后的会话只追加自己新产生的轮次（seed 只是既有历史的子集，跳过避免重复）。
 * 这样即使某次删除后的新会话 seed 已经不含被删消息，基线里的旧轮次仍然会恢复出来。
 *
 * 旧日志只读不改；重建后的消息不携带运行态（isExecuting / streaming），下一次发送
 * 会以这些消息重新建立智能体会话。
 */
export function rebuildChatFromEvents(events: readonly any[]): ImportedChatMessage[] {
  const bySession = new Map<string, any[]>()
  const order: string[] = []
  for (const event of events || []) {
    if (!event || typeof event.type !== 'string') continue
    if (!REBUILD_AGENT_EVENT_TYPES.has(event.type)) continue
    const sid = String(event.sessionId || '').trim()
    if (!sid) continue
    let list = bySession.get(sid)
    if (!list) {
      list = []
      bySession.set(sid, list)
      order.push(sid)
    }
    list.push(event)
  }

  let accumulated: ImportedChatMessage[] = []
  let started = false
  for (const sid of order) {
    const sessionEvents = bySession.get(sid) || []
    const seeds = projectSeedMessages(sessionEvents)
    const own = projectOwnTurnMessages(sid, sessionEvents)
    if (!started) {
      const full = [...seeds, ...own]
      if (!full.length) continue
      accumulated = full
      started = true
    } else if (own.length) {
      accumulated = [...accumulated, ...own]
    }
  }
  return attachRebuiltVisualizations(accumulated, events)
}

interface RebuiltUiRecord {
  order: number
  seq: number
  message: any
  deleted: boolean
  compacted: boolean
  removedBySnapshot: boolean
}

/** 基于聊天投影事件（t:meta/patch/msg、chat/*）重放，记录所有出现过的消息（含被 delete 的）。 */
function replayChatUiHistory(events: readonly any[]): {
  records: RebuiltUiRecord[]
  restored: number
  hasHistory: boolean
} {
  const records: RebuiltUiRecord[] = []
  let visible: RebuiltUiRecord[] = []
  let order = 0
  let hasHistory = false
  const createRecord = (message: any, seq: number): RebuiltUiRecord => {
    const record: RebuiltUiRecord = {
      order: order++,
      seq,
      message,
      deleted: false,
      compacted: false,
      removedBySnapshot: false,
    }
    records.push(record)
    return record
  }
  for (const event of events || []) {
    if (!event || typeof event !== 'object') continue
    const type = String(event.type || '')
    const t = String(event.t || '')
    const seq = Number(event.seq) || 0
    if (type === 'chat/start' || t === 'meta' || t === 'snapshot') {
      const snapshot = event.chat
      // 当前 chat-store 的 meta 只含元数据（没有 messages）；只有快照明确带 messages
      // 才把它当作新的消息基线，避免把一次纯元数据 patch 误当成清空。
      if (!snapshot || !Array.isArray(snapshot.messages)) continue
      if (records.length) {
        for (const record of visible) {
          if (!record.deleted) record.removedBySnapshot = true
        }
        visible = []
      }
      for (const message of snapshot.messages) {
        if (message && typeof message === 'object') visible.push(createRecord(message, seq))
      }
      if (visible.length) hasHistory = true
      continue
    }
    if (type === 'chat/message' || t === 'msg') {
      const op = String(type === 'chat/message' ? event.op : event.op || '')
      const index = Number(type === 'chat/message' ? event.index : event.i)
      const message = type === 'chat/message' ? event.message : event.m
      if (op === 'append') {
        if (!message || typeof message !== 'object') continue
        visible.push(createRecord(message, seq))
        hasHistory = true
      } else if (op === 'replace') {
        if (!Number.isInteger(index) || index < 0 || index >= visible.length) continue
        if (!message || typeof message !== 'object') continue
        visible[index].message = message
        visible[index].seq = seq || visible[index].seq
        hasHistory = true
      } else if (op === 'delete') {
        if (!Number.isInteger(index) || index < 0 || index >= visible.length) continue
        const [record] = visible.splice(index, 1)
        if (record) {
          record.deleted = true
          hasHistory = true
        }
      }
      continue
    }
    if ((t === 'compaction' || t === 'compaction/summary') && visible.length) {
      // 旧聊天日志可能用这个事件把区间合成摘要（与 sessionLog.projectChat 同口径）。
      // 被合并的原消息不算「用户删除」，不出现在恢复结果里。
      const fromSeq = Number(event.fromSeq) || 0
      const toSeq = Number(event.toSeq) || 0
      let from = fromSeq > 0 ? visible.findIndex((record) => record.seq >= fromSeq) : Math.max(0, Number(event.from) || 0)
      if (from < 0) from = Math.max(0, Number(event.from) || 0)
      let to = toSeq > 0 ? -1 : Math.min(visible.length - 1, Number(event.to) || 0)
      if (toSeq > 0) {
        for (let i = visible.length - 1; i >= 0; i -= 1) {
          if (visible[i].seq <= toSeq) { to = i; break }
        }
      }
      if (to < from) to = from
      if (from >= 0 && from < visible.length) {
        const removed = visible.splice(from, to - from + 1)
        for (const record of removed) {
          if (!record.deleted) record.compacted = true
        }
        const summary = {
          role: 'assistant',
          content: String(event.summary || ''),
          timestamp: Number(event.ts) || Date.now(),
          compacted: true,
        }
        visible.splice(from, 0, createRecord(summary, seq))
        hasHistory = true
      }
    }
  }
  const included = records
    .filter((record) => !record.compacted && !record.removedBySnapshot && (record.deleted || visible.includes(record)))
    .sort((a, b) => a.order - b.order)
  return {
    records: included,
    restored: included.filter((record) => record.deleted).length,
    hasHistory,
  }
}

/** 重建后的消息统一当作已结束的历史：不保留运行态 / 转圈步骤。 */
function finalizeRebuiltUiMessage(message: any, zh: boolean): ImportedChatMessage {
  const copy: any = { ...message }
  if (copy.role === 'assistant') {
    copy.isExecuting = false
    copy.streaming = false
    if (copy.stopping !== undefined) copy.stopping = false
    if (Array.isArray(copy.executionUnits)) {
      copy.executionUnits = copy.executionUnits.map((unit: any) => {
        if (!unit || unit.status !== 'running') return unit
        return { ...unit, status: 'error', error: unit.error || (zh ? '任务已中断' : 'Task interrupted') }
      })
    }
  }
  return copy as ImportedChatMessage
}

export interface RebuiltChatResult {
  messages: ImportedChatMessage[]
  /** 从日志里恢复出来的、已被界面删除的消息数量 */
  restored: number
  source: 'chat-events' | 'agent-events' | 'none'
}

/**
 * 「基于日志重建会话」总入口：优先按聊天自己的投影事件重建。
 *
 * 聊天日志的 msg 事件完整保存了界面的 append / replace / delete 历史；重建时保留
 * 每条被删除消息删除前的最终内容，再按最初出现顺序把「当前消息 + 已删除消息」合并，
 * 所以能准确把界面删掉的尝试/回答恢复回来，且不会像重新拼接 agent 事件那样把
 * 重试轮次误当成重复的新对话。没有聊天事件日志时（旧会话/MCP 日志），才回退到
 * 上面的 agent 事件重建。
 */
export function rebuildChatHistoryFromEvents(
  events: readonly any[],
  opts: { zh?: boolean } = {},
): RebuiltChatResult {
  const zh = opts.zh !== false
  const ui = replayChatUiHistory(events)
  if (ui.hasHistory && ui.records.length) {
    const messages = attachRebuiltVisualizations(
      ui.records.map((record) => finalizeRebuiltUiMessage(record.message, zh)),
      events,
    )
    if (messages.length) return { messages, restored: ui.restored, source: 'chat-events' }
  }
  const fallback = rebuildChatFromEvents(events)
  return {
    messages: fallback,
    restored: 0,
    source: fallback.length ? 'agent-events' : 'none',
  }
}
