export function normalizeStatementLabel(value: string | null | undefined) {
  return (value ?? '').normalize('NFKC').replace(/[\s\p{Cf}]/gu, '').replace(/[‐‑‒–—]/gu, '-')
}

export function nonBlank(value: string | null | undefined) {
  if (typeof value !== 'string') return null
  const normalized = value.replace(/\s+/g, ' ').trim()
  return normalized ? normalized : null
}

export function normalizeMerchant(value: string | null | undefined) {
  const normalized = nonBlank(value)
  return normalized ? normalized.toLocaleLowerCase('zh-CN') : null
}

function redactIdentifierToken(token: string) {
  if (/^\d{8,}$/.test(token)) return '[已隐藏编号]'
  if (/^(?=.*\d)[a-z0-9_-]{12,}$/i.test(token)) return '[已隐藏编号]'
  return token
}

export function sanitizePersistedText(value: string | null | undefined) {
  const normalized = nonBlank(value)
  if (!normalized) return null
  const sanitized = normalized
    .replace(/[A-Za-z0-9_-]{12,}|\d{8,}/g, redactIdentifierToken)
    .replace(/\s+/g, ' ')
    .trim()
  return sanitized || null
}

export function joinSafeNote(...parts: (string | null | undefined)[]) {
  const cleaned = parts.map(sanitizePersistedText).filter((value): value is string => Boolean(value))
  return cleaned.length ? cleaned.join(' · ') : ''
}

export function containsSearchText(values: readonly string[], search: string) {
  const needle = search.trim().toLocaleLowerCase('zh-CN')
  if (!needle) return true
  return values.some((value) => value.toLocaleLowerCase('zh-CN').includes(needle))
}
