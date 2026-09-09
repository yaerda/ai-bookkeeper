import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { BookkeeperApi } from '../api'
import { LoadingDialog } from '../LoadingDialog'
import { isAbortError } from '../inventory/errors'
import type { LedgerCategory } from '../types'
import type { AiAccess } from './types'
import type { ProjectBinding } from '../projects/types'
import './ai.css'

const AiAccessDialog = lazy(() => import('./AiAccessDialog').then((module) => ({ default: module.AiAccessDialog })))
const AiOcrDialog = lazy(() => import('./AiOcrDialog').then((module) => ({ default: module.AiOcrDialog })))

export function AiEntryLauncher({
  api, ledgerId, ledgerName, categories, categoriesLoading, categoriesError,
  onScopeLost, onCommitted, projects = [], projectsLoading = false, projectsError = '', onRetryProjects,
}: {
  api: BookkeeperApi
  ledgerId: string
  ledgerName: string
  categories: LedgerCategory[]
  categoriesLoading: boolean
  categoriesError: string
  onScopeLost: () => void
  onCommitted: () => Promise<void>
  projects?: readonly ProjectBinding[]
  projectsLoading?: boolean
  projectsError?: string
  onRetryProjects?: () => void
}) {
  const [access, setAccess] = useState<AiAccess | null>(null)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState('')
  const mounted = useRef(false)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; controller.current?.abort() }
  }, [])

  const close = () => {
    controller.current?.abort()
    setAccess(null)
  }
  const checkAccess = async () => {
    if (controller.current) return
    const pending = new AbortController()
    controller.current = pending
    setChecking(true)
    setError('')
    try {
      const next = await api.getAiAccess(ledgerId, pending.signal)
      pending.signal.throwIfAborted()
      if (!mounted.current) return
      setAccess(next)
    } catch (reason) {
      if (mounted.current && !isAbortError(reason)) {
        setError(reason instanceof Error ? reason.message : '暂时无法读取 AI 权限')
        setAccess(null)
      }
    } finally {
      if (controller.current === pending) controller.current = null
      if (mounted.current) setChecking(false)
    }
  }
  return <>
    <button className="secondary ai-entry-button" disabled={checking || categoriesLoading || Boolean(categoriesError)}
      aria-busy={checking} aria-haspopup="dialog" aria-expanded={Boolean(access)}
      title={categoriesError || (categoriesLoading ? '正在读取账本分类' : '先识别、核对，再批量保存人民币账单')}
      onClick={() => void checkAccess()}>图片记账</button>
    {error && <span className="ai-entry-error" role="alert">{error}</span>}
    <Suspense fallback={<LoadingDialog title={access?.allowed ? '图片记账' : 'AI 图片识别权限'} subtitle={ledgerName} maxWidth={access?.allowed ? 980 : 560} onClose={close} />}>
      {access && !access.allowed && <AiAccessDialog access={access} ledgerName={ledgerName} onClose={close} onRetry={checkAccess} />}
      {access?.allowed && <AiOcrDialog
        api={api} access={access} ledgerName={ledgerName} categories={categories}
        projects={projects} projectsLoading={projectsLoading} projectsError={projectsError} onRetryProjects={onRetryProjects}
        onClose={close} onScopeLost={() => { close(); onScopeLost() }} onCommitted={onCommitted}
      />}
    </Suspense>
  </>
}
