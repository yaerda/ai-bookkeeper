import { transactionCategoryFields } from '../categories'
import { transactionDateMillis } from '../dates'
import { inventoryMinorUnits, normalizeInventoryMoney } from '../inventory/money'
import type { LedgerCategory, Transaction } from '../types'
import type { AiOcrResult, BatchPushResult, OcrReviewRow } from './types'
import { validOcrDate } from './validation'

export function createOcrReview(result: AiOcrResult, fallbackDate: string): OcrReviewRow[] {
  return result.items.map((item) => ({
    ...item, amountInput: item.amount ?? '', dateInput: item.date ?? fallbackDate,
    selected: item.amount !== null && inventoryMinorUnits(item.amount) > 0n && item.categoryId !== null &&
      item.date !== null && item.confidence >= 0.7 && item.warnings.length === 0,
    state: 'PENDING',
  }))
}
export function reviewAmount(value: string): { minor: bigint | null; normalized: string | null; error: string } {
  try {
    const normalized = normalizeInventoryMoney(value)
    const minor = inventoryMinorUnits(normalized)
    if (minor <= 0n || minor > BigInt(Number.MAX_SAFE_INTEGER)) return { minor: null, normalized: null, error: '金额必须大于零且在安全范围内' }
    if (Number(normalized).toFixed(2) !== normalized) return { minor: null, normalized: null, error: '金额超出当前记账接口的安全精度范围' }
    return { minor, normalized, error: '' }
  } catch (reason) {
    if (!(reason instanceof Error)) throw reason
    return { minor: null, normalized: null, error: '请填写有效的人民币金额，最多两位小数' }
  }
}
export function reviewRowError(row: OcrReviewRow, categories: readonly LedgerCategory[]) {
  const amount = reviewAmount(row.amountInput)
  if (amount.error) return amount.error
  if (!validOcrDate(row.dateInput)) return '请核对日期'
  if (!categories.some((category) => category.id === row.categoryId && category.type === row.type)) return '请选择当前账本分类'
  return ''
}
export function photoTransaction(row: OcrReviewRow, categories: LedgerCategory[], now: number): Transaction {
  if (row.submitted) return row.submitted
  const error = reviewRowError(row, categories)
  if (error) throw new Error(error)
  const category = categories.find((category) => category.id === row.categoryId && category.type === row.type)
  if (!category) throw new Error('请选择当前账本中的分类')
  return {
    syncId: row.id, serverVersion: 0, amount: Number(normalizeInventoryMoney(row.amountInput)), type: row.type,
    ...transactionCategoryFields({ type: row.type, categoryName: category.name }, categories),
    merchantName: row.merchantName?.trim() || null, note: row.note?.trim() || null, originalInput: null,
    date: transactionDateMillis(row.dateInput, new Date(now)), createdAt: now, updatedAt: now,
    source: 'PHOTO_AI', status: 'CONFIRMED', aiConfidence: row.confidence, deletedAt: null,
    ...(row.projectIds === undefined ? {} : { projectIds: row.projectIds }),
  }
}
export function applyPhotoSaveResult(rows: readonly OcrReviewRow[], result: BatchPushResult): OcrReviewRow[] {
  const accepted = new Set(result.accepted.map((entry) => entry.syncId))
  const conflicts = new Set(result.conflicts.map((entry) => entry.syncId))
  return rows.map((row) => accepted.has(row.id) ? { ...row, selected: false, state: 'SAVED' }
    : conflicts.has(row.id) ? { ...row, selected: false, state: 'CONFLICT' } : row)
}

export function canClearPhotoProject(rows: readonly OcrReviewRow[], result: BatchPushResult) {
  return result.accepted.length > 0 && result.conflicts.length === 0 && rows.every((row) =>
    row.state === 'SAVED' || (row.state === 'PENDING' && !row.selected && !row.submitted))
}
