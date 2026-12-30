/**
 * rendererAgent.policy.selftest.ts — 渲染层 Agent 的临时工具掩码 / 按 step 冻结集成自测
 *
 * 用脚本化的 sendChat（不发真实网络请求）跑完整 step 循环，验证：
 * - 聊天级掩码在模型请求里收窄工具 schema，且不能扩大基础集；
 * - 一个 step 进行中更新掩码不影响本 step 的冻结集合，下一 step 才生效；
 * - 清除掩码后下一步恢复；
 * - 状态接口返回未应用临时掩码的基础集（便于 UI 本地预览开关）。
 */

import { createRendererAgentTransport } from './rendererAgent'

export interface RendererToolPolicyCase {
  name: string
  ok: boolean
  detail?: string
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export async function runRendererToolPolicySelfTest(): Promise<RendererToolPolicyCase[]> {
  const cases: RendererToolPolicyCase[] = []
  const add = (name: string, ok: boolean, detail = '') => cases.push({ name, ok, detail })
  const sent: string[][] = []
  const toolResults: Array<{ name: string; ok: boolean; error?: string }> = []
  let transport: ReturnType<typeof createRendererAgentTransport> | null = null
  let currentId = ''
  let stepNo = 0
  let freezeToolCallEnabled = false

  transport = createRendererAgentTransport({
    sendChat: async (_provider: any, _config: any, _llm: any, _messages: any, callbacks: any) => {
      stepNo++
      sent.push((callbacks.tools || []).map((t: any) => String(t?.function?.name || '')))
      if (freezeToolCallEnabled && stepNo === 1) {
        // 在第一步响应过程中改掩码：本 step 冻结集合不应受影响，下一 step 才隐藏 read_file。
        await transport!.setToolPolicy(currentId, { deny: ['read_file'] })
        callbacks.onToolCalls?.([{ id: 'call-1', name: 'read_file', arguments: '{}' }])
      }
      callbacks.onComplete?.('done', { finish_reason: 'stop', prompt_tokens: 1, completion_tokens: 1 })
    },
  })
  transport.onEvent((ev: any) => {
    if (ev.type === 'tool/result') toolResults.push({ name: String(ev.payload?.name || ''), ok: !!ev.payload?.ok, ...(ev.payload?.error ? { error: String(ev.payload.error) } : {}) })
  })
  const waitIdle = async (turn: number): Promise<boolean> => {
    for (let i = 0; i < 300; i++) {
      const st = await transport!.state(currentId)
      if (st.turn >= turn && st.status === 'idle') return true
      await sleep(5)
    }
    return false
  }

  const baseStatus = await transport.toolStatus({
    options: { tools: ['read_file', 'write_file', 'web_search'], toolsPresentation: 'native' },
  })
  add('状态：未创建会话时按基础白名单返回', baseStatus.tools.length === 3
    && baseStatus.tools.every((t) => t.available), JSON.stringify(baseStatus.tools.map((t) => t.name)))
  add('状态：基础集之外的 run_code 不会出现在渲染层', !baseStatus.tools.some((t) => t.name === 'run_code'))

  const created = await transport.create({
    provider: 'openai', config: {}, llmConfig: {}, systemPrompt: 'test',
    tools: ['read_file', 'write_file', 'web_search'],
  })
  currentId = created.id
  await transport.setToolPolicy(created.id, { deny: ['read_file'] })
  await transport.send(created.id, 'hello')
  add('策略：首个请求前隐藏被 deny 的工具', await waitIdle(1)
    && sent.length === 1 && !sent[0].includes('read_file')
    && sent[0].includes('write_file') && sent[0].includes('web_search'), JSON.stringify(sent))
  add('策略：不能从基础集外加入工具', sent.length === 1 && !sent[0].includes('run_code') && sent[0].length === 2)

  const liveStatus = await transport.toolStatus({ agentId: created.id })
  add('状态：活跃 Agent 返回未应用临时掩码的基础集', liveStatus.tools.some((t) => t.name === 'read_file' && t.available))

  await transport.setToolPolicy(created.id, null)
  await transport.send(created.id, 'again')
  add('清除：清空掩码后下一轮恢复基础工具', await waitIdle(2)
    && sent.length === 2 && sent[1].includes('read_file')
    && sent[1].includes('write_file') && sent[1].includes('web_search'), JSON.stringify(sent))

  // 再建一个会话测「step 中改掩码」：第一 step 仍包含 read_file，执行也按冻结集合放行，第二 step 才隐藏。
  sent.length = 0
  toolResults.length = 0
  stepNo = 0
  freezeToolCallEnabled = true
  const created2 = await transport.create({
    provider: 'openai', config: {}, llmConfig: {}, systemPrompt: 'test',
    tools: ['read_file', 'write_file'],
  })
  currentId = created2.id
  await transport.send(created2.id, 'step freeze')
  const finished = await waitIdle(1)
  add('冻结：step 中改掩码不改变本 step，下一 step 才隐藏', finished
    && sent.length === 2 && sent[0].includes('read_file')
    && !sent[1].includes('read_file') && sent[1].includes('write_file'), JSON.stringify(sent))
  add('冻结：本 step 内的 read_file 调用仍按冻结集合放行执行', toolResults.length === 1
    && !String(toolResults[0]?.error || '').includes('不在本 step 冻结的工具集中'), JSON.stringify(toolResults))

  await transport.setToolPolicy(created2.id, { deny: ['write_file'] })
  await transport.send(created2.id, 'third')
  await waitIdle(2)
  const last = sent[sent.length - 1] || []
  add('策略：后续按新掩码隐藏 write_file', last.includes('read_file') && !last.includes('write_file'), JSON.stringify(last))

  await transport.dispose(created.id)
  await transport.dispose(created2.id)
  return cases
}

/** 打印自测结果并返回是否全通过 */
export async function logRendererToolPolicySelfTest(): Promise<boolean> {
  const cases = await runRendererToolPolicySelfTest()
  for (const c of cases) {
    if (!c.ok) console.error(`  ✗ ${c.name}${c.detail ? ` — ${c.detail}` : ''}`)
  }
  const passed = cases.filter((c) => c.ok).length
  console.log(`rendererToolPolicy: ${passed}/${cases.length} 通过`)
  return passed === cases.length
}
