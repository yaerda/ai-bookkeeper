import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { calculateMonthSummary, groupTransactionsByDate, transactionGroupWindow } from './calculations'
import { TransactionList } from './TransactionList'
import { MASKED_AMOUNT, PresentationContext } from './presentationMode'
import type { Transaction } from './types'

const rows: Transaction[] = Array.from({ length: 100 }, (_, index) => ({
  syncId: `fixture-${index}`, serverVersion: index + 1, amount: 1, type: 'EXPENSE', categoryId: null,
  categoryName: '其他', categoryIcon: null, categoryColor: null, merchantName: `商户${index}`, note: null, originalInput: null,
  date: new Date(2026, 9, 17, 12).getTime() + index, createdAt: index + 1, updatedAt: index + 1,
  source: 'MANUAL', status: 'CONFIRMED', aiConfidence: null, deletedAt: null,
}))
const props = { scopeKey: 'ledger:2026-10', loading: false, editable: true, sensitiveVisible: false, showRecordedBy: false, projects: [], onEdit: () => {} }

describe('progressive homepage bills', () => {
  it('starts with 40 rows while keeping complete day and month totals', () => {
    const groups = groupTransactionsByDate(rows)
    const html = renderToStaticMarkup(<TransactionList {...props} groups={groups} />)
    expect(html.match(/data-transaction-id=/g)).toHaveLength(40)
    expect(html).toContain('商户99')
    expect(html).not.toContain('商户0</strong>')
    expect(html).toContain('支出 ¥100.00')
    expect(html).toContain('已显示 40 / 100 笔')
    expect(html).toContain('继续显示账单')
    expect(calculateMonthSummary(rows).expense).toBe(100)
  })

  it('slices across date groups without recalculating a partial-day total or mutating records', () => {
    const groups = groupTransactionsByDate([...rows.slice(0, 45), ...rows.slice(45).map((row) => ({ ...row, date: row.date - 86400000 }))])
    const before = structuredClone(groups)
    const window = transactionGroupWindow(groups, 50)
    expect(window.map((group) => group.transactions.length)).toEqual([45, 5])
    expect(window.map((group) => group.expense)).toEqual([45, 55])
    expect(groups).toEqual(before)
    expect(transactionGroupWindow(groups, 0)).toEqual([])
    expect(() => transactionGroupWindow(groups, -1)).toThrow()
  })

  it('keeps income masked and presentation-mode rows non-editable', () => {
    const groups = groupTransactionsByDate(rows.map((row) => ({ ...row, type: 'INCOME' })))
    const html = renderToStaticMarkup(<TransactionList {...props} groups={groups} />)
    expect(html).toContain(MASKED_AMOUNT)
    expect(html).not.toContain('¥1.00')
    expect(html).toContain('disabled=""')
    const masked = renderToStaticMarkup(<PresentationContext.Provider value={{ enabled: true, warning: '', cycle: 1, toggle: () => {} }}>
      <TransactionList {...props} groups={groupTransactionsByDate(rows)} />
    </PresentationContext.Provider>)
    expect(masked).not.toContain('100.00')
    expect(masked).toContain('disabled=""')
  })

  it('shows a local bill loading placeholder rather than a false empty result', () => {
    const html = renderToStaticMarkup(<TransactionList {...props} loading groups={[]} />)
    expect(html).toContain('正在加载账单')
    expect(html).not.toContain('这个月还没有记录')
    expect(html).not.toContain('¥0')
    const empty = renderToStaticMarkup(<TransactionList {...props} groups={[]} />)
    expect(empty).toContain('这个月还没有记录')
    expect(empty).not.toContain('继续显示账单')
  })
})
