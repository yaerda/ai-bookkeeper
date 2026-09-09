import { useLayoutEffect, useRef } from 'react'
import { DialogBackdrop } from './DialogBackdrop'

export function PrivacyExpiryDialog({ seconds, busy, error, onExtend, onHide }: {
  seconds: number
  busy: boolean
  error: string
  onExtend: (minutes: 5 | 10) => void
  onHide: () => void
}) {
  const hideButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    hideButton.current?.focus({ preventScroll: true })
    return () => { if (previous?.isConnected) previous.focus({ preventScroll: true }) }
  }, [])
  return <DialogBackdrop className="modal-backdrop privacy-expiry-backdrop">
    <section className="modal privacy-expiry-dialog" role="alertdialog" aria-modal="true" aria-labelledby="privacy-expiry-title" aria-describedby="privacy-expiry-description">
      <div className="modal-header"><h2 id="privacy-expiry-title">隐私展示即将结束</h2><button className="icon-button" aria-label="立即隐藏隐私数据" onClick={onHide}>×</button></div>
      <p id="privacy-expiry-description">将在 <strong role="timer">{seconds}</strong> 秒后隐藏收入、结余和月度盘点。未保存的盘点编辑会清空；可以主动延长本次展示。</p>
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="privacy-expiry-actions">
        <button className="primary" disabled={busy} onClick={() => onExtend(5)}>{busy ? '正在延长…' : '再展示 5 分钟'}</button>
        <button className="secondary" disabled={busy} onClick={() => onExtend(10)}>再展示 10 分钟</button>
        <button className="small-button" ref={hideButton} onClick={onHide}>立即隐藏</button>
      </div>
      <p className="privacy-settings-note">不操作会按时隐藏；请求失败或超时不会自动放行，也不会自动续期。</p>
    </section>
  </DialogBackdrop>
}
