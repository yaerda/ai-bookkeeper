import { useEffect, useRef } from 'react'
import type { StatementSortDirection, StatementSortKey } from './types'

export function StatementSortButton({ label, column, sortKey, direction, onSort }: {
  label: string
  column: StatementSortKey
  sortKey: StatementSortKey
  direction: StatementSortDirection
  onSort: (column: StatementSortKey) => void
}) {
  const active = column === sortKey
  const description = active ? direction === 'asc' ? '升序' : '降序' : '未排序'
  return <button type="button" className="statement-sort" aria-label={`${label}，${description}`} onClick={() => onSort(column)}>
    {label}<span className="statement-sort-arrows" aria-hidden="true">
      <span className={active && direction === 'asc' ? 'active' : undefined}>▲</span>
      <span className={active && direction === 'desc' ? 'active' : undefined}>▼</span>
    </span>
  </button>
}

export function StatementSelectAll({ checked, indeterminate, disabled, onChange }: {
  checked: boolean
  indeterminate: boolean
  disabled: boolean
  onChange: (checked: boolean) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (input.current) input.current.indeterminate = indeterminate
  }, [indeterminate])
  return <label className="statement-select-all">
    <input ref={input} type="checkbox" checked={checked} aria-checked={indeterminate ? 'mixed' : checked}
      aria-label="全选当前列表（不含默认排除项）" disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
    全选
  </label>
}
