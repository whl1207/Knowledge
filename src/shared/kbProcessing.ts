/**
 * kbProcessing.ts — 知识库加工状态模型（渲染层共用）
 *
 * 状态分两层：
 * - live：当前任务实时上报的阶段、进度与错误，按知识库路径集中保存；
 * - saved：已保存 .kb 的静态加工结果，用于没有实时任务时推导健康状态。
 */

import { normalizeLanKbPath } from './lanSharing'

export type KbStageKey =
  | 'convert'
  | 'slice'
  | 'embed'
  | 'questions'
  | 'review'
  | 'ontology'
  | 'communities'
  | 'reports'

export type KbStageState = 'pending' | 'running' | 'done' | 'failed' | 'skipped' | 'unknown'
export type KbJobState =
  | 'queued'
  | 'running'
  | 'finalizing'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'stalled'
  | 'cancelled'

export interface KbStageDef {
  key: KbStageKey
  zh: string
  en: string
  icon: string
}

export const KB_STAGE_DEFS: KbStageDef[] = [
  { key: 'convert', zh: '文件转化', en: 'Convert', icon: 'fa-file-code-o' },
  { key: 'slice', zh: '切片', en: 'Slice', icon: 'fa-scissors' },
  { key: 'embed', zh: '向量化', en: 'Embed', icon: 'fa-cube' },
  { key: 'questions', zh: '提取问题', en: 'Questions', icon: 'fa-question-circle-o' },
  { key: 'review', zh: '独立性审核', en: 'Review', icon: 'fa-balance-scale' },
  { key: 'ontology', zh: '构建本体', en: 'Ontology', icon: 'fa-eercast' },
  { key: 'communities', zh: '检测社区', en: 'Communities', icon: 'fa-sitemap' },
  { key: 'reports', zh: '生成报告', en: 'Reports', icon: 'fa-file-text-o' },
]

export interface KbProcessingStage {
  key: KbStageKey
  state: KbStageState
  detail?: string
  startedAt?: number
  endedAt?: number
}

export interface KbProcessingStatus {
  path: string
  state: KbJobState
  stages: KbProcessingStage[]
  currentStage?: KbStageKey
  currentLabel?: string
  detail?: string
  progress?: number
  error?: string
  startedAt: number
  updatedAt: number
  finishedAt?: number
}

export interface KbSavedSummary {
  path: string
  fileCount: number
  blockCount: number
  hasEmbeddings: boolean
  questionCount: number
  entityCount: number
  communityCount: number
  reportCount: number
  saveTime?: number
}

export type KbHealthKind =
  | 'ready'
  | 'needs-slicing'
  | 'needs-embedding'
  | 'queued'
  | 'processing'
  | 'finalizing'
  | 'paused'
  | 'failed'
  | 'stalled'
  | 'cancelled'

export interface KbHealth {
  kind: KbHealthKind
  tone: 'ok' | 'warn' | 'error' | 'busy'
  coverage: number
  pendingSlices: number
  progress?: number
  currentStage?: KbStageKey
  updatedAt: number
}

/** 20 分钟没有任何进展时提示疑似卡住（借鉴 WeKnora 的可观测性阈值） */
export const KB_STALL_MS = 20 * 60 * 1000

export function normalizeKbProcessingPath(value: unknown): string {
  const raw = String(value || '').trim()
  if (!raw) return ''
  if (/^auto:/i.test(raw)) return 'auto:' + normalizeLanKbPath(raw.slice(5))
  return normalizeLanKbPath(raw)
}

export function isActiveKbJobState(state: KbJobState | string | null | undefined): boolean {
  return state === 'queued' || state === 'running' || state === 'finalizing'
}

export function isTerminalKbJobState(state: KbJobState | string | null | undefined): boolean {
  return state === 'completed' || state === 'failed' || state === 'stalled' || state === 'cancelled'
}

export function emptyKbStages(): KbProcessingStage[] {
  return KB_STAGE_DEFS.map((def) => ({ key: def.key, state: 'pending' }))
}

export function stageDefOf(key: KbStageKey): KbStageDef | undefined {
  return KB_STAGE_DEFS.find((def) => def.key === key)
}

/** 实时任务：无进展超过 20 分钟时，在展示层升级为「疑似卡住」 */
export function effectiveKbJobState(status: KbProcessingStatus | null | undefined, now = Date.now()): KbJobState | null {
  if (!status) return null
  if (status.state === 'running' && now - status.updatedAt > KB_STALL_MS) return 'stalled'
  return status.state
}

/** 由已保存 .kb 的静态统计推导阶段，仅用于没有实时状态或任务已完成时 */
export function deriveSavedKbStages(summary: KbSavedSummary): KbProcessingStage[] {
  const hasBlocks = summary.blockCount > 0
  const hasQuestions = summary.questionCount > 0
  const hasOntology = summary.entityCount > 0
  const hasCommunities = summary.communityCount > 0
  const hasReports = summary.reportCount > 0
  return [
    { key: 'convert', state: 'unknown' },
    { key: 'slice', state: hasBlocks ? 'done' : 'pending' },
    { key: 'embed', state: hasBlocks && summary.hasEmbeddings ? 'done' : 'pending' },
    { key: 'questions', state: hasQuestions ? 'done' : 'pending' },
    { key: 'review', state: 'unknown' },
    { key: 'ontology', state: hasOntology ? 'done' : 'pending' },
    { key: 'communities', state: hasCommunities ? 'done' : 'pending' },
    { key: 'reports', state: hasReports ? 'done' : 'pending' },
  ]
}

export function emptyKbSavedSummary(path = ''): KbSavedSummary {
  return {
    path,
    fileCount: 0,
    blockCount: 0,
    hasEmbeddings: false,
    questionCount: 0,
    entityCount: 0,
    communityCount: 0,
    reportCount: 0,
  }
}

/** 统一健康判断：实时任务未结束/失败时以实时状态为准，否则以已保存结果为准 */
export function deriveKbHealth(
  summary: KbSavedSummary | null | undefined,
  live: KbProcessingStatus | null | undefined,
  now = Date.now(),
): KbHealth {
  const saved = summary || emptyKbSavedSummary()
  const savedReady = saved.blockCount > 0 && saved.hasEmbeddings
  const coverage = saved.blockCount > 0 && saved.hasEmbeddings ? 100 : 0
  const pendingSlices = saved.blockCount > 0 && saved.hasEmbeddings ? 0 : saved.blockCount
  const liveState = effectiveKbJobState(live, now)
  if (live && liveState && liveState !== 'completed') {
    const base = {
      coverage,
      pendingSlices,
      progress: live.progress,
      currentStage: live.currentStage,
      updatedAt: live.updatedAt,
    }
    if (liveState === 'queued') return { ...base, kind: 'queued', tone: 'busy' }
    if (liveState === 'running') return { ...base, kind: 'processing', tone: 'busy' }
    if (liveState === 'finalizing') return { ...base, kind: 'finalizing', tone: 'busy' }
    if (liveState === 'paused') return { ...base, kind: 'paused', tone: 'warn' }
    if (liveState === 'failed') return { ...base, kind: 'failed', tone: 'error' }
    if (liveState === 'stalled') return { ...base, kind: 'stalled', tone: 'error' }
    if (liveState === 'cancelled') return { ...base, kind: 'cancelled', tone: 'warn' }
  }

  const updatedAt = Math.max(Number(live?.updatedAt) || 0, Number(saved.saveTime) || 0)
  if (!saved.blockCount) {
    return {
      kind: 'needs-slicing',
      tone: 'warn',
      coverage: 0,
      pendingSlices: 0,
      updatedAt,
    }
  }
  if (!saved.hasEmbeddings) {
    return {
      kind: 'needs-embedding',
      tone: 'warn',
      coverage: 0,
      pendingSlices: saved.blockCount,
      updatedAt,
    }
  }
  return {
    kind: 'ready',
    tone: 'ok',
    coverage: savedReady ? 100 : coverage,
    pendingSlices: 0,
    updatedAt,
  }
}

/** localStorage 读取时的净化：上次页面退出时仍在运行的任务，恢复后视为已中断 */
export function normalizeStoredKbProcessingStatus(raw: any, now = Date.now()): KbProcessingStatus | null {
  if (!raw || typeof raw !== 'object') return null
  const path = String(raw.path || '').trim()
  if (!path) return null
  const validStates: KbJobState[] = ['queued', 'running', 'finalizing', 'paused', 'completed', 'failed', 'stalled', 'cancelled']
  const originalState: KbJobState = validStates.includes(raw.state) ? raw.state : 'failed'
  const validStageStates: KbStageState[] = ['pending', 'running', 'done', 'failed', 'skipped', 'unknown']
  const validStages = new Set(KB_STAGE_DEFS.map((def) => def.key))
  const stages: KbProcessingStage[] = Array.isArray(raw.stages)
    ? raw.stages
      .filter((stage: any) => stage && typeof stage === 'object' && validStages.has(stage.key))
      .map((stage: any) => ({
        key: stage.key as KbStageKey,
        state: validStageStates.includes(stage.state) ? stage.state : 'pending',
        ...(typeof stage.detail === 'string' && stage.detail ? { detail: stage.detail } : {}),
        ...(Number.isFinite(Number(stage.startedAt)) && Number(stage.startedAt) > 0 ? { startedAt: Number(stage.startedAt) } : {}),
        ...(Number.isFinite(Number(stage.endedAt)) && Number(stage.endedAt) > 0 ? { endedAt: Number(stage.endedAt) } : {}),
      }))
    : emptyKbStages()
  for (const stage of stages) {
    if (originalState === 'running' && stage.state === 'running') stage.state = 'failed'
  }
  const interrupted = isActiveKbJobState(originalState)
  return {
    path,
    state: interrupted ? 'stalled' : originalState,
    stages,
    ...(validStages.has(raw.currentStage) ? { currentStage: raw.currentStage as KbStageKey } : {}),
    ...(typeof raw.currentLabel === 'string' && raw.currentLabel ? { currentLabel: raw.currentLabel } : {}),
    ...(typeof raw.detail === 'string' && raw.detail ? { detail: raw.detail } : {}),
    ...(Number.isFinite(Number(raw.progress)) ? { progress: Math.max(0, Math.min(100, Number(raw.progress))) } : {}),
    ...(typeof raw.error === 'string' && raw.error ? { error: raw.error } : interrupted ? { error: 'INTERRUPTED' } : {}),
    startedAt: Number(raw.startedAt) || now,
    updatedAt: Number(raw.updatedAt) || now,
    ...(interrupted || (isTerminalKbJobState(originalState) && !(Number(raw.finishedAt) > 0))
      ? { finishedAt: now }
      : Number.isFinite(Number(raw.finishedAt)) && Number(raw.finishedAt) > 0 ? { finishedAt: Number(raw.finishedAt) } : {}),
  }
}
