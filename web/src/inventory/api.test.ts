import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, BookkeeperApi } from '../api'
import { entry, entryId, grantToken, ledgerId, people, rates, snapshot, stockQuote } from './fixtures.test-support'
import { inventoryHistoryMonths } from './validation'

afterEach(() => vi.unstubAllGlobals())

describe('private inventory API', () => {
  it('opts into channel history using the same protected, uncached and abortable request', async () => {
    const history = {
      ledgerId, month: '2026-09', groupBy: 'CHANNEL',
      points: inventoryHistoryMonths('2026-09').map((month) => ({ month, participants: [], groups: [] })),
    }
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(history)))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'bearer')
    const controller = new AbortController()
    await expect(api.getInventoryHistory(ledgerId, '2026-09', grantToken, controller.signal)).resolves.toEqual(history)
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe(`https://api.example/api/inventory/history?month=2026-09&groupBy=CHANNEL&ledgerId=${ledgerId}`)
    expect(String(url)).not.toContain(grantToken)
    expect(new Headers(init?.headers).get('X-Inventory-Grant')).toBe(grantToken)
    expect(init?.cache).toBe('no-store')
    expect(init?.signal).toBe(controller.signal)
    const legacy = { ...history }
    Reflect.deleteProperty(legacy, 'groupBy')
    fetchMock.mockImplementation(async () => new Response(JSON.stringify(legacy)))
    await expect(api.getInventoryHistory(ledgerId, '2026-09', grantToken)).rejects.toThrow('盘点数据响应无效')
  })

  it('sends the lending direction with an unsigned magnitude and verifies the returned direction', async () => {
    const saved = entry({ assetClass: 'LENDING', lendingDirection: 'BORROWED', balance: '123.45' })
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ entry: saved })))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'bearer', () => 'OWNER')
    await expect(api.saveInventoryEntry(ledgerId, '2026-09', entryId, 0, saved, grantToken)).resolves.toEqual(saved)
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({
      assetClass: 'LENDING', lendingDirection: 'BORROWED', balance: '123.45',
    })
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ entry: { ...saved, lendingDirection: 'LENT' } })))
    await expect(api.saveInventoryEntry(ledgerId, '2026-09', entryId, 0, saved, grantToken)).rejects.toThrow('拆借类型未得到服务端确认')
  })

  it('reuses account passcode verification and accepts only a scoped unlock result', async () => {
    const result = { verified: true, version: 3, grant: { token: grantToken, expiresAt: new Date(Date.now() + 60000).toISOString() } }
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(result)))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'bearer')
    expect(await api.unlockInventory('2468', 3)).toEqual(result)
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('https://api.example/api/inventory/unlock')
    expect(JSON.parse(String(init?.body))).toEqual({ passcode: '2468', version: 3 })
    expect(init?.cache).toBe('no-store')
  })

  it('requires a grant before token acquisition and keeps it out of URLs', async () => {
    const token = vi.fn(async () => 'bearer')
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(snapshot())))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', token, () => 'VIEWER')
    await expect(api.getInventory(ledgerId, '2026-09', '')).rejects.toMatchObject({ status: 423 })
    expect(token).not.toHaveBeenCalled()
    await expect(api.getInventory(ledgerId, '2026-09', grantToken)).resolves.toEqual(snapshot())
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toContain(`month=2026-09&ledgerId=${ledgerId}`)
    expect(String(url)).not.toContain(grantToken)
    expect(new Headers(init?.headers).get('X-Inventory-Grant')).toBe(grantToken)
    expect(init?.cache).toBe('no-store')
  })

  it('blocks viewer writes and editor profile management without touching auth or the network', async () => {
    const token = vi.fn(async () => 'bearer')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const viewer = new BookkeeperApi('https://api.example/api', token, () => 'VIEWER')
    await expect(viewer.saveInventoryEntry(ledgerId, '2026-09', entryId, 1, entry(), grantToken)).rejects.toMatchObject({ status: 403 })
    await expect(viewer.removeInventoryEntry(ledgerId, '2026-09', entryId, 1, grantToken)).rejects.toMatchObject({ status: 403 })
    const editor = new BookkeeperApi('https://api.example/api', token, () => 'EDITOR')
    await expect(editor.createInventoryPerson(ledgerId, '家人', grantToken)).rejects.toThrow('OWNER_PERMISSION_REQUIRED')
    expect(token).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends the selected month and effective revision with decimal values on save', async () => {
    const saved = entry({ revision: 2 })
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ entry: saved })))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'bearer', () => 'EDITOR')
    await expect(api.saveInventoryEntry(ledgerId, '2026-09', entryId, 1, entry(), grantToken)).resolves.toEqual(saved)
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe(`https://api.example/api/inventory/entries/${entryId}?ledgerId=${ledgerId}`)
    expect(init?.method).toBe('PUT')
    expect(JSON.parse(String(init?.body))).toMatchObject({ month: '2026-09', expectedRevision: 1, balance: '100.00' })
    expect(JSON.parse(String(init?.body))).not.toHaveProperty('sourceMonth')
    expect(JSON.parse(String(init?.body))).not.toHaveProperty('revision')
    expect(JSON.parse(String(init?.body))).not.toHaveProperty('updatedAt')
  })

  it('sends normalized notes with the monthly write and verifies the saved value', async () => {
    const note = '本月说明 🍊\n保留多行'
    const saved = entry({ note, revision: 2 })
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ entry: saved })))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'bearer', () => 'EDITOR')
    await expect(api.saveInventoryEntry(ledgerId, '2026-09', entryId, 1, entry({ note: `  ${note}  ` }), grantToken)).resolves.toEqual(saved)
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({ note, month: '2026-09', expectedRevision: 1 })
    expect(String(fetchMock.mock.calls[0][0])).not.toContain('本月说明')
  })

  it('sends an explicit null to clear a note and does not silently accept a missing or ignored note', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ entry: entry({ revision: 2 }) })))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'bearer', () => 'OWNER')
    await api.saveInventoryEntry(ledgerId, '2026-09', entryId, 1, entry({ note: ' \n ' }), grantToken)
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toHaveProperty('note', null)
    await expect(api.saveInventoryEntry(ledgerId, '2026-09', entryId, 1, entry({ note: '必须保存的备注' }), grantToken))
      .rejects.toThrow('备注未得到服务端确认')
    const legacy = { ...entry({ revision: 2 }) }
    Reflect.deleteProperty(legacy, 'note')
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ entry: legacy })))
    await expect(api.saveInventoryEntry(ledgerId, '2026-09', entryId, 1, entry({ note: '必须保存的备注' }), grantToken))
      .rejects.toThrow('备注未得到服务端确认')
  })

  it('rejects invalid note data before token acquisition or any write', async () => {
    const token = vi.fn(async () => 'bearer')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', token, () => 'OWNER')
    for (const note of ['a'.repeat(301), 'invalid\u0000note']) {
      await expect(api.saveInventoryEntry(ledgerId, '2026-09', entryId, 1, entry({ note }), grantToken)).rejects.toThrow('备注')
    }
    expect(token).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('adds a name-only profile without an email, user identity or invitation request', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ person: people[1] })))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'bearer', () => 'OWNER')
    await expect(api.createInventoryPerson(ledgerId, ' 家人 ', grantToken)).resolves.toEqual(people[1])
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe(`https://api.example/api/inventory/people?ledgerId=${ledgerId}`)
    expect(JSON.parse(String(init?.body))).toEqual({ name: '家人' })
  })

  it('does not perform a request after its scope is aborted, even during token acquisition', async () => {
    const controller = new AbortController()
    controller.abort()
    const token = vi.fn(async () => 'bearer')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', token)
    await expect(api.getInventory(ledgerId, '2026-09', grantToken, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(token).not.toHaveBeenCalled()
    const later = new AbortController()
    const apiAfterToken = new BookkeeperApi('https://api.example/api', async () => { later.abort(); return 'bearer' })
    await expect(apiAfterToken.getInventory(ledgerId, '2026-09', grantToken, later.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('propagates locked responses instead of returning empty or cached financial data', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"privacy_locked","message":"locked"}', { status: 423 })))
    const api = new BookkeeperApi('https://api.example/api', async () => 'bearer')
    await expect(api.getInventory(ledgerId, '2026-09', grantToken)).rejects.toEqual(new ApiError('locked', 423))
  })

  it('fetches dated reference rates through the protected first-party API', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(rates)))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'bearer')
    await expect(api.getInventoryRates(ledgerId, '2026-09', grantToken)).resolves.toEqual(rates)
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe(`https://api.example/api/inventory/fx?month=2026-09&ledgerId=${ledgerId}`)
    expect(new Headers(init?.headers).get('X-Inventory-Grant')).toBe(grantToken)
  })

  it('fetches a bound stock quote without exposing shares in the quote request', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(stockQuote)))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'bearer')
    await expect(api.getStockQuote(ledgerId, '2026-09', 'US', 'MSFT', grantToken)).resolves.toEqual(stockQuote)
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toContain('inventory/stock-quote?month=2026-09&market=US&symbol=MSFT')
    expect(String(url)).not.toContain(grantToken)
    expect(new Headers(init?.headers).get('X-Inventory-Grant')).toBe(grantToken)
    expect(init?.body).toBeUndefined()
  })

  it('sends stock intent but never trusts a caller-supplied quote, and confirms unchanged without repricing', async () => {
    const saved = entry({
      channelType: 'BROKER', assetClass: 'INVESTMENT', currency: 'USD', balance: '5.01', note: '股票长期持有计划',
      position: { market: 'US', symbol: 'MSFT', shares: '1', quote: stockQuote },
    })
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ entry: saved })))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'bearer', () => 'OWNER')
    await api.saveInventoryEntry(ledgerId, '2026-09', entryId, 1, saved, grantToken)
    const sent = JSON.parse(String(fetchMock.mock.calls[0][1]?.body))
    expect(sent.position).toEqual({ market: 'US', symbol: 'MSFT', shares: '1' })
    expect(sent.note).toBe('股票长期持有计划')
    expect(JSON.stringify(sent)).not.toContain('unitPrice')
    await api.confirmInventoryEntry(ledgerId, '2026-09', entryId, 1, grantToken)
    expect(String(fetchMock.mock.calls[1][0])).toContain(`/entries/${entryId}/confirm`)
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({ month: '2026-09', expectedRevision: 1 })
  })

  it('renews only with an existing grant and accepts a rotated token', async () => {
    const renewed = { verified: true, version: 3, grant: { token: 'B'.repeat(43), expiresAt: new Date(Date.now() + 600000).toISOString() } }
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(renewed)))
    vi.stubGlobal('fetch', fetchMock)
    const token = vi.fn(async () => 'bearer')
    const api = new BookkeeperApi('https://api.example/api', token)
    await expect(api.extendInventory('', 3, 10)).rejects.toMatchObject({ status: 423 })
    expect(token).not.toHaveBeenCalled()
    await expect(api.extendInventory(grantToken, 3, 10)).resolves.toEqual(renewed)
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://api.example/api/inventory/extend')
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ version: 3, minutes: 10 })
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get('X-Inventory-Grant')).toBe(grantToken)
  })
})
