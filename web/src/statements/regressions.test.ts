import { describe, expect, it } from 'vitest'
import { parseStatementFile } from './adapters'
import { parseCsv } from './csv'

const ledgerA = '11111111-1111-4111-8111-111111111111'
const ledgerB = '22222222-2222-4222-8222-222222222222'
const headers = ['交易时间', '交易分类', '交易对方', '对方账号', '商品说明', '收/支', '金额', '收/付款方式', '交易状态', '交易订单号', '商家订单号', '备注']
function csvFile(rows: string[][]) {
  return new File([[headers, ...rows].map((row) => row.join(',')).join('\r\n')], 'synthetic.csv', { type: 'text/csv' })
}
const expense = ['2026-09-01 12:00:00', '餐饮', '样例店', '', '餐费', '支出', '10.00', '余额', '交易关闭', 'e-1', 'order-1', '']

describe('statement parser boundary regressions', () => {
  it('rejects junk after a closing CSV quote and preserves an empty quoted field', () => {
    const limits = { maxRows: 10, maxCells: 20, maxCellChars: 20 }
    expect(() => parseCsv('"value"junk,next', limits)).toThrow('引号结束')
    expect(parseCsv('""', limits)).toEqual([['']])
    expect(parseCsv('"a,b","a""b"\r\n"line\nbreak",""', limits)).toEqual([
      ['a,b', 'a"b'],
      ['line\nbreak', ''],
    ])
    expect(() => parseCsv('"a""b"', { ...limits, maxCellChars: 2 })).toThrow('内容超出')
  })
  it('scopes missing-ID fallback fingerprints to the selected ledger', async () => {
    const row = [...expense]
    row[8] = '交易成功'
    row[9] = '/'
    const file = csvFile([row])
    const first = await parseStatementFile(file, ledgerA)
    const second = await parseStatementFile(file, ledgerB)
    expect(first.rows[0].syncId).not.toBe(second.rows[0].syncId)
    expect(first.rows[0].anomalies.some((item) => item.code === 'MISSING_EXTERNAL_ID')).toBe(true)
  })
  it('does not confirm multiple refunds against the same single original expense', async () => {
    const refund = ['2026-09-02 12:00:00', '餐饮', '样例店', '', '退款', '不计收支', '10.00', '余额', '退款成功', 'r-1', 'order-1', '']
    const second = [...refund]
    second[0] = '2026-09-03 12:00:00'
    second[9] = 'r-2'
    const parsed = await parseStatementFile(csvFile([second, refund, expense]), ledgerA)
    expect(parsed.rows.some((row) => row.anomalies.some((item) => item.code === 'CONFIRMED_REFUND_OFFSET'))).toBe(false)
  })
})
