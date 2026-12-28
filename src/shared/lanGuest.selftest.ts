/**
 * lanGuest.selftest.ts — 局域网访客可见模块与插件策略回归
 *
 * 重点：访客只允许主页和知识管理；旧存档里的其他模块会被过滤；
 * 插件不允许通过局域网共享，旧存档中的插件白名单必须被清空。
 */

import {
  LAN_GUEST_DEFAULT_NAVS,
  LAN_GUEST_NAV_OPTIONS,
  defaultLanGuestPolicy,
  normalizeLanGuestPolicy,
} from './lanGuest'

export interface LanGuestCase {
  name: string
  ok: boolean
  detail?: string
}

export async function runLanGuestSelfTest(): Promise<LanGuestCase[]> {
  const cases: LanGuestCase[] = []
  const add = (name: string, ok: boolean, detail?: string) => cases.push({ name, ok, ...(detail ? { detail } : {}) })

  const optionKeys = LAN_GUEST_NAV_OPTIONS.map((x) => x.key)
  add('可见模块只提供主页和知识管理', optionKeys.length === 2 && optionKeys.includes('主页') && optionKeys.includes('知识管理'))
  add('默认可见模块是主页和知识管理', LAN_GUEST_DEFAULT_NAVS.length === 2 && LAN_GUEST_DEFAULT_NAVS.every((k) => optionKeys.includes(k)))
  add('默认不共享任何插件', defaultLanGuestPolicy().plugins.length === 0)

  const oldSaved = normalizeLanGuestPolicy({
    navs: ['主页', '知识管理', '知识处理', 'agent', 'unknown'],
    plugins: ['plugin-a', 'plugin-b'],
  })
  add('旧存档的其他模块被过滤', oldSaved.navs.length === 2 && oldSaved.navs.includes('主页') && oldSaved.navs.includes('知识管理'))
  add('旧存档的插件白名单被清空', Array.isArray(oldSaved.plugins) && oldSaved.plugins.length === 0)

  const onlyUnsupported = normalizeLanGuestPolicy({ navs: ['知识处理', 'agent'], plugins: ['plugin-a'] })
  add('显式清空后不会回退为默认模块', onlyUnsupported.navs.length === 0)
  add('缺失 navs 时使用新默认模块', normalizeLanGuestPolicy({ plugins: ['plugin-a'] }).navs.length === 2)

  return cases
}
