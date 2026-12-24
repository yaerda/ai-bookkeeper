import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CategoryDetailDrawer, MonthPicker } from './App'
import { MASKED_AMOUNT, PresentationContext } from './presentationMode'
import type { Transaction } from './types'

beforeEach(() => vi.stubGlobal('window', { visualViewport: null }))
afterEach(() => vi.unstubAllGlobals())

function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    syncId: 'fixture-income', serverVersion: 1, amount: 80, type: 'INCOME',
    categoryId: 1, categoryName: '收入测试', categoryIcon: null, categoryColor: null,
    merchantName: 'INCOME_MERCHANT', note: 'INCOME_NOTE', originalInput: null,
    date: Date.UTC(2026, 8, 1, 4), createdAt: 1, updatedAt: 1,
    source: 'MANUAL', status: 'CONFIRMED', aiConfidence: null, deletedAt: null,
    ...overrides,
  }
}

describe('income views and shared visibility', () => {
  it('does not read or render month income while the privacy window is locked', () => {
    const incomes: Record<string, number> = {}
    Object.defineProperty(incomes, '2026-09', { get: () => { throw new Error('Locked income must not be read') } })
    const html = renderToStaticMarkup(<MonthPicker selectedMonth="2026-09" expenses={{ '2026-09': 300 }}
      incomes={incomes} canViewIncome={false} onClose={() => {}} onSelect={() => {}} />)
    expect(html).not.toContain('month-income')
    expect(html).not.toContain('(收)')
    expect(html).toContain('¥0.3k')
  })

  it('shows the income marker alongside the unchanged expense after unlocking', () => {
    const html = renderToStaticMarkup(<MonthPicker selectedMonth="2026-09" expenses={{ '2026-09': 300 }}
      incomes={{ '2026-09': 80 }} canViewIncome onClose={() => {}} onSelect={() => {}} />)
    expect(html).toContain('<strong class="month-income">(收)¥80</strong>')
    expect(html).toContain('¥0.3k')
    expect(html.match(/class="month-income"/g)).toHaveLength(1)
  })

  it('still masks unlocked month income in presentation mode', () => {
    const incomes: Record<string, number> = {}
    Object.defineProperty(incomes, '2026-09', { get: () => { throw new Error('Presentation mode must not read the value') } })
    const html = renderToStaticMarkup(<PresentationContext.Provider value={{ enabled: true, warning: '', cycle: 1, toggle: () => {} }}>
      <MonthPicker selectedMonth="2026-09" expenses={{ '2026-09': 300 }} incomes={incomes}
        canViewIncome onClose={() => {}} onSelect={() => {}} />
    </PresentationContext.Provider>)
    expect(html).toContain(`(收)¥${MASKED_AMOUNT}`)
    expect(html).not.toContain('¥0.3k')
  })

  it('does not mount income category details without the shared unlock', () => {
    const html = renderToStaticMarkup(<CategoryDetailDrawer categoryName="收入测试" transactions={[transaction()]}
      type="INCOME" canViewIncome={false} editable onClose={() => {}} onEdit={() => {}} />)
    expect(html).toBe('')
  })

  it('shows only the selected income category and uses income labels and signs', () => {
    const html = renderToStaticMarkup(<CategoryDetailDrawer categoryName="收入测试" transactions={[
      transaction(),
      transaction({ syncId: 'expense', type: 'EXPENSE', amount: 45 }),
      transaction({ syncId: 'other-category', categoryName: '其他收入', amount: 60 }),
      transaction({ syncId: 'deleted', deletedAt: 1, amount: 90 }),
    ]} type="INCOME" canViewIncome editable onClose={() => {}} onEdit={() => {}} />)
    expect(html).toContain('收入测试收入明细')
    expect(html).toContain('本月收入')
    expect(html).toContain('+¥80.00')
    expect(html).toContain('1 笔记录')
    expect(html).not.toContain('¥45.00')
    expect(html).not.toContain('¥60.00')
    expect(html).not.toContain('¥90.00')
  })

  it.each(['EXPENSE', 'INCOME'] as const)('defaults %s category details to largest amount first and exposes both sort controls to viewers', (type) => {
    const html = renderToStaticMarkup(<CategoryDetailDrawer categoryName="收入测试" transactions={[
      transaction({ syncId: 'old', type, date: 100, amount: 300, merchantName: 'OLDEST_RECORD' }),
      transaction({ syncId: 'new', type, date: 300, amount: 10, merchantName: 'NEWEST_RECORD' }),
      transaction({ syncId: 'middle', type, date: 200, amount: 50, merchantName: 'MIDDLE_RECORD' }),
    ]} type={type} canViewIncome editable={false} onClose={() => {}} onEdit={() => {}} />)
    expect(html.indexOf('OLDEST_RECORD')).toBeLessThan(html.indexOf('MIDDLE_RECORD'))
    expect(html.indexOf('MIDDLE_RECORD')).toBeLessThan(html.indexOf('NEWEST_RECORD'))
    expect(html).toContain('aria-label="明细排序"')
    expect(html).toContain('aria-label="按时间排序" aria-pressed="false"')
    expect(html).toContain('aria-label="按金额排序" aria-pressed="true"')
    expect(html).not.toMatch(/aria-label="按(?:时间|金额)排序"[^>]*disabled=""/)
    expect(html).toContain('金额从高到低')
    expect(html).toContain('3 笔记录')
    expect(html).toContain('¥360.00')
  })

  it.each(['EXPENSE', 'INCOME'] as const)('shows every category in the %s monthly total with the same descending amount default', (type) => {
    const html = renderToStaticMarkup(<CategoryDetailDrawer categoryName={null} transactions={[
      transaction({ syncId: 'first', type, categoryName: '分类甲', amount: 20, merchantName: 'SMALL_RECORD' }),
      transaction({ syncId: 'second', type, categoryName: '分类乙', amount: 100, merchantName: 'LARGE_RECORD' }),
      transaction({ syncId: 'uncategorized', type, categoryName: null, amount: 5, merchantName: 'UNCATEGORIZED_RECORD' }),
      transaction({ syncId: 'other-type', type: type === 'INCOME' ? 'EXPENSE' : 'INCOME', amount: 999, merchantName: 'WRONG_TYPE_RECORD' }),
      transaction({ syncId: 'deleted', type, amount: 888, deletedAt: 1, merchantName: 'DELETED_RECORD' }),
    ]} type={type} canViewIncome editable onClose={() => {}} onEdit={() => {}} />)
    expect(html).toContain(`aria-label="本月${type === 'INCOME' ? '收入' : '支出'}明细"`)
    expect(html).toContain('月度明细')
    expect(html).toContain('分类甲')
    expect(html).toContain('分类乙')
    expect(html).toContain('未分类')
    expect(html).toContain('3 笔记录')
    expect(html).toContain('¥125.00')
    expect(html).toContain('金额从高到低')
    expect(html.indexOf('LARGE_RECORD')).toBeLessThan(html.indexOf('SMALL_RECORD'))
    expect(html.indexOf('SMALL_RECORD')).toBeLessThan(html.indexOf('UNCATEGORIZED_RECORD'))
    expect(html).not.toContain('WRONG_TYPE_RECORD')
    expect(html).not.toContain('DELETED_RECORD')
  })

  it('does not mount monthly income details while the shared privacy window is locked', () => {
    expect(renderToStaticMarkup(<CategoryDetailDrawer categoryName={null} transactions={[transaction()]}
      type="INCOME" canViewIncome={false} editable onClose={() => {}} onEdit={() => {}} />)).toBe('')
  })

  it('keeps monthly total details masked and read-only in presentation mode', () => {
    const html = renderToStaticMarkup(<PresentationContext.Provider value={{ enabled: true, warning: '', cycle: 1, toggle: () => {} }}>
      <CategoryDetailDrawer categoryName={null} transactions={[transaction()]} type="INCOME" canViewIncome
        editable onClose={() => {}} onEdit={() => {}} />
    </PresentationContext.Provider>)
    expect(html).toContain(MASKED_AMOUNT)
    expect(html).not.toContain('80.00')
    expect(html).not.toContain('INCOME_NOTE')
    expect(html).toContain('class="transaction-row" disabled=""')
    expect(html).toContain('aria-label="按金额排序" aria-pressed="true"')
  })

  it('masks income amounts and notes in category details during presentation mode', () => {
    const html = renderToStaticMarkup(<PresentationContext.Provider value={{ enabled: true, warning: '', cycle: 1, toggle: () => {} }}>
      <CategoryDetailDrawer categoryName="收入测试" transactions={[transaction()]} type="INCOME" canViewIncome
        editable onClose={() => {}} onEdit={() => {}} />
    </PresentationContext.Provider>)
    expect(html).toContain(MASKED_AMOUNT)
    expect(html).not.toContain('80.00')
    expect(html).not.toContain('INCOME_NOTE')
  })
})
