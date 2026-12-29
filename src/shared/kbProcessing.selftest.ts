/**
 * kbProcessing.selftest.ts — 知识库加工状态与健康判断回归
 */

import {
  KB_STALL_MS,
  deriveKbHealth,
  deriveSavedKbStages,
  effectiveKbJobState,
  emptyKbSavedSummary,
  normalizeKbProcessingPath,
  normalizeStoredKbProcessingStatus,
  type KbProcessingStatus,
} from './kbProcessing'

export interface KbProcessingCase {
  name: string
  ok: boolean
  detail?: string
}

export async function runKbProcessingSelfTest(): Promise<KbProcessingCase[]> {
  const cases: KbProcessingCase[] = []
  const add = (name: string, ok: boolean, detail?: string) => cases.push({ name, ok, ...(detail ? { detail } : {}) })

  add('知识库路径统一斜杠与 Windows 大小写', normalizeKbProcessingPath('D:\\Docs\\Test.kb') === 'd:/docs/test.kb')
  add('未保存自动知识库使用 auto 键', normalizeKbProcessingPath('auto:D:\\Docs\\工作区') === 'auto:d:/docs/工作区')

  const summary = {
    ...emptyKbSavedSummary('D:\\Docs\\test.kb'),
    fileCount: 12,
    blockCount: 65,
    hasEmbeddings: false,
    questionCount: 0,
    entityCount: 0,
    communityCount: 0,
    reportCount: 0,
  }
  const savedStages = deriveSavedKbStages(summary)
  add('未就绪知识库：切片完成但向量待处理', savedStages.find((s) => s.key === 'slice')?.state === 'done'
    && savedStages.find((s) => s.key === 'embed')?.state === 'pending')
  add('已保存文件无法推断的步骤标为未记录', savedStages.find((s) => s.key === 'convert')?.state === 'unknown'
    && savedStages.find((s) => s.key === 'review')?.state === 'unknown')

  const pendingHealth = deriveKbHealth(summary, null)
  add('待向量化：健康为 warning 且待处理切片数正确', pendingHealth.kind === 'needs-embedding'
    && pendingHealth.tone === 'warn' && pendingHealth.pendingSlices === 65 && pendingHealth.coverage === 0)

  const readyHealth = deriveKbHealth({ ...summary, hasEmbeddings: true }, null)
  add('已向量化：健康为 ready 且覆盖率 100%', readyHealth.kind === 'ready' && readyHealth.tone === 'ok' && readyHealth.coverage === 100)

  const unslicedHealth = deriveKbHealth({ ...summary, blockCount: 0, hasEmbeddings: false }, null)
  add('零切片：健康为未切片', unslicedHealth.kind === 'needs-slicing')

  const running: KbProcessingStatus = {
    path: 'd:/docs/test.kb',
    state: 'running',
    stages: savedStages,
    currentStage: 'embed',
    detail: '正在向量化',
    progress: 42,
    startedAt: 1000,
    updatedAt: 2000,
  }
  const runningHealth = deriveKbHealth(summary, running, 3000)
  add('运行中：覆盖静态健康并带进度', runningHealth.kind === 'processing' && runningHealth.tone === 'busy' && runningHealth.progress === 42)
  add('运行中 20 分钟内不判卡住', effectiveKbJobState(running, 2000 + KB_STALL_MS - 1) === 'running')
  add('运行中超过 20 分钟提示疑似卡住', effectiveKbJobState(running, 2000 + KB_STALL_MS + 1) === 'stalled')
  add('疑似卡住升级为错误态', deriveKbHealth(summary, running, 2000 + KB_STALL_MS + 1).kind === 'stalled')

  const paused: KbProcessingStatus = { ...running, state: 'paused' }
  add('暂停状态不被误判为卡住', effectiveKbJobState(paused, 2000 + KB_STALL_MS * 2) === 'paused')

  const interrupted = normalizeStoredKbProcessingStatus({ ...running, state: 'running', stages: [{ key: 'embed', state: 'running' }] }, 9000)
  add('刷新后恢复的旧运行任务标记为中断', interrupted?.state === 'stalled' && interrupted.error === 'INTERRUPTED')
  add('刷新后旧运行阶段不再显示为运行中', interrupted?.stages[0]?.state === 'failed')

  const completed = normalizeStoredKbProcessingStatus({ ...running, state: 'completed' }, 9000)
  add('已完成状态原样恢复且不标记中断', completed?.state === 'completed' && completed.finishedAt === 9000)

  return cases
}
