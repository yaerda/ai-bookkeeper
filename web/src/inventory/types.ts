export const INVENTORY_CURRENCIES = ['CNY', 'HKD', 'USD'] as const
export const INVENTORY_ASSET_CLASSES = ['DEPOSIT', 'WEALTH', 'INVESTMENT', 'LENDING'] as const
export const INVENTORY_LENDING_DIRECTIONS = ['BORROWED', 'LENT'] as const
export const INVENTORY_CHANNELS = ['WECHAT', 'ALIPAY', 'BANK', 'BROKER', 'INSURANCE', 'OTHER'] as const
export type InventoryCurrency = typeof INVENTORY_CURRENCIES[number]
export type InventoryDisplayCurrency = InventoryCurrency | 'ORIGINAL'
export type InventoryAssetClass = typeof INVENTORY_ASSET_CLASSES[number]
export type InventoryLendingDirection = typeof INVENTORY_LENDING_DIRECTIONS[number]
export type InventoryChannel = typeof INVENTORY_CHANNELS[number]
export type InventoryGrouping = 'PERSON' | 'CHANNEL' | 'ASSET_CLASS'
export const STOCK_MARKETS = ['CN_SH', 'CN_SZ', 'HK', 'US'] as const
export type StockMarket = typeof STOCK_MARKETS[number]

export interface StockPositionDraft {
  market: StockMarket
  symbol: string
  shares: string
}

export interface StockQuote {
  market: StockMarket
  symbol: string
  month: string
  currency: InventoryCurrency
  unitPrice: string
  quotedAt: string
  fetchedAt: string
  source: string
  name: string | null
  kind: 'LATEST' | 'MONTH_END'
  delayMinutes: number | null
  timeZone: 'Asia/Shanghai' | 'Asia/Hong_Kong' | 'America/New_York'
}

export interface StockPosition extends StockPositionDraft {
  quote: StockQuote
}

export interface InventoryGrant {
  token: string
  expiresAt: string
}

export interface InventoryUnlockResult {
  verified: true
  version: number
  grant: InventoryGrant
}

export interface InventoryPerson {
  id: string
  kind: 'USER' | 'PROFILE'
  name: string
  active: boolean
  version: number | null
}

export interface InsurancePlan {
  premiumStartYear: number
  premiumYears: number | null
  premiumMonth: number
  annualPremium: string
  benefitStartYear: number | null
  benefitYears: number | null
  benefitMonth: number
  annualBenefit: string | null
}

export interface InventoryEntryDraft {
  personId: string
  name: string
  note: string | null
  channelType: InventoryChannel
  channelName: string
  assetClass: InventoryAssetClass
  lendingDirection: InventoryLendingDirection | null
  currency: InventoryCurrency
  balance: string | null
  insurance: InsurancePlan | null
  position: StockPositionDraft | null
}

export interface InventoryEntry extends InventoryEntryDraft {
  position: StockPosition | null
  id: string
  month: string
  sourceMonth: string
  carried: boolean
  revision: number
  updatedAt: string
}

export interface InventoryHistoryGroup {
  personId: string
  assetClass: InventoryAssetClass
  currency: InventoryCurrency
  channelType: InventoryChannel
  total: string | null
  values: string[]
  count: number
  confirmed: number
  carried: number
  unvalued: number
}

export interface InventoryHistoryPoint {
  month: string
  participants: string[]
  groups: InventoryHistoryGroup[]
}

export interface InventoryHistory {
  ledgerId: string
  month: string
  groupBy: 'CHANNEL'
  points: InventoryHistoryPoint[]
}

export interface InventorySnapshot {
  ledgerId: string
  month: string
  currentPersonId: string
  role: 'OWNER' | 'EDITOR' | 'VIEWER'
  people: InventoryPerson[]
  entries: InventoryEntry[]
}

export interface InventoryFxRates {
  base: 'CNY'
  source: string
  requestedDate: string
  date: string
  rates: Record<InventoryCurrency, string>
}
