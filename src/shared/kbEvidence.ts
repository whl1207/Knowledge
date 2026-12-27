/**
 * 知识库 P0：知识的来源、证据与人工核对状态。
 *
 * 设计边界：
 * - 旧 .kb 没有这些字段时按 legacy-unknown / unverified 读取，不改变检索可用性。
 * - evidence 是派生自原文的“可核验证据”，与实体名称碰巧出现的关联切片不同。
 * - verification 只表示人的核对结论；来源是否失效由 blockHash 与原文比对得出。
 * - 这里都是纯函数/普通对象，主进程之外也能独立自测。
 */

export const KB_ORIGINS = ['human', 'llm', 'imported', 'legacy-unknown'] as const
export type KbKnowledgeOrigin = typeof KB_ORIGINS[number]
export const KB_VERIFICATIONS = ['unverified', 'verified', 'disputed'] as const
export type KbEvidenceVerification = typeof KB_VERIFICATIONS[number]

export interface KbEvidenceRef {
  id: string
  blockId: string
  filePath: string
  quote: string
  start: number
  end: number
  /** 抽取时来源切片的 contentHash；来源改变后用于把旧核对标成需复核 */
  blockHash: string
  addedAt: number
}

export interface KbReviewEvent {
  at: number
  actor: 'user' | 'llm' | 'import'
  action: string
  note?: string
  from?: string
  to?: string
}

export interface KbKnowledgeMeta {
  origin: KbKnowledgeOrigin
  verification: KbEvidenceVerification
  createdAt: number
  updatedAt: number
  reviewedAt?: number
  reviewNote?: string
  descriptionAuthor?: 'human' | 'llm'
  evidence: KbEvidenceRef[]
  history: KbReviewEvent[]
}

export interface KbEvidenceBlock {
  id: string
  A?: string
  content?: string
  filePath?: string
  path?: string
  contentHash?: string
}

export type KbEvidenceHealth = 'valid' | 'none' | 'missing-block' | 'stale' | 'quote-missing'
export type KbTrustStatus = 'verified' | 'unverified' | 'disputed' | 'needs-review' | 'no-evidence' | 'legacy'

export const KB_TRUST_LABELS: Record<KbTrustStatus, { zh: string; en: string }> = {
  verified: { zh: '已核对', en: 'Verified' },
  unverified: { zh: 'AI 整理 · 未核对', en: 'AI · Unverified' },
  disputed: { zh: '有争议', en: 'Disputed' },
  'needs-review': { zh: '来源需复核', en: 'Needs review' },
  'no-evidence': { zh: '无依据', en: 'No evidence' },
  legacy: { zh: '旧数据 · 来源未知', en: 'Legacy · source unknown' },
}

export const KB_EVIDENCE_HEALTH_LABELS: Record<KbEvidenceHealth, { zh: string; en: string }> = {
  valid: { zh: '原文已匹配', en: 'Quote matched' },
  none: { zh: '没有可核验的原文摘录', en: 'No verifiable excerpt' },
  'missing-block': { zh: '来源切片已不存在', en: 'Source block is missing' },
  stale: { zh: '原文已变化，需重新核对', en: 'Source changed — review again' },
  'quote-missing': { zh: '原文中找不到摘录', en: 'Excerpt no longer found' },
}

export function isKbOrigin(value: unknown): value is KbKnowledgeOrigin {
  return typeof value === 'string' && (KB_ORIGINS as readonly string[]).includes(value)
}

export function isKbVerification(value: unknown): value is KbEvidenceVerification {
  return typeof value === 'string' && (KB_VERIFICATIONS as readonly string[]).includes(value)
}

/** 与切片 contentHash 同源的 64-bit 非加密文本指纹（旧切片没有 contentHash 时兜底）。 */
export function kbEvidenceTextHash(text: string): string {
  let h1 = 0x811c9dc5
  let h2 = 5381
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    h1 ^= c
    h1 = Math.imul(h1, 0x01000193)
    h2 = ((h2 << 5) + h2 + c) | 0
  }
  return (h1 >>> 0).toString(16) + '-' + (h2 >>> 0).toString(16)
}

export function kbBlockText(block: any): string {
  return String(block?.A ?? block?.content ?? '')
}

export function kbBlockVersion(block: any): string {
  return String(block?.contentHash || kbEvidenceTextHash(kbBlockText(block)))
}

let evidenceIdCounter = 0
function nextEvidenceSalt(at: number): string {
  evidenceIdCounter = (evidenceIdCounter + 1) % 0x100000
  return `${at.toString(36)}-${evidenceIdCounter.toString(36)}`
}

export function normalizeKbEvidenceRef(raw: any): KbEvidenceRef | null {
  if (!raw || typeof raw !== 'object') return null
  const blockId = String(raw.blockId ?? '').trim()
  const quote = String(raw.quote ?? '').trim()
  if (!blockId || !quote) return null
  const start = Number.isFinite(Number(raw.start)) ? Math.max(0, Math.floor(Number(raw.start))) : 0
  const end = Number.isFinite(Number(raw.end)) ? Math.max(start, Math.floor(Number(raw.end))) : start + quote.length
  return {
    id: String(raw.id || `ev-${blockId}-${start}-${end}`),
    blockId,
    filePath: String(raw.filePath || ''),
    quote,
    start,
    end,
    blockHash: String(raw.blockHash || ''),
    addedAt: Number(raw.addedAt) || 0,
  }
}

/** 将任意旧对象/已保存对象归一成可安全写回的字段；不修改输入。 */
export function knowledgeMetaOf(raw: any, fallbackOrigin: KbKnowledgeOrigin = 'legacy-unknown'): KbKnowledgeMeta {
  const r = raw && typeof raw === 'object' ? raw : {}
  const origin = isKbOrigin(r.origin) ? r.origin : fallbackOrigin
  const verification = isKbVerification(r.verification) ? r.verification : 'unverified'
  const evidence = Array.isArray(r.evidence)
    ? r.evidence.map(normalizeKbEvidenceRef).filter((x: KbEvidenceRef | null): x is KbEvidenceRef => !!x).slice(0, 64)
    : []
  const history: KbReviewEvent[] = Array.isArray(r.history)
    ? r.history.filter((h: any) => h && typeof h === 'object' && typeof h.action === 'string').slice(-80).map((h: any) => ({
        at: Number(h.at) || 0,
        actor: h.actor === 'user' || h.actor === 'import' ? h.actor : 'llm',
        action: String(h.action),
        ...(h.note ? { note: String(h.note).slice(0, 500) } : {}),
        ...(h.from ? { from: String(h.from) } : {}),
        ...(h.to ? { to: String(h.to) } : {}),
      }))
    : []
  const createdAt = Number(r.createdAt) || Number(r.addedAt) || 0
  return {
    origin,
    verification,
    createdAt,
    updatedAt: Number(r.updatedAt) || createdAt,
    ...(Number(r.reviewedAt) ? { reviewedAt: Number(r.reviewedAt) } : {}),
    ...(r.reviewNote ? { reviewNote: String(r.reviewNote).slice(0, 500) } : {}),
    ...(r.descriptionAuthor === 'human' || r.descriptionAuthor === 'llm' ? { descriptionAuthor: r.descriptionAuthor } : {}),
    evidence,
    history,
  }
}

/** 新建/更新时记录当前状态。history 始终有界，避免 .kb 因反复核对无限膨胀。 */
export function newKnowledgeMeta(origin: KbKnowledgeOrigin, options: Partial<KbKnowledgeMeta> = {}): KbKnowledgeMeta {
  const now = Date.now()
  return knowledgeMetaOf({ origin, createdAt: now, updatedAt: now, evidence: [], history: [], ...options })
}

export function appendKnowledgeHistory(
  target: { origin?: string; history?: KbReviewEvent[] },
  event: Omit<KbReviewEvent, 'at'> & { at?: number },
): void {
  const prev = Array.isArray(target.history) ? target.history : []
  target.history = [...prev, { ...event, at: event.at ?? Date.now() }].slice(-80)
}

/** 同一 block 内做原文定位；先精确，再忽略空白排版的近似定位并返回原文坐标。 */
export function locateKbQuote(text: string, rawQuote: string): { start: number; end: number; quote: string } | null {
  const source = String(text || '')
  const quote = String(rawQuote || '').replace(/\r\n/g, '\n').trim()
  if (!source || quote.length < 2) return null
  const exactAt = source.indexOf(quote)
  if (exactAt >= 0) return { start: exactAt, end: exactAt + quote.length, quote: source.slice(exactAt, exactAt + quote.length) }

  const left: string[] = []
  const map: number[] = []
  let inSpace = false
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]
    if (/\s/.test(ch)) {
      if (!inSpace) { left.push(' '); map.push(i); inSpace = true }
    } else {
      left.push(ch); map.push(i); inSpace = false
    }
  }
  const collapsedSource = left.join('')
  const collapsedQuote = quote.replace(/\s+/g, ' ')
  const at = collapsedSource.indexOf(collapsedQuote)
  if (at >= 0) {
    const start = map[at]
    const end = map[at + collapsedQuote.length - 1] + 1
    return { start, end, quote: source.slice(start, end) }
  }
  // 中文换行常被模型重新排版成空格；再尝试完全忽略空白，坐标仍映射回原文。
  const compactLeft: string[] = []
  const compactMap: number[] = []
  for (let i = 0; i < source.length; i++) {
    if (!/\s/.test(source[i])) { compactLeft.push(source[i]); compactMap.push(i) }
  }
  const compactSource = compactLeft.join('')
  const compactQuote = quote.replace(/\s+/g, '')
  const compactAt = compactSource.indexOf(compactQuote)
  if (compactAt < 0) return null
  const start = compactMap[compactAt]
  const end = compactMap[compactAt + compactQuote.length - 1] + 1
  return { start, end, quote: source.slice(start, end) }
}

function searchBlockForQuote(blocks: KbEvidenceBlock[], blockId: string, quote: string): { block: KbEvidenceBlock; hit: { start: number; end: number; quote: string } } | null {
  const byId = blockId ? blocks.find((b) => b && b.id === blockId) : null
  const candidates = byId ? [byId, ...blocks.filter((b) => b && b !== byId)] : blocks
  for (const block of candidates) {
    const hit = locateKbQuote(kbBlockText(block), quote)
    if (hit) return { block, hit }
  }
  return null
}

/**
 * 把模型返回的 evidence（blockId + 原文摘录）变成可验证引用。
 * 支持字符串数组和对象数组；找不到原文的结果被拒绝，不伪造依据。
 */
export function buildKbEvidenceRefs(
  rawEvidence: any,
  blocks: KbEvidenceBlock[],
  options: { at?: number; maxItems?: number; maxQuote?: number; idPrefix?: string } = {},
): { refs: KbEvidenceRef[]; rejected: number } {
  const at = options.at ?? Date.now()
  const maxItems = options.maxItems ?? 12
  const maxQuote = options.maxQuote ?? 500
  const raw = Array.isArray(rawEvidence) ? rawEvidence : rawEvidence ? [rawEvidence] : []
  const refs: KbEvidenceRef[] = []
  let rejected = 0
  let seq = 0
  const salt = nextEvidenceSalt(at)
  for (const item of raw) {
    if (refs.length >= maxItems) break
    let blockId = ''
    let quote = ''
    if (typeof item === 'string') quote = item
    else if (item && typeof item === 'object') {
      blockId = String(item.blockId ?? item.sourceBlockId ?? item.source_block_id ?? item.id ?? '').trim()
      quote = String(item.quote ?? item.excerpt ?? item.text ?? item.evidenceQuote ?? '').trim()
    }
    if (quote.length > maxQuote) quote = quote.slice(0, maxQuote)
    const found = quote ? searchBlockForQuote(blocks, blockId, quote) : null
    if (!found) { rejected++; continue }
    const block = found.block
    const hit = found.hit
    const normalized = normalizeKbEvidenceRef({
      id: `${options.idPrefix || 'ev'}-${salt}-${seq++}`,
      blockId: block.id,
      filePath: block.filePath || block.path || '',
      quote: hit.quote,
      start: hit.start,
      end: hit.end,
      blockHash: kbBlockVersion(block),
      addedAt: at,
    })
    if (!normalized) { rejected++; continue }
    const duplicate = refs.some((r) => r.blockId === normalized.blockId && r.quote === normalized.quote && r.blockHash === normalized.blockHash)
    if (!duplicate) refs.push(normalized)
  }
  return { refs, rejected }
}

/** 给描述推理/补查依据用：取实体名附近的原文，找不到名字时取切片开头。 */
export function buildKbEvidenceRefsFromBlocks(
  blocks: KbEvidenceBlock[],
  entityName = '',
  options: { at?: number; maxItems?: number; maxQuote?: number; idPrefix?: string } = {},
): KbEvidenceRef[] {
  const at = options.at ?? Date.now()
  const maxItems = options.maxItems ?? 8
  const maxQuote = options.maxQuote ?? 240
  const refs: KbEvidenceRef[] = []
  const salt = nextEvidenceSalt(at)
  for (const block of blocks) {
    if (refs.length >= maxItems || !block) continue
    const text = kbBlockText(block)
    if (!text.trim()) continue
    const nameAt = entityName ? text.toLowerCase().indexOf(entityName.toLowerCase()) : -1
    const start = nameAt >= 0 ? Math.max(0, nameAt - 60) : 0
    const end = Math.min(text.length, start + maxQuote)
    const quote = text.slice(start, end).trim()
    if (quote.length < 2) continue
    const hit = locateKbQuote(text, quote)
    if (!hit) continue
    const ref = normalizeKbEvidenceRef({
      id: `${options.idPrefix || 'ev'}-${salt}-${refs.length}`,
      blockId: block.id,
      filePath: block.filePath || block.path || '',
      quote: hit.quote,
      start: hit.start,
      end: hit.end,
      blockHash: kbBlockVersion(block),
      addedAt: at,
    })
    if (ref && !refs.some((r) => r.blockId === ref.blockId && r.quote === ref.quote && r.blockHash === ref.blockHash)) refs.push(ref)
  }
  return refs
}

export function checkKbEvidenceRef(ref: KbEvidenceRef | any, blocks: KbEvidenceBlock[]): Exclude<KbEvidenceHealth, 'none'> {
  const block = blocks.find((b) => b && b.id === ref?.blockId)
  if (!block) return 'missing-block'
  if (ref.blockHash && kbBlockVersion(block) !== ref.blockHash) return 'stale'
  const text = kbBlockText(block)
  const quote = String(ref.quote || '').trim()
  if (!quote || !locateKbQuote(text, quote)) return 'quote-missing'
  return 'valid'
}

export function kbEvidenceHealth(evidence: KbEvidenceRef[] | undefined, blocks: KbEvidenceBlock[]): KbEvidenceHealth {
  const refs = Array.isArray(evidence) ? evidence : []
  if (!refs.length) return 'none'
  const states = refs.map((ref) => checkKbEvidenceRef(ref, blocks))
  if (states.includes('missing-block')) return 'missing-block'
  if (states.includes('stale')) return 'stale'
  if (states.includes('quote-missing')) return 'quote-missing'
  return 'valid'
}

/**
 * 供列表、图谱和核对队列共用的“有效状态”。
 * 人的核对不能覆盖原文失效：verified + stale 仍显示来源需复核。
 */
export function kbTrustStatus(item: any, blocks: KbEvidenceBlock[]): { status: KbTrustStatus; health: KbEvidenceHealth; evidenceCount: number; validCount: number } {
  const meta = knowledgeMetaOf(item)
  const evidence = meta.evidence
  const health = kbEvidenceHealth(evidence, blocks)
  const validCount = evidence.filter((e) => checkKbEvidenceRef(e, blocks) === 'valid').length
  let status: KbTrustStatus
  if (meta.verification === 'disputed') status = 'disputed'
  else if (health !== 'valid' && health !== 'none') status = 'needs-review'
  else if (health === 'none') status = meta.origin === 'legacy-unknown' ? 'legacy' : 'no-evidence'
  else if (meta.verification === 'verified') status = 'verified'
  else if (meta.origin === 'legacy-unknown') status = 'legacy'
  else status = 'unverified'
  return { status, health, evidenceCount: evidence.length, validCount }
}

/** 只有存在仍与原文匹配的证据时，才允许“核对通过”。 */
export function canVerifyKbItem(item: any, blocks: KbEvidenceBlock[]): boolean {
  return kbEvidenceHealth(knowledgeMetaOf(item).evidence, blocks) === 'valid'
}

export function kbTrustLabel(status: KbTrustStatus, zh: boolean): string {
  return zh ? KB_TRUST_LABELS[status].zh : KB_TRUST_LABELS[status].en
}

export function kbEvidenceHealthLabel(health: KbEvidenceHealth, zh: boolean): string {
  return zh ? KB_EVIDENCE_HEALTH_LABELS[health].zh : KB_EVIDENCE_HEALTH_LABELS[health].en
}
