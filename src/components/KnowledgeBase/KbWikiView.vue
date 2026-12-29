<!-- KbWikiView.vue — 自动装配 + LLM 生成 + 人工修订 + 体检/关系图/日志的 Wiki -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, select, zoom, zoomIdentity } from 'd3'
import block_md from '@/components/block_md.vue'
import BlockEditor from '@/components/knowFile/view/block/BlockEditor.vue'
import {
  addCustomWikiPage,
  appendWikiLog,
  clearWikiOverride,
  findChangedWikiPages,
  getCustomWikiPages,
  getWikiOverride,
  getWikiRules,
  kbWikiLogs,
  restoreWikiRevision,
  saveWikiRevision,
} from '@/services/kbWiki'
import { compileChangedKbWikiPages, generateKbWikiPageWithAi } from '@/services/kbWikiCompile'
import {
  generateKbWikiPages,
  lintKbWikiPages,
  type KbWikiBlock,
  type KbWikiCitation,
  type KbWikiEntity,
  type KbWikiLintIssue,
  type KbWikiPage,
  type KbWikiRelation,
  type KbWikiReport,
} from '@/shared/kbWiki'

const props = defineProps<{
  store: any
  kbKey: string
  kbName: string
  blocks: KbWikiBlock[]
  entities: KbWikiEntity[]
  relations: KbWikiRelation[]
  reports: KbWikiReport[]
  communityMembers?: Record<number, string[]>
  /** 当前知识库的关系类型配置文本，用于关系标签的多语言显示。 */
  relationTypesText?: string
  /** 传入系统提示与用户提示，返回 Markdown 页面正文；不传则只提供结构化自动装配。 */
  generateText?: (system: string, user: string) => Promise<string>
}>()

const emit = defineEmits<{
  (e: 'open-file', path: string): void
}>()

type WikiRightTab = 'graph' | 'history'
const zh = computed(() => props.store.locales === 'zh')
const txt = (cn: string, en: string) => zh.value ? cn : en
const query = ref('')
const kindFilter = ref<'all' | 'entity' | 'community' | 'qa'>('all')
const staleOnly = ref(false)
const selectedPageId = ref('')
const rightTab = ref<WikiRightTab>('graph')
const rightPanelOpen = ref(true)
const maintenanceOpen = ref(false)
const maintenanceTab = ref<'lint' | 'log'>('lint')
const editing = ref(false)
const draft = ref('')
const aiBusy = ref(false)
const aiBusyPageId = ref('')
const expandedCitations = ref<Record<string, boolean>>({})
const wikiRootRef = ref<HTMLElement | null>(null)
const graphSvgRef = ref<SVGSVGElement | null>(null)
const graphTransform = ref('translate(0,0) scale(1)')
let graphZoom: any = null
let graphZoomTarget: SVGSVGElement | null = null
let wikiResizeObserver: ResizeObserver | null = null
let wikiLastNarrow = false
let rightAutoCollapsed = false

const autoPages = computed(() => generateKbWikiPages({
  kbName: props.kbName,
  blocks: props.blocks || [],
  entities: props.entities || [],
  relations: props.relations || [],
  reports: props.reports || [],
  communityMembers: props.communityMembers || {},
  zh: zh.value,
  relationTypesText: props.relationTypesText || '',
}))

const customPages = computed<KbWikiPage[]>(() => getCustomWikiPages(props.kbKey))

const pages = computed(() => [...autoPages.value, ...customPages.value].map((page) => {
  const override = getWikiOverride(props.kbKey, page.id)
  return {
    ...page,
    autoBody: page.body,
    body: override?.content ?? page.body,
    edited: !!override,
    origin: override?.origin || '',
    stale: !!override && override.baseHash !== page.sourceHash,
    override,
  }
}))

const filteredPages = computed(() => {
  const q = query.value.trim().toLowerCase()
  return pages.value.filter((page) => {
    if (kindFilter.value !== 'all' && page.kind !== kindFilter.value) return false
    if (staleOnly.value && !page.stale) return false
    if (!q) return true
    return `${page.title} ${page.subtitle}`.toLowerCase().includes(q)
  })
})
const stalePageCount = computed(() => pages.value.filter((page) => page.stale).length)

const selectedPage = computed(() => pages.value.find((page) => page.id === selectedPageId.value) || pages.value[0])

/** 展示时移除正文末尾自动生成的引用清单，改用结构化引用卡片（表格才能正常渲染）。 */
function stripCitationSection(body: string): string {
  return String(body || '')
    .replace(/(^|\n)#{1,3}[ \t]*(?:引用切片|Citations)[ \t]*\n[\s\S]*$/i, '')
    .replace(/\s+$/, '')
}
const displayBody = computed(() => stripCitationSection(selectedPage.value?.body || ''))

function citationKey(pageId: string, index: number): string {
  return `${pageId}:${index}`
}
function isCitationCollapsed(pageId: string, index: number): boolean {
  // 默认折叠；只有用户明确展开才显示正文。
  return !expandedCitations.value[citationKey(pageId, index)]
}
function toggleCitation(pageId: string, index: number): void {
  const key = citationKey(pageId, index)
  expandedCitations.value = { ...expandedCitations.value, [key]: !expandedCitations.value[key] }
}
function citationSourcePath(citation: KbWikiCitation): string {
  const block = props.blocks.find((b) => String(b.id) === String(citation.blockId))
  return String(block?.filePath || citation.filePath || '')
}
function openCitationFile(citation: KbWikiCitation): void {
  const path = citationSourcePath(citation)
  if (path) emit('open-file', path)
}

/** 把引用正文里的相对链接还原为当前知识库内的文件路径（空 = 不是本地文件链接）。 */
function resolveCitationLink(href: string, sourceFile: string): string {
  let raw = String(href || '').trim()
  if (!raw) return ''
  try { raw = decodeURIComponent(raw) } catch { /* 保留原样 */ }
  const hash = raw.indexOf('#')
  if (hash >= 0) raw = raw.slice(0, hash)
  if (!raw) return ''
  if (/^(https?:|mailto:|tel:|data:|javascript:|vbscript:)/i.test(raw)) return ''
  if (/^\/\//.test(raw)) return ''
  if (/^file:\/\//i.test(raw)) {
    raw = raw.replace(/^file:\/\//i, '')
    if (/^\/[A-Za-z]:/.test(raw)) raw = raw.slice(1)
    return raw.replace(/\\/g, '/')
  }
  let target = raw.replace(/\\/g, '/')
  if (/^[A-Za-z]:\//.test(target) || target.startsWith('/')) return target
  const base = String(sourceFile || '').replace(/\\/g, '/')
  const baseDir = base.includes('/') ? base.slice(0, base.lastIndexOf('/')) : ''
  if (!baseDir) return target
  const parts = (baseDir + '/' + target).split('/')
  const out: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') { out.pop(); continue }
    out.push(part)
  }
  return out.join('/')
}

function onCitationClick(e: MouseEvent, citation: KbWikiCitation): void {
  const target = e.target as HTMLElement
  const anchor = target?.closest?.('a') as HTMLAnchorElement | null
  if (!anchor) return
  const href = anchor.getAttribute('href') || ''
  if (!href) return
  if (href.startsWith('#')) {
    e.preventDefault()
    const id = decodeURIComponent(href.slice(1))
    const container = target.closest('.kb-wiki-citation-body') as HTMLElement | null
    const el = container ? Array.from(container.querySelectorAll('[id]')).find((node) => node.id === id) : null
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
    return
  }
  // 外部链接仍交给系统浏览器；本地相对链接则打开知识库内的对应文件。
  if (/^(https?:|mailto:|tel:)/i.test(href)) return
  const path = resolveCitationLink(href, citationSourcePath(citation))
  if (!path) return
  e.preventDefault()
  e.stopPropagation()
  emit('open-file', path)
}

const logEntries = computed(() => kbWikiLogs[props.kbKey] || [])

watch(() => props.kbKey, () => {
  selectedPageId.value = ''
  editing.value = false
  maintenanceOpen.value = false
})

function openMaintenance(tab: 'lint' | 'log'): void {
  maintenanceTab.value = tab
  maintenanceOpen.value = true
}

watch(pages, (list) => {
  if (!list.some((page) => page.id === selectedPageId.value) && list.length) selectedPageId.value = list[0].id
}, { immediate: true })

const lintIssues = computed<KbWikiLintIssue[]>(() => {
  const issues = lintKbWikiPages(pages.value)
  for (const page of pages.value) {
    if (page.stale) {
      issues.push({
        pageId: page.id,
        pageTitle: page.title,
        code: 'stale',
        severity: 'warn',
        message: page.origin === 'manual' ? '人工修订页的来源已更新（已保护，不会自动覆盖）' : 'AI 页面的来源已更新，可重新生成',
      })
    }
  }
  return issues
})

/**
 * Wiki 页面关系图：当前选中 Wiki 页 + 与它有直接页面关系的页面，不截断节点。
 * 使用 d3-force 布局，节点和连线始终对应页面链接，而不是知识库实体关系图。
 */
const graphData = computed(() => {
  const all = pages.value
  const center = selectedPage.value
  const empty = { nodes: [] as Array<{ id: string; title: string; x: number; y: number; kind: string; edited: boolean; stale: boolean; center: boolean }>, edges: [] as Array<{ from: string; to: string; x1: number; y1: number; x2: number; y2: number }>, width: 360, height: 560 }
  if (!all.length) return empty
  let list = all
  if (center) {
    const ids = new Set<string>([center.id])
    for (const link of center.links || []) ids.add(String(link))
    for (const page of all) {
      if ((page.links || []).includes(center.id)) ids.add(page.id)
    }
    list = all.filter((page) => ids.has(page.id))
    if (!list.some((page) => page.id === center.id)) list.push(center)
  }
  const nodes = list.map((page) => ({
    id: page.id,
    title: page.title,
    x: 0,
    y: 0,
    kind: page.kind,
    edited: page.edited,
    stale: page.stale,
    center: page.id === center?.id,
  }))
  if (!nodes.length) return empty
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const rawEdges: Array<{ from: string; to: string }> = []
  const seen = new Set<string>()
  for (const page of list) {
    for (const link of page.links || []) {
      const target = String(link)
      if (target === page.id || !byId.has(target)) continue
      const key = page.id < target ? `${page.id}|${target}` : `${target}|${page.id}`
      if (seen.has(key)) continue
      seen.add(key)
      rawEdges.push({ from: page.id, to: target })
    }
  }
  const count = nodes.length
  // 关系图位于右侧竖栏：默认画布偏竖向，完整适配后标签仍尽量可读，再通过缩放查看细节。
  const baseWidth = Math.max(360, Math.min(2200, Math.ceil(Math.sqrt(count) * 130)))
  const baseHeight = Math.max(560, Math.min(2200, Math.ceil(Math.sqrt(count) * 170)))
  const simNodes = nodes as any[]
  const sim = forceSimulation(simNodes)
    .force('link', forceLink(rawEdges.map((e) => ({ source: e.from, target: e.to }))).id((d: any) => d.id).distance(84).strength(0.34))
    .force('charge', forceManyBody().strength(-220))
    .force('center', forceCenter(baseWidth / 2, baseHeight / 2))
    .force('collide', forceCollide((d: any) => d.center ? 30 : 22).iterations(2))
    .stop()
  const ticks = count > 160 ? 100 : 180
  for (let i = 0; i < ticks; i++) sim.tick()
  sim.stop()
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (const node of nodes) {
    minX = Math.min(minX, node.x); maxX = Math.max(maxX, node.x)
    minY = Math.min(minY, node.y); maxY = Math.max(maxY, node.y)
  }
  const padding = 48
  const width = Math.max(360, Math.ceil(maxX - minX + padding * 2))
  const height = Math.max(560, Math.ceil(maxY - minY + padding * 2))
  const offsetX = (width - (maxX - minX)) / 2 - minX
  const offsetY = (height - (maxY - minY)) / 2 - minY
  for (const node of nodes) {
    node.x = Math.round(node.x + offsetX)
    node.y = Math.round(node.y + offsetY)
  }
  const edges = rawEdges.map((edge) => {
    const a = byId.get(edge.from)!
    const b = byId.get(edge.to)!
    return { ...edge, x1: a.x, y1: a.y, x2: b.x, y2: b.y }
  })
  return { nodes, edges, width, height }
})

function selectPage(id: string) {
  selectedPageId.value = id
  editing.value = false
  draft.value = ''
}

/** 关系图中点击节点：只切换当前页面并重新聚焦，不跳离关系图。 */
function focusGraphPage(id: string): void {
  selectedPageId.value = id
  editing.value = false
  draft.value = ''
}

function teardownGraphZoom(): void {
  if (graphZoomTarget) select(graphZoomTarget).on('.zoom', null)
  graphZoom = null
  graphZoomTarget = null
}

/** 关系图用滚轮缩放、拖动平移；初始变换把完整图适配到侧栏，不出现纵向滚动条。 */
function setupGraphZoom(): void {
  teardownGraphZoom()
  const svg = graphSvgRef.value
  if (!svg) return
  graphTransform.value = 'translate(0,0) scale(1)'
  graphZoom = zoom()
    .scaleExtent([0.35, 4])
    .on('zoom', (event: any) => { graphTransform.value = String(event.transform) })
  graphZoomTarget = svg
  select(svg).call(graphZoom).on('dblclick.zoom', null)
}

function zoomGraph(factor: number): void {
  const svg = graphSvgRef.value
  if (!svg || !graphZoom) return
  select(svg).call(graphZoom.scaleBy, factor)
}

function fitGraph(): void {
  const svg = graphSvgRef.value
  if (!svg || !graphZoom) return
  select(svg).call(graphZoom.transform, zoomIdentity)
}

watch([rightPanelOpen, rightTab, graphData], async () => {
  await nextTick()
  if (!rightPanelOpen.value || rightTab.value !== 'graph') {
    teardownGraphZoom()
    return
  }
  setupGraphZoom()
})

onMounted(() => {
  if (rightPanelOpen.value && rightTab.value === 'graph') setupGraphZoom()
})

onBeforeUnmount(teardownGraphZoom)

function toggleRightPanel(): void {
  rightPanelOpen.value = !rightPanelOpen.value
  rightAutoCollapsed = false
}

function closeRightPanel(): void {
  rightPanelOpen.value = false
  rightAutoCollapsed = false
}

/** 宽度不足时右侧关系图/修订栏默认折叠；变宽后恢复自动折叠前的状态。 */
function syncWikiLayout(): void {
  const width = wikiRootRef.value?.clientWidth || 0
  if (width <= 0) return
  const rightWidth = Math.min(380, Math.max(280, width * 0.24))
  const centerWidth = width - 245 - rightWidth - 22
  const narrow = centerWidth < 400
  if (narrow && !wikiLastNarrow) {
    if (rightPanelOpen.value) {
      rightPanelOpen.value = false
      rightAutoCollapsed = true
    }
  } else if (!narrow && wikiLastNarrow) {
    if (rightAutoCollapsed) {
      rightPanelOpen.value = true
      rightAutoCollapsed = false
    }
  }
  wikiLastNarrow = narrow
}

onMounted(() => {
  nextTick(() => syncWikiLayout())
  if (typeof ResizeObserver !== 'undefined' && wikiRootRef.value) {
    wikiResizeObserver = new ResizeObserver(() => syncWikiLayout())
    wikiResizeObserver.observe(wikiRootRef.value)
  }
})

onBeforeUnmount(() => {
  wikiResizeObserver?.disconnect()
  wikiResizeObserver = null
})

function startEdit() {
  if (!selectedPage.value) return
  draft.value = selectedPage.value.body
  editing.value = true
}

function saveEdit() {
  const page = selectedPage.value
  if (!page) return
  if (!draft.value.trim()) return ElMessage.warning(txt('内容不能为空', 'Content cannot be empty'))
  saveWikiRevision(props.kbKey, page.id, draft.value, page.sourceHash, txt('手动编辑', 'Manual edit'), page.autoBody, 'manual')
  editing.value = false
  draft.value = ''
  ElMessage.success(txt('已保存人工修订，自动更新将保护此页', 'Manual revision saved; automatic updates will protect this page'))
}

async function restoreAuto() {
  const page = selectedPage.value
  if (!page || !page.edited) return
  try {
    await ElMessageBox.confirm(
      txt('放弃修订，恢复为当前来源自动生成的版本？', 'Discard revisions and restore the current auto-generated page?'),
      txt('恢复自动生成', 'Restore auto page'),
      { confirmButtonText: txt('恢复', 'Restore'), cancelButtonText: txt('取消', 'Cancel'), type: 'warning' },
    )
  } catch { return }
  clearWikiOverride(props.kbKey, page.id)
  editing.value = false
  ElMessage.success(txt('已恢复自动生成版本', 'Auto-generated page restored'))
}

function restoreRevision(index: number) {
  const page = selectedPage.value
  if (!page) return
  if (restoreWikiRevision(props.kbKey, page.id, index)) {
    editing.value = false
    ElMessage.success(txt('已恢复历史修订', 'Historical revision restored'))
  }
}

async function generateWithAi(page: any): Promise<void> {
  if (!props.generateText) throw new Error(txt('当前没有可用的对话模型', 'No chat model is available'))
  if (!page.citations?.length) throw new Error(txt('该页面没有可回查的原文依据，无法由 LLM 生成', 'This page has no traceable source excerpts and cannot be generated by LLM'))
  const text = await generateKbWikiPageWithAi(page, props.generateText, getWikiRules(props.kbKey).text, zh.value)
  saveWikiRevision(props.kbKey, page.id, text, page.sourceHash, txt('AI 生成', 'AI generated'), page.autoBody || page.body, 'ai')
}

async function aiRewriteSelected() {
  const page = selectedPage.value
  if (!page || aiBusy.value || aiBusyPageId.value) return
  if (page.override?.origin === 'manual') {
    try {
      await ElMessageBox.confirm(
        txt('该页面是人工修订页。AI 重写会把它当前的修订存入历史后再替换，是否继续？', 'This page has manual edits. AI rewrite will keep the current revision in history before replacing it. Continue?'),
        txt('AI 重写人工页', 'AI rewrite a manual page'),
        { confirmButtonText: txt('继续', 'Continue'), cancelButtonText: txt('取消', 'Cancel'), type: 'warning' },
      )
    } catch { return }
  }
  aiBusyPageId.value = page.id
  try {
    await generateWithAi(page)
    ElMessage.success(txt('AI 已基于引用重写页面', 'AI rewrote the page from citations'))
  } catch (e: any) {
    ElMessage.error(txt('AI 生成失败：', 'AI generation failed: ') + String(e?.message || e))
  } finally {
    aiBusyPageId.value = ''
  }
}

async function aiUpdateAffected() {
  if (aiBusy.value || !props.generateText) {
    if (!props.generateText) ElMessage.warning(txt('当前模型不可用，无法生成 Wiki 正文', 'No chat model is available for Wiki generation'))
    return
  }
  const changed = findChangedWikiPages(props.kbKey, autoPages.value)
  if (!changed.length) {
    ElMessage.info(txt('没有页面的来源内容发生变化', 'No Wiki page sources changed'))
    return
  }
  if (changed.length > 6) {
    try {
      await ElMessageBox.confirm(
        txt(`检测到 ${changed.length} 个页面的来源变化，AI 将只处理这些受影响页面（人工修订页会跳过并保留）。继续？`, `${changed.length} pages have changed sources. AI will process only those affected pages while protecting manual edits. Continue?`),
        txt('AI 增量更新 Wiki', 'Incremental AI Wiki update'),
        { confirmButtonText: txt('开始更新', 'Update'), cancelButtonText: txt('取消', 'Cancel'), type: 'warning' },
      )
    } catch { return }
  }
  aiBusy.value = true
  try {
    const result = await compileChangedKbWikiPages({
      kbKey: props.kbKey,
      pages: autoPages.value,
      generateText: props.generateText,
      zh: zh.value,
    })
    ElMessage.success(txt(
      `Wiki 增量更新完成：更新 ${result.updated} 页，保护人工页 ${result.protectedManual} 页${result.skippedNoCitation ? `，跳过无原文 ${result.skippedNoCitation} 页` : ''}${result.failed ? `，失败 ${result.failed} 页` : ''}`,
      `Wiki updated: ${result.updated} pages, ${result.protectedManual} manual page(s) protected${result.skippedNoCitation ? `, ${result.skippedNoCitation} skipped without sources` : ''}${result.failed ? `, ${result.failed} failed` : ''}`,
    ))
  } finally {
    aiBusy.value = false
  }
}

function logLint() {
  appendWikiLog(props.kbKey, {
    action: 'lint',
    detail: lintIssues.value.length
      ? `Wiki 体检：发现 ${lintIssues.value.length} 项问题（${lintIssues.value.map((x) => x.code).filter((v, i, a) => a.indexOf(v) === i).join('、')}）`
      : 'Wiki 体检通过，未发现机械问题',
  })
  ElMessage.success(lintIssues.value.length ? txt('体检结果已写入维护日志', 'Lint result written to the maintenance log') : txt('体检通过，已记录', 'Lint passed and recorded'))
}

function kindIcon(kind: string): string {
  if (kind === 'entity') return 'fa-cube'
  if (kind === 'community') return 'fa-sitemap'
  if (kind === 'qa') return 'fa-comment-o'
  return 'fa-book'
}

function kindLabel(kind: string): string {
  if (kind === 'entity') return txt('实体页', 'Entity')
  if (kind === 'community') return txt('社区报告', 'Community')
  return txt('问答沉淀', 'From QA')
}

function actionLabel(action: string): string {
  const map: Record<string, [string, string]> = {
    sync: ['增量同步', 'Incremental sync'], ai: ['AI 生成', 'AI generated'], manual: ['人工修订', 'Manual edit'],
    restore: ['恢复修订', 'Restored'], qa: ['问答沉淀', 'From QA'], lint: ['Wiki 体检', 'Lint'], reset: ['恢复/删除', 'Reset'], rules: ['规则变更', 'Rules'],
  }
  return txt(...(map[action] || ['记录', 'Event']))
}

function shortTitle(title: string, max = 9): string {
  return title.length > max ? title.slice(0, max) + '…' : title
}

function formatTime(ts?: number): string {
  if (!ts) return ''
  return new Date(ts).toLocaleString()
}
</script>

<template>
  <div ref="wikiRootRef" class="kb-wiki">
    <aside class="kb-wiki-side">
      <div class="kb-wiki-side-head">
        <div class="kb-wiki-title"><i class="fa fa-wikipedia-w"></i>{{ txt('知识 Wiki', 'Knowledge Wiki') }}</div>
        <button
          class="kb-wiki-head-btn"
          :disabled="aiBusy || !generateText"
          :title="generateText ? txt('只重新生成来源发生变化的页面；人工修订页会被保护', 'Regenerate only pages whose sources changed; manual edits are protected') : txt('当前模型不可用', 'No chat model available')"
          @click="aiUpdateAffected"
        >
          <i class="fa" :class="aiBusy ? 'fa-spinner fa-spin' : 'fa-bolt'"></i>{{ txt('AI 更新', 'AI update') }}
        </button>
      </div>
      <input v-model="query" class="kt-input kb-wiki-search" :placeholder="txt('搜索主题…', 'Search topics…')" />
      <div class="kb-wiki-filters">
        <select v-model="kindFilter" class="kt-input kb-wiki-kind-filter" :title="txt('按页面类型筛选', 'Filter by page type')">
          <option value="all">{{ txt('全部类型', 'All types') }}</option>
          <option value="entity">{{ txt('实体页', 'Entities') }}</option>
          <option value="community">{{ txt('社区报告', 'Communities') }}</option>
          <option value="qa">{{ txt('问答沉淀', 'From QA') }}</option>
        </select>
        <button
          class="kb-wiki-filter-toggle"
          :class="{ active: staleOnly }"
          :title="txt('只看来源已更新、可能需要重编译的页面', 'Show only pages whose sources changed and may need recompilation')"
          @click="staleOnly = !staleOnly"
        >
          <i class="fa fa-exclamation-circle"></i>{{ txt('待更新', 'Needs update') }}<b v-if="stalePageCount">{{ stalePageCount }}</b>
        </button>
      </div>
      <div class="kb-wiki-pages scoll">
        <button
          v-for="page in filteredPages"
          :key="page.id"
          class="kb-wiki-page-item"
          :class="{ active: page.id === selectedPageId }"
          @click="selectPage(page.id)"
        >
          <i class="fa" :class="kindIcon(page.kind)"></i>
          <span class="kb-wiki-page-main">
            <b>{{ page.title }}</b>
            <em>{{ page.subtitle }}</em>
          </span>
          <i v-if="page.stale" class="fa fa-exclamation-circle kb-wiki-stale-dot" :title="txt('来源已更新，可能过期', 'Sources changed; may be stale')"></i>
          <i v-else-if="page.edited" class="fa" :class="page.origin === 'ai' ? 'fa-magic' : 'fa-pencil'" :title="page.origin === 'ai' ? txt('AI 生成页', 'AI generated') : txt('人工修订页', 'Manually edited')"></i>
        </button>
        <div v-if="!filteredPages.length" class="kb-wiki-empty-sm">{{ txt('没有匹配的页面', 'No matching pages') }}</div>
      </div>
      <div class="kb-wiki-global-bar">
        <span class="kb-wiki-global-title">{{ txt('Wiki 维护', 'Wiki maintenance') }}</span>
        <button class="kb-wiki-global-btn" :class="{ active: maintenanceOpen && maintenanceTab === 'lint' }" :title="txt('检查全部 Wiki 页面的断链、孤立页、引用与来源问题', 'Check all Wiki pages for broken links, orphans, citations and stale sources')" @click="openMaintenance('lint')">
          <i class="fa fa-stethoscope"></i><span>{{ txt('体检', 'Lint') }}</span><b v-if="lintIssues.length">{{ lintIssues.length }}</b>
        </button>
        <button class="kb-wiki-global-btn" :class="{ active: maintenanceOpen && maintenanceTab === 'log' }" :title="txt('查看整个 Wiki 的生成、修订与同步记录', 'View generation, revision and sync history for the whole Wiki')" @click="openMaintenance('log')">
          <i class="fa fa-history"></i><span>{{ txt('日志', 'Log') }}</span><b v-if="logEntries.length">{{ logEntries.length }}</b>
        </button>
      </div>
    </aside>

    <section class="kb-wiki-content">
      <template v-if="selectedPage">
        <div class="kb-wiki-content-head">
          <div class="kb-wiki-content-title">
            <h2>{{ selectedPage.title }}</h2>
            <span class="kb-wiki-kind">{{ kindLabel(selectedPage.kind) }}</span>
            <span v-if="selectedPage.origin === 'manual'" class="kb-wiki-tag edited">{{ txt('人工修订', 'Manual edit') }}</span>
            <span v-else-if="selectedPage.origin === 'ai'" class="kb-wiki-tag edited">{{ txt('AI 生成', 'AI generated') }}</span>
            <span v-else class="kb-wiki-tag">{{ txt('自动装配', 'Auto assembled') }}</span>
            <span v-if="selectedPage.stale" class="kb-wiki-tag stale">{{ txt('来源已更新', 'Sources updated') }}</span>
          </div>
          <div class="kb-wiki-actions">
            <button v-if="!editing" class="kb-wiki-btn" :disabled="aiBusyPageId !== '' || aiBusy || !generateText || !selectedPage.citations.length" :title="selectedPage.citations.length ? txt('基于引用原文让 LLM 重写本页正文', 'Let the LLM rewrite this page from its source citations') : txt('该页没有可回查的原文依据，无法由 LLM 生成', 'No traceable source excerpts; cannot generate with LLM')" @click="aiRewriteSelected"><i class="fa" :class="aiBusyPageId === selectedPage.id ? 'fa-spinner fa-spin' : 'fa-magic'"></i>{{ txt('AI 重写', 'AI rewrite') }}</button>
            <button v-if="!editing" class="kb-wiki-btn" @click="startEdit"><i class="fa fa-pencil"></i>{{ txt('编辑', 'Edit') }}</button>
            <button v-if="selectedPage.edited && !editing" class="kb-wiki-btn" @click="restoreAuto"><i class="fa fa-magic"></i>{{ txt('恢复自动', 'Restore auto') }}</button>
            <button v-if="editing" class="kb-wiki-btn" @click="editing = false; draft = ''">{{ txt('取消', 'Cancel') }}</button>
            <button v-if="editing" class="kb-wiki-btn primary" @click="saveEdit"><i class="fa fa-save"></i>{{ txt('保存修订', 'Save revision') }}</button>
            <button
              class="kb-wiki-icon-btn"
              :class="{ active: rightPanelOpen }"
              :title="rightPanelOpen ? txt('收起关系图与修订侧栏', 'Collapse the graph / history sidebar') : txt('显示关系图与修订侧栏', 'Show the graph / history sidebar')"
              @click="toggleRightPanel"
            >
              <i class="fa fa-columns"></i>
            </button>
          </div>
        </div>
        <div v-if="selectedPage.stale" class="kb-wiki-stale-note">
          <i class="fa fa-exclamation-triangle"></i>
          {{ selectedPage.origin === 'manual'
            ? txt('底层实体/切片已更新。此页是人工修订，自动更新不会覆盖；请对比后选择保留、编辑或恢复自动。', 'Underlying entities/slices changed. This page has manual edits and will not be auto-overwritten; review and keep, edit, or restore auto.')
            : txt('底层实体/切片已更新，当前 AI/自动页面可能过期；可点击「AI 重写」或「AI 增量更新」。', 'Underlying entities/slices changed and this AI/auto page may be stale; use AI rewrite or AI update affected.') }}
        </div>
        <div class="kb-wiki-body scoll" :class="{ 'is-editing': editing }">
          <BlockEditor
            v-if="editing"
            :value="draft"
            :path="''"
            :doc-key="selectedPage ? `${kbKey}:${selectedPage.id}` : 'wiki-page'"
            :base-path="store.root || ''"
            :dirty="!!selectedPage && draft !== selectedPage.body"
            :placeholder="txt('开始编辑 Wiki 页面…', 'Start editing the Wiki page…')"
            @change="draft = $event"
            @save="saveEdit"
          />
          <template v-else>
            <div v-if="!selectedPage.citations.length" class="kb-wiki-no-source">
              <i class="fa fa-info-circle"></i>
              <span>{{ txt('该页还没有可回查的切片或文件证据，暂时不能使用 AI 重写；请先在实体页补充关联文件/依据，或重新处理知识库。', 'This page has no traceable slice or file evidence yet, so AI rewrite is unavailable; add related files/evidence on the entity page or process the knowledge base again.') }}</span>
            </div>
            <block_md v-if="displayBody" :content="displayBody" :fontSize="'12px'" />
            <div v-if="selectedPage.citations.length" class="kb-wiki-citations">
              <div class="kb-wiki-citations-head">
                <span><i class="fa fa-link"></i>{{ txt('引用切片', 'Citations') }} <b>{{ selectedPage.citations.length }}</b></span>
                <span class="kb-wiki-citations-hint">{{ txt('点击文件名打开对应文档；正文中的本地链接会在知识库内跳转', 'Click a file to open it; local links inside the text open within the knowledge base') }}</span>
              </div>
              <div
                v-for="(citation, idx) in selectedPage.citations"
                :key="`${citation.blockId}-${idx}`"
                class="kb-wiki-citation"
                :class="{ collapsed: isCitationCollapsed(selectedPage.id, idx) }"
              >
                <div class="kb-wiki-citation-head">
                  <span class="kb-wiki-citation-index">[{{ idx + 1 }}]</span>
                  <button class="kb-wiki-citation-file" :title="citation.file" @click="openCitationFile(citation)">
                    <i class="fa fa-file-text-o"></i>{{ citation.file || txt('未命名文件', 'Untitled file') }}
                  </button>
                  <code class="kb-wiki-citation-block">{{ citation.blockId }}</code>
                  <span class="kb-wiki-citation-spacer"></span>
                  <button class="kb-wiki-citation-toggle" @click="toggleCitation(selectedPage.id, idx)">
                    {{ isCitationCollapsed(selectedPage.id, idx) ? txt('展开', 'Expand') : txt('收起', 'Collapse') }}
                  </button>
                </div>
                <div
                  v-if="!isCitationCollapsed(selectedPage.id, idx)"
                  class="kb-wiki-citation-body"
                  @click="onCitationClick($event, citation)"
                >
                  <block_md :content="citation.quote || txt('（空切片）', '(empty slice)')" :fontSize="'12px'" />
                </div>
              </div>
            </div>
          </template>
        </div>
        <div v-if="!editing" class="kb-wiki-foot">
          <span><i class="fa fa-link"></i>{{ txt('引用切片', 'Citations') }} {{ selectedPage.citations.length }}</span>
          <span v-if="selectedPage.override" class="kb-wiki-foot-muted">{{ txt('最近修订', 'Last edited') }} {{ formatTime(selectedPage.override.updatedAt) }}</span>
        </div>
      </template>

    </section>

    <aside v-if="rightPanelOpen" class="kb-wiki-right">
      <div class="kb-wiki-right-head">
        <div class="kb-wiki-right-tabs">
          <button class="kb-wiki-right-tab" :class="{ active: rightTab === 'graph' }" @click="rightTab = 'graph'">
            <i class="fa fa-share-alt"></i>{{ txt('关系图', 'Graph') }}
          </button>
          <button class="kb-wiki-right-tab" :class="{ active: rightTab === 'history' }" @click="rightTab = 'history'">
            <i class="fa fa-clock-o"></i>{{ txt('修订', 'History') }}<b v-if="selectedPage?.override?.revisions?.length">{{ selectedPage.override.revisions.length }}</b>
          </button>
        </div>
        <button class="kb-wiki-icon-btn" :title="txt('收起侧栏', 'Collapse sidebar')" @click="closeRightPanel"><i class="fa fa-times"></i></button>
      </div>

      <template v-if="rightTab === 'graph'">
        <div class="kb-wiki-panel-head kb-wiki-graph-head">
          <b>{{ txt('页面关系', 'Page graph') }} <span class="kb-wiki-graph-count">{{ graphData.nodes.length }} {{ txt('页', 'pages') }} · {{ graphData.edges.length }} {{ txt('条关系', 'links') }}</span></b>
        </div>
        <div class="kb-wiki-graph">
          <svg ref="graphSvgRef" :viewBox="`0 0 ${graphData.width} ${graphData.height}`" preserveAspectRatio="xMidYMid meet" class="kb-wiki-graph-svg">
            <g :transform="graphTransform">
              <line v-for="edge in graphData.edges" :key="`${edge.from}-${edge.to}`" :x1="edge.x1" :y1="edge.y1" :x2="edge.x2" :y2="edge.y2" class="kb-wiki-edge" />
              <g v-for="node in graphData.nodes" :key="node.id" class="kb-wiki-node" :class="{ center: node.center, edited: node.edited, stale: node.stale }" @click="focusGraphPage(node.id)">
                <title>{{ node.title }} · {{ node.kind === 'entity' ? txt('实体页', 'Entity') : node.kind === 'community' ? txt('社区报告', 'Community') : node.kind === 'qa' ? txt('问答沉淀', 'From QA') : txt('页面', 'Page') }}{{ node.stale ? ' · ' + txt('可能过期', 'May be stale') : '' }}</title>
                <circle :cx="node.x" :cy="node.y" :r="node.center ? 18 : 13" />
                <text :x="node.x" :y="node.y - (node.center ? 25 : 20)" text-anchor="middle">{{ shortTitle(node.title) }}</text>
              </g>
            </g>
          </svg>
          <div v-if="!graphData.nodes.length" class="kb-wiki-empty-sm">{{ txt('没有可显示的页面关系', 'No page relations to show') }}</div>
          <div class="kb-wiki-zoom">
            <button :title="txt('放大', 'Zoom in')" @click="zoomGraph(1.25)"><i class="fa fa-plus"></i></button>
            <button :title="txt('缩小', 'Zoom out')" @click="zoomGraph(0.8)"><i class="fa fa-minus"></i></button>
            <button :title="txt('适应整个图', 'Fit graph')" @click="fitGraph"><i class="fa fa-compress"></i></button>
          </div>
        </div>
      </template>

      <template v-else-if="rightTab === 'history'">
        <div class="kb-wiki-right-tools">
          <span class="kb-wiki-right-summary">{{ selectedPage
            ? txt(`${selectedPage.title} · ${selectedPage.override?.revisions?.length || 0} 条历史修订`, `${selectedPage.title} · ${selectedPage.override?.revisions?.length || 0} revision(s)`)
            : txt('修订历史', 'Revision history') }}</span>
        </div>
        <div class="kb-wiki-panel-body scoll">
          <div v-if="!selectedPage?.override?.revisions?.length" class="kb-wiki-empty-sm">{{ txt('该页还没有历史修订；保存编辑或 AI 重写后会在这里保留记录', 'No revisions yet; edit or AI-rewrite and save to keep history here') }}</div>
          <div v-for="(rev, idx) in selectedPage?.override?.revisions || []" :key="`${rev.at}-${idx}`" class="kb-wiki-history-row">
            <div class="kb-wiki-history-main">
              <div class="kb-wiki-history-top">
                <span class="kb-wiki-history-time">{{ formatTime(rev.at) }}</span>
                <span class="kb-wiki-history-note">{{ rev.note }}</span>
              </div>
              <span class="kb-wiki-history-size">{{ rev.content.length.toLocaleString() }} {{ txt('字符', 'chars') }}</span>
            </div>
            <button class="kb-wiki-btn small" @click="restoreRevision(idx)">{{ txt('恢复', 'Restore') }}</button>
          </div>
        </div>
      </template>

    </aside>

    <div v-if="maintenanceOpen" class="kb-wiki-overlay" @click.self="maintenanceOpen = false">
      <div class="kb-wiki-maint" role="dialog" aria-modal="true">
        <div class="kb-wiki-maint-head">
          <b><i class="fa fa-wrench"></i>{{ txt('Wiki 维护', 'Wiki maintenance') }}</b>
          <span>{{ txt('作用于整个知识库，不随当前页面变化', 'Applies to the whole knowledge base, independent of the current page') }}</span>
          <button class="kb-wiki-icon-btn" :title="txt('关闭', 'Close')" @click="maintenanceOpen = false"><i class="fa fa-times"></i></button>
        </div>
        <div class="kb-wiki-maint-tabs">
          <button class="kb-wiki-right-tab" :class="{ active: maintenanceTab === 'lint' }" @click="maintenanceTab = 'lint'">
            <i class="fa fa-stethoscope"></i>{{ txt('体检', 'Lint') }}<b v-if="lintIssues.length">{{ lintIssues.length }}</b>
          </button>
          <button class="kb-wiki-right-tab" :class="{ active: maintenanceTab === 'log' }" @click="maintenanceTab = 'log'">
            <i class="fa fa-history"></i>{{ txt('日志', 'Log') }}<b v-if="logEntries.length">{{ logEntries.length }}</b>
          </button>
          <span class="kt-spacer"></span>
          <button v-if="maintenanceTab === 'lint'" class="kb-wiki-btn small" @click="logLint"><i class="fa fa-history"></i>{{ txt('记录结果', 'Log result') }}</button>
        </div>
        <div v-if="maintenanceTab === 'lint'" class="kb-wiki-panel-body scoll">
          <div v-if="!lintIssues.length" class="kb-wiki-lint-ok"><i class="fa fa-check-circle"></i>{{ txt('本次体检通过，没有发现机械问题', 'Lint passed; no mechanical issues found') }}</div>
          <div v-for="(issue, i) in lintIssues" :key="`${issue.pageId}-${issue.code}-${i}`" class="kb-wiki-lint-row" :class="issue.severity">
            <i class="fa" :class="issue.severity === 'error' ? 'fa-times-circle' : 'fa-exclamation-triangle'"></i>
            <div class="kb-wiki-lint-main">
              <b>{{ issue.pageTitle }}</b>
              <span>{{ issue.message }}</span>
            </div>
            <button class="kb-wiki-btn small" @click="selectPage(issue.pageId); maintenanceOpen = false">{{ txt('查看', 'Open') }}</button>
          </div>
        </div>
        <div v-else class="kb-wiki-panel-body scoll">
          <div v-if="!logEntries.length" class="kb-wiki-empty-sm">{{ txt('还没有维护日志', 'No maintenance entries yet') }}</div>
          <div v-for="entry in logEntries" :key="entry.id" class="kb-wiki-log-row">
            <span class="kb-wiki-log-action">{{ actionLabel(entry.action) }}</span>
            <div class="kb-wiki-log-main">
              <b v-if="entry.pageTitle">{{ entry.pageTitle }}</b>
              <span>{{ entry.detail }}</span>
            </div>
            <span class="kb-wiki-log-time">{{ formatTime(entry.at) }}</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.kb-wiki { position: relative; display: flex; height: 100%; min-height: 0; gap: 6px; padding: 5px; box-sizing: border-box; }
.kb-wiki-side { flex: 0 0 245px; min-width: 190px; display: flex; flex-direction: column; border: 1px solid var(--borderColor); border-radius: 7px; background: var(--menuColor); overflow: hidden; }
.kb-wiki-side-head { display: flex; align-items: center; justify-content: space-between; gap: 5px; padding: 8px 9px 6px; }
.kb-wiki-title { display: flex; align-items: center; gap: 5px; font-size: 12px; font-weight: 650; }
.kb-wiki-title i { color: var(--fontActiveColor); }
.kb-wiki-head-btn { display: inline-flex; align-items: center; gap: 3px; height: 23px; padding: 0 6px; border: 1px solid var(--borderColor); border-radius: 4px; background: transparent; color: var(--fontColor); font: inherit; font-size: 9px; white-space: nowrap; cursor: pointer; }
.kb-wiki-head-btn:hover:not(:disabled) { border-color: var(--fontActiveColor); color: var(--fontActiveColor); background: var(--menuActiveColor); }
.kb-wiki-head-btn:disabled { opacity: .42; cursor: default; }
.kb-wiki-icon-btn { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; width: 24px; height: 24px; padding: 0; border: 1px solid transparent; border-radius: 4px; background: transparent; color: var(--fontColor); font: inherit; font-size: 10px; cursor: pointer; }
.kb-wiki-icon-btn:hover, .kb-wiki-icon-btn.active { border-color: var(--fontActiveColor); color: var(--fontActiveColor); background: var(--menuActiveColor); }
  .kb-wiki-search { margin: 0 8px 6px; width: calc(100% - 16px); height: 27px; box-sizing: border-box; }
  .kb-wiki-filters { display: flex; align-items: center; gap: 4px; padding: 0 8px 6px; }
  .kb-wiki-kind-filter { flex: 1; min-width: 0; height: 24px; padding: 0 5px; border: 1px solid var(--borderColor); border-radius: 4px; background: var(--backgroundColor); color: var(--fontColor); font: inherit; font-size: 9.5px; outline: none; }
  .kb-wiki-kind-filter:focus { border-color: var(--fontActiveColor); }
  .kb-wiki-filter-toggle { display: inline-flex; align-items: center; gap: 3px; flex: 0 0 auto; height: 24px; padding: 0 5px; border: 1px solid var(--borderColor); border-radius: 4px; background: transparent; color: var(--fontColor); font: inherit; font-size: 9px; white-space: nowrap; cursor: pointer; }
  .kb-wiki-filter-toggle:hover, .kb-wiki-filter-toggle.active { border-color: var(--fontActiveColor); color: var(--fontActiveColor); background: var(--menuActiveColor); }
  .kb-wiki-filter-toggle b { font-weight: 600; opacity: .65; }
  .kb-wiki-pages { flex: 1; min-height: 0; overflow-y: auto; padding: 0 5px 6px; }
.kb-wiki-global-bar { flex: 0 0 auto; display: flex; align-items: center; gap: 4px; padding: 5px 7px; border-top: 1px solid var(--borderColor); background: var(--backgroundColor); }
.kb-wiki-global-title { flex: 0 0 auto; margin-right: 2px; font-size: 8.5px; opacity: .45; white-space: nowrap; }
.kb-wiki-global-btn { flex: 1 1 0; min-width: 0; display: inline-flex; align-items: center; justify-content: center; gap: 3px; height: 25px; padding: 0 5px; border: 1px solid var(--borderColor); border-radius: 4px; background: transparent; color: var(--fontColor); font: inherit; font-size: 9.5px; white-space: nowrap; cursor: pointer; }
.kb-wiki-global-btn:hover, .kb-wiki-global-btn.active { border-color: var(--fontActiveColor); color: var(--fontActiveColor); background: var(--menuActiveColor); }
.kb-wiki-global-btn b { font-size: 9px; font-weight: 600; opacity: .7; }
.kb-wiki-page-item { display: flex; align-items: center; gap: 6px; width: 100%; padding: 6px; border: 1px solid transparent; border-radius: 5px; background: transparent; color: var(--fontColor); text-align: left; cursor: pointer; }
.kb-wiki-page-item:hover { background: var(--menuActiveColor); }
.kb-wiki-page-item.active { border-color: color-mix(in srgb, var(--fontActiveColor) 35%, var(--borderColor)); background: var(--menuActiveColor); }
.kb-wiki-page-item > i { flex: 0 0 13px; font-size: 10px; opacity: .6; text-align: center; }
.kb-wiki-page-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.kb-wiki-page-main b { font-size: 10.5px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kb-wiki-page-main em { font-size: 9px; font-style: normal; opacity: .5; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kb-wiki-stale-dot { color: #d14343; opacity: 1 !important; }
.kb-wiki-empty-sm { padding: 18px 6px; text-align: center; font-size: 10px; opacity: .5; }
.kb-wiki-content { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; border: 1px solid var(--borderColor); border-radius: 7px; background: var(--backgroundColor); overflow: hidden; }
.kb-wiki-overlay { position: absolute; inset: 0; z-index: 30; display: flex; align-items: center; justify-content: center; padding: 18px; background: rgba(0, 0, 0, .36); box-sizing: border-box; }
.kb-wiki-maint { width: min(720px, 100%); max-height: min(82vh, 720px); display: flex; flex-direction: column; border: 1px solid var(--borderColor); border-radius: 9px; background: var(--backgroundColor); box-shadow: 0 12px 36px rgba(0, 0, 0, .28); overflow: hidden; }
.kb-wiki-maint-head { flex: 0 0 auto; display: flex; align-items: center; gap: 8px; padding: 9px 11px; border-bottom: 1px solid var(--borderColor); background: var(--menuColor); }
.kb-wiki-maint-head b { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; white-space: nowrap; }
.kb-wiki-maint-head b i { color: var(--fontActiveColor); }
.kb-wiki-maint-head > span { flex: 1; min-width: 0; font-size: 9.5px; opacity: .55; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kb-wiki-maint-tabs { flex: 0 0 auto; display: flex; align-items: center; flex-wrap: wrap; gap: 2px; padding: 5px 9px; border-bottom: 1px solid var(--borderColor); background: var(--menuColor); }
.kb-wiki-right { flex: 0 0 clamp(280px, 24vw, 380px); min-width: 260px; min-height: 0; display: flex; flex-direction: column; border: 1px solid var(--borderColor); border-radius: 7px; background: var(--menuColor); overflow: hidden; }
.kb-wiki-right-head { flex: 0 0 auto; display: flex; align-items: center; gap: 4px; padding: 4px 5px 4px 7px; border-bottom: 1px solid var(--borderColor); background: var(--menuColor); }
.kb-wiki-right-tabs { flex: 1; min-width: 0; display: flex; align-items: center; flex-wrap: wrap; gap: 2px; }
.kb-wiki-right-tab { display: inline-flex; align-items: center; gap: 3px; height: 25px; padding: 0 7px; border: 1px solid transparent; border-radius: 4px; background: transparent; color: var(--fontColor); font: inherit; font-size: 10px; cursor: pointer; white-space: nowrap; }
.kb-wiki-right-tab:hover { background: var(--menuActiveColor); }
.kb-wiki-right-tab.active { border-color: color-mix(in srgb, var(--fontActiveColor) 35%, var(--borderColor)); background: var(--menuActiveColor); color: var(--fontActiveColor); }
.kb-wiki-right-tab b { font-size: 9px; font-weight: 600; opacity: .65; }
.kb-wiki-right-tools { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 6px 9px; border-bottom: 1px solid var(--borderColor); }
.kb-wiki-right-summary { min-width: 0; font-size: 9.5px; opacity: .65; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kb-wiki-content-head { flex: 0 0 auto; display: flex; align-items: flex-start; flex-wrap: wrap; gap: 6px; padding: 9px 11px 7px; border-bottom: 1px solid var(--borderColor); background: var(--menuColor); }
.kb-wiki-content-title { flex: 1; min-width: 180px; display: flex; align-items: center; flex-wrap: wrap; gap: 5px; }
.kb-wiki-content-title h2 { margin: 0; font-size: 14px; font-weight: 700; overflow-wrap: anywhere; }
.kb-wiki-kind { padding: 1px 5px; border-radius: 7px; background: var(--menuActiveColor); font-size: 9px; opacity: .7; white-space: nowrap; }
.kb-wiki-tag { padding: 1px 5px; border-radius: 7px; font-size: 9px; white-space: nowrap; }
.kb-wiki-tag.edited { color: var(--fontActiveColor); background: var(--menuActiveColor); }
.kb-wiki-tag.stale { color: #d14343; background: rgba(209,67,67,.1); }
.kb-wiki-actions { display: flex; align-items: center; flex-wrap: wrap; justify-content: flex-end; gap: 4px; }
.kb-wiki-btn { display: inline-flex; align-items: center; gap: 3px; height: 24px; padding: 0 7px; border: 1px solid var(--borderColor); border-radius: 4px; background: transparent; color: var(--fontColor); font: inherit; font-size: 10px; white-space: nowrap; cursor: pointer; }
.kb-wiki-btn:hover:not(:disabled), .kb-wiki-btn.active { border-color: var(--fontActiveColor); color: var(--fontActiveColor); }
.kb-wiki-btn.primary { border-color: var(--fontActiveColor); background: var(--fontActiveColor); color: var(--backgroundColor); font-weight: 600; }
.kb-wiki-btn:disabled { opacity: .42; cursor: default; }
.kb-wiki-btn.small { height: 21px; font-size: 9px; }
.kb-wiki-btn b { font-weight: 600; opacity: .7; }
.kb-wiki-stale-note { flex: 0 0 auto; display: flex; align-items: flex-start; gap: 5px; padding: 5px 10px; background: rgba(230,162,60,.1); color: #b57a00; font-size: 10px; line-height: 1.5; }
.kb-wiki-history-row { display: flex; align-items: flex-start; gap: 6px; padding: 7px 2px; border-bottom: 1px dashed var(--borderColor); }
.kb-wiki-history-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.kb-wiki-history-top { display: flex; align-items: baseline; flex-wrap: wrap; gap: 2px 6px; }
.kb-wiki-history-time { font-size: 9px; opacity: .55; white-space: nowrap; }
.kb-wiki-history-note { font-size: 10px; overflow-wrap: anywhere; }
.kb-wiki-history-size { font-size: 9px; opacity: .5; }
  .kb-wiki-body { flex: 1; min-height: 0; overflow-y: auto; padding: 10px 13px; }
  .kb-wiki-body.is-editing { padding: 0; overflow: hidden; }
  .kb-wiki-no-source { display: flex; align-items: flex-start; gap: 5px; margin-bottom: 8px; padding: 6px 8px; border: 1px dashed var(--borderColor); border-radius: 5px; font-size: 9.5px; line-height: 1.5; opacity: .72; }
  .kb-wiki-no-source i { margin-top: 2px; color: var(--fontActiveColor); }
  .kb-wiki-citations { display: flex; flex-direction: column; gap: 6px; margin-top: 14px; padding-top: 10px; border-top: 1px dashed var(--borderColor); }
  .kb-wiki-citations-head { display: flex; align-items: baseline; justify-content: space-between; gap: 6px 12px; flex-wrap: wrap; font-size: 10px; opacity: .72; }
  .kb-wiki-citations-head b { font-weight: 650; }
  .kb-wiki-citations-hint { font-size: 9px; opacity: .72; }
  .kb-wiki-citation { border: 1px solid var(--borderColor); border-radius: 6px; background: var(--menuColor); overflow: hidden; }
  .kb-wiki-citation.collapsed { background: transparent; }
  .kb-wiki-citation-head { display: flex; align-items: center; gap: 5px; padding: 5px 7px; min-width: 0; }
  .kb-wiki-citation-index { flex: 0 0 auto; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 9px; opacity: .55; }
  .kb-wiki-citation-file { display: inline-flex; align-items: center; gap: 4px; min-width: 0; max-width: 48%; padding: 0; border: 0; background: transparent; color: var(--fontActiveColor); font: inherit; font-size: 10px; text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; }
  .kb-wiki-citation-file:hover { text-decoration: underline; }
  .kb-wiki-citation-file i { flex: 0 0 auto; opacity: .7; }
  .kb-wiki-citation-block { flex: 0 0 auto; padding: 1px 4px; border: 1px solid var(--borderColor); border-radius: 3px; font-size: 8px; opacity: .48; }
  .kb-wiki-citation-spacer { flex: 1; min-width: 4px; }
  .kb-wiki-citation-toggle { flex: 0 0 auto; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; font-size: 9px; opacity: .55; cursor: pointer; white-space: nowrap; }
  .kb-wiki-citation-toggle:hover { opacity: 1; }
  .kb-wiki-citation-body { padding: 7px 9px 9px; border-top: 1px solid var(--borderColor); background: var(--backgroundColor); overflow-x: auto; }
  .kb-wiki-citation-body :deep(table) { width: 100%; margin: 6px 0; border-collapse: collapse; font-size: 10.5px; }
  .kb-wiki-citation-body :deep(th), .kb-wiki-citation-body :deep(td) { padding: 3px 6px; border: 1px solid var(--borderColor); text-align: left; vertical-align: top; }
  .kb-wiki-citation-body :deep(th) { background: var(--menuColor); font-weight: 600; }
  /* block_md 默认为填满容器而设 height:100%/min-height，放在滚动正文里会把下方引用推到一屏之后；此处按内容高度收缩。 */
  .kb-wiki-body :deep(.mddiv),
  .kb-wiki-citation-body :deep(.mddiv) { height: auto !important; min-height: 0 !important; overflow: visible !important; }
  .kb-wiki-body :deep(.mddiv > div),
  .kb-wiki-citation-body :deep(.mddiv > div) { height: auto !important; }
  .kb-wiki-body :deep(.mddiv .scoll),
  .kb-wiki-citation-body :deep(.mddiv .scoll) { overflow: visible !important; }
.kb-wiki-foot { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 4px 10px; padding: 5px 11px; border-top: 1px solid var(--borderColor); background: var(--menuColor); font-size: 9.5px; opacity: .65; }
.kb-wiki-foot i { margin-right: 3px; }
.kb-wiki-foot-muted { opacity: .8; }
  .kb-wiki-panel-head { flex: 0 0 auto; display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; padding: 8px 11px; border-bottom: 1px solid var(--borderColor); background: var(--menuColor); }
  .kb-wiki-panel-head b { display: block; font-size: 11.5px; }
  .kb-wiki-panel-head span { display: block; margin-top: 2px; font-size: 9.5px; opacity: .55; line-height: 1.45; }
  .kb-wiki-graph-head { flex-direction: column; align-items: stretch; gap: 3px; padding: 7px 9px; }
  .kb-wiki-graph-head b { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; }
  .kb-wiki-graph-head .kb-wiki-graph-count { display: inline; margin: 0; font-size: 9px; font-weight: 400; opacity: .55; }
.kb-wiki-panel-body { flex: 1; min-height: 0; overflow-y: auto; padding: 7px 11px; }
.kb-wiki-graph { position: relative; flex: 1; min-height: 0; overflow: hidden; padding: 0; background: var(--backgroundColor); cursor: grab; }
.kb-wiki-graph:active { cursor: grabbing; }
  .kb-wiki-graph-svg { display: block; width: 100%; height: 100%; user-select: none; touch-action: none; }
  .kb-wiki-zoom { position: absolute; right: 8px; bottom: 8px; z-index: 2; display: flex; flex-direction: column; gap: 3px; }
  .kb-wiki-zoom button { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; padding: 0; border: 1px solid var(--borderColor); border-radius: 4px; background: var(--menuColor); color: var(--fontColor); font-size: 10px; cursor: pointer; }
  .kb-wiki-zoom button:hover { border-color: var(--fontActiveColor); color: var(--fontActiveColor); }
  .kb-wiki-edge { stroke: var(--borderColor); stroke-width: 1; opacity: .65; }
  .kb-wiki-node { cursor: pointer; }
  .kb-wiki-node circle { fill: var(--menuColor); stroke: var(--fontActiveColor); stroke-width: 1.4; }
  .kb-wiki-node.center circle { stroke: #FF9800; stroke-width: 2.4; }
  .kb-wiki-node.center text { fill: #FF9800; font-weight: 600; }
.kb-wiki-node.edited circle { stroke: #3a9b55; }
.kb-wiki-node.stale circle { stroke: #d14343; stroke-dasharray: 3 2; }
.kb-wiki-node text { fill: var(--fontColor); font-size: 9px; pointer-events: none; }
.kb-wiki-node:hover circle { fill: var(--menuActiveColor); }
.kb-wiki-lint-ok { display: flex; align-items: center; gap: 6px; padding: 20px 8px; color: #3a9b55; font-size: 11px; justify-content: center; }
.kb-wiki-lint-row { display: flex; align-items: flex-start; gap: 6px; padding: 6px 3px; border-bottom: 1px dashed var(--borderColor); }
.kb-wiki-lint-row > i { margin-top: 1px; color: #b57a00; }
.kb-wiki-lint-row.error > i { color: #d14343; }
.kb-wiki-lint-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.kb-wiki-lint-main b { font-size: 10.5px; }
.kb-wiki-lint-main span { font-size: 9.5px; opacity: .68; line-height: 1.45; }
.kb-wiki-log-row { display: flex; align-items: flex-start; gap: 7px; padding: 6px 2px; border-bottom: 1px dashed var(--borderColor); }
.kb-wiki-log-action { flex: 0 0 auto; min-width: 58px; padding: 1px 5px; border-radius: 7px; background: var(--menuActiveColor); font-size: 9px; text-align: center; white-space: nowrap; }
.kb-wiki-log-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.kb-wiki-log-main b { font-size: 10px; }
.kb-wiki-log-main span { font-size: 9.5px; opacity: .68; line-height: 1.45; }
.kb-wiki-log-time { flex: 0 0 auto; font-size: 9px; opacity: .5; white-space: nowrap; }
</style>
