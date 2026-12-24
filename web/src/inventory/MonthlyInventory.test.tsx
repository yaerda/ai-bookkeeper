import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BookkeeperApi } from '../api'
import { InventoryUsageNotes, MonthlyInventory } from './MonthlyInventory'
import { grantToken, ledgerId } from './fixtures.test-support'

function renderWorkspace(month: string, role: 'OWNER' | 'EDITOR' | 'VIEWER' = 'OWNER') {
  return renderToStaticMarkup(<MonthlyInventory
    api={new BookkeeperApi('https://api.example.invalid', async () => 'fixture-token', () => role)}
    accountId="fixture-account" ledgerId={ledgerId} month={month} onMonthChange={() => {}}
    grant={{ token: grantToken, expiresAt: new Date(Date.now() + 300000).toISOString() }}
    sessionKey={1} expiresAt={Date.now() + 300000} monotonicExpiresAt={performance.now() + 300000}
    currentDisplayName="测试成员" role={role} onLocked={() => {}}
  />)
}

describe('compact inventory controls', () => {
  it('keeps month navigation and the protected add action in one toolbar without repeated introductory text', () => {
    const html = renderWorkspace('2026-09')
    expect(html).toContain('class="inventory-toolbar"><div class="inventory-month-controls"')
    expect(html).toContain('type="month" aria-label="盘点月份"')
    expect(html).toContain('aria-label="上一个盘点月"')
    expect(html).toContain('aria-label="下一个盘点月"')
    expect(html.match(/<svg aria-hidden="true" viewBox="0 0 20 20"/g)).toHaveLength(2)
    expect(html).not.toContain('<span>月份</span>')
    expect(html).toContain('aria-label="回到本月"')
    expect(html).toContain('role="timer"')
    expect(html).toContain('<button class="primary" disabled="">＋ 新增资产</button>')
    expect(html).not.toContain('2026-09 月度盘点')
    expect(html).not.toContain('余额按月独立保存；')
    expect(html).not.toContain('概览单位：')
    expect(html).toContain('aria-label="正在加载月度盘点" aria-busy="true"')
    expect(html).not.toContain('inventory-loading-toolbar')
  })

  it('retains the supported month boundaries and viewer restrictions', () => {
    const first = renderWorkspace('1900-01', 'VIEWER')
    expect(first).toMatch(/aria-label="上一个盘点月" disabled=""/)
    expect(first).not.toContain('新增资产')
    expect(first).not.toContain('盘点成员')
    expect(renderWorkspace('2200-12')).toMatch(/aria-label="下一个盘点月" disabled=""/)
  })

  it('keeps essential explanations available in a native disclosure that starts collapsed', () => {
    const html = renderToStaticMarkup(<InventoryUsageNotes rateSource="ECB reference rates via Frankfurter v1" />)
    expect(html).toContain('<details class="inventory-help"><summary>说明</summary>')
    expect(html).not.toMatch(/<details[^>]*\bopen/)
    expect(html).toContain('切月会清空未保存编辑')
    expect(html).toContain('不会延长隐私展示时间')
    expect(html).toContain('k = 千、w = 万')
    expect(html).toContain('保险现金流不计入资产余额')
    expect(html).toContain('ECB reference rates via Frankfurter v1')
    expect(html).toContain('非实时成交价')
  })

  it('does not invent an exchange-rate source when conversion is not needed', () => {
    expect(renderToStaticMarkup(<InventoryUsageNotes />)).not.toContain('参考汇率来源')
  })
})
