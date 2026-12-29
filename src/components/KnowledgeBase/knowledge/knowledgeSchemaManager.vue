<!-- 知识类型 Schema 管理：名称/别名/说明/适用范围 + 事实、检索、关系行为 + 未知候选与覆盖率。 -->
<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  KB_DEFAULT_TYPE_NAMES,
  kbSchemaCoverage,
  makeKbTypeDef,
  normalizeKnowledgeSchema,
  parseKbRelationCodes,
  splitKbList,
  validateKbKnowledgeSchema,
} from '@/shared/kbSchema'
import type { KbEntityTypeDef, KbKnowledgeSchema } from '@/shared/kbSchema'

defineOptions({ name: 'KnowledgeSchemaManager' })

const props = defineProps<{ store: any; model: any; entities?: any[] }>()
const zh = () => props.store?.locales === 'zh'
const schema = computed<KbKnowledgeSchema>(() => {
  if (!props.model.knowledgeSchema?.types) props.model.knowledgeSchema = normalizeKnowledgeSchema(undefined, props.model.ontologyEntityTypes)
  return props.model.knowledgeSchema
})
const entities = computed<any[]>(() => Array.isArray(props.entities) ? props.entities : [])
const coverage = computed(() => kbSchemaCoverage(schema.value, entities.value))
const validation = computed(() => validateKbKnowledgeSchema(schema.value))
const relationCodes = computed(() => parseKbRelationCodes(String(props.model.ontologyRelationTypes || '')))
const expandedTypeId = ref('')

const pendingCandidates = computed(() => {
  const count = coverage.value.unknownTypes || {}
  return schema.value.candidates.map((c) => ({ ...c, count: count[c.name] ?? c.count }))
})
const ignoredCount = computed(() => schema.value.ignoredTypes.length)

function touch() { schema.value.updatedAt = Date.now() }
function toggleType(t: KbEntityTypeDef) { expandedTypeId.value = expandedTypeId.value === t.id ? '' : t.id }

function addType() {
  const s = schema.value
  let i = 1
  let name = zh() ? '新类型' : 'New type'
  while (s.types.some((t) => t.name.toLowerCase() === name.toLowerCase())) name = `${zh() ? '新类型' : 'New type'} ${++i}`
  const t = makeKbTypeDef(name, { description: '' })
  s.types.push(t)
  expandedTypeId.value = t.id
  touch()
}

async function removeType(t: KbEntityTypeDef) {
  const s = schema.value
  try {
    await ElMessageBox.confirm(
      zh() ? `删除类型「${t.name}」？已使用它的实体条目会转为候选类型，不会丢失原文实体。` : `Delete type "${t.name}"? Existing entities will become type candidates; no entities are deleted.`,
      zh() ? '删除类型' : 'Delete type', { type: 'warning', confirmButtonText: zh() ? '删除' : 'Delete', cancelButtonText: zh() ? '取消' : 'Cancel' })
  } catch { return }
  s.types = s.types.filter((x) => x !== t)
  if (!s.types.length) { s.types = normalizeKnowledgeSchema(undefined, props.model.ontologyEntityTypes).types }
  if (!s.types.some((x) => x.name === s.defaultType)) {
    s.defaultType = (s.types.find((x) => x.name === '概念') || s.types[0]).name
  }
  touch()
}

function onRenameType(t: KbEntityTypeDef, event: Event) {
  const input = event.target as HTMLInputElement
  const old = t.name
  const next = String(input.value || '').trim()
  if (!next || next === old) { input.value = old; return }
  const conflict = schema.value.types.some((other) => other !== t && [other.name, ...other.aliases].some((n) => n.toLowerCase() === next.toLowerCase()))
  if (conflict) {
    ElMessage.warning(zh() ? `类型或别名「${next}」已存在` : `Type or alias "${next}" already exists`)
    input.value = old
    return
  }
  t.name = next
  if (old && !t.aliases.some((a) => a.toLowerCase() === old.toLowerCase())) t.aliases = [...t.aliases, old]
  if (schema.value.defaultType.toLowerCase() === old.toLowerCase()) schema.value.defaultType = next
  touch()
}

function setList(t: KbEntityTypeDef, field: 'aliases' | 'scope' | 'allowedRelations', event: Event) {
  const raw = String((event.target as HTMLInputElement).value || '')
  if (field === 'allowedRelations') t[field] = splitKbList(raw).map((x) => x.toLowerCase().replace(/[\s-]+/g, '_')).filter(Boolean)
  else t[field] = splitKbList(raw)
  inputSyncAllowed(t, field, event)
  touch()
}

/** 只读输入框的显示同步（不直接改 v-model，避免中文输入法/顿号被过早拆成标签）。 */
function inputSyncAllowed(t: KbEntityTypeDef, field: 'aliases' | 'scope' | 'allowedRelations', event: Event) {
  const input = event.target as HTMLInputElement
  if (field === 'aliases') input.value = t.aliases.join('、')
  else if (field === 'scope') input.value = t.scope.join('、')
  else input.value = t.allowedRelations.join('、')
}

function toggleAllowedRelation(t: KbEntityTypeDef, code: string) {
  t.allowedRelations = t.allowedRelations.includes(code)
    ? t.allowedRelations.filter((x) => x !== code)
    : [...t.allowedRelations, code]
  touch()
}

function approveCandidate(name: string) {
  const s = schema.value
  if (s.types.some((t) => t.name.toLowerCase() === name.toLowerCase() || t.aliases.some((a) => a.toLowerCase() === name.toLowerCase()))) {
    s.candidates = s.candidates.filter((c) => c.name.toLowerCase() !== name.toLowerCase())
    return
  }
  const t = makeKbTypeDef(name, { description: '', extractFacts: false, retrieval: true, allowedRelations: [] })
  s.types.push(t)
  s.candidates = s.candidates.filter((c) => c.name.toLowerCase() !== name.toLowerCase())
  s.ignoredTypes = s.ignoredTypes.filter((x) => x.toLowerCase() !== name.toLowerCase())
  expandedTypeId.value = t.id
  touch()
  ElMessage.success(zh() ? `已将「${name}」加入正式类型，请补充说明并设置行为` : `Added "${name}" as a declared type`)
}

function ignoreCandidate(name: string) {
  const s = schema.value
  s.candidates = s.candidates.filter((c) => c.name.toLowerCase() !== name.toLowerCase())
  if (!s.ignoredTypes.some((x) => x.toLowerCase() === name.toLowerCase())) s.ignoredTypes.push(name)
  touch()
}

function restoreIgnored(name: string) {
  const s = schema.value
  s.ignoredTypes = s.ignoredTypes.filter((x) => x.toLowerCase() !== name.toLowerCase())
  touch()
}

function resetSchema() {
  schema.value.types = normalizeKnowledgeSchema(undefined, KB_DEFAULT_TYPE_NAMES.join('、')).types
  schema.value.defaultType = '概念'
  schema.value.candidates = []
  schema.value.ignoredTypes = []
  touch()
}

const typePercent = (name: string) => coverage.value.total ? Math.round(((coverage.value.byType[name] || 0) / coverage.value.total) * 1000) / 10 : 0
</script>

<template>
  <div class="ksm-root">
    <div class="ksm-hero">
      <div class="ksm-hero-main">
        <div class="ksm-title"><i class="fa fa-sitemap"></i> {{ zh() ? '知识类型 Schema' : 'Knowledge Type Schema' }}</div>
        <div class="ksm-sub">{{ zh() ? '类型决定实体如何归档、是否抽取事实、是否参与本体检索，以及允许建立哪些关系。未知类型只作为候选。' : 'Types decide filing, fact extraction, ontology retrieval and allowed relations. Unknown types stay as candidates.' }}</div>
      </div>
      <div class="ksm-stats">
        <div class="ksm-stat"><b>{{ schema.types.length }}</b><span>{{ zh() ? '声明类型' : 'Declared' }}</span></div>
        <div class="ksm-stat" :class="{ warn: coverage.percent < 80 }"><b>{{ coverage.percent }}%</b><span>{{ zh() ? '类型覆盖率' : 'Coverage' }}</span></div>
        <div class="ksm-stat" :class="{ orange: pendingCandidates.length > 0 }"><b>{{ pendingCandidates.length }}</b><span>{{ zh() ? '待确认候选' : 'Candidates' }}</span></div>
      </div>
    </div>

    <div class="ksm-coverage">
      <div class="ksm-coverage-head">
        <span><i class="fa fa-pie-chart"></i> {{ zh() ? `已声明类型覆盖 ${coverage.declared}/${coverage.total} 个实体` : `${coverage.declared}/${coverage.total} entities use declared types` }}</span>
        <span v-if="coverage.unknown" class="ksm-warn-text"><i class="fa fa-exclamation-triangle"></i> {{ zh() ? `${coverage.unknown} 个实体仍是未知/越界类型候选` : `${coverage.unknown} entities are unknown/out-of-scope candidates` }}</span>
      </div>
      <div class="ksm-bar"><i :style="{ width: coverage.percent + '%' }"></i></div>
    </div>

    <div v-if="validation.errors.length || validation.warnings.length" class="ksm-validation">
      <div v-for="(e, i) in validation.errors" :key="'e'+i" class="ksm-error"><i class="fa fa-times-circle"></i> {{ e }}</div>
      <div v-for="(w, i) in validation.warnings" :key="'w'+i" class="ksm-warning"><i class="fa fa-exclamation-triangle"></i> {{ w }}</div>
    </div>

    <!-- 待确认候选：未知类型不静默成为正式类型 -->
    <section v-if="pendingCandidates.length" class="ksm-section ksm-candidates">
      <div class="ksm-section-head">
        <div><i class="fa fa-inbox"></i> {{ zh() ? '待确认类型候选' : 'Type candidates' }} <span class="ksm-count">{{ pendingCandidates.length }}</span></div>
        <small>{{ zh() ? '这些名称来自模型抽取，但不在当前来源的声明类型/别名中；实体暂归默认类型。' : 'Proposed by extraction but not declared for this source; entities use the default type until approved.' }}</small>
      </div>
      <div class="ksm-candidate-list">
        <div v-for="c in pendingCandidates" :key="c.name" class="ksm-candidate">
          <div class="ksm-candidate-main">
            <div><span class="ksm-candidate-name">{{ c.name }}</span><span class="ksm-candidate-count"><i class="fa fa-cube"></i> {{ c.count }}</span></div>
            <div v-if="c.examples && c.examples.length" class="ksm-candidate-examples">{{ zh() ? '示例' : 'Examples' }}：{{ c.examples.join('、') }}</div>
          </div>
          <button class="ksm-mini-btn ok" :title="zh() ? '批准为正式类型' : 'Approve as a declared type'" @click="approveCandidate(c.name)"><i class="fa fa-check"></i> {{ zh() ? '加入类型' : 'Approve' }}</button>
          <button class="ksm-mini-btn" :title="zh() ? '不再提示，但覆盖率仍会显示未覆盖' : 'Ignore but still count as uncovered'" @click="ignoreCandidate(c.name)"><i class="fa fa-eye-slash"></i> {{ zh() ? '忽略' : 'Ignore' }}</button>
        </div>
      </div>
      <div v-if="ignoredCount" class="ksm-ignored">
        <span>{{ zh() ? `已忽略 ${ignoredCount} 个候选：` : `${ignoredCount} ignored candidates:` }}</span>
        <button v-for="name in schema.ignoredTypes" :key="name" class="ksm-ignored-chip" :title="zh() ? '恢复候选' : 'Restore candidate'" @click="restoreIgnored(name)">{{ name }} <i class="fa fa-undo"></i></button>
      </div>
    </section>

    <!-- 已声明类型 -->
    <section class="ksm-section">
      <div class="ksm-section-head ksm-section-head-row">
        <div><i class="fa fa-tags"></i> {{ zh() ? '声明类型' : 'Declared types' }} <span class="ksm-count">{{ schema.types.length }}</span>
          <small>{{ zh() ? '展开后编辑名称、别名、说明、适用目录/来源和行为。别名自动归一到 canonical 类型。' : 'Expand to edit name, aliases, description, scope and behavior.' }}</small>
        </div>
        <div class="ksm-head-actions">
          <button class="ksm-mini-btn" :title="zh() ? '重置为默认类型列表（丢失当前类型编辑）' : 'Reset to default types'" @click="resetSchema"><i class="fa fa-history"></i></button>
          <button class="ksm-mini-btn primary" @click="addType"><i class="fa fa-plus"></i> {{ zh() ? '新类型' : 'New type' }}</button>
        </div>
      </div>

      <div class="ksm-types">
        <div v-for="t in schema.types" :key="t.id" class="ksm-type" :class="{ expanded: expandedTypeId === t.id }">
          <div class="ksm-type-head" @click="toggleType(t)">
            <div class="ksm-type-name-wrap">
              <span class="ksm-type-name">{{ t.name || (zh() ? '未命名' : 'Unnamed') }}</span>
              <span v-if="t.name === schema.defaultType" class="ksm-default" :title="zh() ? '未知类型暂归入此类型' : 'Fallback type for unknown types'">{{ zh() ? '默认归类' : 'Fallback' }}</span>
            </div>
            <div class="ksm-type-desc" :title="t.description">{{ t.description || (zh() ? '尚未填写说明' : 'No description') }}</div>
            <div class="ksm-behaviors" @click.stop>
              <span class="ksm-behavior" :class="{ on: t.extractFacts }" :title="zh() ? '事实抽取：允许时模型可为这种类型返回 facts' : 'Fact extraction'"><i class="fa fa-list-ul"></i></span>
              <span class="ksm-behavior" :class="{ on: t.retrieval }" :title="zh() ? '参与本体检索：实体链接/图谱扩展/社区通道' : 'Ontology retrieval'"><i class="fa fa-sitemap"></i></span>
              <span class="ksm-behavior" :title="t.allowedRelations.length ? (zh() ? `允许关系：${t.allowedRelations.join('、')}` : `Allowed relations: ${t.allowedRelations.join(', ')}`) : (zh() ? '允许关系：不限' : 'Relations: unrestricted')"><i class="fa fa-link"></i> {{ t.allowedRelations.length || '∞' }}</span>
              <span class="ksm-behavior" v-if="coverage.byType[t.name]" :title="zh() ? '当前实体数' : 'Entities'"><i class="fa fa-cube"></i> {{ coverage.byType[t.name] }}</span>
            </div>
            <i class="fa ksm-chevron" :class="expandedTypeId === t.id ? 'fa-angle-up' : 'fa-angle-down'"></i>
          </div>

          <div v-if="expandedTypeId === t.id" class="ksm-type-body">
            <div class="ksm-grid2">
              <label class="ksm-field">
                <span class="ksm-label">{{ zh() ? '名称' : 'Name' }}</span>
                <input class="ksm-input" :value="t.name" :title="zh() ? '改名会自动把旧名加入别名，已有实体按别名重解析' : 'Old name is added as an alias'" @change="onRenameType(t, $event)" />
              </label>
              <label class="ksm-field">
                <span class="ksm-label">{{ zh() ? '别名（顿号/逗号分隔）' : 'Aliases' }}</span>
                <input class="ksm-input" :value="t.aliases.join('、')" :placeholder="zh() ? '如：人物、person' : 'e.g. person'" @change="setList(t, 'aliases', $event)" />
              </label>
              <label class="ksm-field ksm-wide">
                <span class="ksm-label">{{ zh() ? '说明' : 'Description' }}</span>
                <input class="ksm-input" v-model="t.description" :placeholder="zh() ? '这个类型包含什么？会作为模型抽取的语义提示' : 'What belongs to this type? Used as model guidance'" />
              </label>
              <label class="ksm-field ksm-wide">
                <span class="ksm-label">{{ zh() ? '适用目录/来源' : 'Applies to directories/sources' }} <small>{{ zh() ? '（留空=全部；支持 * ?；匹配路径、文件名、标签或扩展名）' : '(empty=all; path, filename, label or extension; * ? wildcards)' }}</small></span>
                <input class="ksm-input" :value="t.scope.join('、')" :placeholder="zh() ? '如：教材/*、notes/**、*.pdf' : 'e.g. books/*, *.pdf'" @change="setList(t, 'scope', $event)" />
              </label>
            </div>

            <div class="ksm-toggle-row">
              <label class="ksm-toggle" :title="zh() ? '允许时，抽取提示词会要求模型为这种实体补充 facts（键值事实）；关闭则丢弃这些事实' : 'Allow typed facts extraction for this entity type'">
                <input type="checkbox" v-model="t.extractFacts" @change="touch" />
                <span class="ksm-toggle-ui"></span>
                <span><i class="fa fa-list-ul"></i> {{ zh() ? '抽取事实' : 'Extract facts' }}</span>
              </label>
              <label class="ksm-toggle" :title="zh() ? '决定这种类型的实体是否进入实体链接、图谱扩展、社区等本体检索通道；不关闭原文切片检索' : 'Enable entity linking, graph traversal and ontology channels; raw slice retrieval stays available'">
                <input type="checkbox" v-model="t.retrieval" @change="touch" />
                <span class="ksm-toggle-ui"></span>
                <span><i class="fa fa-sitemap"></i> {{ zh() ? '参与本体检索' : 'Ontology retrieval' }}</span>
              </label>
            </div>

            <div class="ksm-relations">
              <div class="ksm-label"><i class="fa fa-link"></i> {{ zh() ? '允许的关系' : 'Allowed relations' }} <small>{{ zh() ? '（不选=不限；源和目标类型都允许才会写入关系）' : '(none selected = unrestricted; both endpoint types must allow it)' }}</small></div>
              <div class="ksm-rel-chips">
                <button v-for="code in relationCodes" :key="code" class="ksm-rel-chip" :class="{ on: t.allowedRelations.includes(code) }" type="button" @click="toggleAllowedRelation(t, code)">{{ code }}</button>
              </div>
              <div class="ksm-rel-summary">{{ t.allowedRelations.length ? `${zh() ? '仅允许' : 'Only'}：${t.allowedRelations.join('、')}` : (zh() ? '当前：所有关系类型均允许' : 'Currently: all relation types allowed') }}</div>
            </div>

            <div class="ksm-type-foot">
              <span class="ksm-entity-stat"><i class="fa fa-cube"></i> {{ coverage.byType[t.name] || 0 }} {{ zh() ? '个正式实体' : 'entities' }}<template v-if="coverage.byType[t.name]"> · {{ typePercent(t.name) }}%</template></span>
              <button class="ksm-danger" @click="removeType(t)"><i class="fa fa-trash"></i> {{ zh() ? '删除类型' : 'Delete type' }}</button>
            </div>
          </div>
        </div>
      </div>
    </section>

    <div class="ksm-footnote">
      <i class="fa fa-info-circle"></i>
      {{ zh() ? '旧知识库没有 Schema 时自动从原来的「实体类型描述词」迁移；已有实体下次保存时写入新字段。修改只影响当前知识库，记得保存 .kb。' : 'Older KBs migrate from the legacy entity-type prompt list. Schema edits apply to this knowledge base; save the .kb to keep them.' }}
    </div>
  </div>
</template>

<style scoped>
.ksm-root { display: flex; flex-direction: column; gap: 6px; font-size: 11px; color: var(--fontColor); }
.ksm-hero { display: flex; gap: 10px; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; padding: 7px 9px; border: 1px solid var(--borderColor); border-radius: 7px; background: var(--menuColor); }
.ksm-hero-main { flex: 1; min-width: 220px; }
.ksm-title { font-size: 13px; font-weight: 650; color: var(--fontActiveColor); display: flex; align-items: center; gap: 6px; }
.ksm-sub { margin-top: 4px; font-size: 10px; line-height: 1.55; opacity: .68; }
.ksm-stats { display: flex; gap: 6px; flex-wrap: wrap; }
.ksm-stat { min-width: 64px; padding: 5px 8px; border-radius: 6px; background: rgba(33, 150, 243, .08); border: 1px solid rgba(33, 150, 243, .2); text-align: center; }
.ksm-stat b { display: block; font-size: 15px; line-height: 1.2; color: #2196F3; font-variant-numeric: tabular-nums; }
.ksm-stat span { display: block; margin-top: 2px; font-size: 9px; opacity: .65; white-space: nowrap; }
.ksm-stat.warn { background: rgba(255, 152, 0, .08); border-color: rgba(255, 152, 0, .3); }
.ksm-stat.warn b { color: #FF9800; }
.ksm-stat.orange { background: rgba(244, 67, 54, .06); border-color: rgba(244, 67, 54, .25); }
.ksm-stat.orange b { color: #F44336; }
.ksm-coverage { padding: 0 2px; }
.ksm-coverage-head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 5px; font-size: 10px; opacity: .82; margin-bottom: 4px; }
.ksm-warn-text { color: #FF9800; opacity: 1; }
.ksm-bar { height: 5px; border-radius: 3px; background: color-mix(in srgb, var(--fontColor) 10%, transparent); overflow: hidden; }
.ksm-bar i { display: block; height: 100%; border-radius: 3px; background: linear-gradient(90deg, #2196F3, #4CAF50); transition: width .2s ease; }
.ksm-validation { display: flex; flex-direction: column; gap: 3px; padding: 6px 8px; border-radius: 5px; background: rgba(255, 152, 0, .08); }
.ksm-error { color: #F44336; }
.ksm-warning { color: #FF9800; }
.ksm-section { border: 1px solid var(--borderColor); border-radius: 7px; padding: 7px; background: var(--menuColor); }
.ksm-section-head { font-size: 11px; font-weight: 600; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 7px; }
.ksm-section-head > small, .ksm-section-head div > small { display: block; width: 100%; margin-top: 3px; font-weight: 400; font-size: 9px; opacity: .6; line-height: 1.45; }
.ksm-section-head > div:first-child { flex: 1; min-width: 180px; }
.ksm-section-head-row { align-items: flex-start; }
.ksm-head-actions { display: flex; gap: 5px; }
.ksm-count { display: inline-block; margin-left: 3px; padding: 0 5px; border-radius: 8px; background: rgba(33, 150, 243, .13); color: #2196F3; font-size: 9px; line-height: 16px; }
.ksm-candidates { border-color: rgba(255, 152, 0, .35); background: rgba(255, 152, 0, .045); }
.ksm-candidates .ksm-section-head { color: #FF9800; }
.ksm-candidates .ksm-count { background: rgba(255, 152, 0, .15); color: #FF9800; }
.ksm-candidate-list { display: flex; flex-direction: column; gap: 5px; }
.ksm-candidate { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; padding: 6px 8px; border: 1px solid rgba(255, 152, 0, .22); border-radius: 5px; background: var(--backgroundColor); }
.ksm-candidate-main { flex: 1; min-width: 140px; }
.ksm-candidate-name { font-weight: 600; font-size: 11px; color: var(--fontActiveColor); }
.ksm-candidate-count { margin-left: 7px; font-size: 9px; color: #FF9800; }
.ksm-candidate-examples { margin-top: 2px; font-size: 9px; opacity: .6; line-height: 1.4; }
.ksm-ignored { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; margin-top: 6px; font-size: 9px; opacity: .68; }
.ksm-ignored-chip { border: 1px dashed var(--borderColor); border-radius: 9px; background: transparent; color: var(--fontColor); padding: 0 6px; font-size: 9px; cursor: pointer; }
.ksm-mini-btn { border: 1px solid var(--borderColor); border-radius: 4px; background: var(--backgroundColor); color: var(--fontColor); padding: 3px 7px; font-size: 10px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.ksm-mini-btn:hover { border-color: #2196F3; color: #2196F3; }
.ksm-mini-btn.ok { color: #4CAF50; border-color: rgba(76, 175, 80, .45); }
.ksm-mini-btn.primary { color: #2196F3; border-color: rgba(33, 150, 243, .4); }
.ksm-types { display: flex; flex-direction: column; gap: 5px; }
.ksm-type { border: 1px solid var(--borderColor); border-radius: 6px; background: var(--backgroundColor); overflow: hidden; }
.ksm-type.expanded { border-color: rgba(33, 150, 243, .5); box-shadow: 0 0 0 1px rgba(33, 150, 243, .08); }
.ksm-type-head { display: flex; align-items: center; gap: 8px; padding: 6px 8px; cursor: pointer; min-width: 0; }
.ksm-type-head:hover { background: color-mix(in srgb, var(--fontColor) 4%, transparent); }
.ksm-type-name-wrap { display: flex; align-items: center; gap: 5px; flex: 0 0 auto; max-width: 38%; }
.ksm-type-name { font-size: 11px; font-weight: 600; color: var(--fontActiveColor); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ksm-default { font-size: 8px; padding: 0 4px; border-radius: 3px; color: #2196F3; background: rgba(33, 150, 243, .12); white-space: nowrap; }
.ksm-type-desc { flex: 1; min-width: 40px; font-size: 10px; opacity: .6; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ksm-behaviors { display: flex; gap: 4px; align-items: center; flex: 0 0 auto; }
.ksm-behavior { display: inline-flex; align-items: center; gap: 2px; height: 19px; padding: 0 4px; border-radius: 4px; font-size: 9px; color: var(--fontColor); opacity: .42; background: color-mix(in srgb, var(--fontColor) 8%, transparent); }
.ksm-behavior.on { opacity: 1; color: #2196F3; background: rgba(33, 150, 243, .12); }
.ksm-chevron { width: 14px; flex: 0 0 14px; opacity: .55; font-size: 12px; }
.ksm-type-body { padding: 5px 7px 6px; border-top: 1px solid var(--borderColor); background: color-mix(in srgb, var(--menuColor) 70%, var(--backgroundColor)); }
.ksm-grid2 { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 4px 9px; }
.ksm-field { display: flex; flex-direction: column; gap: 2px; min-width: 0; margin: 0; padding: 0; }
.ksm-wide { grid-column: 1 / -1; }
.ksm-label { margin: 0; padding: 0; font-size: 10px; font-weight: 600; color: var(--fontColor); display: flex; flex-wrap: wrap; align-items: baseline; gap: 3px; line-height: 1.35; }
.ksm-label small, .ksm-field .ksm-label small { font-weight: 400; font-size: 9px; opacity: .55; }
.ksm-input { display: block; width: 100%; box-sizing: border-box; min-width: 0; margin: 0; padding: 3px 5px; border: 1px solid var(--borderColor); border-radius: 4px; background: var(--backgroundColor); color: var(--fontColor); font-size: 11px; line-height: 1.35; }
.ksm-input:focus { outline: none; border-color: #2196F3; }
.ksm-toggle-row { display: flex; flex-wrap: wrap; gap: 5px 16px; margin-top: 6px; }
.ksm-toggle { display: inline-flex; align-items: center; gap: 5px; cursor: pointer; font-size: 10px; margin: 0; padding: 0; }
.ksm-toggle input { display: none; margin: 0; padding: 0; }
.ksm-toggle-ui { position: relative; width: 26px; height: 14px; border-radius: 8px; background: color-mix(in srgb, var(--fontColor) 20%, transparent); transition: background .15s; flex: 0 0 26px; }
.ksm-toggle-ui::after { content: ''; position: absolute; width: 10px; height: 10px; left: 2px; top: 2px; border-radius: 50%; background: #fff; transition: transform .15s; box-shadow: 0 1px 2px rgba(0,0,0,.25); }
.ksm-toggle input:checked + .ksm-toggle-ui { background: #2196F3; }
.ksm-toggle input:checked + .ksm-toggle-ui::after { transform: translateX(12px); }
.ksm-relations { margin-top: 6px; }
.ksm-rel-chips { display: flex; flex-wrap: wrap; gap: 3px; margin-top: 3px; }
.ksm-rel-chip { border: 1px solid var(--borderColor); border-radius: 10px; background: transparent; color: var(--fontColor); font-size: 9px; padding: 1px 7px; cursor: pointer; }
.ksm-rel-chip.on { color: #fff; background: #2196F3; border-color: #2196F3; }
.ksm-rel-summary { margin-top: 4px; font-size: 9px; opacity: .6; }
.ksm-type-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 6px; padding-top: 4px; border-top: 1px dashed var(--borderColor); font-size: 9px; }
.ksm-entity-stat { opacity: .68; }
.ksm-danger { border: none; background: transparent; color: #F44336; opacity: .75; font-size: 10px; cursor: pointer; padding: 0; }
.ksm-danger:hover { opacity: 1; text-decoration: underline; }
.ksm-footnote { font-size: 9px; line-height: 1.5; opacity: .55; padding: 0 2px 6px; }
@media (max-width: 720px) { .ksm-grid2 { grid-template-columns: 1fr; } .ksm-type-desc { display: none; } .ksm-type-name-wrap { max-width: none; flex: 1; } }
</style>
