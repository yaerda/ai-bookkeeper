import type { AccountInfo } from '@azure/msal-browser'

export const REMEMBER_DEVICE_KEY = 'ai-bookkeeper.auth.remember-device.v1'
export const REMEMBERED_SESSION_KEY = 'ai-bookkeeper.auth.remembered-session.v1'
export const REMEMBERED_LOGIN_MS = 30 * 24 * 60 * 60 * 1000
const SILENT_RECOVERY_KEY = 'ai-bookkeeper.auth.silent-recovery.v1'
const LOGOUT_SIGNAL_KEY = 'ai-bookkeeper.auth.logout'
const EXPIRED_SESSION = '{"expired":true}'

export type RememberedLoginState =
  | { status: 'missing' | 'expired' }
  | { status: 'active'; account: AccountInfo; expiresAt: number }

export class AuthStorageError extends Error {
  constructor() {
    super('浏览器存储不可用，无法安全保存登录设置。请允许本站存储后重试。')
    this.name = 'AuthStorageError'
  }
}

export interface AuthStorage {
  readRememberDevice(): boolean
  saveRememberDevice(rememberDevice: boolean): void
  assertAvailable(rememberDevice: boolean): void
  readRememberedSession(): RememberedLoginState
  saveRememberedSession(account: AccountInfo): void
  clearRememberedSession(): void
  beginSilentRecovery(): boolean
  clearSilentRecovery(): void
  subscribe(onCacheChange: () => void, onLogout: () => void): () => void
  broadcastLogout(): void
}

export function createBrowserAuthStorage(browser: Window, now: () => number = Date.now): AuthStorage {
  const withStorage = <T>(action: () => T): T => {
    try {
      return action()
    } catch {
      throw new AuthStorageError()
    }
  }

  const probe = (storage: Storage) => {
    const key = `${REMEMBER_DEVICE_KEY}.probe.${Math.random().toString(36).slice(2)}`
    try {
      storage.setItem(key, '1')
      if (storage.getItem(key) !== '1') throw new AuthStorageError()
    } finally {
      storage.removeItem(key)
    }
  }

  const expireSession = () => {
    browser.localStorage.setItem(REMEMBERED_SESSION_KEY, EXPIRED_SESSION)
    if (browser.localStorage.getItem(REMEMBERED_SESSION_KEY) !== EXPIRED_SESSION) throw new AuthStorageError()
  }

  return {
    readRememberDevice: () => withStorage(() => browser.localStorage.getItem(REMEMBER_DEVICE_KEY) === 'true'),
    saveRememberDevice: (rememberDevice) => withStorage(() => {
      const value = String(rememberDevice)
      browser.localStorage.setItem(REMEMBER_DEVICE_KEY, value)
      if (browser.localStorage.getItem(REMEMBER_DEVICE_KEY) !== value) throw new AuthStorageError()
      if (!rememberDevice) browser.localStorage.removeItem(REMEMBERED_SESSION_KEY)
    }),
    assertAvailable: (rememberDevice) => withStorage(() => {
      // Redirect transactions still require session storage when the durable cache is local.
      probe(browser.sessionStorage)
      if (rememberDevice) probe(browser.localStorage)
    }),
    readRememberedSession: () => withStorage<RememberedLoginState>(() => {
      const raw = browser.localStorage.getItem(REMEMBERED_SESSION_KEY)
      if (raw === null) return { status: 'missing' }
      let value: unknown
      try { value = JSON.parse(raw) } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
      }
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const data = value as Record<string, unknown>
        const account = data.account
        if (account && typeof account === 'object' && !Array.isArray(account) &&
          Object.keys(data).every((key) => ['account', 'verifiedAt', 'expiresAt'].includes(key)) &&
          Object.keys(account).length === 5 &&
          ['homeAccountId', 'localAccountId', 'tenantId', 'environment', 'username'].every((key) => {
            const field = Reflect.get(account, key)
            return typeof field === 'string' && (key === 'username' || field.length > 0) && field.length <= 1000
          }) && typeof data.verifiedAt === 'number' && Number.isSafeInteger(data.verifiedAt) &&
          typeof data.expiresAt === 'number' && Number.isSafeInteger(data.expiresAt) &&
          data.verifiedAt <= now() && data.expiresAt - data.verifiedAt === REMEMBERED_LOGIN_MS && now() < data.expiresAt) {
          return { status: 'active', account: account as AccountInfo, expiresAt: data.expiresAt }
        }
      }
      if (raw !== EXPIRED_SESSION) expireSession()
      return { status: 'expired' }
    }),
    saveRememberedSession: (account) => withStorage(() => {
      if (browser.localStorage.getItem(REMEMBER_DEVICE_KEY) !== 'true') throw new AuthStorageError()
      const { homeAccountId, localAccountId, tenantId, environment, username } = account
      const verifiedAt = now()
      const value = JSON.stringify({
        account: { homeAccountId, localAccountId, tenantId, environment, username },
        verifiedAt, expiresAt: verifiedAt + REMEMBERED_LOGIN_MS,
      })
      browser.localStorage.setItem(REMEMBERED_SESSION_KEY, value)
      if (browser.localStorage.getItem(REMEMBERED_SESSION_KEY) !== value) throw new AuthStorageError()
    }),
    clearRememberedSession: () => withStorage(expireSession),
    beginSilentRecovery: () => withStorage(() => {
      if (browser.sessionStorage.getItem(SILENT_RECOVERY_KEY) !== null) return false
      browser.sessionStorage.setItem(SILENT_RECOVERY_KEY, '1')
      if (browser.sessionStorage.getItem(SILENT_RECOVERY_KEY) !== '1') throw new AuthStorageError()
      return true
    }),
    clearSilentRecovery: () => withStorage(() => browser.sessionStorage.removeItem(SILENT_RECOVERY_KEY)),
    subscribe: (onCacheChange, onLogout) => {
      const onStorage = (event: StorageEvent) => {
        if (event.key === LOGOUT_SIGNAL_KEY && event.newValue !== null) onLogout()
        else onCacheChange()
      }
      browser.addEventListener('storage', onStorage)
      browser.addEventListener('focus', onCacheChange)
      return () => {
        browser.removeEventListener('storage', onStorage)
        browser.removeEventListener('focus', onCacheChange)
      }
    },
    broadcastLogout: () => withStorage(() => {
      expireSession()
      browser.sessionStorage.removeItem(SILENT_RECOVERY_KEY)
      // A transient, non-secret signal also signs out tabs using isolated session caches.
      browser.localStorage.setItem(LOGOUT_SIGNAL_KEY, `${Date.now()}:${Math.random()}`)
      browser.localStorage.removeItem(LOGOUT_SIGNAL_KEY)
    }),
  }
}
