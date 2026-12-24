import { useContext } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { InventoryHeaderContext } from './inventoryHeader'

export function InventoryHeaderControls({ navigation, actions, className = 'inventory-toolbar' }: {
  navigation: ReactNode
  actions: ReactNode
  className?: string
}) {
  const targets = useContext(InventoryHeaderContext)
  if (!targets) return <div className={className}>{navigation}{actions}</div>
  return <>
    {targets.navigation && createPortal(navigation, targets.navigation)}
    {targets.actions && createPortal(actions, targets.actions)}
  </>
}
