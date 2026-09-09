import { afterEach, describe, expect, it, vi } from 'vitest'
import { BookkeeperApi } from '../api'
import type { LedgerCategory } from '../types'
import { applyPhotoSaveResult, canClearPhotoProject, createOcrReview, photoTransaction, reviewRowError } from './drafts'
import { encodedImageDimensions, imageDimensions, prepareAiImage } from './image'
import type { AiAccess, AiOcrResult } from './types'
import { parseAiAccess, parseAiOcrResult, parseBatchPushResult } from './validation'
import { aiWarningMessage } from './warnings'

const accountId = '11111111-1111-4111-8111-111111111111'
const ledgerId = '22222222-2222-4222-8222-222222222222'
const requestId = '33333333-3333-4333-8333-333333333333'
const first = '44444444-4444-4444-8444-444444444444'
const second = '55555555-5555-4555-8555-555555555555'
const category: LedgerCategory = { id: 1, name: '餐饮', type: 'EXPENSE', icon: '🍚', color: '#123456', sortOrder: 1, isSystem: false }
const access: AiAccess = {
  accountId, ledgerId, role: 'EDITOR', configured: true, allowed: true,
  grants: { account: false, ledger: true }, blockedReason: null,
  limits: { maxImageBytes: 4194304, maxPixels: 12000000, maxItems: 50, perAccountDaily: 20, perLedgerDaily: 50, globalDaily: 100 },
}
const extraction: AiOcrResult = {
  requestId, ledgerId, source: 'AZURE_OPENAI', summary: { amount: '30.00', type: 'EXPENSE' }, warnings: [],
  items: [first, second].map((id, index) => ({ id, amount: index ? '20.00' : '10.00', type: 'EXPENSE', categoryId: 1,
    categoryName: '餐饮', merchantName: '样例商户', note: `条目 ${index + 1}`, date: '2026-09-07', confidence: 0.9, warnings: [] })),
}
afterEach(() => vi.unstubAllGlobals())

describe('AI permissions and result contracts', () => {
  it('explains unsafe currency and amount warnings without hiding an unknown warning', () => {
    expect(aiWarningMessage('NON_CNY_CURRENCY_REQUIRES_MANUAL_CONVERSION')).toContain('自行换算')
    expect(aiWarningMessage('CURRENCY_REQUIRES_REVIEW')).toContain('人民币金额')
    expect(aiWarningMessage('POSSIBLE_TOTAL_DUPLICATION')).toContain('重复合计')
    expect(aiWarningMessage('未来需要核对的提示')).toBe('未来需要核对的提示')
    expect(aiWarningMessage('toString')).toBe('toString')
  })
  it('accepts either grant but never a viewer or unconfigured allowed response', () => {
    expect(parseAiAccess(access, ledgerId)).toEqual(access)
    expect(parseAiAccess({ ...access, grants: { account: true, ledger: false } }, ledgerId).allowed).toBe(true)
    for (const value of [
      { ...access, role: 'VIEWER' }, { ...access, grants: { account: false, ledger: false } },
      { ...access, configured: false }, { ...access, ledgerId: accountId },
    ]) expect(() => parseAiAccess(value, ledgerId)).toThrow()
  })

  it('binds results to their request/ledger and rejects invalid or duplicate rows', () => {
    expect(parseAiOcrResult(extraction, ledgerId, requestId, 50)).toEqual(extraction)
    expect(() => parseAiOcrResult(extraction, accountId, requestId, 50)).toThrow()
    expect(() => parseAiOcrResult(extraction, ledgerId, first, 50)).toThrow()
    expect(() => parseAiOcrResult({ ...extraction, items: [extraction.items[0], extraction.items[0]] }, ledgerId, requestId, 50)).toThrow()
    expect(() => parseAiOcrResult({ ...extraction, items: [{ ...extraction.items[0], amount: '-5.00' }] }, ledgerId, requestId, 50)).toThrow()
    expect(() => parseAiOcrResult({ ...extraction, items: [{ ...extraction.items[0], date: '2026-02-31' }] }, ledgerId, requestId, 50)).toThrow()
  })
})

describe('review before writing', () => {
  it('saves only retained reviewed rows with current catalog metadata and stable payloads', () => {
    const rows = createOcrReview(extraction, '2026-09-07').filter((row) => row.id !== first)
    const now = new Date(2026, 8, 7, 15, 22, 33).getTime()
    const saved = photoTransaction({ ...rows[0], amountInput: '25.50' }, [category], now)
    expect(saved).toMatchObject({ syncId: second, amount: 25.5, categoryId: 1, categoryName: '餐饮', source: 'PHOTO_AI', originalInput: null })
    expect(new Date(saved.date).getHours()).toBe(15)
    expect(photoTransaction({ ...rows[0], submitted: saved }, [category], now + 60000)).toBe(saved)
    expect(rows.some((row) => row.id === first)).toBe(false)
  })

  it('requires explicit review of unknown amounts/categories/dates and never double-adds the summary', () => {
    const uncertain = { ...extraction, items: [{ ...extraction.items[0], amount: null, categoryId: null, date: null, warnings: ['需核对'] }] }
    const rows = createOcrReview(uncertain, '2026-09-07')
    expect(rows).toHaveLength(1)
    expect(rows[0].selected).toBe(false)
    expect(reviewRowError(rows[0], [category])).not.toBe('')
    expect(() => photoTransaction(rows[0], [category], Date.now())).toThrow()
  })

  it('marks partial success without selecting already saved or conflicted rows for retry', () => {
    const rows = createOcrReview(extraction, '2026-09-07')
    const next = applyPhotoSaveResult(rows, { accepted: [{ syncId: first, serverVersion: 2 }], conflicts: [{ syncId: second, serverVersion: 3 }] })
    expect(next.map((row) => row.state)).toEqual(['SAVED', 'CONFLICT'])
    expect(next.every((row) => !row.selected)).toBe(true)
    expect(canClearPhotoProject(next, { accepted: [{ syncId: first, serverVersion: 2 }], conflicts: [{ syncId: second, serverVersion: 3 }] })).toBe(false)
    expect(() => parseBatchPushResult({ accepted: [{ syncId: first, serverVersion: 2 }], conflicts: [] }, [first, second])).toThrow()
  })

  it('clears a successful selected batch but retains unresolved or still-selected rows', () => {
    const rows = createOcrReview(extraction, '2026-09-07')
    const result = { accepted: [{ syncId: first, serverVersion: 1 }], conflicts: [] }
    const selectedOnly = [{ ...rows[0] }, { ...rows[1], selected: false }]
    expect(canClearPhotoProject(applyPhotoSaveResult(selectedOnly, result), result)).toBe(true)
    expect(canClearPhotoProject(applyPhotoSaveResult(rows, result), result)).toBe(false)
    const unresolved = [{ ...rows[0] }, { ...rows[1], selected: false, state: 'UNKNOWN' as const }]
    expect(canClearPhotoProject(applyPhotoSaveResult(unresolved, result), result)).toBe(false)
    expect(canClearPhotoProject([], { accepted: [], conflicts: [] })).toBe(false)
  })

  it('bounds image dimensions before preparing a model payload', () => {
    const size = imageDimensions(4000, 3000, 6000000)
    expect(size.width * size.height).toBeLessThanOrEqual(6000000)
    expect(size.width).toBeLessThanOrEqual(4096)
    expect(() => imageDimensions(50000, 50000, 6000000)).toThrow()
  })

  it('reads supported image headers without decoding pixels and rejects mismatched formats', () => {
    const png = new Uint8Array(33)
    png.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82])
    const header = new DataView(png.buffer)
    header.setUint32(16, 800); header.setUint32(20, 400)
    expect(encodedImageDimensions(png, 'image/png')).toEqual({ width: 800, height: 400 })
    expect(() => encodedImageDimensions(png, 'image/jpeg')).toThrow()
    expect(() => encodedImageDimensions(png.slice(0, 16), 'image/png')).toThrow()
    const jpeg = new Uint8Array([255, 216, 255, 192, 0, 8, 8, 1, 144, 3, 32, 1])
    expect(encodedImageDimensions(jpeg, 'image/jpeg')).toEqual({ width: 800, height: 400 })
    expect(() => encodedImageDimensions(jpeg.slice(0, 9), 'image/jpeg')).toThrow()
    const webp = new Uint8Array(30)
    webp.set(new TextEncoder().encode('RIFF'), 0)
    webp.set(new TextEncoder().encode('WEBPVP8X'), 8)
    webp.set([31, 3, 0, 143, 1, 0], 24)
    expect(encodedImageDimensions(webp, 'image/webp')).toEqual({ width: 800, height: 400 })
  })

  it('rejects oversized encoded dimensions before invoking the browser decoder', async () => {
    const png = new Uint8Array(33)
    png.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82])
    const header = new DataView(png.buffer)
    header.setUint32(16, 50000); header.setUint32(20, 50000)
    const decode = vi.fn()
    vi.stubGlobal('createImageBitmap', decode)
    await expect(prepareAiImage(new File([png], 'huge.png', { type: 'image/png' }), access.limits, new AbortController().signal)).rejects.toThrow('尺寸过大')
    expect(decode).not.toHaveBeenCalled()
  })
})

describe('AI and batch API boundary', () => {
  it('never sends server-owned recorder metadata on either single or batch writes', async () => {
    const item = { ...photoTransaction(createOcrReview(extraction, '2026-09-07')[0], [category], Date.now()),
      recordedByUserId: accountId, recordedByDisplayName: 'Server-owned name', recordedByEmail: 'fixture@example.invalid' }
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({ accepted: [{ syncId: item.syncId, serverVersion: 1 }], conflicts: [] })))
    vi.stubGlobal('fetch', fetchMock)
    const api = new BookkeeperApi('https://api.example/api', async () => 'token', () => 'OWNER')
    await api.push([item], ledgerId)
    await api.pushBatch([item], ledgerId)
    for (const [, init] of fetchMock.mock.calls) {
      const [payload] = JSON.parse(String(init?.body)).transactions
      expect(payload.recordedByUserId).toBeUndefined()
      expect(payload.recordedByDisplayName).toBeUndefined()
      expect(payload.recordedByEmail).toBeUndefined()
      expect(payload.syncId).toBe(item.syncId)
      expect(payload.amount).toBe(item.amount)
    }
  })

  it('preserves the accepted/conflict body from a partial 409 response', async () => {
    const result = { accepted: [{ syncId: first, serverVersion: 2 }], conflicts: [{ syncId: second, serverVersion: 3 }] }
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(result), { status: 409 })))
    const api = new BookkeeperApi('https://api.example/api', async () => 'token', () => 'EDITOR')
    const transactions = createOcrReview(extraction, '2026-09-07').map((row) => photoTransaction(row, [category], Date.now()))
    expect(await api.pushBatch(transactions, ledgerId)).toEqual(result)
  })

  it('blocks viewers before authentication or paid requests and never sends model credentials', async () => {
    const token = vi.fn(async () => 'user-token')
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(extraction)))
    vi.stubGlobal('fetch', fetchMock)
    const viewer = new BookkeeperApi('https://api.example/api', token, () => 'VIEWER')
    await expect(viewer.extractAiImage(ledgerId, requestId, { mimeType: 'image/jpeg', data: 'test' }, '2026-09-07', 50)).rejects.toThrow()
    expect(token).not.toHaveBeenCalled()
    const editor = new BookkeeperApi('https://api.example/api', token, () => 'EDITOR')
    await editor.extractAiImage(ledgerId, requestId, { mimeType: 'image/jpeg', data: 'test' }, '2026-09-07', 50)
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toContain('/ai/ocr/extract?ledgerId=')
    expect(new Headers(init?.headers).has('api-key')).toBe(false)
    expect(new Headers(init?.headers).has('X-Inventory-Grant')).toBe(false)
    expect(JSON.parse(String(init?.body))).toEqual({ requestId, image: { mimeType: 'image/jpeg', data: 'test' }, clientDate: '2026-09-07' })
  })
})
