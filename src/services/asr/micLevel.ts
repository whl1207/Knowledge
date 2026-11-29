/**
 * 麦克风实时电平（0..1）：仅用于语音输入浮层的动画，不参与识别。
 *
 * 性能约束：
 * - 只在「录音中」采样；空闲 / 识别阶段停止 rAF/定时器，避免和 ASR 抢音频线程；
 * - 采样频率 50ms，足够驱动柱状图，不需要每帧读取 AnalyserNode；
 * - 多次 openMicrophone 时只保留最新流的监听。
 */
type LevelListener = (level: number) => void

let listener: LevelListener | null = null
let stopMonitor: (() => void) | null = null
let lastLevel = 0
let activeWanted = false
let setActive: ((on: boolean) => void) | null = null

export function onMicLevel(cb: LevelListener | null): () => void {
  listener = cb
  if (cb) cb(lastLevel)
  return () => { if (listener === cb) listener = null }
}

/** 只在进行录音时启用采样；识别/空闲时停掉，避免影响流式识别延迟 */
export function setMicLevelActive(on: boolean): void {
  activeWanted = !!on
  setActive?.(activeWanted)
}

/** 绑定一条麦克风流；返回停止函数（新流会自动停掉旧的监听） */
export function watchMicLevel(stream: MediaStream): () => void {
  try { stopMonitor?.() } catch { /* 忽略 */ }
  const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext
  if (!Ctx || !stream.getAudioTracks().length) return () => {}
  let ctx: AudioContext | null = null
  let timer: ReturnType<typeof setInterval> | null = null
  let smoothed = 0
  let stopped = false
  const stopTimer = () => {
    if (timer) { clearInterval(timer); timer = null }
  }
  const control = (on: boolean) => {
    if (stopped) return
    if (on && !timer) {
      timer = setInterval(() => {
        if (stopped || !ctx) return
        try {
          analyser.getByteTimeDomainData(data)
          let sum = 0
          for (let i = 0; i < data.length; i += 1) {
            const v = (data[i] - 128) / 128
            sum += v * v
          }
          const rms = Math.sqrt(sum / data.length)
          const target = Math.max(0, Math.min(1, rms * 5.5))
          smoothed = target > smoothed ? target * 0.65 + smoothed * 0.35 : target * 0.18 + smoothed * 0.82
          lastLevel = smoothed
          listener?.(smoothed)
        } catch { /* 忽略单次读取失败 */ }
      }, 50)
    } else if (!on) {
      stopTimer()
    }
  }
  const stop = () => {
    if (stopped) return
    stopped = true
    stopTimer()
    try { ctx?.close() } catch { /* 忽略 */ }
    ctx = null
    if (stopMonitor === stop) {
      stopMonitor = null
      setActive = null
    }
  }
  let analyser: AnalyserNode
  const data = new Uint8Array(512)
  try {
    const audioCtx: AudioContext = new Ctx()
    ctx = audioCtx
    const source = audioCtx.createMediaStreamSource(stream)
    analyser = audioCtx.createAnalyser()
    analyser.fftSize = 512
    analyser.smoothingTimeConstant = 0.6
    source.connect(analyser)
    for (const track of stream.getAudioTracks()) track.addEventListener('ended', stop, { once: true })
    stopMonitor = stop
    setActive = control
    control(activeWanted)
    return stop
  } catch {
    stop()
    return () => {}
  }
}
