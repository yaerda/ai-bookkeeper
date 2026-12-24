import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InventoryDialog, InventoryEntryLauncher } from './InventoryEntryLauncher'

const props = {
  ledgerName: 'Fixture ledger',
  unlocked: false,
  open: false,
  onOpen: vi.fn(),
  onClose: vi.fn(),
  onHide: vi.fn(),
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('window', {})
})
afterEach(() => vi.unstubAllGlobals())

describe('compact inventory entry', () => {
  it.each([false, true])('does not mount inventory until opened, even when unlocked=%s', (unlocked) => {
    const Workspace = vi.fn(() => <div>Protected inventory</div>)
    const html = renderToStaticMarkup(<InventoryEntryLauncher {...props} unlocked={unlocked} disabled={false}>
      <Workspace />
    </InventoryEntryLauncher>)
    expect(html).toContain('月度盘点')
    expect(html).toContain('aria-haspopup="dialog"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('role="dialog"')
    expect(html).not.toContain('Protected inventory')
    expect(Workspace).not.toHaveBeenCalled()
    expect(props.onOpen).not.toHaveBeenCalled()
  })

  it('disables the entry without a selected ledger', () => {
    const html = renderToStaticMarkup(<InventoryEntryLauncher {...props} disabled>
      <div>Protected inventory</div>
    </InventoryEntryLauncher>)
    expect(html).toContain('disabled=""')
    expect(html).not.toContain('role="dialog"')
  })

  it('does not render a locked confirmation screen or mount protected children', () => {
    const Workspace = vi.fn(() => <div>Protected inventory</div>)
    const html = renderToStaticMarkup(<InventoryDialog {...props}>
      <Workspace />
    </InventoryDialog>)
    expect(html).toBe('')
    expect(Workspace).not.toHaveBeenCalled()
    expect(props.onOpen).not.toHaveBeenCalled()
  })

  it('keeps the entry disabled while preparing access and never shows the old confirmation', () => {
    const html = renderToStaticMarkup(<InventoryEntryLauncher {...props} disabled>
      <div>Protected inventory</div>
    </InventoryEntryLauncher>)
    expect(html).toContain('disabled=""')
    expect(html).not.toContain('验证口令后查看')
    expect(html).not.toContain('Protected inventory')
  })

  it('places unlocked content below the fixed close control without renewing privacy', () => {
    const html = renderToStaticMarkup(<InventoryDialog {...props} unlocked onClose={() => {}}>
      <div>Protected inventory</div>
    </InventoryDialog>)
    expect(html).toContain('隐藏盘点与收入')
    expect(html).toContain('inventory-dialog-header unlocked')
    expect(html).toContain('class="inventory-dialog-navigation"')
    expect(html).toContain('class="inventory-dialog-control-actions"')
    expect(html).toContain('>遮蔽</button>')
    expect(html).toContain('</header><div class="transaction-modal-content inventory-dialog-content"><div>Protected inventory</div>')
    expect(html).not.toContain('data-testid="inventory-locked"')
    expect(props.onOpen).not.toHaveBeenCalled()
    expect(props.onHide).not.toHaveBeenCalled()
  })

  it('only mounts an explicitly opened and unlocked inventory, not a pending unlock', () => {
    const pending = renderToStaticMarkup(<InventoryEntryLauncher {...props} open disabled={false}>Protected inventory</InventoryEntryLauncher>)
    expect(pending).not.toContain('Protected inventory')
    expect(pending).toContain('aria-expanded="false"')
    const ready = renderToStaticMarkup(<InventoryEntryLauncher {...props} open unlocked disabled={false}>Protected inventory</InventoryEntryLauncher>)
    expect(ready).toContain('Protected inventory')
    expect(ready).toContain('aria-expanded="true"')
  })
})
