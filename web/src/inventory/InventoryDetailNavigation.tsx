import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { detailProgress, focusedDetailIndex } from './detailNavigation'
import type { InventoryAssetClass } from './types'

export interface InventoryNavigationItem {
  id: string
  name: string
  channelName: string
  personName: string
  assetClass: InventoryAssetClass
}

export function InventoryDetailNavigation({ entries, region }: {
  entries: InventoryNavigationItem[]
  region: RefObject<HTMLDivElement | null>
}) {
  const [activeId, setActiveId] = useState(entries[0]?.id ?? '')
  const [stickyTop, setStickyTop] = useState(90)
  const [error, setError] = useState('')
  const preferred = useRef('')
  const navigation = useRef<HTMLElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const activeIndex = Math.max(0, entries.findIndex((entry) => entry.id === activeId))

  useEffect(() => {
    const container = region.current
    if (!container || !entries.length) return
    const scrollContainer = container.closest<HTMLElement>('.inventory-dialog-content')
    const scrollTarget = scrollContainer ?? window
    const elements = new Map(Array.from(container.querySelectorAll<HTMLElement>('.inventory-entry[data-entry-id]'))
      .map((element) => [element.dataset.entryId, element]))
    const ordered = entries.flatMap((entry) => {
      const element = elements.get(entry.id)
      return element ? [{ id: entry.id, element }] : []
    })
    let frame = 0
    let offset = 90
    const update = () => {
      frame = 0
      const bounds = scrollContainer?.getBoundingClientRect()
      const viewportTop = (bounds?.top ?? 0) + offset
      const viewportBottom = Math.min(bounds?.bottom ?? window.innerHeight, window.innerHeight)
      const available = Math.max(0, Math.min(
        680, entries.length * 84 + 48, viewportBottom - viewportTop - 16,
        container.getBoundingClientRect().bottom - viewportTop - 8,
      ))
      if (navigation.current) {
        navigation.current.style.height = `${Math.floor(available)}px`
        navigation.current.style.visibility = available < 90 ? 'hidden' : 'visible'
      }
      const preferredIndex = ordered.findIndex((item) => item.id === preferred.current)
      const index = focusedDetailIndex(ordered.length, (index) => ordered[index].element.getBoundingClientRect(), viewportTop + 64, preferredIndex)
      if (index >= 0) {
        const id = ordered[index].id
        setActiveId(id)
        const button = list.current?.querySelector<HTMLElement>(`[data-jump-id="${id}"]`)
        if (button && list.current) {
          const top = button.offsetTop
          if (top < list.current.scrollTop || top + button.offsetHeight > list.current.scrollTop + list.current.clientHeight) {
            list.current.scrollTop = Math.max(0, top - list.current.clientHeight / 2 + button.offsetHeight / 2)
          }
        }
      }
    }
    const schedule = () => { if (!frame) frame = window.requestAnimationFrame(update) }
    const measure = () => {
      const header = scrollContainer ? null : document.querySelector('.topbar')
      offset = scrollContainer ? 12 : Math.ceil(header?.getBoundingClientRect().height ?? 74) + 12
      setStickyTop(offset)
      container.style.setProperty('--inventory-anchor-offset', `${offset + 8}px`)
      schedule()
    }
    const focus = (event: FocusEvent) => {
      const element = event.target instanceof Element ? event.target.closest<HTMLElement>('.inventory-entry[data-entry-id]') : null
      if (element && container.contains(element)) {
        preferred.current = element.dataset.entryId ?? ''
        setActiveId(preferred.current)
      }
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(container)
    if (scrollContainer) observer?.observe(scrollContainer)
    const header = scrollContainer ? null : document.querySelector('.topbar')
    if (header) observer?.observe(header)
    scrollTarget.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', measure)
    container.addEventListener('focusin', focus)
    return () => {
      if (frame) window.cancelAnimationFrame(frame)
      observer?.disconnect()
      scrollTarget.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', measure)
      container.removeEventListener('focusin', focus)
      container.style.removeProperty('--inventory-anchor-offset')
    }
  }, [entries, region])

  useEffect(() => {
    const container = list.current
    const button = container?.querySelector<HTMLElement>('[aria-current="true"]')
    if (!container || !button) return
    const top = button.offsetTop
    if (top < container.scrollTop || top + button.offsetHeight > container.scrollTop + container.clientHeight) {
      container.scrollTop = Math.max(0, top - container.clientHeight / 2 + button.offsetHeight / 2)
    }
  }, [activeId])

  const jump = (index: number, keyboard = false) => {
    const entry = entries[index]
    const element = entry && region.current?.querySelector<HTMLElement>(`[data-entry-id="${entry.id}"]`)
    if (!entry || !element) {
      setError('条目正在更新，请稍后重试定位')
      return
    }
    preferred.current = entry.id
    setActiveId(entry.id)
    setError('')
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
    const scrollContainer = region.current?.closest<HTMLElement>('.inventory-dialog-content')
    if (scrollContainer) {
      scrollContainer.scrollTo({
        top: scrollContainer.scrollTop + element.getBoundingClientRect().top - scrollContainer.getBoundingClientRect().top - stickyTop - 8,
        behavior,
      })
    } else element.scrollIntoView({ block: 'start', behavior })
    if (keyboard) list.current?.querySelector<HTMLButtonElement>(`[data-jump-id="${entry.id}"]`)?.focus({ preventScroll: true })
    else element.focus({ preventScroll: true })
  }

  return <nav ref={navigation} className="inventory-detail-navigation" aria-label="资产明细快速定位"
    style={{ top: stickyTop, height: Math.min(680, entries.length * 84 + 48), maxHeight: `calc(100dvh - ${stickyTop + 16}px)` }}>
    <div className="inventory-detail-position"><span>资产定位</span><strong>{activeIndex + 1}</strong><small>/{entries.length}</small></div>
    <div className="inventory-detail-rail">
      <div className="inventory-detail-track" aria-hidden="true"><i style={{ height: `${detailProgress(activeIndex, entries.length)}%` }} /></div>
      <div className="inventory-detail-jumps" ref={list}>
        {entries.map((entry, index) => <button key={entry.id} className="inventory-detail-jump" data-asset-class={entry.assetClass}
          data-jump-id={entry.id} aria-current={index === activeIndex ? 'true' : undefined} tabIndex={index === activeIndex ? 0 : -1}
          title={`${entry.channelName} · ${entry.name} · ${entry.personName}`} aria-label={`跳转到第 ${index + 1} 项：${entry.channelName}，${entry.name}，${entry.personName}`}
          onClick={() => jump(index)} onKeyDown={(event) => {
            const next = event.key === 'ArrowUp' ? Math.max(0, index - 1)
              : event.key === 'ArrowDown' ? Math.min(entries.length - 1, index + 1)
                : event.key === 'Home' ? 0 : event.key === 'End' ? entries.length - 1 : null
            if (next !== null) { event.preventDefault(); jump(next, true) }
          }}><span className="inventory-jump-index" aria-hidden="true">{index + 1}</span><span className="inventory-jump-copy"><strong>{entry.name}</strong><span>{entry.channelName}</span><small>{entry.personName}</small></span></button>)}
      </div>
    </div>
    {error && <span className="inventory-navigation-error" role="status">{error}</span>}
  </nav>
}
