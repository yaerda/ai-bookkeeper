import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AuthRecoveryScreen, EmailCodeHelp } from './AuthRecoveryScreen'

describe('honest sign-in recovery UI', () => {
  it('offers continuation and connection retry rather than claiming it can resend hosted OTP', () => {
    const html = renderToStaticMarkup(<AuthRecoveryScreen phase="needs-interaction" message="会话需要更新" canContinue onContinue={async () => undefined} onRetry={async () => undefined} onLogout={async () => undefined} />)
    expect(html).toContain('继续登录')
    expect(html).toContain('重试连接')
    expect(html).toContain('退出当前账号')
    expect(html).toContain('本页面不能直接代发或重发')
    expect(html).not.toContain('>重发验证码</button>')
  })

  it('keeps loading recovery free of ledger data and labels Microsoft-owned resend correctly', () => {
    const loading = renderToStaticMarkup(<AuthRecoveryScreen phase="loading" message={null} canContinue={false} onContinue={async () => undefined} onRetry={async () => undefined} />)
    expect(loading).toContain('不会展示账本数据')
    expect(loading).not.toContain('继续登录</button>')
    expect(renderToStaticMarkup(<EmailCodeHelp />)).toContain('在该验证页等待倒计时')
  })
})
