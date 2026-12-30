import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ApiError } from '../api'
import type { BookkeeperApi } from '../api'
import type { LedgerCategory } from '../types'
import type { AiCategoryMatch } from '../ai/types'
import { isAbortError } from '../inventory/errors'
import { categoryCatalogSignature, prepareAiCategoryRequest, sameAiCategoryContext } from './aiCategoryMatching'
import type { AiCategoryContext } from './aiCategoryMatching'
import type { StatementCategoryMatch } from './categoryMatching'
import type { ParsedStatementFile } from './types'

const noMatches: ReadonlyMap<string, Pick<AiCategoryMatch, 'categoryId' | 'confidence'>> = new Map()

function matchingError(reason: unknown) {
  if (reason instanceof ApiError) {
    if (reason.status === 401) return '登录需要恢复，未应用 AI 分类结果。'
    if (reason.status === 403) return '当前账号或账本没有 AI 使用权限，可继续使用本地匹配或手动选择。'
    if (reason.status === 429) return '当日 AI 额度已用尽；分类匹配与图片记账共用额度，不会自动重试。'
    if (reason.status === 409) return '分类目录或请求状态已变化，请刷新已有记录后再明确发起一次匹配。'
  }
  return `${reason instanceof Error ? reason.message : 'AI 分类匹配暂时不可用'}；已保留此前选择，不会自动重试。`
}

export function useAiCategoryMatching({ api, ledgerId, parsed, categories, snapshotKey, ready, onCatalog }: {
  api: BookkeeperApi
  ledgerId: string
  parsed: ParsedStatementFile | null
  categories: readonly LedgerCategory[]
  snapshotKey: string
  ready: boolean
  onCatalog: (categories: LedgerCategory[]) => void
}) {
  const signature = categoryCatalogSignature(categories)
  const context = useMemo<AiCategoryContext>(() => ({
    api, ledgerId, parsed, snapshotKey, catalogSignature: signature,
  }), [api, ledgerId, parsed, snapshotKey, signature])
  const current = useRef(context)
  const alive = useRef(true)
  const pending = useRef<{ context: AiCategoryContext; controller: AbortController } | null>(null)
  const [result, setResult] = useState<{
    context: AiCategoryContext
    matches: ReadonlyMap<string, Pick<AiCategoryMatch, 'categoryId' | 'confidence'>>
  } | null>(null)
  const [status, setStatus] = useState<{
    context: AiCategoryContext
    phase: 'matching' | 'complete' | 'error' | 'cancelled'
    message: string
  } | null>(null)

  useLayoutEffect(() => {
    current.current = context
    if (pending.current && (!ready || !sameAiCategoryContext(pending.current.context, context))) {
      pending.current.controller.abort()
      pending.current = null
    }
  }, [context, ready])
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      pending.current?.controller.abort()
      pending.current = null
    }
  }, [])

  const run = async (matches: readonly StatementCategoryMatch[]) => {
    if (pending.current) return
    const scope = current.current
    if (!ready || !scope.parsed) {
      setStatus({ context: scope, phase: 'error', message: '请先完整读取账本现有记录与分类目录。' })
      return
    }
    const controller = new AbortController()
    pending.current = { context: scope, controller }
    setStatus({ context: scope, phase: 'matching', message: '正在按本账本的完整分类目录匹配…' })
    try {
      const suggestions = new Map<string, Pick<AiCategoryMatch, 'categoryId' | 'confidence'>>()
      let latestCatalog: LedgerCategory[] | null = null
      let totalSources = 0
      let matchedCount = 0
      for (let offset = 0; offset < matches.length; offset += 100) {
        const chunk = matches.slice(offset, offset + 100)
        const input = prepareAiCategoryRequest(chunk)
        const response = await api.matchAiCategories(ledgerId, crypto.randomUUID(), input.sourceCategories, controller.signal)
        controller.signal.throwIfAborted()
        if (!alive.current || pending.current?.controller !== controller || !sameAiCategoryContext(scope, current.current)) return
        latestCatalog = response.catalog
        totalSources += response.matches.length
        for (const match of response.matches) {
          const key = input.keys.get(match.sourceId)
          if (!key) throw new Error('AI 分类结果与当前来源分类不一致')
          suggestions.set(key, { categoryId: match.categoryId, confidence: match.confidence })
          if (match.categoryId !== null) matchedCount++
        }
      }
      const resolvedCatalog = latestCatalog ?? [...categories]
      const responseContext = { ...scope, catalogSignature: categoryCatalogSignature(resolvedCatalog) }
      onCatalog(resolvedCatalog)
      setResult({ context: responseContext, matches: suggestions })
      setStatus({
        context: responseContext, phase: 'complete',
        message: `AI 已匹配 ${matchedCount}/${totalSources} 个来源项；不确定的保留人工选择。`,
      })
    } catch (reason) {
      if (alive.current && pending.current?.controller === controller && !controller.signal.aborted &&
        sameAiCategoryContext(scope, current.current) && !isAbortError(reason)) {
        setStatus({ context: scope, phase: 'error', message: matchingError(reason) })
      }
    } finally {
      if (pending.current?.controller === controller) pending.current = null
    }
  }

  const cancel = () => {
    pending.current?.controller.abort()
    pending.current = null
    setStatus({ context: current.current, phase: 'cancelled', message: '已取消等待；本次可能已消耗 AI 额度，不会自动重试。' })
  }
  const activeStatus = ready && status && sameAiCategoryContext(status.context, context) ? status : null
  return {
    matches: ready && result && sameAiCategoryContext(result.context, context) ? result.matches : noMatches,
    busy: activeStatus?.phase === 'matching',
    message: activeStatus?.message ?? '',
    error: activeStatus?.phase === 'error',
    run,
    cancel,
  }
}
