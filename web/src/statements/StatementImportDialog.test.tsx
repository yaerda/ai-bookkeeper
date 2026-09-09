import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { StatementImportDialog } from './StatementImportDialog'
import type { LedgerCategory } from '../types'

const category: LedgerCategory = { id: 1, name: '餐饮', type: 'EXPENSE', icon: '🍚', color: '#123456', sortOrder: 1, isSystem: false }

describe('statement import dialog shell', () => {
  it('renders local parsing and snapshot project defaults without leaking upload state', () => {
    vi.stubGlobal('window', { visualViewport: null })
    const html = renderToStaticMarkup(<StatementImportDialog
      api={{ pull: vi.fn(async () => ({ transactions: [], cursor: 0 })), pushBatch: vi.fn() } as never}
      ledgerId="11111111-1111-4111-8111-111111111111"
      ledgerName="家庭账本"
      categories={[category]}
      projects={[]}
      projectsLoading={false}
      projectsError=""
      canViewIncome
      onRequestSensitive={async () => undefined}
      onClose={() => {}}
      onCommitted={async () => undefined}
    />)
    expect(html).toContain('导入账单')
    expect(html).toContain('支付宝 CSV')
    expect(html).toContain('中国时区（UTC+8）')
  })
})
