import { describe, expect, it, vi } from 'vitest'
import type { ProjectBinding } from '../projects/types'
import type { LedgerCategory, Transaction } from '../types'
import {
  applyBatchOutcome,
  buildProjectConfirmation,
  confirmationStillMatches,
  createReviewRows,
  defaultQuickFilters,
  filterRows,
  freezeSubmissionRows,
  markBatchFailure,
  materializeReviewRows,
  partitionStatementRows,
  reconcileReviewRows,
  remainingStatementRows,
  selectStatementRows,
  selectedImportRows,
  sortRows,
  statementBulkSelection,
} from './model'
import { chinaDateValue } from './chinaTime'
import type { ParsedStatementFile, StatementReviewRow, StatementRowDraft } from './types'

const expenseCategory: LedgerCategory = { id: 1, name: '餐饮', type: 'EXPENSE', icon: '🍚', color: '#123456', sortOrder: 1, isSystem: false }
const incomeCategory: LedgerCategory = { id: 2, name: '工资', type: 'INCOME', icon: '💰', color: '#654321', sortOrder: 2, isSystem: false }
const activeProject: ProjectBinding = {
  projectId: '11111111-1111-4111-8111-111111111111',
  ledgerId: '22222222-2222-4222-8222-222222222222',
  name: '旅行', enabled: true, startDate: '2026-09-01', endDate: '2026-09-30', timeZone: 'Asia/Shanghai', version: 1, active: true, canEdit: true,
}

function chinaInstant(text: string) {
  const [date, time] = text.split(' ')
  const [year, month, day] = date.split('-').map(Number)
  const [hours, minutes, seconds] = time.split(':').map(Number)
  return Date.UTC(year, month - 1, day, hours - 8, minutes, seconds)
}

function sourceRow(overrides: Partial<ParsedStatementFile['rows'][number]> = {}): ParsedStatementFile['rows'][number] {
  return {
    rowId: 'row-1',
    provider: 'WECHAT',
    rowNumber: 19,
    occurredAtText: '2026-09-01 09:45:00',
    occurredAtMillis: chinaInstant('2026-09-01 09:45:00'),
    dateInput: '2026-09-01',
    sourceCategory: '餐饮',
    merchantName: '样例商户',
    description: '咖啡',
    noteText: '门店消费',
    paymentMethod: '零钱',
    direction: 'EXPENSE',
    transactionType: 'EXPENSE',
    amountText: '23.50',
    amountMinor: 2350n,
    status: '支付成功',
    externalId: 'WX-001',
    merchantOrderId: '',
    accountRef: null,
    syncId: '33333333-3333-4333-8333-333333333333',
    anomalies: [],
    ...overrides,
  }
}

function parsed(rows: ParsedStatementFile['rows']): ParsedStatementFile {
  return { provider: 'WECHAT', fileName: 'wechat.xlsx', fileFingerprint: 'hash', timeZone: 'Asia/Shanghai', warnings: [], rows }
}

function existing(overrides: Partial<Transaction> = {}): Transaction {
  return {
    syncId: 'existing-sync',
    serverVersion: 1,
    amount: 23.5,
    type: 'EXPENSE',
    categoryId: 1,
    categoryName: '餐饮',
    categoryIcon: '🍚',
    categoryColor: '#123456',
    merchantName: '样例商户',
    note: '历史记录',
    originalInput: null,
    date: chinaInstant('2026-09-01 08:00:00'),
    createdAt: 1,
    updatedAt: 1,
    source: 'MANUAL',
    status: 'CONFIRMED',
    aiConfidence: null,
    deletedAt: null,
    projectIds: [],
    ...overrides,
  }
}

describe('statement review modeling', () => {
  it('hides only acknowledged saves while retaining conflicts, unknown payloads and pending rows', () => {
    const file = parsed(['saved', 'conflict', 'unknown', 'pending'].map((id) =>
      sourceRow({ rowId: id, syncId: id, externalId: id })))
    const rows = createReviewRows(file, [expenseCategory], [])
    const frozen = freezeSubmissionRows(rows, ['saved', 'conflict', 'unknown'], [expenseCategory], 1000)
    const drafts: Record<string, StatementRowDraft> = Object.fromEntries(
      ['saved', 'conflict', 'unknown'].map((id) => [id, { submitted: frozen.submittedById[id], state: 'UNKNOWN' }]),
    )
    const outcome = applyBatchOutcome(drafts, rows, {
      accepted: [{ syncId: 'saved', serverVersion: 2 }],
      conflicts: [{ syncId: 'conflict', serverVersion: 3 }],
    })
    for (const history of [[], [existing({ syncId: 'saved', serverVersion: 2 })]]) {
      const materialized = materializeReviewRows(file, [expenseCategory], history, outcome)
      expect(materialized).toHaveLength(4)
      const remaining = remainingStatementRows(materialized)
      expect(remaining.map((row) => row.id)).toEqual(['conflict', 'unknown', 'pending'])
      expect(remaining.map((row) => row.state)).toEqual(['CONFLICT', 'UNKNOWN', 'PENDING'])
      expect(remaining[1].submitted).toBe(frozen.submittedById.unknown)
      expect(materialized[0].submitted).toBe(frozen.submittedById.saved)
    }
  })

  it('distinguishes exact imported rows from date-merchant-amount candidates and keeps all candidates visible', () => {
    const first = sourceRow()
    const second = sourceRow({ rowId: 'row-2', syncId: 'duplicate', externalId: 'WX-002' })
    const rows = createReviewRows(parsed([first, second]), [expenseCategory, incomeCategory], [
      existing({ syncId: first.syncId }),
      existing({ syncId: 'other-1' }),
      existing({ syncId: 'other-2' }),
    ])
    expect(rows[0].exactImported).toBe(true)
    expect(rows[0].selected).toBe(false)
    expect(rows[1].existingMatches.filter((item) => item.kind === 'SUSPECTED_DUPLICATE')).toHaveLength(3)
  })

  it('detects ordinary decimal amounts without binary multiplication false negatives', () => {
    for (const [amount, text, minor] of [[0.29, '0.29', 29n], [19.9, '19.90', 1990n], [1.15, '1.15', 115n]] as const) {
      const rows = createReviewRows(parsed([sourceRow({ amountText: text, amountMinor: minor })]), [expenseCategory], [existing({ amount })])
      expect(rows[0].existingMatches).toHaveLength(1)
      expect(rows[0].selected).toBe(false)
    }
    const precise = createReviewRows(parsed([sourceRow({ amountText: '1.01', amountMinor: 101n })]), [expenseCategory], [existing({ amount: 1.005 })])
    expect(precise[0].existingMatches).toHaveLength(0)
  })

  it('defaults refund and nonfinancial anomalies to unchecked while leaving normal rows auto-selected', () => {
    const normal = sourceRow({ rowId: 'normal' })
    const refunded = sourceRow({ rowId: 'refund', anomalies: [{ code: 'SOURCE_FULLY_REFUNDED', severity: 'excluded', message: '已全额退款' }] })
    const partial = sourceRow({ rowId: 'partial', anomalies: [{ code: 'PARTIAL_REFUND', severity: 'review', message: '部分退款' }] })
    const reviewRows = createReviewRows(parsed([normal, refunded, partial]), [expenseCategory, incomeCategory], [])
    expect(reviewRows[0].selected).toBe(true)
    expect(reviewRows[1].selected).toBe(false)
    expect(reviewRows[2].selected).toBe(false)
  })

  it('preserves frozen sync ids and exact payloads for unknown-result retries and explicit deselection', () => {
    const [row] = createReviewRows(parsed([sourceRow()]), [expenseCategory, incomeCategory], [])
    const frozen = freezeSubmissionRows([row], [row.id], [expenseCategory, incomeCategory], chinaInstant('2026-09-07 11:22:33'))
    const again = freezeSubmissionRows(frozen.rows.map((item) => ({ ...item, selected: false })), [row.id], [expenseCategory, incomeCategory], chinaInstant('2026-09-07 11:30:00'))
    expect(again.transactions[0]).toBe(frozen.transactions[0])
    expect(chinaDateValue(again.transactions[0].date)).toBe('2026-09-01')
    expect(again.transactions[0]).toMatchObject({ syncId: row.syncId, source: 'MANUAL', originalInput: null, projectIds: [] })
  })

  it('marks ambiguous writes unknown but returns validation failures to editable pending rows', () => {
    const [row] = createReviewRows(parsed([sourceRow()]), [expenseCategory, incomeCategory], [])
    const unknownDrafts = markBatchFailure({ [row.id]: { submitted: Object.freeze(existing({ syncId: row.syncId })) as StatementReviewRow['submitted'] } }, [row.id], false)
    const editableDrafts = markBatchFailure({ [row.id]: { submitted: Object.freeze(existing({ syncId: row.syncId })) as StatementReviewRow['submitted'] } }, [row.id], true)
    const unknown = reconcileReviewRows([{ ...row, submitted: unknownDrafts[row.id].submitted, state: unknownDrafts[row.id].state ?? 'UNKNOWN', selectionMode: 'include' }], parsed([sourceRow()]), [expenseCategory, incomeCategory], [])
    expect(unknown[0].state).toBe('UNKNOWN')
    expect(editableDrafts[row.id].state).toBe('PENDING')
    expect(editableDrafts[row.id].submitted).toBeUndefined()
  })

  it('filters by anomalies and keeps hidden selections intact across sorts', () => {
    const rows = createReviewRows(parsed([
      sourceRow({ rowId: 'one', sourceCategory: '餐饮' }),
      sourceRow({ rowId: 'two', sourceCategory: '出行', anomalies: [{ code: 'PARTIAL_REFUND', severity: 'review', message: '部分退款' }] }),
    ]), [expenseCategory, incomeCategory], [])
    const selected = rows.map((row, index) => ({ ...row, selectionMode: index === 1 ? 'include' : row.selectionMode, selected: index === 1 || row.selected }))
    const filtered = filterRows(selected, { ...defaultQuickFilters(), anomaly: 'PARTIAL_REFUND' })
    const sorted = sortRows(filtered, 'merchant', 'asc')
    expect(sorted).toHaveLength(1)
    expect(selectedImportRows(selected)).toHaveLength(2)
  })

  it('reconciles edited date type amount and merchant against fresh duplicate checks without losing deliberate nulls', () => {
    const base = createReviewRows(parsed([sourceRow()]), [expenseCategory, incomeCategory], [])
    const edited = [{ ...base[0], merchantName: '自定义商户', note: '改过', amountInput: '20.00', type: null, categoryId: null, selectionMode: 'exclude' as const }]
    const refreshed = reconcileReviewRows(edited, parsed([sourceRow()]), [expenseCategory, incomeCategory], [existing({ syncId: base[0].syncId })])
    expect(refreshed[0].merchantName).toBe('自定义商户')
    expect(refreshed[0].note).toBe('改过')
    expect(refreshed[0].type).toBeNull()
    expect(refreshed[0].categoryId).toBeNull()
    expect(refreshed[0].selected).toBe(false)
  })

  it('requires explicit project confirmation snapshots and invalidates bypass after changes', () => {
    const [row] = createReviewRows(parsed([sourceRow()]), [expenseCategory, incomeCategory], [])
    const confirmation = buildProjectConfirmation([activeProject], [{ ...row, projectIds: [] }], false, '')
    expect(confirmation?.reason).toBe('missing-projects')
    expect(confirmationStillMatches(confirmation!, [activeProject], [{ ...row, projectIds: [] }], false, '')).toBe(true)
    expect(confirmationStillMatches(confirmation!, [activeProject], [{ ...row, projectIds: [activeProject.projectId] }], false, '')).toBe(false)
    expect(confirmationStillMatches(confirmation!, [{ ...activeProject, version: 2 }], [{ ...row, projectIds: [] }], false, '')).toBe(false)
    expect(confirmationStillMatches(confirmation!, [activeProject], [{ ...row, amountInput: '24.00', projectIds: [] }], false, '')).toBe(false)
  })

  it('applies saved and conflict outcomes without overwriting other frozen rows', () => {
    const rows = createReviewRows(parsed([sourceRow(), sourceRow({ rowId: 'row-2', syncId: 'tx-2', externalId: 'WX-2' })]), [expenseCategory, incomeCategory], [])
    const drafts = {
      [rows[0].id]: { submitted: Object.freeze(existing({ syncId: rows[0].syncId })) as StatementReviewRow['submitted'] },
      [rows[1].id]: { submitted: Object.freeze(existing({ syncId: rows[1].syncId })) as StatementReviewRow['submitted'] },
    }
    const next = applyBatchOutcome(drafts, rows, {
      accepted: [{ syncId: rows[0].syncId, serverVersion: 2 }],
      conflicts: [{ syncId: rows[1].syncId, serverVersion: 3 }],
    })
    expect(next[rows[0].id].state).toBe('SAVED')
    expect(next[rows[1].id].state).toBe('CONFLICT')
  })

  it('uses china-day duplicate keys independent of host timezone assumptions', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-09-01T12:00:00-07:00'))
    const rows = createReviewRows(parsed([sourceRow()]), [expenseCategory, incomeCategory], [existing()])
    expect(rows[0].existingMatches.some((item) => item.kind === 'SUSPECTED_DUPLICATE')).toBe(true)
    vi.useRealTimers()
  })

  it('separates default-excluded and exact-imported rows and never includes them in select-all', () => {
    const sources = [
      sourceRow({ rowId: 'normal', syncId: 'normal', merchantName: 'normal' }),
      sourceRow({ rowId: 'review', syncId: 'review', merchantName: 'review', sourceCategory: '待指定分类' }),
      sourceRow({ rowId: 'refund', syncId: 'refund', merchantName: 'refund', anomalies: [{ code: 'CONFIRMED_REFUND_OFFSET', severity: 'excluded', message: '退款对冲' }] }),
      sourceRow({ rowId: 'exact', syncId: 'exact', merchantName: 'exact' }),
      sourceRow({ rowId: 'saved', syncId: 'saved', merchantName: 'saved' }),
      sourceRow({ rowId: 'conflict', syncId: 'conflict', merchantName: 'conflict' }),
    ]
    const drafts = { saved: { state: 'SAVED' as const }, conflict: { state: 'CONFLICT' as const } }
    const rows = materializeReviewRows(parsed(sources), [expenseCategory], [existing({ syncId: 'exact', merchantName: 'exact' })], drafts)
    const tables = partitionStatementRows(rows)
    expect(tables.excluded.map((row) => row.id)).toEqual(['refund', 'exact'])
    expect(statementBulkSelection(rows)).toEqual({ count: 2, checked: false, indeterminate: true })
    const all = selectStatementRows(drafts, rows, true)
    expect(all.normal.selectionMode).toBe('include')
    expect(all.review.selectionMode).toBe('include')
    expect(all.refund).toBeUndefined()
    expect(all.exact).toBeUndefined()
    expect(all.saved).toEqual(drafts.saved)
    expect(all.conflict).toEqual(drafts.conflict)
    const selected = materializeReviewRows(parsed(sources), [expenseCategory], [existing({ syncId: 'exact', merchantName: 'exact' })], all)
    expect(statementBulkSelection(selected)).toEqual({ count: 2, checked: true, indeterminate: false })
    expect(selected.find((row) => row.id === 'refund')?.selected).toBe(false)
  })

  it('limits select-all to the visible main rows without clearing hidden or individually chosen excluded rows', () => {
    const sources = [
      sourceRow({ rowId: 'visible', merchantName: 'visible' }),
      sourceRow({ rowId: 'hidden', merchantName: 'hidden' }),
      sourceRow({ rowId: 'refund', anomalies: [{ code: 'SOURCE_FULLY_REFUNDED', severity: 'excluded', message: '已退款' }] }),
    ]
    const drafts = { hidden: { selectionMode: 'include' as const }, refund: { selectionMode: 'include' as const } }
    const rows = materializeReviewRows(parsed(sources), [expenseCategory], [], drafts)
    const displayed = filterRows(rows, { ...defaultQuickFilters(), search: 'visible' })
    const next = selectStatementRows(drafts, displayed, false)
    expect(next.visible.selectionMode).toBe('exclude')
    expect(next.hidden.selectionMode).toBe('include')
    expect(next.refund.selectionMode).toBe('include')
    expect(statementBulkSelection(partitionStatementRows(rows).excluded)).toEqual({ count: 0, checked: false, indeterminate: false })
  })

  it('changes only selection for unknown-result retries and preserves their exact frozen payload', () => {
    const sources = [sourceRow()]
    const [row] = createReviewRows(parsed(sources), [expenseCategory], [])
    const frozen = freezeSubmissionRows([row], [row.id], [expenseCategory], Date.now()).transactions[0]
    const drafts = { [row.id]: { state: 'UNKNOWN' as const, submitted: frozen, selectionMode: 'exclude' as const } }
    const rows = materializeReviewRows(parsed(sources), [expenseCategory], [], drafts)
    const selected = selectStatementRows(drafts, rows, true)
    expect(selected[row.id].submitted).toBe(frozen)
    expect(selected[row.id].state).toBe('UNKNOWN')
    expect(selected[row.id].selectionMode).toBe('include')
  })
})
