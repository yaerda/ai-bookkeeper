import { describe, expect, it } from 'vitest'
import { convertInventoryMinor, formatInventoryMoney, formatInventoryOverview, inventoryBalanceMinor, inventoryMinorUnits, normalizeInventoryMoney, signedInventoryMinorUnits } from './money'
import { rates } from './fixtures.test-support'

describe('inventory decimal money', () => {
  it('assigns the lending sign without changing input magnitudes or losing negative FX cents', () => {
    expect(inventoryBalanceMinor('123.45', 'BORROWED')).toBe(-12345n)
    expect(inventoryBalanceMinor('123.45', 'LENT')).toBe(12345n)
    expect(inventoryBalanceMinor('123.45', null)).toBe(12345n)
    expect(inventoryBalanceMinor('0.00', 'BORROWED')).toBe(0n)
    expect(signedInventoryMinorUnits('-99999999999999.99')).toBe(-9999999999999999n)
    expect(convertInventoryMinor(-1n, 'CNY', 'USD', rates)).toBe(-1n)
    expect(() => inventoryBalanceMinor('-1.00', 'BORROWED')).toThrow()
    expect(() => signedInventoryMinorUnits('--1.00')).toThrow()
  })

  it('normalizes entered decimal text without floating point addition', () => {
    expect(normalizeInventoryMoney(' 00012.3 ')).toBe('12.30')
    expect(normalizeInventoryMoney('0.')).toBe('0.00')
    expect(inventoryMinorUnits('0.10') + inventoryMinorUnits('0.20')).toBe(30n)
    expect(inventoryMinorUnits('99999999999999.99')).toBe(9999999999999999n)
  })

  it('rejects negative, exponent, excessive precision and ambiguous money text', () => {
    for (const value of ['-1', '1e5', '1,000', '1.001', 'NaN', '', '100000000000000']) {
      expect(() => normalizeInventoryMoney(value)).toThrow()
    }
  })

  it('formats large totals and all three currencies without losing cents', () => {
    expect(formatInventoryMoney(999999999999999999n, 'CNY')).toBe('¥9,999,999,999,999,999.99')
    expect(formatInventoryMoney('12.30', 'HKD')).toBe('HK$12.30')
    expect(formatInventoryMoney('12.30', 'USD')).toBe('US$12.30')
    expect(formatInventoryMoney(-1n, 'USD')).toBe('-US$0.01')
  })

  it('uses two-decimal k/w overview units without changing exact detail formatting', () => {
    expect(formatInventoryOverview('999.99', 'CNY')).toBe('¥999.99')
    expect(formatInventoryOverview('1000.00', 'CNY')).toBe('¥1.00k')
    expect(formatInventoryOverview('1234.56', 'HKD')).toBe('HK$1.23k')
    expect(formatInventoryOverview('10000.00', 'USD')).toBe('US$1.00w')
    expect(formatInventoryOverview('123456.78', 'CNY')).toBe('¥12.35w')
    expect(formatInventoryMoney('123456.78', 'CNY')).toBe('¥123,456.78')
    expect(formatInventoryOverview(-12345678n, 'CNY')).toBe('-¥12.35w')
    expect(formatInventoryOverview(0n, 'CNY')).toBe('¥0.00')
  })

  it('rounds overview boundaries using integers and promotes a rounded 10k to w', () => {
    expect(formatInventoryOverview('9994.99', 'CNY')).toBe('¥9.99k')
    expect(formatInventoryOverview('9995.00', 'CNY')).toBe('¥1.00w')
    expect(formatInventoryOverview('10050.00', 'CNY')).toBe('¥1.01w')
    expect(formatInventoryOverview(999999999999999999n, 'CNY')).toBe('¥1,000,000,000,000.00w')
  })

  it('converts through exact quote ratios and rounds each line to a minor unit', () => {
    expect(convertInventoryMinor(10000n, 'USD', 'CNY', rates)).toBe(20000n)
    expect(convertInventoryMinor(10000n, 'USD', 'HKD', rates)).toBe(40000n)
    expect(convertInventoryMinor(1n, 'CNY', 'USD', rates)).toBe(1n)
    expect(convertInventoryMinor(123n, 'CNY', 'CNY', null)).toBe(123n)
    expect(convertInventoryMinor(0n, 'USD', 'CNY', null)).toBe(0n)
  })

  it('never substitutes a missing or zero exchange rate with one', () => {
    expect(() => convertInventoryMinor(100n, 'USD', 'CNY', null)).toThrow('汇率')
    expect(() => convertInventoryMinor(100n, 'USD', 'CNY', { ...rates, rates: { ...rates.rates, USD: '0' } })).toThrow()
  })
})
