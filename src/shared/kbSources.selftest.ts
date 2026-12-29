import {
  normalizeUrlSourceList,
  sourceFreshness,
  sourceHealthOf,
} from './kbSources'
import { appendKbFileRevision, type KbFileRecord } from './kbFileManager'
import { generateKbWikiPages, lintKbWikiPages, validateKbWikiGeneratedText } from './kbWiki'

export interface KbSourcesCase { name: string; ok: boolean; detail?: string }

export async function runKbSourcesSelfTest(): Promise<KbSourcesCase[]> {
  const cases: KbSourcesCase[] = []
  const add = (name: string, ok: boolean, detail?: string) => cases.push({ name, ok, ...(detail ? { detail } : {}) })
  const hour = 3600_000
  const now = Date.now()

  add('来源新鲜度 24 小时内为 fresh', sourceFreshness(now - 23 * hour, now) === 'fresh')
  add('来源 24–72 小时为 stale', sourceFreshness(now - 25 * hour, now) === 'stale')
  add('来源超过 72 小时为 severe', sourceFreshness(now - 73 * hour, now) === 'severe')
  add('从未同步为 unknown', sourceFreshness(0, now) === 'unknown')

  const health = sourceHealthOf({ lastSyncAt: now, fileCount: 2, blockCount: 10, embeddedCount: 7 }, now)
  add('来源健康度计算向量覆盖率', health.coverage === 70 && health.freshness === 'fresh' && health.ageHours === 0)

  const list = normalizeUrlSourceList([
    { id: 'a', url: 'https://a.example', title: 'A', workspace: 'D:/kb', syncState: 'ok', lastSyncAt: 1 },
    { id: 'a', url: 'https://dup.example' },
    { url: 'https://missing-id.example' },
    { id: 'b', url: 'https://b.example', syncState: 'bad' },
  ])
  add('来源列表去重并净化非法状态', list.length === 2 && list[0].title === 'A' && list[1].syncState === 'idle')

  let rec: KbFileRecord = {}
  for (let i = 0; i < 12; i++) {
    rec = { ...rec, revisions: appendKbFileRevision(rec, { id: `r${i}`, at: i, content: `content-${i}`, reason: 'test' }) }
  }
  add('文档修订最多保留 8 份且最新在前', rec.revisions?.length === 8 && rec.revisions?.[0]?.id === 'r11')

  const pages = generateKbWikiPages({
    kbName: '测试库',
    blocks: [
      { id: 'b1', filePath: 'D:/kb/a.md', A: '因子分析用于降维和寻找潜在变量。' },
      { id: 'b2', filePath: 'D:/kb/b.md', A: '主成分分析是常见的降维方法。' },
    ],
    entities: [
      { id: 'e1', name: '因子分析', type: '方法', description: '一种统计降维方法', associatedBlocks: ['b1'] },
      { id: 'e2', name: '主成分分析', type: '方法', description: '降维方法', associatedBlocks: ['b2'] },
    ],
    relations: [{ source: 'e1', target: 'e2', type: '相关', description: '同属降维方法' }],
    reports: [{ communityId: 1, title: '降维方法', summary: '比较两类降维方法', findings: [{ summary: '适用场景', explanation: '按变量解释性选择' }] }],
    communityMembers: { 1: ['e1', 'e2'] },
  })
  const entityPage = pages.find((p) => p.id === 'entity:e1')
  const communityPage = pages.find((p) => p.id === 'community:1')
  add('Wiki 只生成实体与社区页面，不再生成总览索引', !pages.some((p) => p.id === 'overview') && !!entityPage && !!communityPage)
  add('实体 Wiki 页包含切片引用与原文', entityPage?.citations.length === 1 && entityPage.citations[0].blockId === 'b1' && entityPage.body.includes('引用切片'))
  add('关系与社区报告进入 Wiki 内容', entityPage?.body.includes('主成分分析') === true && communityPage?.body.includes('适用场景') === true)
  add('Wiki 页面带来源哈希用于判断过期', !!entityPage?.sourceHash && entityPage.sourceHash !== communityPage?.sourceHash)
  add('Wiki 页面关系可用于生成关系图', entityPage?.links?.includes('entity:e2') === true && communityPage?.links?.includes('entity:e1') === true)
  add('自动生成的完整 Wiki 通过机械体检', lintKbWikiPages(pages).length === 0)
  const lintBad = lintKbWikiPages([
    ...pages,
    { id: 'broken', kind: 'qa', title: '坏页面', subtitle: '', body: 'x', citations: [], links: ['entity:missing'], sourceHash: 'x' },
  ]).map((issue) => issue.code)
  add('Wiki 体检能发现断链和无引用', lintBad.includes('broken-link') && lintBad.includes('no-citation'))
  add('LLM 正文带有效 [n] 引用才允许保存', validateKbWikiGeneratedText('因子分析用于降维 [1]。', 2).ok === true)
  add('LLM 正文没有引用会被拒绝', validateKbWikiGeneratedText('因子分析用于降维。', 2).ok === false)
  add('LLM 正文引用不存在的材料编号会被拒绝', validateKbWikiGeneratedText('因子分析用于降维 [3]。', 2).unknown.includes(3))

  const markdownPages = generateKbWikiPages({
    kbName: '运筹学',
    blocks: [{
      id: 'b9',
      filePath: 'D:/kb/00 知识库总览与索引.md',
      A: [
        '---',
        'title: 运筹学课程知识库',
        'chapter: 0',
        '---',
        '# 运筹学课程知识库 · 总览与索引',
        '',
        '> 章节：第00章 课程总览 ｜ 知识类型：概念',
        '',
        '## 一、知识库概况',
        '',
        '| 项目 | 说明 |',
        '|---|---|',
        '| 覆盖范围 | 运筹学课程十二章，共 60 个知识点文件 |',
      ].join('\n'),
    }],
    entities: [{ id: 'e9', name: '运筹学', type: '课程', description: '课程知识库', associatedBlocks: ['b9'] }],
    relations: [],
    reports: [],
  })
  const markdownQuote = markdownPages.find((p) => p.id === 'entity:e9')?.citations[0]?.quote || ''
  add('引用保留 Markdown 标题/引用块/表格换行', markdownQuote.includes('\n## 一、知识库概况') && markdownQuote.includes('\n> 章节：') && markdownQuote.includes('| 项目 | 说明 |'))
  add('引用移除 YAML frontmatter', !markdownQuote.includes('title: 运筹学课程知识库') && markdownQuote.startsWith('# 运筹学课程知识库'))

  const fallbackPages = generateKbWikiPages({
    kbName: '引用回退',
    blocks: [
      { id: 'n1', filePath: 'D:/kb/a.md', A: '因子分析用于降维和寻找潜在变量。' },
      { id: 'n2', filePath: 'D:/kb/b.md', A: '主成分分析是常见的降维方法。' },
    ],
    entities: [
      {
        id: 'e-evidence',
        name: '因子分析',
        type: '方法',
        associatedBlocks: ['missing-block'],
        associatedFiles: ['D:/kb/a.md'],
        evidence: [{ blockId: 'old-block', filePath: 'D:/kb/a.md', quote: '因子分析用于降维和寻找潜在变量。' }],
      },
      {
        id: 'e-file',
        name: '主成分分析',
        type: '方法',
        associatedFiles: ['D:/kb/b.md'],
      },
    ],
    relations: [],
    reports: [],
  })
  const evidencePage = fallbackPages.find((p) => p.id === 'entity:e-evidence')
  const filePage = fallbackPages.find((p) => p.id === 'entity:e-file')
  add(
    '切片编号变化后实体仍保留文件证据引用',
    evidencePage?.citations[0]?.blockId === 'old-block'
      && evidencePage.citations[0].filePath === 'D:/kb/a.md'
      && evidencePage.citations[0].quote.includes('因子分析'),
  )
  add(
    '实体没有关联切片时按关联文件回查原文',
    filePage?.citations.length === 1
      && filePage.citations[0].blockId === 'n2'
      && filePage.citations[0].file === 'b.md',
  )
  add(
    '按文件回查的实体页通过无引用体检',
    !lintKbWikiPages(fallbackPages).some((issue) => issue.code === 'no-citation'),
  )

  const localizedInput = {
    kbName: '关系语言',
    blocks: [{ id: 'l1', filePath: 'D:/kb/ops.md', A: '运筹学包含线性规划，线性规划使用单纯形法。' }],
    entities: [
      { id: 'le1', name: '运筹学', type: '学科', associatedBlocks: ['l1'] },
      { id: 'le2', name: '线性规划', type: '方法', associatedBlocks: ['l1'] },
    ],
    reports: [],
  }
  const localizedZh = generateKbWikiPages({
    ...localizedInput,
    relations: [{ source: 'le1', target: 'le2', type: 'part_of', description: '线性规划是运筹学的一部分' }],
    zh: true,
  }).find((p) => p.id === 'entity:le1')
  const localizedEn = generateKbWikiPages({
    ...localizedInput,
    relations: [{ source: 'le1', target: 'le2', type: 'part_of', description: '线性规划是运筹学的一部分' }],
    zh: false,
  }).find((p) => p.id === 'entity:le1')
  add(
    'Wiki 关系类型按系统语言显示而不暴露内部 code',
    localizedZh?.body.includes('**组成部分**') === true
      && localizedZh.body.includes('**part_of**') === false
      && localizedEn?.body.includes('**part of**') === true
      && localizedEn.body.includes('**part_of**') === false,
  )

  return cases
}
