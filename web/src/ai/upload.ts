import type { AiUploadProgress } from './types'

export function uploadAiJson(
  url: string, init: RequestInit, onProgress: (progress: AiUploadProgress) => void,
): Promise<Response> {
  if (init.method !== 'POST' || typeof init.body !== 'string') return Promise.reject(new Error('图片上传请求格式无效'))
  if (init.signal?.aborted) return Promise.reject(new DOMException('请求已取消', 'AbortError'))
  const body = init.body
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const signal = init.signal
    let settled = false
    const cleanup = () => {
      signal?.removeEventListener('abort', abort)
      xhr.onload = xhr.onerror = xhr.onabort = xhr.ontimeout = null
      xhr.upload.onprogress = xhr.upload.onload = null
    }
    const finish = (outcome: { response: Response } | { error: unknown }) => {
      if (settled) return
      settled = true
      cleanup()
      if ('error' in outcome) reject(outcome.error)
      else resolve(outcome.response)
    }
    const abort = () => {
      finish({ error: new DOMException('请求已取消', 'AbortError') })
      xhr.abort()
    }
    xhr.upload.onprogress = (event) => {
      if (!settled) onProgress({
        phase: 'uploading', loaded: event.loaded,
        total: event.lengthComputable && event.total > 0 ? event.total : null,
      })
    }
    xhr.upload.onload = () => { if (!settled) onProgress({ phase: 'waiting' }) }
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status > 599) {
        finish({ error: new Error('图片上传连接中断，请检查网络。本页面不会自动重复识别。') })
        return
      }
      try {
        const headers = new Headers()
        for (const line of xhr.getAllResponseHeaders().trim().split(/\r?\n/)) {
          const separator = line.indexOf(':')
          if (separator > 0) headers.append(line.slice(0, separator).trim(), line.slice(separator + 1).trim())
        }
        finish({ response: new Response([204, 205, 304].includes(xhr.status) ? null : xhr.responseText, {
          status: xhr.status, statusText: xhr.statusText, headers,
        }) })
      } catch (error) { finish({ error }) }
    }
    xhr.onerror = () => finish({ error: new Error('图片上传或识别连接失败，请检查网络。本页面不会自动重试。') })
    xhr.ontimeout = () => finish({ error: new Error('上传或等待识别已超时，服务器可能已收到请求；本页面不会自动重复识别。') })
    xhr.onabort = () => finish({ error: new DOMException('请求已取消', 'AbortError') })
    try {
      xhr.open('POST', url, true)
      xhr.timeout = 180_000
      new Headers(init.headers).forEach((value, name) => xhr.setRequestHeader(name, value))
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted) { abort(); return }
      onProgress({ phase: 'uploading', loaded: 0, total: null })
      xhr.send(body)
    } catch (error) { finish({ error }) }
  })
}
