import { describe, expect, it } from 'vitest'
import type { LedgerCategory } from '../types'
import { parseStatementFile } from './adapters'
import { matchStatementCategories } from './categoryMatching'
import { deterministicUuid } from './hash'
import { freezeSelection, materializeReviewRows } from './model'

const ledgerId = '11111111-1111-4111-8111-111111111111'
const categories: LedgerCategory[] = [
  { id: 1, name: '其他', type: 'INCOME', icon: 'tag', color: '#123456', sortOrder: 1, isSystem: true },
  { id: 2, name: '理财', type: 'INCOME', icon: 'ic_investment', color: '#009688', sortOrder: 2, isSystem: true },
  { id: 3, name: '其他', type: 'EXPENSE', icon: 'tag', color: '#123456', sortOrder: 1, isSystem: true },
  { id: 4, name: '理财', type: 'EXPENSE', icon: 'tag', color: '#123456', sortOrder: 2, isSystem: false },
]
const headers = ['交易时间','交易分类','交易对方','对方账号','商品说明','收/支','金额','收/付款方式','交易状态','交易订单号','商家订单号','备注']
function source(description: string, direction = '不计收支', status = '交易成功', amount = '0.23', id = 'yield-1') {
  return ['2026-09-08 08:30:45', '其他', '示例基金', '', description, direction, amount, '余额宝', status, id, '', '']
}
function file(rows: string[][]) {
  return new File([[headers, ...rows].map((row) => row.map((value) => `"${value.replaceAll('"', '""')}"`).join(',')).join('\r\n')], 'synthetic.csv')
}

describe('Alipay yield normalization', () => {
  it.each(['余额宝收益发放', '余额宝-收益发放', '余额宝 - 收益发放'])('defaults successful %s to income and investment without the nonfinancial warning', async (description) => {
    const parsed = await parseStatementFile(file([source(description)]), ledgerId)
    expect(parsed.rows[0]).toMatchObject({ direction: 'NON_FINANCIAL', transactionType: 'INCOME', incomeRule: 'YUEBAO_YIELD', sourceCategory: '其他' })
    expect(parsed.rows[0].anomalies.some((item) => item.code === 'NON_FINANCIAL_DIRECTION')).toBe(false)
    expect(parsed.rows[0].syncId).toBe(await deterministicUuid(`id:ALIPAY|${ledgerId}|yield-1|1`))
    const rows = materializeReviewRows(parsed, categories, [], {})
    expect(rows[0]).toMatchObject({ type: 'INCOME', categoryId: 2, selected: true, projectIds: [] })
    expect(freezeSelection(rows, categories).transactions[0]).toMatchObject({
      type: 'INCOME', amount: 0.23, categoryId: 2, categoryName: '理财', categoryIcon: 'ic_investment',
      date: Date.UTC(2026, 8, 8, 0, 30, 45), projectIds: [],
    })
  })

  it('does not reclassify other income sharing the same source category or ignore manual category choices', async () => {
    const parsed = await parseStatementFile(file([source('余额宝收益发放'), source('其他入账', '收入', '交易成功', '1.00', 'other-1')]), ledgerId)
    const matches = matchStatementCategories(parsed, categories)
    expect(matches).toHaveLength(2)
    expect(new Set(matches.map((match) => match.key)).size).toBe(2)
    const rows = materializeReviewRows(parsed, categories, [], {})
    expect(rows.map((row) => row.categoryId)).toEqual([2, 1])
    const manual = materializeReviewRows(parsed, categories, [], { [rows[0].id]: { categoryId: 1, categoryTouched: true } })
    expect(manual[0].categoryId).toBe(1)
  })

  it.each(['余额宝转入', '余额宝-转出', '余额宝赎回', '余额宝购买', '余额宝收益发放退款', '收到余额宝收益发放后转出'])('does not treat %s as a yield payout', async (description) => {
    const parsed = await parseStatementFile(file([source(description)]), ledgerId)
    expect(parsed.rows[0].incomeRule).toBeUndefined()
    expect(parsed.rows[0].anomalies.some((item) => item.code === 'NON_FINANCIAL_DIRECTION')).toBe(true)
    expect(materializeReviewRows(parsed, categories, [], {})[0].selected).toBe(false)
  })

  it.each(['交易关闭', '退款成功', '处理中', ''])('does not exempt an unsuccessful or refunded payout (%s)', async (status) => {
    const parsed = await parseStatementFile(file([source('余额宝收益发放', '不计收支', status)]), ledgerId)
    expect(parsed.rows[0].incomeRule).toBeUndefined()
    expect(parsed.rows[0].anomalies.some((item) => item.code === 'NON_FINANCIAL_DIRECTION')).toBe(true)
    expect(materializeReviewRows(parsed, categories, [], {})[0].selected).toBe(false)
  })

  it('flags contradictory explicit expenses rather than turning them into income or auto-selecting them', async () => {
    const parsed = await parseStatementFile(file([source('余额宝收益发放', '支出')]), ledgerId)
    const [row] = materializeReviewRows(parsed, categories, [], {})
    expect(row).toMatchObject({ type: 'EXPENSE', selected: false })
    expect(row.anomalies.some((item) => item.code === 'TYPE_REQUIRES_REVIEW')).toBe(true)
  })

  it.each(['0', '-1.00', 'USD 1.00', ''])('retains amount/currency review for %s even for a yield payout', async (amount) => {
    const parsed = await parseStatementFile(file([source('余额宝收益发放', '不计收支', '交易成功', amount)]), ledgerId)
    const [row] = materializeReviewRows(parsed, categories, [], {})
    expect(row).toMatchObject({ type: 'INCOME', categoryId: 2, selected: false })
    expect(row.anomalies.some((item) => item.code === 'NON_FINANCIAL_DIRECTION')).toBe(false)
    expect(row.requiresReview).toBe(true)
  })
})
