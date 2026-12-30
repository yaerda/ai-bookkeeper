import { describe, expect, it } from 'vitest'
import type { LedgerCategory, TransactionType } from '../types'
import { parseStatementFile } from './adapters'
import { actionableCategoryMatches, aiCategoryCandidates, matchStatementCategories } from './categoryMatching'
import { freezeSelection, materializeReviewRows } from './model'
import type { ParsedStatementFile, StatementSourceRow } from './types'

function category(id: number, name: string, type: TransactionType = 'EXPENSE'): LedgerCategory {
  return { id, name, type, icon: 'tag', color: '#123456', sortOrder: id, isSystem: false }
}
const catalog = [category(1, '餐饮'), category(2, '交通'), category(3, '服饰'), category(4, '购物'), category(5, '工资', 'INCOME')]
function source(index: number, sourceCategory: string, type: TransactionType | null = 'EXPENSE'): StatementSourceRow {
  return {
    rowId: `row-${index}`, provider: 'ALIPAY', rowNumber: index + 1,
    occurredAtText: '2026-09-01 12:00:00', occurredAtMillis: Date.UTC(2026, 8, 1, 4), dateInput: '2026-09-01',
    sourceCategory, merchantName: `示例商户 ${index}`, description: '', noteText: '', paymentMethod: '余额',
    direction: type ?? 'NON_FINANCIAL', transactionType: type, amountText: '10.00', amountMinor: 1000n,
    status: '交易成功', externalId: `external-${index}`, merchantOrderId: null, accountRef: null,
    syncId: `sync-${index}`, anomalies: [],
  }
}
function statement(rows: StatementSourceRow[], provider: ParsedStatementFile['provider'] = 'ALIPAY'): ParsedStatementFile {
  return { provider, fileName: provider === 'WECHAT' ? 'synthetic.xlsx' : 'synthetic.csv', fileFingerprint: 'fixture', timeZone: 'Asia/Shanghai', warnings: [], rows }
}

describe('distinct statement category matching', () => {
  it('matches each normalized source category once rather than looking up the catalog for every row', () => {
    let nameReads = 0
    const food = { ...catalog[0], get name() { nameReads++; return '餐饮' } }
    const parsed = statement(Array.from({ length: 10_000 }, (_, index) => source(index, index % 2 ? '餐饮美食' : '餐饮 美食')))
    const matches = matchStatementCategories(parsed, [food])
    expect(matches).toHaveLength(1)
    expect(matches[0]).toMatchObject({ categoryId: 1, reason: 'alias', rowCount: 10_000 })
    expect(nameReads).toBe(1)
  })

  it('fills reliable Alipay matches and automatically selects ordinary rows with explicit empty projects', () => {
    const parsed = statement(['餐饮美食', '交通出行', '服饰装扮', '日用百货', '数码电器', '未知分类']
      .map((name, index) => source(index, name)))
    const rows = materializeReviewRows(parsed, catalog, [], {})
    expect(rows.map((row) => row.categoryId)).toEqual([1, 2, 3, 4, 4, null])
    expect(rows.map((row) => row.selected)).toEqual([true, true, true, true, true, false])
    expect(rows.every((row) => row.projectIds?.length === 0)).toBe(true)
    expect(freezeSelection(rows, catalog).transactions.every((row) => row.projectIds?.length === 0)).toBe(true)
  })

  it('prefers exact custom names over aliases and normalizes full-width names, case and whitespace', () => {
    const parsed = statement([source(1, '餐饮美食'), source(2, 'Ｆｏｏｄ　Ｓｈｏｐ')])
    const matches = matchStatementCategories(parsed, [...catalog, category(20, '餐饮美食'), category(21, 'food shop')])
    expect(matches.find((match) => match.sourceCategory === '餐饮美食')).toMatchObject({ categoryId: 20, reason: 'exact' })
    expect(matches.find((match) => match.sourceCategory.startsWith('Ｆ'))).toMatchObject({ categoryId: 21, reason: 'exact' })
  })

  it('recognizes Alipay culture and leisure as the entertainment category', () => {
    expect(matchStatementCategories(statement([source(1, '文化休闲')]), [category(8, '娱乐')])[0])
      .toMatchObject({ categoryId: 8, reason: 'alias' })
  })

  it('separates same-named income and expense categories and never crosses types', () => {
    const parsed = statement([source(1, '其他'), source(2, '其他', 'INCOME'), source(3, '工资薪水', 'INCOME'), source(4, '餐饮美食', 'INCOME')])
    const matches = matchStatementCategories(parsed, [...catalog, category(10, '其他'), category(11, '其他', 'INCOME')])
    expect(matches.filter((match) => match.sourceCategory === '其他')).toHaveLength(2)
    expect(materializeReviewRows(parsed, [...catalog, category(10, '其他'), category(11, '其他', 'INCOME')], [], {}).map((row) => row.categoryId))
      .toEqual([10, 11, 5, null])
  })

  it('leaves ambiguous, missing, nonfinancial and unrelated names for review instead of guessing', () => {
    const parsed = statement([source(1, '教育培训'), source(2, '餐饮美食（外卖）'), source(3, '转账红包'), source(4, '未提供'), source(5, '餐饮美食', null)])
    const matches = matchStatementCategories(parsed, [...catalog, category(10, '教育'), category(11, '培训'), category(12, '红包', 'INCOME')])
    expect(matches.every((match) => match.categoryId === null)).toBe(true)
    expect(matches.find((match) => match.sourceCategory === '教育培训')?.reason).toBe('ambiguous')
    expect(matches.find((match) => match.type === null)?.reason).toBe('untyped')
    const duplicates = matchStatementCategories(statement([source(1, '餐饮')]), [category(1, '餐饮'), category(2, '餐 饮')])
    expect(duplicates[0].reason).toBe('ambiguous')
  })

  it('does not apply Alipay semantic rules to WeChat transaction-type descriptions', () => {
    const parsed = statement([{ ...source(1, '餐饮美食'), provider: 'WECHAT' }, { ...source(2, '餐饮'), provider: 'WECHAT' }])
    const rows = materializeReviewRows(parsed, catalog, [], {})
    expect(rows.map((row) => row.categoryId)).toEqual([null, 1])
  })

  it('maps WeChat red-packet income to the existing income red-packet category', () => {
    const parsed = statement([
      { ...source(1, '微信红包', 'INCOME'), provider: 'WECHAT' },
      { ...source(2, '微信 红包', 'INCOME'), provider: 'WECHAT' },
    ], 'WECHAT')
    const fullCatalog = [...catalog, category(30, '红包', 'INCOME'), category(31, '红包'), category(32, '微信红包', 'INCOME')]
    expect(matchStatementCategories(parsed, fullCatalog)).toEqual([
      expect.objectContaining({ type: 'INCOME', categoryId: 30, reason: 'alias', rowCount: 2 }),
    ])
    const rows = materializeReviewRows(parsed, fullCatalog, [], {})
    expect(rows.map((row) => row.categoryId)).toEqual([30, 30])
    expect(rows.every((row) => row.selected && !row.requiresReview)).toBe(true)
    expect(freezeSelection(rows, fullCatalog).transactions.every((item) => item.type === 'INCOME' && item.categoryName === '红包')).toBe(true)
  })

  it('does not turn WeChat red-packet expenses or other income into red-packet income', () => {
    const parsed = statement([
      { ...source(1, '微信红包', 'EXPENSE'), provider: 'WECHAT' },
      { ...source(2, '转账', 'INCOME'), provider: 'WECHAT' },
    ], 'WECHAT')
    const fullCatalog = [category(30, '红包', 'INCOME'), category(31, '红包')]
    expect(matchStatementCategories(parsed, fullCatalog).every((match) => match.categoryId === null)).toBe(true)
  })

  it('keeps missing or ambiguous WeChat income red-packet categories for review', () => {
    const parsed = statement([{ ...source(1, '微信红包', 'INCOME'), provider: 'WECHAT' }], 'WECHAT')
    expect(matchStatementCategories(parsed, [category(31, '红包'), category(32, '微信红包', 'INCOME')])[0])
      .toMatchObject({ categoryId: null, reason: 'unmatched' })
    expect(matchStatementCategories(parsed, [category(30, '红包', 'INCOME'), category(33, '红 包', 'INCOME')])[0])
      .toMatchObject({ categoryId: null, reason: 'ambiguous' })
  })

  it('preserves manual WeChat red-packet mappings, cleared choices and row opt-outs', () => {
    const parsed = statement([{ ...source(1, '微信红包', 'INCOME'), provider: 'WECHAT' }], 'WECHAT')
    const fullCatalog = [category(30, '红包', 'INCOME'), category(33, '其他', 'INCOME')]
    const key = matchStatementCategories(parsed, fullCatalog)[0].key
    expect(matchStatementCategories(parsed, fullCatalog, new Map([[key, 33]]))[0])
      .toMatchObject({ categoryId: 33, reason: 'manual' })
    expect(matchStatementCategories(parsed, fullCatalog, new Map([[key, null]]))[0])
      .toMatchObject({ categoryId: null, reason: 'manual' })
    const rows = materializeReviewRows(parsed, fullCatalog, [], {
      [parsed.rows[0].rowId]: { categoryId: 33, categoryTouched: true, selectionMode: 'exclude' },
    })
    expect(rows[0]).toMatchObject({ categoryId: 33, selected: false })
  })

  it('applies a group choice to every untouched row but preserves manual edits, opt-outs and frozen payloads', () => {
    const parsed = statement(Array.from({ length: 6 }, (_, index) => source(index, '餐饮美食')))
    const initial = materializeReviewRows(parsed, catalog, [], {})
    const frozen = freezeSelection([initial[5]], catalog).submittedById[initial[5].id]
    const key = matchStatementCategories(parsed, catalog)[0].key
    const overrides = new Map([[key, 2]])
    const drafts = {
      [initial[1].id]: { categoryId: 4, categoryTouched: true },
      [initial[2].id]: { categoryId: null, categoryTouched: true },
      [initial[3].id]: { selectionMode: 'exclude' as const, projectIds: ['manual-project'] },
      [initial[5].id]: { state: 'UNKNOWN' as const, submitted: frozen },
    }
    const rows = materializeReviewRows(parsed, catalog, [], drafts, matchStatementCategories(parsed, catalog, overrides))
    expect(rows.map((row) => row.categoryId)).toEqual([2, 4, null, 2, 2, 1])
    expect(rows[3].selected).toBe(false)
    expect(rows[3].projectIds).toEqual(['manual-project'])
    expect(rows[5].submitted).toBe(frozen)
    expect(freezeSelection([rows[5]], catalog).transactions[0]).toBe(frozen)
    expect(overrides.get(key)).toBe(2)
    expect(drafts[initial[1].id].categoryId).toBe(4)
  })

  it('does not silently restore invalid or explicitly cleared mappings', () => {
    const parsed = statement([source(1, '餐饮美食')])
    const key = matchStatementCategories(parsed, catalog)[0].key
    for (const id of [999, 5]) {
      expect(matchStatementCategories(parsed, catalog, new Map([[key, id]]))[0]).toMatchObject({ categoryId: null, reason: 'unavailable' })
    }
    const cleared = matchStatementCategories(parsed, catalog, new Map([[key, null]]))
    expect(materializeReviewRows(parsed, catalog, [], {}, cleared)[0]).toMatchObject({ categoryId: null, selected: false })
    expect(matchStatementCategories(parsed, [category(900, '餐饮')])[0].categoryId).toBe(900)
    expect(matchStatementCategories(parsed, catalog)[0].categoryId).toBe(1)
  })

  it('lets reliable AI choose a relevant existing custom category instead of a broad default alias', () => {
    const parsed = statement([source(1, '日用百货')])
    const fullCatalog = [...catalog, category(88, '生活用品')]
    const key = matchStatementCategories(parsed, fullCatalog)[0].key
    expect(matchStatementCategories(parsed, fullCatalog)[0].categoryId).toBe(4)
    const ai = new Map([[key, { categoryId: 88, confidence: 0.95 }]])
    expect(matchStatementCategories(parsed, fullCatalog, new Map(), ai)[0]).toMatchObject({ categoryId: 88, reason: 'ai', confidence: 0.95 })
    expect(matchStatementCategories(parsed, fullCatalog, new Map([[key, 4]]), ai)[0]).toMatchObject({ categoryId: 4, reason: 'manual' })
    const unclear = matchStatementCategories(parsed, fullCatalog, new Map(), new Map([[key, { categoryId: 88, confidence: 0.4 }]]))
    expect(unclear[0]).toMatchObject({ categoryId: null, reason: 'ai-review' })
    expect(materializeReviewRows(parsed, fullCatalog, [], {}, unclear)[0].selected).toBe(false)
    expect(matchStatementCategories(parsed, fullCatalog, new Map(), new Map([[key, { categoryId: 5, confidence: 0.95 }]]))[0])
      .toMatchObject({ categoryId: null, reason: 'unavailable' })
  })

  it('does not ask for income-category matching for an excluded refund-only traffic group', () => {
    const refund = { ...source(2, '交通出行', 'INCOME'), anomalies: [{ code: 'CONFIRMED_REFUND_OFFSET' as const, severity: 'excluded' as const, message: '退款对冲' }] }
    const parsed = statement([source(1, '交通出行'), refund])
    const matches = matchStatementCategories(parsed, catalog)
    const rows = materializeReviewRows(parsed, catalog, [], {})
    expect(matches).toHaveLength(2)
    expect(actionableCategoryMatches(matches, rows)).toHaveLength(1)
    expect(actionableCategoryMatches(matches, rows)[0].type).toBe('EXPENSE')
    expect(aiCategoryCandidates(matches, rows, {}).map((match) => match.type)).toEqual(['EXPENSE'])
    const explicit = materializeReviewRows(parsed, catalog, [], { [refund.rowId]: { selectionMode: 'include' } })
    expect(actionableCategoryMatches(matches, explicit)).toHaveLength(2)
  })

  it('avoids spending AI attempts on exact, manual, missing-source, yielded or frozen category choices', () => {
    const parsed = statement([
      source(1, '餐饮'), source(2, '日用百货'), source(3, '交通出行'), source(4, '未提供'),
      { ...source(5, '其他', 'INCOME'), incomeRule: 'YUEBAO_YIELD' },
    ])
    const fullCatalog = [...catalog, category(99, '理财', 'INCOME')]
    const initial = matchStatementCategories(parsed, fullCatalog)
    const local = matchStatementCategories(parsed, fullCatalog, new Map([[initial.find((match) => match.sourceCategory === '日用百货')!.key, 4]]))
    const drafts = { [parsed.rows[2].rowId]: { categoryTouched: true, categoryId: 2 } }
    const rows = materializeReviewRows(parsed, fullCatalog, [], drafts, local)
    expect(aiCategoryCandidates(local, rows, drafts)).toEqual([])
  })

  it('matches real parsed CSV columns without changing stable IDs or refund exclusion', async () => {
    const headers = ['交易时间','交易分类','交易对方','对方账号','商品说明','收/支','金额','收/付款方式','交易状态','交易订单号','商家订单号','备注']
    const file = new File([[headers,
      ['2026-09-01 12:00:00','餐饮美食','示例店','','午餐','支出','10.00','余额','交易成功','normal','order-normal',''],
      ['2026-09-01 13:00:00','餐饮美食','退款店','','午餐','支出','20.00','余额','交易关闭','expense','order-refund',''],
      ['2026-09-02 13:00:00','餐饮美食','退款店','','退款','不计收支','20.00','余额','退款成功','refund','order-refund',''],
    ].map((row) => row.join(',')).join('\r\n')], 'synthetic.csv')
    const parsed = await parseStatementFile(file, '11111111-1111-4111-8111-111111111111')
    const rows = materializeReviewRows(parsed, catalog, [], {})
    expect(rows.map((row) => row.syncId)).toEqual(parsed.rows.map((row) => row.syncId))
    expect(rows.map((row) => row.selected)).toEqual([true, false, false])
    expect(rows.map((row) => row.excludedByDefault)).toEqual([false, true, true])
    expect(rows[0].categoryId).toBe(1)
  })

  it('deduplicates WeChat bills by sanitized merchant and description clues while preserving WeChat red-packet matching', () => {
    const wechatRows: StatementSourceRow[] = [
      { ...source(1, '商户消费', 'EXPENSE'), provider: 'WECHAT', merchantName: '瑞幸咖啡', description: '生椰拿铁 订单202612019938123' },
      { ...source(2, '商户消费', 'EXPENSE'), provider: 'WECHAT', merchantName: '瑞幸咖啡', description: '生椰拿铁 订单202612028844221' },
      { ...source(3, '微信红包', 'INCOME'), provider: 'WECHAT', merchantName: '朋友', description: '/' },
    ]
    const parsed = statement(wechatRows, 'WECHAT')
    const fullCatalog = [...catalog, category(66, '红包', 'INCOME')]
    const matches = matchStatementCategories(parsed, fullCatalog)
    const coffee = matches.find((item) => item.sourceCategory.includes('瑞幸咖啡'))
    expect(coffee).toMatchObject({ sourceCategory: '瑞幸咖啡 · 生椰拿铁 订单', rowCount: 2, reason: 'unmatched' })
    expect(matches.find((item) => item.sourceCategory === '微信红包')).toMatchObject({ categoryId: 66, reason: 'alias' })
    const rows = materializeReviewRows(parsed, fullCatalog, [], {}, matches)
    expect(aiCategoryCandidates(matches, rows, {}).map((item) => item.sourceCategory)).toContain('瑞幸咖啡 · 生椰拿铁 订单')
  })
})
