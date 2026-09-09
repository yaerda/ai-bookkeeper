import { afterEach, describe, expect, it, vi } from 'vitest'
import { BookkeeperApi } from '../api'
import type { LedgerCategory } from '../types'
import type { AiCategoryMatchingResult, AiSourceCategory } from './types'
import { parseAiCategoryMatching } from './validation'

const ledgerId = '11111111-1111-4111-8111-111111111111'
const requestId = '22222222-2222-4222-8222-222222222222'
const source: AiSourceCategory = { sourceId: 'category-0', name: '日用百货', type: 'EXPENSE' }
const catalog: LedgerCategory[] = [
  { id: 1, name: '购物', type: 'EXPENSE', icon: 'tag', color: '#123456', sortOrder: 1, isSystem: true },
  { id: 97, name: '生活用品', type: 'EXPENSE', icon: 'tag', color: '#654321', sortOrder: 5, isSystem: false },
  { id: 98, name: '理财', type: 'INCOME', icon: 'tag', color: '#009688', sortOrder: 1, isSystem: true },
]
function response(): AiCategoryMatchingResult {
  return { requestId, ledgerId, source: 'AZURE_OPENAI', catalog, matches: [{ sourceId: source.sourceId, categoryId: 97, confidence: 0.95 }] }
}
afterEach(() => vi.unstubAllGlobals())

describe('AI category API boundary', () => {
  it('sends only category names/types and opaque source IDs, never statement details or a privacy grant', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(response())))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'fixture-token', () => 'EDITOR')
    const withPrivateFields = { ...source, amount: '12345.67', merchant: 'private merchant', note: 'private note', fileName: 'bank.csv', rawFile: 'raw statement' }
    const result = await api.matchAiCategories(ledgerId, requestId, [withPrivateFields])
    expect(String(fetchMock.mock.calls[0][0])).toBe(`https://api.example/api/ai/categories/match?ledgerId=${ledgerId}`)
    const init = fetchMock.mock.calls[0][1]!
    expect(JSON.parse(String(init.body))).toEqual({ requestId, sourceCategories: [source] })
    expect(init.headers).not.toHaveProperty('X-Inventory-Grant')
    expect(result.catalog).toEqual(catalog)
    expect(result.matches[0].categoryId).toBe(97)
    expect(result.catalog.find((category) => category.id === 97)?.isSystem).toBe(false)
  })

  it('rejects viewer requests and invalid source sets before token acquisition', async () => {
    const token = vi.fn(async () => 'fixture-token')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(new BookkeeperApi('https://api.example/api', token, () => 'VIEWER').matchAiCategories(ledgerId, requestId, [source]))
      .rejects.toThrow('VIEWER_PERMISSION_DENIED')
    const api = new BookkeeperApi('https://api.example/api', token, () => 'OWNER')
    await expect(api.matchAiCategories(ledgerId, requestId, [])).rejects.toThrow('100')
    await expect(api.matchAiCategories(ledgerId, requestId, [source, { ...source, sourceId: 'category-1', name: '日用 百货' }])).rejects.toThrow('去重')
    await expect(api.matchAiCategories(ledgerId, requestId, [{ ...source, name: 'x'.repeat(101) }])).rejects.toThrow()
    expect(token).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('preserves separate income and expense source groups with the same visible name', async () => {
    const sources: AiSourceCategory[] = [{ ...source, name: '交通出行' }, { sourceId: 'category-1', name: '交通出行', type: 'INCOME' }]
    const value = { ...response(), matches: [{ sourceId: 'category-0', categoryId: 97, confidence: 0.8 }, { sourceId: 'category-1', categoryId: 98, confidence: 0.9 }] }
    expect(parseAiCategoryMatching(value, ledgerId, requestId, sources).matches).toHaveLength(2)
    expect(() => parseAiCategoryMatching({ ...value, matches: value.matches.map((item) => ({ ...item, categoryId: 97 })) }, ledgerId, requestId, sources)).toThrow()
  })

  it('rejects fabricated targets, cross-type results, missing sources, foreign scopes and extra fields', () => {
    for (const value of [
      { ...response(), matches: [{ sourceId: source.sourceId, categoryId: 999, confidence: 0.95 }] },
      { ...response(), matches: [{ sourceId: source.sourceId, categoryId: 98, confidence: 0.95 }] },
      { ...response(), matches: [] },
      { ...response(), matches: [{ sourceId: 'unrequested', categoryId: 97, confidence: 0.95 }] },
      { ...response(), ledgerId: requestId },
      { ...response(), requestId: ledgerId },
      { ...response(), catalog: [...catalog, catalog[0]] },
      { ...response(), rawStatement: 'must not be returned' },
    ]) expect(() => parseAiCategoryMatching(value, ledgerId, requestId, [source])).toThrow()
  })

  it('leaves low-confidence matches unset and rejects invalid confidence or catalog metadata', () => {
    expect(parseAiCategoryMatching({ ...response(), matches: [{ sourceId: source.sourceId, categoryId: 97, confidence: 0.79 }] }, ledgerId, requestId, [source]).matches[0].categoryId).toBeNull()
    for (const confidence of [NaN, Infinity, -1, 1.1]) {
      expect(() => parseAiCategoryMatching({ ...response(), matches: [{ sourceId: source.sourceId, categoryId: 97, confidence }] }, ledgerId, requestId, [source])).toThrow()
    }
    expect(() => parseAiCategoryMatching({ ...response(), catalog: catalog.map((item) => ({ ...item, color: 'invalid' })) }, ledgerId, requestId, [source])).toThrow()
  })

  it('propagates quota failures without any automatic retry', async () => {
    const fetchMock = vi.fn(async () => new Response('{"error":"daily_limit_reached","message":"Quota exhausted"}', { status: 429 }))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'fixture-token', () => 'OWNER')
    await expect(api.matchAiCategories(ledgerId, requestId, [source])).rejects.toMatchObject({ status: 429 })
    expect(fetchMock).toHaveBeenCalledOnce()
  })
})
