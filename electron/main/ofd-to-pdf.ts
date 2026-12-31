/**
 * ofd-to-pdf.ts — 主进程 OFD → PDF 转换。
 *
 * OFD（GB/T 33190）是 ZIP + XML 版式文档，不是 PDF 的变体，无法直接交给 pdf.js。
 * 这里用纯 JS 转换器先转成 PDF，渲染层再复用现有 PdfViewer（翻页、文字提取、OCR、翻译）。
 * 只在查看时转换，不覆盖或改写原 OFD 文件。
 */
import { promises as fs } from 'node:fs'
import { createRequire } from 'node:module'

// 转换库的 ESM 入口用动态 require 加载 @pdf-lib/fontkit，在 Node ESM 里会抛
// "Dynamic require ... is not supported"（被库 catch 后退化为无中文字体，中文全变 ?）。
// 因此这里固定走 CJS 入口，让它的 require 链正常工作。
const requireFromMain = createRequire(import.meta.url)
const OFD_CONVERTER_PACKAGE = '@miconvert/ofd-to-pdf'

/**
 * 每次转换重新加载一次该库的模块实例。
 *
 * 0.2.3 的 registerFontkit() 用模块级布尔值记住“已注册”，缓存命中后直接返回 true，
 * 却不会再给新的 PDFDocument 注册 fontkit；同一个进程里第二次调用 convert() 会丢字体，
 * 中文会全部变成 ?。重新 require 得到新的模块作用域可绕开这个库缺陷。
 */
function loadOfdConverter(): typeof import('@miconvert/ofd-to-pdf') {
  const entry = requireFromMain.resolve(OFD_CONVERTER_PACKAGE)
  delete requireFromMain.cache[entry]
  return requireFromMain(entry) as typeof import('@miconvert/ofd-to-pdf')
}

/** OFD 单文件上限：避免异常大文件把转换器的内存撑爆。 */
export const OFD_TO_PDF_MAX_BYTES = 256 * 1024 * 1024

export interface OfdToPdfPayload {
  /** 本地 OFD 文件的绝对路径（与 base64 二选一） */
  path?: string
  /** 远程/上传 OFD 的 base64（可带 data:...;base64, 前缀） */
  base64?: string
}

export interface OfdToPdfResult {
  pdfBase64: string
  bytes: number
}

function decodeBase64(raw: string): Buffer {
  const text = String(raw || '').trim()
  const marker = text.indexOf('base64,')
  return Buffer.from(marker >= 0 ? text.slice(marker + 7) : text, 'base64')
}

export async function ofdToPdfBase64(payload: OfdToPdfPayload): Promise<OfdToPdfResult> {
  const localPath = String(payload?.path || '').trim()
  let input: Buffer
  if (localPath) {
    const stat = await fs.stat(localPath)
    if (!stat.isFile()) throw new Error('OFD 路径不是文件')
    if (stat.size <= 0) throw new Error('OFD 文件为空')
    if (stat.size > OFD_TO_PDF_MAX_BYTES) {
      throw new Error(`OFD 文件过大（${Math.round(stat.size / 1024 / 1024)}MB，上限 ${OFD_TO_PDF_MAX_BYTES / 1024 / 1024}MB）`)
    }
    input = await fs.readFile(localPath)
  } else {
    input = decodeBase64(String(payload?.base64 || ''))
    if (!input.length) throw new Error('缺少 OFD 文件数据')
    if (input.length > OFD_TO_PDF_MAX_BYTES) {
      throw new Error(`OFD 文件过大（${Math.round(input.length / 1024 / 1024)}MB，上限 ${OFD_TO_PDF_MAX_BYTES / 1024 / 1024}MB）`)
    }
  }
  if (input.length < 2 || input[0] !== 0x50 || input[1] !== 0x4b) {
    throw new Error('不是有效的 OFD 文件（应为 ZIP 容器）')
  }
  // 不显式指定 fontDir：转换器会自动查找系统 CJK 字体（Windows: 黑体/微软雅黑/宋体等）。
  const { convert } = loadOfdConverter()
  const pdf = await convert(input, { silent: true })
  if (!pdf || !pdf.byteLength) throw new Error('OFD 转 PDF 结果为空')
  return { pdfBase64: Buffer.from(pdf).toString('base64'), bytes: pdf.byteLength }
}
