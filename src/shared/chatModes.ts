/**
 * 主页输入框可选的对话模式。
 *
 * 这里只放「用户能开关哪些模式」的静态定义；具体默认值存在
 * AIconfig.chatModes（enabled + default），旧存档缺失时回退到 DEFAULT_ENABLED。
 */
export type ChatModeId = 'normal' | 'retrieval' | 'workflow' | 'agent' | 'swarm'

export interface ChatModeDef {
  value: ChatModeId
  labelZh: string
  labelEn: string
  icon: string
}

export const CHAT_MODE_DEFS: ChatModeDef[] = [
  { value: 'normal', labelZh: '普通', labelEn: 'Normal', icon: 'fa-comment-o' },
  { value: 'retrieval', labelZh: '知识库', labelEn: 'Knowledge Base', icon: 'fa-book' },
  { value: 'workflow', labelZh: '工作流', labelEn: 'Workflow', icon: 'fa-stumbleupon' },
  // 唯一「智能体」入口：选中后写入 mode='agent'；是否绑定预设由 config.presetId 决定
  { value: 'agent', labelZh: '智能体', labelEn: 'Agent', icon: 'fa-user-circle' },
  { value: 'swarm', labelZh: '集群', labelEn: 'Swarm', icon: 'fa-users' },
]

/** 默认只开前四个；集群默认关闭 */
export const DEFAULT_ENABLED_CHAT_MODES: ChatModeId[] = ['normal', 'retrieval', 'workflow', 'agent']

export const DEFAULT_CHAT_MODE = 'agent'

/**
 * 旧版模式值归一化：
 * - agent2 = 旧「通用智能体」（未绑定预设），并入 agent；
 * - skill = 已下线的独立技能模式，并入 agent。
 * 旧聊天、旧配置和旧定时任务模板在读入时都走这里。
 */
export function normalizeChatMode(value: unknown): string {
  const mode = String(value ?? '').trim()
  return mode === 'agent2' || mode === 'skill' ? 'agent' : mode
}

export interface ChatModeSettings {
  enabled: ChatModeId[]
  default: string
}

/** 读取并归一化配置（旧存档 / 脏数据都能兜底） */
export function readChatModeSettings(config: any): ChatModeSettings {
  const raw = config?.chatModes && typeof config.chatModes === 'object' ? config.chatModes : {}
  const valid = new Set(CHAT_MODE_DEFS.map((d) => d.value))
  const list: ChatModeId[] = Array.isArray(raw.enabled)
    ? raw.enabled
      .map((v: any) => normalizeChatMode(v))
      .filter((v: string): v is ChatModeId => valid.has(v as ChatModeId))
    : []
  const enabled = list.length ? Array.from(new Set(list)) : [...DEFAULT_ENABLED_CHAT_MODES]
  const wanted = normalizeChatMode(raw.default || DEFAULT_CHAT_MODE)
  const defaultMode = enabled.includes(wanted as ChatModeId)
    ? wanted
    : (enabled.includes('agent') ? 'agent' : enabled[0])
  return { enabled, default: defaultMode }
}
