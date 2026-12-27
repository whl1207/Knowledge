import {
  mergeSemanticChunks,
  semanticHeadingOnly,
  semanticIsDisplayMathOnly,
  semanticStartsWithHeading,
  prepareSemanticCandidates,
  groupSemanticCandidates,
  splitLongSemanticBlock,
  splitMarkdownTopLevelBlocks,
  splitStructuredMarkdown,
} from '@/shared/kbSemanticSlice'

export interface SelfTestCase { name: string; ok: boolean; detail?: string }

export function runKbSemanticSliceSelfTest(): SelfTestCase[] {
  const cases: SelfTestCase[] = []
  const check = (name: string, ok: boolean, detail?: string) => cases.push({ name, ok, ...(detail ? { detail } : {}) })

  const longPrev = '上一节正文。'.repeat(40)
  const next = '这一节讲新的主题，正文内容足够长以避免被误合并。'.repeat(3)

  // 1. 前文很长 + 短 Markdown 标题 + 后文：标题只能跟后文
  const a = prepareSemanticCandidates(`${longPrev}\n\n## 新章节\n\n${next}`, 5000)
  check('标题与前文分离并绑定后文', a.length === 2 && !a[0].includes('## 新章节') && a[1].startsWith('## 新章节') && a[1].includes(next), JSON.stringify(a.map((x) => x.slice(0, 20))))

  // 2. 连续多级标题一起跟随第一段正文
  const b = prepareSemanticCandidates(`${longPrev}\n\n# Part\n\n## Sub\n\n### 小节\n\n${next}`, 5000)
  check('连续多级标题一起绑定后文', b.length === 2 && b[1].startsWith('# Part') && b[1].includes('## Sub') && b[1].includes('### 小节') && b[1].includes(next) && !b[0].includes('# Part'))

  // 3. 编号标题 / 一、/ 第X章 / 【】/ 纯粗体标题
  for (const heading of ['1. 概述', '1.2 方法', '一、背景', '第3章 结论', '【附录】', '**重要概念**']) {
    const c = prepareSemanticCandidates(`${longPrev}\n\n${heading}\n\n${next}`, 5000)
    check(`识别标题并向后绑定：${heading}`, c.length === 2 && !c[0].includes(heading) && c[1].includes(heading) && c[1].includes(next), JSON.stringify(c.map((x) => x.slice(0, 16))))
  }

  // 4. 前一段很短：标题也不能被向前合并
  const d = prepareSemanticCandidates(`短段落。\n\n## 新标题\n\n${next}`, 5000)
  check('前段很短时标题也不并入前块', d.length === 2 && !d[0].includes('## 新标题') && d[1].startsWith('## 新标题') && d[1].includes(next))

  // 5. 普通短段落仍按原规则合并，不破坏碎片化避免
  const e = prepareSemanticCandidates('短一。\n\n短二。\n\n短三。', 5000)
  check('普通短段落仍会合并', e.length === 1 && e[0].includes('短一') && e[0].includes('短三'))

  // 6. 末尾孤立标题不粘到上一块
  const f = prepareSemanticCandidates(`${longPrev}\n\n## 末尾标题`, 5000)
  check('末尾孤立标题独立保留且不并入前块', f.length === 2 && f[1] === '## 末尾标题' && !f[0].includes('末尾标题'))

  // 7. Setext 标题识别
  const g = prepareSemanticCandidates(`${longPrev}\n\n新标题\n---\n\n${next}`, 5000)
  check('Setext 标题向后绑定', g.length === 2 && g[1].includes('新标题') && g[1].includes(next) && !g[0].includes('新标题'))

  // 8. 基础判断函数
  check('heading-only 与 startsWithHeading 判定', semanticHeadingOnly('## 标题') && semanticStartsWithHeading('## 标题\n\n正文') && !semanticHeadingOnly('## 标题\n\n正文') && !semanticStartsWithHeading('正文\n\n## 标题'))

  // 9. 超长标题+正文按句切分：标题在首块，内容不丢失
  const body = Array.from({ length: 20 }, (_, i) => `第${i + 1}句说明具体细节 Enough words。`).join('')
  const h = prepareSemanticCandidates(`## 超长章节\n\n${body}`, 100)
  check('超长段按句切且首块保留标题', h.length > 1 && h[0].startsWith('## 超长章节') && h.every((x) => x.length <= 100) && h.join('').replace(/\s/g, '').includes('第20句') && h.slice(0, -1).every((x) => x.endsWith('。')), `chunks=${h.length} max=${Math.max(...h.map((x) => x.length))}`)

  // 10. 相似度分组：低于阈值且为局部最小值处切分
  const chunks = groupSemanticCandidates(['A', 'B', 'C'], [0.1, 0.9], 0.86)
  check('低相似度主题边界切分', chunks.length === 2 && chunks[0] === 'A' && chunks[1] === 'B\n\nC', JSON.stringify(chunks))
  check('单候选不切分', JSON.stringify(groupSemanticCandidates(['only'], [], 0.86)) === JSON.stringify(['only']))
  check('空输入返回空', prepareSemanticCandidates('   \n\n  ', 500).length === 0 && groupSemanticCandidates([], [], 0.86).length === 0)

  // 11. display math 原子块：公式内部空行与代码围栏都不能被拆开
  const mathBlock = '$$\n\\begin{aligned}\na &= 1\n\nb &= 2\n\\end{aligned}\n$$'
  const parsed = splitMarkdownTopLevelBlocks(`前文。\n\n${mathBlock}\n\n后文。`)
  check('公式块内部空行不被拆段', parsed.length === 3 && parsed[1] === mathBlock && semanticIsDisplayMathOnly(parsed[1]))
  const fenced = splitMarkdownTopLevelBlocks('前文。\n\n```ts\nconst a = 1\n\nconst b = 2\n```\n\n后文。')
  check('代码围栏内部空行不被拆段', fenced.length === 3 && fenced[1].startsWith('```ts') && fenced[1].includes('const b'))
  const onlyMath = prepareSemanticCandidates('说明。\n\n$$\na = 1\n$$', 5000)
  check('说明后的公式绑定到说明，不独立成候选', onlyMath.length === 1 && onlyMath[0].includes('说明。') && onlyMath[0].includes('a = 1'))
  const mathWithLead = prepareSemanticCandidates('## 公式小节\n\n$$a = 1$$\n\n公式的解释正文。', 5000)
  check('标题后的公式继续向后绑定解释正文', mathWithLead.length === 1 && mathWithLead[0].includes('## 公式小节') && mathWithLead[0].includes('公式的解释正文'))

  // 12. 用户示例结构：表格/公式/说明文字与标题保持相邻
  const linearDoc = [
    '# 线性规划问题的提出与数学模型',
    '> 章节：第01章 线性规划与单纯形法 ｜ 知识类型：设计 ｜ 关键词：决策变量、目标函数、约束条件、建模',
    '## 学习目标',
    '1. 说出线性规划问题的三个基本要素；\n2. 把生产计划、配料等实际问题抽象为线性规划模型；\n3. 说明"线性"的两层含义。',
    '## 二、数学模型的三个要素',
    '| 要素 | 含义 | 数学形式 |\n|---|---|---|\n| 决策变量 | 需要确定的量 | 通常要求非负 |\n| 目标函数 | 要最大化或最小化的线性函数 | $\\max z = c_1x_1 + \\cdots$ |',
    '一般形式：',
    '$$\\max z = \\sum_{j=1}^{n} c_j x_j$$',
    '$$\\text{s.t.} \\quad \\begin{cases} \\sum_{j=1}^{n} a_{ij}x_j \\le b_i \\\\ x_j \\ge 0 \\end{cases}$$',
    '## 四、例题',
    '### 例题 1（生产计划）',
    '某工厂用甲、乙两种原料生产 A、B 两种产品，如何安排生产使总利润最大？',
    '**解**：设 A、B 产量分别为 $x_1, x_2$ 件，则',
    '$$\\max z = 3x_1 + 2x_2, \\quad \\text{s.t.} \\quad \\begin{cases} 2x_1 + x_2 \\le 8 \\\\ x_1 + 2x_2 \\le 10 \\end{cases}$$',
    '## 五、易错点',
    '- 方向写反；\n- 忘记非负约束；\n- 把非线性关系直接当线性处理。',
  ].join('\n\n')
  const linearCandidates = prepareSemanticCandidates(linearDoc, 4000)
  check('教材示例没有独立公式候选', linearCandidates.every((c) => !semanticIsDisplayMathOnly(c)))
  const formulaCandidate = linearCandidates.find((c) => c.includes('\\max z = \\sum')) || ''
  check('公式前的说明文字与两条公式保持在一起', formulaCandidate.includes('一般形式：') && formulaCandidate.includes('\\text{s.t.}') && formulaCandidate.includes('\\sum_{j=1}^{n}'), formulaCandidate.slice(0, 60))
  const tableCandidate = linearCandidates.find((c) => c.includes('| 决策变量 |')) || ''
  check('章节标题、表格与后续说明保持关系', tableCandidate.includes('## 二、数学模型的三个要素'), tableCandidate.slice(0, 40))
  const solveCandidate = linearCandidates.find((c) => c.includes('3x_1 + 2x_2')) || ''
  check('例题题干/解/公式不被切成独立公式块', solveCandidate.includes('**解**') && solveCandidate.includes('\\max z = 3x_1'), solveCandidate.slice(0, 50))

  // 13. 相似度分组后的最小粒度合并
  const merged = mergeSemanticChunks(['A'.repeat(50), 'B'.repeat(50), 'C'.repeat(300)], 120, 1000)
  check('过短片段向后吸收并继续合并到最小粒度', merged.length === 1 && merged[0].length === 404, `len=${merged[0]?.length}`)
  const mergeHeading = mergeSemanticChunks(['## H', '正文', 'Z'.repeat(1200)], 120, 1000)
  check('短标题与其正文合并且不突破上限吞掉下一大段', mergeHeading.length === 2 && mergeHeading[0] === '## H\n\n正文' && mergeHeading[1].length === 1200)
  const mergeLimit = mergeSemanticChunks(['A'.repeat(80), 'B'.repeat(80)], 200, 100)
  check('最小粒度合并不突破最大字符数', mergeLimit.length === 2)

  // 14. 结构策略：标题/公式/表格打包且遵守上限
  const structured = splitStructuredMarkdown(linearDoc, 500)
  check('结构策略遵守单切片上限', structured.length > 1 && structured.every((c) => c.length <= 500), `chunks=${structured.length} max=${Math.max(...structured.map((c) => c.length))}`)
  check('结构策略保留公式且不产生纯公式片段', structured.every((c) => !semanticIsDisplayMathOnly(c)) && structured.join('\n').includes('\\max z = 3x_1') && structured.join('\n').includes('\\max z = \\sum'))
  check('结构策略保留所有标题与正文', structured.join('\n').includes('# 线性规划问题的提出与数学模型') && structured.join('\n').includes('## 五、易错点') && structured.join('\n').includes('方向写反'))

  // 15. 超长块重切不丢公式、不把公式切成孤立片段
  const longText = prepareSemanticCandidates(linearDoc, 4000).join('\n\n')
  const splitLong = splitLongSemanticBlock(longText, 500)
  check('超长块重切仍保留公式与说明的相邻关系', splitLong.length > 1 && splitLong.every((c) => c.length <= 500) && splitLong.some((c) => c.includes('一般形式：') && c.includes('\\max z = \\sum')) && splitLong.some((c) => c.includes('**解**') && c.includes('3x_1 + 2x_2')))

  // 16. 最坏情况：每两个候选都是低相似度主题边界，粒度收敛后也不能留下公式碎片
  const worstGroups = groupSemanticCandidates(linearCandidates, linearCandidates.slice(1).map(() => 0.1), 0.86)
  const worstFinal = mergeSemanticChunks(worstGroups, 480, 4000)
  check('强制逐段分界仍收敛为少量片段且无纯公式片', worstFinal.length < linearCandidates.length && worstFinal.length <= 4 && worstFinal.every((c) => !semanticIsDisplayMathOnly(c)), `groups=${worstGroups.length} final=${worstFinal.length} sizes=${worstFinal.map((c) => c.length).join(',')}`)

  return cases
}
