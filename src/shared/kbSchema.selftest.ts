/** 知识库类型 Schema 纯逻辑自测。 */
import {
  canonicalizeKbRelationType,
  DEFAULT_KB_RELATION_TYPES_TEXT,
  createDefaultKnowledgeSchema,
  createKnowledgeSchemaFromLegacy,
  filterKbEntitiesForRetrieval,
  formatKnowledgeSchemaForPrompt,
  isKbRelationAllowed,
  isKbTypeRetrievalEnabled,
  kbSchemaCoverage,
  kbSchemaSignature,
  kbTypeScopeMatches,
  kbTypesForSource,
  makeKbTypeDef,
  normalizeKbEntityFacts,
  normalizeKnowledgeSchema,
  parseKbRelationDefinitions,
  parseKbRelationCodes,
  resolveKbEntityType,
  serializeKbRelationDefinition,
  validateKbKnowledgeSchema,
  withKbCandidatesFromEntities,
} from '@/shared/kbSchema'

export interface SelfTestCase { name: string; ok: boolean; detail?: string }

export function runKbSchemaSelfTest(): SelfTestCase[] {
  const cases: SelfTestCase[] = []
  const check = (name: string, ok: boolean, detail?: string) => cases.push({ name, ok, ...(detail ? { detail } : {}) })

  {
    const s = createDefaultKnowledgeSchema()
    check('默认 schema 去重并包含概念', s.types.length === 19 && new Set(s.types.map((t) => t.name)).size === 19 && s.defaultType === '概念', JSON.stringify(s.types.map((t) => t.name)))
    const legacy = createKnowledgeSchemaFromLegacy('人物、组织，人物；角色')
    check('旧实体类型提示词可迁移为声明类型且去重', legacy.types.map((t) => t.name).join('|') === '人物|组织|角色', legacy.types.map((t) => t.name).join('|'))
    const rt = normalizeKnowledgeSchema(JSON.parse(JSON.stringify(s)))
    check('schema 保存后还原稳定', kbSchemaSignature(rt) === kbSchemaSignature(s) && rt.version === 1)
  }

  {
    const s = createDefaultKnowledgeSchema()
    const person = s.types.find((t) => t.name === '人物')!
    person.aliases = ['person', '角色']
    person.description = '个人或角色'
    const direct = resolveKbEntityType('人物', s)
    const alias = resolveKbEntityType('PERSON', s)
    const unknown = resolveKbEntityType('微生物组', s)
    check('名称和别名都解析到 canonical 类型', direct.status === 'declared' && alias.status === 'alias' && alias.type === person.name)
    check('未知类型不进入正式类型，回退默认并保留候选', unknown.status === 'candidate' && unknown.type === s.defaultType && unknown.candidate === '微生物组', JSON.stringify(unknown))
    check('空白原始类型使用默认类型', resolveKbEntityType('  ', s).status === 'default')
  }

  {
    const s = createDefaultKnowledgeSchema()
    const paper = makeKbTypeDef('论文', { scope: ['research/papers/*', '*.pdf'], extractFacts: true, retrieval: false, aliases: ['paper'] })
    s.types.push(paper)
    check('目录/来源通配符适用范围', kbTypeScopeMatches(paper.scope, { filePath: 'D:/work/research/papers/a.md' }) === true && kbTypeScopeMatches(paper.scope, { filePath: 'D:/notes/x.txt', label: 'slides.PDF' }) === true)
    const scoped = kbTypesForSource(s, { filePath: 'D:/notes/x.md' })
    check('适用目录/来源外的类型不进入抽取提示词', !scoped.some((t) => t.name === '论文') && scoped.some((t) => t.name === '概念'))
    const out = resolveKbEntityType('论文', s, { filePath: 'D:/notes/x.md' })
    check('模型坚持返回越界类型时不作为正式类型', out.status === 'out-of-scope' && out.type === s.defaultType && out.candidate === '论文')
    check('论文类型参与检索关闭生效', isKbTypeRetrievalEnabled('论文', s) === false && isKbTypeRetrievalEnabled('人物', s) === true)
    const kept = filterKbEntitiesForRetrieval([{ name: '甲', type: '人物' }, { name: '某论文', type: '论文' }, { name: '候选实体', type: '概念', typeCandidate: '未知类型' }], s)
    check('本体检索上下文过滤关闭检索的类型', kept.length === 1 && kept[0].name === '甲')
    check('无 schema 时默认不关闭检索（旧 .kb 兼容）', isKbTypeRetrievalEnabled('论文', null) === true)
  }

  {
    const s = createDefaultKnowledgeSchema()
    s.types.find((t) => t.name === '人物')!.extractFacts = true
    s.types.find((t) => t.name === '组织')!.extractFacts = false
    const prompt = formatKnowledgeSchemaForPrompt(s, { filePath: '/notes/a.md' })
    check('抽取提示词带别名、说明、事实与关系约束', prompt.includes('人物') && prompt.includes('允许（存在明确属性时返回 facts）') && prompt.includes('禁止（facts 必须为 []）') && prompt.includes('允许的关系：不限'))
    const allowed = normalizeKbEntityFacts([{ key: '出生地', value: '武汉' }, { key: '出生地', value: '武汉' }, { key: '', value: '忽略' }], true)
    const blocked = normalizeKbEntityFacts([{ key: '出生地', value: '武汉' }], false)
    check('事实仅对开启的类型保留并去重', allowed.length === 1 && allowed[0].key === '出生地' && blocked.length === 0)
    check('对象映射形式的事实也可归一', normalizeKbEntityFacts({ 成立时间: '2020' }, true)[0]?.value === '2020')
  }

  {
    const s = createDefaultKnowledgeSchema()
    const person = s.types.find((t) => t.name === '人物')!
    const org = s.types.find((t) => t.name === '组织')!
    person.allowedRelations = ['part_of']
    check('允许关系为空表示不限', isKbRelationAllowed(s, 'related_to', '人物', '组织') === false && isKbRelationAllowed(s, 'part_of', '人物', '组织') === true)
    person.allowedRelations = ['part_of', 'related_to']
    org.allowedRelations = ['related_to']
    check('源和目标类型均须允许关系', isKbRelationAllowed(s, 'part_of', '人物', '组织') === false && isKbRelationAllowed(s, 'related_to', '人物', '组织') === true)
    check('关系类型解析沿用 **code** 配置', parseKbRelationCodes('- **is_a**：继承\n- **part-of**：组成').join(',') === 'is_a,part_of')
    const relationText = [
      '- **is_a**：继承关系。方向：子类 → 父类。适用：A 是 B 的一种。别名：subtype_of、属于。例如："线性规划" is_a "运筹学方法"',
      '- **part_of**：组成关系。方向：部分 → 整体。别名：belongs_to。',
      '- **related_to**：一般关联。适用：确实相关但无法归入更具体关系时。',
    ].join('\n')
    const defs = parseKbRelationDefinitions(relationText)
    check('关系定义解析出 code/名称/别名/说明', defs.length === 3 && defs[0].code === 'is_a' && defs[0].label === '继承关系' && defs[0].aliases.includes('subtype_of') && defs[0].aliases.includes('属于') && defs[0].description.includes('方向：子类 → 父类'))
    check('模型关系名归一到定义 code', canonicalizeKbRelationType(relationText, 'is_a') === 'is_a'
      && canonicalizeKbRelationType(relationText, '继承关系') === 'is_a'
      && canonicalizeKbRelationType(relationText, '继承') === 'is_a'
      && canonicalizeKbRelationType(relationText, 'subtype_of') === 'is_a'
      && canonicalizeKbRelationType(relationText, '属于') === 'is_a'
      && canonicalizeKbRelationType(relationText, 'PART OF') === 'part_of')
    check('未定义的关系名不会被错误改写', canonicalizeKbRelationType(relationText, 'invented_relation') === '')
    const defaultDefs = parseKbRelationDefinitions(DEFAULT_KB_RELATION_TYPES_TEXT)
    check('默认关系词表包含 10 个稳定 code 且别名可归一', defaultDefs.length === 10
      && defaultDefs.every((d) => d.description.includes('方向：'))
      && canonicalizeKbRelationType(DEFAULT_KB_RELATION_TYPES_TEXT, '继承') === 'is_a'
      && canonicalizeKbRelationType(DEFAULT_KB_RELATION_TYPES_TEXT, 'belongs_to') === 'part_of'
      && canonicalizeKbRelationType(DEFAULT_KB_RELATION_TYPES_TEXT, '一般关联') === 'related_to')
    const serialized = serializeKbRelationDefinition({
      code: 'is_a', label: '继承关系', direction: '子类 → 父类', usage: 'A 是 B 的一种',
      aliases: ['subtype_of', '属于'], example: '“线性规划” is_a “运筹学方法”', notes: '不要用于普通包含',
    })
    const roundTrip = parseKbRelationDefinitions(serialized)[0]
    check('结构化关系定义可序列化并完整往返', !!roundTrip && roundTrip.code === 'is_a' && roundTrip.label === '继承关系'
      && roundTrip.direction === '子类 → 父类' && roundTrip.usage === 'A 是 B 的一种'
      && roundTrip.aliases.join(',') === 'subtype_of,属于' && roundTrip.example.includes('线性规划') && roundTrip.notes.includes('普通包含'), serialized)
  }

  {
    const s = createDefaultKnowledgeSchema()
    s.types.push(makeKbTypeDef('候选测试', { extractFacts: false }))
    const entities = [
      { name: '甲', type: '人物', associatedFiles: ['a.md'] },
      { name: '乙', type: '概念', typeCandidate: '新类型A', associatedFiles: ['a.md'] },
      { name: '丙', type: '概念', typeCandidate: '新类型A', associatedFiles: ['a.md'] },
      { name: '丁', type: '新类型B', associatedFiles: ['a.md'] },
    ]
    const cov = kbSchemaCoverage(s, entities)
    check('覆盖率统计声明类型与未知候选', cov.total === 4 && cov.declared === 1 && cov.unknown === 3 && cov.unknownTypes['新类型A'] === 2 && cov.unknownTypes['新类型B'] === 1, JSON.stringify(cov))
    const withC = withKbCandidatesFromEntities(s, entities, 12345)
    check('未知类型生成候选并聚合数量/示例', withC.candidates.length === 2 && withC.candidates.find((c) => c.name === '新类型A')?.count === 2)
    const ignored = { ...withC, ignoredTypes: ['新类型B'] }
    check('被忽略的候选不再出现在待审核队列', !withKbCandidatesFromEntities(ignored, entities, 12346).candidates.some((c) => c.name === '新类型B'))
  }

  {
    const s = createDefaultKnowledgeSchema()
    s.types[1].aliases = ['人物']
    const v = validateKbKnowledgeSchema(s)
    check('alias 与正式类型重名时给出警告', v.warnings.some((x) => x.includes('别名冲突')))
    s.types[0].name = ''
    check('空类型名与缺失默认类型给出错误', validateKbKnowledgeSchema(s).errors.some((x) => x.includes('空类型名称')))
  }

  return cases
}
