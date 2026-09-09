import type { ProjectBinding, ProjectSelection } from './types'
import { selectedProjectIds, toggleProjectSelection } from './selection'
import './projects.css'

export function ProjectSelector({
  projects, selection, onChange, disabled = false, loading = false, error = '', onRetry, compact = false,
  defaultSelectionMode = 'automatic',
}: {
  projects: readonly ProjectBinding[]
  selection: ProjectSelection
  onChange: (selection: ProjectSelection) => void
  disabled?: boolean
  loading?: boolean
  error?: string
  onRetry?: () => void
  compact?: boolean
  defaultSelectionMode?: 'automatic' | 'snapshot'
}) {
  const selected = selectedProjectIds(selection, projects)
  const missing = selected.filter((id) => !projects.some((project) => project.projectId === id))
  return <section className="project-selector" aria-label="账目项目标签">
    <div className="project-selector-heading"><strong>项目标签</strong><div>
      <button type="button" className="small-button" disabled={disabled} onClick={() => onChange([])}>本笔不参与项目</button>
      <button type="button" className="small-button" disabled={disabled || defaultSelectionMode === 'snapshot' && (loading || Boolean(error))}
        onClick={() => onChange(defaultSelectionMode === 'automatic' ? undefined : selectedProjectIds(undefined, projects))}>
        {defaultSelectionMode === 'automatic' ? '使用当前默认' : '选择当前生效'}
      </button>
    </div></div>
    {!compact && <p className="project-note">{selection === undefined
      ? '跟随当前生效项目；新记录以保存时的服务器状态为准。'
      : selected.length ? '已手动选择；结束或停用的项目也可补标。' : '已明确取消项目标签，不会自动加回。'}</p>}
    {loading && <p className="project-note" role="status">正在读取共享项目配置…</p>}
    {error && <p className="field-error" role="alert">{error}{onRetry && <button type="button" className="small-button" disabled={disabled || loading} onClick={onRetry}>重试</button>}</p>}
    {!projects.length && !loading && !error && <p className="project-note">此账本还没有项目，可在账户菜单的“项目管理”中添加。</p>}
    <div className="project-choice-list">{projects.map((project) => <label className={`project-choice${project.active ? ' active' : ''}`} key={project.projectId}>
      <input type="checkbox" disabled={disabled} checked={selected.includes(project.projectId)}
        onChange={() => onChange(toggleProjectSelection(selection, projects, project.projectId))} />
      <span><strong>{project.name}</strong><small>{project.active ? '当前生效' : project.enabled ? '不在生效时段' : '已停用，可手动标记'}</small></span>
    </label>)}</div>
    {missing.length > 0 && <p className="field-error">有 {missing.length} 个原项目尚未取得资料，标签仍保留；请重新读取后核对。</p>}
    {!compact && <p className="project-note">项目只是额外统计标签，不改变账本、分类或账目所属月份。</p>}
  </section>
}
