import {
  BrowserCacheLocation,
  PublicClientApplication,
  type Configuration,
} from '@azure/msal-browser'
import { apiConfig, configError } from './config'
import { createAuthController, type AuthSnapshot } from './authController'
import { AuthStorageError, createBrowserAuthStorage } from './authStorage'
import { edgeSsoAccount, probeEdgeSso, type EdgeSsoSession } from './edgeSso'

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

let edgeSsoSession: EdgeSsoSession | null = null
let edgeSsoSnapshot: AuthSnapshot | null = null
let edgeSsoInit: Promise<void> | null = null
const edgeListeners = new Set<() => void>()

function publishEdgeSnapshot(next: AuthSnapshot) {
  edgeSsoSnapshot = Object.freeze(next)
  edgeListeners.forEach((listener) => listener())
}

export function getApiBaseUrl(): string {
  return edgeSsoSession ? edgeSsoSession.apiBaseUrl : apiConfig.baseUrl
}

export function getAuthSnapshot(): AuthSnapshot {
  return edgeSsoSnapshot ?? auth.getAuthSnapshot()
}

export function subscribeAuth(listener: () => void): () => void {
  edgeListeners.add(listener)
  const unsubscribeMsal = auth.subscribeAuth(listener)
  return () => {
    edgeListeners.delete(listener)
    unsubscribeMsal()
  }
}

export async function initializeAuth(): Promise<void> {
  if (edgeSsoInit) return edgeSsoInit
  edgeSsoInit = (async () => {
    if (browser) {
      const detected = await probeEdgeSso(browser.location.origin)
      if (detected) {
        edgeSsoSession = detected
        publishEdgeSnapshot({
          account: edgeSsoAccount(detected),
          phase: 'ready',
          message: null,
          rememberDevice: true,
        })
        return
      }
    }
    await auth.initializeAuth()
  })()
  return edgeSsoInit
}

export async function login(...args: Parameters<typeof auth.login>): Promise<void> {
  if (edgeSsoSession && browser) {
    browser.location.assign(edgeSsoSession.signInUrl)
    return
  }
  return auth.login(...args)
}

export async function reauthenticate(...args: Parameters<typeof auth.reauthenticate>): Promise<void> {
  if (edgeSsoSession && browser) {
    browser.location.assign(edgeSsoSession.signInUrl)
    return
  }
  return auth.reauthenticate(...args)
}

export async function retryAuthentication(...args: Parameters<typeof auth.retryAuthentication>): Promise<void> {
  if (edgeSsoSession && browser) {
    const detected = await probeEdgeSso(browser.location.origin)
    if (detected) {
      edgeSsoSession = detected
      publishEdgeSnapshot({
        account: edgeSsoAccount(detected),
        phase: 'ready',
        message: null,
        rememberDevice: true,
      })
      return
    }
    browser.location.assign(edgeSsoSession.signInUrl)
    return
  }
  return auth.retryAuthentication(...args)
}

export async function getAccessToken(...args: Parameters<typeof auth.getAccessToken>): Promise<string> {
  if (edgeSsoSession) {
    return 'edge-sso'
  }
  return auth.getAccessToken(...args)
}

export async function logout(...args: Parameters<typeof auth.logout>): Promise<void> {
  if (edgeSsoSession && browser) {
    browser.location.assign(edgeSsoSession.signOutUrl)
    return
  }
  return auth.logout(...args)
}

export function notifyApiUnauthorized(...args: Parameters<typeof auth.notifyApiUnauthorized>): void {
  if (edgeSsoSession) {
    publishEdgeSnapshot({
      account: null,
      phase: 'needs-interaction',
      message: '统一登录状态已过期，请重新登录。',
      rememberDevice: true,
    })
    return
  }
  auth.notifyApiUnauthorized(...args)
}

import.meta.hot?.dispose(() => auth.dispose())
