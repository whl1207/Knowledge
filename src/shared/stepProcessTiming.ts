/**
 * stepProcessTiming.ts — 步骤段耗时计算。
 *
 * 只有“消息正在执行且该段包含当前单元”的段才用当前时间计时；历史消息或已完成段
 * 即使遗留了 running 单元，也必须冻结，不能继续增长。
 */

export interface ProcessGroupTimingOptions {
  /** 该段是否属于当前仍在执行的步骤 */
  live?: boolean
  /** 当前时间（测试注入；默认 Date.now()） */
  now?: number
  /** 历史消息的结束时间（消息时间戳 + executionTime），用于兜底未收口的单元 */
  fallbackEnd?: number
}

export function processGroupDurationMs(units: readonly any[], options: ProcessGroupTimingOptions = {}): number {
  let start = Infinity
  let end = 0
  let running = false
  for (const unit of units || []) {
    // 步骤组耗时覆盖整步（含模型生成 / 长参数流式阶段）；
    // 没有 step 边界的老数据回退到单元自身起止时间。
    const stepStart = Number(unit?.stepStartTime)
    const stepEnd = Number(unit?.stepEndTime)
    const s = stepStart > 0 ? stepStart : (Number(unit?.startTime) || 0)
    const e = stepEnd > 0 ? stepEnd : (Number(unit?.endTime) || 0)
    if (s > 0 && s < start) start = s
    if (e > end) end = e
    if (unit?.status === 'running') running = true
  }
  if (running) {
    if (options.live === true) {
      const now = Number(options.now)
      end = Math.max(end, Number.isFinite(now) && now > 0 ? now : Date.now())
    } else {
      const fallbackEnd = Number(options.fallbackEnd)
      if (Number.isFinite(fallbackEnd) && fallbackEnd > 0) end = Math.max(end, fallbackEnd)
    }
  }
  return Number.isFinite(start) && end > start ? end - start : 0
}

/** 步骤耗时显示：短耗时用毫秒，避免不足 100ms 被格式化成 0.0s。 */
export function formatStepDuration(ms: number): string {
  const value = Number(ms)
  if (!Number.isFinite(value) || value < 0) return ''
  const rounded = Math.round(value)
  if (rounded < 1000) return `${rounded}ms`
  const totalSeconds = Math.round(value / 1000)
  if (totalSeconds < 60) return `${(value / 1000).toFixed(1)}s`
  return `${Math.floor(totalSeconds / 60)}m${totalSeconds % 60}s`
}
