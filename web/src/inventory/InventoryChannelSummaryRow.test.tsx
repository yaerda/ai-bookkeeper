import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { InventoryChannelDifferenceCells, InventoryChannelSummaryGroup, InventoryChannelSummaryRow } from './InventoryChannelSummaryRow'
import { inventoryGroups } from './calculations'
import { entry, people } from './fixtures.test-support'
import { inventoryChannelDifferences, inventoryChannelTypeGroups } from './presentation'
import { MASKED_AMOUNT, PresentationContext } from '../presentationMode'

describe('subtle clickable channel summary rows', () => {
  it('shows signed month-on-month totals for the type and the same comparison cells for specific channels', () => {
    const current = [entry({ channelType: 'BANK', channelName: '甲', balance: '120.00' }),
      entry({ channelType: 'BANK', channelName: '乙', balance: '80.00' })]
    const previous = [entry({ channelType: 'BANK', channelName: '甲', balance: '100.00' }),
      entry({ channelType: 'BANK', channelName: '乙', balance: '100.00' })]
    const group = inventoryChannelTypeGroups(inventoryGroups(current, people, 'CHANNEL', 'CNY', null), 'CNY')[0]
    const differences = inventoryChannelDifferences(current, previous, 'CNY', null, null)
    const type = renderToStaticMarkup(<table><InventoryChannelSummaryGroup group={group} columns={['CNY']}
      differences={differences} comparisonReason="" disabled={false} onSelect={() => {}} /></table>)
    expect(type).toContain('class="inventory-summary-difference" title="¥0.00">¥0.00')
    for (const [groupKey, amount] of [['BANK:甲', '+¥20.00'], ['BANK:乙', '-¥20.00']]) {
      const html = renderToStaticMarkup(<table><tbody><InventoryChannelSummaryRow groupKey={groupKey} label={groupKey}
        disabled={false} onSelect={() => {}}>
        <InventoryChannelDifferenceCells groupKey={groupKey} columns={['CNY']} differences={differences} comparisonReason="" />
      </InventoryChannelSummaryRow></tbody></table>)
      expect(html).toContain(`title="${amount}">${amount}`)
    }
  })

  it('explains unavailable comparisons rather than showing a fabricated zero', () => {
    const html = renderToStaticMarkup(<table><tbody><tr><InventoryChannelDifferenceCells
      groupKey="BANK:甲" columns={['CNY']} comparisonReason="暂无可比盘点" /></tr></tbody></table>)
    expect(html).toContain('title="暂无可比盘点">—')
    expect(html).not.toContain('¥0.00')
  })

  it('masks both compact difference amounts and full precision titles in presentation mode', () => {
    const differences = inventoryChannelDifferences([entry({ balance: '12345.67' })], [entry({ balance: '0.00' })], 'CNY', null, null)
    const html = renderToStaticMarkup(<PresentationContext.Provider value={{ enabled: true, warning: '', cycle: 0, toggle: () => {} }}>
      <table><tbody><tr><InventoryChannelDifferenceCells groupKey="WECHAT" columns={['CNY']}
        differences={differences} comparisonReason="" /></tr></tbody></table>
    </PresentationContext.Provider>)
    expect(html).toContain(`title="${MASKED_AMOUNT}">${MASKED_AMOUNT}`)
    expect(html).not.toContain('12,345.67')
    expect(html).not.toContain('1.23w')
  })

  it('starts with type totals only and an accessible collapsed disclosure', () => {
    const group = inventoryChannelTypeGroups(inventoryGroups([
      entry({ channelType: 'BANK', channelName: '银行甲', balance: '100.00' }),
      entry({ channelType: 'BANK', channelName: '银行乙', balance: '250.00' }),
    ], people, 'CHANNEL', 'CNY', null), 'CNY')[0]
    const html = renderToStaticMarkup(<table><InventoryChannelSummaryGroup group={group} columns={['CNY']}
      disabled={false} onSelect={() => {}} /></table>)
    expect(html.match(/<tr /g)).toHaveLength(1)
    expect(html).toContain('scope="rowgroup"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('展开银行／银行卡具体渠道')
    expect(html).toContain('2 个渠道')
    expect(html).toContain('350.00')
    expect(html).not.toContain('银行甲')
    expect(html).not.toContain('银行乙')
  })

  it('masks collapsed aggregates and blocks toggling while busy', () => {
    const group = inventoryChannelTypeGroups(inventoryGroups([
      entry({ channelType: 'BANK', channelName: '银行甲', balance: '123.45' }),
    ], people, 'CHANNEL', 'CNY', null), 'CNY')[0]
    const html = renderToStaticMarkup(<PresentationContext.Provider value={{ enabled: true, warning: '', cycle: 0, toggle: () => {} }}>
      <table><InventoryChannelSummaryGroup group={group} columns={['CNY']} disabled onSelect={() => {}} /></table>
    </PresentationContext.Provider>)
    expect(html).toContain(MASKED_AMOUNT)
    expect(html).not.toContain('123.45')
    expect(html).toMatch(/class="inventory-summary-jump inventory-summary-toggle" disabled=""/)
  })

  it('puts the click handler on the whole row and retains a plain native keyboard control', () => {
    const onSelect = vi.fn()
    const row = InventoryChannelSummaryRow({ groupKey: 'BANK:test', label: '测试银行', disabled: false, onSelect,
      children: <><td>100.00</td><td>2</td></> })
    expect(row.type).toBe('tr')
    expect(row.props.onClick).toBe(onSelect)
    const html = renderToStaticMarkup(<table><tbody>{row}</tbody></table>)
    expect(html).toContain('class="inventory-summary-row" aria-disabled="false"')
    expect(html).toContain('type="button" class="inventory-summary-jump"')
    expect(html).toContain('aria-label="查看测试银行明细"')
    expect(html).toContain('<td>100.00</td><td>2</td>')
    expect(html).not.toContain('small-button')
    expect(html).not.toContain('↗')
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('blocks both row and keyboard activation while inventory is busy', () => {
    const row = InventoryChannelSummaryRow({ groupKey: 'BANK:test', label: '测试银行', disabled: true,
      onSelect: vi.fn(), children: <td>100.00</td> })
    expect(row.props.onClick).toBeUndefined()
    const html = renderToStaticMarkup(<table><tbody>{row}</tbody></table>)
    expect(html).toContain('aria-disabled="true"')
    expect(html).toMatch(/class="inventory-summary-jump"[^>]*disabled=""/)
  })
})
