import { useState } from 'react'
import { DialogBackdrop } from '../DialogBackdrop'
import type { AiAccess } from './types'

export function AiAccessDialog({ access, ledgerName, onClose, onRetry }: {
  access: AiAccess
  ledgerName: string
  onClose: () => void
  onRetry: () => Promise<void>
}) {
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`账号 ID: ${access.accountId}\n账本: ${ledgerName}\n账本 ID: ${access.ledgerId}`)
      setMessage('授权信息已复制，可交给管理员选择账号或账本开通。')
    } catch {
      setMessage('无法自动复制，请手动复制下面的编号。')
    }
  }
  const retry = async () => {
    setBusy(true)
    setMessage('')
    try { await onRetry() }
    catch (reason) { setMessage(reason instanceof Error ? reason.message : '暂时无法读取 AI 权限') }
    finally { setBusy(false) }
  }
  return <DialogBackdrop onMouseDown={onClose}><section className="modal ai-access-dialog" role="dialog" aria-modal="true" aria-labelledby="ai-access-title" onMouseDown={(event) => event.stopPropagation()}>
    <header className="modal-header"><h2 id="ai-access-title">AI 图片识别权限</h2><button className="icon-button" aria-label="关闭" onClick={onClose}>×</button></header>
    <p>{access.blockedReason === 'READ_ONLY' ? '当前账本为只读权限，AI 记账不会提升账本写权限。'
      : access.blockedReason === 'SERVICE_DISABLED' ? 'AI 服务当前尚未开放，请稍后再试。'
        : !access.configured ? 'AI 服务尚未完成配置。'
        : '当前账号或账本尚未开通 AI 识别，请由管理员明确授权。'}</p>
    <p>账号授权适用于该账号的所有可写账本；账本授权适用于该账本的 Owner 和 Editor，不要求成员再单独申请账号权限。</p>
    <dl className="ai-access-identifiers"><dt>账号 ID</dt><dd>{access.accountId}</dd><dt>当前账本</dt><dd>{ledgerName}</dd><dt>账本 ID</dt><dd>{access.ledgerId}</dd></dl>
    <p className="inventory-note">这些是授权对象编号，不是 API Key。普通用户不能在这里自行开通付费调用权限。</p>
    {message && <p role="status" className="inventory-note">{message}</p>}
    <footer className="modal-actions"><button className="secondary" onClick={() => void copy()}>复制授权信息</button><button className="primary" disabled={busy} onClick={() => void retry()}>{busy ? '读取中…' : '重新检查权限'}</button></footer>
  </section></DialogBackdrop>
}
