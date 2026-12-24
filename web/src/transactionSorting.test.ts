import { describe, expect, it } from 'vitest'
import { sortTransactions } from './transactionSorting'
import type { Transaction } from './types'

function transaction(syncId: string, date: number, amount: number, createdAt = date): Transaction {
  return {
    syncId, date, amount, createdAt, updatedAt: createdAt, serverVersion: 1,
    type: 'EXPENSE', categoryId: 1, categoryName: null, categoryIcon: null, categoryColor: null,
    merchantName: null, note: null, originalInput: null, source: 'MANUAL',
    status: 'CONFIRMED', aiConfidence: null, deletedAt: null,
  }
}

const transactions = [
  transaction('old-large', 100, 120),
  transaction('recent-small', 300, 9.5),
  transaction('recent-large', 200, 120),
  transaction('zero', 400, 0),
]

describe('category transaction sorting', () => {
  it.each([
    ['desc', ['zero', 'recent-small', 'recent-large', 'old-large']],
    ['asc', ['old-large', 'recent-large', 'recent-small', 'zero']],
  ] as const)('orders dates %s using transaction time', (direction, expected) => {
    expect(sortTransactions(transactions, { field: 'date', direction }).map((item) => item.syncId)).toEqual(expected)
  })

  it.each([
    ['desc', ['recent-large', 'old-large', 'recent-small', 'zero']],
    ['asc', ['zero', 'recent-small', 'recent-large', 'old-large']],
  ] as const)('orders amounts %s numerically and keeps newer equal amounts first', (direction, expected) => {
    expect(sortTransactions(transactions, { field: 'amount', direction }).map((item) => item.syncId)).toEqual(expected)
  })

  it('uses creation time and IDs for deterministic ties in both sort fields', () => {
    const tied = [
      transaction('a', 100, 10, 1),
      transaction('b', 100, 10, 2),
      transaction('c', 100, 10, 2),
    ]
    for (const field of ['date', 'amount'] as const) {
      expect(sortTransactions(tied, { field, direction: 'desc' }).map((item) => item.syncId)).toEqual(['c', 'b', 'a'])
    }
    expect(sortTransactions(tied, { field: 'date', direction: 'asc' }).map((item) => item.syncId)).toEqual(['a', 'b', 'c'])
    expect(sortTransactions(tied, { field: 'amount', direction: 'asc' }).map((item) => item.syncId)).toEqual(['c', 'b', 'a'])
  })

  it('does not mutate the source array or transactions for either income or expense', () => {
    for (const type of ['EXPENSE', 'INCOME'] as const) {
      const source = Object.freeze(transactions.map((item) => Object.freeze({ ...item, type })))
      for (const field of ['date', 'amount'] as const) {
        for (const direction of ['asc', 'desc'] as const) {
          const sorted = sortTransactions(source, { field, direction })
          expect(sorted).not.toBe(source)
          expect(new Set(sorted)).toEqual(new Set(source))
          expect(source.map((item) => item.syncId)).toEqual(['old-large', 'recent-small', 'recent-large', 'zero'])
        }
      }
    }
  })

  it('handles an empty category and a single record', () => {
    expect(sortTransactions([], { field: 'date', direction: 'desc' })).toEqual([])
    expect(sortTransactions([transactions[0]], { field: 'amount', direction: 'asc' })).toEqual([transactions[0]])
  })
})
