import { describe, expect, it } from 'vitest'
import type { ProjectBinding } from './types'
import { importNeedsProjectConfirmation, selectedProjectIds, toggleProjectSelection, transactionsForProject } from './selection'
import { compareProjectAmounts, parseProjectList, parseProjectScope, parseProjectStats, projectMinorUnits, validProjectDate } from './validation'

const ledgerId = '11111111-1111-4111-8111-111111111111'
const projectId = '22222222-2222-4222-8222-222222222222'
const endedId = '33333333-3333-4333-8333-333333333333'
const active: ProjectBinding = {
  projectId, ledgerId, name: '旅行', enabled: true, startDate: '2026-09-01', endDate: '2026-09-30',
  timeZone: 'Asia/Shanghai', version: 1, active: true, canEdit: true,
}
const ended: ProjectBinding = { ...active, projectId: endedId, name: '过往项目', enabled: false, active: false }

describe('project selection intent', () => {
  it('defaults only unspecified selections and never restores an explicit opt-out', () => {
    expect(selectedProjectIds(undefined, [active, ended])).toEqual([projectId])
    expect(selectedProjectIds([], [active, ended])).toEqual([])
    expect(toggleProjectSelection(undefined, [active, ended], projectId)).toEqual([])
    expect(selectedProjectIds([], [{ ...active, version: 2 }])).toEqual([])
  })

  it('supports explicitly choosing ended projects and rejects unrelated IDs', () => {
    expect(toggleProjectSelection([], [active, ended], endedId)).toEqual([endedId])
    expect(selectedProjectIds([endedId], [active, ended])).toEqual([endedId])
    expect(() => toggleProjectSelection([], [active], endedId)).toThrow('不适用')
  })

  it('requests confirmation for untagged imports only while a project is active', () => {
    expect(importNeedsProjectConfirmation([active], [{ projectIds: [] }])).toBe(true)
    expect(importNeedsProjectConfirmation([active], [{ projectIds: [projectId] }])).toBe(false)
    expect(importNeedsProjectConfirmation([ended], [{ projectIds: [] }])).toBe(false)
    expect(importNeedsProjectConfirmation([active], [])).toBe(false)
  })

  it('filters without changing dates, ledger records or adding duplicate transactions', () => {
    const tagged = { syncId: 'one', date: 100, amount: 10, projectIds: [projectId, endedId] }
    const plain = { syncId: 'two', date: 200, amount: 20, projectIds: [] }
    const source = [tagged, plain]
    expect(transactionsForProject(source, projectId)).toEqual([tagged])
    expect(transactionsForProject(source, null)).toEqual(source)
    expect(source).toHaveLength(2)
    expect(tagged.date).toBe(100)
  })
})

describe('project service boundaries', () => {
  it('binds configuration to the requested ledger/project and keeps viewers read-only', () => {
    expect(parseProjectList({ ledgerId, role: 'EDITOR', projects: [active, ended] }, ledgerId).projects).toHaveLength(2)
    expect(() => parseProjectList({ ledgerId, role: 'VIEWER', projects: [active] }, ledgerId)).toThrow()
    expect(() => parseProjectList({ ledgerId: projectId, role: 'OWNER', projects: [active] }, ledgerId)).toThrow()
    expect(() => parseProjectScope({ projectId, name: '旅行', ledgers: [active, active] }, projectId)).toThrow()
    expect(() => parseProjectScope({ projectId, name: '旅行', ledgers: [ended] }, projectId)).toThrow()
  })

  it('validates date ranges and a single shared timezone', () => {
    expect(validProjectDate('2026-02-28')).toBe(true)
    expect(validProjectDate('2026-02-30')).toBe(false)
    for (const invalid of [
      { ...active, startDate: '2026-10-01' }, { ...active, timeZone: 'UTC' }, { ...active, enabled: false },
    ]) expect(() => parseProjectList({ ledgerId, role: 'OWNER', projects: [invalid] }, ledgerId)).toThrow()
  })

  it('checks exact signed totals and rejects duplicate or out-of-scope ledger statistics', () => {
    const ledger = { ledgerId, ledgerName: '家庭', transactionCount: 2, income: '0.1', expense: '0.3', balance: '-0.2' }
    const stats = { projectId, name: '旅行', currency: 'CNY', transactionCount: 2, income: '0.1', expense: '0.3', balance: '-0.2', ledgers: [ledger] }
    expect(parseProjectStats(stats, projectId, ledgerId).balance).toBe('-0.20')
    expect(projectMinorUnits('900719925474099.99')).toBe(90071992547409999n)
    expect(() => parseProjectStats({ ...stats, balance: '0.2' }, projectId)).toThrow()
    expect(() => parseProjectStats({ ...stats, ledgers: [ledger, ledger] }, projectId)).toThrow()
    expect(() => parseProjectStats(stats, projectId, endedId)).toThrow()
  })

  it('preserves valid historical precision and rounds only the displayed currency', () => {
    const ledger = { ledgerId, ledgerName: '家庭', transactionCount: 1, income: '0', expense: '0.105', balance: '-0.105' }
    const stats = { projectId, name: '旅行', currency: 'CNY', transactionCount: 1, income: '0', expense: '0.105', balance: '-0.105', ledgers: [ledger] }
    expect(parseProjectStats(stats, projectId).expense).toBe('0.105')
    expect(projectMinorUnits('-0.105')).toBe(-11n)
    expect(compareProjectAmounts('0.104', '0.103')).toBe(1)
    expect(() => parseProjectStats({ ...stats, balance: '-0.10' }, projectId)).toThrow()
  })
})
