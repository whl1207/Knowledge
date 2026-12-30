/**
 * stepProcessTiming.selftest.ts — 步骤段耗时与历史计时器冻结自测
 */

import { processGroupDurationMs } from './stepProcessTiming'

export interface StepProcessTimingCase { name: string; ok: boolean; detail?: string }

export function runStepProcessTimingSelfTest(): StepProcessTimingCase[] {
  const cases: StepProcessTimingCase[] = []
  const add = (name: string, ok: boolean, detail = '') => cases.push({ name, ok, detail })

  add('当前运行段使用注入的当前时间计时',
    processGroupDurationMs([{ startTime: 1000, status: 'running' }], { live: true, now: 6000 }) === 5000)
  add('历史消息遗留 running 单元时按消息结束时间冻结',
    processGroupDurationMs([{ startTime: 1000, status: 'running' }], { live: false, now: 99999, fallbackEnd: 4000 }) === 3000)
  add('已完成段即使 live=true 也不使用当前时间',
    processGroupDurationMs([{ startTime: 1000, endTime: 2500, status: 'success' }], { live: true, now: 9000 }) === 1500)
  add('历史消息没有结束时间时不继续增长', (() => {
    const a = processGroupDurationMs([{ startTime: 1000, status: 'running' }], { live: false, now: 5000 })
    const b = processGroupDurationMs([{ startTime: 1000, status: 'running' }], { live: false, now: 90000 })
    return a === 0 && b === 0
  })())
  add('同一段有多个单元时取最早开始与最晚结束', (() => {
    const units = [
      { startTime: 2000, endTime: 3500, status: 'success' },
      { startTime: 1000, endTime: 3000, status: 'success' },
    ]
    return processGroupDurationMs(units, { live: true, now: 9000 }) === 2500
  })())

  return cases
}

export function logStepProcessTimingSelfTest(): boolean {
  const cases = runStepProcessTimingSelfTest()
  for (const c of cases) if (!c.ok) console.error(`  ✗ ${c.name}${c.detail ? ` — ${c.detail}` : ''}`)
  const passed = cases.filter((c) => c.ok).length
  console.log(`stepProcessTiming: ${passed}/${cases.length} 通过`)
  return passed === cases.length
}
