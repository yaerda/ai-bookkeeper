import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { TransactionRecorderBadge } from './TransactionRecorderBadge'

describe('family transaction recorder badge', () => {
  it('shows cloud name without presenting email as the primary label', () => {
    const html = renderToStaticMarkup(<TransactionRecorderBadge transaction={{
      recordedByUserId: 'fixture-user', recordedByDisplayName: '家庭成员甲', recordedByEmail: 'fixture@example.invalid',
    }} />)
    expect(html).toContain('录入人：家庭成员甲')
    expect(html).not.toContain('fixture@example.invalid')
  })
  it('omits unknown history while keeping a known identity with unavailable name', () => {
    const unknown = renderToStaticMarkup(<TransactionRecorderBadge transaction={{}} />)
    expect(unknown).toBe('')
    expect(renderToStaticMarkup(<TransactionRecorderBadge transaction={{
      recordedByDisplayName: ' ', recordedByEmail: '\t', recordedByUserId: ' ',
    }} />)).toBe('')
    const known = renderToStaticMarkup(<TransactionRecorderBadge transaction={{ recordedByUserId: 'fixture-user' }} />)
    expect(known).toContain('成员信息未提供')
    expect(known).not.toContain('已退出成员')
  })
})
