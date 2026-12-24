import { ApiError } from './api'
import type { BookkeeperApi } from './api'
import type { Transaction } from './types'

export function createTransactionDeletion(transaction: Transaction, deletedAt: number): Readonly<Transaction> {
  if (!Number.isSafeInteger(transaction.serverVersion) || transaction.serverVersion < 1) {
    throw new Error('账目尚未完成同步，请先刷新账本')
  }
  if (transaction.deletedAt !== null) throw new Error('这笔账目已删除，请刷新账本')
  if (!Number.isSafeInteger(deletedAt) || deletedAt <= 0) throw new Error('删除时间无效')
  const { projectIds: _projectIds, ...snapshot } = transaction
  return Object.freeze({ ...snapshot, updatedAt: deletedAt, deletedAt })
}

export async function deleteStoredTransaction(
  api: Pick<BookkeeperApi, 'pushBatch'>, transaction: Transaction, ledgerId: string, deletedAt: number,
): Promise<Transaction> {
  if (!ledgerId) throw new Error('请选择要删除账目的账本')
  const deletion = createTransactionDeletion(transaction, deletedAt)
  const result = await api.pushBatch([deletion], ledgerId)
  if (result.conflicts.some((item) => item.syncId === transaction.syncId)) {
    throw new ApiError('这笔账目已被其他设备修改，请刷新后重新确认删除', 409)
  }
  const accepted = result.accepted.find((item) => item.syncId === transaction.syncId)
  if (!accepted || accepted.serverVersion < transaction.serverVersion) throw new Error('服务器尚未确认删除结果')
  return { ...transaction, updatedAt: deletedAt, deletedAt, serverVersion: accepted.serverVersion }
}

export function mergeTransactionDeletion(current: readonly Transaction[], deletion: Transaction): Transaction[] {
  const existing = current.find((item) => item.syncId === deletion.syncId)
  if (!existing) return [...current, deletion]
  return current.map((item) => item.syncId !== deletion.syncId || item.serverVersion > deletion.serverVersion ? item : deletion)
}

export function transactionDeleteErrorMessage(reason: unknown) {
  if (reason instanceof ApiError) {
    if (reason.status === 409) return '账目已发生变化，请关闭编辑并刷新账本后再确认删除。'
    if (reason.status === 401 || reason.status === 403) return '账号或账本权限已变化，请重新进入当前账本。'
  }
  const detail = reason instanceof Error ? reason.message : '网络或服务暂时不可用'
  return `删除结果尚未确认，请刷新账本后核对。${detail}`
}
