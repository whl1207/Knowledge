<!-- /cardView.vue - 实体（实体卡片）视图；搜索/推理/描述编辑等逻辑由父壳注入 -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  canVerifyKbItem,
  checkKbEvidenceRef,
  kbEvidenceHealthLabel,
  kbTrustLabel,
  kbTrustStatus,
  knowledgeMetaOf,
} from '@/shared/kbEvidence'
import type { KbEvidenceRef, KbEvidenceVerification, KbTrustStatus } from '@/shared/kbEvidence'
defineOptions({ name: 'CardView' })

interface Props {
  store: any
  entityCards: any[]
  filteredEntityCards: any[]
  reasoningCardsSet: Set<string>
  isBatchReasoning: boolean
  batchReasoningProgress: number
  batchReasoningProgressText: string
  showDetail: boolean
  selected: any
  blocks?: any[]
  entityCardDetailBlocks: any[]
  isReasoningDetail: boolean
  editing: boolean
  searchKeyword: string
  // 回调（父壳实现）
  onSearch?: (kw: string) => void
  onAddEntity?: () => void
  onClearOntology?: () => void
  onBatchReason?: () => void
  onStopBatch?: () => void
  onSelect?: (entity: any) => void
  onDelete?: (entity: any) => void
  onCloseDetail?: () => void
  onReasonDetail?: () => void
  onToggleEdit?: (on: boolean) => void
  onSaveDescription?: (text?: string) => void
  onReviewEntity?: (entityId: string, status: KbEvidenceVerification, note?: string) => void
  onBackfillEvidence?: (entityId: string) => void
  onViewBlock?: (block: any) => void
  onGetFileIcon?: (ext: string) => string
  onGetBlockFileInfo?: (block: any) => { extension: string; name: string }
  // 实体构建（抽取切片实体概念 = 本体构建）：由实体页发起并显示进度
  buildProgress?: { isRunning: boolean; isPaused: boolean; currentBatchIndex: number; totalBatches: number; savedOntologyState?: any | null }
  buildProgressPercent?: number
  buildProgressText?: string
  onStartBuild?: () => void
  onPauseBuild?: () => void
  onStopBuild?: () => void
  onContinueBuild?: () => void
}
const props = defineProps<Props>()

const fileInfo = (b: any) => (props.onGetBlockFileInfo ? props.onGetBlockFileInfo(b) : { extension: '', name: '' })
const iconOf = (b: any) => (props.onGetFileIcon ? props.onGetFileIcon(fileInfo(b).extension) : 'fa fa-file-o')
const zh = () => props.store?.locales === 'zh'
const blocksOf = () => props.blocks || []
const cardInfo = (entity: any) => kbTrustStatus(entity || {}, blocksOf())
const cardLabel = (entity: any) => kbTrustLabel(cardInfo(entity).status, zh())
const trustIcon = (status: KbTrustStatus): string => ({
  verified: 'fa-check-circle',
  unverified: 'fa-clock-o',
  disputed: 'fa-exclamation-triangle',
  'needs-review': 'fa-search',
  'no-evidence': 'fa-unlink',
  legacy: 'fa-history',
} as Record<KbTrustStatus, string>)[status] || 'fa-circle-o'
const statusFilter = ref<'all' | 'pending' | KbTrustStatus>('all')
const visibleCards = computed(() => {
  const cards = props.filteredEntityCards || []
  if (statusFilter.value === 'all') return cards
  if (statusFilter.value === 'pending') return cards.filter((e: any) => cardInfo(e).status !== 'verified')
  return cards.filter((e: any) => cardInfo(e).status === statusFilter.value)
})
const filterCount = (key: 'all' | 'pending' | KbTrustStatus) => {
  const cards = props.entityCards || []
  if (key === 'all') return cards.length
  if (key === 'pending') return cards.filter((e: any) => cardInfo(e).status !== 'verified').length
  return cards.filter((e: any) => cardInfo(e).status === key).length
}
const filterItems: Array<{ key: 'all' | 'pending' | KbTrustStatus; label: string }> = [
  { key: 'all', label: '全部' }, { key: 'pending', label: '待处理' }, { key: 'verified', label: '已核对' },
  { key: 'disputed', label: '有争议' }, { key: 'needs-review', label: '来源需复核' }, { key: 'no-evidence', label: '无依据' },
]
const selectedMeta = computed(() => knowledgeMetaOf(props.selected || {}))
const selectedInfo = computed(() => kbTrustStatus(props.selected || {}, blocksOf()))
const selectedEvidence = computed(() => selectedMeta.value.evidence)
const selectedCanVerify = computed(() => canVerifyKbItem(props.selected || {}, blocksOf()))
const evidenceState = (ref: KbEvidenceRef) => checkKbEvidenceRef(ref, blocksOf())
const evidenceBlock = (blockId: string) => blocksOf().find((b: any) => b.id === blockId)
const evidenceAction = (blockId: string) => {
  const block = evidenceBlock(blockId)
  if (block && props.onViewBlock) props.onViewBlock(block)
}
const fileNameOf = (path: string) => String(path || '').split(/[\\/]/).pop() || path || '—'
const isTypeCandidate = (entity: any) => !!entity?.typeCandidate || entity?.typeResolution === 'candidate' || entity?.typeResolution === 'out-of-scope'
const typeTitle = (entity: any) => {
  const base = String(entity?.type || (zh() ? '未分类' : 'Unclassified'))
  if (!isTypeCandidate(entity)) return `${zh() ? '语义类型' : 'Semantic type'}：${base}`
  const raw = String(entity.typeCandidate || '')
  return zh()
    ? `语义类型：${base}。原始类型「${raw}」不在当前 Schema 的声明/适用范围内，已作为候选隔离，尚未成为正式类型。`
    : `Semantic type: ${base}. Raw type "${raw}" is not a declared/applicable type and is kept as a candidate only.`
}
const editDraft = ref('')
watch(() => [props.editing, props.selected?.id] as const, ([editing]) => {
  if (editing) editDraft.value = String(props.selected?.description || '')
})
const historyLabel = (action: string) => {
  const zhMap: Record<string, string> = {
    extracted: '从原文抽取', 'ai-description-updated': 'AI 更新描述', 'ai-description-reasoned': 'AI 推理描述',
    'ai-candidate-skipped': '保留原内容，忽略 AI 候选', 'evidence-added': '新增证据', 'evidence-backfilled': '补查原文片段',
    'description-edited': '人工编辑描述', verified: '核对通过', disputed: '标记有争议', 'reset-unverified': '恢复待核对',
    'created-manually': '手动创建', 'manual-link': '手动连线（模型判型）',
    'schema-type-resolved': '按类型 Schema 解析类型', 'facts-extracted': '按类型规则抽取事实',
  }
  const enMap: Record<string, string> = {
    extracted: 'Extracted from source', 'ai-description-updated': 'AI updated description', 'ai-description-reasoned': 'AI generated description',
    'ai-candidate-skipped': 'Kept existing content; skipped AI candidate', 'evidence-added': 'Evidence added', 'evidence-backfilled': 'Backfilled source excerpts',
    'description-edited': 'Human edited description', verified: 'Verified', disputed: 'Marked disputed', 'reset-unverified': 'Reset to unverified',
    'created-manually': 'Created manually', 'manual-link': 'Manual link (LLM inferred)',
    'schema-type-resolved': 'Resolved type with schema', 'facts-extracted': 'Extracted facts by type rule',
  }
  return (zh() ? zhMap[action] : enMap[action]) || action
}
</script>

<template>
  <div style="display: flex; flex-direction: column; height: 100%; min-height: 0; width: 100%; overflow: hidden; box-sizing: border-box;">
    <!-- 搜索和操作栏（kt-* 统一） -->
    <div class="kt-toolbar">
      <div class="kt-search">
        <i class="fa fa-search"></i>
        <input :value="searchKeyword" class="kt-search-input"
          :placeholder="store.locales == 'zh' ? '搜索实体名称或描述...' : 'Search entity name or description...'"
          @input="onSearch && onSearch(($event.target as any).value)" />
      </div>
      <!-- 抽取实体概念（实体构建 = 本体构建；由此发起；进度显示在底部状态栏） -->
      <template v-if="buildProgress && buildProgress.isRunning && !buildProgress.isPaused">
        <div class="kt-btn" :title="store.locales == 'zh' ? '暂停抽取实体' : 'Pause extract'" @click="onPauseBuild && onPauseBuild()"><i class="fa fa-pause"></i></div>
        <div class="kt-btn" :title="store.locales == 'zh' ? '停止抽取实体' : 'Stop extract'" @click="onStopBuild && onStopBuild()"><i class="fa fa-stop"></i></div>
      </template>
      <template v-else-if="buildProgress && buildProgress.isPaused">
        <!-- 存在未完成断点（加载/暂停恢复）：只提供「继续」，避免误点“开始”而从零重建 -->
        <div v-if="buildProgress.savedOntologyState" class="kt-btn" :title="store.locales == 'zh' ? '继续抽取实体（从断点恢复）' : 'Resume extract (from checkpoint)'" @click="onContinueBuild && onContinueBuild()"><i class="fa fa-repeat"></i></div>
        <template v-else>
          <div class="kt-btn" :title="store.locales == 'zh' ? '开始抽取实体' : 'Start extract'" @click="onStartBuild && onStartBuild()"><i class="fa fa-play"></i></div>
          <div class="kt-btn" :title="store.locales == 'zh' ? '继续抽取实体' : 'Resume extract'" @click="onContinueBuild && onContinueBuild()"><i class="fa fa-repeat"></i></div>
        </template>
      </template>
      <template v-else>
        <div class="kt-btn" :title="store.locales == 'zh' ? '开始构建：抽取切片中的实体概念，生成实体条目（实体/关系/描述推理）；进度显示在底部状态栏' : 'Start build: extract entity concepts from slices to build entities (entities/relations/descriptions); progress shows in the bottom status bar'" @click="onStartBuild && onStartBuild()"><i class="fa fa-play"></i></div>
      </template>
      <div class="kt-btn" :title="store.locales == 'zh' ? '手动添加实体' : 'Add Entity Manually'" @click="onAddEntity && onAddEntity()"><i class="fa fa-plus"></i></div>
      <div class="kt-btn" :title="store.locales == 'zh' ? '批量推理所有实体条目' : 'Batch reasoning for all entity entries'" @click="onBatchReason && onBatchReason()"><i class="fa fa-certificate"></i></div>
      <div class="kt-btn" v-if="isBatchReasoning" :title="store.locales == 'zh' ? '停止批量推理' : 'Stop batch reasoning'" @click="onStopBatch && onStopBatch()"><i class="fa fa-stop"></i></div>
      <div class="kt-btn" style="color:#F56C6C;" :title="store.locales == 'zh' ? '清空本体/实体：删除全部实体条目及其关系与派生的社区（无法撤销）' : 'Clear ontology/entities: remove all entities, their relations and derived communities (cannot be undone)'" @click="onClearOntology && onClearOntology()"><i class="fa fa-trash"></i></div>
      <span class="kt-spacer"></span>
      <div class="cv-filterbar">
        <button v-for="f in filterItems" :key="f.key" class="cv-filter" :class="{ active: statusFilter === f.key }" @click="statusFilter = f.key">
          {{ zh() ? f.label : ({ all: 'All', pending: 'Pending', verified: 'Verified', disputed: 'Disputed', 'needs-review': 'Needs review', 'no-evidence': 'No evidence' } as any)[f.key] }}
          <b>{{ filterCount(f.key) }}</b>
        </button>
      </div>
      <span v-if="filteredEntityCards.length !== entityCards.length" class="kt-label">
        {{ store.locales == 'zh' ? `显示 ${filteredEntityCards.length}/${entityCards.length}` : `Showing ${filteredEntityCards.length}/${entityCards.length}` }}
      </span>
      <span v-if="isBatchReasoning" class="kt-label warn" style="gap:6px;">
        <span class="kt-progress"><span class="kt-progress-fill" :style="{width: batchReasoningProgress + '%'}"></span></span>
        <span>{{ batchReasoningProgressText }}</span>
        <i class="fa fa-spinner fa-spin"></i>
      </span>
    </div>

    <!-- 卡片内容区域 -->
    <div style="display: flex; flex: 1; min-height: 0; width: 100%;">
      <!-- 左侧卡片列表 - 可滚动 -->
      <div class="cards-container scoll" @dragover.prevent style="flex: 1; overflow-y: auto; height: 100%;">
        <div class="cards-grid">
          <div
            v-for="entity in visibleCards"
            :key="entity.id"
            class="entity-card"
            @click="onSelect && onSelect(entity)"
          >
            <div class="card-header">
              <i class="fa fa-cube"></i>
              <span class="card-title">{{ entity.name }}</span>
              <span class="card-type-chip" :class="{ candidate: isTypeCandidate(entity) }" :title="typeTitle(entity)">
                <i class="fa fa-tag"></i> {{ entity.type || (store.locales == 'zh' ? '未分类' : 'Unclassified') }}
              </span>
              <i v-if="isTypeCandidate(entity)" class="fa fa-question-circle card-candidate-icon" :title="typeTitle(entity)"></i>
              <span class="card-status" :class="'st-' + cardInfo(entity).status" :title="cardLabel(entity)" :aria-label="cardLabel(entity)">
                <i class="fa" :class="trustIcon(cardInfo(entity).status)"></i>
              </span>
            </div>
            <div class="card-description" :class="{ 'reasoning-pulse': reasoningCardsSet.has(entity.id) }">
              <div v-if="reasoningCardsSet.has(entity.id)" class="reasoning-indicator">
                <i class="fa fa-spinner fa-spin"></i> {{ store.locales == 'zh' ? '推理中...' : 'Reasoning...' }}
              </div>
              <div style="display: -webkit-box;line-clamp: 5;-webkit-line-clamp: 5;-webkit-box-orient: vertical;overflow: hidden;height:30px" v-else>
                {{ entity.description }}
              </div>
            </div>
            <div class="card-footer">
              <span class="card-stat" :title="store.locales == 'zh' ? `关联切片 ${entity.associatedBlocks?.length || 0} 个` : `${entity.associatedBlocks?.length || 0} related blocks`">
                <i class="fa fa-file-text-o"></i>{{ entity.associatedBlocks?.length || 0 }}
              </span>
              <span class="card-stat" :title="store.locales == 'zh' ? `关联文件 ${entity.associatedFiles?.length || 0} 个` : `${entity.associatedFiles?.length || 0} related files`">
                <i class="fa fa-file-o"></i>{{ entity.associatedFiles?.length || 0 }}
              </span>
              <span
                v-if="cardInfo(entity).evidenceCount"
                class="card-stat card-evidence-count"
                :title="store.locales == 'zh'
                  ? `原文依据 ${cardInfo(entity).validCount}/${cardInfo(entity).evidenceCount} 条有效`
                  : `${cardInfo(entity).validCount}/${cardInfo(entity).evidenceCount} source excerpts valid`"
              >
                <i class="fa fa-quote-left"></i>{{ cardInfo(entity).validCount }}/{{ cardInfo(entity).evidenceCount }}
              </span>
            </div>
          </div>
        </div>

        <div v-if="visibleCards.length === 0" class="cards-empty">
          <i class="fa fa-cubes empty-icon"></i>
          <div>{{ store.locales == 'zh' ? "暂无本体数据" : "No Ontology Data Available" }}</div>
          <div class="empty-hint">{{ store.locales == 'zh' ? "请先点击上方「开始构建」抽取切片中的实体概念来生成实体；或加载已含本体的知识库" : "Click \"Start build\" above to extract entity concepts from slices; or load a KB that already contains an ontology" }}</div>
        <div v-if="searchKeyword || statusFilter !== 'all'" class="empty-hint">{{ store.locales == 'zh' ? '当前搜索或核对筛选没有匹配的实体条目，可切换为「全部」' : 'No entity entries match the current search or verification filter' }}</div>
        </div>
      </div>

      <!-- 卡片详情：右侧面板（与卡片列表并排，不再使用悬浮遮罩） -->
      <aside v-if="showDetail && selected" class="cv-side">
        <div class="cv-dialog">
          <div class="cv-head">
            <i class="fa fa-cube"></i>
            <span class="cv-title">{{ selected.name }}</span>
            <span class="card-status" :class="'st-' + selectedInfo.status" :title="kbTrustLabel(selectedInfo.status, zh())" :aria-label="kbTrustLabel(selectedInfo.status, zh())">
              <i class="fa" :class="trustIcon(selectedInfo.status)"></i>
            </span>
            <span class="cv-flex"></span>
            <div class="kt-btn" :title="store.locales == 'zh' ? '删除实体' : 'Delete Entity'" @click="onDelete && onDelete(selected)">
              <i class="fa fa-trash-o"></i>
            </div>
            <div class="kt-btn" :title="store.locales == 'zh' ? '关闭' : 'Close'" @click="onCloseDetail && onCloseDetail()">
              <i class="fa fa-times"></i>
            </div>
          </div>

          <div class="cv-body scoll">
            <!-- 核对操作：核对通过必须有仍可验证的原文摘录 -->
            <div class="cv-review-row">
              <button class="cv-review-btn ok" :disabled="!selectedCanVerify || isReasoningDetail" :title="selectedCanVerify ? (store.locales === 'zh' ? '当前原文摘录验证通过后确认这条描述' : 'Confirm this description when its source excerpts are valid') : (store.locales === 'zh' ? '没有有效的原文摘录，不能核对通过' : 'No valid source excerpts to verify')" @click="onReviewEntity && onReviewEntity(selected.id, 'verified', selectedMeta.reviewNote || '')">
                <i class="fa fa-check-circle"></i> {{ store.locales === 'zh' ? '核对通过' : 'Verify' }}
              </button>
              <button class="cv-review-btn warn" :disabled="isReasoningDetail" @click="onReviewEntity && onReviewEntity(selected.id, 'disputed', selectedMeta.reviewNote || '')">
                <i class="fa fa-exclamation-circle"></i> {{ store.locales === 'zh' ? '有争议' : 'Disputed' }}
              </button>
              <button v-if="selectedMeta.verification !== 'unverified'" class="cv-review-btn" :disabled="isReasoningDetail" @click="onReviewEntity && onReviewEntity(selected.id, 'unverified', '')">
                <i class="fa fa-undo"></i> {{ store.locales === 'zh' ? '恢复待核对' : 'Reset' }}
              </button>
              <button v-if="selectedEvidence.length === 0 && onBackfillEvidence" class="cv-review-btn" :disabled="isReasoningDetail" @click="onBackfillEvidence(selected.id)">
                <i class="fa fa-search"></i> {{ store.locales === 'zh' ? '补查依据' : 'Find excerpts' }}
              </button>
            </div>
            <div v-if="selectedMeta.descriptionAuthor === 'human'" class="cv-author-note"><i class="fa fa-user"></i> {{ store.locales === 'zh' ? '当前描述由人工编辑；编辑不等于已核对' : 'Current description is human-edited; editing is not verification' }}</div>
            <div v-if="selectedMeta.reviewNote" class="cv-review-note"><i class="fa fa-comment-o"></i> {{ selectedMeta.reviewNote }}</div>

            <div class="detail-section">
              <div class="section-title">
                <span style="flex:1;">
                  <i class="fa fa-info-circle"></i> {{ store.locales == 'zh' ? "描述" : "Description" }}
                </span>
                <div style="cursor: pointer;" @click="onReasonDetail && onReasonDetail()" :disabled="isReasoningDetail">
                  <i class="fa fa-bullseye"></i> {{ store.locales == 'zh' ? '重新推理' : 'Re-reason' }}
                </div>
                <div style="cursor: pointer;" @click="editing ? (onSaveDescription && onSaveDescription(String(editDraft))) : (onToggleEdit && onToggleEdit(true))" :disabled="isReasoningDetail">
                  <i class="fa" :class="editing ? 'fa-save' : 'fa-edit'"></i>
                  {{ editing ? (store.locales == 'zh' ? '保存' : 'Save') : (store.locales == 'zh' ? '编辑' : 'Edit') }}
                </div>
                <div style="cursor: pointer;" @click="onToggleEdit && onToggleEdit(false)" v-if="editing">
                  <i class="fa fa-sign-out"></i>
                  {{ (store.locales == 'zh' ? '退出' : 'Exit') }}
                </div>
              </div>
              <div class="section-content">
                <!-- 显示模式 -->
                <div v-if="!editing" class="description-display">
                  {{ selected.description || (store.locales == 'zh' ? '无描述' : 'No description') }}
                </div>
                <!-- 编辑模式 -->
                <div v-else class="description-edit">
                  <textarea
                    v-model="editDraft"
                    :placeholder="store.locales == 'zh' ? '输入描述...' : 'Enter description...'"
                    style="padding:5px; resize: vertical; overflow: auto; width: calc(100% - 12px); font-size: 11px; border: 1px solid var(--borderColor); border-radius: 4px; background: var(--backgroundColor); color: var(--fontColor);"
                    rows="8"
                    @blur="onSaveDescription && onSaveDescription(String(editDraft))"
                  ></textarea>
                </div>
              </div>
              <div v-if="isReasoningDetail" style="margin-top: 8px; font-size: 10px; color: #FF9800;">
                <i class="fa fa-spinner fa-spin"></i> {{ store.locales == 'zh' ? '推理中...' : 'Reasoning...' }}
              </div>
            </div>

            <div v-if="Array.isArray(selected.facts) && selected.facts.length" class="detail-section">
              <div class="section-title">
                <i class="fa fa-list-ul"></i> {{ store.locales === 'zh' ? '按类型抽取的事实' : 'Extracted facts' }} ({{ selected.facts.length }})
              </div>
              <div class="cv-facts">
                <div v-for="(fact, idx) in selected.facts" :key="idx" class="cv-fact">
                  <span class="cv-fact-key">{{ fact.key }}</span>
                  <span class="cv-fact-value">{{ fact.value }}</span>
                </div>
              </div>
            </div>

            <div class="detail-section">
              <div class="section-title">
                <span style="flex:1;"><i class="fa fa-quote-left"></i> {{ store.locales === 'zh' ? '证据引用' : 'Evidence' }} ({{ selectedEvidence.length }})</span>
                <span class="ev-health" :class="'ev-' + selectedInfo.health">{{ kbEvidenceHealthLabel(selectedInfo.health, zh()) }}</span>
              </div>
              <div v-if="selectedEvidence.length === 0" class="cv-evidence-empty">
                <i class="fa fa-exclamation-triangle"></i>
                {{ store.locales === 'zh' ? '这条内容没有可核验的原文摘录。“关联切片”只表示提及位置，不等于证据。' : 'No verifiable source excerpt. Associated blocks are mentions, not evidence.' }}
              </div>
              <div v-for="ref in selectedEvidence" :key="ref.id" class="cv-evidence-item" :class="'ev-' + evidenceState(ref)">
                <div class="cv-evidence-quote">“{{ ref.quote }}”</div>
                <div class="cv-evidence-meta">
                  <span class="ev-state">{{ kbEvidenceHealthLabel(evidenceState(ref), zh()) }}</span>
                  <span :title="ref.filePath"><i class="fa fa-file-text-o"></i> {{ fileNameOf(ref.filePath) }}</span>
                  <span>#{{ ref.start }}–{{ ref.end }}</span>
                  <span class="cv-flex"></span>
                  <button v-if="evidenceBlock(ref.blockId)" class="cv-evidence-open" @click="evidenceAction(ref.blockId)">{{ store.locales === 'zh' ? '定位原文' : 'Open source' }} <i class="fa fa-external-link"></i></button>
                </div>
              </div>
            </div>

            <div class="detail-section">
              <div class="section-title">
                <i class="fa fa-tag"></i> {{ store.locales == 'zh' ? "元信息" : "Metadata" }}
              </div>
              <div class="meta-grid">
                <div class="meta-item">
                  <span class="meta-label">{{ store.locales == 'zh' ? "层级:" : "Layer:" }}</span>
                  <span class="meta-value">{{ store.locales == 'zh' ? "数据" : "Data" }}</span>
                </div>
                <div class="meta-item">
                  <span class="meta-label">{{ store.locales == 'zh' ? "语义类型:" : "Semantic type:" }}</span>
                  <span class="meta-value">{{ selected.type || '—' }}</span>
                </div>
                <div class="meta-item">
                  <span class="meta-label">ID:</span>
                  <span class="meta-value mono">{{ selected.id }}</span>
                </div>
                <div class="meta-item">
                  <span class="meta-label">{{ store.locales == 'zh' ? "关联切片:" : "Associated Blocks:" }}</span>
                  <span class="meta-value">{{ entityCardDetailBlocks.length }} 个</span>
                </div>
                <div class="meta-item">
                  <span class="meta-label">{{ store.locales == 'zh' ? "关联文件:" : "Associated Files:" }}</span>
                  <span class="meta-value">{{ selected.associatedFiles?.length || 0 }} 个</span>
                </div>
              </div>
              <div v-if="selected.typeCandidate" class="cv-type-candidate">
                <i class="fa fa-question-circle"></i>
                {{ store.locales == 'zh' ? `候选类型「${selected.typeCandidate}」尚未确认，暂归入「${selected.type}」；可到 设置 → 知识类型 中批准或忽略。` : `Candidate type "${selected.typeCandidate}" is not confirmed; temporarily filed under "${selected.type}". Approve or ignore it in Settings → Knowledge types.` }}
              </div>
            </div>

            <details class="cv-refs" v-if="entityCardDetailBlocks.length > 0">
              <summary>
                <i class="fa fa-file-text-o"></i>
                <span>{{ store.locales == 'zh' ? "关联切片" : "Associated Blocks" }}</span>
                <b>{{ entityCardDetailBlocks.length }}</b>
              </summary>
              <div class="blocks-list">
                <div
                  v-for="block in entityCardDetailBlocks"
                  :key="block.id"
                  class="detail-block-card"
                  @click="onViewBlock && onViewBlock(block)"
                >
                  <div class="block-header">
                    <i :class="iconOf(block)"></i>
                    <span class="block-name">{{ fileInfo(block).name }}</span>
                  </div>
                  <div class="block-preview">{{ block.preview }}</div>
                  <div class="block-footer">
                    <span class="block-size">{{ block.A?.length || 0 }} {{ store.locales == 'zh' ? "字符" : "characters" }}</span>
                    <span class="view-link">{{ store.locales == 'zh' ? "查看详情 →" : "View Details →" }}</span>
                  </div>
                </div>
              </div>
            </details>

            <details class="cv-history" v-if="selectedMeta.history.length">
              <summary><i class="fa fa-history"></i> {{ store.locales === 'zh' ? '变更记录' : 'Change history' }} ({{ selectedMeta.history.length }})</summary>
              <div v-for="(ev, idx) in selectedMeta.history.slice(-8).reverse()" :key="idx" class="cv-history-row">
                <span class="cv-history-action">{{ historyLabel(ev.action) }}</span>
                <span class="cv-history-time">{{ ev.at ? new Date(ev.at).toLocaleString() : '' }}</span>
                <div v-if="ev.note" class="cv-history-note">{{ ev.note }}</div>
              </div>
            </details>
          </div>

          <div class="cv-foot">
            <span class="cv-note">
              <i class="fa fa-info-circle"></i>
              {{ store.locales == 'zh' ? '点击关联切片可查看完整内容' : 'Click a linked block to view its full content' }}
            </span>
            <span class="cv-flex"></span>
            <div class="kt-btn ok" @click="onCloseDetail && onCloseDetail()">
              <i class="fa fa-check"></i>
              <span>{{ store.locales == 'zh' ? '关闭' : 'Close' }}</span>
            </div>
          </div>
        </div>
      </aside>
    </div>
  </div>
</template>

<style scoped>
/* 卡片视图样式（由 knowRAG 迁出，随实体视图维护） */
.cards-container { height: 100%; overflow-y: auto; display: block; flex: 1; position: relative; }
.cards-grid { display: grid; flex: 1; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 5px; padding: 4px; align-content: start; }
.entity-card { background: var(--backgroundColor); border: 1px solid var(--borderColor); border-radius: 5px; padding: 5px; cursor: pointer; transition: all 0.2s ease; }
.entity-card:hover { border-color: #2196F3; transform: translateY(-2px); box-shadow: 0 4px 12px rgba(33, 150, 243, 0.1); }
.card-header { display: flex; align-items: center; gap: 4px; min-width: 0; margin-bottom: 3px; }
.card-header > i:first-child { flex: 0 0 auto; color: var(--fontActiveColor); font-size: 14px; }
.card-title { min-width: 0; font-weight: 500; font-size: 13px; color: var(--fontActiveColor); flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.card-layer { font-size: 9px; padding: 2px 4px; border-radius: 5px; background: rgba(33, 150, 243, 0.1); color: var(--fontActiveColor); }
.card-description { font-size: 10px; color: var(--fontColor); line-height: 1.4; min-height: 30px; }
.card-footer { display: flex; align-items: center; gap: 6px; padding-top: 5px; border-top: 1px solid var(--borderColor); min-width: 0; overflow: hidden; flex-wrap: nowrap; }
.card-stat { font-size: 9px; color: var(--borderColor); display: flex; align-items: center; gap: 3px; flex: 0 0 auto; white-space: nowrap; }
.card-stat i { font-size: 9px; }
.cards-empty { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; color: var(--borderColor); text-align: center; }
.empty-icon { font-size: 40px; margin-bottom: 10px; }
.empty-hint { font-size: 10px; margin-top: 5px; opacity: 0.7; }
.reasoning-pulse { position: relative; }
.reasoning-indicator { display: flex; align-items: center; gap: 6px; color: #FF9800; font-size: 10px; height: 30px; }
.reasoning-indicator i { animation: cspin 1s linear infinite; }
@keyframes cspin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
/* ===== 卡片详情右侧面板（与卡片列表并排） ===== */
.cv-side {
  width: clamp(260px, 26vw, 340px);
  flex: 0 0 clamp(260px, 26vw, 340px);
  align-self: stretch;
  height: auto;
  max-height: 100%;
  min-height: 0;
  border-left: 1px solid var(--borderColor);
  background: var(--backgroundColor);
  display: flex;
  overflow: hidden;
}
.cv-dialog {
  display: flex; flex-direction: column;
  width: min(760px, calc(92vw / var(--ui-zoom, 1)));
  max-height: min(660px, calc(88vh / var(--ui-zoom, 1)));
  background: var(--backgroundColor); border: 1px solid var(--borderColor); border-radius: 8px;
  box-shadow: 0 8px 28px rgba(0, 0, 0, .3); overflow: hidden;
}
/* 右侧面板内：占满侧栏，去掉弹窗边框和阴影 */
.cv-side .cv-dialog {
  width: 100%;
  flex: 1 1 auto;
  height: auto;
  min-height: 0;
  max-height: none;
  border: none;
  border-radius: 0;
  box-shadow: none;
}
.cv-head { display: flex; align-items: center; gap: 6px; padding: 7px 10px; border-bottom: 1px solid var(--borderColor); font-size: 12.5px; flex-shrink: 0; }
.cv-head > i { color: var(--fontActiveColor); }
.cv-title { font-weight: 600; color: var(--fontColor); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cv-flex { flex: 1; }
.cv-body { display: flex; flex-direction: column; gap: 7px; padding: 6px; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; min-height: 0; flex: 1 1 0; }
/* 详情内容高度由内容本身决定，不能被 flex 压缩；超出时由 .cv-body 滚动。 */
.cv-body > * { flex: 0 0 auto; }
.cv-foot { display: flex; align-items: center; gap: 6px; padding: 6px 10px; border-top: 1px solid var(--borderColor); flex-shrink: 0; }
.cv-foot .kt-btn { padding: 0 12px; }
.cv-note { font-size: 9px; color: var(--borderColor); }
.cv-note > i { margin-right: 3px; }
.detail-section { margin-bottom: 0; min-width: 0; }
.section-title { font-size: 10.5px; font-weight: 600; color: var(--fontActiveColor); margin-bottom: 5px; display: flex; align-items: center; gap: 5px; padding-bottom: 4px; border-bottom: 1px solid var(--borderColor); }
.section-title > i { opacity: .8; }
.section-title > div { display: inline-flex; align-items: center; gap: 3px; padding: 1px 4px; border-radius: 4px; font-size: 9.5px; font-weight: 400; white-space: nowrap; opacity: .78; cursor: pointer; }
.section-title > div:hover { color: var(--fontActiveColor); background: var(--menuActiveColor); opacity: 1; }
.section-content { font-size: 11px; color: var(--fontColor); line-height: 1.65; padding: 8px 10px; background: var(--menuColor); border: 1px solid var(--borderColor); border-radius: 7px; }
.meta-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.meta-item { display: flex; flex-direction: column; gap: 2px; min-width: 0; padding: 6px 8px; background: var(--backgroundColor); border: 1px solid var(--borderColor); border-radius: 7px; }
.meta-label { font-size: 8.5px; color: var(--fontColor); opacity: .5; letter-spacing: .02em; }
.meta-value { font-size: 10.5px; color: var(--fontColor); line-height: 1.35; overflow-wrap: anywhere; }
.meta-value.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 9.5px; }
.blocks-list { display: flex; flex-direction: column; gap: 5px; }
.cv-refs { border: 1px solid var(--borderColor); border-radius: 8px; background: var(--backgroundColor); overflow: hidden; }
.cv-refs > summary { list-style: none; cursor: pointer; display: flex; align-items: center; gap: 6px; padding: 8px 10px; font-size: 11px; color: var(--fontColor); user-select: none; }
.cv-refs > summary::-webkit-details-marker { display: none; }
.cv-refs > summary::after { content: '▾'; margin-left: auto; opacity: .5; transition: transform .15s; }
.cv-refs[open] > summary::after { transform: rotate(180deg); }
.cv-refs > summary:hover { background: var(--menuActiveColor); }
.cv-refs[open] > summary { border-bottom: 1px solid var(--borderColor); }
.cv-refs > summary b { font-weight: 500; opacity: .55; font-size: 9.5px; }
.cv-refs .blocks-list { padding: 7px; }
.detail-block-card { background: var(--menuColor); border: 1px solid var(--borderColor); border-radius: 6px; padding: 7px; cursor: pointer; transition: all 0.2s; }
.detail-block-card:hover { border-color: var(--fontActiveColor); background: var(--menuActiveColor); }
.detail-block-card .block-header { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; font-size: 10px; font-weight: 500; color: #FF5722; }
.detail-block-card .block-preview { font-size: 9px; color: var(--fontColor); line-height: 1.3; margin-bottom: 6px; overflow: hidden; display: -webkit-box; line-clamp: 4; -webkit-line-clamp: 4; -webkit-box-orient: vertical; }
.detail-block-card .block-footer { display: flex; justify-content: space-between; align-items: center; font-size: 8px; color: var(--borderColor); }
.view-link { color: var(--fontActiveColor); }

/* P0：证据、核对状态与变更记录 */
.kt-toolbar > .kt-search { flex: 1 1 180px; min-width: 110px; max-width: 320px; }
.cv-filterbar { display: flex; flex-wrap: nowrap; align-items: center; gap: 4px; padding: 0; border: 0; flex: 0 0 auto; }
.cv-filter { display: inline-flex; align-items: center; height: 29px; border: 1px solid var(--borderColor); background: transparent; color: var(--fontColor); border-radius: 5px; padding: 0 8px; font-size: 10.5px; white-space: nowrap; flex: 0 0 auto; cursor: pointer; }
.cv-filter b { margin-left: 3px; font-weight: 600; opacity: .8; }
.cv-filter.active { color: var(--fontActiveColor); border-color: var(--fontActiveColor); background: var(--menuActiveColor); }
.card-status { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; width: 18px; height: 18px; padding: 0; border-radius: 50%; border: 1px solid transparent; white-space: nowrap; }
.card-status > i { font-size: 9px; line-height: 1; }
.st-verified { color: #4CAF50; background: rgba(76, 175, 80, .12); border-color: rgba(76, 175, 80, .45); }
.st-unverified { color: #2196F3; background: rgba(33, 150, 243, .1); border-color: rgba(33, 150, 243, .4); }
.st-disputed { color: #F44336; background: rgba(244, 67, 54, .1); border-color: rgba(244, 67, 54, .45); }
.st-needs-review { color: #FF9800; background: rgba(255, 152, 0, .1); border-color: rgba(255, 152, 0, .5); }
.st-no-evidence, .st-legacy { color: #9E9E9E; background: rgba(158, 158, 158, .12); border-color: rgba(158, 158, 158, .35); }
.card-evidence-count { color: #2196F3; margin-left: auto; }
.cv-review-row { display: flex; flex-wrap: wrap; gap: 5px; }
.cv-review-btn { border: 1px solid var(--borderColor); background: transparent; color: var(--fontColor); border-radius: 4px; padding: 3px 8px; font-size: 10px; cursor: pointer; }
.cv-review-btn:hover:not(:disabled) { border-color: var(--fontActiveColor); color: var(--fontActiveColor); }
.cv-review-btn.ok:not(:disabled) { color: #4CAF50; border-color: rgba(76, 175, 80, .5); }
.cv-review-btn.warn:not(:disabled) { color: #FF9800; border-color: rgba(255, 152, 0, .5); }
.cv-review-btn:disabled { opacity: .4; cursor: not-allowed; }
.cv-author-note, .cv-review-note { font-size: 10px; color: #FF9800; padding: 3px 6px; background: rgba(255, 152, 0, .08); border-radius: 4px; }
.cv-evidence-empty { font-size: 10px; color: #FF9800; padding: 6px; border: 1px dashed rgba(255, 152, 0, .5); border-radius: 5px; line-height: 1.5; }
.cv-evidence-item { padding: 7px 8px; margin-bottom: 5px; border-radius: 6px; background: var(--menuColor); border-left: 2px solid #4CAF50; border-top: 1px solid var(--borderColor); border-right: 1px solid var(--borderColor); border-bottom: 1px solid var(--borderColor); }
.cv-evidence-item.ev-stale, .cv-evidence-item.ev-quote-missing, .cv-evidence-item.ev-missing-block { border-left-color: #FF9800; }
.cv-evidence-quote { font-size: 11px; line-height: 1.6; color: var(--fontColor); white-space: pre-wrap; word-break: break-word; }
.cv-evidence-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 5px; font-size: 9px; color: var(--fontColor); opacity: .8; }
.cv-evidence-item.ev-valid .ev-state { color: #4CAF50; }
.cv-evidence-item:not(.ev-valid) .ev-state { color: #FF9800; font-weight: 600; }
.ev-health { font-size: 9px; font-weight: 400; }
.ev-valid .ev-health, .ev-health.ev-valid { color: #4CAF50; }
.ev-health:not(.ev-valid) { color: #FF9800; }
.cv-evidence-open { border: none; background: transparent; color: var(--fontActiveColor); font-size: 9px; cursor: pointer; padding: 0; }
.cv-history { border: 1px solid var(--borderColor); border-radius: 8px; background: var(--backgroundColor); overflow: hidden; font-size: 10px; }
.cv-history > summary { list-style: none; cursor: pointer; display: flex; align-items: center; gap: 6px; padding: 8px 10px; font-size: 11px; color: var(--fontColor); user-select: none; }
.cv-history > summary::-webkit-details-marker { display: none; }
.cv-history > summary::after { content: '▾'; margin-left: auto; opacity: .5; transition: transform .15s; }
.cv-history[open] > summary::after { transform: rotate(180deg); }
.cv-history > summary:hover { background: var(--menuActiveColor); }
.cv-history[open] > summary { border-bottom: 1px solid var(--borderColor); }
.cv-history-row { margin: 0; padding: 6px 10px; border-left: 2px solid var(--borderColor); border-top: 1px solid var(--borderColor); }
.cv-history-row:first-of-type { border-top: 0; }
.cv-history-action { color: var(--fontColor); font-weight: 500; }
.cv-history-time { color: var(--fontColor); opacity: .55; margin-left: 6px; font-size: 9px; }
.cv-history-note { color: var(--fontColor); opacity: .75; font-size: 9px; margin-top: 2px; }
/* 语义类型：放在标题行内；候选类型只保留一个可悬停的提示图标 */
.card-type-chip { display: inline-flex; align-items: center; gap: 2px; flex: 0 1 auto; min-width: 0; max-width: 38%; padding: 0 4px; border-radius: 4px; font-size: 8.5px; line-height: 15px; color: var(--fontActiveColor); background: rgba(33, 150, 243, .1); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.card-type-chip.candidate { color: #FF9800; background: rgba(255, 152, 0, .12); }
.card-candidate-icon { flex: 0 0 auto; color: #FF9800; font-size: 11px; opacity: .85; cursor: help; }
.cv-type-candidate { margin-top: 6px; padding: 5px 6px; border-radius: 4px; font-size: 10px; line-height: 1.5; color: #FF9800; background: rgba(255, 152, 0, .08); }
.cv-facts { display: flex; flex-direction: column; gap: 4px; }
.cv-fact { display: flex; align-items: baseline; gap: 8px; padding: 4px 6px; border-radius: 4px; background: rgba(127, 127, 127, .07); font-size: 10px; }
.cv-fact-key { flex: 0 0 auto; max-width: 40%; color: var(--fontActiveColor); font-weight: 600; word-break: break-word; }
.cv-fact-value { flex: 1; min-width: 0; white-space: pre-wrap; word-break: break-word; }
</style>
