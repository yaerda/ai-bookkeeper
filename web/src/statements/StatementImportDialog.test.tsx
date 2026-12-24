import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { StatementImportDialog } from './StatementImportDialog'
import type { LedgerCategory } from '../types'

const category: LedgerCategory = { id: 1, name: '餐饮', type: 'EXPENSE', icon: '🍚', color: '#123456', sortOrder: 1, isSystem: false }

describe('statement import dialog shell', () => {
  it('keeps initial loading feedback in the toolbar without a transient paragraph', () => {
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
    expect(html).toContain('读取已有记录与分类…')
    expect(html).not.toContain('读取现有账本完成前')
    expect(html.match(/<p class="statement-note\b/g)).toHaveLength(1)
    expect(html).toMatch(/<button\b[^>]*\bdisabled=""[^>]*>保存 0 笔<\/button>/)
  })
})
