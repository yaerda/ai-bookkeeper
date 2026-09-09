import { assetClassLabels, currencyLabels } from './calculations'
import type { InventoryGroup } from './calculations'
import { formatInventoryMoney, formatInventoryOverview } from './money'
import { INVENTORY_CURRENCIES } from './types'
import type { InventoryAssetClass, InventoryDisplayCurrency, InventoryPerson } from './types'
import { presentationValue, usePresentationMode } from '../presentationMode'

export function InventoryAssetTag({ assetClass }: { assetClass: InventoryAssetClass }) {
  return <span className="inventory-asset-tag" data-asset-class={assetClass}>{assetClassLabels[assetClass]}</span>
}

export function InventoryMemberBadge({ person, current, tone }: {
  person: InventoryPerson
  current: boolean
  tone: number
}) {
  const note = [current && '本人', person.kind === 'PROFILE' && '盘点专用', !person.active && '历史成员'].filter(Boolean).join(' · ')
  return <span className="inventory-member-badge" data-member-tone={tone} data-person-id={person.id}>
    <span className="inventory-member-avatar" aria-hidden="true">{Array.from(person.name)[0]?.toUpperCase() || '?'}</span>
    <span className="inventory-member-identity"><strong>{person.name}</strong>{note && <small>{note}</small>}</span>
  </span>
}

export function InventoryGroupAmounts({ group, display }: { group: InventoryGroup; display: InventoryDisplayCurrency }) {
  const { enabled: presenting } = usePresentationMode()
  const currencies = display === 'ORIGINAL' ? INVENTORY_CURRENCIES : [display]
  return <div className="inventory-group-amounts">
    <span>{display === 'ORIGINAL' ? '原币估值合计' : `折合${currencyLabels[display]}`}</span>
    <div>{group.count === group.unvalued ? <strong>待填写估值</strong> : currencies.map((currency) => {
      const amount = group.totals[currency]
      return amount === undefined ? null : <strong key={currency} title={presentationValue(formatInventoryMoney(amount, currency), presenting)}>{presentationValue(formatInventoryOverview(amount, currency), presenting)}</strong>
    })}</div>
  </div>
}
