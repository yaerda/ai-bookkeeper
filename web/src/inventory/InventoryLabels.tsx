import { assetClassLabels, currencyLabels } from './calculations'
import type { InventoryGroup } from './calculations'
import { formatInventoryMoney, formatInventoryOverview } from './money'
import { INVENTORY_CURRENCIES } from './types'
import type { InventoryAssetClass, InventoryCurrency, InventoryDisplayCurrency, InventoryPerson } from './types'
import { presentationValue, usePresentationMode } from '../presentationMode'
import { avatarInitial } from '../avatar'

export function InventoryAssetTag({ assetClass }: { assetClass: InventoryAssetClass }) {
  return <span className="inventory-asset-tag" data-asset-class={assetClass}>{assetClassLabels[assetClass]}</span>
}

export function InventoryMemberBadge({ person, current, tone, nameOnly = false }: {
  person: InventoryPerson
  current: boolean
  tone: number
  nameOnly?: boolean
}) {
  const note = [current && '本人', person.kind === 'PROFILE' && '盘点专用', !person.active && '历史成员'].filter(Boolean).join(' · ')
  return <span className={`inventory-member-badge${nameOnly ? ' name-only' : ''}`} data-member-tone={tone} data-person-id={person.id} title={nameOnly && note ? note : undefined}>
    {!nameOnly && <span className="inventory-member-avatar" aria-hidden="true">{avatarInitial(person.name)}</span>}
    <span className="inventory-member-identity"><strong>{person.name}</strong>{!nameOnly && note && <small>{note}</small>}</span>
  </span>
}

export function InventoryEntryNote({ note }: { note: string | null }) {
  const { enabled: presenting } = usePresentationMode()
  return note && !presenting ? <p className="inventory-note inventory-entry-note">{note}</p> : null
}

export function InventorySummaryCells({ group, columns }: { group: InventoryGroup; columns: readonly InventoryCurrency[] }) {
  const { enabled: presenting } = usePresentationMode()
  return <>{columns.map((currency) => <td key={currency}
    title={group.unvalued === group.count ? undefined : presentationValue(formatInventoryMoney(group.totals[currency] ?? 0n, currency), presenting)}>
    {group.unvalued === group.count ? '—' : presentationValue(formatInventoryOverview(group.totals[currency] ?? 0n, currency), presenting)}
  </td>)}<td>{group.count}{group.unvalued ? `（${group.unvalued} 项未估值）` : ''}</td></>
}

export function InventoryGroupAmounts({ group, display, label, inline = false }: {
  group: InventoryGroup
  display: InventoryDisplayCurrency
  label?: string
  inline?: boolean
}) {
  const { enabled: presenting } = usePresentationMode()
  const currencies = display === 'ORIGINAL' ? INVENTORY_CURRENCIES : [display]
  const amounts = group.count === group.unvalued ? <strong>待填写估值</strong> : currencies.map((currency) => {
    const amount = group.totals[currency]
    return amount === undefined ? null : <strong key={currency} title={presentationValue(formatInventoryMoney(amount, currency), presenting)}>{presentationValue(formatInventoryOverview(amount, currency), presenting)}</strong>
  })
  if (inline) return <span className="inventory-inline-amounts">{label && <span>{label}</span>}{amounts}</span>
  return <div className="inventory-group-amounts">
    <span>{label ?? (display === 'ORIGINAL' ? '原币估值合计' : `折合${currencyLabels[display]}`)}</span>
    <div>{amounts}</div>
  </div>
}
