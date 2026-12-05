<script setup lang="ts">
  /**
   * VoiceInputOverlay.vue — 全局语音输入的**唯一视觉提示**（整个应用只挂一次，见 App.vue）
   *
   * 为什么需要它：语音输入现在可以落在任何输入框（搜索框 / 设置字段 / 对话框输入框…），
   * 那些地方原本没有麦克风按钮，用户看不到「到底在录没有、声音进没进去、结果会落在哪」。
   * 所以它统一负责回答三件事：
   *   ① 正在录音吗（红色麦克风 + 跳动波形；识别阶段换成转圈）；
   *   ② 正在输入到哪个框（落点名，纯文本输入框没有自己的录音提示，这是唯一的反馈）；
   *   ③ 刚才那句话（流式引擎的实时文字，说完即写入落点）。
   *
   * 状态全部来自 globalVoice.ts 的 voiceState —— 本组件不发指令、不做判断，只做展示和两个点击动作
   * （点面板 = 结束录音并识别；✕ = 收起悬浮麦克风）。
   * 注意：**报错 / 缺配置不走这里**（统一由 globalVoice 用 ElMessage 弹出）——
   * 这个浮层只表示「正在录音 / 正在识别 / 刚写完」，不用红色去显示错误。
   */
  import { computed, reactive, ref, watch, onBeforeUnmount } from 'vue'
  import { usestore } from '@/store'
  import { startVoice, stopVoice, voiceOverlayVisible, voiceState } from '@/services/asr/globalVoice'

  /**
   * system=true：这是「系统级听写的独立悬浮窗」，不是应用内浮层。
   * 它整窗鼠标穿透、不抢焦点，所以不显示可点击的结束 / 取消按钮；
   * 结束方式改为「再按一次快捷键」，避免点击悬浮窗把前台应用切走。
   */
  const props = defineProps<{ system?: boolean }>()

  const store = usestore()
  const zh = computed(() => store.locales === 'zh')

  /** 设置页可调的悬浮框宽度（px；160~600） */
  const floatWidth = computed(() => {
    // 主窗口读 store；系统悬浮窗读镜像 voiceState（设置变更会通过状态通道立即同步）
    const n = Number(voiceState.floatWidth ?? store.AIconfig?.asr?.floatWidth)
    return Number.isFinite(n) ? Math.max(160, Math.min(600, Math.round(n))) : 270
  })
  const overlayStyle = computed(() => ({ maxWidth: `min(${floatWidth.value}px, calc(100vw - 32px))` }))
  const pillStyle = computed(() => ({ width: `min(${floatWidth.value}px, calc(100vw - 32px))` }))

  /**
   * 常驻悬浮麦克风：热键在任何机器上都不一定百分百进到窗口（系统级快捷键与窗口按键两条路径
   * 互相兜底，但环境差异仍可能存在），所以再给一个**看得见、点得到、可拖动**的入口 ——
   * 点它就是一次语音输入，录音时的提示面板一定在。可在「设置 → 语音 → 输入」里关掉（✕ 同效）。
   *
   * 位置按「距右下角的像素偏移」记住（存在 asr.floatPos），拖动后立刻落盘。
   */
  const FAB_SIZE = 36
  const FAB_MARGIN = 4
  /** 拖动期间的实时位置（null = 用存档位置） */
  const dragPos = reactive<{ right: number | null; bottom: number | null }>({ right: null, bottom: null })

  /**
   * 存档位置必须**每次求值都从 store 现读**：早期版本在 setup 里抓了一份快照，
   * 拖动把新位置写进 store 后快照还是旧的，松手就「弹回原位」。
   */
  const savedPos = () => {
    const p = (store.AIconfig?.asr?.floatPos || {}) as { right?: number; bottom?: number }
    return { right: typeof p.right === 'number' ? p.right : 14, bottom: typeof p.bottom === 'number' ? p.bottom : 84 }
  }

  const fabStyle = computed(() => {
    const saved = clampPos(dragPos.right ?? savedPos().right, dragPos.bottom ?? savedPos().bottom)
    return { right: `${saved.right}px`, bottom: `${saved.bottom}px` }
  })

  /** 把坐标夹进可视区：拖出窗口后还能拖回来 */
  const clampPos = (right: number, bottom: number) => {
    const maxRight = Math.max(FAB_MARGIN, window.innerWidth - FAB_SIZE - FAB_MARGIN)
    const maxBottom = Math.max(FAB_MARGIN, window.innerHeight - FAB_SIZE - FAB_MARGIN)
    return {
      right: Math.min(Math.max(right, FAB_MARGIN), maxRight),
      bottom: Math.min(Math.max(bottom, FAB_MARGIN), maxBottom),
    }
  }

  let drag: { startX: number; startY: number; baseRight: number; baseBottom: number; moved: boolean; touch: boolean } | null = null

  const onFabPointerDown = (e: PointerEvent) => {
    // 只处理主键 / 触摸；✕ 的点击由它自己 stop
    if (e.button !== 0) return
    e.preventDefault() // 关键：不让输入框丢焦点，落点仍是用户点进去的那个框
    const base = clampPos(dragPos.right ?? savedPos().right, dragPos.bottom ?? savedPos().bottom)
    drag = {
      startX: e.clientX,
      startY: e.clientY,
      baseRight: base.right,
      baseBottom: base.bottom,
      moved: false,
      touch: e.pointerType === 'touch',
    }
    window.addEventListener('pointermove', onFabPointerMove)
    window.addEventListener('pointerup', onFabPointerUp)
    // 触摸被系统夺走（来电 / 手势 / 页面滚动）时收尾，否则本次按下会一直挂着，
    // 下一次抬起会被当成「点击」去开始 / 结束语音
    window.addEventListener('pointercancel', onFabPointerCancel)
  }

  const onFabPointerMove = (e: PointerEvent) => {
    if (!drag) return
    const dx = e.clientX - drag.startX
    const dy = e.clientY - drag.startY
    // 手指比鼠标抖：触屏把「这算拖动还是点击」的阈值放宽，点一下不会因为抖动变成拖动
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < (drag.touch ? 10 : 4)) return
    drag.moved = true
    const next = clampPos(drag.baseRight - dx, drag.baseBottom - dy)
    dragPos.right = next.right
    dragPos.bottom = next.bottom
  }

  const onFabPointerUp = () => {
    window.removeEventListener('pointermove', onFabPointerMove)
    window.removeEventListener('pointerup', onFabPointerUp)
    window.removeEventListener('pointercancel', onFabPointerCancel)
    const moved = !!drag?.moved
    drag = null
    if (moved) {
      // 拖动：记住新位置（不触发语音输入）
      try {
        store.AIconfig.asr.floatPos = { right: dragPos.right ?? 14, bottom: dragPos.bottom ?? 84 }
        store.saveConfig()
      } catch { /* 写盘失败下次仍是默认位置 */ }
      dragPos.right = null
      dragPos.bottom = null
      return
    }
    // 没移动 = 点击：开始 / 结束一次语音输入
    dragPos.right = null
    dragPos.bottom = null
    if (voiceState.phase === 'idle') void startVoice()
    else void stopVoice()
  }

  /** 触摸被系统取消（来电 / 手势 / 页面滚动夺走指针）：丢掉这次按下，不开始也不结束 */
  const onFabPointerCancel = () => {
    window.removeEventListener('pointermove', onFabPointerMove)
    window.removeEventListener('pointerup', onFabPointerUp)
    window.removeEventListener('pointercancel', onFabPointerCancel)
    drag = null
    dragPos.right = null
    dragPos.bottom = null
  }

  /** 悬浮麦克风提示：把当前快捷键一并说清 */
  const fabTitle = computed(() => {
    const key = voiceState.hostShortcutActive || voiceState.shortcutDisplay
    return zh.value
      ? `语音输入：点击开始，再点一次结束；可拖动调整位置${key ? `（快捷键 ${key}）` : ''}`
      : `Voice input: click to start, click again to finish; drag to move${key ? ` (shortcut ${key})` : ''}`
  })

  /** 关掉悬浮麦克风（同一个开关也出现在设置页里） */
  const hideFloatingMic = () => {
    try {
      store.AIconfig.asr.floatButton = false
      store.saveConfig()
    } catch { /* 写盘失败不影响本次隐藏 */ }
  }

  /**
   * 方块波形：每 50ms 把当前电平推入历史，最新在右侧、旧值向左移动。
   * 每个采样点画成一个方块，高度 = 该时刻的录音电平。
   */
  // 和语音笔记插件保持一致：48 根柱、60ms 采样，柱子更宽，滚动更容易看清
  const BAR_COUNT = 48
  const waveLevels = ref<number[]>(Array(BAR_COUNT).fill(0))
  let waveTimer: ReturnType<typeof setInterval> | null = null
  const startWave = () => {
    if (waveTimer) return
    waveLevels.value = Array(BAR_COUNT).fill(0)
    waveTimer = setInterval(() => {
      const level = Math.max(0, Math.min(1, Number(voiceState.level) || 0))
      waveLevels.value = [...waveLevels.value.slice(1), level]
    }, 60)
  }
  const stopWave = () => {
    if (waveTimer) { clearInterval(waveTimer); waveTimer = null }
  }
  watch(() => voiceState.phase, (phase) => {
    if (phase === 'listening') startWave()
    else stopWave()
  }, { immediate: true })
  onBeforeUnmount(stopWave)

  const barHeight = (i: number): number => {
    const level = Math.max(0, Math.min(1, Number(waveLevels.value[i] ?? 0)))
    // 与语音笔记插件同一套视觉：2~18px 线性高度，低电平不会被平方根抬得过高
    return Math.max(2, Math.round(2 + level * 16))
  }

  /** 阶段文案：应用内和系统悬浮窗使用同一套最短状态 */
  const title = computed(() => {
    if (voiceState.phase === 'starting') return zh.value ? '正在启动…' : 'Starting…'
    if (voiceState.phase === 'processing') return zh.value ? '识别中…' : 'Transcribing…'
    if (voiceState.phase === 'listening') return zh.value ? '正在语音输入…' : 'Listening…'
    return ''
  })

  /**
   * 应用内是否显示面板：
   * 系统级听写由独立悬浮窗负责（props.system=true）；应用内这一份必须隐藏，
   * 否则 AI-KM 窗口在前台/可见时会同时出现两个面板。
   */
  const panelVisible = computed(() =>
    voiceOverlayVisible.value && (props.system || voiceState.mode === 'dom')
  )

  /**
   * 面板本身也是「结束并识别」的入口。
   *
   * 为什么必须有：录音一开始，悬浮麦克风就会被面板取代（见模板里的 v-if 互斥）。
   * 桌面还能按快捷键 / Esc，触屏（Windows 触屏、安卓、手机网页）没有这些输入方式，
   * 面板若不响应点击，录音就永远停不下来 —— 也就永远等不到识别结果。
   *
   * 只在「收音中」可点：启动中（正在加载模型）点它没有可识别的内容，
   * 识别中再点一次也只会重复结束。系统悬浮窗整窗鼠标穿透，不能点。
   */
  const canFinish = computed(() => !props.system && voiceState.phase === 'listening')
  const finishHint = computed(() => zh.value
    ? '点击面板结束录音并开始识别'
    : 'Tap the panel to stop recording and transcribe')

  /** 按下的起点：手指在面板上滑动（想滚动页面）不能当成点击 */
  let pillPress: { id: number; x: number; y: number } | null = null

  const onPillPointerDown = (e: PointerEvent) => {
    if (!canFinish.value || e.button !== 0) return
    // 关键：不让输入框丢焦点 —— 落点仍是用户点进去的那个框；
    // 触屏上还能避免软键盘收起、视口跟着跳一下
    e.preventDefault()
    pillPress = { id: e.pointerId, x: e.clientX, y: e.clientY }
    // 捕获指针：手指 / 鼠标移出面板范围后才抬起，也能收到 pointerup
    try { (e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId) } catch { /* 不支持就靠 pointerup */ }
  }

  /** 这次按下被判成「滑动」时，吞掉紧随其后的 click（否则滑动也会结束一次录音） */
  let swallowClick = false

  const onPillPointerUp = (e: PointerEvent) => {
    const press = pillPress
    pillPress = null
    if (!press || press.id !== e.pointerId) return
    try { (e.currentTarget as HTMLElement | null)?.releasePointerCapture?.(e.pointerId) } catch { /* 忽略 */ }
    if (!canFinish.value) return
    // 滑动距离过大 = 用户想滚页面，不当作点击；触屏给宽一点，手指总会抖
    if (Math.abs(e.clientX - press.x) + Math.abs(e.clientY - press.y) > 10) {
      swallowClick = true
      setTimeout(() => { swallowClick = false }, 300)
      return
    }
    void stopVoice()
  }

  /** 触摸被系统取消（来电 / 手势 / 滚动夺走指针）：清掉本次按下，别让下一次抬起误触发 */
  const onPillPointerCancel = () => { pillPress = null }

  /**
   * 兜底：只有 click（没有 pointerdown/up 序列）时也能结束。
   * 读屏软件（TalkBack / VoiceOver）的「双击激活」、键盘触发的 click 都走这条；
   * 常规鼠标 / 触摸已经在 pointerup 里结束并进入 processing，这里的 canFinish 会是 false，不会重复调用。
   */
  const onPillClick = () => {
    if (swallowClick || !canFinish.value) return
    void stopVoice()
  }


</script>

<template>
  <!-- 传送到 body：任何模块 / 浮层之上都能显示（z-index 高于设置浮层与 Element Plus 弹窗） -->
  <Teleport to="body">
    <!-- 常驻悬浮麦克风（空闲时；点击=一次语音输入，按住可拖动位置，录音时换成下面的面板） -->
    <button
      v-if="!props.system && !voiceOverlayVisible && voiceState.ready && store.AIconfig?.asr?.floatButton !== false"
      class="voice-fab"
      :class="{ dragging: dragPos.right !== null }"
      :style="fabStyle"
      :title="fabTitle"
      @pointerdown="onFabPointerDown"
    >
      <i class="fa fa-microphone"></i>
      <span class="voice-fab-close" :title="zh ? '不再显示悬浮麦克风（可在设置 → 语音 → 输入 里重新打开）' : 'Hide the floating mic (re-enable under Settings → Voice → ASR)'" @pointerdown.prevent.stop @click.stop="hideFloatingMic">×</span>
    </button>

    <div v-if="panelVisible" class="voice-overlay" :style="overlayStyle" :class="[`phase-${voiceState.phase}`, { 'voice-overlay-system': props.system }]">
      <div
        class="voice-pill"
        :style="pillStyle"
        :class="{ 'voice-pill-tappable': canFinish, 'voice-pill-compact': !voiceState.partial, 'voice-pill-processing': voiceState.phase === 'processing' }"
        :role="canFinish ? 'button' : undefined"
        :title="canFinish ? finishHint : undefined"
        :aria-label="canFinish ? finishHint : undefined"
        @pointerdown="onPillPointerDown"
        @pointerup="onPillPointerUp"
        @pointercancel="onPillPointerCancel"
        @click="onPillClick"
      >
        <!-- 流式文字在上，方块波形在下；识别时波形冻结、面板发光 -->
        <div class="voice-stream">
          <div v-if="voiceState.partial" class="voice-partial">{{ voiceState.partial }}</div>
          <span v-if="voiceState.phase === 'listening' || voiceState.phase === 'processing'" class="voice-wave" :class="{ 'voice-wave-frozen': voiceState.phase === 'processing' }">
            <span v-for="i in BAR_COUNT" :key="i" class="voice-wave-dot" :style="{ height: barHeight(i - 1) + 'px' }"></span>
          </span>
          <span v-else class="voice-icon">
            <span class="voice-spin"></span>
          </span>
        </div>

      </div>
    </div>
  </Teleport>
</template>

<style scoped>
  /* ---- 常驻悬浮麦克风：右下角小圆钮，不抢焦点（mousedown.prevent），默认半透明 ---- */
  .voice-fab {
    position: fixed;
    right: 14px;
    /* 抬到输入卡片操作行上方：默认布局下右下角是「发送」按钮 */
    bottom: 84px;
    z-index: 3900;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 15px;
    cursor: grab;
    /* 拖动时不要选中文本 / 触发触摸滚动 */
    touch-action: none;
    user-select: none;
    color: var(--fontColor, #eee);
    background-color: var(--menuColor, #2b2b2b);
    border: 1px solid var(--borderColor, #555);
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.3);
    opacity: 0.55;
    transition: opacity 0.15s ease, border-color 0.15s ease, transform 0.15s ease;
  }
  .voice-fab:hover {
    opacity: 1;
    border-color: var(--fontActiveColor, #4c9aff);
    color: var(--fontActiveColor, #4c9aff);
    transform: scale(1.06);
  }
  /* 拖动中：跟手、不加过渡、光标抓取态 */
  .voice-fab.dragging {
    transition: none;
    opacity: 1;
    cursor: grabbing;
    transform: none;
  }
  /* ✕ 只在悬停时出现，避免小圆钮上一直挂着一个叉 */
  .voice-fab-close {
    position: absolute;
    top: -6px;
    right: -6px;
    width: 16px;
    height: 16px;
    line-height: 14px;
    text-align: center;
    border-radius: 50%;
    font-size: 11px;
    color: var(--fontColor, #eee);
    background-color: var(--menuActiveColor, rgba(76, 154, 255, 0.35));
    border: 1px solid var(--borderColor, #555);
    opacity: 0;
    transition: opacity 0.15s ease;
  }
  .voice-fab:hover .voice-fab-close { opacity: 1; }

  /* 容器只负责定位：本身不吃鼠标事件，避免挡住下面的输入框 / 按钮 */
  .voice-overlay {
    position: fixed;
    left: 50%;
    bottom: 92px;
    transform: translateX(-50%);
    z-index: 4000;
    pointer-events: none;
    width: auto;
    max-width: min(270px, calc(100vw - 32px));
  }

  /* 系统级听写的独立悬浮窗：组件是 Teleport 到 body 的，父容器的 deep 样式管不到，
     所以在组件自己身上把面板压到窗口底部（窗口只有 180px 高）。 */
  .voice-overlay.voice-overlay-system {
    /* 给外发光留出窗口内空间；贴底会把阴影裁掉，看起来像被框住 */
    bottom: 40px;
    width: calc(100vw - 16px);
    max-width: calc(100vw - 16px);
  }
  .voice-overlay-system .voice-pill {
    min-width: 0;
  }

  /* 应用内与系统共用同一个小面板：固定 64px 高，只显示「左侧动画 + 状态 + 一行实时文字」。
     文字变长时不会再把面板撑高。 */
  .voice-pill {
    pointer-events: auto;
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    width: min(270px, calc(100vw - 32px));
    min-width: 0;
    height: 52px;
    box-sizing: border-box;
    padding: 6px 10px;
    border-radius: 9px;
    background-color: var(--menuColor, #2b2b2b);
    border: 1px solid color-mix(in srgb, var(--fontActiveColor, #4c9aff) 24%, var(--borderColor, #555));
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28), 0 0 14px color-mix(in srgb, var(--fontActiveColor, #4c9aff) 16%, transparent);
    color: var(--fontColor, #eee);
    overflow: hidden;
    animation: voice-in 0.16s ease-out;
  }

  /* 可点的一版：整块面板就是「结束并识别」的按钮。
     触屏没有 hover，所以反馈只放在 :active（按下瞬间），hover 端沿用 pointer 光标。 */
  .voice-pill-tappable {
    cursor: pointer;
    touch-action: manipulation;
  }
  .voice-pill-tappable:active {
    border-color: var(--fontColor, #eee);
    filter: brightness(1.12);
  }
  /* 识别阶段：不显示旋转图标，整个面板呼吸发光；波形保持最后一帧 */
  .voice-pill-processing {
    border-color: color-mix(in srgb, var(--fontActiveColor, #4c9aff) 38%, var(--borderColor, #555));
    animation: voice-glow 1.8s ease-in-out infinite;
  }
  .voice-wave-frozen .voice-wave-dot { transition: none; }
  @keyframes voice-glow {
    0%, 100% {
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28), 0 0 10px color-mix(in srgb, var(--fontActiveColor, #4c9aff) 20%, transparent);
    }
    50% {
      box-shadow: 0 8px 30px rgba(0, 0, 0, 0.24), 0 0 26px color-mix(in srgb, var(--fontActiveColor, #4c9aff) 52%, transparent);
    }
  }

  /* 右侧常驻的「结束」小按钮：给触屏一个看得见、按得到的收尾入口 */
  .voice-finish {
    position: absolute;
    right: 8px;
    top: 50%;
    transform: translateY(-50%);
    display: inline-flex;
    align-items: center;
    gap: 4px;
    box-sizing: border-box;
    height: 26px;
    padding: 0 8px;
    border-radius: 999px;
    border: 1px solid currentColor;
    font-size: 11px;
    font-weight: 600;
    line-height: 1;
    white-space: nowrap;
    color: var(--fontActiveColor, #4c9aff);
    opacity: 0.9;
  }
  .voice-finish-square {
    width: 7px;
    height: 7px;
    border-radius: 1.5px;
    background: currentColor;
  }

  @keyframes voice-in {
    from { opacity: 0; transform: translateY(6px); }
    to { opacity: 1; transform: translateY(0); }
  }

  /* ---- 左侧：唯一动画位（录音=波形，启动/识别=转圈） ---- */
  .voice-icon {
    position: relative;
    width: 22px;
    height: 22px;
    flex: 0 0 22px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .voice-spin {
    position: absolute;
    inset: 1px;
    border-radius: 50%;
    border: 2px solid var(--borderColor, #555);
    border-top-color: var(--fontActiveColor, #4c9aff);
    animation: voice-spin 0.8s linear infinite;
  }
  @keyframes voice-spin {
    to { transform: rotate(360deg); }
  }

  /* ---- 中间文字：固定两行高度，实时文字单行省略 ---- */
  .voice-body {
    display: flex;
    flex-direction: column;
    justify-content: center;
    min-width: 0;
    height: 100%;
    flex: 1 1 auto;
    overflow: hidden;
  }
  .voice-title {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 11.5px;
    font-weight: 600;
    line-height: 1.3;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .voice-title-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .voice-wave {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 1px;
    height: 20px;
    flex: 1 1 auto;
    width: auto;
    min-width: 0;
    overflow: hidden;
  }
  .voice-wave-dot {
    display: inline-block;
    width: auto;
    min-width: 1px;
    height: 2px;
    border-radius: 1px;
    background: var(--fontActiveColor, #4c9aff);
    align-self: center;
    transition: height 60ms linear;
    will-change: height;
    flex: 1 1 0;
  }
  .voice-pill-compact {
    height: 40px;
    padding: 6px 10px;
    gap: 4px;
  }
  .voice-pill-compact .voice-finish {
    height: 24px;
    padding: 0 7px;
  }
  .voice-stream {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
  }
  .voice-stream .voice-wave { flex: 0 0 20px; width: 100%; }
  .voice-partial {
    margin-top: 0;
    max-width: 100%;
    font-size: 11.5px;
    line-height: 1.3;
    opacity: 0.95;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-height: 1.3em;
    text-align: center;
  }
</style>
