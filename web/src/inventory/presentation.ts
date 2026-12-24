import { localDateValue } from '../dates'
import { channelLabels, inventoryChannelKey, inventoryGroups, isInventoryMonth, summarizeInventoryGroups } from './calculations'
import type { InventoryGroup } from './calculations'
import { convertInventoryMinor, inventoryBalanceMinor } from './money'
import { INVENTORY_ASSET_CLASSES, INVENTORY_CHANNELS, INVENTORY_CURRENCIES } from './types'
import type {
  InventoryAssetClass, InventoryChannel, InventoryCurrency, InventoryDisplayCurrency, InventoryEntry, InventoryFxRates, InventoryPerson,
} from './types'

const labels = new Intl.Collator('zh-CN', { numeric: true })

function compareAmounts(left: InventoryGroup['totals'], right: InventoryGroup['totals'], display: InventoryDisplayCurrency) {
  const currencies = display === 'ORIGINAL' ? INVENTORY_CURRENCIES : [display]
  for (const currency of currencies) {
    const a = left[currency]
    const b = right[currency]
    if (a === undefined && b === undefined) continue
    if (a === undefined) return 1
    if (b === undefined) return -1
    if (a !== b) return a > b ? -1 : 1
  }
  return 0
}

export function sortInventoryGroups<T extends InventoryGroup>(groups: readonly T[], display: InventoryDisplayCurrency) {
  return [...groups].sort((a, b) => compareAmounts(a.totals, b.totals, display)
    || labels.compare(a.label, b.label) || a.key.localeCompare(b.key))
}

export interface InventoryChannelTypeGroup extends InventoryGroup {
  channelType: InventoryChannel
  channels: InventoryGroup[]
}

export interface InventoryChannelDifference {
  value: bigint | null
  reason: string
}
export type InventoryChannelDifferences = ReadonlyMap<string, Partial<Record<InventoryCurrency, InventoryChannelDifference>>>

export function inventoryChannelDifferences(
  entries: readonly InventoryEntry[], previous: readonly InventoryEntry[],
  display: InventoryDisplayCurrency, rates: InventoryFxRates | null, previousRates: InventoryFxRates | null,
): InventoryChannelDifferences {
  const collect = (items: readonly InventoryEntry[]) => {
    const groups = new Map<string, InventoryEntry[]>()
    for (const entry of items) {
      for (const key of [entry.channelType, inventoryChannelKey(entry)]) {
        const group = groups.get(key) ?? []
        group.push(entry)
        groups.set(key, group)
      }
    }
    return groups
  }
  const current = collect(entries)
  const baseline = collect(previous)
  return new Map([...new Set([...current.keys(), ...baseline.keys()])].map((key) => {
    const differences: Partial<Record<InventoryCurrency, InventoryChannelDifference>> = {}
    for (const currency of display === 'ORIGINAL' ? INVENTORY_CURRENCIES : [display]) {
      const selected = (items: InventoryEntry[]) => display === 'ORIGINAL' ? items.filter((entry) => entry.currency === currency) : items
      const now = selected(current.get(key) ?? [])
      const before = selected(baseline.get(key) ?? [])
      const needsRate = (items: InventoryEntry[], fx: InventoryFxRates | null) => !fx && items.some((entry) =>
        entry.balance !== null && inventoryBalanceMinor(entry.balance, entry.lendingDirection) !== 0n && entry.currency !== currency)
      let reason = ''
      if (!now.length && !before.length) reason = '该币种暂无估值'
      else if ([...now, ...before].some((entry) => entry.balance === null)) reason = '估值不完整'
      else if (needsRate(now, rates) || needsRate(before, previousRates)) reason = '缺少参考汇率'
      const total = (items: InventoryEntry[], fx: InventoryFxRates | null) =>
        summarizeInventoryGroups(inventoryGroups(items, [], 'CHANNEL', currency, fx)).totals[currency] ?? 0n
      differences[currency] = { value: reason ? null : total(now, rates) - total(before, previousRates), reason }
    }
    return [key, differences]
  }))
}

export function inventoryChannelTypeGroups(groups: readonly InventoryGroup[], display: InventoryDisplayCurrency): InventoryChannelTypeGroup[] {
  return sortInventoryGroups(INVENTORY_CHANNELS.flatMap((channelType) => {
    const prefix = `${channelType}:`
    const channels = groups.filter((group) => group.key.startsWith(prefix))
      .map((group) => ({ ...group, label: group.key.slice(prefix.length) }))
    if (!channels.length) return []
    return [{
      ...summarizeInventoryGroups(channels), key: channelType, channelType, label: channelLabels[channelType],
      channels: sortInventoryGroups(channels, display),
    }]
  }), display)
}

export interface InventoryAssetSection {
  assetClass: InventoryAssetClass
  summary: InventoryGroup
  channels: { summary: InventoryGroup; entries: InventoryEntry[] }[]
}

export function inventoryAssetSections(
  entries: readonly InventoryEntry[],
  people: readonly InventoryPerson[],
  display: InventoryDisplayCurrency,
  rates: InventoryFxRates | null,
): InventoryAssetSection[] {
  const sections: InventoryAssetSection[] = []
  for (const assetClass of INVENTORY_ASSET_CLASSES) {
    const items = entries.filter((entry) => entry.assetClass === assetClass)
    const summary = inventoryGroups(items, people, 'ASSET_CLASS', display, rates)[0]
    if (!summary) continue
    const channels = new Map<string, { entry: InventoryEntry; amounts: InventoryGroup['totals'] }[]>()
    for (const entry of items) {
      const currency = display === 'ORIGINAL' ? entry.currency : display
      const amounts: InventoryGroup['totals'] = entry.balance === null ? {} : {
        [currency]: convertInventoryMinor(inventoryBalanceMinor(entry.balance, entry.lendingDirection), entry.currency, currency, rates),
      }
      const key = inventoryChannelKey(entry)
      const channel = channels.get(key) ?? []
      channel.push({ entry, amounts })
      channels.set(key, channel)
    }
    sections.push({
      assetClass, summary,
      channels: sortInventoryGroups(inventoryGroups(items, people, 'CHANNEL', display, rates), display).map((group) => ({
        summary: group,
        entries: (channels.get(group.key) ?? []).sort((a, b) =>
          compareAmounts(a.amounts, b.amounts, display)
          || labels.compare(a.entry.name, b.entry.name)
          || a.entry.personId.localeCompare(b.entry.personId)
          || a.entry.id.localeCompare(b.entry.id)
        ).map((item) => item.entry),
      })),
    })
  }
  return sections
}

export function currentInventoryMonth(date = new Date()) {
  return localDateValue(date).slice(0, 7)
}

export function adjacentInventoryMonth(month: string, direction: -1 | 1): string | null {
  if (!isInventoryMonth(month)) throw new Error('请选择有效的盘点月份')
  const [year, number] = month.split('-').map(Number)
  const next = currentInventoryMonth(new Date(year, number - 1 + direction, 1))
  return isInventoryMonth(next) ? next : null
}

export function inventoryMemberTones(people: readonly InventoryPerson[]) {
  const tones = new Map<string, number>()
  const used = new Set<number>()
  for (const { id } of [...people].sort((a, b) => a.id.localeCompare(b.id))) {
    let hash = 2166136261
    for (const character of id) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619) >>> 0
    const preferred = hash % 6
    let tone = preferred
    for (let offset = 0; offset < 6; offset++) {
      tone = (preferred + offset) % 6
      if (!used.has(tone)) break
    }
    tones.set(id, tone)
    used.add(tone)
  }
  return tones
}
