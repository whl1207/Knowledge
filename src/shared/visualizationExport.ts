/**
 * visualizationExport.ts — 可视化卡片导出（PNG / 独立 HTML）的共享约定。
 *
 * 纯函数与类型放在这里：主进程用它生成文件名、规划整页截图尺寸，渲染层用它
 * 描述 IPC 载荷，自测直接覆盖这些边界；本文件不依赖 Node / Electron。
 */

import type { VisualizationTheme } from './visualizationDocument'

export type VisualizationExportFormat = 'png' | 'html'

/** 图片导出高度上限：与卡片渲染的最大高度保持一致，避免生成极端长图。 */
export const VISUALIZATION_EXPORT_MAX_IMAGE_HEIGHT = 30000
/** 单张图片的像素上限：控制截图与 PNG 编码的内存占用。 */
export const VISUALIZATION_EXPORT_MAX_PIXELS = 40_000_000
/** Chromium 截图/画布的安全边长上限。 */
export const VISUALIZATION_EXPORT_MAX_IMAGE_DIMENSION = 32000
export const VISUALIZATION_EXPORT_WIDTH_MIN = 320
export const VISUALIZATION_EXPORT_WIDTH_MAX = 1280
const SCALE_MIN = 1
const SCALE_MAX = 2

export interface VisualizationExportPayload {
  format: VisualizationExportFormat
  chatId: string
  id: string
  sessionId?: string
  title?: string
  theme: VisualizationTheme
  zh?: boolean
  /** 卡片当前显示宽度（CSS px）；未提供时主进程按 736 处理 */
  width?: number
}

export interface VisualizationExportResult {
  success: boolean
  /** 用户取消了另存为对话框 */
  canceled?: boolean
  path?: string
  /** 图片的像素尺寸（CSS 宽高 × 缩放） */
  width?: number
  height?: number
  /** 页面高于 30000px，只导出了上部内容 */
  truncated?: boolean
}

/** 生成可用作文件名的片段：过滤路径分隔符 / 控制字符 / Windows 保留名。 */
export function sanitizeVisualizationExportName(
  value: unknown,
  fallback = 'visualization',
  maxLength = 60,
): string {
  const cleaned = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/^[._\s]+|[._\s]+$/g, '')
  const truncated = Array.from(cleaned).slice(0, Math.max(1, maxLength)).join('')
  const safe = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(truncated) ? `_${truncated}` : truncated
  return safe || fallback
}

/** 另存为对话框的默认文件名。 */
export function visualizationExportFileName(title: unknown, format: VisualizationExportFormat): string {
  const extension = format === 'png' ? 'png' : 'html'
  return `${sanitizeVisualizationExportName(title)}.${extension}`
}

export interface VisualizationCapturePlan {
  /** 截取的 CSS 宽度（已夹取到安全范围） */
  width: number
  /** 截取的 CSS 高度（已按 30000px 截断） */
  height: number
  /** 输出像素相对 CSS 的缩放倍率（1–2） */
  scale: number
  /** 原页面高度超过上限、只截取上部 */
  truncated: boolean
}

/**
 * 规划整页截图的尺寸与倍率：
 * - 高度夹到 30000 CSS px；
 * - 优先 2x（接近高分屏），但总像素不超过 4000 万、边长不超过 32000px；
 * - 短图保持 2x，极长图自动降低倍率直到 1x，避免截图接口被超大画布拖死。
 */
export function planVisualizationCapture(width: number, height: number): VisualizationCapturePlan {
  const rawWidth = Number(width)
  const rawHeight = Number(height)
  const safeWidth = Math.min(
    VISUALIZATION_EXPORT_WIDTH_MAX,
    Math.max(VISUALIZATION_EXPORT_WIDTH_MIN, Number.isFinite(rawWidth) && rawWidth > 0 ? Math.round(rawWidth) : 736),
  )
  const safeHeight = Number.isFinite(rawHeight) && rawHeight > 0 ? Math.ceil(rawHeight) : 0
  if (!safeHeight) return { width: safeWidth, height: 0, scale: SCALE_MIN, truncated: false }
  const cappedHeight = Math.min(VISUALIZATION_EXPORT_MAX_IMAGE_HEIGHT, safeHeight)
  const pixelBudget = Math.sqrt(VISUALIZATION_EXPORT_MAX_PIXELS / Math.max(1, safeWidth * cappedHeight))
  const dimensionBudget = VISUALIZATION_EXPORT_MAX_IMAGE_DIMENSION / Math.max(safeWidth, cappedHeight)
  let scale = Math.min(SCALE_MAX, pixelBudget, dimensionBudget)
  if (!Number.isFinite(scale) || scale <= 0) scale = SCALE_MIN
  // 保留两位小数，向下取整避免输出像素越界；始终不低于 1x（宽高上限本身已能容纳 1x）。
  scale = Math.max(SCALE_MIN, Math.floor(scale * 100) / 100)
  return {
    width: safeWidth,
    height: cappedHeight,
    scale,
    truncated: safeHeight > cappedHeight,
  }
}
