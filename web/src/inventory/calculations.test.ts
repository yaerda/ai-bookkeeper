import { describe, expect, it } from 'vitest'
import { insuranceCashflows, inventoryGroups, isInventoryMonth } from './calculations'
import { entry, insurance, people, rates } from './fixtures.test-support'

describe('monthly inventory calculations', () => {
  it('counts annual insurance plans only after the configured payment month and stops at the term', () => {
    expect(insuranceCashflows(insurance, '2020-05').plannedPremiumTotal).toBe(0n)
    expect(insuranceCashflows(insurance, '2020-06').plannedPremiumTotal).toBe(100000n)
    expect(insuranceCashflows(insurance, '2022-05').plannedPremiumTotal).toBe(200000n)
    expect(insuranceCashflows(insurance, '2022-06').plannedPremiumTotal).toBe(300000n)
    expect(insuranceCashflows(insurance, '2030-01').plannedPremiumTotal).toBe(300000n)
    expect(insuranceCashflows(insurance, '2023-11').projectedBenefitTotal).toBe(0n)
    expect(insuranceCashflows(insurance, '2023-12').benefitPlannedThisMonth).toBe(10000n)
    expect(insuranceCashflows(insurance, '2025-12').projectedBenefitTotal).toBe(20000n)
    expect(insuranceCashflows(insurance, '2025-12').benefitPlannedThisMonth).toBe(0n)
  })

  it('supports ongoing plans and deliberately unspecified benefit plans', () => {
    expect(insuranceCashflows({ ...insurance, premiumYears: null }, '2025-06').plannedPremiumTotal).toBe(600000n)
    expect(insuranceCashflows({ ...insurance, benefitStartYear: null, annualBenefit: null }, '2030-12').projectedBenefitTotal).toBe(0n)
  })

  it('never adds expected insurance benefits or premiums to asset value', () => {
    const entries = [
      entry({ channelType: 'INSURANCE', assetClass: 'INVESTMENT', balance: null, insurance }),
      entry({ id: 'other', channelType: 'INSURANCE', assetClass: 'INVESTMENT', balance: '500.00', insurance }),
    ]
    const groups = inventoryGroups(entries, people, 'ASSET_CLASS', 'CNY', null)
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({ totals: { CNY: 50000n }, count: 2, unvalued: 1 })
  })

  it('keeps original currencies separate instead of adding unlike monetary units', () => {
    const groups = inventoryGroups([
      entry({ balance: '0.10' }), entry({ balance: '0.20' }), entry({ currency: 'USD', balance: '100.00' }),
    ], people, 'PERSON', 'ORIGINAL', null)
    expect(groups[0].totals).toEqual({ CNY: 30n, USD: 10000n })
  })

  it('supports person, channel and asset class grouping with consistent converted totals', () => {
    const entries = [
      entry({ balance: '100.00' }),
      entry({ id: 'other', personId: people[1].id, channelType: 'BROKER', channelName: 'ESPP', assetClass: 'INVESTMENT', currency: 'USD', balance: '100.00' }),
    ]
    for (const mode of ['PERSON', 'CHANNEL', 'ASSET_CLASS'] as const) {
      const groups = inventoryGroups(entries, people, mode, 'CNY', rates)
      expect(groups).toHaveLength(2)
      expect(groups.reduce((sum, group) => sum + (group.totals.CNY ?? 0n), 0n)).toBe(30000n)
    }
  })

  it('validates supported calendar months', () => {
    expect(isInventoryMonth('2026-09')).toBe(true)
    for (const month of ['2026-00', '2026-13', '2026-9', '1899-12', '2201-01']) expect(isInventoryMonth(month)).toBe(false)
  })
})
