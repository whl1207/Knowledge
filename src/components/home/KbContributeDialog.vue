<!-- KbContributeDialog.vue — 局域网成员向共享知识库提交待审核贡献 -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { usestore } from '@/store'
import { contributeSharedKb } from '@/platform/lanKb'

const props = defineProps<{
  modelValue: boolean
  kbId?: string
  kbName: string
}>()
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()

const store = usestore()
const zh = computed(() => store.locales === 'zh')
const title = ref('')
const content = ref('')
const busy = ref(false)

function close() { emit('update:modelValue', false) }

watch(() => props.modelValue, (open) => {
  if (!open) return
  title.value = ''
  content.value = ''
  busy.value = false
})

async function submit() {
  if (busy.value) return
  if (!title.value.trim() || !content.value.trim()) {
    ElMessage.warning(zh.value ? '请填写标题和内容' : 'Enter a title and content')
    return
  }
  busy.value = true
  try {
    await contributeSharedKb({ id: props.kbId, name: props.kbName }, title.value.trim(), content.value)
    ElMessage.success(zh.value
      ? '已提交给主机审核。审核通过后会写入知识库工作区，再由主机执行增量更新。'
      : 'Submitted for host review. Once approved it is written to the host workspace and indexed by the host.')
    close()
  } catch (e: any) {
    ElMessage.error((zh.value ? '提交失败：' : 'Submit failed: ') + (e?.message || String(e)))
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div v-if="modelValue" class="kbc-overlay" @click.self="close">
    <div class="kbc-dialog" role="dialog" aria-modal="true">
      <header class="kbc-head">
        <div>
          <div class="kbc-title">{{ zh ? '贡献内容' : 'Contribute' }}</div>
          <div class="kbc-sub">{{ kbName }}</div>
        </div>
        <button class="kbc-x" :title="zh ? '关闭' : 'Close'" @click="close"><i class="fa fa-times"></i></button>
      </header>
      <div class="kbc-body">
        <label class="kbc-label">{{ zh ? '标题' : 'Title' }}</label>
        <input v-model="title" class="kbc-input" maxlength="120" :placeholder="zh ? '这次贡献的主题' : 'Subject of this contribution'" />
        <label class="kbc-label">{{ zh ? '内容（Markdown 纯文本）' : 'Content (Markdown text)' }}</label>
        <textarea v-model="content" class="kbc-text" maxlength="50000" :placeholder="zh ? '写下要补充、更正或整理的内容…' : 'Add, correct, or summarize content…'"></textarea>
        <div class="kbc-count">{{ content.length }} / 50000</div>
      </div>
      <footer class="kbc-foot">
        <button class="kbc-btn" @click="close">{{ zh ? '取消' : 'Cancel' }}</button>
        <button class="kbc-btn primary" :disabled="busy || !title.trim() || !content.trim()" @click="submit">
          {{ busy ? (zh ? '提交中…' : 'Submitting…') : (zh ? '提交审核' : 'Submit for review') }}
        </button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.kbc-overlay { position: fixed; inset: 0; z-index: 3000; display: flex; align-items: center; justify-content: center; padding: 10px; background: rgba(0,0,0,.42); }
.kbc-dialog { width: min(560px, 100%); max-height: 86vh; display: flex; flex-direction: column; overflow: hidden; background: var(--backgroundColor); color: var(--fontColor); border: 1px solid var(--borderColor); border-radius: 8px; box-shadow: 0 18px 60px rgba(0,0,0,.35); }
.kbc-head { display: flex; align-items: center; justify-content: space-between; gap: 5px; padding: 8px 10px; background: var(--menuColor); border-bottom: 1px solid var(--borderColor); }
.kbc-head > div { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.kbc-title { font-size: 14px; line-height: 1.3; font-weight: 700; }
.kbc-sub { font-size: 11px; line-height: 1.3; opacity: .6; overflow-wrap: anywhere; }
.kbc-x { width: 26px; height: 26px; flex: 0 0 auto; border: 0; border-radius: 5px; background: transparent; color: var(--fontColor); cursor: pointer; }
.kbc-x:hover { background: var(--menuActiveColor); }
.kbc-body { flex: 1; min-height: 0; overflow-y: auto; padding: 8px 10px; display: flex; flex-direction: column; gap: 5px; }
.kbc-label { margin: 0; font-size: 11px; line-height: 1.3; opacity: .65; }
.kbc-input, .kbc-text { display: block; width: 100%; margin: 0; box-sizing: border-box; border: 1px solid var(--borderColor); border-radius: 5px; background: var(--backgroundColor); color: var(--fontColor); font: inherit; font-size: 12px; outline: none; }
.kbc-input { height: 28px; padding: 0 7px; }
.kbc-text { min-height: 150px; padding: 7px; resize: vertical; line-height: 1.55; }
.kbc-input:focus, .kbc-text:focus { border-color: var(--fontActiveColor); }
.kbc-count { align-self: flex-end; margin: 0; font-size: 10px; line-height: 1.3; opacity: .45; }
.kbc-foot { display: flex; justify-content: flex-end; gap: 5px; padding: 8px 10px; border-top: 1px solid var(--borderColor); background: var(--menuColor); }
.kbc-btn { height: 27px; padding: 0 10px; border: 1px solid var(--fontActiveColor); border-radius: 5px; background: transparent; color: var(--fontActiveColor); font: inherit; font-size: 11px; cursor: pointer; }
.kbc-btn.primary { background: var(--fontActiveColor); color: var(--backgroundColor); font-weight: 600; }
.kbc-btn:disabled { opacity: .45; cursor: default; }
</style>
