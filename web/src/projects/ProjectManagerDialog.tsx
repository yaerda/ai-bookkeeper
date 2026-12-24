import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { BookkeeperApi } from '../api'
import { ApiError } from '../api'
import { DialogBackdrop } from '../DialogBackdrop'
import { isAbortError } from '../inventory/errors'
import type { FamilyLedger } from '../types'
import type { ProjectBinding, ProjectConfiguration, ProjectScope } from './types'
import { projectErrorMessage, useProjects } from './useProjects'
import { validProjectDate } from './validation'
import './projects.css'

function configurationError(value: ProjectConfiguration) {
  if (value.startDate && !validProjectDate(value.startDate) || value.endDate && !validProjectDate(value.endDate)) return '请选择有效日期'
  if (value.startDate && value.endDate && value.startDate > value.endDate) return '结束日期不能早于开始日期'
  return ''
}

function ConfigurationFields({ value, onChange, disabled }: {
  value: ProjectConfiguration
  onChange: (value: ProjectConfiguration) => void
  disabled: boolean
}) {
  return <div className="project-configuration-fields">
    <label className="project-enabled"><input type="checkbox" checked={value.enabled} disabled={disabled}
      onChange={(event) => onChange({ ...value, enabled: event.target.checked })} />启用默认项目标签</label>
    <div className="form-grid">
      <label>开始日期（可留空）<input type="date" min="1900-01-01" max="2200-12-31" value={value.startDate ?? ''} disabled={disabled}
        onChange={(event) => onChange({ ...value, startDate: event.target.value || null })} /></label>
      <label>结束日期（含当天，可留空）<input type="date" min="1900-01-01" max="2200-12-31" value={value.endDate ?? ''} disabled={disabled}
        onChange={(event) => onChange({ ...value, endDate: event.target.value || null })} /></label>
    </div>
    <p className="project-note">生效日期统一按北京时间。停用或到期只停止默认勾选，已标记的历史账目不变，之后仍可手动补标。</p>
  </div>
}

function CreateProjectForm({ api, ledgers, onCreated, onCancel }: {
  api: BookkeeperApi
  ledgers: FamilyLedger[]
  onCreated: () => void
  onCancel: () => void
}) {
  const writable = ledgers.filter((ledger) => ledger.role !== 'VIEWER')
  const [name, setName] = useState('')
  const [selected, setSelected] = useState(() => writable.map((ledger) => ledger.id))
  const [configuration, setConfiguration] = useState<ProjectConfiguration>({ enabled: true, startDate: null, endDate: null })
  const [saving, setSaving] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [error, setError] = useState('')
  const save = async () => {
    if (saving || uncertain) return
    const issue = configurationError(configuration)
    if (issue || !name.trim() || !selected.length) { setError(issue || '请填写名称并选择至少一个可编辑账本'); return }
    if (selected.some((id) => !writable.some((ledger) => ledger.id === id))) { setError('所选账本权限已变化，请重新选择'); return }
    setSaving(true)
    setError('')
    try {
      await api.createProject({ name: name.trim(), ledgerIds: selected, ...configuration })
      onCreated()
    } catch (reason) {
      const rejected = reason instanceof ApiError && [400, 401, 403, 409, 412, 413, 422, 429].includes(reason.status)
      setUncertain(!rejected)
      setError(rejected ? projectErrorMessage(reason) : '创建结果尚未确认，请返回项目列表检查是否已创建，勿直接重复提交。')
    }
    finally { setSaving(false) }
  }
  return <section className="project-management-form" aria-label="新建项目">
    <h3>新建项目</h3>
    <label>项目名称<input value={name} maxLength={80} disabled={saving || uncertain} placeholder="例如：国庆旅行" onChange={(event) => setName(event.target.value)} /></label>
    <ConfigurationFields value={configuration} onChange={setConfiguration} disabled={saving || uncertain} />
    <fieldset className="project-ledger-choices" disabled={saving || uncertain}><legend>适用账本（默认当前全部可编辑账本）</legend>
      {writable.map((ledger) => <label key={ledger.id}><input type="checkbox" checked={selected.includes(ledger.id)}
        onChange={(event) => setSelected((current) => event.target.checked ? [...current, ledger.id] : current.filter((id) => id !== ledger.id))} />
        <span>{ledger.name}<small>{ledger.mode === 'FAMILY' ? '共享账本 · 所有 Owner/Editor 共同生效' : '个人账本'}</small></span>
      </label>)}
    </fieldset>
    {error && <p className="field-error" role="alert">{error}</p>}
    <footer className="modal-actions"><button className="secondary" disabled={saving} onClick={onCancel}>{uncertain ? '返回核对项目' : '取消'}</button>
      <button className="primary" disabled={saving || uncertain || !name.trim() || !selected.length} onClick={() => void save()}>{saving ? '创建中…' : '创建项目'}</button></footer>
  </section>
}

function BindingEditor({ api, initial, ledgerName, editable, onSaved, onCancel }: {
  api: BookkeeperApi
  initial: ProjectBinding
  ledgerName: string
  editable: boolean
  onSaved: (binding: ProjectBinding) => void
  onCancel: () => void
}) {
  const [baseline, setBaseline] = useState(initial)
  const [configuration, setConfiguration] = useState<ProjectConfiguration>({
    enabled: initial.enabled, startDate: initial.startDate, endDate: initial.endDate,
  })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const allowed = editable && baseline.canEdit
  const save = async () => {
    if (saving || !allowed) return
    const issue = configurationError(configuration)
    if (issue) { setError(issue); return }
    setSaving(true)
    setError('')
    try {
      const saved = await api.updateProjectBinding(baseline.projectId, baseline.ledgerId, baseline.version, configuration)
      setBaseline(saved)
      onSaved(saved)
    } catch (reason) { setError(projectErrorMessage(reason)) }
    finally { setSaving(false) }
  }
  const reload = async () => {
    setSaving(true)
    setError('')
    try {
      const scope = await api.getProjectScope(baseline.projectId)
      const next = scope.ledgers.find((ledger) => ledger.ledgerId === baseline.ledgerId)
      if (!next) throw new Error('项目已不属于当前可访问账本')
      setBaseline(next)
      setConfiguration({ enabled: next.enabled, startDate: next.startDate, endDate: next.endDate })
    } catch (reason) { setError(projectErrorMessage(reason)) }
    finally { setSaving(false) }
  }
  return <section className="project-management-form" aria-label="编辑账本项目配置">
    <h3>{initial.name}</h3>
    <p className="project-note">调整「{ledgerName}」的共享配置；仅影响这个账本，不会改动其他成员的私有账本。</p>
    <ConfigurationFields value={configuration} onChange={setConfiguration} disabled={saving || !allowed} />
    {error && <p className="field-error" role="alert">{error}<button className="small-button" disabled={saving} onClick={() => void reload()}>重新读取（替换本表单）</button></p>}
    <footer className="modal-actions"><button className="secondary" disabled={saving} onClick={onCancel}>返回</button>
      <button className="primary" disabled={saving || !allowed} onClick={() => void save()}>{saving ? '保存中…' : '保存共享配置'}</button></footer>
  </section>
}

function ScopePanel({ api, projectId, ledgers, onChanged, onClose }: {
  api: BookkeeperApi
  projectId: string
  ledgers: FamilyLedger[]
  onChanged: () => void
  onClose: () => void
}) {
  const [scope, setScope] = useState<ProjectScope | null>(null)
  const [error, setError] = useState('')
  const [target, setTarget] = useState('')
  const [busy, setBusy] = useState(false)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    api.getProjectScope(projectId, controller.signal).then((next) => {
      if (!controller.signal.aborted) { setScope(next); setError('') }
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted && !isAbortError(reason)) { setScope(null); setError(projectErrorMessage(reason)) }
    })
    return () => controller.abort()
  }, [api, projectId, revision])
  const available = ledgers.filter((ledger) => ledger.role !== 'VIEWER' && !scope?.ledgers.some((binding) => binding.ledgerId === ledger.id))
  const add = async () => {
    if (!scope || !available.some((ledger) => ledger.id === target) || busy) return
    const source = scope.ledgers.find((binding) => binding.canEdit)
    if (!source) { setError('你没有此项目的编辑权限'); return }
    setBusy(true)
    setError('')
    try {
      const binding = await api.updateProjectBinding(projectId, target, 0, {
        enabled: source.enabled, startDate: source.startDate, endDate: source.endDate,
      })
      setScope((current) => current ? { ...current, ledgers: [...current.ledgers, binding] } : current)
      setTarget('')
      onChanged()
    } catch (reason) { setError(projectErrorMessage(reason)) }
    finally { setBusy(false) }
  }
  return <section className="project-management-form" aria-label="项目适用账本">
    <div className="project-selector-heading"><h3>{scope?.name ?? '项目'} · 适用账本</h3><button className="small-button" onClick={onClose}>返回</button></div>
    <p className="project-note">仅显示你能访问的账本；同一项目可在不同账本分别设置生效日期和开关。</p>
    {!scope && !error && <p role="status">正在读取…</p>}
    {scope?.ledgers.map((binding) => <div className="project-binding-row" key={binding.ledgerId}>
      <span>{ledgers.find((ledger) => ledger.id === binding.ledgerId)?.name ?? '已授权账本'}<small>{binding.active ? '当前生效' : binding.enabled ? '不在生效时段' : '未启用默认标签'}</small></span>
      <span className="role-badge">{binding.canEdit ? '可编辑' : '只读'}</span>
    </div>)}
    {scope?.ledgers.some((binding) => binding.canEdit) && available.length > 0 && <div className="project-add-binding">
      <label>加入其他可编辑账本<select value={target} disabled={busy} onChange={(event) => setTarget(event.target.value)}><option value="">请选择账本</option>{available.map((ledger) => <option key={ledger.id} value={ledger.id}>{ledger.name}</option>)}</select></label>
      <button className="primary" disabled={busy || !target} onClick={() => void add()}>加入并沿用当前配置</button>
    </div>}
    {error && <p className="field-error" role="alert">{error}<button className="small-button" disabled={busy} onClick={() => setRevision((value) => value + 1)}>重试读取</button></p>}
  </section>
}

export function ProjectManagerDialog({ api, ledgers, initialLedgerId, onClose, onChanged, children }: {
  api: BookkeeperApi
  ledgers: FamilyLedger[]
  initialLedgerId: string | null
  onClose: () => void
  onChanged: () => void
  children?: ReactNode
}) {
  const [selected, setSelected] = useState(initialLedgerId)
  const current = ledgers.find((ledger) => ledger.id === selected) ?? ledgers[0]
  const projects = useProjects(api, current?.id ?? null, current?.role)
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<ProjectBinding | null>(null)
  const [scopeId, setScopeId] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const changed = () => { projects.refresh(); onChanged() }
  return <DialogBackdrop onMouseDown={onClose}><section className="modal transaction-modal project-manager-dialog" role="dialog" aria-modal="true" aria-labelledby="project-manager-title" onMouseDown={(event) => event.stopPropagation()}>
    <header className="modal-header"><div><p className="eyebrow">独立统计标签</p><h2 id="project-manager-title">项目管理</h2></div><button className="icon-button" aria-label="关闭项目管理" onClick={onClose}>×</button></header>
    <div className="transaction-modal-content">
      {children}
      <h3>项目配置</h3>
      <p className="project-note">项目生效时，新账目默认勾选。手动取消不会被补回，账目仍保留在原账本与原月份。</p>
      <div className="project-manager-toolbar"><label>查看账本<select value={current?.id ?? ''} onChange={(event) => {
        setSelected(event.target.value); setEditing(null); setScopeId(null); setCreating(false); setNotice('')
      }}>{ledgers.map((ledger) => <option key={ledger.id} value={ledger.id}>{ledger.name}{ledger.role === 'VIEWER' ? '（只读）' : ''}</option>)}</select></label>
        <button className="primary" disabled={!ledgers.some((ledger) => ledger.role !== 'VIEWER')} onClick={() => { setCreating(true); setEditing(null); setScopeId(null); setNotice('') }}>新建项目</button>
      </div>
      {notice && <p className="alert info" role="status">{notice}</p>}
      {creating ? <CreateProjectForm api={api} ledgers={ledgers} onCancel={() => { setCreating(false); projects.refresh() }} onCreated={() => {
        setCreating(false); setNotice('项目已创建，所选共享账本的 Owner/Editor 将使用相同默认配置。'); changed()
      }} /> : editing && editing.ledgerId === current?.id ? <BindingEditor
        key={`${editing.projectId}:${editing.ledgerId}`} api={api} initial={editing} ledgerName={current.name} editable={current.role !== 'VIEWER'}
        onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); setNotice('该账本的项目配置已保存。'); changed() }}
      /> : scopeId ? <ScopePanel key={scopeId} api={api} projectId={scopeId} ledgers={ledgers} onChanged={changed} onClose={() => setScopeId(null)} /> : <>
        {projects.loading && <p className="project-note" role="status">正在读取共享项目…</p>}
        {projects.error && <p className="field-error" role="alert">{projects.error}<button className="small-button" onClick={projects.refresh}>重试</button></p>}
        {!projects.loading && !projects.error && !projects.projects.length && <p className="project-note">此账本还没有项目。</p>}
        <div className="project-management-list">{projects.projects.map((project) => <article key={project.projectId} className="project-binding-row">
          <div><strong>{project.name}</strong><small>{project.active ? '当前生效' : project.enabled ? '不在生效时段' : '已停用'} · {project.startDate ?? '不限开始'} 至 {project.endDate ?? '不限结束'}</small></div>
          <div className="project-binding-actions"><button className="small-button" onClick={() => setScopeId(project.projectId)}>适用账本</button>
            {project.canEdit && current?.role !== 'VIEWER' && <button className="secondary" onClick={() => setEditing(project)}>开关与日期</button>}</div>
        </article>)}</div>
      </>}
    </div>
  </section></DialogBackdrop>
}
