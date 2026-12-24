import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExpenseCategoryChart } from './ExpenseCategoryChart'
import { PresentationProvider } from './PresentationProvider'
import { MASKED_AMOUNT, PRESENTATION_STORAGE_KEY, readPresentationPreference, writePresentationPreference } from './presentationMode'
import { InventoryGroupAmounts } from './inventory/InventoryLabels'
import { InventoryTrendPlot } from './inventory/InventoryTrend'
import { StockQuoteDetails } from './inventory/StockQuoteDetails'
import { stockQuote } from './inventory/fixtures.test-support'

afterEach(() => vi.unstubAllGlobals())

describe('presentation-only privacy', () => {
  it('remembers only a per-tab mode flag, not financial data or grants', () => {
    const values = new Map<string, string>()
    vi.stubGlobal('window', { sessionStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    } })
    expect(readPresentationPreference().enabled).toBe(false)
    expect(writePresentationPreference(true)).toBe('')
    expect(readPresentationPreference().enabled).toBe(true)
    expect([...values]).toEqual([[PRESENTATION_STORAGE_KEY, '1']])
    expect(writePresentationPreference(false)).toBe('')
    expect(readPresentationPreference().enabled).toBe(false)
  })

  it('fails visually closed with an explicit warning when mode storage cannot be read', () => {
    vi.stubGlobal('window', { sessionStorage: {
      getItem: () => { throw new DOMException('blocked', 'SecurityError') },
      setItem: () => { throw new DOMException('blocked', 'SecurityError') },
    } })
    expect(readPresentationPreference()).toMatchObject({ enabled: true })
    expect(readPresentationPreference().warning).not.toBe('')
    expect(writePresentationPreference(true)).not.toBe('')
  })

  it('masks amounts, prices and shares in text and accessible chart labels while retaining dimensions', () => {
    const html = renderToStaticMarkup(<PresentationProvider initialMode>
      <ExpenseCategoryChart categories={[{ name: '餐饮', amount: 1691.73, percentage: 100 }]} catalog={[]} transactions={[]} total={1691.73} onSelect={() => undefined} onSelectTotal={() => undefined} />
      <StockQuoteDetails quote={stockQuote} shares="123.4567" />
      <InventoryGroupAmounts group={{ key: 'x', label: 'Group', count: 1, unvalued: 0, totals: { CNY: 987654321n } }} display="CNY" />
      <InventoryTrendPlot points={[{
        month: '2026-09', value: 987654321n, hasData: true, count: 1, confirmed: 0, carried: 1, unvalued: 0, needsRate: false,
        channels: [{ channelType: 'BANK', value: 987654321n, count: 1, confirmed: 0, carried: 1, unvalued: 0, needsRate: false }],
      }]}
        currency="CNY" selectedMonth="2026-09" disabled={false} onMonth={() => undefined} />
    </PresentationProvider>)
    for (const amount of ['1,691.73', '1691.73', '9,876,543.21', '123.4567', '5.005']) expect(html).not.toContain(amount)
    expect(html).toContain(MASKED_AMOUNT)
    expect(html).toContain('餐饮')
    expect(html).toContain('MSFT')
    expect(html).toContain('2026-09')
    expect(html).toContain('待确认')
    expect(html).toContain('aria-label="查看本月支出全部明细"')
  })
})
