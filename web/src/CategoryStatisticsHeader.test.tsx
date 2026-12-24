import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CategoryStatisticsHeader } from './CategoryStatisticsHeader'

describe('category statistics header pill', () => {
  it('places one compact income action beside the expense heading and retains the unlock hint', () => {
    const html = renderToStaticMarkup(<CategoryStatisticsHeader type="EXPENSE" canViewIncome={false}
      switching={false} hasLedger onTypeChange={() => {}} onManage={() => {}} />)
    expect(html).toContain('category-statistics-heading"><h2>支出分类</h2><button')
    expect(html).toContain('category-type-pill to-income')
    expect(html).toContain('切换到收入分类与趋势（需解锁）')
    expect(html).toContain('管理分类')
    expect(html).not.toContain('category-type-switch')
    expect(html.match(/class="category-type-pill/g)).toHaveLength(1)
  })

  it('offers expense as the next action when income is selected', () => {
    const html = renderToStaticMarkup(<CategoryStatisticsHeader type="INCOME" canViewIncome
      switching={false} hasLedger onTypeChange={() => {}} onManage={() => {}} />)
    expect(html).toContain('<h2>收入分类</h2>')
    expect(html).toContain('category-type-pill to-expense')
    expect(html).toContain('切换到支出分类与趋势')
    expect(html).not.toContain('需解锁')
  })

  it('disables the switch during access checks without inventing a separate privacy state', () => {
    const html = renderToStaticMarkup(<CategoryStatisticsHeader type="EXPENSE" canViewIncome
      switching hasLedger={false} onTypeChange={() => {}} onManage={() => {}} />)
    expect(html).toMatch(/class="category-type-pill to-income"[^>]*disabled=""/)
    expect(html).toContain('<button class="small-button" disabled="">管理分类</button>')
    expect(html).not.toContain('需解锁')
  })
})
