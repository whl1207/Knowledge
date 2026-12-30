/**
 * code-sdk.selftest.ts — PTC SDK 声明与动态系统提示的纯文本自测
 *
 * 重点防回归：运行中临时隐藏工具 / 条件隐藏工具后，下一 step 的 SDK 声明必须只包含
 * 当前有效定义；重建系统提示必须保留基础提示、替换旧 SDK 段而不是重复追加。
 */

import { generateSdkDocsFromDefinitions, rebuildPtcSystemPrompt } from './ptcDocs'

export interface CodeSdkCase {
  name: string
  ok: boolean
  detail?: string
}

export function runCodeSdkSelfTest(): CodeSdkCase[] {
  const cases: CodeSdkCase[] = []
  const add = (name: string, ok: boolean, detail = '') => cases.push({ name, ok, detail })
  const def = (name: string) => ({
    name,
    description: `desc-${name}`,
    inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
    execute: async () => ({ ok: true }),
  }) as any
  const alpha = def('alpha_tool')
  const beta = def('beta_tool')
  const runCode = def('run_code')

  const docs = generateSdkDocsFromDefinitions([alpha, beta, runCode])
  add('SDK 声明：包含当前有效工具', docs.includes('alpha_tool:') && docs.includes('beta_tool:'))
  add('SDK 声明：run_code 自身不进入 SDK（防递归）', !docs.includes('run_code:'))
  add('SDK 声明：按名称排序稳定', docs.indexOf('alpha_tool:') < docs.indexOf('beta_tool:'))

  const oldPrompt = 'BASE_PROMPT\n\n## 为 run_code 编写代码\n\nOLD_SDK_ONLY'
  const rebuilt = rebuildPtcSystemPrompt(oldPrompt, [alpha])
  const heading = '## 为 run_code 编写代码'
  add('系统提示：保留基础提示并替换旧 SDK 段', rebuilt.startsWith('BASE_PROMPT\n\n')
    && !rebuilt.includes('OLD_SDK_ONLY') && rebuilt.includes('alpha_tool:'))
  add('系统提示：替换后只有一个 SDK 段', rebuilt.split(heading).length - 1 === 1)

  const rebuilt2 = rebuildPtcSystemPrompt(rebuilt, [beta])
  add('系统提示：再次重建移除旧能力并换入新能力', !rebuilt2.includes('alpha_tool:')
    && rebuilt2.includes('beta_tool:') && rebuilt2.split(heading).length - 1 === 1)

  const stable = rebuildPtcSystemPrompt(rebuilt2, [beta])
  add('系统提示：工具集不变时重建结果逐字稳定（保持缓存前缀）', stable === rebuilt2)
  add('系统提示：没有旧 SDK 段时直接追加声明', (() => {
    const s = rebuildPtcSystemPrompt('BASE_ONLY', [alpha])
    return s.startsWith('BASE_ONLY\n\n') && s.includes(heading) && s.includes('alpha_tool:')
  })())

  const empty = rebuildPtcSystemPrompt('BASE', [])
  add('系统提示：能力全部隐藏时仍保留 run_code 的可执行说明段', empty.includes(heading)
    && empty.includes('interface ToolArgsMap'))

  return cases
}

/** 打印自测结果并返回是否全通过 */
export function logCodeSdkSelfTest(): boolean {
  const cases = runCodeSdkSelfTest()
  for (const c of cases) {
    if (!c.ok) console.error(`  ✗ ${c.name}${c.detail ? ` — ${c.detail}` : ''}`)
  }
  const passed = cases.filter((c) => c.ok).length
  console.log(`codeSdk: ${passed}/${cases.length} 通过`)
  return passed === cases.length
}
