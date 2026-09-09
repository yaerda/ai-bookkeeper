import type { ProjectBinding, ProjectSelection } from './types'
import { parseProjectIds } from './validation'

export function selectedProjectIds(selection: ProjectSelection, projects: readonly ProjectBinding[]) {
  return selection === undefined
    ? projects.filter((project) => project.active).map((project) => project.projectId)
    : [...selection]
}

export function toggleProjectSelection(selection: ProjectSelection, projects: readonly ProjectBinding[], id: string) {
  if (!projects.some((project) => project.projectId === id)) throw new Error('该项目不适用于当前账本')
  const selected = new Set(selectedProjectIds(selection, projects))
  if (selected.has(id)) selected.delete(id)
  else selected.add(id)
  return [...selected]
}

export function transactionsForProject<T extends { projectIds?: string[] | null }>(transactions: readonly T[], projectId: string | null): T[] {
  return projectId === null ? [...transactions] : transactions.filter((transaction) => parseProjectIds(transaction.projectIds).includes(projectId))
}

export function importNeedsProjectConfirmation(
  projects: readonly ProjectBinding[], selectedRows: readonly { projectIds?: string[] | null }[],
) {
  return projects.some((project) => project.active) && selectedRows.some((row) => !row.projectIds?.length)
}
