/**
 * lanSharing.selftest.ts — 知识库共享授权模型回归
 *
 * 重点：成员令牌必须唯一；过期/禁用即失效；有效权限取最小；
 * 知识库路径规范化只在 Windows 盘符路径上忽略大小写；.kb/.kbdb 永远受保护。
 */

import {
  createLanShareMember,
  defaultLanSharingConfig,
  effectiveLanKbPermission,
  isLanProtectedKbPath,
  lanMemberIsActive,
  newLanSecret,
  normalizeLanKbPath,
  normalizeLanSharingConfig,
  sameLanKbPath,
} from './lanSharing'

export interface LanSharingCase {
  name: string
  ok: boolean
  detail?: string
}

export async function runLanSharingSelfTest(): Promise<LanSharingCase[]> {
  const cases: LanSharingCase[] = []
  const add = (name: string, ok: boolean, detail?: string) => cases.push({ name, ok, ...(detail ? { detail } : {}) })

  const member = createLanShareMember('小王')
  const kb = { id: 'kb-1', path: 'D:\\Docs\\数学.kb', name: '数学.kb', public: false, createdAt: 1 }
  add('默认配置为空且版本为 1', defaultLanSharingConfig().members.length === 0 && defaultLanSharingConfig().version === 1)
  add('新成员带独立长令牌', /^[0-9a-f]{48}$/.test(member.token) && member.role === 'viewer' && lanMemberIsActive(member))
  add('连续两次令牌不同', newLanSecret(24) !== newLanSecret(24))

  const normalized = normalizeLanSharingConfig({
    members: [member, { ...member, id: 'mem-dup-token' }, { id: 'bad', token: '' }],
    kbs: [kb, { ...kb, id: 'kb-dup-path' }],
    grants: [
      { kbId: 'kb-1', memberId: member.id, permission: 'read' },
      { kbId: 'kb-1', memberId: member.id, permission: 'contribute' },
      { kbId: 'kb-missing', memberId: member.id, permission: 'read' },
      { kbId: 'kb-1', memberId: 'mem-missing', permission: 'read' },
    ],
  })
  add('归一化丢弃空令牌/重复成员/重复路径', normalized.members.length === 1 && normalized.kbs.length === 1)
  add('重复授权保留最高权限', normalized.grants.length === 1 && normalized.grants[0].permission === 'contribute')
  add('无效成员或知识库的授权被丢弃', normalized.grants.every((g) => g.kbId === 'kb-1' && g.memberId === member.id))
  add('旧共享数据默认仅成员可访问', normalized.kbs[0]?.public === false)
  add('公开共享标记可持久化', normalizeLanSharingConfig({
    kbs: [{ id: 'pub-1', path: '/data/open.kb', name: 'open.kb', public: true, createdAt: 1 }],
  }).kbs[0]?.public === true)

  const viewer = { ...member, role: 'viewer' as const }
  const contributor = { ...member, role: 'contributor' as const }
  const grantRead = { kbId: 'kb-1', memberId: member.id, permission: 'read' as const }
  const grantContribute = { kbId: 'kb-1', memberId: member.id, permission: 'contribute' as const }
  add('viewer + read → read', effectiveLanKbPermission(viewer, grantRead) === 'read')
  add('viewer + contribute 被成员角色封顶为 read', effectiveLanKbPermission(viewer, grantContribute) === 'read')
  add('contributor + contribute → contribute', effectiveLanKbPermission(contributor, grantContribute) === 'contribute')
  add('禁用成员立即无权限', effectiveLanKbPermission({ ...viewer, disabled: true }, grantRead) === null)
  add('过期成员立即无权限', effectiveLanKbPermission({ ...viewer, expiresAt: Date.now() - 1000 }, grantRead) === null, 'expired')
  add('未来到期仍有效', effectiveLanKbPermission({ ...viewer, expiresAt: Date.now() + 60_000 }, grantRead) === 'read')

  add('Windows 路径忽略大小写/斜杠/末尾分隔符',
    sameLanKbPath('D:\\Docs\\数学.kb', 'd:/docs/数学.kb/'))
  add('Windows 盘符根不会丢斜杠', normalizeLanKbPath('D:\\') === 'd:/')
  add('POSIX 路径大小写敏感', !sameLanKbPath('/data/A.kb', '/data/a.kb'))
  add('.kb / .kbdb 及 WAL 旁路文件受保护',
    isLanProtectedKbPath('a.kb') && isLanProtectedKbPath('a.KBDB') && isLanProtectedKbPath('a.kbdb-wal')
    && !isLanProtectedKbPath('a.md'))

  return cases
}
