import { describe, expect, it } from 'vitest'
import { invitationOwnerLabel, ledgerOwnerLabel } from './familyLabels'

describe('cloud family identity labels', () => {
  it('prefers cloud owner and inviter names without changing their email identities', () => {
    const ledger = { ownerDisplayName: ' Owner Name ', ownerEmail: 'owner@example.test' }
    expect(ledgerOwnerLabel(ledger)).toBe('Owner Name')
    expect(ledger.ownerEmail).toBe('owner@example.test')
    const invitation = { inviterDisplayName: 'Cloud Owner', inviterEmail: ledger.ownerEmail }
    expect(invitationOwnerLabel(invitation)).toBe('Cloud Owner')
    expect(invitation.inviterEmail).toBe('owner@example.test')
  })

  it('falls back for legacy, missing and explicitly cleared names', () => {
    for (const name of [undefined, null, '', '   ']) {
      expect(ledgerOwnerLabel({ ownerDisplayName: name, ownerEmail: 'owner@example.test' })).toBe('owner@example.test')
      expect(invitationOwnerLabel({ inviterDisplayName: name, inviterEmail: 'owner@example.test' })).toBe('owner@example.test')
    }
  })
})
