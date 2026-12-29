import {
  addCustomWikiPage,
  appendWikiLog,
  copyKbWikiState,
  exportKbWikiState,
  getCustomWikiPages,
  getGeneratedWikiPages,
  getWikiOverride,
  getWikiRules,
  importKbWikiState,
  kbWikiLogs,
  recordGeneratedWikiPages,
  saveWikiRevision,
  saveWikiRules,
} from './kbWiki'
import type { KbWikiPage } from '@/shared/kbWiki'

export interface KbWikiStoreCase {
  name: string
  ok: boolean
  detail?: string
}

export function runKbWikiStoreSelfTest(): KbWikiStoreCase[] {
  const cases: KbWikiStoreCase[] = []
  const add = (name: string, ok: boolean, detail?: string) => cases.push({ name, ok, ...(detail ? { detail } : {}) })
  const keyA = 'selftest://wiki-store-a'
  const keyB = 'selftest://wiki-store-b'
  const keyC = 'selftest://wiki-store-c'

  saveWikiRules(keyA, '规则 A：只引用原文')
  saveWikiRevision(keyA, 'entity:e1', '人工正文 [1]', 'hash-1', '手动修订', '自动正文', 'manual')
  const customPage: KbWikiPage = {
    id: 'qa:1',
    kind: 'qa',
    title: '问答沉淀',
    subtitle: '来自问答',
    body: '问答沉淀正文 [1]',
    citations: [{ blockId: 'b1', file: 'a.md', quote: '原文' }],
    sourceHash: 'qa-hash',
  }
  addCustomWikiPage(keyA, customPage)
  recordGeneratedWikiPages(keyA, [{
    id: 'entity:e1',
    kind: 'entity',
    title: '实体',
    subtitle: '',
    body: '完整自动正文',
    citations: [],
    sourceHash: 'hash-1',
  }])
  appendWikiLog(keyA, { action: 'manual', pageId: 'entity:e1', pageTitle: '实体', detail: '测试修订记录' })

  const exported = exportKbWikiState(keyA)
  add(
    '导出 Wiki 状态包含规则、修订、问答沉淀、日志和生成哈希',
    exported.version === 1
      && exported.rules?.text === '规则 A：只引用原文'
      && exported.overrides['entity:e1']?.content === '人工正文 [1]'
      && exported.customPages.some((page) => page.id === 'qa:1')
      && exported.generated['entity:e1']?.sourceHash === 'hash-1'
      && exported.logs.some((entry) => entry.detail === '测试修订记录'),
  )
  add(
    '导出的生成缓存只保存哈希与时间，不重复保存自动页正文',
    !('body' in (exported.generated['entity:e1'] as any)),
  )

  const imported = importKbWikiState(keyB, JSON.parse(JSON.stringify(exported)))
  add(
    '导入 .kb Wiki 状态可恢复规则、修订、问答沉淀、生成哈希和日志',
    imported
      && getWikiRules(keyB).text === '规则 A：只引用原文'
      && getWikiOverride(keyB, 'entity:e1')?.content === '人工正文 [1]'
      && getCustomWikiPages(keyB).some((page) => page.id === 'qa:1')
      && getGeneratedWikiPages(keyB)['entity:e1']?.sourceHash === 'hash-1'
      && (kbWikiLogs[keyB] || []).some((entry) => entry.detail === '测试修订记录'),
  )

  const stale = JSON.parse(JSON.stringify(exported))
  stale.overrides['entity:e1'].content = '旧内容'
  stale.overrides['entity:e1'].updatedAt = 1
  stale.rules.text = '旧规则'
  stale.rules.updatedAt = 1
  importKbWikiState(keyB, stale)
  add(
    '合并导入不会用较旧的 .kb 状态覆盖较新的本机修订和规则',
    getWikiOverride(keyB, 'entity:e1')?.content === '人工正文 [1]'
      && getWikiRules(keyB).text === '规则 A：只引用原文',
  )

  const newer = JSON.parse(JSON.stringify(exported))
  newer.overrides['entity:e1'].content = '更新的内容'
  newer.overrides['entity:e1'].updatedAt = Date.now() + 100000
  newer.rules.text = '更新的规则'
  newer.rules.updatedAt = Date.now() + 100000
  importKbWikiState(keyB, newer)
  add(
    '合并导入会采用较新的 .kb 修订和规则',
    getWikiOverride(keyB, 'entity:e1')?.content === '更新的内容'
      && getWikiRules(keyB).text === '更新的规则',
  )

  copyKbWikiState(keyB, keyC)
  add(
    '保存为新版本时 Wiki 状态完整复制到目标 key',
    getWikiOverride(keyC, 'entity:e1')?.content === '更新的内容'
      && getWikiRules(keyC).text === '更新的规则'
      && getCustomWikiPages(keyC).some((page) => page.id === 'qa:1')
      && getGeneratedWikiPages(keyC)['entity:e1']?.sourceHash === 'hash-1',
  )
  add('不支持的 Wiki 状态版本不会导入', importKbWikiState('selftest://wiki-store-invalid', { version: 2 }) === false)

  return cases
}
