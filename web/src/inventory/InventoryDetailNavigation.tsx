import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { detailProgress, focusedDetailIndex, inventoryDetailOffset, inventoryDetailViewport, updateInventoryDetailSpace } from './detailNavigation'
import type { InventoryNavigationItem } from './detailNavigation'
import { InventoryGroupAmounts } from './InventoryLabels'
import { assetClassLabels } from './calculations'
import type { InventoryAssetClass, InventoryDisplayCurrency } from './types'
export type { InventoryNavigationItem } from './detailNavigation'

export function InventoryDetailNavigation({ entries, region, activeId, onActiveChange, onSelectChannel, displayCurrency, totalsState = 'ready', disabled = false }: {
  entries: InventoryNavigationItem[]
  region: RefObject<HTMLDivElement | null>
  activeId: string | null
  onActiveChange: (id: string) => void
  onSelectChannel: (key: string, assetClass: InventoryAssetClass) => void
  displayCurrency: InventoryDisplayCurrency
  totalsState?: 'ready' | 'loading' | 'unavailable'
  disabled?: boolean
}) {
  const [stickyTop, setStickyTop] = useState(90)
  const [error, setError] = useState('')
  const preferred = useRef('')
  const navigation = useRef<HTMLElement>(null)
  const heading = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const { channels, channelByEntryId, carriedTotal } = useMemo(() => {
    const byKey = new Map<string, InventoryNavigationItem>()
    const channelByEntryId = new Map<string, InventoryNavigationItem>()
    for (const entry of entries) {
      const key = `${entry.assetClass}:${entry.channelKey}`
      const channel = byKey.get(key) ?? entry
      byKey.set(key, channel)
      channelByEntryId.set(entry.id, channel)
    }
    const channels = [...byKey.values()]
    return { channels, channelByEntryId, carriedTotal: channels.reduce((total, channel) => total + channel.carriedCount, 0) }
  }, [entries])
  const activeChannel = activeId ? channelByEntryId.get(activeId) : undefined
  const activeIndex = Math.max(0, channels.findIndex((channel) =>
    channel.assetClass === activeChannel?.assetClass && channel.channelKey === activeChannel?.channelKey))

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
      const viewport = inventoryDetailViewport(container)
      const headingHeight = Math.ceil(heading.current?.getBoundingClientRect().height ?? 32)
      const lastButton = list.current?.querySelector<HTMLButtonElement>('.inventory-detail-jump:last-child')
      const listHeight = lastButton ? lastButton.offsetTop + lastButton.offsetHeight : channels.length * 76
      const available = Math.max(0, Math.min(
        680, listHeight + headingHeight + 16, viewport.bottom - viewport.top - 16,
        (ordered.at(-1)?.element.getBoundingClientRect().bottom ?? container.getBoundingClientRect().bottom) - viewport.top - 8,
      ))
      if (navigation.current) {
        navigation.current.style.height = `${Math.floor(available)}px`
        navigation.current.style.visibility = available < headingHeight + 44 ? 'hidden' : 'visible'
      }
      const preferredIndex = ordered.findIndex((item) => item.id === preferred.current)
      const index = focusedDetailIndex(ordered.length, (index) => ordered[index].element.getBoundingClientRect(), viewport.center, preferredIndex)
      if (index >= 0) {
        const id = ordered[index].id
        onActiveChange(id)
        const channel = channelByEntryId.get(id)
        const button = channel ? list.current?.querySelector<HTMLElement>(`[data-jump-id="${channel.id}"]`) : null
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
      offset = inventoryDetailOffset(container)
      setStickyTop(offset)
      container.style.setProperty('--inventory-anchor-offset', `${offset + 8}px`)
      updateInventoryDetailSpace(container, ordered.at(-1)?.element)
      schedule()
    }
    const focus = (event: FocusEvent) => {
      const target = event.target instanceof Element ? event.target : null
      const element = target?.closest<HTMLElement>('.inventory-entry[data-entry-id]') ??
        target?.closest('.inventory-channel-section')?.querySelector<HTMLElement>('.inventory-entry[data-entry-id]')
      if (element && container.contains(element)) {
        preferred.current = element.dataset.entryId ?? ''
        onActiveChange(preferred.current)
      }
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(container)
    if (scrollContainer) observer?.observe(scrollContainer)
    if (heading.current) observer?.observe(heading.current)
    const header = scrollContainer ? null : document.querySelector('.topbar')
    if (header) observer?.observe(header)
    scrollTarget.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', measure)
    const visualViewport = window.visualViewport
    visualViewport?.addEventListener('resize', measure)
    visualViewport?.addEventListener('scroll', schedule)
    container.addEventListener('focusin', focus)
    return () => {
      if (frame) window.cancelAnimationFrame(frame)
      observer?.disconnect()
      scrollTarget.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', measure)
      visualViewport?.removeEventListener('resize', measure)
      visualViewport?.removeEventListener('scroll', schedule)
      container.removeEventListener('focusin', focus)
      container.style.removeProperty('--inventory-anchor-offset')
      container.style.removeProperty('--inventory-tail-space')
    }
  }, [entries, channels, channelByEntryId, region, displayCurrency, onActiveChange])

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
    if (disabled) return
    const channel = channels[index]
    if (!channel) {
      setError('渠道正在更新，请稍后重试定位')
      return
    }
    preferred.current = channel.id
    setError('')
    onSelectChannel(channel.channelKey, channel.assetClass)
    if (keyboard) list.current?.querySelector<HTMLButtonElement>(`[data-jump-id="${channel.id}"]`)?.focus({ preventScroll: true })
  }

  return <nav ref={navigation} className="inventory-detail-navigation" aria-label="资产渠道快速定位"
    style={{ top: stickyTop, height: Math.min(680, channels.length * 76 + 80), maxHeight: `calc(100dvh - ${stickyTop + 16}px)` }}>
    <div className="inventory-navigation-heading" ref={heading}>
      <div className="inventory-navigation-pending-total" data-pending={carriedTotal > 0} role="status" title="当前成员及资产筛选范围">
        还有 <strong>{carriedTotal}</strong> 项资产待确认
      </div>
      <div className="inventory-detail-position" title="按资产类别及渠道定位"><span>资产定位</span><strong>{activeIndex + 1}</strong><small>/{channels.length}</small></div>
    </div>
    <div className="inventory-detail-rail">
      <div className="inventory-detail-track" aria-hidden="true"><i style={{ height: `${detailProgress(activeIndex, channels.length)}%` }} /></div>
      <div className="inventory-detail-jumps" ref={list}>
        {channels.map((channel, index) => <Fragment key={`${channel.assetClass}:${channel.channelKey}`}>
          {(index === 0 || channels[index - 1].assetClass !== channel.assetClass) &&
            <div className="inventory-navigation-section-heading" data-asset-class={channel.assetClass}>{assetClassLabels[channel.assetClass]}</div>}
          <button type="button" className="inventory-detail-jump" disabled={disabled}
          data-jump-id={channel.id} data-jump-channel={channel.channelKey} data-asset-class={channel.assetClass}
          aria-current={index === activeIndex ? 'true' : undefined} tabIndex={!disabled && index === activeIndex ? 0 : -1}
          title={`${assetClassLabels[channel.assetClass]} · ${channel.channelLabel}`}
          aria-label={`跳转到${assetClassLabels[channel.assetClass]} · ${channel.channelLabel}渠道明细`}
          aria-describedby={`inventory-channel-total-${channel.id}${channel.carriedCount > 0 ? ` inventory-channel-pending-${channel.id}` : ''}`}
          onClick={() => jump(index)} onKeyDown={(event) => {
            const next = event.key === 'ArrowUp' ? Math.max(0, index - 1)
              : event.key === 'ArrowDown' ? Math.min(channels.length - 1, index + 1)
                : event.key === 'Home' ? 0 : event.key === 'End' ? channels.length - 1 : null
            if (next !== null) { event.preventDefault(); jump(next, true) }
          }}><span className="inventory-jump-copy">
            <strong>{channel.channelLabel}</strong>
            <span id={`inventory-channel-total-${channel.id}`} className="inventory-jump-channel-total">
              {channel.channelSummary
                ? <InventoryGroupAmounts group={channel.channelSummary} display={displayCurrency} label="合计" inline />
                : totalsState !== 'ready'
                  ? <small className="inventory-total-status" role="status">{totalsState === 'loading' ? '合计换算中…' : '合计待汇率'}</small>
                  : <small className="inventory-navigation-error">渠道合计暂不可用</small>}
            </span>
            {channel.carriedCount > 0 && <small id={`inventory-channel-pending-${channel.id}`} className="inventory-jump-pending">
              {channel.carriedCount} 项待确认
            </small>}
          </span></button></Fragment>)}
      </div>
    </div>
    {error && <span className="inventory-navigation-error" role="status">{error}</span>}
  </nav>
}
