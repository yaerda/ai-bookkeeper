import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InventoryEntryEditor } from './InventoryEntryEditor'
import { entry, people, stockQuote } from './fixtures.test-support'

beforeEach(() => vi.stubGlobal('window', { visualViewport: null }))
afterEach(() => vi.unstubAllGlobals())

describe('inventory editor removal entry point', () => {
  it('shows the lending direction explicitly while editing the unsigned amount', () => {
    const html = renderToStaticMarkup(<InventoryEntryEditor
      entry={entry({ assetClass: 'LENDING', lendingDirection: 'BORROWED', balance: '123.45' })}
      people={people} defaultPersonId={people[0].id} month="2026-09"
      onClose={() => {}} onSave={async () => {}} onQuote={async () => stockQuote} />)
    expect(html).toContain('拆借类型')
    expect(html).toContain('value="BORROWED" selected=""')
    expect(html).toContain('收储（计为负数）')
    expect(html).toContain('出借（计为正数）')
    expect(html).toContain('金额填写正数')
    expect(html).toContain('value="123.45"')
    expect(html).not.toContain('value="-123.45"')
  })

  it('uses supplied existing banks and keeps the bank name as editable free text', () => {
    const html = renderToStaticMarkup(<InventoryEntryEditor entry={entry({ channelType: 'BANK', channelName: '' })}
      people={people} bankNames={['招商银行', '示例银行:分行']} defaultPersonId={people[0].id}
      month="2026-09" onClose={() => {}} onSave={async () => {}} onQuote={async () => stockQuote} />)
    expect(html).toContain('placeholder="选择已有银行或输入银行名称"')
    expect(html).toContain('<datalist id="inventory-channel-options"><option value="招商银行"></option><option value="示例银行:分行"></option></datalist>')
    expect(html).not.toContain('工商银行')
    expect(html).toMatch(/<input list="inventory-channel-options"[^>]*value=""/)
  })

  it('does not inject default banks when no banks have been added', () => {
    const html = renderToStaticMarkup(<InventoryEntryEditor entry={entry({ channelType: 'BANK', channelName: '' })}
      people={people} defaultPersonId={people[0].id} month="2026-09"
      onClose={() => {}} onSave={async () => {}} onQuote={async () => stockQuote} />)
    expect(html).toContain('<datalist id="inventory-channel-options"></datalist>')
    expect(html).not.toContain('工商银行')
  })

  it('only offers removal for an existing item with an allowed callback', () => {
    const onRemove = vi.fn()
    const html = renderToStaticMarkup(<InventoryEntryEditor entry={entry()} people={people} defaultPersonId={people[0].id}
      month="2026-09" onClose={() => {}} onSave={async () => {}} onQuote={async () => stockQuote} onRemove={onRemove} />)
    expect(html).toContain('从本月移除')
    expect(html).toContain('type="button" class="danger-button inventory-remove-action"')
    expect(html).not.toContain('danger-link inventory-remove-action')
    expect(html).toContain('保存本月盘点')
    expect(onRemove).not.toHaveBeenCalled()
    const newItem = renderToStaticMarkup(<InventoryEntryEditor people={people} defaultPersonId={people[0].id}
      month="2026-09" onClose={() => {}} onSave={async () => {}} onQuote={async () => stockQuote} />)
    expect(newItem).not.toContain('从本月移除')
  })

  it('keeps the editor inert behind the confirmation rather than losing its draft', () => {
    const html = renderToStaticMarkup(<InventoryEntryEditor entry={entry()} people={people} defaultPersonId={people[0].id}
      month="2026-09" onClose={() => {}} onSave={async () => {}} onQuote={async () => stockQuote}
      onRemove={() => {}} removeDisabled suspended />)
    expect(html).toContain('inert=""')
    expect(html).toContain('aria-hidden="true"')
    expect(html).toMatch(/class="danger-button inventory-remove-action"[^>]*disabled=""/)
  })

  it('loads the saved note into an optional multiline field with the same maximum length', () => {
    const html = renderToStaticMarkup(<InventoryEntryEditor entry={entry({ note: '到期安排\n保留 🍊 <备注>' })}
      people={people} defaultPersonId={people[0].id} month="2026-09" onClose={() => {}}
      onSave={async () => {}} onQuote={async () => stockQuote} />)
    expect(html).toContain('备注（选填）')
    expect(html).toContain('<textarea rows="3" maxLength="300"')
    expect(html).toContain('到期安排\n保留 🍊 &lt;备注&gt;</textarea>')
    expect(html).toContain('aria-describedby="inventory-note-length"')
    expect(html).not.toContain('从本月移除')
  })
})
