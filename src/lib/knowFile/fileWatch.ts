/**
 * fileWatch.ts — 文件系统变更订阅 + 目录监听租约（渲染层单例）
 *
 * 背景（切换「知识管理」卡顿 / MaxListenersExceededWarning）：
 *  - `panel.vue` 与 `view_file.vue` 各自 `window.ipcRenderer.on('fileSystemChanged', …)`；
 *    preload 的 on/off 依赖跨 contextBridge 的函数身份，重复挂载时旧监听不会被真正移除
 *    → 监听数持续累积（>10 触发 Node 的 MaxListenersExceededWarning）。
 *  - 后果：① 每个旧监听闭包持有整个已卸载组件的作用域，大工作区（十万级文件）下内存暴涨；
 *          ② 事件触发时多个旧闭包各自刷新，重复全量扫描/回传。
 *
 * 因此改为**全窗口唯一监听**：所有组件都经本模块订阅，平台层的文件变更订阅上永远只有 1 个
 * fileSystemChanged 监听（只注册、不解绑），去抖也共享——一次事件只刷新一次。
 *
 * 目录监听（`startWatching` / `stopWatching`）同样收敛为租约，并支持多个持有者：
 *  - 旧 API `acquireFileWatch()` 保持兼容；
 *  - 新 API `acquireFileWatchFor(owner, roots)` / `releaseFileWatchFor(owner)` 使用命名持有者；
 *  - 平台 watcher 监听所有持有者根目录的并集，避免后挂载的面板把前一个面板的监听顶掉；
 *  - 最后一个持有者释放后**延迟 3 秒**才真正停止，来回切模块不反复重建 watcher。
 *
 * 平台差异：文件变更订阅与目录监听均由平台层能力提供（`fs.watch`）；
 * 无该能力的环境（浏览器 / 局域网访客网页）静默降级——不订阅、不监听。
 */
import { getPlatform, hasCapability } from '@/platform'

/** 事件去抖：多个组件共享同一个定时器（一次文件事件只刷新一次） */
const CHANGE_DEBOUNCE_MS = 400
/** 释放监听后的宽限期（毫秒）：期间重新申请则复用，不做 watcher 重建 */
const WATCH_RELEASE_GRACE_MS = 3000

type FileChangeListener = (data: any) => void

const listeners = new Set<FileChangeListener>()
let changeBound = false
let debounceTimer: ReturnType<typeof setTimeout> | null = null
let pendingPayload: any = null

function flush(): void {
  debounceTimer = null
  const payload = pendingPayload
  pendingPayload = null
  for (const fn of [...listeners]) {
    try { fn(payload) } catch (e) { console.warn('[fileWatch] 监听器执行失败:', e) }
  }
}

/**
 * 绑定唯一的文件变更订阅（幂等）。
 * 只注册、不解绑：即使平台层的退订失效也不会累积（永远只有这一个）。
 */
function bindChangeOnce(): void {
  if (changeBound) return
  if (!hasCapability('fs.watch')) return
  changeBound = true
  getPlatform().watch.onChange((data: unknown) => {
    pendingPayload = data
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(flush, CHANGE_DEBOUNCE_MS)
  })
}

/**
 * 订阅文件系统变更（组件 onMounted 调用）。
 * @returns 取消订阅函数（组件 onBeforeUnmount 调用）
 */
export function onFileSystemChanged(fn: FileChangeListener): () => void {
  bindChangeOnce()
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
    if (!listeners.size && debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = null
      pendingPayload = null
    }
  }
}

// ---------------------------------------------------------------------------
// 目录监听租约（startWatching / stopWatching）
// ---------------------------------------------------------------------------

let leaseHolders = 0
const legacyRoots = new Set<string>()
const ownerRoots = new Map<string, Set<string>>()
let watching = false
let watchingKey = ''
let releaseTimer: ReturnType<typeof setTimeout> | null = null
let syncChain: Promise<void> = Promise.resolve()

function normalizeRootForCompare(root: string): string {
  return String(root || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function collectRoots(): string[] {
  const seen = new Map<string, string>()
  const add = (root: string) => {
    const raw = String(root || '').trim()
    if (!raw) return
    const key = normalizeRootForCompare(raw)
    if (!seen.has(key)) seen.set(key, raw.replace(/\\/g, '/'))
  }
  for (const r of legacyRoots) add(r)
  for (const roots of ownerRoots.values()) for (const r of roots) add(r)
  return Array.from(seen.values())
}

function enqueueSync(): Promise<void> {
  const run = async (): Promise<void> => {
    if (releaseTimer) {
      // 仍有持有者时不进入停止流程；由本次同步直接处理根目录并集
      if (collectRoots().length) {
        clearTimeout(releaseTimer)
        releaseTimer = null
      }
    }
    const roots = collectRoots()
    if (!roots.length) {
      if (!watching) return
      watching = false
      watchingKey = ''
      try { await getPlatform().watch.release() } catch { /* 忽略：窗口关闭等场景 */ }
      return
    }
    const key = roots.map(normalizeRootForCompare).sort().join('|')
    if (watching && key === watchingKey) return
    try {
      await getPlatform().watch.acquire(roots)
      watching = true
      watchingKey = key
    } catch (e) {
      watching = false
      watchingKey = ''
      console.warn('[fileWatch] startWatching 失败:', e)
    }
  }
  syncChain = syncChain.then(run, run).catch((e) => { console.warn('[fileWatch] 同步监听失败:', e) })
  return syncChain
}

function scheduleStop(delayMs: number): void {
  if (releaseTimer) clearTimeout(releaseTimer)
  releaseTimer = setTimeout(async () => {
    releaseTimer = null
    if (collectRoots().length) return
    await enqueueSync()
  }, Math.max(0, delayMs))
}

/** 申请目录监听（旧 API，保持兼容）：多个持有者共享根目录并集 */
export async function acquireFileWatch(roots: string[]): Promise<void> {
  leaseHolders++
  for (const r of roots || []) legacyRoots.add(String(r || '').trim())
  if (releaseTimer) {
    clearTimeout(releaseTimer)
    releaseTimer = null
  }
  await enqueueSync()
}

/** 释放旧 API 的监听见（最后一个旧持有者释放；仍有命名持有者时继续保留） */
export function releaseFileWatch(delayMs = WATCH_RELEASE_GRACE_MS): void {
  leaseHolders = Math.max(0, leaseHolders - 1)
  if (leaseHolders === 0) legacyRoots.clear()
  if (!collectRoots().length) scheduleStop(delayMs)
  else void enqueueSync()
}

/** 命名持有者申请目录监听（幂等）：同一 owner 反复调用只更新其根目录集合 */
export async function acquireFileWatchFor(owner: string, roots: string[]): Promise<void> {
  if (!owner) return
  ownerRoots.set(owner, new Set((roots || []).map((r) => String(r || '').trim()).filter(Boolean)))
  if (releaseTimer) {
    clearTimeout(releaseTimer)
    releaseTimer = null
  }
  await enqueueSync()
}

/** 命名持有者释放目录监听；其它持有者的根目录不受影响 */
export function releaseFileWatchFor(owner: string, delayMs = WATCH_RELEASE_GRACE_MS): void {
  if (!owner) return
  ownerRoots.delete(owner)
  if (!collectRoots().length) scheduleStop(delayMs)
  else void enqueueSync()
}

/** 当前是否持有目录监听（诊断用） */
export function isFileWatchActive(): boolean {
  return watching
}
