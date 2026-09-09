import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ProjectSelector } from './ProjectSelector'
import type { ProjectBinding } from './types'

const project: ProjectBinding = {
  projectId: '11111111-1111-4111-8111-111111111111', ledgerId: '22222222-2222-4222-8222-222222222222',
  name: '旅行', enabled: true, active: true, startDate: null, endDate: null, timeZone: 'Asia/Shanghai', version: 1, canEdit: true,
}
describe('project selection UI', () => {
  it('shows defaults only for unspecified selection and makes opt-out explicit', () => {
    const automatic = renderToStaticMarkup(<ProjectSelector projects={[project]} selection={undefined} onChange={() => {}} />)
    const none = renderToStaticMarkup(<ProjectSelector projects={[project]} selection={[]} onChange={() => {}} />)
    expect(automatic).toContain('checked=""')
    expect(none).not.toContain('checked=""')
    expect(none).toContain('不会自动加回')
  })
  it('keeps ended projects selectable and distinguishes edit-time defaults from automatic tagging', () => {
    const html = renderToStaticMarkup(<ProjectSelector projects={[{ ...project, active: false, enabled: false }]}
      selection={[project.projectId]} onChange={() => {}} defaultSelectionMode="snapshot" />)
    expect(html).toContain('已停用，可手动标记')
    expect(html).toContain('checked=""')
    expect(html).toContain('选择当前生效')
    expect(html).not.toContain('使用当前默认')
  })
})
