import { describe, expect, it } from 'vitest'
import type { PrivacySettings } from './privacy'
import { createSensitiveSession, extendSensitiveSession, inventorySessionGrant, sensitiveSessionRemaining, sensitiveSessionVisible, SENSITIVE_WINDOW_MS, SENSITIVE_WARNING_MS } from './sensitiveSession'

const settings: PrivacySettings = { initialized: true, hasPasscode: true, requireOnLogin: true, requireForIncome: true, version: 3 }
const now = Date.parse('2026-09-06T08:00:00Z')
const grant = { token: 'A'.repeat(43), expiresAt: new Date(now + SENSITIVE_WINDOW_MS).toISOString() }

describe('shared income and inventory privacy window', () => {
  it('requires an actual verified grant when income verification is configured', () => {
    expect(sensitiveSessionVisible(null, settings, now, 0)).toBe(false)
    expect(sensitiveSessionVisible(createSensitiveSession(3, undefined, now, 0), settings, now, 0)).toBe(false)
    const session = createSensitiveSession(3, grant, now, 0)
    expect(sensitiveSessionVisible(session, settings, now, 0)).toBe(true)
    expect(inventorySessionGrant(session, settings, now, 0)).toBe(grant)
  })

  it('retains the old unconfigured income behavior without making inventory accessible', () => {
    const unconfigured = { ...settings, hasPasscode: false, requireForIncome: false }
    const session = createSensitiveSession(3, undefined, now, 0)
    expect(sensitiveSessionVisible(session, unconfigured, now, 0)).toBe(true)
    expect(inventorySessionGrant(session, unconfigured, now, 0)).toBeNull()
  })

  it('expires both displays at the exact deadline and does not extend a server grant', () => {
    const shorter = { ...grant, expiresAt: new Date(now + 1000).toISOString() }
    const session = createSensitiveSession(3, shorter, now, 20)
    expect(sensitiveSessionVisible(session, settings, now + 999, 1019)).toBe(true)
    expect(sensitiveSessionVisible(session, settings, now + 1000, 1020)).toBe(false)
    expect(inventorySessionGrant(session, settings, now + 1000, 1020)).toBeNull()
  })

  it('does not let a backward wall-clock change extend the five-minute window', () => {
    const session = createSensitiveSession(3, grant, now, 0)
    expect(sensitiveSessionVisible(session, settings, now - 100000, SENSITIVE_WINDOW_MS)).toBe(false)
  })

  it('invalidates authorization after a settings version change or disabled configuration', () => {
    const session = createSensitiveSession(3, grant, now, 0)
    expect(sensitiveSessionVisible(session, { ...settings, version: 4 }, now, 0)).toBe(false)
    expect(inventorySessionGrant(session, { ...settings, requireForIncome: false }, now, 0)).toBeNull()
    expect(inventorySessionGrant(session, { ...settings, hasPasscode: false }, now, 0)).toBeNull()
  })

  it('caps an unexpectedly long grant and rejects already-expired grants', () => {
    expect(createSensitiveSession(3, { ...grant, expiresAt: new Date(now + 86400000).toISOString() }, now, 0).expiresAt)
      .toBe(now + SENSITIVE_WINDOW_MS)
    expect(() => createSensitiveSession(3, { ...grant, expiresAt: new Date(now).toISOString() }, now, 0)).toThrow()
  })

  it('warns inside the final ten seconds without extending the original deadline', () => {
    const session = createSensitiveSession(3, grant, now, 0)
    expect(sensitiveSessionRemaining(session, now + SENSITIVE_WINDOW_MS - 10000, SENSITIVE_WINDOW_MS - 10000)).toBe(SENSITIVE_WARNING_MS)
    expect(sensitiveSessionRemaining(session, now + SENSITIVE_WINDOW_MS, SENSITIVE_WINDOW_MS)).toBe(0)
  })

  it('extends only an active verified session for the explicit five or ten minutes', () => {
    const session = createSensitiveSession(3, grant, now, 0)
    const elapsed = SENSITIVE_WINDOW_MS - 5000
    for (const minutes of [5, 10] as const) {
      const next = { token: 'B'.repeat(43), expiresAt: new Date(now + elapsed + minutes * 60000).toISOString() }
      const extended = extendSensitiveSession(session, settings, minutes, next, now + elapsed, elapsed)
      expect(extended.expiresAt).toBe(now + elapsed + minutes * 60000)
      expect(extended.monotonicExpiresAt).toBe(elapsed + minutes * 60000)
      expect(sensitiveSessionVisible(extended, settings, extended.expiresAt, extended.monotonicExpiresAt)).toBe(false)
    }
    expect(session.expiresAt).toBe(now + SENSITIVE_WINDOW_MS)
  })

  it('rejects late, revoked, missing or reused renewal grants and caps oversized responses', () => {
    const session = createSensitiveSession(3, grant, now, 0)
    const renewed = { token: 'B'.repeat(43), expiresAt: new Date(now + 86400000).toISOString() }
    expect(() => extendSensitiveSession(session, settings, 10, renewed, now + SENSITIVE_WINDOW_MS, SENSITIVE_WINDOW_MS)).toThrow()
    expect(() => extendSensitiveSession(session, { ...settings, version: 4 }, 10, renewed, now, 0)).toThrow()
    expect(() => extendSensitiveSession(session, settings, 10, undefined, now, 0)).toThrow()
    expect(() => extendSensitiveSession(session, settings, 10, grant, now, 0)).toThrow()
    expect(extendSensitiveSession(session, settings, 10, renewed, now, 0).expiresAt).toBe(now + 600000)
  })

  it('extends an unconfigured income display locally without granting inventory access', () => {
    const unconfigured = { ...settings, hasPasscode: false, requireForIncome: false }
    const session = createSensitiveSession(3, undefined, now, 0)
    const extended = extendSensitiveSession(session, unconfigured, 10, undefined, now + 295000, 295000)
    expect(inventorySessionGrant(extended, unconfigured, now + 300000, 300000)).toBeNull()
    expect(sensitiveSessionVisible(extended, unconfigured, now - 10000, extended.monotonicExpiresAt)).toBe(false)
  })
})
