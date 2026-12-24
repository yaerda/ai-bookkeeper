import { describe, expect, it } from 'vitest'
import { defaultInventoryFilters, inventoryFiltersKey, readInventoryFilters, writeInventoryFilters } from './filterPreferences'
import { people } from './fixtures.test-support'

function storage() {
  const values = new Map<string, string>()
  return { values, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) } }
}

describe('inventory filter preferences', () => {
  it('extends a legacy all-class selection to lending without overriding new or partial exclusions', () => {
    const store = storage()
    const key = inventoryFiltersKey('a', 'b')
    const oldAll = { ...defaultInventoryFilters(), assetFilters: ['DEPOSIT', 'WEALTH', 'INVESTMENT'] as const }
    store.setItem(key, JSON.stringify(oldAll))
    expect(readInventoryFilters('a', 'b', store).filters.assetFilters).toEqual(['DEPOSIT', 'WEALTH', 'INVESTMENT', 'LENDING'])
    writeInventoryFilters('a', 'b', { ...oldAll, assetFilters: [...oldAll.assetFilters] }, store)
    expect(readInventoryFilters('a', 'b', store).filters.assetFilters).toEqual(oldAll.assetFilters)
    store.setItem(key, JSON.stringify({ ...oldAll, assetFilters: ['DEPOSIT'] }))
    expect(readInventoryFilters('a', 'b', store).filters.assetFilters).toEqual(['DEPOSIT'])
    store.setItem(key, JSON.stringify({ ...oldAll, assetFilters: [] }))
    expect(readInventoryFilters('a', 'b', store).filters.assetFilters).toEqual([])
  })

  it('restores every non-month filter and preserves an explicitly empty asset selection', () => {
    const store = storage()
    const filters = { ...defaultInventoryFilters(), selectedPerson: people[1].id, assetFilters: [], grouping: 'PERSON' as const, displayCurrency: 'ORIGINAL' as const, historyCurrency: 'USD' as const }
    expect(writeInventoryFilters('account-a', 'ledger-a', filters, store)).toBe('')
    expect(readInventoryFilters('account-a', 'ledger-a', store)).toEqual({ filters, warning: '' })
  })

  it('isolates accounts and ledgers and never stores month, amounts or grants', () => {
    const store = storage()
    const values = Object.assign(defaultInventoryFilters(), { selectedPerson: 'ALL', month: '2020-01', balance: '999.00', grant: 'not-a-real-grant' })
    writeInventoryFilters('account-a', 'ledger-a', values, store)
    expect(readInventoryFilters('account-b', 'ledger-a', store).filters).toEqual(defaultInventoryFilters())
    expect(readInventoryFilters('account-a', 'ledger-b', store).filters).toEqual(defaultInventoryFilters())
    const saved = JSON.parse(store.getItem(inventoryFiltersKey('account-a', 'ledger-a'))!)
    expect(saved).not.toHaveProperty('month')
    expect(saved).not.toHaveProperty('balance')
    expect(saved).not.toHaveProperty('grant')
  })

  it('reports malformed or outdated preferences instead of silently applying invalid filters', () => {
    const store = storage()
    const key = inventoryFiltersKey('a', 'b')
    for (const value of ['{broken', JSON.stringify({ ...defaultInventoryFilters(), displayCurrency: 'INVALID' }), JSON.stringify({ ...defaultInventoryFilters(), selectedPerson: 'someone-else' })]) {
      store.setItem(key, value)
      const result = readInventoryFilters('a', 'b', store)
      expect(result.warning).not.toBe('')
      expect(result.filters).toEqual(defaultInventoryFilters())
    }
  })

  it('keeps unavailable storage errors explicit', () => {
    const error = new DOMException('unavailable', 'SecurityError')
    expect(readInventoryFilters('a', 'b', { getItem: () => { throw error } }).warning).toContain('无法保存')
    expect(writeInventoryFilters('a', 'b', defaultInventoryFilters(), { setItem: () => { throw error } })).toContain('当前页面')
  })
})
