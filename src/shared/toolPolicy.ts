/**
 * toolPolicy.ts — 按 Agent / 聊天的临时工具可见性掩码（对齐 DSH `ctx.tools.restrict`）
 *
 * 这一层**只缩小**工具可见集合，不授予能力：
 * - 调用方已经解析出的基础工具集（白名单 ∩ 注册表 ∩ 环境 / 结构守卫 ∩ 条件提供方）是不可突破的上限；
 * - `allow` 是「只保留这些」，`deny` 是「去掉这些」；多个掩码取交集；
 * - 不修改 `AgentOptions.tools`、工具全局设置或会话签名，因此不会触发新会话。
 *
 * 纯函数集中在这里，主进程 Agent 循环、渲染层 Agent 循环、聊天存档与右侧栏共用同一套语义。
 */

export interface ToolPolicy {
  /** 只允许这些工具；缺省 = 不按白名单收窄。空数组表示本层不允许任何工具。 */
  allow?: string[]
  /** 明确禁用的工具；在 allow 之后仍然生效。 */
  deny?: string[]
}

function normalizeNames(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of value) {
    const name = String(raw ?? '').trim()
    if (!name || seen.has(name)) continue
    seen.add(name)
    out.push(name)
  }
  return out
}

/** 归一化存档 / IPC 传入的掩码；空对象与空 deny 归一为 undefined（= 无临时限制）。 */
export function normalizeToolPolicy(raw: unknown): ToolPolicy | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const src = raw as Record<string, unknown>
  const allow = src.allow === undefined ? undefined : normalizeNames(src.allow)
  const deny = normalizeNames(src.deny)
  const out: ToolPolicy = {}
  if (allow !== undefined) out.allow = allow
  if (deny && deny.length) out.deny = deny
  if (out.allow === undefined && out.deny === undefined) return undefined
  return out
}

export function toolPoliciesEqual(a: unknown, b: unknown): boolean {
  const na = normalizeToolPolicy(a)
  const nb = normalizeToolPolicy(b)
  if (!na || !nb) return !na && !nb
  if ((na.allow === undefined) !== (nb.allow === undefined)) return false
  if (na.allow?.length !== nb.allow?.length) return false
  if ((na.deny?.length || 0) !== (nb.deny?.length || 0)) return false
  return (na.allow || []).every((n, i) => n === nb.allow?.[i])
    && (na.deny || []).every((n, i) => n === nb.deny?.[i])
}

/** 对一份工具名列表应用一层掩码，保持原顺序。 */
export function applyToolPolicy<T extends string>(names: readonly T[], raw: unknown): T[] {
  const policy = normalizeToolPolicy(raw)
  if (!policy) return [...names]
  const allow = policy.allow ? new Set(policy.allow) : null
  const deny = policy.deny ? new Set(policy.deny) : null
  return names.filter((name) => (!allow || allow.has(name)) && !deny?.has(name))
}

/** 应用多层掩码（交集）；只缩小，按原顺序返回。 */
export function applyToolPolicies<T extends string>(names: readonly T[], masks: readonly unknown[]): T[] {
  let out = [...names]
  for (const mask of masks) out = applyToolPolicy(out, mask)
  return out
}

/**
 * 聊天级开关：把某个基础工具临时启用 / 关闭。
 *
 * `enabled=false` 写入 deny；`enabled=true` 从 deny 移除，并在已有 allow 时把它加回去。
 * 已经是 allow 子集限制的旧策略也能正确往返；开关本身永不把工具扩展到基础集之外。
 */
export function setToolPolicyEnabled(raw: unknown, name: string, enabled: boolean): ToolPolicy | undefined {
  const tool = String(name || '').trim()
  if (!tool) return normalizeToolPolicy(raw)
  const policy = normalizeToolPolicy(raw) || {}
  const deny = new Set(policy.deny || [])
  let allow = policy.allow ? new Set(policy.allow) : null
  if (enabled) {
    deny.delete(tool)
    if (allow) allow.add(tool)
  } else {
    deny.add(tool)
    if (allow) allow.delete(tool)
  }
  const next: ToolPolicy = {}
  if (allow) next.allow = Array.from(allow)
  if (deny.size) next.deny = Array.from(deny)
  return normalizeToolPolicy(next)
}

/** 当前掩码相对这份基础集临时关掉了多少个工具（UI 计数用，不含条件提供方隐藏的项）。 */
export function hiddenToolCount(names: readonly string[], raw: unknown): number {
  return names.length - applyToolPolicy(names, raw).length
}
