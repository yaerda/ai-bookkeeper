import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CategorySummaryChart, ExpenseCategoryChart } from './ExpenseCategoryChart'

describe('expense category chart content', () => {
  it('labels category segments and lists every amount in the matching legend', () => {
    const categories = Array.from({ length: 9 }, (_, index) => ({
      name: `分类${index + 1}`, amount: (index + 1) * 10, percentage: (index + 1) / 45 * 100,
    }))
    const html = renderToStaticMarkup(<ExpenseCategoryChart
      categories={categories} catalog={[]} transactions={[]} total={450} onSelect={() => {}} onSelectTotal={() => {}}
    />)
    expect(html.match(/class="expense-donut-segment"/g)).toHaveLength(9)
    expect(html.match(/class="category-stat"/g)).toHaveLength(9)
    expect(html).toContain('分类9')
    expect(html).toContain('¥90.00')
    expect(html).toContain('¥450.00')
    expect(html).toContain('查看明细')
    expect(html).toContain('<button type="button" class="expense-donut-total" aria-label="查看本月支出全部明细">')
    expect(html).toContain('查看全部明细')
  })

  it('has an honest empty state instead of a decorative 76 percent ring', () => {
    const html = renderToStaticMarkup(<ExpenseCategoryChart
      categories={[]} catalog={[]} transactions={[]} total={0} onSelect={() => {}} onSelectTotal={() => {}}
    />)
    expect(html).toContain('暂无支出')
    expect(html).not.toContain('class="expense-donut-segment"')
    expect(html).not.toContain('class="category-stat"')
    expect(html).not.toContain('76%')
  })

  it('does not render income names, totals, percentages or tooltips before unlocking', () => {
    const html = renderToStaticMarkup(<CategorySummaryChart type="INCOME" canViewIncome={false}
      categories={[{ name: 'PRIVATE_INCOME_CATEGORY', amount: 987.65, percentage: 100 }]}
      catalog={[]} transactions={[]} total={987.65} onSelect={() => {}} onSelectTotal={() => {}}
      onRequestSensitive={() => {}} />)
    expect(html).toContain('解锁收入分类')
    expect(html).not.toContain('PRIVATE_INCOME_CATEGORY')
    expect(html).not.toContain('987.65')
    expect(html).not.toContain('data-category')
    expect(html).not.toContain('<title>')
    expect(html).not.toContain('暂无收入')
    expect(html).not.toContain('查看本月收入全部明细')
  })

  it('uses income labels and amounts when the shared privacy window is unlocked', () => {
    const html = renderToStaticMarkup(<CategorySummaryChart type="INCOME" canViewIncome
      categories={[{ name: '红包', amount: 80, percentage: 100 }]}
      catalog={[]} transactions={[]} total={80} onSelect={() => {}} onSelectTotal={() => {}} />)
    expect(html).toContain('收入分类金额分布')
    expect(html).toContain('本月收入合计')
    expect(html).toContain('¥80.00')
    expect(html).toContain('红包')
    expect(html).not.toContain('本月支出')
    expect(html).toContain('<button type="button" class="expense-donut-total" aria-label="查看本月收入全部明细">')
  })
})
