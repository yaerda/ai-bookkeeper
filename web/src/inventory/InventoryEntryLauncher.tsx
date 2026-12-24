import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { DialogBackdrop } from '../DialogBackdrop'
import { InventoryHeaderContext } from './inventoryHeader'

interface InventoryDialogProps {
  ledgerName: string
  unlocked: boolean
  onHide: () => void
  onClose: () => void
  children: ReactNode
}

export function InventoryDialog({
  ledgerName, unlocked, onHide, onClose, children,
}: InventoryDialogProps) {
  const [navigation, setNavigation] = useState<HTMLDivElement | null>(null)
  const [actions, setActions] = useState<HTMLDivElement | null>(null)
  const targets = useMemo(() => ({ navigation, actions }), [navigation, actions])
  if (!unlocked) return null
  return <InventoryHeaderContext.Provider value={targets}><DialogBackdrop onMouseDown={onClose}>
    <section className="modal transaction-modal inventory-dialog" role="dialog" aria-modal="true" aria-labelledby="inventory-dialog-title"
      onMouseDown={(event) => event.stopPropagation()}>
      <header className={`modal-header inventory-dialog-header${unlocked ? ' unlocked' : ''}`}>
        <div className="inventory-dialog-heading"><p className="eyebrow">{ledgerName}</p><h2 id="inventory-dialog-title">月度盘点</h2></div>
        {unlocked && <div className="inventory-dialog-navigation" ref={setNavigation} />}
        <div className="inventory-dialog-actions">
          {unlocked && <div className="inventory-dialog-control-actions" ref={setActions} />}
          {unlocked && <button className="small-button inventory-dialog-hide" aria-label="隐藏盘点与收入" title="隐藏盘点与收入" onClick={onHide}>遮蔽</button>}
          <button className="icon-button" aria-label="关闭月度盘点" onClick={onClose}>×</button>
        </div>
      </header>
      <div className="transaction-modal-content inventory-dialog-content">
        {children}
      </div>
    </section>
  </DialogBackdrop></InventoryHeaderContext.Provider>
}

export function InventoryEntryLauncher({ disabled, open, onOpen, ...props }: InventoryDialogProps & {
  disabled: boolean
  open: boolean
  onOpen: () => void
}) {
  return <>
    <button className="secondary" disabled={disabled} aria-haspopup="dialog" aria-expanded={open && !disabled && props.unlocked}
      onClick={onOpen}>月度盘点</button>
    {open && !disabled && <InventoryDialog {...props} />}
  </>
}
