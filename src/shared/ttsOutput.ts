/**
 * ttsOutput.ts — 语音合成工具的共享约束与输出格式映射。
 */

/** 单次合成的文本上限：长配音请按镜头/段落分批生成，再用 FFmpeg 拼接。 */
export const TTS_TOOL_MAX_TEXT_CHARS = 4000

/** 已知音频扩展名（用于修正调用方给的错误后缀）。 */
export const TTS_AUDIO_EXTENSIONS = ['wav', 'mp3', 'ogg', 'opus', 'aac', 'flac', 'pcm', 'm4a', 'webm'] as const

/** 按 MIME / format 推断实际可播放的扩展名。 */
export function ttsExtensionFor(mime: unknown, format: unknown): string {
  const m = String(mime || '').toLowerCase()
  const f = String(format || '').toLowerCase()
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3'
  if (m.includes('wav') || f === 'wav') return 'wav'
  if (m.includes('ogg') || m.includes('opus') || f === 'ogg' || f === 'opus') return 'ogg'
  if (m.includes('aac') || f === 'aac') return 'aac'
  if (m.includes('flac') || f === 'flac') return 'flac'
  if (m.includes('webm')) return 'webm'
  if (m.includes('mp4') || f === 'm4a') return 'm4a'
  if (f === 'pcm' || m.includes('l16')) return 'pcm'
  return 'wav'
}

/** MIME → 短 format 名（Qwen3 的返回值有时只有 MIME）。 */
export function ttsFormatFromMime(mime: unknown): string {
  const ext = ttsExtensionFor(mime, '')
  return ext === 'ogg' ? 'ogg' : ext
}
