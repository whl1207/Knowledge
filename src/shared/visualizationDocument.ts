/**
 * visualizationDocument.ts — 日志中 HTML 可视化的安全文档包装。
 *
 * 渲染层只把从会话日志读出的 HTML 放进 sandboxed iframe（allow-scripts，
 * 不同源）；这里负责注入 CSP、主题变量、首帧/高度/错误回传脚本。
 */

import { VISUALIZATION_MESSAGE_TYPE } from './visualization'

export interface VisualizationTheme {
  bg: string
  surface: string
  fg: string
  muted: string
  border: string
  accent: string
  radius: string
}

function escapeCssValue(value: unknown, fallback: string): string {
  return String(value ?? '').replace(/[<>;{}]/g, '').trim() || fallback
}

function baseDocumentCss(theme: VisualizationTheme, opts: { standalone?: boolean } = {}): string {
  const background = opts.standalone ? 'var(--aikm-bg)' : 'transparent'
  const overflow = opts.standalone ? 'auto' : 'hidden'
  return `
:root {
  color-scheme: light dark;
  --aikm-bg: ${escapeCssValue(theme.bg, '#ffffff')};
  --aikm-surface: ${escapeCssValue(theme.surface, '#f6f6f6')};
  --aikm-fg: ${escapeCssValue(theme.fg, '#222222')};
  --aikm-muted: ${escapeCssValue(theme.muted, '#777777')};
  --aikm-border: ${escapeCssValue(theme.border, '#d9d9d9')};
  --aikm-accent: ${escapeCssValue(theme.accent, '#2196f3')};
  --aikm-radius: ${escapeCssValue(theme.radius, '8px')};
}
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: ${background}; color: var(--aikm-fg); overflow: ${overflow}; }
body { padding: 12px; font: 14px/1.5 system-ui, -apple-system, 'Segoe UI', 'Microsoft YaHei', 'PingFang SC', 'Noto Sans CJK SC', 'Segoe UI Emoji', 'Apple Color Emoji', 'Noto Color Emoji', sans-serif; overflow-wrap: anywhere; }
a { color: var(--aikm-accent); }
`.trim()
}

/**
 * 给模型 HTML 自带的 font-family 声明追加 Emoji 字体回退（保留原字体，只补末尾）。
 * 否则模型常见的 `font-family: Arial, sans-serif` 会盖掉 base 的字体栈；而我们的
 * 本地 Emoji @font-face 不在它的候选列表里，UOS 上表情仍会空白。
 */
function addEmojiFallbackToCss(css: string): string {
  return css.replace(/font-family\s*:\s*([^;{}]+)/gi, (match, rawValue: string) => {
    if (/noto color emoji/i.test(rawValue)) return match
    const importantMatch = /\s*!important\s*$/i
    const important = importantMatch.test(rawValue)
    const value = rawValue.replace(importantMatch, '').trim()
    if (!value) return match
    return `font-family: ${value}, 'Noto Color Emoji'${important ? ' !important' : ''}`
  })
}

function addEmojiFontFallback(html: string): string {
  let out = html.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_m, open: string, css: string, close: string) =>
    `${open}${addEmojiFallbackToCss(css)}${close}`)
  out = out.replace(/\bstyle\s*=\s*"([^"]*)"/gi, (_m, value: string) =>
    `style="${addEmojiFallbackToCss(value)}"`)
  out = out.replace(/\bstyle\s*=\s*'([^']*)'/gi, (_m, value: string) =>
    `style='${addEmojiFallbackToCss(value)}'`)
  // SVG 的 font-family 表现属性（不在 style 块里）
  out = out.replace(/\bfont-family\s*=\s*("([^"]*)"|'([^']*)')/gi, (match, _quoted, dq: string | undefined, sq: string | undefined) => {
    const value = dq !== undefined ? dq : (sq || '')
    if (!value || /noto color emoji/i.test(value)) return match
    return `font-family="${`${value}, 'Noto Color Emoji'`.replace(/"/g, '&quot;')}"`
  })
  return out
}

export function visualizationCsp(opts: { assetSource?: string } = {}): string {
  // 宿主内置资产（Noto Color Emoji 的 CSS / woff2）来自应用自身目录：
  // 生产是 file:，开发是 http://localhost:5173；只给这一来源放行，模型自带的
  // 外部字体/样式仍会被 findExternalVisualizationAssets 拦截且不在白名单里。
  const assetSource = String(opts.assetSource || '').trim()
  const extra = assetSource && !/[\s;'"]/.test(assetSource) ? ` ${assetSource}` : ''
  return [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    `style-src 'unsafe-inline'${extra}`,
    'img-src data: blob:',
    `font-src data:${extra}`,
    "connect-src 'none'",
    'media-src data: blob:',
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')
}

function runtimeScript(token: string): string {
  const safeToken = String(token).replace(/[^A-Za-z0-9_-]/g, '')
  return `<script>(function(){
  var token=${JSON.stringify(safeToken)};
  function post(kind, extra) {
    try {
      parent.postMessage(Object.assign({ type:${JSON.stringify(VISUALIZATION_MESSAGE_TYPE)}, token: token, kind: kind }, extra || {}), '*');
    } catch (e) {}
  }
  function shortError(value) {
    var text = '';
    try {
      if (value && value.message) text = String(value.message);
      else if (typeof value === 'string') text = value;
    } catch (e) {}
    return text.slice(0, 300);
  }
  // iframe 里的右键不会冒泡到父页面：把坐标转给宿主，由宿主打开与消息区相同的右键菜单
  // （导出图片 / HTML 只是该菜单里的两项）。不 stopPropagation，页面自己的右键交互仍可收到事件。
  document.addEventListener('contextmenu', function (ev) {
    try {
      post('contextmenu', {
        x: Math.round((ev && ev.clientX) || 0),
        y: Math.round((ev && ev.clientY) || 0),
      });
    } catch (e) {}
    try { if (ev && ev.preventDefault) ev.preventDefault(); } catch (e) {}
  }, true);
  post('boot', {});
  window.addEventListener('error', function (ev) {
    post('error', { message: shortError(ev && (ev.error || ev.message || ev)) });
  }, true);
  window.addEventListener('unhandledrejection', function (ev) {
    post('error', { message: shortError(ev && ev.reason) });
  });
  var raf = 0;
  var sentPainted = false;
  function sendSize() {
    raf = 0;
    var b = document.body;
    if (!b) return;
    // 必须量 body 的自然内容高度，不能把 documentElement.scrollHeight 也算进来：
    // documentElement 的 scrollHeight 至少等于 iframe 当前视口高度，会形成“只增不减”的反馈，
    // 窗口缩放或内容变短后 iframe 仍停在旧高度，卡片后面就留下忽长忽短的空白。
    var h = b.scrollHeight || 0;
    try {
      var cs = window.getComputedStyle(b);
      h += (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
    } catch (e) {}
    h = Math.ceil(h);
    if (!isFinite(h) || h <= 0) return;
    post('size', { height: h });
  }
  function schedule() {
    if (!raf) raf = requestAnimationFrame(sendSize);
  }
  function painted() {
    if (!sentPainted) {
      sentPainted = true;
      post('painted', {});
    }
    schedule();
  }
  if (document.readyState === 'complete') painted();
  else window.addEventListener('load', painted, { once: true });
  window.addEventListener('resize', schedule);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', schedule);
  try { if (document.fonts && document.fonts.ready) document.fonts.ready.then(schedule); } catch (e) {}
  // 观察 body 才会在内容变矮时（iframe 视口暂时还没变）收到通知；只观察 documentElement 会漏掉。
  var bodyObserved = false;
  function observeBody() {
    if (bodyObserved) return;
    var b = document.body;
    if (!b) return;
    bodyObserved = true;
    try { if (window.ResizeObserver) new ResizeObserver(schedule).observe(b); } catch (e) {}
  }
  if (document.body) observeBody();
  else window.addEventListener('DOMContentLoaded', observeBody, { once: true });
  try { if (window.ResizeObserver) new ResizeObserver(schedule).observe(document.documentElement); } catch (e) {}
  try {
    if (window.MutationObserver) new MutationObserver(schedule).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  } catch (e) {}
  setTimeout(schedule, 100);
  setTimeout(schedule, 400);
})();</script>`
}

/**
 * 包装模型生成的 HTML。即使片段本身是完整文档，也强制加入 CSP 与宿主运行时；
 * iframe 仍使用 sandbox，不把模型 HTML 写入主页面。
 */
export function buildVisualizationDocument(input: {
  fragment: string
  title?: string
  theme: VisualizationTheme
  token: string
  zh?: boolean
  /** 可选：宿主内置的 Emoji @font-face 样式（应用相对路径转成绝对 URL） */
  emojiStyleHref?: string
  /** 上面的样式/字体所在来源（file: 或页面 origin），只用于放行本地字体 */
  emojiStyleSource?: string
}): string {
  const fragment = input.emojiStyleHref
    ? addEmojiFontFallback(String(input.fragment || ''))
    : String(input.fragment || '')
  const csp = visualizationCsp({ assetSource: input.emojiStyleSource })
  const baseCss = baseDocumentCss(input.theme)
  const runtime = runtimeScript(input.token)
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${csp.replace(/"/g, '&quot;')}">`
  const emojiLink = input.emojiStyleHref
    ? `<link rel="stylesheet" href="${String(input.emojiStyleHref).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}">`
    : ''
  const headAssets = `${cspMeta}${emojiLink}<style>${baseCss}</style>${runtime}`
  if (/<!doctype|<html[\s>]/i.test(fragment)) {
    let doc = fragment
    // Blob 文档里没有 <meta charset> 时，非 ASCII（Emoji / 中文）可能按错误编码解析，
    // 既会让文字变乱，也会让 @font-face 的 unicode-range 匹配不到实际字符。
    const charsetMeta = /<meta\b[^>]*\bcharset\s*=/i.test(doc) ? '' : '<meta charset="utf-8">'
    const headInject = `${charsetMeta}${headAssets}`
    if (/<head(\s[^>]*)?>/i.test(doc)) doc = doc.replace(/<head(\s[^>]*)?>/i, (m) => `${m}${headInject}`)
    else if (/<html(\s[^>]*)?>/i.test(doc)) doc = doc.replace(/<html(\s[^>]*)?>/i, (m) => `${m}<head>${headInject}</head>`)
    else doc = headInject + doc
    return doc
  }
  return [
    '<!doctype html>',
    `<html lang="${input.zh ? 'zh' : 'en'}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    cspMeta,
    emojiLink,
    `<title>${String(input.title || 'Visualization').replace(/[<>]/g, '')}</title>`,
    `<style>${baseCss}</style>`,
    runtime,
    '</head>',
    '<body>',
    fragment,
    '</body>',
    '</html>',
  ].join('\n')
}

/**
 * 导出到工作区的独立 HTML：保留预览时的主题变量与基础排版，但去掉宿主
 * 高度回传运行时和 CSP，方便直接用浏览器打开/分享（旧的 CDN 图表也能工作）。
 */
export function buildStandaloneVisualizationDocument(input: {
  fragment: string
  title?: string
  theme: VisualizationTheme
  zh?: boolean
}): string {
  const fragment = String(input.fragment || '')
  const baseCss = baseDocumentCss(input.theme, { standalone: true })
  const title = String(input.title || 'Visualization').replace(/[<>]/g, '')
  if (/<!doctype|<html[\s>]/i.test(fragment)) {
    let doc = fragment
    const headContent = `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${baseCss}</style>`
    if (/<head(\s[^>]*)?>/i.test(doc)) doc = doc.replace(/<head(\s[^>]*)?>/i, (m) => `${m}${headContent}`)
    else if (/<html(\s[^>]*)?>/i.test(doc)) doc = doc.replace(/<html(\s[^>]*)?>/i, (m) => `${m}<head>${headContent}</head>`)
    else doc = headContent + doc
    return doc
  }
  return [
    '<!doctype html>',
    `<html lang="${input.zh ? 'zh' : 'en'}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${title}</title>`,
    `<style>${baseCss}</style>`,
    '</head>',
    '<body>',
    fragment,
    '</body>',
    '</html>',
  ].join('\n')
}
