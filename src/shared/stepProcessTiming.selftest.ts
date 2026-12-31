/**
 * stepProcessTiming.selftest.ts — 步骤段耗时与历史计时器冻结自测
 */

import { formatStepDuration, processGroupDurationMs } from './stepProcessTiming'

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
  add('步骤组按整步边界计时，包含模型生成与工具参数写入时间',
    processGroupDurationMs([{
      startTime: 1500,
      endTime: 1600,
      stepStartTime: 1000,
      stepEndTime: 5000,
      status: 'success',
    }]) === 4000)
  add('多步合并为一个组时取最早步骤开始与最晚步骤结束',
    processGroupDurationMs([
      { startTime: 1200, endTime: 1300, stepStartTime: 1000, stepEndTime: 2000, status: 'success' },
      { startTime: 3200, endTime: 3300, stepStartTime: 3000, stepEndTime: 4000, status: 'success' },
    ]) === 3000)
  add('短耗时以毫秒显示，不再四舍五入成 0.0s',
    formatStepDuration(0) === '0ms' && formatStepDuration(5) === '5ms'
      && formatStepDuration(18) === '18ms' && formatStepDuration(999) === '999ms')
  add('一秒以上以秒显示，一分钟以上显示分秒',
    formatStepDuration(1000) === '1.0s' && formatStepDuration(1500) === '1.5s'
      && formatStepDuration(59_400) === '59.4s' && formatStepDuration(65_000) === '1m5s'
      && formatStepDuration(119_600) === '2m0s')
  add('非法耗时返回空串', formatStepDuration(-1) === '' && formatStepDuration(Number.NaN) === '')

  return cases
}

export function logStepProcessTimingSelfTest(): boolean {
  const cases = runStepProcessTimingSelfTest()
  for (const c of cases) if (!c.ok) console.error(`  ✗ ${c.name}${c.detail ? ` — ${c.detail}` : ''}`)
  const passed = cases.filter((c) => c.ok).length
  console.log(`stepProcessTiming: ${passed}/${cases.length} 通过`)
  return passed === cases.length
}
