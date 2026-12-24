const yieldTerms = new Set(['收益', '收益发放', '发放收益', '收益到账', '收益发放成功'])
const settledStatuses = new Set(['交易成功', '支付成功', '发放成功', '收益发放成功', '已发放', '已到账'])
const year = '(?:19\\d{2}|20\\d{2}|21\\d{2}|2200)'
const month = '(?:1[0-2]|0?[1-9])'
const day = '(?:3[01]|[12]\\d|0?[1-9])'
const earningDate = new RegExp(`(^|\\D)${year}(?:[./-]${month}[./-]${day}|年${month}月${day}日?|(?:0[1-9]|1[0-2])(?:3[01]|[12]\\d|0[1-9]))(?!\\d)`, 'gu')

function label(value: string | null | undefined) {
  // Normalize only the comparison label; raw source fields and stable-ID inputs stay unchanged.
  return normalizedText(value).replace(earningDate, '$1').replace(/[-.:/()[\]【】"'‘’“”]/gu, '')
}

function brandedYield(value: string) {
  return value.startsWith('余额宝') && yieldTerms.has(value.slice('余额宝'.length))
}

export function isYuebaoYield(source: {
  description: string | null
  merchantName: string | null
  sourceCategory: string
}) {
  const description = label(source.description)
  if (brandedYield(description)) return true
  if (description && !yieldTerms.has(description)) return false
  const context = [label(source.merchantName), label(source.sourceCategory)]
  return context.some(brandedYield) || Boolean(description && context.includes('余额宝'))
}

export function isSettledYuebaoYield(status: string) {
  return settledStatuses.has(normalizedText(status))
}

export function isYuebaoAutoTransfer(description: string | null) {
  return /^余额宝[-:]*自动转入$/u.test(normalizedText(description))
}
import { normalizeStatementLabel as normalizedText } from './text'
