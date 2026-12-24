import { describe, expect, it, vi } from 'vitest'
import { ApiError } from './api'
import { createTransactionDeletion, deleteStoredTransaction, mergeTransactionDeletion, transactionDeleteErrorMessage } from './transactionDeletion'
import type { Transaction } from './types'

const original: Transaction = {
  syncId: '11111111-1111-4111-8111-111111111111', serverVersion: 5, amount: 0,
  type: 'EXPENSE', categoryId: null, categoryName: '历史分类', categoryIcon: null, categoryColor: null,
  merchantName: '示例商户', note: '原始备注', originalInput: null, date: 100, createdAt: 50, updatedAt: 200,
  source: 'MANUAL', status: 'CONFIRMED', aiConfidence: null, deletedAt: null, projectIds: ['existing-project'],
  recordedByUserId: 'original-author',
}

describe('transaction soft deletion', () => {
  it('preserves original values and version while omitting project writes', () => {
    const deletion = createTransactionDeletion(original, 1000)
    expect(deletion).toMatchObject({ syncId: original.syncId, serverVersion: 5, amount: 0, date: 100, createdAt: 50, updatedAt: 1000, deletedAt: 1000 })
    expect(deletion).not.toHaveProperty('projectIds')
    expect(Object.isFrozen(deletion)).toBe(true)
    expect(original.deletedAt).toBeNull()
    expect(original.projectIds).toEqual(['existing-project'])
    expect(createTransactionDeletion(original, 1000)).toEqual(deletion)
  })

  it('requires a confirmed server version and a valid deletion timestamp', () => {
    expect(() => createTransactionDeletion({ ...original, serverVersion: 0 }, 1000)).toThrow('尚未完成同步')
    expect(() => createTransactionDeletion({ ...original, deletedAt: 900 }, 1000)).toThrow('已删除')
    expect(() => createTransactionDeletion(original, Number.NaN)).toThrow('删除时间无效')
  })

  it('uses the captured ledger and only returns a tombstone after acknowledgement', async () => {
    const pushBatch = vi.fn(async () => ({ accepted: [{ syncId: original.syncId, serverVersion: 6 }], conflicts: [] }))
    const deletion = await deleteStoredTransaction({ pushBatch }, original, 'captured-ledger', 1000)
    expect(pushBatch).toHaveBeenCalledWith([createTransactionDeletion(original, 1000)], 'captured-ledger')
    expect(deletion).toMatchObject({ serverVersion: 6, deletedAt: 1000, projectIds: original.projectIds, recordedByUserId: 'original-author' })
  })

  it('does not force a version conflict or turn an unknown response into success', async () => {
    await expect(deleteStoredTransaction({ pushBatch: async () => ({ accepted: [], conflicts: [{ syncId: original.syncId, serverVersion: 6 }] }) }, original, 'ledger', 1000))
      .rejects.toMatchObject({ status: 409 })
    await expect(deleteStoredTransaction({ pushBatch: async () => { throw new Error('offline') } }, original, 'ledger', 1000)).rejects.toThrow('offline')
    await expect(deleteStoredTransaction({ pushBatch: async () => ({ accepted: [], conflicts: [] }) }, original, 'ledger', 1000)).rejects.toThrow('尚未确认')
  })

  it('does not overwrite a newer cached transaction or unrelated records', () => {
    const deletion = { ...original, serverVersion: 6, deletedAt: 1000 }
    const unrelated = { ...original, syncId: 'another-id' }
    expect(mergeTransactionDeletion([original, unrelated], deletion)).toEqual([deletion, unrelated])
    const newer = { ...original, serverVersion: 7, note: 'newer edit' }
    expect(mergeTransactionDeletion([newer, unrelated], deletion)).toEqual([newer, unrelated])
    expect(transactionDeleteErrorMessage(new Error('offline'))).toContain('尚未确认')
    expect(transactionDeleteErrorMessage(new ApiError('denied', 403))).toContain('权限已变化')
  })
})
