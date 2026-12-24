import { createContext } from 'react'

export interface InventoryHeaderTargets {
  navigation: HTMLElement | null
  actions: HTMLElement | null
}

export const InventoryHeaderContext = createContext<InventoryHeaderTargets | null>(null)
