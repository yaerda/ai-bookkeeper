import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { LedgerCategory } from '../types'
import { StatementCategoryMapping } from './StatementCategoryMapping'

const categories: LedgerCategory[] = [
  { id: 1, name: '餐饮', type: 'EXPENSE', icon: 'tag', color: '#123456', sortOrder: 1, isSystem: true },
  { id: 2, name: '工资', type: 'INCOME', icon: 'tag', color: '#123456', sortOrder: 1, isSystem: true },
]
describe('source-category batch mapping UI', () => {
  it('shows one choice for repeated source categories with only same-type targets', () => {
    const html = renderToStaticMarkup(<StatementCategoryMapping categories={categories} disabled={false} onChange={() => {}}
      matches={[{ key: 'food-expense', sourceCategory: '餐饮美食', type: 'EXPENSE', rowCount: 25, categoryId: 1, reason: 'alias' }]} />)
    expect(html.match(/<select/g)).toHaveLength(1)
    expect(html).toContain('25 行')
    expect(html).toContain('规则匹配')
    expect(html).toContain('<option value="1" selected="">餐饮</option>')
    expect(html).not.toContain('>工资</option>')
  })
  it('makes ambiguous and untyped groups explicit rather than pretending they are matched', () => {
    const html = renderToStaticMarkup(<StatementCategoryMapping categories={categories} disabled={false} onChange={() => {}}
      matches={[
        { key: 'unknown', sourceCategory: '未知', type: 'EXPENSE', rowCount: 2, categoryId: null, reason: 'ambiguous' },
        { key: 'untyped', sourceCategory: '转账', type: null, rowCount: 3, categoryId: null, reason: 'untyped' },
      ]} />)
    expect(html).toContain('多个候选，请选择')
    expect(html).toContain('先在表格确定收支')
    expect(html).toContain('disabled=""')
    expect(html).toContain('冻结内容')
  })

  it('prominently identifies income vs expense catalogs even when source labels are identical', () => {
    const html = renderToStaticMarkup(<StatementCategoryMapping categories={categories} ignoredRows={2} disabled={false} onChange={() => {}}
      matches={[
        { key: 'traffic-out', sourceCategory: '交通出行', type: 'EXPENSE', rowCount: 3, categoryId: null, reason: 'unmatched' },
        { key: 'traffic-in', sourceCategory: '交通出行', type: 'INCOME', rowCount: 1, categoryId: null, reason: 'unmatched' },
      ]} />)
    expect(html).toContain('statement-category-kind expense">支出分类')
    expect(html).toContain('statement-category-kind income">收入分类')
    expect(html).toContain('请选择支出分类')
    expect(html).toContain('请选择收入分类')
    expect(html).toContain('已排除的退款不需要补选收入分类')
    const selects = [...html.matchAll(/<select\b[^>]*>(.*?)<\/select>/g)].map((match) => match[1])
    expect(selects[0]).toContain('>餐饮</option>')
    expect(selects[0]).not.toContain('>工资</option>')
    expect(selects[1]).toContain('>工资</option>')
    expect(selects[1]).not.toContain('>餐饮</option>')
  })
})
