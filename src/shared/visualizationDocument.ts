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
body { padding: 12px; font: 14px/1.5 system-ui, -apple-system, 'Segoe UI', sans-serif; overflow-wrap: anywhere; }
a { color: var(--aikm-accent); }
`.trim()
}

export function visualizationCsp(): string {
  return [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    'font-src data:',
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
    var d = document.documentElement;
    var b = document.body;
    var h = Math.ceil(Math.max(d ? d.scrollHeight : 0, b ? b.scrollHeight : 0));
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
  try { if (document.fonts && document.fonts.ready) document.fonts.ready.then(schedule); } catch (e) {}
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
}): string {
  const fragment = String(input.fragment || '')
  const csp = visualizationCsp()
  const baseCss = baseDocumentCss(input.theme)
  const runtime = runtimeScript(input.token)
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${csp.replace(/"/g, '&quot;')}">`
  const headInject = `${cspMeta}<style>${baseCss}</style>${runtime}`
  if (/<!doctype|<html[\s>]/i.test(fragment)) {
    let doc = fragment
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
