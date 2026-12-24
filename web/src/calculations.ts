import type { Transaction } from './types'
import { compareTransactionChronology } from './dates'

export interface CategorySummary {
  name: string
  amount: number
  percentage: number
}

export interface MonthlyTrendPoint {
  month: string
  label: string
  income: number
  expense: number
  balance: number
}

export interface TransactionDateGroup {
  dateKey: string
  timestamp: number
  expense: number
  hasExpense: boolean
  transactions: Transaction[]
}

export function filterTransactionsByMonth(transactions: Transaction[], month: string): Transaction[] {
  const [year, monthNumber] = month.split('-').map(Number)
  if (!year || !monthNumber) return []
  return transactions.filter((item) => {
    const date = new Date(item.date)
    return item.deletedAt == null && date.getFullYear() === year && date.getMonth() === monthNumber - 1
  })
}

export function calculateMonthSummary(transactions: Transaction[]) {
  let income = 0
  let expense = 0
  const categories = new Map<string, number>()
  const incomeCategories = new Map<string, number>()
  for (const item of transactions) {
    if (item.deletedAt != null) continue
    const name = item.categoryName || '未分类'
    if (item.type === 'INCOME') {
      income += item.amount
      incomeCategories.set(name, (incomeCategories.get(name) ?? 0) + item.amount)
    }
    else {
      expense += item.amount
      categories.set(name, (categories.get(name) ?? 0) + item.amount)
    }
  }
  const categoryList = (values: Map<string, number>, total: number): CategorySummary[] => [...values.entries()]
    .map(([name, amount]) => ({ name, amount, percentage: total ? amount / total * 100 : 0 }))
    .sort((a, b) => b.amount - a.amount)
  return {
    income, expense, balance: income - expense, count: transactions.length,
    categories: categoryList(categories, expense), incomeCategories: categoryList(incomeCategories, income),
  }
}

export function calculateMonthlyTotals(transactions: Transaction[]) {
  const income: Record<string, number> = {}
  const expense: Record<string, number> = {}
  for (const item of transactions) {
    if (item.deletedAt != null) continue
    const date = new Date(item.date)
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
    const totals = item.type === 'INCOME' ? income : expense
    totals[key] = (totals[key] ?? 0) + item.amount
  }
  return { income, expense }
}

export function calculateMonthlyExpenses(transactions: Transaction[]): Record<string, number> {
  return calculateMonthlyTotals(transactions).expense
}

export function calculateMonthlyTrend(
  transactions: Transaction[],
  selectedMonth: string,
  count = 12,
  latestMonth = selectedMonth,
): MonthlyTrendPoint[] {
  const endMonth = selectedMonth > latestMonth ? selectedMonth : latestMonth
  const [year, monthNumber] = endMonth.split('-').map(Number)
  const [selectedYear, selectedMonthNumber] = selectedMonth.split('-').map(Number)
  if (!year || !monthNumber || !selectedYear || !selectedMonthNumber || count < 1) return []
  const monthCount = Math.max(count, (year - selectedYear) * 12 + monthNumber - selectedMonthNumber + 1)
  const points = Array.from({ length: monthCount }, (_, index) => {
    const date = new Date(year, monthNumber - monthCount + index, 1)
    return {
      month: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`,
      label: `${date.getMonth() + 1}月`,
      income: 0,
      expense: 0,
      balance: 0,
    }
  })
  const byMonth = new Map(points.map((point) => [point.month, point]))
  for (const item of transactions) {
    if (item.deletedAt != null) continue
    const date = new Date(item.date)
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
    const point = byMonth.get(key)
    if (!point) continue
    if (item.type === 'INCOME') point.income += item.amount
    else point.expense += item.amount
    point.balance = point.income - point.expense
  }
  return points
}

export function calculateTrendScrollLeft(pointX: number, viewportWidth: number, contentWidth: number) {
  return Math.max(0, Math.min(contentWidth - viewportWidth, pointX - viewportWidth / 2))
}

export function formatCompactAmount(amount: number): string {
  if (amount <= 0) return ''
  const compact = (value: number) => Number(value.toPrecision(2)).toString()
  if (amount >= 10_000) return `${compact(amount / 10_000)}w`
  if (amount >= 100) return `${compact(amount / 1_000)}k`
  return compact(amount)
}

export function groupTransactionsByDate(transactions: Transaction[]) {
  const sorted = [...transactions].sort(compareTransactionChronology)
  const groups = new Map<string, TransactionDateGroup>()
  for (const item of sorted) {
    const date = new Date(item.date)
    const key = `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`
    const group = groups.get(key) ?? { dateKey: key, timestamp: item.date, expense: 0, hasExpense: false, transactions: [] }
    group.transactions.push(item)
    if (item.type === 'EXPENSE') {
      group.expense += item.amount
      group.hasExpense = true
    }
    groups.set(key, group)
  }
  return [...groups.values()]
}

export function transactionGroupWindow(groups: readonly TransactionDateGroup[], limit: number): TransactionDateGroup[] {
  if (!Number.isSafeInteger(limit) || limit < 0) throw new Error('账单显示数量无效')
  const result: TransactionDateGroup[] = []
  let remaining = limit
  for (const group of groups) {
    if (!remaining) break
    result.push({ ...group, transactions: group.transactions.slice(0, remaining) })
    remaining -= result[result.length - 1].transactions.length
  }
  return result
}
