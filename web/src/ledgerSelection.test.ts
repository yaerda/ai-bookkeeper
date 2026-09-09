import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadSelectedLedgerId, resolveSelectedLedgerId, saveSelectedLedgerId } from './ledgerSelection'
import type { FamilyLedger } from './types'

const ledgers: FamilyLedger[] = [
  { id: 'shared', name: 'Shared', ownerEmail: 'other@example.com', role: 'VIEWER', mode: 'FAMILY', isDefault: true },
  { id: 'default', name: 'Personal', ownerEmail: 'owner@example.com', role: 'OWNER', mode: 'PERSONAL', isDefault: true },
  { id: 'other-owned', name: 'Other', ownerEmail: 'owner@example.com', role: 'OWNER', mode: 'PERSONAL' },
]

describe('local ledger selection', () => {
  beforeEach(() => {
    const values = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('restores the last selected ledger on a later load', () => {
    saveSelectedLedgerId('account-a', 'shared')
    expect(resolveSelectedLedgerId(ledgers, loadSelectedLedgerId('account-a'))).toBe('shared')

    saveSelectedLedgerId('account-a', 'other-owned')
    expect(resolveSelectedLedgerId(ledgers, loadSelectedLedgerId('account-a'))).toBe('other-owned')

    saveSelectedLedgerId('account-a', 'default')
    expect(resolveSelectedLedgerId(ledgers, loadSelectedLedgerId('account-a'))).toBe('default')
  })

  it('keeps each account selection separate on the same device', () => {
    saveSelectedLedgerId('account-a', 'shared')
    expect(loadSelectedLedgerId('account-b')).toBeNull()

    saveSelectedLedgerId('account-b', 'other-owned')
    expect(loadSelectedLedgerId('account-a')).toBe('shared')
    expect(loadSelectedLedgerId('account-b')).toBe('other-owned')
  })

  it('prefers the owner default when there is no saved selection', () => {
    expect(resolveSelectedLedgerId(ledgers, loadSelectedLedgerId('new-account'))).toBe('default')
  })

  it('falls back when the remembered ledger was deleted or access was revoked', () => {
    saveSelectedLedgerId('account-a', 'shared')
    const accessible = ledgers.filter((ledger) => ledger.id !== 'shared')
    const selected = resolveSelectedLedgerId(accessible, loadSelectedLedgerId('account-a'))
    expect(selected).toBe('default')
    if (selected === null) throw new Error('Expected an accessible fallback ledger')
    saveSelectedLedgerId('account-a', selected)
    expect(loadSelectedLedgerId('account-a')).toBe('default')
  })

  it('keeps the current selection when the ledger list is refreshed', () => {
    saveSelectedLedgerId('account-a', 'shared')
    expect(resolveSelectedLedgerId(ledgers, 'other-owned')).toBe('other-owned')
  })

  it('uses an accessible ledger when no owner default exists and none for an empty list', () => {
    expect(resolveSelectedLedgerId([ledgers[0]], 'missing')).toBe('shared')
    expect(resolveSelectedLedgerId([], 'shared')).toBeNull()
  })

  it('reports blocked storage without preventing the current session', () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
      throw new DOMException('Storage blocked', 'SecurityError')
    })
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('Storage blocked', 'SecurityError')
    })

    expect(loadSelectedLedgerId('account-a')).toBeNull()
    expect(() => saveSelectedLedgerId('account-a', 'shared')).not.toThrow()
    expect(warning).toHaveBeenCalledTimes(2)
  })

  it('reports exhausted storage instead of breaking ledger switching', () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('Storage full', 'QuotaExceededError')
    })

    expect(() => saveSelectedLedgerId('account-a', 'shared')).not.toThrow()
    expect(warning).toHaveBeenCalledOnce()
  })

  it('does not hide unexpected storage errors', () => {
    const error = new Error('Unexpected failure')
    vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw error })
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw error })

    expect(() => loadSelectedLedgerId('account-a')).toThrow(error)
    expect(() => saveSelectedLedgerId('account-a', 'shared')).toThrow(error)
  })
})
