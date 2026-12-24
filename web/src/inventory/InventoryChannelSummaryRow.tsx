import { useState } from 'react'
import type { ReactNode } from 'react'
import { InventorySummaryCells } from './InventoryLabels'
import type { InventoryChannelDifferences, InventoryChannelTypeGroup } from './presentation'
import type { InventoryCurrency } from './types'
import { presentationValue, usePresentationMode } from '../presentationMode'
import { formatInventoryMoney, formatInventoryOverview } from './money'

export function InventoryChannelDifferenceCells({ groupKey, columns, differences, comparisonReason = '正在读取上月盘点…' }: {
  groupKey: string
  columns: readonly InventoryCurrency[]
  differences?: InventoryChannelDifferences
  comparisonReason?: string
}) {
  const { enabled: presenting } = usePresentationMode()
  return <>{columns.map((currency) => {
    const difference = differences?.get(groupKey)?.[currency]
    const value = difference?.value
    const reason = comparisonReason || difference?.reason || '暂无可比盘点'
    const signed = (format: typeof formatInventoryMoney) => value === null || value === undefined ? '—'
      : presentationValue(`${value > 0n ? '+' : ''}${format(value, currency)}`, presenting)
    return <td key={currency} className="inventory-summary-difference"
      title={value === null || value === undefined ? reason : signed(formatInventoryMoney)}>
      {signed(formatInventoryOverview)}
    </td>
  })}</>
}

export function InventoryChannelSummaryGroup({ group, columns, disabled, onSelect, differences, comparisonReason }: {
  group: InventoryChannelTypeGroup
  columns: readonly InventoryCurrency[]
  disabled: boolean
  onSelect: (key: string) => void
  differences?: InventoryChannelDifferences
  comparisonReason?: string
}) {
  const [expanded, setExpanded] = useState(false)
  return <tbody className="inventory-channel-summary-group" data-channel-type={group.channelType}>
    <tr className="inventory-summary-row inventory-summary-type" aria-disabled={disabled}
      onClick={disabled ? undefined : () => setExpanded((value) => !value)}>
      <th scope="rowgroup"><button type="button" className="inventory-summary-jump inventory-summary-toggle"
        disabled={disabled} aria-expanded={expanded} aria-label={`${expanded ? '收起' : '展开'}${group.label}具体渠道`}>
        <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="m6 3 5 5-5 5" /></svg>
        <span>{group.label}</span><small>{group.channels.length} 个渠道</small>
      </button></th>
      <InventorySummaryCells group={group} columns={columns} />
      <InventoryChannelDifferenceCells groupKey={group.key} columns={columns} differences={differences} comparisonReason={comparisonReason} />
    </tr>
    {expanded && group.channels.map((channel) => <InventoryChannelSummaryRow key={channel.key} groupKey={channel.key}
      label={channel.label} disabled={disabled} onSelect={() => onSelect(channel.key)}>
      <InventorySummaryCells group={channel} columns={columns} />
      <InventoryChannelDifferenceCells groupKey={channel.key} columns={columns} differences={differences} comparisonReason={comparisonReason} />
    </InventoryChannelSummaryRow>)}
  </tbody>
}

export function InventoryChannelSummaryRow({ groupKey, label, disabled, onSelect, children }: {
  groupKey: string
  label: string
  disabled: boolean
  onSelect: () => void
  children: ReactNode
}) {
  return <tr data-group-key={groupKey} className="inventory-summary-row" aria-disabled={disabled}
    onClick={disabled ? undefined : onSelect}>
    <th scope="row"><button type="button" className="inventory-summary-jump" disabled={disabled}
      aria-label={`查看${label}明细`}>{label}</button></th>
    {children}
  </tr>
}
