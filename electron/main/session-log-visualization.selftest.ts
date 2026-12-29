/**
 * session-log-visualization.selftest.ts — 日志存储型可视化的主进程集成自测
 *
 * 覆盖项目容易漏掉的接缝：
 * - 聊天日志中的 visualization/write 事件能投影到对应 assistant 消息；
 * - projectChat 只投影元数据，不把 HTML 带进聊天消息；
 * - readVisualization 从物理日志拼出最新 revision；
 * - 新 revision 写盘后缓存失效，不会返回旧 HTML。
 */

import * as fs from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { sessionLog } from './session-log'
import { chatSessionPath, loadChatWindow } from './chat-store'

export interface VisualizationLogCase {
  name: string
  ok: boolean
  detail?: string
}

export async function runSessionLogVisualizationSelfTest(): Promise<VisualizationLogCase[]> {
  const cases: VisualizationLogCase[] = []
  const add = (name: string, ok: boolean, detail?: string) => cases.push({ name, ok, ...(detail ? { detail } : {}) })
  const sid = `selftest-viz-${Date.now().toString(36)}`
  const chatId = `chat-${sid}`
  const file = join(process.env.AIMK_SELFTEST_USERDATA || '', 'chats', chatId, 'session.jsonl')
  fs.mkdirSync(dirname(file), { recursive: true })
  sessionLog.bindSessionFile(sid, file)
  try {
    sessionLog.appendRaw(sid, JSON.stringify({
      t: 'meta',
      chat: {
        id: chatId,
        messages: [
          { role: 'user', content: '画一个销售仪表盘', timestamp: 1 },
          { role: 'assistant', content: '', agentViewId: sid, agentTurn: 1, isExecuting: true, timestamp: 2 },
        ],
      },
    }))
    sessionLog.append(sid, 'visualization/write', {
      id: 'viz-log-1',
      title: '销售仪表盘',
      mode: 'wide',
      revision: 1,
      chunk: '<div class="dash">',
      done: false,
      bytes: 18,
      turn: 1,
      step: 1,
    })
    sessionLog.append(sid, 'visualization/write', {
      id: 'viz-log-1',
      title: '销售仪表盘',
      mode: 'wide',
      revision: 1,
      chunk: '<p>42</p></div>',
      done: true,
      bytes: 32,
      turn: 1,
      step: 2,
    })
    await sessionLog.flush(sid)

    const projected = sessionLog.projectChat(sid)
    const message = projected?.messages?.[1]
    const meta = message?.visualizations?.[0]
    add('聊天投影把日志里的可视化元数据挂到对应 assistant 消息',
      meta?.id === 'viz-log-1' && meta?.done === true && meta?.mode === 'wide' && meta?.bytes === 33)
    add('聊天消息只带元数据，不带 HTML 正文',
      !!meta && !Object.prototype.hasOwnProperty.call(meta, 'html'))

    const record = await sessionLog.readVisualization(file, 'viz-log-1', sid)
    add('按需读取日志正文：同一 revision 的两块 HTML 被正确拼接',
      record?.html === '<div class="dash"><p>42</p></div>' && record?.revision === 1)

    sessionLog.append(sid, 'visualization/write', {
      id: 'viz-log-1',
      title: '销售仪表盘 v2',
      mode: 'default',
      revision: 2,
      chunk: '<canvas id="chart"></canvas>',
      done: true,
      bytes: 27,
      turn: 1,
      step: 3,
    })
    await sessionLog.flush(sid)
    const nextRecord = await sessionLog.readVisualization(file, 'viz-log-1', sid)
    add('新 revision 写入后日志读取缓存失效，返回新正文与标题',
      nextRecord?.html === '<canvas id="chart"></canvas>'
        && nextRecord?.revision === 2
        && nextRecord?.title === '销售仪表盘 v2'
        && nextRecord?.mode === 'default')
  } finally {
    sessionLog.unbindSessionFile(sid)
    try { fs.rmSync(dirname(file), { recursive: true, force: true }) } catch { /* 临时目录清理失败不影响结论 */ }
  }

  // 旧版“工作区 HTML 文件”的一次性迁移：打开旧聊天时把文件吸收成日志事件。
  const legacyChatId = `legacy-${Date.now().toString(36)}`
  const legacyViewId = `agent-legacy-${Date.now().toString(36)}`
  const legacyChatFile = chatSessionPath(legacyChatId)
  const legacyWorkspace = resolve(process.env.AIMK_SELFTEST_USERDATA || '', 'legacy-workspace')
  const legacyArtifactDir = join(legacyWorkspace, '.aikm', 'visualizations', legacyChatId)
  const legacyArtifactFile = join(legacyArtifactDir, 'sales-dashboard.html')
  try {
    fs.mkdirSync(legacyArtifactDir, { recursive: true })
    fs.mkdirSync(dirname(legacyChatFile), { recursive: true })
    fs.writeFileSync(legacyArtifactFile, '<div id="legacy-dashboard">legacy</div>', 'utf8')
    fs.writeFileSync(legacyChatFile, JSON.stringify({
      seq: 1,
      t: 'meta',
      chat: {
        id: legacyChatId,
        title: '旧仪表盘',
        agentSessionId: legacyViewId,
        workspace: legacyWorkspace,
        messages: [
          { role: 'user', content: '画图', timestamp: 1 },
          {
            role: 'assistant',
            content: '已生成',
            timestamp: 2,
            agentViewId: legacyViewId,
            agentTurn: 1,
            executionUnits: [{
              description: 'write_file',
              status: 'success',
              args: { path: legacyArtifactFile },
              result: { path: legacyArtifactFile },
            }],
          },
        ],
      },
    }) + '\n', 'utf8')
    const loaded = await loadChatWindow(legacyChatId)
    const migrated = loaded?.messages?.[1]?.visualizations?.[0]
    add('旧版工作区 HTML 在打开聊天时迁移成日志可视化',
      migrated?.id?.startsWith('legacy-')
        && migrated?.title === 'sales dashboard'
        && migrated?.done === true)
    const migratedRecord = migrated
      ? await sessionLog.readVisualization(legacyChatFile, migrated.id, migrated.sessionId)
      : null
    add('迁移后的 HTML 与旧文件内容一致，且旧文件未被删除',
      migratedRecord?.html === '<div id="legacy-dashboard">legacy</div>'
        && fs.existsSync(legacyArtifactFile))
  } finally {
    try { fs.rmSync(dirname(legacyChatFile), { recursive: true, force: true }) } catch { /* 忽略 */ }
    try { fs.rmSync(legacyWorkspace, { recursive: true, force: true }) } catch { /* 忽略 */ }
  }
  return cases
}
