import {
  BrowserCacheLocation,
  PublicClientApplication,
  type Configuration,
} from '@azure/msal-browser'
import { apiConfig, configError } from './config'
import { createAuthController } from './authController'
import { AuthStorageError, createBrowserAuthStorage } from './authStorage'

export { AuthServiceError } from './authController'
export type { AuthSnapshot } from './authController'

export function createMsalConfiguration(origin: string, clientId = apiConfig.clientId, authority = apiConfig.authority, rememberDevice = false): Configuration {
  const authorityHost = authority ? new URL(authority).host : ''
  return {
    auth: {
      clientId,
      authority,
      knownAuthorities: authorityHost ? [authorityHost] : [],
      redirectUri: origin,
      postLogoutRedirectUri: origin,
    },
    cache: {
      cacheLocation: rememberDevice ? BrowserCacheLocation.LocalStorage : BrowserCacheLocation.SessionStorage,
    },
  }
}

export let msalInstance: PublicClientApplication | null = null

const browser = typeof window === 'undefined' ? null : window
const auth = createAuthController({
  apiScope: apiConfig.apiScope,
  configurationError: Boolean(configError),
  createClient: (rememberDevice) => {
    if (!browser) throw new AuthStorageError()
    return new PublicClientApplication(createMsalConfiguration(browser.location.origin, apiConfig.clientId, apiConfig.authority, rememberDevice))
  },
  storage: browser ? createBrowserAuthStorage(browser) : {
    readRememberDevice: () => false,
    saveRememberDevice: () => { throw new AuthStorageError() },
    assertAvailable: () => { throw new AuthStorageError() },
    readRememberedSession: () => ({ status: 'missing' }),
    saveRememberedSession: () => { throw new AuthStorageError() },
    clearRememberedSession: () => { throw new AuthStorageError() },
    beginSilentRecovery: () => { throw new AuthStorageError() },
    clearSilentRecovery: () => { throw new AuthStorageError() },
    subscribe: () => () => {},
    broadcastLogout: () => { throw new AuthStorageError() },
  },
  onClientChange: (client) => { msalInstance = client as PublicClientApplication | null },
})

export const {
  initializeAuth, login, reauthenticate, retryAuthentication, getAccessToken, logout,
  getAuthSnapshot, subscribeAuth, notifyApiUnauthorized,
} = auth

import.meta.hot?.dispose(() => auth.dispose())
