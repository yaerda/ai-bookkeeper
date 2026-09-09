import type { PrivacySettings } from './privacy'
import type { InventoryGrant } from './inventory/types'

export const SENSITIVE_WINDOW_MS = 5 * 60 * 1000
export const SENSITIVE_WARNING_MS = 10 * 1000

export interface SensitiveSession {
  version: number
  expiresAt: number
  monotonicExpiresAt: number
  grant?: InventoryGrant
}

export function createSensitiveSession(
  version: number,
  grant?: InventoryGrant,
  now = Date.now(),
  monotonicNow = performance.now(),
): SensitiveSession {
  const grantExpiry = grant ? Date.parse(grant.expiresAt) : now + SENSITIVE_WINDOW_MS
  if (!Number.isFinite(grantExpiry) || grantExpiry <= now) throw new Error('隐私授权已过期，请重新验证')
  const expiresAt = Math.min(now + SENSITIVE_WINDOW_MS, grantExpiry)
  return { version, expiresAt, monotonicExpiresAt: monotonicNow + expiresAt - now, ...(grant ? { grant } : {}) }
}

export function sensitiveSessionRemaining(session: SensitiveSession, now = Date.now(), monotonicNow = performance.now()) {
  return Math.max(0, Math.min(session.expiresAt - now, session.monotonicExpiresAt - monotonicNow))
}

export function extendSensitiveSession(
  session: SensitiveSession,
  settings: PrivacySettings,
  minutes: 5 | 10,
  grant: InventoryGrant | undefined,
  now = Date.now(),
  monotonicNow = performance.now(),
): SensitiveSession {
  if (minutes !== 5 && minutes !== 10) throw new Error('只能选择延长 5 或 10 分钟')
  if (!sensitiveSessionVisible(session, settings, now, monotonicNow)) throw new Error('隐私展示已到期，请重新验证')
  if (Boolean(grant) !== Boolean(session.grant) || (grant && grant.token === session.grant?.token)) {
    throw new Error('隐私授权没有更新，请重新验证')
  }
  const duration = minutes * 60 * 1000
  const grantExpiry = grant ? Date.parse(grant.expiresAt) : now + duration
  const expiresAt = Math.min(now + duration, grantExpiry)
  if (!Number.isFinite(expiresAt) || expiresAt <= now || expiresAt <= session.expiresAt) {
    throw new Error('隐私授权未能延长，请重新验证')
  }
  return {
    version: session.version, expiresAt, monotonicExpiresAt: monotonicNow + expiresAt - now,
    ...(grant ? { grant } : {}),
  }
}

export function sensitiveSessionVisible(
  session: SensitiveSession | null,
  settings: PrivacySettings,
  now = Date.now(),
  monotonicNow = performance.now(),
) {
  return session !== null && session.version === settings.version && now < session.expiresAt &&
    monotonicNow < session.monotonicExpiresAt &&
    (!settings.requireForIncome || (settings.hasPasscode && Boolean(session.grant)))
}

export function inventorySessionGrant(
  session: SensitiveSession | null,
  settings: PrivacySettings,
  now = Date.now(),
  monotonicNow = performance.now(),
): InventoryGrant | null {
  return sensitiveSessionVisible(session, settings, now, monotonicNow) && settings.hasPasscode &&
    settings.requireForIncome && session?.grant && Date.parse(session.grant.expiresAt) > now
    ? session.grant : null
}
