export function focusedDetailIndex(
  count: number,
  bounds: (index: number) => { top: number; bottom: number },
  focusLine: number,
  preferred = -1,
) {
  if (count === 0) return -1
  if (preferred >= 0 && preferred < count) {
    const candidate = bounds(preferred)
    if (candidate.top <= focusLine && candidate.bottom >= focusLine) return preferred
  }
  let low = 0
  let high = count - 1
  let current = 0
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    if (bounds(middle).top <= focusLine) {
      current = middle
      low = middle + 1
    } else high = middle - 1
  }
  const rowTop = bounds(current).top
  while (current > 0 && Math.abs(bounds(current - 1).top - rowTop) < 1) current--
  return current
}

export function detailProgress(index: number, count: number) {
  return count <= 1 ? 0 : Math.max(0, Math.min(100, index / (count - 1) * 100))
}
