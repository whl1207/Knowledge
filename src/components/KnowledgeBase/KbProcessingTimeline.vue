<!-- KbProcessingTimeline.vue — 单个知识库的加工健康状态与阶段时间线 -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { usestore } from '@/store'
import { getKbProcessingStatus } from '@/services/kbProcessing'
import {
  KB_STAGE_DEFS,
  deriveKbHealth,
  deriveSavedKbStages,
  effectiveKbJobState,
  type KbHealthKind,
  type KbProcessingStage,
  type KbSavedSummary,
  type KbStageKey,
  type KbStageState,
} from '@/shared/kbProcessing'

const props = defineProps<{
  path: string
  summary: KbSavedSummary
}>()

const store = usestore()
const zh = computed(() => store.locales === 'zh')
const txt = (cn: string, en: string) => zh.value ? cn : en
const now = ref(Date.now())
let timer: ReturnType<typeof setInterval> | null = null

onMounted(() => {
  timer = setInterval(() => { now.value = Date.now() }, 30_000)
})
onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
})

const live = computed(() => getKbProcessingStatus(props.path))
const health = computed(() => deriveKbHealth(props.summary, live.value, now.value))
const stages = computed<KbProcessingStage[]>(() => {
  const current = live.value
  const state = effectiveKbJobState(current, now.value)
  if (current && state && current.stages.length && (state !== 'completed' || health.value.kind === 'ready')) return current.stages
  return deriveSavedKbStages(props.summary)
})

const stateLabel = computed(() => {
  const labels: Record<KbHealthKind, [string, string]> = {
    ready: ['已就绪', 'Ready'],
    'needs-slicing': ['未切片', 'Not sliced'],
    'needs-embedding': ['待向量化', 'Needs embedding'],
    queued: ['排队中', 'Queued'],
    processing: ['加工中', 'Processing'],
    finalizing: ['收尾中', 'Finalizing'],
    paused: ['已暂停', 'Paused'],
    failed: ['加工失败', 'Failed'],
    stalled: ['疑似卡住', 'May be stuck'],
    cancelled: ['已停止', 'Stopped'],
  }
  return txt(...labels[health.value.kind])
})

const stateIcon = computed(() => {
  switch (health.value.kind) {
    case 'ready': return 'fa-check-circle'
    case 'processing':
    case 'finalizing': return 'fa-spinner fa-spin'
    case 'queued': return 'fa-clock-o'
    case 'paused': return 'fa-pause-circle'
    case 'failed': return 'fa-exclamation-circle'
    case 'stalled': return 'fa-exclamation-triangle'
    case 'cancelled': return 'fa-stop-circle'
    default: return 'fa-exclamation-circle'
  }
})

const progressText = computed(() => {
  const h = health.value
  if ((h.kind === 'processing' || h.kind === 'queued' || h.kind === 'finalizing' || h.kind === 'paused') && h.progress !== undefined) {
    return `${h.progress}%`
  }
  return txt(`向量覆盖 ${h.coverage}%`, `Embedded ${h.coverage}%`)
})

const detailText = computed(() => {
  const h = health.value
  const current = live.value
  if (current?.error === 'INTERRUPTED') {
    return txt('上次加工因页面刷新或应用重启而中断', 'The last run was interrupted by a page refresh or restart')
  }
  const raw = current?.error && current.error !== 'FAILED' ? current.error : (current?.detail || '')
  if (raw) {
    const label = current?.currentLabel || ''
    return label && raw !== label ? `${label} · ${raw}` : raw
  }
  if (h.kind === 'needs-embedding') {
    return txt(`${h.pendingSlices} 个切片待向量化`, `${h.pendingSlices} slice(s) need embedding`)
  }
  if (h.kind === 'needs-slicing' && props.summary.fileCount > 0) {
    return txt(`${props.summary.fileCount} 个文件尚未切片`, `${props.summary.fileCount} file(s) not sliced yet`)
  }
  return ''
})

const updatedText = computed(() => {
  const ts = health.value.updatedAt
  if (!ts) return ''
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  return txt(`更新 ${d.toLocaleString()}`, `Updated ${d.toLocaleString()}`)
})

function stageDef(key: KbStageKey) {
  return KB_STAGE_DEFS.find((def) => def.key === key)
}

function stageLabel(key: KbStageKey): string {
  const def = stageDef(key)
  return def ? (zh.value ? def.zh : def.en) : key
}

function stageIcon(stage: KbProcessingStage): string {
  if (stage.state === 'running') return 'fa-spinner fa-spin'
  if (stage.state === 'done') return 'fa-check-circle'
  if (stage.state === 'failed') return 'fa-exclamation-circle'
  if (stage.state === 'skipped') return 'fa-minus-circle'
  if (stage.state === 'unknown') return 'fa-question-circle-o'
  return stageDef(stage.key)?.icon || 'fa-circle-o'
}

function stageTitle(stage: KbProcessingStage): string {
  const stateLabels: Record<KbStageState, [string, string]> = {
    pending: ['待处理', 'Pending'],
    running: ['进行中', 'Running'],
    done: ['已完成', 'Done'],
    failed: ['失败', 'Failed'],
    skipped: ['已跳过', 'Skipped'],
    unknown: ['未记录，无法从已保存 .kb 推断', 'Not recorded in the saved .kb'],
  }
  const stateText = txt(...stateLabels[stage.state])
  const detail = stage.detail ? ` · ${stage.detail}` : ''
  return `${stageLabel(stage.key)} · ${stateText}${detail}`
}
</script>

<template>
  <div class="kb-proc-card" :class="health.tone">
    <div class="kb-proc-head">
      <span class="kb-proc-title"><i class="fa fa-tasks"></i>{{ txt('加工状态', 'Processing status') }}</span>
      <span class="kb-proc-state" :class="health.tone"><i class="fa" :class="stateIcon"></i>{{ stateLabel }}</span>
      <span class="kb-proc-progress">{{ progressText }}</span>
      <span class="kt-spacer"></span>
      <span v-if="updatedText" class="kb-proc-updated" :title="updatedText">{{ updatedText }}</span>
    </div>
    <div class="kb-proc-stages">
      <span
        v-for="stage in stages"
        :key="stage.key"
        class="kb-proc-stage"
        :class="stage.state"
        :title="stageTitle(stage)"
      >
        <i class="fa" :class="stageIcon(stage)"></i>
        <span>{{ stageLabel(stage.key) }}</span>
      </span>
    </div>
    <div v-if="detailText" class="kb-proc-detail" :title="detailText">{{ detailText }}</div>
  </div>
</template>

<style scoped>
.kb-proc-card {
  margin-bottom: 8px;
  padding: 7px 9px;
  border: 1px solid var(--borderColor);
  border-radius: 7px;
  background: var(--menuColor);
  box-sizing: border-box;
}
.kb-proc-card.warn { border-color: color-mix(in srgb, #E6A23C 38%, var(--borderColor)); }
.kb-proc-card.error { border-color: color-mix(in srgb, #d14343 38%, var(--borderColor)); }
.kb-proc-card.busy { border-color: color-mix(in srgb, var(--fontActiveColor) 34%, var(--borderColor)); }
.kb-proc-head { display: flex; align-items: center; flex-wrap: wrap; gap: 5px 8px; min-width: 0; }
.kb-proc-title { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; font-weight: 650; white-space: nowrap; }
.kb-proc-title i { opacity: .7; }
.kb-proc-state { display: inline-flex; align-items: center; gap: 4px; font-size: 10px; font-weight: 600; white-space: nowrap; }
.kb-proc-state.ok { color: #3a9b55; }
.kb-proc-state.warn { color: #b57a00; }
.kb-proc-state.error { color: #d14343; }
.kb-proc-state.busy { color: var(--fontActiveColor); }
.kb-proc-progress { font-size: 10px; opacity: .65; white-space: nowrap; font-variant-numeric: tabular-nums; }
.kb-proc-updated { min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 9.5px; opacity: .5; }
.kb-proc-stages { display: flex; flex-wrap: wrap; gap: 4px 10px; margin-top: 6px; }
.kb-proc-stage { display: inline-flex; align-items: center; gap: 3px; font-size: 9.5px; line-height: 1.3; color: var(--fontColor); opacity: .48; white-space: nowrap; }
.kb-proc-stage i { font-size: 9px; }
.kb-proc-stage.done { opacity: .82; color: #3a9b55; }
.kb-proc-stage.running { opacity: 1; color: var(--fontActiveColor); font-weight: 600; }
.kb-proc-stage.failed { opacity: 1; color: #d14343; font-weight: 600; }
.kb-proc-stage.unknown { opacity: .4; }
.kb-proc-detail { margin-top: 5px; padding-top: 5px; border-top: 1px dashed color-mix(in srgb, var(--borderColor) 70%, transparent); font-size: 10px; line-height: 1.45; opacity: .75; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
