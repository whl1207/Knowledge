/**
 * session-log.ts — 会话事件类型（事件溯源日志的共享词汇表）
 *
 * 借鉴 DeepSeek-Harness 的会话日志设计（docs/subsystems/session.md）：
 * - 会话日志是**只追加**（append-only）的事件流，是会话的**单一事实源**；
 * - 原则：**"模型可见即已记录"（Model-visible means logged）**——凡是发给
 *   模型的内容都必须能从日志重建，因此新增模型可见输入就必须新增事件；
 * - fork / 恢复 / transcript / 遥测 / UI 渲染都应从事件流派生，而不是
 *   维护第二份"消息状态"。
 *
 * 本文件只声明类型（主进程与渲染进程共用），实现见
 * `electron/main/session-log.ts`。
 */

import type { AgentGoal, RunReport, TodoItem } from '@/types/agent'
import type { VisualizationWritePayload } from '@/shared/visualization'

// ---------------------------------------------------------------------------
// 事件目录
// ---------------------------------------------------------------------------

/** 会话事件类型目录：新增事件类型必须同时扩展 `SessionEventMap` */
export type SessionEventType =
  | 'session/start' // 会话创建（携带 provider/model 等元数据）
  | 'session/end' // 会话结束（completed / error / aborted / disposed）
  | 'llm/retry' // LLM 请求重试（仅审计 / UI，不参与 deriveMessages）
  | 'turn/start' // 轮次开始（turn = 零个或多个 step）
  | 'turn/end' // 轮次结束
  | 'step/start' // 步骤开始（step = 一次模型请求 + 它调用的工具）
  | 'step/end' // 步骤结束
  | 'user/message' // 用户消息（模型可见）
  | 'assistant/chunk' // 助手流式增量（仅 UI 保真，不参与 deriveMessages）
  | 'assistant/message' // 助手完整消息（模型可见）
  | 'tool/call' // 模型发起的工具调用（模型可见）
  | 'tool/result' // 工具执行结果（模型可见）
  | 'tools/change' // 模型可见工具集变化（按 step 冻结；能力包 / 插件 / 临时掩码 / 条件提供方）
  | 'deliverables/presented' // present 声明的交付文件（本轮结束后展示卡片）
  | 'visualization/write' // 聊天内 HTML 可视化：整份 HTML 按 revision/分块追加写入日志
  | 'assistant/search-status' // 服务端联网搜索状态（deepseek-responses web_search_call，仅 UI 保真）
  | 'context/compaction' // 上下文压缩（旧轮次摘要；deriveMessages 据此替换被覆盖区间）
  | 'image/offload' // 图片卸载（较早图片改为只读路径文本；deriveMessages 据此不再发送该图片）
  | 'agent/status' // agent 生命周期状态（idle/running/stopping/disposed）
  | 'plan/write' // 执行计划整值写入（update_plan / exit_plan_mode；最后一条胜出）
  | 'goal/write' // 会话目标整值写入（create_goal / update_goal；最后一条胜出，null = 清除）
  | 'todo/write' // 待办清单整值写入（update_todo；最后一条胜出）
  | 'report/write' // 运行状态整值写入（report_run；最后一条胜出，null = 清除）
  | 'plan/review' // 计划评审开启（exit_plan_mode 提交，等待用户裁决）
  | 'plan/review-result' // 计划评审裁决（批准 / 继续完善 / 关闭 / 取消）
  // 普通聊天（chat:<id>）：同一份 SessionEvent 日志承载 UI 聊天投影
  | 'chat/start' // 聊天初始快照（meta + 首屏 messages）
  | 'chat/update' // 聊天 meta 补丁（标题 / 模型 / dock / 状态等）
  | 'chat/message' // 聊天消息增量：append / replace / delete

/** 每个事件的载荷 */
export interface SessionEventMap {
  'session/start': {
    provider?: string
    model?: string
    systemPrompt?: string // 模型可见的 system prompt（"模型可见即已记录"）
    /**
     * 会话配置签名（provider/model/systemPrompt/tools 等）。
     * 跨轮复用时用它判断旧历史是否还能在同一条模型请求面上继续；
     * 旧日志没有该字段 → 只按 provider/model 宽松比较。
     */
    signature?: string
    createdAt: number
  }
  'session/end': {
    status: 'completed' | 'error' | 'aborted' | 'disposed'
    error?: string
  }
  'llm/retry': {
    attempt: number
    /** 失败分类：rate_limit / server / timeout / transport / empty_response … */
    code: string
    /** 本次等待（毫秒） */
    delayMs: number
    provider?: string
    error?: string
  }
  'turn/start': { turn: number }
'turn/end': { turn: number; reason: 'completed' | 'cancelled' | 'error' | 'max-tokens' }
  'step/start': { turn: number; step: number }
  'step/end': { turn: number; step: number; toolCalls: number; finishReason?: string }
  'user/message': {
    content: string
    source?: string
    /**
     * 不是真实用户输入（如时间读数）：参与模型上下文与预算，
     * 但不计入「真实用户轮次」与附图序号（否则会打乱附图挂回与压缩的轮次口径）。
     */
    synthetic?: boolean
    /**
     * 附图数量（只记数量，不落 base64）：图片本体存在 AgentSession 内存里，
     * 请求时按「第几条 user 消息带图」挂回去。写日志只为回放/审计能看到「这条带了图」。
     */
    images?: number
  }
  'assistant/chunk': { content: string }
  'assistant/message': {
    content: string
    toolCalls?: Array<{ id: string; name: string; arguments: any }>
    reasoning?: string
  }
  'tool/call': { callId: string; name: string; args: any; step?: number; /** 参数无法解析时：原文长度（便于诊断截断/畸形） */ argsRawLen?: number; /** 工具真实执行起点（ms） */ startedAt?: number }
  'tool/result': {
    callId: string
    name: string
    ok: boolean
    /** 结构化错误码（TOOL_TIMEOUT / ABORTED / INVALID_ARGS …；成功时为空） */
    code?: string
    /** 是否值得模型原样重试（超时 / 上游抖动） */
    retryable?: boolean
    /** 工具返回的**原文**（唯一事实源：UI / 审计 / 回放都读它） */
    value?: any
    error?: string
    /** UI 专用差异预览（不进模型上下文：deriveMessages 只序列化 value） */
    preview?: any
    /** 工具真实执行起点 / 终点 / 耗时（只算工具，不含模型生成与排队） */
    startedAt?: number
    endedAt?: number
    durationMs?: number
    /**
     * 模型可见的那一份文本（复刻 DSH 的 tool-result pruner）。
     * 只有当原文超出预算、中段被掐掉时才存在：
     * `deriveEntries` 优先用它，因此**超预算结果的模型上下文是裁剪版，落盘原文不变**。
     * 它是 `value + error` 的纯函数（`@/shared/toolResultBudget` 的 `boundToolResult`），
     * 确定性可重算，所以不需要为了"可重建"而放弃裁剪。
     */
    modelValue?: string
    /** `modelValue` 相对原文丢弃的码点数（审计 / UI 展示；与 modelValue 同生共死） */
    omittedChars?: number
    /**
     * 完整原文落盘的绝对路径（复刻 DSH 的 spill-policy）。
     * 只有原文超过 `TOOL_RESULT_SPILL_THRESHOLD_CHARS` 时才存在：
     * 此时 `modelValue` 是"头 + 尾 + 定位提示"，模型可用 `read_file` 打开该路径回读全文。
     * 落在系统临时目录（缓存语义），文件可能被系统清理——此时 read_file 会给出明确的
     * "文件不存在"，模型重跑一次工具即可，不影响正确性。
     */
    spillPath?: string
    /**
     * 本条结果对应的 `tool/call` 事件的 seq（复刻 DSH 的 `sourceEventSeqs`）。
     *
     * 为什么需要它：按 `callId` 做"最后一条结果胜出"的关联在单次执行下没问题，
     * 但一旦同一个 `callId` 被写两次（崩溃后补写结果、将来并行执行时的重放），
     * 谁对应哪次调用就说不清了。显式引用把关联从"位置推断"变成"事实引用"，
     * 也为重放/幂等留出空间。旧日志没有这个字段，`deriveEntries` 会退回落到 callId 关联。
     */
    sourceEventSeqs?: number[]
    /**
     * 工具返回的图片附件（模型可见）。
     *
     * 只落盘路径与尺寸，不落 base64（JSONL 会被截图撑爆）；`deriveEntries` 读取时
     * 从文件还原成 data URL，并合成一条紧随工具结果之后的图片 user 消息。
     * 文件可能被系统清理：读不到时该图片静默跳过，不影响会话重建。
     */
    images?: Array<{ mime: string; path: string; width?: number; height?: number }>
  }
  'tools/change': {
    /** 本 turn 实际生效的模型可见工具名（PTC 下只有 run_code） */
    tools: string[]
    /** 相对上一个 turn 新增 / 移除的工具 */
    added: string[]
    removed: string[]
    turn: number
    /** 触发变化的 step（新日志才有；旧日志缺省） */
    step?: number
    /** native / code（PTC）；旧日志没有 */
    presentation?: string
    /** 触发原因：会话恢复后的首次记录 initial / turn 首步 turn-start / 同 turn 后续步 step-start */
    reason?: string
  }
  'deliverables/presented': {
    /** 声明所属 turn */
    turn: number
    /** 发起 present 的 callId */
    callId: string
    /** 交付文件（只记录路径与说明，不复制内容） */
    files: Array<{ path: string; description?: string }>
  }
  /**
   * 聊天内 HTML 可视化（日志存储，替代 Codex 的独立 HTML 文件）。
   *
   * 同一 (sessionId, id)：
   * - revision 递增 = 整份替换；
   * - 同 revision 多次 = 追加 chunk（前端按 seq 顺序拼接）；
   * - done=false 表示模型还在分段生成，done=true 才进入 iframe 渲染。
   */
  'visualization/write': VisualizationWritePayload
  'assistant/search-status': {
    status: string
    query?: string
    results?: Array<{ title?: string; url?: string }>
    action?: any
  }
  /**
   * 上下文压缩：把 [fromSeq, toSeq] 事件区间内的模型可见消息替换为一条结构化摘要。
   * 事件本身追加在区间之后（压缩那一刻写入），deriveMessages 会把它搬回区间起点，
   * 从而得到「system → 摘要 → 最近若干轮原文」的历史。
   */
  'context/compaction': {
    fromSeq: number
    toSeq: number
    summary: string
    /** 被摘要替换掉的那一段消息压缩前的估算 token（不是整次请求） */
    tokensBefore: number
    /** 摘要本身的估算 token（不是压缩后的整次请求） */
    tokensAfter: number
    /** 压缩前整次请求的估算 token（历史 + 工具 schema；与 requestTokensAfter 同口径） */
    requestTokensBefore?: number
    /** 压缩后整次请求的估算 token（摘要 + 保留的近期尾部 + 工具 schema） */
    requestTokensAfter?: number
    /** 被替换掉的消息条数 */
    droppedMessages: number
/** 触发方式：主动阈值 / 溢出重试 / 输出上限因上下文被调低后截断的压缩重试 / 用户手动 */
kind: 'auto' | 'overflow-retry' | 'max-tokens-lowered' | 'manual'
    /** 生成摘要的模型（审计用） */
    model?: string
  }
  /**
   * 图片卸载（对齐 DSH compaction-image-offload）：把较早的图片永久替换为路径引用，
   * 后续请求 / 恢复 / 回放都不再发送该图片。以持久文件路径为键（同一路径只卸载一次）。
   */
  'image/offload': {
    path: string
    mime?: string
    reason?: string
  }
  'agent/status': { status: string }
  /**
   * 执行计划写入（整值替换，最后一条胜出）。`plan=null` = 清除计划。
   * 单一写入口：`AgentImpl.setPlan()`（update_plan / exit_plan_mode 工具都经过它）。
   */
  'plan/write': { plan: string | null }
  'goal/write': { goal: AgentGoal | null }
  /**
   * 待办清单写入（整值替换，最后一条胜出）。`todos=[]` = 清单已清空。
   * 单一写入口：`AgentImpl.setTodos()`（update_todo 工具）。
   */
  'todo/write': { todos: TodoItem[] }
  /**
   * 运行状态上报（整值替换，最后一条胜出）。`report=null` = 清除。
   * 单一写入口：`AgentImpl.setRunReport()`（report_run 工具）。
   *
   * 参照 dsh-superagent-prototype 的结构化 Report：面板只按 `state` 派生条目，
   * 不从自由文本推断"在等人"。落盘的意义与会话恢复同 `plan/write`。
   */
  'report/write': { report: RunReport | null }
  /**
   * 计划评审开启（exit_plan_mode 提交）。落盘的意义：进程重启后「待评审」仍然是
   * 日志折叠出来的事实（`pendingReview`），界面据此恢复那条未完成的决策，
   * 而不是当成"从没提过评审"。
   */
  'plan/review': { reviewId: string; plan: string }
  /**
   * 计划评审裁决。`verdict`：approve（批准）/ keep（继续完善）/ dismiss（用户接手）/
   * cancelled（turn 被取消或会话销毁时收口）。`feedback` 仅 keep 时有。
   */
  'plan/review-result': { reviewId: string; verdict: string; feedback?: string }
  /** 普通聊天初始快照：只用于 UI 聊天投影，不参与模型 deriveMessages */
  'chat/start': { chat: any }
  /** 普通聊天 meta 补丁（不含 messages） */
  'chat/update': { patch: any }
  /** 普通聊天消息增量 */
  'chat/message': {
    op: 'append' | 'replace' | 'delete'
    index?: number
    message?: any
  }
}

/** 事件基础字段：顺序号 + 时间戳 + 归属会话 */
export interface SessionEventBase {
  seq: number
  ts: number
  sessionId: string
}

/** 完整会话事件（按 type 收窄的派生联合） */
export type SessionEvent = {
  [K in SessionEventType]: SessionEventBase & { type: K } & SessionEventMap[K]
}[SessionEventType]

/** 事件类型 → 载荷的查表（供校验/收窄使用） */
export type SessionEventPayload<K extends SessionEventType> = SessionEventMap[K]

// ---------------------------------------------------------------------------
// 派生视图
// ---------------------------------------------------------------------------

/** 从事件日志派生出的模型历史消息（对齐 DSH deriveMessages()） */
export interface DerivedMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  /** assistant 思考内容（Qwen3 / DeepSeek 等推理通道）；按路由能力决定是否回放，不进普通正文 */
  reasoning?: string
  /** assistant 消息携带的工具调用（OpenAI 格式） */
  toolCalls?: Array<{ id: string; name: string; arguments: any }>
  /** tool 消息对应的调用 id */
  toolCallId?: string
  /** tool 消息的工具名 */
  name?: string
  /** 该消息由上下文压缩摘要合成（不是真实用户输入：不计入轮次/附图序号） */
  compacted?: boolean
  /**
   * 由工具结果合成的图片消息（role='user'，synthetic=true）：
   * 不是真实用户输入，不计入轮次/附图序号，但图片本身参与模型上下文与预算。
   */
  synthetic?: boolean
  /** 图片附件（data URL 数组；仅 user 消息使用，ai-core 会转成各 provider 的图片块） */
  images?: string[]
  /** 工具图片的持久文件引用（仅 synthetic user 消息使用；用于图片卸载时记录路径） */
  imageRefs?: Array<{ path: string; mime: string }>
}

/** 派生消息 + 它来源于哪条事件（供上下文压缩确定事件区间） */
export interface DerivedEntry {
  /** 来源事件 seq；压缩摘要合成为虚拟值（区间起点之前的半整数） */
  seq: number
  msg: DerivedMessage
}

// ---------------------------------------------------------------------------
// 运行时不变量的断言结果
// ---------------------------------------------------------------------------

/** 会话日志完整性校验结果 */
export interface SessionLogIntegrity {
  ok: boolean
  /** 当前日志长度 */
  seq: number
  /** 不变量违规说明（ok 为 false 时有值） */
  violation?: string
}
