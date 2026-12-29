/**
 * 知识库类型 Schema（GBrain 启发，但保持 AI-KM 离线工件优先）。
 *
 * - 类型定义是 .kb 配置的一部分，兼容旧知识库：没有 schema 时从旧的
 *   ontologyEntityTypes 提示词列表迁移成“已声明类型”。
 * - 类型字符串永远规范化到已声明名称；不在当前来源适用范围内的类型/未知类型
 *   不会静默成为正式类型，而是记录为候选并回退到 defaultType。
 * - 所有函数无 Vue/IO 依赖，可用于主进程、渲染层与自测。
 */
import { kbEvidenceTextHash } from './kbEvidence'

export const KB_SCHEMA_VERSION = 1 as const
export const KB_DEFAULT_TYPE = '概念'
export const KB_RELATION_FALLBACK_CODES = ['is_a', 'part_of', 'depends_on', 'related_to', 'contains', 'causes', 'uses', 'located_in', 'produce', 'influences']
/** 默认关系词表：每个关系固定方向、说明适用边界，并给出别名与例子，便于模型稳定选择。 */
export const DEFAULT_KB_RELATION_TYPES_TEXT = [
  '- **is_a**：继承关系。方向：子类/实例 → 父类/类型。适用：A 是 B 的一种。别名：subtype_of、属于。例如："线性规划" is_a "运筹学方法"',
  '- **part_of**：组成部分关系。方向：部分 → 整体。适用：A 是 B 的组成部分。别名：included_in、belongs_to。例如："目标函数" part_of "线性规划模型"',
  '- **depends_on**：依赖关系。方向：依赖方 → 被依赖方。适用：A 的成立或运行依赖 B。别名：requires。例如："可行域" depends_on "约束条件"',
  '- **related_to**：一般关联。方向：无方向/对称。适用：确实相关但无法归入更具体关系时，优先选择更具体的关系。别名：associated_with。例如："对偶问题" related_to "原问题"',
  '- **contains**：包含关系。方向：整体/容器 → 部分/内容。适用：A 包含 B，注意与 part_of 方向相反。别名：includes。例如："线性规划模型" contains "目标函数"',
  '- **causes**：因果关系。方向：原因 → 结果。适用：A 导致 B，不用于仅仅相关。别名：leads_to。例如："约束过紧" causes "可行域为空"',
  '- **uses**：使用关系。方向：使用者 → 被使用对象。适用：A 使用 B。别名：utilizes。例如："系统" uses "算法"',
  '- **located_in**：位置关系。方向：对象 → 位置。适用：A 位于 B 之内或属于某个位置。别名：in_location。例如："仓库" located_in "城市"',
  '- **produce**：产出关系。方向：生产者/过程 → 产出物。适用：A 产出 B。别名：outputs。例如："工厂" produce "产品"',
  '- **influences**：影响关系。方向：影响方 → 受影响方。适用：A 对 B 有影响，但不等同于直接因果。别名：affects。例如："政策" influences "经济"',
].join('\n')

export interface KbEntityFact {
  key: string
  value: string
}

export interface KbEntityTypeDef {
  id: string
  name: string
  aliases: string[]
  description: string
  /** 适用目录/来源：匹配文件路径、文件名、标签或扩展名的片段或通配符；空=所有来源 */
  scope: string[]
  extractFacts: boolean
  /** 参与实体链接/图谱扩展等本体检索；不关闭原文切片检索 */
  retrieval: boolean
  /** 允许的关系类型 code；空=不限。源/目标实体类型均须允许 */
  allowedRelations: string[]
}

export interface KbTypeCandidate {
  name: string
  count: number
  firstSeenAt: number
  lastSeenAt: number
  examples: string[]
}

export interface KbKnowledgeSchema {
  version: typeof KB_SCHEMA_VERSION
  defaultType: string
  types: KbEntityTypeDef[]
  candidates: KbTypeCandidate[]
  ignoredTypes: string[]
  updatedAt: number
}

export type KbTypeResolutionStatus = 'declared' | 'alias' | 'default' | 'candidate' | 'out-of-scope'

export interface KbTypeResolution {
  raw: string
  type: string
  status: KbTypeResolutionStatus
  candidate?: string
  definition?: KbEntityTypeDef
}

export interface KbSourceContext {
  filePath?: string
  filePaths?: string[]
  fileName?: string
  label?: string
  extension?: string
}

export interface KbSchemaCoverage {
  total: number
  declared: number
  unknown: number
  percent: number
  byType: Record<string, number>
  unknownTypes: Record<string, number>
}

export const KB_DEFAULT_TYPE_NAMES = [
  '概念', '对象', '事物', '主体', '人物', '组织', '地点', '事件', '时间', '角色',
  '系统', '过程', '方法', '工具', '材料', '属性', '状态', '规则', '策略',
]

const DEFAULT_DESCRIPTIONS: Record<string, string> = {
  概念: '抽象概念、定义、原理或术语',
  对象: '具体对象或事物',
  事物: '一般性事物或主题',
  主体: '行为主体或参与方',
  人物: '个人、角色及其身份或贡献',
  组织: '机构、企业、团队或团体',
  地点: '地理位置、场所或区域',
  事件: '发生的事件、活动或过程',
  时间: '时间点、时间段或时序概念',
  角色: '职责、身份、角色或定位',
  系统: '由多个部分组成的系统或体系',
  过程: '流程、步骤或演化过程',
  方法: '方法、技术或操作方式',
  工具: '工具、软件、设备或材料',
  材料: '原材料、资源或介质',
  属性: '对象的属性、特征或指标',
  状态: '状态、情况或条件',
  规则: '规则、规范、约束或策略',
  策略: '策略、方案或决策方式',
}

let typeIdCounter = 0
function nextTypeId(name: string): string {
  typeIdCounter = (typeIdCounter + 1) % 0xffffff
  return `kb-type-${kbEvidenceTextHash(name).slice(0, 8)}-${typeIdCounter.toString(36)}`
}

/** 顿号、逗号、分号、竖线或换行分隔的输入。 */
export function splitKbList(value: any): string[] {
  const raw = Array.isArray(value) ? value.flatMap((x) => splitKbList(x)) : String(value ?? '').split(/[、,，;；|\n\r]+/)
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const s = String(item ?? '').trim()
    if (!s || seen.has(s.toLowerCase())) continue
    seen.add(s.toLowerCase())
    out.push(s)
  }
  return out
}

export function normalizeKbRelationCode(value: any): string {
  return String(value ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_')
}

/** 关系类型配置文本 → 允许的关系 code 列表（与抽取提示词同一份定义）。 */
export function parseKbRelationCodes(text: string): string[] {
  const s = String(text || '')
  const codes: string[] = []
  for (const m of s.matchAll(/\*\*([\w-]+)\*\*/g)) {
    const code = normalizeKbRelationCode(m[1])
    if (code && !codes.includes(code)) codes.push(code)
  }
  return codes.length ? codes : [...KB_RELATION_FALLBACK_CODES]
}

export interface KbRelationDefinition {
  /** 稳定的关系 code（提示词与关系主键使用） */
  code: string
  /** 人类可读名称（中文/英文标签） */
  label: string
  /** 该行剩余的说明文字（方向、适用、示例等） */
  description: string
  /** 从「别名：」段落解析出的同义写法 */
  aliases: string[]
  /** 方向描述（源角色 → 目标角色） */
  direction: string
  /** 适用/不适用边界 */
  usage: string
  /** 无法归入结构化字段的补充说明（保留旧自定义文本） */
  notes: string
  /** 正例或用法示例 */
  example: string
}

/**
 * 关系类型描述词 → 结构化定义。
 * 推荐每行：- **code**：名称。方向：源 → 目标。适用：...。别名：...。例如：...
 * 只把带 **加粗 code** 的条目当作正式定义，避免说明文字中的普通词被误识别。
 */
export function parseKbRelationDefinitions(text: string): KbRelationDefinition[] {
  const defs: KbRelationDefinition[] = []
  const seen = new Set<string>()
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/\*\*([\w-]+)\*\*/)
    if (!m) continue
    const code = normalizeKbRelationCode(m[1])
    if (!code || seen.has(code)) continue
    seen.add(code)
    const rest = line.slice((m.index || 0) + m[0].length).replace(/^\s*[：:\-—–]+\s*/, '').trim()
    const labelMatch = rest.match(/^([^。\n；;:：]{1,40}?)(?=。|方向\s*[：:]|适用\s*[：:]|别名\s*[：:]|同义|aliases?\s*[：:]|例(?:如|子)?\s*[：:]|$)/i)
    const label = (labelMatch ? labelMatch[1] : '').trim()
    const aliases: string[] = []
    const aliasMatch = rest.match(/(?:别名|同义词?|aliases?)\s*[：:]\s*([^。\n]+)/i)
    if (aliasMatch) {
      for (const item of splitKbList(aliasMatch[1])) {
        const a = item.trim()
        if (a && !aliases.includes(a)) aliases.push(a)
      }
    }
    const pick = (re: RegExp) => (rest.match(re)?.[1] || '').trim()
    const direction = pick(/方向\s*[：:]\s*([^。\n]+)/)
    const usage = pick(/适用\s*[：:]\s*([^。\n]+)/)
    const example = pick(/(?:例如|示例|例子|例)\s*[：:]\s*([^。\n]+)/)
    let noteCore = rest
    if (label && noteCore.startsWith(label)) noteCore = noteCore.slice(label.length)
    noteCore = noteCore
      .replace(/(?:方向|适用|别名|同义词?|aliases?|例如|示例|例子|例)\s*[：:]\s*[^。\n]+/gi, '')
      .replace(/^[。；;：:\s]+|[。；;：:\s]+$/g, '')
      .replace(/。+/g, '。')
      .trim()
    defs.push({ code, label, description: rest, aliases, direction, usage, notes: noteCore, example })
  }
  return defs
}

/** 结构化关系定义 → 一行可存储/可交给提示词的描述词。 */
export function serializeKbRelationDefinition(def: Partial<KbRelationDefinition> & { code: string }): string {
  const code = normalizeKbRelationCode(def.code)
  const label = String(def.label || code).trim().replace(/[。\s]+$/g, '')
  const notes = String(def.notes || '').trim().replace(/[。\s]+$/g, '')
  const parts = [`- **${code}**：${label}${notes ? `。${notes}` : ''}`]
  const push = (name: string, value: any) => {
    const text = String(value || '').trim().replace(/[。\s]+$/g, '')
    if (text) parts.push(`${name}：${text}`)
  }
  push('方向', def.direction)
  push('适用', def.usage)
  const aliases = splitKbList(def.aliases || []).map((x) => String(x).trim()).filter(Boolean)
  if (aliases.length) parts.push(`别名：${aliases.join('、')}`)
  push('例如', def.example)
  return parts.join('。')
}

export function serializeKbRelationDefinitions(defs: Array<Partial<KbRelationDefinition> & { code: string }>): string {
  return (defs || []).filter((d) => d && normalizeKbRelationCode(d.code)).map((d) => serializeKbRelationDefinition(d)).join('\n')
}

/**
 * 把模型输出/历史数据中的关系名归一到定义里的 code：
 * 支持 code、中文名称、去掉末尾「关系」的名称与「别名：」列表。
 * 找不到定义时返回空串，由调用方决定兜底还是保留未知类型。
 */
export function canonicalizeKbRelationType(text: string, raw: string): string {
  const norm = normalizeKbRelationCode(raw)
  if (!norm) return ''
  for (const def of parseKbRelationDefinitions(text)) {
    const candidates = [def.code, def.label, def.label.replace(/关系$/, ''), ...def.aliases]
    if (candidates.some((x) => normalizeKbRelationCode(x) === norm)) return def.code
  }
  // 没有加粗定义时，兼容旧配置里直接写出的关系 code
  if (!parseKbRelationDefinitions(text).length && parseKbRelationCodes(text).includes(norm)) return norm
  return ''
}

/** 内置关系 code 的中英文显示名；用户可见文本不得直接暴露内部 code。 */
export const KB_RELATION_DISPLAY_NAMES: Record<string, { zh: string; en: string }> = {
  is_a: { zh: '继承', en: 'is a' },
  part_of: { zh: '组成部分', en: 'part of' },
  depends_on: { zh: '依赖', en: 'depends on' },
  related_to: { zh: '关联', en: 'related to' },
  contains: { zh: '包含', en: 'contains' },
  causes: { zh: '因果', en: 'causes' },
  uses: { zh: '使用', en: 'uses' },
  located_in: { zh: '位于', en: 'located in' },
  produce: { zh: '产出', en: 'produces' },
  influences: { zh: '影响', en: 'influences' },
  has_attribute: { zh: '拥有属性', en: 'has attribute' },
  associated_with: { zh: '关联切片', en: 'associated with' },
  answered_by: { zh: '关联切片', en: 'answered by' },
  belongs_to: { zh: '属于文件', en: 'belongs to' },
  has_meta: { zh: '元信息', en: 'has metadata' },
  references: { zh: '引用', en: 'references' },
}

/**
 * 关系类型显示名：内置关系按当前系统语言显示，不再把 part_of / uses 等内部 code
 * 暴露在 Wiki、图谱提示或核对列表中。自定义关系在中文下使用配置标签，英文下使用英文标签或 code。
 */
export function getKbRelationDisplayName(type: any, zh: boolean, relationTypesText = ''): string {
  const raw = String(type ?? '').trim()
  if (!raw) return zh ? '关联' : 'related to'
  const definitions = parseKbRelationDefinitions(String(relationTypesText || '') || DEFAULT_KB_RELATION_TYPES_TEXT)
  const normalized = normalizeKbRelationCode(raw)
  let code = ''
  let definition: KbRelationDefinition | undefined
  for (const def of definitions) {
    const candidates = [def.code, def.label, def.label.replace(/关系$/, ''), ...def.aliases]
    if (candidates.some((item) => normalizeKbRelationCode(item) === normalized)) {
      code = def.code
      definition = def
      break
    }
  }
  if (!code && KB_RELATION_DISPLAY_NAMES[normalized]) code = normalized
  const builtin = KB_RELATION_DISPLAY_NAMES[code]
  if (builtin) return zh ? builtin.zh : builtin.en
  if (zh && definition?.label) return definition.label.replace(/关系$/, '').trim() || definition.label
  if (!zh && definition?.label && !/[\u3400-\u9fff]/.test(definition.label)) return definition.label
  return raw
}

export function makeKbTypeDef(name: string, patch: Partial<KbEntityTypeDef> = {}): KbEntityTypeDef {
  const cleanName = String(name || '').trim()
  return {
    id: patch.id || nextTypeId(cleanName || 'type'),
    name: cleanName,
    aliases: splitKbList(patch.aliases || []).filter((x) => x.toLowerCase() !== cleanName.toLowerCase()),
    description: String(patch.description || '').trim(),
    scope: splitKbList((patch as any).scope ?? (patch as any).scopePatterns ?? []),
    extractFacts: patch.extractFacts === true,
    retrieval: patch.retrieval !== false,
    allowedRelations: splitKbList(patch.allowedRelations || []).map(normalizeKbRelationCode).filter(Boolean),
  }
}

export function createKnowledgeSchemaFromLegacy(rawText?: string): KbKnowledgeSchema {
  const names = splitKbList(rawText || '')
  const list = names.length ? names : [...KB_DEFAULT_TYPE_NAMES]
  const types: KbEntityTypeDef[] = []
  for (const name of list) {
    if (types.some((t) => t.name.toLowerCase() === name.toLowerCase())) continue
    types.push(makeKbTypeDef(name, { id: `kb-legacy-type-${types.length + 1}`, description: DEFAULT_DESCRIPTIONS[name] || '', extractFacts: false, retrieval: true, allowedRelations: [] }))
  }
  const defaultDef = types.find((t) => t.name.toLowerCase() === KB_DEFAULT_TYPE.toLowerCase()) || types[0]
  return {
    version: KB_SCHEMA_VERSION,
    defaultType: defaultDef?.name || KB_DEFAULT_TYPE,
    types,
    candidates: [],
    ignoredTypes: [],
    updatedAt: 0,
  }
}

export function createDefaultKnowledgeSchema(): KbKnowledgeSchema {
  return createKnowledgeSchemaFromLegacy(KB_DEFAULT_TYPE_NAMES.join('、'))
}

/** 读取 .kb/模型里的任意形状，全部补成合法 schema；旧字段自动迁移。 */
export function normalizeKnowledgeSchema(raw: any, legacyText?: string): KbKnowledgeSchema {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.types)) return createKnowledgeSchemaFromLegacy(legacyText)
  const types: KbEntityTypeDef[] = []
  const seen = new Set<string>()
  for (const item of raw.types) {
    const name = String(item?.name ?? '').trim()
    if (!name || seen.has(name.toLowerCase())) continue
    seen.add(name.toLowerCase())
    types.push(makeKbTypeDef(name, {
      id: item.id || undefined,
      aliases: item.aliases,
      description: item.description,
      scope: item.scope ?? item.scopePatterns,
      extractFacts: item.extractFacts === true,
      retrieval: item.retrieval !== false,
      allowedRelations: item.allowedRelations,
    }))
  }
  if (!types.length) return createKnowledgeSchemaFromLegacy(legacyText)
  const wantedDefault = String(raw.defaultType || '').trim().toLowerCase()
  const defaultDef = types.find((t) => t.name.toLowerCase() === wantedDefault)
    || types.find((t) => t.name.toLowerCase() === KB_DEFAULT_TYPE.toLowerCase()) || types[0]
  const candidates: KbTypeCandidate[] = []
  const candidateSeen = new Set<string>()
  for (const item of Array.isArray(raw.candidates) ? raw.candidates : []) {
    const name = String(item?.name ?? '').trim()
    if (!name || candidateSeen.has(name.toLowerCase())) continue
    candidateSeen.add(name.toLowerCase())
    candidates.push({
      name,
      count: Math.max(0, Number(item.count) || 0),
      firstSeenAt: Number(item.firstSeenAt) || 0,
      lastSeenAt: Number(item.lastSeenAt) || 0,
      examples: splitKbList(item.examples || []).slice(0, 5),
    })
  }
  return {
    version: KB_SCHEMA_VERSION,
    defaultType: defaultDef.name,
    types,
    candidates,
    ignoredTypes: splitKbList(raw.ignoredTypes || []),
    updatedAt: Number(raw.updatedAt) || 0,
  }
}

export function serializeKnowledgeSchema(schema: any, legacyText?: string): KbKnowledgeSchema {
  return normalizeKnowledgeSchema(schema, legacyText)
}

export function kbSchemaSignature(schema: KbKnowledgeSchema): string {
  return JSON.stringify({
    defaultType: schema.defaultType,
    types: schema.types.map((t) => [t.id, t.name, t.aliases, t.description, t.scope, t.extractFacts, t.retrieval, t.allowedRelations]),
    ignoredTypes: schema.ignoredTypes,
  })
}

function sourceContextStrings(ctx?: KbSourceContext): string[] {
  if (!ctx) return []
  const paths = [...(ctx.filePaths || []), ...(ctx.filePath ? [ctx.filePath] : [])].filter(Boolean)
  const bare = paths.flatMap((p) => {
    const norm = String(p).replace(/\\/g, '/')
    return [String(p), norm, norm.split('/').pop() || '']
  })
  return [...bare, ctx.fileName || '', ctx.label || '', ctx.extension || ''].map((x) => String(x || '').toLowerCase()).filter(Boolean)
}

/** 来源/目录模式：普通片段做包含匹配，支持 * 与 ?，匹配路径、文件名、标签或扩展名。 */
export function kbTypeScopeMatches(patterns: string[], ctx?: KbSourceContext): boolean {
  if (!patterns?.length) return true
  const candidates = sourceContextStrings(ctx)
  if (!candidates.length) return true
  for (const raw of patterns) {
    const p = String(raw || '').trim().replace(/\\/g, '/').toLowerCase()
    if (!p) continue
    if (!/[*?]/.test(p)) {
      if (candidates.some((c) => c.includes(p))) return true
      continue
    }
    // 路径常带工作区前缀：不做首尾锚定，例如 books/* 可命中 /workspace/books/a.md，*.pdf 可命中任意 PDF。
    try {
      const re = new RegExp(p.split('').map((ch) => ch === '*' ? '.*' : ch === '?' ? '.' : /[\\^$.*+?()[\]{}|]/.test(ch) ? '\\' + ch : ch).join(''), 'i')
      if (candidates.some((c) => re.test(c))) return true
    } catch { /* 非法模式按普通文本处理 */ }
    if (candidates.some((c) => c.includes(p))) return true
  }
  return false
}

export function kbTypesForSource(schema: KbKnowledgeSchema, ctx?: KbSourceContext): KbEntityTypeDef[] {
  if (!ctx || (!ctx.filePath && !ctx.filePaths?.length && !ctx.fileName && !ctx.label && !ctx.extension)) return schema.types
  return schema.types.filter((t) => kbTypeScopeMatches(t.scope, ctx))
}

function findTypeByNameOrAlias(types: KbEntityTypeDef[], raw: string): { def?: KbEntityTypeDef; alias: boolean } {
  const key = raw.toLowerCase()
  const exact = types.find((t) => t.name.toLowerCase() === key)
  if (exact) return { def: exact, alias: false }
  const aliased = types.find((t) => t.aliases.some((a) => a.toLowerCase() === key))
  return { def: aliased, alias: !!aliased }
}

/** 解析模型返回的类型到正式 canonical type；未知/越界类型只作为候选，并回退默认类型。 */
export function resolveKbEntityType(rawType: any, schema: KbKnowledgeSchema, ctx?: KbSourceContext): KbTypeResolution {
  const raw = String(rawType ?? '').trim().replace(/\s+/g, ' ').slice(0, 80)
  const fallback = schema.types.find((t) => t.name === schema.defaultType) || schema.types[0]
  const fallbackName = fallback?.name || KB_DEFAULT_TYPE
  if (!raw || raw.toLowerCase() === 'entity') return { raw, type: fallbackName, status: 'default', definition: fallback }
  const hit = findTypeByNameOrAlias(schema.types, raw)
  if (hit.def) {
    if (!kbTypeScopeMatches(hit.def.scope, ctx)) {
      return { raw, type: fallbackName, status: 'out-of-scope', candidate: hit.def.name, definition: fallback }
    }
    return { raw, type: hit.def.name, status: hit.alias ? 'alias' : 'declared', definition: hit.def }
  }
  return { raw, type: fallbackName, status: 'candidate', candidate: raw, definition: fallback }
}

export function shouldExtractKbFacts(typeName: string, schema: KbKnowledgeSchema): boolean {
  const hit = findTypeByNameOrAlias(schema.types, String(typeName || ''))
  return hit.def?.extractFacts === true
}

export function isKbTypeRetrievalEnabled(rawType: string, schema?: KbKnowledgeSchema | null): boolean {
  if (!schema || !Array.isArray(schema.types)) return true
  const hit = findTypeByNameOrAlias(schema.types, String(rawType || ''))
  return hit.def ? hit.def.retrieval !== false : true
}

/** 检索上下文构造统一使用：移除 retrieval=false 类型与尚未确认的候选实体（旧库/无 schema 不改变行为）。 */
export function filterKbEntitiesForRetrieval(entities: any[], schema?: KbKnowledgeSchema | null): any[] {
  if (!schema || !Array.isArray(schema.types)) return Array.isArray(entities) ? entities : []
  return (Array.isArray(entities) ? entities : []).filter((e) => !e?.typeCandidate && isKbTypeRetrievalEnabled(String(e?.type || ''), schema))
}

/** 允许关系约束：空列表不限；非空时源/目标两端都必须允许该关系。 */
export function isKbRelationAllowed(schema: KbKnowledgeSchema, relationType: string, sourceType: string, targetType: string): boolean {
  const rel = normalizeKbRelationCode(relationType)
  if (!rel) return false
  const src = resolveKbEntityType(sourceType, schema).definition
  const tgt = resolveKbEntityType(targetType, schema).definition
  const allowedBy = (def?: KbEntityTypeDef) => !def || !def.allowedRelations?.length || def.allowedRelations.map(normalizeKbRelationCode).includes(rel)
  return allowedBy(src) && allowedBy(tgt)
}

/** 只保留模型给的结构化事实里的安全字符串；类型不允许时全部丢弃。 */
export function normalizeKbEntityFacts(raw: any, allowed: boolean, maxItems = 12): KbEntityFact[] {
  if (!allowed) return []
  let arr: any[] = []
  if (Array.isArray(raw)) arr = raw
  else if (raw && typeof raw === 'object') arr = Object.entries(raw).map(([key, value]) => ({ key, value }))
  const out: KbEntityFact[] = []
  const seen = new Set<string>()
  for (const x of arr) {
    let key = ''
    let value = ''
    if (typeof x === 'string') value = x
    else if (x && typeof x === 'object') { key = String((x as any).key ?? (x as any).name ?? (x as any).attribute ?? '').trim(); value = String((x as any).value ?? (x as any).text ?? '').trim() }
    key = key.replace(/\s+/g, ' ').slice(0, 60)
    value = value.replace(/\s+/g, ' ').slice(0, 500)
    if (!key || !value) continue
    const sig = key.toLowerCase() + '\u0000' + value
    if (seen.has(sig)) continue
    seen.add(sig)
    out.push({ key, value })
    if (out.length >= maxItems) break
  }
  return out
}

/** 给抽取提示词的 schema 规则（只列当前来源适用的类型）。 */
export function formatKnowledgeSchemaForPrompt(schema: KbKnowledgeSchema, ctx?: KbSourceContext): string {
  const types = kbTypesForSource(schema, ctx)
  return types.map((t) => {
    const aliases = t.aliases.length ? `（也可写作：${t.aliases.join('、')}）` : ''
    const desc = t.description ? `：${t.description}` : ''
    const facts = t.extractFacts ? '允许（存在明确属性时返回 facts）' : '禁止（facts 必须为 []）'
    const rel = t.allowedRelations.length ? `仅 ${t.allowedRelations.join('、')}` : '不限（但必须在关系类型定义内）'
    return `- ${t.name}${aliases}${desc}；事实抽取：${facts}；允许的关系：${rel}`
  }).join('\n')
}

/** 统计正式覆盖与未知候选；候选/越界/旧未声明类型都算未覆盖。 */
export function kbSchemaCoverage(schema: KbKnowledgeSchema, entities: any[]): KbSchemaCoverage {
  const byType: Record<string, number> = {}
  const unknownTypes: Record<string, number> = {}
  let declared = 0
  const list = Array.isArray(entities) ? entities : []
  for (const e of list) {
    const raw = String(e?.typeCandidate || e?.type || '').trim()
    if (!raw) continue
    const res = resolveKbEntityType(raw, schema, { filePaths: e?.associatedFiles || (e?.associatedFile ? [e.associatedFile] : []) })
    if (res.status === 'declared' || res.status === 'alias') {
      declared++
      byType[res.type] = (byType[res.type] || 0) + 1
    } else if (res.status === 'candidate' || res.status === 'out-of-scope') {
      const name = res.candidate || raw
      unknownTypes[name] = (unknownTypes[name] || 0) + 1
    } else {
      const name = res.type || KB_DEFAULT_TYPE
      // 模型没返回类型回退默认类型，视为已覆盖（defaultType 是正式类型）
      declared++
      byType[name] = (byType[name] || 0) + 1
    }
  }
  const total = Object.values(byType).reduce((a, b) => a + b, 0) + Object.values(unknownTypes).reduce((a, b) => a + b, 0)
  const unknown = total - declared
  return { total, declared, unknown, percent: total ? Math.round((declared / total) * 1000) / 10 : 100, byType, unknownTypes }
}

/** 将未知类型计数合并进 schema.candidates（不修改输入对象）。 */
export function withKbCandidatesFromEntities(schema: KbKnowledgeSchema, entities: any[], now = Date.now()): KbKnowledgeSchema {
  const coverage = kbSchemaCoverage(schema, entities)
  const prev = new Map(schema.candidates.map((c) => [c.name.toLowerCase(), c]))
  const ignored = new Set(schema.ignoredTypes.map((x) => x.toLowerCase()))
  const examples = new Map<string, string[]>()
  for (const e of Array.isArray(entities) ? entities : []) {
    const raw = String(e?.typeCandidate || e?.type || '').trim()
    if (!raw) continue
    const res = resolveKbEntityType(raw, schema, { filePaths: e?.associatedFiles || [] })
    if (res.status !== 'candidate' && res.status !== 'out-of-scope') continue
    const name = res.candidate || raw
    const list = examples.get(name) || []
    const entityName = String(e?.name || '').trim()
    if (entityName && !list.includes(entityName) && list.length < 5) list.push(entityName)
    examples.set(name, list)
  }
  const candidates: KbTypeCandidate[] = []
  for (const [name, count] of Object.entries(coverage.unknownTypes)) {
    if (ignored.has(name.toLowerCase())) continue
    const old = prev.get(name.toLowerCase())
    candidates.push({
      name, count,
      firstSeenAt: old?.firstSeenAt || now,
      lastSeenAt: count > 0 ? now : old?.lastSeenAt || now,
      examples: examples.get(name)?.length ? examples.get(name)! : old?.examples || [],
    })
  }
  return { ...schema, candidates, updatedAt: now }
}

/** 用于设置页提示：空名称/重名/别名冲突/关系 code 冲突。 */
export function validateKbKnowledgeSchema(schema: KbKnowledgeSchema): { errors: string[]; warnings: string[] } {
  const errors: string[] = []
  const warnings: string[] = []
  const names = new Map<string, string>()
  for (const t of schema.types) {
    const n = t.name.trim()
    if (!n) { errors.push('存在空类型名称'); continue }
    if (names.has(n.toLowerCase())) errors.push(`类型重名：${n}`)
    names.set(n.toLowerCase(), n)
  }
  for (const t of schema.types) {
    for (const a of t.aliases) {
      if (names.has(a.toLowerCase()) || schema.types.some((x) => x !== t && x.aliases.some((y) => y.toLowerCase() === a.toLowerCase()))) {
        warnings.push(`别名冲突：${a}（${t.name}）`)
      }
    }
  }
  if (!names.has(schema.defaultType.toLowerCase())) errors.push(`默认类型不存在：${schema.defaultType}`)
  return { errors, warnings }
}
