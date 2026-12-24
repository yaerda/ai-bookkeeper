const graphemes = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter('zh-CN', { granularity: 'grapheme' })
  : null

export function avatarInitial(name: string, fallback = '?') {
  const text = name.trim()
  const first = graphemes?.segment(text)[Symbol.iterator]().next().value?.segment ?? Array.from(text)[0]
  return first ? first.toUpperCase() : fallback
}
