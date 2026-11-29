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
      </div>
      <div v-if="transcript.length" class="sa-transcript">
        <div v-for="(m, i) in transcript" :key="i" class="sa-msg" :class="'is-' + m.role">
          <span class="sa-msg-role">{{ m.role }}</span>
          <pre class="sa-msg-text">{{ m.content }}</pre>
        </div>
      </div>
      <pre v-else class="sa-output">{{ selected.lastOutput || (zh ? '（暂无产出）' : '(no output yet)') }}</pre>
      <div v-if="!selected.resumable" class="sa-history-hint">
        <i class="fa fa-history"></i>
        {{ zh ? '历史子智能体（只读）：进程重启后仍保留目录与产出，但不能继续对话。' : 'Historical subagent (read-only): the catalog and output survive restarts, but it cannot be continued.' }}
      </div>
      <template v-else>
        <textarea
          v-model="draft"
          class="sa-input"
          rows="2"
          :placeholder="zh ? '继续追问这个子智能体…' : 'Continue this subagent…'"
          @keydown.ctrl.enter.prevent="send"
          @keydown.meta.enter.prevent="send"
        ></textarea>
        <div class="sa-actions">
          <button class="sa-btn primary" :disabled="busy || !draft.trim()" @click="send">
            <i class="fa" :class="busy ? 'fa-spinner fa-spin' : 'fa-paper-plane'"></i>
            {{ busy ? (zh ? '运行中…' : 'Running…') : (zh ? '继续' : 'Continue') }}
          </button>
          <button v-if="selected.status === 'running'" class="sa-btn" :disabled="busy" @click="stop">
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
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { agentBridge } from '@/platform/agentBridge'
import type { SubagentCatalogEntry, SubagentCatalogSnapshot } from '@/shared/subagentCatalog'

const props = defineProps<{ agentId?: string; zh?: boolean }>()
const zh = computed(() => props.zh !== false)
const snapshot = ref<SubagentCatalogSnapshot | null>(null)
const loading = ref(false)
const error = ref('')
const selectedId = ref('')
const expanded = ref(new Set<string>())
const draft = ref('')
const busy = ref(false)
const transcript = ref<Array<{ role: string; content: string }>>([])
let timer: ReturnType<typeof setInterval> | null = null
let offEvents: (() => void) | null = null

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

const toggle = (id: string) => {
  const next = new Set(expanded.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expanded.value = next
}
const select = async (row: SubagentCatalogEntry) => {
  selectedId.value = row.id
  draft.value = ''
  transcript.value = []
  try {
    transcript.value = await agentBridge.subagentTranscript(row.id)
  } catch { /* 会话已释放时退回最近产出 */ }
}
const send = async () => {
  if (!selected.value || !draft.value.trim() || busy.value) return
  busy.value = true
  try {
    const r = await agentBridge.resumeSubagent(String(props.agentId || ''), selected.value.id, draft.value.trim())
    if (r?.ok === false) throw new Error(r.error || 'resume failed')
    draft.value = ''
    await load()
  } catch (e: any) {
    error.value = e?.message || String(e)
  } finally {
    busy.value = false
  }
}
const stop = async () => {
  if (!selected.value || busy.value) return
  busy.value = true
  try {
    await agentBridge.cancel(selected.value.id, 'user')
    await load()
  } catch (e: any) {
    error.value = e?.message || String(e)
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
    error.value = e?.message || String(e)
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
    })
  } catch { offEvents = null }
})
onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
  timer = null
  if (offEvents) { offEvents(); offEvents = null }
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
.sa-row-main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.sa-row-title { font-size: 12px; line-height: 1.35; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa-row-sub { font-size: 10px; opacity: .55; line-height: 1.3; }
.sa-child-count { font-size: 10px; opacity: .45; }
.sa-detail { flex: 0 0 auto; border-top: 1px solid var(--borderColor); padding: 8px 9px; display: flex; flex-direction: column; gap: 6px; max-height: 46%; overflow: auto; }
.sa-detail-head { display: flex; align-items: baseline; gap: 6px; min-width: 0; }
.sa-detail-title { font-size: 12px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa-detail-id { font-size: 9px; opacity: .45; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa-transcript { max-height: 210px; overflow: auto; border: 1px solid var(--borderColor); border-radius: 4px; background: var(--backgroundColor); }
.sa-msg { padding: 5px 7px; border-bottom: 1px solid color-mix(in srgb, var(--borderColor) 55%, transparent); }
.sa-msg:last-child { border-bottom: 0; }
.sa-msg-role { display: block; font-size: 9px; opacity: .5; margin-bottom: 2px; }
.sa-msg-text { margin: 0; font-size: 10px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; font-family: inherit; }
.sa-msg.is-user .sa-msg-text { color: var(--fontActiveColor); }
.sa-output { margin: 0; padding: 6px 7px; max-height: 150px; overflow: auto; font-size: 10px; line-height: 1.55; white-space: pre-wrap; word-break: break-word; background: var(--backgroundColor); border: 1px solid var(--borderColor); border-radius: 4px; }
.sa-input { width: 100%; box-sizing: border-box; padding: 5px 7px; font-size: 11px; color: var(--fontColor); background: var(--backgroundColor); border: 1px solid var(--borderColor); border-radius: 4px; outline: none; resize: vertical; }
.sa-history-hint { display: flex; align-items: flex-start; gap: 6px; font-size: 10px; line-height: 1.5; opacity: .6; }
.sa-history-hint > i { margin-top: 2px; color: var(--fontActiveColor); }
.sa-actions { display: flex; gap: 6px; justify-content: flex-end; }
.sa-btn { display: inline-flex; align-items: center; gap: 4px; padding: 3px 8px; font-size: 10px; border: 1px solid var(--borderColor); border-radius: 4px; background: var(--menuColor); color: var(--fontColor); cursor: pointer; }
.sa-btn.primary { border-color: var(--fontActiveColor); color: var(--fontActiveColor); }
.sa-btn:disabled { opacity: .45; cursor: default; }
</style>
