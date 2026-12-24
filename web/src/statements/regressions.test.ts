import { describe, expect, it } from 'vitest'
import type { LedgerCategory } from '../types'
import { parseStatementFile } from './adapters'
import { actionableCategoryMatches, matchStatementCategories } from './categoryMatching'
import { parseCsv } from './csv'
import { deterministicUuid } from './hash'
import { freezeSelection, materializeReviewRows, partitionStatementRows, selectStatementRows, statementRowError } from './model'

const ledgerA = '11111111-1111-4111-8111-111111111111'
const ledgerB = '22222222-2222-4222-8222-222222222222'
const headers = ['交易时间', '交易分类', '交易对方', '对方账号', '商品说明', '收/支', '金额', '收/付款方式', '交易状态', '交易订单号', '商家订单号', '备注']
function csvFile(rows: string[][]) {
  return new File([[headers, ...rows].map((row) => row.join(',')).join('\r\n')], 'synthetic.csv', { type: 'text/csv' })
}
const expense = ['2026-09-01 12:00:00', '餐饮', '样例店', '', '餐费', '支出', '10.00', '余额', '交易关闭', 'e-1', 'order-1', '']
const categories: LedgerCategory[] = [
  { id: 1, name: '医疗', type: 'EXPENSE', icon: 'tag', color: '#123456', sortOrder: 1, isSystem: true },
  { id: 2, name: '其他', type: 'EXPENSE', icon: 'tag', color: '#123456', sortOrder: 2, isSystem: true },
  { id: 3, name: '其他', type: 'INCOME', icon: 'tag', color: '#123456', sortOrder: 1, isSystem: true },
  { id: 4, name: '理财', type: 'INCOME', icon: 'tag', color: '#123456', sortOrder: 2, isSystem: true },
]

function alipayRow(category: string, amount: string, description = '示例交易', direction = '支出', id = 'record-1') {
  return [expense[0], category, expense[2], '', description, direction, amount, '余额', '交易成功', id, '', '']
}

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

describe('statement import default exclusions', () => {
  it('excludes only nonfinancial investment purchase actions without depending on the payment method', async () => {
    for (const description of ['理财平台-示例基金-买入', '示例黄金ETF联接C-买入', '买入', '示例基金－买入']) {
      const input = alipayRow('投资理财', '123.45', description, '不计收支')
      input[7] = '银行储蓄卡'
      const parsed = await parseStatementFile(csvFile([input]), ledgerA)
      expect(parsed.rows[0]).toMatchObject({ description, direction: 'NON_FINANCIAL', amountMinor: 12345n, paymentMethod: '银行储蓄卡' })
      expect(parsed.rows[0].anomalies).toContainEqual(expect.objectContaining({ code: 'INVESTMENT_PURCHASE', severity: 'excluded' }))
      expect(materializeReviewRows(parsed, categories, [], {})[0]).toMatchObject({ selected: false, excludedByDefault: true })
    }
  })

  it.each([
    ['投资理财', '支出', '示例基金-买入'],
    ['投资理财', '收入', '示例基金-买入'],
    ['其他', '不计收支', '示例基金-买入'],
    ['投资理财', '', '示例基金-买入'],
    ['投资理财', '不计收支', '示例基金-买入手续费'],
    ['投资理财', '不计收支', '示例基金-买入退款'],
    ['投资理财', '不计收支', '示例基金-撤销买入'],
    ['投资理财', '不计收支', '示例基金-卖出'],
    ['投资理财', '不计收支', '余额宝-收益发放'],
  ])('does not broaden investment exclusion for %s / %s / %s', async (category, direction, description) => {
    const parsed = await parseStatementFile(csvFile([alipayRow(category, '12.34', description, direction)]), ledgerA)
    expect(parsed.rows[0].anomalies.some((item) => item.code === 'INVESTMENT_PURCHASE')).toBe(false)
    expect(materializeReviewRows(parsed, categories, [], {})[0].excludedByDefault).toBe(false)
  })

  it('defaults zero amounts from every category to excluded rows without removing source data', async () => {
    const expectedId = await deterministicUuid(`id:ALIPAY|${ledgerA}|record-1|1`)
    for (const category of ['医疗健康', '信用租赁', '信用借还', '餐饮', '其他', '']) {
      for (const amount of ['0', '0.00', '0.0', '￥0.00', ' 0.00 ']) {
        const parsed = await parseStatementFile(csvFile([alipayRow(category, amount)]), ledgerA)
        expect(parsed.rows).toHaveLength(1)
        expect(parsed.rows[0]).toMatchObject({ amountMinor: 0n, sourceCategory: category || '未提供', syncId: expectedId })
        expect(parsed.rows[0].anomalies).toContainEqual(expect.objectContaining({ code: 'ZERO_AMOUNT', severity: 'excluded' }))
        const rows = materializeReviewRows(parsed, categories, [], {})
        expect(rows[0]).toMatchObject({ selected: false, selectable: true, excludedByDefault: true })
        expect(partitionStatementRows(rows)).toEqual({ main: [], excluded: rows })
        expect(actionableCategoryMatches(matchStatementCategories(parsed, categories), rows)).toEqual([])
        expect(freezeSelection(rows, categories).transactions).toEqual([])
      }
    }
  })

  it.each(['0.01', '1.00', '-1.00', '-0.01', '', 'USD 0.00', '0.001', 'unknown'])('does not treat %s as a confirmed zero amount', async (amount) => {
    const parsed = await parseStatementFile(csvFile([alipayRow('医疗健康', amount)]), ledgerA)
    expect(parsed.rows[0].anomalies.some((item) => item.code === 'ZERO_AMOUNT')).toBe(false)
    const [row] = materializeReviewRows(parsed, categories, [], {})
    expect(row.excludedByDefault).toBe(false)
    if (amount === '0.01' || amount === '1.00') expect(row).toMatchObject({ selected: true, requiresReview: false })
    else expect(row).toMatchObject({ selected: false, requiresReview: true })
  })

  it('defaults Yuebao auto-transfers to excluded rows while preserving source direction and amount', async () => {
    for (const description of ['余额宝-自动转入', '余额宝自动转入', '余额宝 - 自动转入', '余额宝—自动转入', '余额宝：自动转入', '余\u200b额宝-自动转入']) {
      for (const [direction, sourceDirection] of [['支出', 'EXPENSE'], ['收入', 'INCOME'], ['不计收支', 'NON_FINANCIAL']]) {
        const parsed = await parseStatementFile(csvFile([alipayRow('其他', '12.34', description, direction)]), ledgerA)
        expect(parsed.rows).toHaveLength(1)
        expect(parsed.rows[0]).toMatchObject({ amountMinor: 1234n, direction: sourceDirection, description })
        expect(parsed.rows[0].anomalies).toContainEqual(expect.objectContaining({ code: 'YUEBAO_AUTO_TRANSFER', severity: 'excluded' }))
        const rows = materializeReviewRows(parsed, categories, [], {})
        expect(rows[0]).toMatchObject({ selected: false, selectable: true, excludedByDefault: true })
        expect(partitionStatementRows(rows)).toEqual({ main: [], excluded: rows })
        expect(freezeSelection(rows, categories).transactions).toEqual([])
      }
    }
  })

  it.each([
    '余额宝-转入', '余额宝-自动转出', '余额宝-购买', '余额宝-收益发放',
    '余额宝-2026.08.30-收益发放', '余额宝-自动转入退款', '收到余额宝-自动转入通知',
  ])('does not apply the auto-transfer exclusion to %s', async (description) => {
    const parsed = await parseStatementFile(csvFile([alipayRow('其他', '12.34', description, '不计收支')]), ledgerA)
    expect(parsed.rows[0].anomalies.some((item) => item.code === 'YUEBAO_AUTO_TRANSFER')).toBe(false)
    expect(materializeReviewRows(parsed, categories, [], {})[0].excludedByDefault).toBe(false)
  })

  it('omits excluded rows from bulk selection, category counts and outgoing transactions', async () => {
    const parsed = await parseStatementFile(csvFile([
      alipayRow('医疗健康', '0.00', '示例交易', '支出', 'zero-1'),
      alipayRow('其他', '12.34', '余额宝-自动转入', '支出', 'transfer-1'),
      alipayRow('医疗健康', '0.01', '示例交易', '支出', 'expense-1'),
    ]), ledgerA)
    const rows = materializeReviewRows(parsed, categories, [], {})
    const { main, excluded } = partitionStatementRows(rows)
    expect(main.map((row) => row.syncId)).toEqual([parsed.rows[2].syncId])
    expect(excluded).toHaveLength(2)
    expect(actionableCategoryMatches(matchStatementCategories(parsed, categories), rows)).toEqual([
      expect.objectContaining({ sourceCategory: '医疗健康', rowCount: 1, categoryId: 1 }),
    ])
    const allSelected = materializeReviewRows(parsed, categories, [], selectStatementRows({}, rows, true))
    expect(allSelected.map((row) => row.selected)).toEqual([false, false, true])
    expect(freezeSelection(allSelected, categories).transactions).toEqual([
      expect.objectContaining({ syncId: parsed.rows[2].syncId, amount: 0.01, type: 'EXPENSE', projectIds: [] }),
    ])
  })

  it('still requires a positive amount when a zero row is manually included', async () => {
    const parsed = await parseStatementFile(csvFile([alipayRow('医疗健康', '0.00')]), ledgerA)
    const id = parsed.rows[0].rowId
    const selected = materializeReviewRows(parsed, categories, [], { [id]: { selectionMode: 'include' } })
    expect(selected[0]).toMatchObject({ selected: true, excludedByDefault: true })
    expect(statementRowError(selected[0], categories)).toBe('金额必须大于零且在安全范围内')
    expect(() => freezeSelection(selected, categories)).toThrow('金额必须大于零')
    const corrected = materializeReviewRows(parsed, categories, [], { [id]: { selectionMode: 'include', amountInput: '1.00' } })
    expect(freezeSelection(corrected, categories).transactions).toEqual([
      expect.objectContaining({ syncId: parsed.rows[0].syncId, amount: 1, type: 'EXPENSE', categoryId: 1, projectIds: [] }),
    ])
  })

  it('retains currency validation even when an internal transfer is manually included', async () => {
    const parsed = await parseStatementFile(csvFile([alipayRow('医疗健康', 'USD 0.00', '余额宝-自动转入')]), ledgerA)
    expect(parsed.rows[0].amountMinor).toBeNull()
    expect(parsed.rows[0].anomalies).toContainEqual(expect.objectContaining({ code: 'NON_CNY_INPUT', severity: 'review' }))
    expect(parsed.rows[0].anomalies.some((item) => item.code === 'ZERO_AMOUNT')).toBe(false)
    const rows = materializeReviewRows(parsed, categories, [], { [parsed.rows[0].rowId]: { selectionMode: 'include' } })
    expect(rows[0]).toMatchObject({ selected: true, excludedByDefault: true, requiresReview: true })
    expect(() => freezeSelection(rows, categories)).toThrow('请填写有效的人民币金额')
  })
})
