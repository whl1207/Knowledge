/**
 * imageTool.selftest.ts — 生图工具输出格式与输入约束自测
 */

import { IMAGE_TOOL_MAX_IMAGE_BYTES, IMAGE_TOOL_MAX_REF_BYTES, IMAGE_TOOL_MAX_RESULTS, imageExtensionForMime, sniffImageMimeBytes } from './imageTool'

export interface ImageToolSelfTestCase {
  name: string
  ok: boolean
  detail?: string
}

export function runImageToolSelfTest(): ImageToolSelfTestCase[] {
  const cases: ImageToolSelfTestCase[] = []
  const add = (name: string, ok: boolean, detail = '') => cases.push({ name, ok, detail })
  add('常见生图格式按 MIME 推断扩展名',
    imageExtensionForMime('image/png') === 'png'
      && imageExtensionForMime('image/jpeg') === 'jpg'
      && imageExtensionForMime('image/webp') === 'webp'
      && imageExtensionForMime('') === 'png')
  add('按文件头识别 PNG / JPEG，不信任扩展名',
    sniffImageMimeBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])) === 'image/png'
      && sniffImageMimeBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])) === 'image/jpeg'
      && sniffImageMimeBytes(new Uint8Array([1, 2, 3, 4])) === null)
  add('工具限制均为正数且结果数有限制',
    IMAGE_TOOL_MAX_RESULTS > 0 && IMAGE_TOOL_MAX_IMAGE_BYTES > 0 && IMAGE_TOOL_MAX_REF_BYTES > 0)
  return cases
}
