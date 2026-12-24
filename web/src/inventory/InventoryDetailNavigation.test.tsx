import { createRef } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { InventoryDetailNavigation } from './InventoryDetailNavigation'
import { inventoryDetailNavigationItems } from './detailNavigation'
import { MASKED_AMOUNT, PresentationContext } from '../presentationMode'
import type { InventoryNavigationItem } from './InventoryDetailNavigation'
import type { InventoryGroup } from './calculations'
import { entry, people, rates } from './fixtures.test-support'
import { inventoryAssetSections } from './presentation'

const bank: InventoryGroup = { key: 'BANK:示例银行', label: '示例银行', count: 2, unvalued: 0, totals: { CNY: 12345n, USD: 5000n } }
const wallet: InventoryGroup = { key: 'WECHAT:电子钱包', label: '电子钱包', count: 1, unvalued: 0, totals: { CNY: 4200n } }
const entries: InventoryNavigationItem[] = [
  { id: 'one', assetClass: 'DEPOSIT', channelKey: bank.key, channelLabel: '银行／银行卡 · 示例银行', channelSummary: bank, carriedCount: 0 },
  { id: 'two', assetClass: 'DEPOSIT', channelKey: wallet.key, channelLabel: '微信 · 电子钱包', channelSummary: wallet, carriedCount: 0 },
  { id: 'bank-second-product', assetClass: 'DEPOSIT', channelKey: bank.key, channelLabel: '银行／银行卡 · 示例银行', channelSummary: bank, carriedCount: 0 },
]
const selection = { activeId: 'one', onActiveChange: () => {}, onSelectChannel: () => {} }

describe('channel-level inventory navigation', () => {
  it('highlights carried asset counts once per category-channel without counting confirmed products or other categories', () => {
    const sections = inventoryAssetSections([
      entry({ id: 'deposit-one', carried: true, sourceMonth: '2026-08' }),
      entry({ id: 'deposit-two', carried: true, sourceMonth: '2026-07' }),
      entry({ id: 'confirmed', carried: false }),
      entry({ id: 'wealth', assetClass: 'WEALTH', carried: true, sourceMonth: '2026-08' }),
      entry({ id: 'investment', assetClass: 'INVESTMENT', carried: false }),
    ], people, 'CNY', null)
    const items = inventoryDetailNavigationItems(sections, true)
    expect(items.map((item) => item.carriedCount)).toEqual([2, 2, 2, 1, 0])
    const html = renderToStaticMarkup(<InventoryDetailNavigation {...selection} region={createRef<HTMLDivElement>()}
      entries={items} displayCurrency="CNY" />)
    expect(html.match(/class="inventory-jump-pending"/g)).toHaveLength(2)
    expect(html).toContain('2 项待确认')
    expect(html).toContain('1 项待确认')
    expect(html).toContain('还有 <strong>3</strong> 项资产待确认')
    expect(html).toMatch(/class="inventory-navigation-heading"><div class="inventory-navigation-pending-total" data-pending="true"/)
    expect(html.indexOf('inventory-navigation-pending-total')).toBeLessThan(html.indexOf('inventory-detail-position'))
    expect(html).not.toContain('0 项待确认')
    expect(html).not.toContain('3 项待确认')
    expect(html).toContain(`aria-describedby="inventory-channel-total-${items[0].id} inventory-channel-pending-${items[0].id}"`)
  })

  it('updates pending highlights after confirmation and filtering while keeping them available during FX loading', () => {
    const pending = entry({ id: 'pending', carried: true, sourceMonth: '2026-08' })
    const before = inventoryDetailNavigationItems(inventoryAssetSections([pending], people, 'ORIGINAL', null), false)
    const html = renderToStaticMarkup(<InventoryDetailNavigation {...selection} region={createRef<HTMLDivElement>()}
      entries={before} displayCurrency="CNY" totalsState="loading" />)
    expect(html).toContain('合计换算中')
    expect(html).toContain('1 项待确认')
    expect(html).toContain('还有 <strong>1</strong> 项资产待确认')
    const confirmed = inventoryDetailNavigationItems(inventoryAssetSections([{ ...pending, carried: false }], people, 'CNY', null), true)
    expect(confirmed[0].carriedCount).toBe(0)
    const after = renderToStaticMarkup(<InventoryDetailNavigation {...selection} region={createRef<HTMLDivElement>()}
      entries={confirmed} displayCurrency="CNY" />)
    expect(after).not.toContain('inventory-jump-pending')
    expect(after).toContain('还有 <strong>0</strong> 项资产待确认')
    expect(after).toMatch(/class="inventory-navigation-pending-total" data-pending="false"/)
    expect(inventoryDetailNavigationItems([], true)).toEqual([])
  })

  it('matches each left-hand section total without merging the same Alipay channel across asset classes', () => {
    const sections = inventoryAssetSections([
      entry({ id: 'deposit', channelType: 'ALIPAY', channelName: '支付宝', balance: '100.00' }),
      entry({ id: 'deposit-product', channelType: 'ALIPAY', channelName: '支付宝', balance: '20.00' }),
      entry({ id: 'wealth', channelType: 'ALIPAY', channelName: '支付宝', assetClass: 'WEALTH', balance: '250.00' }),
      entry({ id: 'investment', channelType: 'ALIPAY', channelName: '支付宝', assetClass: 'INVESTMENT', balance: '400.00' }),
      entry({ id: 'lending', channelType: 'ALIPAY', channelName: '支付宝', assetClass: 'LENDING', lendingDirection: 'BORROWED', balance: '30.00' }),
    ], people, 'CNY', null)
    const items = inventoryDetailNavigationItems(sections, true)
    expect(items.map((item) => item.channelSummary?.totals.CNY)).toEqual([12000n, 12000n, 25000n, 40000n, -3000n])
    expect(items[0].channelSummary).toBe(sections[0].channels[0].summary)
    const html = renderToStaticMarkup(<InventoryDetailNavigation {...selection} region={createRef<HTMLDivElement>()}
      entries={items} activeId="lending" displayCurrency="CNY" />)
    expect(html.match(/class="inventory-detail-jump"/g)).toHaveLength(4)
    expect(html.match(/class="inventory-navigation-section-heading"/g)).toHaveLength(4)
    for (const [assetClass, label] of [['DEPOSIT', '存款／现金'], ['WEALTH', '理财'], ['INVESTMENT', '投资／保险'], ['LENDING', '拆借']]) {
      expect(html).toContain(`class="inventory-navigation-section-heading" data-asset-class="${assetClass}">${label}</div>`)
    }
    for (const amount of ['¥120.00', '¥250.00', '¥400.00', '-¥30.00']) {
      expect(html.match(new RegExp(`title="${amount}"`, 'g'))).toHaveLength(1)
    }
    expect(html).not.toContain('740.00')
    expect(html).not.toContain('data-jump-id="deposit-product"')
    expect(html).toMatch(/data-jump-id="lending"[^>]*data-asset-class="LENDING"[^>]*aria-current="true"/)
    expect(html).toContain('跳转到拆借 · 支付宝 · 支付宝渠道明细')
    expect(html).toContain('<strong>4</strong><small>/4</small>')
  })

  it('keeps category-scoped foreign amounts converted once and does not show fallback original amounts as converted totals', () => {
    const sections = inventoryAssetSections([
      entry({ id: 'deposit-usd', currency: 'USD', balance: '10.00' }),
      entry({ id: 'wealth-usd', currency: 'USD', assetClass: 'WEALTH', balance: '30.00' }),
    ], people, 'CNY', rates)
    expect(inventoryDetailNavigationItems(sections, true).map((item) => item.channelSummary?.totals.CNY)).toEqual([2000n, 6000n])
    expect(inventoryDetailNavigationItems(sections, false).every((item) => item.channelSummary === null)).toBe(true)
  })

  it('renders one channel row and one aggregate instead of a row for each product', () => {
    const html = renderToStaticMarkup(<InventoryDetailNavigation {...selection} region={createRef<HTMLDivElement>()}
      entries={entries} displayCurrency="CNY" />)
    expect(html).toContain('inventory-jump-copy')
    expect(html).toContain('示例银行')
    expect(html).toContain('电子钱包')
    expect(html.match(/class="inventory-detail-jump"/g)).toHaveLength(2)
    expect(html).toContain('aria-label="资产渠道快速定位"')
    expect(html).toContain('跳转到存款／现金 · 微信 · 电子钱包渠道明细')
    expect(html).toContain('<strong>1</strong><small>/2</small>')
    expect(html).not.toContain('data-jump-id="bank-second-product"')
    expect(html).not.toContain('inventory-navigation-total')
    expect(html).not.toContain('当前筛选资产合计')
    expect(html).toContain('<strong>银行／银行卡 · 示例银行</strong>')
    expect(html).toContain('<strong>微信 · 电子钱包</strong>')
    expect(html).toContain('aria-describedby="inventory-channel-total-one"')
    expect(html.match(/title="¥123.45"/g)).toHaveLength(1)
    expect(html).not.toContain('246.90')
    expect(html).toContain('42.00')
  })

  it('keeps original currencies separate and preserves unknown-valuation semantics', () => {
    const html = renderToStaticMarkup(<InventoryDetailNavigation {...selection} region={createRef<HTMLDivElement>()}
      entries={entries} displayCurrency="ORIGINAL" />)
    expect(html).toContain('123.45')
    expect(html).toContain('50.00')
    expect(html).not.toContain('173.45')
    const unknown = renderToStaticMarkup(<InventoryDetailNavigation {...selection} region={createRef<HTMLDivElement>()}
      entries={entries.map((item) => ({ ...item, channelSummary: item.channelSummary ? {
        ...item.channelSummary, unvalued: item.channelSummary.count, totals: {},
      } : null }))} displayCurrency="CNY" />)
    expect(unknown).toContain('待填写估值')
    expect(unknown).not.toContain('0.00')
  })

  it('masks locator totals and their amount tooltips in presentation mode', () => {
    const html = renderToStaticMarkup(<PresentationContext.Provider value={{ enabled: true, warning: '', cycle: 1, toggle: () => {} }}>
      <InventoryDetailNavigation {...selection} region={createRef<HTMLDivElement>()} entries={entries} displayCurrency="ORIGINAL" />
    </PresentationContext.Provider>)
    expect(html).toContain(MASKED_AMOUNT)
    expect(html).not.toContain('123.45')
    expect(html).not.toContain('50.00')
    expect(html).not.toContain('42.00')
    expect(html).toContain('示例银行')
  })

  it('reports an unavailable channel total instead of displaying zero', () => {
    const html = renderToStaticMarkup(<InventoryDetailNavigation {...selection} region={createRef<HTMLDivElement>()}
      entries={entries.map((item) => ({ ...item, channelSummary: null }))} displayCurrency="CNY" />)
    expect(html).toContain('渠道合计暂不可用')
    expect(html).not.toContain('0.00')
  })

  it.each(['loading', 'unavailable'] as const)('does not substitute original currencies while conversion is %s', (totalsState) => {
    const html = renderToStaticMarkup(<InventoryDetailNavigation {...selection} region={createRef<HTMLDivElement>()}
      entries={entries.map((item) => ({ ...item, channelSummary: null }))} displayCurrency="CNY" totalsState={totalsState} />)
    expect(html).toContain(totalsState === 'loading' ? '合计换算中' : '合计待汇率')
    expect(html).not.toContain('123.45')
    expect(html).not.toContain('50.00')
    expect(html).not.toContain('0.00')
  })

  it('selects the channel containing the centered asset even when it is not the first product', () => {
    const html = renderToStaticMarkup(<InventoryDetailNavigation region={createRef<HTMLDivElement>()}
      {...selection} entries={entries} activeId="bank-second-product" displayCurrency="CNY" />)
    expect(html).toMatch(/data-jump-id="one"[^>]*aria-current="true"[^>]*tabindex="0"/)
    expect(html).toMatch(/data-jump-id="two"[^>]*tabindex="-1"/)
    expect(html).not.toContain('data-jump-id="bank-second-product"')
  })

  it('collapses a single channel with multiple products into one clickable amount without double counting', () => {
    const items = [entries[0], { ...entries[0], id: 'another-product' }]
    const html = renderToStaticMarkup(<InventoryDetailNavigation {...selection} region={createRef<HTMLDivElement>()}
      entries={items} displayCurrency="CNY" />)
    expect(html.match(/class="inventory-detail-jump"/g)).toHaveLength(1)
    expect(html.match(/class="inventory-jump-channel-total"/g)).toHaveLength(1)
    expect(html.match(/aria-describedby="inventory-channel-total-one"/g)).toHaveLength(1)
    expect(html).toContain('<strong>1</strong><small>/1</small>')
    expect(html).toContain('data-jump-channel="BANK:示例银行"')
    expect(html).not.toContain('another-product')
    expect(html).not.toContain('246.90')
  })

  it('distinguishes equal channel names across types and deduplicates pending FX messages', () => {
    const items: InventoryNavigationItem[] = [
      { ...entries[0], channelSummary: null },
      { ...entries[0], id: 'same', channelSummary: null },
      { ...entries[0], id: 'different-type', channelKey: 'OTHER:示例银行', channelLabel: '其他渠道 · 示例银行', channelSummary: null },
    ]
    const html = renderToStaticMarkup(<InventoryDetailNavigation {...selection} region={createRef<HTMLDivElement>()}
      entries={items} displayCurrency="CNY" totalsState="loading" />)
    expect(html.match(/合计换算中/g)).toHaveLength(2)
    expect(html).toContain('id="inventory-channel-total-different-type"')
    expect(html).not.toContain('id="inventory-channel-total-same"')
    expect(html.match(/class="inventory-detail-jump"/g)).toHaveLength(2)
    expect(html).toContain('银行／银行卡 · 示例银行')
    expect(html).toContain('其他渠道 · 示例银行')
  })

  it('keeps a negative channel net amount signed and never adds it again for repeated products', () => {
    const negative = { ...bank, totals: { CNY: -12345n } }
    const html = renderToStaticMarkup(<InventoryDetailNavigation {...selection} region={createRef<HTMLDivElement>()}
      entries={[{ ...entries[0], channelSummary: negative }, { ...entries[2], channelSummary: negative }]} displayCurrency="CNY" />)
    expect(html.match(/title="-¥123.45"/g)).toHaveLength(1)
    expect(html).not.toContain('246.90')
    expect(html.match(/class="inventory-detail-jump"/g)).toHaveLength(1)
  })

  it('uses the new first visible product and aggregate after filtering or reordering', () => {
    const html = renderToStaticMarkup(<InventoryDetailNavigation {...selection} region={createRef<HTMLDivElement>()}
      entries={[entries[1], { ...entries[2], channelSummary: { ...bank, count: 1, totals: { CNY: 9900n } } }]}
      activeId="bank-second-product" displayCurrency="CNY" />)
    expect(html).toContain('<strong>2</strong><small>/2</small>')
    expect(html).toMatch(/data-jump-id="bank-second-product"[^>]*aria-current="true"/)
    expect(html).toContain('99.00')
    expect(html).not.toContain('123.45')
  })

  it('disables both pointer and keyboard channel jumps while inventory is busy', () => {
    const html = renderToStaticMarkup(<InventoryDetailNavigation {...selection} region={createRef<HTMLDivElement>()}
      entries={entries} displayCurrency="CNY" disabled />)
    expect(html.match(/class="inventory-detail-jump" disabled=""/g)).toHaveLength(2)
    expect(html).not.toContain('tabindex="0"')
  })
})
