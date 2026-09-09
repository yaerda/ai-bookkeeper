import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PrivacySettings } from './privacy'
import type { InventoryGrant, InventoryUnlockResult } from './inventory/types'
import {
  createSensitiveSession, extendSensitiveSession, inventorySessionGrant, sensitiveSessionRemaining,
  sensitiveSessionVisible, SENSITIVE_WARNING_MS,
} from './sensitiveSession'
import type { SensitiveSession } from './sensitiveSession'

export function useSensitiveDisplay(settings: PrivacySettings) {
  const [session, setSession] = useState<SensitiveSession | null>(null)
  const sessionRef = useRef<SensitiveSession | null>(null)
  const settingsRef = useRef(settings)
  const extension = useRef<AbortController | null>(null)
  const [cycle, setCycle] = useState(0)
  const [remainingSeconds, setRemainingSeconds] = useState(0)
  const hide = useCallback(() => {
    extension.current?.abort()
    sessionRef.current = null
    setSession(null)
    setRemainingSeconds(0)
  }, [])
  const reveal = useCallback((version: number, grant?: InventoryGrant) => {
    extension.current?.abort()
    const next = createSensitiveSession(version, grant)
    sessionRef.current = next
    setSession(next)
    setRemainingSeconds(Math.ceil(sensitiveSessionRemaining(next) / 1000))
    setCycle((current) => current + 1)
  }, [])

  useLayoutEffect(() => { settingsRef.current = settings }, [settings])
  useEffect(() => () => {
    extension.current?.abort()
    sessionRef.current = null
  }, [])

  useEffect(() => {
    if (!session) return
    const check = () => {
      if (sessionRef.current !== session) return
      if (!sensitiveSessionVisible(session, settingsRef.current)) hide()
      else setRemainingSeconds(Math.ceil(sensitiveSessionRemaining(session) / 1000))
    }
    check()
    const timer = window.setTimeout(check, sensitiveSessionRemaining(session))
    const countdown = window.setInterval(check, 1000)
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      window.clearTimeout(timer)
      window.clearInterval(countdown)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [session, settings, hide])

  const extend = useCallback(async (minutes: 5 | 10, request: (
    grant: InventoryGrant, version: number, minutes: 5 | 10, signal: AbortSignal,
  ) => Promise<InventoryUnlockResult>) => {
    const current = sessionRef.current
    if (!current || !sensitiveSessionVisible(current, settingsRef.current)) throw new Error('隐私展示已到期，请重新验证')
    if (extension.current) throw new Error('正在延长展示，请稍候')
    const controller = new AbortController()
    extension.current = controller
    try {
      const renewed = current.grant ? await request(current.grant, current.version, minutes, controller.signal) : undefined
      controller.signal.throwIfAborted()
      if (sessionRef.current !== current || !sensitiveSessionVisible(current, settingsRef.current)) {
        throw new DOMException('隐私展示范围已变化', 'AbortError')
      }
      if (renewed && renewed.version !== current.version) throw new Error('账号隐私设置已变化，请重新验证')
      const next = extendSensitiveSession(current, settingsRef.current, minutes, renewed?.grant)
      sessionRef.current = next
      setSession(next)
      setRemainingSeconds(Math.ceil(sensitiveSessionRemaining(next) / 1000))
    } finally {
      if (extension.current === controller) extension.current = null
    }
  }, [])

  const visible = sensitiveSessionVisible(session, settings)
  return {
    visible,
    grant: inventorySessionGrant(session, settings),
    expiresAt: session?.expiresAt ?? 0,
    monotonicExpiresAt: session?.monotonicExpiresAt ?? 0,
    cycle,
    remainingSeconds: visible ? remainingSeconds : 0,
    warning: visible && remainingSeconds > 0 && remainingSeconds * 1000 <= SENSITIVE_WARNING_MS,
    reveal,
    extend,
    hide,
  }
}
