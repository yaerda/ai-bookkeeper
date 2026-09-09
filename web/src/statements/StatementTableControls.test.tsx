import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { StatementSelectAll, StatementSortButton } from './StatementTableControls'

describe('compact statement table controls', () => {
  it.each(['asc', 'desc'] as const)('highlights only the %s arrow while preserving accessible sort text', (direction) => {
    const html = renderToStaticMarkup(<StatementSortButton label="金额" column="amount" sortKey="amount" direction={direction} onSort={() => {}} />)
    expect(html).toContain(direction === 'asc' ? 'aria-label="金额，升序"' : 'aria-label="金额，降序"')
    expect(html).toContain(direction === 'asc' ? 'class="active">▲' : 'class="active">▼')
    expect(html.match(/class="active"/g)).toHaveLength(1)
    expect(html).not.toContain('>升序<')
    expect(html).not.toContain('>降序<')
  })
  it('leaves inactive sort arrows unhighlighted without a visible unsorted label', () => {
    const html = renderToStaticMarkup(<StatementSortButton label="商户" column="merchant" sortKey="occurredAt" direction="desc" onSort={() => {}} />)
    expect(html).toContain('aria-label="商户，未排序"')
    expect(html).not.toContain('class="active"')
    expect(html).not.toContain('>未排序<')
  })
  it('exposes partial selection and explicitly excludes the separate lower table', () => {
    const html = renderToStaticMarkup(<StatementSelectAll checked={false} indeterminate disabled={false} onChange={() => {}} />)
    expect(html).toContain('aria-checked="mixed"')
    expect(html).toContain('全选当前列表（不含默认排除项）')
    expect(html).not.toContain('checked=""')
  })
})
