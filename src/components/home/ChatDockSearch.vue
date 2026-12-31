<!-- src/components/home/ChatDockSearch.vue
     主页右侧栏「搜索」标签页：搜索当前会话的可见消息正文，点击结果由父级跳转到对应消息。 -->
<template>
  <div class="chat-search-pane">
    <div class="chat-search-head">
      <div class="chat-search-box">
        <i class="fa fa-search"></i>
        <input
          ref="inputRef"
          class="chat-search-input"
          type="text"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          :value="query"
          :placeholder="zh ? '搜索' : 'Search'"
          :aria-label="zh ? '搜索' : 'Search'"
          @input="onInput"
          @keydown="onInputKeydown"
        />
        <button
          v-if="query"
          class="chat-search-clear"
          type="button"
          :title="zh ? '清空搜索词' : 'Clear search'"
          :aria-label="zh ? '清空搜索词' : 'Clear search'"
          @click="clearQuery"
        >
          <i class="fa fa-times-circle"></i>
        </button>
      </div>
    </div>

    <div class="chat-search-body scoll">
      <div v-if="loading" class="chat-search-empty">
        <i class="fa fa-spinner fa-spin"></i>
        <div class="chat-search-empty-title">{{ zh ? '加载中…' : 'Loading…' }}</div>
      </div>
      <div v-else-if="pending" class="chat-search-empty">
        <i class="fa fa-spinner fa-spin"></i>
        <div class="chat-search-empty-title">{{ zh ? '搜索中…' : 'Searching…' }}</div>
      </div>
      <div v-else-if="hasQuery && !allHits.length" class="chat-search-empty">
        <i class="fa fa-search"></i>
        <div class="chat-search-empty-title">{{ zh ? '无结果' : 'No results' }}</div>
      </div>
      <template v-else-if="hasQuery">
        <button
          v-for="hit in visibleHits"
          :key="hit.key"
          class="chat-search-result"
          :class="{ disabled: loading }"
          type="button"
          :disabled="loading"
          @click="jumpToHit(hit)"
        >
          <span class="chat-search-result-head">
            <span class="chat-search-role" :class="'role-' + hit.role">{{ roleLabel(hit.role) }}</span>
            <span v-if="hit.matchCount > 1" class="chat-search-count">
              {{ zh ? `${hit.matchCount} 处` : `${hit.matchCount} matches` }}
            </span>
            <span class="chat-search-time">{{ formatHitTime(hit.timestamp) }}</span>
          </span>
          <span class="chat-search-snippet">
            <template v-for="(part, pi) in splitChatSearchHighlight(hit.snippet, debouncedQuery)" :key="pi">
              <mark v-if="part.match">{{ part.text }}</mark>
              <template v-else>{{ part.text }}</template>
            </template>
          </span>
        </button>
        <button
          v-if="remaining > 0"
          class="chat-search-more"
          type="button"
          @click="showMore"
        >
          <i class="fa fa-angle-down"></i>
          {{ zh ? '显示更多' : 'Show more' }}
        </button>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  buildChatSearchDocuments,
  normalizeChatSearchText,
  searchChatDocuments,
  splitChatSearchHighlight,
  type ChatSearchHit,
} from '@/shared/chatSearch'

const props = withDefaults(defineProps<{
  /** 当前会话全部已加载消息（绝对下标用于父级定位消息） */
  messages: any[]
  /** 父级持有搜索词：窄屏跳转后收起面板再打开仍能保留 */
  query: string
  zh?: boolean
  /** 正在补齐完整会话历史：期间不展示 / 点击可能带偏移的结果 */
  loading?: boolean
  /** 搜索标签是否为当前激活标签 */
  active?: boolean
  /** Ctrl+F 每次递增：重新聚焦并全选搜索词 */
  focusNonce?: number
}>(), {
  zh: true,
  loading: false,
  active: true,
  focusNonce: 0,
})

const emit = defineEmits<{
  (e: 'update:query', value: string): void
  (e: 'jump', payload: { messageIndex: number; timestamp?: number }): void
}>()

const zh = computed(() => props.zh)
const RESULT_PAGE = 80
const inputRef = ref<HTMLInputElement | null>(null)

/** 输入后稍等片刻再搜：大对话里按住不放时不至于每个字符都全量扫描 */
const debouncedQuery = ref(normalizeChatSearchText(props.query))
let debounceTimer: ReturnType<typeof setTimeout> | null = null
function cancelDebounce(): void {
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
}
watch(() => props.query, (value) => {
  const normalized = normalizeChatSearchText(value)
  cancelDebounce()
  if (!normalized || normalized === debouncedQuery.value) {
    debouncedQuery.value = normalized
    return
  }
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    debouncedQuery.value = normalized
  }, 120)
})

const documents = computed(() => buildChatSearchDocuments(Array.isArray(props.messages) ? props.messages : []))
const allHits = computed(() => searchChatDocuments(documents.value, debouncedQuery.value))
const hasQuery = computed(() => !!debouncedQuery.value)
const pending = computed(() => normalizeChatSearchText(props.query) !== debouncedQuery.value)

const visibleLimit = ref(RESULT_PAGE)
watch(debouncedQuery, () => { visibleLimit.value = RESULT_PAGE })
const visibleHits = computed(() => allHits.value.slice(0, visibleLimit.value))
const remaining = computed(() => Math.max(0, allHits.value.length - visibleHits.value.length))

function onInput(event: Event): void {
  emit('update:query', (event.target as HTMLInputElement).value)
}
function clearQuery(): void {
  cancelDebounce()
  debouncedQuery.value = ''
  emit('update:query', '')
  void nextTick(() => inputRef.value?.focus({ preventScroll: true }))
}
function flushQuery(): void {
  cancelDebounce()
  debouncedQuery.value = normalizeChatSearchText(props.query)
}
async function onInputKeydown(event: KeyboardEvent): Promise<void> {
  if (event.isComposing) return
  if (event.key === 'Enter') {
    event.preventDefault()
    if (props.loading || !normalizeChatSearchText(props.query)) return
    if (pending.value) flushQuery()
    await nextTick()
    const first = allHits.value[0]
    if (first) jumpToHit(first)
    return
  }
  if (event.key === 'Escape' && props.query) {
    event.preventDefault()
    event.stopPropagation()
    clearQuery()
  }
}

function focusInput(): void {
  void nextTick(() => {
    const el = inputRef.value
    if (!el) return
    el.focus({ preventScroll: true })
    el.select()
  })
}
onMounted(() => {
  if (props.active) focusInput()
})
watch(() => props.focusNonce, () => {
  if (props.active) focusInput()
})
watch(() => props.active, (active) => {
  if (active) focusInput()
})
onBeforeUnmount(cancelDebounce)

function roleLabel(role: string): string {
  if (role === 'user') return zh.value ? '用户' : 'User'
  if (role === 'assistant') return zh.value ? '助手' : 'Assistant'
  if (role === 'system') return zh.value ? '系统' : 'System'
  return role || (zh.value ? '消息' : 'Message')
}
function formatHitTime(timestamp?: number): string {
  if (!timestamp) return ''
  const date = new Date(timestamp)
  if (!Number.isFinite(date.getTime())) return ''
  const now = new Date()
  const time = date.toLocaleTimeString(zh.value ? 'zh-CN' : 'en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  if (date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()) {
    return time
  }
  const day = `${date.getMonth() + 1}/${date.getDate()}`
  return date.getFullYear() === now.getFullYear() ? `${day} ${time}` : `${date.getFullYear()}/${day} ${time}`
}

function jumpToHit(hit: ChatSearchHit): void {
  if (props.loading) return
  emit('jump', {
    messageIndex: hit.messageIndex,
    ...(hit.timestamp ? { timestamp: hit.timestamp } : {}),
  })
}
function showMore(): void {
  visibleLimit.value = Math.min(allHits.value.length, visibleLimit.value + RESULT_PAGE)
}
</script>

<style scoped>
.chat-search-pane {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--backgroundColor);
  color: var(--fontColor);
}
.chat-search-head {
  flex-shrink: 0;
  padding: 8px;
  border-bottom: 1px solid var(--borderColor);
  background: var(--menuColor);
}
.chat-search-box {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 8px;
  border: 1px solid var(--borderColor);
  border-radius: 6px;
  background: var(--backgroundColor);
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.chat-search-box:focus-within {
  border-color: var(--fontActiveColor);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--fontActiveColor) 16%, transparent);
}
.chat-search-box > i {
  flex-shrink: 0;
  font-size: 12px;
  opacity: 0.5;
}
.chat-search-input {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--fontColor);
  font: inherit;
  font-size: 12px;
}
.chat-search-input::placeholder {
  color: var(--fontColor);
  opacity: 0.42;
}
.chat-search-clear {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--fontColor);
  opacity: 0.45;
  cursor: pointer;
}
.chat-search-clear:hover {
  opacity: 0.9;
  color: var(--fontActiveColor);
}
.chat-search-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 4px 0 14px;
  overscroll-behavior: contain;
}
.chat-search-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 220px;
  padding: 36px 18px;
  text-align: center;
  font-size: 12px;
  opacity: 0.62;
}
.chat-search-empty > i {
  font-size: 24px;
  opacity: 0.7;
  color: var(--fontActiveColor);
}
.chat-search-empty-title {
  font-size: 12px;
  font-weight: 600;
  opacity: 0.95;
}
.chat-search-result {
  display: block;
  width: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  border: 0;
  border-bottom: 1px solid color-mix(in srgb, var(--borderColor) 62%, transparent);
  border-radius: 0;
  background: transparent;
  color: var(--fontColor);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background 0.12s ease;
}
.chat-search-result:hover:not(:disabled) {
  background: color-mix(in srgb, var(--fontActiveColor) 7%, transparent);
}
.chat-search-result:focus-visible {
  outline: 1px solid var(--fontActiveColor);
  outline-offset: -1px;
}
.chat-search-result.disabled,
.chat-search-result:disabled {
  cursor: wait;
  opacity: 0.55;
}
.chat-search-result-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  margin-bottom: 4px;
  font-size: 10px;
  line-height: 16px;
}
.chat-search-role {
  flex-shrink: 0;
  padding: 0 5px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--fontColor) 8%, transparent);
  font-weight: 600;
  opacity: 0.85;
}
.chat-search-role.role-user {
  color: #2e7d32;
  background: color-mix(in srgb, #2e7d32 12%, transparent);
}
.chat-search-role.role-assistant {
  color: var(--fontActiveColor);
  background: color-mix(in srgb, var(--fontActiveColor) 10%, transparent);
}
.chat-search-role.role-system {
  color: #b26a00;
  background: color-mix(in srgb, #b26a00 12%, transparent);
}
.chat-search-count {
  flex-shrink: 0;
  padding: 0 4px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--fontColor) 7%, transparent);
  opacity: 0.62;
}
.chat-search-time {
  flex-shrink: 0;
  margin-left: auto;
  opacity: 0.48;
  white-space: nowrap;
}
.chat-search-snippet {
  display: block;
  font-size: 12px;
  line-height: 1.65;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
  opacity: 0.9;
}
.chat-search-snippet mark {
  padding: 0 1px;
  border-radius: 2px;
  background: color-mix(in srgb, var(--fontActiveColor) 28%, transparent);
  color: var(--fontColor);
}
.chat-search-more {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  width: calc(100% - 16px);
  margin: 10px 8px 0;
  padding: 6px 10px;
  border: 1px solid var(--borderColor);
  border-radius: 5px;
  background: transparent;
  color: var(--fontColor);
  font: inherit;
  font-size: 11px;
  opacity: 0.68;
  cursor: pointer;
}
.chat-search-more:hover {
  opacity: 1;
  border-color: var(--fontActiveColor);
  color: var(--fontActiveColor);
  background: color-mix(in srgb, var(--fontActiveColor) 7%, transparent);
}
</style>
