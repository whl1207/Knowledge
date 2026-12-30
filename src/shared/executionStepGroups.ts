/**
 * executionStepGroups.ts — 把消息执行单元按「说明 / 步骤」分段
 *
 * 对齐 DSH 的 foldedReplies=all：助手在步骤之间输出的说明正文始终可见，
 * 说明之间的推理 / 工具调用组成独立的步骤段，由 UI 按当前展示策略决定折叠或展开。
 * 这里只做纯分段，不参与渲染或状态管理。
 */

export type ExecutionStepPart =
  | { kind: 'content'; unit: any }
  | { kind: 'process'; key: string; units: any[] }

export function groupExecutionStepParts(units: readonly any[]): ExecutionStepPart[] {
  const parts: ExecutionStepPart[] = []
  let run: any[] = []
  const flush = (): void => {
    if (!run.length) return
    const first = run[0]
    const key = String(first?.id ?? first?.startTime ?? parts.length)
    parts.push({ kind: 'process', key, units: run })
    run = []
  }
  for (const unit of units || []) {
    if (!unit) continue
    if (unit.stepType === 'content') {
      flush()
      parts.push({ kind: 'content', unit })
    } else {
      run.push(unit)
    }
  }
  flush()
  return parts
}
