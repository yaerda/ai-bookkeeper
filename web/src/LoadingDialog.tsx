import { useId } from 'react'
import { DialogBackdrop } from './DialogBackdrop'

export function LoadingDialog({ title, subtitle, maxWidth = 580, onClose }: {
  title: string
  subtitle?: string
  maxWidth?: number
  onClose: () => void
}) {
  const titleId = useId()
  return <DialogBackdrop className="modal-backdrop transaction-modal-backdrop" onMouseDown={onClose}>
    <section className="modal transaction-modal loading-dialog" style={{ width: `min(${maxWidth}px, 100%)` }}
      role="dialog" aria-modal="true" aria-labelledby={titleId} onMouseDown={(event) => event.stopPropagation()}>
      <header className="modal-header"><div>{subtitle && <p className="eyebrow">{subtitle}</p>}<h2 id={titleId}>{title}</h2></div>
        <button className="icon-button" aria-label={`关闭${title}`} onClick={onClose}>×</button></header>
      <div className="transaction-modal-content" role="status">正在打开{title}…</div>
    </section>
  </DialogBackdrop>
}
