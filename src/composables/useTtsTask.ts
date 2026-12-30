/**
 * useTtsTask.ts — 渲染层 TTS 任务：为主进程 `tts_speak` / `tts_save` 工具按当前设置合成音频。
 *
 * 播放走 store.tts（TTSManager，支持全部引擎）；导出文件走 synthesizeTtsAudio，
 * 返回 base64 供主进程写盘。这样主进程无需读取渲染层的语音设置。
 */

import { synthesizeTtsAudio } from '@/services/tts/synthesize'
import { TTS_TOOL_MAX_TEXT_CHARS, ttsExtensionFor } from '@/shared/ttsOutput'
import { bytesToBase64 } from '@/shared/base64'

export async function handleTtsTask(payload: any): Promise<{ ok: boolean; value?: any; error?: string }> {
  const text = String(payload?.text || '').trim()
  if (!text) return { ok: false, error: 'text 不能为空' }
  if (text.length > TTS_TOOL_MAX_TEXT_CHARS) {
    return { ok: false, error: `文本过长（${text.length} 字），单次上限 ${TTS_TOOL_MAX_TEXT_CHARS} 字；请按镜头/段落分批合成，再用 FFmpeg 拼接。` }
  }
  const action = payload?.action === 'speak' ? 'speak' : 'save'
  // 动态导入：任务运行在渲染层，store 的初始化始终发生在应用启动之后。
  const { usestore } = await import('@/store')
  const store = usestore()
  const ttsConfig = (store.AIconfig as any)?.tts || {}
  const engine = String(ttsConfig.type || '')

  if (action === 'speak') {
    try {
      store.tts(text)
      return { ok: true, value: { action, engine, queued: true } }
    } catch (e: any) {
      return { ok: false, error: `开始朗读失败：${e?.message || String(e)}` }
    }
  }

  try {
    const speed = Number(payload?.speed)
    const sid = Number(payload?.sid)
    const result = await synthesizeTtsAudio(ttsConfig, text, {
      ...(String(payload?.voice || '').trim() ? { voice: String(payload.voice).trim() } : {}),
      ...(Number.isFinite(speed) && speed > 0 ? { speed } : {}),
      ...(String(payload?.lang || '').trim() ? { lang: String(payload.lang).trim() } : {}),
      ...(Number.isFinite(sid) ? { sid } : {}),
    })
    return {
      ok: true,
      value: {
        action,
        engine: result.engine,
        mime: result.mime,
        format: result.format,
        extension: ttsExtensionFor(result.mime, result.format),
        bytes: result.bytes.byteLength,
        audioBase64: bytesToBase64(result.bytes),
      },
    }
  } catch (e: any) {
    return { ok: false, error: `语音合成失败：${e?.message || String(e)}` }
  }
}
