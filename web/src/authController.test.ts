import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CacheLookupPolicy, EventType, InteractionRequiredAuthError,
  type AccountInfo, type AuthenticationResult, type EventMessage,
} from '@azure/msal-browser'
import { AuthServiceError, createAuthController, type AuthClient } from './authController'
import { AuthStorageError, REMEMBERED_LOGIN_MS, type AuthStorage, type RememberedLoginState } from './authStorage'

const account: AccountInfo = {
  homeAccountId: 'account-a', localAccountId: 'local-a', tenantId: 'fixture-tenant',
  environment: 'fixture.ciamlogin.com', username: 'fixture@example.invalid', name: 'Fixture',
}
const otherAccount: AccountInfo = {
  ...account, homeAccountId: 'account-b', localAccountId: 'local-b', username: 'other@example.invalid',
}
const scope = 'api://fixture/sync.readwrite'

function result(user: AccountInfo = account): AuthenticationResult {
  return {
    account: user, accessToken: 'synthetic-access-token', idToken: '', idTokenClaims: {},
    authority: 'https://fixture.ciamlogin.com/', uniqueId: user.localAccountId, tenantId: user.tenantId,
    scopes: [scope], fromCache: true, expiresOn: null, tokenType: 'Bearer', correlationId: 'fixture-correlation',
  }
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((onResolve, onReject) => { resolve = onResolve; reject = onReject })
  return { promise, resolve, reject }
}

function mockClient(users: AccountInfo[] = [account], active: AccountInfo | null = users[0] ?? null) {
  const callbacks = new Map<string, (event: EventMessage) => void>()
  const state = { accounts: [...users], active }
  const emit = (eventType: EventMessage['eventType'], payload: EventMessage['payload'] = null): void => {
    callbacks.forEach((callback) => callback({
      eventType, payload, interactionType: null, error: null, correlationId: 'fixture-event', timestamp: 0,
    }))
  }
  const fake = {
    get accounts() { return state.accounts },
    set accounts(value: AccountInfo[]) { state.accounts = value },
    get active() { return state.active },
    set active(value: AccountInfo | null) { state.active = value },
    callbacks,
    initialize: vi.fn<AuthClient['initialize']>(async () => {}),
    handleRedirectPromise: vi.fn<AuthClient['handleRedirectPromise']>(async () => null),
    getAllAccounts: vi.fn<AuthClient['getAllAccounts']>(() => [...state.accounts]),
    getActiveAccount: vi.fn<AuthClient['getActiveAccount']>(() => state.active),
    setActiveAccount: vi.fn<AuthClient['setActiveAccount']>((next) => {
      state.active = next
      emit(EventType.ACTIVE_ACCOUNT_CHANGED)
    }),
    addEventCallback: vi.fn<AuthClient['addEventCallback']>((callback) => {
      const id = String(callbacks.size + 1)
      callbacks.set(id, callback)
      return id
    }),
    removeEventCallback: vi.fn<AuthClient['removeEventCallback']>((id) => { callbacks.delete(id) }),
    acquireTokenSilent: vi.fn<AuthClient['acquireTokenSilent']>(async (request) => result(request.account ?? account)),
    acquireTokenRedirect: vi.fn<AuthClient['acquireTokenRedirect']>(async () => {}),
    loginRedirect: vi.fn<AuthClient['loginRedirect']>(async () => {}),
    logoutRedirect: vi.fn<AuthClient['logoutRedirect']>(async (request) => {
      state.accounts = state.accounts.filter((item) => item.homeAccountId !== request?.account?.homeAccountId)
      state.active = null
      emit(EventType.LOGOUT_SUCCESS, request ?? null)
    }),
    clearCache: vi.fn<AuthClient['clearCache']>(async () => {
      state.accounts = []
      state.active = null
      emit(EventType.LOGOUT_SUCCESS)
    }),
    emit,
  }
  return fake
}

function mockStorage(remember = false) {
  let onCacheChange = () => {}
  let onLogout = () => {}
  let remembered = remember
  let session: RememberedLoginState = { status: 'missing' }
  let silentRecovery = false
  const cleanup = vi.fn()
  const storage = {
    get remembered() { return remembered },
    get rememberedSession() { return session },
    set rememberedSession(value: RememberedLoginState) { session = value },
    readRememberDevice: vi.fn(() => remembered),
    saveRememberDevice: vi.fn((value: boolean) => { remembered = value; if (!value) session = { status: 'missing' } }),
    assertAvailable: vi.fn((_remember: boolean) => {}),
    readRememberedSession: vi.fn(() => session),
    saveRememberedSession: vi.fn((user: AccountInfo) => { session = { status: 'active', account: user, expiresAt: Date.now() + REMEMBERED_LOGIN_MS } }),
    clearRememberedSession: vi.fn(() => { session = { status: 'expired' } }),
    beginSilentRecovery: vi.fn(() => { if (silentRecovery) return false; silentRecovery = true; return true }),
    clearSilentRecovery: vi.fn(() => { silentRecovery = false }),
    cleanup,
    subscribe: vi.fn<AuthStorage['subscribe']>((cache, logout) => {
      onCacheChange = cache
      onLogout = logout
      return cleanup
    }),
    broadcastLogout: vi.fn(() => { session = { status: 'expired' }; silentRecovery = false }),
    cacheChanged: () => onCacheChange(),
    signedOutElsewhere: () => onLogout(),
  }
  return storage
}

const disposals: Array<() => void> = []
afterEach(() => { disposals.splice(0).forEach((dispose) => dispose()) })

function setup(clients = [mockClient()], storage = mockStorage(), configurationError = false) {
  let index = 0
  const createClient = vi.fn((_remember: boolean): AuthClient => clients[index++] ?? mockClient())
  const onClientChange = vi.fn()
  const controller = createAuthController({ createClient, storage, apiScope: scope, configurationError, onClientChange })
  disposals.push(controller.dispose)
  return { controller, createClient, onClientChange, storage, client: clients[0] }
}

describe('30-day remembered-device restoration', () => {
  function rememberedStorage() {
    const storage = mockStorage(true)
    storage.rememberedSession = { status: 'active', account, expiresAt: Date.now() + REMEMBERED_LOGIN_MS }
    return storage
  }

  it('restores a remembered identity through prompt-free top-level SSO when the browser cache has disappeared', async () => {
    const storage = rememberedStorage()
    const client = mockClient([])
    const { controller } = setup([client], storage)
    await controller.initializeAuth()
    expect(client.loginRedirect).toHaveBeenCalledWith(expect.objectContaining({ loginHint: account.username, prompt: 'none' }))
    expect(controller.getAuthSnapshot()).toMatchObject({ phase: 'loading', account: null })
    expect(storage.saveRememberedSession).not.toHaveBeenCalled()
    const returned = mockClient()
    returned.handleRedirectPromise.mockResolvedValue({ ...result(), state: client.loginRedirect.mock.calls[0][0]?.state })
    const restored = setup([returned], storage).controller
    await restored.initializeAuth()
    expect(restored.getAuthSnapshot()).toMatchObject({ phase: 'ready', account })
    expect(storage.saveRememberedSession).toHaveBeenCalledWith(account)
  })

  it('validates a remembered cached identity with a real silent token request before restoring the workspace', async () => {
    const storage = rememberedStorage()
    const client = mockClient()
    const pending = deferred<AuthenticationResult>()
    client.acquireTokenSilent.mockReturnValue(pending.promise)
    const { controller } = setup([client], storage)
    const restoring = controller.initializeAuth()
    await vi.waitFor(() => expect(client.acquireTokenSilent).toHaveBeenCalledOnce())
    expect(controller.getAuthSnapshot().phase).toBe('loading')
    expect(storage.saveRememberedSession).not.toHaveBeenCalled()
    pending.resolve(result())
    await restoring
    expect(controller.getAuthSnapshot()).toMatchObject({ phase: 'ready', account })
    expect(storage.saveRememberedSession).toHaveBeenCalledOnce()
  })

  it('uses at most one prompt-free top-level recovery if browser iframe SSO is unavailable', async () => {
    const storage = rememberedStorage()
    const first = mockClient([])
    const controller = setup([first], storage).controller
    await controller.initializeAuth()
    expect(first.loginRedirect).toHaveBeenCalledWith(expect.objectContaining({
      loginHint: account.username, prompt: 'none', scopes: ['openid', 'profile', 'email', scope],
      state: expect.stringContaining('aibookkeeper-remembered:'),
    }))
    expect(controller.getAuthSnapshot()).toMatchObject({ phase: 'loading', account: null })
    const second = mockClient([])
    const reloaded = setup([second], storage).controller
    await expect(reloaded.initializeAuth()).rejects.toMatchObject({ code: 'interaction' })
    expect(second.loginRedirect).not.toHaveBeenCalled()
    expect(reloaded.getAuthSnapshot().account).toBeNull()
  })

  it('binds the automatic redirect response to the remembered account rather than silently accepting another user', async () => {
    const storage = rememberedStorage()
    const first = mockClient([])
    await setup([first], storage).controller.initializeAuth()
    const state = first.loginRedirect.mock.calls[0][0]?.state
    const wrong = mockClient([otherAccount], otherAccount)
    wrong.handleRedirectPromise.mockResolvedValue({ ...result(otherAccount), state })
    const controller = setup([wrong], storage).controller
    await expect(controller.initializeAuth()).rejects.toMatchObject({ code: 'changed' })
    expect(controller.getAuthSnapshot().account).toBeNull()
    const correct = mockClient()
    correct.handleRedirectPromise.mockResolvedValue({ ...result(), state })
    await setup([correct], storage).controller.initializeAuth()
    expect(storage.clearSilentRecovery).toHaveBeenCalled()
    expect(storage.saveRememberedSession).toHaveBeenLastCalledWith(account)
  })

  it('rejects an automatic redirect response after logout even across a new page/controller', async () => {
    const storage = rememberedStorage()
    const first = mockClient([])
    await setup([first], storage).controller.initializeAuth()
    const state = first.loginRedirect.mock.calls[0][0]?.state
    storage.clearRememberedSession()
    const returned = mockClient()
    returned.handleRedirectPromise.mockResolvedValue({ ...result(), state })
    const controller = setup([returned], storage).controller
    await expect(controller.initializeAuth()).rejects.toMatchObject({ code: 'changed' })
    expect(returned.active).toBeNull()
    expect(controller.getAuthSnapshot().account).toBeNull()
    expect(storage.saveRememberedSession).not.toHaveBeenCalled()
  })

  it('does not revive an expired local period or extend it after a failed Microsoft request', async () => {
    const expired = rememberedStorage()
    expired.rememberedSession = { status: 'expired' }
    const client = mockClient()
    const controller = setup([client], expired).controller
    await controller.initializeAuth()
    expect(controller.getAuthSnapshot().account).toBeNull()
    expect(client.acquireTokenSilent).not.toHaveBeenCalled()
    expect(expired.saveRememberedSession).not.toHaveBeenCalled()
    const denied = rememberedStorage()
    const offline = mockClient()
    offline.acquireTokenSilent.mockRejectedValue(new TypeError('offline'))
    const failed = setup([offline], denied).controller
    await expect(failed.initializeAuth()).rejects.toBeInstanceOf(AuthServiceError)
    expect(denied.saveRememberedSession).not.toHaveBeenCalled()
    expect(offline.loginRedirect).not.toHaveBeenCalled()
  })

  it('expires an active remembered tab on recheck and prevents cached tokens from bypassing the local boundary', async () => {
    const storage = rememberedStorage()
    const { controller, client } = setup([mockClient()], storage)
    await controller.initializeAuth()
    client.acquireTokenSilent.mockClear()
    storage.rememberedSession = { status: 'expired' }
    storage.cacheChanged()
    expect(controller.getAuthSnapshot().account).toBeNull()
    await expect(controller.getAccessToken(account)).rejects.toMatchObject({ code: 'changed' })
    expect(client.acquireTokenSilent).not.toHaveBeenCalled()
  })

  it('cannot restore a remembered identity after a cross-tab logout overtakes SSO', async () => {
    const storage = rememberedStorage()
    const client = mockClient([])
    const pending = deferred<void>()
    client.loginRedirect.mockReturnValue(pending.promise)
    const controller = setup([client], storage).controller
    const restoring = controller.initializeAuth()
    const rejected = expect(restoring).rejects.toMatchObject({ code: 'changed' })
    await vi.waitFor(() => expect(client.loginRedirect).toHaveBeenCalledOnce())
    storage.signedOutElsewhere()
    pending.resolve(undefined)
    await rejected
    expect(controller.getAuthSnapshot().account).toBeNull()
    expect(storage.saveRememberedSession).not.toHaveBeenCalled()
  })

  it('renews an expired remembered token through a single prompt-free redirect without sending an API token first', async () => {
    const storage = rememberedStorage()
    const client = mockClient()
    const controller = setup([client], storage).controller
    await controller.initializeAuth()
    client.acquireTokenSilent.mockRejectedValue(new InteractionRequiredAuthError('login_required'))
    const first = controller.getAccessToken(account)
    expect(controller.getAccessToken(account)).toBe(first)
    await expect(first).rejects.toMatchObject({ code: 'busy' })
    expect(client.acquireTokenRedirect).toHaveBeenCalledOnce()
    expect(client.acquireTokenRedirect).toHaveBeenCalledWith(expect.objectContaining({ account, scopes: [scope], prompt: 'none' }))
    expect(controller.getAuthSnapshot().phase).toBe('loading')
    expect(client.logoutRedirect).not.toHaveBeenCalled()
  })

  it('never promotes server-rejected tokens or explicit retries into an automatic remembered redirect', async () => {
    const storage = rememberedStorage()
    const client = mockClient()
    const controller = setup([client], storage).controller
    await controller.initializeAuth()
    controller.notifyApiUnauthorized(controller.getAuthSnapshot())
    client.acquireTokenSilent.mockRejectedValue(new InteractionRequiredAuthError('login_required'))
    await expect(controller.retryAuthentication()).rejects.toMatchObject({ code: 'interaction' })
    expect(client.acquireTokenSilent).toHaveBeenLastCalledWith({
      account, scopes: [scope], forceRefresh: true, cacheLookupPolicy: CacheLookupPolicy.RefreshToken,
    })
    expect(client.acquireTokenRedirect).not.toHaveBeenCalled()
    expect(client.loginRedirect).not.toHaveBeenCalled()
  })
})

describe('auth initialization and account events', () => {
  it('coalesces initialization, awaits redirects and preserves the selected account rather than the first cache entry', async () => {
    const client = mockClient([otherAccount, account], account)
    const initialize = deferred<void>()
    client.initialize.mockReturnValue(initialize.promise)
    const { controller } = setup([client])
    const first = controller.initializeAuth()
    expect(controller.initializeAuth()).toBe(first)
    expect(controller.getAuthSnapshot().phase).toBe('loading')
    await vi.waitFor(() => expect(client.initialize).toHaveBeenCalledTimes(1))
    expect(client.handleRedirectPromise).not.toHaveBeenCalled()
    initialize.resolve(undefined)
    await first
    await controller.initializeAuth()
    expect(client.initialize).toHaveBeenCalledTimes(1)
    expect(client.handleRedirectPromise).toHaveBeenCalledTimes(1)
    expect(client.addEventCallback).toHaveBeenCalledTimes(1)
    expect(controller.getAuthSnapshot()).toMatchObject({ phase: 'ready', account })
  })

  it('restores an explicit redirect result but never guesses a cached account without an active selection', async () => {
    const noActive = mockClient([account, otherAccount], null)
    const first = setup([noActive]).controller
    await first.initializeAuth()
    expect(first.getAuthSnapshot().account).toBeNull()
    const redirect = mockClient([account, otherAccount], otherAccount)
    redirect.handleRedirectPromise.mockResolvedValue(result(account))
    const second = setup([redirect]).controller
    await second.initializeAuth()
    expect(second.getAuthSnapshot().account).toEqual(account)
    expect(redirect.active).toEqual(account)
  })

  it.each(['initialize', 'handleRedirectPromise'] as const)('recovers from a failed %s using a new instance and removes stale callbacks', async (method) => {
    const broken = mockClient()
    broken[method].mockRejectedValue(new Error('raw diagnostic that must not reach the UI'))
    const replacement = mockClient()
    const { controller, createClient, onClientChange } = setup([broken, replacement])
    await expect(controller.initializeAuth()).rejects.toMatchObject({ name: 'AuthServiceError', code: 'initialization' })
    expect(controller.getAuthSnapshot()).toMatchObject({ phase: 'error', account: null })
    expect(controller.getAuthSnapshot().message).not.toContain('raw diagnostic')
    expect(broken.removeEventCallback).toHaveBeenCalledOnce()
    expect(broken.callbacks.size).toBe(0)
    await controller.retryAuthentication()
    expect(createClient).toHaveBeenCalledTimes(2)
    expect(onClientChange).toHaveBeenLastCalledWith(replacement)
    expect(controller.getAuthSnapshot()).toMatchObject({ phase: 'ready', account })
    expect(replacement.acquireTokenSilent).toHaveBeenCalledOnce()
    expect(replacement.acquireTokenRedirect).not.toHaveBeenCalled()
  })

  it('surfaces configuration failures without constructing a client or exposing raw configuration', async () => {
    const { controller, createClient } = setup(undefined, undefined, true)
    expect(controller.getAuthSnapshot()).toMatchObject({ phase: 'error', rememberDevice: false, account: null })
    await expect(controller.initializeAuth()).rejects.toMatchObject({ code: 'configuration' })
    await expect(controller.retryAuthentication()).rejects.toBeInstanceOf(AuthServiceError)
    expect(createClient).not.toHaveBeenCalled()
  })

  it('handles real MSAL 5.9 direct LOGIN_SUCCESS and AuthenticationResult account payloads', async () => {
    const { controller, client } = setup([mockClient([])])
    await controller.initializeAuth()
    expect(EventType.LOGIN_SUCCESS).toBe('msal:loginSuccess')
    client.accounts = [account]
    client.emit(EventType.LOGIN_SUCCESS, account)
    expect(controller.getAuthSnapshot()).toMatchObject({ phase: 'ready', account })
    const renamed = { ...account, name: 'Updated fixture' }
    client.emit(EventType.ACQUIRE_TOKEN_SUCCESS, result(renamed))
    expect(controller.getAuthSnapshot().account?.name).toBe('Updated fixture')
    client.emit(EventType.LOGIN_SUCCESS, result(account))
    expect(controller.getAuthSnapshot().account).toEqual(account)
  })

  it('keeps snapshot references stable and notifies subscribers only on real changes', async () => {
    const { controller, client } = setup()
    await controller.initializeAuth()
    const original = controller.getAuthSnapshot()
    const listener = vi.fn()
    const unsubscribe = controller.subscribeAuth(listener)
    expect(controller.getAuthSnapshot()).toBe(original)
    client.emit(EventType.LOGIN_SUCCESS, { ...account })
    await controller.getAccessToken({ ...account })
    expect(controller.getAuthSnapshot()).toBe(original)
    expect(listener).not.toHaveBeenCalled()
    client.emit(EventType.LOGIN_SUCCESS, { ...account, name: 'Changed' })
    expect(controller.getAuthSnapshot()).not.toBe(original)
    expect(listener).toHaveBeenCalledOnce()
    unsubscribe()
    client.emit(EventType.LOGIN_SUCCESS, account)
    expect(listener).toHaveBeenCalledOnce()
  })

  it('cleans up client and browser subscriptions when disposed', async () => {
    const { controller, client, storage } = setup()
    await controller.initializeAuth()
    const listener = vi.fn()
    controller.subscribeAuth(listener)
    controller.dispose()
    expect(client.callbacks.size).toBe(0)
    expect(storage.cleanup).toHaveBeenCalledOnce()
    client.emit(EventType.LOGIN_SUCCESS, otherAccount)
    expect(listener).not.toHaveBeenCalled()
    await expect(controller.initializeAuth()).rejects.toMatchObject({ code: 'changed' })
  })

  it('does not restore an account when sign-out wins a race with initialization', async () => {
    const { controller, client, storage } = setup()
    const redirect = deferred<AuthenticationResult | null>()
    client.handleRedirectPromise.mockReturnValue(redirect.promise)
    const initializing = controller.initializeAuth()
    const cancelled = expect(initializing).rejects.toMatchObject({ code: 'changed', status: 401 })
    await vi.waitFor(() => expect(client.handleRedirectPromise).toHaveBeenCalledOnce())
    storage.signedOutElsewhere()
    redirect.resolve(result())
    await cancelled
    expect(controller.getAuthSnapshot().account).toBeNull()
    await controller.retryAuthentication()
    expect(controller.getAuthSnapshot()).toMatchObject({ account: null, phase: 'ready' })
    expect(client.acquireTokenSilent).not.toHaveBeenCalled()
  })
})

describe('silent acquisition and explicit recovery', () => {
  it('coalesces the entire per-account request including initialization and publishes a typed interaction requirement without redirecting', async () => {
    const { controller, client } = setup()
    const silent = deferred<AuthenticationResult>()
    client.acquireTokenSilent.mockReturnValue(silent.promise)
    const first = controller.getAccessToken(account)
    const second = controller.getAccessToken({ ...account })
    expect(second).toBe(first)
    const rejected = expect(first).rejects.toMatchObject({ code: 'interaction', status: 401 })
    await vi.waitFor(() => expect(client.acquireTokenSilent).toHaveBeenCalledOnce())
    silent.reject(new InteractionRequiredAuthError('login_required', 'raw diagnostic'))
    await rejected
    expect(client.initialize).toHaveBeenCalledOnce()
    expect(controller.getAuthSnapshot()).toMatchObject({ account, phase: 'needs-interaction' })
    expect(controller.getAuthSnapshot().message).not.toContain('raw diagnostic')
    await expect(controller.getAccessToken(account)).rejects.toMatchObject({ status: 401 })
    expect(client.acquireTokenSilent).toHaveBeenCalledOnce()
    expect(client.loginRedirect).not.toHaveBeenCalled()
    expect(client.acquireTokenRedirect).not.toHaveBeenCalled()
    expect(client.logoutRedirect).not.toHaveBeenCalled()
  })

  it('coalesces successful requests without retaining a separate long-lived access-token cache', async () => {
    const { controller, client } = setup()
    await controller.initializeAuth()
    const first = controller.getAccessToken(account)
    expect(controller.getAccessToken({ ...account })).toBe(first)
    await expect(first).resolves.toBe('synthetic-access-token')
    await controller.getAccessToken(account)
    expect(client.acquireTokenSilent).toHaveBeenCalledTimes(2)
    expect(client.acquireTokenSilent).toHaveBeenLastCalledWith({ account, scopes: [scope] })
  })

  it('fails closed on connection errors without signing out, and coalesces explicit silent retries', async () => {
    const { controller, client } = setup()
    await controller.initializeAuth()
    client.acquireTokenSilent.mockRejectedValueOnce(new TypeError('raw network diagnostic'))
    await expect(controller.getAccessToken(account)).rejects.toMatchObject({ code: 'connection', status: 503 })
    expect(controller.getAuthSnapshot()).toMatchObject({ account, phase: 'error' })
    expect(controller.getAuthSnapshot().message).not.toContain('raw network')
    await expect(controller.getAccessToken(account)).rejects.toMatchObject({ code: 'connection' })
    expect(client.acquireTokenSilent).toHaveBeenCalledOnce()
    const retried = controller.retryAuthentication()
    expect(controller.retryAuthentication()).toBe(retried)
    await retried
    expect(controller.getAuthSnapshot()).toMatchObject({ account, phase: 'ready', message: null })
    expect(client.acquireTokenSilent).toHaveBeenCalledTimes(2)
    expect(client.acquireTokenRedirect).not.toHaveBeenCalled()
    expect(client.loginRedirect).not.toHaveBeenCalled()
    expect(client.logoutRedirect).not.toHaveBeenCalled()
  })

  it('keeps failed explicit silent retries recoverable and never promotes them to redirects', async () => {
    const { controller, client } = setup()
    await controller.initializeAuth()
    client.acquireTokenSilent.mockRejectedValue(new InteractionRequiredAuthError('login_required'))
    await expect(controller.getAccessToken(account)).rejects.toMatchObject({ status: 401 })
    await expect(controller.retryAuthentication()).rejects.toMatchObject({ status: 401 })
    expect(controller.getAuthSnapshot()).toMatchObject({ account, phase: 'needs-interaction' })
    client.acquireTokenSilent.mockRejectedValue(new TypeError('offline'))
    await expect(controller.retryAuthentication()).rejects.toMatchObject({ status: 503 })
    expect(controller.getAuthSnapshot()).toMatchObject({ account, phase: 'error' })
    expect(client.acquireTokenRedirect).not.toHaveBeenCalled()
    expect(client.logoutRedirect).not.toHaveBeenCalled()
  })

  it('coalesces explicit reauthentication and preserves hosted SSO rather than logging out first', async () => {
    const { controller, client } = setup()
    await controller.initializeAuth()
    const redirect = deferred<void>()
    client.acquireTokenRedirect.mockReturnValue(redirect.promise)
    const first = controller.reauthenticate(account)
    expect(controller.reauthenticate({ ...account })).toBe(first)
    await vi.waitFor(() => expect(client.acquireTokenRedirect).toHaveBeenCalledOnce())
    expect(client.acquireTokenRedirect).toHaveBeenCalledWith({ account, scopes: [scope] })
    expect(controller.getAuthSnapshot()).toMatchObject({ account, phase: 'loading' })
    expect(client.logoutRedirect).not.toHaveBeenCalled()
    redirect.resolve(undefined)
    await first
    expect(controller.reauthenticate(account)).toBe(first)
    expect(client.acquireTokenRedirect).toHaveBeenCalledOnce()
    client.emit(EventType.RESTORE_FROM_BFCACHE)
    expect(controller.getAuthSnapshot().phase).toBe('needs-interaction')
    await controller.reauthenticate(account)
    expect(client.acquireTokenRedirect).toHaveBeenCalledTimes(2)
  })

  it('releases a failed interactive guard for an explicit retry and sanitizes its error', async () => {
    const { controller, client } = setup()
    await controller.initializeAuth()
    client.acquireTokenRedirect.mockRejectedValueOnce(new Error('raw redirect diagnostic'))
    await expect(controller.reauthenticate(account)).rejects.toMatchObject({ code: 'redirect' })
    expect(controller.getAuthSnapshot()).toMatchObject({ account, phase: 'error' })
    expect(controller.getAuthSnapshot().message).not.toContain('raw redirect')
    await controller.reauthenticate(account)
    expect(client.acquireTokenRedirect).toHaveBeenCalledTimes(2)
    expect(client.logoutRedirect).not.toHaveBeenCalled()
  })

  it('does not launch an interactive redirect when storage is denied and allows retry after access is restored', async () => {
    const { controller, client, storage } = setup()
    await controller.initializeAuth()
    storage.assertAvailable.mockImplementationOnce(() => { throw new AuthStorageError() })
    await expect(controller.reauthenticate(account)).rejects.toMatchObject({ code: 'storage' })
    expect(controller.getAuthSnapshot()).toMatchObject({ account, phase: 'error' })
    expect(client.acquireTokenRedirect).not.toHaveBeenCalled()
    await controller.reauthenticate(account)
    expect(client.acquireTokenRedirect).toHaveBeenCalledOnce()
    expect(client.logoutRedirect).not.toHaveBeenCalled()
  })

  it('rejects another account before requesting a token and rejects mismatched token results', async () => {
    const { controller, client } = setup()
    await controller.initializeAuth()
    await expect(controller.getAccessToken(otherAccount)).rejects.toMatchObject({ code: 'changed', status: 401 })
    expect(client.acquireTokenSilent).not.toHaveBeenCalled()
    client.acquireTokenSilent.mockResolvedValue(result(otherAccount))
    await expect(controller.getAccessToken(account)).rejects.toMatchObject({ code: 'changed', status: 401 })
    expect(controller.getAuthSnapshot()).toMatchObject({ account, phase: 'error' })
  })
})

describe('session invalidation and races', () => {
  it('clears private state immediately on logout and rejects an outstanding token before clearing MSAL cache', async () => {
    const client = mockClient([account, otherAccount], account)
    const { controller, storage } = setup([client])
    await controller.initializeAuth()
    const silent = deferred<AuthenticationResult>()
    client.acquireTokenSilent.mockReturnValue(silent.promise)
    const token = controller.getAccessToken(account)
    const stale = expect(token).rejects.toMatchObject({ code: 'changed', status: 401 })
    await vi.waitFor(() => expect(client.acquireTokenSilent).toHaveBeenCalledOnce())
    const logout = controller.logout(account)
    expect(controller.logout(account)).toBe(logout)
    expect(controller.getAuthSnapshot().account).toBeNull()
    expect(client.active).toBeNull()
    expect(storage.broadcastLogout).toHaveBeenCalledOnce()
    client.emit(EventType.ACQUIRE_TOKEN_SUCCESS, result(account))
    silent.resolve(result())
    await stale
    await logout
    expect(client.logoutRedirect).toHaveBeenCalledOnce()
    expect(client.accounts).toEqual([otherAccount])
    await controller.retryAuthentication()
    expect(controller.getAuthSnapshot()).toMatchObject({ account: null, phase: 'ready' })
    expect(client.acquireTokenSilent).toHaveBeenCalledOnce()
  })

  it('never restores cached accounts or late login events after cross-tab logout', async () => {
    const { controller, client, storage } = setup([mockClient([account, otherAccount], account)])
    await controller.initializeAuth()
    client.emit(EventType.LOGOUT_SUCCESS, { account })
    expect(controller.getAuthSnapshot().account).toBeNull()
    expect(client.active).toBeNull()
    client.emit(EventType.LOGIN_SUCCESS, otherAccount)
    client.emit(EventType.ACQUIRE_TOKEN_SUCCESS, result(account))
    await controller.retryAuthentication()
    expect(controller.getAuthSnapshot().account).toBeNull()
    expect(client.acquireTokenSilent).not.toHaveBeenCalled()
    storage.signedOutElsewhere()
    expect(controller.getAuthSnapshot().account).toBeNull()
    expect(storage.broadcastLogout).not.toHaveBeenCalled()
  })

  it('reconciles cross-tab cache removal and active-account changes without choosing a different cached user', async () => {
    const first = setup([mockClient([account, otherAccount], account)])
    await first.controller.initializeAuth()
    first.client.accounts = [otherAccount]
    first.client.active = null
    first.storage.cacheChanged()
    expect(first.controller.getAuthSnapshot().account).toBeNull()
    const second = setup([mockClient([account, otherAccount], account)])
    await second.controller.initializeAuth()
    second.client.active = otherAccount
    second.client.emit(EventType.ACTIVE_ACCOUNT_CHANGED)
    expect(second.controller.getAuthSnapshot().account).toBeNull()
    await expect(second.controller.getAccessToken(account)).rejects.toMatchObject({ status: 401 })
    expect(second.client.acquireTokenSilent).not.toHaveBeenCalled()
  })

  it('checks account membership again after a silent result, even if a cross-tab event was missed', async () => {
    const { controller, client } = setup()
    await controller.initializeAuth()
    const silent = deferred<AuthenticationResult>()
    client.acquireTokenSilent.mockReturnValue(silent.promise)
    const token = controller.getAccessToken(account)
    const stale = expect(token).rejects.toMatchObject({ status: 401 })
    await vi.waitFor(() => expect(client.acquireTokenSilent).toHaveBeenCalledOnce())
    client.accounts = []
    silent.resolve(result())
    await stale
    expect(controller.getAuthSnapshot().account).toBeNull()
  })

  it('rejects a token when logout runs in another continuation of the same MSAL result', async () => {
    const { controller, client, storage } = setup()
    await controller.initializeAuth()
    const silent = deferred<AuthenticationResult>()
    client.acquireTokenSilent.mockReturnValue(silent.promise)
    const token = controller.getAccessToken(account)
    const stale = expect(token).rejects.toMatchObject({ code: 'changed', status: 401 })
    await vi.waitFor(() => expect(client.acquireTokenSilent).toHaveBeenCalledOnce())
    void silent.promise.then(() => storage.signedOutElsewhere())
    silent.resolve(result())
    await stale
    expect(controller.getAuthSnapshot().account).toBeNull()
  })

  it('keeps logout failures fail-closed and does not reselect another cached account on retry', async () => {
    const { controller, client } = setup([mockClient([account, otherAccount], account)])
    await controller.initializeAuth()
    client.logoutRedirect.mockRejectedValueOnce(new Error('raw logout diagnostic'))
    await expect(controller.logout(account)).rejects.toMatchObject({ code: 'logout' })
    expect(controller.getAuthSnapshot()).toMatchObject({ account: null, phase: 'error' })
    await controller.retryAuthentication()
    expect(controller.getAuthSnapshot()).toMatchObject({ account: null, phase: 'ready' })
    expect(client.acquireTokenSilent).not.toHaveBeenCalled()
  })

  it('cancels a queued login when the user signs out before the interaction starts', async () => {
    const { controller, client } = setup()
    await controller.initializeAuth()
    const login = controller.login()
    const cancelled = expect(login).rejects.toMatchObject({ status: 401 })
    await controller.logout(account)
    await cancelled
    expect(client.loginRedirect).not.toHaveBeenCalled()
    expect(controller.getAuthSnapshot().account).toBeNull()
  })
})

describe('API-server unauthorized notification', () => {
  it('publishes a recoverable state once, without signing out or starting another request', async () => {
    const { controller, client } = setup()
    await controller.initializeAuth()
    const requestSnapshot = controller.getAuthSnapshot()
    const listener = vi.fn()
    controller.subscribeAuth(listener)
    controller.notifyApiUnauthorized(requestSnapshot)
    const recovery = controller.getAuthSnapshot()
    expect(recovery).toMatchObject({ account, phase: 'needs-interaction' })
    expect(recovery.account).toBe(requestSnapshot.account)
    controller.notifyApiUnauthorized(requestSnapshot)
    expect(controller.getAuthSnapshot()).toBe(recovery)
    expect(listener).toHaveBeenCalledOnce()
    await expect(controller.getAccessToken(account)).rejects.toMatchObject({ code: 'interaction', status: 401 })
    expect(client.acquireTokenSilent).not.toHaveBeenCalled()
    expect(client.acquireTokenRedirect).not.toHaveBeenCalled()
    expect(client.logoutRedirect).not.toHaveBeenCalled()
  })

  it('forces a fresh token only on explicit retry after a server 401, then returns to normal cache use', async () => {
    const { controller, client } = setup()
    await controller.initializeAuth()
    const requestSnapshot = controller.getAuthSnapshot()
    controller.notifyApiUnauthorized(requestSnapshot)
    await controller.retryAuthentication()
    expect(client.acquireTokenSilent).toHaveBeenLastCalledWith({ account, scopes: [scope], forceRefresh: true })
    const recovered = controller.getAuthSnapshot()
    expect(recovered).toMatchObject({ account, phase: 'ready' })
    controller.notifyApiUnauthorized(requestSnapshot)
    expect(controller.getAuthSnapshot()).toBe(recovered)
    await controller.getAccessToken(account)
    expect(client.acquireTokenSilent).toHaveBeenLastCalledWith({ account, scopes: [scope] })
    expect(client.acquireTokenRedirect).not.toHaveBeenCalled()
  })

  it('ignores fabricated or stale request snapshots, including responses received after logout', async () => {
    const { controller } = setup()
    const startup = controller.getAuthSnapshot()
    controller.notifyApiUnauthorized(startup)
    expect(controller.getAuthSnapshot()).toBe(startup)
    await controller.initializeAuth()
    const requestSnapshot = controller.getAuthSnapshot()
    controller.notifyApiUnauthorized({ ...requestSnapshot })
    expect(controller.getAuthSnapshot()).toBe(requestSnapshot)
    await controller.logout(account)
    const signedOut = controller.getAuthSnapshot()
    controller.notifyApiUnauthorized(requestSnapshot)
    expect(controller.getAuthSnapshot()).toBe(signedOut)
    expect(signedOut.account).toBeNull()
  })

  it('invalidates pending silent results so they cannot undo a server-401 recovery gate', async () => {
    const { controller, client } = setup()
    await controller.initializeAuth()
    const requestSnapshot = controller.getAuthSnapshot()
    const silent = deferred<AuthenticationResult>()
    client.acquireTokenSilent.mockReturnValue(silent.promise)
    const token = controller.getAccessToken(account)
    const stale = expect(token).rejects.toMatchObject({ code: 'changed', status: 401 })
    await vi.waitFor(() => expect(client.acquireTokenSilent).toHaveBeenCalledOnce())
    controller.notifyApiUnauthorized(requestSnapshot)
    silent.resolve(result())
    await stale
    client.emit(EventType.ACQUIRE_TOKEN_SUCCESS, result())
    expect(controller.getAuthSnapshot()).toMatchObject({ account, phase: 'needs-interaction' })
    expect(client.acquireTokenRedirect).not.toHaveBeenCalled()
  })

  it('retains the fresh-token requirement after a failed explicit retry without starting automatic retries', async () => {
    const { controller, client } = setup()
    await controller.initializeAuth()
    controller.notifyApiUnauthorized(controller.getAuthSnapshot())
    client.acquireTokenSilent.mockRejectedValueOnce(new TypeError('offline'))
    await expect(controller.retryAuthentication()).rejects.toMatchObject({ code: 'connection', status: 503 })
    expect(controller.getAuthSnapshot()).toMatchObject({ account, phase: 'error' })
    expect(client.acquireTokenSilent).toHaveBeenCalledOnce()
    await controller.retryAuthentication()
    expect(client.acquireTokenSilent).toHaveBeenLastCalledWith({ account, scopes: [scope], forceRefresh: true })
    expect(controller.getAuthSnapshot()).toMatchObject({ account, phase: 'ready' })
    expect(client.acquireTokenRedirect).not.toHaveBeenCalled()
    expect(client.logoutRedirect).not.toHaveBeenCalled()
  })
})

describe('trusted-device cache selection', () => {
  it('defaults to session storage and preserves the original login scopes for login()', async () => {
    const { controller, createClient, client, storage } = setup([mockClient([])])
    const login = controller.login()
    expect(controller.login()).toBe(login)
    await login
    expect(createClient).toHaveBeenCalledWith(false)
    expect(storage.saveRememberDevice).toHaveBeenCalledWith(false)
    expect(storage.saveRememberDevice.mock.invocationCallOrder[0]).toBeLessThan(client.loginRedirect.mock.invocationCallOrder[0])
    expect(client.loginRedirect).toHaveBeenCalledWith({ scopes: ['openid', 'profile', 'email', scope] })
  })

  it('honors a remembered explicit choice on the next initialization', async () => {
    const { controller, createClient, storage } = setup([mockClient([])], mockStorage(true))
    await controller.initializeAuth()
    expect(createClient).toHaveBeenCalledWith(true)
    expect(controller.getAuthSnapshot().rememberDevice).toBe(true)
    await controller.login()
    expect(storage.saveRememberDevice).toHaveBeenCalledWith(true)
    expect(createClient).toHaveBeenCalledOnce()
  })

  it.each([true, false])('replaces the cache instance only after saving the explicit choice %s and detaches old events', async (remember) => {
    const old = mockClient([])
    const next = mockClient([otherAccount])
    const { controller, createClient, storage } = setup([old, next], mockStorage(!remember))
    await controller.initializeAuth()
    const lateCallback = [...old.callbacks.values()][0]
    await controller.login(remember)
    expect(storage.saveRememberDevice).toHaveBeenCalledWith(remember)
    expect(old.clearCache).toHaveBeenCalledOnce()
    expect(old.logoutRedirect).not.toHaveBeenCalled()
    expect(old.callbacks.size).toBe(0)
    expect(createClient).toHaveBeenLastCalledWith(remember)
    expect(next.loginRedirect).toHaveBeenCalledOnce()
    expect(controller.getAuthSnapshot()).toMatchObject({ rememberDevice: remember, account: null, phase: 'loading' })
    lateCallback({ eventType: EventType.LOGIN_SUCCESS, payload: otherAccount, interactionType: null, error: null, correlationId: '', timestamp: 0 })
    expect(controller.getAuthSnapshot().account).toBeNull()
  })

  it('invalidates outstanding tokens before a cache switch and waits before clearing the old cache', async () => {
    const old = mockClient()
    const next = mockClient([])
    const { controller } = setup([old, next])
    await controller.initializeAuth()
    const silent = deferred<AuthenticationResult>()
    old.acquireTokenSilent.mockReturnValue(silent.promise)
    const token = controller.getAccessToken(account)
    const stale = expect(token).rejects.toMatchObject({ status: 401 })
    await vi.waitFor(() => expect(old.acquireTokenSilent).toHaveBeenCalledOnce())
    const login = controller.login(true)
    await vi.waitFor(() => expect(controller.getAuthSnapshot().rememberDevice).toBe(true))
    expect(old.clearCache).not.toHaveBeenCalled()
    silent.resolve(result())
    await stale
    await login
    expect(old.clearCache).toHaveBeenCalledOnce()
    expect(next.loginRedirect).toHaveBeenCalledOnce()
    expect(controller.getAuthSnapshot().account).toBeNull()
  })

  it('does not claim persistence or redirect when preference writes are denied; explicit retry can succeed', async () => {
    const old = mockClient([])
    const next = mockClient([])
    const { controller, storage } = setup([old, next])
    await controller.initializeAuth()
    storage.saveRememberDevice.mockImplementationOnce(() => { throw new AuthStorageError() })
    await expect(controller.login(true)).rejects.toMatchObject({ code: 'storage' })
    expect(controller.getAuthSnapshot()).toMatchObject({ phase: 'error', rememberDevice: false })
    expect(old.clearCache).not.toHaveBeenCalled()
    expect(old.loginRedirect).not.toHaveBeenCalled()
    expect(next.loginRedirect).not.toHaveBeenCalled()
    await controller.login(true)
    expect(controller.getAuthSnapshot().rememberDevice).toBe(true)
    expect(next.loginRedirect).toHaveBeenCalledOnce()
  })

  it('fails safely when storage cannot be read or probed and recovers without an automatic redirect', async () => {
    const { controller, createClient, storage, client } = setup()
    storage.readRememberDevice.mockImplementationOnce(() => { throw new AuthStorageError() })
    await expect(controller.initializeAuth()).rejects.toMatchObject({ code: 'storage' })
    expect(createClient).not.toHaveBeenCalled()
    expect(controller.getAuthSnapshot()).toMatchObject({ account: null, phase: 'error', rememberDevice: false })
    await controller.retryAuthentication()
    expect(controller.getAuthSnapshot().phase).toBe('ready')
    storage.assertAvailable.mockImplementationOnce(() => { throw new AuthStorageError() })
    await expect(controller.login(true)).rejects.toMatchObject({ code: 'storage' })
    expect(client.loginRedirect).not.toHaveBeenCalled()
    await controller.retryAuthentication()
    expect(controller.getAuthSnapshot()).toMatchObject({ account, phase: 'ready', rememberDevice: false })
    expect(client.acquireTokenRedirect).not.toHaveBeenCalled()
  })

  it('processes existing redirect state before allowing a cache switch, including initialization recovery', async () => {
    const broken = mockClient([])
    const recovered = mockClient([])
    const trusted = mockClient([])
    broken.handleRedirectPromise.mockRejectedValueOnce(new Error('initialization failed'))
    const { controller, storage, createClient } = setup([broken, recovered, trusted])
    await expect(controller.login(true)).rejects.toMatchObject({ code: 'initialization' })
    expect(storage.saveRememberDevice).not.toHaveBeenCalled()
    expect(storage.remembered).toBe(false)
    expect(broken.loginRedirect).not.toHaveBeenCalled()
    await controller.login(true)
    expect(createClient.mock.calls.map(([remember]) => remember)).toEqual([false, false, true])
    expect(recovered.handleRedirectPromise).toHaveBeenCalledOnce()
    expect(trusted.loginRedirect).toHaveBeenCalledOnce()
    expect(storage.remembered).toBe(true)
  })

  it('rejects competing persistence choices rather than starting two redirects', async () => {
    const { controller, client, storage } = setup([mockClient([])])
    await controller.initializeAuth()
    const first = controller.login(false)
    await expect(controller.login(true)).rejects.toMatchObject({ code: 'busy', status: 401 })
    await first
    expect(storage.saveRememberDevice).toHaveBeenCalledExactlyOnceWith(false)
    expect(client.loginRedirect).toHaveBeenCalledOnce()
  })
})
