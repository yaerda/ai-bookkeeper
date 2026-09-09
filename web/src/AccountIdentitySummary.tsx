export function AccountIdentitySummary({ displayName, email, cloudName, loading }: {
  displayName: string
  email: string
  cloudName: boolean
  loading: boolean
}) {
  return <div className="account-summary">
    <span className="account-profile-label">显示名称</span>
    <strong data-testid="account-display-name">{loading && !cloudName ? '正在读取云端昵称…' : displayName}</strong>
    <small>{cloudName ? '云端昵称 · 跨设备同步' : '尚未设置云端昵称，可在下方修改'}</small>
    <details className="account-login-details">
      <summary>查看登录身份</summary>
      <div><span>Microsoft 登录邮箱</span><span>{email}</span></div>
    </details>
  </div>
}
