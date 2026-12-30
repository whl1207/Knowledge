/**
 * toolPolicy.selftest.ts — 临时工具掩码 / 条件工具提供方纯逻辑自测
 *
 * 覆盖：归一化、allow/deny 交集与顺序、聊天开关往返、只缩小不扩大、
 * 以及 AgentToolProviderRegistry 的条件投影 / 失败关闭 / disposer。
 */

import {
  applyToolPolicies,
  applyToolPolicy,
  hiddenToolCount,
  normalizeToolPolicy,
  setToolPolicyEnabled,
  toolPoliciesEqual,
} from './toolPolicy'
import { AgentToolProviderRegistry, type ToolConditionContext } from './toolConditions'

export interface ToolPolicyCase {
  name: string
  ok: boolean
  detail?: string
}

export function runToolPolicySelfTest(): ToolPolicyCase[] {
  const cases: ToolPolicyCase[] = []
  const add = (name: string, ok: boolean, detail = '') => cases.push({ name, ok, detail })
  const names = ['read_file', 'write_file', 'shell', 'web_search'] as const

  add('归一化：非对象 / 空对象 → 无限制', normalizeToolPolicy(null) === undefined
    && normalizeToolPolicy('x') === undefined
    && normalizeToolPolicy({}) === undefined
    && normalizeToolPolicy({ deny: [] }) === undefined)
  add('归一化：去空、去重、保序', JSON.stringify(normalizeToolPolicy({
    allow: [' read_file ', '', 'read_file', 'shell'],
    deny: ['write_file', 'write_file'],
  })) === JSON.stringify({ allow: ['read_file', 'shell'], deny: ['write_file'] }))
  add('归一化：空 allow 有明确语义（全部不允许）', JSON.stringify(normalizeToolPolicy({ allow: [] })) === JSON.stringify({ allow: [] }))
  add('归一化：旧 tts 掩码展开为播报与保存两个新工具',
    JSON.stringify(normalizeToolPolicy({ allow: ['tts'] })) === JSON.stringify({ allow: ['tts_speak', 'tts_save'] })
      && JSON.stringify(applyToolPolicy(['read_file', 'tts_speak', 'tts_save'], { deny: ['tts'] })) === JSON.stringify(['read_file']))
  add('相等：顺序 / 空白归一后相等', toolPoliciesEqual(
    { allow: ['read_file', 'read_file'], deny: [' shell '] },
    { allow: ['read_file'], deny: ['shell'] },
  ) && !toolPoliciesEqual({ allow: ['read_file'] }, { deny: ['read_file'] }))

  add('掩码：deny 关闭工具并保持顺序', JSON.stringify(applyToolPolicy(names, { deny: ['shell'] }))
    === JSON.stringify(['read_file', 'write_file', 'web_search']))
  add('掩码：allow 只保留子集', JSON.stringify(applyToolPolicy(names, { allow: ['web_search', 'read_file'] }))
    === JSON.stringify(['read_file', 'web_search']))
  add('掩码：allow 与 deny 同时存在时 deny 仍生效', JSON.stringify(applyToolPolicy(names, {
    allow: ['read_file', 'shell'], deny: ['shell'],
  })) === JSON.stringify(['read_file']))
  add('掩码：只缩小，不存在的工具不会被加入', JSON.stringify(applyToolPolicy(names, {
    allow: ['read_file', 'not_registered'],
  })) === JSON.stringify(['read_file']))
  add('掩码：空 allow 隐藏全部', applyToolPolicy(names, { allow: [] }).length === 0)
  add('掩码：多层交集', JSON.stringify(applyToolPolicies(names, [
    { allow: ['read_file', 'write_file', 'shell'] },
    { deny: ['shell'] },
    { allow: ['read_file', 'shell'] },
  ])) === JSON.stringify(['read_file']))
  add('掩码：无限制时返回一份副本', (() => {
    const input: string[] = [...names]
    const out = applyToolPolicy(input, undefined)
    return out !== input && out.join() === input.join()
  })())

  const off = setToolPolicyEnabled(undefined, 'shell', false)
  add('聊天开关：关闭写入 deny', JSON.stringify(off) === JSON.stringify({ deny: ['shell'] }))
  add('聊天开关：恢复移除 deny，空后回到无限制', setToolPolicyEnabled(off, 'shell', true) === undefined)
  const allowRestricted = { allow: ['read_file', 'shell'] as string[], deny: ['read_file'] as string[] }
  const reopened = setToolPolicyEnabled(allowRestricted, 'read_file', true)
  add('聊天开关：已有 allow 时恢复会加回 allow 并清 deny', JSON.stringify(reopened) === JSON.stringify({
    allow: ['read_file', 'shell'],
  }))
  const closed = setToolPolicyEnabled(allowRestricted, 'shell', false)
  add('聊天开关：关闭会移除 allow 并写入 deny', JSON.stringify(closed) === JSON.stringify({
    allow: ['read_file'], deny: ['read_file', 'shell'],
  }))
  add('UI 计数：只统计当前基础集内被临时关闭的项', hiddenToolCount(names, { deny: ['shell', 'nonexistent'] }) === 1)

  const ctx = (patch: Partial<ToolConditionContext> = {}): ToolConditionContext => ({
    planMode: false, team: false, chatLogAvailable: true, presentation: 'native', ...patch,
  })
  const providers = new AgentToolProviderRegistry()
  const disposeTeam = providers.register({
    id: 'team', tools: ['team_spawn', 'team_task_list'], reason: 'team-only', resolve: (c) => c.team,
  })
  providers.register({
    id: 'plan', tools: ['shell', 'enter_plan_mode'], reason: 'plan-mode', resolve: (c) => !c.planMode,
  })
  providers.register({
    id: 'visual', tools: ['visualize'], reason: 'no-host-log', resolve: (c) => c.chatLogAvailable,
  })
  const all = ['read_file', 'shell', 'team_spawn', 'visualize', 'enter_plan_mode']
  const normal = providers.resolve(all, ctx())
  add('条件：普通会话隐藏 Team 工具，保留无关工具', !normal.available.includes('team_spawn')
    && normal.available.includes('read_file') && normal.available.includes('shell'))
  add('条件：被隐藏的项带提供方与原因', normal.blocked.get('team_spawn')?.providerId === 'team'
    && normal.blocked.get('team_spawn')?.reason === 'team-only')
  const plan = providers.resolve(all, ctx({ planMode: true }))
  add('条件：计划模式隐藏执行工具与进入计划模式', !plan.available.includes('shell')
    && !plan.available.includes('enter_plan_mode') && plan.available.includes('read_file'))
  const team = providers.resolve(all, ctx({ team: true }))
  add('条件：Team 会话提供 Team 工具', team.available.includes('team_spawn'))
  const noLog = providers.resolve(all, ctx({ chatLogAvailable: false }))
  add('条件：没有宿主聊天的会话隐藏 visualize', !noLog.available.includes('visualize'))
  add('条件：不修改传入的基础名单', all.length === 5)

  providers.register({
    id: 'subset', tools: ['web_search', 'web_fetch'], reason: 'environment',
    resolve: (c) => c.presentation === 'code' ? ['web_search'] : true,
  })
  const subset = providers.resolve(['web_search', 'web_fetch', 'read_file'], ctx({ presentation: 'code' }))
  add('条件：提供方可只提供自己工具中的子集', subset.available.includes('web_search')
    && !subset.available.includes('web_fetch') && subset.available.includes('read_file'))

  providers.register({
    id: 'broken', tools: ['read_file'], reason: 'environment',
    resolve: () => { throw new Error('boom') },
  })
  const broken = providers.resolve(['read_file', 'write_file'], ctx())
  add('条件：解析异常按隐藏处理（fail-closed）', !broken.available.includes('read_file')
    && broken.available.includes('write_file') && broken.blocked.get('read_file')?.providerId === 'broken')

  disposeTeam()
  const afterDispose = providers.resolve(all, ctx())
  add('条件：disposer 撤销提供方', afterDispose.available.includes('team_spawn'))
  add('条件：同名注册覆盖旧提供方', (() => {
    const p = new AgentToolProviderRegistry()
    p.register({ id: 'x', tools: ['a'], reason: 'environment', resolve: () => false })
    p.register({ id: 'x', tools: ['a'], reason: 'environment', resolve: () => true })
    return p.resolve(['a'], ctx()).available.includes('a') && p.list().length === 1
  })())

  return cases
}

/** 打印自测结果并返回是否全通过 */
export function logToolPolicySelfTest(): boolean {
  const cases = runToolPolicySelfTest()
  for (const c of cases) {
    if (!c.ok) console.error(`  ✗ ${c.name}${c.detail ? ` — ${c.detail}` : ''}`)
  }
  const passed = cases.filter((c) => c.ok).length
  console.log(`toolPolicy: ${passed}/${cases.length} 通过`)
  return passed === cases.length
}
