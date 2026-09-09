import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { BookkeeperApi } from '../api'
import { presentationValue, usePresentationMode } from '../presentationMode'
import { currencyLabels } from './calculations'
import { inventoryErrorMessage, isAbortError, isInventoryLockError } from './errors'
import { assetTrendCoordinate, assetTrendPoints, historyRateMonths } from './history'
import type { AssetTrendPoint } from './history'
import { formatInventoryMoney, formatInventoryOverview } from './money'
import { INVENTORY_CURRENCIES } from './types'
import type { InventoryAssetClass, InventoryCurrency, InventoryDisplayCurrency, InventoryFxRates, InventoryHistory } from './types'

export function InventoryTrendPlot({ points, currency, selectedMonth, disabled, onMonth }: {
  points: AssetTrendPoint[]
  currency: InventoryCurrency
  selectedMonth: string
  disabled: boolean
  onMonth: (month: string) => void
}) {
  const { enabled: presenting } = usePresentationMode()
  const scroll = useRef<HTMLDivElement>(null)
  const maximum = points.reduce((max, point) => point.value !== null && point.value > max ? point.value : max, 0n) || 100n
  const width = Math.max(640, points.length * 74)
  const x = (index: number) => 37 + index * 74
  const y = (value: bigint) => assetTrendCoordinate(value, maximum, 22, 144)
  const money = (value: bigint) => presentationValue(formatInventoryMoney(value, currency), presenting)
  const axisMoney = (value: bigint) => presentationValue(formatInventoryOverview(value, currency), presenting)
  const pointLabel = (point: AssetTrendPoint) => `${point.month}，${point.value === null
    ? point.needsRate ? '缺少参考汇率' : point.hasData ? '尚未估值' : '暂无盘点'
    : money(point.value)}，${point.carried ? `${point.carried} 项待确认` : `${point.confirmed} 项已确认`}${point.unvalued ? `，${point.unvalued} 项未估值` : ''}`
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollLeft = scroll.current.scrollWidth
  }, [selectedMonth])
  return <div className="inventory-trend-plot">
    <svg className="inventory-trend-axis" viewBox="0 0 92 188" width="92" height="188" aria-hidden="true">
      {[maximum, maximum / 2n, 0n].map((tick, index) => <text key={index} x="88" y={y(tick) + 4} textAnchor="end">{axisMoney(tick)}</text>)}
    </svg>
    <div className="inventory-trend-scroll" ref={scroll}>
      <svg width={width} height="188" viewBox={`0 0 ${width} 188`} role="group" aria-label="月度资产快照趋势，点击月份查看盘点">
        {[maximum, maximum / 2n, 0n].map((tick, index) => <line key={index} className="trend-grid-line" x1="0" x2={width} y1={y(tick)} y2={y(tick)} />)}
        {points.map((point, index) => {
          const previous = points[index - 1]
          return previous?.value !== null && previous?.value !== undefined && point.value !== null
            ? <line key={point.month} className={`inventory-trend-line${point.carried || previous.carried ? ' pending' : ''}`}
              x1={x(index - 1)} y1={y(previous.value)} x2={x(index)} y2={y(point.value)} />
            : null
        })}
        {points.map((point, index) => <g key={point.month} className="inventory-trend-month" data-trend-month={point.month}
          role="button" tabIndex={disabled ? -1 : 0} aria-disabled={disabled} aria-current={point.month === selectedMonth ? 'date' : undefined}
          aria-label={pointLabel(point)} onClick={() => { if (!disabled) onMonth(point.month) }} onKeyDown={(event) => {
            if (!disabled && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onMonth(point.month) }
          }}>
          <title>{pointLabel(point)}</title>
          <rect x={x(index) - 32} y="3" width="64" height="182" fill="transparent" />
          {point.value === null
            ? <text className="inventory-trend-gap" x={x(index)} y="137" textAnchor="middle">—</text>
            : <circle className={`inventory-trend-dot${point.carried ? ' pending' : ''}`} cx={x(index)} cy={y(point.value)} r="5" />}
          <text className="inventory-trend-month-label" x={x(index)} y="168" textAnchor="middle">{point.month.slice(5)} 月</text>
          <text className="inventory-trend-year-label" x={x(index)} y="183" textAnchor="middle">{point.month.slice(0, 4)}</text>
        </g>)}
      </svg>
    </div>
  </div>
}

export function InventoryTrend({
  api, ledgerId, month, grant, refresh, personId, assetClasses, displayCurrency, originalCurrency,
  disabled, onCurrency, onMonth, onLocked,
}: {
  api: BookkeeperApi
  ledgerId: string
  month: string
  grant: string
  refresh: number
  personId: string
  assetClasses: InventoryAssetClass[]
  displayCurrency: InventoryDisplayCurrency
  originalCurrency: InventoryCurrency
  disabled: boolean
  onCurrency: (currency: InventoryCurrency) => void
  onMonth: (month: string) => void
  onLocked: () => void
}) {
  const [retry, setRetry] = useState(0)
  const currentGrant = useRef(grant)
  useLayoutEffect(() => { currentGrant.current = grant }, [grant])
  const scope = useMemo(() => ({ api, ledgerId, month, grant, refresh, retry }), [api, ledgerId, month, grant, refresh, retry])
  const [result, setResult] = useState<{ scope: typeof scope; history: InventoryHistory | null; error: string } | null>(null)
  const [rateRetry, setRateRetry] = useState(0)
  const currency = displayCurrency === 'ORIGINAL' ? originalCurrency : displayCurrency
  const selection = useMemo(() => ({ personId, assetClasses, currency, original: displayCurrency === 'ORIGINAL' }),
    [personId, assetClasses, currency, displayCurrency])
  const history = result?.scope === scope ? result.history : null
  const error = result?.scope === scope ? result.error : ''
  const needed = useMemo(() => history ? historyRateMonths(history, selection) : [], [history, selection])
  const rateScope = useMemo(() => ({ scope, needed, rateRetry }), [scope, needed, rateRetry])
  const [rateResult, setRateResult] = useState<{
    scope: typeof rateScope; rates: Map<string, InventoryFxRates>; errors: Map<string, string>
  } | null>(null)
  const rates = useMemo(() => rateResult?.scope === rateScope ? rateResult.rates : new Map<string, InventoryFxRates>(), [rateResult, rateScope])
  const rateErrors = rateResult?.scope === rateScope ? rateResult.errors : new Map<string, string>()
  const points = useMemo(() => history ? assetTrendPoints(history, selection, rates) : [], [history, selection, rates])

  useEffect(() => {
    const controller = new AbortController()
    api.getInventoryHistory(ledgerId, month, grant, controller.signal).then((history) => {
      if (!controller.signal.aborted && currentGrant.current === grant) setResult({ scope, history, error: '' })
    }).catch((reason: unknown) => {
      if (controller.signal.aborted || currentGrant.current !== grant || isAbortError(reason)) return
      if (isInventoryLockError(reason)) onLocked()
      else setResult({ scope, history: null, error: inventoryErrorMessage(reason) })
    })
    return () => controller.abort()
  }, [scope, api, ledgerId, month, grant, onLocked])

  useEffect(() => {
    if (!needed.length) return
    const controller = new AbortController()
    let index = 0
    const worker = async () => {
      while (index < needed.length && !controller.signal.aborted) {
        const period = needed[index++]
        try {
          const quote = await api.getInventoryRates(ledgerId, period, grant, controller.signal)
          if (controller.signal.aborted || currentGrant.current !== grant) return
          setRateResult((current) => {
            const rates = new Map(current?.scope === rateScope ? current.rates : [])
            const errors = new Map(current?.scope === rateScope ? current.errors : [])
            rates.set(period, quote)
            return { scope: rateScope, rates, errors }
          })
        } catch (reason) {
          if (controller.signal.aborted || currentGrant.current !== grant || isAbortError(reason)) return
          if (isInventoryLockError(reason)) { onLocked(); controller.abort(); return }
          setRateResult((current) => {
            const rates = new Map(current?.scope === rateScope ? current.rates : [])
            const errors = new Map(current?.scope === rateScope ? current.errors : [])
            errors.set(period, inventoryErrorMessage(reason))
            return { scope: rateScope, rates, errors }
          })
        }
      }
    }
    void Promise.all(Array.from({ length: Math.min(3, needed.length) }, worker))
    return () => controller.abort()
  }, [rateScope, needed, api, ledgerId, grant, onLocked])

  return <section className="inventory-trend-section">
    <div className="inventory-trend-heading">
      <div><h3>月度资产趋势</h3><p>近 12 个月 · {currencyLabels[currency]} · 点击月份查看或补充盘点</p></div>
      {displayCurrency === 'ORIGINAL' && <label>趋势币种<select value={originalCurrency} onChange={(event) => {
        const next = INVENTORY_CURRENCIES.find((value) => value === event.target.value)
        if (next) onCurrency(next)
      }}>{INVENTORY_CURRENCIES.map((value) => <option value={value} key={value}>{currencyLabels[value]}</option>)}</select></label>}
    </div>
    {error ? <p className="field-error" role="alert">{error} <button className="small-button" onClick={() => setRetry((value) => value + 1)}>重试趋势</button></p>
      : !history ? <p className="inventory-note" role="status">正在读取月度快照…</p>
        : points.some((point) => point.hasData) ? <InventoryTrendPlot points={points} currency={currency} selectedMonth={month} disabled={disabled} onMonth={onMonth} />
          : <p className="inventory-note">此范围尚无资产盘点历史，保存首笔盘点后会形成趋势。</p>}
    <div className="inventory-trend-legend"><span className="confirmed">已确认快照</span><span className="pending">结转待确认</span><span>缺少估值或汇率时留空，不当作零</span></div>
    <p className="inventory-note">月初自动沿用上月记录，未确认的月份以虚线标记；确认沿用或更新后形成该月快照。历史股价不随新行情改写。
      {displayCurrency !== 'ORIGINAL' && ' 折合值使用各月参考汇率，本月使用最新公布汇率，并保持逐项换算精度。'}</p>
    {needed.some((period) => !rates.has(period) && !rateErrors.has(period)) && <p className="inventory-note" role="status">正在读取各月参考汇率…</p>}
    {rateErrors.size > 0 && <p className="field-error" role="alert">部分月份缺少参考汇率，对应点暂不显示换算金额。<button className="small-button" onClick={() => setRateRetry((value) => value + 1)}>重试历史汇率</button></p>}
  </section>
}
