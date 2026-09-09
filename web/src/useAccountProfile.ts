import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from './api'
import {
  clearLegacyDisplayName, isProfileAbort, loadAccountProfile, normalizeDisplayName,
  profileErrorMessage, validateDisplayName,
} from './profile'
import type { AccountProfile, AccountProfileApi } from './profile'

interface ProfileScope {
  api: AccountProfileApi
  accountId: string
  active: boolean
  profile: AccountProfile | null
  loading: boolean
  saving: boolean
  error: string
  read: Promise<AccountProfile> | null
  readController: AbortController | null
  writeController: AbortController | null
}

export function useAccountProfile(api: AccountProfileApi, accountId: string) {
  const scopeRef = useRef<ProfileScope | null>(null)
  const [state, setState] = useState(() => ({
    api, accountId, profile: null as AccountProfile | null, loading: true, saving: false, error: '',
  }))
  const publish = useCallback((scope: ProfileScope) => {
    if (scope.active && scopeRef.current === scope) setState({
      api: scope.api, accountId: scope.accountId, profile: scope.profile,
      loading: scope.loading, saving: scope.saving, error: scope.error,
    })
  }, [])

  const refresh = useCallback((): Promise<AccountProfile> => {
    const scope = scopeRef.current
    if (!scope?.active || scope.api !== api || scope.accountId !== accountId) {
      return Promise.reject(new DOMException('Aborted', 'AbortError'))
    }
    if (scope.read) return scope.read
    const controller = new AbortController()
    scope.readController = controller
    scope.loading = true
    publish(scope)
    const request = loadAccountProfile(api, accountId, controller.signal).then((next) => {
      controller.signal.throwIfAborted()
      if (scope.active && (!scope.profile || next.version >= scope.profile.version)) {
        scope.profile = next
        scope.error = ''
      }
      return scope.profile ?? next
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted && !isProfileAbort(reason)) scope.error = profileErrorMessage(reason)
      throw reason
    }).finally(() => {
      if (scope.read === request) {
        scope.read = null
        scope.readController = null
        scope.loading = false
        publish(scope)
      }
    })
    scope.read = request
    return request
  }, [accountId, api, publish])

  useEffect(() => {
    const scope: ProfileScope = {
      api, accountId, active: true, profile: null, loading: true, saving: false, error: '',
      read: null, readController: null, writeController: null,
    }
    scopeRef.current = scope
    const reload = () => {
      if (document.visibilityState !== 'hidden' && !scope.saving) {
        // The request publishes its error; event handlers must not reject globally.
        void refresh().catch((reason: unknown) => {
          if (!isProfileAbort(reason)) publish(scope)
        })
      }
    }
    reload()
    const timer = window.setInterval(reload, 60_000)
    window.addEventListener('focus', reload)
    document.addEventListener('visibilitychange', reload)
    return () => {
      scope.active = false
      scope.readController?.abort()
      scope.writeController?.abort()
      scope.read = null
      window.clearInterval(timer)
      window.removeEventListener('focus', reload)
      document.removeEventListener('visibilitychange', reload)
    }
  }, [accountId, api, publish, refresh])

  const save = useCallback(async (value: string, version: number) => {
    const scope = scopeRef.current
    if (!scope?.active || scope.api !== api || scope.accountId !== accountId) throw new DOMException('Aborted', 'AbortError')
    if (!scope.profile || scope.loading || scope.error) throw new Error('请先重新读取云端资料')
    if (scope.saving) throw new Error('名称正在保存，请稍候')
    if (scope.profile.version !== version) throw new ApiError(profileErrorMessage({ status: 409 }), 409)
    const name = normalizeDisplayName(value)
    if (name && !validateDisplayName(name)) throw new Error('显示名称需要为 1 到 50 个字符')
    const controller = new AbortController()
    scope.writeController = controller
    scope.saving = true
    publish(scope)
    try {
      const saved = await api.updateAccountProfile(name || null, version, controller.signal)
      controller.signal.throwIfAborted()
      if (scope.active) {
        scope.profile = saved
        scope.error = ''
        clearLegacyDisplayName(accountId)
      }
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 409 && scope.active) await refresh()
      throw reason
    } finally {
      if (scope.writeController === controller) {
        scope.writeController = null
        scope.saving = false
        publish(scope)
      }
    }
  }, [accountId, api, publish, refresh])

  const current = state.api === api && state.accountId === accountId ? state : { profile: null, loading: true, saving: false, error: '' }
  return { profile: current.profile, loading: current.loading, saving: current.saving, error: current.error, refresh, save }
}
