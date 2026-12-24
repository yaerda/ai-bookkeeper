import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { TransactionAmount } from './TransactionAmount'
import { MASKED_AMOUNT, PresentationContext } from './presentationMode'
import type { Transaction } from './types'

const transaction: Transaction = {
  syncId: '11111111-1111-4111-8111-111111111111', serverVersion: 1, amount: 24.68,
  foreignAmount: { currency: 'USD', amount: '12.34', rate: '0.5', rateDate: '2026-10-15' },
  type: 'EXPENSE', categoryId: null, categoryName: '其他', categoryIcon: null, categoryColor: null,
  merchantName: null, note: null, originalInput: null, date: 1, createdAt: 1, updatedAt: 1,
  source: 'MANUAL', status: 'CONFIRMED', aiConfidence: null, deletedAt: null,
}

describe('native transaction amount display', () => {
  it('shows native currency and its saved CNY equivalent without revaluing it', () => {
    const html = renderToStaticMarkup(<TransactionAmount transaction={transaction} />)
    expect(html).toContain('-US$12.34')
    expect(html).toContain('折合 ¥24.68')
    expect(renderToStaticMarkup(<TransactionAmount transaction={{ ...transaction, foreignAmount: null }} />)).toContain('-¥24.68')
  })

  it('masks both native and converted numbers and reveals no foreign detail for locked income', () => {
    const html = renderToStaticMarkup(<PresentationContext.Provider value={{ enabled: true, warning: '', cycle: 0, toggle: () => {} }}>
      <TransactionAmount transaction={transaction} />
    </PresentationContext.Provider>)
    expect(html).toContain(MASKED_AMOUNT)
    expect(html).not.toContain('12.34')
    expect(html).not.toContain('24.68')
    const locked = renderToStaticMarkup(<TransactionAmount transaction={{ ...transaction, type: 'INCOME' }} hidden />)
    expect(locked).toContain(MASKED_AMOUNT)
    expect(locked).not.toContain('US$')
    expect(locked).not.toContain('折合')
  })
})
