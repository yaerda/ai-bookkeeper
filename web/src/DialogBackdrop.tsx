import { useLayoutEffect, useState } from 'react'
import type { HTMLAttributes } from 'react'
import { dialogViewportStyle } from './dialogViewport'

export function DialogBackdrop({
  className = 'modal-backdrop',
  style,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  const [bounds, setBounds] = useState(() => dialogViewportStyle(window.visualViewport))

  useLayoutEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const update = () => {
      const next = dialogViewportStyle(viewport)
      if (!next) return
      setBounds((current) => current?.width === next.width && current.height === next.height &&
        current.left === next.left && current.top === next.top ? current : next)
    }
    update()
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    return () => {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
    }
  }, [])

  return <div {...props} className={className} style={{ ...style, ...bounds }} />
}
