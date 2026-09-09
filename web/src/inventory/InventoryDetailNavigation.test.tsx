import { createRef } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { InventoryDetailNavigation } from './InventoryDetailNavigation'

describe('descriptive inventory navigation', () => {
  it('renders project, channel and member names instead of a numbers-only rail', () => {
    const html = renderToStaticMarkup(<InventoryDetailNavigation region={createRef<HTMLDivElement>()} entries={[
      { id: 'one', name: '余额', channelName: '示例银行', personName: '成员甲', assetClass: 'DEPOSIT' },
      { id: 'two', name: '余额', channelName: '电子钱包', personName: '成员乙', assetClass: 'WEALTH' },
    ]} />)
    expect(html).toContain('inventory-jump-copy')
    expect(html).toContain('示例银行')
    expect(html).toContain('电子钱包')
    expect(html).toContain('成员甲')
    expect(html).toContain('成员乙')
    expect(html).toContain('跳转到第 2 项：电子钱包，余额，成员乙')
  })
})
