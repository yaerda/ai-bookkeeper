import { describe, expect, it } from 'vitest'
import { dialogViewportStyle } from './dialogViewport'

describe('dialog visual viewport', () => {
  it('fits the unobscured viewport instead of the full layout height', () => {
    expect(dialogViewportStyle({ width: 390, height: 380, offsetTop: 0, offsetLeft: 0 }))
      .toEqual({ width: 390, height: 380, top: 0, left: 0 })
  })

  it('follows viewport panning while an input is focused', () => {
    expect(dialogViewportStyle({ width: 430, height: 400, offsetTop: 80, offsetLeft: 12 }))
      .toEqual({ width: 430, height: 400, top: 80, left: 12 })
  })

  it('keeps fractional viewport dimensions without placing controls past the visible edge', () => {
    expect(dialogViewportStyle({ width: 359.5, height: 412.25, offsetTop: 0.5, offsetLeft: 0 }))
      .toEqual({ width: 359.5, height: 412.25, top: 0.5, left: 0 })
  })

  it('does not follow negative elastic overscroll offsets', () => {
    expect(dialogViewportStyle({ width: 390, height: 844, offsetTop: -12, offsetLeft: -2 }))
      .toEqual({ width: 390, height: 844, top: 0, left: 0 })
  })

  it('reads native viewport getters without enumerating unrelated event properties', () => {
    class NativeViewport {
      get width() { return 390 }
      get height() { return 380 }
      get offsetTop() { return 0 }
      get offsetLeft() { return 0 }
      onresize = () => {}
    }
    expect(dialogViewportStyle(new NativeViewport()))
      .toEqual({ width: 390, height: 380, top: 0, left: 0 })
  })

  it('uses CSS fallbacks for unsupported or transiently invalid viewports', () => {
    expect(dialogViewportStyle(null)).toBeUndefined()
    expect(dialogViewportStyle(undefined)).toBeUndefined()
    expect(dialogViewportStyle({ width: 390, height: 0, offsetTop: 0, offsetLeft: 0 })).toBeUndefined()
    expect(dialogViewportStyle({ width: NaN, height: 400, offsetTop: 0, offsetLeft: 0 })).toBeUndefined()
    expect(dialogViewportStyle({ width: 390, height: 400, offsetTop: Infinity, offsetLeft: 0 })).toBeUndefined()
  })
})
