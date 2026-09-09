import type { BookkeeperApi } from '../api'
import type { LedgerCategory } from '../types'
import type { AiSourceCategory } from '../ai/types'
import { validateAiCategorySources } from '../ai/validation'
import type { StatementCategoryMatch } from './categoryMatching'
import type { ParsedStatementFile } from './types'

export interface AiCategoryContext {
  api: BookkeeperApi
  parsed: ParsedStatementFile | null
  ledgerId: string
  snapshotKey: string
  catalogSignature: string
}

export function categoryCatalogSignature(categories: readonly LedgerCategory[]) {
  return JSON.stringify([...categories].sort((left, right) => left.id - right.id)
    .map(({ id, name, type, isSystem }) => ({ id, name, type, isSystem })))
}

export function sameAiCategoryContext(left: AiCategoryContext, right: AiCategoryContext) {
  return left.api === right.api && left.parsed === right.parsed && left.ledgerId === right.ledgerId &&
    left.snapshotKey === right.snapshotKey && left.catalogSignature === right.catalogSignature
}

export function prepareAiCategoryRequest(matches: readonly StatementCategoryMatch[]) {
  const keys = new Map<string, string>()
  const sources: AiSourceCategory[] = matches.map((match, index) => {
    if (!match.type) throw new Error('请先确认来源分类的收支类型')
    const sourceId = `category-${index}`
    keys.set(sourceId, match.key)
    return { sourceId, name: match.sourceCategory, type: match.type }
  })
  return { keys, sourceCategories: validateAiCategorySources(sources) }
}
