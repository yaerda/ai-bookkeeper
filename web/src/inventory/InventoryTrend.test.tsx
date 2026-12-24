import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { InventoryTrendPlot } from './InventoryTrend'
import { MASKED_AMOUNT, PresentationContext } from '../presentationMode'
import type { AssetTrendPoint } from './history'

function point(month: string, value: bigint | null, overrides: Partial<AssetTrendPoint> = {}): AssetTrendPoint {
  const amount = { value, count: 1, confirmed: 1, carried: 0, unvalued: 0, needsRate: false }
  return { month, ...amount, hasData: true, channels: [{ ...amount, channelType: 'BANK' }], ...overrides }
}

describe('inventory bar trend', () => {
  it('renders proportional bars and leaves unavailable values as gaps', () => {
    const html = renderToStaticMarkup(<InventoryTrendPlot points={[
      point('2026-06', 10000n),
      point('2026-07', 5000n, { confirmed: 0, carried: 1 }),
      point('2026-08', 0n),
      point('2026-09', null, { needsRate: true }),
    ]} currency="CNY" selectedMonth="2026-09" disabled={false} onMonth={() => {}} />)
    expect(html.match(/class="inventory-trend-outline/g)).toHaveLength(3)
    expect(html).toContain('inventory-trend-outline pending')
    expect(html.match(/class="inventory-trend-total"/g)).toHaveLength(3)
    expect(html).toContain('>¥100.00</text>')
    expect(html).toContain('>¥50.00</text>')
    expect(html).toContain('height="122"')
    expect(html).toContain('height="61"')
    expect(html).toContain('height="2"')
    expect(html).toContain('缺少参考汇率')
    expect(html).not.toContain('inventory-trend-line')
    expect(html).not.toContain('inventory-trend-dot')
  })

  it('draws channel segments on both sides of zero while labelling the net total', () => {
    const positive = point('2026-09', 20000n).channels[0]
    const negative = { ...positive, value: -10000n, channelType: 'OTHER' as const }
    const html = renderToStaticMarkup(<InventoryTrendPlot points={[
      point('2026-09', 10000n, { channels: [positive, negative], count: 2 }),
      point('2026-10', -10000n),
    ]} currency="CNY" selectedMonth="2026-09" disabled={false} onMonth={() => {}} />)
    expect(html.match(/class="inventory-trend-segment inventory-channel-color"/g)).toHaveLength(3)
    expect(html).toContain('data-channel-type="BANK"')
    expect(html).toContain('data-channel-type="OTHER"')
    expect(html).toContain('>¥100.00</text>')
    expect(html).toContain('>-¥100.00</text>')
    expect(html).toContain('其他渠道：-¥100.00')
    expect(html).toContain('inventory-trend-zero-line')
    expect(html).not.toMatch(/height="-/)
    expect(html).not.toContain('NaN')
  })

  it('shows signed comparison differences, never substituting missing or unvalued baselines with zero', () => {
    const html = renderToStaticMarkup(<InventoryTrendPlot points={[point('2026-09', 12345n)]}
      baselinePoints={[point('2026-08', 10000n), point('2025-09', 15000n)]}
      comparisons={['MOM', 'YOY']} currency="CNY" selectedMonth="2026-09" disabled={false} onMonth={() => {}} />)
    expect(html).toContain('环比 +¥23.45')
    expect(html).toContain('同比 -¥26.55')
    const unavailable = renderToStaticMarkup(<InventoryTrendPlot points={[point('2026-09', 12345n)]}
      baselinePoints={[point('2026-08', 10000n, { unvalued: 1 })]}
      comparisons={['MOM', 'YOY']} currency="CNY" selectedMonth="2026-09" disabled={false} onMonth={() => {}} />)
    expect(unavailable).toContain('环比 —')
    expect(unavailable).toContain('同比 —')
    expect(unavailable).toContain('暂无可比盘点')
    expect(unavailable).toContain('估值不完整')
    expect(unavailable).not.toContain('+¥123.45')
  })

  it('retains keyboard month navigation and masks displayed amounts in presentation mode', () => {
    const html = renderToStaticMarkup(<PresentationContext.Provider value={{ enabled: true, warning: '', cycle: 0, toggle: () => {} }}>
      <InventoryTrendPlot points={[point('2026-09', -12345n)]} currency="CNY" selectedMonth="2026-09" disabled onMonth={() => {}}
        baselinePoints={[point('2026-08', 100n), point('2025-09', 15000n)]} comparisons={['MOM', 'YOY']} />
    </PresentationContext.Provider>)
    expect(html).toContain('role="button"')
    expect(html).toContain('aria-disabled="true"')
    expect(html).toContain('tabindex="-1"')
    expect(html).toContain(MASKED_AMOUNT)
    expect(html).not.toContain('123.45')
    expect(html).not.toContain('124.45')
    expect(html).not.toContain('273.45')
    expect(html).not.toContain(`-${MASKED_AMOUNT}`)
  })
})
