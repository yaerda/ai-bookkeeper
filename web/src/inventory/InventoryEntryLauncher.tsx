import { useState } from 'react'
import type { ReactNode } from 'react'
import { DialogBackdrop } from '../DialogBackdrop'

interface InventoryDialogProps {
  ledgerName: string
  configured: boolean
  unlocked: boolean
  checkingAccess: boolean
  onRequestAccess: () => void
  onHide: () => void
  children: ReactNode
}

export function InventoryDialog({
  ledgerName, configured, unlocked, checkingAccess, onRequestAccess, onHide, onClose, children,
}: InventoryDialogProps & { onClose: () => void }) {
  return <DialogBackdrop onMouseDown={onClose}>
    <section className="modal transaction-modal inventory-dialog" role="dialog" aria-modal="true" aria-labelledby="inventory-dialog-title"
      onMouseDown={(event) => event.stopPropagation()}>
      <header className="modal-header">
        <div><p className="eyebrow">{ledgerName}</p><h2 id="inventory-dialog-title">月度盘点</h2></div>
        <div className="inventory-dialog-actions">
          {unlocked && <button className="small-button" onClick={onHide}>隐藏盘点与收入</button>}
          <button className="icon-button" aria-label="关闭月度盘点" onClick={onClose}>×</button>
        </div>
      </header>
      <div className="transaction-modal-content inventory-dialog-content">
        {unlocked ? children : <div className="inventory-access">
          <div className="inventory-locked" data-testid="inventory-locked">
            <span aria-hidden="true">⊘</span>
            <div><h3>{configured ? '盘点资料已遮蔽' : '先开启现有收入显示口令'}</h3><p>{configured
              ? '输入同一账号口令后展示，默认 5 分钟；到期前 10 秒提醒，可主动延长。锁定时不会读取盘点数据。'
              : '月度盘点复用“展示收入时验证口令”配置，不另设密码，也不会默认展示家庭资产。'}</p></div>
          </div>
          <button className="primary wide" disabled={checkingAccess} onClick={onRequestAccess}>
            {checkingAccess ? '读取隐私设置…' : configured ? '验证口令后查看' : '配置收入显示口令'}
          </button>
        </div>}
      </div>
    </section>
  </DialogBackdrop>
}

export function InventoryEntryLauncher({ disabled, ...props }: InventoryDialogProps & { disabled: boolean }) {
  const [open, setOpen] = useState(false)
  return <>
    <button className="secondary" disabled={disabled} aria-haspopup="dialog" aria-expanded={open && !disabled}
      onClick={() => setOpen(true)}>月度盘点</button>
    {open && !disabled && <InventoryDialog {...props} onClose={() => setOpen(false)} />}
  </>
}
