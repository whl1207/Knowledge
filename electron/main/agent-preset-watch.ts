/**
 * agent-preset-watch.ts — 智能体预设目录的懒监听。
 *
 * 只做两件事：
 * 1. 首次 watch 时返回目录的**元数据清单**（路径 / mtime / size），不读预设正文；
 * 2. 文件变化后 350ms 合并，把变化的绝对路径批量推给渲染层。
 *
 * 不递归、不启动定时器、不读 JSON；面板卸载时立刻关掉。
 * 渲染层负责按路径增量读取，内置预设永远不会被文件覆盖。
 */
import * as fs from 'node:fs'
import { promises as fsp } from 'node:fs'
import { join } from 'node:path'

export interface AgentPresetFileMeta {
  path: string
  mtimeMs: number
  size: number
}

export interface AgentPresetWatchResult {
  ok: boolean
  dir: string
  files: AgentPresetFileMeta[]
  error?: string
}

let watcher: fs.FSWatcher | null = null
let watchedDir = ''
let debounce: ReturnType<typeof setTimeout> | null = null
const pending = new Set<string>()

function stop(): void {
  if (watcher) {
    try { watcher.close() } catch { /* ignore */ }
    watcher = null
  }
  if (debounce) {
    clearTimeout(debounce)
    debounce = null
  }
  watchedDir = ''
  pending.clear()
}

export async function scanAgentPresetMeta(dir: string): Promise<AgentPresetFileMeta[]> {
  const out: AgentPresetFileMeta[] = []
  const entries = await fsp.readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.agent')) continue
    const path = join(dir, entry.name)
    try {
      const stat = await fsp.stat(path)
      out.push({ path, mtimeMs: stat.mtimeMs, size: stat.size })
    } catch { /* 文件在扫描期间被删：跳过 */ }
  }
  out.sort((a, b) => a.path.localeCompare(b.path))
  return out
}

export async function startAgentPresetWatch(
  dir: string,
  onChange: (paths: string[]) => void,
): Promise<AgentPresetWatchResult> {
  stop()
  const folder = String(dir || '').trim()
  if (!folder) return { ok: false, dir: '', files: [], error: 'empty folder' }
  let files: AgentPresetFileMeta[]
  try {
    files = await scanAgentPresetMeta(folder)
  } catch (e: any) {
    return { ok: false, dir: folder, files: [], error: String(e?.message || e) }
  }
  watchedDir = folder
  try {
    watcher = fs.watch(folder, { persistent: false }, (_event, filename) => {
      if (filename) {
        const name = String(filename)
        if (name.toLowerCase().endsWith('.agent')) pending.add(join(folder, name))
      } else {
        // rename 等在部分平台不给 filename：整目录标记，让渲染层重扫元数据。
        pending.add('')
      }
      if (debounce) clearTimeout(debounce)
      debounce = setTimeout(() => {
        debounce = null
        const paths = [...pending]
        pending.clear()
        if (paths.length) onChange(paths)
      }, 350)
    })
    watcher.on('error', () => { /* 目录被删除/权限变化：停止，不反复报错 */ stop() })
  } catch (e: any) {
    stop()
    return { ok: false, dir: folder, files, error: String(e?.message || e) }
  }
  return { ok: true, dir: watchedDir, files }
}

export function stopAgentPresetWatch(): void {
  stop()
}
