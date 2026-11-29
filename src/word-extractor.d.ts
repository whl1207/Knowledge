/**
 * word-extractor 没有官方类型声明；主进程 vendor-shims.d.ts 已在 electron 侧声明，
 * 但前端 tsconfig 只 include src，这里补一份让 vue-tsc 全量检查通过。
 */
declare module 'word-extractor' {
  interface WordExtractorOptions {
    filterUnicode?: boolean
    includeHeadersAndFooters?: boolean
    includeBody?: boolean
    includeFooters?: boolean
    [key: string]: unknown
  }
  interface ExtractedWordDocument {
    getBody(options?: WordExtractorOptions): string
    getHeaders(options?: WordExtractorOptions): string
    getFooters(options?: WordExtractorOptions): string
    getFootnotes(options?: WordExtractorOptions): string
    getEndnotes(options?: WordExtractorOptions): string
    getAnnotations(options?: WordExtractorOptions): string
    getTextboxes(options?: WordExtractorOptions): string
  }
  export default class WordExtractor {
    extract(source: string | Buffer): Promise<ExtractedWordDocument>
  }
}
