/**
 * visualization-export.ts — 可视化卡片导出（独立 HTML / PNG）的主进程实现。
 *
 * - HTML：从会话日志读最新完整记录，套独立文档外壳后另存为 .html。
 * - PNG：在离屏 BrowserWindow 中加载同一份独立文档，测量后按目标输出分辨率设置
 *   缩放并用最终视口重新加载，再用 webContents.capturePage(rect) 逐块截取整页、
 *   在离屏页面的 canvas 中拼成一张 PNG。
 *
 * 为什么不用 CDP Page.captureScreenshot：实测 Electron 离屏窗口上它会让 Canvas
 * 图表变成空白且超长页面失败；原生 capturePage 的整视口截图也有高度上限，
 * 所以采用「分块截图 + canvas 拼接」。另外，窗口缩放/改尺寸之后 Canvas 会被
 * 清空，因此必须在最终视口下重新加载页面，让图表在最终尺寸重新绘制。
 *
 * 安全：页面来自模型生成的 HTML。导出窗口使用独立内存 partition、sandbox、
 * 无 Node / preload，禁止弹窗、导航、下载和一切网络请求（只允许本地 file/data/blob）。
 */

import { app, BrowserWindow, dialog, screen, session, type IpcMainInvokeEvent } from 'electron'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import * as chatStore from './chat-store'
import { sessionLog } from './session-log'
import { excludeFromGlobalZoom } from './window-zoom'
import {
  VISUALIZATION_MAX_BYTES,
  findExternalVisualizationAssets,
  normalizeVisualizationTitle,
  utf8ByteLength,
} from '@/shared/visualization'
import { buildStandaloneVisualizationDocument, type VisualizationTheme } from '@/shared/visualizationDocument'
import {
  planVisualizationCapture,
  visualizationExportFileName,
  type VisualizationExportFormat,
  type VisualizationExportPayload,
  type VisualizationExportResult,
} from '@/shared/visualizationExport'

const EXPORT_PARTITION = 'aikm-visualization-export'
const CAPTURE_TIMEOUT_MS = 30_000
const INITIAL_WINDOW_HEIGHT = 420
const SETTLE_DELAY_MS = 800
/** 每次 capturePage(rect) 的输出像素高度上限：兼顾速度与内存（单块 ≤ 约 600 万像素）。 */
const MAX_TILE_PIXEL_HEIGHT = 4000
/** 设置最终视口后最多重新加载几次以等待宽高稳定（含 100vh 这类随视口变化的页面）。 */
const MAX_RENDER_PASSES = 3

const EN: VisualizationTheme = {
  bg: '#ffffff',
  surface: '#f6f6f6',
  fg: '#222222',
  muted: '#777777',
  border: '#d9d9d9',
  accent: '#2196f3',
  radius: '8px',
}

let exportSessionReady = false
let exportSession: Electron.Session | null = null

/** 导出专用内存会话：拦掉所有网络，拒绝权限请求与下载。 */
function ensureExportSession(): Electron.Session {
  if (exportSessionReady && exportSession) return exportSession
  const ses = session.fromPartition(EXPORT_PARTITION)
  ses.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*', 'ftp://*/*'] },
    (_details, callback) => { callback({ cancel: true }) },
  )
  ses.setPermissionRequestHandler((_wc, _permission, callback) => { callback(false) })
  ses.setPermissionCheckHandler(() => false)
  ses.on('will-download', (event, item) => {
    try { event.preventDefault() } catch { /* 忽略 */ }
    try { item.cancel() } catch { /* 忽略 */ }
  })
  exportSession = ses
  exportSessionReady = true
  return ses
}

function normalizeTheme(raw: any): VisualizationTheme {
  const read = (value: unknown, fallback: string): string => {
    const text = String(value ?? '').replace(/[<>;{}]/g, '').trim().slice(0, 80)
    return text || fallback
  }
  return {
    bg: read(raw?.bg, EN.bg),
    surface: read(raw?.surface, EN.surface),
    fg: read(raw?.fg, EN.fg),
    muted: read(raw?.muted, EN.muted),
    border: read(raw?.border, EN.border),
    accent: read(raw?.accent, EN.accent),
    radius: read(raw?.radius, EN.radius),
  }
}

function ensureExtension(filePath: string, extension: string): string {
  return new RegExp(`\\.${extension}$`, 'i').test(filePath) ? filePath : `${filePath}.${extension}`
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function safeDestroy(win: BrowserWindow | null | undefined): void {
  if (!win) return
  try {
    if (!win.isDestroyed()) win.destroy()
  } catch { /* 忽略 */ }
}

function withTimeout<T>(work: Promise<T>, cleanup: () => void, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      try { cleanup() } catch { /* 忽略 */ }
      reject(new Error(message))
    }, timeoutMs)
    work.then(
      (value) => { clearTimeout(timer); resolve(value) },
      (error) => { clearTimeout(timer); reject(error) },
    )
  })
}

/**
 * 创建用于导出的离屏窗口（无 Node、沙箱、独立会话）。
 * 只从全局缩放中排除（excludeFromGlobalZoom），不调用 excludeFromAppZoom：
 * 后者会在 dom-ready 时强制把缩放压回 1，而本窗口需要在重新加载前设置好最终缩放。
 */
function createExportWindow(ses: Electron.Session, width: number, height: number): BrowserWindow {
  const win = new BrowserWindow({
    show: false,
    width,
    height,
    useContentSize: true,
    webPreferences: {
      offscreen: true,
      session: ses,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      backgroundThrottling: false,
      spellcheck: false,
    },
  })
  // browser-window-created 已给新窗口挂了全局缩放同步；这里在首次加载前将其排除，
  // 那些 dom-ready / did-finish-load 同步会跳过本窗口，不会覆盖导出用的缩放。
  excludeFromGlobalZoom(win)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-attach-webview', (event) => { event.preventDefault() })
  win.webContents.on('will-prevent-unload', (event) => { event.preventDefault() })
  return win
}

/** 在离屏窗口里等待字体、图片与动画稳定，返回整页 CSS 宽高。 */
const MEASURE_SCRIPT = `(async function () {
  try {
    var style = document.createElement('style');
    style.setAttribute('data-aikm-export', '1');
    style.textContent =
      'html, body { overflow: hidden !important; }' +
      '*, *::before, *::after { animation-duration: 0s !important; animation-delay: 0s !important;' +
      ' transition-duration: 0s !important; transition-delay: 0s !important; }';
    (document.head || document.documentElement).appendChild(style);
    if (document.fonts && document.fonts.ready) {
      try { await document.fonts.ready; } catch (e) {}
    }
    var images = Array.prototype.slice.call(document.images || []);
    await Promise.all(images.map(function (img) {
      if (img.complete) return Promise.resolve();
      return new Promise(function (resolve) {
        var done = function () { resolve(); };
        img.addEventListener('load', done, { once: true });
        img.addEventListener('error', done, { once: true });
        setTimeout(done, 5000);
      });
    }));
    await new Promise(function (resolve) {
      requestAnimationFrame(function () { requestAnimationFrame(resolve); });
    });
    await new Promise(function (resolve) { setTimeout(resolve, ${SETTLE_DELAY_MS}); });
    var d = document.documentElement;
    var b = document.body;
    return {
      width: Math.ceil(Math.max(d.scrollWidth, b ? b.scrollWidth : 0, d.clientWidth)),
      height: Math.ceil(Math.max(d.scrollHeight, b ? b.scrollHeight : 0)),
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
    };
  } catch (e) {
    return { width: 0, height: 0, error: String((e && e.message) || e) };
  }
})()`

interface CapturedPng {
  png: Buffer
  width: number
  height: number
  truncated: boolean
}

interface TileImage {
  dataUrl: string
  width: number
  height: number
}

/**
 * 把分块截图拼成一张 PNG。
 * 截图块是 PNG data URL，这里的隐藏页面只负责用 canvas 按纵向顺序合成，
 * 不加载任何外部资源；最终 PNG 也从 canvas.toDataURL 返回（不经截图接口，
 * 因此不受视口高度与 Canvas 合成问题影响）。
 */
async function stitchTiles(
  tiles: TileImage[],
  background: string,
  ses: Electron.Session,
  zh: boolean,
  active?: Set<BrowserWindow>,
): Promise<{ png: Buffer; width: number; height: number }> {
  if (!tiles.length) throw new Error(zh ? '截图没有返回图像数据' : 'The screenshot returned no image data')
  const stitchWin = createExportWindow(ses, 640, 480)
  active?.add(stitchWin)
  try {
    stitchWin.webContents.on('will-navigate', (event, url) => {
      if (url === 'about:blank') return
      event.preventDefault()
    })
    await stitchWin.loadURL('about:blank')
    const payload = JSON.stringify(tiles.map(tile => ({ src: tile.dataUrl, height: tile.height })))
    const bg = JSON.stringify(background || EN.bg)
    const code = `(async function () {
      try {
        var tiles = ${payload};
        var totalHeight = 0;
        for (var h = 0; h < tiles.length; h++) totalHeight += tiles[h].height;
        var canvas = document.createElement('canvas');
        var ctx = canvas.getContext('2d');
        if (!ctx) return { ok: false, error: 'no 2d context' };
        var images = [];
        var maxWidth = 0;
        for (var i = 0; i < tiles.length; i++) {
          var img = new Image();
          await new Promise(function (resolve, reject) {
            img.onload = resolve;
            img.onerror = function () { reject(new Error('tile ' + i + ' decode failed')); };
            img.src = tiles[i].src;
          });
          images.push(img);
          if (img.naturalWidth > maxWidth) maxWidth = img.naturalWidth;
        }
        if (!maxWidth || !totalHeight) return { ok: false, error: 'empty tiles' };
        canvas.width = maxWidth;
        canvas.height = totalHeight;
        ctx.fillStyle = ${bg};
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        var y = 0;
        for (var k = 0; k < images.length; k++) {
          ctx.drawImage(images[k], 0, y, canvas.width, tiles[k].height);
          y += tiles[k].height;
        }
        return { ok: true, width: canvas.width, height: canvas.height, dataUrl: canvas.toDataURL('image/png') };
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) };
      }
    })()`
    const result: any = await stitchWin.webContents.executeJavaScript(code, true)
    if (!result || result.ok !== true) {
      throw new Error(String(result?.error || (zh ? '图片拼接失败' : 'Failed to stitch the image')))
    }
    const dataUrl = String(result.dataUrl || '')
    const prefix = 'data:image/png;base64,'
    if (!dataUrl.startsWith(prefix)) {
      throw new Error(zh ? '图片拼接没有返回 PNG 数据' : 'Image stitching returned no PNG data')
    }
    const width = Number(result.width) || 0
    const height = Number(result.height) || 0
    if (!width || !height) throw new Error(zh ? '图片拼接尺寸无效' : 'Image stitching returned invalid dimensions')
    return { png: Buffer.from(dataUrl.slice(prefix.length), 'base64'), width, height }
  } finally {
    active?.delete(stitchWin)
    safeDestroy(stitchWin)
  }
}

async function renderVisualizationPng(
  standalone: string,
  opts: { width: number; theme: VisualizationTheme; zh: boolean },
): Promise<CapturedPng> {
  const tmpDir = path.join(app.getPath('temp'), 'aikm-visualization-export')
  await fs.promises.mkdir(tmpDir, { recursive: true })
  const tmpFile = path.join(tmpDir, `viz-${randomUUID()}.html`)
  await fs.promises.writeFile(tmpFile, standalone, 'utf8')
  const ses = ensureExportSession()
  const pageUrl = pathToFileURL(tmpFile).href
  const zh = opts.zh
  const requestedWidth = Math.min(1280, Math.max(320, Math.round(opts.width) || 736))
  const active = new Set<BrowserWindow>()
  let renderWin: BrowserWindow | null = null
  const destroyAll = (): void => {
    for (const win of Array.from(active)) {
      active.delete(win)
      safeDestroy(win)
    }
    safeDestroy(renderWin)
    renderWin = null
  }

  const work = (async (): Promise<CapturedPng> => {
    const win = createExportWindow(ses, requestedWidth, INITIAL_WINDOW_HEIGHT)
    renderWin = win
    active.add(win)
    const wc = win.webContents
    wc.on('will-navigate', (event, url) => {
      if (url === pageUrl || url.startsWith(`${pageUrl}#`)) return
      event.preventDefault()
    })

    await win.loadFile(tmpFile)
    let measured: any = await wc.executeJavaScript(MEASURE_SCRIPT, true)
    if (measured?.error) throw new Error(String(measured.error))
    if (!(Number(measured?.height) > 0)) {
      throw new Error(zh ? '页面没有可导出的内容' : 'The page has no content to export')
    }

    // 原生截图倍率 = 截图宽度 / 内容区 DIP 宽（Windows 125%/225% 等缩放会大于 1）。
    // capturePage 的输出像素尺寸跟随窗口 DIP × 显示缩放，与 JS 的 devicePixelRatio 无关。
    let nativeScale = 1
    try {
      const preview = await wc.capturePage()
      const previewWidth = preview.getSize().width
      const [dipWidth] = win.getContentSize()
      const ratio = previewWidth / Math.max(1, dipWidth)
      nativeScale = Number.isFinite(ratio) && ratio > 0 ? ratio : (screen.getPrimaryDisplay().scaleFactor || 1)
    } catch {
      nativeScale = screen.getPrimaryDisplay().scaleFactor || 1
    }
    if (!Number.isFinite(nativeScale) || nativeScale <= 0) nativeScale = 1

    const planWidth = (rawWidth: unknown): number =>
      Math.max(requestedWidth, Math.min(1280, Math.ceil(Number(rawWidth) || 0)))
    let plan = planVisualizationCapture(planWidth(measured.width), Number(measured.height) || 0)
    if (!plan.height) throw new Error(zh ? '页面没有可导出的内容' : 'The page has no content to export')
    let truncated = plan.truncated

    // 关键：把缩放和窗口尺寸设到最终值后重新加载页面，让 Canvas 在最终视口重新绘制。
    // （离屏窗口在缩放/改尺寸后，已经画过的 Canvas 会丢失内容且不会自动重绘。）
    for (let pass = 0; pass < MAX_RENDER_PASSES; pass++) {
      const zoom = plan.scale / nativeScale
      const dipWidth = Math.max(64, Math.round(plan.width * zoom))
      const dipHeight = Math.max(64, Math.ceil(plan.height * zoom))
      wc.setZoomFactor(zoom)
      win.setContentSize(dipWidth, dipHeight)
      await delay(80)
      await win.loadFile(tmpFile)
      // 防御外部缩放重置：若缩放没有保持为计划值，重新设置并再加载一次。
      if (Math.abs(wc.getZoomFactor() - zoom) > 0.01) {
        wc.setZoomFactor(zoom)
        await win.loadFile(tmpFile)
      }
      measured = await wc.executeJavaScript(MEASURE_SCRIPT, true)
      if (measured?.error) throw new Error(String(measured.error))
      const next = planVisualizationCapture(planWidth(measured.width), Number(measured.height) || 0)
      truncated = truncated || next.truncated
      const stable = next.height > 0
        && Math.abs((Number(measured.innerWidth) || 0) - plan.width) <= 4
        && Math.abs(next.height - plan.height) <= 4
        && Math.abs(next.width - plan.width) <= 4
        && Math.abs(next.scale - plan.scale) <= 0.011
      if (stable || pass === MAX_RENDER_PASSES - 1) break
      plan = next
    }

    const [dipWidth, dipHeight] = win.getContentSize()
    if (!dipWidth || !dipHeight) {
      throw new Error(zh ? '截图尺寸无效' : 'The capture size is invalid')
    }
    // 分块截取整个视口（rect 为 DIP 坐标），单块输出高度不超过 4000px。
    const tileDip = Math.max(64, Math.floor(MAX_TILE_PIXEL_HEIGHT / nativeScale))
    const tiles: TileImage[] = []
    for (let y = 0; y < dipHeight; y += tileDip) {
      const height = Math.min(tileDip, dipHeight - y)
      const image = await wc.capturePage({ x: 0, y, width: dipWidth, height })
      const size = image.getSize()
      if (!size.width || !size.height) {
        throw new Error(zh ? '截图没有返回图像数据' : 'The screenshot returned no image data')
      }
      tiles.push({ dataUrl: image.toDataURL(), width: size.width, height: size.height })
    }

    // 先销毁渲染窗口释放内存，再创建拼接窗口。
    active.delete(win)
    safeDestroy(win)
    renderWin = null
    const stitched = await stitchTiles(tiles, opts.theme.bg, ses, zh, active)
    return { png: stitched.png, width: stitched.width, height: stitched.height, truncated }
  })()

  try {
    return await withTimeout(
      work,
      destroyAll,
      CAPTURE_TIMEOUT_MS,
      zh ? '生成图片超时：页面脚本可能未结束或内容过大' : 'Timed out generating the image: the page script may not finish or the content is too large',
    )
  } finally {
    destroyAll()
    try { await fs.promises.unlink(tmpFile) } catch { /* 忽略 */ }
  }
}

async function pickSavePath(
  event: IpcMainInvokeEvent | undefined,
  options: Electron.SaveDialogOptions,
): Promise<string | null> {
  const owner = event ? BrowserWindow.fromWebContents(event.sender) : null
  const result = owner && !owner.isDestroyed()
    ? await dialog.showSaveDialog(owner, options)
    : await dialog.showSaveDialog(options)
  return result.canceled || !result.filePath ? null : result.filePath
}

/**
 * IPC 入口：验证日志里的可视化完整且自包含 → 另存为对话框 → 写 HTML 或渲染 PNG。
 * 用户取消返回 `{ success:false, canceled:true }`；真正失败直接抛出，由 registerIpc 装信封。
 */
export async function exportVisualization(
  rawPayload: VisualizationExportPayload,
  event?: IpcMainInvokeEvent,
): Promise<VisualizationExportResult> {
  const payload: any = rawPayload || {}
  const format = payload.format === 'html' ? 'html' : payload.format === 'png' ? 'png' : null
  if (!format) throw new Error('Unsupported export format')
  const zh = payload.zh !== false
  const chatId = typeof payload.chatId === 'string' ? payload.chatId.trim() : ''
  const id = typeof payload.id === 'string' ? payload.id.trim() : ''
  if (!chatId || !id) throw new Error(zh ? '缺少会话或可视化 id' : 'Missing chat or visualization id')
  const sessionId = typeof payload.sessionId === 'string' && payload.sessionId.trim() ? payload.sessionId.trim() : undefined
  const theme = normalizeTheme(payload.theme)

  const record = await sessionLog.readVisualization(chatStore.chatSessionPath(chatId), id, sessionId)
  if (!record?.html) {
    throw new Error(zh ? '会话日志中没有找到这张可视化的完整内容' : 'The visualization was not found in this session log')
  }
  if (record.done === false) {
    throw new Error(zh ? '这张可视化仍在生成中，请生成完成后再导出' : 'This visualization is still being generated; export it after it finishes')
  }
  if (utf8ByteLength(record.html) > VISUALIZATION_MAX_BYTES) {
    throw new Error(zh ? '可视化超过 1 MiB 上限' : 'Visualization exceeds the 1 MiB limit')
  }
  if (format === 'png') {
    const externalAssets = findExternalVisualizationAssets(record.html)
    if (externalAssets.length) {
      throw new Error(zh
        ? `HTML 引用了外部资源（${externalAssets[0]}），卡片只渲染自包含内容，无法离线导出为图片`
        : `HTML references an external asset (${externalAssets[0]}); the card only renders self-contained content and cannot export an offline image`)
    }
  }

  const fallbackTitle = zh ? '可视化' : 'Visualization'
  const displayTitle = normalizeVisualizationTitle(
    (typeof payload.title === 'string' && payload.title.trim()) || record.title || fallbackTitle,
    fallbackTitle,
  )
  const standalone = buildStandaloneVisualizationDocument({
    fragment: record.html,
    title: displayTitle,
    theme,
    zh,
  })
  const formatLabel: VisualizationExportFormat = format
  const extension = formatLabel === 'png' ? 'png' : 'html'
  const picked = await pickSavePath(event, {
    title: formatLabel === 'png'
      ? (zh ? '导出为图片' : 'Export as Image')
      : (zh ? '导出为 HTML' : 'Export as HTML'),
    defaultPath: visualizationExportFileName(displayTitle, formatLabel),
    filters: formatLabel === 'png'
      ? [{ name: zh ? 'PNG 图片' : 'PNG image', extensions: ['png'] }]
      : [{ name: zh ? 'HTML 文件' : 'HTML file', extensions: ['html'] }],
  })
  if (!picked) return { success: false, canceled: true }
  const filePath = ensureExtension(picked, extension)

  if (formatLabel === 'html') {
    await fs.promises.writeFile(filePath, standalone, 'utf8')
    return { success: true, path: filePath }
  }

  const width = Number(payload.width)
  const captured = await renderVisualizationPng(standalone, {
    width: Number.isFinite(width) && width > 0 ? width : record.mode === 'wide' ? 1024 : 736,
    theme,
    zh,
  })
  await fs.promises.writeFile(filePath, captured.png)
  return {
    success: true,
    path: filePath,
    width: captured.width,
    height: captured.height,
    truncated: captured.truncated,
  }
}
