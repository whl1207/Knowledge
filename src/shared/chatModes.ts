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
  // 内部 agent2 = 通用智能体；下拉统一显示「智能体」
  { value: 'agent', labelZh: '智能体', labelEn: 'Agent', icon: 'fa-user-circle' },
  { value: 'swarm', labelZh: '集群', labelEn: 'Swarm', icon: 'fa-users' },
]

/** 默认只开前四个；集群默认关闭 */
export const DEFAULT_ENABLED_CHAT_MODES: ChatModeId[] = ['normal', 'retrieval', 'workflow', 'agent']

export const DEFAULT_CHAT_MODE = 'agent2'

export interface ChatModeSettings {
  enabled: ChatModeId[]
  default: string
}

/** 读取并归一化配置（旧存档 / 脏数据都能兜底） */
export function readChatModeSettings(config: any): ChatModeSettings {
  const raw = config?.chatModes && typeof config.chatModes === 'object' ? config.chatModes : {}
  const valid = new Set(CHAT_MODE_DEFS.map((d) => d.value))
  const list: ChatModeId[] = Array.isArray(raw.enabled)
    ? raw.enabled.map((v: any) => String(v)).filter((v: string): v is ChatModeId => valid.has(v as ChatModeId))
    : []
  const enabled = list.length ? Array.from(new Set(list)) : [...DEFAULT_ENABLED_CHAT_MODES]
  const wanted = String(raw.default || DEFAULT_CHAT_MODE)
  const defaultMode = enabled.includes((wanted === 'agent2' ? 'agent' : wanted) as ChatModeId)
    ? wanted
    : (enabled.includes('agent') ? 'agent2' : enabled[0])
  return { enabled, default: defaultMode }
}

/** UI 值（agent / swarm …）→ 聊天存档里的 mode（agent2 / …） */
export function chatModeToStored(value: string): string {
  return value === 'agent' ? 'agent2' : value
}
