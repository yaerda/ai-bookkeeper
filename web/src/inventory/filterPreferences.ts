import { INVENTORY_ASSET_CLASSES, INVENTORY_CURRENCIES } from './types'
import type { InventoryAssetClass, InventoryCurrency, InventoryDisplayCurrency, InventoryGrouping } from './types'
import { isInventoryPersonId } from './validation'

export interface InventoryFilters {
  selectedPerson: string
  assetFilters: InventoryAssetClass[]
  displayCurrency: InventoryDisplayCurrency
  grouping: InventoryGrouping
  historyCurrency: InventoryCurrency
}

const groupings: readonly InventoryGrouping[] = ['PERSON', 'CHANNEL', 'ASSET_CLASS']
const invalidWarning = '上次盘点筛选无效，已使用默认筛选；月份仍为当前月。'
const storageWarning = '浏览器无法保存盘点筛选，本次设置仅在当前页面有效。'

export function defaultInventoryFilters(): InventoryFilters {
  return { selectedPerson: 'CURRENT', assetFilters: [...INVENTORY_ASSET_CLASSES], displayCurrency: 'CNY', grouping: 'CHANNEL', historyCurrency: 'CNY' }
}

export function inventoryFiltersKey(accountId: string, ledgerId: string) {
  if (!accountId.trim() || !ledgerId.trim()) throw new Error('盘点筛选需要明确账号和账本')
  return `ai-bookkeeper:inventory-filters:v1:${encodeURIComponent(accountId)}:${encodeURIComponent(ledgerId)}`
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function parseInventoryFilters(value: unknown): InventoryFilters | null {
  if (!record(value) || (value.version !== undefined && value.version !== 2)) return null
  const selectedPerson = value.selectedPerson
  const assets = value.assetFilters
  const grouping = groupings.find((item) => item === value.grouping)
  const displayCurrency = value.displayCurrency === 'ORIGINAL' ? 'ORIGINAL' : INVENTORY_CURRENCIES.find((item) => item === value.displayCurrency)
  const historyCurrency = INVENTORY_CURRENCIES.find((item) => item === value.historyCurrency)
  if ((selectedPerson !== 'CURRENT' && selectedPerson !== 'ALL' && !isInventoryPersonId(selectedPerson)) ||
    !Array.isArray(assets) || !assets.every((value) => INVENTORY_ASSET_CLASSES.some((item) => item === value)) ||
    !grouping || !displayCurrency || !historyCurrency) return null
  return { selectedPerson, assetFilters: INVENTORY_ASSET_CLASSES.filter((item) => assets.includes(item)), grouping, displayCurrency, historyCurrency }
}

export function readInventoryFilters(accountId: string, ledgerId: string, storage?: Pick<Storage, 'getItem'>) {
  const key = inventoryFiltersKey(accountId, ledgerId)
  if (!storage && typeof window === 'undefined') return { filters: defaultInventoryFilters(), warning: '' }
  try {
    const stored = (storage ?? window.localStorage).getItem(key)
    if (stored === null) return { filters: defaultInventoryFilters(), warning: '' }
    const saved: unknown = JSON.parse(stored)
    const filters = parseInventoryFilters(saved)
    if (filters && record(saved) && saved.version === undefined && filters.assetFilters.length === 3 &&
      ['DEPOSIT', 'WEALTH', 'INVESTMENT'].every((assetClass) => filters.assetFilters.some((value) => value === assetClass))) {
      filters.assetFilters = [...INVENTORY_ASSET_CLASSES]
    }
    return filters ? { filters, warning: '' } : { filters: defaultInventoryFilters(), warning: invalidWarning }
  } catch (reason) {
    if (!(reason instanceof DOMException) && !(reason instanceof SyntaxError)) throw reason
    return { filters: defaultInventoryFilters(), warning: reason instanceof SyntaxError ? invalidWarning : storageWarning }
  }
}

export function writeInventoryFilters(accountId: string, ledgerId: string, filters: InventoryFilters, storage?: Pick<Storage, 'setItem'>) {
  const key = inventoryFiltersKey(accountId, ledgerId)
  const value = parseInventoryFilters(filters)
  if (!value) return '盘点筛选值无效，本次未保存。'
  try {
    (storage ?? window.localStorage).setItem(key, JSON.stringify({ ...value, version: 2 }))
    return ''
  } catch (reason) {
    if (!(reason instanceof DOMException)) throw reason
    return storageWarning
  }
}
