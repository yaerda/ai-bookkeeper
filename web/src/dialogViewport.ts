export interface DialogViewport {
  width: number
  height: number
  offsetLeft: number
  offsetTop: number
}

export function dialogViewportStyle(viewport: DialogViewport | null | undefined) {
  if (!viewport || ![viewport.width, viewport.height, viewport.offsetLeft, viewport.offsetTop].every(Number.isFinite) ||
    viewport.width <= 0 || viewport.height <= 0) return undefined

  return {
    width: viewport.width,
    height: viewport.height,
    left: Math.max(0, viewport.offsetLeft),
    top: Math.max(0, viewport.offsetTop),
  }
}
