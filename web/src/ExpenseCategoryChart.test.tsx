import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ExpenseCategoryChart } from './ExpenseCategoryChart'

describe('expense category chart content', () => {
  it('labels category segments and lists every amount in the matching legend', () => {
    const categories = Array.from({ length: 9 }, (_, index) => ({
      name: `分类${index + 1}`, amount: (index + 1) * 10, percentage: (index + 1) / 45 * 100,
    }))
    const html = renderToStaticMarkup(<ExpenseCategoryChart
      categories={categories} catalog={[]} transactions={[]} total={450} onSelect={() => {}}
    />)
    expect(html.match(/class="expense-donut-segment"/g)).toHaveLength(9)
    expect(html.match(/class="category-stat"/g)).toHaveLength(9)
    expect(html).toContain('分类9')
    expect(html).toContain('¥90.00')
    expect(html).toContain('¥450.00')
    expect(html).toContain('查看明细')
  })

  it('has an honest empty state instead of a decorative 76 percent ring', () => {
    const html = renderToStaticMarkup(<ExpenseCategoryChart
      categories={[]} catalog={[]} transactions={[]} total={0} onSelect={() => {}}
    />)
    expect(html).toContain('暂无支出')
    expect(html).not.toContain('class="expense-donut-segment"')
    expect(html).not.toContain('class="category-stat"')
    expect(html).not.toContain('76%')
  })
})
