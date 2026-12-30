/** 浏览器/渲染层通用：Uint8Array → 标准 base64（分块避免 btoa 参数过长）。 */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = ''
  // 每块必须是 3 的倍数，逐块 btoa 后拼接才是合法 base64。
  const chunk = 3 * 8192
  for (let i = 0; i < bytes.length; i += chunk) {
    const part = bytes.subarray(i, Math.min(i + chunk, bytes.length))
    let binary = ''
    for (let j = 0; j < part.length; j += 1) binary += String.fromCharCode(part[j])
    out += btoa(binary)
  }
  return out
}
