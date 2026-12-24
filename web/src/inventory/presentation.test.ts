import { describe, expect, it } from 'vitest'
import { inventoryGroups } from './calculations'
import { entry, insurance, people, rates } from './fixtures.test-support'
import {
  adjacentInventoryMonth, currentInventoryMonth, inventoryAssetSections, inventoryChannelDifferences, inventoryChannelTypeGroups,
  inventoryMemberTones, sortInventoryGroups,
} from './presentation'

describe('inventory presentation ordering', () => {
  it('compares exact type and channel totals, including new, removed and signed lending balances', () => {
    const differences = inventoryChannelDifferences([
      entry({ channelType: 'BANK', channelName: '甲', balance: '99999999999999.99' }),
      entry({ channelType: 'BANK', channelName: '新增', balance: '10.00' }),
      entry({ channelType: 'BANK', channelName: '拆借', balance: '30.00', assetClass: 'LENDING', lendingDirection: 'BORROWED' }),
    ], [
      entry({ channelType: 'BANK', channelName: '甲', balance: '99999999999999.98' }),
      entry({ channelType: 'BANK', channelName: '移除', balance: '5.00' }),
      entry({ channelType: 'BANK', channelName: '拆借', balance: '20.00', assetClass: 'LENDING', lendingDirection: 'BORROWED' }),
    ], 'CNY', null, null)
    expect(differences.get('BANK')?.CNY).toEqual({ value: -499n, reason: '' })
    expect(differences.get('BANK:甲')?.CNY?.value).toBe(1n)
    expect(differences.get('BANK:新增')?.CNY?.value).toBe(1000n)
    expect(differences.get('BANK:移除')?.CNY?.value).toBe(-500n)
    expect(differences.get('BANK:拆借')?.CNY?.value).toBe(-1000n)
  })

  it('compares original currencies independently and only blocks incomplete currencies and their type total', () => {
    const differences = inventoryChannelDifferences([
      entry({ balance: '10.00' }), entry({ currency: 'USD', balance: '15.00' }),
      entry({ channelName: '未估值', currency: 'HKD', balance: null }),
    ], [entry({ balance: '12.00' }), entry({ currency: 'USD', balance: '5.00' })], 'ORIGINAL', null, null)
    expect(differences.get('WECHAT')?.CNY?.value).toBe(-200n)
    expect(differences.get('WECHAT')?.USD?.value).toBe(1000n)
    expect(differences.get('WECHAT')?.HKD).toEqual({ value: null, reason: '估值不完整' })
    expect(differences.get('WECHAT:微信钱包')?.HKD).toEqual({ value: null, reason: '该币种暂无估值' })
  })

  it('uses each month exchange rates with per-entry rounding and leaves same-currency channels comparable on rate failure', () => {
    const current = [entry({ currency: 'USD', balance: '10.01' }), entry({ channelName: '人民币', balance: '20.00' })]
    const previous = [entry({ currency: 'USD', balance: '10.01' }), entry({ channelName: '人民币', balance: '15.00' })]
    const previousRates = { ...rates, rates: { ...rates.rates, USD: '1' } }
    const differences = inventoryChannelDifferences(current, previous, 'CNY', rates, previousRates)
    expect(differences.get('WECHAT:微信钱包')?.CNY?.value).toBe(1001n)
    expect(differences.get('WECHAT')?.CNY?.value).toBe(1501n)
    const unavailable = inventoryChannelDifferences(current, previous, 'CNY', rates, null)
    expect(unavailable.get('WECHAT')?.CNY).toEqual({ value: null, reason: '缺少参考汇率' })
    expect(unavailable.get('WECHAT:人民币')?.CNY?.value).toBe(500n)
  })

  it('does not compare partial valuations as zero and handles zero foreign balances without rates', () => {
    expect(inventoryChannelDifferences([entry()], [entry({ balance: null })], 'CNY', null, null)
      .get('WECHAT:微信钱包')?.CNY).toEqual({ value: null, reason: '估值不完整' })
    expect(inventoryChannelDifferences([entry({ currency: 'USD', balance: '0.00' })],
      [entry({ currency: 'USD', balance: '0.00' })], 'CNY', null, null)
      .get('WECHAT')?.CNY).toEqual({ value: 0n, reason: '' })
  })

  it('sorts signed lending net totals and entries descending, leaving unknown values last', () => {
    const entries = [
      entry({ id: 'owed-large', assetClass: 'LENDING', lendingDirection: 'BORROWED', balance: '100.00' }),
      entry({ id: 'lent', assetClass: 'LENDING', lendingDirection: 'LENT', balance: '20.00' }),
      entry({ id: 'owed-small', assetClass: 'LENDING', lendingDirection: 'BORROWED', balance: '10.00' }),
      entry({ id: 'zero', assetClass: 'LENDING', lendingDirection: 'BORROWED', balance: '0.00' }),
      entry({ id: 'unknown', assetClass: 'LENDING', lendingDirection: 'LENT', balance: null }),
    ]
    const section = inventoryAssetSections(entries, people, 'CNY', null)[0]
    expect(section.assetClass).toBe('LENDING')
    expect(section.summary.totals).toEqual({ CNY: -9000n })
    expect(section.channels[0].entries.map((entry) => entry.id)).toEqual(['lent', 'zero', 'owed-small', 'owed-large', 'unknown'])
    const groups = inventoryGroups([...entries, entry({ channelType: 'BANK', channelName: '净正值', balance: '1.00' })],
      people, 'CHANNEL', 'CNY', null)
    expect(inventoryChannelTypeGroups(groups, 'CNY').map((group) => group.channelType)).toEqual(['BANK', 'WECHAT'])
  })

  it('groups channel summaries into exact, descending type totals and specific channels', () => {
    const groups = inventoryGroups([
      entry({ channelType: 'BANK', channelName: '银行甲', balance: '0.01' }),
      entry({ channelType: 'BANK', channelName: '银行甲', assetClass: 'WEALTH', currency: 'USD', balance: '0.01' }),
      entry({ channelType: 'BANK', channelName: '银行乙:特殊["名称"]', balance: '200.00' }),
      entry({ channelType: 'WECHAT', channelName: '银行甲', balance: '50.00' }),
      entry({ channelType: 'OTHER', channelName: '未估值', balance: null }),
    ], people, 'CHANNEL', 'CNY', rates)
    const before = structuredClone(groups)
    const types = inventoryChannelTypeGroups(groups, 'CNY')
    expect(types.map((group) => group.channelType)).toEqual(['BANK', 'WECHAT', 'OTHER'])
    expect(types[0]).toMatchObject({ count: 3, totals: { CNY: 20003n }, unvalued: 0 })
    expect(types[0].channels.map((group) => group.label)).toEqual(['银行乙:特殊["名称"]', '银行甲'])
    expect(types[0].channels[0].key).toBe('BANK:银行乙:特殊["名称"]')
    expect(types[2]).toMatchObject({ count: 1, unvalued: 1, totals: {} })
    expect(groups).toEqual(before)
    expect(inventoryChannelTypeGroups([], 'CNY')).toEqual([])
  })

  it('keeps each currency separate in both levels of original-currency channel statistics', () => {
    const groups = inventoryGroups([
      entry({ channelType: 'BANK', channelName: 'USD', currency: 'USD', balance: '500.00' }),
      entry({ channelType: 'BANK', channelName: 'CNY', balance: '1.00' }),
      entry({ channelType: 'BANK', channelName: 'HKD', currency: 'HKD', balance: '20.00' }),
    ], people, 'CHANNEL', 'ORIGINAL', null)
    const bank = inventoryChannelTypeGroups(groups, 'ORIGINAL')[0]
    expect(bank.totals).toEqual({ CNY: 100n, HKD: 2000n, USD: 50000n })
    expect(bank.channels.map((group) => group.label)).toEqual(['CNY', 'HKD', 'USD'])
  })

  it('sorts channel statistics by exact descending displayed amounts, including values above Number precision', () => {
    const groups = inventoryGroups([
      entry({ channelName: 'Lower', balance: '99999999999999.98' }),
      entry({ channelName: 'Higher', balance: '99999999999999.99' }),
      entry({ channelName: 'Unvalued', balance: null }),
      entry({ channelName: 'Zero', balance: '0.00' }),
    ], people, 'CHANNEL', 'CNY', null)
    const original = groups.map((group) => group.label)
    expect(sortInventoryGroups(groups, 'CNY').map((group) => group.key)).toEqual([
      'WECHAT:Higher', 'WECHAT:Lower', 'WECHAT:Zero', 'WECHAT:Unvalued',
    ])
    expect(groups.map((group) => group.label)).toEqual(original)
  })

  it('orders statistics by converted value rather than the raw foreign-currency number', () => {
    const groups = inventoryGroups([
      entry({ channelName: 'RMB', balance: '100.00' }),
      entry({ channelName: 'USD', currency: 'USD', balance: '60.00' }),
      entry({ channelName: 'HKD', currency: 'HKD', balance: '150.00' }),
    ], people, 'CHANNEL', 'CNY', rates)
    expect(sortInventoryGroups(groups, 'CNY').map((group) => group.key)).toEqual([
      'WECHAT:USD', 'WECHAT:RMB', 'WECHAT:HKD',
    ])
  })

  it('creates fixed asset-class sections with descending channels and descending entries inside each channel', () => {
    const items = [
      entry({ id: 'wealth', assetClass: 'WEALTH', channelName: 'Same channel', balance: '500.00' }),
      entry({ id: 'small', channelName: 'Bank', balance: '20.00' }),
      entry({ id: 'invest', assetClass: 'INVESTMENT', balance: '900.00' }),
      entry({ id: 'large', channelName: 'Bank', balance: '450.00', personId: people[1].id }),
      entry({ id: 'other', channelName: 'Same channel', balance: '100.00' }),
      entry({ id: 'unknown', channelName: 'Bank', balance: null }),
    ]
    const before = structuredClone(items)
    const sections = inventoryAssetSections(items, people, 'CNY', null)
    expect(sections.map((section) => section.assetClass)).toEqual(['DEPOSIT', 'WEALTH', 'INVESTMENT'])
    expect(sections[0].channels.map((channel) => channel.summary.key)).toEqual(['WECHAT:Bank', 'WECHAT:Same channel'])
    expect(sections[0].channels[0].entries.map((item) => item.id)).toEqual(['large', 'small', 'unknown'])
    expect(sections[0].summary).toMatchObject({ totals: { CNY: 57000n }, count: 4, unvalued: 1 })
    expect(sections[1].summary.totals).toEqual({ CNY: 50000n })
    expect(items).toEqual(before)
  })

  it('keeps original currencies in CNY, HKD, USD order and sorts only like units', () => {
    const items = [
      entry({ id: 'usd-small', currency: 'USD', balance: '5.00' }),
      entry({ id: 'unknown', balance: null }),
      entry({ id: 'hkd', currency: 'HKD', balance: '200.00' }),
      entry({ id: 'usd-big', currency: 'USD', balance: '100000.00' }),
      entry({ id: 'cny', balance: '1.00' }),
      entry({ id: 'cny-zero', balance: '0.00' }),
    ]
    const sections = inventoryAssetSections(items, people, 'ORIGINAL', null)
    expect(sections[0].channels[0].entries.map((item) => item.id)).toEqual([
      'cny', 'cny-zero', 'hkd', 'usd-big', 'usd-small', 'unknown',
    ])
    expect(sections[0].summary.totals).toEqual({ CNY: 100n, HKD: 20000n, USD: 10000500n })
  })

  it('uses converted amounts within a channel, keeps stable tie order, and never values an insurance plan', () => {
    const items = [
      entry({ id: 'b', name: 'Same', balance: '100.00' }),
      entry({ id: 'a', name: 'Same', balance: '100.00' }),
      entry({ id: 'foreign', balance: '60.00', currency: 'USD' }),
      entry({ id: 'policy', channelType: 'INSURANCE', assetClass: 'INVESTMENT', insurance, balance: null }),
    ]
    const sections = inventoryAssetSections(items, people, 'CNY', rates)
    expect(sections[0].channels[0].entries.map((item) => item.id)).toEqual(['foreign', 'a', 'b'])
    expect(sections[1].summary).toMatchObject({ totals: {}, unvalued: 1, count: 1 })
    expect(inventoryAssetSections([...items].reverse(), people, 'CNY', rates)).toEqual(sections)
    expect(() => inventoryAssetSections(items, people, 'CNY', null)).toThrow()
    expect(inventoryAssetSections([], people, 'CNY', null)).toEqual([])
  })

  it('allocates distinct household member tones independent of name or response order', () => {
    const members = [...people, ...Array.from({ length: 4 }, (_, index) => ({
      ...people[0], id: `member-${index}`, name: `Member ${index}`,
    }))]
    const tones = inventoryMemberTones(members)
    expect(new Set(tones.values()).size).toBe(6)
    expect(inventoryMemberTones([...members].reverse())).toEqual(tones)
    expect(inventoryMemberTones(members.map((person) => ({ ...person, name: 'Renamed' })))).toEqual(tones)
  })
})

describe('independent inventory calendar', () => {
  it('defaults to the local current month and moves across year boundaries', () => {
    expect(currentInventoryMonth(new Date(2026, 8, 1, 0, 1))).toBe('2026-09')
    expect(adjacentInventoryMonth('2026-01', -1)).toBe('2025-12')
    expect(adjacentInventoryMonth('2026-12', 1)).toBe('2027-01')
  })

  it('stays within the API calendar range and rejects invalid months', () => {
    expect(adjacentInventoryMonth('1900-01', -1)).toBeNull()
    expect(adjacentInventoryMonth('2200-12', 1)).toBeNull()
    expect(() => adjacentInventoryMonth('2026-13', 1)).toThrow()
  })
})
