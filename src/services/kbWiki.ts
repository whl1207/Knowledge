/**
 * kbWiki.ts — Wiki 规则、人工/AI 修订、自定义沉淀页、生成缓存与维护日志
 *
 * 所有内容按知识库 key 存在本地；来源切片仍是唯一事实来源。自动页、AI 页、
 * 人工页分属不同来源，自动更新不得覆盖人工修订。
 */

import { reactive } from 'vue'
import type { KbWikiPage } from '@/shared/kbWiki'

export interface KbWikiRevision {
  at: number
  content: string
  note: string
}

export interface KbWikiOverride {
  content: string
  updatedAt: number
  baseHash: string
  /** manual = 人工编辑，自动更新必须保护；ai = LLM 生成，可被显式 AI 更新替换 */
  origin: 'manual' | 'ai'
  revisions: KbWikiRevision[]
}

export interface KbWikiRules {
  text: string
  updatedAt: number
}

export interface KbWikiLogEntry {
  id: string
  at: number
  action: 'sync' | 'ai' | 'manual' | 'restore' | 'qa' | 'lint' | 'reset' | 'rules'
  pageId?: string
  pageTitle?: string
  detail: string
}

/** 随 .kb 一起保存的 Wiki 状态；自动页正文由切片/实体/报告实时装配，不在这里重复保存。 */
export interface KbWikiStoredState {
  version: 1
  rules?: KbWikiRules
  overrides: Record<string, KbWikiOverride>
  customPages: KbWikiPage[]
  /** 只保存来源哈希和更新时间，避免把全部自动页正文再复制一份进 .kb。 */
  generated: Record<string, { sourceHash: string; updatedAt: number }>
  logs: KbWikiLogEntry[]
}

const OVERRIDE_KEY = 'aikm-kb-wiki-overrides-v1'
const RULES_KEY = 'aikm-kb-wiki-rules-v1'
const LOG_KEY = 'aikm-kb-wiki-log-v1'
const GENERATED_KEY = 'aikm-kb-wiki-pages-v1'
const CUSTOM_KEY = 'aikm-kb-wiki-custom-v1'
const MAX_REVISIONS = 10
const MAX_LOG = 300

export const kbWikiOverrides = reactive<Record<string, Record<string, KbWikiOverride>>>({})
export const kbWikiRules = reactive<Record<string, KbWikiRules>>({})
export const kbWikiLogs = reactive<Record<string, KbWikiLogEntry[]>>({})
export const kbWikiGenerated = reactive<Record<string, Record<string, KbWikiPage & { updatedAt: number }>>>({})
export const kbWikiCustomPages = reactive<Record<string, KbWikiPage[]>>({})

function readJson(key: string): any {
  if (typeof window === 'undefined') return {}
  try { return JSON.parse(window.localStorage.getItem(key) || '{}') } catch { return {} }
}

function writeJson(key: string, value: any): void {
  if (typeof window === 'undefined') return
  try { window.localStorage.setItem(key, JSON.stringify(value)) } catch { /* 空间不足时保留内存状态 */ }
}

function normalizeOverrideMap(raw: any): Record<string, KbWikiOverride> {
  const map: Record<string, KbWikiOverride> = {}
  if (!raw || typeof raw !== 'object') return map
  for (const [pageId, value] of Object.entries(raw)) {
    const v: any = value
    if (!v || typeof v.content !== 'string') continue
    map[pageId] = {
      content: v.content,
      updatedAt: Number(v.updatedAt) || Date.now(),
      baseHash: String(v.baseHash || ''),
      origin: v.origin === 'ai' ? 'ai' : 'manual',
      revisions: Array.isArray(v.revisions)
        ? v.revisions.filter((r: any) => r && typeof r.content === 'string').slice(0, MAX_REVISIONS)
        : [],
    }
  }
  return map
}

function normalizeWikiRules(raw: any): KbWikiRules | undefined {
  if (!raw || typeof raw !== 'object' || typeof raw.text !== 'string') return undefined
  return { text: raw.text, updatedAt: Number(raw.updatedAt) || Date.now() }
}

function normalizeWikiLogs(raw: any): KbWikiLogEntry[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((x: any) => x && typeof x.detail === 'string')
    .map((x: any) => ({
      id: String(x.id || `wlog-${Number(x.at) || Date.now()}-${Math.random().toString(36).slice(2, 8)}`),
      at: Number(x.at) || 0,
      action: x.action,
      ...(x.pageId ? { pageId: String(x.pageId) } : {}),
      ...(x.pageTitle ? { pageTitle: String(x.pageTitle) } : {}),
      detail: String(x.detail),
    }))
    .slice(0, MAX_LOG)
}

function normalizeGeneratedPages(raw: any): Record<string, KbWikiPage & { updatedAt: number }> {
  const map: Record<string, KbWikiPage & { updatedAt: number }> = {}
  if (!raw || typeof raw !== 'object') return map
  for (const [pageId, value] of Object.entries(raw)) {
    const v: any = value
    if (!v || typeof v !== 'object') continue
    if (typeof v.body !== 'string' && typeof v.sourceHash !== 'string') continue
    const page: KbWikiPage = typeof v.body === 'string'
      ? { ...v, id: String(v.id || pageId) }
      : {
          id: String(v.id || pageId),
          kind: v.kind || 'entity',
          title: String(v.title || ''),
          subtitle: String(v.subtitle || ''),
          body: '',
          citations: Array.isArray(v.citations) ? v.citations : [],
          links: Array.isArray(v.links) ? v.links : [],
          sourceHash: String(v.sourceHash || ''),
        }
    map[pageId] = { ...page, updatedAt: Number(v.updatedAt) || Number((page as any).updatedAt) || 0 }
  }
  return map
}

function normalizeCustomPages(raw: any): KbWikiPage[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((p: any) => p && p.id && typeof p.body === 'string')
    .map((p: any) => ({ ...p, id: String(p.id), title: String(p.title || ''), subtitle: String(p.subtitle || ''), body: String(p.body), citations: Array.isArray(p.citations) ? p.citations : [], sourceHash: String(p.sourceHash || '') }))
}

function hydrate(): void {
  const overrides = readJson(OVERRIDE_KEY)
  if (overrides && typeof overrides === 'object') {
    for (const [kb, pages] of Object.entries(overrides)) kbWikiOverrides[kb] = normalizeOverrideMap(pages)
  }
  const rules = readJson(RULES_KEY)
  if (rules && typeof rules === 'object') {
    for (const [kb, value] of Object.entries(rules as any)) {
      const normalized = normalizeWikiRules(value)
      if (normalized) kbWikiRules[kb] = normalized
    }
  }
  const logs = readJson(LOG_KEY)
  if (logs && typeof logs === 'object') {
    for (const [kb, list] of Object.entries(logs as any)) {
      if (Array.isArray(list)) kbWikiLogs[kb] = normalizeWikiLogs(list)
    }
  }
  const generated = readJson(GENERATED_KEY)
  if (generated && typeof generated === 'object') {
    for (const [kb, pages] of Object.entries(generated as any)) {
      if (pages && typeof pages === 'object') kbWikiGenerated[kb] = normalizeGeneratedPages(pages)
    }
  }
  const custom = readJson(CUSTOM_KEY)
  if (custom && typeof custom === 'object') {
    for (const [kb, pages] of Object.entries(custom as any)) {
      if (Array.isArray(pages)) kbWikiCustomPages[kb] = normalizeCustomPages(pages)
    }
  }
}

hydrate()

export function defaultWikiRules(): string {
  return [
    '# Wiki 生成规则',
    '',
    '1. 每个页面只依据「引用材料」中提供的切片内容，不得补充未提供的事实、数字或结论。',
    '2. 每个事实句末保留对应的 [n] 引用编号；资料不足时明确写“资料不足”，不要猜测。',
    '3. 页面结构保持：标题、摘要、关键事实/要点、相关关系、引用切片。',
    '4. 用清晰短段落和列表重新组织，不要大段复制原文。',
    '5. 只有来源哈希变化的页面才重新生成；人工修订页只提示过期，不自动覆盖。',
    '6. 来源变化后，人工页需要用户确认才更新；AI 页可由用户显式重新生成。',
  ].join('\n')
}

export function getWikiRules(kbKey: string): KbWikiRules {
  return kbWikiRules[kbKey] || { text: defaultWikiRules(), updatedAt: 0 }
}

export function saveWikiRules(kbKey: string, text: string): void {
  kbWikiRules[kbKey] = { text, updatedAt: Date.now() }
  writeJson(RULES_KEY, kbWikiRules)
  appendWikiLog(kbKey, { action: 'rules', detail: '更新 Wiki 生成规则' })
}

export function getWikiOverride(kbKey: string, pageId: string): KbWikiOverride | undefined {
  return kbWikiOverrides[kbKey]?.[pageId]
}

export function saveWikiRevision(
  kbKey: string,
  pageId: string,
  content: string,
  baseHash: string,
  note: string,
  previousAutoContent = '',
  origin: 'manual' | 'ai' = 'manual',
): KbWikiOverride {
  const pages = kbWikiOverrides[kbKey] || (kbWikiOverrides[kbKey] = {})
  const prev = pages[pageId]
  const previous = prev ? prev.content : previousAutoContent
  const revisions = [...(prev?.revisions || [])]
  if (previous && previous !== content) {
    revisions.unshift({ at: Date.now(), content: previous, note: prev ? '更新前版本' : '自动生成版本' })
  }
  const next: KbWikiOverride = {
    content,
    updatedAt: Date.now(),
    baseHash,
    origin,
    revisions: revisions.slice(0, MAX_REVISIONS),
  }
  pages[pageId] = next
  writeJson(OVERRIDE_KEY, kbWikiOverrides)
  appendWikiLog(kbKey, { action: origin === 'ai' ? 'ai' : 'manual', pageId, detail: origin === 'ai' ? 'AI 生成页面正文' : '保存人工修订' })
  return next
}

export function clearWikiOverride(kbKey: string, pageId: string): void {
  const pages = kbWikiOverrides[kbKey]
  if (!pages) return
  delete pages[pageId]
  writeJson(OVERRIDE_KEY, kbWikiOverrides)
  appendWikiLog(kbKey, { action: 'reset', pageId, detail: '恢复为自动生成页面' })
}

export function restoreWikiRevision(kbKey: string, pageId: string, revisionIndex: number): KbWikiOverride | null {
  const prev = getWikiOverride(kbKey, pageId)
  const rev = prev?.revisions?.[revisionIndex]
  if (!prev || !rev) return null
  const revisions = [...prev.revisions]
  revisions.unshift({ at: Date.now(), content: prev.content, note: '恢复前版本' })
  const next: KbWikiOverride = {
    ...prev,
    content: rev.content,
    updatedAt: Date.now(),
    revisions: revisions.slice(0, MAX_REVISIONS),
  }
  kbWikiOverrides[kbKey][pageId] = next
  writeJson(OVERRIDE_KEY, kbWikiOverrides)
  appendWikiLog(kbKey, { action: 'restore', pageId, detail: '恢复历史修订' })
  return next
}

export function appendWikiLog(kbKey: string, entry: Omit<KbWikiLogEntry, 'id' | 'at'> & { at?: number }): void {
  if (!kbKey) return
  const list = kbWikiLogs[kbKey] || (kbWikiLogs[kbKey] = [])
  const at = entry.at || Date.now()
  list.unshift({
    id: `wlog-${at.toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`,
    at,
    ...entry,
  })
  kbWikiLogs[kbKey] = list.slice(0, MAX_LOG)
  writeJson(LOG_KEY, kbWikiLogs)
}

export function getGeneratedWikiPages(kbKey: string): Record<string, KbWikiPage & { updatedAt: number }> {
  return kbWikiGenerated[kbKey] || {}
}

/** 只找出相对上次生成缓存发生变化的页面（不写缓存，失败后可安全重试）。 */
export function findChangedWikiPages(kbKey: string, pages: KbWikiPage[]): KbWikiPage[] {
  const prev = kbWikiGenerated[kbKey] || {}
  return pages.filter((page) => {
    const old = prev[page.id]
    return !old || old.sourceHash !== page.sourceHash
  })
}

/** 提交已成功生成/确认保护的页面缓存；只触碰传入的页面。 */
export function recordGeneratedWikiPages(kbKey: string, pages: KbWikiPage[]): void {
  const prev = kbWikiGenerated[kbKey] || (kbWikiGenerated[kbKey] = {})
  const now = Date.now()
  for (const page of pages) {
    const old = prev[page.id]
    prev[page.id] = {
      ...page,
      updatedAt: old && old.sourceHash === page.sourceHash ? old.updatedAt : now,
    }
  }
  writeJson(GENERATED_KEY, kbWikiGenerated)
}

export function getCustomWikiPages(kbKey: string): KbWikiPage[] {
  return kbWikiCustomPages[kbKey] || []
}

export function addCustomWikiPage(kbKey: string, page: KbWikiPage): void {
  const list = kbWikiCustomPages[kbKey] || (kbWikiCustomPages[kbKey] = [])
  list.unshift(page)
  writeJson(CUSTOM_KEY, kbWikiCustomPages)
  appendWikiLog(kbKey, { action: 'qa', pageId: page.id, pageTitle: page.title, detail: '从问答结果沉淀为 Wiki 页' })
}

export function removeCustomWikiPage(kbKey: string, pageId: string): void {
  const list = kbWikiCustomPages[kbKey]
  if (!list) return
  kbWikiCustomPages[kbKey] = list.filter((page) => page.id !== pageId)
  writeJson(CUSTOM_KEY, kbWikiCustomPages)
  appendWikiLog(kbKey, { action: 'reset', pageId, detail: '删除问答沉淀页' })
}

function writeAllWikiStorage(): void {
  writeJson(OVERRIDE_KEY, kbWikiOverrides)
  writeJson(RULES_KEY, kbWikiRules)
  writeJson(LOG_KEY, kbWikiLogs)
  writeJson(GENERATED_KEY, kbWikiGenerated)
  writeJson(CUSTOM_KEY, kbWikiCustomPages)
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value ?? null)) as T
}

/**
 * 导出某个知识库的 Wiki 状态，供 .kb 保存。
 * 自动页本身不存储（由切片/实体/社区报告实时装配），只保存用户修改和生成状态。
 */
export function exportKbWikiState(kbKey: string): KbWikiStoredState {
  const generated: Record<string, { sourceHash: string; updatedAt: number }> = {}
  for (const [pageId, page] of Object.entries(kbWikiGenerated[kbKey] || {})) {
    generated[pageId] = {
      sourceHash: String(page.sourceHash || ''),
      updatedAt: Number(page.updatedAt) || 0,
    }
  }
  const rules = kbWikiRules[kbKey]
  return {
    version: 1,
    ...(rules ? { rules: { text: rules.text, updatedAt: rules.updatedAt } } : {}),
    overrides: cloneJson(kbWikiOverrides[kbKey] || {}),
    customPages: cloneJson(kbWikiCustomPages[kbKey] || []),
    generated,
    logs: cloneJson(kbWikiLogs[kbKey] || []),
  }
}

/**
 * 合并或替换 .kb 中的 Wiki 状态。
 * 默认按更新时间合并，避免切换版本时丢掉本机尚未保存进 .kb 的 Wiki 修改；
 * replace=true 用于“保存为新版本”时把当前状态完整复制到新版本。
 */
export function importKbWikiState(kbKey: string, raw: any, options: { replace?: boolean } = {}): boolean {
  if (!kbKey || !raw || typeof raw !== 'object' || Number(raw.version) !== 1) return false
  const incomingOverrides = normalizeOverrideMap(raw.overrides)
  const incomingRules = normalizeWikiRules(raw.rules)
  const incomingLogs = normalizeWikiLogs(raw.logs)
  const incomingGenerated = normalizeGeneratedPages(raw.generated)
  const incomingCustom = normalizeCustomPages(raw.customPages)

  if (options.replace) {
    kbWikiOverrides[kbKey] = incomingOverrides
    if (incomingRules) kbWikiRules[kbKey] = incomingRules
    else delete kbWikiRules[kbKey]
    kbWikiLogs[kbKey] = incomingLogs
    kbWikiGenerated[kbKey] = incomingGenerated
    kbWikiCustomPages[kbKey] = incomingCustom
    writeAllWikiStorage()
    return true
  }

  const overrideMap = { ...(kbWikiOverrides[kbKey] || {}) }
  for (const [pageId, item] of Object.entries(incomingOverrides)) {
    const current = overrideMap[pageId]
    if (!current || item.updatedAt >= current.updatedAt) overrideMap[pageId] = item
  }
  kbWikiOverrides[kbKey] = overrideMap

  const currentRules = kbWikiRules[kbKey]
  if (incomingRules && (!currentRules || incomingRules.updatedAt >= currentRules.updatedAt)) {
    kbWikiRules[kbKey] = incomingRules
  }

  const logMap = new Map<string, KbWikiLogEntry>()
  for (const entry of [...(kbWikiLogs[kbKey] || []), ...incomingLogs]) {
    const old = logMap.get(entry.id)
    if (!old || entry.at >= old.at) logMap.set(entry.id, entry)
  }
  kbWikiLogs[kbKey] = [...logMap.values()].sort((a, b) => b.at - a.at).slice(0, MAX_LOG)

  const generatedMap = { ...(kbWikiGenerated[kbKey] || {}) }
  for (const [pageId, item] of Object.entries(incomingGenerated)) {
    const current = generatedMap[pageId]
    if (!current || item.updatedAt >= current.updatedAt) generatedMap[pageId] = item
  }
  kbWikiGenerated[kbKey] = generatedMap

  const seenCustom = new Set((kbWikiCustomPages[kbKey] || []).map((page) => page.id))
  kbWikiCustomPages[kbKey] = [
    ...(kbWikiCustomPages[kbKey] || []),
    ...incomingCustom.filter((page) => !seenCustom.has(page.id)),
  ]
  writeAllWikiStorage()
  return true
}

/** 保存为新版本时，把旧知识库 key 下的 Wiki 状态完整复制到新版本 key。 */
export function copyKbWikiState(fromKey: string, toKey: string): void {
  if (!fromKey || !toKey || fromKey === toKey) return
  importKbWikiState(toKey, exportKbWikiState(fromKey), { replace: true })
}
