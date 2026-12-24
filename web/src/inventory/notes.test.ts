import { describe, expect, it } from 'vitest'
import { INVENTORY_NOTE_MAX_LENGTH, normalizeInventoryNote } from './notes'

describe('inventory note normalization', () => {
  it('trims outer whitespace while retaining Unicode, internal spacing, and line breaks', () => {
    expect(normalizeInventoryNote('  本月用途 🍊\n第二行  保留\t间隔  ')).toBe('本月用途 🍊\n第二行  保留\t间隔')
    expect(normalizeInventoryNote('一行\r\n二行')).toBe('一行\r\n二行')
  })

  it('uses null for an explicitly cleared note', () => {
    for (const value of [null, '', ' \t\r\n ']) expect(normalizeInventoryNote(value)).toBeNull()
  })

  it('enforces the same 300-code-unit limit as the editor and API', () => {
    expect(normalizeInventoryNote('a'.repeat(INVENTORY_NOTE_MAX_LENGTH))).toHaveLength(300)
    expect(normalizeInventoryNote('🍊'.repeat(150))).toHaveLength(300)
    for (const value of ['a'.repeat(301), '🍊'.repeat(151), ` ${'a'.repeat(300)}`]) {
      expect(() => normalizeInventoryNote(value)).toThrow('备注最多 300 个字符')
    }
  })

  it('rejects unsupported values, control characters, and isolated surrogates rather than dropping them', () => {
    for (const value of [undefined, 123, true, {}, [], 'a\u0000b', '\u000b', '\u007f', '\u0085', '\ud800', '\udfff']) {
      expect(() => normalizeInventoryNote(value)).toThrow()
    }
  })
})
