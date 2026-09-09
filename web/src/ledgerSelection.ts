import type { FamilyLedger } from './types'

const STORAGE_PREFIX = 'ai-bookkeeper:selected-ledger:'

export function loadSelectedLedgerId(accountId: string): string | null {
  try {
    return localStorage.getItem(`${STORAGE_PREFIX}${accountId}`)
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== 'SecurityError') throw error
    console.warn('Unable to read the saved ledger selection; using an available ledger.', error)
    return null
  }
}

export function saveSelectedLedgerId(accountId: string, ledgerId: string): void {
  try {
    localStorage.setItem(`${STORAGE_PREFIX}${accountId}`, ledgerId)
  } catch (error) {
    if (!(error instanceof DOMException) ||
      (error.name !== 'SecurityError' && error.name !== 'QuotaExceededError')) throw error
    console.warn('Unable to save the ledger selection; it will only apply to this session.', error)
  }
}

export function resolveSelectedLedgerId(
  ledgers: readonly FamilyLedger[],
  preferredId: string | null,
): string | null {
  return ledgers.find((ledger) => ledger.id === preferredId)?.id
    ?? ledgers.find((ledger) => ledger.role === 'OWNER' && ledger.isDefault)?.id
    ?? ledgers[0]?.id
    ?? null
}
