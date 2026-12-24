import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { categoryIcon } from './categories'
import { transactionGroupWindow } from './calculations'
import type { TransactionDateGroup } from './calculations'
import { presentationValue, usePresentationMode } from './presentationMode'
import { parseProjectIds } from './projects/validation'
import type { ProjectBinding } from './projects/types'
import { TransactionAmount } from './TransactionAmount'
import { TransactionRecorderBadge } from './TransactionRecorderBadge'
import type { Transaction } from './types'

const PAGE_SIZE = 40
const cny = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' })
const dateTitle = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' })

export const TransactionList = memo(function TransactionList({
  groups, scopeKey, loading, editable, sensitiveVisible, showRecordedBy, projects, onEdit,
}: {
  groups: readonly TransactionDateGroup[]
  scopeKey: string
  loading: boolean
  editable: boolean
  sensitiveVisible: boolean
  showRecordedBy: boolean
  projects: readonly ProjectBinding[]
  onEdit: (transaction: Transaction) => void
}) {
  const { enabled: presenting } = usePresentationMode()
  const scope = useMemo(() => ({ key: scopeKey }), [scopeKey])
  const [window, setWindow] = useState({ scope, limit: PAGE_SIZE })
  const limit = window.scope === scope ? window.limit : PAGE_SIZE
  const count = useMemo(() => groups.reduce((total, group) => total + group.transactions.length, 0), [groups])
  const visible = useMemo(() => transactionGroupWindow(groups, limit), [groups, limit])
  const projectNames = useMemo(() => new Map(projects.map((project) => [project.projectId, project.name])), [projects])
  const more = limit < count
  const sentinel = useRef<HTMLDivElement>(null)
  const showMore = useCallback(() => setWindow((current) => ({
    scope, limit: Math.min(count, (current.scope === scope ? current.limit : PAGE_SIZE) + PAGE_SIZE),
  })), [count, scope])

  useEffect(() => {
    const target = sentinel.current
    if (!more || !target || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) showMore()
    }, { rootMargin: '300px 0px' })
    observer.observe(target)
    return () => observer.disconnect()
  }, [more, showMore])

  if (loading && !count) return <div className="transaction-list-loading" role="status" aria-label="正在加载账单">
    <p>正在加载账单…</p>
    <div aria-hidden="true">{Array.from({ length: 4 }, (_, index) =>
      <div className="transaction-loading-row" key={index}><i /><span /><b /></div>)}</div>
  </div>
  if (!count) return <div className="empty-state"><span>✦</span><h3>这个月还没有记录</h3><p>{editable ? '点击“记一笔”开始整理收支。' : '此账本本月暂无交易。'}</p></div>
  return <>
    {visible.map((group) => <div className="date-group" key={group.dateKey}>
      <div className="date-heading"><strong>{dateTitle.format(new Date(group.timestamp))}</strong>
        {group.hasExpense && <span>支出 {presentationValue(cny.format(group.expense), presenting)}</span>}</div>
      {group.transactions.map((item) => {
        const incomeHidden = item.type === 'INCOME' && !sensitiveVisible
        return <button className={`transaction-row${incomeHidden ? ' sensitive-hidden' : ''}`} key={item.syncId}
          data-transaction-id={item.syncId} disabled={!editable || presenting || incomeHidden}
          onClick={() => editable && !presenting && !incomeHidden && onEdit(item)}>
          <span className="category-dot" style={{ backgroundColor: item.categoryColor || '#7A8B85' }}>{categoryIcon(item.categoryIcon, item.categoryName)}</span>
          <span className="transaction-info"><strong>{item.merchantName || item.categoryName || '未分类'}</strong>
            <small>{item.categoryName || '其他'}{item.note && !presenting ? ` · ${item.note}` : ''}</small>
            {showRecordedBy && <TransactionRecorderBadge transaction={item} />}
            {parseProjectIds(item.projectIds).length > 0 && <span className="transaction-project-tags">{parseProjectIds(item.projectIds).map((id) =>
              <span key={id}>{projectNames.get(id) ?? '项目资料未加载'}</span>)}</span>}
          </span>
          <TransactionAmount transaction={item} hidden={incomeHidden} />
        </button>
      })}
    </div>)}
    <div ref={sentinel} className="transaction-list-more">
      <small aria-live="polite">已显示 {Math.min(limit, count)} / {count} 笔 · 合计按全部记录计算</small>
      {more && <button type="button" className="secondary" onClick={showMore}>继续显示账单</button>}
    </div>
  </>
})
