import type { LedgerCategory, LedgerRole, Transaction, TransactionType } from '../types'

export interface AiSourceCategory {
  sourceId: string
  name: string
  type: TransactionType
}

export interface AiCategoryMatch {
  sourceId: string
  categoryId: number | null
  confidence: number
}

export interface AiCategoryMatchingResult {
  requestId: string
  ledgerId: string
  source: 'AZURE_OPENAI'
  catalog: LedgerCategory[]
  matches: AiCategoryMatch[]
}

export interface AiAccess {
  accountId: string
  ledgerId: string
  role: LedgerRole
  configured: boolean
  allowed: boolean
  grants: { account: boolean; ledger: boolean }
  blockedReason: 'SERVICE_DISABLED' | 'SERVICE_UNCONFIGURED' | 'READ_ONLY' | 'NOT_GRANTED' | null
  limits: {
    maxImageBytes: number
    maxPixels: number
    maxItems: number
    perAccountDaily: number
    perLedgerDaily: number
    globalDaily: number
  }
}

export interface AiOcrItem {
  id: string
  amount: string | null
  type: TransactionType
  categoryId: number | null
  categoryName: string | null
  merchantName: string | null
  note: string | null
  date: string | null
  confidence: number
  warnings: string[]
}

export interface AiOcrResult {
  requestId: string
  ledgerId: string
  source: 'AZURE_OPENAI'
  summary: { amount: string | null; type: TransactionType | 'MIXED' | null }
  items: AiOcrItem[]
  warnings: string[]
}

export interface AiImagePayload {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp'
  data: string
}

export type AiUploadProgress =
  | { phase: 'authorizing' }
  | { phase: 'uploading'; loaded: number; total: number | null }
  | { phase: 'waiting' }

export type PhotoOperationPhase = 'idle' | 'preparing' | 'recognizing' | 'saving' | 'refreshing' | 'complete'

export interface OcrReviewRow extends AiOcrItem {
  amountInput: string
  dateInput: string
  selected: boolean
  state: 'PENDING' | 'SAVED' | 'CONFLICT' | 'UNKNOWN'
  submitted?: Transaction
  projectIds?: string[]
}

export interface BatchPushResult {
  accepted: { syncId: string; serverVersion: number }[]
  conflicts: { syncId: string; serverVersion: number }[]
}
