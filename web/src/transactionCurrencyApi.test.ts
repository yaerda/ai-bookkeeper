import { afterEach, describe, expect, it, vi } from 'vitest'
import { BookkeeperApi } from './api'
import { ledgerId } from './inventory/fixtures.test-support'
import type { Transaction } from './types'

const transaction: Transaction = {
  syncId: '11111111-1111-4111-8111-111111111111', serverVersion: 1, amount: 20,
  foreignAmount: { currency: 'USD', amount: '10.00', rate: '0.5', rateDate: '2026-10-15' },
  type: 'EXPENSE', categoryId: null, categoryName: '其他', categoryIcon: null, categoryColor: null,
  merchantName: null, note: null, originalInput: null, date: Date.UTC(2026, 9, 16), createdAt: 1, updatedAt: 1,
  source: 'MANUAL', status: 'CONFIRMED', aiConfidence: null, deletedAt: null,
}
const quote = { base: 'CNY', requestedDate: '2026-10-16', date: '2026-10-15', source: 'Synthetic FX', rates: { CNY: '1', HKD: '2', USD: '0.5' } }
afterEach(() => vi.unstubAllGlobals())

describe('transaction currency API boundaries', () => {
  it('loads rates with normal ledger authorization and no inventory grant or financial-data upload', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => Response.json(quote))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'fixture-bearer', () => 'VIEWER')
    const controller = new AbortController()
    expect(await api.getTransactionRates(ledgerId, '2026-10-16', controller.signal)).toEqual(quote)
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe(`https://api.example/api/transactions/fx?date=2026-10-16&ledgerId=${ledgerId}`)
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture-bearer')
    expect(new Headers(init?.headers).has('X-Inventory-Grant')).toBe(false)
    expect(init?.body).toBeUndefined()
    expect(init?.cache).toBe('no-store')
    expect(init?.signal).toBe(controller.signal)
  })

  it('refuses invalid or aborted quote requests before token acquisition', async () => {
    const token = vi.fn(async () => 'token')
    const api = new BookkeeperApi('https://api.example/api', token)
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(api.getTransactionRates('', '2026-10-16')).rejects.toThrow()
    await expect(api.getTransactionRates(ledgerId, '2026-02-30')).rejects.toThrow()
    const controller = new AbortController()
    controller.abort()
    await expect(api.getTransactionRates(ledgerId, '2026-10-16', controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(token).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('round-trips foreign snapshots and retains CNY-only legacy records', async () => {
    const legacy = { ...transaction }
    Reflect.deleteProperty(legacy, 'foreignAmount')
    legacy.syncId = '22222222-2222-4222-8222-222222222222'
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => Response.json({ transactions: [transaction, legacy], cursor: 1 }))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'token', () => 'OWNER')
    const result = await api.pull(ledgerId)
    expect(result.transactions[0].foreignAmount).toEqual(transaction.foreignAmount)
    expect(result.transactions[1]).not.toHaveProperty('foreignAmount')
    await api.push([transaction], ledgerId)
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body)).transactions[0]).toMatchObject({
      amount: 20, foreignAmount: transaction.foreignAmount,
    })
  })

  it('rejects inconsistent currency data on pull and before a write instead of silently mixing currencies', async () => {
    const invalid = { ...transaction, amount: 10 }
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ transactions: [invalid], cursor: 1 })))
    const token = vi.fn(async () => 'token')
    const api = new BookkeeperApi('https://api.example/api', token, () => 'OWNER')
    await expect(api.pull(ledgerId)).rejects.toThrow('不一致')
    token.mockClear()
    await expect(api.push([invalid], ledgerId)).rejects.toThrow('不一致')
    expect(token).not.toHaveBeenCalled()
  })
})
