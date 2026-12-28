/**
 * toolbarWheel.ts — 收起的横向工具栏使用鼠标滚轮平移
 *
 * 知识库各视图的 `.kt-toolbar` 在窄屏下横向溢出。滚动条已隐藏，
 * 这里把落在工具栏上的纵向滚轮映射为横向滚动；到达两端后不再拦截，
 * 让页面继续正常纵向滚动。
 */

export function installToolbarWheelScroll(): void {
  if (typeof document === 'undefined') return
  const flag = '__aikmToolbarWheelInstalled'
  if ((window as any)[flag]) return
  ;(window as any)[flag] = true

  document.addEventListener('wheel', (event: WheelEvent) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey) return
    const target = event.target as Element | null
    const toolbar = target?.closest?.('.kt-toolbar') as HTMLElement | null
    if (!toolbar) return
    if (toolbar.scrollWidth <= toolbar.clientWidth + 1) return

    const raw = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
    if (!raw) return
    // Firefox 的行/页滚动按滚动容器宽度换算成像素
    const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? Math.max(1, toolbar.clientWidth) : 1
    const delta = raw * scale
    const atStart = toolbar.scrollLeft <= 0
    const atEnd = toolbar.scrollLeft + toolbar.clientWidth >= toolbar.scrollWidth - 1
    if ((delta < 0 && atStart) || (delta > 0 && atEnd)) return

    event.preventDefault()
    toolbar.scrollLeft += delta
  }, { passive: false, capture: true })
}
