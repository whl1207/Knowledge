/**
 * chatSearch.selftest.ts — 当前会话搜索纯逻辑自测
 *
 * 用法：`node scripts/run-selftests.mjs chatSearch`
 */

import {
  buildChatSearchDocuments,
  extractChatSearchText,
  normalizeChatSearchText,
  searchChatDocuments,
  searchChatMessages,
  splitChatSearchHighlight,
  splitChatThinkText,
  type ChatSearchMessageLike,
} from './chatSearch'

export interface ChatSearchCase {
  name: string
  ok: boolean
  detail?: string
}

export function runChatSearchSelfTest(): ChatSearchCase[] {
  const cases: ChatSearchCase[] = []
  const add = (name: string, ok: boolean, detail = '') => cases.push({ name, ok, detail })

  // 1. 文本归一化
  add('归一化：换行与连续空白合并', normalizeChatSearchText('  a\r\n\t b   c  ') === 'a b c')
  add('归一化：零宽字符丢弃', normalizeChatSearchText('a\u200Bb\uFEFFc') === 'abc')
  add('归一化：非字符串安全转换', normalizeChatSearchText(null) === '' && normalizeChatSearchText(123) === '123')

  // 2. think 拆分（与主界面的 renderedContent 同语义）
  {
    const closed = splitChatThinkText('开头<think>思考内容</think>正文')
    add('think：闭合标签剥离，正文保留', closed.content === '开头正文' && closed.reasoning === '思考内容')
    const stream = splitChatThinkText('正文<think>还在思考')
    add('think：流式未闭合时后半段归思考', stream.content === '正文' && stream.reasoning === '还在思考')
    const malformed = splitChatThinkText('只有收尾的思考</think>实际正文')
    add('think：畸形只有 </think> 时前面归思考', malformed.content === '实际正文' && malformed.reasoning === '只有收尾的思考')
  }

  // 3. 消息正文提取
  {
    const keep = extractChatSearchText({
      role: 'user',
      content: '请帮我找一下季度报告',
      fileAttachments: [{ name: '季度报告.pdf' }, { name: '  ' }],
    })
    add('提取：用户正文 + 附件名', keep.includes('请帮我找一下季度报告') && keep.includes('季度报告.pdf'))
    add('提取：空白附件名忽略', !keep.includes('  '))

    const assistant = extractChatSearchText({
      role: 'assistant',
      content: '可见结论<think>隐藏的推理词</think>',
      executionUnits: [
        { stepType: 'content', result: '中间说明' },
        { stepType: 'reasoning', result: '思考步骤词' },
        { stepType: 'tool', result: '工具输出词', args: { path: 'toolArgs词' } },
      ],
    })
    add('提取：最终正文 + content 步骤', assistant.includes('可见结论') && assistant.includes('中间说明'))
    add('提取：思考段不进正文搜索', !assistant.includes('隐藏的推理词'))
    add('提取：折叠的思考 / 工具步骤不搜', !assistant.includes('思考步骤词') && !assistant.includes('工具输出词') && !assistant.includes('toolArgs词'))
    add('提取：无内容的系统提示不产生文档', buildChatSearchDocuments([{ role: 'system', content: '   ' }]).length === 0)
  }

  // 4. 文档下标 / 多条消息 / 丢失消息空位
  {
    const docs = buildChatSearchDocuments([
      { role: 'user', content: '第一条 alpha', timestamp: 1000 },
      { role: 'assistant', content: '   ' },
      { role: 'assistant', content: '第三条 gamma', timestamp: 3000 },
    ])
    add('文档：保持原始消息下标（跳过空消息）', docs.length === 2 && docs[1]?.messageIndex === 2, JSON.stringify(docs.map((d) => d.messageIndex)))
    add('文档：role / timestamp 保留', docs[0]?.role === 'user' && docs[1]?.role === 'assistant' && docs[1]?.timestamp === 3000)
  }

  // 5. 搜索匹配
  {
    const messages: ChatSearchMessageLike[] = [
      { role: 'user', content: '请分析 Alpha 指标\n然后汇总', timestamp: 100 },
      { role: 'assistant', content: 'alpha 出现一次，后面 ALPHA 再出现', timestamp: 200 },
      { role: 'assistant', content: '无关内容', timestamp: 300 },
    ]
    const hits = searchChatMessages(messages, 'alpha')
    add('搜索：大小写不敏感，只返回命中的消息', hits.length === 2 && hits[0]?.messageIndex === 0 && hits[1]?.messageIndex === 1)
    add('搜索：保留 role / timestamp', hits[0]?.role === 'user' && hits[0]?.timestamp === 100)
    add('搜索：多条关键词按当前 messages 顺序排列', hits[0]!.messageIndex < hits[1]!.messageIndex)
    add('搜索：统计一条消息里的命中次数', hits[1]?.matchCount === 2, String(hits[1]?.matchCount))
    add('搜索：片段包含命中内容并高亮上下文', hits[1]?.snippet.includes('alpha 出现一次') === true, hits[1]?.snippet)

    const across = searchChatMessages([{ role: 'user', content: '请分析 Alpha 指标\n然后汇总' }], 'alpha 指标')
    add('搜索：跨换行 / 多空格也能搜到', across.length === 1, JSON.stringify(across))

    add('搜索：空关键词 / 纯空白返回空', searchChatMessages(messages, '   ').length === 0)
    add('搜索：无匹配返回空', searchChatMessages(messages, '不存在词').length === 0)
    add('搜索：无文档安全返回空', searchChatDocuments(null, 'x').length === 0)
  }

  // 6. 命中片段高亮切分（安全渲染、不拼 HTML）
  {
    const parts = splitChatSearchHighlight('前面 Alpha 后面 alpha 结尾', 'alpha')
    add('高亮：两次命中切成三段文本 + 两个匹配', parts.filter((p) => p.match).length === 2 && parts.filter((p) => !p.match).length === 3, JSON.stringify(parts))
    add('高亮：保留原始大小写', parts.filter((p) => p.match).map((p) => p.text).join(',') === 'Alpha,alpha')
    add('高亮：空关键词原样返回', JSON.stringify(splitChatSearchHighlight('abc', ' ')) === JSON.stringify([{ text: 'abc', match: false }]))
  }

  // 7. 搜索结果的正文命中不包含被剥离的 think 内容
  {
    const hits = searchChatMessages([{ role: 'assistant', content: '答案<think>隐藏词</think>' }], '隐藏词')
    add('搜索：只在 think 中出现的词不命中', hits.length === 0)
  }

  return cases
}

/** 打印自测结果并返回是否全通过 */
export function logChatSearchSelfTest(): boolean {
  const cases = runChatSearchSelfTest()
  const failed = cases.filter((c) => !c.ok)
  // eslint-disable-next-line no-console
  console.table(cases.map((c) => ({ 用例: c.name, 结果: c.ok ? '通过' : '失败', 备注: c.detail ?? '' })))
  // eslint-disable-next-line no-console
  console.log(`[chatSearch] ${cases.length - failed.length}/${cases.length} 通过`)
  return failed.length === 0
}
