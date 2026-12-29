/** 知识库文件管理：角色分类、处理状态、导入/转换队列与内容指纹的纯逻辑。 */

export type KbFileRole = 'original' | 'converted' | 'note' | 'derived' | 'archive'
export type KbFileJobKind = 'import' | 'convert' | 'rename' | 'relink' | 'check' | 'links'
export type KbFileJobStatus = 'queued' | 'running' | 'success' | 'failed' | 'skipped'
export type KbFileChangeType = '' | 'added' | 'modified' | 'deleted'
export type KbFileHealthLevel = 'ok' | 'info' | 'warn' | 'error'
export type KbFileHistoryType =
  | 'imported' | 'converted' | 'conversion-checked' | 'conversion-updated'
  | 'conversion-kept' | 'conversion-conflict' | 'renamed' | 'relinked'
  | 'revision-restored'
  | 'links-repaired' | 'missing-ignored' | 'missing-restored'
  | 'external-modified' | 'discovered' | 'missing' | 'error'

export interface KbFileHistoryEvent {
  id: string
  at: number
  type: KbFileHistoryType
  message: string
  detail?: string
  fromPath?: string
  toPath?: string
  count?: number
  size?: number
  mtime?: number
  hash?: string
}

/** 文档级内容快照；用于版本差异与回滚，随 .kb 保存（限最近若干份）。 */
export interface KbFileRevision {
  id: string
  at: number
  content: string
  hash?: string
  reason: string
  sourcePath?: string
  size?: number
}

export interface KbFileRecord {
  role?: KbFileRole
  /** 原始导入来源（副本在知识库目录中的相对/绝对路径作为 key） */
  originPath?: string
  /** 由哪个原始 PDF/Word 转换而来 */
  derivedFrom?: string
  /** 导入时的来源内容指纹 */
  sourceHash?: string
  sourceSize?: number
  sourceMtime?: number
  /** 上次生成转换稿时的来源指纹与 Markdown 指纹 */
  generatedHash?: string
  generatedAt?: number
  importedAt?: number
  updatedAt?: number
  /** 重新转换前的旧稿备份（仅最近一份，随 .kb 保存） */
  backupContent?: string
  backupAt?: number
  /** 用户明确保留当前稿时记录的来源版本，来源再变化会重新提示 */
  dismissedSourceHash?: string
  conversionStatus?: 'current' | 'changed' | 'conflict' | 'unchecked'
  lastError?: string
  ignoredMissing?: boolean
  /** 文件级时间线（最新在前，随 .kb 保存，只保留最近若干条）。 */
  history?: KbFileHistoryEvent[]
  /** 文档内容修订（最新在前；与时间线互补，可预览差异并回滚）。 */
  revisions?: KbFileRevision[]
}

export type KbFileRegistry = Record<string, KbFileRecord>

export interface KbFileJob {
  id: string
  kind: KbFileJobKind
  name: string
  status: KbFileJobStatus
  message: string
  sourcePath?: string
  targetPath?: string
  at: number
  endedAt?: number
  retryable?: boolean
}

export interface KbFileHealthState {
  key: string
  level: KbFileHealthLevel
  label: string
  labelEn: string
}

export const KB_FILE_ROLE_LABELS: Record<KbFileRole, { zh: string; en: string; icon: string }> = {
  original: { zh: '原始', en: 'Source', icon: 'fa-file-o' },
  converted: { zh: '转换稿', en: 'Converted', icon: 'fa-file-code-o' },
  note: { zh: '笔记', en: 'Note', icon: 'fa-pencil' },
  derived: { zh: '派生', en: 'Derived', icon: 'fa-magic' },
  archive: { zh: '归档', en: 'Archived', icon: 'fa-archive' },
}

export const KB_FILE_HISTORY_META: Record<KbFileHistoryType, { zh: string; en: string; icon: string }> = {
  imported: { zh: '导入', en: 'Imported', icon: 'fa-download' },
  converted: { zh: '转换稿生成', en: 'Converted', icon: 'fa-file-code-o' },
  'conversion-checked': { zh: '检查源文档', en: 'Source checked', icon: 'fa-refresh' },
  'conversion-updated': { zh: '更新转换稿', en: 'Converted note updated', icon: 'fa-save' },
  'conversion-kept': { zh: '保留当前笔记', en: 'Note kept', icon: 'fa-shield' },
  'revision-restored': { zh: '回滚到历史版本', en: 'Restored revision', icon: 'fa-undo' },
  'conversion-conflict': { zh: '发现源文档差异', en: 'Source difference found', icon: 'fa-code-fork' },
  renamed: { zh: '重命名', en: 'Renamed', icon: 'fa-i-cursor' },
  relinked: { zh: '重新定位', en: 'Relinked', icon: 'fa-folder-open-o' },
  'links-repaired': { zh: '修复内部链接', en: 'Links repaired', icon: 'fa-link' },
  'missing-ignored': { zh: '忽略缺失提醒', en: 'Missing reminder ignored', icon: 'fa-ban' },
  'missing-restored': { zh: '恢复缺失提醒', en: 'Missing reminder restored', icon: 'fa-undo' },
  'external-modified': { zh: '外部修改', en: 'Modified externally', icon: 'fa-pencil-square-o' },
  discovered: { zh: '发现新文件', en: 'File discovered', icon: 'fa-plus-circle' },
  missing: { zh: '文件缺失', en: 'File missing', icon: 'fa-chain-broken' },
  error: { zh: '处理失败', en: 'Failed', icon: 'fa-exclamation-circle' },
}

let historyEventSeq = 0

/** 构造一条文件历史事件（不修改记录）。 */
export function makeKbHistoryEvent(
  type: KbFileHistoryType,
  message: string,
  extra: Partial<Omit<KbFileHistoryEvent, 'id' | 'type' | 'message'>> = {},
): KbFileHistoryEvent {
  const at = typeof extra.at === 'number' ? extra.at : Date.now()
  return { id: `fh-${at.toString(36)}-${++historyEventSeq}`, at, type, message, ...extra }
}

/** 向记录追加历史事件，最新在前并限制总条数。 */
export function appendKbFileHistory(
  record: KbFileRecord | null | undefined,
  event: KbFileHistoryEvent,
  maxEvents = 80,
): KbFileHistoryEvent[] {
  const prev = Array.isArray(record?.history) ? record!.history! : []
  return [event, ...prev].slice(0, Math.max(1, maxEvents))
}

/** 追加内容快照：最多 8 份、总字符约 4M；至少保留最新一份。 */
export function appendKbFileRevision(
  record: KbFileRecord | null | undefined,
  revision: KbFileRevision,
  maxRevisions = 8,
  maxTotalChars = 4_000_000,
): KbFileRevision[] {
  const next = [revision, ...(Array.isArray(record?.revisions) ? record!.revisions! : [])]
  let total = 0
  const out: KbFileRevision[] = []
  for (const rev of next) {
    const len = String(rev?.content || '').length
    if (out.length >= maxRevisions) break
    if (out.length > 0 && total + len > maxTotalChars) break
    out.push(rev)
    total += len
  }
  return out
}

export interface KbPathMapping {
  oldPath: string
  newPath: string
}

function normalizeFsPath(path: string): string {
  let s = String(path || '').replace(/\\/g, '/').replace(/\/+/g, '/')
  let prefix = ''
  const drive = s.match(/^[A-Za-z]:/)
  if (drive) { prefix = drive[0]; s = s.slice(prefix.length) }
  const absolute = s.startsWith('/')
  const parts: string[] = []
  for (const seg of s.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (parts.length && parts[parts.length - 1] !== '..') parts.pop()
      else if (!absolute && !prefix) parts.push('..')
    } else parts.push(seg)
  }
  return prefix + (absolute ? '/' : '') + parts.join('/')
}

function relativeDirPath(fromDir: string, toPath: string): string {
  const a = normalizeFsPath(fromDir).split('/')
  const b = normalizeFsPath(toPath).split('/')
  if ((a[0] || '').toLowerCase() !== (b[0] || '').toLowerCase()) return normalizeFsPath(toPath)
  let i = 0
  while (i < a.length && i < b.length && a[i].toLowerCase() === b[i].toLowerCase()) i++
  const ups = new Array(Math.max(0, a.length - i)).fill('..')
  return [...ups, ...b.slice(i)].join('/') || kbFileBaseName(toPath)
}

function stripLastExt(path: string): string {
  const slash = path.lastIndexOf('/')
  const dot = path.lastIndexOf('.')
  return dot > slash + 1 ? path.slice(0, dot) : path
}

function resolveLinkTarget(rootPath: string, baseDir: string, target: string): string {
  const t = String(target || '').replace(/\\/g, '/')
  if (/^[A-Za-z]:\//.test(t)) return normalizeFsPath(t)
  if (t.startsWith('/')) return normalizeFsPath(`${rootPath}/${t.replace(/^\/+/, '')}`)
  return normalizeFsPath(`${baseDir}/${t}`)
}

/**
 * 深度替换对象/数组中的旧文件路径字符串（精确匹配归一化路径，保留历史字段）。
 * 用于重命名后同步切片、实体、问题等内部引用；Map 的 key 需由调用方单独重建。
 */
export function replaceKbPathStringsDeep(
  value: any,
  mappings: KbPathMapping[],
  seen?: WeakSet<object>,
  byOldKey?: Map<string, KbPathMapping>,
): number {
  if (!value || typeof value !== 'object') return 0
  const visited = seen || new WeakSet<object>()
  if (visited.has(value)) return 0
  visited.add(value)
  const lookup = byOldKey || new Map(mappings.map((m) => [kbFileKey(m.oldPath), m]))
  let count = 0
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const v = value[i]
      if (typeof v === 'string') {
        const m = lookup.get(kbFileKey(v))
        if (m) { value[i] = m.newPath; count++ }
      } else {
        count += replaceKbPathStringsDeep(v, mappings, visited, lookup)
      }
    }
    return count
  }
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) return 0
  for (const key of Object.keys(value)) {
    if (key === 'history' || key === 'fromPath' || key === 'toPath') continue
    const v = value[key]
    if (typeof v === 'string') {
      const m = lookup.get(kbFileKey(v))
      if (m) { value[key] = m.newPath; count++ }
    } else if (v && typeof v === 'object') {
      count += replaceKbPathStringsDeep(v, mappings, visited, lookup)
    }
  }
  return count
}

interface MarkdownLinkContext {
  rootPath: string
  baseDir: string
  byOldKey: Map<string, KbPathMapping>
  mappings: KbPathMapping[]
}

function rewriteMarkdownTarget(raw: string, ctx: MarkdownLinkContext): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  // 外部链接、协议链接、纯锚点不处理
  if (/^(?:[A-Za-z][A-Za-z0-9+.-]+:|#|\/\/)/.test(trimmed)) return null
  let angle = false
  let work = trimmed
  if (work.startsWith('<') && work.endsWith('>')) { angle = true; work = work.slice(1, -1) }
  const m = work.match(/^([^?#]*)([?#][\s\S]*)?$/)
  if (!m || !m[1]) return null
  const pathPart = m[1]
  const suffix = m[2] || ''
  let decoded = pathPart
  try { decoded = decodeURIComponent(pathPart) } catch { /* 保留原始写法 */ }
  const rootRelative = decoded.startsWith('/')
  const resolved = rootRelative
    ? normalizeFsPath(`${ctx.rootPath}/${decoded.replace(/^\/+/, '')}`)
    : normalizeFsPath(`${ctx.baseDir}/${decoded}`)
  const hadExt = /\.[A-Za-z0-9]+$/.test(pathPart)
  const mapping = ctx.byOldKey.get(kbFileKey(resolved)) || (!hadExt ? ctx.byOldKey.get(kbFileKey(resolved + '.md')) : undefined)
  if (!mapping) return null
  let next = relativeDirPath(rootRelative ? ctx.rootPath : ctx.baseDir, mapping.newPath)
  if (!hadExt) next = stripLastExt(next)
  if (rootRelative) next = '/' + next
  else if (pathPart.startsWith('./') && !next.startsWith('.') && !next.startsWith('/')) next = './' + next
  if (!angle && (/%[0-9A-Fa-f]{2}/.test(pathPart) || /\s/.test(next))) next = encodeURI(next)
  return angle ? `<${next}${suffix}>` : next + suffix
}

function rewriteWikiTarget(target: string, ctx: MarkdownLinkContext): string | null {
  const raw = target.trim().replace(/\\/g, '/')
  if (!raw) return null
  const hadExt = /\.[A-Za-z0-9]+$/.test(raw)
  let candidates: KbPathMapping[] = []
  if (raw.includes('/')) {
    const relativeStyle = raw.startsWith('./') || raw.startsWith('../')
    const keys: string[] = []
    const bases = relativeStyle ? [ctx.baseDir] : [ctx.rootPath, ctx.baseDir]
    for (const base of bases) {
      const p = resolveLinkTarget(ctx.rootPath, base, raw.replace(/^\/+/, ''))
      keys.push(kbFileKey(p))
      if (!hadExt) keys.push(kbFileKey(p + '.md'))
    }
    for (const k of keys) {
      if (ctx.byOldKey.has(k)) { candidates = [ctx.byOldKey.get(k)!]; break }
    }
  } else {
    const lower = raw.toLowerCase()
    candidates = ctx.mappings.filter((m) => {
      const base = kbFileBaseName(m.oldPath).toLowerCase()
      const stem = kbFileStem(m.oldPath).toLowerCase()
      return hadExt ? base === lower : (base === lower || stem === lower)
    })
  }
  if (!candidates.length) return null
  if (!hadExt) {
    const md = candidates.filter((m) => kbFileExtension(m.newPath) === '.md')
    if (md.length) candidates = md
  }
  const targets = new Set(candidates.map((m) => kbFileKey(m.newPath)))
  if (targets.size !== 1) return null // 同名多文件时不做有歧义的改写
  const mapping = candidates[0]
  if (raw.includes('/')) {
    const relativeStyle = raw.startsWith('./') || raw.startsWith('../')
    let next = relativeDirPath(relativeStyle ? ctx.baseDir : ctx.rootPath, mapping.newPath)
    if (!hadExt) next = stripLastExt(next)
    if (relativeStyle && raw.startsWith('./') && !next.startsWith('.')) next = './' + next
    return next
  }
  const base = kbFileBaseName(mapping.newPath)
  return hadExt ? base : stripLastExt(base)
}

/**
 * 重命名后修复 Markdown 文件里的内部链接：
 * - 标准链接 / 图片 / 引用定义（相对路径、知识库根路径，保留锚点、查询与标题）；
 * - [[wikilink]] / ![[embed]]（保留 #heading 与 |alias）；
 * - 跳过代码围栏与行内代码。
 */
export function rewriteKbMarkdownLinks(
  content: string,
  mappings: KbPathMapping[],
  rootPath: string,
  sourcePath: string,
): { content: string; count: number } {
  if (!content || !mappings.length) return { content, count: 0 }
  const ctx: MarkdownLinkContext = {
    rootPath: normalizeFsPath(rootPath),
    baseDir: normalizeFsPath(String(sourcePath || '').replace(/\/[^/]*$/, '')),
    byOldKey: new Map(mappings.map((m) => [kbFileKey(m.oldPath), m])),
    mappings,
  }
  let count = 0
  let fence: { char: string; len: number } | null = null
  const rewritePart = (part: string): string => {
    let out = part.replace(/(!?\[[^\]\n]*\]\()([^)\n]+)(\))/g, (whole, pre: string, inner: string, post: string) => {
      const mm = inner.match(/^(\s*)(<[^>]*>|\S+)([\s\S]*)$/)
      if (!mm) return whole
      const next = rewriteMarkdownTarget(mm[2], ctx)
      if (next == null) return whole
      count++
      return pre + mm[1] + next + mm[3] + post
    })
    out = out.replace(/(!?\[\[)([^\]\n|#]*)(#[^\]\n|]*)?(\|[^\]\n]*)?(\]\])/g, (whole, pre: string, target: string, anchor = '', alias = '', post: string) => {
      const next = rewriteWikiTarget(target, ctx)
      if (next == null) return whole
      count++
      return pre + next + anchor + alias + post
    })
    return out
  }
  const lines = content.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/)
    if (fenceMatch) {
      const marker = fenceMatch[1]
      if (!fence) fence = { char: marker[0], len: marker.length }
      else if (marker[0] === fence.char && marker.length >= fence.len) fence = null
      continue
    }
    if (fence) continue
    if (/^\s*\[[^\]]+\]:\s*/.test(line)) {
      lines[i] = line.replace(/^(\s*\[[^\]]+\]:\s*)(\S+)([\s\S]*)$/, (whole, pre: string, target: string, rest: string) => {
        const next = rewriteMarkdownTarget(target, ctx)
        if (next == null) return whole
        count++
        return pre + next + rest
      })
      continue
    }
    // 行内代码不处理
    const parts = line.split(/(`+[^`]*`+)/g)
    lines[i] = parts.map((part) => /^`+[^`]*`+$/.test(part) ? part : rewritePart(part)).join('')
  }
  return { content: lines.join('\n'), count }
}

/** 归一化路径：只用做 key / 比较，不用于写盘。 */
export function kbFileKey(path: any): string {
  return String(path || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

export function kbFileBaseName(path: any): string {
  return String(path || '').replace(/\\/g, '/').split('/').pop() || ''
}

export function kbFileStem(path: any): string {
  const base = kbFileBaseName(path)
  const i = base.lastIndexOf('.')
  return i > 0 ? base.slice(0, i) : base
}

export function kbFileExtension(path: any): string {
  const base = kbFileBaseName(path)
  const i = base.lastIndexOf('.')
  return i > 0 ? base.slice(i).toLowerCase() : ''
}

/** 判断 child 是否位于 root 内（同一文件或子路径）。 */
export function kbPathInsideRoot(root: any, child: any): boolean {
  const r = kbFileKey(root)
  const c = kbFileKey(child)
  if (!r || !c) return false
  return c === r || c.startsWith(r + '/')
}

/** 对二进制内容计算稳定指纹（FNV-1a + djb2 两个 32 位拼合，非安全哈希）。 */
export function kbBytesHash(bytes: Uint8Array | ArrayLike<number>): string {
  let h1 = 0x811c9dc5
  let h2 = 5381
  for (let i = 0; i < bytes.length; i++) {
    const c = Number(bytes[i]) & 0xff
    h1 ^= c
    h1 = Math.imul(h1, 0x01000193)
    h2 = ((h2 << 5) + h2 + c) | 0
  }
  return (h1 >>> 0).toString(16) + '-' + (h2 >>> 0).toString(16)
}

export function kbTextHash(text: string): string {
  let h1 = 0x811c9dc5
  let h2 = 5381
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i) & 0xffff
    h1 ^= c
    h1 = Math.imul(h1, 0x01000193)
    h2 = ((h2 << 5) + h2 + c) | 0
  }
  return (h1 >>> 0).toString(16) + '-' + (h2 >>> 0).toString(16)
}

/** 文件角色：显式记录优先；否则 .md 若存在同名原始文档则视为转换稿，其余是人工笔记。 */
export function classifyKbFileRole(file: any, allFiles: any[], registry?: KbFileRegistry | null): KbFileRole {
  const rec = registry?.[kbFileKey(file?.path)]
  if (rec?.role === 'archive' || rec?.role === 'derived') return rec.role
  const ext = String(file?.extension || kbFileExtension(file?.path)).toLowerCase()
  if (ext !== '.md') return 'original'
  if (rec?.role === 'converted' || rec?.derivedFrom) return 'converted'
  if (rec?.role === 'note') return 'note'
  const stem = kbFileStem(file?.path).toLowerCase()
  const dir = String(file?.path || '').replace(/\\/g, '/').replace(/\/[^/]*$/, '').toLowerCase()
  const hasSource = (allFiles || []).some((f: any) => {
    const otherPath = String(f?.path || '').replace(/\\/g, '/')
    if (kbFileKey(otherPath) === kbFileKey(file?.path)) return false
    const otherExt = String(f?.extension || kbFileExtension(otherPath)).toLowerCase()
    if (otherExt === '.md' || !otherExt) return false
    const sameDir = otherPath.replace(/\/[^/]*$/, '').toLowerCase() === dir
    return sameDir && kbFileStem(otherPath).toLowerCase() === stem
  })
  return hasSource ? 'converted' : 'note'
}

export interface KbFileHealthInput {
  extension: string
  role: KbFileRole
  sliceCount: number
  embeddedCount: number
  hasSummary: boolean
  changeType?: KbFileChangeType
  hasMarkdownPair?: boolean
  convertible?: boolean
  record?: KbFileRecord | null
}

/** 生成给文件行显示的健康状态；只表示派生索引的当前状态，不会修改文件。 */
export function computeKbFileHealth(input: KbFileHealthInput): KbFileHealthState[] {
  const states: KbFileHealthState[] = []
  const push = (key: string, level: KbFileHealthLevel, label: string, labelEn: string) => states.push({ key, level, label, labelEn })
  if (input.role === 'archive') { push('archived', 'info', '已归档', 'Archived'); return states }
  if (input.record?.lastError) push('failed', 'error', '处理失败', 'Failed')
  if (input.record?.conversionStatus === 'conflict') push('conflict', 'warn', '转换稿有人工修改', 'Edited draft')
  else if (input.record?.conversionStatus === 'changed') push('outdated', 'warn', '原文档已变化', 'Source changed')

  const ext = String(input.extension || '').toLowerCase()
  if (ext !== '.md') {
    if (input.convertible && !input.hasMarkdownPair) push('needs-conversion', 'warn', '待转换', 'Needs conversion')
    else if (!input.hasMarkdownPair && ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif'].includes(ext)) push('needs-manual-md', 'warn', '缺同名 md', 'No .md pair')
    else push('source', 'info', '原始文件', 'Source file')
    if (input.changeType === 'added' || input.changeType === 'modified') push('changed', 'info', '源文件已变化', 'Source changed')
    return states
  }

  if (input.sliceCount === 0) push('not-sliced', 'warn', '未切片', 'Not sliced')
  else {
    if (input.embeddedCount < input.sliceCount) push('partial-vectors', 'warn', '向量未完成', 'Vectors pending')
    if (!input.hasSummary) push('no-summary', 'info', '缺摘要', 'No summary')
    if (input.embeddedCount >= input.sliceCount && input.hasSummary) push('ready', 'ok', '已入库', 'Ready')
  }
  if (input.changeType === 'modified' || input.changeType === 'added') push('changed', 'info', '待增量更新', 'Needs incremental update')
  return states
}

/** 选择保留当前笔记后，记录被忽略的来源版本，避免同一版本反复提醒。 */
export function dismissConversionChange(record: KbFileRecord, sourceHash: string): KbFileRecord {
  return { ...record, dismissedSourceHash: sourceHash, conversionStatus: 'current', updatedAt: Date.now() }
}

/** 简单行级差异摘要（只用于预览提示，不渲染完整 diff）。 */
export function textDiffStats(oldText: string, newText: string): { oldLines: number; newLines: number; oldChars: number; newChars: number; changed: boolean } {
  const a = String(oldText || '').replace(/\r\n/g, '\n')
  const b = String(newText || '').replace(/\r\n/g, '\n')
  return {
    oldLines: a ? a.split('\n').length : 0,
    newLines: b ? b.split('\n').length : 0,
    oldChars: a.length,
    newChars: b.length,
    changed: a !== b,
  }
}
