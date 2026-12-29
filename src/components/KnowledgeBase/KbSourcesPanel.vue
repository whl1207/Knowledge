<!-- KbSourcesPanel.vue — 当前工作区与 URL 知识来源的健康总览 -->
<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { addUrlSource, listUrlSources, removeUrlSource, syncUrlSource } from '@/services/kbSources'
import { kbFileKey } from '@/shared/kbFileManager'
import { sourceHealthOf, type KbSourceFreshness } from '@/shared/kbSources'

const props = defineProps<{
  store: any
  root: string
  files: any[]
  blocks: any[]
}>()
const emit = defineEmits<{ 'refresh-files': [] }>()

const zh = computed(() => props.store.locales === 'zh')
const txt = (cn: string, en: string) => zh.value ? cn : en
const newUrl = ref('')
const newTitle = ref('')
const adding = ref(false)
const syncingId = ref('')

const urlSources = computed(() => listUrlSources(props.root))

const embeddedOf = (filePath?: string) => {
  const key = filePath ? kbFileKey(filePath) : ''
  return props.blocks.filter((b: any) => {
    if (!b?.A_vector || !b.A_vector.length) return false
    return !key || kbFileKey(b.filePath) === key
  }).length
}

const workspaceHealth = computed(() => {
  const lastSync = Math.max(0, ...props.files.map((f: any) => Number(f.mtime) || 0))
  return sourceHealthOf({
    lastSyncAt: lastSync,
    fileCount: props.files.length,
    blockCount: props.blocks.length,
    embeddedCount: embeddedOf(),
  })
})

function sourceMetrics(src: any) {
  const key = src.filePath ? kbFileKey(src.filePath) : ''
  const files = key ? props.files.filter((f: any) => kbFileKey(f.path) === key) : []
  const blocks = key ? props.blocks.filter((b: any) => kbFileKey(b.filePath) === key) : []
  return {
    files,
    blocks,
    health: sourceHealthOf({
      lastSyncAt: src.lastSyncAt,
      fileCount: files.length,
      blockCount: blocks.length,
      embeddedCount: embeddedOf(src.filePath),
    }),
  }
}

function freshnessLabel(f: KbSourceFreshness): string {
  if (f === 'fresh') return txt('新鲜', 'Fresh')
  if (f === 'stale') return txt('已过期', 'Stale')
  if (f === 'severe') return txt('严重过期', 'Severely stale')
  return txt('未同步', 'Not synced')
}

function formatAge(hours: number | null): string {
  if (hours === null) return txt('从未同步', 'Never synced')
  if (hours < 1) return txt('刚刚同步', 'Just now')
  if (hours < 24) return txt(`${hours} 小时前`, `${hours}h ago`)
  return txt(`${Math.floor(hours / 24)} 天前`, `${Math.floor(hours / 24)}d ago`)
}

function formatTime(ts?: number): string {
  if (!ts) return '—'
  return new Date(ts).toLocaleString()
}

async function addAndSync() {
  const url = newUrl.value.trim()
  if (!url) return ElMessage.warning(txt('请输入网页 URL', 'Enter a web URL'))
  if (adding.value) return
  adding.value = true
  let added: any = null
  try {
    added = addUrlSource(props.root, url, newTitle.value)
    newUrl.value = ''
    newTitle.value = ''
    syncingId.value = added.id
    await syncUrlSource(props.root, added.id)
    emit('refresh-files')
    ElMessage.success(txt('网页来源已同步为 Markdown', 'Web source synced as Markdown'))
  } catch (e: any) {
    ElMessage.error((added ? txt('来源已添加，但同步失败：', 'Source added, but sync failed: ') : '') + String(e?.message || e))
  } finally {
    syncingId.value = ''
    adding.value = false
  }
}

async function syncOne(src: any) {
  if (syncingId.value) return
  syncingId.value = src.id
  try {
    await syncUrlSource(props.root, src.id)
    emit('refresh-files')
    ElMessage.success(txt('来源已同步', 'Source synced'))
  } catch (e: any) {
    ElMessage.error(txt('同步失败：', 'Sync failed: ') + String(e?.message || e))
  } finally {
    syncingId.value = ''
  }
}

async function removeOne(src: any) {
  try {
    await ElMessageBox.confirm(
      txt(`移除来源「${src.title}」？已同步的 Markdown 文件仍保留在工作区。`, `Remove source "${src.title}"? The synced Markdown file stays in the workspace.`),
      txt('移除来源', 'Remove source'),
      { confirmButtonText: txt('移除', 'Remove'), cancelButtonText: txt('取消', 'Cancel'), type: 'warning' },
    )
  } catch { return }
  removeUrlSource(props.root, src.id)
}
</script>

<template>
  <div class="kb-sources-panel scoll">
    <div class="kb-sources-head">
      <div>
        <div class="kb-sources-title"><i class="fa fa-plug"></i>{{ txt('知识来源', 'Knowledge sources') }}</div>
        <div class="kb-sources-sub">{{ txt('本地工作区与网页来源的同步、数量和向量覆盖情况', 'Freshness, counts and embedding coverage for the local workspace and web sources') }}</div>
      </div>
      <span class="kb-sources-count">{{ txt('本地 1', 'Local 1') }} · {{ txt('网页', 'Web') }} {{ urlSources.length }}</span>
    </div>

    <section class="kb-source-card">
      <div class="kb-source-main">
        <span class="kb-source-icon"><i class="fa fa-folder-open-o"></i></span>
        <div class="kb-source-text">
          <div class="kb-source-name">{{ txt('当前工作区', 'Current workspace') }}</div>
          <div class="kb-source-url" :title="root">{{ root || txt('未选择工作区', 'No workspace selected') }}</div>
        </div>
        <span class="kb-source-fresh" :class="workspaceHealth.freshness">{{ freshnessLabel(workspaceHealth.freshness) }}</span>
      </div>
      <div class="kb-source-metrics">
        <span><i class="fa fa-file-o"></i>{{ txt('文件', 'Files') }} <b>{{ workspaceHealth.fileCount }}</b></span>
        <span><i class="fa fa-scissors"></i>{{ txt('切片', 'Slices') }} <b>{{ workspaceHealth.blockCount }}</b></span>
        <span><i class="fa fa-cube"></i>{{ txt('向量覆盖', 'Embedded') }} <b>{{ workspaceHealth.coverage }}%</b></span>
        <span><i class="fa fa-clock-o"></i>{{ formatAge(workspaceHealth.ageHours) }}</span>
      </div>
    </section>

    <section class="kb-source-urls">
      <div class="kb-source-urls-head">
        <span class="kb-source-section-title"><i class="fa fa-globe"></i>{{ txt('网页来源', 'Web sources') }}</span>
        <span class="kb-source-hint">{{ txt('同步后写入工作区的「网页来源」目录，再运行增量更新即可检索', 'Synced pages are written to the workspace Web Sources folder; run incremental update to index them') }}</span>
      </div>
      <div class="kb-source-add">
        <input v-model="newUrl" class="kt-input" :placeholder="txt('https://example.com/article', 'https://example.com/article')" @keyup.enter="addAndSync" />
        <input v-model="newTitle" class="kt-input kb-source-title-input" :placeholder="txt('标题（可选）', 'Title (optional)')" @keyup.enter="addAndSync" />
        <button class="kb-source-btn primary" :disabled="adding || !newUrl.trim()" @click="addAndSync">
          <i class="fa" :class="adding ? 'fa-spinner fa-spin' : 'fa-plus'"></i>{{ txt('添加并同步', 'Add & sync') }}
        </button>
      </div>
      <div v-if="!urlSources.length" class="kb-source-empty">
        <i class="fa fa-globe"></i>
        <span>{{ txt('还没有网页来源；添加一个 URL 后会转换为 Markdown 并写入当前工作区', 'No web sources yet. Add a URL to convert it to Markdown inside the workspace') }}</span>
      </div>
      <div v-else class="kb-source-list">
        <div v-for="src in urlSources" :key="src.id" class="kb-source-card kb-source-url-card">
          <div class="kb-source-main">
            <span class="kb-source-icon web"><i class="fa fa-globe"></i></span>
            <div class="kb-source-text">
              <div class="kb-source-name" :title="src.title">{{ src.title }}</div>
              <div class="kb-source-url" :title="src.url">{{ src.url }}</div>
            </div>
            <span class="kb-source-fresh" :class="src.syncState === 'error' ? 'error' : sourceMetrics(src).health.freshness">
              {{ src.syncState === 'error' ? txt('同步失败', 'Sync failed') : freshnessLabel(sourceMetrics(src).health.freshness) }}
            </span>
            <div class="kb-source-actions">
              <button class="kb-source-icon-btn" :disabled="!!syncingId" :title="txt('立即同步', 'Sync now')" @click="syncOne(src)">
                <i class="fa" :class="syncingId === src.id ? 'fa-spinner fa-spin' : 'fa-refresh'"></i>
              </button>
              <button class="kb-source-icon-btn danger" :title="txt('移除来源', 'Remove source')" @click="removeOne(src)">
                <i class="fa fa-trash-o"></i>
              </button>
            </div>
          </div>
          <div class="kb-source-metrics">
            <span><i class="fa fa-clock-o"></i>{{ formatTime(src.lastSyncAt) }}</span>
            <span v-if="src.chars"><i class="fa fa-file-text-o"></i>{{ src.chars.toLocaleString() }} {{ txt('字符', 'chars') }}</span>
            <span><i class="fa fa-scissors"></i>{{ txt('切片', 'Slices') }} <b>{{ sourceMetrics(src).health.blockCount }}</b></span>
            <span><i class="fa fa-cube"></i>{{ txt('向量覆盖', 'Embedded') }} <b>{{ sourceMetrics(src).health.coverage }}%</b></span>
          </div>
          <div v-if="src.lastError" class="kb-source-error" :title="src.lastError"><i class="fa fa-exclamation-circle"></i>{{ src.lastError }}</div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.kb-sources-panel { height: 100%; overflow: auto; padding: 5px; box-sizing: border-box; }
.kb-sources-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; margin-bottom: 7px; }
.kb-sources-title { display: flex; align-items: center; gap: 5px; font-size: 12.5px; font-weight: 650; }
.kb-sources-title i { color: var(--fontActiveColor); }
.kb-sources-sub { margin-top: 2px; font-size: 10px; opacity: .55; }
.kb-sources-count { flex: 0 0 auto; padding: 2px 6px; border-radius: 8px; background: var(--menuColor); font-size: 9.5px; opacity: .72; white-space: nowrap; }
.kb-source-card { padding: 7px 9px; margin-bottom: 7px; border: 1px solid var(--borderColor); border-radius: 7px; background: var(--menuColor); box-sizing: border-box; }
.kb-source-main { display: flex; align-items: center; gap: 7px; min-width: 0; }
.kb-source-icon { flex: 0 0 24px; width: 24px; height: 24px; border-radius: 5px; display: inline-flex; align-items: center; justify-content: center; color: var(--fontActiveColor); background: var(--menuActiveColor); }
.kb-source-icon.web { color: #3a9b55; }
.kb-source-text { flex: 1; min-width: 0; }
.kb-source-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11.5px; font-weight: 600; }
.kb-source-url { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-top: 2px; font-size: 9.5px; opacity: .5; }
.kb-source-fresh { flex: 0 0 auto; padding: 1px 6px; border-radius: 8px; font-size: 9px; white-space: nowrap; }
.kb-source-fresh.fresh { color: #3a9b55; background: rgba(76,175,80,.12); }
.kb-source-fresh.stale { color: #b57a00; background: rgba(230,162,60,.14); }
.kb-source-fresh.severe, .kb-source-fresh.error { color: #d14343; background: rgba(209,67,67,.12); }
.kb-source-fresh.unknown { color: var(--fontColor); background: var(--menuActiveColor); opacity: .7; }
.kb-source-metrics { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 11px; margin-top: 5px; padding-left: 31px; font-size: 9.5px; opacity: .7; }
.kb-source-metrics b { font-weight: 600; opacity: .95; }
.kb-source-metrics i { margin-right: 3px; opacity: .65; }
.kb-source-urls { margin-top: 10px; }
.kb-source-urls-head { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; margin-bottom: 5px; }
.kb-source-section-title { font-size: 11px; font-weight: 650; }
.kb-source-section-title i { margin-right: 4px; opacity: .7; }
.kb-source-hint { font-size: 9.5px; opacity: .5; }
.kb-source-add { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; margin-bottom: 7px; }
.kb-source-add .kt-input { flex: 1 1 220px; min-width: 150px; height: 27px; }
.kb-source-add .kb-source-title-input { flex: 0 1 150px; max-width: 170px; }
.kb-source-btn { display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 27px; padding: 0 9px; border: 1px solid var(--fontActiveColor); border-radius: 5px; background: transparent; color: var(--fontActiveColor); font: inherit; font-size: 10.5px; white-space: nowrap; cursor: pointer; }
.kb-source-btn.primary { background: var(--fontActiveColor); color: var(--backgroundColor); font-weight: 600; }
.kb-source-btn:disabled { opacity: .45; cursor: default; }
.kb-source-empty { display: flex; flex-direction: column; align-items: center; gap: 5px; padding: 26px 12px; border: 1px dashed var(--borderColor); border-radius: 7px; font-size: 10px; text-align: center; opacity: .55; line-height: 1.6; }
.kb-source-empty i { font-size: 18px; }
.kb-source-actions { display: flex; align-items: center; gap: 3px; flex: 0 0 auto; }
.kb-source-icon-btn { width: 23px; height: 23px; border: 1px solid var(--borderColor); border-radius: 4px; background: transparent; color: var(--fontColor); font-size: 10px; cursor: pointer; }
.kb-source-icon-btn:hover:not(:disabled) { background: var(--menuActiveColor); }
.kb-source-icon-btn.danger { color: #d14343; }
.kb-source-icon-btn:disabled { opacity: .45; cursor: default; }
.kb-source-error { margin-top: 5px; padding-left: 31px; color: #d14343; font-size: 9.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
