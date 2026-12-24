import { convertRateMinor, inventoryMinorUnits, normalizeInventoryMoney, validInventoryRate } from './inventory/money'
import { parseInventoryRates } from './inventory/validation'
import type { InventoryCurrency } from './inventory/types'

export type TransactionCurrency = InventoryCurrency
export const TRANSACTION_CURRENCIES = ['CNY', 'HKD', 'USD'] as const
export const transactionCurrencyLabels: Record<TransactionCurrency, string> = { CNY: '人民币', HKD: '港币', USD: '美元' }
export const transactionCurrencySymbols: Record<TransactionCurrency, string> = { CNY: '¥', HKD: 'HK$', USD: 'US$' }

export interface TransactionForeignAmount {
  currency: 'HKD' | 'USD'
  amount: string
  /** Foreign currency units per CNY 1, matching the reference quote direction. */
  rate: string
  rateDate: string | null
}

export interface TransactionMoney {
  amount: number
  foreignAmount: TransactionForeignAmount | null
}

export function isTransactionRateDate(value: string) {
  if (!/^(?:19|20|21|22)\d{2}-\d{2}-\d{2}$/.test(value) || value > '2200-12-31') return false
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function normalizeTransactionRate(value: string) {
  const rate = value.trim()
  if (!validInventoryRate(rate)) throw new Error('请输入有效的正数汇率，最多 14 位小数')
  const [whole, fraction = ''] = rate.split('.')
  const trimmed = fraction.replace(/0+$/, '')
  return `${BigInt(whole)}${trimmed ? `.${trimmed}` : ''}`
}

function numberMinor(value: number): bigint | null {
  if (!Number.isFinite(value) || value < 0) return null
  const text = String(value)
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(text)) return null
  const [whole, fraction = ''] = text.split('.')
  const minor = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))
  return minor <= BigInt(Number.MAX_SAFE_INTEGER) ? minor : null
}

function cnyNumber(minor: bigint) {
  const result = Number(`${minor / 100n}.${String(minor % 100n).padStart(2, '0')}`)
  if (numberMinor(result) !== minor) throw new Error('金额过大，无法精确记录到分')
  if (minor < 1n) throw new Error('折合人民币金额至少为 0.01 元')
  return result
}

export function transactionMoney(
  currency: TransactionCurrency, input: string, rateInput: string, rateDate: string | null,
): TransactionMoney {
  const original = normalizeInventoryMoney(input)
  const minor = inventoryMinorUnits(original)
  if (minor < 1n) throw new Error('请输入大于零的金额')
  if (currency === 'CNY') return { amount: cnyNumber(minor), foreignAmount: null }
  const rate = normalizeTransactionRate(rateInput)
  if (rateDate !== null && !isTransactionRateDate(rateDate)) throw new Error('汇率日期无效')
  return {
    amount: cnyNumber(convertRateMinor(minor, rate, '1')),
    foreignAmount: { currency, amount: original, rate, rateDate },
  }
}

export function parseTransactionForeignAmount(value: unknown, amount: number): TransactionForeignAmount | null {
  if (value == null) return null
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('账目外币信息无效，请刷新后重试')
  const data = value as Record<string, unknown>
  if ((data.currency !== 'HKD' && data.currency !== 'USD') || typeof data.amount !== 'string' ||
    typeof data.rate !== 'string' || (data.rateDate !== null && typeof data.rateDate !== 'string') ||
    Object.keys(data).some((key) => !['currency', 'amount', 'rate', 'rateDate'].includes(key))) {
    throw new Error('账目外币信息无效，请刷新后重试')
  }
  const money = transactionMoney(data.currency, data.amount, data.rate, data.rateDate)
  if (money.amount !== amount) throw new Error('账目原币与人民币金额不一致，请刷新后重试')
  return money.foreignAmount
}

export function parseTransactionRates(value: unknown, date: string) {
  if (!isTransactionRateDate(date)) throw new Error('请选择有效的交易日期')
  const quote = parseInventoryRates(value, date.slice(0, 7))
  if (quote.requestedDate !== date) throw new Error('汇率与所选交易日期不一致，请重试')
  return quote
}
