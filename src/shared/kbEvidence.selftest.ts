/** 知识库来源/证据/核对状态纯逻辑自测（无 Vue、无文件 IO）。 */
import {
  appendKnowledgeHistory,
  buildKbEvidenceRefs,
  buildKbEvidenceRefsFromBlocks,
  canVerifyKbItem,
  checkKbEvidenceRef,
  kbBlockVersion,
  kbEvidenceHealth,
  kbEvidenceTextHash,
  kbTrustStatus,
  knowledgeMetaOf,
  locateKbQuote,
  newKnowledgeMeta,
} from '@/shared/kbEvidence'

export interface SelfTestCase { name: string; ok: boolean; detail?: string }

export function runKbEvidenceSelfTest(): SelfTestCase[] {
  const cases: SelfTestCase[] = []
  const check = (name: string, ok: boolean, detail?: string) => cases.push({ name, ok, ...(detail ? { detail } : {}) })
  const block = { id: 'b1', filePath: 'a.md', A: '星露谷的农场位于山谷中。\n农民可以种植作物。', contentHash: kbEvidenceTextHash('星露谷的农场位于山谷中。\n农民可以种植作物。') }
  const blocks = [block]

  {
    const m = knowledgeMetaOf({ description: '旧实体' })
    check('旧数据按未知来源且未核对读取', m.origin === 'legacy-unknown' && m.verification === 'unverified' && m.evidence.length === 0)
    check('未核对状态且无证据显示旧数据', kbTrustStatus({ description: '旧实体', ...m }, blocks).status === 'legacy')
  }

  {
    const r = buildKbEvidenceRefs([{ blockId: 'b1', quote: '农民可以种植作物。' }], blocks, { at: 100, idPrefix: 't' })
    const ref = r.refs[0]
    check('合法 blockId+原文摘录生成证据', r.refs.length === 1 && r.rejected === 0)
    check('证据带原文坐标、文件与来源版本', ref.start === 13 && ref.end === 22 && ref.filePath === 'a.md' && ref.blockHash === block.contentHash && ref.addedAt === 100)
    check('未修改来源上的证据校验为有效', checkKbEvidenceRef(ref, blocks) === 'valid' && kbEvidenceHealth(r.refs, blocks) === 'valid')
  }

  {
    const r = buildKbEvidenceRefs([{ blockId: 'b1', quote: '  星露谷的农场位于\n山谷中。 ' }], blocks, { at: 100 })
    check('忽略空白排版差异仍能定位原文并保存原文子串', r.refs.length === 1 && r.refs[0].quote.includes('农场') && r.refs[0].quote.endsWith('山谷中。'), JSON.stringify(r.refs[0]))
  }

  {
    const r = buildKbEvidenceRefs([{ blockId: 'b1', quote: '模型编造的一句不存在的话' }, { blockId: 'missing', quote: '并不存在的另一句话' }, { blockId: 'b1', quote: '农' }], blocks, { at: 100 })
    check('找不到原文的摘录被拒绝且不伪造依据', r.refs.length === 0 && r.rejected === 3, JSON.stringify(r))
    const fallback = buildKbEvidenceRefs([{ blockId: 'wrong', quote: '农民可以种植作物。' }], blocks, { at: 100 })
    check('blockId 写错但摘录可在其他切片验证时回退定位', fallback.refs.length === 1 && fallback.refs[0].blockId === 'b1')
  }

  {
    const ref = buildKbEvidenceRefs(['农民可以种植作物。'], blocks).refs[0]
    const appended = blocks.map((b) => ({ ...b, A: b.A + '\n新增一句。', contentHash: kbEvidenceTextHash(b.A + '\n新增一句。') }))
    check('来源内容修改后旧核对失效为 stale', checkKbEvidenceRef(ref, appended) === 'stale' && kbEvidenceHealth([ref], appended) === 'stale')
    check('verified 遇到来源变化仍显示需复核', kbTrustStatus({ origin: 'llm', verification: 'verified', evidence: [ref] }, appended).status === 'needs-review')
    check('来源切片删除后为 missing-block', checkKbEvidenceRef(ref, []) === 'missing-block')
    const tampered = [{ ...block, A: '完全替换掉了旧文本。', contentHash: block.contentHash }]
    check('同版本号但摘录被删仍检出 quote-missing', checkKbEvidenceRef(ref, tampered) === 'quote-missing')
  }

  {
    const ref = buildKbEvidenceRefs(['农民可以种植作物。'], blocks, { at: 1 }).refs[0]
    const verified = { origin: 'llm', verification: 'verified', evidence: [ref] }
    check('有有效证据且核对通过才是已核对', kbTrustStatus(verified, blocks).status === 'verified')
    check('有争议优先于已核对', kbTrustStatus({ ...verified, verification: 'disputed' }, blocks).status === 'disputed')
    check('无证据不能核对通过', !canVerifyKbItem({ origin: 'llm', verification: 'verified', evidence: [] }, blocks) && kbTrustStatus({ origin: 'llm', verification: 'verified', evidence: [] }, blocks).status === 'no-evidence')
    check('有效证据上的未核对状态为 AI 未核对', kbTrustStatus({ origin: 'llm', verification: 'unverified', evidence: [ref] }, blocks).status === 'unverified')
  }

  {
    const raw = [{ blockId: 'b1', quote: '农民可以种植作物。' }, { blockId: 'b1', quote: '农民可以种植作物。' }]
    const r = buildKbEvidenceRefs(raw, blocks)
    check('同一来源摘录只保留一条证据', r.refs.length === 1)
    const snippets = buildKbEvidenceRefsFromBlocks(blocks, '农民', { at: 20 })
    check('描述补查依据取实体名附近原文且可验证', snippets.length === 1 && snippets[0].quote.includes('农民') && checkKbEvidenceRef(snippets[0], blocks) === 'valid')
  }

  {
    const item: any = newKnowledgeMeta('llm')
    for (let i = 0; i < 100; i++) appendKnowledgeHistory(item, { actor: 'user', action: 'verified', to: 'verified' })
    check('核对历史有界保留最近 80 条', item.history.length === 80)
    const roundtrip = knowledgeMetaOf(JSON.parse(JSON.stringify(item)))
    check('规范化后可无损保存/恢复元数据', roundtrip.origin === 'llm' && roundtrip.history.length === 80)
  }

  {
    const hit = locateKbQuote('abc', 'a')
    check('过短摘录不接受', hit === null)
    const versioned = { ...block, contentHash: kbBlockVersion(block) }
    check('blockHash 使用切片版本', versioned.contentHash === block.contentHash)
  }

  return cases
}
