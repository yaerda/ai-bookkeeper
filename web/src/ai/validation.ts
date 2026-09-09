import { normalizeInventoryMoney } from '../inventory/money'
import type { LedgerCategory } from '../types'
import type { AiAccess, AiCategoryMatch, AiCategoryMatchingResult, AiOcrItem, AiOcrResult, AiSourceCategory, BatchPushResult } from './types'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const invalid = () => new Error('AI 服务返回的数据无效，请重试或手工录入')
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid()
  return value as Record<string, unknown>
}
function text(value: unknown, max = 500): string {
  if (typeof value !== 'string' || value.length > max) throw invalid()
  return value
}
function identifier(value: unknown) {
  const id = text(value, 36)
  if (!uuid.test(id)) throw invalid()
  return id
}
function number(value: unknown, minimum: number, maximum: number) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) throw invalid()
  return value
}
function boolean(value: unknown) {
  if (typeof value !== 'boolean') throw invalid()
  return value
}
function amount(value: unknown) {
  return value === null ? null : normalizeInventoryMoney(text(value, 18))
}
function warnings(value: unknown) {
  if (!Array.isArray(value) || value.length > 30) throw invalid()
  return value.map((item) => text(item, 500))
}
function optionalText(value: unknown) {
  return value === null ? null : text(value, 4000)
}
export function validOcrDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1900-01-01' || value > '2200-12-31') return false
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}
export function parseAiAccess(value: unknown, ledgerId: string): AiAccess {
  const data = object(value), grants = object(data.grants), limits = object(data.limits)
  if (data.ledgerId !== ledgerId || !['OWNER', 'EDITOR', 'VIEWER'].includes(String(data.role))) throw invalid()
  const account = boolean(grants.account), ledger = boolean(grants.ledger)
  const configured = boolean(data.configured), allowed = boolean(data.allowed)
  const blockedReason = data.blockedReason
  if (blockedReason !== null && !['SERVICE_DISABLED', 'SERVICE_UNCONFIGURED', 'READ_ONLY', 'NOT_GRANTED'].includes(String(blockedReason))) throw invalid()
  if (allowed && (!configured || data.role === 'VIEWER' || (!account && !ledger) || blockedReason !== null)) throw invalid()
  if (!allowed && blockedReason === null) throw invalid()
  return {
    accountId: identifier(data.accountId), ledgerId, role: data.role as AiAccess['role'],
    configured, allowed, grants: { account, ledger }, blockedReason: blockedReason as AiAccess['blockedReason'],
    limits: {
      maxImageBytes: number(limits.maxImageBytes, 1, 16 * 1024 * 1024),
      maxPixels: number(limits.maxPixels, 1, 40_000_000),
      maxItems: number(limits.maxItems, 1, 200),
      perAccountDaily: number(limits.perAccountDaily, 1, 100000),
      perLedgerDaily: number(limits.perLedgerDaily, 1, 100000),
      globalDaily: number(limits.globalDaily, 1, 1000000),
    },
  }
}
export function parseAiOcrResult(value: unknown, ledgerId: string, requestId: string, maxItems: number): AiOcrResult {
  const data = object(value), summary = object(data.summary)
  if (data.ledgerId !== ledgerId || data.requestId !== requestId || data.source !== 'AZURE_OPENAI' ||
    !Array.isArray(data.items) || data.items.length > maxItems) throw invalid()
  const summaryType = summary.type
  if (summaryType !== null && summaryType !== 'INCOME' && summaryType !== 'EXPENSE' && summaryType !== 'MIXED') throw invalid()
  const ids = new Set<string>()
  const items = data.items.map((value): AiOcrItem => {
    const item = object(value), id = identifier(item.id)
    if (ids.has(id) || (item.type !== 'INCOME' && item.type !== 'EXPENSE')) throw invalid()
    ids.add(id)
    const date = item.date === null ? null : text(item.date, 10)
    if (date !== null && !validOcrDate(date)) throw invalid()
    if (typeof item.confidence !== 'number' || !Number.isFinite(item.confidence) || item.confidence < 0 || item.confidence > 1) throw invalid()
    return {
      id, amount: amount(item.amount), type: item.type,
      categoryId: item.categoryId === null ? null : number(item.categoryId, 1, Number.MAX_SAFE_INTEGER),
      categoryName: optionalText(item.categoryName), merchantName: optionalText(item.merchantName), note: optionalText(item.note),
      date, confidence: item.confidence, warnings: warnings(item.warnings),
    }
  })
  return { requestId, ledgerId, source: 'AZURE_OPENAI', summary: { amount: amount(summary.amount), type: summaryType }, items, warnings: warnings(data.warnings) }
}
export function parseBatchPushResult(value: unknown, expectedIds: readonly string[]): BatchPushResult {
  const data = object(value)
  const expected = new Set(expectedIds), seen = new Set<string>()
  const entries = (value: unknown) => {
    if (!Array.isArray(value) || value.length > expectedIds.length) throw invalid()
    return value.map((value) => {
      const entry = object(value), syncId = identifier(entry.syncId)
      if (!expected.has(syncId) || seen.has(syncId)) throw invalid()
      seen.add(syncId)
      return { syncId, serverVersion: number(entry.serverVersion, 1, Number.MAX_SAFE_INTEGER) }
    })
  }
  const accepted = entries(data.accepted), conflicts = entries(data.conflicts)
  if (seen.size !== expected.size) throw new Error('批量保存结果不完整，请保留本批记录并重试核对，勿重新生成记录')
  return { accepted, conflicts }
}

function categoryObject(value: unknown, keys: readonly string[]) {
  const data = object(value)
  if (Object.keys(data).some((key) => !keys.includes(key))) throw invalid()
  return data
}

function categoryName(value: unknown) {
  const name = text(value, 100)
  if (!name.trim() || /\p{Cc}/u.test(name)) throw invalid()
  return name
}

export function validateAiCategorySources(sources: readonly AiSourceCategory[]): AiSourceCategory[] {
  if (!Array.isArray(sources) || !sources.length || sources.length > 100) throw new Error('AI 每次最多匹配 100 个来源分类，请先减少待匹配分类')
  const ids = new Set<string>(), names = new Set<string>()
  return sources.map((source) => {
    if (!source || typeof source.sourceId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(source.sourceId) ||
      source.type !== 'INCOME' && source.type !== 'EXPENSE') throw new Error('AI 分类请求无效')
    const name = categoryName(source.name)
    const key = JSON.stringify([source.type, name.normalize('NFKC').replace(/\s+/gu, '').toLocaleLowerCase('zh-CN')])
    if (ids.has(source.sourceId) || names.has(key)) throw new Error('请先按收支类型去重来源分类')
    ids.add(source.sourceId)
    names.add(key)
    return { sourceId: source.sourceId, name, type: source.type }
  })
}

export function parseAiCategoryMatching(
  value: unknown, ledgerId: string, requestId: string, sources: readonly AiSourceCategory[],
): AiCategoryMatchingResult {
  const data = categoryObject(value, ['requestId', 'ledgerId', 'source', 'catalog', 'matches'])
  if (data.requestId !== requestId || data.ledgerId !== ledgerId || data.source !== 'AZURE_OPENAI' ||
    !Array.isArray(data.catalog) || data.catalog.length > 500 ||
    !Array.isArray(data.matches) || data.matches.length !== sources.length) throw invalid()
  const categoryIds = new Set<number>()
  const catalog = data.catalog.map((value): LedgerCategory => {
    const entry = categoryObject(value, ['id', 'name', 'type', 'icon', 'color', 'sortOrder', 'isSystem'])
    const id = number(entry.id, 1, Number.MAX_SAFE_INTEGER)
    if (categoryIds.has(id) || entry.type !== 'INCOME' && entry.type !== 'EXPENSE') throw invalid()
    categoryIds.add(id)
    const color = text(entry.color, 7)
    if (!/^#[0-9a-f]{6}$/i.test(color)) throw invalid()
    return {
      id, name: categoryName(entry.name), type: entry.type, icon: text(entry.icon, 64), color,
      sortOrder: number(entry.sortOrder, 0, 1_000_000), isSystem: boolean(entry.isSystem),
    }
  })
  const byId = new Map(catalog.map((category) => [category.id, category]))
  const bySource = new Map(sources.map((source) => [source.sourceId, source]))
  const seen = new Set<string>()
  const matches = data.matches.map((value): AiCategoryMatch => {
    const match = categoryObject(value, ['sourceId', 'categoryId', 'confidence'])
    const sourceId = text(match.sourceId, 64)
    const source = bySource.get(sourceId)
    if (!source || seen.has(sourceId) || typeof match.confidence !== 'number' ||
      !Number.isFinite(match.confidence) || match.confidence < 0 || match.confidence > 1) throw invalid()
    seen.add(sourceId)
    const categoryId = match.categoryId === null ? null : number(match.categoryId, 1, Number.MAX_SAFE_INTEGER)
    if (categoryId !== null && byId.get(categoryId)?.type !== source.type) throw invalid()
    return { sourceId, categoryId: match.confidence < 0.8 ? null : categoryId, confidence: match.confidence }
  })
  return { requestId, ledgerId, source: 'AZURE_OPENAI', catalog, matches }
}
