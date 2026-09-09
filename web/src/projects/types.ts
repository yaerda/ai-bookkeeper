import type { LedgerRole, Transaction } from '../types'

export interface ProjectBinding {
  projectId: string
  ledgerId: string
  name: string
  enabled: boolean
  startDate: string | null
  endDate: string | null
  timeZone: 'Asia/Shanghai'
  version: number
  active: boolean
  canEdit: boolean
}

export interface ProjectList {
  ledgerId: string
  role: LedgerRole
  projects: ProjectBinding[]
}

export interface ProjectScope {
  projectId: string
  name: string
  ledgers: ProjectBinding[]
}

export interface ProjectConfiguration {
  enabled: boolean
  startDate: string | null
  endDate: string | null
}

export interface ProjectCreate extends ProjectConfiguration {
  name: string
  ledgerIds?: string[]
}

export interface ProjectStats {
  projectId: string
  name: string
  currency: 'CNY'
  transactionCount: number
  income: string
  expense: string
  balance: string
  ledgers: {
    ledgerId: string
    ledgerName: string
    transactionCount: number
    income: string
    expense: string
    balance: string
  }[]
}

export interface ProjectTaggedTransaction extends Transaction {
  projectIds?: string[] | null
}

// Unspecified is distinct from an intentional empty selection.
export type ProjectSelection = string[] | undefined
