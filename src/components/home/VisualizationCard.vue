<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { aikmDsh, aikmIpcAvailable } from '@/lib/aikmIpc'
import {
  VISUALIZATION_MAX_BYTES,
  VISUALIZATION_MESSAGE_TYPE,
  findExternalVisualizationAssets,
  utf8ByteLength,
  type VisualizationMode,
} from '@/shared/visualization'
import {
  buildVisualizationDocument,
  visualizationCsp,
  type VisualizationTheme,
} from '@/shared/visualizationDocument'
import { visualizationSlots, type VisualizationSlotLease } from '@/shared/visualizationSlots'

defineOptions({ name: 'VisualizationCard' })

const props = defineProps<{
  chatId: string
  id: string
  sessionId?: string
  title?: string
  mode?: VisualizationMode
  revision?: number
  done?: boolean
  bytes?: number
  updatedSeq?: number
  updatedAt?: number
  /** 当前回答是否仍在执行：用于区分“正在生成”和“生成被中断” */
  active?: boolean
  zh?: boolean
}>()

const emit = defineEmits<{
  (e: 'visualization-context-menu', payload: {
    x: number
    y: number
    anchorEl: HTMLElement | null
    chatId: string
    id: string
    sessionId?: string
    title: string
    canExport: boolean
    hint: string
    width: number
  }): void
}>()

type Phase = 'idle' | 'fetching' | 'queued' | 'mounting' | 'rendering' | 'ready' | 'error'

const REGULAR_MAX_WIDTH = '736px'
const WIDE_MAX_WIDTH = '1024px'
const MIN_HEIGHT = 160
// 不再把图表裁进 640px 的“小窗”里产生内部滚动条；正文随图表自然撑高，
// 只保留一个极高的安全上限，防止异常脚本用超大高度拖垮页面。
const MAX_HEIGHT = 30000
const INITIAL_HEIGHT = 420
const HIDDEN_GRACE_MS = 900

const zh = computed(() => props.zh !== false)
const isDone = computed(() => props.done !== false)
const isGenerating = computed(() => !isDone.value && props.active === true)
const title = computed(() => String(props.title || '').trim() || (zh.value ? '可视化' : 'Visualization'))
const wide = computed(() => props.mode === 'wide')
const csp = visualizationCsp()
const progressBytes = computed(() => formatBytes(Number(props.bytes) || 0))

const rootRef = ref<HTMLElement | null>(null)
const frameRef = ref<HTMLIFrameElement | null>(null)
const visible = ref(false)
const phase = ref<Phase>('idle')
const errorText = ref('')
const runtimeWarning = ref('')
const html = ref<string | null>(null)
const frameSrc = ref('')
const height = ref(INITIAL_HEIGHT)
const runtimeStage = ref<'boot' | 'painted' | ''>('')
const now = ref(Date.now())

let alive = true
let observer: IntersectionObserver | null = null
let hideTimer: ReturnType<typeof setTimeout> | null = null
let slotLease: VisualizationSlotLease | null = null
let stopSlotWatch: (() => void) | null = null
let clockTimer: ReturnType<typeof setInterval> | null = null
let fallbackTimer: ReturnType<typeof setTimeout> | null = null
let loadSeq = 0
let mountSeq = 0
let startedAt = 0
let blobUrl = ''
let token = ''
let fetchedKey = ''

/** 已读取正文的小型 LRU 缓存（组件实例级）：版本短暂回退时不必重读日志。 */
const htmlCache = new Map<string, { html: string; at: number; bytes: number }>()
const HTML_CACHE_MAX_ENTRIES = 3
const HTML_CACHE_MAX_BYTES = 4 * 1024 * 1024

function cacheGet(key: string): string | null {
  const hit = htmlCache.get(key)
  if (!hit) return null
  hit.at = Date.now()
  htmlCache.delete(key)
  htmlCache.set(key, hit)
  return hit.html
}

function cachePut(key: string, htmlText: string): void {
  const bytes = utf8ByteLength(htmlText)
  if (bytes > VISUALIZATION_MAX_BYTES) return
  htmlCache.delete(key)
  htmlCache.set(key, { html: htmlText, at: Date.now(), bytes })
  let total = 0
  for (const entry of htmlCache.values()) total += entry.bytes
  while (htmlCache.size > HTML_CACHE_MAX_ENTRIES || total > HTML_CACHE_MAX_BYTES) {
    const oldest = htmlCache.keys().next().value
    if (!oldest || oldest === key) break
    const entry = htmlCache.get(oldest)
    total -= entry?.bytes || 0
    htmlCache.delete(oldest)
  }
}

const cacheKey = computed(() => {
  const version = `${Number(props.revision) || 0}:${Number(props.updatedSeq) || 0}`
  return `${props.chatId}\u0000${props.sessionId || ''}\u0000${props.id}\u0000${version}`
})

const showFrame = computed(() => phase.value === 'mounting' || phase.value === 'rendering' || phase.value === 'ready')
const cardWidth = computed(() => wide.value ? WIDE_MAX_WIDTH : REGULAR_MAX_WIDTH)

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

function readTheme(): VisualizationTheme {
  const cs = getComputedStyle(document.documentElement)
  const get = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback
  return {
    bg: get('--backgroundColor', '#ffffff'),
    surface: get('--menuColor', '#f6f6f6'),
    fg: get('--fontColor', '#222222'),
    muted: get('--borderColor', '#777777'),
    border: get('--borderColor', '#d9d9d9'),
    accent: get('--fontActiveColor', '#2196f3'),
    radius: '8px',
  }
}

function startClock(): void {
  if (!startedAt) startedAt = Date.now()
  now.value = Date.now()
  if (clockTimer) return
  clockTimer = setInterval(() => { now.value = Date.now() }, 250)
}

function stopClock(): void {
  if (clockTimer) clearInterval(clockTimer)
  clockTimer = null
  startedAt = 0
}

function clearFallback(): void {
  if (fallbackTimer) clearTimeout(fallbackTimer)
  fallbackTimer = null
}

function resetFrame(): void {
  clearFallback()
  mountSeq += 1
  if (slotLease) {
    slotLease.release()
    slotLease = null
  }
  if (blobUrl) {
    try { URL.revokeObjectURL(blobUrl) } catch { /* 已释放 */ }
    blobUrl = ''
  }
  token = ''
  frameSrc.value = ''
  runtimeStage.value = ''
  height.value = INITIAL_HEIGHT
}

/** 停止并销毁 iframe（保留已读的 HTML，重新进入视野时可快速重建）。 */
function teardownFrame(nextPhase: Phase = 'idle'): void {
  loadSeq += 1
  resetFrame()
  phase.value = nextPhase
  stopClock()
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

function errorMessage(error: unknown): string {
  return String((error as any)?.message || error || (zh.value ? '未知错误' : 'Unknown error'))
}

function showLoadError(error: unknown): void {
  phase.value = 'error'
  errorText.value = errorMessage(error)
  stopClock()
}

async function loadHtml(): Promise<void> {
  if (!alive || !visible.value || !isDone.value) return
  const key = cacheKey.value
  errorText.value = ''
  runtimeWarning.value = ''
  startClock()
  if (!props.chatId || !props.id) {
    showLoadError(new Error(zh.value ? '缺少会话或可视化 id' : 'Missing chat or visualization id'))
    return
  }
  if (!aikmIpcAvailable()) {
    showLoadError(new Error(zh.value ? '当前环境无法读取桌面端会话日志' : 'Session logs are unavailable in this environment'))
    return
  }
  const cached = cacheGet(key)
  if (cached) {
    html.value = cached
    fetchedKey = key
    phase.value = 'idle'
    void mountWhenSlot()
    return
  }
  // 读取日志也可能扫描整份聊天 JSONL：先拿全局渲染槽位，避免同屏多张卡片同时扫描/装载。
  if (!slotLease) {
    const lease = visualizationSlots.tryAcquire()
    if (!lease) {
      phase.value = 'queued'
      return
    }
    slotLease = lease
  }
  const seq = ++loadSeq
  phase.value = 'fetching'
  try {
    const method = (aikmDsh as any)?.sessionLog?.readVisualization
    if (typeof method !== 'function') {
      throw new Error(zh.value ? '当前宿主版本不支持读取日志中的可视化，请更新/重启应用' : 'This host does not support reading visualizations from the session log')
    }
    const record = await method.call((aikmDsh as any).sessionLog, props.chatId, props.id, props.sessionId || undefined)
    if (!alive || seq !== loadSeq || key !== cacheKey.value || !visible.value || !isDone.value) return
    if (!record?.html) throw new Error(zh.value ? '会话日志中没有找到这段可视化内容' : 'The visualization was not found in the session log')
    if (utf8ByteLength(record.html) > VISUALIZATION_MAX_BYTES) {
      throw new Error(zh.value ? '可视化超过 1 MiB 上限' : 'Visualization exceeds the 1 MiB limit')
    }
    const externalAssets = findExternalVisualizationAssets(record.html)
    if (externalAssets.length) {
      throw new Error(zh.value
        ? `HTML 引用了外部资源（${externalAssets[0]}）；聊天沙箱不加载外部脚本/CDN/网络资源，请让 Agent 重试并把脚本、样式和数据全部内联。`
        : `HTML references an external asset (${externalAssets[0]}); the chat sandbox does not load external scripts/CDNs/network resources. Ask the agent to retry with all scripts, styles and data inlined.`)
    }
    html.value = record.html
    fetchedKey = key
    cachePut(key, record.html)
    phase.value = 'idle'
    void mountWhenSlot()
  } catch (error) {
    if (!alive || seq !== loadSeq) return
    teardownFrame('idle')
    showLoadError(error)
  }
}

async function mountWhenSlot(): Promise<void> {
  if (!alive || !visible.value || !isDone.value || !html.value) return
  if (phase.value !== 'idle' && phase.value !== 'queued') return
  if (!slotLease) {
    const acquired = visualizationSlots.tryAcquire()
    if (!acquired) {
      phase.value = 'queued'
      startClock()
      return
    }
    slotLease = acquired
  }
  const lease = slotLease
  const seq = ++mountSeq
  runtimeWarning.value = ''
  runtimeStage.value = ''
  phase.value = 'mounting'
  startClock()
  await nextTick()
  if (!alive || seq !== mountSeq || !visible.value || !isDone.value || !html.value) {
    if (slotLease === lease) teardownFrame('idle')
    return
  }
  // 先让“正在准备沙箱”的进度层完成一帧绘制，再装载可能是 MB 级的页面文档。
  await nextFrame()
  await nextFrame()
  if (!alive || seq !== mountSeq || !visible.value || !isDone.value || !html.value) {
    if (slotLease === lease) teardownFrame('idle')
    return
  }
  const currentToken = `aikm-viz-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`
  token = currentToken
  try {
    // 沙箱 iframe 不会继承父页面字体；把随应用打包的 Emoji 字体 CSS 以本地绝对 URL
    // 注入并只对本地资产来源放行（统信 UOS 等没有系统彩色 Emoji 字体的 Linux）。
    let emojiStyleHref = ''
    let emojiStyleSource = ''
    try {
      const assetUrl = new URL('fonts/noto-color-emoji/emoji.css', document.baseURI || window.location.href)
      emojiStyleHref = assetUrl.href
      emojiStyleSource = assetUrl.protocol === 'file:' ? 'file:' : assetUrl.origin
    } catch { /* 取不到 base 时不注入，仍走系统字体回退 */ }
    const srcdoc = buildVisualizationDocument({
      fragment: html.value,
      title: title.value,
      theme: readTheme(),
      token: currentToken,
      zh: zh.value,
      emojiStyleHref,
      emojiStyleSource,
    })
    if (blobUrl) {
      try { URL.revokeObjectURL(blobUrl) } catch { /* 已释放 */ }
    }
    blobUrl = URL.createObjectURL(new Blob([srcdoc], { type: 'text/html' }))
    frameSrc.value = blobUrl
  } catch (error) {
    if (alive) {
      teardownFrame('idle')
      showLoadError(error)
    }
    return
  }
  phase.value = 'rendering'
  clearFallback()
}

function onMessage(event: MessageEvent): void {
  const iframe = frameRef.value
  if (!iframe || event.source !== iframe.contentWindow) return
  const data: any = event.data
  if (!data || data.type !== VISUALIZATION_MESSAGE_TYPE || data.token !== token) return
  if (data.kind === 'boot') {
    runtimeStage.value = 'boot'
    return
  }
  if (data.kind === 'painted') {
    runtimeStage.value = 'painted'
    clearFallback()
    if (phase.value === 'mounting' || phase.value === 'rendering') {
      phase.value = 'ready'
      stopClock()
    }
    return
  }
  if (data.kind === 'contextmenu') {
    const rect = iframe.getBoundingClientRect()
    const x = Number(data.x)
    const y = Number(data.y)
    emitContextMenu(rect.left + (Number.isFinite(x) ? x : 0), rect.top + (Number.isFinite(y) ? y : 0), iframe)
    return
  }
  if (data.kind === 'size') {
    const next = Number(data.height)
    if (!Number.isFinite(next) || next <= 0) return
    const clamped = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.ceil(next)))
    if (Math.abs(clamped - height.value) >= 1) height.value = clamped
    return
  }
  if (data.kind === 'error') {
    const message = String(data.message || '').trim()
    if (message) runtimeWarning.value = message.slice(0, 300)
  }
}

function onFrameLoad(): void {
  if (phase.value !== 'mounting' && phase.value !== 'rendering') return
  // painted 通常紧随其后；给不发送 painted 的旧内容一个兜底切层时机。
  clearFallback()
  fallbackTimer = setTimeout(() => {
    if (!alive || phase.value !== 'rendering') return
    phase.value = 'ready'
    stopClock()
  }, 900)
}

function reload(): void {
  if (!isDone.value) return
  htmlCache.delete(cacheKey.value)
  html.value = null
  fetchedKey = ''
  errorText.value = ''
  runtimeWarning.value = ''
  teardownFrame('idle')
  void loadHtml()
}

const canExportNow = computed(() => isDone.value && !!html.value && !!props.chatId && !!props.id)

const exportHint = computed(() => {
  if (!isDone.value) {
    return zh.value ? '可视化尚未生成完成，暂时无法导出' : 'The visualization is still being generated; export is not available yet'
  }
  if (!html.value) return zh.value ? '可视化正在加载，请稍候再试' : 'The visualization is still loading; try again shortly'
  return ''
})

function exportCardWidth(): number {
  const measured = Number(rootRef.value?.getBoundingClientRect().width) || 0
  const fallback = wide.value ? 1024 : 736
  return Math.max(320, Math.min(1280, Math.round(measured || fallback)))
}

/**
 * 卡片不再自己弹菜单：右键坐标交给主页，由主页打开与消息区相同的右键菜单，
 * 只在菜单的「导出」里换入图片 / HTML 这两项。
 */
function emitContextMenu(x: number, y: number, anchorEl: HTMLElement | null): void {
  if (!alive) return
  emit('visualization-context-menu', {
    x,
    y,
    anchorEl,
    chatId: props.chatId,
    id: props.id,
    ...(props.sessionId ? { sessionId: props.sessionId } : {}),
    title: title.value,
    canExport: canExportNow.value,
    hint: exportHint.value,
    width: exportCardWidth(),
  })
}

function onRootContextMenu(event: MouseEvent): void {
  emitContextMenu(event.clientX, event.clientY, rootRef.value)
}

function syncState(): void {
  if (!isDone.value || !visible.value) {
    teardownFrame('idle')
    if (!isDone.value) {
      html.value = null
      fetchedKey = ''
    }
    return
  }
  const key = cacheKey.value
  if (phase.value === 'error' && fetchedKey === key) return
  if (fetchedKey !== key) {
    teardownFrame('idle')
    html.value = null
    fetchedKey = ''
    errorText.value = ''
    runtimeWarning.value = ''
    void loadHtml()
    return
  }
  if (html.value && phase.value === 'idle') void mountWhenSlot()
}

const statusDetail = computed(() => {
  if (!isDone.value) {
    return isGenerating.value
      ? (zh.value ? `已写入 ${progressBytes.value || '0 B'}，等待后续分块…` : `${progressBytes.value || '0 B'} written, waiting for the next chunk…`)
      : (zh.value ? `已写入 ${progressBytes.value || '0 B'}；生成被中断，可让 Agent 继续完成` : `${progressBytes.value || '0 B'} written; generation was interrupted`)
  }
  if (!visible.value) return zh.value ? '滚动到可视区域时再渲染，避免后台占用' : 'Renders when scrolled into view'
  if (phase.value === 'idle') return zh.value ? '准备渲染…' : 'Preparing to render…'
  if (phase.value === 'fetching') return zh.value ? '正在从当前会话日志读取 HTML…' : 'Loading HTML from this session log…'
  if (phase.value === 'queued') return zh.value ? '同屏图表较多，等待空闲渲染槽位…' : 'Waiting for a free render slot…'
  if (phase.value === 'mounting') return zh.value ? '正在准备隔离的沙箱页面…' : 'Preparing the sandboxed frame…'
  if (phase.value === 'rendering') {
    const seconds = startedAt ? Math.max(0, (now.value - startedAt) / 1000) : 0
    if (seconds >= 4) {
      return zh.value
        ? `页面脚本较重，已等待 ${Math.floor(seconds)}s，仍在等待首帧（可继续等待或稍后重试）…`
        : `The page script is heavy; waiting ${Math.floor(seconds)}s for the first frame (you can keep waiting or retry later)…`
    }
    return runtimeStage.value === 'boot'
      ? (zh.value ? '页面脚本已启动，正在绘制首帧…' : 'Page script started; painting the first frame…')
      : (zh.value ? '正在装载并绘制页面…' : 'Loading and painting the page…')
  }
  return ''
})

function handleIntersect(entries: IntersectionObserverEntry[]): void {
  const entry = entries[0]
  if (!entry) return
  if (entry.isIntersecting) {
    if (hideTimer) clearTimeout(hideTimer)
    hideTimer = null
    visible.value = true
  } else if (!hideTimer) {
    hideTimer = setTimeout(() => {
      hideTimer = null
      visible.value = false
    }, HIDDEN_GRACE_MS)
  }
}

watch(
  () => [
    props.chatId,
    props.id,
    props.sessionId,
    props.revision,
    props.updatedSeq,
    props.done,
    props.active,
    visible.value,
  ] as const,
  () => { syncState() },
)

onMounted(() => {
  alive = true
  window.addEventListener('message', onMessage)
  stopSlotWatch = visualizationSlots.subscribe(() => {
    if (phase.value !== 'queued' || !visible.value || !isDone.value) return
    if (html.value) void mountWhenSlot()
    else void loadHtml()
  })
  if (typeof IntersectionObserver === 'function' && rootRef.value) {
    observer = new IntersectionObserver(handleIntersect, { rootMargin: '120px 0px', threshold: 0.01 })
    observer.observe(rootRef.value)
  } else {
    visible.value = true
  }
  syncState()
})

onBeforeUnmount(() => {
  alive = false
  loadSeq += 1
  mountSeq += 1
  if (observer) observer.disconnect()
  observer = null
  if (hideTimer) clearTimeout(hideTimer)
  hideTimer = null
  stopSlotWatch?.()
  stopSlotWatch = null
  window.removeEventListener('message', onMessage)
  resetFrame()
  stopClock()
})
</script>

<template>
  <section
    ref="rootRef"
    class="aikm-viz-inline"
    :class="{ wide: wide, failed: phase === 'error' }"
    :style="{ maxWidth: cardWidth }"
    :aria-label="title"
    @contextmenu.stop.prevent="onRootContextMenu"
  >
    <div v-if="!isDone" class="aikm-viz-state">
      <div class="aikm-viz-state-main">
        <i v-if="isGenerating" class="fa fa-circle-o-notch fa-spin"></i>
        <i v-else class="fa fa-exclamation-circle"></i>
        <span>{{ isGenerating ? (zh ? '正在生成可视化…' : 'Generating visualization…') : (zh ? '可视化生成未完成' : 'Visualization is incomplete') }}</span>
      </div>
      <div class="aikm-viz-state-sub">{{ statusDetail }}</div>
      <div v-if="isGenerating" class="aikm-viz-progress"><span></span></div>
    </div>

    <div v-else-if="phase === 'error'" class="aikm-viz-state error">
      <div class="aikm-viz-state-main">
        <i class="fa fa-exclamation-triangle"></i>
        <span>{{ zh ? '可视化加载失败' : 'Visualization failed to load' }}</span>
      </div>
      <div class="aikm-viz-state-sub">{{ errorText }}</div>
      <button class="aikm-viz-retry" @click="reload"><i class="fa fa-refresh"></i>{{ zh ? '重新加载' : 'Retry' }}</button>
    </div>

    <template v-else-if="visible">
      <div class="aikm-viz-frame-wrap" :style="{ height: (showFrame ? height : 170) + 'px' }">
        <iframe
          v-if="showFrame"
          ref="frameRef"
          class="aikm-viz-frame"
          :src="frameSrc"
          :title="title"
          :style="{ height: height + 'px' }"
          sandbox="allow-scripts"
          :csp="csp"
          referrerpolicy="no-referrer"
          @load="onFrameLoad"
        ></iframe>
        <div v-if="!showFrame || phase !== 'ready'" class="aikm-viz-overlay">
          <i class="fa fa-circle-o-notch fa-spin"></i>
          <span>{{ statusDetail }}</span>
          <div v-if="phase === 'fetching' || phase === 'queued' || phase === 'mounting' || phase === 'rendering'" class="aikm-viz-progress">
            <span></span>
          </div>
        </div>
      </div>
      <div v-if="runtimeWarning && phase === 'ready'" class="aikm-viz-warning">
        <i class="fa fa-exclamation-triangle"></i>
        <span>{{ zh ? '页面脚本报告了错误（内容仍保留显示）：' : 'The page script reported an error (content kept): ' }}{{ runtimeWarning }}</span>
      </div>
    </template>

    <div v-else class="aikm-viz-state compact">
      <div class="aikm-viz-state-main">
        <i class="fa fa-eye-slash"></i>
        <span>{{ statusDetail }}</span>
      </div>
    </div>
  </section>

</template>

<style scoped>
.aikm-viz-inline {
  width: 100%;
  margin: 10px 0;
  box-sizing: border-box;
}
.aikm-viz-frame-wrap { position: relative; overflow: hidden; }
.aikm-viz-frame {
  display: block;
  width: 100%;
  border: 0;
  background: transparent;
}
.aikm-viz-overlay {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 9px;
  padding: 20px 14px;
  background: var(--backgroundColor);
  color: var(--fontColor);
  font-size: 10.5px;
  text-align: center;
  opacity: .94;
  box-sizing: border-box;
}
.aikm-viz-overlay > .fa { font-size: 16px; color: var(--fontActiveColor); }
.aikm-viz-progress {
  width: min(220px, 62%);
  height: 3px;
  border-radius: 999px;
  background: var(--borderColor);
  overflow: hidden;
  opacity: .85;
}
.aikm-viz-progress > span {
  display: block;
  width: 38%;
  height: 100%;
  border-radius: inherit;
  background: var(--fontActiveColor);
  animation: aikm-viz-slide 1.15s ease-in-out infinite;
}
@keyframes aikm-viz-slide {
  0% { transform: translateX(-110%); }
  50% { transform: translateX(75%); width: 48%; }
  100% { transform: translateX(270%); width: 28%; }
}
.aikm-viz-warning {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 6px 0;
  color: #b27a16;
  font-size: 9.5px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.aikm-viz-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 150px;
  padding: 20px 14px;
  color: var(--fontColor);
  font-size: 10.5px;
  text-align: center;
  box-sizing: border-box;
}
.aikm-viz-state.compact { min-height: 86px; gap: 0; opacity: .68; }
.aikm-viz-state-main { display: inline-flex; align-items: center; gap: 7px; font-weight: 500; }
.aikm-viz-state-main > .fa { color: var(--fontActiveColor); }
.aikm-viz-state-sub { max-width: 90%; color: var(--fontColor); font-size: 9.5px; opacity: .58; line-height: 1.5; overflow-wrap: anywhere; }
.aikm-viz-state.error .aikm-viz-state-main { color: #c94848; }
.aikm-viz-state.error .aikm-viz-state-main > .fa { color: #c94848; }
.aikm-viz-retry {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border: 1px solid var(--borderColor);
  border-radius: 5px;
  background: var(--backgroundColor);
  color: var(--fontColor);
  font-size: 10px;
  cursor: pointer;
}
.aikm-viz-retry:hover { color: var(--fontActiveColor); border-color: var(--fontActiveColor); }
@media (prefers-reduced-motion: reduce) {
  .aikm-viz-progress > span { animation: none; width: 100%; }
}
</style>
