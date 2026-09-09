import type { Transaction } from './types'

function nonBlank(value: string | null | undefined) {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

export function transactionRecordedByLabel(
  transaction: Pick<Transaction, 'recordedByDisplayName' | 'recordedByEmail' | 'recordedByUserId'>,
) {
  return nonBlank(transaction.recordedByDisplayName)
    ?? nonBlank(transaction.recordedByEmail)
    ?? (nonBlank(transaction.recordedByUserId) ? '成员信息未提供' : null)
}

export function transactionRecordedBySummary(
  transaction: Pick<Transaction, 'recordedByDisplayName' | 'recordedByEmail' | 'recordedByUserId'>,
  showUnknown: boolean,
) {
  return transactionRecordedByLabel(transaction) ?? (showUnknown ? '未记录' : null)
}
