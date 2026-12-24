import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const auth = vi.hoisted(() => ({ snapshot: { session: 1 }, notify: vi.fn() }))
vi.mock('./auth', () => ({ getAuthSnapshot: () => auth.snapshot, notifyApiUnauthorized: auth.notify }))
import { BookkeeperApi } from './api'
import type { Transaction } from './types'

const profile = { initialized: true, displayName: 'Fixture', version: 1 }
beforeEach(() => {
  vi.useFakeTimers()
  auth.snapshot = { session: 1 }
  auth.notify.mockClear()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('bounded readonly connection recovery', () => {
  it('retries a failed GET once after 250ms without reacquiring tokens or triggering login', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('connection closed'))
      .mockResolvedValueOnce(Response.json(profile))
    vi.stubGlobal('fetch', fetchMock)
    const token = vi.fn(async () => 'synthetic-token')
    const request = new BookkeeperApi('https://api.example/api', token).getAccountProfile()
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(249)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(await request).toEqual(profile)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(token).toHaveBeenCalledOnce()
    expect(auth.notify).not.toHaveBeenCalled()
  })

  it('recovers a response body connection failure but reports a persistent failure explicitly', async () => {
    const broken = Response.json(profile)
    vi.spyOn(broken, 'json').mockRejectedValue(new TypeError('body interrupted'))
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(broken).mockResolvedValueOnce(Response.json(profile))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'synthetic-token')
    const recovered = api.getAccountProfile()
    await vi.runAllTimersAsync()
    expect(await recovered).toEqual(profile)
    fetchMock.mockReset().mockRejectedValue(new TypeError('still closed'))
    const failed = api.getAccountProfile()
    const checked = expect(failed).rejects.toMatchObject({ status: 0, message: expect.stringContaining('自动重试后仍未恢复') })
    await vi.runAllTimersAsync()
    await checked
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not replay writes, PIN verification, HTTP failures or malformed JSON', async () => {
    const failure = new TypeError('connection closed')
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(failure)
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'synthetic-token', () => 'OWNER')
    await expect(api.push([{} as Transaction], 'ledger')).rejects.toBe(failure)
    await expect(api.verifyPrivacyPasscode('2468', 1)).rejects.toBe(failure)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    for (const status of [401, 403, 429, 500, 503]) {
      fetchMock.mockReset().mockResolvedValue(Response.json({ error: 'failure' }, { status }))
      await expect(api.getAccountProfile()).rejects.toMatchObject({ status })
      expect(fetchMock).toHaveBeenCalledOnce()
    }
    fetchMock.mockReset().mockResolvedValue(new Response('{broken'))
    await expect(api.getAccountProfile()).rejects.toBeInstanceOf(SyntaxError)
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('cancels a pending retry when the caller aborts or authentication changes', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('connection closed'))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'synthetic-token')
    const controller = new AbortController()
    const request = api.getAccountProfile(controller.signal)
    const checked = expect(request).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(0)
    controller.abort()
    await vi.runAllTimersAsync()
    await checked
    expect(fetchMock).toHaveBeenCalledOnce()
    fetchMock.mockClear()
    const stale = api.getAccountProfile()
    const staleChecked = expect(stale).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(0)
    auth.snapshot = { session: 2 }
    await vi.runAllTimersAsync()
    await staleChecked
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(auth.notify).not.toHaveBeenCalled()
  })
})
