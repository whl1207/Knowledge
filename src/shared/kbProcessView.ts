/**
 * kbProcessView.ts — 知识库「处理」面板的展示模型
 *
 * 这里只描述界面需要的状态，不包含业务逻辑；处理计划的生成与执行仍由
 * KnowledgeBase 中的统一处理流程负责。
 */

export type KbProcessStageState =
  | 'done'
  | 'needed'
  | 'running'
  | 'failed'
  | 'paused'
  | 'skipped'
  | 'optional'
  | 'unknown'

export interface KbProcessStageView {
  key: 'convert' | 'slice' | 'embed' | 'questions' | 'review' | 'ontology' | 'communities' | 'reports' | 'wiki'
  label: string
  icon: string
  state: KbProcessStageState
  /** 这一阶段当前的数据情况，例如「3 个切片待向量化」 */
  detail: string
  /** 点击「查看」时打开的视图，例如 slice / question / ontology */
  view?: 'file' | 'slice' | 'question' | 'ontology' | 'card' | 'wiki'
  /** 是否允许单独运行这一阶段 */
  canRun: boolean
  /** 单独运行按钮的文字；不填则使用默认的「单独运行」 */
  actionLabel?: string
}

export interface KbProcessStatView {
  key: string
  icon: string
  label: string
  value: string | number
  hint?: string
  tone?: 'ok' | 'warn' | 'busy' | 'idle'
}

export interface KbProcessJobView {
  tone: 'ok' | 'warn' | 'busy' | 'error' | 'idle'
  icon: string
  title: string
  detail: string
  progress?: number
  at?: number
}
