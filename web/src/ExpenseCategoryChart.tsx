import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CategorySummary } from './calculations'
import { categoryDonutSegments, donutGeometry, donutSegmentPath, expenseDonutLabels } from './expenseDonut'
import type { LedgerCategory, Transaction, TransactionType } from './types'
import { presentationValue, usePresentationMode } from './presentationMode'

const currency = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' })

export function CategorySummaryChart({
  categories,
  catalog,
  transactions,
  total,
  onSelect,
  onSelectTotal,
  type = 'EXPENSE',
  canViewIncome = false,
  requestingAccess = false,
  onRequestSensitive,
}: {
  categories: CategorySummary[]
  catalog: LedgerCategory[]
  transactions: Transaction[]
  total: number
  onSelect: (category: string) => void
  onSelectTotal: () => void
  type?: TransactionType
  canViewIncome?: boolean
  requestingAccess?: boolean
  onRequestSensitive?: () => void
}) {
  const { enabled: presenting } = usePresentationMode()
  const money = (amount: number) => presentationValue(currency.format(amount), presenting)
  const container = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const typeLabel = type === 'INCOME' ? '收入' : '支出'
  const locked = type === 'INCOME' && !canViewIncome
  const segments = useMemo(() => locked ? [] : categoryDonutSegments(categories, catalog, transactions, type), [categories, catalog, locked, transactions, type])
  const layout = useMemo(() => expenseDonutLabels(segments), [segments])
  const showCallouts = width >= 340 && segments.length <= 8
  const centerY = layout.height / 2

  useLayoutEffect(() => {
    const element = container.current
    if (!element) return
    const measure = () => {
      const style = getComputedStyle(element)
      setWidth(element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(element)
    return () => observer.disconnect()
  }, [locked])

  if (locked) return <div className="category-privacy-notice" role="status">
    <p>收入分类受统一收入口令保护，解锁后才能查看。</p>
    {onRequestSensitive && <button className="secondary" disabled={requestingAccess} onClick={onRequestSensitive}>{requestingAccess ? '正在验证…' : '解锁收入分类'}</button>}
  </div>

  return <>
    <div className="donut-wrap" ref={container}>
      <svg
        className={`expense-donut${showCallouts ? '' : ' compact'}`}
        viewBox={showCallouts ? `0 0 ${donutGeometry.width} ${layout.height}` : `105 ${centerY - 95} 190 190`}
        role="group"
        aria-label={`${typeLabel}分类金额分布`}
      >
        <circle className="expense-donut-empty" cx={donutGeometry.centerX} cy={centerY} r="61.5" fill="none" strokeWidth="25" />
        {segments.map((segment) => <path
          key={segment.name}
          className="expense-donut-segment"
          data-category={segment.name}
          d={donutSegmentPath(segment, centerY)}
          fill={segment.color}
          role="button"
          tabIndex={0}
          aria-label={`${segment.name}，${money(segment.amount)}，${segment.percentage.toFixed(1)}%，查看明细`}
          onClick={() => onSelect(segment.name)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              onSelect(segment.name)
            }
          }}
        ><title>{`${segment.name} ${money(segment.amount)} (${segment.percentage.toFixed(1)}%)`}</title></path>)}
        <text className="expense-donut-count" x={donutGeometry.centerX} y={centerY + 1} textAnchor="middle">{segments.length}</text>
        <text className="expense-donut-caption" x={donutGeometry.centerX} y={centerY + 21} textAnchor="middle">{segments.length ? `个${typeLabel}分类` : `暂无${typeLabel}`}</text>
        {showCallouts && <g className="expense-donut-labels" aria-hidden="true">
          {layout.labels.map(({ segment, point, y, right }) => {
            const name = Array.from(segment.name)
            const label = name.length > 7 ? `${name.slice(0, 6).join('')}…` : segment.name
            return <g key={segment.name}>
              <path
                d={`M ${point.x} ${point.y} L ${right ? 288 : 112} ${point.y} L ${right ? 292 : 108} ${y}`}
                fill="none"
                stroke={segment.color}
                strokeWidth="1.25"
              />
              <text x={right ? 300 : 100} y={y - 4} textAnchor={right ? 'start' : 'end'}>{label}</text>
              <text className="expense-donut-label-amount" x={right ? 300 : 100} y={y + 12} textAnchor={right ? 'start' : 'end'}>{money(segment.amount)}</text>
            </g>
          })}
        </g>}
      </svg>
    </div>
    {segments.length > 0 ? <>
      <button type="button" className="expense-donut-total" aria-label={`查看本月${typeLabel}全部明细`} onClick={onSelectTotal}>
        <span>本月{typeLabel}合计<small>查看全部明细</small></span><strong>{money(total)}</strong>
      </button>
      <div className="category-list">{segments.map((category) => <button
        className="category-stat"
        key={category.name}
        data-category={category.name}
        onClick={() => onSelect(category.name)}
      >
        <span className="stat-color" style={{ backgroundColor: category.color }} />
        <span className="category-stat-main"><strong>{category.name}</strong><span className="progress"><i style={{ width: `${category.percentage}%`, backgroundColor: category.color }} /></span></span>
        <span className="category-stat-value"><strong>{money(category.amount)}</strong><small>{category.percentage.toFixed(0)}% · 查看</small></span>
      </button>)}</div>
    </> : <p className="empty-small">暂无{typeLabel}统计</p>}
  </>
}

export { CategorySummaryChart as ExpenseCategoryChart }
