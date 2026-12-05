/**
 * 麦克风实时电平（0..1）：仅用于语音输入浮层的动画，不参与识别。
 *
 * 与语音笔记插件一致，直接从 PCM 采样计算 RMS，不再用 AnalyserNode 的
 * 8-bit 时域数据。AnalyserNode 的量化 + smoothingTimeConstant 会把电平整形，
 * 看起来容易只剩「有声 / 无声」两档。
 *
 * 性能约束：
 * - 只在「录音中」计算；空闲 / 识别阶段停止，避免和 ASR 抢音频线程；
 * - 用 ScriptProcessor 的 4096 帧 PCM（约 80ms），足够驱动 60ms 柱状图；
 * - 多路 openMicrophone 时只保留最新流的监听。
 */
type LevelListener = (level: number) => void

/** 麦克风可视化电平的 dB 映射范围：低于 floor 视为底噪，高于 ceil 满格 */
const LEVEL_FLOOR_DB = -58
const LEVEL_CEIL_DB = -10

let listener: LevelListener | null = null
let stopMonitor: (() => void) | null = null
let lastLevel = 0
let activeWanted = false

export function onMicLevel(cb: LevelListener | null): () => void {
  listener = cb
  if (cb) cb(lastLevel)
  return () => { if (listener === cb) listener = null }
}

/** 只在进行录音时启用采样；识别/空闲时停掉，避免影响流式识别延迟 */
export function setMicLevelActive(on: boolean): void {
  activeWanted = !!on
}

/** 绑定一条麦克风流；返回停止函数（新流会自动停掉旧的监听） */
export function watchMicLevel(stream: MediaStream): () => void {
  try { stopMonitor?.() } catch { /* 忽略 */ }
  const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext
  if (!Ctx || !stream.getAudioTracks().length) return () => {}
  let ctx: AudioContext | null = null
  let source: MediaStreamAudioSourceNode | null = null
  let processor: ScriptProcessorNode | null = null
  let sink: GainNode | null = null
  let stopped = false

  const stop = () => {
    if (stopped) return
    stopped = true
    try { if (processor) processor.onaudioprocess = null } catch { /* 忽略 */ }
    try { processor?.disconnect() } catch { /* 忽略 */ }
    try { source?.disconnect() } catch { /* 忽略 */ }
    try { sink?.disconnect() } catch { /* 忽略 */ }
    try { void ctx?.close() } catch { /* 忽略 */ }
    ctx = null
    source = null
    processor = null
    sink = null
    if (stopMonitor === stop) stopMonitor = null
  }

  try {
    const audioCtx: AudioContext = new Ctx()
    ctx = audioCtx
    source = audioCtx.createMediaStreamSource(stream)
    processor = audioCtx.createScriptProcessor(4096, 1, 1)
    // ScriptProcessor 必须接到 destination 才会持续触发；用 0 增益避免把麦克风播出来
    sink = audioCtx.createGain()
    sink.gain.value = 0
    processor.onaudioprocess = (event) => {
      if (stopped || !activeWanted) return
      try {
        const input = event.inputBuffer.getChannelData(0)
        let sum = 0
        let peak = 0
        for (let i = 0; i < input.length; i += 1) {
          const v = input[i]
          sum += v * v
          const abs = Math.abs(v)
          if (abs > peak) peak = abs
        }
        const rms = Math.sqrt(sum / Math.max(1, input.length))

        // PCM RMS → dB：-58dB（安静）→ 0，-10dB（大声）→ 1，再混入峰值让起音更明显。
        const toLevel = (db: number) => {
          const t = (db - LEVEL_FLOOR_DB) / (LEVEL_CEIL_DB - LEVEL_FLOOR_DB)
          return Math.max(0, Math.min(1, t))
        }
        const rmsDb = 20 * Math.log10(Math.max(rms, 1e-5))
        const peakDb = 20 * Math.log10(Math.max(peak, 1e-5))
        let level = Math.max(toLevel(rmsDb), toLevel(peakDb) * 0.82)
        if (level < 0.045) level = 0 // 底噪门限，避免静音时整排小柱抖动

        // 不做额外平滑：与语音笔记插件一致，PCM 每帧直接驱动柱子；
        // CSS 的 60ms height transition 已经足够让动画顺滑。
        lastLevel = level
        listener?.(level)
      } catch { /* 忽略单次读取失败 */ }
    }
    source.connect(processor)
    processor.connect(sink)
    sink.connect(audioCtx.destination)
    if (audioCtx.state === 'suspended') void audioCtx.resume().catch(() => {})
    for (const track of stream.getAudioTracks()) track.addEventListener('ended', stop, { once: true })
    stopMonitor = stop
    return stop
  } catch {
    stop()
    return () => {}
  }
}
