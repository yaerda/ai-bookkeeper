import { describe, expect, it } from 'vitest'
import {
  calculateMonthlyExpenses,
  calculateMonthlyTotals,
  calculateMonthlyTrend,
  calculateMonthSummary,
  calculateTrendScrollLeft,
  filterTransactionsByMonth,
  formatCompactAmount,
  groupTransactionsByDate,
} from './calculations'
import type { Transaction } from './types'

function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    syncId: crypto.randomUUID(),
    serverVersion: 1,
    amount: 20,
    type: 'EXPENSE',
    categoryId: null,
    categoryName: '餐饮',
    categoryIcon: null,
    categoryColor: null,
    merchantName: null,
    note: null,
    originalInput: null,
    date: new Date(2026, 8, 4, 12).getTime(),
    createdAt: 1,
    updatedAt: 1,
    source: 'MANUAL',
    status: 'CONFIRMED',
    aiConfidence: null,
    deletedAt: null,
    ...overrides,
  }
}

describe('bookkeeping calculations', () => {
  it('filters by local calendar month and excludes deleted records', () => {
    const records = [
      transaction(),
      transaction({ date: new Date(2026, 7, 31).getTime() }),
      transaction({ deletedAt: Date.now() }),
    ]
    expect(filterTransactionsByMonth(records, '2026-09')).toHaveLength(1)
  })

  it('calculates income, expense, balance, and ordered category shares', () => {
    const summary = calculateMonthSummary([
      transaction({ amount: 30 }),
      transaction({ amount: 70, categoryName: '交通' }),
      transaction({ amount: 180, type: 'INCOME', categoryName: '工资' }),
    ])
    expect(summary).toMatchObject({ income: 180, expense: 100, balance: 80, count: 3 })
    expect(summary.categories[0]).toMatchObject({ name: '交通', amount: 70, percentage: 70 })
    expect(summary.incomeCategories).toEqual([{ name: '工资', amount: 180, percentage: 100 }])
  })

  it('separates same-named income categories from expenses and ignores deleted records', () => {
    const summary = calculateMonthSummary([
      transaction({ categoryName: '其他', amount: 40 }),
      transaction({ categoryName: '其他', amount: 30, type: 'INCOME' }),
      transaction({ categoryName: '红包', amount: 70, type: 'INCOME' }),
      transaction({ categoryName: '红包', amount: 900, type: 'INCOME', deletedAt: 1 }),
    ])
    expect(summary.categories).toEqual([{ name: '其他', amount: 40, percentage: 100 }])
    expect(summary.incomeCategories).toEqual([
      { name: '红包', amount: 70, percentage: 70 },
      { name: '其他', amount: 30, percentage: 30 },
    ])
  })

  it('builds independent income and expense month totals from the same ledger scope', () => {
    expect(calculateMonthlyTotals([
      transaction({ amount: 30 }),
      transaction({ amount: 80, type: 'INCOME' }),
      transaction({ amount: 40, type: 'INCOME', date: new Date(2026, 9, 4).getTime() }),
      transaction({ amount: 900, type: 'INCOME', deletedAt: 1 }),
    ])).toEqual({ income: { '2026-09': 80, '2026-10': 40 }, expense: { '2026-09': 30 } })
  })

  it('groups newest dates first and totals daily expenses', () => {
    const groups = groupTransactionsByDate([
      transaction({ amount: 12 }),
      transaction({ amount: 8 }),
      transaction({ date: new Date(2026, 8, 5).getTime(), type: 'INCOME' }),
    ])
    expect(groups[0].dateKey).toBe('2026-9-5')
    expect(groups[0]).toMatchObject({ expense: 0, hasExpense: false })
    expect(groups[1]).toMatchObject({ expense: 20, hasExpense: true })
  })

  it('distinguishes a real zero-valued expense from an income-only day', () => {
    const groups = groupTransactionsByDate([
      transaction({ amount: 0 }),
      transaction({ type: 'INCOME' }),
    ])
    expect(groups[0]).toMatchObject({ expense: 0, hasExpense: true })
  })

  it('does not show daily expense totals for income with only deleted expenses', () => {
    const visible = filterTransactionsByMonth([
      transaction({ type: 'INCOME' }),
      transaction({ deletedAt: 1 }),
    ], '2026-09')
    expect(groupTransactionsByDate(visible)[0]).toMatchObject({ expense: 0, hasExpense: false })
  })

  it('does not move an edited older entry ahead of a newer entry with the same timestamp', () => {
    const groups = groupTransactionsByDate([
      transaction({ syncId: 'older', createdAt: 10, updatedAt: 1000 }),
      transaction({ syncId: 'newer', createdAt: 20, updatedAt: 20 }),
    ])
    expect(groups[0].transactions.map((item) => item.syncId)).toEqual(['newer', 'older'])
  })

  it('totals expenses by month and formats compact amounts', () => {
    const expenses = calculateMonthlyExpenses([
      transaction({ amount: 300 }),
      transaction({ amount: 23_000, date: new Date(2026, 9, 4).getTime() }),
      transaction({ amount: 10_000, type: 'INCOME' }),
    ])
    expect(expenses).toEqual({ '2026-09': 300, '2026-10': 23_000 })
    expect(formatCompactAmount(expenses['2026-09'])).toBe('0.3k')
    expect(formatCompactAmount(expenses['2026-10'])).toBe('2.3w')
    expect(formatCompactAmount(86)).toBe('86')
    expect(formatCompactAmount(0)).toBe('')
  })

  it('builds an income, expense, and balance trend ending in the selected month', () => {
    const trend = calculateMonthlyTrend([
      transaction({ amount: 300 }),
      transaction({ amount: 500, type: 'INCOME' }),
      transaction({ amount: 90, date: new Date(2026, 7, 4).getTime() }),
    ], '2026-09', 3)
    expect(trend.map((point) => point.month)).toEqual(['2026-07', '2026-08', '2026-09'])
    expect(trend[1]).toMatchObject({ income: 0, expense: 90, balance: -90 })
    expect(trend[2]).toMatchObject({ income: 500, expense: 300, balance: 200 })
  })

  it('keeps the timeline through the current month when a historical month is selected', () => {
    const trend = calculateMonthlyTrend([
      transaction({ amount: 20, date: new Date(2026, 1, 4).getTime() }),
      transaction({ amount: 55 }),
      transaction({ amount: 80, type: 'INCOME' }),
      transaction({ amount: 999, type: 'INCOME', deletedAt: 1 }),
    ], '2026-02', 12, '2026-09')
    expect(trend).toHaveLength(12)
    expect(trend[0].month).toBe('2025-10')
    expect(trend.find((point) => point.month === '2026-02')?.expense).toBe(20)
    expect(trend.at(-1)).toMatchObject({ month: '2026-09', income: 80, expense: 55, balance: 25 })
  })

  it('extends the timeline backwards for an older selection without losing the latest month', () => {
    const trend = calculateMonthlyTrend([], '2024-02', 12, '2026-09')
    expect(trend).toHaveLength(32)
    expect(trend[0].month).toBe('2024-02')
    expect(trend.at(-1)?.month).toBe('2026-09')
    expect(new Set(trend.map((point) => point.month)).size).toBe(32)
  })

  it('keeps a future selection reachable without truncating it to the current month', () => {
    const trend = calculateMonthlyTrend([], '2026-11', 12, '2026-09')
    expect(trend).toHaveLength(12)
    expect(trend.some((point) => point.month === '2026-09')).toBe(true)
    expect(trend.at(-1)?.month).toBe('2026-11')
  })

  it('centers a selected historical month while retaining room to scroll towards newer months', () => {
    const left = calculateTrendScrollLeft(28 + 4 * 76, 300, 12 * 76 + 28)
    expect(left).toBe(182)
    expect(left + 150).toBe(28 + 4 * 76)
    expect(left).toBeLessThan(12 * 76 + 28 - 300)
  })

  it.each([
    [28, 300, 940, 0],
    [864, 300, 940, 640],
    [332, 1200, 940, 0],
  ])('clamps the focused month position %s to the available scroll range', (pointX, viewportWidth, contentWidth, expected) => {
    expect(calculateTrendScrollLeft(pointX, viewportWidth, contentWidth)).toBe(expected)
  })
})
