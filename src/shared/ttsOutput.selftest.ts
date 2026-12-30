/**
 * ttsOutput.selftest.ts — TTS 工具输出格式映射自测
 */

import { TTS_TOOL_MAX_TEXT_CHARS, ttsExtensionFor, ttsFormatFromMime } from './ttsOutput'

export interface TtsOutputSelfTestCase {
  name: string
  ok: boolean
  detail?: string
}

export function runTtsOutputSelfTest(): TtsOutputSelfTestCase[] {
  const cases: TtsOutputSelfTestCase[] = []
  const add = (name: string, ok: boolean, detail = '') => cases.push({ name, ok, detail })

  add('WAV / MP3 / OGG 扩展名按 MIME 或 format 推断',
    ttsExtensionFor('audio/wav', '') === 'wav'
      && ttsExtensionFor('audio/mpeg', '') === 'mp3'
      && ttsExtensionFor('', 'opus') === 'ogg'
      && ttsExtensionFor('audio/opus', '') === 'ogg')
  add('AAC / FLAC / PCM / M4A 也能正确推断',
    ttsExtensionFor('audio/aac', '') === 'aac'
      && ttsExtensionFor('audio/flac', '') === 'flac'
      && ttsExtensionFor('audio/L16', '') === 'pcm'
      && ttsExtensionFor('audio/mp4', '') === 'm4a')
  add('未知 MIME 回退 WAV；MIME 也能转短 format', ttsExtensionFor('', '') === 'wav' && ttsFormatFromMime('audio/mpeg') === 'mp3')
  add('单次文本有明确上限', TTS_TOOL_MAX_TEXT_CHARS > 0 && TTS_TOOL_MAX_TEXT_CHARS <= 10000, String(TTS_TOOL_MAX_TEXT_CHARS))
  return cases
}
