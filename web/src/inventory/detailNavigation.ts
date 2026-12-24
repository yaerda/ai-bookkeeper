import { dialogViewportStyle } from '../dialogViewport'
import type { InventoryGroup } from './calculations'
import type { InventoryAssetSection } from './presentation'
import type { InventoryAssetClass } from './types'

export interface InventoryNavigationItem {
  id: string
  assetClass: InventoryAssetClass
  channelKey: string
  channelLabel: string
  channelSummary: InventoryGroup | null
  carriedCount: number
}

export function inventoryDetailNavigationItems(sections: readonly InventoryAssetSection[], totalsAvailable: boolean): InventoryNavigationItem[] {
  return sections.flatMap((section) => section.channels.flatMap((channel) => {
    const carriedCount = channel.entries.filter((entry) => entry.carried).length
    return channel.entries.map((entry) => ({
      id: entry.id, assetClass: section.assetClass, channelKey: channel.summary.key, channelLabel: channel.summary.label,
      channelSummary: totalsAvailable ? channel.summary : null, carriedCount,
    }))
  }))
}

export function focusedDetailIndex(
  count: number,
  bounds: (index: number) => { top: number; bottom: number },
  focusLine: number,
  preferred = -1,
) {
  if (count === 0) return -1
  const measured = new Map<number, { top: number; bottom: number }>()
  const read = (index: number) => {
    const cached = measured.get(index)
    if (cached) return cached
    const value = bounds(index)
    measured.set(index, value)
    return value
  }
  const distance = (index: number) => {
    const value = read(index)
    return Math.max(value.top - focusLine, focusLine - value.bottom, 0)
  }
  if (preferred >= 0 && preferred < count) {
    const candidate = read(preferred)
    if (candidate.top <= focusLine && candidate.bottom >= focusLine) return preferred
  }
  let low = 0
  let high = count - 1
  let current = 0
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    if (read(middle).top <= focusLine) {
      current = middle
      low = middle + 1
    } else high = middle - 1
  }
  const lastInRow = current
  const rowTop = read(current).top
  while (current > 0 && Math.abs(read(current - 1).top - rowTop) < 1) current--
  let selected = current
  for (let index = current + 1; index <= Math.min(lastInRow + 1, count - 1); index++) {
    if (distance(index) < distance(selected)) selected = index
  }
  return selected
}

export function detailProgress(index: number, count: number) {
  return count <= 1 ? 0 : Math.max(0, Math.min(100, index / (count - 1) * 100))
}

export function inventoryDetailOffset(region: HTMLElement) {
  if (region.closest('.inventory-dialog-content')) return 12
  const header = region.ownerDocument.querySelector('.topbar')
  return Math.ceil(header?.getBoundingClientRect().height ?? 74) + 12
}

export function inventoryDetailViewport(region: HTMLElement) {
  const visualViewport = dialogViewportStyle(window.visualViewport)
  const screenTop = visualViewport?.top ?? 0
  const screenBottom = screenTop + (visualViewport?.height ?? window.innerHeight)
  const container = region.closest<HTMLElement>('.inventory-dialog-content')?.getBoundingClientRect()
  const top = Math.max(screenTop, container?.top ?? screenTop) + inventoryDetailOffset(region)
  const bottom = Math.max(top, Math.min(screenBottom, container?.bottom ?? screenBottom))
  return { top, bottom, center: (top + bottom) / 2 }
}

export function detailTailSpace(viewportHeight: number, lastEntryHeight: number) {
  return Math.max(0, (viewportHeight - lastEntryHeight) / 2)
}

export function updateInventoryDetailSpace(region: HTMLElement, lastEntry?: HTMLElement) {
  const viewport = inventoryDetailViewport(region)
  const last = lastEntry ?? Array.from(region.querySelectorAll<HTMLElement>('.inventory-entry[data-entry-id]')).at(-1)
  // Keep the final card reachable at the same center line as earlier cards.
  const space = last ? detailTailSpace(viewport.bottom - viewport.top, last.getBoundingClientRect().height) : 0
  const value = `${Math.ceil(space)}px`
  if (region.style.getPropertyValue('--inventory-tail-space') !== value) {
    region.style.setProperty('--inventory-tail-space', value)
  }
  return viewport
}

export function scrollToInventoryDetail(region: HTMLElement, target: HTMLElement) {
  const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
  const viewport = updateInventoryDetailSpace(region)
  const bounds = target.getBoundingClientRect()
  const targetCenter = bounds.top + Math.min(bounds.height, viewport.bottom - viewport.top) / 2
  const delta = targetCenter - viewport.center
  const scrollContainer = region.closest<HTMLElement>('.inventory-dialog-content')
  if (scrollContainer) {
    scrollContainer.scrollTo({ top: scrollContainer.scrollTop + delta, behavior })
  } else window.scrollTo({ top: window.scrollY + delta, behavior })
}
