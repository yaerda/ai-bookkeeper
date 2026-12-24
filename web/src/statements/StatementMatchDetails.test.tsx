import type { ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Transaction } from '../types'
import { StatementMatchDetails } from './StatementMatchDetails'

function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    syncId: 'fixture-existing', serverVersion: 1, amount: 987.65, type: 'EXPENSE',
    categoryId: 1, categoryName: '历史分类', categoryIcon: null, categoryColor: null,
    merchantName: '历史商户', note: '第一行备注\n第二行备注', originalInput: null,
    date: Date.UTC(2026, 7, 31, 4), createdAt: 1, updatedAt: 1,
    source: 'MANUAL', status: 'CONFIRMED', aiConfidence: null, deletedAt: null,
    ...overrides,
  }
}

const row: ComponentProps<typeof StatementMatchDetails>['row'] = {
  provider: 'ALIPAY', rowNumber: 2, type: 'EXPENSE', amountInput: '10.00',
  merchantName: '本次商户', sourceCategory: '餐饮美食', description: '本次商品说明',
  paymentMethod: '余额', status: '交易成功', note: '本次备注', existingMatches: [],
}

function render(matches: typeof row.existingMatches, canViewIncome = false) {
  return renderToStaticMarkup(<StatementMatchDetails row={{ ...row, existingMatches: matches }}
    dateLabel="2026-09-01 12:00:00" categoryName="餐饮" canViewIncome={canViewIncome}
    onRequestSensitive={async () => undefined}
    getErrorMessage={(reason) => reason instanceof Error ? reason.message : '验证失败'} />)
}

describe('statement match comparison', () => {
  it('separates the current draft from labeled historical fields and match types', () => {
    const html = render([
      { kind: 'EXACT_SYNC', transaction: transaction() },
      { kind: 'SUSPECTED_DUPLICATE', transaction: transaction({ syncId: 'another-existing', amount: 10 }) },
    ])
    expect(html).toContain('aria-label="本次账单"')
    expect(html).toContain('aria-label="已有记录"')
    expect(html).toContain('稳定编号一致')
    expect(html).toContain('疑似重复')
    expect(html).toContain('<dt>商户</dt><dd>历史商户</dd>')
    expect(html).toContain('<dt>账本分类</dt><dd>历史分类</dd>')
    expect(html).toContain('已保存备注')
    expect(html).toContain('第一行备注\n第二行备注')
    expect(html).not.toContain('<dt>录入人</dt>')
    expect(html).not.toContain('录入人：未记录')
  })

  it('keeps every historical income field out of the markup until unlocked', () => {
    const html = render([{ kind: 'EXACT_SYNC', transaction: transaction({
      type: 'INCOME', merchantName: 'PRIVATE_MERCHANT', categoryName: 'PRIVATE_CATEGORY',
      note: 'PRIVATE_NOTE', recordedByDisplayName: 'PRIVATE_RECORDER',
    }) }])
    expect(html).toContain('历史收入详情已隐藏')
    expect(html).toContain('验证后查看收入明细')
    expect(html).not.toContain('PRIVATE_')
    expect(html).not.toContain('987.65')
    expect(html).not.toContain('2026-08-31')
  })

  it('shows authorized income and a known recorder in labeled fields', () => {
    const html = render([{ kind: 'EXACT_SYNC', transaction: transaction({
      type: 'INCOME', recordedByDisplayName: '示例录入人',
    }) }], true)
    expect(html).toContain('987.65')
    expect(html).toContain('2026-08-31')
    expect(html).toContain('<dt>收支</dt><dd>收入</dd>')
    expect(html).toContain('<dt>录入人</dt><dd>示例录入人</dd>')
    expect(html).not.toContain('验证后查看收入明细')
  })

  it('explains when refreshed data no longer contains a historical match', () => {
    expect(render([])).toContain('未找到可展示的历史候选')
  })
})
