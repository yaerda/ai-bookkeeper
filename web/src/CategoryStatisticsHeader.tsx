import type { TransactionType } from './types'

export function CategoryStatisticsHeader({ type, canViewIncome, switching, hasLedger, onTypeChange, onManage }: {
  type: TransactionType
  canViewIncome: boolean
  switching: boolean
  hasLedger: boolean
  onTypeChange: (type: TransactionType) => void
  onManage: () => void
}) {
  const nextType = type === 'EXPENSE' ? 'INCOME' : 'EXPENSE'
  const needsUnlock = nextType === 'INCOME' && !canViewIncome
  const label = nextType === 'INCOME' ? '收入' : '支出'
  const action = `切换到${label}分类与趋势${needsUnlock ? '（需解锁）' : ''}`

  return <div className="panel-header category-statistics-header">
    <div>
      <div className="category-statistics-heading">
        <h2>{type === 'INCOME' ? '收入分类' : '支出分类'}</h2>
        <button type="button" className={`category-type-pill to-${nextType.toLowerCase()}`}
          aria-label={action} title={action} disabled={switching} onClick={() => onTypeChange(nextType)}>
          <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            {needsUnlock
              ? <><rect x="5" y="9" width="10" height="8" rx="2" /><path d="M7 9V6a3 3 0 0 1 6 0v3M10 12v2" /></>
              : <path d="M3 6h14m-3-3 3 3-3 3M17 14H3m3-3-3 3 3 3" />}
          </svg>
          <span>{label}</span>
        </button>
      </div>
      <p>{type === 'INCOME' ? '本月收入构成 · 统一收入口令控制' : '本月消费构成'}</p>
    </div>
    <button className="small-button" disabled={!hasLedger} onClick={onManage}>管理分类</button>
  </div>
}
