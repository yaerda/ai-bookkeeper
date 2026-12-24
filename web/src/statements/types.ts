import type { ProjectSelection } from '../projects/types'
import type { LedgerCategory, Transaction, TransactionType } from '../types'

export type StatementProvider = 'ALIPAY' | 'WECHAT'
export type StatementRowState = 'PENDING' | 'SAVED' | 'CONFLICT' | 'UNKNOWN'
export type StatementDirection = 'INCOME' | 'EXPENSE' | 'NON_FINANCIAL'
export type StatementAnomalySeverity = 'review' | 'excluded' | 'blocked'
export type StatementAnomalyCode =
  | 'CONFIRMED_REFUND_OFFSET'
  | 'SOURCE_FULLY_REFUNDED'
  | 'ZERO_AMOUNT'
  | 'YUEBAO_AUTO_TRANSFER'
  | 'INVESTMENT_PURCHASE'
  | 'UNLINKED_REFUND'
  | 'PARTIAL_REFUND'
  | 'NON_FINANCIAL_DIRECTION'
  | 'UNSETTLED_STATUS'
  | 'MISSING_EXTERNAL_ID'
  | 'DUPLICATE_EXTERNAL_ID'
  | 'AMOUNT_REQUIRES_REVIEW'
  | 'TYPE_REQUIRES_REVIEW'
  | 'CATEGORY_REQUIRES_REVIEW'
  | 'DATE_REQUIRES_REVIEW'
  | 'DUPLICATE_CANDIDATE'
  | 'EXACT_IMPORTED'
  | 'NON_CNY_INPUT'
  | 'TEXT_REQUIRES_REVIEW'

export interface StatementAnomaly {
  code: StatementAnomalyCode
  severity: StatementAnomalySeverity
  message: string
}

export interface ExistingStatementMatch {
  kind: 'EXACT_SYNC' | 'SUSPECTED_DUPLICATE'
  transaction: Transaction
}

export interface StatementSourceRow {
  rowId: string
  provider: StatementProvider
  rowNumber: number
  occurredAtText: string
  occurredAtMillis: number
  dateInput: string
  sourceCategory: string
  merchantName: string | null
  description: string | null
  noteText: string | null
  paymentMethod: string | null
  direction: StatementDirection
  transactionType: TransactionType | null
  incomeRule?: 'YUEBAO_YIELD'
  amountText: string
  amountMinor: bigint | null
  status: string
  externalId: string | null
  merchantOrderId: string | null
  accountRef: string | null
  syncId: string
  anomalies: StatementAnomaly[]
}

export interface ParsedStatementFile {
  provider: StatementProvider
  fileName: string
  fileFingerprint: string
  timeZone: 'Asia/Shanghai'
  warnings: string[]
  rows: StatementSourceRow[]
}

export interface StatementReviewRow {
  id: string
  provider: StatementProvider
  rowNumber: number
  syncId: string
  occurredAtText: string
  occurredAtMillis: number
  dateInput: string
  sourceCategory: string
  merchantName: string
  description: string
  paymentMethod: string
  status: string
  amountInput: string
  type: TransactionType | null
  incomeRule?: 'YUEBAO_YIELD'
  categoryId: number | null
  note: string
  projectIds: ProjectSelection
  state: StatementRowState
  selectionMode: 'auto' | 'include' | 'exclude'
  selected: boolean
  selectable: boolean
  exactImported: boolean
  requiresReview: boolean
  excludedByDefault: boolean
  existingMatches: ExistingStatementMatch[]
  anomalies: StatementAnomaly[]
  submitted?: Readonly<Transaction>
}

export interface StatementRowDraft {
  merchantName?: string
  amountInput?: string
  dateInput?: string
  note?: string
  type?: TransactionType | null
  typeTouched?: boolean
  categoryId?: number | null
  categoryTouched?: boolean
  projectIds?: ProjectSelection
  selectionMode?: 'auto' | 'include' | 'exclude'
  state?: StatementRowState
  submitted?: Readonly<Transaction>
}

export interface StatementIndexMaps {
  categories: readonly LedgerCategory[]
  exactBySyncId: Map<string, Transaction>
  duplicateByKey: Map<string, Transaction[]>
}

export interface StatementQuickFilters {
  search: string
  dateFrom: string
  dateTo: string
  type: 'ALL' | TransactionType | 'UNSET'
  status: 'ALL' | 'AUTO' | 'REVIEW' | 'EXCLUDED' | 'SELECTED' | StatementRowState
  anomaly: 'ALL' | StatementAnomalyCode
  sourceCategory: 'ALL' | string
  existing: 'ALL' | 'NONE' | 'EXACT' | 'DUPLICATE'
}

export type StatementSortKey = 'occurredAt' | 'amount' | 'merchant' | 'sourceCategory' | 'status'
export type StatementSortDirection = 'asc' | 'desc'
