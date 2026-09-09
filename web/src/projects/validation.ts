import type { ProjectBinding, ProjectList, ProjectScope, ProjectStats } from './types'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const invalid = () => new Error('项目服务返回的数据无效，请重新读取')

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw invalid()
  return value as Record<string, unknown>
}
function text(value: unknown, maximum = 200) {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) throw invalid()
  return value
}
function identifier(value: unknown) {
  const result = text(value, 36)
  if (!uuid.test(result)) throw invalid()
  return result.toLowerCase()
}
function integer(value: unknown, minimum = 0) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) throw invalid()
  return value
}
function boolean(value: unknown) {
  if (typeof value !== 'boolean') throw invalid()
  return value
}
export function validProjectDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1900-01-01' || value > '2200-12-31') return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}
function date(value: unknown) {
  if (value === null) return null
  if (typeof value !== 'string' || !validProjectDate(value)) throw invalid()
  return value
}
function decimalParts(value: string) {
  if (value.length > 1024 || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) throw invalid()
  const negative = value.startsWith('-')
  const [whole, fraction = ''] = (negative ? value.slice(1) : value).split('.')
  return { negative, whole, fraction }
}
function scaledUnits(value: string, scale: number) {
  const parts = decimalParts(value)
  const units = BigInt(parts.whole + parts.fraction.padEnd(scale, '0'))
  return parts.negative ? -units : units
}
export function compareProjectAmounts(left: string, right: string) {
  const scale = Math.max(decimalParts(left).fraction.length, decimalParts(right).fraction.length)
  const difference = scaledUnits(left, scale) - scaledUnits(right, scale)
  return difference < 0n ? -1 : difference > 0n ? 1 : 0
}
function sumMatches(values: readonly string[], expected: string) {
  const scale = Math.max(decimalParts(expected).fraction.length, ...values.map((value) => decimalParts(value).fraction.length))
  return values.reduce((sum, value) => sum + scaledUnits(value, scale), 0n) === scaledUnits(expected, scale)
}
export function projectMinorUnits(value: string): bigint {
  const { negative, whole, fraction } = decimalParts(value)
  const minor = BigInt(whole) * 100n + BigInt(fraction.slice(0, 2).padEnd(2, '0')) +
    (fraction.length > 2 && fraction[2] >= '5' ? 1n : 0n)
  return negative ? -minor : minor
}
function money(value: unknown, signed = false) {
  const amount = text(value, 1024)
  const { negative, whole, fraction } = decimalParts(amount)
  const nonzero = /[1-9]/.test(whole + fraction)
  if (!signed && negative && nonzero) throw invalid()
  return `${negative && nonzero ? '-' : ''}${whole}.${fraction.replace(/0+$/, '').padEnd(2, '0')}`
}
function totals(value: Record<string, unknown>) {
  const income = money(value.income), expense = money(value.expense), balance = money(value.balance, true)
  if (!sumMatches([expense, balance], income)) throw invalid()
  return { transactionCount: integer(value.transactionCount), income, expense, balance }
}
export function parseProjectIds(value: unknown): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.length > 50) throw invalid()
  const ids = value.map(identifier)
  if (new Set(ids).size !== ids.length) throw invalid()
  return ids
}
export function parseProjectBinding(value: unknown, ledgerId?: string, projectId?: string): ProjectBinding {
  const data = object(value)
  const binding: ProjectBinding = {
    projectId: identifier(data.projectId), ledgerId: identifier(data.ledgerId), name: text(data.name),
    enabled: boolean(data.enabled), startDate: date(data.startDate), endDate: date(data.endDate),
    timeZone: 'Asia/Shanghai', version: integer(data.version, 1), active: boolean(data.active), canEdit: boolean(data.canEdit),
  }
  if (data.timeZone !== binding.timeZone ||
    ledgerId && binding.ledgerId !== ledgerId || projectId && binding.projectId !== projectId ||
    binding.startDate && binding.endDate && binding.startDate > binding.endDate ||
    binding.active && !binding.enabled) throw invalid()
  return binding
}
export function parseProjectList(value: unknown, ledgerId: string): ProjectList {
  const data = object(value)
  if (data.ledgerId !== ledgerId || !['OWNER', 'EDITOR', 'VIEWER'].includes(String(data.role)) ||
    !Array.isArray(data.projects) || data.projects.length > 1000) throw invalid()
  const projects = data.projects.map((project) => parseProjectBinding(project, ledgerId))
  if (new Set(projects.map((project) => project.projectId)).size !== projects.length ||
    data.role === 'VIEWER' && projects.some((project) => project.canEdit)) throw invalid()
  return { ledgerId, role: data.role as ProjectList['role'], projects }
}
export function parseProjectScope(value: unknown, expectedId?: string): ProjectScope {
  const data = object(value), projectId = identifier(data.projectId)
  if (expectedId && projectId !== expectedId || !Array.isArray(data.ledgers) ||
    data.ledgers.length < 1 || data.ledgers.length > 1000) throw invalid()
  const ledgers = data.ledgers.map((ledger) => parseProjectBinding(ledger, undefined, projectId))
  if (new Set(ledgers.map((ledger) => ledger.ledgerId)).size !== ledgers.length) throw invalid()
  return { projectId, name: text(data.name), ledgers }
}
export function parseProjectStats(value: unknown, projectId: string, ledgerId?: string): ProjectStats {
  const data = object(value)
  if (data.projectId !== projectId || data.currency !== 'CNY' || !Array.isArray(data.ledgers) || data.ledgers.length > 1000) throw invalid()
  const summary = totals(data)
  const ledgers = data.ledgers.map((value) => {
    const ledger = object(value), id = identifier(ledger.ledgerId)
    if (ledgerId && id !== ledgerId) throw invalid()
    return { ledgerId: id, ledgerName: text(ledger.ledgerName), ...totals(ledger) }
  })
  if (new Set(ledgers.map((ledger) => ledger.ledgerId)).size !== ledgers.length ||
    ledgers.reduce((sum, ledger) => sum + ledger.transactionCount, 0) !== summary.transactionCount ||
    !sumMatches(ledgers.map((ledger) => ledger.income), summary.income) ||
    !sumMatches(ledgers.map((ledger) => ledger.expense), summary.expense)) throw invalid()
  return { projectId, name: text(data.name), currency: 'CNY', ...summary, ledgers }
}
