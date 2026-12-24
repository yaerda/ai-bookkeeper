import { describe, expect, it } from 'vitest'
import {
  assetTrendComparisonMonth, assetTrendCoordinate, assetTrendDifference, assetTrendPoints,
  assetTrendStacks, historyChannelTypes, historyRateMonths,
} from './history'
import { ledgerId, people, rates } from './fixtures.test-support'
import { inventoryHistoryMonths, parseInventoryHistory } from './validation'
import { INVENTORY_ASSET_CLASSES, INVENTORY_CHANNELS } from './types'
import type { InventoryHistory, InventoryHistoryGroup } from './types'

const group: InventoryHistoryGroup = {
  personId: people[0].id, assetClass: 'INVESTMENT', currency: 'USD', channelType: 'BROKER',
  total: '0.02', values: ['0.01', '0.01'], count: 2, confirmed: 1, carried: 1, unvalued: 0,
}
const selection = {
  personId: people[0].id, assetClasses: INVENTORY_ASSET_CLASSES, currency: 'CNY' as const,
  original: false, channels: INVENTORY_CHANNELS,
}
function history(): InventoryHistory {
  return {
    ledgerId, month: '2026-09', groupBy: 'CHANNEL',
    points: inventoryHistoryMonths('2026-09').map((month) => ({
      month, participants: month >= '2026-07' ? [people[0].id] : [],
      groups: month === '2026-08' ? [structuredClone(group)] : [],
    })),
  }
}

describe('monthly snapshot history', () => {
  it('requires an explicit channel breakdown and allows distinct channels without duplicate aggregate keys', () => {
    const data = history()
    const legacy = { ...data }
    Reflect.deleteProperty(legacy, 'groupBy')
    expect(() => parseInventoryHistory(legacy, ledgerId, data.month)).toThrow()
    data.points[10].groups.push({ ...group, channelType: 'BANK' })
    expect(parseInventoryHistory(data, ledgerId, data.month)).toEqual(data)
    data.points[10].groups.push({ ...group, channelType: 'BANK' })
    expect(() => parseInventoryHistory(data, ledgerId, data.month)).toThrow()
    const invalid = history()
    Reflect.deleteProperty(invalid.points[10].groups[0], 'channelType')
    expect(() => parseInventoryHistory(invalid, ledgerId, data.month)).toThrow()
  })

  it('filters channels before FX requirements and combines each type across people, classes and currencies', () => {
    const data = history()
    data.points[10].participants.push(people[1].id)
    data.points[10].groups.push(
      { ...group, channelType: 'BANK', currency: 'CNY', values: ['1.00'], total: '1.00', count: 1, confirmed: 1, carried: 0 },
      { ...group, channelType: 'BANK', personId: people[1].id, assetClass: 'WEALTH', values: ['1.00'], total: '1.00', count: 1, confirmed: 1, carried: 0 },
    )
    const scope = { ...selection, personId: 'ALL' }
    const full = assetTrendPoints(data, scope, new Map([['2026-08', rates]]))[10]
    expect(full.value).toBe(304n)
    expect(full.channels.map((channel) => [channel.channelType, channel.value])).toEqual([['BANK', 300n], ['BROKER', 4n]])
    expect(assetTrendStacks(full).map((channel) => [channel.bottom, channel.top])).toEqual([[0n, 300n], [300n, 304n]])
    expect(historyRateMonths(data, { ...selection, channels: ['BANK'] })).toEqual([])
    expect(assetTrendPoints(data, { ...selection, channels: ['BANK'] }, new Map())[10].value).toBe(100n)
    expect(historyChannelTypes(data, { ...selection, channels: [] })).toEqual(['BANK', 'BROKER'])
    expect(assetTrendPoints(data, { ...selection, channels: [] }, new Map())[10].value).toBeNull()
  })

  it('preserves signed lending values, exact per-entry rounding, and diverging channel stacks', () => {
    const data = history()
    data.points[10].groups = [
      { ...group, channelType: 'BANK', assetClass: 'LENDING', total: '-0.02', values: ['-0.01', '-0.01'] },
      { ...group, channelType: 'WECHAT', total: '0.01', values: ['0.01'], count: 1, confirmed: 1, carried: 0 },
    ]
    expect(parseInventoryHistory(data, ledgerId, data.month)).toEqual(data)
    const quote = { ...rates, rates: { CNY: '1', HKD: '1.1683', USD: '0.14901' } }
    const point = assetTrendPoints(data, selection, new Map([['2026-08', quote]]))[10]
    expect(point.value).toBe(-7n)
    expect(assetTrendStacks(point).map((channel) => [channel.channelType, channel.bottom, channel.top])).toEqual([
      ['WECHAT', 0n, 7n], ['BANK', -14n, 0n],
    ])
    data.points[10].groups[0].assetClass = 'DEPOSIT'
    expect(() => parseInventoryHistory(data, ledgerId, data.month)).toThrow()
  })

  it('keeps negative and positive offsets separate even when the net total is zero', () => {
    const data = history()
    data.points[10].groups = [
      { ...group, currency: 'CNY', values: ['100.00'], total: '100.00', count: 1, confirmed: 1, carried: 0 },
      { ...group, channelType: 'BANK', assetClass: 'LENDING', currency: 'CNY', values: ['-100.00'], total: '-100.00', count: 1, confirmed: 1, carried: 0 },
    ]
    const point = assetTrendPoints(data, selection, new Map())[10]
    expect(point.value).toBe(0n)
    expect(assetTrendStacks(point).map((channel) => [channel.bottom, channel.top])).toEqual([[-10000n, 0n], [0n, 10000n]])
    const hidden = assetTrendPoints(data, { ...selection, channels: ['BANK'] }, new Map())[10]
    expect(hidden.value).toBe(-10000n)
    expect(assetTrendStacks(hidden)).toHaveLength(1)
  })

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

  it('compares calendar months including year boundaries with exact signed differences', () => {
    expect(assetTrendComparisonMonth('2026-01', 'MOM')).toBe('2025-12')
    expect(assetTrendComparisonMonth('2026-01', 'YOY')).toBe('2025-01')
    expect(assetTrendComparisonMonth('1900-01', 'MOM')).toBeNull()
    expect(assetTrendComparisonMonth('1900-12', 'YOY')).toBeNull()
    expect(assetTrendComparisonMonth('1901-01', 'YOY')).toBe('1900-01')
    const point = assetTrendPoints(history(), { ...selection, currency: 'USD', original: true }, new Map())[10]
    expect(assetTrendDifference({ ...point, value: -19999999999999998n }, { ...point, value: 1n }).value).toBe(-19999999999999999n)
    expect(assetTrendDifference(point, { ...point, value: 0n }).value).toBe(2n)
    expect(assetTrendDifference(point, undefined).value).toBeNull()
    expect(assetTrendDifference(point, { ...point, hasData: false }).value).toBeNull()
    expect(assetTrendDifference(point, { ...point, unvalued: 1 }).value).toBeNull()
    expect(assetTrendDifference(point, { ...point, needsRate: true }).value).toBeNull()
  })
})
