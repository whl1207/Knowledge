/**
 * kbWikiCompile.ts — 由引用切片生成 Wiki 页面的共享 AI 编译逻辑
 *
 * Wiki 页自身的「AI 增量更新」使用 compileChangedKbWikiPages：只处理来源哈希变化的页面，
 * 人工修订页自动保护。处理面板的「编译未生成」使用 compileMissingKbWikiPages：只处理
 * 还没有任何 AI/人工内容的页面，已有页面不会重算。没有可回查原文依据的页面跳过。
 */

import { validateKbWikiGeneratedText, type KbWikiPage } from '@/shared/kbWiki'
import {
  appendWikiLog,
  findChangedWikiPages,
  getWikiOverride,
  getWikiRules,
  recordGeneratedWikiPages,
  saveWikiRevision,
} from './kbWiki'

export interface KbWikiCompileResult {
  changed: number
  updated: number
  protectedManual: number
  skippedNoCitation: number
  failed: number
  errors: string[]
}

export interface KbWikiCompileProgress {
  index: number
  total: number
  page: KbWikiPage
}

type KbWikiPromptPage = KbWikiPage & { autoBody?: string }

/** 构造 Wiki 页面的 LLM 提示词；规则文件会直接进入系统提示。 */
export function buildKbWikiAiPrompt(page: KbWikiPromptPage, rules: string, zh = true): { system: string; user: string } {
  const citations = (page.citations || []).map((c, i) =>
    `[${i + 1}] 文件：${c.file || '未命名'}；切片：${c.blockId}\n${c.quote}`,
  ).join('\n\n')
  const system = `你是 AI-KM 的 Wiki 编辑，只负责基于引用材料整理已有知识。必须严格遵守以下规则：\n\n${rules}`
  const user = [
    `请重写以下 Wiki 页面正文。只输出完整 Markdown 正文，不要输出思路或解释。`,
    `## 页面\n标题：${page.title}\n类型：${page.kind}`,
    `## 自动装配的骨架（可参考结构，但事实仍以引用材料为准）\n${page.autoBody || page.body}`,
    `## 唯一可用的引用材料\n${citations || '（本页没有切片引用，不得添加任何新事实）'}`,
    `要求：每个事实性句子末尾保留对应的 [n] 引用；不要添加引用材料之外的信息；引用不足时明确写“资料不足”；保留“引用切片”部分。`,
    zh
      ? '关系类型使用当前系统语言的显示名（如“组成部分”“关联”），不要输出 part_of、contains、uses、related_to 等内部 code。'
      : 'Use the localized display name for relation types (e.g. "part of", "related to") and never output internal codes such as part_of, contains, uses or related_to.',
  ].join('\n\n')
  return { system, user }
}

/** 生成一页 Wiki 正文并通过硬性引用校验；不通过时抛错，调用方不得保存。 */
export async function generateKbWikiPageWithAi(
  page: KbWikiPromptPage,
  generateText: (system: string, user: string) => Promise<string>,
  rules: string,
  zh: boolean,
): Promise<string> {
  const { system, user } = buildKbWikiAiPrompt(page, rules, zh)
  const text = await generateText(system, user)
  if (!text || !text.trim()) throw new Error(zh ? '模型返回了空内容' : 'The model returned empty content')
  const citationCheck = validateKbWikiGeneratedText(text, page.citations?.length || 0)
  if (!citationCheck.ok) {
    throw new Error(citationCheck.unknown.length
      ? (zh
        ? `模型引用了不存在的材料编号 ${citationCheck.unknown.map((n) => `[${n}]`).join(' ')}，已拒绝保存。`
        : `The model cited missing material numbers ${citationCheck.unknown.map((n) => `[${n}]`).join(' ')}, so the result was not saved.`)
      : (zh
        ? '模型没有在正文中保留任何 [n] 切片引用，已拒绝保存。请调整规则或换一个模型后重试。'
        : 'The model returned no [n] slice citations, so the result was not saved. Adjust the rules or try another model.'))
  }
  return text.trim()
}

/** 编译 Wiki 页；默认只处理来源变化页，onlyMissing=true 时只处理从未生成过的页面。 */
export async function compileKbWikiPages(opts: {
  kbKey: string
  pages: KbWikiPage[]
  generateText: (system: string, user: string) => Promise<string>
  zh?: boolean
  rules?: string
  onProgress?: (progress: KbWikiCompileProgress) => void
  shouldCancel?: () => boolean
  /** true：只编译还没有任何 AI/人工修订内容的页面，已有内容绝不重算 */
  onlyMissing?: boolean
}): Promise<KbWikiCompileResult> {
  const zh = opts.zh !== false
  const onlyMissing = opts.onlyMissing === true
  const changed = onlyMissing
    ? opts.pages.filter((page) => page.citations?.length && !getWikiOverride(opts.kbKey, page.id))
    : findChangedWikiPages(opts.kbKey, opts.pages)
  const rules = opts.rules ?? getWikiRules(opts.kbKey).text
  const result: KbWikiCompileResult = {
    changed: changed.length,
    updated: 0,
    protectedManual: 0,
    skippedNoCitation: 0,
    failed: 0,
    errors: [],
  }
  for (let i = 0; i < changed.length; i++) {
    if (opts.shouldCancel?.()) break
    const page = changed[i]
    const override = getWikiOverride(opts.kbKey, page.id)
    if (override?.origin === 'manual') {
      recordGeneratedWikiPages(opts.kbKey, [page])
      result.protectedManual++
      opts.onProgress?.({ index: i + 1, total: changed.length, page })
      continue
    }
    if (!page.citations?.length) {
      recordGeneratedWikiPages(opts.kbKey, [page])
      result.skippedNoCitation++
      opts.onProgress?.({ index: i + 1, total: changed.length, page })
      continue
    }
    try {
      const text = await generateKbWikiPageWithAi(page, opts.generateText, rules, zh)
      saveWikiRevision(
        opts.kbKey,
        page.id,
        text,
        page.sourceHash,
        zh ? 'AI 生成' : 'AI generated',
        page.body,
        'ai',
      )
      recordGeneratedWikiPages(opts.kbKey, [page])
      result.updated++
    } catch (e: any) {
      result.failed++
      result.errors.push(`${page.title || page.id}: ${String(e?.message || e || '')}`)
    }
    opts.onProgress?.({ index: i + 1, total: changed.length, page })
  }
  if (changed.length) {
    const skippedText = result.skippedNoCitation
      ? (zh ? `，跳过无引用 ${result.skippedNoCitation} 页` : `, ${result.skippedNoCitation} page(s) without citations skipped`)
      : ''
    const failedText = result.failed
      ? (zh ? `，失败 ${result.failed} 页` : `, ${result.failed} failed`)
      : ''
    appendWikiLog(opts.kbKey, {
      action: 'sync',
      detail: zh
        ? `${onlyMissing ? '缺失编译' : '增量同步'}：${onlyMissing ? '未生成' : '受影响'} ${changed.length} 页，AI 更新 ${result.updated} 页，保护人工页 ${result.protectedManual} 页${skippedText}${failedText}`
        : `${onlyMissing ? 'Missing pages' : 'Incremental sync'}: ${changed.length} ${onlyMissing ? 'uncompiled' : 'affected'}, ${result.updated} AI-updated, ${result.protectedManual} manual protected${skippedText}${failedText}`,
    })
  }
  return result
}

/** 只更新来源变化的 Wiki 页（人工修订页保护，失败页不提交缓存）。 */
export async function compileChangedKbWikiPages(
  opts: Omit<Parameters<typeof compileKbWikiPages>[0], 'onlyMissing'>,
): Promise<KbWikiCompileResult> {
  return compileKbWikiPages({ ...opts, onlyMissing: false })
}

/** 只编译尚未生成过 AI/人工内容的页面；已有内容不会被重新生成。 */
export async function compileMissingKbWikiPages(
  opts: Omit<Parameters<typeof compileKbWikiPages>[0], 'onlyMissing'>,
): Promise<KbWikiCompileResult> {
  return compileKbWikiPages({ ...opts, onlyMissing: true })
}
