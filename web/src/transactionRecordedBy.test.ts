import { describe, expect, it } from 'vitest'
import { transactionRecordedByLabel, transactionRecordedBySummary } from './transactionRecordedBy'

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

  it('keeps legacy unknown rows explicitly unknown only when requested', () => {
    const legacy = {
      recordedByDisplayName: null,
      recordedByEmail: null,
      recordedByUserId: null,
    }
    expect(transactionRecordedByLabel(legacy)).toBeNull()
    expect(transactionRecordedBySummary(legacy, false)).toBeNull()
    expect(transactionRecordedBySummary(legacy, true)).toBe('未记录')
  })
})
