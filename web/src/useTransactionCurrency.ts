import { useEffect, useMemo, useState } from 'react'
import type { InventoryFxRates } from './inventory/types'
import { isAbortError } from './inventory/errors'
import { isTransactionRateDate, transactionMoney } from './transactionCurrency'
import type { TransactionCurrency } from './transactionCurrency'
import type { Transaction } from './types'

export type TransactionRateLoader = (date: string, signal: AbortSignal) => Promise<InventoryFxRates>

export function useTransactionCurrency(transaction: Transaction | undefined, date: string, onRates: TransactionRateLoader) {
  const saved = transaction?.foreignAmount
  const [currency, setCurrency] = useState<TransactionCurrency>(saved?.currency ?? 'CNY')
  const [amount, setAmount] = useState(saved?.amount ?? (transaction?.amount ? String(transaction.amount) : ''))
  const [manualRate, setManualRate] = useState(saved?.rate ?? '')
  const [manualDate, setManualDate] = useState(saved?.rateDate ?? null)
  const [mode, setMode] = useState<'saved' | 'reference' | 'manual'>(saved ? 'saved' : 'reference')
  const [refresh, setRefresh] = useState(0)
  const request = useMemo(() => currency !== 'CNY' && mode === 'reference' && isTransactionRateDate(date)
    ? { date, currency, refresh, onRates } : null, [date, currency, mode, refresh, onRates])
  const [result, setResult] = useState<{ request: typeof request; quote: InventoryFxRates | null; error: string } | null>(null)
  const quote = result?.request === request ? result.quote : null
  const rateError = result?.request === request ? result.error : ''
  const loading = Boolean(request && result?.request !== request)
  const rate = currency === 'CNY' ? '1' : mode === 'reference' ? quote?.rates[currency] ?? '' : manualRate
  const rateDate = mode === 'reference' ? quote?.date ?? null : manualDate
  const calculation = useMemo(() => {
    if (!amount.trim()) return { value: null, error: '' }
    // Preserve untouched legacy CNY precision when only editing other fields.
    if (currency === 'CNY' && transaction && !transaction.foreignAmount &&
      Number.isFinite(transaction.amount) && transaction.amount > 0 && amount === String(transaction.amount)) {
      return { value: { amount: transaction.amount, foreignAmount: null }, error: '' }
    }
    if (currency !== 'CNY' && mode === 'reference' && !quote) {
      return { value: null, error: isTransactionRateDate(date) ? '' : '请先选择有效的交易日期' }
    }
    try {
      return { value: transactionMoney(currency, amount, rate, rateDate), error: '' }
    } catch (reason) {
      return { value: null, error: reason instanceof Error ? reason.message : '请检查金额和汇率' }
    }
  }, [currency, amount, rate, rateDate, mode, quote, date, transaction])

  useEffect(() => {
    if (!request) return
    const controller = new AbortController()
    request.onRates(request.date, controller.signal).then((quote) => {
      if (!controller.signal.aborted) setResult({ request, quote, error: '' })
    }).catch((reason: unknown) => {
      if (controller.signal.aborted || isAbortError(reason)) return
      setResult({ request, quote: null, error: reason instanceof Error ? reason.message : '参考汇率读取失败' })
    })
    return () => controller.abort()
  }, [request])

  return {
    ...calculation, currency, amount, rate, rateDate, rateError, loading, mode, date, setAmount,
    selectCurrency: (next: TransactionCurrency) => {
      if (next === currency) return
      setCurrency(next)
      setManualRate('')
      setManualDate(null)
      setMode('reference')
    },
    setRate: (value: string) => { setManualRate(value); setManualDate(null); setMode('manual') },
    useReference: () => { setMode('reference'); setRefresh((value) => value + 1) },
  }
}
