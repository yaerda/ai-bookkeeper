export const INVENTORY_NOTE_MAX_LENGTH = 300

export function normalizeInventoryNote(value: unknown): string | null {
  if (value === null) return null
  if (typeof value !== 'string') throw new Error('备注必须为文字')
  if (value.length > INVENTORY_NOTE_MAX_LENGTH) throw new Error(`备注最多 ${INVENTORY_NOTE_MAX_LENGTH} 个字符`)
  // oxlint-disable-next-line no-control-regex -- Reject control characters while allowing multiline notes.
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\uD800-\uDFFF]/u.test(value)) {
    throw new Error('备注包含不支持的字符')
  }
  return value.trim() || null
}
