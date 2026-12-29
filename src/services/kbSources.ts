/**
 * kbSources.ts — 网页知识来源的本地注册表与 URL 同步
 *
 * 来源按工作区保存到 localStorage；同步结果写入工作区「网页来源」文件夹，
 * 之后沿用现有文件列表 / 增量更新 / 版本与共享流程。
 */

import { reactive } from 'vue'
import { getPlatform } from '@/platform'
import { htmlToMarkdown } from '@/shared/htmlToMarkdown'
import { normalizeLanKbPath } from '@/shared/lanSharing'
import { normalizeUrlSourceList, sourceIdFor, type KbUrlSource } from '@/shared/kbSources'

const STORAGE_KEY = 'aikm-kb-url-sources-v1'

export const kbUrlSourcesByWorkspace = reactive<Record<string, KbUrlSource[]>>({})

function workspaceKey(workspace: string): string {
  return normalizeLanKbPath(workspace) || '__no_workspace__'
}

function hydrate(): void {
  if (typeof window === 'undefined') return
  try {
    const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}')
    if (!raw || typeof raw !== 'object') return
    for (const [key, list] of Object.entries(raw)) {
      kbUrlSourcesByWorkspace[key] = normalizeUrlSourceList(list)
    }
  } catch { /* 来源注册表损坏不影响知识库本体 */ }
}

hydrate()

function persist(): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(kbUrlSourcesByWorkspace))
  } catch { /* 存储空间不足时保留内存状态 */ }
}

export function listUrlSources(workspace: string): KbUrlSource[] {
  return Array.isArray(kbUrlSourcesByWorkspace[workspaceKey(workspace)])
    ? kbUrlSourcesByWorkspace[workspaceKey(workspace)]
    : []
}

export function addUrlSource(workspace: string, url: string, title = ''): KbUrlSource {
  const clean = String(url || '').trim()
  if (!/^https?:\/\//i.test(clean)) throw new Error('仅支持 http(s) URL')
  const key = workspaceKey(workspace)
  const list = kbUrlSourcesByWorkspace[key] || (kbUrlSourcesByWorkspace[key] = [])
  if (list.some((src) => src.url === clean)) throw new Error('该 URL 已在来源列表中')
  const src: KbUrlSource = {
    id: sourceIdFor(clean),
    kind: 'url',
    workspace,
    title: String(title || '').trim() || clean,
    url: clean,
    syncState: 'idle',
    createdAt: Date.now(),
  }
  list.push(src)
  persist()
  return src
}

export function removeUrlSource(workspace: string, id: string): void {
  const key = workspaceKey(workspace)
  const list = kbUrlSourcesByWorkspace[key]
  if (!list) return
  kbUrlSourcesByWorkspace[key] = list.filter((src) => src.id !== id)
  persist()
}

function safeFileStem(value: string): string {
  return String(value || 'page')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60) || 'page'
}

function titleFromHtml(html: string): string {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  return m ? m[1].replace(/\s+/g, ' ').trim() : ''
}

export async function syncUrlSource(workspace: string, id: string): Promise<KbUrlSource> {
  const list = listUrlSources(workspace)
  const src = list.find((item) => item.id === id)
  if (!src) throw new Error('来源不存在')
  if (!workspace) throw new Error('当前没有打开工作区')
  src.syncState = 'syncing'
  src.lastError = ''
  persist()
  try {
    const res = await fetch(src.url, { headers: { Accept: 'text/html,application/json;q=0.9,*/*;q=0.8' } })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const contentType = String(res.headers.get('content-type') || '')
    const body = await res.text()
    const pageTitle = src.title && src.title !== src.url ? src.title : (titleFromHtml(body) || src.title || src.url)
    let content = body
    if (!contentType.includes('json')) {
      content = htmlToMarkdown(body, { baseUrl: res.url || src.url })
    }
    if (!content.trim()) throw new Error('页面内容为空')
    const sep = workspace.includes('\\') ? '\\' : '/'
    const fileStem = `${safeFileStem(pageTitle)}-${src.id.slice(-6)}`
    const filePath = [workspace.replace(/[\\/]+$/, ''), '网页来源', `${fileStem}.md`].join(sep)
    const now = Date.now()
    const markdown = [
      `# ${pageTitle}`,
      '',
      `> 来源：${src.url}`,
      `> 同步时间：${new Date(now).toLocaleString()}`,
      '',
      content.trim(),
      '',
    ].join('\n')
    const write = await getPlatform().fs.writeText(filePath, markdown)
    if (!write?.success) throw new Error(write?.error || '写入网页来源失败')
    src.title = pageTitle
    src.filePath = filePath
    src.lastSyncAt = now
    src.chars = markdown.length
    src.syncState = 'ok'
    src.lastError = ''
    persist()
    return src
  } catch (e: any) {
    src.syncState = 'error'
    src.lastError = String(e?.message || e)
    persist()
    throw e
  }
}
