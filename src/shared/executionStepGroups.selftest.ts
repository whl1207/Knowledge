/**
 * executionStepGroups.selftest.ts — 说明正文常显 / 步骤分段纯逻辑自测
 */

import { groupExecutionStepParts } from './executionStepGroups'

export interface ExecutionStepGroupCase {
  name: string
  ok: boolean
  detail?: string
}

export function runExecutionStepGroupSelfTest(): ExecutionStepGroupCase[] {
  const cases: ExecutionStepGroupCase[] = []
  const add = (name: string, ok: boolean, detail = '') => cases.push({ name, ok, detail })
  const u = (id: string, stepType: string) => ({ id, stepType, description: stepType, startTime: Number(id.replace(/\D/g, '')) || 0 })

  const units = [
    u('1', 'reasoning'), u('2', 'content'), u('3', 'tool'), u('4', 'tool'),
    u('5', 'reasoning'), u('6', 'content'), u('7', 'tool'),
  ]
  const parts = groupExecutionStepParts(units)
  add('分段顺序：说明与步骤段严格保持原时间顺序',
    parts.map((p) => p.kind).join(',') === 'process,content,process,content,process', JSON.stringify(parts.map((p) => p.kind)))
  add('分段：说明之间的连续推理 / 工具合并为一个步骤段',
    parts[0]?.kind === 'process' && parts[0].units.length === 1
      && parts[2]?.kind === 'process' && parts[2].units.length === 3
      && parts[4]?.kind === 'process' && parts[4].units.length === 1)
  add('分段：content 单元直接作为说明，不进入步骤段',
    parts[1]?.kind === 'content' && parts[1].unit.id === '2'
      && parts[3]?.kind === 'content' && parts[3].unit.id === '6')
  add('分段：只有步骤时形成一个步骤段', groupExecutionStepParts(units.filter((x) => x.stepType !== 'content')).length === 1)
  add('分段：只有说明时没有步骤段', (() => {
    const p = groupExecutionStepParts([u('1', 'content'), u('2', 'content')])
    return p.length === 2 && p.every((x) => x.kind === 'content')
  })())
  add('分段：空列表 / 空项安全', groupExecutionStepParts([]).length === 0
    && groupExecutionStepParts([null as any, undefined as any]).length === 0)
  add('分段：步骤段 key 取首单元 id，便于稳定保持展开状态', parts[0]?.kind === 'process' && parts[0].key === '1')
  add('分段：不修改输入数组', units.length === 7 && units[0].id === '1')

  return cases
}

/** 打印自测结果并返回是否全通过 */
export function logExecutionStepGroupSelfTest(): boolean {
  const cases = runExecutionStepGroupSelfTest()
  for (const c of cases) if (!c.ok) console.error(`  ✗ ${c.name}${c.detail ? ` — ${c.detail}` : ''}`)
  const passed = cases.filter((c) => c.ok).length
  console.log(`executionStepGroups: ${passed}/${cases.length} 通过`)
  return passed === cases.length
}
