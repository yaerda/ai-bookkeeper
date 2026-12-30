import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { BookkeeperApi } from '../api'
import { presentationValue, usePresentationMode } from '../presentationMode'
import { ConfirmActionDialog } from '../ConfirmActionDialog'
import {
  assetClassLabels, currencyLabels, insuranceCashflows, inventoryBankNames, inventoryGroups, isInventoryMonth,
  lendingDirectionLabels, summarizeInventoryGroups,
} from './calculations'
import { inventoryErrorMessage, isAbortError, isInventoryLockError } from './errors'
import { InventoryEntryEditor } from './InventoryEntryEditor'
import { InventoryPeopleDialog } from './InventoryPeopleDialog'
import { InventoryAssetTag, InventoryEntryNote, InventoryGroupAmounts, InventoryMemberBadge, InventorySummaryCells } from './InventoryLabels'
import { StockQuoteDetails } from './StockQuoteDetails'
import { InventoryTrend } from './InventoryTrend'
import type { InventoryTrendOptions } from './history'
import { InventoryDetailNavigation } from './InventoryDetailNavigation'
import { inventoryDetailNavigationItems, scrollToInventoryDetail } from './detailNavigation'
import { InventoryLoadingState } from './InventoryLoadingState'
import { InventoryHeaderControls } from './InventoryHeaderControls'
import { InventoryChannelSummaryGroup } from './InventoryChannelSummaryRow'
import { parseInventoryFilters, readInventoryFilters, writeInventoryFilters } from './filterPreferences'
import type { InventoryFilters } from './filterPreferences'
import { convertInventoryMinor, formatInventoryMoney, formatInventoryOverview, inventoryBalanceMinor, inventoryMinorUnits } from './money'
import {
  adjacentInventoryMonth, currentInventoryMonth, inventoryAssetSections, inventoryChannelDifferences, inventoryChannelTypeGroups, inventoryMemberTones, sortInventoryGroups,
} from './presentation'
import { INVENTORY_ASSET_CLASSES, INVENTORY_CHANNELS, INVENTORY_CURRENCIES } from './types'
import type {
  InventoryAssetClass, InventoryEntry, InventoryEntryDraft, InventoryFxRates,
  InventoryGrant, InventoryPerson, InventorySnapshot, StockMarket,
} from './types'

function entryDraft(entry: InventoryEntry): InventoryEntryDraft {
  return {
    personId: entry.personId, name: entry.name, note: entry.note, channelType: entry.channelType,
    channelName: entry.channelName, assetClass: entry.assetClass, lendingDirection: entry.lendingDirection, currency: entry.currency,
    balance: entry.balance, insurance: entry.insurance, position: entry.position,
  }
}

interface MonthlyInventoryProps {
  api: BookkeeperApi
  accountId: string
  ledgerId: string
  month: string
  onMonthChange: (month: string) => void
  grant: InventoryGrant
  sessionKey: number
  expiresAt: number
  monotonicExpiresAt: number
  currentDisplayName: string
  role: 'OWNER' | 'EDITOR' | 'VIEWER'
  onLocked: () => void
}

const updatedDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

function formatInventoryUpdatedDate(iso: string) {
  const parsed = new Date(iso)
  return Number.isNaN(parsed.getTime()) ? '' : updatedDateFormatter.format(parsed)
}

export function InventoryUsageNotes({ rateSource }: { rateSource?: string }) {
  return <details className="inventory-help">
    <summary>说明</summary>
    <div className="inventory-help-content">
      <p>默认本月，余额按月保存，不影响收支月份；切月会清空未保存编辑。</p>
      <p>切换月份或筛选不会延长隐私展示时间。</p>
      <p>概览 k = 千、w = 万；明细显示完整金额。保险现金流不计入资产余额。</p>
      <p>拆借中收储按负数扣除，出借按正数计入；合计为相抵后的净额。</p>
      {rateSource && <p>参考汇率来源：{rateSource}；非实时成交价。</p>}
    </div>
  </details>
}

export function MonthlyInventory(props: MonthlyInventoryProps) {
  const [preferences, setPreferences] = useState(() => readInventoryFilters(props.accountId, props.ledgerId))
  const [trendOptions, setTrendOptions] = useState<InventoryTrendOptions>(() => ({ channels: [...INVENTORY_CHANNELS], comparisons: [] }))
  const currentFilters = useRef(preferences.filters)
  const updateFilters = useCallback((next: Partial<InventoryFilters>) => {
    const filters = parseInventoryFilters({ ...currentFilters.current, ...next })
    if (!filters) { setPreferences((current) => ({ ...current, warning: '筛选值无效，当前选择未修改。' })); return }
    currentFilters.current = filters
    const warning = writeInventoryFilters(props.accountId, props.ledgerId, filters)
    setPreferences({ filters, warning })
  }, [props.accountId, props.ledgerId])
  return <InventoryWorkspace key={props.month} {...props} filters={preferences.filters} filterWarning={preferences.warning} updateFilters={updateFilters}
    trendOptions={trendOptions} onTrendOptionsChange={setTrendOptions} />
}

function InventoryWorkspace({
  api, ledgerId, month, onMonthChange, grant, sessionKey, expiresAt, monotonicExpiresAt, currentDisplayName, role, onLocked,
  filters, filterWarning, updateFilters, trendOptions, onTrendOptionsChange,
}: MonthlyInventoryProps & {
  filters: InventoryFilters
  filterWarning: string
  updateFilters: (next: Partial<InventoryFilters>) => void
  trendOptions: InventoryTrendOptions
  onTrendOptionsChange: (options: InventoryTrendOptions) => void
}) {
  const { enabled: presenting, cycle: presentationCycle } = usePresentationMode()
  const money = (value: bigint | string, currency: typeof INVENTORY_CURRENCIES[number]) =>
    presentationValue(formatInventoryMoney(value, currency), presenting)
  const overview = (value: bigint | string, currency: typeof INVENTORY_CURRENCIES[number]) =>
    presentationValue(formatInventoryOverview(value, currency), presenting)
  const [snapshot, setSnapshot] = useState<InventorySnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [monthError, setMonthError] = useState('')
  const [navigationError, setNavigationError] = useState('')
  const [activeDetailId, setActiveDetailId] = useState<string | null>(null)
  const [jumpHighlight, setJumpHighlight] = useState<{ entryId: string } | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [comparisonRetry, setComparisonRetry] = useState(0)
  const comparisonScope = useMemo(() => ({ context: `${ledgerId}:${month}`, token: grant.token, refresh, comparisonRetry }),
    [ledgerId, month, grant.token, refresh, comparisonRetry])
  const [previousResult, setPreviousResult] = useState<{
    scope: typeof comparisonScope; snapshot: InventorySnapshot | null; error: string
  } | null>(null)
  const { selectedPerson, assetFilters, displayCurrency, grouping } = filters
  const [rateResult, setRateResult] = useState<{ key: string; rates: InventoryFxRates | null; error: string } | null>(null)
  const [ratesRefresh, setRatesRefresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [editor, setEditor] = useState<{ id: string; entry?: InventoryEntry; scope: string } | null>(null)
  const [removing, setRemoving] = useState<{ entry: InventoryEntry; scope: string; error?: string } | null>(null)
  const [peopleOpen, setPeopleOpen] = useState<string | null>(null)
  const [remaining, setRemaining] = useState(() => Math.max(0, Math.ceil(Math.min(expiresAt - Date.now(), monotonicExpiresAt - performance.now()) / 1000)))
  const requests = useRef(new Set<AbortController>())
  const detailRegion = useRef<HTMLDivElement>(null)
  const mounted = useRef(false)
  const contextKey = `${ledgerId}:${month}:${sessionKey}`
  const draftScope = `${contextKey}:presentation-${presentationCycle}`
  const scope = useRef(contextKey)
  const currentToken = useRef(grant.token)
  useLayoutEffect(() => { scope.current = contextKey }, [contextKey])
  useLayoutEffect(() => { currentToken.current = grant.token }, [grant.token])

  useEffect(() => {
    if (!jumpHighlight) return
    const timer = window.setTimeout(() => {
      setJumpHighlight((current) => current === jumpHighlight ? null : current)
    }, 2000)
    return () => window.clearTimeout(timer)
  }, [jumpHighlight])

  useEffect(() => {
    const pending = requests.current
    mounted.current = true
    return () => {
      mounted.current = false
      for (const request of pending) request.abort()
      pending.clear()
    }
  }, [])

  useEffect(() => {
    const tick = () => {
      const seconds = Math.max(0, Math.ceil(Math.min(expiresAt - Date.now(), monotonicExpiresAt - performance.now()) / 1000))
      setRemaining(seconds)
      if (!seconds) onLocked()
    }
    const timer = window.setInterval(tick, 1000)
    window.addEventListener('focus', tick)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', tick) }
  }, [expiresAt, monotonicExpiresAt, onLocked])

  useEffect(() => {
    const controller = new AbortController()
    const token = grant.token
    const pending = requests.current
    pending.add(controller)
    let active = true
    api.getInventory(ledgerId, month, grant.token, controller.signal).then((result) => {
      if (active && scope.current === contextKey && currentToken.current === token) setSnapshot(result)
    }).catch((reason: unknown) => {
      if (!active || currentToken.current !== token || isAbortError(reason)) return
      if (isInventoryLockError(reason)) {
        setSnapshot(null)
        onLocked()
      } else setError(`盘点读取失败，已有视图和未保存编辑不会清空。${inventoryErrorMessage(reason)}`)
    }).finally(() => {
      pending.delete(controller)
      if (active) setLoading(false)
    })
    return () => { active = false; controller.abort(); pending.delete(controller) }
  }, [api, ledgerId, month, grant.token, contextKey, refresh, onLocked])

  const data = snapshot?.ledgerId === ledgerId && snapshot.month === month ? snapshot : null
  const bankNames = useMemo(() => inventoryBankNames(data?.entries ?? []), [data])
  const people = useMemo(() => data?.people.map((person) => ({
    ...person, name: person.id === data.currentPersonId ? currentDisplayName : person.name,
  })) ?? [], [data, currentDisplayName])
  const peopleById = useMemo(() => new Map(people.map((person) => [person.id, person])), [people])
  const memberTones = useMemo(() => inventoryMemberTones(people), [people])
  const personId = selectedPerson === 'CURRENT' ? data?.currentPersonId : selectedPerson
  const entries = useMemo(() => data?.entries.filter((entry) =>
    (personId === 'ALL' || entry.personId === personId) &&
    assetFilters.includes(entry.assetClass)
  ) ?? [], [data, personId, assetFilters])
  const previousMonth = adjacentInventoryMonth(month, -1)
  const previousSnapshot = previousResult?.scope === comparisonScope ? previousResult.snapshot : null
  const comparisonError = previousResult?.scope === comparisonScope ? previousResult.error : ''
  const previousEntries = useMemo(() => previousSnapshot?.entries.filter((entry) =>
    (personId === 'ALL' || entry.personId === personId) && assetFilters.includes(entry.assetClass)
  ) ?? [], [previousSnapshot, personId, assetFilters])
  const previousNeedsRates = displayCurrency !== 'ORIGINAL' && previousEntries.some((entry) =>
    entry.balance !== null && inventoryMinorUnits(entry.balance) !== 0n && entry.currency !== displayCurrency)
  const previousRateScope = useMemo(() => ({ comparisonScope, needed: grouping === 'CHANNEL' && previousNeedsRates }),
    [comparisonScope, grouping, previousNeedsRates])
  const [previousRateResult, setPreviousRateResult] = useState<{
    scope: typeof previousRateScope; rates: InventoryFxRates | null; error: string
  } | null>(null)
  const previousRates = previousRateResult?.scope === previousRateScope ? previousRateResult.rates : null
  const previousRatesError = previousRateResult?.scope === previousRateScope ? previousRateResult.error : ''
  const hasPreviousData = previousSnapshot?.entries.some((entry) => personId === 'ALL' || entry.personId === personId)
  const comparisonReason = !previousMonth ? '暂无可比盘点' : comparisonError ? '上月盘点读取失败'
    : !previousSnapshot ? '正在读取上月盘点…' : !hasPreviousData ? '暂无可比盘点' : ''
  const needsRates = displayCurrency !== 'ORIGINAL' &&
    entries.some((entry) => entry.balance !== null && inventoryMinorUnits(entry.balance) !== 0n && entry.currency !== displayCurrency)
  const rateKey = needsRates ? `${contextKey}:${ratesRefresh}` : null
  const rates = rateKey !== null && rateResult?.key === rateKey ? rateResult.rates : null
  const ratesError = rateKey !== null && rateResult?.key === rateKey ? rateResult.error : ''
  const ratesLoading = rateKey !== null && rateResult?.key !== rateKey
  const canReport = !needsRates || rates !== null
  const detailCurrency = canReport ? displayCurrency : 'ORIGINAL'
  const channelGroups = useMemo(() => canReport ? inventoryGroups(entries, people, 'CHANNEL', displayCurrency, rates) : null,
    [canReport, entries, people, displayCurrency, rates])
  const groups = useMemo(() => {
    if (!canReport) return null
    const selected = grouping === 'CHANNEL' ? channelGroups : inventoryGroups(entries, people, grouping, displayCurrency, rates)
    return selected === null ? null : sortInventoryGroups(selected, displayCurrency)
  },
    [canReport, channelGroups, entries, people, grouping, displayCurrency, rates])
  const totalsState = canReport ? 'ready' : ratesLoading ? 'loading' : 'unavailable'
  const channelTypes = useMemo(() => grouping === 'CHANNEL' && groups ? inventoryChannelTypeGroups(groups, displayCurrency) : null,
    [grouping, groups, displayCurrency])
  const channelDifferences = useMemo(() => grouping === 'CHANNEL' && !comparisonReason
    ? inventoryChannelDifferences(entries, previousEntries, displayCurrency, rates, previousRates) : undefined,
  [grouping, comparisonReason, entries, previousEntries, displayCurrency, rates, previousRates])
  const sections = useMemo(() => inventoryAssetSections(entries, people, detailCurrency, rates),
    [entries, people, detailCurrency, rates])
  const navigationItems = useMemo(() => inventoryDetailNavigationItems(sections, canReport), [sections, canReport])
  const selectedDetailId = navigationItems.some((item) => item.id === activeDetailId) ? activeDetailId : navigationItems[0]?.id ?? null
  const summary = useMemo(() => summarizeInventoryGroups(sections.map((section) => section.summary)), [sections])
  const editable = !presenting && !loading && !busy && (role === 'OWNER' || role === 'EDITOR') &&
    (data?.role === 'OWNER' || data?.role === 'EDITOR')
  const owner = !presenting && role === 'OWNER' && data?.role === 'OWNER'

  useEffect(() => {
    if (grouping !== 'CHANNEL' || !previousMonth) return
    const controller = new AbortController()
    const token = grant.token
    const pending = requests.current
    pending.add(controller)
    api.getInventory(ledgerId, previousMonth, token, controller.signal).then((result) => {
      if (!controller.signal.aborted && currentToken.current === token) {
        setPreviousResult({ scope: comparisonScope, snapshot: result, error: '' })
      }
    }).catch((reason: unknown) => {
      if (controller.signal.aborted || currentToken.current !== token || isAbortError(reason)) return
      if (isInventoryLockError(reason)) onLocked()
      else setPreviousResult({ scope: comparisonScope, snapshot: null, error: inventoryErrorMessage(reason) })
    }).finally(() => pending.delete(controller))
    return () => { controller.abort(); pending.delete(controller) }
  }, [api, ledgerId, previousMonth, grant.token, comparisonScope, grouping, onLocked])

  useEffect(() => {
    if (!previousRateScope.needed || !previousMonth) return
    const controller = new AbortController()
    const token = grant.token
    const pending = requests.current
    pending.add(controller)
    api.getInventoryRates(ledgerId, previousMonth, token, controller.signal).then((result) => {
      if (!controller.signal.aborted && currentToken.current === token) {
        setPreviousRateResult({ scope: previousRateScope, rates: result, error: '' })
      }
    }).catch((reason: unknown) => {
      if (controller.signal.aborted || currentToken.current !== token || isAbortError(reason)) return
      if (isInventoryLockError(reason)) onLocked()
      else setPreviousRateResult({ scope: previousRateScope, rates: null, error: inventoryErrorMessage(reason) })
    }).finally(() => pending.delete(controller))
    return () => { controller.abort(); pending.delete(controller) }
  }, [api, ledgerId, previousMonth, grant.token, previousRateScope, onLocked])

  useEffect(() => {
    if (!rateKey) return
    const controller = new AbortController()
    const token = grant.token
    const pending = requests.current
    pending.add(controller)
    let active = true
    api.getInventoryRates(ledgerId, month, grant.token, controller.signal).then((result) => {
      if (active && scope.current === contextKey && currentToken.current === token) setRateResult({ key: rateKey, rates: result, error: '' })
    }).catch((reason: unknown) => {
      if (!active || currentToken.current !== token || isAbortError(reason)) return
      if (isInventoryLockError(reason)) onLocked()
      else setRateResult({ key: rateKey, rates: null, error: inventoryErrorMessage(reason) })
    }).finally(() => {
      pending.delete(controller)
    })
    return () => { active = false; controller.abort(); pending.delete(controller) }
  }, [api, ledgerId, month, grant.token, contextKey, rateKey, onLocked])

  const reload = () => {
    setLoading(true)
    setError('')
    setRefresh((current) => current + 1)
  }

  const reportError = (reason: unknown) => {
    if (!mounted.current || isAbortError(reason)) return
    if (isInventoryLockError(reason)) onLocked()
    else setError(inventoryErrorMessage(reason))
  }

  const mutate = async (operation: (signal: AbortSignal) => Promise<unknown>) => {
    if (presenting) throw new Error('请先退出展示模式再编辑盘点')
    if (busy) throw new Error('正在保存，请稍候')
    const currentScope = contextKey
    const token = grant.token
    const controller = new AbortController()
    requests.current.add(controller)
    setBusy(true)
    setError('')
    try {
      if (!remaining) {
        onLocked()
        throw new DOMException('隐私窗口已到期', 'AbortError')
      }
      await operation(controller.signal)
      if (!mounted.current || scope.current !== currentScope) throw new DOMException('盘点范围已变化', 'AbortError')
      reload()
    } catch (reason) {
      if (mounted.current && scope.current === currentScope && isInventoryLockError(reason) && token !== currentToken.current) {
        throw new Error('展示时间已延长，请重试本次操作；未保存的编辑已保留')
      }
      if (mounted.current && scope.current === currentScope && isInventoryLockError(reason)) onLocked()
      throw reason
    } finally {
      requests.current.delete(controller)
      if (mounted.current && scope.current === currentScope) setBusy(false)
    }
  }

  const saveEntry = async (id: string, revision: number, draft: InventoryEntryDraft) => {
    await mutate((signal) => api.saveInventoryEntry(ledgerId, month, id, revision, draft, grant.token, signal))
    setEditor((current) => current?.id === id && current.scope === draftScope ? null : current)
  }

  const confirmEntry = async (entry: InventoryEntry) => {
    await mutate((signal) => api.confirmInventoryEntry(ledgerId, month, entry.id, entry.revision, grant.token, signal))
  }

  const requestEditorRemoval = () => {
    if (!editor?.entry || editor.scope !== draftScope || !editable) {
      setError('当前条目不可修改，请重新进入盘点后重试。')
      return
    }
    setRemoving({ entry: editor.entry, scope: editor.scope, error: '' })
  }

  const removeEntry = async () => {
    const target = removing
    if (!target || target.scope !== draftScope || busy) return
    if (!editable) {
      setRemoving((current) => current === target ? { ...current, error: '当前盘点没有编辑权限或尚未就绪。' } : current)
      return
    }
    setRemoving((current) => current === target ? { ...current, error: '' } : current)
    try {
      await mutate((signal) => api.removeInventoryEntry(ledgerId, month, target.entry.id, target.entry.revision, grant.token, signal))
      setSnapshot((current) => current?.ledgerId === ledgerId && current.month === month
        ? { ...current, entries: current.entries.filter((entry) => entry.id !== target.entry.id) } : current)
      setRemoving((current) => current?.scope === target.scope && current.entry.id === target.entry.id ? null : current)
      setEditor((current) => current?.scope === target.scope && current.id === target.entry.id ? null : current)
    } catch (reason) {
      if (!mounted.current || scope.current !== contextKey || isAbortError(reason)) return
      if (isInventoryLockError(reason)) { onLocked(); return }
      setRemoving((current) => current?.scope === target.scope && current.entry.id === target.entry.id
        ? { ...current, error: inventoryErrorMessage(reason) } : current)
    }
  }

  const quoteStock = useCallback(async (market: StockMarket, symbol: string, signal: AbortSignal) => {
    const token = grant.token
    const requestedScope = contextKey
    try {
      const quote = await api.getStockQuote(ledgerId, month, market, symbol, token, signal)
      if (!mounted.current || scope.current !== requestedScope || signal.aborted) throw new DOMException('盘点范围已变化', 'AbortError')
      return quote
    } catch (reason) {
      if (mounted.current && scope.current === requestedScope && isInventoryLockError(reason)) {
        if (token !== currentToken.current) throw new Error('展示时间已延长，请重试行情')
        onLocked()
      }
      throw reason
    }
  }, [api, ledgerId, month, grant.token, contextKey, onLocked])

  const createPerson = async (name: string) => {
    await mutate((signal) => api.createInventoryPerson(ledgerId, name, grant.token, signal))
  }
  const updatePerson = async (person: InventoryPerson, name: string, active: boolean) => {
    await mutate((signal) => api.updateInventoryPerson(ledgerId, person, name, active, grant.token, signal))
  }

  const columns = displayCurrency === 'ORIGINAL' ? INVENTORY_CURRENCIES : [displayCurrency]
  const inherited = entries.filter((entry) => entry.carried).length
  const unvalued = entries.filter((entry) => entry.balance === null).length
  const allUnvalued = entries.length > 0 && unvalued === entries.length

  const nextMonth = adjacentInventoryMonth(month, 1)
  const currentMonth = currentInventoryMonth()
  const changeMonth = (value: string) => {
    if (!isInventoryMonth(value)) {
      setMonthError('请选择 1900 年 1 月至 2200 年 12 月之间的盘点月份')
      return
    }
    setMonthError('')
    onMonthChange(value)
  }
  const memberBadge = (id: string, nameOnly = false) => {
    const person = peopleById.get(id)
    return person
      ? <InventoryMemberBadge person={person} current={id === data?.currentPersonId} tone={memberTones.get(id) ?? 0} nameOnly={nameOnly} />
      : <span className="field-error" role="alert">成员信息暂不可用</span>
  }
  const jumpToChannel = (key: string, assetClass?: InventoryAssetClass) => {
    const region = detailRegion.current
    const channel = region && Array.from(region.querySelectorAll<HTMLElement>('.inventory-channel-section'))
      .find((element) => element.dataset.channelKey === key &&
        (!assetClass || element.closest<HTMLElement>('.inventory-class-section')?.dataset.assetClass === assetClass))
    const firstEntry = channel?.querySelector<HTMLElement>('.inventory-entry[data-entry-id]')
    if (!region || !channel || !firstEntry?.dataset.entryId) {
      setNavigationError('对应明细正在更新，请稍后重试定位')
      return
    }
    setNavigationError('')
    setActiveDetailId(firstEntry.dataset.entryId)
    setJumpHighlight({ entryId: firstEntry.dataset.entryId })
    scrollToInventoryDetail(region, firstEntry)
    channel.focus({ preventScroll: true })
  }

  return <div className="inventory-workspace" data-testid="inventory-workspace">
    <InventoryHeaderControls navigation={<div className="inventory-month-controls" role="group" aria-label="盘点月份切换">
        <input type="month" aria-label="盘点月份" value={month} min="1900-01" max="2200-12" required disabled={busy} onChange={(event) => changeMonth(event.target.value)} />
        <button className="month-step" aria-label="上一个盘点月" disabled={busy || previousMonth === null} onClick={() => { if (previousMonth) changeMonth(previousMonth) }}>
          <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="m12 5-5 5 5 5" /></svg>
        </button>
        <button className="month-step" aria-label="下一个盘点月" disabled={busy || nextMonth === null} onClick={() => { if (nextMonth) changeMonth(nextMonth) }}>
          <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="m8 5 5 5-5 5" /></svg>
        </button>
        <button className="small-button inventory-month-today" aria-label="回到本月" title="回到本月" data-current={month === currentMonth}
          disabled={busy || month === currentMonth} onClick={() => changeMonth(currentMonth)}>本月</button>
      </div>} actions={<div className="inventory-toolbar-actions">
        <span className="inventory-timer" role="timer">{Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')} 后遮蔽</span>
        {owner && <button className="secondary" disabled={loading || busy} onClick={() => setPeopleOpen(draftScope)}>盘点成员</button>}
        {(role === 'OWNER' || role === 'EDITOR') && <button className="primary" disabled={!editable} onClick={() => setEditor({ id: crypto.randomUUID(), scope: draftScope })}>＋ 新增资产</button>}
      </div>} />
    {monthError && <p className="field-error" role="alert">{monthError}</p>}
    {filterWarning && <p className="inventory-note" role="status">{filterWarning}</p>}
    {error && <div className="field-error" role="alert">{error} <button className="small-button" onClick={reload}>重试</button></div>}
    {loading && (data ? <p className="inventory-note" role="status">正在刷新盘点资料…</p> : <InventoryLoadingState withToolbar={false} />)}
    {data && <div className="inventory-loaded">
      <div className="inventory-filters">
        <label>成员<select value={selectedPerson} disabled={busy} onChange={(event) => updateFilters({ selectedPerson: event.target.value })}>
          <option value="CURRENT">当前用户 · {currentDisplayName}</option><option value="ALL">全部成员（合计）</option>
          {selectedPerson !== 'CURRENT' && selectedPerson !== 'ALL' && !people.some((person) => person.id === selectedPerson) &&
            <option value={selectedPerson}>已选成员（此月份无资料）</option>}
          {people.filter((person) => person.id !== data.currentPersonId).map((person) => <option value={person.id} key={person.id}>{person.name}{person.kind === 'PROFILE' ? ' · 盘点专用' : ''}{person.active ? '' : ' · 历史成员'}</option>)}
        </select></label>
        <fieldset className="inventory-asset-filter-group">
          <legend>资产类别（多选）</legend>
          <div>{INVENTORY_ASSET_CLASSES.map((value) => <label className="inventory-asset-choice" data-asset-class={value} data-checked={assetFilters.includes(value)} key={value}>
            <input type="checkbox" value={value} checked={assetFilters.includes(value)} disabled={busy} onChange={(event) => {
              const selected = new Set(assetFilters)
              if (event.target.checked) selected.add(value)
              else selected.delete(value)
              updateFilters({ assetFilters: INVENTORY_ASSET_CLASSES.filter((item) => selected.has(item)) })
            }} />
            <span>{assetClassLabels[value]}</span>
          </label>)}
            {assetFilters.length !== INVENTORY_ASSET_CLASSES.length && <button className="inventory-select-all" aria-label="全选类别" disabled={busy} onClick={() => updateFilters({ assetFilters: [...INVENTORY_ASSET_CLASSES] })}>全选</button>}
          </div>
        </fieldset>
        <label>金额显示<select value={displayCurrency} disabled={busy} onChange={(event) => {
          const value = event.target.value
          if (value === 'ORIGINAL') updateFilters({ displayCurrency: value })
          else {
            const currency = INVENTORY_CURRENCIES.find((item) => item === value)
            if (currency) updateFilters({ displayCurrency: currency })
          }
        }}><option value="ORIGINAL">原币分别显示</option>{INVENTORY_CURRENCIES.map((value) => <option key={value} value={value}>折合{currencyLabels[value]}</option>)}</select></label>
      </div>
      {assetFilters.length === 0 && <p className="inventory-note" role="status">请至少勾选一个资产类别；当前不显示资产。</p>}
      <div className="inventory-status-bar">
        <span className="inventory-count">{entries.length} 项资产</span>
        {needsRates && <div className="inventory-rate-note" role={ratesError ? 'alert' : 'status'}>
          {ratesLoading ? '正在读取参考汇率…' : rates ? `${rates.date} 参考汇率 · 非实时` : ratesError || '暂时无法换算'}
          {month > new Date().toISOString().slice(0, 7) && <span>未来月份使用最新已公布汇率，非预测值。</span>}
          {ratesError && <span><button className="small-button" onClick={() => setRatesRefresh((value) => value + 1)}>重试汇率</button><button className="small-button" onClick={() => updateFilters({ displayCurrency: 'ORIGINAL' })}>改用原币</button></span>}
        </div>}
        <InventoryUsageNotes rateSource={rates?.source} />
      </div>
      <div className="inventory-totals">
        {canReport ? columns.map((currency) => <article key={currency}><span>已填估值合计 · {displayCurrency === 'ORIGINAL' ? currencyLabels[currency] : `折合${currencyLabels[currency]}`}</span><strong title={allUnvalued ? undefined : money(summary.totals[currency] ?? 0n, currency)}>{allUnvalued ? '待填写估值' : overview(summary.totals[currency] ?? 0n, currency)}</strong></article>)
          : ratesLoading ? <article aria-busy="true" aria-label="正在换算估值"><span>正在换算估值…</span><span className="inventory-skeleton inventory-skeleton-amount" aria-hidden="true" /></article>
            : <article><span>合计暂不可换算</span><strong>—</strong></article>}
      </div>
      {(inherited > 0 || unvalued > 0) && <p className="inventory-note inventory-attention" role="status">
        {inherited > 0 && `${inherited} 项沿用往期余额，待核对`}{inherited > 0 && unvalued > 0 && ' · '}{unvalued > 0 && `${unvalued} 项未估值，未计入合计`}
      </p>}
      <InventoryTrend api={api} ledgerId={ledgerId} month={month} grant={grant.token} refresh={refresh}
        personId={personId ?? data.currentPersonId} assetClasses={assetFilters} displayCurrency={displayCurrency}
        originalCurrency={filters.historyCurrency} disabled={busy} onCurrency={(historyCurrency) => updateFilters({ historyCurrency })}
        onMonth={onMonthChange} onLocked={onLocked} options={trendOptions} onOptionsChange={onTrendOptionsChange}
        currentRates={rates} currentRatesLoading={ratesLoading} />
      <div className="inventory-summary-toolbar" role="group" aria-label="统计表设置">
        <p className="inventory-sort-note">{canReport && displayCurrency !== 'ORIGINAL'
          ? `统计按折合${currencyLabels[displayCurrency]}金额降序；明细在类别内按渠道合计、条目金额降序，未估值排最后。`
          : `${canReport ? '原币模式' : '汇率尚不可用，明细暂用原币'}：按人民币 → 港元 → 美元顺序分币种降序，未估值排最后，不直接比较不同币种。`}</p>
        <label>统计口径<select value={grouping} disabled={busy} onChange={(event) => {
          const next = ['PERSON', 'CHANNEL', 'ASSET_CLASS'].find((value) => value === event.target.value)
          if (next === 'PERSON' || next === 'CHANNEL' || next === 'ASSET_CLASS') updateFilters({ grouping: next })
        }}><option value="CHANNEL">按渠道</option><option value="PERSON">按成员</option><option value="ASSET_CLASS">按类别</option></select></label>
      </div>
      {grouping === 'CHANNEL' && <p className="inventory-note">环比差额 = 本月估值 − 上月估值；沿用当前成员和资产筛选，折合金额按各月参考汇率计算。暂无可比盘点或估值不完整时显示 —。</p>}
      {grouping === 'CHANNEL' && !comparisonError && (comparisonReason || (previousNeedsRates && !previousRates && !previousRatesError)) &&
        <p className="inventory-note" role="status">{comparisonReason || '正在读取上月参考汇率…'}</p>}
      {grouping === 'CHANNEL' && (comparisonError || previousRatesError) && <p className="field-error" role="alert">
        {comparisonError ? `上月盘点读取失败：${comparisonError}` : `上月参考汇率读取失败：${previousRatesError}`}
        <button className="small-button" disabled={busy} onClick={() => setComparisonRetry((value) => value + 1)}>重试环比</button>
      </p>}
      {groups && groups.length > 0 && <div className="inventory-table-scroll"><table className="inventory-summary-table"><thead><tr><th scope="col">{grouping === 'PERSON' ? '成员' : grouping === 'CHANNEL' ? '渠道类型／渠道' : '资产类别'}</th>{columns.map((currency, index) => <th scope="col" aria-sort={index === 0 ? 'descending' : undefined} key={currency}>{currencyLabels[currency]}{index === 0 && ' ↓'}</th>)}<th scope="col">条目</th>{grouping === 'CHANNEL' && columns.map((currency) => <th scope="col" key={`difference-${currency}`}>{currencyLabels[currency]}环比差额</th>)}</tr></thead>
      {channelTypes ? channelTypes.map((group) => <InventoryChannelSummaryGroup key={group.key} group={group} columns={columns} disabled={busy} onSelect={jumpToChannel}
        differences={channelDifferences} comparisonReason={comparisonReason} />)
        : <tbody>{groups.map((group) => {
        const assetClass = grouping === 'ASSET_CLASS' ? INVENTORY_ASSET_CLASSES.find((value) => value === group.key) : undefined
        return <tr key={group.key} data-group-key={group.key}><th scope="row">{assetClass
          ? <InventoryAssetTag assetClass={assetClass} /> : memberBadge(group.key)}</th><InventorySummaryCells group={group} columns={columns} /></tr>
      })}</tbody>}</table></div>}
      {navigationError && <p className="field-error" role="alert">{navigationError}</p>}
      <div className="inventory-detail-heading"><strong>资产明细</strong><span>按类别分区 · 按渠道归组 · 金额从高到低</span></div>
      <div className={`inventory-detail-layout${navigationItems.length > 1 ? ' with-navigation' : ''}`} ref={detailRegion}>
      <div className="inventory-asset-sections">{sections.map((section) =>
        <section className="inventory-class-section" data-asset-class={section.assetClass} key={section.assetClass} aria-label={`${assetClassLabels[section.assetClass]}资产明细`}>
          <header className="inventory-class-heading">
            <div><h3><InventoryAssetTag assetClass={section.assetClass} /></h3><p>{section.summary.count} 项资产 · {section.channels.length} 个渠道{section.summary.unvalued ? ` · ${section.summary.unvalued} 项未估值` : ''}</p></div>
            {canReport ? <InventoryGroupAmounts group={section.summary} display={displayCurrency} />
              : <span className="inventory-total-status" role="status">{ratesLoading ? '合计换算中…' : '合计待汇率'}</span>}
          </header>
          <div className="inventory-channel-list">{section.channels.map((channel) =>
            <section className="inventory-channel-section" key={channel.summary.key} data-channel-key={channel.summary.key} tabIndex={-1}
              data-jump-highlight={channel.entries.some((entry) => entry.id === jumpHighlight?.entryId) || undefined}
              aria-label={`${assetClassLabels[section.assetClass]} · ${channel.summary.label}明细`}>
              <header className="inventory-channel-heading">
                <div><h4>{channel.summary.label}</h4><p>{channel.summary.count} 项资产 · {new Set(channel.entries.map((entry) => entry.personId)).size} 位成员</p></div>
              </header>
              <div className="inventory-entry-list">{channel.entries.map((entry) => {
                const cashflows = entry.insurance ? insuranceCashflows(entry.insurance, month) : null
                return <article className="inventory-entry" key={entry.id} data-entry-id={entry.id}
                  data-active={entry.id === selectedDetailId} tabIndex={-1}>
                  <div className="inventory-entry-heading"><div><h5>{entry.name}</h5></div><InventoryAssetTag assetClass={entry.assetClass} /></div>
                  <div className="inventory-entry-member">{memberBadge(entry.personId, true)}</div>
                  <div className="inventory-entry-value"><span>{entry.lendingDirection ? `拆借 · ${lendingDirectionLabels[entry.lendingDirection]}` : entry.channelType === 'INSURANCE' ? '现金价值／估值' : '余额／估值'} · {entry.currency}</span><strong>{entry.balance === null ? '尚未填写' : money(inventoryBalanceMinor(entry.balance, entry.lendingDirection), entry.currency)}</strong></div>
                  {displayCurrency !== 'ORIGINAL' && entry.balance !== null && entry.currency !== displayCurrency && canReport &&
                    <p className="inventory-note">折合{currencyLabels[displayCurrency]}：{money(convertInventoryMinor(inventoryBalanceMinor(entry.balance, entry.lendingDirection), entry.currency, displayCurrency, rates), displayCurrency)}</p>}
                  <p className={entry.carried ? 'inventory-carried-note' : 'inventory-note'}>{entry.carried
                    ? `上月结转 · 最近确认 ${entry.sourceMonth} · 待本月确认`
                    : (() => {
                        const updatedDate = formatInventoryUpdatedDate(entry.updatedAt)
                        return updatedDate ? `已保存本月盘点 · 更新于 ${updatedDate}` : '已保存本月盘点'
                      })()}</p>
                  <InventoryEntryNote note={entry.note} />
                  {entry.position && <StockQuoteDetails quote={entry.position.quote} shares={entry.position.shares} />}
                  {cashflows && <div className="inventory-insurance-summary"><strong>分红险计划（非实际到账／非保证收益）</strong><span>截至本月计划保费：{money(cashflows.plannedPremiumTotal, entry.currency)}</span><span>截至本月预计收益：{money(cashflows.projectedBenefitTotal, entry.currency)}</span>{cashflows.premiumDueThisMonth > 0n && <span>本月计划保费：{money(cashflows.premiumDueThisMonth, entry.currency)}</span>}{cashflows.benefitPlannedThisMonth > 0n && <span>本月预计收益：{money(cashflows.benefitPlannedThisMonth, entry.currency)}</span>}</div>}
                  {!presenting && (role === 'OWNER' || role === 'EDITOR') && <div className="inventory-row-actions">
                    {entry.carried && <button className="small-button" disabled={!editable} onClick={() => void confirmEntry(entry).catch(reportError)}>确认沿用上月值</button>}
                    {entry.position && <button className="small-button" disabled={!editable} onClick={() => void saveEntry(entry.id, entry.revision, entryDraft(entry)).catch(reportError)}>更新本月行情估值</button>}
                    <button className="secondary inventory-edit-action" disabled={!editable} onClick={() => setEditor({ id: entry.id, entry, scope: draftScope })}>编辑</button>
                  </div>}
                </article>
              })}</div>
            </section>
          )}</div>
        </section>
      )}</div>
      {navigationItems.length > 1 && <InventoryDetailNavigation entries={navigationItems} region={detailRegion}
        activeId={selectedDetailId} onActiveChange={setActiveDetailId} onSelectChannel={jumpToChannel}
        displayCurrency={displayCurrency} totalsState={totalsState} disabled={busy} />}
      </div>
      {!entries.length && <div className="empty-state"><h3>此范围尚无盘点记录</h3><p>可切换成员查看，或新增账户／产品开始盘点。</p></div>}
      {!presenting && editor && editor.scope === draftScope && <InventoryEntryEditor
        key={`${editor.id}:${draftScope}`}
        entry={editor.entry}
        people={people}
        bankNames={bankNames}
        defaultPersonId={personId && people.some((person) => person.id === personId && person.active) ? personId : data.currentPersonId}
        month={month}
        onClose={() => setEditor(null)}
        onSave={(draft) => saveEntry(editor.id, editor.entry?.revision ?? 0, draft)}
        onQuote={quoteStock}
        onRemove={editor.entry ? requestEditorRemoval : undefined}
        removeDisabled={!editable}
        suspended={removing?.scope === draftScope}
      />}
      {peopleOpen === draftScope && owner && <InventoryPeopleDialog people={people} onClose={() => setPeopleOpen(null)} onCreate={createPerson} onUpdate={updatePerson} />}
      {!presenting && removing?.scope === draftScope && <ConfirmActionDialog
        title={`从 ${month} 移除「${removing.entry.name}」？`}
        description="以前月份保留；本月及之后未另行保存的月份不再继承这项资产，不影响日常交易。"
        confirmLabel="确认移除" busy={busy} confirmDisabled={!editable} error={removing.error}
        onCancel={() => setRemoving(null)} onConfirm={() => void removeEntry()} />}
    </div>}
  </div>
}
