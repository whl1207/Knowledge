<!-- P0 核对队列：只处理已有对象的人工核对，不在这里自动裁决或静默覆盖。 -->
<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElMessageBox } from 'element-plus'
import {
  canVerifyKbItem,
  checkKbEvidenceRef,
  kbEvidenceHealthLabel,
  kbTrustLabel,
  kbTrustStatus,
  knowledgeMetaOf,
} from '@/shared/kbEvidence'
import type { KbEvidenceRef, KbEvidenceVerification, KbTrustStatus } from '@/shared/kbEvidence'
import { getKbRelationDisplayName } from '@/shared/kbSchema'

defineOptions({ name: 'KbReviewView' })

interface Props {
  store: any
  entities: any[]
  relations: any[]
  blocks: any[]
  onReview?: (kind: 'entity' | 'relation', id: string, status: KbEvidenceVerification, note?: string) => boolean | void
  onBackfillEvidence?: (entityId: string) => void
  onViewBlock?: (block: any) => void
  relationTypesText?: string
}

const props = defineProps<Props>()
const zh = () => props.store?.locales === 'zh'
const query = ref('')
type FilterKey = 'pending' | 'all' | 'verified' | 'disputed' | 'needs-review' | 'no-evidence' | 'legacy'
const filterKey = ref<FilterKey>('pending')
const expandedId = ref('')

const filters: Array<{ key: FilterKey; zh: string; en: string }> = [
  { key: 'pending', zh: '待处理', en: 'Pending' },
  { key: 'all', zh: '全部', en: 'All' },
  { key: 'verified', zh: '已核对', en: 'Verified' },
  { key: 'disputed', zh: '有争议', en: 'Disputed' },
  { key: 'needs-review', zh: '来源需复核', en: 'Needs review' },
  { key: 'no-evidence', zh: '无依据', en: 'No evidence' },
  { key: 'legacy', zh: '旧数据', en: 'Legacy' },
]

const allItems = computed(() => {
  const entityNames = new Map<string, string>()
  for (const e of props.entities) entityNames.set(e.id, e.name)
  const rows: any[] = []
  for (const e of props.entities) {
    const trust = kbTrustStatus(e, props.blocks)
    rows.push({
      key: `entity:${e.id}`, kind: 'entity', id: e.id, title: e.name,
      description: e.description || (zh() ? '无描述' : 'No description'),
      kindLabel: `${zh() ? '实体' : 'Entity'} · ${e.type || (zh() ? '未分类' : 'Unclassified')}${e.typeCandidate ? `（${zh() ? '候选' : 'candidate'}：${e.typeCandidate}）` : ''}${Array.isArray(e.facts) && e.facts.length ? ` · ${e.facts.length} ${zh() ? '条事实' : 'facts'}` : ''}`,
      meta: knowledgeMetaOf(e), trust, canVerify: canVerifyKbItem(e, props.blocks),
    })
  }
  for (const r of props.relations) {
    const trust = kbTrustStatus(r, props.blocks)
    const source = entityNames.get(r.source) || r.source
    const target = entityNames.get(r.target) || r.target
    rows.push({
      key: `relation:${r.id}`, kind: 'relation', id: r.id, title: `${source} → ${target}`,
      description: r.description || (zh() ? '（无关系说明）' : '(No relation description)'),
      kindLabel: `${zh() ? '关系' : 'Relation'} · ${getKbRelationDisplayName(r.type || 'related_to', zh(), props.relationTypesText || '')}`,
      meta: knowledgeMetaOf(r), trust, canVerify: canVerifyKbItem(r, props.blocks),
    })
  }
  return rows
})

const matchesFilter = (item: any, f: FilterKey) => {
  if (f === 'all') return true
  if (f === 'pending') return item.trust.status !== 'verified'
  return item.trust.status === f
}

const countOf = (f: FilterKey) => allItems.value.filter((item) => matchesFilter(item, f)).length

const visibleItems = computed(() => {
  const kw = query.value.trim().toLowerCase()
  return allItems.value.filter((item) => matchesFilter(item, filterKey.value) && (!kw
    || item.title.toLowerCase().includes(kw)
    || String(item.description).toLowerCase().includes(kw)
    || item.meta.evidence.some((e: KbEvidenceRef) => e.quote.toLowerCase().includes(kw))))
})

const evidenceState = (ref: KbEvidenceRef) => checkKbEvidenceRef(ref, props.blocks)
const blockForRef = (ref: KbEvidenceRef) => props.blocks.find((b: any) => b.id === ref.blockId)
const fileNameOf = (path: string) => String(path || '').split(/[\\/]/).pop() || path || '—'
const statusLabel = (status: KbTrustStatus) => kbTrustLabel(status, zh())
const healthLabel = (health: any) => kbEvidenceHealthLabel(health, zh())
const originLabel = (origin: string) => ({
  llm: zh() ? '模型抽取' : 'LLM extraction', human: zh() ? '人工创建/编辑' : 'Human',
  imported: zh() ? '导入补查' : 'Imported', 'legacy-unknown': zh() ? '旧数据，来源未知' : 'Legacy, unknown source',
} as any)[origin] || origin
const statusIcon = (status: KbTrustStatus) => ({
  verified: 'fa-check-circle', unverified: 'fa-circle-o', disputed: 'fa-exclamation-circle',
  'needs-review': 'fa-refresh', 'no-evidence': 'fa-quote-left', legacy: 'fa-history',
} as Record<KbTrustStatus, string>)[status] || 'fa-circle-o'
const statusShort = (status: KbTrustStatus) => ({
  verified: zh() ? '已核对' : 'Verified',
  unverified: zh() ? '未核对' : 'Unverified',
  disputed: zh() ? '有争议' : 'Disputed',
  'needs-review': zh() ? '需复核' : 'Review',
  'no-evidence': zh() ? '无依据' : 'No source',
  legacy: zh() ? '旧数据' : 'Legacy',
} as Record<KbTrustStatus, string>)[status] || status
const originIcon = (origin: string) => ({
  llm: 'fa-magic', human: 'fa-user', imported: 'fa-download', 'legacy-unknown': 'fa-question',
} as Record<string, string>)[origin] || 'fa-question'
const originTitle = (origin: string) => `${zh() ? '来源' : 'Origin'}：${originLabel(origin)}`
const evidenceTitle = (item: any) => zh()
  ? `原文依据：${item.trust.validCount}/${item.trust.evidenceCount} 条有效 · ${healthLabel(item.trust.health)}`
  : `Evidence: ${item.trust.validCount}/${item.trust.evidenceCount} valid · ${healthLabel(item.trust.health)}`
const evidenceBadgeClass = (item: any) => item.trust.health === 'valid' ? 'good' : item.trust.evidenceCount === 0 ? 'none' : 'warn'

async function decide(item: any, next: KbEvidenceVerification) {
  let note = ''
  if (next === 'disputed') {
    try {
      const result: any = await ElMessageBox.prompt(
        zh() ? '可填写争议原因或需要核对的地方（可留空）' : 'Optional reason or what needs checking',
        zh() ? '标记有争议' : 'Mark disputed',
        { confirmButtonText: zh() ? '保存' : 'Save', cancelButtonText: zh() ? '取消' : 'Cancel', inputPlaceholder: zh() ? '例如：与最新版教材表述不一致' : 'Optional note' },
      )
      note = String(result?.value || '').trim()
    } catch { return }
  }
  props.onReview?.(item.kind, item.id, next, note)
}

function openEvidence(item: any) {
  expandedId.value = expandedId.value === item.key ? '' : item.key
}
</script>

<template>
  <div class="rv-root">
    <!-- 单行工具栏：与切片/题库/实体等知识页共用 kb-view.css 的 kt-* 样式 -->
    <div class="kt-toolbar rv-toolbar">
      <div class="kt-search" :title="zh() ? '搜索实体、关系、描述或证据原文' : 'Search entities, relations, descriptions or source excerpts'">
        <i class="fa fa-search"></i>
        <input v-model="query" class="kt-search-input" :placeholder="zh() ? '搜索名称、描述或证据…' : 'Search name, description, evidence…'" />
      </div>
      <select v-model="filterKey" class="kt-select rv-filter-select" :title="zh() ? '按核对状态筛选' : 'Filter by verification status'" :aria-label="zh() ? '按核对状态筛选' : 'Filter by verification status'">
        <option v-for="f in filters" :key="f.key" :value="f.key">{{ zh() ? f.zh : f.en }} ({{ countOf(f.key) }})</option>
      </select>
      <span class="kt-spacer"></span>
      <span class="kt-label" :title="zh() ? '当前显示条数 / 全部实体与关系数' : 'Showing / total entities and relations'"><i class="fa fa-list"></i> {{ visibleItems.length }}/{{ allItems.length }}</span>
    </div>

    <div class="rv-list scoll">
      <div v-if="!allItems.length" class="rv-empty">
        <i class="fa fa-cubes"></i>
        <div>{{ zh() ? '还没有实体或关系可核对' : 'No entities or relations to review yet' }}</div>
        <small>{{ zh() ? '先在「实体」中抽取本体，再回到这里查看证据。' : 'Build entities first.' }}</small>
      </div>
      <div v-else-if="!visibleItems.length" class="rv-empty">
        <i class="fa fa-check-circle-o"></i>
        <div>{{ zh() ? '当前筛选下没有需要处理的条目' : 'Nothing matches the current filter' }}</div>
        <small>{{ zh() ? '可以切换到「全部」或清除搜索。' : 'Try All or clear the search.' }}</small>
      </div>

      <article v-for="item in visibleItems" :key="item.key" class="rv-item" :class="'rv-st-' + item.trust.status">
        <div class="rv-item-head">
          <span class="rv-kind" :title="item.kindLabel" :aria-label="item.kindLabel"><i class="fa" :class="item.kind === 'entity' ? 'fa-cube' : 'fa-link'"></i></span>
          <span class="rv-item-title" :title="item.title">{{ item.title }}</span>
          <div class="rv-meta">
            <span class="rv-badge" :title="originTitle(item.meta.origin)" :aria-label="originTitle(item.meta.origin)"><i class="fa" :class="originIcon(item.meta.origin)"></i></span>
            <span class="rv-badge rv-evidence-badge" :class="evidenceBadgeClass(item)" :title="evidenceTitle(item)" :aria-label="evidenceTitle(item)"><i class="fa fa-quote-left"></i> {{ item.trust.validCount }}/{{ item.trust.evidenceCount }}</span>
            <span v-if="item.meta.descriptionAuthor === 'human'" class="rv-badge edited" :title="zh() ? '描述由人工编辑；编辑不等于已核对' : 'Description is human-edited; editing is not verification'" :aria-label="zh() ? '人工编辑' : 'Human-edited'"><i class="fa fa-pencil"></i></span>
            <span v-if="item.meta.reviewNote" class="rv-badge warn" :title="item.meta.reviewNote" :aria-label="item.meta.reviewNote"><i class="fa fa-comment-o"></i></span>
            <span class="rv-status" :class="'rv-st-' + item.trust.status" :title="statusLabel(item.trust.status)" :aria-label="statusLabel(item.trust.status)">
              <i class="fa" :class="statusIcon(item.trust.status)"></i> {{ statusShort(item.trust.status) }}
            </span>
          </div>
        </div>
        <div class="rv-description" :title="item.description">{{ item.description }}</div>
        <div class="rv-actions">
          <button v-if="item.meta.verification !== 'verified'" class="rv-btn rv-icon-btn ok" :disabled="!item.canVerify" :title="item.canVerify ? (zh() ? '核对通过：当前有仍与原文匹配的依据' : 'Verify: there are valid source excerpts') : (zh() ? '不能核对通过：没有有效的原文摘录，请先补查依据或重新抽取' : 'Cannot verify: no valid source excerpts')" :aria-label="zh() ? '核对通过' : 'Verify'" @click="decide(item, 'verified')">
            <i class="fa fa-check"></i>
          </button>
          <button v-if="item.meta.verification !== 'disputed'" class="rv-btn rv-icon-btn warn" :title="zh() ? '标记有争议：可填写需要核对的原因' : 'Mark disputed (optional note)'" :aria-label="zh() ? '标记有争议' : 'Mark disputed'" @click="decide(item, 'disputed')">
            <i class="fa fa-exclamation-circle"></i>
          </button>
          <button v-if="item.meta.verification !== 'unverified'" class="rv-btn rv-icon-btn" :title="zh() ? '恢复待核对：撤销已核对或有争议状态' : 'Reset to unverified'" :aria-label="zh() ? '恢复待核对' : 'Reset to unverified'" @click="decide(item, 'unverified')">
            <i class="fa fa-undo"></i>
          </button>
          <button v-if="item.kind === 'entity' && item.meta.evidence.length === 0 && onBackfillEvidence" class="rv-btn rv-icon-btn" :title="zh() ? '从关联切片补查依据：查找实体附近的原文片段，仍需人工核对' : 'Find source excerpts near the entity in related blocks; remains unverified'" :aria-label="zh() ? '从关联切片补查依据' : 'Find excerpts in related blocks'" @click="onBackfillEvidence(item.id)">
            <i class="fa fa-search"></i>
          </button>
          <span class="rv-flex"></span>
          <button class="rv-btn evidence-toggle" :class="{ active: expandedId === item.key }" :title="expandedId === item.key ? (zh() ? '收起证据' : 'Hide evidence') : (zh() ? `查看证据（${item.meta.evidence.length} 条）` : `Show evidence (${item.meta.evidence.length})`)" :aria-label="zh() ? '查看证据' : 'Show evidence'" :aria-expanded="expandedId === item.key" @click="openEvidence(item)">
            <i class="fa fa-quote-left"></i><span class="rv-count">{{ item.meta.evidence.length }}</span>
            <i class="fa" :class="expandedId === item.key ? 'fa-angle-up' : 'fa-angle-down'"></i>
          </button>
        </div>

        <div v-if="expandedId === item.key" class="rv-evidence">
          <div v-if="!item.meta.evidence.length" class="rv-evidence-empty">
            <i class="fa fa-exclamation-triangle"></i>
            {{ zh() ? '没有可核验的原文摘录，不能核对通过。可以标记争议、编辑或重新抽取；关系没有原文证据时不能自动补查。' : 'No verifiable excerpt, so it cannot be verified. Mark disputed, edit or re-extract.' }}
          </div>
          <div v-for="ref in item.meta.evidence" :key="ref.id" class="rv-evidence-item" :class="'rv-ev-' + evidenceState(ref)">
            <div class="rv-quote">“{{ ref.quote }}”</div>
            <div class="rv-evidence-meta">
              <span class="rv-ev-state">{{ healthLabel(evidenceState(ref)) }}</span>
              <span :title="ref.filePath"><i class="fa fa-file-text-o"></i> {{ fileNameOf(ref.filePath) }}</span>
              <span>#{{ ref.start }}–{{ ref.end }}</span>
              <span class="rv-flex"></span>
              <button v-if="blockForRef(ref)" class="rv-open" :title="zh() ? '定位原文：跳转到该切片并高亮' : 'Open the source slice and highlight it'" :aria-label="zh() ? '定位原文' : 'Open source'" @click="blockForRef(ref) && onViewBlock && onViewBlock(blockForRef(ref))">
                <i class="fa fa-external-link"></i>
              </button>
            </div>
          </div>
          <div v-if="item.meta.reviewedAt" class="rv-reviewed-at">{{ zh() ? '最近核对' : 'Last reviewed' }}：{{ new Date(item.meta.reviewedAt).toLocaleString() }}</div>
        </div>
      </article>
    </div>
  </div>
</template>

<style scoped>
.rv-root { display: flex; flex-direction: column; height: 100%; width: 100%; overflow: hidden; background: var(--backgroundColor); color: var(--fontColor); }
.rv-filter-select { width: auto; min-width: 120px; }
.rv-list { flex: 1; min-height: 0; overflow: auto; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 320px), 1fr)); gap: 5px; padding: 5px; align-content: start; }
.rv-empty { grid-column: 1 / -1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 7px; min-height: 70vh; opacity: .65; text-align: center; }
.rv-empty > i { font-size: 34px; }
.rv-empty small { font-size: 10px; opacity: .75; }
.rv-item { min-width: 0; display: flex; flex-direction: column; border: 1px solid var(--borderColor); border-radius: 6px; padding: 5px; }
.rv-item-head { display: flex; align-items: center; gap: 6px; flex-wrap: nowrap; min-width: 0; }
.rv-kind { width: 23px; height: 23px; flex: 0 0 23px; display: inline-flex; align-items: center; justify-content: center; font-size: 11px; color: var(--fontActiveColor); background: rgba(33, 150, 243, .1); border-radius: 5px; cursor: help; }
.rv-item-title { flex: 1; min-width: 0; font-size: 12px; font-weight: 600; color: var(--fontActiveColor); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rv-status { display: inline-flex; align-items: center; gap: 4px; flex: 0 0 auto; font-size: 9px; border-radius: 9px; padding: 1px 7px; white-space: nowrap; border: 1px solid currentColor; cursor: help; }
.rv-status.rv-st-verified { color: #4CAF50; }
.rv-status.rv-st-unverified { color: #2196F3; }
.rv-status.rv-st-disputed { color: #F44336; }
.rv-status.rv-st-needs-review { color: #FF9800; }
.rv-status.rv-st-no-evidence, .rv-status.rv-st-legacy { color: #9E9E9E; }
.rv-description { display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; font-size: 11px; line-height: 1.55; margin: 6px 0; white-space: pre-wrap; word-break: break-word; cursor: help; }
.rv-meta { display: flex; flex-wrap: nowrap; flex: 0 0 auto; align-items: center; gap: 4px; font-size: 9px; opacity: .82; margin: 0 0 0 auto; }
.rv-badge { width: 23px; height: 20px; display: inline-flex; align-items: center; justify-content: center; gap: 3px; border-radius: 4px; background: rgba(127, 127, 127, .12); color: var(--fontColor); font-size: 9px; cursor: help; }
.rv-evidence-badge { width: auto; padding: 0 6px; }
.rv-badge.good { color: #4CAF50; background: rgba(76, 175, 80, .12); }
.rv-badge.warn { color: #FF9800; background: rgba(255, 152, 0, .12); }
.rv-badge.none { opacity: .55; }
.rv-badge.edited { color: #2196F3; background: rgba(33, 150, 243, .1); }
.rv-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; margin-top: auto; }
.rv-btn { border: 1px solid var(--borderColor); background: transparent; color: var(--fontColor); border-radius: 4px; padding: 3px 8px; font-size: 10px; cursor: pointer; }
.rv-icon-btn { width: 27px; height: 27px; padding: 0; display: inline-flex; align-items: center; justify-content: center; font-size: 12px; }
.rv-btn:hover:not(:disabled) { border-color: #2196F3; color: #2196F3; }
.rv-btn.ok:not(:disabled) { color: #4CAF50; border-color: rgba(76, 175, 80, .5); }
.rv-btn.warn { color: #FF9800; border-color: rgba(255, 152, 0, .45); }
.evidence-toggle { height: 27px; padding: 0 7px; gap: 4px; display: inline-flex; align-items: center; justify-content: center; }
.evidence-toggle.active { color: #2196F3; border-color: #2196F3; background: rgba(33, 150, 243, .08); }
.rv-count { font-size: 10px; font-weight: 600; }
.rv-btn:disabled { opacity: .38; cursor: not-allowed; }
.rv-flex { flex: 1; }
.rv-evidence { margin-top: 8px; padding-top: 7px; border-top: 1px dashed var(--borderColor); }
.rv-evidence-empty { color: #FF9800; font-size: 10px; line-height: 1.5; }
.rv-evidence-item { padding: 6px 8px; background: rgba(127, 127, 127, .06); border-left: 2px solid #4CAF50; border-radius: 4px; margin-bottom: 5px; }
.rv-evidence-item.rv-ev-stale, .rv-evidence-item.rv-ev-quote-missing, .rv-evidence-item.rv-ev-missing-block { border-left-color: #FF9800; }
.rv-quote { font-size: 11px; line-height: 1.6; white-space: pre-wrap; word-break: break-word; }
.rv-evidence-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 5px 9px; margin-top: 4px; font-size: 9px; opacity: .75; }
.rv-evidence-item.rv-ev-valid .rv-ev-state { color: #4CAF50; }
.rv-evidence-item:not(.rv-ev-valid) .rv-ev-state { color: #FF9800; font-weight: 600; }
.rv-open { width: 23px; height: 23px; border: none; border-radius: 4px; display: inline-flex; align-items: center; justify-content: center; background: transparent; color: #2196F3; cursor: pointer; padding: 0; font-size: 10px; }
.rv-open:hover { background: rgba(33, 150, 243, .1); }
.rv-reviewed-at { font-size: 9px; opacity: .55; margin-top: 4px; }
</style>
