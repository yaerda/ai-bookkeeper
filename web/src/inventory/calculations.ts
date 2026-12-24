import { convertInventoryMinor, inventoryBalanceMinor, inventoryMinorUnits } from './money'
import { INVENTORY_CURRENCIES } from './types'
import type {
  InsurancePlan, InventoryAssetClass, InventoryChannel, InventoryCurrency,
  InventoryDisplayCurrency, InventoryEntry, InventoryFxRates, InventoryGrouping, InventoryLendingDirection, InventoryPerson,
} from './types'

export const assetClassLabels: Record<InventoryAssetClass, string> = {
  DEPOSIT: '存款／现金', WEALTH: '理财', INVESTMENT: '投资／保险', LENDING: '拆借',
}
export const lendingDirectionLabels: Record<InventoryLendingDirection, string> = { BORROWED: '收储', LENT: '出借' }
export const channelLabels: Record<InventoryChannel, string> = {
  WECHAT: '微信', ALIPAY: '支付宝', BANK: '银行／银行卡', BROKER: '券商',
  INSURANCE: '保险', OTHER: '其他渠道',
}
export const currencyLabels: Record<InventoryCurrency, string> = { CNY: '人民币', HKD: '港元', USD: '美元' }
export const channelSuggestions: Record<InventoryChannel, string[]> = {
  WECHAT: ['微信钱包', '零钱通'],
  ALIPAY: ['支付宝余额', '余额宝'],
  BANK: [],
  BROKER: ['A股账户', '美股账户', '大摩 / Morgan Stanley', 'ESPP'],
  INSURANCE: ['分红险', '年金险', '其他保单'],
  OTHER: [],
}

export function inventoryBankNames(entries: readonly Pick<InventoryEntry, 'channelType' | 'channelName'>[]) {
  return [...new Set(entries.filter((entry) => entry.channelType === 'BANK').map((entry) => entry.channelName))]
    .sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }))
}

export function isInventoryMonth(value: string) {
  if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(value)) return false
  const year = Number(value.slice(0, 4))
  return year >= 1900 && year <= 2200
}

export function insuranceCashflows(plan: InsurancePlan, month: string) {
  if (!isInventoryMonth(month)) throw new Error('盘点月份无效')
  const [year, monthNumber] = month.split('-').map(Number)
  const count = (startYear: number, paymentMonth: number, years: number | null) =>
    Math.max(0, Math.min(year - startYear + (monthNumber >= paymentMonth ? 1 : 0), years ?? Infinity))
  const dueThisMonth = (startYear: number, paymentMonth: number, years: number | null) =>
    monthNumber === paymentMonth && year >= startYear && (years === null || year < startYear + years)
  const premium = inventoryMinorUnits(plan.annualPremium)
  const benefit = plan.annualBenefit === null ? 0n : inventoryMinorUnits(plan.annualBenefit)
  return {
    plannedPremiumTotal: premium * BigInt(count(plan.premiumStartYear, plan.premiumMonth, plan.premiumYears)),
    projectedBenefitTotal: plan.benefitStartYear === null ? 0n :
      benefit * BigInt(count(plan.benefitStartYear, plan.benefitMonth, plan.benefitYears)),
    premiumDueThisMonth: dueThisMonth(plan.premiumStartYear, plan.premiumMonth, plan.premiumYears) ? premium : 0n,
    benefitPlannedThisMonth: plan.benefitStartYear !== null &&
      dueThisMonth(plan.benefitStartYear, plan.benefitMonth, plan.benefitYears) ? benefit : 0n,
  }
}

export interface InventoryGroup {
  key: string
  label: string
  count: number
  unvalued: number
  totals: Partial<Record<InventoryCurrency, bigint>>
}

export function summarizeInventoryGroups(groups: readonly InventoryGroup[]): InventoryGroup {
  const summary: InventoryGroup = { key: 'TOTAL', label: '当前筛选资产合计', count: 0, unvalued: 0, totals: {} }
  for (const group of groups) {
    summary.count += group.count
    summary.unvalued += group.unvalued
    for (const currency of INVENTORY_CURRENCIES) {
      const amount = group.totals[currency]
      if (amount !== undefined) summary.totals[currency] = (summary.totals[currency] ?? 0n) + amount
    }
  }
  return summary
}

export function inventoryChannelKey(entry: Pick<InventoryEntry, 'channelType' | 'channelName'>) {
  return `${entry.channelType}:${entry.channelName}`
}

export function inventoryGroups(
  entries: readonly InventoryEntry[],
  people: readonly InventoryPerson[],
  grouping: InventoryGrouping,
  displayCurrency: InventoryDisplayCurrency,
  rates: InventoryFxRates | null,
): InventoryGroup[] {
  const names = new Map(people.map((person) => [person.id, person.name]))
  const groups = new Map<string, InventoryGroup>()
  for (const entry of entries) {
    const key = grouping === 'PERSON' ? entry.personId
      : grouping === 'ASSET_CLASS' ? entry.assetClass : inventoryChannelKey(entry)
    const label = grouping === 'PERSON' ? names.get(entry.personId) ?? '历史成员'
      : grouping === 'ASSET_CLASS' ? assetClassLabels[entry.assetClass]
        : `${channelLabels[entry.channelType]} · ${entry.channelName}`
    const group: InventoryGroup = groups.get(key) ?? { key, label, count: 0, unvalued: 0, totals: {} }
    group.count++
    if (entry.balance === null) {
      group.unvalued++
    } else {
      const currency = displayCurrency === 'ORIGINAL' ? entry.currency : displayCurrency
      const amount = convertInventoryMinor(inventoryBalanceMinor(entry.balance, entry.lendingDirection), entry.currency, currency, rates)
      group.totals[currency] = (group.totals[currency] ?? 0n) + amount
    }
    groups.set(key, group)
  }
  return [...groups.values()]
}
