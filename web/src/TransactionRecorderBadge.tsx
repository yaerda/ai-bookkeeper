import type { Transaction } from './types'
import { transactionRecordedByLabel } from './transactionRecordedBy'

export function TransactionRecorderBadge({ transaction }: {
  transaction: Pick<Transaction, 'recordedByUserId' | 'recordedByDisplayName' | 'recordedByEmail'>
}) {
  const label = transactionRecordedByLabel(transaction)
  if (!label) return null
  return <span className="transaction-recorder" title={`原始录入人：${label}`}>
    <span className="transaction-recorder-mark" aria-hidden="true">●</span>
    <span>录入人：{label}</span>
  </span>
}
