import { compareTransactionChronology } from './dates'
import type { Transaction } from './types'

export interface TransactionSort {
  field: 'date' | 'amount'
  direction: 'asc' | 'desc'
}

export function sortTransactions(transactions: readonly Transaction[], { field, direction }: TransactionSort): Transaction[] {
  return [...transactions].sort((left, right) => {
    if (field === 'amount') {
      const difference = direction === 'asc' ? left.amount - right.amount : right.amount - left.amount
      return difference || compareTransactionChronology(left, right)
    }
    return direction === 'asc'
      ? compareTransactionChronology(right, left)
      : compareTransactionChronology(left, right)
  })
}
