import { describe, expect, it } from 'vitest'
import { entry, grantToken, insurance, ledgerId, rates, snapshot } from './fixtures.test-support'
import { parseInsurancePlan, parseInventoryDraft, parseInventoryEntry, parseInventoryRates, parseInventorySnapshot, parseInventoryUnlock } from './validation'

describe('inventory response boundaries', () => {
  it('requires a lending direction only for lending and keeps the stored balance nonnegative', () => {
    const borrowed = entry({ assetClass: 'LENDING', lendingDirection: 'BORROWED', balance: '123.45' })
    expect(parseInventoryEntry(borrowed, '2026-09')).toEqual(borrowed)
    expect(parseInventoryEntry({ ...borrowed, lendingDirection: 'LENT' }, '2026-09').balance).toBe('123.45')
    for (const input of [
      { ...borrowed, lendingDirection: null }, { ...borrowed, lendingDirection: undefined },
      { ...borrowed, lendingDirection: 'INVALID' }, { ...borrowed, balance: '-123.45' },
      { ...borrowed, assetClass: 'DEPOSIT' }, { ...borrowed, channelType: 'INSURANCE' },
    ]) expect(() => parseInventoryEntry(input, '2026-09')).toThrow()
    const legacy = { ...entry() }
    Reflect.deleteProperty(legacy, 'lendingDirection')
    expect(parseInventoryEntry(legacy, '2026-09').lendingDirection).toBeNull()
  })

  it('accepts a scoped snapshot and rejects wrong ledger, month, person and duplicate entries', () => {
    expect(parseInventorySnapshot(snapshot(), ledgerId, '2026-09')).toEqual(snapshot())
    for (const data of [
      snapshot({ ledgerId: 'another-ledger' }), snapshot({ month: '2026-08' }),
      snapshot({ entries: [entry({ personId: 'user:99999999-9999-4999-8999-999999999999' })] }),
      snapshot({ entries: [entry(), entry()] }),
    ]) expect(() => parseInventorySnapshot(data, ledgerId, '2026-09')).toThrow()
  })

  it('checks inheritance provenance and exact decimal strings', () => {
    expect(parseInventoryEntry(entry({ sourceMonth: '2026-08', carried: true }), '2026-09').carried).toBe(true)
    for (const data of [
      entry({ sourceMonth: '2026-10', carried: true }),
      entry({ sourceMonth: '2026-08', carried: false }),
      { ...entry(), balance: 100 },
      entry({ balance: '-1.00' }),
      { ...entry(), currency: 'EUR' },
    ]) expect(() => parseInventoryEntry(data, '2026-09')).toThrow()
  })

  it('accepts legacy snapshots without notes and validates notes on current and inherited entries', () => {
    const legacy = { ...entry() }
    Reflect.deleteProperty(legacy, 'note')
    expect(parseInventoryEntry(legacy, '2026-09').note).toBeNull()
    expect(parseInventoryEntry(entry({ note: ' 本月说明\n保留 🍊 ' }), '2026-09').note).toBe('本月说明\n保留 🍊')
    expect(parseInventoryEntry(entry({ sourceMonth: '2026-08', carried: true, note: '上月说明' }), '2026-09').note).toBe('上月说明')
    for (const note of [123, {}, 'a'.repeat(301), 'invalid\u0000note']) {
      expect(() => parseInventoryEntry({ ...entry(), note }, '2026-09')).toThrow()
    }
  })

  it('keeps cash value separate from a complete insurance schedule', () => {
    expect(parseInsurancePlan(insurance)).toEqual(insurance)
    expect(() => parseInsurancePlan({ ...insurance, annualBenefit: null })).toThrow()
    expect(() => parseInsurancePlan({ ...insurance, premiumMonth: 13 })).toThrow()
    expect(() => parseInsurancePlan({ ...insurance, annualPremium: '0' })).toThrow()
  })

  it('classifies insurance as investment even without a premium schedule', () => {
    const policy = entry({ channelType: 'INSURANCE', assetClass: 'INVESTMENT', insurance: null })
    expect(parseInventoryDraft(policy).insurance).toBeNull()
    expect(() => parseInventoryDraft({ ...policy, assetClass: 'DEPOSIT' })).toThrow()
    expect(() => parseInventoryDraft({ ...policy, assetClass: 'WEALTH' })).toThrow()
    expect(() => parseInventoryDraft({ ...policy, channelType: 'BANK', insurance })).toThrow()
  })

  it('does not accept absent, wrong-version, malformed or expired unlock grants', () => {
    const valid = { verified: true, version: 3, grant: { token: grantToken, expiresAt: new Date(Date.now() + 60000).toISOString() } }
    expect(parseInventoryUnlock(valid, 3).grant.token).toBe(grantToken)
    for (const value of [
      { verified: true, version: 3 },
      { ...valid, version: 2 },
      { ...valid, grant: { ...valid.grant, token: 'short' } },
      { ...valid, grant: { ...valid.grant, expiresAt: '2000-01-01T00:00:00Z' } },
    ]) expect(() => parseInventoryUnlock(value, 3)).toThrow()
  })

  it('validates dated three-currency reference quotes and refuses fabricated conversion', () => {
    expect(parseInventoryRates(rates, '2026-09')).toEqual(rates)
    for (const value of [
      { ...rates, base: 'USD' },
      { ...rates, date: '2026-09-07' },
      { ...rates, date: '2026-02-31' },
      { ...rates, rates: { ...rates.rates, USD: '0' } },
      { ...rates, rates: { CNY: '1', USD: '0.5' } },
      { ...rates, rates: { ...rates.rates, CNY: '2' } },
    ]) expect(() => parseInventoryRates(value, '2026-09')).toThrow()
  })
})
