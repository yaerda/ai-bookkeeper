import { describe, expect, it } from 'vitest'
import { categoryDonutSegments, donutGeometry, donutSegmentPath, expenseDonutLabels, expenseDonutSegments } from './expenseDonut'
import type { CategorySummary } from './calculations'

function summary(name: string, amount: number, total = 100): CategorySummary {
  return { name, amount, percentage: amount / total * 100 }
}

describe('expense category donut', () => {
  it('uses actual amounts and closes the full circle without a fixed percentage', () => {
    const segments = expenseDonutSegments([
      summary('餐饮', 60), summary('交通', 30), summary('购物', 10),
    ], [], [])
    expect(segments.map(({ start, end }) => [start, end])).toEqual([[0, 0.6], [0.6, 0.9], [0.9, 1]])
    expect(new Set(segments.map((segment) => segment.color)).size).toBe(3)
    expect(segments.reduce((total, segment) => total + segment.end - segment.start, 0)).toBeCloseTo(1)
  })

  it('uses the expense catalog color first and retains historical snapshot colors when absent', () => {
    const segments = expenseDonutSegments([summary('餐饮', 60), summary('旧分类', 40)], [
      { name: '餐饮', type: 'EXPENSE', color: '#123ABC' },
      { name: '餐饮', type: 'INCOME', color: '#FF0000' },
    ], [
      { categoryName: '餐饮', categoryColor: '#AABBCC', type: 'EXPENSE', deletedAt: null },
      { categoryName: '旧分类', categoryColor: '#654321', type: 'EXPENSE', deletedAt: null },
    ])
    expect(segments.map((segment) => segment.color)).toEqual(['#123ABC', '#654321'])
  })

  it('does not take colors from deleted or income transactions and rejects non-color CSS', () => {
    const segments = expenseDonutSegments([summary('餐饮', 100)], [
      { name: '餐饮', type: 'EXPENSE', color: 'url(https://example.invalid/image)' },
    ], [
      { categoryName: '餐饮', categoryColor: '#FF0000', type: 'INCOME', deletedAt: null },
      { categoryName: '餐饮', categoryColor: '#00FF00', type: 'EXPENSE', deletedAt: 1 },
    ])
    expect(segments[0].color).toBe('#52683e')
  })

  it('uses only income catalog and snapshot colors in income mode', () => {
    const segments = categoryDonutSegments([summary('其他', 60), summary('旧收入', 40)], [
      { name: '其他', type: 'EXPENSE', color: '#FF0000' },
      { name: '其他', type: 'INCOME', color: '#009688' },
    ], [
      { categoryName: '其他', categoryColor: '#AABBCC', type: 'INCOME', deletedAt: null },
      { categoryName: '旧收入', categoryColor: '#654321', type: 'INCOME', deletedAt: null },
      { categoryName: '旧收入', categoryColor: '#FF0000', type: 'EXPENSE', deletedAt: null },
    ], 'INCOME')
    expect(segments.map((segment) => segment.color)).toEqual(['#009688', '#654321'])
  })

  it('keeps every category rather than silently dropping categories after the sixth', () => {
    const categories = Array.from({ length: 12 }, (_, index) => summary(`分类${index}`, 10, 120))
    const segments = expenseDonutSegments(categories, [], [])
    expect(segments).toHaveLength(12)
    expect(segments.at(-1)?.end).toBe(1)
    expect(segments.map((segment) => segment.name)).toEqual(categories.map((category) => category.name))
  })

  it('handles empty and zero expenses without colored placeholder segments', () => {
    expect(expenseDonutSegments([], [], [])).toEqual([])
    expect(expenseDonutSegments([summary('餐饮', 0, 1)], [], [])).toEqual([])
  })

  it('draws a complete annulus for a single category and finite arcs for multiple categories', () => {
    const single = expenseDonutSegments([summary('餐饮', 100)], [], [])[0]
    const path = donutSegmentPath(single, 125)
    expect(path.match(/A /g)).toHaveLength(4)
    expect(path).not.toContain('NaN')
    const segments = expenseDonutSegments([summary('餐饮', 60), summary('交通', 40)], [], [])
    expect(donutSegmentPath(segments[0], 125)).toContain(`A ${donutGeometry.outerRadius} ${donutGeometry.outerRadius} 0 1 1`)
    expect(donutSegmentPath(segments[1], 125)).toContain(`A ${donutGeometry.outerRadius} ${donutGeometry.outerRadius} 0 0 1`)
  })

  it('separates crowded category and amount callouts on both sides', () => {
    const segments = expenseDonutSegments([
      summary('主要分类', 93),
      ...Array.from({ length: 7 }, (_, index) => summary(`小分类${index}`, 1)),
    ], [], [])
    const layout = expenseDonutLabels(segments)
    expect(layout.labels).toHaveLength(8)
    for (const right of [false, true]) {
      const labels = layout.labels.filter((label) => label.right === right).sort((a, b) => a.y - b.y)
      for (let index = 0; index < labels.length; index++) {
        expect(labels[index].y).toBeGreaterThanOrEqual(28)
        expect(labels[index].y).toBeLessThanOrEqual(layout.height - 32)
        if (index) expect(labels[index].y - labels[index - 1].y).toBeGreaterThanOrEqual(36)
      }
    }
  })
})
