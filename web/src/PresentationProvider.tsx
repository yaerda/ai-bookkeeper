import { useCallback, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { PresentationContext, readPresentationPreference, writePresentationPreference } from './presentationMode'

export function PresentationProvider({ children, initialMode }: { children: ReactNode; initialMode?: boolean }) {
  const [state, setState] = useState(() => ({
    ...(initialMode === undefined ? readPresentationPreference() : { enabled: initialMode, warning: '' }),
    cycle: 0,
  }))
  const toggle = useCallback(() => {
    const enabled = !state.enabled
    setState({ enabled, warning: writePresentationPreference(enabled), cycle: state.cycle + 1 })
  }, [state.enabled, state.cycle])
  const value = useMemo(() => ({ ...state, toggle }), [state, toggle])
  return <PresentationContext.Provider value={value}>{children}</PresentationContext.Provider>
}
