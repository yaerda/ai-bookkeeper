import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LoadingDialog } from './LoadingDialog'

afterEach(() => vi.unstubAllGlobals())
describe('out-of-flow dialog loading', () => {
  it('contains its status in the existing fixed backdrop instead of inserting a toolbar item', () => {
    vi.stubGlobal('window', { visualViewport: null })
    const html = renderToStaticMarkup(<LoadingDialog title="导入账单" subtitle="示例账本" maxWidth={1240} onClose={() => {}} />)
    expect(html).toContain('class="modal-backdrop transaction-modal-backdrop"')
    expect(html).toContain('role="dialog"')
    expect(html).toContain('aria-modal="true"')
    expect(html).toContain('aria-label="关闭导入账单"')
    expect(html).toContain('width:min(1240px, 100%)')
    expect(html).toContain('<div class="transaction-modal-content" role="status">')
    expect(html).not.toContain('<span class="project-note"')
  })
})
