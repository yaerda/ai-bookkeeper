export const REMEMBER_DEVICE_KEY = 'ai-bookkeeper.auth.remember-device.v1'
const LOGOUT_SIGNAL_KEY = 'ai-bookkeeper.auth.logout'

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
  subscribe(onCacheChange: () => void, onLogout: () => void): () => void
  broadcastLogout(): void
}

export function createBrowserAuthStorage(browser: Window): AuthStorage {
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

  return {
    readRememberDevice: () => withStorage(() => browser.localStorage.getItem(REMEMBER_DEVICE_KEY) === 'true'),
    saveRememberDevice: (rememberDevice) => withStorage(() => {
      const value = String(rememberDevice)
      browser.localStorage.setItem(REMEMBER_DEVICE_KEY, value)
      if (browser.localStorage.getItem(REMEMBER_DEVICE_KEY) !== value) throw new AuthStorageError()
    }),
    assertAvailable: (rememberDevice) => withStorage(() => {
      // Redirect transactions still require session storage when the durable cache is local.
      probe(browser.sessionStorage)
      if (rememberDevice) probe(browser.localStorage)
    }),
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
      // A transient, non-secret signal also signs out tabs using isolated session caches.
      browser.localStorage.setItem(LOGOUT_SIGNAL_KEY, `${Date.now()}:${Math.random()}`)
      browser.localStorage.removeItem(LOGOUT_SIGNAL_KEY)
    }),
  }
}
