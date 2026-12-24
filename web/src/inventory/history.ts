import { convertInventoryMinor, signedInventoryMinorUnits } from './money'
import { adjacentInventoryMonth } from './presentation'
import { INVENTORY_CHANNELS } from './types'
import type {
  InventoryAssetClass, InventoryChannel, InventoryCurrency, InventoryFxRates, InventoryHistory,
  InventoryHistoryGroup, InventoryHistoryPoint,
} from './types'

export interface HistorySelection {
  personId: string
  assetClasses: readonly InventoryAssetClass[]
  currency: InventoryCurrency
  original: boolean
  channels: readonly InventoryChannel[]
}

export interface AssetTrendAmount {
  value: bigint | null
  count: number
  confirmed: number
  carried: number
  unvalued: number
  needsRate: boolean
}

export interface AssetTrendPoint extends AssetTrendAmount {
  month: string
  hasData: boolean
  channels: (AssetTrendAmount & { channelType: InventoryChannel })[]
}

export type AssetTrendComparison = 'MOM' | 'YOY'
export interface InventoryTrendOptions {
  channels: InventoryChannel[]
  comparisons: AssetTrendComparison[]
}

function matchesScope(group: InventoryHistoryGroup, selection: Omit<HistorySelection, 'channels'>) {
  return (selection.personId === 'ALL' || group.personId === selection.personId)
    && selection.assetClasses.includes(group.assetClass)
    && (!selection.original || group.currency === selection.currency)
}

function selectedGroups(point: InventoryHistoryPoint, selection: HistorySelection) {
  return point.groups.filter((group) => matchesScope(group, selection) && selection.channels.includes(group.channelType))
}

export function historyChannelTypes(history: InventoryHistory, selection: HistorySelection) {
  const channels = new Set(history.points.flatMap((point) =>
    point.groups.filter((group) => matchesScope(group, selection)).map((group) => group.channelType)))
  return INVENTORY_CHANNELS.filter((channel) => channels.has(channel))
}

export function historyRateMonths(history: InventoryHistory, selection: HistorySelection) {
  if (selection.original) return []
  return history.points.filter((point) => selectedGroups(point, selection).some((group) =>
    group.currency !== selection.currency && group.values.some((value) => signedInventoryMinorUnits(value) !== 0n)
  )).map((point) => point.month)
}

export function assetTrendPoints(
  history: InventoryHistory,
  selection: HistorySelection,
  rates: ReadonlyMap<string, InventoryFxRates>,
): AssetTrendPoint[] {
  return history.points.map((point) => {
    const groups = selectedGroups(point, selection)
    const channels = INVENTORY_CHANNELS.flatMap((channelType) => {
      const items = groups.filter((group) => group.channelType === channelType)
      if (!items.length) return []
      const count = items.reduce((sum, group) => sum + group.count, 0)
      const unvalued = items.reduce((sum, group) => sum + group.unvalued, 0)
      const needsRate = !selection.original && !rates.has(point.month) && items.some((group) =>
        group.currency !== selection.currency && group.values.some((value) => signedInventoryMinorUnits(value) !== 0n))
      const value = needsRate || count === unvalued ? null : items.reduce((sum, group) =>
        sum + group.values.reduce((total, value) => total + convertInventoryMinor(
          signedInventoryMinorUnits(value), group.currency, selection.currency, rates.get(point.month) ?? null,
        ), 0n), 0n)
      return [{
        channelType, value, count, unvalued, needsRate,
        confirmed: items.reduce((sum, group) => sum + group.confirmed, 0),
        carried: items.reduce((sum, group) => sum + group.carried, 0),
      }]
    })
    const count = channels.reduce((sum, channel) => sum + channel.count, 0)
    const unvalued = channels.reduce((sum, channel) => sum + channel.unvalued, 0)
    const hasData = selection.assetClasses.length > 0 &&
      (selection.personId === 'ALL' ? point.participants.length > 0 : point.participants.includes(selection.personId))
    const needsRate = channels.some((channel) => channel.needsRate)
    const value = !hasData || !selection.channels.length || needsRate || (count > 0 && count === unvalued)
      ? null : channels.reduce((sum, channel) => sum + (channel.value ?? 0n), 0n)
    return {
      month: point.month, value, hasData, count, unvalued, needsRate, channels,
      confirmed: channels.reduce((sum, channel) => sum + channel.confirmed, 0),
      carried: channels.reduce((sum, channel) => sum + channel.carried, 0),
    }
  })
}

export function assetTrendStacks(point: AssetTrendPoint) {
  let positive = 0n
  let negative = 0n
  return point.value === null ? [] : point.channels.flatMap((channel) => {
    if (channel.value === null || channel.value === 0n) return []
    if (channel.value > 0n) {
      const bottom = positive
      positive += channel.value
      return [{ ...channel, value: channel.value, bottom, top: positive }]
    }
    const top = negative
    negative += channel.value
    return [{ ...channel, value: channel.value, bottom: negative, top }]
  })
}

export function assetTrendComparisonMonth(month: string, comparison: AssetTrendComparison) {
  let previous: string | null = month
  for (let index = 0; index < (comparison === 'YOY' ? 12 : 1) && previous; index++) {
    previous = adjacentInventoryMonth(previous, -1)
  }
  return previous
}

export function assetTrendDifference(point: AssetTrendPoint, previous: AssetTrendPoint | undefined) {
  if (!point.hasData || !previous?.hasData) return { value: null, reason: '暂无可比盘点' }
  if (point.needsRate || previous.needsRate) return { value: null, reason: '缺少参考汇率' }
  if (point.unvalued || previous.unvalued || point.value === null || previous.value === null) {
    return { value: null, reason: '估值不完整或未选择渠道' }
  }
  return { value: point.value - previous.value, reason: '' }
}

export function assetTrendCoordinate(value: bigint, maximum: bigint, top: number, bottom: number) {
  if (maximum === 0n) return bottom
  return bottom - Number(value * 1_000_000n / maximum) / 1_000_000 * (bottom - top)
}
