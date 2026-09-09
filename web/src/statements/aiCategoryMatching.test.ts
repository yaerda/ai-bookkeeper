import { describe, expect, it } from 'vitest'
import { BookkeeperApi } from '../api'
import type { LedgerCategory } from '../types'
import { categoryCatalogSignature, prepareAiCategoryRequest, sameAiCategoryContext } from './aiCategoryMatching'
import type { AiCategoryContext } from './aiCategoryMatching'
import type { ParsedStatementFile } from './types'

const category: LedgerCategory = { id: 77, name: '自定义生活用品', type: 'EXPENSE', icon: 'tag', color: '#123456', sortOrder: 5, isSystem: false }
function parsed(): ParsedStatementFile {
  return { provider: 'ALIPAY', fileName: 'synthetic.csv', fileFingerprint: 'same-file', timeZone: 'Asia/Shanghai', warnings: [], rows: [] }
}
const api = new BookkeeperApi('https://api.example/api', async () => 'fixture-token')
const scope: AiCategoryContext = { api, parsed: parsed(), ledgerId: 'ledger', snapshotKey: 'ledger:0', catalogSignature: categoryCatalogSignature([category]) }

describe('AI category request context', () => {
  it('fingerprints the whole custom catalog without depending on display order', () => {
    const second = { ...category, id: 78, name: '其他', isSystem: true }
    expect(categoryCatalogSignature([category, second])).toBe(categoryCatalogSignature([second, category]))
    expect(categoryCatalogSignature([category])).not.toBe(categoryCatalogSignature([{ ...category, name: '已变化' }]))
    expect(categoryCatalogSignature([category])).not.toBe(categoryCatalogSignature([{ ...category, type: 'INCOME' }]))
  })

  it('rejects stale account/API, file, ledger, catalog and refresh contexts', () => {
    expect(sameAiCategoryContext(scope, { ...scope })).toBe(true)
    for (const changed of [
      { ...scope, api: new BookkeeperApi('https://api.example/api', async () => 'other-account') },
      { ...scope, parsed: parsed() },
      { ...scope, ledgerId: 'other-ledger' },
      { ...scope, snapshotKey: 'ledger:1' },
      { ...scope, catalogSignature: categoryCatalogSignature([]) },
    ]) expect(sameAiCategoryContext(scope, changed)).toBe(false)
  })

  it('projects groups to names/types and opaque IDs, without counts or row metadata', () => {
    const input = prepareAiCategoryRequest([
      { key: 'private-internal-key', sourceCategory: '交通出行', type: 'EXPENSE', rowCount: 100, categoryId: null, reason: 'unmatched' },
      { key: 'other-private-key', sourceCategory: '交通出行', type: 'INCOME', rowCount: 2, categoryId: null, reason: 'unmatched' },
    ])
    expect(input.sourceCategories).toEqual([
      { sourceId: 'category-0', name: '交通出行', type: 'EXPENSE' },
      { sourceId: 'category-1', name: '交通出行', type: 'INCOME' },
    ])
    expect(input.keys.get('category-0')).toBe('private-internal-key')
    expect(JSON.stringify(input.sourceCategories)).not.toContain('private-internal-key')
    expect(JSON.stringify(input.sourceCategories)).not.toContain('rowCount')
  })
})
