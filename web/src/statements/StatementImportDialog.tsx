import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import type { BookkeeperApi, LedgerParticipant } from '../api'
import { ApiError } from '../api'
import { DialogBackdrop } from '../DialogBackdrop'
import { formatInventoryMoney } from '../inventory/money'
import { isAbortError } from '../inventory/errors'
import { ProjectSelector } from '../projects/ProjectSelector'
import type { ProjectBinding, ProjectSelection } from '../projects/types'
import type { LedgerCategory, Transaction } from '../types'
import { parseStatementFile } from './adapters'
import {
  activeProjectNames,
  applyBatchOutcome,
  buildProjectConfirmation,
  confirmationStillMatches,
  defaultQuickFilters,
  filterRows,
  freezeSelection,
  markBatchFailure,
  materializeReviewRows,
  partitionStatementRows,
  remainingStatementRows,
  replaceDraft,
  selectStatementRows,
  selectedImportRows,
  selectedTotals,
  sortRows,
  statementBulkSelection,
  statementRowError,
  type StatementSaveConfirmation,
} from './model'
import { actionableCategoryMatches, aiCategoryCandidates, matchStatementCategories } from './categoryMatching'
import { StatementCategoryMapping } from './StatementCategoryMapping'
import { StatementInboxPanel } from './StatementInboxPanel'
import { StatementMatchDetails } from './StatementMatchDetails'
import { StatementSelectAll, StatementSortButton } from './StatementTableControls'
import { useAiCategoryMatching } from './useAiCategoryMatching'
import { AI_CATEGORY_MATCHING_ENABLED } from './features'
import './statements.css'
import type {
  ParsedStatementFile,
  StatementAnomalyCode,
  StatementQuickFilters,
  StatementReviewRow,
  StatementRowDraft,
  StatementSortDirection,
  StatementSortKey,
} from './types'
import { formatChinaTimestamp, replaceChinaDate } from './chinaTime'

function importMessage(reason: unknown) {
  if (reason instanceof ApiError) {
    if ([401, 403].includes(reason.status)) return '当前账号或账本权限已变化，请关闭后重新进入。'
    if (reason.status >= 500) return '云端暂时不可用；已保留本地勾选和稳定编号，请稍后重试。'
  }
  return reason instanceof Error ? reason.message : '账单导入失败，请重试'
}

function rowMode(row: StatementReviewRow) {
  if (row.state === 'SAVED') return 'saved'
  if (row.state === 'CONFLICT') return 'conflict'
  if (row.state === 'UNKNOWN') return 'unknown'
  if (row.exactImported || row.excludedByDefault) return 'excluded'
  if (row.requiresReview) return 'review'
  return 'auto'
}

function rowLabel(row: StatementReviewRow) {
  if (row.state === 'SAVED') return '已保存'
  if (row.state === 'CONFLICT') return '云端冲突'
  if (row.state === 'UNKNOWN') return '结果待查'
  if (row.exactImported) return '稳定编号已存在'
  if (row.excludedByDefault) return '默认排除'
  if (row.requiresReview) return '需复核'
  return '待导入'
}

const anomalyLabels: Record<StatementAnomalyCode, string> = {
  CONFIRMED_REFUND_OFFSET: '已确认退款对冲',
  SOURCE_FULLY_REFUNDED: '源支出已全额退款',
  ZERO_AMOUNT: '零元记录',
  YUEBAO_AUTO_TRANSFER: '余额宝内部转账',
  INVESTMENT_PURCHASE: '投资买入默认排除',
  UNLINKED_REFUND: '退款收入缺少原单链接',
  PARTIAL_REFUND: '部分退款需复核',
  NON_FINANCIAL_DIRECTION: '不计收支待判定',
  UNSETTLED_STATUS: '状态不适合直接入账',
  MISSING_EXTERNAL_ID: '缺少外部交易号',
  DUPLICATE_EXTERNAL_ID: '外部交易号重复',
  AMOUNT_REQUIRES_REVIEW: '金额需复核',
  TYPE_REQUIRES_REVIEW: '收支方向需复核',
  CATEGORY_REQUIRES_REVIEW: '分类需复核',
  DATE_REQUIRES_REVIEW: '日期需复核',
  DUPLICATE_CANDIDATE: '疑似重复',
  EXACT_IMPORTED: '已导入过',
  NON_CNY_INPUT: '非人民币或币种不明',
  TEXT_REQUIRES_REVIEW: '商户或备注过长',
}

function sortToggle(currentKey: StatementSortKey, currentDirection: StatementSortDirection, nextKey: StatementSortKey) {
  if (currentKey !== nextKey) return { key: nextKey, direction: (nextKey === 'occurredAt' ? 'desc' : 'asc') as StatementSortDirection }
  return { key: currentKey, direction: (currentDirection === 'asc' ? 'desc' : 'asc') as StatementSortDirection }
}

function anomalyOptions(rows: readonly StatementReviewRow[]) {
  const set = new Set<StatementAnomalyCode>()
  for (const row of rows) for (const anomaly of row.anomalies) set.add(anomaly.code)
  return [...set.values()]
}

function sourceCategoryOptions(rows: readonly StatementReviewRow[]) {
  return [...new Set(rows.map((row) => row.sourceCategory))].sort((left, right) => left.localeCompare(right, 'zh-CN'))
}

function unresolvedFrozenRows(rows: readonly StatementReviewRow[]) {
  return rows.filter((row) => row.submitted && row.state !== 'SAVED')
}

function rowTime(row: StatementReviewRow) {
  try { return formatChinaTimestamp(replaceChinaDate(row.occurredAtMillis, row.dateInput)) }
  catch { return '日期待核对' }
}

function invalidateSequence(ref: { current: number }) {
  ref.current += 1
}

function abortCurrentController(ref: { current: AbortController | null }) {
  ref.current?.abort()
}

export function StatementImportDialog({
  api, ledgerId, ledgerName, categories: ledgerCategories, projects, projectsLoading, projectsError, canViewIncome, onRequestSensitive, onClose, onCommitted, onRetryProjects,
}: {
  api: BookkeeperApi
  ledgerId: string
  ledgerName: string
  categories: LedgerCategory[]
  projects: ProjectBinding[]
  projectsLoading: boolean
  projectsError: string
  canViewIncome: boolean
  onRequestSensitive: () => Promise<void>
  onClose: () => void
  onCommitted: () => Promise<void>
  onRetryProjects?: () => void
}) {
  const [parsed, setParsed] = useState<ParsedStatementFile | null>(null)
  const [drafts, setDrafts] = useState<Record<string, StatementRowDraft>>({})
  const [filters, setFilters] = useState<StatementQuickFilters>(() => defaultQuickFilters())
  const [sortKey, setSortKey] = useState<StatementSortKey>('occurredAt')
  const [sortDirection, setSortDirection] = useState<StatementSortDirection>('desc')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [operation, setOperation] = useState<'parsing' | 'saving' | 'refreshing' | ''>('')
  const [participantsState, setParticipantsState] = useState<{ ledgerId: string; list: LedgerParticipant[] }>({ ledgerId: '', list: [] })
  const [recordedByUserId, setRecordedByUserId] = useState('')
  const [fileSelection, setFileSelection] = useState(0)
  const [bulkProjectSelection, setBulkProjectSelection] = useState<ProjectSelection>([])
  const [bulkCategoryId, setBulkCategoryId] = useState('')
  const [bulkPanel, setBulkPanel] = useState<'categories' | 'projects' | null>(null)
  const [categoryOverrides, setCategoryOverrides] = useState(() => new Map<string, number | null>())
  const [detailRowId, setDetailRowId] = useState('')
  const [discardRequested, setDiscardRequested] = useState(false)
  const [closeAfterDiscard, setCloseAfterDiscard] = useState(false)
  const [confirmation, setConfirmation] = useState<StatementSaveConfirmation | null>(null)
  const [existingState, setExistingState] = useState<{ key: string; error: string; transactions: Transaction[]; categories: LedgerCategory[] }>({
    key: '',
    error: '',
    transactions: [],
    categories: [],
  })
  const [existingRetry, setExistingRetry] = useState(0)
  const alive = useRef(true)
  const parseSequence = useRef(0)
  const existingSequence = useRef(0)
  const existingController = useRef<AbortController | null>(null)
  const saveController = useRef<AbortController | null>(null)
  const detailOpener = useRef<HTMLButtonElement | null>(null)
  const detailCloseButton = useRef<HTMLButtonElement | null>(null)
  const confirmationCancelButton = useRef<HTMLButtonElement | null>(null)
  const projectSettingsButton = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      invalidateSequence(existingSequence)
      invalidateSequence(parseSequence)
      abortCurrentController(existingController)
      abortCurrentController(saveController)
    }
  }, [])

  useEffect(() => {
    if (typeof api.getLedgerParticipants !== 'function') return
    const controller = new AbortController()
    api.getLedgerParticipants(ledgerId, controller.signal).then((list) => {
      if (alive.current && !controller.signal.aborted) setParticipantsState({ ledgerId, list })
    }).catch(() => {
      if (alive.current && !controller.signal.aborted) setParticipantsState({ ledgerId, list: [] })
    })
    return () => controller.abort()
  }, [api, ledgerId])

  const participants = participantsState.ledgerId === ledgerId ? participantsState.list : []
  const effectiveRecordedByUserId = participants.some((member) => member.userId === recordedByUserId) ? recordedByUserId : ''

  const requestedExistingKey = `${ledgerId}:${existingRetry}`
  const existingLoading = existingState.key !== requestedExistingKey

  useEffect(() => {
    const sequence = ++existingSequence.current
    const controller = new AbortController()
    existingController.current?.abort()
    existingController.current = controller
    Promise.all([api.pull(ledgerId, 0, controller.signal), api.getCategories(ledgerId, controller.signal)]).then(([result, categories]) => {
      if (!alive.current || sequence !== existingSequence.current) return
      setExistingState({ key: requestedExistingKey, error: '', transactions: result.transactions, categories })
    }).catch((reason) => {
      if (!alive.current || sequence !== existingSequence.current) return
      if (isAbortError(reason)) return
      setExistingState({ key: requestedExistingKey, error: importMessage(reason), transactions: [], categories: [] })
    })
    return () => {
      controller.abort()
      if (existingController.current === controller) existingController.current = null
    }
  }, [api, ledgerId, requestedExistingKey])

  const categories = !existingLoading && !existingState.error ? existingState.categories : ledgerCategories
  const aiMatching = useAiCategoryMatching({
    api, ledgerId, parsed, categories, snapshotKey: requestedExistingKey, ready: AI_CATEGORY_MATCHING_ENABLED && !existingLoading && !existingState.error,
    onCatalog: (catalog) => setExistingState((current) => current.key === requestedExistingKey ? { ...current, categories: catalog } : current),
  })
  const localMatches = useMemo(() => matchStatementCategories(parsed, categories, categoryOverrides), [parsed, categories, categoryOverrides])
  const categoryMatches = useMemo(() => AI_CATEGORY_MATCHING_ENABLED
    ? matchStatementCategories(parsed, categories, categoryOverrides, aiMatching.matches) : localMatches,
  [parsed, categories, categoryOverrides, aiMatching.matches, localMatches])
  const rows = useMemo(() => materializeReviewRows(parsed, categories, existingState.transactions, drafts, categoryMatches), [categories, drafts, existingState.transactions, parsed, categoryMatches])
  const remainingRows = useMemo(() => remainingStatementRows(rows), [rows])
  const savedCount = rows.length - remainingRows.length
  const actionableMatches = useMemo(() => actionableCategoryMatches(categoryMatches, remainingRows), [categoryMatches, remainingRows])
  const aiCandidates = useMemo(() => AI_CATEGORY_MATCHING_ENABLED ? aiCategoryCandidates(localMatches, remainingRows, drafts) : [], [localMatches, remainingRows, drafts])
  const ignoredCategoryRows = remainingRows.length - actionableMatches.reduce((count, match) => count + match.rowCount, 0)
  const displayed = useMemo(() => sortRows(filterRows(remainingRows, filters), sortKey, sortDirection), [filters, remainingRows, sortDirection, sortKey])
  const tables = useMemo(() => partitionStatementRows(displayed), [displayed])
  const bulkSelection = statementBulkSelection(tables.main)
  const excludedCount = remainingRows.filter((row) => row.excludedByDefault || row.exactImported).length
  const selected = useMemo(() => selectedImportRows(rows), [rows])
  const totals = useMemo(() => selectedTotals(rows), [rows])
  const hiddenSelected = selected.length - displayed.filter((row) => row.selected && (row.state === 'PENDING' || row.state === 'UNKNOWN')).length
  const detailRow = remainingRows.find((row) => row.id === detailRowId) ?? null
  const activeNames = activeProjectNames(projects)
  const operationBusy = Boolean(operation)
  const unresolved = unresolvedFrozenRows(rows)
  const blockingPrompt = discardRequested || confirmation !== null
  const overlayOpen = Boolean(detailRow) || blockingPrompt

  useEffect(() => {
    if (detailRowId) detailCloseButton.current?.focus()
  }, [detailRowId])
  useEffect(() => {
    if (discardRequested || confirmation) confirmationCancelButton.current?.focus()
  }, [discardRequested, confirmation])

  const parseChosenFile = async (file?: File) => {
    if (!file || operationBusy) return
    if (remainingRows.length > 0) {
      setError('当前账单仍在对照中；请先明确清空或继续处理，避免丢失已冻结的重试数据。')
      setFileSelection((current) => current + 1)
      return
    }
    if (rows.length > 0) setExistingRetry((current) => current + 1)
    setDetailRowId('')
    const sequence = ++parseSequence.current
    setOperation('parsing')
    setError('')
    setNotice('')
    setConfirmation(null)
    try {
      const next = await parseStatementFile(file, ledgerId)
      if (!alive.current || sequence !== parseSequence.current) return
      setParsed(next)
      setDrafts({})
      setCategoryOverrides(new Map())
      setBulkPanel(null)
      setFilters(defaultQuickFilters())
      setBulkProjectSelection([])
      setFileSelection((current) => current + 1)
      setNotice(`已解析 ${next.rows.length} 行，尚未保存。`)
    } catch (reason) {
      if (!alive.current || sequence !== parseSequence.current) return
      setParsed(null)
      setDrafts({})
      setCategoryOverrides(new Map())
      setBulkPanel(null)
      setError(importMessage(reason))
      setFileSelection((current) => current + 1)
    } finally {
      if (alive.current && sequence === parseSequence.current) setOperation('')
    }
  }

  const updateDraft = (id: string, change: Partial<StatementRowDraft>) => {
    if (operationBusy) return
    setDrafts((current) => {
      const previous = current[id] ?? {}
      if (previous.submitted && Object.keys(change).some((key) => key !== 'selectionMode')) return current
      return replaceDraft(current, id, { ...previous, ...change })
    })
  }

  const clearCurrentStatement = () => {
    setParsed(null)
    setDrafts({})
    setCategoryOverrides(new Map())
    setBulkPanel(null)
    setExistingRetry((current) => current + 1)
    setFilters(defaultQuickFilters())
    setBulkCategoryId('')
    setBulkProjectSelection([])
    setDetailRowId('')
    setDiscardRequested(false)
    setCloseAfterDiscard(false)
    setConfirmation(null)
    setNotice('已清空当前待导入账单。')
    setError('')
  }

  const requestClose = () => {
    if (operationBusy) return
    if (remainingRows.length) {
      setCloseAfterDiscard(true)
      setDiscardRequested(true)
    } else onClose()
  }

  const toggleSelected = (row: StatementReviewRow, checked: boolean) => {
    if (operationBusy || !row.selectable) return
    updateDraft(row.id, { selectionMode: checked ? 'include' : 'exclude' })
  }

  const toggleAllDisplayed = (checked: boolean) => {
    if (operationBusy) return
    setDrafts((current) => selectStatementRows(current, tables.main, checked))
    setConfirmation(null)
  }

  const updateCategoryMatch = (key: string, categoryId: number | null | undefined) => {
    if (operationBusy) return
    const match = categoryMatches.find((item) => item.key === key)
    if (!match?.type || categoryId !== undefined && categoryId !== null &&
      !categories.some((category) => category.id === categoryId && category.type === match.type)) {
      setError('来源分类或账本分类已变化，请重新选择同类型分类。')
      return
    }
    setCategoryOverrides((current) => {
      const next = new Map(current)
      if (categoryId === undefined) next.delete(key)
      else next.set(key, categoryId)
      return next
    })
    setConfirmation(null)
    setError('')
  }

  const applyBulkProjects = (selection: ProjectSelection) => {
    if (operationBusy) return
    setBulkProjectSelection(selection)
    setDrafts((current) => {
      let next = current
      for (const row of rows) {
        if (row.state !== 'PENDING' || row.submitted) continue
        next = replaceDraft(next, row.id, { ...(next[row.id] ?? {}), projectIds: selection === undefined ? [] : [...selection] })
      }
      return next
    })
  }

  const applyBulkCategory = () => {
    if (operationBusy || !bulkCategoryId) return
    const category = categories.find((item) => item.id === Number(bulkCategoryId))
    if (!category) return
    setDrafts((current) => {
      let next = current
      for (const row of rows) {
        if (row.state !== 'PENDING' || row.submitted) continue
        if (filters.sourceCategory !== 'ALL' && row.sourceCategory !== filters.sourceCategory) continue
        if (row.type !== category.type) continue
        next = replaceDraft(next, row.id, { ...(next[row.id] ?? {}), categoryId: category.id, categoryTouched: true })
      }
      return next
    })
  }

  const openDetail = (rowId: string, opener: HTMLButtonElement | null) => {
    detailOpener.current = opener
    setDetailRowId(rowId)
  }

  const closeDetail = () => {
    setDetailRowId('')
    queueMicrotask(() => { if (detailOpener.current?.isConnected) detailOpener.current.focus() })
  }

  const retryExisting = () => {
    if (operationBusy) return
    setExistingRetry((current) => current + 1)
    setNotice('')
    setError('')
  }

  const requestSave = () => {
    setError('')
    setNotice('')
    setConfirmation(null)
    if (operationBusy || aiMatching.busy || !selected.length) return
    if (existingLoading || existingState.error) {
      setError('请先完整读取当前账本已有记录后，再保存导入结果。')
      return
    }
    const invalid = selected.find((row) => statementRowError(row, categories))
    if (invalid) {
      setError(`第 ${invalid.rowNumber} 行：${statementRowError(invalid, categories)}`)
      return
    }
    const nextConfirmation = buildProjectConfirmation(projects, rows, projectsLoading, projectsError)
    if (nextConfirmation) {
      setConfirmation(nextConfirmation)
      return
    }
    void runSave(null)
  }

  const runSave = async (confirmed: StatementSaveConfirmation | null) => {
    if (operationBusy || aiMatching.busy || !selected.length || existingLoading || existingState.error) return
    if (confirmed && !confirmationStillMatches(confirmed, projects, rows, projectsLoading, projectsError)) {
      setConfirmation(null)
      setError('勾选项或项目状态已变化，请重新确认后再保存。')
      return
    }
    const controller = new AbortController()
    saveController.current = controller
    setOperation('saving')
    setError('')
    setNotice('')
    setConfirmation(null)
    let accepted = 0
    let conflicts = 0
    let refreshFailed = false
    try {
      const frozen = freezeSelection(rows, categories)
      let draftSnapshot = drafts
      for (const [id, submitted] of Object.entries(frozen.submittedById)) {
        draftSnapshot = replaceDraft(draftSnapshot, id, { ...(draftSnapshot[id] ?? {}), submitted, state: draftSnapshot[id]?.state ?? 'PENDING' })
      }
      setDrafts(draftSnapshot)
      const queue = rows
        .filter((row) => frozen.submittedById[row.id])
        .map((row) => frozen.submittedById[row.id])
      for (let index = 0; index < queue.length; index += 200) {
        const chunk = queue.slice(index, index + 200)
        const chunkIds = rows.filter((row) => chunk.some((item) => item.syncId === row.syncId)).map((row) => row.id)
        try {
          const outcome = effectiveRecordedByUserId
            ? await api.pushBatch(chunk, ledgerId, controller.signal, effectiveRecordedByUserId)
            : await api.pushBatch(chunk, ledgerId, controller.signal)
          if (controller.signal.aborted) throw new DOMException('请求已取消', 'AbortError')
          accepted += outcome.accepted.length
          conflicts += outcome.conflicts.length
          draftSnapshot = applyBatchOutcome(draftSnapshot, rows, outcome)
          setDrafts(draftSnapshot)
        } catch (reason) {
          if (isAbortError(reason)) throw reason
          const safeToEdit = reason instanceof ApiError && [400, 401, 403].includes(reason.status)
          draftSnapshot = markBatchFailure(draftSnapshot, chunkIds, safeToEdit)
          setDrafts(draftSnapshot)
          if (accepted > 0) {
            setOperation('refreshing')
            try { await onCommitted() } catch { refreshFailed = true }
          }
          throw reason
        }
      }
      if (accepted > 0) {
        setOperation('refreshing')
        try { await onCommitted() } catch { refreshFailed = true }
      }
      setNotice(accepted > 0 || conflicts > 0
        ? `已保存 ${accepted} 笔${conflicts ? `，${conflicts} 笔与云端冲突` : ''}${refreshFailed ? '；账本刷新失败，请勿重复导入。' : '。未知结果不会自动重试。'}`
        : '没有可提交的行。')
    } catch (reason) {
      if (alive.current && !isAbortError(reason)) {
        setError(`${importMessage(reason)}${accepted > 0 ? ` 已有 ${accepted} 笔提交；其余待核对。` : ''}${refreshFailed ? ' 账本刷新失败，请勿重复导入已提交项目。' : ''}`)
      }
    } finally {
      if (alive.current) {
        setOperation('')
        if (accepted > 0) setExistingRetry((current) => current + 1)
      }
      if (saveController.current === controller) saveController.current = null
    }
  }

  const renderTable = (tableRows: readonly StatementReviewRow[], excluded: boolean) => <div className="statement-table-wrap">
    <table className="statement-table" aria-label={excluded ? '默认排除账单' : '待导入账单'}>
      <thead>
        <tr>
          <th scope="col">{excluded ? '逐笔勾选' : <StatementSelectAll
            checked={bulkSelection.checked} indeterminate={bulkSelection.indeterminate}
            disabled={operationBusy || !bulkSelection.count} onChange={toggleAllDisplayed}
          />}</th>
          {([
            ['occurredAt', '时间'],
            ['merchant', '商户'],
            ['amount', '金额'],
            ['sourceCategory', '来源分类'],
            ['status', '来源状态'],
          ] as const).map(([key, label]) => <th scope="col" key={key} aria-sort={sortKey === key ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}>
            <StatementSortButton label={label} column={key} sortKey={sortKey} direction={sortDirection} onSort={(column) => {
              const next = sortToggle(sortKey, sortDirection, column)
              setSortKey(next.key)
              setSortDirection(next.direction)
            }} />
          </th>)}
          <th scope="col">导入状态</th>
          <th scope="col">账本分类 / 日期</th>
          <th scope="col">备注</th>
          <th scope="col">已有匹配与异常</th>
        </tr>
      </thead>
      <tbody>
        {!tableRows.length && <tr><td colSpan={10} className="statement-muted">当前筛选下没有{excluded ? '默认排除' : '待导入'}的账单行。</td></tr>}
        {tableRows.map((row) => {
          const errorText = statementRowError(row, categories)
          const typeCategories = categories.filter((category) => category.type === row.type)
          const locked = operationBusy || Boolean(row.submitted) || row.state !== 'PENDING' || row.exactImported
          return <tr key={row.id} data-statement-row={row.id} className={`statement-row ${rowMode(row)}`}>
            <td><input className="statement-checkbox" type="checkbox" aria-label={`选择第 ${row.rowNumber} 行`} checked={row.selected} disabled={operationBusy || !row.selectable} onChange={(event) => toggleSelected(row, event.target.checked)} /></td>
            <td><div>{rowTime(row)}</div><small className="statement-muted">第 {row.rowNumber} 行 · {row.provider === 'ALIPAY' ? '支付宝' : '微信'}</small>{row.dateInput !== row.occurredAtText.slice(0, 10) && <small className="statement-muted">源时间：{row.occurredAtText}</small>}</td>
            <td><label className="statement-row-input">商户<textarea rows={2} value={row.merchantName} disabled={locked} onChange={(event) => updateDraft(row.id, { merchantName: event.target.value })} /></label></td>
            <td><label className="statement-row-input">金额<input inputMode="decimal" value={row.amountInput} disabled={locked} onChange={(event) => updateDraft(row.id, { amountInput: event.target.value })} /><select value={row.type ?? ''} disabled={locked} onChange={(event) => updateDraft(row.id, { type: event.target.value === 'INCOME' ? 'INCOME' : event.target.value === 'EXPENSE' ? 'EXPENSE' : null, typeTouched: true, categoryId: null, categoryTouched: true })}><option value="">待判断</option><option value="EXPENSE">支出</option><option value="INCOME">收入</option></select></label></td>
            <td><strong>{row.sourceCategory}</strong><div className="statement-muted">{row.description || '无商品说明'}{row.paymentMethod ? ` · ${row.paymentMethod}` : ''}</div>{row.incomeRule === 'YUEBAO_YIELD' && <small className="statement-yield-note">余额宝收益发放 · 已按收入识别</small>}</td>
            <td><div>{row.status}</div></td>
            <td><span className={`statement-pill ${rowMode(row)}`}>{rowLabel(row)}</span>{errorText && row.state !== 'SAVED' && row.state !== 'CONFLICT' && <div className="statement-muted">{errorText}</div>}</td>
            <td><label className="statement-row-input">{row.type === 'INCOME' ? '收入分类' : row.type === 'EXPENSE' ? '支出分类' : '分类'}<select aria-label={`第 ${row.rowNumber} 行${row.type === 'INCOME' ? '收入' : row.type === 'EXPENSE' ? '支出' : ''}分类`} value={row.categoryId ?? ''} disabled={locked} onChange={(event) => updateDraft(row.id, { categoryId: event.target.value ? Number(event.target.value) : null, categoryTouched: true })}>
                <option value="">{row.type === 'INCOME' ? '请选择收入分类' : row.type === 'EXPENSE' ? '请选择支出分类' : '先判断收入或支出'}</option>{typeCategories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
              </select><input type="date" value={row.dateInput} disabled={locked} onChange={(event) => updateDraft(row.id, { dateInput: event.target.value })} /></label></td>
            <td><label className="statement-row-input">备注<textarea rows={3} value={row.note} disabled={locked} onChange={(event) => updateDraft(row.id, { note: event.target.value })} /></label></td>
            <td>
              {row.existingMatches.length > 0 && <div><span className="statement-match-tag">{row.existingMatches.length} 条历史匹配</span><button type="button" className="small-button" disabled={operationBusy} onClick={(event) => openDetail(row.id, event.currentTarget)}>查看</button></div>}
              <div>{row.anomalies.map((anomaly, index) => <div key={`${row.id}:${anomaly.code}:${index}`} className="statement-anomaly-item">
                <span className={`statement-anomaly-tag ${anomaly.severity}`}>{anomalyLabels[anomaly.code]}</span>
                <div className="statement-muted">{anomaly.message}</div>
              </div>)}</div>
            </td>
          </tr>
        })}
      </tbody>
    </table>
  </div>

  return <DialogBackdrop className="modal-backdrop transaction-modal-backdrop" onMouseDown={operationBusy || overlayOpen ? undefined : requestClose}>
    <section className="modal transaction-modal statement-import-dialog" role="dialog" aria-modal="true" aria-labelledby="statement-import-title" onMouseDown={(event) => event.stopPropagation()}>
      <header className="modal-header" inert={overlayOpen} aria-hidden={overlayOpen || undefined}><div><p className="eyebrow">{ledgerName}</p><h2 id="statement-import-title">导入账单</h2></div><button className="icon-button" aria-label="关闭账单导入" disabled={operationBusy} onClick={requestClose}>×</button></header>
      <div className="transaction-modal-content" inert={overlayOpen} aria-hidden={overlayOpen || undefined}>
        <p className="statement-note statement-intro">本地解析支付宝 CSV／微信 XLSX，不上传原文件 · 中国时区（UTC+8）。支付宝请导出全部交易（含不计收支）。{AI_CATEGORY_MATCHING_ENABLED && 'AI 仅接收分类名和收支类型，不发送金额、商户或备注。'}</p>
        <div className="statement-toolbar">
          <div className="statement-actions">
            <label className="secondary statement-picker">选择账单<input key={fileSelection} type="file" accept=".csv,.xlsx" disabled={operationBusy} onChange={(event: ChangeEvent<HTMLInputElement>) => void parseChosenFile(event.target.files?.[0])} /></label>
            <button className="secondary" disabled={operationBusy || !rows.length} onClick={() => {
              if (!remainingRows.length) { clearCurrentStatement(); return }
              setCloseAfterDiscard(false)
              setDiscardRequested(true)
            }}>清空本次账单</button>
            <button className="secondary" disabled={operationBusy || existingLoading} onClick={retryExisting}>{existingState.error ? '重试读取现有账本' : '刷新已有记录'}</button>
            {participants.length > 1 && <label className="statement-owner-picker">
              <span>账单归属</span>
              <select
                aria-label="账单归属成员"
                value={effectiveRecordedByUserId}
                disabled={operationBusy}
                onChange={(event) => setRecordedByUserId(event.target.value)}
              >
                <option value="">当前登录人（默认）</option>
                {participants.map((member) => (
                  <option key={member.userId} value={member.userId}>
                    {member.displayName ? `${member.displayName} (${member.email})` : member.email}
                  </option>
                ))}
              </select>
            </label>}
          </div>
          <span className="statement-muted statement-current-file" title={parsed?.fileName}>{existingLoading ? '读取已有记录与分类…' : operation === 'parsing' ? '本地解析中…' : operation === 'saving' ? '分批保存中…' : operation === 'refreshing' ? '刷新账本中…' : parsed ? `${parsed.provider === 'ALIPAY' ? '支付宝' : '微信'} · ${parsed.fileName}` : '支持 CSV / XLSX'}</span>
        </div>
        <StatementInboxPanel disabled={operationBusy} onImportFile={parseChosenFile} />
        {error && <p className="field-error" role="alert">{error}</p>}
        {(notice || Boolean(parsed?.warnings.length)) && <div className="statement-feedback">
          {notice && <p className="statement-note" role="status">{notice}</p>}
          {Boolean(parsed?.warnings.length) && <details className="statement-parse-details"><summary>解析说明</summary>
            <ul>{parsed?.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
          </details>}
        </div>}
        {existingState.error && <p className="field-error">现有记录或分类目录读取失败：{existingState.error}。为避免漏判重复或误用分类，保存已禁用；请重试读取。</p>}
        {rows.length > 0 && <>
          <div className="statement-summary">
            <div><strong>{remainingRows.length}</strong><span className="statement-muted">待处理</span></div>
            <div><strong>{selected.length}</strong><span className="statement-muted">已勾选</span></div>
            <div><strong>{remainingRows.filter((row) => row.requiresReview && !row.excludedByDefault && !row.exactImported).length}</strong><span className="statement-muted">待复核</span></div>
            <div><strong>{excludedCount}</strong><span className="statement-muted">默认排除</span></div>
            {savedCount > 0 && <div><strong>{savedCount}</strong><span className="statement-muted">本次已保存</span></div>}
          </div>
          {remainingRows.length > 0 ? <>
          <div className="statement-filters">
            <label>搜索<input aria-label="搜索账单行" value={filters.search} onChange={(event) => setFilters((current) => ({ ...current, search: event.target.value }))} placeholder="商户、来源分类、备注、状态" /></label>
            <label>起始日期<input type="date" aria-label="筛选起始日期" value={filters.dateFrom} onChange={(event) => setFilters((current) => ({ ...current, dateFrom: event.target.value }))} /></label>
            <label>结束日期<input type="date" aria-label="筛选结束日期" value={filters.dateTo} onChange={(event) => setFilters((current) => ({ ...current, dateTo: event.target.value }))} /></label>
            <label>收支<select aria-label="筛选收支" value={filters.type} onChange={(event) => setFilters((current) => ({ ...current, type: event.target.value as StatementQuickFilters['type'] }))}>
              <option value="ALL">全部</option><option value="EXPENSE">支出</option><option value="INCOME">收入</option><option value="UNSET">待判断</option>
            </select></label>
            <label>状态<select aria-label="筛选状态" value={filters.status} onChange={(event) => setFilters((current) => ({ ...current, status: event.target.value as StatementQuickFilters['status'] }))}>
              <option value="ALL">全部</option><option value="AUTO">自动可导</option><option value="REVIEW">需复核</option><option value="EXCLUDED">默认排除</option><option value="SELECTED">仅看已勾选</option><option value="CONFLICT">云端冲突</option><option value="UNKNOWN">结果待查</option>
            </select></label>
            <label>来源分类<select aria-label="筛选来源分类" value={filters.sourceCategory} onChange={(event) => setFilters((current) => ({ ...current, sourceCategory: event.target.value }))}>
              <option value="ALL">全部</option>{sourceCategoryOptions(remainingRows).map((category) => <option key={category} value={category}>{category}</option>)}
            </select></label>
            <label>异常<select aria-label="筛选异常" value={filters.anomaly} onChange={(event) => setFilters((current) => ({ ...current, anomaly: event.target.value as StatementQuickFilters['anomaly'] }))}>
              <option value="ALL">全部</option>{anomalyOptions(remainingRows).map((code) => <option key={code} value={code}>{anomalyLabels[code]}</option>)}
            </select></label>
            <label>已有匹配<select aria-label="筛选已有匹配" value={filters.existing} onChange={(event) => setFilters((current) => ({ ...current, existing: event.target.value as StatementQuickFilters['existing'] }))}>
              <option value="ALL">全部</option><option value="NONE">无</option><option value="EXACT">稳定编号已存在</option><option value="DUPLICATE">同日同商户同金额候选</option>
            </select></label>
          </div>
          <div className="statement-bulk-controls" role="group" aria-label="批量设置">
            <button id="statement-category-toggle" className="secondary" aria-expanded={bulkPanel === 'categories'} aria-controls="statement-category-settings" aria-busy={aiMatching.busy}
              onClick={() => setBulkPanel((current) => current === 'categories' ? null : 'categories')}>
              <span>分类批量修改</span>{parsed?.provider === 'ALIPAY' && <small className="statement-bulk-count">{aiMatching.busy ? 'AI 匹配中' : `${actionableMatches.filter((match) => match.categoryId !== null).length}/${actionableMatches.length} 类已匹配`}</small>}<span aria-hidden="true">{bulkPanel === 'categories' ? '▴' : '▾'}</span>
            </button>
            <button ref={projectSettingsButton} id="statement-project-toggle" className="secondary" aria-expanded={bulkPanel === 'projects'} aria-controls="statement-project-settings"
              onClick={() => setBulkPanel((current) => current === 'projects' ? null : 'projects')}>
              <span>项目标签设置</span><small className="statement-bulk-count">{bulkProjectSelection?.length ? `已选 ${bulkProjectSelection.length} 个` : '不参与项目'}</small><span aria-hidden="true">{bulkPanel === 'projects' ? '▴' : '▾'}</span>
            </button>
          </div>
          {AI_CATEGORY_MATCHING_ENABLED && parsed?.provider === 'ALIPAY' && (aiCandidates.length > 0 || aiMatching.busy || Boolean(aiMatching.message)) && bulkPanel !== 'categories' && <div className="statement-ai-shortcut">
            <div className="statement-actions">
              <button className="secondary" disabled={operationBusy || aiMatching.busy || existingLoading || Boolean(existingState.error) || !categories.length || !aiCandidates.length}
                onClick={() => { setConfirmation(null); void aiMatching.run(aiCandidates) }}>
                {aiMatching.busy ? 'AI 预归类中…' : `AI 预归类未匹配项（${aiCandidates.length} 类）`}
              </button>
              {aiMatching.busy && <button className="small-button" onClick={aiMatching.cancel}>取消</button>}
              {aiMatching.message && <span className={aiMatching.error ? 'field-error' : 'statement-note'} role={aiMatching.error ? 'alert' : 'status'}>{aiMatching.message}</span>}
            </div>
          </div>}
          {bulkPanel === 'categories' && <div id="statement-category-settings" className="statement-bulk-panel" role="region" aria-labelledby="statement-category-toggle">
            {parsed?.provider === 'ALIPAY' ? <>
              {AI_CATEGORY_MATCHING_ENABLED && <div className="statement-category-ai">
                <p className="statement-note">当前账本共 {categories.length} 个分类（含自定义分类）。AI 只在对应的收入／支出分类中选择；与图片记账共用现有授权和额度，每次点击发起一次，不自动重试。</p>
                <div className="statement-actions">
                  <button className="secondary" disabled={operationBusy || aiMatching.busy || existingLoading || Boolean(existingState.error) || !categories.length || !aiCandidates.length}
                    onClick={() => { setConfirmation(null); void aiMatching.run(aiCandidates) }}>AI 按已有分类匹配</button>
                  {aiMatching.busy && <button className="small-button" onClick={aiMatching.cancel}>取消 AI 等待</button>}
                </div>
                {aiMatching.message && <p className={aiMatching.error ? 'field-error' : 'statement-note'} role={aiMatching.error ? 'alert' : 'status'}>{aiMatching.message}</p>}
              </div>}
              <StatementCategoryMapping matches={actionableMatches} ignoredRows={ignoredCategoryRows} categories={categories} disabled={operationBusy} onChange={updateCategoryMatch} />
            </> : <div className="statement-bulk-assign">
              <label>将当前来源分类筛选结果批量改为<select value={bulkCategoryId} onChange={(event) => setBulkCategoryId(event.target.value)}>
                <option value="">请选择账本分类</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.type === 'INCOME' ? '收入' : '支出'} · {category.name}</option>)}
              </select></label>
              <button className="secondary" disabled={operationBusy || !bulkCategoryId || filters.sourceCategory === 'ALL'} onClick={applyBulkCategory}>应用到当前筛选</button>
              <span className="statement-muted">仅影响当前来源分类筛选下、仍可编辑且尚未冻结的行。</span>
            </div>}
          </div>}
          {bulkPanel === 'projects' && <div id="statement-project-settings" className="statement-bulk-panel" role="region" aria-labelledby="statement-project-toggle">
            <ProjectSelector
              projects={projects} selection={bulkProjectSelection} loading={projectsLoading} error={projectsError}
              disabled={operationBusy} defaultSelectionMode="snapshot" onRetry={onRetryProjects} onChange={applyBulkProjects}
            />
          </div>}
          <section className="statement-table-panel" aria-labelledby="statement-main-title">
            <div className="statement-table-heading"><h3 id="statement-main-title">待导入账目</h3><span className="statement-muted">{tables.main.length} 行</span></div>
            <p className="statement-muted">无需复核的账目默认勾选；全选仅作用于当前列表，不含下方默认排除项。表格可左右滑动，保存按钮保留在下方。</p>
            {renderTable(tables.main, false)}
          </section>
          {excludedCount > 0 && <section className="statement-table-panel statement-excluded-panel" aria-labelledby="statement-excluded-title">
            <div className="statement-table-heading"><h3 id="statement-excluded-title">默认排除</h3><span className="statement-muted">当前显示 {tables.excluded.length} / {excludedCount} 行</span></div>
            <p className="statement-muted">退款对冲、全额退款、已导入等记录单独列出，不参与上方全选。需要例外导入时请逐笔核对并勾选；稳定编号已存在的记录不能重复导入。</p>
            {renderTable(tables.excluded, true)}
          </section>}
          </> : <p className="statement-note" role="status">本次账单已全部保存，可直接选择下一份账单。</p>}
        </>}
      </div>
      <footer className="modal-actions transaction-modal-actions" inert={overlayOpen} aria-hidden={overlayOpen || undefined}>
        <div className="statement-selected-footer">
          <strong>已选 {selected.length} 笔</strong>
          <span>支出 {formatInventoryMoney(totals.expense, 'CNY')}</span>
          <span>收入 {formatInventoryMoney(totals.income, 'CNY')}</span>
          {totals.incomplete > 0 && <span>{totals.incomplete} 笔金额或收支待补全</span>}
          {hiddenSelected > 0 && <span>{hiddenSelected} 笔被当前筛选隐藏，勾选仍保留</span>}
        </div>
        <button className="secondary" disabled={operationBusy || overlayOpen} onClick={requestClose}>关闭</button>
        <button className="primary" disabled={operationBusy || aiMatching.busy || overlayOpen || !selected.length || existingLoading || Boolean(existingState.error)} onClick={requestSave}>{aiMatching.busy ? '匹配分类中…' : operation === 'saving' ? '保存中…' : operation === 'refreshing' ? '刷新账本中…' : `保存 ${selected.length} 笔`}</button>
      </footer>
      {detailRow && !blockingPrompt && <div className="statement-overlay">
        <section className="statement-detail-layer" role="dialog" aria-modal="true" aria-label="已有记录比对">
          <div className="statement-detail-header"><div><strong>已有记录比对</strong><p className="statement-muted">逐项核对本次账单与历史记录；不会覆盖或删除旧账。</p></div><button ref={detailCloseButton} className="secondary" onClick={closeDetail}>返回表格</button></div>
          <div className="statement-detail-body">
            {detailRow.anomalies.some((item) => item.code === 'SOURCE_FULLY_REFUNDED' || item.code === 'CONFIRMED_REFUND_OFFSET') && <div className="statement-warning-card">
              <strong>跳过导入不会回滚旧账</strong>
              <p className="statement-note">默认排除只是避免重复新增，不会修改、删除或冲销已经记录的历史账目。</p>
            </div>}
            <StatementMatchDetails key={detailRow.id} row={detailRow} dateLabel={rowTime(detailRow)}
              categoryName={categories.find((category) => category.id === detailRow.categoryId)?.name ?? null}
              canViewIncome={canViewIncome} onRequestSensitive={onRequestSensitive} getErrorMessage={importMessage} />
          </div>
        </section>
      </div>}
      {discardRequested && <div className="statement-overlay confirmation">
        <section className="statement-save-warning" role="alertdialog" aria-modal="true" aria-label="确认丢弃账单草稿">
          <strong>{closeAfterDiscard ? '确认关闭导入？' : '确认清空当前账单？'}</strong>
          <p>{unresolved.length
            ? `还有 ${unresolved.length} 行已冻结但未得到最终结果；继续后将失去这些核对与重试资料。`
            : '继续后会丢失当前筛选、勾选和未保存的草稿修改；不会撤销已保存的账目。'}</p>
          <div className="statement-save-warning-actions"><button ref={confirmationCancelButton} className="secondary" onClick={() => setDiscardRequested(false)}>继续保留</button><button className="danger-button" onClick={() => closeAfterDiscard ? onClose() : clearCurrentStatement()}>{closeAfterDiscard ? '确认关闭' : '确认清空'}</button></div>
        </section>
      </div>}
      {confirmation && !discardRequested && <div className="statement-overlay confirmation">
        <section className="statement-save-warning" role="alertdialog" aria-modal="true" aria-label="确认导入项目选择">
          <strong>{confirmation.reason === 'missing-projects' ? '有勾选记录未标项目' : '项目配置尚未就绪'}</strong>
          <p>{confirmation.message}{activeNames.length ? ` 当前生效项目：${activeNames.join('、')}。` : ''}</p>
          <div className="statement-save-warning-actions"><button ref={confirmationCancelButton} className="secondary" onClick={() => {
            setConfirmation(null)
            setBulkPanel('projects')
            queueMicrotask(() => {
              projectSettingsButton.current?.scrollIntoView({ block: 'nearest' })
              projectSettingsButton.current?.focus({ preventScroll: true })
            })
          }}>返回项目选择</button><button className="primary" onClick={() => void runSave(confirmation)}>确认保存当前勾选快照</button></div>
        </section>
      </div>}
    </section>
  </DialogBackdrop>
}
