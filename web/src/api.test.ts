import { afterEach, describe, expect, it, vi } from 'vitest'
import { BookkeeperApi } from './api'
import type { Transaction } from './types'

const sample = {} as Transaction

afterEach(() => vi.unstubAllGlobals())

describe('API authorization and permission boundaries', () => {
  it('updates client write permissions without replacing the client or weakening viewer checks', async () => {
    const token = vi.fn(async () => 'fixture-token')
    const fetchMock = vi.fn(async () => Response.json({}))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', token)
    api.setRole('OWNER')
    await api.push([sample], 'ledger')
    api.setRole('VIEWER')
    await expect(api.push([sample], 'ledger')).rejects.toThrow('VIEWER_PERMISSION_DENIED')
    api.setRole('EDITOR')
    await api.push([sample], 'ledger')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(token).toHaveBeenCalledTimes(2)
  })

  it('reads every sync page and keeps the latest version without duplicate rows', async () => {
    const first = { ...sample, syncId: 'first', serverVersion: 1, amount: 10 }
    const oldSecond = { ...sample, syncId: 'second', serverVersion: 2, amount: 20 }
    const latestSecond = { ...oldSecond, serverVersion: 3, amount: 21 }
    const third = { ...sample, syncId: 'third', serverVersion: 4, amount: 30 }
    const responses = [
      { transactions: [first, oldSecond], nextCursor: 2, hasMore: true },
      { transactions: [latestSecond, third], nextCursor: 4, hasMore: false },
    ]
    const fetchMock = vi.fn(async (_url: RequestInfo | URL) => new Response(JSON.stringify(responses.shift())))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'token')
    const result = await api.pull('family-ledger')
    expect(result.cursor).toBe(4)
    expect(result.transactions.map((row) => [row.syncId, row.amount])).toEqual([['first', 10], ['second', 21], ['third', 30]])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(String(fetchMock.mock.calls[1][0])).toContain('cursor=2')
  })

  it('rejects stalled paging instead of returning an incomplete ledger as complete', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"transactions":[],"nextCursor":5,"hasMore":true}')))
    const api = new BookkeeperApi('https://api.example/api', async () => 'token')
    await expect(api.pull('ledger', 5)).rejects.toThrow('分页未能继续')
  })

  it('loads the exact selected ledger category catalog', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{"categories":[]}'))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'token', () => 'VIEWER')
    await expect(api.getCategories('shared-ledger')).resolves.toEqual([])
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('https://api.example/api/categories?ledgerId=shared-ledger')
    expect(init?.cache).toBe('no-store')
  })

  it('blocks viewer category creation before token acquisition', async () => {
    const token = vi.fn(async () => 'token')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', token, () => 'VIEWER')
    await expect(api.createCategory({ name: '宠物', type: 'EXPENSE', icon: '🐶', color: '#607D8B' }, 'ledger')).rejects.toThrow('VIEWER_PERMISSION_DENIED')
    expect(token).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends custom category metadata to the selected shared ledger', async () => {
    const category = { id: 25, name: '宠物', type: 'EXPENSE', icon: '🐶', color: '#607D8B', sortOrder: 1000, isSystem: false }
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ category })))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'token', () => 'EDITOR')
    const input = { name: '宠物', type: 'EXPENSE' as const, icon: '🐶', color: '#607D8B' }
    await expect(api.createCategory(input, 'shared-ledger')).resolves.toEqual(category)
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toContain('categories?ledgerId=shared-ledger')
    expect(JSON.parse(String(init?.body))).toEqual(input)
  })

  it('loads privacy by authenticated user, not selected ledger, with caching disabled', async () => {
    const settings = { initialized: true, hasPasscode: true, requireOnLogin: true, requireForIncome: true, version: 4 }
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(settings)))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'token', () => 'VIEWER')
    await expect(api.getPrivacySettings()).resolves.toEqual(settings)
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('https://api.example/api/privacy/settings')
    expect(init?.cache).toBe('no-store')
  })

  it('rejects missing privacy fields rather than disabling the lock', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')))
    const api = new BookkeeperApi('https://api.example/api', async () => 'token')
    await expect(api.getPrivacySettings()).rejects.toThrow('隐私设置响应无效')
  })

  it('verifies passcodes on the server against the current settings version', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{"verified":true,"version":3}'))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'token')
    await expect(api.verifyPrivacyPasscode('1234', 3)).resolves.toEqual({ verified: true, version: 3 })
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('https://api.example/api/privacy/verify')
    expect(JSON.parse(String(init?.body))).toEqual({ passcode: '1234', version: 3 })
  })

  it('does not accept a verification response for an older setting', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"verified":true,"version":2}')))
    const api = new BookkeeperApi('https://api.example/api', async () => 'token')
    await expect(api.verifyPrivacyPasscode('1234', 3)).rejects.toThrow('设置已变化')
  })

  it('blocks VIEWER pushes before requesting a token or calling fetch', async () => {
    const token = vi.fn(async () => 'secret')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', token, () => 'VIEWER')
    await expect(api.push([sample], 'ledger-1')).rejects.toThrow('VIEWER_PERMISSION_DENIED')
    expect(token).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('adds bearer auth and ledgerId for permitted sync pushes', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'access-token', () => 'EDITOR')
    await api.push([sample], 'family-ledger')
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toContain('/sync/push?ledgerId=family-ledger')
    expect((init as RequestInit).headers).toMatchObject({ Authorization: 'Bearer access-token' })
  })

  it('keeps pull cursors and explicit family ledger IDs in the request', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => new Response('{"transactions":[],"nextCursor":42}', { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'token', () => 'OWNER')
    await expect(api.pull('family-ledger', 17)).resolves.toMatchObject({ transactions: [], cursor: 42 })
    expect(String(fetchMock.mock.calls[0][0])).toContain('/sync/pull?cursor=17&limit=500&ledgerId=family-ledger')
  })

  it('keeps the personal default sync endpoint free of ledgerId', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'token', () => 'OWNER')
    await api.pull(null)
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://api.example/api/sync/pull?cursor=0&limit=500')
  })

  it('creates a named ledger with the selected mode', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(
      '{"id":"ledger-2","name":"旅行基金","mode":"PERSONAL"}',
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'token', () => 'OWNER')

    await api.createLedger(' 旅行基金 ', 'PERSONAL')

    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toContain('/family/ledgers')
    expect((init as RequestInit).method).toBe('POST')
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({
      name: '旅行基金',
      mode: 'PERSONAL',
    })
  })

  it('allows only owners to change ledger mode and sends the settings contract', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'token', () => 'OWNER')
    await api.updateLedgerSettings('FAMILY', '共同账本', 'ledger-1')
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toContain('/family/settings?ledgerId=ledger-1')
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ mode: 'FAMILY', name: '共同账本' })
  })

  it('uses the same delete endpoint for owner deletion and invited-member leave', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(
      '{"action":"LEFT"}',
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'token', () => 'EDITOR')

    await expect(api.deleteLedger('shared-ledger')).resolves.toEqual({ action: 'LEFT' })

    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('https://api.example/api/family/ledgers/shared-ledger')
    expect((init as RequestInit).method).toBe('DELETE')
  })

  it('blocks non-owner family administration without network access', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'token', () => 'EDITOR')
    await expect(api.inviteMember('member@example.com', 'VIEWER')).rejects.toThrow('OWNER_PERMISSION_REQUIRED')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
