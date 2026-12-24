import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { BookkeeperApi } from '../api'
import { presentationValue, usePresentationMode } from '../presentationMode'
import { channelLabels, currencyLabels } from './calculations'
import { inventoryErrorMessage, isAbortError, isInventoryLockError } from './errors'
import {
  assetTrendComparisonMonth, assetTrendCoordinate, assetTrendDifference, assetTrendPoints,
  assetTrendStacks, historyChannelTypes, historyRateMonths,
} from './history'
import type { AssetTrendComparison, AssetTrendPoint, InventoryTrendOptions } from './history'
import { formatInventoryMoney, formatInventoryOverview } from './money'
import { InventoryTrendLoadingState } from './InventoryLoadingState'
import { INVENTORY_CHANNELS, INVENTORY_CURRENCIES } from './types'
import type { InventoryAssetClass, InventoryCurrency, InventoryDisplayCurrency, InventoryFxRates, InventoryHistory } from './types'

const comparisonLabels: Record<AssetTrendComparison, string> = { MOM: '环比', YOY: '同比' }
const comparisons: AssetTrendComparison[] = ['MOM', 'YOY']

export function InventoryTrendPlot({ points, currency, selectedMonth, disabled, onMonth, baselinePoints = [], comparisons: selectedComparisons = [] }: {
  points: AssetTrendPoint[]
  currency: InventoryCurrency
  selectedMonth: string
  disabled: boolean
  onMonth: (month: string) => void
  baselinePoints?: AssetTrendPoint[]
  comparisons?: AssetTrendComparison[]
}) {
  const { enabled: presenting } = usePresentationMode()
  const scroll = useRef<HTMLDivElement>(null)
  const clipId = useId()
  const stacks = points.map(assetTrendStacks)
  const minimum = stacks.flat().reduce((min, channel) => channel.bottom < min ? channel.bottom : min, 0n)
  const maximum = stacks.flat().reduce((max, channel) => channel.top > max ? channel.top : max, 0n) || (minimum === 0n ? 100n : 0n)
  const ticks = [...new Set([maximum, minimum < 0n ? maximum > 0n ? 0n : minimum / 2n : maximum / 2n, minimum])]
  const byMonth = new Map([...baselinePoints, ...points].map((point) => [point.month, point]))
  const y = (value: bigint) => assetTrendCoordinate(value - minimum, maximum - minimum, 22 + selectedComparisons.length * 14, 144)
  const money = (value: bigint) => presentationValue(formatInventoryMoney(value, currency), presenting)
  const axisMoney = (value: bigint) => presentationValue(formatInventoryOverview(value, currency), presenting)
  const signedMoney = (value: bigint, compact = false) => presentationValue(
    `${value > 0n ? '+' : ''}${(compact ? formatInventoryOverview : formatInventoryMoney)(value, currency)}`, presenting,
  )
  const differences = (point: AssetTrendPoint) => selectedComparisons.map((comparison) => {
    const previous = assetTrendComparisonMonth(point.month, comparison)
    return { comparison, ...assetTrendDifference(point, previous ? byMonth.get(previous) : undefined) }
  })
  const totalLabel = (point: AssetTrendPoint) => point.value === null ? '—' : `${axisMoney(point.value)}${point.unvalued ? '*' : ''}`
  const differenceLabel = (difference: ReturnType<typeof differences>[number]) =>
    `${comparisonLabels[difference.comparison]} ${difference.value === null ? '—' : signedMoney(difference.value, true)}`
  const step = Math.max(92, ...points.flatMap((point) =>
    [totalLabel(point), ...differences(point).map(differenceLabel)].map((label) => label.length * 7 + 16)))
  const width = Math.max(640, points.length * step)
  const x = (index: number) => step / 2 + index * step
  const pointLabel = (point: AssetTrendPoint) => `${point.month}，已开启渠道${point.unvalued ? '已填估值' : ''}合计：${point.value === null
    ? point.needsRate ? '缺少参考汇率' : point.hasData ? '尚未估值' : '暂无盘点'
    : money(point.value)}，${point.carried ? `${point.carried} 项待确认` : `${point.confirmed} 项已确认`}${point.unvalued ? `，${point.unvalued} 项未估值` : ''}${
    point.channels.map((channel) => `；${channelLabels[channel.channelType]}：${channel.value === null
      ? channel.needsRate ? '缺少参考汇率' : '尚未估值' : money(channel.value)}`).join('')}${
    differences(point).map((difference) => `；${comparisonLabels[difference.comparison]}差额：${
      difference.value === null ? difference.reason : signedMoney(difference.value)}`).join('')}`
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollLeft = scroll.current.scrollWidth
  }, [selectedMonth])
  return <div className="inventory-trend-plot">
    <svg className="inventory-trend-axis" viewBox="0 0 92 188" width="92" height="188" aria-hidden="true">
      {ticks.map((tick, index) => <text key={index} x="88" y={y(tick) + 4} textAnchor="end">{axisMoney(tick)}</text>)}
    </svg>
    <div className="inventory-trend-scroll" ref={scroll}>
      <svg width={width} height="188" viewBox={`0 0 ${width} 188`} role="group" aria-label="月度资产渠道堆叠趋势，点击月份查看盘点">
        {ticks.map((tick, index) => <line key={index} className={`trend-grid-line${tick === 0n ? ' inventory-trend-zero-line' : ''}`} x1="0" x2={width} y1={y(tick)} y2={y(tick)} />)}
        {points.map((point, index) => {
          const segments = stacks[index]
          const upper = segments.reduce((max, channel) => channel.top > max ? channel.top : max, 0n)
          const lower = segments.reduce((min, channel) => channel.bottom < min ? channel.bottom : min, 0n)
          const top = segments.length ? y(upper) : y(0n) - 1
          const height = Math.max(2, y(lower) - top)
          return <g key={point.month} className="inventory-trend-month" data-trend-month={point.month}
          role="button" tabIndex={disabled ? -1 : 0} aria-disabled={disabled} aria-current={point.month === selectedMonth ? 'date' : undefined}
          aria-label={pointLabel(point)} onClick={() => { if (!disabled) onMonth(point.month) }} onKeyDown={(event) => {
            if (!disabled && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onMonth(point.month) }
          }}>
          <title>{pointLabel(point)}</title>
          <rect className="inventory-trend-hit" x={x(index) - step / 2 + 4} y="3" width={step - 8} height="182" rx="5" />
          {point.value === null
            ? <text className="inventory-trend-gap" x={x(index)} y={y(0n) - 6} textAnchor="middle">—</text>
            : <>
              <defs><clipPath id={`${clipId}-${point.month}`}>
                <rect x={x(index) - 18} y={top} width="36" height={height} rx="4" />
              </clipPath></defs>
              <g clipPath={`url(#${clipId}-${point.month})`}>
                {segments.map((channel) => <rect key={channel.channelType}
                  className="inventory-trend-segment inventory-channel-color" data-channel-type={channel.channelType}
                  x={x(index) - 18} y={y(channel.top)} width="36" height={y(channel.bottom) - y(channel.top)}>
                  <title>{`${point.month} · ${channelLabels[channel.channelType]}：${money(channel.value)}${channel.unvalued ? `（${channel.unvalued} 项未估值）` : ''}`}</title>
                </rect>)}
              </g>
              <rect className={`inventory-trend-outline${point.carried ? ' pending' : ''}`}
                x={x(index) - 18} y={top} width="36" height={height} rx="4" />
              <text className="inventory-trend-total" x={x(index)} y={top - 6 - selectedComparisons.length * 14} textAnchor="middle">{totalLabel(point)}</text>
              {differences(point).map((difference, row) => <text key={difference.comparison} className="inventory-trend-difference"
                x={x(index)} y={top - 6 - (selectedComparisons.length - row - 1) * 14} textAnchor="middle">
                {differenceLabel(difference)}
              </text>)}
            </>}
          <text className="inventory-trend-month-label" x={x(index)} y="168" textAnchor="middle">{point.month.slice(5)} 月</text>
          <text className="inventory-trend-year-label" x={x(index)} y="183" textAnchor="middle">{point.month.slice(0, 4)}</text>
        </g>})}
      </svg>
    </div>
  </div>
}

export function InventoryTrend({
  api, ledgerId, month, grant, refresh, personId, assetClasses, displayCurrency, originalCurrency,
  disabled, onCurrency, onMonth, onLocked, options, onOptionsChange, currentRates = null, currentRatesLoading = false,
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
  options: InventoryTrendOptions
  onOptionsChange: (options: InventoryTrendOptions) => void
  currentRates?: InventoryFxRates | null
  currentRatesLoading?: boolean
}) {
  const [retry, setRetry] = useState(0)
  const currentGrant = useRef(grant)
  useLayoutEffect(() => { currentGrant.current = grant }, [grant])
  const scope = useMemo(() => ({ api, ledgerId, month, grant, refresh, retry }), [api, ledgerId, month, grant, refresh, retry])
  const [result, setResult] = useState<{ scope: typeof scope; history: InventoryHistory | null; error: string } | null>(null)
  const [rateRetry, setRateRetry] = useState(0)
  const currency = displayCurrency === 'ORIGINAL' ? originalCurrency : displayCurrency
  const selection = useMemo(() => ({ personId, assetClasses, currency, original: displayCurrency === 'ORIGINAL', channels: options.channels }),
    [personId, assetClasses, currency, displayCurrency, options.channels])
  const history = result?.scope === scope ? result.history : null
  const error = result?.scope === scope ? result.error : ''
  const [baselineRetry, setBaselineRetry] = useState(0)
  const compare = options.comparisons.length > 0
  const baselineMonth = history?.points[0] ? assetTrendComparisonMonth(history.points[0].month, 'MOM') : null
  const baselineScope = useMemo(() => ({ scope, month: compare ? baselineMonth : null, baselineRetry }), [scope, compare, baselineMonth, baselineRetry])
  const [baselineResult, setBaselineResult] = useState<{ scope: typeof baselineScope; history: InventoryHistory | null; error: string } | null>(null)
  const baselineHistory = baselineResult?.scope === baselineScope ? baselineResult.history : null
  const baselineError = baselineResult?.scope === baselineScope ? baselineResult.error : ''
  const baseline = useMemo(() => {
    if (!history || !baselineHistory) return null
    const months = new Set(history.points.flatMap((point) =>
      options.comparisons.map((comparison) => assetTrendComparisonMonth(point.month, comparison))))
    return { ...baselineHistory, points: baselineHistory.points.filter((point) => months.has(point.month)) }
  }, [history, baselineHistory, options.comparisons])
  const availableChannels = useMemo(() => history ? historyChannelTypes({
    ...history, points: [...history.points, ...(baseline?.points ?? [])],
  }, selection) : [], [history, baseline, selection])
  const needed = useMemo(() => [...new Set([
    ...(history ? historyRateMonths(history, selection) : []),
    ...(baseline ? historyRateMonths(baseline, selection) : []),
  ])].filter((period) => period !== month || !currentRatesLoading), [history, baseline, selection, month, currentRatesLoading])
  const rateScope = useMemo(() => ({ scope, rateRetry }), [scope, rateRetry])
  const [rateResult, setRateResult] = useState<{
    scope: typeof rateScope; rates: Map<string, InventoryFxRates>; errors: Map<string, string>
  } | null>(null)
  const rates = useMemo(() => {
    const values = new Map(rateResult?.scope === rateScope ? rateResult.rates : [])
    if (currentRates) values.set(month, currentRates)
    return values
  }, [rateResult, rateScope, currentRates, month])
  const rateErrors = useMemo(() => rateResult?.scope === rateScope ? rateResult.errors : new Map<string, string>(), [rateResult, rateScope])
  const rateCache = useRef({ rates, errors: rateErrors })
  useLayoutEffect(() => { rateCache.current = { rates, errors: rateErrors } }, [rates, rateErrors])
  const points = useMemo(() => history ? assetTrendPoints(history, selection, rates) : [], [history, selection, rates])
  const baselinePoints = useMemo(() => baseline ? assetTrendPoints(baseline, selection, rates) : [], [baseline, selection, rates])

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
    if (!baselineScope.month) return
    const controller = new AbortController()
    api.getInventoryHistory(ledgerId, baselineScope.month, grant, controller.signal).then((history) => {
      if (!controller.signal.aborted && currentGrant.current === grant) setBaselineResult({ scope: baselineScope, history, error: '' })
    }).catch((reason: unknown) => {
      if (controller.signal.aborted || currentGrant.current !== grant || isAbortError(reason)) return
      if (isInventoryLockError(reason)) onLocked()
      else setBaselineResult({ scope: baselineScope, history: null, error: inventoryErrorMessage(reason) })
    })
    return () => controller.abort()
  }, [baselineScope, api, ledgerId, grant, onLocked])

  useEffect(() => {
    const pending = needed.filter((period) => !rateCache.current.rates.has(period) && !rateCache.current.errors.has(period))
    if (!pending.length) return
    const controller = new AbortController()
    let index = 0
    const worker = async () => {
      while (index < pending.length && !controller.signal.aborted) {
        const period = pending[index++]
        if (rateCache.current.rates.has(period)) continue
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
    void Promise.all(Array.from({ length: Math.min(3, pending.length) }, worker))
    return () => controller.abort()
  }, [rateScope, needed, api, ledgerId, grant, onLocked])

  return <section className="inventory-trend-section">
    <div className="inventory-trend-heading">
      <div><h3>月度资产趋势</h3><p>近 12 个月 · {currencyLabels[currency]} · 点击月份查看或补充盘点</p></div>
      <div className="inventory-trend-controls">
      <div className="inventory-trend-comparisons" role="group" aria-label="趋势差额显示">
        {comparisons.map((comparison) => <button type="button" key={comparison} aria-pressed={options.comparisons.includes(comparison)}
          disabled={disabled} onClick={() => onOptionsChange({ ...options, comparisons: comparisons.filter((value) =>
            value === comparison ? !options.comparisons.includes(value) : options.comparisons.includes(value)) })}>
          {comparisonLabels[comparison]}差额
        </button>)}
      </div>
      {displayCurrency === 'ORIGINAL' && <label>趋势币种<select value={originalCurrency} disabled={disabled} onChange={(event) => {
        const next = INVENTORY_CURRENCIES.find((value) => value === event.target.value)
        if (next) onCurrency(next)
      }}>{INVENTORY_CURRENCIES.map((value) => <option value={value} key={value}>{currencyLabels[value]}</option>)}</select></label>}
      </div>
    </div>
    {error ? <p className="field-error" role="alert">{error} <button className="small-button" onClick={() => setRetry((value) => value + 1)}>重试趋势</button></p>
      : !history ? <InventoryTrendLoadingState />
        : availableChannels.length > 0 && availableChannels.every((channel) => !options.channels.includes(channel))
          ? <div className="inventory-trend-empty" role="status">已关闭全部渠道，点击下方图例恢复显示。</div>
          : points.some((point) => point.hasData) ? <InventoryTrendPlot points={points} currency={currency} selectedMonth={month} disabled={disabled} onMonth={onMonth}
            comparisons={options.comparisons} baselinePoints={baselinePoints} />
          : <p className="inventory-note">此范围尚无资产盘点历史，保存首笔盘点后会形成趋势。</p>}
    {availableChannels.length > 0 && <div className="inventory-channel-legend" role="group" aria-label="渠道类型，点击显示或隐藏">
      {availableChannels.map((channel) => <button type="button" key={channel} className="inventory-channel-color" data-channel-type={channel}
        disabled={disabled} aria-pressed={options.channels.includes(channel)} onClick={() => onOptionsChange({
          ...options, channels: INVENTORY_CHANNELS.filter((value) =>
            value === channel ? !options.channels.includes(value) : options.channels.includes(value)),
        })}><span aria-hidden="true" />{channelLabels[channel]}</button>)}
    </div>}
    <div className="inventory-trend-legend"><span className="confirmed">已确认快照</span><span className="pending">结转待确认</span><span>柱顶为已开启渠道净合计 · 正值向上，负值向下 · * 含未估值项</span></div>
    <p className="inventory-note">月初自动沿用上月记录，未确认的月份以虚线边框柱标记；确认沿用或更新后形成该月快照。历史股价不随新行情改写。
      {displayCurrency !== 'ORIGINAL' && ' 折合值使用各月参考汇率，本月使用最新公布汇率，并保持逐项换算精度。'}</p>
    {compare && <p className="inventory-note">差额按相同成员、类别和已开启渠道比较；缺少盘点、完整估值或汇率时显示 —，不当作零。</p>}
    {baselineScope.month && !baselineHistory && !baselineError && <p className="inventory-note" role="status">正在读取对比历史…</p>}
    {baselineError && <p className="field-error" role="alert">对比历史读取失败：{baselineError} <button className="small-button" onClick={() => setBaselineRetry((value) => value + 1)}>重试对比历史</button></p>}
    {needed.some((period) => !rates.has(period) && !rateErrors.has(period)) && <p className="inventory-note" role="status">正在读取各月参考汇率…</p>}
    {needed.some((period) => !rates.has(period) && rateErrors.has(period)) && <p className="field-error" role="alert">部分月份缺少参考汇率，对应月份或差额暂不显示换算金额。<button className="small-button" onClick={() => setRateRetry((value) => value + 1)}>重试历史汇率</button></p>}
  </section>
}
