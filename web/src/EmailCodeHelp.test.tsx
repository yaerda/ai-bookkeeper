import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { EmailCodeHelp } from './EmailCodeHelp'

describe('hosted email-code help', () => {
  it('does not claim the application can resend Microsoft OTP', () => {
    const html = renderToStaticMarkup(<EmailCodeHelp />)
    expect(html).toContain('本页面不能直接代发或重发')
    expect(html).not.toContain('>重发验证码</button>')
  })

  it('labels Microsoft-owned resend correctly without adding a recovery confirmation page', () => {
    expect(renderToStaticMarkup(<EmailCodeHelp />)).toContain('在该验证页等待倒计时')
    expect(renderToStaticMarkup(<EmailCodeHelp />)).not.toContain('继续登录')
  })
})
