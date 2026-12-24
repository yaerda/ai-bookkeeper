import { normalizeStatementLabel } from './text'

export function isAlipayInvestmentPurchase(direction: string, category: string, description: string | null) {
  return normalizeStatementLabel(direction) === '不计收支' &&
    normalizeStatementLabel(category) === '投资理财' &&
    /(?:^|[-:])买入$/u.test(normalizeStatementLabel(description))
}
