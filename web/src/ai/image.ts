import type { AiAccess, AiImagePayload } from './types'

export interface PreparedAiImage {
  blob: Blob
  payload: AiImagePayload
  width: number
  height: number
  warning: string
}
export function encodedImageDimensions(bytes: Uint8Array, mimeType: string) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const ascii = (offset: number, text: string) => [...text].every((character, index) => bytes[offset + index] === character.charCodeAt(0))
  if (mimeType === 'image/png' && bytes.length >= 33 &&
    bytes[0] === 137 && ascii(1, 'PNG\r\n\x1a\n') && view.getUint32(8) === 13 && ascii(12, 'IHDR')) {
    return { width: view.getUint32(16), height: view.getUint32(20) }
  }
  if (mimeType === 'image/webp' && bytes.length >= 30 && ascii(0, 'RIFF') && ascii(8, 'WEBP')) {
    if (ascii(12, 'VP8X')) {
      const uint24 = (offset: number) => bytes[offset] + (bytes[offset + 1] << 8) + (bytes[offset + 2] << 16)
      return { width: uint24(24) + 1, height: uint24(27) + 1 }
    }
    if (ascii(12, 'VP8 ') && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff }
    }
  }
  if (mimeType === 'image/webp' && bytes.length >= 25 && ascii(0, 'RIFF') && ascii(8, 'WEBP') &&
    ascii(12, 'VP8L') && bytes[20] === 0x2f) {
    return { width: 1 + ((bytes[21] | (bytes[22] << 8)) & 0x3fff), height: 1 + (((bytes[22] >> 6) | (bytes[23] << 2) | (bytes[24] << 10)) & 0x3fff) }
  }
  if (mimeType === 'image/jpeg' && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    while (offset < bytes.length) {
      if (bytes[offset++] !== 0xff) break
      while (bytes[offset] === 0xff) offset++
      const marker = bytes[offset++]
      if (marker === 0xda || marker === 0xd9 || offset + 2 > bytes.length) break
      const length = view.getUint16(offset)
      if (length < 2 || offset + length > bytes.length) break
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker) && length >= 8) {
        return { width: view.getUint16(offset + 5), height: view.getUint16(offset + 3) }
      }
      offset += length
    }
  }
  throw new Error('图片格式或尺寸信息无效，请更换图片')
}

export function imageDimensions(width: number, height: number, maximumPixels: number) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width * height > 40_000_000) {
    throw new Error('图片尺寸过大或无效，请先裁剪')
  }
  const scale = Math.min(1, 4096 / Math.max(width, height), Math.sqrt(Math.min(maximumPixels, 6_000_000) / (width * height)))
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)), scale }
}
function toBlob(canvas: HTMLCanvasElement, quality: number) {
  return new Promise<Blob>((resolve, reject) => canvas.toBlob(
    (blob) => blob ? resolve(blob) : reject(new Error('无法压缩图片，请更换图片')), 'image/jpeg', quality,
  ))
}
function base64(blob: Blob, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    const abort = () => { reader.abort(); reject(new DOMException('图片处理已取消', 'AbortError')) }
    signal.addEventListener('abort', abort, { once: true })
    reader.onload = () => {
      signal.removeEventListener('abort', abort)
      if (signal.aborted) { reject(new DOMException('图片处理已取消', 'AbortError')); return }
      const value = typeof reader.result === 'string' ? reader.result.split(',')[1] : undefined
      if (value) resolve(value)
      else reject(new Error('图片编码失败'))
    }
    reader.onerror = () => { signal.removeEventListener('abort', abort); reject(new Error('图片读取失败')) }
    reader.readAsDataURL(blob)
  })
}
export async function prepareAiImage(file: File, limits: AiAccess['limits'], signal: AbortSignal): Promise<PreparedAiImage> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('目前支持 JPG、PNG 和 WebP；请先转换 HEIC/PDF')
  if (file.size <= 0 || file.size > 12 * 1024 * 1024) throw new Error('原图需小于 12 MB，请先裁剪或压缩')
  signal.throwIfAborted()
  const encodedSize = encodedImageDimensions(new Uint8Array(await file.arrayBuffer()), file.type)
  signal.throwIfAborted()
  imageDimensions(encodedSize.width, encodedSize.height, limits.maxPixels)
  if (typeof createImageBitmap !== 'function') throw new Error('当前浏览器不支持安全图片处理，请升级浏览器后重试')
  const image = await createImageBitmap(file, { imageOrientation: 'from-image' })
  try {
    signal.throwIfAborted()
    const size = imageDimensions(image.width, image.height, limits.maxPixels)
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    if (!context) throw new Error('浏览器不支持图片处理')
    let width = size.width, height = size.height
    for (let resize = 0; resize < 3; resize++) {
      canvas.width = width
      canvas.height = height
      context.fillStyle = '#fff'
      context.fillRect(0, 0, width, height)
      context.drawImage(image, 0, 0, width, height)
      for (const quality of [0.9, 0.78, 0.64]) {
        signal.throwIfAborted()
        const blob = await toBlob(canvas, quality)
        signal.throwIfAborted()
        if (blob.size <= limits.maxImageBytes) return {
          blob, payload: { mimeType: 'image/jpeg', data: await base64(blob, signal) }, width, height,
          warning: size.scale < 0.6 || resize > 0 ? '图片已明显缩小；长截图或小字可能影响识别，建议分段裁剪后核对。' : '',
        }
      }
      width = Math.max(1, Math.floor(width * 0.8))
      height = Math.max(1, Math.floor(height * 0.8))
    }
    throw new Error('压缩后的图片仍过大，请裁剪后重新选择')
  } finally { image.close() }
}
