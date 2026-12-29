<!-- KbSharePanel.vue — 版本与共享页里的内嵌知识库共享面板（主机侧） -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { usestore } from '@/store'
import { getPlatform } from '@/platform'
import { pushLanSharing } from '@/platform/lanGuestSync'
import {
  createLanShareMember,
  effectiveLanKbPermission,
  lanMemberIsActive,
  newLanId,
  sameLanKbPath,
  type LanAuditEvent,
  type LanKbContribution,
  type LanKbGrant,
  type LanShareMember,
  type LanSharingConfig,
} from '@/shared/lanSharing'

defineOptions({ name: 'KbSharePanel' })

const props = defineProps<{
  kbPath: string
  kbName: string
}>()

const store = usestore()
const zh = computed(() => store.locales === 'zh')
const txt = (cn: string, en: string) => zh.value ? cn : en

const sharing = computed<LanSharingConfig>(() => (store.lan?.sharing || {
  version: 1,
  members: [],
  kbs: [],
  grants: [],
}) as LanSharingConfig)
const currentShare = computed(() => {
  if (!props.kbPath) return undefined
  return sharing.value.kbs.find((kb) => sameLanKbPath(kb.path, props.kbPath))
})
const grants = computed(() => {
  const id = currentShare.value?.id
  return id ? sharing.value.grants.filter((g) => g.kbId === id) : []
})
const availableMembers = computed(() => {
  const ids = new Set(grants.value.map((g) => g.memberId))
  return sharing.value.members.filter((m) => !ids.has(m.id) && lanMemberIsActive(m))
})
const allMembers = computed(() => {
  const grantByMember = new Map(grants.value.map((g) => [g.memberId, g]))
  return sharing.value.members.map((member) => {
    const memberGrants = sharing.value.grants.filter((g) => g.memberId === member.id)
    const names = memberGrants
      .map((g) => sharing.value.kbs.find((kb) => kb.id === g.kbId)?.name)
      .filter((x): x is string => !!x)
    return {
      member,
      grant: grantByMember.get(member.id) || null,
      count: memberGrants.length,
      names,
      active: lanMemberIsActive(member),
    }
  })
})
const shareCount = computed(() => grants.value.length)

const serverInfo = ref<{ running: boolean; port: number; ips: string[] }>({ running: false, port: 0, ips: [] })
const auditEvents = ref<LanAuditEvent[]>([])
const auditLoading = ref(false)
const newMemberName = ref('')
const newMemberExpiry = ref<'0' | '7' | '30' | '90'>('0')
const newMemberRole = ref<'viewer' | 'contributor'>('viewer')
const existingMemberId = ref('')
const existingGrantPermission = ref<'read' | 'contribute'>('read')
const busy = ref(false)
const contributions = ref<LanKbContribution[]>([])
const contributionsLoading = ref(false)
const expandedContributionId = ref('')
const shareTab = ref<'members' | 'contributions' | 'audit'>('members')

const kbAudit = computed(() => auditEvents.value.filter((e) => e.kbId && e.kbId === currentShare.value?.id).slice(0, 20))
const pendingContributions = computed(() => contributions.value.filter((c) => c.status === 'pending'))

async function refreshInfo() {
  try {
    const info = await getPlatform().host.lan.getServerInfo()
    serverInfo.value = {
      running: !!info?.running,
      port: Number(info?.port) || 0,
      ips: Array.isArray(info?.ips) ? info.ips.filter((x: any) => typeof x === 'string') : [],
    }
  } catch {
    serverInfo.value = { running: false, port: 0, ips: [] }
  }
}

async function refreshAudit() {
  auditLoading.value = true
  try {
    const res = await getPlatform().host.lan.getAudit(300)
    auditEvents.value = Array.isArray(res?.events) ? res.events : []
  } catch {
    auditEvents.value = []
  } finally {
    auditLoading.value = false
  }
}

async function refreshContributions() {
  if (!currentShare.value) {
    contributions.value = []
    return
  }
  contributionsLoading.value = true
  try {
    const res = await getPlatform().host.lan.getContributions(currentShare.value.id)
    contributions.value = Array.isArray(res?.items) ? res.items : []
  } catch {
    contributions.value = []
  } finally {
    contributionsLoading.value = false
  }
}

async function refreshAll() {
  await Promise.all([refreshInfo(), refreshAudit(), refreshContributions()])
}

async function persist() {
  store.saveConfig()
  await pushLanSharing(store)
  void refreshAudit()
}

async function toggleShare() {
  if (busy.value) return
  busy.value = true
  try {
    const p = props.kbPath
    if (!p || !p.toLowerCase().endsWith('.kb')) {
      ElMessage.warning(txt('请先保存为知识库版本，再共享', 'Save a knowledge base version before sharing'))
      return
    }
    if (!currentShare.value) {
      sharing.value.kbs.push({
        id: newLanId('kb'),
        path: p,
        name: props.kbName || p.split(/[/\\]/).pop() || p,
        public: false,
        createdAt: Date.now(),
      })
      await persist()
      shareTab.value = 'members'
      ElMessage.success(txt('已开启共享。还需要添加成员并发送其访问链接', 'Sharing enabled. Add a member and send their access link'))
      return
    }
    if (await confirm(txt('停止共享当前选中的 .kb 版本？所有成员将立即失去该版本的访问权限。', 'Stop sharing the selected .kb version? All members will immediately lose access to it.'))) {
      const id = currentShare.value.id
      sharing.value.kbs = sharing.value.kbs.filter((kb) => kb.id !== id)
      sharing.value.grants = sharing.value.grants.filter((g) => g.kbId !== id)
      await persist()
      ElMessage.success(txt('已停止共享', 'Sharing stopped'))
    }
  } finally {
    busy.value = false
  }
}

async function togglePublic() {
  if (!currentShare.value || busy.value) return
  const next = !currentShare.value.public
  if (next) {
    const ok = await confirm(txt(
      '把当前版本开放给所有能访问终端地址的人（只读）？其他版本不受影响；其他知识库仍要求成员身份。若主机开启了全局访问令牌，仍需先通过该令牌。',
      'Make this version readable by anyone who can open the terminal address? Other versions are unaffected; other knowledge bases still require member identity. If the host enables the global access token, visitors still need it.',
    ))
    if (!ok) return
  }
  currentShare.value.public = next
  await persist()
  ElMessage.success(next
    ? txt('已开放给所有人（只读）', 'Now readable by everyone (read-only)')
    : txt('已改为仅授权成员可访问', 'Members-only access restored'))
}

async function confirm(message: string): Promise<boolean> {
  try {
    await ElMessageBox.confirm(message, txt('确认', 'Confirm'), {
      confirmButtonText: txt('确定', 'Confirm'),
      cancelButtonText: txt('取消', 'Cancel'),
      type: 'warning',
    })
    return true
  } catch {
    return false
  }
}

function expiryAt(days: number): number | undefined {
  return days > 0 ? Date.now() + days * 86400_000 : undefined
}

async function addExistingMember() {
  const id = existingMemberId.value
  const member = sharing.value.members.find((m) => m.id === id)
  if (!member || !currentShare.value) return
  if (!lanMemberIsActive(member)) {
    ElMessage.warning(txt('该成员已过期或被禁用', 'This member is expired or disabled'))
    return
  }
  if (grants.value.some((g) => g.memberId === member.id)) {
    ElMessage.info(txt('该成员已有访问权限', 'This member already has access'))
    return
  }
  const permission = existingGrantPermission.value
  if (permission === 'contribute' && member.role !== 'contributor') {
    ElMessage.warning(txt('该成员还是只读角色，请先在成员列表里把它改为「可贡献」', 'This member is still read-only. Change their role to Contributor in the member list first.'))
    return
  }
  sharing.value.grants.push({ kbId: currentShare.value.id, memberId: member.id, permission })
  existingMemberId.value = ''
  existingGrantPermission.value = 'read'
  await persist()
  ElMessage.success(permission === 'contribute'
    ? txt('已授权贡献权限', 'Contribution access granted')
    : txt('已授权只读访问', 'Read-only access granted'))
}

async function addNewMember() {
  const name = newMemberName.value.trim()
  if (!name) {
    ElMessage.warning(txt('请填写成员名称', 'Enter a member name'))
    return
  }
  if (!currentShare.value) return
  const member = createLanShareMember(name, {
    role: newMemberRole.value,
    expiresAt: expiryAt(Number(newMemberExpiry.value) || 0),
  })
  sharing.value.members.push(member)
  sharing.value.grants.push({
    kbId: currentShare.value.id,
    memberId: member.id,
    permission: newMemberRole.value === 'contributor' ? 'contribute' : 'read',
  })
  newMemberName.value = ''
  newMemberExpiry.value = '0'
  newMemberRole.value = 'viewer'
  await persist()
  ElMessage.success(txt('成员已创建并授权。请复制访问链接发给对方', 'Member created and authorized. Copy their access link to share'))
}

async function revokeGrant(grant: LanKbGrant) {
  const member = sharing.value.members.find((m) => m.id === grant.memberId)
  if (!await confirm(txt(
    `撤销「${member?.name || '成员'}」对当前版本的访问？`,
    `Revoke access for "${member?.name || 'member'}" to this version?`,
  ))) return
  sharing.value.grants = sharing.value.grants.filter((g) => !(g.kbId === grant.kbId && g.memberId === grant.memberId))
  await persist()
}

async function setGrantPermission(grant: LanKbGrant, member: LanShareMember, permission: 'read' | 'contribute') {
  if (permission === 'contribute' && member.role !== 'contributor') {
    member.role = 'contributor'
    ElMessage.info(txt('已同时将成员角色改为「可贡献」', 'Member role was also changed to Contributor'))
  }
  grant.permission = permission
  await persist()
}

async function grantMemberAccess(member: LanShareMember) {
  if (!currentShare.value || !lanMemberIsActive(member)) return
  if (grants.value.some((g) => g.memberId === member.id)) return
  sharing.value.grants.push({
    kbId: currentShare.value.id,
    memberId: member.id,
    permission: 'read',
  })
  if (existingMemberId.value === member.id) existingMemberId.value = ''
  await persist()
  ElMessage.success(txt('已授权只读访问', 'Read-only access granted'))
}

async function onGrantPermissionSelect(grant: LanKbGrant, member: LanShareMember, event: Event) {
  const target = event.target as HTMLSelectElement | null
  const permission = target?.value
  if (permission !== 'read' && permission !== 'contribute') return
  await setGrantPermission(grant, member, permission)
}

async function removeMember(member: LanShareMember) {
  if (!await confirm(txt(
    `删除成员「${member.name}」？其所有知识库访问都会立即失效。`,
    `Delete member "${member.name}"? All access to knowledge bases will be revoked immediately.`,
  ))) return
  sharing.value.members = sharing.value.members.filter((m) => m.id !== member.id)
  sharing.value.grants = sharing.value.grants.filter((g) => g.memberId !== member.id)
  await persist()
}

async function toggleMemberDisabled(member: LanShareMember) {
  member.disabled = !member.disabled
  await persist()
}

async function setMemberRole(member: LanShareMember, role: 'viewer' | 'contributor') {
  if (member.role === role) return
  member.role = role
  await persist()
}

async function onMemberRoleSelect(member: LanShareMember, event: Event) {
  const target = event.target as HTMLSelectElement | null
  const role = target?.value
  if (role !== 'viewer' && role !== 'contributor') return
  await setMemberRole(member, role)
}

async function setMemberExpiry(member: LanShareMember, raw: string) {
  const days = Number(raw)
  if (days > 0) member.expiresAt = expiryAt(days)
  else delete member.expiresAt
  await persist()
}

async function onMemberExpirySelect(member: LanShareMember, event: Event) {
  const target = event.target as HTMLSelectElement | null
  if (!target) return
  await setMemberExpiry(member, target.value)
  target.value = ''
}

function roleLabel(role: 'viewer' | 'contributor'): string {
  return role === 'contributor' ? txt('可贡献', 'Contributor') : txt('只读', 'Read-only')
}

function contributionFile(content: LanKbContribution): string {
  const root = String(store.root || '').replace(/[\\/]+$/, '')
  if (!root) return ''
  const sep = root.includes('\\') ? '\\' : '/'
  const safeKb = String(currentShare.value?.name || content.kbName || 'knowledge')
    .replace(/[\\/:*?"<>|]/g, '_')
    .slice(0, 60)
  const safeTitle = String(content.title || '贡献')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .slice(0, 60)
  const stamp = new Date(content.at).toISOString().replace(/[:.]/g, '-')
  return [root, '共享贡献', safeKb, `${stamp}-${safeTitle}-${content.id.slice(-6)}.md`].join(sep)
}

async function approveContribution(item: LanKbContribution) {
  const file = contributionFile(item)
  if (!file) {
    ElMessage.warning(txt('当前没有打开工作区，无法写入贡献。请先打开知识库所在工作区。', 'No workspace is open, so the contribution cannot be written. Open the knowledge base workspace first.'))
    return
  }
  if (!await confirm(txt(
    `批准并写入工作区？\n${file}\n\n写入后请在知识库的「处理」面板运行「处理知识库」。`,
    `Approve and write to the workspace?\n${file}\n\nRun Process knowledge base from the Processing panel afterward.`,
  ))) return
  try {
    const content = `# ${item.title}\n\n> 共享贡献：${item.memberName} · ${new Date(item.at).toLocaleString(zh.value ? 'zh-CN' : 'en-US')}\n\n${item.content}\n`
    const res = await getPlatform().fs.writeText(file, content)
    if (!res?.success) throw new Error(res?.error || txt('写入失败', 'Write failed'))
    const saved = await getPlatform().host.lan.setContributionStatus({ id: item.id, status: 'approved', savedPath: res.path || file })
    if (!saved?.success) throw new Error(saved?.error || txt('状态更新失败（文件已写入）', 'Failed to update status (file was written)'))
    ElMessage.success(txt('已写入工作区，请在知识库的「处理」面板运行「处理知识库」', 'Written to the workspace. Run Process knowledge base from the Processing panel.'))
    await Promise.all([refreshContributions(), refreshAudit()])
  } catch (e: any) {
    ElMessage.error((zh.value ? '批准失败：' : 'Approval failed: ') + (e?.message || String(e)))
  }
}

async function rejectContribution(item: LanKbContribution) {
  if (!await confirm(txt(`拒绝「${item.memberName}」的贡献「${item.title}」？`, `Reject "${item.memberName}"'s contribution "${item.title}"?`))) return
  try {
    const res = await getPlatform().host.lan.setContributionStatus({ id: item.id, status: 'rejected' })
    if (!res?.success) throw new Error(res?.error || txt('操作失败', 'Failed'))
    await Promise.all([refreshContributions(), refreshAudit()])
  } catch (e: any) {
    ElMessage.error((zh.value ? '操作失败：' : 'Failed: ') + (e?.message || String(e)))
  }
}

function contributionStatusLabel(status: string): string {
  if (status === 'approved') return txt('已写入', 'Written')
  if (status === 'rejected') return txt('已拒绝', 'Rejected')
  return txt('待审核', 'Pending')
}

function expiryLabel(member: LanShareMember): string {
  return member.expiresAt
    ? new Date(member.expiresAt).toLocaleDateString(zh.value ? 'zh-CN' : 'en-US')
    : txt('永久', 'Never')
}

function auditLabel(action: string): string {
  const map: Record<string, [string, string]> = {
    'kb-read': ['读取', 'Read'],
    'kb-search': ['检索', 'Search'],
    'kb-list': ['列出', 'List'],
    'agent-session': ['智能体使用', 'Agent use'],
    'kb-shared': ['开启共享', 'Shared'],
    'kb-unshared': ['停止共享', 'Unshared'],
    'grant-added': ['添加授权', 'Grant added'],
    'grant-removed': ['撤销授权', 'Grant removed'],
    'member-added': ['添加成员', 'Member added'],
    'member-removed': ['删除成员', 'Member removed'],
    'kb-contribute': ['提交贡献', 'Contribution submitted'],
    'kb-contribution-approved': ['贡献已批准', 'Contribution approved'],
    'kb-contribution-rejected': ['贡献已拒绝', 'Contribution rejected'],
    'kb-public-on': ['开放给所有人', 'Opened to everyone'],
    'kb-public-off': ['改为仅授权成员', 'Changed to members only'],
  }
  return map[action]?.[zh.value ? 0 : 1] || action
}

function auditTime(at: number): string {
  return new Date(at).toLocaleString(zh.value ? 'zh-CN' : 'en-US')
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    ElMessage.success(txt('访问链接已复制', 'Access link copied'))
  } catch {
    ElMessage.error(txt('复制失败', 'Copy failed'))
  }
}

function memberLink(member: LanShareMember): string {
  const ip = serverInfo.value.ips[0]
  if (!serverInfo.value.running || !ip) return ''
  return `http://${ip}:${serverInfo.value.port}/?token=${encodeURIComponent(member.token)}`
}

async function copyMemberLink(member: LanShareMember) {
  const link = memberLink(member)
  if (!link) {
    ElMessage.warning(txt('请先在 设置 → 协作 → 共享 启动局域网共享', 'Start LAN sharing in Settings → Collaboration → Sharing first'))
    return
  }
  await copyText(link)
}

watch(() => props.kbPath, async () => {
  await refreshAll()
  existingMemberId.value = ''
  existingGrantPermission.value = 'read'
  newMemberRole.value = 'viewer'
  newMemberExpiry.value = '0'
  expandedContributionId.value = ''
  shareTab.value = 'members'
}, { immediate: true })
</script>

<template>
  <div class="kb-share-panel">
    <div class="kt-toolbar kb-share-toolbar">
      <button
        type="button"
        class="kb-share-toggle"
        :class="{ on: !!currentShare }"
        :disabled="busy"
        :title="currentShare
          ? txt('停止共享当前选中的 .kb 版本', 'Stop sharing the currently selected .kb version')
          : txt('开启当前选中的 .kb 版本的局域网共享（不同版本互不影响）', 'Enable LAN sharing for the selected .kb version (versions are independent)')"
        @click="toggleShare"
      >
        <span class="kb-share-toggle-track"><span class="kb-share-toggle-knob"></span></span>
        <span>{{ currentShare ? txt('当前版本已共享', 'This version is shared') : txt('共享当前版本', 'Share this version') }}</span>
      </button>
      <button
        v-if="currentShare"
        type="button"
        class="kb-share-public"
        :class="{ on: currentShare.public }"
        :title="currentShare.public
          ? txt('所有人可访问：任何能打开终端地址的人都可以只读检索当前版本；成员授权仍用于贡献与身份记录。', 'Public: anyone who can open the terminal address can read and search this version; member grants still control contributing and identity.')
          : txt('仅授权成员：需要成员共享链接才能访问当前版本。', 'Members only: a member share link is required to access this version.')"
        @click="togglePublic"
      >
        <i class="fa fa-globe"></i>
        <span>{{ currentShare.public ? txt('所有人可访问', 'Everyone can read') : txt('仅授权成员', 'Members only') }}</span>
      </button>
      <template v-if="currentShare">
        <span class="kt-sep"></span>
        <button type="button" class="kb-share-tab" :class="{ active: shareTab === 'members' }" @click="shareTab = 'members'">
          <i class="fa fa-users"></i><span>{{ txt('成员', 'Members') }}</span><b>{{ shareCount }}</b>
        </button>
        <button type="button" class="kb-share-tab" :class="{ active: shareTab === 'contributions' }" @click="shareTab = 'contributions'">
          <i class="fa fa-pencil"></i><span>{{ txt('贡献', 'Contributions') }}</span><b>{{ pendingContributions.length }}</b>
        </button>
        <button type="button" class="kb-share-tab" :class="{ active: shareTab === 'audit' }" @click="shareTab = 'audit'">
          <i class="fa fa-list"></i><span>{{ txt('记录', 'Activity') }}</span>
        </button>
      </template>
      <span class="kt-spacer"></span>
      <span
        class="kb-share-status"
        :class="serverInfo.running ? 'ok' : 'warn'"
        :title="serverInfo.running
          ? txt('局域网共享已启动；可在 设置 → 协作 → 共享 中修改服务。', 'LAN sharing is running; manage the service in Settings → Collaboration → Sharing.')
          : txt('局域网共享未启动；请在 设置 → 协作 → 共享 → 局域网共享 启动。', 'LAN sharing is off; start it in Settings → Collaboration → Sharing.')"
      >
        <i class="fa" :class="serverInfo.running ? 'fa-check-circle' : 'fa-exclamation-circle'"></i>
        <span>{{ serverInfo.running ? (txt('局域网 :', 'LAN :') + serverInfo.port) : txt('局域网未启动', 'LAN off') }}</span>
      </span>
      <button
        type="button"
        class="kt-btn"
        :disabled="auditLoading || contributionsLoading"
        :title="txt('刷新共享状态与记录', 'Refresh sharing state and records')"
        @click="refreshAll"
      >
        <i class="fa" :class="(auditLoading || contributionsLoading) ? 'fa-spinner fa-spin' : 'fa-refresh'"></i>
      </button>
    </div>

    <div class="kb-share-scroll scoll">
      <div v-if="!currentShare" class="kb-share-empty">
        <i class="fa fa-share-alt"></i>
        <div class="kb-share-empty-title">{{ txt('当前版本尚未共享', 'This version is not shared') }}</div>
        <div class="kb-share-empty-hint">
          {{ txt('只影响当前选中的 .kb 版本。打开共享开关后，可选择“所有人可访问”（直接访问终端地址即可只读使用），或只授权给指定成员并发送成员链接。', 'Applies only to the selected .kb version. Turn on sharing, then either open it to everyone (read-only via the terminal address) or grant selected members and send their links.') }}
        </div>
      </div>

      <template v-else-if="shareTab === 'members'">
        <section class="kb-share-block kb-share-members">
          <div class="kb-share-block-head">
            <span class="kb-share-block-title">{{ txt('成员与授权', 'Members & access') }}</span>
            <span class="kb-share-muted">{{ txt(`${shareCount} 位可访问当前版本 · 共 ${allMembers.length} 位成员`, `${shareCount} can access this version · ${allMembers.length} members total`) }}</span>
            <span class="kt-spacer"></span>
            <span class="kb-share-muted">{{ txt('撤销、到期或禁用后立即失效', 'Revoking, expiry or disabling takes effect immediately') }}</span>
          </div>

          <div class="kb-share-addbar">
            <div class="kb-share-add-group">
              <span class="kb-share-add-label">{{ txt('已有成员', 'Existing member') }}</span>
              <select v-model="existingMemberId" class="kt-select kb-share-select" :title="txt('选择已有成员', 'Choose an existing member')">
                <option value="">{{ availableMembers.length ? txt('选择成员…', 'Choose a member…') : txt('没有可添加的成员', 'No available member') }}</option>
                <option v-for="m in availableMembers" :key="m.id" :value="m.id">{{ m.name }}</option>
              </select>
              <select v-model="existingGrantPermission" class="kt-select kb-share-select-sm" :title="txt('授予权限', 'Grant permission')">
                <option value="read">{{ txt('只读', 'Read-only') }}</option>
                <option value="contribute">{{ txt('可贡献', 'Contributor') }}</option>
              </select>
              <button class="kb-share-btn" :disabled="!existingMemberId" @click="addExistingMember"><i class="fa fa-plus"></i>{{ txt('授权', 'Grant') }}</button>
            </div>
            <div class="kb-share-add-group kb-share-add-group-new">
              <span class="kb-share-add-label">{{ txt('新建成员', 'New member') }}</span>
              <input v-model="newMemberName" class="kt-input kb-share-input" :placeholder="txt('成员名称', 'Member name')" maxlength="60" @keyup.enter="addNewMember" />
              <select v-model="newMemberRole" class="kt-select kb-share-select-sm" :title="txt('成员角色', 'Member role')">
                <option value="viewer">{{ txt('只读', 'Read-only') }}</option>
                <option value="contributor">{{ txt('可贡献', 'Contributor') }}</option>
              </select>
              <select v-model="newMemberExpiry" class="kt-select kb-share-select-sm" :title="txt('有效期', 'Expiry')">
                <option value="0">{{ txt('永久', 'Never') }}</option>
                <option value="7">{{ txt('7 天', '7 days') }}</option>
                <option value="30">{{ txt('30 天', '30 days') }}</option>
                <option value="90">{{ txt('90 天', '90 days') }}</option>
              </select>
              <button class="kb-share-btn primary" :disabled="!newMemberName.trim()" @click="addNewMember"><i class="fa fa-user-plus"></i>{{ txt('新建并授权', 'Create & grant') }}</button>
            </div>
          </div>

          <div v-if="!allMembers.length" class="kb-share-empty-inline">{{ txt('还没有成员，可在上方新建', 'No members yet; create one above') }}</div>
          <div v-else class="kb-share-list">
            <div v-for="row in allMembers" :key="row.member.id" class="kb-share-row kb-share-member-row">
              <div class="kb-share-member-main">
                <span class="kb-share-name">{{ row.member.name }}</span>
                <span v-if="row.member.disabled" class="kb-share-pill warn">{{ txt('已禁用', 'Disabled') }}</span>
                <span v-else-if="!row.active" class="kb-share-pill warn">{{ txt('已过期', 'Expired') }}</span>
                <span class="kb-share-muted" :title="row.names.join('、')">{{ txt('可访问', 'Access') }} {{ row.count }}</span>
                <span class="kb-share-muted">{{ txt('至', 'until') }} {{ expiryLabel(row.member) }}</span>
              </div>
              <div class="kb-share-member-actions">
                <template v-if="row.grant">
                  <select class="kt-select kb-share-select-xs" :value="effectiveLanKbPermission(row.member, row.grant) || 'read'" :title="txt('当前版本权限', 'Permission on this version')" @change="onGrantPermissionSelect(row.grant, row.member, $event)">
                    <option value="read">{{ txt('只读', 'Read-only') }}</option>
                    <option value="contribute">{{ txt('可贡献', 'Contributor') }}</option>
                  </select>
                  <button class="kb-share-mini danger" @click="revokeGrant(row.grant)">{{ txt('撤销访问', 'Revoke') }}</button>
                </template>
                <template v-else>
                  <span class="kb-share-pill kb-share-pill-off">{{ txt('未授权当前版本', 'No access') }}</span>
                  <button class="kb-share-mini" :disabled="!row.active" @click="grantMemberAccess(row.member)">{{ txt('授权只读', 'Grant read') }}</button>
                </template>
                <span class="kb-share-action-sep"></span>
                <select class="kt-select kb-share-select-xs" :value="row.member.role" :title="txt('成员角色', 'Member role')" @change="onMemberRoleSelect(row.member, $event)">
                  <option value="viewer">{{ roleLabel('viewer') }}</option>
                  <option value="contributor">{{ roleLabel('contributor') }}</option>
                </select>
                <select class="kt-select kb-share-select-xs" :value="''" :title="txt('设置有效期', 'Set expiry')" @change="onMemberExpirySelect(row.member, $event)">
                  <option value="" disabled>{{ txt('设置有效期', 'Set expiry') }}</option>
                  <option value="0">{{ txt('永久', 'Never') }}</option>
                  <option value="7">7d</option>
                  <option value="30">30d</option>
                  <option value="90">90d</option>
                </select>
                <button class="kb-share-mini" :disabled="!row.active" :title="txt('复制成员链接', 'Copy member link')" @click="copyMemberLink(row.member)"><i class="fa fa-link"></i></button>
                <button class="kb-share-mini" @click="toggleMemberDisabled(row.member)">{{ row.member.disabled ? txt('启用', 'Enable') : txt('禁用', 'Disable') }}</button>
                <button class="kb-share-mini danger" @click="removeMember(row.member)">{{ txt('删除', 'Delete') }}</button>
              </div>
            </div>
          </div>
        </section>
      </template>

      <template v-else-if="shareTab === 'contributions'">
        <section class="kb-share-block">
          <div class="kb-share-block-head">
            <span class="kb-share-block-title">{{ txt('贡献审核', 'Contribution review') }}</span>
            <span class="kb-share-muted">{{ txt('可贡献成员打开自己的成员链接后，在访客输入区点「贡献」提交；主机批准后写入当前工作区「共享贡献」文件夹，再在「处理」面板运行「处理知识库」', 'Contributors open their member link and click Contribute in the guest composer; approval writes to the workspace Shared Contributions folder, then run Process knowledge base from the Processing panel') }}</span>
          </div>
          <div v-if="!contributions.length" class="kb-share-empty-inline">{{ txt('暂无共享贡献', 'No contributions yet') }}</div>
          <div v-else class="kb-share-contrib-list">
            <div v-for="item in contributions" :key="item.id" class="kb-share-contrib">
              <div class="kb-share-contrib-head">
                <strong>{{ item.title }}</strong>
                <span class="kb-share-pill" :class="{ warn: item.status === 'pending' }">{{ contributionStatusLabel(item.status) }}</span>
                <span class="kb-share-muted">{{ item.memberName }} · {{ auditTime(item.at) }}</span>
                <span class="kt-spacer"></span>
                <button class="kb-share-mini" @click="expandedContributionId = expandedContributionId === item.id ? '' : item.id">
                  {{ expandedContributionId === item.id ? txt('收起', 'Collapse') : txt('查看内容', 'View content') }}
                </button>
              </div>
              <pre v-if="expandedContributionId === item.id" class="kb-share-contrib-text">{{ item.content }}</pre>
              <div v-if="item.status === 'pending'" class="kb-share-actions kb-share-contrib-actions">
                <button class="kb-share-btn primary" @click="approveContribution(item)"><i class="fa fa-check"></i>{{ txt('批准并写入工作区', 'Approve & write') }}</button>
                <button class="kb-share-btn danger" @click="rejectContribution(item)"><i class="fa fa-times"></i>{{ txt('拒绝', 'Reject') }}</button>
              </div>
              <div v-else-if="item.savedPath" class="kb-share-muted kb-share-path" :title="item.savedPath">{{ txt('已写入', 'Written') }}：{{ item.savedPath }}</div>
            </div>
          </div>
        </section>
      </template>

      <template v-else>
        <section class="kb-share-block">
          <div class="kb-share-block-head">
            <span class="kb-share-block-title">{{ txt('访问记录', 'Access log') }}</span>
            <span class="kb-share-muted">{{ txt('最近访问这个版本的成员', 'Recent member access to this version') }}</span>
          </div>
          <div v-if="!kbAudit.length" class="kb-share-empty-inline">{{ txt('暂无访问记录', 'No access records yet') }}</div>
          <div v-else class="kb-share-audit">
            <div v-for="(ev, i) in kbAudit" :key="i" class="kb-share-audit-row">
              <span class="kb-share-audit-time">{{ auditTime(ev.at) }}</span>
              <span class="kb-share-name">{{ ev.memberName || txt('主机', 'Host') }}</span>
              <span class="kb-share-pill">{{ auditLabel(ev.action) }}</span>
              <span class="kb-share-muted">{{ ev.kbName || '' }}</span>
            </div>
          </div>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.kb-share-panel {
  min-width: 0;
  margin-top: 10px;
  border-top: 1px solid var(--borderColor);
  background: var(--backgroundColor);
}
.kb-share-toolbar {
  position: sticky;
  top: 0;
  z-index: 2;
  background: var(--backgroundColor);
  gap: 5px;
}
.kb-share-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 29px;
  padding: 0 9px;
  flex: 0 0 auto;
  border: 1px solid var(--borderColor);
  border-radius: 5px;
  background: var(--backgroundColor);
  color: var(--fontColor);
  font: inherit;
  font-size: 11px;
  white-space: nowrap;
  cursor: pointer;
}
.kb-share-toggle:hover:not(:disabled) { background: var(--menuColor); }
.kb-share-toggle.on { border-color: var(--fontActiveColor); color: var(--fontActiveColor); }
.kb-share-toggle:disabled { opacity: .55; cursor: default; }
.kb-share-toggle-track {
  position: relative;
  width: 26px;
  height: 15px;
  flex: 0 0 26px;
  border-radius: 8px;
  background: var(--borderColor);
  transition: background-color .15s ease;
}
.kb-share-toggle.on .kb-share-toggle-track { background: var(--fontActiveColor); }
.kb-share-toggle-knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: #fff;
  transition: transform .15s ease;
}
.kb-share-toggle.on .kb-share-toggle-knob { transform: translateX(11px); }
.kb-share-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 29px;
  padding: 0 8px;
  flex: 0 0 auto;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--fontColor);
  font: inherit;
  font-size: 11px;
  white-space: nowrap;
  cursor: pointer;
}
.kb-share-public {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 29px;
  padding: 0 8px;
  flex: 0 0 auto;
  border: 1px solid var(--borderColor);
  border-radius: 5px;
  background: var(--backgroundColor);
  color: var(--fontColor);
  font: inherit;
  font-size: 10.5px;
  white-space: nowrap;
  cursor: pointer;
}
.kb-share-public:hover { background: var(--menuColor); }
.kb-share-public.on {
  color: var(--fontActiveColor);
  border-color: var(--fontActiveColor);
  background: var(--menuActiveColor);
}
.kb-share-tab:hover { background: var(--menuColor); }
.kb-share-tab.active {
  background: var(--menuActiveColor);
  border-color: color-mix(in srgb, var(--fontActiveColor) 35%, transparent);
  color: var(--fontActiveColor);
}
.kb-share-tab b { font-size: 10px; font-weight: 600; opacity: .7; }
.kb-share-status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 0 0 auto;
  font-size: 10.5px;
  white-space: nowrap;
}
.kb-share-status.ok { color: #4CAF50; }
.kb-share-status.warn { color: #d29922; }
.kb-share-scroll {
  padding: 6px 0 0;
}
.kb-share-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 34px 16px;
  text-align: center;
  font-size: 11px;
  opacity: .6;
}
.kb-share-empty > i { font-size: 22px; opacity: .6; }
.kb-share-empty-title { font-size: 12px; font-weight: 600; }
.kb-share-empty-hint { max-width: 440px; line-height: 1.6; }
.kb-share-empty-inline {
  padding: 12px 4px;
  text-align: center;
  font-size: 10.5px;
  opacity: .55;
}
.kb-share-block {
  margin-bottom: 7px;
  padding: 7px 9px;
  border: 1px solid var(--borderColor);
  border-radius: 6px;
  background: var(--menuColor);
}
.kb-share-block:last-child { margin-bottom: 0; }
.kb-share-block-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  min-width: 0;
  margin-bottom: 4px;
}
.kb-share-block-title { font-size: 11.5px; font-weight: 650; }
.kb-share-muted { font-size: 10px; opacity: .55; line-height: 1.4; }
.kb-share-list { display: flex; flex-direction: column; }
.kb-share-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 7px;
  min-width: 0;
  padding: 4px 0;
}
.kb-share-list > .kb-share-row + .kb-share-row { border-top: 1px dashed color-mix(in srgb, var(--borderColor) 60%, transparent); }
.kb-share-member-row { gap: 4px 10px; padding: 5px 0; }
.kb-share-member-main {
  flex: 1 1 190px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 7px;
  min-width: 0;
}
.kb-share-member-actions {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 4px;
  min-width: 0;
}
.kb-share-action-sep {
  flex: 0 0 auto;
  width: 1px;
  height: 16px;
  margin: 0 2px;
  background: var(--borderColor);
  opacity: .75;
}
.kb-share-name {
  min-width: 0;
  font-size: 11.5px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.kb-share-pill {
  display: inline-flex;
  align-items: center;
  padding: 0 5px;
  border-radius: 8px;
  background: var(--menuActiveColor);
  font-size: 9.5px;
  line-height: 17px;
  opacity: .85;
  white-space: nowrap;
}
.kb-share-pill.warn { color: #b57a00; background: rgba(212, 136, 6, .12); opacity: 1; }
.kb-share-pill-off { border: 1px dashed var(--borderColor); background: transparent; opacity: .62; }
.kb-share-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 4px;
}
.kb-share-mini {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  height: 23px;
  padding: 0 6px;
  border: 1px solid var(--borderColor);
  border-radius: 4px;
  background: transparent;
  color: var(--fontColor);
  font: inherit;
  font-size: 10px;
  white-space: nowrap;
  cursor: pointer;
}
.kb-share-mini:hover:not(:disabled) { background: var(--menuActiveColor); }
.kb-share-mini:disabled { opacity: .45; cursor: default; }
.kb-share-mini.danger { color: #d14343; }
.kb-share-addbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 12px;
  padding-bottom: 7px;
  margin-bottom: 2px;
  border-bottom: 1px dashed color-mix(in srgb, var(--borderColor) 60%, transparent);
}
.kb-share-add-group {
  flex: 0 1 auto;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  min-width: 0;
}
.kb-share-add-group-new { flex: 1 1 auto; }
.kb-share-add-label { flex: 0 0 auto; font-size: 10px; opacity: .58; white-space: nowrap; }
.kb-share-addbar .kt-select,
.kb-share-addbar .kt-input { height: 27px; }
.kb-share-addbar .kb-share-btn { height: 27px; padding: 0 7px; }
.kb-share-select { flex: 1 1 80px; min-width: 76px !important; max-width: 118px !important; }
.kb-share-select-sm { flex: 0 1 76px; min-width: 64px !important; max-width: 82px !important; }
.kb-share-select-xs { height: 23px; min-width: 60px; max-width: 100px; font-size: 10px; padding: 0 4px; }
.kb-share-input { flex: 1 1 92px; width: 92px; min-width: 82px; }
.kb-share-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 29px;
  padding: 0 8px;
  flex: 0 0 auto;
  border: 1px solid var(--fontActiveColor);
  border-radius: 5px;
  background: transparent;
  color: var(--fontActiveColor);
  font: inherit;
  font-size: 10.5px;
  white-space: nowrap;
  cursor: pointer;
}
.kb-share-btn:hover:not(:disabled) { background: var(--menuActiveColor); }
.kb-share-btn:disabled { opacity: .45; cursor: default; }
.kb-share-btn.primary { background: var(--fontActiveColor); color: var(--backgroundColor); font-weight: 600; }
.kb-share-btn.danger { border-color: #d14343; color: #d14343; }
.kb-share-contrib-list { display: flex; flex-direction: column; gap: 5px; }
.kb-share-contrib {
  padding: 6px 7px;
  border: 1px solid var(--borderColor);
  border-radius: 5px;
  background: var(--backgroundColor);
}
.kb-share-contrib-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px 7px;
  min-width: 0;
}
.kb-share-contrib-head strong { font-size: 11.5px; overflow-wrap: anywhere; }
.kb-share-contrib-text {
  margin: 6px 0 0;
  padding: 7px;
  max-height: 190px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  border: 1px solid var(--borderColor);
  border-radius: 5px;
  background: var(--menuColor);
  font: 10.5px/1.6 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.kb-share-contrib-actions { margin-top: 5px; justify-content: flex-start; }
.kb-share-path { margin-top: 5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kb-share-audit { display: flex; flex-direction: column; }
.kb-share-audit-row {
  display: grid;
  grid-template-columns: 136px minmax(70px, 1fr) auto minmax(0, 1.2fr);
  align-items: center;
  gap: 7px;
  padding: 4px 0;
  font-size: 10px;
}
.kb-share-audit-row + .kb-share-audit-row { border-top: 1px dashed color-mix(in srgb, var(--borderColor) 60%, transparent); }
.kb-share-audit-time { opacity: .55; white-space: nowrap; }
@media (max-width: 720px) {
  .kb-share-audit-row { grid-template-columns: 110px minmax(60px, 1fr) auto; }
  .kb-share-audit-row .kb-share-muted { display: none; }
}
</style>
