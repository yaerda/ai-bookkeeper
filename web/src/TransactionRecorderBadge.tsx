import type { Transaction } from './types'
import { transactionRecordedByLabel, transactionRecordedBySummary } from './transactionRecordedBy'

export function TransactionRecorderBadge({ transaction }: {
  transaction: Pick<Transaction, 'recordedByUserId' | 'recordedByDisplayName' | 'recordedByEmail'>
}) {
  const label = transactionRecordedBySummary(transaction, true)
  const known = transactionRecordedByLabel(transaction) !== null
  return <span className={`transaction-recorder${known ? '' : ' unknown'}`}
    title={known ? `原始录入人：${label}` : '历史记录缺少可靠的原始录入人信息，不推测为账本所有者'}>
    <span className="transaction-recorder-mark" aria-hidden="true">{known ? '●' : '○'}</span>
    <span>录入人：{label}</span>
  </span>
}
