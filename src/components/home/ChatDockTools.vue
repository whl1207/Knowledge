<!-- ChatDockTools.vue — 右侧栏「工具」标签：当前聊天的临时工具开关（对齐 DSH 的运行时限制层）

     职责：
     - 展示当前基础工具集（白名单 / 预设能力上限）以及被计划模式、Team、宿主日志等条件隐藏的工具；
     - 每个可用工具提供本聊天专属的临时开关，状态由聊天存档托管（父级持久化并更新活跃 Agent）；
     - 不修改全局工具 / 预设，不扩大基础工具集；运行时修改下一模型 step 生效。 -->
<template>
  <div class="dock-tools">
    <div class="dock-tools-head">
      <div class="dock-tools-title">
        <i class="fa fa-sliders"></i>
        <span>{{ zh ? '临时工具' : 'Temporary tools' }}</span>
        <span v-if="status" class="dock-tools-count">{{ effectiveCount }}/{{ availableCount }}</span>
      </div>
      <button
        class="dock-tools-reset"
        :disabled="!hasPolicy"
        :title="zh ? '一键恢复默认：清空本聊天的临时工具限制' : 'Reset to default: clear this chat’s temporary tool limits'"
        @click="resetPolicy"
      >
        <i class="fa fa-undo"></i>
        <span>{{ zh ? '恢复默认' : 'Reset' }}</span>
      </button>
    </div>

    <div class="dock-tools-tip">
      {{ zh
        ? '仅对本聊天的当前基础工具集做临时隐藏 / 恢复；不会开启基础集之外的工具，也不改变沙箱与审批权限。修改在下一个模型步骤生效。'
        : 'Temporarily hides or restores tools inside this chat’s base set only. It never expands the base set or changes sandbox/approval permissions; changes apply at the next model step.' }}
    </div>

    <div v-if="!selection" class="dock-tools-empty">
      <i class="fa fa-sliders"></i>
      <span>{{ zh
        ? '当前聊天不是智能体模式。临时工具开关只适用于普通模式 / 智能体预设。'
        : 'This chat is not in agent mode. Temporary tool switches apply only to Normal mode / agent presets.' }}</span>
    </div>

    <template v-else>
      <div v-if="loading" class="dock-tools-empty">
        <i class="fa fa-circle-o-notch fa-spin"></i>
        <span>{{ zh ? '正在读取当前工具集…' : 'Loading the current tool set…' }}</span>
      </div>

      <div v-else-if="unsupported" class="dock-tools-empty">
        <i class="fa fa-plug"></i>
        <span>{{ zh
          ? '当前运行方式不支持查询工具状态（例如局域网访客 / 旧版宿主）。临时工具开关仍会保存在本聊天，并在支持时生效。'
          : 'This runtime cannot query tool status (for example a LAN guest or an older host). Temporary tool limits are still saved with this chat and apply when supported.' }}</span>
      </div>

      <div v-else-if="error" class="dock-tools-empty error">
        <i class="fa fa-exclamation-triangle"></i>
        <span>{{ error }}</span>
        <button class="dock-tools-retry" @click="loadStatus">{{ zh ? '重试' : 'Retry' }}</button>
      </div>

      <div v-else-if="status && !status.tools.length" class="dock-tools-empty">
        <i class="fa fa-wrench"></i>
        <span>{{ zh
          ? '当前基础工具集为空：请先在设置 → 工具或预设里启用工具。'
          : 'The current base tool set is empty. Enable tools in Settings → Tools or in the preset first.' }}</span>
      </div>

      <template v-else-if="status">
        <div v-if="status.presentation === 'code'" class="dock-tools-code-note">
          <i class="fa fa-code"></i>
          <span>{{ zh
            ? '当前为 PTC 代码模式：关闭 run_code 会关闭代码执行入口；关闭某个能力会从下一步的 tools SDK 中移除。'
            : 'PTC code mode: disabling run_code closes the code channel; disabling a capability removes it from the next step’s tools SDK.' }}</span>
        </div>

        <div class="dock-tools-list scoll">
          <div
            v-for="item in status.tools"
            :key="item.name"
            class="dock-tool-row"
            :class="{ off: item.available && !isEnabled(item.name), unavailable: !item.available }"
          >
            <div class="dock-tool-main">
              <div class="dock-tool-name-row">
                <i class="fa dock-tool-icon" :class="toolIcon(item.name)"></i>
                <span class="dock-tool-name">{{ toolLabel(item) }}</span>
                <span class="dock-tool-key">{{ item.name }}</span>
                <span v-if="!item.available" class="dock-tool-badge">
                  {{ conditionLabel(item) }}
                </span>
                <span v-else-if="!isEnabled(item.name)" class="dock-tool-badge off">
                  {{ zh ? '临时关闭' : 'Temporarily off' }}
                </span>
              </div>
              <div v-if="toolDesc(item)" class="dock-tool-desc" :title="toolDesc(item)">{{ toolDesc(item) }}</div>
            </div>
            <button
              class="dock-tool-switch"
              :class="{ on: item.available && isEnabled(item.name) }"
              :disabled="!item.available"
              role="switch"
              :aria-checked="item.available && isEnabled(item.name)"
              :aria-label="toolLabel(item)"
              :title="!item.available
                ? (zh ? '当前状态下不可用，无法临时启用' : 'Unavailable in the current state; cannot be enabled temporarily')
                : (isEnabled(item.name) ? (zh ? '临时关闭这个工具' : 'Temporarily disable this tool') : (zh ? '恢复这个工具' : 'Restore this tool'))"
              @click="toggleTool(item)"
            >
              <span class="dock-tool-switch-knob"></span>
            </button>
          </div>
        </div>
      </template>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { agentBridge } from '@/platform/agentBridge'
import { AGENT_TOOL_REGISTRY } from '@/services/agentSkills'
import {
  applyToolPolicy,
  hiddenToolCount,
  normalizeToolPolicy,
  setToolPolicyEnabled,
  type ToolPolicy,
} from '@/shared/toolPolicy'
import type { AgentToolStatus, AgentToolStatusItem } from '@/types/agent'

interface ToolSelection {
  tools: string[] | null
  toolsPresentation: 'native' | 'code'
  label: string
  mode: 'preset' | 'general'
}

const props = defineProps<{
  agentId?: string
  chatId: string
  selection: ToolSelection | null
  policy?: ToolPolicy | null
  planMode?: boolean
  zh: boolean
}>()

const emit = defineEmits<{
  (e: 'change', policy: ToolPolicy | undefined): void
}>()

const loading = ref(false)
const unsupported = ref(false)
const error = ref('')
const status = ref<AgentToolStatus | null>(null)
let loadSeq = 0

const metaByName = computed(() => {
  const map = new Map<string, typeof AGENT_TOOL_REGISTRY[number]>()
  for (const info of AGENT_TOOL_REGISTRY) map.set(info.name, info)
  return map
})
const selectionKey = computed(() => JSON.stringify(props.selection))
const statusKey = computed(() => [props.agentId || '', props.chatId || '', props.planMode === true, selectionKey.value].join('|'))

const availableNames = computed(() => (status.value?.tools || []).filter((t) => t.available).map((t) => t.name))
const availableCount = computed(() => availableNames.value.length)
const hiddenCount = computed(() => hiddenToolCount(availableNames.value, props.policy))
const effectiveCount = computed(() => Math.max(0, availableCount.value - hiddenCount.value))
const hasPolicy = computed(() => !!normalizeToolPolicy(props.policy))

const toolLabel = (item: AgentToolStatusItem): string => {
  const meta = metaByName.value.get(item.name)
  if (!meta) return item.name
  return props.zh ? meta.labelZh : meta.labelEn
}
const toolIcon = (name: string): string => metaByName.value.get(name)?.icon || 'fa-wrench'
const toolDesc = (item: AgentToolStatusItem): string => {
  const meta = metaByName.value.get(item.name)
  return String(item.description || (meta ? meta.description : '') || '').trim()
}
const isEnabled = (name: string): boolean => applyToolPolicy([name], props.policy).length > 0
const conditionLabel = (item: AgentToolStatusItem): string => {
  const reason = String(item.blockedReason || '')
  if (reason === 'plan-mode') return props.zh ? '计划模式只读' : 'Plan mode'
  if (reason === 'team-only') return props.zh ? '仅 Agent Teams' : 'Agent Teams only'
  if (reason === 'no-host-log') return props.zh ? '当前环境不可用' : 'Unavailable here'
  return props.zh ? '当前状态不可用' : 'Unavailable now'
}

async function loadStatus(): Promise<void> {
  const seq = ++loadSeq
  error.value = ''
  unsupported.value = false
  status.value = null
  if (!props.selection) {
    loading.value = false
    return
  }
  loading.value = true
  try {
    const selection = props.selection
    const res = await agentBridge.toolStatus({
      ...(props.agentId ? { agentId: props.agentId } : {}),
      planMode: props.planMode === true,
      options: {
        tools: selection.tools,
        toolsPresentation: selection.toolsPresentation,
        label: selection.label,
        chatId: props.chatId,
      },
    })
    if (seq !== loadSeq) return
    if (!res) {
      unsupported.value = true
      return
    }
    status.value = res
  } catch (e: any) {
    if (seq !== loadSeq) return
    error.value = props.zh
      ? `读取工具状态失败：${e?.message || e}`
      : `Failed to load tool status: ${e?.message || e}`
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

function toggleTool(item: AgentToolStatusItem): void {
  if (!item.available) return
  emit('change', setToolPolicyEnabled(props.policy, item.name, !isEnabled(item.name)))
}

function resetPolicy(): void {
  if (!hasPolicy.value) return
  emit('change', undefined)
}

watch(statusKey, () => { void loadStatus() }, { immediate: true })
</script>

<style scoped>
.dock-tools {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px;
  box-sizing: border-box;
}
.dock-tools-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.dock-tools-title {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}
.dock-tools-title .fa { color: var(--fontActiveColor); }
.dock-tools-count {
  min-width: 18px;
  padding: 0 5px;
  border-radius: 8px;
  background: var(--menuActiveColor);
  color: var(--fontActiveColor);
  font-size: 10px;
  font-weight: 500;
  text-align: center;
}
.dock-tools-reset {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 7px;
  border: 1px solid var(--borderColor);
  border-radius: 5px;
  background: transparent;
  color: var(--fontColor);
  font-size: 11px;
  cursor: pointer;
}
.dock-tools-reset:hover:not(:disabled) { border-color: var(--fontActiveColor); color: var(--fontActiveColor); }
.dock-tools-reset:disabled { opacity: 0.4; cursor: default; }
.dock-tools-tip {
  flex: 0 0 auto;
  padding: 7px 8px;
  border: 1px solid var(--borderColor);
  border-radius: 6px;
  background: var(--menuActiveColor);
  color: var(--fontColorSecondary, var(--fontColor));
  font-size: 11px;
  line-height: 1.5;
}
.dock-tools-code-note {
  flex: 0 0 auto;
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 7px 8px;
  border-radius: 6px;
  background: var(--menuActiveColor);
  font-size: 11px;
  line-height: 1.5;
}
.dock-tools-code-note .fa { margin-top: 2px; color: var(--fontActiveColor); }
.dock-tools-empty {
  flex: 1 1 auto;
  min-height: 80px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 14px;
  border: 1px dashed var(--borderColor);
  border-radius: 8px;
  color: var(--fontColorSecondary, var(--fontColor));
  font-size: 12px;
  line-height: 1.6;
  text-align: center;
}
.dock-tools-empty > i { font-size: 20px; opacity: 0.55; }
.dock-tools-empty.error { color: var(--colorDanger, var(--fontColor)); }
.dock-tools-retry {
  padding: 3px 10px;
  border: 1px solid var(--borderColor);
  border-radius: 5px;
  background: transparent;
  color: var(--fontColor);
  cursor: pointer;
}
.dock-tools-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.dock-tool-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 8px;
  border: 1px solid var(--borderColor);
  border-radius: 7px;
  background: var(--cardBg, transparent);
}
.dock-tool-row.off { opacity: 0.7; }
.dock-tool-row.unavailable { opacity: 0.58; background: var(--menuActiveColor); }
.dock-tool-main { flex: 1 1 auto; min-width: 0; }
.dock-tool-name-row {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  min-width: 0;
}
.dock-tool-icon { color: var(--fontActiveColor); font-size: 12px; width: 14px; text-align: center; }
.dock-tool-name { font-size: 12px; font-weight: 600; }
.dock-tool-key {
  max-width: 110px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fontColorSecondary, var(--fontColor));
  font-family: Consolas, Menlo, monospace;
  font-size: 10px;
  opacity: 0.75;
}
.dock-tool-badge {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--menuActiveColor);
  color: var(--fontColorSecondary, var(--fontColor));
  font-size: 9px;
  white-space: nowrap;
}
.dock-tool-badge.off { background: transparent; border: 1px solid var(--borderColor); }
.dock-tool-desc {
  margin-top: 3px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  color: var(--fontColorSecondary, var(--fontColor));
  font-size: 10px;
  line-height: 1.45;
}
.dock-tool-switch {
  flex: 0 0 auto;
  width: 30px;
  height: 17px;
  padding: 0;
  border: 1px solid var(--borderColor);
  border-radius: 9px;
  background: var(--menuActiveColor);
  position: relative;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.dock-tool-switch-knob {
  position: absolute;
  top: 1px;
  left: 1px;
  width: 13px;
  height: 13px;
  border-radius: 50%;
  background: var(--fontColorSecondary, #aaa);
  transition: transform 0.15s ease, background 0.15s ease;
}
.dock-tool-switch.on { background: var(--fontActiveColor); border-color: var(--fontActiveColor); }
.dock-tool-switch.on .dock-tool-switch-knob { transform: translateX(13px); background: #fff; }
.dock-tool-switch:disabled { cursor: default; opacity: 0.7; }
</style>
