/**
 * ptcDocs.ts — PTC / Code Mode 的 SDK 声明与动态系统提示重建（纯文本、无 VM 依赖）
 *
 * 拆出来供主进程 Agent 循环按 step 重建提示，也便于直接自测；运行时执行仍由
 * `electron/main/code-sdk.ts` 负责。
 */

import { toolRegistry } from '@/shared/toolRegistry'
import type { ToolDefinition } from '@/types/tool'

/** 固定的模型可见使用约定（对应 DSH SDK_INSTRUCTIONS，渲染于声明之上） */
const SDK_INSTRUCTIONS = `## 为 run_code 编写代码

\`run_code\` 有两个必填参数：\`code\` —— 一个 async TypeScript 函数的函数体（仅可擦除语法——不用 \`enum\` 或命名空间；类型标注仅供参考，代码运行时按类型剥离执行）—— 以及 \`description\`，对程序所做内容的简短摘要。程序内部：

- 以 \`await tools.name(args)\` 调用工具——对特殊名称用引号访问：\`tools["my-tool"](args)\`。每次调用都解析为该工具的类型化规范 JSON 值。工具参数必须是无损 JSON。
- 若会话启用了浏览器工具，还可以用 \`browser.*\` 快捷 API：\`await browser.goto(url)\`、\`await browser.snapshot()\`、\`await browser.click(12)\`、\`await browser.fill(12, 'text')\`、\`await browser.press('Enter')\`、\`await browser.waitFor({text:'…'})\`、\`await browser.extract()\`、\`await browser.tabs()\`、\`await browser.finish(['p1'])\`；它们等价于对应的 \`browser_*\` 工具。
- 失败的调用会以 \`ToolCallError\` 拒绝（reject），其 \`toolName\` 标识失败的工具，\`message\` 是人类可读的说明——用 \`try/catch\` 捕获以处理并继续。
- 相互独立的只读调用可用 \`Promise.all\` 重叠并发；会改变状态的操作（写文件 / 执行命令等）请自行用 \`await\` 串行，引擎不保证并发写操作的提交顺序。有依赖的操作用 \`await\` 顺序衔接。
- 用 \`return\` 和/或 \`console.log(...)\` 输出结果。只有你 print 或 return 的内容才是程序输出。工具结果以文本进入后续步骤；需要检查页面视觉状态时，把截图保存到文件并在输出里给出路径（程序内的 browser_screenshot 图片暂不会作为附图附加到对话）；其它中间结果不会进入对话，因此只提取你需要的部分。

可用工具：`

/** 把一个 JSON Schema 的 properties 渲染为 TS 对象类型（用于 ToolArgsMap） */
function schemaToTsObject(props: Record<string, any> | undefined, required: string[] | undefined): string {
  if (!props || typeof props !== 'object') return '{}'
  const req = new Set(Array.isArray(required) ? required : [])
  const keys = Object.keys(props)
  if (keys.length === 0) return '{}'
  const members = keys.map((k) => {
    const t = props[k]?.type
    const tsType = t === 'number' || t === 'integer' ? 'number' : t === 'boolean' ? 'boolean' : t === 'array' ? 'JsonValue[]' : t === 'object' ? 'Record<string, JsonValue>' : 'string'
    return `  ${k}${req.has(k) ? '' : '?'}: ${tsType};`
  })
  return `{\n${members.join('\n')}\n}`
}

/** 由一份已解析的工具定义生成 `tools:sdk` 声明段（run_code 自身不进 SDK，防递归）。 */
export function generateSdkDocsFromDefinitions(defsInput: readonly ToolDefinition[]): string {
  const defs = [...defsInput]
    .filter((d) => d.name !== 'run_code')
    .sort((a, b) => a.name.localeCompare(b.name))
  const argsMembers = defs.map((d) => {
    const desc = d.description.replace(/\s+/g, ' ').trim()
    const props = ((d.inputSchema as any)?.properties || {}) as Record<string, any>
    const required = (d.inputSchema as any)?.required as string[] | undefined
    const doc = desc ? `  /** ${desc.replaceAll('*/', String.raw`*\/`)} */\n` : ''
    return `${doc}  ${d.name}: ${schemaToTsObject(props, required)};`
  })
  const outputMembers = defs.map((d) => `  ${d.name}: JsonValue;`)

  const declaration = [
    'type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }',
    '',
    `interface ToolArgsMap {\n${argsMembers.join('\n')}\n}`,
    '',
    `interface ToolOutputMap {\n${outputMembers.join('\n')}\n}`,
    '',
    'type ToolName = keyof ToolOutputMap',
    '',
    'declare class ToolCallError extends Error {',
    '  readonly name: "ToolCallError";',
    '  readonly toolName: ToolName;',
    '}',
    '',
    'declare const tools: {',
    '  [K in ToolName]: (args: ToolArgsMap[K]) => Promise<ToolOutputMap[K]>;',
    '}',
    '',
    '/** 浏览器快捷 API（仅启用浏览器工具时可用） */',
    'declare const browser: {',
    '  goto(url: string, opts?: Record<string, any>): Promise<any>;',
    '  navigate(url: string, opts?: Record<string, any>): Promise<any>;',
    '  snapshot(opts?: Record<string, any>): Promise<any>;',
    '  click(target: number | string | Record<string, any>, opts?: Record<string, any>): Promise<any>;',
    '  fill(target: number | string | Record<string, any>, text: string, opts?: Record<string, any>): Promise<any>;',
    '  press(key: string, target?: number | string | Record<string, any>, opts?: Record<string, any>): Promise<any>;',
    '  hover(target: number | string | Record<string, any>, opts?: Record<string, any>): Promise<any>;',
    '  select(target: number | string | Record<string, any>, value: any, opts?: Record<string, any>): Promise<any>;',
    '  upload(target: number | string | Record<string, any>, files: string[], opts?: Record<string, any>): Promise<any>;',
    '  dialog(accept?: boolean, promptText?: string): Promise<any>;',
    '  waitFor(spec: string | Record<string, any>): Promise<any>;',
    '  wait(ms: number): Promise<any>;',
    '  extract(opts?: Record<string, any>): Promise<any>;',
    '  markdown(opts?: Record<string, any>): Promise<any>;',
    '  text(opts?: Record<string, any>): Promise<any>;',
    '  tabs(): Promise<any>;',
    '  newTab(url?: string): Promise<any>;',
    '  switchTab(id: string): Promise<any>;',
    '  closeTab(id: string): Promise<any>;',
    '  finish(keep?: string[]): Promise<any>;',
    '}',
  ].join('\n')

  return `${SDK_INSTRUCTIONS}\n\n\`\`\`ts\n${declaration}\n\`\`\``
}

/** 生成 Code Mode 的 `tools:sdk` 提示词段：固定说明 + 生成的 tools 声明（对齐 DSH） */
export function generateSdkDocs(scope?: string, whitelist?: string[]): string {
  return generateSdkDocsFromDefinitions(toolRegistry
    .list(scope)
    .filter((d) => !Array.isArray(whitelist) || whitelist.includes(d.name)))
}

/**
 * 用当前 step 的有效工具定义重建 PTC 系统提示。
 *
 * `options.systemPrompt` 在会话创建时已经拼入一次 SDK 声明；运行中条件工具或临时掩码变化后，
 * 不能继续把过时的 SDK 声明发给模型——这里保留创建时的基础提示，只替换 SDK 段。
 * 第一次拼接（没有 SDK 段）时直接追加声明。非 PTC 会话不应调用。
 */
export function rebuildPtcSystemPrompt(systemPrompt: string, defs: readonly ToolDefinition[]): string {
  const input = String(systemPrompt || '')
  const heading = '## 为 run_code 编写代码'
  const idx = input.indexOf(`\n\n${heading}`)
  const base = idx >= 0 ? input.slice(0, idx) : input
  return [base, generateSdkDocsFromDefinitions(defs)].filter(Boolean).join('\n\n')
}
