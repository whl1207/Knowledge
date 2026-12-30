/**
 * chatModes.selftest.ts — 对话模式定义与旧存档迁移自测
 */

import {
  CHAT_MODE_DEFS,
  DEFAULT_CHAT_MODE,
  normalizeChatMode,
  readChatModeSettings,
} from './chatModes'

export interface ChatModesSelfTestCase {
  name: string
  ok: boolean
  detail?: string
}

export function runChatModesSelfTest(): ChatModesSelfTestCase[] {
  const cases: ChatModesSelfTestCase[] = []
  const add = (name: string, ok: boolean, detail = '') => cases.push({ name, ok, detail })

  add('默认模式为唯一 agent 模式', DEFAULT_CHAT_MODE === 'agent', DEFAULT_CHAT_MODE)
  add('旧 agent2 / skill 统一迁移为 agent',
    normalizeChatMode('agent2') === 'agent'
      && normalizeChatMode('skill') === 'agent'
      && normalizeChatMode('agent') === 'agent')
  add('其它模式与空值不被改坏',
    normalizeChatMode('normal') === 'normal'
      && normalizeChatMode('swarm') === 'swarm'
      && normalizeChatMode(undefined) === '')
  add('用户可见模式只有一个智能体，不再暴露旧 skill / agent2',
    CHAT_MODE_DEFS.filter((m) => m.value === 'agent').length === 1
      && !CHAT_MODE_DEFS.some((m) => String(m.value) === 'agent2' || String(m.value) === 'skill'))

  add('旧配置默认 agent2 读入后变成 agent',
    readChatModeSettings({ chatModes: { enabled: ['normal', 'agent'], default: 'agent2' } }).default === 'agent')
  add('旧配置默认 skill 读入后变成 agent',
    readChatModeSettings({ chatModes: { enabled: ['normal', 'agent'], default: 'skill' } }).default === 'agent')
  add('旧配置 enabled 里的 agent2 / skill 归一到 agent 并去重',
    (() => {
      const settings = readChatModeSettings({ chatModes: { enabled: ['normal', 'agent2', 'skill', 'agent'], default: 'agent2' } })
      return settings.enabled.join(',') === 'normal,agent' && settings.default === 'agent'
    })())
  add('没有配置时默认启用项包含 agent，默认值也落到 agent',
    (() => {
      const settings = readChatModeSettings({})
      return settings.default === 'agent' && settings.enabled.includes('agent')
    })())
  add('旧默认模式不在启用列表时按原规则回退到第一个启用模式',
    readChatModeSettings({ chatModes: { enabled: ['normal', 'retrieval'], default: 'agent2' } }).default === 'normal')

  return cases
}
