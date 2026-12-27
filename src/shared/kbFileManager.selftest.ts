import {
  appendKbFileHistory, classifyKbFileRole, computeKbFileHealth, dismissConversionChange, kbBytesHash, kbFileKey, kbFileStem, kbPathInsideRoot, kbTextHash,
  makeKbHistoryEvent, replaceKbPathStringsDeep, rewriteKbMarkdownLinks, textDiffStats,
} from '@/shared/kbFileManager'

export interface SelfTestCase { name: string; ok: boolean; detail?: string }

export function runKbFileManagerSelfTest(): SelfTestCase[] {
  const cases: SelfTestCase[] = []
  const check = (name: string, ok: boolean, detail?: string) => cases.push({ name, ok, ...(detail ? { detail } : {}) })

  const files = [
    { path: 'D:/KB/book.pdf', extension: '.pdf' },
    { path: 'D:/KB/book.md', extension: '.md' },
    { path: 'D:/KB/note.md', extension: '.md' },
    { path: 'D:/KB/raw.docx', extension: '.docx' },
  ]
  check('路径 key 统一斜杠与大小写', kbFileKey('D:\\KB\\book.PDF') === 'd:/kb/book.pdf')
  check('内部路径判定不会把同前缀目录误判为子路径', kbPathInsideRoot('D:/KB', 'D:/KB2/a.md') === false && kbPathInsideRoot('D:/KB', 'D:/KB/sub/a.md') === true)
  check('原文件扩展/词干提取', kbFileStem('D:/KB/book.pdf') === 'book')
  check('同名 md 且同目录自动判为转换稿', classifyKbFileRole(files[1], files) === 'converted')
  check('没有同名原件的 md 判为人工笔记', classifyKbFileRole(files[2], files) === 'note')
  check('pdf/docx 判为原始材料', classifyKbFileRole(files[0], files) === 'original' && classifyKbFileRole(files[3], files) === 'original')
  const reg: any = { [kbFileKey(files[3].path)]: { role: 'derived' }, [kbFileKey(files[2].path)]: { role: 'archive' } }
  check('显式派生/归档角色覆盖自动分类', classifyKbFileRole(files[3], files, reg) === 'derived' && classifyKbFileRole(files[2], files, reg) === 'archive')

  const base = { extension: '.md', role: 'note' as const, sliceCount: 2, embeddedCount: 2, hasSummary: true }
  check('已切片/向量/摘要 → Ready', computeKbFileHealth(base).some((x) => x.key === 'ready'))
  check('未切片与缺向量分别报告', computeKbFileHealth({ ...base, sliceCount: 0, embeddedCount: 0 }).some((x) => x.key === 'not-sliced'))
  const partial = computeKbFileHealth({ ...base, embeddedCount: 1, hasSummary: false })
  check('向量不完整 → 待处理并保留缺摘要提示', partial.some((x) => x.key === 'partial-vectors') && partial.some((x) => x.key === 'no-summary'))
  check('原始文件缺同名 md 提示转换', computeKbFileHealth({ ...base, extension: '.pdf', role: 'original', sliceCount: 0, embeddedCount: 0, convertible: true }).some((x) => x.key === 'needs-conversion'))
  check('转换稿冲突优先于普通 ready 提示', computeKbFileHealth({ ...base, record: { conversionStatus: 'conflict' } }).some((x) => x.key === 'conflict'))
  check('上次失败错误保留为 failed', computeKbFileHealth({ ...base, record: { lastError: 'PDF 解析失败' } }).some((x) => x.key === 'failed'))
  const dismissed = dismissConversionChange({ conversionStatus: 'conflict' }, 'hash-1')
  check('保留当前稿记录已忽略来源版本并回到 current', dismissed.dismissedSourceHash === 'hash-1' && dismissed.conversionStatus === 'current')

  check('二进制/文本指纹稳定且非空', kbBytesHash([1, 2, 3]) === kbBytesHash(new Uint8Array([1, 2, 3])) && kbTextHash('abc') === kbTextHash('abc') && kbTextHash('abc') !== kbTextHash('abd'))
  const d = textDiffStats('a\nb', 'a\nc\nd')
  check('差异摘要识别行数/字符与变化', d.changed && d.oldLines === 2 && d.newLines === 3 && d.newChars > d.oldChars)

  // 文件历史：最新在前、可截断，旧历史不被深拷贝替换破坏
  const e1 = makeKbHistoryEvent('imported', 'first', { at: 1000 })
  const e2 = makeKbHistoryEvent('converted', 'second', { at: 2000 })
  const hist = appendKbFileHistory({ history: [e1] }, e2, 2)
  check('历史事件最新在前并遵守条数上限', hist.length === 2 && hist[0].type === 'converted' && hist[1].type === 'imported')
  check('历史事件附带位置信息', e2.id !== e1.id && e2.at === 2000 && e2.message === 'second')
  const data: any = {
    blocks: [{ filePath: 'D:/KB/old.md', path: 'D:/KB/old.md', id: 'b1' }],
    entity: { associatedFiles: ['D:/KB/old.md'], evidence: [{ filePath: 'D:/KB/old.md' }] },
    history: [{ fromPath: 'D:/KB/old.md', toPath: 'D:/KB/new.md' }],
  }
  const mapped = replaceKbPathStringsDeep(data, [{ oldPath: 'D:/KB/old.md', newPath: 'D:/KB/new.md' }])
  check('深度路径替换更新切片/实体并保留历史字段', mapped === 4 && data.blocks[0].filePath === 'D:/KB/new.md' && data.entity.evidence[0].filePath === 'D:/KB/new.md' && data.history[0].fromPath === 'D:/KB/old.md')

  // Markdown / Wiki 内部链接重写
  const mappings = [
    { oldPath: 'D:/KB/notes/old.md', newPath: 'D:/KB/notes/new.md' },
    { oldPath: 'D:/KB/notes/old.pdf', newPath: 'D:/KB/notes/new.pdf' },
  ]
  const md = [
    '[a](old.md#sec) [b](./old.md "title") ![img](old.md)',
    '[[old]] [[old.md|别名]] [[old#H|x]] ![[old]] [[#local]] [ext](https://example.com/old.md) `[code](old.md)`',
    '[r]: old.md "ref"',
    '```',
    '[inside](old.md) [[old]]',
    '```',
    '[keep](../other.md)',
  ].join('\n')
  const rw = rewriteKbMarkdownLinks(md, mappings, 'D:/KB', 'D:/KB/notes/note.md')
  check('Markdown 相对链接保留锚点/标题并跳过外部与行内代码', rw.content.includes('[a](new.md#sec)') && rw.content.includes('[b](./new.md "title")') && rw.content.includes('![img](new.md)') && rw.content.includes('[ext](https://example.com/old.md)') && rw.content.includes('`[code](old.md)`'))
  check('Wiki 链接保留别名/锚点并优先同名 Markdown', rw.content.includes('[[new]]') && rw.content.includes('[[new.md|别名]]') && rw.content.includes('[[new#H|x]]') && rw.content.includes('![[new]]') && rw.content.includes('[[#local]]') && !rw.content.includes('[[new.pdf]]'))
  check('引用定义被修复，代码围栏保持原样', rw.content.includes('[r]: new.md "ref"') && rw.content.includes('[inside](old.md) [[old]]') && rw.content.includes('[keep](../other.md)'))
  check('链接修复计数正确', rw.count === 8, `count=${rw.count}`)

  const rel = rewriteKbMarkdownLinks('[x](../old.md)', [
    { oldPath: 'D:/KB/old.md', newPath: 'D:/KB/new name.md' },
  ], 'D:/KB', 'D:/KB/sub/note.md')
  check('跨目录相对链接按源文件位置重算，空格路径进行编码', rel.content === '[x](../new%20name.md)', rel.content)
  const spaced = rewriteKbMarkdownLinks('[y](<old file.md>)', [
    { oldPath: 'D:/KB/old file.md', newPath: 'D:/KB/new file.md' },
  ], 'D:/KB', 'D:/KB/note.md')
  check('尖括号空格链接保留尖括号与未编码形式', spaced.content === '[y](<new file.md>)', spaced.content)

  const fence2 = rewriteKbMarkdownLinks('`[[old]]` and [[old]]', mappings, 'D:/KB', 'D:/KB/notes/note.md')
  check('Wiki 行内代码不处理而正文处理', fence2.content === '`[[old]]` and [[new]]' && fence2.count === 1, fence2.content)
  const noLink = rewriteKbMarkdownLinks('no links here', mappings, 'D:/KB', 'D:/KB/notes/note.md')
  check('无匹配链接时原样返回', noLink.content === 'no links here' && noLink.count === 0)

  return cases
}
