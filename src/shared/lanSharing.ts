/**
 * lanSharing.ts — 局域网知识库共享的授权模型（渲染层 / 主进程共用）
 *
 * 与「访客能力策略」分开：
 * - LanGuestPolicy 决定访客能用哪些模式、工具、模型，是**能不能做**；
 * - LanSharingConfig 决定某个成员能访问哪份知识库，是**能看什么**。
 *
 * 权限模型刻意保持简单（AI-KM 是本地桌面应用，没有多租户）：
 *   Host Owner → LAN 成员 → 知识库授权（grant）
 * 有效权限 = 成员能力封顶与知识库授权取最小。当前知识库 API 只读，
 * `contribute` 先作为未来写入协作的权限位保留，不会自动获得写入能力。
 */

export type LanMemberRole = 'viewer' | 'contributor'
export type LanKbPermission = 'read' | 'contribute'

export interface LanShareMember {
  id: string
  name: string
  /** 每成员独立令牌；用于邀请链接与成员身份识别，不与其他成员共用 */
  token: string
  role: LanMemberRole
  disabled: boolean
  createdAt: number
  /** 过期时间（毫秒时间戳）；缺省 / 0 表示永久 */
  expiresAt?: number
}

export interface LanSharedKb {
  /** 授权单位：稳定 ID；不是文件名，也不随版本变化 */
  id: string
  /** 主机侧实际保存的 .kb 路径 */
  path: string
  name: string
  /** true = 所有能访问主机终端地址的访客可只读，无需成员令牌；false = 仅授权成员 */
  public: boolean
  createdAt: number
}

export interface LanKbGrant {
  kbId: string
  memberId: string
  permission: LanKbPermission
}

export interface LanSharingConfig {
  version: 1
  members: LanShareMember[]
  kbs: LanSharedKb[]
  grants: LanKbGrant[]
}

export interface LanAuditEvent {
  at: number
  action: string
  memberId?: string
  memberName?: string
  kbId?: string
  kbName?: string
  detail?: string
}

/** 成员提交的知识库贡献（主机审核，访客不能直接写 .kb） */
export interface LanKbContribution {
  id: string
  kbId: string
  kbName: string
  memberId: string
  memberName: string
  title: string
  content: string
  at: number
  status: 'pending' | 'approved' | 'rejected'
  reviewedAt?: number
  /** 主机批准后写入工作区的文件路径 */
  savedPath?: string
}

const MAX_MEMBERS = 200
const MAX_KBS = 500
const MAX_GRANTS = 5000

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function timestamp(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0
}

export function defaultLanSharingConfig(): LanSharingConfig {
  return { version: 1, members: [], kbs: [], grants: [] }
}

export function newLanSecret(bytes = 24): string {
  const n = Math.max(8, Math.min(64, Math.trunc(Number(bytes) || 24)))
  const c = (globalThis as any).crypto
  if (c?.getRandomValues) {
    const buf = new Uint8Array(n)
    c.getRandomValues(buf)
    return Array.from(buf, (b: number) => b.toString(16).padStart(2, '0')).join('')
  }
  // 极旧运行时的兜底；Electron / 现代浏览器始终走系统安全随机源
  let out = ''
  while (out.length < n * 2) out += Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, '0')
  return out.slice(0, n * 2)
}

export function newLanId(prefix = 'id'): string {
  return `${prefix}-${Date.now().toString(36)}-${newLanSecret(6)}`
}

export function createLanShareMember(name: string, opts?: {
  role?: LanMemberRole
  expiresAt?: number
  token?: string
}): LanShareMember {
  return {
    id: newLanId('mem'),
    name: str(name) || '成员',
    token: str(opts?.token) || newLanSecret(24),
    role: opts?.role === 'contributor' ? 'contributor' : 'viewer',
    disabled: false,
    createdAt: Date.now(),
    ...(timestamp(opts?.expiresAt) ? { expiresAt: timestamp(opts?.expiresAt) } : {}),
  }
}

/** 路径比较口径：Windows 盘符路径大小写不敏感；统一斜杠并去掉末尾分隔符 */
export function normalizeLanKbPath(value: string): string {
  let s = String(value || '').trim().replace(/\\/g, '/')
  if (!s) return ''
  if (/^[A-Za-z]:\/+$/.test(s)) s = s.slice(0, 2) + '/'
  else s = s.replace(/\/+$/, '')
  return /^[A-Za-z]:\//.test(s) ? s.toLowerCase() : s
}

export function sameLanKbPath(a: string, b: string): boolean {
  const na = normalizeLanKbPath(a)
  return !!na && na === normalizeLanKbPath(b)
}

/** 知识库数据及其 SQLite 向量库旁路文件不允许通过「访客文件」通道读写 */
export function isLanProtectedKbPath(value: string): boolean {
  const s = String(value || '').toLowerCase()
  return s.endsWith('.kb') || s.endsWith('.kbdb') || s.endsWith('.kbdb-wal') || s.endsWith('.kbdb-shm')
}

function nameFromPath(value: string): string {
  const s = normalizeLanKbPath(value)
  if (!s) return ''
  const parts = s.split('/').filter(Boolean)
  return parts[parts.length - 1] || s
}

function permissionRank(value: LanKbPermission): number {
  return value === 'contribute' ? 2 : 1
}

export function normalizeLanSharingConfig(raw: unknown): LanSharingConfig {
  const src: any = raw && typeof raw === 'object' ? raw : {}
  const out: LanSharingConfig = defaultLanSharingConfig()

  const memberIds = new Set<string>()
  const memberTokens = new Set<string>()
  for (const item of Array.isArray(src.members) ? src.members : []) {
    if (out.members.length >= MAX_MEMBERS) break
    if (!item || typeof item !== 'object') continue
    const id = str(item.id)
    const token = str(item.token)
    if (!id || !token) continue
    if (memberIds.has(id) || memberTokens.has(token)) continue
    memberIds.add(id)
    memberTokens.add(token)
    const expiresAt = timestamp(item.expiresAt)
    out.members.push({
      id,
      name: str(item.name) || `成员 ${out.members.length + 1}`,
      token,
      role: item.role === 'contributor' ? 'contributor' : 'viewer',
      disabled: item.disabled === true,
      createdAt: timestamp(item.createdAt) || Date.now(),
      ...(expiresAt ? { expiresAt } : {}),
    })
  }

  const kbIds = new Set<string>()
  const kbPaths = new Set<string>()
  for (const item of Array.isArray(src.kbs) ? src.kbs : []) {
    if (out.kbs.length >= MAX_KBS) break
    if (!item || typeof item !== 'object') continue
    const id = str(item.id)
    const p = str(item.path)
    const norm = normalizeLanKbPath(p)
    if (!id || !norm) continue
    if (kbIds.has(id) || kbPaths.has(norm)) continue
    kbIds.add(id)
    kbPaths.add(norm)
    out.kbs.push({
      id,
      path: p,
      name: str(item.name) || nameFromPath(p),
      public: item.public === true,
      createdAt: timestamp(item.createdAt) || Date.now(),
    })
  }

  const grantMap = new Map<string, LanKbGrant>()
  for (const item of Array.isArray(src.grants) ? src.grants : []) {
    if (!item || typeof item !== 'object') continue
    const kbId = str(item.kbId)
    const memberId = str(item.memberId)
    if (!kbIds.has(kbId) || !memberIds.has(memberId)) continue
    const permission: LanKbPermission = item.permission === 'contribute' ? 'contribute' : 'read'
    const key = `${memberId}\u0000${kbId}`
    const prev = grantMap.get(key)
    if (!prev || permissionRank(permission) > permissionRank(prev.permission)) {
      grantMap.set(key, { kbId, memberId, permission })
    }
    if (grantMap.size >= MAX_GRANTS) break
  }
  out.grants = Array.from(grantMap.values())
  return out
}

export function lanMemberIsActive(member: LanShareMember | null | undefined, now = Date.now()): boolean {
  if (!member || member.disabled === true) return false
  const expiresAt = timestamp(member.expiresAt)
  return !expiresAt || expiresAt > now
}

/**
 * 有效知识库权限 = grant 与成员能力封顶取最小。
 * 成员是 viewer 时即使 grant 写成 contribute，也只能读。
 */
export function effectiveLanKbPermission(
  member: LanShareMember | null | undefined,
  grant: LanKbGrant | null | undefined,
): LanKbPermission | null {
  if (!lanMemberIsActive(member) || !member || !grant) return null
  if (grant.permission === 'contribute' && member.role === 'contributor') return 'contribute'
  return 'read'
}
