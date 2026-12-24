import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TransactionModal } from './App'
import type { LedgerCategory, Transaction } from './types'
import { rates } from './inventory/fixtures.test-support'

beforeEach(() => vi.stubGlobal('window', { visualViewport: null }))
afterEach(() => vi.unstubAllGlobals())
const category: LedgerCategory = { id: 1, name: '其他', type: 'EXPENSE', icon: 'tag', color: '#123456', isSystem: true, sortOrder: 1 }
const transaction: Transaction = {
  syncId: '11111111-1111-4111-8111-111111111111', serverVersion: 1, amount: 12,
  type: 'EXPENSE', categoryId: 1, categoryName: '其他', categoryIcon: 'tag', categoryColor: '#123456',
  merchantName: '示例商户', note: null, originalInput: null, date: Date.UTC(2026, 8, 1, 4),
  createdAt: 1, updatedAt: 1, source: 'MANUAL', status: 'CONFIRMED', aiConfidence: null, deletedAt: null,
}

function render(existing?: Transaction, onDelete?: (time: number) => Promise<void>, disabled = false) {
  return renderToStaticMarkup(<TransactionModal transaction={existing} categories={[category]} categoriesLoading={false}
    categoriesError="" ledgerName="测试账本" projects={[]} projectsLoading={false} projectsError="" onRetryProjects={() => {}}
    saving={false} onClose={() => {}} onSave={async () => {}} onCreateCategory={async () => category}
    onRetryCategories={() => {}} onRates={async () => rates} onDelete={onDelete} deleteDisabled={disabled} />)
}

describe('transaction deletion UI entry', () => {
  it('defaults ordinary entries to CNY and offers only CNY, HKD and USD', () => {
    const html = render()
    expect(html).toContain('aria-label="币种"')
    expect(html).toContain('<option value="CNY" selected="">人民币</option>')
    expect(html).toContain('<option value="HKD">港币</option>')
    expect(html).toContain('<option value="USD">美元</option>')
    expect(html).not.toContain('transaction-fx-panel')
  })

  it('opens foreign entries with their original amount and fixed saved rate', () => {
    const html = render({ ...transaction, amount: 24.68,
      foreignAmount: { currency: 'USD', amount: '12.34', rate: '0.5', rateDate: '2026-10-15' } })
    expect(html).toContain('<option value="USD" selected="">美元</option>')
    expect(html).toMatch(/aria-label="金额"[^>]*value="12.34"/)
    expect(html).toMatch(/aria-label="记账汇率"[^>]*value="0.5"/)
    expect(html).toContain('沿用已保存汇率')
    expect(html).toContain('¥24.68')
    expect(html).not.toContain('正在读取交易日期')
  })

  it('does not rewrite or block unchanged legacy CNY precision when editing other fields', () => {
    const html = render({ ...transaction, amount: 12.345 })
    expect(html).toContain('value="12.345"')
    expect(html).not.toMatch(/data-testid="transaction-save" disabled/)
  })

  it('only shows delete for an existing transaction and does not delete when opening the form', () => {
    const onDelete = vi.fn(async () => {})
    expect(render(transaction, onDelete)).toContain('删除账目')
    expect(render()).not.toContain('删除账目')
    expect(render(transaction)).not.toContain('删除账目')
    expect(onDelete).not.toHaveBeenCalled()
  })
  it('disables the destructive entry when the current ledger is not editable', () => {
    expect(render(transaction, async () => {}, true)).toMatch(/class="danger-button transaction-delete-action"[^>]*disabled=""/)
  })
})
