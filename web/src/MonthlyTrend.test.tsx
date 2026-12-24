import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MonthlyTrend } from './App'
import { MASKED_AMOUNT, PresentationContext } from './presentationMode'
import type { Transaction } from './types'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 8, 11))
})
afterEach(() => vi.useRealTimers())

const expense: Transaction = {
  syncId: 'expense', serverVersion: 1, amount: 90.25, type: 'EXPENSE',
  categoryId: 1, categoryName: null, categoryIcon: null, categoryColor: null,
  merchantName: null, note: null, originalInput: null, date: new Date(2026, 8, 1, 9).getTime(),
  createdAt: 1, updatedAt: 1, source: 'MANUAL', status: 'CONFIRMED', aiConfidence: null, deletedAt: null,
}
const transactions: Transaction[] = [expense, { ...expense, syncId: 'income', type: 'INCOME', amount: 654.32 }]

describe('monthly trend shared transaction type', () => {
  it.each([
    ['EXPENSE', 'expense', 'income', '支出', '90.25', '654.32'],
    ['INCOME', 'income', 'expense', '收入', '654.32', '90.25'],
  ] as const)('renders only the %s series selected by the parent', (type, selected, other, label, amount, hiddenAmount) => {
    const html = renderToStaticMarkup(<MonthlyTrend transactions={transactions} selectedMonth="2026-09"
      sensitiveVisible type={type} onTypeChange={() => {}} />)
    expect(html).toContain(`class="${selected} active" aria-pressed="true"`)
    expect(html).toContain(`class="${other}" aria-pressed="false"`)
    expect(html).toContain(`class="trend-line ${selected}"`)
    expect(html).not.toContain(`class="trend-line ${other}"`)
    expect(html).not.toContain('class="trend-line balance"')
    expect(html).toContain(`aria-label="月度${label}趋势"`)
    expect(html).toContain(`2026-09 ${label} ¥${amount}`)
    expect(html).not.toContain(`¥${hiddenAmount}`)
  })

  it('keeps the selected income mode but hides its line, amounts, and tooltips while locked', () => {
    const html = renderToStaticMarkup(<MonthlyTrend transactions={transactions} selectedMonth="2026-09"
      sensitiveVisible={false} type="INCOME" onTypeChange={() => {}} />)
    expect(html).toContain('class="income active" aria-pressed="true"')
    expect(html).not.toContain('class="trend-line ')
    expect(html).not.toContain('class="trend-point ')
    expect(html).not.toContain('654.32')
    expect(html).not.toContain('90.25')
  })

  it('allows income selection to request the shared unlock but keeps balance disabled while locked', () => {
    const html = renderToStaticMarkup(<MonthlyTrend transactions={transactions} selectedMonth="2026-09"
      sensitiveVisible={false} type="EXPENSE" onTypeChange={() => {}} />)
    expect(html).toContain('切换到收入分类与趋势（需解锁）')
    expect(html).not.toMatch(/class="income"[^>]*disabled=""/)
    expect(html).toMatch(/class="balance"[^>]*disabled=""/)
    expect(html).toContain('class="trend-line expense"')
  })

  it('disables all series controls during a shared access check', () => {
    const html = renderToStaticMarkup(<MonthlyTrend transactions={transactions} selectedMonth="2026-09"
      sensitiveVisible={false} type="INCOME" switching onTypeChange={() => {}} />)
    expect(html.match(/<button[^>]*disabled=""/g)).toHaveLength(3)
    expect(html).not.toContain('class="trend-line income"')
  })

  it('masks the selected income series amounts and axis in presentation mode', () => {
    const html = renderToStaticMarkup(<PresentationContext.Provider value={{ enabled: true, warning: '', cycle: 1, toggle: () => {} }}>
      <MonthlyTrend transactions={transactions} selectedMonth="2026-09" sensitiveVisible type="INCOME" onTypeChange={() => {}} />
    </PresentationContext.Provider>)
    expect(html).toContain('class="trend-line income"')
    expect(html).toContain(`2026-09 收入 ${MASKED_AMOUNT}`)
    expect(html).toContain(`text-anchor="end">${MASKED_AMOUNT}</text>`)
    expect(html).not.toContain('¥654.32')
    expect(html).not.toContain('¥90.25')
  })
})
