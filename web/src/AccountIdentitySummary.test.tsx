import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AccountIdentitySummary } from './AccountIdentitySummary'
import { accountDisplayLabel, DEFAULT_ACCOUNT_LABEL } from './profile'

describe('account nickname and login identity', () => {
  it('prioritizes the cloud nickname and does not treat an email fallback as a nickname', () => {
    const profile = { initialized: true, displayName: '云端昵称', version: 1 }
    expect(accountDisplayLabel(profile, 'Microsoft Name', 'login@example.test')).toBe('云端昵称')
    expect(accountDisplayLabel(null, 'Microsoft Name', 'login@example.test')).toBe('Microsoft Name')
    expect(accountDisplayLabel(null, 'LOGIN@example.test', 'login@example.test')).toBe(DEFAULT_ACCOUNT_LABEL)
    expect(accountDisplayLabel({ ...profile, displayName: null }, undefined, 'login@example.test')).toBe(DEFAULT_ACCOUNT_LABEL)
  })

  it('separates a primary nickname from a collapsed, explicitly labelled login email', () => {
    const html = renderToStaticMarkup(<AccountIdentitySummary displayName="云端昵称" email="login@example.test" cloudName loading={false} />)
    expect(html).toContain('data-testid="account-display-name">云端昵称')
    expect(html).toContain('云端昵称 · 跨设备同步')
    expect(html).toContain('<details class="account-login-details">')
    expect(html).not.toContain('<details open')
    expect(html).toContain('Microsoft 登录邮箱')
    expect(html).toContain('login@example.test')
  })
})
