import {
  attachVisualizationsToChat,
  buildVisualizationContentSegments,
  findExternalVisualizationAssets,
  foldVisualizations,
  stripVisualizationMarkers,
  utf8ByteLength,
  visualizationArgsForUi,
  visualizationMarker,
  VISUALIZATION_MESSAGE_TYPE,
  VISUALIZE_HINT,
} from './visualization'
import { buildStandaloneVisualizationDocument, buildVisualizationDocument, visualizationCsp } from './visualizationDocument'
import { VisualizationSlotPool } from './visualizationSlots'
import { parseToolArgsSnapshot } from './toolArgs'
import {
  planVisualizationCapture,
  sanitizeVisualizationExportName,
  visualizationExportFileName,
} from './visualizationExport'

export interface VisualizationSelfTestCase {
  name: string
  ok: boolean
  detail?: string
}

export function runVisualizationSelfTest(): VisualizationSelfTestCase[] {
  const cases: VisualizationSelfTestCase[] = []
  const add = (name: string, ok: boolean, detail?: string) => cases.push({ name, ok, ...(detail ? { detail } : {}) })
  const base = {
    seq: 1,
    ts: 100,
    sessionId: 'agent-1',
    type: 'visualization/write',
    id: 'viz-1',
    title: '销售仪表盘',
    mode: 'wide',
    revision: 1,
    chunk: '<div>a',
    done: false,
    bytes: 6,
    turn: 1,
    step: 2,
  }
  const chunked = [
    base,
    { ...base, seq: 2, ts: 101, chunk: 'b</div>', done: true, bytes: 12, step: 3 },
  ]
  const folded = foldVisualizations(chunked, { includeHtml: true })
  add('同一 revision 分块按 seq 拼接，done 取最后状态',
    folded.length === 1
      && folded[0].html === '<div>ab</div>'
      && folded[0].done === true
      && folded[0].bytes === utf8ByteLength('<div>ab</div>')
      && folded[0].updatedSeq === 2
      && folded[0].turn === 1)
  add('可视化提示明确要求不要在展示后逐条复述内容，只保留 marker',
    VISUALIZE_HINT.includes('不要再用文字逐条复述或总结')
      && VISUALIZE_HINT.includes('最终回复只需保留 marker'))

  const replaced = foldVisualizations([
    ...chunked,
    { ...base, seq: 3, ts: 102, revision: 2, chunk: 'new</div>', done: true, bytes: 8 },
  ], { includeHtml: true })
  add('revision 递增表示整份替换，startedSeq 保持稳定',
    replaced.length === 1
      && replaced[0].html === 'new</div>'
      && replaced[0].revision === 2
      && replaced[0].startedSeq === 1
      && replaced[0].updatedSeq === 3)

  add('会话隔离：同一 id 在两个会话里互不覆盖', (() => {
    const other = { ...base, seq: 4, sessionId: 'agent-2', chunk: 'other', done: true, bytes: 5 }
    const list = foldVisualizations([base, other], { includeHtml: true })
    return list.length === 2 && list.find((x) => x.sessionId === 'agent-2')?.html === 'other'
  })())

  const chat = attachVisualizationsToChat({
    id: 'chat-1',
    messages: [
      { role: 'user', content: '画图' },
      { role: 'assistant', content: '完成', agentViewId: 'agent-1', agentTurn: 1 },
    ],
  }, chunked)
  const attached = chat.messages[1].visualizations?.[0]
  add('日志元数据挂到对应 turn 的助手消息，且不把 HTML 塞进聊天消息',
    attached?.id === 'viz-1'
      && attached?.done === true
      && attached?.title === '销售仪表盘'
      && !Object.prototype.hasOwnProperty.call(attached || {}, 'html'))

  const orphan = attachVisualizationsToChat({
    id: 'chat-2',
    messages: [{ role: 'assistant', content: '旧回答', agentViewId: 'other-agent', agentTurn: 9 }],
  }, chunked)
  add('日志有产物但找不到归属消息时不会伪造消息（避免删除回答后图表复活）',
    orphan.messages.length === 1
      && !orphan.messages[0].visualizations)

  const laterTurn = attachVisualizationsToChat({
    id: 'chat-3',
    messages: [{ role: 'assistant', content: '下一轮', agentViewId: 'agent-1', agentTurn: 2 }],
  }, chunked)
  add('同一会话删掉旧轮次后，不能把旧图表挂到后续 turn 上',
    laterTurn.messages.length === 1 && !laterTurn.messages[0].visualizations)

  const uiArgs = visualizationArgsForUi({ title: 'x', html: '<div>large</div>', append: false }) as any
  add('聊天消息中的工具入参去掉整份 HTML，仅保留大小',
    !Object.prototype.hasOwnProperty.call(uiArgs, 'html')
      && uiArgs.htmlOmitted === true
      && uiArgs.htmlChars === '<div>large</div>'.length
      && uiArgs.title === 'x')

  const streamingArgs = visualizationArgsForUi(`{"title":"天气","mode":"default","html":"<div>${'x'.repeat(600)}`) as any
  add('流式 visualize 参数给出实时 HTML 字数，而不是截断后的固定长度',
    streamingArgs.__streaming === true
      && streamingArgs.title === '天气'
      && streamingArgs.htmlChars === 605
      && streamingArgs.htmlBytes > 600)

  const snapshotArgs = visualizationArgsForUi(parseToolArgsSnapshot('{"title":"一次返回","html":"<div>abc</div>"}')) as any
  add('首个参数事件已是完整 JSON 时也立即给出 HTML 字数（修复流式一直 0 字）',
    parseToolArgsSnapshot('{"title":"x"') === '{"title":"x"'
      && snapshotArgs.htmlOmitted === true
      && snapshotArgs.htmlChars === '<div>abc</div>'.length)

  const vizMeta = folded.map((item) => {
    const { html: _html, ...meta } = item
    return meta
  })
  const marked = buildVisualizationContentSegments(
    `第一段\n\n${visualizationMarker('viz-1')}\n\n第二段`,
    vizMeta,
  )
  add('正文中的位置 marker 把图表插在标记所在处',
    marked.length === 3
      && marked[0].kind === 'markdown'
      && marked[1].kind === 'visualization'
      && marked[1].visualization.id === 'viz-1'
      && marked[2].kind === 'markdown')

  const unmarked = buildVisualizationContentSegments('只有文字，没有位置标记', vizMeta)
  add('没有位置 marker 时，图表放在回答开头而不是末尾',
    unmarked.length === 2
      && unmarked[0].kind === 'visualization'
      && unmarked[1].kind === 'markdown')

  const fenced = buildVisualizationContentSegments('```\n' + visualizationMarker('viz-1') + '\n```', vizMeta)
  add('代码围栏中的 marker 不触发内联渲染，仍作为代码保留',
    fenced[0].kind === 'visualization'
      && fenced[1].kind === 'markdown'
      && String(fenced[1].content).includes('[[visualize:viz-1]]'))

  const duplicate = buildVisualizationContentSegments(
    `${visualizationMarker('viz-1')}\n重复\n${visualizationMarker('viz-1')}`,
    vizMeta,
  )
  add('同一图表被 marker 引用多次时只渲染一次',
    duplicate.filter((seg) => seg.kind === 'visualization').length === 1)
  add('未知 marker 不会作为文本暴露',
    stripVisualizationMarkers('前[[visualize:missing]]后') === '前后')

  const doc = buildVisualizationDocument({
    fragment: '<div id="chart">demo</div>',
    title: 'demo',
    theme: { bg: '#111', surface: '#222', fg: '#eee', muted: '#999', border: '#444', accent: '#4af', radius: '8px' },
    token: 'tok-1',
    zh: true,
  })
  add('渲染文档包含 CSP、主题变量与首帧/高度/错误回传脚本',
    doc.includes('Content-Security-Policy')
      && doc.includes('--aikm-accent: #4af')
      && doc.includes(`type:${JSON.stringify(VISUALIZATION_MESSAGE_TYPE)}`)
      && doc.includes("post('boot'")
      && doc.includes("post('painted'")
      && doc.includes("post('size'")
      && doc.includes("post('error'")
      && doc.includes('<div id="chart">demo</div>')
      && !visualizationCsp().includes('https://')
      && visualizationCsp().includes("connect-src 'none'"))
  add('高度回传量 body 的自然内容高度，不再把 iframe 视口高度当内容（避免卡片只增不减留白）',
    doc.includes('var h = b.scrollHeight || 0')
      && !doc.includes('Math.max(d ? d.scrollHeight : 0, b ? b.scrollHeight : 0)'))
  add('高度监听覆盖 body ResizeObserver / window resize / visualViewport',
    doc.includes('new ResizeObserver(schedule).observe(b)')
      && doc.includes("window.addEventListener('resize', schedule)")
      && doc.includes("window.visualViewport.addEventListener('resize', schedule)"))
  add('外部 CDN/脚本资源会被识别并阻止（触发明确错误，而不是 Chart is not defined）',
    findExternalVisualizationAssets('<script src="https://cdn.jsdelivr.net/npm/chart.js"></script>').length === 1
      && findExternalVisualizationAssets('<img src="data:image/png;base64,AAAA">').length === 0
      && findExternalVisualizationAssets('<a href="https://example.com">link</a>').length === 0)
  add('完整文档的运行时也注入在 head 内，避免被页面脚本吞掉',
    buildVisualizationDocument({
      fragment: '<!doctype html><html><head><title>x</title></head><body><p>x</p></body></html>',
      title: 'x',
      theme: { bg: '#fff', surface: '#eee', fg: '#111', muted: '#777', border: '#ccc', accent: '#00f', radius: '4px' },
      token: 't',
      zh: false,
    }).includes("post('boot'"))
  const standalone = buildStandaloneVisualizationDocument({
    fragment: '<div id="export">x</div>',
    title: '导出测试',
    theme: { bg: '#111', surface: '#222', fg: '#eee', muted: '#999', border: '#444', accent: '#4af', radius: '8px' },
    zh: true,
  })
  add('独立导出 HTML 保留主题变量，但无 CSP/高度回传运行时、可正常滚动',
    standalone.includes('<!doctype html>')
      && standalone.includes('--aikm-accent: #4af')
      && standalone.includes('overflow: auto')
      && !standalone.includes('Content-Security-Policy')
      && !standalone.includes('parent.postMessage')
      && standalone.includes('<div id="export">x</div>'))
  const emojiDoc = buildVisualizationDocument({
    fragment: '<div id="emoji">📊 ✅</div>',
    title: 'emoji',
    theme: { bg: '#111', surface: '#222', fg: '#eee', muted: '#999', border: '#444', accent: '#4af', radius: '8px' },
    token: 'tok-emoji',
    zh: true,
    emojiStyleHref: 'file:///opt/AI-KM/fonts/noto-color-emoji/emoji.css',
    emojiStyleSource: 'file:',
  })
  add('可视化 iframe 可加载宿主内置 Emoji 字体样式，且只放行本地来源',
    emojiDoc.includes('<link rel="stylesheet" href="file:///opt/AI-KM/fonts/noto-color-emoji/emoji.css">')
      && emojiDoc.includes("style-src 'unsafe-inline' file:")
      && emojiDoc.includes('font-src data: file:')
      && emojiDoc.includes('Noto Color Emoji')
      && !emojiDoc.includes('https://'))
  const styledEmojiDoc = buildVisualizationDocument({
    fragment: '<style>.card{font-family:Arial, sans-serif;color:red}</style><div class="card" style="font-family:Tahoma">📊</div><svg><text font-family="Verdana">✅</text></svg>',
    title: 'emoji-style',
    theme: { bg: '#111', surface: '#222', fg: '#eee', muted: '#999', border: '#444', accent: '#4af', radius: '8px' },
    token: 'tok-emoji-style',
    emojiStyleHref: 'file:///opt/AI-KM/fonts/noto-color-emoji/emoji.css',
    emojiStyleSource: 'file:',
  })
  add('模型 HTML 自带的 font-family（style 块 / 内联样式 / SVG 属性）也会追加 Emoji 回退',
    styledEmojiDoc.includes("font-family: Arial, sans-serif, 'Noto Color Emoji'")
      && styledEmojiDoc.includes("font-family: Tahoma, 'Noto Color Emoji'")
      && styledEmojiDoc.includes('font-family="Verdana, \'Noto Color Emoji\'"'))

  add('可视化 iframe 运行时上报右键坐标，独立导出 HTML 不携带宿主菜单脚本',
    doc.includes("post('contextmenu'")
      && doc.includes("addEventListener('contextmenu'")
      && !standalone.includes("post('contextmenu'"))

  const normalPlan = planVisualizationCapture(760, 1200)
  add('导出图片：常规尺寸使用 2x 且不截断',
    normalPlan.width === 760 && normalPlan.height === 1200 && normalPlan.scale === 2 && !normalPlan.truncated)
  const tallPlan = planVisualizationCapture(760, 45000)
  add('导出图片：超过 30000px 高度会截断并自动降低倍率',
    tallPlan.width === 760
      && tallPlan.height === 30000
      && tallPlan.truncated
      && tallPlan.scale >= 1
      && tallPlan.scale <= 2
      && Math.round(tallPlan.height * tallPlan.scale) <= 32000
      && Math.round(tallPlan.width * tallPlan.scale) * Math.round(tallPlan.height * tallPlan.scale) <= 40_000_000)
  const narrowPlan = planVisualizationCapture(100, 0)
  add('导出图片：宽度夹取到 320px，无内容高度时返回 0',
    narrowPlan.width === 320 && narrowPlan.height === 0 && narrowPlan.scale === 1)
  add('导出文件名过滤非法字符并规避 Windows 保留名',
    visualizationExportFileName('销售/仪表盘: 2026', 'png') === '销售_仪表盘__2026.png'
      && visualizationExportFileName('', 'html') === 'visualization.html'
      && sanitizeVisualizationExportName('CON', 'x') === '_CON'
      && !/[\\/:*?"<>|]/.test(visualizationExportFileName('a\\b/c:d*e?f"g<h>i|j', 'html')))

  const pool = new VisualizationSlotPool(2)
  const first = pool.tryAcquire()
  const second = pool.tryAcquire()
  const blocked = pool.tryAcquire()
  first?.release()
  const third = pool.tryAcquire()
  add('渲染槽位限制并发，释放后可重新占用',
    !!first && !!second && blocked === null && !!third && pool.activeCount === 2)
  third?.release()
  second?.release()

  return cases
}
