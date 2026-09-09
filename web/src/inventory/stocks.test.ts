import { describe, expect, it } from 'vitest'
import { entry, stockQuote } from './fixtures.test-support'
import { normalizeStockPrice, normalizeStockShares, normalizeStockSymbol, stockPositionValue } from './stocks'
import { parseInventoryEntry, parseStockQuote } from './validation'

describe('stock positions and quote provenance', () => {
  it('normalizes supported market codes without accepting arbitrary URLs', () => {
    expect(normalizeStockSymbol('HK', '700')).toBe('00700')
    expect(normalizeStockSymbol('US', ' msft ')).toBe('MSFT')
    expect(normalizeStockSymbol('US', 'BRK.B')).toBe('BRK.B')
    expect(normalizeStockSymbol('CN_SZ', '000001')).toBe('000001')
    for (const symbol of ['https://example.test', 'AAPL?query=x', '../MSFT', 'AAPL&x=y', '']) {
      expect(() => normalizeStockSymbol('US', symbol)).toThrow()
    }
    expect(() => normalizeStockSymbol('CN_SH', '519')).toThrow()
    expect(() => normalizeStockSymbol('HK', '00000')).toThrow()
  })

  it('retains fractional shares and uses exact half-up valuation', () => {
    expect(normalizeStockShares('0012.34000000')).toBe('12.34')
    expect(stockPositionValue('1', '5.005')).toBe(501n)
    expect(stockPositionValue('0.001', '5')).toBe(1n)
    expect(stockPositionValue('1.5', '20.123456')).toBe(3019n)
    expect(stockPositionValue('0.00000001', '99999999.999999')).toBe(100n)
    expect(stockPositionValue('0', '5')).toBe(0n)
    expect(stockPositionValue('999999999999', '1')).toBe(99999999999900n)
    for (const value of ['-1', '1e3', '0.000000001', '1000000000000', 'NaN']) {
      expect(() => normalizeStockShares(value)).toThrow()
    }
    expect(() => normalizeStockPrice('0')).toThrow()
    expect(() => stockPositionValue('999999999999', '99999999')).toThrow()
  })

  it('requires the requested instrument, currency, month and truthful timestamps', () => {
    expect(parseStockQuote(stockQuote, stockQuote)).toEqual(stockQuote)
    for (const change of [
      { symbol: 'AAPL' }, { currency: 'CNY' }, { month: '2026-08' },
      { timeZone: 'Asia/Shanghai' }, { unitPrice: '0' }, { delayMinutes: -1 },
      { quotedAt: '2026-10-01T00:00:00Z' }, { fetchedAt: '2026-08-01T00:00:00Z' },
    ]) expect(() => parseStockQuote({ ...stockQuote, ...change }, stockQuote)).toThrow()
  })

  it('accepts only a matching stored valuation and preserves old quotes during later confirmation', () => {
    const stored = entry({
      channelType: 'BROKER', assetClass: 'INVESTMENT', currency: 'USD', balance: '5.01',
      position: { market: 'US', symbol: 'MSFT', shares: '1', quote: stockQuote },
    })
    expect(parseInventoryEntry(stored, '2026-09').position).toEqual(stored.position)
    expect(() => parseInventoryEntry({ ...stored, balance: '5.00' }, '2026-09')).toThrow()
    expect(() => parseInventoryEntry({ ...stored, channelType: 'BANK' }, '2026-09')).toThrow()
    expect(() => parseInventoryEntry({ ...stored, currency: 'CNY' }, '2026-09')).toThrow()
    expect(parseInventoryEntry({ ...stored, month: '2026-10', sourceMonth: '2026-10' }, '2026-10').position?.quote.month).toBe('2026-09')
    expect(parseInventoryEntry({ ...entry(), position: undefined }, '2026-09').position).toBeNull()
  })
})
