import type { InventoryCurrency, StockMarket, StockQuote } from './types'

export const stockMarketInfo: Record<StockMarket, {
  label: string
  currency: InventoryCurrency
  timeZone: StockQuote['timeZone']
  placeholder: string
}> = {
  CN_SH: { label: '沪市 A 股 / ETF', currency: 'CNY', timeZone: 'Asia/Shanghai', placeholder: '例如 600519' },
  CN_SZ: { label: '深市 A 股 / ETF', currency: 'CNY', timeZone: 'Asia/Shanghai', placeholder: '例如 000001' },
  HK: { label: '港股', currency: 'HKD', timeZone: 'Asia/Hong_Kong', placeholder: '例如 00700' },
  US: { label: '美股', currency: 'USD', timeZone: 'America/New_York', placeholder: '例如 MSFT、AAPL' },
}

export function normalizeStockSymbol(market: StockMarket, value: string) {
  const symbol = value.trim().toUpperCase()
  if ((market === 'CN_SH' || market === 'CN_SZ') && /^\d{6}$/.test(symbol)) return symbol
  if (market === 'HK' && /^\d{1,5}$/.test(symbol) && Number(symbol) > 0) return symbol.padStart(5, '0')
  if (market === 'US' && /^[A-Z][A-Z0-9]*(?:[.-][A-Z0-9]+)?$/.test(symbol) && symbol.length <= 15) return symbol
  throw new Error(market === 'US' ? '请输入有效的美股代码' : market === 'HK' ? '请输入 1 至 5 位港股代码' : '请输入 6 位证券代码')
}

function normalizeDecimal(value: string, integerDigits: number, decimals: number, positive: boolean) {
  const text = value.trim().replace(/^0+(?=\d)/, '')
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text)
  if (!match) throw new Error('请输入普通十进制数，不支持负数或科学计数法')
  const whole = match[1]
  const fraction = (match[2] ?? '').replace(/0+$/, '')
  if (whole.length > integerDigits || fraction.length > decimals) throw new Error(`最多 ${integerDigits} 位整数和 ${decimals} 位小数`)
  const result = whole + (fraction ? `.${fraction}` : '')
  if (positive && !/[1-9]/.test(result)) throw new Error('股价必须大于零')
  return result
}

export function normalizeStockShares(value: string) {
  return normalizeDecimal(value, 12, 8, false)
}

export function normalizeStockPrice(value: string) {
  return normalizeDecimal(value, 8, 6, true)
}

function units(value: string, decimals: number) {
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, '0'))
}

export function stockPositionValue(shares: string, unitPrice: string) {
  const product = units(normalizeStockShares(shares), 8) * units(normalizeStockPrice(unitPrice), 6)
  // Reduce the 14-decimal product to cents, rounding a half cent upward.
  const value = (product + 500_000_000_000n) / 1_000_000_000_000n
  if (value > 9_999_999_999_999_999n) throw new Error('股票估值超过单项盘点金额上限')
  return value
}

export function stockValueDecimal(value: bigint) {
  return `${value / 100n}.${String(value % 100n).padStart(2, '0')}`
}

export function formatStockPrice(value: string, currency: InventoryCurrency) {
  const [whole, fraction] = normalizeStockPrice(value).split('.')
  const prefix = { CNY: '¥', HKD: 'HK$', USD: 'US$' }[currency]
  return `${prefix}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${fraction ? `.${fraction}` : '.00'}`
}

export function stockQuoteTime(quote: StockQuote) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: quote.timeZone, dateStyle: 'medium',
    ...(quote.kind === 'LATEST' ? { timeStyle: 'medium' as const } : {}),
  }).format(new Date(quote.quotedAt))
}
