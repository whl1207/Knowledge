<!--
  PluginLauncherGrid.vue — 插件导航收纳后的「启动器网格」

  什么时候出现：导航栏的插件图标放不下（按实际宽度判定，见 lib/plugin/navLauncher.ts）时，
  插件图标收纳成一个 `fa fa-th-large` 图标；点它之后主面板的内容区就渲染本网格，
  用 grid 列出全部插件面板，点一张卡片即以子窗口形态打开该插件。

  卡片布局：**第一行 = 图标 + 面板名 + 「在新窗口打开」按钮**，下面三行 = 插件描述（超出用省略号裁剪）。
  这里刻意不再放「插件名」：面板名通常就等于插件名，两行写同一句话看不出信息量（踩过）。

  两种打开方式（刻意分开）：
  - 点卡片 / 标题：沿用原来的 `select`（多窗口模式 = 独立子窗口；单窗口模式 = 应用内浮层）；
  - 点标题右侧的 `fa-external-link` 按钮：**强制**开独立子窗口（单窗口模式下也能并排看），
    没有窗口壳时退回应用内浮层。按钮用 `@click.stop`，不会顺带触发卡片点击。

  底部状态栏：与知识库（knowRAG）底部状态栏同款样式，显示「共 N 个插件 / 已启用 M 个」。
  计数来自插件清单（不是面板条目数）—— 一个插件可能有多个面板、也可能一个面板都没有，
  两者混着显示会跟插件管理页对不上。
-->
<template>
  <div class="plugin-launcher-grid">
    <!-- 插件面板搜索：插件较多时直接筛选 -->
    <div v-if="entries.length" class="plg-search">
      <i class="fa fa-search"></i>
      <input v-model="keyword" :placeholder="zh ? '搜索插件…' : 'Search plugins…'" @keydown.esc="keyword = ''" />
      <i v-if="keyword" class="fa fa-times-circle" @click="keyword = ''"></i>
      <select
        v-if="categoryOptions.length > 1"
        v-model="category"
        class="plg-category-select"
        :title="zh ? '按分类筛选插件' : 'Filter plugins by category'"
      >
        <option value="">{{ zh ? '全部分类' : 'All categories' }}</option>
        <option v-for="c in categoryOptions" :key="c" :value="c">{{ categoryLabel(c) }}</option>
      </select>
      <i class="fa fa-cogs plg-settings" :title="zh ? '插件管理设置' : 'Plugin settings'" @click="$emit('settings')"></i>
    </div>

    <div v-if="!filteredEntries.length" class="plg-empty">
      <i class="fa fa-puzzle-piece plg-empty-icon"></i>
      <div class="plg-empty-title">{{ keyword || category ? (zh ? '没有匹配的插件' : 'No matching plugin') : (showDisabled ? (zh ? '没有未启用的插件' : 'No disabled plugins') : (zh ? '没有启用中的插件面板' : 'No enabled plugin panel')) }}</div>
      <div class="plg-empty-text">
        {{ keyword || category
          ? (zh ? '换个关键词或分类试试。' : 'Try another keyword or category.')
          : (showDisabled
            ? (zh ? '所有插件都已启用。' : 'All plugins are enabled.')
            : (zh
              ? '插件启用后，它的主面板会出现在这里。可前往「设置 → 插件 → 管理」启用插件。'
              : 'Once a plugin is enabled, its main panel shows up here. Enable plugins under Settings → Plugins → Manage.')) }}
      </div>
    </div>

    <!-- 直接铺网格：不放「全部插件 / 计数 / 点击以子窗口打开」这类页头（计数在底部状态栏） -->
    <div v-else class="plg-grid scoll">
      <div
        v-for="e in filteredEntries"
        :key="e.key"
        class="plg-card"
        :class="{ active: e.key === highlight, disabled: e.disabled }"
        :title="e.disabled ? (zh ? `点击启用 ${e.title}` : `Click to enable ${e.title}`) : (e.description ? `${e.title} — ${e.description}` : e.title)"
        @click="onCardClick(e)"
      >
        <!-- 第一行：图标 + 标题 + 「在新窗口打开」按钮（按钮只避开卡片点击，标题点击行为不变） -->
        <div class="plg-card-head">
          <div class="plg-card-icon"><i :class="e.icon"></i></div>
          <div class="plg-card-title">{{ e.title }}</div>
          <button
            v-if="!e.disabled"
            class="plg-card-open"
            type="button"
            :title="zh ? '在新窗口打开' : 'Open in new window'"
            :aria-label="zh ? '在新窗口打开' : 'Open in new window'"
            @click.stop="$emit('open-window', e.key)"
          >
            <i class="fa fa-external-link"></i>
          </button>
        </div>
        <!-- 下面三行：插件描述（没有描述时不占位） -->
        <div v-if="e.description" class="plg-card-desc">{{ e.description }}</div>
      </div>
    </div>

    <!-- 底部状态栏：与知识库 knowRAG 的 prep-status-panel 同款（menuColor 底 + 上边框 + 小字号） -->
    <div class="plg-status">
      <span class="plg-status-item">
        {{ zh ? `${totalCount} 个插件 · ${enabledCount} 已启用` : `${totalCount} plugins · ${enabledCount} enabled` }}
      </span>
      <button
        v-if="disabledPlugins.length || showDisabled"
        class="plg-status-toggle"
        :class="{ on: showDisabled }"
        type="button"
        :title="showDisabled ? (zh ? '返回已启用的插件面板' : 'Back to enabled plugin panels') : (zh ? '显示未启用的插件，点击卡片即可启用' : 'Show disabled plugins; click a card to enable it')"
        @click="toggleDisabled"
      >
        {{ showDisabled ? (zh ? '返回已启用' : 'Enabled only') : (zh ? `未启用 ${disabledPlugins.length}` : `${disabledPlugins.length} disabled`) }}
      </button>
    </div>
  </div>
</template>

<script lang="ts">
/**
 * 入口条目：与 `panel.main` 槽位条目同源（key / 图标 / 标题），另加归属插件的描述。
 * 用独立的普通 `<script>` 导出类型：`<script setup>` 里不允许 export。
 */
export interface PluginLauncherDisabledPlugin {
  id: string
  name: string
  description?: string
  category?: string
}

export interface PluginLauncherEntry {
  key: string
  icon: string
  title: string
  /** 所属插件显示名（内置面板或拿不到插件名时为空串；仅用于提示，不直接显示） */
  pluginName?: string
  /** 所属插件描述（清单里的 description；空串表示没有描述，描述行整行不渲染） */
  description?: string
  /** 插件所在分类目录（空串 = 未分类 / 根目录） */
  category?: string
  /** 启动器里展示的「未启用」卡片：点击走启用而不是打开 */
  disabled?: boolean
}
</script>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'

const props = withDefaults(
  defineProps<{
    entries: PluginLauncherEntry[]
    /** 中文界面（由调用方注入，组件自己不去读 store，方便复用与单测） */
    zh?: boolean
    /** 当前已打开的插件面板 key（卡片高亮用） */
    highlight?: string
    /** 插件总数（含未启用） */
    totalCount?: number
    /** 已启用的插件数 */
    enabledCount?: number
    /** 未启用的插件（状态栏「查看未启用」列表） */
    disabledPlugins?: PluginLauncherDisabledPlugin[]
  }>(),
  { zh: true, highlight: '', totalCount: 0, enabledCount: 0, disabledPlugins: () => [] },
)

const emit = defineEmits<{
  (e: 'select', key: string): void
  (e: 'open-window', key: string): void
  (e: 'settings'): void
  (e: 'enable-plugin', id: string): void
}>()

const keyword = ref('')
const category = ref('')
const showDisabled = ref(false)
const categoryLabel = (c: string) => c || (props.zh ? '未分类' : 'Uncategorized')
const categoryOptions = computed(() => {
  const set = new Set<string>()
  const list = showDisabled.value ? props.disabledPlugins : props.entries
  for (const e of list) set.add(String(e.category || ''))
  return Array.from(set).sort((a, b) => categoryLabel(a).localeCompare(categoryLabel(b), props.zh ? 'zh-Hans-CN' : 'en'))
})
const typedDisabledCards = computed<PluginLauncherEntry[]>(() => props.disabledPlugins.map((p) => ({
  key: p.id,
  icon: 'fa fa-puzzle-piece',
  title: p.name,
  pluginName: p.name,
  description: p.description || '',
  category: p.category || '',
  disabled: true,
})))
const matchesFilter = (title: string, pluginName: string, description: string, cat: string) => {
  if (category.value && cat !== category.value) return false
  const kw = keyword.value.trim().toLowerCase()
  if (!kw) return true
  return `${title} ${pluginName} ${description}`.toLowerCase().includes(kw)
}
const filteredEntries = computed(() => {
  const base = showDisabled.value ? typedDisabledCards.value : props.entries
  return base.filter((e) => matchesFilter(e.title || '', e.pluginName || '', e.description || '', String(e.category || '')))
})
const toggleDisabled = () => {
  showDisabled.value = !showDisabled.value
  keyword.value = ''
  category.value = ''
}
const onCardClick = (e: PluginLauncherEntry) => {
  if (e.disabled) emit('enable-plugin', e.key)
  else emit('select', e.key)
}
// 分类被移除（插件停用 / 卸载）后回到全部分类，避免空白页
watch(categoryOptions, (opts) => {
  if (category.value && !opts.includes(category.value)) category.value = ''
})
</script>

<style scoped>
.plugin-launcher-grid {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background-color: var(--backgroundColor);
  color: var(--fontColor);
}

.plg-search {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  margin: 5px;
  height: 30px;
  padding: 0 9px;
  border: 1px solid var(--borderColor);
  border-radius: 6px;
  background: var(--backgroundColor);
  color: var(--fontColor);
}
.plg-search .fa { font-size: 11px; opacity: .55; flex-shrink: 0; cursor: pointer; }
.plg-search .plg-settings { opacity: .8; padding-left: 6px; border-left: 1px solid var(--borderColor); }
.plg-search .plg-settings:hover { opacity: 1; color: var(--fontActiveColor); }
.plg-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--fontColor);
  font-size: 12px;
}
.plg-search .plg-category-select {
  flex: 0 1 auto;
  max-width: 118px;
  min-width: 74px;
  height: 22px;
  padding: 0 4px;
  border: 0;
  border-left: 1px solid var(--borderColor);
  border-radius: 0;
  outline: none;
  background: transparent;
  color: var(--fontColor);
  font-size: 12px;
  cursor: pointer;
}

/* 插件卡片网格：按可用宽度自动换列（最小 200px），窗口越宽列越多。
   卡片比原来高（第一行图标+标题，下面三行描述），列宽也相应放大 */
.plg-grid {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  grid-auto-rows: min-content;
  gap: 10px;
  padding: 5px;
}
.plg-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border: 1px solid var(--borderColor);
  border-radius: 8px;
  background-color: var(--menuColor);
  cursor: pointer;
  transition: all 0.2s ease;
}
.plg-card:hover,
.plg-card.active {
  border-color: var(--fontActiveColor);
  background-color: var(--menuActiveColor);
  color: var(--fontActiveColor);
  transform: translateY(-1px);
}
.plg-card.disabled { opacity: .72; border-style: dashed; }
.plg-card.disabled:hover { opacity: 1; }
/* 第一行：图标 + 标题 */
.plg-card-head {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}
.plg-card-icon {
  width: 30px;
  height: 30px;
  flex: 0 0 30px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 7px;
  background-color: var(--backgroundColor);
  font-size: 16px;
}
.plg-card-title {
  min-width: 0;
  flex: 1;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 「在新窗口打开」：只在卡片悬停/聚焦时显形，平时不抢视觉；点它不会触发卡片点击 */
.plg-card-open {
  flex: 0 0 auto;
  width: 22px;
  height: 22px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: inherit;
  font-size: 11px;
  cursor: pointer;
  opacity: 0;
  transition: opacity .12s ease, background-color .12s ease, border-color .12s ease;
}
.plg-card:hover .plg-card-open,
.plg-card.active .plg-card-open,
.plg-card-open:focus-visible {
  opacity: .65;
}
.plg-card-open:hover {
  opacity: 1;
  border-color: var(--borderColor);
  background-color: var(--backgroundColor);
}
/* 触屏/无悬停设备：常显，否则点不到 */
@media (hover: none) {
  .plg-card-open { opacity: .6; }
}
/* 下面三行：插件描述，超出用省略号裁剪（完整内容在卡片 title 提示里） */
.plg-card-desc {
  font-size: 11px;
  line-height: 1.4;
  opacity: 0.62;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  -webkit-box-orient: vertical;
  /* 未支持 -webkit-line-clamp 时退化为单行省略 */
  text-overflow: ellipsis;
}

/* ===== 底部状态栏：与知识库 knowRAG 的 prep-status-panel 同款
   （menuColor 底 + 上边框 + 小字号 + 不换行；计数与提示分列两端） ===== */
.plg-status {
  display: flex;
  flex-direction: row;
  align-items: center;
  flex-wrap: nowrap;
  column-gap: 12px;
  padding: 6px 10px;
  background: var(--menuColor);
  border-top: 1px solid var(--borderColor);
  border-radius: 0;
  flex-shrink: 0;
  overflow: hidden;
  min-width: 0;
  font-size: 11px;
}
.plg-status-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  opacity: 0.75;
}
.plg-status-item i {
  font-size: 11px;
}
.plg-status-item.on {
  color: var(--fontActiveColor);
  opacity: 0.95;
}
.plg-status-sep {
  width: 1px;
  align-self: stretch;
  background-color: var(--borderColor);
  flex-shrink: 0;
}
/* 右侧提示：靠右、更淡，空间不够时可被压缩截断 */
.plg-status-toggle {
  flex: 0 0 auto;
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--borderColor);
  border-radius: 4px;
  background: var(--backgroundColor);
  color: var(--fontColor);
  font-size: 11px;
  cursor: pointer;
}
.plg-status-toggle:hover,
.plg-status-toggle.on {
  border-color: var(--fontActiveColor);
  color: var(--fontActiveColor);
}
.plg-status-toggle > i { font-size: 11px; }
.plg-status-toggle + .plg-status-hint { margin-left: 0; }
.plg-status-hint {
  margin-left: auto;
  flex-shrink: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.5;
}

.plg-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 60px 20px;
  text-align: center;
}
.plg-empty-icon { font-size: 34px; opacity: 0.35; }
.plg-empty-title { font-size: 15px; font-weight: 600; color: var(--fontActiveColor); }
.plg-empty-text { max-width: 460px; font-size: 12px; line-height: 1.6; opacity: 0.8; }
</style>
