import { describe, expect, it } from 'vitest'
import { detailProgress, focusedDetailIndex } from './detailNavigation'

describe('asset detail navigation', () => {
  it('tracks the visible row and preserves an explicitly focused item in a multi-column row', () => {
    const rows = [0, 0, 0, 240, 240, 500].map((top) => ({ top, bottom: top + 220 }))
    expect(focusedDetailIndex(rows.length, (index) => rows[index], 100)).toBe(0)
    expect(focusedDetailIndex(rows.length, (index) => rows[index], 100, 2)).toBe(2)
    expect(focusedDetailIndex(rows.length, (index) => rows[index], 300, 2)).toBe(3)
    expect(focusedDetailIndex(rows.length, (index) => rows[index], 600)).toBe(5)
  })

  it('finds a position in a long list without measuring every item per scroll frame', () => {
    let reads = 0
    const index = focusedDetailIndex(2000, (index) => {
      reads++
      return { top: index * 100, bottom: index * 100 + 90 }
    }, 155550)
    expect(index).toBe(1555)
    expect(reads).toBeLessThan(20)
  })

  it('handles empty, beginning and end positions without invalid percentages', () => {
    expect(focusedDetailIndex(0, () => ({ top: 0, bottom: 0 }), 0)).toBe(-1)
    expect(focusedDetailIndex(1, () => ({ top: 100, bottom: 200 }), 0)).toBe(0)
    expect(detailProgress(0, 1)).toBe(0)
    expect(detailProgress(0, 10)).toBe(0)
    expect(detailProgress(9, 10)).toBe(100)
    expect(detailProgress(4, 9)).toBe(50)
  })
})
