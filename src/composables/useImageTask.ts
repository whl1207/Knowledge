/**
 * useImageTask.ts — 渲染层生图任务：为主进程 `image_generate` 工具调用当前生图服务。
 *
 * 生图配置与 Gradio 客户端都在渲染层，所以主进程只负责路径/落盘，
 * 渲染层生成后下载图片字节并回传 base64。
 */

import { qwenImageGenerate, type QwenImageConfig } from '@/services/image/qwenImage'
import { normalizeImageRequest, classifyImageError } from '@/shared/imageContract'
import { IMAGE_TOOL_MAX_RESULTS, imageExtensionForMime, sniffImageMimeBytes } from '@/shared/imageTool'
import { bytesToBase64 } from '@/shared/base64'
import { getPlatform } from '@/platform'

function base64ToBlob(base64: string, mimeType = 'image/png'): Blob {
  const raw = atob(String(base64).replace(/^data:[^,]+,/, ''))
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i)
  return new Blob([bytes], { type: mimeType })
}

async function imageBytes(url: string, serverPath?: string): Promise<{ bytes: Uint8Array; mime: string }> {
  let failure: unknown = null
  if (url) {
    try {
      const response = await fetch(url)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const bytes = new Uint8Array(await response.arrayBuffer())
      if (!bytes.byteLength) throw new Error('图片响应为空')
      const mime = sniffImageMimeBytes(bytes) || String(response.headers.get('content-type') || 'image/png').split(';')[0].trim()
      return { bytes, mime }
    } catch (e) {
      failure = e
    }
  }
  // 本地生图服务的 FileData 同时带服务端路径；某些浏览器/CORS 配置下 URL 不能 fetch，
  // 此时从本机路径读取（仅用于本机服务返回的文件）。
  if (serverPath) {
    try {
      const bytes = await getPlatform().fs.readBinary(serverPath)
      if (bytes && bytes.byteLength) {
        return { bytes, mime: sniffImageMimeBytes(bytes) || 'image/png' }
      }
    } catch { /* 继续抛出原始下载错误 */ }
  }
  throw new Error(`读取生成图片失败：${failure instanceof Error ? failure.message : String(failure || '未知错误')}`)
}

export async function handleImageTask(payload: any): Promise<{ ok: boolean; value?: any; error?: string }> {
  const { usestore } = await import('@/store')
  const store = usestore()
  const saved = (store.AIconfig as any)?.image || {}
  const base = String(saved.url || '').trim()
  if (!base) {
    return {
      ok: false,
      error: '还没有配置生图服务：请到「设置 → 模型 → 生图」填写服务地址并测试连接。',
    }
  }

  const rawRefs = Array.isArray(payload?.reference) ? payload.reference : []
  const request = normalizeImageRequest({
    prompt: String(payload?.prompt || ''),
    negative: payload?.negative,
    width: payload?.width,
    height: payload?.height,
    steps: payload?.steps,
    reference: rawRefs,
    timeoutMs: payload?.timeoutMs,
  }, {
    width: saved.width,
    height: saved.height,
    steps: saved.steps,
    negative: saved.negative,
  })
  if (!request.ok) return { ok: false, error: request.message }

  const cfg: QwenImageConfig = {
    base,
    modelType: saved.modelType,
    width: request.width,
    height: request.height,
    steps: request.steps,
    negative: request.negative,
    lora1: saved.lora1,
    lora2: saved.lora2,
    lora3: 'None',
    lora4: 'None',
    token: saved.token,
    horizontal: saved.horizontal,
    vertical: saved.vertical,
    distance: saved.distance,
    refineText: '开启',
  }
  const blobs = request.refs.map((r, i) => {
    const fileName = String(rawRefs[i]?.fileName || '').trim()
    return {
      blob: base64ToBlob(r.base64, r.mimeType || 'image/png'),
      fileName: fileName || `reference-${i + 1}.${imageExtensionForMime(r.mimeType)}`,
    }
  })

  try {
    const result = await qwenImageGenerate(cfg, {
      prompt: request.prompt,
      images: blobs.map((b) => b.blob),
      fileNames: blobs.map((b) => b.fileName),
      usePose: false,
      useInpaint: false,
      maxWaitMs: request.timeoutMs,
    })
    if (!result.images.length) return { ok: false, error: '生图服务没有返回图片' }
    // 服务端画廊可能带上历史图片；工具只取本次最多 N 张，避免一次存入过多文件。
    const selected = result.images.slice(0, IMAGE_TOOL_MAX_RESULTS)
    const images: Array<Record<string, any>> = []
    for (const image of selected) {
      const got = await imageBytes(image.url, image.path)
      const mime = got.mime || 'image/png'
      images.push({
        base64: bytesToBase64(got.bytes),
        mime,
        extension: imageExtensionForMime(mime),
        bytes: got.bytes.byteLength,
      })
    }
    return {
      ok: true,
      value: {
        images,
        modelType: String(saved.modelType || ''),
        prompt: request.prompt,
        truncated: result.images.length > selected.length,
      },
    }
  } catch (e: any) {
    const message = e?.message || String(e)
    const code = classifyImageError(e)
    return { ok: false, error: `图片生成失败（${code}）：${message}` }
  }
}
