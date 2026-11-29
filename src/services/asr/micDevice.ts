/**
 * ASR 录音设备选择。
 *
 * 浏览器/Electron 的 getUserMedia 默认选系统默认输入设备；多麦克风（USB、耳机、虚拟声卡）时
 * 经常选到没有声音的那个。这里只存设备 id 到 localStorage，由设置页写入，ASR 采集统一读取。
 */
import { watchMicLevel } from '@/services/asr/micLevel'

const STORAGE_KEY = 'aikm.asr.inputDeviceId'

export function getAsrInputDeviceId(): string {
  try { return String(localStorage.getItem(STORAGE_KEY) || '') } catch { return '' }
}

export function setAsrInputDeviceId(id: string): void {
  try {
    const clean = String(id || '')
    if (clean) localStorage.setItem(STORAGE_KEY, clean)
    else localStorage.removeItem(STORAGE_KEY)
  } catch { /* 隐私模式 */ }
}

export function audioInputConstraints(extra?: MediaTrackConstraints): boolean | MediaTrackConstraints {
  const id = getAsrInputDeviceId()
  if (!id) return extra && Object.keys(extra).length ? extra : true
  return { ...(extra || {}), deviceId: { exact: id } }
}

/**
 * 打开麦克风。选中的设备已拔出时退回系统默认，避免整个语音输入直接不可用。
 */
export async function openMicrophone(extra?: MediaTrackConstraints): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('当前环境不支持麦克风')
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: audioInputConstraints(extra) })
    watchMicLevel(stream)
    return stream
  } catch (e: any) {
    if (getAsrInputDeviceId() && (e?.name === 'OverconstrainedError' || e?.name === 'NotFoundError')) {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: extra && Object.keys(extra).length ? extra : true })
      watchMicLevel(stream)
      return stream
    }
    throw e
  }
}

export interface AudioInputDevice {
  id: string
  label: string
}

/** 列出音频输入设备；未授权时 label 可能为空，设置页会先请求一次权限 */
export async function listAudioInputDevices(): Promise<AudioInputDevice[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return []
  const devices = await navigator.mediaDevices.enumerateDevices()
  return devices
    .filter((d) => d.kind === 'audioinput')
    .map((d, i) => ({ id: d.deviceId, label: d.label || `麦克风 ${i + 1}` }))
}
