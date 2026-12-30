/**
 * previewTableLayout.ts — Markdown 阅读视图的表格列宽分配
 *
 * 浏览器默认的自动表格布局会把额外宽度几乎全部给内容最长的列，像
 * 「Original language / Chinese | 很长的一段译文」这种表，标签列会被压到
 * 只有一个单词那么宽。这里用与 Word 导出相近的「公平份额」思路：
 * - 内容能放下：每列保留自然宽，多余宽度均分；
 * - 内容超出容器：自然宽不超过公平份额的短列原样保留，剩余宽度按比例分给长列。
 *
 * 结果写成百分比 <colgroup> + table-layout:fixed，容器宽度变化时仍能保持比例。
 * 不依赖 Vue，可在组件 nextTick 后直接调用。
 */

const BLOCK_TAGS = new Set([
  'p', 'div', 'section', 'article', 'li', 'ul', 'ol', 'blockquote', 'pre',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'figure', 'figcaption', 'tr',
])

/**
 * 把容器的可用宽度分给各列（纯计算，单位任意，返回与输入同单位）。
 * 结果总和等于 available；列内容放不下时短列不会低于自己的自然宽。
 */
export function planPreviewColumnWidths(natural: number[], available: number): number[] {
  const count = natural.length
  if (!count) return []
  const avail = Math.max(1, Number(available) || 0)
  const safe = natural.map((v) => Math.max(1, Number(v) || 0))
  const total = safe.reduce((a, b) => a + b, 0)
  if (total <= avail) {
    const extra = (avail - total) / count
    return safe.map((v) => v + extra)
  }
  const fixed = new Array<boolean>(count).fill(false)
  let remaining = avail
  let open = count
  let changed = true
  while (changed && open > 0) {
    changed = false
    const fair = remaining / open
    for (let i = 0; i < count; i++) {
      if (fixed[i]) continue
      if (safe[i] <= fair) {
        fixed[i] = true
        remaining -= safe[i]
        open--
        changed = true
      }
    }
  }
  const openWeight = safe.reduce((sum, w, i) => sum + (fixed[i] ? 0 : w), 0)
  return safe.map((w, i) => {
    if (fixed[i]) return w
    return remaining * (openWeight > 0 ? w / openWeight : 1 / Math.max(1, open))
  })
}

let measureCanvas: HTMLCanvasElement | null = null
let measureCtx: CanvasRenderingContext2D | null = null

function measureCanvasText(text: string, el: Element): number {
  if (!text) return 0
  const cs = getComputedStyle(el)
  const font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
  try {
    if (!measureCanvas) measureCanvas = document.createElement('canvas')
    if (!measureCtx) measureCtx = measureCanvas.getContext('2d')
    if (!measureCtx) return text.length * 8
    measureCtx.font = font
    return measureCtx.measureText(text).width
  } catch {
    return text.length * 8
  }
}

/** 估算单元格在“不换行”时的最大行宽：优先用字体的真实测量，公式/图片用其实际渲染宽度。 */
function estimateCellNaturalWidth(cell: HTMLTableCellElement): number {
  let best = 0
  let cur = 0
  const flush = () => {
    if (cur > best) best = cur
    cur = 0
  }
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      const parent = node.parentElement || cell
      const text = node.textContent || ''
      if (text) cur += measureCanvasText(text, parent)
      return
    }
    if (node.nodeType !== 1) return
    const el = node as HTMLElement
    const tag = el.tagName.toLowerCase()
    if (tag === 'br') {
      flush()
      return
    }
    // MathJax 的无障碍 MathML 是隐藏的重复文本，不能算宽度
    if (tag === 'mjx-assistive-mml' || tag === 'script' || tag === 'style' || tag === 'template') return
    const style = getComputedStyle(el)
    if (style.display === 'none') return
    if (tag === 'mjx-container' || tag === 'svg' || tag === 'img') {
      const rect = el.getBoundingClientRect()
      const fallback = tag === 'img' ? 0 : measureCanvasText(el.textContent || '', el) || 40
      cur += rect.width > 0 ? rect.width : fallback
      return
    }
    if (BLOCK_TAGS.has(tag)) {
      flush()
      for (const child of Array.from(el.childNodes)) walk(child)
      flush()
      return
    }
    for (const child of Array.from(el.childNodes)) walk(child)
  }
  for (const child of Array.from(cell.childNodes)) walk(child)
  flush()
  const cs = getComputedStyle(cell)
  const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0) +
    (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0)
  return best + pad
}

/**
 * 给 root 内的 Markdown 表格写入 <colgroup> 百分比列宽。
 * 含合并单元格或已有 colgroup 的表格保持原样，避免破坏复杂表格。
 */
export function applyPreviewTableWidths(root: HTMLElement | null | undefined): void {
  if (!root) return
  const tables = Array.from(root.querySelectorAll<HTMLTableElement>('table'))
  for (const table of tables) {
    if (table.dataset.aikmTableLayout === '1') continue
    if (table.querySelector('colgroup')) continue
    const rows = Array.from(table.rows)
    if (!rows.length) continue
    const hasSpan = rows.some((row) => Array.from(row.cells).some((cell) => cell.colSpan > 1 || cell.rowSpan > 1))
    if (hasSpan) continue
    const colCount = rows.reduce((max, row) => Math.max(max, row.cells.length), 0)
    if (colCount < 2) continue
    const natural = new Array<number>(colCount).fill(0)
    for (const row of rows) {
      Array.from(row.cells).forEach((cell, index) => {
        if (index >= colCount) return
        natural[index] = Math.max(natural[index], estimateCellNaturalWidth(cell))
      })
    }
    const available = table.clientWidth || root.clientWidth || table.parentElement?.clientWidth || 0
    if (!(available > 0)) continue
    const widths = planPreviewColumnWidths(natural, available)
    const sum = widths.reduce((a, b) => a + b, 0)
    if (!(sum > 0)) continue
    const colgroup = document.createElement('colgroup')
    for (const w of widths) {
      const col = document.createElement('col')
      col.style.width = `${((w / sum) * 100).toFixed(3)}%`
      colgroup.appendChild(col)
    }
    table.insertBefore(colgroup, table.firstChild)
    table.style.tableLayout = 'fixed'
    table.style.width = '100%'
    table.dataset.aikmTableLayout = '1'
  }
}
