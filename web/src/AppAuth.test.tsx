import { renderToString } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountInfo } from '@azure/msal-browser'
import type { AuthSnapshot } from './auth'

const auth = vi.hoisted(() => ({
  snapshot: { account: null, phase: 'loading', message: null, rememberDevice: false } as AuthSnapshot,
  getAccessToken: vi.fn(),
}))
vi.mock('./auth', () => ({
  getAuthSnapshot: () => auth.snapshot,
  subscribeAuth: () => () => {},
  getAccessToken: auth.getAccessToken,
  login: vi.fn(), logout: vi.fn(), reauthenticate: vi.fn(), retryAuthentication: vi.fn(), notifyApiUnauthorized: vi.fn(),
}))
vi.mock('./config', () => ({ configError: '', apiConfig: { baseUrl: 'https://api.example/api' } }))
import App from './App'

const account: AccountInfo = {
  homeAccountId: 'fixture-home', localAccountId: 'fixture-local', environment: 'fixture.ciamlogin.com',
  tenantId: 'fixture-tenant', username: 'fixture@example.invalid',
}
beforeEach(() => {
  auth.snapshot = { account: null, phase: 'loading', message: null, rememberDevice: false }
  auth.getAccessToken.mockClear()
})

describe('application authentication boundary', () => {
  it('shows safe bootstrap loading instead of flashing login or financial data', () => {
    const html = renderToString(<App />)
    expect(html).toContain('正在恢复登录')
    expect(html).toContain('聪明记账，清晰生活')
    expect(html).not.toContain('安全恢复登录')
    expect(html).not.toContain('使用邮箱验证码登录')
    expect(html).not.toContain('月度盘点')
    expect(auth.getAccessToken).not.toHaveBeenCalled()
  })

  it('hides the cached-account workspace until authentication is ready', () => {
    for (const phase of ['loading', 'needs-interaction', 'error'] as const) {
      auth.snapshot = { ...auth.snapshot, account, phase, message: phase === 'loading' ? null : '登录状态需要恢复' }
      const html = renderToString(<App />)
      expect(html).not.toContain('财务概览')
      expect(html).not.toContain('月度盘点')
      if (phase !== 'loading') {
        expect(html).toContain('使用邮箱验证码登录')
        expect(html).toContain('重试连接')
        expect(html).toContain('聪明记账，清晰生活')
        expect(html).not.toContain('暂时无法恢复登录')
        expect(html).not.toContain('安全恢复登录')
      }
    }
    expect(auth.getAccessToken).not.toHaveBeenCalled()
  })

  it('offers trusted-device persistence only as an explicit choice on sign-in', () => {
    auth.snapshot = { ...auth.snapshot, phase: 'ready' }
    const html = renderToString(<App />)
    expect(html).toContain('在此个人设备保持登录 30 天')
    expect(html).not.toContain('checked=""')
    expect(html).toContain('本页面不能直接代发或重发 Microsoft 验证码')
    auth.snapshot = { ...auth.snapshot, rememberDevice: true }
    expect(renderToString(<App />)).toContain('checked=""')
  })
})
