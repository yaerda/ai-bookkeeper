import type { FamilyInvitation, FamilyLedger } from './types'

function identityLabel(displayName: string | null | undefined, email: string) {
  return typeof displayName === 'string' && displayName.trim() ? displayName.trim() : email
}

export function ledgerOwnerLabel(ledger: Pick<FamilyLedger, 'ownerDisplayName' | 'ownerEmail'>) {
  return identityLabel(ledger.ownerDisplayName, ledger.ownerEmail)
}

export function invitationOwnerLabel(invitation: Pick<FamilyInvitation, 'inviterDisplayName' | 'inviterEmail'>) {
  return identityLabel(invitation.inviterDisplayName, invitation.inviterEmail)
}
