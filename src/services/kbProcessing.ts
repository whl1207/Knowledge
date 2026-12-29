/**
 * kbProcessing.ts — 按知识库路径集中保存加工状态
 *
 * 处理中的任务在页面切换后仍要能被版本列表和问答界面读取，因此使用模块级
 * reactive 状态 + localStorage 持久化；写入按 300ms 合并，避免进度刷新时频繁落盘。
 */

import { reactive } from 'vue'
import {
  emptyKbStages,
  isActiveKbJobState,
  normalizeKbProcessingPath,
  normalizeStoredKbProcessingStatus,
  type KbJobState,
  type KbProcessingStage,
  type KbProcessingStatus,
  type KbStageKey,
} from '@/shared/kbProcessing'

const STORAGE_KEY = 'aikm-kb-processing-status-v1'

export const kbProcessingStatuses = reactive<Record<string, KbProcessingStatus>>({})

function hydrate(): void {
  if (typeof window === 'undefined') return
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw)
    const entries = Object.values(parsed && typeof parsed === 'object' ? parsed : {})
      .map((item) => normalizeStoredKbProcessingStatus(item))
      .filter((item): item is KbProcessingStatus => !!item)
      .sort((a, b) => a.updatedAt - b.updatedAt)
      .slice(-200)
    for (const status of entries) {
      const key = normalizeKbProcessingPath(status.path)
      if (key) kbProcessingStatuses[key] = { ...status, path: key }
    }
  } catch {
    /* 状态缓存损坏不影响知识库本身 */
  }
}

hydrate()

let persistTimer: ReturnType<typeof setTimeout> | null = null

function persistNow(): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(kbProcessingStatuses))
  } catch {
    /* 存储空间不足时保留内存状态 */
  }
}

function schedulePersist(): void {
  if (typeof window === 'undefined') return
  if (persistTimer) clearTimeout(persistTimer)
  persistTimer = setTimeout(() => {
    persistTimer = null
    persistNow()
  }, 300)
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', persistNow)
}

export function getKbProcessingStatus(path?: string | null): KbProcessingStatus | undefined {
  const key = normalizeKbProcessingPath(path)
  return key ? kbProcessingStatuses[key] : undefined
}

export interface KbProcessingReport {
  state: KbJobState
  stages?: KbProcessingStage[]
  currentStage?: KbStageKey
  currentLabel?: string
  detail?: string
  progress?: number
  error?: string
}

export function reportKbProcessingStatus(path: string | null | undefined, report: KbProcessingReport): void {
  const key = normalizeKbProcessingPath(path)
  if (!key) return
  const now = Date.now()
  const prev = kbProcessingStatuses[key]
  const active = isActiveKbJobState(report.state) || report.state === 'paused'
  const continuing = !!prev
    && (isActiveKbJobState(prev.state) || prev.state === 'paused')
    && active
  const stages = report.stages && report.stages.length
    ? report.stages.map((stage) => ({ ...stage }))
    : continuing
      ? prev!.stages
      : emptyKbStages()
  const progress = Number.isFinite(Number(report.progress))
    ? Math.max(0, Math.min(100, Number(report.progress)))
    : undefined
  const detail = String(report.detail || '').trim()
  const currentLabel = String(report.currentLabel || '').trim()
  const error = String(report.error || '').trim()
  const next: KbProcessingStatus = {
    path: key,
    state: report.state,
    stages,
    ...(report.currentStage ? { currentStage: report.currentStage } : {}),
    ...(currentLabel ? { currentLabel } : {}),
    ...(detail ? { detail } : {}),
    ...(progress !== undefined ? { progress } : {}),
    ...(error ? { error } : {}),
    startedAt: continuing ? prev!.startedAt : (active ? now : (prev?.startedAt || now)),
    updatedAt: now,
    ...(active ? {} : { finishedAt: now }),
  }
  kbProcessingStatuses[key] = next

  // 只保留最近 200 个路径的状态，防止长期使用后 localStorage 无界增长
  const keys = Object.keys(kbProcessingStatuses)
  if (keys.length > 200) {
    const sorted = keys.sort((a, b) => kbProcessingStatuses[a].updatedAt - kbProcessingStatuses[b].updatedAt)
    for (const oldKey of sorted.slice(0, keys.length - 200)) delete kbProcessingStatuses[oldKey]
  }
  schedulePersist()
}
