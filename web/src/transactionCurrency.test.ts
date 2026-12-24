import { describe, expect, it } from 'vitest'
import { calculateMonthSummary, calculateMonthlyTrend } from './calculations'
import { convertInventoryMinor, inventoryMinorUnits } from './inventory/money'
import { isTransactionRateDate, normalizeTransactionRate, parseTransactionForeignAmount, parseTransactionRates, transactionMoney } from './transactionCurrency'
import type { Transaction } from './types'

const rateDate = '2026-10-15'
const quote = { base: 'CNY', source: 'Synthetic FX', requestedDate: '2026-10-16', date: rateDate, rates: { CNY: '1', HKD: '2', USD: '0.5' } } as const
const record: Transaction = {
  syncId: '11111111-1111-4111-8111-111111111111', serverVersion: 1, amount: 50, type: 'EXPENSE',
  categoryId: null, categoryName: '其他', categoryIcon: null, categoryColor: null, merchantName: null,
  note: null, originalInput: null, date: Date.UTC(2026, 9, 15, 8), createdAt: 1, updatedAt: 1,
  source: 'MANUAL', status: 'CONFIRMED', aiConfidence: null, deletedAt: null,
}

describe('fixed transaction currency snapshots', () => {
  it('defaults CNY to its entered amount and converts HKD/USD with exact saved reference ratios', () => {
    expect(transactionMoney('CNY', '12.30', '', null)).toEqual({ amount: 12.3, foreignAmount: null })
    expect(transactionMoney('HKD', '50', '2', rateDate)).toEqual({
      amount: 25, foreignAmount: { currency: 'HKD', amount: '50.00', rate: '2', rateDate },
    })
    expect(transactionMoney('USD', '10.00', '0.5', null)).toEqual({
      amount: 20, foreignAmount: { currency: 'USD', amount: '10.00', rate: '0.5', rateDate: null },
    })
    expect(normalizeTransactionRate(' 000.50000 ')).toBe('0.5')
  })

  it('matches inventory half-up precision without converting through an imprecise reciprocal', () => {
    for (const original of ['0.01', '0.02', '100.01', '99999999.99']) {
      const value = transactionMoney('USD', original, '0.14901', rateDate)
      const inventory = convertInventoryMinor(inventoryMinorUnits(original), 'USD', 'CNY', { ...quote, rates: { ...quote.rates, USD: '0.14901' } })
      expect(inventoryMinorUnits(String(value.amount))).toBe(inventory)
      expect(parseTransactionForeignAmount(value.foreignAmount, value.amount)).toEqual(value.foreignAmount)
    }
    expect(transactionMoney('USD', '0.01', '0.14901', rateDate).amount).toBe(0.07)
    expect(transactionMoney('HKD', '0.01', '2', rateDate).amount).toBe(0.01)
  })

  it('rejects invalid, missing, zero-result and unrepresentable conversions rather than silently changing the value', () => {
    for (const value of ['', '0', '-1', '1e2', '1.001']) expect(() => transactionMoney('USD', value, '0.5', null)).toThrow()
    for (const rate of ['', '0', '-1', '1e2', 'NaN', 'Infinity', '0.000000000000001', '1000000']) {
      expect(() => transactionMoney('USD', '1.00', rate, null)).toThrow()
    }
    expect(() => transactionMoney('USD', '0.01', '3', null)).toThrow('至少')
    expect(() => transactionMoney('USD', '99999999999999.99', '0.5', null)).toThrow('精确')
    expect(() => transactionMoney('CNY', '90071992547409.91', '', null)).toThrow('精确')
  })

  it('validates the stored original/converted pair and date instead of interpreting corrupt metadata as CNY', () => {
    const value = transactionMoney('USD', '10', '0.5', rateDate)
    expect(parseTransactionForeignAmount(undefined, 20)).toBeNull()
    expect(parseTransactionForeignAmount(null, 20)).toBeNull()
    expect(() => parseTransactionForeignAmount(value.foreignAmount, 10)).toThrow('不一致')
    for (const data of [
      {}, [], 'USD', { ...value.foreignAmount, currency: 'EUR' }, { ...value.foreignAmount, currency: 'CNY' },
      { ...value.foreignAmount, rateDate: '2026-02-30' }, { ...value.foreignAmount, rateDate: undefined },
      { ...value.foreignAmount, amount: 10 }, { ...value.foreignAmount, extra: true },
    ]) expect(() => parseTransactionForeignAmount(data, 20)).toThrow()
    for (const date of ['2026-02-30', '2026-1-1', '1899-12-31', '2201-01-01']) expect(isTransactionRateDate(date)).toBe(false)
    expect(isTransactionRateDate('2024-02-29')).toBe(true)
  })

  it('binds dated quotes to the requested day while allowing an earlier published reference day', () => {
    expect(parseTransactionRates(quote, '2026-10-16')).toEqual(quote)
    expect(() => parseTransactionRates(quote, '2026-10-17')).toThrow('日期不一致')
    expect(() => parseTransactionRates({ ...quote, rates: { ...quote.rates, USD: '0' } }, '2026-10-16')).toThrow()
    const future = { ...quote, requestedDate: '2026-12-01' }
    expect(parseTransactionRates(future, '2026-12-01').date).toBe(rateDate)
  })

  it('keeps every existing statistic in CNY instead of adding raw foreign units', () => {
    const transactions = [
      record,
      { ...record, ...transactionMoney('HKD', '50', '2', rateDate) },
      { ...record, ...transactionMoney('USD', '10', '0.5', rateDate) },
      { ...record, type: 'INCOME' as const, ...transactionMoney('USD', '5', '0.5', rateDate) },
    ]
    expect(calculateMonthSummary(transactions)).toMatchObject({ expense: 95, income: 10, balance: -85 })
    expect(calculateMonthlyTrend(transactions, '2026-10', 1)[0]).toMatchObject({ expense: 95, income: 10, balance: -85 })
  })
})
