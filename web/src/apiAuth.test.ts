import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const auth = vi.hoisted(() => ({ snapshot: { id: 'request-session' }, notify: vi.fn() }))
vi.mock('./auth', () => ({
  getAuthSnapshot: () => auth.snapshot,
  notifyApiUnauthorized: auth.notify,
}))
import { BookkeeperApi } from './api'

beforeEach(() => {
  auth.snapshot = { id: 'request-session' }
  auth.notify.mockClear()
})
afterEach(() => vi.unstubAllGlobals())

describe('API authentication recovery', () => {
  it('reports a server 401 with the request-time snapshot and does not replay the operation', async () => {
    const initial = auth.snapshot
    const token = vi.fn(async () => { auth.snapshot = { id: 'later-session' }; return 'fixture-token' })
    const fetchMock = vi.fn(async () => new Response('{"error":"Unauthorized"}', { status: 401 }))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', token)
    await expect(api.getPrivacySettings()).rejects.toMatchObject({ status: 401 })
    expect(auth.notify).toHaveBeenCalledExactlyOnceWith(initial)
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(token).toHaveBeenCalledOnce()
  })

  it('does not misclassify permission or service errors as expired login', async () => {
    for (const status of [403, 429, 500]) {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status })))
      const api = new BookkeeperApi('https://api.example/api', async () => 'fixture-token')
      await expect(api.getPrivacySettings()).rejects.toMatchObject({ status })
    }
    expect(auth.notify).not.toHaveBeenCalled()
  })

  it('does not call the server if token acquisition fails or the request was cancelled', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const failure = Object.assign(new Error('Continue login'), { status: 401 })
    const token = vi.fn(async () => { throw failure })
    const api = new BookkeeperApi('https://api.example/api', token)
    await expect(api.getPrivacySettings()).rejects.toBe(failure)
    const abort = new AbortController()
    abort.abort()
    await expect(api.getAccountProfile(abort.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(token).toHaveBeenCalledOnce()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(auth.notify).not.toHaveBeenCalled()
  })
})
