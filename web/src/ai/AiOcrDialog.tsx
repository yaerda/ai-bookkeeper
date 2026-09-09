import { useEffect, useRef, useState } from 'react'
import type { BookkeeperApi } from '../api'
import { ApiError } from '../api'
import { DialogBackdrop } from '../DialogBackdrop'
import { categoriesForType } from '../categories'
import { localDateValue } from '../dates'
import { isAbortError } from '../inventory/errors'
import { formatInventoryMoney } from '../inventory/money'
import type { LedgerCategory } from '../types'
import { applyPhotoSaveResult, canClearPhotoProject, createOcrReview, photoTransaction, reviewAmount, reviewRowError } from './drafts'
import { prepareAiImage } from './image'
import type { PreparedAiImage } from './image'
import type { AiAccess, AiOcrResult, AiUploadProgress, OcrReviewRow, PhotoOperationPhase } from './types'
import { aiWarningMessage } from './warnings'
import { AiOcrProgress } from './AiOcrProgress'
import { ProjectSelector } from '../projects/ProjectSelector'
import type { ProjectBinding, ProjectSelection } from '../projects/types'
import { selectedProjectIds } from '../projects/selection'

function aiMessage(reason: unknown) {
  if (reason instanceof ApiError) {
    if (reason.status === 403) return '当前账号或账本未获 AI 授权，或写入权限已变化'
    if (reason.status === 409) return '这次识别已经提交，不会重复调用。若结果已丢失，可手动发起一次新的识别。'
    if (reason.status === 413) return '图片过大，请裁剪或压缩后再试'
    if (reason.status === 422) return '未能完整识别账单，请裁剪、分段或手工录入'
    if (reason.status === 429) return 'AI 识别额度已用完或请求过于频繁，请稍后再试'
    if (reason.status >= 500) return 'AI 服务暂时不可用，本页面不会自动重复付费请求'
  }
  return reason instanceof Error ? reason.message : '操作失败，请重试'
}

export function AiOcrDialog({
  api, access, ledgerName, categories, onClose, onScopeLost, onCommitted,
  projects = [], projectsLoading = false, projectsError = '', onRetryProjects,
}: {
  api: BookkeeperApi
  access: AiAccess
  ledgerName: string
  categories: LedgerCategory[]
  onClose: () => void
  onScopeLost: () => void
  onCommitted: () => Promise<void>
  projects?: readonly ProjectBinding[]
  projectsLoading?: boolean
  projectsError?: string
  onRetryProjects?: () => void
}) {
  const [image, setImage] = useState<PreparedAiImage | null>(null)
  const [preview, setPreview] = useState('')
  const [result, setResult] = useState<AiOcrResult | null>(null)
  const [rows, setRows] = useState<OcrReviewRow[]>([])
  const [phase, setPhase] = useState<PhotoOperationPhase>('idle')
  const [uploadProgress, setUploadProgress] = useState<AiUploadProgress | null>(null)
  const [fileSelection, setFileSelection] = useState(0)
  const [projectSelection, setProjectSelection] = useState<ProjectSelection>(undefined)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [retryConfirmed, setRetryConfirmed] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const [submittedImage, setSubmittedImage] = useState(false)
  const mounted = useRef(false)
  const controller = useRef<AbortController | null>(null)
  const previewUrl = useRef('')
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      controller.current?.abort()
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current)
    }
  }, [])
  const busy = phase !== 'idle' && phase !== 'complete'
  const saved = rows.filter((row) => row.state === 'SAVED').length
  const selected = rows.filter((row) => row.selected && (row.state === 'PENDING' || row.state === 'UNKNOWN'))
  const invalid = selected.some((row) => !row.submitted && reviewRowError(row, categories))
  const selectedTotals = selected.reduce((sum, row) => {
    const amount = reviewAmount(row.amountInput)
    if (amount.minor !== null) sum[row.type] += amount.minor
    else sum.incomplete++
    return sum
  }, { INCOME: 0n, EXPENSE: 0n, incomplete: 0 })

  const report = (reason: unknown) => {
    if (!mounted.current || isAbortError(reason)) return
    if (reason instanceof ApiError && [401, 403].includes(reason.status)) {
      onScopeLost()
      return
    }
    setError(aiMessage(reason))
  }

  const clearProject = () => {
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current)
    previewUrl.current = ''
    setImage(null)
    setPreview('')
    setResult(null)
    setRows([])
    setAttempted(false)
    setRetryConfirmed(false)
    setSubmittedImage(false)
    setUploadProgress(null)
    setProjectSelection(undefined)
    setFileSelection((current) => current + 1)
    setError('')
  }

  const choose = async (file?: File) => {
    if (!file || busy || controller.current) return
    if (rows.length) { setError('请先清空本页草稿，再选择另一张图片'); return }
    const pending = new AbortController()
    controller.current = pending
    setPhase('preparing')
    setError('')
    setNotice('')
    setUploadProgress(null)
    try {
      const prepared = await prepareAiImage(file, access.limits, pending.signal)
      pending.signal.throwIfAborted()
      if (!mounted.current) return
      if (submittedImage && image?.payload.data === prepared.payload.data) {
        throw new Error('这张图片已有已提交项目，请先在账本核对，不能通过换图重复生成记录')
      }
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current)
      previewUrl.current = URL.createObjectURL(prepared.blob)
      setPreview(previewUrl.current)
      setImage(prepared)
      setAttempted(false)
      setRetryConfirmed(false)
      setResult(null)
      setSubmittedImage(false)
    } catch (reason) { report(reason) }
    finally { if (mounted.current) setPhase('idle'); if (controller.current === pending) controller.current = null }
  }

  const recognize = async () => {
    if (!image || busy || controller.current || submittedImage || (attempted && !retryConfirmed)) return
    const pending = new AbortController()
    controller.current = pending
    setPhase('recognizing')
    setError('')
    setNotice('')
    setAttempted(true)
    setRetryConfirmed(false)
    setUploadProgress({ phase: 'authorizing' })
    try {
      const clientDate = localDateValue(new Date())
      const next = await api.extractAiImage(
        access.ledgerId, crypto.randomUUID(), image.payload, clientDate, access.limits.maxItems,
        pending.signal, (progress) => {
          if (mounted.current && controller.current === pending && !pending.signal.aborted) setUploadProgress(progress)
        },
      )
      pending.signal.throwIfAborted()
      if (!mounted.current) return
      setResult(next)
      setRows(createOcrReview(next, clientDate).map((row) => ({ ...row, projectIds: projectSelection })))
      setNotice(next.items.length ? '识别完成，请逐条核对并勾选；尚未写入账本。' : '未识别到可审阅项目，请更换图片或手工录入。')
    } catch (reason) { report(reason) }
    finally { if (mounted.current) setPhase('idle'); if (controller.current === pending) controller.current = null }
  }

  const update = (id: string, change: Partial<OcrReviewRow>) => setRows((current) => current.map((row) =>
    row.id === id && row.state === 'PENDING' && !row.submitted ? { ...row, ...change } : row))

  const handleSave = async (now: number) => {
    if (busy || controller.current || !selected.length || invalid) return
    const pending = new AbortController()
    controller.current = pending
    setPhase('saving')
    setError('')
    setNotice('')
    const ids = new Set(selected.map((row) => row.id))
    let sent = false
    let cleared = false
    try {
      const transactions = selected.map((row, index) => photoTransaction(row, categories, now + index))
      const byId = new Map(transactions.map((transaction) => [transaction.syncId, transaction]))
      const submittedRows = rows.map((row) => ids.has(row.id) ? { ...row, submitted: byId.get(row.id) } : row)
      setSubmittedImage(true)
      setRows(submittedRows)
      sent = true
      const outcome = await api.pushBatch(transactions, access.ledgerId, pending.signal)
      pending.signal.throwIfAborted()
      if (!mounted.current) return
      const nextRows = applyPhotoSaveResult(submittedRows, outcome)
      cleared = canClearPhotoProject(nextRows, outcome)
      if (cleared) clearProject()
      else setRows(nextRows)
      setNotice(cleared
        ? `已保存 ${outcome.accepted.length} 笔，本次图片及草稿已清空，可以选择下一张。`
        : `已保存 ${outcome.accepted.length} 笔${outcome.conflicts.length ? `，${outcome.conflicts.length} 笔与云端冲突` : ''}。这张图片仍有待核对内容，草稿已保留，不会额外保存识别合计。`)
      if (outcome.accepted.length) {
        setPhase('refreshing')
        try { await onCommitted() }
        catch {
          if (mounted.current) setNotice(cleared
            ? '记录已保存、本次图片及草稿已清空，但账本列表暂时未刷新，请稍后刷新查看，勿重复导入。'
            : '记录已部分保存，但账本列表暂时未刷新；待处理项目已保留，请稍后核对。')
        }
      }
    } catch (reason) {
      if (mounted.current && !isAbortError(reason)) {
        const safeToEdit = !sent || (reason instanceof ApiError && [400, 401, 403].includes(reason.status))
        setRows((current) => current.map((row) => ids.has(row.id) && row.state !== 'SAVED'
          ? { ...row, state: safeToEdit ? 'PENDING' : 'UNKNOWN', ...(safeToEdit ? { submitted: undefined } : {}) } : row))
        setError(safeToEdit ? aiMessage(reason) : '保存结果暂时不确定。本批编号及内容已保留，重试不会重新生成记录。')
      }
    } finally { if (mounted.current) setPhase(cleared ? 'complete' : 'idle'); if (controller.current === pending) controller.current = null }
  }

  return <DialogBackdrop className="modal-backdrop transaction-modal-backdrop" onMouseDown={busy ? undefined : onClose}>
    <section className="modal transaction-modal ai-ocr-dialog" role="dialog" aria-modal="true" aria-labelledby="ai-ocr-title" onMouseDown={(event) => event.stopPropagation()}>
      <header className="modal-header"><div><p className="eyebrow">{ledgerName}</p><h2 id="ai-ocr-title">AI 图片记账</h2></div><button className="icon-button" aria-label="关闭图片识别" onClick={onClose}>×</button></header>
      <div className="transaction-modal-content">
        <p className="inventory-note">图片记账不需要收入口令，也不会解锁收入或盘点。仅支持人民币，先识别为草稿再确认保存。图片发送至 Azure AI 按其政策处理，本应用不长期保存原图；关闭、退出或切换账号／账本会清空预览和草稿。</p>
        <div className="ai-image-actions">
          <label className="secondary ai-file-choice">选择图片<input key={fileSelection} type="file" accept="image/jpeg,image/png,image/webp" disabled={busy || rows.length > 0} onChange={(event) => void choose(event.target.files?.[0])} /></label>
          <label className="secondary ai-file-choice">拍照<input key={fileSelection} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" disabled={busy || rows.length > 0} onChange={(event) => void choose(event.target.files?.[0])} /></label>
          <button className="primary" disabled={!image || busy || submittedImage || (attempted && !retryConfirmed)} onClick={() => void recognize()}>{phase === 'recognizing' ? 'AI 识别中…' : attempted ? '重新识别' : '开始 AI 识别'}</button>
        </div>
        <AiOcrProgress phase={phase} upload={uploadProgress} hasImage={Boolean(image)} hasResult={Boolean(result)} error={Boolean(error)} />
        {image?.warning && <p className="field-error">{image.warning}</p>}
        {preview && <details className="ai-image-preview"><summary>查看已选图片</summary><img src={preview} alt="当前待识别账单，仅本次会话保留" /></details>}
        {attempted && !submittedImage && <label className="ai-retry-consent"><input type="checkbox" checked={retryConfirmed} disabled={busy} onChange={(event) => setRetryConfirmed(event.target.checked)} />重新识别会替换未保存草稿，并计入一次新的识别尝试</label>}
        {error && <p className="field-error" role="alert">{error}</p>}
        {notice && <p className="inventory-note" role="status">{notice}</p>}
        {result?.warnings.map((warning, index) => <p className="field-error" key={index}>{aiWarningMessage(warning)}</p>)}
        {result?.summary.amount && <p className="inventory-note">图片识别合计参考：{formatInventoryMoney(result.summary.amount, 'CNY')}。此合计不作为额外记录保存，请核对优惠、退款及所选分项。</p>}
        {(projects.length > 0 || projectsLoading || projectsError) && <ProjectSelector
          projects={projects} selection={projectSelection} loading={projectsLoading} error={projectsError}
          disabled={busy || submittedImage} onRetry={onRetryProjects}
          onChange={(selection) => {
            setProjectSelection(selection)
            setRows((current) => current.map((row) => row.state === 'PENDING' && !row.submitted ? { ...row, projectIds: selection } : row))
          }}
        />}
        {rows.length > 0 && <div className="ai-review-toolbar"><strong>{rows.length} 项草稿 · {saved} 项已保存</strong><button className="small-button" disabled={busy} onClick={() => setRows((current) => current.map((row) => ({ ...row, selected: row.state === 'PENDING' && !reviewRowError(row, categories) }))) }>选中有效条目</button><button className="small-button" disabled={busy || submittedImage} onClick={() => { clearProject(); setPhase('idle'); setNotice('当前图片及草稿已清空。') }}>清空本次识别</button></div>}
        <div className="ai-review-list">{rows.map((row, index) => {
          const locked = busy || row.state !== 'PENDING' || Boolean(row.submitted)
          const issue = reviewRowError(row, categories)
          return <section className={`ai-review-row ${row.state.toLowerCase()}`} key={row.id} data-ocr-row={row.id}>
            <header><label><input type="checkbox" checked={row.selected} disabled={busy || row.state === 'SAVED' || row.state === 'CONFLICT'} onChange={(event) => setRows((current) => current.map((item) => item.id === row.id ? { ...item, selected: event.target.checked } : item))} />第 {index + 1} 项</label><span>{row.state === 'SAVED' ? '已保存' : row.state === 'CONFLICT' ? '云端冲突' : row.state === 'UNKNOWN' ? '待核对保存结果' : '待确认'}</span><button className="danger-link" disabled={locked} onClick={() => setRows((current) => current.filter((item) => item.id !== row.id))}>删除此项</button></header>
            <div className="form-grid">
              <label>人民币金额<input inputMode="decimal" maxLength={18} value={row.amountInput} disabled={locked} onChange={(event) => update(row.id, { amountInput: event.target.value })} /></label>
              <label>收支<select value={row.type} disabled={locked} onChange={(event) => update(row.id, { type: event.target.value === 'INCOME' ? 'INCOME' : 'EXPENSE', categoryId: null })}><option value="EXPENSE">支出</option><option value="INCOME">收入／实际退款</option></select></label>
              <label>分类<select value={row.categoryId ?? ''} disabled={locked} onChange={(event) => update(row.id, { categoryId: event.target.value ? Number(event.target.value) : null })}><option value="">请选择分类</option>{categoriesForType(categories, row.type).map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label>
              <label>日期<input type="date" value={row.dateInput} disabled={locked} onChange={(event) => update(row.id, { dateInput: event.target.value })} /></label>
              <label>商家<input value={row.merchantName ?? ''} maxLength={500} disabled={locked} onChange={(event) => update(row.id, { merchantName: event.target.value })} /></label>
              <label>备注<input value={row.note ?? ''} maxLength={1000} disabled={locked} onChange={(event) => update(row.id, { note: event.target.value })} /></label>
            </div>
            {issue && row.state === 'PENDING' && <p className="field-error">{issue}</p>}
            {row.confidence < 0.7 && <p className="field-error">AI 对此项把握较低，请重点核对。</p>}
            {row.warnings.map((warning, index) => <p className="inventory-note" key={index}>{aiWarningMessage(warning)}</p>)}
            {(projects.length > 0 || row.projectIds?.length) && <details className="photo-row-projects"><summary>项目标签 · {selectedProjectIds(row.projectIds, projects).length} 项{row.projectIds === undefined ? '（当前默认）' : '（手动）'}</summary>
              <ProjectSelector compact projects={projects} selection={row.projectIds} disabled={locked}
                loading={projectsLoading} error={projectsError} onRetry={onRetryProjects}
                onChange={(selection) => update(row.id, { projectIds: selection })} />
            </details>}
          </section>
        })}</div>
        <p className="inventory-note">勾选条目全部保存成功后，会清空本次图片及所有草稿；未勾选项不保存。部分失败、冲突或结果不明时保留这张图片和草稿。识别受每日额度限制，刷新页面不会恢复草稿。</p>
      </div>
      <footer className="modal-actions transaction-modal-actions"><span className="ai-selected-total">已选 {selected.length} 笔 · 支出 {formatInventoryMoney(selectedTotals.EXPENSE, 'CNY')} · 收入 {formatInventoryMoney(selectedTotals.INCOME, 'CNY')}{selectedTotals.incomplete ? ` · ${selectedTotals.incomplete} 项金额待填写，未计入` : ''}{rows.length > 0 && <small className="ai-clear-hint">成功后清空本张；未勾选项不保存</small>}</span><button className="secondary" onClick={onClose}>关闭</button><button className="primary" disabled={busy || !selected.length || invalid} onClick={() => void handleSave(Date.now())}>{phase === 'saving' ? '保存中…' : phase === 'refreshing' ? '刷新账本中…' : `保存并清空 · ${selected.length} 笔`}</button></footer>
    </section>
  </DialogBackdrop>
}
