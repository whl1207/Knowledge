/**
 * lan-fs-guard.selftest.ts — 访客文件接口不能读写知识库数据
 *
 * 这些路径即使落在「访客文件目录」内，也必须由 /api/kb/* 的成员 ACL 通道接管；
 * 文件接口一律拒绝，目录列表也必须过滤掉。
 */

import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { Readable } from 'node:stream'
import { handleLanFsRequest, resolveInRoot } from './lan-fs-api'

export interface LanFsGuardCase {
  name: string
  ok: boolean
  detail?: string
}

interface FakeRes {
  statusCode: number
  body: any
  setHeader: (k: string, v: any) => void
  end: (chunk?: any) => void
}

function parseQuery(url: string): Record<string, string> {
  const out: Record<string, string> = {}
  const q = url.indexOf('?')
  if (q < 0) return out
  for (const part of url.slice(q + 1).split('&')) {
    const eq = part.indexOf('=')
    if (eq < 0) continue
    try { out[decodeURIComponent(part.slice(0, eq))] = decodeURIComponent(part.slice(eq + 1)) } catch { /* ignore */ }
  }
  return out
}

async function request(root: string, method: 'GET' | 'POST', api: string, payload?: any, query = ''): Promise<FakeRes> {
  const res: FakeRes = {
    statusCode: 0,
    body: null,
    setHeader: () => {},
    end: (chunk: any) => {
      if (typeof chunk === 'string') res.body = chunk
      else if (chunk != null) res.body = chunk.toString('utf8')
    },
  }
  const rawBody = method === 'POST' ? JSON.stringify(payload || {}) : ''
  const req: any = method === 'POST'
    ? Readable.from(rawBody ? [Buffer.from(rawBody, 'utf8')] : [])
    : { on: () => {} }
  req.method = method
  req.url = `/api/fs/${api}${query}`
  req.headers = {}
  await handleLanFsRequest(
    req,
    res as any,
    `/api/fs/${api}`,
    { root, allowWrite: true },
    (key) => parseQuery(req.url)[key] || '',
  )
  return res
}

function json(res: FakeRes): any {
  try { return JSON.parse(res.body) } catch { return null }
}

export async function runLanFsGuardSelfTest(): Promise<LanFsGuardCase[]> {
  const cases: LanFsGuardCase[] = []
  const add = (name: string, ok: boolean, detail?: string) => cases.push({ name, ok, ...(detail ? { detail } : {}) })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aikm-lanfs-'))
  try {
    fs.writeFileSync(path.join(root, 'secret.kb'), 'top-secret', 'utf8')
    fs.writeFileSync(path.join(root, 'vectors.kbdb'), 'secret-db', 'utf8')
    fs.writeFileSync(path.join(root, 'note.md'), '# hello', 'utf8')

    add('路径解析拒绝 .kb', resolveInRoot(root, 'secret.kb') === null)
    add('路径解析拒绝 .kbdb', resolveInRoot(root, 'vectors.kbdb') === null)
    add('路径解析仍允许普通笔记', resolveInRoot(root, 'note.md') !== null)

    const list = json(await request(root, 'POST', 'list', { offset: 0, limit: 100 }))
    const names = (list?.entries || []).map((x: any) => x.label || x.name)
    add('目录列表过滤知识库文件', names.includes('note.md') && !names.includes('secret.kb') && !names.includes('vectors.kbdb'),
      names.join(','))

    const read = await request(root, 'GET', 'read', undefined, '?path=secret.kb')
    add('读取 .kb 被拒绝', read.statusCode === 403, `status=${read.statusCode}`)

    const write = await request(root, 'POST', 'write', { path: 'secret.kb', content: 'pwned' })
    const after = fs.readFileSync(path.join(root, 'secret.kb'), 'utf8')
    add('写入 .kb 被拒绝', write.statusCode === 403 && after === 'top-secret', `status=${write.statusCode} content=${after}`)

    const normal = await request(root, 'GET', 'read', undefined, '?path=note.md')
    const data = json(normal)
    add('普通文件读取仍可用', normal.statusCode === 200 && data?.ok === true && String(data?.content).includes('hello'))
  } finally {
    try { fs.rmSync(root, { recursive: true, force: true }) } catch { /* ignore */ }
  }
  return cases
}
