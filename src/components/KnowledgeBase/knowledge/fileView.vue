<!-- /fileView.vue - 文件视图（状态/规范化 + 文件列表 + 摘要 + 预览 + 悬浮提示）；逻辑/数据由父壳注入 -->
<script setup lang="ts">
import PdfViewer from '@/components/knowFile/view/PdfViewer.vue'
import md_read from '@/components/knowFile/view/md_read.vue'
import { ref, computed, onBeforeUnmount, watch } from 'vue'
import { isPdfFile, isWordFile, isMissingMd, formatSize, formatTime } from '@/lib/kbFile'
import { KB_FILE_HISTORY_META, KB_FILE_ROLE_LABELS, kbFileKey, textDiffStats } from '@/shared/kbFileManager'
import type { KbFileHealthState, KbFileHistoryEvent, KbFileHistoryType, KbFileJob, KbFileRegistry, KbFileRevision, KbFileRole } from '@/shared/kbFileManager'

defineOptions({ name: 'FileView' })

// ---------------- 组件接口（父壳注入） ----------------
interface Props {
  store: any
  files: any[]
  selectedFileIndex: number
  fileChanges: any
  /** 缺失文件：知识库记录但当前文件夹中已不存在（仅提示 + 手动清理，不自动删除切片） */
  missingFiles?: string[]
  ignoredMissingFiles?: string[]
  onCleanupMissing?: () => void
  fileRegistry?: KbFileRegistry
  fileHealth?: Record<string, { role: KbFileRole; states: KbFileHealthState[] }>
  fileJobs?: KbFileJob[]
  conversionReview?: any
  fileWatchState?: { supported: boolean; active: boolean; lastEventAt?: number; lastEventFile?: string }
  onImportFiles?: () => void
  /** 文件页工具栏：批量规范化与批量摘要状态（原底部状态栏操作） */
  normalizeState?: { total: number; missing: number; converting: boolean; convertingText?: string }
  summaryState?: { total: number; missing: number; generating: boolean; generatingText?: string }
  onNormalizeFiles?: () => void
  onGenerateFileSummaries?: () => void
  onRetryFileJob?: (job: KbFileJob) => void
  onDismissFileJob?: (id: string) => void
  onClearFileJobs?: () => void
  onRelinkMissing?: (path: string) => void
  onShowMissingImpact?: (path: string) => void
  onIgnoreMissing?: (path: string) => void
  onCheckConverted?: (mdPath: string) => void
  onRenameFile?: (path: string) => void | Promise<void>
  onBatchConvert?: (paths: string[]) => void | Promise<void>
  onBatchCheck?: (paths: string[]) => void | Promise<void>
  onResolveConversion?: (choice: 'keep' | 'update') => void
  onDismissConversion?: () => void
  onRollbackRevision?: (revision: KbFileRevision, file: any) => void | Promise<void>
  /** 保存代码/文本文件内容（父壳负责写盘、刷新元数据） */
  onSaveFileContent?: (file: any, content: string) => void | Promise<void>
  currentFileSummary?: string
  previewContent: string
  /** 正文读取中（切换文件时显示骨架，不闪旧内容） */
  previewLoading?: boolean
  /** 按路径的切片统计：{ total, ready } */
  sliceStats?: Record<string, { total: number; ready: number }>
  tooltipVisible: boolean
  tooltipData: any
  tooltipPos: { x: number; y: number }
  // 回调（父壳实现：预览 / 悬浮提示定位）
  onPreview?: (index: number) => void
  onShowTooltip?: (e: MouseEvent, file: any) => void
  onHideTooltip?: () => void
}
const props = defineProps<Props>()

// ---- 文件展示逻辑（本组件自持；纯展示工具来自 src/lib/kbFile 共享） ----
/** 文件变更状态：'added' / 'modified' / 'deleted' / ''（空表示无变更标记） */
const fileChangeType = (file: any): 'added' | 'modified' | 'deleted' | '' => {
  if (!file?.path) return ''
  const c = props.fileChanges
  if (c.deleted.includes(file.path)) return 'deleted'
  if (c.added.includes(file.path)) return 'added'
  if (c.modified.includes(file.path)) return 'modified'
  return ''
}
/** 文件变更徽标文案 */
const fileChangeBadgeText = (file: any): string => {
  switch (fileChangeType(file)) {
    case 'added': return props.store.locales == 'zh' ? '新增' : 'NEW'
    case 'modified': return props.store.locales == 'zh' ? '修改' : 'MOD'
    case 'deleted': return props.store.locales == 'zh' ? '删除' : 'DEL'
    default: return ''
  }
}
/** 缺失文件在列表里的显示名（取文件名，完整路径放 title） */
const missingName = (p: string) => String(p || '').replace(/\\/g, '/').split('/').pop() || p

/** 文件行名称着色：按变更状态（新增=绿 / 修改=橙 / 删除=红），其次缺少同名 md 标红 */
const fileChangeNameStyle = (file: any): Record<string, string> => {
  const t = fileChangeType(file)
  if (t === 'added') return { color: '#4CAF50' }
  if (t === 'modified') return { color: '#FF9800' }
  if (t === 'deleted') return { color: '#F56C6C' }
  if (isMissingMd(file, props.files)) return { color: '#F56C6C' }
  return {}
}

// ===== 文件列表：搜索 / 筛选 / 排序 / 元信息 =====
const searchKw = ref('')
const filterMode = ref<'all' | 'changed' | 'missing-md' | 'attention' | 'ready'>('all')
const roleFilter = ref<'all' | KbFileRole>('all')
const jobsOpen = ref(true)
const historyOpen = ref(false)
const selectedPaths = ref<string[]>([])
const batchBusy = ref(false)
const sortMode = ref<'name' | 'time' | 'size'>('name')
const summaryOpen = ref(true)
const missingOpen = ref(true)
const listWidth = ref(Number(localStorage.getItem('kbFileListWidth')) || 280)
let resizing = false
let resizeStartX = 0
let resizeStartW = 0

const rows = computed(() => {
  const kw = searchKw.value.trim().toLowerCase()
  const out = props.files
    .map((file, index) => ({ file, index }))
    .filter(({ file }) => {
      if (filterMode.value === 'changed' && !fileChangeType(file)) return false
      if (filterMode.value === 'missing-md' && !isMissingMd(file, props.files)) return false
      const health = healthOf(file)
      if (roleFilter.value !== 'all' && health.role !== roleFilter.value) return false
      if (filterMode.value === 'attention' && !health.states.some((s) => s.level === 'warn' || s.level === 'error')) return false
      if (filterMode.value === 'ready' && !health.states.some((s) => s.key === 'ready')) return false
      if (kw) {
        const hay = `${file.label || ''} ${file.path || ''}`.toLowerCase()
        if (!hay.includes(kw)) return false
      }
      return true
    })
  out.sort((a, b) => {
    if (sortMode.value === 'time') return Number(b.file.mtime || 0) - Number(a.file.mtime || 0)
    if (sortMode.value === 'size') return Number(b.file.size || 0) - Number(a.file.size || 0)
    return String(a.file.label || '').localeCompare(String(b.file.label || ''))
  })
  return out
})
const changedCount = computed(() => props.files.filter((f) => !!fileChangeType(f)).length)
const missingMdCount = computed(() => props.files.filter((f) => isMissingMd(f, props.files)).length)
const attentionCount = computed(() => props.files.filter((f) => healthOf(f).states.some((s) => s.level === 'warn' || s.level === 'error')).length)
const readyCount = computed(() => props.files.filter((f) => healthOf(f).states.some((s) => s.key === 'ready')).length)
const selectedKeySet = computed(() => new Set(selectedPaths.value.map(kbFileKey)))
const validSelectedPaths = computed(() => {
  const existing = new Set(props.files.map((f) => kbFileKey(f?.path)))
  return selectedPaths.value.filter((p) => existing.has(kbFileKey(p)))
})
const selectedCount = computed(() => validSelectedPaths.value.length)
const allVisibleSelected = computed(() => rows.value.length > 0 && rows.value.every(({ file }) => selectedKeySet.value.has(kbFileKey(file?.path))))
const isSelected = (file: any) => selectedKeySet.value.has(kbFileKey(file?.path))
function toggleSelected(file: any, checked: boolean) {
  const key = kbFileKey(file?.path)
  const current = validSelectedPaths.value
  if (checked) {
    if (!current.some((p) => kbFileKey(p) === key)) selectedPaths.value = [...current, String(file.path)]
  } else {
    selectedPaths.value = current.filter((p) => kbFileKey(p) !== key)
  }
}
function toggleSelectAllVisible(checked: boolean) {
  const visible = rows.value.map(({ file }) => String(file.path))
  if (checked) {
    const seen = new Set(validSelectedPaths.value.map(kbFileKey))
    selectedPaths.value = [...validSelectedPaths.value, ...visible.filter((p) => !seen.has(kbFileKey(p)))]
  } else {
    const hide = new Set(visible.map(kbFileKey))
    selectedPaths.value = validSelectedPaths.value.filter((p) => !hide.has(kbFileKey(p)))
  }
}
function clearSelection() { selectedPaths.value = [] }
async function runBatch(action: 'convert' | 'check') {
  if (batchBusy.value) return
  const paths = validSelectedPaths.value
  if (!paths.length) return
  batchBusy.value = true
  try {
    if (action === 'convert') await props.onBatchConvert?.(paths)
    else await props.onBatchCheck?.(paths)
  } finally {
    batchBusy.value = false
  }
}
const roleCounts = computed(() => {
  const counts: Record<string, number> = { all: props.files.length }
  for (const f of props.files) { const r = healthOf(f).role; counts[r] = (counts[r] || 0) + 1 }
  return counts
})
const healthOf = (file: any): { role: KbFileRole; states: KbFileHealthState[] } => {
  const key = kbFileKey(file?.path)
  return props.fileHealth?.[key] || { role: kbFileKey(file?.path).endsWith('.md') ? 'note' : 'original', states: [] }
}
const roleLabel = (role: KbFileRole) => props.store.locales === 'zh' ? KB_FILE_ROLE_LABELS[role].zh : KB_FILE_ROLE_LABELS[role].en
const roleIcon = (role: KbFileRole) => KB_FILE_ROLE_LABELS[role].icon
const healthLabel = (state: KbFileHealthState, file: any) => {
  const st = { ...state }
  if (state.key === 'needs-conversion' && isPdfFile(file?.extension)) return props.store.locales === 'zh' ? 'PDF 待转换' : 'PDF to convert'
  return props.store.locales === 'zh' ? st.label : st.labelEn
}
const recordOf = (file: any) => props.fileRegistry?.[kbFileKey(file?.path)] || null
const hasConvertedSource = (file: any) => String(file?.extension || '').toLowerCase() === '.md' && healthOf(file).role === 'converted'
const jobSummary = computed(() => {
  const list = props.fileJobs || []
  return { running: list.filter((j) => j.status === 'running' || j.status === 'queued').length, failed: list.filter((j) => j.status === 'failed').length }
})
const jobStatusIcon = (s: string) => s === 'failed' ? 'fa-exclamation-circle' : s === 'running' ? 'fa-spinner fa-spin' : s === 'skipped' ? 'fa-forward' : s === 'success' ? 'fa-check-circle' : 'fa-clock-o'
const currentFile = computed(() => props.files[props.selectedFileIndex] || null)
const editableCodeExtensions = new Set([
  'json', 'jsonc', 'json5', 'py', 'pyw', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'vue',
  'css', 'scss', 'sass', 'less', 'html', 'htm', 'xml', 'svg', 'yaml', 'yml', 'toml',
  'ini', 'cfg', 'conf', 'env', 'properties', 'sh', 'bash', 'zsh', 'bat', 'cmd', 'ps1',
  'sql', 'java', 'kt', 'kts', 'go', 'rs', 'c', 'h', 'cpp', 'cc', 'cxx', 'hpp', 'cs',
  'php', 'rb', 'swift', 'lua', 'r', 'dart', 'tex', 'txt', 'log', 'csv', 'tsv', 'diff', 'patch',
])
function isCodeFile(file: any): boolean {
  const ext = String(file?.extension || '').toLowerCase().replace(/^\./, '')
  return editableCodeExtensions.has(ext)
}
const codeEditMode = ref(false)
const codeDraft = ref('')
const codeSaving = ref(false)
const codeError = ref('')
const codeDirty = computed(() => codeDraft.value !== (props.previewContent || ''))
const canToggleCodeEdit = computed(() => isCodeFile(currentFile.value))

watch(() => currentFile.value?.path, () => {
  codeError.value = ''
  codeEditMode.value = isCodeFile(currentFile.value)
  codeDraft.value = props.previewContent || ''
}, { immediate: true })
watch(() => props.previewContent, (value) => {
  if (!codeSaving.value) codeDraft.value = value || ''
})

function toggleCodeEdit(): void {
  if (!canToggleCodeEdit.value) return
  codeError.value = ''
  if (codeEditMode.value) {
    codeEditMode.value = false
  } else {
    codeEditMode.value = true
    codeDraft.value = props.previewContent || ''
  }
}
function cancelCodeEdit(): void {
  codeDraft.value = props.previewContent || ''
  codeError.value = ''
}
async function saveCodeEdit(): Promise<void> {
  if (!props.onSaveFileContent || !currentFile.value || codeSaving.value || !codeDirty.value) return
  codeSaving.value = true
  codeError.value = ''
  try {
    await props.onSaveFileContent(currentFile.value, codeDraft.value)
  } catch (e: any) {
    codeError.value = String(e?.message || e || (props.store.locales === 'zh' ? '保存失败' : 'Save failed'))
  } finally {
    codeSaving.value = false
  }
}
const currentStats = computed(() => currentFile.value ? props.sliceStats?.[currentFile.value.path] : undefined)
const currentHistory = computed<KbFileHistoryEvent[]>(() => {
  const f = currentFile.value
  if (!f?.path) return []
  const list = props.fileRegistry?.[kbFileKey(f.path)]?.history || []
  return [...list].sort((a, b) => Number(b.at || 0) - Number(a.at || 0))
})
const currentRevisions = computed<KbFileRevision[]>(() => {
  const f = currentFile.value
  if (!f?.path) return []
  const list = props.fileRegistry?.[kbFileKey(f.path)]?.revisions || []
  return [...list].sort((a, b) => Number(b.at || 0) - Number(a.at || 0))
})
const selectedRevisionId = ref('')
const selectedRevision = computed(() => currentRevisions.value.find((rev) => rev.id === selectedRevisionId.value) || null)
const revisionStats = (rev: KbFileRevision) => textDiffStats(rev.content || '', props.previewContent || '')
const revisionSize = (rev: KbFileRevision) => {
  const n = Number(rev.size ?? String(rev.content || '').length) || 0
  return n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`
}
const historyMeta = (type: KbFileHistoryType) => KB_FILE_HISTORY_META[type] || { zh: '记录', en: 'Event', icon: 'fa-circle-o' }
const historyTypeLabel = (type: KbFileHistoryType) => props.store.locales === 'zh' ? historyMeta(type).zh : historyMeta(type).en
const watchLabel = computed(() => {
  const w = props.fileWatchState
  if (!w) return ''
  if (!w.supported) return props.store.locales === 'zh' ? '无实时监听' : 'Watch unavailable'
  if (w.active) return props.store.locales === 'zh' ? '实时监听' : 'Live watch'
  return props.store.locales === 'zh' ? '聚焦时检查' : 'Check on focus'
})

function startResize(e: PointerEvent): void {
  resizing = true
  resizeStartX = e.clientX
  resizeStartW = listWidth.value
  window.addEventListener('pointermove', onResize)
  window.addEventListener('pointerup', stopResize, { once: true })
}
function onResize(e: PointerEvent): void {
  if (!resizing) return
  listWidth.value = Math.max(220, Math.min(440, resizeStartW + e.clientX - resizeStartX))
}
function stopResize(): void {
  resizing = false
  window.removeEventListener('pointermove', onResize)
  try { localStorage.setItem('kbFileListWidth', String(listWidth.value)) } catch { /* ignore */ }
}
onBeforeUnmount(() => {
  window.removeEventListener('pointermove', onResize)
})
</script>

<template>
  <div class="file-view-root">
    <!-- 顶部一行工具栏：搜索 / 筛选 / 批量处理（与切片、本体等面板的顶部工具栏一致） -->
    <div class="kt-toolbar file-top-toolbar">
      <div class="file-search-row">
        <div class="file-search">
          <i class="fa fa-search"></i>
          <input v-model="searchKw" :placeholder="store.locales=='zh' ? '搜索文件…' : 'Search files…'" />
          <i v-if="searchKw" class="fa fa-times-circle file-search-clear" @click="searchKw = ''"></i>
        </div>
        <button class="file-import-btn" :title="store.locales=='zh' ? '选择文件复制到知识库（同名保留原文件，不覆盖）' : 'Copy files into the knowledge base (never overwrites existing files)'" @click="onImportFiles && onImportFiles()">
          <i class="fa fa-plus-circle"></i> {{ store.locales=='zh' ? '导入' : 'Import' }}
        </button>
        <button
          v-if="normalizeState && (normalizeState.missing > 0 || normalizeState.converting)"
          class="file-quick-btn"
          :disabled="normalizeState.converting"
          :title="normalizeState.converting
            ? (normalizeState.convertingText || (store.locales=='zh' ? '正在规范化…' : 'Normalizing…'))
            : (store.locales=='zh' ? `批量将 ${normalizeState.missing} 个 PDF/Word 转为同名 Markdown` : `Convert ${normalizeState.missing} PDF/Word file(s) to Markdown`)"
          @click="onNormalizeFiles && onNormalizeFiles()"
        >
          <i class="fa" :class="normalizeState.converting ? 'fa-spinner fa-spin' : 'fa-file-code-o'"></i>
          <b v-if="normalizeState.missing > 0 && !normalizeState.converting">{{ normalizeState.missing }}</b>
        </button>
        <button
          v-if="summaryState && (summaryState.missing > 0 || summaryState.generating)"
          class="file-quick-btn"
          :disabled="summaryState.generating"
          :title="summaryState.generating
            ? (summaryState.generatingText || (store.locales=='zh' ? '正在生成摘要…' : 'Generating summaries…'))
            : (store.locales=='zh' ? `为 ${summaryState.missing} 个缺少摘要的文档批量生成摘要` : `Generate summaries for ${summaryState.missing} document(s) missing one`)"
          @click="onGenerateFileSummaries && onGenerateFileSummaries()"
        >
          <i class="fa" :class="summaryState.generating ? 'fa-spinner fa-spin' : 'fa-file-text-o'"></i>
          <b v-if="summaryState.missing > 0 && !summaryState.generating">{{ summaryState.missing }}</b>
        </button>
      </div>
      <div class="file-filter-row">
        <button class="file-chip" :class="{ on: filterMode === 'all' }" @click="filterMode = 'all'">{{ store.locales=='zh' ? '全部' : 'All' }} <b>{{ files.length }}</b></button>
        <button class="file-chip" :class="{ on: filterMode === 'attention' }" :title="store.locales=='zh' ? '有警告或失败的文件' : 'Files with warnings or errors'" @click="filterMode = 'attention'">{{ store.locales=='zh' ? '需处理' : 'Attention' }} <b>{{ attentionCount }}</b></button>
        <button class="file-chip" :class="{ on: filterMode === 'ready' }" @click="filterMode = 'ready'">{{ store.locales=='zh' ? '已就绪' : 'Ready' }} <b>{{ readyCount }}</b></button>
        <button class="file-chip" :class="{ on: filterMode === 'changed' }" @click="filterMode = 'changed'">{{ store.locales=='zh' ? '变更' : 'Changed' }} <b>{{ changedCount }}</b></button>
        <button class="file-chip" :class="{ on: filterMode === 'missing-md' }" @click="filterMode = 'missing-md'">{{ store.locales=='zh' ? '缺 md' : 'No md' }} <b>{{ missingMdCount }}</b></button>
        <select v-model="roleFilter" class="file-sort file-role-select" :title="store.locales=='zh' ? '按文件角色筛选' : 'Filter by role'">
          <option value="all">{{ store.locales=='zh' ? '角色' : 'Role' }}</option>
          <option value="original">{{ store.locales=='zh' ? '原始' : 'Source' }} ({{ roleCounts.original || 0 }})</option>
          <option value="converted">{{ store.locales=='zh' ? '转换稿' : 'Converted' }} ({{ roleCounts.converted || 0 }})</option>
          <option value="note">{{ store.locales=='zh' ? '笔记' : 'Note' }} ({{ roleCounts.note || 0 }})</option>
          <option value="derived">{{ store.locales=='zh' ? '派生' : 'Derived' }} ({{ roleCounts.derived || 0 }})</option>
          <option value="archive">{{ store.locales=='zh' ? '归档' : 'Archive' }} ({{ roleCounts.archive || 0 }})</option>
        </select>
        <select v-model="sortMode" class="file-sort" :title="store.locales=='zh' ? '排序' : 'Sort'">
          <option value="name">{{ store.locales=='zh' ? '名称' : 'Name' }}</option>
          <option value="time">{{ store.locales=='zh' ? '时间' : 'Time' }}</option>
          <option value="size">{{ store.locales=='zh' ? '大小' : 'Size' }}</option>
        </select>
      </div>
      <div class="file-select-row">
        <label class="file-select-all" style="padding:0px" :title="store.locales=='zh' ? '选择当前筛选出的全部文件' : 'Select all currently visible files'">
          <input type="checkbox" :checked="allVisibleSelected" @change="toggleSelectAllVisible(($event.target as HTMLInputElement).checked)" />
          <span>{{ store.locales=='zh' ? '全选当前' : 'Select visible' }}</span>
        </label>
        <span v-if="selectedCount" class="file-selected-count">{{ store.locales=='zh' ? `已选 ${selectedCount}` : `${selectedCount} selected` }}</span>
        <button v-if="selectedCount" class="file-batch-btn" :disabled="batchBusy" :title="store.locales=='zh' ? '把所选 PDF/Word 转换为缺失的同名 Markdown（已有转换稿的源文件会跳过）' : 'Convert selected PDF/Word sources that lack a Markdown note (sources with existing notes are skipped)'" @click="runBatch('convert')">
          <i class="fa" :class="batchBusy ? 'fa-spinner fa-spin' : 'fa-file-code-o'"></i> {{ store.locales=='zh' ? '转换' : 'Convert' }}
        </button>
        <button v-if="selectedCount" class="file-batch-btn" :disabled="batchBusy" :title="store.locales=='zh' ? '批量检查所选转换稿的源文档变化；差异逐个确认' : 'Check selected converted notes against their sources; review differences one by one'" @click="runBatch('check')">
          <i class="fa fa-refresh"></i> {{ store.locales=='zh' ? '检查转换稿' : 'Check notes' }}
        </button>
        <button v-if="selectedCount" class="file-batch-clear" :title="store.locales=='zh' ? '清除选择' : 'Clear selection'" @click="clearSelection()"><i class="fa fa-times"></i></button>
      </div>
      <span v-if="watchLabel" class="file-watch-chip" :class="{ on: fileWatchState?.active, off: fileWatchState && !fileWatchState.active }" :title="fileWatchState?.supported ? (fileWatchState.active ? (store.locales=='zh' ? '目录变化会自动刷新文件列表和当前预览' : 'Folder changes refresh the file list and current preview automatically') : (store.locales=='zh' ? '目录监听未启动，切回窗口时会检查文件变化' : 'Folder watch is not active; changes are checked on focus')) : (store.locales=='zh' ? '当前运行环境不支持目录实时监听' : 'Folder watch is not supported in this runtime')">
        <i class="fa fa-circle"></i> {{ watchLabel }}
      </span>
    </div>
    <div class="file-body">
    <!-- 左侧：搜索 / 筛选 / 文件列表，可拖动分隔条调整宽度 -->
    <aside class="file-list-pane" :style="{ width: listWidth + 'px' }">
      <!-- 导入/转换处理队列：失败可见、可重试；只保留当前会话状态 -->
      <div v-if="(fileJobs || []).length" class="file-jobs-panel" :class="{ hasFailed: jobSummary.failed > 0 }">
        <div class="file-jobs-head" @click="jobsOpen = !jobsOpen">
          <i class="fa" :class="jobSummary.running ? 'fa-spinner fa-spin' : jobSummary.failed ? 'fa-exclamation-triangle' : 'fa-tasks'"></i>
          <span>{{ store.locales=='zh' ? '处理队列' : 'Processing queue' }}</span>
          <span v-if="jobSummary.running" class="file-job-count running">{{ jobSummary.running }} {{ store.locales=='zh' ? '进行中' : 'running' }}</span>
          <span v-if="jobSummary.failed" class="file-job-count failed">{{ jobSummary.failed }} {{ store.locales=='zh' ? '失败' : 'failed' }}</span>
          <i class="fa fa-angle-down" :class="{ closed: !jobsOpen }"></i>
          <button v-if="(fileJobs || []).some(j => j.status === 'success' || j.status === 'skipped')" class="file-job-clear" :title="store.locales=='zh' ? '清除已完成/已跳过' : 'Clear finished/skipped'" @click.stop="onClearFileJobs && onClearFileJobs()"><i class="fa fa-eraser"></i></button>
        </div>
        <div v-if="jobsOpen" class="file-jobs-list scoll">
          <div v-for="job in fileJobs" :key="job.id" class="file-job-row" :class="'job-' + job.status">
            <i class="fa" :class="jobStatusIcon(job.status)"></i>
            <div class="file-job-main">
              <div class="file-job-name" :title="job.targetPath || job.sourcePath || job.name">{{ job.name }}</div>
              <div class="file-job-msg" :title="job.message">{{ job.message }}</div>
            </div>
            <button v-if="job.status === 'failed' && job.retryable" class="file-job-btn" :title="store.locales=='zh' ? '重试' : 'Retry'" @click="onRetryFileJob && onRetryFileJob(job)"><i class="fa fa-repeat"></i></button>
            <button v-if="job.status !== 'running' && job.status !== 'queued'" class="file-job-btn" :title="store.locales=='zh' ? '移除记录' : 'Dismiss'" @click="onDismissFileJob && onDismissFileJob(job.id)"><i class="fa fa-times"></i></button>
          </div>
        </div>
      </div>

      <!-- 缺失文件：可折叠，不再长期占用列表顶部 -->
      <div v-if="(missingFiles || []).length" class="file-missing-panel">
        <div class="file-missing-head" @click="missingOpen = !missingOpen">
          <i class="fa fa-exclamation-triangle"></i>
          <span>{{ store.locales=='zh' ? `缺失文件 ${(missingFiles || []).length}` : `Missing ${(missingFiles || []).length}` }}</span>
          <i class="fa" :class="missingOpen ? 'fa-angle-down' : 'fa-angle-right'" style="margin-left:auto;"></i>
          <i class="fa fa-trash file-missing-clean"
             :title="store.locales=='zh' ? '清理这些缺失文件的切片 / 问题 / 摘要（需确认）' : 'Clean up slices / questions / summaries of these missing files (asks for confirmation)'"
             @click.stop="onCleanupMissing && onCleanupMissing()"></i>
        </div>
        <div v-show="missingOpen" class="file-missing-list">
          <div v-for="(p, i) in (missingFiles || [])" :key="i" class="file-missing-item" :title="p">
            <i class="fa fa-file-o"></i>
            <span class="file-missing-name">{{ missingName(p) }}</span>
            <span class="file-missing-actions">
              <button :title="store.locales=='zh' ? '影响预览（切片/问题/实体）' : 'Impact preview'" @click.stop="onShowMissingImpact && onShowMissingImpact(p)"><i class="fa fa-eye"></i></button>
              <button :title="store.locales=='zh' ? '重新定位或从外部复制后重连' : 'Relink moved file (copies external files into the KB)'" @click.stop="onRelinkMissing && onRelinkMissing(p)"><i class="fa fa-folder-open-o"></i></button>
              <button :title="store.locales=='zh' ? '暂时忽略这个缺失提醒' : 'Ignore this missing reminder'" @click.stop="onIgnoreMissing && onIgnoreMissing(p)"><i class="fa fa-ban"></i></button>
            </span>
          </div>
          <div v-if="(ignoredMissingFiles || []).length" class="file-ignored-missing">
            <span>{{ store.locales=='zh' ? `已忽略 ${(ignoredMissingFiles || []).length} 个：` : `${(ignoredMissingFiles || []).length} ignored:` }}</span>
            <button v-for="p in ignoredMissingFiles" :key="p" :title="store.locales=='zh' ? '恢复提醒' : 'Restore reminder'" @click="onIgnoreMissing && onIgnoreMissing(p)"><i class="fa fa-undo"></i> {{ missingName(p) }}</button>
          </div>
        </div>
      </div>

      <div class="file-rows scoll">
        <div v-if="rows.length === 0" class="file-empty">
          <i class="fa fa-folder-open-o"></i>
          <span>{{ searchKw || filterMode !== 'all' ? (store.locales=='zh' ? '没有匹配的文件' : 'No matching files') : (store.locales=='zh' ? '当前文件夹没有文件' : 'No files') }}</span>
        </div>
        <div v-for="{ file, index } in rows" :key="file.path || index" :class="['file-row', { active: selectedFileIndex === index }]">
          <div
              @click="onPreview && onPreview(index)"
              @mouseenter="onShowTooltip && onShowTooltip($event, file)"
              @mouseleave="onHideTooltip && onHideTooltip()"
              class="file-name"
              :style="fileChangeNameStyle(file)"
          >
            <input class="file-select-box" type="checkbox" :checked="isSelected(file)" :title="store.locales=='zh' ? '选择此文件以批量处理' : 'Select file for batch actions'" @click.stop @change="toggleSelected(file, ($event.target as HTMLInputElement).checked)" />
            <i :class="store.icon(file.extension)"></i>
            <span class="file-label">{{ file.label }}</span>
            <i v-if="isMissingMd(file, files)" class="fa fa-exclamation-triangle" style="margin-left:2px;flex-shrink:0;"></i>
            <span v-if="fileChangeType(file)" class="file-change-badge" :class="'badge-' + fileChangeType(file)">{{ fileChangeBadgeText(file) }}</span>
            <button class="file-rename-btn" :title="store.locales=='zh' ? '重命名并自动修复内部链接' : 'Rename and automatically repair internal links'" @click.stop="onRenameFile && onRenameFile(file.path)"><i class="fa fa-i-cursor"></i></button>
          </div>
          <div class="file-meta" :title="file.path">
            <span>{{ formatSize(file.size) }}</span>
            <span v-if="file.mtime">{{ formatTime(file.mtime) }}</span>
            <span v-if="sliceStats?.[file.path]">{{ sliceStats[file.path].total }} {{ store.locales=='zh' ? '切片' : 'slices' }}</span>
            <span v-if="sliceStats?.[file.path]" :class="sliceStats[file.path].ready >= sliceStats[file.path].total ? 'meta-ok' : 'meta-warn'">
              {{ sliceStats[file.path].ready }}/{{ sliceStats[file.path].total }} {{ store.locales=='zh' ? '向量' : 'vec' }}
            </span>
          </div>
          <div class="file-badges">
            <span class="file-role-badge" :class="'role-' + healthOf(file).role" :title="store.locales=='zh' ? '文件角色：' + roleLabel(healthOf(file).role) : 'Role: ' + roleLabel(healthOf(file).role)"><i class="fa" :class="roleIcon(healthOf(file).role)"></i> {{ roleLabel(healthOf(file).role) }}</span>
            <span v-for="st in healthOf(file).states" :key="st.key" class="file-health-badge" :class="'health-' + st.level" :title="healthLabel(st, file)"><i class="fa" :class="st.level === 'ok' ? 'fa-check-circle' : st.level === 'error' ? 'fa-times-circle' : st.level === 'warn' ? 'fa-exclamation-circle' : 'fa-info-circle'"></i> {{ healthLabel(st, file) }}</span>
            <button v-if="hasConvertedSource(file)" class="file-converted-check" :title="store.locales=='zh' ? '检查原文档是否更新；只预览差异，不自动覆盖笔记' : 'Check source changes; preview differences before overwriting'" @click.stop="onCheckConverted && onCheckConverted(file.path)"><i class="fa fa-refresh"></i> {{ store.locales=='zh' ? '检查更新' : 'Check source' }}</button>
          </div>
        </div>
      </div>
    </aside>

    <!-- 可拖动分隔条 -->
    <div class="file-splitter" @pointerdown.prevent="startResize" :title="store.locales=='zh' ? '拖动调整列表宽度' : 'Drag to resize'"></div>

    <!-- 右侧：当前文件头部 + 摘要 + 预览 -->
    <main class="file-preview-pane">
      <div v-if="currentFile" class="file-preview-head">
        <div class="file-preview-title" :title="currentFile.path">
          <i :class="store.icon(currentFile.extension)"></i>
          <b>{{ currentFile.label }}</b>
        </div>
        <div class="file-preview-meta">
          <span v-if="currentFile.size != null">{{ formatSize(currentFile.size) }}</span>
          <span v-if="currentFile.mtime">{{ formatTime(currentFile.mtime) }}</span>
          <span v-if="currentStats">{{ currentStats.total }} {{ store.locales=='zh' ? '切片' : 'slices' }}</span>
          <span v-if="currentStats" :class="currentStats.ready >= currentStats.total ? 'meta-ok' : 'meta-warn'">{{ currentStats.ready }}/{{ currentStats.total }} {{ store.locales=='zh' ? '向量化' : 'embedded' }}</span>
          <button class="file-preview-action" :title="store.locales=='zh' ? '查看该文件的导入、转换、重命名与链接修复记录' : 'View import, conversion, rename and link-repair history'" @click="historyOpen = true"><i class="fa fa-history"></i> {{ store.locales=='zh' ? '历史' : 'History' }}</button>
          <button class="file-preview-action" :title="store.locales=='zh' ? '重命名并自动修复内部链接' : 'Rename and automatically repair internal links'" @click="onRenameFile && onRenameFile(currentFile.path)"><i class="fa fa-i-cursor"></i> {{ store.locales=='zh' ? '重命名' : 'Rename' }}</button>
          <button
            v-if="canToggleCodeEdit"
            class="file-preview-action"
            :title="codeEditMode ? (store.locales=='zh' ? '切换到只读浏览' : 'Switch to read-only view') : (store.locales=='zh' ? '切换到代码编辑视图' : 'Switch to code editor')"
            @click="toggleCodeEdit"
          >
            <i class="fa" :class="codeEditMode ? 'fa-eye' : 'fa-pencil'"></i>
            {{ codeEditMode ? (store.locales=='zh' ? '浏览' : 'View') : (store.locales=='zh' ? '编辑' : 'Edit') }}
          </button>
        </div>
      </div>
      <!-- 文件摘要：可折叠，长摘要不挤压预览 -->
      <div v-if="currentFileSummary" class="file-summary-panel">
        <div class="file-summary-head" @click="summaryOpen = !summaryOpen">
          <i class="fa fa-file-text-o"></i>
          <span>{{ store.locales=='zh' ? '文件摘要' : 'File Summary' }}</span>
          <i class="fa" :class="summaryOpen ? 'fa-angle-down' : 'fa-angle-right'" style="margin-left:auto;"></i>
        </div>
        <div v-show="summaryOpen" class="file-summary-body scoll">{{ currentFileSummary }}</div>
      </div>
      <div class="file-preview-body scoll">
        <div v-if="previewLoading" class="file-preview-loading">
          <div class="file-skeleton"></div>
          <div class="file-skeleton short"></div>
          <div class="file-skeleton"></div>
          <span>{{ store.locales=='zh' ? '正在读取文件…' : 'Loading file…' }}</span>
        </div>
        <div v-else-if="codeEditMode" class="file-code-edit">
          <div class="file-code-bar">
            <span class="file-code-bar-name" :title="currentFile?.path"><i class="fa fa-code"></i>{{ currentFile?.label || '' }}</span>
            <span v-if="codeDirty" class="file-code-dirty">{{ store.locales=='zh' ? '未保存' : 'Unsaved' }}</span>
            <span class="file-code-bar-actions">
              <button class="file-code-btn" :disabled="!codeDirty || codeSaving" @click="cancelCodeEdit">{{ store.locales=='zh' ? '取消' : 'Cancel' }}</button>
              <button class="file-code-btn primary" :disabled="!codeDirty || codeSaving" @click="saveCodeEdit">
                <i class="fa" :class="codeSaving ? 'fa-spinner fa-spin' : 'fa-save'"></i>{{ codeSaving ? (store.locales=='zh' ? '保存中…' : 'Saving…') : (store.locales=='zh' ? '保存' : 'Save') }}
              </button>
            </span>
          </div>
          <textarea
            v-model="codeDraft"
            class="file-code-textarea scoll"
            wrap="off"
            spellcheck="false"
            autocapitalize="off"
            autocomplete="off"
            :disabled="codeSaving"
            @keydown.ctrl.s.prevent="saveCodeEdit"
            @keydown.meta.s.prevent="saveCodeEdit"
          ></textarea>
          <div v-if="codeError" class="file-code-error"><i class="fa fa-exclamation-triangle"></i>{{ codeError }}</div>
        </div>
        <pre v-else-if="isCodeFile(currentFile)" class="file-code-preview scoll">{{ previewContent }}</pre>
        <PdfViewer
            v-else-if="isPdfFile(currentFile?.extension)"
            :path="currentFile?.path"
        />
        <md_read
            v-else-if="isWordFile(currentFile?.extension)"
            :content="previewContent"
            :path="currentFile?.path"
        />
        <md_read v-else :content="previewContent" :path="currentFile?.path"/>
      </div>
    </main>
    </div>

    <!-- 悬浮提示（hover 触发，不再跟随 mousemove） -->
    <div v-if="tooltipVisible && tooltipData" class="tree-tooltip" :style="{ left: tooltipPos.x + 'px', top: tooltipPos.y + 'px' }">
      <div class="tooltip-name">{{ tooltipData.label }}</div>
      <div v-if="tooltipData.size != null">{{ store.locales=='zh'?'大小':'Size' }}: {{ formatSize(tooltipData.size) }}</div>
      <div v-if="tooltipData.mtime">{{ store.locales=='zh'?'修改时间':'Modified' }}: {{ formatTime(tooltipData.mtime) }}</div>
      <div v-if="isMissingMd(tooltipData, files)" style="color:#F56C6C;">
        <i class="fa fa-exclamation-triangle"></i> {{ store.locales=='zh'?'缺少同名 Markdown 文档':'Missing matching Markdown file' }}
      </div>
    </div>

    <!-- 转换稿差异确认：源文件变化不自动覆盖 Markdown -->
    <div v-if="conversionReview" class="file-diff-overlay" @click.self="onDismissConversion && onDismissConversion()">
      <div class="file-diff-dialog">
        <div class="file-diff-head">
          <i class="fa fa-code-fork"></i>
          <span>{{ store.locales=='zh' ? '转换稿差异预览' : 'Converted-note diff preview' }}</span>
          <button class="file-job-btn" :title="store.locales=='zh' ? '稍后处理' : 'Later'" @click="onDismissConversion && onDismissConversion()"><i class="fa fa-times"></i></button>
        </div>
        <div class="file-diff-summary">
          <i class="fa fa-file-code-o"></i>
          <span :title="conversionReview.targetPath">{{ missingName(conversionReview.targetPath) }}</span>
          <span class="file-diff-stat">{{ store.locales=='zh' ? '当前' : 'Current' }} {{ conversionReview.stats.oldLines }} {{ store.locales=='zh' ? '行' : 'lines' }} → {{ store.locales=='zh' ? '新稿' : 'New' }} {{ conversionReview.stats.newLines }} {{ store.locales=='zh' ? '行' : 'lines' }}</span>
        </div>
        <div class="file-diff-warning" :class="{ safe: conversionReview.mode === 'outdated' }">
          <i class="fa" :class="conversionReview.mode === 'outdated' ? 'fa-check-circle' : 'fa-exclamation-triangle'"></i>
          <span v-if="store.locales=='zh'">
            {{ conversionReview.mode === 'outdated'
              ? '当前 Markdown 仍是上次生成的转换稿，原文档已有新版本，可安全更新。旧稿会在 .kb 中备份一份。'
              : '当前 Markdown 已与上次生成的转换稿不同（可能经过人工编辑），不能自动覆盖。请查看左右差异后选择保留当前笔记或备份后覆盖。' }}
          </span>
          <span v-else>
            {{ conversionReview.mode === 'outdated'
              ? 'The Markdown still matches the last generated draft and the source has changed. It is safe to update; the old draft will be backed up in the .kb.'
              : 'The Markdown differs from the last generated draft (possibly manually edited). Review both sides before choosing Keep or Back up & overwrite.' }}
          </span>
        </div>
        <div class="file-diff-columns">
          <div class="file-diff-col">
            <div class="file-diff-col-title"><i class="fa fa-file-text-o"></i> {{ store.locales=='zh' ? '当前笔记（不会直接改动）' : 'Current note (unchanged for now)' }}</div>
            <pre class="file-diff-text scoll">{{ conversionReview.oldContent.slice(0, 30000) || (store.locales=='zh' ? '（空）' : '(empty)') }}</pre>
          </div>
          <div class="file-diff-col new">
            <div class="file-diff-col-title"><i class="fa fa-magic"></i> {{ store.locales=='zh' ? '从原文档重新生成的新稿' : 'New draft from source' }}</div>
            <pre class="file-diff-text scoll">{{ conversionReview.newContent.slice(0, 30000) || (store.locales=='zh' ? '（空）' : '(empty)') }}</pre>
          </div>
        </div>
        <div class="file-diff-foot">
        <span class="file-diff-hint">{{ store.locales=='zh' ? '写入新稿后请在「处理」面板运行「处理知识库」刷新切片、摘要和本体。' : 'After updating, run Process knowledge base from the Processing panel to refresh slices, summaries and ontology.' }}</span>
          <span class="file-diff-spacer"></span>
          <button class="file-diff-btn" @click="onResolveConversion && onResolveConversion('keep')"><i class="fa fa-shield"></i> {{ store.locales=='zh' ? '保留当前笔记' : 'Keep current note' }}</button>
          <button class="file-diff-btn primary" @click="onResolveConversion && onResolveConversion('update')"><i class="fa fa-save"></i> {{ store.locales=='zh' ? '备份旧稿并更新' : 'Back up & update' }}</button>
        </div>
      </div>
    </div>

    <!-- 文件级历史时间线 -->
    <div v-if="historyOpen && currentFile" class="file-diff-overlay" @click.self="historyOpen = false">
      <div class="file-diff-dialog file-history-dialog">
        <div class="file-diff-head">
          <i class="fa fa-history"></i>
          <span>{{ store.locales=='zh' ? '文件历史' : 'File history' }} · {{ currentFile.label }}</span>
          <button class="file-job-btn" :title="store.locales=='zh' ? '关闭' : 'Close'" @click="historyOpen = false"><i class="fa fa-times"></i></button>
        </div>
        <div class="file-history-sub">
          <i class="fa fa-clock-o"></i>
          {{ store.locales=='zh' ? '导入、转换、重命名、链接修复和外部修改都会记录在这里；时间线随知识库保存。' : 'Imports, conversions, renames, link repairs and external edits are recorded here and saved with the knowledge base.' }}
        </div>
        <div v-if="currentRevisions.length" class="file-revision-section">
          <div class="file-revision-title">
            <i class="fa fa-files-o"></i>
            <span>{{ store.locales=='zh' ? '文档修订' : 'Document revisions' }}</span>
            <span class="file-revision-count">{{ currentRevisions.length }} {{ store.locales=='zh' ? '份快照' : 'snapshots' }}</span>
          </div>
          <div class="file-revision-list">
            <div v-for="rev in currentRevisions" :key="rev.id" class="file-revision-row" :class="{ active: selectedRevisionId === rev.id }">
              <i class="fa fa-file-text-o"></i>
              <div class="file-revision-main">
                <b>{{ rev.reason }}</b>
                <span>{{ formatTime(rev.at) }} · {{ revisionSize(rev) }} · {{ revisionStats(rev).oldLines }} → {{ revisionStats(rev).newLines }} {{ store.locales=='zh' ? '行' : 'lines' }}</span>
              </div>
              <button class="file-job-btn" @click="selectedRevisionId = selectedRevisionId === rev.id ? '' : rev.id">{{ selectedRevisionId === rev.id ? (store.locales=='zh' ? '收起' : 'Hide') : (store.locales=='zh' ? '预览' : 'Preview') }}</button>
              <button class="file-job-btn" :disabled="!revisionStats(rev).changed" :title="store.locales=='zh' ? '把文件内容恢复为这份快照（当前内容会先备份为新快照）' : 'Restore the file to this snapshot (current content is backed up first)'" @click="onRollbackRevision?.(rev, currentFile)">{{ store.locales=='zh' ? '恢复' : 'Restore' }}</button>
            </div>
          </div>
          <pre v-if="selectedRevision" class="file-revision-preview scoll">{{ selectedRevision.content }}</pre>
        </div>
        <div class="file-history-body scoll">
          <div v-if="!currentHistory.length" class="file-history-empty">
            <i class="fa fa-history"></i>
            <span>{{ store.locales=='zh' ? '这个文件还没有历史记录' : 'No history recorded for this file yet' }}</span>
          </div>
          <div v-for="ev in currentHistory" :key="ev.id" class="file-history-item">
            <span class="file-history-dot"><i class="fa" :class="historyMeta(ev.type).icon"></i></span>
            <div class="file-history-main">
              <div class="file-history-head">
                <b>{{ historyTypeLabel(ev.type) }}</b>
                <span class="file-history-time">{{ formatTime(ev.at) }}</span>
              </div>
              <div class="file-history-msg">{{ ev.message }}</div>
              <div v-if="ev.detail" class="file-history-detail">{{ ev.detail }}</div>
              <div v-if="ev.fromPath || ev.toPath" class="file-history-path" :title="`${ev.fromPath || ''}${ev.fromPath && ev.toPath ? ' → ' : ''}${ev.toPath || ''}`">
                <i v-if="ev.fromPath" class="fa fa-folder-o"></i> {{ ev.fromPath ? missingName(ev.fromPath) : '' }}
                <template v-if="ev.fromPath && ev.toPath"> → </template>
                {{ ev.toPath ? missingName(ev.toPath) : '' }}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.file-view-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  width: 100%;
  box-sizing: border-box;
  padding: 0;
  gap: 0;
  align-items: stretch;
  container-type: inline-size;
}
.file-body {
  flex: 1 1 0;
  min-height: 0;
  min-width: 0;
  display: flex;
  align-items: stretch;
  overflow: hidden;
  box-sizing: border-box;
  padding: 5px;
}
.file-top-toolbar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 5px;
  min-width: 0;
  width: 100%;
  padding: 4px 6px;
  border: 0;
  border-bottom: 1px solid var(--borderColor);
  border-radius: 0;
  background: transparent;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  box-sizing: border-box;
}
.file-list-pane {
  height: 100%;
  min-width: 220px;
  max-width: 440px;
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 6px;
  box-sizing: border-box;
  border: 1px solid var(--borderColor);
  border-radius: 5px;
  overflow: hidden;
  user-select: none;
}
.file-search {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 29px;
  padding: 0 6px;
  border: 1px solid var(--borderColor);
  border-radius: 4px;
  background: var(--backgroundColor);
  color: var(--fontColor);
}
.file-search input { flex: 1; min-width: 0; border: 0; outline: none; background: transparent; color: var(--fontColor); font-size: 12px; }
.file-search .fa { font-size: 12px; opacity: .65; flex-shrink: 0; }
.file-search-clear { cursor: pointer; }
.file-filter-row { display: flex; align-items: center; gap: 4px; flex-wrap: nowrap; flex: 0 0 auto; }
.file-chip {
  height: 29px;
  padding: 0 7px;
  border: 1px solid var(--borderColor);
  border-radius: 4px;
  background: transparent;
  color: var(--fontColor);
  font-size: 10px;
  flex: 0 0 auto;
  cursor: pointer;
  white-space: nowrap;
}
.file-chip b { font-weight: 500; opacity: .55; }
.file-chip.on { border-color: var(--fontActiveColor); color: var(--fontActiveColor); background: var(--menuActiveColor); }
.file-sort {
  height: 29px;
  margin: 0px;
  max-width: 76px;
  border: 1px solid var(--borderColor);
  border-radius: 4px;
  background: var(--backgroundColor);
  color: var(--fontColor);
  font-size: 10px;
  outline: none;
}
.file-rows { flex: 1; min-height: 0; overflow-y: auto; }
.file-empty { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 24px 8px; font-size: 11px; color: var(--borderColor); }
.file-empty .fa { font-size: 18px; }
.file-splitter { width: 5px; flex: 0 0 5px; cursor: col-resize; position: relative; }
.file-splitter::after { content: ''; position: absolute; top: 8px; bottom: 8px; left: 2px; width: 1px; background: var(--borderColor); opacity: .55; }
.file-splitter:hover::after { background: var(--fontActiveColor); opacity: 1; }
.file-preview-pane { flex: 1; min-width: 0; height: 100%; display: flex; flex-direction: column; gap: 5px; box-sizing: border-box; }
.file-preview-head {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 5px 7px;
  border: 1px solid var(--borderColor);
  border-radius: 5px;
  background: var(--menuColor);
}
.file-preview-title { display: flex; align-items: center; gap: 5px; min-width: 0; font-size: 11px; color: var(--fontColor); }
.file-preview-title b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.file-preview-title .fa { color: var(--fontActiveColor); flex-shrink: 0; }
.file-preview-meta { margin-left: auto; display: flex; align-items: center; gap: 7px; flex-shrink: 0; font-size: 9px; color: var(--fontColor); opacity: .62; white-space: nowrap; }
.meta-ok { color: #3fb950; opacity: .95; }
.meta-warn { color: #d29922; opacity: .95; }
.file-preview-body { flex: 1; min-height: 0; border: 1px solid var(--borderColor); border-radius: 5px; overflow: auto; box-sizing: border-box; position: relative; }
.file-code-edit { height: 100%; min-height: 0; display: flex; flex-direction: column; background: var(--backgroundColor); }
.file-code-bar { flex: 0 0 auto; display: flex; align-items: center; gap: 7px; min-width: 0; padding: 5px 8px; border-bottom: 1px solid var(--borderColor); background: var(--menuColor); font-size: 10px; }
.file-code-bar-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.file-code-bar-name i { margin-right: 4px; opacity: .6; }
.file-code-dirty { flex: 0 0 auto; color: #E6A23C; font-size: 9px; }
.file-code-bar-actions { margin-left: auto; display: flex; align-items: center; gap: 4px; flex: 0 0 auto; }
.file-code-btn { display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 7px; border: 1px solid var(--borderColor); border-radius: 4px; background: transparent; color: var(--fontColor); font: inherit; font-size: 10px; cursor: pointer; }
.file-code-btn:hover:not(:disabled) { border-color: var(--fontActiveColor); color: var(--fontActiveColor); }
.file-code-btn.primary { border-color: var(--fontActiveColor); background: var(--fontActiveColor); color: var(--backgroundColor); }
.file-code-btn.primary:hover:not(:disabled) { color: var(--backgroundColor); opacity: .9; }
.file-code-btn:disabled { opacity: .42; cursor: not-allowed; }
.file-code-textarea { flex: 1; min-height: 0; width: 100%; box-sizing: border-box; resize: none; border: 0; outline: none; padding: 9px 10px; background: var(--backgroundColor); color: var(--fontColor); font: 12px/1.55 Consolas, "Cascadia Mono", Menlo, monospace; white-space: pre; tab-size: 2; overflow: auto; }
.file-code-preview { margin: 0; padding: 10px; min-height: 0; white-space: pre; overflow: auto; background: var(--backgroundColor); color: var(--fontColor); font: 12px/1.55 Consolas, "Cascadia Mono", Menlo, monospace; }
.file-code-error { flex: 0 0 auto; padding: 5px 8px; border-top: 1px solid color-mix(in srgb, #d14343 35%, var(--borderColor)); background: color-mix(in srgb, #d14343 7%, transparent); color: #d14343; font-size: 10px; }
.file-code-error i { margin-right: 4px; }
.file-preview-loading {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 16px;
  font-size: 10px;
  color: var(--borderColor);
}
.file-skeleton { height: 12px; width: 82%; border-radius: 4px; background: var(--menuActiveColor); opacity: .55; animation: filePulse 1.2s ease-in-out infinite; }
.file-skeleton.short { width: 48%; }
@keyframes filePulse { 0%, 100% { opacity: .35; } 50% { opacity: .7; } }

.file-row {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin-bottom: 4px;
  padding: 4px 5px;
  border-radius: 4px;
  border: 1px solid transparent;
}
.file-row.active { background: var(--menuColor); border-color: var(--borderColor); }
.file-name { display: flex; align-items: center; gap: 3px; min-width: 0; cursor: pointer; }
.file-meta { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 9px; color: var(--fontColor); opacity: .5; white-space: nowrap; overflow: hidden; }
.file-meta span { overflow: hidden; text-overflow: ellipsis; }
.file-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.file-change-badge {
  margin-left: 4px;
  font-size: 9px;
  line-height: 1.4;
  padding: 0 4px;
  border-radius: 3px;
  color: var(--fontColor);
  flex-shrink: 0;
  vertical-align: 1px;
}
.file-change-badge.badge-added { background: #4CAF50; }
.file-change-badge.badge-modified { background: var(--menuActiveColor); }
.file-change-badge.badge-deleted { background: #F56C6C; }

/* ===== 缺失文件面板（知识库记录但当前文件夹没有） ===== */
.file-missing-panel {
  border: 1px dashed #F56C6C; border-radius: 5px;
  padding: 4px 6px; margin-bottom: 6px; font-size: 11px;
}
.file-missing-head {
  display: flex; align-items: center; gap: 4px; color: #F56C6C; font-weight: 600;
}
.file-missing-clean { margin-left: auto; cursor: pointer; }
.file-missing-clean:hover { color: var(--fontActiveColor); }
.file-missing-list { max-height: 132px; overflow-y: auto; margin-top: 3px; }
.file-missing-item { color: var(--fontColor); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.file-missing-note { color: var(--borderColor); margin-top: 3px; }
.tree-tooltip {
  position: fixed;
  z-index: 99999;
  background: var(--menuColor);
  color: var(--fontColor);
  font-size: 12px;
  line-height: 1.8;
  white-space: nowrap;
  padding: 6px 10px;
  border-radius: 4px;
  box-shadow: 0 2px 10px rgba(0, 0, 0, .25);
  pointer-events: none;
  max-width: calc(60vw / var(--ui-zoom, 1));
}
.tooltip-name {
  white-space: normal;
  word-break: break-all;
  font-weight: bold;
  color: var(--fontColor);
}
.file-summary-panel {
  border: 1px solid var(--borderColor);
  border-radius: 5px;
  padding: 6px 8px;
  flex-shrink: 0;
  max-height: 160px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: var(--backgroundColor);
}
.file-summary-head {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 500;
  color: var(--fontActiveColor);
  margin-bottom: 4px;
  user-select: none;
}
.file-summary-head .fa { font-size: 11px; }
.file-summary-body {
  font-size: 11px;
  line-height: 1.6;
  color: var(--fontColor);
  white-space: pre-wrap;
  word-break: break-word;
  overflow-y: auto;
  max-height: 116px;
}
/* ===== 文件管理增强：导入队列 / 角色与健康 / 重连 / 差异确认 ===== */
.file-search-row { display: flex; align-items: center; gap: 4px; min-width: 190px; flex: 1 1 180px; max-width: 320px; }
.file-search-row .file-search { flex: 1; min-width: 0; }
.file-top-toolbar .file-sort { margin-left: 0; }
  .file-import-btn { flex: 0 0 auto; height: 29px; margin: 0; padding: 0 8px; display: inline-flex; align-items: center; gap: 4px; border: 1px solid color-mix(in srgb, var(--fontActiveColor) 42%, var(--borderColor)); border-radius: 5px; background: color-mix(in srgb, var(--fontActiveColor) 9%, transparent); color: var(--fontActiveColor); font-size: 10.5px; cursor: pointer; white-space: nowrap; }
  .file-import-btn:hover { background: color-mix(in srgb, var(--fontActiveColor) 16%, transparent); }
  .file-quick-btn { flex: 0 0 auto; height: 29px; margin: 0; padding: 0 6px; display: inline-flex; align-items: center; gap: 3px; border: 1px solid var(--borderColor); border-radius: 5px; background: transparent; color: var(--fontColor); font-size: 10px; cursor: pointer; white-space: nowrap; }
  .file-quick-btn:hover:not(:disabled) { border-color: var(--fontActiveColor); color: var(--fontActiveColor); }
  .file-quick-btn:disabled { opacity: .5; cursor: default; }
  .file-quick-btn b { font-weight: 600; opacity: .75; }
.file-role-select { max-width: 105px; margin-left: 0; }
.file-jobs-panel { flex-shrink: 0; border: 1px solid color-mix(in srgb, var(--fontActiveColor) 28%, var(--borderColor)); border-radius: 5px; padding: 4px 6px; margin-bottom: 5px; font-size: 10px; background: color-mix(in srgb, var(--fontActiveColor) 4%, var(--backgroundColor)); }
.file-jobs-panel.hasFailed { border-color: color-mix(in srgb, #F56C6C 45%, var(--borderColor)); }
.file-jobs-head { display: flex; align-items: center; gap: 4px; cursor: pointer; user-select: none; }
.file-jobs-head > .fa:last-of-type { margin-left: auto; opacity: .55; transition: transform .15s; }
.file-jobs-head > .fa:last-of-type.closed { transform: rotate(-90deg); }
.file-job-count { font-size: 9px; padding: 0 4px; border-radius: 6px; }
.file-job-count.running { color: var(--fontActiveColor); background: color-mix(in srgb, var(--fontActiveColor) 12%, transparent); }
.file-job-count.failed { color: #F56C6C; background: color-mix(in srgb, #F56C6C 12%, transparent); }
.file-job-clear, .file-job-btn { width: 20px; height: 20px; margin: 0; padding: 0; border: none; border-radius: 3px; background: transparent; color: var(--fontColor); font-size: 10px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; opacity: .65; flex: 0 0 20px; }
.file-job-clear:hover, .file-job-btn:hover { opacity: 1; color: var(--fontActiveColor); background: color-mix(in srgb, var(--fontColor) 8%, transparent); }
.file-jobs-list { margin-top: 4px; max-height: 126px; overflow-y: auto; }
.file-job-row { display: flex; align-items: flex-start; gap: 5px; padding: 3px 1px; border-top: 1px dashed var(--borderColor); }
.file-job-row:first-child { border-top: none; }
.file-job-row > .fa { width: 12px; margin-top: 2px; flex: 0 0 12px; font-size: 10px; text-align: center; opacity: .55; }
.file-job-row.job-success > .fa { color: #3fb950; opacity: 1; }
.file-job-row.job-failed > .fa { color: #F56C6C; opacity: 1; }
.file-job-row.job-running > .fa { color: var(--fontActiveColor); opacity: 1; }
.file-job-row.job-skipped > .fa { color: #d29922; opacity: 1; }
.file-job-main { flex: 1; min-width: 0; }
.file-job-name { font-size: 10px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.file-job-msg { margin-top: 1px; font-size: 9px; opacity: .62; line-height: 1.35; word-break: break-word; }
.file-job-row.job-failed .file-job-msg { color: #F56C6C; opacity: .95; }
.file-missing-item { display: flex; align-items: center; gap: 4px; min-height: 20px; }
.file-missing-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.file-missing-actions { display: inline-flex; align-items: center; gap: 1px; flex: 0 0 auto; }
.file-missing-actions button, .file-ignored-missing button { margin: 0; padding: 0 3px; height: 19px; border: none; border-radius: 3px; background: transparent; color: var(--fontColor); font-size: 10px; cursor: pointer; opacity: .68; }
.file-missing-actions button:hover, .file-ignored-missing button:hover { opacity: 1; color: var(--fontActiveColor); background: color-mix(in srgb, var(--fontColor) 8%, transparent); }
.file-ignored-missing { display: flex; flex-wrap: wrap; align-items: center; gap: 3px; margin-top: 4px; padding-top: 4px; border-top: 1px dashed var(--borderColor); font-size: 9px; opacity: .65; }
.file-ignored-missing button { max-width: 120px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.file-badges { display: flex; flex-wrap: wrap; align-items: center; gap: 3px; margin-top: 1px; }
.file-role-badge, .file-health-badge { display: inline-flex; align-items: center; gap: 2px; padding: 0 4px; border-radius: 3px; font-size: 8.5px; line-height: 15px; white-space: nowrap; }
.file-role-badge { color: var(--fontActiveColor); background: color-mix(in srgb, var(--fontActiveColor) 10%, transparent); }
.file-role-badge.role-converted { color: #009688; background: rgba(0, 150, 136, .12); }
.file-role-badge.role-note { color: #4CAF50; background: rgba(76, 175, 80, .12); }
.file-role-badge.role-derived { color: #9C27B0; background: rgba(156, 39, 176, .12); }
.file-role-badge.role-archive { color: #9E9E9E; background: rgba(158, 158, 158, .14); }
.file-health-badge { background: color-mix(in srgb, var(--fontColor) 7%, transparent); opacity: .82; }
.file-health-badge.health-ok { color: #3fb950; background: rgba(63, 185, 80, .1); }
.file-health-badge.health-warn { color: #d29922; background: rgba(210, 153, 34, .1); }
.file-health-badge.health-error { color: #F56C6C; background: rgba(245, 108, 108, .12); }
.file-health-badge.health-info { opacity: .58; }
.file-converted-check { margin-left: auto; display: inline-flex; align-items: center; gap: 3px; height: 17px; padding: 0 5px; border: 1px solid var(--borderColor); border-radius: 3px; background: transparent; color: var(--fontColor); font-size: 8.5px; cursor: pointer; opacity: .7; }
.file-converted-check:hover { opacity: 1; color: var(--fontActiveColor); border-color: var(--fontActiveColor); }
.file-diff-overlay { position: fixed; inset: 0; z-index: 100000; display: flex; align-items: center; justify-content: center; padding: 20px; background: rgba(0, 0, 0, .48); }
.file-diff-dialog { width: min(1080px, 94vw); max-height: min(760px, 88vh); display: flex; flex-direction: column; border: 1px solid var(--borderColor); border-radius: 8px; background: var(--backgroundColor); color: var(--fontColor); box-shadow: 0 16px 48px rgba(0, 0, 0, .42); overflow: hidden; }
.file-diff-head { flex: 0 0 auto; display: flex; align-items: center; gap: 6px; padding: 8px 10px; border-bottom: 1px solid var(--borderColor); background: var(--menuColor); font-size: 12px; font-weight: 650; color: var(--fontActiveColor); }
.file-diff-head .file-job-btn { margin-left: auto; }
.file-diff-summary { flex: 0 0 auto; display: flex; align-items: center; gap: 6px; padding: 6px 10px 0; font-size: 10px; min-width: 0; }
.file-diff-summary > span:nth-child(2) { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.file-diff-stat { margin-left: auto; opacity: .62; white-space: nowrap; font-variant-numeric: tabular-nums; }
.file-diff-warning { flex: 0 0 auto; display: flex; gap: 6px; align-items: flex-start; margin: 7px 10px; padding: 6px 8px; border-radius: 5px; font-size: 10px; line-height: 1.5; color: #d29922; background: rgba(210, 153, 34, .09); border: 1px solid rgba(210, 153, 34, .25); }
.file-diff-warning.safe { color: #3fb950; background: rgba(63, 185, 80, .08); border-color: rgba(63, 185, 80, .25); }
.file-diff-warning > i { margin-top: 2px; flex: 0 0 auto; }
.file-diff-columns { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 8px; padding: 0 10px; }
.file-diff-col { min-width: 0; min-height: 0; display: flex; flex-direction: column; border: 1px solid var(--borderColor); border-radius: 5px; overflow: hidden; }
.file-diff-col.new { border-color: color-mix(in srgb, #3fb950 40%, var(--borderColor)); }
.file-diff-col-title { flex: 0 0 auto; padding: 5px 7px; background: var(--menuColor); font-size: 10px; font-weight: 600; }
.file-diff-text { flex: 1; min-height: 160px; max-height: 46vh; margin: 0; padding: 8px; overflow: auto; white-space: pre-wrap; word-break: break-word; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 10px; line-height: 1.55; color: var(--fontColor); background: var(--backgroundColor); }
.file-diff-col.new .file-diff-text { background: color-mix(in srgb, #3fb950 4%, var(--backgroundColor)); }
.file-diff-foot { flex: 0 0 auto; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 9px 10px; margin-top: 8px; border-top: 1px solid var(--borderColor); background: var(--menuColor); }
.file-diff-hint { font-size: 9px; opacity: .6; max-width: 420px; line-height: 1.45; }
.file-diff-spacer { flex: 1; }
.file-diff-btn { height: 27px; margin: 0; padding: 0 10px; display: inline-flex; align-items: center; gap: 4px; border: 1px solid var(--borderColor); border-radius: 4px; background: var(--backgroundColor); color: var(--fontColor); font-size: 10px; cursor: pointer; }
.file-diff-btn:hover { border-color: var(--fontActiveColor); color: var(--fontActiveColor); }
.file-diff-btn.primary { border-color: color-mix(in srgb, #3fb950 50%, var(--borderColor)); color: #3fb950; }

/* ===== 多选批量处理 / 重命名 / 实时监听 / 文件历史 ===== */
.file-select-row { display: flex; align-items: center; gap: 4px; min-height: 29px; flex-wrap: nowrap; flex: 0 0 auto; }
.file-select-all { display: inline-flex; align-items: center; gap: 3px; font-size: 10px; color: var(--fontColor); opacity: .72; cursor: pointer; white-space: nowrap; }
.file-select-all input, .file-select-box { width: 12px; height: 12px; margin: 0; padding: 0; flex: 0 0 12px; accent-color: var(--fontActiveColor); cursor: pointer; }
.file-selected-count { font-size: 9px; color: var(--fontActiveColor); white-space: nowrap; }
.file-batch-btn { display: inline-flex; align-items: center; gap: 3px; height: 29px; margin: 0; padding: 0 7px; border: 1px solid color-mix(in srgb, var(--fontActiveColor) 35%, var(--borderColor)); border-radius: 4px; background: transparent; color: var(--fontActiveColor); font-size: 10px; cursor: pointer; white-space: nowrap; }
.file-batch-btn:hover:not(:disabled) { background: color-mix(in srgb, var(--fontActiveColor) 10%, transparent); }
.file-batch-btn:disabled { opacity: .45; cursor: default; }
.file-batch-clear { width: 20px; height: 20px; margin: 0; padding: 0; border: none; background: transparent; color: var(--fontColor); opacity: .55; cursor: pointer; font-size: 10px; }
.file-batch-clear:hover { opacity: 1; color: #F56C6C; }
.file-select-box { margin-right: 1px; }
.file-rename-btn { margin-left: auto; width: 18px; height: 18px; flex: 0 0 18px; padding: 0; border: none; border-radius: 3px; background: transparent; color: var(--fontColor); font-size: 9px; opacity: .35; cursor: pointer; }
.file-name:hover .file-rename-btn { opacity: .85; }
.file-rename-btn:hover { opacity: 1 !important; color: var(--fontActiveColor); background: color-mix(in srgb, var(--fontActiveColor) 10%, transparent); }
.file-watch-chip { display: inline-flex; align-items: center; gap: 3px; font-size: 8.5px; opacity: .85; white-space: nowrap; }
.file-watch-chip .fa { font-size: 6px; }
.file-watch-chip.on { color: #3fb950; }
.file-watch-chip.off { color: #d29922; }
.file-top-toolbar .file-watch-chip { margin-left: auto; padding-left: 4px; flex: 0 0 auto; }
.file-preview-action { display: inline-flex; align-items: center; gap: 3px; height: 20px; margin: 0; padding: 0 5px; border: 1px solid var(--borderColor); border-radius: 3px; background: transparent; color: var(--fontColor); font-size: 9px; cursor: pointer; opacity: .75; white-space: nowrap; }
.file-preview-action:hover { opacity: 1; color: var(--fontActiveColor); border-color: var(--fontActiveColor); }
.file-history-dialog { width: min(680px, 92vw); max-height: min(700px, 86vh); }
.file-revision-section { flex: 0 0 auto; padding: 7px 10px; border-bottom: 1px solid var(--borderColor); background: color-mix(in srgb, var(--menuColor) 70%, transparent); }
.file-revision-title { display: flex; align-items: center; gap: 5px; font-size: 10.5px; font-weight: 650; }
.file-revision-title i { opacity: .7; }
.file-revision-count { margin-left: auto; font-size: 9px; font-weight: 400; opacity: .55; }
.file-revision-list { display: flex; flex-direction: column; gap: 3px; margin-top: 5px; max-height: 120px; overflow-y: auto; }
.file-revision-row { display: flex; align-items: center; gap: 5px; padding: 4px 5px; border: 1px solid transparent; border-radius: 4px; }
.file-revision-row.active { border-color: color-mix(in srgb, var(--fontActiveColor) 35%, var(--borderColor)); background: var(--menuActiveColor); }
.file-revision-row > i { flex: 0 0 auto; opacity: .55; }
.file-revision-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.file-revision-main b { font-size: 10px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.file-revision-main span { font-size: 9px; opacity: .55; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.file-revision-preview { margin: 5px 0 0; padding: 6px 7px; max-height: 150px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; border: 1px solid var(--borderColor); border-radius: 4px; background: var(--backgroundColor); font: 9.5px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.file-history-sub { flex: 0 0 auto; display: flex; align-items: flex-start; gap: 5px; padding: 6px 10px; border-bottom: 1px dashed var(--borderColor); font-size: 9px; line-height: 1.5; opacity: .6; }
.file-history-body { flex: 1; min-height: 0; overflow-y: auto; padding: 8px 12px 12px; }
.file-history-empty { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 32px 8px; font-size: 11px; color: var(--borderColor); }
.file-history-empty .fa { font-size: 20px; }
.file-history-item { display: flex; gap: 9px; padding: 7px 0; border-bottom: 1px dashed color-mix(in srgb, var(--borderColor) 55%, transparent); }
.file-history-item:last-child { border-bottom: none; }
.file-history-dot { width: 24px; height: 24px; flex: 0 0 24px; display: inline-flex; align-items: center; justify-content: center; border-radius: 50%; color: var(--fontActiveColor); background: color-mix(in srgb, var(--fontActiveColor) 10%, transparent); font-size: 10px; }
.file-history-main { flex: 1; min-width: 0; }
.file-history-head { display: flex; align-items: center; gap: 8px; }
.file-history-head b { font-size: 11px; font-weight: 600; color: var(--fontColor); }
.file-history-time { margin-left: auto; font-size: 9px; opacity: .5; white-space: nowrap; }
.file-history-msg { margin-top: 2px; font-size: 10px; line-height: 1.5; color: var(--fontColor); word-break: break-word; }
.file-history-detail { margin-top: 1px; font-size: 9px; line-height: 1.5; color: var(--fontColor); opacity: .62; word-break: break-word; }
.file-history-path { margin-top: 2px; font-size: 9px; color: var(--fontColor); opacity: .55; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
@media (max-width: 760px) {
  .file-body { flex-direction: column; }
  .file-list-pane { width: auto !important; max-width: none; height: 40%; min-height: 150px; }
  .file-splitter { display: none; }
  .file-preview-pane { height: 60%; }
  .file-preview-meta { display: none; }
}
</style>
