<!-- 关系类型管理：用列表编辑稳定 code、名称、方向、适用边界、别名与示例，并同步回 ontologyRelationTypes 文本。 -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  DEFAULT_KB_RELATION_TYPES_TEXT,
  normalizeKbRelationCode,
  parseKbRelationDefinitions,
  serializeKbRelationDefinitions,
  splitKbList,
} from '@/shared/kbSchema'

defineOptions({ name: 'RelationSchemaManager' })

interface RelationForm {
  code: string
  label: string
  direction: string
  usage: string
  notes: string
  aliases: string
  example: string
}

const props = defineProps<{ store: any; model: any; relations?: any[] }>()
const zh = () => props.store?.locales === 'zh'

const forms = ref<RelationForm[]>([])
const unparsedLines = ref<string[]>([])
const expandedCode = ref('')
let lastEmitted = ''

function loadFromText(text: string) {
  const raw = String(text || '')
  const defs = parseKbRelationDefinitions(raw)
  forms.value = defs.map((d) => ({
    code: d.code,
    label: d.label,
    direction: d.direction,
    usage: d.usage,
    notes: d.notes,
    aliases: d.aliases.join('、'),
    example: d.example,
  }))
  unparsedLines.value = raw.split(/\r?\n/).map((line) => line.trim())
    .filter((line) => line && !/\*\*[\w-]+\*\*/.test(line))
  expandedCode.value = forms.value[0]?.code || ''
}

watch(() => props.model?.ontologyRelationTypes, (value) => {
  const next = String(value || '')
  if (next === lastEmitted) return
  loadFromText(next)
}, { immediate: true })

function serializeForms(): string {
  return serializeKbRelationDefinitions(forms.value.map((r) => ({
    code: r.code,
    label: r.label,
    direction: r.direction,
    usage: r.usage,
    notes: r.notes,
    aliases: splitKbList(r.aliases),
    example: r.example,
  })))
}

function sync() {
  const text = [serializeForms(), ...unparsedLines.value].filter(Boolean).join('\n')
  lastEmitted = text
  props.model.ontologyRelationTypes = text
}

const relationUsage = computed<Record<string, number>>(() => {
  const map: Record<string, number> = {}
  for (const rel of props.relations || []) {
    const code = normalizeKbRelationCode(rel?.type)
    if (code) map[code] = (map[code] || 0) + 1
  }
  return map
})
const totalUsage = computed(() => (props.relations || []).length)
const usageCount = (code: string) => relationUsage.value[normalizeKbRelationCode(code)] || 0
const guideLines = computed(() => zh()
  ? [
      '先维护 10–30 个职责互不重叠的领域关系；每个关系固定一个方向，避免同一 code 混用两个方向。',
      '同义写法放进「别名」，模型输出的名称、别名和大小写会归一到 code；related_to 只作兜底，part_of 与 contains 方向相反。',
      '实体类型 Schema 中的「允许的关系」仍会做硬约束；关系 code 改名会同步更新这些约束和当前关系实例。',
    ]
  : [
      'Keep 10–30 non-overlapping domain relations; give each one fixed direction.',
      'Put synonyms under Aliases; model labels/aliases are canonicalized to a code. Use related_to only as a fallback; part_of and contains point in opposite directions.',
      'Entity-type allowed relations remain a hard constraint; renaming a code migrates those constraints and current relation instances.',
    ])

const validation = computed(() => {
  const errors: string[] = []
  const warnings: string[] = []
  const codeSeen = new Set<string>()
  for (const r of forms.value) {
    const code = normalizeKbRelationCode(r.code)
    if (!code) errors.push(zh() ? '存在空的关系 code' : 'Empty relation code')
    else if (codeSeen.has(code)) errors.push(zh() ? `关系 code 重复：${code}` : `Duplicate relation code: ${code}`)
    codeSeen.add(code)
  }
  const owners = new Map<string, Set<string>>()
  const addOwner = (token: string, code: string) => {
    const norm = normalizeKbRelationCode(token)
    if (!norm) return
    if (!owners.has(norm)) owners.set(norm, new Set())
    owners.get(norm)!.add(code)
  }
  for (const r of forms.value) {
    const code = normalizeKbRelationCode(r.code)
    if (!code) continue
    addOwner(code, code)
    for (const token of [r.label, r.label.replace(/关系$/, ''), ...splitKbList(r.aliases)]) addOwner(token, code)
  }
  for (const [token, set] of owners) {
    if (set.size > 1) warnings.push(zh() ? `“${token}”同时指向多个关系：${Array.from(set).join('、')}，归一可能有歧义` : `"${token}" maps to multiple relations (${Array.from(set).join(', ')}); canonicalization may be ambiguous`)
  }
  return { errors, warnings }
})

function toggle(r: RelationForm) { expandedCode.value = expandedCode.value === r.code ? '' : r.code }

function addRelation() {
  let code = 'new_relation'
  let i = 1
  while (forms.value.some((r) => normalizeKbRelationCode(r.code) === code)) code = `new_relation_${++i}`
  const r: RelationForm = {
    code,
    label: zh() ? '新关系' : 'New relation',
    direction: '',
    usage: '',
    notes: '',
    aliases: '',
    example: '',
  }
  forms.value.push(r)
  expandedCode.value = code
  sync()
  ElMessage.info(zh() ? '已新增关系类型，请填写名称、方向和适用边界' : 'Relation added; fill in label, direction and scope')
}

async function removeRelation(r: RelationForm) {
  const used = usageCount(r.code)
  try {
    await ElMessageBox.confirm(
      used > 0
        ? (zh()
          ? `关系“${r.code}”正在被 ${used} 条关系实例使用。删除定义不会删除已有关系，但后续抽取/手动连线无法再使用它。确定删除？`
          : `"${r.code}" is used by ${used} relation instances. Deleting the definition keeps existing instances but prevents new extraction/manual links from using it. Delete?`)
        : (zh() ? `删除关系类型“${r.code}”？` : `Delete relation type "${r.code}"?`),
      zh() ? '删除关系类型' : 'Delete relation type',
      { type: 'warning', confirmButtonText: zh() ? '删除' : 'Delete', cancelButtonText: zh() ? '取消' : 'Cancel' },
    )
  } catch { return }
  forms.value = forms.value.filter((x) => x !== r)
  if (expandedCode.value === r.code) expandedCode.value = forms.value[0]?.code || ''
  sync()
}

async function onCodeCommit(r: RelationForm, event: Event) {
  const input = event.target as HTMLInputElement
  const old = r.code
  const next = normalizeKbRelationCode(input.value)
  if (!next || !/^[a-z][a-z0-9_]*$/.test(next)) {
    ElMessage.warning(zh() ? '关系 code 只能使用英文字母、数字和下划线，且以字母开头' : 'Relation code must start with a letter and contain only lowercase letters, digits and underscores')
    input.value = old
    return
  }
  if (forms.value.some((x) => x !== r && normalizeKbRelationCode(x.code) === next)) {
    ElMessage.warning(zh() ? `关系 code “${next}”已存在` : `Relation code "${next}" already exists`)
    input.value = old
    return
  }
  if (old && old !== next) {
    const used = usageCount(old)
    try {
      await ElMessageBox.confirm(
        used > 0
          ? (zh()
            ? `把关系 code“${old}”改为“${next}”？已有 ${used} 条关系实例及实体类型“允许的关系”会同步改名，原文与证据不变。`
            : `Rename relation code "${old}" to "${next}"? ${used} existing relation instances and entity-type allowed relations will be migrated; evidence stays intact.`)
          : (zh() ? `把关系 code“${old}”改为“${next}”？实体类型“允许的关系”会同步更新。` : `Rename "${old}" to "${next}"? Entity-type allowed relations will be updated.`),
        zh() ? '修改关系 code' : 'Rename relation code',
        { type: 'warning', confirmButtonText: zh() ? '改名并迁移' : 'Rename & migrate', cancelButtonText: zh() ? '取消' : 'Cancel' },
      )
    } catch { input.value = old; return }
    // 同步实体类型 allowedRelations 与当前内存中的关系实例
    const types = props.model?.knowledgeSchema?.types
    if (Array.isArray(types)) {
      for (const t of types) {
        if (!Array.isArray(t.allowedRelations) || !t.allowedRelations.includes(old)) continue
        t.allowedRelations = Array.from(new Set(t.allowedRelations.map((x: string) => normalizeKbRelationCode(x) === old ? next : x)))
      }
    }
    for (const rel of props.relations || []) {
      if (normalizeKbRelationCode(rel?.type) === old) rel.type = next
    }
  }
  r.code = next
  input.value = next
  expandedCode.value = next
  sync()
}

async function resetDefaults() {
  try {
    await ElMessageBox.confirm(
      zh() ? '恢复默认的 10 个关系类型？当前自定义的关系定义会被覆盖，已有关系实例不会被删除。' : 'Restore the 10 default relation types? Current custom definitions are replaced; existing relation instances are kept.',
      zh() ? '恢复默认关系词表' : 'Restore default relations',
      { type: 'warning', confirmButtonText: zh() ? '恢复默认' : 'Restore', cancelButtonText: zh() ? '取消' : 'Cancel' },
    )
  } catch { return }
  loadFromText(DEFAULT_KB_RELATION_TYPES_TEXT)
  sync()
  ElMessage.success(zh() ? '已恢复默认关系词表' : 'Default relations restored')
}
</script>

<template>
  <div class="rsm-root">
    <div class="rsm-hero">
      <div class="rsm-hero-main">
        <div class="rsm-title"><i class="fa fa-link"></i> {{ zh() ? '关系类型管理' : 'Relation type manager' }}</div>
        <div class="rsm-sub">{{ zh() ? '每个关系维护稳定 code、名称、方向、适用边界、别名和示例；列表修改会自动同步到原有文本格式，抽取与手动连线使用归一后的 code。' : 'Each relation keeps a stable code, label, direction, scope, aliases and example. Edits sync to the legacy text format; extraction and manual linking use the canonical code.' }}</div>
      </div>
      <div class="rsm-stats">
        <div class="rsm-stat"><b>{{ forms.length }}</b><span>{{ zh() ? '关系类型' : 'Types' }}</span></div>
        <div class="rsm-stat"><b>{{ totalUsage }}</b><span>{{ zh() ? '关系实例' : 'Instances' }}</span></div>
        <div class="rsm-stat" :class="{ warn: unparsedLines.length > 0 }"><b>{{ unparsedLines.length }}</b><span>{{ zh() ? '未解析行' : 'Unparsed' }}</span></div>
      </div>
    </div>

    <div class="rsm-guide">
      <div class="rsm-guide-head"><i class="fa fa-lightbulb-o"></i> {{ zh() ? '写法约定' : 'Conventions' }} <code>- **code**：名称。方向：源 → 目标。适用：何时使用。别名：同义写法。例如：...</code></div>
      <ul>
        <li v-for="(line, i) in guideLines" :key="i">{{ line }}</li>
      </ul>
    </div>

    <div v-if="validation.errors.length || validation.warnings.length" class="rsm-validation">
      <div v-for="(e, i) in validation.errors" :key="'e' + i" class="rsm-error"><i class="fa fa-times-circle"></i> {{ e }}</div>
      <div v-for="(w, i) in validation.warnings" :key="'w' + i" class="rsm-warning"><i class="fa fa-exclamation-triangle"></i> {{ w }}</div>
    </div>

    <section class="rsm-section">
      <div class="rsm-section-head">
        <div><i class="fa fa-list"></i> {{ zh() ? '关系类型列表' : 'Relation types' }} <span class="rsm-count">{{ forms.length }}</span>
          <small>{{ zh() ? '展开编辑；code 是稳定标识，改动会询问并迁移关系实例与类型约束。' : 'Expand to edit. The code is the stable key; renaming asks for confirmation and migrates instances/constraints.' }}</small>
        </div>
        <div class="rsm-head-actions">
          <button class="rsm-mini-btn" :title="zh() ? '恢复默认的 10 个关系类型' : 'Restore default relation types'" @click="resetDefaults"><i class="fa fa-history"></i></button>
          <button class="rsm-mini-btn primary" @click="addRelation"><i class="fa fa-plus"></i> {{ zh() ? '新关系' : 'New relation' }}</button>
        </div>
      </div>

      <div v-if="!forms.length" class="rsm-empty">
        <i class="fa fa-link"></i>
        <span>{{ zh() ? '还没有关系类型；点击「新关系」开始，或恢复默认词表。' : 'No relation types yet; add one or restore defaults.' }}</span>
      </div>
      <div v-else class="rsm-items">
        <div v-for="r in forms" :key="r.code" class="rsm-item" :class="{ expanded: expandedCode === r.code }">
          <div class="rsm-item-head" @click="toggle(r)">
            <span class="rsm-code">{{ r.code }}</span>
            <span class="rsm-label">{{ r.label || (zh() ? '未命名' : 'Unnamed') }}</span>
            <span class="rsm-direction" :title="r.direction || (zh() ? '尚未填写方向' : 'No direction')">{{ r.direction || (zh() ? '方向未填写' : 'No direction') }}</span>
            <span v-if="usageCount(r.code)" class="rsm-usage" :title="zh() ? '当前关系实例数' : 'Current relation instances'"><i class="fa fa-link"></i> {{ usageCount(r.code) }}</span>
            <i class="fa rsm-chevron" :class="expandedCode === r.code ? 'fa-angle-up' : 'fa-angle-down'"></i>
          </div>
          <div v-if="expandedCode === r.code" class="rsm-item-body">
            <div class="rsm-grid2">
              <label class="rsm-field">
                <span class="rsm-field-label">{{ zh() ? '关系 code（稳定标识）' : 'Relation code (stable)' }}</span>
                <input class="rsm-input" :value="r.code" title="示例：is_a / part_of / depends_on" @change="onCodeCommit(r, $event)" />
              </label>
              <label class="rsm-field">
                <span class="rsm-field-label">{{ zh() ? '名称' : 'Label' }}</span>
                <input class="rsm-input" v-model="r.label" :placeholder="zh() ? '如：继承关系' : 'e.g. Inheritance'" @change="sync" />
              </label>
              <label class="rsm-field">
                <span class="rsm-field-label">{{ zh() ? '方向（源 → 目标）' : 'Direction (source → target)' }}</span>
                <input class="rsm-input" v-model="r.direction" :placeholder="zh() ? '如：子类 → 父类' : 'e.g. subtype → supertype'" @change="sync" />
              </label>
              <label class="rsm-field">
                <span class="rsm-field-label">{{ zh() ? '适用边界' : 'When to use' }}</span>
                <input class="rsm-input" v-model="r.usage" :placeholder="zh() ? '如：A 是 B 的一种；不用于只是相关' : 'e.g. A is a kind of B; not for mere association'" @change="sync" />
              </label>
              <label class="rsm-field">
                <span class="rsm-field-label">{{ zh() ? '别名（顿号/逗号分隔）' : 'Aliases' }}</span>
                <input class="rsm-input" v-model="r.aliases" :placeholder="zh() ? '如：subtype_of、属于' : 'e.g. subtype_of, is_kind_of'" @change="sync" />
              </label>
              <label class="rsm-field">
                <span class="rsm-field-label">{{ zh() ? '示例' : 'Example' }}</span>
                <input class="rsm-input" v-model="r.example" :placeholder="zh() ? '如：“线性规划” is_a “运筹学方法”' : 'e.g. “Linear programming” is_a “Operations research method”'" @change="sync" />
              </label>
              <label class="rsm-field rsm-wide">
                <span class="rsm-field-label">{{ zh() ? '补充说明' : 'Notes' }}</span>
                <textarea class="rsm-textarea scoll" v-model="r.notes" rows="2" :placeholder="zh() ? '可选：与其他关系的区别、反例或注意事项' : 'Optional: difference from other relations, negative cases or caveats'" @change="sync"></textarea>
              </label>
            </div>
            <div class="rsm-item-foot">
              <span class="rsm-use-stat"><i class="fa fa-link"></i> {{ usageCount(r.code) }} {{ zh() ? '条关系实例' : 'relation instances' }}</span>
              <button class="rsm-danger" @click="removeRelation(r)"><i class="fa fa-trash"></i> {{ zh() ? '删除关系类型' : 'Delete relation type' }}</button>
            </div>
          </div>
        </div>
      </div>
    </section>

    <div v-if="unparsedLines.length" class="rsm-unparsed">
      <div><i class="fa fa-info-circle"></i> {{ zh() ? `文本中另有 ${unparsedLines.length} 行未解析内容，已原样保留在末尾：` : `${unparsedLines.length} unparsed line(s) are preserved at the end:` }}</div>
      <div v-for="(line, i) in unparsedLines" :key="i" class="rsm-unparsed-line" :title="line">{{ line }}</div>
    </div>

    <div class="rsm-footnote">
      <i class="fa fa-info-circle"></i>
      {{ zh() ? '列表修改会立即写入当前知识库配置，并同步回原来的关系类型描述词文本；旧文本中不带加粗 code 的说明行会保留在末尾。记得保存 .kb。删除关系类型不会删除已有关系实例。' : 'Edits apply immediately to the current KB and sync back to the legacy relation descriptor text; lines without a bold code are preserved at the end. Save the .kb to keep changes. Deleting a type keeps existing relation instances.' }}
    </div>
  </div>
</template>

<style scoped>
.rsm-root { display: flex; flex-direction: column; gap: 6px; font-size: 11px; color: var(--fontColor); }
.rsm-hero { display: flex; gap: 10px; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; padding: 7px 9px; border: 1px solid var(--borderColor); border-radius: 7px; background: var(--menuColor); }
.rsm-hero-main { flex: 1; min-width: 220px; }
.rsm-title { font-size: 13px; font-weight: 650; color: var(--fontActiveColor); display: flex; align-items: center; gap: 6px; }
.rsm-sub { margin-top: 4px; font-size: 10px; line-height: 1.55; opacity: .68; }
.rsm-stats { display: flex; gap: 6px; flex-wrap: wrap; }
.rsm-stat { min-width: 64px; padding: 5px 8px; border-radius: 6px; background: rgba(255, 152, 0, .08); border: 1px solid rgba(255, 152, 0, .22); text-align: center; }
.rsm-stat b { display: block; font-size: 15px; line-height: 1.2; color: #FF9800; font-variant-numeric: tabular-nums; }
.rsm-stat span { display: block; margin-top: 2px; font-size: 9px; opacity: .65; white-space: nowrap; }
.rsm-stat.warn b { color: #F44336; }
.rsm-guide { padding: 7px 9px; border: 1px solid color-mix(in srgb, #FF9800 30%, var(--borderColor)); border-radius: 7px; background: color-mix(in srgb, #FF9800 3%, var(--backgroundColor)); font-size: 9.5px; line-height: 1.55; }
.rsm-guide-head { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; margin-bottom: 4px; font-weight: 600; color: #FF9800; }
.rsm-guide-head code { padding: 1px 5px; border: 1px dashed var(--borderColor); border-radius: 4px; background: var(--backgroundColor); color: var(--fontColor); font-size: 9px; font-weight: 400; }
.rsm-guide ul { margin: 0; padding-left: 15px; }
.rsm-guide li { margin: 0 0 2px; opacity: .83; }
.rsm-validation { display: flex; flex-direction: column; gap: 3px; padding: 6px 8px; border-radius: 5px; background: rgba(255, 152, 0, .08); }
.rsm-error { color: #F44336; }
.rsm-warning { color: #FF9800; }
.rsm-section { border: 1px solid var(--borderColor); border-radius: 7px; padding: 7px; background: var(--menuColor); }
.rsm-section-head { font-size: 11px; font-weight: 600; display: flex; flex-wrap: wrap; align-items: flex-start; gap: 6px; margin-bottom: 7px; }
.rsm-section-head > div:first-child { flex: 1; min-width: 180px; }
.rsm-section-head small { display: block; margin-top: 3px; font-weight: 400; font-size: 9px; opacity: .6; line-height: 1.45; }
.rsm-head-actions { display: flex; gap: 5px; }
.rsm-count { display: inline-block; margin-left: 3px; padding: 0 5px; border-radius: 8px; background: rgba(255, 152, 0, .15); color: #FF9800; font-size: 9px; line-height: 16px; }
.rsm-mini-btn { border: 1px solid var(--borderColor); border-radius: 4px; background: var(--backgroundColor); color: var(--fontColor); padding: 3px 7px; font-size: 10px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.rsm-mini-btn:hover { border-color: #FF9800; color: #FF9800; }
.rsm-mini-btn.primary { color: #FF9800; border-color: rgba(255, 152, 0, .45); }
.rsm-empty { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 20px 8px; color: var(--borderColor); font-size: 10px; }
.rsm-empty .fa { font-size: 20px; }
.rsm-items { display: flex; flex-direction: column; gap: 5px; }
.rsm-item { border: 1px solid var(--borderColor); border-radius: 6px; background: var(--backgroundColor); overflow: hidden; }
.rsm-item.expanded { border-color: rgba(255, 152, 0, .5); box-shadow: 0 0 0 1px rgba(255, 152, 0, .08); }
.rsm-item-head { display: flex; align-items: center; gap: 8px; padding: 6px 8px; cursor: pointer; min-width: 0; }
.rsm-item-head:hover { background: color-mix(in srgb, var(--fontColor) 4%, transparent); }
.rsm-code { flex: 0 0 auto; padding: 1px 6px; border-radius: 4px; background: rgba(255, 152, 0, .13); color: #FF9800; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 10px; font-weight: 600; }
.rsm-label { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; font-weight: 600; color: var(--fontColor); }
.rsm-direction { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 9px; opacity: .58; }
.rsm-usage { flex: 0 0 auto; font-size: 9px; color: var(--fontActiveColor); opacity: .78; white-space: nowrap; }
.rsm-chevron { flex: 0 0 auto; font-size: 11px; opacity: .55; }
.rsm-item-body { border-top: 1px solid var(--borderColor); padding: 8px; background: color-mix(in srgb, var(--fontColor) 2%, var(--backgroundColor)); }
.rsm-grid2 { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 6px 8px; }
.rsm-field { display: flex; flex-direction: column; gap: 2px; min-width: 0; margin: 0; padding: 0; }
.rsm-wide { grid-column: 1 / -1; }
.rsm-field-label { font-size: 9px; opacity: .68; }
.rsm-input, .rsm-textarea { width: 100%; box-sizing: border-box; margin: 0; padding: 4px 6px; border: 1px solid var(--borderColor); border-radius: 4px; background: var(--backgroundColor); color: var(--fontColor); font: inherit; font-size: 10px; outline: none; }
.rsm-input:focus, .rsm-textarea:focus { border-color: #FF9800; }
.rsm-textarea { resize: vertical; line-height: 1.5; min-height: 40px; }
.rsm-item-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 7px; padding-top: 6px; border-top: 1px dashed var(--borderColor); }
.rsm-use-stat { font-size: 9px; opacity: .6; }
.rsm-danger { border: 1px solid rgba(244, 67, 54, .32); border-radius: 4px; background: transparent; color: #F44336; padding: 3px 7px; font-size: 10px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; }
.rsm-danger:hover { background: rgba(244, 67, 54, .08); }
.rsm-unparsed { padding: 6px 8px; border: 1px dashed var(--borderColor); border-radius: 5px; font-size: 9px; opacity: .7; }
.rsm-unparsed-line { margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rsm-footnote { padding: 2px 3px; font-size: 9px; line-height: 1.5; opacity: .58; }
@media (max-width: 720px) {
  .rsm-grid2 { grid-template-columns: minmax(0, 1fr); }
}
</style>
