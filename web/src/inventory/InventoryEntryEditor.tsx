import { useEffect, useMemo, useState } from 'react'
import { DialogBackdrop } from '../DialogBackdrop'
import { assetClassLabels, channelLabels, channelSuggestions, currencyLabels, lendingDirectionLabels } from './calculations'
import { inventoryErrorMessage, isAbortError } from './errors'
import { formatInventoryMoney, inventoryMinorUnits, normalizeInventoryMoney } from './money'
import { parseInsurancePlan } from './validation'
import { INVENTORY_NOTE_MAX_LENGTH, normalizeInventoryNote } from './notes'
import { normalizeStockShares, normalizeStockSymbol, stockMarketInfo, stockPositionValue } from './stocks'
import { StockQuoteDetails } from './StockQuoteDetails'
import { INVENTORY_ASSET_CLASSES, INVENTORY_CHANNELS, INVENTORY_CURRENCIES, INVENTORY_LENDING_DIRECTIONS, STOCK_MARKETS } from './types'
import type { InsurancePlan, InventoryEntry, InventoryEntryDraft, InventoryPerson, StockMarket, StockQuote } from './types'

type PlanInputs = Record<keyof InsurancePlan, string>

function planInputs(plan: InsurancePlan | null | undefined, month: string): PlanInputs {
  return {
    premiumStartYear: String(plan?.premiumStartYear ?? Number(month.slice(0, 4))),
    premiumYears: plan?.premiumYears == null ? '' : String(plan.premiumYears),
    premiumMonth: String(plan?.premiumMonth ?? 1),
    annualPremium: plan?.annualPremium ?? '',
    benefitStartYear: plan?.benefitStartYear == null ? '' : String(plan.benefitStartYear),
    benefitYears: plan?.benefitYears == null ? '' : String(plan.benefitYears),
    benefitMonth: String(plan?.benefitMonth ?? 1),
    annualBenefit: plan?.annualBenefit ?? '',
  }
}

export function InventoryEntryEditor({
  entry,
  people,
  bankNames = [],
  defaultPersonId,
  month,
  onClose,
  onSave,
  onQuote,
  onRemove,
  removeDisabled = false,
  suspended = false,
}: {
  entry?: InventoryEntry
  people: InventoryPerson[]
  bankNames?: readonly string[]
  defaultPersonId: string
  month: string
  onClose: () => void
  onSave: (draft: InventoryEntryDraft) => Promise<void>
  onQuote: (market: StockMarket, symbol: string, signal: AbortSignal) => Promise<StockQuote>
  onRemove?: () => void
  removeDisabled?: boolean
  suspended?: boolean
}) {
  const [draft, setDraft] = useState<InventoryEntryDraft>(() => entry ? {
    personId: entry.personId, name: entry.name, note: entry.note, channelType: entry.channelType,
    channelName: entry.channelName, assetClass: entry.assetClass, lendingDirection: entry.lendingDirection,
    currency: entry.currency, balance: entry.balance, insurance: entry.insurance, position: entry.position,
  } : {
    personId: defaultPersonId, name: '', note: null, channelType: 'WECHAT', channelName: '微信钱包',
    assetClass: 'DEPOSIT', lendingDirection: null, currency: 'CNY', balance: null, insurance: null, position: null,
  })
  const [balance, setBalance] = useState(entry?.balance ?? '')
  const [hasPlan, setHasPlan] = useState(Boolean(entry?.insurance))
  const [plan, setPlan] = useState(() => planInputs(entry?.insurance, month))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [stockMode, setStockMode] = useState(Boolean(entry?.position))
  const [stockMarket, setStockMarket] = useState<StockMarket>(entry?.position?.market ?? 'CN_SH')
  const [stockSymbol, setStockSymbol] = useState(entry?.position?.symbol ?? '')
  const [shares, setShares] = useState(entry?.position?.shares ?? '')
  const [quoteRefresh, setQuoteRefresh] = useState(0)
  const [quoteResult, setQuoteResult] = useState<{ key: string; quote: StockQuote | null; error: string } | null>(null)
  const usingShares = draft.channelType === 'BROKER' && stockMode
  const stockInput = useMemo(() => {
    if (!usingShares) return { symbol: '', shares: '', error: '' }
    try {
      const symbol = normalizeStockSymbol(stockMarket, stockSymbol)
      return { symbol, shares: shares.trim() ? normalizeStockShares(shares) : '', error: '' }
    } catch (reason) {
      return { symbol: '', shares: '', error: reason instanceof Error ? reason.message : '请检查市场、代码和股数' }
    }
  }, [usingShares, stockMarket, stockSymbol, shares])
  const quoteKey = usingShares && stockInput.symbol ? `${month}:${stockMarket}:${stockInput.symbol}:${quoteRefresh}` : null
  const quote = quoteKey !== null && quoteResult?.key === quoteKey ? quoteResult.quote : null
  const quoteError = quoteKey !== null && quoteResult?.key === quoteKey ? quoteResult.error : ''
  const quoteLoading = quoteKey !== null && quoteResult?.key !== quoteKey
  const valuation = useMemo(() => {
    if (!usingShares || !quote || !stockInput.shares) return { amount: null, error: '' }
    try {
      return { amount: stockPositionValue(stockInput.shares, quote.unitPrice), error: '' }
    } catch (reason) {
      return { amount: null, error: reason instanceof Error ? reason.message : '股票估值无效' }
    }
  }, [usingShares, quote, stockInput.shares])

  useEffect(() => {
    if (!quoteKey) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      onQuote(stockMarket, stockInput.symbol, controller.signal).then((result) => {
        if (!controller.signal.aborted) setQuoteResult({ key: quoteKey, quote: result, error: '' })
      }).catch((reason: unknown) => {
        if (!controller.signal.aborted && !isAbortError(reason)) {
          setQuoteResult({ key: quoteKey, quote: null, error: inventoryErrorMessage(reason) })
        }
      })
    }, 350)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [onQuote, quoteKey, stockMarket, stockInput.symbol])

  const update = <K extends keyof InventoryEntryDraft>(key: K, value: InventoryEntryDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }))
  const updatePlan = (key: keyof PlanInputs, value: string) =>
    setPlan((current) => ({ ...current, [key]: value }))

  const save = async () => {
    if (saving) return
    setError('')
    setSaving(true)
    try {
      let insurance: InsurancePlan | null = null
      if (hasPlan) {
        const number = (value: string) => value.trim() ? Number(value) : null
        if (!plan.annualPremium.trim()) throw new Error('请填写年度保费')
        if (Boolean(plan.benefitStartYear.trim()) !== Boolean(plan.annualBenefit.trim())) {
          throw new Error('收益开始年份与年度预计收益需要一起填写')
        }
        for (const key of ['premiumStartYear', 'benefitStartYear'] as const) {
          const value = number(plan[key])
          if ((key === 'premiumStartYear' || value !== null) &&
            (value === null || !Number.isInteger(value) || value < 1900 || value > 2200)) {
            throw new Error('保险计划年份需在 1900 至 2200 之间')
          }
        }
        for (const key of ['premiumMonth', 'benefitMonth'] as const) {
          const value = number(plan[key])
          if (value === null || !Number.isInteger(value) || value < 1 || value > 12) throw new Error('计划月份需为 1 至 12')
        }
        for (const key of ['premiumYears', 'benefitYears'] as const) {
          const value = number(plan[key])
          if (value !== null && (!Number.isInteger(value) || value < 1 || value > 200)) throw new Error('持续年数需为 1 至 200，或留空')
        }
        if (inventoryMinorUnits(normalizeInventoryMoney(plan.annualPremium)) <= 0n) throw new Error('年度保费需大于零')
        if (number(plan.benefitStartYear) !== null &&
          Number(plan.benefitStartYear) < Number(plan.premiumStartYear)) throw new Error('收益开始年份不能早于缴费开始年份')
        insurance = parseInsurancePlan({
          premiumStartYear: number(plan.premiumStartYear),
          premiumYears: number(plan.premiumYears),
          premiumMonth: number(plan.premiumMonth),
          annualPremium: normalizeInventoryMoney(plan.annualPremium),
          benefitStartYear: number(plan.benefitStartYear),
          benefitYears: number(plan.benefitYears),
          benefitMonth: number(plan.benefitMonth),
          annualBenefit: plan.annualBenefit.trim() ? normalizeInventoryMoney(plan.annualBenefit) : null,
        })
      }
      if (usingShares && (!quote || !stockInput.shares || valuation.amount === null)) throw new Error('请先填写有效股数并取得对应月份的行情')
      const suggestedName = quote?.name && quote.name.length <= 100 ? quote.name : stockInput.symbol
      const name = (draft.name.trim() || (usingShares ? suggestedName : '')).replace(/\s+/g, ' ')
      if (!name || !draft.channelName.trim()) throw new Error('请填写账户／产品名称和渠道名称')
      if (name.length > 100) throw new Error('账户／产品名称最多 100 个字符')
      await onSave({
        ...draft,
        name,
        note: normalizeInventoryNote(draft.note),
        channelName: draft.channelName.trim().replace(/\s+/g, ' '),
        balance: usingShares ? null : balance.trim() ? normalizeInventoryMoney(balance) : null,
        insurance,
        position: usingShares ? { market: stockMarket, symbol: stockInput.symbol, shares: stockInput.shares } : null,
      })
    } catch (reason) {
      if (!isAbortError(reason)) setError(inventoryErrorMessage(reason))
    } finally {
      setSaving(false)
    }
  }

  return <DialogBackdrop className="modal-backdrop transaction-modal-backdrop" onMouseDown={saving || suspended ? undefined : onClose}>
    <section className="modal transaction-modal inventory-editor" role="dialog" aria-modal="true" aria-labelledby="inventory-entry-title"
      inert={suspended} aria-hidden={suspended || undefined} onMouseDown={(event) => event.stopPropagation()}>
      <header className="modal-header">
        <div><p className="eyebrow">{month} · 月度盘点</p><h2 id="inventory-entry-title">{entry ? '编辑盘点条目' : '新增资产'}</h2></div>
        <button className="icon-button" aria-label="关闭" disabled={saving} onClick={onClose}>×</button>
      </header>
      <div className="transaction-modal-content">
        <p className="inventory-note">这里只记录月度余额／估值，不会生成日常收支。隐私窗口到期后，未保存的内容将清空。</p>
        {entry?.carried && <p className="inventory-carried-note">当前值继承自 {entry.sourceMonth}。保存后才确认为本月盘点，不会改写以前月份。</p>}
        <div className="form-grid">
          <label>所属成员<select value={draft.personId} disabled={saving} onChange={(event) => update('personId', event.target.value)}>
            {people.filter((person) => person.active || person.id === draft.personId).map((person) =>
              <option key={person.id} value={person.id}>{person.name}{person.kind === 'PROFILE' ? ' · 盘点专用' : ''}{!person.active ? ' · 历史成员' : ''}</option>)}
          </select></label>
          <label>资产类别<select className="inventory-asset-select" data-asset-class={draft.assetClass} value={draft.assetClass} disabled={saving || draft.channelType === 'INSURANCE' || usingShares} onChange={(event) => {
            const next = INVENTORY_ASSET_CLASSES.find((value) => value === event.target.value)
            if (next) setDraft((current) => ({
              ...current, assetClass: next, lendingDirection: next === 'LENDING' ? current.lendingDirection ?? 'LENT' : null,
            }))
          }}>{INVENTORY_ASSET_CLASSES.map((value) => <option key={value} value={value}>{assetClassLabels[value]}</option>)}</select></label>
          {draft.assetClass === 'LENDING' && <label>拆借类型<select value={draft.lendingDirection ?? 'LENT'} disabled={saving} onChange={(event) => {
            const next = INVENTORY_LENDING_DIRECTIONS.find((value) => value === event.target.value)
            if (next) update('lendingDirection', next)
          }}>{INVENTORY_LENDING_DIRECTIONS.map((value) => <option key={value} value={value}>
            {lendingDirectionLabels[value]}{value === 'BORROWED' ? '（计为负数）' : '（计为正数）'}
          </option>)}</select></label>}
          <label>渠道类型<select value={draft.channelType} disabled={saving} onChange={(event) => {
            const next = INVENTORY_CHANNELS.find((value) => value === event.target.value)
            if (!next) return
            setDraft((current) => ({
              ...current, channelType: next, channelName: next === 'BANK' ? '' : channelSuggestions[next][0] || channelLabels[next],
              ...(next === 'INSURANCE' || next === 'BROKER' ? { assetClass: 'INVESTMENT', lendingDirection: null } : {}),
              ...(next === 'BROKER' ? { currency: stockMarketInfo[stockMarket].currency } : {}),
            }))
            setStockMode(next === 'BROKER')
            if (next !== 'INSURANCE') setHasPlan(false)
          }}>{INVENTORY_CHANNELS.map((value) => <option key={value} value={value}>{channelLabels[value]}</option>)}</select></label>
          <label>渠道／机构名称<input list="inventory-channel-options" maxLength={100} value={draft.channelName} disabled={saving}
            placeholder={draft.channelType === 'BANK' ? '选择已有银行或输入银行名称' : undefined} onChange={(event) => update('channelName', event.target.value)} />
            <datalist id="inventory-channel-options">{(draft.channelType === 'BANK' ? bankNames : channelSuggestions[draft.channelType]).map((name) => <option key={name} value={name} />)}</datalist>
          </label>
          <label>账户／产品名称{usingShares ? '（可留空使用证券名称）' : ''}<input autoFocus maxLength={100} placeholder="例如：工资卡、余额宝、ESPP、分红险保单" value={draft.name} disabled={saving} onChange={(event) => update('name', event.target.value)} /></label>
          <label>记账币种<select value={draft.currency} disabled={saving || usingShares} onChange={(event) => {
            const next = INVENTORY_CURRENCIES.find((value) => value === event.target.value)
            if (next) update('currency', next)
          }}>{INVENTORY_CURRENCIES.map((value) => <option key={value} value={value}>{currencyLabels[value]} · {value}</option>)}</select></label>
          {!usingShares && <label className="inventory-wide-field">{draft.assetClass === 'LENDING' ? '本月拆借金额' : draft.channelType === 'INSURANCE' ? '本月现金价值／估值' : '本月余额／估值'}（可暂不填）<input inputMode="decimal" maxLength={18} value={balance} disabled={saving} placeholder="留空表示尚未估值，不计为零" onChange={(event) => setBalance(event.target.value)} />
            {draft.assetClass === 'LENDING' && <small>金额填写正数；收储作为负数扣除，出借作为正数计入资产。留空仍表示未估值。</small>}
          </label>}
        </div>
        {draft.channelType === 'BROKER' && <section className="inventory-stock-editor">
          <label className="privacy-toggle"><input type="checkbox" checked={stockMode} disabled={saving} onChange={(event) => {
            setStockMode(event.target.checked)
            if (event.target.checked) setDraft((current) => ({ ...current, assetClass: 'INVESTMENT', lendingDirection: null, currency: stockMarketInfo[stockMarket].currency }))
          }} /><span><strong>优先按股票数量盘点</strong><small>填写市场、代码和股数，自动计算估值；券商现金或其他产品可取消此项，按金额记录。</small></span></label>
          {usingShares && <>
            <div className="form-grid">
              <label>股票市场<select value={stockMarket} disabled={saving} onChange={(event) => {
                const market = STOCK_MARKETS.find((value) => value === event.target.value)
                if (!market) { setError('请选择支持的股票市场'); return }
                setStockMarket(market)
                update('currency', stockMarketInfo[market].currency)
              }}>{STOCK_MARKETS.map((market) => <option key={market} value={market}>{stockMarketInfo[market].label}</option>)}</select></label>
              <label>股票代码<input maxLength={15} value={stockSymbol} disabled={saving} placeholder={stockMarketInfo[stockMarket].placeholder} autoCapitalize="characters" onChange={(event) => setStockSymbol(event.target.value)} /></label>
              <label className="inventory-wide-field">股数／份额<input inputMode="decimal" maxLength={24} value={shares} disabled={saving} placeholder="支持小数股，例如 12.3456" onChange={(event) => setShares(event.target.value)} /></label>
            </div>
            {stockInput.error && (stockSymbol.trim() || shares.trim()) && <p className="field-error">{stockInput.error}</p>}
            {quoteLoading && <p className="inventory-note" role="status">正在获取对应市场与月份的行情…</p>}
            {quoteError && <p className="field-error" role="alert">{quoteError} <button className="small-button" disabled={saving} onClick={() => setQuoteRefresh((value) => value + 1)}>重试行情</button></p>}
            {quote && <StockQuoteDetails quote={quote} shares={stockInput.shares || undefined} />}
            {valuation.amount !== null && <p className="inventory-stock-valuation">预计盘点估值：<strong>{formatInventoryMoney(valuation.amount, draft.currency)}</strong></p>}
            {valuation.error && <p className="field-error" role="alert">{valuation.error}</p>}
            <p className="inventory-note">历史月份使用该月未复权收盘参考价；当月使用最新可用行情，休市或延迟时以行情时间为准。保存时由服务端重新核算，不会改写其他月份。</p>
          </>}
        </section>}
        {!usingShares && <p className="inventory-note">录入值按所选币种保存；切换币种不会自动换算输入值。</p>}
        {draft.channelType === 'INSURANCE' && <>
          <label className="privacy-toggle"><input type="checkbox" checked={hasPlan} disabled={saving} onChange={(event) => {
            setHasPlan(event.target.checked)
            if (event.target.checked) update('assetClass', 'INVESTMENT')
          }} /><span><strong>记录分红险保费与预计收益计划</strong><small>计划随之后月份自动继承。预计分红不是保证收益，也不自动视为已到账。</small></span></label>
          {hasPlan && <fieldset className="inventory-insurance-plan" disabled={saving}>
            <h3>年度保费计划 · {draft.currency}</h3>
            <div className="form-grid">
              <label>开始缴费年份<input type="number" min={1900} max={2200} value={plan.premiumStartYear} onChange={(event) => updatePlan('premiumStartYear', event.target.value)} /></label>
              <label>每年保费<input inputMode="decimal" value={plan.annualPremium} onChange={(event) => updatePlan('annualPremium', event.target.value)} /></label>
              <label>缴费年数（留空表示持续）<input type="number" min={1} max={200} value={plan.premiumYears} onChange={(event) => updatePlan('premiumYears', event.target.value)} /></label>
              <label>每年缴费月份<input type="number" min={1} max={12} value={plan.premiumMonth} onChange={(event) => updatePlan('premiumMonth', event.target.value)} /></label>
            </div>
            <h3>预计年度收益计划 · {draft.currency}</h3>
            <div className="form-grid">
              <label>开始收益年份（可不填）<input type="number" min={1900} max={2200} value={plan.benefitStartYear} onChange={(event) => updatePlan('benefitStartYear', event.target.value)} /></label>
              <label>每年预计收益<input inputMode="decimal" value={plan.annualBenefit} onChange={(event) => updatePlan('annualBenefit', event.target.value)} /></label>
              <label>收益年数（留空表示持续）<input type="number" min={1} max={200} value={plan.benefitYears} onChange={(event) => updatePlan('benefitYears', event.target.value)} /></label>
              <label>每年预计收益月份<input type="number" min={1} max={12} value={plan.benefitMonth} onChange={(event) => updatePlan('benefitMonth', event.target.value)} /></label>
            </div>
            <p className="inventory-note">计划保费与收益单独展示，绝不以“保费减收益”代替保单资产价值；合计只使用填写的现金价值／估值。</p>
          </fieldset>}
        </>}
        <div className="form-grid inventory-note-field">
          <label className="inventory-wide-field">备注（选填）
            <textarea rows={3} maxLength={INVENTORY_NOTE_MAX_LENGTH} value={draft.note ?? ''} disabled={saving}
              placeholder="例如：资金用途、到期安排或本月说明" onChange={(event) => update('note', event.target.value)}
              aria-describedby="inventory-note-length" />
            <small id="inventory-note-length">{draft.note?.length ?? 0}/{INVENTORY_NOTE_MAX_LENGTH}</small>
          </label>
        </div>
        {error && <p className="field-error" role="alert">{error}</p>}
      </div>
      <footer className="modal-actions transaction-modal-actions">
        {entry && onRemove && <button type="button" className="danger-button inventory-remove-action"
          disabled={saving || removeDisabled} onClick={onRemove}>从本月移除</button>}
        <button className="secondary" disabled={saving} onClick={onClose}>取消</button>
        <button className="primary" disabled={saving || !draft.channelName.trim() || (usingShares ? !quote || valuation.amount === null : !draft.name.trim())} onClick={() => void save()}>{saving ? '保存中…' : '保存本月盘点'}</button>
      </footer>
    </section>
  </DialogBackdrop>
}
