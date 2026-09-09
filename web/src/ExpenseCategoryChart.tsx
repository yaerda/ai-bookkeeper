import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CategorySummary } from './calculations'
import { donutGeometry, donutSegmentPath, expenseDonutLabels, expenseDonutSegments } from './expenseDonut'
import type { LedgerCategory, Transaction } from './types'
import { presentationValue, usePresentationMode } from './presentationMode'

const currency = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' })

export function ExpenseCategoryChart({
  categories,
  catalog,
  transactions,
  total,
  onSelect,
}: {
  categories: CategorySummary[]
  catalog: LedgerCategory[]
  transactions: Transaction[]
  total: number
  onSelect: (category: string) => void
}) {
  const { enabled: presenting } = usePresentationMode()
  const money = (amount: number) => presentationValue(currency.format(amount), presenting)
  const container = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const segments = useMemo(() => expenseDonutSegments(categories, catalog, transactions), [categories, catalog, transactions])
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
  }, [])

  return <>
    <div className="donut-wrap" ref={container}>
      <svg
        className={`expense-donut${showCallouts ? '' : ' compact'}`}
        viewBox={showCallouts ? `0 0 ${donutGeometry.width} ${layout.height}` : `105 ${centerY - 95} 190 190`}
        role="group"
        aria-label="支出分类金额分布"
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
        <text className="expense-donut-caption" x={donutGeometry.centerX} y={centerY + 21} textAnchor="middle">{segments.length ? '个支出分类' : '暂无支出'}</text>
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
      <div className="expense-donut-total"><span>本月支出合计</span><strong>{money(total)}</strong></div>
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
    </> : <p className="empty-small">暂无支出统计</p>}
  </>
}
