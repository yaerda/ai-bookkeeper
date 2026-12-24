import { useCallback, useEffect, useState } from 'react'
import { isInventoryMonth } from './calculations'
import { currentInventoryMonth } from './presentation'

export function useInventoryPeriod(holdCurrentView: boolean) {
  const [automaticMonth, setAutomaticMonth] = useState(currentInventoryMonth)
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null)
  const refresh = useCallback(() => setAutomaticMonth(currentInventoryMonth()), [])
  const reset = useCallback(() => {
    setAutomaticMonth(currentInventoryMonth())
    setSelectedMonth(null)
  }, [])
  const select = useCallback((month: string) => {
    if (!isInventoryMonth(month)) throw new Error('请选择有效的盘点月份')
    const current = currentInventoryMonth()
    setAutomaticMonth(current)
    setSelectedMonth(month === current ? null : month)
  }, [])
  useEffect(() => {
    if (holdCurrentView) return
    const update = () => { if (document.visibilityState !== 'hidden') refresh() }
    update()
    const timer = window.setInterval(update, 60_000)
    window.addEventListener('focus', update)
    document.addEventListener('visibilitychange', update)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', update)
      document.removeEventListener('visibilitychange', update)
    }
  }, [holdCurrentView, refresh])
  return { month: selectedMonth ?? automaticMonth, select, refresh, reset }
}
