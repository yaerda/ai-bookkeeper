import type { CategorySummary } from './calculations'
import type { LedgerCategory, Transaction, TransactionType } from './types'

const palette = [
  '#52683e', '#e59362', '#8aa398', '#d4b65e', '#a484ae', '#df7771',
  '#5e8da0', '#94795b', '#7d8b48', '#b46b86', '#6f80ab', '#b39a54',
]
const validColor = (value: string | null | undefined) =>
  value && /^#[0-9a-f]{6}$/i.test(value) ? value : undefined

export interface ExpenseDonutSegment extends CategorySummary {
  color: string
  start: number
  end: number
}

export const donutGeometry = { width: 400, centerX: 200, outerRadius: 74, innerRadius: 49 }

export function categoryDonutSegments(
  categories: readonly CategorySummary[],
  catalog: readonly Pick<LedgerCategory, 'name' | 'type' | 'color'>[],
  transactions: readonly Pick<Transaction, 'type' | 'categoryName' | 'categoryColor' | 'deletedAt'>[],
  type: TransactionType = 'EXPENSE',
): ExpenseDonutSegment[] {
  const colors = new Map<string, string>()
  for (const transaction of transactions) {
    const color = validColor(transaction.categoryColor)
    const name = transaction.categoryName || '未分类'
    if (transaction.type === type && transaction.deletedAt == null && color && !colors.has(name)) {
      colors.set(name, color)
    }
  }
  for (const category of catalog) {
    const color = validColor(category.color)
    if (category.type === type && color) colors.set(category.name, color)
  }
  const visible = categories.filter((category) => Number.isFinite(category.amount) && category.amount > 0)
  const total = visible.reduce((sum, category) => sum + category.amount, 0)
  if (!total || !Number.isFinite(total)) return []
  let accumulated = 0
  return visible.map((category, index) => {
    const start = accumulated / total
    accumulated += category.amount
    return {
      ...category,
      color: colors.get(category.name) ?? palette[index % palette.length],
      start,
      end: index === visible.length - 1 ? 1 : accumulated / total,
    }
  })
}

export { categoryDonutSegments as expenseDonutSegments }

export function donutPoint(fraction: number, radius: number, centerY: number) {
  const angle = fraction * Math.PI * 2 - Math.PI / 2
  return {
    x: donutGeometry.centerX + Math.cos(angle) * radius,
    y: centerY + Math.sin(angle) * radius,
  }
}

export function donutSegmentPath(segment: Pick<ExpenseDonutSegment, 'start' | 'end'>, centerY: number) {
  const { centerX, outerRadius: outer, innerRadius: inner } = donutGeometry
  if (segment.end - segment.start >= 1) {
    return `M ${centerX} ${centerY - outer} A ${outer} ${outer} 0 1 1 ${centerX} ${centerY + outer}
      A ${outer} ${outer} 0 1 1 ${centerX} ${centerY - outer}
      L ${centerX} ${centerY - inner} A ${inner} ${inner} 0 1 0 ${centerX} ${centerY + inner}
      A ${inner} ${inner} 0 1 0 ${centerX} ${centerY - inner} Z`
  }
  const start = donutPoint(segment.start, outer, centerY)
  const end = donutPoint(segment.end, outer, centerY)
  const innerEnd = donutPoint(segment.end, inner, centerY)
  const innerStart = donutPoint(segment.start, inner, centerY)
  const large = segment.end - segment.start > 0.5 ? 1 : 0
  return `M ${start.x} ${start.y} A ${outer} ${outer} 0 ${large} 1 ${end.x} ${end.y}
    L ${innerEnd.x} ${innerEnd.y} A ${inner} ${inner} 0 ${large} 0 ${innerStart.x} ${innerStart.y} Z`
}

export function expenseDonutLabels(segments: readonly ExpenseDonutSegment[]) {
  const sides = segments.map((segment) => {
    const fraction = (segment.start + segment.end) / 2
    return { segment, fraction, right: Math.cos(fraction * Math.PI * 2 - Math.PI / 2) >= 0 }
  })
  const sideCount = Math.max(sides.filter((item) => item.right).length, sides.filter((item) => !item.right).length)
  const height = Math.max(250, sideCount * 36 + 56)
  const labels = sides.map((item) => ({
    ...item,
    point: donutPoint(item.fraction, donutGeometry.outerRadius, height / 2),
    y: donutPoint(item.fraction, donutGeometry.outerRadius + 14, height / 2).y,
  }))
  for (const right of [false, true]) {
    const group = labels.filter((label) => label.right === right).sort((a, b) => a.y - b.y)
    for (let index = 0; index < group.length; index++) {
      group[index].y = Math.max(group[index].y, index ? group[index - 1].y + 36 : 28)
    }
    for (let index = group.length - 1; index >= 0; index--) {
      group[index].y = Math.min(group[index].y, index === group.length - 1 ? height - 32 : group[index + 1].y - 36)
    }
  }
  return { height, labels }
}
