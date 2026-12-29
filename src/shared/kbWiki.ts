/**
 * kbWiki.ts — 由当前知识库切片/本体/社区报告生成可引用 Wiki 页面
 *
 * 这是确定性的“知识装配”层：不额外调用模型，页面正文来自已有实体描述、
 * 事实、关系和社区报告；引用优先使用当前切片，其次使用抽取时保存的文件证据，
 * 最后按关联文件回查切片，保证可回查原文。
 */
import { getKbRelationDisplayName } from './kbSchema'

export interface KbWikiBlock {
  id: string
  filePath?: string
  path?: string
  A?: string
  A_overlap?: string
}

export interface KbWikiEvidenceRef {
  blockId?: string
  filePath?: string
  quote?: string
}

export interface KbWikiEntity {
  id: string
  name: string
  type?: string
  description?: string
  facts?: Array<{ key?: string; value?: string }>
  associatedBlocks?: string[]
  associatedFiles?: string[]
  evidence?: KbWikiEvidenceRef[]
}

export interface KbWikiRelation {
  id?: string
  source: string
  target: string
  type?: string
  description?: string
  sourceBlocks?: string[]
  evidence?: KbWikiEvidenceRef[]
}

export interface KbWikiReport {
  communityId: number
  title?: string
  summary?: string
  findings?: Array<{ summary?: string; explanation?: string }>
  /** 社区成员实体 ID；社区检测结果未加载时仍能还原成员与引用。 */
  members?: string[]
}

export interface KbWikiCitation {
  blockId: string
  file: string
  quote: string
  /** 引用来源文件的完整路径；切片重新编号或丢失后仍可打开原文件。 */
  filePath?: string
}

export interface KbWikiPage {
  id: string
  kind: 'overview' | 'entity' | 'community' | 'qa'
  title: string
  subtitle: string
  body: string
  citations: KbWikiCitation[]
  /** 页面之间的关联（用于关系图、孤立页与断链检查） */
  links?: string[]
  sourceHash: string
}

export interface KbWikiLintIssue {
  pageId: string
  pageTitle: string
  code: 'broken-link' | 'orphan' | 'no-citation' | 'duplicate-title' | 'empty-content' | 'stale'
  severity: 'warn' | 'error'
  message: string
}

function stableHash(input: string): string {
  let h = 5381
  for (let i = 0; i < input.length; i++) h = ((h << 5) + h + input.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

function fileLabel(path?: string): string {
  return String(path || '').replace(/\\/g, '/').split('/').pop() || ''
}

function clip(text: string, max = 260): string {
  const s = String(text || '').replace(/\s+/g, ' ').trim()
  return s.length > max ? s.slice(0, max) + '…' : s
}

/** 引用摘录必须保留 Markdown 换行；顺带去掉可能残留的 YAML frontmatter。 */
function citationExcerpt(text: string, max = 1600): string {
  let s = String(text || '').replace(/\r\n/g, '\n')
  s = s.replace(/^\s*---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)/, '')
  s = s.replace(/\n{3,}/g, '\n\n').trim()
  if (s.length > max) s = s.slice(0, max).replace(/\s+\S*$/, '') + '…'
  return s
}

function normalizeFileKey(path?: string): string {
  return String(path || '').replace(/\\/g, '/').replace(/^file:\/\//i, '').toLowerCase()
}

function blockFilePath(block: KbWikiBlock): string {
  return String(block.path || block.filePath || '')
}

function citationOfBlock(block: KbWikiBlock): KbWikiCitation {
  const filePath = blockFilePath(block)
  return {
    blockId: String(block.id),
    file: fileLabel(filePath),
    // 展示与提示词优先用原始切片正文（不带 overlap 重复前缀），并保留足够长度以渲染表格等内容。
    quote: citationExcerpt(String(block.A || block.A_overlap || '')),
    ...(filePath ? { filePath } : {}),
  }
}

/**
 * 汇总一页的原文依据：优先使用仍存在的关联切片；其次使用实体抽取时保存的
 * 文件证据（切片重新编号后摘录仍可用）；最后从关联文件回查切片。
 * 这样旧实体、重新切片后的实体和只有文件记录的实体都能拿到可回查的引用。
 */
function citationsForSources(
  sources: { blockIds?: string[]; evidence?: KbWikiEvidenceRef[]; files?: string[]; name?: string },
  blocks: KbWikiBlock[],
  blockMap: Map<string, KbWikiBlock>,
  limit = 8,
): KbWikiCitation[] {
  const out: KbWikiCitation[] = []
  const seen = new Set<string>()
  const add = (citation: KbWikiCitation) => {
    if (out.length >= limit) return
    const key = `${citation.blockId}\u0000${citation.quote}`
    if (seen.has(key)) return
    seen.add(key)
    out.push(citation)
  }
  const addBlock = (block?: KbWikiBlock) => {
    if (block) add(citationOfBlock(block))
  }
  for (const id of sources.blockIds || []) {
    if (out.length >= limit) break
    addBlock(blockMap.get(String(id)))
  }
  for (const ref of sources.evidence || []) {
    if (out.length >= limit) break
    const block = ref.blockId ? blockMap.get(String(ref.blockId)) : undefined
    if (block) {
      addBlock(block)
      continue
    }
    const quote = citationExcerpt(String(ref.quote || ''))
    if (!quote) continue
    const filePath = String(ref.filePath || '')
    add({
      blockId: String(ref.blockId || ''),
      file: fileLabel(filePath),
      quote,
      ...(filePath ? { filePath } : {}),
    })
  }
  // 只有在既没有可用切片、也没有保存的文件证据时，才按关联文件回查切片。
  if (out.length === 0) {
    const files = new Set<string>()
    for (const path of sources.files || []) {
      const key = normalizeFileKey(path)
      if (key) files.add(key)
    }
    for (const ref of sources.evidence || []) {
      const key = normalizeFileKey(ref.filePath)
      if (key) files.add(key)
    }
    if (files.size) {
      const candidates = blocks.filter((block) => {
        const text = String(block.A || block.A_overlap || '').trim()
        return !!text && files.has(normalizeFileKey(blockFilePath(block)))
      })
      const needle = String(sources.name || '').trim().toLowerCase()
      const named = needle
        ? candidates.filter((block) => String(block.A || block.A_overlap || '').toLowerCase().includes(needle))
        : []
      const ordered = named.length ? [...named, ...candidates.filter((block) => !named.includes(block))] : candidates
      for (const block of ordered) {
        if (out.length >= limit) break
        addBlock(block)
      }
    }
  }
  return out
}

function citationsMarkdown(citations: KbWikiCitation[]): string {
  if (!citations.length) return '_暂无关联切片引用_'
  return citations.map((c, i) => `${i + 1}. **[${i + 1}] ${c.file || '未命名文件'}**（切片 \`${c.blockId}\`）：${c.quote}`).join('\n')
}

export function generateKbWikiPages(input: {
  kbName: string
  blocks: KbWikiBlock[]
  entities: KbWikiEntity[]
  relations: KbWikiRelation[]
  reports: KbWikiReport[]
  communityMembers?: Record<number, string[]>
  /** 系统语言：只影响关系类型的显示名，不改变页面结构与来源哈希语义。 */
  zh?: boolean
  /** 当前知识库的关系类型配置文本，用于自定义关系的标签解析。 */
  relationTypesText?: string
}): KbWikiPage[] {
  const zh = input.zh !== false
  const blockMap = new Map(input.blocks.map((b) => [String(b.id), b]))
  const entityById = new Map(input.entities.map((e) => [String(e.id), e]))
  const entityByName = new Map(input.entities.map((e) => [String(e.name), e]))
  // 反向索引：实体属于哪些社区。让实体页链接回社区页，页面关系图才不会出现只被总览指向的孤岛。
  const communitiesByEntity = new Map<string, number[]>()
  for (const report of input.reports) {
    const memberIds = input.communityMembers?.[report.communityId] || report.members || []
    for (const memberId of memberIds) {
      const entity = entityById.get(String(memberId)) || entityByName.get(String(memberId))
      if (!entity) continue
      const list = communitiesByEntity.get(String(entity.id)) || []
      if (!list.includes(report.communityId)) list.push(report.communityId)
      communitiesByEntity.set(String(entity.id), list)
    }
  }
  const reportById = new Map(input.reports.map((r) => [Number(r.communityId), r]))
  const pages: KbWikiPage[] = []

  for (const entity of input.entities) {
    const related = input.relations.filter((r) =>
      String(r.source) === String(entity.id) || String(r.source) === String(entity.name)
      || String(r.target) === String(entity.id) || String(r.target) === String(entity.name)
    )
    const citations = citationsForSources({
      blockIds: [
        ...(entity.associatedBlocks || []),
        ...related.flatMap((rel) => rel.sourceBlocks || []),
      ],
      evidence: [
        ...(entity.evidence || []),
        ...related.flatMap((rel) => rel.evidence || []),
      ],
      files: entity.associatedFiles || [],
      name: entity.name,
    }, input.blocks, blockMap)
    const bodyParts = [
      `# ${entity.name}`,
      '',
      `> ${entity.type || '未分类'}${entity.description ? ` · ${clip(entity.description, 160)}` : ''}`,
      '',
      '## 概述',
      '',
      entity.description || '_该实体尚未生成描述，可在实体页补充。_',
    ]
    if (entity.facts && entity.facts.length) {
      bodyParts.push('', '## 关键事实', '')
      for (const fact of entity.facts) {
        bodyParts.push(`- **${fact.key || '事实'}**：${fact.value || ''}`)
      }
    }
    if (related.length) {
      bodyParts.push('', '## 相关关系', '')
      for (const rel of related) {
        const outgoing = String(rel.source) === String(entity.id) || String(rel.source) === String(entity.name)
        const otherKey = outgoing ? rel.target : rel.source
        const other = entityById.get(String(otherKey)) || entityByName.get(String(otherKey))
        const otherName = other?.name || String(otherKey)
        bodyParts.push(`- ${outgoing ? '→' : '←'} **${getKbRelationDisplayName(rel.type || 'related_to', zh, input.relationTypesText)}**：${otherName}${rel.description ? ` — ${clip(rel.description, 140)}` : ''}`)
      }
    }
    const memberCommunityIds = communitiesByEntity.get(String(entity.id)) || []
    if (memberCommunityIds.length) {
      bodyParts.push('', '## 相关社区', '')
      for (const communityId of memberCommunityIds) {
        const report = reportById.get(communityId)
        bodyParts.push(`- ${report?.title || `社区 #${communityId}`}`)
      }
    }
    bodyParts.push('', '## 引用切片', '', citationsMarkdown(citations))
    const body = bodyParts.join('\n')
    pages.push({
      id: `entity:${entity.id}`,
      kind: 'entity',
      title: entity.name,
      subtitle: `${entity.type || '未分类'} · ${citations.length} 条引用`,
      body,
      citations,
      links: [...related.map((rel) => {
        const outgoing = String(rel.source) === String(entity.id) || String(rel.source) === String(entity.name)
        const otherKey = outgoing ? rel.target : rel.source
        const other = entityById.get(String(otherKey)) || entityByName.get(String(otherKey))
        return other ? `entity:${other.id}` : ''
      }).filter(Boolean), ...memberCommunityIds.map((communityId) => `community:${communityId}`)],
      sourceHash: stableHash(body + related.map((r) => `${r.source}|${r.target}|${r.type}`).join(',')),
    })
  }

  for (const report of input.reports) {
    const memberIds = input.communityMembers?.[report.communityId] || report.members || []
    const memberEntities = memberIds
      .map((id) => entityById.get(String(id)) || entityByName.get(String(id)))
      .filter((entity): entity is KbWikiEntity => !!entity)
    const perEntity = memberEntities.map((entity) => citationsForSources({
      blockIds: entity.associatedBlocks || [],
      evidence: entity.evidence || [],
      files: entity.associatedFiles || [],
      name: entity.name,
    }, input.blocks, blockMap, 4))
    const citations: KbWikiCitation[] = []
    const cited = new Set<string>()
    // 轮流从每个成员实体取两条，避免社区页的引用只来自第一个成员。
    for (let round = 0; round < 2 && citations.length < 8; round++) {
      for (const list of perEntity) {
        const citation = list[round]
        if (!citation) continue
        const key = `${citation.blockId}\u0000${citation.quote}`
        if (cited.has(key)) continue
        cited.add(key)
        citations.push(citation)
        if (citations.length >= 8) break
      }
    }
    const bodyParts = [
      `# ${report.title || `社区 #${report.communityId}`}`,
      '',
      `> 社区 #${report.communityId} 自动报告`,
      '',
      report.summary || '_暂无摘要_',
    ]
    if (report.findings && report.findings.length) {
      bodyParts.push('', '## 主要发现', '')
      for (const finding of report.findings) {
        bodyParts.push(`- **${finding.summary || '发现'}**：${finding.explanation || ''}`)
      }
    }
    bodyParts.push('', '## 引用切片', '', citationsMarkdown(citations))
    const body = bodyParts.join('\n')
    pages.push({
      id: `community:${report.communityId}`,
      kind: 'community',
      title: report.title || `社区 #${report.communityId}`,
      subtitle: `社区报告 · ${citations.length} 条引用`,
      body,
      citations,
      links: memberIds.map((id) => {
        const ent = entityById.get(String(id)) || entityByName.get(String(id))
        return ent ? `entity:${ent.id}` : ''
      }).filter(Boolean),
      sourceHash: stableHash(body),
    })
  }

  return pages
}

export function lintKbWikiPages(pages: KbWikiPage[]): KbWikiLintIssue[] {
  const issues: KbWikiLintIssue[] = []
  const ids = new Set(pages.map((page) => page.id))
  const incoming = new Map<string, number>()
  const titleCounts = new Map<string, number>()
  for (const page of pages) {
    const title = String(page.title || '').trim().toLowerCase()
    if (title) titleCounts.set(title, (titleCounts.get(title) || 0) + 1)
  }
  for (const page of pages) {
    for (const link of page.links || []) {
      if (!ids.has(link)) {
        issues.push({
          pageId: page.id,
          pageTitle: page.title,
          code: 'broken-link',
          severity: 'error',
          message: `链接指向不存在的页面：${link}`,
        })
      } else if (page.kind !== 'overview') {
        incoming.set(link, (incoming.get(link) || 0) + 1)
      }
    }
  }
  for (const page of pages) {
    if (page.kind !== 'overview' && page.kind !== 'qa' && !incoming.get(page.id)) {
      issues.push({
        pageId: page.id,
        pageTitle: page.title,
        code: 'orphan',
        severity: 'warn',
        message: '该页面没有被其他 Wiki 页面链接，可能是孤立主题',
      })
    }
    if (page.kind !== 'overview' && !(page.citations && page.citations.length)) {
      issues.push({
        pageId: page.id,
        pageTitle: page.title,
        code: 'no-citation',
        severity: 'warn',
        message: '该页面没有可回查的原文依据（切片或文件证据）',
      })
    }
    if (String(page.body || '').trim().length < 80) {
      issues.push({
        pageId: page.id,
        pageTitle: page.title,
        code: 'empty-content',
        severity: 'warn',
        message: '页面内容过短，建议补充或重新生成',
      })
    }
    const title = String(page.title || '').trim().toLowerCase()
    if (title && (titleCounts.get(title) || 0) > 1) {
      issues.push({
        pageId: page.id,
        pageTitle: page.title,
        code: 'duplicate-title',
        severity: 'warn',
        message: '存在同名页面，建议区分标题或合并',
      })
    }
  }
  return issues
}

/**
 * LLM 生成结果的引用闸门：正文必须至少引用一个本页材料，且编号不能超出材料范围。
 * 这只能保证“引用结构成立”；内容是否忠实于引用仍需人工核对。
 */
export function validateKbWikiGeneratedText(text: string, citationCount: number): { ok: boolean; cited: number[]; unknown: number[] } {
  const cited = new Set<number>()
  const unknown = new Set<number>()
  const re = /\[(\d+)\]/g
  let match: RegExpExecArray | null
  while ((match = re.exec(String(text || '')))) {
    const n = Number(match[1])
    if (Number.isInteger(n) && n >= 1 && n <= citationCount) cited.add(n)
    else unknown.add(n)
  }
  return {
    ok: citationCount > 0 && cited.size > 0 && unknown.size === 0,
    cited: [...cited].sort((a, b) => a - b),
    unknown: [...unknown].sort((a, b) => a - b),
  }
}
