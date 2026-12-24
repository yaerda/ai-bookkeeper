import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { InventoryLoadingState, InventoryTrendLoadingState } from './InventoryLoadingState'
import { InventoryHeaderContext } from './inventoryHeader'

describe('inventory loading placeholders', () => {
  it('reserves three global filters, totals, trend and entries without fabricating financial values or controls', () => {
    const html = renderToStaticMarkup(<InventoryLoadingState />)
    expect(html).toContain('aria-label="正在加载月度盘点" aria-busy="true"')
    expect(html).toContain('aria-hidden="true"')
    expect(html).toContain('inventory-loading-toolbar')
    expect(html.match(/class="inventory-skeleton-field"/g)).toHaveLength(3)
    expect(html).toContain('inventory-skeleton-summary')
    expect(html).toContain('inventory-skeleton-plot')
    expect(html).toContain('inventory-loading-entries')
    expect(html).not.toMatch(/<(?:input|button|select)\b/)
    expect(html).not.toContain('0.00')
    expect(html).not.toContain('¥')
  })

  it('does not duplicate the month toolbar once the module has loaded', () => {
    const html = renderToStaticMarkup(<InventoryLoadingState withToolbar={false} />)
    expect(html).not.toContain('inventory-loading-toolbar')
    expect(html).toContain('inventory-loading-filters')
  })

  it('leaves header placeholders out of the body when a dialog provides header targets', () => {
    const html = renderToStaticMarkup(<InventoryHeaderContext.Provider value={{ navigation: null, actions: null }}>
      <InventoryLoadingState />
    </InventoryHeaderContext.Provider>)
    expect(html).not.toContain('inventory-loading-toolbar')
    expect(html).not.toContain('inventory-header-skeleton-navigation')
    expect(html).toContain('inventory-loading-filters')
  })

  it('retains a dedicated asynchronous trend placeholder instead of rendering an empty zero chart', () => {
    const html = renderToStaticMarkup(<InventoryTrendLoadingState />)
    expect(html).toContain('class="inventory-trend-placeholder"')
    expect(html).toContain('aria-label="正在加载资产趋势" aria-busy="true"')
    expect(html).toContain('正在读取月度快照')
    expect(html).not.toContain('<svg')
    expect(html).not.toContain('0.00')
  })
})
