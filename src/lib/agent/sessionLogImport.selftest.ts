/**
 * sessionLogImport.selftest.ts — 外部会话导入投影（含工具步骤）
 *
 * 锁住三件事：
 * 1. 用户正文后的 `[渠道：微信]` 提示被剥掉；
 * 2. turn 内的 tool/call + tool/result 变成 assistant 消息的 executionUnits；
 * 3. 没有结果的工具调用不会静默消失（保留为失败步骤）。
 */

import { projectSessionEvents, rebuildChatFromEvents, rebuildChatHistoryFromEvents, stripChannelHint } from './sessionLogImport'

export interface SelfTestResult {
  name: string
  ok: boolean
  detail?: string
}

export function runSessionLogImportSelfTest(): SelfTestResult[] {
  const results: SelfTestResult[] = []
  const check = (name: string, fn: () => string | null) => {
    try {
      const problem = fn()
      results.push({ name, ok: !problem, ...(problem ? { detail: problem } : {}) })
    } catch (e) {
      results.push({ name, ok: false, detail: e instanceof Error ? e.message : String(e) })
    }
  }

  check('剥掉用户正文后的渠道提示', () => {
    if (stripChannelHint('你好\n\n[渠道：微信] 你在和微信上的用户对话') !== '你好') return '没剥掉'
    return null
  })

  check('真实顺序 turn/start 在 user/message 之前也不丢回复', () => {
    const messages = projectSessionEvents([
      { seq: 1, ts: 1, type: 'turn/start', turn: 1 },
      { seq: 2, ts: 2, type: 'step/start', turn: 1, step: 1 },
      { seq: 3, ts: 3, type: 'user/message', content: '你好' },
      { seq: 4, ts: 4, type: 'assistant/message', content: '你好呀' },
      { seq: 5, ts: 5, type: 'turn/end', turn: 1 },
    ])
    if (messages.length !== 2) return `消息数不对：${messages.length}`
    if (messages[0].role !== 'user') return '第一条不是用户'
    if (messages[1].role !== 'assistant' || messages[1].content !== '你好呀') return '回复丢了'
    return null
  })

  check('工具调用 + 结果投影进 assistant.executionUnits', () => {
    const messages = projectSessionEvents([
      { seq: 1, ts: 100, type: 'user/message', content: '看看目录\n\n[渠道：微信] ...' },
      { seq: 2, ts: 101, type: 'turn/start', turn: 1 },
      { seq: 3, ts: 102, type: 'step/start', turn: 1, step: 1 },
      { seq: 4, ts: 103, type: 'assistant/chunk', content: '我先看看' },
      { seq: 5, ts: 104, type: 'tool/call', callId: 'c1', name: 'list_dir', args: { path: 'D:\\x' }, step: 1 },
      { seq: 6, ts: 105, type: 'tool/result', callId: 'c1', name: 'list_dir', ok: true, value: { entries: [{ name: 'a' }] } },
      { seq: 7, ts: 106, type: 'assistant/message', content: '目录里有一个 a' },
      { seq: 8, ts: 107, type: 'turn/end', turn: 1, reason: 'completed' },
    ])
    if (messages.length !== 2) return `消息数不对：${messages.length}`
    if (messages[0].role !== 'user' || messages[0].content !== '看看目录') return '用户消息不对'
    const assistant = messages[1]
    if (assistant.role !== 'assistant' || !assistant.content.includes('目录里有一个')) return '正文不对'
    if (!(Number(assistant.executionTime) > 0)) return '缺 executionTime（首页不会折叠步骤）'
    const unit = assistant.executionUnits?.[0]
    if (!unit) return '没有工具步骤'
    if (unit.description !== 'list_dir') return `工具名不对：${unit.description}`
    if (unit.status !== 'success') return `状态不对：${unit.status}`
    if ((unit.args as any)?.path !== 'D:\\x') return '参数没保留'
    return null
  })

  check('没有结果的工具调用保留为失败步骤', () => {
    const messages = projectSessionEvents([
      { seq: 1, ts: 1, type: 'user/message', content: 'hi' },
      { seq: 2, ts: 2, type: 'turn/start', turn: 1 },
      { seq: 3, ts: 3, type: 'tool/call', callId: 'c1', name: 'list_dir', args: {} },
      { seq: 4, ts: 4, type: 'turn/end', turn: 1 },
    ])
    const unit = messages.find((m) => m.role === 'assistant')?.executionUnits?.[0]
    if (!unit) return '失败步骤丢了'
    if (unit.status !== 'error') return `状态不对：${unit.status}`
    return null
  })

  check('思考事件进入 reasoning', () => {
    const messages = projectSessionEvents([
      { seq: 1, ts: 1, type: 'user/message', content: 'hi' },
      { seq: 2, ts: 2, type: 'turn/start', turn: 1 },
      { seq: 3, ts: 3, type: 'assistant/reasoning', content: '想一想' },
      { seq: 4, ts: 4, type: 'assistant/message', content: '答案' },
      { seq: 5, ts: 5, type: 'turn/end', turn: 1 },
    ])
    const assistant = messages.find((m) => m.role === 'assistant')
    if (!assistant) return '没有 assistant'
    if (assistant.reasoning !== '想一想') return `reasoning 不对：${assistant.reasoning}`
    if (assistant.content !== '答案') return '正文不对'
    return null
  })

  check('assistant/message 自带的 reasoning 字段也进入思考内容', () => {
    const messages = projectSessionEvents([
      { seq: 1, ts: 1, type: 'user/message', content: 'hi' },
      { seq: 2, ts: 2, type: 'turn/start', turn: 1 },
      { seq: 3, ts: 3, type: 'assistant/message', content: '答案', reasoning: '字段里的思考' },
      { seq: 4, ts: 4, type: 'turn/end', turn: 1 },
    ])
    const assistant = messages.find((m) => m.role === 'assistant')
    if (assistant?.reasoning !== '字段里的思考') return `reasoning 不对：${assistant?.reasoning}`
    return null
  })

  check('重建：保留被后续 seed 快照删掉的历史轮次，不产生重复的 seed 消息', () => {
    const events = [
      { seq: 1, ts: 100, sessionId: 's1', type: 'session/start', systemPrompt: 'S' },
      { seq: 2, ts: 101, sessionId: 's1', type: 'turn/start', turn: 1 },
      { seq: 3, ts: 102, sessionId: 's1', type: 'step/start', turn: 1, step: 1 },
      { seq: 4, ts: 103, sessionId: 's1', type: 'user/message', content: '第一问' },
      { seq: 5, ts: 104, sessionId: 's1', type: 'tool/call', callId: 'c1', name: 'read_file', args: { path: 'a' } },
      { seq: 6, ts: 105, sessionId: 's1', type: 'tool/result', callId: 'c1', name: 'read_file', ok: true, value: '内容' },
      { seq: 7, ts: 106, sessionId: 's1', type: 'assistant/message', content: '第一答 [[visualize:viz-1]]', reasoning: '第一段思考' },
      { seq: 8, ts: 107, sessionId: 's1', type: 'turn/end', turn: 1, reason: 'completed' },
      { seq: 9, ts: 110, sessionId: 's1', type: 'turn/start', turn: 2 },
      { seq: 10, ts: 111, sessionId: 's1', type: 'step/start', turn: 2, step: 2 },
      { seq: 11, ts: 112, sessionId: 's1', type: 'user/message', content: '第二问' },
      { seq: 12, ts: 113, sessionId: 's1', type: 'assistant/message', content: '第二答' },
      { seq: 13, ts: 114, sessionId: 's1', type: 'turn/end', turn: 2, reason: 'completed' },
      // 第二次会话的 seed 是「删除第二问/第二答之后」的聊天快照，缺少历史；重建仍应恢复它们。
      { seq: 14, ts: 200, sessionId: 's2', type: 'session/start', systemPrompt: 'S' },
      { seq: 15, ts: 201, sessionId: 's2', type: 'user/message', source: 'seed', content: '第一问' },
      { seq: 16, ts: 202, sessionId: 's2', type: 'assistant/message', source: 'seed', content: '第一答 [[visualize:viz-1]]' },
      { seq: 17, ts: 203, sessionId: 's2', type: 'turn/start', turn: 1 },
      { seq: 18, ts: 204, sessionId: 's2', type: 'step/start', turn: 1, step: 1 },
      { seq: 19, ts: 205, sessionId: 's2', type: 'user/message', content: '第三问' },
      { seq: 20, ts: 206, sessionId: 's2', type: 'user/message', source: 'time-context', content: 'Time sampled while preparing turn 1', synthetic: true },
      { seq: 21, ts: 207, sessionId: 's2', type: 'user/message', source: 'goal', content: '内部目标提示' },
      { seq: 22, ts: 208, sessionId: 's2', type: 'user/message', source: 'inject', content: '<injected_context>内部注入</injected_context>' },
      { seq: 23, ts: 209, sessionId: 's2', type: 'assistant/message', content: '第三答', reasoning: '第三段思考' },
      { seq: 24, ts: 210, sessionId: 's2', type: 'turn/end', turn: 1, reason: 'completed' },
      { seq: 25, ts: 150, sessionId: 's1', type: 'visualization/write', id: 'viz-1', title: '图一', mode: 'default', revision: 1, chunk: '<div>chart</div>', done: true, turn: 1 },
    ]
    const messages = rebuildChatFromEvents(events)
    const roles = messages.map((m) => m.role).join(',')
    if (roles !== 'user,assistant,user,assistant,user,assistant') return `消息序列不对：${roles}`
    const contents = messages.map((m) => m.content)
    if (contents.join('|') !== '第一问|第一答 [[visualize:viz-1]]|第二问|第二答|第三问|第三答') {
      return `消息内容不对：${contents.join('|')}`
    }
    if (contents.some((text) => text.includes('内部目标提示') || text.includes('内部注入') || text.startsWith('Time sampled'))) {
      return '内部用户消息泄露到了重建结果'
    }
    if (contents.filter((text) => text.includes('第一答')).length !== 1) return 'seed 快照产生了重复消息'
    const firstAssistant = messages[1]
    if (!firstAssistant.executionUnits?.length) return '历史工具步骤丢失'
    if (firstAssistant.executionUnits[0].description !== 'read_file') return '工具步骤名不对'
    if (!String(firstAssistant.reasoning || '').includes('第一段思考')) return '历史思考丢失'
    if (firstAssistant.visualizations?.[0]?.id !== 'viz-1') return '可视化元数据没有挂回消息'
    if (firstAssistant.agentViewId !== 's1') return 'agentViewId 没写回'
    const lastAssistant = messages[5]
    if (lastAssistant.agentViewId !== 's2' || !String(lastAssistant.reasoning || '').includes('第三段思考')) return '新会话消息字段不对'
    return null
  })

  check('重建：首个会话的 seed 历史（含助手消息）也会被保留', () => {
    const messages = rebuildChatFromEvents([
      { seq: 1, ts: 1, sessionId: 's', type: 'session/start' },
      { seq: 2, ts: 2, sessionId: 's', type: 'user/message', source: 'seed', content: '旧问题' },
      { seq: 3, ts: 3, sessionId: 's', type: 'assistant/message', source: 'seed', content: '旧回答' },
      { seq: 4, ts: 4, sessionId: 's', type: 'turn/start', turn: 1 },
      { seq: 5, ts: 5, sessionId: 's', type: 'user/message', content: '新问题' },
      { seq: 6, ts: 6, sessionId: 's', type: 'assistant/message', content: '新回答' },
      { seq: 7, ts: 7, sessionId: 's', type: 'turn/end', turn: 1 },
    ])
    const got = messages.map((m) => `${m.role}:${m.content}`).join('|')
    if (got !== 'user:旧问题|assistant:旧回答|user:新问题|assistant:新回答') return `结果不对：${got}`
    if (messages.some((m) => m.isExecuting || m.streaming)) return '重建消息不应带运行态'
    return null
  })

  check('重建（聊天日志）：恢复已删除消息的最终内容，且与新消息按原顺序并存', () => {
    const events = [
      { t: 'meta', seq: 1, chat: { id: 'c', messages: [] } },
      { t: 'msg', op: 'append', m: { role: 'user', content: '第一问', timestamp: 1 }, seq: 2 },
      { t: 'msg', op: 'append', m: { role: 'assistant', content: '', timestamp: 1, isExecuting: true, streaming: true, executionUnits: [] }, seq: 3 },
      { t: 'msg', op: 'replace', i: 1, m: { role: 'assistant', content: '第一答 [[visualize:viz-ui]]', timestamp: 1, executionUnits: [{ id: 'u1', description: 'x', status: 'success' }] }, seq: 4 },
      { t: 'msg', op: 'append', m: { role: 'user', content: '第二问', timestamp: 2 }, seq: 5 },
      { t: 'msg', op: 'append', m: { role: 'assistant', content: '第二答', timestamp: 2, isExecuting: true, executionUnits: [{ id: 'u2', description: 'y', status: 'running' }] }, seq: 6 },
      { t: 'msg', op: 'delete', i: 3, seq: 7 },
      { t: 'msg', op: 'delete', i: 2, seq: 8 },
      { t: 'msg', op: 'append', m: { role: 'user', content: '第二问', timestamp: 3 }, seq: 9 },
      { t: 'msg', op: 'append', m: { role: 'assistant', content: '第二答（重试）', timestamp: 3 }, seq: 10 },
      { seq: 11, sessionId: 's', type: 'visualization/write', id: 'viz-ui', title: '图', mode: 'default', revision: 1, chunk: '<div>x</div>', done: true, updatedSeq: 1 },
    ]
    const result = rebuildChatHistoryFromEvents(events, { zh: true })
    if (result.source !== 'chat-events') return `来源不对：${result.source}`
    if (result.restored !== 2) return `恢复数量不对：${result.restored}`
    const got = result.messages.map((m) => `${m.role}:${m.content}`).join('|')
    if (got !== 'user:第一问|assistant:第一答 [[visualize:viz-ui]]|user:第二问|assistant:第二答|user:第二问|assistant:第二答（重试）') {
      return `重建结果不对：${got}`
    }
    const deletedAssistant = result.messages[3]
    if (deletedAssistant.isExecuting || deletedAssistant.streaming) return '删除前仍在执行的标记没有清理'
    if (deletedAssistant.executionUnits?.[0]?.status !== 'error') return '运行中的步骤没有收口为失败'
    if (deletedAssistant.executionUnits?.[0]?.error !== '任务已中断') return `中断提示不对：${deletedAssistant.executionUnits?.[0]?.error}`
    if (result.messages[1].executionUnits?.[0]?.description !== 'x') return '当前消息的工具步骤丢了'
    if (result.messages[1].visualizations?.[0]?.id !== 'viz-ui') return '聊天日志重建没有挂回可视化元数据'
    if ((result.messages[1].visualizations?.[0] as any)?.html !== undefined) return '可视化元数据不应带 HTML 本体'
    return null
  })

  check('重建：没有聊天事件日志时回退到 agent 事件（seed 历史）', () => {
    const result = rebuildChatHistoryFromEvents([
      { seq: 1, ts: 1, sessionId: 's', type: 'session/start' },
      { seq: 2, ts: 2, sessionId: 's', type: 'user/message', source: 'seed', content: '旧问题' },
      { seq: 3, ts: 3, sessionId: 's', type: 'assistant/message', source: 'seed', content: '旧回答' },
      { seq: 4, ts: 4, sessionId: 's', type: 'turn/start', turn: 1 },
      { seq: 5, ts: 5, sessionId: 's', type: 'user/message', content: '新问题' },
      { seq: 6, ts: 6, sessionId: 's', type: 'assistant/message', content: '新回答' },
      { seq: 7, ts: 7, sessionId: 's', type: 'turn/end', turn: 1 },
    ], { zh: false })
    if (result.source !== 'agent-events') return `来源不对：${result.source}`
    const got = result.messages.map((m) => `${m.role}:${m.content}`).join('|')
    if (got !== 'user:旧问题|assistant:旧回答|user:新问题|assistant:新回答') return `回退结果不对：${got}`
    if (result.restored !== 0) return 'agent 回退不应报告删除恢复数量'
    return null
  })

  return results
}
