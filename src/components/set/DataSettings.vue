<!-- DataSettings.vue — 设置「通用 → 数据」页（独立模块）
 * 结构（自上而下）：① 模型用量（全部来源合计）② 使用总览（存储 / 数据目录 / 一键备份 / 缓存）
 * ③ 数据清单（聊天 / 预设 / MCP / 配置 / 会话日志；逐类导出导入）。
 * 分工：「一键备份 / 一键恢复」= 配置 + 全部聊天，一个文件；数据清单 = 按类单独导出导入（配置是其中一类）。
     只统计本机数据（localStorage + 应用数据目录），**不扫描工作区文件**（知识库 / 工作流等归「知识管理」）。
     导入导出与文件 IO 集中在 src/lib/settingsData.ts（「基础 → 常用操作」的导出 Markdown 也共用同一套工具）。 -->
<script setup lang="ts">
import { aikmDsh, aikmIpcAvailable } from '@/lib/aikmIpc'
import { ref, computed, onMounted } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { usestore } from '@/store'
import { getPlatform } from '@/platform'
import UsageChart from './UsageChart.vue'
import { useUsageSummary } from '@/composables/useUsageSummary'
import { formatTokenCount, formatTokenCountExact, formatUsageClock, usageDaysTotal, type UsageDayBucket } from '@/shared/usageStats'
import {
  BACKUP_KEYS,
  LOCAL_STORAGE_LIMIT,
  countEntries,
  exportChats,
  exportDataGroup,
  exportFullBackup,
  formatBytes,
  importChats,
  importDataGroup,
  importFullBackup,
  lsSizeOf,
  lsTotalBytes,
  readLsJson,
} from '@/lib/settingsData'

const store = usestore()
const zh = () => store.locales === 'zh'

/**
 * 统计版本号：localStorage 不是响应式的，导入 / 清理 / 刷新后靠它让下面的 computed 重新读一次，
 * 否则「数据清单」与「一键备份」的数量、占用会停在打开页面那一刻。
 */
const dataRev = ref(0)

// ================ 模型用量（总体：全部来源合计） ================
// 账本只记本版本启用之后的请求（不做历史回填），所以这里的总数可能小于聊天里
// 历史消息自带的 tokenStats 之和——口径以账本为准，页面文案已说明。
const usageRange = ref<number>(30)
const {
  summary: usageSummary,
  available: usageAvailable,
  loading: usageLoading,
  reload: reloadUsage,
} = useUsageSummary()

const EMPTY_GRAND = {
  prompt: 0, completion: 0, total: 0, requests: 0, today: 0,
  days: {} as Record<string, UsageDayBucket>,
}
/** 全部来源合计（没有快照时给零值，模板不用到处判空） */
const usageGrand = computed(() => usageSummary.value?.grand || EMPTY_GRAND)
/** 当前图表范围（7/30/90/全部）的合计，与「全部时间」分开显示。 */
const usageRangeTotal = computed(() => usageDaysTotal(usageGrand.value.days, usageRange.value))
const usageUpdatedText = computed(() => (usageSummary.value ? formatUsageClock(usageSummary.value.generatedAt) : ''))

/** 会话日志会话数（主进程 sessionLog 列表；非桌面版 / 读取失败为 null） */
const sessionLogCount = ref<number | null>(null)
/** 应用数据目录（userData 路径；主进程返回） */
const dataDirPath = ref('')
/** 本机 localStorage 占用（字节） */
const lsBytes = ref(0)
/** 可安全清理的缓存占用（字节） */
const cacheBytes = ref(0)

/** 占用文本，如 "24.5 KB / 100 MB · 0.02%" */
const lsText = computed(() => {
  const pct = (lsBytes.value / LOCAL_STORAGE_LIMIT) * 100
  return `${formatBytes(lsBytes.value)} / ${LOCAL_STORAGE_LIMIT / (1024 * 1024)} MB · ${pct < 0.01 ? '<0.01' : pct.toFixed(1)}%`
})
/** 进度条宽度百分比（0~100） */
const lsPct = computed(() => Math.min((lsBytes.value / LOCAL_STORAGE_LIMIT) * 100, 100))
const cacheText = computed(() => formatBytes(cacheBytes.value))

/** 配置类键（备份范围内、且本机确实存在的）——配置行与一键备份的汇总都用它 */
const cfgKeys = computed(() => {
  void dataRev.value
  return BACKUP_KEYS.filter(k => localStorage.getItem(k) !== null)
})
/** 聊天会话数（一键备份行显示总量用） */
const chatCount = computed(() => {
  void dataRev.value
  const list = readLsJson('ai-chats')
  return Array.isArray(list) ? list.length : 0
})
/** 一键备份行的汇总文本，如 "25 项配置 · 3 个聊天" */
const fullText = computed(() => `${cfgKeys.value.length} ${zh() ? '项配置' : 'config items'} · ${chatCount.value} ${zh() ? '个聊天' : 'chats'}`)

/** 数据清单：每类本机数据的数量与占用；nav=跳转目标 / io=可导出导入 / clear=可清空 */
const dataRows = computed(() => {
  void dataRev.value
  const chatList = readLsJson('ai-chats')
  const chats = Array.isArray(chatList) ? chatList : []
  const msgCount = chats.reduce((n: number, c: any) => n + (Array.isArray(c?.messages) ? c.messages.length : 0), 0)
  const presetCount = countEntries(readLsJson('agentPresets'))
  const mcpCount = countEntries(readLsJson('mcpServers'))
  return [
    { key: 'chats', icon: 'fa fa-comments-o', label: zh() ? '聊天记录' : 'Chats',
      count: `${chats.length} ${zh() ? '个会话' : 'chats'} · ${msgCount} ${zh() ? '条消息' : 'messages'}`,
      bytes: lsSizeOf(['ai-chats', 'ai-chats-index']), nav: '', io: true, clear: false, openFolder: '' },
    { key: 'presets', icon: 'fa fa-address-book-o', label: zh() ? 'Agent 预设' : 'Agent presets',
      count: `${presetCount} ${zh() ? '个' : 'items'}`, bytes: lsSizeOf(['agentPresets']), nav: 'agentpreset', io: true, clear: false, openFolder: '' },
    { key: 'mcp', icon: 'fa fa-plug', label: zh() ? 'MCP 服务' : 'MCP servers',
      count: `${mcpCount} ${zh() ? '个' : 'items'}`, bytes: lsSizeOf(['mcpServers']), nav: 'mcp', io: true, clear: false, openFolder: '' },
    { key: 'config', icon: 'fa fa-cog', label: zh() ? '界面、模型与协作配置' : 'UI, model & collab config',
      count: `${cfgKeys.value.length} ${zh() ? '项' : 'keys'}`, bytes: lsSizeOf(cfgKeys.value), nav: '', io: true, clear: false, openFolder: '' },
    { key: 'logs', icon: 'fa fa-list-alt', label: zh() ? '会话日志' : 'Session logs',
      count: sessionLogCount.value == null ? '—' : `${sessionLogCount.value} ${zh() ? '个会话' : 'sessions'}`,
      bytes: 0, nav: 'sessionlog', io: false, clear: true, openFolder: 'session-logs' },
  ]
})

/** 刷新统计：本机占用 / 可清理缓存 / 数据目录路径 / 会话日志会话数 */
const refresh = async () => {
  dataRev.value++
  lsBytes.value = lsTotalBytes()
  if (!aikmIpcAvailable()) {
    cacheBytes.value = 0
    dataDirPath.value = ''
    sessionLogCount.value = null
    return
  }
  try { cacheBytes.value = (await getPlatform().app.userdataCacheInfo())?.bytes || 0 } catch { cacheBytes.value = 0 }
  try { dataDirPath.value = (await getPlatform().app.dataDirPath())?.path || '' } catch { /* 旧版本主进程无该通道：路径留空 */ }
  try {
    const list = await aikmDsh?.sessionLog?.list?.()
    sessionLogCount.value = Array.isArray(list) ? list.length : null
  } catch { sessionLogCount.value = null }
}

/** 在系统文件管理器中打开本机数据目录（配置 / 缓存 / 会话日志所在位置） */
const openDataDir = async () => {
  if (!aikmIpcAvailable()) {
    ElMessage.warning(zh() ? '浏览器模式下无法打开本机目录' : 'Not available in browser mode')
    return
  }
  try {
    const res = await getPlatform().app.openDataDir()
    if (res?.success) ElMessage.success(zh() ? `已打开数据目录：${res.path}` : `Opened data folder: ${res.path}`)
    else ElMessage.error((zh() ? '打开失败：' : 'Failed: ') + (res?.error || ''))
  } catch (e: any) {
    ElMessage.error((zh() ? '打开失败：' : 'Failed: ') + (e?.message || String(e)))
  }
}

/** 在系统文件管理器中打开数据目录下的子目录（如会话日志 session-logs；仅桌面版） */
const openDataSubDir = async (sub: string) => {
  if (!aikmIpcAvailable()) {
    ElMessage.warning(zh() ? '浏览器模式下无法打开本机目录' : 'Not available in browser mode')
    return
  }
  try {
    const res = await getPlatform().app.openDataDir(sub)
    if (res?.success) ElMessage.success(zh() ? `已打开：${res.path}` : `Opened: ${res.path}`)
    else ElMessage.error((zh() ? '打开失败：' : 'Failed: ') + (res?.error || ''))
  } catch (e: any) {
    ElMessage.error((zh() ? '打开失败：' : 'Failed: ') + (e?.message || String(e)))
  }
}

/** 行内「打开所在文件夹」：'session-logs' = 数据目录下的子目录 */
const openRowFolder = async (kind: string) => {
  if (kind === 'session-logs') return openDataSubDir('session-logs')
}

/** 清理可安全删除的缓存（Chromium 缓存 / Word 预览图片缓存；不动配置、聊天、日志） */
const cleanCache = async () => {
  await refresh()
  const size = cacheBytes.value
  if (size <= 0) {
    ElMessage.info(zh() ? '当前没有可清理的缓存' : 'No cache to clean right now')
    return
  }
  try {
    await ElMessageBox.confirm(
      zh()
        ? `确定清理缓存文件吗（当前约 ${formatBytes(size)}）？只清理浏览器缓存/临时文件（Cache、Code Cache、GPUCache 等）与 Word 预览图片缓存（docx-media，重开 Word 文件会自动重新提取），不会删除任何配置、聊天记录、会话日志或账号数据。`
        : `Clean cache files now (about ${formatBytes(size)})? Only Chromium cache/temp files (Cache, Code Cache, GPUCache, etc.) and the Word preview image cache (docx-media, re-extracted on next open) will be removed. Config, chats, session logs and credentials are NOT affected.`,
      zh() ? '提示' : 'Confirm',
      { confirmButtonText: zh() ? '清理' : 'Clean', cancelButtonText: zh() ? '取消' : 'Cancel', type: 'warning' }
    )
    const res = await getPlatform().app.cleanUserdataCache()
    if (res?.ok) {
      ElMessage.success(zh() ? `已清理缓存 ${formatBytes(res.freed || 0)}` : `Cache cleaned: ${formatBytes(res.freed || 0)}`)
      if (res.failed && res.failed.length) {
        ElMessage.warning(zh()
          ? `部分缓存正在被占用，已标记为下次启动时自动补清：${res.failed.join('、')}`
          : `Some cache is in use and is scheduled to be fully cleared on next startup: ${res.failed.join(', ')}`)
      }
    } else {
      ElMessage.error(zh() ? '清理失败：' + (res?.error || '未知错误') : 'Clean failed: ' + (res?.error || 'unknown error'))
    }
    await refresh()
  } catch { /* 用户取消 */ }
}

/** 清空全部会话日志（智能体/会话的原始事件记录，仅桌面版） */
const clearSessionLog = async () => {
  if (!aikmDsh?.sessionLog) {
    ElMessage.warning(zh() ? '浏览器模式下无法清空会话日志' : 'Not available in browser mode')
    return
  }
  try {
    await ElMessageBox.confirm(
      zh()
        ? '确定清空全部会话日志吗？该日志是智能体/会话的原始事件记录（用于「设置 → 日志」检视），清空后不可恢复。正在运行的智能体任务请先停止。'
        : 'Clear all session logs? These are the raw event records shown in Settings → Session Log and cannot be recovered.',
      zh() ? '提示' : 'Confirm',
      { confirmButtonText: zh() ? '确定' : 'OK', cancelButtonText: zh() ? '取消' : 'Cancel', type: 'warning' }
    )
    const res = await aikmDsh.sessionLog.clearAll()
    if (res?.success === false) throw new Error(zh() ? '清空失败' : 'clear failed')
    ElMessage.success(zh() ? '已清空全部会话日志' : 'All session logs cleared')
    await refresh()
  } catch { /* 用户取消 / 清空失败：取消不做处理 */ }
}

/** 导入完成：让内存中的 store 重新读一次存档（界面 / 模型 / 预设 / MCP 等随之生效）并刷新统计 */
const onImported = () => {
  try { void store.loadConfig?.() } catch { /* 忽略 */ }
  void refresh()
}
/** 行内动作：导出（聊天记录走各自的处理函数，其余按类导出） */
const exportRow = (key: string) => (key === 'chats' ? exportChats(zh()) : exportDataGroup(key, zh()))
/** 行内动作：导入（聊天记录为合并导入，其余为覆盖导入，均需确认） */
const importRow = (key: string) => (key === 'chats' ? importChats(zh(), onImported) : importDataGroup(key, zh(), onImported))
/** 一键备份：全部配置 + 全部聊天记录，一个文件（数据清单里的分类导出是它的子集） */
const backupAll = () => exportFullBackup(zh())
/** 一键恢复：从一键备份文件恢复（兼容旧的配置备份 / 聊天记录导出） */
const restoreAll = () => importFullBackup(zh(), onImported)
/** 前往对应设置页（由 Set.vue 的 settingsNav 监听完成跳转） */
const goTo = (nav: string) => { store.settingsNav = nav }

onMounted(refresh)
</script>

<template>
  <div class="settings-section data-settings">
    <!-- ① 模型用量（总体：所有来源合计；各来源明细在「模型 → 来源」） -->
    <div v-if="usageAvailable" class="settings-group">
      <h3>{{ zh() ? '模型用量' : 'Model Usage' }}</h3>
      <div class="config-description" style="margin:0 0 8px 2px;">{{ zh()
        ? '本机所有模型请求的累计用量（聊天 / 知识库 / 工作流 / 智能体 / 集群 / 插件），按本地日期统计；只统计本版本启用账本之后的请求，不做历史回填。各来源的明细见「模型 → 来源」。'
        : 'Total token usage of every model request on this machine (chat / KB / workflow / agent / swarm / plugins), bucketed by local date. Only requests recorded since this version (no backfill); per-source detail lives in Models → Sources.' }}</div>

      <div class="form-group">
        <label>{{ zh() ? '总用量' : 'Total' }}</label>
        <div class="usage-totals">
          <span class="usage-total" :title="(zh() ? '全部时间累计' : 'All time') + ' · ' + formatTokenCountExact(usageGrand.total)">
            <b>{{ formatTokenCount(usageGrand.total) }}</b><i>{{ zh() ? '全部时间' : 'all time' }}</i>
          </span>
          <span class="usage-total" :title="(zh() ? '今天（本地日期）' : 'Today (local date)') + ' · ' + formatTokenCountExact(usageGrand.today)">
            <b>{{ formatTokenCount(usageGrand.today) }}</b><i>{{ zh() ? '今日' : 'today' }}</i>
          </span>
          <span class="usage-total" :title="(zh() ? '输入 token' : 'Input tokens') + ' · ' + formatTokenCountExact(usageGrand.prompt)">
            <b>{{ formatTokenCount(usageGrand.prompt) }}</b><i>{{ zh() ? '输入' : 'input' }}</i>
          </span>
          <span class="usage-total" :title="(zh() ? '输出 token' : 'Output tokens') + ' · ' + formatTokenCountExact(usageGrand.completion)">
            <b>{{ formatTokenCount(usageGrand.completion) }}</b><i>{{ zh() ? '输出' : 'output' }}</i>
          </span>
          <span class="usage-total" :title="zh() ? '请求次数：一次模型调用算一次，重试也各算一次' : 'Requests: one per model call, retries counted separately'">
            <b>{{ usageGrand.requests.toLocaleString() }}</b><i>{{ zh() ? '请求' : 'calls' }}</i>
          </span>
        </div>
      </div>

      <div class="usage-chart-head">
        <span class="usage-chart-title">{{ zh() ? '每日消耗' : 'Daily usage' }}</span>
        <div class="usage-range" :title="zh() ? '时间范围' : 'Range'">
          <span v-for="r in [7, 30, 90, 0]" :key="r" :class="{ active: usageRange === r }"
            @click="usageRange = r">{{ r === 0 ? (zh() ? '全部' : 'All') : r + (zh() ? '天' : 'd') }}</span>
        </div>
        <span class="usage-range-total" :title="(zh() ? '当前图表范围合计' : 'Total in selected range') + ' · ' + formatTokenCountExact(usageRangeTotal)">
          {{ zh() ? '范围合计' : 'Range total' }} {{ formatTokenCount(usageRangeTotal) }}
        </span>
        <span class="usage-refresh" :class="{ busy: usageLoading }" @click="reloadUsage" :title="zh() ? '刷新用量' : 'Refresh usage'">
          <i class="fa" :class="usageLoading ? 'fa-spinner fa-spin' : 'fa-refresh'"></i>
        </span>
      </div>
      <UsageChart :days="usageGrand.days" :range="usageRange" :zh="zh()" :empty-text="zh()
        ? '还没有用量记录：从本版本起每次模型请求都会自动记账（不做历史回填），发一次消息就能看到数据。'
        : 'No usage yet: every model request is recorded from this version on (no backfill). Send a message to see data.'" />
      <div class="usage-foot">
        <span v-if="usageUpdatedText">{{ zh() ? '更新于' : 'Updated' }} {{ usageUpdatedText }}</span>
        <span>{{ zh() ? '账本文件：数据目录 / usage（按月 JSONL，只读）' : 'Ledger: data folder / usage (monthly JSONL, read-only)' }}</span>
      </div>
    </div>

    <!-- ② 使用总览（本机占用 / 数据目录 / 一键备份 / 旧版聊天 / 缓存） -->
    <div class="settings-group">
      <h3>{{ zh() ? '使用总览' : 'Overview' }}</h3>
      <div class="config-description" style="margin:0 0 8px 2px;">{{ zh()
        ? '本页只统计本机数据（localStorage + 应用数据目录）；工作区里的知识库、工作流、数据画布等文件不算在内（请在「知识管理」查看）。「一键备份」把配置与聊天记录打成一个文件；单项导出 / 导入在下方数据清单里。'
        : 'This page counts local data only (localStorage + app data folder); workspace files (knowledge bases, workflows, data canvases) are excluded (see Knowledge Management). Backup all packs config and chats into one file; per-item export / import lives in the inventory below.' }}</div>
      <!-- 本地存储占用（与「其他 → 系统状态」同一口径；占用统计的刷新在下方「刷新」按钮） -->
      <div class="form-group">
        <label>{{ zh() ? '本地存储' : 'Local Storage' }}</label>
        <div class="storage-usage">
          <div class="storage-bar" :title="lsText">
            <div class="storage-bar-fill" :style="{ width: lsPct + '%' }"
                 :class="{ warn: lsPct > 70, danger: lsPct > 90 }"></div>
          </div>
          <span class="storage-text">{{ lsText }}</span>
        </div>
      </div>
      <!-- 应用数据目录（配置 / 缓存 / 会话日志所在位置） -->
      <div class="form-group">
        <label>{{ zh() ? '数据目录' : 'Data Folder' }}</label>
        <div class="input-with-button">
          <input :value="dataDirPath" readonly
                 :placeholder="zh() ? '（桌面版显示本机数据目录，非桌面版为空）' : '(shown on desktop)'"/>
          <div class="button" style="width:auto;padding:0 10px;" @click="openDataDir"
               :title="zh() ? '在系统文件管理器中打开' : 'Open in file manager'">
            <i class="fa fa-folder-open"></i>
          </div>
        </div>
      </div>
      <!-- 一键备份 / 一键恢复：全部配置 + 全部聊天记录打成一个文件；单项导出导入在下方数据清单里 -->
      <div class="form-group">
        <label>{{ zh() ? '一键备份' : 'Backup' }}</label>
        <div class="data-actions cfg-actions">
          <div class="button data-btn" @click="backupAll"
               :title="zh() ? '把全部配置与全部聊天记录备份成一个 JSON 文件（不含会话日志 / 用量账本 / 主进程凭据库）' : 'Back up all config and every chat into one JSON file (session logs, usage ledger and the credential store are not included)'">
            <i class="fa fa-download"></i> {{ zh() ? '一键备份' : 'Backup all' }}
          </div>
          <div class="button data-btn" @click="restoreAll"
               :title="zh() ? '从一键备份文件恢复：配置覆盖、聊天按 id 合并（也接受旧的配置备份 / 聊天记录导出）' : 'Restore from a backup file: config overwritten, chats merged by id (older config / chat exports are accepted too)'">
            <i class="fa fa-upload"></i> {{ zh() ? '一键恢复' : 'Restore' }}
          </div>
          <!-- 汇总贴右（与数据清单的“占用”列同一视觉基线），不放进 label，避免 120px 标签列放不下而换行撑高整行 -->
          <span class="cfg-count">{{ fullText }}</span>
        </div>
      </div>
      <!-- 可清理缓存（Chromium 缓存 / Word 预览图片缓存；大小显示在左侧标签内） -->
      <div class="form-group">
        <label>{{ zh() ? '可清理缓存' : 'Cache' }}<span class="label-size">{{ cacheText }}</span></label>
        <div class="data-actions">
          <div class="button data-btn" @click="refresh()" :title="zh() ? '重新统计占用与缓存大小' : 'Recalculate usage and cache size'">
            <i class="fa fa-refresh"></i> {{ zh() ? '刷新' : 'Refresh' }}
          </div>
          <div class="button data-btn" @click="cleanCache"
               :title="zh() ? '清理缓存文件（不动配置 / 聊天 / 日志）' : 'Clean cache files (config, chats and logs untouched)'">
            <i class="fa fa-eraser"></i> {{ zh() ? '清理缓存' : 'Clean' }}
          </div>
        </div>
      </div>
    </div>

    <!-- ③ 数据清单（数量 + 占用 + 前往 / 导出 / 导入 / 清空） -->
    <div class="settings-group">
      <h3>{{ zh() ? '数据清单' : 'Data Inventory' }}</h3>
      <div class="data-list">
        <div v-for="row in dataRows" :key="row.key" class="data-row">
          <i class="fa" :class="row.icon"></i>
          <span class="data-row-label" :title="row.label">{{ row.label }}</span>
          <span class="data-row-count">{{ row.count }}</span>
          <span class="data-row-size">{{ row.bytes ? formatBytes(row.bytes) : '—' }}</span>
          <div class="data-actions">
            <div v-if="row.io" class="button data-act" @click="exportRow(row.key)"
                 :title="zh() ? `导出${row.label}为 JSON 备份文件` : `Export ${row.label} as JSON`">
              <i class="fa fa-download"></i>
            </div>
            <div v-if="row.io" class="button data-act" @click="importRow(row.key)"
                 :title="zh() ? `从 JSON 备份导入${row.label}（覆盖当前数据，需确认）` : `Import ${row.label} from JSON (overwrites current)`">
              <i class="fa fa-upload"></i>
            </div>
            <div v-if="row.clear" class="button data-act" @click="clearSessionLog"
                 :title="zh() ? '清空全部会话日志（智能体的原始事件记录，不可恢复）' : 'Clear all session logs (raw event records, unrecoverable)'">
              <i class="fa fa-trash"></i>
            </div>
            <div v-if="row.openFolder" class="button data-act" @click="openRowFolder(row.openFolder)"
                 :title="zh() ? '打开会话日志所在文件夹' : 'Open the session log folder'">
              <i class="fa fa-folder-open"></i>
            </div>
            <div v-if="row.nav" class="button data-act" @click="goTo(row.nav)"
                 :title="zh() ? '前往对应设置页' : 'Open the related settings page'">
              <i class="fa fa-arrow-right"></i>
            </div>
          </div>
        </div>
      </div>
      <div class="config-description" style="margin-left:0">
        {{ zh()
          ? '导入会覆盖对应数据（弹框确认）；聊天记录为合并导入（相同会话跳过），预设已改用文件夹存储时导入会同时写成 .agent 文件。想连聊天一起备份就点上方「一键备份」；清空聊天 / 初始化等破坏性操作在「基础 → 常用操作」中。'
          : 'Import overwrites the related data (with confirmation); chats are merged (same chat skipped) and, when presets are stored in a folder, imported presets are also written as .agent files. Use Backup all above to back up config and chats together; destructive actions (clear chats, initialize) live under Basic → Common Actions.' }}
      </div>
    </div>
  </div>
</template>

<style scoped>
/* ====== 组容器（与设置页其余面板一致） ====== */
.data-settings { padding: 2px; }
.settings-group { margin-bottom: 5px; padding: 8px; }
.settings-group:last-child { margin-bottom: 0; }
.settings-group h3 {
  position: relative;
  color: var(--fontActiveColor);
  margin: 0 0 10px 0;
  padding: 0 0 8px 10px;
  border-bottom: 1px solid var(--borderColor);
  font-size: 14px;
  font-weight: 600;
}
.settings-group h3::before {
  content: '';
  position: absolute;
  left: 0; top: 3px; bottom: 9px; width: 3px;
  border-radius: 2px;
  background: var(--fontActiveColor);
}

/* ====== 表单组 / 控件 ====== */
.form-group { display: flex; align-items: center; margin-bottom: 5px; }
.form-group > * { margin: 0; }
.form-group:last-child { margin-bottom: 0; }
.form-group label {
  width: 120px; min-width: 120px;
  color: var(--fontColor); font-size: 14px;
  user-select: none; line-height: 1; flex-shrink: 0;
}
.form-group input,
.form-group textarea {
  flex: 1; padding: 2px 4px;
  border: 1px solid var(--borderColor); border-radius: 5px;
  background-color: var(--menuColor); color: var(--fontColor);
  font-size: 14px; transition: border-color 0.2s ease; margin: 0px;
}
.form-group input, .form-group select { height: 33px; box-sizing: border-box; }
.form-group select { background-color: var(--backgroundColor); }
.form-group input:focus, .form-group select:focus, .form-group textarea:focus {
  outline: none; border-color: var(--fontActiveColor);
}
.input-with-button { flex: 1; min-width: 0; display: flex; align-items: stretch; gap: 5px; }
.input-with-button > input, .input-with-button > select { flex: 1; min-width: 0; margin: 0; }
.input-with-button > .button {
  flex-shrink: 0; height: auto; align-self: stretch;
  display: inline-flex; align-items: center; justify-content: center;
  min-height: 0; padding: 0 6px; margin: 0; width: auto;
}

/* ====== 按钮 ====== */
.button {
  border: 1px solid var(--borderColor); border-radius: 5px;
  background-color: var(--menuColor); color: var(--fontColor);
  cursor: pointer; transition: all 0.2s ease;
  display: flex; align-items: center; justify-content: center;
  gap: 5px; font-size: 14px; white-space: nowrap;
  margin: 0px; padding: 6px 6px;
}
.button:hover { background-color: var(--menuActiveColor); color: var(--fontActiveColor); }
.button i { font-size: 14px; }

/* ====== 本地存储占用：进度条 + 大小/容量文本 ====== */
.storage-usage { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; }
.storage-bar {
  flex: 1; min-width: 0; height: 8px; border-radius: 4px;
  background-color: var(--borderColor); overflow: hidden; position: relative; cursor: default;
}
.storage-bar-fill {
  height: 100%; border-radius: 4px;
  background-color: var(--fontActiveColor); transition: width 0.3s ease;
}
.storage-bar-fill.warn { background-color: #e6a23c; }
.storage-bar-fill.danger { background-color: #e74c3c; }
.storage-text {
  flex-shrink: 0; font-size: 11px; color: var(--fontColor);
  opacity: 0.85; white-space: nowrap; user-select: all;
}

/* ====== 说明文字 ====== */
.config-description { flex: 1; font-size: 10px; color: var(--fontColor); opacity: 0.7; margin-left: 5px; }

/* ====== 使用总览 / 数据清单的行内按钮 ====== */
/* 带文字的按钮（导出全部配置 / 导入全部配置 / 刷新 / 清理缓存）：四处尺寸完全一致 */
.button.data-btn {
  flex-shrink: 0;
  height: 33px;
  box-sizing: border-box;
  padding: 0 10px;
  gap: 6px;
  font-size: 13px;
}
/* 行内图标按钮（数据清单每行的导出 / 导入 / 清空 / 打开文件夹 / 前往）：仅图标 + 悬停说明 */
.button.data-act { width: 24px; height: 24px; padding: 0; flex-shrink: 0; font-size: 12px; }
/* label 内附加的数值（如可清理缓存大小）：小号、弱化，紧跟在标题后面 */
.form-group label .label-size { margin-left: 6px; font-size: 11px; opacity: 0.7; white-space: nowrap; }
.data-actions { display: flex; align-items: center; gap: 5px; flex-shrink: 0; }
/* 一键备份行：按钮靠左、汇总贴右（占满剩余宽度，与数据清单的占用列对齐）；汇总不参与压缩，避免文字溢出卡片 */
.data-actions.cfg-actions { flex: 1; min-width: 0; }
.cfg-count { margin-left: auto; padding-left: 8px; font-size: 11px; opacity: .7; white-space: nowrap; flex-shrink: 0; }
.data-list { display: flex; flex-direction: column; gap: 4px; }
.data-row {
  display: flex; align-items: center; gap: 8px;
  padding: 5px 8px; border: 1px solid var(--borderColor); border-radius: 4px;
}
.data-row > i { width: 14px; flex-shrink: 0; color: var(--fontActiveColor); opacity: .85; }
.data-row-label { flex: 0 0 144px; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.data-row-count { flex: 1; min-width: 0; font-size: 12px; opacity: .8; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.data-row-size { flex: 0 0 76px; text-align: right; font-size: 12px; opacity: .7; }

/* ====== 模型用量（总体：数字行 + 每日图 + 范围切换） ====== */
.usage-totals { display: flex; align-items: baseline; gap: 18px; flex-wrap: wrap; flex: 1; min-width: 0; }
.usage-total { display: inline-flex; align-items: baseline; gap: 5px; }
.usage-total b { font-size: 16px; color: var(--fontActiveColor); font-variant-numeric: tabular-nums; }
.usage-total i { font-style: normal; font-size: 10px; opacity: .6; }
.usage-chart-head { display: flex; align-items: center; gap: 8px; margin: 10px 0 4px; }
.usage-range-total { margin-left: auto; font-size: 10px; opacity: .65; white-space: nowrap; }
.usage-chart-title { font-size: 13px; }
.usage-range { display: inline-flex; border: 1px solid var(--borderColor); border-radius: 4px; overflow: hidden; }
.usage-range > span { font-size: 10px; line-height: 18px; padding: 0 6px; cursor: pointer; opacity: .7; transition: all .12s; white-space: nowrap; }
.usage-range > span + span { border-left: 1px solid var(--borderColor); }
.usage-range > span:hover { background: color-mix(in srgb, var(--fontColor) 8%, transparent); opacity: 1; }
.usage-range > span.active {
  background: color-mix(in srgb, var(--fontActiveColor) 14%, transparent);
  color: var(--fontActiveColor); opacity: 1; font-weight: 600;
}
.usage-refresh {
  width: 18px; height: 18px; display: inline-flex; align-items: center; justify-content: center;
  font-size: 11px; cursor: pointer; opacity: .6; border-radius: 3px;
}
.usage-refresh:hover { opacity: 1; background: color-mix(in srgb, var(--fontColor) 8%, transparent); }
.usage-refresh.busy { opacity: .45; cursor: default; }
.usage-foot { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; font-size: 10px; opacity: .6; margin-top: 2px; }
</style>
