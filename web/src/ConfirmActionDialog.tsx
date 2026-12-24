import { useId, useLayoutEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import { DialogBackdrop } from './DialogBackdrop'

export function ConfirmActionDialog({ title, description, confirmLabel, busy, confirmDisabled = false, error, onCancel, onConfirm, children }: {
  title: string
  description: string
  confirmLabel: string
  busy: boolean
  confirmDisabled?: boolean
  error?: string
  onCancel: () => void
  onConfirm: () => void
  children?: ReactNode
}) {
  const titleId = useId()
  const descriptionId = useId()
  const cancel = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    cancel.current?.focus()
    return () => { queueMicrotask(() => { if (opener?.isConnected) opener.focus({ preventScroll: true }) }) }
  }, [])
  useLayoutEffect(() => { if (busy) dialog.current?.focus() }, [busy])
  return <DialogBackdrop onMouseDown={busy ? undefined : onCancel}>
    <section ref={dialog} tabIndex={-1} className="modal confirm-action-dialog" role="alertdialog" aria-modal="true" aria-busy={busy}
      aria-labelledby={titleId} aria-describedby={descriptionId}
      onMouseDown={(event) => event.stopPropagation()} onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          if (!busy) onCancel()
        }
        if (event.key === 'Tab') {
          const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
          const first = buttons[0]
          const last = buttons.at(-1)
          if (!first) { event.preventDefault(); return }
          if (document.activeElement === event.currentTarget) { event.preventDefault(); (event.shiftKey ? last : first)?.focus() }
          else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
        }
      }}>
      <h2 id={titleId}>{title}</h2>
      <p id={descriptionId} className="muted">{description}</p>
      {children}
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="modal-actions">
        <button type="button" ref={cancel} className="secondary" disabled={busy} onClick={onCancel}>取消</button>
        <button type="button" className="danger-button" disabled={busy || confirmDisabled} onClick={onConfirm}>{busy ? '处理中…' : confirmLabel}</button>
      </div>
    </section>
  </DialogBackdrop>
}
