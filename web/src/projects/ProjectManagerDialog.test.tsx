import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BookkeeperApi } from '../api'
import type { FamilyLedger } from '../types'
import type { ProjectBinding } from './types'

const state = vi.hoisted(() => ({ projects: [] as ProjectBinding[] }))
vi.mock('./useProjects', () => ({
  useProjects: () => ({ projects: state.projects, loading: false, error: '', refresh: vi.fn() }),
  projectErrorMessage: (reason: unknown) => String(reason),
}))
import { ProjectManagerDialog } from './ProjectManagerDialog'

const ledger: FamilyLedger = {
  id: '11111111-1111-4111-8111-111111111111', name: 'Fixture ledger',
  ownerEmail: 'owner@example.invalid', role: 'OWNER', mode: 'FAMILY',
}
const project: ProjectBinding = {
  projectId: '22222222-2222-4222-8222-222222222222', ledgerId: ledger.id, name: 'Fixture project',
  enabled: true, active: true, startDate: null, endDate: null, timeZone: 'Asia/Shanghai', version: 1, canEdit: true,
}
const api = new BookkeeperApi('https://api.example.invalid', async () => 'fixture-token')

beforeEach(() => {
  state.projects = [project]
  vi.stubGlobal('window', {})
})
afterEach(() => vi.unstubAllGlobals())

describe('project management popup', () => {
  it('keeps dashboard filtering and statistics inside the same scrollable dialog as management', () => {
    const html = renderToStaticMarkup(<ProjectManagerDialog api={api} ledgers={[ledger]} initialLedgerId={ledger.id}
      onClose={() => {}} onChanged={() => {}}>
      <section aria-label="项目筛选与统计">Fixture statistics</section>
    </ProjectManagerDialog>)
    expect(html).toContain('role="dialog"')
    expect(html).toContain('aria-modal="true"')
    expect(html).toContain('aria-labelledby="project-manager-title"')
    expect(html).toContain('aria-label="关闭项目管理"')
    expect(html).toContain('</header><div class="transaction-modal-content"><section aria-label="项目筛选与统计">')
    expect(html.indexOf('Fixture statistics')).toBeLessThan(html.indexOf('项目配置'))
    expect(html).toContain('查看账本')
    expect(html).toContain('开关与日期')
  })

  it('retains read-only project access without exposing configuration writes', () => {
    const html = renderToStaticMarkup(<ProjectManagerDialog api={api} ledgers={[{ ...ledger, role: 'VIEWER' }]}
      initialLedgerId={ledger.id} onClose={() => {}} onChanged={() => {}} />)
    expect(html).toContain('Fixture project')
    expect(html).toContain('适用账本')
    expect(html).toContain('disabled="">新建项目')
    expect(html).not.toContain('开关与日期')
  })
})
