import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BookkeeperApi } from './api'
import {
  clearLegacyDisplayName, loadAccountProfile, loadLegacyDisplayName, normalizeDisplayName,
  parseAccountProfile, validateDisplayName,
} from './profile'
import type { AccountProfile, AccountProfileApi } from './profile'

const empty: AccountProfile = { initialized: false, displayName: null, version: 0 }
const remote: AccountProfile = { initialized: true, displayName: 'Cloud Name', version: 2 }
let values: Map<string, string>

function fakeApi(profile: AccountProfile = empty): AccountProfileApi {
  return {
    getAccountProfile: vi.fn(async () => profile),
    migrateAccountProfile: vi.fn(async (displayName: string) => ({ initialized: true, displayName, version: 1 })),
    updateAccountProfile: vi.fn(async (displayName: string | null, version: number) => ({ initialized: true, displayName, version: version + 1 })),
  }
}

beforeEach(() => {
  values = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    removeItem: (key: string) => values.delete(key),
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('account profile and legacy migration', () => {
  it('normalizes and validates display names', () => {
    expect(normalizeDisplayName('  Test   Name  ')).toBe('Test Name')
    expect(validateDisplayName('')).toBe(false)
    expect(validateDisplayName('a'.repeat(50))).toBe(true)
    expect(validateDisplayName('a'.repeat(51))).toBe(false)
    expect(validateDisplayName('\u{1F600}'.repeat(25))).toBe(true)
    expect(validateDisplayName('\u{1F600}'.repeat(26))).toBe(false)
    expect(validateDisplayName('Name\u0000')).toBe(false)
    expect(validateDisplayName('\uD800')).toBe(false)
  })

  it('parses only consistent canonical account profiles', () => {
    expect(parseAccountProfile(empty)).toEqual(empty)
    expect(parseAccountProfile(remote)).toEqual(remote)
    expect(parseAccountProfile({ ...remote, displayName: null })).toEqual({ ...remote, displayName: null })
    for (const value of [
      null, [], {}, { ...empty, displayName: 'Old' }, { ...empty, version: 1 },
      { ...remote, version: 0 }, { ...remote, version: Number.MAX_SAFE_INTEGER + 1 },
      { ...remote, displayName: '' }, { ...remote, displayName: ' Name ' },
      { ...remote, displayName: 'a'.repeat(51) }, { ...remote, displayName: 123 },
    ]) expect(() => parseAccountProfile(value)).toThrow()
  })

  it('migrates only the current account legacy name once and removes it after success', async () => {
    values.set('ai-bookkeeper:profile:account-a', ' Local   Name ')
    values.set('ai-bookkeeper:profile:account-b', 'Other Name')
    const api = fakeApi()
    expect(await loadAccountProfile(api, 'account-a')).toEqual({ initialized: true, displayName: 'Local Name', version: 1 })
    expect(api.migrateAccountProfile).toHaveBeenCalledWith('Local Name', undefined)
    expect(loadLegacyDisplayName('account-a')).toBeNull()
    expect(loadLegacyDisplayName('account-b')).toBe('Other Name')
  })

  it('never overwrites an existing or explicitly cleared cloud name with local data', async () => {
    for (const displayName of ['Cloud Name', null]) {
      values.set('ai-bookkeeper:profile:account-a', 'Stale Local Name')
      const api = fakeApi({ ...remote, displayName })
      expect(await loadAccountProfile(api, 'account-a')).toEqual({ ...remote, displayName })
      expect(api.migrateAccountProfile).not.toHaveBeenCalled()
      expect(loadLegacyDisplayName('account-a')).toBeNull()
    }
  })

  it('accepts the server winner when a competing device initializes or clears during migration', async () => {
    values.set('ai-bookkeeper:profile:account-a', 'Stale Name')
    const api = fakeApi()
    api.migrateAccountProfile = vi.fn(async () => ({ ...remote, displayName: null }))
    expect(await loadAccountProfile(api, 'account-a')).toEqual({ ...remote, displayName: null })
    expect(loadLegacyDisplayName('account-a')).toBeNull()
  })

  it('does not use a browser-local success fallback or erase migration data after API failures', async () => {
    values.set('ai-bookkeeper:profile:account-a', 'Legacy Name')
    const api = fakeApi()
    api.getAccountProfile = vi.fn(async () => { throw new Error('offline') })
    await expect(loadAccountProfile(api, 'account-a')).rejects.toThrow('offline')
    expect(api.migrateAccountProfile).not.toHaveBeenCalled()
    expect(loadLegacyDisplayName('account-a')).toBe('Legacy Name')
    api.getAccountProfile = vi.fn(async () => empty)
    api.migrateAccountProfile = vi.fn(async () => { throw new Error('migration failed') })
    await expect(loadAccountProfile(api, 'account-a')).rejects.toThrow('migration failed')
    expect(loadLegacyDisplayName('account-a')).toBe('Legacy Name')
    api.migrateAccountProfile = vi.fn(async () => empty)
    await expect(loadAccountProfile(api, 'account-a')).rejects.toThrow()
    expect(loadLegacyDisplayName('account-a')).toBe('Legacy Name')
  })

  it('does not migrate or clear storage after its account scope is cancelled', async () => {
    values.set('ai-bookkeeper:profile:account-a', 'Legacy Name')
    const controller = new AbortController()
    const api = fakeApi()
    api.getAccountProfile = vi.fn(async () => { controller.abort(); return empty })
    await expect(loadAccountProfile(api, 'account-a', controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(api.migrateAccountProfile).not.toHaveBeenCalled()
    expect(loadLegacyDisplayName('account-a')).toBe('Legacy Name')
  })

  it('continues with cloud authority when browser storage is blocked, without writing new local names', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new DOMException('blocked', 'SecurityError') },
      removeItem: () => { throw new DOMException('blocked', 'SecurityError') },
    })
    try {
      expect(loadLegacyDisplayName('account-a')).toBeNull()
      expect(await loadAccountProfile(fakeApi(remote), 'account-a')).toEqual(remote)
      clearLegacyDisplayName('account-a')
      expect(warn).toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })
})

describe('authenticated profile API', () => {
  it('uses account-scoped no-store reads, versioned updates and name-only migration', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) =>
      new Response(JSON.stringify({ ...remote, ...(init?.method === 'PATCH' ? { displayName: null } : {}) })))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'test-bearer')
    expect(await api.getAccountProfile()).toEqual(remote)
    expect(await api.updateAccountProfile(null, 1)).toEqual({ ...remote, displayName: null })
    expect(await api.migrateAccountProfile('Local Name')).toEqual(remote)
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      'https://api.example/api/profile', 'https://api.example/api/profile', 'https://api.example/api/profile/migrate',
    ])
    for (const [, init] of fetchMock.mock.calls) {
      expect(init?.cache).toBe('no-store')
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer test-bearer')
    }
    expect(fetchMock.mock.calls[1][1]?.method).toBe('PATCH')
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({ displayName: null, version: 1 })
    expect(JSON.parse(String(fetchMock.mock.calls[2][1]?.body))).toEqual({ displayName: 'Local Name' })
  })

  it('rejects malformed successful responses and propagates conflicts', async () => {
    const api = new BookkeeperApi('https://api.example/api', async () => 'test-bearer')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"displayName":"unversioned"}')))
    await expect(api.getAccountProfile()).rejects.toThrow()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"profile_conflict"}', { status: 409 })))
    await expect(api.updateAccountProfile('Changed', 1)).rejects.toMatchObject({ status: 409 })
  })

  it('does not report a successful write for a different name, stale version or uninitialized record', async () => {
    const api = new BookkeeperApi('https://api.example/api', async () => 'test-bearer')
    for (const result of [remote, { ...remote, displayName: null, version: 1 }, empty]) {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(result))))
      await expect(api.updateAccountProfile(null, 1)).rejects.toThrow()
    }
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(empty))))
    await expect(api.migrateAccountProfile('Legacy')).rejects.toThrow()
  })

  it('aborts a profile write before the network if its account changed during token acquisition', async () => {
    const controller = new AbortController()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => { controller.abort(); return 'test-bearer' })
    await expect(api.updateAccountProfile('Changed', 1, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
