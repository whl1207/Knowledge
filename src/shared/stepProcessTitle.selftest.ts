/**
 * stepProcessTitle.selftest.ts — DSH 风格步骤段标题自测
 */

import { stepProcessLiveTitle, stepProcessTitle } from './stepProcessTitle'

export interface StepProcessTitleCase {
  name: string
  ok: boolean
  detail?: string
}

export function runStepProcessTitleSelfTest(): StepProcessTitleCase[] {
  const cases: StepProcessTitleCase[] = []
  const add = (name: string, ok: boolean, detail = '') => cases.push({ name, ok, detail })
  const tool = (name: string, extra: any = {}) => ({ stepType: 'tool', description: name, status: 'success', startTime: 1, ...extra })
  const reasoning = (extra: any = {}) => ({ stepType: 'reasoning', description: 'reasoning', status: 'success', ...extra })

  const three = [tool('shell'), tool('replace_in_file'), tool('read_file')]
  add('中文三类按首次出现顺序用全角逗号连接',
    stepProcessTitle(three, true) === '执行了命令，修改了文件，已读取文件', stepProcessTitle(three, true))
  add('只有思考时显示已完成分析', stepProcessTitle([reasoning()], true) === '已完成分析')
  add('没有任何工具类别时英文为 Analysis completed', stepProcessTitle([reasoning()], false) === 'Analysis completed')

  const twoShared = [tool('read_file'), tool('search_files')]
  add('中文两项都以“已”开头时用“并”并省略第二项“已”',
    stepProcessTitle(twoShared, true) === '已读取文件并搜索代码', stepProcessTitle(twoShared, true))
  const twoOther = [tool('shell'), tool('replace_in_file')]
  add('中文两项不以“已”开头时直接并用“并”',
    stepProcessTitle(twoOther, true) === '执行了命令并修改了文件', stepProcessTitle(twoOther, true))

  const four = [tool('search_files'), tool('update_plan'), tool('shell'), tool('read_file')]
  const fourTitle = stepProcessTitle(four, true)
  add('超过三类：只显示前三类并加“等”', fourTitle === '已搜索代码，更新了计划，执行了命令等', fourTitle)
  add('英文超过三类：追加 , etc.', stepProcessTitle([tool('shell'), tool('replace_in_file'), tool('read_file'), tool('search_files')], false)
    === 'Ran commands, edited files, read files, etc.')

  const ranked = [tool('read_file'), tool('read_file'), tool('read_file'), tool('shell'), tool('shell'), tool('write_file')]
  add('按调用次数降序；次数相同按首次出现',
    stepProcessTitle(ranked, true) === '已读取文件，执行了命令，已写入文件', stepProcessTitle(ranked, true))

  add('运行中：使用最近运行工具类别的进行时标题',
    stepProcessLiveTitle([tool('shell', { status: 'running', startTime: 20 }), tool('read_file', { status: 'running', startTime: 10 })], true)
      === '正在运行命令')
  add('运行中：已完成工具后只剩思考时显示下一步', (() => {
    const s = stepProcessLiveTitle([tool('read_file'), reasoning({ status: 'running' })], true)
    return s === '已读取文件，正在思考下一步'
  })(), stepProcessLiveTitle([tool('read_file'), reasoning({ status: 'running' })], true))
  add('运行中：只有思考时显示分析请求', stepProcessLiveTitle([reasoning({ status: 'running' })], true) === '正在分析请求')
  add('已完成组运行中标题回落到完成标题',
    stepProcessLiveTitle([tool('read_file')], true) === '已读取文件')

  return cases
}

/** 打印自测结果并返回是否全通过 */
export function logStepProcessTitleSelfTest(): boolean {
  const cases = runStepProcessTitleSelfTest()
  for (const c of cases) if (!c.ok) console.error(`  ✗ ${c.name}${c.detail ? ` — ${c.detail}` : ''}`)
  const passed = cases.filter((c) => c.ok).length
  console.log(`stepProcessTitle: ${passed}/${cases.length} 通过`)
  return passed === cases.length
}
