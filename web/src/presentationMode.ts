import { createContext, useContext } from 'react'

export const MASKED_AMOUNT = '••••••'
export const PRESENTATION_STORAGE_KEY = 'ai-bookkeeper:presentation-mode'

export interface PresentationPreference {
  enabled: boolean
  warning: string
}

export function readPresentationPreference(): PresentationPreference {
  if (typeof window === 'undefined') return { enabled: false, warning: '' }
  try {
    const value = window.sessionStorage.getItem(PRESENTATION_STORAGE_KEY)
    if (value === null || value === '1') return { enabled: value === '1', warning: '' }
    return { enabled: true, warning: '展示模式标记无效，已优先隐藏金额，请检查开关状态。' }
  } catch (reason) {
    if (!(reason instanceof DOMException)) throw reason
    return { enabled: true, warning: '浏览器无法读取展示模式，已优先隐藏金额；此开关暂时只在当前页面有效。' }
  }
}

export function writePresentationPreference(enabled: boolean) {
  try {
    if (enabled) window.sessionStorage.setItem(PRESENTATION_STORAGE_KEY, '1')
    else window.sessionStorage.removeItem(PRESENTATION_STORAGE_KEY)
    return ''
  } catch (reason) {
    if (!(reason instanceof DOMException)) throw reason
    return '浏览器无法记住展示模式，刷新后请先检查开关状态。'
  }
}

export const PresentationContext = createContext<PresentationPreference & { cycle: number; toggle: () => void }>({
  enabled: false, warning: '', cycle: 0,
  toggle: () => { throw new Error('展示模式必须在账号页面中切换') },
})

export function usePresentationMode() {
  return useContext(PresentationContext)
}

export function presentationValue(value: string, enabled: boolean) {
  return enabled ? MASKED_AMOUNT : value
}
