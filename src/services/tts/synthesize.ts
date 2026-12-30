/**
 * synthesize.ts — 把当前 TTS 设置合成为可保存的音频字节。
 *
 * 与播放队列共用同一批引擎配置，但返回原始字节而不是 blob URL，供
 * `tts_save` 工具生成音频文件。直接播放仍走 store.tts（TTSManager）。
 */

import { getPlatform, hasCapability } from '@/platform'
import { qwen3Synthesize, type Qwen3RequestConfig } from '@/services/tts/qwen3'
import { ttsFormatFromMime } from '@/shared/ttsOutput'

// TTS 配置（store 的 tts 对象）→ Qwen3 客户端参数
export function qwen3ConfigFrom(ttsConfig: any, timeoutMs: number): Qwen3RequestConfig {
  const q = ttsConfig?.qwen3 || {}
  const gs = q.gpustack || {}
  // GPUStack：地址 / 密钥 / 模型 / 音色都取 gpustack 子配置，不覆盖本地的 Qwen3-TTS 设置
  if (q.deploy === 'gpustack') {
    return {
      deploy: 'gpustack',
      base: gs.url || '',
      apiKey: gs.apiKey,
      model: gs.model,
      voice: gs.voice,
      lang: gs.lang || 'Auto',
      responseFormat: gs.responseFormat,
      speed: gs.speed ?? q.speed ?? ttsConfig?.rate,
      timeoutMs,
    }
  }
  return {
    deploy: 'local',
    base: ttsConfig?.url || '',
    protocol: q.protocol,
    voice: ttsConfig?.voice,
    lang: q.lang ?? ttsConfig?.language,
    modelType: q.modelType,
    speed: q.speed ?? ttsConfig?.rate,
    chunkSize: q.chunkSize,
    batch: q.batch,
    timeoutMs,
  }
}

export interface TtsSynthesisOptions {
  voice?: string
  speed?: number
  lang?: string
  /** ONNX Kokoro / Piper 的说话人 ID */
  sid?: number
}

export interface SynthesizedTtsAudio {
  bytes: Uint8Array
  mime: string
  format: string
  engine: string
}

function cloneConfig(config: any): any {
  try { return JSON.parse(JSON.stringify(config || {})) } catch { return { ...(config || {}) } }
}

function applyOverrides(cfg: any, opts: TtsSynthesisOptions): void {
  if (opts.voice) {
    cfg.voice = opts.voice
    if (cfg.qwen3?.gpustack) cfg.qwen3.gpustack.voice = opts.voice
  }
  if (opts.speed !== undefined && Number.isFinite(opts.speed)) {
    cfg.rate = opts.speed
    if (cfg.onnx) cfg.onnx.speed = opts.speed
    if (cfg.qwen3) {
      cfg.qwen3.speed = opts.speed
      if (cfg.qwen3.gpustack) cfg.qwen3.gpustack.speed = opts.speed
    }
  }
  if (opts.lang) {
    cfg.language = opts.lang
    if (cfg.onnx) cfg.onnx.lang = opts.lang
    if (cfg.qwen3) {
      cfg.qwen3.lang = opts.lang
      if (cfg.qwen3.gpustack) cfg.qwen3.gpustack.lang = opts.lang
    }
  }
  if (opts.sid !== undefined && Number.isFinite(opts.sid) && cfg.onnx) cfg.onnx.sid = opts.sid
}

function indexTts2FormatFromMime(mime: string): string {
  return ttsFormatFromMime(mime)
}

async function synthesizeIndexTts2(cfg: any, text: string): Promise<SynthesizedTtsAudio> {
  const raw = String(cfg?.url || '').trim()
  if (!raw) throw new Error('indexTTS2 服务地址未配置')
  const url = new URL(raw)
  url.searchParams.set('text', text)
  if (cfg.voice) url.searchParams.set('speaker', String(cfg.voice))
  if (cfg.language) url.searchParams.set('lang', String(cfg.language))
  if (cfg.emo) url.searchParams.set('emo', String(cfg.emo))
  if (cfg.weight) url.searchParams.set('weight', String(cfg.weight))
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 180000)
  try {
    const response = await fetch(url.toString(), {
      signal: controller.signal,
      headers: { Accept: 'audio/wav, audio/mpeg, audio/*', 'Content-Type': 'application/x-www-form-urlencoded' },
    })
    if (!response.ok) throw new Error(`indexTTS2 HTTP ${response.status} ${response.statusText}`)
    const mime = String(response.headers.get('content-type') || 'audio/wav').split(';')[0].trim() || 'audio/wav'
    const buffer = await response.arrayBuffer()
    if (!buffer.byteLength) throw new Error('indexTTS2 返回空音频')
    return {
      bytes: new Uint8Array(buffer),
      mime,
      format: indexTts2FormatFromMime(mime),
      engine: 'indexTTS2',
    }
  } catch (error: any) {
    if (error?.name === 'AbortError') throw new Error('indexTTS2 合成超时（180 秒）')
    throw error
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 按当前 TTS 设置合成音频字节。
 * `本地语音合成`（Web Speech / 系统朗读）没有音频文件输出，会直接报错并提示换引擎。
 */
export async function synthesizeTtsAudio(
  ttsConfig: any,
  text: string,
  opts: TtsSynthesisOptions = {},
): Promise<SynthesizedTtsAudio> {
  const input = String(text || '').trim()
  if (!input) throw new Error('文本不能为空')
  const cfg = cloneConfig(ttsConfig)
  applyOverrides(cfg, opts)
  const engine = String(cfg.type || '本地')

  if (engine === 'Kokoro' || engine === 'Piper') {
    if (!hasCapability('host.tts')) throw new Error('当前环境不支持本地 ONNX 语音合成')
    const wav = await getPlatform().host.tts.synthesize({
      engine,
      modelDir: cfg.onnx?.modelDir || '',
      text: input,
      sid: cfg.onnx?.sid ?? 0,
      speed: cfg.onnx?.speed ?? 1.0,
      lang: cfg.onnx?.lang || undefined,
    })
    if (!wav || wav.byteLength === 0) throw new Error(`${engine} 合成结果为空`)
    return { bytes: wav instanceof Uint8Array ? wav : new Uint8Array(wav), mime: 'audio/wav', format: 'wav', engine }
  }

  if (engine === 'Qwen3-TTS') {
    const res = await qwen3Synthesize(qwen3ConfigFrom(cfg, 300000), input)
    if (!res?.buffer || res.buffer.byteLength === 0) throw new Error('Qwen3-TTS 合成结果为空')
    return {
      bytes: new Uint8Array(res.buffer),
      mime: res.mime || 'audio/wav',
      format: res.format || ttsFormatFromMime(res.mime),
      engine,
    }
  }

  if (engine === 'indexTTS2') return await synthesizeIndexTts2(cfg, input)

  throw new Error('当前语音类型「本地语音合成」使用浏览器/系统朗读，不能导出音频文件；请在「设置 → 语音 → 合成」中选择 Qwen3-TTS、indexTTS2、Kokoro 或 Piper 后再生成文件。')
}
