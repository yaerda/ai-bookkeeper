import { describe, expect, it } from 'vitest'
import { transactionRecordedByLabel } from './transactionRecordedBy'

describe('transaction recorded-by labels', () => {
  it('prefers cloud nickname, then email, then neutral missing-member fallback', () => {
    expect(transactionRecordedByLabel({
      recordedByDisplayName: ' Alice Cloud ',
      recordedByEmail: 'alice@example.test',
      recordedByUserId: '11111111-1111-4111-8111-111111111111',
    })).toBe('Alice Cloud')
    expect(transactionRecordedByLabel({
      recordedByDisplayName: '  ',
      recordedByEmail: 'alice@example.test',
      recordedByUserId: '11111111-1111-4111-8111-111111111111',
    })).toBe('alice@example.test')
    expect(transactionRecordedByLabel({
      recordedByDisplayName: null,
      recordedByEmail: null,
      recordedByUserId: '11111111-1111-4111-8111-111111111111',
    })).toBe('成员信息未提供')
  })

  it('returns no label for legacy rows without reliable recorder information', () => {
    const legacy = {
      recordedByDisplayName: null,
      recordedByEmail: null,
      recordedByUserId: null,
    }
    expect(transactionRecordedByLabel(legacy)).toBeNull()
    expect(transactionRecordedByLabel({})).toBeNull()
  })
})
