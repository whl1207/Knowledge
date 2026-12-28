/**
 * lan-sharing.ts — 局域网知识库共享的主进程授权执行层
 *
 * 事实源由渲染层推送（electron/main/index.ts 的 lan:setShares），但**每一次访问都由这里判定**：
 * - 访客不能通过 /api/kb/* 自行声明身份；必须凭成员令牌解析出成员；
 * - grant 只是「某成员可以访问某份知识库」，实际权限还要经过成员状态与角色封顶；
 * - 列表、读取、检索和访客智能体 kb_search 共用同一套 allowed 结果；
 * - 审计写入 userData 下的 append-only JSONL，方便主机界面查看。
 *
 * 本模块不反向依赖 lan-guest.ts，避免令牌校验与 ACL 相互循环。
 */

import { app } from 'electron'
import * as fs from 'node:fs'
import * as path from 'node:path'
import {
  defaultLanSharingConfig,
  effectiveLanKbPermission,
  lanMemberIsActive,
  newLanId,
  normalizeLanSharingConfig,
  type LanAuditEvent,
  type LanKbContribution,
  type LanKbGrant,
  type LanKbPermission,
  type LanShareMember,
  type LanSharedKb,
  type LanSharingConfig,
} from '@/shared/lanSharing'

let config: LanSharingConfig = defaultLanSharingConfig()
let lastSignature = ''
let auditFileCache: string | null = null
let contributionCache: LanKbContribution[] | null = null
const changeHandlers = new Set<() => void>()

export function setLanSharing(raw: unknown): LanSharingConfig {
  const next = normalizeLanSharingConfig(raw)
  const signature = JSON.stringify(next)
  const changed = signature !== lastSignature
  const prev = config
  const hadConfig = lastSignature !== ''
  config = next
  if (!changed) return config
  lastSignature = signature
  if (hadConfig) logSharingDiff(prev, next)
  for (const fn of Array.from(changeHandlers)) {
    try { fn() } catch (e) { console.warn('[lan-sharing] config listener failed:', e) }
  }
  return config
}

function logSharingDiff(prev: LanSharingConfig, next: LanSharingConfig): void {
  const pm = new Map(prev.members.map((m) => [m.id, m]))
  const nm = new Map(next.members.map((m) => [m.id, m]))
  const pk = new Map(prev.kbs.map((k) => [k.id, k]))
  const nk = new Map(next.kbs.map((k) => [k.id, k]))
  for (const m of next.members) {
    if (!pm.has(m.id)) recordLanAudit({ action: 'member-added', memberId: m.id, memberName: m.name })
  }
  for (const m of prev.members) {
    if (!nm.has(m.id)) recordLanAudit({ action: 'member-removed', memberId: m.id, memberName: m.name })
  }
  for (const kb of next.kbs) {
    if (!pk.has(kb.id)) recordLanAudit({ action: 'kb-shared', kbId: kb.id, kbName: kb.name })
    else if (pk.get(kb.id)?.public !== kb.public) {
      recordLanAudit({
        action: kb.public ? 'kb-public-on' : 'kb-public-off',
        kbId: kb.id,
        kbName: kb.name,
      })
    }
  }
  for (const kb of prev.kbs) {
    if (!nk.has(kb.id)) recordLanAudit({ action: 'kb-unshared', kbId: kb.id, kbName: kb.name })
  }
  const pg = new Map(prev.grants.map((g) => [`${g.memberId}\u0000${g.kbId}`, g]))
  const ng = new Map(next.grants.map((g) => [`${g.memberId}\u0000${g.kbId}`, g]))
  for (const g of next.grants) {
    if (!pg.has(`${g.memberId}\u0000${g.kbId}`)) {
      const member = nm.get(g.memberId)
      const kb = nk.get(g.kbId)
      recordLanAudit({
        action: 'grant-added',
        ...(member ? { memberId: member.id, memberName: member.name } : {}),
        ...(kb ? { kbId: kb.id, kbName: kb.name } : {}),
        detail: `permission=${g.permission}`,
      })
    }
  }
  for (const g of prev.grants) {
    if (!ng.has(`${g.memberId}\u0000${g.kbId}`)) {
      const member = pm.get(g.memberId)
      const kb = pk.get(g.kbId)
      recordLanAudit({
        action: 'grant-removed',
        ...(member ? { memberId: member.id, memberName: member.name } : {}),
        ...(kb ? { kbId: kb.id, kbName: kb.name } : {}),
      })
    }
  }
}

export function getLanSharing(): LanSharingConfig {
  return config
}

export function onLanSharingChanged(fn: () => void): () => void {
  changeHandlers.add(fn)
  return () => changeHandlers.delete(fn)
}

export function findLanMemberById(id: string): LanShareMember | null {
  const key = String(id || '').trim()
  if (!key) return null
  return config.members.find((m) => m.id === key) || null
}

/** 解析成员令牌（禁用 / 过期立即失效；空值绝不匹配） */
export function resolveLanMemberByToken(token: string): LanShareMember | null {
  const key = String(token || '').trim()
  if (!key) return null
  const member = config.members.find((m) => m.token === key)
  return member && lanMemberIsActive(member) ? member : null
}

function permissionFor(member: LanShareMember, kbId: string): LanKbGrant | null {
  return config.grants.find((g) => g.memberId === member.id && g.kbId === kbId) || null
}

/** 主进程校验知识库文件可读性：绝对路径、.kb、真实存在的普通文件 */
export function resolveLanSharedKbFile(kb: LanSharedKb | null | undefined): string | null {
  if (!kb) return null
  const p = String(kb.path || '').trim()
  if (!p || !path.isAbsolute(p) || !p.toLowerCase().endsWith('.kb')) return null
  try {
    const st = fs.statSync(p)
    if (!st.isFile()) return null
    return p
  } catch {
    return null
  }
}

/** 当前调用者可见的知识库：公开知识库对所有人可读；其他知识库需要有效成员授权 */
export function listLanVisibleKbs(memberId?: string | null): Array<{ kb: LanSharedKb; grant: LanKbGrant | null; permission: LanKbPermission; file: string }> {
  const member = memberId ? findLanMemberById(memberId) : null
  const activeMember = member && lanMemberIsActive(member) ? member : null
  const out: Array<{ kb: LanSharedKb; grant: LanKbGrant | null; permission: LanKbPermission; file: string }> = []
  const seen = new Set<string>()
  for (const kb of config.kbs) {
    const grant = activeMember ? permissionFor(activeMember, kb.id) : null
    let permission = activeMember && grant ? effectiveLanKbPermission(activeMember, grant) : null
    if (!permission && kb.public) permission = 'read'
    if (!permission) continue
    const file = resolveLanSharedKbFile(kb)
    if (!file || seen.has(kb.id)) continue
    seen.add(kb.id)
    out.push({ kb, grant, permission, file })
  }
  return out
}

export function lanSharedKbFileForMember(memberId?: string | null, id?: string, name?: string): {
  member: LanShareMember | null
  kb: LanSharedKb
  grant: LanKbGrant | null
  permission: LanKbPermission
  file: string
} | null {
  const member = memberId ? findLanMemberById(memberId) : null
  const activeMember = member && lanMemberIsActive(member) ? member : null
  const wantedId = String(id || '').trim()
  const wantedName = String(name || '').trim()
  const candidates: Array<{ kb: LanSharedKb; grant: LanKbGrant | null; permission: LanKbPermission; file: string }> = []
  for (const kb of config.kbs) {
    if (wantedId && kb.id !== wantedId) continue
    if (!wantedId && wantedName && kb.name !== wantedName) continue
    const grant = activeMember ? permissionFor(activeMember, kb.id) : null
    let permission = activeMember && grant ? effectiveLanKbPermission(activeMember, grant) : null
    if (!permission && kb.public) permission = 'read'
    if (!permission) continue
    const file = resolveLanSharedKbFile(kb)
    if (file) candidates.push({ kb, grant, permission, file })
  }
  // 兼容旧聊天（只存 name）时，名称必须唯一，避免两个同名知识库串权
  if (!wantedId && candidates.length > 1) return null
  const hit = candidates[0]
  if (!hit) return null
  return { member: activeMember, ...hit }
}

/** 当前调用者可见的 .kb 路径（供访客智能体 kb_search 使用；含公开知识库，不含未授权知识库） */
export function lanVisibleKbPaths(memberId?: string | null): string[] {
  return listLanVisibleKbs(memberId).map((x) => x.file)
}

// ---------------------------------------------------------------------------
// 贡献箱：访客只提交到主机；审核和写入工作区由主机界面完成。
// 贡献不直接修改 .kb，避免绕过主机审核和破坏单文件并发写入。
// ---------------------------------------------------------------------------

function contributionsFile(): string {
  return path.join(app.getPath('userData'), 'lan-contributions.json')
}

function loadContributions(): LanKbContribution[] {
  if (contributionCache) return contributionCache
  try {
    const raw = JSON.parse(fs.readFileSync(contributionsFile(), 'utf8'))
    const list = Array.isArray(raw) ? raw : []
    contributionCache = list
      .filter((c: any) => c && typeof c.id === 'string' && typeof c.kbId === 'string' && typeof c.content === 'string')
      .map((c: any): LanKbContribution => ({
        id: c.id,
        kbId: c.kbId,
        kbName: String(c.kbName || ''),
        memberId: String(c.memberId || ''),
        memberName: String(c.memberName || ''),
        title: String(c.title || ''),
        content: String(c.content || ''),
        at: Number(c.at) || 0,
        status: c.status === 'approved' || c.status === 'rejected' ? c.status : 'pending',
        ...(Number(c.reviewedAt) ? { reviewedAt: Number(c.reviewedAt) } : {}),
        ...(typeof c.savedPath === 'string' && c.savedPath ? { savedPath: c.savedPath } : {}),
      }))
  } catch {
    contributionCache = []
  }
  return contributionCache
}

function saveContributions(): void {
  const list = loadContributions()
  // 控制文件增长：保留所有待审核，再保留最近的已处理记录。
  if (list.length > 1000) {
    const pending = list.filter((c) => c.status === 'pending')
    const resolved = list.filter((c) => c.status !== 'pending').slice(-700)
    contributionCache = [...pending, ...resolved].sort((a, b) => a.at - b.at).slice(-1000)
  }
  try {
    const file = contributionsFile()
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(contributionCache || []), 'utf8')
    fs.renameSync(tmp, file)
  } catch (e) {
    console.warn('[lan-sharing] contribution save failed:', e)
  }
}

export function submitLanContribution(input: {
  member: LanShareMember
  kb: LanSharedKb
  title: string
  content: string
}): LanKbContribution {
  const title = String(input.title || '').replace(/\s+/g, ' ').trim().slice(0, 120)
  const body = String(input.content || '').trim()
  if (!title) throw new Error('贡献标题不能为空')
  if (!body) throw new Error('贡献内容不能为空')
  if (body.length > 50_000) throw new Error('贡献内容过长（上限 50,000 字符）')
  const list = loadContributions()
  const pendingMine = list.filter((c) => c.memberId === input.member.id && c.status === 'pending').length
  if (pendingMine >= 10) throw new Error('你有太多待审核贡献，请等待主机处理后再提交')
  if (list.filter((c) => c.status === 'pending').length >= 200) throw new Error('主机的待审核贡献已满，请稍后再试')
  const item: LanKbContribution = {
    id: newLanId('contrib'),
    kbId: input.kb.id,
    kbName: input.kb.name,
    memberId: input.member.id,
    memberName: input.member.name,
    title,
    content: body,
    at: Date.now(),
    status: 'pending',
  }
  list.push(item)
  saveContributions()
  recordLanAudit({
    action: 'kb-contribute',
    memberId: input.member.id,
    memberName: input.member.name,
    kbId: input.kb.id,
    kbName: input.kb.name,
    detail: `title=${title}`,
  })
  return item
}

export function listLanContributions(kbId?: string): LanKbContribution[] {
  const id = String(kbId || '').trim()
  return loadContributions()
    .filter((c) => !id || c.kbId === id)
    .slice()
    .sort((a, b) => b.at - a.at)
}

export function reviewLanContribution(
  id: string,
  status: 'approved' | 'rejected',
  savedPath?: string,
): LanKbContribution | null {
  const item = loadContributions().find((c) => c.id === String(id || ''))
  if (!item || item.status !== 'pending') return null
  item.status = status === 'approved' ? 'approved' : 'rejected'
  item.reviewedAt = Date.now()
  if (status === 'approved' && savedPath) item.savedPath = String(savedPath)
  saveContributions()
  recordLanAudit({
    action: status === 'approved' ? 'kb-contribution-approved' : 'kb-contribution-rejected',
    memberId: item.memberId,
    memberName: item.memberName,
    kbId: item.kbId,
    kbName: item.kbName,
    detail: `title=${item.title}`,
  })
  return item
}

function auditPath(): string {
  if (auditFileCache) return auditFileCache
  auditFileCache = path.join(app.getPath('userData'), 'lan-share-audit.jsonl')
  return auditFileCache
}

export function recordLanAudit(event: Omit<LanAuditEvent, 'at'> & { at?: number }): void {
  try {
    const file = auditPath()
    try {
      const st = fs.statSync(file)
      if (st.size > 3 * 1024 * 1024) {
        const backup = `${file}.1`
        try { fs.rmSync(backup, { force: true }) } catch { /* ignore */ }
        fs.renameSync(file, backup)
      }
    } catch { /* 文件还不存在 */ }
    const row: LanAuditEvent = {
      at: Number(event.at) || Date.now(),
      action: String(event.action || 'unknown'),
      ...(event.memberId ? { memberId: event.memberId } : {}),
      ...(event.memberName ? { memberName: event.memberName } : {}),
      ...(event.kbId ? { kbId: event.kbId } : {}),
      ...(event.kbName ? { kbName: event.kbName } : {}),
      ...(event.detail ? { detail: String(event.detail).slice(0, 500) } : {}),
    }
    fs.appendFileSync(file, JSON.stringify(row) + '\n', 'utf8')
  } catch (e) {
    console.warn('[lan-sharing] audit write failed:', e)
  }
}

export function readLanAudit(limit = 200): LanAuditEvent[] {
  try {
    const raw = fs.readFileSync(auditPath(), 'utf8')
    const rows: LanAuditEvent[] = []
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue
      try {
        const row = JSON.parse(line)
        if (row && typeof row === 'object' && typeof row.action === 'string') rows.push(row)
      } catch { /* 跳过坏行 */ }
    }
    const max = Math.max(1, Math.min(1000, Math.trunc(Number(limit) || 200)))
    return rows.slice(-max).reverse()
  } catch {
    return []
  }
}
