import { useCallback, useEffect, useState } from 'react'
import type { BookkeeperApi } from '../api'
import { ApiError } from '../api'
import { isAbortError } from '../inventory/errors'
import type { ProjectBinding } from './types'
import type { LedgerRole } from '../types'

export function projectErrorMessage(reason: unknown) {
  if (reason instanceof ApiError) {
    if (reason.status === 401) return '登录需要更新，请重新登录后重试'
    if (reason.status === 403) return '项目或账本权限已变化，请重新读取'
    if (reason.status === 409) return '项目配置已被其他成员修改，请重新读取后再保存'
    if (reason.status === 400) return '请检查项目名称、日期和适用账本'
    if (reason.status >= 500) return '项目服务暂时不可用，请稍后重试'
  }
  return reason instanceof Error ? reason.message : '项目操作失败，请重试'
}

export function useProjects(api: BookkeeperApi, ledgerId: string | null, role?: LedgerRole) {
  const [revision, setRevision] = useState(0)
  const [state, setState] = useState<{
    ledgerId: string | null
    role: LedgerRole | undefined
    revision: number
    projects: ProjectBinding[]
    error: string
  }>({ ledgerId: null, role: undefined, revision: -1, projects: [], error: '' })
  const refresh = useCallback(() => setRevision((current) => current + 1), [])
  useEffect(() => {
    if (!ledgerId) return
    const controller = new AbortController()
    api.getProjects(ledgerId, controller.signal).then((result) => {
      if (!controller.signal.aborted) setState({ ledgerId, role, revision, projects: result.projects, error: '' })
    }).catch((reason: unknown) => {
      if (controller.signal.aborted || isAbortError(reason)) return
      const denied = reason instanceof ApiError && [401, 403].includes(reason.status)
      setState((current) => ({
        ledgerId, role, revision,
        projects: !denied && current.ledgerId === ledgerId && current.role === role ? current.projects : [],
        error: projectErrorMessage(reason),
      }))
    })
    return () => controller.abort()
  }, [api, ledgerId, role, revision])
  useEffect(() => {
    const visibleRefresh = () => { if (document.visibilityState !== 'hidden') refresh() }
    const interval = window.setInterval(visibleRefresh, 60_000)
    window.addEventListener('focus', visibleRefresh)
    document.addEventListener('visibilitychange', visibleRefresh)
    return () => {
      window.clearInterval(interval)
      window.removeEventListener('focus', visibleRefresh)
      document.removeEventListener('visibilitychange', visibleRefresh)
    }
  }, [refresh])
  const current = state.ledgerId === ledgerId && state.role === role ? state : null
  return {
    projects: current?.projects ?? [],
    loading: Boolean(ledgerId) && (!current || current.revision !== revision),
    error: current?.error ?? '',
    refresh,
  }
}
