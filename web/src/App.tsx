import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { AccountInfo } from '@azure/msal-browser'
import { apiConfig, configError } from './config'
import { getAccessToken, getAuthSnapshot, login, logout, reauthenticate, retryAuthentication, subscribeAuth } from './auth'
import { ApiError, BookkeeperApi } from './api'
import { invitationOwnerLabel, ledgerOwnerLabel } from './familyLabels'
import { categoriesForType, categoryIcon, mergeCategories, transactionCategoryFields } from './categories'
import { CategoryForm, CategoryManager } from './CategoryManager'
import { DialogBackdrop } from './DialogBackdrop'
import { LoadingDialog } from './LoadingDialog'
import { CategorySummaryChart } from './ExpenseCategoryChart'
import { CategoryStatisticsHeader } from './CategoryStatisticsHeader'
import { avatarInitial } from './avatar'
import { ConfirmActionDialog } from './ConfirmActionDialog'
import { deleteStoredTransaction, mergeTransactionDeletion, transactionDeleteErrorMessage } from './transactionDeletion'
import type { InventoryGrant, InventoryUnlockResult } from './inventory/types'
import { useSensitiveDisplay } from './useSensitiveDisplay'
import { useAccountProfile } from './useAccountProfile'
import { useInventoryPeriod } from './inventory/useInventoryPeriod'
import { InventoryEntryLauncher } from './inventory/InventoryEntryLauncher'
import { InventoryLoadingState } from './inventory/InventoryLoadingState'
import { PresentationProvider } from './PresentationProvider'
import { MASKED_AMOUNT, presentationValue, usePresentationMode } from './presentationMode'
import { PrivacyExpiryDialog } from './PrivacyExpiryDialog'
import { PrivacyPasscodeInput } from './PrivacyPasscodeInput'
import { isAbortError, isInventoryLockError } from './inventory/errors'
import './inventory/inventory.css'
import bookkeeperIcon from './assets/bookkeeper-icon.png'
import { localDateValue, transactionDateMillis } from './dates'
import { sortTransactions } from './transactionSorting'
import type { TransactionSort } from './transactionSorting'
import { loadSelectedLedgerId, resolveSelectedLedgerId, saveSelectedLedgerId } from './ledgerSelection'
import {
  calculateMonthlyTotals,
  calculateMonthlyTrend,
  calculateMonthSummary,
  calculateTrendScrollLeft,
  filterTransactionsByMonth,
  formatCompactAmount,
  groupTransactionsByDate,
} from './calculations'
import { canEditLedger, canManageMembers, getSyncLedgerId } from './permissions'
import { loadAccountPrivacy, privacyErrorMessage, validatePasscode } from './privacy'
import type { PrivacySettings, PrivacySettingsUpdate } from './privacy'
import {
  accountDisplayLabel,
  DEFAULT_ACCOUNT_LABEL,
  isProfileAbort,
  profileErrorMessage,
  validateDisplayName,
} from './profile'
import type { AccountProfile } from './profile'
import { AccountIdentitySummary } from './AccountIdentitySummary'
import { TransactionRecorderBadge } from './TransactionRecorderBadge'
import { TransactionAmount } from './TransactionAmount'
import { TransactionList } from './TransactionList'
import { TransactionCurrencyEditor } from './TransactionCurrencyEditor'
import { useTransactionCurrency } from './useTransactionCurrency'
import type { TransactionRateLoader } from './useTransactionCurrency'
import { parseTransactionForeignAmount } from './transactionCurrency'
import { ProjectSelector } from './projects/ProjectSelector'
import type { ProjectBinding, ProjectSelection } from './projects/types'
import { useProjects } from './projects/useProjects'
import { parseProjectIds } from './projects/validation'
import { transactionsForProject } from './projects/selection'
import { StatementImportEntry } from './statements/StatementImportEntry'
import { EmailCodeHelp } from './EmailCodeHelp'
import type {
  CategoryDraft,
  FamilyInvitation,
  FamilyLedger,
  FamilyMember,
  LedgerCategory,
  LedgerRole,
  Transaction,
  TransactionDraft,
  TransactionType,
} from './types'

const currency = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' })
const dateTitle = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' })
const GITHUB_URL = 'https://github.com/yaerda/ai-bookkeeper'
const ANDROID_DOWNLOAD_URL = `${GITHUB_URL}/releases/latest/download/ai-bookkeeper-latest.apk`
const MonthlyInventory = lazy(() => import('./inventory/MonthlyInventory').then((module) => ({ default: module.MonthlyInventory })))
const AiEntryLauncher = lazy(() => import('./ai/AiEntryLauncher').then((module) => ({ default: module.AiEntryLauncher })))
const ProjectManagerDialog = lazy(() => import('./projects/ProjectManagerDialog').then((module) => ({ default: module.ProjectManagerDialog })))
const ProjectStatistics = lazy(() => import('./projects/ProjectStatistics').then((module) => ({ default: module.ProjectStatistics })))

function monthValue(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}

function shiftMonth(month: string, offset: number) {
  const [year, monthNumber] = month.split('-').map(Number)
  return monthValue(new Date(year, monthNumber - 1 + offset, 1))
}

function monthLabel(month: string) {
  const [year, monthNumber] = month.split('-').map(Number)
  return `${year} 年 ${monthNumber} 月`
}

function categorySymbol(transaction: Transaction) {
  return categoryIcon(transaction.categoryIcon, transaction.categoryName)
}

function makeDraft(transaction: Transaction | undefined, categories: LedgerCategory[]): TransactionDraft {
  const now = Date.now()
  return transaction
    ? {
        syncId: transaction.syncId,
        serverVersion: transaction.serverVersion,
        amount: transaction.amount,
        type: transaction.type,
        categoryName: transaction.categoryName ?? '',
        merchantName: transaction.merchantName ?? '',
        note: transaction.note ?? '',
        date: localDateValue(new Date(transaction.date)),
      }
    : {
        amount: 0,
        type: 'EXPENSE',
        categoryName: categoriesForType(categories, 'EXPENSE')[0]?.name ?? '',
        merchantName: '',
        note: '',
        date: localDateValue(new Date(now)),
      }
}

export function LoginScreen({ error, rememberDevice = false, loading = false, onLogin = login, onRetry, onLogout }: {
  error?: string
  rememberDevice?: boolean
  loading?: boolean
  onLogin?: (rememberDevice: boolean) => Promise<void>
  onRetry?: () => Promise<void>
  onLogout?: () => Promise<void>
}) {
  const [loginError, setLoginError] = useState('')
  const [isSigningIn, setIsSigningIn] = useState(false)
  const [choice, setChoice] = useState({ initial: rememberDevice, value: rememberDevice })
  const remember = choice.initial === rememberDevice ? choice.value : rememberDevice

  const handleLogin = async () => {
    if (loading || isSigningIn) return
    setLoginError('')
    setIsSigningIn(true)
    try {
      await onLogin(remember)
    } catch (reason) {
      setLoginError(reason instanceof Error ? reason.message : '登录失败，请重试')
    } finally {
      setIsSigningIn(false)
    }
  }

  return (
    <main className="login-page">
      <section className="login-card">
        <img className="brand-mark" src={bookkeeperIcon} alt="" aria-hidden="true" />
        <p className="eyebrow">AI BOOKKEEPER</p>
        <h1>聪明记账，清晰生活</h1>
        <p className="login-copy">安全同步你的收支记录，并在每一笔消费中看见生活的方向。</p>
        {(error || loginError) && <div className="alert error" role="alert">{loginError || error}</div>}
        <label className="trusted-device-choice"><input type="checkbox" checked={remember} disabled={loading || isSigningIn}
          onChange={(event) => setChoice({ initial: rememberDevice, value: event.target.checked })} /><span>在此个人设备保持登录 30 天</span></label>
        <p className="trusted-device-note">仅在个人设备选择。30 天内优先自动恢复登录；Microsoft 会话失效或要求安全验证时，仍需重新验证。</p>
        <button
          className="primary wide"
          onClick={() => void handleLogin()}
          disabled={Boolean(configError) || loading || isSigningIn}
        >
          {loading ? '正在恢复登录…' : isSigningIn ? '正在跳转登录…' : '使用邮箱验证码登录'}
        </button>
        {onRetry && error && <button className="secondary wide" disabled={loading || isSigningIn} onClick={() => void onRetry().catch((reason: unknown) => setLoginError(reason instanceof Error ? reason.message : '连接恢复失败'))}>重试连接</button>}
        {onLogout && <button className="small-button wide" disabled={loading || isSigningIn} onClick={() => void onLogout().catch((reason: unknown) => setLoginError(reason instanceof Error ? reason.message : '退出未完成，请重试'))}>退出当前账号</button>}
        <EmailCodeHelp />
        <a className="download-link wide" href={ANDROID_DOWNLOAD_URL}>
          <span aria-hidden="true">↓</span>
          下载 Android 客户端
        </a>
        <p className="privacy-note">登录后才会读取账本数据。你的访问由 Microsoft Entra External ID 保护。</p>
      </section>
    </main>
  )
}

function PasscodePrompt<T>({
  onVerify,
  title,
  description,
  onSuccess,
  onCancel,
  onLogout,
}: {
  onVerify: (passcode: string) => Promise<T>
  title: string
  description: string
  onSuccess?: (result: T) => void
  onCancel?: () => void
  onLogout?: () => void
}) {
  const [passcode, setPasscode] = useState('')
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(false)
  const titleId = useId()
  const active = useRef(true)

  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (checking || !passcode) return
    setChecking(true)
    setError('')
    try {
      const result = await onVerify(passcode)
      if (active.current) onSuccess?.(result)
    } catch (reason) {
      if (active.current) setError(privacyErrorMessage(reason))
    } finally {
      if (active.current) setChecking(false)
    }
  }

  const content = <section className="passcode-card" role={onCancel ? 'dialog' : undefined} aria-modal={onCancel ? true : undefined} aria-labelledby={titleId}>
    <div className="privacy-shield" aria-hidden="true">●</div>
    <p className="eyebrow">隐私保护</p>
    <h2 id={titleId}>{title}</h2>
    <p>{description}</p>
    <form autoComplete="off" onSubmit={(event) => void submit(event)}>
      <label>隐私口令<PrivacyPasscodeInput purpose="verify" autoFocus value={passcode} onChange={(event) => setPasscode(event.target.value)} /></label>
      {error && <div className="field-error" role="alert">{error}</div>}
      <button className="primary wide" disabled={checking || !passcode}>{checking ? '验证中…' : '确认'}</button>
    </form>
    <div className="passcode-secondary-actions">
      {onCancel && <button onClick={onCancel}>取消</button>}
      {onLogout && <button onClick={onLogout}>退出登录</button>}
    </div>
  </section>

  if (!onCancel) return <main className="login-page">{content}</main>
  return <DialogBackdrop onMouseDown={onCancel}><div className="passcode-dialog" onMouseDown={(event) => event.stopPropagation()}>{content}</div></DialogBackdrop>
}

function PrivacySettingsModal({
  settings,
  onClose,
  onSave,
}: {
  settings: PrivacySettings
  onClose: () => void
  onSave: (settings: PrivacySettingsUpdate) => Promise<void>
}) {
  const hasPasscode = settings.hasPasscode
  const [currentPasscode, setCurrentPasscode] = useState('')
  const [newPasscode, setNewPasscode] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [requireOnLogin, setRequireOnLogin] = useState(hasPasscode ? settings.requireOnLogin : true)
  const [requireForIncome, setRequireForIncome] = useState(hasPasscode ? settings.requireForIncome : true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    setSaving(true)
    setError('')
    try {
      const passcode = hasPasscode && !newPasscode ? null : newPasscode
      if (passcode !== null) {
        if (!validatePasscode(passcode)) {
          setError('新口令长度需要为 4 到 64 个字符')
          return
        }
        if (passcode !== confirmation) {
          setError('两次输入的新口令不一致')
          return
        }
      }
      await onSave({
        version: settings.version,
        ...(hasPasscode ? { currentPasscode } : {}),
        ...(passcode === null ? {} : { newPasscode: passcode }),
        requireOnLogin,
        requireForIncome,
      })
      onClose()
    } catch (reason) {
      setError(privacyErrorMessage(reason))
    } finally {
      setSaving(false)
    }
  }

  const clearPasscode = async () => {
    setSaving(true)
    setError('')
    try {
      await onSave({
        version: settings.version,
        currentPasscode,
        clearPasscode: true,
        requireOnLogin: false,
        requireForIncome: false,
      })
      onClose()
    } catch (reason) {
      setError(privacyErrorMessage(reason))
    } finally {
      setSaving(false)
    }
  }

  return <DialogBackdrop onMouseDown={saving ? undefined : onClose}>
    <section className="modal privacy-settings-modal" role="dialog" aria-modal="true" aria-labelledby="privacy-settings-title" onMouseDown={(event) => event.stopPropagation()}>
      <div className="modal-header"><div><p className="eyebrow">账号隐私</p><h2 id="privacy-settings-title">隐私口令</h2></div><button className="icon-button" aria-label="关闭" disabled={saving} onClick={onClose}>×</button></div>
      <p className="privacy-settings-note">设置跟随当前登录账号，在不同设备和浏览器生效。云端只保存加盐口令校验值，不保存明文；清除浏览器数据不会移除口令。</p>
      <form className="privacy-settings-form" autoComplete="off" onSubmit={(event) => void save(event)}>
        {hasPasscode && <label>当前口令<PrivacyPasscodeInput purpose="current" autoFocus required value={currentPasscode} onChange={(event) => setCurrentPasscode(event.target.value)} /></label>}
        <label>{hasPasscode ? '新口令（不修改请留空）' : '设置口令'}<PrivacyPasscodeInput purpose="new" autoFocus={!hasPasscode} required={!hasPasscode} value={newPasscode} onChange={(event) => setNewPasscode(event.target.value)} /></label>
        {(!hasPasscode || newPasscode) && <label>确认新口令<PrivacyPasscodeInput purpose="confirmation" required value={confirmation} onChange={(event) => setConfirmation(event.target.value)} /></label>}
        <label className="privacy-toggle"><input type="checkbox" checked={requireOnLogin} onChange={(event) => setRequireOnLogin(event.target.checked)} /><span><strong>登录后需要口令解锁</strong><small>任何浏览器完成 Microsoft 登录后，仍需验证账号口令</small></span></label>
        <label className="privacy-toggle"><input type="checkbox" checked={requireForIncome} onChange={(event) => setRequireForIncome(event.target.checked)} /><span><strong>展示收入或月度盘点时验证口令</strong><small>两者共用一次验证和 5 分钟展示窗口；盘点需要开启此项</small></span></label>
        {error && <div className="field-error" role="alert">{error}</div>}
        <div className="modal-actions">
          {hasPasscode && <button type="button" className="danger-link" disabled={saving || !currentPasscode} onClick={() => void clearPasscode()}>关闭并清除口令</button>}
          <button type="button" className="secondary" disabled={saving} onClick={onClose}>取消</button>
          <button className="primary" disabled={saving}>{saving ? '保存中…' : '保存设置'}</button>
        </div>
      </form>
    </section>
  </DialogBackdrop>
}

function DisplayNameModal({
  currentName,
  currentVersion,
  loginName,
  onClose,
  onSave,
  onRefresh,
}: {
  currentName: string
  currentVersion: number
  loginName: string
  onClose: () => void
  onSave: (name: string, version: number) => Promise<void>
  onRefresh: () => Promise<AccountProfile>
}) {
  const [name, setName] = useState(currentName)
  const [version, setVersion] = useState(currentVersion)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  const save = async (value: string, reset = false) => {
    if (busy) return
    if (!reset && !validateDisplayName(value)) {
      setError('显示名称需要为 1 到 50 个字符')
      return
    }
    setBusy(true)
    setError('')
    try {
      await onSave(reset ? '' : value, version)
      if (active.current) onClose()
    } catch (reason) {
      if (active.current && !isProfileAbort(reason)) setError(profileErrorMessage(reason))
    } finally {
      if (active.current) setBusy(false)
    }
  }

  const reload = async () => {
    if (busy) return
    setBusy(true)
    try {
      const next = await onRefresh()
      if (active.current) {
        setName(next.displayName ?? loginName)
        setVersion(next.version)
        setError('')
      }
    } catch (reason) {
      if (active.current && !isProfileAbort(reason)) setError(profileErrorMessage(reason))
    } finally {
      if (active.current) setBusy(false)
    }
  }

  return <DialogBackdrop className="modal-backdrop transaction-modal-backdrop" onMouseDown={busy ? undefined : onClose}>
    <section className="modal transaction-modal" role="dialog" aria-modal="true" aria-labelledby="display-name-title" onMouseDown={(event) => event.stopPropagation()}>
      <div className="modal-header"><div><p className="eyebrow">个人资料</p><h2 id="display-name-title">修改显示名称</h2></div><button className="icon-button" aria-label="关闭" disabled={busy} onClick={onClose}>×</button></div>
      <form id="display-name-form" className="transaction-modal-content privacy-settings-form" onSubmit={(event) => { event.preventDefault(); void save(name) }}>
        <p className="privacy-settings-note">名称保存在登录账号的云端资料中，在不同浏览器和设备通用，也用于家庭成员和月度盘点。不会修改 Microsoft 账号或账本名称。</p>
        <label>显示名称<input autoFocus maxLength={50} disabled={busy} value={name} onChange={(event) => setName(event.target.value)} /></label>
        <button type="button" className="danger-link" disabled={busy} onClick={() => void save('', true)}>恢复登录名称（{loginName}）</button>
        {error && <div className="field-error" role="alert">{error}<button type="button" className="small-button" disabled={busy} onClick={() => void reload()}>重新读取云端名称</button></div>}
      </form>
      <div className="modal-actions transaction-modal-actions">
        <button type="button" className="secondary" disabled={busy} onClick={onClose}>取消</button>
        <button form="display-name-form" className="primary" disabled={busy}>{busy ? '正在同步…' : '保存到云端'}</button>
      </div>
    </section>
  </DialogBackdrop>
}

export function TransactionModal({
  transaction,
  categories,
  categoriesLoading,
  categoriesError,
  ledgerName,
  showRecordedBy = false,
  projects,
  projectsLoading,
  projectsError,
  onRetryProjects,
  saving,
  onClose,
  onSave,
  onCreateCategory,
  onRetryCategories,
  onRates,
  onDelete,
  deleteDisabled = false,
}: {
  transaction?: Transaction
  categories: LedgerCategory[]
  categoriesLoading: boolean
  categoriesError: string
  ledgerName: string
  showRecordedBy?: boolean
  projects: readonly ProjectBinding[]
  projectsLoading: boolean
  projectsError: string
  onRetryProjects: () => void
  saving: boolean
  onClose: () => void
  onSave: (draft: TransactionDraft) => Promise<void>
  onCreateCategory: (category: CategoryDraft) => Promise<LedgerCategory>
  onRetryCategories: () => void
  onRates: TransactionRateLoader
  onDelete?: (deletedAt: number) => Promise<void>
  deleteDisabled?: boolean
}) {
  const [input, setDraft] = useState(() => makeDraft(transaction, categories))
  const [projectSelection, setProjectSelection] = useState<ProjectSelection>(() =>
    transaction ? parseProjectIds(transaction.projectIds) : undefined)
  const draft = !input.categoryName && (!transaction || input.type !== transaction.type)
    ? { ...input, categoryName: categoriesForType(categories, input.type)[0]?.name ?? '' }
    : input
  const moneyInput = useTransactionCurrency(transaction, draft.date, onRates)
  const [addingCategory, setAddingCategory] = useState(false)
  const [deleteRequested, setDeleteRequested] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const deletionTime = useRef<number | null>(null)
  const active = useRef(true)
  const confirmingDelete = Boolean(deleteRequested && transaction && onDelete)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  const options = categoriesForType(categories, draft.type)
  const originalCategory = transaction?.type === draft.type && (transaction.categoryName ?? '') === draft.categoryName
  const missingCategory = !options.some((category) => category.name === draft.categoryName)

  const update = <K extends keyof TransactionDraft>(key: K, value: TransactionDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }))

  const confirmDelete = async () => {
    if (!transaction || !onDelete || deleting || saving || deleteDisabled) return
    deletionTime.current ??= Date.now()
    setDeleting(true)
    setDeleteError('')
    try {
      await onDelete(deletionTime.current)
      if (active.current) onClose()
    } catch (reason) {
      if (active.current) setDeleteError(transactionDeleteErrorMessage(reason))
    } finally {
      if (active.current) setDeleting(false)
    }
  }

  return (
    <DialogBackdrop className="modal-backdrop transaction-modal-backdrop" role="presentation" onMouseDown={deleting || confirmingDelete ? undefined : onClose}>
      <section className="modal transaction-modal" role="dialog" aria-modal="true" aria-labelledby="transaction-title" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-header" inert={confirmingDelete} aria-hidden={confirmingDelete || undefined}>
          <div>
            <p className="eyebrow">手动记录</p>
            <h2 id="transaction-title">{transaction ? '编辑交易' : '添加交易'}</h2>
            {transaction && showRecordedBy && <TransactionRecorderBadge transaction={transaction} />}
          </div>
          <button className="icon-button" aria-label="关闭" onClick={onClose}>×</button>
        </div>
        <div className="transaction-modal-content" inert={confirmingDelete} aria-hidden={confirmingDelete || undefined}>
          <div className="type-toggle">
            {(['EXPENSE', 'INCOME'] as TransactionType[]).map((type) => (
              <button
                key={type}
                className={draft.type === type ? 'active' : ''}
                disabled={saving || categoriesLoading}
                onClick={() => {
                  setDraft((current) => ({ ...current, type, categoryName: categoriesForType(categories, type)[0]?.name ?? '' }))
                  setAddingCategory(false)
                }}
              >
                {type === 'EXPENSE' ? '支出' : '收入'}
              </button>
            ))}
          </div>
          <TransactionCurrencyEditor money={moneyInput} disabled={saving} />
          <div className="form-grid">
            <label>日期<input type="date" value={draft.date} disabled={saving} onChange={(e) => update('date', e.target.value)} /></label>
            <label>分类<select aria-label="分类" disabled={categoriesLoading || Boolean(categoriesError)} value={draft.categoryName} onChange={(e) => update('categoryName', e.target.value)}>
              {missingCategory && <option value={draft.categoryName}>{originalCategory ? `${draft.categoryName || '未分类'}（原分类）` : '请选择分类'}</option>}
              {options.map((category) => <option key={category.id} value={category.name}>{categoryIcon(category.icon, category.name)} {category.name}</option>)}
            </select></label>
            <label>商户<input maxLength={100} placeholder="例如：社区超市" value={draft.merchantName} onChange={(e) => update('merchantName', e.target.value)} /></label>
            <label>备注<input maxLength={300} placeholder="可选" value={draft.note} onChange={(e) => update('note', e.target.value)} /></label>
          </div>
          <ProjectSelector projects={projects} selection={projectSelection} onChange={setProjectSelection}
            loading={projectsLoading} error={projectsError} onRetry={onRetryProjects} disabled={saving}
            defaultSelectionMode={transaction ? 'snapshot' : 'automatic'} />
          <div className="category-picker-note"><span>分类来自「{ledgerName}」，随账本共享。</span><button className="small-button" disabled={saving || categoriesLoading || Boolean(categoriesError)} onClick={() => setAddingCategory((current) => !current)}>＋ 新增分类</button></div>
          {categoriesLoading && <p className="muted">正在读取当前账本分类…</p>}
          {categoriesError && <div className="field-error" role="alert">{categoriesError} <button className="small-button" onClick={onRetryCategories}>重试</button></div>}
          {addingCategory && <CategoryForm key={draft.type} type={draft.type} onCancel={() => setAddingCategory(false)} onCreate={async (input) => {
            const created = await onCreateCategory(input)
            update('categoryName', created.name)
            setAddingCategory(false)
            return created
          }} />}
        </div>
        <div className="modal-actions transaction-modal-actions" inert={confirmingDelete} aria-hidden={confirmingDelete || undefined}>
          {transaction && onDelete && <button type="button" className="danger-button transaction-delete-action"
            disabled={saving || deleting || deleteDisabled} onClick={() => { setDeleteError(''); setDeleteRequested(true) }}>删除账目</button>}
          <button className="secondary" onClick={onClose}>取消</button>
          <button className="primary" data-testid="transaction-save" disabled={saving || categoriesLoading || Boolean(categoriesError) || addingCategory || (missingCategory && !originalCategory) || !moneyInput.value || !draft.date}
            onClick={() => { if (moneyInput.value) void onSave({ ...draft, ...moneyInput.value, projectIds: projectSelection }) }}>
            {saving ? '保存中…' : '保存交易'}
          </button>
        </div>
        {confirmingDelete && transaction && <ConfirmActionDialog title="确认删除这笔账目？"
          description={`删除后将从「${ledgerName}」的账单与统计中移除，并同步到其他设备；其他账目不受影响。`}
          confirmLabel="确认删除" busy={deleting} confirmDisabled={deleteDisabled || saving}
          error={deleteError || (deleteDisabled ? '当前账本没有编辑权限，不能删除。' : undefined)}
          onCancel={() => setDeleteRequested(false)} onConfirm={() => void confirmDelete()}>
          <div className="transaction-delete-summary">
            <strong>{transaction.merchantName || transaction.categoryName || '未分类账目'}</strong>
            <span>{transaction.type === 'INCOME' ? '收入' : '支出'} · <TransactionAmount transaction={transaction} showSign={false} /></span>
            <span>{dateTitle.format(new Date(transaction.date))}</span>
          </div>
        </ConfirmActionDialog>}
      </section>
    </DialogBackdrop>
  )
}

function CreateLedgerModal({
  saving,
  onClose,
  onCreate,
}: {
  saving: boolean
  onClose: () => void
  onCreate: (name: string, mode: FamilyLedger['mode']) => Promise<void>
}) {
  const [name, setName] = useState('')
  const [mode, setMode] = useState<FamilyLedger['mode']>('PERSONAL')
  return (
    <DialogBackdrop role="presentation" onMouseDown={onClose}>
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby="create-ledger-title" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <div><p className="eyebrow">账本管理</p><h2 id="create-ledger-title">新建账本</h2></div>
          <button className="icon-button" aria-label="关闭" onClick={onClose}>×</button>
        </div>
        <div className="form-grid">
          <label>账本名称<input autoFocus maxLength={100} placeholder="例如：旅行基金" value={name} onChange={(event) => setName(event.target.value)} /></label>
          <label>账本类型<select value={mode} onChange={(event) => setMode(event.target.value as FamilyLedger['mode'])}><option value="PERSONAL">个人账本</option><option value="FAMILY">家庭账本</option></select></label>
        </div>
        <p className="privacy-note">{mode === 'FAMILY' ? '创建后可邀请成员共同查看或记账。' : '仅你本人可访问，之后可随时转为家庭账本。'}</p>
        <div className="modal-actions">
          <button className="secondary" onClick={onClose}>取消</button>
          <button className="primary" disabled={saving || !name.trim()} onClick={() => void onCreate(name.trim(), mode)}>{saving ? '创建中…' : '创建账本'}</button>
        </div>
      </section>
    </DialogBackdrop>
  )
}

function LedgerDrawer({
  ledgers,
  selectedLedgerId,
  onClose,
  onSelect,
  onCreate,
  onManage,
}: {
  ledgers: FamilyLedger[]
  selectedLedgerId: string | null
  onClose: () => void
  onSelect: (ledgerId: string) => void
  onCreate: () => void
  onManage: () => void
}) {
  return (
    <DialogBackdrop className="drawer-backdrop" onMouseDown={onClose}>
      <aside className="drawer ledger-drawer" aria-label="选择账本" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <div><p className="eyebrow">账本切换</p><h2>我的账本</h2></div>
          <button className="icon-button" aria-label="关闭" onClick={onClose}>×</button>
        </div>
        <button className="create-ledger-button" onClick={onCreate}>
          <span aria-hidden="true">＋</span>
          <span><strong>新建账本</strong><small>创建个人或家庭账本</small></span>
        </button>
        <div className="ledger-list">
          {ledgers.map((ledger) => {
            const selected = ledger.id === selectedLedgerId
            return (
              <button
                key={ledger.id}
                className={`ledger-list-item${selected ? ' selected' : ''}`}
                aria-current={selected ? 'true' : undefined}
                onClick={() => onSelect(ledger.id)}
              >
                <span className="ledger-list-icon" aria-hidden="true">{ledger.mode === 'FAMILY' ? '家' : '账'}</span>
                <span className="ledger-list-copy">
                  <strong>{ledger.name}</strong>
                  <small>
                    {ledger.mode === 'FAMILY' ? '家庭账本' : '个人账本'}
                    {' · '}
                    {ledger.role === 'OWNER' ? '所有者' : ledger.role === 'EDITOR' ? '可编辑' : '仅查看'}
                  </small>
                  {ledger.mode === 'FAMILY' && <small className="ledger-owner-label">所有者：{ledgerOwnerLabel(ledger)}</small>}
                </span>
                {selected && <span className="ledger-selected-mark" aria-label="当前账本">✓</span>}
              </button>
            )
          })}
        </div>
        {selectedLedgerId && <button className="secondary wide manage-ledger-button" onClick={onManage}>管理当前账本</button>}
      </aside>
    </DialogBackdrop>
  )
}

export function MonthPicker({
  selectedMonth,
  expenses,
  incomes,
  canViewIncome = false,
  onClose,
  onSelect,
}: {
  selectedMonth: string
  expenses: Record<string, number>
  incomes?: Record<string, number>
  canViewIncome?: boolean
  onClose: () => void
  onSelect: (month: string) => void
}) {
  const { enabled: presenting } = usePresentationMode()
  const currentYear = new Date().getFullYear()
  const selectedYear = Number(selectedMonth.slice(0, 4))
  const firstYear = Math.min(currentYear, selectedYear) - 10
  const lastYear = Math.max(currentYear, selectedYear) + 10
  const years = Array.from({ length: lastYear - firstYear + 1 }, (_, index) => firstYear + index)
  const scrollRef = useRef<HTMLDivElement>(null)
  const currentYearRef = useRef<HTMLElement>(null)

  useLayoutEffect(() => {
    const container = scrollRef.current
    const current = currentYearRef.current
    const firstYear = container?.firstElementChild as HTMLElement | null
    if (container && current && firstYear) {
      container.scrollTop = current.offsetTop - firstYear.offsetTop
    }
  }, [])

  return (
    <DialogBackdrop className="month-picker-backdrop" onMouseDown={onClose}>
      <section className="month-picker" role="dialog" aria-modal="true" aria-label="选择月份" onMouseDown={(event) => event.stopPropagation()}>
        <header className="month-picker-header">
          <div><p className="eyebrow">月份总览</p><h2>{monthLabel(selectedMonth)}</h2></div>
          <button className="icon-button" aria-label="关闭" onClick={onClose}>×</button>
        </header>
        <div className="year-scroll" ref={scrollRef}>
          {years.map((year) => (
            <section className="year-page" key={year} ref={year === currentYear ? currentYearRef : undefined}>
              <h3>{year}<small>年</small></h3>
              <div className="month-grid">
                {Array.from({ length: 12 }, (_, index) => {
                  const value = `${year}-${String(index + 1).padStart(2, '0')}`
                  const expense = presenting ? MASKED_AMOUNT : formatCompactAmount(expenses[value] ?? 0)
                  const income = !canViewIncome ? '' : presenting ? MASKED_AMOUNT : formatCompactAmount(incomes?.[value] ?? 0)
                  const selected = value === selectedMonth
                  return (
                    <button
                      key={value}
                      data-month={value}
                      className={`month-cell${selected ? ' selected' : ''}`}
                      aria-current={selected ? 'date' : undefined}
                      onClick={() => onSelect(value)}
                    >
                      <span>{index + 1}<small>月</small></span>
                      {income && <strong className="month-income">(收)¥{income}</strong>}
                      {expense && <strong>¥{expense}</strong>}
                    </button>
                  )
                })}
              </div>
            </section>
          ))}
        </div>
      </section>
    </DialogBackdrop>
  )
}

export function CategoryDetailDrawer({
  categoryName,
  transactions,
  editable,
  type = 'EXPENSE',
  canViewIncome = false,
  showRecordedBy = false,
  onClose,
  onEdit,
}: {
  categoryName: string | null
  transactions: Transaction[]
  editable: boolean
  type?: TransactionType
  canViewIncome?: boolean
  showRecordedBy?: boolean
  onClose: () => void
  onEdit: (transaction: Transaction) => void
}) {
  const { enabled: presenting } = usePresentationMode()
  const [sort, setSort] = useState<TransactionSort>({ field: 'amount', direction: 'desc' })
  const money = (amount: number) => presentationValue(currency.format(amount), presenting)
  if (type === 'INCOME' && !canViewIncome) return null
  const typeLabel = type === 'INCOME' ? '收入' : '支出'
  const title = categoryName ?? `本月${typeLabel}`
  const matchingTransactions = transactions.filter((item) =>
    item.deletedAt == null && item.type === type && (categoryName === null || (item.categoryName || '未分类') === categoryName),
  )
  const displayedTransactions = sortTransactions(matchingTransactions, sort)
  const sortDescription = sort.field === 'date'
    ? sort.direction === 'desc' ? '最新优先' : '最早优先'
    : sort.direction === 'desc' ? '金额从高到低' : '金额从低到高'
  const total = matchingTransactions.reduce((sum, item) => sum + item.amount, 0)
  return (
    <DialogBackdrop className="drawer-backdrop" onMouseDown={onClose}>
      <aside className="drawer category-detail-drawer" aria-label={categoryName === null ? `${title}明细` : `${categoryName}${typeLabel}明细`} onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <div><p className="eyebrow">{categoryName === null ? '月度明细' : '分类明细'}</p><h2>{title}</h2></div>
          <button className="icon-button" aria-label="关闭" onClick={onClose}>×</button>
        </div>
        <div className="category-detail-summary">
          <span>本月{typeLabel}</span>
          <strong>{money(total)}</strong>
          <small>{displayedTransactions.length} 笔记录</small>
        </div>
        <div className="category-detail-sort" role="group" aria-label="明细排序">
          {([['date', '时间'], ['amount', '金额']] as const).map(([field, label]) => (
            <button type="button" key={field} className={sort.field === field ? 'active' : undefined}
              aria-label={`按${label}排序`} aria-pressed={sort.field === field}
              title={sort.field === field ? '再次点击切换升降序' : `按${label}排序`}
              onClick={() => setSort((current) => ({
                field,
                direction: current.field === field && current.direction === 'desc' ? 'asc' : 'desc',
              }))}>
              按{label}{sort.field === field && <span aria-hidden="true">{sort.direction === 'desc' ? '↓' : '↑'}</span>}
            </button>
          ))}
          <small aria-live="polite">{sortDescription}{sort.field === 'amount' && displayedTransactions.some((item) => item.foreignAmount) ? ' · 折合人民币' : ''}</small>
        </div>
        <div className="category-detail-list">
          {displayedTransactions.map((item) => (
            <button className="transaction-row" key={item.syncId} disabled={!editable || presenting} onClick={() => onEdit(item)}>
              <span className="category-dot" style={{ backgroundColor: item.categoryColor || '#7A8B85' }}>{categorySymbol(item)}</span>
              <span className="transaction-info">
                <strong>{item.merchantName || item.categoryName || '未分类'}</strong>
                <small>{new Date(item.date).toLocaleDateString('zh-CN')}{categoryName === null ? ` · ${item.categoryName || '未分类'}` : ''}{item.note && !presenting ? ` · ${item.note}` : ''}</small>
                {showRecordedBy && <TransactionRecorderBadge transaction={item} />}
              </span>
              <TransactionAmount transaction={item} />
            </button>
          ))}
        </div>
      </aside>
    </DialogBackdrop>
  )
}

export function MonthlyTrend({
  transactions,
  selectedMonth,
  sensitiveVisible,
  type,
  switching = false,
  onTypeChange,
}: {
  transactions: Transaction[]
  selectedMonth: string
  sensitiveVisible: boolean
  type: TransactionType
  switching?: boolean
  onTypeChange: (type: TransactionType) => void
}) {
  const { enabled: presenting } = usePresentationMode()
  const money = (amount: number) => presentationValue(currency.format(amount), presenting)
  type TrendSeries = 'income' | 'expense' | 'balance'
  const seriesMeta: Record<TrendSeries, { label: string }> = {
    income: { label: '收入' },
    expense: { label: '支出' },
    balance: { label: '结余' },
  }
  const scrollRef = useRef<HTMLDivElement>(null)
  const [showBalance, setShowBalance] = useState(false)
  const selectedSeries = type === 'INCOME' ? 'income' : 'expense'
  const activeSeries: TrendSeries[] = selectedSeries === 'expense' || sensitiveVisible ? [selectedSeries] : []
  if (showBalance && sensitiveVisible) activeSeries.push('balance')
  const currentMonth = monthValue()
  const points = useMemo(
    () => calculateMonthlyTrend(transactions, selectedMonth, 12, currentMonth),
    [currentMonth, selectedMonth, transactions],
  )
  const width = points.length * 76 + 28
  const height = 170
  const plotTop = 18
  const plotBottom = 126
  const values = activeSeries.length
    ? points.flatMap((point) => activeSeries.map((series) => point[series]))
    : [0]
  const minimum = Math.min(0, ...values)
  const maximum = Math.max(1, ...values)
  const range = maximum - minimum || 1
  const x = (index: number) => 28 + index * 76
  const selectedPointIndex = points.findIndex((point) => point.month === selectedMonth)
  const selectedPointX = selectedPointIndex < 0 ? null : x(selectedPointIndex)
  const y = (value: number) => plotBottom - ((value - minimum) / range) * (plotBottom - plotTop)
  const line = (key: 'income' | 'expense' | 'balance') =>
    points.map((point, index) => `${x(index)},${y(point[key])}`).join(' ')
  const axisLabel = (value: number) => {
    if (presenting) return MASKED_AMOUNT
    if (value === 0) return '¥0'
    const formatted = formatCompactAmount(Math.abs(value))
    return `${value < 0 ? '-' : ''}¥${formatted}`
  }
  const ticks = [maximum, (maximum + minimum) / 2, minimum]
  const toggleSeries = (series: TrendSeries) => {
    if (series === 'balance') setShowBalance((current) => !current)
    else onTypeChange(series === 'income' ? 'INCOME' : 'EXPENSE')
  }

  useLayoutEffect(() => {
    const container = scrollRef.current
    if (container && selectedPointX !== null) {
      container.scrollLeft = calculateTrendScrollLeft(selectedPointX, container.clientWidth, container.scrollWidth)
    }
  }, [selectedMonth, selectedPointX, width])

  return (
    <section className="trend-section">
      <div className="trend-heading">
        <div><h3>{points.length === 12 ? '近 12 个月趋势' : '月度趋势'}</h3><p>{sensitiveVisible ? '收支与上方分类联动 · 滚轮可左右查看' : '切换收入可解锁，结余共用同一隐私窗口'}</p></div>
        <div className="trend-legend">
          {(Object.keys(seriesMeta) as TrendSeries[]).map((series) => {
            const selected = series === selectedSeries || activeSeries.includes(series)
            return <button
              type="button"
              key={series}
              className={`${series}${selected ? ' active' : ''}`}
              aria-pressed={selected}
              title={series === 'balance' ? '独立显示或隐藏结余趋势' : `切换到${seriesMeta[series].label}分类与趋势${series === 'income' && !sensitiveVisible ? '（需解锁）' : ''}`}
              disabled={switching || series === 'balance' && !sensitiveVisible}
              onClick={() => toggleSeries(series)}
            >
              {seriesMeta[series].label}
            </button>
          })}
        </div>
      </div>
      <div className="trend-chart-layout">
        <svg className="trend-axis" width="54" height={height} viewBox={`0 0 54 ${height}`} aria-hidden="true">
          {ticks.map((tick, index) => {
            const lineY = y(tick)
            return <g key={`${tick}-${index}`}>
              <text className="trend-y-label" x="49" y={lineY + 3} textAnchor="end">{axisLabel(tick)}</text>
              <line className="trend-axis-tick" x1="50" x2="54" y1={lineY} y2={lineY} />
            </g>
          })}
        </svg>
        <div
          className="trend-scroll"
          ref={scrollRef}
          onWheel={(event) => {
            if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
              event.currentTarget.scrollLeft += event.deltaY
            }
          }}
        >
          <svg className="trend-chart" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`月度${seriesMeta[selectedSeries].label}${showBalance && sensitiveVisible ? '和结余' : ''}趋势`}>
            {ticks.map((tick, index) => {
              const lineY = y(tick)
              return <line className="trend-grid-line" key={`${tick}-${index}`} x1="0" x2={width - 20} y1={lineY} y2={lineY} />
            })}
            {minimum < 0 && (
              <line className="trend-zero-line" x1="0" x2={width - 20} y1={y(0)} y2={y(0)} />
            )}
            {activeSeries.map((series) => (
              <polyline className={`trend-line ${series}`} key={series} points={line(series)} />
            ))}
            {points.map((point, index) => (
              <g key={point.month}>
                {activeSeries.map((series) => (
                  <circle className={`trend-point ${series}`} key={series} cx={x(index)} cy={y(point[series])} r="3">
                    <title>{`${point.month} ${seriesMeta[series].label} ${money(point[series])}`}</title>
                  </circle>
                ))}
                <text className="trend-month-label" x={x(index)} y="154" textAnchor="middle">{point.label}</text>
              </g>
            ))}
          </svg>
        </div>
      </div>
    </section>
  )
}

function FamilyPanel({
  ledger,
  members,
  invitations,
  loading,
  onClose,
  onInvite,
  onRole,
  onRemove,
  onAccept,
  onSettings,
  onDelete,
}: {
  ledger: FamilyLedger | null
  members: FamilyMember[]
  invitations: FamilyInvitation[]
  loading: boolean
  onClose: () => void
  onInvite: (email: string, role: Exclude<LedgerRole, 'OWNER'>) => Promise<void>
  onRole: (id: string, role: Exclude<LedgerRole, 'OWNER'>) => Promise<void>
  onRemove: (id: string) => Promise<void>
  onAccept: (id: string) => Promise<void>
  onSettings: (mode: FamilyLedger['mode'], name?: string) => Promise<void>
  onDelete: () => Promise<void>
}) {
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<Exclude<LedgerRole, 'OWNER'>>('EDITOR')
  const [ledgerName, setLedgerName] = useState(ledger?.name ?? '')
  const [confirmPersonal, setConfirmPersonal] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const owner = canManageMembers(ledger?.role)

  return (
    <DialogBackdrop className="drawer-backdrop" onMouseDown={onClose}>
      <aside className="drawer" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <div><p className="eyebrow">家庭账本</p><h2>{ledger?.name ?? '邀请与成员'}</h2></div>
          <button className="icon-button" aria-label="关闭" onClick={onClose}>×</button>
        </div>
        {invitations.length > 0 && <section className="drawer-section"><h3>待接受邀请</h3>{invitations.map((item) => <div className="member-row" key={item.id}><div><strong>{item.ledgerName}</strong><small>{invitationOwnerLabel(item)} 邀请你 · {item.role}</small></div><button className="small-button" onClick={() => void onAccept(item.id)}>接受</button></div>)}</section>}
        {ledger && owner && <section className="drawer-section mode-settings">
          <div className="mode-heading"><div><h3>账本模式</h3><p>{ledger.mode === 'FAMILY' ? '家庭账本可与受邀成员共同使用。' : '个人账本仅你自己可访问。'}</p></div><span className={`mode-badge ${ledger.mode.toLowerCase()}`}>{ledger.mode === 'FAMILY' ? '家庭' : '个人'}</span></div>
          <label>账本名称<input maxLength={60} value={ledgerName} onChange={(event) => setLedgerName(event.target.value)} /></label>
          <button className="primary wide" disabled={loading || !ledgerName.trim() || ledgerName.trim() === ledger.name} onClick={() => void onSettings(ledger.mode, ledgerName.trim())}>保存账本名称</button>
          {ledger.mode === 'PERSONAL'
            ? <button className="secondary wide" disabled={loading} onClick={() => void onSettings('FAMILY', ledgerName)}>转换为家庭账本</button>
            : <button className="danger-button wide" disabled={loading} onClick={() => setConfirmPersonal(true)}>转换为个人账本</button>}
          {confirmPersonal && <div className="destructive-confirm" role="alertdialog" aria-labelledby="personal-confirm-title">
            <strong id="personal-confirm-title">确认转换为个人账本？</strong>
            <p>所有成员的访问权限和待处理邀请都会立即撤销；已有交易会完整保留，不会删除。</p>
            <div><button className="secondary" onClick={() => setConfirmPersonal(false)}>取消</button><button className="danger-button" disabled={loading} onClick={() => void onSettings('PERSONAL', ledgerName).then(() => setConfirmPersonal(false))}>撤销共享并转换</button></div>
          </div>}
        </section>}
        {ledger?.mode === 'FAMILY' && <section className="drawer-section">
          <h3>成员</h3>
          {!members.some((member) => member.role === 'OWNER') && <div className="member-row ledger-owner-row">
            <div className="member-identity"><span className="avatar">{avatarInitial(ledgerOwnerLabel(ledger))}</span><div><strong>{ledgerOwnerLabel(ledger)}</strong><small>账本所有者</small></div></div>
            <span className="role-badge">所有者</span>
          </div>}
          {loading ? <p className="muted">正在加载…</p> : members.map((member) => <div className="member-row" key={member.id}><div className="member-identity"><span className="avatar">{avatarInitial(member.displayName || member.email)}</span><div><strong>{member.displayName || member.email}</strong><small>{member.email}</small></div></div>{owner && member.role !== 'OWNER' ? <div className="member-actions"><select aria-label={`${member.email} 的权限`} value={member.role} onChange={(e) => void onRole(member.id, e.target.value as 'EDITOR' | 'VIEWER')}><option value="EDITOR">可编辑</option><option value="VIEWER">仅查看</option></select><button className="danger-link" onClick={() => void onRemove(member.id)}>移除</button></div> : <span className="role-badge">{member.role === 'OWNER' ? '所有者' : member.role === 'EDITOR' ? '可编辑' : '仅查看'}</span>}</div>)}
        </section>}
        {ledger && owner && <section className="drawer-section invite-form"><h3>邀请成员</h3>{ledger.mode === 'PERSONAL' && <p className="conversion-note">发送首个邀请会自动将此账本转换为家庭模式。</p>}<label>邮箱<input type="email" placeholder="name@example.com" value={email} onChange={(e) => setEmail(e.target.value)} /></label><label>权限<select value={role} onChange={(e) => setRole(e.target.value as 'EDITOR' | 'VIEWER')}><option value="EDITOR">可编辑</option><option value="VIEWER">仅查看</option></select></label><button className="primary wide" disabled={!email || loading} onClick={() => void onInvite(email, role).then(() => setEmail(''))}>发送邀请</button></section>}
        {ledger && !owner && <p className="permission-note">只有账本所有者可以邀请或管理成员。</p>}
        {ledger && <section className="drawer-section ledger-danger-zone">
          <div className="mode-heading">
            <div>
              <h3>{owner ? '删除自己的账本' : '退出受邀账本'}</h3>
              <p>{owner
                ? ledger.isDefault
                  ? '默认账本承载本地离线数据，不能删除。'
                  : '账本及其交易将从应用中永久删除，所有成员和邀请会立即失效。'
                : '你将失去此账本的查看和编辑权限；如需再次加入，必须由 owner 重新邀请。'}</p>
            </div>
            <span className={`mode-badge ${owner ? 'personal' : 'family'}`}>{owner ? '我的账本' : '受邀账本'}</span>
          </div>
          {!ledger.isDefault && <button className="danger-button wide" disabled={loading} onClick={() => setConfirmDelete(true)}>{owner ? '永久删除账本' : '退出此账本'}</button>}
          {confirmDelete && <div className="destructive-confirm" role="alertdialog" aria-labelledby="delete-ledger-confirm-title">
            <strong id="delete-ledger-confirm-title">{owner ? `再次确认永久删除“${ledger.name}”` : `再次确认退出“${ledger.name}”`}</strong>
            <p>{owner
              ? '此操作在应用中不可恢复。账本会被标记为已删除，所有共享权限都会撤销。'
              : '退出后不会删除 owner 的账本或交易，但你的访问权限会被移除，恢复访问需要重新邀请。'}</p>
            <div><button className="secondary" onClick={() => setConfirmDelete(false)}>取消</button><button className="danger-button" disabled={loading} onClick={() => void onDelete()}>{loading ? '处理中…' : owner ? '确认永久删除' : '确认退出'}</button></div>
          </div>}
        </section>}
      </aside>
    </DialogBackdrop>
  )
}

interface LedgerData {
  transactions: Transaction[]
  cursor: number
  loading: boolean
}

const EMPTY_LEDGER_DATA: LedgerData = { transactions: [], cursor: 0, loading: true }

function mergeTransactions(previous: Transaction[], incoming: Transaction[]) {
  const merged = new Map(previous.map((item) => [item.syncId, item]))
  for (const item of incoming) merged.set(item.syncId, item)
  return [...merged.values()]
}

interface SensitiveUiScope {
  ledgerContextKey: string
  role: LedgerRole | undefined
  privacyVersion: number
}

export function Dashboard({
  account,
  displayName,
  profileState,
  privacySettings,
  onPrivacySettingsChange,
  onRefreshPrivacy,
  onUnlockSensitive,
  onExtendSensitive,
}: {
  account: AccountInfo
  displayName: string
  profileState: ReturnType<typeof useAccountProfile>
  privacySettings: PrivacySettings
  onPrivacySettingsChange: (settings: PrivacySettingsUpdate) => Promise<void>
  onRefreshPrivacy: () => Promise<PrivacySettings>
  onUnlockSensitive: (passcode: string) => Promise<InventoryUnlockResult>
  onExtendSensitive: (grant: InventoryGrant, version: number, minutes: 5 | 10, signal: AbortSignal) => Promise<InventoryUnlockResult>
}) {
  const { enabled: presenting, toggle: togglePresentation, warning: presentationWarning } = usePresentationMode()
  const money = (amount: number) => presentationValue(currency.format(amount), presenting)
  const [ledgerData, setLedgerData] = useState<Record<string, LedgerData>>({})
  const [ledgerCategories, setLedgerCategories] = useState<Record<string, {
    items: LedgerCategory[]
    loading: boolean
    error: string
  }>>({})
  const [categoryRefresh, setCategoryRefresh] = useState(0)
  const [categoriesOpen, setCategoriesOpen] = useState(false)
  const ledgerCursors = useRef<Record<string, number>>({})
  const [ledgers, setLedgers] = useState<FamilyLedger[]>([])
  const [invitations, setInvitations] = useState<FamilyInvitation[]>([])
  const [ledgerId, setLedgerId] = useState<string | null>(() => loadSelectedLedgerId(account.homeAccountId))
  const [month, setMonth] = useState(monthValue)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<Transaction | null | undefined>(undefined)
  const [editingPrivacyCycle, setEditingPrivacyCycle] = useState(0)
  const [editingContextKey, setEditingContextKey] = useState('')
  const [ledgerDrawerOpen, setLedgerDrawerOpen] = useState(false)
  const [monthPickerOpen, setMonthPickerOpen] = useState(false)
  const [statisticsType, setStatisticsType] = useState<TransactionType>('EXPENSE')
  const [categoryDetail, setCategoryDetail] = useState<{ name: string | null; type: TransactionType; scopeKey: string; privacyCycle: number } | null>(null)
  const [accountMenuOpen, setAccountMenuOpen] = useState(false)
  const accountMenuRef = useRef<HTMLDivElement>(null)
  const [privacySettingsOpen, setPrivacySettingsOpen] = useState(false)
  const [displayNameOpen, setDisplayNameOpen] = useState(false)
  const [passcodePrompt, setPasscodePrompt] = useState<{ scope: SensitiveUiScope; version: number } | null>(null)
  const [inventoryDisplay, setInventoryDisplay] = useState<{ scope: SensitiveUiScope; cycle: number } | null>(null)
  const pendingInventoryOpen = useRef<SensitiveUiScope | null>(null)
  const sensitiveRequest = useRef<Promise<string | null> | null>(null)
  const sensitiveRequestVersion = useRef(0)
  const sensitiveUiScopeRef = useRef<SensitiveUiScope | null>(null)
  const [projectManagerOpen, setProjectManagerOpen] = useState(false)
  const [projectFilter, setProjectFilter] = useState<{ ledgerId: string; projectId: string } | null>(null)
  const [projectStatsAllLedgers, setProjectStatsAllLedgers] = useState(false)
  const sensitive = useSensitiveDisplay(privacySettings)
  const sensitiveVisible = sensitive.visible
  const inventoryPeriod = useInventoryPeriod(sensitiveVisible)
  const inventoryMonth = inventoryPeriod.month
  const setInventoryMonth = inventoryPeriod.select
  const [checkingScope, setCheckingScope] = useState<SensitiveUiScope | null>(null)
  const [extendingPrivacy, setExtendingPrivacy] = useState(false)
  const [extensionError, setExtensionError] = useState('')
  const [familyOpen, setFamilyOpen] = useState(false)
  const [createLedgerOpen, setCreateLedgerOpen] = useState(false)
  const [members, setMembers] = useState<FamilyMember[]>([])
  const [membersLedgerId, setMembersLedgerId] = useState<string | null>(null)
  const selectedLedger = ledgers.find((item) => item.id === ledgerId) ?? null
  const selectedLedgerRef = useRef(ledgerId)
  useLayoutEffect(() => { selectedLedgerRef.current = ledgerId }, [ledgerId])
  const syncLedgerId = getSyncLedgerId(selectedLedger)
  const ledgerKey = selectedLedger
    ? `${selectedLedger.mode.toLowerCase()}:${selectedLedger.id}`
    : 'personal:default'
  const ledgerContextKey = `${account.homeAccountId}:${ledgerKey}`
  const sensitiveUiScope = useMemo(() => ({
    ledgerContextKey, role: selectedLedger?.role, privacyVersion: privacySettings.version,
  }), [ledgerContextKey, selectedLedger?.role, privacySettings.version])
  const inventoryReady = Boolean(sensitive.grant && ledgerId && selectedLedger)
  const inventoryOpen = inventoryReady && inventoryDisplay?.scope === sensitiveUiScope && inventoryDisplay.cycle === sensitive.cycle
  const checkingVisibility = checkingScope === sensitiveUiScope
  const visiblePasscodePrompt = passcodePrompt?.scope === sensitiveUiScope ? passcodePrompt : null
  useLayoutEffect(() => {
    sensitiveUiScopeRef.current = sensitiveUiScope
    sensitiveRequestVersion.current++
    sensitiveRequest.current = null
    pendingInventoryOpen.current = null
    return () => {
      if (sensitiveUiScopeRef.current === sensitiveUiScope) sensitiveUiScopeRef.current = null
    }
  }, [sensitiveUiScope])
  const visibleEditing = editingContextKey !== ledgerContextKey ||
    editing?.type === 'INCOME' && (!sensitiveVisible || editingPrivacyCycle !== sensitive.cycle) ? undefined : editing
  const deletionContext = useRef(ledgerContextKey)
  useLayoutEffect(() => {
    deletionContext.current = ledgerContextKey
    return () => { if (deletionContext.current === ledgerContextKey) deletionContext.current = '' }
  }, [ledgerContextKey])
  const currentLedgerData = ledgerData[ledgerKey] ?? EMPTY_LEDGER_DATA
  const transactions = useMemo(() => currentLedgerData.transactions.filter((item) => item.deletedAt == null), [currentLedgerData.transactions])
  const loading = currentLedgerData.loading
  const currentCategories = ledgerCategories[ledgerKey]
  const categories = currentCategories?.items ?? []
  const categoriesLoading = currentCategories?.loading ?? true
  const categoriesError = currentCategories?.error ?? ''
  const transactionModalOpen = visibleEditing !== undefined
  const api = useMemo(() => new BookkeeperApi(apiConfig.baseUrl, () => getAccessToken(account)), [account])
  useLayoutEffect(() => { api.setRole(selectedLedger?.role) }, [api, selectedLedger?.role])
  const transactionRates = useCallback<TransactionRateLoader>((date, signal) =>
    api.getTransactionRates(selectedLedger?.id ?? '', date, signal), [api, selectedLedger?.id])
  const projectState = useProjects(api, selectedLedger?.id ?? null, selectedLedger?.role)
  const projectFilterId = projectFilter?.ledgerId === ledgerId ? projectFilter.projectId : null
  const projectTransactions = useMemo(() => transactionsForProject(transactions, projectFilterId), [transactions, projectFilterId])

  const loadFamily = useCallback(async () => {
    const result = await api.getLedgers()
    setLedgers(result.ledgers)
    setInvitations(result.invitations)
    setLedgerId((current) => resolveSelectedLedgerId(result.ledgers, current))
  }, [api])

  useEffect(() => {
    if (syncLedgerId) saveSelectedLedgerId(account.homeAccountId, syncLedgerId)
  }, [account.homeAccountId, syncLedgerId])

  useEffect(() => {
    let active = true
    let pending: AbortController | null = null
    const refresh = () => {
      if (document.visibilityState === 'hidden' || pending) return
      const controller = new AbortController()
      pending = controller
      api.getLedgers(controller.signal).then((result) => {
        if (!active || controller.signal.aborted) return
        setLedgers(result.ledgers)
        setInvitations(result.invitations)
        setLedgerId((current) => resolveSelectedLedgerId(result.ledgers, current))
      }).catch((reason: unknown) => {
        if (active && !controller.signal.aborted && !isAbortError(reason)) {
          setError(reason instanceof Error ? reason.message : '家庭账本加载失败')
        }
      }).finally(() => { if (pending === controller) pending = null })
    }
    refresh()
    const timer = window.setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      active = false
      pending?.abort()
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [api])

  useEffect(() => {
    if (!syncLedgerId) return
    let active = true
    const cursor = ledgerCursors.current[ledgerKey] ?? 0
    api.pull(syncLedgerId, cursor).then((result) => {
      if (!active) return
      ledgerCursors.current[ledgerKey] = result.cursor
      setLedgerData((current) => ({
        ...current,
        [ledgerKey]: {
          transactions: cursor === 0
            ? result.transactions
            : mergeTransactions(current[ledgerKey]?.transactions ?? [], result.transactions),
          cursor: result.cursor,
          loading: false,
        },
      }))
    }).catch((reason) => {
      if (active) setError(reason instanceof Error ? reason.message : '账本同步失败')
    }).finally(() => {
      if (active) setLedgerData((current) => ({
        ...current,
        [ledgerKey]: { ...(current[ledgerKey] ?? { transactions: [], cursor }), loading: false },
      }))
    })
    return () => { active = false }
  }, [api, ledgerKey, syncLedgerId])

  useEffect(() => {
    if (!syncLedgerId) return
    let active = true
    api.getCategories(syncLedgerId).then((items) => {
      if (active) setLedgerCategories((current) => ({
        ...current,
        [ledgerKey]: { items: mergeCategories(current[ledgerKey]?.items ?? [], items), loading: false, error: '' },
      }))
    }).catch((reason) => {
      if (active) setLedgerCategories((current) => ({
        ...current,
        [ledgerKey]: { items: [], loading: false, error: reason instanceof Error ? reason.message : '账本分类加载失败' },
      }))
    })
    return () => { active = false }
  }, [api, ledgerKey, syncLedgerId, categoryRefresh, transactionModalOpen, categoriesOpen])

  useEffect(() => {
    const refresh = () => setCategoryRefresh((current) => current + 1)
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])

  useEffect(() => {
    if (!familyOpen || !ledgerId || selectedLedger?.mode !== 'FAMILY' || selectedLedger.role !== 'OWNER') return
    let active = true
    api.getMembers(ledgerId).then((next) => {
      if (!active) return
      setMembers(next)
      setMembersLedgerId(ledgerId)
    }).catch((reason) => { if (active) setError(reason instanceof Error ? reason.message : '成员加载失败') })
    return () => { active = false }
  }, [api, familyOpen, ledgerId, selectedLedger?.mode, selectedLedger?.role])

  const visible = useMemo(() => filterTransactionsByMonth(projectTransactions, month), [projectTransactions, month])
  const monthlyTotals = useMemo(() => calculateMonthlyTotals(projectTransactions), [projectTransactions])
  const summary = useMemo(() => calculateMonthSummary(visible), [visible])
  const groups = useMemo(() => groupTransactionsByDate(visible), [visible])
  const categoryScopeKey = `${account.homeAccountId}:${ledgerKey}:${month}:${projectFilterId ?? ''}`
  const visibleCategoryDetail = categoryDetail?.scopeKey === categoryScopeKey &&
    (categoryDetail.type !== 'INCOME' || sensitiveVisible && categoryDetail.privacyCycle === sensitive.cycle) ? categoryDetail : null
  const categoryTransactions = useMemo(
    () => visibleCategoryDetail ? visible.filter((item) => item.type === visibleCategoryDetail.type &&
      (visibleCategoryDetail.name === null || (item.categoryName || '未分类') === visibleCategoryDetail.name)) : [],
    [visibleCategoryDetail, visible],
  )
  const categoryChartTransactions = useMemo(
    () => statisticsType === 'INCOME' && !sensitiveVisible ? [] : visible.filter((item) => item.type === statisticsType),
    [statisticsType, sensitiveVisible, visible],
  )
  const editable = Boolean(selectedLedger) && canEditLedger(selectedLedger?.role) && !presenting

  useEffect(() => {
    if (!accountMenuOpen) return
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (!accountMenuRef.current?.contains(event.target as Node)) {
        setAccountMenuOpen(false)
      }
    }
    document.addEventListener('pointerdown', closeOnOutsideClick)
    return () => document.removeEventListener('pointerdown', closeOnOutsideClick)
  }, [accountMenuOpen])

  const requestSensitiveDisplay = (forInventory = false): Promise<string | null> => {
    if (sensitiveRequest.current) return sensitiveRequest.current
    inventoryPeriod.refresh()
    setCheckingScope(sensitiveUiScope)
    const context = sensitiveUiScope
    const version = ++sensitiveRequestVersion.current
    const request = Promise.resolve().then(async () => {
      // Opening a required PIN needs no extra read: verification checks the current server policy.
      const latest = privacySettings.hasPasscode && privacySettings.requireForIncome
        ? privacySettings : await onRefreshPrivacy()
      if (sensitiveUiScopeRef.current !== context || sensitiveRequestVersion.current !== version) return null
      if (forInventory && (!latest.hasPasscode || !latest.requireForIncome)) {
        pendingInventoryOpen.current = null
        setPrivacySettingsOpen(true)
        return null
      }
      if (latest.requireForIncome && latest.hasPasscode) {
        setPasscodePrompt({ scope: context, version })
      } else {
        sensitive.reveal(latest.version)
      }
      return null
    }).catch((reason: unknown) => {
      if (sensitiveUiScopeRef.current !== context || sensitiveRequestVersion.current !== version) return null
      pendingInventoryOpen.current = null
      const message = privacyErrorMessage(reason)
      setError(message)
      return message
    }).finally(() => {
      if (sensitiveRequest.current === request) {
        sensitiveRequest.current = null
        setCheckingScope(null)
      }
    })
    sensitiveRequest.current = request
    return request
  }

  const openInventory = () => {
    inventoryPeriod.reset()
    if (inventoryReady) { setInventoryDisplay({ scope: sensitiveUiScope, cycle: sensitive.cycle }); return }
    pendingInventoryOpen.current = sensitiveUiScope
    void requestSensitiveDisplay(true)
  }
  const cancelPasscode = () => {
    sensitiveRequestVersion.current++
    sensitiveRequest.current = null
    pendingInventoryOpen.current = null
    setCheckingScope(null)
    setPasscodePrompt(null)
  }
  const requestIncomeDetails = async () => {
    if (sensitiveVisible) return
    const message = await requestSensitiveDisplay()
    if (message) throw new Error(message)
  }

  const selectStatisticsType = (type: TransactionType) => {
    setStatisticsType(type)
    setCategoryDetail(null)
    if (type === 'INCOME' && !sensitiveVisible) void requestSensitiveDisplay()
  }

  const openCategoryDetail = (name: string | null) => {
    if (statisticsType === 'INCOME' && !sensitiveVisible) { void requestSensitiveDisplay(); return }
    setCategoryDetail({ name, type: statisticsType, scopeKey: categoryScopeKey, privacyCycle: sensitive.cycle })
  }

  const openTransaction = useCallback((transaction: Transaction | null) => {
    setEditingContextKey(ledgerContextKey)
    setEditingPrivacyCycle(sensitive.cycle)
    setEditing(transaction)
  }, [ledgerContextKey, sensitive.cycle])

  const toggleSensitiveVisibility = () => {
    if (sensitiveVisible) sensitive.hide()
    else void requestSensitiveDisplay()
  }

  const changePresentation = () => {
    if (!presenting) setEditing(undefined)
    togglePresentation()
  }

  const extendPrivacy = async (minutes: 5 | 10) => {
    if (extendingPrivacy) return
    setExtendingPrivacy(true)
    setExtensionError('')
    try {
      await sensitive.extend(minutes, onExtendSensitive)
    } catch (reason) {
      if (isAbortError(reason)) return
      if (isInventoryLockError(reason)) sensitive.hide()
      setExtensionError(privacyErrorMessage(reason))
    } finally {
      setExtendingPrivacy(false)
    }
  }

  async function saveTransaction(draft: TransactionDraft) {
    setSaving(true)
    setError('')
    const now = Date.now()
    const existing = draft.syncId ? transactions.find((item) => item.syncId === draft.syncId) : undefined
    try {
      if (!selectedLedger || !editable || categoriesLoading || categoriesError) {
        throw new Error('当前账本分类尚未就绪或没有编辑权限')
      }
      const item: Transaction = {
        syncId: draft.syncId ?? crypto.randomUUID(),
        serverVersion: draft.serverVersion ?? 0,
        amount: Math.abs(draft.amount),
        ...(draft.foreignAmount === undefined ? {} : {
          foreignAmount: parseTransactionForeignAmount(draft.foreignAmount, Math.abs(draft.amount)),
        }),
        type: draft.type,
        ...transactionCategoryFields(draft, categories, existing),
        merchantName: draft.merchantName || null,
        note: draft.note || null,
        originalInput: existing?.originalInput ?? null,
        date: transactionDateMillis(draft.date, new Date(now), existing ? new Date(existing.date) : undefined),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        source: existing?.source ?? 'MANUAL',
        status: 'CONFIRMED',
        aiConfidence: existing?.aiConfidence ?? null,
        deletedAt: null,
        projectIds: draft.projectIds,
      }
      await api.push([item], syncLedgerId)
      const refreshed = await api.pull(syncLedgerId, currentLedgerData.cursor)
      ledgerCursors.current[ledgerKey] = refreshed.cursor
      setLedgerData((current) => ({
        ...current,
        [ledgerKey]: {
          transactions: currentLedgerData.cursor === 0
            ? refreshed.transactions
            : mergeTransactions(current[ledgerKey]?.transactions ?? [], refreshed.transactions),
          cursor: refreshed.cursor,
          loading: false,
        },
      }))
      if (selectedLedgerRef.current === ledgerId) setEditing(undefined)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '交易保存失败')
    } finally {
      setSaving(false)
    }
  }

  async function deleteTransaction(original: Transaction, deletedAt: number) {
    const context = ledgerContextKey
    if (!selectedLedger || !editable || saving || deletionContext.current !== context) {
      throw new ApiError('当前账本没有编辑权限或正在处理中', 403)
    }
    if (original.type === 'INCOME' && (!sensitiveVisible || editingPrivacyCycle !== sensitive.cycle)) {
      throw new ApiError('收入已锁定，请重新验证后操作', 403)
    }
    const latest = currentLedgerData.transactions.find((item) => item.syncId === original.syncId)
    if (!latest) throw new ApiError('账目已变化，请刷新后再操作', 409)
    if (latest.deletedAt !== null) return
    if (latest.serverVersion !== original.serverVersion) throw new ApiError('账目版本已变化，请刷新后重新确认', 409)
    const deletion = await deleteStoredTransaction(api, original, selectedLedger.id, deletedAt)
    if (deletionContext.current !== context) return
    setLedgerData((current) => {
      const data = current[ledgerKey]
      return data ? { ...current, [ledgerKey]: { ...data, transactions: mergeTransactionDeletion(data.transactions, deletion) } } : current
    })
  }

  async function refreshAfterBatchSave() {
    if (!ledgerId) throw new Error('请先选择账本')
    const cursor = ledgerCursors.current[ledgerKey] ?? 0
    const refreshed = await api.pull(ledgerId, cursor)
    if (selectedLedgerRef.current !== ledgerId) throw new DOMException('账本已切换', 'AbortError')
    ledgerCursors.current[ledgerKey] = refreshed.cursor
    setLedgerData((current) => ({
      ...current,
      [ledgerKey]: {
        transactions: cursor === 0 ? refreshed.transactions : mergeTransactions(current[ledgerKey]?.transactions ?? [], refreshed.transactions),
        cursor: refreshed.cursor,
        loading: false,
      },
    }))
  }

  async function createCategory(input: CategoryDraft) {
    if (!ledgerId || !editable) throw new Error('你没有当前账本的分类编辑权限')
    setSaving(true)
    try {
      const category = await api.createCategory(input, ledgerId)
      setLedgerCategories((current) => ({
        ...current,
        [ledgerKey]: {
          items: mergeCategories(current[ledgerKey]?.items ?? [], [category]),
          loading: false,
          error: '',
        },
      }))
      return category
    } finally {
      setSaving(false)
    }
  }

  async function refreshMembers() {
    if (ledgerId && selectedLedger?.role === 'OWNER') {
      const next = await api.getMembers(ledgerId)
      if (selectedLedgerRef.current === ledgerId) {
        setMembers(next)
        setMembersLedgerId(ledgerId)
      }
    }
  }

  async function runFamilyAction(action: () => Promise<unknown>, refresh: 'members' | 'ledgers' = 'members') {
    setSaving(true)
    setError('')
    try {
      await action()
      if (refresh === 'members') await refreshMembers()
      else await loadFamily()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '操作失败')
    } finally {
      setSaving(false)
    }
  }

  async function createLedger(name: string, mode: FamilyLedger['mode']) {
    setSaving(true)
    setError('')
    try {
      const created = await api.createLedger(name, mode)
      await loadFamily()
      setLedgerId(created.id)
      setCreateLedgerOpen(false)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '账本创建失败')
    } finally {
      setSaving(false)
    }
  }

  async function deleteCurrentLedger() {
    if (!ledgerId) return
    setSaving(true)
    setError('')
    try {
      await api.deleteLedger(ledgerId)
      await loadFamily()
      setFamilyOpen(false)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '账本删除失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand"><img className="brand-mark small" src={bookkeeperIcon} alt="" aria-hidden="true" /><div><strong>AI Bookkeeper</strong><small>智能账本</small></div></div>
        <div className="header-actions">
          <div className="header-privacy-controls">
            <button className="header-mode-button presentation-mode-button" aria-label={presenting ? '关闭展示模式' : '开启展示模式，隐藏所有金额'} aria-pressed={presenting} onClick={changePresentation} title="展示模式只隐藏视觉数值，不替代口令保护">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="3" width="18" height="14" rx="2" /><path d="M8 21h8M12 17v4M7 12V8m5 4V6m5 6V9" /></svg>
              <span className="header-mode-label">展示模式</span><span className="header-mode-short">展示</span>
            </button>
            <button className="header-mode-button privacy-mode-button" aria-label={sensitiveVisible ? '锁定隐私，隐藏收入和盘点' : '解锁隐私，验证口令'} aria-pressed={!sensitiveVisible} disabled={checkingVisibility || !selectedLedger} onClick={() => sensitiveVisible ? sensitive.hide() : void requestSensitiveDisplay(true)} title={sensitiveVisible ? '已解锁收入、结余和月度盘点' : '口令保护收入、结余和月度盘点'}>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="5" y="10" width="14" height="11" rx="2" /><path d={sensitiveVisible ? 'M8 10V6a4 4 0 0 1 7-2M12 14v3' : 'M8 10V6a4 4 0 0 1 8 0v4M12 14v3'} /></svg>
              <span className="header-mode-label">{sensitiveVisible ? '隐私已解锁' : '隐私模式'}</span><span className="header-mode-short">隐私</span>
            </button>
          </div>
          <button className="ledger-button" disabled={saving} aria-label="切换账本" onClick={() => setLedgerDrawerOpen(true)}>
            <span>{selectedLedger?.mode === 'FAMILY' ? '家庭账本' : '个人账本'}</span>
            <strong>{selectedLedger?.name ?? '我的账本'} <i aria-hidden="true">›</i></strong>
          </button>
          <div className="account-menu-wrap" ref={accountMenuRef}>
            <button className="account-button" aria-expanded={accountMenuOpen} aria-label="账户菜单" onClick={() => setAccountMenuOpen((open) => !open)}><span className="avatar">{avatarInitial(displayName)}</span><span className="account-name">{displayName}</span></button>
            {accountMenuOpen && <div className="account-popover">
              <AccountIdentitySummary displayName={displayName} email={account.username} cloudName={Boolean(profileState.profile?.displayName)} loading={profileState.loading} />
              <a href={GITHUB_URL} target="_blank" rel="noreferrer"><span aria-hidden="true">⌘</span><span><strong>GitHub 项目</strong><small>查看源码与版本</small></span></a>
              <a href={ANDROID_DOWNLOAD_URL}><span aria-hidden="true">↓</span><span><strong>下载 Android</strong><small>获取最新 APK</small></span></a>
              <button className="account-menu-item" disabled={!profileState.profile || profileState.loading || Boolean(profileState.error)} onClick={() => { setAccountMenuOpen(false); setDisplayNameOpen(true) }}><span aria-hidden="true">✎</span><span><strong>修改显示名称</strong><small>{profileState.loading ? '正在读取云端资料…' : `当前：${displayName}`}</small></span></button>
              {profileState.error && <div className="field-error" role="alert">{profileState.error}<button className="small-button" onClick={() => void profileState.refresh().catch((reason: unknown) => { if (!isProfileAbort(reason)) setError(profileErrorMessage(reason)) })}>重试云端资料</button></div>}
              <button className="account-menu-item" onClick={() => { setAccountMenuOpen(false); setPrivacySettingsOpen(true) }}><span aria-hidden="true">●</span><span><strong>隐私口令</strong><small>{privacySettings.hasPasscode ? '已启用 · 跨设备同步' : '保护登录和收入'}</small></span></button>
              <button className="account-menu-item" disabled={!ledgers.length} onClick={() => { setAccountMenuOpen(false); setProjectManagerOpen(true) }}><span aria-hidden="true">◇</span><span><strong>项目管理</strong><small>旅行、活动等共享统计标签</small></span></button>
              <button className="account-logout" onClick={() => void logout(account)}>退出登录</button>
            </div>}
          </div>
        </div>
      </header>
      <main className="content">
        {presenting && <div className="presentation-banner" role="status"><strong>展示模式</strong><span>金额及股票数量已隐藏，可展示月份、成员、类别与渠道等统计维度；编辑操作暂不可用。</span></div>}
        {presentationWarning && <div className="alert info" role="status">{presentationWarning}</div>}
        <section className="page-heading">
          <div><p className="eyebrow">财务概览</p><h1>{displayName === DEFAULT_ACCOUNT_LABEL ? '你好' : `你好，${displayName}`}</h1><p>每一笔认真记录，都让未来更从容。</p></div>
          <div className="heading-controls transaction-entry-actions" role="group" aria-label="账本操作">
            <div className="month-navigation">
              <button className="month-step" aria-label="上一个月" onClick={() => setMonth((current) => shiftMonth(current, -1))}>‹</button>
              <button className="month-select" onClick={() => setMonthPickerOpen(true)}>
                <span>月份</span><strong>{monthLabel(month)}</strong>
              </button>
              <button className="month-step" aria-label="下一个月" onClick={() => setMonth((current) => shiftMonth(current, 1))}>›</button>
            </div>
            {editable && selectedLedger && ledgerId && <>
              <button className="primary add-button" onClick={() => openTransaction(null)}>＋ 记一笔</button>
              <Suspense fallback={<button className="secondary" disabled>图片记账</button>}><AiEntryLauncher
                key={`${ledgerId}:${selectedLedger.role}`}
                api={api} ledgerId={ledgerId} ledgerName={selectedLedger.name}
                categories={categories} categoriesLoading={categoriesLoading} categoriesError={categoriesError}
                projects={projectState.projects} projectsLoading={projectState.loading} projectsError={projectState.error} onRetryProjects={projectState.refresh}
                onScopeLost={() => setError('图片记账已关闭：登录或 AI 权限已变化，请重新打开确认。')}
                onCommitted={refreshAfterBatchSave}
              /></Suspense>
            </>}
            <InventoryEntryLauncher
              key={`inventory-entry:${account.homeAccountId}:${ledgerId}:${selectedLedger?.role}`}
              ledgerName={selectedLedger?.name ?? ''} disabled={!selectedLedger || !ledgerId || checkingVisibility}
              unlocked={inventoryReady} open={inventoryOpen} onOpen={openInventory} onClose={() => setInventoryDisplay(null)}
              onHide={() => { setInventoryDisplay(null); sensitive.hide() }}
            >
              {sensitive.grant && ledgerId && selectedLedger && <Suspense fallback={<div className="inventory-workspace"><InventoryLoadingState /></div>}><MonthlyInventory
                key={`${account.homeAccountId}:${ledgerId}:${selectedLedger.role}:${sensitive.cycle}`}
                api={api} accountId={account.homeAccountId} ledgerId={ledgerId} month={inventoryMonth} onMonthChange={setInventoryMonth} grant={sensitive.grant}
                sessionKey={sensitive.cycle}
                expiresAt={sensitive.expiresAt} monotonicExpiresAt={sensitive.monotonicExpiresAt} currentDisplayName={displayName}
                role={selectedLedger.role} onLocked={sensitive.hide}
              /></Suspense>}
            </InventoryEntryLauncher>
            <button className="secondary" disabled={!ledgers.length} aria-haspopup="dialog" aria-expanded={projectManagerOpen}
              onClick={() => setProjectManagerOpen(true)}>项目管理</button>
            {editable && selectedLedger && ledgerId && <StatementImportEntry
              key={`statement-entry:${account.homeAccountId}:${ledgerId}:${selectedLedger.role}`}
              api={api} ledgerId={ledgerId} ledgerName={selectedLedger.name} categories={categories}
              disabled={categoriesLoading || Boolean(categoriesError)} projects={projectState.projects}
              projectsLoading={projectState.loading} projectsError={projectState.error} onRetryProjects={projectState.refresh}
              canViewIncome={sensitiveVisible} onRequestSensitive={requestIncomeDetails}
              onCommitted={refreshAfterBatchSave}
            />}
          </div>
        </section>
        {error && <div className="alert error" role="alert"><span>{error}</span><button onClick={() => setError('')}>×</button></div>}
        {projectFilterId && <div className="alert info"><span>当前按项目筛选月份收支；原账目仍在原账本和原月份。</span><button onClick={() => setProjectFilter(null)}>显示全部账目</button></div>}
        {!editable && <div className="alert info">你在此账本中拥有仅查看权限，交易编辑和同步提交已关闭。</div>}
        <section className="summary-grid">
          <article className="summary-card expense"><div><span>本月支出</span><strong className={presenting ? 'masked-value' : ''}>{money(summary.expense)}</strong></div><span className="summary-icon">↗</span><small>{summary.count} 笔记录</small></article>
          <article className="summary-card income"><div><span className="sensitive-title">本月收入<button className="visibility-button" disabled={checkingVisibility} aria-label={sensitiveVisible ? '隐藏收入、结余和月度盘点' : '显示收入和结余'} aria-pressed={sensitiveVisible} onClick={toggleSensitiveVisibility}>{sensitiveVisible ? '◉' : '⊘'}</button></span><strong className={!sensitiveVisible || presenting ? 'masked-value' : ''}>{sensitiveVisible ? money(summary.income) : MASKED_AMOUNT}</strong></div><span className="summary-icon">↙</span><small>{sensitiveVisible ? '到期前提醒，可延长 5 或 10 分钟' : '点击眼睛临时展示'}</small></article>
          <article className="summary-card balance"><div><span>本月结余</span><strong className={!sensitiveVisible || presenting ? 'masked-value' : ''}>{sensitiveVisible ? money(summary.balance) : MASKED_AMOUNT}</strong></div><span className="summary-icon">≈</span><small>{sensitiveVisible ? '收入减去支出' : '已保护隐私'}</small></article>
        </section>
        <div className="dashboard-grid">
          <section className="panel transactions-panel">
            <div className="panel-header"><div><h2>收支明细</h2><p>{month.replace('-', ' 年 ')} 月</p></div>{loading && <span className="sync-status">同步中…</span>}</div>
            <TransactionList groups={groups} scopeKey={categoryScopeKey} loading={loading} editable={editable}
              sensitiveVisible={sensitiveVisible} showRecordedBy={selectedLedger?.mode === 'FAMILY'}
              projects={projectState.projects} onEdit={openTransaction} />
          </section>
          <aside className="panel statistics-panel">
            <CategoryStatisticsHeader type={statisticsType} canViewIncome={sensitiveVisible} switching={checkingVisibility}
              hasLedger={Boolean(selectedLedger)} onTypeChange={selectStatisticsType} onManage={() => setCategoriesOpen(true)} />
            <CategorySummaryChart type={statisticsType} canViewIncome={sensitiveVisible}
              categories={statisticsType === 'INCOME' ? sensitiveVisible ? summary.incomeCategories : [] : summary.categories}
              catalog={categories} transactions={categoryChartTransactions}
              total={statisticsType === 'INCOME' ? sensitiveVisible ? summary.income : 0 : summary.expense}
              requestingAccess={checkingVisibility} onRequestSensitive={() => void requestSensitiveDisplay()}
              onSelect={openCategoryDetail} onSelectTotal={() => openCategoryDetail(null)} />
            <MonthlyTrend transactions={projectTransactions} selectedMonth={month} sensitiveVisible={sensitiveVisible}
              type={statisticsType} switching={checkingVisibility} onTypeChange={selectStatisticsType} />
          </aside>
        </div>
      </main>
      <button className="month-grid-launcher" aria-label="展开月份选择" onClick={() => setMonthPickerOpen(true)}>
        {Array.from({ length: 6 }, (_, index) => <i key={index} />)}
      </button>
      {visibleEditing !== undefined && !presenting && <TransactionModal key={`${ledgerContextKey}:${visibleEditing?.syncId ?? 'new'}`} transaction={visibleEditing ?? undefined} categories={categories} categoriesLoading={categoriesLoading} categoriesError={categoriesError} ledgerName={selectedLedger?.name ?? ''} showRecordedBy={selectedLedger?.mode === 'FAMILY'} projects={projectState.projects} projectsLoading={projectState.loading} projectsError={projectState.error} onRetryProjects={projectState.refresh} saving={saving} onClose={() => setEditing(undefined)} onSave={saveTransaction} onCreateCategory={createCategory} onRetryCategories={() => setCategoryRefresh((current) => current + 1)} onRates={transactionRates} deleteDisabled={!editable} onDelete={visibleEditing ? (deletedAt) => deleteTransaction(visibleEditing, deletedAt) : undefined} />}
      {categoriesOpen && selectedLedger && <CategoryManager key={ledgerKey} ledgerName={selectedLedger.name} categories={categories} loading={categoriesLoading} error={categoriesError} editable={editable} onClose={() => setCategoriesOpen(false)} onCreate={createCategory} onRetry={() => setCategoryRefresh((current) => current + 1)} />}
      {monthPickerOpen && <MonthPicker
        selectedMonth={month}
        expenses={monthlyTotals.expense}
        incomes={sensitiveVisible ? monthlyTotals.income : undefined}
        canViewIncome={sensitiveVisible}
        onClose={() => setMonthPickerOpen(false)}
        onSelect={(selectedMonth) => {
          setMonth(selectedMonth)
          setMonthPickerOpen(false)
        }}
      />}
      {visibleCategoryDetail && <CategoryDetailDrawer
        categoryName={visibleCategoryDetail.name}
        type={visibleCategoryDetail.type}
        canViewIncome={sensitiveVisible}
        transactions={categoryTransactions}
        editable={editable}
        showRecordedBy={selectedLedger?.mode === 'FAMILY'}
        onClose={() => setCategoryDetail(null)}
        onEdit={(transaction) => {
          setCategoryDetail(null)
          openTransaction(transaction)
        }}
      />}
      {ledgerDrawerOpen && <LedgerDrawer
        ledgers={ledgers}
        selectedLedgerId={ledgerId}
        onClose={() => setLedgerDrawerOpen(false)}
        onSelect={(selectedId) => {
          setLedgerId(selectedId)
          setEditing(undefined)
          setCategoryDetail(null)
          setCategoriesOpen(false)
          setLedgerDrawerOpen(false)
        }}
        onCreate={() => {
          setLedgerDrawerOpen(false)
          setCreateLedgerOpen(true)
        }}
        onManage={() => {
          setLedgerDrawerOpen(false)
          setFamilyOpen(true)
        }}
      />}
      {createLedgerOpen && <CreateLedgerModal saving={saving} onClose={() => setCreateLedgerOpen(false)} onCreate={createLedger} />}
      {displayNameOpen && profileState.profile && <DisplayNameModal currentName={displayName} currentVersion={profileState.profile.version} loginName={account.name || account.username} onClose={() => setDisplayNameOpen(false)} onSave={profileState.save} onRefresh={profileState.refresh} />}
      {privacySettingsOpen && <PrivacySettingsModal key={privacySettings.version} settings={privacySettings} onClose={() => setPrivacySettingsOpen(false)} onSave={onPrivacySettingsChange} />}
      {projectManagerOpen && <Suspense fallback={<LoadingDialog title="项目管理" subtitle={selectedLedger?.name} maxWidth={1000} onClose={() => setProjectManagerOpen(false)} />}><ProjectManagerDialog
        api={api} ledgers={ledgers} initialLedgerId={ledgerId} onClose={() => setProjectManagerOpen(false)} onChanged={projectState.refresh}
      >
        <section className="project-overview" aria-labelledby="project-overview-title">
          <h3 id="project-overview-title">项目筛选与统计</h3>
          <p className="project-note">当前首页账本：{selectedLedger?.name ?? '未选择'}。选择项目会同时筛选首页收支，不改变原账目、分类或月份。</p>
          <div className="project-dashboard-controls">
            <label>项目筛选<select value={projectFilterId ?? ''} disabled={!ledgerId || projectState.loading} onChange={(event) => {
              setProjectFilter(ledgerId && event.target.value ? { ledgerId, projectId: event.target.value } : null)
            }}><option value="">全部账目（不按项目筛选）</option>{projectState.projects.map((project) =>
              <option key={project.projectId} value={project.projectId}>{project.name}{project.active ? ' · 生效中' : ' · 历史/未启用'}</option>)}</select></label>
            {projectState.loading && <span className="project-note" role="status">正在读取共享项目…</span>}
            {projectFilterId && <label className="project-enabled"><input type="checkbox" checked={projectStatsAllLedgers} onChange={(event) => setProjectStatsAllLedgers(event.target.checked)} />项目统计合并我可访问的账本</label>}
          </div>
          {projectState.error && <p className="field-error" role="alert">{projectState.error}<button className="small-button" onClick={projectState.refresh}>重试</button></p>}
          {!projectFilterId && <p className="project-note">{projectState.projects.some((project) => project.active)
            ? `当前生效：${projectState.projects.filter((project) => project.active).map((project) => project.name).join('、')}。普通新增默认选中，可手动取消。`
            : '没有正在生效的项目；可以新建项目，或选择历史项目统计。'}</p>}
          {projectFilterId && ledgerId && <Suspense fallback={<p className="project-note">正在打开项目统计…</p>}><ProjectStatistics
            key={`${account.homeAccountId}:${ledgerId}:${projectFilterId}`} api={api} projectId={projectFilterId}
            ledgerId={projectStatsAllLedgers ? undefined : ledgerId} sensitiveVisible={sensitiveVisible} revision={currentLedgerData.cursor}
          /></Suspense>}
        </section>
      </ProjectManagerDialog></Suspense>}
      {visiblePasscodePrompt && <PasscodePrompt key={`${ledgerContextKey}:${privacySettings.version}:${visiblePasscodePrompt.version}`} onVerify={onUnlockSensitive}
        title="展示收入与月度盘点" description="验证同一账号口令后，默认展示 5 分钟；到期前可延长 5 或 10 分钟。"
        onCancel={cancelPasscode} onSuccess={(result) => {
          if (sensitiveUiScopeRef.current !== sensitiveUiScope || sensitiveRequestVersion.current !== visiblePasscodePrompt.version) return
          sensitiveRequestVersion.current++
          inventoryPeriod.refresh()
          sensitive.reveal(result.version, result.grant)
          setPasscodePrompt(null)
          if (pendingInventoryOpen.current === sensitiveUiScope) setInventoryDisplay({ scope: sensitiveUiScope, cycle: sensitive.cycle + 1 })
          pendingInventoryOpen.current = null
        }} />}
      {familyOpen && <FamilyPanel
        key={`${selectedLedger?.id ?? 'none'}:${selectedLedger?.mode ?? 'PERSONAL'}`}
        ledger={selectedLedger}
        members={membersLedgerId === ledgerId && selectedLedger?.role === 'OWNER' ? members : []}
        invitations={invitations}
        loading={saving}
        onClose={() => setFamilyOpen(false)}
        onAccept={(id) => runFamilyAction(() => api.acceptInvitation(id), 'ledgers')}
        onInvite={(email, role) => runFamilyAction(async () => {
          if (selectedLedger?.mode === 'PERSONAL') {
            await api.updateLedgerSettings('FAMILY', selectedLedger.name, ledgerId)
          }
          await api.inviteMember(email, role, ledgerId)
        }, 'ledgers')}
        onSettings={(mode, name) => runFamilyAction(() => api.updateLedgerSettings(mode, name, ledgerId), 'ledgers')}
        onDelete={deleteCurrentLedger}
        onRole={(id, role) => runFamilyAction(() => api.updateMember(id, role, ledgerId))}
        onRemove={(id) => runFamilyAction(() => api.removeMember(id, ledgerId))}
      />}
      {sensitive.warning && <PrivacyExpiryDialog seconds={sensitive.remainingSeconds} busy={extendingPrivacy} error={extensionError} onExtend={(minutes) => void extendPrivacy(minutes)} onHide={sensitive.hide} />}
    </div>
  )
}

export function AccountDashboard({ account }: { account: AccountInfo }) {
  return <PresentationProvider><AccountWorkspace account={account} /></PresentationProvider>
}

function AccountWorkspace({ account }: { account: AccountInfo }) {
  const [privacySettings, setPrivacySettings] = useState<PrivacySettings | null>(null)
  const settingsRef = useRef<PrivacySettings | null>(null)
  const [privacyError, setPrivacyError] = useState('')
  const [unlockedVersion, setUnlockedVersion] = useState<number | null>(null)
  const active = useRef(true)
  const requestSequence = useRef(0)
  const privacyRequest = useRef<Promise<PrivacySettings> | null>(null)
  const api = useMemo(() => new BookkeeperApi(apiConfig.baseUrl, () => getAccessToken(account)), [account])
  const profileState = useAccountProfile(api, account.homeAccountId)

  const reportPrivacyError = useCallback((reason: unknown) => {
    if (active.current) setPrivacyError(privacyErrorMessage(reason))
  }, [])

  const applySettings = useCallback((next: PrivacySettings) => {
    if (!active.current || (settingsRef.current && next.version < settingsRef.current.version)) return
    settingsRef.current = next
    setPrivacySettings(next)
    setPrivacyError('')
  }, [])

  const refreshPrivacy = useCallback((): Promise<PrivacySettings> => {
    if (privacyRequest.current) return privacyRequest.current
    const sequence = ++requestSequence.current
    const request = loadAccountPrivacy(api, account.homeAccountId).then((next) => {
      if (sequence === requestSequence.current) applySettings(next)
      return settingsRef.current && settingsRef.current.version > next.version ? settingsRef.current : next
    }).catch((reason: unknown) => {
      if (sequence === requestSequence.current) reportPrivacyError(reason)
      throw reason
    }).finally(() => {
      if (privacyRequest.current === request) privacyRequest.current = null
    })
    privacyRequest.current = request
    return request
  }, [account.homeAccountId, api, applySettings, reportPrivacyError])

  useEffect(() => {
    active.current = true
    const refresh = () => {
      if (document.visibilityState !== 'hidden') void refreshPrivacy().catch(reportPrivacyError)
    }
    refresh()
    const timer = window.setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      active.current = false
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [refreshPrivacy, reportPrivacyError])

  const verifyPasscode = async (passcode: string) => {
    const current = settingsRef.current
    if (!current) throw new Error('请先读取账号隐私设置')
    try {
      const verified = await api.verifyPrivacyPasscode(passcode, current.version)
      if (!active.current || settingsRef.current?.version !== verified.version) {
        throw new Error('账号隐私设置已变化，请重新验证')
      }
      setUnlockedVersion(verified.version)
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 409) await refreshPrivacy()
      throw reason
    }
  }

  const savePrivacySettings = async (next: PrivacySettingsUpdate) => {
    try {
      const saved = await api.updatePrivacySettings(next)
      requestSequence.current++
      applySettings(saved)
      if (active.current) setUnlockedVersion(saved.version)
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 409) await refreshPrivacy()
      throw reason
    }
  }

  const unlockSensitive = async (passcode: string) => {
    const current = settingsRef.current
    if (!current) throw new Error('请先读取账号隐私设置')
    try {
      const result = await api.unlockInventory(passcode, current.version)
      if (!active.current || settingsRef.current?.version !== result.version) {
        throw new Error('账号隐私设置已变化，请重新验证')
      }
      return result
    } catch (reason) {
      if (reason instanceof ApiError && [409, 412].includes(reason.status)) await refreshPrivacy()
      throw reason
    }
  }

  const extendSensitive = async (grant: InventoryGrant, version: number, minutes: 5 | 10, signal: AbortSignal) => {
    if (!active.current || settingsRef.current?.version !== version) throw new DOMException('账号隐私设置已变化', 'AbortError')
    try {
      const result = await api.extendInventory(grant.token, version, minutes, signal)
      if (!active.current || settingsRef.current?.version !== result.version) {
        throw new DOMException('账号隐私设置已变化', 'AbortError')
      }
      return result
    } catch (reason) {
      if (reason instanceof ApiError && [409, 412].includes(reason.status)) await refreshPrivacy()
      throw reason
    }
  }

  if (!privacySettings || privacyError) {
    return <main className="login-page"><section className="passcode-card">
      <div className="privacy-shield" aria-hidden="true">●</div>
      <h2>{privacyError ? '暂时无法读取隐私设置' : '正在读取账号隐私设置'}</h2>
      <p>{privacyError || '在确认账号的口令要求之前，不会展示账本数据。'}</p>
      <div className="passcode-secondary-actions">
        {privacyError && <button onClick={() => void refreshPrivacy().catch(reportPrivacyError)}>重试</button>}
        <button onClick={() => void logout(account)}>退出登录</button>
      </div>
    </section></main>
  }
  if (privacySettings.requireOnLogin && privacySettings.hasPasscode && unlockedVersion !== privacySettings.version) {
    return <PasscodePrompt
      key={privacySettings.version}
      onVerify={verifyPasscode}
      title="解锁账本"
      description="Microsoft 登录已完成，请输入账号隐私口令继续。此口令在不同设备和浏览器通用。"
      onLogout={() => void logout(account)}
    />
  }
  return <Dashboard
    account={account}
    displayName={accountDisplayLabel(profileState.profile, account.name, account.username)}
    profileState={profileState}
    privacySettings={privacySettings}
    onPrivacySettingsChange={savePrivacySettings}
    onRefreshPrivacy={refreshPrivacy}
    onUnlockSensitive={unlockSensitive}
    onExtendSensitive={extendSensitive}
  />
}

export default function App() {
  const auth = useSyncExternalStore(subscribeAuth, getAuthSnapshot, getAuthSnapshot)
  const account = auth.account
  if (configError) return <LoginScreen error={configError} rememberDevice={auth.rememberDevice} />
  if (auth.phase !== 'ready' || !account) return <LoginScreen
    error={auth.message ?? undefined} loading={auth.phase === 'loading'} rememberDevice={auth.rememberDevice}
    onLogin={(remember) => account && remember === auth.rememberDevice ? reauthenticate(account) : login(remember)}
    onRetry={retryAuthentication} onLogout={account ? () => logout(account) : undefined}
  />
  return <AccountDashboard key={account.homeAccountId} account={account} />
}
