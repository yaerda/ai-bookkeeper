import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { BookkeeperApi } from '../api'
import { presentationValue, usePresentationMode } from '../presentationMode'
import { DialogBackdrop } from '../DialogBackdrop'
import {
  assetClassLabels, currencyLabels, insuranceCashflows, inventoryGroups, isInventoryMonth,
} from './calculations'
import { inventoryErrorMessage, isAbortError, isInventoryLockError } from './errors'
import { InventoryEntryEditor } from './InventoryEntryEditor'
import { InventoryPeopleDialog } from './InventoryPeopleDialog'
import { InventoryAssetTag, InventoryGroupAmounts, InventoryMemberBadge } from './InventoryLabels'
import { StockQuoteDetails } from './StockQuoteDetails'
import { InventoryTrend } from './InventoryTrend'
import { InventoryDetailNavigation } from './InventoryDetailNavigation'
import { convertInventoryMinor, formatInventoryMoney, formatInventoryOverview, inventoryMinorUnits } from './money'
import {
  adjacentInventoryMonth, currentInventoryMonth, inventoryAssetSections, inventoryMemberTones, sortInventoryGroups,
} from './presentation'
import { INVENTORY_ASSET_CLASSES, INVENTORY_CURRENCIES } from './types'
import type {
  InventoryDisplayCurrency, InventoryEntry, InventoryEntryDraft, InventoryFxRates,
  InventoryGrant, InventoryGrouping, InventoryPerson, InventorySnapshot, StockMarket, InventoryCurrency, InventoryAssetClass,
} from './types'

function entryDraft(entry: InventoryEntry): InventoryEntryDraft {
  return {
    personId: entry.personId, name: entry.name, channelType: entry.channelType,
    channelName: entry.channelName, assetClass: entry.assetClass, currency: entry.currency,
    balance: entry.balance, insurance: entry.insurance, position: entry.position,
  }
}

interface MonthlyInventoryProps {
  api: BookkeeperApi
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

interface InventoryFilters {
  selectedPerson: string
  assetFilters: InventoryAssetClass[]
  displayCurrency: InventoryDisplayCurrency
  grouping: InventoryGrouping
  historyCurrency: InventoryCurrency
}

export function MonthlyInventory(props: MonthlyInventoryProps) {
  const [filters, setFilters] = useState<InventoryFilters>({
    selectedPerson: 'CURRENT', assetFilters: [...INVENTORY_ASSET_CLASSES], displayCurrency: 'CNY', grouping: 'CHANNEL', historyCurrency: 'CNY',
  })
  const updateFilters = useCallback((next: Partial<InventoryFilters>) => setFilters((current) => ({ ...current, ...next })), [])
  return <InventoryWorkspace key={props.month} {...props} filters={filters} updateFilters={updateFilters} />
}

function InventoryWorkspace({
  api, ledgerId, month, onMonthChange, grant, sessionKey, expiresAt, monotonicExpiresAt, currentDisplayName, role, onLocked,
  filters, updateFilters,
}: MonthlyInventoryProps & { filters: InventoryFilters; updateFilters: (next: Partial<InventoryFilters>) => void }) {
  const { enabled: presenting, cycle: presentationCycle } = usePresentationMode()
  const money = (value: bigint | string, currency: typeof INVENTORY_CURRENCIES[number]) =>
    presentationValue(formatInventoryMoney(value, currency), presenting)
  const overview = (value: bigint | string, currency: typeof INVENTORY_CURRENCIES[number]) =>
    presentationValue(formatInventoryOverview(value, currency), presenting)
  const [snapshot, setSnapshot] = useState<InventorySnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [monthError, setMonthError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const { selectedPerson, assetFilters, displayCurrency, grouping } = filters
  const [rateResult, setRateResult] = useState<{ key: string; rates: InventoryFxRates | null; error: string } | null>(null)
  const [ratesRefresh, setRatesRefresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [editor, setEditor] = useState<{ id: string; entry?: InventoryEntry; scope: string } | null>(null)
  const [removing, setRemoving] = useState<{ entry: InventoryEntry; scope: string } | null>(null)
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
  const needsRates = displayCurrency !== 'ORIGINAL' &&
    entries.some((entry) => entry.balance !== null && inventoryMinorUnits(entry.balance) !== 0n && entry.currency !== displayCurrency)
  const rateKey = needsRates ? `${contextKey}:${ratesRefresh}` : null
  const rates = rateKey !== null && rateResult?.key === rateKey ? rateResult.rates : null
  const ratesError = rateKey !== null && rateResult?.key === rateKey ? rateResult.error : ''
  const ratesLoading = rateKey !== null && rateResult?.key !== rateKey
  const canReport = !needsRates || rates !== null
  const groups = useMemo(() => canReport ? sortInventoryGroups(inventoryGroups(entries, people, grouping, displayCurrency, rates), displayCurrency) : null,
    [canReport, entries, people, grouping, displayCurrency, rates])
  const detailCurrency = canReport ? displayCurrency : 'ORIGINAL'
  const sections = useMemo(() => inventoryAssetSections(entries, people, detailCurrency, rates),
    [entries, people, detailCurrency, rates])
  const navigationItems = useMemo(() => sections.flatMap((section) => section.channels.flatMap((channel) =>
    channel.entries.map((entry) => ({
      id: entry.id, name: entry.name, channelName: entry.channelName, assetClass: entry.assetClass,
      personName: peopleById.get(entry.personId)?.name ?? '历史成员',
    }))
  )), [sections, peopleById])
  const totals = useMemo(() => {
    const result = new Map<typeof INVENTORY_CURRENCIES[number], bigint>()
    for (const group of groups ?? []) {
      for (const currency of INVENTORY_CURRENCIES) {
        if (group.totals[currency] !== undefined) result.set(currency, (result.get(currency) ?? 0n) + group.totals[currency])
      }
    }
    return result
  }, [groups])
  const editable = !presenting && !loading && !busy && (role === 'OWNER' || role === 'EDITOR') &&
    (data?.role === 'OWNER' || data?.role === 'EDITOR')
  const owner = !presenting && role === 'OWNER' && data?.role === 'OWNER'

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

  const previousMonth = adjacentInventoryMonth(month, -1)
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
  const memberBadge = (id: string) => {
    const person = peopleById.get(id)
    return person
      ? <InventoryMemberBadge person={person} current={id === data?.currentPersonId} tone={memberTones.get(id) ?? 0} />
      : <span className="field-error" role="alert">成员信息暂不可用</span>
  }

  return <div className="inventory-workspace" data-testid="inventory-workspace">
    <div className="inventory-toolbar">
      <div><strong>{month} 月度盘点</strong><p className="inventory-note">余额按月独立保存；切换月份、成员或币种不会延长展示时间。</p></div>
      <div className="inventory-toolbar-actions">
        <span className="inventory-timer" role="timer">{Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')} 后遮蔽</span>
        <button className="small-button" disabled={loading || busy} onClick={() => { reload(); setRatesRefresh((value) => value + 1) }}>刷新</button>
        {owner && <button className="secondary" disabled={loading || busy} onClick={() => setPeopleOpen(draftScope)}>盘点成员</button>}
        {(role === 'OWNER' || role === 'EDITOR') && <button className="primary" disabled={!editable} onClick={() => setEditor({ id: crypto.randomUUID(), scope: draftScope })}>＋ 新增资产</button>}
      </div>
    </div>
    <div className="inventory-month-controls" role="group" aria-label="盘点月份切换">
      <label>盘点月份<input type="month" aria-label="盘点月份" value={month} min="1900-01" max="2200-12" required disabled={busy} onChange={(event) => changeMonth(event.target.value)} /></label>
      <button className="month-step" aria-label="上一个盘点月" disabled={busy || previousMonth === null} onClick={() => { if (previousMonth) changeMonth(previousMonth) }}>‹</button>
      <button className="month-step" aria-label="下一个盘点月" disabled={busy || nextMonth === null} onClick={() => { if (nextMonth) changeMonth(nextMonth) }}>›</button>
      <button className="small-button inventory-month-today" disabled={busy || month === currentMonth} onClick={() => changeMonth(currentMonth)}>回到本月</button>
    </div>
    <p className="inventory-note">默认当前月，可单独选择其他月份；新增和编辑保存到所选盘点月，不改变上方收支月份。切换月份会清空未保存的编辑。</p>
    {monthError && <p className="field-error" role="alert">{monthError}</p>}
    {error && <div className="field-error" role="alert">{error} <button className="small-button" onClick={reload}>重试</button></div>}
    {loading && <p className="inventory-note" role="status">正在读取受保护的盘点资料…</p>}
    {data && <>
      <div className="inventory-filters">
        <label>成员<select value={selectedPerson} disabled={busy} onChange={(event) => updateFilters({ selectedPerson: event.target.value })}>
          <option value="CURRENT">当前用户 · {currentDisplayName}</option><option value="ALL">全部成员／家庭合计</option>
          {people.filter((person) => person.id !== data.currentPersonId).map((person) => <option value={person.id} key={person.id}>{person.name}{person.kind === 'PROFILE' ? ' · 盘点专用' : ''}{person.active ? '' : ' · 历史成员'}</option>)}
        </select></label>
        <fieldset className="inventory-asset-filter-group">
          <legend>资产类别（可多选）</legend>
          <div>{INVENTORY_ASSET_CLASSES.map((value) => <label className="inventory-asset-choice" data-asset-class={value} data-checked={assetFilters.includes(value)} key={value}>
            <input type="checkbox" value={value} checked={assetFilters.includes(value)} disabled={busy} onChange={(event) => {
              const selected = new Set(assetFilters)
              if (event.target.checked) selected.add(value)
              else selected.delete(value)
              updateFilters({ assetFilters: INVENTORY_ASSET_CLASSES.filter((item) => selected.has(item)) })
            }} />
            <span>{assetClassLabels[value]}</span>
          </label>)}</div>
          {assetFilters.length !== INVENTORY_ASSET_CLASSES.length && <button className="inventory-select-all" disabled={busy} onClick={() => updateFilters({ assetFilters: [...INVENTORY_ASSET_CLASSES] })}>全选类别</button>}
        </fieldset>
        <label>金额显示<select value={displayCurrency} disabled={busy} onChange={(event) => {
          const value = event.target.value
          if (value === 'ORIGINAL') updateFilters({ displayCurrency: value })
          else {
            const currency = INVENTORY_CURRENCIES.find((item) => item === value)
            if (currency) updateFilters({ displayCurrency: currency })
          }
        }}><option value="ORIGINAL">按原币分别显示</option>{INVENTORY_CURRENCIES.map((value) => <option key={value} value={value}>统一换算为{currencyLabels[value]}</option>)}</select></label>
        <label>统计口径<select value={grouping} disabled={busy} onChange={(event) => {
          const next = ['PERSON', 'CHANNEL', 'ASSET_CLASS'].find((value) => value === event.target.value)
          if (next === 'PERSON' || next === 'CHANNEL' || next === 'ASSET_CLASS') updateFilters({ grouping: next })
        }}><option value="CHANNEL">按渠道</option><option value="PERSON">按成员</option><option value="ASSET_CLASS">按存款／理财／投资</option></select></label>
      </div>
      {assetFilters.length === 0 && <p className="inventory-note" role="status">请至少勾选一个资产类别；当前不显示资产。</p>}
      {needsRates && <div className="inventory-rate-note">
        {ratesLoading ? '正在读取参考汇率…' : rates ? `${rates.source} · 汇率日期 ${rates.date} · 非实时成交价` : ratesError || '暂时无法换算'}
        {month > new Date().toISOString().slice(0, 7) && <span>未来月份仅使用最新已公布汇率，并非汇率预测。</span>}
        {ratesError && <span><button className="small-button" onClick={() => setRatesRefresh((value) => value + 1)}>重试汇率</button><button className="small-button" onClick={() => updateFilters({ displayCurrency: 'ORIGINAL' })}>改用原币</button></span>}
      </div>}
      <div className="inventory-totals">
        {canReport ? columns.map((currency) => <article key={currency}><span>已填估值合计 · {displayCurrency === 'ORIGINAL' ? currencyLabels[currency] : `折合${currencyLabels[currency]}`}</span><strong title={allUnvalued ? undefined : money(totals.get(currency) ?? 0n, currency)}>{allUnvalued ? '待填写估值' : overview(totals.get(currency) ?? 0n, currency)}</strong></article>)
          : <article><span>合计暂不可换算</span><strong>—</strong></article>}
      </div>
      <p className="inventory-note">概览单位：k = 千，w = 万；资产明细保留完整金额。</p>
      <p className="inventory-note">{entries.length} 项资产{inherited ? ` · ${inherited} 项继承往期余额，待本月核对` : ''}{unvalued ? ` · ${unvalued} 项尚未估值，未计入合计` : ''}。保险计划现金流不计作资产余额。</p>
      <InventoryTrend api={api} ledgerId={ledgerId} month={month} grant={grant.token} refresh={refresh}
        personId={personId ?? data.currentPersonId} assetClasses={assetFilters} displayCurrency={displayCurrency}
        originalCurrency={filters.historyCurrency} disabled={busy} onCurrency={(historyCurrency) => updateFilters({ historyCurrency })}
        onMonth={onMonthChange} onLocked={onLocked} />
      <p className="inventory-sort-note">{canReport && displayCurrency !== 'ORIGINAL'
        ? `统计按折合${currencyLabels[displayCurrency]}金额降序；明细在类别内按渠道合计、条目金额降序，未估值排最后。`
        : `${canReport ? '原币模式' : '汇率尚不可用，明细暂用原币'}：按人民币 → 港元 → 美元顺序分币种降序，未估值排最后，不直接比较不同币种。`}</p>
      {groups && groups.length > 0 && <div className="inventory-table-scroll"><table className="inventory-summary-table"><thead><tr><th scope="col">{grouping === 'PERSON' ? '成员' : grouping === 'CHANNEL' ? '渠道' : '资产类别'}</th>{columns.map((currency, index) => <th scope="col" aria-sort={index === 0 ? 'descending' : undefined} key={currency}>{currencyLabels[currency]}{index === 0 && ' ↓'}</th>)}<th scope="col">条目</th></tr></thead><tbody>{groups.map((group) => {
        const assetClass = grouping === 'ASSET_CLASS' ? INVENTORY_ASSET_CLASSES.find((value) => value === group.key) : undefined
        return <tr key={group.key} data-group-key={group.key}><th scope="row">{assetClass
          ? <InventoryAssetTag assetClass={assetClass} />
          : grouping === 'PERSON' ? memberBadge(group.key) : group.label}</th>{columns.map((currency) => <td key={currency} title={group.unvalued === group.count ? undefined : money(group.totals[currency] ?? 0n, currency)}>{group.unvalued === group.count ? '—' : overview(group.totals[currency] ?? 0n, currency)}</td>)}<td>{group.count}{group.unvalued ? `（${group.unvalued} 项未估值）` : ''}</td></tr>
      })}</tbody></table></div>}
      <div className="inventory-detail-heading"><strong>资产明细</strong><span>按类别分区 · 按渠道归组 · 金额从高到低</span></div>
      <div className={`inventory-detail-layout${navigationItems.length > 1 ? ' with-navigation' : ''}`} ref={detailRegion}>
      <div className="inventory-asset-sections">{sections.map((section) =>
        <section className="inventory-class-section" data-asset-class={section.assetClass} key={section.assetClass} aria-label={`${assetClassLabels[section.assetClass]}资产明细`}>
          <header className="inventory-class-heading">
            <div><h3><InventoryAssetTag assetClass={section.assetClass} /></h3><p>{section.summary.count} 项资产 · {section.channels.length} 个渠道{section.summary.unvalued ? ` · ${section.summary.unvalued} 项未估值` : ''}</p></div>
            <InventoryGroupAmounts group={section.summary} display={detailCurrency} />
          </header>
          <div className="inventory-channel-list">{section.channels.map((channel) =>
            <section className="inventory-channel-section" key={channel.summary.key} data-channel-key={channel.summary.key}>
              <header className="inventory-channel-heading">
                <div><h4>{channel.summary.label}</h4><p>{channel.summary.count} 项资产 · {new Set(channel.entries.map((entry) => entry.personId)).size} 位成员</p></div>
                <InventoryGroupAmounts group={channel.summary} display={detailCurrency} />
              </header>
              <div className="inventory-entry-list">{channel.entries.map((entry) => {
                const cashflows = entry.insurance ? insuranceCashflows(entry.insurance, month) : null
                return <article className="inventory-entry" key={entry.id} data-entry-id={entry.id} tabIndex={-1}>
                  <div className="inventory-entry-heading"><div><h5>{entry.name}</h5></div><InventoryAssetTag assetClass={entry.assetClass} /></div>
                  <div className="inventory-entry-member">{memberBadge(entry.personId)}</div>
                  <div className="inventory-entry-value"><span>{entry.channelType === 'INSURANCE' ? '现金价值／估值' : '余额／估值'} · {entry.currency}</span><strong>{entry.balance === null ? '尚未填写' : money(entry.balance, entry.currency)}</strong></div>
                  {displayCurrency !== 'ORIGINAL' && entry.balance !== null && entry.currency !== displayCurrency && canReport &&
                    <p className="inventory-note">折合{currencyLabels[displayCurrency]}：{money(convertInventoryMinor(inventoryMinorUnits(entry.balance), entry.currency, displayCurrency, rates), displayCurrency)}</p>}
                  <p className={entry.carried ? 'inventory-carried-note' : 'inventory-note'}>{entry.carried
                    ? `上月结转 · 最近确认 ${entry.sourceMonth} · 待本月确认`
                    : '已保存本月盘点'}</p>
                  {entry.position && <StockQuoteDetails quote={entry.position.quote} shares={entry.position.shares} />}
                  {cashflows && <div className="inventory-insurance-summary"><strong>分红险计划（非实际到账／非保证收益）</strong><span>截至本月计划保费：{money(cashflows.plannedPremiumTotal, entry.currency)}</span><span>截至本月预计收益：{money(cashflows.projectedBenefitTotal, entry.currency)}</span>{cashflows.premiumDueThisMonth > 0n && <span>本月计划保费：{money(cashflows.premiumDueThisMonth, entry.currency)}</span>}{cashflows.benefitPlannedThisMonth > 0n && <span>本月预计收益：{money(cashflows.benefitPlannedThisMonth, entry.currency)}</span>}</div>}
                  {!presenting && (role === 'OWNER' || role === 'EDITOR') && <div className="inventory-row-actions">
                    {entry.carried && <button className="small-button" disabled={!editable} onClick={() => void confirmEntry(entry).catch(reportError)}>确认沿用上月值</button>}
                    {entry.position && <button className="small-button" disabled={!editable} onClick={() => void saveEntry(entry.id, entry.revision, entryDraft(entry)).catch(reportError)}>更新本月行情估值</button>}
                    <button className="secondary" disabled={!editable} onClick={() => setEditor({ id: entry.id, entry, scope: draftScope })}>编辑</button>
                    <button className="danger-link" disabled={!editable} onClick={() => setRemoving({ entry, scope: draftScope })}>从本月移除</button>
                  </div>}
                </article>
              })}</div>
            </section>
          )}</div>
        </section>
      )}</div>
      {navigationItems.length > 1 && <InventoryDetailNavigation entries={navigationItems} region={detailRegion} />}
      </div>
      {!entries.length && <div className="empty-state"><h3>此范围尚无盘点记录</h3><p>可切换成员查看，或新增账户／产品开始盘点。</p></div>}
      {!presenting && editor && editor.scope === draftScope && <InventoryEntryEditor
        key={`${editor.id}:${draftScope}`}
        entry={editor.entry}
        people={people}
        defaultPersonId={personId && people.some((person) => person.id === personId && person.active) ? personId : data.currentPersonId}
        month={month}
        onClose={() => setEditor(null)}
        onSave={(draft) => saveEntry(editor.id, editor.entry?.revision ?? 0, draft)}
        onQuote={quoteStock}
      />}
      {peopleOpen === draftScope && owner && <InventoryPeopleDialog people={people} onClose={() => setPeopleOpen(null)} onCreate={createPerson} onUpdate={updatePerson} />}
      {!presenting && removing?.scope === draftScope && <DialogBackdrop onMouseDown={busy ? undefined : () => setRemoving(null)}>
        <section className="modal" role="alertdialog" aria-modal="true" aria-labelledby="inventory-remove-title" onMouseDown={(event) => event.stopPropagation()}>
          <h2 id="inventory-remove-title">从 {month} 移除「{removing.entry.name}」？</h2>
          <p className="inventory-note">以前月份保留；本月及之后未另行保存的月份不再继承这项资产，不影响日常交易。</p>
          <div className="modal-actions"><button className="secondary" disabled={busy} onClick={() => setRemoving(null)}>取消</button><button className="danger-button" disabled={busy} onClick={() => void mutate((signal) => api.removeInventoryEntry(ledgerId, month, removing.entry.id, removing.entry.revision, grant.token, signal)).then(() => setRemoving((current) => current?.scope === draftScope ? null : current)).catch(reportError)}>{busy ? '处理中…' : '确认移除'}</button></div>
        </section>
      </DialogBackdrop>}
    </>}
  </div>
}
