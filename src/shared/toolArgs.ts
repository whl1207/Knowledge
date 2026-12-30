/**
 * 工具参数原始文本 → UI 展示用值。
 *
 * 完整 JSON 解析为对象（visualize 等工具据此读取 htmlChars 等摘要）；
 * 还没闭合的 JSON 或非 JSON 片段保留原始字符串，交给前端流式提取字段。
 * 非增量网关可能在首个参数事件里就给出整段 JSON，必须同样立即解析，
 * 否则工具卡会一直显示空参数。
 */
export function parseToolArgsSnapshot(raw: string): unknown {
  const text = String(raw || '')
  if (!text) return ''
  try { return JSON.parse(text) } catch { return text }
}
