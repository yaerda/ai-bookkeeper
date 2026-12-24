import { isInventoryMonth } from './calculations'
import { inventoryMinorUnits, inventoryMoneyPattern, normalizeInventoryMoney, signedInventoryMinorUnits, validInventoryRate } from './money'
import { adjacentInventoryMonth } from './presentation'
import { normalizeInventoryNote } from './notes'
import { normalizeStockPrice, normalizeStockShares, normalizeStockSymbol, stockMarketInfo, stockPositionValue } from './stocks'
import {
  INVENTORY_ASSET_CLASSES, INVENTORY_CHANNELS, INVENTORY_CURRENCIES, INVENTORY_LENDING_DIRECTIONS, STOCK_MARKETS,
} from './types'
import type {
  InsurancePlan, InventoryEntry, InventoryEntryDraft, InventoryFxRates,
  InventoryPerson, InventorySnapshot, InventoryUnlockResult, InventoryHistory, StockMarket, StockPositionDraft, StockQuote,
} from './types'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const personId = /^(?:user|profile):[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const invalid = () => new Error('盘点数据响应无效，请刷新后重试')

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid()
  return value as Record<string, unknown>
}

function text(value: unknown, maximum = 100): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) throw invalid()
  return value
}

function integer(value: unknown, minimum: number, maximum = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) throw invalid()
  return value
}

function choice<T extends string>(value: unknown, values: readonly T[]): T {
  const selected = values.find((item) => item === value)
  if (!selected) throw invalid()
  return selected
}

function money(value: unknown): string {
  if (typeof value !== 'string' || !inventoryMoneyPattern.test(value)) throw invalid()
  return normalizeInventoryMoney(value)
}

function instant(value: unknown): string {
  const result = text(value, 40)
  if (!Number.isFinite(Date.parse(result))) throw invalid()
  return result
}

function period(value: unknown): string {
  if (typeof value !== 'string' || !isInventoryMonth(value)) throw invalid()
  return value
}

export function isInventoryPersonId(value: unknown): value is string {
  return typeof value === 'string' && personId.test(value)
}

function person(value: unknown): string {
  if (!isInventoryPersonId(value)) throw invalid()
  return value
}

export function parseInsurancePlan(value: unknown): InsurancePlan | null {
  if (value === null) return null
  const data = object(value)
  const plan: InsurancePlan = {
    premiumStartYear: integer(data.premiumStartYear, 1900, 2200),
    premiumYears: data.premiumYears === null ? null : integer(data.premiumYears, 1, 200),
    premiumMonth: integer(data.premiumMonth, 1, 12),
    annualPremium: money(data.annualPremium),
    benefitStartYear: data.benefitStartYear === null ? null : integer(data.benefitStartYear, 1900, 2200),
    benefitYears: data.benefitYears === null ? null : integer(data.benefitYears, 1, 200),
    benefitMonth: integer(data.benefitMonth, 1, 12),
    annualBenefit: data.annualBenefit === null ? null : money(data.annualBenefit),
  }
  if (inventoryMinorUnits(plan.annualPremium) === 0n ||
    (plan.benefitStartYear === null) !== (plan.annualBenefit === null) ||
    (plan.benefitStartYear !== null && plan.benefitStartYear < plan.premiumStartYear)) throw invalid()
  return plan
}

export function parseInventoryDraft(value: unknown): InventoryEntryDraft {
  const data = object(value)
  const draft: InventoryEntryDraft = {
    personId: person(data.personId),
    name: text(data.name),
    note: data.note === undefined ? null : normalizeInventoryNote(data.note),
    channelType: choice(data.channelType, INVENTORY_CHANNELS),
    channelName: text(data.channelName),
    assetClass: choice(data.assetClass, INVENTORY_ASSET_CLASSES),
    lendingDirection: data.lendingDirection == null ? null : choice(data.lendingDirection, INVENTORY_LENDING_DIRECTIONS),
    currency: choice(data.currency, INVENTORY_CURRENCIES),
    balance: data.balance === null ? null : money(data.balance),
    insurance: parseInsurancePlan(data.insurance),
    position: parseStockPositionDraft(data.position ?? null),
  }
  if ((draft.channelType === 'INSURANCE' && draft.assetClass !== 'INVESTMENT') ||
    (draft.insurance && draft.channelType !== 'INSURANCE')) throw invalid()
  if ((draft.assetClass === 'LENDING') !== (draft.lendingDirection !== null)) throw invalid()
  if (draft.position && (draft.channelType !== 'BROKER' || draft.assetClass !== 'INVESTMENT'
    || draft.currency !== stockMarketInfo[draft.position.market].currency)) throw invalid()
  return draft
}

export function parseInventoryPerson(value: unknown): InventoryPerson {
  const data = object(value)
  const id = person(data.id)
  const kind = choice(data.kind, ['USER', 'PROFILE'] as const)
  if ((kind === 'USER') !== id.startsWith('user:') || typeof data.active !== 'boolean') throw invalid()
  const version = data.version === null ? null : integer(data.version, 1)
  if ((kind === 'USER') !== (version === null)) throw invalid()
  return { id, kind, name: text(data.name, 320), active: data.active, version }
}

export function parseInventoryEntry(value: unknown, month: string): InventoryEntry {
  const data = object(value)
  const id = text(data.id, 36)
  if (!uuid.test(id) || data.month !== month || typeof data.carried !== 'boolean') throw invalid()
  const sourceMonth = period(data.sourceMonth)
  if (sourceMonth > month || data.carried !== (sourceMonth !== month)) throw invalid()
  const draft = parseInventoryDraft(data)
  const quoteData = draft.position ? object(object(data.position).quote) : null
  const position = draft.position && quoteData ? {
    ...draft.position,
    quote: parseStockQuote(quoteData, { ...draft.position, month: period(quoteData.month) }),
  } : null
  if (position && (position.quote.month > sourceMonth || draft.balance === null ||
    stockPositionValue(position.shares, position.quote.unitPrice) !== inventoryMinorUnits(draft.balance))) throw invalid()
  return {
    ...draft, position,
    id,
    month: period(data.month),
    sourceMonth,
    carried: data.carried,
    revision: integer(data.revision, 1),
    updatedAt: instant(data.updatedAt),
  }
}

export function parseStockPositionDraft(value: unknown): StockPositionDraft | null {
  if (value === null) return null
  const data = object(value)
  const market = choice(data.market, STOCK_MARKETS)
  return {
    market, symbol: normalizeStockSymbol(market, text(data.symbol, 20)),
    shares: normalizeStockShares(text(data.shares, 32)),
  }
}

export function parseStockQuote(value: unknown, expected: { market: StockMarket; symbol: string; month: string }): StockQuote {
  const data = object(value)
  const market = choice(data.market, STOCK_MARKETS)
  const symbol = normalizeStockSymbol(market, text(data.symbol, 20))
  const expectedSymbol = normalizeStockSymbol(expected.market, expected.symbol)
  const equivalent = market === 'US' ? symbol.replaceAll('.', '-') === expectedSymbol.replaceAll('.', '-') : symbol === expectedSymbol
  const currency = choice(data.currency, INVENTORY_CURRENCIES)
  const timeZone = choice(data.timeZone, ['Asia/Shanghai', 'Asia/Hong_Kong', 'America/New_York'] as const)
  if (market !== expected.market || !equivalent || data.month !== expected.month ||
    currency !== stockMarketInfo[market].currency || timeZone !== stockMarketInfo[market].timeZone) throw invalid()
  const quotedAt = instant(data.quotedAt)
  const fetchedAt = instant(data.fetchedAt)
  const calendar = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit' }).formatToParts(new Date(quotedAt))
  const quoteMonth = `${calendar.find((part) => part.type === 'year')?.value}-${calendar.find((part) => part.type === 'month')?.value}`
  if (!isInventoryMonth(quoteMonth) || quoteMonth > expected.month || Date.parse(quotedAt) > Date.parse(fetchedAt) + 60_000) throw invalid()
  return {
    market, symbol, month: period(data.month), currency, timeZone,
    unitPrice: normalizeStockPrice(text(data.unitPrice, 32)), quotedAt, fetchedAt,
    source: text(data.source, 120), name: data.name === null ? null : text(data.name, 150),
    kind: choice(data.kind, ['LATEST', 'MONTH_END'] as const),
    delayMinutes: data.delayMinutes === null ? null : integer(data.delayMinutes, 0, 1440),
  }
}

export function inventoryHistoryMonths(month: string) {
  const months = [period(month)]
  while (months.length < 12) {
    const previous = adjacentInventoryMonth(months[0], -1)
    if (!previous) break
    months.unshift(previous)
  }
  return months
}

export function parseInventoryHistory(value: unknown, ledgerId: string, month: string): InventoryHistory {
  const data = object(value)
  const months = inventoryHistoryMonths(month)
  if (data.ledgerId !== ledgerId || data.month !== month || data.groupBy !== 'CHANNEL' ||
    !Array.isArray(data.points) || data.points.length !== months.length) throw invalid()
  const points = data.points.map((value, index) => {
    const point = object(value)
    if (point.month !== months[index] || !Array.isArray(point.participants) || point.participants.length > 1000 ||
      !Array.isArray(point.groups) || point.groups.length > 54000) throw invalid()
    const participants = point.participants.map(person)
    const ids = new Set(participants)
    if (ids.size !== participants.length) throw invalid()
    const keys = new Set<string>()
    const groups = point.groups.map((value) => {
      const group = object(value)
      const personId = person(group.personId)
      const assetClass = choice(group.assetClass, INVENTORY_ASSET_CLASSES)
      const currency = choice(group.currency, INVENTORY_CURRENCIES)
      const channelType = choice(group.channelType, INVENTORY_CHANNELS)
      const count = integer(group.count, 0)
      const confirmed = integer(group.confirmed, 0, count)
      const carried = integer(group.carried, 0, count)
      const unvalued = integer(group.unvalued, 0, count)
      const key = `${personId}:${assetClass}:${currency}:${channelType}`
      if (!ids.has(personId) || keys.has(key) || confirmed + carried !== count) throw invalid()
      keys.add(key)
      const total = group.total === null ? null : text(group.total, 24)
      if (total !== null && (!/^-?(?:0|[1-9]\d{0,19})\.\d{2}$/.test(total) ||
        (total.startsWith('-') && assetClass !== 'LENDING'))) throw invalid()
      if ((count > 0 && unvalued === count) !== (total === null)) throw invalid()
      if (!Array.isArray(group.values) || group.values.length > 2000 || group.values.length !== count - unvalued) throw invalid()
      const values = group.values.map((value) => {
        if (assetClass === 'LENDING' && typeof value === 'string' && value.startsWith('-')) return `-${money(value.slice(1))}`
        return money(value)
      })
      const sum = values.reduce((result, value) => result + signedInventoryMinorUnits(value), 0n)
      if (total !== null && sum !== BigInt(total.replace('.', ''))) throw invalid()
      return { personId, assetClass, currency, channelType, total, values, count, confirmed, carried, unvalued }
    })
    return { month: months[index], participants, groups }
  })
  return { ledgerId, month, groupBy: 'CHANNEL', points }
}
export function parseInventorySnapshot(value: unknown, ledgerId: string, month: string): InventorySnapshot {
  const data = object(value)
  if (data.ledgerId !== ledgerId || data.month !== month || !Array.isArray(data.people) ||
    !Array.isArray(data.entries) || data.people.length > 1000 || data.entries.length > 2000) throw invalid()
  const people = data.people.map(parseInventoryPerson)
  const entries = data.entries.map((entry) => parseInventoryEntry(entry, month))
  const currentPersonId = person(data.currentPersonId)
  const ids = new Set(people.map((item) => item.id))
  if (ids.size !== people.length || !ids.has(currentPersonId) ||
    new Set(entries.map((entry) => entry.id)).size !== entries.length ||
    entries.some((entry) => !ids.has(entry.personId))) throw invalid()
  return {
    ledgerId, month, currentPersonId,
    role: choice(data.role, ['OWNER', 'EDITOR', 'VIEWER'] as const),
    people, entries,
  }
}

export function parseInventoryUnlock(value: unknown, version: number): InventoryUnlockResult {
  const data = object(value)
  const grant = object(data.grant)
  const token = text(grant.token, 43)
  if (data.verified !== true || data.version !== version || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw invalid()
  const expiresAt = instant(grant.expiresAt)
  if (Date.parse(expiresAt) <= Date.now()) throw new Error('盘点授权已过期，请重新验证')
  return { verified: true, version, grant: { token, expiresAt } }
}

export function parseInventoryRates(value: unknown, month: string): InventoryFxRates {
  const data = object(value)
  const rates = object(data.rates)
  const requestedDate = text(data.requestedDate, 10)
  const date = text(data.date, 10)
  const validDate = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
    const parsed = new Date(`${value}T00:00:00Z`)
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
  }
  if (data.base !== 'CNY' || !validDate(requestedDate) ||
    !validDate(date) || date > requestedDate ||
    requestedDate.slice(0, 7) > month ||
    !INVENTORY_CURRENCIES.every((currency) => validInventoryRate(rates[currency])) ||
    Number(rates.CNY) !== 1) throw new Error('参考汇率响应无效，不能进行换算')
  return {
    base: 'CNY', source: text(data.source, 120), requestedDate, date,
    rates: { CNY: String(rates.CNY), HKD: String(rates.HKD), USD: String(rates.USD) },
  }
}
