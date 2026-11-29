/** 子智能体目录（右侧栏「子智能体」标签用；对齐 DSH 的 subagentCatalog 投影） */
export interface SubagentCatalogEntry {
  id: string
  parentId: string
  label: string
  name?: string
  mode: 'local' | 'one-shot' | 'unknown' | 'external'
  /** 是否还能接收后续消息；进程重启后的历史目录为 false */
  resumable: boolean
  /** 仅来自持久化目录、当前进程没有 live 会话 */
  historical?: boolean
  status: 'running' | 'idle' | 'completed' | 'error' | 'cancelled' | 'unknown'
  background?: boolean
  startedAt: number
  updatedAt: number
  durationMs: number
  turn?: number
  promptTokens?: number
  completionTokens?: number
  lastOutput?: string
  children: SubagentCatalogEntry[]
}

export interface SubagentCatalogSnapshot {
  parentId: string
  entries: SubagentCatalogEntry[]
  total: number
  running: number
  /** 读取失败时的错误（有缓存则仍返回缓存） */
  error?: string
}
