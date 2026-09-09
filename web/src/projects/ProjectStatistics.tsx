import { useEffect, useState } from 'react'
import type { BookkeeperApi } from '../api'
import { isAbortError } from '../inventory/errors'
import { formatInventoryMoney } from '../inventory/money'
import { MASKED_AMOUNT, usePresentationMode } from '../presentationMode'
import type { ProjectStats } from './types'
import { compareProjectAmounts, projectMinorUnits } from './validation'
import { projectErrorMessage } from './useProjects'
import './projects.css'

export function ProjectStatistics({ api, projectId, ledgerId, sensitiveVisible, revision = 0 }: {
  api: BookkeeperApi
  projectId: string
  ledgerId?: string
  sensitiveVisible: boolean
  revision?: number
}) {
  const { enabled: presenting } = usePresentationMode()
  const [refresh, setRefresh] = useState(0)
  const scope = `${projectId}:${ledgerId ?? 'all'}:${revision}:${refresh}`
  const [state, setState] = useState<{ scope: string; result: ProjectStats | null; error: string } | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    api.getProjectStats(projectId, ledgerId, controller.signal).then((result) => {
      if (!controller.signal.aborted) setState({ scope, result, error: '' })
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted && !isAbortError(reason)) setState({ scope, result: null, error: projectErrorMessage(reason) })
    })
    return () => controller.abort()
  }, [api, projectId, ledgerId, scope])
  useEffect(() => {
    const update = () => { if (document.visibilityState !== 'hidden') setRefresh((value) => value + 1) }
    const timer = window.setInterval(update, 60_000)
    window.addEventListener('focus', update)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', update) }
  }, [])
  const current = state?.scope === scope ? state : null
  const data = current?.result
  const amount = (value: string, privateAmount = false) => presenting || privateAmount && !sensitiveVisible
    ? MASKED_AMOUNT : formatInventoryMoney(projectMinorUnits(value), 'CNY')
  return <section className="project-statistics" aria-label="项目统计">
    {!current && <p className="project-note" role="status">正在读取项目统计…</p>}
    {current?.error && <p className="field-error" role="alert">{current.error}<button className="small-button" onClick={() => setRefresh((value) => value + 1)}>重试</button></p>}
    {data && <>
      <header className="project-statistics-heading"><div><strong>{data.name}</strong><p className="project-note">{data.transactionCount} 笔 · {ledgerId ? '当前账本' : '仅汇总你有权限访问的账本'} · 含历史手动标记</p></div></header>
      <div className="project-totals">
        <div><span>项目支出</span><strong>{amount(data.expense)}</strong></div>
        <div><span>项目收入</span><strong>{amount(data.income, true)}</strong></div>
        <div><span>项目结余</span><strong>{amount(data.balance, true)}</strong></div>
      </div>
      <div className="project-ledger-stats">{[...data.ledgers].sort((left, right) => {
        return compareProjectAmounts(right.expense, left.expense) || left.ledgerName.localeCompare(right.ledgerName)
      }).map((ledger) => <div key={ledger.ledgerId}><span>{ledger.ledgerName}<small>{ledger.transactionCount} 笔</small></span><strong>{amount(ledger.expense)}</strong></div>)}</div>
      <p className="project-note">每笔在同一个项目中只计一次；仍保留在原账本及原月份，不会额外生成收支。</p>
    </>}
  </section>
}
