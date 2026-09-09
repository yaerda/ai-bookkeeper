import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InventoryDialog, InventoryEntryLauncher } from './InventoryEntryLauncher'

const props = {
  ledgerName: 'Fixture ledger',
  configured: true,
  unlocked: false,
  checkingAccess: false,
  onRequestAccess: vi.fn(),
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
    expect(props.onRequestAccess).not.toHaveBeenCalled()
  })

  it('disables the entry without a selected ledger', () => {
    const html = renderToStaticMarkup(<InventoryEntryLauncher {...props} disabled>
      <div>Protected inventory</div>
    </InventoryEntryLauncher>)
    expect(html).toContain('disabled=""')
    expect(html).not.toContain('role="dialog"')
  })

  it.each([false, true])('keeps protected children unmounted in the locked dialog, configured=%s', (configured) => {
    const Workspace = vi.fn(() => <div>Protected inventory</div>)
    const html = renderToStaticMarkup(<InventoryDialog {...props} configured={configured} onClose={() => {}}>
      <Workspace />
    </InventoryDialog>)
    expect(html).toContain('role="dialog"')
    expect(html).toContain('aria-modal="true"')
    expect(html).toContain('aria-labelledby="inventory-dialog-title"')
    expect(html).toContain('aria-label="关闭月度盘点"')
    expect(html).toContain(configured ? '验证口令后查看' : '配置收入显示口令')
    expect(html).toContain('data-testid="inventory-locked"')
    expect(html).not.toContain('隐藏盘点与收入')
    expect(Workspace).not.toHaveBeenCalled()
    expect(props.onRequestAccess).not.toHaveBeenCalled()
  })

  it('prevents repeated privacy requests while settings are loading', () => {
    const html = renderToStaticMarkup(<InventoryDialog {...props} checkingAccess onClose={() => {}}>
      <div>Protected inventory</div>
    </InventoryDialog>)
    expect(html).toContain('disabled=""')
    expect(html).toContain('读取隐私设置…')
    expect(html).not.toContain('Protected inventory')
  })

  it('places unlocked content below the fixed close control without renewing privacy', () => {
    const html = renderToStaticMarkup(<InventoryDialog {...props} unlocked onClose={() => {}}>
      <div>Protected inventory</div>
    </InventoryDialog>)
    expect(html).toContain('隐藏盘点与收入')
    expect(html).toContain('</header><div class="transaction-modal-content inventory-dialog-content"><div>Protected inventory</div>')
    expect(html).not.toContain('data-testid="inventory-locked"')
    expect(props.onRequestAccess).not.toHaveBeenCalled()
    expect(props.onHide).not.toHaveBeenCalled()
  })
})
