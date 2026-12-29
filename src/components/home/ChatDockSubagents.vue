<template>
  <div class="sa-panel">
    <div class="sa-head">
      <div class="sa-title">
        <i class="fa fa-sitemap"></i>
        <span>{{ zh ? '子智能体' : 'Subagents' }}</span>
        <span class="sa-count">{{ snapshot?.running || 0 }}/{{ snapshot?.total || 0 }}</span>
      </div>
      <button class="sa-icon-btn" :title="zh ? '刷新' : 'Refresh'" :disabled="loading" @click="load">
        <i class="fa fa-refresh" :class="{ 'fa-spin': loading }"></i>
      </button>
    </div>

    <div v-if="!agentId" class="sa-empty">
      <i class="fa fa-sitemap"></i>
      <span>{{ zh ? '当前会话还没有智能体会话，先运行智能体再查看子智能体。' : 'No agent session yet — run the agent to see its subagents.' }}</span>
    </div>
    <div v-else-if="error" class="sa-error">
      <i class="fa fa-exclamation-circle"></i>
      <span>{{ error }}</span>
      <button class="sa-text-btn" @click="load">{{ zh ? '重试' : 'Retry' }}</button>
    </div>
    <div v-else-if="!rows.length" class="sa-empty">
      <i class="fa fa-sitemap"></i>
      <span>{{ zh ? '还没有子智能体。智能体调用 run_subagent 后会出现在这里。' : 'No subagents yet. They appear after the parent calls run_subagent.' }}</span>
    </div>

    <div v-else class="sa-tree">
      <div
        v-for="row in rows"
        :key="row.id"
        class="sa-row"
        :class="{ selected: row.id === selectedId, running: row.status === 'running' }"
        :style="{ paddingLeft: (8 + row.depth * 14) + 'px' }"
        @click="select(row)"
      >
        <button
          v-if="row.children.length"
          class="sa-disclosure"
          :title="expanded.has(row.id) ? (zh ? '收起' : 'Collapse') : (zh ? '展开' : 'Expand')"
          @click.stop="toggle(row.id)"
        >
          <i class="fa" :class="expanded.has(row.id) ? 'fa-caret-down' : 'fa-caret-right'"></i>
        </button>
        <span v-else class="sa-disclosure sa-disclosure-empty"></span>
        <span class="sa-status" :class="'is-' + row.status">
          <i v-if="row.status === 'running'" class="fa fa-spinner fa-spin"></i>
          <i v-else-if="row.status === 'error'" class="fa fa-times-circle"></i>
          <i v-else-if="row.status === 'completed'" class="fa fa-check-circle"></i>
          <i v-else class="fa fa-circle"></i>
        </span>
        <span class="sa-row-main">
          <span class="sa-row-title">{{ row.name || row.label }}</span>
          <span class="sa-row-sub">
            {{ statusLabel(row.status) }} · {{ fmtDuration(row.durationMs) }}
            <template v-if="(row.promptTokens || 0) + (row.completionTokens || 0) > 0">
              · {{ fmtTokens((row.promptTokens || 0) + (row.completionTokens || 0)) }} tok
            </template>
          </span>
        </span>
        <span v-if="row.children.length" class="sa-child-count">{{ row.children.length }}</span>
      </div>
    </div>

    <div v-if="selected" class="sa-detail">
      <div class="sa-detail-head">
        <span class="sa-detail-title">{{ selected.name || selected.label }}</span>
        <span class="sa-detail-id">{{ selected.id }}</span>
        <span v-if="liveRunning" class="sa-live-badge"><i class="fa fa-circle"></i>{{ zh ? '实时' : 'Live' }}</span>
      </div>

      <div ref="convRef" class="sa-conversation scoll" @scroll="onConversationScroll">
        <template v-for="(m, i) in historyMessages" :key="'h' + i">
          <div class="sa-msg" :class="'is-' + m.role">
            <span class="sa-msg-role">{{ roleLabel(m.role) }}</span>
            <details v-if="m.reasoning" class="sa-thought">
              <summary>{{ zh ? '思考' : 'Reasoning' }}</summary>
              <pre>{{ m.reasoning }}</pre>
            </details>
            <pre v-if="m.content" class="sa-msg-text">{{ m.content }}</pre>
            <div v-if="m.executionUnits?.length" class="sa-units">
              <details
                v-for="(u, ui) in m.executionUnits"
                :key="u.id || ui"
                class="sa-unit"
                :class="'is-' + (u.status || 'success')"
              >
                <summary>
                  <i class="fa" :class="unitIcon(u)"></i>
                  <span class="sa-unit-name">{{ u.description || u.stepType || 'tool' }}</span>
                  <span v-if="u.args !== undefined" class="sa-unit-hint">{{ shortText(u.args, 38) }}</span>
                </summary>
                <div v-if="u.args !== undefined" class="sa-unit-section">
                  <span>{{ zh ? '参数' : 'Arguments' }}</span>
                  <pre>{{ pretty(u.args) }}</pre>
                </div>
                <div v-if="u.result !== undefined && u.result !== ''" class="sa-unit-section">
                  <span>{{ zh ? '结果' : 'Result' }}</span>
                  <pre>{{ pretty(u.result) }}</pre>
                </div>
                <div v-if="u.error" class="sa-unit-section is-error">
                  <span>{{ zh ? '错误' : 'Error' }}</span>
                  <pre>{{ u.error }}</pre>
                </div>
              </details>
            </div>
          </div>
        </template>

        <div v-if="hasLive" class="sa-msg is-assistant sa-live-msg">
          <span class="sa-msg-role">
            {{ zh ? '子智能体' : 'Subagent' }}
            <i v-if="liveRunning" class="fa fa-spinner fa-spin"></i>
          </span>
          <template v-for="u in liveUnits" :key="'l' + u.id">
            <pre v-if="u.kind === 'content'" class="sa-msg-text">{{ u.text }}</pre>
            <details
              v-else
              class="sa-thought sa-live-unit"
              :class="'is-' + u.status"
              :open="u.kind === 'tool' && u.status === 'running'"
            >
              <summary>
                <i v-if="u.kind === 'tool'" class="fa" :class="unitIcon(u)"></i>
                <span>{{ u.kind === 'reasoning' ? (zh ? '思考' : 'Reasoning') : (u.description || 'tool') }}</span>
                <span v-if="u.kind === 'tool' && u.args !== undefined" class="sa-unit-hint">{{ shortText(u.args, 34) }}</span>
              </summary>
              <div v-if="u.kind === 'reasoning'" class="sa-unit-section">
                <pre>{{ u.text }}</pre>
              </div>
              <template v-else>
                <div v-if="u.args !== undefined" class="sa-unit-section">
                  <span>{{ zh ? '参数' : 'Arguments' }}</span>
                  <pre>{{ pretty(u.args) }}</pre>
                </div>
                <div v-if="u.result !== undefined && u.result !== ''" class="sa-unit-section">
                  <span>{{ zh ? '结果' : 'Result' }}</span>
                  <pre>{{ pretty(u.result) }}</pre>
                </div>
                <div v-if="u.error" class="sa-unit-section is-error">
                  <span>{{ zh ? '错误' : 'Error' }}</span>
                  <pre>{{ u.error }}</pre>
                </div>
              </template>
            </details>
          </template>
          <div v-if="liveRunning && !liveUnits.length" class="sa-inline-hint">
            {{ zh ? '等待子智能体输出…' : 'Waiting for subagent output…' }}
          </div>
        </div>

        <div v-if="!historyMessages.length && !hasLive" class="sa-output">
          {{ selected.lastOutput || (zh ? '（暂无产出）' : '(no output yet)') }}
        </div>
      </div>

      <div v-if="!selected.resumable" class="sa-history-hint">
        <i class="fa fa-history"></i>
        {{ zh ? '历史子智能体（只读）：进程重启后仍保留目录与产出，但不能继续对话。' : 'Historical subagent (read-only): the catalog and output survive restarts, but it cannot be continued.' }}
      </div>
      <template v-else>
        <textarea
          v-model="draft"
          class="sa-input"
          rows="2"
          :placeholder="selected.status === 'running'
            ? (zh ? '发送消息，将在它下一步生效…' : 'Send a message for its next step…')
            : (zh ? '继续追问这个子智能体…' : 'Continue this subagent…')"
          @keydown.ctrl.enter.prevent="send"
          @keydown.meta.enter.prevent="send"
        ></textarea>
        <div class="sa-actions">
          <span v-if="sendNotice" class="sa-notice" :class="sendNoticeKind">{{ sendNotice }}</span>
          <span class="sa-actions-spacer"></span>
          <button class="sa-btn primary" :disabled="busy || !draft.trim()" @click="send">
            <i class="fa" :class="busy ? 'fa-spinner fa-spin' : 'fa-paper-plane'"></i>
            {{ busy ? (zh ? '发送中…' : 'Sending…') : (zh ? '发送' : 'Send') }}
          </button>
          <button v-if="selected.status === 'running' || liveRunning" class="sa-btn" :disabled="busy" @click="stop">
            <i class="fa fa-stop"></i>{{ zh ? '停止' : 'Stop' }}
          </button>
          <button class="sa-btn" :disabled="busy" @click="close">
            <i class="fa fa-times"></i>{{ zh ? '关闭' : 'Close' }}
          </button>
        </div>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { agentBridge, type AgentSessionView } from '@/platform/agentBridge'
import type { SubagentCatalogEntry, SubagentCatalogSnapshot, SubagentTranscriptMessage } from '@/shared/subagentCatalog'

const props = defineProps<{
  agentId?: string
  runtime?: { provider?: string; config?: any; llmConfig?: any; mcpServerConfigs?: any[] }
  zh?: boolean
}>()
const zh = computed(() => props.zh !== false)
const snapshot = ref<SubagentCatalogSnapshot | null>(null)
const loading = ref(false)
const error = ref('')
const selectedId = ref('')
const expanded = ref(new Set<string>())
const draft = ref('')
const busy = ref(false)
const transcript = ref<SubagentTranscriptMessage[]>([])
const sendNotice = ref('')
const sendNoticeKind = ref<'ok' | 'warn'>('ok')
const convRef = ref<HTMLElement | null>(null)
/** 非响应式的 AgentBridge view 通过这个 tick 触发 computed 重新读取。 */
const liveTick = ref(0)
let timer: ReturnType<typeof setInterval> | null = null
let offEvents: (() => void) | null = null
let offBridge: (() => void) | null = null
let followConversation = true

interface DisplayUnit {
  id: string
  kind: 'reasoning' | 'content' | 'tool'
  status: string
  description?: string
  text?: string
  args?: unknown
  result?: unknown
  error?: string
}

const selected = computed(() => {
  const find = (list: SubagentCatalogEntry[]): SubagentCatalogEntry | null => {
    for (const e of list) {
      if (e.id === selectedId.value) return e
      const child = find(e.children)
      if (child) return child
    }
    return null
  }
  return find(snapshot.value?.entries || [])
})

const rows = computed(() => {
  const out: Array<SubagentCatalogEntry & { depth: number }> = []
  const walk = (list: SubagentCatalogEntry[], depth: number) => {
    for (const e of list) {
      out.push({ ...e, depth })
      if (e.children.length && expanded.value.has(e.id)) walk(e.children, depth + 1)
    }
  }
  walk(snapshot.value?.entries || [], 0)
  return out
})

/** 选中子会话的实时 AgentBridge view（事件驱动，不再等目录轮询）。 */
const liveView = computed<AgentSessionView | null>(() => {
  liveTick.value
  const id = selectedId.value
  return id ? (agentBridge.get(id) || null) : null
})
const liveRunning = computed(() => {
  const s = liveView.value?.status
  return s === 'running' || s === 'stopping'
})

/** 将 AgentBridge 的 step/toolCalls 映射成与历史 executionUnits 一致的展示形状。 */
const liveUnits = computed<DisplayUnit[]>(() => {
  liveTick.value
  const view = liveView.value
  if (!view) return []
  const out: DisplayUnit[] = []
  for (const step of view.steps || []) {
    if (step.reasoning) {
      out.push({
        id: `reasoning-${step.turn}-${step.step}`,
        kind: 'reasoning',
        status: step.endTime ? 'success' : 'running',
        text: step.reasoning,
      })
    }
    const content = String(step.stream || step.content || '').trim()
    if (content) {
      out.push({
        id: `content-${step.turn}-${step.step}`,
        kind: 'content',
        status: step.endTime ? 'success' : 'running',
        text: step.stream || step.content,
      })
    }
    for (const tc of step.toolCalls || []) {
      out.push({
        id: tc.callId || `${step.turn}-${step.step}-${tc.name}`,
        kind: 'tool',
        status: tc.status || 'running',
        description: tc.name,
        args: tc.args,
        result: tc.result,
        error: tc.error,
      })
    }
  }
  return out
})
const hasLive = computed(() => !!liveView.value && (liveUnits.value.length > 0 || liveRunning.value))

/** 历史 message 列表；当前/最近一轮交给实时 view，避免与实时时间线重复。 */
const historyMessages = computed<SubagentTranscriptMessage[]>(() => {
  const view = liveView.value
  if (!hasLive.value || !view || !Number(view.turn)) return transcript.value || []
  const turn = Number(view.turn)
  return (transcript.value || []).filter((m) => m.role !== 'assistant' || Number(m.agentTurn) !== turn)
})

const fmtDuration = (ms: number): string => {
  const s = Math.max(0, Math.round(Number(ms) || 0) / 1000)
  if (s < 60) return `${Math.round(s)}s`
  const m = Math.floor(s / 60)
  return `${m}m${Math.floor(s % 60)}s`
}
const fmtTokens = (n: number): string => {
  const v = Math.max(0, Math.round(Number(n) || 0))
  return v >= 10000 ? `${(v / 1000).toFixed(1)}k` : String(v)
}
const statusLabel = (status: string): string => {
  if (status === 'running') return zh.value ? '运行中' : 'Running'
  if (status === 'error') return zh.value ? '失败' : 'Error'
  if (status === 'completed') return zh.value ? '已完成' : 'Completed'
  if (status === 'cancelled') return zh.value ? '已取消' : 'Cancelled'
  return zh.value ? '空闲' : 'Idle'
}
const roleLabel = (role: string): string => {
  if (role === 'user') return zh.value ? '用户' : 'User'
  if (role === 'assistant') return zh.value ? '子智能体' : 'Subagent'
  return role
}
const unitIcon = (u: { stepType?: string; status?: string }): string => {
  if (u.status === 'running') return 'fa-spinner fa-spin'
  if (u.status === 'error' || u.status === 'cancelled') return 'fa-times-circle'
  return 'fa-check-circle'
}
const shortText = (value: unknown, max: number): string => {
  const s = typeof value === 'string' ? value : (() => { try { return JSON.stringify(value) } catch { return String(value) } })()
  return s.length > max ? s.slice(0, max) + '…' : s
}
const pretty = (value: unknown): string => {
  let s = ''
  if (typeof value === 'string') s = value
  else {
    try { s = JSON.stringify(value, null, 2) } catch { s = String(value) }
  }
  return s.length > 6000 ? s.slice(0, 6000) + '\n…' : s
}

const scrollConversationToBottom = () => {
  nextTick(() => {
    const el = convRef.value
    if (el) el.scrollTop = el.scrollHeight
  })
}
const onConversationScroll = () => {
  const el = convRef.value
  if (!el) return
  followConversation = el.scrollHeight - el.scrollTop - el.clientHeight < 80
}

const load = async () => {
  const id = String(props.agentId || '')
  if (!id) { snapshot.value = null; return }
  if (loading.value) return
  loading.value = true
  try {
    const next = await agentBridge.subagents(id)
    snapshot.value = next
    error.value = ''
    if (next.total && !expanded.value.size) {
      for (const e of next.entries) expanded.value.add(e.id)
      expanded.value = new Set(expanded.value)
    }
  } catch (e: any) {
    error.value = e?.message || String(e)
  } finally {
    loading.value = false
  }
}

const loadTranscript = async (id: string) => {
  if (!id) return
  try {
    const next = await agentBridge.subagentTranscript(id)
    if (selectedId.value === id) transcript.value = next || []
  } catch { /* 会话已释放时退回最近产出 / 实时 view */ }
}

const toggle = (id: string) => {
  const next = new Set(expanded.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expanded.value = next
}

const select = (row: SubagentCatalogEntry) => {
  if (selectedId.value === row.id) return
  selectedId.value = row.id
}

const bindLive = (id: string) => {
  offBridge?.()
  offBridge = null
  if (!id) return
  // on() 会确保 AgentBridge 订阅 agent:event；子代理在主进程创建后，事件也会投影成 view。
  offBridge = agentBridge.on((v) => {
    if (v.id !== selectedId.value) return
    liveTick.value += 1
    if (followConversation) scrollConversationToBottom()
  })
}

watch(selectedId, (id) => {
  draft.value = ''
  sendNotice.value = ''
  transcript.value = []
  liveTick.value += 1
  followConversation = true
  bindLive(id)
  if (id) void loadTranscript(id)
  scrollConversationToBottom()
})

const send = async () => {
  const target = selected.value
  const text = draft.value.trim()
  if (!target || !text || busy.value) return
  busy.value = true
  sendNotice.value = ''
  try {
    const parentId = String(props.agentId || '')
    const r = await agentBridge.resumeSubagent(parentId, target.id, text, { runtime: props.runtime, wait: false })
    if (r?.ok === false) throw new Error(typeof r.error === 'string' ? r.error : 'send failed')
    const value = r?.value || {}
    sendNoticeKind.value = 'ok'
    sendNotice.value = value.kind === 'steered'
      ? (zh.value ? '已插入到子智能体的下一步' : 'Queued for the subagent’s next step')
      : (zh.value ? '已发送，子智能体正在处理' : 'Sent — the subagent is working on it')
    transcript.value = [...transcript.value, { role: 'user', content: text, timestamp: Date.now() }]
    draft.value = ''
    liveTick.value += 1
    void load()
    if (followConversation) scrollConversationToBottom()
  } catch (e: any) {
    sendNoticeKind.value = 'warn'
    sendNotice.value = e?.message || String(e)
  } finally {
    busy.value = false
  }
}
const stop = async () => {
  if (!selected.value || busy.value) return
  busy.value = true
  try {
    await agentBridge.cancel(selected.value.id, 'user')
    sendNoticeKind.value = 'ok'
    sendNotice.value = zh.value ? '已请求停止当前轮' : 'Stop requested for the current turn'
    liveTick.value += 1
    await load()
  } catch (e: any) {
    sendNoticeKind.value = 'warn'
    sendNotice.value = e?.message || String(e)
  } finally {
    busy.value = false
  }
}
const close = async () => {
  if (!selected.value || busy.value) return
  busy.value = true
  try {
    const r = await agentBridge.closeSubagent(String(props.agentId || ''), selected.value.id)
    if (r?.ok === false) throw new Error(r.error || 'close failed')
    selectedId.value = ''
    await load()
  } catch (e: any) {
    sendNoticeKind.value = 'warn'
    sendNotice.value = e?.message || String(e)
  } finally {
    busy.value = false
  }
}

onMounted(() => {
  void load()
  timer = setInterval(() => { void load() }, 10000)
  try {
    offEvents = agentBridge.onAgentEvent((ev: any) => {
      if (ev?.type === 'agent/subagent' && String(ev?.payload?.parentId || '') === String(props.agentId || '')) void load()
      const id = String(ev?.agentId || '')
      if (!id || id !== selectedId.value) return
      liveTick.value += 1
      if (ev?.type === 'agent/turn-end' || ev?.type === 'turn/end') {
        setTimeout(() => { if (selectedId.value === id) void loadTranscript(id) }, 120)
      }
    })
  } catch { offEvents = null }
})
onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
  timer = null
  if (offEvents) { offEvents(); offEvents = null }
  offBridge?.()
  offBridge = null
})
watch(() => props.agentId, () => { selectedId.value = ''; snapshot.value = null; void load() })
</script>

<style scoped>
.sa-panel { display: flex; flex-direction: column; height: 100%; min-height: 0; overflow: hidden; }
.sa-head { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; padding: 7px 9px; border-bottom: 1px solid var(--borderColor); }
.sa-title { display: flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600; }
.sa-title > i { color: var(--fontActiveColor); }
.sa-count { font-size: 10px; font-weight: 400; opacity: .55; }
.sa-icon-btn { width: 22px; height: 22px; padding: 0; border: 0; background: transparent; color: var(--fontColor); cursor: pointer; border-radius: 4px; }
.sa-icon-btn:hover { background: var(--hoverColor, rgba(128,128,128,.12)); }
.sa-empty, .sa-error { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; padding: 24px 18px; text-align: center; font-size: 11px; line-height: 1.6; opacity: .62; }
.sa-empty > i, .sa-error > i { font-size: 22px; opacity: .55; }
.sa-error { color: #f56c6c; }
.sa-text-btn { border: 0; background: transparent; color: var(--fontActiveColor); cursor: pointer; font-size: 11px; }
.sa-tree { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 3px 0; }
.sa-row { display: flex; align-items: center; gap: 6px; min-height: 30px; padding-right: 8px; cursor: pointer; border-left: 2px solid transparent; }
.sa-row:hover { background: color-mix(in srgb, var(--fontActiveColor) 7%, transparent); }
.sa-row.selected { background: color-mix(in srgb, var(--fontActiveColor) 11%, transparent); border-left-color: var(--fontActiveColor); }
.sa-disclosure { width: 16px; height: 22px; flex: 0 0 16px; padding: 0; border: 0; background: transparent; color: var(--fontColor); opacity: .55; cursor: pointer; font-size: 10px; }
.sa-disclosure-empty { pointer-events: none; }
.sa-status { width: 14px; flex: 0 0 14px; display: inline-flex; align-items: center; justify-content: center; font-size: 9px; }
.sa-status.is-running { color: var(--fontActiveColor); }
.sa-status.is-error { color: #f56c6c; }
.sa-status.is-completed { color: #67c23a; }
.sa-status.is-idle { color: #909399; }
.sa-row-title { font-size: 12px; line-height: 1.35; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa-row-sub { font-size: 10px; opacity: .55; line-height: 1.3; }
.sa-row-main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.sa-child-count { font-size: 10px; opacity: .45; }
.sa-detail { flex: 0 0 auto; border-top: 1px solid var(--borderColor); padding: 8px 9px; display: flex; flex-direction: column; gap: 6px; max-height: 70%; overflow: auto; }
.sa-detail-head { display: flex; align-items: center; gap: 6px; min-width: 0; }
.sa-detail-title { font-size: 12px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa-detail-id { font-size: 9px; opacity: .45; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa-live-badge { margin-left: auto; flex-shrink: 0; display: inline-flex; align-items: center; gap: 4px; font-size: 9px; color: var(--fontActiveColor); }
.sa-live-badge i { font-size: 6px; animation: saPulse 1.2s ease-in-out infinite; }
@keyframes saPulse { 50% { opacity: .25; } }
.sa-conversation { min-height: 80px; max-height: 300px; overflow: auto; border: 1px solid var(--borderColor); border-radius: 4px; background: var(--backgroundColor); }
.sa-msg { padding: 6px 8px; border-bottom: 1px solid color-mix(in srgb, var(--borderColor) 55%, transparent); }
.sa-msg:last-child { border-bottom: 0; }
.sa-msg-role { display: flex; align-items: center; gap: 4px; font-size: 9px; opacity: .5; margin-bottom: 3px; }
.sa-msg.is-user .sa-msg-role { color: var(--fontActiveColor); opacity: .8; }
.sa-msg-text { margin: 0; font-size: 10px; line-height: 1.55; white-space: pre-wrap; word-break: break-word; font-family: inherit; }
.sa-thought { margin: 4px 0; font-size: 10px; line-height: 1.5; }
.sa-thought > summary { cursor: pointer; opacity: .7; display: flex; align-items: center; gap: 4px; list-style: none; }
.sa-thought > summary::-webkit-details-marker { display: none; }
.sa-thought > summary::before { content: '▸'; font-size: 9px; opacity: .6; }
.sa-thought[open] > summary::before { content: '▾'; }
.sa-thought > pre { margin: 3px 0 0; padding: 4px 6px; max-height: 150px; overflow: auto; white-space: pre-wrap; word-break: break-word; font-family: inherit; font-size: 10px; line-height: 1.5; background: color-mix(in srgb, var(--borderColor) 25%, transparent); border-radius: 3px; }
.sa-live-unit.is-success > summary { opacity: .65; }
.sa-live-unit.is-running > summary { color: var(--fontActiveColor); opacity: 1; }
.sa-live-unit.is-error > summary { color: #f56c6c; opacity: 1; }
.sa-units { display: flex; flex-direction: column; gap: 3px; margin-top: 4px; }
.sa-unit { font-size: 10px; line-height: 1.5; }
.sa-unit > summary { cursor: pointer; display: flex; align-items: center; gap: 4px; opacity: .75; list-style: none; }
.sa-unit > summary::-webkit-details-marker { display: none; }
.sa-unit > summary::before { content: '▸'; font-size: 9px; opacity: .6; }
.sa-unit[open] > summary::before { content: '▾'; }
.sa-unit-name { font-weight: 600; }
.sa-unit-hint { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; opacity: .55; font-size: 9px; }
.sa-unit-section { margin-top: 3px; padding: 4px 6px; background: color-mix(in srgb, var(--borderColor) 25%, transparent); border-radius: 3px; }
.sa-unit-section > span { display: block; font-size: 9px; opacity: .5; margin-bottom: 2px; }
.sa-unit-section > pre { margin: 0; max-height: 160px; overflow: auto; white-space: pre-wrap; word-break: break-word; font-family: inherit; font-size: 10px; line-height: 1.5; }
.sa-unit-section.is-error { color: #f56c6c; }
.sa-output { margin: 0; padding: 7px 8px; max-height: 220px; overflow: auto; font-size: 10px; line-height: 1.55; white-space: pre-wrap; word-break: break-word; }
.sa-inline-hint { padding: 4px 0 0; font-size: 10px; opacity: .5; }
.sa-history-hint { display: flex; align-items: flex-start; gap: 6px; font-size: 10px; line-height: 1.5; opacity: .6; }
.sa-history-hint > i { margin-top: 2px; color: var(--fontActiveColor); }
.sa-input { width: 100%; box-sizing: border-box; padding: 5px 7px; font-size: 11px; color: var(--fontColor); background: var(--backgroundColor); border: 1px solid var(--borderColor); border-radius: 4px; outline: none; resize: vertical; }
.sa-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; justify-content: flex-end; }
.sa-actions-spacer { flex: 1 1 auto; }
.sa-notice { font-size: 10px; line-height: 1.4; color: #67c23a; }
.sa-notice.warn { color: #f56c6c; }
.sa-btn { display: inline-flex; align-items: center; gap: 4px; padding: 3px 8px; font-size: 10px; border: 1px solid var(--borderColor); border-radius: 4px; background: var(--menuColor); color: var(--fontColor); cursor: pointer; }
.sa-btn.primary { border-color: var(--fontActiveColor); color: var(--fontActiveColor); }
.sa-btn:disabled { opacity: .45; cursor: default; }
</style>
