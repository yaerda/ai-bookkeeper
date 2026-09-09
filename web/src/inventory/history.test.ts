import { describe, expect, it } from 'vitest'
import { assetTrendCoordinate, assetTrendPoints, historyRateMonths } from './history'
import { ledgerId, people, rates } from './fixtures.test-support'
import { inventoryHistoryMonths, parseInventoryHistory } from './validation'
import { INVENTORY_ASSET_CLASSES } from './types'
import type { InventoryHistory, InventoryHistoryGroup } from './types'

const group: InventoryHistoryGroup = {
  personId: people[0].id, assetClass: 'INVESTMENT', currency: 'USD',
  total: '0.02', values: ['0.01', '0.01'], count: 2, confirmed: 1, carried: 1, unvalued: 0,
}
const selection = { personId: people[0].id, assetClasses: INVENTORY_ASSET_CLASSES, currency: 'CNY' as const, original: false }
function history(): InventoryHistory {
  return {
    ledgerId, month: '2026-09',
    points: inventoryHistoryMonths('2026-09').map((month) => ({
      month, participants: month >= '2026-07' ? [people[0].id] : [],
      groups: month === '2026-08' ? [structuredClone(group)] : [],
    })),
  }
}

describe('monthly snapshot history', () => {
  it('validates ordered months, participants, count status and the exact native sum', () => {
    expect(parseInventoryHistory(history(), ledgerId, '2026-09')).toEqual(history())
    expect(inventoryHistoryMonths('1900-01')).toEqual(['1900-01'])
    const badSum = history()
    badSum.points[10].groups[0].total = '0.03'
    expect(() => parseInventoryHistory(badSum, ledgerId, '2026-09')).toThrow()
    const badCount = history()
    badCount.points[10].groups[0].carried = 2
    expect(() => parseInventoryHistory(badCount, ledgerId, '2026-09')).toThrow()
    expect(() => parseInventoryHistory({ ...history(), points: [...history().points].reverse() }, ledgerId, '2026-09')).toThrow()
  })

  it('distinguishes missing history, zero after removals and unconfirmed inherited values', () => {
    const points = assetTrendPoints(history(), { ...selection, original: true, currency: 'USD' }, new Map())
    expect(points[8].value).toBeNull()
    expect(points[9].value).toBe(0n)
    expect(points[10]).toMatchObject({ value: 2n, confirmed: 1, carried: 1 })
    expect(points[11].value).toBe(0n)
    expect(assetTrendPoints(history(), { ...selection, personId: people[1].id }, new Map()).every((point) => point.value === null)).toBe(true)
  })

  it('uses each month reference and rounds each entry rather than the aggregated group', () => {
    const monthlyRates = new Map([['2026-08', { ...rates, rates: { CNY: '1', HKD: '2', USD: '3' } }]])
    expect(historyRateMonths(history(), selection)).toEqual(['2026-08'])
    expect(assetTrendPoints(history(), selection, monthlyRates)[10].value).toBe(0n)
    expect(assetTrendPoints(history(), selection, new Map())[10]).toMatchObject({ value: null, needsRate: true })
    expect(assetTrendPoints(history(), { ...selection, assetClasses: ['DEPOSIT'] }, new Map())[10].value).toBe(0n)
    expect(historyRateMonths(history(), { ...selection, original: true })).toEqual([])
  })

  it('does not replace unvalued assets with zero or expose imprecise large totals', () => {
    const data = history()
    data.points[10].groups = [{ ...group, total: null, values: [], unvalued: 2 }]
    expect(parseInventoryHistory(data, ledgerId, '2026-09')).toEqual(data)
    expect(assetTrendPoints(data, { ...selection, currency: 'USD', original: true }, new Map())[10].value).toBeNull()
    data.points[10].groups = [{
      ...group, values: ['99999999999999.99', '99999999999999.99'], total: '199999999999999.98',
    }]
    expect(parseInventoryHistory(data, ledgerId, '2026-09')).toEqual(data)
    expect(assetTrendPoints(data, { ...selection, currency: 'USD', original: true }, new Map())[10].value).toBe(19999999999999998n)
    expect(assetTrendCoordinate(19999999999999998n, 19999999999999998n, 20, 140)).toBe(20)
  })

  it('applies multiple selected asset classes to the same monthly point', () => {
    const data = history()
    data.points[10].groups.push({
      ...group, assetClass: 'DEPOSIT', values: ['10.00'], total: '10.00', count: 1, confirmed: 1, carried: 0,
    }, {
      ...group, assetClass: 'WEALTH', values: ['20.00'], total: '20.00', count: 1, confirmed: 1, carried: 0,
    })
    expect(assetTrendPoints(data, { ...selection, assetClasses: ['DEPOSIT', 'INVESTMENT'], currency: 'USD', original: true }, new Map())[10].value).toBe(1002n)
    expect(assetTrendPoints(data, { ...selection, assetClasses: [] }, new Map()).every((point) => !point.hasData && point.value === null)).toBe(true)
  })
})
