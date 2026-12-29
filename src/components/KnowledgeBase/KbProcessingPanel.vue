<!-- KbProcessingPanel.vue — 知识库统一处理面板：计划、阶段、进度与单步操作 -->
<script setup lang="ts">
import { computed } from 'vue'
import type {
  KbProcessJobView,
  KbProcessStageState,
  KbProcessStageView,
  KbProcessStatView,
} from '@/shared/kbProcessView'

defineOptions({ name: 'KbProcessingPanel' })

const props = defineProps<{
  store: any
  kbName: string
  stages: KbProcessStageView[]
  stats: KbProcessStatView[]
  job: KbProcessJobView | null
  /** 按当前状态判断、需要处理的阶段数 */
  queuedCount: number
  /** 有处理任务正在运行或暂停 */
  busy: boolean
  rebuilding: boolean
  canPause: boolean
  canResume: boolean
  canStop: boolean
}>()

const emit = defineEmits<{
  (e: 'refresh'): void
  (e: 'run'): void
  (e: 'rebuild'): void
  (e: 'rebuild-vector-db'): void
  (e: 'run-stage', key: string): void
  (e: 'open-view', view: string): void
  (e: 'pause'): void
  (e: 'resume'): void
  (e: 'stop'): void
}>()

const zh = computed(() => props.store.locales === 'zh')
const txt = (cn: string, en: string) => zh.value ? cn : en
const optionalCount = computed(() => props.stages.filter((stage) => stage.state === 'optional' && stage.canRun).length)

const stateLabels: Record<KbProcessStageState, [string, string]> = {
  done: ['已完成', 'Done'],
  needed: ['待处理', 'Needs work'],
  running: ['处理中', 'Running'],
  failed: ['失败', 'Failed'],
  paused: ['已暂停', 'Paused'],
  skipped: ['无需处理', 'Skipped'],
  optional: ['可选', 'Optional'],
  unknown: ['未记录', 'Unknown'],
}

function stateLabel(state: KbProcessStageState): string {
  return txt(...(stateLabels[state] || ['未记录', 'Unknown']))
}

function formatAt(at?: number): string {
  if (!at) return ''
  return new Date(at).toLocaleString()
}
</script>

<template>
  <div class="kb-process">
    <header class="kb-process-head">
      <div class="kb-process-title-block">
        <div class="kb-process-kicker">
          <i class="fa fa-tachometer"></i>
          {{ txt('知识库处理中心', 'Knowledge processing') }}
        </div>
        <h2>{{ kbName || txt('当前知识库', 'Current knowledge base') }}</h2>
        <p>{{ txt('转化、切片、向量化、题库、实体、社区与报告统一在这一条流程里完成', 'Conversion, slicing, embeddings, questions, entities, communities and reports run in one pipeline') }}</p>
      </div>
      <div class="kb-process-actions">
        <button class="kb-process-btn ghost" :disabled="busy || rebuilding" @click="emit('refresh')">
          <i class="fa fa-refresh"></i>
          {{ txt('重新检测', 'Refresh') }}
        </button>
        <button
          class="kb-process-btn ghost"
          :disabled="busy || rebuilding"
          :title="txt('重跑全部阶段；建议仅在模型 / 切片策略或提示词大改后使用', 'Re-run every stage; use only after major model, slicing or prompt changes')"
          @click="emit('rebuild')"
        >
          <i class="fa" :class="rebuilding ? 'fa-spinner fa-spin' : 'fa-history'"></i>
          {{ rebuilding ? txt('重跑中…', 'Rerunning…') : txt('全部重跑', 'Rerun all') }}
        </button>
        <button
          class="kb-process-btn ghost"
          :disabled="busy || rebuilding"
          :title="txt('重建 .kbdb（缺少向量的切片会先重新向量化；换过嵌入模型、精度或库损坏时用）', 'Rebuild .kbdb (missing slice vectors are re-embedded first; use after changing the embed model or precision, or if the DB is damaged)')"
          @click="emit('rebuild-vector-db')"
        >
          <i class="fa fa-database"></i>{{ txt('重建向量库', 'Rebuild vector DB') }}
        </button>
        <button
          class="kb-process-btn primary"
          :disabled="busy || queuedCount === 0"
          :title="queuedCount === 0 ? txt('必需阶段已是最新；可选阶段请在下方单独运行', 'Required stages are up to date; run optional stages individually below') : txt('只运行需要处理或缺失的阶段', 'Run only stages that need work')"
          @click="emit('run')"
        >
          <i class="fa" :class="canResume ? 'fa-pause-circle' : busy ? 'fa-spinner fa-spin' : 'fa-play-circle'"></i>
          {{ canResume ? txt('已暂停', 'Paused') : busy ? (rebuilding ? txt('重跑中…', 'Rerunning…') : txt('处理中…', 'Processing…')) : queuedCount > 0 ? txt(`处理知识库（${queuedCount}）`, `Process knowledge base (${queuedCount})`) : txt('已是最新', 'Up to date') }}
        </button>
      </div>
    </header>

    <div v-if="job" class="kb-process-job" :class="'tone-' + job.tone">
      <div class="kb-process-job-icon"><i class="fa" :class="job.icon"></i></div>
      <div class="kb-process-job-main">
        <div class="kb-process-job-title">{{ job.title }}</div>
        <div v-if="job.detail" class="kb-process-job-detail" :title="job.detail">{{ job.detail }}</div>
      </div>
      <div v-if="canPause || canResume || canStop" class="kb-process-job-actions">
        <button v-if="canPause" class="kb-process-btn ghost" @click="emit('pause')">
          <i class="fa fa-pause"></i>{{ txt('暂停', 'Pause') }}
        </button>
        <button v-if="canResume" class="kb-process-btn" @click="emit('resume')">
          <i class="fa fa-play"></i>{{ txt('继续', 'Resume') }}
        </button>
        <button v-if="canStop" class="kb-process-btn ghost danger" @click="emit('stop')">
          <i class="fa fa-stop"></i>{{ txt('停止', 'Stop') }}
        </button>
      </div>
      <div v-if="job.progress !== undefined" class="kb-process-progress" :title="`${job.progress}%`">
        <span :style="{ width: Math.max(0, Math.min(100, job.progress)) + '%' }"></span>
      </div>
      <div v-if="job.at" class="kb-process-job-at">{{ formatAt(job.at) }}</div>
    </div>

    <div class="kb-process-stats">
      <div v-for="item in stats" :key="item.key" class="kb-process-stat" :class="item.tone ? 'tone-' + item.tone : ''" :title="item.hint || ''">
        <i class="fa" :class="item.icon"></i>
        <div class="kb-process-stat-main">
          <span class="kb-process-stat-value">{{ item.value }}</span>
          <span class="kb-process-stat-label">{{ item.label }}</span>
        </div>
      </div>
    </div>

    <section class="kb-process-section">
      <div class="kb-process-section-head">
        <div>
          <h3>{{ txt('处理计划', 'Processing plan') }}</h3>
          <span v-if="queuedCount > 0">
            {{ txt(`${queuedCount} 个阶段需要处理；已是最新的阶段会自动跳过`, `${queuedCount} stage(s) need work; up-to-date stages are skipped`) }}
          </span>
          <span v-else-if="optionalCount > 0">{{ txt(`所有必需阶段均已是最新；还有 ${optionalCount} 个可选阶段可按需单独运行`, `All required stages are up to date; ${optionalCount} optional stage(s) can be run individually`) }}</span>
          <span v-else>{{ txt('所有阶段均已是最新', 'All stages are up to date') }}</span>
        </div>
        <span class="kb-process-legend">
          <i class="fa fa-circle"></i>{{ txt('待处理', 'Needs work') }}
          <i class="fa fa-circle" style="opacity:.35"></i>{{ txt('无需处理', 'Skipped') }}
        </span>
      </div>

      <div class="kb-process-stages">
        <div v-for="stage in stages" :key="stage.key" class="kb-process-stage" :class="'is-' + stage.state">
          <div class="kb-process-stage-icon"><i class="fa" :class="stage.icon"></i></div>
          <div class="kb-process-stage-main">
            <div class="kb-process-stage-line">
              <b>{{ stage.label }}</b>
              <span class="kb-process-badge">{{ stateLabel(stage.state) }}</span>
            </div>
            <span class="kb-process-stage-detail" :title="stage.detail">{{ stage.detail }}</span>
          </div>
          <div class="kb-process-stage-actions">
            <button v-if="stage.view" class="kb-process-btn tiny" @click="emit('open-view', stage.view)">
              {{ txt('查看', 'Open') }}
            </button>
            <button
              v-if="stage.canRun"
              class="kb-process-btn tiny"
              :disabled="busy"
              :title="txt('只运行这一阶段，不自动执行上下游阶段', 'Run only this stage without its dependencies')"
              @click="emit('run-stage', stage.key)"
            >
              <i class="fa fa-play"></i>{{ stage.actionLabel || txt('单独运行', 'Run only') }}
            </button>
          </div>
        </div>
      </div>
    </section>

    <p class="kb-process-footnote">
      <i class="fa fa-info-circle"></i>
      {{ txt('处理结果会应用到当前知识库；保存为 .kb 版本仍需点击顶部的「保存」。独立性审核是会话内的可选检查，可在「题库」页运行。', 'Processing updates the current knowledge base; saving a .kb version still requires Save at the top. Independence review is an optional, session-only check available on the Question bank page.') }}
    </p>
  </div>
</template>

<style scoped>
.kb-process { display: flex; flex-direction: column; gap: 10px; padding: 14px; max-width: 1120px; margin: 0 auto; box-sizing: border-box; min-height: 100%; color: var(--fontColor); }
.kb-process-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.kb-process-title-block { min-width: 220px; }
.kb-process-kicker { display: flex; align-items: center; gap: 4px; font-size: 9.5px; letter-spacing: .04em; text-transform: uppercase; opacity: .55; }
.kb-process-title-block h2 { margin: 2px 0 2px; font-size: 16px; line-height: 1.3; overflow-wrap: anywhere; }
.kb-process-title-block p { margin: 0; font-size: 10.5px; line-height: 1.45; opacity: .62; }
.kb-process-actions { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.kb-process-btn { display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 25px; padding: 0 8px; border: 1px solid var(--borderColor); border-radius: 5px; background: var(--menuColor); color: var(--fontColor); font: inherit; font-size: 10px; white-space: nowrap; cursor: pointer; }
.kb-process-btn:hover:not(:disabled) { border-color: var(--fontActiveColor); background: var(--menuActiveColor); }
.kb-process-btn:disabled { opacity: .45; cursor: not-allowed; }
.kb-process-btn.ghost { background: transparent; }
.kb-process-btn.primary { border-color: var(--fontActiveColor); background: var(--fontActiveColor); color: var(--backgroundColor); font-weight: 600; }
.kb-process-btn.primary:hover:not(:disabled) { background: var(--fontActiveColor); opacity: .9; }
.kb-process-btn.danger { color: #d14343; }
.kb-process-btn.tiny { height: 21px; padding: 0 6px; font-size: 9px; }
.kb-process-job { display: flex; align-items: center; gap: 7px; padding: 7px 9px; border: 1px solid var(--borderColor); border-radius: 6px; background: var(--menuColor); position: relative; overflow: hidden; flex-wrap: wrap; }
.kb-process-job.tone-busy { border-color: color-mix(in srgb, var(--fontActiveColor) 38%, var(--borderColor)); background: var(--menuActiveColor); }
.kb-process-job.tone-warn { border-color: color-mix(in srgb, #E6A23C 45%, var(--borderColor)); background: color-mix(in srgb, #E6A23C 8%, var(--menuColor)); }
.kb-process-job.tone-error { border-color: color-mix(in srgb, #d14343 45%, var(--borderColor)); background: color-mix(in srgb, #d14343 8%, var(--menuColor)); }
.kb-process-job.tone-ok { border-color: color-mix(in srgb, #67C23A 40%, var(--borderColor)); background: color-mix(in srgb, #67C23A 6%, var(--menuColor)); }
.kb-process-job-icon { flex: 0 0 auto; width: 22px; height: 22px; display: flex; align-items: center; justify-content: center; border-radius: 5px; background: color-mix(in srgb, currentColor 10%, transparent); }
.kb-process-job-main { flex: 1; min-width: 180px; display: flex; flex-direction: column; gap: 2px; }
.kb-process-job-title { font-size: 11px; font-weight: 650; }
.kb-process-job-detail { font-size: 9.5px; line-height: 1.4; opacity: .72; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kb-process-job-actions { display: flex; gap: 4px; flex: 0 0 auto; }
.kb-process-job-at { flex: 0 0 auto; font-size: 9px; opacity: .48; white-space: nowrap; }
.kb-process-progress { position: absolute; left: 0; right: 0; bottom: 0; height: 2px; background: color-mix(in srgb, var(--borderColor) 55%, transparent); }
.kb-process-progress span { display: block; height: 100%; background: var(--fontActiveColor); transition: width .25s ease; }
.kb-process-stats { display: grid; grid-template-columns: repeat(7, minmax(72px, 1fr)); gap: 5px; }
.kb-process-stat { display: flex; align-items: center; gap: 5px; min-width: 0; padding: 6px 7px; border: 1px solid var(--borderColor); border-radius: 6px; background: var(--backgroundColor); }
.kb-process-stat > i { flex: 0 0 auto; font-size: 12px; opacity: .55; }
.kb-process-stat.tone-warn > i, .kb-process-stat.tone-warn .kb-process-stat-value { color: #b57a00; }
.kb-process-stat.tone-busy > i, .kb-process-stat.tone-busy .kb-process-stat-value { color: var(--fontActiveColor); }
.kb-process-stat.tone-ok > i, .kb-process-stat.tone-ok .kb-process-stat-value { color: #4c9a3f; }
.kb-process-stat-main { min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.kb-process-stat-value { font-size: 12.5px; font-weight: 650; line-height: 1.1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kb-process-stat-label { font-size: 8.5px; opacity: .6; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kb-process-section { border: 1px solid var(--borderColor); border-radius: 7px; background: var(--backgroundColor); padding: 8px 9px; }
.kb-process-section-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 6px; flex-wrap: wrap; margin-bottom: 5px; }
.kb-process-section-head h3 { margin: 0 0 1px; font-size: 11.5px; }
.kb-process-section-head span { font-size: 9px; opacity: .58; line-height: 1.35; }
.kb-process-legend { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.kb-process-legend i { font-size: 6px; margin-left: 4px; }
.kb-process-stages { display: flex; flex-direction: column; gap: 3px; }
.kb-process-stage { display: flex; align-items: center; gap: 6px; padding: 4px 6px; border: 1px solid transparent; border-radius: 4px; }
.kb-process-stage.is-needed { border-color: color-mix(in srgb, #E6A23C 36%, var(--borderColor)); background: color-mix(in srgb, #E6A23C 6%, transparent); }
.kb-process-stage.is-running { border-color: color-mix(in srgb, var(--fontActiveColor) 35%, var(--borderColor)); background: var(--menuActiveColor); }
.kb-process-stage.is-failed { border-color: color-mix(in srgb, #d14343 35%, var(--borderColor)); background: color-mix(in srgb, #d14343 5%, transparent); }
.kb-process-stage.is-paused { border-color: color-mix(in srgb, #E6A23C 35%, var(--borderColor)); background: color-mix(in srgb, #E6A23C 5%, transparent); }
.kb-process-stage-icon { flex: 0 0 auto; width: 21px; height: 21px; display: flex; align-items: center; justify-content: center; border-radius: 4px; background: color-mix(in srgb, var(--fontColor) 6%, transparent); font-size: 10px; opacity: .78; }
.kb-process-stage.is-needed .kb-process-stage-icon { color: #b57a00; background: color-mix(in srgb, #E6A23C 13%, transparent); opacity: 1; }
.kb-process-stage.is-running .kb-process-stage-icon { color: var(--fontActiveColor); opacity: 1; }
.kb-process-stage.is-failed .kb-process-stage-icon { color: #d14343; opacity: 1; }
.kb-process-stage-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.kb-process-stage-line { display: flex; align-items: center; gap: 5px; min-width: 0; }
.kb-process-stage-line b { font-size: 10px; font-weight: 600; white-space: nowrap; }
.kb-process-stage-detail { font-size: 9px; line-height: 1.35; opacity: .62; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kb-process-badge { flex: 0 0 auto; padding: 0 4px; border-radius: 7px; border: 1px solid var(--borderColor); font-size: 8px; line-height: 1.4; opacity: .7; white-space: nowrap; }
.kb-process-stage.is-needed .kb-process-badge { color: #b57a00; border-color: color-mix(in srgb, #E6A23C 45%, var(--borderColor)); opacity: 1; }
.kb-process-stage.is-running .kb-process-badge { color: var(--fontActiveColor); border-color: color-mix(in srgb, var(--fontActiveColor) 45%, var(--borderColor)); opacity: 1; }
.kb-process-stage.is-failed .kb-process-badge { color: #d14343; border-color: color-mix(in srgb, #d14343 45%, var(--borderColor)); opacity: 1; }
.kb-process-stage.is-paused .kb-process-badge { color: #b57a00; opacity: 1; }
.kb-process-stage.is-optional .kb-process-badge { color: var(--fontActiveColor); border-color: color-mix(in srgb, var(--fontActiveColor) 38%, var(--borderColor)); opacity: 1; }
.kb-process-stage.is-done .kb-process-badge { color: #4c9a3f; border-color: color-mix(in srgb, #67C23A 35%, var(--borderColor)); }
.kb-process-stage-actions { flex: 0 0 auto; display: flex; align-items: center; gap: 4px; }
.kb-process-footnote { display: flex; align-items: flex-start; gap: 4px; margin: 0; font-size: 9px; line-height: 1.45; opacity: .52; }
.kb-process-footnote i { margin-top: 2px; }
@media (max-width: 820px) {
  .kb-process { padding: 10px; }
  .kb-process-stats { grid-template-columns: repeat(4, minmax(64px, 1fr)); }
  .kb-process-actions { width: 100%; }
  .kb-process-job-detail { white-space: normal; }
}
@media (max-width: 520px) {
  .kb-process-stats { grid-template-columns: repeat(2, minmax(64px, 1fr)); }
  .kb-process-stage { align-items: flex-start; flex-wrap: wrap; }
  .kb-process-stage-main { flex-basis: calc(100% - 28px); }
  .kb-process-stage-actions { margin-left: 27px; }
}
</style>
