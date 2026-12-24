import { transactionCategoryFields } from '../categories'
import { reviewAmount } from '../ai/drafts'
import { importNeedsProjectConfirmation } from '../projects/selection'
import type { ProjectBinding } from '../projects/types'
import type { LedgerCategory, Transaction, TransactionType } from '../types'
import { defaultRowNote } from './adapters'
import { chinaDateValue, replaceChinaDate } from './chinaTime'
import { matchStatementCategories, statementCategoryKey } from './categoryMatching'
import type { StatementCategoryMatch } from './categoryMatching'
import type {
  ExistingStatementMatch,
  ParsedStatementFile,
  StatementAnomaly,
  StatementIndexMaps,
  StatementQuickFilters,
  StatementReviewRow,
  StatementRowDraft,
  StatementSortDirection,
  StatementSortKey,
} from './types'
import { containsSearchText, nonBlank, normalizeMerchant, sanitizePersistedText } from './text'

export interface StatementSaveConfirmation {
  selectionSignature: string
  reason: 'missing-projects' | 'projects-unavailable'
  message: string
}

function amountMinorFromInput(value: string) {
  const reviewed = reviewAmount(value)
  if (reviewed.error || reviewed.normalized === null || reviewed.minor === null) throw new Error(reviewed.error || '金额无效')
  return { normalized: reviewed.normalized, minor: reviewed.minor, amount: Number(reviewed.normalized) }
}

function duplicateKey(type: TransactionType | null, dateInput: string, merchantName: string | null, amountMinor: bigint | null) {
  const merchant = normalizeMerchant(merchantName)
  return type && merchant && amountMinor !== null ? `${type}|${dateInput}|${merchant}|${amountMinor}` : null
}

function safeExistingAmountMinor(amount: number) {
  if (!Number.isFinite(amount)) return null
  const reviewed = reviewAmount(String(amount))
  return reviewed.error ? null : reviewed.minor
}

export function createStatementIndexes(existing: readonly Transaction[], categories: readonly LedgerCategory[]): StatementIndexMaps {
  const exactBySyncId = new Map(existing.map((item) => [item.syncId, item]))
  const duplicateByKey = new Map<string, Transaction[]>()
  for (const item of existing) {
    if (item.deletedAt != null) continue
    const amountMinor = safeExistingAmountMinor(item.amount)
    if (amountMinor === null) continue
    const key = duplicateKey(item.type, chinaDateValue(item.date), item.merchantName, amountMinor)
    if (!key) continue
    const list = duplicateByKey.get(key) ?? []
    list.push(item)
    duplicateByKey.set(key, list)
  }
  return { categories, exactBySyncId, duplicateByKey }
}

function combinedMatches(exact: Transaction | undefined, duplicates: readonly Transaction[]) {
  const matches: ExistingStatementMatch[] = []
  const seen = new Set<string>()
  if (exact) {
    matches.push({ kind: 'EXACT_SYNC', transaction: exact })
    seen.add(exact.syncId)
  }
  for (const transaction of duplicates) {
    if (seen.has(transaction.syncId)) continue
    matches.push({ kind: 'SUSPECTED_DUPLICATE', transaction })
    seen.add(transaction.syncId)
  }
  return matches
}

function mergeAnomalies(base: readonly StatementAnomaly[], extra: readonly StatementAnomaly[]) {
  const merged = [...base]
  for (const anomaly of extra) {
    if (!merged.some((item) => item.code === anomaly.code && item.message === anomaly.message)) merged.push(anomaly)
  }
  return merged
}

function currentType(source: ParsedStatementFile['rows'][number], draft?: StatementRowDraft) {
  return draft?.typeTouched ? draft.type ?? null : source.transactionType
}

function currentCategory(
  source: ParsedStatementFile['rows'][number], matches: ReadonlyMap<string, StatementCategoryMatch>, type: TransactionType | null, draft?: StatementRowDraft,
) {
  if (draft?.submitted) return draft.submitted.categoryId
  if (draft?.categoryTouched) return draft.categoryId ?? null
  return matches.get(statementCategoryKey(source, type))?.categoryId ?? null
}

function currentAmountInput(source: ParsedStatementFile['rows'][number], draft?: StatementRowDraft) {
  return draft?.amountInput ?? source.amountText
}

function currentDateInput(source: ParsedStatementFile['rows'][number], draft?: StatementRowDraft) {
  return draft?.dateInput ?? source.dateInput
}

function currentMerchantName(source: ParsedStatementFile['rows'][number], draft?: StatementRowDraft) {
  return draft?.merchantName ?? (source.merchantName ?? '')
}

function currentProjects(draft?: StatementRowDraft) {
  return draft?.projectIds ?? []
}

function currentNote(source: ParsedStatementFile['rows'][number], draft?: StatementRowDraft) {
  return draft?.note ?? defaultRowNote(source)
}

function derivedAnomalies(
  source: ParsedStatementFile['rows'][number], matches: readonly ExistingStatementMatch[],
  categoryId: number | null, type: TransactionType | null, amountInput: string, dateInput: string, merchantName: string, note: string,
) {
  const extras: StatementAnomaly[] = []
  let amountMinor: bigint | null = null
  try { amountMinor = amountMinorFromInput(amountInput).minor } catch {
    extras.push({ code: 'AMOUNT_REQUIRES_REVIEW', severity: 'review', message: '金额未能安全识别为正数人民币两位小数，请人工核对。' })
  }
  if (!type) extras.push({ code: 'TYPE_REQUIRES_REVIEW', severity: 'review', message: '该行未能安全判断为收入或支出，请人工选择。' })
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateInput)) extras.push({ code: 'DATE_REQUIRES_REVIEW', severity: 'review', message: '交易日期无效，请人工核对。' })
  if (!nonBlank(merchantName)) extras.push({ code: 'DUPLICATE_CANDIDATE', severity: 'review', message: '商户为空时不能据此判断历史重复，请人工核对。' })
  if (type && categoryId === null) extras.push({ code: 'CATEGORY_REQUIRES_REVIEW', severity: 'review', message: '当前账本没有可直接匹配的同类型分类，请人工选择。' })
  if (merchantName.length > 4000 || note.length > 4000) extras.push({
    code: 'TEXT_REQUIRES_REVIEW', severity: 'review', message: '商户或备注超过现有账目接口的 4000 字符上限，请缩短后保存。',
  })
  if (matches.some((item) => item.kind === 'EXACT_SYNC')) extras.push({
    code: 'EXACT_IMPORTED', severity: 'blocked', message: '同一稳定编号的记录已存在于账本中，本次不会覆盖旧记录。',
  })
  const duplicateCount = matches.filter((item) => item.kind === 'SUSPECTED_DUPLICATE').length
  if (duplicateCount > 0 && nonBlank(merchantName) && amountMinor !== null) extras.push({
    code: 'DUPLICATE_CANDIDATE', severity: 'review', message: `已找到 ${duplicateCount} 条同一中国日历日、同商户、同金额的历史候选，请先比对后再决定。`,
  })
  return mergeAnomalies(source.anomalies.filter((item) => item.code !== 'DUPLICATE_CANDIDATE'), extras)
}

function reviewFlags(anomalies: readonly StatementAnomaly[]) {
  const exactImported = anomalies.some((item) => item.code === 'EXACT_IMPORTED')
  const excludedByDefault = anomalies.some((item) => item.severity === 'excluded' || item.severity === 'blocked')
  const requiresReview = anomalies.some((item) => item.severity === 'review')
  return { exactImported, excludedByDefault, requiresReview }
}

function defaultSelection(flags: ReturnType<typeof reviewFlags>) {
  return !flags.exactImported && !flags.excludedByDefault && !flags.requiresReview
}

function rowSelected(draft: StatementRowDraft | undefined, selectable: boolean, autoSelected: boolean) {
  if (!selectable) return false
  switch (draft?.selectionMode ?? 'auto') {
    case 'include': return true
    case 'exclude': return false
    default: return autoSelected
  }
}

export function materializeReviewRows(
  parsed: ParsedStatementFile | null, categories: readonly LedgerCategory[], existing: readonly Transaction[], drafts: Readonly<Record<string, StatementRowDraft>>,
  categoryMatches: readonly StatementCategoryMatch[] = matchStatementCategories(parsed, categories),
) {
  if (!parsed) return []
  const indexes = createStatementIndexes(existing, categories)
  const matchesByCategory = new Map(categoryMatches.map((match) => [match.key, match]))
  return parsed.rows.map((source): StatementReviewRow => {
    const draft = drafts[source.rowId]
    const type = currentType(source, draft)
    const categoryId = currentCategory(source, matchesByCategory, type, draft)
    const amountInput = currentAmountInput(source, draft)
    const dateInput = currentDateInput(source, draft)
    const merchantName = currentMerchantName(source, draft)
    const note = currentNote(source, draft)
    const amountMinor = (() => { try { return amountMinorFromInput(amountInput).minor } catch { return null } })()
    const matches = combinedMatches(
      indexes.exactBySyncId.get(source.syncId),
      indexes.duplicateByKey.get(duplicateKey(type, dateInput, merchantName, amountMinor) ?? '') ?? [],
    )
    const anomalies = derivedAnomalies(source, matches, categoryId, type, amountInput, dateInput, merchantName, note)
    const flags = reviewFlags(anomalies)
    const state = draft?.state ?? 'PENDING'
    const selectable = !flags.exactImported && state !== 'SAVED' && state !== 'CONFLICT'
    return {
      id: source.rowId,
      provider: source.provider,
      rowNumber: source.rowNumber,
      syncId: source.syncId,
      occurredAtText: source.occurredAtText,
      occurredAtMillis: source.occurredAtMillis,
      dateInput,
      sourceCategory: source.sourceCategory,
      merchantName,
      description: source.description ?? '',
      paymentMethod: source.paymentMethod ?? '',
      status: source.status,
      amountInput,
      type,
      incomeRule: source.incomeRule,
      categoryId,
      note,
      projectIds: currentProjects(draft),
      state,
      selectionMode: draft?.selectionMode ?? 'auto',
      selected: rowSelected(draft, selectable, defaultSelection(flags)),
      selectable,
      exactImported: flags.exactImported,
      requiresReview: flags.requiresReview,
      excludedByDefault: flags.excludedByDefault,
      existingMatches: matches,
      anomalies,
      submitted: draft?.submitted,
    }
  })
}

export function createReviewRows(parsed: ParsedStatementFile, categories: readonly LedgerCategory[], existing: readonly Transaction[]) {
  return materializeReviewRows(parsed, categories, existing, {})
}

export function reconcileReviewRows(
  current: readonly StatementReviewRow[], parsed: ParsedStatementFile, categories: readonly LedgerCategory[], existing: readonly Transaction[],
) {
  const drafts = current.reduce<Record<string, StatementRowDraft>>((all, row) => {
    all[row.id] = {
      merchantName: row.merchantName,
      amountInput: row.amountInput,
      dateInput: row.dateInput,
      note: row.note,
      type: row.type,
      typeTouched: row.type !== parsed.rows.find((item) => item.rowId === row.id)?.transactionType,
      categoryId: row.categoryId,
      categoryTouched: true,
      projectIds: row.projectIds,
      selectionMode: row.selectionMode,
      state: row.state,
      submitted: row.submitted,
    }
    return all
  }, {})
  return materializeReviewRows(parsed, categories, existing, drafts)
}

export function statementRowError(row: StatementReviewRow, categories: readonly LedgerCategory[]) {
  if (row.exactImported) return '这条稳定编号已存在，不会覆盖旧账目。'
  if (!row.type) return '请选择收入或支出。'
  if (row.merchantName.length > 4000 || row.note.length > 4000) return '请将商户和备注分别缩短到 4000 字符以内。'
  try { amountMinorFromInput(row.amountInput) } catch (reason) { return reason instanceof Error ? reason.message : '金额无效' }
  try { replaceChinaDate(row.occurredAtMillis, row.dateInput) } catch { return '请选择有效的交易日期。' }
  const selected = categories.find((category) => category.id === row.categoryId)
  if (!selected || selected.type !== row.type) return '请选择当前账本中的同类型分类。'
  return ''
}

function persistedProjects(selection: StatementReviewRow['projectIds']) {
  return selection === undefined ? [] : [...selection]
}

export function transactionForStatementRow(row: StatementReviewRow, categories: readonly LedgerCategory[], frozenAt: number) {
  if (row.submitted) return row.submitted
  const error = statementRowError(row, categories)
  if (error) throw new Error(error)
  const category = categories.find((item) => item.id === row.categoryId)!
  const amount = amountMinorFromInput(row.amountInput).amount
  const transaction: Transaction = {
    syncId: row.syncId,
    serverVersion: 0,
    amount,
    type: row.type!,
    ...transactionCategoryFields({ type: row.type!, categoryName: category.name }, [...categories]),
    merchantName: nonBlank(row.merchantName),
    note: sanitizePersistedText(row.note),
    originalInput: null,
    date: replaceChinaDate(row.occurredAtMillis, row.dateInput),
    createdAt: frozenAt,
    updatedAt: frozenAt,
    source: 'MANUAL',
    status: 'CONFIRMED',
    aiConfidence: null,
    deletedAt: null,
    projectIds: persistedProjects(row.projectIds),
  }
  return Object.freeze(transaction)
}

export function freezeSelection(rows: readonly StatementReviewRow[], categories: readonly LedgerCategory[]) {
  const selected = rows.filter((row) => row.selected && (row.state === 'PENDING' || row.state === 'UNKNOWN'))
  const submittedById: Record<string, Readonly<Transaction>> = {}
  const transactions: Transaction[] = []
  const frozenAt = Date.now()
  selected.forEach((row, index) => {
    const transaction = transactionForStatementRow(row, categories, frozenAt + index)
    submittedById[row.id] = transaction
    transactions.push(transaction)
  })
  return { submittedById, transactions }
}

export function freezeSubmissionRows(
  rows: readonly StatementReviewRow[], ids: readonly string[], categories: readonly LedgerCategory[], frozenAt: number,
) {
  const submittedById: Record<string, Readonly<Transaction>> = {}
  const transactions: Transaction[] = []
  const selected = new Set(ids)
  const nextRows = rows.map((row, index) => {
    if (!selected.has(row.id)) return row
    const transaction = row.submitted ?? transactionForStatementRow(row, categories, frozenAt + index)
    submittedById[row.id] = transaction
    transactions.push(transaction)
    return { ...row, submitted: transaction }
  })
  return { submittedById, transactions, rows: nextRows }
}

export interface BatchPushResult {
  accepted: { syncId: string; serverVersion: number }[]
  conflicts: { syncId: string; serverVersion: number }[]
}

export function applyBatchOutcome(drafts: Readonly<Record<string, StatementRowDraft>>, rows: readonly StatementReviewRow[], outcome: BatchPushResult) {
  const accepted = new Set(outcome.accepted.map((entry) => entry.syncId))
  const conflicts = new Set(outcome.conflicts.map((entry) => entry.syncId))
  let next = { ...drafts }
  for (const row of rows) {
    if (accepted.has(row.syncId)) next = replaceDraft(next, row.id, { ...(next[row.id] ?? {}), state: 'SAVED', selectionMode: 'exclude' })
    else if (conflicts.has(row.syncId)) next = replaceDraft(next, row.id, { ...(next[row.id] ?? {}), state: 'CONFLICT', selectionMode: 'exclude' })
  }
  return next
}

export function markBatchFailure(
  drafts: Readonly<Record<string, StatementRowDraft>>, ids: readonly string[], safeToEdit: boolean,
) {
  let next = { ...drafts }
  for (const id of ids) next = replaceDraft(next, id, {
    ...(next[id] ?? {}),
    state: safeToEdit ? 'PENDING' : 'UNKNOWN',
    ...(safeToEdit ? { submitted: undefined } : {}),
  })
  return next
}

export function selectedImportRows(rows: readonly StatementReviewRow[]) {
  return rows.filter((row) => row.selected && (row.state === 'PENDING' || row.state === 'UNKNOWN'))
}

export function remainingStatementRows(rows: readonly StatementReviewRow[]) {
  return rows.filter((row) => row.state !== 'SAVED')
}

export function partitionStatementRows(rows: readonly StatementReviewRow[]) {
  const main: StatementReviewRow[] = []
  const excluded: StatementReviewRow[] = []
  for (const row of rows) (row.excludedByDefault || row.exactImported ? excluded : main).push(row)
  return { main, excluded }
}

export function statementBulkSelection(rows: readonly StatementReviewRow[]) {
  const selectable = rows.filter((row) => row.selectable && !row.excludedByDefault && !row.exactImported)
  const selected = selectable.filter((row) => row.selected).length
  return {
    count: selectable.length,
    checked: selectable.length > 0 && selected === selectable.length,
    indeterminate: selected > 0 && selected < selectable.length,
  }
}

export function selectStatementRows(
  drafts: Readonly<Record<string, StatementRowDraft>>, rows: readonly StatementReviewRow[], selected: boolean,
) {
  const next = { ...drafts }
  for (const row of rows) {
    if (!row.selectable || row.excludedByDefault || row.exactImported) continue
    next[row.id] = { ...next[row.id], selectionMode: selected ? 'include' : 'exclude' }
  }
  return next
}

export function selectedTotals(rows: readonly StatementReviewRow[]) {
  return selectedImportRows(rows).reduce((total, row) => {
    try {
      const amount = amountMinorFromInput(row.amountInput).minor
      if (row.type === 'INCOME') total.income += amount
      else if (row.type === 'EXPENSE') total.expense += amount
      else total.incomplete++
    } catch {
      total.incomplete++
    }
    return total
  }, { income: 0n, expense: 0n, incomplete: 0 })
}

export function defaultQuickFilters(): StatementQuickFilters {
  return { search: '', dateFrom: '', dateTo: '', type: 'ALL', status: 'ALL', anomaly: 'ALL', sourceCategory: 'ALL', existing: 'ALL' }
}

export function filterRows(rows: readonly StatementReviewRow[], filters: StatementQuickFilters) {
  return rows.filter((row) => {
    if (filters.dateFrom && row.dateInput < filters.dateFrom || filters.dateTo && row.dateInput > filters.dateTo) return false
    if (filters.type === 'UNSET' && row.type) return false
    if (filters.type !== 'ALL' && filters.type !== 'UNSET' && row.type !== filters.type) return false
    if (filters.status === 'SELECTED' && !row.selected) return false
    if (filters.status === 'AUTO' && (row.requiresReview || row.excludedByDefault || row.exactImported)) return false
    if (filters.status === 'REVIEW' && (!row.requiresReview || row.excludedByDefault || row.exactImported)) return false
    if (filters.status === 'EXCLUDED' && !row.excludedByDefault && !row.exactImported) return false
    if (['PENDING', 'SAVED', 'CONFLICT', 'UNKNOWN'].includes(filters.status) && row.state !== filters.status) return false
    if (filters.anomaly !== 'ALL' && !row.anomalies.some((item) => item.code === filters.anomaly)) return false
    if (filters.sourceCategory !== 'ALL' && row.sourceCategory !== filters.sourceCategory) return false
    if (filters.existing === 'NONE' && row.existingMatches.length > 0) return false
    if (filters.existing === 'EXACT' && !row.existingMatches.some((item) => item.kind === 'EXACT_SYNC')) return false
    if (filters.existing === 'DUPLICATE' && !row.existingMatches.some((item) => item.kind === 'SUSPECTED_DUPLICATE')) return false
    return containsSearchText([row.merchantName, row.note, row.sourceCategory, row.description, row.status], filters.search)
  })
}

function sortValue(row: StatementReviewRow, key: StatementSortKey) {
  switch (key) {
    case 'amount': return (() => { try { return amountMinorFromInput(row.amountInput).minor } catch { return null } })()
    case 'merchant': return row.merchantName
    case 'sourceCategory': return row.sourceCategory
    case 'status': return row.status
    default: {
      try { return replaceChinaDate(row.occurredAtMillis, row.dateInput) }
      catch { return null }
    }
  }
}

export function sortRows(rows: readonly StatementReviewRow[], key: StatementSortKey, direction: StatementSortDirection) {
  const ordered = [...rows]
  ordered.sort((left, right) => {
    const leftValue = sortValue(left, key)
    const rightValue = sortValue(right, key)
    let comparison = 0
    if (typeof leftValue === 'bigint' && typeof rightValue === 'bigint') comparison = leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0
    else if (typeof leftValue === 'number' && typeof rightValue === 'number') comparison = leftValue - rightValue
    else comparison = String(leftValue ?? '').localeCompare(String(rightValue ?? ''), 'zh-CN', { numeric: true })
    if (!comparison) comparison = left.rowNumber - right.rowNumber
    return direction === 'asc' ? comparison : -comparison
  })
  return ordered
}

export function activeProjectNames(projects: readonly ProjectBinding[]) {
  return projects.filter((project) => project.active).map((project) => project.name)
}

export function buildProjectConfirmation(
  projects: readonly ProjectBinding[], rows: readonly StatementReviewRow[], projectsLoading: boolean, projectsError: string,
) {
  const selected = selectedImportRows(rows)
  if (!selected.length) return null
  const signature = JSON.stringify({
    rows: selected.map((row) => ({
      id: row.id, projectIds: persistedProjects(row.projectIds), amount: row.amountInput, type: row.type,
      date: row.dateInput, categoryId: row.categoryId, merchant: row.merchantName, note: row.note,
    })).sort((left, right) => left.id.localeCompare(right.id)),
    projects: projects.filter((project) => project.active).map((project) => ({
      id: project.projectId, ledgerId: project.ledgerId, version: project.version,
      startDate: project.startDate, endDate: project.endDate,
    })).sort((left, right) => left.id.localeCompare(right.id)),
  })
  if ((projectsLoading || projectsError) && selected.some((row) => !row.projectIds?.length)) return {
    selectionSignature: `${signature}|projects:${projectsLoading ? 'loading' : 'error'}`,
    reason: 'projects-unavailable',
    message: projectsLoading
      ? '项目配置仍在读取；若继续保存，未标项目的记录将按当前空标签写入。'
      : '项目配置暂未读取成功；若继续保存，未标项目的记录将按当前空标签写入。',
  } satisfies StatementSaveConfirmation
  if (importNeedsProjectConfirmation(projects, selected.map((row) => ({ projectIds: persistedProjects(row.projectIds) })))) return {
    selectionSignature: `${signature}|projects:ready`,
    reason: 'missing-projects',
    message: `当前存在生效项目；已勾选记录里仍有未标项目的项。项目只是额外标签，不会改变账本、月份或日期。`,
  } satisfies StatementSaveConfirmation
  return null
}

export function needsProjectConfirmation(projects: readonly ProjectBinding[], rows: readonly StatementReviewRow[]) {
  return Boolean(buildProjectConfirmation(projects, rows, false, ''))
}

export function confirmationStillMatches(
  confirmation: StatementSaveConfirmation, projects: readonly ProjectBinding[], rows: readonly StatementReviewRow[], projectsLoading: boolean, projectsError: string,
) {
  const current = buildProjectConfirmation(projects, rows, projectsLoading, projectsError)
  return current !== null && current.selectionSignature === confirmation.selectionSignature && current.reason === confirmation.reason
}

export function replaceDraft(drafts: Readonly<Record<string, StatementRowDraft>>, id: string, draft: StatementRowDraft | undefined) {
  const next = { ...drafts }
  if (!draft) delete next[id]
  else next[id] = draft
  return next
}
