import type { InventoryCurrency, InventoryFxRates, InventoryLendingDirection } from './types'

const inputPattern = /^\d{1,14}(?:\.\d{0,2})?$/
export const inventoryMoneyPattern = /^(?:0|[1-9]\d{0,13})(?:\.\d{1,2})?$/
const integerFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 })
const symbols: Record<InventoryCurrency, string> = { CNY: '¥', HKD: 'HK$', USD: 'US$' }

export function normalizeInventoryMoney(value: string): string {
  const input = value.trim()
  if (!inputPattern.test(input)) throw new Error('请输入非负金额，最多 14 位整数和两位小数')
  const [whole, fraction = ''] = input.split('.')
  return `${BigInt(whole)}.${fraction.padEnd(2, '0')}`
}

export function inventoryMinorUnits(value: string): bigint {
  if (!inventoryMoneyPattern.test(value)) throw new Error('盘点金额格式无效')
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))
}

export function signedInventoryMinorUnits(value: string): bigint {
  return value.startsWith('-') ? -inventoryMinorUnits(value.slice(1)) : inventoryMinorUnits(value)
}

export function inventoryBalanceMinor(value: string, direction: InventoryLendingDirection | null): bigint {
  const amount = inventoryMinorUnits(value)
  return direction === 'BORROWED' ? -amount : amount
}

export function formatInventoryMoney(value: bigint | string, currency: InventoryCurrency): string {
  const minor = typeof value === 'string' ? inventoryMinorUnits(value) : value
  const absolute = minor < 0 ? -minor : minor
  return `${minor < 0 ? '-' : ''}${symbols[currency]}${integerFormat.format(absolute / 100n)}.${String(absolute % 100n).padStart(2, '0')}`
}

export function formatInventoryOverview(value: bigint | string, currency: InventoryCurrency): string {
  const minor = typeof value === 'string' ? inventoryMinorUnits(value) : value
  const absolute = minor < 0n ? -minor : minor
  if (absolute < 100_000n) return formatInventoryMoney(minor, currency)
  let scale = absolute >= 1_000_000n ? 10_000n : 1_000n
  let rounded = (absolute + scale / 2n) / scale
  if (scale === 1_000n && rounded >= 1_000n) {
    scale = 10_000n
    rounded = (absolute + scale / 2n) / scale
  }
  return `${formatInventoryMoney(minor < 0n ? -rounded : rounded, currency)}${scale === 10_000n ? 'w' : 'k'}`
}

function rateFraction(value: string) {
  if (!/^\d{1,6}(?:\.\d{1,14})?$/.test(value)) throw new Error('参考汇率格式无效')
  const [whole, fraction = ''] = value.split('.')
  const numerator = BigInt(whole + fraction)
  if (numerator <= 0n) throw new Error('参考汇率必须大于零')
  return { numerator, denominator: 10n ** BigInt(fraction.length) }
}

export function convertInventoryMinor(
  amount: bigint,
  from: InventoryCurrency,
  to: InventoryCurrency,
  rates: InventoryFxRates | null,
): bigint {
  if (from === to || amount === 0n) return amount
  if (!rates) throw new Error('汇率暂不可用，请使用原币显示或重试')
  return convertRateMinor(amount, rates.rates[from], rates.rates[to])
}

export function convertRateMinor(amount: bigint, sourceRate: string, targetRate: string): bigint {
  const source = rateFraction(sourceRate)
  const target = rateFraction(targetRate)
  const numerator = (amount < 0 ? -amount : amount) * target.numerator * source.denominator
  const denominator = target.denominator * source.numerator
  const rounded = (numerator + denominator / 2n) / denominator
  return amount < 0 ? -rounded : rounded
}

export function validInventoryRate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{1,6}(?:\.\d{1,14})?$/.test(value) &&
    BigInt(value.replace('.', '')) > 0n
}
