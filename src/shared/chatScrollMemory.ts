/**
 * chatScrollMemory.ts — 每个会话的聊天阅读位置（只在当前渲染进程内记忆）
 *
 * 对齐 DSH 的 chatScroll 策略：
 *  - 会话停在底部时保存 null，表示「跟随尾部」；有新增内容或重进模块时重新贴底；
 *  - 用户上滑阅读时保存可见消息锚点，重进模块后按消息锚点还原，而不是滚到顶部或强制拉到底部。
 *
 * 主页切到其它模块会卸载组件（聊天数据由模块级 store 保留，DOM 会重建），
 * 因此位置记忆放在模块级 Map 中，按会话 id 隔离，不写入聊天记录 / localStorage。
 */

export interface ChatScrollPosition {
  /** 作为阅读锚点的消息在 messages 中的下标 */
  anchorIndex: number
  /** 消息时间戳：历史窗口补齐或下标变化时用来重新定位锚点 */
  anchorTimestamp?: number
  /** 消息角色：同一时间戳可能同时有用户与助手消息，用角色区分 */
  anchorRole?: string
  /** 锚点消息顶部相对滚动容器顶部的像素偏移（可为负：消息顶部已滚出视口） */
  anchorTop: number
  /** 无法定位锚点时的原始滚动位置兜底 */
  scrollTop: number
}

const positions = new Map<string, ChatScrollPosition>()

/** 保存阅读位置；传 null 表示正在跟随尾部（对应 DSH 的删除 position） */
export function saveChatScrollPosition(chatId: string, position: ChatScrollPosition | null): void {
  const id = String(chatId || '')
  if (!id) return
  if (position) positions.set(id, position)
  else positions.delete(id)
}

/** 读取阅读位置；null / 未保存都表示没有手动阅读锚点，应跟随尾部 */
export function readChatScrollPosition(chatId: string): ChatScrollPosition | null {
  const id = String(chatId || '')
  return id ? positions.get(id) ?? null : null
}

/** 清除某个会话的阅读位置（例如会话被删除时） */
export function clearChatScrollPosition(chatId: string): void {
  const id = String(chatId || '')
  if (id) positions.delete(id)
}
