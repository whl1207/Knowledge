/**
 * visualizationSlots.ts — 可视化 iframe 的全局并发槽位。
 *
 * 大型仪表盘首次执行脚本时可能占用数百毫秒到数秒；同一屏出现多张卡片时
 * 如果全部同时装载，会把渲染进程堵住。这里限制同时运行的 iframe 数量，
 * 其余卡片显示“排队渲染”，等槽位释放后再启动。
 */

export interface VisualizationSlotLease {
  release(): void
}

export class VisualizationSlotPool {
  private active = 0
  private listeners = new Set<() => void>()

  constructor(private readonly limit: number) {}

  get activeCount(): number {
    return this.active
  }

  /** 尝试占一个槽位；没有空位时返回 null，调用方稍后重试。 */
  tryAcquire(): VisualizationSlotLease | null {
    if (this.active >= this.limit) return null
    this.active += 1
    let released = false
    return {
      release: () => {
        if (released) return
        released = true
        this.active = Math.max(0, this.active - 1)
        for (const listener of this.listeners) {
          try { listener() } catch { /* 监听器异常不影响槽位释放 */ }
        }
      },
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
}

/** 同屏最多两个正在渲染的 HTML artifact。 */
export const visualizationSlots = new VisualizationSlotPool(2)
