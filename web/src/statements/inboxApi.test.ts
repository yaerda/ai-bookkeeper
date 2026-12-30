import { afterEach, describe, expect, it, vi } from 'vitest'
import { deleteBillInboxItem, extractBillInboxItem, fetchBillInbox } from './inboxApi'

describe('bill inbox api', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('returns null when inbox endpoint is unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('not found', { status: 404 })))
    await expect(fetchBillInbox()).resolves.toBeNull()
  })

  it('loads inbox address and items', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            address: 'bills-1234abcd@bills.fhou.net',
            items: [
              {
                id: 'item-1',
                filename: 'alipay.zip',
                subject: '支付宝交易流水证明',
                sender: 'service@mail.alipay.com',
                receivedAt: '2026-04-01T00:00:00Z',
                sizeBytes: 12345,
                encrypted: true,
                sourceHint: 'alipay',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    )

    const result = await fetchBillInbox()
    expect(result?.address).toBe('bills-1234abcd@bills.fhou.net')
    expect(result?.items).toHaveLength(1)
  })

  it('extracts base64 statement into a File object', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            filename: 'alipay_202604.csv',
            mimeType: 'text/csv',
            contentBase64: btoa('col1,col2\n1,2\n'),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    )

    const file = await extractBillInboxItem('item-1', '123456')
    expect(file.name).toBe('alipay_202604.csv')
    expect(file.type).toBe('text/csv')
    expect(file.size).toBeGreaterThan(0)
  })

  it('surfaces backend error message on wrong password', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: 'wrong_password', message: '解压密码不正确' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    )

    await expect(extractBillInboxItem('item-1', '000000')).rejects.toThrow('解压密码不正确')
  })

  it('deletes an inbox item', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ deleted: true }), { status: 200 })))
    await expect(deleteBillInboxItem('item-1')).resolves.toBeUndefined()
  })
})
