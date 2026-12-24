import { describe, expect, it, vi } from 'vitest'
import { AuthStorageError, createBrowserAuthStorage, REMEMBER_DEVICE_KEY, REMEMBERED_LOGIN_MS, REMEMBERED_SESSION_KEY } from './authStorage'

function memoryStorage() {
  const values = new Map<string, string>()
  return {
    values,
    get length() { return values.size },
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { values.set(key, value) }),
    removeItem: vi.fn((key: string) => { values.delete(key) }),
    clear: vi.fn(() => { values.clear() }),
    key: (index: number) => [...values.keys()][index] ?? null,
  }
}

function fakeBrowser() {
  const localStorage = memoryStorage()
  const sessionStorage = memoryStorage()
  const listeners = new Map<string, EventListener>()
  const browser = {
    localStorage, sessionStorage,
    addEventListener: vi.fn((type: string, listener: EventListener) => { listeners.set(type, listener) }),
    removeEventListener: vi.fn((type: string) => { listeners.delete(type) }),
  }
  return { browser: browser as unknown as Window, localStorage, sessionStorage, listeners }
}

describe('non-secret auth persistence preference', () => {
  it('keeps only a non-token account hint for exactly 30 days and removes it at the boundary', () => {
    const { browser, localStorage } = fakeBrowser()
    let now = Date.parse('2026-10-17T00:00:00Z')
    const storage = createBrowserAuthStorage(browser, () => now)
    const account = {
      homeAccountId: 'home', localAccountId: 'local', tenantId: 'tenant', environment: 'fixture.ciamlogin.com',
      username: 'fixture@example.invalid', name: 'Not persisted', idTokenClaims: { sid: 'not-persisted' },
    }
    storage.saveRememberDevice(true)
    storage.saveRememberedSession(account)
    const saved = JSON.parse(localStorage.getItem(REMEMBERED_SESSION_KEY)!)
    expect(saved.expiresAt - saved.verifiedAt).toBe(30 * 24 * 60 * 60 * 1000)
    expect(saved.account).toEqual({
      homeAccountId: 'home', localAccountId: 'local', tenantId: 'tenant', environment: 'fixture.ciamlogin.com',
      username: 'fixture@example.invalid',
    })
    expect(localStorage.getItem(REMEMBERED_SESSION_KEY)).not.toContain('not-persisted')
    now += REMEMBERED_LOGIN_MS - 1
    expect(storage.readRememberedSession().status).toBe('active')
    now++
    expect(storage.readRememberedSession()).toEqual({ status: 'expired' })
    expect(JSON.parse(localStorage.getItem(REMEMBERED_SESSION_KEY)!)).toEqual({ expired: true })
    expect(storage.readRememberedSession()).toEqual({ status: 'expired' })
  })

  it('refreshes the 30-day hint only when explicitly told a verified authentication succeeded', () => {
    const { browser, localStorage } = fakeBrowser()
    let now = Date.parse('2026-10-17T00:00:00Z')
    const storage = createBrowserAuthStorage(browser, () => now)
    const account = { homeAccountId: 'home', localAccountId: 'local', tenantId: 'tenant', environment: 'fixture', username: 'fixture' }
    storage.saveRememberDevice(true)
    storage.saveRememberedSession(account)
    const first = localStorage.getItem(REMEMBERED_SESSION_KEY)
    now += 86400000
    storage.readRememberedSession()
    expect(localStorage.getItem(REMEMBERED_SESSION_KEY)).toBe(first)
    storage.saveRememberedSession(account)
    expect(JSON.parse(localStorage.getItem(REMEMBERED_SESSION_KEY)!).expiresAt).toBe(now + REMEMBERED_LOGIN_MS)
    storage.saveRememberDevice(false)
    expect(storage.readRememberedSession()).toEqual({ status: 'missing' })
  })

  it('fails closed for corrupted/extended retention data and bounds silent redirect attempts per tab', () => {
    const { browser, localStorage, sessionStorage } = fakeBrowser()
    const now = Date.parse('2026-10-17T00:00:00Z')
    const storage = createBrowserAuthStorage(browser, () => now)
    for (const value of ['broken', '{}', JSON.stringify({ account: {}, verifiedAt: now, expiresAt: now + REMEMBERED_LOGIN_MS * 2 })]) {
      localStorage.values.set(REMEMBERED_SESSION_KEY, value)
      expect(storage.readRememberedSession()).toEqual({ status: 'expired' })
    }
    expect(storage.beginSilentRecovery()).toBe(true)
    expect(storage.beginSilentRecovery()).toBe(false)
    expect([...sessionStorage.values.values()]).toEqual(['1'])
    storage.clearSilentRecovery()
    expect(storage.beginSilentRecovery()).toBe(true)
    storage.broadcastLogout()
    expect(sessionStorage.length).toBe(0)
  })

  it('defaults to false and persists only an explicit boolean preference', () => {
    const { browser, localStorage, sessionStorage } = fakeBrowser()
    const storage = createBrowserAuthStorage(browser)
    expect(storage.readRememberDevice()).toBe(false)
    localStorage.values.set(REMEMBER_DEVICE_KEY, 'invalid')
    expect(storage.readRememberDevice()).toBe(false)
    storage.saveRememberDevice(true)
    expect(storage.readRememberDevice()).toBe(true)
    storage.assertAvailable(true)
    expect([...localStorage.values]).toEqual([[REMEMBER_DEVICE_KEY, 'true']])
    expect(sessionStorage.length).toBe(0)
    storage.saveRememberDevice(false)
    expect(storage.readRememberDevice()).toBe(false)
    expect([...localStorage.values]).toEqual([[REMEMBER_DEVICE_KEY, 'false']])
  })

  it('checks session storage for both modes and durable local storage only for a trusted device', () => {
    const { browser, sessionStorage, localStorage } = fakeBrowser()
    const storage = createBrowserAuthStorage(browser)
    storage.assertAvailable(false)
    expect(sessionStorage.setItem).toHaveBeenCalledOnce()
    expect(localStorage.setItem).not.toHaveBeenCalled()
    storage.assertAvailable(true)
    expect(sessionStorage.setItem).toHaveBeenCalledTimes(2)
    expect(localStorage.setItem).toHaveBeenCalledOnce()
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })

  it('sanitizes denied storage getters, reads and writes instead of silently falling back', () => {
    const first = fakeBrowser()
    Object.defineProperty(first.browser, 'localStorage', { get: () => { throw new Error('private raw details') } })
    const denied = createBrowserAuthStorage(first.browser)
    expect(() => denied.readRememberDevice()).toThrow(AuthStorageError)
    expect(() => denied.saveRememberDevice(true)).toThrow(AuthStorageError)
    expect(() => denied.assertAvailable(true)).toThrow(AuthStorageError)
    const second = fakeBrowser()
    second.sessionStorage.setItem.mockImplementation(() => { throw new Error('private raw details') })
    expect(() => createBrowserAuthStorage(second.browser).assertAvailable(false)).toThrow(AuthStorageError)
    expect(second.sessionStorage.removeItem).toHaveBeenCalledOnce()
  })

  it('detects silently ignored writes and cleans up failed probes', () => {
    const { browser, localStorage, sessionStorage } = fakeBrowser()
    localStorage.setItem.mockImplementation(() => {})
    sessionStorage.setItem.mockImplementation(() => {})
    const storage = createBrowserAuthStorage(browser)
    expect(() => storage.saveRememberDevice(true)).toThrow(AuthStorageError)
    expect(() => storage.assertAvailable(false)).toThrow(AuthStorageError)
    expect(sessionStorage.removeItem).toHaveBeenCalledOnce()
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })

  it('uses a transient non-secret logout signal, reconciles storage changes and cleans up listeners', () => {
    const { browser, localStorage, listeners } = fakeBrowser()
    const storage = createBrowserAuthStorage(browser)
    const changed = vi.fn()
    const logout = vi.fn()
    const cleanup = storage.subscribe(changed, logout)
    storage.saveRememberDevice(false)
    storage.broadcastLogout()
    const signalKey = localStorage.setItem.mock.calls.at(-1)![0]
    expect(localStorage.getItem(REMEMBER_DEVICE_KEY)).toBe('false')
    expect(JSON.parse(localStorage.getItem(REMEMBERED_SESSION_KEY)!)).toEqual({ expired: true })
    listeners.get('storage')!({ key: signalKey, newValue: 'synthetic-signal' } as StorageEvent)
    expect(logout).toHaveBeenCalledOnce()
    listeners.get('storage')!({ key: null, newValue: null } as StorageEvent)
    listeners.get('focus')!(new Event('focus'))
    expect(changed).toHaveBeenCalledTimes(2)
    cleanup()
    expect(listeners.size).toBe(0)
  })
})
