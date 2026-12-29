/**
 * kbSources.ts — 知识库数据源模型与健康度判断
 *
 * 初始支持：当前本地工作区 + 网页 URL 来源。网页同步为本地 Markdown 文件，
 * 后续可继续扩展飞书 / Notion 等连接器而不改状态模型。
 */

export type KbSourceKind = 'workspace' | 'url'
export type KbSourceSyncState = 'idle' | 'syncing' | 'ok' | 'error'
export type KbSourceFreshness = 'fresh' | 'stale' | 'severe' | 'unknown'

export interface KbUrlSource {
  id: string
  kind: 'url'
  workspace: string
  title: string
  url: string
  filePath?: string
  syncState: KbSourceSyncState
  lastSyncAt?: number
  lastError?: string
  chars?: number
  createdAt: number
}

export interface KbSourceHealth {
  freshness: KbSourceFreshness
  ageHours: number | null
  coverage: number
  fileCount: number
  blockCount: number
}

/** GBrain 风格的新鲜度阈值：24h 内 fresh，72h 内 stale，更久 severe */
export const KB_SOURCE_FRESH_MS = 24 * 60 * 60 * 1000
export const KB_SOURCE_STALE_MS = 72 * 60 * 60 * 1000

export function sourceFreshness(lastSyncAt: number | undefined | null, now = Date.now()): KbSourceFreshness {
  const ts = Number(lastSyncAt) || 0
  if (!ts) return 'unknown'
  const age = Math.max(0, now - ts)
  if (age < KB_SOURCE_FRESH_MS) return 'fresh'
  if (age < KB_SOURCE_STALE_MS) return 'stale'
  return 'severe'
}

export function sourceHealthOf(input: {
  lastSyncAt?: number
  fileCount?: number
  blockCount?: number
  embeddedCount?: number
}, now = Date.now()): KbSourceHealth {
  const fileCount = Math.max(0, Number(input.fileCount) || 0)
  const blockCount = Math.max(0, Number(input.blockCount) || 0)
  const embeddedCount = Math.max(0, Math.min(blockCount, Number(input.embeddedCount) || 0))
  const coverage = blockCount > 0 ? Math.round((embeddedCount / blockCount) * 100) : 0
  const ts = Number(input.lastSyncAt) || 0
  return {
    freshness: sourceFreshness(ts, now),
    ageHours: ts ? Math.max(0, Math.round((now - ts) / 3600000)) : null,
    coverage,
    fileCount,
    blockCount,
  }
}

export function normalizeUrlSourceList(raw: any): KbUrlSource[] {
  if (!Array.isArray(raw)) return []
  const out: KbUrlSource[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const id = String(item.id || '').trim()
    const url = String(item.url || '').trim()
    if (!id || !url || seen.has(id)) continue
    seen.add(id)
    out.push({
      id,
      kind: 'url',
      workspace: String(item.workspace || ''),
      title: String(item.title || '').trim() || url,
      url,
      ...(item.filePath ? { filePath: String(item.filePath) } : {}),
      syncState: ['idle', 'syncing', 'ok', 'error'].includes(item.syncState) ? item.syncState : 'idle',
      ...(Number(item.lastSyncAt) > 0 ? { lastSyncAt: Number(item.lastSyncAt) } : {}),
      ...(item.lastError ? { lastError: String(item.lastError) } : {}),
      ...(Number(item.chars) > 0 ? { chars: Number(item.chars) } : {}),
      createdAt: Number(item.createdAt) || Date.now(),
    })
  }
  return out.slice(0, 200)
}

export function sourceIdFor(url: string): string {
  const s = String(url || '').trim()
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return `web-${(h >>> 0).toString(36)}-${Date.now().toString(36)}`
}
