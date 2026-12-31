/**
 * projection.selftest.ts — agent 时间线投影的跨轮隔离
 *
 * 回归点：同一个 agent 会话被跨轮 resume 时，bridge 视图里仍留着上一轮的 steps。
 * 新建的 assistant 消息如果直接投影，会把上一轮的工具卡片 / 思考过程追加到新消息里。
 * `minTurn` 是最后一道兜底：只投影本轮步骤，旧轮次一律跳过。
 *
 * 用法：`node scripts/run-selftests.mjs projection`
 */

import { projectKbInfo, projectStepsToUnits, projectUsage, projectVisualizations, settleRunningExecutionUnits } from './projection'

export interface ProjectionCase { name: string; ok: boolean; detail?: string }

function viewWithSteps() {
  return {
    turn: 2,
    searchEvents: [],
    steps: [
      {
        turn: 1,
        step: 1,
        stream: '',
        content: '上一轮正文',
        reasoning: '',
        toolCalls: [
          {
            callId: 'call-old',
            name: 'write_file',
            args: { path: 'old.txt', content: 'old' },
            status: 'success',
            result: { path: 'old.txt', bytes: 3 },
            startTime: 1,
            endTime: 2,
          },
        ],
        startTime: 1,
        endTime: 2,
      },
      {
        turn: 2,
        step: 1,
        stream: '',
        content: '本轮正文',
        reasoning: '',
        toolCalls: [
          {
            callId: 'call-new',
            name: 'write_file',
            // 模拟流式未闭合参数：JSON 去掉最后一个 `}`（前端从原文提取 content 字数）
            args: JSON.stringify({ path: 'new.txt', content: 'new' }).slice(0, -1),
            status: 'running',
            startTime: 3,
          },
        ],
        startTime: 3,
      },
    ],
  }
}

export function runProjectionSelfTest(): ProjectionCase[] {
  const cases: ProjectionCase[] = []
  const add = (name: string, ok: boolean, detail = '') => cases.push({ name, ok, detail })

  // 1) 不带 minTurn：兼容旧行为，全部步骤都投影（切模块后重新挂接运行中的会话）
  {
    const msg: any = { executionUnits: [] }
    projectStepsToUnits(msg, viewWithSteps())
    const ids = msg.executionUnits.map((u: any) => u.id)
    add('无 minTurn → 保留全部步骤', ids.includes('call-old') && ids.includes('call-new'), ids.join(','))
  }

  // 2) minTurn=2：上一轮的步骤 / 正文全部跳过，只剩本轮工具
  {
    const msg: any = { executionUnits: [] }
    projectStepsToUnits(msg, viewWithSteps(), { minTurn: 2 })
    const ids = msg.executionUnits.map((u: any) => u.id)
    add('minTurn=2 → 跳过上一轮', !ids.includes('call-old') && ids.includes('call-new'), ids.join(','))
    add('minTurn=2 → 跳过上一轮正文', !msg.executionUnits.some((u: any) => u.id === 'content-1-1'))
    const tool = msg.executionUnits.find((u: any) => u.id === 'call-new')
    add('本轮工具保留流式原始参数', typeof tool?.args === 'string' && tool.args.includes('new.txt'))
  }

  // 3) 旧消息本身已经在消息里的单元不被新投影覆盖（按 id 合并）
  {
    const msg: any = {
      executionUnits: [
        { id: 'call-new', status: 'success', result: 'done', description: 'write_file' },
      ],
    }
    projectStepsToUnits(msg, viewWithSteps(), { minTurn: 2 })
    const tool = msg.executionUnits.find((u: any) => u.id === 'call-new')
    // 视图里是 running 且无结果 → 不能用它覆盖已经带结果的同 id 单元
    add('已有结果的同 id 单元不被中间态覆盖', tool?.status === 'success' && tool?.result === 'done')
  }

  // 4) 旧数据没有 turn 字段：保持兼容，照常投影（不能因此整段消失）
  {
    const v: any = {
      turn: 3,
      searchEvents: [],
      steps: [{ step: 1, stream: '无 turn 的旧数据', content: '', reasoning: '', toolCalls: [], startTime: 1 }],
    }
    const msg: any = { executionUnits: [] }
    projectStepsToUnits(msg, v, { minTurn: 3 })
    add('缺 turn 的旧步骤仍投影', msg.executionUnits.length === 1, `units=${msg.executionUnits.length}`)
  }

  // 5) 右上角运行信息：轮/步即使本步还没拿到 usage 也要跟着事件推进
  {
    const msg: any = {}
    projectUsage(msg, { turn: 2, step: 4 })
    add('无 usage 时也投影轮/步', msg.agentTurn === 2 && msg.agentStep === 4, `T${msg.agentTurn}/S${msg.agentStep}`)
    add('无 usage 时不写 tokenStats', msg.tokenStats === undefined)
  }

  // 6) 单轮口径 + 缓存命中：总量取 turnUsageTotal（不是会话累计 usageTotal）
  {
    const msg: any = {}
    projectUsage(msg, {
      turn: 3,
      step: 5,
      usageTotal: 999999,          // 会话累计（跨轮）——不应被消息拿走
      turnUsageTotal: 1200,        // 本轮累计
      turnPromptTotal: 5000,       // 本轮各步 prompt 之和（缓存比例分母）
      turnCachedTotal: 3500,       // 本轮命中之和
      turnCacheReported: true,
      lastUsage: { promptTokens: 800, completionTokens: 200, totalTokens: 1000, cachedTokens: 600, cacheReported: true },
    })
    add('轮/步投影', msg.agentTurn === 3 && msg.agentStep === 5, `T${msg.agentTurn}/S${msg.agentStep}`)
    add('消息总量取本轮累计而不是会话累计', msg.tokenStats?.totalTokens === 1200, `total=${msg.tokenStats?.totalTokens}`)
    add('上下文占用仍取最后一步 prompt', msg.tokenStats?.promptTokens === 800, `prompt=${msg.tokenStats?.promptTokens}`)
    add('缓存字段投影（命中/分母）',
      msg.tokenStats?.cacheReported === true && msg.tokenStats?.cachedTokens === 3500 && msg.tokenStats?.promptTokensTotal === 5000,
      `cached=${msg.tokenStats?.cachedTokens} promptTotal=${msg.tokenStats?.promptTokensTotal}`)
  }

  // 7) 来源不报缓存：不写缓存字段（界面据此不显示缓存比例，而不是显示 0%）
  {
    const msg: any = {}
    projectUsage(msg, {
      turn: 1,
      step: 1,
      turnUsageTotal: 100,
      turnPromptTotal: 80,
      turnCacheReported: false,
      lastUsage: { promptTokens: 80, completionTokens: 20, totalTokens: 100 },
    })
    add('来源不报缓存 → 不写缓存字段', msg.tokenStats?.cacheReported === undefined && msg.tokenStats?.cachedTokens === undefined)
    add('普通 usage 仍投影总量', msg.tokenStats?.totalTokens === 100, `total=${msg.tokenStats?.totalTokens}`)
  }

  // 8) P0：知识召回不能把切片身份裁掉；旧存档无新字段时仍兼容
  {
    const msg: any = {}
    const processed = new Set<string>()
    projectKbInfo(msg, { steps: [{ toolCalls: [{ callId: 'kb1', name: 'kb_search', status: 'success', result: { value: { kbPaths: ['/kb/a.kb'], blocks: [
      { blockId: 'block-a', filePath: '/notes/a.md', label: 'A', content: 'alpha', similarity: 0.9, blockHash: 'h1', kbPath: '/kb/a.kb' },
      { blockId: 'block-b', filePath: '/notes/b.md', label: 'B', content: 'beta', similarity: 0.8, kbPath: '/kb/b.kb' },
      { label: 'legacy', content: 'old', similarity: 0.4 },
    ] } } }] }] }, processed)
    const rb = msg.kbInfo?.relevantBlocks || []
    add('kb_search 召回保留 blockId/filePath/blockHash/kbPath', rb[0]?.blockId === 'block-a' && rb[0]?.filePath === '/notes/a.md' && rb[0]?.blockHash === 'h1' && rb[0]?.kbPath === '/kb/a.kb', JSON.stringify(rb[0]))
    add('多知识库块各自保留 kbPath，旧块无身份仍兼容', rb[1]?.kbPath === '/kb/b.kb' && rb[2]?.blockId === '' && rb[2]?.label === 'legacy', JSON.stringify(rb.slice(1)))
    projectKbInfo(msg, { steps: [{ toolCalls: [{ callId: 'kb1', name: 'kb_search', status: 'success', result: { value: { blocks: [{ blockId: 'dup', content: 'dup' }] } } }] }] }, processed)
    add('同一 callId 不重复追加召回块', msg.kbInfo.relevantBlocks.length === 3, `len=${msg.kbInfo.relevantBlocks.length}`)
  }

  // 9) visualize：日志元数据投影 + 工具入参脱敏（不把整份 HTML 塞进聊天消息）
  {
    const msg: any = { executionUnits: [] }
    const view: any = {
      id: 'agent-1',
      turn: 1,
      searchEvents: [],
      steps: [{
        turn: 1,
        step: 1,
        toolCalls: [{
          callId: 'viz-call',
          name: 'visualize',
          status: 'success',
          args: { title: '销售', html: '<div>'.repeat(1000), done: false },
          result: {
            visualization: {
              id: 'viz-1',
              sessionId: 'agent-1',
              title: '销售',
              mode: 'wide',
              revision: 1,
              done: true,
              bytes: 1024,
              startedSeq: 1,
              updatedSeq: 2,
              turn: 1,
              step: 1,
            },
          },
        }],
      }],
    }
    projectStepsToUnits(msg, view)
    projectVisualizations(msg, view)
    const unit = msg.executionUnits[0]
    add('visualize 工具入参在聊天投影中脱敏', unit?.args?.html === undefined && unit?.args?.htmlOmitted === true && unit.args.title === '销售')
    add('visualize 成功结果投影成消息的内联卡片元数据', msg.visualizations?.[0]?.id === 'viz-1' && msg.visualizations[0].mode === 'wide')

    const ptcMsg: any = { executionUnits: [] }
    projectVisualizations(ptcMsg, {
      id: 'agent-1',
      steps: [{
        toolCalls: [{
          name: 'run_code',
          status: 'success',
          result: {},
          preview: {
            kind: 'ptc-run',
            toolCalls: [{ name: 'visualize', ok: true, visualization: {
              id: 'viz-ptc',
              sessionId: 'agent-1',
              title: 'PTC',
              mode: 'default',
              revision: 1,
              done: true,
              bytes: 50,
              startedSeq: 5,
              updatedSeq: 5,
            } }],
          },
        }],
      }],
    })
    add('PTC 内的 visualize 也能投影为卡片元数据', ptcMsg.visualizations?.[0]?.id === 'viz-ptc')

    // 流式参数：每次增量都要更新摘要里的 HTML 字数（不能卡在第一次截断后的长度）
    const liveMsg: any = { executionUnits: [] }
    const liveView: any = {
      turn: 1,
      searchEvents: [],
      steps: [{ turn: 1, step: 1, toolCalls: [{ callId: 'live-viz', name: 'visualize', status: 'running', args: '{"title":"直播","html":"<div>1' }] }],
    }
    projectStepsToUnits(liveMsg, liveView)
    const liveUnit = liveMsg.executionUnits[0]
    const before1 = liveUnit?.args?.htmlChars
    liveView.steps[0].toolCalls[0].args = '{"title":"直播","html":"<div>1234567890'
    projectStepsToUnits(liveMsg, liveView)
    const liveUnit2 = liveMsg.executionUnits[0]
    add('visualize 流式参数每次增量都推进 HTML 字数统计',
      liveUnit?.args?.__streaming === true
        && liveUnit2?.args?.__streaming === true
        && liveUnit2.args.htmlChars > before1
        && liveUnit2.args.title === '直播')
  }

  // 10) 轮次结束收口：遗留 running 单元不能继续被当成运行中
  {
    const msg: any = {
      executionUnits: [
        { id: 'r1', status: 'running', stepType: 'reasoning', startTime: 1000 },
        { id: 't1', status: 'success', stepType: 'tool', startTime: 1100, endTime: 1200 },
      ],
    }
    const changed = settleRunningExecutionUnits(msg, 'cancelled', 5000)
    const r1 = msg.executionUnits.find((u: any) => u.id === 'r1')
    const t1 = msg.executionUnits.find((u: any) => u.id === 't1')
    add('收口运行中单元：写入终态与结束时间',
      changed && r1?.status === 'cancelled' && r1?.endTime === 5000,
      JSON.stringify(r1))
    add('收口时保留已完成单元', t1?.status === 'success' && t1?.endTime === 1200, JSON.stringify(t1))
    add('已收口的消息再次调用不重复改动', settleRunningExecutionUnits(msg, 'success', 9000) === false)
  }

  // 11) 思考单元在数量不变时更新，必须推进版本（界面排序缓存依赖它失效）
  {
    const msg: any = { executionUnits: [] }
    const view: any = {
      turn: 1,
      searchEvents: [],
      steps: [{ turn: 1, step: 1, stream: '', content: '', reasoning: ' Both voices', toolCalls: [], startTime: 1000 }],
    }
    projectStepsToUnits(msg, view)
    const v0 = Number(msg.executionUnitsVersion) || 0
    view.steps[0].reasoning = ' Both voices generated files of nearly identical size'
    projectStepsToUnits(msg, view)
    const unit = msg.executionUnits.find((u: any) => u.id === 'reasoning-1-1')
    add('同长度思考文本更新会推进 executionUnitsVersion',
      v0 > 0 && Number(msg.executionUnitsVersion) > v0 && String(unit?.result).includes('generated files'),
      `v=${v0}->${msg.executionUnitsVersion} result=${String(unit?.result).slice(0, 40)}`)
  }

  // 12) 工具单元保留整步边界：组耗时包含漫长的模型生成/参数流式，而不仅是工具执行毫秒数
  {
    const msg: any = { executionUnits: [] }
    const view: any = {
      turn: 1,
      searchEvents: [],
      steps: [{
        turn: 1,
        step: 1,
        stream: '',
        content: '',
        reasoning: '',
        startTime: 1000,
        endTime: 132000,
        toolCalls: [{
          callId: 'write-long',
          name: 'write_file',
          status: 'success',
          startTime: 131995,
          endTime: 132000,
          result: { path: 'client.mjs' },
        }],
      }],
    }
    projectStepsToUnits(msg, view)
    const tool = msg.executionUnits.find((u: any) => u.id === 'write-long')
    add('工具投影带整步起止时间，长内容写入的生成耗时不会被工具执行时间覆盖',
      tool?.stepStartTime === 1000 && tool?.stepEndTime === 132000
        && tool?.startTime === 131995 && tool?.endTime === 132000,
      JSON.stringify(tool))
  }

  return cases
}
