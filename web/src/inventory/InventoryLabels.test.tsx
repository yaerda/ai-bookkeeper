import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { people } from './fixtures.test-support'
import { InventoryAssetTag, InventoryGroupAmounts, InventoryMemberBadge } from './InventoryLabels'

describe('inventory identification labels', () => {
  it('keeps the three category names and distinct theme selectors visible', () => {
    for (const [assetClass, label] of [
      ['DEPOSIT', '存款／现金'], ['WEALTH', '理财'], ['INVESTMENT', '投资／保险'],
    ] as const) {
      const html = renderToStaticMarkup(<InventoryAssetTag assetClass={assetClass} />)
      expect(html).toContain(`data-asset-class="${assetClass}"`)
      expect(html).toContain(label)
    }
  })

  it('identifies members with readable names and context, not only color', () => {
    const current = renderToStaticMarkup(<InventoryMemberBadge person={people[0]} current tone={0} />)
    expect(current).toContain(people[0].name)
    expect(current).toContain('本人')
    expect(current).toContain('data-member-tone="0"')
    const archived = renderToStaticMarkup(<InventoryMemberBadge person={{ ...people[1], name: '<Family>', active: false }} current={false} tone={1} />)
    expect(archived).toContain('&lt;Family&gt;')
    expect(archived).toContain('盘点专用')
    expect(archived).toContain('历史成员')
    expect(archived).toContain('data-member-tone="1"')
  })

  it('does not turn unvalued assets into zero and preserves separate original currencies', () => {
    const unknown = renderToStaticMarkup(<InventoryGroupAmounts group={{ key: 'group', label: 'Group', count: 1, unvalued: 1, totals: {} }} display="CNY" />)
    expect(unknown).toContain('待填写估值')
    expect(unknown).not.toContain('0.00')
    const original = renderToStaticMarkup(<InventoryGroupAmounts group={{ key: 'group', label: 'Group', count: 2, unvalued: 0, totals: { CNY: 100n, USD: 200n } }} display="ORIGINAL" />)
    expect(original).toContain('原币估值合计')
    expect(original).toContain('1.00')
    expect(original).toContain('2.00')
    expect(original).not.toContain('3.00')
  })
})
