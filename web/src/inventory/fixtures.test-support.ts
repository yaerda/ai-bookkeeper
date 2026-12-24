import type { InsurancePlan, InventoryEntry, InventoryFxRates, InventoryPerson, InventorySnapshot, StockQuote } from './types'

export const ledgerId = '11111111-1111-4111-8111-111111111111'
export const userId = '22222222-2222-4222-8222-222222222222'
export const profileId = '33333333-3333-4333-8333-333333333333'
export const entryId = '44444444-4444-4444-8444-444444444444'
export const grantToken = 'A'.repeat(43)
export const people: InventoryPerson[] = [
  { id: `user:${userId}`, kind: 'USER', name: 'current@example.test', active: true, version: null },
  { id: `profile:${profileId}`, kind: 'PROFILE', name: '家人', active: true, version: 1 },
]
export const insurance: InsurancePlan = {
  premiumStartYear: 2020, premiumYears: 3, premiumMonth: 6, annualPremium: '1000.00',
  benefitStartYear: 2023, benefitYears: 2, benefitMonth: 12, annualBenefit: '100.00',
}
export const rates: InventoryFxRates = {
  base: 'CNY', source: 'ECB via Frankfurter', requestedDate: '2026-09-06', date: '2026-09-04',
  rates: { CNY: '1', HKD: '2', USD: '0.5' },
}
export const stockQuote: StockQuote = {
  market: 'US', symbol: 'MSFT', month: '2026-09', currency: 'USD', unitPrice: '5.005',
  quotedAt: '2026-09-04T20:00:00Z', fetchedAt: '2026-09-06T08:00:00Z',
  source: 'Synthetic quote fixture', name: '示例证券', kind: 'LATEST',
  delayMinutes: null, timeZone: 'America/New_York',
}
export function entry(overrides: Partial<InventoryEntry> = {}): InventoryEntry {
  return {
    id: entryId, month: '2026-09', sourceMonth: '2026-09', carried: false, revision: 1,
    updatedAt: '2026-09-06T00:00:00Z', personId: people[0].id, name: '微信零钱', note: null,
    channelType: 'WECHAT', channelName: '微信钱包', assetClass: 'DEPOSIT', lendingDirection: null, currency: 'CNY',
    balance: '100.00', insurance: null, position: null, ...overrides,
  }
}
export function snapshot(overrides: Partial<InventorySnapshot> = {}): InventorySnapshot {
  return { ledgerId, month: '2026-09', currentPersonId: people[0].id, role: 'OWNER', people, entries: [entry()], ...overrides }
}
