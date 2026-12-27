/**
 * 语义/结构切片的前处理、相似度分组与合并规则（纯逻辑，可独立自测）。
 *
 * 核心约束：
 *  - 标题必须属于“它下面的内容”，不能被短段落合并逻辑吞进上一个切片；
 *  - 连续多级标题与紧随其后的公式一起向后绑定正文；
 *  - display math（$$…$$ / \[…\]）与代码围栏是原子块，不能按空行拆碎；
 *  - 独立公式、表格前后的说明文字应保持在同一片段附近，语义分组后再合并小片段。
 */

interface FenceState { char: string; len: number }
type MathState = '$$' | '\\[' | null

function trimBlankLines(lines: string[]): string[] {
  return lines.filter((l) => l.trim().length > 0)
}

function isSetextUnderline(line: string): boolean {
  return /^\s*(?:={3,}|-{3,})\s*$/.test(line)
}

function isHeadingLikeLine(line: string): boolean {
  const s = line.trim()
  if (!s) return false
  if (/^#{1,6}\s+\S/.test(s)) return true
  if (/^【[^】]{1,40}】$/.test(s)) return true
  if (/^\*\*[^*]{1,60}\*\*$/.test(s)) return true
  if (/^第[一二三四五六七八九十百千万两0-9]+(章|节|篇|部分|条|部|讲|课)(?:\s|[:：、.．]|$)/.test(s)) return true
  if (/^[一二三四五六七八九十百]+[、.．]\s*\S/.test(s)) return true
  if (/^\d+(?:\.\d+)+[、.．:]?\s*\S/.test(s)) return true
  if (/^\d+[、.．)]\s*\S/.test(s)) return true
  if (/^[（(](?:\d+|[一二三四五六七八九十]+)[）)]\s*\S/.test(s)) return true
  // 纯标题不应是完整长句；带句末标点的短句不当作标题。
  if (s.length <= 40 && !/[。！？.!?；;，,]$/.test(s) && /^[A-Za-z][、.．]\s*\S/.test(s)) return true
  return false
}

/** 候选块是否以标题开头（可能后面已经跟着正文）。 */
export function semanticStartsWithHeading(paragraph: string): boolean {
  const lines = trimBlankLines(String(paragraph || '').split(/\r?\n/))
  if (!lines.length) return false
  const first = lines[0].trim()
  if (/^#{1,6}\s+\S/.test(first) || isHeadingLikeLine(first)) return true
  if (lines.length >= 2 && isSetextUnderline(lines[1]) && lines[0].trim().length <= 100) return true
  return false
}

/** 段落本身只是一个标题（没有跟随正文）。 */
export function semanticHeadingOnly(paragraph: string): boolean {
  const lines = trimBlankLines(String(paragraph || '').split(/\r?\n/))
  if (lines.length === 1) return isHeadingLikeLine(lines[0])
  if (lines.length === 2 && lines[0].trim().length <= 100 && isSetextUnderline(lines[1])) return true
  return false
}

function countDollarDollars(line: string): number {
  let count = 0
  for (let i = 0; i < line.length - 1; i++) {
    if (line[i] === '$' && line[i + 1] === '$' && (i === 0 || line[i - 1] !== '\\')) {
      count++
      i++
    }
  }
  return count
}

function fenceOpener(line: string): FenceState | null {
  const m = line.match(/^\s*(`{3,}|~{3,})/)
  return m ? { char: m[1][0], len: m[1].length } : null
}

function updateProtectedState(
  line: string,
  state: { fence: FenceState | null; math: MathState },
): void {
  if (state.fence) {
    const m = line.match(/^\s*(`{3,}|~{3,})/)
    if (m && m[1][0] === state.fence.char && m[1].length >= state.fence.len) state.fence = null
    return
  }
  if (state.math === '$$') {
    if (countDollarDollars(line) % 2 === 1) state.math = null
    return
  }
  if (state.math === '\\[') {
    if (line.includes('\\]')) state.math = null
    return
  }
  const fence = fenceOpener(line)
  if (fence) { state.fence = fence; return }
  if (countDollarDollars(line) % 2 === 1) { state.math = '$$'; return }
  if (/^\s*\\\[/.test(line) && !line.includes('\\]')) state.math = '\\['
}

/** 按空行拆分 Markdown 顶层块，但绝不拆开代码围栏、$$ 公式块或 \[…\] 块。 */
export function splitMarkdownTopLevelBlocks(content: string): string[] {
  const normalized = String(content || '').replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  const state: { fence: FenceState | null; math: MathState } = { fence: null, math: null }
  const blocks: string[] = []
  let buf: string[] = []
  const flush = () => {
    const text = buf.join('\n').trim()
    if (text) blocks.push(text)
    buf = []
  }
  for (const line of lines) {
    const protectedBefore = !!state.fence || !!state.math
    if (!protectedBefore && !line.trim()) { flush(); continue }
    buf.push(line)
    updateProtectedState(line, state)
  }
  flush()
  return blocks
}

function stripDisplayMath(text: string): string {
  return String(text || '')
    .replace(/\$\$[\s\S]*?\$\$/g, ' ')
    .replace(/\\\[[\s\S]*?\\\]/g, ' ')
}

/** 该块是否只由 display math 组成（没有可独立成节的自然语言）。 */
export function semanticIsDisplayMathOnly(paragraph: string): boolean {
  const text = String(paragraph || '').trim()
  if (!text) return false
  if (!/\$\$|\\\[/.test(text)) return false
  return stripDisplayMath(text).trim().length === 0
}

/** 该块是否只有标题 + 公式（标题后的正文还没有出现），此时应继续向后绑定正文。 */
function semanticLeadOnly(paragraph: string): boolean {
  const lines = trimBlankLines(String(paragraph || '').split(/\r?\n/))
  let i = 0
  while (i < lines.length && /^#{1,6}\s+\S/.test(lines[i].trim())) i++
  if (i === 0) return false
  return stripDisplayMath(lines.slice(i).join('\n')).trim().length === 0
}

function isAtomicStructuredBlock(block: string): boolean {
  const t = String(block || '').trim()
  if (!t) return false
  return semanticIsDisplayMathOnly(t) || /^(`{3,}|~{3,})/.test(t) || t.startsWith('\\[')
}

function semanticSplitSentences(text: string): string[] {
  // 不吞掉句末空白：英文句子重新拼接时仍保留词间空格。
  return text.split(/(?<=[。！？!?；;])/).filter((s) => s.trim().length > 0)
}

function hardSplitText(text: string, maxChars: number): string[] {
  const out: string[] = []
  const limit = Math.max(1, maxChars)
  for (let k = 0; k < text.length; k += limit) out.push(text.slice(k, k + limit))
  return out.filter((x) => x.length > 0)
}

function splitPlainSentences(text: string, maxChars: number): string[] {
  const sentences = semanticSplitSentences(text)
  const out: string[] = []
  let buf = ''
  for (const s of sentences) {
    if ((buf + s).length <= maxChars) {
      buf += s
      continue
    }
    if (buf.trim()) out.push(buf.trim())
    if (s.length > maxChars) {
      const parts = hardSplitText(s, maxChars)
      for (let i = 0; i < parts.length - 1; i++) out.push(parts[i])
      buf = parts[parts.length - 1] || ''
    } else {
      buf = s
    }
  }
  if (buf.trim()) out.push(buf.trim())
  return out
}

/** 单个块内含公式/代码但没有空行分隔时，按行切并保持公式/代码整体。 */
function splitLinesPreserveProtected(text: string, maxChars: number): string[] {
  const state: { fence: FenceState | null; math: MathState } = { fence: null, math: null }
  const lines = text.split('\n')
  const out: string[] = []
  let buf = ''
  const flush = () => {
    if (!buf.trim()) { buf = ''; return }
    if (buf.length > maxChars) out.push(...hardSplitText(buf.trim(), maxChars))
    else out.push(buf.trim())
    buf = ''
  }
  for (const line of lines) {
    const protectedBefore = !!state.fence || !!state.math
    const next = buf ? buf + '\n' + line : line
    if (!protectedBefore && next.length > maxChars) {
      flush()
      if (line.length > maxChars) out.push(...splitPlainSentences(line, maxChars))
      else buf = line
    } else {
      buf = next
    }
    updateProtectedState(line, state)
  }
  flush()
  return out.filter((p) => p.trim().length > 0)
}

/** 超长片段重切：优先按顶层块打包；公式/代码原子块不按句子拆开。 */
export function splitLongSemanticBlock(text: string, maxChars: number): string[] {
  const t = String(text || '').trim()
  if (!t) return []
  if (t.length <= maxChars) return [t]
  const blocks = splitMarkdownTopLevelBlocks(t)
  if (blocks.length > 1) return packBlocks(blocks, maxChars)
  if (isAtomicStructuredBlock(t)) return hardSplitText(t, maxChars)
  if (t.includes('$$') || t.includes('\\[') || /^\s*(`{3,}|~{3,})/m.test(t)) return splitLinesPreserveProtected(t, maxChars)
  return splitPlainSentences(t, maxChars)
}

function packBlocks(blocks: string[], maxChars: number): string[] {
  const out: string[] = []
  let buf = ''
  let lead = ''
  const flush = () => { if (buf.trim()) out.push(buf.trim()); buf = '' }
  for (const raw of blocks) {
    const b = String(raw || '').trim()
    if (!b) continue
    if (semanticHeadingOnly(b)) {
      if (buf && buf.length + 2 + b.length <= maxChars) {
        buf += '\n\n' + b
        continue
      }
      flush()
      lead = lead ? lead + '\n\n' + b : b
      continue
    }
    const leadPrefix = lead ? lead + '\n\n' : ''
    if (b.length + leadPrefix.length <= maxChars) {
      const withLead = leadPrefix + b
      lead = ''
      if (!buf) buf = withLead
      else if (buf.length + 2 + withLead.length <= maxChars) buf += '\n\n' + withLead
      else { flush(); buf = withLead }
      continue
    }
    flush()
    const prefixLen = leadPrefix.length
    lead = ''
    const budget = Math.max(1, maxChars - prefixLen)
    const parts = splitOversizedPreserve(b, budget)
    if (!parts.length) continue
    buf = prefixLen ? leadPrefix + parts[0] : parts[0]
    for (let i = 1; i < parts.length; i++) {
      out.push(buf)
      buf = parts[i]
    }
  }
  if (lead) {
    if (buf && buf.length + 2 + lead.length <= maxChars) buf += '\n\n' + lead
    else { flush(); buf = lead }
  }
  flush()
  return out.filter((p) => p.trim().length > 0)
}

/** 把顶层块按 maxChars 打包，保留标题、公式与前后文的相邻关系。 */
function prepareSemanticBlocks(content: string): string[] {
  const raw = splitMarkdownTopLevelBlocks(content)
  if (!raw.length) return []
  const glued: string[] = []
  for (let i = 0; i < raw.length; i++) {
    let cur = raw[i]
    if (semanticHeadingOnly(cur)) {
      while (i + 1 < raw.length) {
        const next = raw[i + 1]
        cur += '\n\n' + next
        i++
        // 连续多级标题、标题后的独立公式继续向后找第一段正文；遇到正文即停止
        if (semanticHeadingOnly(next) || semanticIsDisplayMathOnly(next)) continue
        break
      }
    }
    glued.push(cur)
  }
  // 独立公式块向前绑定说明文字；文档开头没有前文时向后绑定
  const attached: string[] = []
  let pendingMath = ''
  for (const c of glued) {
    if (semanticIsDisplayMathOnly(c)) {
      if (attached.length) attached[attached.length - 1] += '\n\n' + c
      else pendingMath = pendingMath ? pendingMath + '\n\n' + c : c
    } else {
      attached.push(pendingMath ? pendingMath + '\n\n' + c : c)
      pendingMath = ''
    }
  }
  if (pendingMath) {
    if (attached.length) attached[attached.length - 1] += '\n\n' + pendingMath
    else attached.push(pendingMath)
  }
  return attached
}

function splitOversizedPreserve(text: string, maxChars: number): string[] {
  const t = String(text || '').trim()
  if (!t) return []
  if (t.length <= maxChars) return [t]
  const blocks = splitMarkdownTopLevelBlocks(t)
  if (blocks.length > 1) return packBlocks(blocks, maxChars)
  if (isAtomicStructuredBlock(t)) return hardSplitText(t, maxChars)
  if (t.includes('$$') || t.includes('\\[') || /^\s*(`{3,}|~{3,})/m.test(t)) return splitLinesPreserveProtected(t, maxChars)
  return splitPlainSentences(t, maxChars)
}

/**
 * 语义切片的候选段落准备：
 * 1. 顶层块切分（保护代码/公式）；
 * 2. 标题只向后绑定正文，标题后的公式继续跟随；
 * 3. 公式块不独立，绑定相邻说明；
 * 4. 合并过短的非标题段落；超长块按安全边界拆。
 */
export function prepareSemanticCandidates(content: string, maxChars: number): string[] {
  const attached = prepareSemanticBlocks(content)
  if (!attached.length) return []
  const merged: string[] = []
  for (const c of attached) {
    const prev = merged[merged.length - 1]
    if (prev && !semanticStartsWithHeading(c) && (semanticLeadOnly(prev) || prev.length < 80 || c.length < 40)) {
      merged[merged.length - 1] = prev + '\n\n' + c
    } else {
      merged.push(c)
    }
  }
  const finalCandidates: string[] = []
  for (const m of merged) {
    if (m.length > maxChars * 1.5) finalCandidates.push(...splitOversizedPreserve(m, maxChars))
    else finalCandidates.push(m)
  }
  return finalCandidates.filter((p) => p.trim().length > 0)
}

/** 结构策略：按标题、公式与顶层块打包到大小上限，不依赖嵌入相似度。 */
export function splitStructuredMarkdown(content: string, maxChars: number): string[] {
  const blocks = prepareSemanticBlocks(content)
  if (!blocks.length) return []
  return packBlocks(blocks, Math.max(1, maxChars))
}

/**
 * 根据相邻候选块的余弦相似度分组。阈值/局部最小区间规则与原实现一致；
 * 每段的第一个候选只会开启新切片，不会回到前一个切片。
 */
export function groupSemanticCandidates(candidates: string[], sims: number[], threshold: number): string[] {
  if (candidates.length <= 1) return [...candidates]
  const boundaries = new Set<number>()
  for (let i = 0; i < sims.length; i++) {
    if (sims[i] < threshold) {
      const left = i > 0 ? sims[i - 1] : Infinity
      const right = i < sims.length - 1 ? sims[i + 1] : Infinity
      if (sims[i] <= left && sims[i] <= right) boundaries.add(i + 1)
      else if (sims[i] < threshold * 0.95) boundaries.add(i + 1)
    }
  }
  const result: string[] = []
  let start = 0
  for (const b of Array.from(boundaries).sort((a, b) => a - b)) {
    if (b <= start || b >= candidates.length) continue
    result.push(candidates.slice(start, b).join('\n\n'))
    start = b
  }
  if (start < candidates.length) result.push(candidates.slice(start).join('\n\n'))
  return result.filter((p) => p.trim().length > 0)
}

/**
 * 相似度分组后的粒度收敛：
 *  - 前一片段太短时优先向后吸收内容；
 *  - 当前片段太短且不以标题开头时优先并回前一片段；
 *  - 合并后不超过 maxChars；最后一片过短时回并（孤立标题除外）。
 */
export function mergeSemanticChunks(chunks: string[], minChars: number, maxChars: number): string[] {
  const out: string[] = []
  for (const raw of chunks || []) {
    const cur = String(raw || '').trim()
    if (!cur) continue
    if (!out.length) { out.push(cur); continue }
    const prev = out[out.length - 1]
    const combined = prev.length + 2 + cur.length
    if (prev.length < minChars && combined <= maxChars) {
      out[out.length - 1] = prev + '\n\n' + cur
      continue
    }
    if (cur.length < minChars && !semanticStartsWithHeading(cur) && combined <= maxChars) {
      out[out.length - 1] = prev + '\n\n' + cur
      continue
    }
    out.push(cur)
  }
  if (out.length > 1) {
    const last = out[out.length - 1]
    const prev = out[out.length - 2]
    // 末尾小片段（即使以标题开头，只要标题后还有正文）回并到前一篇，避免留下孤立碎片；
    // 完全孤立的末尾标题仍保留，避免把标题错误归到上一个主题。
    if (last.length < minChars && !semanticHeadingOnly(last) && prev.length + 2 + last.length <= maxChars) {
      out[out.length - 2] = prev + '\n\n' + last
      out.pop()
    }
  }
  return out
}
