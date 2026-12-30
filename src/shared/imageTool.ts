/**
 * imageTool.ts — 生图工具的共享约束与输出格式映射。
 */

/** 单次工具调用最多落盘的图片数（服务端画廊可能累计，工具只取本次前几张）。 */
export const IMAGE_TOOL_MAX_RESULTS = 4
/** 单张生成图片的大小上限（超过请降低分辨率或让服务端压缩）。 */
export const IMAGE_TOOL_MAX_IMAGE_BYTES = 32 * 1024 * 1024
/** 单张参考图的大小上限（仅用于上传生图服务）。 */
export const IMAGE_TOOL_MAX_REF_BYTES = 20 * 1024 * 1024

/** MIME → 输出扩展名（生图服务通常返回 PNG）。 */
export function imageExtensionForMime(mime: unknown): string {
  const m = String(mime || '').toLowerCase()
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpg'
  if (m.includes('webp')) return 'webp'
  if (m.includes('gif')) return 'gif'
  if (m.includes('bmp')) return 'bmp'
  return 'png'
}

/** 按文件头识别常见图像格式（不信任服务端 Content-Type / 扩展名）。 */
export function sniffImageMimeBytes(bytes: Uint8Array): string | null {
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 6) {
    const head = String.fromCharCode(...bytes.subarray(0, 6))
    if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif'
  }
  if (bytes.length >= 12) {
    const riff = String.fromCharCode(...bytes.subarray(0, 4))
    const webp = String.fromCharCode(...bytes.subarray(8, 12))
    if (riff === 'RIFF' && webp === 'WEBP') return 'image/webp'
  }
  return null
}
