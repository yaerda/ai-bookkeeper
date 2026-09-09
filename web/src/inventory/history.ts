import { convertInventoryMinor, inventoryMinorUnits } from './money'
import type {
  InventoryAssetClass, InventoryCurrency, InventoryFxRates, InventoryHistory, InventoryHistoryPoint,
} from './types'

export interface HistorySelection {
  personId: string
  assetClasses: readonly InventoryAssetClass[]
  currency: InventoryCurrency
  original: boolean
}

export interface AssetTrendPoint {
  month: string
  value: bigint | null
  hasData: boolean
  count: number
  confirmed: number
  carried: number
  unvalued: number
  needsRate: boolean
}

function selectedGroups(point: InventoryHistoryPoint, selection: HistorySelection) {
  return point.groups.filter((group) =>
    (selection.personId === 'ALL' || group.personId === selection.personId)
    && selection.assetClasses.includes(group.assetClass)
    && (!selection.original || group.currency === selection.currency))
}

export function historyRateMonths(history: InventoryHistory, selection: HistorySelection) {
  if (selection.original) return []
  return history.points.filter((point) => selectedGroups(point, selection).some((group) =>
    group.currency !== selection.currency && group.values.some((value) => inventoryMinorUnits(value) !== 0n)
  )).map((point) => point.month)
}

export function assetTrendPoints(
  history: InventoryHistory,
  selection: HistorySelection,
  rates: ReadonlyMap<string, InventoryFxRates>,
): AssetTrendPoint[] {
  const rateMonths = new Set(historyRateMonths(history, selection))
  return history.points.map((point) => {
    const groups = selectedGroups(point, selection)
    const count = groups.reduce((sum, group) => sum + group.count, 0)
    const unvalued = groups.reduce((sum, group) => sum + group.unvalued, 0)
    const hasData = selection.assetClasses.length > 0 &&
      (selection.personId === 'ALL' ? point.participants.length > 0 : point.participants.includes(selection.personId))
    const needsRate = rateMonths.has(point.month) && !rates.has(point.month)
    const value = !hasData || needsRate || (count > 0 && count === unvalued) ? null : groups.reduce((sum, group) =>
      sum + group.values.reduce((total, value) => total + convertInventoryMinor(
        inventoryMinorUnits(value), group.currency, selection.currency, rates.get(point.month) ?? null,
      ), 0n), 0n)
    return {
      month: point.month, value, hasData, count, unvalued, needsRate,
      confirmed: groups.reduce((sum, group) => sum + group.confirmed, 0),
      carried: groups.reduce((sum, group) => sum + group.carried, 0),
    }
  })
}

export function assetTrendCoordinate(value: bigint, maximum: bigint, top: number, bottom: number) {
  if (maximum === 0n) return bottom
  return bottom - Number(value * 1_000_000n / maximum) / 1_000_000 * (bottom - top)
}
