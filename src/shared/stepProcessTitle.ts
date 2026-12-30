/**
 * stepProcessTitle.ts — 步骤段的 DSH 风格活动标题
 *
 * 对齐 DSH `client/chat/step-process.ts` + `process-activity.ts`：
 * - 按工具调用次数排序，次数相同按首次出现顺序；
 * - 只显示前三个类别，超过三个加“等 / , etc.”；
 * - 中文两项时，若都以“已”开头，第二项省略“已”并用“并”连接；
 * - 没有可分类工具（例如只有思考）时显示“已完成分析”。
 */

export type StepActivityKind =
  | 'read' | 'readImage' | 'search' | 'write' | 'edit'
  | 'commands' | 'code' | 'webSearch' | 'webFetch'
  | 'subagents' | 'plan' | 'questions' | 'tools' | 'context'

const ZH_DONE: Record<StepActivityKind, string> = {
  read: '已读取文件',
  readImage: '已读取图片',
  search: '已搜索代码',
  write: '已写入文件',
  edit: '修改了文件',
  commands: '执行了命令',
  code: '运行了代码',
  webSearch: '已搜索网页',
  webFetch: '已访问网页',
  subagents: '已协调子智能体',
  plan: '更新了计划',
  questions: '向用户提出了问题',
  tools: '已调用工具',
  context: '已注入上下文',
}

const EN_DONE: Record<StepActivityKind, string> = {
  read: 'Read files',
  readImage: 'Read images',
  search: 'Searched code',
  write: 'Wrote files',
  edit: 'Edited files',
  commands: 'Ran commands',
  code: 'Ran code',
  webSearch: 'Searched the web',
  webFetch: 'Visited web pages',
  subagents: 'Coordinated subagents',
  plan: 'Updated the plan',
  questions: 'Asked questions',
  tools: 'Called tools',
  context: 'Injected context',
}

const ZH_LIVE: Record<StepActivityKind, string> = {
  read: '正在读取文件',
  readImage: '正在读取图片',
  search: '正在搜索代码',
  write: '正在写入文件',
  edit: '正在编辑文件',
  commands: '正在运行命令',
  code: '正在运行代码',
  webSearch: '正在搜索网页',
  webFetch: '正在访问网页',
  subagents: '正在协调子智能体',
  plan: '正在更新计划',
  questions: '等待你的操作',
  tools: '正在调用工具',
  context: '正在分析请求',
}

const EN_LIVE: Record<StepActivityKind, string> = {
  read: 'Reading files',
  readImage: 'Reading images',
  search: 'Searching code',
  write: 'Writing files',
  edit: 'Editing files',
  commands: 'Running commands',
  code: 'Running code',
  webSearch: 'Searching the web',
  webFetch: 'Visiting web pages',
  subagents: 'Coordinating subagents',
  plan: 'Updating the plan',
  questions: 'Waiting for your input',
  tools: 'Calling tools',
  context: 'Analyzing the request',
}

/** 把一个工具名映射到 DSH 式的过程类别；未知工具归入 tools。 */
export function stepActivityOfTool(name: unknown): StepActivityKind {
  const n = String(name || '')
  if (n === 'read_file' || n === 'list_dir') return 'read'
  if (n === 'read_image') return 'readImage'
  if (n === 'search_files' || n === 'glob') return 'search'
  if (n === 'write_file') return 'write'
  if (n === 'replace_in_file' || n === 'multi_replace' || n === 'apply_patch') return 'edit'
  if (n === 'shell') return 'commands'
  if (n === 'run_code' || n === 'cua_run_code') return 'code'
  if (n === 'web_search' || n === 'server-search' || n === 'browser_search') return 'webSearch'
  if (n === 'web_fetch' || n.startsWith('browser_')) return 'webFetch'
  if (n === 'run_subagent' || n === 'resume_subagent' || n === 'close_subagent'
    || n === 'list_agents' || n === 'send_agent_message' || n === 'wait_agent'
    || n === 'interrupt_agent' || n.startsWith('job_')) return 'subagents'
  if (n === 'update_plan' || n === 'update_todo' || n === 'exit_plan_mode'
    || n === 'create_goal' || n === 'update_goal' || n === 'get_goal') return 'plan'
  if (n === 'ask_user') return 'questions'
  if (n === 'context-compact') return 'context'
  return 'tools'
}

function lowerFirst(text: string): string {
  return text ? text.charAt(0).toLowerCase() + text.slice(1) : text
}

function rankedKinds(units: readonly any[]): Array<{ kind: StepActivityKind; count: number }> {
  const counts = new Map<StepActivityKind, number>()
  for (const unit of units || []) {
    if (!unit || unit.stepType !== 'tool' || !unit.description) continue
    const kind = stepActivityOfTool(unit.description)
    counts.set(kind, (counts.get(kind) || 0) + 1)
  }
  // JS sort 稳定：同次数保留 Map 的首次出现顺序（与 DSH 的排序规则一致）。
  return Array.from(counts, ([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count)
}

/** DSH 的已结束过程标题（“执行了命令，修改了文件，已读取文件”等）。 */
export function stepProcessTitle(units: readonly any[], zh: boolean): string {
  const ranked = rankedKinds(units)
  if (!ranked.length) return zh ? '已完成分析' : 'Analysis completed'
  const labels = ranked.slice(0, 3).map(({ kind }) => (zh ? ZH_DONE[kind] : EN_DONE[kind]))
  const first = labels[0]
  if (labels.length === 1) return first
  const second = labels[1]
  if (labels.length === 2) {
    if (zh) {
      const shared = first.startsWith('已') && second.startsWith('已')
      return `${first}并${shared ? second.slice(1) : second}`
    }
    return `${first} and ${lowerFirst(second)}`
  }
  const title = [first, ...labels.slice(1).map((label) => (zh ? label : lowerFirst(label)))].join(zh ? '，' : ', ')
  return ranked.length > 3 ? (zh ? `${title}等` : `${title}, etc.`) : title
}

/** DSH 的运行中组标题：优先正在运行的工具类别；只剩思考时用“分析请求 / 思考下一步”。 */
export function stepProcessLiveTitle(units: readonly any[], zh: boolean): string {
  const list = units || []
  const runningTools = list.filter((u) => u?.stepType === 'tool' && u.status === 'running' && u.description)
  if (runningTools.length) {
    const latest = runningTools.reduce((a, b) => (Number(b.startTime) || 0) >= (Number(a.startTime) || 0) ? b : a)
    const kind = stepActivityOfTool(latest.description)
    return zh ? ZH_LIVE[kind] : EN_LIVE[kind]
  }
  const hasRunningReasoning = list.some((u) => u?.stepType === 'reasoning' && u.status === 'running')
  if (hasRunningReasoning) {
    const title = stepProcessTitle(list, zh)
    const noWork = title === (zh ? '已完成分析' : 'Analysis completed')
    if (noWork) return zh ? '正在分析请求' : 'Analyzing the request'
    return zh ? `${title}，正在思考下一步` : `${title}, thinking about the next step`
  }
  return stepProcessTitle(list, zh)
}
