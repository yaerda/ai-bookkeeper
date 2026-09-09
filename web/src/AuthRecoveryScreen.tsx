import { useState } from 'react'

export function EmailCodeHelp() {
  return <details className="email-code-help">
    <summary>第一次没有收到验证码？</summary>
    <p>验证码由 Microsoft 登录页发送。请在该验证页等待倒计时结束，再选择“重新发送”，并使用最新收到的验证码。</p>
    <p>本页面不能直接代发或重发 Microsoft 验证码；“继续登录”只会重新打开授权流程，不会先退出账号。</p>
  </details>
}

export function AuthRecoveryScreen({ phase, message, canContinue, onContinue, onRetry, onLogout }: {
  phase: 'loading' | 'needs-interaction' | 'error'
  message: string | null
  canContinue: boolean
  onContinue: () => Promise<void>
  onRetry: () => Promise<void>
  onLogout?: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (action: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    setError('')
    try { await action() }
    catch (reason) { setError(reason instanceof Error ? reason.message : '暂时无法恢复登录，请重试') }
    finally { setBusy(false) }
  }
  return <main className="login-page"><section className="login-card auth-recovery-card">
    <p className="eyebrow">安全恢复登录</p>
    <h1>{phase === 'loading' ? '正在恢复登录' : phase === 'needs-interaction' ? '登录需要更新' : '暂时无法恢复登录'}</h1>
    <p className="login-copy">{message || '正在尝试恢复已有登录。在完成身份确认前，不会展示账本数据。'}</p>
    {phase !== 'loading' && <p className="privacy-note">不必先退出账号。有效的 Microsoft 会话可能直接恢复；需要验证码时会进入 Microsoft 验证页。</p>}
    {error && <p className="alert error" role="alert">{error}</p>}
    {phase !== 'loading' && <div className="auth-recovery-actions">
      {canContinue && <button className="primary wide" disabled={busy} onClick={() => void run(onContinue)}>{busy ? '正在处理…' : '继续登录'}</button>}
      <button className="secondary wide" disabled={busy} onClick={() => void run(onRetry)}>重试连接</button>
      {onLogout && <button className="small-button" disabled={busy} onClick={() => void run(onLogout)}>退出当前账号</button>}
    </div>}
    <EmailCodeHelp />
  </section></main>
}
