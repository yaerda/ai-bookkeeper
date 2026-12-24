import {
  CacheLookupPolicy,
  EventType,
  InteractionRequiredAuthError,
  type AccountInfo,
  type EventMessage,
  type IPublicClientApplication,
} from '@azure/msal-browser'
import { AuthStorageError, type AuthStorage } from './authStorage'

export interface AuthSnapshot {
  account: AccountInfo | null
  phase: 'loading' | 'ready' | 'needs-interaction' | 'error'
  message: string | null
  rememberDevice: boolean
}

const messages = {
  configuration: '登录配置不可用，请联系管理员。',
  initialization: '暂时无法初始化登录，请重试连接。',
  storage: '浏览器存储不可用，无法安全保存登录设置。请允许本站存储后重试。',
  interaction: '登录需要更新，请重新登录完成身份验证。',
  connection: '暂时无法连接登录服务，请重试连接。',
  redirect: '无法打开登录页面，请重试。',
  logout: '退出未完成，本页已隐藏账号数据，请重试。',
  changed: '登录状态已变化，请重新确认账号。',
  busy: '登录正在处理，请稍后重试。',
} as const

export class AuthServiceError extends Error {
  readonly code: keyof typeof messages
  readonly status: number

  constructor(code: keyof typeof messages) {
    super(messages[code])
    this.name = 'AuthServiceError'
    this.code = code
    this.status = code === 'interaction' || code === 'changed' || code === 'busy' ? 401 : 503
  }
}

export type AuthClient = Pick<IPublicClientApplication,
  'initialize' | 'handleRedirectPromise' | 'getAllAccounts' | 'getActiveAccount' | 'setActiveAccount' |
  'addEventCallback' | 'removeEventCallback' | 'loginRedirect' | 'acquireTokenSilent' |
  'acquireTokenRedirect' | 'logoutRedirect' | 'clearCache'>

interface AuthControllerOptions {
  createClient: (rememberDevice: boolean) => AuthClient
  storage: AuthStorage
  apiScope: string
  configurationError?: boolean
  onClientChange?: (client: AuthClient | null) => void
}

function accountKey(account: AccountInfo) {
  return JSON.stringify([account.homeAccountId, account.localAccountId, account.tenantId, account.environment])
}

const rememberedRecoveryPrefix = 'aibookkeeper-remembered:'

function sameAccount(left: AccountInfo | null, right: AccountInfo | null) {
  return left === right || Boolean(left && right && accountKey(left) === accountKey(right))
}

function sameAccountDetails(left: AccountInfo | null, right: AccountInfo | null) {
  return sameAccount(left, right) && left?.name === right?.name && left?.username === right?.username
}

function eventAccount(payload: unknown): AccountInfo | null {
  if (!payload || typeof payload !== 'object') return null
  if ('account' in payload) return eventAccount(payload.account)
  if (['homeAccountId', 'localAccountId', 'tenantId', 'environment', 'username']
    .every((key) => key in payload && typeof Reflect.get(payload, key) === 'string')) return payload as AccountInfo
  return null
}

function safeError(error: unknown, fallback: keyof typeof messages): AuthServiceError {
  if (error instanceof AuthServiceError) return error
  if (error instanceof AuthStorageError) return new AuthServiceError('storage')
  if (error instanceof InteractionRequiredAuthError) return new AuthServiceError('interaction')
  return new AuthServiceError(fallback)
}

export function createAuthController(options: AuthControllerOptions) {
  let snapshot: AuthSnapshot = Object.freeze({
    account: null,
    phase: options.configurationError ? 'error' : 'loading',
    message: options.configurationError ? messages.configuration : null,
    rememberDevice: false,
  })
  const listeners = new Set<() => void>()
  let client: AuthClient | null = null
  let clientMode: boolean | null = null
  let callbackId: string | null = null
  let storageCleanup: (() => void) | null = null
  let initialized = false
  let initialization: Promise<void> | null = null
  let retry: Promise<void> | null = null
  let signingOut: Promise<void> | null = null
  let interaction: { key: string; promise: Promise<void> } | null = null
  let failure: AuthServiceError | null = options.configurationError ? new AuthServiceError('configuration') : null
  let generation = 0
  let clientGeneration = 0
  let accountEventsBlocked = false
  let settingActiveAccount = false
  let managedSilentRequests = 0
  let tokenRefreshRequired = false
  let disposed = false
  const tokens = new Map<string, Promise<string>>()

  const publish = (next: Partial<AuthSnapshot>) => {
    const account = next.account === undefined || sameAccountDetails(snapshot.account, next.account)
      ? snapshot.account : next.account
    const value = { ...snapshot, ...next, account }
    if (value.account === snapshot.account && value.phase === snapshot.phase &&
      value.message === snapshot.message && value.rememberDevice === snapshot.rememberDevice) return
    snapshot = Object.freeze(value)
    listeners.forEach((listener) => listener())
  }

  const fail = (error: AuthServiceError) => {
    failure = error
    publish({ phase: error.code === 'interaction' ? 'needs-interaction' : 'error', message: error.message })
  }

  const setActiveAccount = (instance: AuthClient, account: AccountInfo | null) => {
    settingActiveAccount = true
    try { instance.setActiveAccount(account) }
    finally { settingActiveAccount = false }
  }

  const rememberVerifiedAccount = (account: AccountInfo) => {
    if (!snapshot.rememberDevice) return
    if (!options.storage.readRememberDevice()) throw new AuthServiceError('changed')
    options.storage.saveRememberedSession(account)
  }

  const forgetRememberedSession = () => {
    options.storage.clearRememberedSession()
    options.storage.clearSilentRecovery()
  }

  const tryRememberedRecovery = async (instance: AuthClient, account: AccountInfo, cached: boolean) => {
    if (!snapshot.rememberDevice || interaction || signingOut || tokenRefreshRequired) return false
    const remembered = options.storage.readRememberedSession()
    if (remembered.status !== 'active' || !sameAccount(remembered.account, account) || !options.storage.beginSilentRecovery()) return false
    const state = rememberedRecoveryPrefix + encodeURIComponent(accountKey(account))
    publish({ phase: 'loading', message: null })
    await startInteraction('remembered-recovery', () => cached
      ? instance.acquireTokenRedirect({ account, scopes: [options.apiScope], prompt: 'none', state })
      : instance.loginRedirect({ loginHint: account.username || undefined, scopes: ['openid', 'profile', 'email', options.apiScope], prompt: 'none', state }))
    return true
  }

  const assertGeneration = (version: number, instance?: AuthClient) => {
    if (disposed || version !== generation || (instance && instance !== client)) throw new AuthServiceError('changed')
  }

  const clearAccount = (clearClient = true) => {
    if (!accountEventsBlocked || snapshot.account) {
      generation++
      tokens.clear()
    }
    accountEventsBlocked = true
    tokenRefreshRequired = false
    failure = null
    publish({ account: null, phase: 'ready', message: null })
    if (client && clearClient) {
      try { setActiveAccount(client, null) }
      catch { fail(new AuthServiceError('storage')) }
    }
  }

  const reconcileAccount = () => {
    if (!initialized || !client || !snapshot.account || settingActiveAccount) return
    try {
      if (snapshot.rememberDevice) {
        const remembered = options.storage.readRememberedSession()
        if (remembered.status !== 'active' || !sameAccount(remembered.account, snapshot.account)) {
          clearAccount()
          return
        }
      }
      const active = client.getActiveAccount()
      if (!sameAccount(active, snapshot.account) ||
        !client.getAllAccounts().some((account) => sameAccount(account, snapshot.account))) {
        // Never select another cached user when this tab's account disappears or changes.
        clearAccount(!active || sameAccount(active, snapshot.account))
      }
    } catch {
      fail(new AuthServiceError('storage'))
    }
  }

  const assertAccount = (version: number, instance: AuthClient, account: AccountInfo) => {
    assertGeneration(version, instance)
    reconcileAccount()
    assertGeneration(version, instance)
    if (!sameAccount(snapshot.account, account) || accountEventsBlocked) throw new AuthServiceError('changed')
    if (failure?.code === 'storage') throw failure
  }

  const handleEvent = (instance: AuthClient, version: number, event: EventMessage) => {
    if (disposed || instance !== client || version !== clientGeneration) return
    if (event.eventType === EventType.LOGOUT_START || event.eventType === EventType.LOGOUT_SUCCESS) {
      const removed = eventAccount(event.payload)
      if (!removed || !snapshot.account || sameAccount(removed, snapshot.account)) {
        clearAccount()
        try { forgetRememberedSession() } catch { fail(new AuthServiceError('storage')) }
      }
      else reconcileAccount()
      return
    }
    if (event.eventType === EventType.ACTIVE_ACCOUNT_CHANGED) {
      reconcileAccount()
      return
    }
    if (event.eventType === EventType.RESTORE_FROM_BFCACHE) {
      interaction = null
      if (snapshot.account) fail(new AuthServiceError('interaction'))
      else publish({ phase: 'ready', message: null })
      return
    }
    if (!initialized || accountEventsBlocked || managedSilentRequests || interaction || signingOut) return
    if (event.eventType !== EventType.LOGIN_SUCCESS && event.eventType !== EventType.ACQUIRE_TOKEN_SUCCESS) return
    if (tokenRefreshRequired && event.eventType === EventType.ACQUIRE_TOKEN_SUCCESS) return
    const account = eventAccount(event.payload)
    if (!account || (event.eventType === EventType.ACQUIRE_TOKEN_SUCCESS && !snapshot.account)) return
    if (snapshot.account && !sameAccount(snapshot.account, account)) {
      clearAccount(false)
      return
    }
    try {
      setActiveAccount(instance, account)
      rememberVerifiedAccount(account)
      options.storage.clearSilentRecovery()
      tokenRefreshRequired = false
      failure = null
      publish({ account, phase: 'ready', message: null })
    } catch {
      fail(new AuthServiceError('storage'))
    }
  }

  const detachClient = () => {
    if (client && callbackId) client.removeEventCallback(callbackId)
    callbackId = null
    client = null
    clientMode = null
    initialized = false
    clientGeneration++
    options.onClientChange?.(null)
  }

  function initializeAuth(): Promise<void> {
    if (disposed) return Promise.reject(new AuthServiceError('changed'))
    if (initialization) return initialization
    if (initialized) return Promise.resolve()
    const version = generation
    const pending = Promise.resolve().then(async () => {
      if (options.configurationError) throw new AuthServiceError('configuration')
      publish({ phase: 'loading', message: null })
      const rememberDevice = options.storage.readRememberDevice()
      options.storage.assertAvailable(rememberDevice)
      assertGeneration(version)
      publish({ rememberDevice })
      if (!storageCleanup) storageCleanup = options.storage.subscribe(reconcileAccount, () => {
        clearAccount()
        try { forgetRememberedSession() } catch { fail(new AuthServiceError('storage')) }
      })
      if (client && clientMode !== rememberDevice) detachClient()
      if (!client) {
        client = options.createClient(rememberDevice)
        clientMode = rememberDevice
        const instance = client
        const eventVersion = ++clientGeneration
        callbackId = instance.addEventCallback((event) => handleEvent(instance, eventVersion, event))
        if (!callbackId) throw new AuthServiceError('initialization')
        options.onClientChange?.(instance)
      }
      const instance = client
      await instance.initialize()
      assertGeneration(version, instance)
      const result = await instance.handleRedirectPromise()
      assertGeneration(version, instance)
      if (result?.state?.startsWith(rememberedRecoveryPrefix)) {
        let expected: string
        try { expected = decodeURIComponent(result.state.slice(rememberedRecoveryPrefix.length)) }
        catch { throw new AuthServiceError('changed') }
        if (!result.account || expected !== accountKey(result.account)) throw new AuthServiceError('changed')
        const remembered = options.storage.readRememberedSession()
        if (!rememberDevice || remembered.status !== 'active' || !sameAccount(remembered.account, result.account)) {
          setActiveAccount(instance, null)
          throw new AuthServiceError('changed')
        }
      }
      const active = instance.getActiveAccount()
      const cachedActive = active && instance.getAllAccounts().find((account) => sameAccount(account, active))
      const remembered = rememberDevice ? options.storage.readRememberedSession() : { status: 'missing' as const }
      let account = accountEventsBlocked ? null : result?.account ?? cachedActive ?? null
      if (!result?.account && remembered.status === 'expired') account = null
      if (!accountEventsBlocked && !interaction && rememberDevice && !result?.account && remembered.status !== 'expired') {
        const expected = account ?? (remembered.status === 'active' ? remembered.account : null)
        if (account && remembered.status === 'active' && !sameAccount(account, remembered.account)) throw new AuthServiceError('changed')
        if (expected) {
          if (!account) {
            initialized = true
            if (!await tryRememberedRecovery(instance, expected, false)) throw new AuthServiceError('interaction')
            assertGeneration(version, instance)
            return
          }
          try {
            const restored = await instance.acquireTokenSilent({
              account, scopes: [options.apiScope], cacheLookupPolicy: CacheLookupPolicy.AccessTokenAndRefreshToken,
            })
            assertGeneration(version, instance)
            if (accountEventsBlocked || !sameAccount(restored.account, expected) ||
              (instance.getActiveAccount() && !sameAccount(instance.getActiveAccount(), expected))) throw new AuthServiceError('changed')
            if (!restored.accessToken) throw new AuthServiceError('connection')
            if (remembered.status === 'active') {
              const current = options.storage.readRememberedSession()
              if (current.status !== 'active' || !sameAccount(current.account, expected)) throw new AuthServiceError('changed')
            }
            account = restored.account
          } catch (error) {
            assertGeneration(version, instance)
            if (!(error instanceof InteractionRequiredAuthError) || remembered.status !== 'active') throw error
            initialized = true
            if (!await tryRememberedRecovery(instance, expected, Boolean(account))) throw error
            assertGeneration(version, instance)
            return
          }
        }
      }
      setActiveAccount(instance, account)
      if (account && rememberDevice && !interaction) rememberVerifiedAccount(account)
      if (result?.account) options.storage.clearSilentRecovery()
      initialized = true
      failure = null
      publish({ account, phase: interaction ? 'loading' : 'ready', message: null })
    }).catch((error: unknown) => {
      const safe = safeError(error, 'initialization')
      if (version === generation && !disposed) {
        // MSAL memoizes redirect results, including failures; retry with a fresh instance.
        detachClient()
        fail(safe)
      }
      throw safe
    }).finally(() => {
      if (initialization === pending) initialization = null
    })
    initialization = pending
    return pending
  }

  function requestToken(account: AccountInfo, recovering = false): Promise<string> {
    const version = generation
    const key = accountKey(account)
    const existing = tokens.get(key)
    if (existing) return existing
    if (!recovering && failure) return Promise.reject(failure)
    let operationClient: AuthClient | null = null
    const pending = Promise.resolve().then(async () => {
      await initializeAuth()
      const instance = client!
      operationClient = instance
      assertAccount(version, instance, account)
      if (signingOut || interaction) throw new AuthServiceError('busy')
      if (!recovering && failure) throw failure
      managedSilentRequests++
      try {
        const result = await instance.acquireTokenSilent({
          account, scopes: [options.apiScope],
          ...(recovering && tokenRefreshRequired ? { forceRefresh: true } : {}),
          ...(snapshot.rememberDevice ? {
            cacheLookupPolicy: recovering && tokenRefreshRequired ? CacheLookupPolicy.RefreshToken : CacheLookupPolicy.AccessTokenAndRefreshToken,
          } : {}),
        })
        assertAccount(version, instance, account)
        if (!sameAccount(result.account, account)) throw new AuthServiceError('changed')
        if (!result.accessToken) throw new AuthServiceError('connection')
        rememberVerifiedAccount(result.account)
        options.storage.clearSilentRecovery()
        tokenRefreshRequired = false
        failure = null
        publish({ account: result.account, phase: 'ready', message: null })
        return result.accessToken
      } finally {
        managedSilentRequests--
      }
    }).catch(async (error: unknown) => {
      let safe = safeError(error, 'connection')
      if (!recovering && safe.code === 'interaction' && operationClient && !disposed &&
        version === generation && sameAccount(snapshot.account, account)) {
        let redirecting = false
        try { redirecting = await tryRememberedRecovery(operationClient, account, true) }
        catch (reason) { safe = safeError(reason, 'redirect') }
        if (redirecting) throw new AuthServiceError('busy')
      }
      if (!disposed && version === generation && sameAccount(snapshot.account, account) && safe.code !== 'busy') fail(safe)
      throw safe
    }).finally(() => {
      if (tokens.get(key) === pending) tokens.delete(key)
      // A logout can run in another promise continuation after MSAL has fulfilled.
      assertGeneration(version)
      if (operationClient) assertAccount(version, operationClient, account)
    })
    tokens.set(key, pending)
    return pending
  }

  function notifyApiUnauthorized(requestSnapshot: AuthSnapshot): void {
    if (disposed || requestSnapshot !== snapshot || !snapshot.account || snapshot.phase !== 'ready' ||
      interaction || signingOut) return
    // The caller captures this snapshot before its API request; late 401s cannot affect a newer session.
    generation++
    tokens.clear()
    tokenRefreshRequired = true
    fail(new AuthServiceError('interaction'))
  }

  const startInteraction = (key: string, action: () => Promise<void>) => {
    if (signingOut) return Promise.reject(new AuthServiceError('busy'))
    if (interaction) return interaction.key === key ? interaction.promise : Promise.reject(new AuthServiceError('busy'))
    const version = generation
    const current = { key, promise: Promise.resolve() }
    current.promise = Promise.resolve().then(() => {
      assertGeneration(version)
      if (signingOut) throw new AuthServiceError('changed')
      return action()
    }).catch((error: unknown) => {
      if (interaction === current) interaction = null
      throw safeError(error, 'redirect')
    })
    // Keep a successful redirect guarded until navigation, or a BFCache restore.
    interaction = current
    return current.promise
  }

  function login(rememberDevice?: boolean): Promise<void> {
    return startInteraction(`login:${rememberDevice ?? 'default'}`, async () => {
      let version = generation
      try {
        await initializeAuth()
        assertGeneration(version)
        const remember = rememberDevice ?? snapshot.rememberDevice
        options.storage.assertAvailable(remember)
        options.storage.saveRememberDevice(remember)
        options.storage.clearSilentRecovery()
        publish({ rememberDevice: remember })
        const outstanding = [...tokens.values()]
        generation++
        version = generation
        tokens.clear()
        publish({ phase: 'loading', message: null })
        if (clientMode !== remember) {
          accountEventsBlocked = true
          publish({ account: null })
          await Promise.allSettled(outstanding)
          assertGeneration(version)
          await client!.clearCache()
          assertGeneration(version)
          detachClient()
          await initializeAuth()
          assertGeneration(version)
        }
        const instance = client!
        accountEventsBlocked = false
        publish({ phase: 'loading', message: null })
        await instance.loginRedirect({ scopes: ['openid', 'profile', 'email', options.apiScope] })
        assertGeneration(version, instance)
      } catch (error) {
        const safe = safeError(error, 'redirect')
        if (!disposed && version === generation) fail(safe)
        throw safe
      }
    })
  }

  function reauthenticate(account: AccountInfo): Promise<void> {
    return startInteraction(`reauthenticate:${accountKey(account)}`, async () => {
      const version = generation
      try {
        await initializeAuth()
        const instance = client!
        options.storage.assertAvailable(snapshot.rememberDevice)
        options.storage.clearSilentRecovery()
        if (failure?.code === 'storage') failure = null
        assertAccount(version, instance, account)
        publish({ phase: 'loading', message: null })
        await instance.acquireTokenRedirect({ account, scopes: [options.apiScope] })
        assertAccount(version, instance, account)
      } catch (error) {
        const safe = safeError(error, 'redirect')
        if (!disposed && version === generation && sameAccount(snapshot.account, account)) fail(safe)
        throw safe
      }
    })
  }

  function retryAuthentication(): Promise<void> {
    if (retry) return retry
    if (interaction || signingOut) return Promise.reject(new AuthServiceError('busy'))
    const version = generation
    const pending = Promise.resolve().then(async () => {
      await initializeAuth()
      assertGeneration(version)
      options.storage.assertAvailable(snapshot.rememberDevice)
      const account = snapshot.account
      failure = null
      if (account) {
        publish({ phase: 'loading', message: null })
        await requestToken(account, true)
      } else {
        publish({ phase: 'ready', message: null })
      }
    }).catch((error: unknown) => {
      const safe = safeError(error, 'connection')
      if (!disposed && version === generation) fail(safe)
      throw safe
    }).finally(() => { if (retry === pending) retry = null })
    retry = pending
    return pending
  }

  function logout(account: AccountInfo): Promise<void> {
    if (signingOut) return signingOut
    const outstanding = [...tokens.values()]
    const previousInteraction = interaction?.promise
    clearAccount()
    let cleanupFailed = failure !== null
    try { options.storage.broadcastLogout() }
    catch { cleanupFailed = true }
    const version = generation
    const pending = Promise.resolve().then(async () => {
      await Promise.allSettled([...outstanding, ...(previousInteraction ? [previousInteraction] : [])])
      assertGeneration(version)
      await initializeAuth()
      const instance = client!
      assertGeneration(version, instance)
      await instance.logoutRedirect({ account })
      assertGeneration(version, instance)
      if (cleanupFailed) throw new AuthServiceError('logout')
    }).catch((error: unknown) => {
      const safe = safeError(error, 'logout')
      if (!disposed && version === generation) fail(safe)
      throw safe
    }).finally(() => { if (signingOut === pending) signingOut = null })
    signingOut = pending
    return pending
  }

  return {
    initializeAuth,
    login,
    reauthenticate,
    retryAuthentication,
    getAccessToken: (account: AccountInfo) => requestToken(account),
    notifyApiUnauthorized,
    logout,
    getAuthSnapshot: () => snapshot,
    subscribeAuth: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    dispose: () => {
      disposed = true
      generation++
      tokens.clear()
      listeners.clear()
      storageCleanup?.()
      storageCleanup = null
      detachClient()
    },
  }
}
