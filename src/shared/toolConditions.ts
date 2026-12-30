/**
 * toolConditions.ts — 按 Agent 状态提供工具的条件提供方
 *
 * 对齐 DSH 的 `AgentToolRegistry` / 条件工具提供方：提供方声明自己拥有哪些工具，
 * 每次解析工具集时按当前 Agent 状态决定是否提供。这里不写全局注册表，
 * 只在“本次解析”的结果上做条件投影，因此不会修改工具定义，也不会放宽任何权限。
 *
 * 条件在服务端 / 渲染层解析，每个模型 step 重新求值；同一轮的后续步骤能立即看到
 * 计划模式、Team 归属等状态变化带来的工具增减。
 */

export type ToolConditionReason = 'plan-mode' | 'team-only' | 'no-host-log' | 'environment' | string

export interface ToolConditionContext {
  agentId?: string
  planMode: boolean
  team: boolean
  /** 会话是否绑定 Home 聊天日志（visualize 等聊天内写入工具需要） */
  chatLogAvailable: boolean
  presentation: 'native' | 'code'
}

export interface ToolConditionProvider {
  /** 提供方稳定 id（便于诊断与测试） */
  id: string
  /** 由该提供方拥有的工具名；不影响未列出的工具 */
  tools: readonly string[]
  /** 隐藏原因（展示与日志诊断用） */
  reason: ToolConditionReason
  /**
   * 返回 true = 全部提供；false = 全部隐藏；数组 = 只提供其中这些名称。
   * 解析异常按“隐藏”处理（fail-closed），不会让工具意外暴露。
   */
  resolve(context: ToolConditionContext): boolean | readonly string[]
}

export interface ToolConditionBlock {
  providerId: string
  reason: ToolConditionReason
}

export interface ToolConditionResolution {
  /** 条件投影后仍可用的名字 */
  available: string[]
  /** 被条件隐藏的名字 → 第一个隐藏它的提供方 */
  blocked: Map<string, ToolConditionBlock>
}

/**
 * 条件提供方注册表。注册返回 disposer；同名 id 以后注册的为准（先撤销旧的）。
 * 没有注册任何提供方时，所有基础工具原样可用。
 */
export class AgentToolProviderRegistry {
  private providers = new Map<string, ToolConditionProvider>()

  register(provider: ToolConditionProvider): () => void {
    if (!provider || !provider.id || !Array.isArray(provider.tools)) {
      throw new Error('工具条件提供方缺少 id / tools')
    }
    const id = String(provider.id)
    const stored: ToolConditionProvider = { ...provider, tools: [...provider.tools] }
    this.providers.set(id, stored)
    return () => {
      if (this.providers.get(id) === stored) this.providers.delete(id)
    }
  }

  list(): ToolConditionProvider[] {
    return Array.from(this.providers.values())
  }

  resolve(baseNames: readonly string[], context: ToolConditionContext): ToolConditionResolution {
    const base = [...new Set(baseNames.map(String))]
    const baseSet = new Set(base)
    const blocked = new Map<string, ToolConditionBlock>()

    for (const provider of this.providers.values()) {
      let result: boolean | readonly string[]
      try {
        result = provider.resolve(context)
      } catch {
        result = false
      }
      const allowedByProvider = result === true
        ? null
        : (Array.isArray(result) ? new Set(result.map(String)) : new Set<string>())
      for (const name of provider.tools) {
        if (!baseSet.has(name)) continue
        const providerAllows = allowedByProvider === null || allowedByProvider.has(name)
        if (!providerAllows && !blocked.has(name)) {
          blocked.set(name, { providerId: provider.id, reason: provider.reason })
        }
      }
    }

    return {
      available: base.filter((name) => !blocked.has(name)),
      blocked,
    }
  }
}
