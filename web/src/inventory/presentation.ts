import { localDateValue } from '../dates'
import { inventoryChannelKey, inventoryGroups, isInventoryMonth } from './calculations'
import type { InventoryGroup } from './calculations'
import { convertInventoryMinor, inventoryMinorUnits } from './money'
import { INVENTORY_ASSET_CLASSES, INVENTORY_CURRENCIES } from './types'
import type {
  InventoryAssetClass, InventoryDisplayCurrency, InventoryEntry, InventoryFxRates, InventoryPerson,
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

export function sortInventoryGroups(groups: readonly InventoryGroup[], display: InventoryDisplayCurrency) {
  return [...groups].sort((a, b) => compareAmounts(a.totals, b.totals, display)
    || labels.compare(a.label, b.label) || a.key.localeCompare(b.key))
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
        [currency]: convertInventoryMinor(inventoryMinorUnits(entry.balance), entry.currency, currency, rates),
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
