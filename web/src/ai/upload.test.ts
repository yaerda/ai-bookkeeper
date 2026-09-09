import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { uploadAiJson } from './upload'
import { BookkeeperApi } from '../api'

const auth = vi.hoisted(() => ({ snapshot: { id: 'fixture-session' }, notify: vi.fn() }))
vi.mock('../auth', () => ({ getAuthSnapshot: () => auth.snapshot, notifyApiUnauthorized: auth.notify }))

class FakeUploadRequest {
  static instances: FakeUploadRequest[] = []
  upload: {
    onprogress: ((event: { loaded: number; total: number; lengthComputable: boolean }) => void) | null
    onload: (() => void) | null
  } = { onprogress: null, onload: null }
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  onabort: (() => void) | null = null
  ontimeout: (() => void) | null = null
  timeout = 0
  status = 200
  statusText = 'OK'
  responseText = '{"ok":true}'
  headers = new Headers()
  open = vi.fn((_method: string, _url: string, _async: boolean) => {})
  send = vi.fn((_body: string) => {})
  abort = vi.fn(() => this.onabort?.())
  setRequestHeader = (name: string, value: string) => this.headers.set(name, value)
  getAllResponseHeaders = () => 'Content-Type: application/json\r\nCache-Control: no-store\r\n'
  constructor() { FakeUploadRequest.instances.push(this) }
}
beforeEach(() => {
  FakeUploadRequest.instances = []
  auth.notify.mockClear()
  vi.stubGlobal('XMLHttpRequest', FakeUploadRequest)
})
afterEach(() => vi.unstubAllGlobals())

describe('native upload progress transport', () => {
  it('reports real upload events, then waiting, and resolves only with a server response', async () => {
    const progress = vi.fn()
    const promise = uploadAiJson('https://api.example/ai', {
      method: 'POST', body: '{}', headers: { Authorization: 'Bearer fixture-token' },
    }, progress)
    const xhr = FakeUploadRequest.instances[0]
    expect(progress).toHaveBeenLastCalledWith({ phase: 'uploading', loaded: 0, total: null })
    xhr.upload.onprogress?.({ loaded: 250, total: 1000, lengthComputable: true })
    expect(progress).toHaveBeenLastCalledWith({ phase: 'uploading', loaded: 250, total: 1000 })
    xhr.upload.onload?.()
    expect(progress).toHaveBeenLastCalledWith({ phase: 'waiting' })
    let finished = false
    void promise.then(() => { finished = true })
    await Promise.resolve()
    expect(finished).toBe(false)
    xhr.onload?.()
    const response = await promise
    expect(await response.json()).toEqual({ ok: true })
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(xhr.send).toHaveBeenCalledExactlyOnceWith('{}')
    expect(xhr.headers.has('X-Inventory-Grant')).toBe(false)
  })

  it('retains indeterminate progress when total bytes are unknown', async () => {
    const progress = vi.fn()
    const promise = uploadAiJson('https://api.example/ai', { method: 'POST', body: '{}' }, progress)
    const xhr = FakeUploadRequest.instances[0]
    xhr.upload.onprogress?.({ loaded: 100, total: 0, lengthComputable: false })
    expect(progress).toHaveBeenLastCalledWith({ phase: 'uploading', loaded: 100, total: null })
    xhr.onload?.()
    await promise
  })

  it('cancels once, removes callbacks and ignores stale progress after cancellation', async () => {
    const abort = new AbortController()
    const progress = vi.fn()
    const promise = uploadAiJson('https://api.example/ai', { method: 'POST', body: '{}', signal: abort.signal }, progress)
    const rejected = expect(promise).rejects.toMatchObject({ name: 'AbortError' })
    const xhr = FakeUploadRequest.instances[0]
    const late = xhr.upload.onprogress
    abort.abort()
    late?.({ loaded: 100, total: 100, lengthComputable: true })
    await rejected
    expect(progress).toHaveBeenCalledTimes(1)
    expect(xhr.abort).toHaveBeenCalledOnce()
    expect(xhr.onload).toBeNull()
    expect(xhr.upload.onprogress).toBeNull()
  })

  it('surfaces network and timeout failures without retrying uploads', async () => {
    for (const event of ['onerror', 'ontimeout'] as const) {
      const promise = uploadAiJson('https://api.example/ai', { method: 'POST', body: '{}' }, vi.fn())
      const rejected = expect(promise).rejects.toThrow(event === 'onerror' ? '连接失败' : '超时')
      const xhr = FakeUploadRequest.instances.at(-1)!
      xhr[event]?.()
      await rejected
      expect(xhr.send).toHaveBeenCalledOnce()
    }
  })

  it('does not create a request for already-cancelled or non-JSON operations', async () => {
    const abort = new AbortController()
    abort.abort()
    await expect(uploadAiJson('https://api.example/ai', { method: 'POST', body: '{}', signal: abort.signal }, vi.fn())).rejects.toMatchObject({ name: 'AbortError' })
    await expect(uploadAiJson('https://api.example/ai', { method: 'GET' }, vi.fn())).rejects.toThrow('格式无效')
    expect(FakeUploadRequest.instances).toHaveLength(0)
  })

  it('keeps the API server401 recovery boundary on the progress transport', async () => {
    const token = vi.fn(async () => 'fixture-token')
    const progress = vi.fn()
    const api = new BookkeeperApi('https://api.example/api', token, () => 'EDITOR')
    const promise = api.extractAiImage('ledger', 'request', { mimeType: 'image/jpeg', data: 'fixture' }, '2026-09-07', 50, undefined, progress)
    const rejected = expect(promise).rejects.toMatchObject({ status: 401 })
    await Promise.resolve()
    const xhr = FakeUploadRequest.instances[0]
    xhr.status = 401
    xhr.statusText = 'Unauthorized'
    xhr.responseText = '{"message":"Sign in again"}'
    xhr.onload?.()
    await rejected
    expect(progress).toHaveBeenNthCalledWith(1, { phase: 'authorizing' })
    expect(auth.notify).toHaveBeenCalledExactlyOnceWith(auth.snapshot)
    expect(token).toHaveBeenCalledOnce()
    expect(xhr.send).toHaveBeenCalledOnce()
  })
})
