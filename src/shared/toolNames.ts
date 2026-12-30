/**
 * toolNames.ts — 工具拆分后的旧名称兼容映射。
 *
 * 旧的 `tts` 工具同时承担“直接播报”和“保存音频文件”，现已拆成
 * `tts_speak` / `tts_save`。旧存档（全局白名单、预设、聊天级工具掩码）
 * 读到 `tts` 时展开成两个新工具，避免升级后静默失去语音能力。
 */

export const TTS_SPEAK_TOOL = 'tts_speak'
export const TTS_SAVE_TOOL = 'tts_save'
export const TTS_TOOL_NAMES = [TTS_SPEAK_TOOL, TTS_SAVE_TOOL] as const

/** 单个旧工具名 → 当前工具名列表（普通工具原样返回）。 */
export function expandLegacyToolName(name: string): string[] {
  return name === 'tts' ? [...TTS_TOOL_NAMES] : [name]
}

/** 展开并去重，保持原有顺序。 */
export function expandLegacyToolNames(names: readonly unknown[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of names || []) {
    const name = String(raw ?? '').trim()
    if (!name) continue
    for (const expanded of expandLegacyToolName(name)) {
      if (seen.has(expanded)) continue
      seen.add(expanded)
      out.push(expanded)
    }
  }
  return out
}
