import { formatInventoryMoney } from './inventory/money'
import { MASKED_AMOUNT, presentationValue, usePresentationMode } from './presentationMode'
import type { Transaction } from './types'

const cny = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' })

export function TransactionAmount({ transaction, hidden = false, showSign = true }: {
  transaction: Transaction
  hidden?: boolean
  showSign?: boolean
}) {
  const { enabled: presenting } = usePresentationMode()
  const foreign = transaction.foreignAmount
  const original = hidden ? '' : foreign ? formatInventoryMoney(foreign.amount, foreign.currency) : cny.format(transaction.amount)
  const sign = showSign ? transaction.type === 'INCOME' ? '+' : '-' : ''
  return <span className={`transaction-amount ${transaction.type.toLowerCase()}`}>
    {hidden ? MASKED_AMOUNT : `${sign}${presentationValue(original, presenting)}`}
    {foreign && !hidden && <small>折合 {presentationValue(cny.format(transaction.amount), presenting)}</small>}
  </span>
}
